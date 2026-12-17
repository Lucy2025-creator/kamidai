import { createRun, enterNode, startBattle, finishBattle, claimCardReward, completeNode, availableNodes, getNode, restHeal, restUpgrade, restForgeRelic, openTreasure, resolveEvent, shopBuyCard, shopBuyRelic, shopBuyPotion, shopRemoveCard, EVENTS, RELICS, POTIONS, potionCap } from '../src/v5/run.js';
import { V5_CARDS, STARTER_DECKS, CLASSES } from '../src/v5/cards.js';
import { chooseAction, cardRating, deckStrengthOf, analyzeCombos, cardTags } from '../src/v5/ai.js';
import { enumerateActions, applyAction, targetsFor } from '../src/v5/engine.js';
import { usePotion } from '../src/v5/run.js';

const NODE_SCORE = { treasure: 95, rest: 82, forge: 80, shop: 74, shrine: 68, event: 64, monster: 52, elite: 40, gamble: 45, boss: 100 };

function scoreNode(run, id) {
  const n = getNode(run, id); const hpPct = run.hp / run.maxHp;
  let s = NODE_SCORE[n.type] || 50;
  if (n.type === 'rest') s += hpPct < 0.55 ? 60 : hpPct < 0.75 ? 18 : -18;
  if (n.type === 'forge') s += run.gold >= 35 ? 16 : 0;
  if (n.type === 'shop') s += run.gold >= 110 ? 24 : run.gold >= 70 ? 8 : -16;
  if (n.type === 'gamble') s += run.gold >= 60 ? 6 : -25;
  if (n.type === 'elite') s += hpPct > 0.78 ? 30 : hpPct > 0.62 ? 8 : -45;
  if (n.type === 'monster') s += hpPct < 0.45 ? -10 : 0;
  return s;
}
function chooseNode(run) {
  const avail = availableNodes(run);
  return avail.slice().sort((a, b) => scoreNode(run, b) - scoreNode(run, a))[0];
}

function worstCard(run) {
  const cands = run.deck.filter((c) => !c.upgraded || true);
  cands.sort((a, b) => cardRating(a.cardId, a.upgraded) - cardRating(b.cardId, b.upgraded));
  return cands[0];
}
function bestUpgrade(run) {
  const cands = run.deck.filter((c) => !c.upgraded && V5_CARDS[c.cardId + '+']);
  cands.sort((a, b) => (cardRating(b.cardId, true) - cardRating(b.cardId, false)) - (cardRating(a.cardId, true) - cardRating(a.cardId, false)));
  return cands[0];
}
function bestCardPick(run, cards) {
  let best = null, bestV = -1;
  for (const c of cards) {
    let v = cardRating(c.cardId, c.upgraded);
    if (run.deck.length >= 28) v -= 0.4;
    if (best === null || v > bestV) { best = c; bestV = v; }
  }
  if (best && bestV < 3.9 && run.deck.length >= 24) return null;
  return best;
}

function useBattlePotions(run, st) {
  if (st.active !== 'player' || st.winner) return;
  const p = st.players.player, e = st.players.enemy;
  let used = true, guard = 0;
  while (used && guard++ < 6) {
    used = false;
    for (let i = 0; i < run.potions.length; i++) {
      const id = run.potions[i]; const pot = POTIONS[id]; if (!pot) continue;
      let target = null;
      if (id === 'heal') { if (p.hp <= Math.min(20, p.maxHp * 0.55)) target = { type: 'hero', side: 'player' }; }
      else if (id === 'fire') {
        const foes = e.board.slice().sort((a, b) => (b.atk + b.hp) - (a.atk + a.hp));
        const big = foes.find((u) => u.hp <= 4 && u.atk >= 3) || (e.board.reduce((s, u) => s + u.atk, 0) >= 4 ? foes[0] : null);
        if (big) target = { type: 'minion', side: 'enemy', uid: big.uid };
      } else if (id === 'draw') { if (p.hand.length <= 6 && p.mana >= 1) target = null; else continue; }
      else if (id === 'armor') { const threat = e.board.reduce((s, u) => s + u.atk, 0) + (e.weapon?.atk || 0); if (p.hp <= 16 || threat >= 5) target = null; else continue; }
      if (id !== 'draw' && id !== 'armor' && !target) continue;
      if (usePotion(run, st, i, target)) { used = true; break; }
    }
  }
}

function playBattleSmart(run, st) {
  let steps = 0, potionTurn = -1;
  while (!st.winner && st.turn <= 150 && steps < 4200) {
    const sideNow = st.active; const before = st.turn;
    while (!st.winner && st.active === sideNow && st.turn === before && steps < 4200) {
      if (globalThis.__TRACE) {
        if (sideNow === 'player' && globalThis.__TRACE._t !== st.turn) { globalThis.__TRACE._t = st.turn; globalThis.__TRACE.push(`T${st.turn} P${st.players.player.hp} E${st.players.enemy.hp} mB[${st.players.player.board.map((u) => u.name + u.atk + '/' + u.hp + (u.justPlayed ? 'z' : '')).join(',')}] eB[${st.players.enemy.board.map((u) => u.name + u.atk + '/' + u.hp).join(',')}] hand[${st.players.player.hand.map((c) => c.name + '(' + c.cost + ')').join(',')}]`); }
      }
      if (sideNow === 'player' && st.turn !== potionTurn) { potionTurn = st.turn; useBattlePotions(run, st); if (st.winner) break; }
      const a = process.env.FAST_BOTH
        ? chooseAction(st, sideNow, { fast: true, level: 'fast' })
        : sideNow === 'player'
          ? chooseAction(st, sideNow, { level: 'normal', budget: 14, depth: 2, beam: 5 })
          : chooseAction(st, sideNow, { fast: true, level: 'fast' });
      const list = a.type === 'seq' ? a.actions : [a];
      let ended = false;
      for (const one of list) {
        if (st.winner || st.active !== sideNow) break;
        if (globalThis.__TRACE && sideNow === 'player' && one.type !== 'end') globalThis.__TRACE.push('  ' + JSON.stringify(one).slice(0, 110));
        applyAction(st, sideNow, one, []); steps++;
        if (one.type === 'end') { ended = true; break; }
      }
      if (ended || a.type === 'end') break;
    }
    if (!st.winner && st.active === sideNow && st.turn === before) applyAction(st, sideNow, { type: 'end' }, []);
  }
  if (!st.winner) st.winner = st.players.player.hp >= st.players.enemy.hp ? 'player' : 'enemy';
}

function bestEventOption(run, ev) {
  const hpPct = run.hp / run.maxHp;
  let bestI = 0, bestS = -1e9, payload = {};
  ev.options.forEach((opt, i) => {
    let s = 0;
    const cost = opt.cost || 0;
    switch (opt.kind) {
      case 'heal': s = hpPct < 0.7 ? (opt.v || 0) * 1.4 : (opt.v || 0) * 0.3; break;
      case 'maxhp': s = (opt.v || 0) * 2.4; break;
      case 'maxhp_cost': s = run.gold >= cost ? (opt.v || 0) * 2.4 - cost * 0.12 : -1e6; break;
      case 'gold': s = (opt.v || 0) * 0.35; break;
      case 'relic': s = run.gold >= cost ? 26 - cost * 0.28 : -1e6; break;
      case 'remove': { if (run.deck.length <= 12 || run.gold < cost) { s = -1e6; break; } const w = worstCard(run); payload = { cardUid: w.uid }; s = 14 - cost * 0.15 - cardRating(w.cardId, w.upgraded) * 1.2; break; }
      case 'upgradeRandom': s = 10; break;
      case 'upgrade_cost': s = run.gold >= cost ? 11 - cost * 0.2 : -1e6; break;
      case 'potion': s = 8; break;
      case 'potion_cost': s = run.gold >= cost && run.potions.length < potionCap(run) ? 8 - cost * 0.2 : -1e6; break;
      case 'status': s = (opt.v || 0) * 11 - (opt.costHp || 0) * (hpPct < 0.5 ? 1.2 : 0.45); break;
      case 'status_cost': s = run.gold >= cost ? (opt.v || 0) * 10 - cost * 0.18 : -1e6; break;
      case 'blessing': s = 24; break;
      case 'gamble': s = run.gold >= 60 ? 2 : -1e6; break;
      case 'card': s = 12; break;
      default: s = 0;
    }
    if (s > bestS) { bestS = s; bestI = i; }
  });
  return { idx: bestI, payload };
}

export function playRun(heroId, seed, opts = {}) {
  const run = createRun({ heroId, seed });
  const log = [];
  let guard = 0;
  while (!run.dead && !run.won && guard++ < 500) {
    if (run.pending) throw new Error('unresolved pending ' + run.pending.type);
    const nodeId = chooseNode(run);
    const node = getNode(run, nodeId);
    const res = enterNode(run, nodeId);
    if (res.type === 'battle') {
      const eHero = run.pending.enemyHeroId;
      const ePow = deckStrengthOf(eHero, run.pending.enemyDeck.map((id) => ({ cardId: id }))).toFixed(0);
      const eHp = run.pending.enemyMaxHp;
      const st = startBattle(run);
      const preHp = run.hp;
      playBattleSmart(run, st);
      const fb = finishBattle(run, st);
      if (!fb.won) { log.push(`seed=${run.seed} DIED ${node.type} act${run.act + 1} row${node.row} preHp=${preHp} turn=${st.turn} enemy=${eHero} eHp=${eHp} ePow=${ePow} eLeft=${st.players.enemy.hp} deck=${run.deck.length} relic=${run.relics.length} myRaw=${deckStrengthOf(run.heroId, run.deck).toFixed(0)}`); break; }
      const pick = bestCardPick(run, fb.cards);
      claimCardReward(run, pick ? pick.cardId : null);
      completeNode(run);
    } else if (res.type === 'rest') {
      const pend = run.pending;
      const nextIsBoss = availableNodes(run).some((id) => getNode(run, id).type === 'boss');
      let acted = false;
      if (run.hp < run.maxHp * (nextIsBoss ? 0.9 : 0.68)) acted = restHeal(run);
      if (!acted && pend.forge && !pend.forgeBought && run.gold >= 35 && run.relics.length < 10) acted = !!restForgeRelic(run) && (pend.done = true, true);
      if (!acted) { const up = bestUpgrade(run); if (up) { restUpgrade(run, up.uid); acted = true; } }
      if (!acted) restHeal(run);
      completeNode(run);
    } else if (res.type === 'shop') {
      const s = run.pending;
      // relics first
      for (let k = 0; k < s.relics.length; k++) {
        const it = s.relics[k];
        if (!it.sold && run.gold >= it.price + (run.relics.length < 6 ? 0 : 20)) shopBuyRelic(run, k);
      }
      // good cards
      let bought = 0;
      for (let k = 0; k < s.cards.length && bought < 2; k++) {
        const it = s.cards[k];
        if (!it.sold && cardRating(it.cardId, it.upgraded) >= 4.6 && run.gold >= it.price + 15 && run.deck.length < 30) { if (shopBuyCard(run, k)) bought++; }
      }
      // potions when slots available
      for (let k = 0; k < s.potions.length; k++) {
        const it = s.potions[k];
        if (!it.sold && run.potions.length < potionCap(run) && run.gold >= it.price + 10) shopBuyPotion(run, k);
      }
      // remove worst if rich
      if (!s.removed && run.gold >= s.removePrice + 20 && run.deck.length > 16) { const w = worstCard(run); shopRemoveCard(run, w.uid); }
      completeNode(run);
    } else if (res.type === 'treasure') {
      openTreasure(run); completeNode(run);
    } else if (res.type === 'event') {
      const pend = run.pending; const ev = EVENTS.find((e) => e.id === pend.eventId);
      const { idx, payload } = bestEventOption(run, ev);
      let ok = resolveEvent(run, idx, payload);
      if (!ok) {
        for (let k = 0; k < ev.options.length && !ok; k++) ok = resolveEvent(run, k, { cardUid: worstCard(run)?.uid });
      }
      completeNode(run);
    }
  }
  return { run, log, won: run.won, dead: run.dead };
}

if (process.argv[1] && process.argv[1].endsWith('v5-solvability.mjs')) {
  const N = +(process.argv[2] || 10);
  const heroes = (process.argv[3] && process.argv[3] !== 'all') ? [process.argv[3]] : CLASSES;
  const OFF = +(process.argv[4] || 0);
  let total = 0, wins = 0; const byHero = {};
  const t0 = Date.now();
  for (const heroId of heroes) {
    let w = 0; const deaths = [];
    for (let i = 0; i < N; i++) {
      const r = playRun(heroId, 1000 + OFF + i * 37 + heroes.indexOf(heroId) * 101);
      total++; if (r.won) { wins++; w++; } else if (r.log?.length) deaths.push(r.log[0]);
    }
    byHero[heroId] = w;
    console.log(heroId, `${w}/${N}`, deaths.slice(0, 4).join(' ; '));
  }
  console.log(`TOTAL ${wins}/${total} = ${(wins / total * 100).toFixed(1)}% in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}