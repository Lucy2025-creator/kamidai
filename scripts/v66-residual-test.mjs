// KAMIDAI v6.6 · batch4 残余清理单测
//
// 用法：
//   node scripts/v66-residual-test.mjs
//
// 覆盖：
//  1) 四张 ownUnlanded 逐张在模拟场面中执行，断言状态发生预期变化（非空跑）：
//     - hs_yog_530  暮光头领古加尔：startOfGame 50% 随机畸变腐蚀本局
//     - hs_dmf_188t 腐蚀术：腐蚀你手牌中的所有卡牌
//     - hs_tlc_251  蛮鱼挑战者：战吼：下一个延系效果触发两次
//     - hs_gdb_136t 星系投影：地标法术迸发：吸收法术能量（按法术法力值获得护甲）
//  2) 审计归类 sanity：batch4Summary 中无 ownUnlanded 残余，归类证据字段齐备。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS } from '../src/v5/cards.js';
import DATA from '../src/v5/hs-full-data.js';
import {
  createBattle, makeCardInstance, applyEffects, resolveEffect, findUnit,
} from '../src/v5/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  if (!cond) console.log(`  ✗ ${name} ${detail}`);
}

// ---------------------------------------------------------------- 脚手架
function sandbox() {
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: [], enemyDeck: [], seed: 20261219 });
  const me = s.players.player, en = s.players.enemy;
  me.hand = []; en.hand = []; me.board = []; en.board = []; me.deck = []; en.deck = [];
  me.maxMana = 30; me.mana = 30; en.maxMana = 30; en.mana = 30;
  me.hp = me.maxHp = 30; en.hp = en.maxHp = 30; me.armor = 0; en.armor = 0;
  me.weapon = null; en.weapon = null; me.secrets = []; en.secrets = [];
  me.quest = null; en.quest = null; me.location = null; en.location = null;
  me.heroCard = null; en.heroCard = null;
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}

function makeUnit(s, side, cardId) {
  const inst = makeCardInstance(s, cardId, false);
  const u = {
    uid: s.uid++, cardId: inst.cardId, upgraded: false, name: inst.name, cost: inst.cost, cls: inst.cls,
    rarity: inst.rarity, atk: inst.atk, hp: inst.hp, maxHp: inst.hp, kw: { ...inst.kw }, effects: inst.effects,
    text: inst.text, justPlayed: false, attacksThisTurn: 0, frozen: false, token: !!inst.token, _poisoned: false,
    buffAtk: 0, buffHp: 0, baseAtk: inst.atk, baseHp: inst.hp,
  };
  s.players[side].board.push(u);
  return u;
}

// ---------------------------------------------------------------- 1) YOG_530
{
  const card = V5_CARDS['hs_yog_530'];
  check('YOG_530 存在且为随从', card && card.type === 'minion');
  check('YOG_530 保留嘲讽/吸血关键词', (card.kw || []).includes('taunt') && (card.kw || []).includes('lifesteal'));
  const fx = (card.effects || []).filter((e) => e.op === 'matchCorrupt');
  check('YOG_530 落地 matchCorrupt(startOfGame)', fx.length === 1 && fx[0].trigger === 'startOfGame');

  // 成功分支：强制掷点 < 0.5（rng=0x7fffffff 时 rand≈0.429），断言标记置位且产生可观测赠礼
  const sOk = sandbox();
  sOk.rng = 0x7fffffff;
  makeUnit(sOk, 'player', 'n_foxcub');
  const evOk = [];
  resolveEffect(sOk, { op: 'matchCorrupt' }, { side: 'player', source: null, target: null, events: evOk });
  const meOk = sOk.players.player;
  const giftEv = evOk.find((e) => e.type === 'matchCorrupt');
  const boardBuff = meOk.board.some((u) => (u.buffAtk || 0) > 0 || (u.buffHp || 0) > 0);
  const observable = meOk.armor > 0 || meOk.hand.length > 0 || boardBuff;
  check('YOG_530 掷中成功时 matchCorrupted 置位并触发畸变事件', meOk.matchCorrupted === true && !!giftEv);
  check('YOG_530 成功分支产生可观测状态变化（护甲/手牌/随从增益）', observable,
    `armor=${meOk.armor} hand=${meOk.hand.length} boardBuff=${boardBuff}`);

  // 失败分支：强制掷点 >= 0.5（rng=1 时 rand≈0.627），断言未腐蚀且记录 miss 事件
  const miss = sandbox();
  miss.rng = 1;
  const evMiss = [];
  resolveEffect(miss, { op: 'matchCorrupt' }, { side: 'player', source: null, target: null, events: evMiss });
  check('YOG_530 失败分支不标记腐蚀并记录 miss 事件',
    miss.players.player.matchCorrupted === false && evMiss.some((e) => e.type === 'matchCorruptMiss'));
}

// ---------------------------------------------------------------- 2) DMF_188t
{
  const card = V5_CARDS['hs_dmf_188t'];
  check('DMF_188t 存在且为法术', card && card.type === 'spell');
  const fx = (card.effects || []).filter((e) => e.op === 'corruptAllHand');
  check('DMF_188t 落地 corruptAllHand(spell)', fx.length === 1 && fx[0].trigger === 'spell');

  const s = sandbox();
  const me = s.players.player;
  me.hand.push(makeCardInstance(s, 'n_foxfire', false));
  me.hand.push(makeCardInstance(s, 'n_paper', false));
  me.hand.push(makeCardInstance(s, 'n_foxcub', false));
  const ev = [];
  applyEffects(s, 'player', [{ op: 'corruptAllHand' }], null, ev);
  check('DMF_188t 手牌所有卡牌被标记已腐蚀', me.hand.every((x) => x.corrupted === true),
    `hand=${me.hand.length}`);
  check('DMF_188t 每张牌产生 corruptAllHand 事件', ev.filter((e) => e.type === 'corruptAllHand').length === me.hand.length);
}

// ---------------------------------------------------------------- 3) TLC_251
{
  const card = V5_CARDS['hs_tlc_251'];
  check('TLC_251 存在且为鱼人随从', card && card.type === 'minion' && card.race === 'MURLOC');
  const fx = (card.effects || []).filter((e) => e.op === 'doubleNextKindred');
  check('TLC_251 落地 doubleNextKindred(battlecry)', fx.length === 1 && fx[0].trigger === 'battlecry');

  const s = sandbox();
  const me = s.players.player;
  makeUnit(s, 'player', 'n_foxcub');
  const ev = [];
  resolveEffect(s, { op: 'doubleNextKindred' }, { side: 'player', source: null, target: null, events: ev });
  check('TLC_251 标记下一个延系效果触发两次', me.kindredDouble === true);
  check('TLC_251 产生 kindredDouble 事件', ev.some((e) => e.type === 'kindredDouble'));

  // 延系效果被翻倍：同类型条件 + 自身 +1/+1，标记消耗后应叠加两次（+2 攻）
  me.lastPlayedType = 'minion';
  const target = me.board[0];
  const before = target.buffAtk || 0;
  resolveEffect(s, {
    op: 'buff', t: 'allFriendlyMinions', v: 0, x: { atk: 1, hp: 0 },
    cond: { k: 'sameTypePlayed', type: 'minion' },
  }, { side: 'player', source: null, target: null, events: [] });
  check('TLC_251 延系效果触发两次后攻击力叠加两层', (target.buffAtk || 0) - before === 2,
    `buffAtk=${target.buffAtk}`);
  check('TLC_251 翻倍标记触发后被消耗', me.kindredDouble === false);
}

// ---------------------------------------------------------------- 4) GDB_136t
{
  const card = V5_CARDS['hs_gdb_136t'];
  check('GDB_136t 存在且为地标', card && card.type === 'location');
  const locFx = (card.location?.fx || []).filter((e) => e.op === 'spellburstAbsorb');
  check('GDB_136t 地标法术迸发落地 spellburstAbsorb', locFx.length === 1 && locFx[0].trigger === 'spellburst');

  const s = sandbox();
  const me = s.players.player;
  me.lastSpellCost = 3;
  me.location = { cardId: 'hs_gdb_136t', name: '星系投影', cost: 5, dur: 2, maxDur: 2, ready: true,
    fx: [{ op: 'spellburstAbsorb', trigger: 'spellburst' }], target: null, text: card.text };
  const ev = [];
  resolveEffect(s, { op: 'spellburstAbsorb' }, { side: 'player', source: null, target: null, events: ev });
  check('GDB_136t 按所施法术法力值获得护甲（+3）', me.armor === 3, `armor=${me.armor}`);
  check('GDB_136t 产生 spellburstAbsorb 事件', ev.some((e) => e.type === 'spellburstAbsorb' && e.amount === 3));
}

// ---------------------------------------------------------------- 5) 审计归类 sanity
{
  const audit = JSON.parse(fs.readFileSync(path.join(ROOT, 'training/card-effect-audit.json'), 'utf8'));
  const summary = audit.metrics.batch4Summary;
  check('审计残余总览存在', !!summary);
  const own = summary.open.byClass.ownUnlanded || 0;
  check('无 ownUnlanded 未落地残余', own === 0, `open=${JSON.stringify(summary.open.byClass)}`);
  check('归类条目均带证据字段 rationale',
    summary.rationale.examples.every((x) => typeof x.evidence === 'string' && x.evidence.length > 5));
  // 四张落地卡不在残余样本中
  const residualIds = new Set(audit.cards.flatMap((r) => r.residuals.map((x) => x.id)));
  for (const id of ['hs_yog_530', 'hs_dmf_188t', 'hs_tlc_251', 'hs_gdb_136t']) {
    check(`落地卡 ${id} 不在残余列表`, !residualIds.has(id));
  }
}

// ---------------------------------------------------------------- 汇总
const failed = results.filter((r) => !r.pass);
console.log('\n========== v66 残余清理单测 ==========');
for (const r of results) console.log(`  ${r.pass ? '✓' : '✗'} ${r.name}`);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(`  ✗ ${f.name} — ${f.detail}`);
  process.exit(1);
}
console.log('明细：.tmp/v66-residual-test.json');
fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '.tmp/v66-residual-test.json'), JSON.stringify({ results }, null, 1), 'utf8');
