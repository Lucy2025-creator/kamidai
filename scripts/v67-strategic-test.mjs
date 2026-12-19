// KAMIDAI v6.7 · 两级（局部 vs 全局）AI 策略自检
// 覆盖：① 返回结构与候选 local/global 分；② 斩杀局面优先斩杀；③ globalWeight=0 与 >0 评分/行为差异；
//       ④ 确定化不读取真实对手手牌/牌库（隐藏字段删除 + Proxy 毒化仍不崩溃）；⑤ 同种子可复现；⑥ 单步性能上限。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, cloneState, enumerateActions } from '../src/v5/engine.js';
import { STARTER_DECKS } from '../src/v5/cards.js';
import { findLethalLine, quickPolicyAction } from '../src/v5/expert.js';
import { twoLevelChooseAction } from '../src/v5/strategic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const checks = [];
function ok(c, name, detail = '') {
  if (c) { pass++; console.log('  ok  ' + name + (detail ? ' · ' + detail : '')); }
  else { fail++; console.log('  FAIL ' + name + (detail ? ' · ' + detail : '')); }
  checks.push({ name, pass: !!c, detail });
}

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** 推进到中盘（最多 6 回合），返回未结束的局面 */
function makeMidgame(seed = 11) {
  const st = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: STARTER_DECKS.warrior, enemyDeck: STARTER_DECKS.mage, seed });
  const rng = mkRng(seed);
  let outer = 0;
  while (!st.winner && st.turn <= 6 && outer++ < 30) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 12) {
      const a = quickPolicyAction(st, now, rng);
      if (!a || a.type === 'end') { applyAction(st, now, { type: 'end' }, null); break; }
      applyAction(st, now, a, null);
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, null); } catch (e) { break; } }
  }
  return st;
}

// ---------------------------------------------------------------- ① 返回结构
console.log('■ 1. 两级决策返回结构与候选分');
{
  const st = makeMidgame(21);
  const r = twoLevelChooseAction(st, 'player', { seed: 1, budgetMs: 120 });
  ok(r && typeof r === 'object', '返回决策对象');
  ok(r.action && typeof r.action === 'object', '含 action 字段');
  ok(Number.isFinite(r.score) && Number.isFinite(r.localScore) && Number.isFinite(r.globalScore) && Number.isFinite(r.winrate), 'score/localScore/globalScore/winrate 均为有限数');
  ok(Array.isArray(r.candidates) && r.candidates.length >= 1, '候选列表非空');
  const c = r.candidates[0];
  ok(c && c.action && Number.isFinite(c.local) && Number.isFinite(c.global) && Number.isFinite(c.winrate) && typeof c.reason === 'string', '候选含 action/local/global/winrate/reason');
  ok(r.debug && Number.isFinite(r.debug.elapsedMs) && r.debug.seed !== undefined, 'debug 含耗时与种子');
}

// ---------------------------------------------------------------- ② 斩杀优先
console.log('■ 2. 斩杀局面优先执行斩杀线');
{
  const st = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: STARTER_DECKS.warrior, enemyDeck: STARTER_DECKS.mage, seed: 7 });
  st.players.enemy.hp = 5;
  st.players.player.board.push({
    uid: st.uid++, cardId: 'dyn_lethal_test', name: '试炼之刃', atk: 5, hp: 5, maxHp: 5,
    baseAtk: 5, baseHp: 5, kw: {}, attacksThisTurn: 0, justPlayed: false, frozen: false, token: true,
  });
  let line = null;
  try { line = findLethalLine(st, 'player', { maxNodes: 180, branch: 10, maxDepth: 4 }); } catch (e) { line = null; }
  ok(!!line && line.length > 0, '构造出本回合确定斩杀线', `line=${line ? line.length : 0}`);

  const r = twoLevelChooseAction(st, 'player', { seed: 2 });
  ok(r.debug.lethal === true, '决策标记为斩杀');
  ok(r.action.type === 'attack' && r.action.target && r.action.target.type === 'hero' && r.action.target.side === 'enemy', '首选动作是攻击敌方英雄');

  // 执行整条斩杀线，验证确实获胜
  const sim = cloneState(st);
  let won = false;
  try {
    for (const a of line) { if (sim.winner) break; applyAction(sim, 'player', a, null); }
    won = sim.winner === 'player';
  } catch (e) { won = false; }
  ok(won, '执行斩杀线后获胜');
}

// ---------------------------------------------------------------- ③ λ=0 与 λ>0 差异
console.log('■ 3. globalWeight=0 与 >0 的评分/行为差异');
{
  const st = makeMidgame(31);
  const r0 = twoLevelChooseAction(st, 'player', { globalWeight: 0, seed: 3 });
  const r1 = twoLevelChooseAction(st, 'player', { globalWeight: 0.5, seed: 3 });
  const r2 = twoLevelChooseAction(st, 'player', { globalWeight: 1, seed: 3 });
  ok(Math.abs(r0.score - r0.localScore) < 1e-6, 'λ=0：最终分等于局部分');
  ok(Math.abs(r2.score - r2.globalScore) < 1e-6, 'λ=1：最终分等于全局分');
  ok(Number.isFinite(r0.globalScore) && r0.globalScore > 0 && r0.globalScore < 1, 'λ=0 仍计算全局胜率（供报告/监控）');
  const actionDiff = JSON.stringify(r0.action) !== JSON.stringify(r2.action);
  const rankingDiff = r0.candidates.some((c, i) => r2.candidates[i] && JSON.stringify(c.action) !== JSON.stringify(r2.candidates[i].action));
  ok(actionDiff || rankingDiff, 'λ=0 与 λ=1 动作或候选排序存在差异', `actionDiff=${actionDiff}, rankingDiff=${rankingDiff}`);
}

// ---------------------------------------------------------------- ④ 隐藏信息毒化不崩溃
console.log('■ 4. 隐藏字段删除 / Proxy 毒化后仍可运行（不读真实对手手牌/牌库）');
{
  // 4a. 删除对手隐藏字段
  const st = makeMidgame(41);
  const foe = st.players.enemy;
  foe.hand = []; foe.deck = []; foe.secrets = []; foe.heroCard = null;
  let crashed = false;
  try { twoLevelChooseAction(st, 'player', { seed: 4, budgetMs: 100 }); } catch (e) { crashed = true; }
  ok(!crashed, '删除对手手牌/牌库/奥秘/英雄牌后不崩溃');

  // 4b. Proxy 毒化：隐藏区域读取返回占位值，禁止抛错、禁止依赖真实内容
  const st2 = makeMidgame(42);
  const poison = () => new Proxy([], {
    get(t, p) {
      if (p === 'length') return 0;
      if (p === 'map' || p === 'filter' || p === 'some' || p === 'find' || p === 'slice') return () => [];
      return {};
    },
    set() { return true; },
  });
  st2.players.enemy.hand = poison();
  st2.players.enemy.deck = poison();
  st2.players.enemy.secrets = poison();
  let crashed2 = false;
  try { twoLevelChooseAction(st2, 'player', { seed: 5, budgetMs: 100 }); } catch (e) { crashed2 = true; }
  ok(!crashed2, 'Proxy 毒化对手隐藏区域后不崩溃');
}

// ---------------------------------------------------------------- ⑤ 可复现
console.log('■ 5. 同种子可复现（同动作、同分数）');
{
  const st = makeMidgame(51);
  const opts = { globalWeight: 0.5, depth: 2, rollouts: 2, seed: 12345 };
  const a = twoLevelChooseAction(st, 'player', opts);
  const b = twoLevelChooseAction(cloneState(st), 'player', opts);
  ok(JSON.stringify(a.action) === JSON.stringify(b.action), '同种子动作一致');
  ok(a.score === b.score && a.localScore === b.localScore && a.globalScore === b.globalScore && a.winrate === b.winrate, '同种子分数一致');
  // 不同种子允许不同，但不应崩溃
  let crashed = false;
  try { twoLevelChooseAction(st, 'player', { seed: 98765 }); } catch (e) { crashed = true; }
  ok(!crashed, '换种子正常运行');
}

// ---------------------------------------------------------------- ⑥ 性能
console.log('■ 6. 单步性能（默认预算内）');
{
  const samples = [];
  for (let i = 0; i < 10; i++) {
    const st = makeMidgame(60 + i);
    const t0 = Date.now();
    twoLevelChooseAction(st, 'player', { globalWeight: 0.5, depth: 2, rollouts: 2, candidateLimit: 6, budgetMs: 120 });
    samples.push(Date.now() - t0);
  }
  const sorted = samples.slice().sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const max = sorted[sorted.length - 1];
  ok(median <= 150, `中位耗时 ≤150ms（实际 ${median}ms）`, `p95=${p95}ms, max=${max}ms`);
  ok(p95 <= 300, `p95 耗时 ≤300ms（实际 ${p95}ms）`);
  var perf = { samples, medianMs: median, p95Ms: p95, maxMs: max };
}

// ---------------------------------------------------------------- 落盘
const report = {
  generatedAt: new Date().toISOString(),
  version: 'v6.7-strategic',
  pass, fail,
  checks,
  performance: perf,
};
fs.mkdirSync(path.join(ROOT, 'training/v67'), { recursive: true });
const outFile = path.join(ROOT, 'training/v67/strategic-test.json');
fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
console.log('\n[saved]', outFile);
console.log(JSON.stringify({ pass, fail, medianMs: perf.medianMs, p95Ms: perf.p95Ms }, null, 2));
process.exitCode = fail ? 1 : 0;
