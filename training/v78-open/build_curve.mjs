// KAMIDAI v7.8 · 弱项对手提升曲线合并（基线 round-3 + 接线检查点）
//
// 基线：training/v77/open-eval/summary.json（round-3，6/6 各 1024 局，Wilson 95%CI）。
// 检查点：training/v77/open-eval/v78-wiring-ckpt.json（课程控制器接通后的一轮真实对局；
//         本进程未做权重更新，胜率只反映当前权重在课程采样下的表现，不代表训练提升）。
// 输出：training/v78-open/curve-checkpoints/improvement-curve.json
//
// 诚实口径：检查点样本量以评测实际局数为准；未达 1024/对手 的曲线点标 smallSample=true，
// 不据此下“提升/压制”结论。训练若干轮后的曲线点待真实权重更新后补采。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const V78_DIR = __dirname;

const BASELINE = path.join(ROOT, 'training', 'v77', 'open-eval', 'summary.json');
const CKPT = path.join(ROOT, 'training', 'v77', 'open-eval', 'v78-wiring-ckpt.json');
const BASELINE_V78 = path.join(ROOT, 'training', 'v77', 'open-eval', 'v78-baseline.json');
const OUT_DIR = path.join(V78_DIR, 'curve-checkpoints');
const OUT = path.join(OUT_DIR, 'improvement-curve.json');

const TARGETS = ['uct-strong', 'score', 'greedy'];

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

const baseline = readJson(BASELINE, { matchups: [] });
const ckpt = readJson(CKPT, { matchups: [] });
const baselineV78 = readJson(BASELINE_V78, { matchups: [] });

function byOpponent(list) {
  const m = {};
  for (const x of list || []) m[x.opponent] = x;
  return m;
}

const b = byOpponent(baseline.matchups);
const c = byOpponent(ckpt.matchups);
const b78 = byOpponent(baselineV78.matchups);

function pointFrom(m, label, source, caveat) {
  if (!m) return null;
  return {
    label, n: m.games, wins: m.wins, draws: m.draws, losses: m.losses,
    winrate: m.winrate, ci: m.wilson95, failures: m.failures,
    smallSample: m.games < 1024, source, caveat,
  };
}

const points = TARGETS.map((opp) => {
  const baselinePoint = pointFrom(b[opp], '接入课程前基线（round-3，14m-v3best/CUDA）',
    'training/v77/open-eval/summary.json',
    '协议差异：round-3 受测侧为 14m-v3best、CUDA 侧车；与本轮 v78-best/CPU 权重不同，胜率不可直接相减。');
  const checkpointPoint = pointFrom(c[opp], '控制器接线检查点（权重未更新，非训练提升）',
    'training/v77/open-eval/v78-wiring-ckpt.json',
    '本检查点由既有 v77 评测 harness 在 v78 接线路径下驱动真实 SoloStone 对局；受保护 V77 训练主循环尚未调用课程控制器，无 PPO/权重更新。胜率与基线的差不构成提升证据；192 局未走控制器采样。');
  const v78BaselinePoint = pointFrom(b78[opp], 'v78-best 当前权重基线（本轮）',
    'training/v77/open-eval/v78-baseline.json',
    '受测侧为 V77Net weights-v78-full-best.pt；局数以实际完赛为准，未达 1024/对手 标 smallSample=true，不做显著判定。');
  return {
    opponent: opp,
    baseline: baselinePoint,
    checkpoint: checkpointPoint,
    v78Baseline: v78BaselinePoint,
    pendingPostTraining: true,
    pendingNote: '训练若干轮、权重实际更新并经评测 ≥1024 局/对手后，再追加 post-training 曲线点；当前不得用离线指标或小样本冒充。',
  };
});

const report = {
  schema: 'v78-improvement-curve/1',
  generatedAt: new Date().toISOString(),
  subject: 'v78-best（weights-v78-full-best.pt）',
  targets: TARGETS,
  protocol: {
    hiddenInfo: true,
    sideSwap: '每牌组 g1 受测方先手 / g2 受测方后手（同种子）',
    ci: 'Wilson 95%',
    baselineSeedBase: baseline.protocol?.seedBase,
    checkpointSeedBase: ckpt.protocol?.seedBase,
    v78BaselineSeedBase: baselineV78.protocol?.seedBase,
    baselineDevice: baseline.protocol?.device,
    checkpointDevice: ckpt.protocol?.device,
    v78BaselineDevice: baselineV78.protocol?.device,
  },
  points,
  status: {
    baselineComplete: TARGETS.every((o) => b[o] && b[o].games >= 1024),
    checkpointAvailable: TARGETS.some((o) => c[o]),
    v78BaselineComplete: TARGETS.every((o) => b78[o] && b78[o].games >= 1024),
    v78BaselineGames: Object.fromEntries(TARGETS.map((o) => [o, b78[o]?.games ?? 0])),
    postTrainingComplete: false,
    postTrainingGames: 0,
    postCandidateWeights: [],
    note: '基线 round-3 为 14m-v3best/CUDA（协议不同，不可直接相减）；v78-best 基线为本轮当前权重；post-training 曲线点待真实训练轮次产出候选权重后补采，当前无 candidate .pt。',
  },
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({ ok: true, out: OUT, points: points.map((p) => ({ opponent: p.opponent, baseline: p.baseline?.games, checkpoint: p.checkpoint?.games ?? null })) }, null, 2));
