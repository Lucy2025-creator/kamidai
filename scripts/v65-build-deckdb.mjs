// KAMIDAI v6.5 · 生成统一卡组数据库 src/v5/deck-db.js
// 数据源：public/v5/hs/env.json（天梯标准/狂野）、public/v5/hs/pro-decks.json（职业赛事）、
//         public/v5/hs/historical-decks.json（历史流派）、STARTER_DECKS（职业起始）
// 用途：对手卡组推断（deck-intel.js）、快速自对弈适配（deck-adapt.js）、训练牌池
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STARTER_DECKS, HS_HERO_IDS, V5_CARDS } from '../src/v5/cards.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const norm = (id) => String(id || '').replace(/\+$/, '');
const valid = (id) => !!V5_CARDS[norm(id)];

function inferArchetype(name = '', fallback = 'midrange') {
  const s = String(name).toLowerCase();
  if (/快攻|动物园|海盗|打脸|t脸|奥秘法|机械法|报告兵|偶数萨|暗影牧师|agro|zoo|face|pirate|token|aggro/.test(s)) return 'aggro';
  if (/宇宙|控制|任务|冰法|复活|脏牧|大哥|战吼|沙德|克苏恩|控制术|疲劳|control|reno|freeze|quest|shudder/.test(s)) return 'control';
  if (/奇迹|连击|OTK|otk|冰枪|奴隶战|咆哮德|蓝龙|一刀|机克|combo/.test(s)) return 'combo';
  return fallback || 'midrange';
}

const out = [];
const seen = new Set();
function pushDeck(d) {
  if (!d || !d.heroId || !Array.isArray(d.cards)) return;
  // 训练/评测/推断/分析数据池只收炉石原版 11 职业；自创主将（blade/shrine/oni/onmyo/shinobi）仅保留在游戏 UI 玩法层
  if (!HS_HERO_IDS.includes(d.heroId)) return;
  const raw = d.cards.map(norm).filter(valid);
  // 标准限副：传说 ≤1，其他 ≤2；超限副本截断（保持牌组合法）
  const cards = [];
  const counts = new Map();
  for (const id of raw) {
    const c = V5_CARDS[id];
    const max = c.rarity === 'legendary' ? 1 : 2;
    const n = counts.get(id) || 0;
    if (n < max) { cards.push(id); counts.set(id, n + 1); }
  }
  if (cards.length < 20) return;
  const key = d.heroId + ':' + cards.slice().sort().join(',');
  if (seen.has(key)) return;
  seen.add(key);
  out.push({
    id: d.id || `deck_${out.length}`,
    name: d.name || d.id || '未命名卡组',
    nameEn: d.nameEn || null,
    heroId: d.heroId,
    archetype: d.archetype || inferArchetype((d.name || '') + ' ' + (d.nameEn || '')),
    era: d.era || d.format || 'standard',
    format: d.format || (String(d.era || '').startsWith('20') ? 'wild' : 'standard'),
    year: d.year || 0,
    source: d.source || 'env',
    keyCards: d.keyCards || [],
    winConditions: d.winConditions || [],
    sourceUrl: d.sourceUrl || null,
    site: d.site || null,
    accessed: d.accessed || null,
    origin: d.origin || null,
    tags: d.tags || {},
    cards,
  });
}

// 1) 当前天梯环境（标准 + 狂野）
try {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));
  for (const d of env.decks || []) {
    if (!Array.isArray(d.deck) || d.deck.length < 20) continue;
    pushDeck({
      id: d.id, name: d.name || d.nameEn, heroId: d.heroId, archetype: d.archetype, era: d.era || 'standard',
      format: d.format || 'standard', year: 2026, source: 'env', cards: d.deck,
    });
  }
  console.log('[deck-db] env:', out.length);
} catch (e) { console.warn('env decks load failed:', e.message); }

// 2) 职业选手赛事牌组
const beforePro = out.length;
try {
  const pro = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/pro-decks.json'), 'utf8'));
  for (const d of pro.decks || []) {
    pushDeck({
      id: d.id, name: `职业:${d.player || 'Pro'}·${d.archetypeRaw || d.id}`, heroId: d.heroId,
      archetype: inferArchetype(d.archetypeRaw || ''), era: 'pro', format: d.format || 'standard', year: 2026,
      source: 'pro', cards: d.cards,
    });
  }
} catch (e) { console.warn('pro decks load failed:', e.message); }
console.log('[deck-db] pro +', out.length - beforePro);

// 3) 历史流派牌组（可选文件，由 scripts/build-historical-decks.mjs 生成）
const beforeHist = out.length;
try {
  const hp = path.join(ROOT, 'public/v5/hs/historical-decks.json');
  if (fs.existsSync(hp)) {
    const hist = JSON.parse(fs.readFileSync(hp, 'utf8'));
    for (const d of hist.decks || []) {
      pushDeck({
        id: d.id, name: d.name, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
        era: d.era || String(d.year || 'historical'), format: 'wild', year: d.year || 0, source: 'historical',
        keyCards: d.keyCards || [], winConditions: d.winConditions || [], cards: d.cards || d.deck || [],
      });
    }
  }
} catch (e) { console.warn('historical decks load failed:', e.message); }
console.log('[deck-db] historical +', out.length - beforeHist);

// 4) 职业起始牌组（兜底低权重）
const beforeStarter = out.length;
for (const h of HS_HERO_IDS) {
  const deck = STARTER_DECKS[h] || [];
  if (deck.length >= 10) pushDeck({ id: 'starter_' + h, name: '起始:' + h, heroId: h, archetype: 'midrange', era: 'starter', format: 'starter', year: 0, source: 'starter', cards: deck });
}
console.log('[deck-db] starter +', out.length - beforeStarter);

// 5) 外部公开开源仓库提取的主流卡组（data/decks/external-decks.json，由 v71-deck-build-external.mjs 生成）
const beforeExternal = out.length;
try {
  const ep = path.join(ROOT, 'data', 'decks', 'external-decks.json');
  if (fs.existsSync(ep)) {
    const ext = JSON.parse(fs.readFileSync(ep, 'utf8'));
    for (const d of ext.decks || []) {
      pushDeck({
        id: d.id, name: d.name, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
        era: d.era || 'external', format: d.format || 'standard', year: d.year || 2026,
        source: 'external', sourceUrl: d.sourceUrl, site: d.site, accessed: d.accessed,
        origin: d.origin, tags: d.tags, cards: d.cards,
      });
    }
  }
} catch (e) { console.warn('external decks load failed:', e.message); }
console.log('[deck-db] external +', out.length - beforeExternal);

// 6) SoloStone 本地 truth 提取的真实牌组（data/decks/solo-decks.json，由 v72-deck-build-solo.mjs 生成）
const beforeSolo = out.length;
try {
  const sp = path.join(ROOT, 'data', 'decks', 'solo-decks.json');
  if (fs.existsSync(sp)) {
    const solo = JSON.parse(fs.readFileSync(sp, 'utf8'));
    for (const d of solo.decks || []) {
      pushDeck({
        id: d.id, name: d.name, nameEn: d.nameEn, heroId: d.heroId, archetype: d.archetype,
        era: d.era || 'solo', format: d.format || 'standard', year: d.year || 2026,
        source: 'solo', sourceUrl: d.sourceUrl, site: d.site, accessed: d.accessed,
        origin: d.origin, tags: d.tags, cards: d.cards,
      });
    }
  }
} catch (e) { console.warn('solo decks load failed:', e.message); }
console.log('[deck-db] solo +', out.length - beforeSolo);

const byHero = {};
for (const d of out) (byHero[d.heroId] = byHero[d.heroId] || []).push(d.id);
const countsBySource = {};
for (const d of out) countsBySource[d.source] = (countsBySource[d.source] || 0) + 1;

const js = `// 自动生成：scripts/v65-build-deckdb.mjs —— 统一卡组数据库（天梯环境 + 职业赛事 + 历史流派 + 起始牌组）\n// 共 ${out.length} 套：${JSON.stringify(countsBySource)}\nexport const DECK_DB = ${JSON.stringify(out)};\nexport const DECK_DB_BY_HERO = ${JSON.stringify(byHero)};\nexport const DECK_DB_META = ${JSON.stringify({ count: out.length, countsBySource, generatedAt: new Date().toISOString() })};\nexport default DECK_DB;\n`;
fs.writeFileSync(path.join(ROOT, 'src/v5/deck-db.js'), js, 'utf8');
console.log('[saved] src/v5/deck-db.js decks=' + out.length, countsBySource);