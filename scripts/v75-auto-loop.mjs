// KAMIDAI v7.5 · 自动训练闭环编排（scripts/v75-auto-loop.mjs）
//
// 每轮阶段：产局/采样 → 轨迹落盘 → GPU(PPO) + JS 在线更新 → 固定评测 → 门禁 → 发布/回灌 → 监控面板
//   · 状态落盘：training/v75/loop/status.json、curve.json；检查点 training/v75/loop/checkpoints/
//   · 断点续跑：--resume（默认开）；从 status.json 恢复 round/nextSeed/已接受快照/League
//   · 周期参数：--rounds、--duration-sec（1–3h 口径）、--games-per-round、--train-epochs、--eval-games-per-deck
//   · --smoke：一轮小样本冒烟（8 局/轮，2 epoch，评测 4 局/牌组），产出真实证据 JSON
//
// 合规：不修改 src/ 与 expert-weights.js；门禁只输出结果与建议；未跑完的大样本如实标注。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as P from '../src/v5/v74-policy.js';
import * as expert from '../src/v5/expert.js';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { LeaguePool, pickCurriculum, dirichletNoise, annealTemp } from './v75-az-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;
const PY_EXE = path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
const PPO_SCRIPT = path.join(ROOT, 'training', 'v75', 'train', 'ppo_train.py');

function parseArgs(a) {
  const o = { resume: true };
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (k === '--no-resume') { o.resume = false; continue; }
    if (k.startsWith('--')) {
      const v = a[i + 1];
      o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
      if (v !== undefined && !v.startsWith('--')) i++;
    }
  }
  return o;
}
const ARGS = parseArgs(process.argv);

const SMOKE = !!ARGS.smoke;
const ROUNDS = Number(ARGS.rounds || (SMOKE ? 1 : 3));
const DURATION_SEC = Number(ARGS['duration-sec'] || 3600);
// 非冒烟默认每轮 2000 局（真实对局；距 1000w 局级目标仍为框架口径，未跑完如实标注）。
const GAMES_PER_ROUND = Number(ARGS['games-per-round'] || (SMOKE ? 8 : 2000));
const TRAIN_EPOCHS = Number(ARGS['train-epochs'] || (SMOKE ? 2 : 4));
const EVAL_GAMES_PER_DECK = Number(ARGS['eval-games-per-deck'] || (SMOKE ? 4 : 12));
const BOOTSTRAP_B = Number(ARGS.bootstrap || 1000);
const SEED_BASE = Number(ARGS['seed-base'] || 750101);
// 闭环每轮固定小集牌组数；全量 57/106 套固定评测仅在里程碑由 scripts/v75-eval.mjs 跑。
const LOOP_EVAL_DECKS = Number(ARGS['loop-eval-decks'] || 24);
// 闭环产局禁用的重搜索对手（单步耗时高，避免闭环被拖到 15 分钟级）；其余落到 score 启发式。
const LOOP_BANNED_OPPONENTS = new Set(['mcts', 'lookahead', 'uct-strong']);

const STATUS_PATH = path.join(C.LOOP_DIR, 'status.json');
const CURVE_PATH = path.join(C.LOOP_DIR, 'curve.json');
const ACCEPT_DIR = path.join(C.CKPT_DIR, 'accepted');
fs.mkdirSync(C.TRAJ_DIR, { recursive: true });
fs.mkdirSync(C.CKPT_DIR, { recursive: true });
fs.mkdirSync(ACCEPT_DIR, { recursive: true });

// ---------------------------------------------------------------- 状态

function loadStatus() {
  if (!ARGS.resume) return null;
  return C.loadJson(STATUS_PATH, null);
}

function saveStatus(patch) {
  const prev = C.loadJson(STATUS_PATH, {}) || {};
  const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  C.atomicWrite(STATUS_PATH, next);
  return next;
}

// ---------------------------------------------------------------- 产局（带轨迹记录）

const ACTION_DIM = P.ACTION_DIM;

function safeActions(st, side) {
  try { return enumerateActions(st, side, { positions: false }); } catch { return []; }
}

/** 温度 + Dirichlet 噪声下的动作采样；返回动作下标与采样概率。 */
function sampleIndex(probs, rng, opts = {}) {
  const k = probs.length;
  let noisy = probs;
  if (opts.dirichletEps > 0 && k > 1) {
    const d = dirichletNoise(rng, opts.dirichletAlpha || 0.3, k);
    noisy = probs.map((p, i) => (1 - opts.dirichletEps) * p + opts.dirichletEps * d[i]);
  }
  const T = Math.max(1e-3, opts.temperature ?? 1);
  const logits = noisy.map((p) => Math.log(Math.max(1e-9, p)) / T);
  const mx = Math.max(...logits, 0);
  const ex = logits.map((l) => Math.exp(l - mx));
  const Z = ex.reduce((a, b) => a + b, 0) || 1;
  const dist = ex.map((x) => x / Z);
  let r = rng(), idx = 0;
  for (let i = 0; i < k; i++) { r -= dist[i]; if (r <= 0) { idx = i; break; } idx = i; }
  return { idx, pi: dist[idx] };
}

/**
 * 一局自对弈：model 侧 vs 课程对手；记录 model 侧决策轨迹。
 * @returns {winner, outcome, records, turns, failure}
 */
function playEpisode(deckA, deckB, model, oppPolicy, seed, modelSide) {
  let st;
  try {
    st = createBattle({
      heroId: deckA.heroId, enemyHeroId: deckB.heroId,
      playerDeck: deckA.cards, enemyDeck: deckB.cards, seed,
    });
  } catch (e) {
    return { winner: 'draw', outcome: 0.5, records: [], turns: 0, failure: String((e && e.message) || e) };
  }
  const oppSide = modelSide === 'player' ? 'enemy' : 'player';
  const rng = C.mkRng(seed * 7 + 1);
  const records = [];
  let steps = 0, outer = 0;
  const temp = annealTemp(0, 0, 20, 1.0, 0.35); // 开局高探索，随局退火
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a, rec = null;
        if (now === modelSide) {
          const f = expert.stateFeatures(st, modelSide);
          const acts = safeActions(st, modelSide);
          if (!acts.length) { a = { type: 'end' }; }
          else {
            const afs = acts.map(P.actionFeatures);
            const res = P.forwardPolicy(model, f, afs);
            const { idx, pi } = sampleIndex(res.probs, rng, { temperature: temp, dirichletEps: 0.15, dirichletAlpha: 0.3 });
            a = acts[idx];
            rec = { f, afs, idx, piOld: pi, value: P.predictValue(model, f), action: idx };
          }
        } else {
          a = oppPolicy(st, oppSide, rng);
        }
        try { applyAction(st, now, a, []); }
        catch {
          try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; }
          break;
        }
        if (rec) records.push(rec);
        steps++;
        if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) {
    return { winner: 'draw', outcome: 0.5, records, turns: st?.turn || 0, failure: String((e && e.message) || e) };
  }
  const outcome = st.winner === 'draw' ? 0.5 : (st.winner === modelSide ? 1 : 0);
  return { winner: st.winner, outcome, records, turns: st.turn, failure: null };
}

// ---------------------------------------------------------------- 对手策略（League / 内置）

function oppPolicyFor(entry, league) {
  if (entry.tier === 'league' && entry.snapshot) {
    const snap = entry.snapshot.model;
    return (st, side, rng) => {
      const f = expert.stateFeatures(st, side);
      const acts = safeActions(st, side);
      if (!acts.length) return { type: 'end' };
      const afs = acts.map(P.actionFeatures);
      const res = P.forwardPolicy(snap, f, afs);
      let best = 0;
      for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[best]) best = i;
      return acts[best];
    };
  }
  return C.getPolicy(entry.opponent, {});
}

/** 闭环固定小集：每职业前 2 套 + 弱项补足，确定性排序；每轮同一子集。全量集仅里程碑评测。 */
function fixedLoopDecks(all, n) {
  const byHero = new Map(C.HERO_IDS.map((h) => [h, []]));
  for (const d of all) if (byHero.has(d.heroId)) byHero.get(d.heroId).push(d);
  const out = [];
  for (const h of C.HERO_IDS) for (const d of byHero.get(h).slice(0, 2)) if (!out.includes(d)) out.push(d);
  let i = 0;
  while (out.length < n && i < all.length) { if (!out.includes(all[i])) out.push(all[i]); i++; }
  return out.slice(0, n);
}

// ---------------------------------------------------------------- 轨迹落盘 + 训练

function writeTrajectory(round, episodes) {
  const filePath = path.join(C.TRAJ_DIR, `round-${String(round).padStart(3, '0')}.jsonl`);
  const lines = [];
  for (const ep of episodes) {
    const n = ep.records.length;
    ep.records.forEach((rec, i) => {
      const mask = rec.afs.map(() => 1); // 合法动作位；PPO 侧按批内最大动作维补零
      lines.push(JSON.stringify({
        episodeId: ep.episodeId, player: ep.modelSide, deckId: ep.deckId,
        obsFeatures: rec.f, legalMask: mask, action: rec.action,
        oldLogp: Math.log(Math.max(1e-9, rec.piOld)), reward: 0,
        value: rec.value, done: i === n - 1,
      }));
    });
  }
  fs.writeFileSync(filePath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
  return filePath;
}

/** JS 在线 actor-critic 更新（对齐 v74 trainStep 口径），返回训练统计。 */
function jsTrainStep(model, refModel, episodes) {
  const samples = [];
  for (const ep of episodes) {
    for (const rec of ep.records) {
      const advantage = ep.outcome - rec.value;
      samples.push({ f: rec.f, afs: rec.afs, idx: rec.idx, piOld: rec.piOld, ret: ep.outcome, vTarget: ep.outcome, advantage, weight: 1 });
    }
  }
  if (!samples.length) return { updates: 0, policyLoss: 0, valueLoss: 0, entropy: 0, kl: 0, decisions: 0 };
  const opt = { lrV: 0.02, lrP: 0.02, l2: 1e-4, clipNorm: 5, entropyBeta: 0.02, klCoef: 0.05, clipRatio: 0.2 };
  const res = P.trainStep(model, samples, refModel, opt);
  return { updates: 1, policyLoss: +res.policyLoss.toFixed(4), valueLoss: +res.valueLoss.toFixed(4), entropy: +res.entropy.toFixed(4), kl: +res.kl.toFixed(4), decisions: samples.length };
}

/** GPU PPO 子进程；返回 summary 或 {error}。 */
function runPpo(trajPath, ckptDir, epochs) {
  if (!fs.existsSync(PY_EXE)) return { skipped: true, reason: 'torch-cuda-venv python 不存在' };
  return new Promise((resolve) => {
    const args = [PPO_SCRIPT, '--traj', trajPath, '--out', ckptDir, '--epochs', String(epochs), '--batch-size', '64', '--device', 'auto'];
    if (SMOKE) args.push('--smoke');
    const child = spawn(PY_EXE, args, {
      cwd: ROOT,
      env: { ...process.env, TEMP: C.TRAJ_DIR, TMP: C.TRAJ_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '', stdout = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.on('data', (d) => { stdout += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch { } }, 600000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const summaryPath = path.join(ckptDir, 'ppo-summary.json');
      const summary = C.loadJson(summaryPath, null);
      resolve({ code, summary, stderrTail: stderr.slice(-300), stdoutTail: stdout.slice(-300) });
    });
  });
}

// ---------------------------------------------------------------- 门禁（候选 vs 上一代）

function runGate(candidate, prevModel, decks, seedOff) {
  const candPolicy = (st, side, rng) => {
    const f = expert.stateFeatures(st, side);
    const acts = safeActions(st, side);
    if (!acts.length) return { type: 'end' };
    const afs = acts.map(P.actionFeatures);
    const res = P.forwardPolicy(candidate, f, afs);
    let best = 0;
    for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[best]) best = i;
    return acts[best];
  };
  const prevPolicy = (st, side, rng) => {
    const f = expert.stateFeatures(st, side);
    const acts = safeActions(st, side);
    if (!acts.length) return { type: 'end' };
    const afs = acts.map(P.actionFeatures);
    const res = P.forwardPolicy(prevModel, f, afs);
    let best = 0;
    for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[best]) best = i;
    return acts[best];
  };

  let wins = 0, losses = 0, draws = 0, failures = 0;
  const scoresOurs = [], scoresPrev = [];
  decks.forEach((deckA, di) => {
    const deckB = decks[(di * 7 + 5) % decks.length];
    for (let g = 0; g < EVAL_GAMES_PER_DECK; g++) {
      const seed = SEED_BASE + seedOff + di * 1000 + g;
      const g1 = C.playGame(deckA, deckB, candPolicy, prevPolicy, seed);
      const g2 = C.playGame(deckB, deckA, prevPolicy, candPolicy, seed);
      for (const [game, ourSide] of [[g1, 'player'], [g2, 'enemy']]) {
        if (game.failure) { failures++; continue; }
        let s;
        if (game.winner === 'draw') { draws++; s = 0.5; }
        else if (ourSide === 'player') { if (game.winner === 'player') { wins++; s = 1; } else { losses++; s = 0; } }
        else { if (game.winner === 'enemy') { wins++; s = 1; } else { losses++; s = 0; } }
        scoresOurs.push(s); scoresPrev.push(1 - s);
      }
    }
  });

  const n = wins + losses + draws;
  const score = wins + draws * 0.5;
  const wilson = C.wilsonCI(wins, n);
  const boot = C.pairedBootstrap(scoresOurs, scoresPrev, BOOTSTRAP_B, SEED_BASE + seedOff + 13);
  const sign = C.signTest(scoresOurs, scoresPrev);

  const passLower = 0.50, passPoint = 0.52;
  let decision;
  if (n < 200) decision = 'undecided';
  else if (wilson.lower >= passLower && boot.ci95[0] >= 0 && score / n >= passPoint) decision = 'pass';
  else if (score / n < 0.5 || boot.ci95[1] < 0) decision = 'reject';
  else decision = 'hold';

  const recommendation = {
    pass: '门禁下界过线：允许回灌 src/v5/expert-weights.js（CI/配对检验见 gate JSON；本闭环未直接改写权重文件，需 CI/人工二次确认）。',
    hold: '未达门禁下界但点估略占优：保留上一代，继续产局/训练后复测。',
    reject: '候选未击败上一代：拒绝回灌，回退上一代快照。',
    undecided: '样本不足（n<200）：CI 跨越阈值，先扩大对局再判门禁；当前不回灌。',
  }[decision];

  return {
    games: n, wins, losses, draws, failures,
    winrate: n ? +(score / n).toFixed(4) : 0,
    wilson95: wilson, pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B },
    signTest: sign, decision, recommendation,
  };
}

/** 固定小集评测：候选 vs 内置基线 greedy/score；返回胜率 + Wilson CI + 配对 bootstrap CI。 */
function miniEval(candidate, decks) {
  // 闭环快速反馈仅用 greedy/score；mcts/强搜索基线在里程碑全量 v75-eval 中跑。
  const opps = ['greedy', 'score'];
  const out = {};
  const candPolicy = (st, side, rng) => {
    const f = expert.stateFeatures(st, side);
    const acts = safeActions(st, side);
    if (!acts.length) return { type: 'end' };
    const afs = acts.map(P.actionFeatures);
    const res = P.forwardPolicy(candidate, f, afs);
    let best = 0;
    for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[best]) best = i;
    return acts[best];
  };
  for (const opp of opps) {
    const oppPolicy = C.getPolicy(opp, {});
    let wins = 0, losses = 0, draws = 0, n = 0;
    const scoresOurs = [], scoresOpp = [];
    decks.forEach((deckA, di) => {
      const deckB = decks[(di * 7 + 5) % decks.length];
      for (let g = 0; g < EVAL_GAMES_PER_DECK; g++) {
        const seed = SEED_BASE + 500000 + di * 1000 + g;
        const g1 = C.playGame(deckA, deckB, candPolicy, oppPolicy, seed);
        const g2 = C.playGame(deckB, deckA, oppPolicy, candPolicy, seed);
        for (const [game, ourSide] of [[g1, 'player'], [g2, 'enemy']]) {
          if (game.failure) continue;
          let s;
          if (game.winner === 'draw') { draws++; s = 0.5; }
          else if (ourSide === 'player') { if (game.winner === 'player') { wins++; s = 1; } else { losses++; s = 0; } }
          else { if (game.winner === 'enemy') { wins++; s = 1; } else { losses++; s = 0; } }
          scoresOurs.push(s); scoresOpp.push(1 - s); n++;
        }
      }
    });
    const wilson = C.wilsonCI(wins, n);
    const boot = C.pairedBootstrap(scoresOurs, scoresOpp, BOOTSTRAP_B, SEED_BASE + 500017);
    out[opp] = {
      games: n, wins, losses, draws,
      winrate: n ? +((wins + draws * 0.5) / n).toFixed(4) : 0,
      wilson95: wilson,
      pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B },
    };
  }
  return out;
}

// ---------------------------------------------------------------- 主循环

async function main() {
  const pool = await C.loadDeckPool();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
  const weak = C.buildWeakMix(pool.decks);
  // 闭环每轮固定小集（24 套）；全量 57/106 套仅里程碑评测使用。
  const loopDecks = fixedLoopDecks(sel.decks, LOOP_EVAL_DECKS);

  const status0 = loadStatus() || {};
  let round = Number(status0.round || 0);
  let nextSeed = Number(status0.nextSeed || SEED_BASE);
  const base = status0.base || { games: 0, decisions: 0, failures: 0 };

  // League 快照恢复（文件引用）
  const league = new LeaguePool({ maxSize: 8, seed: SEED_BASE });
  const acceptedRef = status0.acceptedRef || null;
  let prevModel = null;
  if (acceptedRef && fs.existsSync(acceptedRef)) {
    try { prevModel = P.deserialize(C.loadJson(acceptedRef, {})); } catch { prevModel = null; }
  }
  if (!prevModel) prevModel = P.mkModel({ seed: SEED_BASE });

  const curve = C.loadJson(CURVE_PATH, { curve: [] }).curve || [];
  const deadline = Date.now() + DURATION_SEC * 1000;

  console.log(`[v75-loop] resume=${ARGS.resume} startRound=${round} games/round=${GAMES_PER_ROUND} eval/deck=${EVAL_GAMES_PER_DECK} epochs=${TRAIN_EPOCHS} smoke=${SMOKE}`);

  for (let r = 0; r < ROUNDS; r++) {
    if (Date.now() > deadline) { console.log('[v75-loop] 到达 duration 上限，停在本轮前。'); break; }
    round++;
    const t0 = Date.now();
    saveStatus({ running: true, round, nextSeed, phase: 'produce', base, league: league.list() });

    // 1) 产局 / 采样
    const episodes = [];
    let failures = 0;
    for (let g = 0; g < GAMES_PER_ROUND; g++) {
      let entry = pickCurriculum(null, C.mkRng(nextSeed + g), league);
      // 闭环禁用重搜索对手；无 League 快照时回退 score 启发式，避免单步搜索拖慢闭环。
      if (!entry.snapshot && LOOP_BANNED_OPPONENTS.has(entry.opponent)) entry = { tier: 'heuristic', opponent: 'score' };
      const deckA = sel.decks[(round * 3 + g) % sel.decks.length];
      const deckB = sel.decks[(round * 11 + g + 4) % sel.decks.length];
      const modelSide = g % 2 === 0 ? 'player' : 'enemy';
      const oppPolicy = oppPolicyFor(entry, league);
      const ep = playEpisode(deckA, deckB, prevModel, oppPolicy, nextSeed + g, modelSide);
      if (ep.failure) failures++;
      episodes.push({ ...ep, episodeId: `r${round}-ep${g}`, modelSide, deckId: deckA.id, opponent: entry.opponent, tier: entry.tier });
    }
    const decisions = episodes.reduce((s, e) => s + e.records.length, 0);
    const trajPath = writeTrajectory(round, episodes);

    // 2) 训练：JS 在线更新 + GPU PPO
    const candidate = P.deserialize(P.serialize(prevModel, { weightsVersion: `v75-r${round}` }));
    const jsTrain = jsTrainStep(candidate, prevModel, episodes);
    const ckptDir = path.join(C.CKPT_DIR, `round-${String(round).padStart(3, '0')}`);
    fs.mkdirSync(ckptDir, { recursive: true });
    // 每轮候选快照（v74-policy schema），供门禁/复盘读取；未过门禁不回灌 expert-weights.js。
    C.atomicWrite(path.join(ckptDir, 'candidate.json'), P.serialize(candidate, { weightsVersion: `v75-candidate-r${round}`, note: '闭环候选快照；门禁结果见 gate。' }));
    const ppo = await runPpo(trajPath, ckptDir, TRAIN_EPOCHS);

    // 3) 固定小集评测 + 门禁（闭环内 24 套固定子集；全量固定评测见 v75-eval.mjs 里程碑）
    saveStatus({ phase: 'eval', round, nextSeed: nextSeed + GAMES_PER_ROUND, base: { ...base, games: base.games + episodes.length, decisions: base.decisions + decisions, failures: base.failures + failures } });
    const gate = runGate(candidate, prevModel, loopDecks, round * 1000);
    const evalReport = miniEval(candidate, loopDecks);

    // 4) 发布 / 回灌
    let acceptedFile = acceptedRef;
    if (gate.decision === 'pass') {
      acceptedFile = path.join(ACCEPT_DIR, `latest-r${round}.json`);
      C.atomicWrite(acceptedFile, P.serialize(candidate, { weightsVersion: `v75-accepted-r${round}`, opponentMix: null, note: 'v75 门禁通过快照；未回灌 expert-weights.js。' }));
      league.add(`round-${round}`, P.deserialize(P.serialize(candidate)));
      prevModel = candidate;
    } else {
      // 未过门禁：保留上一代；弱项配比记录到反馈。
      league.add(`round-${round}-hold`, P.deserialize(P.serialize(prevModel)));
    }

    base.games += episodes.length; base.decisions += decisions; base.failures += failures;
    nextSeed += GAMES_PER_ROUND;

    const ppoFinal = ppo.summary?.final || null;
    const trainVal = ppoFinal ? {
      train_n: ppoFinal.train_n, val_n: ppoFinal.val_n,
      train_policy_loss: ppoFinal.policy_loss, train_value_loss: ppoFinal.value_loss,
      val_policy_ce: ppoFinal.val_policy_ce, val_top1: ppoFinal.val_top1, val_value_mse: ppoFinal.val_value_mse,
      approx_kl: ppoFinal.approx_kl, anchor_kl: ppoFinal.anchor_kl, clipfrac: ppoFinal.clipfrac, entropy: ppoFinal.entropy,
    } : null;
    const entry = {
      round, atGames: base.games, decisions, games: episodes.length, failures,
      wallSec: +((Date.now() - t0) / 1000).toFixed(1),
      samples: { episodes: episodes.length, decisions, train_n: trainVal?.train_n ?? null, val_n: trainVal?.val_n ?? null },
      train: { js: jsTrain, ppo: ppo.summary || { skipped: ppo.skipped, reason: ppo.reason } },
      trainVal,
      eval: evalReport, gate,
      weakFocus: weak.mix, leagueSize: league.snapshots.length,
      ppoCheckpoint: path.join(ckptDir, 'ppo-checkpoint.pt'),
      finishedAt: new Date().toISOString(),
    };
    curve.push(entry);
    C.atomicWrite(CURVE_PATH, { schema: 'v75-loop-curve/1', updatedAt: new Date().toISOString(), engine: 'js-engine + ppo-cuda', curve });

    saveStatus({
      running: true, round, nextSeed, phase: 'done', base, acceptedRef: acceptedFile,
      league: league.list(), gate: { decision: gate.decision, winrate: gate.winrate, ci95: gate.pairedBootstrap95.ci95, atRound: round },
      lastCheckpoint: { round, file: entry.ppoCheckpoint, decisions, gate: gate.decision },
    });

    console.log(`[v75-loop] round=${round} games=${episodes.length} decisions=${decisions} gate=${gate.decision} wr=${gate.winrate} CI=${JSON.stringify(gate.pairedBootstrap95.ci95)} ppo=${ppo.summary ? 'trained' : 'skipped'} wall=${entry.wallSec}s`);
  }

  saveStatus({ running: false, round, nextSeed, base, finishedAt: new Date().toISOString() });
  console.log(`[v75-loop] 结束：累计对局 ${base.games}，决策 ${base.decisions}，失败 ${base.failures}`);
}

main().catch((e) => { console.error('[v75-loop] 错误:', e && e.stack || e); try { saveStatus({ running: false }); } catch { } process.exit(1); });
