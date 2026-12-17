// KAMIDAI AI: heuristic evaluation + search + self-play-trained policy/value network.
import {
  enumerateActions, applyAction, cloneState, runCombat, getPlayCost, hasKw, kwVal, getVariant, getCard, CARD_MAP,
} from './engine.js';
import { encodeState, actionIndex, END_ACTION, POLICY_SIZE, STATE_FEATURE_SIZE, HAND_SLOTS } from './features.js';
import KAMINET from './kaminet.js';

// ---------------- neural network ----------------
export class KamiNet {
  constructor(data) {
    this.ok = false;
    if (!data || !data.arch_flat) return;
    const a = data.arch_flat;
    const input = a.input | 0, h1 = a.h1 | 0, h2 = a.h2 | 0, policy = a.policy | 0;
    // Reject models that do not match the current feature/action space (e.g. KamiNet v1-v3: 89 actions).
    // Callers then fall back to heuristics instead of indexing out of bounds.
    if (input !== STATE_FEATURE_SIZE || policy !== POLICY_SIZE || h1 <= 0 || h2 <= 0) return;
    const need = {
      fc1_w: h1 * input, fc1_b: h1, fc2_w: h2 * h1, fc2_b: h2,
      policy_w: policy * h2, policy_b: policy, value_w: h2,
    };
    for (const k of Object.keys(need)) {
      if (!Array.isArray(data[k]) || data[k].length !== need[k]) return;
    }
    if (!Number.isFinite(data.value_b)) return;
    this.arch = { input, h1, h2, policy };
    this.fc1w = Float32Array.from(data.fc1_w); this.fc1b = Float32Array.from(data.fc1_b);
    this.fc2w = Float32Array.from(data.fc2_w); this.fc2b = Float32Array.from(data.fc2_b);
    this.pw = Float32Array.from(data.policy_w); this.pb = Float32Array.from(data.policy_b);
    this.vw = Float32Array.from(data.value_w); this.vb = data.value_b;
    this.metrics = data.metrics || {};
    this.training = data.training || {};
    this.ok = true;
  }
  forward(features) {
    const { input, h1, h2 } = this.arch;
    const x = features;
    const z1 = new Float32Array(h1);
    for (let i = 0; i < h1; i++) {
      let s = this.fc1b[i]; const off = i * input;
      for (let j = 0; j < input; j++) s += this.fc1w[off + j] * x[j];
      z1[i] = s > 0 ? s : 0;
    }
    const z2 = new Float32Array(h2);
    for (let i = 0; i < h2; i++) {
      let s = this.fc2b[i]; const off = i * h1;
      for (let j = 0; j < h1; j++) s += this.fc2w[off + j] * z1[j];
      z2[i] = s > 0 ? s : 0;
    }
    let v = this.vb, voff = 0;
    for (let j = 0; j < h2; j++) v += this.vw[j] * z2[j];
    const value = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, v))));
    const logits = new Float32Array(this.arch.policy);
    for (let i = 0; i < this.arch.policy; i++) {
      let s = this.pb[i]; const off = i * h2;
      for (let j = 0; j < h2; j++) s += this.pw[off + j] * z2[j];
      logits[i] = s;
    }
    return { value, logits };
  }
  valueProb(state, sideName) {
    const f = encodeState(state, sideName);
    return this.forward(f).value;
  }
  policy(state, sideName) {
    const f = encodeState(state, sideName);
    return this.forward(f).logits;
  }
}

let _net = null, _netTried = false;
export function getNet() {
  if (!_netTried) {
    _netTried = true;
    try { _net = new KamiNet(KAMINET); } catch (e) { console.warn('kaminet init failed', e); _net = null; }
  }
  return _net && _net.ok ? _net : null;
}
export function setNet(net) { _net = net; _netTried = true; }
export function reloadNet(data) { _net = new KamiNet(data); _netTried = true; return _net; }

// ---------------- heuristic evaluation (public info only) ----------------
function unitValue(u) {
  if (!u) return 0;
  let v = u.atk * 1.05 + u.hp * 0.82 + u.shield * 0.72 + (u.cost || 0) * 0.25;
  if (hasKw(u, 'double')) v += u.atk * 0.75;
  if (hasKw(u, 'first')) v += u.atk * 0.25;
  if (hasKw(u, 'deadly')) v += 2.5 + u.atk * 0.25;
  if (hasKw(u, 'ward')) v += 2.2;
  if (hasKw(u, 'guard')) v += 1.2;
  if (hasKw(u, 'lifesteal')) v += 1.6;
  if (hasKw(u, 'pierce')) v += 1.2;
  if (hasKw(u, 'stealth')) v += 1.3;
  v += kwVal(u, 'thorns') * 0.7 + kwVal(u, 'spellpower') * 1.7 + kwVal(u, 'thunder') * 1.2 + kwVal(u, 'regen') * 0.8 + kwVal(u, 'frenzy') * 1.3;
  v -= (u.status.burn || 0) * 0.55 + (u.status.poison || 0) * 0.7 + (u.status.vuln || 0) * 0.45 + (u.status.weak || 0) * 0.35;
  if (u.status.frost > 0) v -= Math.max(1.5, u.atk * 0.7);
  return v;
}

export function heuristicRaw(state, sideName) {
  if (state.winner) return state.winner === sideName ? 1000 : state.winner === 'draw' ? 0 : -1000;
  const me = state.sides[sideName];
  const opp = state.sides[sideName === 'player' ? 'enemy' : 'player'];
  let s = (me.hp - opp.hp) * 0.58 + (me.shield - opp.shield) * 0.4;
  for (const u of me.board) if (u && u.hp > 0) s += unitValue(u);
  for (const u of opp.board) if (u && u.hp > 0) s -= unitValue(u) * 1.04;
  // hand value: own card identities, opponent only count
  for (let h = 0; h < me.hand.length; h++) {
    const inst = me.hand[h]; const c = getCard(inst.cardId); if (!c) continue;
    const v = getVariant(c, inst.upgraded);
    s += 0.9 + (v.cost || 0) * 0.38 + (v.rarity || 0) * 0.25;
  }
  s += opp.hand.length * 0.65;
  s -= (me.deck.length === 0 ? 2.5 + me.fatigue : 0) * 0.6;
  s += (opp.deck.length === 0 ? 2.5 + opp.fatigue : 0) * 0.6;
  s += ((me.status.vuln || 0) > 0 ? -1.5 : 0) - ((opp.status.vuln || 0) > 0 ? -1.5 : 0) * 1;
  // unused energy when still in planning = wasted; small preference for spending it
  if (!state.winner) s -= Math.max(0, me.energy) * 0.08;
  return s;
}

const sigmoid = (x) => 1 / (1 + Math.exp(-Math.max(-24, Math.min(24, x))));

export function terminalScore(state, side) {
  if (!state.winner) return null;
  if (state.winner === side) return 2;
  if (state.winner === 'draw') return 0.5;
  return -1;
}

export function leafScore(state, side, net, alpha, heurScale = 10) {
  const term = terminalScore(state, side);
  if (term !== null) return term;
  const sim = cloneState(state);
  try { if (!sim.winner) runCombat(sim, null); } catch (e) { /* degenerate state: fall through */ }
  const t2 = terminalScore(sim, side);
  if (t2 !== null) return t2;
  const h01 = sigmoid(heuristicRaw(sim, side) / heurScale);
  if (!net || !net.ok) return h01;
  const p = net.valueProb(sim, side);
  return alpha * p + (1 - alpha) * h01;
}

// ---------------- random weak bot ----------------
function planRandom(state, side, rng, level, tactics = false) {
  const sim = cloneState(state);
  const plan = [];
  for (let guard = 0; guard < 16; guard++) {
    const acts = enumerateActions(sim, side, { tactics }).filter((a) => a.kind !== 'end');
    if (!acts.length) break;
    const stopProb = level <= 0 ? 0.5 : level === 1 ? 0.32 : 0.12;
    if (rng() < stopProb) break;
    // level 1: random legal; sometimes "almost random" (prefer cards with targets later)
    const a = acts[Math.floor(rng() * acts.length)];
    const res = applyAction(sim, side, a, null);
    if (!res.ok) break;
    plan.push(a);
  }
  return plan;
}

// ---------------- search bot ----------------
function policyTopActions(state, side, actions, net, topK) {
  if (!net || !net.ok || actions.length <= topK) return actions;
  const f = encodeState(state, side);
  const { logits } = net.forward(f);
  if (!logits) return actions;
  const scored = [];
  const extras = [];
  for (const a of actions) {
    const idx = actionIndex(a, side);
    if (idx < 0 || idx === END_ACTION || idx >= logits.length) extras.push({ a, score: 0 });
    else scored.push({ a, score: logits[idx] });
  }
  scored.sort((x, y) => y.score - x.score);
  return [...scored.slice(0, topK), ...extras].map((x) => x.a);
}

function actionSignature(a) {
  if (!a) return '?';
  if (a.kind === 'order') {
    const o = a.order || {};
    return `o${a.slot}:${o.kind}${o.kind === 'focus' ? ':' + o.target?.side + o.target?.slot : ''}`;
  }
  if (a.kind === 'move') return `m${a.fromSlot}>${a.toSlot}`;
  return `${a.handIndex}:${a.target ? a.target.side + a.target.slot : '-'}`;
}

export function planSearch(state, side, opts = {}) {
  const net = opts.net !== undefined ? opts.net : getNet();
  const level = opts.level ?? 4;
  const tactics = !!opts.tactics;
  const cfg = {
    beam: opts.beam ?? (level >= 5 ? 8 : level === 4 ? 7 : level === 3 ? 5 : 3),
    depth: opts.depth ?? (level >= 5 ? 3 : level === 3 || level === 4 ? 2 : 1),
    topK: opts.topK ?? (level >= 5 ? 12 : level === 4 ? 11 : level === 3 ? 10 : 8),
    alpha: opts.alpha ?? (net && net.ok ? (level >= 5 ? 0.35 : level === 4 ? 0.35 : level === 3 ? 0.3 : 0) : 0),
    heurScale: opts.heurScale ?? 10,
  };
  const rootActs = enumerateActions(state, side, { tactics });
  if (rootActs.length <= 1) return [];
  const rootScore = leafScore(state, side, net, cfg.alpha, cfg.heurScale);
  let best = { actions: [], score: rootScore };
  let beam = [{ state, actions: [] }];
  for (let d = 0; d < cfg.depth; d++) {
    const candidates = [];
    for (const node of beam) {
      const actions = enumerateActions(node.state, side, { tactics }).filter((a) => a.kind !== 'end');
      if (!actions.length) continue;
      const pruned = policyTopActions(node.state, side, actions, net, cfg.topK);
      for (const a of pruned) {
        const child = cloneState(node.state);
        const res = applyAction(child, side, a, null);
        if (!res.ok) continue;
        const score = leafScore(child, side, net, cfg.alpha, cfg.heurScale);
        const cand = { state: child, actions: [...node.actions, a], score };
        candidates.push(cand);
        if (score > best.score) best = { actions: cand.actions, score };
      }
    }
    if (!candidates.length) break;
    candidates.sort((x, y) => y.score - x.score);
    beam = [];
    const seen = new Set();
    for (const c of candidates) {
      if (beam.length >= cfg.beam) break;
      // action signature dedupe
      const sig = c.actions.map(actionSignature).join('|');
      if (seen.has(sig)) continue;
      seen.add(sig); beam.push(c);
    }
  }
  // If best plan has lower score than root end-now, just end. Keep plans whose value beats ending now.
  if (best.score <= rootScore + 1e-6) return [];
  return best.actions;
}

// ---------------- public API ----------------
// Returns a full plan (array of actions) for the current turn.
export function planAITurn(state, side, level = 3, opts = {}) {
  if (state.winner) return [];
  const rng = opts.rng || Math.random;
  const lv = Math.max(1, Math.min(5, level));
  // Tactical orders (hold / charge / focus / move) are opt-in so default callers (e.g. route.js) keep the old action kinds.
  const tactics = !!opts.tactics;
  if (lv === 1) {
    // 浪人: mostly random, occasional sensible card
    if (rng() < 0.25) return [];
    return planRandom(state, side, rng, 1, tactics);
  }
  if (lv === 2 && rng() < 0.1) return planRandom(state, side, rng, 2, tactics);
  return planSearch(state, side, { ...opts, level: lv, tactics });
}

// For training/eval: choose a single action using fast greedy policy (search level 2) — used as behaviour policy.
export function chooseStepHeuristic(state, side, rng = Math.random, opts = {}) {
  const acts = enumerateActions(state, side);
  if (acts.length <= 1) return { kind: 'end' };
  const level = opts.level ?? 2;
  const plan = planSearch(state, side, { ...opts, level, net: null });
  if (plan.length) return plan[0];
  return { kind: 'end' };
}

// Level labels for UI
export const AI_LEVEL_INFO = [
  { level: 1, name: '浪人', desc: '随性出牌与下令，经常漏掉解场和斩杀。' },
  { level: 2, name: '武士', desc: '会计算单步收益并下达基础战术指令，偶有失误。' },
  { level: 3, name: '军师', desc: '两步搜索 + 战术指令 + KamiNet 估值，懂得基本配合与交换。' },
  { level: 4, name: '影舞', desc: '神经网络估值 + 战术指令搜索 + 更宽的候选与束搜索。' },
  { level: 5, name: '神域', desc: '完整 KamiNet 估值 + 战术指令 + 三步宽束搜索，神域段位专用。' },
];

// Net info for AI Lab
export function getNetInfo() {
  const net = getNet();
  if (!net) return null;
  const a = net.arch;
  const params = a.h1 * a.input + a.h1 + a.h2 * a.h1 + a.h2 + a.policy * a.h2 + a.policy + a.h2 + 1;
  return { ...net.training, ...net.metrics, arch: a, params };
}
