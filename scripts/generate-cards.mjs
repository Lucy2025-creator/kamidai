// KAMIDAI card foundry v3.5 — builds the curated card codex (~293 cards) from scripts/cards-data.mjs.
// Every card is data-driven: the same effect DSL is executed by the combat engine.
// Run: node scripts/generate-cards.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KEYWORDS, TRIBES, STATUS, E, TOKEN_DEFS, CURSE_DEFS, describeCard, upgradeEffects, hashStr,
} from './card-dsl.mjs';
import { HERO_ARCHETYPES, NEUTRAL_ARCHETYPES, HERO_FLAVOR, STARTER_DECKS } from './cards-data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '../src/game/cards.js');
const LEGACY_FILE = path.resolve(__dirname, './legacy-card-ids.json');
const MIGRATION_OUT = path.resolve(__dirname, '../training/artifacts/card_pool_v35_migration.json');

const CARD_POOL_VERSION = 'v3.5';
const HERO_TRIBE = {
  blade: { iai: '武士', bladeform: '武士', forge: '武士' },
  shrine: { prayer: '神灵', fox: '妖狐', kagura: '神灵' },
  oni: { rage: '鬼', iron: '鬼', hellfire: '鬼' },
  onmyo: { thunder: '神灵', shikigami: '式神', star: '神灵' },
  shinobi: { poison: '忍者', shadow: '忍者', shuriken: '忍者' },
};
const HERO_RANGE = {
  blade: { iai: 'melee', bladeform: 'melee', forge: 'melee' },
  shrine: { prayer: 'ranged', fox: 'ranged', kagura: 'ranged' },
  oni: { rage: 'melee', iron: 'melee', hellfire: 'melee' },
  onmyo: { thunder: 'ranged', shikigami: 'ranged', star: 'ranged' },
  shinobi: { poison: 'melee', shadow: 'melee', shuriken: 'ranged' },
};
const VALID_OPS = new Set(['damage', 'heal', 'buff', 'shield', 'apply', 'gainKeyword', 'summon', 'draw', 'energy', 'maxEnergy', 'discard', 'cycle', 'addHand', 'destroy', 'sacrifice', 'revive']);
const VALID_SELECTORS = new Set(['target', 'self', 'allEnemyUnits', 'allAlliedUnits', 'allUnits', 'randomEnemyUnit', 'randomEnemyUnit2', 'randomAlliedUnit', 'randomOtherAlly', 'randomUnit', 'weakestEnemy', 'strongestEnemy', 'weakestAlly', 'strongestAlly', 'enemyLeader', 'allyLeader']);
const VALID_STATUS = new Set(['frost', 'burn', 'poison', 'vuln', 'weak']);
const VALID_TARGETS = new Set(['none', 'enemyUnit', 'allyUnit', 'anyUnit']);

const all = [];
const usedNames = new Set();
const usedIds = new Set();
const keywordMax = { limit: 2, violations: [] };
const tokenIds = new Set(TOKEN_DEFS.map((t) => t.id));

function normKeywords(raw) {
  return (raw || []).map((k) => (typeof k === 'string' ? { k, v: 1 } : { k: k.k, v: k.v ?? 1 }));
}
function selOk(sel) {
  if (typeof sel !== 'string') return false;
  if (VALID_SELECTORS.has(sel)) return true;
  return sel.startsWith('allAlliedTribe:') || sel.startsWith('allEnemyTribe:');
}
function validateEffect(e, where) {
  if (!VALID_OPS.has(e.op)) throw new Error(`${where}: unknown op ${e.op}`);
  if (e.op === 'apply' && !VALID_STATUS.has(e.status)) throw new Error(`${where}: bad status ${e.status}`);
  if (e.op === 'gainKeyword' && !KEYWORDS[e.k]) throw new Error(`${where}: bad keyword ${e.k}`);
  if (e.op === 'summon' || e.op === 'addHand') {
    if (!tokenIds.has(e.token)) throw new Error(`${where}: unknown token ${e.token}`);
  }
  const needsSel = ['damage', 'heal', 'buff', 'shield', 'apply', 'gainKeyword', 'destroy', 'sacrifice'].includes(e.op);
  if (needsSel) {
    if (!selOk(e.tgt) && e.op !== 'destroy') throw new Error(`${where}: bad selector ${e.tgt} (${e.op})`);
    if (e.op === 'destroy' && !selOk(e.tgt)) throw new Error(`${where}: bad selector ${e.tgt}`);
  }
}

function buildUp(card, spec) {
  const explicit = spec.up || {};
  let up = { cost: card.cost, effects: (card.effects || []).map((e) => ({ ...e })) };
  if (card.type === 'unit') {
    up.atk = card.atk + 1;
    up.hp = card.hp + 1;
    up.effects = upgradeEffects(card.effects);
  } else {
    const mode = spec.upMode || (card.cost >= 2 && card.rarity <= 1 ? 'cost' : 'scale');
    if (mode === 'cost' && card.cost >= 1) up.cost = card.cost - 1;
    else up.effects = upgradeEffects(card.effects);
  }
  if (explicit.cost != null) up.cost = explicit.cost;
  if (explicit.atk != null) up.atk = explicit.atk;
  if (explicit.hp != null) up.hp = explicit.hp;
  if (explicit.effects) up.effects = explicit.effects.map((e) => ({ ...e }));
  if (explicit.keywords) up.keywords = normKeywords(explicit.keywords);
  return up;
}

function finalize(def, opts = {}) {
  const { spec, ...rest } = def; // spec = original definition (for upMode / up overrides)
  const card = { ...rest };
  if (usedIds.has(card.id)) throw new Error('duplicate id ' + card.id);
  usedIds.add(card.id);
  if (usedNames.has(card.name)) throw new Error('duplicate name ' + card.name + ' (' + card.id + ')');
  usedNames.add(card.name);
  card.keywords = normKeywords(card.keywords);
  const kws = new Set();
  for (const k of card.keywords) {
    if (!KEYWORDS[k.k]) throw new Error(`${card.id}: unknown keyword ${k.k}`);
    if (kws.has(k.k)) throw new Error(`${card.id}: duplicate keyword ${k.k}`);
    kws.add(k.k);
  }
  if (card.keywords.length > keywordMax.limit) keywordMax.violations.push({ id: card.id, count: card.keywords.length });
  if (card.type === 'unit') {
    if (!(card.atk >= 1) || !(card.hp >= 1)) throw new Error(`${card.id}: bad stats ${card.atk}/${card.hp}`);
  }
  if (!(card.cost >= 0 && card.cost <= 7)) throw new Error(`${card.id}: bad cost ${card.cost}`);
  const target = card.target || 'none';
  if (!VALID_TARGETS.has(target)) throw new Error(`${card.id}: bad target mode ${target}`);
  card.target = target;
  const effects = (card.effects || []).map((e) => ({ ...e }));
  const usesTarget = effects.some((e) => e.tgt === 'target');
  if (usesTarget && target === 'none') throw new Error(`${card.id}: effect needs target but target=none`);
  if (!usesTarget && target !== 'none') throw new Error(`${card.id}: target=${target} but no effect targets it`);
  for (const e of effects) validateEffect(e, card.id);
  card.effects = effects;
  card.seed = hashStr(card.id) % 100000;
  card.flavor = card.flavor || '';
  card.desc = describeCard(card);
  if (card.type === 'curse' && card.unplayable) {
    card.up = null;
  } else {
    const up = buildUp(card, spec || {});
    const temp = { ...card, ...up };
    up.desc = describeCard(temp);
    // Reject no-op upgrades (a card that pays the same cost for identical stats/effects).
    const sameEffects = JSON.stringify(card.effects) === JSON.stringify(up.effects);
    const sameStats = card.type !== 'unit' || (card.atk === up.atk && card.hp === up.hp);
    const sameKw = !up.keywords || JSON.stringify(card.keywords) === JSON.stringify(up.keywords);
    if (!opts.allowNoop && up.cost === card.cost && sameEffects && sameStats && sameKw) {
      throw new Error(`${card.id} (${card.name}): no-op upgrade — add an explicit "up" definition`);
    }
    if (up.cost < 0) throw new Error(`${card.id}: negative up cost`);
    card.up = up;
  }
  all.push(card);
  return card;
}

// ---------- tokens ----------
for (const def of TOKEN_DEFS) {
  const c = {
    ...def, rarity: 0, cost: def.cost || 0, collectible: false, token: true, hero: 'special', up: null,
    flavor: '', archetype: 'token', range: def.range || 'melee', target: def.target || 'none',
  };
  c.keywords = normKeywords(c.keywords);
  c.effects = (c.effects || []).map((e) => ({ ...e }));
  c.seed = hashStr(c.id) % 100000;
  c.artKind = def.type === 'unit' ? 'unit' : 'spell';
  c.desc = describeCard(c);
  all.push(c);
  usedIds.add(c.id);
  usedNames.add(c.name);
}

// ---------- curses ----------
for (const [i, c] of CURSE_DEFS.entries()) {
  finalize({
    id: `curse_${i + 1}`, name: c.name, hero: 'special', type: 'curse', rarity: 1, cost: c.cost ?? 0, target: c.target ?? 'none',
    effects: (c.effects ?? []).map((e) => ({ ...e })), keywords: [], tribe: '诅咒', archetype: 'curse', motif: 'curse',
    collectible: true, unplayable: !!c.unplayable, flavor: c.flavor, artKind: 'curse', spec: {},
  }, { allowNoop: true });
}

// ---------- build a card from a definition spec ----------
function buildCard(hero, arch, spec, defaults) {
  const prefix = spec.kind === 'unit' ? 'u' : spec.kind === 'spell' ? 's' : 'g';
  const id = spec.id || `${hero}_${arch}_${prefix}${String(spec.n).padStart(2, '0')}`;
  const flavorPool = HERO_FLAVOR[hero] || HERO_FLAVOR.neutral;
  const base = {
    id, name: spec.name, hero, type: spec.kind, rarity: spec.rarity, cost: spec.cost,
    archetype: arch, motif: spec.motif || defaults.motif, collectible: true,
    flavor: spec.flavor || flavorPool[hashStr(id) % flavorPool.length],
    artKind: spec.kind, spec,
  };
  if (spec.kind === 'unit') {
    const effects = [
      ...(spec.play || []).map((e) => ({ ...e, when: 'play' })),
      ...(spec.death || []).map((e) => ({ ...e, when: 'death' })),
      ...(spec.attack || []).map((e) => ({ ...e, when: 'attack' })),
      ...(spec.end || []).map((e) => ({ ...e, when: 'end' })),
    ];
    return finalize({
      ...base, atk: spec.atk, hp: spec.hp, keywords: spec.kw || [], effects, target: spec.target || 'none',
      tribe: spec.tribe || defaults.tribe, range: spec.range || defaults.range,
    });
  }
  if (spec.kind === 'spell') {
    return finalize({
      ...base, keywords: spec.kw || [], effects: (spec.effects || []).map((e) => ({ ...e })), target: spec.target || 'none',
      tribe: '法术',
    });
  }
  // gear: always targets one friendly unit and carries no intrinsic keywords (it grants them via effects)
  return finalize({
    ...base, keywords: [], effects: (spec.effects || []).map((e) => ({ ...e })), target: 'allyUnit', tribe: '装备',
  });
}

// ---------- hero packs: 5 × 3 archetypes × 14 ----------
for (const [hero, hcfg] of Object.entries(HERO_ARCHETYPES)) {
  for (const [arch, cfg] of Object.entries(hcfg)) {
    const defaults = { motif: cfg.motif, tribe: HERO_TRIBE[hero]?.[arch] || '无', range: HERO_RANGE[hero]?.[arch] || 'melee' };
    for (const spec of cfg.cards.units) buildCard(hero, arch, { ...spec, kind: 'unit' }, defaults);
    for (const spec of cfg.cards.spells) buildCard(hero, arch, { ...spec, kind: 'spell' }, defaults);
    for (const spec of cfg.cards.gears) buildCard(hero, arch, { ...spec, kind: 'gear' }, defaults);
  }
}
// ---------- neutral packs: 4 × 12 ----------
for (const [arch, cfg] of Object.entries(NEUTRAL_ARCHETYPES)) {
  const defaults = { motif: cfg.motif, tribe: '无', range: 'ranged' };
  for (const spec of cfg.cards.units) buildCard('neutral', arch, { ...spec, kind: 'unit' }, defaults);
  for (const spec of cfg.cards.spells) buildCard('neutral', arch, { ...spec, kind: 'spell' }, defaults);
  for (const spec of cfg.cards.gears) buildCard('neutral', arch, { ...spec, kind: 'gear' }, defaults);
}

// ---------- validation ----------------
if (keywordMax.violations.length) throw new Error('cards with >2 keywords: ' + JSON.stringify(keywordMax.violations));
const tokens = all.filter((c) => c.token);
const curses = all.filter((c) => c.type === 'curse');
const playable = all.filter((c) => c.collectible && !c.token && !c.unplayable && ['unit', 'spell', 'gear'].includes(c.type));
for (const c of playable) {
  if (c.hero !== 'neutral' && c.hero !== 'special' && !HERO_ARCHETYPES[c.hero]?.[c.archetype]) throw new Error(`${c.id}: unknown archetype ${c.archetype}`);
  if (c.hero === 'neutral' && !NEUTRAL_ARCHETYPES[c.archetype]) throw new Error(`${c.id}: unknown neutral archetype ${c.archetype}`);
}
// every archetype needs playable cards at low costs so early turns are never dead.
for (const [hero, hcfg] of Object.entries(HERO_ARCHETYPES)) {
  for (const arch of Object.keys(hcfg)) {
    const cards = playable.filter((c) => c.hero === hero && c.archetype === arch);
    if (cards.length !== 14) throw new Error(`${hero}/${arch}: expected 14 cards, got ${cards.length}`);
    if (!cards.some((c) => c.cost <= 1)) throw new Error(`${hero}/${arch}: no 0–1 cost card`);
    if (!cards.some((c) => c.cost <= 2)) throw new Error(`${hero}/${arch}: no early play`);
    const units = cards.filter((c) => c.type === 'unit').length;
    if (units !== 8) throw new Error(`${hero}/${arch}: expected 8 units, got ${units}`);
  }
}
for (const arch of Object.keys(NEUTRAL_ARCHETYPES)) {
  const cards = playable.filter((c) => c.hero === 'neutral' && c.archetype === arch);
  if (cards.length !== 12) throw new Error(`neutral/${arch}: expected 12 cards, got ${cards.length}`);
  if (!cards.some((c) => c.cost <= 2)) throw new Error(`neutral/${arch}: no early play`);
}
// rarity buckets used by packs / arena rewards must all be populated.
for (const r of [0, 1, 2, 3]) {
  if (!playable.some((c) => c.rarity === r)) throw new Error(`rarity bucket ${r} is empty`);
}

// ---------- starter deck validation (18 cards, 2-copy limit, legendary 1, hero + neutral only) ----------
const STARTER_DECKS_OUT = {};
for (const [hero, list] of Object.entries(STARTER_DECKS)) {
  const deck = [];
  const counts = {};
  for (const [cardId, n] of list) {
    const card = all.find((c) => c.id === cardId);
    if (!card) throw new Error(`starter deck ${hero}: missing card ${cardId}`);
    if (card.hero !== hero && card.hero !== 'neutral') throw new Error(`starter deck ${hero}: ${cardId} is not ${hero}/neutral`);
    if (!card.collectible || card.token || card.unplayable || !['unit', 'spell', 'gear'].includes(card.type)) throw new Error(`starter deck ${hero}: ${cardId} is not playable`);
    counts[cardId] = (counts[cardId] || 0) + n;
    if (counts[cardId] > (card.rarity === 3 ? 1 : 2)) throw new Error(`starter deck ${hero}: too many copies of ${cardId}`);
    for (let i = 0; i < n; i++) deck.push({ cardId, upgraded: false });
  }
  if (deck.length !== 18) throw new Error(`starter deck ${hero}: expected 18 cards, got ${deck.length}`);
  STARTER_DECKS_OUT[hero] = deck;
}

// ---------- legacy / retired IDs for save migration ----------
const legacy = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8')).cards;
const newIds = new Set(all.map((c) => c.id));
const retired = legacy.filter((c) => !newIds.has(c.id));
const kept = legacy.filter((c) => newIds.has(c.id));
const keptPlayable = kept.filter((c) => ['unit', 'spell', 'gear'].includes(c.type));
const playableByHeroArch = new Map();
for (const c of playable) {
  const k = `${c.hero}/${c.archetype}`;
  if (!playableByHeroArch.has(k)) playableByHeroArch.set(k, []);
  playableByHeroArch.get(k).push(c);
}
function pickReplacement(old) {
  const isCurse = old.type === 'curse';
  const isToken = old.type === 'token' || !!old.token;
  if (isCurse) return 'curse_1';
  if (isToken) return newIds.has(old.id) ? old.id : 'tok_imp';
  const sameArch = (playableByHeroArch.get(`${old.hero}/${old.archetype}`) || []).filter((c) => c.type === old.type);
  const heroPool = playable.filter((c) => c.hero === old.hero && c.type === old.type);
  const sameHero = playable.filter((c) => c.hero === old.hero);
  const pool = sameArch.length ? sameArch : heroPool.length ? heroPool : sameHero.length ? sameHero : playable.filter((c) => c.type === old.type);
  const sorted = [...pool].sort((a, b) => (a.rarity === old.rarity ? 0 : 1) - (b.rarity === old.rarity ? 0 : 1) || Math.abs(a.cost - old.cost) - Math.abs(b.cost - old.cost) || a.id.localeCompare(b.id));
  return sorted[0]?.id || 'neutral_ronin_u07';
}
const CARD_REPLACEMENTS = {};
for (const c of retired) CARD_REPLACEMENTS[c.id] = pickReplacement(c);

// ---------- counts ----------
const countBy = (arr, fn) => arr.reduce((m, c) => { const k = fn(c); m[k] = (m[k] || 0) + 1; return m; }, {});
const byHero = countBy(all, (c) => c.hero);
const byRarity = [0, 0, 0, 0];
for (const c of all) byRarity[c.rarity] = (byRarity[c.rarity] || 0) + 1;
const byType = countBy(all, (c) => c.type);
const byHeroArch = countBy(playable, (c) => `${c.hero}/${c.archetype}`);
const byHeroArchRarity = countBy(playable, (c) => `${c.hero}/${c.archetype}/R${c.rarity}`);
const byHeroArchType = countBy(playable, (c) => `${c.hero}/${c.archetype}/${c.type}`);
const costHist = countBy(playable, (c) => c.cost);
const kwHist = countBy(playable, (c) => (c.keywords || []).length);
const playableRarity = [0, 0, 0, 0];
for (const c of playable) playableRarity[c.rarity]++;
const CARD_COUNTS = {
  total: all.length,
  byHero, byRarity, byType,
  playable: playable.length, tokens: tokens.length, curses: curses.length,
  collectible: all.filter((c) => c.collectible && !c.token).length,
  playableRarity,
  byCost: costHist,
  keywordHistogram: kwHist,
  retired: retired.length,
  kept: kept.length,
};

// ---------- write src/game/cards.js ----------
const header = `// AUTO-GENERATED by scripts/generate-cards.mjs — do not edit by hand.\n// KAMIDAI codex ${CARD_POOL_VERSION}: ${all.length} cards (${playable.length} playable + ${curses.length} curses + ${tokens.length} tokens).\n// Curated pool: 5 heroes × 3 archetypes × 14 + 4 neutral archetypes × 12. Retired legacy IDs are exported for save migration.\n`;
const body = `${header}export const CARD_POOL_VERSION = ${JSON.stringify(CARD_POOL_VERSION)};\nexport const KEYWORDS = ${JSON.stringify(KEYWORDS, null, 1)};\nexport const STATUS_INFO = ${JSON.stringify(STATUS, null, 1)};\nexport const TRIBES = ${JSON.stringify(TRIBES)};\nexport const CARDS = ${JSON.stringify(all)};\nexport const CARD_MAP = Object.fromEntries(CARDS.map(c => [c.id, c]));\nexport const CARD_COUNTS = ${JSON.stringify(CARD_COUNTS, null, 1)};\n// Curated 18-card starter decks for the five heroes (collection seeding + campaign runs).\nexport const STARTER_DECKS = ${JSON.stringify(STARTER_DECKS_OUT)};\n// IDs that existed in the legacy 801-card pool but are not part of the v3.5 pool. Old saves may still\n// reference them (collection / customDecks / arena decks / campaign run decks) — normalize with CARD_REPLACEMENTS.\nexport const RETIRED_CARD_IDS = ${JSON.stringify(retired.map((c) => c.id))};\n// Suggested replacement for every retired ID (same hero+archetype+type when possible).\nexport const CARD_REPLACEMENTS = ${JSON.stringify(CARD_REPLACEMENTS)};\n`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, body, 'utf8');

// ---------- migration artifact for the lead ----------
fs.mkdirSync(path.dirname(MIGRATION_OUT), { recursive: true });
fs.writeFileSync(MIGRATION_OUT, JSON.stringify({
  version: CARD_POOL_VERSION,
  note: 'Retired legacy card IDs and suggested replacements. Generated by scripts/generate-cards.mjs from scripts/legacy-card-ids.json.',
  counts: { legacy: legacy.length, newPool: all.length, kept: kept.length, keptPlayable: keptPlayable.length, retired: retired.length },
  retired: retired.map((c) => ({ id: c.id, name: c.name, hero: c.hero, archetype: c.archetype, type: c.type, rarity: c.rarity, cost: c.cost, replaceWith: CARD_REPLACEMENTS[c.id] })),
}, null, 1), 'utf8');

console.log(JSON.stringify({ total: all.length, playable: playable.length, tokens: tokens.length, curses: curses.length, byHero, byRarity, byType, playableRarity, byCost: costHist, keywordHistogram: kwHist, keptLegacy: kept.length, retiredLegacy: retired.length, keywordViolations: keywordMax.violations.length }, null, 2));
