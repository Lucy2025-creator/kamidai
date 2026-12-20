// KAMIDAI v7.1 · HsBench 模型策略基线调度（scripts/v71-hsbench-baseline.mjs）
//
// 包装 third_party/SoloStone/sim/HsBench 的 HsBench.exe，跑 model 策略对内置基线：
//   model vs score / model vs greedy / model vs mcts
// 隐藏信息合规、双向换边、确定性 seed、Wilson 95% CI 由 HsBench 负责；
// 本脚本只做参数透传、环境注入与结果汇总。
//
// 模型桥接：C# 侧 ModelBridge 长驻 Node 子进程 scripts/v71-hsbench-model.mjs，
// 每步发送行动方公开观测 + 合法动作列表，回传合法下标与决策明细（候选评分/深度/宽度/推演数/耗时）。
//
// 用法：
//   node scripts/v71-hsbench-baseline.mjs                          # 默认三对手矩阵
//   node scripts/v71-hsbench-baseline.mjs --opponent mcts --games 1
//   node scripts/v71-hsbench-baseline.mjs --weights training/v71/train/candidate.json
// 产物：training/v71/hsbench/model-baseline.json（原始对局 hsbench-model-<opp>.json 同目录）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'third_party/SoloStone/sim/HsBench/bin/Release/net10.0/HsBench.exe');
const OUT_DIR = path.join(ROOT, 'training/v71/hsbench');

const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2);
    const v = argv[i + 1];
    if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
  }
}

// 与 v7.0 C# 基线同一牌组集合（原版职业，过滤 test-/proof-/pool-/standard-/core-/death-knight-）。
const DEFAULT_DECKS = 'mage,warrior,priest,mage-frost,warrior-control,priest-combo,paladin,paladin-control';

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

function ensureExe() {
  if (fs.existsSync(EXE)) return;
  console.warn('[build] HsBench.exe 不存在，先执行 dotnet build ...');
  execFileSync('dotnet', [path.join(ROOT, 'third_party/SoloStone/sim/HsBench/HsBench.csproj'), '-c', 'Release', '--nologo', '-v', 'q'], { env: ENV, stdio: 'inherit' });
}

function runBench(our, opp, games, workers, seedStart, decks, weights) {
  const outName = `hsbench-model-${opp}.json`;
  const outPath = path.join(OUT_DIR, outName);
  const args = [
    'bench', '--our-policy', our, '--opponent', opp,
    '--games', String(games), '--workers', String(workers),
    '--seed-start', String(seedStart), '--out', outPath,
    '--decks', decks,
  ];
  if (weights) args.push('--weights', weights);
  execFileSync(EXE, args, { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(fs.readFileSync(outPath, 'utf8'));
}

fs.mkdirSync(OUT_DIR, { recursive: true });
ensureExe();

const weights = cli.weights || null;
const workers = Number(cli.workers || 4);
const seedStart = Number(cli['seed-start'] || 0);
const decks = cli.decks || DEFAULT_DECKS;
// games=1 + 双向换边：每个牌组对 2 局；8 套牌共 128 局/对手。
const games = Number(cli.games || 1);

const matrix = cli.opponent
  ? [['model', cli.opponent]]
  : [['model', 'score'], ['model', 'greedy'], ['model', 'mcts']];

const results = [];
for (const [our, opp] of matrix) {
  console.log(`[bench] ${our} vs ${opp} ...`);
  results.push(runBench(our, opp, games, workers, seedStart, decks, weights));
}

const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  engine: 'third_party/SoloStone/engine/SabberStoneCore',
  bridge: {
    kind: 'long-running-node-subprocess',
    script: 'scripts/v71-hsbench-model.mjs',
    nodeExe: NODE_EXE,
    weights: weights || 'src/v5/expert-weights.js (EXPERT_MODEL v6.5)',
    protocol: 'JSONL stdin/stdout; 请求=行动方公开观测+合法动作列表; 响应={index,decision{chosen,candidates,score,winrate,depth,width,rollouts,elapsedMs,reason,weightsVersion,weights}}',
    encoding: 'stdio 显式 UTF-8 无 BOM；Node stdout 非 ASCII 转义 \\uXXXX；后台运行无 JsonException。',
  },
  compliance: {
    hiddenInfo: '仅传行动方己方手牌 + 双方公开场面；对手手牌/牌库仅张数，对手奥秘仅数量，不输出 cardId；不传 truth。',
    pool: '原版 11 职业；牌组集合见 decks。',
    determinism: '双向换边、固定 seed start；Wilson 95% CI。',
  },
  decks: decks.split(','),
  matchups: results.map((r) => ({
    ourPolicy: r.ourPolicy,
    opponent: r.opponent,
    games: r.games,
    wins: r.wins,
    losses: r.losses,
    draws: r.draws,
    winrate: r.winrate,
    ci95: { lower: r.ci95Lower, upper: r.ci95Upper },
    avgTurns: r.avgTurns,
    avgDecisionMs: r.avgDecisionMs,
    failures: r.failures,
    wallSeconds: r.wallSeconds,
    model: r.model || null,
    source: `training/v71/hsbench/${r.ourPolicy === 'model' ? 'hsbench-model-' : 'hsbench-'}${r.opponent}.json`,
  })),
};

const outPath = path.join(OUT_DIR, 'model-baseline.json');
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`[saved] ${path.relative(ROOT, outPath)}`);
