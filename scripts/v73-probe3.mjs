import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { stateFeatures, quickPolicyAction } from '../src/v5/expert.js';
import { policyAction } from '../src/v5/v70-bots.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';
import { DECK_DB } from '../src/v5/deck-db.js';
const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function deployedPolicy(st, side, r) {
  let primary = { type: 'end' };
  try { primary = quickPolicyAction(st, side, r) || primary; } catch (e) { primary = { type: 'end' }; }
  let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return primary;
  let best = primary, bs = -1e9;
  for (const a of acts) {
    let cl; try { cl = JSON.parse(JSON.stringify(st)); } catch (e) { continue; }
    try { applyAction(cl, side, a, []); } catch (e) { continue; }
    if (cl.winner === side) { best = a; break; }
    if (cl.winner) continue;
    const f = stateFeatures(cl, side);
    let z = Number(EXPERT_MODEL.bias) || 0; const w = EXPERT_MODEL.w || [];
    for (let i = 0; i < f.length && i < w.length; i++) z += (Number(w[i]) || 0) * f[i];
    const s = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    if (s > bs) { bs = s; best = a; }
  }
  return best || { type: 'end' };
}

const oppName = process.argv[2] || 'greedy';
let wins = 0, losses = 0, draws = 0;
for (let g = 0; g < 24; g++) {
  const da = decks[g % decks.length], db = decks[(g + 7) % decks.length];
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: 90000 + g * 131 }); }
  catch (e) { console.log('create fail', e.message); continue; }
  const r = rng(90000 + g * 131);
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      if (now === 'player') a = deployedPolicy(st, now, r);
      else { try { a = policyAction(oppName, st, now, r, 8); } catch (e) { a = { type: 'end' }; } }
      if (!a || !a.type) a = { type: 'end' };
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  if (st.winner === 'player') wins++; else if (st.winner === 'enemy') losses++; else draws++;
  console.log(`g${g} vs ${oppName} winner=${st.winner} turn=${st.turn} p=${st.players.player.hp} e=${st.players.enemy.hp}`);
}
console.log(`DEPLOYED vs ${oppName}: W${wins} L${losses} D${draws} wr=${(wins + draws * 0.5) / (wins + losses + draws)}`);
