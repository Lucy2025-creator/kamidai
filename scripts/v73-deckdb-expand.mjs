// KAMIDAI v7.3 · C1 扩充 DECK_DB 并做当前/历史分桶
// 读取本地已有真实牌组源（env/pro/historical/starter/external/solo）+ 本地开源仓库内嵌卡组代码（离线），
// 标准化：11 职业、卡牌存在性校验、限副截断、按牌表去重、30 张/合法性统计。
// 分桶：current（标准/狂野等当前环境）与 historical（历史流派）；当前对局/强度评测只取 current 池。
// 产出：src/v5/deck-db-v73.js（兼容旧导出 API）、training/v73/deckdb/summary.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, HS_HERO_IDS, STARTER_DECKS } from '../src/v5/cards.js';
import { decodeDeck } from '../src/v5/deckcode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const norm = (id) => String(id || '').replace(/\+$/, '').trim();
const valid = (id) => !!V5_CARDS[norm(id)];

// ---- 许可登记（与 training/v73/opensource/data-inventory.json 对齐）----
const LICENSES = {
  env: { license: 'local-curated-ladder-report', note: '本地整理自公开天梯/环境报告；卡牌资产版权归 Blizzard，仅限非商业研究' },
  pro: { license: 'public-tournament-decklist', note: '公开赛事牌表；卡牌资产版权归 Blizzard' },
  historical: { license: 'community-archived-archetype', note: '社区归档历史流派原型；卡牌资产版权归 Blizzard' },
  starter: { license: 'default-built-in-deck', note: '游戏内置职业起始牌组' },
  external: { license: 'third-party-public-listing', note: '第三方公开卡组聚合页收录；卡牌资产版权归 Blizzard，商用需另行授权' },
  solo: { license: 'local-solostone-derived', note: '由本地 SoloStone truth 提取；非公开对局数据' },
  'opensource-local': { license: 'repo-no-license-offline', note: '本地开源仓库内嵌卡组代码；仓库无显式 LICENSE，仅离线研究使用，不并入发布产物' },
};

function inferArchetype(name = '', fallback = 'midrange') {
  const s = String(name).toLowerCase();
  if (/快攻|动物园|海盗|打脸|t脸|奥秘法|机械法|报告兵|偶数萨|暗影牧师|agro|zoo|face|pirate|token|aggro/.test(s)) return 'aggro';
  if (/宇宙|控制|任务|冰法|复活|脏牧|大哥|战吼|沙德|克苏恩|控制术|疲劳|control|reno|freeze|quest|shudder/.test(s)) return 'control';
  if (/奇迹|连击|OTK|otk|冰枪|奴隶战|咆哮德|蓝龙|一刀|机克|combo/.test(s)) return 'combo';
  return fallback || 'midrange';
}

// tier 映射（依据：来源 + 已有 rank/powerTier 字段；无依据默认 off-meta 并注明）
function tierFor(source, d) {
  if (source === 'historical') return 'historical';
  if (source === 'pro') return 'mainstream';
  if (source === 'starter') return 'niche';
  if (source === 'solo' || source === 'opensource-local') return 'off-meta';
  if (source === 'env') {
    const r = Number(d.rank) || 0;
    if (r >= 1 && r <= 2) return 'mainstream';
    if (r >= 3 && r <= 6) return 'off-meta';
    return 'niche';
  }
  if (source === 'external') {
    const t = Number(d.tags && d.tags.powerTier);
    if (t >= 1 && t <= 2) return 'mainstream';
    if (t === 3) return 'off-meta';
    return 'niche';
  }
  return 'off-meta';
}

const TIERS = ['mainstream', 'off-meta', 'niche', 'historical'];
const out = [];
const seen = new Set();
const excluded = {
  nonHero: 0, invalidHero: 0, tooShort: 0, duplicate: 0, decodeFail: 0,
};
const invalidCardIds = new Set();
const notes = [];

function pushDeck(raw) {
  const source = raw.source || 'env';
  if (!raw || !raw.heroId || !Array.isArray(raw.cards)) { excluded.nonHero++; return; }
  if (!HS_HERO_IDS.includes(raw.heroId)) { excluded.invalidHero++; return; }

  // 卡牌存在性校验 + 限副（传说 ≤1，其他 ≤2）；超限/不存在先记录
  const cards = [];
  const counts = new Map();
  const invalid = [];
  for (const c of raw.cards) {
    const id = norm(c);
    if (!valid(id)) { invalid.push(id); invalidCardIds.add(id); continue; }
    const card = V5_CARDS[id];
    const max = card.rarity === 'legendary' ? 1 : 2;
    const n = counts.get(id) || 0;
    if (n < max) { cards.push(id); counts.set(id, n + 1); }
  }
  if (cards.length < 20) { excluded.tooShort++; return; }

  const key = raw.heroId + ':' + cards.slice().sort().join(',');
  if (seen.has(key)) { excluded.duplicate++; return; }
  seen.add(key);

  const hist = source === 'historical';
  const format = hist ? 'historical' : (raw.format === 'wild' ? 'wild' : 'standard');
  const tier = tierFor(source, raw);
  const bucket = (hist || format === 'historical' || tier === 'historical') ? 'historical' : 'current';
  const lic = LICENSES[source] || LICENSES.external;

  const deck = {
    deckId: raw.id || `deck_${out.length}`,
    id: raw.id || `deck_${out.length}`, // 旧 API 别名
    name: raw.name || raw.id || '未命名卡组',
    nameEn: raw.nameEn || null,
    heroId: raw.heroId,
    heroClass: raw.heroId,
    archetype: raw.archetype || inferArchetype((raw.name || '') + ' ' + (raw.nameEn || '')),
    format,
    tier,
    bucket,
    env: raw.era || source,
    patch: null,
    expansion: null,
    year: raw.year || 0,
    source,
    license: lic.license,
    licenseNote: lic.note,
    sourceUrl: raw.sourceUrl || null,
    site: raw.site || null,
    accessed: raw.accessed || null,
    origin: raw.origin || null,
    tags: raw.tags || {},
    cards,
    size: cards.length,
    sizeOk: cards.length === 30,
    invalidCards: invalid,
    specialRules: [],
  };
  out.push(deck);
}

// 1) 当前天梯环境
try {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));
  for (const d of env.decks || []) {
    pushDeck({
      id: d.id, name: d.name || d.nameEn, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
      era: d.era || 'standard', format: d.format || 'standard', year: 2026, rank: d.rank, source: 'env',
      sourceUrl: d.sourceUrl, site: d.site, accessed: d.accessed, tags: { reportId: d.reportId, rank: d.rank },
      cards: d.deck,
    });
  }
} catch (e) { notes.push('env load failed: ' + e.message); }

// 2) 职业选手赛事牌组
try {
  const pro = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/pro-decks.json'), 'utf8'));
  for (const d of pro.decks || []) {
    pushDeck({
      id: d.id, name: `职业:${d.player || 'Pro'}·${d.archetypeRaw || d.id}`, heroId: d.heroId,
      archetype: inferArchetype(d.archetypeRaw || ''), era: 'pro', format: d.format || 'standard', year: 2026,
      source: 'pro', sourceUrl: d.sourceUrl, tags: { player: d.player, code: d.code }, cards: d.cards,
    });
  }
} catch (e) { notes.push('pro load failed: ' + e.message); }

// 3) 历史流派牌组
try {
  const hp = path.join(ROOT, 'public/v5/hs/historical-decks.json');
  if (fs.existsSync(hp)) {
    const hist = JSON.parse(fs.readFileSync(hp, 'utf8'));
    for (const d of hist.decks || []) {
      pushDeck({
        id: d.id, name: d.name, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
        era: d.era || String(d.year || 'historical'), format: 'historical', year: d.year || 0, source: 'historical',
        keyCards: d.keyCards || [], winConditions: d.winConditions || [], cards: d.cards || d.deck || [],
      });
    }
  }
} catch (e) { notes.push('historical load failed: ' + e.message); }

// 4) 职业起始牌组
for (const h of HS_HERO_IDS) {
  const deck = STARTER_DECKS[h] || [];
  if (deck.length >= 10) pushDeck({ id: 'starter_' + h, name: '起始:' + h, heroId: h, archetype: 'midrange', era: 'starter', format: 'standard', year: 0, source: 'starter', cards: deck });
}

// 5) 外部公开开源仓库提取的主流卡组
try {
  const ep = path.join(ROOT, 'data', 'decks', 'external-decks.json');
  if (fs.existsSync(ep)) {
    const ext = JSON.parse(fs.readFileSync(ep, 'utf8'));
    for (const d of ext.decks || []) {
      pushDeck({
        id: d.id, name: d.name, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
        era: d.era || 'external', format: d.format || 'standard', year: d.year || 2026,
        source: 'external', sourceUrl: d.sourceUrl, site: d.site, accessed: d.accessed, origin: d.origin, tags: d.tags, cards: d.cards,
      });
    }
  }
} catch (e) { notes.push('external load failed: ' + e.message); }

// 6) SoloStone 本地 truth 提取
try {
  const sp = path.join(ROOT, 'data', 'decks', 'solo-decks.json');
  if (fs.existsSync(sp)) {
    const solo = JSON.parse(fs.readFileSync(sp, 'utf8'));
    for (const d of solo.decks || []) {
      pushDeck({
        id: d.id, name: d.name, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
        era: d.era || 'solo', format: d.format || 'standard', year: d.year || 2026,
        source: 'solo', sourceUrl: d.sourceUrl, site: d.site, accessed: d.accessed, origin: d.origin, tags: d.tags, cards: d.cards,
      });
    }
  }
} catch (e) { notes.push('solo load failed: ' + e.message); }

// 7) 本地开源仓库内嵌卡组代码（离线；无显式 LICENSE，仅研究用）
const CLASS_TO_HERO = { WARRIOR: 'warrior', SHAMAN: 'shaman', ROGUE: 'rogue', PALADIN: 'paladin', HUNTER: 'hunter', DRUID: 'druid', WARLOCK: 'warlock', MAGE: 'mage', PRIEST: 'priest', DEMONHUNTER: 'demonhunter', DEATHKNIGHT: 'deathknight' };
try {
  const mp = path.join(ROOT, '.tmp/opensource-v73/Kevzi-DeepMana/data/meta_decks.json');
  if (fs.existsSync(mp)) {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8'));
    for (const [cls, list] of Object.entries(meta)) {
      const heroId = CLASS_TO_HERO[cls] || null;
      for (const item of list || []) {
        try {
          const dec = decodeDeck(item.code || '', { heroId });
          if (!dec.heroId || !HS_HERO_IDS.includes(dec.heroId)) { excluded.invalidHero++; continue; }
          pushDeck({
            id: 'oss_kv_' + Buffer.from(item.name || '').toString('base64url').slice(0, 12),
            name: item.name, heroId: dec.heroId, archetype: inferArchetype(item.name || ''),
            era: 'opensource-local', format: 'standard', year: 2026, source: 'opensource-local',
            sourceUrl: null, site: 'local:Kevzi-DeepMana', origin: 'meta_decks.json', tags: { code: item.code },
            cards: dec.cards,
          });
        } catch (e) { excluded.decodeFail++; }
      }
    }
  }
} catch (e) { notes.push('opensource-local load failed: ' + e.message); }

// ---- 汇总统计 ----
const current = out.filter((d) => d.bucket === 'current');
const historical = out.filter((d) => d.bucket === 'historical');
const byHero = {}, bySource = {}, byTier = {}, byLicense = {};
for (const d of out) {
  (byHero[d.heroId] = byHero[d.heroId] || []).push(d.deckId);
  bySource[d.source] = (bySource[d.source] || 0) + 1;
  byTier[d.tier] = (byTier[d.tier] || 0) + 1;
  byLicense[d.license] = (byLicense[d.license] || 0) + 1;
}
const heroCoverage = Object.fromEntries(HS_HERO_IDS.map((h) => [h, (byHero[h] || []).length]));

// 旧 API 兼容视图（与 v65 字段一致）
const legacy = out.map((d) => ({
  id: d.id, name: d.name, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
  era: d.env, format: d.format, year: d.year, source: d.source, keyCards: [], winConditions: [],
  sourceUrl: d.sourceUrl, site: d.site, accessed: d.accessed, origin: d.origin, tags: d.tags, cards: d.cards,
}));

const summary = {
  schemaVersion: 'v73-c1',
  generatedAt: new Date().toISOString(),
  total: out.length,
  buckets: { current: current.length, historical: historical.length },
  byHero, heroCoverage,
  bySource, byTier, byLicense,
  excluded,
  invalidCardIds: [...invalidCardIds],
  sizeOk: out.filter((d) => d.sizeOk).length,
  sizeNon30: out.filter((d) => !d.sizeOk).length,
  notes,
};

// ---- 写模块文件 ----
const js = `// 自动生成：scripts/v73-deckdb-expand.mjs —— v7.3 扩充卡组库（current/historical 分桶 + tier 分级）
// 共 ${out.length} 套：${JSON.stringify(bySource)}
// 兼容旧导出：DECK_DB / DECK_DB_BY_HERO / DECK_DB_META；新增 v73 字段与过滤函数。
export const DECK_DB = ${JSON.stringify(legacy)};
export const DECK_DB_V73 = ${JSON.stringify(out)};
export const DECK_DB_CURRENT = ${JSON.stringify(current)};
export const DECK_DB_HISTORICAL = ${JSON.stringify(historical)};
export const DECK_DB_BY_HERO = ${JSON.stringify(byHero)};
export const DECK_DB_META = ${JSON.stringify({ count: out.length, countsBySource: bySource, byTier, buckets: summary.buckets, generatedAt: summary.generatedAt })};

export const TIERS = ${JSON.stringify(TIERS)};
export function isCurrent(deck) { return !!deck && deck.bucket === 'current'; }
export function isHistorical(deck) { return !!deck && deck.bucket === 'historical'; }
export function selectDecks(opts = {}) {
  return DECK_DB_V73.filter((d) => {
    if (opts.bucket && d.bucket !== opts.bucket) return false;
    if (opts.tier && d.tier !== opts.tier) return false;
    if (opts.heroId && d.heroId !== opts.heroId) return false;
    if (opts.source && d.source !== opts.source) return false;
    return true;
  });
}
export default DECK_DB;
`;
fs.writeFileSync(path.join(ROOT, 'src/v5/deck-db-v73.js'), js, 'utf8');

const outDir = path.join(ROOT, 'training/v73/deckdb');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');

console.log('[deck-db-v73] total=', out.length, 'current=', current.length, 'historical=', historical.length);
console.log('[deck-db-v73] bySource=', bySource);
console.log('[deck-db-v73] byTier=', byTier);
console.log('[deck-db-v73] excluded=', excluded);
console.log('[deck-db-v73] heroCoverage=', heroCoverage);
if (notes.length) console.log('[deck-db-v73] notes=', notes);
