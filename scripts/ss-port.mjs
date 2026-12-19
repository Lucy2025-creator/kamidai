// KAMIDAI v6.6 · SoloStone 权威移植：把 data/ss-effects/*.json 里按 SabberStone 语义写好的效果
// 覆盖到编译器产物 src/v5/hs-full-data.js 上（HS_FULL / HS_TOKENS 同 id 直接替换 effects）。
//
// 运行：node scripts/ss-port.mjs            # 应用覆盖 + 校验
//       node scripts/ss-port.mjs --check    # 只校验，不写文件
// 顺序：node scripts/hs-compile.mjs && node scripts/ss-port.mjs
//
// 覆盖文件格式（data/ss-effects/<bucket>.json）：
// {
//   "meta": { "bucket": "battlecry-deathrattle", "source": "third_party/SoloStone ...", "author": "..." },
//   "cards": {
//     "hs_at_001": {
//        "hsId": "AT_001",
//        "effects": [ { "op": "damage", "t": "anyMinion", "v": 8, "trigger": "spell" } ],
//        "target": "anyMinion",           // 可选：覆盖施放目标需求
//        "kw": ["TAUNT"],                 // 可选：覆盖关键词
//        "note": "SoloStone: PowerTask = new DamageTask(8, TARGET, true)"
//     }
//   }
// }
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_PATH = path.join(ROOT, 'src/v5/hs-full-data.js');
const SS_DIR = path.join(ROOT, 'data/ss-effects');
const CHECK_ONLY = process.argv.includes('--check');

function engineOps() {
  const src = fs.readFileSync(path.join(ROOT, 'src/v5/engine.js'), 'utf8');
  const i = src.indexOf('function resolveOnce');
  if (i < 0) throw new Error('未找到 resolveOnce');
  const j = src.indexOf('\nexport function', i + 10);
  const body = src.slice(i, j > 0 ? j : i + 60000);
  const ops = new Set();
  for (const m of body.matchAll(/case '([A-Za-z]+)':/g)) ops.add(m[1]);
  // 触发型 op（不进 resolveOnce 的 switch，而在 trigger 系统里分派）也算合法
  for (const m of src.matchAll(/TRIGGER_OPS|VALID_TRIGGERS\s*=\s*\[([^\]]*)\]/g)) {
    if (m[1]) for (const q of m[1].matchAll(/'([A-Za-z]+)'/g)) ops.add(q[1]);
  }
  return ops;
}

function loadOverrides() {
  if (!fs.existsSync(SS_DIR)) return { buckets: [], cards: new Map() };
  const files = fs.readdirSync(SS_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort();
  const buckets = [];
  const cards = new Map();
  for (const f of files) {
    const p = path.join(SS_DIR, f);
    let obj;
    try { obj = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { throw new Error(`${f} 不是合法 JSON: ${e.message}`); }
    const bucket = { file: f, meta: obj.meta || {}, count: 0 };
    for (const [id, ov] of Object.entries(obj.cards || {})) {
      if (!Array.isArray(ov.effects)) throw new Error(`${f} 卡 ${id} 缺 effects 数组`);
      cards.set(id, { ...ov, __bucket: f });
      bucket.count++;
    }
    buckets.push(bucket);
  }
  return { buckets, cards };
}

function main() {
  const ops = engineOps();
  const { buckets, cards } = loadOverrides();
  const data = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')
    .replace(/^\/\/[^\n]*\n/, '')
    .replace(/^const HS_FULL_DATA = /, '')
    .replace(/;\nexport default HS_FULL_DATA;\n?$/, ''));
  const HS_FULL = data.HS_FULL || {};
  const HS_TOKENS = data.HS_TOKENS || {};

  const missingCard = [];
  const unknownOps = new Map();
  const applied = [];
  for (const [id, ov] of cards) {
    const c = HS_FULL[id] || HS_TOKENS[id];
    if (!c) { missingCard.push(id); continue; }
    if (ov.hsId && c.hsId && String(ov.hsId).toUpperCase() !== String(c.hsId).toUpperCase()) {
      throw new Error(`卡 ${id} hsId 不匹配：覆盖 ${ov.hsId} vs 数据 ${c.hsId}`);
    }
    for (const e of ov.effects) {
      const op = e && e.op;
      if (!op) throw new Error(`卡 ${id} 有 effect 缺 op`);
      if (!ops.has(op)) {
        if (!unknownOps.has(op)) unknownOps.set(op, []);
        unknownOps.get(op).push(id);
      }
    }
    c.effects = ov.effects;
    if (ov.target !== undefined) c.target = ov.target;
    if (Array.isArray(ov.kw)) c.kw = ov.kw;
    if (ov.combo) c.combo = ov.combo;
    // v6.6：允许覆盖面板数值（SoloStone CardDef 为唯一权威）
    for (const k of ['cost', 'atk', 'hp', 'text', 'type']) {
      if (ov[k] !== undefined) c[k] = ov[k];
    }
    c.ss = ov.hsId || c.hsId || null;
    c.ssPort = ov.__bucket;
    applied.push(id);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    buckets: buckets.map((b) => ({ file: b.file, bucket: b.meta.bucket || null, cards: b.count })),
    overrideCards: cards.size,
    applied: applied.length,
    missingCard: missingCard.slice(0, 200),
    missingCardCount: missingCard.length,
    unknownOps: [...unknownOps.entries()].map(([op, ids]) => ({ op, cards: ids.length, sample: ids.slice(0, 8) })),
    engineOps: ops.size,
  };

  if (unknownOps.size) {
    console.error(`[ss-port] ✗ ${unknownOps.size} 个 op 引擎不支持：` +
      [...unknownOps.entries()].map(([op, ids]) => `${op}(${ids.length})`).join(', '));
  }
  if (missingCard.length) {
    console.error(`[ss-port] ✗ ${missingCard.length} 个覆盖 id 在卡池里找不到：${missingCard.slice(0, 10).join(', ')}`);
  }

  if (!CHECK_ONLY) {
    data.HS_FULL = HS_FULL;
    data.HS_TOKENS = HS_TOKENS;
    data.HS_FULL_META = {
      ...(data.HS_FULL_META || {}),
      ssPort: { at: report.generatedAt, cards: applied.length, buckets: report.buckets.length },
    };
    const out = '// 自动生成：scripts/hs-compile.mjs + scripts/ss-port.mjs（SoloStone 权威覆盖）——请勿手改\n' +
      'const HS_FULL_DATA = ' + JSON.stringify(data) + ';\nexport default HS_FULL_DATA;\n';
    fs.writeFileSync(DATA_PATH, out, 'utf8');
    fs.writeFileSync(path.join(SS_DIR, '_validation.json'), JSON.stringify(report, null, 1), 'utf8');
  }

  console.log(`[ss-port] 覆盖文件 ${report.buckets.length} 个 / 卡 ${report.overrideCards} 张 → 生效 ${applied} 张` +
    (unknownOps.size ? ` / 未知 op ${unknownOps.size} 种` : '') +
    (missingCard.length ? ` / 找不到卡 ${missingCard.length}` : '') +
    (CHECK_ONLY ? '（--check 未写文件）' : ''));
  if (unknownOps.size || missingCard.length) process.exitCode = 1;
}

main();
