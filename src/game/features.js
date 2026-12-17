// Feature encoder shared by the browser AI, the Node search/training scripts and data pipeline.
// It deliberately NEVER looks at the opponent's hand identities or either deck order.
import { getCard, getVariant, getPlayCost, hasKw, kwVal, modSum } from './engine.js';

export const HAND_SLOTS = 8;
export const TARGET_SLOTS = 11; // 0 none, 1-5 enemy slots, 6-10 own slots
export const PLAY_ACTION_COUNT = HAND_SLOTS * TARGET_SLOTS; // 88
export const END_ACTION = PLAY_ACTION_COUNT; // 88 (stable: old play/end indices do not move)
// Tactical order actions (KamiNet v4, "tactics" head). Appended after END_ACTION so the 89 legacy slots keep their meaning:
//   89..93   hold   own slot 0..4
//   94..98   charge own slot 0..4 (melee only)
//   99..123  focus  own slot 0..4 × enemy slot 0..4
//   124..143 move   fromSlot 0..4 × (the 4 other slots, in ascending slot order)
export const ORDER_SLOTS = 5;
export const ORDER_HOLD_BASE = END_ACTION + 1; // 89
export const ORDER_CHARGE_BASE = ORDER_HOLD_BASE + ORDER_SLOTS; // 94
export const ORDER_FOCUS_BASE = ORDER_CHARGE_BASE + ORDER_SLOTS; // 99
export const ORDER_MOVE_BASE = ORDER_FOCUS_BASE + ORDER_SLOTS * ORDER_SLOTS; // 124
export const ORDER_ACTION_COUNT = ORDER_SLOTS + ORDER_SLOTS + ORDER_SLOTS * ORDER_SLOTS + ORDER_SLOTS * (ORDER_SLOTS - 1); // 55
export const POLICY_SIZE = END_ACTION + 1 + ORDER_ACTION_COUNT; // 144
export const LEGACY_POLICY_SIZE = END_ACTION + 1; // 89 (KamiNet v1-v3 models; rejected gracefully by KamiNet)
export const GLOBAL_FEATURES = 16;
export const BOARD_FEATURES = 26;
export const SLOT_FEATURES = 24;
export const HAND_FEATURES = 12;
export const STATE_FEATURE_SIZE = GLOBAL_FEATURES + BOARD_FEATURES * 2 + SLOT_FEATURES * 10 + HAND_FEATURES * HAND_SLOTS; // 404

const clip = (x) => Math.max(-4, Math.min(4, x));

export function actionIndex(action, perspective) {
  if (!action) return -1;
  if (action.kind === 'end') return END_ACTION;
  if (action.kind === 'play' || action.kind == null) {
    const h = action.handIndex;
    if (!Number.isInteger(h) || h < 0 || h >= HAND_SLOTS) return -1;
    let t = 0;
    if (action.target) {
      if (!Number.isInteger(action.target.slot) || action.target.slot < 0 || action.target.slot >= 5) return -1;
      t = action.target.side === perspective ? 6 + action.target.slot : 1 + action.target.slot;
    }
    return h * TARGET_SLOTS + t;
  }
  if (action.kind === 'order') {
    const slot = action.slot;
    if (!Number.isInteger(slot) || slot < 0 || slot >= ORDER_SLOTS) return -1;
    const order = action.order || {};
    if (order.kind === 'hold') return ORDER_HOLD_BASE + slot;
    if (order.kind === 'charge') return ORDER_CHARGE_BASE + slot;
    if (order.kind === 'focus') {
      const t = order.target;
      if (!t || t.side === perspective) return -1;
      if (!Number.isInteger(t.slot) || t.slot < 0 || t.slot >= ORDER_SLOTS) return -1;
      return ORDER_FOCUS_BASE + slot * ORDER_SLOTS + t.slot;
    }
    return -1;
  }
  if (action.kind === 'move') {
    const from = action.fromSlot, to = action.toSlot;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return -1;
    if (from < 0 || from >= ORDER_SLOTS || to < 0 || to >= ORDER_SLOTS || from === to) return -1;
    const toIdx = to < from ? to : to - 1;
    return ORDER_MOVE_BASE + from * (ORDER_SLOTS - 1) + toIdx;
  }
  return -1;
}

function boardStats(side) {
  const units = [];
  for (const u of side.board) if (u && u.hp > 0) units.push(u);
  let atk = 0, hp = 0, shield = 0, cost = 0, maxAtk = 0, thorns = 0, thunder = 0, sp = 0, regen = 0, frenzy = 0;
  let guard = 0, first = 0, dbl = 0, pierce = 0, deadly = 0, ls = 0, ward = 0, stealth = 0;
  let frost = 0, burn = 0, poison = 0, vuln = 0, weak = 0, value = 0;
  const tribes = {};
  for (const u of units) {
    atk += u.atk; hp += u.hp; shield += u.shield; cost += u.cost || 0; maxAtk = Math.max(maxAtk, u.atk);
    if (hasKw(u, 'guard')) guard++; if (hasKw(u, 'first')) first++; if (hasKw(u, 'double')) dbl++;
    if (hasKw(u, 'pierce')) pierce++; if (hasKw(u, 'deadly')) deadly++; if (hasKw(u, 'lifesteal')) ls++;
    if (hasKw(u, 'ward')) ward++; if (hasKw(u, 'stealth')) stealth++;
    thorns += kwVal(u, 'thorns'); thunder += kwVal(u, 'thunder'); sp += kwVal(u, 'spellpower'); regen += kwVal(u, 'regen'); frenzy += kwVal(u, 'frenzy');
    if (u.status.frost > 0) frost++; burn += u.status.burn || 0; poison += u.status.poison || 0;
    if (u.status.vuln > 0) vuln++; if (u.status.weak > 0) weak++;
    value += u.atk * 1.05 + u.hp * 0.8 + u.shield * 0.7 + (u.cost || 0) * 0.35;
    if (hasKw(u, 'double')) value += u.atk * 0.7; if (hasKw(u, 'first')) value += u.atk * 0.25;
    if (hasKw(u, 'deadly')) value += 3; if (hasKw(u, 'ward')) value += 2.5; if (hasKw(u, 'guard')) value += 1.5;
    if (hasKw(u, 'lifesteal')) value += 1.5; if (hasKw(u, 'pierce')) value += 1.5;
    value += kwVal(u, 'thorns') * 0.6 + kwVal(u, 'spellpower') * 1.8 + kwVal(u, 'thunder') * 1.2 + kwVal(u, 'regen') * 0.8 + kwVal(u, 'frenzy') * 1.3;
    if (hasKw(u, 'stealth')) value += 1.5;
    value -= (u.status.burn || 0) * 0.5 + (u.status.poison || 0) * 0.7 + (u.status.vuln || 0) * 0.4;
    if (tribes[u.tribe]) tribes[u.tribe]++; else tribes[u.tribe] = 1;
  }
  const maxTribe = Math.max(1, ...Object.values(tribes));
  return [units.length / 5, atk / 20, hp / 40, shield / 20, cost / 30, maxAtk / 12, guard / 5, first / 5, dbl / 5,
    pierce / 5, deadly / 5, ls / 5, ward / 5, stealth / 5, thorns / 10, thunder / 10, sp / 8, regen / 8, frenzy / 8,
    frost / 5, burn / 10, poison / 10, vuln / 5, weak / 5, (units.length ? maxTribe / units.length : 0), value / 40].map(clip);
}

function unitFeatures(u) {
  const a = [1, u.atk / 12, u.hp / 12, u.maxHp / 12, u.shield / 10, (u.cost || 0) / 8,
    hasKw(u, 'guard') ? 1 : 0, hasKw(u, 'first') ? 1 : 0, hasKw(u, 'double') ? 1 : 0, hasKw(u, 'pierce') ? 1 : 0,
    hasKw(u, 'deadly') ? 1 : 0, hasKw(u, 'lifesteal') ? 1 : 0, hasKw(u, 'ward') ? 1 : 0, hasKw(u, 'stealth') ? 1 : 0,
    kwVal(u, 'thunder') / 5, kwVal(u, 'spellpower') / 3, kwVal(u, 'regen') / 3, kwVal(u, 'frenzy') / 3, kwVal(u, 'thorns') / 5,
    u.status.frost > 0 ? 1 : 0, (u.status.burn || 0) / 8, (u.status.poison || 0) / 8, (u.status.vuln || 0) / 4, (u.status.weak || 0) / 4];
  return a.map(clip);
}
const EMPTY_SLOT = new Array(SLOT_FEATURES).fill(0);

function handSlotFeatures(state, sideName, side, h) {
  const inst = side.hand[h];
  if (!inst) return new Array(HAND_FEATURES).fill(0);
  const card = getCard(inst.cardId);
  if (!card) return new Array(HAND_FEATURES).fill(0);
  const v = getVariant(card, inst.upgraded);
  const cost = getPlayCost(state, sideName, h).cost;
  const unitAtk = v.type === 'unit' ? (v.atk || 0) : 0;
  const unitHp = v.type === 'unit' ? (v.hp || 0) : 0;
  return [
    1, (v.cost || 0) / 10, v.type === 'unit' ? 1 : 0, v.type === 'spell' ? 1 : 0, (v.type === 'gear' || v.type === 'curse') ? 1 : 0,
    cost <= side.energy ? 1 : 0, inst.upgraded ? 1 : 0, (v.rarity || 0) / 3, unitAtk / 10, unitHp / 10,
    Math.min(4, (v.keywords || []).length) / 4, Math.min(5, (v.effects || []).length) / 5,
  ].map(clip);
}

export function encodeState(state, sideName) {
  const me = state.sides[sideName];
  const opp = state.sides[sideName === 'player' ? 'enemy' : 'player'];
  const f = [];
  // global 16
  const g = [
    state.round / 12, me.hp / 40, opp.hp / 40, (me.hp - opp.hp) / 40, me.shield / 12, opp.shield / 12, me.energy / 10, opp.energy / 10,
    me.hand.length / 10, opp.hand.length / 10, me.deck.length / 30, opp.deck.length / 30, me.fatigue / 10, opp.fatigue / 10,
    (me.status.vuln || 0) > 0 ? 1 : 0, (opp.status.vuln || 0) > 0 ? 1 : 0,
  ];
  for (const x of g) f.push(clip(x));
  // board aggregate (own 26 + enemy 26)
  for (const x of boardStats(me)) f.push(x);
  for (const x of boardStats(opp)) f.push(x);
  // own slots then enemy slots
  for (let i = 0; i < 5; i++) { const u = me.board[i]; f.push(...(u && u.hp > 0 ? unitFeatures(u) : EMPTY_SLOT)); }
  for (let i = 0; i < 5; i++) { const u = opp.board[i]; f.push(...(u && u.hp > 0 ? unitFeatures(u) : EMPTY_SLOT)); }
  // hand slots (own hand only)
  for (let h = 0; h < HAND_SLOTS; h++) f.push(...handSlotFeatures(state, sideName, me, h));
  return f;
}

// heuristic prospect of what the board can do next combat, used in explanation/UI only (not by net)
export function boardThreat(side) {
  let total = 0;
  for (const u of side.board) if (u && u.hp > 0) {
    let a = u.atk;
    if (u.status.weak > 0) a = Math.floor(a * 0.75);
    total += a * (hasKw(u, 'double') ? 2 : 1);
  }
  return total;
}
