// KAMIDAI v6.5 · 历史卡组库独立校验（可选测试）
// 读取 public/v5/hs/historical-decks.json，逐条复核构建规则并打印统计；失败时退出码 1。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, HS_HERO_IDS } from '../src/v5/cards.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JSON_PATH = path.join(ROOT, 'public/v5/hs/historical-decks.json');
const ARCHETYPES = ['aggro', 'midrange', 'control', 'combo'];

const data = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
const decks = data.decks || [];
const errors = [];
const byHero = {}, byArch = {}, byEra = {};
const seen = new Set();

function belongs(c, hero) {
  return c.cls === 'neutral' || c.cls === hero || (Array.isArray(c.classes) && c.classes.includes(hero));
}

for (const d of decks) {
  const tag = `${d.id || d.name}`;
  if (!HS_HERO_IDS.includes(d.heroId)) errors.push(`${tag}: 非法职业 ${d.heroId}`);
  if (!ARCHETYPES.includes(d.archetype)) errors.push(`${tag}: 非法流派 ${d.archetype}`);
  if (!d.year || !d.era) errors.push(`${tag}: 缺少 year/era`);

  const cards = d.cards || [];
  if (cards.length < 26 || cards.length > 30) errors.push(`${tag}: 张数越界 ${cards.length}`);

  const counts = new Map();
  for (const id of cards) {
    const c = V5_CARDS[id];
    if (!c) { errors.push(`${tag}: ID 不存在 ${id}`); continue; }
    if (c.token) errors.push(`${tag}: token 卡 ${id}`);
    if (c.type === 'hero') errors.push(`${tag}: 英雄卡 ${id}`);
    if (!belongs(c, d.heroId)) errors.push(`${tag}: 职业不匹配 ${id} (${c.cls})`);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const [id, n] of counts) {
    const c = V5_CARDS[id];
    if (!c) continue;
    if (c.rarity === 'legendary' && n > 1) errors.push(`${tag}: 传说重复 ${id} x${n}`);
    if (c.rarity !== 'legendary' && n > 2) errors.push(`${tag}: 普通重复 ${id} x${n}`);
  }

  const dedupKey = d.heroId + ':' + cards.slice().sort().join(',');
  if (seen.has(dedupKey)) errors.push(`${tag}: 与其它卡组重复`);
  seen.add(dedupKey);

  byHero[d.heroId] = (byHero[d.heroId] || 0) + 1;
  byArch[d.archetype] = (byArch[d.archetype] || 0) + 1;
  byEra[d.era] = (byEra[d.era] || 0) + 1;
}

if (decks.length < 120) errors.push(`总数不足 120: ${decks.length}`);
for (const h of HS_HERO_IDS) if ((byHero[h] || 0) < 8) errors.push(`职业 ${h} 不足 8 套: ${byHero[h] || 0}`);
for (const a of ARCHETYPES) if (!byArch[a]) errors.push(`流派缺失: ${a}`);

console.log('=== 历史卡组库校验 ===');
console.log('文件:', JSON_PATH);
console.log('总套数:', decks.length);
console.log('按职业:', JSON.stringify(byHero));
console.log('按流派:', JSON.stringify(byArch));
console.log('按年代:', JSON.stringify(byEra));

if (errors.length) {
  console.error('\n校验失败:');
  for (const e of errors) console.error(' -', e);
  process.exit(1);
}
console.log('\n全部规则通过 ✔');
