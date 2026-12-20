// KAMIDAI v7.4 · on-policy 在线闭环共享运行时（零第三方依赖）
//
// 被 scripts/v74-policy-live.mjs（小实验）与 scripts/v74-solo-onpolicy.mjs（产线编排）复用：
//   · SoloStone/HsSim 逐步 oracle 桥接驱动（真实引擎；不可用时回退 JS 引擎并显式标注）
//   · 观测/动作特征、对手课程 bot、Dirichlet 噪声/温度采样、塑形奖励、优先回放
//   · 事件/状态/曲线落盘、GPU 探测、Wilson CI、reanalysis 权重热加载
//
// 隐藏信息合规：特征只读公开观测 + 己方手牌；对手侧仅张数/明面场面；不读 truth。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import * as P from '../src/v5/v74-policy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const DECKS = [
  'mage', 'warrior', 'priest', 'mage-frost', 'warrior-control',
  'priest-combo', 'paladin', 'paladin-control',
  'proof-mage', 'proof-warrior',
  'core-2026-1', 'core-2026-2', 'core-2026-3', 'core-2026-4',
  'core-reprints-1', 'core-reprints-2',
  'standard-spike1-druid', 'standard-batch-1-1', 'standard-batch-1-2',
  'pool-pilot-paladin-v1', 'pool-pilot-mage-v1',
  'death-knight-v1-rainbow', 'death-knight-v1-frost', 'death-knight-v1-unholy',
];

// ---------------- 确定性 PRNG ----------------

export function mkRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (s >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------- SoloStone 引擎解析 ----------------

export function resolveEngine() {
  const candidates = [
    ['.tmp/hssim-v73/bin/Release/net10.0/HsSim.exe', 'v73-persist'],
    ['third_party/SoloStone/sim/HsSim/bin/Release/net10.0/HsSim.exe', 'v74-local-hssim'],
    ['.tmp/hssim-opt/bin/Release/net10.0/HsSim.exe', 'v72-opt'],
    ['.tmp/hssim/bin/Release/net10.0/HsSim.exe', 'v71-hidden'],
  ];
  for (const [rel, tag] of candidates) {
    const exe = path.join(ROOT, rel);
    if (fs.existsSync(exe)) return { exe, tag, available: true, engine: 'solostone' };
  }
  return { exe: null, tag: 'js-engine-fallback', available: false, engine: 'js-engine' };
}

// ---------------- 特征 / 动作 ----------------

export function stateFeaturesFromObs(obs, side) { return P.stateFeaturesFromObs(obs, side); }
export function actionFeatures(act) { return P.actionFeatures(act); }

// ---------------- 对手课程 bot（基于 HsSim legal 列表） ----------------

function actionRank(a) {
  const t = String(a?.type || '');
  if (t === 'PLAY_CARD') return 3;
  if (t === 'MINION_ATTACK') return 2;
  if (t === 'HERO_POWER') return 1;
  if (t === 'END_TURN') return 0;
  return 0;
}

function botScore(a, obs, side, rng) {
  let s = actionRank(a) * 10;
  const t = String(a?.type || '');
  if (t === 'PLAY_CARD') {
    const cost = Number(a?.sourceId ? 0 : 0);
    // 手牌对象在 obs.self.hand；按 sourceId 回查费用/身材
    const hand = (obs?.self?.hand || []).find((h) => h.id === a.sourceId);
    if (hand) {
      s += Math.min(6, Number(hand.cost) || 0);
      if (String(hand.type) === 'MINION') s += 3;
      s += ((Number(hand.atk) || 0) + (Number(hand.health) || 0)) * 0.6;
    }
    if (String(a.targetId || '').startsWith('HERO')) s += 2;
  }
  if (t === 'MINION_ATTACK') s += 2;
  return s + rng() * 0.5;
}

/** 对手策略选择合法动作索引。random/greedy/score/mcts 课程；mcts 在 HsSim 桥接下回退贪心+小扰动。 */
export function botPick(legal, botName, obs, side, rng) {
  if (!legal.length) return 0;
  if (botName === 'random') return Math.floor(rng() * legal.length);
  if (botName === 'greedy' || botName === 'mcts') {
    let best = 0, bs = -1e18;
    for (let i = 0; i < legal.length; i++) {
      const s = botScore(legal[i], obs, side, rng);
      if (s > bs) { bs = s; best = i; }
    }
    return best;
  }
  // score：手牌/场面价值 + 动作偏好（与 HsBench BoardEval 同量纲的轻量近似）
  const me = obs?.self || {}, foe = obs?.opponent || {};
  const boardVal = (b) => (b || []).reduce((a, u) => a + (u.atk || 0) * 2 + (u.hp || 0) * 1.7, 0);
  const tempo = (me.mana || 0) * 0.15 + boardVal(me.board) - boardVal(foe.board) * 0.8;
  let best = 0, bs = -1e18;
  for (let i = 0; i < legal.length; i++) {
    const s = botScore(legal[i], obs, side, rng) + tempo * 0.2;
    if (s > bs) { bs = s; best = i; }
  }
  return best;
}

// ---------------- 采样（温度 + Dirichlet 噪声） ----------------

export function dirichlet(rng, alpha, k) {
  const g = [];
  for (let i = 0; i < k; i++) g.push(Math.max(1e-6, Math.exp(Math.log(rng() + 1e-9) / alpha)));
  const z = g.reduce((a, b) => a + b, 0);
  return g.map((x) => x / z);
}

/**
 * 按策略概率采样合法动作。
 * temperature>1 更平滑；dirichletEps>0 时与 Dirichlet(α) 混合以鼓励探索。
 * 返回 {index, probs}（probs 为施加温度/噪声后的最终分布）。
 */
export function sampleAction(probs, rng, opts = {}) {
  const T = opts.temperature ?? 1.0;
  const eps = opts.dirichletEps ?? 0.0;
  const alpha = opts.dirichletAlpha ?? 0.3;
  const k = probs.length;
  let p = probs.map((x) => Math.pow(Math.max(1e-9, x), 1 / T));
  let z = p.reduce((a, b) => a + b, 0) || 1;
  p = p.map((x) => x / z);
  if (eps > 0 && k > 1) {
    const d = dirichlet(rng, alpha, k);
    p = p.map((x, i) => (1 - eps) * x + eps * d[i]);
    z = p.reduce((a, b) => a + b, 0) || 1;
    p = p.map((x) => x / z);
  }
  let r = rng(), acc = 0;
  for (let i = 0; i < k; i++) { acc += p[i]; if (r <= acc) return { index: i, probs: p }; }
  return { index: k - 1, probs: p };
}

// ---------------- 塑形奖励 ----------------

function boardValue(b) {
  return (b || []).reduce((a, u) => a + (u.atk || 0) * 2 + (u.hp || 0) * 1.7, 0);
}

/**
 * 局级塑形：相对开局的场面/血量/手牌差与节奏项，归一到 [-1,1]。
 * 返回 {reward, detail:{boardHp, cardDiff, tempo}}。
 */
export function shapingForTrajectory(traj, winner) {
  const first = traj[0]?.obs || null;
  const last = traj[traj.length - 1]?.obs || null;
  const diff = (k) => (last?.self?.[k] || 0) - (first?.self?.[k] || 0);
  const boardHp = (boardValue(last?.self?.board) + (last?.self?.hp || 0)) - (boardValue(first?.self?.board) + (first?.self?.hp || 0));
  const cardDiff = ((last?.self?.handCount || 0) - (first?.self?.handCount || 0));
  const tempo = (last?.self?.mana || 0) - (first?.self?.mana || 0);
  const detail = {
    boardHp: Math.max(-1, Math.min(1, boardHp / 12)),
    cardDiff: Math.max(-1, Math.min(1, cardDiff / 5)),
    tempo: Math.max(-1, Math.min(1, tempo / 8)),
  };
  const reward = 0.5 * detail.boardHp + 0.25 * detail.cardDiff + 0.25 * detail.tempo;
  return { reward: Math.max(-1, Math.min(1, reward)), detail };
}

// ---------------- 优先回放缓冲 ----------------

export class ReplayBuffer {
  constructor(capacity = 20000) { this.capacity = capacity; this.items = []; }
  push(sample) {
    this.items.push({ ...sample, priority: Math.max(0.01, Math.abs(sample.advantage || 0)) });
    while (this.items.length > this.capacity) this.items.shift();
  }
  get size() { return this.items.length; }
  sample(n) {
    if (!this.items.length) return [];
    const total = this.items.reduce((a, x) => a + x.priority, 0);
    const out = [];
    for (let i = 0; i < n; i++) {
      let r = Math.random() * total;
      let picked = this.items[this.items.length - 1];
      for (const x of this.items) { r -= x.priority; if (r <= 0) { picked = x; break; } }
      out.push(picked);
    }
    return out;
  }
}

// ---------------- 统计 ----------------

export function wilsonCI(wins, n, z = 1.96) {
  if (!n) return { low: 0, high: 0, winrate: 0 };
  const p = wins / n;
  const den = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / den;
  const half = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / den;
  return { winrate: +p.toFixed(4), low: +Math.max(0, center - half).toFixed(4), high: +Math.min(1, center + half).toFixed(4), n, wins };
}

// ---------------- 落盘工具 ----------------

export function atomicWrite(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

export function appendJsonl(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(rec) + '\n');
}

// ---------------- GPU 探测 ----------------

let gpuCache = null;
export function probeGpu(pythonExe) {
  if (gpuCache) return gpuCache;
  const info = { enabled: false, device: 'cpu(js)', backend: 'pure-js-mlp', cudaAvailable: false, note: '未探测到可用 torch/CUDA；策略-价值网络在 JS 侧前向与反传。', probedAt: new Date().toISOString() };
  const py = pythonExe || process.env.PYTHON_EXE;
  if (!py || !fs.existsSync(py)) { gpuCache = info; return info; }
  try {
    const out = spawnSync(py, ['-c', 'import torch,sys; print(torch.__version__, torch.cuda.is_available())'], { encoding: 'utf8', timeout: 8000 });
    const line = (out.stdout || '').trim();
    const [ver, cuda] = line.split(/\s+/);
    if (cuda === 'True') {
      info.enabled = true; info.cudaAvailable = true; info.device = 'cuda'; info.backend = `torch ${ver}`;
      info.note = 'CUDA 可用；生产可挂 torch 攒批 policy server（见 docs/v74-policy-live.md 扩容节）。';
    } else {
      info.note = `torch ${ver} CPU-only；JS 侧前向/反传。`;
    }
  } catch (e) {
    info.note = `torch 不可导入（${String(e.message || e).slice(0, 80)}）；JS 侧前向/反传。`;
  }
  gpuCache = info;
  return info;
}

import { spawnSync } from 'node:child_process';

// ---------------- reanalysis 权重热加载 ----------------

/** 自动检测 training/v74/reanalysis/weights-round*.json，返回最新权重候选与元信息。 */
export function detectReanalysisWeights(reanalysisDir) {
  const dir = reanalysisDir || path.join(ROOT, 'training', 'v74', 'reanalysis');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^weights-round.*\.json$/.test(f)).sort();
  if (!files.length) return null;
  const latest = files[files.length - 1];
  const full = path.join(dir, latest);
  try {
    const cand = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (!cand || (!cand.vModel && !cand.policyModel)) return null;
    return { file: path.relative(ROOT, full), round: latest, candidate: cand, mtime: fs.statSync(full).mtimeMs };
  } catch { return null; }
}

/** 伪局面构造（导出供泄漏测试）；对手手牌仅保留公开张数，内容置空。 */
export function obsToPseudoStateSafe(obs, side) { return P.obsToPseudoState(obs, side); }

// ---------------- 事件 schema ----------------

export const EVENT_SCHEMA_VERSION = 'v7.4-onpolicy-1';

export function makeEvent(fields) {
  return {
    schema: EVENT_SCHEMA_VERSION,
    gameId: fields.gameId,
    ts: fields.ts || new Date().toISOString(),
    episode: fields.episode,
    opponent: fields.opponent,
    winner: fields.winner,
    reward: fields.reward,
    shaping: fields.shaping,
    rollingWinrate100: fields.rollingWinrate100,
    entropy: fields.entropy,
    policyLoss: fields.policyLoss,
    valueLoss: fields.valueLoss,
    evalScore: fields.evalScore ?? null,
    evalDelta: fields.evalDelta ?? null,
    weightsVersion: fields.weightsVersion,
    elapsedMs: fields.elapsedMs,
    // 补充可复核字段
    kl: fields.kl ?? null,
    decisions: fields.decisions ?? 0,
    advantage: fields.advantage ?? null,
    engine: fields.engine,
    reanalysis: fields.reanalysis ?? null,
  };
}
