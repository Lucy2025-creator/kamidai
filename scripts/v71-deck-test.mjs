// KAMIDAI v7.1 · 卡组后验 / 整局识别 / 自定义卡组分析 自检回归
// 覆盖：后验归一化、隐藏信息不读对手手牌、30 张识别计数/去重、OOD 候选过滤、
// API 兼容、库完整性、推断耗时上限、自定义卡组画像。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle } from '../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  bayesBelief, beliefEntropy, handDistribution, nextTurnThreats, determinizeFromBelief,
  classPoolFallback, countOf, cardMeta, extractObserved, prepareIndex, uniformMix,
  cardFaceDamage, cardIsAoe, identifyFullDeck, setBeliefModel, getBeliefModel,
} from '../src/v5/belief.js';
import { inferOpponentDeck, beliefFor } from '../src/v5/deck-intel.js';
import { analyzeDeckProfile, recommendReplacements, normalizeCards } from '../src/v5/deck-eval.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const failures = [];

function ok(cond, msg) {
  if (cond) { pass++; console.log('  ok  ' + msg); }
  else { fail++; failures.push(msg); console.log('  FAIL ' + msg); }
}
function near(a, b, eps = 0.02) { return Math.abs(a - b) <= eps; }

// 1) API 兼容：旧导出仍存在且为函数
const requiredExports = {
  bayesBelief, beliefEntropy, handDistribution, nextTurnThreats, determinizeFromBelief,
  classPoolFallback, countOf, cardMeta, extractObserved, prepareIndex, uniformMix,
  cardFaceDamage, cardIsAoe, identifyFullDeck, setBeliefModel, getBeliefModel,
  inferOpponentDeck, beliefFor, analyzeDeckProfile, recommendReplacements, normalizeCards,
};
for (const [name, fn] of Object.entries(requiredExports)) {
  ok(typeof fn === 'function', `API 导出存在：${name}`);
}

// 2) 后验概率归一（候选概率 + unknownMass ≈ 1）
prepareIndex();
const hero = DECK_DB.find((d) => HS_HERO_IDS.includes(d.heroId) && d.cards.length >= 20).heroId;
const sampleDeck = DECK_DB.find((d) => d.heroId === hero);
const observed = sampleDeck.cards.slice(0, 4);
const belief = bayesBelief(hero, observed, { topK: 8 });
const allMass = (belief.allDecks || []).reduce((a, c) => a + c.probability, 0);
ok(near(allMass, 1, 0.02), `完整后验概率归一（allDecks 合计 ${allMass.toFixed(3)} ≈ 1）；unknownMass 为独立 OOD 启发质量 ${(belief.unknownMass || 0).toFixed(3)}`);
ok(Number.isFinite(beliefEntropy(belief.decks || [])) && beliefEntropy(belief.decks || []) >= 0, '后验熵为有限非负数字');

// 3) 隐藏信息：交换对手手牌内容不改变后验与公开观测
const st = createBattle({ heroId: hero, enemyHeroId: hero, playerDeck: sampleDeck.cards, enemyDeck: sampleDeck.cards, seed: 424242 });
const foe = st.players.enemy;
const obsA = extractObserved(foe);
const handBackup = foe.hand.map((c) => ({ ...c }));
foe.hand = foe.hand.map((c, i) => {
  const pool = V5_CARD_LIST.filter((x) => x.cls === hero || x.cls === 'neutral');
  const alt = pool[(i + 7) % pool.length];
  return { uid: st.uid++, cardId: alt.id, name: alt.name, type: alt.type, cost: alt.cost ?? 0, kw: alt.kw || {} };
});
const obsB = extractObserved(foe);
const beliefA = bayesBelief(hero, obsA, { topK: 8 });
const beliefB = bayesBelief(hero, obsB, { topK: 8 });
ok(JSON.stringify(obsA) === JSON.stringify(obsB), '公开观测不包含对手手牌内容');
ok((beliefA.decks || [])[0]?.deckId === (beliefB.decks || [])[0]?.deckId, '手牌内容变化不影响后验 top 候选');
foe.hand = handBackup;

// 4) 整局 30 张识别：去重、状态合法、计数一致
const full = identifyFullDeck(belief, { topN: 30 });
const ids = full.cards.map((c) => c.cardId);
ok(new Set(ids).size === ids.length, '整局识别牌表无重复 cardId');
ok(full.cards.every((c) => ['confirmed', 'likely', 'unknown'].includes(c.status)), '识别状态取值合法');
const observedSet = new Set(observed);
ok(full.cards.filter((c) => c.status === 'confirmed').every((c) => observedSet.has(c.cardId)), 'confirmed 牌均来自已公开出牌');
const expSum = full.cards.reduce((a, c) => a + c.expectedCopies, 0);
ok(expSum >= 0 && Number.isFinite(expSum), `期望副本数为有限非负（合计 ${expSum.toFixed(2)}）`);
ok(full.summary.confirmedCount + full.summary.likelyCount + full.summary.unknownCount === full.summary.distinctCards, 'summary 计数与牌表一致');

// 5) OOD 候选过滤：只允许指定牌组时，候选不含被排除牌组
const otherDeck = DECK_DB.find((d) => d.heroId === hero && d.id !== sampleDeck.id);
if (otherDeck) {
  const allowed = new Set([sampleDeck.id]);
  const filtered = bayesBelief(hero, observed, { allowedDeckIds: allowed });
  const ids2 = (filtered.decks || []).map((d) => d.deckId);
  ok(ids2.every((x) => allowed.has(x)), 'allowedDeckIds 过滤生效（候选不含被排除牌组）');
  ok(!ids2.includes(otherDeck.id), '被排除牌组不在 OOD 候选中');
}

// 6) 库完整性：外部牌组存在、覆盖 11 职业、卡牌合法、限副合规
const external = DECK_DB.filter((d) => d.source === 'external');
ok(external.length >= 50, `外部牌组入库数量 ≥50（实际 ${external.length}）`);
const heroCovered = new Set(DECK_DB.map((d) => d.heroId));
ok(heroCovered.size === 11 && HS_HERO_IDS.every((h) => heroCovered.has(h)), `覆盖原版 11 职业（实际 ${heroCovered.size}）`);
let illegal = 0;
for (const d of DECK_DB) {
  const cnt = countOf(d.cards);
  for (const [id, n] of cnt) {
    const c = V5_CARDS[id];
    if (!c || c.token) illegal++;
    else if (n > (c.rarity === 'legendary' ? 1 : 2)) illegal++;
  }
}
ok(illegal === 0, `库内无未知牌/token/超限副本（违规 ${illegal}）`);

// 7) 推断耗时上限（p95 < 5ms，留足余量）
const timings = [];
for (let i = 0; i < 30; i++) {
  const obsI = sampleDeck.cards.slice(0, (i % 12) + 1);
  const t = process.hrtime.bigint();
  bayesBelief(hero, obsI, { topK: 8 });
  timings.push(Number(process.hrtime.bigint() - t) / 1e6);
}
timings.sort((a, b) => a - b);
const p95 = timings[Math.floor(timings.length * 0.95)];
ok(p95 < 5, `推断 p95 耗时 < 5ms（实际 ${p95.toFixed(4)}ms）`);

// 8) 自定义卡组画像：字段齐全；推荐替换接口兼容
const profile = analyzeDeckProfile(hero, sampleDeck.cards);
ok(profile && profile.validCount === sampleDeck.cards.length, `画像有效牌数匹配（${profile.validCount}）`);
ok(['curve', 'types', 'roles', 'archetypeMix', 'synergies', 'gaps', 'warnings'].every((k) => k in profile), '画像包含曲线/类型/角色/协同/缺口/警告字段');
const rec = recommendReplacements(hero, sampleDeck.cards, [], profile.roles);
ok(Array.isArray(rec) && rec.every((r) => r && (r.id || r.cardId)), '推荐替换返回合法候选列表');

// 9) 整局识别接入 inferOpponentDeck（旧字段保留 + 新字段存在）
const intel = inferOpponentDeck(st, 'player');
for (const field of ['heroId', 'observed', 'candidates', 'top', 'archetype', 'archetypeMix', 'unknownMass', 'summary', 'nextTurnThreats', 'entropy']) {
  ok(field in intel, `inferOpponentDeck 旧字段保留：${field}`);
}
ok(intel.fullDeckIdentification && Array.isArray(intel.fullDeckIdentification.cards), 'inferOpponentDeck 含 fullDeckIdentification 字段');

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
if (fail) { console.log('失败项：'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
console.log('✓ v71-deck-test 全部自检通过');
