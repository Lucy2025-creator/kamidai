// KAMIDAI v6.7 · 贝叶斯对手信念模块（belief）
// 纯同步、无 DOM / Node 依赖；只 import cards.js / deck-db.js / engine.js。
// 推断只使用公开信息：对手职业、已公开打出的牌（含衍生物）、场上明牌、手牌/牌库/奥秘张数、回合/水晶/疲劳。
// 绝不读取 foe.hand / foe.deck / foe.heroCard / foe.secrets[i].cardId 等隐藏字段。
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from './cards.js';
import { DECK_DB } from './deck-db.js';
import { other } from './engine.js';

const ARCH_TYPES = ['aggro', 'midrange', 'control', 'combo'];

const RARITY_BONUS = { legendary: 0.55, epic: 0.38, rare: 0.25, common: 0.12 };
const RARITY_PEN = { legendary: -1.5, epic: -1.1, rare: -0.8, common: -0.35 };
const RARITY_SCORE = { legendary: 3, epic: 2, rare: 1, common: 0 };

// ---------------------------------------------------------------------------
// 可校准模型参数（v7.1）：默认值与 v6.7 口径一致；训练产物 training/v71/deck/model.json
// 经 setBeliefModel 注入。belief.js 保持纯同步、无 DOM/Node fs 依赖。
// ---------------------------------------------------------------------------
const DEFAULT_MODEL = {
  temperature: 1.0,
  matchScale: 1.0,
  sourceWeight: { env: 1.0, pro: 0.9, historical: 0.45, starter: 0.15, external: 0.6 },
  rarityBonus: { ...RARITY_BONUS },
  classBonus: 0.15,
  keyCardBonus: 0.3,
  rarityPenalty: { ...RARITY_PEN },
  classPenalty: -0.5,
  discoverableFactor: 0.5,
  unknownCardPenalty: -0.2,
  // v7.2 · OOD 整局预测混合权重：后验低置信时回退到同职业先验（牌频/共现/曲线牌型）
  priorBlend: 0.5,        // 后验无置信时，先验所占份额下限（0=纯后验，1=纯先验）
  priorPower: 1.0,        // 牌频先验幂次
  cooccurBoost: 0.25,    // 与已见牌共现加成
  confidenceSharpness: 1.0, // 后验置信（top deck 质量）对 DB 混合权重的放大
  oodFullDeckSlots: 30,  // 完整预测牌组张数
  // v7.2 · 高置信锚定 + 曲线/原型先验 + 期望副本最大余数分配
  anchorThreshold: 0.34,  // top deck 后验 ≥ 该阈值时锚定该牌组多重集（库内精确识别）
  priorFloor: 0.25,      //  diffuse 后验下先验份额下限（避免低质量后验过度带偏）
  bandBias: 0.15,         // 原型曲线偏好加成（快攻偏低费 / 控制偏高费）
};

let modelParams = cloneModel(DEFAULT_MODEL);

function cloneModel(m) {
  return {
    ...m,
    sourceWeight: { ...(m.sourceWeight || {}) },
    rarityBonus: { ...(m.rarityBonus || {}) },
    rarityPenalty: { ...(m.rarityPenalty || {}) },
  };
}

/** 注入校准参数（评测/训练用）；未注入时回退 v6.7 默认口径。 */
export function setBeliefModel(params) {
  if (!params || typeof params !== 'object') return;
  modelParams = {
    ...cloneModel(DEFAULT_MODEL),
    ...params,
    sourceWeight: { ...DEFAULT_MODEL.sourceWeight, ...(params.sourceWeight || {}) },
    rarityBonus: { ...DEFAULT_MODEL.rarityBonus, ...(params.rarityBonus || {}) },
    rarityPenalty: { ...DEFAULT_MODEL.rarityPenalty, ...(params.rarityPenalty || {}) },
  };
}

/** 当前模型参数（只读快照）。 */
export function getBeliefModel() { return cloneModel(modelParams); }

// 直伤可打到敌方英雄的目标集合（与 expert.js 口径一致，本地复制避免循环依赖）
const FACE_DAMAGE_TARGETS = new Set([
  'anyCharacter', 'enemyCharacter', 'enemyHero', 'randomEnemyCharacter',
  'allEnemies', 'allCharacters', 'target', 'randomEnemy', 'enemy',
]);
const AOE_TARGETS = new Set(['allEnemies', 'allCharacters', 'randomEnemyCharacter']);

let deckIndex = null;

/** 构建（并缓存）按职业分组的卡组索引。 */
export function prepareIndex() {
  if (deckIndex) return deckIndex;
  const byHero = new Map();
  for (const d of DECK_DB) {
    if (!d || !d.heroId || !Array.isArray(d.cards)) continue;
    // 推断/分析数据池只收炉石原版 11 职业；自创主将仅保留在 UI 玩法层
    if (!HS_HERO_IDS.includes(d.heroId)) continue;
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

export function uniformMix() {
  return { aggro: 0.25, midrange: 0.25, control: 0.25, combo: 0.25 };
}

/** 公开卡牌元信息（只读 cards.js 数据）。 */
export function cardMeta(id) {
  const c = V5_CARDS[id];
  if (!c) return null;
  const rarity = c.rarity || 'common';
  const isClass = !!c.cls && c.cls !== 'neutral' && c.cls !== 'token';
  const discoverable = !!c.token
    || (c.cls === 'neutral' && rarity === 'common')
    || (c.effects || []).some((e) => e.op === 'discover' || e.op === 'random' || e.op === 'generate');
  return { c, rarity, isClass, discoverable };
}

/** 统计牌 ID 多重集（忽略幸运币）。 */
export function countOf(ids) {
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

/** 卡牌标称直伤（可打到敌方英雄的伤害合计，取标称值）。 */
export function cardFaceDamage(card) {
  if (!card || !Array.isArray(card.effects)) return 0;
  let d = 0;
  for (const e of card.effects) {
    if (e && e.op === 'damage' && FACE_DAMAGE_TARGETS.has(e.t || 'target')) d += Math.max(0, Number(e.v) || 0);
  }
  return d;
}

/** 卡牌是否为 AOE 伤害（对所有敌人/所有角色/随机敌方角色）。 */
export function cardIsAoe(card) {
  if (!card || !Array.isArray(card.effects)) return false;
  return card.effects.some((e) => e && e.op === 'damage' && AOE_TARGETS.has(e.t || ''));
}

function boardSwing(card) {
  if (!card || card.type !== 'minion') return 0;
  const kw = card.kw || {};
  let v = (card.atk || 0) + (card.hp || 0) * 0.9;
  if (kw.taunt) v += 1.2;
  if (kw.divineShield) v += 1.4;
  if (kw.lifesteal) v += 1.0;
  if (kw.poisonous) v += 1.6;
  if (kw.windfury) v += 1.2;
  return v;
}

/**
 * 贝叶斯后验：给定职业 + 已公开打出的牌，返回该职业全部候选卡组的归一化后验。
 * 评分保留 v6.5 口径（稀有度加成/职业牌加成/未命中惩罚/传说牌重复排除），并补充 key card 加权。
 * @param {string} heroId 对手职业
 * @param {string[]} playedIds 已公开打出的牌 ID 序列（公开信息）
 * @param {object} opts { topK?: number } 可选裁剪返回的候选数（后验概率不重归一化）
 */
/** 候选牌组平均费用（用于节奏/后期先验微调）。 */
function deckAvgCost(d) {
  let sum = 0;
  for (const id of d.cards) sum += V5_CARDS[id]?.cost ?? 0;
  return d.cards.length ? sum / d.cards.length : 0;
}

/**
 * 贝叶斯后验：给定职业 + 已公开打出的牌，返回该职业全部候选卡组的归一化后验。
 * 评分口径沿用 v6.7（稀有度加成/职业牌加成/未命中惩罚/传说牌重复排除），权重由校准模型参数给出。
 * @param {string} heroId 对手职业
 * @param {string[]} playedIds 已公开打出的牌 ID 序列（公开信息）
 * @param {object} opts { topK?, allowedDeckIds?: Set|string[], ctx?: {turn,maxMana,handSize,deckSize} }
 */
export function bayesBelief(heroId, playedIds, opts = {}) {
  prepareIndex();
  const seenCount = countOf(playedIds);
  const observed = [];
  for (const id of playedIds || []) {
    if (!id || id === 'coin') continue;
    if (!observed.includes(id)) observed.push(id);
  }

  const allowed = opts.allowedDeckIds instanceof Set
    ? opts.allowedDeckIds
    : Array.isArray(opts.allowedDeckIds) ? new Set(opts.allowedDeckIds) : null;
  const ctx = opts.ctx || {};
  const turn = Number(ctx.turn) || 0;
  const maxMana = Number(ctx.maxMana) ?? Number(ctx.mana) ?? 0;
  const P = modelParams;

  const decks = deckIndex.byHero.get(heroId) || [];
  if (!decks.length) {
    return {
      heroId, observed, decks: [], archetype: 'midrange',
      archetypeMix: uniformMix(), unknownMass: 1, weights: [],
    };
  }

  const results = [];
  let anyObservedAnywhere = false;

  for (const d of decks) {
    if (allowed && !allowed.has(d.deckId)) continue;
    let s = 0;
    let excluded = false;
    const matched = [];
    for (const id of observed) {
      const meta = cardMeta(id);
      const inDeck = d.count.get(id) || 0;
      const n = seenCount.get(id) || 1;
      if (inDeck > 0) {
        matched.push(id);
        const bonus = (P.rarityBonus[meta?.rarity] ?? 0.12) * P.matchScale + (meta?.isClass ? P.classBonus : 0);
        s += bonus * Math.min(n, inDeck);
        // key card 额外加权（组合技/核心牌被打出更有辨识度）
        if (d.keyCards.includes(id)) s += P.keyCardBonus;
        if (n > inDeck) {
          if (inDeck === 1) { excluded = true; break; } // 传说牌打出第二份 → 近似排除
          s -= 1.5 * (n - inDeck);
        }
      } else if (meta) {
        let pen = P.rarityPenalty[meta.rarity] ?? -0.35;
        if (meta.isClass) pen += P.classPenalty;
        if (meta.discoverable) pen *= P.discoverableFactor;
        s += pen;
      } else {
        s += P.unknownCardPenalty; // 库中未知的牌
      }
    }
    if (excluded) continue;

    if (observed.some((id) => d.count.has(id))) anyObservedAnywhere = true;
    // 节奏/后期先验微调：中后期高费偏重 → 控制倾向；前期低费偏重 → 快攻倾向（公开回合/水晶）
    const avgCost = deckAvgCost(d);
    if (turn >= 6 || maxMana >= 7) s += avgCost >= 4.5 ? 0.15 : 0;
    if (turn <= 4 && maxMana <= 3) s += avgCost <= 3 ? 0.15 : 0;

    const priorW = P.sourceWeight[d.source] ?? 0.3;
    const clipped = Math.max(-20, Math.min(20, s));
    results.push({ d, w: priorW * Math.exp(clipped / Math.max(0.2, P.temperature)), matched });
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
      cards: r.d.cards,
      count: r.d.count,
      unique: r.d.unique,
    };
  });
  all.sort((a, b) => b.probability - a.probability);

  // archetype 混合基于完整后验（不只前 K）
  const mix = { aggro: 0, midrange: 0, control: 0, combo: 0 };
  for (const c of all) mix[c.archetype] = (mix[c.archetype] || 0) + c.probability;
  const mixSum = mix.aggro + mix.midrange + mix.control + mix.combo || 1;
  for (const k of ARCH_TYPES) mix[k] /= mixSum;
  const archetype = ARCH_TYPES.slice().sort((a, b) => mix[b] - mix[a])[0];

  const unknownMass = Math.min(0.85, Math.max(0.05,
    observed.length && !anyObservedAnywhere ? 0.5 : (observed.length ? 0.12 : 0.2)));

  let decksOut = all;
  if (opts.topK && opts.topK > 0) {
    decksOut = all.slice().sort((a, b) => b.probability - a.probability).slice(0, opts.topK);
  }

  const weights = all.map((c) => ({ deckId: c.deckId, weight: c.probability }));

  return { heroId, observed, decks: decksOut, archetype, archetypeMix: mix, unknownMass, weights, allDecks: all };
}

/** 后验熵（bits）：-Σ p·log2 p；空分布返回 0。可传入候选卡组数组（含 probability）或纯概率数组。 */
export function beliefEntropy(decks) {
  const ps = Array.isArray(decks)
    ? decks.map((d) => (typeof d === 'number' ? d : d?.probability || 0))
    : [];
  let h = 0;
  for (const p of ps) {
    if (p > 1e-12) h -= p * Math.log2(p);
  }
  return +h.toFixed(6);
}

/** 按后验聚合 archetype 混合（输入为 bayesBelief 的 decks 数组）。 */
export function archetypeMixOf(decks) {
  const mix = { aggro: 0, midrange: 0, control: 0, combo: 0 };
  for (const c of decks || []) mix[c.archetype] = (mix[c.archetype] || 0) + (c.probability || 0);
  const sum = mix.aggro + mix.midrange + mix.control + mix.combo || 1;
  for (const k of ARCH_TYPES) mix[k] /= sum;
  return mix;
}

/**
 * 对手手牌/剩余隐藏区域概率分布。
 * 基于候选卡组后验加权的未打出牌池；考虑已打出牌数量、手牌/牌库张数约束、传说牌 1 张规则。
 * @param {object} belief bayesBelief 输出
 * @param {object} opts { handSize, deckSize, topN } 公开张数；缺失时按剩余牌数近似
 * @returns {{summary:object, cards:Array<object>}}
 */
export function handDistribution(belief, opts = {}) {
  const all = belief.allDecks || belief.decks || [];
  const observed = belief.observed || [];
  const seenCount = countOf(observed);

  const handSize = Math.max(0, opts.handSize ?? 0);
  const deckSize = Math.max(0, opts.deckSize ?? 0);
  const hiddenSize = handSize + deckSize;
  const topN = Math.max(1, opts.topN || 12);

  // per-card 聚合
  const agg = new Map();
  let totalSlots = 0;
  for (const d of all) {
    const p = d.probability || 0;
    if (p <= 0) continue;
    let R = 0;
    for (const id of d.unique) {
      const deckCopies = d.count.get(id) || 0;
      const obs = Math.min(seenCount.get(id) || 0, deckCopies);
      const r = Math.max(0, deckCopies - obs);
      if (r > 0) R += r;
    }
    if (R <= 0) continue;
    for (const id of d.unique) {
      const deckCopies = d.count.get(id) || 0;
      const obs = Math.min(seenCount.get(id) || 0, deckCopies);
      const r = Math.max(0, deckCopies - obs);
      if (r <= 0) continue;
      const slotProb = r / R;
      const expectedHidden = Math.min(r, r * hiddenSize / R);
      const row = agg.get(id) || { cardId: id, probability: 0, expectedCount: 0, copiesLeft: 0 };
      row.probability += p * slotProb;
      row.expectedCount += p * expectedHidden;
      row.copiesLeft = Math.max(row.copiesLeft, r);
      agg.set(id, row);
    }
    totalSlots += p * R;
  }

  const cards = [];
  for (const row of agg.values()) {
    const meta = cardMeta(row.cardId);
    if (!meta) continue;
    cards.push({
      cardId: row.cardId,
      name: meta.c.name,
      type: meta.c.type,
      rarity: meta.rarity,
      cost: meta.c.cost ?? 0,
      probability: +row.probability.toFixed(6),
      expectedCount: +row.expectedCount.toFixed(4),
      copiesLeft: row.copiesLeft,
    });
  }
  cards.sort((a, b) => b.probability - a.probability);

  return {
    summary: {
      handSize, deckSize, hiddenSize,
      distinctCards: cards.length,
      totalExpectedCopies: +cards.reduce((a, c) => a + c.expectedCount, 0).toFixed(4),
      posteriorDeckCount: all.length,
    },
    cards: cards.slice(0, topN),
  };
}

/**
 * 整局 30 张牌识别：按后验候选牌组加权，给出对手剩余牌库逐张概率 / 期望副本 / 判明状态。
 * 状态：confirmed=已公开打出（已判明）；likely=后验概率 ≥0.35 的高置信候选；unknown=其余未知牌。
 * 全部基于公开信息（职业 + 已出牌），不读取对手真实手牌/牌库内容。
 * @param {object} belief bayesBelief 输出
 * @param {object} opts { topN?: number }
 */
export function identifyFullDeck(belief, opts = {}) {
  const all = belief.allDecks || belief.decks || [];
  const observed = belief.observed || [];
  const seenCount = countOf(observed);
  const topN = Math.max(1, opts.topN || 30);

  const agg = new Map();
  for (const d of all) {
    const p = d.probability || 0;
    if (p <= 0) continue;
    let R = 0;
    for (const id of d.unique) {
      const deckCopies = d.count.get(id) || 0;
      const obs = Math.min(seenCount.get(id) || 0, deckCopies);
      const r = Math.max(0, deckCopies - obs);
      if (r > 0) R += r;
    }
    if (R <= 0) continue;
    for (const id of d.unique) {
      const deckCopies = d.count.get(id) || 0;
      const obs = Math.min(seenCount.get(id) || 0, deckCopies);
      const r = Math.max(0, deckCopies - obs);
      if (r <= 0) continue;
      const slotProb = r / R;
      const row = agg.get(id) || { cardId: id, probability: 0, expectedCopies: 0, copiesLeft: 0, seen: false };
      row.probability += p * slotProb;
      row.expectedCopies += p * r;
      row.copiesLeft = Math.max(row.copiesLeft, r);
      if (seenCount.get(id)) row.seen = true;
      agg.set(id, row);
    }
  }

  const cards = [];
  for (const row of agg.values()) {
    const meta = cardMeta(row.cardId);
    if (!meta) continue;
    const status = row.seen ? 'confirmed' : row.probability >= 0.35 ? 'likely' : 'unknown';
    cards.push({
      cardId: row.cardId, name: meta.c.name, type: meta.c.type, rarity: meta.rarity,
      cost: meta.c.cost ?? 0, probability: +row.probability.toFixed(6),
      expectedCopies: +row.expectedCopies.toFixed(4), copiesLeft: row.copiesLeft, status,
    });
  }
  cards.sort((a, b) => b.probability - a.probability);

  const confirmed = cards.filter((c) => c.status === 'confirmed');
  const likely = cards.filter((c) => c.status === 'likely');
  const unknown = cards.filter((c) => c.status === 'unknown');

  return {
    summary: {
      distinctCards: cards.length,
      totalExpectedCopies: +cards.reduce((a, c) => a + c.expectedCopies, 0).toFixed(4),
      confirmedCount: confirmed.length,
      likelyCount: likely.length,
      unknownCount: unknown.length,
      posteriorDeckCount: all.length,
    },
    cards: cards.slice(0, topN),
    deckPosterior: all.slice(0, 8).map((d) => ({
      deckId: d.deckId, name: d.name, probability: d.probability, matched: d.matched, missing: d.missing,
    })),
    prediction: predictFullDeck(belief, opts),
  };
}

/** 一张候选牌在下回合手牌中出现的近似概率：1-(1-q)^H，q 为该牌在隐藏牌池的槽位概率，H 为手牌张数。 */
function inHandProb(slotProb, handSize) {
  if (handSize <= 0) return 0;
  const q = Math.min(1, Math.max(0, slotProb));
  return +(1 - Math.pow(1 - q, handSize)).toFixed(6);
}

/**
 * 对手下回合可能威胁（不窥看真实手牌，全部基于后验未打出牌概率）。
 * @param {object} belief bayesBelief 输出
 * @param {object} ctx 公开信息 { handSize, deckSize, maxMana, mana, boardSize }
 */
export function nextTurnThreats(belief, ctx = {}) {
  const all = belief.allDecks || belief.decks || [];
  const observed = belief.observed || [];
  const seenCount = countOf(observed);
  const handSize = Math.max(0, ctx.handSize ?? 0);
  const deckSize = Math.max(0, ctx.deckSize ?? 0);
  // 下回合水晶：过充/回满后按当前 maxMana 估计（上限 10）
  const nextMana = Math.max(0, Math.min(10, ctx.maxMana ?? ctx.mana ?? 0));

  // 聚合每张未打出牌的后验槽位概率
  const weight = new Map();
  for (const d of all) {
    const p = d.probability || 0;
    if (p <= 0) continue;
    let R = 0;
    for (const id of d.unique) {
      const dc = d.count.get(id) || 0;
      const obs = Math.min(seenCount.get(id) || 0, dc);
      if (dc - obs > 0) R += dc - obs;
    }
    if (R <= 0) continue;
    for (const id of d.unique) {
      const dc = d.count.get(id) || 0;
      const obs = Math.min(seenCount.get(id) || 0, dc);
      const r = Math.max(0, dc - obs);
      if (r <= 0) continue;
      const w = p * (r / R);
      weight.set(id, (weight.get(id) || 0) + w);
    }
  }

  const buckets = { directDamage: [], aoe: [], secrets: [], swing: [] };
  for (const [id, w] of weight) {
    const meta = cardMeta(id);
    if (!meta || meta.c.token) continue;
    const damage = cardFaceDamage(meta.c);
    const inHand = inHandProb(w, handSize);
    const base = {
      cardId: id, name: meta.c.name, cost: meta.c.cost ?? 0,
      probability: +w.toFixed(6), inHandProb: inHand,
      expectedCount: +(w * (handSize + deckSize) / Math.max(1, handSize + deckSize)).toFixed(4),
    };
    if (meta.c.secret) {
      buckets.secrets.push({ ...base, trigger: meta.c.effects?.[0]?.when || null });
      continue;
    }
    if (cardIsAoe(meta.c)) {
      buckets.aoe.push({ ...base, damage });
    } else if (damage > 0) {
      buckets.directDamage.push({ ...base, damage });
    }
    const swing = boardSwing(meta.c);
    if (swing >= 4) buckets.swing.push({ ...base, swing: +swing.toFixed(2) });
  }

  const summarize = (list, damageKey) => {
    const cards = list.slice().sort((a, b) => b.inHandProb - a.inHandProb).slice(0, 6);
    const prob = +(1 - list.reduce((acc, c) => acc * (1 - c.inHandProb), 1)).toFixed(6);
    const expectedDamage = +list.reduce((acc, c) => acc + (damageKey ? c[damageKey] * c.inHandProb : 0), 0).toFixed(2);
    return { probability: prob, expectedDamage, cards };
  };

  const direct = summarize(buckets.directDamage, 'damage');
  const aoe = summarize(buckets.aoe, 'damage');
  const secrets = summarize(buckets.secrets);
  const swingSummary = summarize(buckets.swing);

  const expectedTotalDamage = direct.expectedDamage + aoe.expectedDamage;
  const threatLevel = expectedTotalDamage >= 8 ? 'high' : expectedTotalDamage >= 4 ? 'medium' : 'low';

  return {
    nextMana, handSize, deckSize,
    directDamage: direct,
    aoe,
    secrets,
    boardSwing: swingSummary,
    expectedTotalDamage,
    threatLevel,
    notes: '威胁概率基于后验未打出牌的槽位概率与手牌张数近似，未读取对手真实手牌；直伤/AOE 伤害取卡牌标称值。',
  };
}

/** 从对手状态（公开信息）提取已公开打出的牌 ID 序列。 */
export function extractObserved(foe) {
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
  return ids;
}

/** 职业回退卡池（透明可复用，带缓存）。 */
const classPoolCache = new Map();
export function classPoolFallback(heroId) {
  if (classPoolCache.has(heroId)) return classPoolCache.get(heroId);
  const ids = V5_CARD_LIST
    .filter((c) => c && !c.token && (c.cls === heroId || c.cls === 'neutral'))
    .map((c) => c.id);
  classPoolCache.set(heroId, ids);
  return ids;
}

// ---------------------------------------------------------------------------
// v7.2 · 同职业先验：库内牌频 / 共现 / 费用曲线 / 牌型分布（仅由 DB 库内牌组统计，
// 不读取任何 truth 标签；用于 OOD 低后验质量时的整局牌组回退预测）。
// ---------------------------------------------------------------------------
const classPriorCache = new Map();

function legalMax(id) {
  const meta = cardMeta(id);
  return meta && meta.rarity === 'legendary' ? 1 : 2;
}

function cardIsCoin(c) {
  return !!c && (c.token || c.id === 'coin' || /coin/i.test(c.hsId || '') || /幸运币/.test(c.name || ''));
}

/** 合法预测池：同职业 + 中立、非 token/幸运币；同名多版本只保留第一张，避免重复占用槽位。 */
function validPool(heroId) {
  const seenName = new Set();
  const out = [];
  for (const c of V5_CARD_LIST) {
    if (!c || c.token) continue;
    if (c.cls !== heroId && c.cls !== 'neutral') continue;
    if (cardIsCoin(c)) continue;
    if (seenName.has(c.name)) continue;
    seenName.add(c.name);
    out.push(c.id);
  }
  return out;
}

function buildClassPrior(heroId) {
  if (classPriorCache.has(heroId)) return classPriorCache.get(heroId);
  const decks = prepareIndex().byHero.get(heroId) || [];
  const n = Math.max(1, decks.length);
  const freq = new Map();              // cardId -> 出现牌组数 / 牌组数（流行度）
  const cooccur = new Map();           // cardId -> Map<cardId, 共现牌组数>
  const typeMix = new Map();           // type -> 张数占比
  const curveMix = new Map();          // 费用段 -> 张数占比
  let totalCards = 0;

  for (const d of decks) {
    const seen = new Set(d.unique);
    for (const id of d.unique) freq.set(id, (freq.get(id) || 0) + 1);
    for (const a of seen) {
      for (const b of seen) {
        if (a === b) continue;
        if (!cooccur.has(a)) cooccur.set(a, new Map());
        const m = cooccur.get(a);
        m.set(b, (m.get(b) || 0) + 1);
      }
    }
    for (const id of d.cards) {
      const meta = cardMeta(id);
      if (!meta) continue;
      totalCards += 1;
      typeMix.set(meta.c.type, (typeMix.get(meta.c.type) || 0) + 1);
      const band = Math.min(5, Math.floor((meta.c.cost ?? 0) / 2));
      curveMix.set(band, (curveMix.get(band) || 0) + 1);
    }
  }
  for (const [k, v] of freq) freq.set(k, v / n);
  let maxCo = 0;
  for (const m of cooccur.values()) for (const v of m.values()) maxCo = Math.max(maxCo, v);
  const norm = (m) => {
    const s = [...m.values()].reduce((a, b) => a + b, 0) || 1;
    const out = {};
    for (const [k, v] of m) out[k] = +(v / s).toFixed(4);
    return out;
  };
  const prior = {
    heroId, deckCount: decks.length,
    freq, cooccur, maxCooccur: maxCo,
    typeMix: norm(typeMix), curveMix: norm(curveMix),
    pool: validPool(heroId),
  };
  classPriorCache.set(heroId, prior);
  return prior;
}

/**
 * 整局 30 张最佳预测牌组（v7.2）：后验库内模板混合 × 同职业先验混合，
 * 按期望副本做整数分配；低后验质量 / OOD 时先验占比自动提升。
 * 仅使用公开信息（职业 + 已出牌），不读取 truth / 隐藏手牌牌库。
 * @param {object} belief bayesBelief 输出
 * @param {object} opts { slots?: number }
 * @returns {{summary:object, cards:Array<object>, deck:Array<string>}}
 */
export function predictFullDeck(belief, opts = {}) {
  const P = modelParams;
  const all = belief.allDecks || belief.decks || [];
  const observed = belief.observed || [];
  const seenCount = countOf(observed);
  const heroId = belief.heroId;
  const slots = Math.max(1, opts.slots || P.oodFullDeckSlots);
  const prior = buildClassPrior(heroId);
  const mix = belief.archetypeMix || uniformMix();

  // 后验库内模板混合：每张牌的加权副本数占比
  const dbMass = new Map();
  let dbTotal = 0;
  for (const d of all) {
    const p = d.probability || 0;
    if (p <= 0) continue;
    for (const id of d.unique) {
      const copies = d.count.get(id) || 0;
      dbMass.set(id, (dbMass.get(id) || 0) + p * copies);
      dbTotal += p * copies;
    }
  }
  // 已见牌共现加成
  const boost = new Map();
  for (const o of observed) {
    const co = prior.cooccur.get(o);
    if (!co) continue;
    for (const [id, n] of co) boost.set(id, (boost.get(id) || 0) + n);
  }

  // 后验置信：top deck 质量（库内后验集中度）
  const top = all[0] || null;
  const confidence = Math.min(1, (top?.probability || 0) * P.confidenceSharpness);
  const anchored = !!(top && confidence >= P.anchorThreshold);

  // 原型曲线偏好：快攻偏低费带、控制偏高费带
  const aggroBias = mix.aggro || 0;
  const controlBias = mix.control || 0;
  const bandPref = (band) => {
    let b = 0;
    if (band <= 1) b += aggroBias;
    if (band >= 4) b += controlBias;
    return 1 + P.bandBias * b;
  };

  const wDb = P.priorFloor + (1 - P.priorFloor) * confidence;
  const wPrior = 1 - wDb;

  const legalMaxOf = (id) => {
    const meta = cardMeta(id);
    return meta && meta.rarity === 'legendary' ? 1 : 2;
  };

  const scoreCard = (id) => {
    const meta = cardMeta(id);
    if (!meta) return 0;
    const db = dbTotal > 0 ? (dbMass.get(id) || 0) / dbTotal : 0;
    const freq = prior.freq.get(id) || 0;
    const co = prior.maxCooccur > 0 ? (boost.get(id) || 0) / prior.maxCooccur : 0;
    const band = Math.min(5, Math.floor((meta.c.cost ?? 0) / 2));
    const priorScore = Math.pow(Math.max(0, freq), P.priorPower) * (1 + P.cooccurBoost * co) * bandPref(band);
    return wDb * db + wPrior * priorScore;
  };

  const counts = new Map();
  const countNames = new Set();
  // 已见牌保底（跳过 token/幸运币；同名多版本只保留一张）
  for (const [id, n] of seenCount) {
    const c = V5_CARDS[id];
    if (!c || cardIsCoin(c)) continue;
    if (c.name && countNames.has(c.name)) continue;
    counts.set(id, Math.min(n, legalMaxOf(id)));
    if (c.name) countNames.add(c.name);
  }
  let total = [...counts.values()].reduce((a, b) => a + b, 0);

  if (anchored && top) {
    // 高置信锚定 top deck 多重集：以该牌组副本数为准（库内精确识别）。
    // 同名归并：保底阶段可能用了另一版本 ID，或观察次数 < 真实副本数；锚定时按牌名回填副本数。
    const nameToId = new Map();
    for (const [id, n] of counts) {
      const nm = V5_CARDS[id]?.name;
      if (nm) nameToId.set(nm, id);
    }
    for (const id of top.unique) {
      const c = V5_CARDS[id];
      if (!c || cardIsCoin(c)) continue;
      const copies = Math.min(top.count.get(id) || 1, legalMaxOf(id));
      const existingId = nameToId.get(c.name);
      if (existingId) {
        const copies0 = Math.max(counts.get(existingId) || 0, copies);
        if (existingId !== id) {
          counts.delete(existingId);
          counts.set(id, copies0);
        } else {
          counts.set(id, copies0);
        }
        nameToId.set(c.name, id);
      } else {
        counts.set(id, Math.max(counts.get(id) || 0, copies));
        nameToId.set(c.name, id);
      }
      if (c.name) countNames.add(c.name);
    }
    total = [...counts.values()].reduce((a, b) => a + b, 0);
  }

  // 池内评分排序（diffuse 最大余数分配 / 锚定缺口补位共用）
  const scored = prior.pool
    .filter((id) => cardMeta(id))
    .map((id) => ({ id, score: scoreCard(id) }))
    .sort((a, b) => b.score - a.score);

  const addOne = (id) => {
    const c = V5_CARDS[id];
    if (!c || cardIsCoin(c)) return false;
    if (c.name && countNames.has(c.name)) return false;
    const cur = counts.get(id) || 0;
    if (cur >= legalMaxOf(id)) return false;
    counts.set(id, cur + 1);
    if (c.name) countNames.add(c.name);
    total += 1;
    return true;
  };

  if (!anchored) {
    // diffuse：期望副本 = 分数 × 剩余预算；最大余数分配，单牌 ≤ 法定上限，同名去重
    const budget = Math.max(0, slots - total);
    const rows = scored
      .map(({ id, score }) => {
        const cur = counts.get(id) || 0;
        const room = legalMaxOf(id) - cur;
        return { id, score, cur, room, expect: score * budget };
      })
      .filter((r) => r.room > 0);
    rows.sort((a, b) => b.expect - a.expect);
    let remain = budget;
    for (const r of rows) {
      if (remain <= 0) break;
      const add = Math.min(r.room, Math.floor(r.expect + 1e-9));
      if (add > 0) { counts.set(r.id, r.cur + add); total += add; remain -= add; }
    }
    for (const r of rows) {
      if (remain <= 0) break;
      const cur = counts.get(r.id) || 0;
      if (cur < legalMaxOf(r.id)) { counts.set(r.id, cur + 1); total += 1; remain -= 1; }
    }
  }

  // 缺口补位（锚定后不足 / 池内极端情况）
  for (const s of scored) {
    if (total >= slots) break;
    addOne(s.id);
  }
  if (total < slots) {
    for (const id of prior.pool) {
      if (total >= slots) break;
      addOne(id);
    }
  }
  // 超出 slots（理论上不会）：按低分截断非已见牌
  while (total > slots) {
    let worst = null, worstScore = Infinity;
    for (const [id, n] of counts) {
      if (seenCount.get(id)) continue;
      const sc = scoreCard(id);
      if (sc < worstScore) { worst = id; worstScore = sc; }
    }
    if (!worst) break;
    const n = counts.get(worst) - 1;
    if (n <= 0) counts.delete(worst); else counts.set(worst, n);
    total -= 1;
  }

  const cards = [];
  const deck = [];
  for (const [id, n] of counts) {
    const meta = cardMeta(id);
    if (!meta) continue;
    const db = dbMass.get(id) || 0;
    const freq = prior.freq.get(id) || 0;
    cards.push({
      cardId: id, name: meta.c.name, type: meta.c.type, rarity: meta.rarity,
      cost: meta.c.cost ?? 0, copies: n,
      expectedCopies: +n.toFixed(2),
      probability: +(n / slots).toFixed(6),
      source: db >= freq ? 'db' : 'prior',
      seen: !!seenCount.get(id),
    });
    for (let k = 0; k < n; k++) deck.push(id);
  }
  cards.sort((a, b) => b.copies - a.copies || b.probability - a.probability);

  return {
    summary: {
      heroId, slots, distinctCards: cards.length,
      posteriorDeckCount: all.length,
      confidence: +confidence.toFixed(4),
      anchored,
      dbWeight: +wDb.toFixed(4), priorWeight: +wPrior.toFixed(4),
      observedCount: observed.length,
    },
    cards,
    deck,
  };
}

function secretPoolFor(heroId) {
  return V5_CARD_LIST
    .filter((c) => c && c.secret && !c.token && (c.cls === heroId || c.cls === 'neutral'))
    .map((c) => ({ cardId: c.id, name: c.name, when: c.effects?.[0]?.when || null, effects: [] }));
}

/**
 * 按后验确定化世界（determinization）：对手手牌/牌库按后验 + 剩余张数约束填充。
 * 只读取公开信息（职业、已打出牌、公开张数）；不读取、不沿用真实隐藏字段内容。
 * 原地修改传入 state（调用方先 clone），返回 state。
 * @param {object} state 对局状态
 * @param {string} side 观察者视角（player/enemy）
 * @param {Function} rng 随机数发生器（可选，默认 Math.random）
 */
export function determinizeFromBelief(state, side, rng) {
  const me = state.players[side];
  const foe = state.players[other(side)];
  const rand = rng || Math.random;

  // 己方牌库：牌表已知、顺序未知 → 洗乱剩余牌库（保留自己剩余牌的多重集）
  if (me.deck && me.deck.length > 1) inPlaceShuffle(me.deck, rand);

  const observed = extractObserved(foe);
  const belief = bayesBelief(foe.heroId, observed);

  // 从后验候选牌组中按概率抽一套，扣除已公开打出牌的剩余多重集
  const deckIndexNow = prepareIndex();
  const buildPool = (cand) => {
    const deck = (deckIndexNow.byHero.get(foe.heroId) || []).find((d) => d.deckId === cand.deckId);
    if (!deck) return [];
    const seen = countOf(observed);
    const out = [];
    for (const id of deck.cards) {
      const deckCopies = deck.count.get(id) || 0;
      const obs = Math.min(seen.get(id) || 0, deckCopies);
      if (obs >= deckCopies) continue;
      out.push(id);
    }
    return out;
  };

  let pool = [];
  if (belief.decks.length) {
    let roll = rand();
    let picked = belief.decks[belief.decks.length - 1];
    for (const c of belief.decks) {
      roll -= c.probability;
      if (roll <= 0) { picked = c; break; }
    }
    pool = buildPool(picked);
  }
  if (!pool.length) {
    const fb = classPoolFallback(foe.heroId);
    pool = fb.length ? [fb[Math.floor(rand() * fb.length)]] : [];
  }
  if (!pool.length) {
    const any = V5_CARD_LIST.find((c) => c && !c.token);
    if (any) pool = [any.id];
  }

  // 按多重集无放回抽取；池耗尽则循环补充（保证张数不变）
  const drawFrom = (bag) => {
    if (!bag.length) return pool[Math.floor(rand() * pool.length)];
    const idx = Math.floor(rand() * bag.length);
    return bag.splice(idx, 1)[0];
  };
  const handBag = pool.slice();
  const deckBag = pool.slice();
  if (pool.length && foe.hand) {
    for (let i = 0; i < foe.hand.length; i++) {
      const c = foe.hand[i];
      if (!c || c.cardId === 'coin') continue; // 幸运币是否持有是公开信息
      foe.hand[i] = makeCardLike(state, drawFrom(handBag));
    }
  }
  if (pool.length && foe.deck) {
    for (let i = 0; i < foe.deck.length; i++) {
      foe.deck[i] = makeCardLike(state, drawFrom(deckBag));
    }
  }
  // 奥秘：只知道数量 → 按后验候选牌组中的奥秘 / 职业奥秘池采样替换身份
  if (foe.secrets && foe.secrets.length) {
    const secretPool = [];
    const seenSecret = new Set();
    for (const c of belief.decks) {
      const deck = (deckIndexNow.byHero.get(foe.heroId) || []).find((d) => d.deckId === c.deckId);
      if (!deck) continue;
      for (const id of deck.cards) {
        const card = V5_CARDS[id];
        if (card && card.secret && !card.token && !seenSecret.has(id)) {
          seenSecret.add(id);
          secretPool.push({ cardId: id, name: card.name, when: card.effects?.[0]?.when || null, effects: [] });
        }
      }
    }
    if (!secretPool.length) secretPool.push(...secretPoolFor(foe.heroId));
    for (let i = 0; i < foe.secrets.length; i++) {
      if (secretPool.length) foe.secrets[i] = secretPool[Math.floor(rand() * secretPool.length)];
    }
  }
  foe.heroCard = null; // 对手英雄牌身份属于隐藏信息，确定化时清空
  return state;
}

function inPlaceShuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function makeCardLike(state, cardId) {
  const c = V5_CARDS[cardId] || {};
  return {
    uid: state.uid++,
    cardId,
    name: c.name || cardId,
    type: c.type || 'minion',
    cost: c.cost ?? 0,
    atk: c.atk || 0,
    hp: c.hp || c.dur || 1,
    kw: c.kw || {},
    effects: c.effects || [],
    upgraded: false,
  };
}
