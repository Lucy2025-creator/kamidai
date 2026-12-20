// KAMIDAI v7.2 · 从 SoloStone 真实 truth 牌组提取合法卡组库（可复现）
//
// 输入：training/v71/solo/deck-obs.jsonl（公开观测）+ training/v71/solo/deck-truth/deck-truth-*.jsonl
//       （truthOppDeck 为真值 30 张；仅用于建库标签/评测，不进入推断特征）。
// 输出：
//   1) data/decks/solo-decks.json —— 去重 + 严格校验后的真实牌组（source='solo'），供 v65-build-deckdb 合并；
//   2) data/decks/original-433-signatures.json —— 构建前 DECK_DB（433 套）多重集签名快照，
//      供评测区分「旧口径（433 库 holdout）」与「新库口径」，避免把新入库样本误算成 OOD。
//
// 校验规则（与 v65-build-deckdb / v71-deck-test 一致）：
//   - 每张牌必须存在于 V5_CARDS；token / 幸运币剔除；
//   - 仅炉石原版 11 职业；标准限副：传说 ≤1，其他 ≤2；超限副本记为非法并跳过；
//   - 多重集去重（跨现有 DECK_DB、跨来源、来源内）；
//   - 不编造牌组：解析失败 / 卡池不足 / 规则违规的套牌全部计入 skipped 并如实记录原因。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DECKS = path.join(ROOT, 'data', 'decks', 'solo-decks.json');
const OUT_SIGNATURES = path.join(ROOT, 'data', 'decks', 'original-433-signatures.json');

const HS_ID_TO_INTERNAL = new Map();
for (const c of V5_CARD_LIST) {
  if (c.hsId) HS_ID_TO_INTERNAL.set(String(c.hsId).toUpperCase(), c.id);
}

function mapClassic(id) {
  if (!id) return null;
  const base = String(id).replace(/\+$/, '');
  if (V5_CARDS[base]) return base;
  return HS_ID_TO_INTERNAL.get(base.toUpperCase()) || null;
}

function isCoin(card) {
  return !!card && (card.token || /coin/i.test(card.hsId || '') || /幸运币/.test(card.name || ''));
}

const ARCH_MAP = {
  control: 'control', combo: 'combo', otk: 'combo', aggro: 'aggro',
  face: 'aggro', zoo: 'aggro', frost: 'midrange', midrange: 'midrange',
};

function inferArchetype(heroId, tokens, cards) {
  for (const t of tokens) {
    const m = ARCH_MAP[t];
    if (m) return m;
  }
  const low = cards.filter((id) => (V5_CARDS[id]?.cost ?? 0) <= 2).length;
  const high = cards.filter((id) => (V5_CARDS[id]?.cost ?? 0) >= 6).length;
  if (low >= 18) return 'aggro';
  if (high >= 10) return 'control';
  return 'midrange';
}

function canon(cards) {
  return cards.slice().sort().join(',');
}

function main() {
  const truthDir = path.join(ROOT, 'training', 'v71', 'solo', 'deck-truth');
  const obsFile = path.join(ROOT, 'training', 'v71', 'solo', 'deck-obs.jsonl');

  const truth = {};
  if (fs.existsSync(truthDir)) {
    for (const f of fs.readdirSync(truthDir).filter((x) => x.endsWith('.jsonl'))) {
      for (const l of fs.readFileSync(path.join(truthDir, f), 'utf8').split('\n')) {
        if (!l.trim()) continue;
        try {
          const j = JSON.parse(l);
          if (j.gameId) truth[j.gameId] = j.truthOppDeck || [];
        } catch (e) { /* 跳过坏行 */ }
      }
    }
  }
  const obs = {};
  if (fs.existsSync(obsFile)) {
    for (const l of fs.readFileSync(obsFile, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try { const j = JSON.parse(l); if (j.gameId) obs[j.gameId] = j; } catch (e) { /* 跳过坏行 */ }
    }
  }

  // 现有库多重集签名（跨来源去重）
  const existing = new Set(DECK_DB.map((d) => d.heroId + '|' + canon(d.cards)));

  const byKey = new Map();
  const skipped = [];
  for (const [g, deck] of Object.entries(truth)) {
    const o = obs[g];
    const heroRaw = String(o?.opponentHeroId || o?.heroId || '').split('-')[0].toLowerCase();
    if (!HS_HERO_IDS.includes(heroRaw)) { skipped.push({ gameId: g, reason: 'unknown-hero' }); continue; }
    const tokens = String(o?.opponentHeroId || '').split('-').slice(1).map((t) => t.toLowerCase());

    const mapped = [];
    let bad = null;
    for (const x of deck) {
      const id = mapClassic(x);
      if (!id) { bad = 'unmapped-card'; break; }
      const c = V5_CARDS[id];
      if (isCoin(c)) { bad = 'coin-or-token'; break; }
      mapped.push(id);
    }
    if (bad) { skipped.push({ gameId: g, reason: bad }); continue; }
    if (mapped.length !== 30) { skipped.push({ gameId: g, reason: `length-${mapped.length}` }); continue; }

    const counts = new Map();
    let illegal = false;
    for (const id of mapped) {
      counts.set(id, (counts.get(id) || 0) + 1);
      const c = V5_CARDS[id];
      const max = c.rarity === 'legendary' ? 1 : 2;
      if (counts.get(id) > max) { illegal = true; break; }
    }
    if (illegal) { skipped.push({ gameId: g, reason: 'illegal-copy' }); continue; }

    const key = heroRaw + '|' + canon(mapped);
    if (!byKey.has(key)) byKey.set(key, { heroId: heroRaw, cards: mapped, games: 0, tokens });
    byKey.get(key).games++;
  }

  const decks = [];
  const soloSeen = new Set();
  let dupExisting = 0;
  for (const [key, d] of byKey) {
    if (existing.has(key)) { dupExisting++; continue; }
    if (soloSeen.has(key)) continue;
    soloSeen.add(key);
    const arch = inferArchetype(d.heroId, d.tokens, d.cards);
    const id = `solo_${decks.length}`;
    decks.push({
      id,
      name: `SoloStone ${d.heroId} ${arch}`,
      nameEn: null,
      heroId: d.heroId,
      archetype: arch,
      format: 'standard',
      era: 'solo',
      year: 2026,
      source: 'solo',
      sourceUrl: null,
      site: 'solo-stone-local',
      accessed: new Date().toISOString(),
      origin: 'solo-stone-truth',
      tags: { games: d.games, origin: 'solo-stone-truth' },
      cards: d.cards,
    });
  }

  // 旧口径（433 库）多重集签名快照：供评测区分库内 / OOD
  const signatures = DECK_DB.map((d) => ({
    id: d.id, heroId: d.heroId, source: d.source,
    canon: d.cards.slice().sort(),
  }));

  fs.mkdirSync(path.dirname(OUT_DECKS), { recursive: true });
  fs.writeFileSync(OUT_DECKS, JSON.stringify({
    generatedAt: new Date().toISOString(),
    source: 'solo',
    note: '由 scripts/v72-deck-build-solo.mjs 从 SoloStone truth 去重提取；校验：11 职业 / 无未知牌 / 无 token / 限副合规。',
    counts: { decks: decks.length, skipped: skipped.length, duplicateExisting: dupExisting },
    skipped,
    decks,
  }, null, 2), 'utf8');
  fs.writeFileSync(OUT_SIGNATURES, JSON.stringify({
    generatedAt: new Date().toISOString(),
    count: signatures.length,
    decks: signatures,
  }, null, 2), 'utf8');

  console.log(`[v72-deck-build-solo] 入库 ${decks.length} 套；跳过 ${skipped.length}（重复现有库 ${dupExisting}）`);
  for (const d of decks) console.log(`  ${d.id} ${d.heroId} ${d.archetype} games=${d.tags.games} distinct=${new Set(d.cards).size}`);
  console.log('[saved]', path.relative(ROOT, OUT_DECKS));
  console.log('[saved]', path.relative(ROOT, OUT_SIGNATURES));
}

main();
