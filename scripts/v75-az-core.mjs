// KAMIDAI v7.5 · League / PFSP + AlphaZero(Gumbel) 式接口骨架（零依赖 JS）
//
// 实现要素（接口完整可调用；搜索深度/世界线为骨架参数，默认小样本可跑）：
//   · PUCT 选择（UCB1 + 先验 P）
//   · 信念多世界确定化（determinization worlds）
//   · visit 分布目标（温度 T 下按访问次数归一）
//   · 终局奖励 + 局内塑形价值
//   · KL 锚定（对参考策略的 KL 惩罚）
//   · 温度退火（线性/对数 schedule）
//   · Dirichlet 根节点噪声
//   · League 快照池 + PFSP 优先采样（历史对手覆盖不足者加权）
//   · 对手课程（HP / lookahead / uct-strong / score / mcts / 历史快照；random=0）
//
// 说明：本文件为算法接口骨架，单测见 scripts/v75-eval-test.mjs；不触碰 src/ 与 v74 链路。

import { mkRng } from './v75-common.mjs';

// ---------------------------------------------------------------- Dirichlet 噪声

/** Dirichlet(alpha) 采样 k 维，返回归一化概率向量。 */
export function dirichletNoise(rng, alpha, k) {
  if (k <= 0) return [];
  const raw = [];
  let sum = 0;
  for (let i = 0; i < k; i++) {
    // Gamma(alpha, 1) via Marsaglia-Tsang（alpha 较小路径）；骨架口径足够。
    const g = gammaSample(rng, alpha);
    raw.push(g); sum += g;
  }
  return raw.map((x) => (sum > 0 ? x / sum : 1 / k));
}

function gammaSample(rng, alpha) {
  if (alpha < 1) return gammaSample(rng, alpha + 1) * Math.pow(rng(), 1 / alpha);
  const d = alpha - 1 / 3, c = 1 / Math.sqrt(9 * d);
  let v = 0;
  do {
    let x;
    do { x = gaussian(rng); } while (1 + c * x <= 0);
    v = Math.pow(1 + c * x, 3);
  } while (rng() > v * Math.exp(-d + d * v - d * Math.log(v)));
  return d * v;
}

function gaussian(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---------------------------------------------------------------- PUCT 节点

export class PUCTNode {
  constructor({ parent = null, action = null, prior = 0 } = {}) {
    this.parent = parent;
    this.action = action;
    this.prior = prior;
    this.visits = 0;
    this.valueSum = 0;
    this.children = [];
    this.expanded = false;
  }
  get q() { return this.visits > 0 ? this.valueSum / this.visits : 0; }
  get isLeaf() { return this.children.length === 0; }

  /** PUCT 分数：Q + cPuct · P · sqrt(N_parent)/(1+N)。 */
  score(cPuct, parentVisits) {
    const explore = cPuct * this.prior * Math.sqrt(Math.max(0, parentVisits)) / (1 + this.visits);
    return this.q + explore;
  }

  bestChild(cPuct) {
    if (!this.children.length) return null;
    let best = this.children[0], bs = -Infinity;
    for (const c of this.children) {
      const s = c.score(cPuct, this.visits);
      if (s > bs) { bs = s; best = c; }
    }
    return best;
  }

  expand(priors, actions, opts = {}) {
    const { dirichletEps = 0, dirichletAlpha = 0.3, rng = Math.random } = opts;
    let noisy = priors;
    if (dirichletEps > 0 && priors.length > 1) {
      const d = dirichletNoise(rng, dirichletAlpha, priors.length);
      noisy = priors.map((p, i) => (1 - dirichletEps) * p + dirichletEps * d[i]);
    }
    for (let i = 0; i < actions.length; i++) {
      this.children.push(new PUCTNode({ parent: this, action: actions[i], prior: noisy[i] || 0 }));
    }
    this.expanded = true;
  }

  backprop(value) {
    let node = this;
    let v = value;
    while (node) {
      node.visits += 1;
      node.valueSum += v;
      v = -v; // 零和交替
      node = node.parent;
    }
  }
}

// ---------------------------------------------------------------- 搜索（AZ 式骨架）

/**
 * 单次 PUCT 搜索。
 * @param {object} rootState 伪状态（骨架不解析具体字段；policyFn/valueFn 适配）
 * @param {object} fns { policy(state, legal) => {priors, actions}, value(state) => number, determinize(state, world) => state }
 * @param {object} opts { iterations, worlds, cPuct, dirichletEps, dirichletAlpha, temperature, seed }
 */
export function puctSearch(rootState, fns, opts = {}) {
  const iterations = opts.iterations || 32;
  const worlds = Math.max(1, opts.worlds || 1);
  const cPuct = opts.cPuct ?? 1.25;
  const rng = mkRng(opts.seed || 1);
  const root = new PUCTNode({ prior: 1 });

  for (let it = 0; it < iterations; it++) {
    // 信念多世界确定化：每若干次迭代换一个世界线评估叶子。
    const world = it % worlds;
    let state = fns.determinize ? fns.determinize(rootState, world, rng) : rootState;
    let node = root;

    while (!node.isLeaf && node.expanded) {
      node = node.bestChild(cPuct);
      if (fns.applyAction) state = fns.applyAction(state, node.action);
    }

    const pol = fns.policy(state, node.action == null ? null : node.action, rng);
    if (!node.expanded && pol && pol.actions && pol.actions.length) {
      node.expand(pol.priors, pol.actions, { rng, dirichletEps: opts.dirichletEps ?? 0.25, dirichletAlpha: opts.dirichletAlpha ?? 0.3 });
    }
    const value = fns.value(state, world, rng);
    node.backprop(value);
  }

  const distribution = visitDistribution(root, opts.temperature ?? 1);
  return { root, distribution, visits: root.visits };
}

/** 访问次数 → 温度归一化概率分布（T→0 取 argmax；T→∞ 均匀）。 */
export function visitDistribution(node, temperature = 1) {
  const children = node.children;
  if (!children.length) return { probs: [], actions: [] };
  const t = Math.max(1e-3, temperature);
  const raw = children.map((c) => Math.pow(c.visits, 1 / t));
  const sum = raw.reduce((s, x) => s + x, 0);
  if (sum <= 0) {
    const u = 1 / children.length;
    return { probs: children.map(() => u), actions: children.map((c) => c.action), visits: children.map((c) => c.visits) };
  }
  return { probs: raw.map((x) => x / sum), actions: children.map((c) => c.action), visits: children.map((c) => c.visits) };
}

// ---------------------------------------------------------------- 价值 / 奖励

/** 终局奖励（零和视角）：胜 +1，负 -1，平 0。 */
export function terminalReward(winner, side) {
  if (winner === 'draw' || winner == null) return 0;
  return winner === side ? 1 : -1;
}

/**
 * 局内塑形价值（骨架启发式）：场面随从数差 + 血量差，裁剪到 [-1,1]。
 * 真实实现由引擎状态特征替换；此处给出可单测的口径。
 */
export function shapedValue(state, side, opts = {}) {
  const wBoard = opts.wBoard ?? 0.5, wHp = opts.wHp ?? 0.3;
  const boardDiff = (state?.[side]?.boardCount ?? 0) - (state?.[other(side)]?.boardCount ?? 0);
  const hpDiff = (state?.[side]?.hp ?? 0) - (state?.[other(side)]?.hp ?? 0);
  const v = wBoard * Math.tanh(boardDiff / 4) + wHp * Math.tanh(hpDiff / 20);
  return Math.max(-1, Math.min(1, v));
}

function other(side) { return side === 'player' ? 'enemy' : 'player'; }

// ---------------------------------------------------------------- KL 锚定

/** KL(pi || piRef) = Σ pi · log(pi/piRef)，0·log0=0；截断防 log(0)。 */
export function klAnchor(pi, piRef, eps = 1e-8) {
  const n = Math.min(pi.length, piRef.length);
  let kl = 0;
  for (let i = 0; i < n; i++) {
    const p = Math.max(eps, pi[i]);
    const q = Math.max(eps, piRef[i]);
    kl += p * Math.log(p / q);
  }
  return kl;
}

// ---------------------------------------------------------------- 温度退火

/**
 * 温度退火：在 [t0, t1] 回合区间内从 T0 线性降到 T1；区间外取端点值。
 * 也可用 log 退火：mode='log'。
 */
export function annealTemp(t, t0, t1, T0, T1, mode = 'linear') {
  if (t <= t0) return T0;
  if (t >= t1) return T1;
  const frac = (t - t0) / (t1 - t0);
  if (mode === 'log') {
    return Math.exp(Math.log(T0) + frac * (Math.log(T1) - Math.log(T0)));
  }
  return T0 + frac * (T1 - T0);
}

// ---------------------------------------------------------------- League / PFSP 池

/**
 * League 快照池 + PFSP 采样：
 *   · 每个对手记录 usage（被选用次数）、recentScore（近期对局均分）
 *   · PFSP 权重 ∝ 1/(1+usage)，并对长期未击败的对手略加权；保证历史快照可被回放。
 */
export class LeaguePool {
  constructor({ maxSize = 8, seed = 1 } = {}) {
    this.maxSize = maxSize;
    this.rng = mkRng(seed);
    this.snapshots = []; // {id, model, usage, recentScore, wins, games, addedAt}
  }

  add(id, model, meta = {}) {
    const existing = this.snapshots.find((s) => s.id === id);
    if (existing) { existing.model = model; existing.meta = meta; return; }
    this.snapshots.push({ id, model, usage: 0, recentScore: 0, wins: 0, games: 0, addedAt: Date.now(), meta });
    if (this.snapshots.length > this.maxSize) this.snapshots.shift();
  }

  record(id, score) {
    const s = this.snapshots.find((x) => x.id === id);
    if (!s) return;
    s.games++; s.wins += score > 0.5 ? 1 : 0;
    s.recentScore = s.recentScore * 0.9 + score * 0.1;
  }

  weights() {
    return this.snapshots.map((s) => {
      const pfsp = 1 / (1 + s.usage);
      const underrated = s.recentScore < 0.5 ? 1.15 : 1;
      return pfsp * underrated;
    });
  }

  sample() {
    if (!this.snapshots.length) return null;
    const w = this.weights();
    const sum = w.reduce((a, b) => a + b, 0) || 1;
    let r = this.rng() * sum;
    for (let i = 0; i < this.snapshots.length; i++) {
      r -= w[i];
      if (r <= 0) { this.snapshots[i].usage++; return this.snapshots[i]; }
    }
    const last = this.snapshots.at(-1);
    last.usage++;
    return last;
  }

  list() { return this.snapshots.map((s) => ({ id: s.id, usage: s.usage, games: s.games, recentScore: +s.recentScore.toFixed(4) })); }
}

// ---------------------------------------------------------------- 对手课程

/** 课程分层（由强到弱排列；random=0，不进入课程）。 */
export const CURRICULUM_TIERS = [
  { tier: 'hp-bridge', opponents: ['lookahead'], weight: 0.2 },
  { tier: 'strong-search', opponents: ['uct-strong'], weight: 0.2 },
  { tier: 'heuristic', opponents: ['score'], weight: 0.2 },
  { tier: 'mcts', opponents: ['mcts'], weight: 0.15 },
  { tier: 'league-history', opponents: ['league'], weight: 0.25 },
];

/** 按课程配比抽对手；course 可覆盖默认权重。random 恒为 0。 */
export function pickCurriculum(course, rng, league) {
  const tiers = CURRICULUM_TIERS.map((t) => ({ ...t, weight: course?.[t.tier] ?? t.weight }));
  const sum = tiers.reduce((s, t) => s + t.weight, 0) || 1;
  let r = rng() * sum;
  for (const t of tiers) {
    r -= t.weight;
    if (r <= 0) {
      if (t.opponents.includes('league')) {
        const snap = league?.sample();
        return snap ? { tier: t.tier, opponent: snap.id, snapshot: snap } : { tier: t.tier, opponent: 'uct-strong' };
      }
      return { tier: t.tier, opponent: t.opponents[0] };
    }
  }
  return { tier: 'heuristic', opponent: 'score' };
}
