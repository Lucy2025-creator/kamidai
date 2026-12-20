// KAMIDAI v7.3 · SoloStone 100M 公开观测回流（只读，不写 SoloStone 目录，不读 truth）
//
// 职责：
//   · 流式读取 training/v71/solo/obs-stream 公开观测，统计实际消费样本量（局/决策/分片）。
//   · 泄露检查：obs 记录不得携带 truth；对手侧不得出现手牌牌库 cardId（只允许张数/明面场面）。
//   · 把公开观测转成公开描述子（不含任何隐藏信息），落盘为离线表示/价值先验缓存（可选 --cache）。
//
// 重要口径（如实记录，见 docs/v73-training-upgrade.md）：
//   持久化的 SoloStone 样本只有公开观测：逐决策记录不含所选动作，逐局胜负未落盘（仅批次聚合
//   winner1/2/draw 在 worker-*.json）。因此本脚本不从 SoloStone 派生策略 visit 标签或价值胜负标签；
//   回流仅用于：真实引擎局面分布校准、特征统计、后续离线表示预训练。价值/策略监督标签来自 JS 自对弈。
//
// 用法：
//   node scripts/v73-solo-feedback.mjs --sample 200000 --out training/v73/train/solo-feedback.json
//   node scripts/v73-solo-feedback.mjs --cache training/v73/train/solo-obs-cache.jsonl
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 兼容现有 v71 公开观测流；B3 新 schema（含所选动作 + 逐局胜负/平局/回合数/职业/牌组id，truth 分离）
// 落盘到 v73/solo/obs-stream 后自动被同一读取器消费，无需改训练管线。
const OBS_DIRS = [
  path.join(ROOT, 'training', 'v71', 'solo', 'obs-stream'),
  path.join(ROOT, 'training', 'v73', 'solo', 'obs-stream'),
];

// 新 schema 字段探测（动作 / 结果 / 牌组 / 回合数 / 职业）。
const ACTION_KEYS = ['actionIndex', 'chosenAction', 'action', 'decision', 'chosen', 'move'];
const OUTCOME_KEYS = ['winner', 'winnerSide', 'result', 'outcome', 'y', 'label', 'winLoss'];
const DECK_KEYS = ['deckId', 'ourDeckId', 'oppDeck', 'oppDeckId', 'deck'];
const TURN_KEYS = ['turn', 'turnCount', 'moves', 'turns'];
const CLASS_KEYS = ['heroClass', 'class', 'hero', 'ourClass', 'oppClass'];

function pickKey(rec, keys) {
  for (const k of keys) if (rec[k] !== undefined && rec[k] !== null) return k;
  return null;
}

function parseArgs(a) { const o = {}; for (let i = 2; i < a.length; i++) { const k = a[i]; if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v)); } } return o; }
const ARGS = parseArgs(process.argv);
const SAMPLE = Number(ARGS.sample || 200000);
const OUT = path.resolve(ROOT, ARGS.out || 'training/v73/train/solo-feedback.json');
const CACHE = ARGS.cache ? path.resolve(ROOT, ARGS.cache) : null;

// 对手侧禁止出现的隐藏字段（cardId 级别）。
const FORBIDDEN_OPP_KEYS = ['hand', 'deck', 'handCards', 'deckCards', 'secretCards'];

function boardDesc(b) {
  const arr = Array.isArray(b) ? b : [];
  let atk = 0, hp = 0, count = 0;
  for (const u of arr || []) { atk += u.atk || 0; hp += u.hp || 0; count++; }
  return { atk, hp, count };
}

// 公开观测 → 公开描述子（只含 self/opp 明面数值；不含任何 cardId 决策标签）。
function obsToDesc(rec) {
  const o = rec.obs || {};
  const self = o.self || {}, opp = o.opponent || {};
  const sb = boardDesc(self.board), ob = boardDesc(opp.board);
  return {
    gameId: rec.gameId, turn: rec.turn, side: rec.playerSide,
    self: {
      heroClass: self.heroClass, hp: self.hp, armor: self.armor, mana: self.mana, baseMana: self.baseMana,
      handCount: self.handCount, deckCount: self.deckCount, secretCount: self.secretCount,
      boardAtk: sb.atk, boardHp: sb.hp, boardCount: sb.count,
      played: (self.played || []).length,
    },
    opp: {
      heroClass: opp.heroClass, hp: opp.hp, armor: opp.armor, mana: opp.mana, baseMana: opp.baseMana,
      handCount: opp.handCount, deckCount: opp.deckCount, secretCount: opp.secretCount,
      boardAtk: ob.atk, boardHp: ob.hp, boardCount: ob.count,
      played: (opp.played || []).length,
    },
  };
}

function leakCheck(rec) {
  const issues = [];
  if (rec.truth !== undefined && rec.truth !== null) issues.push('record carries truth field');
  const opp = rec.obs?.opponent || {};
  for (const k of FORBIDDEN_OPP_KEYS) {
    if (Array.isArray(opp[k]) && opp[k].length) issues.push(`opponent exposes hidden field: ${k}`);
  }
  // opp.hand 若为对象数组，必须只含公开字段（理论上不出现）；出现即记问题。
  if (Array.isArray(opp.hand) && opp.hand.some((c) => c && c.cardId)) issues.push('opponent hand cardIds visible');
  return issues;
}

const GAMES_DIRS = [
  path.join(ROOT, 'training', 'v71', 'solo', 'games'),
  path.join(ROOT, 'training', 'v73', 'solo', 'games'),
];

const shards = [];
for (const dir of OBS_DIRS) {
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) shards.push({ dir, file: f, fp: path.join(dir, f) });
}
const gameFiles = [];
for (const dir of GAMES_DIRS) {
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) gameFiles.push(path.join(dir, f));
}
let totalLines = 0, parsed = 0, games = new Set(), leakIssues = [];
let supAction = 0, supOutcome = 0, supReady = 0, supDeck = 0, supTurn = 0, gameRows = 0;
let sum = null, sumSq = null, featN = 0;
const descKeys = ['hp', 'armor', 'mana', 'handCount', 'deckCount', 'boardAtk', 'boardHp', 'boardCount', 'played'];
const cacheFd = CACHE ? fs.openSync(CACHE, 'w') : null;

function accum(desc) {
  if (!sum) { sum = { self: {}, opp: {} }; sumSq = { self: {}, opp: {} }; }
  for (const side of ['self', 'opp']) {
    for (const k of descKeys) {
      sum[side][k] = (sum[side][k] || 0) + desc[side][k];
      sumSq[side][k] = (sumSq[side][k] || 0) + desc[side][k] * desc[side][k];
    }
  }
  featN++;
}

for (const sh of shards) {
  const lines = fs.readFileSync(sh.fp, 'utf8').trim().split('\n').filter(Boolean);
  totalLines += lines.length;
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const issues = leakCheck(rec);
    if (issues.length) leakIssues.push({ dir: sh.dir, file: sh.file, gameId: rec.gameId, issues });
    const aK = pickKey(rec, ACTION_KEYS);
    const oK = pickKey(rec, OUTCOME_KEYS);
    const dK = pickKey(rec, DECK_KEYS);
    const tK = pickKey(rec, TURN_KEYS);
    if (aK) supAction++;
    if (oK) supOutcome++;
    if (dK) supDeck++;
    if (tK) supTurn++;
    if (aK && oK) supReady++;
    if (parsed >= SAMPLE) continue; // 仅抽样做特征统计；计数仍按全量 totalLines
    parsed++;
    games.add(rec.gameId);
    const desc = obsToDesc(rec);
    accum(desc);
    if (cacheFd) fs.writeFileSync(cacheFd, JSON.stringify(desc) + '\n');
  }
}
if (cacheFd) fs.closeSync(cacheFd);

// 逐局结果行（新 schema games/*.jsonl）：统计局数与胜负分布，供离线价值监督对齐。
const outcomeCount = { win: 0, loss: 0, draw: 0, unknown: 0 };
for (const fp of gameFiles) {
  const lines = fs.readFileSync(fp, 'utf8').trim().split('\n').filter(Boolean);
  for (const line of lines) {
    let rec; try { rec = JSON.parse(line); } catch { continue; }
    gameRows++; games.add(rec.gameId);
    const w = rec.winner ?? rec.winnerSide;
    if (w === 1 || w === 'player' || w === 'win') outcomeCount.win++;
    else if (w === 2 || w === 'opponent' || w === 'loss') outcomeCount.loss++;
    else if (w === 0 || w === 'draw') outcomeCount.draw++;
    else outcomeCount.unknown++;
  }
}

const mean = {}, std = {};
for (const side of ['self', 'opp']) {
  mean[side] = {}; std[side] = {};
  for (const k of descKeys) {
    const m = featN ? sum[side][k] / featN : 0;
    const v = featN ? Math.max(0, sumSq[side][k] / featN - m * m) : 0;
    mean[side][k] = +m.toFixed(4); std[side][k] = +Math.sqrt(v).toFixed(4);
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  source: 'training/v71/solo/obs-stream 与 training/v73/solo/obs-stream（SoloStone/HsSim/SabberStoneCore 隐藏信息，公开观测）',
  sourceDirs: OBS_DIRS,
  readOnly: true,
  consumed: {
    shards: shards.length,
    records: totalLines,
    parsedForStats: parsed,
    distinctGames: games.size,
    sampleCap: SAMPLE,
  },
  supervisionSchema: {
    // 新 schema（B3 落盘后）：动作 + 结果齐备的记录可做离线价值/策略监督。
    recordsWithAction: supAction,
    recordsWithOutcome: supOutcome,
    recordsWithDeckId: supDeck,
    recordsWithTurn: supTurn,
    supervisionReady: supReady,
    gameResultRows: gameRows,
    outcomeCount,
    actionKeys: ACTION_KEYS,
    outcomeKeys: OUTCOME_KEYS,
    note: '当前持久化记录多为公开观测、未带所选动作与逐局胜负；supervisionReady=0 表示离线监督标签尚不可派生，价值/策略监督仍由 JS 自对弈提供。B3 新 schema（actionIndex/legalActions/chosenAction + games/ 结果行）落盘后，本读取器自动计入并按 gameId 对齐。',
  },
  leakCheck: {
    clean: leakIssues.length === 0,
    issues: leakIssues.slice(0, 20),
    note: 'truth 已由 persist 管线剥离；对手侧仅张数与明面场面，不出现手牌/牌库 cardId。',
  },
  featureStats: { mean, std, keys: descKeys },
  caveats: [
    '持久化样本为公开观测：逐决策记录不含所选动作；逐局胜负未落盘（worker-*.json 仅有批次聚合 winner1/2/draw）。',
    '因此不从 SoloStone 派生策略 visit 软标签或价值胜负标签；回流仅用于真实引擎局面分布校准/特征统计/后续离线表示预训练。',
    '价值与策略监督标签来自 JS 引擎自对弈（训练管线 scripts/v73-rl-train.mjs）。',
  ],
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(`[solo-feedback] shards=${shards.length} records=${totalLines} parsed=${parsed} games=${games.size} leakClean=${report.leakCheck.clean}`);
console.log(`[solo-feedback] saved ${path.relative(ROOT, OUT)}`);
