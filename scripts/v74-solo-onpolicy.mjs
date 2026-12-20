// KAMIDAI v7.4 · 产线编排器：在线策略分布 on-policy SoloStone RL 闭环（100M 续跑）
//
// 从 training/v71/solo/{state,ledger,status}.json 恢复 nextSeed/totalGames，剩余局数由本管线续跑：
//   · 真实 SoloStone/HsSim 隐藏信息逐步 oracle 桥接（不可用时回退 JS 引擎并在账本/status 显式标注，不冒充 SoloStone）
//   · 每局：公开观测 + 己方手牌 + 合法动作 → 策略分布采样（温度 + Dirichlet + 熵正则）→ 回传推进 → 终局回报 + 塑形 → 立即策略梯度/价值更新
//   · 对手课程：score/greedy/mcts/League（历史快照池 PFSP），random=0；HP/外部强对手桥接未就绪前不伪造
//   · 每 N 局固定基线 mini-eval（vs greedy + vs 初始快照），曲线落 curve.json；reanalysis 权重自动检测热加载记录
//   · 增量回写 v71/solo ledger/status/state 的 onpolicy 计数、nextSeed、阶段配比与失败数
//
// 用法：
//   node scripts/v74-solo-onpolicy.mjs --games 1000 --evalEvery 100 --evalGames 30
//   node scripts/v74-solo-onpolicy.mjs --resume            # 续跑到 100M
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './v74-live-core.mjs';
import * as P from '../src/v5/v74-policy.js';
import { ensureOnnx, detectGpuCapability } from './v74-gpu-sidecar.mjs';
import {
  resolveEngine, mkRng, atomicWrite, appendJsonl, detectReanalysisWeights,
} from './v74-live-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const SOLO_DIR = path.join(ROOT, 'training', 'v71', 'solo');
const STATE_PATH = path.join(SOLO_DIR, 'state.json');
const LEDGER_PATH = path.join(SOLO_DIR, 'ledger.json');
const STATUS_PATH = path.join(SOLO_DIR, 'status.json');
const LIVE_DIR = path.join(ROOT, 'training', 'v74', 'live-policy');
const PIDS_PATH = path.join(LIVE_DIR, 'pids.json');

function parseArgs(a) {
  const o = { resume: true };
  for (let i = 2; i < a.length; i++) {
    const k = a[i];
    if (k === '--no-resume') { o.resume = false; continue; }
    if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v)); }
  }
  return o;
}
const ARGS = parseArgs(process.argv);

const TARGET = Number(ARGS.target || 100_000_000);
const GAMES_LIMIT = Number(ARGS.games || 0); // 0 = 跑到 TARGET
const BATCH = Number(ARGS.batch || 24);
const EVAL_EVERY = Number(ARGS.evalEvery || 100);
const EVAL_GAMES = Number(ARGS.evalGames || 30);
const ENGINE_PREF = String(ARGS.engine || 'auto');

fs.mkdirSync(LIVE_DIR, { recursive: true });
const eventsPath = path.join(LIVE_DIR, 'events.jsonl');
const statusPath = path.join(LIVE_DIR, 'status.json');
const curvePath = path.join(LIVE_DIR, 'curve.json');
const modelPath = path.join(LIVE_DIR, 'model.json');
const replayPath = path.join(LIVE_DIR, 'replay-samples.jsonl');

// ---------------- 账本恢复 ----------------

function loadJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

const ledger = ARGS.resume ? loadJson(LEDGER_PATH, null) : null;
const state = ARGS.resume ? loadJson(STATE_PATH, null) : null;
const status = ARGS.resume ? loadJson(STATUS_PATH, null) : null;

const startSeed = ledger?.checkpoint?.nextSeed || state?.nextSeed || 66153001;
const base = {
  totalGames: ledger?.totalGames ?? status?.totalGames ?? 66185000,
  newGames: ledger?.newGames ?? 0,
  decisions: ledger?.decisionSamples ?? 0,
  positions: ledger?.positionSamples ?? 0,
  failures: ledger?.failures ?? 0,
  onpolicy: ledger?.policyBreakdown?.onpolicy ?? { games: 0, decisions: 0, positions: 0 },
  stateDecisions: state?.decisions ?? 0,
  statePositions: state?.positionSamples ?? 0,
};

const engine = resolveEngine();
const useSolostone = ENGINE_PREF !== 'js' && engine.available;

const ctx = await C.initContext({
  seed: startSeed,
  weightsVersion: `v74-onpolicy-s${startSeed}`,
  reanalysisDir: path.join(ROOT, 'training', 'v74', 'reanalysis'),
  modelPath,
  replayPath,
});

const course = { score: 0.35, greedy: 0.30, mcts: 0.15, league: 0.20 }; // random=0
const runOpts = { dirichletEps: 0.15, dirichletAlpha: 0.3, temperature: 1, shapingWeight: 0.3, entropyBeta: 0.02, replayN: 16, lrV: 0.02, lrP: 0.02, klCoef: 0.05 };
const gpuCap = detectGpuCapability();

const initialEval = C.miniEval(ctx, { games: EVAL_GAMES, baseline: 'greedy', rng: mkRng(startSeed ^ 0x7777) });
let prevEval = null;
let lastPrevEval = null;
let lastReanalysis = ctx.reanalysis;

// ---------------- 账本增量回写 ----------------

function syncLedger(extra = {}) {
  const c = ctx.counters;
  const dg = c.games, dd = c.decisions;
  const totalGames = base.totalGames + dg;
  const newGames = base.newGames + dg;
  const nextSeed = startSeed + dg;
  const today = new Date().toISOString().slice(0, 10);

  const pb = ledger?.policyBreakdown || state?.policyBreakdown || {};
  const onpolicy = {
    games: (base.onpolicy.games || 0) + dg,
    decisions: (base.onpolicy.decisions || 0) + dd,
    positions: (base.onpolicy.positions || 0) + dd,
  };

  const ledgerOut = {
    ...(ledger || {}),
    schema: 1,
    source: 'solostone-hidden-train',
    realEngine: useSolostone ? 'SoloStone/HsSim/SabberStoneCore hidden-info' : 'JS-engine hidden-info fallback（非 SoloStone）',
    updatedAt: new Date().toISOString(),
    completedAt: totalGames >= TARGET ? new Date().toISOString() : null,
    historicalGames: ledger?.historicalGames ?? 32000,
    historical: ledger?.historical,
    newGames,
    totalGames,
    targetGames: TARGET,
    decisionSamples: base.decisions + dd,
    positionSamples: base.positions + dd,
    policyBreakdown: { ...pb, onpolicy },
    checkpoint: { nextSeed, lastBatchId: `b${String(dg).padStart(7, '0')}`, completedBatches: Math.ceil(dg / BATCH) },
    daily: { ...(ledger?.daily || {}), [today]: { games: newGames, decisions: base.decisions + dd, positions: base.positions + dd } },
    failures: base.failures + c.failures,
    pipeline: 'v74-on-policy',
    remainingGames: Math.max(0, TARGET - totalGames),
    engine: useSolostone ? 'solostone' : 'js-engine',
    course,
    reanalysis: lastReanalysis ? { round: lastReanalysis.round, file: lastReanalysis.file } : null,
    note: 'v74 在线策略分布 on-policy 管线续跑；random=0；对手课程 score/greedy/mcts/League；隐藏信息 0 泄漏。',
    ...extra.ledgerExtra,
  };
  atomicWrite(LEDGER_PATH, ledgerOut);

  const statusOut = {
    ...(status || {}),
    running: extra.running !== false,
    updatedAt: new Date().toISOString(),
    source: 'solostone-hidden-train',
    targetGames: TARGET,
    historicalGames: ledger?.historicalGames ?? 32000,
    sessionGames: c.games,
    cumGames: c.games,
    totalGames,
    gamesPerSec: ctx.counters.games > 0 ? +(ctx.counters.games / Math.max(1, (Date.now() - ctx.startedAt) / 1000)).toFixed(3) : 0,
    checkpoint: { nextSeed, lastBatchId: ledgerOut.checkpoint.lastBatchId, completedBatches: ledgerOut.checkpoint.completedBatches },
    decisionSamples: base.decisions + dd,
    positionSamples: base.positions + dd,
    failures: base.failures + c.failures,
    pipeline: 'v74-on-policy',
    remainingGames: ledgerOut.remainingGames,
    policyBreakdown: { onpolicy },
    engine: ledgerOut.engine,
    gpu: C.buildStatus(ctx, {}).gpu,
    lastEval: prevEval,
    course,
  };
  atomicWrite(STATUS_PATH, statusOut);

  const stateOut = {
    ...(state || {}),
    targetGames: TARGET,
    cumGames: base.newGames + dg,
    decisions: base.stateDecisions + dd,
    positionSamples: base.statePositions + dd,
    failures: base.failures + c.failures,
    nextSeed,
    policyBreakdown: { ...(state?.policyBreakdown || {}), onpolicy },
    pipeline: 'v74-on-policy',
  };
  atomicWrite(STATE_PATH, stateOut);
}

function writePids(childPids) {
  atomicWrite(PIDS_PATH, {
    orchestratorPid: process.pid,
    startedAt: new Date().toISOString(),
    engine: useSolostone ? 'solostone' : 'js-engine',
    engineTag: engine.tag,
    config: { target: TARGET, gamesLimit: GAMES_LIMIT, batch: BATCH, evalEvery: EVAL_EVERY, evalGames: EVAL_GAMES, course },
    children: childPids,
  });
}

// ---------------- 主循环 ----------------

let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

(async () => {
  console.log(`[v74-onpolicy] resume=${ARGS.resume} startSeed=${startSeed} baseTotal=${base.totalGames} target=${TARGET} gamesLimit=${GAMES_LIMIT} engine=${useSolostone ? 'solostone(' + engine.tag + ')' : 'js-engine-fallback'}`);
  writePids([]);

  let done = 0;
  const childPids = [];
  while (!stopping) {
    if (GAMES_LIMIT > 0 && done >= GAMES_LIMIT) break;
    if (base.totalGames + done >= TARGET) break;
    const n = Math.min(BATCH, GAMES_LIMIT > 0 ? GAMES_LIMIT - done : TARGET - base.totalGames - done);
    if (n <= 0) break;

    const opp = C.pickOpponent(course, mkRng(startSeed + done), ctx.league);
    const batchCfg = {
      exe: engine.exe, startSeed: startSeed + done, games: n, decks: C.DECKS,
      opponentBot: opp, opts: runOpts,
      onEvent: (ev) => { appendJsonl(eventsPath, ev); ctx.lastEvents.push(ev); },
    };
    const stats = useSolostone ? await C.driveSoloBatch(ctx, batchCfg) : await C.driveJsBatch(ctx, batchCfg);
    done += stats.games;

    // 每 N 局 mini-eval + League 快照 + reanalysis 热加载检测
    if (done % EVAL_EVERY < BATCH || done >= (GAMES_LIMIT || Infinity)) {
      lastPrevEval = prevEval;
      prevEval = C.miniEval(ctx, { games: EVAL_GAMES, baseline: 'greedy', rng: mkRng(startSeed ^ 0x8888 + done) });
      ctx.league.push({ name: `round-${ctx.league.length + 1}`, model: C.snapshot(ctx.model) });
      if (ctx.league.length > 8) ctx.league.shift();
      const ra = detectReanalysisWeights(path.join(ROOT, 'training', 'v74', 'reanalysis'));
      if (ra && (!lastReanalysis || ra.mtime !== lastReanalysis.mtime)) {
        lastReanalysis = ra;
        // 离线再分析权重热加载为 League 对手候选（不覆盖在线模型）；下一轮课程即可抽样。
        try {
          const raModel = P.deserialize(ra.candidate);
          ctx.league.push({ name: `reanalysis-${ra.round}`, model: raModel });
          if (ctx.league.length > 8) ctx.league.shift();
        } catch { /* 权重口径不符则跳过 */ }
      }

      C.pushCurve(ctx, {
        atGames: done, totalGames: base.totalGames + done,
        winrateAll: C.rollingWinrate(ctx, 100), winrateRecent100: C.rollingWinrate(ctx, 100),
        entropy: ctx.counters.updates ? +(ctx.counters.entropySum / ctx.counters.updates).toFixed(4) : null,
        valueLoss: ctx.counters.updates ? +(ctx.counters.valueLossSum / ctx.counters.updates).toFixed(4) : null,
        policyLoss: ctx.counters.updates ? +(ctx.counters.policyLossSum / ctx.counters.updates).toFixed(4) : null,
        evalScore: prevEval.winrate, evalDeltaInitial: +(prevEval.winrate - initialEval.winrate).toFixed(4),
        evalDeltaPrev: lastPrevEval ? +(prevEval.winrate - lastPrevEval.winrate).toFixed(4) : null, ci: prevEval.ci, opponent: opp,
        reanalysis: lastReanalysis?.round || null,
      });
      atomicWrite(curvePath, { schema: 'v7.4-onpolicy-curve-1', updatedAt: new Date().toISOString(), engine: useSolostone ? 'solostone' : 'js-engine', initialEval, curve: ctx.curve });
    }

    syncLedger({ running: !stopping });
    atomicWrite(modelPath, P.serialize(ctx.model, { weightsVersion: ctx.weightsVersion, opponentMix: course, notes: 'v74 on-policy checkpoint；resume 时优先加载。' }));
    ensureOnnx(gpuCap); // 模型更新后刷新 DML ONNX（若侧车就绪）
    const st = C.buildStatus(ctx, { engine: useSolostone ? 'solostone' : 'js-engine', lastEval: prevEval });
    atomicWrite(statusPath, st);
    writePids(childPids);

    console.log(`[v74-onpolicy] batch done=${done}/${GAMES_LIMIT || '∞'} games=${stats.games} decisions=${stats.decisions} gps=${st.throughput.gamesPerSec} eval=${prevEval ? prevEval.winrate : '—'} engine=${st.engine}`);
  }

  syncLedger({ running: false });
  console.log(`[v74-onpolicy] stopped games=${ctx.counters.games} decisions=${ctx.counters.decisions} failures=${ctx.counters.failures}`);
})();
