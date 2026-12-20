// KAMIDAI v7.3 · 独立评测门禁（scripts/v73-eval-gate.mjs）
//
// 复用已验证的 scripts/v71-eval.mjs  worker 对局：每个对手 ≥1000 局、双向换边；
// 对 v6.5 部署权重做配对检验（McNemar + 配对 bootstrap 95%CI）。
// 只有“全部对手分项过线 + CI 下界 >0.50 + 对 v6.5 ≥0.55 且 CI 下界 >0.50”才 deployReady=true。
// 不修改 src/v5/expert-weights.js；不替换部署权重。
//
// 用法：
//   node scripts/v73-eval-gate.mjs --model training/v73/train/candidate.json --games 1000
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;

function parseArgs(a) { const o = {}; for (let i = 2; i < a.length; i++) { const k = a[i]; if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = (v === undefined || v.startsWith('--')) ? true : (isNaN(Number(v)) ? v : Number(v)); } } return o; }
const ARGS = parseArgs(process.argv);
const MODEL = path.resolve(ROOT, ARGS.model || 'training/v73/train/candidate.json');
const TAG = ARGS.tag || 'v73-gate';
const DECKS = ARGS.decks || 'training/v73/train/fixed-decks.json';
const GAMES = Math.max(2, Number(ARGS.games || 2000));
const OUT_DIR = path.join(ROOT, 'training/v73/train/eval');
fs.mkdirSync(OUT_DIR, { recursive: true });

// v6.5 部署权重参考（只读派生，不回写 expert-weights.js）
const v65Path = path.join(ROOT, 'training/v73/train/v65-deployed.json');
if (!fs.existsSync(v65Path)) {
  const dep = await import(pathToFileURL(path.join(ROOT, 'src/v5/expert-weights.js')).href);
  const m = dep.EXPERT_MODEL || dep.default?.EXPERT_MODEL || dep;
  fs.writeFileSync(v65Path, JSON.stringify({ vModel: { bias: m.bias, w: m.w } }, null, 2));
}

const BOTS = ['random', 'greedy', 'score', 'mcts'];
// 硬门槛：greedy/random/mcts ≥99%（CI 下界也 ≥99%）；score 与外部 AI 另算。
const THRESH = { random: 0.99, greedy: 0.99, score: 0.50, mcts: 0.99 };
const PREV_THRESH = 0.55;
const HARD_GATE = new Set(['random', 'greedy', 'mcts']);

function runEval(opponent, outTag, prevModel) {
  // v71-eval 的 --opponent 只接受 BOT_POLICIES；上一代/部署权重对照由内部 prev 分支在传入 --prev-model 后额外产出。
  const evalOpp = prevModel ? 'score' : opponent;
  const jsonPath = path.join(ROOT, 'training/v71/eval', `${outTag}.json`);
  if (fs.existsSync(jsonPath)) {
    const cached = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (cached.model && path.resolve(ROOT, cached.model) === MODEL) return cached;
  }
  const args = [path.join(ROOT, 'scripts/v71-eval.mjs'), '--model', MODEL, '--games', String(GAMES), '--opponent', evalOpp, '--policy', 'auto', '--save-games', '--out', outTag];
  if (DECKS) args.push('--decks', DECKS);
  if (prevModel) args.push('--prev-model', prevModel);
  const r = spawnSync(NODE, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`eval ${opponent} 失败: ${r.stderr || r.stdout}`);
  return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
}

// ---- 配对统计（基于 gamesDetail：[pair, ourSide, result, winner, turns]）----
function pairedStats(detail) {
  // 按 pair 聚合：pair 内两局（换边）
  const byPair = new Map();
  for (const d of detail) {
    const pair = d[0];
    if (!byPair.has(pair)) byPair.set(pair, []);
    byPair.get(pair).push(d[2]); // result 1/0.5/0
  }
  const pairVals = [];
  let candPairWin = 0, prevPairWin = 0, split = 0;
  for (const [, vals] of byPair) {
    const avg = vals.reduce((s, x) => s + x, 0) / vals.length;
    pairVals.push(avg);
    if (avg > 0.75) candPairWin++;
    else if (avg < 0.25) prevPairWin++;
    else split++;
  }
  const n = pairVals.length;
  const wr = n ? pairVals.reduce((s, x) => s + x, 0) / n : 0;
  // 配对 bootstrap 95% CI
  const rng = (seed) => { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const R = rng(20261220);
  const B = 2000;
  const boots = [];
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += pairVals[Math.floor(R() * n)];
    boots.push(s / n);
  }
  boots.sort((a, b) => a - b);
  const ci = { lower: +boots[Math.floor(0.025 * B)].toFixed(4), upper: +boots[Math.floor(0.975 * B)].toFixed(4) };
  // McNemar（配对二分类， discordant pairs）
  const disc = candPairWin + prevPairWin;
  let mcnemarP = 1;
  if (disc > 0) {
    // 精确二项双侧 p（min(k, n-k) 尾）
    const k = Math.min(candPairWin, prevPairWin);
    const bin = (nn, kk) => { let v = 1; for (let i = 0; i < kk; i++) v *= (nn - i) / (i + 1); return v; };
    let tail = 0;
    for (let i = 0; i <= k; i++) tail += bin(disc, i) / 2 ** disc;
    mcnemarP = Math.min(1, 2 * tail);
  }
  return { pairs: n, pairWin: candPairWin, pairLoss: prevPairWin, split, winrate: +wr.toFixed(4), pairedCI95: ci, mcnemarP: +mcnemarP.toFixed(5) };
}

const results = [];
for (const bot of BOTS) {
  console.log(`\n=== 门禁评测 vs ${bot}：${GAMES} 局 ===`);
  const sum = runEval(bot, `${TAG}-${bot}`, null);
  const r = sum.results.find((x) => x.name === bot) || sum.results[0];
  const ps = r.gamesDetail ? pairedStats(r.gamesDetail) : null;
  results.push({ name: bot, kind: 'bot', games: r.games, wins: r.wins, losses: r.losses, draws: r.draws, winrate: r.winrate, ci95: r.ci95, paired: ps, threshold: THRESH[bot] });
}

console.log(`\n=== 门禁评测 候选 vs v6.5 部署权重：${GAMES} 局 ===`);
const prevSum = runEval('prev-model', `${TAG}-prev`, v65Path);
const prev = prevSum.results.find((x) => x.kind === 'prev') || prevSum.results[0];
const prevPs = prev.gamesDetail ? pairedStats(prev.gamesDetail) : null;
results.push({ name: 'prev-model(v6.5)', kind: 'prev', games: prev.games, wins: prev.wins, losses: prev.losses, draws: prev.draws, winrate: prev.winrate, ci95: prev.ci95, paired: prevPs, threshold: PREV_THRESH });

// ---- 门禁判定 ----
const checks = results.map((r) => {
  const gamesOk = r.games >= GAMES;
  const ciFloor = HARD_GATE.has(r.name) ? 0.99 : 0.50;
  const ciOk = r.ci95.lower > ciFloor;
  const wrOk = r.winrate >= r.threshold;
  const pass = gamesOk && ciOk && wrOk;
  return { name: r.name, kind: r.kind, pass, games: r.games, winrate: r.winrate, ci95: r.ci95, threshold: r.threshold, ciFloor,
    reason: pass ? `对局 ${r.games}≥${GAMES}；CI下界 ${r.ci95.lower}>${ciFloor}；胜率 ${r.winrate}≥${r.threshold}`
      : `未过线：对局 ${r.games}（需≥${GAMES}）；CI下界 ${r.ci95.lower}（需>${ciFloor}）；胜率 ${r.winrate}（需≥${r.threshold}）` };
});
const deployReady = checks.every((c) => c.pass);

const gate = {
  schema: 1, generatedAt: new Date().toISOString(),
  model: path.relative(ROOT, MODEL),
  decks: path.relative(ROOT, DECKS),
  gamesPerOpponent: GAMES,
  protocol: '隐藏信息；双向换边；候选动作由 MLP 策略头 argmax；v6.5 对照为部署启发式+20维 LR。',
  results, checks, deployReady,
  note: 'Wilson CI 以局为单位（平局 0.5）；配对统计按 pair 聚合 + McNemar + 配对 bootstrap。JS 引擎非 SoloStone 真实规则，最终 HsBench 由 Organizer 复核。',
};
const gatePath = path.join(OUT_DIR, `${TAG}-gate.json`);
fs.writeFileSync(gatePath, JSON.stringify(gate, null, 2));
console.log('\n===== 门禁汇总 =====');
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.name}: wr=${c.winrate} CI=[${c.ci95.lower}, ${c.ci95.upper}] 阈值=${c.threshold}`);
console.log(`\ndeployReady = ${deployReady}`);
console.log(`[saved] ${gatePath}`);
