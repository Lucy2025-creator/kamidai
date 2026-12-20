// KAMIDAI v7.4 · policy-live 闭环测试（确定性种子 / 分布合法 / 参数变化 / schema / KL / 0 泄漏 / 吞吐下限）
//
// 用法：node scripts/v74-policy-live-test.mjs
// 产物：training/v74/live-policy/test.json（逐项 pass/fail + 耗时）；退出码 0=全通过，1=有失败。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../src/v5/v74-policy.js';
import * as C from './v74-live-core.mjs';
import { mkRng, makeEvent, EVENT_SCHEMA_VERSION, obsToPseudoStateSafe } from './v74-live-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'training', 'v74', 'live-policy');
fs.mkdirSync(OUT_DIR, { recursive: true });

const checks = [];
function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = fn() || {};
    checks.push({ name, pass: true, ms: Date.now() - t0, detail });
  } catch (e) {
    checks.push({ name, pass: false, ms: Date.now() - t0, error: String(e.message || e) });
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const SEED = 20261220;

// 构造一个伪观测（己方手牌可见；对手手牌只给张数，内容置空）
function fakeObs(side, handCount = 4) {
  return {
    self: {
      heroClass: 'MAGE', hp: 30, armor: 0, mana: 2, baseMana: 2, handCount: 3, deckCount: 27,
      secretCount: 0, secretsFired: 0,
      board: [{ id: 'EX1_015', atk: 1, hp: 1 }],
      hand: [{ id: 'CS2_024', name: 'Frostbolt', cost: 2, type: 'SPELL', atk: 0, health: 0 }],
      played: [],
    },
    opponent: {
      heroClass: 'MAGE', hp: 30, armor: 0, mana: 2, baseMana: 2, handCount, deckCount: 26,
      secretCount: 0, secretsFired: 0,
      board: [{ id: 'CS2_182', atk: 4, hp: 5 }],
      hand: [], played: [],
    },
  };
}
const fakeLegal = [
  { type: 'PLAY_CARD', sourceId: 'CS2_024', targetId: 'HERO_08', chooseOne: -1 },
  { type: 'HERO_POWER', sourceId: null, targetId: 'HERO_08', chooseOne: null },
  { type: 'END_TURN', sourceId: null, targetId: null, chooseOne: null },
];

check('确定性种子：同种子初始化权重一致', () => {
  const a = P.mkModel({ seed: SEED });
  const b = P.mkModel({ seed: SEED });
  const d = P.weightDelta(a, b);
  assert(d < 1e-9, `权重差 ${d} 非零`);
  return { weightDelta: d };
});

check('策略分布：概率和=1、非负、采样合法', () => {
  const m = P.mkModel({ seed: SEED });
  const obs = fakeObs('player');
  const f = P.stateFeaturesFromObs(obs, 'player');
  const afs = fakeLegal.map(P.actionFeatures);
  const { probs } = P.forwardPolicy(m, f, afs);
  const sum = probs.reduce((a, b) => a + b, 0);
  assert(Math.abs(sum - 1) < 1e-6, `概率和 ${sum}`);
  assert(probs.every((x) => x >= -1e-9), '存在负概率');
  const rng = mkRng(SEED + 1);
  for (let i = 0; i < 50; i++) {
    const s = C.sampleAction(probs, rng, { temperature: 1, dirichletEps: 0.15 });
    assert(s.index >= 0 && s.index < fakeLegal.length, `索引越界 ${s.index}`);
    const ps = s.probs.reduce((a, b) => a + b, 0);
    assert(Math.abs(ps - 1) < 1e-6, `采样后概率和 ${ps}`);
  }
  return { probSum: +sum.toFixed(6), legalCount: fakeLegal.length };
});

check('训练更新：参数确实发生变化（L2 相对差>0）', () => {
  const m = P.mkModel({ seed: SEED });
  const before = P.snapshot(m);
  const obs = fakeObs('player');
  const f = P.stateFeaturesFromObs(obs, 'player');
  const afs = fakeLegal.map(P.actionFeatures);
  const samples = [];
  for (let i = 0; i < 16; i++) {
    samples.push({ f, afs, idx: i % afs.length, piOld: [0.5, 0.3, 0.2], ret: 1, vTarget: 1, advantage: 0.5, weight: 1 });
  }
  const res = P.trainStep(m, samples, null, { lrV: 0.03, lrP: 0.03, entropyBeta: 0.02, klCoef: 0.05 });
  const after = P.snapshot(m);
  const d = P.weightDelta({ head20: before.head20, value: before.value, policy: before.policy }, { head20: after.head20, value: after.value, policy: after.policy });
  assert(d > 1e-6, `权重差 ${d} 过小，参数未更新`);
  assert(Number.isFinite(res.policyLoss) && Number.isFinite(res.valueLoss), 'loss 非有限');
  return { weightDelta: +d.toFixed(6), policyLoss: res.policyLoss, valueLoss: res.valueLoss, gNorm: res.gNorm };
});

check('KL 锚定：KL≥0 有限且更新后不越界', () => {
  const m = P.mkModel({ seed: SEED });
  const ref = P.snapshot(m);
  const obs = fakeObs('player');
  const f = P.stateFeaturesFromObs(obs, 'player');
  const afs = fakeLegal.map(P.actionFeatures);
  let maxKl = 0;
  for (let ep = 0; ep < 5; ep++) {
    const samples = [{ f, afs, idx: 0, piOld: [0.5, 0.3, 0.2], ret: 1, vTarget: 1, advantage: 0.3, weight: 1 }];
    const res = P.trainStep(m, samples, ref, { klCoef: 0.05, entropyBeta: 0.02 });
    assert(Number.isFinite(res.kl) && res.kl >= -1e-9, `KL 非法 ${res.kl}`);
    maxKl = Math.max(maxKl, res.kl);
  }
  assert(maxKl < 2, `KL 上限越界 ${maxKl}`);
  return { maxKl: +maxKl.toFixed(4) };
});

check('隐藏信息 0 泄漏：对手手牌内容不进特征，伪局面对手手牌全空', () => {
  const obs = fakeObs('player', 5);
  // 注入对手隐藏手牌内容（绝不能被读取）
  obs.opponent.hand = [{ id: 'SECRET_LEAK_1' }, { id: 'SECRET_LEAK_2' }];
  const st = obsToPseudoStateSafe(obs, 'player');
  const enemy = st.players.enemy;
  assert(enemy.hand.length === obs.opponent.handCount, '对手手牌张数应等于公开张数');
  assert(enemy.hand.every((x) => x === null), '对手手牌内容被泄漏进伪局面');
  const f = P.stateFeaturesFromObs(obs, 'player');
  assert(f.length === 20, `特征维度 ${f.length}`);
  const leak = JSON.stringify(f).includes('SECRET_LEAK');
  assert(!leak, '特征向量包含对手隐藏卡 id');
  return { dim: f.length, opponentHandCount: enemy.hand.length };
});

check('事件 schema 完整：必填字段齐全且类型正确', () => {
  const ev = makeEvent({
    gameId: 'test-1', episode: 0, opponent: 'greedy', winner: 'player',
    reward: 0.8, shaping: { boardHp: 0.2, cardDiff: 0.1, tempo: 0.05 },
    rollingWinrate100: 0.5, entropy: 1.2, policyLoss: 0.4, valueLoss: 0.3,
    weightsVersion: 'v74-test', elapsedMs: 12, kl: 0.1, decisions: 6, advantage: 0.2,
    engine: 'js-engine',
  });
  const required = ['schema', 'gameId', 'ts', 'episode', 'opponent', 'winner', 'reward', 'shaping',
    'rollingWinrate100', 'entropy', 'policyLoss', 'valueLoss', 'evalScore', 'evalDelta', 'weightsVersion',
    'elapsedMs', 'kl', 'decisions', 'advantage', 'engine', 'reanalysis'];
  for (const k of required) assert(ev[k] !== undefined, `缺字段 ${k}`);
  assert(ev.schema === EVENT_SCHEMA_VERSION, 'schema 版本不符');
  return { fields: required.length };
});

check('吞吐下限：训练步 32 样本 < 300ms', () => {
  const m = P.mkModel({ seed: SEED });
  const obs = fakeObs('player');
  const f = P.stateFeaturesFromObs(obs, 'player');
  const afs = fakeLegal.map(P.actionFeatures);
  const samples = [];
  for (let i = 0; i < 32; i++) samples.push({ f, afs, idx: i % afs.length, piOld: [0.5, 0.3, 0.2], ret: 1, vTarget: 1, advantage: 0.2, weight: 1 });
  const t0 = Date.now();
  P.trainStep(m, samples, null, {});
  const trainMs = Date.now() - t0;
  assert(trainMs < 300, `训练步 ${trainMs}ms 超下限`);
  return { trainMs };
});

async function checkJsBatch() {
  const t0 = Date.now();
  const ctx = await C.initContext({ seed: SEED });
  const stats = await C.driveJsBatch(ctx, { startSeed: SEED, games: 4, opponentBot: 'greedy', opts: runOptsTest() });
  const gamesMs = Date.now() - t0;
  try {
    assert(stats.games === 4, `只完成 ${stats.games} 局`);
    assert(stats.decisions > 0, '无决策样本');
    assert(gamesMs < 30_000, `4 局 ${gamesMs}ms 超下限`);
    checks.push({ name: 'JS 端到端 4 局 < 30s', pass: true, ms: gamesMs, detail: { games: stats.games, decisions: stats.decisions } });
  } catch (e) {
    checks.push({ name: 'JS 端到端 4 局 < 30s', pass: false, ms: gamesMs, error: String(e.message || e) });
  }
}

function runOptsTest() {
  return { dirichletEps: 0.1, shapingWeight: 0.3, entropyBeta: 0.02, replayN: 8, lrV: 0.02, lrP: 0.02, klCoef: 0.05 };
}

// ---------------- 汇总 ----------------

await checkJsBatch();

const passed = checks.filter((c) => c.pass).length;
const summary = {
  generatedAt: new Date().toISOString(),
  schema: 'v7.4-onpolicy-test-1',
  seed: SEED,
  total: checks.length, passed, failed: checks.length - passed,
  pass: checks.every((c) => c.pass),
  checks,
};
fs.writeFileSync(path.join(OUT_DIR, 'test.json'), JSON.stringify(summary, null, 2));
console.log(`[v74-test] ${passed}/${checks.length} passed`);
for (const c of checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name} ${c.ms}ms${c.error ? ' :: ' + c.error : ''}`);
process.exit(summary.pass ? 0 : 1);
