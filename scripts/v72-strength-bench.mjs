// KAMIDAI v72 · 模型强度（Strength）SoloStone/HsBench 头对头评测驱动
//
// 用法：
//   单局组合：
//     node scripts/v72-strength-bench.mjs --version v6.6 --opponent random
//   全矩阵（断点续跑；已有 ≥1024 局有效结果的组合自动跳过）：
//     node scripts/v72-strength-bench.mjs --all
//
// 口径（与 training/v71/eval/hsbench-*.json 同一 SoloStone 引擎/牌池/双向换边/隐藏信息）：
//   · 8 套原版职业牌组；--games 8 × 8 对牌组 × 双向换边 = 1024 局/对手；
//   · 模型经 ModelBridge 长驻 Node 子进程 scripts/v71-hsbench-model.mjs 评分；
//   · --weights 只读取 vModel {bias,w}；v7.1 的 policyModel MLP 不被本入口使用；
//   · v6.4 为 16 维旧权重，按现有 positionLogit 行为缺失权重补 0（非原生 20 维）。
//
// 产物：training/v72/strength/solo-<version>-<opponent>.json（保留 HsBench 原始字段，
// 追加 strength 调度元数据）；单组合 stdout/stderr 落 logs/<v>-<opp>.log；
// 失败清单 strength-failures.json。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'third_party/SoloStone/sim/HsBench/bin/Release/net10.0/HsBench.exe');
const OUT_DIR = path.join(ROOT, 'training/v72/strength');
const LOG_DIR = path.join(OUT_DIR, 'logs');
const VERSIONS_DIR = path.join(ROOT, 'training/v72/versions');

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

// 与现有 v6.5 评测同一牌池（8 套原版职业）。
const DECKS = 'mage,warrior,priest,mage-frost,warrior-control,priest-combo,paladin,paladin-control';

// 每版本可复现 seed 偏移（report 中记录）；v6.5 复用已有结果，seedStart=0。
const SEED_START = {
  'v6.4': 10000,
  'v6.5': 0,
  'v6.6': 20000,
  'v7.0': 30000,
  'v7.1': 40000,
};

const OPPONENTS = ['random', 'greedy', 'score', 'mcts'];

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

function loadManifest() {
  const m = JSON.parse(fs.readFileSync(path.join(VERSIONS_DIR, 'manifest.json'), 'utf8'));
  return Object.fromEntries(m.map((e) => [e.version, e]));
}

function ensureExe() {
  if (fs.existsSync(EXE)) return;
  console.warn('[build] HsBench.exe 不存在，先执行 dotnet build ...');
  execFileSync('dotnet', [path.join(ROOT, 'third_party/SoloStone/sim/HsBench/HsBench.csproj'), '-c', 'Release', '--nologo', '-v', 'q'], { env: ENV, stdio: 'inherit' });
}

function existingValid(outPath, minGames) {
  try {
    if (!fs.existsSync(outPath)) return null;
    const raw = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    if (raw.games >= minGames && (raw.failures || 0) === 0) return raw;
  } catch { /* 损坏则重跑 */ }
  return null;
}

function runOnce(version, opponent, games, workers, seedStart, manifest) {
  const weightsFile = manifest.file.replace(/^\.\//, '');
  const absWeights = path.join(ROOT, weightsFile);
  if (!fs.existsSync(absWeights)) throw new Error(`权重文件不存在: ${weightsFile}`);

  const outName = `solo-${version}-${opponent}.json`;
  const outPath = path.join(OUT_DIR, outName);
  const logPath = path.join(LOG_DIR, `${version}-${opponent}.log`);

  const args = [
    'bench',
    '--decks', DECKS,
    '--games', String(games),
    '--pairs',
    '--our-policy', 'model',
    '--opponent', opponent,
    '--seed-start', String(seedStart),
    '--workers', String(workers),
    '--weights', weightsFile,
    '--node', NODE_EXE,
    '--root', ROOT,
    '--out', outPath,
  ];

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
      const minGames = games * DECKS.split(',').length * 2;
      if (raw.games < minGames) return reject(new Error(`局数不足: ${raw.games} < ${minGames}`));
      if ((raw.failures || 0) > 0) console.warn(`[warn] ${version} vs ${opponent} 存在 ${raw.failures} 次桥接失败，需人工复核`);
      raw.strength = {
        version, opponent,
        weightsFile,
        weightsSource: manifest.source,
        weightsTrainedAt: manifest.trainedAt,
        weightsDim: manifest.wLen,
        seedStart, gamesRequested: games, workers,
        bridge: 'scripts/v71-hsbench-model.mjs (ModelBridge long-running node subprocess)',
        notes: manifest.wLen === 16
          ? 'v6.4 为 16 维旧权重：当前 20 维特征下缺失权重按现有 positionLogit 行为补 0，并非原生 20 维口径。'
          : '20 维逻辑回归；v7.1 的 policyModel MLP 不被本 --weights 入口使用。',
        generatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(outPath, JSON.stringify(raw, null, 2));
      resolve(raw);
    });
  });
}

async function runCombo(version, opponent, games, workers, seedStart) {
  const manifest = loadManifest()[version];
  if (!manifest) throw new Error(`未知版本 ${version}（manifest 缺失）`);
  const outPath = path.join(OUT_DIR, `solo-${version}-${opponent}.json`);
  const minGames = games * DECKS.split(',').length * 2;

  const cached = existingValid(outPath, minGames);
  if (cached) {
    console.log(`[skip ] ${version} vs ${opponent} · 已有有效结果 n=${cached.games} wr=${cached.winrate}`);
    return { ok: true, version, opponent, record: cached, skipped: true };
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(`[bench] ${version} vs ${opponent} · games=${games} workers=${workers} seed=${seedStart} 尝试 ${attempt}/2`);
      const raw = await runOnce(version, opponent, games, workers, seedStart, manifest);
      console.log(`[done ] ${version} vs ${opponent} · games=${raw.games} W/L/D=${raw.wins}/${raw.losses}/${raw.draws} wr=${raw.winrate} CI=[${raw.ci95Lower},${raw.ci95Upper}] failures=${raw.failures} wall=${raw.wallSeconds}s`);
      return { ok: true, version, opponent, record: raw };
    } catch (e) {
      lastErr = e;
      console.warn(`[retry] ${version} vs ${opponent} 失败: ${e.message}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  return { ok: false, version, opponent, error: String(lastErr && lastErr.message || lastErr) };
}

async function main() {
  const cli = parseArgv();
  ensureExe();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });

  const games = Number(cli.games || 8);
  const workers = Number(cli.workers || 2);
  const concurrency = Number(cli.concurrency || 1);

  // 单组合模式
  if (cli.version && cli.opponent) {
    const seedStart = Number(cli['seed-start'] ?? SEED_START[cli.version] ?? 0);
    const res = await runCombo(cli.version, cli.opponent, games, workers, seedStart);
    if (!res.ok) { console.error(res.error); process.exit(1); }
    return;
  }

  // 全矩阵：默认排除部署版 v6.5（复用 training/v71/eval 已有结果）。
  const versions = ['v6.4', 'v6.6', 'v7.0', 'v7.1'];
  const combos = [];
  for (const v of versions) for (const o of OPPONENTS) combos.push([v, o]);

  const queue = [...combos];
  const failures = [];
  const runners = [];
  const runNext = async () => {
    while (queue.length) {
      const [v, o] = queue.shift();
      const seedStart = SEED_START[v] ?? 0;
      const res = await runCombo(v, o, games, workers, seedStart);
      if (!res.ok) failures.push(res);
    }
  };
  for (let i = 0; i < Math.min(concurrency, combos.length); i++) runners.push(runNext());
  await Promise.all(runners);

  const failPath = path.join(OUT_DIR, 'strength-failures.json');
  fs.writeFileSync(failPath, JSON.stringify({ generatedAt: new Date().toISOString(), failures }, null, 2));
  if (failures.length) {
    console.error(`[all] 完成，但 ${failures.length} 个组合失败，见 ${path.relative(ROOT, failPath)}`);
    process.exit(2);
  }
  console.log('[all] 强度矩阵评测完成。');
}

main().catch((e) => { console.error(e); process.exit(1); });
