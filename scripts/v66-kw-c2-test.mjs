// KAMIDAI v66 · C2 关键词机制自检（infuse 注能 / corrupt 腐蚀 / forge 锻造 / kindred 延系）
//
// 用法：node scripts/v66-kw-c2-test.mjs
//
// 覆盖（全部真跑引擎状态断言，不读文本近似）：
//   infuse  注能计数达标后换成升级效果（手牌实例 infused / 注能 fx 追加 / 打出后属性提升）
//   corrupt 手牌中存在更高费牌时腐蚀升级（corrupted 标记 / 腐蚀 fx 追加）
//   forge   锻造后获得替代效果（forge 字段 / alt fx 追加 /  mana 消耗 / 打出后属性提升）
//   kindred 本回合使用过相同类型牌时延系奖励触发（sameTypePlayed 条件生效 / 召唤或加关键词）
//
// 退出码：存在断言失败 → exit 1。

import {
  createBattle, applyAction, enumerateActions, makeCardInstance, resolveEffect,
} from '../src/v5/engine.js';
import { V5_CARDS } from '../src/v5/cards.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };

const FILLER_MINION = 'n_foxcub';
const FILLER_SUMMON = 'n_paper';

// ---------------------------------------------------------------- 对局脚手架
function sandbox() {
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: [], enemyDeck: [], seed: 20261219 });
  const me = s.players.player, en = s.players.enemy;
  me.hand = []; en.hand = []; me.board = []; en.board = []; me.deck = []; en.deck = [];
  me.maxMana = 30; me.mana = 30; en.maxMana = 30; en.mana = 30;
  me.hp = me.maxHp = 30; en.hp = en.maxHp = 30; me.armor = 0; en.armor = 0;
  me.weapon = null; en.weapon = null; me.secrets = []; en.secrets = [];
  me.quest = null; en.quest = null; me.location = null; en.location = null; me.heroCard = null; en.heroCard = null;
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}

function handCard(s, cardId) {
  const inst = makeCardInstance(s, cardId, false);
  s.players.player.hand.push(inst);
  return inst;
}

function playHand(s, handIndex) {
  const acts = enumerateActions(s, 'player');
  const a = acts.find((x) => x.type === 'play' && x.handIndex === handIndex);
  if (!a) return false;
  applyAction(s, 'player', a, null);
  return true;
}

const friendlyBoard = (s) => s.players.player.board;

// ================================================================ 1. infuse 注能
console.log('\n[1] infuse 注能：计数达标后升级');
{
  const s = sandbox();
  const inst = handCard(s, 'hs_core_rev_956'); // 亡者牧师：注能（3）获得+2/+2
  ok(inst.infuseNeed === 3, `注能初始计数 = 3（实际 ${inst.infuseNeed}）`);
  ok(!inst.infused, '达标前未标记 infused');

  // 三次友方随从死亡注能 tick（与 checkDeaths 调用的同一 infuseTick op）
  for (let i = 0; i < 3; i++) {
    resolveEffect(s, { op: 'infuseTick' }, { side: 'player', source: null, target: null, events: [] });
  }
  ok(inst.infused === true, '三次注能后标记 infused=true');
  ok(inst.infuseNeed === 0, '注能计数归 0（实际 ' + inst.infuseNeed + '）');

  const infuseFx = (inst.effects || []).filter((e) => e.op === 'buff' && e.x && e.x.atk === 2 && e.x.hp === 2);
  ok(infuseFx.length >= 1, '注能升级效果（+2/+2）已追加到手牌实例效果');

  // 打出升级后的注能牌：面板应获得 +2/+2
  const before = friendlyBoard(s).length;
  playHand(s, s.players.player.hand.indexOf(inst));
  const played = friendlyBoard(s).slice(before).pop();
  ok(!!played, '升级注能牌可正常打出');
  if (played) {
    const base = V5_CARDS['hs_core_rev_956'];
    ok(played.atk === (base.atk || 0) + 2, `打出后攻击力 = 面板+2（${played.atk}）`);
    ok(played.hp === (base.hp || 1) + 2, `打出后生命 = 面板+2（${played.hp}）`);
  }
}

// ================================================================ 2. corrupt 腐蚀
console.log('\n[2] corrupt 腐蚀：满足条件后升级');
{
  const s = sandbox();
  const inst = handCard(s, 'hs_dmf_064'); // 旋转木马：腐蚀 +3/+3 和嘲讽
  const other = handCard(s, FILLER_MINION);
  other.cost = 6; // 保持一张更高费牌在手，供腐蚀条件判定
  ok(inst.corrupt && inst.corrupt.threshold != null, '编译器已发射 corrupt 字段与阈值');

  // 打出第三张 filler 牌，触发 corruptCheck
  handCard(s, FILLER_SUMMON);
  const played = playHand(s, s.players.player.hand.length - 1);
  ok(played, ' filler 牌正常打出以触发腐蚀检查');

  ok(inst.corrupted === true, '条件满足后标记 corrupted=true');
  const corruptFx = (inst.effects || []).filter((e) => e.op === 'buff' && e.x && e.x.atk === 3 && e.x.hp === 3);
  ok(corruptFx.length >= 1, '腐蚀升级效果（+3/+3）已追加到手牌实例效果');

  // 打出腐蚀牌：面板 +3/+3 且带嘲讽
  const base = V5_CARDS['hs_dmf_064'];
  playHand(s, 0);
  const unit = friendlyBoard(s).find((u) => u.cardId === inst.cardId);
  ok(!!unit, '腐蚀牌可正常打出');
  if (unit) {
    ok(unit.atk === (base.atk || 0) + 3, `打出后攻击力 = 面板+3（${unit.atk}）`);
    ok(unit.hp === (base.hp || 1) + 3, `打出后生命 = 面板+3（${unit.hp}）`);
    ok(!!(unit.kw && unit.kw.taunt), '腐蚀附带嘲讽关键词');
  }
}

// ================================================================ 3. forge 锻造
console.log('\n[3] forge 锻造：锻造后获得替代效果');
{
  const s = sandbox();
  const inst = handCard(s, 'hs_ttn_042'); // 独眼突击者：锻造 +3/+2
  ok(inst.forge && inst.forge.alt && Array.isArray(inst.forge.alt.fx), '编译器已发射 forge 字段与 alt.fx');

  const acts = enumerateActions(s, 'player');
  const forgeAct = acts.find((x) => x.type === 'forge');
  ok(!!forgeAct, '手牌中可锻造牌出现在合法动作里');

  const manaBefore = s.players.player.mana;
  if (forgeAct) applyAction(s, 'player', forgeAct, null);
  const forgedInst = s.players.player.hand[0];
  ok(!!forgedInst && forgedInst.forged === true, '锻造后标记 forged=true');
  ok((s.players.player.mana) === manaBefore - 2, '锻造消耗 2 点法力（剩余 ' + s.players.player.mana + '）');

  const altFx = (forgedInst.effects || []).filter((e) => e.op === 'buff' && e.x && e.x.atk === 3 && e.x.hp === 2);
  ok(altFx.length >= 1, '锻造替代效果（+3/+2）已追加到手牌实例效果');

  // 打出锻造后牌：面板 +3/+2
  const base = V5_CARDS['hs_ttn_042'];
  playHand(s, 0);
  const unit = friendlyBoard(s).find((u) => u.cardId === inst.cardId);
  ok(!!unit, '锻造牌可正常打出');
  if (unit) {
    ok(unit.atk === (base.atk || 0) + 3, `打出后攻击力 = 面板+3（${unit.atk}）`);
    ok(unit.hp === (base.hp || 1) + 2, `打出后生命 = 面板+2（${unit.hp}）`);
  }
}

// ================================================================ 4. kindred 延系
console.log('\n[4] kindred 延系：本回合用过同类型牌后触发奖励');
{
  const s = sandbox();
  // 4.1 蒸鳍偷蛋贼：延系召唤两个 1/1 突袭鱼人
  handCard(s, FILLER_MINION); // 先打出一张随从，置 lastPlayedType=minion
  const mid = playHand(s, 0);
  ok(mid, '前置随从正常打出');
  const inst = handCard(s, 'hs_tlc_429');
  const condFx = (inst.effects || []).filter((e) => e.cond && e.cond.k === 'sameTypePlayed');
  ok(condFx.length >= 1, '延系奖励挂接 sameTypePlayed 条件');

  const beforeUids = new Set(friendlyBoard(s).map((u) => u.uid));
  playHand(s, s.players.player.hand.indexOf(inst));
  const newUnits = friendlyBoard(s).filter((u) => !beforeUids.has(u.uid));
  const murlocs = newUnits.filter((u) => u.cardId !== inst.cardId);
  ok(murlocs.length === 2, `延系召唤 2 个 1/1 鱼人（实际 ${murlocs.length}）`);
  ok(murlocs.every((u) => u.kw && u.kw.rush), '延系召唤物均带突袭');
  ok(murlocs.every((u) => u.atk === 1 && u.hp === 1), '延系召唤物为 1/1 面板');

  // 4.2 火鳃鱼人：延系使其他友方随从获得突袭
  const s2 = sandbox();
  handCard(s2, FILLER_MINION);
  playHand(s2, 0);
  const ally = friendlyBoard(s2)[0];
  const inst2 = handCard(s2, 'hs_dino_404');
  playHand(s2, s2.players.player.hand.indexOf(inst2));
  ok(!!(ally.kw && ally.kw.rush), '延系使其他友方随从获得突袭');
}

// ---------------------------------------------------------------- 汇总
console.log(`\n===== v66 C2 关键词自检：${pass} passed, ${fail} failed =====`);
process.exit(fail ? 1 : 0);
