import { CARDS, CARD_MAP } from '../src/game/cards.js';
import { createBattle, enumerateActions, applyAction, runCombat, playCard, getPlayCost } from '../src/game/engine.js';
function rng(seed){let a=seed;return()=>{a=(a+0x6d2b79f5)|0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
const pool = CARDS.filter(c=>c.type==='unit'&&c.rarity<=1&&!c.token).map(c=>c.id);
let errs=0, games=0, wins={player:0,enemy:0,draw:0};
for(let seed=1; seed<=120; seed++){
  const r=rng(seed*7919); const deck=()=>Array.from({length:18},()=>pool[Math.floor(r()*pool.length)]);
  const st=createBattle({seed, player:{hero:'blade',deck:deck(),hp:35,maxHp:35}, enemy:{hero:'oni',deck:deck(),hp:35,maxHp:35}});
  let guard=0;
  while(!st.winner && guard++<60){
    for(const side of ['player','enemy']){
      let g=0;
      while(g++<20){
        const acts=enumerateActions(st,side).filter(a=>a.kind==='play');
        if(!acts.length) break;
        const a=acts[Math.floor(r()*acts.length)];
        const res=applyAction(st,side,a);
        if(!res.ok){ errs++; console.log('playerr', side, a, res.error, st.sides[side].hand.map(x=>x.cardId)); break; }
      }
    }
    runCombat(st, null);
    if(st.winner) break;
  }
  if(!st.winner){ errs++; console.log('no winner seed', seed, st.round, st.sides.player.hp, st.sides.enemy.hp); }
  else { wins[st.winner]++; games++; }
}
console.log('games', games, wins, 'errs', errs, 'cards', CARDS.length);

