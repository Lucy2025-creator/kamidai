// KAMIDAI v6.5 自检：对手卡组推断 / 信念采样 / 20 维隐藏信息特征 / 斩杀 / 孤注一掷 / 留牌 / 代打=最强 AI / 实时最优解 / 卡组深度分析与快速自对弈适配
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, cloneState, applyAction, enumerateActions, makeCardInstance, other } from '../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST, STARTER_DECKS, HS_HERO_IDS, KAMIDAI_CLASSES } from '../src/v5/cards.js';
import {
  stateFeatures, determinizeHidden, expertChooseAction, strongChooseAction, analyzeBestMove, findLethalLine,
  recommendMulligan, estimateWinrate, staticWinProb, STRONG_AI_PROFILE, cardIsStochastic, cardFaceDamage,
} from '../src/v5/expert.js';
import { EXPERT_MODEL, EXPERT_META } from '../src/v5/expert-weights.js';
import { DECK_DB, DECK_DB_META } from '../src/v5/deck-db.js';
import { inferOpponentDeck, beliefFor, sampleOpponentPool, sampleOpponentSecrets, clearIntelCache } from '../src/v5/deck-intel.js';
import { adaptToDeck, getAdaptedModel, clearAdaptCache } from '../src/v5/deck-adapt.js';
import { analyzeDeck } from '../src/v5/ai.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const rngOf = (seed) => { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));

function advance(st, turns = 4, seed = 1) {
  const rng = rngOf(seed);
  let outer = 0;
  while (!st.winner && st.turn <= turns && outer++ < turns * 3 + 4) {
    const now = st.active, t0 = st.turn, pl = st.players[now];
    let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 10) {
      const acts = enumerateActions(st, now, { positions: false }).filter((a) => a.type !== 'end');
      if (!acts.length) break;
      const a = acts[Math.floor(rng() * acts.length)];
      try { applyAction(st, now, a, []); } catch (e) { break; }
      if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { break; } }
  }
  return st;
}

console.log('■ 1. 统一卡组数据库（历史流派扩展）');
{
  ok(Array.isArray(DECK_DB) && DECK_DB.length >= 120, `DECK_DB 卡组数 >= 120（实际 ${DECK_DB.length}，${JSON.stringify(DECK_DB_META.countsBySource)}）`);
  const hist = DECK_DB.filter((d) => d.source === 'historical');
  ok(hist.length >= 80, `历史流派牌组 >= 80 套（实际 ${hist.length}）`);
  const heroes = new Set(DECK_DB.map((d) => d.heroId));
  ok(HS_HERO_IDS.every((h) => heroes.has(h)), 'DECK_DB 覆盖原版 11 职业');
  ok(!KAMIDAI_CLASSES.some((h) => heroes.has(h)), 'DECK_DB 不含自创职业（自创主将仅保留在 UI 玩法层）');
  let badCards = 0, badLen = 0;
  for (const d of DECK_DB) { if (!Array.isArray(d.cards) || d.cards.length < 20) badLen++; for (const id of d.cards || []) if (!V5_CARDS[id]) badCards++; }
  ok(badCards === 0 && badLen === 0, `DECK_DB 所有卡牌 ID 合法、张数 >= 20（坏牌 ${badCards}，坏牌组 ${badLen}）`);
  const arch = new Set(hist.map((d) => d.archetype));
  ok(['aggro', 'midrange', 'control', 'combo'].every((a) => arch.has(a)), '历史牌组覆盖 aggro / midrange / control / combo 四流派');
  const years = new Set(hist.map((d) => d.year).filter(Boolean));
  ok(years.size >= 8, `历史牌组覆盖 >= 8 个年份/时代（实际 ${years.size}）`);
}

console.log('■ 2. 对手卡组推断（仅公开信息）');
{
  // 用一套有特征牌的牌组作为对手，模拟打出若干张公开牌
  const target = DECK_DB.find((d) => d.heroId === 'druid' && d.source === 'env') || DECK_DB.find((d) => d.heroId === 'druid');
  const st = createBattle({ heroId: 'warrior', enemyHeroId: target.heroId, playerDeck: STARTER_DECKS.warrior, enemyDeck: target.cards, seed: 314 });
  st.players.enemy.cardsPlayed = target.cards.slice(0, 6).slice();
  const inf = inferOpponentDeck(st, 'player');
  ok(inf && inf.candidates.length > 0 && inf.candidates.every((c) => c.deck.heroId !== undefined || Array.isArray(c.deck)), '推断返回候选列表');
  const trueName = target.name;
  const top3 = inf.candidates.slice(0, 3).map((c) => c.name);
  ok(top3.includes(trueName) || top3.some((n) => String(n).includes(String(target.name).slice(0, 4))), `打出 6 张特征牌后 top-3 命中真实牌组（${top3.join(' / ')}）`);
  const probSum = inf.candidates.reduce((s, c) => s + c.probability, 0);
  ok(Math.abs(probSum + inf.unknownMass - 1) < 0.02, `候选概率和 + unknownMass = 1（${probSum.toFixed(3)} + ${inf.unknownMass.toFixed(3)}）`);
  const mixSum = Object.values(inf.archetypeMix).reduce((a, b) => a + b, 0);
  ok(Math.abs(mixSum - 1) < 0.01, `archetypeMix 和为 1（${mixSum.toFixed(3)}）`);
  ok(typeof inf.summary === 'string' && inf.summary.length > 4, `中文摘要：${inf.summary}`);
  ok(Array.isArray(inf.keyThreats) && inf.keyThreats.length <= 5, `关键威胁牌列表（${inf.keyThreats.length} 张）`);

  // 隐藏信息不变性：只改对手隐藏区域（手牌/牌库/英雄牌/奥秘身份）
  const sA = cloneState(st), sB = cloneState(st);
  const allIds = Object.keys(V5_CARDS).filter((id) => V5_CARDS[id] && !V5_CARDS[id].token && V5_CARDS[id].type !== 'hero' && id !== 'coin').slice(0, 40);
  let k = 0;
  sB.players.enemy.hand = sB.players.enemy.hand.map((c) => (c.cardId === 'coin' ? c : { ...c, cardId: allIds[k++ % allIds.length] }));
  sB.players.enemy.deck = sB.players.enemy.deck.map((c, i) => ({ ...c, cardId: allIds[(i * 7 + 3) % allIds.length] })).reverse();
  sB.players.enemy.heroCard = { cardId: allIds[0] };
  const sec = V5_CARD_LIST.filter((c) => c.secret && !c.token);
  if (sec.length) sB.players.enemy.secrets = [{ cardId: sec[0].id, name: sec[0].name, when: null, effects: [] }];
  const infA = inferOpponentDeck(sA, 'player'), infB = inferOpponentDeck(sB, 'player');
  const pick = (x) => JSON.stringify({ heroId: x.heroId, observed: x.observed, cand: (x.candidates || []).map((c) => [c.deckId, c.probability]), arch: x.archetype, mix: x.archetypeMix, conf: x.confidence, um: x.unknownMass });
  ok(pick(infA) === pick(infB), '隐藏区域（手牌/牌库/英雄牌/奥秘身份）改变后推断结果完全一致');

  // 无已见牌时是同职业先验
  const fresh = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: STARTER_DECKS.warrior, enemyDeck: STARTER_DECKS.mage, seed: 2718 });
  fresh.players.enemy.cardsPlayed = [];
  fresh.players.enemy.board = [];
  fresh.players.enemy.weapon = null; fresh.players.enemy.location = null; fresh.players.enemy.quest = null; fresh.players.enemy.heroCard = null;
  const inf0 = inferOpponentDeck(fresh, 'player');
  ok(inf0.candidates.every((c) => DECK_DB.find((d) => d.id === c.deckId)?.heroId === 'mage'), '无已见牌时只返回对手职业的候选牌组');
  clearIntelCache();
  const t0 = Date.now(); for (let i = 0; i < 1000; i++) beliefFor(target.heroId, target.cards.slice(0, 6)); const dt0 = Date.now() - t0;
  ok(dt0 < 80, `beliefFor 缓存命中 1000 次耗时 ${dt0}ms`);
}

console.log('■ 3. 信念采样 determinizeHidden 使用对手卡组后验');
{
  const target = DECK_DB.find((d) => d.heroId === 'warlock' && d.source === 'env') || DECK_DB.find((d) => d.heroId === 'warlock');
  const st = createBattle({ heroId: 'warrior', enemyHeroId: 'warlock', playerDeck: STARTER_DECKS.warrior, enemyDeck: target.cards, seed: 99 });
  st.players.enemy.cardsPlayed = target.cards.slice(0, 8).slice();
  const inf = inferOpponentDeck(st, 'player');
  const topDeck = DECK_DB.find((d) => d.id === inf.top.deckId);
  const topSet = new Set(topDeck.cards);
  const handN = st.players.enemy.hand.length, deckN = st.players.enemy.deck.length;
  let inTop = 0, total = 0;
  const rng = rngOf(4242);
  for (let i = 0; i < 30; i++) {
    const c = cloneState(st);
    determinizeHidden(c, 'player', rng);
    if (c.players.enemy.hand.length !== handN || c.players.enemy.deck.length !== deckN) { total = -1; break; }
    for (const card of [...c.players.enemy.hand, ...c.players.enemy.deck]) { if (!card || card.cardId === 'coin') continue; total++; if (topSet.has(card.cardId)) inTop++; }
  }
  ok(total > 0, 'determinizeHidden 保持对手手牌/牌库张数');
  const frac = total > 0 ? inTop / total : 0;
  ok(frac >= 0.6, `信念采样出的隐藏牌 ${(frac * 100).toFixed(0)}% 来自推断 top-1 牌组（confidence ${inf.confidence.toFixed(2)}）`);
  const pool = sampleOpponentPool('warlock', target.cards.slice(0, 4), rng);
  ok(Array.isArray(pool) && pool.length > 0 && pool.every((id) => V5_CARDS[id] && !V5_CARDS[id].token), `sampleOpponentPool 返回合法非衍生物牌池（${pool.length} 张）`);
}

console.log('■ 4. 20 维特征 + 隐藏信息不变性 + 专家决策不偷看');
{
  const st = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: STARTER_DECKS.warrior, enemyDeck: STARTER_DECKS.mage, seed: 4242 });
  advance(st, 3, 77);
  const f = stateFeatures(st, 'player');
  ok(Array.isArray(f) && f.length === 20, `stateFeatures 维度 = 20（实际 ${f.length}）`);
  // 只改「决策方对手」的隐藏区域 → 特征与决策完全一致（决策方自己的手牌/牌库对它是可见的）
  const sideNow = st.active;
  const foeSide = sideNow === 'player' ? 'enemy' : 'player';
  const sA = cloneState(st), sB = cloneState(st);
  const ids = Object.keys(V5_CARDS).filter((id) => V5_CARDS[id] && !V5_CARDS[id].token && id !== 'coin');
  sB.players[foeSide].hand = sB.players[foeSide].hand.map((c, i) => (c.cardId === 'coin' ? c : { ...c, cardId: ids[(i * 13 + 5) % ids.length] }));
  sB.players[foeSide].deck = sB.players[foeSide].deck.map((c, i) => ({ ...c, cardId: ids[(i * 11 + 2) % ids.length] }));
  sB.players[foeSide].heroCard = { cardId: ids[0] };
  const fA = stateFeatures(sA, sideNow), fB = stateFeatures(sB, sideNow);
  let md = 0; for (let i = 0; i < fA.length; i++) md = Math.max(md, Math.abs(fA[i] - fB[i]));
  ok(md < 1e-9, `隐藏区域改变不影响 20 维特征（最大差异 ${md}）`);
  const opts = { rollouts: 1, candidates: 3, budgetMs: 120, maxTurns: 14, maxSteps: 110, noLethalSearch: true };
  const aA = expertChooseAction(sA, sideNow, opts), aB = expertChooseAction(sB, sideNow, opts);
  ok(JSON.stringify(aA) === JSON.stringify(aB), `专家决策不读取对手隐藏信息（A/B 动作一致：${aA.type}）`);
}

console.log('■ 5. 斩杀线（本回合确定击杀）');
{
  const fb = V5_CARD_LIST.find((c) => c.name === '火球术') || V5_CARD_LIST.find((c) => cardFaceDamage(c) >= 5 && c.type === 'spell' && !c.token);
  const st = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: STARTER_DECKS.mage, enemyDeck: STARTER_DECKS.warrior, seed: 8 });
  st.players.enemy.hp = 5; st.players.enemy.armor = 0;
  st.players.player.mana = 10; st.players.player.maxMana = 10; st.players.player.hand = [makeCardInstance(st, fb.id, false)];
  st.players.player.board = [];
  const line = findLethalLine(st, 'player', { maxNodes: 120 });
  ok(Array.isArray(line) && line.length >= 1, `findLethalLine 找到斩杀线（${line ? line.length : 0} 步，卡牌 ${fb.name}）`);
  let won = false;
  if (line) { const sim = cloneState(st); for (const a of line) { if (sim.winner) break; applyAction(sim, 'player', a, null); } won = sim.winner === 'player'; }
  ok(won, '执行斩杀线后确实获胜');
  const t0 = Date.now();
  const chosen = expertChooseAction(st, 'player', { rollouts: 1, candidates: 4, budgetMs: 100 });
  ok(chosen && chosen.type === 'play', `expertChooseAction 直接选择斩杀动作（${chosen.type}，${Date.now() - t0}ms）`);
  const strong = strongChooseAction(st, 'player', { ...STRONG_AI_PROFILE, budgetMs: 120 });
  ok(strong && strong.type === 'play', `strongChooseAction 同样直接斩杀（${strong.type}）`);
}

console.log('■ 6. 孤注一掷：落后时提高推演权重并偏向随机翻盘线');
{
  const stochCard = V5_CARD_LIST.find((c) => c.cls === 'mage' && c.type === 'spell' && !c.token && cardIsStochastic(c) && (c.cost || 0) <= 2)
    || V5_CARD_LIST.find((c) => c.type === 'spell' && !c.token && cardIsStochastic(c) && (c.cost || 0) <= 2);
  const st = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: STARTER_DECKS.mage, enemyDeck: STARTER_DECKS.warrior, seed: 55 });
  st.players.player.hp = 3; st.players.player.armor = 0;
  st.players.enemy.hp = 30;
  st.players.player.mana = 4; st.players.player.maxMana = 4; st.players.player.overload = 0;
  st.players.player.hand = [makeCardInstance(st, stochCard.id, false)];
  // 对手站场 2 个高攻随从，我方空场 → 静态胜率极低
  const foe0 = st.players.enemy;
  foe0.board = [];
  for (let i = 0; i < 2; i++) { const u = makeCardInstance(st, V5_CARD_LIST.find((c) => c.type === 'minion' && !c.token && (c.atk || 0) >= 4)?.id || 'hs_core_ex1_014', false); u.atk = 6; u.hp = 6; u.maxHp = 6; foe0.board.push(u); }
  st.players.player.board = [];
  const p = staticWinProb(st, 'player', EXPERT_MODEL);
  const r = expertChooseAction(st, 'player', { explain: true, rollouts: 2, candidates: 5, budgetMs: 120, maxTurns: 18, maxSteps: 160 });
  ok(p < 0.35, `构造出的落后局面静态胜率 ${(p * 100).toFixed(1)}%`);
  ok(r && r.desperation === true, '静态胜率低于阈值 → 进入孤注一掷模式');
  ok(r && r.alpha >= 0.85 && r.rollouts >= 3, `孤注一掷提高推演权重与样本（alpha=${r?.alpha}，rollouts=${r?.rollouts}）`);
  ok(Array.isArray(r.candidates) && r.candidates.some((c) => c.stochastic > 0), `候选里包含随机效果动作（${stochCard.name}）`);
  // 对比非落后局面不触发
  const st2 = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: STARTER_DECKS.mage, enemyDeck: STARTER_DECKS.warrior, seed: 55 });
  const r2 = expertChooseAction(st2, 'player', { explain: true, rollouts: 1, candidates: 2, budgetMs: 60, maxTurns: 12, maxSteps: 80, noLethalSearch: true });
  ok(r2 && typeof r2.desperation === 'boolean' && r2.alpha <= 0.5 && r2.rollouts <= 2, `正常局面不触发孤注一掷（desperation=${r2?.desperation}，alpha=${r2?.alpha}，rollouts=${r2?.rollouts}）`);
}

console.log('■ 7. 留牌（起手调度）建议');
{
  const quest = V5_CARD_LIST.find((c) => c.quest && !c.token);
  if (quest) {
    const rq = recommendMulligan([{ cardId: quest.id, upgraded: false }], { opponentArchetype: 'aggro' });
    ok(rq.keep.some((k) => k.cardId === quest.id), `任务牌必留（${quest.name}）`);
  }
  let aggroKeep = 0, aggroN = 0, ctrlKeep = 0, ctrlN = 0, hands = 0, keepBad = 0;
  for (let i = 0; i < 18; i++) {
    const d = DECK_DB[i % DECK_DB.length];
    const st = createBattle({ heroId: d.heroId, enemyHeroId: 'mage', playerDeck: d.cards, enemyDeck: STARTER_DECKS.mage, seed: 1000 + i * 7 });
    const hand = st.players.player.hand;
    if (!hand.length) continue;
    hands++;
    const ra = recommendMulligan(hand, { opponentArchetype: 'aggro', heroId: d.heroId });
    const rc = recommendMulligan(hand, { opponentArchetype: 'control', heroId: d.heroId });
    if (ra.keep.length > 4) keepBad++;
    if (ra.keep.length + ra.replace.length !== hand.filter((c) => c.cardId !== 'coin').length) keepBad++;
    for (const k of ra.keep) { aggroKeep += k.cost; aggroN++; }
    for (const k of rc.keep) { ctrlKeep += k.cost; ctrlN++; }
    if (!ra.principle || !Array.isArray(ra.keep)) keepBad++;
  }
  ok(hands >= 10 && keepBad === 0, `留牌建议结构合法（${hands} 手起手，keep<=4、keep+replace=手牌数）`);
  ok(aggroN > 0 && ctrlN > 0 && (aggroKeep / aggroN) <= (ctrlKeep / ctrlN) + 0.01, `对快攻保留均费 ${(aggroKeep / Math.max(1, aggroN)).toFixed(2)} <= 对控制 ${(ctrlKeep / Math.max(1, ctrlN)).toFixed(2)}`);
}

console.log('■ 8. AI 代打 = 最强 AI（同一策略配置）+ 实时最优解');
{
  ok(STRONG_AI_PROFILE.rollouts >= 2 && STRONG_AI_PROFILE.candidates >= 8 && STRONG_AI_PROFILE.searchDepth >= 2, `STRONG_AI_PROFILE：rollouts=${STRONG_AI_PROFILE.rollouts} candidates=${STRONG_AI_PROFILE.candidates} searchDepth=${STRONG_AI_PROFILE.searchDepth} width=${STRONG_AI_PROFILE.searchWidth}`);
  const st = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: STARTER_DECKS.warrior, enemyDeck: STARTER_DECKS.mage, seed: 12 });
  advance(st, 2, 5);
  if (st.winner) { ok(true, '对局提前结束（跳过动作对比）'); }
  else {
    const side = st.active;
    const over = { rollouts: 1, candidates: 4, budgetMs: 90, searchDepth: 0, maxTurns: 14, maxSteps: 120 };
    const a1 = strongChooseAction(st, side, over);
    const a2 = expertChooseAction(st, side, over);
    ok(JSON.stringify(a1) === JSON.stringify(a2), `strongChooseAction 与 expertChooseAction(STRONG_AI_PROFILE) 完全同一策略（动作 ${a1.type}）`);
    const r = analyzeBestMove(st, side, { rollouts: 2, candidates: 5, budgetMs: 110, winrateBudgetMs: 70, winrateSamples: 4, maxTurns: 16, maxSteps: 120 });
    ok(r && typeof r.bestText === 'string' && r.bestText.length > 0, `实时最优解描述：${r.bestText}`);
    ok(Number.isFinite(r.winrate) && r.winrate > 0 && r.winrate < 1, `实时胜率 ${r.winrate}（静态 ${r.staticWinrate}）`);
    const sorted = r.candidates.every((c, i) => i === 0 || r.candidates[i - 1].value >= c.value - 1e-9);
    ok(sorted && r.candidates.length >= 2, `候选动作按期望价值降序（${r.candidates.length} 个候选）`);
    ok(typeof r.summary === 'string' && r.summary.length > 4, `决策理由：${r.summary}`);
    const wr = estimateWinrate(st, side, { budgetMs: 80, samples: 6 });
    ok(wr && wr.winrate > 0 && wr.winrate < 1 && wr.samples >= 1, `estimateWinrate 正常（${wr.winrate}，${wr.samples} 样本）`);
  }
}

console.log('■ 9. 任意卡组的快速自对弈适配（deck-adapt）');
{
  clearAdaptCache();
  const deck = STARTER_DECKS.hunter;
  const t0 = Date.now();
  const ad = adaptToDeck('hunter', deck, { games: 8, budgetMs: 1800, seed: 7, force: true });
  const dt = Date.now() - t0;
  ok(ad && ad.games >= 1 && ad.samples >= 8, `快速自对弈：${ad.games} 局 / ${ad.samples} 条该卡组视角样本（${dt}ms）`);
  ok(ad.adaptedModel && Array.isArray(ad.adaptedModel.w) && ad.adaptedModel.w.length === 20, '输出 20 维该卡组适配权重');
  ok(Number.isFinite(ad.adaptedLogloss) && ad.adaptedLogloss <= ad.baseLogloss + 0.02, `适配后 logloss ${ad.adaptedLogloss} <= 基线 ${ad.baseLogloss} + 0.02`);
  ok(Array.isArray(ad.delta?.weights) && ad.delta.weights.length === 20, `权重调整幅度 max |Δw| = ${ad.delta?.maxAbs}`);
  ok(dt < 3500 && getAdaptedModel('hunter', deck) === ad.adaptedModel, `接入缓存且耗时 ${dt}ms < 3500ms`);
  const ad2 = adaptToDeck('hunter', deck, { seed: 7 });
  ok(ad2.cached === true, '同卡组二次调用命中缓存');
}

console.log('■ 10. 卡组深度分析（制胜点 / 致命缺陷 / 发现与随机性）');
{
  const t0 = Date.now();
  const an = analyzeDeck('warrior', STARTER_DECKS.warrior, { games: 4, envDecks: env.decks, envData: env, heroId: 'warrior' });
  const dt = Date.now() - t0;
  ok(an && an.deep, `analyzeDeck 返回 deep 深度分析（${dt}ms）`);
  const d = an.deep || {};
  ok(Array.isArray(d.winConditions) && d.winConditions.length >= 1 && d.winConditions.every((w) => w.title && w.description && w.evidence?.length), `制胜点：${d.winConditions?.map((w) => w.title).join(' / ')}`);
  ok(Array.isArray(d.fatalFlaws) && d.fatalFlaws.length >= 1 && d.fatalFlaws.every((w) => w.title && w.severity && w.advice), `致命缺陷：${d.fatalFlaws?.map((w) => `[${w.severity}]${w.title}`).join(' / ')}`);
  ok(d.randomness && typeof d.randomness.total === 'number' && typeof d.randomness.variance === 'string' && Array.isArray(d.randomness.cards), `随机性评估：共 ${d.randomness?.total} 张（发现 ${d.randomness?.discoverCount} / 随机 ${d.randomness?.randomCount}，方差 ${d.randomness?.variance}）`);
  ok(d.mulligan && d.mulligan.vsAggro && d.mulligan.vsControl && Array.isArray(d.mulligan.vsAggro.keep), '留牌指南（对快攻 / 对控制）');
  ok(Array.isArray(d.similarMetaDecks) && d.similarMetaDecks.length >= 1, `相似环境牌组：${d.similarMetaDecks?.slice(0, 2).map((x) => x.name).join('、')}`);
  ok(typeof d.gamePlan === 'string' && d.gamePlan.length > 10 && typeof d.summary === 'string' && d.summary.length > 8, `打法总纲 + 总结`);
  ok(d.adaptation && d.adaptation.games >= 1, `内置任意卡组快速自对弈适配：${d.adaptation?.games} 局，胜率 ${d.adaptation?.winrate}`);
  ok(an.verdict.includes('环境'), 'verdict 仍含环境对照（兼容 v6.1 测试）');
  ok(Array.isArray(an.suggestions) && an.suggestions.length > 0, `综合分析建议 ${an.suggestions.length} 条`);

  // 带发现/随机牌的法师牌组 → 随机性被识别并给出缺陷/翻盘点
  const magePool = V5_CARD_LIST.filter((c) => c && !c.token && c.type !== 'hero' && (c.cls === 'mage' || c.cls === 'neutral') && cardIsStochastic(c) && (c.cost || 0) <= 6);
  const stochMage = [];
  for (let i = 0; i < 5 && i < magePool.length; i++) { stochMage.push(magePool[i].id, magePool[i].id); }
  const fill = V5_CARD_LIST.filter((c) => c && !c.token && c.type === 'minion' && (c.cls === 'mage' || c.cls === 'neutral') && (c.cost || 0) <= 3 && !stochMage.includes(c.id));
  while (stochMage.length < 30 && fill.length) { stochMage.push(fill[stochMage.length % fill.length].id); }
  const an2 = analyzeDeck('mage', stochMage.slice(0, 30), { games: 1, envDecks: env.decks, envData: env, heroId: 'mage', adapt: false });
  const rnd = an2?.deep?.randomness;
  ok(rnd && rnd.discoverCount + rnd.randomCount >= 5, `法师发现/随机牌组被正确识别（发现 ${rnd?.discoverCount} / 随机 ${rnd?.randomCount}）`);
  ok(rnd && (rnd.variance === '高' || rnd.variance === '中') && rnd.gambleOuts?.length >= 1, `随机性方差=${rnd?.variance}，孤注一掷翻盘点 ${rnd?.gambleOuts?.length} 条`);
  ok(an2?.deep?.fatalFlaws?.some((f) => /随机|发现/.test(f.title + f.description)), '随机性依赖被列为致命缺陷/风险');
}

console.log('■ 11. v6.5 训练元数据');
{
  ok(EXPERT_META && EXPERT_META.version === 'v6.5', `模型版本 ${EXPERT_META?.version}`);
  ok(EXPERT_META && EXPERT_META.featureDim === 20 && EXPERT_MODEL && EXPERT_MODEL.w.length === 20, `20 维权重（${EXPERT_MODEL?.w?.length}）`);
  ok(EXPERT_META && EXPERT_META.samples >= 100000, `训练样本 >= 100000（实际 ${EXPERT_META?.samples}）`);
  ok(EXPERT_META && EXPERT_META.deckLibrary >= 120 && EXPERT_META.historicalDecks >= 80, `牌库 ${EXPERT_META?.deckLibrary} 套（历史流派 ${EXPERT_META?.historicalDecks}）`);
  ok(EXPERT_META?.hiddenInfo === true && EXPERT_META?.unknownOpponentEval?.trueSkillUnseenWinrate > 0.5, `未见牌组真实胜率 ${Math.round((EXPERT_META?.unknownOpponentEval?.trueSkillUnseenWinrate || 0) * 100)}%`);
  const v65 = EXPERT_META?.v65 || {};
  ok(v65.lethalEval && v65.lethalEval.positions >= 5 && v65.lethalEval.rate >= 0.5, `斩杀场景评测：${v65.lethalEval?.solved}/${v65.lethalEval?.positions}（${Math.round((v65.lethalEval?.rate || 0) * 100)}%）`);
  ok(v65.gambleEval && v65.gambleEval.states >= 1 && v65.gambleEval.flagRate >= 0.5, `孤注一掷场景评测：${v65.gambleEval?.states} 个局面，触发率 ${Math.round((v65.gambleEval?.flagRate || 0) * 100)}%`);
  ok(v65.mulliganEval && v65.mulliganEval.hands >= 5 && v65.mulliganEval.avgKeepCost <= v65.mulliganEval.avgReplaceCost + 0.1, `留牌场景评测：保留均费 ${v65.mulliganEval?.avgKeepCost} vs 换走均费 ${v65.mulliganEval?.avgReplaceCost}`);
  ok(v65.beliefEval && v65.beliefEval.samples >= 3 && v65.beliefEval.top3Rate >= 0.5, `对手推断评测：top3 命中 ${Math.round((v65.beliefEval?.top3Rate || 0) * 100)}% / top1 ${Math.round((v65.beliefEval?.top1Rate || 0) * 100)}%`);
  const grs = EXPERT_META.generationResults || [];
  ok(grs.length === EXPERT_META.generations && grs.length >= 2 && grs[0].dominant && grs.every((g) => g.verifyWinrate >= 0.45), `世代记录完整、前代碾压且无显著倒退（dominant ${grs.filter((g) => g.dominant).length}/${grs.length}）`);
}

console.log(`\n===== v6.5 tests: ${pass} passed, ${fail} failed =====`);
if (fail) process.exit(1);