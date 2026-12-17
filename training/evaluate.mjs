// Head-to-head benchmark for KamiNet and search baselines.
// Usage: node training/evaluate.mjs --games 20 --tag v2
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, runCombat } from '../src/game/engine.js';
import { planSearch, getNet, getNetInfo } from '../src/game/ai.js';
import { rankedPresetDeck, HERO_LIST, ARCHETYPE_KEYS, BOTS, tierFor, botDeck, botHero } from '../src/game/content.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, def) { const i = args.indexOf('--' + name); return i >= 0 ? (args[i + 1] ?? true) : def; }
const GAMES = parseInt(arg('games', '20'), 10);
const TAG = arg('tag', 'v2');
const QUICK = args.includes('--quick');
// KamiNet v4 evaluation: both sides use the tactical order action space (matches live Battle AI).
const TACTICS = !args.includes('--no-tactics');
const net = getNet();
if (!net) { console.error('no trained net'); process.exit(1); }
const info = getNetInfo();

const CONFIGS = {
  greedy: { name: '贪心浪人', desc: '单步贪心 + 启发式估值', level: 2, opts: { net: null, alpha: 0, beam: 3, depth: 1, topK: 8 } },
  heuristic: { name: '军师搜索', desc: '两步束搜索 + 启发式', level: 3, opts: { net: null, alpha: 0, beam: 5, depth: 2, topK: 10 } },
  hand_deep: { name: '手算宗师', desc: '三步宽束搜索 + 纯启发式（无神经网络）', level: 5, opts: { net: null, alpha: 0, beam: 8, depth: 3, topK: 12 } },
  kami_l3: { name: 'KamiNet·影舞', desc: 'KamiNet 估值 + 两步搜索', level: 3, opts: { net, alpha: 0.3, beam: 5, depth: 2, topK: 10 } },
  kami_l4: { name: 'KamiNet·深谋', desc: 'KamiNet 估值 + 更宽的两步束搜索', level: 4, opts: { net, alpha: 0.35, beam: 7, depth: 2, topK: 11 } },
  kami_l5: { name: 'KamiNet·神域', desc: 'KamiNet 估值 + 三步宽束搜索', level: 5, opts: { net, alpha: 0.35, beam: 8, depth: 3, topK: 12 } },
};
const MATCHUPS = QUICK
  ? [['kami_l5', 'greedy'], ['kami_l5', 'hand_deep'], ['kami_l4', 'heuristic'], ['hand_deep', 'heuristic']]
  : [['kami_l5', 'greedy'], ['kami_l5', 'heuristic'], ['kami_l5', 'hand_deep'], ['kami_l5', 'kami_l4'], ['kami_l4', 'heuristic'], ['kami_l3', 'greedy'], ['hand_deep', 'heuristic'], ['heuristic', 'greedy']];

function makeGame(seed, heroA, heroB, deckA, deckB) {
  return createBattle({
    seed, player: { heroId: heroA, deck: deckA, hp: 36, maxHp: 36, heroId: heroA }, enemy: { heroId: heroB, deck: deckB, hp: 36, maxHp: 36 },
  });
}

function playGame(seed, cfgP, cfgE, heroP, heroE, archP, archE, deckP, deckE) {
  const st = createBattle({
    seed,
    player: { heroId: heroP, deck: deckP, hp: 36, maxHp: 36 },
    enemy: { heroId: heroE, deck: deckE, hp: 36, maxHp: 36 },
  });
  let guard = 0;
  while (!st.winner && guard++ < 30) {
    for (const [side, cfg] of [['player', cfgP], ['enemy', cfgE]]) {
      if (st.winner) break;
      const plan = planSearch(st, side, { ...cfg.opts, level: cfg.level, tactics: TACTICS });
      for (const a of plan) {
        if (st.winner) break;
        const res = applyAction(st, side, a, null);
        if (!res.ok) break;
      }
    }
    if (!st.winner) runCombat(st, null);
  }
  return st.winner || 'draw';
}

const t0 = Date.now();
const gameResults = [];
for (const [aKey, bKey] of MATCHUPS) {
  const A = CONFIGS[aKey], B = CONFIGS[bKey];
  let aWins = 0, bWins = 0, draws = 0;
  const perGame = Math.max(1, Math.floor(GAMES / 2));
  for (let g = 0; g < perGame; g++) {
    const h1 = HERO_LIST[g % HERO_LIST.length].id, h2 = HERO_LIST[(g + 2) % HERO_LIST.length].id;
    const a1 = ARCHETYPE_KEYS[h1][g % 3], a2 = ARCHETYPE_KEYS[h2][(g + 1) % 3];
    const deckA = rankedPresetDeck(h1, a1), deckB = rankedPresetDeck(h2, a2);
    const seed1 = 7000 + g * 13 + aKey.length * 31 + bKey.length * 7;
    // Game 1: A plays player side; Game 2: same decks, seats swapped so A plays enemy side.
    let w = playGame(seed1, A, B, h1, h2, a1, a2, deckA, deckB);
    if (w === 'player') aWins++; else if (w === 'enemy') bWins++; else draws++;
    w = playGame(seed1 + 1, B, A, h1, h2, a1, a2, deckA, deckB);
    if (w === 'enemy') aWins++; else if (w === 'player') bWins++; else draws++;
  }
  const games = aWins + bWins + draws;
  gameResults.push({ a: aKey, b: bKey, aName: A.name, bName: B.name, games, aWins, bWins, draws, aWinRate: +(aWins / Math.max(1, games - draws)).toFixed(3), bWinRate: +(bWins / Math.max(1, games - draws)).toFixed(3) });
  console.log(`${A.name} vs ${B.name}: ${aWins}-${bWins} (draw ${draws}) | ${(aWins / Math.max(1, games - draws) * 100).toFixed(1)}% | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

// Bradley-Terry ratings anchored at greedy = 1000, scale 400
const keys = Object.keys(CONFIGS);
const ratings = Object.fromEntries(keys.map((k) => [k, k === 'greedy' ? 1000 : 1400]));
const pairs = gameResults.map((r) => ({ a: r.a, b: r.b, w: r.aWins, l: r.bWins }));
for (let it = 0; it < 600; it++) {
  for (const k of keys) {
    if (k === 'greedy') continue;
    let num = 0, den = 0;
    for (const p of pairs) {
      const isA = p.a === k, isB = p.b === k;
      if (!isA && !isB) continue;
      const opp = isA ? p.b : p.a; const w = isA ? p.w : p.l; const n = w + (isA ? p.l : p.w);
      const ea = 1 / (1 + Math.pow(10, (ratings[opp] - ratings[k]) / 400));
      num += w; den += n * ea;
    }
    if (den > 0) ratings[k] = ratings[k] + 60 * (num - den) / Math.max(1, den);
  }
}
const roundedRatings = Object.fromEntries(Object.entries(ratings).map(([k, v]) => [k, Math.round(v)]));

const out = {
  model: { version: info.version, label: info.label, trained_at: info.trained_at, params: info.params, metrics: info.metrics },
  generated_at: new Date().toISOString(), games_per_matchup: GAMES, seconds: +((Date.now() - t0) / 1000).toFixed(1), tactics: TACTICS,
  configs: Object.fromEntries(keys.map((k) => [k, { name: CONFIGS[k].name, desc: CONFIGS[k].desc }])),
  matchups: gameResults, ratings: roundedRatings,
};
const ART = path.join(__dirname, 'artifacts');
fs.writeFileSync(path.join(ART, `eval_${TAG}.json`), JSON.stringify(out, null, 2));
fs.writeFileSync(path.join(ART, 'eval_latest.json'), JSON.stringify(out, null, 2));
const pub = path.join(__dirname, '..', 'public', 'ai');
try { fs.copyFileSync(path.join(ART, 'eval_latest.json'), path.join(pub, 'eval.json')); } catch (e) {}
console.log('RATINGS', roundedRatings);
console.log('SAVED', path.join(ART, `eval_${TAG}.json`));
