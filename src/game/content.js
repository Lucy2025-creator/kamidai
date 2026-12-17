// KAMIDAI static content: heroes, relics, bots, ladder, achievements, encounters.
import { CARDS, CARD_MAP, STARTER_DECKS } from './cards.js';
import { POTIONS, POTION_LIST, POTION_CAPACITY, normalizePotions, addPotionToRun, randomPotion } from './potions.js';

// deterministic helper RNG
export function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function mulberry(seed) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------- heroes ----------------
export const HEROES = {
  blade: {
    id: 'blade', name: '绯月武士', epithet: '月下拔刀', kanji: '刀', color: '#e0505a', color2: '#ffcf7a', ink: '#3a0c14',
    title: '一刀断迷惘', desc: '以居合、连击与刀装压制战场。单点爆发极高，擅长先手斩杀与装备养成。',
    playstyle: '爆发 · 刀装 · 连击', difficulty: '入门', starterRelic: 'relic_blade',
    archetypes: { iai: { name: '居合', desc: '先手单点爆发，斩杀与贯穿' }, bladeform: { name: '剑势', desc: '铺场连击，群体增益' }, forge: { name: '刀装', desc: '装备与守护，越战越硬' } },
    botNames: ['浪人 阿岚', '军师 黑羽', '剑圣 无明'],
  },
  shrine: {
    id: 'shrine', name: '白狐巫女', epithet: '铃祓百邪', kanji: '祓', color: '#f08aa8', color2: '#ffe7c2', ink: '#3d1226',
    title: '狐火照归途', desc: '祈愿护盾、狐灵铺场与神乐法术。攻守均衡，越拖越强，适合运营与翻盘。',
    playstyle: '护盾 · 狐灵 · 法术', difficulty: '普通', starterRelic: 'relic_shrine',
    archetypes: { prayer: { name: '祈愿', desc: '治疗护盾，不屈续航' }, fox: { name: '狐灵', desc: '召唤妖狐，亡语铺场' }, kagura: { name: '神乐', desc: '法术减益，铃音连发' } },
    botNames: ['神社的铃音', '纸鹤巫女 千代', '稻荷神子 白 Mei'],
  },
  oni: {
    id: 'oni', name: '鬼王', epithet: '业火焚天', kanji: '鬼', color: '#ff7a3c', color2: '#ffd15c', ink: '#3b1208',
    title: '痛楚即力量', desc: '以生命换取消灭性的攻击与狂暴成长。铁壁、反伤与鬼火让对手进退两难。',
    playstyle: '狂暴 · 铁壁 · 灼烧', difficulty: '进阶', starterRelic: 'relic_oni',
    archetypes: { rage: { name: '狂暴', desc: '自伤换攻，狂怒成长' }, iron: { name: '铁壁', desc: '守护反伤，铜墙铁壁' }, hellfire: { name: '鬼火', desc: '灼烧铺场，雷印轰炸' } },
    botNames: ['鬼童 阿岩', '夜叉 红莲', '酒吞的使徒'],
  },
  onmyo: {
    id: 'onmyo', name: '阴阳师', epithet: '星符役使', kanji: '咒', color: '#7c6cff', color2: '#7ce8ff', ink: '#0f1238',
    title: '雷符写天命', desc: '法术连发、式神大军与星咒控场。手牌资源丰富，爆发上限最高。',
    playstyle: '法术 · 式神 · 控制', difficulty: '进阶', starterRelic: 'relic_onmyo',
    archetypes: { thunder: { name: '雷法', desc: '法强雷印，直伤爆发' }, shikigami: { name: '式神', desc: '纸人式神，人海战术' }, star: { name: '星咒', desc: '冻结易伤，控场过牌' } },
    botNames: ['符术学徒 晴', '观星者 荧', '大天狗 疾风'],
  },
  shinobi: {
    id: 'shinobi', name: '疾风忍者', epithet: '影中取首', kanji: '忍', color: '#3ad6b3', color2: '#b68cff', ink: '#07201f',
    title: '无影亦无踪', desc: '剧毒、潜行与手里剑连掷。以低费节奏与精准刺杀瓦解对手。',
    playstyle: '剧毒 · 潜行 · 连掷', difficulty: '高手', starterRelic: 'relic_shinobi',
    archetypes: { poison: { name: '毒刃', desc: '中毒叠层，剧毒斩杀' }, shadow: { name: '影袭', desc: '潜行突袭，单点处决' }, shuriken: { name: '手里剑', desc: '暗器连掷，多段打击' } },
    botNames: ['影中雏鸟', '夜鸦 半藏', '风魔 小太郎'],
  },
};
for (const h of Object.values(HEROES)) h.name = h.name.replace('Mei', '芽衣');
export const HERO_LIST = Object.values(HEROES);

// ---------------- deck builder ----------------
// Cost targets for auto-built decks (v3.5 pool has 17 zero-cost, 39 one-cost, 66 two-cost cards etc).
const DECK_CURVES = {
  18: [0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 4, 4, 5],
  20: [0, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 5, 5],
  24: [0, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 6],
};
export const ARCHETYPE_KEYS = {
  blade: ['iai', 'bladeform', 'forge'], shrine: ['prayer', 'fox', 'kagura'], oni: ['rage', 'iron', 'hellfire'],
  onmyo: ['thunder', 'shikigami', 'star'], shinobi: ['poison', 'shadow', 'shuriken'],
};
// Neutral archetype labels (keys match neutral card `archetype` values; Collection.tsx has local labels too).
export const NEUTRAL_ARCHETYPE_NAMES = { yokai: '妖怪', ronin: '浪人', caravan: '商队', spirit: '精怪' };

export const DECK_POOL = CARDS.filter((c) => c.collectible && !c.token && !c.unplayable && ['unit', 'spell', 'gear'].includes(c.type));
const deckCache = new Map();

// quality 0..1.2 controls rarity preference, upgradeRatio 0..1 adds upgraded copies.
export function autoDeck(heroId, archKey = null, size = 20, seed = 1, quality = 0.2, upgradeRatio = 0) {
  const key = [heroId, archKey, size, seed, quality, upgradeRatio].join('|');
  if (deckCache.has(key)) return deckCache.get(key);
  const rng = mulberry((seed ^ hashSeed(`${heroId}:${archKey}:${size}`)) >>> 0);
  const pool = DECK_POOL.filter((c) => c.hero === heroId || c.hero === 'neutral');
  if (!pool.length) { deckCache.set(key, []); return []; }
  const curve = (DECK_CURVES[size] || DECK_CURVES[24]).slice(0, size);
  // shuffle curve a little so decks vary by seed
  for (let i = curve.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [curve[i], curve[j]] = [curve[j], curve[i]]; }
  const counts = new Map();
  const maxCopies = (c) => (c.rarity === 3 ? 1 : 2);
  const rarityWeight = [1, 0.65 + quality * 0.45, 0.28 + quality * 0.8, 0.08 + quality * 0.55];
  const typeWeight = { unit: 1.0, spell: 0.82, gear: 0.55 };
  const result = [];
  const pickForCost = (targetCost) => {
    const tries = [targetCost, targetCost + 1, targetCost - 1, targetCost + 2, targetCost - 2, -1];
    for (const cost of tries) {
      const cands = pool.filter((c) => {
        if (cost >= 0 && c.cost !== cost) return false;
        const used = counts.get(c.id) || 0;
        if (used >= maxCopies(c)) return false;
        // keep archetype identity: if archKey is set, strongly prefer that archetype + neutral, allow others occasionally
        if (cost < 0 && used >= 1) return false;
        return true;
      });
      if (!cands.length) continue;
      const weights = cands.map((c) => {
        let w = rarityWeight[c.rarity] * (typeWeight[c.type] || 1) * (c.hero === 'neutral' ? 0.7 : 1.15);
        if (archKey) w *= c.archetype === archKey ? 2.6 : c.hero === 'neutral' ? 0.95 : c.archetype ? 0.18 : 0.55;
        else if (c.archetype === 'token' || c.archetype === 'curse') w = 0;
        const used = counts.get(c.id) || 0;
        w *= [1, 0.65, 0.35][used] || 0.15;
        if (c.type === 'gear' && (counts.get('__gear') || 0) >= Math.max(2, Math.floor(size / 7))) w = 0;
        return Math.max(0, w);
      });
      const total = weights.reduce((a, b) => a + b, 0);
      if (total <= 0) continue;
      let roll = rng() * total;
      for (let i = 0; i < cands.length; i++) { roll -= weights[i]; if (roll <= 0) return cands[i]; }
      return cands[cands.length - 1];
    }
    return null;
  };
  // Guarantee early plays: sort a portion of low costs to the front of the curve
  curve.sort((a, b) => (a <= 2 ? 0 : 1) - (b <= 2 ? 0 : 1) || a - b);
  for (const cost of curve) {
    const card = pickForCost(cost);
    if (!card) continue;
    counts.set(card.id, (counts.get(card.id) || 0) + 1);
    if (card.type === 'gear') counts.set('__gear', (counts.get('__gear') || 0) + 1);
    result.push({ cardId: card.id, upgraded: rng() < upgradeRatio && !!card.up });
  }
  // fill if short
  let guard = 0;
  while (result.length < size && guard++ < 100) {
    const card = pickForCost(-1);
    if (!card) break;
    counts.set(card.id, (counts.get(card.id) || 0) + 1);
    result.push({ cardId: card.id, upgraded: rng() < upgradeRatio && !!card.up });
  }
  deckCache.set(key, result);
  return result;
}

export function starterDeck(heroId) {
  const fixed = STARTER_DECKS[heroId];
  if (fixed && fixed.length) return fixed.map((d) => ({ cardId: d.cardId, upgraded: !!d.upgraded }));
  const arch = ARCHETYPE_KEYS[heroId]?.[0] || null;
  return autoDeck(heroId, arch, 18, (hashSeed('starter:' + heroId) % 100000) + 1, 0.08, 0);
}
export function rankedPresetDeck(heroId, archKey) {
  const keys = ARCHETYPE_KEYS[heroId] || [];
  const arch = keys.includes(archKey) ? archKey : keys[0];
  if (!arch) {
    const seed = (hashSeed('ranked:' + heroId + ':' + archKey) % 99991) + 7;
    return autoDeck(heroId, archKey, 24, seed, 0.62, 0.5);
  }
  // Deterministic 24-card showcase of one archetype: every archetype card once (legendaries included),
  // then a second (upgraded) copy of the cheapest non-legendary cards until 24. Respects the 2-copy /
  // legendary-1 limit and works for any pool size ≥ 24.
  const cards = DECK_POOL
    .filter((c) => c.hero === heroId && c.archetype === arch)
    .sort((a, b) => a.cost - b.cost || a.rarity - b.rarity || a.id.localeCompare(b.id));
  const deck = [];
  for (const c of cards) deck.push({ cardId: c.id, upgraded: c.rarity === 3 && !!c.up });
  for (const c of cards) {
    if (deck.length >= 24) break;
    if (c.rarity === 3) continue;
    deck.push({ cardId: c.id, upgraded: !!c.up });
  }
  if (deck.length < 24) {
    const used = new Map();
    for (const d of deck) used.set(d.cardId, (used.get(d.cardId) || 0) + 1);
    const fillers = DECK_POOL
      .filter((c) => (c.hero === heroId || c.hero === 'neutral') && c.archetype !== arch)
      .sort((a, b) => a.cost - b.cost || a.id.localeCompare(b.id));
    for (const c of fillers) {
      if (deck.length >= 24) break;
      const max = c.rarity === 3 ? 1 : 2;
      while ((used.get(c.id) || 0) < max && deck.length < 24) {
        used.set(c.id, (used.get(c.id) || 0) + 1);
        deck.push({ cardId: c.id, upgraded: !!c.up });
      }
    }
  }
  return deck.slice(0, 24);
}
export function botDeck(bot, size = 24) {
  const q = 0.15 + bot.level * 0.2;
  const up = Math.min(0.95, 0.12 + bot.level * 0.15);
  return autoDeck(bot.hero, bot.arch, size, (hashSeed('bot:' + bot.id) % 99991) + 11, q, up);
}

// ---------------- arena ----------------
// Hearthstone-style Arena: pay the entry fee once, then play matches until 12 wins or 3 losses.
// Entry options: a 24-card draft (pick 1 of 3 repeatedly) or a custom saved / preset deck.
export const ARENA_ENTRY_FEE = 150;
export const ARENA_MAX_WINS = 12;
export const ARENA_MAX_LOSSES = 3;
export const ARENA_DRAFT_SIZE = 24;
// End-of-run rewards indexed by wins (0..12). `cardMins` lists the guaranteed card rewards and their
// minimum rarity (0 normal, 1 rare, 2 epic, 3 legendary). Packs are granted as 卡包券 (packTickets).
export const ARENA_WIN_REWARDS = [
  { jade: 0, packs: 1, cardMins: [] },
  { jade: 30, packs: 1, cardMins: [] },
  { jade: 60, packs: 1, cardMins: [] },
  { jade: 40, packs: 2, cardMins: [] },
  { jade: 80, packs: 2, cardMins: [] },
  { jade: 120, packs: 2, cardMins: [1] },
  { jade: 160, packs: 3, cardMins: [1] },
  { jade: 200, packs: 3, cardMins: [1] },
  { jade: 240, packs: 3, cardMins: [1, 2] },
  { jade: 300, packs: 4, cardMins: [1, 2] },
  { jade: 360, packs: 4, cardMins: [1, 2] },
  { jade: 440, packs: 5, cardMins: [2, 2, 3] },
  { jade: 550, packs: 6, cardMins: [2, 2, 3] },
];
export function arenaRewardFor(wins) {
  const w = Math.max(0, Math.min(ARENA_MAX_WINS, Math.floor(Number(wins) || 0)));
  const row = ARENA_WIN_REWARDS[w] || ARENA_WIN_REWARDS[0];
  return { jade: row.jade, packs: row.packs, cardMins: row.cardMins.slice() };
}
// Opponent strength scales with wins: Lv.2 -> Lv.3 (3 wins) -> Lv.4 (6 wins) -> Lv.5 (9 wins).
export function arenaBotLevel(wins) {
  const w = Math.max(0, Math.floor(Number(wins) || 0));
  if (w >= 9) return 5;
  if (w >= 6) return 4;
  if (w >= 3) return 3;
  return 2;
}
const ARENA_IDEAL_CURVE = [1, 3, 6, 5, 5, 3, 1, 0];
const ARENA_TYPE_WEIGHT = { unit: 1.15, spell: 0.95, gear: 0.6 };
const ARENA_RARITY_WEIGHT = [1, 0.9, 0.68, 0.42];

// Deterministic 3-card offer for one draft pick. Offers only cards playable by the chosen hero
// (hero + neutral), keep the 2-copy / legendary-1 limit, and favor costs the current curve lacks.
export function arenaDraftChoices(heroId, seed, pickIndex = 0, deck = []) {
  const pool = CARDS.filter((c) => c.collectible && !c.token && !c.unplayable && ['unit', 'spell', 'gear'].includes(c.type) && (c.hero === heroId || c.hero === 'neutral'));
  const counts = {};
  const have = [0, 0, 0, 0, 0, 0, 0, 0];
  let gears = 0;
  for (const d of deck || []) {
    const id = typeof d === 'string' ? d : d.cardId;
    const c = CARD_MAP[id];
    if (!c) continue;
    counts[id] = (counts[id] || 0) + 1;
    have[Math.min(7, c.cost || 0)] += 1;
    if (c.type === 'gear') gears += 1;
  }
  const rng = mulberry((((seed | 0) + (pickIndex + 1) * 2654435761 + hashSeed('arena-draft:' + heroId)) >>> 0) || 1);
  const avail = pool.filter((c) => (counts[c.id] || 0) < (c.rarity === 3 ? 1 : 2));
  const picked = [];
  const pickedIds = new Set();
  for (let slot = 0; slot < 3; slot++) {
    const cands = avail.filter((c) => !pickedIds.has(c.id));
    if (!cands.length) break;
    const weights = cands.map((c) => {
      const cb = Math.min(7, c.cost || 0);
      const need = ARENA_IDEAL_CURVE[cb] - have[cb];
      let w = need > 0 ? 0.75 + Math.min(3, need) * 0.55 : need === 0 ? 0.7 : 0.32;
      w *= ARENA_RARITY_WEIGHT[c.rarity] || 1;
      w *= ARENA_TYPE_WEIGHT[c.type] || 1;
      if (c.type === 'gear' && gears >= 2) w *= 0.35;
      if (c.hero === heroId) w *= 1.12;
      return Math.max(0.02, w);
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let roll = rng() * total;
    let idx = cands.length - 1;
    for (let i = 0; i < cands.length; i++) { roll -= weights[i]; if (roll <= 0) { idx = i; break; } }
    const card = cands[idx];
    pickedIds.add(card.id);
    picked.push(card.id);
    counts[card.id] = (counts[card.id] || 0) + 1;
    have[Math.min(7, card.cost || 0)] += 1;
    if (card.type === 'gear') gears += 1;
  }
  return picked;
}

// Roll the card part of arena rewards. `cardMins` comes from arenaRewardFor(wins); each entry is the
// minimum rarity for one card. Cards are drawn from the same pool as card packs.
export function rollArenaRewardCards(rng, cardMins = []) {
  const pool = DECK_POOL;
  const byRarity = [[], [], [], []];
  for (const c of pool) byRarity[c.rarity].push(c);
  // same rarity odds as card packs (kept in sync with RARITY_INFO.packOdds below)
  const base = [0.58, 0.30, 0.095, 0.025];
  const out = [];
  for (const min of cardMins) {
    const m = Math.max(0, Math.min(3, min | 0));
    let total = 0;
    for (let r = m; r <= 3; r++) total += base[r];
    let roll = rng() * total;
    let rarity = 3;
    for (let r = m; r <= 3; r++) { roll -= base[r]; if (roll <= 0) { rarity = r; break; } }
    let cands = byRarity[rarity];
    if (!cands.length) {
      cands = [];
      for (let d = 1; d <= 3 && !cands.length; d++) {
        if (byRarity[rarity + d]?.length) cands = byRarity[rarity + d];
        else if (byRarity[rarity - d]?.length) cands = byRarity[rarity - d];
      }
      if (!cands.length) cands = pool;
    }
    out.push(cands[Math.floor(rng() * cands.length)].id);
  }
  return out;
}

// ---------------- relics ----------------
export const RELICS = {
  relic_blade: { id: 'relic_blade', name: '月华刀镡', rarity: 0, glyph: '刀', desc: '战斗第一回合额外获得 1 点能量。', mods: [{ type: 'startEnergy', value: 1 }] },
  relic_shrine: { id: 'relic_shrine', name: '稻荷御守', rarity: 0, glyph: '守', desc: '战斗开始时获得 5 点护盾。', mods: [{ type: 'startShield', value: 5 }] },
  relic_oni: { id: 'relic_oni', name: '鬼角酒盏', rarity: 0, glyph: '酒', desc: '每回合第一张单位牌费用 -1。', mods: [{ type: 'unitDiscount', value: 1 }] },
  relic_onmyo: { id: 'relic_onmyo', name: '星纹符', rarity: 0, glyph: '符', desc: '每回合第一张法术牌费用 -1。', mods: [{ type: 'spellDiscount', value: 1 }] },
  relic_shinobi: { id: 'relic_shinobi', name: '影缝卷轴', rarity: 0, glyph: '影', desc: '战斗开始时额外抽 1 张牌。', mods: [{ type: 'startDraw', value: 1 }] },

  relic_foxmask: { id: 'relic_foxmask', name: '白玉狐面', rarity: 1, glyph: '狐', desc: '所有友方单位 +1 生命。', mods: [{ type: 'unitHp', value: 1 }] },
  relic_gauntlet: { id: 'relic_gauntlet', name: '鬼铁护手', rarity: 1, glyph: '腕', desc: '所有友方单位 +1 攻击。', mods: [{ type: 'unitAtk', value: 1 }] },
  relic_bell: { id: 'relic_bell', name: '神乐铜铃', rarity: 1, glyph: '铃', desc: '你的法术强度 +1。', mods: [{ type: 'spellPower', value: 1 }] },
  relic_charm: { id: 'relic_charm', name: '千年守', rarity: 1, glyph: '缘', desc: '战斗开始时获得 8 点护盾。', mods: [{ type: 'startShield', value: 8 }] },
  relic_sandals: { id: 'relic_sandals', name: '旅人草鞋', rarity: 1, glyph: '旅', desc: '战斗开始时额外抽 1 张牌，主将生命上限 +4。', mods: [{ type: 'startDraw', value: 1 }, { type: 'maxHp', value: 4 }], run: { maxHp: 4 } },
  relic_abacus: { id: 'relic_abacus', name: '灵玉算盘', rarity: 1, glyph: '算', desc: '每场战斗结束后恢复 3 点生命。', mods: [{ type: 'healAfterCombat', value: 3 }] },
  relic_shuriken_pouch: { id: 'relic_shuriken_pouch', name: '忍具袋', rarity: 1, glyph: '具', desc: '召唤的衍生物获得 +1/+1。', mods: [{ type: 'tokenBoost', value: 1 }] },
  relic_gourd: { id: 'relic_gourd', name: '鬼之葫芦', rarity: 2, glyph: '葫', desc: '能量上限 +1，主将生命上限 +6。', mods: [{ type: 'energyMax', value: 1 }, { type: 'maxHp', value: 6 }], run: { maxHp: 6 } },
  relic_lantern: { id: 'relic_lantern', name: '不灭灯', rarity: 2, glyph: '灯', desc: '每回合开始时获得 3 点护盾。', mods: [{ type: 'roundShield', value: 3 }] },
  relic_lotus: { id: 'relic_lotus', name: '业火红莲', rarity: 2, glyph: '莲', desc: '战斗开始时，所有敌方单位灼烧 2。', mods: [{ type: 'enemyBurn', value: 2 }] },
  relic_mirror: { id: 'relic_mirror', name: '八咫镜', rarity: 2, glyph: '镜', desc: '每回合开始时获得 1 点护盾，法术强度 +1。', mods: [{ type: 'roundShield', value: 1 }, { type: 'spellPower', value: 1 }] },
  relic_robe: { id: 'relic_robe', name: '天羽羽斩', rarity: 2, glyph: '羽', desc: '所有友方单位 +1 攻击，战斗开始时额外抽 1 张牌。', mods: [{ type: 'unitAtk', value: 1 }, { type: 'startDraw', value: 1 }] },
  relic_necklace: { id: 'relic_necklace', name: '八尺琼勾玉', rarity: 2, glyph: '玉', desc: '法术强度 +1，每回合开始时获得 2 点护盾。', mods: [{ type: 'spellPower', value: 1 }, { type: 'roundShield', value: 2 }] },
  relic_sword: { id: 'relic_sword', name: '草薙剑', rarity: 3, glyph: '剣', desc: '所有友方单位 +2 攻击，战斗开始时获得 6 点护盾。', mods: [{ type: 'unitAtk', value: 2 }, { type: 'startShield', value: 6 }] },
  relic_spear: { id: 'relic_spear', name: '天沼矛', rarity: 3, glyph: '矛', desc: '战斗首回合额外获得 1 点能量，能量上限 +1。', mods: [{ type: 'startEnergy', value: 1 }, { type: 'energyMax', value: 1 }] },
  relic_jewel: { id: 'relic_jewel', name: '神代之玉', rarity: 3, glyph: '神', desc: '法术强度 +2，所有友方单位 +1 生命，每回合获得 2 点护盾。', mods: [{ type: 'spellPower', value: 2 }, { type: 'unitHp', value: 1 }, { type: 'roundShield', value: 2 }] },
  relic_oni_horn: { id: 'relic_oni_horn', name: '鬼王鬼角', rarity: 3, glyph: '角', desc: '所有友方单位 +1 攻击，召唤的衍生物获得 +2/+2。', mods: [{ type: 'unitAtk', value: 1 }, { type: 'tokenBoost', value: 2 }] },
  relic_kagura: { id: 'relic_kagura', name: '神乐铃·极', rarity: 3, glyph: '乐', desc: '能量上限 +1，战斗开始时额外抽 2 张牌，主将生命上限 +4。', mods: [{ type: 'energyMax', value: 1 }, { type: 'startDraw', value: 2 }, { type: 'maxHp', value: 4 }], run: { maxHp: 4 } },
  relic_mint: { id: 'relic_mint', name: '招财猫', rarity: 1, glyph: '财', desc: '每场战斗结束额外获得 15 灵玉。', mods: [], run: { bonusJade: 15 } },
  relic_bag: { id: 'relic_bag', name: '福袋', rarity: 1, glyph: '福', desc: '获得时立即获得 1 个免费卡包。', mods: [], run: { bonusPacks: 1 } },
  relic_bowl: { id: 'relic_bowl', name: '铁壁茶碗', rarity: 1, glyph: '茶', desc: '战斗开始时获得 3 点护盾，主将生命上限 +8。', mods: [{ type: 'startShield', value: 3 }, { type: 'maxHp', value: 8 }], run: { maxHp: 8 } },
  relic_ink: { id: 'relic_ink', name: '百鬼绘卷', rarity: 2, glyph: '卷', desc: '每回合第一张单位牌费用 -1，召唤的衍生物 +1 生命。', mods: [{ type: 'unitDiscount', value: 1 }, { type: 'unitHp', value: 1 }] },
  relic_dice: { id: 'relic_dice', name: '福运骰', rarity: 2, glyph: '骰', desc: '每回合第一张法术牌费用 -1，战斗开始时额外抽 1 张牌。', mods: [{ type: 'spellDiscount', value: 1 }, { type: 'startDraw', value: 1 }] },
  relic_quiver: { id: 'relic_quiver', name: '万箭箭袋', rarity: 2, glyph: '箭', desc: '所有友方单位 +1 攻击，召唤的衍生物获得 +1/+1。', mods: [{ type: 'unitAtk', value: 1 }, { type: 'tokenBoost', value: 1 }] },
  relic_heart: { id: 'relic_heart', name: '不动之心', rarity: 2, glyph: '心', desc: '每回合开始时获得 2 点护盾，战斗后恢复 4 点生命。', mods: [{ type: 'roundShield', value: 2 }, { type: 'healAfterCombat', value: 4 }] },
  relic_clock: { id: 'relic_clock', name: '星宿罗盘', rarity: 2, glyph: '盘', desc: '能量上限 +1，法术强度 +1。', mods: [{ type: 'energyMax', value: 1 }, { type: 'spellPower', value: 1 }] },
  // ---- v3.6 event / discover relics (all mods are consumed by engine.js / relicBonus) ----
  relic_thorns: { id: 'relic_thorns', name: '棘之御守', rarity: 2, glyph: '棘', desc: '敌方单位攻击你的主将时，受到 1 点伤害。', mods: [{ type: 'leaderThorns', value: 1 }] },
  relic_incense: { id: 'relic_incense', name: '安神香炉', rarity: 1, glyph: '香', desc: '战斗开始时获得 4 点护盾，每场战斗结束后恢复 2 点生命。', mods: [{ type: 'startShield', value: 4 }, { type: 'healAfterCombat', value: 2 }] },
  relic_cart: { id: 'relic_cart', name: '行商货箱', rarity: 1, glyph: '箱', desc: '每场战斗结束额外获得 10 灵玉，主将生命上限 +4。', mods: [], run: { bonusJade: 10, maxHp: 4 } },
};
export const RELIC_LIST = Object.values(RELICS);
export const STARTER_RELICS = Object.fromEntries(HERO_LIST.map((h) => [h.id, h.starterRelic]));
export function relicById(id) { return RELICS[id]; }
export function relicMods(relicIds) {
  const mods = [];
  for (const id of relicIds) for (const m of RELICS[id]?.mods || []) mods.push(m);
  return mods;
}
export function relicBonus(relicIds) {
  let maxHp = 0, bonusJade = 0, bonusPacks = 0;
  for (const id of relicIds) {
    const r = RELICS[id]; if (!r) continue;
    maxHp += r.run?.maxHp || 0; bonusJade += r.run?.bonusJade || 0; bonusPacks += r.run?.bonusPacks || 0;
  }
  return { maxHp, bonusJade, bonusPacks };
}
export function randomRelic(rng, filter, owned = []) {
  const cands = RELIC_LIST.filter((r) => (!filter || filter(r)) && !owned.includes(r.id));
  if (!cands.length) return null;
  const weights = cands.map((r) => [1, 0.75, 0.45, 0.18][r.rarity] || 0.2);
  let roll = rng() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < cands.length; i++) { roll -= weights[i]; if (roll <= 0) return cands[i]; }
  return cands[cands.length - 1];
}
export const RELIC_NAMES = Object.fromEntries(RELIC_LIST.map((r) => [r.id, r.name]));

// ---------------- ladder & bots ----------------
export const TIERS = [
  { idx: 0, name: '木牌', min: 0, color: '#b08a64', glyph: '木' },
  { idx: 1, name: '青铜', min: 900, color: '#c98d5a', glyph: '青' },
  { idx: 2, name: '白银', min: 1100, color: '#cfd8e6', glyph: '银' },
  { idx: 3, name: '黄金', min: 1300, color: '#ffd35c', glyph: '金' },
  { idx: 4, name: '铂金', min: 1500, color: '#7be3d6', glyph: '铂' },
  { idx: 5, name: '钻石', min: 1700, color: '#8ec5ff', glyph: '钻' },
  { idx: 6, name: '大师', min: 1900, color: '#d59bff', glyph: '师' },
  { idx: 7, name: '神域', min: 2100, color: '#ff8f7a', glyph: '神' },
];
export function tierFor(mmr) {
  let t = TIERS[0];
  for (const x of TIERS) if (mmr >= x.min) t = x;
  return t;
}
export const LEVEL_NAMES = ['浪人', '武士', '军师', '影舞', '神域'];
export const BOTS = [
  { id: 'bot_kitsune', name: '迷路的狸猫', title: '木牌旅人', hero: 'neutral', arch: 'yokai', mmr: 720, level: 1, glyph: '狸', color: '#b08a64' },
  { id: 'bot_maru', name: '见习剑客 小丸', title: '初出茅庐', hero: 'blade', arch: 'iai', mmr: 860, level: 1, glyph: '丸', color: '#d98a72' },
  { id: 'bot_aran', name: '浪人 阿岚', title: '无宿之刀', hero: 'blade', arch: 'bladeform', mmr: 980, level: 2, glyph: '岚', color: '#e0505a' },
  { id: 'bot_suzu', name: '神社的铃音', title: '祈愿之声', hero: 'shrine', arch: 'prayer', mmr: 1070, level: 2, glyph: '铃', color: '#f08aa8' },
  { id: 'bot_iwa', name: '鬼童 阿岩', title: '铁壁小鬼', hero: 'oni', arch: 'iron', mmr: 1160, level: 2, glyph: '岩', color: '#ff7a3c' },
  { id: 'bot_haru', name: '符术学徒 晴', title: '五芒星下', hero: 'onmyo', arch: 'star', mmr: 1240, level: 2, glyph: '晴', color: '#7c6cff' },
  { id: 'bot_hina', name: '影中雏鸟', title: '无声之刃', hero: 'shinobi', arch: 'shadow', mmr: 1320, level: 3, glyph: '雏', color: '#3ad6b3' },
  { id: 'bot_chiyo', name: '纸鹤巫女 千代', title: '千羽祈愿', hero: 'shrine', arch: 'fox', mmr: 1410, level: 3, glyph: '鹤', color: '#f5a8bd' },
  { id: 'bot_kuro', name: '军师 黑羽', title: '以棋代刀', hero: 'blade', arch: 'forge', mmr: 1490, level: 3, glyph: '羽', color: '#c45a64' },
  { id: 'bot_enma', name: '夜叉 红莲', title: '业火缠身', hero: 'oni', arch: 'hellfire', mmr: 1570, level: 3, glyph: '莲', color: '#ff9350' },
  { id: 'bot_kei', name: '观星者 荧', title: '星落之时', hero: 'onmyo', arch: 'thunder', mmr: 1660, level: 4, glyph: '荧', color: '#8f82ff' },
  { id: 'bot_kagerou', name: '夜鸦 半藏', title: '影之继承者', hero: 'shinobi', arch: 'poison', mmr: 1740, level: 4, glyph: '鸦', color: '#3ad6b3' },
  { id: 'bot_shirasagi', name: '白鹭剑姬', title: '居合·残心', hero: 'blade', arch: 'iai', mmr: 1830, level: 4, glyph: '鹭', color: '#ffb25c' },
  { id: 'bot_inari', name: '稻荷神子 芽衣', title: '白狐降世', hero: 'shrine', arch: 'kagura', mmr: 1910, level: 4, glyph: '稻', color: '#ffa6c1' },
  { id: 'bot_taisha', name: '大天狗 疾风', title: '羽团扇之主', hero: 'onmyo', arch: 'shikigami', mmr: 1990, level: 4, glyph: '狗', color: '#a698ff' },
  { id: 'bot_sake', name: '酒吞的使徒', title: '鬼王代行', hero: 'oni', arch: 'rage', mmr: 2070, level: 4, glyph: '酒', color: '#ff8248' },
  { id: 'bot_kazama', name: '风魔 小太郎', title: '乱舞之风', hero: 'shinobi', arch: 'shuriken', mmr: 2160, level: 5, glyph: '风', color: '#59e6c8' },
  { id: 'bot_mumei', name: '剑圣 无明', title: '空之太刀', hero: 'blade', arch: 'bladeform', mmr: 2260, level: 5, glyph: '剑', color: '#ffb25c' },
  { id: 'bot_amaterasu', name: '天照·神乐', title: '日之巫', hero: 'shrine', arch: 'prayer', mmr: 2370, level: 5, glyph: '日', color: '#ffb6cf' },
  { id: 'bot_tengen', name: '神域·天元', title: '万象之主', hero: 'onmyo', arch: 'thunder', mmr: 2500, level: 5, glyph: '元', color: '#b7a8ff' },
];
export const BOT_MAP = Object.fromEntries(BOTS.map((b) => [b.id, b]));
export function botHero(bot) {
  if (bot.hero === 'neutral') return 'onmyo';
  return bot.hero;
}

// ---------------- campaign ----------------
export const ACTS = [
  {
    id: 1, name: '樱落城', subtitle: '第一章', kanji: '樱', desc: '被绯樱覆盖的旧城。妖刀低鸣，鬼影在城门下游荡。',
    palette: ['#ff9fb8', '#d94f6a', '#2a1424', '#ffd27a'], boss: { name: '鬼将·赤牙', title: '樱落城城主', hero: 'oni', arch: 'rage', glyph: '赤', color: '#ff7a3c' },
  },
  {
    id: 2, name: '幽狐林', subtitle: '第二章', kanji: '狐', desc: '千年的妖狐栖居于此。每一片落叶，都是一场幻术。',
    palette: ['#ffb86b', '#9b6bff', '#151230', '#ffe2a8'], boss: { name: '白狐·玉藻', title: '幽狐林之主', hero: 'shrine', arch: 'fox', glyph: '藻', color: '#f5a8bd' },
  },
  {
    id: 3, name: '天守阁', subtitle: '第三章', kanji: '天', desc: '云海之上的最后天守。无明之剑，等待最后一位挑战者。',
    palette: ['#8fd8ff', '#f0c15a', '#0b1626', '#ffe9b0'], boss: { name: '天守·无明', title: '空之太刀', hero: 'blade', arch: 'iai', glyph: '无', color: '#ffcf7a' },
  },
];
export const FLOOR_PATTERNS = [
  [{ type: 'battle' }],
  [{ type: 'battle' }, { type: 'event' }],
  [{ type: 'elite' }, { type: 'battle' }],
  [{ type: 'shop' }, { type: 'rest' }],
  [{ type: 'event' }, { type: 'elite' }],
  [{ type: 'battle' }, { type: 'elite' }],
  [{ type: 'rest' }, { type: 'shop' }],
  [{ type: 'boss' }],
];
export const NODE_INFO = {
  battle: { name: '战斗', glyph: '战', color: '#ff8f7a', desc: '击败敌人，获得灵玉与卡牌奖励。' },
  elite: { name: '精英', glyph: '精', color: '#ffcf5c', desc: '强大的敌人，掉落遗物与稀有卡牌。' },
  event: { name: '奇遇', glyph: '奇', color: '#b59bff', desc: '未知的遭遇，福祸难料。' },
  shop: { name: '商店', glyph: '商', color: '#7fe0cf', desc: '用灵玉购买卡牌、遗物或移除卡牌。' },
  rest: { name: '休憩', glyph: '憩', color: '#9de08a', desc: '恢复生命，或升级一张卡牌。' },
  boss: { name: '首领', glyph: '首', color: '#ff6a5e', desc: '本章首领，击败后前往下一章。' },
};
export const ELITE_POOL = [
  { name: '鬼武者·般若', title: '精英', hero: 'oni', arch: 'rage', glyph: '般', color: '#ff7a3c' },
  { name: '影舞·夜叉', title: '精英', hero: 'shinobi', arch: 'shadow', glyph: '夜', color: '#3ad6b3' },
  { name: '妖狐·葛叶', title: '精英', hero: 'shrine', arch: 'fox', glyph: '葛', color: '#f5a8bd' },
  { name: '雷兽·紫电', title: '精英', hero: 'onmyo', arch: 'thunder', glyph: '雷', color: '#8f82ff' },
  { name: '剑鬼·数珠丸', title: '精英', hero: 'blade', arch: 'forge', glyph: '数', color: '#ffcf7a' },
];
export const BATTLE_ENEMY_POOL = [
  { name: '流浪武者', title: '浪人', hero: 'blade', arch: 'bladeform', glyph: '浪', color: '#c98d5a' },
  { name: '山伏', title: '修行者', hero: 'shrine', arch: 'kagura', glyph: '山', color: '#f08aa8' },
  { name: '鬼火童子', title: '小鬼', hero: 'oni', arch: 'hellfire', glyph: '火', color: '#ff7a3c' },
  { name: '咒术师', title: '阴阳寮', hero: 'onmyo', arch: 'star', glyph: '咒', color: '#8f82ff' },
  { name: '甲贺忍者', title: '斥候', hero: 'shinobi', arch: 'poison', glyph: '甲', color: '#3ad6b3' },
  { name: '付丧神', title: '古物之灵', hero: 'onmyo', arch: 'shikigami', glyph: '付', color: '#b59bff' },
];
export const BOSSES = ACTS.map((a) => ({ ...a.boss, act: a.id }));
export const ENEMY_BY_ID = Object.fromEntries([...BOTS, ...ELITE_POOL.map((e, i) => ({ ...e, id: 'elite_' + i })), ...BATTLE_ENEMY_POOL.map((e, i) => ({ ...e, id: 'mob_' + i })), ...BOSSES.map((e) => ({ ...e, id: 'boss_' + e.act }))].map((e) => [e.id, e]));

export const EVENTS = [
  {
    id: 'fox_shrine', title: '荒废的狐神社', glyph: '狐', color: '#f5a8bd',
    text: '林间藏着一座破败的狐神社，供台上摆着一枚沾灰的铜铃与半壶清酒。神像的眼睛似乎在看着你。',
    options: [
      { label: '献上清酒，诚心参拜', hint: '恢复 12 点生命，随机升级 1 张牌（生命已满则改为获得灵玉）', effect: 'fox_pray' },
      { label: '取走供台上的遗物', hint: '获得一件随机遗物，但被诅咒缠身（牌组加入 1 张诅咒牌）', effect: 'fox_take' },
    ],
  },
  {
    id: 'wandering_merchant', title: '夜行商队', glyph: '商', color: '#7fe0cf',
    text: '一支夜行商队停在路边。掌柜掀开斗笠，露出一张狐狸似的笑脸：「客官，做笔买卖？」',
    options: [
      { label: '用 60 灵玉换取一次占卜', hint: '花费 60 灵玉，获得 1 张随机的稀有或史诗卡牌（已升级）', effect: 'merchant_cards', cost: 60 },
      { label: '用 90 灵玉换取一件秘宝', hint: '获得一件随机遗物', effect: 'merchant_relic', cost: 90 },
      { label: '祝他生意兴隆，转身离开', hint: '获得 15 灵玉', effect: 'merchant_leave' },
    ],
  },
  {
    id: 'cursed_blade', title: '插在岩中的妖刀', glyph: '刀', color: '#e0505a',
    text: '一柄古刀深深插入巨岩，刀身缠着暗红的注连绳。你靠近时，耳边响起了低语：「拔起我。」',
    options: [
      { label: '拔出妖刀', hint: '获得一张随机传说卡牌，但牌组加入 1 张「诅咒之刃」', effect: 'blade_take' },
      { label: '贴上符纸将其封印', hint: '最大生命 +8，恢复 8 点生命，获得 30 灵玉', effect: 'blade_seal' },
    ],
  },
  {
    id: 'hot_spring', title: '山中秘汤', glyph: '汤', color: '#9de08a',
    text: '雾气蒸腾的温泉映入眼帘，泉边石头上刻着「一杯足矣，贪杯则醉」。',
    options: [
      { label: '好好泡一泡', hint: '恢复 40% 最大生命', effect: 'spring_heal' },
      { label: '泡汤并小酌一杯', hint: '恢复 20% 最大生命，获得 50 灵玉，最大生命 -3', effect: 'spring_drink' },
    ],
  },
  {
    id: 'lost_fox', title: '迷路的小狐', glyph: '灵', color: '#ffcf7a',
    text: '一只通体雪白的小狐狸夹在竹林间，脚边散落着几枚铜钱和一张破旧的符纸。',
    options: [
      { label: '为它指路', hint: '获得 40 灵玉与 40 星屑', effect: 'fox_help' },
      { label: '把它的符纸收起来', hint: '将 2 张「狐火」加入牌组，小狐失望地跑开', effect: 'fox_gift' },
    ],
  },
  {
    id: 'training_ground', title: '废弃的道场', glyph: '道', color: '#b59bff',
    text: '山道旁有一座废弃道场，木桩上布满刀痕，兵器架上还挂着几把能用的家伙。',
    options: [
      { label: '在这里修炼', hint: '升级 2 张随机卡牌', effect: 'dojo_train' },
      { label: '整理兵器架', hint: '获得 35 灵玉，随机获得 1 张装备牌（升级过）', effect: 'dojo_gear' },
    ],
  },
  // ---- mini-game events (kind: 'wheel' | 'guess' | 'omikuji'); rendered by CampaignMap.tsx ----
  {
    id: 'fate_wheel', kind: 'wheel', title: '命运轮盘', glyph: '轮', color: '#ffd27a',
    text: '神社回廊深处立着一只古老的轮盘，八格铭文在灯下缓缓明灭。守轮的老者笑而不语：「灵玉也好，鲜血也罢，敢转，命数就是你的。」',
    wheel: {
      sectors: [
        { key: 'jade', label: '金运', glyph: '玉', color: '#b8893e', tone: 'good', desc: '获得 70 灵玉' },
        { key: 'upgrade', label: '匠心', glyph: '锻', color: '#3f6fb5', tone: 'good', desc: '随机升级 2 张卡牌' },
        { key: 'card', label: '天授', glyph: '授', color: '#6c4fb3', tone: 'good', desc: '获得 1 张稀有或史诗卡牌（已升级）' },
        { key: 'heal', label: '狐佑', glyph: '愈', color: '#2f8a7a', tone: 'good', desc: '最大生命 +4，并恢复 14 点生命' },
        { key: 'loseHp', label: '蚀骨', glyph: '蚀', color: '#a33a3f', tone: 'bad', desc: '失去 8 点生命（至少保留 1 点）' },
        { key: 'curse', label: '厄运', glyph: '咒', color: '#4b3a63', tone: 'bad', desc: '牌组加入 1 张随机诅咒牌' },
        { key: 'purge', label: '涤秽', glyph: '净', color: '#a6577a', tone: 'mixed', desc: '移除所有诅咒牌；若没有诅咒牌，则移除 1 张未升级的普通牌（或获得 30 灵玉）' },
        { key: 'loseJade', label: '破财', glyph: '散', color: '#7a5636', tone: 'bad', desc: '失去 50 灵玉（不足则全部失去）' },
      ],
      costs: [
        { pay: 'jade', amount: 40, label: '献上 40 灵玉' },
        { pay: 'hp', amount: 8, label: '以 8 点生命为祭' },
      ],
      secondCosts: [
        { pay: 'jade', amount: 60, label: '再献 60 灵玉' },
        { pay: 'hp', amount: 12, label: '再以 12 点生命为祭' },
      ],
    },
  },
  {
    id: 'fox_card_guess', kind: 'guess', title: '三牌寻忆', glyph: '忆', color: '#f5a8bd',
    text: '白狐在石桌上排开三张牌，尾巴轻轻一扫：「记住我要的那一张。我数三声，就把它们藏进风里——找对了，它便与你更亲近。」',
    guess: {
      memorizeMs: 3800,
      shuffleSwaps: 3,
      successJade: 45,
      failJade: 25,
      failHp: 6,
    },
  },
  {
    id: 'shrine_omikuji', kind: 'omikuji', title: '神社神签', glyph: '签', color: '#ffcf7a',
    text: '神殿前的签筒在风里轻轻作响。巫女递来一枚木牌：「诚心则灵。想求个什么签，全看你的心意。」',
    omikuji: {
      offering: { cost: 30, label: '供奉 30 灵玉 · 诚心求签', desc: '移去「大凶」，「凶」的机会减半，「大吉」的机会提升' },
      redraw: { jade: 40, hp: 8 },
      fortunes: [
        { key: 'daikichi', rank: '大吉', glyph: '吉', color: '#ffd166', weight: 9, tone: 'good', desc: '获得 1 张随机传说卡牌（已升级），最大生命 +4 并恢复 4 点生命' },
        { key: 'chukichi', rank: '中吉', glyph: '中', color: '#ffb86b', weight: 18, tone: 'good', desc: '随机升级 2 张卡牌，并获得 40 灵玉' },
        { key: 'shokichi', rank: '小吉', glyph: '小', color: '#8fd8ff', weight: 24, tone: 'good', desc: '获得 1 张随机稀有或史诗卡牌（已升级）' },
        { key: 'kichi', rank: '吉', glyph: '吉', color: '#9de08a', weight: 22, tone: 'good', desc: '获得 60 灵玉' },
        { key: 'kyo', rank: '凶', glyph: '凶', color: '#ff9f7a', weight: 17, tone: 'bad', desc: '失去 35 灵玉；灵玉不足则失去 5 点生命（至少保留 1 点）' },
        { key: 'daikyo', rank: '大凶', glyph: '凶', color: '#ff6a5e', weight: 10, tone: 'bad', desc: '牌组加入 1 张随机诅咒牌，并失去最多 15 灵玉' },
      ],
    },
  },
  // ---- v3.6: discover events (kind: 'discover' → CampaignMap's discover overlay; 3 candidates, pick 1, 1 reroll) ----
  {
    id: 'discover_cards', kind: 'discover', title: '星降牌阁', glyph: '授', color: '#8fd8ff',
    text: '夜空中三颗流星坠入古阁，化作三卷悬浮的牌谱。守阁的纸人躬身道：「星命只许三择其一；若不合心意，可请星斗再落一次。」',
    discover: {
      type: 'card', count: 3, rerolls: 1, paidRerolls: 1, paidRerollJade: 25, upgradedChance: 0.3, fallbackJade: 35,
    },
  },
  {
    id: 'discover_relics', kind: 'discover', title: '古社遗宝', glyph: '宝', color: '#ffd27a',
    text: '荒社的供桌缓缓裂开，三件蒙尘的遗物在微光中浮现。社前的石狐低声道：「取走一件，余下的便随烟尘散去。若要重选，须得星辉再照一回。」',
    discover: {
      type: 'relic', count: 3, rerolls: 1, maxRarity: 2, fallbackJade: 45,
    },
  },
  {
    id: 'discover_potions', kind: 'discover', title: '百草丹房', glyph: '丹', color: '#9de08a',
    text: '丹炉余温未散，三只玉瓶在案上轻轻相碰。药师的留言写着：「三瓶之中只可取一瓶；炉火尚旺，可再炼一炉。」',
    discover: {
      type: 'potion', count: 3, rerolls: 1, fallbackJade: 30,
    },
  },
  // ---- v3.6: expanded random events (resolver: 'v2' → pure resolution in resolveEventOption below) ----
  {
    id: 'potion_alchemist', resolver: 'v2', title: '云游药师', glyph: '药', color: '#9de08a',
    text: '山道边的药摊支着一口小釜，云游药师用银匙搅着碧绿的药汁：「行路之人，总要备几瓶救命的药。买也好，替我试试新方子也好，随你。」',
    options: [
      { label: '买下一瓶药', hint: '花费 45 灵玉，获得 1 瓶随机药品；药品背包已满时不可选', effect: 'alchemist_buy', cost: 45, requiresPotionSpace: true },
      { label: '替他试饮新药', hint: '失去 6 点生命，获得 1 瓶随机药品；有 35% 几率再得 1 瓶。需生命高于 6 且背包未满', effect: 'alchemist_taste', hpCost: 6, requiresPotionSpace: true },
      { label: '拱手告辞', hint: '药师送你 10 灵玉作盘缠', effect: 'alchemist_leave' },
    ],
  },
  {
    id: 'cursed_chest', resolver: 'v2', title: '咒匣', glyph: '匣', color: '#b48cff',
    text: '古宅角落摆着一只黑漆木匣，缝隙间渗出丝丝黑气，匣面却用金线绣着「福祸相依」。你隐约听见匣中有宝物的轻响。',
    options: [
      { label: '徒手开匣', hint: '获得 1 件随机遗物（史诗或以下），但 1 张随机诅咒牌会缠上牌组；若已无可用遗物，改为获得 80 灵玉', effect: 'chest_curse' },
      { label: '贴上 30 灵玉的镇咒符', hint: '花费 30 灵玉，获得 1 件随机遗物（稀有或以下），不会沾染诅咒；无可用遗物时不可选', effect: 'chest_safe', cost: 30, requiresRelicMax: 1 },
      { label: '锁上匣子离开', hint: '不贪不惧，什么也不发生', effect: 'chest_leave' },
    ],
  },
  {
    id: 'dice_den', resolver: 'v2', title: '鬼市赌坊', glyph: '骰', color: '#ff9f5c',
    text: '灯笼半明半暗的鬼市深处，一张破旧赌桌后坐着无脸的庄家。骰盅在他掌中嗡嗡作响：「押灵玉，押寿数，赢了翻倍，输了别怨。」',
    options: [
      { label: '押 30 灵玉 · 一掷', hint: '掷骰定胜负：50% 赢回 90 灵玉，50% 失去押注的 30 灵玉', effect: 'dice_small', cost: 30 },
      { label: '押 60 灵玉 · 豪赌', hint: '掷骰定胜负：50% 赢回 150 灵玉，50% 失去押注的 60 灵玉', effect: 'dice_big', cost: 60 },
      { label: '押 8 点生命 · 搏命', hint: '无需灵玉：50% 赢得 70 灵玉，50% 失去 8 点生命（至少保留 1 点）。需生命高于 8', effect: 'dice_hp', requiresHpAbove: 8 },
      { label: '不赌 · 转身离开', hint: '鬼市的骰盅不是人人都该碰，什么也不发生', effect: 'dice_leave' },
    ],
  },
  {
    id: 'trial_of_blades', resolver: 'v2', title: '剑冢试炼', glyph: '炼', color: '#ffcf7a',
    text: '断剑如林的山谷里立着一块试剑石，石上刻着历代剑客留下的名字。你握紧兵刃，石面映出你此刻的牌组与心魔。',
    options: [
      { label: '以血淬炼 · 6 点生命', hint: '失去 6 点生命，随机升级 3 张卡牌；若已无可升级的牌，改为获得 50 灵玉。需生命高于 6', effect: 'trial_blood', hpCost: 6 },
      { label: '斩断心魔', hint: '移除牌组中的全部诅咒牌，并恢复 6 点生命；没有诅咒牌时不可选', effect: 'trial_purge', requiresCurse: true },
      { label: '带着旧剑离开', hint: '不试剑，什么也不发生', effect: 'trial_leave' },
    ],
  },
  {
    id: 'wanderer_trade', resolver: 'v2', title: '浪人货郎', glyph: '换', color: '#d8b98a',
    text: '一个背着巨大木箱的浪人拦住去路，箱上挂满了旧牌、布包与叮当作响的铜钱：「以物易物，各取所需。你身上的晦气，我也收。」',
    options: [
      { label: '以 2 张普通牌换 1 张稀有牌', hint: '移除牌组中 2 张随机未升级普通牌，获得 1 张随机稀有或史诗卡牌（已升级）。需牌组至少 12 张且普通牌不少于 2 张', effect: 'wanderer_swap', requiresBasics: 2 },
      { label: '把诅咒交给他', hint: '移除牌组中 1 张随机诅咒牌，获得 35 灵玉；没有诅咒牌时不可选', effect: 'wanderer_curse', requiresCurse: true },
      { label: '不做买卖 · 离开', hint: '货郎耸耸肩，继续赶路，什么也不发生', effect: 'wanderer_leave' },
    ],
  },
];
export const EVENT_MAP = Object.fromEntries(EVENTS.map((e) => [e.id, e]));

// ---------------- v3.6 event / discover helpers (pure, Node-testable) ----------------
const DISCOVER_CARD_RARITY_WEIGHT = [1, 0.8, 0.45, 0.17];
const DISCOVER_IDEAL_CURVE = [1, 3, 6, 5, 5, 3, 1, 0];
const DISCOVER_RELIC_RARITY_WEIGHT = [1, 0.75, 0.45, 0.18];
const DISCOVER_POTION_RARITY_WEIGHT = [1, 0.7, 0.4];

function cardCopyLimit(card) { return card.rarity === 3 ? 1 : 2; }
function weightedPick(cands, weightOf, rng) {
  const weights = cands.map(weightOf);
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return cands[Math.floor(rng() * cands.length)] || cands[0] || null;
  let roll = rng() * total;
  for (let i = 0; i < cands.length; i++) { roll -= weights[i]; if (roll <= 0) return cands[i]; }
  return cands[cands.length - 1];
}

/** Add a relic to the run (applies its run-level bonuses immediately). Returns the relic or null. */
export function grantRelicToRun(draft, relicId) {
  const run = draft?.campaign?.run;
  const relic = RELICS[relicId];
  if (!run || !relic) return null;
  if (!Array.isArray(run.relics)) run.relics = [];
  if (run.relics.includes(relicId)) return null;
  run.relics.push(relicId);
  const bonus = relicBonus([relicId]);
  if (bonus.maxHp > 0) { run.maxHp += bonus.maxHp; run.hp = Math.min(run.maxHp, (Number(run.hp) || 0) + bonus.maxHp); }
  if (bonus.bonusPacks > 0) draft.packTickets = (Number(draft.packTickets) || 0) + bonus.bonusPacks;
  return relic;
}

/** Add a random hero/neutral card from the event pool to the run deck. Returns the card definition or null. */
export function addRandomEventCard(draft, filter = null, upgraded = true, rng = Math.random) {
  const run = draft?.campaign?.run; if (!run) return null;
  const r = typeof rng === 'function' ? rng : Math.random;
  const cands = DECK_POOL.filter((c) => (c.hero === run.heroId || c.hero === 'neutral') && c.cost <= 8 && (!filter || filter(c)));
  if (!cands.length) return null;
  const c = cands[Math.floor(r() * cands.length)];
  run.deck.push({ cardId: c.id, upgraded: !!(upgraded && c.up) });
  return c;
}

/** Upgrade up to n random upgradable cards in the run deck. Returns the number upgraded. */
export function upgradeRandomCards(run, n, rng = Math.random) {
  const r = typeof rng === 'function' ? rng : Math.random;
  const idxs = (run?.deck || []).map((c, i) => ({ c, i })).filter(({ c }) => CARD_MAP[c.cardId]?.up && !c.upgraded).map(({ i }) => i);
  for (let i = idxs.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [idxs[i], idxs[j]] = [idxs[j], idxs[i]]; }
  const picked = idxs.slice(0, Math.max(0, Math.floor(Number(n) || 0)));
  for (const i of picked) run.deck[i].upgraded = true;
  return picked.length;
}

/** Add one random curse card to the run deck. Returns the curse card definition or null. */
export function addCurseToRun(run, rng = Math.random) {
  const r = typeof rng === 'function' ? rng : Math.random;
  const curses = CARDS.filter((c) => c.type === 'curse');
  if (!curses.length || !run) return null;
  const c = curses[Math.floor(r() * curses.length)];
  if (!Array.isArray(run.deck)) run.deck = [];
  run.deck.push({ cardId: c.id, upgraded: false });
  return c;
}

/**
 * Roll discover candidates for a campaign run.
 * `cfg`: { type: 'card'|'relic'|'potion', count, maxRarity, upgradedChance, forceUpgraded }.
 * `opts.exclude`: candidate keys from the previous offer (rerolls prefer fresh picks).
 * Cards obey the run's copy limits (2 copies / 1 legendary) and favor missing cost slots; relics are unowned;
 * potions require at least one free bag slot (full bag => no candidates).
 */
export function rollDiscoverCandidates(run, rng, cfg = {}, opts = {}) {
  const r = typeof rng === 'function' ? rng : Math.random;
  const type = cfg.type || 'card';
  const count = Math.max(1, Math.min(5, Math.floor(Number(cfg.count) || 3)));
  const exclude = new Set(Array.isArray(opts.exclude) ? opts.exclude : []);
  if (!run) return [];
  if (type === 'card') {
    const haveCounts = {};
    const haveByCost = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const d of run.deck || []) {
      const c = CARD_MAP[d?.cardId]; if (!c) continue;
      haveCounts[c.id] = (haveCounts[c.id] || 0) + 1;
      haveByCost[Math.min(7, c.cost || 0)] += 1;
    }
    const legalPool = DECK_POOL.filter((c) => (c.hero === run.heroId || c.hero === 'neutral') && c.cost <= 8 && (haveCounts[c.id] || 0) < cardCopyLimit(c));
    const pickedIds = new Set();
    const pickedCosts = new Set();
    const out = [];
    for (let slot = 0; slot < count; slot++) {
      let cands = legalPool.filter((c) => !pickedIds.has(c.id) && !exclude.has(`card:${c.id}`));
      if (!cands.length) cands = legalPool.filter((c) => !pickedIds.has(c.id));
      if (!cands.length) break;
      const freshCost = cands.filter((c) => !pickedCosts.has(Math.min(7, c.cost || 0)));
      const pool = freshCost.length ? freshCost : cands;
      const card = weightedPick(pool, (c) => {
        const cb = Math.min(7, c.cost || 0);
        const need = DISCOVER_IDEAL_CURVE[cb] - haveByCost[cb];
        let w = DISCOVER_CARD_RARITY_WEIGHT[c.rarity] ?? 0.3;
        w *= need > 0 ? 1 + Math.min(3, need) * 0.4 : 0.6;
        return Math.max(0.02, w);
      }, r);
      if (!card) break;
      pickedIds.add(card.id); pickedCosts.add(Math.min(7, card.cost || 0));
      const upgraded = !!(cfg.forceUpgraded || (r() < (Number(cfg.upgradedChance) || 0) && !!card.up));
      out.push({ kind: 'card', key: `card:${card.id}`, cardId: card.id, upgraded });
    }
    return out;
  }
  if (type === 'relic') {
    const maxRarity = cfg.maxRarity != null ? Math.max(0, Math.min(3, Math.floor(Number(cfg.maxRarity)))) : 2;
    const owned = Array.isArray(run.relics) ? run.relics : [];
    const picked = new Set();
    const out = [];
    for (let slot = 0; slot < count; slot++) {
      let pool = RELIC_LIST.filter((x) => x.rarity <= maxRarity && !owned.includes(x.id) && !picked.has(x.id) && !exclude.has(`relic:${x.id}`));
      if (!pool.length) pool = RELIC_LIST.filter((x) => x.rarity <= maxRarity && !owned.includes(x.id) && !picked.has(x.id));
      if (!pool.length) break;
      const relic = weightedPick(pool, (x) => DISCOVER_RELIC_RARITY_WEIGHT[x.rarity] || 0.2, r);
      if (!relic) break;
      picked.add(relic.id);
      out.push({ kind: 'relic', key: `relic:${relic.id}`, relicId: relic.id });
    }
    return out;
  }
  if (type === 'potion') {
    if (normalizePotions(run.potions).length >= POTION_CAPACITY) return [];
    const picked = new Set();
    const out = [];
    for (let slot = 0; slot < count; slot++) {
      let pool = POTION_LIST.filter((p) => !picked.has(p.id) && !exclude.has(`potion:${p.id}`));
      if (!pool.length) pool = POTION_LIST.filter((p) => !picked.has(p.id));
      if (!pool.length) break;
      const potion = weightedPick(pool, (p) => DISCOVER_POTION_RARITY_WEIGHT[p.rarity] ?? 0.5, r);
      if (!potion) break;
      picked.add(potion.id);
      out.push({ kind: 'potion', key: `potion:${potion.id}`, potionId: potion.id });
    }
    return out;
  }
  return [];
}

/** Apply a chosen discover candidate to the profile draft. Re-validates legality (copy limit, ownership, bag space). */
export function applyDiscoverChoice(draft, candidate) {
  const run = draft?.campaign?.run;
  if (!run || !candidate) return { ok: false, error: '没有进行中的远征' };
  if (candidate.kind === 'card') {
    const card = CARD_MAP[candidate.cardId];
    if (!card || !card.collectible || card.token || card.unplayable || !['unit', 'spell', 'gear'].includes(card.type)) return { ok: false, error: '未知卡牌' };
    if (!(card.hero === run.heroId || card.hero === 'neutral')) return { ok: false, error: '这张牌不属于当前角色的牌池' };
    const have = (run.deck || []).filter((d) => d.cardId === card.id).length;
    if (have >= cardCopyLimit(card)) return { ok: false, error: `「${card.name}」已达持有上限（${cardCopyLimit(card)} 张）` };
    const upgraded = !!(candidate.upgraded && card.up);
    run.deck.push({ cardId: card.id, upgraded });
    return { ok: true, kind: 'card', message: `获得${upgraded ? '已升级的' : ''}卡牌「${card.name}」` };
  }
  if (candidate.kind === 'relic') {
    const relic = RELICS[candidate.relicId];
    if (!relic) return { ok: false, error: '未知遗物' };
    if ((run.relics || []).includes(relic.id)) return { ok: false, error: '已拥有该遗物' };
    grantRelicToRun(draft, relic.id);
    return { ok: true, kind: 'relic', message: `获得遗物「${relic.name}」` };
  }
  if (candidate.kind === 'potion') {
    const potion = POTIONS[candidate.potionId];
    if (!potion) return { ok: false, error: '未知药品' };
    const res = addPotionToRun(run, potion.id);
    if (!res.ok) return { ok: false, error: res.error || '药品背包已满' };
    return { ok: true, kind: 'potion', message: `获得药品「${potion.name}」` };
  }
  return { ok: false, error: '未知的发现选项' };
}

/** Consolation when a discover offer is empty (relic pool exhausted / potion bag full / deck at copy limits). */
export function grantDiscoverFallback(draft, cfg = {}) {
  const run = draft?.campaign?.run;
  if (!run) return { ok: false, error: '没有进行中的远征', jade: 0, message: '' };
  const jade = Math.max(0, Math.floor(Number(cfg.fallbackJade) || 0));
  if (jade > 0) draft.jade = (Number(draft.jade) || 0) + jade;
  return { ok: true, jade, message: jade > 0 ? `发现之地已无可取之物，改获 ${jade} 灵玉` : '此地已无可取之物' };
}

function findEventOption(eventId, optionIndex) {
  const ev = EVENTS.find((e) => e.id === eventId);
  const opt = ev?.options?.[optionIndex];
  return ev && opt ? { ev, opt } : null;
}
function hasCurseInDeck(run) { return (run?.deck || []).some((d) => CARD_MAP[d?.cardId]?.type === 'curse'); }
function basicTradeIdxs(run) {
  return (run?.deck || []).map((d, i) => ({ d, i })).filter(({ d }) => { const c = CARD_MAP[d?.cardId]; return c && c.type !== 'curse' && c.rarity === 0 && !d.upgraded; }).map(({ i }) => i);
}
function hasUnownedRelic(run, maxRarity) {
  const owned = Array.isArray(run?.relics) ? run.relics : [];
  return RELIC_LIST.some((x) => x.rarity <= maxRarity && !owned.includes(x.id));
}

/** Read-only option availability for v2 events (jade/hp/potion-space/relic/curse requirements). */
export function eventOptionStatus(draft, eventId, optionIndex) {
  const found = findEventOption(eventId, optionIndex);
  if (!found) return { ok: false, error: '未知选项' };
  const { opt } = found;
  const run = draft?.campaign?.run;
  if (!run) return { ok: false, error: '没有进行中的远征' };
  if (opt.cost && (Number(draft.jade) || 0) < opt.cost) return { ok: false, error: '灵玉不足' };
  if (opt.hpCost && (Number(run.hp) || 0) <= opt.hpCost) return { ok: false, error: '生命不足' };
  if (opt.requiresHpAbove != null && (Number(run.hp) || 0) <= opt.requiresHpAbove) return { ok: false, error: '生命不足' };
  if (opt.requiresPotionSpace && normalizePotions(run.potions).length >= POTION_CAPACITY) return { ok: false, error: '药品背包已满' };
  if (opt.requiresCurse && !hasCurseInDeck(run)) return { ok: false, error: '牌组中没有诅咒牌' };
  if (opt.requiresRelicMax != null && !hasUnownedRelic(run, opt.requiresRelicMax)) return { ok: false, error: '没有可获得的遗物' };
  if (opt.requiresBasics != null) {
    if ((run.deck || []).length < 12) return { ok: false, error: '牌组太薄（需至少 12 张）' };
    if (basicTradeIdxs(run).length < opt.requiresBasics) return { ok: false, error: '普通牌不足' };
  }
  return { ok: true };
}

/**
 * Resolve a v2 event option on the profile draft: validates & pays costs, applies the effect, returns
 * { ok, message } or { ok:false, error }. `opts.rng` can be injected for deterministic tests.
 */
export function resolveEventOption(draft, eventId, optionIndex, opts = {}) {
  const found = findEventOption(eventId, optionIndex);
  if (!found) return { ok: false, error: '未知选项' };
  const { ev, opt } = found;
  if (ev.resolver !== 'v2') return { ok: false, error: '该事件由旧流程结算' };
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const run = draft?.campaign?.run;
  if (!run) return { ok: false, error: '没有进行中的远征' };
  const status = eventOptionStatus(draft, eventId, optionIndex);
  if (!status.ok) return status;
  if (!Array.isArray(run.deck)) run.deck = [];
  if (!Array.isArray(run.relics)) run.relics = [];
  run.potions = normalizePotions(run.potions);
  // Pay validated costs up front.
  let paidJade = 0; let paidHp = 0;
  if (opt.cost) { draft.jade = (Number(draft.jade) || 0) - opt.cost; paidJade = opt.cost; }
  if (opt.hpCost) { const loss = Math.min(opt.hpCost, Math.max(0, run.hp - 1)); run.hp -= loss; paidHp = loss; }
  const refund = () => { if (paidJade) draft.jade = (Number(draft.jade) || 0) + paidJade; if (paidHp) run.hp = Math.min(run.maxHp, run.hp + paidHp); };
  switch (opt.effect) {
    case 'alchemist_buy': {
      const p = randomPotion(rng);
      if (!p) { refund(); return { ok: false, error: '药师的药釜空了' }; }
      const added = addPotionToRun(run, p.id);
      if (!added.ok) { refund(); return { ok: false, error: added.error || '药品背包已满' }; }
      return { ok: true, message: `花费 ${paidJade} 灵玉，获得药品「${p.name}」` };
    }
    case 'alchemist_taste': {
      const names = [];
      const p1 = randomPotion(rng);
      if (p1 && addPotionToRun(run, p1.id).ok) names.push(p1.name);
      if (names.length && rng() < 0.35) {
        const p2 = randomPotion(rng);
        if (p2 && addPotionToRun(run, p2.id).ok) names.push(p2.name);
      }
      if (!names.length) { refund(); return { ok: true, message: '新药入喉，药师大汗淋漓地退还了你的血——什么也没发生' }; }
      return { ok: true, message: `试饮新药，失去 ${paidHp} 点生命，获得药品${names.map((n) => `「${n}」`).join('、')}` };
    }
    case 'alchemist_leave': {
      draft.jade = (Number(draft.jade) || 0) + 10;
      return { ok: true, message: '药师送你 10 灵玉作盘缠' };
    }
    case 'chest_curse': {
      const rel = randomRelic(rng, (x) => x.rarity <= 2 && !run.relics.includes(x.id));
      if (rel) {
        grantRelicToRun(draft, rel.id);
        const curse = addCurseToRun(run, rng);
        return { ok: true, message: `获得遗物「${rel.name}」${curse ? `，诅咒「${curse.name}」缠上牌组` : ''}` };
      }
      draft.jade = (Number(draft.jade) || 0) + 80;
      return { ok: true, message: '匣中已无遗物，只余 80 灵玉' };
    }
    case 'chest_safe': {
      const rel = randomRelic(rng, (x) => x.rarity <= 1 && !run.relics.includes(x.id));
      if (!rel) { refund(); return { ok: false, error: '已无可获得的遗物' }; }
      grantRelicToRun(draft, rel.id);
      return { ok: true, message: `镇住黑气，花费 ${paidJade} 灵玉，获得遗物「${rel.name}」` };
    }
    case 'chest_leave':
      return { ok: true, message: '你锁上匣子，转身离开' };
    case 'dice_small': {
      if (rng() < 0.5) { draft.jade = (Number(draft.jade) || 0) + 90; return { ok: true, message: '骰盅一开，庄家推来 90 灵玉（净赚 60）', win: true }; }
      return { ok: true, message: '骰子停在小点，30 灵玉被庄家收走', win: false };
    }
    case 'dice_big': {
      if (rng() < 0.5) { draft.jade = (Number(draft.jade) || 0) + 150; return { ok: true, message: '豪赌得手，庄家推来 150 灵玉（净赚 90）', win: true }; }
      return { ok: true, message: '豪赌失手，60 灵玉被庄家收走', win: false };
    }
    case 'dice_hp': {
      if (rng() < 0.5) { draft.jade = (Number(draft.jade) || 0) + 70; return { ok: true, message: '以命相搏，赢回 70 灵玉', win: true }; }
      const loss = Math.min(8, Math.max(0, run.hp - 1)); run.hp -= loss;
      return { ok: true, message: `赌运不济，失去 ${loss} 点生命`, win: false };
    }
    case 'dice_leave':
      return { ok: true, message: '你离开了赌桌' };
    case 'trial_blood': {
      const n = upgradeRandomCards(run, 3, rng);
      if (!n) { draft.jade = (Number(draft.jade) || 0) + 50; return { ok: true, message: `失去 ${paidHp} 点生命，试剑石微微发光；已无可升级的牌，改获 50 灵玉` }; }
      return { ok: true, message: `失去 ${paidHp} 点生命，以血淬炼，升级了 ${n} 张卡牌` };
    }
    case 'trial_purge': {
      const curses = (run.deck || []).filter((d) => CARD_MAP[d?.cardId]?.type === 'curse').length;
      if (!curses) return { ok: false, error: '牌组中没有诅咒牌' };
      run.deck = run.deck.filter((d) => CARD_MAP[d?.cardId]?.type !== 'curse');
      const before = run.hp; run.hp = Math.min(run.maxHp, run.hp + 6);
      return { ok: true, message: `斩去心魔，移除 ${curses} 张诅咒牌，恢复 ${run.hp - before} 点生命` };
    }
    case 'trial_leave':
      return { ok: true, message: '你没有试剑' };
    case 'wanderer_swap': {
      const idxs = basicTradeIdxs(run);
      if (idxs.length < 2) return { ok: false, error: '普通牌不足' };
      for (let i = idxs.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [idxs[i], idxs[j]] = [idxs[j], idxs[i]]; }
      const removeIdx = idxs.slice(0, 2).sort((a, b) => b - a);
      const removedNames = removeIdx.map((i) => CARD_MAP[run.deck[i].cardId]?.name || '卡牌');
      for (const i of removeIdx) run.deck.splice(i, 1);
      const c = addRandomEventCard(draft, (x) => x.rarity >= 1 && x.rarity <= 2, true, rng);
      if (!c) { draft.jade = (Number(draft.jade) || 0) + 45; return { ok: true, message: `以「${removedNames.join('」「')}」换来 45 灵玉` }; }
      return { ok: true, message: `以「${removedNames.join('」「')}」换得${c.up ? '已升级的' : ''}「${c.name}」` };
    }
    case 'wanderer_curse': {
      const idxs = (run.deck || []).map((d, i) => ({ d, i })).filter(({ d }) => CARD_MAP[d?.cardId]?.type === 'curse').map(({ i }) => i);
      if (!idxs.length) return { ok: false, error: '牌组中没有诅咒牌' };
      const pickIdx = idxs[Math.floor(rng() * idxs.length)];
      const name = CARD_MAP[run.deck[pickIdx].cardId]?.name || '诅咒牌';
      run.deck.splice(pickIdx, 1);
      draft.jade = (Number(draft.jade) || 0) + 35;
      return { ok: true, message: `货郎收走诅咒「${name}」，你获得 35 灵玉` };
    }
    case 'wanderer_leave':
      return { ok: true, message: '货郎耸耸肩，继续赶路' };
    default:
      return { ok: false, error: '未知的奇遇效果' };
  }
}

// ---------------- achievements ----------------
// Collection goals are derived from the current pool (ALL_CARDS in store = collectible && !token),
// so they stay reachable when the card set shrinks. Achievement IDs stay stable for old saves.
const COLLECTIBLE_TOTAL = CARDS.filter((c) => c.collectible && !c.token).length;
const LEGENDARY_TOTAL = CARDS.filter((c) => c.collectible && !c.token && c.rarity === 3).length;
const OWN_GOAL_1 = Math.round(COLLECTIBLE_TOTAL * 0.25);
const OWN_GOAL_2 = Math.round(COLLECTIBLE_TOTAL * 0.55);
const LEGEND_GOAL_1 = Math.max(1, Math.ceil(LEGENDARY_TOTAL * 0.4));
export const ACHIEVEMENTS = [
  { id: 'first_win', name: '初出茅庐', desc: '赢得第 1 场战斗', glyph: '初', goal: 1, metric: 'totalWins', reward: { jade: 60 }, cat: '战斗' },
  { id: 'wins_25', name: '百战不殆', desc: '累计赢得 25 场战斗', glyph: '战', goal: 25, metric: 'totalWins', reward: { jade: 200 }, cat: '战斗' },
  { id: 'wins_100', name: '常胜将军', desc: '累计赢得 100 场战斗', glyph: '胜', goal: 100, metric: 'totalWins', reward: { jade: 500, title: '常胜将军' }, cat: '战斗' },
  { id: 'act1', name: '踏破樱落城', desc: '通关第一章「樱落城」', glyph: '樱', goal: 1, metric: 'actsCleared', reward: { jade: 150 }, cat: '远征' },
  { id: 'act2', name: '走出幽狐林', desc: '通关第二章「幽狐林」', glyph: '狐', goal: 2, metric: 'actsCleared', reward: { jade: 250 }, cat: '远征' },
  { id: 'clear_run', name: '登顶天守阁', desc: '完整通关一次远征', glyph: '天', goal: 1, metric: 'campaignClears', reward: { jade: 1000, title: '神代行者' }, cat: '远征' },
  { id: 'runs_10', name: '百折不挠', desc: '开始 10 次远征', glyph: '志', goal: 10, metric: 'runsStarted', reward: { jade: 200 }, cat: '远征' },
  { id: 'elite_10', name: '精英猎手', desc: '击败 10 个精英敌人', glyph: '精', goal: 10, metric: 'eliteWins', reward: { jade: 150 }, cat: '战斗' },
  { id: 'boss_10', name: '弑神者', desc: '击败 10 个首领', glyph: '弑', goal: 10, metric: 'bossWins', reward: { jade: 300, title: '弑神者' }, cat: '战斗' },
  { id: 'cards_50', name: '初试锋芒', desc: '累计打出 50 张牌', glyph: '牌', goal: 50, metric: 'cardsPlayed', reward: { jade: 80 }, cat: '技巧' },
  { id: 'cards_500', name: '出牌如流', desc: '累计打出 500 张牌', glyph: '流', goal: 500, metric: 'cardsPlayed', reward: { jade: 200 }, cat: '技巧' },
  { id: 'cards_2000', name: '千锤百炼', desc: '累计打出 2000 张牌', glyph: '炼', goal: 2000, metric: 'cardsPlayed', reward: { jade: 500, title: '千锤百炼' }, cat: '技巧' },
  { id: 'summon_100', name: '召唤师', desc: '累计召唤 100 个单位', glyph: '召', goal: 100, metric: 'unitsSummoned', reward: { jade: 120 }, cat: '技巧' },
  { id: 'summon_1000', name: '千军万马', desc: '累计召唤 1000 个单位', glyph: '军', goal: 1000, metric: 'unitsSummoned', reward: { jade: 350 }, cat: '技巧' },
  { id: 'damage_1000', name: '破坏之王', desc: '累计造成 1000 点伤害', glyph: '破', goal: 1000, metric: 'damageDealt', reward: { jade: 120 }, cat: '战斗' },
  { id: 'damage_20000', name: '破坏神', desc: '累计造成 20000 点伤害', glyph: '坏', goal: 20000, metric: 'damageDealt', reward: { jade: 400, title: '破坏神' }, cat: '战斗' },
  { id: 'spells_200', name: '法术大师', desc: '累计打出 200 张法术牌', glyph: '法', goal: 200, metric: 'spellsPlayed', reward: { jade: 200 }, cat: '技巧' },
  { id: 'gears_100', name: '武装到牙齿', desc: '累计打出 100 张装备牌', glyph: '装', goal: 100, metric: 'gearsPlayed', reward: { jade: 150 }, cat: '技巧' },
  { id: 'curses_20', name: '诅咒缠身', desc: '累计打出 20 张诅咒牌', glyph: '咒', goal: 20, metric: 'cursesPlayed', reward: { jade: 120 }, cat: '趣味' },
  { id: 'heal_2000', name: '疗愈之心', desc: '累计恢复 2000 点生命', glyph: '愈', goal: 2000, metric: 'healingDone', reward: { jade: 200 }, cat: '技巧' },
  { id: 'own_100', name: '收藏家', desc: `收集 ${OWN_GOAL_1} 张不同卡牌`, glyph: '藏', goal: OWN_GOAL_1, metric: 'cardsOwned', reward: { jade: 150 }, cat: '收藏' },
  { id: 'own_300', name: '图鉴达人', desc: `收集 ${OWN_GOAL_2} 张不同卡牌`, glyph: '鉴', goal: OWN_GOAL_2, metric: 'cardsOwned', reward: { jade: 300 }, cat: '收藏' },
  { id: 'own_600', name: '万象图鉴', desc: `集齐全部 ${COLLECTIBLE_TOTAL} 张不同卡牌`, glyph: '万', goal: COLLECTIBLE_TOTAL, metric: 'cardsOwned', reward: { jade: 800, title: '万象收藏家' }, cat: '收藏' },
  { id: 'legend_10', name: '传说猎手', desc: `收集 ${LEGEND_GOAL_1} 张不同传说卡牌`, glyph: '传', goal: LEGEND_GOAL_1, metric: 'legendariesOwned', reward: { jade: 300 }, cat: '收藏' },
  { id: 'legend_30', name: '欧皇附体', desc: `收集全部 ${LEGENDARY_TOTAL} 张不同传说卡牌`, glyph: '欧', goal: LEGENDARY_TOTAL, metric: 'legendariesOwned', reward: { jade: 800, title: '天选之人' }, cat: '收藏' },
  { id: 'packs_50', name: '开包达人', desc: '累计开启 50 个卡包', glyph: '包', goal: 50, metric: 'packsOpened', reward: { jade: 200 }, cat: '收藏' },
  { id: 'packs_200', name: '开包狂魔', desc: '累计开启 200 个卡包', glyph: '狂', goal: 200, metric: 'packsOpened', reward: { jade: 500 }, cat: '收藏' },
  { id: 'ranked_5', name: '排位新星', desc: '赢得 5 场排位对战', glyph: '星', goal: 5, metric: 'rankedWins', reward: { jade: 150 }, cat: '排位' },
  { id: 'ranked_50', name: '天梯霸主', desc: '赢得 50 场排位对战', glyph: '梯', goal: 50, metric: 'rankedWins', reward: { jade: 500, title: '天梯霸主' }, cat: '排位' },
  { id: 'streak_5', name: '连胜达人', desc: '排位中取得 5 连胜', glyph: '连', goal: 5, metric: 'bestStreak', reward: { jade: 200 }, cat: '排位' },
  { id: 'streak_10', name: '十连胜', desc: '排位中取得 10 连胜', glyph: '十', goal: 10, metric: 'bestStreak', reward: { jade: 400, title: '不败传说' }, cat: '排位' },
  { id: 'tier_gold', name: '黄金段位', desc: '排位达到黄金段位', glyph: '金', goal: 3, metric: 'maxTier', reward: { jade: 200 }, cat: '排位' },
  { id: 'tier_master', name: '大师之境', desc: '排位达到大师段位', glyph: '师', goal: 6, metric: 'maxTier', reward: { jade: 500, title: '大师' }, cat: '排位' },
  { id: 'tier_kami', name: '神域降临', desc: '排位达到神域段位', glyph: '域', goal: 7, metric: 'maxTier', reward: { jade: 1000, title: '神域之主' }, cat: '排位' },
  { id: 'heroes_5', name: '五刀流', desc: '使用全部 5 位角色各赢得至少 1 场战斗', glyph: '五', goal: 5, metric: 'heroesWon', reward: { jade: 300, title: '五刀流' }, cat: '战斗' },
  { id: 'shards_2000', name: '星屑富翁', desc: '累计获得 2000 星屑', glyph: '屑', goal: 2000, metric: 'shardsEarned', reward: { jade: 200 }, cat: '收藏' },
];
export const ACH_MAP = Object.fromEntries(ACHIEVEMENTS.map((a) => [a.id, a]));

// ---------------- packs ----------------
export const PACK_COST = 120;
export const PACK_TEN_COST = 1080;
export const RARITY_INFO = [
  { idx: 0, name: '普通', color: '#cfd6e4', glow: '#8fa0b8', shards: 8, craft: 30, packOdds: 0.58 },
  { idx: 1, name: '稀有', color: '#6fd5ff', glow: '#3aa8e8', shards: 20, craft: 80, packOdds: 0.30 },
  { idx: 2, name: '史诗', color: '#d9a0ff', glow: '#9b5cff', shards: 60, craft: 250, packOdds: 0.095 },
  { idx: 3, name: '传说', color: '#ffd166', glow: '#ff9d2e', shards: 250, craft: 800, packOdds: 0.025 },
];
export const PACK_CARDS_PER = 5;

// ---------------- enemy generator for campaign ----------------
export function makeCampaignEnemy(actIdx, floorIdx, nodeType, seed = 1, opts = {}) {
  const rng = mulberry((seed ^ (actIdx * 7919 + floorIdx * 131 + nodeType.length * 17)) >>> 0);
  const act = ACTS[actIdx];
  let profile;
  if (nodeType === 'boss') profile = { ...act.boss, id: 'boss_' + act.id, glyph: act.boss.glyph, color: act.boss.color };
  else if (nodeType === 'elite') profile = { ...ELITE_POOL[Math.floor(rng() * ELITE_POOL.length)] };
  else profile = { ...BATTLE_ENEMY_POOL[Math.floor(rng() * BATTLE_ENEMY_POOL.length)] };
  // Campaign trial easing. Tiers 0-3 are normal difficulty relief; 4-8 are deliberately generous
  // "route guarantee" tiers used only when the real-engine route simulation cannot find a clear otherwise.
  const ease = Math.max(0, Math.min(8, opts.ease || 0));
  const easeHp = [1, 0.85, 0.72, 0.6, 0.5, 0.4, 0.32, 0.24, 0.18][ease], easeLevel = ease;
  const tierMul = nodeType === 'boss' ? 1.32 : nodeType === 'elite' ? 1.14 : 0.9;
  let hp = Math.max(6, Math.round((24 + actIdx * 4 + floorIdx * 1.5) * tierMul * easeHp));
  let deckSize = Math.max(10, 12 + actIdx * 2 + Math.floor(floorIdx * 0.8) + (nodeType === 'elite' ? 2 : nodeType === 'boss' ? 4 : 0) - ease * 2);
  let quality = Math.max(0, Math.min(1.2, 0.02 + actIdx * 0.2 + floorIdx * 0.025 + (nodeType === 'elite' ? 0.15 : nodeType === 'boss' ? 0.25 : 0) - ease * 0.12));
  let upgrades = Math.max(0, Math.min(1, 0.04 + actIdx * 0.12 + floorIdx * 0.03 + (nodeType === 'elite' ? 0.15 : nodeType === 'boss' ? 0.25 : 0) - ease * 0.1));
  const baseLevel = nodeType === 'boss' ? Math.min(4, 2 + actIdx) : nodeType === 'elite' ? Math.min(4, 2 + actIdx) : Math.min(3, 1 + actIdx);
  const botLevel = Math.max(1, baseLevel - easeLevel);
  const heroId = profile.hero === 'neutral' ? 'onmyo' : profile.hero;
  const arch = profile.arch || (ARCHETYPE_KEYS[heroId] ? ARCHETYPE_KEYS[heroId][0] : 'thunder');
  const deck = autoDeck(heroId, arch, Math.max(14, Math.min(28, deckSize)), (hashSeed(`campaign:${actIdx}:${floorIdx}:${profile.name}:${seed}`) % 99991) + 3, quality, upgrades);
  return {
    profile, heroId, arch, deck, hp, botLevel, nodeType,
    mods: nodeType === 'boss' ? [{ type: 'startShield', value: Math.max(0, 2 + actIdx * 2 - ease) }] : nodeType === 'elite' && actIdx >= 1 ? [{ type: 'unitAtk', value: 1 }] : [],
    rewardJade: (nodeType === 'boss' ? 160 : nodeType === 'elite' ? 100 : 62) + actIdx * 15 + Math.floor(floorIdx * 2),
  };
}

// pick a card reward from the player's hero + neutral card pool with rarity weighting
export function rollCardReward(heroId, rng, opts = {}) {
  const { count = 3, elite = false, boss = false, collection = null } = opts;
  const pool = DECK_POOL.filter((c) => (c.hero === heroId || c.hero === 'neutral') && c.cost <= 8);
  const picks = [];
  const guard = 0;
  let tries = 0;
  while (picks.length < count && tries++ < 200) {
    const r = rng();
    let rarity;
    const roll = elite || boss ? r * 1.15 : r;
    if (roll < 0.5) rarity = 0; else if (roll < 0.82) rarity = 1; else if (roll < 0.96) rarity = 2; else rarity = 3;
    const cands = pool.filter((c) => c.rarity === rarity && !picks.some((p) => p.cardId === c.id));
    if (!cands.length) continue;
    const c = cands[Math.floor(rng() * cands.length)];
    let upgraded = boss ? true : rng() < (elite ? 0.35 : 0.12);
    if (collection && collection[c.id] && !boss) upgraded = true; // owned cards enter upgraded — collection matters
    picks.push({ cardId: c.id, upgraded });
  }
  return picks;
}

export function rollPack(u, rng, opts = {}) {
  const pool = DECK_POOL.filter((c) => !c.unplayable);
  const byRarity = [[], [], [], []];
  for (const c of pool) byRarity[c.rarity].push(c);
  const candsFor = (rarity) => {
    if (byRarity[rarity]?.length) return byRarity[rarity];
    for (let d = 1; d <= 3; d++) {
      if (byRarity[rarity + d]?.length) return byRarity[rarity + d];
      if (byRarity[rarity - d]?.length) return byRarity[rarity - d];
    }
    return pool;
  };
  const odds = RARITY_INFO.map((r) => r.packOdds);
  const rollRarity = (r) => {
    let acc = 0;
    for (let i = 0; i < odds.length; i++) { acc += odds[i]; if (r < acc) return i; }
    return odds.length - 1;
  };
  const cards = [];
  const n = PACK_CARDS_PER;
  for (let i = 0; i < n; i++) {
    let rarity = 0;
    const r = rng();
    if (i === n - 1) {
      // last card is rare or better
      rarity = r < 0.72 ? 1 : r < 0.94 ? 2 : 3;
    } else {
      rarity = rollRarity(r);
    }
    if (i === n - 1 && opts.minRarity != null && rarity < opts.minRarity) rarity = opts.minRarity;
    let cands = candsFor(rarity);
    // slight preference for the selected hero's cards and neutral
    if (opts.hero && rng() < 0.45) {
      const themed = cands.filter((c) => c.hero === opts.hero || c.hero === 'neutral');
      if (themed.length) cands = themed;
    }
    const card = cands[Math.floor(rng() * cands.length)];
    cards.push(card.id);
  }
  return cards;
}
