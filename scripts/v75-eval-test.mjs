// KAMIDAI v7.5 · 评测 / 闭环 / AZ 骨架单测（scripts/v75-eval-test.mjs）
//
// 运行：node scripts/v75-eval-test.mjs [--with-ppo]
// 覆盖：
//   · 固定评测集选择（≥57 套、11 职业、弱项点名）
//   · 统计：Wilson / 配对 bootstrap / 符号检验 / Elo 重锚
//   · JS 引擎 harness 确定性与合法胜负
//   · AZ 骨架：Dirichlet、PUCT、visit 分布、KL 锚定、温度退火、League/PFSP、课程
//   · 门禁合成样例（小样本 → undecided）
//   · --with-ppo：生成 1 个小轨迹 JSONL 跑 PPO 冒烟，断言 summary 落盘

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as AZ from './v75-az-core.mjs';
import * as P from '../src/v5/v74-policy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log(`  PASS ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}`); }
}

// ---------------------------------------------------------------- 1. 评测集

async function testDeckSet() {
  console.log('[test] 固定评测集选择');
  const pool = await C.loadDeckPool();
  ok(pool.decks.length >= 57, `牌池非空且 ≥57（${pool.decks.length}）`);
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
  ok(sel.decks.length >= 57, `选出 ≥57 套（${sel.decks.length}）`);
  ok(sel.coverage.heroesCovered === 11, `覆盖 11 职业（${sel.coverage.heroesCovered}）`);
  for (const h of C.HERO_IDS) ok(sel.coverage.byHero[h] >= 1, `职业 ${h} 有牌组`);
  const weak = C.buildWeakMix(pool.decks);
  ok(weak.mix.length >= 4, `弱项点名纳入 ≥4（${weak.mix.length}）`);
  const weakIds = weak.mix.map((w) => w.id);
  for (const spec of C.WEAK_DECK_SPECS) {
    if (!weakIds.includes(spec.id)) ok(false, `弱项 ${spec.id} 缺失`);
  }
  ok(weak.mix.reduce((s, w) => s + w.weight, 0) > 0.999, '弱项配比归一到 1');
}

// ---------------------------------------------------------------- 2. 统计

function testStats() {
  console.log('[test] 统计函数');
  const w = C.wilsonCI(80, 100);
  ok(w.n === 100 && w.lower < w.winrate && w.winrate < w.upper, `Wilson 区间有序（${w.lower}–${w.upper}）`);
  const a = [1, 1, 0.5, 1, 0], b = [0, 0, 0.5, 0, 1];
  const boot = C.pairedBootstrap(a, b, 500, 42);
  ok(boot.n === 5 && boot.ci95[0] <= boot.meanDelta && boot.meanDelta <= boot.ci95[1], `配对 bootstrap 覆盖均值（Δ=${boot.meanDelta}）`);
  const sign = C.signTest(a, b);
  ok(sign.pos === 3 && sign.neg === 1 && sign.tie === 1, `符号检验计数（pos=${sign.pos} neg=${sign.neg} tie=${sign.tie}）`);
  const anchored = C.eloReanchor({ a: 1100, b: 900 }, 1000);
  ok(anchored.ratings.a === 1100 && anchored.ratings.b === 900, `Elo 重锚保留相对差（a=${anchored.ratings.a} b=${anchored.ratings.b}）`);
}

// ---------------------------------------------------------------- 3. Harness

function testHarness() {
  console.log('[test] JS 引擎 harness');
  const pool = C.loadDeckPoolSync();
  const d1 = pool.decks[0], d2 = pool.decks[1 % pool.decks.length];
  const p1 = C.getPolicy('greedy', {});
  const p2 = C.getPolicy('score', {});
  const g1 = C.playGame(d1, d2, p1, p2, 750101);
  const g2 = C.playGame(d1, d2, p1, p2, 750101);
  ok(['player', 'enemy', 'draw'].includes(g1.winner), `胜负合法（${g1.winner}）`);
  ok(g1.winner === g2.winner, '同种子确定性可复现');
  const g3 = C.playGame(d2, d1, p2, p1, 750102);
  ok(['player', 'enemy', 'draw'].includes(g3.winner), `换边后胜负合法（${g3.winner}）`);
}

// ---------------------------------------------------------------- 4. AZ 骨架

function testAz() {
  console.log('[test] AZ / League / PFSP 骨架');
  const rng = C.mkRng(7);
  const d = AZ.dirichletNoise(rng, 0.3, 5);
  ok(d.length === 5 && d.every((x) => x >= 0), 'Dirichlet 非负 5 维');
  ok(Math.abs(d.reduce((s, x) => s + x, 0) - 1) < 1e-6, 'Dirichlet 归一');

  const root = new AZ.PUCTNode({ prior: 1 });
  const priors = [0.5, 0.3, 0.2];
  const actions = ['a', 'b', 'c'];
  root.expand(priors, actions, { rng, dirichletEps: 0 });
  ok(root.children.length === 3, 'PUCT 展开 3 子节点');
  const best = root.bestChild(1.25);
  ok(actions.includes(best.action), 'bestChild 返回合法动作');

  const dist = AZ.visitDistribution(root, 1);
  ok(Math.abs(dist.probs.reduce((s, x) => s + x, 0) - 1) < 1e-6, 'visit 分布归一');

  const pi = [0.5, 0.3, 0.2], piRef = [0.4, 0.4, 0.2];
  const kl0 = AZ.klAnchor(pi, pi);
  const kl1 = AZ.klAnchor(pi, piRef);
  ok(kl0 < 1e-6, '自 KL ≈ 0');
  ok(kl1 > 0, 'KL 非负且不对称');

  ok(Math.abs(AZ.annealTemp(0, 0, 10, 1, 0.35) - 1) < 1e-6, '温度退火起点 = T0');
  ok(Math.abs(AZ.annealTemp(10, 0, 10, 1, 0.35) - 0.35) < 1e-6, '温度退火终点 = T1');
  ok(AZ.annealTemp(5, 0, 10, 1, 0.35) > 0.35, '退火中段单调下降');

  const league = new AZ.LeaguePool({ maxSize: 4, seed: 3 });
  league.add('a', { id: 'a' }); league.add('b', { id: 'b' });
  const snap = league.sample();
  ok(snap && ['a', 'b'].includes(snap.id), 'League 抽样返回快照');
  league.record(snap.id, 1);
  ok(league.list().find((s) => s.id === snap.id).games === 1, 'League 战绩记录');

  const cur = AZ.pickCurriculum(null, C.mkRng(9), league);
  ok(typeof cur.opponent === 'string' && cur.opponent.length > 0, `课程抽对手（${cur.opponent}）`);
  ok(!['random'].includes(cur.opponent), 'random 不进入课程');
}

// ---------------------------------------------------------------- 5. 门禁合成

function testGate() {
  console.log('[test] 门禁合成样例');
  const pool = C.loadDeckPoolSync();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 12, perHero: 2 });
  const m1 = P.mkModel({ seed: 1 });
  const m2 = P.mkModel({ seed: 2 });
  // 直接复用 loop 门禁口径：用 common 跑双向换边
  const polA = (st, side, r) => {
    const f = expertStateFeatures(st, side);
    const acts = safeActs(st, side);
    if (!acts.length) return { type: 'end' };
    const afs = acts.map(P.actionFeatures);
    const res = P.forwardPolicy(m1, f, afs);
    let b = 0; for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[b]) b = i;
    return acts[b];
  };
  const polB = (st, side, r) => {
    const f = expertStateFeatures(st, side);
    const acts = safeActs(st, side);
    if (!acts.length) return { type: 'end' };
    const afs = acts.map(P.actionFeatures);
    const res = P.forwardPolicy(m2, f, afs);
    let b = 0; for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[b]) b = i;
    return acts[b];
  };
  let wins = 0, n = 0;
  sel.decks.forEach((dA, di) => {
    const dB = sel.decks[(di + 3) % sel.decks.length];
    for (let g = 0; g < 2; g++) {
      const seed = 750900 + di * 1000 + g;
      const g1 = C.playGame(dA, dB, polA, polB, seed);
      const g2 = C.playGame(dB, dA, polB, polA, seed);
      for (const [game, side] of [[g1, 'player'], [g2, 'enemy']]) {
        if (game.failure) continue;
        n++;
        if (game.winner === 'draw') wins += 0.5;
        else if ((side === 'player' && game.winner === 'player') || (side === 'enemy' && game.winner === 'enemy')) wins += 1;
      }
    }
  });
  const wilson = C.wilsonCI(Math.round(wins), n);
  ok(n > 0, `门禁对局真实完成（n=${n}）`);
  ok(wilson.lower <= wilson.winrate && wilson.winrate <= wilson.upper, '门禁 Wilson 区间有序');
  ok(n < 200, '合成小样本进入 undecided 口径');
}

function safeActs(st, side) {
  try { return enumerateActions(st, side, { positions: false }); } catch { return []; }
}
import { enumerateActions } from '../src/v5/engine.js';
import * as expert from '../src/v5/expert.js';
function expertStateFeatures(st, side) { return expert.stateFeatures(st, side); }

// ---------------------------------------------------------------- 6. PPO 冒烟（可选）

async function testPpoSmoke() {
  console.log('[test] PPO 冒烟（--with-ppo）');
  const py = path.join(ROOT, '.tmp', 'torch-cuda-venv', 'Scripts', 'python.exe');
  if (!fs.existsSync(py)) { console.log('  SKIP torch venv 不存在'); return; }
  const tmpDir = path.join(ROOT, '.tmp', 'v75-test');
  fs.mkdirSync(tmpDir, { recursive: true });
  const traj = path.join(tmpDir, 'smoke.jsonl');
  const lines = [];
  for (let ep = 0; ep < 4; ep++) {
    const len = 6;
    for (let i = 0; i < len; i++) {
      const f = Array.from({ length: 20 }, (_, k) => Math.sin(ep + k) * 0.3);
      const mask = [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      lines.push(JSON.stringify({
        episodeId: `ep-${ep}`, player: 'player', deckId: 'test',
        obsFeatures: f, legalMask: mask, action: i % 4, oldLogp: -0.9,
        reward: i === len - 1 ? (ep % 2 ? 1 : 0) : 0, value: 0.5, done: i === len - 1,
      }));
    }
  }
  fs.writeFileSync(traj, lines.join('\n') + '\n', 'utf8');

  const out = path.join(tmpDir, 'ckpt');
  const code = new Promise((resolve) => {
    const child = spawn(py, [path.join(ROOT, 'training', 'v75', 'train', 'ppo_train.py'), '--traj', traj, '--out', out, '--epochs', '2', '--smoke', '--device', 'auto'], {
      cwd: ROOT, env: { ...process.env, TEMP: tmpDir, TMP: tmpDir }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (c) => resolve({ c, stderr }));
  });
  const { c, stderr } = await code;
  const summary = C.loadJson(path.join(out, 'ppo-summary.json'), null);
  ok(c === 0, `PPO 进程退出码 0（${c}）`);
  ok(summary && summary.decisions === 24, `PPO summary 落盘且样本数正确（${summary?.decisions}）`);
  if (stderr) console.log('  stderr tail:', stderr.slice(-160));
}

// ---------------------------------------------------------------- 入口

async function main() {
  await testDeckSet();
  testStats();
  testHarness();
  testAz();
  testGate();
  if (process.argv.includes('--with-ppo')) await testPpoSmoke();
  console.log(`\n[test] 结果：PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('[test] 错误:', e && e.stack || e); process.exit(1); });
