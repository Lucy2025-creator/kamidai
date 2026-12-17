import { createBattle, applyAction, runCombat } from '../src/game/engine.js';
import { planAITurn, getNetInfo } from '../src/game/ai.js';
import { rankedPresetDeck } from '../src/game/content.js';
console.log('net', JSON.stringify({v:getNetInfo().version, acc:getNetInfo().val_value_acc, params:getNetInfo().params}));
for (const lv of [2,3,4,5]) {
  const st=createBattle({seed: 77+lv, player:{heroId:'shrine', deck:rankedPresetDeck('shrine','prayer'), hp:36,maxHp:36}, enemy:{heroId:'oni', deck:rankedPresetDeck('oni','rage'), hp:36,maxHp:36}});
  let g=0, t0=performance.now(); let aiMs=0, calls=0;
  while(!st.winner && g++<30){ for(const side of ['player','enemy']){ if(st.winner)break; const t=performance.now(); const plan=planAITurn(st,side, side==='enemy'?lv:3); aiMs+=performance.now()-t; calls++; for(const a of plan){ if(st.winner)break; if(!applyAction(st,side,a,null).ok)break; } } if(!st.winner) runCombat(st,null); }
  console.log('enemy lv', lv, 'winner', st.winner, 'round', st.round, 'ms', (performance.now()-t0).toFixed(0), 'avg plan ms', (aiMs/calls).toFixed(1));
}
