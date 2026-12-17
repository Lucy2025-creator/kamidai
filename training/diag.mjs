import { createBattle, applyAction, runCombat, enumerateActions } from '../src/game/engine.js';
import { planSearch, planAITurn, heuristicRaw, leafScore } from '../src/game/ai.js';
import { rankedPresetDeck, HERO_LIST, ARCHETYPE_KEYS } from '../src/game/content.js';
function rng(seed){let a=seed;return()=>{a=(a+0x6d2b79f5)|0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
const base={net:null,alpha:0,beam:5,depth:2,topK:10,level:3};
const cfgs = { greedy:{...base,beam:3,depth:1,topK:8,level:2}, full2:{...base,beam:60,depth:2,topK:99}, greedy2:{...base,beam:15,depth:2,topK:20}, noop:{level:0} };
function stepHeur(st, side, r){ const acts=enumerateActions(st,side); if(acts.length<=1) return; const a=acts[Math.floor(r()*acts.length)]; applyAction(st,side,a,null); }
function play(seed, cfgP, cfgE, h1,h2,d1,d2, typeP='bot', typeE='bot') {
  const st=createBattle({seed, player:{heroId:h1, deck:d1, hp:36,maxHp:36}, enemy:{heroId:h2, deck:d2, hp:36,maxHp:36}});
  const r=rng(seed*131+7); let g=0;
  while(!st.winner && g++<40){
    for(const side of ['player','enemy']){
      if(st.winner) break;
      const cfg = side==='player'?cfgP:cfgE; const typ = side==='player'?typeP:typeE;
      if(typ==='random'){ for(let k=0;k<3;k++) stepHeur(st, side, r); }
      else if(typ==='noop'){}
      else { const plan=planSearch(st, side, cfg); for(const a of plan){ if(st.winner) break; if(!applyAction(st, side, a, null).ok) break; } }
    }
    if(!st.winner) runCombat(st, null);
  }
  return {winner: st.winner||'draw', round: st.round, hpP:st.sides.player.hp, hpE:st.sides.enemy.hp};
}
function match(name, A, B, typA, typB, n) {
  let aw=0,bw=0,dr=0,hns=HERO_LIST.map(h=>h.id); let hpLeft=0, rounds=0, cnt=0;
  for(let g=0; g<n; g++){
    const h1=hns[g%5], h2=hns[(g+2)%5], a1=ARCHETYPE_KEYS[h1][g%3], a2=ARCHETYPE_KEYS[h2][(g+1)%3];
    const d1=rankedPresetDeck(h1,a1), d2=rankedPresetDeck(h2,a2), seed=12000+g*17;
    let res=play(seed,A,B,h1,h2,d1,d2,typA,typB); if(res.winner==='player') aw++; else if(res.winner==='enemy') bw++; else dr++; hpLeft += res.winner==='player'?res.hpP:res.hpE; rounds+=res.round; cnt++;
    res=play(seed+1,A,B,h2,h1,d2,d1,typA,typB); if(res.winner==='enemy') aw++; else if(res.winner==='player') bw++; else dr++; hpLeft += res.winner==='enemy'?res.hpE:res.hpP; rounds+=res.round; cnt++;
  }
  console.log(name, `${aw}-${bw} draw ${dr}`, 'win%', (aw/(aw+bw)*100).toFixed(1), 'avgWinnerHp', (hpLeft/cnt).toFixed(1), 'avgRounds', (rounds/cnt).toFixed(1));
}
match('greedy vs random(3 plays)', cfgs.greedy, null, 'bot','random', 200);
match('greedy vs noop', cfgs.greedy, null, 'bot','noop', 60);
match('greedy vs full2', cfgs.greedy, cfgs.full2, 'bot','bot', 100);
match('greedy vs greedy2(b15 d2)', cfgs.greedy, cfgs.greedy2, 'bot','bot', 100);
