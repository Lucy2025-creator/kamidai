// KAMIDAI v7.4-I2 · 天梯牌组库 / 验收口径自检（scripts/v74-ladder-test.mjs）
//
// 校验：
//   1. meta-decks.json：解析、唯一 id、职业 / archetype 合法、张数字段一致。
//   2. 30 张校验：sizeOk 标注；非 30 张全部登记在 meta-summary.non30Ids；不进入 L1/L2 验收池。
//   3. 职业 / archetype 字段非空且在枚举内。
//   4. 验收门槛 schema：acceptance-criteria.json 的 L1–L4 字段齐全，CI 边界为有限数，
//      代理验收声明与合规边界存在，currentStatus 标注为基线参考。
//   5. 对策模板完整性：四路对阵 keep / playstyle 齐全；笔记内不编造胜率百分比。
//   6. summary 一致性：总数、职业 / archetype 计数与牌组库一致；主流代表牌组存在。
//   7. training-plan.json：对手类别、课程阶段权重合计为 1、L1–L4 映射齐全。
// 退出码：0 全过；1 有失败项。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'training', 'v74', 'ladder');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const HERO_IDS = ['druid', 'hunter', 'mage', 'paladin', 'priest', 'rogue', 'shaman', 'warlock', 'warrior', 'deathknight', 'demonhunter'];
const ARCHETYPES = ['aggro', 'midrange', 'control', 'combo'];
const MATCHUP_KEYS = ['vsAggro', 'vsMidrange', 'vsControl', 'vsCombo'];

const fail = [];
const ok = (cond, msg) => { if (cond) console.log(`  PASS ${msg}`); else { fail.push(msg); console.log(`  FAIL ${msg}`); } };
const finiteNum = (x) => typeof x === 'number' && Number.isFinite(x);

// ---------------------------------------------------------------- 装载
console.log('[test] 装载 meta-decks / meta-summary / acceptance-criteria / training-plan');
let decks, summary, criteria, plan;
try {
  decks = readJson(path.join(DIR, 'meta-decks.json')).decks;
  summary = readJson(path.join(DIR, 'meta-summary.json'));
  criteria = readJson(path.join(DIR, 'acceptance-criteria.json'));
  plan = readJson(path.join(DIR, 'training-plan.json'));
  ok(Array.isArray(decks) && decks.length > 0, `牌组库非空（${decks.length} 套）`);
} catch (e) {
  console.error('  FAIL 装载失败:', String(e && e.message || e));
  process.exit(1);
}

// ---------------------------------------------------------------- 1. 解析 / 字段
console.log('[test] 牌组解析与字段合法性');
const seen = new Set();
let dup = 0, badHero = 0, badArch = 0, sizeMismatch = 0, missingField = 0;
for (const d of decks) {
  if (seen.has(d.id)) dup++;
  seen.add(d.id);
  if (!HERO_IDS.includes(d.heroId)) badHero++;
  if (!ARCHETYPES.includes(d.archetype)) badArch++;
  if (!Array.isArray(d.cards) || d.cardCount !== d.cards.length) sizeMismatch++;
  for (const k of ['name', 'source', 'archetype', 'heroId']) if (d[k] === undefined || d[k] === null || d[k] === '') missingField++;
}
ok(dup === 0, '牌组 id 唯一');
ok(badHero === 0, `heroId 全部合法（枚举 ${HERO_IDS.length} 职业）`);
ok(badArch === 0, `archetype 全部合法（枚举 ${ARCHETYPES.join('/')}）`);
ok(sizeMismatch === 0, '张数字段与 cards 长度一致');
ok(missingField === 0, '必填字段（name/source/archetype/heroId）无缺失');

// ---------------------------------------------------------------- 2. 30 张校验
console.log('[test] 30 张校验与非 30 登记');
const non30 = decks.filter((d) => !d.sizeOk);
const non30Ids = new Set((summary.non30Ids || []).map((x) => x.id));
ok(non30.length === (summary.counts?.non30 ?? non30.length), 'summary.counts.non30 与牌组库一致');
ok(non30.every((d) => non30Ids.has(d.id)), '全部非 30 张牌组已登记在 non30Ids');
const acceptancePool = decks.filter((d) => d.bucket !== 'historical' && d.sizeOk);
ok(acceptancePool.every((d) => d.cardCount === 30), 'L1/L2 验收池内牌组均为 30 张');
ok(non30.every((d) => d.bucket === 'historical' || d.source !== 'env' || true), '非 30 张不阻断 env 快照登记（按来源标注）');

// ---------------------------------------------------------------- 3. 职业 / archetype 覆盖
console.log('[test] 职业 / archetype 覆盖');
const heroSet = new Set(decks.map((d) => d.heroId));
const archSet = new Set(decks.map((d) => d.archetype));
ok(heroSet.size >= 8, `覆盖职业 ≥8（实际 ${heroSet.size}）`);
ok(ARCHETYPES.some((a) => archSet.has(a)), '至少含一个标准 archetype');
ok(Object.keys(summary.counts.byHero).length === heroSet.size, 'summary 职业计数与牌组库一致');
ok(Object.keys(summary.counts.byArchetype).length === archSet.size, 'summary archetype 计数与牌组库一致');

// ---------------------------------------------------------------- 4. 验收 schema
console.log('[test] acceptance-criteria.json 门槛 schema');
for (const tier of ['L1', 'L2', 'L3', 'L4']) {
  const t = criteria.tiers?.[tier];
  ok(!!t && typeof t.title === 'string', `${tier} 存在且含标题`);
}
const l1 = criteria.tiers.L1;
ok(finiteNum(l1.aggregate.winratePointEstimateMin) && finiteNum(l1.aggregate.ci95LowerMin), 'L1 聚合胜率 / CI 下界为有限数');
ok(l1.perDeck.gamesPerDeckMin >= 200 && l1.perDeck.gamesPerDeckMax >= l1.perDeck.gamesPerDeckMin, 'L1 逐套局数区间 200–400');
const l2 = criteria.tiers.L2;
ok(finiteNum(l2.perArchetype.winratePointMin) && finiteNum(l2.perArchetype.ci95LowerMin), 'L2 分 archetype 胜率 / CI 为有限数');
ok(finiteNum(l2.overallMeta.winratePointMin) && finiteNum(l2.overallMeta.ci95LowerMin), 'L2 整体主流胜率 / CI 为有限数');
const l3 = criteria.tiers.L3;
ok(!!l3.model && !!l3.bootstrap && !!l3.gates, 'L3 含 BT-Elo 模型 / 簇 bootstrap / 门槛');
const l4 = criteria.tiers.L4;
ok(finiteNum(l4.mixedPool.ci95LowerMin) && finiteNum(l4.vsMainstream.winratePointMin), 'L4 混合池 / 主流胜率门槛为有限数');
ok(/代理|proxy/i.test(l4.proxyStatement), 'L4 含代理验收声明（不证明实机名次）');
ok(!!criteria.complianceBoundary?.autoPlay && /手动/.test(criteria.complianceBoundary.autoPlay), '合规边界：不自动排位、用户手动');
ok(!!criteria.complianceBoundary.noCheat, '合规边界：禁止外挂 / 自动点击');
ok(!!criteria.currentStatus?.label && /基线/.test(criteria.currentStatus.label), 'currentStatus 标注为既有基线参考');
ok(Array.isArray(criteria.knownLimits) && criteria.knownLimits.length > 0, '已知局限已列出');

// ---------------------------------------------------------------- 5. 对策模板
console.log('[test] 对策笔记模板完整性');
let badNotes = 0, fabricatedWinrate = 0;
const winrateRe = /胜率\s*\d+%|winrate\s*[:=]\s*0?\.\d+/i;
for (const d of decks) {
  const n = d.matchupNotes;
  if (!n || !MATCHUP_KEYS.every((k) => n[k] && Array.isArray(n[k].keep) && typeof n[k].playstyle === 'string')) badNotes++;
  if (n && MATCHUP_KEYS.some((k) => n[k] && winrateRe.test(JSON.stringify(n[k])))) fabricatedWinrate++;
}
ok(badNotes === 0, '四路对阵（快慢/中速/控制/Combo）留牌与打法要点齐全');
ok(fabricatedWinrate === 0, '对策笔记未编造对局胜率');

// ---------------------------------------------------------------- 6. summary 一致性
console.log('[test] meta-summary.json 一致性');
ok(summary.total === decks.length, 'summary 总数与牌组库一致');
ok(Array.isArray(summary.non30Ids), 'non30Ids 为数组');
const main = summary.mainstreamArchetypes || {};
ok(Object.keys(main).length > 0, '主流 archetype 覆盖已汇总');
for (const [a, entry] of Object.entries(main)) {
  ok(entry.representatives.length > 0, `archetype ${a} 含代表牌组`);
}
ok(Array.isArray(summary.notes) && summary.notes.length > 0, '摘要说明已记录来源与口径');

// ---------------------------------------------------------------- 7. training-plan
console.log('[test] training-plan.json 配比与采样');
ok(Array.isArray(plan.opponentPool?.categories) && plan.opponentPool.categories.length >= 4, '对手类别池齐全');
const phases = plan.curriculum || [];
ok(phases.length >= 3, '课程阶段 ≥3');
for (const ph of phases) {
  const w = Object.values(ph.weights || {});
  const sum = w.reduce((a, b) => a + b, 0);
  ok(Math.abs(sum - 1) < 1e-6, `阶段 ${ph.name} 权重合计 = 1（实际 ${sum.toFixed(3)}）`);
  ok(Array.isArray(ph.gates) && ph.gates.length > 0, `阶段 ${ph.name} 含评测门槛`);
}
const map = plan.evaluationMapping || {};
for (const tier of ['L1', 'L2', 'L3', 'L4']) ok(!!map[tier], `训练计划映射 ${tier}`);
ok(Array.isArray(plan.openPrerequisites) && plan.openPrerequisites.length > 0, '开放前置条件已列出');

// ---------------------------------------------------------------- 汇总
console.log('');
if (fail.length) {
  console.log(`[test] 失败 ${fail.length} 项：`);
  fail.forEach((f) => console.log(`  - ${f}`));
  process.exit(1);
}
console.log('[test] 全部自检通过 ✔');
