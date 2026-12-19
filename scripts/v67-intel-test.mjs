// KAMIDAI v6.7 · 贝叶斯推断模块自检
// 覆盖：
//  ① 后验随揭示更新：概率和=1、排序合理、熵随证据下降
//  ② handDistribution 概率合法（不读取真实手牌字段）
//  ③ nextTurnThreats 字段齐全、概率/伤害合法
//  ④ determinizeFromBelief：手牌/牌库张数不变、已打出牌不重复、填充 id 合法
//  ⑤ 毒化真隐藏字段（Proxy 陷阱/删除）：推断不读隐藏信息，结果逐位一致
//  ⑥ 边界：未知职业 / 无候选 / 库外真实牌组 / 未知卡牌不崩溃
import { createBattle } from '../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  inferOpponentDeck, beliefFor, determinizeFromBelief, clearIntelCache,
} from '../src/v5/deck-intel.js';
import {
  bayesBelief, beliefEntropy, handDistribution, nextTurnThreats,
  extractObserved, countOf, classPoolFallback,
} from '../src/v5/belief.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };

const rngOf = (seed) => { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

const st = createBattle({ heroId: 'warrior', enemyHeroId: 'druid', seed: 4242 });

// ---------- ① 后验随揭示更新 ----------
console.log('\n[1] 后验贝叶斯更新');
{
  const deck = DECK_DB.find((d) => d.heroId === 'druid');
  const uniq = [...new Set(deck.cards)];
  const b0 = bayesBelief(deck.heroId, []);
  const b4 = bayesBelief(deck.heroId, uniq.slice(0, 4));
  const b8 = bayesBelief(deck.heroId, uniq.slice(0, 8));

  const sum0 = b0.decks.reduce((a, d) => a + d.probability, 0);
  const sum8 = b8.decks.reduce((a, d) => a + d.probability, 0);
  ok(Math.abs(sum0 - 1) <= 1e-6, `先验概率和=1（${sum0.toFixed(4)}）`);
  ok(Math.abs(sum8 - 1) <= 1e-6, `后验概率和=1（${sum8.toFixed(4)}）`);

  const ent0 = beliefEntropy(b0.allDecks || b0.decks);
  const ent8 = beliefEntropy(b8.allDecks || b8.decks);
  ok(ent8 <= ent0 + 1e-9, `熵随证据下降：${ent0.toFixed(3)} → ${ent8.toFixed(3)} bits`);

  const top8 = b8.decks[0];
  ok(top8 && top8.deckId === deck.id, `8 张特征牌后 top-1 命中真实牌组（${top8?.deckId}）`);

  // 排序合理：概率单调不增
  const probs = b8.decks.map((d) => d.probability);
  ok(probs.every((p, i) => i === 0 || p <= probs[i - 1] + 1e-9), '后验按概率降序排列');

  // 打出库中不存在的牌 → 该牌组被惩罚但不崩溃
  const bX = bayesBelief('druid', ['hs_nonexistent_card_xyz', 'coin']);
  ok(Array.isArray(bX.decks) && typeof bX.unknownMass === 'number', '未知卡牌安全返回');
}

// ---------- ② handDistribution 概率合法 ----------
console.log('\n[2] 手牌剩余分布');
{
  const deck = DECK_DB.find((d) => d.heroId === 'shaman');
  const observed = [...new Set(deck.cards)].slice(0, 5);
  const belief = bayesBelief(deck.heroId, observed);
  const hd = handDistribution(belief, { handSize: 5, deckSize: 18, topN: 12 });

  ok(hd.summary.hiddenSize === 23, `隐藏区域张数=手牌+牌库（${hd.summary.hiddenSize}）`);
  ok(hd.cards.length > 0, '返回候选牌分布');
  const probValid = hd.cards.every((c) => c.probability >= 0 && c.probability <= 1 && c.expectedCount >= 0);
  ok(probValid, '每张牌概率 ∈ [0,1]、期望数量非负');
  const expSum = hd.cards.reduce((a, c) => a + c.expectedCount, 0);
  ok(expSum <= hd.summary.hiddenSize + 1e-6, `期望数量总和不超过隐藏槽位数（${expSum.toFixed(2)} / ${hd.summary.hiddenSize}）`);
  const idsValid = hd.cards.every((c) => V5_CARDS[c.cardId] && !V5_CARDS[c.cardId].token);
  ok(idsValid, '分布内卡牌均为合法非 token 真实牌');
  // 传说牌规则：候选牌组内传说牌副本已限 1
  const leg = hd.cards.find((c) => c.rarity === 'legendary');
  ok(!leg || leg.copiesLeft <= 1, '传说牌剩余副本 ≤1');
}

// ---------- ③ nextTurnThreats 字段 ----------
console.log('\n[3] 下回合威胁');
{
  const deck = DECK_DB.find((d) => d.heroId === 'mage');
  const belief = bayesBelief(deck.heroId, [...new Set(deck.cards)].slice(0, 4));
  const threats = nextTurnThreats(belief, { handSize: 4, deckSize: 20, maxMana: 5, mana: 5, boardSize: 2 });

  for (const key of ['directDamage', 'aoe', 'secrets', 'boardSwing']) {
    const bucket = threats[key];
    ok(bucket && typeof bucket.probability === 'number' && Array.isArray(bucket.cards), `威胁桶 ${key} 结构完整`);
    ok(bucket.probability >= 0 && bucket.probability <= 1, `威胁桶 ${key} 概率 ∈ [0,1]`);
  }
  ok(threats.nextMana >= 0 && threats.nextMana <= 10, `下回合水晶在 [0,10]（${threats.nextMana}）`);
  ok(['low', 'medium', 'high'].includes(threats.threatLevel), `威胁等级合法（${threats.threatLevel}）`);
  ok(typeof threats.expectedTotalDamage === 'number' && threats.expectedTotalDamage >= 0, '期望总伤害非负');
  ok(typeof threats.notes === 'string' && threats.notes.length > 0, '口径说明已附');
}

// ---------- ④ determinizeFromBelief 约束 ----------
console.log('\n[4] 后验确定化');
{
  const mid = createBattle({ heroId: 'warrior', enemyHeroId: 'druid', seed: 777 });
  // 简单打两个回合形成中局
  for (let t = 0; t < 2; t++) {
    let inner = 0;
    while (!mid.winner && mid.active === 'player' && inner++ < 8) {
      const acts = enumerateActionsLocal(mid, 'player');
      const play = acts.find((a) => a.type === 'play');
      if (!play) break;
      applyLocal(mid, 'player', play);
    }
    if (!mid.winner) applyLocal(mid, 'player', { type: 'end' });
    if (!mid.winner) applyLocal(mid, 'enemy', { type: 'end' });
  }
  const foe = mid.players.enemy;
  const H = foe.hand.length, D = foe.deck.length, S = (foe.secrets || []).length;

  const det = JSON.parse(JSON.stringify(mid));
  determinizeFromBelief(det, 'player', rngOf(12345));
  ok(det.players.enemy.hand.length === H, `确定化后对手手牌张数不变（${H}）`);
  ok(det.players.enemy.deck.length === D, `确定化后对手牌库张数不变（${D}）`);
  ok((det.players.enemy.secrets || []).length === S, '确定化后对手奥秘张数不变');

  // 填充 id 合法、非 token（幸运币是公开信息，保留并排除）
  const allFilled = [...det.players.enemy.hand, ...det.players.enemy.deck].filter((c) => c && c.cardId !== 'coin');
  const valid = allFilled.every((c) => c && V5_CARDS[c.cardId] && !V5_CARDS[c.cardId].token);
  ok(valid, '确定化填充卡牌均为合法非 token 真实牌');

  // 已打出牌不超副本：填充区域内任一牌副本数不超过所选候选牌组副本数（这里用候选池多重集校验）
  const observed = extractObserved(foe);
  const belief = bayesBelief(foe.heroId, observed);
  const chosen = belief.decks[0];
  if (chosen) {
    const filledCount = countOf(allFilled.map((c) => c.cardId));
    let over = 0;
    for (const [id, n] of filledCount) {
      const deckCopies = chosen.count.get(id) || 0;
      if (n > deckCopies) over++;
    }
    ok(over === 0, '确定化填充不超出候选牌组副本数');
  }

  // 两次相同 rng 确定化结果一致
  const detA = JSON.parse(JSON.stringify(mid));
  const detB = JSON.parse(JSON.stringify(mid));
  determinizeFromBelief(detA, 'player', rngOf(999));
  determinizeFromBelief(detB, 'player', rngOf(999));
  const seqA = detA.players.enemy.hand.map((c) => c.cardId).join(',');
  const seqB = detB.players.enemy.hand.map((c) => c.cardId).join(',');
  ok(seqA === seqB, '相同随机源确定化结果可复现');

  // 己方手牌保持不变
  const ownHandSame = det.players.player.hand.every((c, i) => c.cardId === mid.players.player.hand[i].cardId);
  ok(ownHandSame, '己方手牌（自己可见）保持不变');
}

// ---------- ⑤ 毒化真隐藏字段 ----------
console.log('\n[5] 隐藏信息不读取（毒化/删除陷阱）');
{
  const base = inferOpponentDeck(st, 'player');

  // 陷阱 Proxy：访问手牌/牌库/奥秘/英雄牌的任何卡牌身份字段即抛错（公开张数保留）
  const mutant = JSON.parse(JSON.stringify(st));
  const trapCard = () => new Proxy({}, {
    get: (t, p) => {
      if (p === 'cardId' || p === 'name') throw new Error(`隐藏卡牌身份被访问: ${String(p)}`);
      return undefined;
    },
    set: () => true,
  });
  mutant.players.enemy.hand = (st.players.enemy.hand || []).map(() => trapCard());
  mutant.players.enemy.deck = (st.players.enemy.deck || []).map(() => trapCard());
  mutant.players.enemy.heroCard = trapCard();
  mutant.players.enemy.secrets = (st.players.enemy.secrets || []).map(() => trapCard());

  let leaked = false;
  let after = null;
  try { after = inferOpponentDeck(mutant, 'player'); } catch (e) { leaked = true; console.log('    · 异常：', e.message); }
  ok(!leaked, '毒化隐藏字段后推断不抛错（未读取隐藏区域）');
  ok(JSON.stringify(base) === JSON.stringify(after), '隐藏内容替换后推断结果逐位一致');

  // 删除隐藏字段：推断仍安全
  const stripped = JSON.parse(JSON.stringify(st));
  delete stripped.players.enemy.hand;
  delete stripped.players.enemy.deck;
  delete stripped.players.enemy.secrets;
  let crashed = false;
  let res = null;
  try { res = inferOpponentDeck(stripped, 'player'); } catch (e) { crashed = true; }
  ok(!crashed && res && Array.isArray(res.candidates), '删除隐藏字段后结果结构完整');
}

// ---------- ⑥ 边界情况 ----------
console.log('\n[6] 边界与鲁棒性');
{
  // 未知职业
  const bUnknown = beliefFor('no_such_hero', []);
  ok(bUnknown.candidates.length === 0 && bUnknown.unknownMass === 1, '未知职业返回空候选 + unknownMass=1');

  // 库外真实牌组（合成）：不崩溃，给出职业级先验
  const synth = V5_CARD_LIST.filter((c) => c && !c.token && c.cls === 'rogue').slice(0, 10).map((c) => c.id);
  const bSynth = bayesBelief('rogue', synth);
  ok(Array.isArray(bSynth.decks) && bSynth.decks.length >= 0, '库外合成牌组不崩溃');

  // 空状态兜底
  const empty = inferOpponentDeck({ players: { player: {}, enemy: {} } }, 'player');
  ok(empty && typeof empty.summary === 'string' && Array.isArray(empty.candidates), '空状态兜底结构完整');

  // 回退卡池
  const fb = classPoolFallback('priest');
  ok(Array.isArray(fb) && fb.length > 0 && fb.every((id) => V5_CARDS[id] && !V5_CARDS[id].token), '职业回退卡池合法');

  // 导出结构字段齐全
  const full = inferOpponentDeck(st, 'player');
  ok(['topDecks', 'handDistribution', 'nextTurnThreats', 'entropy', 'archetypeMix'].every((k) => k in full), 'v6.7 输出字段齐全');
  ok(Number.isFinite(full.entropy) && full.entropy >= 0, '熵为有限非负数字');

  clearIntelCache();
  ok(typeof beliefFor('druid', []).candidates !== 'undefined', '清缓存后 beliefFor 正常');
}

// 本地小封装，避免在本测试里引入 engine 未导出的别名
import { enumerateActions, applyAction } from '../src/v5/engine.js';
function enumerateActionsLocal(state, side) { return enumerateActions(state, side, { positions: false }); }
function applyLocal(state, side, action) { return applyAction(state, side, action, null); }

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail > 0 ? 1 : 0);
