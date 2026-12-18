// KAMIDAI v6 · 专家级对局 AI
// · evalState2：在 v5 评估函数基础上加入手牌质量 / 地标 / 奥秘 / 任务 / 宇宙牌 / 牌库质量 / 回合主动权
// · quickPolicyAction：极速贪心策略，用于随机性确定性（determinization）蒙特卡洛推演
// · expertChooseAction：对候选动作做多随机种子推演求期望胜率，选最优动作（处理随机效果 / 发现 / 随机目标）
// · estimateWinrate：实时胜率（蒙特卡洛推演 + 评估函数混合）
// · EXPERT_MODEL：自对弈训练得到的逻辑回归权重（scripts/v6-expert-train.mjs 生成）
import { V5_CARDS } from './cards.js';
import { enumerateActions, applyAction, cloneState, other, describeAction, cardCost } from './engine.js';
import { evalState, cardRating, AI_WEIGHTS } from './ai.js';
import { EXPERT_MODEL } from './expert-weights.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => 1 / (1 + Math.exp(-clamp(x, -30, 30)));
const W2 = () => EXPERT_MODEL || { bias: 0, w: [0.34, 0.42, 0.18, 0.5, 0.22, 0.2, 0.06, 0.3, 0.12, 0.1, 0.08, 0.12, 0.1, 0.2, 0.08, 0.15], hand: 0.62, loc: 0.38, quest: 0.34, secret: 0.32, heroCard: 0.44, deck: 0.09 };

function handQuality(p) {
  let s = 0;
  const hand = p.hand || [];
  for (const c of hand) {
    if (!c || c.cardId === 'coin') { s += 0.9; continue; }
    const cost = Math.max(0, Number(c.cost) || 0);
    const r = Number(cardRating(c.cardId, !!c.upgraded));
    s += Math.max(1.2, Math.min(8.5, (Number.isFinite(r) ? r : 2.2) * 0.55 + cost * 0.14));
  }
  return s;
}

/** 对 side 视角的完整状态特征向量（12 维，用于训练逻辑回归与专家评估） */
export function stateFeatures(state, side) {
  const me = state.players[side], foe = state.players[other(side)];
  const w = AI_WEIGHTS;
  let mb = 0, fb = 0, matk = 0, fatk = 0;
  for (const u of me.board) { mb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0); matk += u.atk || 0; }
  for (const u of foe.board) { fb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0); fatk += u.atk || 0; }
  const mh = Math.max(0, me.hp) + (me.armor || 0), fh = Math.max(0, foe.hp) + (foe.armor || 0);
  const hq = handQuality(me) - (foe.hand || []).length * 3.2;
  const wv = (me.weapon ? me.weapon.atk * me.weapon.dur : 0) - (foe.weapon ? foe.weapon.atk * foe.weapon.dur : 0);
  const extras = 0
    + (me.location ? 1.4 + (me.location.dur || 0) * 0.8 : 0) - (foe.location ? 1.4 + (foe.location.dur || 0) * 0.8 : 0)
    + ((me.secrets || []).length - (foe.secrets || []).length) * 1.0
    + (me.quest ? 1.2 + Math.min(3, me.quest.progress || 0) * 0.3 : 0) - (foe.quest ? 1.2: 0)
    + (me.heroCard ? 1.6 : 0) - (foe.heroCard ? 1.6 : 0);
  const deckScore = Math.min(1, (me.deck?.length || 0) / 20) - Math.min(1, (foe.deck?.length || 0) / 20);
  const lowHp = (me.hp <= 12 ? -(12 - me.hp) * 0.12 : 0) - (foe.hp <= 12 ? -(12 - foe.hp) * 0.12 : 0);
  const activeEdge = state.active === side ? 0.35 : -0.35;
  const manaEdge = (me.mana || 0) * 0.11;
  // v6.1 新增 4 维：牌库质量差 / 手牌相对牌库质量 / 场面关键词质量差 / 可打出手牌数差（让 AI 真正“理解卡组”）
  const avgDeckRating = (p) => {
    const d = p.deck || []; if (!d.length) return 3.2;
    let s = 0; for (let i = 0; i < d.length; i++) { const c = d[i]; s += Number(cardRating(c.cardId, !!c.upgraded)) || 3.2; }
    return s / d.length;
  };
  const avgHandRating = (p) => {
    const h = p.hand || []; if (!h.length) return 0;
    let s = 0, n = 0; for (let i = 0; i < h.length; i++) { const c = h[i]; if (!c || c.cardId === 'coin') continue; s += Number(cardRating(c.cardId, !!c.upgraded)) || 3.2; n++; }
    return n ? s / n : 0;
  };
  const kwQuality = (p) => {
    let q = 0;
    for (const u of p.board || []) {
      const k = u.kw || {};
      q += (k.taunt ? 0.7 : 0) + (k.divineShield ? 1.1 : 0) + (k.lifesteal ? 0.9 : 0) + (k.poisonous ? 1.3 : 0) + (k.windfury ? 1.2 : 0) + (k.reborn ? 1.0 : 0) + (k.stealth ? 0.5 : 0);
      const st = u.status || {};
      q += Math.min(3, (st.poison || 0)) * 0.35 + Math.min(3, (st.ritual || 0)) * 0.3 + Math.min(3, (st.regen || 0)) * 0.2 + Math.min(3, (st.plating || 0)) * 0.2;
    }
    return q;
  };
  const mdq = avgDeckRating(me), fdq = avgDeckRating(foe);
  const handDelta = (me.hand && me.hand.length ? avgHandRating(me) - mdq : 0) - (foe.hand && foe.hand.length ? avgHandRating(foe) - fdq : 0);
  const kwEdge = kwQuality(me) - kwQuality(foe);
  const playableDiff = (p) => { let n = 0; const mana = p.mana || 0; for (const c of p.hand || []) { if (!c) continue; const cost = c.cost != null ? c.cost : (V5_CARDS[c.cardId]?.cost || 0); if (cost <= mana) n++; } return n; };
  return [
    clamp((mb - fb) / 12, -3, 3),
    clamp((mh - fh) / 15, -3, 3),
    clamp(((me.hand?.length || 0) - (foe.hand?.length || 0)) / 5, -2, 2),
    clamp(hq / 15, -3, 3),
    clamp(manaEdge, -1.5, 1.5),
    clamp(wv / 8, -2, 2),
    clamp(deckScore, -1, 1),
    clamp(extras / 6, -2, 2),
    clamp((matk - fatk) / 12, -2, 2),
    clamp(lowHp, -2, 2),
    clamp(activeEdge, -1, 1),
    clamp((me.overload || 0) * -0.25, -1, 1),
    clamp((mdq - fdq) / 4, -2, 2),
    clamp(handDelta / 4, -1.5, 1.5),
    clamp(kwEdge / 8, -2, 2),
    clamp((playableDiff(me) - playableDiff(foe)) / 3, -1.5, 1.5),
  ];
}

/** 增强评估函数（数值尺度与 evalState 一致，用于比较与旧版 AI 对照） */
export function evalState2(state, side, opts = {}) {
  if (state.winner === side) return 100000;
  if (state.winner === 'draw') return 0;
  if (state.winner) return -100000;
  const m = W2();
  const f = stateFeatures(state, side);
  const wArr = m.w || [];
  let learned = Number(m.bias) || 0;
  for (let i = 0; i < f.length; i++) learned += (Number(wArr[i]) || 0) * f[i];
  // learned 是对数几率（logit），转换成和 evalState 同量纲的分数
  const learnedScore = learned * 9;
  const base = Number(m.baseMix) || 0.45;
  return evalState(state, side) * base + learnedScore * (1 - base) + (Number(m.scale) || 1) * 0.0;
}

/** 极速策略：不克隆状态，仅按启发式为每个合法动作打分（rollout 推演引擎） */
export function quickPolicyAction(state, side, rng) {
  if (state.winner || side !== state.active) return { type: 'end' };
  const p = state.players[side];
  const acts = enumerateActions(state, side, { positions: false });
  let best = null, bestS = 0.15;
  for (let ai = 0; ai < acts.length; ai++) {
    const a = acts[ai];
    if (a.type === 'end') continue;
    let s = 0;
    if (a.type === 'play') {
      const c = p.hand[a.handIndex]; if (!c) continue;
      const cr = cardRating(c.cardId, !!c.upgraded);
      if (c.type === 'minion') s = 1.35 + Math.min(6, cr * 0.34) + (c.atk || 0) * 0.32 + (c.hp || 0) * 0.22;
      else if (c.type === 'weapon') s = 1.2 + (c.atk || 0) * 0.55 + (c.dur || 0) * 0.3;
      else if (c.type === 'location') s = 1.6 + Math.min(4, cr * 0.25);
      else s = 1.15 + Math.min(6, cr * 0.36);
      if (c.target && a.target) {
        const t = a.target;
        if (t.type === 'hero' && t.side !== side) s += 0.35;
        else if (t.type === 'minion') s += 0.15;
      }
    } else if (a.type === 'attack') {
      const atkU = a.attacker.type === 'hero' ? null : p.board.find((u) => u.uid === a.attacker.uid);
      const atk = a.attacker.type === 'hero' ? (p.heroAtk || p.weapon?.atk || 0) : (atkU?.atk || 0);
      const t = a.target;
      if (t.type === 'hero') {
        s = 1.35 + atk * 0.45 + (t.side !== side && state.players[t.side].hp <= atk ? 30 : 0);
      } else {
        const fu = state.players[t.side].board.find((u) => u.uid === t.uid);
        if (!fu) continue;
        const lethal = atk >= fu.hp;
        const dies = (fu.atk || 0) >= (atkU ? (atkU.hp || 0) : 999);
        s = 1.0 + atk * 0.28 + (lethal ? 1.65 : 0) - (dies && !(atkU?.kw?.divineShield) ? 1.25 : 0) + (fu.kw?.taunt ? 0.55 : 0) + (fu.atk || 0) * 0.22;
      }
    } else if (a.type === 'heroPower') {
      s = 1.55 + cardRating(p.heroPower?.cardId || '') * 0.0;
    } else if (a.type === 'location') {
      s = 1.7;
    } else if (a.type === 'trade') {
      s = 0.5;
    }
    // 轻微噪声打破平局（由调用方传入确定性 rng）
    if (rng) s += (rng() - 0.5) * 0.07;
    if (s > bestS) { bestS = s; best = a; }
  }
  return best || { type: 'end' };
}

function rngOf(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** 从给定状态打一整局极速推演；返回 side 的结果（1 胜 / 0.5 平 / 0 负）与终局评估 */
export function rolloutState(state, side, seed, opts = {}) {
  const st = cloneState(state);
  st.rng = ((seed >>> 0) || 1) >>> 0;
  const rng = rngOf((seed ^ 0x9E3779B9) >>> 0);
  const maxTurns = opts.maxTurns || 36;
  const maxSteps = opts.maxSteps || 460;
  let steps = 0;
  while (!st.winner && st.turn <= maxTurns && steps < maxSteps) {
    const now = st.active;
    const turn0 = st.turn;
    let inner = 0, acted = false;
    while (!st.winner && st.active === now && st.turn === turn0 && inner++ < 16 && steps < maxSteps) {
      const a = quickPolicyAction(st, now, rng);
      if (!a || a.type === 'end') { applyAction(st, now, { type: 'end' }, null); break; }
      applyAction(st, now, a, null);
      steps += 1; acted = true;
    }
    if (!st.winner && st.active === now && st.turn === turn0) applyAction(st, now, { type: 'end' }, null);
    if (!acted && inner > 16) break;
  }
  if (st.winner === side) return { win: 1, score: 100000 };
  if (st.winner === 'draw') return { win: 0.5, score: 0 };
  if (st.winner) return { win: 0, score: -100000 };
  const sc = evalState2(st, side);
  return { win: sigmoid(sc / 9), score: sc };
}

/** 按时间预算对当前局面做蒙特卡洛推演，估计 side 的实时胜率 */
export function estimateWinrate(state, side = state.active, opts = {}) {
  if (state.winner === side) return { winrate: 1, samples: 0, static: 1 };
  if (state.winner === 'draw') return { winrate: 0.5, samples: 0, static: 0.5 };
  if (state.winner) return { winrate: 0, samples: 0, static: 0 };
  const budget = opts.budgetMs ?? 180;
  const maxSamples = opts.samples ?? 10;
  const t0 = Date.now();
  const baseSeed = ((state.seed || 1) + state.turn * 7919 + (state.players[side]?.hand?.length || 0) * 31 + (opts.salt || 0) * 9973) >>> 0;
  let sum = 0, n = 0;
  while (n < maxSamples) {
    const r = rolloutState(state, side, (baseSeed + n * 104729) >>> 0, opts);
    sum += r.win; n += 1;
    if (Date.now() - t0 >= budget) break;
  }
  const st = evalState2(state, side);
  const staticW = sigmoid(st / 9);
  const winrate = n >= 1 ? (n >= 3 ? 0.72 * (sum / n) + 0.28 * staticW : (sum / n)) : staticW;
  return { winrate: +clamp(winrate, 0.01, 0.99).toFixed(3), samples: n, static: +(+staticW.toFixed(3)) };
}

/** 专家决策：候选动作静态筛选 → 多随机种子推演（期望最大化）→ 返回最优动作 */
export function expertChooseAction(state, side = state.active, opts = {}) {
  if (state.winner || side !== state.active) return { type: 'end' };
  const rollouts = opts.rollouts ?? 2;
  const maxCand = opts.candidates ?? 6;
  const budgetMs = opts.budgetMs ?? 500;
  const t0 = Date.now();
  const acts = enumerateActions(state, side, { positions: false });
  if (acts.length <= 1) return { type: 'end' };
  const base = evalState2(state, side);
  const scored = [];
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i];
    if (a.type === 'end') { scored.push({ a, win: 0, stat: base, end: true }); continue; }
    const sim = cloneState(state);
    applyAction(sim, side, a, null);
    if (sim.winner === side) return a;
    if (sim.winner && sim.winner !== 'draw') { scored.push({ a, win: 0, stat: -100000 }); continue; }
    const stv = evalState2(sim, side);
    scored.push({ a, win: null, stat: stv, sim });
  }
  scored.sort((x, y) => y.stat - x.stat);
  const cands = scored.filter((x) => !x.end).slice(0, maxCand);
  // 若连最优动作都不如直接结束回合，且不是必须动作，则考虑结束
  let best = { type: 'end' }, bestVal = sigmoid(base / 9) * 100 + 0.001;
  const baseSeed = ((state.seed || 1) * 13 + state.turn * 7919 + (opts.salt || 0) * 104729 + (state.uid || 0) * 31) >>> 0;
  for (let ci = 0; ci < cands.length; ci++) {
    const node = cands[ci];
    let total = 0, used = 0;
    for (let r = 0; r < rollouts; r++) {
      const res = rolloutState(node.sim, side, (baseSeed + ci * 6151 + r * 104729) >>> 0, opts);
      total += res.win; used += 1;
      if (Date.now() - t0 >= budgetMs) break;
    }
    const rw = used ? total / used : sigmoid(node.stat / 9);
    // 静态分与推演胜率结合：推演为主的期望值
    const val = rw * 100 + clamp(node.stat / 12, -8, 8) * 0.35;
    if (val > bestVal) { bestVal = val; best = node.a; }
    if (Date.now() - t0 >= budgetMs) break;
  }
  return best;
}

/** 生成推荐打法（带中文描述与目标） */
export function recommendMove(state, side = state.active, opts = {}) {
  const action = expertChooseAction(state, side, opts);
  let text = '';
  try { text = describeAction(state, side, action); } catch (e) { text = '结束回合'; }
  return { action, text };
}

/** 逐步 AI 代打：在给定状态上执行一个最优动作（并记录事件）；结束时返回 end */
export function expertStep(state, side = state.active, events = null, opts = {}) {
  const a = expertChooseAction(state, side, opts);
  applyAction(state, side, a, events);
  return a;
}

export { describeAction };