// KAMIDAI v6.3 · 专家级对局 AI（隐藏信息 / 未知对手卡组版）
// · evalState2：在 v5 评估函数基础上加入手牌质量 / 地标 / 奥秘 / 任务 / 牌库质量 / 回合主动权
// · v6.3 核心：stateFeatures 只使用「公开信息 + 己方信息」——对手的手牌内容、牌库内容、英雄牌、奥秘身份一律不可见；
//   对手未知部分只保留公开张数，并用职业牌池均值（先验）估计。推演前 determinizeHidden 会对隐藏区域做信念采样（determinization），
//   所以 AI 的每一步决策、实时胜率都建立在「不知道对面卡组」的前提下。
// · quickPolicyAction：极速贪心策略，用于随机性确定性（determinization）蒙特卡洛推演
// · expertChooseAction：对候选动作做多随机种子推演求期望胜率，选最优动作（处理随机效果 / 发现 / 随机目标）
// · estimateWinrate：实时胜率（蒙特卡洛推演 + 评估函数混合）
// · EXPERT_MODEL：隐藏信息协议下自对弈训练得到的逻辑回归权重（scripts/v63-hidden-train.mjs 生成）
import { V5_CARDS, V5_CARD_LIST, poolFor } from './cards.js';
import { enumerateActions, applyAction, cloneState, other, describeAction, cardCost, makeCardInstance } from './engine.js';
import { evalState, cardRating } from './ai.js';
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

// ---------------------------------------------------------------- 隐藏信息（未知对手卡组）工具
// 公开信息 = 场面 / 英雄血量护甲 / 手牌张数 / 法力 / 武器 / 牌库张数 / 奥秘张数 / 任务与地标 / 已打出的牌。
// 隐藏信息 = 对手手牌内容、对手牌库内容与顺序、对手英雄牌、对手奥秘身份。AI 决策与评估一律不得读取。
const _classPrior = new Map();
/** 对手职业牌池的平均单卡评分（玩家仅知道对手职业，不知道对手卡组——这是合法先验） */
export function classPriorRating(heroId) {
  if (!heroId) return 3.2;
  if (_classPrior.has(heroId)) return _classPrior.get(heroId);
  let ids = [];
  try { ids = poolFor(heroId) || []; } catch (e) { ids = []; }
  let s = 0, n = 0;
  for (const id of ids) {
    const c = V5_CARDS[id]; if (!c) continue;
    const r = Number(cardRating(id, false));
    if (Number.isFinite(r) && r > 0) { s += r; n++; }
  }
  const v = n ? s / n : 3.2;
  _classPrior.set(heroId, v);
  return v;
}

const _beliefPool = new Map();
/** 信念采样池：对手职业可用的非衍生物卡牌（职业牌 + 中立） */
function beliefPoolFor(heroId) {
  if (_beliefPool.has(heroId)) return _beliefPool.get(heroId);
  let ids = [];
  try { ids = poolFor(heroId) || []; } catch (e) { ids = []; }
  let out = ids.filter((id) => { const c = V5_CARDS[id]; return c && !c.token; });
  if (!out.length) out = ids.slice();
  _beliefPool.set(heroId, out);
  return out;
}

const _secretPool = new Map();
function secretPoolFor(heroId) {
  if (_secretPool.has(heroId)) return _secretPool.get(heroId);
  const out = (V5_CARD_LIST || []).filter((c) => c && c.secret && !c.token && (c.cls === heroId || c.cls === 'neutral'));
  _secretPool.set(heroId, out);
  return out;
}

function inPlaceShuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
  return arr;
}

/**
 * 信念采样（determinization）：把 state 里「side 看不到的隐藏信息」替换成从先验分布里抽出来的样本。
 * · 己方牌库：牌表已知、抽牌顺序未知 → 洗乱剩余牌库（保留自己剩余牌的多重集）
 * · 对手手牌：只知道张数 → 按对手职业牌池采样替换（幸运币是公开的，保留）
 * · 对手牌库：只知道张数 → 按对手职业牌池采样替换
 * · 对手奥秘：只知道数量 → 按对手职业奥秘池采样替换
 * · 对手手牌里的英雄牌等隐藏字段 → 清空
 * 原地修改传入的 state（调用方先 clone），返回 state。
 */
export function determinizeHidden(state, side, rng) {
  const me = state.players[side], foe = state.players[other(side)];
  if (me.deck && me.deck.length > 1) inPlaceShuffle(me.deck, rng);
  const pool = beliefPoolFor(foe.heroId);
  const drawCardId = () => pool[Math.floor(rng() * pool.length)];
  if (pool.length && foe.hand) {
    for (let i = 0; i < foe.hand.length; i++) {
      const c = foe.hand[i];
      if (!c || c.cardId === 'coin') continue; // 幸运币是否持有是公开信息
      foe.hand[i] = makeCardInstance(state, drawCardId(), false);
    }
  }
  if (pool.length && foe.deck) {
    for (let i = 0; i < foe.deck.length; i++) foe.deck[i] = makeCardInstance(state, drawCardId(), false);
  }
  if (foe.secrets && foe.secrets.length) {
    const sp = secretPoolFor(foe.heroId);
    if (sp.length) {
      for (let i = 0; i < foe.secrets.length; i++) {
        const pick = sp[Math.floor(rng() * sp.length)];
        foe.secrets[i] = { cardId: pick.id, name: pick.name, when: pick.effects?.[0]?.when || null, effects: (pick.effects || []).filter((x) => x.trigger === 'secret' || x.trigger === 'spell').map((x) => ({ ...x, trigger: undefined })) };
      }
    }
  }
  foe.heroCard = null;
  return state;
}

/** 对 side 视角的完整状态特征向量（16 维，公开信息 + 己方信息；不含任何对手隐藏信息） */
export function stateFeatures(state, side) {
  const me = state.players[side], foe = state.players[other(side)];
  let mb = 0, fb = 0, matk = 0, fatk = 0;
  for (const u of me.board) { mb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0); matk += u.atk || 0; }
  for (const u of foe.board) { fb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0); fatk += u.atk || 0; }
  const mh = Math.max(0, me.hp) + (me.armor || 0), fh = Math.max(0, foe.hp) + (foe.armor || 0);
  // 仅用对手手牌「张数」（公开）+ 己方手牌质量；对手手牌内容不可见
  const hq = handQuality(me) - (foe.hand || []).length * 3.2;
  const wv = (me.weapon ? me.weapon.atk * me.weapon.dur : 0) - (foe.weapon ? foe.weapon.atk * foe.weapon.dur : 0);
  // 对手奥秘只计数量（公开），对手任务/地标是场上明牌（公开），对手手牌里的英雄牌不可见 → 不计
  const extras = 0
    + (me.location ? 1.4 + (me.location.dur || 0) * 0.8 : 0) - (foe.location ? 1.4 + (foe.location.dur || 0) * 0.8 : 0)
    + ((me.secrets || []).length - (foe.secrets || []).length) * 1.0
    + (me.quest ? 1.2 + Math.min(3, me.quest.progress || 0) * 0.3 : 0) - (foe.quest ? 1.2: 0)
    + (me.heroCard ? 1.6 : 0);
  const deckScore = Math.min(1, (me.deck?.length || 0) / 20) - Math.min(1, (foe.deck?.length || 0) / 20);
  const lowHp = (me.hp <= 12 ? -(12 - me.hp) * 0.12 : 0) - (foe.hp <= 12 ? -(12 - foe.hp) * 0.12 : 0);
  const activeEdge = state.active === side ? 0.35 : -0.35;
  const manaEdge = (me.mana || 0) * 0.11;
  // 牌库质量：只算己方（自己知道自己的牌表）；对手用职业牌池均值作先验（公开信息）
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
  const mdq = avgDeckRating(me);
  const enemyDeckPrior = classPriorRating(foe.heroId); // 对手卡组未知 → 职业先验
  const handDeltaOwn = (me.hand && me.hand.length ? avgHandRating(me) - mdq : 0);
  const kwEdge = kwQuality(me) - kwQuality(foe);
  const playableOf = (p) => { let n = 0; const mana = p.mana || 0; for (const c of p.hand || []) { if (!c) continue; const cost = c.cost != null ? c.cost : (V5_CARDS[c.cardId]?.cost || 0); if (cost <= mana) n++; } return n; };
  // 对手可打出手牌数不可见 → 仅用公开信息（手牌数、当前法力）做保守估计
  const foePlayableEst = Math.min((foe.hand || []).length, 1 + Math.floor((foe.mana || 0) / 3));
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
    clamp((mdq - enemyDeckPrior) / 4, -2, 2),
    clamp(handDeltaOwn / 4, -1.5, 1.5),
    clamp(kwEdge / 8, -2, 2),
    clamp((playableOf(me) - foePlayableEst) / 3, -1.5, 1.5),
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

/** 从给定状态打一整局极速推演；返回 side 的结果（1 胜 / 0.5 平 / 0 负）与终局评估
 *  v6.3：推演前对隐藏区域做信念采样（determinizeHidden）——对手手牌/牌库/奥秘身份未知，己方牌序未知，
 *  每次推演都是一次独立的「未知对手卡组」世界线（determinization），而不是偷看真实手牌。 */
export function rolloutState(state, side, seed, opts = {}) {
  const st = cloneState(state);
  st.rng = ((seed >>> 0) || 1) >>> 0;
  const rng = rngOf((seed ^ 0x9E3779B9) >>> 0);
  if (opts.determinize !== false) {
    try { determinizeHidden(st, side, rngOf((seed ^ 0x5BF03635) >>> 0)); } catch (e) { /* 采样失败则退回原始状态，保证不中断 */ }
  }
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
  return { win: staticWinProb(st, side), score: sc };
}

/** 训练好的模型给出的静态胜率（0~1，逻辑回归在真实对局结果上校准过；只使用公开信息 + 己方信息） */
export function staticWinProb(state, side) {
  if (state.winner === side) return 1;
  if (state.winner === 'draw') return 0.5;
  if (state.winner) return 0;
  const m = W2();
  const f = stateFeatures(state, side);
  const wArr = m.w || [];
  let z = Number(m.bias) || 0;
  for (let i = 0; i < f.length; i++) z += (Number(wArr[i]) || 0) * f[i];
  return sigmoid(z);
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
  const staticW = staticWinProb(state, side);
  const winrate = n >= 1 ? (n >= 3 ? 0.72 * (sum / n) + 0.28 * staticW : (sum / n)) : staticW;
  return { winrate: +clamp(winrate, 0.01, 0.99).toFixed(3), samples: n, static: +(+staticW.toFixed(3)) };
}

/** 专家决策：候选动作（含结束回合）→ 训练模型静态胜率 + 信念采样推演（共同随机数）→ 期望胜率最大
 *  v6.3 修正：结束回合与出牌用同一把尺子比较；旧版拿未校准的 evalState2/9 当「结束回合」基线，
 *  导致明明能出牌也频繁选择结束回合（实测 48% 的空过率）。 */
export function expertChooseAction(state, side = state.active, opts = {}) {
  if (state.winner || side !== state.active) return { type: 'end' };
  const rollouts = opts.rollouts ?? 2;
  const maxCand = opts.candidates ?? 6;
  const budgetMs = opts.budgetMs ?? 500;
  const alpha = opts.rolloutWeight ?? 0.5;
  const t0 = Date.now();
  const acts = enumerateActions(state, side, { positions: false });
  if (acts.length <= 1) return { type: 'end' };
  // 结束回合基线：静态胜率取自「我方回合的当前局面」，推演状态取真正结束回合后的局面
  const endSim = cloneState(state);
  try { applyAction(endSim, side, { type: 'end' }, null); } catch (e) { /* ignore */ }
  const endNode = { a: { type: 'end' }, sim: endSim, stat: staticWinProb(state, side) };
  const scored = [];
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i];
    if (a.type === 'end') continue;
    const sim = cloneState(state);
    try { applyAction(sim, side, a, null); } catch (e) { continue; }
    if (sim.winner === side) return a;
    scored.push({ a, sim, stat: staticWinProb(sim, side) });
  }
  scored.sort((x, y) => y.stat - x.stat);
  const pool = [endNode, ...scored.slice(0, maxCand)];
  const baseSeed = ((state.seed || 1) * 13 + state.turn * 7919 + (opts.salt || 0) * 104729 + (state.uid || 0) * 31) >>> 0;
  let best = { type: 'end' }, bestVal = -1;
  for (let ci = 0; ci < pool.length; ci++) {
    const node = pool[ci];
    let total = 0, used = 0;
    for (let r = 0; r < rollouts; r++) {
      // 共同随机数（common random numbers）：所有候选在同一个「对手未知手牌采样 + 随机种子」世界线下比较，降低评估方差
      const res = rolloutState(node.sim, side, (baseSeed + r * 104729 + 17) >>> 0, opts);
      total += res.win; used += 1;
      if (Date.now() - t0 >= budgetMs) break;
    }
    const rw = used ? total / used : node.stat;
    const val = alpha * rw + (1 - alpha) * node.stat;
    if (val > bestVal + 1e-9) { bestVal = val; best = node.a; }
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