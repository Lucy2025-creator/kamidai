// KAMIDAI 实时监控服务（零依赖，Node 内置 http/fs/path）
// 启动：node scripts/monitor-server.mjs [--port 5190] [--data-dir <dir>]
// 通道：
//   GET  /            静态托管 monitor/ 面板
//   GET  /events      SSE 实时事件推送
//   GET  /api/status  训练状态文件 + 实时指标
//   GET  /api/replays 回放对局列表
//   GET  /api/replay/:id 单局回放 JSONL（解析后 lines）
//   POST /ingest      接收对局/训练事件（state snapshot / action / decision / intel / metrics / gameend）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { sanitizeEvent, readWeightsMeta, MAIN_ROOT } from './monitor-common.mjs';
import { assembleStrength } from './v73-strength-model.mjs';
import { createShowcasePool, SHOWCASE_MAX } from './showcase-pool.mjs';
import { buildProgress } from './progress-aggregator.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MONITOR_DIR = path.join(ROOT, 'monitor');
const PUBLIC_DIR = path.join(MAIN_ROOT, 'public', 'v5');

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const PORT = Number(process.env.KAMIDAI_MONITOR_PORT || argValue('--port', 5190));
const DATA_DIR = process.env.KAMIDAI_MONITOR_DATA_DIR || argValue('--data-dir', path.join(ROOT, 'monitor-data'));
const REPLAY_DIR = path.join(DATA_DIR, 'replays');
const SHOWCASE_DIR = path.join(DATA_DIR, 'showcase');

fs.mkdirSync(REPLAY_DIR, { recursive: true });

// 精选对局池（容量 1000，启动时从磁盘恢复索引）
const showcasePool = createShowcasePool(DATA_DIR);
showcasePool.onChange((meta) => {
  broadcast({ type: 'showcase', data: meta });
});

// 进步追踪聚合（只读训练/评测 JSON；低负载：10s 刷新一次，签名变化才广播）
let lastProgress = null;
let progressTimer = null;
let lastLivePolicy = null;
let lastLpSig = '';
function refreshProgress() {
  try {
    const next = buildProgress(showcasePool);
    const sig = JSON.stringify({
      g: next.progress.totalGames,
      m: next.milestones.length,
      e: next.elo.current?.elo,
      w: next.weights?.version,
      wg: next.winrate.games,
      ww: next.winrate.wins,
    });
    // 无论签名是否变化都刷新本地快照（精选池滚动胜率随入池更新）；签名变化才广播，避免低负载下重复推送。
    const changed = !lastProgress || sig !== lastProgress.__sig;
    lastProgress = { ...next, __sig: sig };
    if (changed) broadcast({ type: 'progress', data: lastProgress });
    // 在线策略分布：同周期刷新，签名（局数/胜率/评估分/权重版本）变化才广播
    refreshLivePolicy();
    const lpSig = lastLivePolicy ? JSON.stringify({
      e: lastLivePolicy.stats.eventsCount,
      w: lastLivePolicy.stats.weightsVersion,
      wr: lastLivePolicy.stats.winrate,
      ev: lastLivePolicy.stats.lastEval,
    }) : '';
    if (lpSig !== lastLpSig) { lastLpSig = lpSig; if (lastLivePolicy) broadcast({ type: 'live-policy', data: lastLivePolicy }); }
  } catch { /* 聚合异常不影响主服务 */ }
}
refreshProgress();

// ---------- v7.4 在线策略分布训练（policy-live）只读聚合 ----------
const LIVE_POLICY_DIR = process.env.KAMIDAI_LIVE_POLICY_DIR || path.join(ROOT, 'training', 'v74', 'live-policy');
const REANALYSIS_DIR = process.env.KAMIDAI_REANALYSIS_DIR || path.join(ROOT, 'training', 'v74', 'reanalysis');
const GPU_FILE = process.env.KAMIDAI_GPU_FILE || path.join(ROOT, 'training', 'v74', 'env', 'gpu-accel.json');
const PIPELINE_SWITCH_GAMES = 66_153_000;
const PIPELINE_ID = 'v74-on-policy';
const LIVE_POLICY_SCHEMA = {
  version: 'v7.4-live-policy-1',
  eventFields: ['schema', 'gameId', 'ts', 'episode', 'opponent', 'winner', 'reward', 'shaping', 'rollingWinrate100', 'entropy', 'policyLoss', 'valueLoss', 'evalScore', 'evalDelta', 'weightsVersion', 'elapsedMs'],
  statusFields: ['running', 'totalGames', 'winrate', 'gamesPerSec', 'updateMsAvg', 'lastEval', 'curve'],
};

function fileMeta(file) {
  try {
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    return { path: path.relative(ROOT, file), mtime: st.mtimeMs, size: st.size };
  } catch { return null; }
}

function readJsonlEvents(file, limit) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const events = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* 损坏行跳过 */ }
  }
  return events.slice(-limit);
}

function wilsonCI(wins, n) {
  if (!n) return { lower: null, upper: null };
  const p = wins / n;
  const z = 1.96;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n)) / denom;
  return { lower: Math.max(0, center - half), upper: Math.min(1, center + half) };
}

const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function readGpu(status) {
  const fromFile = readJsonSafe(GPU_FILE);
  const g = (fromFile && typeof fromFile === 'object') ? fromFile
    : (status?.gpu && typeof status.gpu === 'object' ? status.gpu : null);
  if (!g) {
    return { enabled: false, device: null, utilizationPct: null, vramUsedMb: null, vramTotalMb: null, note: '未启用/未采样', source: null };
  }
  return {
    enabled: g.enabled != null ? !!g.enabled : true,
    device: g.device ?? g.name ?? null,
    utilizationPct: numOrNull(g.utilizationPct ?? g.gpuUtilization ?? g.utilization),
    vramUsedMb: numOrNull(g.vramUsedMb ?? g.memoryUsedMb ?? g.usedMb),
    vramTotalMb: numOrNull(g.vramTotalMb ?? g.memoryTotalMb ?? g.totalMb),
    note: g.note ?? null,
    source: fromFile ? path.relative(ROOT, GPU_FILE) : (status ? 'live-policy/status.json#gpu' : null),
  };
}

function readReanalysis() {
  const summaryFile = path.join(REANALYSIS_DIR, 'run-summary.json');
  const roundsFile = path.join(REANALYSIS_DIR, 'rounds.json');
  const summary = readJsonSafe(summaryFile);
  const roundsRaw = readJsonSafe(roundsFile);
  const source = summary ? path.relative(ROOT, summaryFile) : (roundsRaw ? path.relative(ROOT, roundsFile) : null);
  const empty = {
    source: null, generatedAt: null, collection: null, search: null,
    rounds: [], gate: [], roundsTotal: 3,
    pipeline: { switchGames: PIPELINE_SWITCH_GAMES, id: PIPELINE_ID, note: `旧 SoloStone 管线在 ${PIPELINE_SWITCH_GAMES.toLocaleString()} 局切换为 ${PIPELINE_ID} 在线策略` },
  };
  if (!summary && !roundsRaw) return empty;

  const collection = summary?.collection ? {
    games: numOrNull(summary.collection.gamesPlayed),
    decisions: numOrNull(summary.collection.decisions),
    samples: numOrNull(summary.collection.samples),
    train: numOrNull(summary.collection.train),
    holdout: numOrNull(summary.collection.holdout),
  } : null;
  const search = summary?.search ? {
    totalMs: numOrNull(summary.search.totalMs),
    avgMsPerState: numOrNull(summary.search.avgMsPerState),
    visitsPerState: numOrNull(summary.search.visitsPerState),
    childrenPerState: numOrNull(summary.search.childrenPerState),
  } : null;

  const cp = summary?.checkpoints || {};
  const keys = Object.keys(cp);
  const labelMap = ['轮次 1 · 行为克隆 (BC)', '轮次 2 · 重分析软标签 (RA)', '轮次 3 · 续训 (continued)'];
  let prevTop1 = null;
  const rounds = keys.map((key, i) => {
    const m = cp[key]?.metrics || {};
    const top1 = numOrNull(m.policyTop1);
    const top1Delta = top1 != null && prevTop1 != null ? top1 - prevTop1 : null;
    if (top1 != null) prevTop1 = top1;
    return {
      index: i + 1,
      key,
      label: labelMap[i] || `轮次 ${i + 1}`,
      n: numOrNull(m.n),
      policyTop1: top1,
      policyCE: numOrNull(m.policyCE),
      valueLoss: numOrNull(m.valueLogloss),
      kl: numOrNull(m.KL_behavior_to_model),
      top1Delta,
    };
  });

  const gateSrc = summary?.gate || {};
  const gate = Object.entries(gateSrc).map(([k, v]) => {
    const games = numOrNull(v.games) || 0;
    const candWins = numOrNull(v.candWins) || 0;
    const wr = numOrNull(v.winrate) ?? (games ? candWins / games : null);
    return { opponent: k, games, candWins, baseWins: numOrNull(v.baseWins) || 0, draws: numOrNull(v.draws) || 0, winrate: wr, ci95: wilsonCI(candWins, games) };
  });

  return {
    source,
    generatedAt: summary?.generatedAt ?? roundsRaw?.generatedAt ?? null,
    collection, search, rounds, gate,
    roundsTotal: 3,
    pipeline: empty.pipeline,
  };
}

let livePolicyCache = { at: 0, payload: null, sig: '' };

function buildLivePolicy(limit = 100) {
  const statusFile = path.join(LIVE_POLICY_DIR, 'status.json');
  const curveFile = path.join(LIVE_POLICY_DIR, 'curve.json');
  const eventsFile = path.join(LIVE_POLICY_DIR, 'events.jsonl');
  const ablationFile = path.join(LIVE_POLICY_DIR, 'ablation.json');
  const reanalysisSummaryFile = path.join(REANALYSIS_DIR, 'run-summary.json');
  const files = {
    status: fileMeta(statusFile), curve: fileMeta(curveFile), events: fileMeta(eventsFile), ablation: fileMeta(ablationFile),
    gpu: fileMeta(GPU_FILE), reanalysis: fileMeta(reanalysisSummaryFile),
  };
  const sig = JSON.stringify(files);

  // 2s 内存缓存；文件 mtime/size 签名或 limit 变化立即失效
  if (livePolicyCache.payload && sig === livePolicyCache.sig && livePolicyCache.payload.stats.limit === limit && Date.now() - livePolicyCache.at < 2000) {
    return livePolicyCache.payload;
  }

  const status = readJsonSafe(statusFile);
  const curve = readJsonSafe(curveFile);
  const ablation = readJsonSafe(ablationFile);
  const events = readJsonlEvents(eventsFile, limit);

  const games = events.length;
  const wins = events.filter((e) => e.winner === 'player').length;
  const winrate = games ? wins / games : null;
  const ci = wilsonCI(wins, games);
  const avg = (k) => {
    const vals = events.map((e) => e[k]).filter((v) => typeof v === 'number');
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const entropyAvg = avg('entropy');
  const policyLossAvg = avg('policyLoss');
  const valueLossAvg = avg('valueLoss');
  const updateMsAvg = status?.updateMsAvg ?? avg('elapsedMs');
  const gamesPerSec = status?.gamesPerSec ?? null;
  const last = events[events.length - 1] || null;
  const first = events[0] || null;
  const lastEval = (typeof status?.lastEval === 'object' ? status.lastEval.winrate ?? null : status?.lastEval) ?? last?.evalScore ?? null;
  const evalDelta = last?.evalDelta ?? null;
  const evalDeltaBase = (first && typeof first.evalScore === 'number' && last && typeof last.evalScore === 'number')
    ? last.evalScore - first.evalScore : null;

  const opponents = {};
  for (const e of events) {
    const o = e.opponent ?? 'unknown';
    opponents[o] = (opponents[o] || 0) + 1;
  }

  // 最近上升 / 下降摘要（按 evalScore，缺失时回退 reward）
  const ups = [], downs = [];
  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1], cur = events[i];
    const pv = typeof prev.evalScore === 'number' ? prev.evalScore : prev.reward;
    const cv = typeof cur.evalScore === 'number' ? cur.evalScore : cur.reward;
    if (typeof pv !== 'number' || typeof cv !== 'number') continue;
    const d = cv - pv;
    const rec = { episode: cur.episode ?? i, opponent: cur.opponent ?? 'unknown', reward: cur.reward ?? null, evalScore: cur.evalScore ?? null, delta: d };
    if (d > 0) ups.push(rec); else if (d < 0) downs.push(rec);
  }
  ups.sort((a, b) => b.delta - a.delta);
  downs.sort((a, b) => a.delta - b.delta);

  const gpu = readGpu(status);
  const reanalysis = readReanalysis();
  const v78TrainingBlock = buildV78Training();

  const payload = {
    schema: LIVE_POLICY_SCHEMA,
    status,
    curve,
    ablation,
    gpu,
    reanalysis,
    events,
    stats: {
      totalGames: status?.totalGames ?? games,
      games,
      wins,
      losses: games - wins,
      winrate,
      ci95: ci,
      rollingWinrate100: last?.rollingWinrate100 ?? status?.winrate ?? winrate,
      gamesPerSec,
      updateMsAvg,
      entropyAvg,
      policyLossAvg,
      valueLossAvg,
      lastEval,
      evalDelta,
      evalDeltaBase,
      weightsVersion: last?.weightsVersion ?? status?.weightsVersion ?? null,
      opponents,
      recentUps: ups.slice(0, 3),
      recentDowns: downs.slice(0, 3),
      limit,
      eventsCount: events.length,
    },
    files,
    v76: buildV76Training(),
    l1: buildL1Gates(),
    v77L1: buildV77L1(),
    training100m: buildTraining100M(),
    hpFidelity: buildHpFidelity(),
    hpTraining: buildHpTraining(),
    openAi: buildOpenAi(),
    v77Training: buildV77Training(),
    dataset: buildDataset(),
    loop: buildLoop(),
    v77net: buildV77Net(),
    openSource: buildOpenSource(),
    v78Training: v78TrainingBlock,
    v78Retrain: v78TrainingBlock,
    generatedAt: new Date().toISOString(),
  };
  livePolicyCache = { at: Date.now(), payload, sig };
  return payload;
}

function readLiveLog(tag) {
  const p = path.join(ROOT, 'training', 'v75', 'scaling', `train-${tag}.log`);
  const live = { lastEpoch: null, lastStep: null, stepsPerEpoch: null, loss: null, nll: null, valueLoss: null, samplesPerSec: null, gpuPct: null, elapsedSec: null, done: false };
  let raw = '';
  try { raw = fs.readFileSync(p, 'utf8'); } catch { return live; }
  const stepRe = /ep(\d+) step(\d+)\/(\d+) loss=([\d.]+) nll=([\d.]+) v=([\d.]+) ([\d.]+) smp\/s gpu=([\d.-]+)% elapsed=(\d+)s/;
  for (const line of raw.split('\n')) {
    const m = stepRe.exec(line);
    if (m) {
      live.lastEpoch = Number(m[1]); live.lastStep = Number(m[2]); live.stepsPerEpoch = Number(m[3]);
      live.loss = Number(m[4]); live.nll = Number(m[5]); live.valueLoss = Number(m[6]);
      live.samplesPerSec = Number(m[7]); live.gpuPct = Number(m[8]); live.elapsedSec = Number(m[9]);
      continue;
    }
    if (line.includes('DONE') || line.includes('early stop')) live.done = true;
  }
  return live;
}

function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function buildL1Gates() {
  const l1Dir = path.join(ROOT, 'training', 'v75', 'eval', 'l1');
  const rootDir = path.join(ROOT, 'training', 'v77', 'l1-root');
  const curve = readJsonSafe(path.join(l1Dir, 'curve.json')) || [];
  const summary = readJsonSafe(path.join(l1Dir, 'l1-summary.json'));
  const rounds = (Array.isArray(curve) ? curve : []).map((r) => ({
    weights: r.weights ?? null, at: r.at ?? null,
    valid: numOrNull(r.valid), wins: numOrNull(r.wins), losses: numOrNull(r.losses),
    draws: numOrNull(r.draws), failures: numOrNull(r.failures),
    winrate: numOrNull(r.winrate),
    gate: r.gate ? { decision: r.gate.decision ?? null, reason: r.gate.reason ?? null, thresholds: r.gate.thresholds ?? null } : null,
    wilson95: r.wilson95 ?? null,
    pairedBootstrap95: r.pairedBootstrap95 ?? null,
    signTest: r.signTest ?? null,
    avgDecisionMs: numOrNull(r.avgDecisionMs), note: r.note ?? null,
  }));
  const latest = summary?.latest || (rounds.length ? rounds[rounds.length - 1] : null);
  const latestRound = rounds.length ? rounds[rounds.length - 1] : null;
  const l1Status = !rounds.length ? 'not-run' : (latest?.gate?.decision === 'pass' ? 'pass' : 'reject');
  const levels = {
    L1: { label: '候选 vs v6.5 锚点', status: l1Status, rounds: rounds.length,
          reason: latestRound?.gate?.reason ?? latest?.gate?.reason ?? null,
          source: path.relative(ROOT, path.join(l1Dir, 'curve.json')) },
    L2: { label: '满血 HP 对局门禁', status: l1Status === 'reject' ? 'blocked' : 'not-started',
          reason: 'L2（满血 HP 对局）未跑：L1 尚未通过，无候选权重进入 HP 对局评估。' },
    L3: { label: '理解力 vs HP', status: 'not-started',
          reason: 'L3（理解力 vs HP）未跑：需先通过 L1/L2 门禁。' },
  };
  return {
    rounds, latest, levels,
    rootDirExists: fs.existsSync(rootDir),
    sources: [path.relative(ROOT, path.join(l1Dir, 'curve.json')), path.relative(ROOT, path.join(l1Dir, 'l1-summary.json'))],
  };
}

// V77 L1 门禁：latest=修复后桥接+ep3 全量（result-v77-patch-full.json），before=修复前全量，
// subset=20 套 320 局参考批次，smoke=8 局链路回归；容错读取，缺失不伪造
function normalizeL1(s, source) {
  if (!s) return null;
  const g = s.games ?? {};
  const gate = s.gate ?? null;
  return {
    source,
    tag: s.weights?.tag ?? null,
    weights: s.weights ? { tag: s.weights.tag ?? null, file: s.weights.file ?? null } : null,
    games: {
      valid: numOrNull(g.valid), wins: numOrNull(g.wins), losses: numOrNull(g.losses),
      draws: numOrNull(g.draws), failures: numOrNull(g.failures), decisions: numOrNull(g.decisions),
    },
    winrate: numOrNull(s.winrate),
    wilson95: s.wilson95 ?? null,
    pairedBootstrap95: s.pairedBootstrap95 ?? null,
    signTest: s.signTest ?? null,
    sideSplit: s.sideSplit ?? null,
    byHero: s.byHero ?? null,
    gate: gate ? { decision: gate.decision ?? null, reason: gate.reason ?? null, thresholds: gate.thresholds ?? null } : null,
    avgDecisionMs: numOrNull(s.timing?.avgDecisionMs),
    generatedAt: s.generatedAt ?? null,
  };
}

function buildV77L1() {
  const dir = path.join(ROOT, 'training', 'v77', 'l1');
  const latestFile = path.join(dir, 'result-v77-patch-full.json');
  const beforeFile = path.join(dir, 'result-v77-full-best.json');
  const subsetFile = path.join(dir, 'result-v77-patch-after.json');
  const smokeFile = path.join(dir, 'result-v77-patch-smoke.json');

  let latest = normalizeL1(readJsonSafe(latestFile), path.relative(ROOT, latestFile));
  if (!latest) latest = normalizeL1(readJsonSafe(beforeFile), path.relative(ROOT, beforeFile));
  const before = normalizeL1(readJsonSafe(beforeFile), path.relative(ROOT, beforeFile));

  const subsetRaw = readJsonSafe(subsetFile);
  let subset = { available: false, source: path.relative(ROOT, subsetFile), referenceOnly: true };
  if (subsetRaw) {
    const sg = subsetRaw.games ?? {};
    subset = {
      available: true, source: path.relative(ROOT, subsetFile),
      tag: subsetRaw.weights?.tag ?? null,
      games: numOrNull(sg.valid), wins: numOrNull(sg.wins), losses: numOrNull(sg.losses),
      failures: numOrNull(sg.failures), decisions: numOrNull(sg.decisions),
      winrate: numOrNull(subsetRaw.winrate),
      wilson95: subsetRaw.wilson95 ?? null,
      pairedBootstrap95: subsetRaw.pairedBootstrap95 ?? null,
      signTest: subsetRaw.signTest ?? null,
      referenceOnly: true,
      beforeWinrate: null, beforeWins: null, beforeGames: null,
      note: '20 套 × 8 = 320 子集，牌组分布偏斜；旧 ep2 vs 新 ep3 权重存在口径混淆，仅作参考，不与全量直接比较；修复前同子集未落盘 JSON，before 侧留空。',
      generatedAt: subsetRaw.generatedAt ?? null,
    };
  }

  const smkRaw = readJsonSafe(smokeFile);
  let smoke = { available: false, source: path.relative(ROOT, smokeFile) };
  if (smkRaw) {
    const sg = smkRaw.games ?? {};
    smoke = {
      available: true, source: path.relative(ROOT, smokeFile),
      tag: smkRaw.weights?.tag ?? null,
      games: numOrNull(sg.valid), wins: numOrNull(sg.wins), losses: numOrNull(sg.losses),
      draws: numOrNull(sg.draws), failures: numOrNull(sg.failures), decisions: numOrNull(sg.decisions),
      winrate: numOrNull(smkRaw.winrate),
      wilson95: smkRaw.wilson95 ?? null,
      pairedBootstrap95: smkRaw.pairedBootstrap95 ?? null,
      signTest: smkRaw.signTest ?? null,
      smoke: true,
      note: 'n=8 链路回归 smoke，样本小（Wilson 区间宽），不是最新全量结果；全量以 latest 为准。',
      generatedAt: smkRaw.generatedAt ?? null,
    };
  }

  if (!latest) {
    return { available: false, source: path.relative(ROOT, latestFile), status: null, games: null, winrate: null, gate: null, before, subset, smoke };
  }

  return {
    available: true, source: latest.source,
    weights: latest.weights,
    status: latest.gate?.decision ?? null,
    games: latest.games,
    winrate: latest.winrate,
    wilson95: latest.wilson95,
    pairedBootstrap95: latest.pairedBootstrap95,
    signTest: latest.signTest,
    sideSplit: latest.sideSplit,
    byHero: latest.byHero,
    gate: latest.gate,
    avgDecisionMs: latest.avgDecisionMs,
    before,
    subset,
    smoke,
    generatedAt: latest.generatedAt,
  };
}

// HP 保真等级 / HP 训练 / 开源 AI 对战胜率：容错读取，文件缺失一律 not-available，不伪造
function buildHpFidelity() {
  const p = path.join(ROOT, 'training', 'v77', 'hp-fidelity', 'summary.json');
  const s = readJsonSafe(p);
  if (!s) {
    return { available: false, source: path.relative(ROOT, p), targetGrade: 'A', meetsTarget: null, grade: null, replayConsistency: null, fixtures: null, failures: null, fallbackCount: null, updatedAt: null };
  }
  const agg = (s.aggregate && typeof s.aggregate === 'object') ? s.aggregate : {};
  const fx = Array.isArray(s.fixtures) ? s.fixtures : [];
  const failSum = fx.reduce((a, f) => a + (Number.isFinite(Number(f?.failures)) ? Number(f.failures) : 0), 0);
  const grade = s.fidelity_grade ?? s.grade ?? null;
  const ceiling = agg.protocol_compliant_ceiling ?? null;
  const cal = s.calibers ?? null;
  const denseGap = agg.dense_gap ?? null;

  // C# 宿主运行时协议冒烟（区别于仅编译通过；样本小，不计保真率）
  const smokeFile = path.join(ROOT, 'training', 'v77', 'hp-fidelity', 'host-runtime-smoke-v78.json');
  const sm = readJsonSafe(smokeFile);
  const hostRuntimeSmoke = sm ? {
    available: true,
    source: path.relative(ROOT, smokeFile),
    games: numOrNull(sm.match?.games),
    wins: numOrNull(sm.result?.wins),
    losses: numOrNull(sm.result?.losses),
    draws: numOrNull(sm.result?.draws),
    exitCode: numOrNull(sm.result?.exit_code),
    wallSeconds: numOrNull(sm.result?.wall_seconds),
    hpDecisions: numOrNull(sm.result?.hp_decisions_total),
    hpFailures: numOrNull(sm.result?.hp_failures),
    compileErrors: numOrNull(sm.host?.compile?.errors),
    smallSample: true,
    note: sm.protocol_check ?? null,
    limitations: Array.isArray(sm.limitations) ? sm.limitations : [],
    recordedAt: sm.recorded_at ?? null,
  } : { available: false, source: path.relative(ROOT, smokeFile) };

  return {
    available: true, source: path.relative(ROOT, p),
    targetGrade: 'A',
    meetsTarget: grade === 'A',
    grade,
    replayConsistency: numOrNull(s.replayConsistency)
      ?? numOrNull(agg.replay_top1_agreement_pct) ?? numOrNull(s.consistency) ?? null,
    fixtures: numOrNull(s.fixture_count) ?? fx.length ?? null,
    failures: numOrNull(s.failures) ?? failSum,
    fallbackCount: numOrNull(s.fallback_count) ?? numOrNull(agg.fallback_count) ?? null,
    csharpErrors: numOrNull(s.csharpCompileErrors) ?? numOrNull(s.csharp_errors) ?? hostRuntimeSmoke.compileErrors,
    steps: numOrNull(agg.steps), actions: numOrNull(agg.actions),
    scoreMAE: numOrNull(agg.score_mae), rankCorrelation: numOrNull(agg.rank_correlation_mean),
    tokenSetReconciled: typeof agg.token_set_reconciled === 'boolean' ? agg.token_set_reconciled : null,
    reachableCeilingPct: numOrNull(ceiling?.reachable_ceiling_pct),
    cleanConditionalAgreePct: numOrNull(ceiling?.clean_conditional_agree_pct),
    blockedSlots: Array.isArray(ceiling?.blocked_slots) ? ceiling.blocked_slots : [],
    denseGap: denseGap ? {
      unexplained: numOrNull(denseGap.unexplained_bridge_zero),
      registeredTemporalSlots: numOrNull(denseGap.registered_temporal_slots_84_95),
    } : null,
    calibers: cal ? {
      fullChannel: cal.full_channel ?? null,
      reachableChannel: cal.reachable_channel ?? null,
    } : null,
    blockers: Array.isArray(s.blockers_to_higher) ? s.blockers_to_higher : [],
    oldCaliberReference: s.old_caliber_reference ?? null,
    hostRuntimeSmoke,
    updatedAt: s.updatedAt ?? s.generated_at ?? s.generatedAt ?? null,
  };
}

function normalizeClosedLoop(cl) {
  if (!cl) return null;
  const our = numOrNull(cl.ourDecisions);
  const kind = cl.kind ?? (our != null && our > 0 ? 'modelClosedLoop' : 'expertSanity');
  return {
    tag: cl.subject ?? cl.id ?? null,
    kind,
    policy: cl.policy ?? null,
    weights: cl.v77Weights ?? cl.weights ?? null,
    games: numOrNull(cl.games), wins: numOrNull(cl.wins),
    losses: numOrNull(cl.losses), draws: numOrNull(cl.draws),
    decisions: numOrNull(cl.decisions), ourDecisions: our, ourFailures: numOrNull(cl.ourFailures),
    hpDecisions: numOrNull(cl.hpDecisions), hpFailures: numOrNull(cl.hpFailures),
    winrate: numOrNull(cl.winrate),
    wilson95: cl.wilson95 ?? wilsonCI(numOrNull(cl.wins), numOrNull(cl.games)),
    sampleSufficient: cl.sampleSufficient ?? null,
    matchups: Array.isArray(cl.matchups) ? cl.matchups : null,
    modelClosedLoop: kind === 'modelClosedLoop' && our != null && our > 0,
    expertSanity: kind !== 'modelClosedLoop',
  };
}

function buildHpTraining() {
  const p = path.join(ROOT, 'training', 'v77', 'hp-train', 'summary.json');
  const s = readJsonSafe(p);
  if (!s) {
    return { available: false, source: path.relative(ROOT, p), trajectories: null, weakDecks: [], latestVsHp: null,
      closedLoopSeries: [], offline: null, fidelity: null, closedLoopQualified: null, caution: null };
  }
  const weakRaw = Array.isArray(s.weakDecks) ? s.weakDecks
    : (Array.isArray(s.weakDeckList) ? s.weakDeckList : (Array.isArray(s.weak) ? s.weak : []));

  // 模型闭环序列：r3 / r4-best(修复前) / r4-latest / r4-best(修复后) + RL iter1/2/3；与专家 Node sanity 严格区分
  const tr = s.training ?? {};
  const closedLoopSeries = [
    { ...(normalizeClosedLoop(tr.r3?.modelClosedLoop) || {}), tag: 'r3' },
    { ...(normalizeClosedLoop(tr.r4?.modelClosedLoop) || {}), tag: 'r4-best(修复前)' },
    { ...(normalizeClosedLoop(tr.r4?.modelClosedLoopR4Latest) || {}), tag: 'r4-latest' },
    { ...(normalizeClosedLoop(tr.r4?.modelClosedLoopR4Fix) || {}), tag: 'r4-best(修复后)' },
  ].filter((x) => x.games != null);

  // 动态扫描 results/ 下真闭环 eval（eval-hp-v77-hp-rl-iterN.json）；缺省回退 summary
  const resultsDir = path.join(ROOT, 'training', 'v77', 'hp-train', 'results');
  const closedLoopFiles = fs.existsSync(resultsDir)
    ? fs.readdirSync(resultsDir).filter((n) => /^eval-hp-v77-hp-rl-iter(\d+)\.json$/i.test(n))
    : [];
  const scannedLoops = closedLoopFiles.map((n) => {
    const iter = Number(n.match(/iter(\d+)\.json$/i)[1]);
    const raw = readJsonSafe(path.join(resultsDir, n));
    const nrm = normalizeClosedLoop(raw?.host ?? raw);
    return { iter, file: n, ...nrm };
  }).sort((a, b) => a.iter - b.iter);

  // RL 闭环迭代（iter1/2/3/4/5，真模型出决策）；基线 collect 另列，不计为模型战绩
  const rlMap = s.rl ?? {};
  const rlKeys = ['iter1', 'iter2', 'iter3', 'iter4', 'iter5'];
  const daggerLineCount = (files) => {
    if (!Array.isArray(files)) return null;
    let total = 0;
    for (const f of files) {
      if (!f) continue;
      const fp = path.isAbsolute(f) ? f : path.join(ROOT, f);
      try {
        if (fs.existsSync(fp)) {
          const txt = fs.readFileSync(fp, 'utf8');
          total += txt.split(/\r?\n/).filter((x) => x.trim().length > 0).length;
        }
      } catch { /* 单文件缺失不计入 */ }
    }
    return total;
  };
  const rlIterations = rlKeys.map((k, i) => {
    const raw = rlMap[k] ?? {};
    const c = raw.closedLoop ?? raw;
    const n = normalizeClosedLoop(c);
    const train = raw.train ?? {};
    const lastCurve = Array.isArray(train.curve) && train.curve.length ? train.curve[train.curve.length - 1] : {};
    return n ? {
      ...n,
      tag: `RL iter${i + 1}`,
      daggerExamples: numOrNull(train.daggerExamples),
      daggerExamplesTotal: daggerLineCount(train.daggerFiles),
      episodes: numOrNull(train.episodes),
      steps: numOrNull(train.steps),
      trainWins: numOrNull(train.wins),
      trainLosses: numOrNull(train.losses),
      trainWinrate: numOrNull(train.winrate),
      bcCoef: numOrNull(train.bcCoef),
      klRefCoef: numOrNull(train.klRefCoef),
      device: train.device ?? null,
      checkpoint: train.checkpoint ?? null,
      valueLoss: numOrNull(lastCurve.valueLoss),
      daggerValue: numOrNull(lastCurve.daggerValue),
      daggerFiles: Array.isArray(train.daggerFiles) ? train.daggerFiles : [],
    } : null;
  }).filter(Boolean);
  for (const r of rlIterations) closedLoopSeries.push(r);
  const latestRl = rlIterations.length ? rlIterations[rlIterations.length - 1] : null;
  // best/部署建议：历史模型闭环胜率最高的一轮（latest 为最新迭代，二者分列）
  const bestClosedLoop = rlIterations
    .filter((r) => r.modelClosedLoop)
    .reduce((a, b) => ((a?.winrate ?? -1) >= (b?.winrate ?? -1) ? a : b), null);

  // 纯价值头校准（value-iter4.json；冻结策略/编码器，回报 [0,1] 口径）
  const valueFile = path.join(ROOT, 'training', 'v77', 'hp-train', 'results', 'value-iter4.json');
  const valueRaw = readJsonSafe(valueFile);
  const valueCalibration = valueRaw ? {
    tag: valueRaw.tag ?? null,
    episodes: numOrNull(valueRaw.episodes),
    examples: numOrNull(valueRaw.examples),
    trainMSE0: numOrNull(valueRaw.trainMSE0),
    valMSE0: numOrNull(valueRaw.valMSE0),
    trainMSE: numOrNull(valueRaw.trainMSE),
    valMSE: numOrNull(valueRaw.valMSE),
    ece: numOrNull(valueRaw.ece),
    valueMeanBefore: numOrNull(valueRaw.valueMeanBefore),
    source: path.relative(ROOT, valueFile),
  } : null;

  // RL iter1 采集基线（baseline collect）：非模型闭环战绩；迭代 1 闭环结果尚未产出，不得写成提升
  const collectFile = path.join(ROOT, 'training', 'v77', 'hp-train', 'results', 'eval-hp-rl-iter1-collect.json');
  const collect = readJsonSafe(collectFile);
  let rlIter1Collect = { available: false, source: path.relative(ROOT, collectFile) };
  if (collect?.host) {
    const m = Array.isArray(collect.host.matchups) ? collect.host.matchups : [];
    const games = m.reduce((a, x) => a + (Number.isFinite(Number(x?.games)) ? Number(x.games) : 0), 0);
    const wins = m.reduce((a, x) => a + (Number.isFinite(Number(x?.wins)) ? Number(x.wins) : 0), 0);
    const losses = m.reduce((a, x) => a + (Number.isFinite(Number(x?.losses)) ? Number(x.losses) : 0), 0);
    const ourFailures = m.reduce((a, x) => a + (Number.isFinite(Number(x?.ourFailures ?? x?.failures)) ? Number(x.ourFailures ?? x.failures) : 0), 0);
    rlIter1Collect = {
      available: true, source: path.relative(ROOT, collectFile),
      kind: 'baselineCollect',
      games: numOrNull(games), wins: numOrNull(wins), losses: numOrNull(losses),
      winrate: games ? Number((wins / games).toFixed(4)) : null,
      ourFailures,
      ourPolicy: collect.host.ourPolicy ?? null,
      weights: collect.host.v77Weights ?? null,
      generatedAt: collect.generatedAt ?? null,
      note: 'RL iter1 采集基线（baseline collect），非模型闭环战绩；迭代 1 真模型闭环结果尚未产出，不代表提升。',
    };
  }

  const lh = s.latestVsHp ?? s.latest ?? null;

  // iter5 采集/训练（真闭环评估未落盘时保留上一迭代 latest，标注 training）
  const collectIter5 = [];
  if (fs.existsSync(resultsDir)) {
    for (const n of fs.readdirSync(resultsDir).filter((x) => /^eval-hp-iter5-collect-[^.]+\.json$/i.test(x))) {
      const raw = readJsonSafe(path.join(resultsDir, n));
      for (const m of (raw?.host?.matchups ?? [])) {
        collectIter5.push({
          deck: m.deck ?? null, games: numOrNull(m.games), wins: numOrNull(m.wins), losses: numOrNull(m.losses),
          winrate: numOrNull(m.winrate), wilsonCI: m.wilson95 ? { lower: numOrNull(m.wilson95.lower), upper: numOrNull(m.wilson95.upper) } : null,
          ourDecisions: numOrNull(m.ourDecisions), ourFailures: numOrNull(m.ourFailures),
          hpDecisions: numOrNull(m.hpDecisions), hpFailures: numOrNull(m.hpFailures),
        });
      }
    }
  }
  let iter5Train = null;
  const iter5SummaryTrain = rlMap.iter5?.train ?? {};
  const iter5Log = path.join(resultsDir, 'train-iter5.log');
  if (iter5SummaryTrain.episodes != null) {
    const lastCurve = Array.isArray(iter5SummaryTrain.curve) && iter5SummaryTrain.curve.length
      ? iter5SummaryTrain.curve[iter5SummaryTrain.curve.length - 1] : {};
    iter5Train = {
      episodes: numOrNull(iter5SummaryTrain.episodes), steps: numOrNull(iter5SummaryTrain.steps),
      wins: numOrNull(iter5SummaryTrain.wins), losses: numOrNull(iter5SummaryTrain.losses),
      draws: numOrNull(iter5SummaryTrain.draws), winrate: numOrNull(iter5SummaryTrain.winrate),
      epochs: numOrNull(iter5SummaryTrain.epochs), bcCoef: numOrNull(iter5SummaryTrain.bcCoef),
      klRefCoef: numOrNull(iter5SummaryTrain.klRefCoef), valueLoss: numOrNull(lastCurve.valueLoss),
      daggerValue: numOrNull(lastCurve.daggerValue), daggerExamples: numOrNull(iter5SummaryTrain.daggerExamples),
      daggerExamplesTotal: daggerLineCount(iter5SummaryTrain.daggerFiles),
      source: 'summary.json:rl.iter5.train',
    };
  } else if (fs.existsSync(iter5Log)) {
    const txt = fs.readFileSync(iter5Log, 'utf8');
    const m = txt.match(/episodes=(\d+)\s+steps=(\d+)\s+wins=(\d+)\s+losses=(\d+)\s+draws=(\d+)\s+winrate=([0-9.]+)/);
    if (m) iter5Train = {
      episodes: Number(m[1]), steps: Number(m[2]), wins: Number(m[3]), losses: Number(m[4]), draws: Number(m[5]),
      winrate: Number(m[6]), source: path.relative(ROOT, iter5Log),
    };
  }
  const iter5ClosedLoop = scannedLoops.find((x) => x.iter === 5) || null;
  const iter5 = {
    collect: collectIter5, train: iter5Train,
    closedLoopEvalLanded: !!iter5ClosedLoop,
    note: iter5ClosedLoop
      ? 'iter5 真闭环 240 局已落盘；latest 指向 iter5（回撤），best/部署建议保留历史最高权重（iter4 17.50%）。'
      : 'iter5 训练/采集中；真闭环 240 局未落盘，当前 latest 保留上一迭代。',
  };

  const latest = normalizeClosedLoop(lh);
  // 达标门槛：必须是我方模型真实闭环，且胜率达到 65.23% 锚点；当前 13.33% 不计达标
  const ANCHOR_WR = 0.6523;
  const closedLoopQualified = !!(latest && latest.modelClosedLoop && latest.winrate != null && latest.winrate >= ANCHOR_WR);
  const offline = tr.r4 ? {
    bestTop1: numOrNull(tr.r4.best?.top1),
    bestEpoch: numOrNull(tr.r4.best?.epoch),
    offlineTop1: numOrNull(tr.r4.offline?.top1),
    offlineCE: numOrNull(tr.r4.offline?.CE),
    offlineValueLogloss: numOrNull(tr.r4.offline?.valueLogloss),
    offlineN: numOrNull(tr.r4.offline?.n),
    checkpoint: tr.r4.offline?.checkpoint ?? tr.r4.best?.weights ?? null,
  } : null;
  const wrTxt = latest?.winrate != null ? `${(latest.winrate * 100).toFixed(2)}%` : '—';
  const gamesTxt = latest?.games != null ? `${latest.games} 局` : '样本不足';
  const bestWr = bestClosedLoop?.winrate;
  const retracement = latest?.modelClosedLoop && bestWr != null && latest.winrate < bestWr;
  const retraceTxt = retracement ? `；较历史最高 best ${(bestWr * 100).toFixed(2)}% 回撤 ${((bestWr - latest.winrate) * 100).toFixed(2)}pp，部署建议沿用 best 权重` : '';
  const caution = closedLoopQualified
    ? '模型闭环达标；仍为 HP 桥接掩码口径，非满血 HP 强度。'
    : latest?.modelClosedLoop
      ? `模型闭环胜率 ${wrTxt}（${gamesTxt}），CI 与基线/前序迭代重叠，非统计显著稳定爬升${retraceTxt}；距 65.23% 锚点仍远，当前闭环不计达标。离线 Top-1 不代表实战，专家 Node sanity 另列。`
      : '本轮闭环 sanity 受测侧为专家 Node 策略；v77 权重完整闭环待下一轮，当前对局不计为模型战绩。';

  return {
    available: true, source: path.relative(ROOT, p),
    trajectories: numOrNull(s.trajectories) ?? numOrNull(s.trajectoryCount),
    weakDecks: weakRaw.map((d) => ({
      id: d.id ?? d.deck ?? null,
      baselineWinrate: numOrNull(d.baselineWinrate),
      offlineTop1: numOrNull(d.offlineTop1),
      closedLoop: normalizeClosedLoop(d.closedLoop),
    })),
    latestVsHp: latest,
    bestClosedLoop,
    closedLoopSeries,
    rlIterations,
    latestRl,
    rlIter1Collect,
    iter5,
    offline,
    valueCalibration,
    fidelity: s.fidelity ? { level: s.fidelity.level ?? null, encoderUpgradeInProgress: s.fidelity.encoderUpgradeInProgress ?? null, note: s.fidelity.note ?? null } : null,
    closedLoopQualified,
    caution,
  };
}

function buildOpenAi() {
  const TARGET_GAMES = 1024;
  const dir = path.join(ROOT, 'training', 'v77', 'open-eval');
  // 容错：优先 summary.json，缺失时回退最新 summary-round*.json（round1/round2 …）
  const candidates = ['summary.json'];
  try {
    candidates.push(...fs.readdirSync(dir).filter((f) => /^summary-round.*\.json$/.test(f)).sort().reverse());
  } catch { /* 目录缺失 */ }
  let p = null, s = null;
  for (const name of candidates) {
    const f = path.join(dir, name);
    const parsed = readJsonSafe(f);
    if (parsed) { p = f; s = parsed; break; }
  }
  if (!s) {
    return { available: false, source: path.relative(ROOT, path.join(dir, 'summary.json')), subject: null, opponents: [], targetGamesPerOpponent: TARGET_GAMES,
      totalGames: null, totalWins: null, progressPct: null, meetsTarget: null, limitations: [] };
  }
  const eloMap = (s.elo && (s.elo.anchored || s.elo.raw)) || {};
  const subjects = Array.isArray(s.protocol?.subjects) ? s.protocol.subjects : [];
  const subject = subjects.length ? subjects[subjects.length - 1] : (Array.isArray(s.matchups) && s.matchups.length ? s.matchups[s.matchups.length - 1].subject : null);
  let rows = Array.isArray(s.matchups) ? s.matchups.filter((m) => m.subject === subject) : [];
  if (!rows.length && Array.isArray(s.matchups)) rows = s.matchups;

  const rowById = new Map(rows.map((o) => [o.opponent ?? o.id ?? o.name, o]));
  // protocol 声明的对手池；未出现在 matchups 的对手（如 uct-strong 独立进程运行中）标 pending，不计完成
  const listed = Array.isArray(s.protocol?.opponents) && s.protocol.opponents.length ? s.protocol.opponents : [...rowById.keys()];
  const opponents = listed.map((id) => {
    const o = rowById.get(id);
    if (!o) {
      return { id, subject, wins: null, games: 0, winrate: null, wilsonCI: null, elo: null,
        failures: null, sampleSufficient: false, status: 'running' };
    }
    const w = numOrNull(o.wins), g = numOrNull(o.games);
    const wi = o.wilson95 ?? o.wilsonCI ?? o.ci95 ?? null;
    return {
      id: o.id ?? o.opponent ?? o.name ?? id,
      subject: o.subject ?? subject ?? null,
      wins: w, games: g,
      winrate: numOrNull(o.winrate),
      wilsonCI: wi ? { lower: wi.lower ?? wi[0] ?? null, upper: wi.upper ?? wi[1] ?? null } : null,
      elo: numOrNull(o.elo) ?? numOrNull(eloMap[id]),
      failures: numOrNull(o.failures),
      sampleSufficient: o.sampleSufficient ?? null,
      status: (g ?? 0) >= TARGET_GAMES ? 'completed' : 'running',
    };
  });
  const done = opponents.filter((o) => o.status === 'completed');
  const totalGames = done.reduce((a, o) => a + (o.games ?? 0), 0);
  const totalWins = done.reduce((a, o) => a + (o.wins ?? 0), 0);
  const targetTotal = opponents.length * TARGET_GAMES;
  return {
    available: true, source: path.relative(ROOT, p), subject,
    opponents,
    targetGamesPerOpponent: TARGET_GAMES,
    totalGames, totalWins,
    progressPct: targetTotal ? Number((totalGames / targetTotal).toFixed(4)) : null,
    meetsTarget: opponents.length > 0 && done.length === opponents.length,
    pending: opponents.filter((o) => o.status !== 'completed').map((o) => o.id),
    elo: s.elo ?? null,
    curriculum: s.curriculum ?? null,
    limitations: Array.isArray(s.limitations) ? s.limitations : [],
  };
}

function buildTraining100M() {
  const ledger = readJsonSafe(path.join(ROOT, 'training', 'v71', 'solo', 'ledger.json'));
  const milestone = readJsonSafe(path.join(ROOT, 'training', 'v78-100m-milestone.json'));
  const st = readJsonSafe(path.join(ROOT, 'training', 'v71', 'solo', 'status.json'));
  const lp = readJsonSafe(path.join(ROOT, 'training', 'v74', 'live-policy', 'status.json'));
  const TARGET = 100_000_000;
  const total = numOrNull(ledger?.totalGames) ?? numOrNull(st?.totalGames) ?? numOrNull(st?.cumGames) ?? numOrNull(lp?.status?.totalGames) ?? numOrNull(lp?.totalGames);
  const running = ledger ? ledger.running === true : !!(st?.running ?? lp?.status?.running ?? lp?.running);
  const remaining = total != null ? Math.max(0, TARGET - total) : null;
  const completedAt = ledger?.completedAt ?? milestone?.finalCounters?.completedAt ?? null;
  const failures = numOrNull(ledger?.failures) ?? numOrNull(st?.failures);
  const decisionSamples = numOrNull(ledger?.decisionSamples) ?? numOrNull(st?.decisionSamples);
  const positionSamples = numOrNull(ledger?.positionSamples) ?? numOrNull(st?.positionSamples);
  const fp = ledger?.fastPolicy ?? lp?.status?.fastPolicy ?? lp?.fastPolicy ?? null;
  const rolling = numOrNull(fp?.gps) ?? numOrNull(st?.rollingGamesPerSec) ?? numOrNull(st?.gamesPerSec) ?? numOrNull(lp?.status?.rollingGamesPerSec);
  const etaSec = remaining != null && rolling && rolling > 0 ? Number((remaining / rolling).toFixed(1)) : null;

  const proto = milestone?.protocol ?? null;
  const idle = milestone?.gpsIdleRetest ?? null;
  const exit = milestone?.processExit ?? null;
  const milestoneBlock = milestone || ledger ? {
    reached: milestone?.reached ?? (running === false && total === TARGET),
    hiddenInformation: proto?.hiddenInformation ?? null,
    leakageCount: numOrNull(proto?.leakageCount),
    leakageBasis: proto?.basis ?? null,
    leakCheckStatus: proto?.leakCheck?.status ?? null,
    leakCheckNote: proto?.leakCheck?.note ?? null,
    gpsIdleRetest: idle ? {
      meanGamesPerSec: numOrNull(idle.meanGamesPerSec),
      runs: Array.isArray(idle.runs) ? idle.runs.length : null,
      note: idle.note ?? null,
    } : null,
    processExit: exit ? {
      residualProcesses: numOrNull(exit.verification?.matchingResidualProcesses),
      verifiedAt: exit.verification?.verifiedAt ?? null,
    } : null,
    constraintsHonored: milestone?.constraintsHonored ?? null,
  } : null;

  return {
    targetGames: TARGET, totalGames: total, remainingGames: remaining,
    rollingGamesPerSec: rolling, sessionGamesPerSec: numOrNull(st?.sessionGamesPerSec) ?? numOrNull(lp?.status?.sessionGamesPerSec),
    etaSec, running, completedAt, failures, decisionSamples, positionSamples,
    workers: numOrNull(st?.workers) ?? numOrNull(lp?.status?.workers),
    processes: numOrNull(st?.processes) ?? numOrNull(lp?.status?.processes),
    fastPolicy: fp ? {
      games: numOrNull(fp.games), decisions: numOrNull(fp.decisions),
      winrate: numOrNull(fp.winrate),
      ci95: fp.ci95 ? { lower: fp.ci95.low ?? fp.ci95.lower ?? null, upper: fp.ci95.high ?? fp.ci95.upper ?? null } : null,
      gps: numOrNull(fp.gps), procs: numOrNull(fp.procs), threads: numOrNull(fp.threads),
    } : null,
    milestone: milestoneBlock,
    updatedAt: ledger?.completedAt ?? ledger?.updatedAt ?? st?.updatedAt ?? lp?.status?.updatedAt ?? lp?.updatedAt ?? null,
    source: 'training/v71/solo/ledger.json（100M 达成台账）；training/v78-100m-milestone.json（协议口径）；status.json 为回退',
  };
}

// V77 全量训练（result-v77-full.json + train-v77-full.log）：容错读取，未出 val 不伪造
function buildV77Training() {
  const resFile = path.join(ROOT, 'training', 'v77', 'result-v77-full.json');
  const logFile = path.join(ROOT, 'training', 'v77', 'train-v77-full.log');
  const res = readJsonSafe(resFile);
  if (!res && !fs.existsSync(logFile)) {
    return { available: false, source: path.relative(ROOT, resFile), status: null, live: null, curve: [], best: null };
  }
  const live = { lastEpoch: null, lastStep: null, stepsPerEpoch: null, loss: null, nll: null, valueLoss: null, samplesPerSec: null, elapsedSec: null, done: false };
  let raw = '';
  try { raw = fs.readFileSync(logFile, 'utf8'); } catch { /* 无日志 */ }
  const stepRe = /ep(\d+) step(\d+)(?:\/(\d+))? loss=([\d.]+) nll=([\d.]+) v=([\d.]+) ([\d.]+) smp\/s elapsed=(\d+)s/;
  for (const line of raw.split('\n')) {
    const m = stepRe.exec(line);
    if (m) {
      live.lastEpoch = Number(m[1]); live.lastStep = Number(m[2]); live.stepsPerEpoch = m[3] ? Number(m[3]) : null;
      live.loss = Number(m[4]); live.nll = Number(m[5]); live.valueLoss = Number(m[6]);
      live.samplesPerSec = Number(m[7]); live.elapsedSec = Number(m[8]);
      continue;
    }
    if (line.includes('DONE') || line.includes('early stop')) live.done = true;
  }
  const pid = (() => { try { return parseInt(fs.readFileSync(path.join(ROOT, 'training', 'v77', 'train-v77-full.pid'), 'utf8').trim(), 10) || 0; } catch { return 0; } })();
  const alive = pidAlive(pid);
  const status = res?.done === true ? 'completed' : (alive ? 'running' : (live.lastStep != null ? 'stopped-after-step' : 'stopped-before-epoch'));
  return {
    available: true, source: path.relative(ROOT, resFile),
    tag: res?.tag ?? 'v77-full', params: numOrNull(res?.params), files: numOrNull(res?.files),
    totalExamplesApprox: numOrNull(res?.totalExamplesApprox), gamesApprox: numOrNull(res?.gamesApprox),
    epochs: numOrNull(res?.epochs), batch: numOrNull(res?.batch), lr: numOrNull(res?.lr),
    curve: Array.isArray(res?.curve) ? res.curve : [],
    best: res?.best || null,
    live, pid, alive, status,
    updatedAt: res?.updatedAt ?? null, note: res?.note ?? null,
  };
}

// 训练数据规模：data-v2 缩放集 + data-teacher 教师集；目标 20M，缺口由真实样本推导
function buildDataset() {
  const v2File = path.join(ROOT, 'training', 'v77', 'data-v2', 'manifest.json');
  const teacherFile = path.join(ROOT, 'training', 'v77', 'data-teacher', 'manifest.json');
  const v2 = readJsonSafe(v2File);
  const teacher = readJsonSafe(teacherFile);
  const v2Examples = numOrNull(v2?.totalExamples) ?? null;
  const teacherFileSum = Array.isArray(teacher?.files) ? teacher.files.reduce((a, f) => a + (Number.isFinite(Number(f?.n)) ? Number(f.n) : 0), 0) : null;
  const teacherExamples = numOrNull(teacher?.totalExamples) ?? teacherFileSum;
  const teacherGames = numOrNull(teacher?.totalGamesEncoded) ?? numOrNull(teacher?.games) ?? null;
  const current = v2Examples != null && teacherExamples != null ? v2Examples + teacherExamples : v2Examples;
  const TARGET = 20_000_000;
  const gap = current != null ? Math.max(0, TARGET - current) : null;
  return {
    available: v2Examples != null || teacherExamples != null,
    source: [path.relative(ROOT, v2File), path.relative(ROOT, teacherFile)],
    targetExamples: TARGET,
    currentExamples: current,
    scalingExamples: v2Examples,
    teacherExamples,
    teacherGames,
    teacherFiles: Array.isArray(teacher?.files) ? teacher.files.length : null,
    gapExamples: gap,
    progressPct: current != null && TARGET ? Number((current / TARGET).toFixed(4)) : null,
    updatedAt: teacher?.generatedAt ?? v2?.updatedAt ?? null,
  };
}

// V77 PPO 在线闭环（training/v77/loop/status.json）：动态读取轮次/门禁/ acceptedRef，缺失降级 not-available
function buildLoop() {
  const p = path.join(ROOT, 'training', 'v77', 'loop', 'status.json');
  const s = readJsonSafe(p);
  if (!s) {
    return { available: false, source: path.relative(ROOT, p), running: null, round: null, phase: null,
      acceptedRef: null, gate: null, base: null, lastCheckpoint: null, updatedAt: null };
  }
  const gate = s.gate ?? null;
  const base = s.base ?? null;
  const lc = s.lastCheckpoint ?? null;
  return {
    available: true, source: path.relative(ROOT, p),
    running: typeof s.running === 'boolean' ? s.running : null,
    round: numOrNull(s.round),
    phase: s.phase ?? null,
    acceptedRef: s.acceptedRef ?? null,
    gate: gate ? {
      decision: gate.decision ?? null,
      winrate: numOrNull(gate.winrate),
      ci95: Array.isArray(gate.ci95) ? gate.ci95.map(numOrNull) : (gate.ci95 ?? null),
      atRound: numOrNull(gate.atRound),
    } : null,
    base: base ? {
      games: numOrNull(base.games), decisions: numOrNull(base.decisions), failures: numOrNull(base.failures),
    } : null,
    lastCheckpoint: lc ? {
      round: numOrNull(lc.round), file: lc.file ?? null,
      decisions: numOrNull(lc.decisions), gate: lc.gate ?? null,
    } : null,
    workingSnap: s.workingSnap ?? null,
    updatedAt: s.updatedAt ?? s.finishedAt ?? null,
  };
}

// V77Net 真 RL 轮次：round1（v78-best→r1，96 局前后复评）；round2（r1→r2，300 局前后复评，λ-return/KL 早停）
// 动态探测 candidate-rl2 与 compare-r1-r2-300；缺失回退 round1。两轮口径分列、不混比。
function loadV77NetRl() {
  const dir = path.join(ROOT, 'training', 'v78-ppo');
  const baR1 = readJsonSafe(path.join(dir, 'result-v78-rl-before-after.json'));
  const cmp = readJsonSafe(path.join(dir, 'result-v78-rl-compare-r1-r2-300.json'));
  const evalR1 = readJsonSafe(path.join(dir, 'result-v78-rl-eval-r1-300.json'));
  const evalR2 = readJsonSafe(path.join(dir, 'result-v78-rl-eval-r2-300.json'));
  const rl2Dir = path.join(dir, 'candidate-rl2');
  let rl2Ppo = null, rl2Roll = null;
  if (fs.existsSync(rl2Dir)) {
    let names = [];
    try { names = fs.readdirSync(rl2Dir); } catch { names = []; }
    const f = (re) => names.find((n) => re.test(n));
    const ppoN = f(/ppo-summary/i), rollN = f(/rollout/i);
    if (ppoN) rl2Ppo = readJsonSafe(path.join(rl2Dir, ppoN));
    if (rollN) rl2Roll = readJsonSafe(path.join(rl2Dir, rollN));
  }
  const round = (cmp || rl2Ppo || rl2Roll) ? 2 : 1;
  if (!baR1 && !cmp && !rl2Ppo && !rl2Roll) return null;

  const baSide = (s) => s ? {
    games: numOrNull(s.games), wins: numOrNull(s.wins), losses: numOrNull(s.losses), draws: numOrNull(s.draws),
    winrate: numOrNull(s.winrate), decisions: numOrNull(s.decisions), failures: numOrNull(s.failures),
    bridgeErrors: numOrNull(s.bridgeErrors),
    wilsonCI: s.wilson95 ? { lower: numOrNull(s.wilson95.lower), upper: numOrNull(s.wilson95.upper) } : null,
  } : null;
  const oppList = (oppMap) => Object.entries(oppMap ?? {}).map(([id, o]) => ({
    id,
    before: baSide(o.before), after: baSide(o.after),
    deltaAfterMinusBefore: numOrNull(o.deltaAfterMinusBefore),
    deltaWald95: Array.isArray(o.deltaWald95) ? o.deltaWald95.map(numOrNull) : null,
    significantAt05: o.significantAt05 === true,
  }));
  const rollOppList = (perOpp) => perOpp ? Object.entries(perOpp).map(([id, o]) => ({
    id, games: numOrNull(o.games), wins: numOrNull(o.wins), winrate: numOrNull(o.winrate),
    wilsonCI: o.wilson95 ? { lower: numOrNull(o.wilson95.lower), upper: numOrNull(o.wilson95.upper) } : null,
  })) : [];
  const ppoHistory = (history) => Array.isArray(history) ? history.map((h) => ({
    epoch: numOrNull(h.epoch), trainLoss: numOrNull(h.trainLoss), ppo: numOrNull(h.ppo),
    value: numOrNull(h.value), entropy: numOrNull(h.entropy), approxKL: numOrNull(h.approxKL),
    val: h.val ? { n: numOrNull(h.val.n), CE: numOrNull(h.val.CE), top1: numOrNull(h.val.top1), valueLogloss: numOrNull(h.val.valueLogloss) } : null,
  })) : [];
  const ppoBlock = (pp) => pp ? {
    records: numOrNull(pp.records), train: numOrNull(pp.train), val: numOrNull(pp.val),
    config: pp.config ?? null, history: ppoHistory(pp.history),
  } : null;
  const evalSummary = (ev) => ev ? {
    tag: ev.tag ?? ev.weights?.tag ?? null,
    protocol: ev.protocol ?? null,
    opponents: Object.entries(ev.opponents ?? {}).map(([id, o]) => ({
      id, games: numOrNull(o.games), wins: numOrNull(o.wins), losses: numOrNull(o.losses), draws: numOrNull(o.draws),
      winrate: numOrNull(o.winrate), decisions: numOrNull(o.decisions), failures: numOrNull(o.failures),
      bridgeErrors: numOrNull(o.bridgeErrors),
      wilsonCI: o.wilson95 ? { lower: numOrNull(o.wilson95.lower), upper: numOrNull(o.wilson95.upper) } : null,
    })),
  } : null;

  const cur = cmp || baR1;
  const ro = cmp?.rollout ?? rl2Roll ?? baR1?.rollout ?? null;
  const pp = cmp?.ppo ?? rl2Ppo ?? baR1?.ppo ?? null;
  const opponents = oppList(cur?.opponents);
  const significant = opponents.some((o) => o.significantAt05);

  // round1 历史 96 局块（v78-best→r1），与 round2 的 300 局口径分列
  const round1 = baR1 ? {
    protocol: baR1.protocol ?? null,
    labels: baR1.labels ?? null,
    opponents: oppList(baR1.opponents),
    rollout: baR1.rollout ? {
      episodes: numOrNull(baR1.rollout.episodes), decisions: numOrNull(baR1.rollout.decisions),
      missingLogp: numOrNull(baR1.rollout.missingLogp), handLeakCount: numOrNull(baR1.rollout.opponentHandLeak),
      logpCoverage: numOrNull(baR1.rollout.logpCoverage), opponents: rollOppList(baR1.rollout.perOpponent),
    } : null,
    ppo: ppoBlock(baR1.ppo),
    note: 'round1 为 v78-best→r1 的 96 局前后复评；与 round2 的 300 局口径分列，不混比。',
  } : null;

  // R2 偏离风险：熵升 / KL 逼近早停阈值
  const cfg = pp?.config ?? null;
  const hist = Array.isArray(pp?.history) ? pp.history : [];
  const lastHist = hist.length ? hist[hist.length - 1] : null;
  const firstHist = hist.length ? hist[0] : null;
  const risk = round === 2 ? {
    entropyFirst: numOrNull(firstHist?.entropy),
    entropyLast: numOrNull(lastHist?.entropy),
    approxKLLast: numOrNull(lastHist?.approxKL),
    klStop: numOrNull(cfg?.klStop),
    klEarlyStopTriggered: lastHist && cfg?.klStop != null && Number.isFinite(lastHist.approxKL)
      ? lastHist.approxKL >= cfg.klStop : false,
    note: 'R2 价值目标 λ-return（G_t=GAE_t+V_old(s_t)，clip 0..1，BCE；三模式可配）；KL 早停 0.08 在 ep6 触发；熵由 .2946 升至 .4253、KL 逼近早停阈值，存在策略偏离风险。',
  } : null;

  return {
    rlIteration: round,
    source: cmp ? 'result-v78-rl-compare-r1-r2-300.json' : (baR1 ? 'result-v78-rl-before-after.json' : 'candidate-rl2/ppo-summary'),
    rollout: ro ? {
      episodes: numOrNull(ro.episodes), decisions: numOrNull(ro.decisions),
      missingLogp: numOrNull(ro.missingLogp), handLeakCount: numOrNull(ro.opponentHandLeak),
      logpCoverage: numOrNull(ro.logpCoverage), opponents: rollOppList(ro.perOpponent),
    } : null,
    curriculum: ro?.curriculum ? {
      activeStage: ro.curriculum.activeStage ?? null,
      externalWeights: ro.curriculum.externalWeights ?? null,
      opponentCounts: ro.curriculum.opponentCounts ?? null,
      rewardStats: ro.curriculum.rewardStats ?? null,
      bcConfig: ro.curriculum.bcConfig ?? null,
      consumedConfig: numOrNull(ro.curriculum.consumedConfig) ?? numOrNull(ro.episodes),
    } : null,
    ppo: ppoBlock(pp),
    beforeAfter: {
      protocol: cur?.protocol ?? null,
      labels: cmp?.labels ?? null,
      opponents,
      note: cur?.note ?? null,
    },
    round1,
    evalR1: evalSummary(evalR1),
    evalR2: evalSummary(evalR2),
    risk,
    significant,
    qualified: false,
    note: '真 RL 链路两轮打通（GAE/λ-return 价值目标、KL 早停、课程实消费），但两轮均未检出显著提升，且 R2 有熵升/KL 逼近早停的偏离风险。',
  };
}

// V77Net 接管 SoloStone 完整对局（training/v78-ppo）：Python 侧车只读推理，区别于旧 16 维 loop
function buildV77Net() {
  const p = path.join(ROOT, 'training', 'v78-ppo', 'result-v77-full-best.json');
  const s = readJsonSafe(p);
  if (!s) {
    return { available: false, source: path.relative(ROOT, p), opponents: [], audit: null, trajectoryDump: null, finetuneCheck: null, limitations: [] };
  }
  const opp = s.opponents && typeof s.opponents === 'object' ? s.opponents : {};
  const opponents = Object.entries(opp).map(([id, o]) => ({
    id,
    games: numOrNull(o.games), wins: numOrNull(o.wins), losses: numOrNull(o.losses),
    winrate: numOrNull(o.winrate),
    failures: numOrNull(o.failures), bridgeErrors: numOrNull(o.bridgeErrors),
    wilsonCI: o.wilson95 ? { lower: numOrNull(o.wilson95.lower), upper: numOrNull(o.wilson95.upper) } : null,
    pairedBootstrap95: o.pairedBootstrap95 ?? null,
    signTest: o.signTest ?? null,
  }));

  const finFile = path.join(ROOT, 'training', 'v78-ppo', 'finetune-check.json');
  const fin = readJsonSafe(finFile);
  let trajSizeMB = null;
  try {
    if (s.trajectoryDump && fs.existsSync(s.trajectoryDump)) trajSizeMB = Math.round(fs.statSync(s.trajectoryDump).size / 1048576 * 10) / 10;
  } catch { /* 无轨迹文件 */ }

  const audit = s.audit ?? null;
  return {
    available: true, source: path.relative(ROOT, p),
    weights: s.weights ? { tag: s.weights.tag ?? null, file: s.weights.file ?? null } : null,
    opponents,
    audit: audit ? {
      decisions: numOrNull(audit.decisions), checked: numOrNull(audit.checked),
      handLeakCount: numOrNull(audit.opponentHandLeak),
    } : null,
    trajectoryDump: s.trajectoryDump ?? null,
    trajectorySizeMB: trajSizeMB,
    finetuneCheck: fin ? {
      records: numOrNull(fin.records), trainN: numOrNull(fin.train), valN: numOrNull(fin.val),
      epochs: numOrNull(fin.epochs),
      valCE: numOrNull(fin.finalVal?.CE), valTop1: numOrNull(fin.finalVal?.top1),
      valValueLogloss: numOrNull(fin.finalVal?.valueLogloss),
      weightsWritten: fin.weightsWritten === true,
      consistencyNote: fin.consistencyNote ?? null,
    } : null,
    protocol: s.protocol ?? null,
    limitations: Array.isArray(s.knownLimitations) ? s.knownLimitations : [],
    note: 'V77Net 经 Python 侧车接管 SoloStone 完整对局；每对手 96 局、0 失败/0 桥接错误；Wilson CI 跨 0.5，未显著领先；侧车只读推理，未改写权重；区别于旧 16 维 loop。',
    rl: loadV77NetRl(),
    generatedAt: s.generatedAt ?? null,
  };
}

// 开源 AI 校准 / 改进曲线 / 课程控制器（training/v78-open）：基线 1024 vs 接线检查点 64，权重未变不构成提升
function buildOpenSource() {
  const calFile = path.join(ROOT, 'training', 'v78-open', 'rule-calibration.json');
  const impFile = path.join(ROOT, 'training', 'v78-open', 'curve-checkpoints', 'improvement-curve.json');
  const cfgFile = path.join(ROOT, 'training', 'v78-open', 'consumed-config.json');
  const m6File = path.join(ROOT, 'training', 'v78-open', 'm6-golden-diff.json');
  const engFile = path.join(ROOT, 'training', 'v78-open', 'open-engines-report.json');
  const cal = readJsonSafe(calFile);
  const imp = readJsonSafe(impFile);
  const cfg = readJsonSafe(cfgFile);
  const m6 = readJsonSafe(m6File);
  const eng = readJsonSafe(engFile);

  const tavern = cal?.evidence?.fireplace ?? null;
  const calibration = cal ? {
    mechanicsRows: numOrNull(cal.counts?.mechanicsRows),
    sampledKeyCards: numOrNull(cal.counts?.sampledKeyCards),
    resolvedMismatches: numOrNull(cal.counts?.resolvedMismatches),
    openMismatches: numOrNull(cal.counts?.openMismatches),
    blockedMismatches: numOrNull(cal.counts?.blockedMismatches),
    partialPass: numOrNull(cal.counts?.partialPass),
    m6ComparedCards: numOrNull(cal.counts?.m6ComparedCards),
    mismatches: Array.isArray(cal.mismatches) ? cal.mismatches.map((m) => ({ id: m.id ?? null, area: m.area ?? null, status: m.status ?? null, detail: m.detail ?? null })) : [],
    m6Buckets: m6?.summary ? {
      consistent: numOrNull(m6.summary.consistent), inconsistent: numOrNull(m6.summary.inconsistent),
      partial: numOrNull(m6.summary.partial), notComparable: numOrNull(m6.summary.notComparable),
    } : null,
    engineSmoke: Array.isArray(eng?.engines) ? eng.engines.map((x) => ({
      engine: x.engine ?? null, games: numOrNull(x.games), completed: numOrNull(x.completed),
      decisions: numOrNull(x.totalDecisions), errors: numOrNull(x.totalErrors), returnCode: numOrNull(x.hostReturnCode),
    })) : [],
    tavernLab: tavern ? {
      source: tavern.source ?? null, decisions: numOrNull(tavern.decisions),
      bridgeErrors: numOrNull(tavern.bridgeErrors), phaseCounts: tavern.phaseCounts ?? null,
    } : null,
  } : null;

  const improvementCurve = imp ? {
    subject: imp.subject ?? null,
    status: imp.status ? {
      baselineComplete: imp.status.baselineComplete === true,
      checkpointAvailable: imp.status.checkpointAvailable === true,
      v78BaselineComplete: imp.status.v78BaselineComplete === true,
      postTrainingComplete: imp.status.postTrainingComplete === true,
      postTrainingGames: numOrNull(imp.status.postTrainingGames),
      v78BaselineGames: imp.status.v78BaselineGames ?? null,
      note: imp.status.note ?? null,
    } : null,
    postTrainingComplete: imp.status?.postTrainingComplete === true,
    points: Array.isArray(imp.points) ? imp.points.map((p) => ({
      opponent: p.opponent ?? null,
      baseline: p.baseline ? { wins: numOrNull(p.baseline.wins), n: numOrNull(p.baseline.n), winrate: numOrNull(p.baseline.winrate),
        ci: p.baseline.ci ? { lower: numOrNull(p.baseline.ci.lower), upper: numOrNull(p.baseline.ci.upper) } : null, smallSample: p.baseline.smallSample ?? null } : null,
      checkpoint: p.checkpoint ? { wins: numOrNull(p.checkpoint.wins), n: numOrNull(p.checkpoint.n), winrate: numOrNull(p.checkpoint.winrate),
        ci: p.checkpoint.ci ? { lower: numOrNull(p.checkpoint.ci.lower), upper: numOrNull(p.checkpoint.ci.upper) } : null, smallSample: p.checkpoint.smallSample ?? null, caveat: p.checkpoint.caveat ?? null } : null,
      v78Baseline: p.v78Baseline ? { wins: numOrNull(p.v78Baseline.wins), n: numOrNull(p.v78Baseline.n), winrate: numOrNull(p.v78Baseline.winrate),
        ci: p.v78Baseline.ci ? { lower: numOrNull(p.v78Baseline.ci.lower), upper: numOrNull(p.v78Baseline.ci.upper) } : null, smallSample: p.v78Baseline.smallSample ?? null, caveat: p.v78Baseline.caveat ?? null } : null,
      pendingPostTraining: p.pendingPostTraining === true,
    })) : [],
    note: '基线为 1024 局/对手；接线检查点仅 64 局/对手且权重未更新，不构成训练提升证据；post-training 曲线待真实训练轮次后补采。',
  } : null;

  const curriculum = cfg ? {
    activeStage: cfg.activeStage ?? null,
    stageGoal: cfg.stageGoal ?? null,
    episodes: numOrNull(cfg.episodeCount),
    opponentCounts: cfg.opponentCounts ?? null,
    rewardStats: cfg.rewardStats ?? null,
    resolvedExternalWeights: cfg.resolvedExternalWeights ?? null,
    selfPlayWeight: numOrNull(cfg.selfPlayWeight),
    overSamplingMultiplier: cfg.weaknessTilt?.overSamplingMultiplier ?? null,
    resultReward: cfg.weaknessTilt?.resultReward ?? null,
    bc: cfg.bc ?? cfg.weaknessTilt?.imitationTrajectory ?? null,
    excluded: Array.isArray(cfg.excluded) ? cfg.excluded : [],
    integrationLayer: cfg.integrationLayer ?? null,
    note: '课程控制器已接通采样/奖励/BC 配置，但未接进受保护 V77 训练主循环的梯度步。',
  } : null;

  return {
    available: !!(cal || imp || cfg),
    source: [path.relative(ROOT, calFile), path.relative(ROOT, impFile), path.relative(ROOT, cfgFile)],
    calibration, improvementCurve, curriculum,
  };
}

// V77 v78 最终训练（result-v78-full.json）+ v78 L1 门禁（l1/result-v78-full.json）+ data-v3 审计
function buildV78Training() {
  const p = path.join(ROOT, 'training', 'v77', 'result-v78-full.json');
  const res = readJsonSafe(p);
  if (!res) {
    return { available: false, source: path.relative(ROOT, p), status: null, curve: [], best: null, l1: null, dataAudit: null };
  }
  const epochs = numOrNull(res.epochs);
  const curve = Array.isArray(res.curve) ? res.curve : [];
  const running = !(res.done === true) && epochs != null && curve.length < epochs;
  const status = running ? 'running' : 'completed';

  // v78 L1 门禁（vs v6.5 锚点）；与旧 ep3 L1 37.86% 持平，未提升
  const l1File = path.join(ROOT, 'training', 'v77', 'l1', 'result-v78-full.json');
  const l1Raw = readJsonSafe(l1File);
  const l1 = l1Raw ? {
    available: true, source: path.relative(ROOT, l1File),
    weights: l1Raw.weights ? { tag: l1Raw.weights.tag ?? null, file: l1Raw.weights.file ?? null } : null,
    games: l1Raw.games ? {
      valid: numOrNull(l1Raw.games.valid), wins: numOrNull(l1Raw.games.wins), losses: numOrNull(l1Raw.games.losses),
      draws: numOrNull(l1Raw.games.draws), failures: numOrNull(l1Raw.games.failures), decisions: numOrNull(l1Raw.games.decisions),
      netFirst: numOrNull(l1Raw.games.netFirst), netSecond: numOrNull(l1Raw.games.netSecond),
    } : null,
    winrate: numOrNull(l1Raw.winrate),
    wilson95: l1Raw.wilson95 ? {
      winrate: numOrNull(l1Raw.wilson95.winrate), lower: numOrNull(l1Raw.wilson95.lower), upper: numOrNull(l1Raw.wilson95.upper),
      n: numOrNull(l1Raw.wilson95.n), wins: numOrNull(l1Raw.wilson95.wins),
    } : null,
    pairedBootstrap95: l1Raw.pairedBootstrap95 ?? null,
    signTest: l1Raw.signTest ?? null,
    gate: l1Raw.gate ? {
      passPoint: numOrNull(l1Raw.gate.passPoint), passLower: numOrNull(l1Raw.gate.passLower),
      decision: l1Raw.gate.decision ?? null, reason: l1Raw.gate.reason ?? null,
    } : null,
    sideSplit: l1Raw.sideSplit ?? null,
    timing: l1Raw.timing ?? null,
    knownLimitations: Array.isArray(l1Raw.knownLimitations) ? l1Raw.knownLimitations : [],
  } : { available: false, source: path.relative(ROOT, l1File) };

  // data-v3 编码/泄漏审计
  const auditFile = path.join(ROOT, 'training', 'v77', 'data-v3', 'audit.json');
  const manifestFile = path.join(ROOT, 'training', 'v77', 'data-v3', 'manifest.json');
  const auditRaw = readJsonSafe(auditFile);
  const manifestRaw = readJsonSafe(manifestFile);
  const encoding = manifestRaw?.encoding ?? null;
  const actLocIdx = Array.isArray(encoding?.actionTypes) ? encoding.actionTypes.indexOf('ACTIVATE_LOCATION') : -1;
  const actLocDist = auditRaw?.actionTypeDist ?? {};
  const actLocCount = actLocIdx >= 0 ? numOrNull(actLocDist[String(actLocIdx)]) : null;
  const dataAudit = auditRaw ? {
    shards: numOrNull(auditRaw.shards), rows: numOrNull(auditRaw.rows),
    globalWidth: numOrNull(auditRaw.globalWidth),
    selfOtherPct: numOrNull(auditRaw.selfOtherPct), foeOtherPct: numOrNull(auditRaw.foeOtherPct),
    oovTokenCount: numOrNull(auditRaw.oovTokenCount), oovPct: numOrNull(auditRaw.oovPct),
    weaponRowsPct: numOrNull(auditRaw.weaponRowsPct), weaponRows: numOrNull(auditRaw.weaponRows),
    activateLocationAction: actLocIdx >= 0 ? { index: actLocIdx, count: actLocCount, zeroShot: actLocCount == null || actLocCount === 0 } : null,
    actionTypeDist: actLocDist,
    leakageAudit: manifestRaw?.leakageAudit ? {
      rowsChecked: numOrNull(manifestRaw.leakageAudit.rowsChecked),
      issues: Array.isArray(manifestRaw.leakageAudit.issues) ? manifestRaw.leakageAudit.issues : [],
      truthEncoded: manifestRaw.leakageAudit.truthEncoded ?? null,
      forbiddenFieldsRedacted: true,
    } : null,
    games: numOrNull(manifestRaw?.games),
  } : null;

  // RL 阶段未做：off-policy 轨迹缺 old-logp/GAE，如实标注
  const rlStage = {
    done: false,
    note: '本轮未做 RL：off-policy 轨迹缺 old-logp / GAE，无法直接接 PPO/策略梯度；待轨迹补齐后再训。',
  };

  const l1Wr = numOrNull(l1Raw?.winrate);
  return {
    available: true, source: path.relative(ROOT, p),
    tag: res.tag ?? 'v78-full', params: numOrNull(res.params), files: numOrNull(res.files),
    totalExamplesApprox: numOrNull(res.totalExamplesApprox), gamesApprox: numOrNull(res.gamesApprox),
    epochs, batch: numOrNull(res.batch), lr: numOrNull(res.lr),
    curve, best: res.best || null,
    status, running, final: status === 'completed',
    live: { epoch: curve.length, targetEpoch: epochs },
    l1, dataAudit, rlStage,
    comparison: {
      oldEp3Winrate: 0.3786,
      v78Winrate: l1Wr,
      delta: l1Wr == null ? null : Number((l1Wr - 0.3786).toFixed(4)),
      note: '与旧 ep3 37.86% 持平，未提升；不是回归，也不代表桥接修复有效。',
    },
    note: res.note ?? null,
    noImprovement: res.noImp === 1,
    updatedAt: res.updatedAt ?? null,
  };
}

function buildV76Training() {
  const read = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')); } catch { return null; } };
  const snap = (rel, fallbackTag) => {
    const res = read(rel);
    if (!res) return null;
    // v7.6 14M 全量训练看板：直接读训练脚本每 epoch 落盘的 result JSON，不伪造
    const curve = Array.isArray(res.curve) ? res.curve.map((c) => ({
      epoch: c.epoch, epochLr: c.epochLr ?? null, sec: c.sec ?? null, samplesSeen: c.samplesSeen ?? null,
      samplesPerSec: c.samplesPerSec ?? null, trainLoss: c.trainLoss ?? null, trainNLL: c.trainNLL ?? null,
      trainValueLoss: c.trainValueLoss ?? null, trainTypeCE: c.trainTypeCE ?? null, trainTypeTop1: c.trainTypeTop1 ?? null,
      val: c.val || null, gpu: c.gpu || null, peakAllocMB: c.peakAllocMB ?? null,
    })) : [];
    let pid = 0;
    try { pid = parseInt(fs.readFileSync(path.join(ROOT, 'training/v75/scaling', `train-${fallbackTag}.pid`), 'utf8').trim(), 10) || 0; } catch { /* 无 pid 文件 */ }
    const alive = pidAlive(pid);
    let status = res.done === true ? 'completed' : alive ? 'running'
      : (curve.length ? 'stopped-after-epoch' : 'stopped-before-epoch');
    return {
      schema: 'v76-14m-training/1', source: rel,
      tag: res.tag || fallbackTag, params: res.params ?? null, files: res.files ?? null, totalExamplesApprox: res.totalExamplesApprox ?? null,
      gamesApprox: res.gamesApprox ?? null, epochs: res.epochs ?? null, batch: res.batch ?? null, lr: res.lr ?? null,
      best: res.best || null, noImp: res.noImp ?? null, updatedAt: res.updatedAt || null, done: res.done === true,
      pid, alive, status, curve,
    };
  };
  const v1 = snap('training/v75/scaling/result-14m-full.json', '14m-full');
  const v2 = snap('training/v75/scaling/result-14m-full-v2.json', '14m-full-v2');
  const v3 = snap('training/v75/scaling/result-14m-full-v3.json', '14m-full-v3');
  for (const r of [v1, v2, v3]) { if (r) r.live = readLiveLog(r.tag); }
  const div = read('training/v75/scaling/v2-divergence.json');
  if (v2 && div) { v2.divergence = div; v2.status = 'aborted-diverged'; }
  if (!v1 && !v2 && !v3) return null;
  // 顶层镜像当前活跃 run（有 v3 用 v3，其次 v2，否则 v1）；runs 保留各代曲线，看板逐代展示
  const active = v3 || v2 || v1;
  return {
    ...active,
    schema: 'v76-14m-training/1',
    runs: { v1, v2, v3 },
    sources: [v1?.source, v2?.source, v3?.source].filter(Boolean),
  };
}

function refreshLivePolicy() {
  try {
    lastLivePolicy = buildLivePolicy(100);
  } catch { /* 聚合异常不影响主服务 */ }
}
refreshLivePolicy();

// ---------- 内存状态 ----------
const RING_MAX = 600;
const ring = [];
/** @type {Map<string, any[]>} gameEvents */
const gameEvents = new Map();
/** @type {Map<string, object>} gameMeta */
const gameMeta = new Map();
let lastSnapshot = null;
let latestMetrics = null;
/** @type {Set<import('node:http').ServerResponse>} sseClients */
const sseClients = new Set();

// ---------- 工具 ----------
function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function safeId(id) { return String(id).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80); }

// ---------- 训练账本读取（防御式：字段缺失不崩溃） ----------
function collectStatus() {
  const summary = readJsonSafe(path.join(ROOT, 'training', 'rl', 'summary.json'));
  const report = readJsonSafe(path.join(ROOT, 'training', 'v67-rl-report.json'));
  const audit = readJsonSafe(path.join(ROOT, 'training', 'card-effect-audit.json'));
  const ssLoop = readJsonSafe(path.join(ROOT, 'training', 'solostone', 'loop-summary.json'));
  const ssBench = readJsonSafe(path.join(ROOT, 'training', 'solostone', 'bench-summary.json'));
  // v7.1 新训练流（v71 训练器每轮写 status/stream + summary）
  const v71Status = readJsonSafe(path.join(ROOT, 'training', 'v71', 'train', 'status.json'))
    || readJsonSafe(path.join(ROOT, 'training', 'v71', 'train', 'stream.json'));
  const v71Summary = readJsonSafe(path.join(ROOT, 'training', 'v71', 'train', 'summary.json'));
  const v71 = v71Status || v71Summary || null;
  // v7.1/v8：SoloStone 100M 常驻训练、双引擎评测、开源 AI 分项、卡组理解力
  const soloStatus = readJsonSafe(path.join(ROOT, 'training', 'v71', 'solo', 'status.json'));
  const soloLedger = readJsonSafe(path.join(ROOT, 'training', 'v71', 'solo', 'ledger.json'));
  const solostoneV71 = soloStatus || soloLedger ? { status: soloStatus, ledger: soloLedger } : null;
  const openFinal = readJsonSafe(path.join(ROOT, 'training', 'v71', 'eval', 'open-opponents.json'));
  const hsBenchFinal = readJsonSafe(path.join(ROOT, 'training', 'v71', 'hsbench', 'model-final.json'));
  const hsBenchBase = readJsonSafe(path.join(ROOT, 'training', 'v71', 'hsbench', 'model-baseline.json'));
  const openSrc = openFinal || hsBenchFinal || hsBenchBase;
  const openOpponents = Array.isArray(openSrc?.matchups) ? {
    source: openFinal ? 'training/v71/eval/open-opponents.json' : (hsBenchFinal ? 'training/v71/hsbench/model-final.json' : 'training/v71/hsbench/model-baseline.json'),
    generatedAt: openSrc.generatedAt || null,
    matchups: openSrc.matchups,
  } : null;
  const v71EvalBase = readJsonSafe(path.join(ROOT, 'training', 'v71', 'eval', 'baseline-deployed.json'));
  const v71EvalCand = readJsonSafe(path.join(ROOT, 'training', 'v71', 'eval', 'candidate.json'));
  const v71Eval = { baseline: v71EvalBase, candidate: v71EvalCand };
  const deckEval = readJsonSafe(path.join(ROOT, 'training', 'v71', 'deck', 'eval.json'));

  const oldHistory = Array.isArray(summary?.history) ? summary.history.slice(-30) : [];
  const v71History = Array.isArray(v71?.history) ? v71.history.slice(-40) : [];
  const history = v71History.length ? v71History : oldHistory;
  const rl = {
    cumGames: summary?.cumGames ?? null,
    cumSamples: summary?.cumSamples ?? null,
    iterations: summary?.iterations ?? null,
    history,
  };

  let ss = { games: null, decisionSamples: null, positionSamples: null };
  if (Array.isArray(ssLoop?.rounds)) {
    let games = 0, dec = 0, pos = 0;
    for (const r of ssLoop.rounds) {
      games += r?.solostone?.games || 0;
      dec += r?.solostone?.decisionSamples || 0;
      pos += r?.solostone?.positionSamples || 0;
    }
    ss = { games, decisionSamples: dec, positionSamples: pos };
  } else if (ssBench) {
    const batches = Object.values(ssBench.batches || {});
    ss = {
      games: batches.reduce((a, b) => a + (b.games || 0), 0) || null,
      decisionSamples: batches.reduce((a, b) => a + (b.decisionSamples || 0), 0) || null,
      positionSamples: batches.reduce((a, b) => a + (b.positionSamples || 0), 0) || null,
    };
  }
  if (!ss.games && report?.headline?.soloStoneGames != null) ss.games = report.headline.soloStoneGames;
  if (!ss.decisionSamples && report?.headline?.soloStoneDecisionSamples != null) ss.decisionSamples = report.headline.soloStoneDecisionSamples;
  if (!ss.positionSamples && report?.headline?.soloStonePositionSamples != null) ss.positionSamples = report.headline.soloStonePositionSamples;

  let parityCoverage = null;
  const cov = audit?.metrics?.coverage;
  const base = audit?.metrics?.baseline;
  if (cov && base?.total) parityCoverage = Number((cov.matched / base.total).toFixed(4));

  let checkpoints = 0;
  try {
    checkpoints = fs.readdirSync(path.join(ROOT, 'training', 'rl')).filter((f) => /^checkpoint-iter-\d+\.json$/.test(f)).length;
  } catch { checkpoints = 0; }

  let weights = null;
  try { weights = readWeightsMeta(); } catch { weights = { available: false }; }

  return {
    live: latestMetrics,
    source: latestMetrics?.source || null,
    rl,
    v71,
    solostoneV71,
    openOpponents,
    v71Eval,
    deckEval,
    report: report?.headline || null,
    solostone: ss,
    parityCoverage,
    weights,
    files: {
      summary: !!summary,
      report: !!report,
      checkpoints,
      solostone: !!(ssLoop || ssBench || soloStatus || soloLedger),
      v71: !!(v71Status || v71Summary),
      openOpponents: !!openSrc,
      deckEval: !!deckEval,
    },
    updatedAt: new Date().toISOString(),
  };
}

// ---------- 回放持久化 ----------
function flushReplay(gameId) {
  const events = gameEvents.get(gameId) || [];
  if (!events.length) return;
  const file = path.join(REPLAY_DIR, `${safeId(gameId)}.jsonl`);
  const lines = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.writeFileSync(file, lines, 'utf8');
  const meta = gameMeta.get(gameId) || {};
  meta.id = gameId;
  meta.actions = events.filter((e) => e.kind === 'snapshot' || e.kind === 'actionlog').length;
  meta.endedAt = meta.endedAt || new Date().toISOString();
  gameMeta.set(gameId, meta);
}

function loadReplaysFromDisk() {
  gameMeta.clear();
  let files = [];
  try { files = fs.readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.jsonl')); } catch { files = []; }
  for (const f of files) {
    const id = safeId(f.replace(/\.jsonl$/, ''));
    const meta = { id, label: id, startedAt: null, endedAt: null, actions: 0, winner: null, playerHero: null, enemyHero: null };
    try {
      const lines = fs.readFileSync(path.join(REPLAY_DIR, f), 'utf8').split('\n').filter(Boolean);
      if (lines.length) {
        const first = JSON.parse(lines[0]);
        const last = JSON.parse(lines[lines.length - 1]);
        meta.startedAt = first.ts || null;
        meta.endedAt = last.ts || null;
        meta.actions = lines.length;
        meta.winner = last.winner || last.snapshot?.winner || null;
        meta.decisions = last.decisions ?? null;
        meta.seed = last.seed ?? null;
        meta.gameIndex = last.gameIndex ?? null;
        meta.playerDeck = last.playerDeck || null;
        meta.enemyDeck = last.enemyDeck || null;
        meta.playerHero = first.snapshot?.players?.player?.heroName || first.playerHero || null;
        meta.enemyHero = first.snapshot?.players?.enemy?.heroName || first.enemyHero || null;
        meta.label = replayLabel(meta);
      }
    } catch { /* 损坏文件跳过 */ }
    gameMeta.set(id, meta);
  }
}

function replayLabel(meta) {
  if (!meta) return '';
  const p = meta.playerDeck || meta.playerHero || 'P';
  const e = meta.enemyDeck || meta.enemyHero || 'E';
  const win = meta.winner === 'player' ? '我方胜' : meta.winner === 'enemy' ? '敌方胜' : meta.winner === 'draw' ? '平局' : '进行中';
  const steps = meta.decisions ?? meta.actions ?? 0;
  return `${p} vs ${e} · seed ${meta.seed ?? '-'} · ${win} · ${steps} 步`;
}

function replayMetaList() {
  return [...gameMeta.values()].sort((a, b) => (b.endedAt || '').localeCompare(a.endedAt || ''));
}

function readReplay(id) {
  const file = path.join(REPLAY_DIR, `${safeId(id)}.jsonl`);
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { meta: gameMeta.get(safeId(id)) || { id: safeId(id) }, lines };
}

// ---------- SSE ----------
function broadcast(ev) {
  ring.push(ev);
  if (ring.length > RING_MAX) ring.shift();
  const payload = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function handleSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });
  sseClients.add(res);
  res.write(`data: ${JSON.stringify({ type: 'replays', data: replayMetaList() })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: 'showcase', data: showcasePool.list({ pageSize: SHOWCASE_MAX }).items })}\n\n`);
  if (lastProgress) res.write(`data: ${JSON.stringify({ type: 'progress', data: lastProgress })}\n\n`);
  if (lastLivePolicy) res.write(`data: ${JSON.stringify({ type: 'live-policy', data: lastLivePolicy })}\n\n`);
  if (lastSnapshot) res.write(`data: ${JSON.stringify(lastSnapshot)}\n\n`);
  if (latestMetrics) res.write(`data: ${JSON.stringify({ type: 'status', data: latestMetrics })}\n\n`);

  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 25000);
  req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
}

// ---------- 事件接收 ----------
function handleIngest(req, res) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 1024 * 1024) req.destroy();
  });
  req.on('end', () => {
    let raw;
    try { raw = JSON.parse(body || '{}'); } catch { res.writeHead(400); return res.end('bad json'); }
    if (!raw.kind) { res.writeHead(400); return res.end('missing kind'); }
    // 字段级掩码：默认剔除对手手牌/牌库/奥秘身份/英雄牌/任务与一切 truth；godView 仅显式开启时保留完整手牌。
    const godView = raw.godView === true;
    let ev = sanitizeEvent(raw, { godView });
    ev.id = raw.id || crypto.randomUUID();
    ev.ts = raw.ts || new Date().toISOString();
    ev.godView = godView;

    const gameId = ev.gameId ? safeId(ev.gameId) : null;
    if (gameId) {
      const list = gameEvents.get(gameId) || [];
      list.push(ev);
      if (list.length > 2000) list.shift();
      gameEvents.set(gameId, list);
      const meta = gameMeta.get(gameId) || { id: gameId, label: gameId, startedAt: null, endedAt: null, actions: 0, winner: null };
      if (ev.meta) Object.assign(meta, ev.meta);
      if (ev.snapshot?.players?.player?.heroName) meta.playerHero = ev.snapshot.players.player.heroName;
      if (ev.snapshot?.players?.enemy?.heroName) meta.enemyHero = ev.snapshot.players.enemy.heroName;
      if (ev.seed != null) meta.seed = ev.seed;
      if (ev.gameIndex != null) meta.gameIndex = ev.gameIndex;
      if (ev.playerDeck) meta.playerDeck = ev.playerDeck;
      if (ev.enemyDeck) meta.enemyDeck = ev.enemyDeck;
      if (ev.decisions != null) meta.decisions = ev.decisions;
      if (ev.kind === 'gameend') {
        meta.winner = ev.winner ?? meta.winner ?? null;
        meta.endedAt = ev.ts;
      }
      meta.startedAt = meta.startedAt || ev.ts;
      meta.label = replayLabel(meta);
      gameMeta.set(gameId, meta);
      meta._dirty = true;
    }

    if (ev.kind === 'snapshot') lastSnapshot = ev;
    if (ev.metrics) latestMetrics = ev.metrics;
    // 事件即写即落盘：持久化文件始终只含掩码后的公开事件（gameend 仅用于元信息收尾）
    if (gameId) flushReplay(gameId);

    broadcast(ev);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, id: ev.id }));
  });
}

// ---------- 精选对局池 ----------
function handleShowcaseList(req, res, u) {
  const f = {
    hero: u.searchParams.get('hero') || '',
    class: u.searchParams.get('class') || u.searchParams.get('heroClass') || '',
    opponent: u.searchParams.get('opponent') || '',
    result: u.searchParams.get('result') || '',
    tag: u.searchParams.get('tag') || '',
    sort: u.searchParams.get('sort') || 'score',
    page: Number(u.searchParams.get('page') || 1),
    pageSize: Number(u.searchParams.get('pageSize') || 20),
  };
  const out = showcasePool.list(f);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
  res.end(JSON.stringify(out));
}

function handleShowcaseRead(req, res, id) {
  const data = showcasePool.read(id);
  if (!data) { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'showcase replay not found' })); }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
  res.end(JSON.stringify(data));
}

function handleShowcaseIngest(req, res) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 4 * 1024 * 1024) req.destroy();
  });
  req.on('end', () => {
    let raw;
    try { raw = JSON.parse(body || '{}'); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('bad json'); }
    const meta = raw.meta || raw;
    const events = Array.isArray(raw.events) ? raw.events : [];
    if (!meta || typeof meta !== 'object') { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('missing meta'); }
    const result = showcasePool.addGame(meta, events);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(result));
  });
}

// ---------- 静态文件 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function placeholderCard() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="360" viewBox="0 0 256 360">
    <rect x="8" y="8" width="240" height="344" rx="22" fill="#22304a" stroke="#6b7fa3" stroke-width="4"/>
    <rect x="28" y="70" width="200" height="180" rx="14" fill="#162033"/>
    <text x="128" y="170" font-size="28" fill="#8fa3c7" text-anchor="middle" font-family="sans-serif">?</text>
  </svg>`;
  return Buffer.from(svg, 'utf8');
}

function serveCardArt(req, res, urlPath) {
  const m = urlPath.match(/^\/v5\/(cardart-hd|cardart)\/([a-z0-9_.-]+\.webp)$/i);
  if (!m) { res.writeHead(404); return res.end('not found'); }
  const sub = m[1], file = m[2].toLowerCase();
  const candidate = path.join(PUBLIC_DIR, sub, file);
  if (fs.existsSync(candidate)) {
    res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache' });
    return fs.createReadStream(candidate).pipe(res);
  }
  if (sub === 'cardart-hd') {
    const fallback = path.join(PUBLIC_DIR, 'cardart', file);
    if (fs.existsSync(fallback)) {
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(fallback).pipe(res);
    }
  }
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
  res.end(placeholderCard());
}

function serveStatic(req, res, urlPath) {
  let rel;
  if (urlPath === '/' || urlPath === '/index.html') rel = 'index.html';
  else if (urlPath.startsWith('/monitor/')) rel = urlPath.slice('/monitor/'.length);
  else rel = urlPath.replace(/^\//, '');
  const file = path.join(MONITOR_DIR, rel);
  if (!file.startsWith(MONITOR_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); return res.end('not found');
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

// ---------- 路由 ----------
const server = http.createServer((req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = u.pathname;

  if (req.method === 'GET' && p === '/events') return handleSse(req, res);
  if (req.method === 'POST' && p === '/ingest') return handleIngest(req, res);
  if (req.method === 'GET' && p === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(collectStatus()));
  }
  if (req.method === 'GET' && p === '/api/replays') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(replayMetaList()));
  }
  if (req.method === 'GET' && p.startsWith('/api/replay/')) {
    const id = safeId(p.slice('/api/replay/'.length));
    const data = readReplay(id);
    if (!data) { res.writeHead(404); return res.end('replay not found'); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(data));
  }
  if (req.method === 'GET' && p === '/api/progress') {
    refreshProgress();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(lastProgress));
  }
  if (req.method === 'GET' && p === '/api/live-policy') {
    const limit = Math.min(500, Math.max(1, Number(u.searchParams.get('limit')) || 100));
    const lpPayload = buildLivePolicy(limit);
    // 广播快照保留全量视图；?limit=N 仅作分页返回，不缩小 SSE 快照
    if (!u.searchParams.has('limit')) lastLivePolicy = lpPayload;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(lpPayload));
  }
  if (req.method === 'GET' && p === '/api/showcase') return handleShowcaseList(req, res, u);
  if (req.method === 'POST' && p === '/api/showcase/ingest') return handleShowcaseIngest(req, res);
  if (req.method === 'GET' && p.startsWith('/api/showcase/')) {
    const id = safeId(p.slice('/api/showcase/'.length));
    return handleShowcaseRead(req, res, id);
  }
  if (req.method === 'GET' && p === '/api/strength') {
    let strength;
    try { strength = assembleStrength(); }
    catch (err) { res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: String(err && err.message || err) })); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(strength));
  }
  if (req.method === 'GET' && (p === '/strength' || p === '/strength.html')) {
    return serveStatic(req, res, '/strength.html');
  }
  if (req.method === 'GET' && p === '/api/weights') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(readWeightsMeta()));
  }
  if (req.method === 'GET' && (p.startsWith('/v5/cardart-hd/') || p.startsWith('/v5/cardart/'))) {
    return serveCardArt(req, res, p);
  }
  if (req.method === 'GET' && (p === '/healthz' || p === '/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, port: PORT, dataDir: DATA_DIR, showcase: showcasePool.stats() }));
  }
  if (req.method === 'GET') return serveStatic(req, res, p);
  res.writeHead(405); res.end('method not allowed');
});

loadReplaysFromDisk();

function start() {
  progressTimer = setInterval(refreshProgress, 10_000);
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[monitor-server] http://127.0.0.1:${PORT}/  data=${DATA_DIR}`);
  });
  server.on('close', () => { if (progressTimer) clearInterval(progressTimer); });
}

// 直接运行时启动；被测试脚本 import 时不自动监听
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start();
}

export { server, start, PORT, DATA_DIR, REPLAY_DIR, SHOWCASE_DIR, showcasePool, SHOWCASE_MAX, collectStatus, replayMetaList, readReplay, flushReplay, buildLivePolicy, LIVE_POLICY_DIR };
