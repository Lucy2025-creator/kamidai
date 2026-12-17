// @ts-nocheck
import React, { createContext, useContext, useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  HEROES, HERO_LIST, starterDeck, rankedPresetDeck, ARCHETYPE_KEYS, RELICS, ACHIEVEMENTS, ACH_MAP,
  BOTS, BOT_MAP, botDeck, tierFor, TIERS, PACK_COST, PACK_TEN_COST, PACK_CARDS_PER, RARITY_INFO,
  rollPack, makeCampaignEnemy, relicBonus, relicMods, NODE_INFO,
  mulberry,
  ARENA_ENTRY_FEE, ARENA_MAX_WINS, ARENA_MAX_LOSSES, ARENA_DRAFT_SIZE,
  arenaRewardFor, arenaDraftChoices, rollArenaRewardCards, arenaBotLevel,
} from '../game/content.js';
import { CARD_MAP, CARDS, CARD_POOL_VERSION, CARD_REPLACEMENTS } from '../game/cards.js';
import {
  POTIONS, POTION_LIST, POTION_CAPACITY, POTION_RARITIES, normalizePotions, addPotionToRun,
  consumePotionFromRun, normalizeRunPotions,
} from '../game/potions.js';
import {
  newRun, getRunMap, getCampaignChoices, syncCampaignRun, normalizeCampaignRun, migrateCampaignProfile,
  startCampaignBattleNode, applyCampaignBattleResult, claimCampaignReward as claimCampaignRewardPure,
} from '../game/campaign.js';

export { CARDS, CARD_MAP };
export { newRun };
export { POTIONS, POTION_LIST, POTION_CAPACITY, POTION_RARITIES, normalizePotions, addPotionToRun, consumePotionFromRun };

const SAVE_KEY = 'kamidai_save_v3';
const SETTINGS_KEY = 'kamidai_settings_v1';

export const ALL_CARDS = CARDS.filter((c) => c.collectible && !c.token);
export const PACK_POOL = ALL_CARDS.filter((c) => c.type !== 'curse' && !c.unplayable);

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function emptyStats() {
  return {
    totalBattles: 0, totalWins: 0, eliteWins: 0, bossWins: 0, campaignClears: 0, actsCleared: 0, runsStarted: 0,
    cardsPlayed: 0, spellsPlayed: 0, gearsPlayed: 0, cursesPlayed: 0, unitsSummoned: 0, damageDealt: 0, healingDone: 0,
    maxHit: 0, packsOpened: 0, rankedWins: 0, rankedLosses: 0, bestStreak: 0, shardsEarned: 0, maxTier: 1, rankedGames: 0,
    heroWins: {}, heroPlays: {},
  };
}

// Arena run state. Persisted in the profile; `phase` is 'draft' while the player is still picking
// cards, 'ready' once the deck is complete, and 'idle' when no run is active.
export function createArenaState() {
  return {
    active: false, phase: 'idle', heroId: null, entryMode: null, deckSource: null,
    deck: [], wins: 0, losses: 0, seed: 0, pickIndex: 0, startedAt: 0,
    bestWins: 0, runsPlayed: 0, lastResult: null,
  };
}

// Merge an old (possibly pre-arena) save's arena field with defaults and repair broken run state.
export function normalizeArenaState(raw) {
  const base = { ...createArenaState(), ...(raw || {}) };
  base.deck = (Array.isArray(base.deck) ? base.deck : [])
    .map((d) => (typeof d === 'string' ? { cardId: d, upgraded: false } : { cardId: d?.cardId, upgraded: !!d?.upgraded }))
    .filter((d) => CARD_MAP[d.cardId]);
  base.wins = Math.max(0, Math.min(ARENA_MAX_WINS, Number(base.wins) || 0));
  base.losses = Math.max(0, Math.min(ARENA_MAX_LOSSES, Number(base.losses) || 0));
  base.pickIndex = base.deck.length;
  base.bestWins = Math.max(0, Number(base.bestWins) || 0);
  base.runsPlayed = Math.max(0, Number(base.runsPlayed) || 0);
  base.lastResult = base.lastResult || null;
  if (base.active) {
    if (!HEROES[base.heroId]) {
      base.active = false; base.phase = 'idle';
    } else if (base.phase === 'draft') {
      if (base.deck.length >= ARENA_DRAFT_SIZE) base.phase = 'ready';
    } else if (base.phase === 'ready' && base.deck.length) {
      base.phase = 'ready';
    } else {
      base.active = false; base.phase = 'idle';
    }
  } else {
    base.phase = 'idle';
  }
  return base;
}

// ---- v3.5 card-pool migration (801-card pool -> 293-card curated pool) ----
// Old saves may reference retired card IDs in the collection, custom decks, arena/run decks and replays.
// Remap to the suggested replacement when possible, enforce deck rules, and reset only objects that cannot be
// repaired. New saves carry cardPoolVersion === CARD_POOL_VERSION and skip this pass.
function replacementCardId(id) {
  if (!id) return null;
  if (CARD_MAP[id]) return id;
  const repl = CARD_REPLACEMENTS && CARD_REPLACEMENTS[id];
  return repl && CARD_MAP[repl] ? repl : null;
}
function repairDeckForPool(entries, { heroId = null, enforceLimits = true, maxSize = 0 } = {}) {
  const out = [];
  const counts = {};
  for (const raw of (Array.isArray(entries) ? entries : [])) {
    const rec = typeof raw === 'string' ? { cardId: raw, upgraded: false } : { ...(raw || {}) };
    const id = replacementCardId(rec.cardId);
    if (!id) continue;
    const card = CARD_MAP[id];
    if (heroId && !(card.hero === heroId || card.hero === 'neutral')) continue;
    if (enforceLimits) {
      const limit = card.rarity === 3 ? 1 : 2;
      if ((counts[id] || 0) >= limit) continue;
      counts[id] = (counts[id] || 0) + 1;
    }
    out.push({ ...rec, cardId: id });
    if (maxSize && out.length >= maxSize) break;
  }
  return out;
}
export function migrateCardPoolProfile(p) {
  if (!p || typeof p !== 'object') return p;
  if (p.cardPoolVersion === CARD_POOL_VERSION) return p;
  // Collection: remap retired cards to their suggested replacement (duplicates merge).
  if (p.collection && typeof p.collection === 'object') {
    const next = {};
    for (const [id, n] of Object.entries(p.collection)) {
      const count = Number(n) || 0;
      if (count <= 0) continue;
      const mapped = replacementCardId(id);
      if (!mapped) continue;
      next[mapped] = (next[mapped] || 0) + count;
    }
    p.collection = next;
  }
  // Custom decks: map cards, drop off-hero replacements, enforce 2/legend-1; drop decks below the 20-card minimum.
  if (p.customDecks && typeof p.customDecks === 'object') {
    for (const heroId of Object.keys(p.customDecks)) {
      const saved = p.customDecks[heroId];
      if (!saved) continue;
      if (!HEROES[heroId]) { delete p.customDecks[heroId]; continue; }
      const rawCards = Array.isArray(saved.cards) ? saved.cards : [];
      const cards = repairDeckForPool(rawCards, { heroId, enforceLimits: true });
      if (cards.length < 20) delete p.customDecks[heroId];
      else p.customDecks[heroId] = { ...saved, cards };
    }
  }
  // Arena: map active deck; reset a ready run that no longer has a legal deck.
  if (p.arena) {
    const a = { ...p.arena };
    a.deck = repairDeckForPool(a.deck, { heroId: a.heroId || null, enforceLimits: true });
    p.arena = normalizeArenaState(a);
    if (p.arena.active && p.arena.phase === 'ready' && p.arena.deck.length < 20) p.arena = createArenaState();
    if (p.arena.active && p.arena.phase === 'draft' && !p.arena.deck.length && Number(p.arena.pickIndex) > 0) p.arena = createArenaState();
  }
  // Campaign run: campaign decks are not copy-limited; map cards and only reset a run that has become unplayable.
  if (p.campaign && p.campaign.run) {
    const run = p.campaign.run;
    run.deck = repairDeckForPool(run.deck, { heroId: run.heroId, enforceLimits: false });
    if (run.deck.length < 12) p.campaign.run = null;
  }
  // Replay snapshots may contain retired card IDs; old-pool replays are not reinterpreted under the new pool.
  p.replays = [];
  p.cardPoolVersion = CARD_POOL_VERSION;
  return p;
}

// ---- v3.6 campaign inventory: potion bag + relic acquisition metadata ----
// Potions live on `run.potions` (array of potion ids, capacity 3). Relic acquisition order/chapter is tracked in
// `run.relicMeta` by diffing the run's relic list around every store mutation, so the bag view can show where
// each relic came from without touching game/campaign.js.
export function updateRunRelicMeta(run, prevRun = null, now = Date.now()) {
  if (!run || typeof run !== 'object') return run;
  if (!Array.isArray(run.relics)) run.relics = [];
  const prevMeta = run.relicMeta && typeof run.relicMeta === 'object' && !Array.isArray(run.relicMeta) ? run.relicMeta : {};
  const sameRun = !!prevRun && prevRun.id === run.id;
  const prevRelics = new Set(sameRun && Array.isArray(prevRun.relics) ? prevRun.relics : []);
  const meta = {};
  let maxOrder = 0;
  for (const rid of run.relics) { const m = prevMeta[rid]; if (m && typeof m === 'object') maxOrder = Math.max(maxOrder, Number(m.order) || 0); }
  // Keep existing metadata; relics that predate acquisition tracking are labelled legacy (act: null).
  for (const rid of run.relics) {
    const m = prevMeta[rid];
    if (m && typeof m === 'object') {
      const order = Number(m.order) || ++maxOrder;
      if (order > maxOrder) maxOrder = order;
      meta[rid] = { order, act: m.act != null ? Number(m.act) : null, at: m.at != null ? Number(m.at) : null };
    } else if (prevRelics.has(rid)) {
      meta[rid] = { order: ++maxOrder, act: null, at: null };
    }
  }
  // Anything left was acquired by this mutation: record the current chapter and order.
  // If this mutation also advanced the act (boss reward claim adds the relic before actIdx += 1),
  // the relic was earned in the chapter that just ended, i.e. the previous act.
  const newRelicAct = sameRun && prevRun && Number(prevRun.actIdx) !== Number(run.actIdx)
    ? (Number(prevRun.actIdx) || 0) + 1
    : (Number(run.actIdx) || 0) + 1;
  for (const rid of run.relics) {
    if (meta[rid]) continue;
    meta[rid] = { order: ++maxOrder, act: newRelicAct, at: now };
  }
  run.relicMeta = meta;
  return run;
}

// Load-time normalization: legal potion bag, and existing relics treated as legacy (no invented acquisition act).
export function normalizeCampaignRunInventory(run) {
  if (!run || typeof run !== 'object') return run;
  normalizeRunPotions(run);
  updateRunRelicMeta(run, run.id != null ? { id: run.id, relics: (run.relics || []).slice() } : null);
  return run;
}

/** Use a potion from the bag while on the campaign map. Only potions with `outOfBattle` (治疗药) qualify. */
export function usePotionOutOfBattle(run, potionId) {
  if (!run) return { ok: false, error: '没有进行中的远征' };
  if (run.phase !== 'map') return { ok: false, error: '只能在行军地图上使用行囊药品' };
  const p = POTIONS[potionId];
  if (!p) return { ok: false, error: '未知药品' };
  if (!Array.isArray(run.potions) || !run.potions.includes(potionId)) return { ok: false, error: '背包中没有该药品' };
  if (!p.outOfBattle) return { ok: false, error: '该药品只能在战斗中使用' };
  const heal = Number(p.outOfBattle.heal) || 0;
  if (heal <= 0) return { ok: false, error: '该药品只能在战斗中使用' };
  if (run.hp >= run.maxHp) return { ok: false, error: '主将生命已满，无需使用' };
  const actual = Math.min(heal, run.maxHp - run.hp);
  run.hp += actual;
  consumePotionFromRun(run, potionId);
  return { ok: true, healed: actual, message: `恢复 ${actual} 点生命` };
}

export function createInitialProfile() {
  const collection = {};
  for (const h of HERO_LIST) {
    for (const d of starterDeck(h.id)) collection[d.cardId] = (collection[d.cardId] || 0) + 1;
  }
  const bots = Object.fromEntries(BOTS.map((b) => [b.id, b.mmr]));
  return {
    version: 5, name: '无名旅人', title: '初来乍到', titles: ['初来乍到'], jade: 1200, shards: 80, packTickets: 10,
    cardPoolVersion: CARD_POOL_VERSION,
    collection, pity: { epic: 0, legendary: 0, totalOpened: 0 },
    stats: emptyStats(),
    achievements: {},
    ranked: { mmr: 1000, wins: 0, losses: 0, streak: 0, bestStreak: 0, games: 0, bots, season: 1 },
    campaign: { run: null, clears: 0, bestAct: 0, lastSummary: null },
    customDecks: {}, replays: [],
    arena: createArenaState(),
    daily: { lastFreePack: '' },
    settings: { music: 0.45, sfx: 0.7, quality: 'high', speed: 1, showHints: true },
    introSeen: false,
    createdAt: Date.now(),
  };
}

export function getMetrics(profile) {
  const stats = profile.stats || {};
  const coll = profile.collection || {};
  let owned = 0, legends = 0;
  for (const c of ALL_CARDS) if ((coll[c.id] || 0) > 0) { owned++; if (c.rarity === 3) legends++; }
  const heroWins = stats.heroWins || {};
  const heroesWon = HERO_LIST.filter((h) => (heroWins[h.id] || 0) > 0).length;
  return {
    ...emptyStats(), ...stats,
    cardsOwned: owned, legendariesOwned: legends, heroesWon,
    bestStreak: Math.max(stats.bestStreak || 0, profile.ranked?.bestStreak || 0),
    mmr: profile.ranked?.mmr || 1000,
    maxTier: Math.max(stats.maxTier || 0, tierFor(profile.ranked?.mmr || 0).idx),
  };
}

function applyAchievements(profile) {
  const unlocked = [];
  const metrics = getMetrics(profile);
  if (!profile.achievements) profile.achievements = {};
  for (const a of ACHIEVEMENTS) {
    if (profile.achievements[a.id]) continue;
    if ((metrics[a.metric] || 0) >= a.goal) {
      profile.achievements[a.id] = Date.now();
      if (a.reward?.jade) profile.jade += a.reward.jade;
      if (a.reward?.shards) profile.shards += a.reward.shards;
      if (a.reward?.title && !profile.titles.includes(a.reward.title)) profile.titles.push(a.reward.title);
      unlocked.push(a);
    }
  }
  return unlocked;
}

function addCardInPlace(profile, cardId) {
  const card = CARD_MAP[cardId];
  if (!card) return { isNew: false, shards: 0 };
  const coll = profile.collection;
  if (coll[cardId]) {
    coll[cardId] += 1;
    const shards = RARITY_INFO[card.rarity].shards;
    profile.shards = (profile.shards || 0) + shards;
    profile.stats.shardsEarned = (profile.stats.shardsEarned || 0) + shards;
    return { isNew: false, shards };
  }
  coll[cardId] = 1;
  return { isNew: true, shards: 0 };
}

// Campaign is a roguelike: a run always starts from the hero's default starter deck.
// Custom decks are reserved for Ladder, Arena and the AI Lab challenge.
// `newRun` (seeded branching-map campaign) now lives in game/campaign.js and is re-exported above.

// Settles an arena run (12 wins / 3 losses / retirement): computes rewards, applies them to the
// profile (jade, pack tickets, collection cards / duplicate shards) and resets the active run.
function settleArenaRun(draft, reason) {
  const arena = draft.arena || createArenaState();
  const wins = Math.max(0, Math.min(ARENA_MAX_WINS, Number(arena.wins) || 0));
  const losses = Math.max(0, Math.min(ARENA_MAX_LOSSES, Number(arena.losses) || 0));
  const rewardDef = arenaRewardFor(wins);
  const seed = (((((arena.seed || 7) * 7919) ^ (wins * 131 + losses * 17) ^ (Date.now() & 0x7fffffff)) >>> 0) || 1);
  const rng = mulberry(seed);
  const cardIds = rewardDef.cardMins.length ? rollArenaRewardCards(rng, rewardDef.cardMins) : [];
  const cards = [];
  for (const id of cardIds) {
    const r = addCardInPlace(draft, id);
    cards.push({ cardId: id, isNew: r.isNew, shards: r.shards });
  }
  if (rewardDef.jade > 0) draft.jade += rewardDef.jade;
  if (rewardDef.packs > 0) draft.packTickets += rewardDef.packs;
  const lastResult = {
    wins, losses, reason, heroId: arena.heroId, entryMode: arena.entryMode,
    rewards: { jade: rewardDef.jade, packs: rewardDef.packs, cards },
    at: Date.now(),
  };
  draft.arena = {
    ...createArenaState(),
    bestWins: Math.max(arena.bestWins || 0, wins),
    runsPlayed: (arena.runsPlayed || 0) + 1,
    lastResult,
  };
  return lastResult;
}

// Builds the launch payload for the next arena match. Opponent level and deck quality scale with wins.
// Exported so the launch construction can be tested without rendering.
export function buildArenaLaunch(prof) {
  const arena = prof?.arena;
  if (!arena?.active || arena.phase !== 'ready' || !HEROES[arena.heroId]) return null;
  const deck = (arena.deck || [])
    .map((d) => (typeof d === 'string' ? { cardId: d, upgraded: false } : { cardId: d.cardId, upgraded: !!d.upgraded }))
    .filter((d) => CARD_MAP[d.cardId]);
  if (!deck.length) return null;
  const heroId = arena.heroId;
  const wins = Number(arena.wins) || 0;
  const losses = Number(arena.losses) || 0;
  const botLevel = arenaBotLevel(wins);
  const pool = BOTS.filter((b) => b.level === botLevel);
  const rng = mulberry((((arena.seed || 1) + wins * 131 + losses * 977 + 23) >>> 0) || 1);
  const bot = pool.length ? pool[Math.floor(rng() * pool.length)] : BOTS[BOTS.length - 1];
  const enemyDeck = botDeck(bot, 24);
  const entryMode = arena.entryMode === 'draft' ? 'draft' : 'custom';
  return {
    mode: 'arena', heroId,
    player: { heroId, leaderName: HEROES[heroId].name, deck, hp: 36, maxHp: 36, mods: [], relics: [] },
    enemy: {
      heroId: bot.hero === 'neutral' ? 'onmyo' : bot.hero, leaderName: bot.name, title: bot.title, glyph: bot.glyph, color: bot.color,
      deck: enemyDeck, hp: 36, maxHp: 36, mods: [], botLevel: bot.level, profile: bot,
    },
    meta: {
      mode: 'arena', label: `竞技场 · 第 ${wins + losses + 1} 场`, botId: bot.id, aiLevel: bot.level,
      seed: (Date.now() % 99991) + 3, deckSource: entryMode === 'draft' ? 'draft' : (arena.deckSource || 'custom'),
      wins, losses, entryMode, arenaHeroId: heroId,
    },
  };
}

// Chooses the deck for the AI Lab "神域挑战" (direct challenge). An explicit saved custom deck is used
// only when requested ('__custom' or a deckOverride); a selected archetype always uses that preset.
// Exported so the selection rules can be tested without rendering.
export function chooseChallengeDeck(prof, heroId, opts = {}) {
  const archKeys = ARCHETYPE_KEYS[heroId] || [];
  const saved = prof?.customDecks?.[heroId]?.cards;
  const archKey = archKeys.includes(opts.archKey) ? opts.archKey : archKeys[0];
  let playerDeck; let deckSource;
  if (Array.isArray(opts.deckOverride) && opts.deckOverride.length) { playerDeck = opts.deckOverride; deckSource = 'custom'; }
  else if ((opts.archKey === '__custom' || opts.deckMode === 'custom') && Array.isArray(saved) && saved.length) { playerDeck = saved; deckSource = 'custom'; }
  else if (opts.archKey && archKeys.includes(opts.archKey)) { playerDeck = rankedPresetDeck(heroId, opts.archKey); deckSource = 'preset'; }
  else if (Array.isArray(saved) && saved.length) { playerDeck = saved; deckSource = 'custom'; }
  else { playerDeck = rankedPresetDeck(heroId, archKey); deckSource = 'preset'; }
  return { playerDeck, deckSource, archKey };
}

// ---- pure arena transitions (operate on a mutable profile draft; exported for logic tests) ----
export function arenaStartDraft(profile, heroId) {
  const arena = profile.arena || createArenaState();
  if (arena.active) return { ok: false, error: '已有进行中的竞技场' };
  if (!HEROES[heroId]) return { ok: false, error: '未知角色' };
  if (profile.jade < ARENA_ENTRY_FEE) return { ok: false, error: `灵玉不足（入场费 ${ARENA_ENTRY_FEE}）` };
  profile.jade -= ARENA_ENTRY_FEE;
  const seed = ((Date.now() % 999983) + 17) >>> 0;
  profile.arena = {
    ...createArenaState(),
    active: true, phase: 'draft', heroId, entryMode: 'draft', deckSource: 'draft',
    deck: [], pickIndex: 0, seed, wins: 0, losses: 0, startedAt: Date.now(),
    bestWins: arena.bestWins || 0, runsPlayed: arena.runsPlayed || 0, lastResult: null,
  };
  return { ok: true, choices: arenaDraftChoices(heroId, seed, 0, []) };
}

export function arenaPickCard(profile, cardId) {
  const arena = profile.arena;
  if (!arena?.active || arena.phase !== 'draft') return { ok: false, error: '当前不在征召阶段' };
  if (arena.deck.length >= ARENA_DRAFT_SIZE) return { ok: false, error: '征召已完成' };
  const choices = arenaDraftChoices(arena.heroId, arena.seed, arena.pickIndex, arena.deck);
  if (!choices.includes(cardId)) return { ok: false, error: '该卡牌不在本次征召选项内' };
  arena.deck.push({ cardId, upgraded: false });
  arena.pickIndex = arena.deck.length;
  if (arena.deck.length >= ARENA_DRAFT_SIZE) arena.phase = 'ready';
  return { ok: true, deckCount: arena.deck.length, phase: arena.phase, choices: arena.phase === 'draft' ? arenaDraftChoices(arena.heroId, arena.seed, arena.pickIndex, arena.deck) : [] };
}

export function arenaStartCustom(profile, opts = {}) {
  const arena = profile.arena || createArenaState();
  if (arena.active) return { ok: false, error: '已有进行中的竞技场' };
  const heroId = opts.heroId;
  if (!HEROES[heroId]) return { ok: false, error: '未知角色' };
  if (profile.jade < ARENA_ENTRY_FEE) return { ok: false, error: `灵玉不足（入场费 ${ARENA_ENTRY_FEE}）` };
  const keys = ARCHETYPE_KEYS[heroId] || [];
  const archKey = keys.includes(opts.archKey) ? opts.archKey : keys[0];
  const saved = profile.customDecks?.[heroId]?.cards;
  let rawCards; let deckSource = 'preset';
  if (Array.isArray(opts.deckOverride) && opts.deckOverride.length) {
    rawCards = opts.deckOverride;
    deckSource = opts.deckSource === 'preset' ? 'preset' : 'custom';
  } else if (Array.isArray(saved) && saved.length) {
    rawCards = saved; deckSource = 'custom';
  } else {
    rawCards = rankedPresetDeck(heroId, archKey);
  }
  const deck = (rawCards || [])
    .map((d) => ({ cardId: typeof d === 'string' ? d : d.cardId, upgraded: !!(typeof d === 'object' && d.upgraded) }))
    .filter((d) => { const c = CARD_MAP[d.cardId]; return c && (c.hero === heroId || c.hero === 'neutral'); });
  if (deck.length < 20 || deck.length > 30) return { ok: false, error: '牌组需要 20–30 张本角色或中立可用卡牌' };
  profile.jade -= ARENA_ENTRY_FEE;
  profile.arena = {
    ...createArenaState(),
    active: true, phase: 'ready', heroId, entryMode: 'custom', deckSource, deck,
    pickIndex: deck.length, seed: ((Date.now() % 999983) + 17) >>> 0, wins: 0, losses: 0, startedAt: Date.now(),
    bestWins: arena.bestWins || 0, runsPlayed: arena.runsPlayed || 0, lastResult: null,
  };
  return { ok: true, deckSource, count: deck.length };
}

export function arenaApplyResult(profile, win) {
  const arena = profile.arena;
  if (!arena?.active) return { ok: false, error: '没有进行中的竞技场' };
  if (win) arena.wins = Math.min(ARENA_MAX_WINS, (arena.wins || 0) + 1);
  else arena.losses = Math.min(ARENA_MAX_LOSSES, (arena.losses || 0) + 1);
  const wins = arena.wins || 0;
  const losses = arena.losses || 0;
  let ended = false; let reason = null; let settled = null;
  if (wins >= ARENA_MAX_WINS) { ended = true; reason = 'wins'; }
  else if (losses >= ARENA_MAX_LOSSES) { ended = true; reason = 'losses'; }
  if (ended) settled = settleArenaRun(profile, reason);
  return {
    ok: true, win: !!win, wins, losses, ended, reason,
    rewards: settled?.rewards || null, jadeGained: settled?.rewards?.jade || 0,
  };
}

export function arenaRetire(profile) {
  if (!profile.arena?.active) return null;
  return settleArenaRun(profile, 'retire');
}

const GameContext = createContext(null);

export function useGame() {
  const ctx = useContext(GameContext);
  if (!ctx) throw new Error('useGame must be used inside GameProvider');
  return ctx;
}

export function GameProvider({ children }) {
  const [profile, setProfile] = useState(() => {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        const rawVersion = p && Number(p.version);
        // Accept v2..v5 saves (plus unversioned/very old saves that still carry a collection). Legacy campaign runs
        // (floor-pattern based, v2/v3/v4) are reset by migrateCampaignProfile; collection, currencies, achievements,
        // ranked, etc. are preserved.
        const knownSave = p && typeof p === 'object' && (
          (rawVersion >= 2 && rawVersion <= 5) ||
          (p.collection && (p.jade != null || p.shards != null || p.campaign))
        );
        if (knownSave) {
          if (!rawVersion || rawVersion <= 2) {
            // pre-v3 save: bring it into the v4 shape, then migration resets only the old campaign run.
            p.version = 4;
            if (p.campaign) p.campaign.run = null;
            p.customDecks = p.customDecks || {};
            p.replays = p.replays || [];
          } else if (rawVersion === 3) {
            // v3 -> v4: campaign rules changed (energy, lanes, route verification); start old runs fresh.
            p.version = 4;
            if (p.campaign) p.campaign.run = null;
            p.customDecks = p.customDecks || {};
            p.replays = [];
          }
          // v4 -> v5: seeded branching maps replace FLOOR_PATTERNS; active floor-based runs are reset, progress kept.
          migrateCampaignProfile(p);
          p.stats = { ...emptyStats(), ...(p.stats || {}), heroWins: { ...(p.stats?.heroWins || {}) }, heroPlays: { ...(p.stats?.heroPlays || {}) } };
          p.ranked = { ...createInitialProfile().ranked, ...(p.ranked || {}) };
          p.settings = { ...createInitialProfile().settings, ...(p.settings || {}) };
          p.customDecks = p.customDecks || {};
          p.replays = p.replays || [];
          p.arena = normalizeArenaState(p.arena);
          p.campaign = { run: null, clears: 0, bestAct: 0, lastSummary: null, ...(p.campaign || {}) };
          if (p.campaign.run) p.campaign.run = normalizeCampaignRun(p.campaign.run);
          // v3.5: the active card pool shrank from 801 to 293 cards; remap retired cards before first use.
          migrateCardPoolProfile(p);
          // v3.6: keep the potion bag + relic acquisition metadata when loading a saved run.
          if (p.campaign && p.campaign.run) normalizeCampaignRunInventory(p.campaign.run);
          return p;
        }
      }
    } catch (e) { console.warn('load save failed', e); }
    const p = createInitialProfile();
    // pre-unlock zero-progress things
    return p;
  });
  const [screen, setScreen] = useState('home');
  const [navParams, setNavParams] = useState(null);
  const [battle, setBattle] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [soundOn, setSoundOn] = useState(true);
  const toastId = useRef(0);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const battleRef = useRef(null);
  battleRef.current = battle;

  useEffect(() => {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(profile)); } catch (e) { /* ignore quota */ }
  }, [profile]);

  const pushToast = useCallback((message, kind = 'info', extra = {}) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-4), { id, message, kind, ...extra }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'ach' ? 5200 : 3200);
  }, []);

  // Mutate a draft of the profile; achievements are checked afterwards and unlocked toasts are emitted.
  const mutate = useCallback((fn, opts = {}) => {
    const prevProfile = profileRef.current;
    const prevRun = prevProfile?.campaign?.run || null;
    const draft = structuredClone(prevProfile);
    const result = fn(draft);
    // Keep the seeded-map campaign position/derived fields consistent after every mutation.
    if (draft.campaign && draft.campaign.run) {
      try { syncCampaignRun(draft.campaign.run); } catch (e) { console.warn('campaign sync failed', e); }
      try {
        // v3.6: legal potion bag (capacity 3) + record newly acquired relics (order + chapter).
        normalizeRunPotions(draft.campaign.run);
        updateRunRelicMeta(draft.campaign.run, prevRun);
      } catch (e) { console.warn('campaign inventory sync failed', e); }
    }
    const unlocked = applyAchievements(draft);
    profileRef.current = draft;
    setProfile(draft);
    // unlock notifications are deferred so they stack after mutation commits
    if (!opts.silent && unlocked.length) {
      setTimeout(() => {
        for (const a of unlocked) pushToast(`成就达成 · ${a.name}`, 'ach', { sub: a.desc, reward: a.reward?.jade ? `+${a.reward.jade} 灵玉` : '', glyph: a.glyph });
      }, 60);
    }
    return result;
  }, [pushToast]);

  const nav = useCallback((next, params = null) => {
    setNavParams(params);
    setScreen(next);
    try { window.scrollTo(0, 0); } catch (e) {}
  }, []);

  // ---------- packs ----------
  const openOnePack = useCallback((opts = {}) => {
    // returns {results, payment} or null if cannot pay
    let out = null;
    mutate((draft) => {
      const daily = todayStr();
      if (opts.payment === 'free') {
        if (draft.daily.lastFreePack === daily) { out = { error: '今日免费卡包已领取' }; return; }
        draft.daily.lastFreePack = daily;
      } else if (opts.payment === 'ticket') {
        if (draft.packTickets <= 0) { out = { error: '没有可用的卡包券' }; return; }
        draft.packTickets -= 1;
      } else if (opts.payment === 'jade') {
        const cost = opts.count === 10 ? PACK_TEN_COST : PACK_COST;
        if (draft.jade < cost) { out = { error: '灵玉不足' }; return; }
        draft.jade -= cost;
      }
      const packs = opts.count === 10 && opts.payment !== 'ticket' ? 10 : 1;
      const rng = mulberry(((Date.now() ^ (draft.pity.totalOpened * 7919 + draft.jade * 13)) >>> 0) + 7);
      const allResults = [];
      for (let p = 0; p < packs; p++) {
        // pity guarantees
        let minRarity = null;
        if (draft.pity.legendary >= 19) minRarity = 3; else if (draft.pity.epic >= 4) minRarity = 2;
        let cardIds = rollPack(null, rng, { hero: opts.hero || null, minRarity });
        let hasLegend = cardIds.some((id) => CARD_MAP[id].rarity === 3);
        let hasEpic = cardIds.some((id) => CARD_MAP[id].rarity >= 2);
        if (!hasLegend && draft.pity.legendary >= 19) { /* fallback: replace last card with random legendary */
          const legends = PACK_POOL.filter((c) => c.rarity === 3);
          cardIds[cardIds.length - 1] = legends[Math.floor(rng() * legends.length)].id; hasLegend = true; hasEpic = true;
        }
        if (!hasEpic && draft.pity.epic >= 4) {
          const epics = PACK_POOL.filter((c) => c.rarity === 2);
          cardIds[cardIds.length - 1] = epics[Math.floor(rng() * epics.length)].id; hasEpic = true;
        }
        draft.pity.epic = hasEpic ? 0 : draft.pity.epic + 1;
        draft.pity.legendary = hasLegend ? 0 : draft.pity.legendary + 1;
        draft.pity.totalOpened += 1;
        draft.stats.packsOpened += 1;
        const results = cardIds.map((id) => {
          const r = addCardInPlace(draft, id);
          return { cardId: id, isNew: r.isNew, shards: r.shards };
        });
        allResults.push(results);
      }
      out = { packs: allResults, payment: opts.payment, count: packs };
    }, { silent: false });
    if (out?.error) pushToast(out.error, 'warn');
    return out;
  }, [mutate, pushToast]);

  const craftCard = useCallback((cardId, upgraded = false) => {
    let res = { ok: false };
    mutate((draft) => {
      const card = CARD_MAP[cardId];
      if (!card) { res = { ok: false, error: '未知卡牌' }; return; }
      if (draft.collection[cardId]) { res = { ok: false, error: '已拥有该卡牌' }; return; }
      const cost = RARITY_INFO[card.rarity].craft;
      if (draft.shards < cost) { res = { ok: false, error: '星屑不足' }; return; }
      draft.shards -= cost;
      draft.collection[cardId] = 1;
      res = { ok: true, card, cost };
    });
    if (!res.ok) pushToast(res.error, 'warn');
    else pushToast(`合成成功 · ${res.card.name}`, 'good', { glyph: '合' });
    return res;
  }, [mutate, pushToast]);

  // ---------- campaign ----------
  const beginCampaign = useCallback((heroId, deckOverride = null, seedText = null) => {
    // Roguelike campaign rule: a run always starts from the hero's default starter deck.
    // deckOverride is deliberately ignored here (custom decks are for Ladder / Arena / AI Lab).
    // seedText: optional player-entered / rerolled map seed (empty → random). Same seed + act → same map.
    let seed = seedText;
    if (seed == null && deckOverride && typeof deckOverride === 'object' && !Array.isArray(deckOverride) && deckOverride.seed != null) seed = deckOverride.seed;
    let started = false;
    mutate((draft) => {
      const run = newRun(heroId, seed);
      if (!run) return;
      draft.campaign.run = run;
      draft.stats.runsStarted += 1;
      draft.stats.heroPlays[heroId] = (draft.stats.heroPlays[heroId] || 0) + 1;
      started = true;
    });
    if (started) nav('map');
  }, [mutate, nav]);

  const abandonRun = useCallback(() => {
    mutate((draft) => { draft.campaign.run = null; }, { silent: true });
    nav('home');
  }, [mutate, nav]);

  const startCampaignBattle = useCallback((node) => {
    const run = profileRef.current.campaign.run;
    if (!run) return;
    if (run.phase !== 'map') return;
    const map = getRunMap(run);
    const choices = getCampaignChoices(run, map);
    let picked = node && node.id ? choices.find((n) => n.id === node.id) : null;
    if (!picked && node) picked = choices.find((n) => n.type === node.type && (node.row == null || n.row === node.row)) || null;
    if (!picked || !['battle', 'elite', 'boss'].includes(picked.type)) return;
    const label = (node && node.label) || NODE_INFO[picked.type].name;
    const enemy = makeCampaignEnemy(run.actIdx, picked.row, picked.type, run.seed, { ease: run.ease || 0 });
    const hero = HEROES[run.heroId];
    const bonus = relicBonus(run.relics);
    const launch = {
      mode: 'campaign',
      heroId: run.heroId,
      player: {
        heroId: run.heroId, leaderName: hero.name, deck: run.deck, hp: run.hp, maxHp: run.maxHp,
        mods: relicMods(run.relics), relics: run.relics, potions: normalizePotions(run.potions),
      },
      enemy: {
        heroId: enemy.heroId, leaderName: enemy.profile.name, title: enemy.profile.title, glyph: enemy.profile.glyph, color: enemy.profile.color,
        deck: enemy.deck, hp: enemy.hp, maxHp: enemy.hp, mods: enemy.mods, botLevel: enemy.botLevel,
        profile: enemy.profile,
      },
      meta: {
        nodeType: picked.type, label, actIdx: run.actIdx, floorIdx: picked.row,
        // Battle seed formula must stay identical to route.js simulateCampaignBattle so a verified route is real.
        rewardJade: enemy.rewardJade, bonusJade: bonus.bonusJade, seed: run.seed + picked.row * 131 + run.actIdx * 977, ease: run.ease || 0,
        node: { id: picked.id, row: picked.row, col: picked.col, type: picked.type, label },
      },
    };
    mutate((draft) => {
      const r = draft.campaign.run; if (!r) return;
      startCampaignBattleNode(r, picked.id);
      draft.stats.heroPlays[run.heroId] = (draft.stats.heroPlays[run.heroId] || 0);
    }, { silent: true });
    setBattle(launch);
    nav('battle', { launch });
  }, [mutate, nav]);

  const findRankedOpponent = useCallback((ranked, heroId) => {
    const mmr = ranked.mmr;
    const sorted = BOTS.map((b) => ({ ...b, curMmr: ranked.bots[b.id] ?? b.mmr })).sort((a, b) => Math.abs(a.curMmr - mmr) - Math.abs(b.curMmr - mmr));
    // pick among the 4 closest, deterministic-ish with slight randomness; prefer not the max-level bot unless close
    const pool = sorted.slice(0, 4);
    // avoid exact repeated opponent by using games count
    const bot = pool[ranked.games % pool.length];
    return bot;
  }, []);

  const startRankedBattle = useCallback((heroId, archKey, deckOverride = null) => {
    const bot = findRankedOpponent(profileRef.current.ranked, heroId);
    const saved = profileRef.current.customDecks?.[heroId];
    let playerDeck;
    if (Array.isArray(deckOverride) && deckOverride.length) playerDeck = deckOverride;
    else playerDeck = rankedPresetDeck(heroId, archKey);
    const enemyDeck = botDeck(bot, 24);
    const launch = {
      mode: 'ranked', heroId,
      player: { heroId, leaderName: HEROES[heroId].name, deck: playerDeck, hp: 36, maxHp: 36, mods: [], relics: [] },
      enemy: {
        heroId: bot.hero === 'neutral' ? 'onmyo' : bot.hero, leaderName: bot.name, title: bot.title, glyph: bot.glyph, color: bot.color,
        deck: enemyDeck, hp: 36, maxHp: 36, mods: [], botLevel: bot.level, profile: bot,
      },
      meta: { mode: 'ranked', botId: bot.id, archKey, aiLevel: bot.level, label: '天梯对决', seed: (Date.now() % 99991) + 3, deckSource: Array.isArray(deckOverride) && deckOverride.length ? 'custom' : 'preset' },
    };
    setBattle(launch);
    nav('battle', { launch });
  }, [findRankedOpponent, nav]);

  // Direct casual challenge from the AI Lab: a Lv.5 "KamiNet · 神域" bot, same 36 HP / 24-card rules as ranked,
  // but NO ranked/MMR stake. Uses the player's last-used hero + saved custom deck (or the given/selected ones).
  const startKamiChallenge = useCallback((opts = {}) => {
    const prof = profileRef.current;
    const lastHero = prof.campaign?.lastHero;
    const heroId = opts.heroId && HEROES[opts.heroId] ? opts.heroId : (lastHero && HEROES[lastHero] ? lastHero : 'blade');
    const archKeys = ARCHETYPE_KEYS[heroId] || [];
    const archKey = archKeys.includes(opts.archKey) ? opts.archKey : archKeys[0];
    const lv5Bots = BOTS.filter((b) => b.level >= 5);
    const requested = opts.botId ? BOT_MAP[opts.botId] : null;
    const bot = requested && requested.level >= 5 ? requested
      : (lv5Bots.length ? lv5Bots[Math.floor(Math.random() * lv5Bots.length)] : BOTS[BOTS.length - 1]);
    const picked = chooseChallengeDeck(prof, heroId, opts);
    const playerDeck = picked.playerDeck; const deckSource = picked.deckSource;
    const enemyDeck = botDeck(bot, 24);
    const launch = {
      mode: 'challenge', heroId,
      player: { heroId, leaderName: HEROES[heroId].name, deck: playerDeck, hp: 36, maxHp: 36, mods: [], relics: [] },
      enemy: {
        heroId: bot.hero === 'neutral' ? 'onmyo' : bot.hero, leaderName: bot.name, title: bot.title, glyph: bot.glyph, color: bot.color,
        deck: enemyDeck, hp: 36, maxHp: 36, mods: [], botLevel: bot.level, profile: bot,
      },
      meta: { mode: 'challenge', botId: bot.id, archKey, aiLevel: bot.level, label: 'KamiNet·神域 直接挑战', seed: (Date.now() % 99991) + 3, deckSource, casual: true },
    };
    setBattle(launch);
    nav('battle', { launch });
  }, [nav]);

  // ---------- arena ----------
  // Entry A: 征召模式 — pay the fee once, then draft 24 cards by picking 1 of 3 repeatedly.
  const beginArenaDraft = useCallback((heroId) => {
    let res = { ok: false };
    mutate((draft) => { res = arenaStartDraft(draft, heroId); });
    if (!res.ok) pushToast(res.error, 'warn');
    return res;
  }, [mutate, pushToast]);

  const arenaDraftPick = useCallback((cardId) => {
    let res = { ok: false };
    mutate((draft) => { res = arenaPickCard(draft, cardId); }, { silent: true });
    if (!res.ok) pushToast(res.error, 'warn');
    return res;
  }, [mutate, pushToast]);

  // Entry B: 自选牌组 — a saved custom deck, or a 24-card archetype preset, paying the same fee.
  const beginArenaCustom = useCallback((opts = {}) => {
    let res = { ok: false };
    mutate((draft) => { res = arenaStartCustom(draft, opts); });
    if (!res.ok) pushToast(res.error, 'warn');
    return res;
  }, [mutate, pushToast]);

  const startArenaBattle = useCallback(() => {
    const launch = buildArenaLaunch(profileRef.current);
    if (!launch) { pushToast('没有可出战的竞技场牌组', 'warn'); return; }
    setBattle(launch);
    nav('battle', { launch });
  }, [nav, pushToast]);

  // Retirement / forfeit: settle the run with the current record (also used to abandon a draft).
  const retireArena = useCallback(() => {
    let result = null;
    mutate((draft) => { result = arenaRetire(draft); });
    if (result) pushToast('竞技场已退役，奖励已入账', 'info');
    return result;
  }, [mutate, pushToast]);

  const clearArenaResult = useCallback(() => {
    mutate((draft) => { if (draft.arena) draft.arena.lastResult = null; }, { silent: true });
  }, [mutate]);

  // Called by BattleScreen right after a battle ends. Updates stats/currencies/run; returns an outcome object for the overlay.
  const applyBattleResult = useCallback((result) => {
    let outcome = null;
    mutate((draft) => {
      const launch = battleRef.current;
      const stats = draft.stats;
      const mode = launch?.mode || result.mode || 'campaign';
      const win = result.winner === 'player';
      stats.totalBattles += 1;
      if (win) {
        stats.totalWins += 1;
        const hid = launch?.heroId;
        if (hid) stats.heroWins[hid] = (stats.heroWins[hid] || 0) + 1;
      }
      if (result.stats) {
        for (const k of ['cardsPlayed', 'spellsPlayed', 'gearsPlayed', 'cursesPlayed', 'unitsSummoned', 'damageDealt', 'healingDone']) {
          stats[k] = (stats[k] || 0) + (result.stats[k] || 0);
        }
        stats.maxHit = Math.max(stats.maxHit || 0, result.stats.maxHit || 0);
      }
      let jadeGained = 0;
      if (mode === 'campaign') {
        const run = draft.campaign.run;
        if (!run) { outcome = { error: '没有进行中的远征' }; return; }
        const meta = launch.meta;
        // Seeded-map transitions (history, pending rewards, hp, jade, stats) live in game/campaign.js.
        outcome = applyCampaignBattleResult(draft, {
          meta, win, playerHp: result.playerHp, now: Date.now(),
        });
        if (outcome && !outcome.error) jadeGained = outcome.jadeGained || 0;
      } else if (mode === 'challenge') {
        // Casual direct challenge: no MMR / ranked record / jade / ladder drift. Only the generic battle counters
        // above (totalBattles, totalWins, heroWins, cardsPlayed, ...) are updated; ranked state is untouched.
        const enemyName = launch?.enemy?.leaderName || 'KamiNet·神域';
        outcome = { mode, win, jadeGained: 0, casual: true, noRank: true, challenge: true, botName: enemyName, aiLevel: launch?.enemy?.botLevel || 5 };
      } else if (mode === 'arena') {
        // Arena: only wins/losses and the run itself change. No MMR, no ranked record, no ladder drift.
        // Jade changes only via the entry fee (deducted when starting) and the end-of-run rewards.
        const r = arenaApplyResult(draft, win);
        if (!r.ok) { outcome = { mode, win, error: r.error, jadeGained: 0 }; result.stats = null; return; }
        outcome = {
          mode, win, jadeGained: r.jadeGained,
          arena: true, arenaWins: r.wins, arenaLosses: r.losses, arenaEnded: r.ended, arenaReason: r.reason,
          arenaRewards: r.rewards,
          botName: launch?.enemy?.leaderName || null,
          aiLevel: launch?.enemy?.botLevel || launch?.meta?.aiLevel || null,
        };
      } else {
        // ranked
        const rk = draft.ranked;
        const botId = launch?.meta?.botId;
        const bot = BOT_MAP[botId];
        const botMmr = rk.bots[botId] ?? bot?.mmr ?? 1000;
        const before = rk.mmr;
        const expected = 1 / (1 + Math.pow(10, (botMmr - before) / 400));
        const K = 38;
        let delta = Math.round(K * ((win ? 1 : 0) - expected));
        if (win) delta = Math.max(10, delta); else delta = Math.min(-8, delta);
        const after = Math.max(0, before + delta);
        rk.mmr = after;
        rk.bots[botId] = Math.max(0, botMmr - (win ? Math.round(delta * 0.7) : -Math.round(delta * 0.6)));
        // simulate background ladder drift deterministic per game count
        rk.games += 1;
        const drift = mulberry((rk.games * 7919 + (botId?.length || 3) * 131) >>> 0);
        for (const b of BOTS) {
          if (b.id === botId) continue;
          const cur = rk.bots[b.id] ?? b.mmr;
          rk.bots[b.id] = Math.max(500, Math.min(2800, cur + Math.round((drift() - 0.48) * 12)));
        }
        if (win) {
          rk.wins += 1; stats.rankedWins += 1; rk.streak = Math.max(1, rk.streak + 1);
          rk.bestStreak = Math.max(rk.bestStreak || 0, rk.streak); stats.bestStreak = Math.max(stats.bestStreak || 0, rk.streak);
        } else {
          rk.losses += 1; stats.rankedLosses += 1; rk.streak = 0;
        }
        jadeGained = win ? 85 : 20;
        draft.jade += jadeGained;
        if (result.stats) stats.maxHit = Math.max(stats.maxHit || 0, result.stats.maxHit || 0);
        const tierBefore = tierFor(before), tierAfter = tierFor(after);
        stats.maxTier = Math.max(stats.maxTier || 0, tierAfter.idx);
        outcome = { mode, win, jadeGained, mmrBefore: before, mmrAfter: after, mmrDelta: delta, botName: bot?.name, botMmr, tierBefore, tierAfter, streak: rk.streak };
      }
      result.stats = null;
    });
    return outcome;
  }, [mutate]);

  const leaveBattle = useCallback((outcome) => {
    const launch = battleRef.current;
    const mode = outcome?.mode || launch?.mode || 'campaign';
    setBattle(null);
    if (mode === 'campaign') {
      if (outcome?.win) {
        nav('map');
      } else {
        mutate((draft) => { if (draft.campaign.run && draft.campaign.run.phase === 'defeat') draft.campaign.run = null; }, { silent: true });
        nav('home');
      }
    } else if (mode === 'challenge') {
      nav('ailab');
    } else if (mode === 'arena') {
      nav('arena');
    } else {
      nav('ladder');
    }
  }, [mutate, nav]);

  // campaign: claim reward overlay (card optional) and advance to the next seeded map / act
  const claimCampaignReward = useCallback((cardId) => {
    let summary = null;
    mutate((draft) => {
      summary = claimCampaignRewardPure(draft, cardId);
    });
    return summary;
  }, [mutate]);

  // remove the finished victorious run after the victory modal is dismissed
  const finishCampaignRun = useCallback(() => {
    mutate((draft) => {
      const run = draft.campaign.run;
      if (run && run.phase === 'victory') {
        draft.campaign.lastSummary = { victory: true, heroId: run.heroId, actIdx: 2, at: Date.now() };
        draft.campaign.run = null;
      }
    }, { silent: false });
    nav('home');
  }, [mutate, nav]);

  // ---------- campaign potions (v3.6) ----------
  // Battle integration: after applyPotion(state, 'player', id) succeeds, call consumeCampaignPotion(id) once.
  const consumeCampaignPotion = useCallback((potionId) => {
    let res = { ok: false, error: '没有进行中的远征' };
    mutate((draft) => {
      res = consumePotionFromRun(draft.campaign.run, potionId);
    }, { silent: true });
    return res;
  }, [mutate]);

  // Out-of-battle use from the bag (only 治疗药 right now; other potions are battle-only).
  const useCampaignPotion = useCallback((potionId) => {
    let res = { ok: false, error: '无法使用该药品' };
    mutate((draft) => {
      res = usePotionOutOfBattle(draft.campaign.run, potionId);
    }, { silent: true });
    return res;
  }, [mutate]);

  const discardCampaignPotion = useCallback((potionId) => {
    let res = { ok: false, error: '背包中没有该药品' };
    mutate((draft) => {
      const run = draft.campaign.run;
      if (!run) { res = { ok: false, error: '没有进行中的远征' }; return; }
      if (run.phase !== 'map') { res = { ok: false, error: '只能在行军地图上整理行囊' }; return; }
      res = consumePotionFromRun(run, potionId);
    }, { silent: true });
    return res;
  }, [mutate]);

  // Grant a potion to the run bag (capacity 3); events usually resolve this inside game/content.js instead.
  const addCampaignPotion = useCallback((potionId) => {
    let res = { ok: false, error: '没有进行中的远征' };
    mutate((draft) => {
      res = addPotionToRun(draft.campaign.run, potionId);
    }, { silent: true });
    return res;
  }, [mutate]);

  const selectTitle = useCallback((title) => {
    mutate((draft) => { if (draft.titles.includes(title)) draft.title = title; }, { silent: true });
  }, [mutate]);

  const updateSettings = useCallback((patch) => {
    mutate((draft) => { draft.settings = { ...draft.settings, ...patch }; }, { silent: true });
  }, [mutate]);

  const resetProfile = useCallback(() => {
    const p = createInitialProfile();
    profileRef.current = p;
    setProfile(p);
    nav('home');
    pushToast('存档已重置', 'info');
  }, [nav, pushToast]);

  // ---------- custom decks ----------
  const saveCustomDeck = useCallback((heroId, cards) => {
    let error = null;
    mutate((draft) => {
      const clean = (cards || []).map((c) => ({ cardId: typeof c === 'string' ? c : c.cardId, upgraded: !!(typeof c === 'object' && c.upgraded) }));
      if (clean.length < 20 || clean.length > 30) { error = '自定义牌组需要 20–30 张牌'; return; }
      const counts = {};
      for (const d of clean) {
        const c = CARD_MAP[d.cardId];
        if (!c || !c.collectible || c.token || c.unplayable || !['unit', 'spell', 'gear'].includes(c.type) || !(c.hero === heroId || c.hero === 'neutral')) { error = '牌组里有不可用的卡牌'; return; }
        counts[d.cardId] = (counts[d.cardId] || 0) + 1;
        if (counts[d.cardId] > 2) { error = `「${c.name}」最多带 2 张`; return; }
      }
      draft.customDecks = draft.customDecks || {};
      draft.customDecks[heroId] = { cards: clean, updatedAt: Date.now() };
    }, { silent: true });
    if (error) return { ok: false, error };
    pushToast(`${HEROES[heroId].name}的自定义牌组已保存`, 'good', { glyph: '组' });
    return { ok: true };
  }, [mutate, pushToast]);

  const clearCustomDeck = useCallback((heroId) => {
    mutate((draft) => { if (draft.customDecks) delete draft.customDecks[heroId]; }, { silent: true });
  }, [mutate]);

  // ---------- replays ----------
  const recordReplay = useCallback((replay) => {
    if (!replay) return;
    const entry = { ...replay, id: replay.id || `r${Date.now()}_${Math.floor(Math.random() * 1e4)}`, at: replay.at || Date.now() };
    mutate((draft) => {
      draft.replays = draft.replays || [];
      draft.replays.unshift(entry);
      if (draft.replays.length > 10) draft.replays.length = 10;
    }, { silent: true });
  }, [mutate]);

  const deleteReplay = useCallback((id) => {
    mutate((draft) => { draft.replays = (draft.replays || []).filter((r) => r.id !== id); }, { silent: true });
  }, [mutate]);

  const value = useMemo(() => ({
    profile, setProfile, mutate, nav, screen, navParams, battle, toasts, pushToast, soundOn, setSoundOn,
    openOnePack, craftCard, beginCampaign, abandonRun, startCampaignBattle, startRankedBattle, startKamiChallenge, applyBattleResult, leaveBattle,
    beginArenaDraft, arenaDraftPick, beginArenaCustom, startArenaBattle, retireArena, clearArenaResult,
    claimCampaignReward, finishCampaignRun, selectTitle, updateSettings, resetProfile, findRankedOpponent,
    consumeCampaignPotion, useCampaignPotion, discardCampaignPotion, addCampaignPotion,
    saveCustomDeck, clearCustomDeck, recordReplay, deleteReplay,
  }), [profile, screen, navParams, battle, toasts, soundOn, openOnePack, craftCard, beginCampaign, abandonRun, startCampaignBattle, startRankedBattle, startKamiChallenge, applyBattleResult, leaveBattle, beginArenaDraft, arenaDraftPick, beginArenaCustom, startArenaBattle, retireArena, clearArenaResult, claimCampaignReward, finishCampaignRun, selectTitle, updateSettings, resetProfile, findRankedOpponent, consumeCampaignPotion, useCampaignPotion, discardCampaignPotion, addCampaignPotion, saveCustomDeck, clearCustomDeck, recordReplay, deleteReplay, mutate, nav, pushToast]);

  return <GameContext.Provider value={value}>{children}</GameContext.Provider>;
}
