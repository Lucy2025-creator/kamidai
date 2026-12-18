// KAMIDAI v5 · 对手卡组推断模块（deck-intel）
// 纯同步、无 DOM / Node 依赖；只 import cards.js / deck-db.js / engine.js（不引入 expert.js / ai.js，避免循环依赖）。
// 推断只使用公开信息：对手职业、已公开打出的牌、场上随从/武器/地标/任务/英雄牌、奥秘数量（身份不可见）。
// 绝不读取 foe.hand / foe.deck / foe.secrets[i].cardId 等隐藏字段。
import { V5_CARDS, V5_CARD_LIST } from './cards.js';
import { DECK_DB } from './deck-db.js';
import { other } from './engine.js';

const SOURCE_WEIGHT = { env: 1.0, pro: 0.9, historical: 0.45, starter: 0.15 };
const MAX_CACHE = 2048;
const ARCH_TYPES = ['aggro', 'midrange', 'control', 'combo'];

const RARITY_BONUS = { legendary: 0.55, epic: 0.38, rare: 0.25, common: 0.12 };
const RARITY_PEN = { legendary: -1.5, epic: -1.1, rare: -0.8, common: -0.35 };
const RARITY_SCORE = { legendary: 3, epic: 2, rare: 1, common: 0 };

let deckIndex = null; // { byHero: Map<heroId, preparedDeck[]> }
const classPoolCache = new Map();
const beliefCache = new Map();

function buildIndex() {
  if (deckIndex) return deckIndex;
  const byHero = new Map();
  for (const d of DECK_DB) {
    if (!d || !d.heroId || !Array.isArray(d.cards)) continue;
    const count = new Map();
    const unique = [];
    for (const id of d.cards) {
      const n = count.get(id) || 0;
      if (!n) unique.push(id);
      count.set(id, n + 1);
    }
    const prepared = {
      deckId: d.id,
      name: d.name,
      heroId: d.heroId,
      archetype: d.archetype || 'midrange',
      era: d.era || '',
      source: d.source || 'starter',
      cards: d.cards.slice(),
      count,
      unique,
      keyCards: Array.isArray(d.keyCards) ? d.keyCards : [],
    };
    if (!byHero.has(d.heroId)) byHero.set(d.heroId, []);
    byHero.get(d.heroId).push(prepared);
  }
  deckIndex = { byHero };
  return deckIndex;
}

function uniformMix() {
  return { aggro: 0.25, midrange: 0.25, control: 0.25, combo: 0.25 };
}

function cardMeta(id) {
  const c = V5_CARDS[id];
  if (!c) return null;
  const rarity = c.rarity || 'common';
  const isClass = !!c.cls && c.cls !== 'neutral' && c.cls !== 'token';
  const discoverable = !!c.token
    || (c.cls === 'neutral' && rarity === 'common')
    || (c.effects || []).some((e) => e.op === 'discover' || e.op === 'random' || e.op === 'generate');
  return { c, rarity, isClass, discoverable };
}

function countOf(ids) {
  const m = new Map();
  for (const id of ids || []) {
    if (!id || id === 'coin') continue;
    m.set(id, (m.get(id) || 0) + 1);
  }
  return m;
}

function buildMissing(deck, observed) {
  const seen = new Set(observed);
  const miss = deck.keyCards.filter((k) => k && !seen.has(k));
  if (!miss.length) {
    for (const id of deck.unique) if (!seen.has(id)) miss.push(id);
  }
  return miss.slice(0, 10);
}

function secretShape(c) {
  return {
    cardId: c.id,
    name: c.name,
    when: c.effects?.[0]?.when || null,
    effects: (c.effects || [])
      .filter((x) => x.trigger === 'secret' || x.trigger === 'spell')
      .map((x) => { const y = { ...x }; delete y.trigger; return y; }),
  };
}

function computeBelief(heroId, playedIds) {
  buildIndex();
  const seenCount = countOf(playedIds);
  const observed = [];
  for (const id of playedIds || []) {
    if (!id || id === 'coin') continue;
    if (!observed.includes(id)) observed.push(id);
  }

  const decks = deckIndex.byHero.get(heroId) || [];
  if (!decks.length) {
    return {
      heroId, observed, candidates: [], archetype: 'midrange',
      archetypeMix: uniformMix(), unknownMass: 1, weights: [],
    };
  }

  const results = [];
  let anyObservedAnywhere = false;

  for (const d of decks) {
    let s = 0;
    let excluded = false;
    const matched = [];
    for (const id of observed) {
      const meta = cardMeta(id);
      const inDeck = d.count.get(id) || 0;
      const n = seenCount.get(id) || 1;
      if (inDeck > 0) {
        matched.push(id);
        const bonus = (RARITY_BONUS[meta?.rarity] ?? 0.12) + (meta?.isClass ? 0.15 : 0);
        s += bonus * Math.min(n, inDeck);
        if (n > inDeck) {
          if (inDeck === 1) { excluded = true; break; } // 传说牌打出第二份 → 近似排除
          s -= 1.5 * (n - inDeck);
        }
      } else if (meta) {
        let pen = RARITY_PEN[meta.rarity] ?? -0.35;
        if (meta.isClass) pen -= 0.5;
        if (meta.discoverable) pen *= 0.5;
        s += pen;
      } else {
        s -= 0.2; // 库中未知的牌
      }
    }
    if (excluded) continue;

    if (observed.some((id) => d.count.has(id))) anyObservedAnywhere = true;
    const priorW = SOURCE_WEIGHT[d.source] ?? 0.3;
    const clipped = Math.max(-20, Math.min(20, s));
    results.push({ d, w: priorW * Math.exp(clipped), matched });
  }

  let total = results.reduce((a, r) => a + r.w, 0);
  if (!total || !isFinite(total)) {
    for (const r of results) r.w = 1;
    total = results.length || 1;
  }

  const all = results.map((r) => {
    const prob = r.w / total;
    return {
      deckId: r.d.deckId,
      name: r.d.name,
      heroId: r.d.heroId,
      archetype: r.d.archetype,
      era: r.d.era,
      source: r.d.source,
      probability: prob,
      matched: r.matched,
      missing: buildMissing(r.d, observed),
      deck: r.d.cards,
    };
  });

  //  archetype 混合基于完整后验（不只前 8）
  const mix = { aggro: 0, midrange: 0, control: 0, combo: 0 };
  for (const c of all) mix[c.archetype] = (mix[c.archetype] || 0) + c.probability;
  const mixSum = mix.aggro + mix.midrange + mix.control + mix.combo || 1;
  for (const k of ARCH_TYPES) mix[k] /= mixSum;
  const archetype = ARCH_TYPES.slice().sort((a, b) => mix[b] - mix[a])[0];

  const unknownMass = Math.min(0.85, Math.max(0.05,
    observed.length && !anyObservedAnywhere ? 0.5 : (observed.length ? 0.12 : 0.2)));

  const candidates = all
    .slice()
    .sort((a, b) => b.probability - a.probability)
    .slice(0, 8);

  const weights = all.map((c) => ({ deckId: c.deckId, weight: c.probability }));

  return { heroId, observed, candidates, archetype, archetypeMix: mix, unknownMass, weights };
}

/**
 * 给定职业 + 已见卡 ID 列表，返回缓存的信念分布。高频调用，缓存命中应极快。
 * 无 DECK_DB 数据时返回安全默认（空候选、unknownMass=1）。
 */
export function beliefFor(heroId, playedIds) {
  const ids = (playedIds || []).filter((x) => x && x !== 'coin');
  const key = heroId + '|' + [...new Set(ids)].sort().join(',');
  const hit = beliefCache.get(key);
  if (hit) return hit;
  const belief = computeBelief(heroId, playedIds);
  if (beliefCache.size >= MAX_CACHE) {
    beliefCache.delete(beliefCache.keys().next().value);
  }
  beliefCache.set(key, belief);
  return belief;
}

export function clearIntelCache() {
  beliefCache.clear();
  classPoolCache.clear();
}

/** 该职业非衍生物卡池（透明可复用，带缓存）。 */
export function classPoolFallback(heroId) {
  if (classPoolCache.has(heroId)) return classPoolCache.get(heroId);
  const ids = V5_CARD_LIST
    .filter((c) => c && !c.token && (c.cls === heroId || c.cls === 'neutral'))
    .map((c) => c.id);
  classPoolCache.set(heroId, ids);
  return ids;
}

/** 从后验候选牌组中按概率加权抽一套，返回扣除已见牌份数后的剩余多重集（长度 >=1）。 */
export function sampleOpponentPool(heroId, playedIds, rng) {
  const belief = beliefFor(heroId, playedIds);
  const rand = rng || Math.random;
  const seenCount = countOf(playedIds);

  const pickDeck = () => {
    if (!belief.candidates.length) return null;
    let roll = rand();
    for (const c of belief.candidates) {
      roll -= c.probability;
      if (roll <= 0) return c;
    }
    return belief.candidates[belief.candidates.length - 1];
  };

  const deckIndexNow = buildIndex();
  const buildPool = (cand) => {
    const deck = (deckIndexNow.byHero.get(heroId) || []).find((d) => d.deckId === cand.deckId);
    if (!deck) return [];
    const out = [];
    for (const id of deck.cards) {
      const deckCopies = deck.count.get(id) || 0;
      const obs = Math.min(seenCount.get(id) || 0, deckCopies);
      if (obs >= deckCopies) continue;
      out.push(id);
    }
    return out;
  };

  let pool = [];
  const cand = pickDeck();
  if (cand) pool = buildPool(cand);

  if (!pool.length) {
    const fb = classPoolFallback(heroId);
    pool = fb.length ? [fb[Math.floor(rand() * fb.length)]] : [];
  }
  if (!pool.length) {
    const any = V5_CARD_LIST.find((c) => c && !c.token);
    if (any) pool = [any.id];
  }
  return pool;
}

/** 从后验候选牌组中的奥秘牌里随机抽 count 张；候选无奥秘时回退职业奥秘池；无法采样返回 []。 */
export function sampleOpponentSecrets(heroId, playedIds, rng, count) {
  const n = Math.max(0, count | 0);
  if (!n) return [];
  const belief = beliefFor(heroId, playedIds);
  const deckIndexNow = buildIndex();
  const byId = new Map();
  const addSecret = (id) => {
    const c = V5_CARDS[id];
    if (!c || !c.secret || c.token || byId.has(id)) return;
    byId.set(id, secretShape(c));
  };

  for (const c of belief.candidates) {
    const deck = (deckIndexNow.byHero.get(heroId) || []).find((d) => d.deckId === c.deckId);
    if (deck) for (const id of deck.cards) addSecret(id);
  }

  let pool = [...byId.values()];
  if (!pool.length) {
    pool = V5_CARD_LIST
      .filter((c) => c && c.secret && !c.token && (c.cls === heroId || c.cls === 'neutral'))
      .map(secretShape);
  }
  if (!pool.length) return [];

  const rand = rng || Math.random;
  const out = [];
  const rest = pool.slice();
  for (let i = 0; i < n; i++) {
    if (!rest.length) rest.push(...pool);
    out.push(rest.splice(Math.floor(rand() * rest.length), 1)[0]);
  }
  return out;
}

function extractObserved(foe) {
  const ids = [];
  const push = (id) => { if (id && id !== 'coin') ids.push(id); };
  for (const c of foe.cardsPlayed || []) push(typeof c === 'string' ? c : c && c.cardId);
  if (Array.isArray(foe.cardsPlayedThisGame)) {
    for (const c of foe.cardsPlayedThisGame) push(typeof c === 'string' ? c : c && c.cardId);
  }
  for (const u of foe.board || []) {
    if (!u) continue;
    const id = u.cardId;
    if (id && !V5_CARDS[id]?.token) push(id);
  }
  if (foe.weapon?.cardId) push(foe.weapon.cardId);
  if (foe.location?.cardId) push(foe.location.cardId);
  if (foe.quest?.cardId) push(foe.quest.cardId);
  // 对手英雄牌身份属于隐藏信息，不读取（仅在信念需要时由采样侧处理）。
  return ids;
}

function buildKeyThreats(cand, observed) {
  const deckIndexNow = buildIndex();
  const deck = (deckIndexNow.byHero.get(cand.heroId) || []).find((d) => d.deckId === cand.deckId);
  if (!deck) return [];
  const seenCount = countOf(observed);
  const seen = new Set(observed);
  const out = [];
  for (const id of deck.unique) {
    if (seen.has(id)) continue;
    const meta = cardMeta(id);
    if (!meta) continue;
    const deckCopies = deck.count.get(id) || 0;
    const copies = deckCopies - Math.min(seenCount.get(id) || 0, deckCopies);
    if (copies <= 0) continue;
    const score = (RARITY_SCORE[meta.rarity] || 0) + (meta.c.cost || 0) * 0.05;
    out.push({ cardId: id, name: meta.c.name, copies, _score: score });
  }
  out.sort((a, b) => b._score - a._score);
  return out.slice(0, 5).map(({ cardId, name, copies }) => ({ cardId, name, copies }));
}

/**
 * 以 viewerSide 视角推断对手（other(viewerSide)）可能的卡组。
 * 只使用公开信息；隐藏区域（手牌/牌库/奥秘身份）修改后结果逐位一致。
 */
export function inferOpponentDeck(state, viewerSide = 'player', opts = {}) {
  try {
    const foe = state.players[other(viewerSide)];
    const heroId = foe.heroId;
    const observed = extractObserved(foe);
    const belief = beliefFor(heroId, observed);

    const candidates = belief.candidates.map((c) => ({ ...c }));
    const top = candidates[0] || null;
    const confidence = top ? top.probability : 0;

    const info = observed.length === 0 ? '无' : observed.length <= 2 ? '低' : observed.length <= 5 ? '中' : '高';
    let summary;
    if (top) {
      const second = candidates[1];
      summary = `对手卡组推断：${top.name} ${Math.round(top.probability * 100)}%`
        + (second ? ` · ${second.name} ${Math.round(second.probability * 100)}%` : '')
        + `（信息量：${info}）`;
    } else {
      summary = `对手卡组推断：职业 ${heroId}，库内无匹配卡组（信息量：${info}）`;
    }

    const keyThreats = top ? buildKeyThreats(top, belief.observed) : [];
    // 候选只展示置信度最高的 8 套；未进入候选的其余牌组概率质量并入 unknownMass，保证「候选概率和 + unknownMass = 1」的不变量
    const candMass = candidates.reduce((a, c) => a + (c.probability || 0), 0);
    const unknownMass = candidates.length ? Math.max(0, Math.min(1, +(1 - candMass).toFixed(6))) : belief.unknownMass;

    return {
      heroId,
      observed: belief.observed,
      candidates,
      top,
      archetype: belief.archetype,
      archetypeMix: belief.archetypeMix,
      confidence,
      unknownMass,
      summary,
      keyThreats,
    };
  } catch (e) {
    const heroId = state?.players?.[other(viewerSide)]?.heroId || 'unknown';
    return {
      heroId, observed: [], candidates: [], top: null,
      archetype: 'midrange', archetypeMix: uniformMix(),
      confidence: 0, unknownMass: 1,
      summary: '对手卡组推断：无法解析', keyThreats: [],
    };
  }
}
