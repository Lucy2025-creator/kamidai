// KAMIDAI v7.4-F · KataGo/AlphaZero 式 reanalysis 小样本端到端实验
//
// 流程：
//   1. 引擎内生成对局轨迹，采样公开局面（行为策略 = v6.5 expert greedy）。
//   2. 对每个采样状态做可负担的 1-ply + 短 rollout 搜索（强策略教师）：
//      生成 visit 分布 pi_ra（策略改进目标）+ 重估价值 v_ra；记录搜索耗时。
//   3. 离线训练：iter0 = BC（行为 one-hot 目标）；iter1/iter2 = reanalysis 软目标蒸馏。
//   4. 离线评测：留出集 top-1（argmax 命中教师）、策略 CE、价值 logloss、KL(behavior→model)；另跑 JS 引擎小样本对弈对照。
//
// 用法：
//   node scripts/v74-reanalysis-run.mjs --states 300 --games 50 --budget 8 --rolloutTurns 4
//
// 合规：只用公开观测；不读对手手牌/牌库/奥秘身份；rollout 仅在克隆世界线内确定化。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
const N_GAMES = Number(ARGS.games || 50);
const BUDGET = Number(ARGS.budget || 8);
const ROLLOUT_TURNS = Number(ARGS.rolloutTurns || 4);
const ROLLOUT_STEPS = Number(ARGS.rolloutSteps || 24);
const SEARCH_WIDTH = Number(ARGS.width || 8);
const SEED = Number(ARGS.seed || 20261220);
const GATE_PAIRS = Number(ARGS.gatePairs || 12);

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

// ---------- 动作匹配（引擎编码） ----------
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

// ---------- 叶子价值：LR 头 1-ply + 短 rollout（共同随机数） ----------
function leafValue(cl, side, rngLocal, seed) {
  if (cl.winner === side) return 1;
  if (cl.winner) return 0;
  const f = stateFeatures(cl, side);
  let z = Number(EXPERT_MODEL.bias) || 0; const w = EXPERT_MODEL.w || [];
  for (let i = 0; i < f.length && i < w.length; i++) z += (Number(w[i]) || 0) * f[i];
  const vModel = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  let vRoll = vModel;
  try {
    const roll = rolloutState(cl, side, seed, { maxTurns: ROLLOUT_TURNS, maxSteps: ROLLOUT_STEPS, determinize: true });
    vRoll = roll.win === 1 ? 1 : roll.win === 0.5 ? 0.5 : 0;
  } catch { vRoll = vModel; }
  return 0.5 * vModel + 0.5 * vRoll;
}

/**
 * 单状态 reanalysis：PUCT 小预算搜索，返回软分布/ visits / 重估价值 / 耗时。
 * 教师 = expert LR 局面价值 + 1-ply 短 rollout 叶子价值；小预算 PUCT。
 */
function reanalyze(st, side, stateSeed) {
  const t0 = Date.now();
  let acts = [];
  try { acts = enumerateActions(st, side, { positions: false }); } catch { acts = []; }
  if (!acts.length) return { acts: [], pi: [], visits: [], value: 0.5, teacherIdx: -1, elapsedMs: 0, budget: 0, children: 0 };

  const f = stateFeatures(st, side);
  let rootZ = Number(EXPERT_MODEL.bias) || 0;
  for (let i = 0; i < f.length && i < (EXPERT_MODEL.w || []).length; i++) rootZ += (Number(EXPERT_MODEL.w[i]) || 0) * f[i];
  const rootValue = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, rootZ))));

  // 小预算搜索：先验均匀（PUCT 探索项负责不确定性）；强策略先验可在扩容时接入策略头。
  const children = acts.map((a) => ({ act: a, prior: 1 / acts.length, n: 0, q: 0, score: -1e9 }));
  const ranked = [...children].sort((x, y) => y.prior - x.prior).slice(0, SEARCH_WIDTH);

  let total = 0;
  for (let b = 0; b < BUDGET; b++) {
    const N = ranked.reduce((s, c) => s + c.n, 0) || 1;
    let best = ranked[0], bestU = -1e18;
    for (const c of ranked) {
      const u = c.n === 0 ? 1e9 : c.q / c.n + 1.25 * c.prior * Math.sqrt(Math.log(N + 1)) / (1 + c.n);
      if (u > bestU) { bestU = u; best = c; }
    }
    let cl;
    try {
      cl = cloneState(st);
      applyAction(cl, side, best.act, []);
      const v = leafValue(cl, side, rng, stateSeed + b * 7919);
      best.n += 1; total += 1; best.q += v; best.score = best.q / best.n;
    } catch { continue; }
  }
  const visits = children.map((c) => c.n);
  const pi = children.map((c) => c.n / (total || 1));
  const teacherIdx = visits.indexOf(Math.max(...visits));
  const leafMean = children.reduce((s, c) => s + (c.n ? c.q / c.n * c.n : 0), 0) / (total || 1);
  const value = 0.5 * rootValue + 0.5 * leafMean;
  return { acts, pi, visits, value: +value.toFixed(5), teacherIdx, elapsedMs: Date.now() - t0, budget: BUDGET, children: acts.length };
}

// ---------- 轨迹采集 ----------
const samples = [];
let gamesPlayed = 0, decisions = 0, errors = 0;
let unmatchedBehavior = 0, unmatchedTeacher = 0;
let searchMsTotal = 0, searchStates = 0;

for (let g = 0; g < N_GAMES && samples.length < N_STATES; g++) {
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
        let bIdx = actionIndex(acts, behaviorA);
        if (bIdx < 0) { unmatchedBehavior++; bIdx = 0; }
        traj.push({ st: cloneState(st), side: now, acts, bIdx, seed: seed });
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
    if (samples.length >= N_STATES) break;
    if (!tp.acts.length) continue;
    // reanalysis 教师
    const ra = reanalyze(tp.st, tp.side, tp.seed);
    searchMsTotal += ra.elapsedMs; searchStates++;
    const f = M.stateVector(tp.st, tp.side);
    const actsFeats = tp.acts.map((x) => M.actionVector(tp.st, tp.side, x));
    const behaviorPi = tp.acts.map((_, k) => (k === tp.bIdx ? 1 : 0));
    let teacherIdx = ra.teacherIdx;
    if (teacherIdx < 0) { unmatchedTeacher++; teacherIdx = 0; }
    samples.push({
      f, actsFeats,
      behaviorPi, raPi: ra.pi, raVisits: ra.visits,
      behaviorIdx: tp.bIdx, teacherIdx,
      y, vRa: ra.value,
      legal: tp.acts.length,
      searchMs: ra.elapsedMs,
    });
  }
}

// ---------- 训练/评测 ----------
const trainN = Math.floor(samples.length * 0.8);
const train = samples.slice(0, trainN);
const holdout = samples.slice(trainN);

function evalModel(model, set, targetKey) {
  let top1 = 0, ce = 0, vll = 0, kl = 0, n = 0;
  for (const s of set) {
    const { probs } = M.forwardPolicy(model, s.f, s.actsFeats);
    const pi = targetKey === 'ra' ? s.raPi : s.behaviorPi;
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
  return {
    n,
    policyTop1: +(top1 / Math.max(1, n)).toFixed(4),
    policyCE: +(ce / Math.max(1, n)).toFixed(4),
    valueLogloss: +(vll / Math.max(1, n)).toFixed(4),
    KL_behavior_to_model: +(kl / Math.max(1, n)).toFixed(4),
  };
}

function trainModel(targetKey, valueSource, epochs, lrP = 0.02, lrV = 0.02) {
  const model = M.initModel({ head20: { bias: EXPERT_MODEL.bias, w: EXPERT_MODEL.w }, seed: SEED });
  const curve = [];
  for (let ep = 0; ep < epochs; ep++) {
    const vb = [], pb = [];
    for (const s of train) {
      const pi = targetKey === 'ra' ? s.raPi : s.behaviorPi;
      vb.push({ f: s.f, y: valueSource === 'ra' ? s.vRa : s.y });
      pb.push({ f: s.f, acts: s.actsFeats, pi, w: 1 });
    }
    M.trainStep(model, vb, pb, { lrP: lrP * (1 - ep / epochs), lrV: lrV * (1 - ep / epochs), l2: 1e-4, clipNorm: 5, entropyBeta: 0.02 });
    curve.push({ epoch: ep + 1, holdout: evalModel(model, holdout, targetKey) });
  }
  return { model, curve, final: evalModel(model, holdout, targetKey) };
}

// iter0：BC 行为目标；iter1/iter2：reanalysis 软目标（两段继续训练体现迭代）
const bc = trainModel('behavior', 'outcome', 12);
const ra1 = trainModel('ra', 'ra', 12);
// iter2：在 ra1 基础上再训一轮（同模型续训）
const ra2Model = ra1.model;
{
  for (let ep = 0; ep < 6; ep++) {
    const vb = [], pb = [];
    for (const s of train) { vb.push({ f: s.f, y: s.vRa }); pb.push({ f: s.f, acts: s.actsFeats, pi: s.raPi, w: 1 }); }
    M.trainStep(ra2Model, vb, pb, { lrP: 0.01, lrV: 0.01, l2: 1e-4, clipNorm: 5, entropyBeta: 0.02 });
  }
}
const ra2 = { model: ra2Model, final: evalModel(ra2Model, holdout, 'ra') };

// ---------- 小样本对弈门禁（JS 引擎，非 SoloStone 真实规则） ----------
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
  return (st, side, r) => {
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
  return { games: g, candWins: cw, baseWins: bw, draws: dr, winrate: +(((cw + dr * 0.5) / Math.max(1, g))).toFixed(3) };
}
const gate = {
  note: 'JS 引擎小样本对弈，非 SoloStone 真实规则；仅作相对对照，不替代 1000 局门禁。',
  raVsGreedy: h2h(modelPolicy(ra1.model), (s, side, r) => policyAction('greedy', s, side, r, 16), GATE_PAIRS, 950001),
  raVsScore: h2h(modelPolicy(ra1.model), (s, side, r) => policyAction('score', s, side, r, 16), Math.max(6, Math.floor(GATE_PAIRS / 2)), 950002),
  bcVsGreedy: h2h(modelPolicy(bc.model), (s, side, r) => policyAction('greedy', s, side, r, 16), GATE_PAIRS, 950003),
};

// ---------- 统计：行为 vs 教师一致性、KL ----------
let agree = 0, klBase = 0;
for (const s of samples) { if (s.behaviorIdx === s.teacherIdx) agree++; for (let k = 0; k < s.behaviorPi.length; k++) { if (s.behaviorPi[k] > 0) klBase += s.behaviorPi[k] * Math.log(s.behaviorPi[k] / (s.raPi[k] + 1e-9)); } }
const agreement = { behaviorVsTeacherTop1: +(agree / samples.length).toFixed(4), KL_behavior_to_ra: +(klBase / samples.length).toFixed(4) };

const summary = {
  generatedAt: new Date().toISOString(),
  config: { N_STATES, N_GAMES, searchBudget: BUDGET, searchWidth: SEARCH_WIDTH, rolloutTurns: ROLLOUT_TURNS, rolloutSteps: ROLLOUT_STEPS, gatePairs: GATE_PAIRS, seed: SEED },
  collection: { gamesPlayed, decisions, errors, samples: samples.length, train: train.length, holdout: holdout.length, unmatchedBehavior, unmatchedTeacher },
  search: { states: searchStates, totalMs: Math.round(searchMsTotal), avgMsPerState: Math.round(searchMsTotal / Math.max(1, searchStates) * 100) / 100, visitsPerState: BUDGET, childrenPerState: Math.round(samples.reduce((s, x) => s + x.legal, 0) / Math.max(1, samples.length) * 10) / 10 },
  teacherAgreement: agreement,
  checkpoints: {
    'iter0-BC(behavior-onehot)': { metrics: bc.final, curve: bc.curve },
    'iter1-reanalysis(ra-soft)': { metrics: ra1.final, curve: ra1.curve },
    'iter2-reanalysis(continued)': { metrics: ra2.final },
  },
  gate,
  conclusion: {
    reanalysisTargetsDistilled: true,
    behaviorVsTeacher: agreement,
    note: '离线指标在 holdout 上计算；对弈门禁为 JS 引擎小样本相对对照。',
  },
};
fs.writeFileSync(path.join(OUT_DIR, 'run-summary.json'), JSON.stringify(summary, null, 2));

const curve = {
  generatedAt: new Date().toISOString(),
  bc: bc.curve,
  reanalysis: ra1.curve,
  final: { bc: bc.final, ra1: ra1.final, ra2: ra2.final },
};
fs.writeFileSync(path.join(OUT_DIR, 'curve.json'), JSON.stringify(curve, null, 2));

// ---------- 消融 ----------
const ablation = {
  generatedAt: new Date().toISOString(),
  rows: [
    {
      id: 'target-behavior-vs-ra',
      question: '行为 one-hot 目标 vs 搜索软分布目标，策略 CE / top-1 差异',
      behavior: bc.final, ra: ra1.final,
    },
    {
      id: 'value-outcome-vs-ra',
      question: '局结果价值 vs reanalysis 重估价值，价值 logloss 差异',
      outcomeValue: { valueLogloss: bc.final.valueLogloss },
      raValue: { valueLogloss: ra1.final.valueLogloss },
    },
    {
      id: 'search-budget',
      question: '搜索预算对教师分布强度的影响（本实验固定预算；扩容时按预算档位对照）',
      fixedBudget: BUDGET, note: '大规模 reanalysis 应做 budget ∈ {4,8,16,32} 档位对照，记录 top-1 与 visit 熵。',
    },
  ],
};
fs.writeFileSync(path.join(OUT_DIR, 'ablation.json'), JSON.stringify(ablation, null, 2));

console.log(`[run] samples=${samples.length} train=${train.length} holdout=${holdout.length} search=${searchStates}states/${Math.round(searchMsTotal)}ms avg=${(searchMsTotal / Math.max(1, searchStates)).toFixed(1)}ms`);
console.log(`[run] BC    top1=${bc.final.policyTop1} CE=${bc.final.policyCE} vLL=${bc.final.valueLogloss} KL=${bc.final.KL_behavior_to_model}`);
console.log(`[run] RA-1  top1=${ra1.final.policyTop1} CE=${ra1.final.policyCE} vLL=${ra1.final.valueLogloss} KL=${ra1.final.KL_behavior_to_model}`);
console.log(`[run] RA-2  top1=${ra2.final.policyTop1} CE=${ra2.final.policyCE} vLL=${ra2.final.valueLogloss} KL=${ra2.final.KL_behavior_to_model}`);
console.log(`[run] agreement=${JSON.stringify(agreement)}`);
console.log(`[run] gate=${JSON.stringify(gate)}`);
