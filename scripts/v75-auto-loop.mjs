// KAMIDAI v7.6 · 在线策略闭环编排（scripts/v75-auto-loop.mjs）
//
// 每轮阶段：分批产局（CPU 线程池）→ 轨迹落盘 → JS 在线 actor-critic 更新 + GPU/CPU PPO →
//   固定小集评测（并行 + 子集轮换）→ 门禁（Wilson/配对 CI）→ acceptedRef 判定 → 曲线/看板落盘。
//
// 口径：
//   · 每轮默认 1500 局（--games-per-round 可调 1000–3000，时间允许再扩万局级）；按 CPU 余量分波。
//   · 门禁：候选 vs 固定基线（score/greedy/v65-anchor）≥ --gate-min-games（默认 240），
//     Wilson 95%CI + 配对 bootstrap 95%CI；仅 pass 才更新 acceptedRef，否则如实记 reject/hold/undecided。
//   · 后台另有 14M 全量训练与 fast pipeline，本闭环不停止/重启它们；PPO 默认 CPU，HsSim 并发 workers ≤4。
//
// 合规：不修改 src/、expert-weights.js；门禁只输出结果与建议；未跑完的大样本如实标注。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as P from '../src/v5/v74-policy.js';
import { LeaguePool, pickCurriculum } from './v75-az-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;
const PY_EXE = path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
const PPO_SCRIPT = path.join(ROOT, 'training', 'v75', 'train', 'ppo_train.py');
const WORKER_FILE = path.join(C.LOOP_DIR, 'loop-worker.mjs');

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
const ROUNDS = Number(ARGS.rounds || (SMOKE ? 1 : 1));
const DURATION_SEC = Number(ARGS['duration-sec'] || 3600);
// 非冒烟默认每轮 1500 局（真实对局；距 1000w 局级目标仍为框架口径，未跑完如实标注）。
const GAMES_PER_ROUND = Number(ARGS['games-per-round'] || (SMOKE ? 8 : 1500));
const TRAIN_EPOCHS = Number(ARGS['train-epochs'] || (SMOKE ? 2 : 3));
const EVAL_GAMES_PER_DECK = Number(ARGS['eval-games-per-deck'] || (SMOKE ? 2 : 5));
const GATE_MIN_GAMES = Number(ARGS['gate-min-games'] || (SMOKE ? 40 : 240));
const WORKERS = Math.max(1, Math.min(Number(ARGS.workers || 4), 4)); // HsSim/CPU 并发上限 ≤4
const WAVE_SIZE = Math.max(WORKERS, Number(ARGS['wave-size'] || WORKERS * 8));
const WEAK_FRAC = Number(ARGS['weak-frac'] ?? 0.35);
const BOOTSTRAP_B = Number(ARGS.bootstrap || 1000);
const SEED_BASE = Number(ARGS['seed-base'] || 750101);
const PPO_DEVICE = String(ARGS.device || 'cpu'); // 后台 GPU 训练在跑，默认 CPU 避免抢占
// 闭环每轮固定小集牌组数；全量固定评测仅里程碑由 scripts/v75-eval.mjs 跑。
const LOOP_EVAL_DECKS = Number(ARGS['loop-eval-decks'] || 24);
// 闭环产局禁用的重搜索对手（单步耗时高）；其余落到 score 启发式。
const LOOP_BANNED_OPPONENTS = new Set(['mcts', 'lookahead', 'uct-strong']);

const STATUS_PATH = path.join(C.LOOP_DIR, 'status.json');
const CURVE_PATH = path.join(C.LOOP_DIR, 'curve.json');
const WEAK_REPORT_PATH = path.join(C.LOOP_DIR, 'weak-report.json');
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

// ---------------------------------------------------------------- 线程池（持久化 worker）

class Pool {
  constructor(initData) {
    this.workers = [];
    this.free = [];
    this.queue = [];
    for (let i = 0; i < WORKERS; i++) {
      const w = new Worker(WORKER_FILE, { workerData: initData });
      w.on('error', (e) => console.error('[v75-loop] worker 错误:', e && e.message));
      this.workers.push(w);
      this.free.push(w);
    }
  }

  submit(task) {
    return new Promise((resolve) => {
      this.queue.push({ task, resolve });
      this.pump();
    });
  }

  pump() {
    while (this.free.length && this.queue.length) {
      const w = this.free.shift();
      const job = this.queue.shift();
      w.once('message', (m) => {
        this.free.push(w);
        job.resolve(m.res);
        this.pump();
      });
      w.postMessage({ type: 'run', task: job.task });
    }
  }

  async drain() {
    while (this.queue.length || this.workers.some((w) => !this.free.includes(w))) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  terminate() {
    return Promise.all(this.workers.map((w) => w.terminate().catch(() => {})));
  }
}

// ---------------------------------------------------------------- 产局任务编排

/** 闭环固定小集：每职业前 2 套 + 弱项补足，确定性排序；每轮同一子集。 */
function fixedLoopDecks(all, n) {
  const byHero = new Map(C.HERO_IDS.map((h) => [h, []]));
  for (const d of all) if (byHero.has(d.heroId)) byHero.get(d.heroId).push(d);
  const out = [];
  for (const h of C.HERO_IDS) for (const d of byHero.get(h).slice(0, 2)) if (!out.includes(d)) out.push(d);
  let i = 0;
  while (out.length < n && i < all.length) { if (!out.includes(all[i])) out.push(all[i]); i++; }
  return out.slice(0, n);
}

/** 按弱项配比抽一套牌组；缺失回退全量池轮转。 */
function pickWeakDeck(weakMix, poolDecks, rng) {
  const total = weakMix.reduce((s, w) => s + w.weight, 0) || 1;
  let r = rng() * total;
  for (const w of weakMix) { r -= w.weight; if (r <= 0) return w; }
  return weakMix[weakMix.length - 1] || poolDecks[0];
}

function buildProductionTasks(round, episodesDone, gamesThisRound, sel, weakMix, league) {
  const tasks = [];
  for (let g = 0; g < gamesThisRound; g++) {
    const rng = C.mkRng(SEED_BASE + episodesDone + g);
    let entry = pickCurriculum(null, rng, league);
    if (!entry.snapshot && LOOP_BANNED_OPPONENTS.has(entry.opponent)) entry = { tier: 'heuristic', opponent: 'score' };

    let deckA, deckB;
    if (rng() < WEAK_FRAC) {
      const wa = pickWeakDeck(weakMix, sel.decks, rng);
      const wb = pickWeakDeck(weakMix, sel.decks, rng);
      deckA = wa; deckB = wb;
    } else {
      deckA = sel.decks[(round * 3 + g) % sel.decks.length];
      deckB = sel.decks[(round * 11 + g + 4) % sel.decks.length];
    }
    const modelSide = g % 2 === 0 ? 'player' : 'enemy';
    const opponent = entry.snapshot
      ? { kind: 'league', snapId: entry.snapshot.id }
      : { kind: 'heuristic', name: entry.opponent };
    tasks.push({
      id: `r${round}-ep${episodesDone + g}`,
      role: 'produce', deckA, deckB, seed: SEED_BASE + episodesDone + g, modelSide, opponent,
      tier: entry.tier, opponentName: entry.opponent,
    });
  }
  return tasks;
}

// ---------------------------------------------------------------- 轨迹落盘

function writeTrajectory(round, episodes) {
  const filePath = path.join(C.TRAJ_DIR, `round-${String(round).padStart(3, '0')}.jsonl`);
  const lines = [];
  for (const ep of episodes) {
    const n = ep.records.length;
    ep.records.forEach((rec, i) => {
      const mask = rec.afs.map(() => 1); // 合法动作位；PPO 侧按批内最大动作维补零
      lines.push(JSON.stringify({
        episodeId: ep.episodeId, player: ep.modelSide, deckId: ep.deckId,
        heroId: ep.heroId, archetype: ep.archetype, opponent: ep.opponentName, tier: ep.tier,
        obsFeatures: rec.f, legalMask: mask, action: rec.action,
        oldLogp: Math.log(Math.max(1e-9, rec.piOld)),
        reward: i === n - 1 ? ep.outcome : 0, value: rec.value, done: i === n - 1,
      }));
    });
  }
  fs.writeFileSync(filePath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
  return filePath;
}

// ---------------------------------------------------------------- JS 在线更新（actor-critic）

/** JS 在线 actor-critic 更新（对齐 v74 trainStep 口径），参考策略锚定上一代。 */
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
  return {
    updates: 1, policyLoss: +res.policyLoss.toFixed(4), valueLoss: +res.valueLoss.toFixed(4),
    entropy: +res.entropy.toFixed(4), kl: +res.kl.toFixed(4), decisions: samples.length,
  };
}

// ---------------------------------------------------------------- PPO 子进程

function runPpo(trajPath, ckptDir, epochs) {
  if (!fs.existsSync(PY_EXE)) return { skipped: true, reason: 'torch-cuda-venv python 不存在' };
  return new Promise((resolve) => {
    const args = [
      PPO_SCRIPT, '--traj', trajPath, '--out', ckptDir,
      '--epochs', String(epochs), '--batch-size', '256', '--device', PPO_DEVICE,
      '--gamma', '0.99', '--lam', '0.95', '--val-ratio', '0.2',
    ];
    if (SMOKE) args.push('--smoke');
    const child = spawn(PY_EXE, args, {
      cwd: ROOT,
      env: { ...process.env, TEMP: C.TRAJ_DIR, TMP: C.TRAJ_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '', stdout = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.on('data', (d) => { stdout += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch { } }, 900000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const summaryPath = path.join(ckptDir, 'ppo-summary.json');
      const summary = C.loadJson(summaryPath, null);
      resolve({ code, summary, stderrTail: stderr.slice(-300), stdoutTail: stdout.slice(-300) });
    });
  });
}

// ---------------------------------------------------------------- 评测（并行 + 子集轮换）

/**
 * 候选 vs 单一基线，双向换边；返回胜率 + Wilson CI + 配对 bootstrap CI + 分牌组明细。
 * @param {Pool} pool 已注入候选快照的评测线程池
 */
async function evalAgainst(pool, decks, baseline, gamesPerDeck, seedBase, roundRot) {
  const tasks = [];
  decks.forEach((dA, di) => {
    const dB = decks[(di * 7 + 5 + roundRot) % decks.length];
    for (let g = 0; g < gamesPerDeck; g++) {
      tasks.push({
        id: `eval-${baseline}-${di}-${g}`, role: 'eval',
        deckA: dA, deckB: dB, seed: seedBase + di * 1000 + g, baseline,
      });
    }
  });
  const results = await Promise.all(tasks.map((t) => pool.submit(t)));

  let wins = 0, losses = 0, draws = 0, failures = 0;
  const scoresOurs = [], scoresOpp = [];
  const byDeck = new Map();
  results.forEach((res, i) => {
    if (!res || res.failure) { failures++; return; }
    const task = tasks[i];
    for (const [game, ourSide] of [[res.g1, 'player'], [res.g2, 'enemy']]) {
      if (!game || game.failure) { failures++; continue; }
      let s;
      if (game.winner === 'draw') { draws++; s = 0.5; }
      else if (ourSide === 'player') { if (game.winner === 'player') { wins++; s = 1; } else { losses++; s = 0; } }
      else { if (game.winner === 'enemy') { wins++; s = 1; } else { losses++; s = 0; } }
      scoresOurs.push(s); scoresOpp.push(1 - s);
      const key = task.deckA.id;
      const row = byDeck.get(key) || { id: key, label: task.deckA.name, heroId: task.deckA.heroId, archetype: task.deckA.archetype, games: 0, wins: 0, draws: 0 };
      row.games++; row.wins += s === 1 ? 1 : 0; row.draws += s === 0.5 ? 1 : 0;
      byDeck.set(key, row);
    }
  });

  const n = wins + losses + draws;
  const score = wins + draws * 0.5;
  const wilson = C.wilsonCI(wins, n);
  const boot = C.pairedBootstrap(scoresOurs, scoresOpp, BOOTSTRAP_B, seedBase + 17);
  const sign = C.signTest(scoresOurs, scoresOpp);
  const deckRows = [...byDeck.values()].map((r) => ({
    ...r, winrate: r.games ? +(r.wins / r.games).toFixed(4) : 0,
  }));
  return {
    baseline, games: n, wins, losses, draws, failures,
    winrate: n ? +(score / n).toFixed(4) : 0,
    wilson95: wilson,
    pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B },
    signTest: sign,
    byDeck: deckRows,
  };
}

// ---------------------------------------------------------------- 门禁

/** 门禁：候选 vs 固定基线；仅 pass 更新 acceptedRef。 */
function decideGate(stats) {
  const n = stats.games;
  const wr = stats.winrate;
  const wilson = stats.wilson95;
  const boot = stats.pairedBootstrap95;
  const passLower = 0.50, passPoint = 0.52;
  let decision;
  if (n < GATE_MIN_GAMES) decision = 'undecided';
  else if (wilson.lower >= passLower && boot.ci95[0] >= 0 && wr >= passPoint) decision = 'pass';
  else if (wr < 0.5 || boot.ci95[1] < 0) decision = 'reject';
  else decision = 'hold';

  const recommendation = {
    pass: '门禁下界过线：允许回灌 src/v5/expert-weights.js（CI/配对检验见 gate JSON；本闭环未直接改写权重文件，需 CI/人工二次确认）。',
    hold: '未达门禁下界但点估略占优：保留上一代，继续产局/训练后复测。',
    reject: '候选未击败固定基线：拒绝回灌，回退上一代快照。',
    undecided: '样本不足（n<门禁下限）：CI 跨越阈值，先扩大对局再判门禁；当前不回灌。',
  }[decision];
  return { decision, recommendation, gateMinGames: GATE_MIN_GAMES };
}

// ---------------------------------------------------------------- 弱项汇总

function buildWeakReport(episodes, evalByBaseline, weakMix) {
  const byDeck = new Map();
  const byHero = new Map();
  for (const ep of episodes) {
    const row = byDeck.get(ep.deckId) || { id: ep.deckId, label: ep.deckName, heroId: ep.heroId, archetype: ep.archetype, games: 0, wins: 0, draws: 0, decisions: 0 };
    row.games++; row.wins += ep.outcome === 1 ? 1 : 0; row.draws += ep.outcome === 0.5 ? 1 : 0; row.decisions += ep.records.length;
    byDeck.set(ep.deckId, row);
    const h = byHero.get(ep.heroId) || { heroId: ep.heroId, games: 0, wins: 0, draws: 0 };
    h.games++; h.wins += ep.outcome === 1 ? 1 : 0; h.draws += ep.outcome === 0.5 ? 1 : 0;
    byHero.set(ep.heroId, h);
  }
  const weakIds = new Set(weakMix.map((w) => w.id));
  const weakRows = [...byDeck.values()].filter((r) => weakIds.has(r.id)).map((r) => ({
    ...r, winrate: r.games ? +(r.wins / r.games).toFixed(4) : 0,
  }));
  const heroRows = [...byHero.values()].map((r) => ({
    ...r, winrate: r.games ? +(r.wins / r.games).toFixed(4) : 0,
  }));
  return {
    producedAt: new Date().toISOString(),
    weakDecks: weakRows,
    byHero: heroRows,
    evalByBaseline: Object.fromEntries(Object.entries(evalByBaseline).map(([k, v]) => [k, {
      games: v.games, winrate: v.winrate, wilson95: v.wilson95, pairedBootstrap95: v.pairedBootstrap95, byDeck: v.byDeck,
    }])),
  };
}

// ---------------------------------------------------------------- 主循环

async function main() {
  const pool = await C.loadDeckPool();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
  const weak = C.buildWeakMix(pool.decks);
  const loopDecks = fixedLoopDecks(sel.decks, LOOP_EVAL_DECKS);

  const status0 = loadStatus() || {};
  let round = Number(status0.round || 0);
  let nextSeed = Number(status0.nextSeed || SEED_BASE);
  const base = status0.base || { games: 0, decisions: 0, failures: 0 };

  const league = new LeaguePool({ maxSize: 8, seed: SEED_BASE });
  const acceptedRef = status0.acceptedRef || null;
  let prevModel = null;
  if (acceptedRef && fs.existsSync(acceptedRef)) {
    try { prevModel = P.deserialize(C.loadJson(acceptedRef, {})); } catch { prevModel = null; }
  }
  if (!prevModel) prevModel = P.mkModel({ seed: SEED_BASE });

  const curve = C.loadJson(CURVE_PATH, { curve: [] }).curve || [];
  const deadline = Date.now() + DURATION_SEC * 1000;

  console.log(`[v75-loop] resume=${ARGS.resume} startRound=${round} games/round=${GAMES_PER_ROUND} eval/deck=${EVAL_GAMES_PER_DECK} gateMin=${GATE_MIN_GAMES} workers=${WORKERS} epochs=${TRAIN_EPOCHS} device=${PPO_DEVICE} smoke=${SMOKE}`);

  for (let r = 0; r < ROUNDS; r++) {
    if (Date.now() > deadline) { console.log('[v75-loop] 到达 duration 上限，停在本轮前。'); break; }
    round++;
    const t0 = Date.now();
    saveStatus({ running: true, round, nextSeed, phase: 'produce', base, league: league.list() });

    // 1) 分批产局（CPU 线程池，分波出让事件循环；受 deadline 约束）
    const leagueSnaps = Object.fromEntries(league.snapshots.map((s) => [s.id, s.model]));
    const prodPool = new Pool({ modelSnap: P.snapshot(prevModel), leagueSnaps });
    const episodes = [];
    let failures = 0;
    const tasks = buildProductionTasks(round, base.games, GAMES_PER_ROUND, sel, weak.mix, league);
    for (let wi = 0; wi < tasks.length; wi += WAVE_SIZE) {
      if (Date.now() > deadline) { console.log(`[v75-loop] 产局到达 deadline，本轮已收 ${episodes.length}/${tasks.length} 局。`); break; }
      const wave = tasks.slice(wi, wi + WAVE_SIZE);
      const waveRes = await Promise.all(wave.map((t) => prodPool.submit(t)));
      wave.forEach((task, i) => {
        const ep = waveRes[i];
        if (ep.failure) failures++;
        episodes.push({
          ...ep, episodeId: task.id, modelSide: task.modelSide, deckId: task.deckA.id,
          deckName: task.deckA.name, heroId: task.deckA.heroId, archetype: task.deckA.archetype,
          opponent: task.opponentName, tier: task.tier,
        });
      });
    }
    await prodPool.terminate();

    const decisions = episodes.reduce((s, e) => s + e.records.length, 0);
    const trajPath = writeTrajectory(round, episodes);

    // 2) 训练：JS 在线更新 + PPO（CPU 优先，避免与后台 GPU 训练抢占）
    const candidate = P.deserialize(P.serialize(prevModel, { weightsVersion: `v75-r${round}` }));
    const jsTrain = jsTrainStep(candidate, prevModel, episodes);
    const ckptDir = path.join(C.CKPT_DIR, `round-${String(round).padStart(3, '0')}`);
    fs.mkdirSync(ckptDir, { recursive: true });
    C.atomicWrite(path.join(ckptDir, 'candidate.json'), P.serialize(candidate, { weightsVersion: `v75-candidate-r${round}`, note: '闭环候选快照；门禁结果见 gate。' }));
    const ppo = await runPpo(trajPath, ckptDir, TRAIN_EPOCHS);

    // 3) 固定小集评测：候选 vs greedy/score + 门禁基线（并行 + 子集轮换）
    saveStatus({ phase: 'eval', round, nextSeed: nextSeed + episodes.length, base: { ...base, games: base.games + episodes.length, decisions: base.decisions + decisions, failures: base.failures + failures } });
    const evalPool = new Pool({ modelSnap: P.snapshot(candidate), prevSnap: P.snapshot(prevModel), leagueSnaps: {} });
    const roundRot = round % loopDecks.length;
    const miniEval = {
      greedy: await evalAgainst(evalPool, loopDecks, 'greedy', EVAL_GAMES_PER_DECK, SEED_BASE + 500000, roundRot),
      score: await evalAgainst(evalPool, loopDecks, 'score', EVAL_GAMES_PER_DECK, SEED_BASE + 600000, roundRot),
    };
    // 门禁基线：score 为主判定（复用 miniEval.score），v65-anchor 作参考；vsPrev 为改进对照。
    const gateAnchor = await evalAgainst(evalPool, loopDecks, 'v65-anchor', EVAL_GAMES_PER_DECK, SEED_BASE + 900000, roundRot);
    const gatePrev = await evalAgainst(evalPool, loopDecks, 'prev', EVAL_GAMES_PER_DECK, SEED_BASE + 950000, roundRot);
    await evalPool.terminate();

    const gateDecision = decideGate(miniEval.score);
    const gate = {
      primary: 'score',
      score: miniEval.score, greedy: miniEval.greedy, anchor: gateAnchor, prev: gatePrev,
      ...gateDecision,
    };

    // 4) 发布 / 回灌：仅 pass 更新 acceptedRef
    let acceptedFile = acceptedRef;
    if (gate.decision === 'pass') {
      acceptedFile = path.join(ACCEPT_DIR, `latest-r${round}.json`);
      C.atomicWrite(acceptedFile, P.serialize(candidate, { weightsVersion: `v75-accepted-r${round}`, opponentMix: null, note: 'v76 门禁通过快照；未回灌 expert-weights.js。' }));
      league.add(`round-${round}`, P.snapshot(candidate));
      prevModel = candidate;
    } else {
      league.add(`round-${round}-hold`, P.snapshot(prevModel));
    }

    base.games += episodes.length; base.decisions += decisions; base.failures += failures;
    nextSeed += episodes.length;

    const weakReport = buildWeakReport(episodes, { greedy: miniEval.greedy, score: miniEval.score }, weak.mix);
    C.atomicWrite(WEAK_REPORT_PATH, weakReport);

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
      eval: miniEval, gate,
      weakReport: {
        weakDecks: weakReport.weakDecks, byHero: weakReport.byHero,
        evalWeak: Object.fromEntries(Object.entries(weakReport.evalByBaseline).map(([k, v]) => [k, v.byDeck])),
      },
      leagueSize: league.snapshots.length,
      ppoCheckpoint: path.join(ckptDir, 'ppo-checkpoint.pt'),
      finishedAt: new Date().toISOString(),
    };
    curve.push(entry);
    C.atomicWrite(CURVE_PATH, { schema: 'v76-loop-curve/1', updatedAt: new Date().toISOString(), engine: 'js-engine + ppo-cpu/cuda', curve });

    saveStatus({
      running: true, round, nextSeed, phase: 'done', base, acceptedRef: acceptedFile,
      league: league.list(), gate: { decision: gate.decision, winrate: gate.score.winrate, ci95: gate.score.pairedBootstrap95.ci95, atRound: round },
      lastCheckpoint: { round, file: entry.ppoCheckpoint, decisions, gate: gate.decision },
    });

    console.log(`[v75-loop] round=${round} games=${episodes.length} decisions=${decisions} gate=${gate.decision} wr(score)=${gate.score.winrate} CI=${JSON.stringify(gate.score.pairedBootstrap95.ci95)} ppo=${ppo.summary ? 'trained' : 'skipped'} wall=${entry.wallSec}s`);
  }

  saveStatus({ running: false, round, nextSeed, base, finishedAt: new Date().toISOString() });
  console.log(`[v75-loop] 结束：累计对局 ${base.games}，决策 ${base.decisions}，失败 ${base.failures}`);
}

main().catch((e) => { console.error('[v75-loop] 错误:', e && e.stack || e); try { saveStatus({ running: false }); } catch { } process.exit(1); });
