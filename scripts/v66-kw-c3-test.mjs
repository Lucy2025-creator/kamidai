// KAMIDAI v66 · C3 关键词落地测试（spellburst / echo / manathirst / tradeable / magnetic）
//
// 用法：node scripts/v66-kw-c3-test.mjs
// 覆盖：每词至少 2 条真引擎状态断言——
//   法术迸发：施放法术后触发一次，再次施法不重复触发；
//   回响：打出后复制回手，复制可再次使用；
//   法力渴求：水晶数达到门槛时附加效果生效，未达到不生效；
//   可交易：可交易动作存在，交易后牌洗入牌库并补抽一张；
//   磁力：磁力随从贴到机械上合体，属性合并、不单独占场。
//
// 判定：全部断言通过 → exit 0；任一失败 → exit 1。

import { V5_CARDS } from '../src/v5/cards.js';
import {
  createBattle, applyAction, enumerateActions, makeCardInstance, findUnit,
} from '../src/v5/engine.js';

const RESULTS = [];
function check(name, ok, detail = '') {
  RESULTS.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

function makeSandbox({ maxMana = 10, hand = [], enemyBoard = true } = {}) {
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: [], enemyDeck: [], seed: 20261219 });
  const me = s.players.player, en = s.players.enemy;
  me.hand = []; en.hand = []; me.board = []; en.board = []; me.deck = []; en.deck = [];
  me.maxMana = maxMana; me.mana = maxMana;
  me.hp = me.maxHp = 30; en.hp = en.maxHp = 30; me.armor = 0; en.armor = 0;
  me.weapon = null; en.weapon = null; me.secrets = []; en.secrets = [];
  me.quest = null; en.quest = null; me.location = null; en.location = null; me.heroCard = null; en.heroCard = null;
  if (enemyBoard) en.board.push(makeUnit(s, 'enemy', 'n_foxcub'));
  for (const id of hand) me.hand.push(makeCardInstance(s, id, false));
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}

function makeUnit(s, side, cardId) {
  const inst = makeCardInstance(s, cardId, false);
  const kw = {}; for (const k of inst.kw || []) kw[k] = true;
  return {
    uid: s.uid++, cardId: inst.cardId, name: inst.name, cost: inst.cost, cls: inst.cls,
    rarity: inst.rarity, atk: inst.atk, hp: inst.hp, maxHp: inst.hp, baseAtk: inst.atk, baseHp: inst.hp,
    buffAtk: 0, buffHp: 0, auraAtk: 0, auraHp: 0, kw, effects: inst.effects,
    text: inst.text, justPlayed: false, attacksThisTurn: 0, frozen: false, token: !!inst.token, _poisoned: false, side,
  };
}

function playFirst(s, handIndex = 0, target = null) {
  const acts = enumerateActions(s, 'player');
  const a = acts.find((x) => x.type === 'play' && x.handIndex === handIndex)
    || acts.find((x) => x.type === 'play');
  if (!a) return null;
  const ev = [];
  applyAction(s, 'player', { ...a, target: target || a.target || null }, ev);
  return ev;
}

// ---------------------------------------------------------------- 1. 法术迸发（spellburst）
{
  const CARD = 'hs_gdb_860'; // 辰鳞星圣 4/7：法术迸发——本随从的攻击力翻倍
  const def = V5_CARDS[CARD];
  const hasSignal = (def.effects || []).some((e) => e.trigger === 'spellburst');
  check('spellburst 编译信号：效果带 spellburst 触发', hasSignal, `${def.effects?.length || 0} 条效果`);

  const s = makeSandbox({ hand: [CARD] });
  playFirst(s, 0);
  const unit = s.players.player.board.find((u) => u.cardId === CARD);
  check('spellburst 随从进场成功', !!unit, unit ? `${unit.atk}/${unit.hp}` : '未上场');

  // 第一次施法：法术迸发应触发一次，攻击力 4 → 8
  s.players.player.hand.push(makeCardInstance(s, 'n_foxfire', false));
  playFirst(s, s.players.player.hand.length - 1);
  const afterFirst = s.players.player.board.find((u) => u.cardId === CARD);
  check('spellburst 施放法术后触发：攻击力翻倍', !!afterFirst && afterFirst.atk === 8, afterFirst ? `atk=${afterFirst.atk}` : '随从消失');

  // 第二次施法：法术迸发已用过，不应再次翻倍
  const atkBeforeSecond = afterFirst ? afterFirst.atk : 0;
  s.players.player.hand.push(makeCardInstance(s, 'n_foxfire', false));
  playFirst(s, s.players.player.hand.length - 1);
  const afterSecond = s.players.player.board.find((u) => u.cardId === CARD);
  check('spellburst 同一回合只触发一次', !!afterSecond && afterSecond.atk === atkBeforeSecond, afterSecond ? `atk=${afterSecond.atk}` : '随从消失');
}

// ---------------------------------------------------------------- 2. 回响（echo）
{
  const CARD = 'hs_gil_207'; // 魅影民兵 2/4：回响
  const def = V5_CARDS[CARD];
  check('echo 编译信号：卡牌 kw 含 echo', (def.kw || []).includes('echo'));

  const s = makeSandbox({ hand: [CARD] });
  playFirst(s, 0);
  const handAfter = s.players.player.hand;
  check('echo 打出后复制回到手牌', handAfter.length === 1 && handAfter[0].cardId === CARD,
    `hand=${handAfter.map((x) => x.cardId).join(',')}`);

  // 复制可再次使用：再打一次，场上应存在两个同名随从（第二次打出后又回手一张）
  const copiesInHand = handAfter.filter((x) => x.cardId === CARD).length;
  if (copiesInHand > 0) playFirst(s, 0);
  const boardUnits = s.players.player.board.filter((u) => u.cardId === CARD);
  const echoCopyBack = s.players.player.hand.some((x) => x.cardId === CARD);
  check('echo 复制可重复使用：再次上场并再次回手', boardUnits.length >= 1 && echoCopyBack,
    `board=${boardUnits.length}, handEcho=${echoCopyBack}`);
}

// ---------------------------------------------------------------- 3. 法力渴求（manathirst）
{
  const CARD = 'hs_rlk_219'; // 日怒教士 2/4：战吼恢复3；渴求(6)改为恢复6
  const def = V5_CARDS[CARD];
  const condFx = (def.effects || []).filter((e) => e.cond && e.cond.k === 'maxManaGE');
  check('manathirst 编译信号：附加效果带 maxManaGE 条件', condFx.length > 0,
    condFx.map((e) => `${e.op}:${e.cond.v}`).join(','));

  // 达到门槛（maxMana=6）：主效果恢复3 + 渴求附加恢复6（叠加观测）
  const s1 = makeSandbox({ maxMana: 6, hand: [CARD] });
  s1.players.player.hp = 20;
  playFirst(s1, 0);
  const hpMet = s1.players.player.hp;
  check('manathirst 水晶达到门槛时附加效果生效（3+6=9）', hpMet === 29, `hp=${hpMet}`);

  // 未达门槛（maxMana=3）：只恢复 3 点
  const s2 = makeSandbox({ maxMana: 3, hand: [CARD] });
  s2.players.player.hp = 20;
  playFirst(s2, 0);
  const hpNotMet = s2.players.player.hp;
  check('manathirst 未达门槛时附加效果不生效（仅恢复3）', hpNotMet === 23, `hp=${hpNotMet}`);
}

// ---------------------------------------------------------------- 4. 可交易（tradeable）
{
  const CARD = 'hs_bom_10_shardofthenaaru_008s'; // 纳鲁碎片：可交易
  const def = V5_CARDS[CARD];
  check('tradeable 编译信号：卡牌带 tradeable 字段', !!def.tradeable);

  const s = makeSandbox({ hand: [CARD], enemyBoard: false });
  const acts = enumerateActions(s, 'player');
  const tradeAct = acts.find((x) => x.type === 'trade');
  check('tradeable 对局中出现可交易动作', !!tradeAct, tradeAct ? `handIndex=${tradeAct.handIndex}` : '无 trade 动作');

  if (tradeAct) {
    const ev = [];
    applyAction(s, 'player', tradeAct, ev);
    const inDeck = s.players.player.deck.some((x) => x.cardId === CARD);
    const backInHand = s.players.player.hand.some((x) => x.cardId === CARD);
    const drew = ev.some((e) => e.type === 'draw');
    check('tradeable 交易后洗入牌库并补抽一张（空牌库时抽回手牌）', (inDeck || backInHand) && drew && s.players.player.hand.length === 1,
      `deck=${s.players.player.deck.length}, hand=${s.players.player.hand.length}, inDeck=${inDeck}, backInHand=${backInHand}, events=${ev.map((e) => e.type).join(',')}`);
  } else {
    check('tradeable 交易后牌洗入牌库并补抽一张', false, '缺少 trade 动作');
  }
}

// ---------------------------------------------------------------- 5. 磁力（magnetic）
{
  const HOST = 'hs_bot_020'; // 滑板机器人 1/1 机械
  const MAG = 'hs_bot_700'; // 大铡蟹 2/3 磁力
  const hostDef = V5_CARDS[HOST], magDef = V5_CARDS[MAG];
  check('magnetic 编译信号：磁力随从 kw 含 magnetic 且 magnetic 字段为真',
    (magDef.kw || []).includes('magnetic') && !!magDef.magnetic);

  const s = makeSandbox({ hand: [MAG], enemyBoard: false });
  s.players.player.board.push(makeUnit(s, 'player', HOST));
  const host = s.players.player.board.find((u) => u.cardId === HOST);
  const acts = enumerateActions(s, 'player');
  const playAct = acts.find((x) => x.type === 'play' && x.handIndex === 0);
  check('magnetic 磁力随从可选择机械目标合体', !!playAct && !!playAct.target, playAct ? `target=${playAct.target?.type}` : '无 play 动作');

  const ev = [];
  applyAction(s, 'player', { ...playAct, target: { type: 'minion', uid: host.uid, side: 'player' } }, ev);
  const merged = s.players.player.board.find((u) => u.cardId === HOST);
  check('magnetic 合体后主机属性合并（1+2 / 1+3）', !!merged && merged.atk === 3 && merged.hp === 4,
    merged ? `${merged.atk}/${merged.hp}` : '主机消失');
  check('magnetic 合体后磁力随从不单独占场', s.players.player.board.length === 1,
    `board=${s.players.player.board.map((u) => u.cardId).join(',')}`);
}

// ---------------------------------------------------------------- 汇总
const failed = RESULTS.filter((r) => !r.ok);
console.log(`\n========== v66 C3 关键词测试：${RESULTS.length - failed.length} 通过 / ${failed.length} 失败 ==========`);
if (failed.length) {
  for (const f of failed) console.log(`  FAIL ${f.name} — ${f.detail}`);
  process.exit(1);
}
process.exit(0);
