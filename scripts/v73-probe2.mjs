import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import * as M from '../src/v5/v73-model.js';
import { policyAction } from '../src/v5/v70-bots.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const model = M.initModel({ seed: 1 });
const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function modelAct(st, side, r) {
  let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return { type: 'end' };
  const f = M.stateVector(st, side);
  const af = acts.map((a) => M.actionVector(st, side, a));
  const { probs } = M.forwardPolicy(model, f, af);
  let best = 0, bs = -1e18;
  for (let i = 0; i < acts.length; i++) { const s = probs[i] + (r() - 0.5) * 0.03; if (s > bs) { bs = s; best = i; } }
  return acts[best];
}

for (let g = 0; g < 12; g++) {
  const da = decks[g % decks.length], db = decks[(g + 7) % decks.length];
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: 90000 + g * 131 }); }
  catch (e) { console.log('create fail', e.message); continue; }
  const r = rng(90000 + g * 131);
  let steps = 0, outer = 0, decisions = 0, throws = 0, emptyActs = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      if (now === 'player') { a = modelAct(st, now, r); decisions++; if (!a || !a.type) emptyActs++; }
      else { try { a = policyAction('greedy', st, now, r, 8); } catch (e) { throws++; a = { type: 'end' }; } }
      try { applyAction(st, now, a, []); } catch (e) { throws++; try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  console.log(`g${g} winner=${st.winner} turn=${st.turn} decisions=${decisions} throws=${throws} empty=${emptyActs} p=${st.players.player.hp} e=${st.players.enemy.hp}`);
}
