// KAMIDAI v67 · SoloStone 隐藏信息对局一键重跑脚本
//
// 在已构建的 HsSim DLL 上跑 `hidden` 子命令：公开观测（obs）+ 独立评测 truth，
// 产出 stats JSON 与公开观测 JSONL，并自动跑掩码泄漏校验。
//
// 用法：
//   node scripts/v67-ss-hidden.mjs [--games 2000] [--obs-games 80] [--workers 4]
//       [--policy greedy|random|first] [--suite classic] [--seeds 0..1999]
//       [--out training/v67/ss-hidden-stats.json]
//       [--obs-out training/v67/ss-hidden-obs.jsonl]
//
// 产物：
//   training/v67/ss-hidden-stats.json   对局统计（games/decisions/positionSamples/胜负分布/耗时/局每秒）
//   training/v67/ss-hidden-obs.jsonl     公开观测逐决策样本（truth 仅评测用，不进策略/训练）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, '.tmp');

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}
const int = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };

const cfg = {
  games: int(arg('games', '2000'), 2000),
  obsGames: int(arg('obs-games', '80'), 80),
  workers: int(arg('workers', '4'), 4),
  policy: arg('policy', 'greedy'),
  suite: arg('suite', 'classic'),
  seeds: arg('seeds', null),
  out: arg('out', path.join('training', 'v67', 'ss-hidden-stats.json')),
  obsOut: arg('obs-out', path.join('training', 'v67', 'ss-hidden-obs.jsonl')),
};

const DOTNET_EXE = path.join(TMP, 'dotnet-sdk', 'dotnet.exe');

function resolveDll() {
  for (const rel of ['.tmp/hssim/bin/Release/net10.0/HsSim.dll', '.tmp/hssim/bin/HsSim/release/HsSim.dll']) {
    const p = path.join(ROOT, rel);
    if (fs.existsSync(p)) return p;
  }
  throw new Error('HsSim.dll 未找到，请先构建 third_party/SoloStone/sim/HsSim');
}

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

fs.mkdirSync(path.dirname(path.join(ROOT, cfg.out)), { recursive: true });
fs.mkdirSync(path.dirname(path.join(ROOT, cfg.obsOut)), { recursive: true });

const dll = resolveDll();
const argv = [
  dll, 'hidden',
  '--suite', cfg.suite,
  '--games', String(cfg.games),
  '--policy', cfg.policy,
  '--workers', String(cfg.workers),
  '--out', path.join(ROOT, cfg.out),
  '--obs-out', path.join(ROOT, cfg.obsOut),
  '--obs-games', String(cfg.obsGames),
  '--light',
];
if (cfg.seeds) argv.push('--seeds', cfg.seeds);

console.log(`[v67 hidden] games=${cfg.games} obsGames=${cfg.obsGames} policy=${cfg.policy} suite=${cfg.suite}`);
const res = spawnSync(DOTNET_EXE, argv, {
  cwd: path.join(ROOT, 'third_party', 'SoloStone'),
  env: dotnetEnv(), encoding: 'utf8', maxBuffer: 1 << 28,
});
if (res.status !== 0) {
  console.error(res.stdout || '');
  console.error(res.stderr || '');
  throw new Error(`hidden 对局退出码 ${res.status}`);
}
const summaryLine = (res.stderr || '').split('\n').find((l) => l.startsWith('hidden:'));
if (summaryLine) console.error(summaryLine);

// 掩码泄漏校验。
const checkScript = path.join(ROOT, 'scripts', 'v67-ss-hidden-check.mjs');
execFileSync(process.execPath, [checkScript, path.join(ROOT, cfg.obsOut)], { stdio: 'inherit' });

const stats = JSON.parse(fs.readFileSync(path.join(ROOT, cfg.out), 'utf8'));
const obsStat = fs.statSync(path.join(ROOT, cfg.obsOut));
console.log(`[v67 hidden] 完成: games=${stats.games} decisions=${stats.decisions} positionSamples=${stats.positionSamples} ` +
  `w1=${stats.winner1} w2=${stats.winner2} draw=${stats.draw} failures=${stats.failures} ` +
  `wall=${stats.wallSeconds}s gps=${stats.gamesPerSecond} obsLines=${stats.obsLines} obsBytes=${obsStat.size}`);
console.log(`[v67 hidden] stats -> ${cfg.out}`);
console.log(`[v67 hidden] obs   -> ${cfg.obsOut}`);
