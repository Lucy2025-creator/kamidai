// KAMIDAI v7.0 · 外部/内置陪练 C# 基准调度（scripts/v70-external-bench.mjs）
//
// 包装 third_party/SoloStone/sim/HsBench 的 HsBench.exe，跑 builtin 策略互打基线：
//   score vs greedy / score vs random / greedy vs random / mcts vs random
// 隐藏信息合规、双向换边、Wilson 95% CI 由 HsBench 负责；本脚本只做参数透传与结果汇总。
//
// --our-policy model 入口预留：HsSim 模型策略尚未接入时，检测不到 model 支持，
// 自动回退 score，并在汇总 JSON 标注「待主控合并 HsSim model 后重跑」。
//
// 用法：
//   node scripts/v70-external-bench.mjs                         # 跑默认基线矩阵
//   node scripts/v70-external-bench.mjs --our-policy score --opponent greedy --games 1 --workers 4
//   node scripts/v70-external-bench.mjs --our-policy model --opponent mcts --games 2
// 产物：training/v70/external-bench-csharp.json（各对局原始 json 同目录 hsbench-*.json）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'third_party/SoloStone/sim/HsBench/bin/Release/net10.0/HsBench.exe');
const OUT_DIR = path.join(ROOT, 'training/v70');

const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1]; if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true; }
}

const ENV = {
  ...process.env,
  DOTNET_ROOT: path.join(ROOT, '.tmp/dotnet-sdk'),
  DOTNET_CLI_HOME: path.join(ROOT, '.tmp/dotnet-home'),
  NUGET_PACKAGES: path.join(ROOT, '.tmp/nuget-packages'),
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  DOTNET_NOLOGO: '1'
};

function ensureExe() {
  if (fs.existsSync(EXE)) return;
  console.warn('[build] HsBench.exe 不存在，先执行 dotnet build ...');
  execFileSync('dotnet', ['build', path.join(ROOT, 'third_party/SoloStone/sim/HsBench/HsBench.csproj'), '-c', 'Release', '--nologo', '-v', 'q'], { env: ENV, stdio: 'inherit' });
}

// 检测 HsSim 是否已接入 model 策略（HiddenRunner/Program 中出现 model 策略名）。
function hsSimModelAvailable() {
  const dir = path.join(ROOT, 'third_party/SoloStone/sim/HsSim');
  if (!fs.existsSync(dir)) return false;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
  return walk(dir).some((f) => f.endsWith('.cs') && /"model"|PolicyModel|ModelPolicy/.test(fs.readFileSync(f, 'utf8')));
}

function runBench(our, opp, games, workers, seedStart, extra) {
  const outName = `hsbench-${our}-${opp}.json`;
  const outPath = path.join(OUT_DIR, outName);
  const args = ['bench', '--our-policy', our, '--opponent', opp, '--games', String(games), '--workers', String(workers), '--seed-start', String(seedStart), '--out', outPath];
  if (extra?.decks) args.push('--decks', extra.decks);
  if (extra?.noPairs) args.push('--no-pairs');
  execFileSync(EXE, args, { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(fs.readFileSync(outPath, 'utf8'));
}

fs.mkdirSync(OUT_DIR, { recursive: true });
ensureExe();

const modelReady = hsSimModelAvailable();
const defaultMatrix = [
  ['score', 'greedy'],
  ['score', 'random'],
  ['greedy', 'random'],
  ['mcts', 'random']
];

const results = [];
if (cli.ourPolicy || cli.opponent) {
  let our = cli.ourPolicy || 'score';
  const opp = cli.opponent || 'greedy';
  if (our === 'model' && !modelReady) {
    console.warn('[model] HsSim model 策略尚未接入，本次回退 score；待主控合并后用 --our-policy model 重跑。');
    our = 'score';
  }
  results.push(runBench(our, opp, Number(cli.games || 1), Number(cli.workers || 4), Number(cli['seed-start'] || 0), { decks: cli.decks, noPairs: cli['no-pairs'] }));
} else {
  for (const [our, opp] of defaultMatrix) {
    results.push(runBench(our, opp, Number(cli.games || 1), Number(cli.workers || 4), Number(cli['seed-start'] || 0), { decks: cli.decks, noPairs: cli['no-pairs'] }));
  }
}

const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  engine: 'third_party/SoloStone/engine/SabberStoneCore',
  modelPolicy: { requested: cli.ourPolicy === 'model', available: modelReady, note: modelReady ? 'HsSim model 策略已检测到。' : 'HsSim model 策略尚未接入；C# HsBench --our-policy model 入口预留，当前回退 score，待主控合并后重跑。' },
  benches: results.map((r) => ({
    ourPolicy: r.ourPolicy, opponent: r.opponent, games: r.games, wins: r.wins, losses: r.losses, draws: r.draws,
    winrate: r.winrate, ci95: { lower: r.ci95Lower, upper: r.ci95Upper },
    avgTurns: r.avgTurns, avgDecisionMs: r.avgDecisionMs, failures: r.failures, wallSeconds: r.wallSeconds,
    source: `training/v70/hsbench-${r.ourPolicy}-${r.opponent}.json`
  }))
};

const outPath = path.join(OUT_DIR, 'external-bench-csharp.json');
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`[saved] ${path.relative(ROOT, outPath)}`);
