// v7.2 吞吐探针：对比 无搜索 / worlds1 / worlds2(belief) 下的局/秒与搜索耗时占比。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { deserialize, stateVector, actionVector, forwardPolicy } from '../src/v5/v71-model.js';
import { searchDecision } from '../src/v5/v71-search.js';
import { policyAction } from '../src/v5/v70-bots.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { HS_HERO_IDS } from '../src/v5/cards.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cand = JSON.parse(fs.readFileSync(path.join(ROOT, 'training/v71/train/candidate.json'), 'utf8'));
const model = deserialize(cand);
const decks = DECK_DB.filter((d) => d && HS_HERO_IDS.includes(d.heroId) && d.cards.length >= 20);
const N = Number(process.argv[2] || 120);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function run(worlds, searchRatio) {
  const cfg = { depth: 2, width: 6, budget: 5, worlds, puctC: 1.25, determinize: 'belief' };
  let games = 0, decisions = 0, searched = 0, searchMs = 0;
  const t0 = process.hrtime.bigint();
  for (let g = 0; g < N; g++) {
    const da = decks[g % decks.length], db = decks[(g + 7) % decks.length];
    let st;
    try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed: g + 1 }); } catch (e) { continue; }
    const rng = mkRng(g + 7);
    const oppKey = ['self', 'greedy', 'score', 'mcts'][g % 4];
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0t = st.turn; let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0t && inner++ < 16 && steps < 620) {
        let a;
        if (now === 'player') {
          const f = stateVector(st, now);
          const acts = enumerateActions(st, now, { positions: false });
          const af = acts.map((x) => actionVector(st, now, x));
          let pi;
          if (rng() < searchRatio) {
            const ts = process.hrtime.bigint();
            const d = searchDecision(st, now, model, cfg);
            searchMs += Number(process.hrtime.bigint() - ts) / 1e6;
            pi = d.pi; searched++; a = d.best;
          } else {
            const r = forwardPolicy(model, f, af); pi = r.probs;
            let best = 0, bs = -1e18;
            for (let i = 0; i < acts.length; i++) { if (pi[i] > bs) { bs = pi[i]; best = i; } }
            a = acts[best] || { type: 'end' };
          }
          decisions++;
        } else {
          try { a = policyAction(oppKey, st, now, rng, 4); } catch (e) { a = { type: 'end' }; }
        }
        try { applyAction(st, now, a, []); } catch (e) { st.winner = st.winner || 'draw'; break; }
        steps++; if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0t) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
      if (st.active === now && st.turn === t0t && !st.winner) break;
    }
    games++;
  }
  const totalMs = Number(process.hrtime.bigint() - t0) / 1e6;
  return { worlds, searchRatio, games, decisions, searched, totalMs: +totalMs.toFixed(1), gamesPerSec: +(games / (totalMs / 1000)).toFixed(1), searchMs: +searchMs.toFixed(1), searchShare: +(searchMs / totalMs).toFixed(2) };
}

for (const [w, sr] of [[1, 0], [1, 0.04], [2, 0.04], [4, 0.04]]) {
  console.log(JSON.stringify(run(w, sr)));
}
