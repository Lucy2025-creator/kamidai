// v7.2 · 固定小规模对比：多世界信念确定化 worlds=1 / 2 / 4 对 score bot 的头对头。
// 隐藏信息合规：搜索确定化只基于公开观测 + 己方手牌；不读对手真实手牌/牌库/奥秘身份。
// 用法：node scripts/v72-worlds-compare.mjs [--model <candidate.json>] [--pairs 15] [--out training/v72/rl/worlds-compare.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { deserialize } from '../src/v5/v71-model.js';
import { searchPolicyAction } from '../src/v5/v71-search.js';
import { scoreBotAction } from '../src/v5/v70-bots.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function parseArgs(argv) { const o = {}; for (let i = 2; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const v = argv[i + 1]; o[a.slice(2)] = (v === undefined || v.startsWith('--')) ? true : (isNaN(Number(v)) ? argv[++i] : Number(argv[++i])); } } return o; }
const ARGS = parseArgs(process.argv);
const MODEL = path.resolve(ROOT, ARGS.model || 'training/v72/rl/candidate.json');
const PAIRS = Math.max(4, Number(ARGS.pairs || 15));
const OUT = path.resolve(ROOT, ARGS.out || 'training/v72/rl/worlds-compare.json');

const cand = JSON.parse(fs.readFileSync(MODEL, 'utf8'));
const model = deserialize(cand);
const decks = DECK_DB.filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
const evalDecks = decks.slice(0, 24);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function playOne(da, db, worlds, seed, modelSide) {
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); } catch (e) { return 'draw'; }
  const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
  const searchCfg = { depth: 2, width: 6, budget: 5, worlds, puctC: 1.25, determinize: 'belief' };
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      try { a = now === modelSide ? searchPolicyAction(st, now, model, searchCfg) : scoreBotAction(st, now, now === 'player' ? pa : pb); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  return st.winner || 'draw';
}

function runWorlds(worlds) {
  const t0 = Date.now();
  let cw = 0, bw = 0, dr = 0;
  for (let i = 0; i < PAIRS; i++) {
    const da = evalDecks[(i * 3 + 1) % evalDecks.length];
    let db = evalDecks[(i * 7 + 5) % evalDecks.length]; if (db === da) db = evalDecks[(i * 7 + 6) % evalDecks.length];
    const seed = 770000 + i * 104729;
    const w1 = playOne(da, db, worlds, seed, 'player');
    if (w1 === 'player') cw++; else if (w1 === 'enemy') bw++; else dr++;
    const w2 = playOne(da, db, worlds, seed, 'enemy');
    if (w2 === 'enemy') cw++; else if (w2 === 'player') bw++; else dr++;
  }
  const g = cw + bw + dr;
  return { worlds, games: g, modelWins: cw, scoreWins: bw, draws: dr, winrate: +((cw + dr * 0.5) / Math.max(1, g)).toFixed(3), elapsedMs: Date.now() - t0, perGameMs: Math.round((Date.now() - t0) / Math.max(1, g)) };
}

const results = [1, 2, 4].map((w) => runWorlds(w));
const out = {
  generatedAt: new Date().toISOString(),
  model: MODEL,
  opponent: 'score',
  pairs: PAIRS,
  protocol: '固定牌组/seed；双向换边；隐藏信息；belief 后验确定化。',
  results,
  note: '小样本（每配置 ' + PAIRS * 2 + ' 局），CI 很宽，仅用于观察多世界方向与耗时代价，不作显著结论。',
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
for (const r of results) console.log(`worlds=${r.worlds}: ${r.modelWins}-${r.scoreWins}-${r.draws} 胜率 ${r.winrate} 均 ${r.perGameMs}ms/局`);
console.log('[saved]', OUT);
