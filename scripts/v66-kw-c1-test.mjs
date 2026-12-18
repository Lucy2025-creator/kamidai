// v66 C1 包：dormant（休眠）/ reborn（复生）/ colossal（巨型）引擎落地与回归单测
// 全部断言直接跑引擎状态：出牌 → 观察 board/单位字段/可攻击目标/复活与肢体衍生物。
import { V5_CARDS } from '../src/v5/cards.js';
import {
  createBattle, applyAction, enumerateActions, makeCardInstance,
  applyEffects, attackersFor, targetsFor, findUnit,
} from '../src/v5/engine.js';

let pass = 0;
let fail = 0;
const fails = [];
function check(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; fails.push(`${name} :: ${detail}`); console.log(`  ✗ ${name} :: ${detail}`); }
}

function sandbox() {
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: [], enemyDeck: [], seed: 1 });
  const me = s.players.player, en = s.players.enemy;
  me.hand = []; en.hand = []; me.board = []; en.board = []; me.deck = []; en.deck = [];
  me.maxMana = 30; me.mana = 30; en.maxMana = 30; en.mana = 30;
  me.hp = me.maxHp = 30; en.hp = en.maxHp = 30; me.armor = 0; en.armor = 0;
  me.weapon = null; en.weapon = null; me.secrets = []; en.secrets = [];
  me.quest = null; en.quest = null; me.location = null; en.location = null;
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}

function playCard(s, side, cardId) {
  const me = s.players[side];
  const inst = makeCardInstance(s, cardId, false);
  me.hand.push(inst);
  const acts = enumerateActions(s, side);
  const a = acts.find((x) => x.type === 'play' && x.handIndex === me.hand.length - 1);
  if (!a) return null;
  applyAction(s, side, a, []);
  return inst;
}

function findBoard(s, side, cardId) {
  return s.players[side].board.find((u) => u.cardId === cardId) || null;
}
function boardByUid(s, side, uid) {
  return s.players[side].board.find((u) => u.uid === uid) || null;
}
function passTurn(s) {
  applyAction(s, 'player', { type: 'end' }, []);
  applyAction(s, 'enemy', { type: 'end' }, []);
}

// ---------------------------------------------------------- dormant 休眠
console.log('\n[dormant] 休眠牌进入休眠 / 回合递减唤醒 / 休眠中不可攻击不可被指定');
{
  const s = sandbox();
  const inst = playCard(s, 'player', 'hs_tsc_657'); // 嗜睡的藻农：起始休眠 2 回合，突袭
  check('休眠牌成功打出', !!inst, inst ? '' : 'makeCardInstance 未产出手牌');
  const u = findBoard(s, 'player', 'hs_tsc_657');
  check('打出后单位进入休眠', !!u && u.dormant === true, u ? `dormant=${u.dormant} turns=${u.dormantTurns}` : 'board 无该随从');
  check('休眠回合数为 2', !!u && u.dormantTurns === 2, u ? `turns=${u.dormantTurns}` : '');

  const atk = attackersFor(s, 'player').map((a) => a.uid);
  check('休眠单位本回合不能攻击', !!u && !atk.includes(u.uid), `attackers=${JSON.stringify(atk)}`);
  const tgt = targetsFor(s, 'enemy', 'anyMinion').map((t) => t.uid);
  check('休眠单位不能被敌方指定', !!u && !tgt.includes(u.uid), `targets=${JSON.stringify(tgt)}`);

  // 第一个完整回合后：2 → 1，仍休眠
  passTurn(s);
  let u2 = boardByUid(s, 'player', u.uid);
  check('第一回合后仍在休眠且回合数递减', !!u2 && u2.dormant === true && u2.dormantTurns === 1, u2 ? `dormant=${u2.dormant} turns=${u2.dormantTurns}` : '单位已离场');
  // 第二个完整回合后：1 → 0，唤醒
  passTurn(s);
  u2 = boardByUid(s, 'player', u.uid);
  check('两个回合后唤醒', !!u2 && u2.dormant !== true && (u2.dormantTurns === 0 || u2.dormantTurns == null), u2 ? `dormant=${u2.dormant} turns=${u2.dormantTurns}` : '单位已离场');
  const atk2 = attackersFor(s, 'player').map((a) => a.uid);
  check('唤醒后可攻击（突袭不限制休眠解除后的攻击）', !!u2 && atk2.includes(u2.uid), `attackers=${JSON.stringify(atk2)}`);
}

// 第二个休眠牌：回合数取自文本（1 回合）
{
  const s = sandbox();
  playCard(s, 'player', 'hs_edr_840t1'); // 鸦魔之种：休眠 1 回合
  const u = findBoard(s, 'player', 'hs_edr_840t1');
  check('1 回合休眠牌落地 dormant=1', !!u && u.dormant === true && u.dormantTurns === 1, u ? `dormant=${u.dormant} turns=${u.dormantTurns}` : 'board 无该随从');
  passTurn(s);
  const u2 = boardByUid(s, 'player', u.uid);
  check('1 回合后唤醒', !!u2 && u2.dormant !== true, u2 ? `dormant=${u2.dormant}` : '单位已离场');
}

// ---------------------------------------------------------- reborn 复生
console.log('\n[reborn] 复生随从死亡后 1 血复活一次 / 赋予复生关键词生效');
{
  const s = sandbox();
  playCard(s, 'player', 'hs_vac_514t'); // 恐惧猎犬：1/1 自带复生
  const u = findBoard(s, 'player', 'hs_vac_514t');
  check('自带复生随从在场上', !!u, u ? '' : 'board 无该随从');
  check('单位携带 reborn 关键词', !!u && !!u.kw && u.kw.reborn === true, u ? `kw=${JSON.stringify(u.kw)}` : '');

  const ref = { type: 'minion', uid: u.uid, side: 'player' };
  applyEffects(s, 'player', [{ op: 'damage', t: 'target', v: 99 }], ref, []);
  const revived = findBoard(s, 'player', 'hs_vac_514t');
  check('死亡后以 1 血复活一次', !!revived && revived.hp === 1, revived ? `hp=${revived.hp} _reborned=${revived._reborned}` : '未复活');
  check('复活后复生标记已消耗', !!revived && !revived.kw.reborn && revived._reborned === true, revived ? `kw.reborn=${revived.kw.reborn} _reborned=${revived._reborned}` : '');

  // 再次死亡：不再复活
  const ref2 = { type: 'minion', uid: revived.uid, side: 'player' };
  applyEffects(s, 'player', [{ op: 'damage', t: 'target', v: 99 }], ref2, []);
  const again = findBoard(s, 'player', 'hs_vac_514t');
  check('第二次死亡不再复活', !again, again ? `hp=${again.hp}` : '已离场');
}

// 赋予复生关键词（addKw reborn）对普通随从生效
{
  const s = sandbox();
  playCard(s, 'player', 'n_foxcub'); // 稻荷小狐 1/2，无关键词
  const u = findBoard(s, 'player', 'n_foxcub');
  check('普通随从在场上', !!u, '');
  const ref = { type: 'minion', uid: u.uid, side: 'player' };
  applyEffects(s, 'player', [{ op: 'addKw', t: 'target', kw: 'reborn' }], ref, []);
  check('addKw reborn 赋予成功', !!u && u.kw && u.kw.reborn === true, `kw=${JSON.stringify(u.kw)}`);
  applyEffects(s, 'player', [{ op: 'damage', t: 'target', v: 99 }], ref, []);
  const revived = findBoard(s, 'player', 'n_foxcub');
  check('被赋予复生的随从死亡后 1 血复活', !!revived && revived.hp === 1 && revived._reborned === true, revived ? `hp=${revived.hp} _reborned=${revived._reborned}` : '未复活');
}

// ---------------------------------------------------------- colossal 巨型
console.log('\n[colossal] 打出巨型牌生成附属肢体衍生物 / 属性正确 / 可攻击');
{
  const s = sandbox();
  playCard(s, 'player', 'hs_story_11_blackwaterbehemoth'); // 黑水巨鳗：巨型+1（dyn 肢体兜底）
  const body = s.players.player.board.filter((u) => u.cardId !== 'hs_story_11_blackwaterbehemoth');
  check('巨型牌本体在场', !!findBoard(s, 'player', 'hs_story_11_blackwaterbehemoth'), '');
  check('生成 1 个附属肢体衍生物', body.length === 1, `肢体数=${body.length}`);
  const limb = body[0];
  check('肢体衍生物属性正确（3/3）', !!limb && limb.atk === 3 && limb.hp === 3, limb ? `${limb.atk}/${limb.hp} ${limb.name}` : '无肢体');
  check('肢体衍生物可被引擎识别为场上随从', !!limb && limb.type === 'minion', limb ? `type=${limb.type}` : '');
  // 经过一回合，肢体入场限制解除，可攻击
  passTurn(s);
  const atk = attackersFor(s, 'player').map((a) => a.uid);
  check('肢体衍生物回合后可攻击', !!limb && atk.includes(limb.uid), `attackers=${JSON.stringify(atk)}`);
}

{
  const s = sandbox();
  playCard(s, 'player', 'hs_cata_300'); // 黑血：巨型+3，真实附属肢体牌 t2/t3
  const limbs = s.players.player.board.filter((u) => u.cardId === 'hs_cata_300t2' || u.cardId === 'hs_cata_300t3');
  check('真实附属肢体牌入场（2 个）', limbs.length === 2, `肢体=${limbs.map((u) => u.cardId).join(',')}`);
  check('肢体属性 2/2', limbs.every((u) => u.atk === 2 && u.hp === 2), limbs.map((u) => `${u.atk}/${u.hp}`).join(','));
  passTurn(s);
  const atk = attackersFor(s, 'player').map((a) => a.uid);
  check('真实肢体回合后可攻击', limbs.every((u) => atk.includes(u.uid)), `attackers=${JSON.stringify(atk)}`);
}

// ---------------------------------------------------------- 汇总
console.log(`\n[v66-kw-c1-test] pass=${pass} fail=${fail}`);
if (fail) { for (const f of fails) console.log('  FAIL: ' + f); process.exit(1); }
