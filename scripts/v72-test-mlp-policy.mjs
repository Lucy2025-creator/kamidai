// v7.2 可复现自检：MLP 策略头前向、多世界搜索、隐藏信息合规、参数量一致性。
// 运行：node scripts/v72-test-mlp-policy.mjs   （退出码 0 = 全部通过）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, enumerateActions, cloneState, applyAction } from '../src/v5/engine.js';
import { deserialize, forwardPolicy, stateVector, actionVector, predictValue } from '../src/v5/v71-model.js';
import { searchDecision } from '../src/v5/v71-search.js';
import { stateFeatures } from '../src/v5/expert.js';
import { determinizeFromBelief } from '../src/v5/belief.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function parseArgs(argv) { const o = {}; for (let i = 2; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const v = argv[i + 1]; o[a.slice(2)] = (v === undefined || v.startsWith('--')) ? true : v; } } return o; }
const ARGS = parseArgs(process.argv);
const CAND = path.resolve(ROOT, ARGS.model || 'training/v71/train/candidate.json');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('  PASS · ' + msg);
  else { failures++; console.error('  FAIL · ' + msg); }
}
function countOne(h) {
  return (h.W1 || []).reduce((s, r) => s + r.length, 0) + (h.b1 || []).length + (h.W2 || []).length + 1;
}
function countMlp(pm) { return countOne(pm.value) + countOne(pm.policy); }

console.log('== 1. 候选模型结构与参数量 ==');
const cand = JSON.parse(fs.readFileSync(CAND, 'utf8'));
const pm = cand.policyModel;
assert(pm && pm.arch === 'mlp-2layer', 'policyModel.arch = mlp-2layer');
assert(pm.value && pm.policy, 'policyModel 含 value/policy 分支');
assert(pm.stateDim === 20 && pm.actionDim === 16 && pm.hidden === 24, '维度 20/16/24 完整');
const params = countMlp(pm);
assert(params > 0, `MLP 参数量可计算 = ${params}`);

const m = deserialize(cand);
let nan = 0;
(function walk(o) {
  if (typeof o === 'number') { if (!isFinite(o)) nan++; }
  else if (o && typeof o === 'object') for (const k of Object.keys(o)) walk(o[k]);
})(m);
assert(nan === 0, `反序列化后 0 个 NaN/Inf（发现 ${nan}）`);

console.log('== 2. 真实局面上 MLP 策略头前向 ==');
const decks = DECK_DB.filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

function makeBattle(g) {
  const rng = mkRng(9001 + g * 31);
  const da = decks[Math.floor(rng() * decks.length)];
  const db = decks[Math.floor(rng() * decks.length)];
  return createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: 90000 + g * 131 });
}

// vModel 20 维 LR 适配器 1-ply 价值选择（与 eval 旧口径一致）
function lrPick(st, side) {
  let acts = [];
  try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return { type: 'end' };
  const scoreAct = (a) => {
    let cl;
    try { cl = cloneState(st); applyAction(cl, side, a, []); } catch (e) { return -1e9; }
    if (cl.winner === side) return 1e6;
    if (cl.winner) return -1e6;
    const f = stateFeatures(cl, side);
    let z = cand.vModel.bias;
    for (let i = 0; i < f.length && i < cand.vModel.w.length; i++) z += cand.vModel.w[i] * f[i];
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  };
  let best = acts[0], bestS = -1e9;
  for (const a of acts) { const s = scoreAct(a); if (s > bestS) { bestS = s; best = a; } }
  return best;
}

let mlpDiff = 0, sampled = 0, states = 0;
for (let g = 0; g < 6 && states < 12; g++) {
  let st;
  try { st = makeBattle(g); } catch (e) { continue; }
  let steps = 0;
  while (!st.winner && st.turn <= 20 && steps < 40 && states < 12) {
    const acts = enumerateActions(st, 'player', { positions: false });
    if (acts.length > 1) {
      const f = stateVector(st, 'player');
      const af = acts.map((a) => actionVector(st, 'player', a));
      const { probs } = forwardPolicy(m, f, af);
      assert(probs.length === acts.length && probs.every((x) => isFinite(x) && x >= -1e-9), `局面 ${states} MLP 概率有限非负`);
      const mi = probs.indexOf(Math.max(...probs));
      const li = acts.indexOf(lrPick(st, 'player'));
      sampled++;
      if (mi !== li) mlpDiff++;
      states++;
    }
    // 推进一回合：我方 MLP，对手 greedy
    const pa = enumerateActions(st, 'player', { positions: false });
    const f = stateVector(st, 'player'); const af = pa.map((a) => actionVector(st, 'player', a));
    const { probs } = forwardPolicy(m, f, af);
    const a = pa[probs.indexOf(Math.max(...probs))] || { type: 'end' };
    try { applyAction(st, 'player', a, []); } catch (e) {}
    const eb = enumerateActions(st, 'enemy', { positions: false });
    if (eb.length) { const b = eb[Math.floor(mkRng(g * 7 + steps)() * eb.length)]; try { applyAction(st, 'enemy', b, []); } catch (e) {} }
    steps++;
  }
}
assert(sampled > 0, `采样到 ${sampled} 个可决策局面`);
assert(mlpDiff > 0, `MLP 策略头与 vModel LR 选动作存在差异（${mlpDiff}/${sampled}）`);

console.log('== 3. 多世界信念确定化搜索（worlds 1 vs 4）==');
const st0 = makeBattle(1);
const d1 = searchDecision(st0, 'player', m, { depth: 2, width: 6, budget: 4, worlds: 1 });
const d4 = searchDecision(st0, 'player', m, { depth: 2, width: 6, budget: 4, worlds: 4 });
assert(d1.pi.length === d1.acts.length && d1.pi.every((x) => isFinite(x) && x >= 0), 'worlds=1 visit 分布有限非负');
assert(d4.pi.length === d4.acts.length && d4.pi.every((x) => isFinite(x) && x >= 0), 'worlds=4 visit 分布有限非负');
assert(d1.worlds === 4 && d4.worlds === 16, `worlds 样本计数 worlds1=${d1.worlds} worlds4=${d4.worlds}`);
console.log(`  · worlds=1 耗时 ${d1.elapsedMs}ms / worlds=4 耗时 ${d4.elapsedMs}ms`);

console.log('== 4. 隐藏信息合规（特征不随对手手牌内容变化）==');
const stH = makeBattle(2);
const fBefore = stateFeatures(stH, 'player');
const foe = stH.players.enemy;
const saved = (foe.hand || []).map((c) => c && c.cardId);
for (let i = 0; i < (foe.hand || []).length; i++) if (foe.hand[i]) foe.hand[i].cardId = 'hs_fake_hidden_card';
const fAfter = stateFeatures(stH, 'player');
foe.hand.forEach((c, i) => { if (c) c.cardId = saved[i]; });
assert(fBefore.length === fAfter.length && fBefore.every((x, i) => Math.abs(x - fAfter[i]) < 1e-9), '篡改对手手牌 cardId 后 20 维特征不变');

// 信念确定化只作用于克隆世界线，不改原始局面的对手手牌身份
const cl = cloneState(stH);
const origFoeHand = (stH.players.enemy.hand || []).map((c) => c && c.cardId);
determinizeFromBelief(cl, 'player', mkRng(12345));
const afterCl = (stH.players.enemy.hand || []).map((c) => c && c.cardId);
assert(JSON.stringify(origFoeHand) === JSON.stringify(afterCl), '确定化只改克隆，原始局面对手手牌未被修改');

console.log(failures === 0 ? '\n全部通过 ✔' : `\n${failures} 项失败 ✘`);
process.exit(failures === 0 ? 0 : 1);
