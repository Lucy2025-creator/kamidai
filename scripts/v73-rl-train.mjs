// KAMIDAI v7.3 · RL 训练主脚本（scripts/v73-rl-train.mjs）· 主线程自对弈（已验证引擎对局正确）
//
// 相对 v7.2 的修复与升级（根因见 docs/v73-training-upgrade.md）：
//   · 模型：src/v5/v73-model.js（He 初始化 + 非微小输出层 W2，修复隐藏层梯度消失；价值=head20 LR + MLP 残差）。
//   · 策略目标：AZ 式搜索 visit 分布软标签（搜索局面 w=1.0）；监督热身阶段克隆部署强策略的动作为 BC 目标；
//     未搜索局面用模型先验、低权重 w=0.3。
//   · 对手课程（league / PFSP）：random 仅热身 ≤10%，之后移除；主力 score/mcts/greedy + 历史 checkpoint 池 + v6.5 锚点。
//   · 回放缓冲更大、近期优先；梯度全局裁剪；价值/策略分 LR；策略熵正则。
//   · 隐藏信息合规：特征只取公开观测 + 己方手牌；确定性 seed；双向换边。
//
// 用法：
//   node scripts/v73-rl-train.mjs --games 40000 --iterations 6 --epochs 8
//   node scripts/v73-rl-train.mjs --resume --out training/v73/train
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import * as M from '../src/v5/v73-model.js';
import { searchDecision } from '../src/v5/v71-search.js';
import { policyAction } from '../src/v5/v70-bots.js';
import { quickPolicyAction, stateFeatures } from '../src/v5/expert.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--resume') { out.resume = true; continue; }
    if (a.startsWith('--')) { const v = argv[i + 1]; out[a.slice(2)] = (v === undefined || v.startsWith('--')) ? true : (isNaN(Number(v)) ? argv[++i] : Number(argv[++i])); }
  }
  return out;
}
const ARGS = parseArgs(process.argv);
const TOTAL_GAMES = Number(ARGS.games || 40000);
const WORKERS = Math.max(1, Math.min(6, Number(ARGS.workers || Math.max(1, os.cpus().length - 2))));
const ITERATIONS = Math.max(1, Number(ARGS.iterations || 6));
const OUT_DIR = path.resolve(ROOT, ARGS.out || 'training/v73/train');
const SEED0 = Number(ARGS.seed || 20261220);
const TIME_BUDGET = Number(ARGS.timeBudgetSec || 2600);
const EVAL_PAIRS = Math.max(8, Math.floor(Number(ARGS.evalGames || 32) / 2));
const MCTS_BUDGET = Number(ARGS.mctsBudget || 8);
const SEARCH_RATIO = Number(ARGS.searchRatio ?? 0.25);
const TEACHER_ITERS = Number(ARGS.teacherIters || 2);

const searchCfg = {
  depth: Math.max(2, Number(ARGS.depth || 2)),
  width: Math.max(6, Number(ARGS.width || 6)),
  worlds: Math.max(1, Number(ARGS.worlds || 2)),
  budget: Math.max(4, Number(ARGS.budget || 6)),
  puctC: 1.25,
  determinize: 'belief',
};

// ---- 对手课程表：阶段配比（random 仅热身，之后移除）----
function stageMix(iter) {
  if (iter <= 1) return { random: 0.10, greedy: 0.25, score: 0.25, mcts: 0.20, deployed: 0.20 };
  return { greedy: 0.20, score: 0.30, mcts: 0.20, deployed: 0.15, leagueSelf: 0.15 };
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const allDecks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
const evalDecks = allDecks.slice(0, 32);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---- 状态 / 缓冲 ----
const statePath = path.join(OUT_DIR, 'state.json');
function freshState(model) {
  return { iter: 0, cumGames: 0, cumSamples: 0, decisions: 0, searched: 0, teacherPicks: 0, elapsedSec: 0,
    model, buffer: { vF: [], vY: [], pF: [], pActs: [], pPi: [], pW: [] },
    history: [], opp: {}, league: [], best: null };
}
let state;
if (ARGS.resume && fs.existsSync(statePath)) {
  state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  console.log(`[resume] iter=${state.iter} cumGames=${state.cumGames} buffer vF=${(state.buffer?.vF || []).length} pF=${(state.buffer?.pF || []).length}`);
} else if (ARGS.initModel && fs.existsSync(path.resolve(ROOT, ARGS.initModel))) {
  const cand = JSON.parse(fs.readFileSync(path.resolve(ROOT, ARGS.initModel), 'utf8'));
  state = freshState(M.deserialize(cand));
  console.log(`[init] 热启动自 ${ARGS.initModel}`);
} else {
  state = freshState(M.initModel({ head20: { bias: EXPERT_MODEL.bias, w: EXPERT_MODEL.w }, seed: SEED0 }));
}
if (!state.buffer || !Array.isArray(state.buffer.vF)) state.buffer = { vF: [], vY: [], pF: [], pActs: [], pPi: [], pW: [] };
const model = state.model;
const tStart = Date.now() - (state.elapsedSec || 0) * 1000;

const valueCap = Number(ARGS.valueCap || 60000);
const policyCap = Number(ARGS.policyCap || 30000);

function pushSamples(acc) {
  const b = state.buffer;
  for (let i = 0; i < acc.vF.length; i++) { b.vF.push(acc.vF[i]); b.vY.push(acc.vY[i]); }
  for (let i = 0; i < acc.pF.length; i++) { b.pF.push(acc.pF[i]); b.pActs.push(acc.pActs[i]); b.pPi.push(acc.pPi[i]); b.pW.push(acc.pW[i]); }
  while (b.vF.length > valueCap) { b.vF.shift(); b.vY.shift(); }
  while (b.pF.length > policyCap) { b.pF.shift(); b.pActs.shift(); b.pPi.shift(); b.pW.shift(); }
}

// ---- 动作匹配 ----
function actionIndex(acts, a) {
  if (!a) return -1;
  for (let i = 0; i < acts.length; i++) {
    const b = acts[i];
    if (b.type !== a.type) continue;
    if (a.type === 'play' && b.handIndex !== a.handIndex) continue;
    if (a.type === 'attack' && b.sourceIndex !== a.sourceIndex) continue;
    if (a.type === 'location' && b.locationIndex !== a.locationIndex) continue;
    if (a.target) {
      if (!b.target || b.target.type !== a.target.type) continue;
      if (a.target.side && b.target.side !== a.target.side) continue;
      if (a.target.index != null && b.target.index !== a.target.index) continue;
    }
    return i;
  }
  return -1;
}

// 部署强策略（启发式 quickPolicyAction + 20 维 LR 1-ply 打分）
function deployedPolicy(st, side, rng) {
  let primary = { type: 'end' };
  try { primary = quickPolicyAction(st, side, rng) || primary; } catch (e) { primary = { type: 'end' }; }
  let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return primary;
  let best = primary, bestS = -1e9;
  for (const a of acts) {
    let cl; try { cl = JSON.parse(JSON.stringify(st)); } catch (e) { continue; }
    try { applyAction(cl, side, a, []); } catch (e) { continue; }
    if (cl.winner === side) { best = a; break; }
    if (cl.winner) continue;
    const f = stateFeatures(cl, side);
    let z = Number(EXPERT_MODEL.bias) || 0; const w = EXPERT_MODEL.w || [];
    for (let i = 0; i < f.length && i < w.length; i++) z += (Number(w[i]) || 0) * f[i];
    const s = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    if (s > bestS) { bestS = s; best = a; }
  }
  return best || { type: 'end' };
}

function leagueModelPolicy(mdl, st, side, rng) {
  let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return { type: 'end' };
  const f = M.stateVector(st, side);
  const af = acts.map((a) => M.actionVector(st, side, a));
  const { probs } = M.forwardPolicy(mdl, f, af);
  let best = 0, bs = -1e18;
  for (let i = 0; i < acts.length; i++) { const s = probs[i] + (rng() - 0.5) * 0.03; if (s > bs) { bs = s; best = i; } }
  return acts[best];
}

function sampleOpponent(mix, rng) {
  let x = rng(), acc = 0;
  for (const k of Object.keys(mix)) { acc += mix[k]; if (x <= acc) return k; }
  return Object.keys(mix)[0];
}

// ---- 自对弈采样（主线程）----
function collectStage(games, snap, leagueSnap, opts) {
  const acc = { games: 0, rewardSum: 0, winP: 0, winE: 0, draws: 0, errors: 0, decisions: 0, searched: 0, teacherPicks: 0,
    vF: [], vY: [], pF: [], pActs: [], pPi: [], pW: [], opp: {} };
  const mix = opts.mix;
  const leagueModels = leagueSnap.map((L) => ({ name: L.name, model: M.deserialize({ vModel: L.vModel, policyModel: L.policyModel }) }));
  for (const k of Object.keys(mix)) acc.opp[k] = { games: 0, wins: 0, losses: 0, draws: 0 };

  for (let g = 0; g < games; g++) {
    if (g % 100 === 0 && opts.progressPath) {
      fs.writeFileSync(opts.progressPath, JSON.stringify({ stage: opts.stage, games: g, decisions: acc.decisions, searched: acc.searched, teacherPicks: acc.teacherPicks, elapsedMs: Date.now() - (opts.tIter || Date.now()) }, null, 2));
    }
    const da = allDecks[Math.floor(mkRng(SEED0 + opts.stage * 1000003 + g * 13)() * allDecks.length)];
    const db = allDecks[Math.floor(mkRng(SEED0 + opts.stage * 1000003 + g * 29 + 5)() * allDecks.length)];
    const seed = (SEED0 + opts.stage * 1000003 + g * 131 + 7) >>> 0;
    let st;
    try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); }
    catch (e) { acc.errors++; continue; }
    const rng = mkRng(seed ^ 0x9e3779b9);
    const oppKey = sampleOpponent(mix, rng);
    acc.opp[oppKey].games++;

    const traj = [];
    let outer = 0, steps = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn; let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a;
        if (now === 'player') {
          const f = M.stateVector(st, now);
          let acts = []; try { acts = enumerateActions(st, now, { positions: false }); } catch (e) { acts = []; }
          const af = acts.map((act) => M.actionVector(st, now, act));
          const teacherA = quickPolicyAction(st, now, rng) || { type: 'end' };
          const tIdx = actionIndex(acts, teacherA);
          const doSearch = rng() < SEARCH_RATIO;
          let pi, w = 0.3, d = null;
          if (opts.teacherPhase && tIdx >= 0) {
            pi = acts.map((_, k) => (k === tIdx ? 1 : 0)); w = 1.0; acc.teacherPicks++; a = teacherA || { type: 'end' };
          } else if (doSearch) {
            d = searchDecision(st, now, model, searchCfg);
            pi = d.pi; w = 1.0; acc.searched++; a = d.best;
          } else {
            const { probs } = M.forwardPolicy(model, f, af);
            pi = probs;
            let best = 0, bs = -1e18;
            for (let i = 0; i < acts.length; i++) { const s = pi[i] + (rng() - 0.5) * 0.03; if (s > bs) { bs = s; best = i; } }
            a = acts[best];
          }
          if (rng() < opts.epsilon && !opts.teacherPhase) a = acts[Math.floor(rng() * acts.length)] || { type: 'end' };
          const record = rng() < opts.recordRatio;
          traj.push({ f, acts: af, pi, w, record, turn: st.turn });
          acc.decisions++;
        } else {
          if (oppKey === 'random' || oppKey === 'greedy' || oppKey === 'score' || oppKey === 'mcts') a = policyAction(oppKey, st, now, rng, MCTS_BUDGET);
          else if (oppKey === 'deployed') a = deployedPolicy(st, now, rng);
          else { const lm = leagueModels.find((L) => L.name === oppKey); a = lm ? leagueModelPolicy(lm.model, st, now, rng) : policyAction('greedy', st, now, rng, MCTS_BUDGET); }
        }
        if (!a || !a.type) a = { type: 'end' };
        try { applyAction(st, now, a, []); }
        catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
        steps++; if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }

    const winner = st.winner || 'draw';
    if (winner === 'player') { acc.winP++; acc.opp[oppKey].losses++; }
    else if (winner === 'enemy') { acc.winE++; acc.opp[oppKey].wins++; }
    else acc.draws++;
    acc.games++;
    const y = winner === 'player' ? 1 : winner === 'enemy' ? 0 : 0.5;
    for (const tp of traj) {
      if (acc.vY.length >= opts.sampleCap) break;
      if (!tp.record) continue;
      acc.vF.push(tp.f); acc.vY.push(y);
      acc.pF.push(tp.f); acc.pActs.push(tp.acts); acc.pPi.push(tp.pi); acc.pW.push(tp.w);
    }
    acc.rewardSum += y;
  }
  return acc;
}

// ---- 内部对弈（小样本，非门禁）----
function playEval(da, db, polA, polB, seed) {
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); } catch (e) { return 'draw'; }
  const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  return st.winner || 'draw';
}
function h2h(polA, polB, pairs, seedBase) {
  let cw = 0, bw = 0, dr = 0;
  for (let i = 0; i < pairs; i++) {
    const da = evalDecks[(i * 3 + 1) % evalDecks.length];
    let db = evalDecks[(i * 7 + 5) % evalDecks.length]; if (db === da) db = evalDecks[(i * 7 + 6) % evalDecks.length];
    const seed = seedBase + i * 104729;
    const w1 = playEval(da, db, polA, polB, seed);
    if (w1 === 'player') cw++; else if (w1 === 'enemy') bw++; else dr++;
    const w2 = playEval(da, db, polB, polA, seed);
    if (w2 === 'enemy') cw++; else if (w2 === 'player') bw++; else dr++;
  }
  const g = cw + bw + dr;
  return { games: g, candWins: cw, baseWins: bw, draws: dr, winrate: +(((cw + dr * 0.5) / Math.max(1, g))).toFixed(3) };
}
const fastModelPolicy = (m) => (st, side, rng) => leagueModelPolicy(m, st, side, rng);
const botPolicy = (name) => (st, side, rng) => policyAction(name, st, side, rng, MCTS_BUDGET);

function valueLogloss(n = 4000) {
  const b = state.buffer; const N = Math.min(n, b.vF.length); if (!N) return 0;
  let s = 0; const rng = mkRng(4242);
  for (let i = 0; i < N; i++) { const idx = Math.floor(rng() * b.vF.length); const v = Math.min(0.999, Math.max(0.001, M.predictValue(model, b.vF[idx]))); s += -(b.vY[idx] * Math.log(v) + (1 - b.vY[idx]) * Math.log(1 - v)); }
  return +(s / N).toFixed(4);
}

const gamesPerIter = Math.ceil(TOTAL_GAMES / ITERATIONS);
let prevSnapshot = null;

function writeStream(stage) {
  const elapsed = (Date.now() - tStart) / 1000;
  const stream = {
    source: 'v73-train', policy: 'v73-search', iteration: state.iter,
    cumGames: state.cumGames, cumSamples: state.cumSamples, decisions: state.decisions,
    decisionsPerSec: state.decisions ? +(state.decisions / Math.max(1, elapsed)).toFixed(2) : 0,
    gamesPerSec: state.cumGames ? +(state.cumGames / Math.max(1, elapsed)).toFixed(2) : 0,
    winrateVsQuick: stage?.vsQuick?.winrate ?? null, winrateVsPrev: stage?.vsPrev?.winrate ?? null,
    avgReturn: stage?.avgReturn ?? 0, valueLogloss: stage?.valueLogloss ?? null, policyLoss: stage?.policyLoss ?? null,
    entropy: stage?.entropy ?? null, grad: stage?.grad ?? null,
    depth: searchCfg.depth, width: searchCfg.width, worldSamples: searchCfg.budget * searchCfg.worlds,
    opponentMix: stageMix(state.iter), weightsVersion: `v73-iter-${state.iter}`,
    searched: state.searched, teacherPicks: state.teacherPicks, searchRatio: SEARCH_RATIO, updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'stream.json'), JSON.stringify(stream, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'status.json'), JSON.stringify({ ...stream, history: state.history.slice(-5) }, null, 2));
}

for (let it = state.iter + 1; it <= ITERATIONS; it++) {
  const elapsed = (Date.now() - tStart) / 1000;
  if (elapsed > TIME_BUDGET) {
    console.log(`[stop] 已达时间预算 ${TIME_BUDGET}s，保留最佳检查点。`);
    const budgetCand = M.serialize(model, { weightsVersion: `v73-budget-${state.iter}`, search: searchCfg, opponentMix: stageMix(state.iter), notes: 'v7.3 时间预算中断候选。' });
    fs.writeFileSync(path.join(OUT_DIR, 'candidate.json'), JSON.stringify(budgetCand, null, 2));
    break;
  }
  const tIter = Date.now();
  const mix = stageMix(it);
  const teacherPhase = it <= TEACHER_ITERS;
  console.log(`\n===== v7.3 迭代 ${it}/${ITERATIONS} | 目标 ${gamesPerIter} 局 | 搜索 ${SEARCH_RATIO} | 热身=${teacherPhase} | 配比 ${JSON.stringify(mix)} =====`);

  const snap = { vModel: model.head20, policyModel: { hidden: model.value.W1.length, value: model.value, policy: model.policy } };
  const leagueSnap = state.league.slice(-4).map((L) => ({ name: L.name, vModel: L.vModel, policyModel: L.policyModel }));
  const res = collectStage(gamesPerIter, snap, leagueSnap, { stage: it, tIter, progressPath: path.join(OUT_DIR, 'progress.json'), mix, teacherPhase, sampleCap: Number(ARGS.sampleCap || 6000), epsilon: Number(ARGS.epsilon ?? 0.08), recordRatio: Number(ARGS.recordRatio ?? 0.6) });
  pushSamples(res);

  // 先落一版候选，避免后续评测/迭代卡住时无产物。
  const earlyCand = M.serialize(model, { weightsVersion: `v73-iter-${it}-early`, search: searchCfg, opponentMix: mix, notes: 'v7.3 阶段候选（训练中）。' });
  fs.writeFileSync(path.join(OUT_DIR, 'candidate.json'), JSON.stringify(earlyCand, null, 2));

  const epochs = Number(ARGS.epochs || 10);
  const batch = Number(ARGS.batch || 512);
  const lrV = Number(ARGS.lrV || 0.02), lrP = Number(ARGS.lrP || 0.02);
  let last = null;
  const b = state.buffer;
  for (let ep = 0; ep < epochs; ep++) {
    const vb = [], pb = [];
    for (let k = 0; k < batch; k++) {
      if (b.vF.length) { const idx = Math.floor(Math.random() * b.vF.length); vb.push({ f: b.vF[idx], y: b.vY[idx] }); }
      if (b.pF.length) { const idx = Math.floor(Math.random() * b.pF.length); pb.push({ f: b.pF[idx], acts: b.pActs[idx], pi: b.pPi[idx], w: b.pW[idx] }); }
    }
    last = M.trainStep(model, vb, pb, { lrV: lrV * (1 - ep / epochs), lrP: lrP * (1 - ep / epochs), l2: 1e-4, clipNorm: 5, entropyBeta: Number(ARGS.entropyBeta ?? 0.02) });
  }

  const vsQuick = h2h(fastModelPolicy(model), botPolicy('greedy'), EVAL_PAIRS, 950000 + it * 7717);
  const vsScore = h2h(fastModelPolicy(model), botPolicy('score'), Math.max(6, Math.floor(EVAL_PAIRS / 2)), 970000 + it * 5519);
  const vsMcts = h2h(fastModelPolicy(model), botPolicy('mcts'), Math.max(6, Math.floor(EVAL_PAIRS / 2)), 972000 + it * 5519);
  const vsDeployed = h2h(fastModelPolicy(model), deployedPolicy, Math.max(6, Math.floor(EVAL_PAIRS / 2)), 973000 + it * 5519);
  let vsPrev = null;
  if (prevSnapshot) { const prev = M.deserialize({ vModel: prevSnapshot.vModel, policyModel: prevSnapshot.policyModel }); vsPrev = h2h(fastModelPolicy(model), fastModelPolicy(prev), EVAL_PAIRS, 960000 + it * 8887); }

  const iterSec = (Date.now() - tIter) / 1000;
  state.iter = it;
  state.cumGames += res.games;
  state.cumSamples += res.vY.length + res.pPi.length;
  state.decisions += res.decisions;
  state.searched += res.searched;
  state.teacherPicks += res.teacherPicks;
  state.elapsedSec = (Date.now() - tStart) / 1000;
  for (const [k, r] of Object.entries(res.opp)) {
    if (!state.opp[k]) state.opp[k] = { games: 0, wins: 0, losses: 0, draws: 0 };
    for (const f of ['games', 'wins', 'losses', 'draws']) state.opp[k][f] += r[f] || 0;
  }

  const stage = {
    stage: `iter-${it}`, iter: it, games: res.games, cumGames: state.cumGames,
    samples: state.cumSamples, decisions: state.decisions, searched: res.searched, teacherPicks: res.teacherPicks,
    avgReturn: res.games ? +(res.rewardSum / res.games).toFixed(4) : 0,
    vsQuick, vsPrev, vsScore, vsMcts, vsDeployed,
    valueLogloss: valueLogloss(), policyLoss: +last.policyLoss.toFixed(4), valueLoss: +last.valueLoss.toFixed(4),
    entropy: +last.entropy.toFixed(4), grad: last.grad,
    elapsedSec: Math.round(iterSec), throughput: res.games ? Math.round(res.games / iterSec) : 0,
    opp: res.opp, mix, teacherPhase,
  };
  state.history.push(stage);
  prevSnapshot = snap;

  const cand = M.serialize(model, { weightsVersion: `v73-iter-${it}`, search: searchCfg, opponentMix: mix, notes: 'v7.3 AZ visit 分布蒸馏 + 联盟/PFSP 课程 + 修复 MLP 隐藏层梯度消失；价值=v6.5 LR + MLP 残差；监督热身克隆部署强策略。' });
  fs.writeFileSync(path.join(OUT_DIR, `checkpoint-iter-${it}.json`), JSON.stringify({ iter: it, cand, cumGames: state.cumGames, savedAt: new Date().toISOString() }, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'candidate.json'), JSON.stringify(cand, null, 2));
  state.league.push({ name: `iter-${it}`, vModel: cand.vModel, policyModel: cand.policyModel });
  if (state.league.length > 6) state.league = state.league.slice(-6);
  writeStream(stage);

  const wr = (x) => x ? `${(x.winrate * 100).toFixed(1)}% (${x.candWins}-${x.baseWins}-${x.draws})` : '—';
  fs.writeFileSync(path.join(OUT_DIR, 'PROGRESS.md'), [
    `# v7.3 训练进度`, `- 更新时间：${new Date().toISOString()}`,
    `- 累计局数：${state.cumGames} / 目标 ${TOTAL_GAMES}`, `- 累计样本：${state.cumSamples}；决策数：${state.decisions}；搜索蒸馏：${state.searched}；教师动作：${state.teacherPicks}`,
    `- 缓冲：价值 ${b.vF.length} / 策略 ${b.pF.length}`, `- 本轮：${res.games} 局 / ${iterSec.toFixed(0)}s / ${stage.throughput} 局/秒`,
    `- 配比：${JSON.stringify(mix)}`,
    `- vsGreedy：${wr(vsQuick)}；vsScore：${wr(vsScore)}；vsMcts：${wr(vsMcts)}；vsDeployed(v6.5)：${wr(vsDeployed)}；vsPrev：${wr(vsPrev)}`,
    `- 价值 logloss：${stage.valueLogloss}；策略 loss：${stage.policyLoss}；熵：${stage.entropy}；梯度：${JSON.stringify(last.grad)}`,
    `- 对手分项：${Object.entries(state.opp).map(([k, r]) => `${k} ${r.games}局 胜${r.wins} 负${r.losses} 平${r.draws}`).join('；')}`, ``,
  ].join('\n'));
  console.log(`[iter ${it}] ${res.games} 局 / 决策 ${res.decisions}（搜索 ${res.searched} 教师 ${res.teacherPicks}）/ 回报 ${stage.avgReturn} / vsGreedy ${wr(vsQuick)} / vsScore ${wr(vsScore)} / vsMcts ${wr(vsMcts)} / vsDeployed ${wr(vsDeployed)} / logloss ${stage.valueLogloss} / 熵 ${stage.entropy} / ${iterSec.toFixed(0)}s (${stage.throughput} 局/秒) / 累计 ${state.cumGames} 局`);

  fs.writeFileSync(statePath, JSON.stringify({
    iter: state.iter, cumGames: state.cumGames, cumSamples: state.cumSamples, decisions: state.decisions,
    searched: state.searched, teacherPicks: state.teacherPicks, elapsedSec: state.elapsedSec, model, buffer: state.buffer,
    history: state.history, opp: state.opp, league: state.league,
  }));
}

const summary = {
  version: 'v7.3', generatedAt: new Date().toISOString(),
  targetGames: TOTAL_GAMES, workers: WORKERS, iterations: state.iter,
  elapsedSec: Math.round(state.elapsedSec || 0), cumGames: state.cumGames, cumSamples: state.cumSamples,
  decisions: state.decisions, searched: state.searched, teacherPicks: state.teacherPicks, searchRatio: SEARCH_RATIO,
  search: searchCfg, opponentMix: stageMix(state.iter),
  opponentRecord: state.opp, league: state.league.map((L) => L.name),
  buffer: { value: state.buffer.vF.length, policy: state.buffer.pF.length },
  history: state.history.map((h) => ({ ...h })),
  candidate: path.join(OUT_DIR, 'candidate.json'),
  config: { lrV: Number(ARGS.lrV || 0.02), lrP: Number(ARGS.lrP || 0.02), epochs: Number(ARGS.epochs || 10), batch: Number(ARGS.batch || 512), entropyBeta: Number(ARGS.entropyBeta ?? 0.02), epsilon: Number(ARGS.epsilon ?? 0.08), valueCap, policyCap, teacherIters: TEACHER_ITERS },
};
fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`\n[done] 累计 ${state.cumGames} 局 / ${state.cumSamples} 样本 / ${state.decisions} 决策（搜索 ${state.searched} 教师 ${state.teacherPicks}）/ ${Math.round(state.elapsedSec || 0)}s`);
console.log(`[saved] ${path.join(OUT_DIR, 'summary.json')} ; ${path.join(OUT_DIR, 'candidate.json')}`);
