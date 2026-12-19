// KAMIDAI v6.7 · 两级（局部最优 vs 全局最优）AI 策略
// -----------------------------------------------------------------------------
// 架构：
//   · 局部层（local）：本回合内的即时最优解 —— 斩杀线 DFS（findLethalLine）+ 合法动作枚举，
//     用启发式交换/出牌顺序分（cheapActionScore）+ 一步后的局面评估（evalState2）打分。
//   · 全局层（global）：跨回合胜率评估 —— 价值网静态胜率（staticWinProb / modelEval）
//     + 隐藏信息确定化推演（determinizeHidden 按 deck-intel 后验采样对手未知区域，做 k 次 rollout /
//     多回合前瞻，depth 可调）+ 资源与节奏权衡（手牌/牌库/法力曲线/场面宽度）+ 下回合明面威胁与致命线估算。
//   · 融合：最终分 = (1−λ)·local + λ·global，λ = opts.globalWeight（0=纯局部，1=纯全局）。
//
// 隐藏信息协议：本模块只读公开信息 + 己方信息；对手手牌/牌库/英雄牌/奥秘身份一律不读取。
// 推演前的确定化是「信念采样」（从后验分布抽世界线），不是偷看真实手牌；采样失败自动回退到原始局面。
//
// 可复现：opts.rng 可注入确定性随机数；否则按 opts.seed（缺省由 state 派生固定种子）生成确定性 rng。
// 同一种子 → 同一动作、同一分数。本模块不修改 expert.js 的任何既有调用方行为。
import { enumerateActions, applyAction, cloneState, other } from './engine.js';
import {
  stateFeatures, evalState2, staticWinProb, modelEval, findLethalLine,
  cheapActionScore, quickPolicyAction, determinizeHidden,
} from './expert.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** 确定性伪随机数（与 expert.js / 训练脚本同构） */
function mkRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEFAULT_OPTS = Object.freeze({
  globalWeight: 0.5,   // λ：0=纯局部贪心，1=纯全局胜率
  depth: 2,            // 全局前瞻半回合数（1=动作后直接 leaf；2=含对手一次回复；3=再多一轮）
  rollouts: 2,         // 确定化世界线 / 推演条数
  candidateLimit: 6,  // 局部排序后进入全局评估的候选上限
  budgetMs: 120,      // 单步时间预算（毫秒）
  noLethalSearch: false,
  determinize: true,  // 是否对隐藏区域做信念采样（false 时只用价值网静态评估）
  valueNetMix: 0.55,   // 全局融合：价值网静态胜率 vs 推演胜率的权重
  lethalNodes: 180, lethalBranch: 10, lethalDepth: 4,
});

function seedOfState(state) {
  return ((state.seed || 1) >>> 0) ^ ((state.turn || 0) * 7919) ^ ((state.uid || 0) * 31);
}

/** 公开场面威胁（场攻 + 武器/英雄攻击）：只看场上明牌与公开武器，不读对手手牌内容 */
function publicReach(p) {
  if (!p) return 0;
  let atk = 0;
  for (const u of p.board || []) {
    if (!u || u.frozen || u.dormant) continue;
    const a = Math.max(0, u.atk || 0);
    atk += a * ((u.kw && (u.kw.windfury || u.kw.megaWindfury)) ? 2 : 1);
  }
  const heroA = Math.max(0, p.heroAtk || 0, p.weapon?.atk || 0);
  if (heroA > 0 && !(p.attacksThisTurn > 0 && !(p.extraAttacksThisTurn > 0))) atk += heroA;
  return atk;
}

/** 局部层：单动作打分（0~1）。返回克隆后的局面便于全局层复用。 */
function localScoreOf(root, side, a, model) {
  const sim = cloneState(root);
  try { applyAction(sim, side, a, null); } catch (e) { return { sim: null, local: -1e9, lethal: false }; }
  if (sim.winner === side) return { sim, local: 1, lethal: true };
  const base = cheapActionScore(root, side, a);
  const imp = evalState2(sim, side, { model }) - evalState2(root, side, { model });
  const local = clamp(0.18 + 0.32 * (base / 3) + 0.01 * imp, 0, 1);
  return { sim, local, lethal: false };
}

/** 在确定化世界线上做 depth 个半回合前瞻（双方均用快速策略落子），返回走完后的局面 */
function playLookahead(st, side, depth, rng) {
  const d = Math.max(1, depth | 0);
  let completed = 0, guard = 0;
  while (!st.winner && completed < d && guard++ < d * 8) {
    const now = st.active, t0 = st.turn;
    let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 12) {
      const a = quickPolicyAction(st, now, rng);
      if (!a || a.type === 'end') { applyAction(st, now, { type: 'end' }, null); break; }
      applyAction(st, now, a, null);
    }
    if (!st.winner && st.active === now && st.turn === t0) {
      try { applyAction(st, now, { type: 'end' }, null); } catch (e) { /* 忽略 */ }
    }
    completed += 1;
  }
  return st;
}

/** 叶子价值：终局直接给 1 / 0.5 / 0；否则价值网静态胜率 */
function leafValue(st, side, model) {
  if (st.winner === side) return 1;
  if (st.winner === 'draw') return 0.5;
  if (st.winner) return 0;
  return staticWinProb(st, side, model);
}

/**
 * 全局层：对「动作执行后的局面 sim」做跨回合胜率评估。
 *  · valueNet：价值网静态胜率（公开信息 + 己方信息）
 *  · rollWin：k 条确定化世界线推演的平均胜率（信念采样，不偷看真实手牌）
 *  · 资源/节奏：手牌/牌库/法力曲线/场面宽度差量的小幅修正
 *  · 威胁/致命线：对手明面场攻逼近我方英雄有效生命时扣胜率；我方场攻逼近对方英雄时加胜率
 */
function globalEval(sim, root, side, model, o, rngBase, candIdx) {
  const t0 = Date.now();
  const valueNet = staticWinProb(sim, side, model);
  const n = Math.max(0, o.rollouts | 0);
  let rollWin = 0;
  for (let r = 0; r < n; r++) {
    const w = cloneState(sim);
    if (o.determinize !== false) {
      try {
        determinizeHidden(w, side, mkRng((rngBase ^ (candIdx * 104729) ^ (r * 104729 + 17)) >>> 0));
      } catch (e) { /* 采样失败回退原始局面，保证不中断 */ }
    }
    playLookahead(w, side, o.depth, mkRng((rngBase ^ 0x51F1 ^ (candIdx * 7919) ^ (r * 31)) >>> 0));
    rollWin += leafValue(w, side, model);
  }
  rollWin = n ? rollWin / n : valueNet;

  const mix = Number.isFinite(o.valueNetMix) ? o.valueNetMix : 0.55;
  let global = n ? mix * valueNet + (1 - mix) * rollWin : valueNet;

  // 资源与节奏权衡（来自 20 维公开特征：手牌量/手牌质量/法力/牌库/宽度）
  const f = stateFeatures(root, side);
  const rhythm = clamp(0.15 * (f[4] || 0) + 0.1 * (f[3] || 0) + 0.08 * (f[2] || 0) + 0.06 * (f[6] || 0) + 0.06 * (f[19] || 0), -0.2, 0.2);
  global += rhythm * 0.15;

  // 下回合明面威胁 / 我方致命线估算（公开场面）
  const me = root.players[side], foe = root.players[other(side)];
  const mh = Math.max(0, me.hp || 0) + (me.armor || 0);
  const fh = Math.max(0, foe.hp || 0) + (foe.armor || 0);
  const foeReach = publicReach(foe), myReach = publicReach(me);
  if (foeReach >= mh) global -= 0.06;
  if (myReach >= fh) global += 0.04;

  global = clamp(global, 0.01, 0.99);
  return { valueNet, rollWin, global, samples: n, elapsedMs: Date.now() - t0 };
}

function reasonOf(c, lambda) {
  if (c.lethal) return '本回合确定斩杀线，优先执行';
  const bits = [];
  if (lambda < 0.25) bits.push('局部交换/出牌顺序最优');
  if (c.global >= 0.55) bits.push('全局推演占优');
  if (c.global <= 0.35) bits.push('全局偏弱，谨慎选择');
  if (c.foeThreat) bits.push('对手明面威胁高，偏防守');
  return bits.join(' · ') || '综合局部与全局评估';
}

/**
 * 两级决策主入口。
 * @param {object} state 引擎局面
 * @param {'player'|'enemy'} side 决策方
 * @param {object} opts { globalWeight, depth, rollouts, candidateLimit, budgetMs, seed, rng, model, determinize, noLethalSearch }
 * @returns {{ action, score, localScore, globalScore, winrate, candidates: [{action,score,local,global,winrate,reason}], debug }}
 */
export function twoLevelChooseAction(state, side = 'player', opts = {}) {
  const o = { ...DEFAULT_OPTS, ...opts };
  const t0 = Date.now();
  const model = o.model || null;
  const rngBase = (o.seed ?? seedOfState(state)) >>> 0;
  const rng = o.rng || mkRng(rngBase);

  const debugBase = {
    depth: o.depth, rollouts: o.rollouts, candidateCount: 0,
    elapsedMs: 0, determinized: o.determinize !== false, seed: rngBase,
    globalWeight: clamp(Number(o.globalWeight), 0, 1), lethal: false,
  };

  if (!state || state.winner || side !== state.active) {
    const wr = state ? staticWinProb(state, side, model) : 0.5;
    return { action: { type: 'end' }, score: 0.15, localScore: 0.15, globalScore: wr, winrate: wr, candidates: [], debug: { ...debugBase, elapsedMs: Date.now() - t0 } };
  }

  // 1) 本回合确定斩杀线：优先执行（局部层最高优先级）
  if (!o.noLethalSearch) {
    let line = null;
    try {
      line = findLethalLine(state, side, { maxNodes: o.lethalNodes, branch: o.lethalBranch, maxDepth: o.lethalDepth });
    } catch (e) { line = null; }
    if (line && line.length) {
      const a = line[0];
      return {
        action: a, score: 1, localScore: 1, globalScore: 1, winrate: 1,
        candidates: [{ action: a, score: 1, local: 1, global: 1, winrate: 1, reason: '本回合确定斩杀线，优先执行' }],
        debug: { ...debugBase, elapsedMs: Date.now() - t0, lethal: true, lineLen: line.length },
      };
    }
  }

  const acts = enumerateActions(state, side, { positions: false });

  // 结束回合基线
  const endSim = cloneState(state);
  try { applyAction(endSim, side, { type: 'end' }, null); } catch (e) { /* 忽略 */ }
  const endG = globalEval(endSim, state, side, model, o, rngBase, -1);
  const cands = [{ action: { type: 'end' }, local: 0.15, sim: endSim, lethal: false, ...endG }];

  // 2) 局部层枚举打分
  for (const a of acts) {
    if (a.type === 'end') continue;
    const l = localScoreOf(state, side, a, model);
    if (l.sim === null) continue;
    const g = globalEval(l.sim, state, side, model, o, rngBase, cands.length);
    cands.push({ action: a, local: l.local, sim: l.sim, lethal: l.lethal, ...g });
    if (Date.now() - t0 > o.budgetMs && cands.length >= 2) break; // 时间预算保护
  }

  // 3) 局部排序后取候选上限，进入全局融合
  cands.sort((x, y) => y.local - x.local);
  const pool = cands.slice(0, Math.max(1, o.candidateLimit | 0));

  const lambda = clamp(Number(o.globalWeight), 0, 1);
  for (const c of pool) {
    const me = state.players[side], foe = state.players[other(side)];
    c.foeThreat = publicReach(foe) >= Math.max(0, me.hp || 0) + (me.armor || 0);
    c.score = (1 - lambda) * c.local + lambda * c.global;
    c.winrate = c.global;
  }
  pool.sort((x, y) => y.score - x.score);
  const best = pool[0];

  const candidates = pool.map((c) => ({
    action: c.action,
    score: +c.score.toFixed(4),
    local: +c.local.toFixed(4),
    global: +c.global.toFixed(4),
    winrate: +c.global.toFixed(3),
    reason: reasonOf(c, lambda),
  }));

  return {
    action: best.action,
    score: +best.score.toFixed(4),
    localScore: +best.local.toFixed(4),
    globalScore: +best.global.toFixed(4),
    winrate: +best.global.toFixed(3),
    candidates,
    debug: { ...debugBase, elapsedMs: Date.now() - t0, candidateCount: pool.length },
  };
}

/** 仅返回动作的策略适配（供训练 / 对局脚本直接调用） */
export function twoLevelPolicyAction(state, side = 'player', opts = {}) {
  return twoLevelChooseAction(state, side, opts).action;
}

export default { twoLevelChooseAction, twoLevelPolicyAction };
