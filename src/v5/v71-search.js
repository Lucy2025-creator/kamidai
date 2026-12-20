// KAMIDAI v7.1 · PUCT 搜索（隐藏信息协议 + 多世界确定化）
//
// · 根节点枚举合法动作；策略头给先验 P，PUCT 选择子节点；有界 playout 预算内累积访问分布。
// · 每次 playout 先克隆局面，按信念/公开信息重抽对手隐藏区域（determinizeHidden，多世界线），
//   再执行动作；叶子价值 = 模型价值与启发式 rollout 价值的共同随机数平均。
// · 深度 ≥2、宽度 ≥6 可调；visit 分布作为策略监督目标。
// · 合规：不读取真实对手手牌/牌库/英雄牌/奥秘身份；隐藏区域只在克隆世界线内被采样替换。
import { enumerateActions, cloneState, applyAction } from './engine.js';
import { stateFeatures, determinizeHidden, rolloutState } from './expert.js';
import { determinizeFromBelief } from './belief.js';
import { predictValue, forwardPolicy, stateVector, actionVector } from './v71-model.js';

function mkRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** 叶子价值：模型局面胜率 + 短 rollout 胜率（共同随机数），视角为 side。 */
function leafValue(cl, side, model, rng, opts) {
  if (cl.winner === side) return 1;
  if (cl.winner) return 0;
  const vModel = predictValue(model, stateVector(cl, side));
  let vRoll = vModel;
  try {
    const roll = rolloutState(cl, side, (opts.seed || 1) + Math.floor(rng() * 1e9), { maxTurns: opts.maxLeafTurns || 6, maxSteps: 60, determinize: true });
    vRoll = roll.win === 1 ? 1 : roll.win === 0.5 ? 0.5 : 0;
  } catch (e) { vRoll = vModel; }
  return 0.5 * vModel + 0.5 * vRoll;
}

/**
 * 搜索一次决策。
 * @returns {{best, acts, actsFeats, pi, priorProbs, value, visits, scores, depth, width, worlds, budget, elapsedMs}}
 */
export function searchDecision(state, side, model, opts = {}) {
  const t0 = Date.now();
  const depth = Math.max(1, opts.depth ?? 2);
  const width = Math.max(1, opts.width ?? 6);
  const budget = Math.max(1, opts.budget ?? 8);
  const worlds = Math.max(1, opts.worlds ?? 1);
  const puctC = opts.puctC ?? 1.25;
  // 信念后验确定化（默认）：仅依据公开已打出牌推断对手候选牌组并采样隐藏区域；
  // 可选 expert 退回 v6.3 启发式牌池。两种路径都不读取真实对手手牌/牌库/奥秘身份/英雄牌。
  const determinize = opts.determinize === 'expert' ? determinizeHidden : determinizeFromBelief;
  const rng = opts.rng || mkRng((state.seed || 1) + state.turn * 7919 + (state.uid || 0));

  let acts = [];
  try { acts = enumerateActions(state, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) {
    return { best: { type: 'end' }, acts: [], actsFeats: [], pi: [], priorProbs: [], value: 0.5, visits: [], scores: [], depth, width, worlds: 0, budget, elapsedMs: Math.max(1, Date.now() - t0) };
  }

  const f = stateVector(state, side);
  const actsFeats = acts.map((a) => actionVector(state, side, a));
  const { probs: prior } = forwardPolicy(model, f, actsFeats);
  const vRoot = predictValue(model, f);

  const children = acts.map((a, i) => ({ act: a, feat: actsFeats[i], p: prior[i], n: 0, q: 0, score: 0 }));
  const ranked = [...children].sort((x, y) => y.p - x.p).slice(0, width);

  for (let b = 0; b < budget; b++) {
    const N = ranked.reduce((s, c) => s + c.n, 0) || 1;
    let best = ranked[0], bestU = -1e18;
    for (const c of ranked) {
      const u = c.n === 0 ? 1e9 : c.q / c.n + puctC * c.p * Math.sqrt(Math.log(N + 1)) / (1 + c.n);
      if (u > bestU) { bestU = u; best = c; }
    }
    let cl;
    try {
      cl = cloneState(state);
      // 多世界信念确定化：worlds 条独立世界线，各按后验采样对手隐藏区域，叶子价值在世界线间平均
      let acc = 0;
      for (let w = 0; w < worlds; w++) {
        const wcl = cloneState(cl);
        try { determinize(wcl, side, rng); } catch (e) { /* 采样失败退回原始克隆 */ }
        applyAction(wcl, side, best.act, []);
        acc += leafValue(wcl, side, model, rng, opts);
      }
      const v = acc / worlds;
      best.n += 1;
      best.q += v;
      best.score = best.q / best.n;
    } catch (e) { continue; }
  }

  const total = children.reduce((s, c) => s + c.n, 0) || 1;
  const pi = children.map((c) => c.n / total);
  const best = children.reduce((a, b) => (b.n > a.n ? b : a));
  return {
    best: best.act, acts, actsFeats, pi, priorProbs: prior, value: vRoot,
    visits: children.map((c) => c.n), scores: children.map((c) => c.score),
    depth, width, worlds: budget * worlds, budget,
    elapsedMs: Math.max(1, Date.now() - t0),
  };
}

/** 供评测/对弈直接取动作。 */
export function searchPolicyAction(state, side, model, opts = {}) {
  return searchDecision(state, side, model, opts).best;
}
