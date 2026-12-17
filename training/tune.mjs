import { createBattle, applyAction, runCombat } from '../src/game/engine.js';
import { planSearch, getNet } from '../src/game/ai.js';
import { rankedPresetDeck, HERO_LIST, ARCHETYPE_KEYS } from '../src/game/content.js';
const net = getNet();
const base = { net: null, alpha: 0, beam: 5, depth: 2, topK: 10, level: 3 };
const tests = [
  ['greedy', { ...base, beam: 3, depth: 1, topK: 8, level: 2 }],
  ['heur_b7_d2', { ...base, beam: 7, depth: 2, topK: 12 }],
  ['heur_b10_d3', { ...base, beam: 10, depth: 3, topK: 14 }],
  ['heur_b16_d3', { ...base, beam: 16, depth: 3, topK: 99 }],
  ['heur_b14_d4', { ...base, beam: 14, depth: 4, topK: 16 }],
  ['net_b8d3_a5', { ...base, net, alpha: 0.5, beam: 8, depth: 3, topK: 12 }],
  ['net_b12d3_a3', { ...base, net, alpha: 0.3, beam: 12, depth: 3, topK: 14 }],
  ['net_b12d3_a8', { ...base, net, alpha: 0.8, beam: 12, depth: 3, topK: 14 }],
  ['net_b16d4_a4', { ...base, net, alpha: 0.4, beam: 16, depth: 4, topK: 16 }],
  ['net_b12d3_a5_top99', { ...base, net, alpha: 0.5, beam: 12, depth: 3, topK: 99 }],
];
function play(seed, cp, ce, h1, h2, a1, a2, d1, d2) {
  const st = createBattle({ seed, player:{heroId:h1, deck:d1, hp:36, maxHp:36}, enemy:{heroId:h2, deck:d2, hp:36, maxHp:36} });
  let g=0; while(!st.winner && g++<30){ for(const [side,cfg] of [['player',cp],['enemy',ce]]){ if(st.winner) break; const plan=planSearch(st, side, cfg); for(const a of plan){ if(st.winner) break; if(!applyAction(st, side, a, null).ok) break; } } if(!st.winner) runCombat(st, null); }
  return st.winner || 'draw';
}
function match(A, B, n) {
  let aw=0,bw=0,dr=0; const hns=HERO_LIST.map(h=>h.id);
  for(let g=0; g<n; g++){
    const h1=hns[g%5], h2=hns[(g+2)%5], a1=ARCHETYPE_KEYS[h1][g%3], a2=ARCHETYPE_KEYS[h2][(g+1)%3];
    const d1=rankedPresetDeck(h1,a1), d2=rankedPresetDeck(h2,a2), seed=9000+g*17;
    let w=play(seed, A, B, h1,h2,a1,a2,d1,d2); if(w==='player') aw++; else if(w==='enemy') bw++; else dr++;
    w=play(seed+1, A, B, h2,h1,a2,a1,d2,d1); if(w==='enemy') aw++; else if(w==='player') bw++; else dr++;
  }
  return {aw,bw,dr,wr: +(aw/(aw+bw)*100).toFixed(1)};
}
const which = [ [tests[1], tests[0]], [tests[2], tests[0]], [tests[3], tests[0]], [tests[4], tests[0]], [tests[5], tests[1]], [tests[6], tests[1]], [tests[7], tests[1]], [tests[8], tests[1]], [tests[9], tests[1]], [tests[2], tests[1]], [tests[4], tests[2]] ];
for (const [A,B] of which) {
  const t0=Date.now(); const r = match(A[1], B[1], 120);
  console.log(`${A[0]} vs ${B[0]}: ${r.aw}-${r.bw} (${r.wr}%) ${(Date.now()-t0)}ms`);
}
