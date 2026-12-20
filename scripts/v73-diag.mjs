// KAMIDAI v7.3 · v7.2 MLP 塌陷根因诊断（只读，不修改任何权重/后台）
//
// 测量项：
//   1. 权重范数/分布（value/policy 分支 W1/b1/W2）
//   2. 隐藏层激活 h=tanh(...) 的幅度、近零比例、跨动作方差
//   3. 策略头输出：熵、最大概率、概率分布 std（塌陷→近均匀）
//   4. 价值头预测分布
//   5. 在镜像 trainStep 的批次上逐层梯度范数（隐藏层 vs 输出层），量化梯度消失
//   6. 特征向量范围/均值/近零比例
//
// 用法：
//   node scripts/v73-diag.mjs --model training/v72/rl/candidate.json
//   node scripts/v73-diag.mjs --fresh            # 未训练初始化对照
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { initModel, deserialize, stateVector, actionVector, forwardPolicy, predictValue, trainStep } from '../src/v5/v71-model.js';
import { stateFeatures } from '../src/v5/expert.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function parseArgs(a) { const o = {}; for (let i = 2; i < a.length; i++) { const k = a[i]; if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v)); } } return o; }
const ARGS = parseArgs(process.argv);

const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

let model, label;
if (ARGS.fresh) { model = initModel({ seed: 20261220 }); label = 'fresh-init'; }
else {
  const p = path.resolve(ROOT, ARGS.model || 'training/v72/rl/candidate.json');
  const cand = JSON.parse(fs.readFileSync(p, 'utf8'));
  model = deserialize(cand);
  label = path.relative(ROOT, p);
}

// ---- 采样真实局面 ----
const states = [];
const rng = mkRng(777);
for (let g = 0; g < 40 && states.length < 120; g++) {
  const da = decks[Math.floor(rng() * decks.length)], db = decks[Math.floor(rng() * decks.length)];
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: 90000 + g * 131 }); } catch (e) { continue; }
  let steps = 0;
  while (!st.winner && st.turn <= 14 && steps < 60) {
    const side = st.active;
    states.push({ st, side });
    let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
    if (!acts.length) break;
    const a = acts[Math.floor(rng() * acts.length)];
    try { applyAction(st, side, a, []); } catch (e) { break; }
    steps++;
  }
}

const num = (x) => Number(Number(x).toFixed(5));
function weightStats(W) {
  let n = 0, s = 0, s2 = 0, mn = 1e9, mx = -1e9, absSum = 0;
  for (const row of W) for (const x of row) { n++; s += x; s2 += x * x; absSum += Math.abs(x); mn = Math.min(mn, x); mx = Math.max(mx, x); }
  const mean = s / n, varr = Math.max(0, s2 / n - mean * mean);
  return { n, mean: num(mean), std: num(Math.sqrt(varr)), min: num(mn), max: num(mx), absMean: num(absSum / n) };
}
function vecStats(v) { let n = 0, absSum = 0, mn = 1e9, mx = -1e9; for (const x of v) { n++; absSum += Math.abs(x); mn = Math.min(mn, x); mx = Math.max(mx, x); } return { n, absMean: num(absSum / n), min: num(mn), max: num(mx) }; }

function branchStats(B, name) {
  console.log(`\n[${name}] W1`, JSON.stringify(weightStats(B.W1)));
  console.log(`[${name}] b1`, JSON.stringify(vecStats(B.b1)));
  console.log(`[${name}] W2`, JSON.stringify(vecStats(B.W2)), 'b2=', num(B.b2));
}
branchStats(model.value, 'value');
branchStats(model.policy, 'policy');

// ---- 激活 / 输出测量 ----
let hAbs = [], hNearZero = [], hVarPerState = [], entropies = [], maxProbs = [], probsStd = [], vPreds = [], fMins = [], fMaxs = [], fNear = 0, fN = 0;
for (const { st, side } of states) {
  const f = stateVector(st, side);
  fMins.push(Math.min(...f)); fMaxs.push(Math.max(...f));
  for (const x of f) { fN++; if (Math.abs(x) < 0.05) fNear++; }
  let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) continue;
  const af = acts.map((a) => actionVector(st, side, a));
  const V = model.value, P = model.policy;
  // value hidden
  const hV = V.b1.map((b, i) => Math.tanh(b + V.W1[i].reduce((s, w, j) => s + w * f[j], 0)));
  hAbs.push(...hV.map((x) => Math.abs(x)));
  hNearZero.push(hV.filter((x) => Math.abs(x) < 0.05).length / hV.length);
  vPreds.push(predictValue(model, f));
  const { probs } = forwardPolicy(model, f, af);
  const K = probs.length;
  const ent = -probs.reduce((s, p) => s + (p > 1e-9 ? p * Math.log(p) : 0), 0);
  entropies.push(ent);
  maxProbs.push(Math.max(...probs));
  probsStd.push(Math.sqrt(probs.reduce((s, p) => s + (p - 1 / K) ** 2, 0) / K));
  // policy hidden per action
  const perActH = af.map((ax) => { const x = f.concat(ax); return P.b1.map((b, i) => Math.tanh(b + P.W1[i].reduce((s, w, j) => s + w * x[j], 0))); });
  const meanH = perActH[0];
  let vv = 0; for (let i = 0; i < meanH.length; i++) { const vals = perActH.map((h) => h[i]); const m = vals.reduce((a, b) => a + b, 0) / vals.length; vv += vals.reduce((s, x) => s + (x - m) ** 2, 0) / vals.length; }
  hVarPerState.push(vv / meanH.length);
}
const avg = (a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const stat = (a) => ({ mean: num(avg(a)), min: num(Math.min(...a)), max: num(Math.max(...a)) });
console.log('\n=== 激活 / 输出（真实局面）===');
console.log('value hidden |h|', JSON.stringify(stat(hAbs)));
console.log('value hidden 近零比例', JSON.stringify(stat(hNearZero)));
console.log('policy hidden 跨动作方差', JSON.stringify(stat(hVarPerState)));
console.log('策略熵（均匀=lnK）', JSON.stringify(stat(entropies)));
console.log('策略最大概率', JSON.stringify(stat(maxProbs)));
console.log('策略概率 std（均匀=0）', JSON.stringify(stat(probsStd)));
console.log('价值预测', JSON.stringify(stat(vPreds)));
console.log('特征范围', `min=${num(Math.min(...fMins))} max=${num(Math.max(...fMaxs))} 近零比例=${num(fNear / fN)}`);

// ---- 梯度消失诊断：镜像 trainStep 构造批次，逐层统计梯度范数 ----
const valBatch = [], polBatch = [];
const rr = mkRng(1234);
for (let i = 0; i < 256; i++) {
  const f = states[i % states.length].st ? stateVector(states[i % states.length].st, states[i % states.length].side) : new Array(20).fill(0);
  valBatch.push({ f, y: rr() > 0.5 ? 1 : 0 });
  const K = 3 + Math.floor(rr() * 3);
  const acts = []; const pi = [];
  for (let k = 0; k < K; k++) { acts.push(new Array(16).fill(0).map(() => num(rr() * 2 - 1))); pi.push(1 / K); }
  polBatch.push({ f, acts, pi });
}
// 手工前向记录梯度（复制 v71-model trainStep 逻辑），统计每层 g 范数
const H = 24, V = model.value, P = model.policy;
function gradReport(B, batch, kind) {
  const D = B.W1[0].length;
  const gW1 = Array.from({ length: H }, () => new Array(D).fill(0));
  const gB1 = new Array(H).fill(0), gW2 = new Array(H).fill(0);
  let vLoss = 0;
  for (const s of batch) {
    const f = s.f, y = s.y;
    const x = s.acts ? f.concat(s.acts[0]) : f;
    const h = B.b1.map((b, i) => Math.tanh(b + B.W1[i].reduce((sm, w, j) => sm + w * x[j], 0)));
    const z = B.b2 + B.W2.reduce((sm, w, i) => sm + w * h[i], 0);
    const v = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    vLoss += -(y * Math.log(v + 1e-9) + (1 - y) * Math.log(1 - v + 1e-9));
    const dv = v - y;
    for (let i = 0; i < H; i++) {
      const dh = dv * B.W2[i] * (1 - h[i] * h[i]);
      gW2[i] += dv * h[i]; gB1[i] += dh;
      for (let j = 0; j < D; j++) gW1[i][j] += dh * x[j];
    }
  }
  const n = batch.length || 1;
  const norm = (g) => Math.sqrt(g.reduce((s, x) => s + x * x, 0)) / n;
  const w1Norm = Math.sqrt(gW1.reduce((s, r) => s + r.reduce((a, x) => a + x * x, 0), 0)) / n;
  console.log(`[grad ${kind}] W2 范数=${num(norm(gW2))} b1 范数=${num(norm(gB1))} W1 范数=${num(w1Norm)}  W2/W1 比=${num(norm(gW2) / (w1Norm || 1e-9))}  均值loss=${num(vLoss / n)}`);
  return { w1Norm, w2Norm: norm(gW2) };
}
const gV = gradReport(V, valBatch, 'value');
const gP = gradReport(P, polBatch, 'policy');
console.log('\n梯度比 policy.W1/value.W1 =', num(gP.w1Norm / (gV.w1Norm || 1e-9)));
console.log('\n=== 结论快照 ===');
console.log(JSON.stringify({ label, states: states.length, valuePred: stat(vPreds), policyEntropy: stat(entropies), maxProb: stat(maxProbs), hNearZero: stat(hNearZero) }, null, 2));
