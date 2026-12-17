// KamiNet policy-head read-out for the battle UI ("AI 代打" step highlight).
//
// How the probabilities are computed
// ----------------------------------
// KamiNet v4 policy head outputs 144 logits:
//   0..87   8 hand slots × 11 target slots (play a card)
//   88      "end turn"
//   89..93  hold   (own unit slot 0..4)
//   94..98  charge (own unit slot 0..4, melee only)
//   99..123 focus  (own unit slot 0..4 × enemy slot 0..4)
//   124..143 move  (from slot 0..4 × target slot 0..4, excluding self)
// `features.js` → `actionIndex(action, side)` maps an engine action onto that layout:
//   • play a card with no target              → handIndex * 11 + 0
//   • play a card targeting enemy slot s      → handIndex * 11 + 1 + s      (s = 0..4)
//   • play a card targeting own slot s        → handIndex * 11 + 6 + s      (s = 0..4)
//   • end turn                                → 88 (END_ACTION)
//   • tactical orders / moves                → 89..143 (see ORDER_* in features.js)
// The network was trained over the full 144-way table, while the
// UI must show a "selection rate" between the moves that are actually available right now.
// Therefore we take the legal actions from `engine.enumerateActions(state, side, { tactics: true })`
// (end turn + every playable card × every legal target + legal tactical orders/moves;
// unit placement comes from the engine's autoPlaceSlot)
// and run a temperature-1 softmax over ONLY those legal policy indices. The probabilities of the
// scored candidates sum to 1.
//
// Hand cards at position 8 or 9 (hand size can reach 10, but the policy head only covers the first
// 8 hand slots) have actionIndex() = -1: they stay in the returned candidate list with prob = null
// and are excluded from the softmax normalization (rare; the UI renders "—").
//
// This module never changes how the AI picks its moves — `planAITurn` still uses its own search.

import { enumerateActions, getCard, slotLabel } from './engine.js';
import { actionIndex, POLICY_SIZE } from './features.js';
import { getNet } from './ai.js';

export const POLICY_TEMPERATURE = 1;
export const DEFAULT_ALTERNATIVES = 4;

const SIDE_PREFIX = { enemy: '敌军', player: '友军' };

function describeTarget(state, target) {
  if (!target) return null;
  const sideName = target.side === 'enemy' ? 'enemy' : 'player';
  if (target.leader) {
    const leaderName = state?.sides?.[sideName]?.leaderName || '';
    const prefix = target.side === 'enemy' ? '敌方主将' : '己方主将';
    return {
      side: sideName, slot: null, leader: true, name: leaderName || '主将',
      text: `${prefix}${leaderName ? `「${leaderName}」` : ''}`,
      shortText: prefix,
    };
  }
  const unit = state?.sides?.[sideName]?.board?.[target.slot];
  const name = unit?.name || '单位';
  return {
    side: sideName, slot: target.slot, leader: false, name,
    text: `${SIDE_PREFIX[sideName] || '单位'}「${name}」`,
    shortText: `${target.side === 'enemy' ? '敌' : '友'}·${name}`,
  };
}

/**
 * Human-readable descriptor for an engine action (play card / end turn).
 * `main` is the headline verb phrase, `short` is the compact form used in the "备选" list.
 */
export function describeAction(state, side, action) {
  if (!action || action.kind === 'end') {
    return {
      kind: 'end', cardId: null, cardName: '结束回合', name: '结束回合',
      handIndex: null, target: null, placement: null, upgraded: false,
      main: '结束回合', targetText: '', placementText: '', short: '结束回合',
    };
  }
  if (action.kind === 'order') {
    const slot = action.slot;
    const unit = state?.sides?.[side]?.board?.[slot];
    const unitName = unit?.name || '单位';
    const order = action.order || {};
    const label = order.kind === 'hold' ? '固守' : order.kind === 'charge' ? '强攻' : '集火';
    const target = order.kind === 'focus' ? describeTarget(state, order.target) : null;
    return {
      kind: 'order', orderKind: order.kind || 'hold', cardId: null, cardName: `指令·${label}`, name: `指令·${label}`,
      handIndex: null, target, unitSlot: slot, placement: slotLabel(slot), upgraded: false,
      main: `下令「${unitName}」${label}`,
      targetText: target ? `→ ${target.text}` : '',
      placementText: `站位 ${slotLabel(slot)}`,
      short: target ? `${label}·${unitName}→${target.text}` : `${label}·${unitName}`,
    };
  }
  if (action.kind === 'move') {
    const fromSlot = action.fromSlot, toSlot = action.toSlot;
    const unit = state?.sides?.[side]?.board?.[fromSlot];
    const unitName = unit?.name || '单位';
    const occupied = !!state?.sides?.[side]?.board?.[toSlot];
    return {
      kind: 'move', cardId: null, cardName: '指令·换位', name: '指令·换位',
      handIndex: null, target: null, unitSlot: fromSlot, fromSlot, toSlot, placement: slotLabel(toSlot), upgraded: false,
      main: `移动「${unitName}」`,
      targetText: `→ ${slotLabel(toSlot)}${occupied ? '（与友军交换）' : ''}`,
      placementText: '',
      short: `移动·${unitName}→${slotLabel(toSlot)}`,
    };
  }
  const handIndex = Number.isInteger(action.handIndex) ? action.handIndex : null;
  const inst = handIndex != null ? state?.sides?.[side]?.hand?.[handIndex] : null;
  const card = inst ? getCard(inst.cardId) : null;
  const cardName = `${card?.name || inst?.cardId || '卡牌'}${inst?.upgraded ? '+' : ''}`;
  const target = describeTarget(state, action.target);
  const placement = action.slot != null ? slotLabel(action.slot) : null;
  const isPlay = action.kind === 'play';
  return {
    kind: action.kind || 'play',
    cardId: card?.id || inst?.cardId || null,
    cardName, name: cardName, handIndex, upgraded: !!inst?.upgraded,
    target, placement,
    main: isPlay ? `打出「${cardName}」` : '执行操作',
    targetText: target ? `→ ${target.text}` : '',
    placementText: placement ? `站位 ${placement}` : '',
    short: isPlay ? (target ? `${cardName}→${target.text}` : cardName) : (cardName !== '卡牌' ? cardName : '执行操作'),
  };
}

function sameAction(a, b) {
  if (!a || !b) return !a && !b;
  const ka = a.kind || 'play';
  const kb = b.kind || 'play';
  if (ka !== kb) return false;
  if (ka === 'end') return true;
  if (ka === 'order') {
    if (a.slot !== b.slot) return false;
    const oa = a.order || {}, ob = b.order || {};
    if (oa.kind !== ob.kind) return false;
    if (oa.kind !== 'focus') return true;
    const ta = oa.target || null, tb = ob.target || null;
    return !!ta && !!tb && ta.side === tb.side && ta.slot === tb.slot;
  }
  if (ka === 'move') return a.fromSlot === b.fromSlot && a.toSlot === b.toSlot;
  if (ka !== 'play') return false;
  if (a.handIndex !== b.handIndex) return false;
  const ta = a.target || null;
  const tb = b.target || null;
  if (!ta && !tb) return true;
  if (!ta || !tb) return false;
  return ta.side === tb.side && ta.slot === tb.slot && !!ta.leader === !!tb.leader;
}

/**
 * Legal candidates for `state` / `side`, each annotated with its KamiNet policy probability.
 *
 * @param {object} state  engine battle state
 * @param {'player'|'enemy'} side
 * @param {object} [opts] { temperature = 1, net }
 * @returns {{
 *   available: boolean, side: string, temperature: number,
 *   legalCount: number, scoredCount: number, unscoredCount: number,
 *   candidates: Array<object>,   // sorted by prob desc; unscored (prob=null) last
 * }}
 */
export function policyDistribution(state, side, opts = {}) {
  const rawT = Number(opts.temperature);
  const temperature = Number.isFinite(rawT) && rawT > 0 ? rawT : POLICY_TEMPERATURE;
  const net = opts.net !== undefined ? opts.net : getNet();
  let logits = null;
  if (net && net.ok && typeof net.policy === 'function') {
    try { logits = net.policy(state, side); } catch (err) { logits = null; }
  }
  const legalActions = enumerateActions(state, side, { tactics: opts.tactics !== false });
  const candidates = legalActions.map((action) => {
    const descriptor = describeAction(state, side, action);
    const index = actionIndex(action, side);
    const inRange = Number.isInteger(index) && index >= 0 && index < POLICY_SIZE;
    const logit = logits && inRange ? logits[index] : null;
    return { action, index: inRange ? index : null, scored: logit != null, logit, prob: null, ...descriptor };
  });
  const scored = candidates.filter((c) => c.scored);
  if (scored.length) {
    let maxLogit = -Infinity;
    for (const c of scored) if (c.logit > maxLogit) maxLogit = c.logit;
    const weights = new Map();
    let sum = 0;
    for (const c of scored) {
      const w = Math.exp((c.logit - maxLogit) / temperature);
      weights.set(c, w);
      sum += w;
    }
    for (const c of scored) c.prob = sum > 0 ? weights.get(c) / sum : 0;
  }
  candidates.sort((a, b) => (b.prob ?? -1) - (a.prob ?? -1));
  return {
    available: scored.length > 0,
    side,
    temperature,
    legalCount: candidates.length,
    scoredCount: scored.length,
    unscoredCount: candidates.length - scored.length,
    candidates,
  };
}

/**
 * Explain one AI decision: the chosen action's policy probability plus top alternatives, all
 * computed from the legal-candidate softmax at this decision state (not a sequence probability).
 *
 * @param {object} state  engine state BEFORE the action is applied
 * @param {'player'|'enemy'} side
 * @param {object} action engine action (e.g. one entry of a planAITurn plan, or { kind: 'end' })
 * @param {object} [opts] { temperature = 1, net, topK = 4 }
 * @returns {{
 *   available: boolean, side: string, temperature: number,
 *   legalCount: number, scoredCount: number, unscoredCount: number,
 *   chosen: object, alternatives: object[], alternativeCount: number,
 *   topK: number, note: string|null,
 * }}
 */
export function explainPolicyAction(state, side, action, opts = {}) {
  const topK = Number.isFinite(Number(opts.topK)) ? Math.max(0, Math.floor(Number(opts.topK))) : DEFAULT_ALTERNATIVES;
  const dist = policyDistribution(state, side, opts);
  let chosen = null;
  for (const c of dist.candidates) {
    if (sameAction(c.action, action)) { chosen = c; break; }
  }
  if (!chosen) {
    // The given action is not among the legal actions (should not happen for AI plans).
    // Keep it visible, but it has no share in the legal softmax.
    chosen = {
      action, index: null, scored: false, logit: null, prob: null, illegal: true,
      ...describeAction(state, side, action),
    };
  }
  const alternatives = [];
  let alternativeCount = 0;
  for (const c of dist.candidates) {
    if (c === chosen || !c.scored) continue;
    alternativeCount += 1;
    if (alternatives.length < topK) alternatives.push(c);
  }
  let note = null;
  if (!dist.available) note = 'KamiNet 策略头不可用，暂无法给出选择率';
  else if (chosen.prob == null) {
    note = chosen.illegal ? '该操作不在当前合法操作中'
      : chosen.index == null ? '手牌位置超出策略表（仅前 8 张手牌有策略输出）'
        : '该操作没有策略概率';
  }
  return {
    available: dist.available,
    side,
    temperature: dist.temperature,
    legalCount: dist.legalCount,
    scoredCount: dist.scoredCount,
    unscoredCount: dist.unscoredCount,
    chosen,
    alternatives,
    alternativeCount,
    topK,
    note,
  };
}

/** UI formatter: 0.4237 → "42%", tiny non-zero → "<1%", missing → "—". */
export function formatPolicyPercent(prob) {
  if (prob == null || !Number.isFinite(prob)) return '—';
  const pct = prob * 100;
  if (pct > 0 && pct < 0.5) return '<1%';
  return `${Math.round(pct)}%`;
}
