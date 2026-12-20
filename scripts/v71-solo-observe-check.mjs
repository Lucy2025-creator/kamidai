// KAMIDAI v7.1 · SoloStone 训练流公开观测掩码泄漏校验
//
// 扫描 training/v71/solo/obs-stream/ 下全部观测分片：
//   · 不得出现 truth / opponentTruth / hidden 等隐藏整包字段；
//   · 对手手牌/牌库仅张数，绝不允许 hand 数组/牌库列表；
//   · 对手奥秘仅数量，不输出 cardId 列表；
//   · 己方 hand 为公开信息，放行。
//
// 用法：node scripts/v71-solo-observe-check.mjs [目录或文件]
// 退出码：0 = 通过；1 = 发现泄漏/结构违规。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOLO_DIR = path.join(ROOT, 'training', 'v71', 'solo');
const target = process.argv[2] || path.join(SOLO_DIR, 'obs-stream');

function collectFiles(dir) {
  if (fs.statSync(dir).isFile()) return [dir];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => path.join(dir, f));
}

const files = collectFiles(target);

// 牌组理解公开摘要（deck-obs.jsonl）：不含真值牌库；真值单列在 deck-truth/（豁免扫描）。
const deckObsPath = path.join(SOLO_DIR, 'deck-obs.jsonl');
const deckFiles = fs.existsSync(deckObsPath) ? [deckObsPath] : [];

const HIDDEN_KEYS = new Set([
  'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed',
  'deckList', 'deckRemaining', 'secretIds', 'secrets', 'truth', 'opponentTruth', 'hidden',
]);

// deck-obs 允许的公开字段。
const DECK_ALLOWED = new Set(['gameId', 'heroId', 'opponentHeroId', 'opponentPlayed', 'turns']);
const DECK_TRUTH_KEYS = new Set(['truthOppDeck', 'truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining']);

function walk(obj, onKey, prefix = '') {
  if (obj == null || typeof obj !== 'object') return;
  if (Array.isArray(obj)) { obj.forEach((v, i) => walk(v, onKey, `${prefix}[${i}]`)); return; }
  for (const [k, v] of Object.entries(obj)) {
    onKey(k, prefix ? `${prefix}.${k}` : k, v);
    walk(v, onKey, prefix ? `${prefix}.${k}` : k);
  }
}

const leaks = [];
let checked = 0;
let bytes = 0;

function checkDeckFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  bytes += Buffer.byteLength(text);
  const lines = text.trim().split('\n').filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    let rec;
    try { rec = JSON.parse(lines[i]); } catch (e) { leaks.push(`${path.basename(file)}:${i}: JSON 解析失败: ${e.message}`); continue; }
    for (const k of Object.keys(rec)) {
      if (DECK_TRUTH_KEYS.has(k)) leaks.push(`${path.basename(file)}:${i}: deck-obs 出现真值字段 ${k}`);
      if (!DECK_ALLOWED.has(k)) leaks.push(`${path.basename(file)}:${i}: deck-obs 出现非允许字段 ${k}`);
    }
    if (!Array.isArray(rec.opponentPlayed)) leaks.push(`${path.basename(file)}:${i}: opponentPlayed 非数组`);
    checked++;
  }
}

for (const file of deckFiles) checkDeckFile(file);

for (const file of files) {
  if (path.basename(file) === 'deck-obs.jsonl') continue;
  const text = fs.readFileSync(file, 'utf8');
  bytes += Buffer.byteLength(text);
  const lines = text.trim().split('\n').filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    let rec;
    try { rec = JSON.parse(lines[i]); } catch (e) { leaks.push(`${path.basename(file)}:${i}: JSON 解析失败: ${e.message}`); continue; }

    // 1) 顶层隐藏整包。
    for (const k of ['truth', 'opponentTruth', 'hidden']) {
      if (k in rec) leaks.push(`${path.basename(file)}:${i}: 顶层出现隐藏字段 ${k}`);
    }

    const obs = rec.obs;
    if (!obs || !obs.self || !obs.opponent) { leaks.push(`${path.basename(file)}:${i}: obs 缺少 self/opponent`); continue; }
    const opp = obs.opponent;

    // 2) 对手手牌：只能有 handCount 整数。
    if (Array.isArray(opp.hand) && opp.hand.length > 0) leaks.push(`${path.basename(file)}:${i}: opponent.hand 泄漏（${opp.hand.length} 张）`);
    if (!Number.isInteger(opp.handCount)) leaks.push(`${path.basename(file)}:${i}: opponent.handCount 非整数`);
    if (!Number.isInteger(opp.deckCount)) leaks.push(`${path.basename(file)}:${i}: opponent.deckCount 非整数`);
    if (!Number.isInteger(opp.secretCount)) leaks.push(`${path.basename(file)}:${i}: opponent.secretCount 非整数`);

    // 3) 遍历 obs，禁止隐藏字段名（己方 self.hand 放行）。
    walk(obs, (key, p) => {
      if (!HIDDEN_KEYS.has(key)) return;
      if (key === 'hand' && p.startsWith('self.')) return;
      leaks.push(`${path.basename(file)}:${i}: obs 出现隐藏字段 ${p}`);
    });

    // 4) 对手奥秘不得给 cardId 列表。
    if (Array.isArray(opp.secrets)) leaks.push(`${path.basename(file)}:${i}: opponent.secrets 数组泄漏奥秘 cardId`);
    if (Array.isArray(opp.secretIds)) leaks.push(`${path.basename(file)}:${i}: opponent.secretIds 泄漏`);

    checked++;
  }
}

const stats = {
  stream: path.relative(ROOT, target).split(path.sep).join('/'),
  shards: files.length,
  lines: checked,
  bytes,
  leaks: leaks.length,
};

if (leaks.length > 0) {
  console.error('掩码校验失败：');
  for (const l of leaks.slice(0, 50)) console.error(' - ' + l);
  if (leaks.length > 50) console.error(` …其余 ${leaks.length - 50} 条省略`);
  console.error(JSON.stringify(stats));
  process.exit(1);
}

console.log(`掩码校验通过：${checked} 条观测，${files.length} 个分片，0 处泄漏（${(bytes / 1024).toFixed(1)} KiB）。`);
console.log(JSON.stringify(stats));
