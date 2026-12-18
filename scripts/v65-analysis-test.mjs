// v65 卡组深度分析模块自检脚本
// 运行：node scripts/v65-analysis-test.mjs
// 覆盖：STARTER_DECKS / DECK_DB 真实牌组结构校验、特殊构造牌组（随机发动机 / 高费曲线 / 纯直伤）、
//       空卡组健壮性、DECK_DB 每职业抽样；失败 exit 1。
import { V5_CARDS, STARTER_DECKS, poolFor } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  deepAnalyzeDeck,
  analyzeRandomness,
  burnReach,
  detectWinConditions,
  detectFatalFlaws,
  buildMulliganGuide,
} from '../src/v5/deck-analysis.js';

let failures = 0;
const fail = (msg) => { failures++; console.error(`✗ ${msg}`); };
const ok = (msg) => console.log(`✓ ${msg}`);

// ---------------------------------------------------------------------------
// 结构校验
// ---------------------------------------------------------------------------

function deckNameSet(deck) {
  return new Set(deck.map((id) => V5_CARDS[id]?.name).filter(Boolean));
}

function assertStructure(heroId, deck, label) {
  let res;
  try {
    res = deepAnalyzeDeck(heroId, deck);
  } catch (e) {
    fail(`[${label}] 抛错：${e && e.message ? e.message : e}`);
    return null;
  }
  const errs = [];

  if (!Array.isArray(res.winConditions) || res.winConditions.length < 1) errs.push('winConditions 至少 1 条');
  if (!Array.isArray(res.fatalFlaws) || res.fatalFlaws.length < 1) errs.push('fatalFlaws 至少 1 条');

  const r = res.randomness;
  for (const k of ['total', 'discoverCount', 'randomCount', 'variance', 'score', 'cards', 'assessment', 'gambleOuts']) {
    if (!(k in r)) errs.push(`randomness.${k} 缺失`);
  }
  if (!['低', '中', '高'].includes(r.variance)) errs.push('randomness.variance 等级非法');
  if (!(r.score >= 0 && r.score <= 100)) errs.push('randomness.score 越界');

  for (const w of res.winConditions) {
    for (const k of ['title', 'type', 'strength', 'description', 'evidence', 'cards']) {
      if (!(k in w)) errs.push(`winCondition.${k} 缺失`);
    }
    if (!(w.strength >= 1 && w.strength <= 5)) errs.push(`制胜点强度越界：${w.title}`);
  }
  for (const f of res.fatalFlaws) {
    for (const k of ['title', 'severity', 'description', 'evidence', 'advice']) {
      if (!(k in f)) errs.push(`flaw.${k} 缺失`);
    }
    if (!['致命', '严重', '一般'].includes(f.severity)) errs.push(`缺陷严重度非法：${f.title}`);
  }

  const names = deckNameSet(deck);
  for (const side of ['vsAggro', 'vsControl']) {
    for (const n of res.mulligan[side].keep) if (!names.has(n)) errs.push(`keep「${n}」不在卡组中`);
    for (const n of res.mulligan[side].replace) if (!names.has(n)) errs.push(`replace「${n}」不在卡组中`);
  }

  for (const k of ['keyCards', 'similarMetaDecks', 'gamePlan', 'summary', 'suggestions']) {
    if (!(k in res)) errs.push(`返回字段 ${k} 缺失`);
  }

  if (errs.length) fail(`[${label}] ${errs.join('；')}`);
  else ok(`[${label}] 结构合法（制胜点 ${res.winConditions.length} / 缺陷 ${res.fatalFlaws.length} / 随机 ${r.variance}）`);
  return res;
}

// ---------------------------------------------------------------------------
// 1. STARTER_DECKS 真实起始牌组
// ---------------------------------------------------------------------------

console.log('\n== STARTER_DECKS 起始牌组 ==');
for (const [heroId, deck] of Object.entries(STARTER_DECKS)) {
  assertStructure(heroId, deck, `starter:${heroId}`);
}

// ---------------------------------------------------------------------------
// 2. 特殊构造牌组
// ---------------------------------------------------------------------------

console.log('\n== 特殊构造：发现/随机发动机法师 ==');
const magePool = poolFor('mage').map((id) => V5_CARDS[id]).filter((c) => c && !c.token && c.rarity !== 'unused');
const randPool = magePool.filter((c) => {
  const text = c.text || '';
  const eff = [...(c.effects || []), ...(c.combo || [])];
  return /发现|随机/.test(text) || eff.some((e) => e.op === 'discover' || /^random/i.test(e.op) || e.op === 'castRandomSpell');
});
if (randPool.length < 4) {
  fail(`法师可用发现/随机牌仅 ${randPool.length} 张（≥4 要求未满足）`);
} else {
  const picked = randPool.slice(0, 6);
  const randDeck = [];
  for (const c of picked) { randDeck.push(c.id, c.id); }
  const filler = magePool.filter((c) => c.cost <= 3 && !picked.includes(c));
  while (randDeck.length < 30 && filler.length) randDeck.push(filler.shift().id);
  const res = assertStructure('mage', randDeck, 'mage-random');
  if (res) {
    const r = res.randomness;
    if (r.discoverCount < 1 || r.randomCount < 1) fail('随机发动机牌组未统计到发现/随机副本');
    if (r.variance !== '高') fail(`随机发动机牌组方差应为高，实际 ${r.variance}`);
    const hasRandomFlaw = res.fatalFlaws.some((f) => /随机|发现/.test(f.title));
    if (!hasRandomFlaw) fail('随机发动机牌组未在致命缺陷中出现随机性缺陷');
    // 手动复核：统计最终牌组每张牌的种类（含填充牌）
    let expectDisc = 0, expectRnd = 0;
    for (const id of randDeck) {
      const c = V5_CARDS[id];
      if (!c) continue;
      const text = c.text || '';
      const eff = [...(c.effects || []), ...(c.combo || [])];
      const disc = /发现/.test(text) || eff.some((e) => e.op === 'discover');
      const rnd = /随机/.test(text) || eff.some((e) => /^random/i.test(e.op) || e.op === 'castRandomSpell');
      if (disc) expectDisc++;
      if (rnd) expectRnd++;
    }
    if (r.discoverCount !== expectDisc) fail(`发现计数不符：期望 ${expectDisc}，实际 ${r.discoverCount}`);
    if (r.randomCount !== expectRnd) fail(`随机计数不符：期望 ${expectRnd}，实际 ${r.randomCount}`);
    ok(`随机发动机牌组：发现 ${r.discoverCount} / 随机 ${r.randomCount} / 方差 ${r.variance}`);
  }
}

console.log('\n== 特殊构造：极端高费牌组 ==');
const highPool = magePool.filter((c) => c.cost >= 7);
const lowPool = magePool.filter((c) => c.cost <= 2);
if (highPool.length >= 8 && lowPool.length >= 8) {
  const highDeck = [...highPool.slice(0, 8).map((c) => c.id)];
  const fillers = [...lowPool];
  while (highDeck.length < 30 && fillers.length) highDeck.push(fillers.shift().id);
  const res = assertStructure('mage', highDeck, 'mage-highcost');
  if (res) {
    const highShare = highDeck.filter((id) => (V5_CARDS[id]?.cost || 0) >= 7).length / highDeck.length;
    const hasCurveFlaw = res.fatalFlaws.some((f) => /高费|前期空窗|中期断档/.test(f.title));
    if (!hasCurveFlaw) fail('高费牌组未出现曲线类缺陷');
    ok(`高费牌组：7+ 费占比 ${Math.round(highShare * 100)}%，缺陷 ${res.fatalFlaws.map((f) => f.title).join('、')}`);
  }
} else {
  fail(`高费/低费填充不足：high=${highPool.length}, low=${lowPool.length}`);
}

console.log('\n== 特殊构造：纯直伤法术牌组 ==');
const burnPool = magePool.filter((c) => {
  if (c.type !== 'spell') return false;
  return (c.effects || []).some((e) => e.op === 'damage' && e.v >= 2 && ['enemyHero', 'enemyCharacter', 'anyCharacter', 'randomEnemyCharacter', 'allEnemyMinions', 'allEnemyCharacters', 'allEnemies'].includes(e.t));
});
if (burnPool.length >= 4) {
  const burnDeck = [];
  for (const c of burnPool.slice(0, 10)) { if (burnDeck.length < 30) burnDeck.push(c.id); }
  const res = assertStructure('mage', burnDeck, 'mage-burn');
  if (res) {
    const br = burnReach(burnDeck);
    const hasBurnWin = res.winConditions.some((w) => w.type === 'burn');
    if (!hasBurnWin) fail('纯直伤牌组未识别出 burn 制胜点');
    if (!(br.damage >= 5)) fail(`斩杀线偏低：${br.damage}`);
    ok(`纯直伤牌组：斩杀线 ${br.damage} 点，直伤牌 ${br.cards.length} 张`);
  }
} else {
  fail(`法师直伤法术仅 ${burnPool.length} 张（≥4 要求未满足）`);
}

// ---------------------------------------------------------------------------
// 3. 空卡组健壮性
// ---------------------------------------------------------------------------

console.log('\n== 空卡组健壮性 ==');
{
  const res = deepAnalyzeDeck('mage', []);
  if (!res.winConditions.length || !res.fatalFlaws.length) fail('空卡组未返回兜底制胜点/缺陷');
  if (res.randomness.total !== 0) fail('空卡组 randomness.total 应为 0');
  ok('空卡组返回安全结构，未抛错');
}

// ---------------------------------------------------------------------------
// 4. DECK_DB 每职业抽样全量跑一遍
// ---------------------------------------------------------------------------

console.log('\n== DECK_DB 每职业抽样 ==');
const byHero = new Map();
for (const d of DECK_DB) {
  if (!byHero.has(d.heroId)) byHero.set(d.heroId, []);
  byHero.get(d.heroId).push(d);
}
let sampled = 0;
let totalMs = 0;
const t0 = Date.now();
for (const [heroId, decks] of byHero) {
  const d = decks[0];
  const res = assertStructure(heroId, d.cards, `db:${d.id}`);
  sampled++;
  if (res) {
    const sim = res.similarMetaDecks;
    if (!Array.isArray(sim) || sim.length > 3) fail(`相似牌组数量异常：${sim.length}`);
  }
}
totalMs = Date.now() - t0;

// ---------------------------------------------------------------------------
// 5. 辅助函数直接校验
// ---------------------------------------------------------------------------

console.log('\n== 辅助函数直接校验 ==');
{
  const sample = STARTER_DECKS.onmyo || [];
  const rnd = analyzeRandomness(sample);
  if (typeof rnd.score !== 'number') fail('analyzeRandomness.score 非数字');
  const br = burnReach(sample);
  if (typeof br.damage !== 'number') fail('burnReach.damage 非数字');
  const wc = detectWinConditions('onmyo', sample, {});
  const fl = detectFatalFlaws('onmyo', sample, {});
  const mg = buildMulliganGuide('onmyo', sample, {});
  if (!wc.length || !fl.length) fail('detect 函数返回空');
  if (!mg.vsAggro.keep || !mg.vsControl.keep) fail('mulligan 分组缺失');
  ok('辅助函数 analyzeRandomness / burnReach / detect* / buildMulliganGuide 均可独立调用');
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------

console.log(`\n== 汇总 ==`);
console.log(`DECK_DB 职业数：${byHero.size}；抽样牌组：${sampled}；耗时：${totalMs} ms（平均 ${(totalMs / Math.max(1, sampled)).toFixed(2)} ms/套）`);
console.log(`DECK_DB 套数：${DECK_DB.length}（模块不硬编码套数）`);

if (failures > 0) {
  console.error(`\n✗ 自检失败：${failures} 项问题`);
  process.exit(1);
}
console.log('\n✓ 全部自检通过');
