// KAMIDAI v7.4 · 在线策略分布驱动 SoloStone 实时对局学习闭环（小规模实验入口）
//
// 端到端真实闭环：SoloStone/HsSim 逐步 oracle 桥接 → 策略网络合法动作概率分布（softmax + 温度 + Dirichlet 噪声 + 熵正则）
// → 回传动作推进 → 终局回报 + 逐步塑形 → 每局立即策略梯度/价值更新（actor-critic，KL 锚定参考策略，优先回放 + off-policy 修正）。
//
// 产物（training/v74/live-policy/）：
//   events.jsonl   每局事件（schema 见 v74-live-common.makeEvent）
//   status.json    运行状态：胜率/熵/loss/吞吐/GPU 设备/最近评测
//   curve.json     每 N 局滚动胜率/熵/价值 loss/策略 loss/评测分与 CI
//   run-summary.json  本次实验汇总（局数、吞吐、更新时间、曲线结论、引擎、GPU）
//   ablation.json  消融对照（随机策略 / 无搜索 visit 目标 / 无塑形奖励）
//
// 用法：
//   node scripts/v74-policy-live.mjs --games 500 --evalEvery 50 --evalGames 30
//   node scripts/v74-policy-live.mjs --ablation random-policy --games 120
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './v74-live-core.mjs';
import {
  resolveEngine, mkRng, atomicWrite, appendJsonl, detectReanalysisWeights,
} from './v74-live-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseArgs(a) {
  const o = {};
  for (let i = 2; i < a.length; i++) {
    const k = a[i];
    if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v)); }
  }
  return o;
}
const ARGS = parseArgs(process.argv);

const OUT_DIR = path.resolve(ROOT, ARGS.out || 'training/v74/live-policy');
const GAMES = Number(ARGS.games || 500);
const EVAL_EVERY = Number(ARGS.evalEvery || 50);
const EVAL_GAMES = Number(ARGS.evalGames || 30);
const BATCH = Number(ARGS.batch || 24);
const SEED = Number(ARGS.seed || 20261220);
const ABLATION = String(ARGS.ablation || 'none');
const ENGINE_PREF = String(ARGS.engine || 'auto');

const engine = resolveEngine();
const useSolostone = ENGINE_PREF !== 'js' && engine.available;

const ABLATION_OPTS = {
  none: { dirichletEps: 0.15, dirichletAlpha: 0.3, temperature: 1, shapingWeight: 0.3, entropyBeta: 0.02, policyDisabled: false },
  // 对照 A：策略网络退化为均匀随机（价值仍学习），检验策略梯度贡献
  'random-policy': { dirichletEps: 0, dirichletAlpha: 0.3, temperature: 1, shapingWeight: 0.3, entropyBeta: 0, policyDisabled: true },
  // 对照 B：无搜索/visit 目标与探索噪声（纯模型先验、无熵奖励）
  'no-search': { dirichletEps: 0, dirichletAlpha: 0.3, temperature: 1, shapingWeight: 0.3, entropyBeta: 0, policyDisabled: false },
  // 对照 C：无塑形奖励（仅终局胜负）
  'no-shaping': { dirichletEps: 0.15, dirichletAlpha: 0.3, temperature: 1, shapingWeight: 0, entropyBeta: 0.02, policyDisabled: false },
};
const runOpts = { ...ABLATION_OPTS[ABLATION], replayN: 16, lrV: 0.02, lrP: 0.02, klCoef: 0.05 };

fs.mkdirSync(OUT_DIR, { recursive: true });
const eventsPath = path.join(OUT_DIR, 'events.jsonl');
const statusPath = path.join(OUT_DIR, 'status.json');
const curvePath = path.join(OUT_DIR, 'curve.json');
const summaryPath = path.join(OUT_DIR, 'run-summary.json');
const ablationPath = path.join(OUT_DIR, 'ablation.json');

async function runExperiment(label, games, opts, seed) {
  const ctx = await C.initContext({ seed, weightsVersion: `v74-${label}`, ...opts });
  const initialEval = C.miniEval(ctx, { games: EVAL_GAMES, baseline: 'greedy', rng: mkRng(seed ^ 0x7777) });
  let prevEval = null;
  const course = { score: 0.35, greedy: 0.30, mcts: 0.15, league: 0.20 };

  let done = 0;
  while (done < games) {
    const n = Math.min(BATCH, games - done);
    const batchCfg = {
      exe: engine.exe, startSeed: seed + done, games: n, decks: C.DECKS,
      opponentBot: C.pickOpponent(course, mkRng(seed + done), ctx.league),
      opts: runOpts,
      onEvent: (ev) => { appendJsonl(eventsPath, ev); ctx.lastEvents.push(ev); },
    };
    const stats = useSolostone ? await C.driveSoloBatch(ctx, batchCfg) : await C.driveJsBatch(ctx, batchCfg);
    done += stats.games;

    if (done % EVAL_EVERY < BATCH || done >= games) {
      const ev = C.miniEval(ctx, { games: EVAL_GAMES, baseline: 'greedy', rng: mkRng(seed ^ 0x8888 + done) });
      const entry = {
        atGames: done,
        winrateAll: C.rollingWinrate(ctx, 100),
        winrateRecent100: C.rollingWinrate(ctx, 100),
        entropy: ctx.counters.updates ? +(ctx.counters.entropySum / ctx.counters.updates).toFixed(4) : null,
        valueLoss: ctx.counters.updates ? +(ctx.counters.valueLossSum / ctx.counters.updates).toFixed(4) : null,
        policyLoss: ctx.counters.updates ? +(ctx.counters.policyLossSum / ctx.counters.updates).toFixed(4) : null,
        evalScore: ev.winrate,
        evalDeltaInitial: +(ev.winrate - initialEval.winrate).toFixed(4),
        evalDeltaPrev: prevEval ? +(ev.winrate - prevEval.winrate).toFixed(4) : null,
        ci: ev.ci,
        evalVsBaseline: ev.baseline,
        gamesVsBaseline: ev.games,
      };
      C.pushCurve(ctx, entry);
      prevEval = ev;
    }
  }

  const status = C.buildStatus(ctx, { engine: useSolostone ? 'solostone' : 'js-engine', lastEval: prevEval });
  if (opts.persist !== false) {
    atomicWrite(statusPath, status);
    atomicWrite(curvePath, {
      schema: 'v7.4-onpolicy-curve-1', label, games, seed,
      engine: useSolostone ? 'solostone' : 'js-engine',
      initialEval, curve: ctx.curve,
    });
  }

  return {
    label, games: ctx.counters.games, decisions: ctx.counters.decisions,
    wins: ctx.counters.wins, losses: ctx.counters.losses, draws: ctx.counters.draws,
    throughput: status.throughput, entropy: status.entropy, losses: status.losses,
    lastEval: prevEval, initialEval, curve: ctx.curve,
    engine: status.engine, gpu: status.gpu,
  };
}

(async () => {
  const t0 = Date.now();
  console.log(`[v74-live] ablation=${ABLATION} games=${GAMES} engine=${useSolostone ? 'solostone(' + engine.tag + ')' : 'js-engine-fallback'} seed=${SEED} out=${path.relative(ROOT, OUT_DIR)}`);

  const main = await runExperiment(ABLATION === 'none' ? 'main' : ABLATION, GAMES, runOpts, SEED);
  const results = [main];

  // 消融对照（缩短局数；仅主跑之外补三组对照）
  if (ABLATION === 'none') {
    const ablationGames = Number(ARGS.ablationGames || 120);
    for (const key of ['random-policy', 'no-search', 'no-shaping']) {
      console.log(`[v74-live] ablation run: ${key} games=${ablationGames}`);
      const r = await runExperiment(key, ablationGames, { ...ABLATION_OPTS[key], persist: false }, SEED + key.length * 7919);
      results.push(r);
    }
  }

  const elapsedSec = (Date.now() - t0) / 1000;
  const summary = {
    generatedAt: new Date().toISOString(),
    schema: 'v7.4-onpolicy-run-summary-1',
    config: {
      games: GAMES, evalEvery: EVAL_EVERY, evalGames: EVAL_GAMES, batch: BATCH, seed: SEED,
      ablation: ABLATION, engine: main.engine, dirichletEps: runOpts.dirichletEps,
      shapingWeight: runOpts.shapingWeight, entropyBeta: runOpts.entropyBeta, replayN: runOpts.replayN,
    },
    engine: {
      used: main.engine,
      solostoneAvailable: engine.available, tag: engine.tag,
      note: main.engine === 'js-engine'
        ? '未发现可用 HsSim 二进制；本次闭环在 JS 引擎隐藏信息口径下跑通，不冒充 SoloStone。'
        : '对局内核为真实 SoloStone/HsSim 隐藏信息逐步桥接；策略-价值网络为 JS 侧前向/反传。',
    },
    gpu: main.gpu,
    main,
    ablations: results.slice(1),
    elapsedSec: Math.round(elapsedSec),
    throughput: main.throughput,
    conclusion: conclude(main),
    paths: {
      events: 'training/v74/live-policy/events.jsonl',
      status: 'training/v74/live-policy/status.json',
      curve: 'training/v74/live-policy/curve.json',
      runSummary: 'training/v74/live-policy/run-summary.json',
      ablation: 'training/v74/live-policy/ablation.json',
    },
  };
  atomicWrite(summaryPath, summary);
  atomicWrite(ablationPath, { schema: 'v7.4-onpolicy-ablation-1', generatedAt: new Date().toISOString(), results });

  console.log(`[v74-live] done games=${main.games} decisions=${main.decisions} gps=${main.throughput.gamesPerSec} updateMsAvg=${main.throughput.updateMsAvg} elapsed=${Math.round(elapsedSec)}s`);
  console.log(`[v74-live] curve last=${JSON.stringify(main.curve.slice(-1)[0] || null)}`);
})();

function conclude(main) {
  const last = main.curve.slice(-1)[0];
  if (!last) return '无曲线样本。';
  const delta = last.evalDeltaInitial ?? 0;
  if (delta > 0.05) return `评测分相对初始提升 ${(delta * 100).toFixed(1)}pp（CI ${last.ci.low}–${last.ci.high}），方向为正。`;
  if (Math.abs(delta) <= 0.05) return `评测分相对初始变化 ${(delta * 100).toFixed(1)}pp，处于小样本噪声区间；需更多局数复核。`;
  return `评测分相对初始下降 ${(-delta * 100).toFixed(1)}pp；检查奖励塑形/学习率/对手课程。`;
}
