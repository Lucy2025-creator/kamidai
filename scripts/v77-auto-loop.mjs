// KAMIDAI v7.7 · 在线策略闭环编排（scripts/v77-auto-loop.mjs）
//
// 每轮阶段：分批产局（CPU 线程池，workers ≤4）→ 轨迹落盘 → JS 在线 actor-critic 更新 + CPU PPO（v77 修复版）
//   → 固定小集评测（并行 + 子集轮换）→ 门禁（Wilson/配对 CI）→ acceptedRef 判定 → 曲线/看板落盘。
//
// v77 相对 v76 的闭环修复：
//   · 工作候选（workingModel）跨轮保留：即便本轮 reject/hold，候选也作为下一轮产局/评测的起点，
//     策略逐轮累积；只有 gate 通过才更新 acceptedRef 并允许回灌 expert-weights.js（本闭环不直接改写该文件）。
//   · 评测基线：greedy / score / prev-gen（上一轮工作模型快照），各出配对胜率 + Wilson 95%CI + 配对 bootstrap 95%CI。
//   · PPO v77：掩码补零、观测归一化、优势裁剪/回报归一化、PPO+BC 混合、低 LR/2 epoch、anchor KL。
//   · 后台另有 14M 全量训练与 fast pipeline：本闭环不停止/重启它们；PPO 默认 CPU，HsSim 并发 ≤4，不抢 GPU。
//
// 合规：不修改 src/、expert-weights.js；门禁只输出结果与建议；未跑完的大样本如实标注。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as P from '../src/v5/v74-policy.js';
import * as Bridge from './v77-policy-bridge.mjs';
import { LeaguePool } from './v75-az-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;
const PY_EXE = path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
const PPO_SCRIPT = path.join(ROOT, 'training', 'v77', 'train', 'ppo_train.py');
const LOOP_DIR = path.join(ROOT, 'training', 'v77', 'loop');
const TRAJ_DIR = path.join(LOOP_DIR, 'trajectory');
const CKPT_DIR = path.join(LOOP_DIR, 'checkpoints');
const WORKER_FILE = path.join(LOOP_DIR, 'v77-worker.mjs');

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
const DURATION_SEC = Number(ARGS['duration-sec'] || 5400);
// 非冒烟默认每轮 5000 局（真实对局；距 1000w 局级目标仍为框架口径，未跑完如实标注）。
const GAMES_PER_ROUND = Number(ARGS['games-per-round'] || (SMOKE ? 8 : 5000));
const TRAIN_EPOCHS = Number(ARGS['train-epochs'] || (SMOKE ? 2 : 2));
const EVAL_GAMES_PER_DECK = Number(ARGS['eval-games-per-deck'] || (SMOKE ? 2 : 5));
const GATE_MIN_GAMES = Number(ARGS['gate-min-games'] || (SMOKE ? 40 : 240));
const WORKERS = Math.max(1, Math.min(Number(ARGS.workers || 2), 4)); // CPU 并发上限 ≤4（pilot 默认 2，不抢 v3）
// HP 对手池预留接口：HP 轨迹由另一 agent 产出；闭环只按 snapshotId 引用，不直接改 HP bridge。
// 待 HP 桥接提供快照后，把 snapshotId 填入即可作为联赛对手；当前回退 score 启发式。
const HP_OPPONENT = { kind: 'hp', snapshotId: null };
const WAVE_SIZE = Math.max(WORKERS, Number(ARGS['wave-size'] || WORKERS * 8));
const WEAK_FRAC = Number(ARGS['weak-frac'] ?? 0.5); // 弱项过采样占比：模型侧优先点名牌组
const BOOTSTRAP_B = Number(ARGS.bootstrap || 1000);
const SEED_BASE = Number(ARGS['seed-base'] || 770101);
const PPO_DEVICE = String(ARGS.device || 'cpu'); // 后台 GPU 训练在跑，默认 CPU 避免抢占
const LOOP_HIDDEN = Number(ARGS.hidden || 128); // 同构网隐层宽度（JS/Python 一致，20/16 契约不变）
const LOOP_EVAL_DECKS = Number(ARGS['loop-eval-decks'] || 24);
// 产局对手倾斜：向短板开源对手 uct-strong/score/greedy 加权（mcts/lookahead 仅少量兜底）。
const OPP_MIX = [
  { name: 'uct-strong', weight: 0.30 },
  { name: 'score', weight: 0.30 },
  { name: 'greedy', weight: 0.25 },
  { name: 'mcts', weight: 0.075 },
  { name: 'lookahead', weight: 0.075 },
];
// 弱职业过采样（模型侧牌组优先）：hunter/paladin/shaman/DK。
const WEAK_HEROES = ['hunter', 'paladin', 'shaman', 'deathknight'];

const STATUS_PATH = path.join(LOOP_DIR, 'status.json');
const CURVE_PATH = path.join(LOOP_DIR, 'curve.json');
const WEAK_REPORT_PATH = path.join(LOOP_DIR, 'weak-report.json');
const ACCEPT_DIR = path.join(CKPT_DIR, 'accepted');
fs.mkdirSync(TRAJ_DIR, { recursive: true });
fs.mkdirSync(CKPT_DIR, { recursive: true });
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

// ---------------------------------------------------------------- 线程池

class Pool {
  constructor(initData) {
    this.workers = [];
    this.free = [];
    this.queue = [];
    for (let i = 0; i < WORKERS; i++) {
      const w = new Worker(WORKER_FILE, { workerData: initData });
      w.on('error', (e) => console.error('[v77-loop] worker 错误:', e && e.message));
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

// ---------------------------------------------------------------- 产局编排

function fixedLoopDecks(all, n) {
  const byHero = new Map(C.HERO_IDS.map((h) => [h, []]));
  for (const d of all) if (byHero.has(d.heroId)) byHero.get(d.heroId).push(d);
  const out = [];
  for (const h of C.HERO_IDS) for (const d of byHero.get(h).slice(0, 2)) if (!out.includes(d)) out.push(d);
  let i = 0;
  while (out.length < n && i < all.length) { if (!out.includes(all[i])) out.push(all[i]); i++; }
  return out.slice(0, n);
}

function pickWeakDeck(weakMix, poolDecks, rng) {
  const total = weakMix.reduce((s, w) => s + w.weight, 0) || 1;
  let r = rng() * total;
  for (const w of weakMix) { r -= w.weight; if (r <= 0) return w; }
  return weakMix[weakMix.length - 1] || poolDecks[0];
}

// 按上一轮实测胜率自适应加权：胜率越低权重越大（平方放大弱项差异），缺观测的牌组保留基准权重。
function adaptiveWeakMix(weakMix, weakReport) {
  const reportWr = new Map((weakReport?.weakDecks || []).map((w) => [w.id, w.winrate]));
  const out = weakMix.map((w) => {
    const wr = reportWr.get(w.id);
    const score = wr == null ? 0.5 : Math.max(0, 1 - wr);
    const weight = score * score + 0.05;
    return { ...w, weight: +weight.toFixed(4), observedWr: wr ?? null };
  });
  const tot = out.reduce((s, w) => s + w.weight, 0);
  out.forEach((w) => { w.weight = +(w.weight / tot).toFixed(4); });
  return out;
}

function pickOpponent(rng) {
  const total = OPP_MIX.reduce((s, w) => s + w.weight, 0) || 1;
  let r = rng() * total;
  for (const w of OPP_MIX) { r -= w.weight; if (r <= 0) return w.name; }
  return OPP_MIX[OPP_MIX.length - 1].name;
}

function pickWeakHeroDeck(sel, rng) {
  const pool = sel.decks.filter((d) => WEAK_HEROES.includes(d.heroId));
  if (!pool.length) return sel.decks[0];
  return pool[Math.floor(rng() * pool.length)];
}

function buildProductionTasks(round, episodesDone, gamesThisRound, sel, weakMix, league) {
  const tasks = [];
  for (let g = 0; g < gamesThisRound; g++) {
    const rng = C.mkRng(SEED_BASE + episodesDone + g);
    const opponentName = pickOpponent(rng);

    let deckA, deckB;
    if (rng() < WEAK_FRAC) {
      // 弱项过采样：模型侧（A）50% 点名牌组、50% 弱职业牌组；B 半场 50% 弱项镜像，否则轮换普通牌组。
      deckA = rng() < 0.5 ? pickWeakDeck(weakMix, sel.decks, rng) : pickWeakHeroDeck(sel, rng);
      deckB = rng() < 0.5 ? pickWeakDeck(weakMix, sel.decks, rng) : sel.decks[(round * 7 + g + 3) % sel.decks.length];
    } else {
      deckA = sel.decks[(round * 3 + g) % sel.decks.length];
      deckB = sel.decks[(round * 11 + g + 4) % sel.decks.length];
    }
    const modelSide = g % 2 === 0 ? 'player' : 'enemy';
    const opponent = { kind: 'heuristic', name: opponentName };
    // HP 对手池预留：HP 轨迹由另一 agent 产出；桥接提供快照后填 snapshotId/snapshot 即可纳入联赛对手。
    // 当前 snapshotId 为 null，不启用；worker 对 kind='hp' 按联赛快照解析，缺失回退 score。
    if (HP_OPPONENT.snapshotId && rng() < 0.25) {
      opponent = { kind: 'hp', snapId: HP_OPPONENT.snapshotId };
    }
    tasks.push({
      id: `r${round}-ep${episodesDone + g}`,
      role: 'produce', deckA, deckB, seed: SEED_BASE + episodesDone + g, modelSide, opponent,
      tier: 'heuristic', opponentName: opponent.kind === 'hp' ? 'hp' : opponentName,
    });
  }
  return tasks;
}

// ---------------------------------------------------------------- 轨迹落盘

function writeTrajectory(round, episodes) {
  const filePath = path.join(TRAJ_DIR, `round-${String(round).padStart(3, '0')}.jsonl`);
  const lines = [];
  const SHAPING_GAMMA = 0.97;
  for (const ep of episodes) {
    const records = ep.records;
    const n = records.length;
    records.forEach((rec, i) => {
      const mask = rec.afs.map(() => 1);
      // 势能差塑形（potential-based，不改最优策略不动点）：r_t = γΦ(s_{t+1}) − Φ(s_t)；终局叠加胜负。
      const phi = Number(rec.phi ?? 0);
      const nextPhi = i < n - 1 ? Number(records[i + 1].phi ?? 0) : 0;
      let reward = SHAPING_GAMMA * nextPhi - phi;
      if (i === n - 1) reward += ep.outcome;
      lines.push(JSON.stringify({
        episodeId: ep.episodeId, player: ep.modelSide, deckId: ep.deckId,
        heroId: ep.heroId, archetype: ep.archetype, opponent: ep.opponentName, tier: ep.tier,
        obsFeatures: rec.f, actionFeatures: rec.afs, legalMask: mask, action: rec.action,
        oldLogp: Math.log(Math.max(1e-9, rec.piOld)),
        reward: +reward.toFixed(5), value: rec.value, done: i === n - 1,
      }));
    });
  }
  fs.writeFileSync(filePath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
  return filePath;
}

// ---------------------------------------------------------------- JS 在线更新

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

function runPpo(trajPath, ckptDir, epochs, roundTag, initCkpt, replayPaths) {
  if (!fs.existsSync(PY_EXE)) return { skipped: true, reason: 'torch-cuda-venv python 不存在' };
  return new Promise((resolve) => {
    const args = [
      '-u', PPO_SCRIPT, '--traj', trajPath, '--out', ckptDir,
      '--epochs', String(epochs), '--batch-size', '64', '--device', PPO_DEVICE,
      '--gamma', '0.99', '--lam', '0.95', '--val-ratio', '0.2',
      '--policy-mode', 'ppo_bc', '--bc-coef', '0.6', '--lr', '1e-4', '--kl-coef', '0.02',
      '--kl-cap', '0.05', '--hidden', String(LOOP_HIDDEN), '--round-tag', String(roundTag),
    ];
    if (initCkpt && fs.existsSync(initCkpt)) args.push('--init-ckpt', initCkpt);
    const replay = (replayPaths || []).filter((p) => p && fs.existsSync(p));
    if (replay.length) args.push('--replay-traj', replay.join(':'));
    if (SMOKE) args.push('--smoke');
    const child = spawn(PY_EXE, args, {
      cwd: ROOT,
      env: { ...process.env, TEMP: TRAJ_DIR, TMP: TRAJ_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '', stdout = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.on('data', (d) => { stdout += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch { } }, 2400000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const summaryPath = path.join(ckptDir, 'ppo-summary.json');
      const summary = C.loadJson(summaryPath, null);
      resolve({ code, summary, stderrTail: stderr.slice(-300), stdoutTail: stdout.slice(-300) });
    });
  });
}

// ---------------------------------------------------------------- 评测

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
    hold: '未达门禁下界但点估略占优：保留工作候选，继续产局/训练后复测。',
    reject: '候选未击败固定基线：拒绝回灌；工作候选仍跨轮保留继续训练。',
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

  // 弱项自适应配比：按上一轮实测胜率加权（弱项越重）；缺观测保留基准权重。
  const weakReport0 = C.loadJson(WEAK_REPORT_PATH, null);
  let adaptiveMix = adaptiveWeakMix(weak.mix, weakReport0);

  // 工作模型：跨轮保留。resume 时从工作快照恢复；否则冷启动随机网。
  let workingModel = null;
  if (status0.workingSnap && fs.existsSync(status0.workingSnap)) {
    try { workingModel = P.deserialize(C.loadJson(status0.workingSnap, {})); } catch { workingModel = null; }
  }
  if (!workingModel) workingModel = P.mkModel({ seed: SEED_BASE });

  const curve = C.loadJson(CURVE_PATH, { curve: [] }).curve || [];
  const deadline = Date.now() + DURATION_SEC * 1000;

  console.log(`[v77-loop] resume=${ARGS.resume} startRound=${round} games/round=${GAMES_PER_ROUND} eval/deck=${EVAL_GAMES_PER_DECK} gateMin=${GATE_MIN_GAMES} workers=${WORKERS} epochs=${TRAIN_EPOCHS} device=${PPO_DEVICE} smoke=${SMOKE}`);

  for (let r = 0; r < ROUNDS; r++) {
    if (Date.now() > deadline) { console.log('[v77-loop] 到达 duration 上限，停在本轮前。'); break; }
    round++;
    const t0 = Date.now();
    saveStatus({ running: true, round, nextSeed, phase: 'produce', base, league: league.list() });

    // 1) 分批产局（CPU 线程池，分波出让事件循环；受 deadline 约束）
    const leagueSnaps = Object.fromEntries(league.snapshots.map((s) => [s.id, s.model]));
    if (HP_OPPONENT.snapshot) leagueSnaps[HP_OPPONENT.snapshotId] = HP_OPPONENT.snapshot; // HP 对手池预留
    const prodPool = new Pool({ modelSnap: P.snapshot(workingModel), leagueSnaps });
    const episodes = [];
    let failures = 0;
    const tasks = buildProductionTasks(round, base.games, GAMES_PER_ROUND, sel, adaptiveMix, league);
    for (let wi = 0; wi < tasks.length; wi += WAVE_SIZE) {
      if (Date.now() > deadline) { console.log(`[v77-loop] 产局到达 deadline，本轮已收 ${episodes.length}/${tasks.length} 局。`); break; }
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

    // 2) 训练：CPU PPO（同构 pointer 头）→ 导出 JS 可回灌权重 → 在 JS 引擎加载为候选策略
    const prevSnap = P.snapshot(workingModel); // prev-gen 评测基准：本轮更新前的工作模型
    const ckptDir = path.join(CKPT_DIR, `round-${String(round).padStart(3, '0')}`);
    fs.mkdirSync(ckptDir, { recursive: true });
    // 跨轮 warm start：取此前最近一个存在的 Python 检查点续训（容忍中断/跳轮；首轮无历史则随机初始化）。
    const prevCkpt = fs.readdirSync(CKPT_DIR)
      .filter((d) => /^round-\d+$/.test(d))
      .map((d) => ({ n: Number(d.match(/\d+/)[0]), f: path.join(CKPT_DIR, d, 'ppo-checkpoint.pt') }))
      .filter((x) => x.n < round && fs.existsSync(x.f))
      .sort((a, b) => b.n - a.n)[0]?.f || null;
    const initCkpt = prevCkpt;
    // replay：最近两轮轨迹作为 BC 防遗忘数据（只监督动作，不参与 PPO 优势更新）；
    // 仅保留最近 2 轮，避免历史回放累积过大导致 CPU 训练超时/内存压力。
    const replayPaths = fs.readdirSync(TRAJ_DIR)
      .filter((f) => /^round-\d+\.jsonl$/.test(f))
      .map((f) => ({ f, n: Number(f.match(/\d+/)[0]) }))
      .filter((x) => x.n < round)
      .sort((a, b) => a.n - b.n)
      .slice(-2)
      .map((x) => path.join(TRAJ_DIR, x.f));
    const ppo = await runPpo(trajPath, ckptDir, TRAIN_EPOCHS, round, initCkpt, replayPaths);

    // 回灌：把 Python 训练出的权重加载进 JS 模型；PPO 失败时回退到当前工作模型，保证闭环不中断。
    let candidate;
    let loadFallback = false;
    const modelJsonPath = ppo.summary?.modelPath || path.join(ckptDir, 'policy-model.json');
    if (fs.existsSync(modelJsonPath)) {
      try {
        candidate = Bridge.loadModelFromModelJson(C.loadJson(modelJsonPath, {}));
      } catch (e) {
        loadFallback = true;
        candidate = P.deserialize(P.serialize(workingModel, { weightsVersion: `v77-r${round}` }));
        console.error('[v77-loop] Python 权重加载失败，回退工作模型:', e && e.message);
      }
    } else {
      loadFallback = true;
      candidate = P.deserialize(P.serialize(workingModel, { weightsVersion: `v77-r${round}` }));
    }
    C.atomicWrite(path.join(ckptDir, 'candidate.json'), Bridge.serializeModel(candidate, { weightsVersion: `v77-candidate-r${round}`, note: 'v77 闭环候选（Python 同构头回灌 JS）；门禁结果见 gate。' }));
    const ppoFallback = ppo.summary || { skipped: ppo.skipped, reason: ppo.reason, code: ppo.code, stderrTail: ppo.stderrTail, stdoutTail: ppo.stdoutTail };
    const jsTrain = { updates: 0, policyLoss: 0, valueLoss: 0, entropy: 0, kl: 0, decisions: episodes.reduce((s, e) => s + e.records.length, 0), ppoLoaded: !loadFallback };

    // 3) 固定小集评测：候选 vs greedy/score/prev-gen（并行 + 子集轮换）
    saveStatus({ phase: 'eval', round, nextSeed: nextSeed + episodes.length, base: { ...base, games: base.games + episodes.length, decisions: base.decisions + decisions, failures: base.failures + failures } });
    const evalPool = new Pool({ modelSnap: P.snapshot(candidate), prevSnap, leagueSnaps: {} });
    const roundRot = round % loopDecks.length;
    const miniEval = {
      greedy: await evalAgainst(evalPool, loopDecks, 'greedy', EVAL_GAMES_PER_DECK, SEED_BASE + 500000, roundRot),
      score: await evalAgainst(evalPool, loopDecks, 'score', EVAL_GAMES_PER_DECK, SEED_BASE + 600000, roundRot),
      uct: await evalAgainst(evalPool, loopDecks, 'uct-strong', EVAL_GAMES_PER_DECK, SEED_BASE + 700000, roundRot),
      prev: await evalAgainst(evalPool, loopDecks, 'prev', EVAL_GAMES_PER_DECK, SEED_BASE + 950000, roundRot),
    };
    await evalPool.terminate();

    const gateDecision = decideGate(miniEval.score);
    const gate = {
      primary: 'score',
      score: miniEval.score, greedy: miniEval.greedy, uct: miniEval.uct, prev: miniEval.prev,
      ...gateDecision,
    };

    // 4) 发布 / 回灌：仅 pass 更新 acceptedRef；工作候选无论结果都跨轮保留
    let acceptedFile = acceptedRef;
    if (gate.decision === 'pass') {
      acceptedFile = path.join(ACCEPT_DIR, `latest-r${round}.json`);
      C.atomicWrite(acceptedFile, P.serialize(candidate, { weightsVersion: `v77-accepted-r${round}`, opponentMix: null, note: 'v77 门禁通过快照；未回灌 expert-weights.js。' }));
      league.add(`round-${round}`, P.snapshot(candidate));
      workingModel = candidate;
    } else {
      league.add(`round-${round}-hold`, P.snapshot(workingModel));
      workingModel = candidate; // v77 修复：候选不丢弃，作为下一轮起点
    }

    base.games += episodes.length; base.decisions += decisions; base.failures += failures;
    nextSeed += episodes.length;

    const weakReport = buildWeakReport(episodes, { greedy: miniEval.greedy, score: miniEval.score, uct: miniEval.uct, prev: miniEval.prev }, weak.mix);
    C.atomicWrite(WEAK_REPORT_PATH, weakReport);
    adaptiveMix = adaptiveWeakMix(weak.mix, weakReport); // 下一轮按本轮弱项胜率更新配比

    const ppoFinal = ppo.summary?.final || null;
    const trainVal = ppoFinal ? {
      train_n: ppoFinal.train_n, val_n: ppoFinal.val_n,
      train_policy_loss: ppoFinal.policy_loss, train_value_loss: ppoFinal.value_loss,
      val_policy_ce: ppoFinal.val_policy_ce, val_top1: ppoFinal.val_top1, val_value_mse: ppoFinal.val_value_mse,
      approx_kl: ppoFinal.approx_kl, anchor_kl: ppoFinal.anchor_kl, clipfrac: ppoFinal.clipfrac, entropy: ppoFinal.entropy,
      warmStart: ppo.summary?.warmStart ?? null,
      earlyStop: ppo.summary?.earlyStop ?? false,
      replayDecisions: ppo.summary?.replayDecisions ?? 0, klCap: ppo.summary?.klCap ?? null,
    } : null;
    const workingSnapFile = path.join(CKPT_DIR, `working-r${String(round).padStart(3, '0')}.json`);
    C.atomicWrite(workingSnapFile, P.serialize(workingModel, { weightsVersion: `v77-working-r${round}`, note: 'v77 跨轮工作模型快照。' }));

    const entry = {
      round, atGames: base.games, decisions, games: episodes.length, failures,
      wallSec: +((Date.now() - t0) / 1000).toFixed(1),
      samples: { episodes: episodes.length, decisions, train_n: trainVal?.train_n ?? null, val_n: trainVal?.val_n ?? null },
      train: { js: jsTrain, ppo: ppoFallback },
      trainVal,
      eval: miniEval, gate,
      weakReport: {
        weakDecks: weakReport.weakDecks, byHero: weakReport.byHero,
        evalWeak: Object.fromEntries(Object.entries(weakReport.evalByBaseline).map(([k, v]) => [k, v.byDeck])),
      },
      leagueSize: league.snapshots.length,
      ppoCheckpoint: path.join(ckptDir, 'ppo-checkpoint.pt'),
      workingSnap: workingSnapFile,
      finishedAt: new Date().toISOString(),
    };
    curve.push(entry);
    C.atomicWrite(CURVE_PATH, { schema: 'v77-loop-curve/1', updatedAt: new Date().toISOString(), engine: 'js-engine + ppo-cpu', curve });

    saveStatus({
      running: true, round, nextSeed, base, acceptedRef: acceptedFile, workingSnap: workingSnapFile,
      league: league.list(), gate: { decision: gate.decision, winrate: gate.score.winrate, ci95: gate.score.pairedBootstrap95.ci95, atRound: round },
      lastCheckpoint: { round, file: entry.ppoCheckpoint, decisions, gate: gate.decision },
    });

    console.log(`[v77-loop] round=${round} games=${episodes.length} decisions=${decisions} gate=${gate.decision} wr(score)=${gate.score.winrate} CI=${JSON.stringify(gate.score.pairedBootstrap95.ci95)} ppo=${ppo.summary ? 'trained' : 'skipped'} wall=${entry.wallSec}s`);
  }

  saveStatus({ running: false, round, nextSeed, base, finishedAt: new Date().toISOString() });
  console.log(`[v77-loop] 结束：累计对局 ${base.games}，决策 ${base.decisions}，失败 ${base.failures}`);
}

main().catch((e) => { console.error('[v77-loop] 错误:', e && e.stack || e); try { saveStatus({ running: false }); } catch { } process.exit(1); });
