// KAMIDAI v7.3 · SoloStone 隐藏信息训练常驻管线（v73-3 课程配比，100M 局目标）
//
// 100M 阶段课程（PHASES，配比/切换点均为数据结构，账本与 mix-design.json 可复核）：
//   · phase 0 warmup（0–1M）：极早期热身，random ≤10%，其余 score/mcts/greedy；热身结束 random=0。
//   · phase 1 internal-strong-ai（1M–30M）：内部强 AI 主训，score/mcts/greedy（40/30/30），random=0；
//     自对弈/league 由 JS 侧编排对接，HsSim hidden 批次策略名不含 league。
//   · phase 2 external-ramp（30M–60M）：内部 AI 保留对照，逐步引入外部开源 AI（HP 优先，openai 备选）。
//   · phase 3 selfplay-challenge（60M–100M）：50% 自对弈（我方权重/历史最强 checkpoint 池 League，
//     隐藏信息确定化 + 自对弈样本回流训练）+ 50% 对外挑战（HearthPilot 为主，其他已适配开源 AI）。
//
// 桥接预留（hp / league / openai）：适配器未交付前显式 blocked，保留配比槽位，不派发该类对局、
// 不伪造样本；blocked 阶段无可派发对手时回退 phase 1（ledger.phase.fallbackCount 记录回退次数）。
//
// 牌组池两层：
//   · engineDecks：HsSim 快照可解析夹具（当前 24 套、8 职业），进入真实 hidden 批次；
//   · deckDbPool：DECK_DB env/pro 经典可用牌组（11 职业全量），JS 引擎侧候选；hs_ 前缀卡表
//     暂不能被 HsSim hidden 路径直接加载，待引擎牌组导入/桥接后纳入真实批次。
//
// 账本口径：state/ledger 增加 mixVersion / mix(阶段·权重·热身·牌组) / switchPoint /
// phaseGames（逐阶段局数）/ switchPoints（切换点）/ hpBlocked；历史累计与 training/v71/solo 可合并。
//
// 真实对局：SabberStoneCore 引擎隐藏信息；公开观测不含对手手牌/牌库/奥秘 cardId，truth 不进训练流。
// score/mcts 策略同样只基于公开信息 + 己方手牌决策（见 HsSim/HiddenPolicies.cs 合规说明）。
//
// 用法：
//   node scripts/v73-solo-persist.mjs --resume --processes 3 --workers 4 --batch 2000
//   node scripts/v73-solo-persist.mjs --once
// 环境变量：SS_PROCESSES / SS_WORKERS / SS_BATCH / SS_TARGET / SS_OBS_GAMES / SS_OBS_STEP /
//           SS_POLICY / SS_SOLO_DIR / SS_WARMUP_GAMES / SS_RAMP_GAMES / SS_CHALLENGE_GAMES /
//           SS_HP_BRIDGE / SS_LEAGUE_BRIDGE / SS_OPENAI_BRIDGE（blocked|ready；默认 blocked，
//           仅对应适配器就位后可置 ready）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { DECK_DB } from '../src/v5/deck-db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, '.tmp');
const SOLO_DIR = process.env.SS_SOLO_DIR || path.join(ROOT, 'training', 'v73', 'solo');
const OBS_DIR = path.join(SOLO_DIR, 'obs-stream');
const GAMES_DIR = path.join(SOLO_DIR, 'games');
const DECK_TRUTH_DIR = path.join(SOLO_DIR, 'deck-truth');
const GAMES_TRUTH_DIR = path.join(SOLO_DIR, 'games-truth');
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

const MIX_VERSION = 'v73-3';

// v73 牌组池（均在独立验收中 failures=0；职业覆盖与不可解析清单见 mix-design.json）。
// 注：core-2026 / core-reprints / standard-batch-1 为引擎自带跨职业压力夹具，
// 英雄职业为 warrior/rogue/warlock；spike1 为 druid；pool pilot 为 paladin/mage。
const DEFAULT_DECKS = [
  // v72 既有 8 套（mage / warrior / priest / paladin）
  'mage', 'warrior', 'priest', 'mage-frost', 'warrior-control',
  'priest-combo', 'paladin', 'paladin-control',
  // proof 夹具（mage / warrior）
  'proof-mage', 'proof-warrior',
  // rogue 核心/复刻夹具
  'core-2026-1', 'core-2026-2', 'core-2026-3', 'core-2026-4',
  'core-reprints-1', 'core-reprints-2',
  // druid 压力夹具；warrior/warlock 跨职业批次夹具
  'standard-spike1-druid', 'standard-batch-1-1', 'standard-batch-1-2',
  // paladin / mage pilot 夹具
  'pool-pilot-paladin-v1', 'pool-pilot-mage-v1',
  // death knight 三套符文夹具
  'death-knight-v1-rainbow', 'death-knight-v1-frost', 'death-knight-v1-unholy',
];

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}
const int = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; };

const cfg = {
  processes: int(arg('processes', process.env.SS_PROCESSES || '3'), 3),
  workers: int(arg('workers', process.env.SS_WORKERS || '4'), 4),
  batch: int(arg('batch', process.env.SS_BATCH || '2000'), 2000),
  target: int(arg('target', process.env.SS_TARGET || '100000000'), 100000000),
  obsGames: int(arg('obs-games', process.env.SS_OBS_GAMES || '0'), 0),
  obsRatio: num(process.env.SS_OBS_RATIO ?? arg('obs-ratio', '0.15'), 0.15),
  obsStep: int(arg('obs-step', process.env.SS_OBS_STEP || '20'), 20),
  deckEvery: int(arg('deck-every', process.env.SS_DECK_EVERY || '25'), 25),
  policy: arg('policy', process.env.SS_POLICY || 'mix'),
  decks: (arg('decks', DEFAULT_DECKS.join(',')) || '').split(',').filter(Boolean),
  warmupGames: int(arg('warmup-games', process.env.SS_WARMUP_GAMES || '1000000'), 1000000),
  rampStartGames: int(arg('ramp-games', process.env.SS_RAMP_GAMES || '30000000'), 30000000),
  challengeStartGames: int(arg('challenge-games', process.env.SS_CHALLENGE_GAMES || '60000000'), 60000000),
  once: process.argv.includes('--once'),
  resume: !process.argv.includes('--no-resume'),
};

// 桥接状态：hp=HearthPilot（A3）；league=我方权重/历史最强 checkpoint 池自对弈；openai=其他已适配开源 AI。
// 适配器未交付前一律 blocked：保留配比槽位，不派发、不伪造；ready 后由编排器对应桥接下发对局。
function buildBridges() {
  const defs = {
    hp: { env: 'SS_HP_BRIDGE', interface: 'JSONL / 子进程策略（A3 待交付）' },
    league: { env: 'SS_LEAGUE_BRIDGE', interface: 'JS 侧 checkpoint 池自对弈（B1 训练侧对接，待交付）' },
    openai: { env: 'SS_OPENAI_BRIDGE', interface: '其他已适配开源 AI 策略适配器（待交付）' },
  };
  const bridges = {};
  for (const [key, def] of Object.entries(defs)) {
    const ready = (process.env[def.env] || 'blocked').trim().toLowerCase() === 'ready';
    bridges[key] = {
      status: ready ? 'ready' : 'blocked',
      ready,
      adapter: null,
      interface: def.interface,
      note: ready ? '适配器已挂载。' : '适配器未交付：保留配比槽位，不派发该类对局、不伪造样本。',
    };
  }
  return bridges;
}
cfg.bridges = buildBridges();

// 阶段配比：键为 HsSim hidden 批次可派发策略；hp/league/openai 为桥接占位（blocked 时权重被剔除）。
// 各阶段对手配比与切换点集中在此，便于账本/验收脚本复核。
// 对手类别：random/score/mcts/greedy=内部可直接派发；hp=HearthPilot；openai=其他开源 AI；league=自对弈 checkpoint 池。
const PHASES = [
  {
    id: 0,
    name: 'warmup',
    kind: 'warmup',
    untilGames: cfg.warmupGames,
    description: '0–1M 热身：random ≤10%，其余内部强 AI；热身结束 random=0。',
    opponents: { random: 0.10, score: 0.36, mcts: 0.27, greedy: 0.27, hp: 0, openai: 0, league: 0 },
    bridges: [],
  },
  {
    id: 1,
    name: 'internal-strong-ai',
    kind: 'internal',
    untilGames: cfg.rampStartGames,
    description: '1M–30M 内部强 AI 主训：score/mcts/greedy 40/30/30，random=0；自对弈/league 由 JS 侧对接。',
    opponents: { random: 0, score: 0.40, mcts: 0.30, greedy: 0.30, hp: 0, openai: 0, league: 0 },
    bridges: [],
  },
  {
    id: 2,
    name: 'external-ramp',
    kind: 'external',
    untilGames: cfg.challengeStartGames,
    description: '30M–60M：内部 AI 保留对照，逐步引入外部开源 AI（HP 优先，openai 备选）；random=0。',
    opponents: { random: 0, score: 0.18, mcts: 0.16, greedy: 0.16, hp: 0.35, openai: 0.15, league: 0 },
    bridges: ['hp', 'openai'],
  },
  {
    id: 3,
    name: 'selfplay-challenge',
    kind: 'selfplay+external',
    untilGames: cfg.target,
    description: '60M–100M：50% 自对弈（league 确定化 + 样本回流）+ 50% 对外挑战（hp 0.35，openai 0.15）。',
    opponents: { random: 0, score: 0, mcts: 0, greedy: 0, hp: 0.35, openai: 0.15, league: 0.50 },
    bridges: ['hp', 'openai', 'league'],
  },
];

// DECK_DB env/pro 经典可用牌组（11 职业）；hs_ 卡表当前不进入 HsSim hidden 批次，仅作 JS 侧候选池。
function buildDeckDbPool() {
  const byClass = {};
  let env = 0;
  let pro = 0;
  for (const d of DECK_DB) {
    if (d.source !== 'env' && d.source !== 'pro') continue;
    (byClass[d.heroId] ||= []).push({
      id: d.id, name: d.name, archetype: d.archetype, source: d.source,
    });
    if (d.source === 'env') env += 1; else pro += 1;
  }
  return {
    engineReady: false,
    reason: 'DECK_DB 为 JS 引擎牌组（hs_ 前缀卡表）；HsSim hidden 路径按 LocalDeck/引擎夹具解析，' +
      '当前不可直接加载，待引擎牌组导入或桥接后纳入真实批次。',
    classes: byClass,
    counts: { env, pro, total: env + pro },
    classCount: Object.keys(byClass).length,
  };
}
const DECK_DB_POOL = buildDeckDbPool();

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
    // 动态 PGO：持久进程内第二层编译优化；Server/Concurrent GC 写在 runtimeconfig。
    DOTNET_TieredPGO: '1',
  };
}

function resolveHsSim() {
  const v73 = path.join(TMP, 'hssim-v73', 'bin', 'Release', 'net10.0', 'HsSim.exe');
  if (fs.existsSync(v73)) return { exe: v73, mode: 'exe', tag: 'v73-persist' };
  const optExe = path.join(TMP, 'hssim-opt', 'bin', 'Release', 'net10.0', 'HsSim.exe');
  if (fs.existsSync(optExe)) return { exe: optExe, mode: 'exe', tag: 'v72-persist' };
  const exe = path.join(TMP, 'hssim', 'bin', 'Release', 'net10.0', 'HsSim.exe');
  if (fs.existsSync(exe)) return { exe, mode: 'exe', tag: 'v71-hidden' };
  const dll = path.join(TMP, 'hssim', 'bin', 'HsSim', 'release', 'HsSim.dll');
  if (fs.existsSync(dll)) return { exe: path.join(TMP, 'dotnet-sdk', 'dotnet.exe'), mode: 'dll', dll, tag: 'v71-hidden' };
  throw new Error('HsSim 未构建：请先 dotnet build third_party/SoloStone/sim/HsSim');
}

function emptyBreakdown() {
  return {
    greedy: { games: 0, decisions: 0, positions: 0 },
    random: { games: 0, decisions: 0, positions: 0 },
    score: { games: 0, decisions: 0, positions: 0 },
    mcts: { games: 0, decisions: 0, positions: 0 },
    hp: { games: 0, decisions: 0, positions: 0 },
    openai: { games: 0, decisions: 0, positions: 0 },
    league: { games: 0, decisions: 0, positions: 0 },
  };
}

function freshSwitchPoints() {
  return PHASES.slice(1).map((p) => ({
    id: p.id,
    name: p.name,
    atGames: p.untilGames,
    switchedAt: null,
    reason: '',
  }));
}

function freshState() {
  return {
    schema: 3,
    mixVersion: MIX_VERSION,
    source: 'solostone-hidden-train',
    targetGames: cfg.target,
    startedAt: new Date().toISOString(),
    cumGames: 0,
    decisions: 0,
    positionSamples: 0,
    deckSamples: 0,
    gameSamples: 0,
    failures: 0,
    nextSeed: 1,
    policyBreakdown: emptyBreakdown(),
    phase: {
      current: 0,
      fallbackCount: 0,
      hpFellBackTo: null,
      // 逐阶段累计局数（记账字段 phaseGames）
      phaseGames: Object.fromEntries(PHASES.map((p) => [String(p.id), 0])),
      // 切换点（记账字段 switchPoints）
      switchPoints: freshSwitchPoints(),
    },
    mix: {
      warmupGames: cfg.warmupGames,
      rampStartGames: cfg.rampStartGames,
      challengeStartGames: cfg.challengeStartGames,
      randomShareDuringWarmup: 0.10,
      randomAfterWarmup: 0,
      phases: PHASES.map((p) => ({
        id: p.id, name: p.name, kind: p.kind, untilGames: p.untilGames,
        description: p.description, opponents: p.opponents, bridges: p.bridges,
      })),
      bridges: { ...cfg.bridges },
      // 观测抽样：obsRatio 局抽样比例，obsStep 决策步长；逐局结果行全量落 games/。
      obsRatio: cfg.obsRatio,
      obsStep: cfg.obsStep,
      obsGamesCap: cfg.obsGames,
      // phase 1 主力权重（兼容旧读取路径；其余阶段以 phases[*].opponents 为准）
      weights: { score: 0.40, mcts: 0.30, greedy: 0.30 },
      decks: cfg.decks,
      deckDbPool: {
        classCount: DECK_DB_POOL.classCount,
        counts: DECK_DB_POOL.counts,
        engineReady: DECK_DB_POOL.engineReady,
      },
    },
    switchPoint: {
      from: 'v72-solo-persist',
      legacyDir: 'training/v71/solo',
      switchedAt: null,
      note: 'v73 未执行切换；切流时把当前 checkpoint 写入 ledger.switchPoint，新编排器 --resume 读取同一 state 继续。',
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
    s.policyBreakdown = { ...emptyBreakdown(), ...(s.policyBreakdown || {}) };
    s.batches = Array.isArray(s.batches) ? s.batches : [];
    s.waves = Array.isArray(s.waves) ? s.waves : [];
    s.deckSamples = Number(s.deckSamples) || 0;
    s.gameSamples = Number(s.gameSamples) || 0;
    s.mixVersion = MIX_VERSION;
    s.mix = s.mix || freshState().mix;
    s.phase = { current: 0, fallbackCount: 0, hpFellBackTo: null, ...(s.phase || {}) };
    s.phase.phaseGames = { ...Object.fromEntries(PHASES.map((p) => [String(p.id), 0])), ...(s.phase.phaseGames || {}) };
    s.phase.switchPoints = Array.isArray(s.phase.switchPoints) && s.phase.switchPoints.length
      ? s.phase.switchPoints : freshSwitchPoints();
    s.mix.bridges = { ...cfg.bridges, ...(s.mix.bridges || {}) };
    s.switchPoint = s.switchPoint || freshState().switchPoint;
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

// 按权重确定性选策略（同 batchIndex 多次调用结果一致，不依赖运行时随机）。
// 桶位用整数乘除哈希打散，避免连续批次落在同一权重档。
function weightedPick(batchIndex, names, weights) {
  const total = weights.reduce((a, w) => a + w, 0) || 1;
  const scaled = weights.map((w) => w / total);
  const bucket = (((batchIndex * 2654435761) >>> 0) % 1000) / 1000;
  let acc = 0;
  for (let i = 0; i < names.length; i++) {
    acc += scaled[i];
    if (bucket < acc) return names[i];
  }
  return names[names.length - 1];
}

// 阶段判定：按累计局数落窗：warmup → internal → external-ramp → selfplay-challenge。
function resolvePhase(cumGames) {
  if (cumGames < cfg.warmupGames) return PHASES[0];
  if (cumGames < cfg.rampStartGames) return PHASES[1];
  if (cumGames < cfg.challengeStartGames) return PHASES[2];
  return PHASES[3];
}

// 从阶段配比选策略；blocked 桥接（hp/league/openai）剔除；random 仅 phase 0 保留。
// 返回 null 表示该阶段当前无可派发对手（全部桥接 blocked），由主循环回退 phase 1。
function pickFromPhase(batchIndex, phase) {
  const names = [];
  const weights = [];
  for (const k of Object.keys(phase.opponents)) {
    const w = phase.opponents[k];
    if (!(w > 0)) continue;
    if (k === 'random' && phase.id !== 0) continue;
    if ((k === 'hp' || k === 'league' || k === 'openai') && !cfg.bridges[k].ready) continue;
    names.push(k);
    weights.push(w);
  }
  if (!names.length) return null;
  return weightedPick(batchIndex, names, weights);
}

// cfg.policy 固定为单策略时直接返回该策略（验收/探针用）；mix 按当前阶段配比派发。
function policyForBatch(batchIndex, phase) {
  if (cfg.policy !== 'mix') return cfg.policy;
  return pickFromPhase(batchIndex, phase);
}

// ---- 持久 worker 槽位 ----
const resolved = resolveHsSim();
const slots = [];

function spawnSlot(idx) {
  const child = spawn(resolved.exe, resolved.mode === 'dll' ? [resolved.dll, 'serve'] : ['serve'],
    { cwd: ROOT, env: dotnetEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  const slot = { idx, child, busy: false, pending: null, stderr: '', exitCode: null };
  let buf = '';
  child.stderr.on('data', (d) => { slot.stderr += d; });
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let resp;
      try { resp = JSON.parse(line); } catch { continue; }
      if (slot.pending) { const r = slot.pending; slot.pending = null; slot.busy = false; r(resp); }
    }
  });
  child.on('close', (code) => {
    slot.exitCode = code;
    if (slot.pending) { const r = slot.pending; slot.pending = null; r({ ok: false, error: `child closed ${code}` }); }
  });
  slots.push(slot);
  return slot;
}

function dispatch(slot, batchIndex, startSeed, policy) {
  const batchId = `b${String(batchIndex).padStart(7, '0')}`;
  const statsPath = path.join(SOLO_DIR, `worker-${batchId}.json`);
  const obsTmp = path.join(TMP, `v73-solo-obs-${batchId}.jsonl`);
  const deckTmp = path.join(TMP, `v73-solo-deck-${batchId}.jsonl`);
  const gamesTmp = path.join(TMP, `v73-solo-games-${batchId}.jsonl`);
  const req = {
    cmd: 'batch', batchId, startSeed, games: cfg.batch, policy,
    decks: cfg.decks, workers: cfg.workers,
    obsGames: cfg.obsGames, obsRatio: cfg.obsRatio, obsStep: cfg.obsStep,
    deckEvery: cfg.deckEvery,
    obsOut: obsTmp, deckOut: deckTmp, gamesOut: gamesTmp, statsOut: statsPath,
  };
  slot.busy = true;
  return new Promise((resolve) => {
    slot.pending = resolve;
    slot.child.stdin.write(JSON.stringify(req) + '\n');
  }).then((resp) => {
    const games = resp?.games ?? 0;
    const decisions = resp?.decisions ?? 0;
    const positions = resp?.positions ?? 0;
    const failures = resp?.failures ?? 0;
    const wallSeconds = resp?.wallSeconds ?? 0;
    const gameLines = resp?.gameLines ?? 0;
    return {
      batchId, policy, startSeed, exitCode: resp?.ok ? 0 : 1, stderr: slot.stderr,
      obsTmp, deckTmp, gamesTmp, statsPath, games, decisions, positions, failures, wallSeconds, gameLines,
      pid: slot.child.pid, error: resp?.error || null,
    };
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

// 逐局轻量结果行：公开流剥离 oppDeckId；对手牌组 id 真值单列 games-truth/。
function sanitizeGames(result) {
  if (!result.gamesTmp || !fs.existsSync(result.gamesTmp)) return 0;
  const lines = fs.readFileSync(result.gamesTmp, 'utf8').trim().split('\n').filter(Boolean);
  const publicLines = [];
  const truthLines = [];
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const { oppDeckId, ...publicRec } = rec;
    publicLines.push(JSON.stringify(publicRec));
    truthLines.push(JSON.stringify({ gameId: rec.gameId, oppDeckId: oppDeckId || null }));
  }
  if (publicLines.length) {
    const shard = path.join(GAMES_DIR, `games-${result.batchId}.jsonl`);
    atomicWrite(shard, publicLines.join('\n') + '\n');
  }
  if (truthLines.length) {
    const truthShard = path.join(GAMES_TRUTH_DIR, `games-truth-${result.batchId}.jsonl`);
    atomicWrite(truthShard, truthLines.join('\n') + '\n');
  }
  try { fs.unlinkSync(result.gamesTmp); } catch { /* 忽略 */ }
  return publicLines.length;
}

function writeStatus(state, extra = {}) {
  const now = Date.now();
  const startedMs = Number.isFinite(new Date(state.startedAt).getTime()) ? new Date(state.startedAt).getTime() : now;
  const elapsedSec = Math.max(1, Math.round((now - startedMs) / 1000));
  const sessionGps = state.cumGames > 0 ? state.cumGames / elapsedSec : 0;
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
    mixVersion: state.mixVersion,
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
    gameSamples: state.gameSamples,
    obs: { ratio: cfg.obsRatio, step: cfg.obsStep, gamesCap: cfg.obsGames },
    gamesPath: path.relative(ROOT, GAMES_DIR).split(path.sep).join('/'),
    gamesTruthPath: path.relative(ROOT, GAMES_TRUTH_DIR).split(path.sep).join('/'),
    deckObsPath: path.relative(ROOT, DECK_OBS_PATH).split(path.sep).join('/'),
    deckTruthPath: path.relative(ROOT, DECK_TRUTH_DIR).split(path.sep).join('/'),
    daily: { [today]: daily[today] || { games: 0, decisions: 0, positions: 0 } },
    failures: state.failures,
    policyBreakdown: state.policyBreakdown,
    note: 'SoloStone/HsSim/SabberStoneCore 隐藏信息对局；policy 为驱动策略，不是最终模型；样本口径：决策=actions 之和，局面=turns 之和。',
  };
  atomicWrite(STATUS_PATH, JSON.stringify(status, null, 2));
  return status;
}

function writeLedger(state) {
  const today = todayKey();
  const ledger = {
    schema: 2,
    mixVersion: state.mixVersion,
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
    gameSamples: state.gameSamples,
    obs: { ratio: cfg.obsRatio, step: cfg.obsStep, gamesCap: cfg.obsGames },
    policyBreakdown: state.policyBreakdown,
    mix: state.mix,
    switchPoint: state.switchPoint,
    checkpoint: {
      nextSeed: state.nextSeed,
      lastBatchId: state.batches.length ? state.batches[state.batches.length - 1].batchId : null,
      completedBatches: state.batches.length,
    },
    daily: state.daily || { [today]: { games: 0, decisions: 0, positions: 0 } },
    failures: state.failures,
    phase: state.phase,
    phaseGames: state.phase.phaseGames,
    switchPoints: state.phase.switchPoints,
    hpBlocked: cfg.bridges.hp.status === 'blocked',
    bridges: state.mix.bridges,
    hpBridge: state.mix.bridges.hp,
    pool: {
      suite: 'classic',
      engineDecks: cfg.decks,
      engineDeckCount: cfg.decks.length,
      deckDbPool: {
        classCount: DECK_DB_POOL.classCount,
        classes: Object.keys(DECK_DB_POOL.classes),
        counts: DECK_DB_POOL.counts,
        engineReady: DECK_DB_POOL.engineReady,
        reason: DECK_DB_POOL.reason,
      },
      restriction: '仅引擎快照可加载的原版职业；不枚举对手手牌/牌库内容，不读取对手奥秘 cardId；不传 truth。',
    },
  };
  atomicWrite(LEDGER_PATH, JSON.stringify(ledger, null, 2));
}

function mergeBatch(state, r, obsKept, phaseId) {
  state.cumGames += r.games;
  state.decisions += r.decisions;
  state.positionSamples += r.positions;
  state.failures += r.failures;
  const pb = state.policyBreakdown[r.policy] || (state.policyBreakdown[r.policy] = { games: 0, decisions: 0, positions: 0 });
  pb.games += r.games;
  pb.decisions += r.decisions;
  pb.positions += r.positions;
  // 逐阶段局数记账（phaseGames）
  const phaseKey = String(phaseId ?? state.phase.current);
  state.phase.phaseGames[phaseKey] = (Number(state.phase.phaseGames[phaseKey]) || 0) + r.games;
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
    phase: phaseId ?? state.phase.current,
    games: r.games,
    decisions: r.decisions,
    positions: r.positions,
    failures: r.failures,
    wallSeconds: r.wallSeconds,
    obsKept,
    completedAt: new Date().toISOString(),
  });
  if (state.batches.length > 300) state.batches = state.batches.slice(-300);
}

// ---------------- 主循环 ----------------
fs.mkdirSync(SOLO_DIR, { recursive: true });
fs.mkdirSync(OBS_DIR, { recursive: true });
fs.mkdirSync(GAMES_DIR, { recursive: true });
fs.mkdirSync(DECK_TRUTH_DIR, { recursive: true });
fs.mkdirSync(GAMES_TRUTH_DIR, { recursive: true });
const state = loadState();
state.processes = cfg.processes;
state.workers = cfg.workers;

let stopping = false;
const stopHandlers = () => { stopping = true; };
process.on('SIGTERM', stopHandlers);
process.on('SIGINT', stopHandlers);

for (let p = 0; p < cfg.processes; p++) spawnSlot(p);

atomicWrite(PIDS_PATH, JSON.stringify({
  orchestratorPid: process.pid,
  startedAt: new Date().toISOString(),
  config: cfg,
  engine: resolved.tag,
  slots: slots.map((s) => ({ idx: s.idx, pid: s.child.pid })),
}, null, 2));

function logLine(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(LOG_PATH, line);
  console.log(msg);
}

logLine(`v73 persist start: processes=${cfg.processes} workers=${cfg.workers} batch=${cfg.batch} target=${cfg.target} policy=${cfg.policy} resume=${cfg.resume} cumGames=${state.cumGames} nextSeed=${state.nextSeed} engine=${resolved.tag} warmup=${cfg.warmupGames} ramp=${cfg.rampStartGames} challenge=${cfg.challengeStartGames} hp=${cfg.bridges.hp.status} league=${cfg.bridges.league.status} openai=${cfg.bridges.openai.status} phases=${PHASES.map((p) => `${p.id}:${p.name}`).join('|')}`);

let wave = 0;
const shutdown = async () => {
  for (const s of slots) { try { s.child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch { } }
  await new Promise((r) => setTimeout(r, 800));
  for (const s of slots) { try { s.child.kill(); } catch { } }
};

try {
  while (!stopping && state.cumGames < state.targetGames) {
    wave++;
    const waveStarted = Date.now();
    const jobs = [];
    const targetPhase = resolvePhase(state.cumGames);
    let effectivePhase = targetPhase;
    const picked = pickFromPhase(state.batches.length, targetPhase);
    if (targetPhase.id >= 2 && !picked) {
      state.phase.fallbackCount += 1;
      state.phase.hpFellBackTo = PHASES[1].name;
      effectivePhase = PHASES[1];
    }
    if (state.phase.current !== effectivePhase.id) {
      const sp = state.phase.switchPoints.find((x) => x.id === effectivePhase.id);
      if (sp) { sp.switchedAt = new Date().toISOString(); sp.reason = 'phase-transition'; }
      state.phase.current = effectivePhase.id;
    }
    for (let p = 0; p < cfg.processes; p++) {
      const batchIndex = state.batches.length + p;
      const startSeed = state.nextSeed + p * cfg.batch;
      const policy = policyForBatch(batchIndex, effectivePhase);
      jobs.push(dispatch(slots[p], batchIndex, startSeed, policy));
    }
    const results = await Promise.all(jobs);
    let waveGames = 0, waveDecisions = 0, wavePositions = 0, waveObs = 0, waveDeck = 0, waveGameLines = 0;
    for (const r of results) {
      const kept = sanitizeObs(r);
      const deckKept = sanitizeDeck(r);
      const gameKept = sanitizeGames(r);
      waveObs += kept;
      waveDeck += deckKept;
      waveGameLines += gameKept;
      state.deckSamples += deckKept;
      state.gameSamples += gameKept;
      mergeBatch(state, r, kept, effectivePhase.id);
      waveGames += r.games;
      waveDecisions += r.decisions;
      wavePositions += r.positions;
      if (r.exitCode !== 0) logLine(`batch ${r.batchId} exit=${r.exitCode} policy=${r.policy} games=${r.games} failures=${r.failures} gameLines=${r.gameLines} stderr=${(r.stderr || '').slice(-300)}`);
    }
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
} finally {
  atomicWrite(STATE_PATH, JSON.stringify(state, null, 2));
  writeStatus(state, { running: false });
  writeLedger(state);
  logLine(`v73 persist stop: cumGames=${state.cumGames} failures=${state.failures} waves=${state.waves.length}`);
  await shutdown();
}
