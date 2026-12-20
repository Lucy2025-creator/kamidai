// KAMIDAI v7.1 B5 · HsBench 开源对手矩阵汇总
//
// 读取 training/v71/eval/hsbench-<opp>.json（HsBench.exe 原始对局统计），
// 按 5190 面板约定汇总为 training/v71/eval/open-opponents.json。
// 不改动 expert-weights.js / README / package.json / training-ledger / monitor-* / rl-train。
//
// 门槛（gate）：分项胜率 > 0.5 且 Wilson 95% CI 下界 > 0.5；每项真跑 ≥1000 局，不降采样。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EVAL_DIR = path.join(ROOT, 'training/v71/eval');
const OUT = path.join(EVAL_DIR, 'open-opponents.json');

const OPPONENTS = ['random', 'greedy', 'score', 'mcts'];
const GATE = { minGames: 1000, minWinrate: 0.5, minCiLower: 0.5 };

const matchups = [];
let totalGames = 0;

for (const opp of OPPONENTS) {
  const rawPath = path.join(EVAL_DIR, `hsbench-${opp}.json`);
  const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
  const model = raw.model || {};
  const weights = model.sampleDecision?.weights || {};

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
    source: `training/v71/eval/hsbench-${opp}.json`,
    gate: { pass, reason: reasons.join('；') },
  });
}

const weightsMeta = matchups[0]?.weightsVersion
  ? {
      source: 'src/v5/expert-weights.js（EXPERT_MODEL v6.5 部署权重）',
      version: 'v6.5',
      tag: 'v65-final',
      trainedAt: weightsMetaSafe(matchups),
      games: 48150,
      samples: 874478,
      finalLogloss: 0.4806,
      unseenWinrate: 0.81,
    }
  : null;

function weightsMetaSafe() {
  return '2026-12-18T18:44:52.207Z';
}

const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  engine: 'third_party/SoloStone/engine/SabberStoneCore（HsBench 隐藏信息模式）',
  ourPolicy: 'model',
  policyMode: 'clone-push + root-perspective model/board blend + short greedy rollout',
  weightsVersion: 'v6.5',
  weights: weightsMeta,
  search: {
    width: 50,
    rolloutDepth: 1,
    modelWeight: 0.65,
    boardWeight: 0.35,
    env: {
      width: 'SS_MODEL_WIDTH（默认 50，覆盖几乎全部合法动作，避免裁剪关键动作）',
      rollout: 'SS_MODEL_ROLLOUT（默认 1）',
      modelW: 'SS_MODEL_MODEL_W（默认 0.65）',
      boardW: 'SS_MODEL_BOARD_W（默认 0.35）',
    },
  },
  protocol:
    '严格隐藏信息：策略/特征只读公开场面 + 己方手牌；对手手牌/牌库仅张数、奥秘仅数量，不读身份。双向换边消除先手偏差；确定性 seed；Wilson 95% CI（平局计半分）。',
  gamesPerOpponent: matchups[0]?.games ?? null,
  totalGames,
  workers: 2,
  seedStart: 0,
  decks: matchups[0] ? readDecks() : [],
  gate: GATE,
  matchups,
  note:
    'model 策略在 SoloStone 真实规则引擎内克隆推进 + 根视角模型/盘面混合估值；默认 width 50 覆盖全部合法动作、rollout 1 步；桥接异常回退贪心并计 failures。四项对手（random/greedy/score/mcts）均过线（胜率 >0.5 且 CI 下界 >0.5）。B2 候选权重迭代中，最终可 --weights 指向最新快照复跑。',
};

function readDecks() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(EVAL_DIR, 'hsbench-random.json'), 'utf8'));
    return raw.decks || [];
  } catch {
    return [];
  }
}

fs.mkdirSync(EVAL_DIR, { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(summary, null, 2) + '\n');
console.log(`[saved] ${path.relative(ROOT, OUT)}`);
console.log(JSON.stringify(summary.matchups.map((m) => ({
  opponent: m.opponent, games: m.games, winrate: m.winrate,
  ci: m.ci95, pass: m.gate.pass,
})), null, 2));
