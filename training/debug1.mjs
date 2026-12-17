import { createBattle, applyAction, runCombat, enumerateActions } from '../src/game/engine.js';
import { planSearch, leafScore, heuristicRaw } from '../src/game/ai.js';
import { rankedPresetDeck } from '../src/game/content.js';
const base={net:null,alpha:0,beam:3,depth:1,topK:8,level:2};
const st=createBattle({seed: 12001, player:{heroId:'blade', deck:rankedPresetDeck('blade','iai'), hp:36,maxHp:36}, enemy:{heroId:'oni', deck:rankedPresetDeck('oni','rage'), hp:36,maxHp:36}});
console.log('initial hands', st.sides.player.hand.map(c=>c.cardId), st.sides.enemy.hand.map(c=>c.cardId), 'energy', st.sides.player.energy, st.sides.enemy.energy);
for(let round=0; round<8 && !st.winner; round++){
  console.log('--- round', st.round, 'hp', st.sides.player.hp, st.sides.enemy.hp, 'energy', st.sides.player.energy, st.sides.enemy.energy);
  for (const side of ['player','enemy']) {
    if (side==='enemy') { console.log('enemy noop'); break; }
    const acts = enumerateActions(st, side);
    console.log(side, 'actions', acts.map(a=>a.kind==='end'?'end':`${a.handIndex}->${a.target?a.target.side[0]+a.target.slot:''}`).join(','), 'plan', JSON.stringify(planSearch(st, side, base)));
    const plan = planSearch(st, side, base);
    for(const a of plan){ const res=applyAction(st, side, a, null); console.log('apply', JSON.stringify(a), res.ok, res.error||''); }
    console.log('board after plan', st.sides.player.board.map(u=>u?u.name+' '+u.atk+'/'+u.hp:null), st.sides.enemy.board.map(u=>u?u.name:null));
  }
  runCombat(st, []);
  console.log('after combat hp', st.sides.player.hp, st.sides.enemy.hp, 'boardP', st.sides.player.board.map(u=>u?u.name+' '+u.atk+'/'+u.hp:null), 'deadE', st.sides.enemy.dead.length);
}
console.log('winner', st.winner, 'round', st.round);
