// KAMIDAI v7.1 · 训练模型（JS 纯函数，无第三方依赖）
//
// 结构：
//   · 状态侧：复用 expert.js stateFeatures 的 20 维公开信息特征（隐藏信息协议不变）。
//   · 动作侧：actionVector 计算动作级特征（类型/费用/场面交换/目标/直伤/关键词/随机性）。
//   · 价值头：20 → hidden(24) → 1（sigmoid 局面胜率），BCE 拟合终局 ±1。
//   · 策略头：20+16=36 → hidden(24) → 每动作 1 logit，softmax 拟合搜索 visit 分布。
//   · 兼容头：head20 = 20 维逻辑回归 {bias,w}，供现有监控/评测脚本按 v70 口径加载。
//
// 隐藏信息合规：所有特征只取公开场面 + 己方手牌；不读对手手牌/牌库/英雄牌/奥秘身份。
import { stateFeatures, cardIsStochastic, cardFaceDamage } from './expert.js';
import { cardRating } from './ai.js';
import { V5_CARDS } from './cards.js';
import { cardCost } from './engine.js';

export const STATE_DIM = 20;
export const ACTION_DIM = 16;
export const HIDDEN = 24;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => { const z = clamp(x, -30, 30); return 1 / (1 + Math.exp(-z)); };

function seededRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function randMat(rng, rows, cols) {
  const m = [];
  for (let i = 0; i < rows; i++) { const r = new Array(cols); for (let j = 0; j < cols; j++) r[j] = (rng() * 2 - 1) * Math.sqrt(2 / cols); m.push(r); }
  return m;
}
function randVec(rng, n) { const v = new Array(n); for (let i = 0; i < n; i++) v[i] = (rng() * 2 - 1) * 0.05; return v; }

/** 动作级特征（公开信息 + 己方手牌；不碰对手隐藏区域）。 */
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

/** 局面特征向量（20 维，与 v70 口径一致）。 */
export function stateVector(state, side) { return stateFeatures(state, side); }

/** 初始化模型；可选从现有 20 维权重起步（head20）。 */
export function initModel(opts = {}) {
  const rng = seededRng(opts.seed || 20261220);
  const head20 = opts.head20 ? { bias: Number(opts.head20.bias) || 0, w: (opts.head20.w || []).slice(0, STATE_DIM) } : { bias: 0, w: new Array(STATE_DIM).fill(0) };
  while (head20.w.length < STATE_DIM) head20.w.push(0);
  return {
    ver: 'v7.1',
    head20,
    value: { W1: randMat(rng, HIDDEN, STATE_DIM), b1: randVec(rng, HIDDEN), W2: randVec(rng, HIDDEN), b2: 0 },
    policy: { W1: randMat(rng, HIDDEN, STATE_DIM + ACTION_DIM), b1: randVec(rng, HIDDEN), W2: randVec(rng, HIDDEN), b2: 0 },
    meta: { featureDim: STATE_DIM, actionDim: ACTION_DIM, hidden: HIDDEN, trainedGames: 0, samples: 0, decisions: 0 },
  };
}

function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

/** 价值前向：返回 0~1 胜率。 */
export function predictValue(model, f) {
  const V = model.value;
  const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
  return sigmoid(V.b2 + dot(V.W2, h));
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
 * 单批训练步（SGD + L2）。
 * @param valueBatch [{f:number[20], y:0|0.5|1}]
 * @param policyBatch [{f:number[20], acts:number[16][], pi:number[]}]
 * @param opt {lr, l2, lambdaV, lambdaP}  lambda 为全局-局部平衡权重。
 * @returns {{valueLoss, policyLoss, vn, pn}}
 */
export function trainStep(model, valueBatch, policyBatch, opt = {}) {
  const lr = opt.lr ?? 0.03;
  const l2 = opt.l2 ?? 1e-4;
  const H = HIDDEN;
  const V = model.value, P = model.policy;

  const gV = { W1: Array.from({ length: H }, () => new Array(STATE_DIM).fill(0)), b1: new Array(H).fill(0), W2: new Array(H).fill(0), b2: 0 };
  const gP = { W1: Array.from({ length: H }, () => new Array(STATE_DIM + ACTION_DIM).fill(0)), b1: new Array(H).fill(0), W2: new Array(H).fill(0), b2: 0 };

  let vLoss = 0, vn = 0;
  for (const s of valueBatch) {
    const f = s.f, y = s.y;
    const h1 = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
    const z = V.b2 + dot(V.W2, h1);
    const v = sigmoid(z);
    vLoss += -(y * Math.log(v + 1e-9) + (1 - y) * Math.log(1 - v + 1e-9));
    vn++;
    const dv = v - y;
    for (let i = 0; i < H; i++) {
      const dh = dv * V.W2[i] * (1 - h1[i] * h1[i]);
      gV.W2[i] += dv * h1[i];
      gV.b1[i] += dh;
      for (let j = 0; j < STATE_DIM; j++) gV.W1[i][j] += dh * f[j];
    }
    gV.b2 += dv;
    // 兼容头 20 维逻辑回归同步更新（现有脚本口径）
    let z2 = model.head20.bias;
    for (let j = 0; j < STATE_DIM; j++) z2 += model.head20.w[j] * f[j];
    const v2 = sigmoid(z2);
    const d2 = v2 - y;
    model.head20.bias -= lr * d2;
    for (let j = 0; j < STATE_DIM; j++) model.head20.w[j] -= lr * (d2 * f[j] + l2 * model.head20.w[j]);
  }

  let pLoss = 0, pn = 0;
  for (const s of policyBatch) {
    const f = s.f, acts = s.acts, pi = s.pi;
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
    for (let k = 0; k < K; k++) pLoss -= pi[k] * Math.log(q[k] + 1e-9);
    pn++;
    for (let k = 0; k < K; k++) {
      const dq = q[k] - pi[k];
      const h = hList[k];
      const x = f.concat(acts[k]);
      for (let i = 0; i < H; i++) {
        const dh = dq * P.W2[i] * (1 - h[i] * h[i]);
        gP.W2[i] += dq * h[i];
        gP.b1[i] += dh;
        for (let j = 0; j < STATE_DIM + ACTION_DIM; j++) gP.W1[i][j] += dh * x[j];
      }
      gP.b2 += dq;
    }
  }

  // 梯度均值 + L2，落地更新
  const apply = (M, g, n) => {
    const nm = Math.max(1, n);
    for (let i = 0; i < H; i++) {
      for (let j = 0; j < (M === V ? STATE_DIM : STATE_DIM + ACTION_DIM); j++) {
        M.W1[i][j] -= lr * (g.W1[i][j] / nm + l2 * M.W1[i][j]);
      }
      M.b1[i] -= lr * (g.b1[i] / nm + l2 * M.b1[i]);
      M.W2[i] -= lr * (g.W2[i] / nm + l2 * M.W2[i]);
    }
    M.b2 -= lr * (g.b2 / nm);
  };
  apply(V, gV, vn);
  apply(P, gP, pn);

  return { valueLoss: vn ? vLoss / vn : 0, policyLoss: pn ? pLoss / pn : 0, vn, pn };
}

/** 导出候选权重（与现有评测兼容的 vModel + policyModel + 搜索配置 + 元数据）。 */
export function serialize(model, extra = {}) {
  return {
    version: 'v7.1',
    weightsVersion: extra.weightsVersion || 'v71',
    generatedAt: new Date().toISOString(),
    vModel: { bias: +model.head20.bias.toFixed(5), w: model.head20.w.map((x) => +x.toFixed(5)), baseMix: 0.45 },
    policyModel: {
      arch: 'mlp-2layer',
      stateDim: STATE_DIM, actionDim: ACTION_DIM, hidden: HIDDEN,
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
  const m = initModel({ head20: { bias: cand.vModel.bias, w: cand.vModel.w } });
  if (cand.policyModel) {
    m.value = cand.policyModel.value;
    m.policy = cand.policyModel.policy;
  }
  if (cand.meta) m.meta = { ...m.meta, ...cand.meta };
  return m;
}
