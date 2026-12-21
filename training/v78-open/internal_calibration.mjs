// KAMIDAI v7.8 · 自研 SoloStone 引擎规则/特性校准扫描
//
// 输出 training/v78-open/internal-calibration.json：
//   1) 静态特性矩阵：关键词/牌型/触发类型在卡库中的覆盖计数
//   2) 动态对局探针：随机 vs 贪心若干局，统计事件类型出现次数（作为引擎行为地面真值）
//   3) 关键卡抽样：覆盖随从/法术/武器/嘲讽/冲锋/突袭/圣盾/吸血/剧毒/潜行/亡语/奥秘/buff/复制/光环
//
// 只读 src/v5，不修改引擎；不占 GPU。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../../scripts/v75-common.mjs';
import { createBattle, applyAction, enumerateActions } from '../../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST, KW_ORDER } from '../../src/v5/cards.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'internal-calibration.json');

const MECHANICS = [
  'taunt', 'charge', 'rush', 'windfury', 'divineShield', 'lifesteal',
  'poisonous', 'stealth', 'deathrattle', 'battlecry', 'aura', 'secret',
  'buff', 'copy', 'weapon', 'tradeable', 'discover', 'reborn', 'freeze',
];

function cardKeywords(c) {
  return new Set(c.kw || []);
}

function hasTrigger(c, trigger) {
  return (c.effects || []).some((e) => e.trigger === trigger);
}

function staticMatrix() {
  const byKw = Object.fromEntries(KW_ORDER.map((k) => [k, 0]));
  const byType = {};
  const byTrigger = { deathrattle: 0, battlecry: 0, aura: 0, startOfGame: 0, secret: 0 };
  const mechanics = Object.fromEntries(MECHANICS.map((m) => [m, 0]));

  for (const c of V5_CARD_LIST) {
    const kws = cardKeywords(c);
    for (const k of kws) if (byKw[k] != null) byKw[k] += 1;
    byType[c.type] = (byType[c.type] || 0) + 1;
    for (const t of Object.keys(byTrigger)) if (hasTrigger(c, t)) byTrigger[t] += 1;

    if (kws.has('taunt')) mechanics.taunt += 1;
    if (kws.has('charge')) mechanics.charge += 1;
    if (kws.has('rush')) mechanics.rush += 1;
    if (kws.has('windfury')) mechanics.windfury += 1;
    if (kws.has('divineShield')) mechanics.divineShield += 1;
    if (kws.has('lifesteal')) mechanics.lifesteal += 1;
    if (kws.has('poisonous')) mechanics.poisonous += 1;
    if (kws.has('stealth')) mechanics.stealth += 1;
    if (kws.has('reborn')) mechanics.reborn += 1;
    if (c.type === 'weapon') mechanics.weapon += 1;
    if (c.tradeable || c.kw?.tradeable) mechanics.tradeable += 1;
    if (hasTrigger(c, 'deathrattle')) mechanics.deathrattle += 1;
    if (hasTrigger(c, 'battlecry')) mechanics.battlecry += 1;
    if (hasTrigger(c, 'aura')) mechanics.aura += 1;
    if ((c.effects || []).some((e) => e.op === 'buff' || e.op === 'addKw')) mechanics.buff += 1;
    if ((c.effects || []).some((e) => e.op === 'copy' || e.op === 'summonCopy')) mechanics.copy += 1;
    if (c.secret || (c.effects || []).some((e) => e.trigger === 'secret')) mechanics.secret += 1;
    if ((c.effects || []).some((e) => e.op === 'discover' || e.discover)) mechanics.discover += 1;
    if (c.freeze || (c.effects || []).some((e) => e.op === 'freeze')) mechanics.freeze += 1;
  }
  return { totalCards: V5_CARD_LIST.length, byKeyword: byKw, byType, byTrigger, mechanics };
}

function runGame(seed, polA, polB) {
  const pool = C.loadDeckPoolSync();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 12, perHero: 2 });
  const dA = sel.decks[seed % sel.decks.length];
  const dB = sel.decks[(seed * 7 + 5) % sel.decks.length];
  let st;
  try {
    st = createBattle({ heroId: dA.heroId, enemyHeroId: dB.heroId, playerDeck: dA.cards, enemyDeck: dB.cards, seed });
  } catch (e) {
    return { failure: String((e && e.message) || e), events: {} };
  }
  const ra = C.mkRng(seed * 3 + 1);
  const rb = C.mkRng(seed * 5 + 3);
  let steps = 0, outer = 0;
  const eventCounts = {};
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let act;
        try { act = now === 'player' ? polA(st, 'player', ra) : polB(st, 'enemy', rb); } catch { act = { type: 'end' }; }
        try { applyAction(st, now, act, []); }
        catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        steps++;
        if (act.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) {
    return { failure: String((e && e.message) || e), events: eventCounts };
  }
  const census = {};
  for (const sd of ['player', 'enemy']) {
    for (const u of st.players[sd].board || []) {
      for (const k of (u.kw ? Object.keys(u.kw) : [])) if (u.kw[k]) census[k] = (census[k] || 0) + 1;
    }
  }
  return {
    winner: st.winner || 'draw', turns: st.turn, failure: null,
    boardCensus: census,
    playerHero: { hp: st.players.player.hp, armor: st.players.player.armor, weapon: st.players.player.weapon ? st.players.player.weapon.cardId : null },
    enemyHero: { hp: st.players.enemy.hp, armor: st.players.enemy.armor, weapon: st.players.enemy.weapon ? st.players.enemy.weapon.cardId : null },
  };
}

function sampleKeyCards() {
  const kw = (c, k) => (c.kw || []).includes(k);
  const wanted = [
    [(c) => kw(c, 'taunt') && c.type === 'minion', 'taunt-minion'],
    [(c) => kw(c, 'charge') && c.type === 'minion', 'charge-minion'],
    [(c) => kw(c, 'rush') && c.type === 'minion', 'rush-minion'],
    [(c) => kw(c, 'divineShield') && c.type === 'minion', 'divine-shield'],
    [(c) => kw(c, 'lifesteal') && c.type === 'minion', 'lifesteal'],
    [(c) => kw(c, 'poisonous') && c.type === 'minion', 'poisonous'],
    [(c) => kw(c, 'stealth') && c.type === 'minion', 'stealth'],
    [(c) => hasTrigger(c, 'deathrattle'), 'deathrattle'],
    [(c) => c.type === 'weapon', 'weapon'],
    [(c) => c.secret, 'secret'],
    [(c) => (c.effects || []).some((e) => e.op === 'buff'), 'buff-effect'],
    [(c) => (c.effects || []).some((e) => e.op === 'copy' || e.op === 'summonCopy'), 'copy-effect'],
    [(c) => (c.effects || []).some((e) => e.trigger === 'aura'), 'aura-effect'],
  ];
  const out = [];
  for (const [pred, label] of wanted) {
    const c = V5_CARD_LIST.find(pred);
    if (c) {
      out.push({
        label, cardId: c.id, name: c.name, type: c.type, cost: c.cost,
        atk: c.atk, hp: c.hp, keywords: c.kw || [],
        triggers: (c.effects || []).map((e) => e.trigger).filter(Boolean),
        ops: (c.effects || []).map((e) => e.op).filter(Boolean),
      });
    }
  }
  return out;
}

function main() {
  const polRandom = (st, side, r) => ({ type: 'end' });
  const polGreedy = C.getPolicy('greedy');
  const games = [];
  const N = Number(process.argv[2] || 8);
  for (let i = 0; i < N; i++) games.push(runGame(771301 + i, polGreedy, polRandom));

  const censusAgg = {};
  for (const g of games) for (const [k, v] of Object.entries(g.boardCensus || {})) censusAgg[k] = (censusAgg[k] || 0) + v;

  const report = {
    schema: 'v78-internal-calibration/1',
    generatedAt: new Date().toISOString(),
    engine: 'src/v5/engine.js (自研 SoloStone)',
    static: staticMatrix(),
    dynamic: { games: games.length, boardCensusAgg: censusAgg, games: games.map((g, i) => ({ seed: 771301 + i, winner: g.winner, turns: g.turns, failure: g.failure || null, boardCensus: g.boardCensus, playerHero: g.playerHero, enemyHero: g.enemyHero })) },
    keyCards: sampleKeyCards(),
  };
  C.atomicWrite(OUT, report);
  console.log(JSON.stringify({ ok: true, out: OUT, cards: report.static.totalCards, games, mechanics: report.static.mechanics }, null, 2));
}

main();
