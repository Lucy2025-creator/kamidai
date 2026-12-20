import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { stateFeatures, quickPolicyAction } from '../src/v5/expert.js';
import { policyAction } from '../src/v5/v70-bots.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';
import { DECK_DB } from '../src/v5/deck-db.js';
const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const mix = { greedy: 0.25, score: 0.25, mcts: 0.2, deployed: 0.2, random: 0.1 };
function sample(r) { let x = r(), a = 0; for (const k of Object.keys(mix)) { a += mix[k]; if (x <= a) return k; } return 'greedy'; }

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

const opp = {};
for (let g = 0; g < 40; g++) {
  const da = decks[g % decks.length], db = decks[(g + 7) % decks.length];
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: 90000 + g * 131 }); }
  catch (e) { continue; }
  const r = rng(90000 + g * 131);
  const ok = sample(r);
  opp[ok] = opp[ok] || { w: 0, l: 0, d: 0 };
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      if (now === 'player') a = deployedPolicy(st, now, r);
      else { try { a = policyAction(ok, st, now, r, 8); } catch (e) { a = { type: 'end' }; } }
      if (!a || !a.type) a = { type: 'end' };
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  if (st.winner === 'player') opp[ok].w++; else if (st.winner === 'enemy') opp[ok].l++; else opp[ok].d++;
}
console.log(JSON.stringify(opp, null, 2));
