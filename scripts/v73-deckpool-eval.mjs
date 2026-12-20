// KAMIDAI v73 · A4 牌组外推评测 —— SoloStone/HsBench 对局驱动 + 统计聚合
//
// 协议（隐藏信息 / 双向换边，与 v72 strength 同一引擎口径）：
//   · 牌组来自 training/v73/deckpool/decks.json（分层抽样，固定 seed 可复现）；
//   · 我方策略 = model（桥接 scripts/v71-hsbench-model.mjs，默认读取 src/v5/expert-weights.js，
//     即当前部署 v6.5；本脚本不传 --weights）；
//   · 对手默认 score（强内置），另可跑 greedy/random/mcts 对照；
//   · 每个有序牌组对 (A,B) 打 --games 局，--pairs 同 seed 双向换边各一局，消除先后手偏差；
//   · 对局失败（Failure）单独记录，不计入胜率；不伪造数字。
//
// 产物：
//   training/v73/deckpool/raw/model-<opp>.json   （fork HsBench 原始输出，含 matchups）
//   training/v73/deckpool/per-deck-<opp>.jsonl   （每牌组每对手胜率 + Wilson 95%CI）
//   training/v73/deckpool/per-class-<opp>.jsonl  （每职业每对手胜率 + CI）
//   training/v73/deckpool/summary.json            （整体 / 分职业 / 分牌组 / 方差 / 局限）
//
// 用法：
//   node scripts/v73-deckpool-eval.mjs --opponents score,greedy,random --games 1 --workers 8
//   node scripts/v73-deckpool-eval.mjs --aggregate   # 仅基于 raw/*.json 重建汇总，不重复对局
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  ROOT, OUT_DIR, FORK_EXE, CLASSES, winrateStats,
} from './v73-deckpool-common.mjs';

const SANDBOX_NODE = 'C:\\Users\\Admir\\AppData\\Local\\Doubao\\User Data\\sandbox_runtime\\bases\\443d029cf52a32ab98529bf54f395ce1\\node\\node.exe';
const NODE_EXE = process.env.KAMIDAI_NODE || (fs.existsSync(SANDBOX_NODE) ? SANDBOX_NODE : 'node');

const ENV = {
  ...process.env,
  DOTNET_ROOT: path.join(ROOT, '.tmp/dotnet-sdk'),
  DOTNET_CLI_HOME: path.join(ROOT, '.tmp/dotnet-home'),
  NUGET_PACKAGES: path.join(ROOT, '.tmp/nuget-packages'),
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  DOTNET_NOLOGO: '1',
  TEMP: path.join(ROOT, '.tmp/t'),
  TMP: path.join(ROOT, '.tmp/t'),
  KAMIDAI_NODE: NODE_EXE,
  KAMIDAI_ROOT: ROOT,
};

function parseArgv() {
  const cli = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const v = argv[i + 1];
      if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
    }
  }
  return cli;
}

const cli = parseArgv();
const AGGREGATE = cli.aggregate === true || cli.aggregate === 'true';
// 候选权重可复用入口：--weights <candidate.json>（别名 --model）；缺省走部署 v6.5 默认权重。
const WEIGHTS = cli.weights || cli.model || null;
const OPPONENTS = String(cli.opponents || 'score').split(',').map((s) => s.trim()).filter(Boolean);
const GAMES = Number(cli.games || 1);
const WORKERS = Number(cli.workers || 8);
const SEED_BASE = Number(cli['seed-base'] || 0);
// 新硬门槛：对 greedy/random/mcts 每对手 ≥2000 局、胜率 ≥99% 且 CI 下界 ≥99%。
const GATE = { minGames: 2000, minWinrate: 0.99, minCiLower: 0.99, gated: ['greedy', 'random', 'mcts'] };
const LOG_DIR = path.join(OUT_DIR, 'logs');
const RAW_DIR = path.join(OUT_DIR, 'raw');

// ---------- 载入抽样牌组，生成 fork 牌组文件 ----------
const decksDoc = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'decks.json'), 'utf8'));
const decks = decksDoc.decks;
const deckById = Object.fromEntries(decks.map((d) => [d.deckId, d]));

const deckFile = {
  decks: decks.map((d) => ({
    id: d.deckId,
    hero: d.hero,
    cards: d.cards.map((c) => c.engineId),
  })),
};
fs.mkdirSync(RAW_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });
const deckFilePath = path.join(ROOT, '.tmp/v73-deckpool/deck-file.json');
if (!AGGREGATE) fs.writeFileSync(deckFilePath, JSON.stringify(deckFile, null, 2) + '\n', 'utf8');

// ---------- 调 fork HsBench ----------
function runFork(opponent, seedStart) {
  if (!fs.existsSync(FORK_EXE)) {
    throw new Error(`fork 可执行文件不存在: ${FORK_EXE}；先运行 node scripts/v73-deckpool-build.mjs`);
  }
  const outPath = path.join(RAW_DIR, `model-${opponent}.json`);
  const logPath = path.join(LOG_DIR, `model-${opponent}.log`);
  const args = [
    'bench',
    '--deck-file', deckFilePath,
    '--games', String(GAMES),
    '--pairs',
    '--our-policy', 'model',
    '--opponent', opponent,
    '--seed-start', String(seedStart),
    '--workers', String(WORKERS),
    '--node', NODE_EXE,
    '--root', ROOT,
    '--out', outPath,
  ];
  if (WEIGHTS) { args.push('--weights', WEIGHTS); }
  return new Promise((resolve, reject) => {
    const child = spawn(FORK_EXE, args, { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    const logStream = fs.createWriteStream(logPath, { flags: 'w' });
    child.stdout.on('data', (d) => logStream.write(d.toString()));
    child.stderr.on('data', (d) => { const s = d.toString(); stderr += s; logStream.write(s); });
    child.on('error', (err) => { logStream.end(); reject(err); });
    child.on('exit', (code) => {
      logStream.end();
      if (code !== 0) return reject(new Error(`HsBenchDeckPool 退出码 ${code} :: ${stderr.slice(-600)}`));
      let raw;
      try { raw = JSON.parse(fs.readFileSync(outPath, 'utf8')); }
      catch (e) { return reject(new Error(`结果解析失败: ${e.message}`)); }
      resolve(raw);
    });
  });
}

// ---------- 聚合 ----------
function recordsFromMatchups(matchups) {
  const records = [];
  const failures = [];
  for (const m of matchups || []) {
    // fork 序列化 camelCase：failure/deckA/deckB/seat/winner/turns/decisions/seed
    const failure = m.Failure ?? m.failure ?? null;
    const deckA = m.DeckA ?? m.deckA;
    const deckB = m.DeckB ?? m.deckB;
    const seat = m.Seat ?? m.seat;
    const winner = m.Winner ?? m.winner;
    if (failure != null) {
      failures.push({ deckA, deckB, seed: m.Seed ?? m.seed, seat, failure });
      continue;
    }
    // seat 1: A=我方；seat 2: B=我方。
    const ourDeckId = seat === 1 ? deckA : deckB;
    const oppDeckId = seat === 1 ? deckB : deckA;
    const won = seat === 1 ? winner === 1 : winner === 2;
    const draw = winner === 0;
    records.push({
      ourDeckId, oppDeckId,
      ourClass: deckById[ourDeckId]?.class || 'unknown',
      oppClass: deckById[oppDeckId]?.class || 'unknown',
      mirror: deckA === deckB,
      won, draw,
      turns: m.Turns ?? m.turns, decisions: m.Decisions ?? m.decisions,
      seed: m.Seed ?? m.seed, seat,
    });
  }
  return { records, failures };
}

function groupStats(records, keyFn) {
  const groups = {};
  for (const r of records) {
    const k = keyFn(r);
    (groups[k] ||= []).push(r);
  }
  return Object.fromEntries(Object.entries(groups).map(([k, rows]) => [k, winrateStats(rows)]));
}

function deckVariance(perDeck) {
  const wrs = Object.values(perDeck).map((s) => s.winrate).sort((a, b) => a - b);
  if (!wrs.length) return null;
  const mean = wrs.reduce((a, b) => a + b, 0) / wrs.length;
  const std = Math.sqrt(wrs.reduce((a, b) => a + (b - mean) ** 2, 0) / wrs.length);
  const q = (p) => wrs[Math.min(wrs.length - 1, Math.floor(p * wrs.length))];
  const above50 = Object.values(perDeck).filter((s) => s.winrate > 0.5).length;
  const ciAbove50 = Object.values(perDeck).filter((s) => s.ci95.lower > 0.5).length;
  return {
    decks: wrs.length,
    mean: +mean.toFixed(4),
    std: +std.toFixed(4),
    min: +wrs[0].toFixed(4),
    q1: +q(0.25).toFixed(4),
    median: +q(0.5).toFixed(4),
    q3: +q(0.75).toFixed(4),
    max: +wrs[wrs.length - 1].toFixed(4),
    decksWinrateAbove50: above50,
    decksCiLowerAbove50: ciAbove50,
  };
}

function analyzeRaw(raw, opp) {
  const { records, failures } = recordsFromMatchups(raw.matchups);
  const overall = winrateStats(records);
  const perClass = groupStats(records, (r) => r.ourClass);
  const perDeck = groupStats(records, (r) => r.ourDeckId);
  const mirror = winrateStats(records.filter((r) => r.mirror));

  const perDeckRows = Object.entries(perDeck).map(([deckId, stat]) => {
    const deck = deckById[deckId];
    const oppGroups = {};
    for (const r of records.filter((x) => x.ourDeckId === deckId)) {
      oppGroups[r.oppDeckId] = (oppGroups[r.oppDeckId] || 0) + 1;
    }
    return {
      deckId,
      class: deck?.class,
      name: deck?.name,
      archetype: deck?.archetype,
      ...stat,
      ci95: stat.ci95,
      matchupsAgainst: oppGroups,
    };
  });

  // 分对手写 jsonl（不覆盖）
  fs.writeFileSync(
    path.join(OUT_DIR, `per-deck-${opp}.jsonl`),
    perDeckRows.map((r) => JSON.stringify({ opponent: opp, ...r })).join('\n') + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(OUT_DIR, `per-class-${opp}.jsonl`),
    Object.entries(perClass).map(([cls, stat]) => JSON.stringify({ opponent: opp, class: cls, ...stat })).join('\n') + '\n',
    'utf8',
  );

  const gated = GATE.gated.includes(opp);
  const gate = {
    gated,
    requiredGames: GATE.minGames,
    gamesPassed: overall.games >= GATE.minGames,
    wrPassed: overall.winrate >= GATE.minWinrate,
    ciLowerPassed: overall.ci95.lower >= GATE.minCiLower,
    pass: gated && overall.games >= GATE.minGames && overall.winrate >= GATE.minWinrate && overall.ci95.lower >= GATE.minCiLower,
    note: gated ? '硬门槛：≥2000 局、胜率 ≥99%、95%CI 下界 ≥99%' : '主外推基准，不设 99% 门槛',
  };

  return {
    overall,
    perClass,
    perDeck: perDeckRows,
    mirror,
    gate,
    failures: failures.length,
    failureSamples: failures.slice(0, 50),
    wallSeconds: raw.wallSeconds,
    workers: raw.workers,
    model: raw.model ? {
      decisions: raw.model.decisions,
      failures: raw.model.failures,
      weightsVersion: raw.model.weightsVersion,
      avgWidth: raw.model.avgWidth,
      avgDepth: raw.model.avgDepth,
      avgRollouts: raw.model.avgRollouts,
      avgElapsedMs: raw.model.avgElapsedMs,
    } : null,
    raw: {
      games: raw.games, wins: raw.wins, losses: raw.losses, draws: raw.draws,
      winrate: raw.winrate, ci95Lower: raw.ci95Lower, ci95Upper: raw.ci95Upper,
      avgTurns: raw.avgTurns, avgDecisionMs: raw.avgDecisionMs,
    },
  };
}

function buildSummary(opponents, opponentOrder) {
  const scoreOpp = opponents.score || opponents[opponentOrder[0]];
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    engine: 'third_party/SoloStone/engine/SabberStoneCore（HsBenchDeckPool fork，临时分支；third_party 共享 harness 未改动）',
    ourPolicy: 'model',
    weights: '默认 src/v5/expert-weights.js（部署 v6.5；本评测未传 --weights）',
    protocol:
      '严格隐藏信息：策略/特征只读公开场面 + 己方手牌；对手手牌/牌库仅张数、奥秘仅数量，不读身份。双向换边消除先后手偏差；确定性 seed；Wilson 95% CI（平局计半分）。',
    config: {
      decks: decks.length,
      perClass: decksDoc.perClass,
      gamesPerPair: GAMES,
      pairs: true,
      workers: WORKERS,
      seedBase: SEED_BASE,
      opponents: opponentOrder,
      deckSeed: decksDoc.seed,
      weights: WEIGHTS || '默认 src/v5/expert-weights.js（v6.5）',
      gate: GATE,
    },
    deckPool: {
      count: decks.length,
      byClass: Object.fromEntries(CLASSES.map((c) => [c, decks.filter((d) => d.class === c).length])),
      archetype: Object.fromEntries(['aggro', 'midrange', 'control', 'combo'].map((a) => [a, decks.filter((d) => d.archetype === a).length])),
      excludedCount: decksDoc.excluded.length,
    },
    opponents,
    variance: scoreOpp && !scoreOpp.error ? deckVariance(Object.fromEntries(scoreOpp.perDeck.map((r) => [r.deckId, r]))) : null,
    limitations: [
      'DECK_DB 为社区/历史/天梯汇总牌组库，不等于天梯真人对局环境；8 套 solo 模板仅内部参照，不代表外推上限。',
      '引擎卡池（facts 元 violet-hold-2026-09）对部分新版牌张覆盖不全；含未解析牌张的牌组已在 decks.json 的 excluded 清单中排除，未计入胜率。',
      '分牌组胜率样本量受牌组池规模限制（每牌组 2×N 局），单牌组 CI 较宽；跨牌组方差为池内方差，不外推到未抽样牌组。',
      '内置对手 score/greedy/random/mcts 为启发式/搜索策略，并非真人水平；胜率相对强弱只在本引擎口径内可比。',
    ],
  };
}

async function main() {
  const opponents = {};
  let opponentOrder;

  if (AGGREGATE) {
    const files = fs.readdirSync(RAW_DIR).filter((f) => /^model-(.+)\.json$/.test(f));
    opponentOrder = files.map((f) => f.match(/^model-(.+)\.json$/)[1]);
    for (const opp of opponentOrder) {
      const raw = JSON.parse(fs.readFileSync(path.join(RAW_DIR, `model-${opp}.json`), 'utf8'));
      opponents[opp] = analyzeRaw(raw, opp);
      const o = opponents[opp];
      console.log(`[agg ] ${opp} · games=${o.overall.games} W/L/D=${o.overall.wins}/${o.overall.losses}/${o.overall.draws} wr=${o.overall.winrate} CI=[${o.overall.ci95.lower},${o.overall.ci95.upper}] failures=${o.failures}`);
    }
  } else {
    opponentOrder = OPPONENTS;
    for (let i = 0; i < OPPONENTS.length; i++) {
      const opp = OPPONENTS[i];
      const seedStart = SEED_BASE + i * 100000;
      console.log(`[eval] model(v6.5) vs ${opp} · games/pair=${GAMES} workers=${WORKERS} seedStart=${seedStart}`);
      let raw;
      try {
        raw = await runFork(opp, seedStart);
      } catch (e) {
        console.error(`[fail] ${opp}: ${e.message}`);
        opponents[opp] = { error: String(e.message) };
        continue;
      }
      opponents[opp] = analyzeRaw(raw, opp);
      const o = opponents[opp];
      console.log(`[done ] ${opp} · games=${o.overall.games} W/L/D=${o.overall.wins}/${o.overall.losses}/${o.overall.draws} wr=${o.overall.winrate} CI=[${o.overall.ci95.lower},${o.overall.ci95.upper}] failures=${o.failures} wall=${raw.wallSeconds}s`);
    }
  }

  const summary = buildSummary(opponents, opponentOrder);
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log('[saved]', path.relative(ROOT, path.join(OUT_DIR, 'summary.json')));
}

main().catch((e) => { console.error(e); process.exit(1); });
