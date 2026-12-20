// KAMIDAI v7.3 · 强搜索决策模块（src/v5/v73-search-strong.js）
//
// 目标：在严格隐藏信息协议下，把决策压过 greedy / random / mcts（兼顾 score）。
//
// 设计（依据 v73 消融结论：噪声价值头上“宽候选 + 随机 rollout”会过拟合噪声，故默认保守）：
//   1) 斩杀优先：有界 DFS 本回合确定斩杀线（findLethalLine，只读引用 expert.js）；
//   2) 候选剪枝/排序：启发式 quickPolicyAction 主候选 + cheapActionScore 先验排序的 top-width；
//   3) 稳健叶子价值：vModel（部署 LR 静态胜率）与公开场面启发式 boardScore 混合（β 可调），
//      避免单一噪声价值头被候选宽度放大（赢家诅咒）；
//   4) 可选多世界确定化：每个候选在 worlds 条独立信念世界线内评估，隐藏区域只在克隆世界线内采样；
//   5) 可选 2-ply 对手最佳回应（深度=2）与短 rollout（默认关闭，消融可开）；
//   6) 节点/时间预算控制；安全兜底（无解结束回合；绝不偷看真实隐藏信息）。
//
// 隐藏信息合规：本模块只读取公开观测 + 己方手牌；不读取对手手牌/牌库/英雄牌/奥秘 cardId。
// 依赖：engine.js / expert.js / belief.js / v71-model.js / v70-bots.js（全部只读引用，未修改）。
//
// 对外接口：
//   loadDeployedModel()                         → 归一化部署权重（v6.5 EXPERT_MODEL）
//   chooseStrongAction(state, side, opts)        → 动作对象（{type:'end'} 兜底）
//   strongSearch(state, side, opts)              → 完整搜索明细（best / 候选分 / 价值 / 预算 / 耗时）
//   STRONG_PRESETS                               → 可调预设（评测/消融复用）

import { enumerateActions, cloneState, applyAction } from './engine.js';
import {
  stateFeatures, staticWinProb, cheapActionScore, findLethalLine,
  determinizeHidden, rolloutState, quickPolicyAction,
} from './expert.js';
import { determinizeFromBelief } from './belief.js';
import { EXPERT_MODEL } from './expert-weights.js';
import { boardScore } from './v70-bots.js';
import { predictValue, forwardPolicy, stateVector, actionVector } from './v71-model.js';

const otherSide = (side) => (side === 'player' ? 'enemy' : 'player');
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function mkRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 归一化部署权重；兼容 vModel {bias,w} 与可选 MLP（policyModel.value/policy）。 */
export function loadDeployedModel() {
  const m = EXPERT_MODEL || { bias: 0, w: [] };
  const w = Array.isArray(m.w) ? m.w.slice(0, 20).map(Number) : [];
  while (w.length < 20) w.push(0);
  return {
    bias: Number(m.bias) || 0,
    w,
    baseMix: Number(m.baseMix) || 0.45,
    policyModelMlp: m.policyModel && m.policyModel.arch === 'mlp-2layer' && m.policyModel.value && m.policyModel.policy ? m.policyModel : null,
    source: 'src/v5/expert-weights.js（v6.5 部署权重，只读）',
  };
}

/** 价值头静态胜率（0~1），视角 side。 */
function modelValue(state, side, model) {
  if (state.winner === side) return 1;
  if (state.winner) return 0;
  if (model.policyModelMlp) {
    try { return predictValue(model.policyModelMlp, stateVector(state, side)); } catch (e) { /* fall through */ }
  }
  return staticWinProb(state, side, model);
}

/** 公开场面启发式价值（0~1）：boardScore 经 tanh 压缩，与 vModel 同量纲。 */
function boardValue(state, side) {
  if (state.winner === side) return 1;
  if (state.winner) return 0;
  const raw = boardScore(state, side);
  return clamp01(0.5 + 0.5 * Math.tanh(raw / 30));
}

/** 对手最佳回应（1-ply）：按公开场面启发式选对自己最有利的动作；失败则结束回合。 */
function opponentReply(state, side, rng) {
  const foe = otherSide(side);
  if (state.winner || state.active !== foe) return state;
  let acts = [];
  try { acts = enumerateActions(state, foe, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) { try { applyAction(state, foe, { type: 'end' }, null); } catch (e) { /* ignore */ } return state; }
  let best = acts.find((a) => a.type === 'end') || acts[0];
  let bestS = cheapActionScore(state, foe, best);
  for (const a of acts) {
    if (a.type === 'end') continue;
    const s = cheapActionScore(state, foe, a);
    if (s > bestS) { bestS = s; best = a; }
  }
  try { applyAction(state, foe, best, null); } catch (e) { try { applyAction(state, foe, { type: 'end' }, null); } catch (e2) { /* ignore */ } }
  return state;
}

/**
 * 单候选叶子评估：多世界确定化 + 可选对手回应（depth=2）+ 价值/场面/rollout 混合。
 * @returns {value:number, worlds:number, terminal:boolean}
 */
function evaluateCandidate(cl, side, model, opts, rng, worldSeed) {
  if (cl.winner === side) return { value: 1, worlds: opts.worlds, terminal: true };
  if (cl.winner) return { value: 0, worlds: opts.worlds, terminal: true };

  const determinize = opts.determinize === 'belief' ? determinizeFromBelief : determinizeHidden;
  let acc = 0;
  for (let w = 0; w < opts.worlds; w++) {
    const wcl = cloneState(cl);
    try { determinize(wcl, side, rng); } catch (e) { /* 采样失败退回克隆 */ }
    if (opts.depth >= 2) {
      opponentReply(wcl, side, rng);
      if (wcl.winner === side) { acc += 1; continue; }
      if (wcl.winner) { acc += 0; continue; }
    }
    const vModel = modelValue(wcl, side, model);
    const vBoard = boardValue(wcl, side);
    let vLeaf = opts.betaV * vModel + (1 - opts.betaV) * vBoard;
    if (opts.useRollout) {
      let vRoll = vLeaf;
      try {
        const roll = rolloutState(wcl, side, (worldSeed + w * 104729 + 17) >>> 0, {
          maxTurns: opts.rolloutTurns || 10, maxSteps: opts.rolloutSteps || 80, determinize: true,
        });
        vRoll = roll.win === 1 ? 1 : roll.win === 0.5 ? 0.5 : 0;
      } catch (e) { vRoll = vLeaf; }
      vLeaf = opts.rolloutWeight * vRoll + (1 - opts.rolloutWeight) * vLeaf;
    }
    acc += vLeaf;
  }
  return { value: acc / opts.worlds, worlds: opts.worlds, terminal: false };
}

/** 候选先验分（0~1 附近）：启发式先验 + 可选 MLP policy prior。 */
function candidatePrior(state, side, action, model, acts, actsFeats, rng) {
  if (model.policyModelMlp && acts.length) {
    try {
      const f = stateVector(state, side);
      const { probs } = forwardPolicy(model.policyModelMlp, f, actsFeats);
      return probs[acts.indexOf(action)] ?? 1 / acts.length;
    } catch (e) { /* fall through */ }
  }
  const h = cheapActionScore(state, side, action);
  return clamp01((h - 0.1) / 2.6);
}

/**
 * 完整强搜索。
 * @param state 局面（只读）
 * @param side 视角 'player' | 'enemy'
 * @param opts {
 *   worlds, width, depth, betaV, rolloutWeight, rolloutTurns, rolloutSteps,
 *   useRollout, useLethal, determinize('expert'|'belief'), budgetMs, maxNodes, rng, model
 * }
 */
export function strongSearch(state, side, opts = {}) {
  const t0 = Date.now();
  const cfg = {
    worlds: Math.max(1, opts.worlds ?? 1),
    width: Math.max(1, opts.width ?? 6),
    depth: Math.max(1, opts.depth ?? 2),
    betaV: opts.betaV ?? 0.6,
    rolloutWeight: opts.rolloutWeight ?? 0.35,
    rolloutTurns: opts.rolloutTurns ?? 10,
    rolloutSteps: opts.rolloutSteps ?? 80,
    useRollout: opts.useRollout === true,
    useLethal: opts.useLethal !== false,
    determinize: opts.determinize || 'expert',
    budgetMs: opts.budgetMs ?? 60,
    maxNodes: opts.maxNodes ?? 200,
    rng: opts.rng || mkRng(((state.seed || 1) + state.turn * 7919 + (state.uid || 0)) >>> 0),
  };
  const model = opts.model || loadDeployedModel();
  const empty = {
    best: { type: 'end' }, acts: [], candidates: [], value: 0.5,
    lethal: false, nodes: 0, errors: [], elapsedMs: Math.max(1, Date.now() - t0), cfg,
  };
  if (!state || state.winner || side !== state.active) return empty;

  // 1) 斩杀线优先
  if (cfg.useLethal) {
    let lethalLine = null;
    try {
      lethalLine = findLethalLine(state, side, { maxNodes: Math.min(cfg.maxNodes, 180), branch: 10, maxDepth: 4 });
    } catch (e) { lethalLine = null; }
    if (lethalLine && lethalLine.length) {
      return { ...empty, best: lethalLine[0], lethal: true, elapsedMs: Math.max(1, Date.now() - t0) };
    }
  }

  let acts = [];
  try { acts = enumerateActions(state, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return empty;

  const actsFeats = acts.map((a) => actionVector(state, side, a));
  const priors = acts.map((a) => candidatePrior(state, side, a, model, acts, actsFeats, cfg.rng));

  // 启发式主候选（quickPolicyAction），保证基线强启发式不被先验排序漏掉
  let primary = null;
  try { primary = quickPolicyAction(state, side, cfg.rng); } catch (e) { primary = null; }
  const primaryKey = primary ? JSON.stringify(primary) : null;

  // 2) 候选排序：先验降序，保留 end 基线 + top width；主候选强制纳入
  const order = acts.map((a, i) => ({ a, i, p: priors[i] })).sort((x, y) => y.p - x.p);
  const endIdx = acts.findIndex((a) => a.type === 'end');
  const ranked = order.filter((x) => x.a.type !== 'end').slice(0, cfg.width);
  if (primary && primaryKey && !ranked.some((x) => JSON.stringify(x.a) === primaryKey)) {
    const pi = acts.findIndex((a) => JSON.stringify(a) === primaryKey);
    if (pi >= 0) ranked.unshift({ a: acts[pi], i: pi, p: priors[pi] });
  }
  if (endIdx >= 0) ranked.push({ a: acts[endIdx], i: endIdx, p: priors[endIdx] });

  const worldSeed = ((state.seed || 1) * 13 + state.turn * 7919 + (state.uid || 0) * 31) >>> 0;
  const candidates = [];
  const errors = [];
  let nodes = 0;
  let best = ranked[0]?.a || { type: 'end' };
  let bestVal = -Infinity;
  for (const cand of ranked) {
    if (nodes >= cfg.maxNodes) break;
    if (Date.now() - t0 > cfg.budgetMs) break;
    let cl;
    try { cl = cloneState(state); applyAction(cl, side, cand.a, null); } catch (e) { errors.push(`${cand.a.type}: ${(e && e.message) || e}`); continue; }
    nodes += 1;
    let ev;
    try { ev = evaluateCandidate(cl, side, model, cfg, cfg.rng, worldSeed); }
    catch (e) { errors.push(`eval ${cand.a.type}: ${(e && e.message) || e}`); continue; }
    const val = ev.value + 0.02 * cand.p;
    candidates.push({ action: cand.a, prior: +cand.p.toFixed(4), value: +ev.value.toFixed(4), mixed: +val.toFixed(4), terminal: ev.terminal });
    if (val > bestVal) { bestVal = val; best = cand.a; }
  }
  if (!candidates.length) return empty;

  const vRoot = modelValue(state, side, model);
  return {
    best, acts, candidates, value: vRoot,
    lethal: false, nodes, errors, elapsedMs: Math.max(1, Date.now() - t0), cfg,
  };
}

/** 供评测/游戏端直接取动作。 */
export function chooseStrongAction(state, side, opts = {}) {
  return strongSearch(state, side, opts).best;
}

/** 预设配置（评测/消融复用）。 */
export const STRONG_PRESETS = {
  // 部署 v6.5 口径（1-ply 模型价值，弱前瞻）——基线对照
  v65: { worlds: 1, width: 4, depth: 1, betaV: 1.0, useRollout: false, useLethal: true, determinize: 'expert', budgetMs: 30, maxNodes: 60 },
  // 强搜索默认：模型+场面混合，2-ply 对手回应，保守宽度，不开随机 rollout
  strong: { worlds: 1, width: 6, depth: 2, betaV: 0.6, useRollout: false, useLethal: true, determinize: 'expert', budgetMs: 60, maxNodes: 200, rolloutTurns: 10, rolloutSteps: 80 },
  // 消融：更深/更宽/更多世界线
  deep: { worlds: 2, width: 8, depth: 2, betaV: 0.55, useRollout: false, useLethal: true, determinize: 'expert', budgetMs: 90, maxNodes: 280, rolloutTurns: 12, rolloutSteps: 100 },
  // 消融：信念后验确定化
  belief: { worlds: 2, width: 6, depth: 2, betaV: 0.6, useRollout: false, useLethal: true, determinize: 'belief', budgetMs: 60, maxNodes: 200, rolloutTurns: 10, rolloutSteps: 80 },
  // 消融：开启短 rollout（与 strong 对照 rollout 贡献）
  rollout: { worlds: 1, width: 6, depth: 1, betaV: 0.6, useRollout: true, rolloutWeight: 0.35, useLethal: true, determinize: 'expert', budgetMs: 60, maxNodes: 200, rolloutTurns: 10, rolloutSteps: 80 },
};

export default { chooseStrongAction, strongSearch, loadDeployedModel, STRONG_PRESETS };
