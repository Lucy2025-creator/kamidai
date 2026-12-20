// KAMIDAI v7.3 · 训练模型（JS 纯函数，无第三方依赖）
//
// 相对 v71/v72 的修复（根因见 docs/v73-training-upgrade.md）：
//   1. 隐藏层梯度消失：v72 输出层 W2 以 ±0.05 初始化，隐藏层梯度 dh∝W2 → 隐藏层近冻结；
//      本版 W1 用 He 初始化、输出 W2 用 sqrt(2/H) 量级初始化，保证隐藏层梯度可回传。
//   2. 自蒸馏零残差：策略目标在 96% 局面取自模型自身当前概率 → 目标残差≈0；
//      本版训练以搜索 visit 分布（AZ 软标签）为策略目标，未搜索局面按模型先验、低权重记录。
//   3. 价值头：head20 20 维 LR（已验证可用）作主价值，MLP 只学残差 zV；避免 MLP 价值头塌到 0.5。
//   4. 梯度按全局范数裁剪；价值/策略分开学习率；策略带熵正则；L2 防过拟合。
//
// 兼容：前向张量形状与 v71-model 完全一致，v71-eval.mjs 的 mv.forwardPolicy 可直接加载。
// 隐藏信息合规：特征只取公开场面 + 己方手牌；不读对手手牌/牌库/奥秘身份。
import { stateFeatures, cardIsStochastic, cardFaceDamage } from './expert.js';
import { cardRating } from './ai.js';
import { V5_CARDS } from './cards.js';
import { cardCost } from './engine.js';

export const STATE_DIM = 20;
export const ACTION_DIM = 16;
export const HIDDEN = 32;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => { const z = clamp(x, -30, 30); return 1 / (1 + Math.exp(-z)); };

function seededRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// He 初始化（tanh 可用 tanh 增益）；输出层 W2 用 1/√H 量级随机初始化，保证首步隐藏梯度可回传（不置零）。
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

export function actionVector(state, side, action) {
  const p = state.players[side];
  const f = new Array(ACTION_DIM).fill(0);
  if (!action) { f[5] = 1; return f; }
  switch (action.type) {
    case 'play': f[0] = 1; break;
    case 'attack': f[1] = 1; break;
    case 'heroPower': f[2] = 1; break;
    case 'location': f[3] = 1; break;
    case 'trade': case 'forge': f[4] = 1; break;
    default: f[5] = 1;
  }
  let inst = null;
  if (action.type === 'play' && action.handIndex != null) inst = p.hand[action.handIndex] || null;
  if (inst) {
    const card = V5_CARDS[inst.cardId] || null;
    const cost = cardCost(state, side, inst);
    f[6] = clamp(cost / 10, -1, 1);
    if (inst.type === 'minion') { f[7] = clamp((inst.atk || 0) / 6, -1, 1); f[8] = clamp((inst.hp || 0) / 6, -1, 1); }
    f[12] = clamp(cardFaceDamage(card) / 8, -1, 1);
    f[13] = clamp((Number(cardRating(inst.cardId, !!inst.upgraded)) || 2.2) / 8, -1, 1);
    if (cardIsStochastic(card)) f[14] = 1;
    f[15] = clamp(((p.board?.length || 0) + (inst.type === 'minion' ? 1 : 0)) / 7, -1, 1);
  }
  if (action.target) {
    if (action.target.type === 'hero') f[9] = 1;
    else if (action.target.side !== side) f[10] = 1;
    else f[11] = 1;
  }
  return f;
}

export function stateVector(state, side) { return stateFeatures(state, side); }

/** 初始化模型；可从现有 20 维权重起步（head20 热启动，继承已验证 LR 价值）。 */
export function initModel(opts = {}) {
  const rng = seededRng(opts.seed || 20261220);
  const H = opts.hidden || HIDDEN;
  const head20 = opts.head20 ? { bias: Number(opts.head20.bias) || 0, w: (opts.head20.w || []).slice(0, STATE_DIM) } : { bias: 0, w: new Array(STATE_DIM).fill(0) };
  while (head20.w.length < STATE_DIM) head20.w.push(0);
  return {
    ver: 'v7.3',
    head20,
    value: { W1: initLayer(rng, H, STATE_DIM), b1: new Array(H).fill(0), W2: initOutVec(rng, H), b2: 0 },
    policy: { W1: initLayer(rng, H, STATE_DIM + ACTION_DIM), b1: new Array(H).fill(0), W2: initOutVec(rng, H), b2: 0 },
    meta: { featureDim: STATE_DIM, actionDim: ACTION_DIM, hidden: H, trainedGames: 0, samples: 0, decisions: 0 },
  };
}

function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

/** 价值前向：head20 LR 主价值 + MLP 残差，返回 0~1 胜率。 */
export function predictValue(model, f) {
  const V = model.value;
  let z20 = model.head20.bias;
  for (let i = 0; i < STATE_DIM; i++) z20 += model.head20.w[i] * f[i];
  const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
  const zV = V.b2 + dot(V.W2, h);
  return sigmoid(z20 + zV);
}

/** 兼容头（20 维 LR）前向。 */
export function predictValue20(model, f) {
  let z = model.head20.bias;
  for (let i = 0; i < STATE_DIM; i++) z += model.head20.w[i] * f[i];
  return sigmoid(z);
}

/** 策略前向：给定局面特征与动作特征数组，返回 {logits, probs}。 */
export function forwardPolicy(model, f, actsFeats) {
  const P = model.policy;
  const logits = actsFeats.map((af) => {
    const x = f.concat(af);
    const h = P.b1.map((b, i) => Math.tanh(b + dot(P.W1[i], x)));
    return P.b2 + dot(P.W2, h);
  });
  const mx = Math.max(...logits, 0);
  const ex = logits.map((l) => Math.exp(l - mx));
  const Z = ex.reduce((a, b) => a + b, 0) || 1;
  return { logits, probs: ex.map((e) => e / Z) };
}

/**
 * v7.3 训练步（SGD + L2 + 梯度裁剪 + 价值/策略分 LR + 策略熵正则）。
 * @param valueBatch [{f:number[20], y:0|0.5|1, w?:number}]
 * @param policyBatch [{f:number[20], acts:number[16][], pi:number[], w?:number(搜索目标权重)}]
 * @param opt {lrV, lrP, l2, clipNorm, entropyBeta}
 * @returns {{valueLoss, policyLoss, entropy, vn, pn, grad:{vW1,vW2,pW1,pW2}}}
 */
export function trainStep(model, valueBatch, policyBatch, opt = {}) {
  const lrV = opt.lrV ?? 0.02;
  const lrP = opt.lrP ?? 0.02;
  const l2 = opt.l2 ?? 1e-4;
  const clipNorm = opt.clipNorm ?? 5;
  const entropyBeta = opt.entropyBeta ?? 0.02;
  const H = model.value.W1.length;
  const V = model.value, P = model.policy;

  const gV = { W1: Array.from({ length: H }, () => new Array(STATE_DIM).fill(0)), b1: new Array(H).fill(0), W2: new Array(H).fill(0), b2: 0 };
  const gP = { W1: Array.from({ length: H }, () => new Array(STATE_DIM + ACTION_DIM).fill(0)), b1: new Array(H).fill(0), W2: new Array(H).fill(0), b2: 0 };
  // head20 直接梯度
  const gHead = { bias: 0, w: new Array(STATE_DIM).fill(0) };

  let vLoss = 0, vn = 0;
  for (const s of valueBatch) {
    const f = s.f, y = s.y, w = s.w ?? 1;
    const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
    let z20 = model.head20.bias;
    for (let i = 0; i < STATE_DIM; i++) z20 += model.head20.w[i] * f[i];
    const z = z20 + V.b2 + dot(V.W2, h);
    const v = sigmoid(z);
    vLoss += w * -(y * Math.log(v + 1e-9) + (1 - y) * Math.log(1 - v + 1e-9));
    vn++;
    const dv = (v - y) * w;
    // head20 直接回传
    gHead.bias += dv;
    for (let j = 0; j < STATE_DIM; j++) gHead.w[j] += dv * f[j];
    // MLP 残差分支
    for (let i = 0; i < H; i++) {
      const dh = dv * V.W2[i] * (1 - h[i] * h[i]);
      gV.W2[i] += dv * h[i]; gV.b1[i] += dh;
      for (let j = 0; j < STATE_DIM; j++) gV.W1[i][j] += dh * f[j];
    }
    gV.b2 += dv;
  }

  let pLoss = 0, pn = 0, entropy = 0;
  for (const s of policyBatch) {
    const f = s.f, acts = s.acts, pi = s.pi, w = s.w ?? 1;
    const K = acts.length;
    if (!K) continue;
    const hList = [], logits = [];
    for (let k = 0; k < K; k++) {
      const x = f.concat(acts[k]);
      const h = P.b1.map((b, i) => Math.tanh(b + dot(P.W1[i], x)));
      hList.push(h);
      logits.push(P.b2 + dot(P.W2, h));
    }
    const mx = Math.max(...logits, 0);
    const ex = logits.map((l) => Math.exp(l - mx));
    const Z = ex.reduce((a, b) => a + b, 0) || 1;
    const q = ex.map((e) => e / Z);
    for (let k = 0; k < K; k++) { pLoss -= w * pi[k] * Math.log(q[k] + 1e-9); entropy -= q[k] * Math.log(q[k] + 1e-9); }
    pn++;
    for (let k = 0; k < K; k++) {
      const dq = (q[k] - pi[k]) * w;
      const h = hList[k];
      const x = f.concat(acts[k]);
      for (let i = 0; i < H; i++) {
        const dh = dq * P.W2[i] * (1 - h[i] * h[i]);
        gP.W2[i] += dq * h[i]; gP.b1[i] += dh;
        for (let j = 0; j < STATE_DIM + ACTION_DIM; j++) gP.W1[i][j] += dh * x[j];
      }
      gP.b2 += dq;
    }
    // 熵正则：∇(-β·entropy)，鼓励保留探索
    for (let k = 0; k < K; k++) {
      const dEnt = -entropyBeta * (Math.log(q[k] + 1e-9) + 1) * w;
      const h = hList[k];
      const x = f.concat(acts[k]);
      for (let i = 0; i < H; i++) {
        const dh = dEnt * P.W2[i] * (1 - h[i] * h[i]);
        gP.W2[i] += dEnt * h[i]; gP.b1[i] += dh;
        for (let j = 0; j < STATE_DIM + ACTION_DIM; j++) gP.W1[i][j] += dh * x[j];
      }
    }
  }

  // ---- 梯度范数 + 裁剪 ----
  const normAll = () => {
    let s = 0;
    const acc = (g) => { for (const x of g) s += x * x; };
    for (const r of gV.W1) acc(r); acc(gV.b1); acc(gV.W2);
    for (const r of gP.W1) acc(r); acc(gP.b1); acc(gP.W2);
    return Math.sqrt(s);
  };
  const gNorm = normAll();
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
    valueLoss: vn ? vLoss / vn : 0, policyLoss: pn ? pLoss / pn : 0,
    entropy: pn ? entropy / pn : 0, vn, pn, gNorm: +gNorm.toFixed(5),
    grad: {
      vW1: +(Math.sqrt(gV.W1.reduce((s, r) => s + r.reduce((a, x) => a + x * x, 0), 0)) / Math.max(1, vn)).toFixed(5),
      vW2: +normOf(gV.W2) / Math.max(1, vn),
      pW1: +(Math.sqrt(gP.W1.reduce((s, r) => s + r.reduce((a, x) => a + x * x, 0), 0)) / Math.max(1, pn)).toFixed(5),
      pW2: +normOf(gP.W2) / Math.max(1, pn),
    },
  };
}

/** 导出候选权重（与 v71 评测兼容的 vModel + policyModel + 搜索配置 + 元数据）。 */
export function serialize(model, extra = {}) {
  const H = model.value.W1.length;
  return {
    version: 'v7.3',
    weightsVersion: extra.weightsVersion || 'v73',
    generatedAt: new Date().toISOString(),
    vModel: { bias: +model.head20.bias.toFixed(5), w: model.head20.w.map((x) => +x.toFixed(5)), baseMix: 0.45 },
    policyModel: {
      arch: 'mlp-2layer',
      stateDim: STATE_DIM, actionDim: ACTION_DIM, hidden: H,
      value: model.value, policy: model.policy,
    },
    search: extra.search || { depth: 2, width: 6, worlds: 1, budget: 8, puctC: 1.25 },
    meta: {
      ...model.meta,
      featureCompat: 'v70 20-dim stateFeatures',
      hiddenInfo: true,
      classes: 11,
      trainedAt: new Date().toISOString(),
    },
    opponentMix: extra.opponentMix || null,
    notes: extra.notes || '',
  };
}

/** 从候选 JSON 重建模型。 */
export function deserialize(cand) {
  const m = initModel({ head20: { bias: cand.vModel.bias, w: cand.vModel.w }, hidden: cand.policyModel?.hidden || HIDDEN });
  if (cand.policyModel) {
    m.value = cand.policyModel.value;
    m.policy = cand.policyModel.policy;
  }
  if (cand.meta) m.meta = { ...m.meta, ...cand.meta };
  return m;
}
