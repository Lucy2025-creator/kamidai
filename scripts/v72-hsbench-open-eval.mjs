// KAMIDAI v7.2 · HsBench 开源对手矩阵汇总 + 与 v7.1 对比
//
// 读取 training/v72/hsbench/hsbench-<opp>.json（HsBench.exe 原始对局统计），
// 生成 training/v72/hsbench/open-opponents.json（5190 面板结构）与
// training/v72/hsbench/summary.json（参数、耗时、CI、对比 v7.1 的 Δ、局限）。
// 不改动 expert-weights.js / README / package.json / training-ledger / monitor-* / rl-train。
//
// 门槛（gate）：分项胜率 > 0.5 且 Wilson 95% CI 下界 > 0.5；每项真跑 ≥1000 局，不降采样。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EVAL_DIR = path.join(ROOT, 'training/v72/hsbench');
const V71_DIR = path.join(ROOT, 'training/v71/eval');

const OPPONENTS = ['random', 'greedy', 'score', 'mcts'];
const GATE = { minGames: 1000, minWinrate: 0.5, minCiLower: 0.5 };

// 本次最终采用配置（与 ModelPolicy.cs 默认值一致）。
const CONFIG = {
  width: 50,
  rolloutDepth: 1,
  modelWeight: 0.65,
  boardWeight: 0.35,
  minimax: 0,
  enriched: 0,
  note: '未找到相对 v7.1 的稳健提升，保留 v7.1 默认配置（width 50 / rollout 1 / 0.65·model + 0.35·board）；minimax 与增强盘面为默认关闭的实验分支。',
};

// 探针标签 → 配置说明（全部为 vs score，512 局，seed0；标注 seed2 的为换 seed 复核）。
const PROBE_LABELS = {
  'probe-base-score': { desc: 'v7.1 默认 0.65·model + 0.35·board，rollout 1', seed: 0 },
  'probe-base-seed2': { desc: 'v7.1 默认（换 seed 1000 复核）', seed: 1000 },
  'probe-ro2': { desc: '0.65/0.35，rollout 2', seed: 0 },
  'probe-ro3': { desc: '0.65/0.35，rollout 3', seed: 0 },
  'probe-board65': { desc: '0.35·model + 0.65·board，rollout 1', seed: 0 },
  'probe-boardOnly': { desc: '纯盘面（model 0 / board 1）', seed: 0 },
  'probe-modelOnly': { desc: '纯模型（model 1 / board 0）', seed: 0 },
  'probe-mix50': { desc: '0.5/0.5，rollout 1', seed: 0 },
  'probe-mix25': { desc: '0.25·model + 0.75·board，rollout 0', seed: 0 },
  'probe-mix35-ro2': { desc: '0.35/0.65，rollout 2', seed: 0 },
  'probe-mix35-s1': { desc: '0.35/0.65，rollout 0', seed: 0 },
  'probe-mix35-s1-seed2': { desc: '0.35/0.65，rollout 0（换 seed 1000 复核）', seed: 1000 },
  'probe-mix30': { desc: '0.30·model + 0.70·board，rollout 0', seed: 0 },
  'probe-mix40': { desc: '0.40·model + 0.60·board，rollout 0', seed: 0 },
  'probe-mm1-k5': { desc: '2-ply minimax，对手分支 K=5，0.35/0.65，rollout 0', seed: 0 },
  'probe-mm1-k3': { desc: '2-ply minimax，对手分支 K=3，0.35/0.65，rollout 0', seed: 0 },
  'probe-mm1-k8': { desc: '2-ply minimax，对手分支 K=8，0.35/0.65，rollout 0', seed: 0 },
  'probe-enr-base': { desc: '增强盘面（关键词加成）+ 默认混合', seed: 0 },
  'probe-enr-mix35': { desc: '增强盘面 + 0.35/0.65，rollout 0', seed: 0 },
};

function loadProbes() {
  const out = [];
  for (const [file, label] of Object.entries(PROBE_LABELS)) {
    const p = path.join(EVAL_DIR, `${file}.json`);
    if (!fs.existsSync(p)) continue;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    out.push({
      tag: file.replace('probe-', ''),
      config: label.desc,
      seed: label.seed,
      games: raw.games,
      wins: raw.wins,
      losses: raw.losses,
      draws: raw.draws,
      winrate: raw.winrate,
      ci95: { lower: raw.ci95Lower, upper: raw.ci95Upper },
      avgTurns: raw.avgTurns,
      avgDecisionMs: raw.avgDecisionMs,
      failures: raw.failures,
      wallSeconds: raw.wallSeconds ?? null,
    });
  }
  return out.sort((a, b) => b.winrate - a.winrate);
}

// v7.1 基线（training/v71/eval/open-opponents.json），用于 Δ 对比。
function loadV71() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(V71_DIR, 'open-opponents.json'), 'utf8'));
    const map = {};
    for (const m of raw.matchups || []) map[m.opponent] = m;
    return map;
  } catch {
    return {};
  }
}

const v71 = loadV71();
const matchups = [];
let totalGames = 0;

for (const opp of OPPONENTS) {
  const rawPath = path.join(EVAL_DIR, `hsbench-${opp}.json`);
  if (!fs.existsSync(rawPath)) continue;
  const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
  const model = raw.model || {};

  const pass =
    raw.games >= GATE.minGames &&
    raw.winrate > GATE.minWinrate &&
    raw.ci95Lower > GATE.minCiLower;

  const reasons = [];
  if (raw.games < GATE.minGames) reasons.push(`对局 ${raw.games} < ${GATE.minGames}`);
  if (raw.winrate <= GATE.minWinrate) reasons.push(`胜率 ${raw.winrate} ≤ 0.50`);
  if (raw.ci95Lower <= GATE.minCiLower) reasons.push(`CI 下界 ${raw.ci95Lower} ≤ 0.50`);
  if (pass) reasons.push(`对局 ${raw.games}≥${GATE.minGames}；CI 下界 ${raw.ci95Lower}>0.50；胜率 ${raw.winrate}>0.50`);

  totalGames += raw.games;
  const prev = v71[opp];
  const delta = prev ? Math.round((raw.winrate - prev.winrate) * 10000) / 10000 : null;

  matchups.push({
    opponent: opp,
    ourPolicy: 'model',
    games: raw.games,
    wins: raw.wins,
    losses: raw.losses,
    draws: raw.draws,
    winrate: raw.winrate,
    ci95: { lower: raw.ci95Lower, upper: raw.ci95Upper },
    avgTurns: raw.avgTurns,
    avgDecisionMs: raw.avgDecisionMs,
    avgDepth: model.avgDepth ?? 1,
    avgRollouts: model.avgRollouts ?? null,
    avgWidth: model.avgWidth ?? null,
    failures: raw.failures,
    decisions: model.decisions ?? 0,
    wallSeconds: raw.wallSeconds ?? null,
    weightsVersion: model.weightsVersion || null,
    source: `training/v72/hsbench/hsbench-${opp}.json`,
    v71: prev ? { winrate: prev.winrate, ci95: prev.ci95, deltaWinrate: delta } : null,
    gate: { pass, reason: reasons.join('；') },
  });
}

const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  engine: 'third_party/SoloStone/engine/SabberStoneCore（HsBench 隐藏信息模式）',
  ourPolicy: 'model',
  weightsVersion: 'v6.5',
  config: CONFIG,
  protocol:
    '严格隐藏信息：策略/特征只读公开场面 + 己方手牌；对手手牌/牌库仅张数、奥秘仅数量，不读身份。双向换边消除先手偏差；确定性 seed；Wilson 95% CI（平局计半分）。',
  gamesPerOpponent: matchups[0]?.games ?? null,
  totalGames,
  workers: 2,
  seedStart: 0,
  gate: GATE,
  matchups,
  probes: loadProbes(),
  note: CONFIG.note,
};

fs.mkdirSync(EVAL_DIR, { recursive: true });
fs.writeFileSync(path.join(EVAL_DIR, 'open-opponents.json'), JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(path.join(EVAL_DIR, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(`[saved] training/v72/hsbench/open-opponents.json`);
console.log(`[saved] training/v72/hsbench/summary.json`);
console.log(JSON.stringify(matchups.map((m) => ({
  opponent: m.opponent, games: m.games, winrate: m.winrate,
  ci: m.ci95, delta: m.v71?.deltaWinrate, pass: m.gate.pass,
})), null, 2));
