// KAMIDAI v7.7 · Python 训练权重 ↔ JS 策略模型 互通桥
//
// 闭环 PPO（Python，同构 pointer 头）训练后导出 JS 可直接消费的权重；本模块负责：
//   · 从 policy-model.json（deserialize 包装结构）加载 JS 模型；
//   · 从 policy-weights.json（head20/value/policy 快照）恢复模型；
//   · 前向打分/取值（对齐 v74-policy.js 的 forwardPolicy / predictValue）。
//
// 特征契约：stateFeatures 20 维、actionFeatures 16 维，与 JS 共享，不在此做归一化。
// 合规：不改 src/、expert-weights.js；只读公开观测口径。

import * as P from '../src/v5/v74-policy.js';

/** 从 Python 导出的 deserialize 包装结构构造 JS 模型。 */
export function loadModelFromModelJson(cand) {
  if (!cand || !cand.policyModel) throw new Error('policy-model.json 缺少 policyModel 段');
  return P.deserialize(cand);
}

/** 从 Python 导出的快照（head20/value/policy）恢复 JS 模型。 */
export function loadModelFromWeights(snap) {
  if (!snap || !snap.value || !snap.policy) throw new Error('policy-weights.json 缺少 value/policy 段');
  const m = P.mkModel({ head20: snap.head20, hidden: snap.meta?.hidden || P.HIDDEN });
  P.restore(m, snap);
  return m;
}

/** 前向策略：返回 {logits, probs, entropy}。 */
export function forwardPolicy(model, f, afs) {
  return P.forwardPolicy(model, f, afs);
}

/** 前向价值：返回 0~1 胜率。 */
export function predictValue(model, f) {
  return P.predictValue(model, f);
}

/** 序列化为闭环快照（供 acceptedRef / workingSnap 落盘）。 */
export function serializeModel(model, extra = {}) {
  return P.serialize(model, extra);
}

/** 深拷贝快照（联赛/参考策略用）。 */
export function snapshotModel(model) {
  return P.snapshot(model);
}
