// KAMIDAI v7.6 · 闭环 worker（worker_threads，CPU 侧对局/评测）
//
// 由 scripts/v75-auto-loop.mjs 以持久化线程池方式下发任务：
//   · role='produce'：自对弈产局，记录 model 侧决策轨迹（f/afs/idx/piOld/value/action）
//   · role='eval'：候选模型 vs 固定基线（greedy/score/v65-anchor）双向换边对局
//
// 合规：只读公开观测 + 己方手牌；不读取对手 truth；不修改 src/ 与 expert-weights.js。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { createBattle, applyAction, enumerateActions } from '../../../src/v5/engine.js';
import * as expert from '../../../src/v5/expert.js';
import * as P from '../../../src/v5/v74-policy.js';
import { dirichletNoise, annealTemp } from '../../../scripts/v75-az-core.mjs';
import { mkRng, getPolicy, playGame } from '../../../scripts/v75-common.mjs';

const ROOT = path.resolve(__dirname, '..', '..', '..');

// ---------------------------------------------------------------- 模型重建

function restoreModel(snap) {
  const m = P.mkModel({});
  if (snap) P.restore(m, snap);
  return m;
}

const model = restoreModel(workerData.modelSnap);
const prevModel = workerData.prevSnap ? restoreModel(workerData.prevSnap) : null;
const leagueModels = new Map();
for (const [id, snap] of Object.entries(workerData.leagueSnaps || {})) {
  leagueModels.set(id, restoreModel(snap));
}

function safeActions(st, side) {
  try { return enumerateActions(st, side, { positions: false }); } catch { return []; }
}

/** 模型 argmax 策略（评测/联赛对手用）。 */
function modelArgmaxPolicy(m) {
  return (st, side /*, rng */) => {
    const acts = safeActions(st, side);
    if (!acts.length) return { type: 'end' };
    const f = expert.stateFeatures(st, side);
    const afs = acts.map(P.actionFeatures);
    const res = P.forwardPolicy(m, f, afs);
    let best = 0;
    for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[best]) best = i;
    return acts[best];
  };
}

function oppPolicyFor(opp) {
  if (opp.kind === 'league') return modelArgmaxPolicy(leagueModels.get(opp.snapId));
  return getPolicy(opp.name, {});
}

// ---------------------------------------------------------------- 采样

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

// ---------------------------------------------------------------- 产局

function playEpisode(task) {
  const { deckA, deckB, seed, modelSide, opponent } = task;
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
  const rng = mkRng(seed * 7 + 1);
  const oppPolicy = oppPolicyFor(opponent);
  const records = [];
  let steps = 0, outer = 0;
  const temp = annealTemp(0, 0, 20, 1.0, 0.35);
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a, rec = null;
        if (now === modelSide) {
          const f = expert.stateFeatures(st, modelSide);
          const acts = safeActions(st, modelSide);
          if (!acts.length) { a = { type: 'end' }; } else {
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

// ---------------------------------------------------------------- 评测

function playEval(task) {
  const { deckA, deckB, seed, baseline } = task;
  const candPolicy = modelArgmaxPolicy(model);
  const basePolicy = baseline === 'prev' && prevModel
    ? modelArgmaxPolicy(prevModel)
    : getPolicy(baseline, {});
  const g1 = playGame(deckA, deckB, candPolicy, basePolicy, seed);
  const g2 = playGame(deckB, deckA, basePolicy, candPolicy, seed);
  return {
    g1: { winner: g1.winner, failure: g1.failure },
    g2: { winner: g2.winner, failure: g2.failure },
  };
}

// ---------------------------------------------------------------- 消息循环

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'run') return;
  const task = msg.task;
  try {
    const res = task.role === 'eval' ? playEval(task) : playEpisode(task);
    parentPort.postMessage({ type: 'done', id: task.id, res });
  } catch (e) {
    parentPort.postMessage({ type: 'done', id: task.id, res: { winner: 'draw', outcome: 0.5, records: [], turns: 0, failure: String((e && e.message) || e) } });
  }
});
