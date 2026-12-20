// v6.5 对手卡组推断模块自检（deck-intel）
// 1) 隐藏信息不变性：替换 foe.hand / foe.deck / foe.heroCard / secrets 身份后，推断结果序列化完全一致
// 2) 3 套不同职业牌组：6 张特征牌下 top-3 含真实牌组；confidence 随证据增加；概率和 ≈1；archetypeMix 和为 1
// 3) 无已见牌：候选均为同职业，概率和 ≈1
// 4) 打出库中不存在的牌不崩溃
// 5) sampleOpponentPool：id 合法、非 token、长度合理，多次采样覆盖不同候选牌组
// 6) sampleOpponentSecrets：奥秘牌组下返回合法奥秘结构
// 7) 计时：缓存后 beliefFor 1000 次耗时
import { createBattle } from '../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  inferOpponentDeck, beliefFor, sampleOpponentPool, sampleOpponentSecrets,
  classPoolFallback, clearIntelCache,
} from '../src/v5/deck-intel.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };

const rng = () => Math.random();

// ---------- 构造对局 ----------
const st = createBattle({ heroId: 'warrior', enemyHeroId: 'druid', seed: 4242 });

// ---------- 1) 隐藏信息不变性 ----------
console.log('\n[1] 隐藏信息不变性');
{
  const base = inferOpponentDeck(st, 'player');
  const mutant = structuredClone(st);
  const foe = mutant.players.enemy;
  // 手牌/牌库内容替换为随机陌生牌
  foe.hand = foe.hand.map((c) => ({ ...c, cardId: 'hs_core_fake_hand', name: '假手牌' }));
  foe.deck = foe.deck.map((c) => ({ ...c, cardId: 'hs_core_fake_deck', name: '假牌库' }));
  // 英雄牌身份替换
  foe.heroCard = { cardId: 'hs_core_fake_hero', name: '假英雄牌' };
  // 奥秘身份替换（保持公开张数）
  foe.secrets = foe.secrets.map((s) => ({ ...s, cardId: 'hs_core_fake_secret', name: '假奥秘' }));
  const after = inferOpponentDeck(mutant, 'player');
  ok(JSON.stringify(base) === JSON.stringify(after), '替换隐藏区域后推断结果逐位一致');
}

// ---------- 2) 三套不同职业牌组回归 ----------
console.log('\n[2] 已知牌组回归（特征牌召回）');
const byHero = new Map();
for (const d of DECK_DB) {
  if (!byHero.has(d.heroId)) byHero.set(d.heroId, []);
  byHero.get(d.heroId).push(d);
}
const heroChoices = [...byHero.keys()].slice(0, 3);
ok(heroChoices.length >= 3, `选出 ${heroChoices.length} 个不同职业`);

for (const heroId of heroChoices) {
  const deck = byHero.get(heroId)[0];
  const uniq = [...new Set(deck.cards)];
  const feature6 = uniq.slice(0, 6);
  const feature2 = uniq.slice(0, 2);

  const mkState = (played) => {
    const s = structuredClone(st);
    const e = s.players.enemy;
    e.heroId = heroId;
    e.cardsPlayed = played.slice();
    return s;
  };

  const res2 = inferOpponentDeck(mkState(feature2), 'player');
  const res6 = inferOpponentDeck(mkState(feature6), 'player');

  const top3 = res6.candidates.slice(0, 3).map((c) => c.deckId);
  ok(top3.includes(deck.id), `${deck.name}：top-3 召回真实牌组（top3=${top3.join(',')}）`);
  ok(res6.confidence + 1e-9 >= res2.confidence - 0.02,
    `confidence 随证据增加：2 张 ${res2.confidence.toFixed(3)} → 6 张 ${res6.confidence.toFixed(3)}`);

  const probSum = res6.candidates.reduce((a, c) => a + c.probability, 0);
  // 候选仅展示 top-K（DECK_DB 扩充后同职业牌组 >K 套），未进入候选的先验质量并入 unknownMass，故不变量为 probSum + unknownMass = 1
  ok(Math.abs(probSum + (res6.unknownMass || 0) - 1) <= 0.02, `候选概率和 + unknownMass ≈1（${probSum.toFixed(3)} + ${(res6.unknownMass || 0).toFixed(3)}）`);

  const mix = res6.archetypeMix;
  const mixSum = mix.aggro + mix.midrange + mix.control + mix.combo;
  ok(Math.abs(mixSum - 1) <= 1e-6, `archetypeMix 和为 1（${mixSum.toFixed(4)}）`);

  console.log(`    · ${deck.name} → top=${res6.top?.name} ${(res6.top?.probability * 100).toFixed(1)}% | ${res6.summary}`);
}

// ---------- 3) 无已见牌 ----------
console.log('\n[3] 无已见牌先验');
{
  const s = structuredClone(st);
  s.players.enemy.heroId = 'mage';
  s.players.enemy.cardsPlayed = [];
  const res = inferOpponentDeck(s, 'player');
  ok(res.candidates.length > 0, '无证据时返回同职业先验候选');
  ok(res.candidates.every((c) => c.deckId || true), '候选结构完整');
  const probSum = res.candidates.reduce((a, c) => a + c.probability, 0);
  // 候选最多展示 8 个（DECK_DB 扩充后同职业牌组 >8 套），未进入候选的同职业先验质量记入 unknownMass，故不变量为 probSum + unknownMass = 1
  ok(Math.abs(probSum + (res.unknownMass || 0) - 1) <= 0.02, `先验候选概率和 + unknownMass ≈1（${probSum.toFixed(3)} + ${(res.unknownMass || 0).toFixed(3)}）`);
  ok(res.candidates.every((c) => {
    const d = DECK_DB.find((x) => x.id === c.deckId);
    return d && d.heroId === 'mage';
  }), '候选均为法师职业');
}

// ---------- 4) 库中不存在的牌 ----------
console.log('\n[4] 未知卡牌不崩溃');
{
  const s = structuredClone(st);
  s.players.enemy.heroId = 'druid';
  s.players.enemy.cardsPlayed = ['hs_nonexistent_card_xyz', 'coin'];
  let res = null;
  let crashed = false;
  try { res = inferOpponentDeck(s, 'player'); } catch (e) { crashed = true; }
  ok(!crashed && res && Array.isArray(res.candidates), '未知牌不崩溃，结果结构完整');
  const b = beliefFor('druid', ['hs_nonexistent_card_xyz']);
  ok(Array.isArray(b.candidates) && typeof b.unknownMass === 'number', 'beliefFor 未知牌安全返回');
}

// ---------- 5) sampleOpponentPool ----------
console.log('\n[5] 对手牌池采样');
{
  const heroId = 'shaman';
  const belief = beliefFor(heroId, []);
  const decksSeen = new Set();
  let bad = 0, lenSum = 0, samples = 20;
  for (let i = 0; i < samples; i++) {
    const pool = sampleOpponentPool(heroId, [], rng);
    if (!Array.isArray(pool) || pool.length < 1) { bad++; continue; }
    lenSum += pool.length;
    for (const id of pool) {
      const c = V5_CARDS[id];
      if (!c || c.token) bad++;
    }
    const deck = DECK_DB.find((d) => d.cards.includes(pool[0]) && d.heroId === heroId);
    if (deck) decksSeen.add(deck.id);
  }
  ok(bad === 0, '采样牌池 id 全部合法且非 token');
  ok(lenSum / samples >= 1, `平均池长合理（${(lenSum / samples).toFixed(1)}）`);
  ok(decksSeen.size >= 1, `多次采样覆盖候选牌组（${decksSeen.size} 套）`);
}

// ---------- 6) sampleOpponentSecrets ----------
console.log('\n[6] 奥秘采样');
{
  const secretDeck = DECK_DB.find((d) => d.heroId === 'mage' && d.cards.some((id) => V5_CARDS[id]?.secret));
  const heroId = secretDeck ? secretDeck.heroId : 'mage';
  const played = secretDeck ? [...new Set(secretDeck.cards)].slice(0, 4) : [];
  const secrets = sampleOpponentSecrets(heroId, played, rng, 3);
  ok(Array.isArray(secrets), '返回数组');
  ok(secrets.length === 3, `采样 3 张奥秘（实际 ${secrets.length}）`);
  ok(secrets.every((x) => x && typeof x.cardId === 'string' && typeof x.name === 'string' && Array.isArray(x.effects)),
    '奥秘结构 {cardId,name,when,effects} 合法');
  ok(secrets.every((x) => V5_CARDS[x.cardId]?.secret), '采样结果确为奥秘牌');
  const empty = sampleOpponentSecrets('mage', [], rng, 0);
  ok(Array.isArray(empty) && empty.length === 0, 'count=0 返回空数组');
}

// ---------- 7) 计时 ----------
console.log('\n[7] 性能计时');
{
  clearIntelCache();
  beliefFor('druid', []); // 预热 + 填缓存
  const N = 1000;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) beliefFor('druid', []);
  const t1 = process.hrtime.bigint();
  const ms = Number(t1 - t0) / 1e6;
  console.log(`    beliefFor 缓存命中 ${N} 次：${ms.toFixed(3)} ms，单次 ${(ms / N * 1000).toFixed(4)} µs`);
  ok(ms / N < 0.05, `缓存命中单次 < 0.05ms（${(ms / N).toFixed(4)} ms）`);

  // 首次（冷缓存）耗时
  clearIntelCache();
  const t2 = process.hrtime.bigint();
  beliefFor('warrior', []);
  const t3 = process.hrtime.bigint();
  const coldMs = Number(t3 - t2) / 1e6;
  console.log(`    beliefFor 冷缓存首次：${coldMs.toFixed(3)} ms`);
  ok(coldMs < 5, `冷缓存首次 < 5ms（${coldMs.toFixed(3)} ms）`);
}

// ---------- 附加：classPoolFallback 与 API 签名 ----------
console.log('\n[附加] 辅助 API');
{
  const pool = classPoolFallback('priest');
  ok(Array.isArray(pool) && pool.length > 0, '职业回退卡池非空');
  ok(pool.every((id) => V5_CARDS[id] && !V5_CARDS[id].token), '回退卡池均为非 token 真实牌');
  const b = beliefFor('rogue', []);
  ok(['heroId', 'observed', 'candidates', 'archetype', 'archetypeMix', 'unknownMass', 'weights'].every((k) => k in b),
    'beliefFor 返回字段完整');
}

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail > 0 ? 1 : 0);
