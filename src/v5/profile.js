// KAMIDAI v5.1 · 收藏 / 金币 / 卡包 / 构筑 / 天梯 / 竞技场 / 乱斗（本地持久化）
import { V5_CARDS, V5_CARD_LIST, CLASSES, STARTER_DECKS, HEROES } from './cards.js';

const KEY = 'kamidai_v5_profile_v1';

export const RARITY_ODDS = [
  { r: 'legendary', p: 0.025 },
  { r: 'epic', p: 0.08 },
  { r: 'rare', p: 0.24 },
  { r: 'common', p: 1 },
];

// 本作原创卡牌进入卡包/收藏/竞技场；炉石译制卡由对应炉石英雄直接使用，不稀释原版卡包
function collectiblePool(rarity = null) {
  return V5_CARD_LIST.filter((c) => !c.hs && c.cls !== 'token' && !c.token && c.id !== 'coin' && c.rarity !== 'unused' && (!rarity || c.rarity === rarity)).map((c) => c.id);
}

export function defaultProfile() {
  const p = {
    v: 1, coins: 350, dust: 120, packs: 5, owned: {}, decks: [], mmr: 1200, wins: 0, losses: 0, arena: null, brawlDone: false,
    totalPacks: 0, bestWin: 0,
  };
  // 初始收藏：每个职业的起始牌组 + 少量中立牌（保证可以立刻组牌 / 开包有重复卡分尘）
  for (const hero of CLASSES) for (const id of STARTER_DECKS[hero]) p.owned[id] = Math.min(2, (p.owned[id] || 0) + 1);
  for (const id of ['n_foxcub', 'n_torii', 'n_insight', 'n_foxfire', 'n_bolt']) p.owned[id] = Math.max(p.owned[id] || 0, 2);
  p.decks = CLASSES.map((hero) => ({ id: 'starter_' + hero, name: '初始构筑 · ' + (HEROES[hero]?.short || hero), heroId: hero, cards: [...STARTER_DECKS[hero]] }));
  return p;
}

export function loadProfile() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultProfile();
    const p = JSON.parse(raw);
    if (!p || p.v !== 1) return defaultProfile();
    const d = defaultProfile();
    const decks = (Array.isArray(p.decks) && p.decks.length ? p.decks : d.decks).slice();
    // v5.3 迁移：为旧存档补上 11 位炉石英雄的初始牌组；v6 迁移：旧版非 30 张的初始牌组升级为 v6 30 张合法牌组
    for (const hero of CLASSES) {
      const i = decks.findIndex((x) => x.heroId === hero && x.id === 'starter_' + hero);
      if (i < 0) decks.push({ id: 'starter_' + hero, name: '初始构筑 · ' + (HEROES[hero]?.short || hero), heroId: hero, cards: [...STARTER_DECKS[hero]] });
      else if ((decks[i].cards || []).length !== STARTER_DECKS[hero].length && (decks[i].cards || []).length < 30) decks[i] = { ...decks[i], cards: [...STARTER_DECKS[hero]] };
    }
    return { ...d, ...p, owned: p.owned || {}, decks };
  } catch (e) { return defaultProfile(); }
}
export function saveProfile(p) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) { /* ignore */ }
}

export function ownedCount(p, id) { return p.owned?.[id] || 0; }

function rollCard(rng) {
  const roll = rng();
  let acc = 0, rarity = 'common';
  for (const o of RARITY_ODDS) { acc += o.p; if (roll <= acc) { rarity = o.r; break; } }
  const pool = collectiblePool(rarity);
  const id = pool[Math.floor(rng() * pool.length)] || 'n_foxcub';
  return { cardId: id, rarity, new: false, dust: 0 };
}

/** 打开一包（5 张），返回抽到的卡；自动加入收藏，重复卡分解为奥术之尘 */
export function openPack(p, seed = Date.now()) {
  const rng = (() => { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const cards = [];
  let hasRare = false;
  for (let i = 0; i < 5; i++) {
    let c = rollCard(rng);
    if (i === 4 && !hasRare) c = { ...rollCard(rng), rarity: 'rare', cardId: collectiblePool('rare')[Math.floor(rng() * collectiblePool('rare').length)] };
    if (c.rarity !== 'common') hasRare = true;
    const max = c.rarity === 'legendary' ? 1 : 2;
    const cur = p.owned[c.cardId] || 0;
    if (cur >= max) {
      c.new = false;
      c.dust = { common: 5, rare: 20, epic: 100, legendary: 400 }[c.rarity] || 5;
      p.dust += c.dust;
    } else {
      c.new = true; p.owned[c.cardId] = cur + 1;
    }
    cards.push(c);
  }
  p.totalPacks = (p.totalPacks || 0) + 1;
  return cards;
}

export function buyPack(p) {
  if (p.coins < 100) return false;
  p.coins -= 100; p.packs = (p.packs || 0) + 1; return true;
}

export function addDeck(p, heroId, cards, name = null, extra = null) {
  const deck = { id: 'd' + Date.now().toString(36), name: name || `自定义牌组 ${p.decks.length + 1}`, heroId, cards: [...cards] };
  if (extra && typeof extra === 'object') {
    for (const k of ['sideboard', 'zilliax', 'format']) {
      if (extra[k] != null) deck[k] = Array.isArray(extra[k]) ? [...extra[k]] : extra[k];
    }
  }
  p.decks.push(deck); return deck;
}
export function removeDeck(p, id) { p.decks = p.decks.filter((d) => d.id !== id); }
export function deckById(p, id) { return p.decks.find((d) => d.id === id) || null; }

export const RANK_TIERS = [
  { min: 0, name: '青铜', color: '#b58a5a' }, { min: 1100, name: '白银', color: '#c8d2dc' }, { min: 1300, name: '黄金', color: '#ffd166' },
  { min: 1500, name: '白金', color: '#8fe3d0' }, { min: 1700, name: '钻石', color: '#8cb8ff' }, { min: 1900, name: '传说', color: '#ff9a4c' },
];
export function rankOf(mmr) {
  let r = RANK_TIERS[0];
  for (const t of RANK_TIERS) if (mmr >= t.min) r = t;
  return r;
}

export const BRAWL_RULES = [
  { id: 'surge', name: '法力奔涌', desc: '每回合额外获得 1 点法力水晶（上限仍为 10）。', opts: { extraMana: 1 } },
  { id: 'fortress', name: '铁壁对决', desc: '双方英雄开局获得 10 点护甲。', opts: { bothArmor: 10 } },
  { id: 'storm', name: '风暴起手', desc: '双方起手额外多抽 2 张牌。', opts: { extraCards: 2 } },
];
export function brawlOfWeek(date = new Date()) {
  const week = Math.floor(date.getTime() / (7 * 86400000));
  return BRAWL_RULES[week % BRAWL_RULES.length];
}

// ---------------------------------------------------------------- 竞技场
export function startArena(heroId, seed = Date.now()) {
  const rng = (() => { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const pool = collectiblePool();
  const choices = [];
  for (let i = 0; i < 8; i++) {
    const triple = []; const used = new Set();
    for (let j = 0; j < 3; j++) { let id; let g = 0; do { id = pool[Math.floor(rng() * pool.length)]; } while (used.has(id) && g++ < 40); used.add(id); triple.push(id); }
    choices.push(triple);
  }
  return { heroId, picks: [], step: 0, choices, deck: [], wins: 0, losses: 0, seed };
}
export function arenaPick(arena, cardId) {
  if (!arena || arena.step >= arena.choices.length) return false;
  if (!arena.choices[arena.step].includes(cardId)) return false;
  arena.picks.push(cardId); arena.deck.push(cardId, cardId); arena.step += 1;
  return true;
}

export { collectiblePool };