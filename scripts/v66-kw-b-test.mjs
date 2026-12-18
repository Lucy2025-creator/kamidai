// KAMIDAI v66 · 关键词 B 自动化测试：quickdraw（快枪）/ overheal（过量治疗）
//
// 用法：
//   node scripts/v66-kw-b-test.mjs
//
// 覆盖：
//   1) 快枪牌本回合抽到并立即打出 → 额外效果真的触发（自我免疫 / 额外伤害命中敌方）
//   2) 快枪牌非本回合抽到 → 额外效果不触发
//   3) 过量治疗：受伤随从被治疗超过生命上限 → onOverheal 额外效果触发（攻击力 / 召唤衍生物）
//   4) 过量治疗：治疗未超过生命上限 → 不触发
//   5) 静态核对：编译器已为所有「快枪：」「过量治疗：」标签牌 emit 对应 trigger

import { V5_CARDS } from '../src/v5/cards.js';
import { createBattle, applyAction, makeCardInstance } from '../src/v5/engine.js';

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) { passed++; } else { failed++; console.error('  ✗ FAIL:', msg); }
}

// ---------------------------------------------------------------- 沙盒构造
function freshSandbox() {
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
function handCard(s, cardId) {
  const inst = makeCardInstance(s, cardId, false);
  s.players.player.hand.push(inst);
  return inst;
}
function playHand(s, handIndex, target) {
  applyAction(s, 'player', { type: 'play', handIndex, target: target || null }, null);
}
function playerBoard(s) { return s.players.player.board; }

// ---------------------------------------------------------------- 1. 快枪：本回合抽到打出 → 触发额外效果
// 银蛇：快枪 → 在本回合中获得免疫（自我 addKw，触发后随从带 immune 关键词）
{
  const s = freshSandbox();
  const inst = handCard(s, 'hs_ww_808');
  inst._drawnThisTurn = true; // 本回合抽到
  playHand(s, 0);
  const u = playerBoard(s).find((x) => x.cardId === 'hs_ww_808');
  ok(!!u && u.kw.immune === true, '快枪：本回合抽到打出后获得免疫（quickdraw 额外效果触发）');
}

// 亮石旋岩虫：快枪 → 造成 5 点伤害（敌方随从空场时随机命中敌方英雄）
{
  const s = freshSandbox();
  const inst = handCard(s, 'hs_deep_024');
  inst._drawnThisTurn = true;
  const ehp0 = s.players.enemy.hp;
  playHand(s, 0);
  ok(s.players.enemy.hp < ehp0, '快枪：本回合抽到打出后额外伤害命中敌方英雄');
}

// ---------------------------------------------------------------- 2. 快枪：非本回合抽到 → 不触发
{
  const s = freshSandbox();
  const inst = handCard(s, 'hs_ww_808');
  inst._drawnThisTurn = false; // 不是本回合抽到
  playHand(s, 0);
  const u = playerBoard(s).find((x) => x.cardId === 'hs_ww_808');
  ok(!u || u.kw.immune !== true, '快枪：非本回合抽到不触发，随从未获得免疫');
}
{
  const s = freshSandbox();
  const inst = handCard(s, 'hs_deep_024');
  inst._drawnThisTurn = false;
  const ehp0 = s.players.enemy.hp;
  playHand(s, 0);
  ok(s.players.enemy.hp === ehp0, '快枪：非本回合抽到不造成额外伤害');
}

// ---------------------------------------------------------------- 3. 过量治疗：治疗超过生命上限 → 触发
// 神圣勇士：过量治疗 → 获得 +2 攻击力
{
  const s = freshSandbox();
  handCard(s, 'hs_at_011');
  playHand(s, 0);
  const u = playerBoard(s).find((x) => x.cardId === 'hs_at_011');
  ok(!!u, '过量治疗：神圣勇士成功上场');
  if (u) {
    u.hp = 1; // 受伤到 1 血（上限 4，缺 3）
    const atkBefore = u.atk;
    handCard(s, 'hs_at_055'); // 快速治疗：恢复 5 点生命值
    playHand(s, 0, { type: 'minion', side: 'player', uid: u.uid });
    ok(u.atk > atkBefore, '过量治疗：治疗超过生命上限后触发 +2 攻击力');
  }
}

// 法力晶簇：过量治疗 → 召唤一个 2/2 水晶衍生物
{
  const s = freshSandbox();
  handCard(s, 'hs_cfm_606');
  playHand(s, 0);
  const u = playerBoard(s).find((x) => x.cardId === 'hs_cfm_606');
  ok(!!u, '过量治疗：法力晶簇成功上场');
  if (u) {
    u.hp = 1;
    handCard(s, 'hs_at_055');
    playHand(s, 0, { type: 'minion', side: 'player', uid: u.uid });
    const token = playerBoard(s).find((x) => x.cardId === 'hs_cfm_606t');
    ok(!!token, '过量治疗：超过生命上限后召唤 2/2 水晶衍生物');
  }
}

// ---------------------------------------------------------------- 4. 过量治疗：未超过生命上限 → 不触发
{
  const s = freshSandbox();
  handCard(s, 'hs_at_011');
  playHand(s, 0);
  const u = playerBoard(s).find((x) => x.cardId === 'hs_at_011');
  ok(!!u, '过量治疗：神圣勇士成功上场（未过量场景）');
  if (u) {
    u.hp = u.maxHp - 3; // 缺 3 点，只需要回 3
    const atkBefore = u.atk;
    handCard(s, 'hs_av_330'); // 纳鲁的赐福：为所有角色恢复 3 点生命值
    playHand(s, 0, null);
    ok(u.atk === atkBefore, '过量治疗：治疗未超过生命上限不触发额外攻击力');
  }
}

// ---------------------------------------------------------------- 5. 静态核对：编译器 emit 信号齐全
function collectFx(card) {
  const out = [];
  const push = (e) => { if (e && (e.op || e.trigger)) out.push(e); };
  (card.effects || []).forEach(push);
  (card.combo || []).forEach(push);
  for (const opt of card.chooseOne || []) (opt.effects || []).forEach(push);
  return out;
}
const baseCards = Object.values(V5_CARDS).filter((c) => c && !String(c.id).endsWith('+'));

const qd = baseCards.filter((c) => /快枪[：:]/.test(c.text || ''));
const qdMissing = qd.filter((c) => !collectFx(c).some((e) => e.trigger === 'quickdraw'));
ok(qdMissing.length === 0, `编译器：全部 ${qd.length} 张「快枪：」牌 emit quickdraw trigger（缺 ${qdMissing.length}）`);

const oh = baseCards.filter((c) => /过量治疗[：:]/.test(c.text || ''));
const ohMissing = oh.filter((c) => !collectFx(c).some((e) => e.trigger === 'onOverheal'));
ok(ohMissing.length === 0, `编译器：全部 ${oh.length} 张「过量治疗：」牌 emit onOverheal trigger（缺 ${ohMissing.length}）`);

// ---------------------------------------------------------------- 汇总
console.log(`\n========== v66 关键词 B 测试结果 ==========`);
console.log(`通过：${passed}  失败：${failed}`);
if (failed > 0) process.exit(1);
