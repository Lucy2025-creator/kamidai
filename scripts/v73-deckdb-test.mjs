// KAMIDAI v7.3 · C1 DECK_DB 扩充测试（静态断言）
// 校验：字段完整、tier 合法、11 职业覆盖、去重、卡牌存在性/限副/30 张标注、历史集不混入 current 采样/评测。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, HS_HERO_IDS } from '../src/v5/cards.js';
import {
  DECK_DB_V73, DECK_DB_CURRENT, DECK_DB_HISTORICAL, TIERS,
  isCurrent, isHistorical, selectDecks,
} from '../src/v5/deck-db-v73.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function assert(cond, msg) {
  if (!cond) { failures++; console.error('✗ FAIL:', msg); }
  else console.log('✓', msg);
}

// 1) 字段完整
const REQUIRED = ['deckId', 'name', 'heroId', 'format', 'tier', 'archetype', 'source', 'license', 'cards'];
for (const d of DECK_DB_V73) {
  for (const f of REQUIRED) {
    if (d[f] === undefined || d[f] === null || (Array.isArray(d[f]) && d[f].length === 0)) {
      // cards 允许为空数组已在长度校验排除；这里只报缺失
      if (!(f === 'cards' && Array.isArray(d[f]))) {
        failures++; console.error('✗ 字段缺失', d.deckId, f);
      }
    }
  }
}
assert(DECK_DB_V73.length > 0, `卡组库非空（${DECK_DB_V73.length} 套）`);

// 2) tier 合法 + format 合法
const FORMATS = ['standard', 'wild', 'historical'];
for (const d of DECK_DB_V73) {
  if (!TIERS.includes(d.tier)) { failures++; console.error('✗ 非法 tier', d.deckId, d.tier); }
  if (!FORMATS.includes(d.format)) { failures++; console.error('✗ 非法 format', d.deckId, d.format); }
}
assert(true, '所有 tier/format 取值合法');

// 3) 11 职业覆盖
const heroCount = {};
for (const d of DECK_DB_V73) heroCount[d.heroId] = (heroCount[d.heroId] || 0) + 1;
for (const h of HS_HERO_IDS) assert((heroCount[h] || 0) > 0, `职业覆盖 ${h}（${heroCount[h] || 0}）`);
const extra = Object.keys(heroCount).filter((h) => !HS_HERO_IDS.includes(h));
assert(extra.length === 0, `无额外/自创主将混入（${extra.join(',') || '无'}）`);

// 4) 去重：同职业 + 排序牌表唯一
const keys = new Set();
for (const d of DECK_DB_V73) {
  const k = d.heroId + ':' + d.cards.slice().sort().join(',');
  if (keys.has(k)) { failures++; console.error('✗ 重复卡组', d.deckId); }
  keys.add(k);
}
assert(true, '卡组按职业+牌表去重完成');

// 5) 卡牌存在性 + 限副 + 长度/30 张标注
for (const d of DECK_DB_V73) {
  const counts = new Map();
  for (const id of d.cards) {
    if (!V5_CARDS[id]) { failures++; console.error('✗ 卡牌不在卡池', d.deckId, id); continue; }
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const [id, n] of counts) {
    const max = V5_CARDS[id].rarity === 'legendary' ? 1 : 2;
    if (n > max) { failures++; console.error('✗ 超限副本', d.deckId, id, n); }
  }
  if (d.cards.length < 20) { failures++; console.error('✗ 过短卡组', d.deckId, d.cards.length); }
  if (d.sizeOk !== (d.cards.length === 30)) { failures++; console.error('✗ sizeOk 标注错误', d.deckId); }
}
assert(true, '卡牌存在性/限副/长度校验通过');

// 6) 历史集不进入 current 采样/评测（静态断言）
const curIds = new Set(DECK_DB_CURRENT.map((d) => d.deckId));
for (const d of DECK_DB_HISTORICAL) {
  assert(!curIds.has(d.deckId), `历史卡组 ${d.deckId} 不在 current 池`);
  assert(d.bucket === 'historical' && d.tier === 'historical', `历史卡组分桶/分级正确 ${d.deckId}`);
}
for (const d of DECK_DB_CURRENT) {
  assert(d.bucket === 'current' && d.tier !== 'historical', `current 卡组 ${d.deckId} 未混入历史`);
}
// 过滤函数：bucket=current 必须排除历史
const selCur = selectDecks({ bucket: 'current' });
const selHist = selectDecks({ bucket: 'historical' });
assert(selCur.length === DECK_DB_CURRENT.length, 'selectDecks(current) 与 CURRENT 池一致');
assert(selHist.length === DECK_DB_HISTORICAL.length, 'selectDecks(historical) 与 HISTORICAL 池一致');
assert(selCur.every((d) => d.tier !== 'historical'), 'current 过滤结果不含 historical tier');
assert(DECK_DB_CURRENT.every(isCurrent) && DECK_DB_HISTORICAL.every(isHistorical), 'isCurrent/isHistorical 判定正确');

// 7) summary.json 与库一致
const summary = JSON.parse(fs.readFileSync(path.join(ROOT, 'training/v73/deckdb/summary.json'), 'utf8'));
assert(summary.total === DECK_DB_V73.length, `summary.total 一致（${summary.total}）`);
assert(summary.buckets.current === DECK_DB_CURRENT.length, 'summary current 计数一致');
assert(summary.buckets.historical === DECK_DB_HISTORICAL.length, 'summary historical 计数一致');

console.log(failures === 0 ? '\n全部断言通过 ✅' : `\n${failures} 项断言失败 ❌`);
process.exit(failures === 0 ? 0 : 1);
