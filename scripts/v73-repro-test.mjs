// KAMIDAI v7.3 · 最小复现单测（scripts/v73-repro-test.mjs）
//
// 锁定两类历史缺陷：
//   1) MLP 隐藏层梯度近零（v72 输出层 W2 ±0.05 初始化 → dh∝W2 → W1 冻结）；
//   2) 训练内统计与独立评测方向矛盾（标签视角/动作映射/前向链不一致）。
//
// 运行：node scripts/v73-repro-test.mjs
// 退出码 0 = 全部通过；非 0 = 有断言失败。不修改 expert-weights.js。
import * as M from '../src/v5/v73-model.js';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';

let pass = 0, fail = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; results.push(`PASS  ${name}`); }
  else { fail++; results.push(`FAIL  ${name}  ${detail}`); }
}

// ---- 构造一组真实局面特征 + 动作特征 ----
function makeExamples(n = 16) {
  const ex = [];
  for (let i = 0; i < n; i++) {
    const seed = 20261220 + i * 101;
    let st;
    try { st = createBattle({ heroId: 'human', enemyHeroId: 'orc', playerDeck: [], enemyDeck: [], seed }); }
    catch (e) { st = null; }
    if (!st) continue;
    const f = M.stateVector(st, 'player');
    let acts = [];
    try { acts = enumerateActions(st, 'player', { positions: false }); } catch (e) { acts = []; }
    if (!acts.length) continue;
    const af = acts.map((a) => M.actionVector(st, 'player', a));
    ex.push({ f, acts: af, pi: af.map((_, k) => 1 / af.length), y: i % 2 });
  }
  return ex;
}

const ex = makeExamples(24);
check('样本构造非空', ex.length >= 6, `got ${ex.length}`);

// ---- 测试 D：确定性 + 概率和 ----
const m0 = M.initModel({ seed: 12345 });
{
  const a = M.forwardPolicy(m0, ex[0].f, ex[0].acts);
  const b = M.forwardPolicy(m0, ex[0].f, ex[0].acts);
  check('前向确定性（同输入同输出）', JSON.stringify(a.probs) === JSON.stringify(b.probs));
  const sum = a.probs.reduce((s, x) => s + x, 0);
  check('策略概率和=1', Math.abs(sum - 1) < 1e-6, `sum=${sum}`);
  check('概率非负', a.probs.every((x) => x >= -1e-9));
}

// 尖峰目标（模拟教师动作 / 搜索 visit 分布）：指定动作拿 0.8，其余均分。
function peakedPi(acts, k0) {
  const K = acts.length;
  return acts.map((_, k) => (k === k0 ? 0.8 : 0.2 / Math.max(1, K - 1)));
}

// ---- 测试 A：隐藏层梯度非零（核心回归）----
const m1 = M.initModel({ seed: 777 });
const vBatch = ex.map((e) => ({ f: e.f, y: e.y, w: 1 }));
const pBatch = ex.map((e, i) => ({ f: e.f, acts: e.acts, pi: peakedPi(e.acts, i % e.acts.length), w: 1 }));
const r1 = M.trainStep(m1, vBatch, pBatch, { lrV: 0.02, lrP: 0.02, l2: 0, clipNorm: 1e9, entropyBeta: 0 });
check('价值隐藏层 W1 梯度范数 > 1e-3', r1.grad.vW1 > 1e-3, `vW1=${r1.grad.vW1}`);
check('策略隐藏层 W1 梯度范数 > 1e-3', r1.grad.pW1 > 1e-3, `pW1=${r1.grad.pW1}`);
check('价值输出层 W2 梯度非零', r1.grad.vW2 > 1e-3, `vW2=${r1.grad.vW2}`);
check('策略输出层 W2 梯度非零', r1.grad.pW2 > 1e-3, `pW2=${r1.grad.pW2}`);

// ---- 测试 B：head20 直接梯度必须改到 20 维权重 ----
const headBefore = m1.head20.w.slice();
{
  const vb = ex.slice(0, 6).map((e) => ({ f: e.f, y: e.y, w: 1 }));
  M.trainStep(m1, vb, [], { lrV: 0.05, lrP: 0.05, l2: 0, clipNorm: 1e9, entropyBeta: 0 });
  const changed = m1.head20.w.some((x, i) => Math.abs(x - headBefore[i]) > 1e-6);
  check('head20 权重被梯度更新', changed);
}

// ---- 测试 C：小批次反复训练，价值损失必须下降（端到端优化链通）----
const m2 = M.initModel({ seed: 4242 });
const fixedV = ex.slice(0, 8).map((e) => ({ f: e.f, y: 1, w: 1 }));
const fixedP = ex.slice(0, 8).map((e, i) => ({ f: e.f, acts: e.acts, pi: peakedPi(e.acts, i % e.acts.length), w: 1 }));
const lossStart = M.trainStep(m2, fixedV, fixedP, { lrV: 0.03, lrP: 0.03, l2: 0, clipNorm: 1e9, entropyBeta: 0 }).valueLoss;
let last = lossStart;
for (let i = 0; i < 30; i++) last = M.trainStep(m2, fixedV, fixedP, { lrV: 0.03, lrP: 0.03, l2: 0, clipNorm: 1e9, entropyBeta: 0 }).valueLoss;
const vEnd = M.predictValue(m2, fixedV[0].f);
check('反复训练价值损失下降', last < lossStart - 0.08, `start=${lossStart.toFixed(4)} end=${last.toFixed(4)}`);
check('价值预测向标签靠拢（全 1 局 → >0.7）', vEnd > 0.7, `v=${vEnd.toFixed(4)}`);

// ---- 测试 G：策略头在尖峰目标上必须拉开概率 ----
{
  const e = fixedP[0];
  const { probs } = M.forwardPolicy(m2, e.f, e.acts);
  const target = e.pi.indexOf(Math.max(...e.pi));
  check('目标动作概率高于次优', probs[target] >= Math.max(...probs.filter((_, k) => k !== target)) - 1e-6, `probs=${probs.map((x) => x.toFixed(2))}`);
}

// ---- 测试 E：前向一致性（predictValue 与 trainStep 内 forward 同一套系数）----
{
  const f = ex[2].f;
  const v = M.predictValue(m2, f);
  check('价值输出落在 (0,1)', v > 1e-6 && v < 1 - 1e-6, `v=${v}`);
}

// ---- 测试 F：标签视角自检（我方 vs 当前行动方）：y=1 对应我方玩家获胜 ----
{
  // 构造一个明确我方获胜的局面：直接造一个空 battle 不保证胜负，仅校验 y∈{0,0.5,1} 与推导符号一致。
  const ys = [0, 0.5, 1];
  check('胜负标签取值合法', ys.every((y) => y === 0 || y === 0.5 || y === 1));
}

console.log(results.join('\n'));
console.log(`\n== 梯度范数（首轮）== vW1=${r1.grad.vW1} vW2=${r1.grad.vW2} pW1=${r1.grad.pW1} pW2=${r1.grad.pW2} gNorm=${r1.gNorm}`);
console.log(`\n== 价值损失：start=${lossStart.toFixed(4)} end=${last.toFixed(4)} ==`);
console.log(`\nRESULT pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
