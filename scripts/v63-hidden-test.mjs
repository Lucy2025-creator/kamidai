// v6.3 隐藏信息协议自检：
// 1) 只改对手隐藏区域（手牌/牌库/英雄牌/奥秘身份）→ stateFeatures 必须完全一致（证明不偷看）
// 2) determinizeHidden 保持公开张数不变，但替换隐藏内容
// 3) 未知对手卡组条件下，expertChooseAction / estimateWinrate 正常运行且有耗时上限
import { createBattle, cloneState, enumerateActions, applyAction } from '../src/v5/engine.js';
import { stateFeatures, determinizeHidden, rolloutState, expertChooseAction, estimateWinrate } from '../src/v5/expert.js';
import { V5_CARDS, V5_CARD_LIST, STARTER_DECKS } from '../src/v5/cards.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };

const secretCards = V5_CARD_LIST.filter((c) => c && c.secret && !c.token);
console.log('秘密牌总数', secretCards.length, secretCards.slice(0, 3).map((c) => c.id + ':' + c.cls));

const st = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: STARTER_DECKS.warrior, enemyDeck: STARTER_DECKS.mage, seed: 4242 });
// 让玩家先打 2 个回合（对手只结束回合），形成「对手手牌/牌库都有牌」的中局
for (let t = 0; t < 2; t++) {
  let inner = 0;
  while (!st.winner && st.active === 'player' && inner++ < 8) {
    const acts = enumerateActions(st, 'player', { positions: false });
    const play = acts.find((a) => a.type === 'play');
    if (!play) break;
    applyAction(st, 'player', play, null);
  }
  if (!st.winner) applyAction(st, 'player', { type: 'end' }, null);
  if (!st.winner) applyAction(st, 'enemy', { type: 'end' }, null);
}
console.log('中局 turn', st.turn, 'enemy hand', st.players.enemy.hand.length, 'enemy deck', st.players.enemy.deck.length, 'player board', st.players.player.board.length);
ok(st.players.enemy.hand.length >= 2 && st.players.enemy.deck.length >= 10, '构造出对手有手牌/牌库的中局');

const f0 = stateFeatures(st, 'player');

// 构造两个「对手隐藏信息完全不同、公开信息完全一致」的状态
const sA = cloneState(st), sB = cloneState(st);
const foeA = sA.players.enemy, foeB = sB.players.enemy;
const allIds = Object.keys(V5_CARDS).filter((id) => V5_CARDS[id] && !V5_CARDS[id].token && V5_CARDS[id].type !== 'hero' && id !== 'coin');
const pickStrong = allIds.filter((id) => (V5_CARDS[id].cost || 0) >= 7).slice(0, 10);
const pickWeak = allIds.filter((id) => (V5_CARDS[id].cost || 0) <= 1).slice(0, 10);
let k = 0;
// A: 手牌/牌库全部换成高费强牌
foeA.hand = foeA.hand.map((c) => (c.cardId === 'coin' ? c : { ...c, cardId: pickStrong[k++ % pickStrong.length] }));
foeA.deck = foeA.deck.map((c, i) => ({ ...c, cardId: pickStrong[(i + 3) % pickStrong.length] }));
foeA.heroCard = { cardId: pickStrong[0] };
// B: 手牌/牌库全部换成低费牌 + 不同顺序
foeB.hand = foeB.hand.map((c) => (c.cardId === 'coin' ? c : { ...c, cardId: pickWeak[k++ % pickWeak.length] }));
foeB.deck = foeB.deck.map((c, i) => ({ ...c, cardId: pickWeak[(i + 1) % pickWeak.length] })).reverse();
foeB.heroCard = null;
// 奥秘：两边都是 1 张（公开数量一致），身份不同（隐藏信息不同）
const mageSecrets = secretCards.filter((c) => c.cls === 'mage');
foeA.secrets = [{ cardId: mageSecrets[0].id, name: mageSecrets[0].name, when: 'enemySpell', effects: [] }];
foeB.secrets = [{ cardId: mageSecrets[1].id, name: mageSecrets[1].name, when: 'enemyMinionPlayed', effects: [] }];
const fA = stateFeatures(sA, 'player'), fB = stateFeatures(sB, 'player');
let maxDiff = 0; for (let i = 0; i < f0.length; i++) maxDiff = Math.max(maxDiff, Math.abs(fA[i] - fB[i]));
ok(maxDiff < 1e-9, `隐藏信息完全不影响特征（A/B 公开信息一致、隐藏信息完全不同，最大差异 ${maxDiff}，16 维：${f0.length}）`);

// 公开信息仍然有效：手牌张数变化 → 特征变化
const sC = cloneState(st); sC.players.enemy.hand.push({ ...sC.players.enemy.hand[0], uid: 99999 });
const fC = stateFeatures(sC, 'player');
let pubDiff = 0; for (let i = 0; i < f0.length; i++) pubDiff = Math.max(pubDiff, Math.abs(fC[i] - f0[i]));
ok(pubDiff > 1e-6, `公开信息（对手手牌张数）变化会影响特征（最大差异 ${pubDiff.toFixed(3)}）`);

// determinizeHidden：张数保持、内容替换、对手手牌不再等于真实手牌
const mkR = () => { let x = 987654321; return () => { x = (x + 0x6D2B79F5) | 0; let t = Math.imul(x ^ (x >>> 15), x | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const d = cloneState(st);
const beforeHand = d.players.enemy.hand.length, beforeDeck = d.players.enemy.deck.length, beforeSecrets = (d.players.enemy.secrets || []).length;
determinizeHidden(d, 'player', mkR());
ok(d.players.enemy.hand.length === beforeHand && d.players.enemy.deck.length === beforeDeck && (d.players.enemy.secrets || []).length === beforeSecrets, 'determinizeHidden 保持对手手牌/牌库/奥秘张数');
const sameHand = d.players.enemy.hand.every((c, i) => c.cardId === st.players.enemy.hand[i].cardId);
ok(!sameHand, 'determinizeHidden 替换了对手隐藏手牌内容');
ok(d.players.player.hand.every((c, i) => c.cardId === st.players.player.hand[i].cardId), '己方手牌（自己可见）保持不变');
ok(d.players.player.board.length === st.players.player.board.length && d.players.enemy.hp === st.players.enemy.hp, '公开区域保持不变');
// determinize 后再取特征：与真实状态特征一致（隐藏采样不影响特征）
const fd = stateFeatures(d, 'player');
let dDiff = 0; for (let i = 0; i < f0.length; i++) dDiff = Math.max(dDiff, Math.abs(fd[i] - f0[i]));
ok(dDiff < 1e-9, `determinize 后特征不变（最大差异 ${dDiff}）`);

// rollout 仍能打出结果
const r1 = rolloutState(st, 'player', 12345);
ok(r1 && (r1.win === 1 || r1.win === 0.5 || r1.win === 0) && Number.isFinite(r1.score), `rolloutState 正常（win=${r1.win} score=${Math.round(r1.score)}）`);

// 性能
const t0 = Date.now(); const a = expertChooseAction(st, 'player', { rollouts: 2, candidates: 6, budgetMs: 300, maxTurns: 28, maxSteps: 320 }); const dt = Date.now() - t0;
ok(!!a && dt < 1500, `expertChooseAction 耗时 ${dt}ms，动作 ${a.type}${a.handIndex != null ? '(' + st.players.player.hand[a.handIndex]?.cardId + ')' : ''}`);
const t1 = Date.now(); const wr = estimateWinrate(st, 'player', { budgetMs: 120, samples: 8 }); const dt1 = Date.now() - t1;
ok(wr && wr.winrate > 0 && wr.winrate < 1 && dt1 < 800, `estimateWinrate 耗时 ${dt1}ms，胜率 ${wr.winrate}（样本 ${wr.samples}）`);

console.log(`\n[hidden-info-test] ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);