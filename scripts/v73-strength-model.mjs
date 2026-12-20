// KAMIDAI v73 · 强度聚合 / Bradley–Terry-Elo 联合拟合 / cluster bootstrap CI / 头对头配对检验
//
// 被以下入口复用：
//   · scripts/v73-strength-report.mjs  生成 training/strength-report.{json,md} 与离线 HTML
//   · scripts/monitor-server.mjs       GET /api/strength 实时读取真实结果文件并聚合
//
// 口径：
//   · 主榜节点 = 5 个 20 维模型（v6.5 部署 / v6.6 / v7.0 / v7.1-LR / v7.1-MLP）+ 4 内置 bot；
//   · legacy-16（v6.4）单列面板，不进入 20 维 Elo 联合拟合；
//   · 所有直接对局一起做 BT MLE（MM 迭代），锚定 random=1000；
//   · 95% CI：按 seed 对/对局簇 cluster bootstrap（B=1000，簇内重抽样后重拟合 BT）；
//   · 版本间比较只用直接头对头对局：paired bootstrap（按簇）+ McNemar（同 seed 对胜负），
//     报告样本量、CI、p 值与独立性说明；不再用共同对手两比例 z 检验作主依据。
//
// 局限：
//   · 对局簇由同一牌池/seed 生成，簇间独立、簇内两局相关（换边）；bootstrap 以簇为单位去相关；
//   · Elo 为有限对局下的近似估计，样本量不同则 CI 宽度不同，不把近似排名当精确排名；
//   · 内置 bot 不等同天梯真人；牌池为 8 套原版职业，外推见 A2 大牌组池评测。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODES, BOTS, VERSION_NODES, DECKS } from './v73-strength-bench.mjs';
import { loadSolo100M, loadDeckEval } from './v72-strength-model.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

export const DEPLOYED_VERSION = 'v6.5';
export const ANCHOR_NODE = 'random';
export const ANCHOR_ELO = 1000;
export const ENGINE = 'SoloStone/HsSim/SabberStoneCore（HsBench 隐藏信息模式，双向换边）';

const STRENGTH_DIR = path.join(ROOT, 'training/v73/strength');
const ROUND_DIR = path.join(ROOT, 'training/strength');

// 主榜（20 维）；legacy-16 不参与 Elo 联合拟合。
export const MAIN_NODES = ['v6.5', 'v6.6', 'v7.0', 'v7.1-LR', 'v7.1-MLP', ...BOTS];
export const LEGACY_NODES = ['v6.4-legacy16'];

const Z = 1.959963984540054;
const BOOTSTRAP_B = Number(process.env.KAMIDAI_BOOT_B || 1000);

// ---------- 统计工具 ----------

export function wilson(games, score, z = Z) {
  if (!games || games <= 0) return { winrate: null, lower: null, upper: null };
  const p = score / games;
  const denom = 1 + (z * z) / games;
  const center = (p + (z * z) / (2 * games)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / games + (z * z) / (4 * games * games))) / denom;
  return {
    winrate: Number(p.toFixed(6)),
    lower: Number(Math.max(0, center - half).toFixed(6)),
    upper: Number(Math.min(1, center + half).toFixed(6)),
  };
}

function normalCdf(x) { return 0.5 * (1 + erf(x / Math.SQRT2)); }
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t) - 0.284496736) * t * Math.exp(-ax * ax);
  return sign * y;
}
// chi-square 生存函数（df=1）：P(χ²₁ > x) = 2(1−Φ(√x))。
function chi2Survival1(x) {
  if (x <= 0) return 1;
  return 2 * (1 - normalCdf(Math.sqrt(x)));
}

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 结果加载 ----------

function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

// 归一化对局记录：统一成 a 视角 { a, b, games, wins, losses, draws, score, matchups, source, reused }。
export function loadPairs() {
  const out = [];
  if (!fs.existsSync(STRENGTH_DIR)) return out;
  for (const f of fs.readdirSync(STRENGTH_DIR)) {
    if (!f.startsWith('pair-') || !f.endsWith('.json')) continue;
    const raw = readJsonSafe(path.join(STRENGTH_DIR, f));
    if (!raw || !raw.pair) continue;
    const games = Number(raw.games) || 0;
    const wins = Number(raw.wins) || 0;
    const losses = Number(raw.losses) || 0;
    const draws = Number(raw.draws) || 0;
    out.push({
      a: raw.pair.a, b: raw.pair.b,
      games, wins, losses, draws,
      score: wins + 0.5 * draws,
      failures: Number(raw.failures) || 0,
      wallSeconds: raw.wallSeconds != null ? Number(raw.wallSeconds) : null,
      seedStart: raw.seedStart != null ? Number(raw.seedStart) : null,
      source: raw.source || path.relative(ROOT, path.join(STRENGTH_DIR, f)),
      reused: !!raw.reused,
      matchups: Array.isArray(raw.matchups) ? raw.matchups : [],
      aMeta: raw.a || null, bMeta: raw.b || null,
    });
  }
  return out;
}

// ---------- 对局簇（同 deck 对 + seed，双向换边两局） ----------

// 簇键对牌组序做归一化（排序），避免 seat2 记录 deckA/deckB 对调后被拆到不同簇。
function clusterKey(m) {
  const decks = [String(m.deckA), String(m.deckB)].sort().join('|');
  return `${decks}|${m.seed}`;
}

// 把记录方向归一到 perspective 视角：记录 a 不是视角节点时，翻转 winner 1↔2。
// 返回 perspective 视角下的 { seat, win }（win ∈ {1, 0.5, 0}）。
function normalizeMatchups(rec, perspective) {
  const flip = perspective != null && rec.a !== perspective;
  return rec.matchups.map((m) => {
    const winner = flip ? (m.winner === 1 ? 2 : m.winner === 2 ? 1 : 0) : m.winner;
    const seat = m.seat ?? 1;
    const win = winner === (seat === 1 ? 1 : 2) ? 1 : winner === 0 ? 0.5 : 0;
    return { deckA: m.deckA, deckB: m.deckB, seed: m.seed, seat, win };
  });
}

// 返回每个簇视角得分 ∈ {0, 0.5, 1}、McNemar 不一致对计数与簇级多数票计数。
export function clustersOf(rec, perspective) {
  const byKey = new Map();
  for (const m of normalizeMatchups(rec, perspective)) {
    const k = clusterKey(m);
    if (!byKey.has(k)) byKey.set(k, { g1: null, g2: null });
    const c = byKey.get(k);
    if (m.seat === 1) c.g1 = m.win;
    else c.g2 = m.win;
  }
  const clusters = [];
  let b = 0, c = 0; // b: 视角方胜 g1 负 g2；c: 视角方负 g1 胜 g2
  let majorityWin = 0, majorityLoss = 0, tie = 0;
  for (const [, v] of byKey) {
    const g1 = v.g1 ?? 0.5, g2 = v.g2 ?? 0.5;
    const q = (g1 + g2) / 2;
    clusters.push(q);
    if (g1 === 1 && g2 === 0) b++;
    else if (g1 === 0 && g2 === 1) c++;
    if (q > 0.5) majorityWin++;
    else if (q < 0.5) majorityLoss++;
    else tie++;
  }
  return { clusters, b, c, clustersN: clusters.length, majorityWin, majorityLoss, tie };
}

// 精确双侧二项符号检验（H0: p=0.5）。
function binomTail(n, k, p0 = 0.5) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  let pmf = Math.pow(1 - p0, n);
  let tail = pmf;
  for (let i = 0; i < k; i++) {
    pmf = (pmf * (n - i)) / (i + 1) * (p0 / (1 - p0));
    tail += pmf;
  }
  return tail;
}
function binomTwoSided(n, k) {
  if (n <= 0) return 1;
  const kk = Math.min(k, n - k);
  const t = Math.min(binomTail(n, kk), 1 - binomTail(n, kk - 1));
  return Math.min(1, 2 * t);
}

// ---------- Bradley–Terry MLE（MM 迭代） ----------

function buildEdges(records, nodeIds) {
  const idx = new Map(nodeIds.map((n, i) => [n, i]));
  const edges = [];
  for (const r of records) {
    if (!idx.has(r.a) || !idx.has(r.b)) continue;
    edges.push({ i: idx.get(r.a), j: idx.get(r.b), n: r.games, s: r.score });
  }
  return { edges, idx };
}

export function fitBradleyTerry(records, nodeIds) {
  const N = nodeIds.length;
  const anchor = nodeIds.indexOf(ANCHOR_NODE);
  const { edges } = buildEdges(records, nodeIds);
  const beta = new Array(N).fill(0);
  const expBeta = beta.map(Math.exp);

  for (let iter = 0; iter < 300; iter++) {
    const newBeta = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      let num = 0, den = 0;
      for (const e of edges) {
        if (e.i === i) {
          num += e.s;
          den += e.n * expBeta[i] / (expBeta[i] + expBeta[e.j]);
        } else if (e.j === i) {
          num += e.n - e.s;
          den += e.n * expBeta[i] / (expBeta[i] + expBeta[e.i]);
        }
      }
      if (den > 0) newBeta[i] = Math.log(num / den);
    }
    newBeta[anchor] = 0;
    const maxDelta = Math.max(...newBeta.map((b, i) => Math.abs(b - beta[i])));
    for (let i = 0; i < N; i++) { beta[i] = newBeta[i]; expBeta[i] = Math.exp(beta[i]); }
    if (maxDelta < 1e-11) break;
  }

  // 观测 Fisher 信息 → Wald 标准误（对数强度），作为 CI 的解析补充。
  const H = Array.from({ length: N }, () => new Array(N).fill(0));
  for (const e of edges) {
    const pi = expBeta[e.i], pj = expBeta[e.j];
    const w = e.n * (pi * pj) / ((pi + pj) * (pi + pj));
    H[e.i][e.i] += w; H[e.j][e.j] += w; H[e.i][e.j] -= w; H[e.j][e.i] -= w;
  }
  const degree = new Array(N).fill(0);
  for (const e of edges) { degree[e.i]++; degree[e.j]++; }
  const free = nodeIds.map((_, i) => i).filter((i) => i !== anchor && degree[i] > 0);
  const m = free.length;
  const Hf = Array.from({ length: m }, (_, a) => free.map((i) => H[i][free[a]]));
  const inv = invertMatrix(Hf);
  const seBeta = new Array(N).fill(0);
  for (let a = 0; a < m; a++) seBeta[free[a]] = Math.sqrt(Math.max(0, inv[a][a]));

  const ln10 = Math.LN10;
  const eloOf = (b) => ANCHOR_ELO + (400 * b) / ln10;
  return { beta, expBeta, seBeta, eloOf, anchor };
}

function invertMatrix(A) {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const d = M[col][col] || 1e-12;
    M[col] = M[col].map((x) => x / d);
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor) M[r] = M[r].map((x, c) => x - factor * M[col][c]);
    }
  }
  return M.map((row) => row.slice(n));
}

// Cluster bootstrap：每对局簇在其所属 pair 内重抽样，重拟合 BT，取 Elo 百分位 95% CI。
export function bootstrapElo(records, nodeIds, B = BOOTSTRAP_B) {
  const rng = mulberry32(20261220);
  const { edges } = buildEdges(records, nodeIds);
  // 按 edge 分组簇得分。
  const edgeClusters = edges.map((e) => {
    const rec = records.find((r) => (r.a === nodeIds[e.i] && r.b === nodeIds[e.j]) || (r.a === nodeIds[e.j] && r.b === nodeIds[e.i]));
    const { clusters } = rec ? clustersOf(rec) : { clusters: [] };
    return clusters;
  });

  const boots = Array.from({ length: B }, () => {
    const bootEdges = edges.map((e, k) => {
      const cl = edgeClusters[k];
      let s = 0;
      for (let i = 0; i < e.n; i++) s += cl[Math.floor(rng() * cl.length)] ?? 0;
      return { i: e.i, j: e.j, n: e.n, s };
    });
    return fitBetaOnce(bootEdges, nodeIds);
  });

  const out = {};
  nodeIds.forEach((id, i) => {
    const vals = boots.map((b) => b[i]).sort((x, y) => x - y);
    const lo = vals[Math.floor(0.025 * (B - 1))];
    const hi = vals[Math.floor(0.975 * (B - 1))];
    out[id] = { betaLower: lo, betaUpper: hi };
  });
  return out;
}

function fitBetaOnce(edges, nodeIds) {
  const N = nodeIds.length;
  const anchor = nodeIds.indexOf(ANCHOR_NODE);
  const beta = new Array(N).fill(0);
  const expBeta = beta.map(Math.exp);
  for (let iter = 0; iter < 200; iter++) {
    const newBeta = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      let num = 0, den = 0;
      for (const e of edges) {
        if (e.i === i) { num += e.s; den += e.n * expBeta[i] / (expBeta[i] + expBeta[e.j]); }
        else if (e.j === i) { num += e.n - e.s; den += e.n * expBeta[i] / (expBeta[i] + expBeta[e.i]); }
      }
      if (den > 0) newBeta[i] = Math.log(num / den);
    }
    newBeta[anchor] = 0;
    const maxDelta = Math.max(...newBeta.map((b, i) => Math.abs(b - beta[i])));
    for (let i = 0; i < N; i++) { beta[i] = newBeta[i]; expBeta[i] = Math.exp(beta[i]); }
    if (maxDelta < 1e-10) break;
  }
  return beta;
}

// ---------- 头对头：paired bootstrap + McNemar ----------

export function headToHead(rec, perspective) {
  const { clusters, b, c, clustersN, majorityWin, majorityLoss, tie } = clustersOf(rec, perspective);
  const games = rec.games;
  // 记录已按视角定向；得分由定向后的胜/负/平推导，避免原始 score 未随方向翻转导致胜率错位。
  const score = (rec.wins ?? 0) + 0.5 * (rec.draws ?? 0);
  const wr = games ? score / games : null;
  const w = wilson(games, score);

  // paired bootstrap：按簇重抽样，视角方平均得分（簇内两局已平均）。
  const rng = mulberry32(777 + games);
  const B = BOOTSTRAP_B;
  const boot = [];
  for (let k = 0; k < B; k++) {
    let s = 0;
    for (let i = 0; i < clusters.length; i++) s += clusters[Math.floor(rng() * clusters.length)] ?? 0;
    boot.push(clusters.length ? s / clusters.length : 0.5);
  }
  boot.sort((x, y) => x - y);
  const bootLo = boot[Math.floor(0.025 * (B - 1))];
  const bootHi = boot[Math.floor(0.975 * (B - 1))];

  // McNemar（同 seed 换边对，不一致对局）。连续性修正。
  // 注：McNemar 检验的是「换边一致性/先后手对称」，不是强度显著性；强度以胜率+CI 与簇级符号检验为准。
  const discord = b + c;
  let chi2 = null, pMcNemar = 1;
  if (discord > 0) {
    chi2 = Math.pow(Math.abs(b - c) - 1, 2) / discord;
    pMcNemar = chi2Survival1(chi2);
  }

  // 簇级符号检验（强度 vs 0.5）：按簇多数票，平簇剔除；双侧精确二项 p。
  const nMajority = majorityWin + majorityLoss;
  const pStrength = nMajority > 0 ? binomTwoSided(nMajority, majorityWin) : 1;

  return {
    perspective,
    games, wins: rec.wins, losses: rec.losses, draws: rec.draws,
    clusters: clustersN,
    winrate: wr == null ? null : Number(wr.toFixed(6)),
    wilsonCi: { lower: w.lower, upper: w.upper },
    bootstrapCi: { lower: Number(bootLo.toFixed(6)), upper: Number(bootHi.toFixed(6)) },
    mcnemar: {
      b, c, discordant: discord,
      chi2: chi2 == null ? null : Number(chi2.toFixed(4)),
      p: Number(pMcNemar.toFixed(6)),
      significant: pMcNemar < 0.05,
      note: 'McNemar 检验换边一致性/先后手对称，非强度显著性；b=视角方胜 g1 负 g2，c=视角方负 g1 胜 g2。',
    },
    strengthTest: {
      majorityWin, majorityLoss, tie,
      nonTiedClusters: nMajority,
      p: Number(pStrength.toFixed(6)),
      significant: pStrength < 0.05,
      note: '簇级符号检验（强度 vs 0.5）：按簇多数票，平簇剔除，双侧精确二项 p。',
    },
    independenceNote: '两局为同 seed 双向换边，簇内相关；置信区间按簇（对局簇）bootstrap 去相关。各对局簇由独立 seed 生成，簇间视为独立；牌池仅限内部参照，不等同天梯真人对局。',
  };
}

// ---------- 汇总装配 ----------

function findRecord(records, x, y) {
  return records.find((r) => (r.a === x && r.b === y) || (r.a === y && r.b === x)) || null;
}

export function assembleStrength() {
  const records = loadPairs();

  // 主榜 BT 拟合 + cluster bootstrap CI。
  const fit = fitBradleyTerry(records, MAIN_NODES);
  const boot = bootstrapElo(records, MAIN_NODES);
  const ln10 = Math.LN10;

  const nodes = MAIN_NODES.map((id) => {
    const i = MAIN_NODES.indexOf(id);
    const elo = fit.eloOf(fit.beta[i]);
    const bLo = boot[id].betaLower, bHi = boot[id].betaUpper;
    const eloLo = fit.eloOf(bLo), eloHi = fit.eloOf(bHi);
    // 汇总该节点参与对局。
    let games = 0, wins = 0, losses = 0, draws = 0;
    for (const r of records) {
      if (r.a === id) { games += r.games; wins += r.wins; losses += r.losses; draws += r.draws; }
      else if (r.b === id) { games += r.games; losses += r.wins; wins += r.losses; draws += r.draws; }
    }
    const meta = NODES[id];
    const isBot = meta.kind === 'bot';
    return {
      id, label: meta.label, kind: isBot ? 'bot' : 'version', caliber: meta.caliber,
      elo: Number(elo.toFixed(1)),
      eloLower: Number(eloLo.toFixed(1)),
      eloUpper: Number(eloHi.toFixed(1)),
      seElo: Number((400 * fit.seBeta[i] / ln10).toFixed(1)),
      games, wins, losses, draws,
      score: Number((wins + 0.5 * draws).toFixed(2)),
      source: isBot ? ENGINE : (records.find((r) => r.a === id || r.b === id)?.source || meta.weights),
      note: isBot ? '内置参照 bot，不等同天梯真人。' : caliberNote(id),
    };
  });

  // 版本 × bot 矩阵（主榜模型节点）。
  const matrix = {};
  const modelNodes = MAIN_NODES.filter((id) => NODES[id].kind === 'model');
  for (const v of modelNodes) {
    matrix[v] = {};
    for (const bot of BOTS) {
      const r = findRecord(records, v, bot);
      if (!r) { matrix[v][bot] = null; continue; }
      const w = wilson(r.games, r.score);
      matrix[v][bot] = {
        games: r.games, wins: r.wins, losses: r.losses, draws: r.draws,
        winrate: r.winrate != null ? Number(r.winrate) : w.winrate,
        ciLower: w.lower, ciUpper: w.upper,
        failures: r.failures, reused: r.reused, source: r.source,
      };
    }
  }

  // 头对头表：部署版 v6.5 vs 每个主榜节点 + legacy16。
  const h2h = {};
  const h2hTargets = [...MAIN_NODES.filter((id) => id !== DEPLOYED_VERSION), ...LEGACY_NODES];
  for (const t of h2hTargets) {
    const r = findRecord(records, DEPLOYED_VERSION, t);
    if (!r) { h2h[t] = { opponent: t, missing: true, note: '无直接头对头对局记录（未跑或失败）。' }; continue; }
    const oriented = r.a === DEPLOYED_VERSION ? r : { ...r, a: r.b, b: r.a, wins: r.losses, losses: r.wins, score: r.score };
    h2h[t] = { opponent: t, ...headToHead(oriented, DEPLOYED_VERSION) };
  }

  // 版本↔版本直接对局矩阵（VERSION_NODES）。
  const vvMatrix = {};
  for (const v of VERSION_NODES) {
    vvMatrix[v] = {};
    for (const u of VERSION_NODES) {
      if (v === u) { vvMatrix[v][u] = { self: true }; continue; }
      const r = findRecord(records, v, u);
      if (!r) { vvMatrix[v][u] = null; continue; }
      const oriented = r.a === v ? r : { ...r, a: r.b, b: r.a, wins: r.losses, losses: r.wins, score: r.score };
      const h = headToHead(oriented, v);
      vvMatrix[v][u] = { games: h.games, winrate: h.winrate, ciLower: h.wilsonCi.lower, ciUpper: h.wilsonCi.upper, clusters: h.clusters };
    }
  }

  // legacy-16 面板（不参与 Elo 拟合）。
  const legacyPanel = LEGACY_NODES.map((id) => {
    const meta = NODES[id];
    const bots = {};
    for (const bot of BOTS) {
      const r = findRecord(records, id, bot);
      if (!r) { bots[bot] = null; continue; }
      const w = wilson(r.games, r.score);
      bots[bot] = { games: r.games, wins: r.wins, losses: r.losses, draws: r.draws, winrate: r.winrate != null ? Number(r.winrate) : w.winrate, ciLower: w.lower, ciUpper: w.upper };
    }
    return { id, label: meta.label, caliber: meta.caliber, note: '旧 16 维原生前向；与 20 维模型量纲不同，不进入主榜 Elo 联合拟合，仅作单列参照。', bots };
  });

  // 硬门槛：greedy / random / mcts 三项。目标 n≥2000、胜率≥99%、95%CI 下界≥99%、大牌组池。
  // 当前为内部 8 套牌池口径；大牌组池门槛由 A2/B4 评测提供，不混口径。score 与 HearthPilot 另行继续。
  const hardGates = buildHardGates(records);

  // 完成度。
  const totalPairs = records.length;
  const missing = [];
  const allExpected = expectedPairs();
  for (const [a, b] of allExpected) {
    if (!findRecord(records, a, b)) missing.push(`${a} vs ${b}`);
  }

  const solo = loadSolo100M();
  const deck = loadDeckEval();
  const deckpool = loadDeckpool();
  const hearthpilot = loadHearthPilot();
  const milestones = loadMilestones();

  const highest = [...nodes].filter((n) => n.kind === 'version' && n.elo != null).sort((a, b) => b.elo - a.elo)[0];

  return {
    schema: 4,
    generatedAt: new Date().toISOString(),
    anchor: { node: ANCHOR_NODE, elo: ANCHOR_ELO },
    method: 'Bradley–Terry MLE（MM 迭代）联合拟合全部直接对局；95% CI 按 seed 对/对局簇 cluster bootstrap（B=' + BOOTSTRAP_B + '）；版本间比较为直接头对头 paired bootstrap + 簇级符号检验（强度 vs 0.5），McNemar 仅作换边一致性核对。',
    engine: ENGINE,
    deployed: {
      version: DEPLOYED_VERSION,
      weightsTrainedAt: null,
      weightsFile: 'src/v5/expert-weights.js (deployed v6.5)',
    },
    highestVersion: highest ? { id: highest.id, elo: highest.elo, eloLower: highest.eloLower, eloUpper: highest.eloUpper } : null,
    nodes,
    legacyPanel,
    matrix,
    h2h,
    vvMatrix,
    hardGates,
    deckpool,
    milestones,
    externalOpponents: hearthpilot ? [hearthpilot] : [],
    rounds: loadRounds(),
    completeness: { totalPairs, expectedPairs: allExpected.length, missing, missingCount: missing.length },
    solo100m: solo,
    deck,
    limitations: [
      'Elo/强度为有限对局下的 Bradley–Terry 近似估计；样本量不同导致 95% CI 宽度不同，不能跨版本直接当成精确排名。',
      '版本间比较只采用直接头对头对局；paired bootstrap 按对局簇（同 deck 对+seed，双向换边）重抽样，强度显著性以簇级符号检验（多数票，平簇剔除，双侧精确二项 p）为准；McNemar b/c 只核对换边一致性/先后手对称，不作为强弱结论。',
      'v6.4 为 legacy-16 旧 16 维权重，按原生 16 维特征前向、单列展示，不补 0 混入 20 维主榜；其与 20 维模型的量级差异不可直接解读为强度差。',
      'v7.1 同时给出「仅 LR/vModel 分量」(v7.1-LR) 与「LR+MLP」(v7.1-MLP) 两个节点；MLP 价值头经 --weights 入口真正前向参与评分。',
      '内置 bot（random/greedy/score/mcts）强度不等同天梯真实玩家；内部 8 套牌池与 A2 大牌组池（44 套分层抽样）为两套独立口径，结果不混算。',
      '对局簇由同一牌池/seed 生成，簇内两局相关（换边）；bootstrap 以簇为单位去相关，簇间视为独立。小样本 pair 的 CI 较宽，显著性结论需结合局数解读。',
      'HearthPilot：已跑通 320 局跨引擎真实对局（v6.5 315 胜/5 负/0 平，胜率 0.9844，Wilson 95%CI [0.9640,0.9933]；先手 159/160、后手 156/160；局均 16.59 回合；HP 决策 7490 次、回退贪心 5 次、引擎崩溃 0）。保真度 B-：公开观测掩码置零缺失事实层（死亡反击/战吼派系/冲锋/组件分组/疲劳/过载/尸体/冻结/免疫/历史事件/己方牌库身份等），不是满血 HP；该对局不并入主 Elo 联合拟合，不声称击败满血 HP，后续独立宿主补齐事实层后才可接入（证据 training/v73/hearthpilot/、docs/v73-hearthpilot-bridge.md）。',
    ],
  };
}

// ---------- 大牌组池（A2）与外部对手（HearthPilot A3） ----------

function loadDeckpool() {
  const p = path.join(ROOT, 'training/v73/deckpool/summary.json');
  const j = readJsonSafe(p);
  if (!j) return null;
  const opponents = {};
  for (const [k, o] of Object.entries(j.opponents || {})) {
    const ov = o.overall || {};
    const ci = ov.ci95 || {};
    opponents[k] = {
      games: ov.games ?? null, wins: ov.wins ?? null, losses: ov.losses ?? null, draws: ov.draws ?? null,
      winrate: ov.winrate ?? null, ciLower: ci.lower ?? null, ciUpper: ci.upper ?? null,
    };
  }
  return {
    deckCount: j.deckPool?.count ?? null,
    byClass: j.deckPool?.byClass ?? null,
    opponents,
    config: j.config ?? null,
    limitations: j.limitations ?? [],
    source: 'training/v73/deckpool/summary.json',
    docs: 'docs/v73-deckpool-eval.md',
  };
}

function loadMilestones() {
  const p = path.join(ROOT, 'training/v73/..', 'milestones', 'timeline.json');
  const j = readJsonSafe(p);
  if (!j || !Array.isArray(j.milestones)) return { available: false, count: 0, items: [], note: '未找到 training/milestones/timeline.json' };
  const items = j.milestones.map((m) => {
    const n = Number(m.milestone);
    const relJson = `training/milestones/mega-${n}.json`;
    const relMd = `training/milestones/mega-${n}.md`;
    return {
      milestone: n,
      totalGames: m.totalGames ?? null,
      generatedAt: m.generatedAt ?? null,
      status: m.status ?? null,
      recognition: m.recognition ?? null,
      structure: m.structure ?? null,
      byHero: Array.isArray(m.byHero) ? m.byHero : [],
      byDeck: Array.isArray(m.byDeck) ? m.byDeck : [],
      delta: m.delta ?? null,
      errors: Array.isArray(m.errors) ? m.errors : [],
      reportJson: fs.existsSync(path.join(ROOT, relJson)) ? relJson : null,
      reportMd: fs.existsSync(path.join(ROOT, relMd)) ? relMd : null,
    };
  });
  return { available: true, updatedAt: j.updatedAt ?? null, count: items.length, items, source: 'training/milestones/timeline.json' };
}

function loadHearthPilot() {
  const p = path.join(ROOT, 'training/v73/hearthpilot/summary.json');
  const j = readJsonSafe(p);
  if (!j) return null;
  const o = j.overall || {};
  const f = j.fidelity || {};
  const p50 = path.join(ROOT, 'training/v73/hearthpilot/summary-50deck.json');
  const j50 = readJsonSafe(p50);
  const o50 = j50?.overall || null;
  const fiftyDeck = o50 ? {
    games: o50.games, wins: o50.wins, losses: o50.losses, draws: o50.draws,
    winrate: o50.winrate, ciLower: o50.ci95Lower, ciUpper: o50.ci95Upper,
    first: o50.byFirstSecond?.kamidaFirst || null,
    second: o50.byFirstSecond?.kamidaSecond || null,
    avgTurns: o50.avgTurns ?? null,
    avgDecisions: o50.avgDecisions ?? null,
    hpDecisions: o50.hpDecisions ?? null,
    hpFailures: o50.hpFailures ?? null,
    bridgeErrors: o50.bridgeErrors ?? null,
    deckCount: Array.isArray(j50.perDeck) ? j50.perDeck.length : null,
    positiveDecks: Array.isArray(j50.perDeck) ? j50.perDeck.filter((d) => d.winrate > 0.5).length : null,
    gamesPerDeck: Array.isArray(j50.perDeck) && j50.perDeck.length ? Math.round((o50.games || 0) / j50.perDeck.length) : null,
    criteria: j50.criteria || null,
    source: 'training/v73/hearthpilot/summary-50deck.json',
  } : null;
  return {
    id: 'hearthpilot',
    label: 'HearthPilot（外部引擎，掩码近似）',
    realCrossEngineMatch: !!j.realCrossEngineMatch,
    games: o.games ?? null, wins: o.wins ?? null, losses: o.losses ?? null, draws: o.draws ?? null,
    winrate: o.winrate ?? null, ciLower: o.ci95Lower ?? null, ciUpper: o.ci95Upper ?? null,
    first: o.byFirstSecond?.kamidaFirst ?? null,
    second: o.byFirstSecond?.kamidaSecond ?? null,
    avgTurns: o.avgTurns ?? null,
    hpDecisions: o.hpDecisions ?? null,
    hpFailures: o.hpFailures ?? null,
    bridgeErrors: o.bridgeErrors ?? null,
    fidelity: { level: f.level ?? 'B-', note: f.note ?? '', missingFeatures: f.missingFeatures ?? [] },
    fiftyDeck,
    understandingComparison: {
      available: false,
      method: '行为探针（胜率/回合/决策数/先手后手）；HP 桥接仅回传 policy scores + value_logit，不暴露牌组身份后验/信念/结构头，故 Top-1/Top-5/30 张 recall/Jaccard/熵/关键牌/曲线/combo 无法公平计算。',
      ourReference: 'Mega-44（47.465M 窗口，3000 样本）：Top-1 99.23%、Top-5 99.9%、关键牌召回 99.61%、曲线匹配 52.69%、combo 召回 34.41%；口径不同，不与 HP 直接排名。',
      limitation: '未编造任何 HP 内部理解指标；公平对比需 HP 暴露后验接口或同口径离线轨迹重放。',
    },
    inclusion: '矩阵/说明中列入；保真度 B-（公开观测掩码置零缺失事实层），不并入主 Elo 联合拟合，不声称击败满血 HP；后续独立宿主补齐事实层后才可接入。',
    source: 'training/v73/hearthpilot/summary.json',
    docs: 'docs/v73-hearthpilot-bridge.md',
  };
}

function buildHardGates(records) {
  const target = { minGames: 2000, minWinrate: 0.99, minCiLower: 0.99, requireBigDeckPool: true };
  const pct = (x) => (x == null ? '-' : (x * 100).toFixed(1) + '%');
  const pool = loadDeckpool();
  const internalByName = {};
  for (const bot of ['random', 'greedy', 'mcts']) {
    const r = findRecord(records, DEPLOYED_VERSION, bot);
    internalByName[bot] = r || null;
  }
  const gates = ['random', 'greedy', 'mcts'].map((bot) => {
    const r = internalByName[bot];
    const big = pool?.opponents?.[bot] || null;
    const internal = r ? (() => { const w = wilson(r.games, r.score); return { games: r.games, wins: r.wins, losses: r.losses, draws: r.draws, winrate: w.winrate, ciLower: w.lower, ciUpper: w.upper }; })() : null;

    if (!internal && !big) return { opponent: bot, missing: true, note: '无对局记录（内部 8 套与大牌组池均未跑）', passed: false };

    // 门槛以大牌组池为准；内部 8 套仅作旁证，口径分开标注。
    const ref = big || internal;
    const ranBigPool = !!big;
    const meetsN = ref.games != null && ref.games >= target.minGames;
    const meetsWr = ref.winrate != null && ref.winrate >= target.minWinrate;
    const meetsCi = ref.ciLower != null && ref.ciLower >= target.minCiLower;
    const meetsPool = ranBigPool;
    const reasons = [];
    if (!ranBigPool) reasons.push('大牌组池未跑（mcts 无 A2 结果），门槛不成立');
    if (ref.games != null && !meetsN) reasons.push(`对局数 ${ref.games} < ${target.minGames}`);
    if (ref.winrate != null && !meetsWr) reasons.push(`胜率 ${pct(ref.winrate)} < 99%`);
    if (ref.ciLower != null && !meetsCi) reasons.push(`CI 下界 ${pct(ref.ciLower)} < 99%`);
    if (ranBigPool && !meetsPool) reasons.push('非大牌组池口径');
    return {
      opponent: bot,
      bigPool: big,
      internalPool: internal,
      ranBigPool,
      games: ref.games, wins: ref.wins, losses: ref.losses, draws: ref.draws,
      winrate: ref.winrate, ciLower: ref.ciLower, ciUpper: ref.ciUpper,
      meetsN, meetsWr, meetsCi, meetsPool,
      passed: meetsN && meetsWr && meetsCi && meetsPool,
      reasons,
      internalPoolCaliber: '内部 8 套牌池（mage/warrior/priest/mage-frost/warrior-control/priest-combo/paladin/paladin-control）',
      bigPoolCaliber: pool ? `${pool.deckCount} 套 DECK_DB 分层抽样（11 职业×4），见 A2 大牌组池评测` : '大牌组池结果未接入',
    };
  });
  return {
    target,
    caliber: '门槛以大牌组池（A2/44 套分层抽样）为准；内部 8 套牌池仅作旁证，两套口径分开标注、不混算。score、HearthPilot 另行继续。',
    internalPoolSummary: internalByName,
    gates,
  };
}

function caliberNote(id) {
  if (id === 'v7.1-LR') return '仅 vModel 20 维逻辑回归分量；未使用 policyModel MLP。';
  if (id === 'v7.1-MLP') return 'policyModel MLP 价值头（20→24→1）真正前向；与 v7.1-LR 对照。';
  return '20 维逻辑回归模型。';
}

// ---------- 轮次 Elo 版本化 ----------

export function roundPath(round) { return path.join(ROUND_DIR, `elo-round-${round}.json`); }
export function roundIndexPath() { return path.join(ROUND_DIR, 'round-index.json'); }

// 把当前装配结果归档为指定轮次；更新历史索引。round-0 为 v7.2 已发布基线。
export function archiveRound(payload, round, meta = {}) {
  fs.mkdirSync(ROUND_DIR, { recursive: true });
  const record = {
    schema: 1,
    round,
    archivedAt: new Date().toISOString(),
    note: meta.note || '',
    baseline: payload.deployed,
    anchor: payload.anchor,
    nodes: payload.nodes,
    matrix: payload.matrix,
    h2h: payload.h2h,
    vvMatrix: payload.vvMatrix,
    legacyPanel: payload.legacyPanel,
    hardGates: payload.hardGates,
    deckpool: payload.deckpool || null,
    milestones: payload.milestones || null,
    externalOpponents: payload.externalOpponents || [],
    vsPrevious: meta.vsPrevious || null,
    completeness: payload.completeness,
  };
  fs.writeFileSync(roundPath(round), JSON.stringify(record, null, 2));

  const index = loadRoundIndex();
  const entry = {
    round,
    archivedAt: record.archivedAt,
    note: record.note,
    topNode: payload.highestVersion ? { id: payload.highestVersion.id, elo: payload.highestVersion.elo } : null,
  };
  const i = index.index.findIndex((e) => e.round === round);
  if (i >= 0) index.index[i] = entry; else index.index.push(entry);
  index.index.sort((a, b) => a.round - b.round);
  index.current = round;
  fs.writeFileSync(roundIndexPath(), JSON.stringify(index, null, 2));
  return record;
}

export function loadRoundIndex() {
  const p = roundIndexPath();
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch { /* fall through */ }
  return { current: 0, index: [] };
}

export function loadRounds() {
  const index = loadRoundIndex();
  const rounds = {};
  for (const e of index.index) {
    const r = readJsonSafe(roundPath(e.round));
    if (r) rounds[String(e.round)] = r;
  }
  return { current: index.current, index: index.index, rounds };
}

function expectedPairs() {
  const pairs = [];
  const modelIds = Object.keys(NODES).filter((k) => NODES[k].kind === 'model');
  for (const v of modelIds) for (const bot of BOTS) pairs.push([v, bot]);
  for (let i = 0; i < BOTS.length; i++) for (let j = i + 1; j < BOTS.length; j++) pairs.push([BOTS[i], BOTS[j]]);
  for (let i = 0; i < VERSION_NODES.length; i++) for (let j = i + 1; j < VERSION_NODES.length; j++) pairs.push([VERSION_NODES[i], VERSION_NODES[j]]);
  return pairs;
}
