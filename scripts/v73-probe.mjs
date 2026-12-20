import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { DECK_DB } from '../src/v5/deck-db.js';
const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

let agg = { games: 0, winner: {}, turns: [], decisions: 0, throws: 0 };
for (let g = 0; g < 30; g++) {
  const da = decks[g % decks.length], db = decks[(g + 7) % decks.length];
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: 90000 + g * 131 }); }
  catch (e) { console.log('create fail', g, e.message); continue; }
  const r = rng(90000 + g * 131);
  let steps = 0, outer = 0, decisions = 0, threw = false;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let acts = []; try { acts = enumerateActions(st, now, { positions: false }); } catch (e) { acts = []; }
      let a = acts[Math.floor(r() * acts.length)] || { type: 'end' };
      if (now === 'player') decisions++;
      try { applyAction(st, now, a, []); }
      catch (e) { threw = true; agg.throws++; try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  agg.games++; agg.winner[st.winner] = (agg.winner[st.winner] || 0) + 1; agg.turns.push(st.turn); agg.decisions += decisions;
  console.log(`g${g} winner=${st.winner} turn=${st.turn} decisions=${decisions} threw=${threw} active=${st.active} playerHp=${st.players.player.hp} enemyHp=${st.players.enemy.hp}`);
}
console.log('AGG', JSON.stringify(agg));
