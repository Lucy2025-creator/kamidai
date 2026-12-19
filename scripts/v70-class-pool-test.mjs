// KAMIDAI v7.0 · 职业池审计自动化测试（纯 Node assert，可入 CI）
//
// 目标：训练 / 自对弈 / 消融 / 评测 / 牌组库数据池只收炉石原版 11 职业
//   warrior, paladin, priest, deathknight, warlock, demonhunter, mage, shaman, rogue, hunter, druid
// 自创主将（blade / shrine / oni / onmyo / shinobi）仅保留在游戏 UI 玩法层，
// 不得进入训练样本、评测对局、推断/分析数据池与测试用牌组。
//
// 用法：node scripts/v70-class-pool-test.mjs
// 退出码：0 = 全部通过；1 = 存在违规职业。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import { DECK_DB } from '../src/v5/deck-db.js';
import { HS_HERO_IDS, KAMIDAI_CLASSES } from '../src/v5/cards.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HS = new Set(HS_HERO_IDS);
const SELF = new Set(KAMIDAI_CLASSES);

let failures = 0;
const failuresOf = [];

function check(label, fn) {
  try {
    fn();
    console.log(`✓ ${label}`);
  } catch (e) {
    failures += 1;
    failuresOf.push(`${label}: ${e.message}`);
    console.error(`✗ ${label}: ${e.message}`);
  }
}

function readScript(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// ---------------------------------------------------------------------------
// 1) DECK_DB：非空，且全部 heroId ⊆ 原版 11 职业，不含自创职业
// ---------------------------------------------------------------------------
check('DECK_DB 非空且所有 heroId ∈ 原版 11 职业', () => {
  assert.ok(DECK_DB.length > 0, 'DECK_DB 为空');
  const byHero = new Set();
  for (const d of DECK_DB) {
    byHero.add(d.heroId);
    assert.ok(HS.has(d.heroId), `非法职业 ${d.heroId}（牌组 ${d.id}）`);
    assert.ok(!SELF.has(d.heroId), `自创职业 ${d.heroId} 混入牌组库（牌组 ${d.id}）`);
  }
  for (const h of SELF) assert.ok(!byHero.has(h), `自创职业 ${h} 出现在 DECK_DB`);
});

// ---------------------------------------------------------------------------
// 2) RL / 专家 / 隐藏信息训练脚本：源码必须以 HS_HERO_IDS 作为职业池，
//    不得再把自创职业拼进合成 heroes 或起始牌组池。
// ---------------------------------------------------------------------------
const TRAIN_SCRIPTS = [
  'scripts/v66-rl-train.mjs',
  'scripts/v65-mastery-train.mjs',
  'scripts/v63-hidden-train.mjs',
  'scripts/v63-eval-core.mjs',
  'scripts/v61-expert-train.mjs',
  'scripts/v6-expert-train.mjs',
  'scripts/v5-train.mjs',
  'scripts/v5-hs-train.mjs',
];

for (const rel of TRAIN_SCRIPTS) {
  check(`训练脚本 ${path.basename(rel)} 职业池仅含原版职业`, () => {
    const src = readScript(rel);
    assert.ok(src.includes('HS_HERO_IDS'), '未引用 HS_HERO_IDS 做职业过滤');
    assert.ok(!/\[\.\.\.HS_HERO_IDS,\s*\.\.\.CLASSES/.test(src), '合成 heroes 混入自创职业');
    assert.ok(!/CLASSES\.map\(\(h\)/.test(src), '起始牌组池仍从全量 CLASSES 构建');
    for (const h of SELF) assert.ok(!new RegExp(`['"]${h}['"]`).test(src), `源码硬编码自创职业 ${h}`);
  });
}

// ---------------------------------------------------------------------------
// 3) SoloStone（C# 模拟器）hidden classic suite：牌组/英雄不得含自创职业。
//    classic 套件由 LocalDecks.All 派生；静态扫描源码中不得出现自创职业 id。
// ---------------------------------------------------------------------------
const SOLOSTONE_FILES = [
  'third_party/SoloStone/sim/HsSim/Simulation.cs',
  'third_party/SoloStone/sim/HsSim/HiddenRunner.cs',
  'third_party/SoloStone/plugin/LocalDecks.cs',
];

// 注：third_party/SoloStone 为 gitignore 的第三方源码（AGPL，不入库），
// GitHub CI 工作区没有该目录；本地检出时执行严格静态扫描，缺失时明确跳过。
const presentSoloStone = SOLOSTONE_FILES.filter((rel) => fs.existsSync(path.join(ROOT, rel)));
if (presentSoloStone.length === 0) {
  console.log('○ third_party/SoloStone 未检出（不入库），跳过 C# 职业池静态扫描');
} else {
  check('SoloStone classic / hidden suite 不含自创职业', () => {
    for (const rel of presentSoloStone) {
      const src = readScript(rel);
      for (const h of SELF) {
        assert.ok(!new RegExp(`['"]${h}['"]`).test(src), `${rel} 含自创职业 ${h}`);
      }
    }
    if (presentSoloStone.includes(SOLOSTONE_FILES[0])) {
      const sim = readScript(SOLOSTONE_FILES[0]);
      assert.ok(/"classic"\s*=>\s*LocalDecks\.All/.test(sim), 'classic suite 未从 LocalDecks.All 派生');
    }
  });
}

// ---------------------------------------------------------------------------
// 4) 自定义卡组 / 评测脚本：MIXED_HEROES（或等效职业列表）成员必须 ⊆ 原版 11 职业。
// ---------------------------------------------------------------------------
const POOL_SCRIPTS = [
  'scripts/v67-custom-deck-test.mjs',
  'scripts/v67-custom-deck-bench.mjs',
];

function extractHeroList(src, varName) {
  const m = src.match(new RegExp(`${varName}\\s*=\\s*\\[([^\\]]*)\\]`));
  assert.ok(m, `未找到 ${varName} 列表`);
  return [...m[1].matchAll(/['"]([a-z0-9_]+)['"]/g)].map((x) => x[1]);
}

for (const rel of POOL_SCRIPTS) {
  check(`评测脚本 ${path.basename(rel)} 卡组职业仅含原版职业`, () => {
    const src = readScript(rel);
    const heroes = extractHeroList(src, 'MIXED_HEROES');
    assert.ok(heroes.length >= 10, '自定义卡组职业覆盖不足 10 个');
    for (const h of heroes) assert.ok(HS.has(h), `非法职业 ${h}`);
    for (const h of SELF) assert.ok(!new RegExp(`['"]${h}['"]`).test(src), `源码硬编码自创职业 ${h}`);
  });
}

// ---------------------------------------------------------------------------
// 5) 其余评测 / 测试脚本：硬编码职业必须全部为原版 11 职业（不含自创）。
//    注：v5-test.mjs / v65-test.mjs 属于 UI 玩法回归（验证 16 职业均可开局），
//    不在训练/评测数据池口径内，故不纳入本条扫描。
// ---------------------------------------------------------------------------
const EVAL_SCRIPTS = [
  ...POOL_SCRIPTS,
  'scripts/v67-intel-test.mjs',
  'scripts/v67-strategic-test.mjs',
  'scripts/v65-analysis-test.mjs',
  'scripts/v65-intel-test.mjs',
  'scripts/v65-historical-test.mjs',
  'scripts/v67-strategic-ablation.mjs',
  'scripts/v67-hidden-eval.mjs',
  'scripts/v67-intel-eval.mjs',
  'scripts/v68-soloparity.mjs',
];

check('评测/测试脚本硬编码职业均为原版 11 职业', () => {
  for (const rel of EVAL_SCRIPTS) {
    const src = readScript(rel);
    for (const h of SELF) {
      assert.ok(!new RegExp(`['"]${h}['"]`).test(src), `${rel} 硬编码自创职业 ${h}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 6) 已落盘的评测产物 json：若存在，牌组 heroId 必须 ⊆ 原版 11 职业。
// ---------------------------------------------------------------------------
const EVAL_JSON = [
  'training/v67/custom-deck-test.json',
  'training/v67/custom-deck-bench.json',
  'training/v67/intel-eval.json',
  'training/v67/strategic-test.json',
  'training/v67/global-local-ablation.json',
  'training/v67/unseen-hidden-eval.json',
];

function walkHeroIds(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) { for (const v of obj) walkHeroIds(v, out); return; }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'heroId' && typeof v === 'string') out.push(v);
    else walkHeroIds(v, out);
  }
}

for (const rel of EVAL_JSON) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) continue;
  check(`历史评测产物 ${path.basename(rel)} 职业合规`, () => {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const heroIds = [];
    walkHeroIds(j, heroIds);
    for (const h of heroIds) assert.ok(HS.has(h), `非法职业 ${h}`);
  });
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
if (failures > 0) {
  console.error(`\n✗ v70-class-pool-test 失败：${failures} 项`);
  for (const f of failuresOf) console.error(' - ' + f);
  process.exit(1);
}
console.log('\n✓ v70-class-pool-test 全部通过（passed）');
