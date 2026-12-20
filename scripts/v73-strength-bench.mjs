// KAMIDAI v73 · 强度 round-robin 直接对局评测驱动
//
// 节点（registry）：
//   · 20 维主榜：v6.5(部署)、v6.6、v7.0、v7.1-LR（vModel 逻辑回归分量）、v7.1-MLP（policyModel MLP 价值头）
//   · legacy-16 单列：v6.4-legacy16（旧 16 维权重原生 16 维前向，不补 0 进 20 维榜）
//   · 内置 bot：random / greedy / score / mcts（C# 直接对局，不经过 model bridge）
//
// 覆盖三类直接对局：版本↔bot、bot↔bot、版本↔版本（双 model bridge，两侧可加载不同权重/模式）。
// 双向换边、隐藏信息；逐局 matchups 落盘，供按 seed 对/对局簇的 paired bootstrap 与 McNemar 检验。
//
// 用法：
//   node scripts/v73-strength-bench.mjs --all                 # 全矩阵（断点续跑）
//   node scripts/v73-strength-bench.mjs --a v6.5 --b greedy  # 单对
//   node scripts/v73-strength-bench.mjs --games 8 --workers 4 --concurrency 2
//
// 产物：training/v73/strength/pair-<A>__<B>.json（HsBench 原始字段 + 调度元数据 + 逐局记录）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'third_party/SoloStone/sim/HsBench/bin/Release/net10.0/HsBench.exe');
const OUT_DIR = path.join(ROOT, 'training/v73/strength');
const LOG_DIR = path.join(OUT_DIR, 'logs');
const VERSION_DIR = path.join(ROOT, 'training/v72/versions');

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

// 与 v7.2 同一牌池（8 套原版职业）。
export const DECKS = 'mage,warrior,priest,mage-frost,warrior-control,priest-combo,paladin,paladin-control';

// 节点注册表。weights 相对 ROOT；mode 透传 bridge --policy-mode。
export const NODES = {
  'v6.5': { kind: 'model', weights: 'training/v72/versions/v6.5.json', mode: 'vModel', caliber: '20', label: 'v6.5 部署' },
  'v6.6': { kind: 'model', weights: 'training/v72/versions/v6.6.json', mode: 'vModel', caliber: '20', label: 'v6.6' },
  'v7.0': { kind: 'model', weights: 'training/v72/versions/v7.0.json', mode: 'vModel', caliber: '20', label: 'v7.0' },
  'v7.1-LR': { kind: 'model', weights: 'training/v72/versions/v7.1.json', mode: 'vModel', caliber: '20', label: 'v7.1 仅 LR/vModel' },
  'v7.1-MLP': { kind: 'model', weights: 'training/v72/versions/v7.1.json', mode: 'mlp', caliber: '20', label: 'v7.1 LR+MLP' },
  'v6.4-legacy16': { kind: 'model', weights: 'training/v72/versions/v6.4.json', mode: 'legacy16', caliber: '16', label: 'v6.4 legacy-16 原生' },
  random: { kind: 'bot', label: 'random' },
  greedy: { kind: 'bot', label: 'greedy' },
  score: { kind: 'bot', label: 'score' },
  mcts: { kind: 'bot', label: 'mcts' },
};

// 可复用的历史结果（与本协议/权重一致）：node -> { bot: 源文件 }。
// v6.5 复用 training/v71/eval 的 HsBench 记录；v6.6/v7.0/v7.1-LR 复用 v72/strength 记录。
const SOURCE_REUSE = {
  'v6.5': {
    random: 'training/v71/eval/hsbench-random.json',
    greedy: 'training/v71/eval/hsbench-greedy.json',
    score: 'training/v71/eval/hsbench-score.json',
    mcts: 'training/v71/eval/hsbench-mcts.json',
  },
  'v6.6': {
    random: 'training/v72/strength/solo-v6.6-random.json',
    greedy: 'training/v72/strength/solo-v6.6-greedy.json',
    score: 'training/v72/strength/solo-v6.6-score.json',
    mcts: 'training/v72/strength/solo-v6.6-mcts.json',
  },
  'v7.0': {
    random: 'training/v72/strength/solo-v7.0-random.json',
    greedy: 'training/v72/strength/solo-v7.0-greedy.json',
    score: 'training/v72/strength/solo-v7.0-score.json',
    mcts: 'training/v72/strength/solo-v7.0-mcts.json',
  },
  'v7.1-LR': {
    random: 'training/v72/strength/solo-v7.1-random.json',
    greedy: 'training/v72/strength/solo-v7.1-greedy.json',
    score: 'training/v72/strength/solo-v7.1-score.json',
    mcts: 'training/v72/strength/solo-v7.1-mcts.json',
  },
};

export const BOTS = ['random', 'greedy', 'score', 'mcts'];
// 版本↔版本直接对局（核心 5 个快照，含 legacy16 单列节点；MLP 节点对版本对局留待后续，见局限）。
export const VERSION_NODES = ['v6.4-legacy16', 'v6.5', 'v6.6', 'v7.0', 'v7.1-LR'];

function parseArgv() {
  const argv = process.argv.slice(2);
  const cli = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const v = argv[i + 1];
      if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
    }
  }
  return cli;
}

function pairFile(a, b) {
  const safe = (s) => s.replace(/[^a-zA-Z0-9.-]/g, '_');
  return path.join(OUT_DIR, `pair-${safe(a)}__${safe(b)}.json`);
}

function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function existingValid(outPath, minGames) {
  const raw = readJsonSafe(outPath);
  if (!raw) return null;
  const games = Number(raw.games) || 0;
  if (games < minGames) return null;
  return raw;
}

// 复用历史记录：核对局数与无桥接失败，封装成 v73 记录结构。
function reuseRecord(a, b, sourceRel, minGames) {
  const abs = path.join(ROOT, sourceRel);
  const raw = readJsonSafe(abs);
  if (!raw) return null;
  const games = Number(raw.games) || 0;
  if (games < minGames) return null;
  if ((Number(raw.failures) || 0) > 0) return null;
  const na = NODES[a], nb = NODES[b];
  return {
    schema: 2,
    reused: true,
    source: sourceRel,
    pair: { a, b },
    a: { id: a, kind: na.kind, mode: na.mode, caliber: na.caliber, label: na.label },
    b: { id: b, kind: nb.kind, mode: nb.mode, caliber: nb.caliber, label: nb.label },
    games, wins: Number(raw.wins) || 0, losses: Number(raw.losses) || 0, draws: Number(raw.draws) || 0,
    winrate: raw.winrate != null ? Number(raw.winrate) : null,
    ci95: { lower: raw.ci95Lower ?? null, upper: raw.ci95Upper ?? null },
    failures: Number(raw.failures) || 0,
    wallSeconds: raw.wallSeconds != null ? Number(raw.wallSeconds) : null,
    seedStart: raw.seedStart != null ? Number(raw.seedStart) : null,
    workers: raw.workers != null ? Number(raw.workers) : null,
    matchups: Array.isArray(raw.matchups) ? raw.matchups : [],
    note: '复用 v7.2/v7.1 HsBench 记录；协议、牌池、双向换边与本脚本一致。',
  };
}

function runOnce(a, b, games, workers, seedStart) {
  const na = NODES[a], nb = NODES[b];
  const outPath = pairFile(a, b);
  const logPath = path.join(LOG_DIR, `${a}__${b}.log`);

  const ourPolicy = na.kind === 'model' ? 'model' : a;
  const oppPolicy = nb.kind === 'model' ? 'model' : b;

  const args = [
    'bench',
    '--decks', DECKS,
    '--games', String(games),
    '--pairs',
    '--our-policy', ourPolicy,
    '--opponent', oppPolicy,
    '--seed-start', String(seedStart),
    '--workers', String(workers),
    '--node', NODE_EXE,
    '--root', ROOT,
    '--out', outPath,
  ];
  if (na.kind === 'model') {
    args.push('--weights', na.weights, '--policy-mode', na.mode);
  }
  if (nb.kind === 'model') {
    args.push('--weights-opp', nb.weights, '--policy-mode-opp', nb.mode);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(EXE, args, { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const logStream = fs.createWriteStream(logPath, { flags: 'w' });
    child.stdout.on('data', (d) => { const s = d.toString(); stdout += s; logStream.write(s); });
    child.stderr.on('data', (d) => { const s = d.toString(); stderr += s; logStream.write(s); });
    child.on('error', (err) => { logStream.end(); reject(err); });
    child.on('exit', (code) => {
      logStream.end();
      if (code !== 0) return reject(new Error(`HsBench 退出码 ${code} :: ${stderr.slice(-600)}`));
      let raw;
      try { raw = JSON.parse(fs.readFileSync(outPath, 'utf8')); }
      catch (e) { return reject(new Error(`结果解析失败: ${e.message}`)); }
      const minGames = games * DECKS.split(',').length * DECKS.split(',').length * 2;
      if (raw.games < minGames) return reject(new Error(`局数不足: ${raw.games} < ${minGames}`));
      raw.schema = 2;
      raw.reused = false;
      raw.pair = { a, b };
      raw.a = { id: a, kind: na.kind, mode: na.mode, caliber: na.caliber, label: na.label };
      raw.b = { id: b, kind: nb.kind, mode: nb.mode, caliber: nb.caliber, label: nb.label };
      raw.strength = {
        seedStart, gamesRequested: games, workers,
        caliberA: na.caliber, caliberB: nb.caliber,
        modeA: na.mode, modeB: nb.mode,
        generatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(outPath, JSON.stringify(raw, null, 2));
      resolve(raw);
    });
  });
}

export async function runPair(a, b, games, workers, minGames, seedStart) {
  const outPath = pairFile(a, b);
  const cached = existingValid(outPath, minGames);
  if (cached) {
    console.log(`[skip ] ${a} vs ${b} · 已有有效结果 n=${cached.games} wr=${cached.winrate}`);
    return { ok: true, a, b, record: cached, skipped: true };
  }

  // 尝试复用历史记录。
  const reuseSrc = SOURCE_REUSE[a]?.[b];
  if (reuseSrc) {
    const rec = reuseRecord(a, b, reuseSrc, minGames);
    if (rec) {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(rec, null, 2));
      console.log(`[reuse] ${a} vs ${b} · 复用 ${reuseSrc} n=${rec.games} wr=${rec.winrate}`);
      return { ok: true, a, b, record: rec, reused: true };
    }
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(`[bench] ${a} vs ${b} · games=${games} workers=${workers} seed=${seedStart} 尝试 ${attempt}/2`);
      const raw = await runOnce(a, b, games, workers, seedStart);
      console.log(`[done ] ${a} vs ${b} · games=${raw.games} W/L/D=${raw.wins}/${raw.losses}/${raw.draws} wr=${raw.winrate} failures=${raw.failures} wall=${raw.wallSeconds}s`);
      return { ok: true, a, b, record: raw };
    } catch (e) {
      lastErr = e;
      console.warn(`[retry] ${a} vs ${b} 失败: ${e.message}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  return { ok: false, a, b, error: String(lastErr && lastErr.message || lastErr) };
}

function buildPairs() {
  const pairs = [];
  // 版本 ↔ bot
  for (const v of Object.keys(NODES)) {
    if (NODES[v].kind !== 'model') continue;
    for (const bot of BOTS) pairs.push([v, bot]);
  }
  // bot ↔ bot
  for (let i = 0; i < BOTS.length; i++) {
    for (let j = i + 1; j < BOTS.length; j++) pairs.push([BOTS[i], BOTS[j]]);
  }
  // 版本 ↔ 版本
  for (let i = 0; i < VERSION_NODES.length; i++) {
    for (let j = i + 1; j < VERSION_NODES.length; j++) pairs.push([VERSION_NODES[i], VERSION_NODES[j]]);
  }
  return pairs;
}

async function main() {
  const cli = parseArgv();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });

  const games = Number(cli.games || 8);
  const workers = Number(cli.workers || 4);
  const concurrency = Number(cli.concurrency || 2);
  const minGames = games * DECKS.split(',').length * DECKS.split(',').length * 2;

  let pairs;
  if (cli.a && cli.b) {
    pairs = [[cli.a, cli.b]];
  } else {
    pairs = buildPairs();
  }

  const seedBase = Number(cli['seed-start'] || 50000);
  const failures = [];
  const queue = pairs.map(([a, b], i) => [a, b, seedBase + i * 1000]);

  const runNext = async () => {
    while (queue.length) {
      const [a, b, seed] = queue.shift();
      const res = await runPair(a, b, games, workers, minGames, seed);
      if (!res.ok) failures.push(res);
    }
  };
  const runners = [];
  for (let i = 0; i < Math.min(concurrency, queue.length); i++) runners.push(runNext());
  await Promise.all(runners);

  const failPath = path.join(OUT_DIR, 'strength-failures.json');
  fs.writeFileSync(failPath, JSON.stringify({ generatedAt: new Date().toISOString(), failures }, null, 2));
  if (failures.length) {
    console.error(`[all] 完成，但 ${failures.length} 个组合失败，见 ${path.relative(ROOT, failPath)}`);
    process.exit(2);
  }
  console.log('[all] v73 强度 round-robin 评测完成。');
}

// 仅在被直接执行时跑评测；被其他模块 import 时只导出常量/注册表。
const isMain = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
