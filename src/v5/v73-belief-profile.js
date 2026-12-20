// KAMIDAI v7.3 · 对手卡组数据画像（v73-belief-profile）
//
// 仅由 DECK_DB 牌表（卡牌列表）离线统计出牌表特征：费用曲线、类型配比、直伤/AOE/单体解场/
// 回复/嘲讽/过牌/召唤/奥秘/冲锋/武器等类别频次与强度。不读取任何“为什么强/胜率”标签，
// 不读取对局真相；所有画像都是牌表层面的可复核统计量。
//
// 复用（只读导入，不修改）：deck-eval.js 的 normalizeCards / featureSignature。
// 本模块纯同步、无 DOM / Node fs 依赖；可被评测脚本与训练管线（B1）直接 import。

import { DECK_DB } from './deck-db.js';
import { normalizeCards, featureSignature } from './deck-eval.js';

const profileCache = new Map();
const statsCache = new Map();

/** 合法牌组（与 v71-eval 口径一致：11 职业、≥20 张）。 */
function validDecks() {
  return (DECK_DB || []).filter(
    (d) => d && Array.isArray(d.cards) && d.cards.length >= 20 && d.heroId
  );
}

/**
 * 单套牌的牌表画像。返回归一化份额与原始计数；所有数字可 JSON 序列化。
 * @param {object} deck DECK_DB 条目
 */
export function deckProfile(deck) {
  if (!deck) return null;
  const hit = profileCache.get(deck.id);
  if (hit) return hit;

  const norm = normalizeCards(deck.cards);
  const sig = featureSignature(norm);
  const n = norm.total || 1;

  const profile = {
    deckId: deck.id,
    name: deck.name,
    heroId: deck.heroId,
    archetype: deck.archetype || 'midrange',
    source: deck.source || 'starter',
    era: deck.era || '',
    cards: deck.cards.slice(),
    // 费用曲线（0..10 费张数）与节奏份额
    curve: sig.curve.slice(0, 11),
    avgCost: sig.avgCost,
    cheapShare: sig.cheapShare, // ≤2 费份额
    highShare: sig.highShare,   // ≥6 费份额
    // 类型份额
    typeShare: {
      minion: +(sig.minion / n).toFixed(4),
      spell: +(sig.spell / n).toFixed(4),
      weapon: +(sig.weapon / n).toFixed(4),
      location: +(sig.location / n).toFixed(4),
    },
    // 牌表类别计数 / 强度（原始值，未归一）
    counts: {
      burn: sig.burn,            // 可打脸直伤标称伤害合计
      aoe: sig.aoe,              // AOE 伤害牌张数
      removal: sig.removal,      // 单体解场牌张数
      draw: sig.draw,            // 过牌数量
      healArmor: sig.healArmor,  // 回复/护甲标称合计
      taunt: sig.taunt,          // 嘲讽张数
      summon: sig.summon,        // 召唤数量
      secret: sig.secret,        // 奥秘张数
      spellDmg: sig.spellDmg,    // 法术伤害关键词张数
      chargeRush: sig.chargeRush,// 冲锋/突袭张数
      weaponAtk: sig.weaponAtk,  // 武器攻击力×耐久
      minion: sig.minion,
      spell: sig.spell,
    },
    // 归一化到每牌（便于跨牌组比较）
    perCard: {
      burn: +(sig.burn / n).toFixed(4),
      aoe: +(sig.aoe / n).toFixed(4),
      removal: +(sig.removal / n).toFixed(4),
      healArmor: +(sig.healArmor / n).toFixed(4),
      taunt: +(sig.taunt / n).toFixed(4),
      secret: +(sig.secret / n).toFixed(4),
    },
  };
  profileCache.set(deck.id, profile);
  return profile;
}

/** 按 deckId 取画像；找不到返回 null。 */
export function profileById(deckId) {
  const d = validDecks().find((x) => x.id === deckId);
  return d ? deckProfile(d) : null;
}

/**
 * 全库牌表特征的均值 / 标准差（数据驱动阈值用，避免手写“多少算高”）。
 * 仅统计连续型 perCard / 份额字段。
 */
export function dbStats() {
  if (statsCache.has('stats')) return statsCache.get('stats');
  const decks = validDecks().map(deckProfile).filter(Boolean);
  const keys = [
    'cheapShare', 'highShare',
    'perCard.burn', 'perCard.aoe', 'perCard.removal', 'perCard.healArmor',
    'perCard.taunt', 'perCard.secret',
  ];
  const get = (p, k) => k.split('.').reduce((o, k2) => (o ? o[k2] : 0), p);
  const stats = {};
  for (const k of keys) {
    const vals = decks.map((p) => get(p, k));
    const mean = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
    const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (vals.length || 1);
    stats[k] = { mean: +mean.toFixed(4), std: +Math.sqrt(variance).toFixed(4) || 1e-6 };
  }
  statsCache.set('stats', stats);
  return stats;
}

function zScore(profile, key) {
  const stats = dbStats();
  const s = stats[key];
  if (!s) return 0;
  const get = (p, k) => k.split('.').reduce((o, k2) => (o ? o[k2] : 0), p);
  const z = (get(profile, key) - s.mean) / (s.std || 1e-6);
  return Math.max(-3, Math.min(3, z));
}

const clamp1 = (v) => Math.max(-1, Math.min(1, v));

/**
 * 由牌表画像推导反制偏好（counter preferences）。
 * 每个分量 ∈ [-1,1]：正值表示“倾向于这么打 / 留这类牌”，负值表示相反。
 * 方向完全由画像相对全库均值的偏离推出；不写死“某卡组强/弱”。
 *
 * 输出分量：
 *  - keepTaunt   倾向留嘲讽（对手直伤高）
 *  - keepHeal    倾向留回复/护甲（对手直伤高）
 *  - keepRemoval 倾向留单体解场（对手快攻铺场）
 *  - preserveAoe 倾向留 AOE（对手铺场/快攻）
 *  - tradeFirst  倾向优先交换随从（对手快攻 或 对手有 AOE 不宜铺）
 *  - avoidOvercommit 避免把场面铺太开（对手 AOE 高）
 *  - goFace      倾向抢脸/压血线（对手控制，需要抢节奏）；对快攻为负
 *  - aroundSecret 谨慎对待对手奥秘（对手带奥秘）
 *
 * @param {object} profile deckProfile 输出（可为后验加权混合画像）
 * @param {object} archetypeMix {aggro,midrange,control,combo} 后验 archetype 混合（可选）
 */
export function counterPreferences(profile, archetypeMix = null) {
  if (!profile) return emptyPreferences();
  const burnZ = zScore(profile, 'perCard.burn');
  const aoeZ = zScore(profile, 'perCard.aoe');
  const secretZ = zScore(profile, 'perCard.secret');
  const cheapZ = zScore(profile, 'cheapShare');
  const highZ = zScore(profile, 'highShare');

  const aggro = archetypeMix?.aggro ?? Math.max(0, cheapZ / 3);
  const control = archetypeMix?.control ?? Math.max(0, highZ / 3);

  const prefs = {
    keepTaunt: clamp1(burnZ * 0.7),
    keepHeal: clamp1(burnZ * 0.7),
    keepRemoval: clamp1(cheapZ * 0.6 + Math.max(0, aggro - 0.3) * 0.5),
    preserveAoe: clamp1(cheapZ * 0.5 + Math.max(0, aggro - 0.3) * 0.4),
    tradeFirst: clamp1(cheapZ * 0.5 + aoeZ * 0.4),
    avoidOvercommit: clamp1(aoeZ * 0.7),
    goFace: clamp1(control * 0.6 - Math.max(0, aggro - 0.3) * 0.5),
    aroundSecret: clamp1(secretZ * 0.8),
  };
  return prefs;
}

function emptyPreferences() {
  return {
    keepTaunt: 0, keepHeal: 0, keepRemoval: 0, preserveAoe: 0,
    tradeFirst: 0, avoidOvercommit: 0, goFace: 0, aroundSecret: 0,
  };
}

/**
 * 后验加权混合画像：把 allDecks 候选按 probability 加权，平均各牌表特征。
 * @param {Array<{deckId, probability, cards?}>} posteriorDecks bayesBelief 的 allDecks / decks
 * @returns {object} 混合画像（结构同 deckProfile，counts/perCard 为加权均值）
 */
export function mixtureProfile(posteriorDecks) {
  const list = (posteriorDecks || []).filter((d) => d && (d.probability || 0) > 0);
  if (!list.length) return null;
  let mass = 0;
  const acc = {
    avgCost: 0, cheapShare: 0, highShare: 0,
    typeShare: { minion: 0, spell: 0, weapon: 0, location: 0 },
    perCard: { burn: 0, aoe: 0, removal: 0, healArmor: 0, taunt: 0, secret: 0 },
    counts: { burn: 0, aoe: 0, removal: 0, draw: 0, healArmor: 0, taunt: 0, summon: 0, secret: 0, chargeRush: 0, weaponAtk: 0 },
  };
  for (const d of list) {
    const p = profileById(d.deckId);
    if (!p) continue;
    const w = d.probability;
    mass += w;
    acc.avgCost += w * p.avgCost;
    acc.cheapShare += w * p.cheapShare;
    acc.highShare += w * p.highShare;
    for (const k of Object.keys(acc.typeShare)) acc.typeShare[k] += w * p.typeShare[k];
    for (const k of Object.keys(acc.perCard)) acc.perCard[k] += w * p.perCard[k];
    for (const k of Object.keys(acc.counts)) acc.counts[k] += w * p.counts[k];
  }
  if (mass <= 0) return null;
  const norm = (o) => { for (const k of Object.keys(o)) o[k] = +(o[k] / mass).toFixed(4); return o; };
  acc.avgCost = +(acc.avgCost / mass).toFixed(3);
  acc.cheapShare = +(acc.cheapShare / mass).toFixed(4);
  acc.highShare = +(acc.highShare / mass).toFixed(4);
  norm(acc.typeShare); norm(acc.perCard); norm(acc.counts);
  acc.deckId = 'mixture';
  acc.name = '后验混合画像';
  acc.archetype = 'mixture';
  return acc;
}

/** 供自检/文档使用：返回库内画像数量与字段清单。 */
export function profileInventory() {
  const decks = validDecks();
  return { deckCount: decks.length, cached: profileCache.size, fields: Object.keys(emptyPreferences()) };
}
