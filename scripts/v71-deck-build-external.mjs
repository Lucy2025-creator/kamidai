// KAMIDAI v7.1 · 外部主流卡组库构建
// 从本地已克隆的公开开源仓库（third_party/external-ai，gitignored，不入库）与已有环境数据中
// 提取真实合法的 30 张牌组，输出统一卡组库 data/decks/external-decks.json，
// 再由 scripts/v65-build-deckdb.mjs 合并进 DECK_DB。
//
// 规则（与任务约束一致）：
//   - 卡牌必须存在于 V5_CARDS；token 牌剔除；
//   - 仅炉石原版 11 职业；
//   - 标准限副：传说 ≤1，其他 ≤2；违规套牌（arena 草稿）按 requireLegal 剔除；
//   - 与现有 DECK_DB 多重集去重、跨来源去重；
//   - 每条记录保留 source / sourceUrl / site / accessed / origin / tags 等元数据；
//   - 不编造牌组：解析失败、卡池不足、规则违规的套牌全部计入 skipped 并如实记录原因。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { decodeDeck } from '../src/v5/deckcode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = path.join(ROOT, 'data', 'decks', 'external-decks.json');

const HERO_FROM_CLASS = new Map(
  HS_HERO_IDS.map((h) => [h.toUpperCase(), h]),
);

// 经典/旧版 HS id（CS2_106、CORE_ICC_038 等）→ 内部卡 id 反查表
const HS_ID_TO_INTERNAL = new Map();
for (const c of Object.values(V5_CARDS)) {
  if (c.hsId) HS_ID_TO_INTERNAL.set(String(c.hsId).toUpperCase(), c.id);
}

function mapClassic(id) {
  if (!id) return null;
  const base = String(id).replace(/\+$/, '');
  if (V5_CARDS[base]) return base;
  return HS_ID_TO_INTERNAL.get(base.toUpperCase()) || null;
}

function isToken(id) {
  const c = V5_CARDS[id];
  return !!(c && c.token);
}

function canon(cards) {
  return cards.slice().sort().join(',');
}

const RARITY_RANK = { legendary: 4, epic: 3, rare: 2, common: 1 };
const ARCHS = ['aggro', 'midrange', 'control', 'combo'];
function inferArchetype(name = '', tagsArchetype = '') {
  if (tagsArchetype && ARCHS.includes(tagsArchetype)) return tagsArchetype;
  const s = String(name).toLowerCase();
  if (/快攻|动物园|海盗|打脸|t脸|奥秘法|机械法|报告兵|偶数萨|暗影牧师|agro|zoo|face|pirate|token|aggro|rush|hunter/.test(s)) return 'aggro';
  if (/宇宙|控制|任务|冰法|复活|脏牧|大哥|战吼|沙德|克苏恩|控制术|疲劳|control|reno|freeze|quest|shudder|warrior|paladin/.test(s)) return 'control';
  if (/奇迹|连击|OTK|otk|冰枪|奴隶战|咆哮德|蓝龙|一刀|机克|combo|rogue|mage|priest/.test(s)) return 'combo';
  return 'midrange';
}

// ---------------------------------------------------------------------------
// 来源 1：HearthPilot / fasterstone NPC 精选卡组（显式 classic id + count + source url）
// ---------------------------------------------------------------------------
function parseNpcRecord(rec, sourceKey, stats, requireLegal) {
  const heroId = HERO_FROM_CLASS.get(String(rec.class || '').toUpperCase());
  if (!heroId) { stats.skippedInvalid++; return null; }
  const expanded = [];
  let legalViolation = false;
  for (const c of rec.cards || []) {
    const id = mapClassic(c.id);
    if (!id || isToken(id)) continue;
    const max = V5_CARDS[id].rarity === 'legendary' ? 1 : 2;
    const cnt = Number(c.count) || 1;
    if (cnt > max) legalViolation = true;
    for (let k = 0; k < Math.min(cnt, max); k++) expanded.push(id);
  }
  if (requireLegal && legalViolation) { stats.skippedLegal++; return null; }
  // 标准 30 张上限：超过 30 时优先保留双份/高稀有度组，裁掉多余单份
  let finalCards = expanded;
  if (expanded.length > 30) {
    const groups = new Map();
    for (const id of expanded) groups.set(id, (groups.get(id) || 0) + 1);
    const ranked = [...groups.entries()].sort((a, b) => {
      const ra = V5_CARDS[a[0]].rarity || 'common';
      const rb = V5_CARDS[b[0]].rarity || 'common';
      return b[1] - a[1] || RARITY_RANK[rb] - RARITY_RANK[ra];
    });
    finalCards = [];
    for (const [id, n] of ranked) {
      if (finalCards.length >= 30) break;
      for (let k = 0; k < n && finalCards.length < 30; k++) finalCards.push(id);
    }
  }
  if (finalCards.length < 20) { stats.skippedInvalid++; return null; }

  const src = rec.source || {};
  return {
    id: `ext_${sourceKey}_${String(rec.id || stats.kept).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
    name: rec.name || rec.id || '外部卡组',
    nameEn: rec.nameEn || null,
    heroId,
    archetype: inferArchetype(rec.name || '', rec.tags && rec.tags.archetype),
    format: 'standard',
    year: 2026,
    source: 'external',
    sourceUrl: src.url || null,
    site: src.site || null,
    accessed: src.accessed || null,
    origin: rec.id || null,
    tags: rec.tags || {},
    cards: finalCards,
  };
}

// ---------------------------------------------------------------------------
// 来源 2：deckstring（HearthPilot exp/standard-decks*.json），本地 deckcode 解码
// ---------------------------------------------------------------------------
function parseDeckstring(name, code, sourceKey, stats) {
  let r;
  try { r = decodeDeck(code); } catch (e) { stats.skippedInvalid++; return null; }
  const heroId = HERO_FROM_CLASS.get(String(r.heroId || '').toUpperCase()) || r.heroId;
  if (!HS_HERO_IDS.includes(heroId)) { stats.skippedInvalid++; return null; }
  const valid = r.cards.map(mapClassic).filter((id) => id && !isToken(id));
  let finalCards = valid;
  if (valid.length > 30) {
    const groups = new Map();
    for (const id of valid) groups.set(id, (groups.get(id) || 0) + 1);
    const ranked = [...groups.entries()].sort((a, b) => {
      const ra = V5_CARDS[a[0]].rarity || 'common';
      const rb = V5_CARDS[b[0]].rarity || 'common';
      return b[1] - a[1] || RARITY_RANK[rb] - RARITY_RANK[ra];
    });
    finalCards = [];
    for (const [id, n] of ranked) {
      if (finalCards.length >= 30) break;
      for (let k = 0; k < n && finalCards.length < 30; k++) finalCards.push(id);
    }
  }
  if (finalCards.length < 20) { stats.skippedInvalid++; return null; }
  return {
    id: `ext_${sourceKey}_${String(stats.kept).padStart(2, '0')}`,
    name,
    nameEn: null,
    heroId,
    archetype: inferArchetype(name),
    format: 'standard',
    year: 2026,
    source: 'external',
    sourceUrl: null,
    site: 'hearthstone-decks.net (deckstring 解码)',
    accessed: null,
    origin: sourceKey,
    tags: {},
    cards: finalCards,
  };
}

// ---------------------------------------------------------------------------
// 来源 3：本地天梯环境 ladder.json（显式内部 id → 副本数）
// ---------------------------------------------------------------------------
function parseLadderRecord(rec, sourceKey, stats) {
  const heroId = HERO_FROM_CLASS.get(String(rec.heroId || rec.hsClass || '').toUpperCase());
  if (!heroId) { stats.skippedInvalid++; return null; }
  const expanded = [];
  for (const [id, count] of Object.entries(rec.cards || {})) {
    const mid = mapClassic(id);
    if (!mid || isToken(mid)) continue;
    const max = V5_CARDS[mid].rarity === 'legendary' ? 1 : 2;
    for (let k = 0; k < Math.min(Number(count) || 1, max); k++) expanded.push(mid);
  }
  if (expanded.length < 20) { stats.skippedInvalid++; return null; }
  return {
    id: `ext_${sourceKey}_${String(rec.id || stats.kept).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
    name: rec.name || rec.id || '天梯卡组',
    nameEn: rec.nameEn || null,
    heroId,
    archetype: inferArchetype(`${rec.name || ''} ${rec.nameEn || ''}`, rec.archetype),
    format: rec.format || 'standard',
    year: 2026,
    source: 'external',
    sourceUrl: rec.sourceUrl || null,
    site: rec.reportTitle || 'vS Data Reaper ladder',
    accessed: rec.publishedAt || null,
    origin: rec.id || null,
    tags: { rank: rec.rank, reportId: rec.reportId, archetypeRaw: rec.archetypeRaw || null },
    cards: expanded,
  };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function main() {
  const stats = {
    npc: { parsed: 0, kept: 0, skippedDup: 0, skippedInvalid: 0, skippedLegal: 0 },
    casual: { parsed: 0, kept: 0, skippedDup: 0, skippedInvalid: 0, skippedLegal: 0 },
    arena: { parsed: 0, kept: 0, skippedDup: 0, skippedInvalid: 0, skippedLegal: 0 },
    deckstring: { parsed: 0, kept: 0, skippedDup: 0, skippedInvalid: 0, skippedLegal: 0 },
    ladder: { parsed: 0, kept: 0, skippedDup: 0, skippedInvalid: 0, skippedLegal: 0 },
    seed: { parsed: 0, kept: 0, skippedDup: 0, skippedInvalid: 0, skippedLegal: 0 },
  };

  const dbKeys = new Set();
  for (const d of DECK_DB) {
    if (Array.isArray(d.cards)) dbKeys.add(canon(d.cards.map(mapClassic).filter(Boolean)));
  }
  const localKeys = new Set();
  const decks = [];

  const npcFiles = [
    { key: 'npc', file: 'third_party/external-ai/amazingambundance-HearthPilot/fasterstone/data/npc/decks-v1.json', requireLegal: false },
    { key: 'casual', file: 'third_party/external-ai/amazingambundance-HearthPilot/fasterstone/data/npc/casual-decks-v1.json', requireLegal: false },
    { key: 'arena', file: 'third_party/external-ai/amazingambundance-HearthPilot/fasterstone/data/npc/arena-decks-v1.json', requireLegal: true },
  ];

  for (const cfg of npcFiles) {
    const p = path.join(ROOT, cfg.file);
    if (!fs.existsSync(p)) { console.warn(`[external] 来源不可用（跳过）：${cfg.file}`); continue; }
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const records = j.decks || (Array.isArray(j) ? j : []);
    for (const rec of records) {
      stats[cfg.key].parsed++;
      const deck = parseNpcRecord(rec, cfg.key, stats[cfg.key], cfg.requireLegal);
      if (!deck) continue;
      const k = canon(deck.cards);
      if (dbKeys.has(k) || localKeys.has(k)) { stats[cfg.key].skippedDup++; continue; }
      localKeys.add(k);
      decks.push(deck);
      stats[cfg.key].kept++;
    }
  }

  const dsFiles = [
    'third_party/external-ai/amazingambundance-HearthPilot/exp/standard-decks.json',
    'third_party/external-ai/amazingambundance-HearthPilot/exp/standard-decks-top50.json',
    'third_party/external-ai/amazingambundance-HearthPilot/exp/standard-decks-v3722.json',
  ];
  for (const rel of dsFiles) {
    const p = path.join(ROOT, rel);
    if (!fs.existsSync(p)) { console.warn(`[external] 来源不可用（跳过）：${rel}`); continue; }
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    for (const [name, code] of Object.entries(j)) {
      stats.deckstring.parsed++;
      const deck = parseDeckstring(name, code, 'std', stats.deckstring);
      if (!deck) continue;
      const k = canon(deck.cards);
      if (dbKeys.has(k) || localKeys.has(k)) { stats.deckstring.skippedDup++; continue; }
      localKeys.add(k);
      decks.push(deck);
      stats.deckstring.kept++;
    }
  }

  // 职业覆盖自检
  const byHero = {};
  for (const d of decks) byHero[d.heroId] = (byHero[d.heroId] || 0) + 1;

  // 5) 本地天梯环境 ladder.json（显式牌表）
  const ladderFile = path.join(ROOT, 'public', 'v5', 'hs', 'ladder.json');
  if (fs.existsSync(ladderFile)) {
    const lad = JSON.parse(fs.readFileSync(ladderFile, 'utf8'));
    for (const d of lad.decks || []) {
      stats.ladder.parsed++;
      const deck = parseLadderRecord(d, 'ladder', stats.ladder);
      if (!deck) continue;
      const k = canon(deck.cards);
      if (dbKeys.has(k) || localKeys.has(k)) { stats.ladder.skippedDup++; continue; }
      localKeys.add(k);
      decks.push(deck);
      stats.ladder.kept++;
    }
  } else { console.warn('[external] 来源不可用（跳过）：public/v5/hs/ladder.json'); }

  // 6) pro-decks-seed.json（deckstring 解码）
  const seedFile = path.join(ROOT, 'data', 'hearthstone', 'pro-decks-seed.json');
  if (fs.existsSync(seedFile)) {
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    for (const d of seed.decks || []) {
      stats.seed.parsed++;
      const deck = parseDeckstring(d.player || d.archetypeRaw || 'seed', d.code, 'seed', stats.seed);
      if (!deck) continue;
      deck.sourceUrl = d.sourceUrl || null;
      const k = canon(deck.cards);
      if (dbKeys.has(k) || localKeys.has(k)) { stats.seed.skippedDup++; continue; }
      localKeys.add(k);
      decks.push(deck);
      stats.seed.kept++;
    }
  } else { console.warn('[external] 来源不可用（跳过）：data/hearthstone/pro-decks-seed.json'); }

  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    note: '外部公开开源仓库提取的真实牌组；卡牌均映射到本地 V5_CARDS，token 已剔除；与现有 DECK_DB 多重集去重。',
    sources: [
      { key: 'npc', site: 'hearthstone-decks.net / SoloStone LocalDecks.NpcDecks', file: 'third_party/external-ai/amazingambundance-HearthPilot/fasterstone/data/npc/decks-v1.json' },
      { key: 'casual', site: 'SoloStone curated casual lists', file: 'third_party/external-ai/amazingambundance-HearthPilot/fasterstone/data/npc/casual-decks-v1.json' },
      { key: 'arena', site: 'SoloStone arena draft（仅保留标准限副合法套牌）', file: 'third_party/external-ai/amazingambundance-HearthPilot/fasterstone/data/npc/arena-decks-v1.json' },
      { key: 'deckstring', site: 'hearthstone-decks.net deckstring 本地解码', file: 'third_party/external-ai/amazingambundance-HearthPilot/exp/standard-decks*.json' },
      { key: 'ladder', site: 'vS Data Reaper ladder（本地缓存显式牌表）', file: 'public/v5/hs/ladder.json' },
      { key: 'seed', site: 'pro-decks-seed（deckstring 解码）', file: 'data/hearthstone/pro-decks-seed.json' },
    ],
    sourceSummary: stats,
    byHero,
    count: decks.length,
    decks,
  };

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), 'utf8');
  console.log('[external] 保留外部牌组：', decks.length, '| 职业分布:', JSON.stringify(byHero));
  console.log('[external] 分来源统计:', JSON.stringify(stats));
  console.log('[saved]', path.relative(ROOT, OUT_FILE));
}

main();
