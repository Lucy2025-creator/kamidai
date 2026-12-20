// KAMIDAI v7.7 · 固定轨迹生成（消融对照用，主进程单线程，CPU）
// 用冷启动随机模型 vs score 启发式产 N 局，落固定 JSONL，供 PPO 消融脚本在同一数据上对比配置。
// 合规：只读公开观测 + 己方手牌；不改 src/、expert-weights.js。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as P from '../src/v5/v74-policy.js';
import * as expert from '../src/v5/expert.js';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (k.startsWith('--')) {
      const v = a[i + 1];
      o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
      if (v !== undefined && !v.startsWith('--')) i++;
    }
  }
  return o;
}
const ARGS = parseArgs(process.argv);
const N = Number(ARGS.n || 240);
const OUT = ARGS.out || path.join(ROOT, 'training', 'v77', 'ablation', 'fixed.jsonl');

function safeActions(st, side) {
  try { return enumerateActions(st, side, { positions: false }); } catch { return []; }
}

function sampleIndex(probs, rng, opts = {}) {
  const k = probs.length;
  const noisy = probs;
  const T = Math.max(1e-3, opts.temperature ?? 1);
  const logits = noisy.map((p) => Math.log(Math.max(1e-9, p)) / T);
  const mx = Math.max(...logits, 0);
  const ex = logits.map((l) => Math.exp(l - mx));
  const Z = ex.reduce((a, b) => a + b, 0) || 1;
  const dist = ex.map((x) => x / Z);
  let r = rng(), idx = 0;
  for (let i = 0; i < k; i++) { r -= dist[i]; if (r <= 0) { idx = i; break; } idx = i; }
  return { idx, pi: dist[idx] };
}

const pool = await C.loadDeckPool();
const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
const model = P.mkModel({ seed: 750101 });
const opp = C.getPolicy('score', {});

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const lines = [];
let decisions = 0, failures = 0;

for (let g = 0; g < N; g++) {
  const deckA = sel.decks[g % sel.decks.length];
  const deckB = sel.decks[(g * 7 + 3) % sel.decks.length];
  const modelSide = g % 2 === 0 ? 'player' : 'enemy';
  const oppSide = modelSide === 'player' ? 'enemy' : 'player';
  let st;
  try {
    st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed: 770101 + g });
  } catch (e) { failures++; continue; }
  const rng = C.mkRng(770101 + g);
  const records = [];
  let steps = 0, outer = 0;
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a, rec = null;
        if (now === modelSide) {
          const f = expert.stateFeatures(st, modelSide);
          const acts = safeActions(st, modelSide);
          if (!acts.length) { a = { type: 'end' }; } else {
            const afs = acts.map(P.actionFeatures);
            const res = P.forwardPolicy(model, f, afs);
            const { idx, pi } = sampleIndex(res.probs, rng, { temperature: 0.8 });
            a = acts[idx];
            rec = { f, afs, idx, piOld: pi, value: P.predictValue(model, f), action: idx };
          }
        } else {
          a = opp(st, oppSide, rng);
        }
        try { applyAction(st, now, a, []); }
        catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        if (rec) records.push(rec);
        steps++;
        if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) { failures++; continue; }
  const outcome = st.winner === 'draw' ? 0.5 : (st.winner === modelSide ? 1 : 0);
  const n = records.length;
  records.forEach((rec, i) => {
    lines.push(JSON.stringify({
      episodeId: `ep${g}`, player: modelSide, deckId: deckA.id, heroId: deckA.heroId,
      obsFeatures: rec.f, actionFeatures: rec.afs, legalMask: rec.afs.map(() => 1), action: rec.action,
      oldLogp: Math.log(Math.max(1e-9, rec.piOld)), reward: i === n - 1 ? outcome : 0,
      value: rec.value, done: i === n - 1,
    }));
  });
  decisions += n;
}

fs.writeFileSync(OUT, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
console.log(`[v77-gen-traj] episodes=${N - failures} decisions=${decisions} failures=${failures} -> ${OUT}`);
