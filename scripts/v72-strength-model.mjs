// KAMIDAI v72 · 模型强度（Strength）聚合与 Bradley-Terry / Elo 拟合共享模块
//
// 被以下入口复用：
//   · scripts/strength-report.mjs   生成 training/strength-report.{json,md} 与离线 HTML
//   · scripts/monitor-server.mjs   GET /api/strength 实时读取真实结果文件并聚合
//
// 数据口径：
//   · 节点 = 5 个版本权重（v6.4/v6.5/v6.6/v7.0/v7.1）+ 4 个内置 bot（random/greedy/score/mcts）；
//   · 每条记录为 SoloStone/HsBench 真实对局：模型版本 vs 内置 bot，双向换边、隐藏信息；
//   · 胜=1、负=0、平=0.5；Bradley-Terry MLE（MM 迭代），锚定 random=1000；
//   · 95% CI：Hessian/Wald（对数强度），再换算 Elo；Wilson 区间用于单对局胜率。
//
// 局限（报告/页面需如实展示）：
//   · 没有版本 vs 版本、bot vs bot 的对局；版本间强弱由对同一组 bot 的表现间接推断；
//   · Elo 为有限对局下的近似估计，样本量不同则 CI 宽度不同；
//   · v6.4 为 16 维旧权重，在当前 20 维特征下缺失权重补 0，并非原生 20 维口径；
//   · v7.1 的 policyModel MLP 不被本 --weights 评测入口使用（仅 vModel 逻辑回归参与）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

export const VERSIONS = ['v6.4', 'v6.5', 'v6.6', 'v7.0', 'v7.1'];
export const OPPONENTS = ['random', 'greedy', 'score', 'mcts'];
export const DEPLOYED_VERSION = 'v6.5';
export const ANCHOR_NODE = 'random';
export const ANCHOR_ELO = 1000;
export const ENGINE = 'SoloStone/HsSim/SabberStoneCore（HsBench 隐藏信息模式）';

const STRENGTH_DIR = path.join(ROOT, 'training/v72/strength');
const DEPLOYED_EVAL_DIR = path.join(ROOT, 'training/v71/eval');
const VERSION_DIR = path.join(ROOT, 'training/v72/versions');

function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

// 部署版 v6.5 复用已有 training/v71/eval/hsbench-*.json；其余版本读 v72/strength。
function resultFileFor(version, opponent) {
  if (version === DEPLOYED_VERSION) {
    const name = opponent === 'score' ? 'hsbench-score.json' : `hsbench-${opponent}.json`;
    return path.join(DEPLOYED_EVAL_DIR, name);
  }
  return path.join(STRENGTH_DIR, `solo-${version}-${opponent}.json`);
}

// ---------- 统计工具 ----------

// Wilson 95% 区间；score = wins + 0.5*draws。
export function wilson(games, score, z = 1.959963984540054) {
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

// 两比例 z 检验（双侧）；用于版本 vs 部署版在同一组 bot 上的合并胜率差异（指示性）。
export function twoPropZ(x1, n1, x2, n2) {
  if (!n1 || !n2) return { diff: null, z: null, p: null, significant: null };
  const p1 = x1 / n1, p2 = x2 / n2;
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(Math.max(1e-12, p * (1 - p) * (1 / n1 + 1 / n2)));
  const z = (p1 - p2) / se;
  const pTwo = 2 * (1 - normalCdf(Math.abs(z)));
  return {
    diff: Number((p1 - p2).toFixed(6)),
    z: Number(z.toFixed(4)),
    p: Number(pTwo.toFixed(6)),
    significant: pTwo < 0.05,
  };
}

function normalCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}
function erf(x) {
  // Abramowitz & Stegun 7.1.26
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t) - 0.284496736) * t * Math.exp(-ax * ax);
  return sign * y;
}

// ---------- 结果加载 ----------

export function loadResults() {
  const results = {}; // results[version][opponent] = record
  const rawFiles = [];
  const missing = [];

  for (const version of VERSIONS) {
    results[version] = {};
    const snapshot = readJsonSafe(path.join(VERSION_DIR, `${version}.json`));
    const snapshotTrainedAt = snapshot?.meta?.trainedAt || null;
    for (const opp of OPPONENTS) {
      const file = resultFileFor(version, opp);
      const raw = readJsonSafe(file);
      if (!raw) { missing.push(path.relative(ROOT, file)); continue; }
      const games = Number(raw.games) || 0;
      const wins = Number(raw.wins) || 0;
      const losses = Number(raw.losses) || 0;
      const draws = Number(raw.draws) || 0;
      const score = wins + 0.5 * draws;
      const w = wilson(games, score);
      const strength = raw.strength || null;
      results[version][opp] = {
        version,
        opponent: opp,
        games, wins, losses, draws,
        score,
        winrate: raw.winrate != null ? Number(raw.winrate) : w.winrate,
        ci95: {
          lower: raw.ci95Lower != null ? Number(raw.ci95Lower) : w.lower,
          upper: raw.ci95Upper != null ? Number(raw.ci95Upper) : w.upper,
        },
        wilson: w,
        failures: Number(raw.failures) || 0,
        wallSeconds: raw.wallSeconds != null ? Number(raw.wallSeconds) : null,
        seedStart: raw.seedStart != null ? Number(raw.seedStart) : (strength?.seedStart ?? null),
        weightsVersion: raw.model?.weightsVersion || null,
        weightsMeta: raw.model?.weights || null,
        weightsFile: strength?.weightsFile || (version === DEPLOYED_VERSION ? 'src/v5/expert-weights.js (deployed v6.5)' : null),
        weightsSource: strength?.weightsSource || null,
        weightsTrainedAt: strength?.weightsTrainedAt || raw.model?.weights?.trainedAt || raw.model?.sampleDecision?.weights?.trainedAt || snapshotTrainedAt || null,
        weightsDim: strength?.weightsDim ?? null,
        note: strength?.notes || null,
        source: path.relative(ROOT, file),
        reused: version === DEPLOYED_VERSION,
      };
      rawFiles.push(path.relative(ROOT, file));
    }
  }
  return { results, rawFiles, missing };
}

// ---------- Bradley-Terry MLE + Wald CI ----------

// 构造边：results[version][opp]，版本 i 对 bot j。
function buildEdges(results) {
  const nodes = [...VERSIONS, ...OPPONENTS];
  const idx = new Map(nodes.map((n, i) => [n, i]));
  const edges = []; // {i,j,n,s}
  for (const v of VERSIONS) {
    for (const o of OPPONENTS) {
      const r = results[v]?.[o];
      if (!r || r.games <= 0) continue;
      edges.push({ i: idx.get(v), j: idx.get(o), n: r.games, s: r.score });
    }
  }
  return { nodes, idx, edges };
}

export function fitBradleyTerry(results) {
  const { nodes, idx, edges } = buildEdges(results);
  const N = nodes.length;
  const anchor = idx.get(ANCHOR_NODE);

  // MM 迭代求 log 强度 β（锚点 β[anchor]=0）。
  const beta = new Array(N).fill(0);
  const expBeta = beta.map(Math.exp);

  for (let iter = 0; iter < 200; iter++) {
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
    if (maxDelta < 1e-10) break;
  }

  // 观测 Fisher 信息（Hessian），去掉锚点行列后求逆，得 Wald 标准误。
  const H = Array.from({ length: N }, () => new Array(N).fill(0));
  for (const e of edges) {
    const pi = expBeta[e.i], pj = expBeta[e.j];
    const w = e.n * (pi * pj) / ((pi + pj) * (pi + pj));
    H[e.i][e.i] += w;
    H[e.j][e.j] += w;
    H[e.i][e.j] -= w;
    H[e.j][e.i] -= w;
  }

  // 参与拟合的节点：锚点 + 至少有一条对局记录的节点；零对局节点不参与求逆（不可识别）。
  const degree = new Array(N).fill(0);
  for (const e of edges) { degree[e.i]++; degree[e.j]++; }
  const free = nodes.map((_, i) => i).filter((i) => i !== anchor && degree[i] > 0);
  const m = free.length;
  const Hf = Array.from({ length: m }, (_, a) => free.map((i) => H[i][free[a]]));
  const inv = invertMatrix(Hf);
  const seBeta = new Array(N).fill(0);
  for (let a = 0; a < m; a++) seBeta[free[a]] = Math.sqrt(Math.max(0, inv[a][a]));

  const ln10 = Math.LN10;
  const eloOf = (b) => ANCHOR_ELO + (400 * b) / ln10;
  const eloSe = (se) => (400 * se) / ln10;

  const nodesOut = nodes.map((node, i) => {
    const isVersion = VERSIONS.includes(node);
    const se = seBeta[i];
    const noData = degree[i] === 0;
    const elo = noData ? null : eloOf(beta[i]);
    // 汇总该节点参与的对局（版本节点对 4 bot；bot 节点对 5 版本）。
    let games = 0, wins = 0, losses = 0, draws = 0;
    for (const e of edges) {
      if (e.i === i) { games += e.n; wins += e.s; losses += e.n - e.s; }
      else if (e.j === i) { games += e.n; losses += e.s; wins += e.n - e.s; }
    }
    const baseNote = isVersion ? (results[node]?.[OPPONENTS[0]]?.note || null) : null;
    return {
      id: node,
      label: isVersion ? `${node}（模型）` : `${node}（内置 bot）`,
      kind: isVersion ? 'version' : 'bot',
      elo: elo == null ? null : Number(elo.toFixed(1)),
      eloLower: elo == null ? null : Number((elo - 1.959963984540054 * eloSe(se)).toFixed(1)),
      eloUpper: elo == null ? null : Number((elo + 1.959963984540054 * eloSe(se)).toFixed(1)),
      seElo: elo == null ? null : Number(eloSe(se).toFixed(1)),
      beta: noData ? null : Number(beta[i].toFixed(6)),
      games,
      wins: Number(wins.toFixed(2)),
      losses: Number(losses.toFixed(2)),
      draws,
      source: isVersion ? (results[node]?.[OPPONENTS[0]]?.source || null) : ENGINE,
      engine: ENGINE,
      dim: isVersion ? (results[node]?.[OPPONENTS[0]]?.weightsDim ?? null) : null,
      note: noData ? '暂无对局数据，未参与强度拟合' : baseNote,
    };
  });

  return { nodes: nodesOut, edges, anchor: ANCHOR_NODE, anchorElo: ANCHOR_ELO, method: 'Bradley-Terry MLE (MM) + Hessian/Wald 95% CI，锚定 random=1000' };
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

// ---------- 矩阵 / 演进 / 分组指标 ----------

export function buildMatrix(results) {
  const matrix = {};
  for (const v of VERSIONS) {
    matrix[v] = {};
    for (const o of OPPONENTS) {
      const r = results[v]?.[o];
      matrix[v][o] = r ? {
        games: r.games, wins: r.wins, losses: r.losses, draws: r.draws,
        winrate: r.winrate, ciLower: r.ci95.lower, ciUpper: r.ci95.upper,
        seedStart: r.seedStart, failures: r.failures, source: r.source,
      } : null;
    }
  }
  return matrix;
}

export function buildEvolution(results, fit) {
  const byId = new Map(fit.nodes.map((n) => [n.id, n]));
  return VERSIONS.map((v) => {
    const recs = OPPONENTS.map((o) => results[v]?.[o]).filter(Boolean);
    const games = recs.reduce((a, r) => a + r.games, 0);
    const score = recs.reduce((a, r) => a + r.score, 0);
    const pooled = wilson(games, score);
    const meanWr = recs.length ? score / games : null;
    const perOpp = {};
    for (const o of OPPONENTS) {
      const r = results[v]?.[o];
      perOpp[o] = r ? { games: r.games, winrate: r.winrate, ciLower: r.ci95.lower, ciUpper: r.ci95.upper } : null;
    }
    const node = byId.get(v);
    return {
      version: v,
      elo: node?.elo ?? null,
      eloLower: node?.eloLower ?? null,
      eloUpper: node?.eloUpper ?? null,
      meanWinrate: meanWr != null ? Number(meanWr.toFixed(6)) : null,
      meanCiLower: pooled.lower,
      meanCiUpper: pooled.upper,
      games,
      wins: Number(score.toFixed(2)),
      perOpponent: perOpp,
      weightsTrainedAt: recs[0]?.weightsTrainedAt || null,
      weightsDim: recs[0]?.weightsDim ?? null,
      note: recs[0]?.note || null,
    };
  });
}

// 部署版门禁：每个对手胜率 >0.5 且 CI 下界 >0.5。
export function deployedGate(results) {
  const rows = OPPONENTS.map((o) => {
    const r = results[DEPLOYED_VERSION]?.[o];
    if (!r) return { opponent: o, pass: false, reason: '结果缺失', winrate: null, ciLower: null, ciUpper: null, games: 0 };
    const pass = r.winrate > 0.5 && r.ci95.lower > 0.5 && r.failures === 0;
    return {
      opponent: o, pass,
      reason: pass ? '胜率 >0.5 且 CI 下界 >0.5、无桥接失败' : '未过线（胜率/CI/失败）',
      winrate: r.winrate, ciLower: r.ci95.lower, ciUpper: r.ci95.upper, games: r.games,
    };
  });
  return { version: DEPLOYED_VERSION, allPass: rows.every((r) => r.pass), rows };
}

// 版本 vs 部署版（同一组 bot 合并胜率，两比例 z 检验，指示性）。
export function versionVsDeployed(results) {
  const dep = results[DEPLOYED_VERSION];
  const out = {};
  for (const v of VERSIONS) {
    if (v === DEPLOYED_VERSION) { out[v] = { diff: 0, z: 0, p: 1, significant: false, note: '部署版本本身' }; continue; }
    let n1 = 0, x1 = 0, n2 = 0, x2 = 0;
    for (const o of OPPONENTS) {
      const a = results[v]?.[o], b = dep?.[o];
      if (!a || !b) continue;
      n1 += a.games; x1 += a.score; n2 += b.games; x2 += b.score;
    }
    const t = twoPropZ(x1, n1, x2, n2);
    out[v] = {
      ...t,
      gamesA: n1, scoreA: Number(x1.toFixed(2)), gamesB: n2, scoreB: Number(x2.toFixed(2)),
      note: t.significant ? '合并胜率差异在 0.05 水平显著（指示性，对手池相同、对局相关）' : '合并胜率差异未达 0.05 显著水平',
    };
  }
  return out;
}

// ---------- SoloStone 100M 进度 ----------

export function loadSolo100M() {
  const status = readJsonSafe(path.join(ROOT, 'training/v71/solo/status.json'));
  const ledger = readJsonSafe(path.join(ROOT, 'training/v71/solo/ledger.json'));
  const src = status || ledger;
  if (!src) return { available: false, note: '未找到 training/v71/solo/status.json 或 ledger.json' };
  const target = Number(src.targetGames) || 100_000_000;
  const total = Number(src.totalGames ?? src.cumGames ?? 0);
  const pct = target > 0 ? Number((total / target * 100).toFixed(3)) : null;
  const gps = Number(src.gamesPerSec ?? src.rollingGamesPerSec ?? src.sessionGamesPerSec ?? 0);
  const etaSec = Number(src.etaSec ?? 0);
  return {
    available: true,
    targetGames: target,
    totalGames: total,
    percent: pct,
    gamesPerSec: gps,
    processes: Number(src.processes ?? ledger?.policyBreakdown ? 3 : null),
    workers: Number(src.workers ?? null),
    failures: Number(src.failures ?? 0),
    etaSec,
    etaHuman: etaSec > 0 ? formatEta(etaSec) : null,
    updatedAt: src.updatedAt || null,
    source: status ? 'training/v71/solo/status.json' : 'training/v71/solo/ledger.json',
    note: src.note || null,
  };
}

function formatEta(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// ---------- 卡组理解力（优先 v72，回退 v71） ----------

export function loadDeckEval() {
  const v72 = path.join(ROOT, 'training/v72/deck/eval.json');
  const v71 = path.join(ROOT, 'training/v71/deck/eval.json');
  const file = fs.existsSync(v72) ? v72 : v71;
  const raw = readJsonSafe(file);
  if (!raw) return { available: false, note: '未找到卡组评测文件（v72 优先，回退 v71）' };

  // 固定用 N=12 作为页面摘要点，避免选中全揭示（N=150）时被 8 套固定 Solo 模板重复样本显著抬高。
  // 库内=新 441 库口径；OOD=旧 433 holdout 口径（n=17,494，与 v7.1 可比）；另保留旧库内 n=30 口径。
  const pickAt = (block, key) => {
    const cell = block?.[key];
    if (!cell) return null;
    const g = (k) => cell[k]?.new ?? cell[k]?.baseline ?? null;
    return {
      revealPoint: key,
      top1: g('top1'), top5: g('top5'),
      recall: g('recall'), jaccard: g('jaccard'),
      predRecall: g('predRecall'), predJaccard: g('predJaccard'), predAccuracy: g('predAccuracy'),
      strictRecall: g('strictRecall'), strictJaccard: g('strictJaccard'),
      entropy: g('entropy'),
    };
  };

  const library = pickAt(raw.library, 'N=12');
  const ood = pickAt(raw.legacyCaliber?.ood, 'N=12');
  const oodN3 = pickAt(raw.legacyCaliber?.ood, 'N=3');
  const legacyLibrary = pickAt(raw.legacyCaliber?.library, 'N=12');
  const overall = pickAt(raw.overall, 'N=12');

  const model = raw.model || {};
  const timing = raw.timing?.new || raw.timing?.baseline || null;

  return {
    available: true,
    source: path.relative(ROOT, file),
    generatedAt: raw.generatedAt || null,
    model: {
      version: model.version || null,
      trainedAt: model.trainedAt || null,
      nSamples: model.nSamples ?? raw.counts?.scored ?? null,
    },
    counts: raw.counts || null,
    library, ood, oodN3, legacyLibrary, overall,
    note: '库内/新库 Top-1 与 30 张一致率来自新 441 库口径（17,494 条样本全部来自 8 套固定 Solo 模板，存在重复模板抬高，不代表全职业泛化）；泛化重点看旧 433 holdout OOD（n=17,494）：N=3 Jaccard 0.2834（≥0.25 达标）、N=12 Jaccard 0.4841、strict 0.3227、30 张完全一致率 0（真值模板被排除）。旧库内 n=30 的 N=12 30 张完全一致率 0.0667（v7.1 为 0）。',
    timing: timing ? { samples: timing.samples, median: timing.median, p95: timing.p95, max: timing.max } : null,
    gap: raw.gap?.new || null,
    method: raw.method || null,
  };
}

// ---------- 汇总装配 ----------

export function assembleStrength() {
  const { results, rawFiles, missing } = loadResults();
  const fit = fitBradleyTerry(results);
  const matrix = buildMatrix(results);
  const evolution = buildEvolution(results, fit);
  const gate = deployedGate(results);
  const vsDeployed = versionVsDeployed(results);
  const solo = loadSolo100M();
  const deck = loadDeckEval();

  const highest = [...fit.nodes].filter((n) => n.kind === 'version' && n.elo != null).sort((a, b) => b.elo - a.elo)[0];

  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    anchor: { node: ANCHOR_NODE, elo: ANCHOR_ELO },
    method: fit.method,
    engine: ENGINE,
    deployed: {
      version: DEPLOYED_VERSION,
      weightsTrainedAt: results[DEPLOYED_VERSION]?.[OPPONENTS[0]]?.weightsTrainedAt || null,
      weightsFile: results[DEPLOYED_VERSION]?.[OPPONENTS[0]]?.weightsFile || null,
      gate,
    },
    highestVersion: highest ? { id: highest.id, elo: highest.elo, eloLower: highest.eloLower, eloUpper: highest.eloUpper } : null,
    nodes: fit.nodes,
    matrix,
    evolution,
    vsDeployed,
    solo100m: solo,
    deck,
    rawFiles,
    missing,
    limitations: [
      'Elo/强度为有限对局下的 Bradley-Terry 近似估计；样本量不同导致 95% CI 宽度不同，不能跨版本直接当成精确排名。',
      '当前评测只有“版本 vs 内置 bot”的对局，没有版本 vs 版本、bot vs bot 对局；版本间强弱由对同一组 bot 的表现间接推断，存在共同对手偏差。',
      'v6.4 为 16 维旧权重：在当前 20 维特征下缺失权重按现有 positionLogit 行为补 0，并非原生 20 维口径，与 20 维版本的对比需谨慎。',
      'v7.1 的 policyModel MLP 不被本 --weights 评测入口使用；本报告中的 v7.1 仅代表其 vModel 逻辑回归分量。',
      '内置 bot（random/greedy/score/mcts）强度不等同于天梯真实玩家；卡组池为 8 套原版职业牌组，外推到其他牌组/环境需另行评测。',
      '两比例 z 检验基于同一组对手、对局相关，仅作显著性指示，不替代独立头对头对局。',
      'HearthPilot 离线权重可加载且 HP 自对弈 100 局 0 错误，但缺 KAMIDAI 状态编码/跨引擎桥接，未进行对局评估（docs/v72-hearthpilot.md），因此不进入本榜与胜率矩阵。',
    ],
  };
}
