// v7.1 吞吐/分项基准（scripts/v71-bench.mjs）：测量自对弈快速策略下各环节耗时占比。
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { initModel, stateVector, actionVector, forwardPolicy } from '../src/v5/v71-model.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { HS_HERO_IDS } from '../src/v5/cards.js';

const HERO_SET = new Set(HS_HERO_IDS);
const decks = DECK_DB.filter((d) => d && HERO_SET.has(d.heroId) && d.cards.length >= 20);
const model = initModel({ seed: 1 });

let tEnum = 0, tFeat = 0, tAct = 0, tFwd = 0, tApply = 0, tOther = 0;
let decisions = 0, games = 0;
const N = Number(process.argv[2] || 300);

function pick(rng) { return decks[Math.floor(rng() * decks.length)]; }
function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

for (let g = 0; g < N; g++) {
  const da = pick(mkRng(g * 13)), db = pick(mkRng(g * 29 + 5));
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: g + 1 }); } catch (e) { continue; }
  const rng = mkRng(g + 7);
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let acts = [];
      let a;
      let t = process.hrtime.bigint();
      try { acts = enumerateActions(st, now, { positions: false }); } catch (e) { acts = []; }
      tEnum += Number(process.hrtime.bigint() - t) / 1e6;
      t = process.hrtime.bigint();
      const f = stateVector(st, now);
      tFeat += Number(process.hrtime.bigint() - t) / 1e6;
      t = process.hrtime.bigint();
      const af = acts.map((x) => actionVector(st, now, x));
      tAct += Number(process.hrtime.bigint() - t) / 1e6;
      t = process.hrtime.bigint();
      const { probs } = forwardPolicy(model, f, af);
      tFwd += Number(process.hrtime.bigint() - t) / 1e6;
      let best = 0, bs = -1e18;
      for (let i = 0; i < acts.length; i++) { if (probs[i] > bs) { bs = probs[i]; best = i; } }
      a = acts[best] || { type: 'end' };
      t = process.hrtime.bigint();
      applyAction(st, now, a, []);
      tApply += Number(process.hrtime.bigint() - t) / 1e6;
      decisions++; steps++;
      if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) applyAction(st, now, { type: 'end' }, []);
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  games++;
}

const total = tEnum + tFeat + tAct + tFwd + tApply;
console.log(JSON.stringify({
  games, decisions, decisionsPerGame: +(decisions / games).toFixed(1),
  totalMs: +total.toFixed(1), gamesPerSec: +(games / (total / 1000)).toFixed(1),
  breakdownMs: { enumerate: +tEnum.toFixed(1), stateFeat: +tFeat.toFixed(1), actionFeat: +tAct.toFixed(1), policyFwd: +tFwd.toFixed(1), apply: +tApply.toFixed(1) },
  share: { enumerate: +(tEnum / total).toFixed(2), stateFeat: +(tFeat / total).toFixed(2), actionFeat: +(tAct / total).toFixed(2), policyFwd: +(tFwd / total).toFixed(2), apply: +(tApply / total).toFixed(2) },
}, null, 2));
