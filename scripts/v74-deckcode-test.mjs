// KAMIDAI v7.4-D · 炉石标准卡组代码（deckstring）编解码回归测试
// ---------------------------------------------------------------------------
// 覆盖：
//   1. 多套真实公开卡组代码解码（职业 / 张数 / 数量 / 费用曲线 / 合法性 / 报告）
//   2. JS 解码 → 编码 round-trip（职业、格式、卡表 dbfId/数量一致）
//   3. Python CLI 交叉验证（decode 字段一致；encode 代码一致）
//   4. 脏输入清洗（注释行 / 中文卡组名 / 多行 / 代码块）
//   5. 错误输入校验（空串、非法 base64、截断代码）
//   6. 可选 Sideboard 备牌段 round-trip
//
// 真实代码来源：public/v5/hs/env.json（vicioussyndicate 数据挖掘报告）与
// public/v5/hs/pro-decks.json（2026 世锦赛四强牌表）；离线可用，不依赖网络。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { decodeDeckCode, encodeDeckCode, cleanDeckInput, deckCurve } from '../src/v5/deck-code.js';
import { DBF_TO_ID, ID_TO_DBF, HERO_DBF_TO_CLASS, HERO_CLASS_DEFAULT } from '../src/v5/hs-card-index.js';
import { HS_HERO_IDS } from '../src/v5/cards.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, '.tmp');
fs.mkdirSync(TMP, { recursive: true });

const PY_SCRIPT = path.join(ROOT, 'scripts', 'v74_deck_code.py');
const PY_ABS = 'C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe';
const PY = process.env.KAMIDAI_PYTHON || (fs.existsSync(PY_ABS) ? PY_ABS : 'python');

// 生成 dbfId ↔ 卡 ID / 英雄映射 JSON，供 Python CLI 离线查表
const MAP_PATH = path.join(TMP, 'v74-dbf-map.json');
fs.writeFileSync(MAP_PATH, JSON.stringify({
  dbfToId: DBF_TO_ID,
  idToDbf: ID_TO_DBF,
  heroDbfToClass: HERO_DBF_TO_CLASS,
  heroClassDefault: HERO_CLASS_DEFAULT,
}));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.error('  ✗ FAIL:', msg); } }
function eq(a, b, msg) { ok(a === b, `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`); }

// ---------------------------------------------------------------------------
// 载入真实公开卡组代码
// ---------------------------------------------------------------------------
const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));
const pro = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/pro-decks.json'), 'utf8'));

const all = [];
for (const d of env.decks) if (d.deckstring) all.push({ source: d.source || 'vicioussyndicate', name: d.name, heroId: d.heroId, code: d.deckstring });
for (const d of pro.decks) if (d.code) all.push({ source: d.source || 'pro', name: d.player, heroId: d.heroId, code: d.code });

// 选 5 套、覆盖尽量不同职业
const picked = [];
const seenHero = new Set();
for (const s of all) {
  if (!seenHero.has(s.heroId)) { seenHero.add(s.heroId); picked.push(s); }
  if (picked.length >= 5) break;
}
for (const s of all) {
  if (picked.length >= 5) break;
  if (!picked.includes(s)) picked.push(s);
}

console.log(`■ 载入真实公开卡组代码 ${all.length} 套（env ${env.decks.length} + pro ${pro.decks.length}），本次抽取 ${picked.length} 套`);

// ---------------------------------------------------------------------------
// Python CLI 交叉验证辅助
// ---------------------------------------------------------------------------
function pyDecode(code) {
  const res = execFileSync(PY, [PY_SCRIPT, 'decode', '--code', code, '--mapping', MAP_PATH], {
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  return JSON.parse(res);
}
function pyEncode(heroId, cards, sideboard, format) {
  const res = execFileSync(PY, [PY_SCRIPT, 'encode', '--hero-id', heroId, '--cards', JSON.stringify(cards), '--sideboard', JSON.stringify(sideboard), '--format', format, '--mapping', MAP_PATH], {
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  return JSON.parse(res);
}
function dbfCountMap(cards) {
  const m = new Map();
  for (const c of cards) m.set(c.dbfId, c.count);
  return [...m.entries()].sort((a, b) => a[0] - b[0]);
}

// ---------------------------------------------------------------------------
// 1. 真实卡组解码 + 2. JS round-trip + 3. Python 交叉验证
// ---------------------------------------------------------------------------
const reportSamples = [];
for (const s of picked) {
  console.log(`\n■ 样本：${s.name}（${s.heroId} · ${s.source}）`);
  let js;
  try {
    js = decodeDeckCode(s.code);
  } catch (e) {
    ok(false, `JS 解码失败 ${s.name}: ${e.message}`);
    continue;
  }

  // 字段 / 职业 / 张数 / 曲线 / 合法性 / 报告
  ok(js.code && /^AAE/.test(js.code), '代码可重新提取且以 AAE 开头');
  ok(HS_HERO_IDS.includes(js.heroId), `英雄职业可识别：${js.heroId}`);
  eq(js.format === 'standard' || js.format === 'wild', true, '格式为 standard/wild');
  ok(js.totalCards >= 20 && js.totalCards <= 40, `总张数在 20–40：${js.totalCards}`);
  eq(js.uniqueCards, js.cards.length, '唯一卡数与卡表条目一致');
  eq(js.curve.length, 11, '费用曲线长度 11（0–10 费）');
  eq(js.curve.reduce((a, b) => a + b, 0), js.totalCards, '曲线各费之和等于总张数');
  ok(js.avgCost >= 0 && js.avgCost <= 15, `平均费用合理：${js.avgCost}`);
  ok(js.legality && typeof js.legality.ok === 'boolean', '合法性校验结构存在');
  ok(js.report && Array.isArray(js.report.suggestions), '分析报告结构存在');
  ok(Array.isArray(js.unknown), '未知卡牌列表存在');
  for (const c of js.cards) {
    ok(c.cardId && c.name && Number.isInteger(c.count) && c.count >= 1 && c.count <= 2, `卡牌条目完整：${c.name} ×${c.count}`);
  }

  // JS round-trip：解码 → 编码 → 再解码
  const enc = encodeDeckCode(js.heroId, js.cardIds, { sideboard: js.sideboard.map((x) => x.cardId), format: js.format });
  ok(/^AAE/.test(enc.code), 'JS 重新编码生成 AAE 代码');
  const js2 = decodeDeckCode(enc.code);
  eq(js2.heroId, js.heroId, 'round-trip 职业一致');
  eq(js2.format, js.format, 'round-trip 格式一致');
  eq(js2.totalCards, js.totalCards, 'round-trip 总张数一致');
  const roundTripMap1 = new Map(js.cards.map((c) => [ID_TO_DBF[c.cardId], c.count]));
  const roundTripMap2 = new Map(js2.cards.map((c) => [ID_TO_DBF[c.cardId], c.count]));
  const roundTripSame = roundTripMap1.size === roundTripMap2.size &&
    [...roundTripMap1.entries()].every(([dbf, count]) => roundTripMap2.get(dbf) === count);
  ok(roundTripSame, 'round-trip 每一张 dbfId/数量一致');

  // Python decode 交叉验证
  let py;
  try {
    py = pyDecode(s.code);
  } catch (e) {
    ok(false, `Python 解码失败 ${s.name}: ${e.message}`);
    py = null;
  }
  if (py) {
    eq(py.version, js.version, 'Python/JS 版本号一致');
    eq(py.format, js.format, 'Python/JS 格式一致');
    eq((py.heroes || [])[0] ?? py.heroDbf, js.heroDbf, 'Python/JS 英雄 dbf 一致');
    const pyMap = dbfCountMap(py.cards);
    const jsMap = dbfCountMap(js.cards.map((c) => ({ dbfId: ID_TO_DBF[c.cardId], count: c.count })));
    eq(JSON.stringify(pyMap), JSON.stringify(jsMap), 'Python/JS 卡表 dbfId/数量一致');
    eq((py.unknown || []).length, js.unknown.length, 'Python/JS 未知卡数量一致');
  }

  // Python encode 交叉验证：从 JS 卡表编码，代码应与 JS 编码一致
  try {
    const pyEnc = pyEncode(js.heroId, js.cardIds, js.sideboard.map((x) => x.cardId), js.format);
    eq(pyEnc.code, enc.code, 'Python/JS 编码代码一致');
    eq(pyEnc.exported, enc.exported, 'Python/JS 导出张数一致');
  } catch (e) {
    ok(false, `Python 编码失败 ${s.name}: ${e.message}`);
  }

  reportSamples.push({
    name: s.name, source: s.source, heroId: js.heroId, format: js.format,
    totalCards: js.totalCards, uniqueCards: js.uniqueCards, avgCost: js.avgCost,
    curve: js.curve, legality: { ok: js.legality.ok, errors: js.legality.errors, warnings: js.legality.warnings },
    unknown: js.unknown,
    report: { verdict: js.report.verdict, suggestions: js.report.suggestions },
    code: js.code,
  });
}

// ---------------------------------------------------------------------------
// 4. 脏输入清洗：注释行 / 中文卡组名 / 多行 / 代码块 → 提取同一代码
// ---------------------------------------------------------------------------
console.log('\n■ 脏输入清洗');
{
  const sample = picked[0];
  const messy = [
    '# 这是注释行',
    '// 另一种注释',
    `我的牌组：${sample.name}`,
    '```',
    sample.code,
    '```',
  ].join('\n');
  eq(cleanDeckInput(messy), sample.code, '注释/卡组名/多行/代码块清洗后得到同一代码');
  eq(cleanDeckInput(`前缀文字 ${sample.code} 后缀文字`), sample.code, '行内前后文字不影响提取');
  const js = decodeDeckCode(messy);
  eq(js.code, sample.code, '脏文本直接解码成功');
}

// ---------------------------------------------------------------------------
// 5. 错误输入校验
// ---------------------------------------------------------------------------
console.log('\n■ 错误输入校验');
function expectThrow(label, text) {
  try { decodeDeckCode(text); ok(false, `${label} 应抛出错误`); }
  catch (e) { ok(true, `${label} 被拒绝：${e.message}`); }
}
expectThrow('空串', '');
expectThrow('纯空白', '   \n  \t ');
expectThrow('注释行加空白', '# 仅注释\n// 另注');
expectThrow('非法 base64', '!!!not-a-base64!!!@@@');
expectThrow('截断代码', picked[0].code.slice(0, picked[0].code.length - 6));
expectThrow('过短代码', 'AAE=');

// Python 侧错误输入返回非零 / ok:false
{
  let pyBad = false;
  try {
    execFileSync(PY, [PY_SCRIPT, 'decode', '--code', '!!!garbage!!!'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) { pyBad = true; }
  ok(pyBad, 'Python CLI 对非法代码返回错误状态');
}

// ---------------------------------------------------------------------------
// 6. Sideboard 备牌段 round-trip
// ---------------------------------------------------------------------------
console.log('\n■ Sideboard 备牌段 round-trip');
{
  const js = decodeDeckCode(picked[0].code);
  const sbIds = js.cardIds.slice(0, 2);
  const enc = encodeDeckCode(js.heroId, js.cardIds, { sideboard: sbIds, format: js.format });
  const back = decodeDeckCode(enc.code);
  eq(back.sideboard.length, sbIds.length, '备牌 round-trip 数量一致');
  ok(back.sideboard.every((x) => sbIds.includes(x.cardId)), '备牌 round-trip 内容一致');
  // Python 侧备牌一致
  const pyEnc = pyEncode(js.heroId, js.cardIds, sbIds, js.format);
  eq(pyEnc.code, enc.code, 'Python/JS 备牌编码一致');
}

// 已知真实世锦赛死亡骑士代码（v61 回归基线）：30 张
console.log('\n■ 已知真实代码基线');
{
  const known = 'AAECAfHhBAyh1ATDgwe8lAf1mAfsmwfXnQfgnQftnwfSrgfa1wed2we/3wcJ054Gl4IHupUHn54HkqQH4rEHrtoHtNoHptwHAAA=';
  const js = decodeDeckCode(known);
  eq(js.totalCards, 30, '世锦赛 DK 代码解析为 30 张');
  ok(js.heroId === 'deathknight', `识别为死亡骑士：${js.heroId}`);
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
console.log(`\n===== v7.4 deckcode tests: ${passed} passed, ${failed} failed =====`);

// 写出样例解码结果
const outDir = path.join(ROOT, 'training', 'v74', 'deckcode');
fs.mkdirSync(outDir, { recursive: true });
const result = {
  version: 'v7.4-D',
  generatedAt: new Date().toISOString(),
  samples: reportSamples,
  totals: { passed, failed, samples: reportSamples.length },
};
fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));

if (failed) process.exit(1);
