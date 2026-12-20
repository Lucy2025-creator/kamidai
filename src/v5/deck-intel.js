// KAMIDAI v5 · 对手卡组推断模块（deck-intel）
// 纯同步、无 DOM / Node 依赖；贝叶斯后验、手牌分布、下回合威胁、后验确定化均在 belief.js。
// 推断只使用公开信息：对手职业、已公开打出的牌（含衍生物）、场上明牌、手牌/牌库/奥秘张数、回合/水晶/疲劳。
// 绝不读取 foe.hand / foe.deck / foe.secrets[i].cardId 等隐藏字段。
import { V5_CARDS, V5_CARD_LIST } from './cards.js';
import { DECK_DB } from './deck-db.js';
import { other } from './engine.js';
import {
  bayesBelief, handDistribution, nextTurnThreats, beliefEntropy,
  determinizeFromBelief, extractObserved, classPoolFallback,
  prepareIndex, countOf, cardMeta, identifyFullDeck, setBeliefModel, getBeliefModel, predictFullDeck,
} from './belief.js';

const MAX_CACHE = 2048;
const beliefCache = new Map();

// 重新导出 v6.7/v7.1 增强 API（旧导出保持不变）
export {
  bayesBelief, handDistribution, nextTurnThreats, beliefEntropy,
  determinizeFromBelief, classPoolFallback, identifyFullDeck, setBeliefModel, getBeliefModel,
};

/**
 * 给定职业 + 已见卡 ID 列表，返回缓存的信念分布（v6.5 兼容形状）。
 * 无 DECK_DB 数据时返回安全默认（空候选、unknownMass=1）。
 */
export function beliefFor(heroId, playedIds) {
  const ids = (playedIds || []).filter((x) => x && x !== 'coin');
  const key = heroId + '|' + [...new Set(ids)].sort().join(',');
  const hit = beliefCache.get(key);
  if (hit) return hit;
  const b = bayesBelief(heroId, playedIds, { topK: 8 });
  const belief = {
    heroId: b.heroId,
    observed: b.observed,
    candidates: b.decks.map((d) => ({ ...d, deck: d.cards.slice() })),
    archetype: b.archetype,
    archetypeMix: b.archetypeMix,
    unknownMass: b.unknownMass,
    weights: b.weights,
    allDecks: b.allDecks,
  };
  if (beliefCache.size >= MAX_CACHE) {
    beliefCache.delete(beliefCache.keys().next().value);
  }
  beliefCache.set(key, belief);
  return belief;
}

export function clearIntelCache() {
  beliefCache.clear();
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

  const deckIndexNow = prepareIndex();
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
  const deckIndexNow = prepareIndex();
  const byId = new Map();
  const addSecret = (id) => {
    const c = V5_CARDS[id];
    if (!c || !c.secret || c.token || byId.has(id)) return;
    byId.set(id, {
      cardId: c.id,
      name: c.name,
      when: c.effects?.[0]?.when || null,
      effects: (c.effects || [])
        .filter((x) => x.trigger === 'secret' || x.trigger === 'spell')
        .map((x) => { const y = { ...x }; delete y.trigger; return y; }),
    });
  };

  for (const c of belief.candidates) {
    const deck = (deckIndexNow.byHero.get(heroId) || []).find((d) => d.deckId === c.deckId);
    if (deck) for (const id of deck.cards) addSecret(id);
  }

  let pool = [...byId.values()];
  if (!pool.length) {
    pool = V5_CARD_LIST
      .filter((c) => c && c.secret && !c.token && (c.cls === heroId || c.cls === 'neutral'))
      .map((c) => ({ cardId: c.id, name: c.name, when: c.effects?.[0]?.when || null, effects: [] }));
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

function buildKeyThreats(cand, observed) {
  const deckIndexNow = prepareIndex();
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
    const score = (meta.rarity ? ({ legendary: 3, epic: 2, rare: 1, common: 0 })[meta.rarity] || 0 : 0) + (meta.c.cost || 0) * 0.05;
    out.push({ cardId: id, name: meta.c.name, copies, _score: score });
  }
  out.sort((a, b) => b._score - a._score);
  return out.slice(0, 5).map(({ cardId, name, copies }) => ({ cardId, name, copies }));
}

/**
 * 以 viewerSide 视角推断对手（other(viewerSide)）可能的卡组。
 * 只使用公开信息；隐藏区域（手牌/牌库/奥秘身份）修改后结果逐位一致。
 * v6.7 附加：topDecks（可配 K）、handDistribution、nextTurnThreats、entropy(bits)。
 */
export function inferOpponentDeck(state, viewerSide = 'player', opts = {}) {
  try {
    const foe = state.players[other(viewerSide)];
    const heroId = foe.heroId;
    const observed = extractObserved(foe);
    const ctx = { turn: state.turn || 0, maxMana: foe.maxMana || 0, mana: foe.mana || 0 };
    const belief = bayesBelief(heroId, observed, { topK: opts.topK || 8, ctx });
    const all = belief.allDecks;

    const candidates = all
      .slice()
      .sort((a, b) => b.probability - a.probability)
      .slice(0, opts.topK || 8)
      .map((c) => ({ ...c, deck: c.cards.slice() }));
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
    // 候选只展示置信度最高的 K 套；未进入候选的其余牌组概率质量并入 unknownMass
    const candMass = candidates.reduce((a, c) => a + (c.probability || 0), 0);
    const unknownMass = candidates.length ? Math.max(0, Math.min(1, +(1 - candMass).toFixed(6))) : belief.unknownMass;

    // v6.7 增强输出（全部基于公开信息）
    const handSize = Array.isArray(foe.hand) ? foe.hand.length : 0;
    const deckSize = Array.isArray(foe.deck) ? foe.deck.length : 0;
    const handDist = handDistribution(belief, { handSize, deckSize, topN: opts.handTopN || 12 });
    const threats = nextTurnThreats(belief, {
      handSize, deckSize,
      maxMana: foe.maxMana || 0, mana: foe.mana || 0,
      boardSize: (foe.board || []).length,
    });
    const entropy = beliefEntropy(all);
    const fullDeck = identifyFullDeck(belief, { topN: opts.deckTopN || 30 });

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
      // ---- v6.7 新增 ----
      topDecks: candidates.map((c) => ({
        deckId: c.deckId, name: c.name, archetype: c.archetype,
        probability: c.probability, era: c.era, source: c.source, matched: c.matched,
      })),
      handDistribution: handDist,
      nextTurnThreats: threats,
      entropy,
      // ---- v7.1 新增：整局 30 张牌识别 ----
      fullDeckIdentification: fullDeck,
    };
  } catch (e) {
    const heroId = state?.players?.[other(viewerSide)]?.heroId || 'unknown';
    return {
      heroId, observed: [], candidates: [], top: null,
      archetype: 'midrange', archetypeMix: { aggro: 0.25, midrange: 0.25, control: 0.25, combo: 0.25 },
      confidence: 0, unknownMass: 1,
      summary: '对手卡组推断：无法解析', keyThreats: [],
      topDecks: [], handDistribution: { summary: {}, cards: [] },
      nextTurnThreats: { threatLevel: 'low', directDamage: {}, aoe: {}, secrets: {}, boardSwing: {} },
      entropy: 0,
      fullDeckIdentification: { summary: {}, cards: [], deckPosterior: [] },
    };
  }
}
