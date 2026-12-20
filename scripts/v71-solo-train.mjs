// KAMIDAI v7.1 · SoloStone 隐藏信息训练常驻管线（100M 局目标）
//
// 真实对局：调用已构建的 HsSim.exe `hidden` 子命令（SabberStoneCore 引擎），严格隐藏信息：
//   · 观测只含行动方己方手牌 + 双方公开场面；对手手牌/牌库仅张数，奥秘仅数量，不导出 cardId/truth；
//   · 牌池仅原版 11 职业（显式 decks 清单，过滤 test-/proof-/pool-/standard-/core-/death-knight- 前缀）；
//   · 确定性 seed 区间分配；策略分项统计（greedy/random；可扩展 score/mcts）。
//
// 持久化与续跑：
//   · 每批一个 worker 进程；批完成后原子写 state.json（累计局数/决策/局面/nextSeed/分项）；
//   · 进程被杀/重启后 --resume（默认）从 nextSeed 继续，不重复计数；
//   · state/status/ledger/daily 四类产物落 training/v71/solo/。
//
// 观测样本流：每批抽样 obs-games 局，按 obs-step 间隔保留决策；truth 不进流；
// 泄漏检查见 scripts/v71-solo-observe-check.mjs。
//
// 用法：
//   node scripts/v71-solo-train.mjs                       # 常驻跑到 target
//   node scripts/v71-solo-train.mjs --once               # 只跑一个 wave 后退出（验证用）
//   node scripts/v71-solo-train.mjs --processes 3 --workers 4 --batch 2000
//   node scripts/v71-solo-train.mjs --no-resume          # 忽略既有 state 重开计数器
//
// 环境变量（均有默认值）：
//   SS_PROCESSES / SS_WORKERS / SS_BATCH / SS_TARGET / SS_OBS_GAMES / SS_OBS_STEP / SS_POLICY

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, '.tmp');
const SOLO_DIR = path.join(ROOT, 'training', 'v71', 'solo');
const OBS_DIR = path.join(SOLO_DIR, 'obs-stream');
const DECK_TRUTH_DIR = path.join(SOLO_DIR, 'deck-truth');
const DECK_OBS_PATH = path.join(SOLO_DIR, 'deck-obs.jsonl');
const STATE_PATH = path.join(SOLO_DIR, 'state.json');
const STATUS_PATH = path.join(SOLO_DIR, 'status.json');
const LEDGER_PATH = path.join(SOLO_DIR, 'ledger.json');
const PIDS_PATH = path.join(SOLO_DIR, 'pids.json');
const LOG_PATH = path.join(SOLO_DIR, 'train.log');

// ---- 历史 SoloStone 隐藏局基线（v6.7，单列区分，不计入本轮新增） ----
const HISTORICAL = {
  games: 32000,
  decisions: 115764 + 1748047,
  positions: 33353 + 503708,
  sources: [
    'training/v67/ss-hidden-stats.json',
    'training/v67/ss-hidden-expanded-stats.json',
  ],
};

const DEFAULT_DECKS = [
  'mage', 'warrior', 'priest', 'mage-frost', 'warrior-control',
  'priest-combo', 'paladin', 'paladin-control',
];

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}
const int = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };

const cfg = {
  processes: int(arg('processes', process.env.SS_PROCESSES || '2'), 2),
  workers: int(arg('workers', process.env.SS_WORKERS || '4'), 4),
  batch: int(arg('batch', process.env.SS_BATCH || '2000'), 2000),
  target: int(arg('target', process.env.SS_TARGET || '100000000'), 100000000),
  obsGames: int(arg('obs-games', process.env.SS_OBS_GAMES || '10'), 10),
  obsStep: int(arg('obs-step', process.env.SS_OBS_STEP || '20'), 20),
  deckEvery: int(arg('deck-every', process.env.SS_DECK_EVERY || '25'), 25),
  policy: arg('policy', process.env.SS_POLICY || 'mix'),
  decks: (arg('decks', DEFAULT_DECKS.join(',')) || '').split(',').filter(Boolean),
  once: process.argv.includes('--once'),
  resume: !process.argv.includes('--no-resume'),
};

function dotnetEnv() {
  return {
    ...process.env,
    DOTNET_ROOT: path.join(TMP, 'dotnet-sdk'),
    PATH: path.join(TMP, 'dotnet-sdk') + ';' + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(TMP, 'dotnet-home'),
    NUGET_PACKAGES: path.join(TMP, 'nuget-packages'),
    TEMP: path.join(TMP, 't'), TMP: path.join(TMP, 't'),
    APPDATA: path.join(TMP, 'appdata'),
    LOCALAPPDATA: path.join(TMP, 'appdata/Local'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
  };
}

function resolveHsSim() {
  const exe = path.join(TMP, 'hssim', 'bin', 'Release', 'net10.0', 'HsSim.exe');
  if (fs.existsSync(exe)) return { exe, mode: 'exe' };
  const dll = path.join(TMP, 'hssim', 'bin', 'HsSim', 'release', 'HsSim.dll');
  if (fs.existsSync(dll)) return { exe: path.join(TMP, 'dotnet-sdk', 'dotnet.exe'), mode: 'dll', dll };
  throw new Error('HsSim 未构建：请先 dotnet build third_party/SoloStone/sim/HsSim');
}

function freshState() {
  return {
    schema: 1,
    source: 'solostone-hidden-train',
    targetGames: cfg.target,
    startedAt: new Date().toISOString(),
    cumGames: 0,
    decisions: 0,
    positionSamples: 0,
    deckSamples: 0,
    failures: 0,
    nextSeed: 1,
    policyBreakdown: {
      greedy: { games: 0, decisions: 0, positions: 0 },
      random: { games: 0, decisions: 0, positions: 0 },
    },
    batches: [],
    workers: cfg.workers,
    processes: cfg.processes,
    waves: [],
  };
}

function loadState() {
  if (!cfg.resume || !fs.existsSync(STATE_PATH)) return freshState();
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (typeof s.cumGames !== 'number') return freshState();
    // 兼容旧字段：补齐分项容器。
    s.policyBreakdown = s.policyBreakdown || freshState().policyBreakdown;
    s.batches = Array.isArray(s.batches) ? s.batches : [];
    s.waves = Array.isArray(s.waves) ? s.waves : [];
    s.deckSamples = Number(s.deckSamples) || 0;
    return s;
  } catch {
    return freshState();
  }
}

function atomicWrite(pathTarget, text) {
  const tmp = pathTarget + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, pathTarget);
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 策略选择：mix 下 3:1 greedy/random（批次序号 mod 4：0/1/2 greedy，3 random）。
function policyForBatch(batchIndex) {
  if (cfg.policy === 'greedy') return 'greedy';
  if (cfg.policy === 'random') return 'random';
  return batchIndex % 4 === 3 ? 'random' : 'greedy';
}

function runWorker(workerIdx, batchIndex, startSeed, policy) {
  const batchId = `b${String(batchIndex).padStart(7, '0')}`;
  const statsPath = path.join(SOLO_DIR, `worker-${batchId}.json`);
  const obsTmp = path.join(TMP, `solo-obs-${batchId}.jsonl`);
  const deckTmp = path.join(TMP, `solo-deck-${batchId}.jsonl`);
  const { exe, mode, dll } = resolveHsSim();

  const hiddenArgs = ['hidden', '--suite', 'classic', '--decks', cfg.decks.join(','), '--games', String(cfg.batch),
    '--seeds', `${startSeed}..${startSeed + cfg.batch - 1}`, '--policy', policy, '--workers', String(cfg.workers),
    '--obs-out', obsTmp, '--obs-games', String(cfg.obsGames),
    '--deck-out', deckTmp, '--deck-every', String(cfg.deckEvery),
    '--light', '--out', statsPath];
  const args = mode === 'dll' ? [dll, ...hiddenArgs] : hiddenArgs;

  return new Promise((resolve) => {
    const child = spawn(exe, args, { cwd: ROOT, env: dotnetEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => resolve({ batchId, policy, startSeed, exitCode: -1, error: String(err), stderr, obsTmp, statsPath, games: 0, decisions: 0, positions: 0, failures: cfg.batch }));
    child.on('close', (code) => {
      let stats = null;
      try { if (fs.existsSync(statsPath)) stats = JSON.parse(fs.readFileSync(statsPath, 'utf8')); } catch { stats = null; }
      const summaryLine = stderr.split('\n').find((l) => l.startsWith('hidden:'));
      let summary = null;
      try { summary = summaryLine ? JSON.parse(summaryLine.slice(7)) : null; } catch { summary = null; }
      const games = stats?.games ?? summary?.games ?? 0;
      const decisions = stats?.decisions ?? summary?.decisions ?? 0;
      const positions = stats?.positionSamples ?? summary?.positionSamples ?? 0;
      const failures = stats?.failures ?? summary?.failures ?? 0;
      const wallSeconds = stats?.wallSeconds ?? summary?.wallSeconds ?? 0;
      resolve({
        batchId, policy, startSeed, exitCode: code, stderr, obsTmp, deckTmp, statsPath,
        games, decisions, positions, failures, wallSeconds,
        pid: child.pid,
      });
    });
  });
}

// 观测样本流：剥离 truth，按步抽样，写分片；返回写出条数。
function sanitizeObs(result) {
  let kept = 0;
  if (fs.existsSync(result.obsTmp)) {
    const lines = fs.readFileSync(result.obsTmp, 'utf8').trim().split('\n').filter(Boolean);
    const shard = path.join(OBS_DIR, `obs-${result.batchId}.jsonl`);
    const out = [];
    for (const line of lines) {
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      delete rec.truth; // truth 仅评测用，绝不进训练流
      const idx = Number(rec.decisionIndex ?? 0);
      if (idx % cfg.obsStep !== 0) continue;
      out.push(JSON.stringify(rec));
      kept++;
    }
    if (out.length) atomicWrite(shard, out.join('\n') + '\n');
    try { fs.unlinkSync(result.obsTmp); } catch { /* 忽略 */ }
  }
  return kept;
}

// 牌组理解摘要：公开观测（deck-obs.jsonl）剥离 truthOppDeck；真值单列到 deck-truth/。
function sanitizeDeck(result) {
  if (!result.deckTmp || !fs.existsSync(result.deckTmp)) return 0;
  const lines = fs.readFileSync(result.deckTmp, 'utf8').trim().split('\n').filter(Boolean);
  const publicLines = [];
  const truthLines = [];
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const { truthOppDeck, ...publicRec } = rec;
    publicLines.push(JSON.stringify(publicRec));
    truthLines.push(JSON.stringify({ gameId: rec.gameId, truthOppDeck: truthOppDeck || [] }));
  }
  if (publicLines.length) fs.appendFileSync(DECK_OBS_PATH, publicLines.join('\n') + '\n');
  if (truthLines.length) {
    const truthShard = path.join(DECK_TRUTH_DIR, `deck-truth-${result.batchId}.jsonl`);
    atomicWrite(truthShard, truthLines.join('\n') + '\n');
  }
  try { fs.unlinkSync(result.deckTmp); } catch { /* 忽略 */ }
  return publicLines.length;
}

function writeStatus(state, extra = {}) {
  const now = Date.now();
  const startedMs = Number.isFinite(new Date(state.startedAt).getTime()) ? new Date(state.startedAt).getTime() : now;
  const elapsedSec = Math.max(1, Math.round((now - startedMs) / 1000));
  const sessionGps = state.cumGames > 0 ? state.cumGames / elapsedSec : 0;
  // 近 10 波滚动速率：规避开局启动稀释，以及 resume 后 startedAt 失真。
  const recent = state.waves.slice(-10);
  const rGames = recent.reduce((a, w) => a + w.games, 0);
  const rWall = recent.reduce((a, w) => a + w.wallSeconds, 0);
  const rollingGps = rWall > 0 ? rGames / rWall : sessionGps;
  const gps = rollingGps > 0 ? rollingGps : sessionGps;
  const remaining = Math.max(0, state.targetGames - state.cumGames);
  const etaSec = gps > 0 ? Math.round(remaining / gps) : null;
  const today = todayKey();
  const daily = state.daily || {};

  const status = {
    running: extra.running !== false,
    updatedAt: new Date().toISOString(),
    source: state.source,
    targetGames: state.targetGames,
    historicalGames: HISTORICAL.games,
    sessionGames: state.cumGames,
    cumGames: state.cumGames,
    totalGames: HISTORICAL.games + state.cumGames,
    gamesPerSec: Number(gps.toFixed(3)),
    rollingGamesPerSec: Number(rollingGps.toFixed(3)),
    sessionGamesPerSec: Number(sessionGps.toFixed(3)),
    workers: state.workers,
    processes: state.processes,
    elapsedSec,
    etaSec,
    checkpoint: {
      nextSeed: state.nextSeed,
      lastBatchId: state.batches.length ? state.batches[state.batches.length - 1].batchId : null,
      completedBatches: state.batches.length,
    },
    decisionSamples: state.decisions,
    positionSamples: state.positionSamples,
    deckSamples: state.deckSamples,
    deckObsPath: path.relative(ROOT, DECK_OBS_PATH).split(path.sep).join('/'),
    deckTruthPath: path.relative(ROOT, DECK_TRUTH_DIR).split(path.sep).join('/'),
    daily: { [today]: daily[today] || { games: 0, decisions: 0, positions: 0 } },
    failures: state.failures,
    note: 'SoloStone/HsSim/SabberStoneCore 隐藏信息对局；policy 为驱动策略，不是最终模型；样本口径：决策=actions 之和，局面=turns 之和。',
  };
  atomicWrite(STATUS_PATH, JSON.stringify(status, null, 2));
  return status;
}

function writeLedger(state) {
  const today = todayKey();
  const ledger = {
    schema: 1,
    source: 'solostone-hidden-train',
    realEngine: 'SoloStone/HsSim/SabberStoneCore hidden-info',
    updatedAt: new Date().toISOString(),
    completedAt: state.cumGames >= state.targetGames ? new Date().toISOString() : null,
    historicalGames: HISTORICAL.games,
    historical: {
      decisions: HISTORICAL.decisions,
      positions: HISTORICAL.positions,
      sources: HISTORICAL.sources,
    },
    newGames: state.cumGames,
    totalGames: HISTORICAL.games + state.cumGames,
    targetGames: state.targetGames,
    decisionSamples: HISTORICAL.decisions + state.decisions,
    positionSamples: HISTORICAL.positions + state.positionSamples,
    deckSamples: state.deckSamples,
    policyBreakdown: state.policyBreakdown,
    checkpoint: {
      nextSeed: state.nextSeed,
      lastBatchId: state.batches.length ? state.batches[state.batches.length - 1].batchId : null,
      completedBatches: state.batches.length,
    },
    daily: state.daily || { [today]: { games: 0, decisions: 0, positions: 0 } },
    failures: state.failures,
    pool: {
      suite: 'classic',
      decks: cfg.decks,
      restriction: '仅原版 11 职业；不枚举对手手牌/牌库内容，不读取对手奥秘 cardId；不传 truth。',
    },
  };
  atomicWrite(LEDGER_PATH, JSON.stringify(ledger, null, 2));
}

function mergeBatch(state, r, obsKept) {
  state.cumGames += r.games;
  state.decisions += r.decisions;
  state.positionSamples += r.positions;
  state.failures += r.failures;
  const pb = state.policyBreakdown[r.policy] || (state.policyBreakdown[r.policy] = { games: 0, decisions: 0, positions: 0 });
  pb.games += r.games;
  pb.decisions += r.decisions;
  pb.positions += r.positions;
  const today = todayKey();
  state.daily = state.daily || {};
  state.daily[today] = state.daily[today] || { games: 0, decisions: 0, positions: 0 };
  state.daily[today].games += r.games;
  state.daily[today].decisions += r.decisions;
  state.daily[today].positions += r.positions;
  state.batches.push({
    batchId: r.batchId,
    seeds: [r.startSeed, r.startSeed + cfg.batch - 1],
    policy: r.policy,
    games: r.games,
    decisions: r.decisions,
    positions: r.positions,
    failures: r.failures,
    wallSeconds: r.wallSeconds,
    obsKept,
    completedAt: new Date().toISOString(),
  });
  // 有界化：只保留最近 300 批明细，累计值在 state 顶层。
  if (state.batches.length > 300) state.batches = state.batches.slice(-300);
}

// ---------------- 主循环 ----------------
fs.mkdirSync(SOLO_DIR, { recursive: true });
fs.mkdirSync(OBS_DIR, { recursive: true });
fs.mkdirSync(DECK_TRUTH_DIR, { recursive: true });
const state = loadState();
state.processes = cfg.processes;
state.workers = cfg.workers;

let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

atomicWrite(PIDS_PATH, JSON.stringify({
  orchestratorPid: process.pid,
  startedAt: new Date().toISOString(),
  config: cfg,
}, null, 2));

function logLine(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(LOG_PATH, line);
  console.log(msg);
}

logLine(`solo train start: processes=${cfg.processes} workers=${cfg.workers} batch=${cfg.batch} target=${cfg.target} policy=${cfg.policy} resume=${cfg.resume} cumGames=${state.cumGames} nextSeed=${state.nextSeed}`);

let wave = 0;
while (!stopping && state.cumGames < state.targetGames) {
  wave++;
  const waveStarted = Date.now();
  const jobs = [];
  for (let p = 0; p < cfg.processes; p++) {
    const batchIndex = state.batches.length + p;
    const startSeed = state.nextSeed + p * cfg.batch;
    const policy = policyForBatch(batchIndex);
    jobs.push(runWorker(p, batchIndex, startSeed, policy));
  }
  const results = await Promise.all(jobs);
  let waveGames = 0, waveDecisions = 0, wavePositions = 0, waveObs = 0, waveDeck = 0;
  for (const r of results) {
    const kept = sanitizeObs(r);
    const deckKept = sanitizeDeck(r);
    waveObs += kept;
    waveDeck += deckKept;
    state.deckSamples += deckKept;
    mergeBatch(state, r, kept);
    waveGames += r.games;
    waveDecisions += r.decisions;
    wavePositions += r.positions;
    if (r.exitCode !== 0) logLine(`batch ${r.batchId} exit=${r.exitCode} policy=${r.policy} games=${r.games} failures=${r.failures} stderr=${(r.stderr || '').slice(-300)}`);
  }
  // 推进 nextSeed：本 wave 占用 processes × batch 个 seed 槽位。
  state.nextSeed += cfg.processes * cfg.batch;
  const wallSec = (Date.now() - waveStarted) / 1000;
  state.waves.push({ wave, games: waveGames, decisions: waveDecisions, positions: wavePositions, obsKept: waveObs, wallSeconds: Number(wallSec.toFixed(3)), finishedAt: new Date().toISOString() });
  if (state.waves.length > 300) state.waves = state.waves.slice(-300);

  atomicWrite(STATE_PATH, JSON.stringify(state, null, 2));
  writeStatus(state, { running: !stopping });
  writeLedger(state);
  logLine(`wave ${wave}: games=${waveGames} decisions=${waveDecisions} positions=${wavePositions} obsKept=${waveObs} wall=${wallSec.toFixed(2)}s cum=${state.cumGames}/${state.targetGames} nextSeed=${state.nextSeed}`);

  if (cfg.once) break;
}

writeStatus(state, { running: false });
writeLedger(state);
logLine(`solo train stop: cumGames=${state.cumGames} failures=${state.failures} waves=${state.waves.length}`);
