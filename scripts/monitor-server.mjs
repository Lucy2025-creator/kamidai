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
    training100m: buildTraining100M(),
    hpFidelity: buildHpFidelity(),
    hpTraining: buildHpTraining(),
    openAi: buildOpenAi(),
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

// HP 保真等级 / HP 训练 / 开源 AI 对战胜率：容错读取，文件缺失一律 not-available，不伪造
function buildHpFidelity() {
  const p = path.join(ROOT, 'training', 'v77', 'hp-fidelity', 'summary.json');
  const s = readJsonSafe(p);
  if (!s) {
    return { available: false, source: path.relative(ROOT, p), grade: null, replayConsistency: null, fixtures: null, failures: null, updatedAt: null };
  }
  const agg = (s.aggregate && typeof s.aggregate === 'object') ? s.aggregate : {};
  const fx = Array.isArray(s.fixtures) ? s.fixtures : [];
  const failSum = fx.reduce((a, f) => a + (Number.isFinite(Number(f?.failures)) ? Number(f.failures) : 0), 0);
  return {
    available: true, source: path.relative(ROOT, p),
    grade: s.fidelity_grade ?? s.grade ?? null,
    replayConsistency: numOrNull(s.replayConsistency)
      ?? numOrNull(agg.replay_top1_agreement_pct) ?? numOrNull(s.consistency) ?? null,
    fixtures: numOrNull(s.fixture_count) ?? fx.length ?? null,
    failures: numOrNull(s.failures) ?? failSum,
    steps: numOrNull(agg.steps), actions: numOrNull(agg.actions),
    scoreMAE: numOrNull(agg.score_mae), rankCorrelation: numOrNull(agg.rank_correlation_mean),
    tokenSetReconciled: typeof agg.token_set_reconciled === 'boolean' ? agg.token_set_reconciled : null,
    blockers: Array.isArray(s.blockers_to_higher) ? s.blockers_to_higher : [],
    updatedAt: s.updatedAt ?? s.generated_at ?? s.generatedAt ?? null,
  };
}

function buildHpTraining() {
  const p = path.join(ROOT, 'training', 'v77', 'hp-train', 'summary.json');
  const s = readJsonSafe(p);
  if (!s) {
    return { available: false, source: path.relative(ROOT, p), trajectories: null, weakDecks: [], latestVsHp: null };
  }
  const weakRaw = Array.isArray(s.weakDecks) ? s.weakDecks
    : (Array.isArray(s.weakDeckList) ? s.weakDeckList : (Array.isArray(s.weak) ? s.weak : []));
  return {
    available: true, source: path.relative(ROOT, p),
    trajectories: numOrNull(s.trajectories) ?? numOrNull(s.trajectoryCount),
    weakDecks: weakRaw.map((d) => ({
      id: d.id ?? d.deck ?? null, winrate: numOrNull(d.winrate),
      games: numOrNull(d.games), wins: numOrNull(d.wins),
    })),
    latestVsHp: s.latestVsHp ?? s.latest ?? null,
  };
}

function buildOpenAi() {
  const p = path.join(ROOT, 'training', 'v77', 'open-eval', 'summary.json');
  const s = readJsonSafe(p);
  if (!s) {
    return { available: false, source: path.relative(ROOT, p), opponents: [] };
  }
  const oppRaw = Array.isArray(s.opponents) ? s.opponents
    : Object.entries(s.opponents || {}).map(([k, v]) => ({ id: k, ...v }));
  // v7.7 open-eval 实际 schema 是 matchups[]（subject × opponent）；取最新受测方（14m-v3best）展示
  let rows = oppRaw;
  let subject = null;
  if (!rows.length && Array.isArray(s.matchups)) {
    const subjects = Array.isArray(s.protocol?.subjects) ? s.protocol.subjects : [];
    subject = subjects.length ? subjects[subjects.length - 1] : (s.matchups[s.matchups.length - 1]?.subject ?? null);
    rows = s.matchups.filter((m) => m.subject === subject);
    if (!rows.length) rows = s.matchups;
  }
  const eloMap = (s.elo && (s.elo.anchored || s.elo.raw)) || {};
  return {
    available: true, source: path.relative(ROOT, p), subject,
    opponents: rows.map((o) => ({
      id: o.id ?? o.opponent ?? o.name ?? null,
      subject: o.subject ?? subject ?? null,
      wins: numOrNull(o.wins), games: numOrNull(o.games),
      winrate: numOrNull(o.winrate),
      wilsonCI: o.wilsonCI ?? o.wilson95 ?? o.ci95 ?? null,
      elo: numOrNull(o.elo) ?? numOrNull(eloMap[o.id ?? o.opponent ?? o.name]),
      failures: numOrNull(o.failures),
    })),
    elo: s.elo ?? null,
    curriculum: s.curriculum ?? null,
    limitations: Array.isArray(s.limitations) ? s.limitations : [],
  };
}

function buildTraining100M() {
  const st = readJsonSafe(path.join(ROOT, 'training', 'v71', 'solo', 'status.json'));
  const TARGET = 100_000_000;
  const total = numOrNull(st?.totalGames) ?? numOrNull(st?.cumGames);
  const rolling = numOrNull(st?.rollingGamesPerSec) ?? numOrNull(st?.gamesPerSec);
  const remaining = total != null ? Math.max(0, TARGET - total) : null;
  const etaSec = remaining != null && rolling && rolling > 0 ? Number((remaining / rolling).toFixed(1)) : null;
  return {
    targetGames: TARGET, totalGames: total, remainingGames: remaining,
    rollingGamesPerSec: rolling, sessionGamesPerSec: numOrNull(st?.sessionGamesPerSec),
    etaSec, running: !!st?.running, workers: numOrNull(st?.workers), processes: numOrNull(st?.processes),
    updatedAt: st?.updatedAt ?? null, source: 'training/v71/solo/status.json（100M 常驻训练）',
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
    lastLivePolicy = buildLivePolicy(limit);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(lastLivePolicy));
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
