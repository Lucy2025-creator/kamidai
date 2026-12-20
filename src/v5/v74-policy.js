// KAMIDAI v7.4 · 在线策略-价值网络（on-policy actor-critic，纯 JS，零第三方依赖）
//
// 职责（与 scripts/v74-policy-live.mjs 配套）：
//   · 从 SoloStone/HsSim 逐步桥接的公开观测（obs）构造状态特征；己方手牌可见，对手侧只取张数/明面场面。
//   · 策略头：对合法动作列表输出 softmax 概率分布（温度采样 + Dirichlet 噪声在 worker 侧施加）。
//   · 价值头：head20 LR 锚点 + MLP 残差，回归局面回报（0~1）。
//   · 联合训练步：REINFORCE-with-baseline（优势 = 回报 - 价值基线）+ 价值 MSE；
//     KL 锚定参考策略、熵正则、回放样本重要性裁剪（off-policy 修正）、梯度范数裁剪。
//
// 隐藏信息合规：特征与动作描述只读取公开场面 + 己方手牌；不读取对手手牌/牌库内容/奥秘 cardId。

import { stateFeatures } from './expert.js';
import { V5_CARDS } from './cards.js';

export const STATE_DIM = 20;
export const ACTION_DIM = 16;
export const HIDDEN = 32;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => { const z = clamp(x, -30, 30); return 1 / (1 + Math.exp(-z)); };

function seededRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function initLayer(rng, rows, cols) {
  const scale = Math.sqrt(2 / cols);
  const m = [];
  for (let i = 0; i < rows; i++) {
    const r = new Array(cols);
    for (let j = 0; j < cols; j++) r[j] = (rng() * 2 - 1) * scale;
    m.push(r);
  }
  return m;
}
function initOutVec(rng, n) {
  const scale = 1 / Math.sqrt(n);
  return new Array(n).fill(0).map(() => (rng() * 2 - 1) * scale);
}

/** 初始化模型；head20 可由已验证 LR 权重热启动。 */
export function mkModel(opts = {}) {
  const rng = seededRng(opts.seed || 20261220);
  const H = opts.hidden || HIDDEN;
  const head20 = opts.head20
    ? { bias: Number(opts.head20.bias) || 0, w: (opts.head20.w || []).slice(0, STATE_DIM) }
    : { bias: 0, w: new Array(STATE_DIM).fill(0) };
  while (head20.w.length < STATE_DIM) head20.w.push(0);
  return {
    ver: 'v7.4',
    head20,
    value: { W1: initLayer(rng, H, STATE_DIM), b1: new Array(H).fill(0), W2: initOutVec(rng, H), b2: 0 },
    policy: { W1: initLayer(rng, H, STATE_DIM + ACTION_DIM), b1: new Array(H).fill(0), W2: initOutVec(rng, H), b2: 0 },
    meta: { featureDim: STATE_DIM, actionDim: ACTION_DIM, hidden: H, trainedGames: 0, samples: 0, decisions: 0 },
  };
}

function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

// ---------------- 观测 → 状态特征 ----------------

/**
 * 把 HsSim 公开观测映射为 stateFeatures 所需的伪局面。
 * 对手侧：手牌/牌库只给张数（公开），内容置空数组，绝不参与特征。
 */
export function obsToPseudoState(obs, side) {
  const self = obs.self || {};
  const foe = obs.opponent || {};
  const me = {
    hp: self.hp || 0, armor: self.armor || 0, mana: self.mana || 0,
    hand: (self.hand || []).map((c) => ({ cardId: c.id, cost: c.cost, type: c.type, atk: c.atk, hp: c.health })),
    board: (self.board || []).map((u) => ({ atk: u.atk || 0, hp: u.hp || 0, kw: {} })),
    deck: new Array(self.deckCount || 0).fill(null),
    weapon: null, location: null, secrets: [], quest: null, heroId: self.heroClass || null,
  };
  const enemy = {
    hp: foe.hp || 0, armor: foe.armor || 0, mana: foe.mana || 0,
    hand: new Array(foe.handCount || 0).fill(null),
    board: (foe.board || []).map((u) => ({ atk: u.atk || 0, hp: u.hp || 0, kw: {} })),
    deck: new Array(foe.deckCount || 0).fill(null),
    weapon: null, location: null, secrets: [], quest: null, heroId: foe.heroClass || null,
  };
  // HsSim side 标签：player / opponent；伪局面用 player / enemy。
  const mySide = side === 'opponent' ? 'enemy' : 'player';
  return { players: { player: mySide === 'player' ? me : enemy, enemy: mySide === 'enemy' ? me : enemy }, active: mySide };
}

/** 从公开观测取 20 维状态特征；任何异常回退零向量（保证训练不中断）。 */
export function stateFeaturesFromObs(obs, side) {
  try {
    const st = obsToPseudoState(obs, side);
    const f = stateFeatures(st, st.active);
    return Array.isArray(f) && f.length === STATE_DIM ? f : new Array(STATE_DIM).fill(0);
  } catch {
    return new Array(STATE_DIM).fill(0);
  }
}

// ---------------- 动作特征 ----------------

function cardOf(act) {
  const id = act.sourceId || null;
  if (!id) return null;
  return V5_CARDS[id] || null;
}

/** 单个合法动作 → 16 维动作描述（口径对齐 v71-model.actionVector，来源为 HsSim legal 对象）。 */
export function actionFeatures(act) {
  const f = new Array(ACTION_DIM).fill(0);
  if (!act) { f[4] = 1; return f; }
  const t = String(act.type || '');
  if (t === 'PLAY_CARD') f[0] = 1;
  else if (t === 'MINION_ATTACK') f[1] = 1;
  else if (t === 'HERO_POWER') f[2] = 1;
  else if (t === 'END_TURN') f[3] = 1;
  else f[4] = 1; // CHOOSE / 其他

  const card = cardOf(act);
  const cost = card?.cost != null ? card.cost : (act.sourceName != null ? null : null);
  const atk = card?.atk != null ? card.atk : (act.atk || 0);
  const hp = card?.hp != null ? card.hp : (act.health || 0);
  const ctype = String(card?.type || act.type || '').toUpperCase();
  if (ctype === 'MINION') f[5] = 1;
  else if (ctype === 'SPELL') f[6] = 1;
  else if (ctype === 'WEAPON') f[7] = 1;
  f[8] = clamp((Number(cost) || 0) / 10, -1, 1);
  f[9] = clamp((Number(atk) || 0) / 6, -1, 1);
  f[10] = clamp((Number(hp) || 0) / 6, -1, 1);

  const tid = String(act.targetId || '');
  if (tid.startsWith('HERO') || tid === 'HERO') f[11] = 1;
  else if (tid) f[12] = 1;
  else f[13] = 1;
  if (act.chooseOne != null) f[14] = 1;
  if (act.sourceId) f[15] = 1;
  return f;
}

// ---------------- 前向 ----------------

/** 价值前向：head20 主价值 + MLP 残差，返回 0~1 胜率。 */
export function predictValue(model, f) {
  const V = model.value;
  let z20 = model.head20.bias;
  for (let i = 0; i < STATE_DIM; i++) z20 += model.head20.w[i] * f[i];
  const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
  return sigmoid(z20 + V.b2 + dot(V.W2, h));
}

/** 策略前向：返回 {logits, probs, entropy}。 */
export function forwardPolicy(model, f, afs) {
  const P = model.policy;
  const logits = afs.map((af) => {
    const x = f.concat(af);
    const h = P.b1.map((b, i) => Math.tanh(b + dot(P.W1[i], x)));
    return P.b2 + dot(P.W2, h);
  });
  const mx = Math.max(...logits, 0);
  const ex = logits.map((l) => Math.exp(l - mx));
  const Z = ex.reduce((a, b) => a + b, 0) || 1;
  const probs = ex.map((e) => e / Z);
  let entropy = 0;
  for (const p of probs) if (p > 1e-9) entropy -= p * Math.log(p);
  return { logits, probs, entropy };
}

/** 参考策略前向（KL 锚定用）；ref 缺省返回均匀分布。 */
function refProbs(ref, f, afs) {
  if (!ref) return null;
  return forwardPolicy(ref, f, afs).probs;
}

// ---------------- 训练步 ----------------

/**
 * 联合训练步（actor-critic，REINFORCE + baseline + 价值 MSE）。
 *
 * @param model 待更新模型
 * @param samples [{
 *   f:number[20], afs:number[16][], idx:number,          // 局面/动作/被选动作
 *   piOld:number[],                                      // 采集时策略概率（重要性比用）
 *   ret:number,                                          // 终局回报（含塑形），视角为行动方
 *   vTarget:number,                                     // 价值回归目标（回报或折扣回报）
 *   weight?:number                                       // 回放优先级权重
 * }]
 * @param refModel 参考策略快照（KL 锚定；null 表示不锚定）
 * @param opt {lrV, lrP, l2, clipNorm, entropyBeta, klCoef, clipRatio}
 */
export function trainStep(model, samples, refModel, opt = {}) {
  const lrV = opt.lrV ?? 0.02;
  const lrP = opt.lrP ?? 0.02;
  const l2 = opt.l2 ?? 1e-4;
  const clipNorm = opt.clipNorm ?? 5;
  const entropyBeta = opt.entropyBeta ?? 0.02;
  const klCoef = opt.klCoef ?? 0.05;
  const clipRatio = opt.clipRatio ?? 0.2;
  const policyDisabled = opt.policyDisabled ?? false;
  const H = model.value.W1.length;
  const V = model.value, P = model.policy;

  const gV = { W1: Array.from({ length: H }, () => new Array(STATE_DIM).fill(0)), b1: new Array(H).fill(0), W2: new Array(H).fill(0), b2: 0 };
  const gP = { W1: Array.from({ length: H }, () => new Array(STATE_DIM + ACTION_DIM).fill(0)), b1: new Array(H).fill(0), W2: new Array(H).fill(0), b2: 0 };
  const gHead = { bias: 0, w: new Array(STATE_DIM).fill(0) };

  let vLoss = 0, vn = 0;
  let pLoss = 0, pn = 0, entropy = 0, klSum = 0;
  let advAbs = 0, ratioSum = 0;

  for (const s of samples) {
    const f = s.f, afs = s.afs, idx = s.idx, piOld = s.piOld || [];
    const K = afs.length;
    if (!K || idx < 0 || idx >= K) continue;
    const weight = s.weight ?? 1;

    // ---- 价值头 ----
    const v = predictValue(model, f);
    const y = clamp(s.vTarget, 0, 1);
    vLoss += weight * 0.5 * (v - y) * (v - y);
    vn++;
    const dv = (v - y) * weight;
    {
      const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
      gHead.bias += dv;
      for (let j = 0; j < STATE_DIM; j++) gHead.w[j] += dv * f[j];
      for (let i = 0; i < H; i++) {
        const dh = dv * V.W2[i] * (1 - h[i] * h[i]);
        gV.W2[i] += dv * h[i]; gV.b1[i] += dh;
        for (let j = 0; j < STATE_DIM; j++) gV.W1[i][j] += dh * f[j];
      }
      gV.b2 += dv;
    }

    // ---- 策略头 ----
    const { probs: q, entropy: ent } = forwardPolicy(model, f, afs);
    const ref = refProbs(refModel, f, afs);
    // 优势（基线 = 当前价值预测）；off-policy 重要性比裁剪
    const vPred = v;
    const adv = clamp((s.ret - vPred), -2, 2);
    let ratio = 1;
    if (piOld[idx] > 1e-9) ratio = clamp(q[idx] / piOld[idx], 1 - clipRatio, 1 + clipRatio);
    const rho = ratio * weight;
    advAbs += Math.abs(adv); ratioSum += ratio;

    let kl = 0;
    for (let k = 0; k < K; k++) {
      const r = ref ? clamp(ref[k], 1e-9, 1) : 1 / K;
      kl += q[k] * Math.log(q[k] / r);
    }
    klSum += kl;
    entropy += ent;

    for (let k = 0; k < K; k++) {
      // dL/dlogit_k：REINFORCE 优势项 + KL 锚定项 - 熵奖励项
      let d = policyDisabled ? 0 : rho * adv * (q[k] - (k === idx ? 1 : 0));
      if (!policyDisabled && ref) d += klCoef * (q[k] - ref[k]);
      if (!policyDisabled) d -= entropyBeta * q[k] * (Math.log(q[k] + 1e-9) + 1 - ent);
      const x = f.concat(afs[k]);
      const h = P.b1.map((b, i) => Math.tanh(b + dot(P.W1[i], x)));
      for (let i = 0; i < H; i++) {
        const dh = d * P.W2[i] * (1 - h[i] * h[i]);
        gP.W2[i] += d * h[i]; gP.b1[i] += dh;
        for (let j = 0; j < STATE_DIM + ACTION_DIM; j++) gP.W1[i][j] += dh * x[j];
      }
      gP.b2 += d;
    }
    if (!policyDisabled) pLoss -= rho * adv * Math.log(q[idx] + 1e-9);
    pn++;
  }

  // ---- 梯度范数裁剪 ----
  let ssq = 0;
  const acc = (g) => { for (const x of g) ssq += x * x; };
  for (const r of gV.W1) acc(r); acc(gV.b1); acc(gV.W2);
  for (const r of gP.W1) acc(r); acc(gP.b1); acc(gP.W2);
  const gNorm = Math.sqrt(ssq);
  const scale = gNorm > clipNorm ? clipNorm / gNorm : 1;

  const applyV = () => {
    const nm = Math.max(1, vn);
    for (let i = 0; i < H; i++) {
      for (let j = 0; j < STATE_DIM; j++) V.W1[i][j] -= lrV * (scale * gV.W1[i][j] / nm + l2 * V.W1[i][j]);
      V.b1[i] -= lrV * (scale * gV.b1[i] / nm + l2 * V.b1[i]);
      V.W2[i] -= lrV * (scale * gV.W2[i] / nm + l2 * V.W2[i]);
    }
    V.b2 -= lrV * scale * gV.b2 / nm;
    for (let j = 0; j < STATE_DIM; j++) model.head20.w[j] -= lrV * (scale * gHead.w[j] / nm + l2 * model.head20.w[j]);
    model.head20.bias -= lrV * scale * gHead.bias / nm;
  };
  const applyP = () => {
    const nm = Math.max(1, pn);
    for (let i = 0; i < H; i++) {
      for (let j = 0; j < STATE_DIM + ACTION_DIM; j++) P.W1[i][j] -= lrP * (scale * gP.W1[i][j] / nm + l2 * P.W1[i][j]);
      P.b1[i] -= lrP * (scale * gP.b1[i] / nm + l2 * P.b1[i]);
      P.W2[i] -= lrP * (scale * gP.W2[i] / nm + l2 * P.W2[i]);
    }
    P.b2 -= lrP * scale * gP.b2 / nm;
  };
  applyV(); applyP();

  const normOf = (g) => Math.sqrt(g.reduce((s, x) => s + x * x, 0));
  return {
    valueLoss: vn ? vLoss / vn : 0,
    policyLoss: pn ? pLoss / pn : 0,
    entropy: pn ? entropy / pn : 0,
    kl: pn ? klSum / pn : 0,
    vn, pn,
    gNorm: +gNorm.toFixed(5),
    avgAbsAdv: pn ? advAbs / pn : 0,
    avgRatio: pn ? ratioSum / pn : 0,
    grad: {
      vW1: +(Math.sqrt(gV.W1.reduce((s, r) => s + r.reduce((a, x) => a + x * x, 0), 0)) / Math.max(1, vn)).toFixed(5),
      vW2: +normOf(gV.W2) / Math.max(1, vn),
      pW1: +(Math.sqrt(gP.W1.reduce((s, r) => s + r.reduce((a, x) => a + x * x, 0), 0)) / Math.max(1, pn)).toFixed(5),
      pW2: +normOf(gP.W2) / Math.max(1, pn),
    },
  };
}

// ---------------- 快照 / 序列化 ----------------

/** 深拷贝权重快照（league / 参考策略用）。 */
export function snapshot(model) {
  return JSON.parse(JSON.stringify({ head20: model.head20, value: model.value, policy: model.policy, meta: model.meta }));
}

/** 从快照恢复模型权重。 */
export function restore(model, snap) {
  model.head20 = JSON.parse(JSON.stringify(snap.head20));
  model.value = JSON.parse(JSON.stringify(snap.value));
  model.policy = JSON.parse(JSON.stringify(snap.policy));
  if (snap.meta) model.meta = { ...model.meta, ...snap.meta };
  return model;
}

export function serialize(model, extra = {}) {
  const H = model.value.W1.length;
  return {
    version: 'v7.4',
    weightsVersion: extra.weightsVersion || 'v74',
    generatedAt: new Date().toISOString(),
    vModel: { bias: +model.head20.bias.toFixed(5), w: model.head20.w.map((x) => +x.toFixed(5)), baseMix: 0.45 },
    policyModel: {
      arch: 'mlp-2layer', stateDim: STATE_DIM, actionDim: ACTION_DIM, hidden: H,
      value: model.value, policy: model.policy,
    },
    meta: { ...model.meta, featureCompat: 'v74 20-dim stateFeatures + 16-dim actionFeatures', hiddenInfo: true, trainedAt: new Date().toISOString() },
    opponentMix: extra.opponentMix || null,
    notes: extra.notes || '',
  };
}

export function deserialize(cand) {
  const m = mkModel({ head20: { bias: cand.vModel.bias, w: cand.vModel.w }, hidden: cand.policyModel?.hidden || HIDDEN });
  if (cand.policyModel) { m.value = cand.policyModel.value; m.policy = cand.policyModel.policy; }
  if (cand.meta) m.meta = { ...m.meta, ...cand.meta };
  return m;
}

/** 两个模型权重的 L2 相对差（用于测试“参数确实变化”）。 */
export function weightDelta(a, b) {
  const flat = (m) => [...m.head20.w, m.head20.bias, ...m.value.W1.flat(), ...m.value.b1, ...m.value.W2, m.value.b2, ...m.policy.W1.flat(), ...m.policy.b1, ...m.policy.W2, m.policy.b2];
  const A = flat(a), B = flat(b);
  let num = 0, den = 0;
  for (let i = 0; i < A.length; i++) { num += (A[i] - B[i]) * (A[i] - B[i]); den += A[i] * A[i]; }
  return Math.sqrt(num) / (Math.sqrt(den) + 1e-9);
}
