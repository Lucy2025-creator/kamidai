import { createBattle, applyAction, runCombat } from '../src/game/engine.js';
import { planSearch, getNet } from '../src/game/ai.js';
import { rankedPresetDeck, HERO_LIST, ARCHETYPE_KEYS } from '../src/game/content.js';
const net = getNet();
function play(seed, cp, ce, h1, h2, d1, d2) { const st=createBattle({seed, player:{heroId:h1,deck:d1,hp:36,maxHp:36}, enemy:{heroId:h2,deck:d2,hp:36,maxHp:36}}); let g=0; while(!st.winner&&g++<40){ for(const [side,cfg] of [['player',cp],['enemy',ce]]){ if(st.winner)break; const plan=planSearch(st, side, cfg); for(const a of plan){ if(st.winner)break; if(!applyAction(st, side, a, null).ok)break; } } if(!st.winner) runCombat(st, null); } return st.winner||'draw'; }
function match(A,B,nGames){ let aw=0,bw=0,dr=0; const hns=HERO_LIST.map(h=>h.id); for(let i=0;i<Math.ceil(nGames/2);i++){ const h1=hns[i%5], h2=hns[(i+2)%5], a1=ARCHETYPE_KEYS[h1][i%3], a2=ARCHETYPE_KEYS[h2][(i+1)%3]; const d1=rankedPresetDeck(h1,a1), d2=rankedPresetDeck(h2,a2), seed=30000+i*29; let w=play(seed,A,B,h1,h2,d1,d2); if(w==='player')aw++; else if(w==='enemy')bw++; else dr++; w=play(seed+1,B,A,h1,h2,d1,d2); if(w==='enemy')aw++; else if(w==='player')bw++; else dr++; } return {aw,bw,dr,wr:+(aw/Math.max(1,aw+bw)*100).toFixed(1)}; }
const H = { level:3, net:null, alpha:0, beam:5, depth:2, topK:10 };
const cfgs = {
  net_a0_b5d2: { ...H, net, alpha: 0.0 },
  net_a35_b5d2: { ...H, net, alpha: 0.35 },
  net_a35_b6d2_top99: { ...H, net, alpha: 0.35, beam: 6, topK: 99 },
  net_a35_b8d2: { ...H, net, alpha: 0.35, beam: 8, topK: 12 },
  net_a35_b8d3: { ...H, net, alpha: 0.35, beam: 8, depth: 3, topK: 12 },
  net_a35_b10d2: { ...H, net, alpha: 0.35, beam: 10, topK: 12 },
  net_a5_b10d2: { ...H, net, alpha: 0.5, beam: 10, topK: 12 },
};
for (const [name, cfg] of Object.entries(cfgs)) { const t0=Date.now(); const r=match(cfg,H,600); console.log(name+' vs heur:', `${r.aw}-${r.bw} draw ${r.dr} (${r.wr}%)`, `${Date.now()-t0}ms`); }
