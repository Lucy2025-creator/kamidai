// KamiNet win-rate analysis for KAMIDAI.
// A single value-head forward pass over the shared feature encoder — no search, no state mutation.
//
// How it works: encodeState(state, side) builds the same 404 public-information features the search
// bot uses (own hand + both public boards; opponent hand identities and deck order are never read).
// The KamiNet value head (src/game/kaminet.js, retrained on the 3-row board + tactical orders) was trained with BCE on game outcomes
// (1 = win, 0.5 = draw, 0 = loss from the deciding side's perspective), so its sigmoid output is
// read as P(side wins). `estimateWinRate` returns that as a 0–100 percentage for the requested side.
//
// Limitations: it is an approximate, noisy estimate from a self-play value head (not a solved
// win probability and not a search). It does not consider hidden information beyond what features.js
// encodes, and only evaluates the current position — it does not simulate future actions.
// Terminal positions are decided directly (0 / 50 / 100) without calling the model.
import { encodeState, STATE_FEATURE_SIZE } from './features.js';
import { getNet, getNetInfo } from './ai.js';

function currentModelLabel() {
  try {
    const info = getNetInfo();
    return info?.label ? `${info.label} · value head` : 'KamiNet · value head';
  } catch (e) { return 'KamiNet · value head'; }
}
export const WIN_RATE_MODEL = currentModelLabel();
export const WIN_RATE_SIDES = ['player', 'enemy'];

// Mid-game estimates saturate at 1% / 99% so the UI never claims a decided game before it is over.
const NON_TERMINAL_MIN = 1;
const NON_TERMINAL_MAX = 99;

const isObj = (v) => !!v && typeof v === 'object';
const num = (v, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Structural validation for the parts of a battle state the encoder reads.
 * Returns null when the state is usable, otherwise a short machine-readable reason.
 */
export function validateWinRateState(state) {
  if (!isObj(state)) return 'invalid-state';
  if (!isObj(state.sides)) return 'missing-sides';
  if (!Number.isFinite(state.round)) return 'invalid-round';
  for (const s of WIN_RATE_SIDES) {
    const side = state.sides[s];
    if (!isObj(side)) return `missing-${s}`;
    if (!Array.isArray(side.hand) || !Array.isArray(side.board) || !Array.isArray(side.deck)) return `malformed-${s}`;
    if (!Number.isFinite(side.hp) || !Number.isFinite(side.energy)) return `malformed-${s}`;
  }
  const w = state.winner;
  if (w != null && w !== false && w !== 'player' && w !== 'enemy' && w !== 'draw') return 'invalid-winner';
  return null;
}

// ---- projection: copy only what features.encodeState reads, filling safe defaults for unit fields ----
const EMPTY = Object.freeze({});

function projectUnit(u) {
  if (!isObj(u) || !(u.hp > 0)) return null;
  const st = isObj(u.status) ? u.status : EMPTY;
  return {
    atk: num(u.atk), hp: num(u.hp), maxHp: num(u.maxHp, num(u.hp)), shield: num(u.shield), cost: num(u.cost),
    tribe: typeof u.tribe === 'string' ? u.tribe : 'none',
    kw: isObj(u.kw) ? u.kw : EMPTY,
    status: { frost: num(st.frost), burn: num(st.burn), poison: num(st.poison), vuln: num(st.vuln), weak: num(st.weak) },
  };
}

function projectSide(side) {
  const status = isObj(side.status) ? side.status : EMPTY;
  return {
    hp: num(side.hp), shield: num(side.shield), energy: num(side.energy), fatigue: num(side.fatigue),
    deck: { length: side.deck.length },
    hand: side.hand.map((inst) => (isObj(inst) ? { cardId: inst.cardId, upgraded: !!inst.upgraded } : null)),
    status: { vuln: num(status.vuln) },
    mods: Array.isArray(side.mods) ? side.mods : [],
    spellDiscUsed: !!side.spellDiscUsed,
    unitDiscUsed: !!side.unitDiscUsed,
    board: [0, 1, 2, 3, 4].map((i) => projectUnit(side.board[i])),
  };
}

function projectState(state) {
  return { round: num(state.round), sides: { player: projectSide(state.sides.player), enemy: projectSide(state.sides.enemy) } };
}

// ---- value-head-only forward pass (same math as KamiNet.forward's value branch, without the policy head) ----
let scratchNet = null;
let z1 = null;
let z2 = null;

function valueForward(net, features) {
  const a = net.arch;
  if (!a || !net.fc1w || !net.fc2w || !net.vw) return null;
  const input = a.input | 0, h1 = a.h1 | 0, h2 = a.h2 | 0;
  if (features.length !== input) return null;
  if (scratchNet !== net || !z1 || z1.length !== h1 || !z2 || z2.length !== h2) {
    z1 = new Float32Array(h1);
    z2 = new Float32Array(h2);
    scratchNet = net;
  }
  const x = features;
  for (let i = 0; i < h1; i++) {
    let s = net.fc1b[i]; const off = i * input;
    for (let j = 0; j < input; j++) s += net.fc1w[off + j] * x[j];
    z1[i] = s > 0 ? s : 0;
  }
  for (let i = 0; i < h2; i++) {
    let s = net.fc2b[i]; const off = i * h1;
    for (let j = 0; j < h1; j++) s += net.fc2w[off + j] * z1[j];
    z2[i] = s > 0 ? s : 0;
  }
  let v = net.vb;
  for (let j = 0; j < h2; j++) v += net.vw[j] * z2[j];
  return 1 / (1 + Math.exp(-clamp(v, -20, 20)));
}

/**
 * Detailed, side-aware win-rate estimate.
 * @param {object} state battle state (engine shape)
 * @param {'player'|'enemy'} side side whose win probability is returned
 * @returns {{ ok: boolean, winRate: number|null, value: number|null, rawValue: number|null,
 *   perspective: string, terminal: boolean, winner: string|null, reason: string|null }}
 *   winRate is 0–100 rounded to one decimal, or null when the state/net cannot be evaluated.
 */
export function estimateWinRateDetail(state, side = 'player') {
  const perspective = side === 'enemy' ? 'enemy' : side === 'player' ? 'player' : null;
  const fail = (reason) => ({ ok: false, winRate: null, value: null, rawValue: null, perspective: side, terminal: false, winner: null, reason });
  if (!perspective) return fail('invalid-side');
  const invalid = validateWinRateState(state);
  if (invalid) return fail(invalid);
  const winner = state.winner;
  if (winner === 'player' || winner === 'enemy' || winner === 'draw') {
    const wr = winner === 'draw' ? 50 : winner === perspective ? 100 : 0;
    return { ok: true, winRate: wr, value: wr / 100, rawValue: wr / 100, perspective, terminal: true, winner, reason: 'terminal' };
  }
  const net = getNet();
  if (!net || !net.ok) return fail('net-unavailable');
  if (!net.arch || net.arch.input !== STATE_FEATURE_SIZE) return fail('model-incompatible');
  // The value head is not strictly zero-sum (mirrored positions can both read >50%):
  // Evaluate both perspectives in the same position and normalise them into one proper 0..100 split.
  // This keeps a mirrored opening near 50% and preserves large gaps for clearly winning/losing boards.
  let vPlayer = null, vEnemy = null;
  try {
    vPlayer = valueForward(net, encodeState(projectState(state), 'player'));
    vEnemy = valueForward(net, encodeState(projectState(state), 'enemy'));
  } catch (e) { vPlayer = null; vEnemy = null; }
  if (vPlayer == null || vEnemy == null || !Number.isFinite(vPlayer) || !Number.isFinite(vEnemy)) return fail('encode-failed');
  const sum = vPlayer + vEnemy;
  const playerShare = sum > 0 ? vPlayer / sum : 0.5;
  const rawSide = perspective === 'player' ? vPlayer : vEnemy;
  const sideShare = perspective === 'player' ? playerShare : 1 - playerShare;
  const value = clamp(sideShare, NON_TERMINAL_MIN / 100, NON_TERMINAL_MAX / 100);
  const winRate = Math.round(value * 1000) / 10;
  return { ok: true, winRate, value, rawValue: rawSide, playerShare, perspective, terminal: false, winner: null, reason: null };
}

/**
 * Side-aware win-rate estimate, 0–100 (player's or enemy's perspective), or null when unavailable.
 * Fast: one value-head forward pass, no search. Never throws on malformed input.
 */
export function estimateWinRate(state, side = 'player') {
  try {
    return estimateWinRateDetail(state, side).winRate;
  } catch (e) {
    return null;
  }
}
