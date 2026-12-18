// KAMIDAI v66 · 关键词 A 包引擎运行期效果 + 编译器 emit 自动化单测
// 覆盖：excavate（发掘）/ finale（压轴）/ tourist（游客）/ fabled（奇闻）
// 用法：node scripts/v66-kw-a-test.mjs
// 判定：构造真实卡牌 + 对局场景，真跑引擎状态变化后断言；退出码：存在失败 → 1。
import { V5_CARDS } from '../src/v5/cards.js';
import {
  createBattle, applyAction, makeCardInstance, cardCost,
} from '../src/v5/engine.js';

let passed = 0, failed = 0;
const group = { excavate: 0, finale: 0, tourist: 0, fabled: 0 };
function check(cond, msg, kw) {
  if (cond) { passed++; group[kw]++; }
  else { failed++; if (failed <= 40) console.error('  ✗ FAIL:', msg); }
}

// ---------------------------------------------------------------- 脚手架
const FILLER = 'n_foxcub'; // 1/1/2 白板随从
function sandbox() {
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: [], enemyDeck: [], seed: 20261219, playerHp: 30, enemyHp: 30 });
  const me = s.players.player, en = s.players.enemy;
  me.hand = []; en.hand = []; me.board = []; en.board = []; me.deck = []; en.deck = [];
  me.maxMana = 30; me.mana = 30; en.maxMana = 30; en.mana = 30;
  me.hp = me.maxHp = 30; en.hp = en.maxHp = 30; me.armor = 0; en.armor = 0;
  me.weapon = null; en.weapon = null; me.secrets = []; en.secrets = [];
  me.excavateCount = 0; me.cardsPlayedThisTurn = 0;
  for (const sd of ['player', 'enemy']) {
    const inst = makeCardInstance(s, FILLER, false);
    const u = {
      uid: s.uid++, cardId: inst.cardId, upgraded: false, name: inst.name, cost: inst.cost,
      cls: inst.cls, rarity: inst.rarity, atk: inst.atk, hp: inst.hp, maxHp: inst.hp,
      kw: {}, effects: inst.effects, text: inst.text, justPlayed: false, attacksThisTurn: 0, frozen: false, token: false,
    };
    s.players[sd].board.push(u);
  }
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}
function targetFor(s, defc) {
  if (!defc) return null;
  const me = s.players.player, en = s.players.enemy;
  switch (defc.target) {
    case 'enemyMinion': case 'anyMinion': return en.board[0] ? { type: 'minion', uid: en.board[0].uid, side: 'enemy' } : null;
    case 'friendlyMinion': return me.board[0] ? { type: 'minion', uid: me.board[0].uid, side: 'player' } : null;
    case 'enemyCharacter': return { type: 'hero', side: 'enemy' };
    case 'friendlyCharacter': return { type: 'hero', side: 'player' };
    default: return null;
  }
}
function play(s, side, cardId, target = null) {
  const full = cardId.startsWith('hs_') ? cardId : 'hs_' + cardId;
  const defc = V5_CARDS[full] || V5_CARDS[cardId] || null;
  const inst = makeCardInstance(s, defc ? defc.id : full, false);
  s.players[side].hand.push(inst);
  const idx = s.players[side].hand.length - 1;
  const ev = [];
  applyAction(s, side, { type: 'play', handIndex: idx, target: target || targetFor(s, defc), option: 0, pos: 0 }, ev);
  return { inst, ev };
}
const def = (id) => V5_CARDS['hs_' + id];

// ================================================================ 1. 发掘 excavate
console.log('\n■ 发掘（excavate）：发现宝藏、费用-1、次数累计与“发掘过两次”条件');
{
  // 1.1 打出狗头人矿工：发掘一张宝藏置入手牌，次数=1，费用降低
  const s = sandbox();
  play(s, 'player', 'ww_001');
  const me = s.players.player;
  check(me.hand.length === 1, '发掘：打出【狗头人矿工】后宝藏置入手牌（手牌数=' + me.hand.length + '）', 'excavate');
  check(me.excavateCount === 1, '发掘：发掘次数累计为 1（excavateCount=' + me.excavateCount + '）', 'excavate');
  const inst = me.hand[0];
  const cost = cardCost(s, 'player', inst);
  check(cost <= Math.max(0, inst.cost - 1), '发掘：宝藏费用降低 1（有效费用=' + cost + '，基础费用=' + inst.cost + '）', 'excavate');

  // 1.2 连续两次发掘（向下深挖：伤害+发掘；低温贮藏：冻结+发掘），次数=2，两张宝藏都到手
  const s2 = sandbox();
  play(s2, 'player', 'deep_009');
  play(s2, 'player', 'ww_009');
  const me2 = s2.players.player;
  check(me2.excavateCount === 2, '发掘：连续两次发掘后次数为 2（excavateCount=' + me2.excavateCount + '）', 'excavate');
  check(me2.hand.length === 2, '发掘：两张宝藏均置入手牌（手牌数=' + me2.hand.length + '）', 'excavate');

  // 1.3 条件 excavateCountGE(2)：未发掘两次时战吼变形不触发；已发掘两次时敌方随从变形为 1/1 鱼人
  const s3 = sandbox();
  play(s3, 'player', 'deep_007');
  const enemyFiller3 = s3.players.enemy.board[0];
  check(enemyFiller3 && enemyFiller3.atk === 1 && enemyFiller3.hp === 2, '发掘：未发掘两次时【无畏爵士芬利】变形不触发（敌方随从仍为 1/2）', 'excavate');

  const s4 = sandbox();
  s4.players.player.excavateCount = 2;
  play(s4, 'player', 'deep_007');
  const enemyFiller4 = s4.players.enemy.board[0];
  check(enemyFiller4 && enemyFiller4.atk === 1 && enemyFiller4.hp === 1, '发掘：已发掘两次时战吼触发，敌方随从变形为 1/1 鱼人', 'excavate');
}

// ================================================================ 2. 压轴 finale
console.log('\n■ 压轴（finale）：本回合未使用其他牌不触发；使用过其他牌触发额外效果');
{
  // 2.1 首张牌打出：音乐治疗师的“获得吸血”压轴不触发
  const s5 = sandbox();
  play(s5, 'player', 'etc_325');
  const unit5 = s5.players.player.board.find((u) => u.cardId === 'hs_etc_325');
  check(unit5 && !unit5.kw.lifesteal, '压轴：首张牌打出时【音乐治疗师】未获得吸血（压轴未触发）', 'finale');

  // 2.2 先打一张其他牌，再打压轴牌：吸血获得
  const s6 = sandbox();
  play(s6, 'player', FILLER);
  play(s6, 'player', 'etc_325');
  const unit6 = s6.players.player.board.find((u) => u.cardId === 'hs_etc_325');
  check(unit6 && !!unit6.kw.lifesteal, '压轴：先使用其他牌后【音乐治疗师】获得吸血（压轴触发）', 'finale');

  // 2.3 法术压轴【混乱品味】：首个牌只造成 2 点伤害，不发现邪能法术；先打其他牌后额外发现一张邪能法术
  const s7 = sandbox();
  play(s7, 'player', 'etc_394');
  check(s7.players.player.hand.length === 0, '压轴：首张牌打出时【混乱品味】不发现邪能法术（手牌数=' + s7.players.player.hand.length + '）', 'finale');

  const s8 = sandbox();
  play(s8, 'player', FILLER);
  play(s8, 'player', 'etc_394');
  check(s8.players.player.hand.length === 1, '压轴：先使用其他牌后【混乱品味】额外发现一张邪能法术（手牌数=' + s8.players.player.hand.length + '）', 'finale');
}

// ================================================================ 3. 游客 tourist
console.log('\n■ 游客（tourist）：职业身份标签 + 本体战吼/回合效果落地');
{
  // 3.1 【湍流元素特布勒斯】：标签 tourist=true；战吼使友方随从 +1/+1
  const s9 = sandbox();
  const before = s9.players.player.board[0];
  const bAtk = before.atk, bHp = before.hp;
  check(def('work_013').tourist === true, '游客：【湍流元素特布勒斯】携带 tourist 身份标签', 'tourist');
  play(s9, 'player', 'work_013');
  const after = s9.players.player.board.find((u) => u.uid === before.uid);
  check(after && after.atk === bAtk + 1 && after.hp === bHp + 1, '游客：战吼使友方随从 +1/+1（' + bAtk + '/' + bHp + ' → ' + after.atk + '/' + after.hp + '）', 'tourist');

  // 3.2 【饥饿食客哈姆】：标签 tourist=true；回合结束时增益友方随从
  const s10 = sandbox();
  check(def('vac_340').tourist === true, '游客：【饥饿食客哈姆】携带 tourist 身份标签', 'tourist');
  play(s10, 'player', 'vac_340');
  applyAction(s10, 'player', { type: 'end' });
  const buffed = s10.players.player.board.some((u) => u.hp > 2);
  check(buffed, '游客：回合结束时友方随从获得 +2/+2 增益', 'tourist');

  // 3.3 【扣子】：标签 tourist=true；战吼抽派系法术效果存在并可结算
  const s11 = sandbox();
  check(def('vac_437').tourist === true, '游客：【扣子】携带 tourist 身份标签', 'tourist');
  const drawFx = (def('vac_437').effects || []).some((e) => e.op === 'draw');
  check(drawFx, '游客：【扣子】战吼抽牌效果已编译落地', 'tourist');

  // 3.4 全量 13 张游客牌标签齐全
  const touristIds = ['vac_336', 'vac_340', 'vac_413', 'vac_424', 'vac_437', 'vac_450', 'vac_501', 'vac_503', 'vac_507', 'vac_519', 'vac_957', 'work_013', 'work_063'];
  const missingTourist = touristIds.filter((id) => !def(id) || def(id).tourist !== true);
  check(missingTourist.length === 0, '游客：13 张游客牌全部携带 tourist 标签（缺失：' + missingTourist.join(',') + '）', 'tourist');
}

// ================================================================ 4. 奇闻 fabled
console.log('\n■ 奇闻（fabled）：传说专属标签 + 本体战吼/亡语效果落地');
{
  // 4.1 【游侠将军希尔瓦娜斯】：标签 fabled=true；战吼对所有敌人造成 2 点伤害
  const s12 = sandbox();
  check(def('time_609').fabled === true, '奇闻：【游侠将军希尔瓦娜斯】携带 fabled 标签', 'fabled');
  const heroBefore = s12.players.enemy.hp;
  play(s12, 'player', 'time_609');
  check(s12.players.enemy.hp === heroBefore - 2, '奇闻：战吼对敌方英雄造成 2 点伤害（' + heroBefore + ' → ' + s12.players.enemy.hp + '）', 'fabled');

  // 4.2 【高山之王穆拉丁】：标签 fabled=true；突袭关键词保留
  check(def('time_209').fabled === true, '奇闻：【高山之王穆拉丁】携带 fabled 标签', 'fabled');
  check((def('time_209').kw || []).includes('rush'), '奇闻：【高山之王穆拉丁】突袭关键词保留', 'fabled');

  // 4.3 【血斗士洛戈什】：标签 fabled=true；亡语效果已编译
  check(def('time_850').fabled === true, '奇闻：【血斗士洛戈什】携带 fabled 标签', 'fabled');
  const dr = (def('time_850').effects || []).some((e) => e.trigger === 'deathrattle');
  check(dr, '奇闻：【血斗士洛戈什】亡语效果已编译落地', 'fabled');

  // 4.4 全量 11 张奇闻牌标签齐全；他牌引用“奇闻随从”的【姆诺兹多】不标记为 fabled
  const fabledIds = ['time_005', 'time_009', 'time_020', 'time_209', 'time_211', 'time_609', 'time_619', 'time_850', 'time_852', 'time_875', 'time_890'];
  const missingFabled = fabledIds.filter((id) => !def(id) || def(id).fabled !== true);
  check(missingFabled.length === 0, '奇闻：11 张奇闻牌全部携带 fabled 标签（缺失：' + missingFabled.join(',') + '）', 'fabled');
  check(def('tot_332').fabled !== true, '奇闻：【姆诺兹多】仅引用“奇闻随从”类别，自身不标记 fabled', 'fabled');
}

// ---------------------------------------------------------------- 汇总
console.log('\n========== v66 关键词 A 包测试结果 ==========');
console.log(`发掘 excavate：${group.excavate} 条断言`);
console.log(`压轴 finale：${group.finale} 条断言`);
console.log(`游客 tourist：${group.tourist} 条断言`);
console.log(`奇闻 fabled：${group.fabled} 条断言`);
console.log(`合计：${passed} 通过 / ${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
