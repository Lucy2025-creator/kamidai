// KAMIDAI v7.3 · 信念驱动的主动策略切换（v73-belief-policy）
//
// 输入：公开观测（state + side）+ 后验分布（复用 belief.js 的 bayesBelief，仅用公开信息）。
// 输出：
//   · 是否触发反制策略（阈值 0.80 / 0.85 / 0.90 可配）；
//   · 对手卡组数据画像与后验加权混合画像（v73-belief-profile，牌表统计量）；
//   · 反制偏好（留嘲讽/回复/解场/留 AOE/优先交换/避免铺场/抢脸/防奥秘）；
//   · 候选动作打分偏置（搜索先验 / 候选动作打分调整），或条件特征向量供模型使用；
//   · 奖励塑形：正确识别+针对获胜正奖励、误判/误触发惩罚、校准项。
//
// 隐藏信息合规：与 belief.js 一致，只读取对手职业、已公开打出的牌、场上明牌、
// 手牌/牌库/奥秘张数；绝不读取 foe.hand / foe.deck / foe.secrets[i].cardId / foe.heroCard。
// 本模块纯同步、无 DOM / Node fs 依赖；可被评测脚本与训练管线（B1）直接 import。

import { V5_CARDS } from './cards.js';
import {
  bayesBelief, extractObserved, beliefEntropy, cardMeta,
} from './belief.js';
import {
  deckProfile, profileById, mixtureProfile, counterPreferences,
} from './v73-belief-profile.js';
import { cardFaceDamage } from './expert.js';

// ---------------------------------------------------------------------------
// 特征维度与命名（供模型条件化 / 自检对齐）
// ---------------------------------------------------------------------------
export const BELIEF_FEATURE_NAMES = [
  'confidence',        // Top-1 后验概率
  'top2Prob',          // Top-2 后验概率
  'margin',            // Top-1 − Top-2 余量
  'entropyNorm',       // 后验熵 / log2(K)
  'mixAggro', 'mixMidrange', 'mixControl', 'mixCombo',
  'cheapShare', 'highShare',
  'typeMinion', 'typeSpell', 'typeWeapon', 'typeLocation',
  'pcBurn', 'pcAoe', 'pcRemoval', 'pcHeal', 'pcTaunt', 'pcSecret',
];
export const BELIEF_FEATURE_DIM = BELIEF_FEATURE_NAMES.length;

const clamp1 = (v) => Math.max(-1, Math.min(1, v));

// ---------------------------------------------------------------------------
// 后验信念提取（公开信息）
// ---------------------------------------------------------------------------

/**
 * 从公开局面构建信念信息。
 * @param {object} state 对局状态
 * @param {('player'|'enemy')} side 观察者视角
 * @param {object} opts { ctx?: object, topK?: number }
 * @returns {object} beliefInfo
 */
export function beliefInfoFromState(state, side, opts = {}) {
  const foe = state.players[side === 'player' ? 'enemy' : 'player'];
  const empty = emptyInfo(side, foe?.heroId || 'unknown');
  if (!foe) return empty;

  const observed = extractObserved(foe);
  const ctx = opts.ctx || {
    turn: state.turn || 0,
    maxMana: foe.maxMana || 0,
    mana: foe.mana || 0,
  };
  let belief;
  try {
    belief = bayesBelief(foe.heroId, observed, { topK: opts.topK || 8, ctx });
  } catch (e) {
    return empty;
  }

  const all = belief.allDecks || [];
  const top = all[0] || null;
  const second = all[1] || null;
  const confidence = top ? top.probability : 0;
  const top2 = second ? second.probability : 0;
  const margin = top ? confidence - top2 : 0;
  const entropy = beliefEntropy(all.map((d) => d.probability));
  const k = Math.max(2, all.length);
  const entropyNorm = entropy / Math.log2(k);

  const mixture = mixtureProfile(all);
  const prefs = counterPreferences(mixture, belief.archetypeMix);
  const topProfile = top ? profileById(top.deckId) : null;

  return {
    side,
    heroId: foe.heroId,
    observed,
    candidates: all.slice(0, 8).map((d) => ({
      deckId: d.deckId, name: d.name, archetype: d.archetype,
      probability: d.probability, matched: d.matched, missing: d.missing,
    })),
    top,
    topDeckId: top?.deckId || null,
    topDeckName: top?.name || null,
    confidence,
    top2Prob: top2,
    margin,
    entropy,
    entropyNorm,
    archetypeMix: belief.archetypeMix,
    archetype: belief.archetype,
    unknownMass: belief.unknownMass,
    mixtureProfile: mixture,
    topProfile,
    preferences: prefs,
    posterior: all,
  };
}

function emptyInfo(side, heroId) {
  return {
    side, heroId, observed: [], candidates: [], top: null,
    topDeckId: null, topDeckName: null, confidence: 0, top2Prob: 0, margin: 0,
    entropy: 0, entropyNorm: 1,
    archetypeMix: { aggro: 0.25, midrange: 0.25, control: 0.25, combo: 0.25 },
    archetype: 'midrange', unknownMass: 1,
    mixtureProfile: null, topProfile: null,
    preferences: zeroPrefs(), posterior: [],
  };
}

function zeroPrefs() {
  return {
    keepTaunt: 0, keepHeal: 0, keepRemoval: 0, preserveAoe: 0,
    tradeFirst: 0, avoidOvercommit: 0, goFace: 0, aroundSecret: 0,
  };
}

// ---------------------------------------------------------------------------
// 触发判定
// ---------------------------------------------------------------------------

/**
 * 是否达到阈值触发反制策略。
 * @param {object} info beliefInfo
 * @param {number} threshold 0.80 / 0.85 / 0.90；阈值 ≥1 表示永不触发（baseline）
 * @returns {{trigger:boolean, threshold:number, confidence:number, topDeckId:string|null}}
 */
export function shouldTriggerCounter(info, threshold = 0.85) {
  const thr = Number(threshold);
  const trigger = Number.isFinite(thr) && thr < 1 && (info?.confidence || 0) >= thr;
  return {
    trigger,
    threshold: thr,
    confidence: info?.confidence || 0,
    topDeckId: info?.topDeckId || null,
  };
}

// ---------------------------------------------------------------------------
// 条件特征向量（供模型把后验向量 / 画像作为策略条件输入）
// ---------------------------------------------------------------------------

/**
 * 计算信念条件特征向量 + 结构化信息。
 * @returns {{features:number[], info:object, dim:number}}
 */
export function computeBeliefFeatures(state, side, opts = {}) {
  const info = beliefInfoFromState(state, side, opts);
  const m = info.mixtureProfile;
  const ts = m?.typeShare || {};
  const pc = m?.perCard || {};
  const features = [
    info.confidence,
    info.top2Prob,
    clamp1(info.margin),
    clamp1(info.entropyNorm),
    info.archetypeMix.aggro || 0,
    info.archetypeMix.midrange || 0,
    info.archetypeMix.control || 0,
    info.archetypeMix.combo || 0,
    m?.cheapShare ?? 0,
    m?.highShare ?? 0,
    ts.minion ?? 0, ts.spell ?? 0, ts.weapon ?? 0, ts.location ?? 0,
    pc.burn ?? 0, pc.aoe ?? 0, pc.removal ?? 0, pc.healArmor ?? 0,
    pc.taunt ?? 0, pc.secret ?? 0,
  ];
  return { features, info, dim: BELIEF_FEATURE_DIM };
}

// ---------------------------------------------------------------------------
// 动作分类（公开信息 + 己方手牌；不碰对手隐藏区域）
// ---------------------------------------------------------------------------

function cardOf(state, side, action) {
  if (action?.type !== 'play' || action.handIndex == null) return null;
  const p = state.players[side];
  const inst = p.hand[action.handIndex] || null;
  if (!inst) return null;
  const card = V5_CARDS[inst.cardId] || null;
  return { inst, card };
}

/** 动作分类与标签（用于反制偏置）。 */
export function classifyAction(state, side, action) {
  const out = {
    kind: 'other', faceAttack: false, tradeAttack: false,
    playTaunt: false, playHeal: false, playBurn: false, playAoe: false,
    playRemoval: false, playMinion: false, playCard: false,
  };
  if (!action) return out;
  switch (action.type) {
    case 'play': {
      out.kind = 'play';
      const { inst, card } = cardOf(state, side, action) || {};
      if (!card) return out;
      out.playCard = true;
      out.playMinion = card.type === 'minion';
      const kw = card.kw || {};
      if (kw.taunt) out.playTaunt = true;
      const effects = card.effects || [];
      if (effects.some((e) => e.op === 'heal')) out.playHeal = true;
      if (cardFaceDamage(card) > 0) out.playBurn = true;
      if (effects.some((e) => e.op === 'damage' && ['allEnemies', 'allCharacters', 'allEnemyMinions', 'allMinions', 'allCharacters'].includes(e.t || ''))) out.playAoe = true;
      if (effects.some((e) => e.op === 'damage' && ['enemyMinion', 'enemyCharacter', 'anyMinion', 'anyCharacter', 'randomEnemyMinion'].includes(e.t || ''))) out.playRemoval = true;
      return out;
    }
    case 'attack': {
      out.kind = 'attack';
      if (action.target?.type === 'hero') out.faceAttack = true;
      else out.tradeAttack = true;
      return out;
    }
    case 'heroPower': out.kind = 'heroPower'; return out;
    case 'location': out.kind = 'location'; return out;
    case 'trade': case 'forge': out.kind = 'trade'; return out;
    default: out.kind = 'end'; return out;
  }
}

// ---------------------------------------------------------------------------
// 候选动作打分偏置
// ---------------------------------------------------------------------------

/**
 * 计算单个候选动作的反制偏置（加在基础分之上）。
 * 偏置幅度由反制偏好 × 动作类别决定；默认权重 biasWeight 可配。
 *
 * @param {object} state 对局状态
 * @param {('player'|'enemy')} side
 * @param {object} action 候选动作
 * @param {object} info beliefInfo
 * @param {object} opts { biasWeight?: number, avoidOvercommitBoard?: number }
 * @returns {{bias:number, tags:string[]}}
 */
export function beliefActionBias(state, side, action, info, opts = {}) {
  const w = Number(opts.biasWeight ?? 0.15);
  const mode = opts.preferenceMode || 'full'; // full | retention（v2 迭代：只保留留牌类偏好，去掉抢脸/交换/铺场/奥秘项）
  const prefs = info?.preferences || zeroPrefs();
  const cls = classifyAction(state, side, action);
  const tags = [];
  let bias = 0;

  if (cls.playTaunt && prefs.keepTaunt > 0) { bias += prefs.keepTaunt * w; tags.push('taunt-vs-burn'); }
  if (cls.playHeal && prefs.keepHeal > 0) { bias += prefs.keepHeal * w; tags.push('heal-vs-burn'); }
  if (cls.playRemoval && prefs.keepRemoval > 0) { bias += prefs.keepRemoval * w; tags.push('removal-vs-aggro'); }
  if (cls.playAoe && prefs.preserveAoe > 0) { bias += prefs.preserveAoe * w; tags.push('aoe-vs-spam'); }

  if (mode !== 'retention') {
    if (cls.faceAttack) {
      if (prefs.goFace > 0) { bias += prefs.goFace * w; tags.push('face-vs-control'); }
      else if (prefs.goFace < 0) { bias += prefs.goFace * w; tags.push('hold-vs-aggro'); }
    }
    if (cls.tradeAttack && prefs.tradeFirst > 0) { bias += prefs.tradeFirst * w; tags.push('trade-first'); }

    // 避免铺场过开：对手 AOE 高时，己方场面已宽再下随从给小惩罚
    const me = state.players[side];
    const boardWide = (me.board || []).length >= (opts.avoidOvercommitBoard ?? 2);
    if (cls.playMinion && prefs.avoidOvercommit > 0 && boardWide) {
      bias -= prefs.avoidOvercommit * w * 0.6;
      tags.push('avoid-overcommit');
    }

    // 防奥秘：对手带奥秘且我方动作不是攻击结算时，给极保守的小幅扣分（权重很低，避免过度畏手畏脚）
    const foe = state.players[side === 'player' ? 'enemy' : 'player'];
    const hasSecret = (foe.secrets || []).length > 0;
    if (hasSecret && prefs.aroundSecret > 0 && cls.kind === 'play' && !cls.attack) {
      bias -= prefs.aroundSecret * w * 0.15;
      tags.push('around-secret');
    }
  }

  return { bias: +bias.toFixed(4), tags };
}

/**
 * 反制策略动作选择：在基础策略给出的候选上叠加信念偏置。
 * @param {object} state
 * @param {('player'|'enemy')} side
 * @param {Array<{action:object, baseScore:number}>} candidates 候选（含基础分）
 * @param {object} info beliefInfo
 * @param {object} opts { biasWeight, pick?: 'best' }
 * @returns {{best:object, bestScore:number, ranked:Array<{action,baseScore,bias,tags}>}}
 */
export function selectCounterAction(state, side, candidates, info, opts = {}) {
  const ranked = (candidates || []).map((c) => {
    const { bias, tags } = beliefActionBias(state, side, c.action, info, opts);
    return {
      action: c.action,
      baseScore: c.baseScore,
      bias,
      score: c.baseScore + bias,
      tags,
    };
  });
  ranked.sort((a, b) => b.score - a.score);
  const best = ranked[0] || null;
  return { best: best?.action || null, bestScore: best?.score ?? 0, ranked };
}

// ---------------------------------------------------------------------------
// 奖励塑形（RL 接入）
// ---------------------------------------------------------------------------

export const BELIEF_REWARD_CONFIG = {
  version: 'v73-belief-1.0',
  terminal: { win: 1.0, loss: -1.0, draw: 0.0 },
  // 识别正确且获胜：额外正奖励；识别正确（未获胜）：小幅正奖励（鼓励校准识别）
  identifyCorrectWin: 0.30,
  identifyCorrect: 0.05,
  // 触发反制但识别错误：惩罚；低置信误触发（触发但边际很薄）：小幅惩罚
  misidentify: -0.15,
  falseTrigger: -0.06,
  // 校准项权重（Brier 平方误差项）
  calibration: 0.10,
  gamma: 0.97,
};

/** Brier 校准误差：(p − y)²，y∈{0,1}。 */
export function beliefBrier(confidence, correct) {
  const p = Math.max(0, Math.min(1, Number(confidence) || 0));
  const y = correct ? 1 : 0;
  return (p - y) ** 2;
}

/** 对数损失校准项（−[y·ln p +(1−y)·ln(1−p)]），p 截断防 ln 0。 */
export function beliefLogLoss(confidence, correct) {
  const p = Math.max(1e-6, Math.min(1 - 1e-6, Number(confidence) || 0));
  const y = correct ? 1 : 0;
  return -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
}

/**
 * 终局奖励塑形。
 * @param {object} args
 * @param {boolean} args.triggered 是否触发反制策略
 * @param {boolean|null} args.correct 识别是否正确（truth 对照；离线/评测可用，在线隐藏信息下不可得）
 * @param {boolean} args.won 是否获胜
 * @param {number} args.confidence 触发时的 Top-1 置信度
 * @param {object} [cfg] BELIEF_REWARD_CONFIG 覆盖
 * @returns {{total:number, terminal:number, shaping:number, breakdown:object}}
 */
export function beliefTerminalShaping(args, cfg = BELIEF_REWARD_CONFIG) {
  const C = { ...BELIEF_REWARD_CONFIG, ...cfg };
  const { triggered, correct, won, confidence } = args;
  const terminal = won ? C.terminal.win : (!args.draw ? C.terminal.loss : C.terminal.draw);

  let shaping = 0;
  const breakdown = { identifyCorrectWin: 0, identifyCorrect: 0, misidentify: 0, falseTrigger: 0, calibration: 0 };

  if (triggered && correct === true) {
    if (won) { breakdown.identifyCorrectWin = C.identifyCorrectWin; shaping += C.identifyCorrectWin; }
    else { breakdown.identifyCorrect = C.identifyCorrect; shaping += C.identifyCorrect; }
  } else if (triggered && correct === false) {
    breakdown.misidentify = C.misidentify;
    shaping += C.misidentify;
  }
  // 误触发：触发但置信边际薄（top1−top2 < 0.1）视作低置信触发
  if (triggered && args.margin != null && args.margin < 0.1) {
    breakdown.falseTrigger = C.falseTrigger;
    shaping += C.falseTrigger;
  }
  // 校准项：置信度越偏离对错，惩罚越大（Brier）
  if (correct != null) {
    const cal = -C.calibration * beliefBrier(confidence, correct);
    breakdown.calibration = +cal.toFixed(4);
    shaping += cal;
  }

  return {
    total: terminal + shaping,
    terminal,
    shaping: +shaping.toFixed(4),
    breakdown,
  };
}

/**
 * 记录一条信念训练样本（供 B1 训练管线收集 batch）。
 * 在线 RL 中 correct 要到终局对照 truth 才能回填；这里先存预测与触发状态，终局再补 reward。
 */
export function makeBeliefSample(state, side, info, opts = {}) {
  return {
    side,
    heroId: info?.heroId || null,
    topDeckId: info?.topDeckId || null,
    confidence: info?.confidence || 0,
    margin: info?.margin || 0,
    triggered: shouldTriggerCounter(info, opts.threshold ?? 0.85).trigger,
    features: computeBeliefFeatures(state, side).features,
    preferences: info?.preferences || zeroPrefs(),
    observed: info?.observed || [],
    // 终局回填字段
    correct: null,
    won: null,
    reward: null,
  };
}

/** 供自检：返回偏好零值结构。 */
export function zeroPreference() { return zeroPrefs(); }
