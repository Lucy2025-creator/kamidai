// KAMIDAI v67 · SoloStone 隐藏信息掩码泄漏校验
//
// 校验 obs JSONL：公开观测中不得出现对手手牌/牌库内容、对手奥秘 cardId 等隐藏信息。
// truth 字段独立存放，仅供评测；本脚本同时确认 obs 未夹带 truth-only 字段。
//
// 用法：
//   node scripts/v67-ss-hidden-check.mjs [obs.jsonl]
// 退出码：0 = 全部通过；1 = 发现泄漏/结构违规。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const obsPath = process.argv[2] || path.join(ROOT, 'training', 'v67', 'ss-hidden-obs.jsonl');

if (!fs.existsSync(obsPath)) {
  console.error(`obs 文件不存在: ${obsPath}`);
  process.exit(1);
}

const lines = fs.readFileSync(obsPath, 'utf8').trim().split('\n').filter(Boolean);
const leaks = [];

// obs 中禁止出现的 truth-only / 隐藏字段名。
const HIDDEN_KEYS = new Set([
  'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed',
  'deckList', 'deckRemaining', 'secretIds', 'secrets', 'hand',
]);

function walk(obj, onKey, prefix = '') {
  if (obj == null || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => walk(v, onKey, `${prefix}[${i}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    onKey(k, prefix ? `${prefix}.${k}` : k, v);
    walk(v, onKey, prefix ? `${prefix}.${k}` : k);
  }
}

let checked = 0;
for (let i = 0; i < lines.length; i++) {
  let rec;
  try { rec = JSON.parse(lines[i]); } catch (e) { leaks.push(`line ${i}: JSON 解析失败: ${e.message}`); continue; }
  const obs = rec.obs;
  const truth = rec.truth || {};
  if (!obs || !obs.self || !obs.opponent) { leaks.push(`line ${i}: obs 缺少 self/opponent`); continue; }
  const opp = obs.opponent;

  // 1) 对手手牌：只能有 handCount 数值，绝不允许 hand 数组/列表。
  if (Array.isArray(opp.hand) && opp.hand.length > 0) {
    leaks.push(`line ${i}: opponent.hand 泄漏（${opp.hand.length} 张）`);
  }
  if (!Number.isInteger(opp.handCount)) leaks.push(`line ${i}: opponent.handCount 不是整数`);
  if (!Number.isInteger(opp.deckCount)) leaks.push(`line ${i}: opponent.deckCount 不是整数`);
  if (!Number.isInteger(opp.secretCount)) leaks.push(`line ${i}: opponent.secretCount 不是整数`);

  // 2) obs 任何层级不得出现隐藏/truth-only 字段名（己方 hand 除外，下面单独放行）。
  walk(obs, (key, p, value) => {
    if (!HIDDEN_KEYS.has(key)) return;
    // 己方（self）hand 是公开信息，允许；对手（opponent）hand 已在上面单独校验。
    if (key === 'hand' && p.startsWith('self.')) return;
    leaks.push(`line ${i}: obs 出现隐藏字段 ${p}`);
  });

  // 3) 对手奥秘不得给出 cardId 列表；只允许 secretCount / secretsFired 计数。
  if (Array.isArray(opp.secrets)) leaks.push(`line ${i}: opponent.secrets 数组泄漏奥秘 cardId`);
  if (Array.isArray(opp.secretIds)) leaks.push(`line ${i}: opponent.secretIds 泄漏`);

  // 4) truth 中对手当前手牌不得出现在公开场面/已打出历史里（边缘回流情形除外时人工复核）。
  const publicIds = new Set([
    ...(opp.board || []).map((m) => m.id),
    ...(opp.played || []),
  ]);
  for (const id of truth.opponentHand || []) {
    if (publicIds.has(id)) leaks.push(`line ${i}: 对手手牌 ${id} 出现在公开场面/played`);
  }

  // 5) obs 不得夹带 truth 整包。
  if ('opponentDeck' in obs || 'opponentHand' in obs || 'opponentDeckRemaining' in obs) {
    leaks.push(`line ${i}: obs 夹带 truth-only 字段`);
  }
  checked++;
}

const stats = {
  obsFile: path.relative(ROOT, obsPath).split(path.sep).join('/'),
  lines: lines.length,
  checked,
  leaks: leaks.length,
};

if (leaks.length > 0) {
  console.error('掩码校验失败：');
  for (const l of leaks.slice(0, 50)) console.error(' - ' + l);
  if (leaks.length > 50) console.error(` …其余 ${leaks.length - 50} 条省略`);
  console.error(JSON.stringify(stats));
  process.exit(1);
}

console.log(`掩码校验通过：${checked} 条观测，0 处泄漏。`);
console.log(JSON.stringify(stats));
