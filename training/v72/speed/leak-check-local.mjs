// 仅对独立 obs-check 目录复现 v71-solo-observe-check.mjs 的泄漏规则（不读正式 deck-obs）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(__dirname, 'equiv', 'obs-check');
const HIDDEN_KEYS = new Set(['opponentDeck','opponentHand','opponentDeckRemaining','opponentPlayed','deckList','deckRemaining','secretIds','secrets','truth','opponentTruth','hidden']);
const leaks = [];
let checked = 0, bytes = 0;
function walk(obj, onKey, prefix = '') {
  if (obj == null || typeof obj !== 'object') return;
  if (Array.isArray(obj)) { obj.forEach((v, i) => walk(v, onKey, `${prefix}[${i}]`)); return; }
  for (const [k, v] of Object.entries(obj)) {
    onKey(k, prefix ? `${prefix}.${k}` : k, v);
    walk(v, onKey, prefix ? `${prefix}.${k}` : k);
  }
}
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.jsonl'))) {
  const text = fs.readFileSync(path.join(dir, f), 'utf8');
  bytes += Buffer.byteLength(text);
  for (const line of text.trim().split('\n').filter(Boolean)) {
    let rec;
    try { rec = JSON.parse(line); } catch (e) { leaks.push(`${f}: JSON 失败 ${e.message}`); continue; }
    for (const k of ['truth','opponentTruth','hidden']) if (k in rec) leaks.push(`${f}: 顶层隐藏字段 ${k}`);
    const obs = rec.obs;
    if (!obs || !obs.self || !obs.opponent) { leaks.push(`${f}: obs 缺 self/opponent`); checked++; continue; }
    const opp = obs.opponent;
    if (Array.isArray(opp.hand) && opp.hand.length > 0) leaks.push(`${f}: opponent.hand 泄漏`);
    if (!Number.isInteger(opp.handCount)) leaks.push(`${f}: handCount 非整数`);
    if (!Number.isInteger(opp.deckCount)) leaks.push(`${f}: deckCount 非整数`);
    if (!Number.isInteger(opp.secretCount)) leaks.push(`${f}: secretCount 非整数`);
    walk(obs, (key, p) => {
      if (!HIDDEN_KEYS.has(key)) return;
      if (key === 'hand' && p.startsWith('self.')) return;
      leaks.push(`${f}: obs 隐藏字段 ${p}`);
    });
    if (Array.isArray(opp.secrets)) leaks.push(`${f}: opponent.secrets 泄漏`);
    if (Array.isArray(opp.secretIds)) leaks.push(`${f}: opponent.secretIds 泄漏`);
    checked++;
  }
}
console.log(JSON.stringify({ stream: 'training/v72/speed/equiv/obs-check', lines: checked, bytes, leaks: leaks.length }));
if (leaks.length) { console.error(leaks.slice(0, 50).join('\n')); process.exit(1); }
console.log(`独立观测掩码校验通过：${checked} 条，0 泄漏（${(bytes/1024).toFixed(1)} KiB）。`);
