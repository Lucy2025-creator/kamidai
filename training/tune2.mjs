import { createBattle, applyAction, runCombat } from '../src/game/engine.js';
import { planSearch, getNet } from '../src/game/ai.js';
import { rankedPresetDeck, HERO_LIST, ARCHETYPE_KEYS } from '../src/game/content.js';
const net = getNet();
const base = { net: null, alpha: 0, beam: 5, depth: 2, topK: 10, level: 3 };
const cfgs = {
  greedy: { ...base, beam: 3, depth: 1, topK: 8, level: 2 },
  heur: { ...base },
  heur_deep: { ...base, beam: 16, depth: 4, topK: 16 },
  heur_wide: { ...base, beam: 30, depth: 2, topK: 99 },
  net_a15_b8d3: { ...base, net, alpha: 0.15, beam: 8, depth: 3, topK: 14 },
  net_a3_b8d3: { ...base, net, alpha: 0.3, beam: 8, depth: 3, topK: 14 },
  net_a45_b8d3: { ...base, net, alpha: 0.45, beam: 8, depth: 3, topK: 14 },
  net_policyonly_b8d3: { ...base, net, alpha: 0, beam: 8, depth: 3, topK: 12 },
  heur_b8d3: { ...base, beam: 8, depth: 3, topK: 12 },
  bestmix_a25_b14d3: { ...base, net, alpha: 0.25, beam: 14, depth: 3, topK: 16 },
  bestmix_a25_b14d4: { ...base, net, alpha: 0.25, beam: 14, depth: 4, topK: 16 },
};
function play(seed, cp, ce, h1, h2, d1, d2) {
  const st = createBattle({ seed, player:{heroId:h1, deck:d1, hp:36, maxHp:36}, enemy:{heroId:h2, deck:d2, hp:36, maxHp:36} });
  let g=0; while(!st.winner && g++<40){ for(const [side,cfg] of [['player',cp],['enemy',ce]]){ if(st.winner) break; const plan=planSearch(st, side, cfg); for(const a of plan){ if(st.winner) break; if(!applyAction(st, side, a, null).ok) break; } } if(!st.winner) runCombat(st, null); }
  return st.winner || 'draw';
}
function match(A, B, nGames) {
  let aw=0,bw=0,dr=0; const hns=HERO_LIST.map(h=>h.id); const sets=Math.ceil(nGames/2);
  for(let i=0;i<sets;i++){
    const h1=hns[i%5], h2=hns[(i+2)%5], a1=ARCHETYPE_KEYS[h1][i%3], a2=ARCHETYPE_KEYS[h2][(i+1)%3];
    const d1=rankedPresetDeck(h1,a1), d2=rankedPresetDeck(h2,a2), seed=9000+i*17;
    let w=play(seed, A, B, h1,h2,d1,d2); if(w==='player') aw++; else if(w==='enemy') bw++; else dr++;
    w=play(seed+1, B, A, h1,h2,d1,d2); if(w==='enemy') aw++; else if(w==='player') bw++; else dr++;
  }
  return {aw,bw,dr,wr: +(aw/Math.max(1,aw+bw)*100).toFixed(1)};
}
const tests = [
  ['heur vs greedy', cfgs.heur, cfgs.greedy],
  ['heur_deep vs heur', cfgs.heur_deep, cfgs.heur],
  ['heur_wide vs heur', cfgs.heur_wide, cfgs.heur],
  ['heur_b8d3 vs heur', cfgs.heur_b8d3, cfgs.heur],
  ['net_a15 vs heur_b8d3', cfgs.net_a15_b8d3, cfgs.heur_b8d3],
  ['net_a3 vs heur_b8d3', cfgs.net_a3_b8d3, cfgs.heur_b8d3],
  ['net_a45 vs heur_b8d3', cfgs.net_a45_b8d3, cfgs.heur_b8d3],
  ['net_policy vs heur_b8d3', cfgs.net_policyonly_b8d3, cfgs.heur_b8d3],
  ['net_a25_b14d3 vs heur_wide', cfgs.bestmix_a25_b14d3, cfgs.heur_wide],
  ['net_a25_b14d3 vs heur_deep', cfgs.bestmix_a25_b14d3, cfgs.heur_deep],
  ['net_a25_b14d4 vs net_a25_b14d3', cfgs.bestmix_a25_b14d4, cfgs.bestmix_a25_b14d3],
];
for (const [name, A, B] of tests) {
  const t0=Date.now(); const r=match(A,B,200); console.log(name+':', `${r.aw}-${r.bw} (${r.wr}%)`, `${(Date.now()-t0)}ms`);
}
