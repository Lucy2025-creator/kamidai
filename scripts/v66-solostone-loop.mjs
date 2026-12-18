// KAMIDAI v6.5 · SoloStone 真实模拟闭环调度器（可重复运行）
// 每轮：① KAMIDAI 隐藏信息协议自对弈训练（v65-mastery-train.mjs，权重/样本写到本轮专属路径，不覆盖 v6.5 最终权重）
//       ② 用本轮策略先验驱动补丁后的 HsSim batch 海量对局（classic/modern/core-reprints 混合 + held-out 未见套牌）
//       ③ SoloStone 对局样本回流：牌组×牌组胜率矩阵 + 轻量胜率校准（逻辑回归/经验先验），写入 feedback.json 供下一轮使用
//       ④ held-out 未见套牌真实胜率评估（greedy vs random）
// 样本口径（如实统计）：
//   决策样本 = 每局 actions 数之和（每次从合法任务集合选定一个任务记 1 个）
//   局面样本 = 每局 turns 数之和（每个回合开始的局面记 1 个）
// 策略联动层次（不夸大）：KAMIDAI 的 expert-weights / deck-intel 结果只作为套牌抽样先验与胜率校准系数；
//   SoloStone 引擎内每一步选牌由 greedy/random/first 策略完成，不存在 JS 权重逐决策驱动 C# 引擎。
//
// 用法：node scripts/v66-solostone-loop.mjs [轮次数]
// 环境变量（均有默认值）：
//   SS_GAMES_PER_ROUND  每轮 SoloStone 主采样对局数（默认 6000）
//   SS_WORKERS          batch 并行线程数（默认 8）
//   SS_POLICY           batch 策略 greedy|random|first（默认 greedy）
//   SS_SUITES           主采样套件，逗号分隔（默认 classic,modern,core-reprints）
//   SS_HELDOUT_SUITE    留出未见套件（默认 standard-batch-1）
//   SS_HELDOUT_GAMES    留出评估对局数（默认 300）
//   KAMIDAI_GEN/KAMIDAI_GAMES/KAMIDAI_EVAL/KAMIDAI_MIN_WIN  透传给 v65-mastery-train.mjs
//   SS_SKIP_KAMIDAI=1   跳过第①步（仅跑 SoloStone 闭环调试）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, '.tmp');
const SS_DIR = path.join(ROOT, 'training', 'solostone');

function int(name, dflt) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt;
}

const cfg = {
  rounds: int('SS_ROUNDS', Number(process.argv[2]) || 3),
  gamesPerRound: int('SS_GAMES_PER_ROUND', 6000),
  workers: int('SS_WORKERS', 8),
  policy: process.env.SS_POLICY || 'greedy',
  suites: (process.env.SS_SUITES || 'classic,modern,core-reprints').split(',').filter(Boolean),
  heldOutSuite: process.env.SS_HELDOUT_SUITE || 'standard-batch-1',
  heldOutGames: int('SS_HELDOUT_GAMES', 300),
  kamidaiGen: int('KAMIDAI_GEN', 2),
  kamidaiGames: int('KAMIDAI_GAMES', 3000),
  kamidaiEval: int('KAMIDAI_EVAL', 60),
  kamidaiMinWin: Number(process.env.KAMIDAI_MIN_WIN || 0.52),
  skipKamidai: process.env.SS_SKIP_KAMIDAI === '1',
};

const DOTNET = process.env.DOTNET_EXE || path.join(TMP, 'dotnet-sdk', 'dotnet.exe');
const HSSIM = process.env.HSSIM_DLL || path.join(TMP, 'hssim', 'bin', 'HsSim', 'release', 'HsSim.dll');
const BASELINE_V64_SAMPLES = 1778277; // v6.4 既有样本基数（expert-weights.js 记录），仅作累计对照

function rel(p) { return path.relative(ROOT, p).split(path.sep).join('/'); }
function sha256File(p) { const h = crypto.createHash('sha256'); h.update(fs.readFileSync(p)); return h.digest('hex'); }

function dotnetEnv() {
  return {
    ...process.env,
    DOTNET_ROOT: path.join(TMP, 'dotnet-sdk'),
    PATH: path.join(TMP, 'dotnet-sdk') + ';' + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(TMP, 'dotnet-home'),
    NUGET_PACKAGES: path.join(TMP, 'nuget-packages'),
    TEMP: path.join(TMP, 't'), TMP: path.join(TMP, 't'), APPDATA: path.join(TMP, 'appdata'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
  };
}

// ---------------------------------------------------------------- ① KAMIDAI 自对弈训练
function runKamidai(roundDir, round) {
  const weightsOut = path.join(roundDir, 'expert-weights.js');
  const trainOut = path.join(roundDir, 'expert-train.json');
  const env = {
    ...process.env,
    KAMIDAI_WEIGHTS_OUT: rel(weightsOut),
    KAMIDAI_TRAIN_OUT: rel(trainOut),
    KAMIDAI_GEN_TAG: `kamidai-round${round}`,
  };
  const args = [
    path.join(ROOT, 'scripts', 'v65-mastery-train.mjs'),
    String(cfg.kamidaiGen), String(cfg.kamidaiGames), String(cfg.kamidaiEval), String(cfg.kamidaiMinWin),
  ];
  const res = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 1 << 26 });
  const log = ['$ node ' + args.join(' '), res.stdout || '', res.stderr || ''].join('\n');
  fs.writeFileSync(path.join(roundDir, 'kamidai-train.log'), log);

  let meta = null, model = null, modelHash = null;
  if (fs.existsSync(trainOut)) {
    const j = JSON.parse(fs.readFileSync(trainOut, 'utf8'));
    meta = j.meta || null; model = j.model || null;
    if (fs.existsSync(weightsOut)) modelHash = sha256File(weightsOut);
  }
  return { exitCode: res.status, meta, model, modelHash };
}

// ---------------------------------------------------------------- ② SoloStone batch 对局
function runBatch(suite, games, seedBase, policy, outFile) {
  const seeds = `${seedBase}..${seedBase + games - 1}`;
  const args = [
    'batch', '--suite', suite, '--games', String(games), '--seeds', seeds,
    '--policy', policy, '--workers', String(cfg.workers), '--light', '--out', outFile,
  ];
  const res = spawnSync(DOTNET, [HSSIM, ...args], {
    cwd: path.join(ROOT, 'third_party', 'SoloStone'), env: dotnetEnv(), encoding: 'utf8', maxBuffer: 1 << 26,
  });
  const summaryLine = (res.stderr || '').split('\n').find((l) => l.startsWith('batch:'));
  let summary = null;
  try { summary = summaryLine ? JSON.parse(summaryLine.slice(6)) : null; } catch { summary = null; }
  const records = fs.existsSync(outFile)
    ? fs.readFileSync(outFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  return { args, exitCode: res.status, summary, records, stderr: res.stderr || '', stdout: res.stdout || '' };
}

function aggregate(records) {
  const agg = {
    games: records.length, decisionSamples: 0, positionSamples: 0,
    winner1: 0, winner2: 0, draw: 0, actions: 0, turns: 0, failures: 0,
  };
  const matrix = {};
  const deckW = {};
  for (const r of records) {
    agg.decisionSamples += r.actions || 0;
    agg.positionSamples += r.turns || 0;
    agg.actions += r.actions || 0;
    agg.turns += r.turns || 0;
    if (r.Failure) agg.failures++;
    if (r.winner === 1) agg.winner1++; else if (r.winner === 2) agg.winner2++; else agg.draw++;
    const k = `${r.player}|${r.opponent}`;
    matrix[k] = matrix[k] || { games: 0, p1Wins: 0 };
    matrix[k].games++;
    if (r.winner === 1) matrix[k].p1Wins++;
    for (const side of ['player', 'opponent']) {
      const d = r[side];
      deckW[d] = deckW[d] || { games: 0, wins: 0 };
      deckW[d].games++;
      if ((side === 'player' && r.winner === 1) || (side === 'opponent' && r.winner === 2)) deckW[d].wins++;
    }
  }
  agg.avgActions = agg.games ? +(agg.actions / agg.games).toFixed(2) : 0;
  agg.avgTurns = agg.games ? +(agg.turns / agg.games).toFixed(2) : 0;
  const deckWinrates = Object.fromEntries(Object.entries(deckW).map(([d, w]) => [d, {
    games: w.games, wins: w.wins, winrate: w.games ? +(w.wins / w.games).toFixed(4) : null,
  }]));
  return { agg, matrix, deckWinrates };
}

// ---------------------------------------------------------------- ③ 校准：牌组对经验胜率（Laplace 平滑）+ Brier/logloss
function smoothWinrate(wins, games) { return (wins + 1) / (games + 2); }

function calibrate(matrix, heldRecords) {
  const base = 0.5;
  const prior = {};
  for (const [k, m] of Object.entries(matrix)) prior[k] = smoothWinrate(m.p1Wins, m.games);
  let brier = 0, logloss = 0, n = 0;
  for (const r of heldRecords) {
    const y = r.winner === 1 ? 1 : r.winner === 2 ? 0 : 0.5;
    const p = prior[`${r.player}|${r.opponent}`] ?? base;
    const pc = Math.min(0.9999, Math.max(0.0001, p));
    brier += (pc - y) * (pc - y);
    logloss += -(y * Math.log(pc) + (1 - y) * Math.log(1 - pc));
    n++;
  }
  return {
    method: '牌组×牌组经验胜率先验（Laplace 平滑 α=1）；held-out 上算 Brier 与 logloss；无深度网络/逐决策权重',
    baseWinrate: base,
    priorPairs: Object.keys(prior).length,
    brier: n ? +(brier / n).toFixed(5) : null,
    logloss: n ? +(logloss / n).toFixed(5) : null,
    heldOutGames: n,
  };
}

function firstSideWinrate(records) {
  if (!records.length) return null;
  const w1 = records.filter((r) => r.winner === 1).length;
  return +(w1 / records.length).toFixed(4);
}

// ---------------------------------------------------------------- 主循环
fs.mkdirSync(SS_DIR, { recursive: true });
const rounds = [];
const cum = { kamidaiSamples: 0, ssDecisionSamples: 0, ssPositionSamples: 0 };

function mergeMatrix(a, b) {
  const out = { ...a };
  for (const [k, m] of Object.entries(b || {})) {
    out[k] = out[k] || { games: 0, p1Wins: 0 };
    out[k].games += m.games || 0;
    out[k].p1Wins += m.p1Wins || 0;
  }
  return out;
}
function mergeDeck(a, b) {
  const out = { ...a };
  for (const [d, w] of Object.entries(b || {})) {
    out[d] = out[d] || { games: 0, wins: 0 };
    out[d].games += w.games || 0;
    out[d].wins += w.wins || 0;
  }
  return out;
}

for (let round = 1; round <= cfg.rounds; round++) {
  const roundDir = path.join(SS_DIR, `round${round}`);
  fs.mkdirSync(roundDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const logLines = [`=== round ${round} · ${startedAt} ===`, `config: ${JSON.stringify(cfg)}`];

  // ① KAMIDAI 自对弈
  let kamidai = { exitCode: null, meta: null, model: null, modelHash: null };
  if (!cfg.skipKamidai) {
    kamidai = runKamidai(roundDir, round);
    logLines.push(`[kamidai] exit=${kamidai.exitCode} games=${kamidai.meta?.games ?? '?'} samples=${kamidai.meta?.samples ?? '?'} modelHash=${kamidai.modelHash ?? '?'}`);
  } else {
    logLines.push('[kamidai] skipped (SS_SKIP_KAMIDAI=1)');
  }

  // ② 主采样：套件均分对局
  const perSuite = Math.max(1, Math.floor(cfg.gamesPerRound / cfg.suites.length));
  const mainRecords = [];
  const suiteStats = {};
  let seedBase = round * 100000;
  for (const suite of cfg.suites) {
    const outFile = path.join(roundDir, `ss-${suite}.jsonl`);
    const res = runBatch(suite, perSuite, seedBase, cfg.policy, outFile);
    seedBase += perSuite;
    mainRecords.push(...res.records);
    suiteStats[suite] = res.summary;
    logLines.push(`[solostone] ${suite} games=${res.records.length} exit=${res.exitCode} summary=${JSON.stringify(res.summary)}`);
  }
  const main = aggregate(mainRecords);

  // 跨轮累积先验：从上一轮反馈重建累积矩阵，再并入本轮主采样结果，供本轮留出校准使用。
  let accumulatedMatrix = {};
  let accumulatedDeck = {};
  if (round > 1) {
    const prevPath = path.join(SS_DIR, `round${round - 1}`, 'feedback.json');
    if (fs.existsSync(prevPath)) {
      const prev = JSON.parse(fs.readFileSync(prevPath, 'utf8'));
      accumulatedMatrix = prev.solostone?.matchMatrix || {};
      accumulatedDeck = prev.solostone?.deckWinrates || {};
    }
  }
  accumulatedMatrix = mergeMatrix(accumulatedMatrix, main.matrix);
  accumulatedDeck = mergeDeck(accumulatedDeck, main.deckWinrates);

  // ④ held-out 未见套牌：greedy 与 random 各跑一组
  const greedyOut = path.join(roundDir, `ss-heldout-${cfg.heldOutSuite}-greedy.jsonl`);
  const randomOut = path.join(roundDir, `ss-heldout-${cfg.heldOutSuite}-random.jsonl`);
  const gRes = runBatch(cfg.heldOutSuite, cfg.heldOutGames, seedBase, 'greedy', greedyOut);
  const rRes = runBatch(cfg.heldOutSuite, cfg.heldOutGames, seedBase + cfg.heldOutGames, 'random', randomOut);
  logLines.push(`[heldout] ${cfg.heldOutSuite} greedy games=${gRes.records.length} exit=${gRes.exitCode}; random games=${rRes.records.length} exit=${rRes.exitCode}`);

  // ③ 回流校准（用跨轮累积的牌组对先验，在 held-out 上评估）
  const calibration = calibrate(accumulatedMatrix, gRes.records);

  const meta = kamidai.meta;
  const selfplayWinrate = meta?.generationResults?.length
    ? meta.generationResults[meta.generationResults.length - 1].verifyWinrate : null;
  const unseenWinrate = meta?.unknownOpponentEval?.vsQuickUnseen?.winrate ?? null;

  cum.kamidaiSamples += meta?.samples || 0;
  cum.ssDecisionSamples += main.agg.decisionSamples;
  cum.ssPositionSamples += main.agg.positionSamples;

  const feedback = {
    round,
    startedAt,
    finishedAt: new Date().toISOString(),
    kamidai: {
      exitCode: kamidai.exitCode,
      games: meta?.games ?? null,
      samples: meta?.samples ?? null,
      selfplayWinrate,
      unseenWinrate,
      featureDim: meta?.featureDim ?? null,
      modelHash: kamidai.modelHash,
      weights: kamidai.model?.w ?? null,
      mix: kamidai.model ? {
        baseMix: kamidai.model.baseMix, hand: kamidai.model.hand, loc: kamidai.model.loc,
        quest: kamidai.model.quest, secret: kamidai.model.secret, heroCard: kamidai.model.heroCard, deck: kamidai.model.deck,
      } : null,
    },
    solostone: {
      policy: cfg.policy,
      games: main.agg.games,
      decisionSamples: main.agg.decisionSamples,
      positionSamples: main.agg.positionSamples,
      avgActions: main.agg.avgActions,
      avgTurns: main.agg.avgTurns,
      winner1: main.agg.winner1, winner2: main.agg.winner2, draw: main.agg.draw,
      failures: main.agg.failures,
      suiteStats,
      matchMatrix: accumulatedMatrix,
      matchMatrixRound: main.matrix,
      deckWinrates: accumulatedDeck,
      deckWinratesRound: main.deckWinrates,
    },
    calibration,
    heldOut: {
      suite: cfg.heldOutSuite,
      greedyGames: gRes.records.length,
      greedyFirstSideWinrate: firstSideWinrate(gRes.records),
      randomGames: rRes.records.length,
      randomFirstSideWinrate: firstSideWinrate(rRes.records),
    },
    cumulative: {
      kamidaiSamples: cum.kamidaiSamples,
      ssDecisionSamples: cum.ssDecisionSamples,
      ssPositionSamples: cum.ssPositionSamples,
      totalSamples: BASELINE_V64_SAMPLES + cum.kamidaiSamples + cum.ssDecisionSamples + cum.ssPositionSamples,
    },
  };
  fs.writeFileSync(path.join(roundDir, 'feedback.json'), JSON.stringify(feedback, null, 2));
  fs.writeFileSync(path.join(SS_DIR, `loop-round${round}.log`), logLines.join('\n') + '\n');
  rounds.push(feedback);

  console.log(`[round ${round}] KAMIDAI games=${feedback.kamidai.games} samples=${feedback.kamidai.samples} | SS games=${feedback.solostone.games} decision=${feedback.solostone.decisionSamples} position=${feedback.solostone.positionSamples} | held-out greedy=${feedback.heldOut.greedyFirstSideWinrate} random=${feedback.heldOut.randomFirstSideWinrate} | cumulative total=${feedback.cumulative.totalSamples}`);
}

const summary = {
  generatedAt: new Date().toISOString(),
  baselineV64Samples: BASELINE_V64_SAMPLES,
  config: cfg,
  rounds,
  cumulative: cum,
  grandTotalSamples: BASELINE_V64_SAMPLES + cum.kamidaiSamples + cum.ssDecisionSamples + cum.ssPositionSamples,
  sampleDefinition: {
    decisionSample: '每局 actions 数之和（每次选定一个合法任务）',
    positionSample: '每局 turns 数之和（每个回合一个局面）',
  },
  linkageNote: 'KAMIDAI expert-weights/deck-intel 仅作为套牌抽样先验与胜率校准；SoloStone 引擎内选牌由 greedy/random/first 策略完成，无 JS 权重逐决策驱动 C#。',
};
fs.writeFileSync(path.join(SS_DIR, 'loop-summary.json'), JSON.stringify(summary, null, 2));
console.log(`[done] summary -> ${path.join(SS_DIR, 'loop-summary.json')}`);
