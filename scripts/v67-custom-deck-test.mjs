// v6.7 任意自定义卡组深度分析自检脚本
// 运行：node scripts/v67-custom-deck-test.mjs
// 覆盖：≥10 套随机自定义卡组（不同职业/职业+中立混搭）、边界卡组（全中立、非 30 张、重复传说）、
//       1 套真实环境牌组对照；断言胜率估计/制胜点/缺陷/combo/随机性依赖/推荐替换/archetype 鲁棒性字段
//       存在且类型与范围合法、可 JSON 序列化、无异常。结果写入 training/v67/custom-deck-test.json。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  deepAnalyzeDeck,
  analyzeRandomness,
  detectCombos,
} from '../src/v5/deck-analysis.js';
import { mulberry32, randomDeck, duplicateLegendaryDeck } from './v67-custom-deck-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, '..', 'training', 'v67');
const OUT_FILE = path.join(OUT_DIR, 'custom-deck-test.json');

let failures = 0;
const issuesOf = (label) => {
  const issues = [];
  const fail = (msg) => { failures += 1; issues.push(msg); console.error(`✗ [${label}] ${msg}`); };
  return { issues, fail };
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const inRange = (v, lo, hi) => isNum(v) && v >= lo && v <= hi;

// ---------------------------------------------------------------------------
// 字段断言
// ---------------------------------------------------------------------------

function assertWinrate(label, wr, issues, fail) {
  if (!wr || typeof wr !== 'object') { fail('winrateEstimate 不是对象'); return; }
  for (const k of ['games', 'wins', 'draws', 'losses']) {
    if (!isNum(wr[k]) || wr[k] < 0 || !Number.isInteger(wr[k])) fail(`winrateEstimate.${k} 非非负整数`);
  }
  if (!(wr.rate === null) && !inRange(wr.rate, 0, 1)) fail(`winrateEstimate.rate 非法：${wr.rate}`);
  if (!Array.isArray(wr.opponents)) fail('winrateEstimate.opponents 不是数组');
  else for (const op of wr.opponents) {
    if (!op || typeof op !== 'object') { fail('对手条目不是对象'); break; }
    if (typeof op.opponentId !== 'string') fail('对手条目缺 opponentId');
    if (!['win', 'draw', 'loss', 'error'].includes(op.result)) fail(`对手结果非法：${op.result}`);
  }
  if (!wr.confidence || typeof wr.confidence !== 'object') fail('winrateEstimate.confidence 缺失');
  else {
    const { lo, hi } = wr.confidence;
    if (lo !== null && !inRange(lo, 0, 1)) fail(`置信下界非法：${lo}`);
    if (hi !== null && !inRange(hi, 0, 1)) fail(`置信上界非法：${hi}`);
    if (lo !== null && hi !== null && lo > hi) fail('置信区间下界 > 上界');
  }
  if (typeof wr.sampleNote !== 'string' || !wr.sampleNote.trim()) fail('winrateEstimate.sampleNote 为空');
  if (!Array.isArray(wr.warnings)) fail('winrateEstimate.warnings 不是数组');
}

function assertCombos(label, combos, fail) {
  if (!Array.isArray(combos)) { fail('combos 不是数组'); return; }
  for (const cb of combos) {
    if (typeof cb.title !== 'string' || !cb.title) fail('combo 缺 title');
    if (typeof cb.type !== 'string' || !cb.type) fail('combo 缺 type');
    if (!inRange(cb.strength, 1, 5)) fail(`combo 强度越界：${cb.title}`);
    if (!Array.isArray(cb.members)) fail('combo 缺 members 数组');
    else for (const m of cb.members) {
      if (typeof m.id !== 'string') fail('combo member 缺 id');
      if (typeof m.name !== 'string') fail('combo member 缺 name');
      if (!isNum(m.cost)) fail('combo member.cost 非数字');
    }
    if (typeof cb.description !== 'string') fail('combo 缺 description');
    if (!Array.isArray(cb.evidence)) fail('combo 缺 evidence 数组');
  }
}

function assertRobustness(label, rob, fail) {
  if (!rob || typeof rob !== 'object') { fail('archetypeRobustness 不是对象'); return; }
  if (!Array.isArray(rob.stages) || rob.stages.length < 1) fail('archetypeRobustness.stages 为空');
  for (const st of rob.stages || []) {
    if (!isNum(st.revealed) || st.revealed < 0) fail('stage.revealed 非法');
    for (const k of ['aggro', 'midrange', 'control', 'combo']) {
      if (!isNum(st.archetypeMix[k])) fail(`stage.archetypeMix.${k} 非数字`);
    }
  }
  const mix = rob.archetypeMix || {};
  const sum = ['aggro', 'midrange', 'control', 'combo'].reduce((a, k) => a + (isNum(mix[k]) ? mix[k] : 0), 0);
  if (Math.abs(sum - 1) > 0.02) fail(`archetypeMix 概率和 ≠1（${sum.toFixed(3)}）`);
  if (!Array.isArray(rob.topArchetypes) || rob.topArchetypes.length < 1) fail('topArchetypes 为空');
  for (const t of rob.topArchetypes || []) {
    if (typeof t.archetype !== 'string') fail('topArchetype 缺 archetype');
    if (!inRange(t.prob, 0, 1)) fail('topArchetype.prob 越界');
    if (typeof t.note !== 'string') fail('topArchetype 缺 note');
  }
  const risk = rob.misjudgmentRisk || {};
  if (!inRange(risk.score, 0, 1)) fail('misjudgmentRisk.score 越界');
  if (!['高', '中', '低'].includes(risk.level)) fail(`misjudgmentRisk.level 非法：${risk.level}`);
  if (typeof risk.explanation !== 'string' || !risk.explanation) fail('misjudgmentRisk.explanation 为空');
  if (typeof rob.caveat !== 'string' || !rob.caveat.includes('公开')) fail('archetypeRobustness.caveat 缺失/口径错误');
  if (!rob.featureSignature || typeof rob.featureSignature !== 'object') fail('featureSignature 缺失');
}

function analyzeOne(label, heroId, deck) {
  const { issues, fail } = issuesOf(label);
  const t0 = Date.now();
  let res = null;
  try {
    res = deepAnalyzeDeck(heroId, deck);
  } catch (e) {
    fail(`deepAnalyzeDeck 抛错：${e && e.message ? e.message : e}`);
  }
  let serialized = '';
  if (res) {
    try {
      serialized = JSON.stringify(res);
      if (serialized.includes('NaN')) fail('结果含 NaN');
      if (serialized.includes('undefined')) fail('结果含 undefined');
    } catch (e) {
      fail(`JSON 序列化失败：${e && e.message ? e.message : e}`);
    }
  }

  if (res) {
    // 旧字段回归
    if (!Array.isArray(res.winConditions) || res.winConditions.length < 1) fail('winConditions 至少 1 条');
    for (const w of res.winConditions || []) {
      if (!inRange(w.strength, 1, 5)) fail(`制胜点强度越界：${w.title}`);
      for (const k of ['title', 'type', 'description', 'evidence', 'cards']) if (!(k in w)) fail(`winCondition.${k} 缺失`);
    }
    if (!Array.isArray(res.fatalFlaws) || res.fatalFlaws.length < 1) fail('fatalFlaws 至少 1 条');
    for (const f of res.fatalFlaws || []) {
      if (!['致命', '严重', '一般'].includes(f.severity)) fail(`缺陷严重度非法：${f.title}`);
      for (const k of ['title', 'description', 'evidence', 'advice']) if (!(k in f)) fail(`flaw.${k} 缺失`);
    }
    // 随机性依赖
    const r = res.randomness || {};
    if (!inRange(r.score, 0, 100)) fail('randomness.score 越界');
    if (!inRange(r.dependencyScore, 0, 100)) fail('randomness.dependencyScore 越界');
    if (typeof r.dependencyNote !== 'string' || !r.dependencyNote) fail('randomness.dependencyNote 为空');
    if (!['低', '中', '高'].includes(r.variance)) fail('randomness.variance 非法');
    // 新字段
    assertWinrate(label, res.winrateEstimate, issues, fail);
    assertCombos(label, res.combos, fail);
    if (!Array.isArray(res.recommendations)) fail('recommendations 不是数组');
    else {
      if (res.recommendations.length > 6) fail('recommendations 超过 6 张');
      for (const rc of res.recommendations) {
        if (typeof rc.id !== 'string') fail('推荐牌缺 id');
        if (typeof rc.name !== 'string') fail('推荐牌缺 name');
        if (!isNum(rc.cost)) fail('推荐牌.cost 非数字');
        if (typeof rc.reason !== 'string' || !rc.reason) fail('推荐牌缺 reason');
        if (!Array.isArray(rc.addresses)) fail('推荐牌.addresses 不是数组');
      }
    }
    assertRobustness(label, res.archetypeRobustness, fail);
    const nrm = res.normalization || {};
    if (!isNum(nrm.requestedCount) || !isNum(nrm.validCount)) fail('normalization 计数非法');
    if (!Array.isArray(nrm.invalidIds)) fail('normalization.invalidIds 不是数组');
    if (!Array.isArray(nrm.warnings)) fail('normalization.warnings 不是数组');
  }

  const elapsedMs = Date.now() - t0;
  return {
    label, heroId,
    size: Array.isArray(deck) ? deck.length : 0,
    elapsedMs,
    issues,
    fieldsOk: issues.length === 0,
    summary: res ? {
      winrate: res.winrateEstimate.rate,
      games: res.winrateEstimate.games,
      opponents: res.winrateEstimate.opponents.map((o) => `${o.opponentName}:${o.result}`),
      topArchetype: res.archetypeRobustness.topArchetypes[0]?.archetype || null,
      archetypeMix: res.archetypeRobustness.archetypeMix,
      combos: res.combos.map((c) => c.type),
      recommendations: res.recommendations.map((r) => `${r.name}(${r.cost})`),
      warnings: res.normalization.warnings,
    } : null,
  };
}

// ---------------------------------------------------------------------------
// 构造测试卡组
// ---------------------------------------------------------------------------

const rng = mulberry32(20261220);
const decks = [];

const MIXED_HEROES = ['warrior', 'mage', 'priest', 'rogue', 'hunter', 'druid', 'warlock', 'shaman', 'paladin', 'demonhunter'];
for (const h of MIXED_HEROES) {
  decks.push({ label: `mixed:${h}`, heroId: h, deck: randomDeck(rng, h, { size: 30 }) });
}
// 边界 1：全中立 30 张
decks.push({ label: 'edge:neutral-only', heroId: 'mage', deck: randomDeck(rng, 'mage', { size: 30, mode: 'neutral' }) });
// 边界 2：非 30 张（24 张）
decks.push({ label: 'edge:short-24', heroId: 'rogue', deck: randomDeck(rng, 'rogue', { size: 24 }) });
// 边界 3：重复传说 ×3 + 填充
decks.push({ label: 'edge:dup-legendary', heroId: 'paladin', deck: duplicateLegendaryDeck(rng, 'paladin') });

// 对照：真实环境牌组
const envDeck = DECK_DB.find((d) => d.source === 'env');
decks.push({ label: 'control:env', heroId: envDeck.heroId, deck: envDeck.cards });

console.log(`== v6.7 自定义卡组分析自检：${decks.length} 套 ==`);
const results = [];
for (const d of decks) {
  const r = analyzeOne(d.label, d.heroId, d.deck);
  results.push(r);
  if (r.fieldsOk) console.log(`✓ [${d.label}] ${r.size} 张，胜率 ${r.summary?.winrate ?? '—'}，${r.elapsedMs} ms`);
}

// 对象卡表入参兼容性抽查（第一套卡组转 {cardId, upgraded}）
{
  const d = decks[0];
  const objDeck = d.deck.map((id) => ({ cardId: id, upgraded: false }));
  const r = analyzeOne(`${d.label}[object]`, d.heroId, objDeck);
  results.push(r);
}

// 辅助函数独立调用健壮性
{
  const sample = randomDeck(rng, 'shaman', { size: 30 });
  let ok = true;
  try {
    const rnd = analyzeRandomness(sample);
    const cb = detectCombos('shaman', sample, {});
    if (!isNum(rnd.score) || !Array.isArray(cb)) ok = false;
  } catch (e) { ok = false; }
  if (!ok) { failures += 1; console.error('✗ 辅助函数 analyzeRandomness / detectCombos 独立调用异常'); }
  else console.log('✓ 辅助函数 analyzeRandomness / detectCombos 可独立调用');
}

// ---------------------------------------------------------------------------
// 落盘
// ---------------------------------------------------------------------------

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = {
  meta: {
    time: new Date().toISOString(),
    total: results.length,
    passed: results.filter((r) => r.fieldsOk).length,
    failed: results.filter((r) => !r.fieldsOk).length,
    elapsedMs: results.reduce((a, r) => a + r.elapsedMs, 0),
    heroes: HS_HERO_IDS,
    hsHeroes: HS_HERO_IDS,
  },
  decks: results.map((r) => ({
    label: r.label, heroId: r.heroId, size: r.size, elapsedMs: r.elapsedMs,
    fieldsOk: r.fieldsOk, issues: r.issues, summary: r.summary,
  })),
};
fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), 'utf8');
console.log(`\n结果已写入：${OUT_FILE}`);
console.log(`== 汇总：${report.meta.passed}/${report.meta.total} 通过，总耗时 ${report.meta.elapsedMs} ms ==`);

if (failures > 0) {
  console.error(`\n✗ 自检失败：${failures} 项问题`);
  process.exit(1);
}
console.log('\n✓ 全部自检通过');
