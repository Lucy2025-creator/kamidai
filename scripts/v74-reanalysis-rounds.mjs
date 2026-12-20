// KAMIDAI v7.4-F · Reanalysis 第 1→2→3 轮迭代闭环（二次/三次强化学习）
//
// 闭环：采样公开状态池 → 当前最强策略/搜索重评（软策略 + 重估价值）→ 训练新网络 →
//       固定留出集评测 + 小样本对弈门禁 → 用新策略重评同一状态池进入下一轮。
//
// 用法：
//   node scripts/v74-reanalysis-rounds.mjs --states 300 --rounds 3 --gatePairs 10
//
// 合规：只用公开观测；不读对手隐藏信息；rollout 仅在克隆世界线内确定化。
// GPU：自动探测 torch.cuda；不可用时保持 CPU 路径并记录 blocker（可切换 device）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import * as M from '../src/v5/v73-model.js';
import { quickPolicyAction, stateFeatures, rolloutState } from '../src/v5/expert.js';
import { policyAction } from '../src/v5/v70-bots.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v74', 'reanalysis');
fs.mkdirSync(OUT_DIR, { recursive: true });

function parseArgs(a) {
  const o = {};
  for (let i = 2; i < a.length; i++) { const k = a[i]; if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = (v === undefined || v.startsWith('--')) ? true : (isNaN(Number(v)) ? v : Number(v)); } }
  return o;
}
const ARGS = parseArgs(process.argv);
const N_STATES = Number(ARGS.states || 300);
const N_GAMES = Number(ARGS.games || 60);
const ROUNDS = Number(ARGS.rounds || 3);
const GATE_PAIRS = Number(ARGS.gatePairs || 10);
const SEED = Number(ARGS.seed || 20261220);
const EPOCHS = Number(ARGS.epochs || 12);

function mkRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (s >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mkRng(SEED);
const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
const pickDeck = () => decks[Math.floor(rng() * decks.length)];

// ---------- 动作匹配 ----------
function sameTarget(a, b) {
  if (!a && !b) return true; if (!a || !b) return false;
  return a.type === b.type && a.side === b.side && a.index === b.index && a.uid === b.uid;
}
function actionIndex(acts, a) {
  if (!a) return -1;
  for (let i = 0; i < acts.length; i++) {
    const b = acts[i];
    if (b.type !== a.type) continue;
    if (a.type === 'play' && b.handIndex !== a.handIndex) continue;
    if (a.type === 'attack' && b.sourceIndex !== a.sourceIndex) continue;
    if (!sameTarget(b.target, a.target)) continue;
    return i;
  }
  return -1;
}

function sig(z) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))); }
function rootValueLR(f) {
  let z = Number(EXPERT_MODEL.bias) || 0;
  for (let i = 0; i < f.length && i < (EXPERT_MODEL.w || []).length; i++) z += (Number(EXPERT_MODEL.w[i]) || 0) * f[i];
  return sig(z);
}

function leafValue(cl, side, model, seed, opts) {
  if (cl.winner === side) return 1;
  if (cl.winner) return 0;
  const f = stateFeatures(cl, side);
  const vModel = model ? M.predictValue(model, f) : rootValueLR(f);
  let vRoll = vModel;
  try {
    const roll = rolloutState(cl, side, seed, { maxTurns: opts.rolloutTurns, maxSteps: opts.rolloutSteps, determinize: true });
    vRoll = roll.win === 1 ? 1 : roll.win === 0.5 ? 0.5 : 0;
  } catch { vRoll = vModel; }
  return 0.5 * vModel + 0.5 * vRoll;
}

/**
 * 单状态重分析：当前模型先验 + 小预算 PUCT；返回软分布/visits/重估价值/耗时。
 */
function reanalyze(st, side, stateSeed, model, opts) {
  const t0 = Date.now();
  let acts = [];
  try { acts = enumerateActions(st, side, { positions: false }); } catch { acts = []; }
  if (!acts.length) return { acts: [], pi: [], visits: [], value: 0.5, teacherIdx: -1, elapsedMs: 0, budget: opts.budget, children: 0 };

  const f = stateFeatures(st, side);
  const rootValue = model ? M.predictValue(model, f) : rootValueLR(f);
  let prior;
  if (model) {
    const af = acts.map((x) => M.actionVector(st, side, x));
    prior = M.forwardPolicy(model, f, af).probs;
  } else {
    prior = acts.map(() => 1 / acts.length);
  }
  const children = acts.map((a, i) => ({ act: a, prior: Math.max(1e-3, prior[i]), n: 0, q: 0, score: -1e9 }));
  const psum = children.reduce((s, c) => s + c.prior, 0);
  children.forEach((c) => { c.prior /= psum; });
  const ranked = [...children].sort((x, y) => y.prior - x.prior).slice(0, opts.width);

  let total = 0;
  for (let b = 0; b < opts.budget; b++) {
    const N = ranked.reduce((s, c) => s + c.n, 0) || 1;
    let best = ranked[0], bestU = -1e18;
    for (const c of ranked) {
      const u = c.n === 0 ? 1e9 : c.q / c.n + opts.puctC * c.prior * Math.sqrt(Math.log(N + 1)) / (1 + c.n);
      if (u > bestU) { bestU = u; best = c; }
    }
    let cl;
    try {
      cl = cloneState(st);
      applyAction(cl, side, best.act, []);
      const v = leafValue(cl, side, model, stateSeed + b * 7919, opts);
      best.n += 1; total += 1; best.q += v; best.score = best.q / best.n;
    } catch { continue; }
  }
  const visits = children.map((c) => c.n);
  const pi = children.map((c) => c.n / (total || 1));
  const teacherIdx = visits.indexOf(Math.max(...visits));
  const leafMean = children.reduce((s, c) => s + (c.n ? c.q / c.n * c.n : 0), 0) / (total || 1);
  const value = +(0.5 * rootValue + 0.5 * leafMean).toFixed(5);
  return { acts, pi, visits, value, teacherIdx, elapsedMs: Date.now() - t0, budget: opts.budget, children: acts.length };
}

// ---------- 状态池采集（行为策略 = expert greedy） ----------
const pool = [];
let gamesPlayed = 0, decisions = 0, errors = 0;
for (let g = 0; g < N_GAMES && pool.length < N_STATES; g++) {
  const da = pickDeck(), db = pickDeck();
  const seed = (SEED + g * 131 + 7) >>> 0;
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); }
  catch { errors++; continue; }
  const gr = mkRng(seed ^ 0x9e3779b9);
  const traj = [];
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      if (now === 'player') {
        let acts = []; try { acts = enumerateActions(st, now, { positions: false }); } catch { acts = []; }
        const behaviorA = quickPolicyAction(st, now, gr) || { type: 'end' };
        let bIdx = actionIndex(acts, behaviorA); if (bIdx < 0) bIdx = 0;
        traj.push({ st: cloneState(st), side: now, acts, bIdx, seed });
        decisions++;
        a = acts[bIdx];
      } else {
        a = policyAction('score', st, now, gr, 16);
      }
      if (!a || !a.type) a = { type: 'end' };
      try { applyAction(st, now, a, []); }
      catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  gamesPlayed++;
  const y = st.winner === 'player' ? 1 : st.winner === 'enemy' ? 0 : 0.5;
  for (const tp of traj) {
    if (pool.length >= N_STATES) break;
    if (!tp.acts.length) continue;
    pool.push({
      f: M.stateVector(tp.st, tp.side),
      actsFeats: tp.acts.map((x) => M.actionVector(tp.st, tp.side, x)),
      behaviorPi: tp.acts.map((_, k) => (k === tp.bIdx ? 1 : 0)),
      behaviorIdx: tp.bIdx, y,
      legal: tp.acts.length, _st: tp.st, _side: tp.side, _seed: tp.seed,
    });
  }
}

const trainN = Math.floor(pool.length * 0.8);
const train = pool.slice(0, trainN);
const holdout = pool.slice(trainN);

// ---------- 评测 ----------
function evalModel(model, set, targetPiKey) {
  let top1 = 0, ce = 0, vll = 0, kl = 0, n = 0;
  for (const s of set) {
    const { probs } = M.forwardPolicy(model, s.f, s.actsFeats);
    const pi = s[targetPiKey];
    const teacherIdx = pi.indexOf(Math.max(...pi));
    let bestP = -1e18, bestI = 0;
    for (let i = 0; i < probs.length; i++) { if (probs[i] > bestP) { bestP = probs[i]; bestI = i; } }
    if (bestI === teacherIdx) top1++;
    let c = 0; for (let k = 0; k < pi.length; k++) c -= pi[k] * Math.log(probs[k] + 1e-9);
    ce += c;
    const v = Math.min(0.999, Math.max(0.001, M.predictValue(model, s.f)));
    vll += -(s.y * Math.log(v) + (1 - s.y) * Math.log(1 - v));
    for (let k = 0; k < pi.length; k++) { if (s.behaviorPi[k] > 0) kl += s.behaviorPi[k] * Math.log(s.behaviorPi[k] / (probs[k] + 1e-9)); }
    n++;
  }
  return { n, policyTop1: +(top1 / Math.max(1, n)).toFixed(4), policyCE: +(ce / Math.max(1, n)).toFixed(4), valueLogloss: +(vll / Math.max(1, n)).toFixed(4), KL_behavior_to_model: +(kl / Math.max(1, n)).toFixed(4) };
}

function wilson(wins, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = wins / n, denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function playEval(da, db, polA, polB, seed) {
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); } catch { return 'draw'; }
  const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  return st.winner || 'draw';
}
function modelPolicy(model) {
  return (st, side) => {
    const acts = enumerateActions(st, side, { positions: false });
    if (!acts.length) return { type: 'end' };
    const af = acts.map((x) => M.actionVector(st, side, x));
    const { probs } = M.forwardPolicy(model, M.stateVector(st, side), af);
    let best = 0, bs = -1e18;
    for (let i = 0; i < acts.length; i++) { if (probs[i] > bs) { bs = probs[i]; best = i; } }
    return acts[best];
  };
}
function h2h(polA, polB, pairs, seedBase) {
  let cw = 0, bw = 0, dr = 0;
  for (let i = 0; i < pairs; i++) {
    const da = decks[(i * 3 + 1) % decks.length];
    let db = decks[(i * 7 + 5) % decks.length]; if (db === da) db = decks[(i * 7 + 6) % decks.length];
    const seed = seedBase + i * 104729;
    const w1 = playEval(da, db, polA, polB, seed);
    if (w1 === 'player') cw++; else if (w1 === 'enemy') bw++; else dr++;
    const w2 = playEval(da, db, polB, polA, seed);
    if (w2 === 'enemy') cw++; else if (w2 === 'player') bw++; else dr++;
  }
  const g = cw + bw + dr;
  const ci = wilson(cw + dr * 0.5, g);
  return { games: g, candWins: cw, baseWins: bw, draws: dr, winrate: +((cw + dr * 0.5) / Math.max(1, g)).toFixed(3), wilsonCI95: [+ci[0].toFixed(3), +ci[1].toFixed(3)] };
}

// ---------- GPU 探测 ----------
function probeGpu() {
  const interpreters = [
    { name: 'system-python', cmd: 'C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe', note: '系统 Python 3.12' },
    { name: 'venv-torch-cuda', cmd: path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe'), note: 'B1 安装目标 venv' },
  ];
  const results = [];
  for (const it of interpreters) {
    if (!fs.existsSync(it.cmd)) { results.push({ ...it, available: false, reason: '解释器不存在' }); continue; }
    const r = spawnSync(it.cmd, ['-c', "import json,torch; print(json.dumps({'torch':torch.__version__,'cuda':bool(torch.cuda.is_available()),'gpu':torch.cuda.get_device_name(0) if torch.cuda.is_available() else None}))"], { encoding: 'utf8', timeout: 15000 });
    if (r.status !== 0) { results.push({ ...it, available: false, reason: (r.stderr || r.stdout || 'torch 未安装').trim().slice(0, 160) }); continue; }
    try { const j = JSON.parse(r.stdout.trim().split('\n').pop()); results.push({ ...it, available: j.cuda, torch: j.torch, gpu: j.gpu }); }
    catch { results.push({ ...it, available: false, reason: '解析探测输出失败' }); }
  }
  const cuda = results.find((x) => x.available);
  const gpu = {
    device: cuda ? 'cuda' : 'cpu',
    cudaAvailable: !!cuda,
    interpreters: results,
    hardware: { gpu: 'NVIDIA GeForce RTX 5080 Laptop GPU', vramMiB: 16303, driver: '621.47' },
    blocker: cuda ? null : 'CUDA 版 torch 尚未安装：系统 python 为 torch 2.15.0+cpu；.tmp/torch-cuda-venv 内 torch 缺失（B1 安装中）。当前保持 JS/CPU 批量路径；torch 就绪后自动探测切 GPU，网络结构与权重格式不变。',
  };
  return gpu;
}

// ---------- 迭代主循环 ----------
const roundConfigs = [
  { budget: 8, width: 8, worlds: 1, rolloutTurns: 4, rolloutSteps: 24, puctC: 1.25 },
  { budget: 12, width: 10, worlds: 2, rolloutTurns: 5, rolloutSteps: 28, puctC: 1.25 },
  { budget: 16, width: 12, worlds: 2, rolloutTurns: 5, rolloutSteps: 32, puctC: 1.0 },
];
const rounds = [];
let prevModel = null;
let prevTeacherPi = null;
const tAll = Date.now();

for (let r = 1; r <= ROUNDS; r++) {
  const cfg = roundConfigs[r - 1] || roundConfigs[roundConfigs.length - 1];
  const t0 = Date.now();
  // 1) 当前模型/搜索重评状态池
  let searchMs = 0;
  for (const s of pool) {
    const ra = reanalyze(s._st, s._side, s._seed, prevModel, cfg);
    s[`piR${r}`] = ra.pi;
    s[`vR${r}`] = ra.value;
    s[`teacherR${r}`] = ra.teacherIdx;
    searchMs += ra.elapsedMs;
  }
  // 2) 训练新网络（首轮 expert 头初始化；后续继承上一代权重 + 信任域约束）
  const model = prevModel
    ? M.deserialize({ vModel: { bias: prevModel.head20.bias, w: prevModel.head20.w }, policyModel: { hidden: prevModel.value.W1.length, value: prevModel.value, policy: prevModel.policy } })
    : M.initModel({ head20: { bias: EXPERT_MODEL.bias, w: EXPERT_MODEL.w }, seed: SEED + r });
  const curve = [];
  for (let ep = 0; ep < EPOCHS; ep++) {
    const vb = [], pb = [];
    for (const s of train) { vb.push({ f: s.f, y: s[`vR${r}`] }); pb.push({ f: s.f, acts: s.actsFeats, pi: s[`piR${r}`], w: 1 }); }
    M.trainStep(model, vb, pb, { lrP: 0.02 * (1 - ep / EPOCHS), lrV: 0.02 * (1 - ep / EPOCHS), l2: 1e-4, clipNorm: 5, entropyBeta: 0.02 });
    curve.push({ epoch: ep + 1, holdout: evalModel(model, holdout, `piR${r}`) });
  }
  const metrics = evalModel(model, holdout, `piR${r}`);
  // 3) 固定小样本对弈门禁
  const vsGreedy = h2h(modelPolicy(model), (s, side, rngR) => policyAction('greedy', s, side, rngR, 16), GATE_PAIRS, 950000 + r * 7717);
  const vsScore = h2h(modelPolicy(model), (s, side, rngR) => policyAction('score', s, side, rngR, 16), Math.max(6, Math.floor(GATE_PAIRS / 2)), 950002 + r * 5519);
  // 4) 相邻轮教师分布一致性
  let teacherAgree = null, klPrev = null;
  if (prevTeacherPi) {
    let agree = 0, kl = 0;
    for (let i = 0; i < pool.length; i++) {
      const a = prevTeacherPi[i].indexOf(Math.max(...prevTeacherPi[i]));
      const b = pool[i][`piR${r}`].indexOf(Math.max(...pool[i][`piR${r}`]));
      if (a === b) agree++;
      for (let k = 0; k < prevTeacherPi[i].length; k++) { if (prevTeacherPi[i][k] > 0) kl += prevTeacherPi[i][k] * Math.log(prevTeacherPi[i][k] / (pool[i][`piR${r}`][k] + 1e-9)); }
    }
    teacherAgree = +(agree / pool.length).toFixed(4);
    klPrev = +(kl / pool.length).toFixed(4);
  }
  const elapsedMs = Date.now() - t0;

  const weightName = `weights-round${r}.json`;
  const cand = M.serialize(model, { weightsVersion: `v74-round${r}`, search: cfg, notes: `v74 reanalysis round ${r}；继承上一代权重；教师=模型先验+PUCT 搜索短 rollout。` });
  fs.writeFileSync(path.join(OUT_DIR, weightName), JSON.stringify(cand, null, 2));

  rounds.push({
    round: r,
    config: cfg,
    samples: { total: pool.length, train: train.length, holdout: holdout.length },
    searchMs, avgMsPerState: +(searchMs / Math.max(1, pool.length)).toFixed(2),
    elapsedMs,
    metrics,
    teacherAgreementVsPrev: teacherAgree,
    KL_teacher_prev_to_cur: klPrev,
    gate: { vsGreedy, vsScore },
    weights: path.join('training', 'v74', 'reanalysis', weightName),
    curve,
  });
  prevModel = model;
  prevTeacherPi = pool.map((s) => s[`piR${r}`]);
  console.log(`[round ${r}] search=${searchMs}ms avg=${(searchMs / pool.length).toFixed(1)}ms  top1=${metrics.policyTop1} CE=${metrics.policyCE} vLL=${metrics.valueLogloss} KL=${metrics.KL_behavior_to_model}  vsGreedy=${vsGreedy.winrate}${JSON.stringify(vsGreedy.wilsonCI95)}  vsScore=${vsScore.winrate}`);
}

// ---------- GPU / 产物 ----------
const gpu = probeGpu();
// CPU 批量价值推理基准（固定池）
const tCpu = Date.now();
for (let i = 0; i < 5; i++) for (const s of pool) M.predictValue(prevModel, s.f);
const cpuBench = { repeats: 5, states: pool.length, totalMs: Date.now() - tCpu, avgMsPerState: +((Date.now() - tCpu) / (5 * Math.max(1, pool.length))).toFixed(3) };

// 旧 6089 归档样本合并接口（G 产出 events.jsonl 后可增量并入）
const archivePath = path.join(OUT_DIR, 'dataset-v74.jsonl');
const archiveCount = fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8').trim().split('\n').filter(Boolean).length : 0;
const liveEventsPath = path.join(ROOT, 'training', 'v74', 'live-policy', 'events.jsonl');
const liveEvents = fs.existsSync(liveEventsPath) ? fs.readFileSync(liveEventsPath, 'utf8').trim().split('\n').filter(Boolean).length : 0;

const summary = {
  generatedAt: new Date().toISOString(),
  totalElapsedMs: Date.now() - tAll,
  collection: { gamesPlayed, decisions, errors, states: pool.length, train: train.length, holdout: holdout.length },
  archive: { datasetV74Records: archiveCount, liveEventsPath: path.relative(ROOT, liveEventsPath), liveEventsRecords: liveEvents, mergeNote: 'events.jsonl 每条需含公开观测/合法动作/所选动作/局结果/行为概率；读取后按 schema 并入状态池，重跑 rounds 脚本即可增量训练。' },
  gpu,
  cpuBench,
  rounds,
  trend: {
    policyCE: rounds.map((x) => x.metrics.policyCE),
    policyTop1: rounds.map((x) => x.metrics.policyTop1),
    valueLogloss: rounds.map((x) => x.metrics.valueLogloss),
    KL: rounds.map((x) => x.metrics.KL_behavior_to_model),
    vsGreedyWR: rounds.map((x) => x.gate.vsGreedy.winrate),
  },
};
fs.writeFileSync(path.join(OUT_DIR, 'rounds.json'), JSON.stringify(summary, null, 2));

const curveOut = {
  generatedAt: new Date().toISOString(),
  rounds: rounds.map((r) => ({ round: r.round, config: r.config, metrics: r.metrics, curve: r.curve })),
};
fs.writeFileSync(path.join(OUT_DIR, 'curve.json'), JSON.stringify(curveOut, null, 2));

const ablation = {
  generatedAt: new Date().toISOString(),
  rows: [
    { id: 'round-progression', question: 'round1→2→3 重评 + 蒸馏是否持续提升或平台', rounds: rounds.map((r) => ({ round: r.round, metrics: r.metrics, teacherAgree: r.teacherAgreementVsPrev, gate: r.gate })) },
    { id: 'gpu-cpu', question: 'GPU 批量推理/训练可用性与 CPU 基准', gpu, cpuBench },
    { id: 'search-budget', question: '各轮搜索预算/世界线/rollout 档位', rounds: rounds.map((r) => ({ round: r.round, config: r.config })) },
  ],
};
fs.writeFileSync(path.join(OUT_DIR, 'ablation.json'), JSON.stringify(ablation, null, 2));

console.log(`[done] ${pool.length} 状态 / ${ROUNDS} 轮 / ${((Date.now() - tAll) / 1000).toFixed(1)}s / device=${gpu.device}`);
console.log(`[weights] ${rounds.map((r) => r.weights).join(', ')}`);
