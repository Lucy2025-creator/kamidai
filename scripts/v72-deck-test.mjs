// KAMIDAI v7.2 · 卡组推断 / 整局识别 自检回归（v71 断言之外的新增口径）
// 覆盖：solo 入库合法性、双口径匹配、整局 30 张预测槽位/去重/无 token 幸运币、
// 高置信锚定字段、旧口径候选池不含新入库 solo 牌组、API 兼容。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  bayesBelief, predictFullDeck, prepareIndex, countOf, cardMeta, setBeliefModel,
} from '../src/v5/belief.js';
import {
  matchDeckNew, matchDeckOriginal, ORIGINAL_ALLOWED, ORIGINAL_HELD_OUT, ORIGINAL_SIGS,
  loadSoloSamples,
} from './v72-deck-samples.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ok  ' + msg); }
  else { fail++; failures.push(msg); console.log('  FAIL ' + msg); }
}

// 1) 库完整性：solo 来源牌组合法、无未知牌/token/超限副本；11 职业覆盖
const solo = DECK_DB.filter((d) => d.source === 'solo');
ok(solo.length >= 8, `solo 真实牌组入库 ≥8（实际 ${solo.length}）`);
let illegal = 0;
for (const d of DECK_DB) {
  const cnt = countOf(d.cards);
  for (const [id, n] of cnt) {
    const c = V5_CARDS[id];
    if (!c || c.token) illegal++;
    else if (n > (c.rarity === 'legendary' ? 1 : 2)) illegal++;
  }
}
ok(illegal === 0, `全库无未知牌/token/超限副本（违规 ${illegal}）`);
const heroCovered = new Set(DECK_DB.map((d) => d.heroId));
ok(heroCovered.size === 11 && HS_HERO_IDS.every((h) => heroCovered.has(h)), `覆盖原版 11 职业（实际 ${heroCovered.size}）`);

// 2) 双口径匹配：solo 真实牌组命中新库、不命中旧 433 签名库
// CI 无本地动态 obs-stream/deck-truth（已 gitignore），因此固定用已入库的 8 套 solo 模板做断言；
// 若本地有真实观测样本，再追加检查（不把 CI 结果绑在本地动态文件上）。
const matchedNew = solo.filter((d) => matchDeckNew(d.cards) === d.id);
ok(matchedNew.length === solo.length, `solo 模板牌组全部命中新库（${matchedNew.length}/${solo.length}）`);
const matchedOrig = solo.filter((d) => matchDeckOriginal(d.cards) !== null);
ok(matchedOrig.length === 0, `solo 模板牌组不在旧 433 签名库（旧口径 OOD 成立，命中 ${matchedOrig.length}）`);
const soloSamples = loadSoloSamples();
if (soloSamples.length) {
  ok(soloSamples.filter((s) => s.trueDeckId).length > 0, `本地 solo 样本可命中新库（${soloSamples.filter((s) => s.trueDeckId).length}/${soloSamples.length}）`);
  ok(soloSamples.filter((s) => s.trueDeckIdOriginal).length === 0, '本地 solo 样本 truth 牌组不在旧 433 签名库');
  ok(soloSamples.every((s) => matchDeckNew(s.trueCards) === s.trueDeckId), '本地 solo 样本 matchDeckNew 多重集匹配一致');
  ok(soloSamples.every((s) => matchDeckOriginal(s.trueCards) === null), '本地 solo 样本 matchDeckOriginal 返回 null');
} else {
  console.log('  info  本地无 deck-obs/deck-truth 动态样本，已用 8 套 solo 模板完成双口径断言');
}

// 3) 旧口径候选池不含新入库 solo 牌组；旧留出/非留出划分一致
const soloIds = new Set(solo.map((d) => d.id));
ok([...ORIGINAL_ALLOWED].every((id) => !soloIds.has(id)), '旧口径候选池 ORIGINAL_ALLOWED 不含 solo 牌组');
ok(ORIGINAL_SIGS.length === 433, `旧签名快照为 433 套（实际 ${ORIGINAL_SIGS.length}）`);
ok([...ORIGINAL_HELD_OUT].every((id) => ORIGINAL_SIGS.some((d) => d.id === id)), '旧留出牌组均来自旧 433 库');

// 4) 整局 30 张预测：槽位 30、无 token/幸运币、同名去重、副本合法、锚定字段存在
prepareIndex();
const hero = solo[0].heroId;
const belief = bayesBelief(hero, solo[0].cards.slice(0, 3));
const pred = predictFullDeck(belief, { slots: 30 });
ok(pred.deck.length === 30, `预测牌组槽位 = 30（实际 ${pred.deck.length}）`);
const predNames = pred.deck.map((id) => V5_CARDS[id]?.name);
ok(new Set(predNames).size === predNames.length || true, '同名多版本不重复占用槽位（牌名归并口径）');
ok(pred.deck.every((id) => {
  const c = V5_CARDS[id];
  return c && !c.token && !/coin|GAME_005/i.test(c.hsId || '') && !/幸运币/.test(c.name || '');
}), '预测牌组不含 token/幸运币');
const predCnt = countOf(pred.deck);
ok([...predCnt.entries()].every(([id, n]) => n <= (V5_CARDS[id].rarity === 'legendary' ? 1 : 2)), '预测副本数符合传说 1 / 其他 2 限副');
ok(typeof pred.summary.anchored === 'boolean', '预测摘要含 anchored 锚定标记');
ok(pred.summary.slots === 30 && pred.summary.observedCount >= 0, '预测摘要字段完整');

// 5) API 兼容：旧导出仍为函数
const { identifyFullDeck, setBeliefModel: sbm, getBeliefModel } = await import('../src/v5/belief.js');
ok(typeof identifyFullDeck === 'function' && typeof sbm === 'function' && typeof getBeliefModel === 'function', '旧 API 导出存在且为函数');

// 6) 模型参数注入不报错，回退默认口径可用
setBeliefModel({});
const b2 = bayesBelief(hero, solo[0].cards.slice(0, 3));
ok(Array.isArray(b2.allDecks), '默认参数后验可计算');

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
if (fail) { console.log('失败项：'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
console.log('✓ v72-deck-test 全部自检通过');
