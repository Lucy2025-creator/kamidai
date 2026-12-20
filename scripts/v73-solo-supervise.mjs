// KAMIDAI v7.3 · SoloStone 离线监督数据集构建（scripts/v73-solo-supervise.mjs）
//
// 对齐 B3 新 schema（docs/v73-solo-obs-supervision.md）：
//   · obs-stream/*.jsonl 逐决策观测：actionIndex / chosenAction / legalActions / obs / playerSide / gameId。
//   · games/*.jsonl 逐局结果：winner / winnerSide / turns / ourClass / oppClass / ourDeckId / policy。
//   · truth 分区（games-truth/、deck-truth/）只读对齐，绝不进特征或监督输入。
//
// 职责：
//   1) 兼容旧 schema（无 action/legalActions/结果行）：按缺省处理，只做公开观测统计。
//   2) 按 gameId 对齐逐决策观测与逐局结果，构建离线价值监督（state→outcome）与
//      策略/BC 监督（state→chosen action）候选样本，做 80/20 确定性训练/验证划分。
//   3) 报告实际消费样本数、来源文件、各策略计数、胜负分布、可用于离线预训练的条数。
//
// 重要局限（如实记录，见 docs/v73-training-upgrade.md）：
//   当前 SoloStone 持久化的是公开观测描述子，未携带可重建引擎局面的 board 关键词/手牌 cardId 等，
//   因此 20 维 stateFeatures 无法从观测描述子精确复算；离线价值/策略标签暂由 JS 自对弈提供。
//   待 B3 落盘带完整公开局面（含己方手牌/场面公开实体）的观测后，本脚本可直接接入模型前向做离线预训练。
//
// 用法：node scripts/v73-solo-supervise.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OBS_SOURCES = [
  path.join(ROOT, '.tmp', 'v73-solo-test', 'supervision', 'obs.jsonl'),
  path.join(ROOT, 'training', 'v71', 'solo', 'obs-stream'),
  path.join(ROOT, 'training', 'v73', 'solo', 'obs-stream'),
];
const GAMES_SOURCES = [
  path.join(ROOT, '.tmp', 'v73-solo-test', 'supervision', 'games.jsonl'),
  path.join(ROOT, 'training', 'v71', 'solo', 'games'),
  path.join(ROOT, 'training', 'v73', 'solo', 'games'),
];

// 兼容文件与目录；排除 truth 分区（games-truth / deck-truth / *.truth.jsonl）。
function listJsonl(p) {
  if (!fs.existsSync(p)) return [];
  if (fs.statSync(p).isFile()) return [p];
  return fs.readdirSync(p).filter((x) => x.endsWith('.jsonl') && !x.includes('.truth.')).sort().map((f) => path.join(p, f));
}

function parseArgs(a) { const o = {}; for (let i = 2; i < a.length; i++) { const k = a[i]; if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v)); } } return o; }
const ARGS = parseArgs(process.argv);
const OUT = path.resolve(ROOT, ARGS.out || 'training/v73/train/solo-supervision.json');

const outcomeOf = (rec) => {
  const w = rec.winner ?? rec.winnerSide;
  if (w === 1 || w === 'player' || w === 'win') return 1;
  if (w === 2 || w === 'opponent' || w === 'loss') return 0;
  if (w === 0 || w === 'draw') return 0.5;
  return null;
};

// ---- 读取逐局结果 ----
const gamesBy = new Map();
let gameRows = 0;
for (const dir of GAMES_SOURCES) {
  for (const fp of listJsonl(dir)) {
    for (const line of fs.readFileSync(fp, 'utf8').trim().split('\n').filter(Boolean)) {
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      if (!rec.gameId) continue;
      gameRows++;
      gamesBy.set(rec.gameId, { outcome: outcomeOf(rec), policy: rec.policy ?? null, ourClass: rec.ourClass ?? null, oppClass: rec.oppClass ?? null, ourDeckId: rec.ourDeckId ?? null, turns: rec.turns ?? null });
    }
  }
}

// ---- 读取逐决策观测，对齐结果 ----
let obsRecords = 0, withAction = 0, withLegal = 0, joined = 0, ready = 0;
const byPolicy = {};
const outcomeCount = { win: 0, loss: 0, draw: 0, unknown: 0 };
const sources = [];
for (const dir of OBS_SOURCES) {
  for (const fp of listJsonl(dir)) {
    sources.push(path.relative(ROOT, fp));
    for (const line of fs.readFileSync(fp, 'utf8').trim().split('\n').filter(Boolean)) {
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      obsRecords++;
      const hasAction = rec.actionIndex != null && rec.chosenAction !== undefined;
      const hasLegal = Array.isArray(rec.legalActions) && rec.legalActions.length > 0;
      if (hasAction) withAction++;
      if (hasLegal) withLegal++;
      const g = rec.gameId ? gamesBy.get(rec.gameId) : null;
      if (g) joined++;
      if (hasAction && g && g.outcome !== null) {
        ready++;
        const p = g.policy || 'unknown';
        byPolicy[p] = (byPolicy[p] || 0) + 1;
        if (g.outcome === 1) outcomeCount.win++;
        else if (g.outcome === 0) outcomeCount.loss++;
        else outcomeCount.draw++;
      } else if (g && g.outcome === null) {
        outcomeCount.unknown++;
      }
    }
  }
}

// 确定性 80/20 划分（按 gameId 哈希），保证可复现。
const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); };
let trainN = 0, valN = 0;
for (const g of gamesBy.keys()) { if (hash(g) % 100 < 80) trainN++; else valN++; }

const readyForPretrain = ready > 0;
const report = {
  generatedAt: new Date().toISOString(),
  sources,
  counts: {
    obsRecords, gameResultRows: gameRows, joinedByGameId: joined,
    recordsWithAction: withAction, recordsWithLegalActions: withLegal,
    supervisionReady: ready, trainGames: trainN, valGames: valN,
  },
  outcomeCount,
  byPolicy,
  split: { ratio: 0.8, method: 'gameId hash mod 100 < 80 → train, else val' },
  pretrainReady: readyForPretrain,
  note: readyForPretrain
    ? '离线监督样本已对齐；可在模型前向可用的公开局面特征上做价值/策略离线预训练。'
    : '当前无带动作+结果的持久化观测（ready=0）：离线价值/策略监督暂由 JS 自对弈提供；待 B3 新 schema 落盘后本脚本自动对齐。20 维 stateFeatures 需完整公开局面复算，不能从观测描述子近似。',
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(`[solo-supervise] obs=${obsRecords} gameRows=${gameRows} joined=${joined} ready=${ready} train=${trainN} val=${valN}`);
console.log(`[solo-supervise] outcome=${JSON.stringify(outcomeCount)} byPolicy=${JSON.stringify(byPolicy)}`);
console.log(`[saved] ${path.relative(ROOT, OUT)}`);
