// Legacy-vs-retrained benchmark on the new 3-row rules.
// The old KamiNet v3 (89-action head) cannot emit tactical orders, so it is evaluated with the
// default (non-tactical) planner while the new KamiNet v4 uses the tactical planner.
// Usage: node training/eval_legacy.mjs --games 100 --legacy training/artifacts/kaminet_3.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, runCombat } from '../src/game/engine.js';
import { planSearch, getNet, getNetInfo } from '../src/game/ai.js';
import { encodeState } from '../src/game/features.js';
import { rankedPresetDeck, HERO_LIST, ARCHETYPE_KEYS } from '../src/game/content.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, def) { const i = args.indexOf('--' + name); return i >= 0 ? (args[i + 1] ?? true) : def; }
const GAMES = parseInt(arg('games', '100'), 10);
const LEGACY_PATH = path.resolve(arg('legacy', path.join(__dirname, 'artifacts', 'kaminet_3.json')));
const TAG = arg('tag', 'legacy');

// Minimal forward pass for the old 89-action model (same math as KamiNet, no current-shape validation).
class LegacyKamiNet {
  constructor(data) {
    const a = data.arch_flat;
    this.ok = !!a; this.arch = a;
    this.fc1w = Float32Array.from(data.fc1_w); this.fc1b = Float32Array.from(data.fc1_b);
    this.fc2w = Float32Array.from(data.fc2_w); this.fc2b = Float32Array.from(data.fc2_b);
    this.pw = Float32Array.from(data.policy_w); this.pb = Float32Array.from(data.policy_b);
    this.vw = Float32Array.from(data.value_w); this.vb = data.value_b;
    this.training = data.training || {}; this.metrics = data.metrics || {};
  }
  forward(features) {
    const { input, h1, h2 } = this.arch; const x = features;
    const z1 = new Float32Array(h1);
    for (let i = 0; i < h1; i++) { let s = this.fc1b[i]; const off = i * input; for (let j = 0; j < input; j++) s += this.fc1w[off + j] * x[j]; z1[i] = s > 0 ? s : 0; }
    const z2 = new Float32Array(h2);
    for (let i = 0; i < h2; i++) { let s = this.fc2b[i]; const off = i * h1; for (let j = 0; j < h1; j++) s += this.fc2w[off + j] * z1[j]; z2[i] = s > 0 ? s : 0; }
    let v = this.vb; for (let j = 0; j < h2; j++) v += this.vw[j] * z2[j];
    const value = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, v))));
    const logits = new Float32Array(this.arch.policy);
    for (let i = 0; i < this.arch.policy; i++) { let s = this.pb[i]; const off = i * h2; for (let j = 0; j < h2; j++) s += this.pw[off + j] * z2[j]; logits[i] = s; }
    return { value, logits };
  }
  valueProb(state, sideName) { return this.forward(encodeState(state, sideName)).value; }
  policy(state, sideName) { return this.forward(encodeState(state, sideName)).logits; }
}

const newNet = getNet();
const oldNet = new LegacyKamiNet(JSON.parse(fs.readFileSync(LEGACY_PATH, 'utf8')));
if (!newNet) { console.error('no current net (src/game/kaminet.js) — train/export KamiNet v4 first'); process.exit(1); }
const info = getNetInfo();

const CONFIGS = {
  new_l5: { name: 'KamiNet v4 · 神域（战术指令）', level: 5, opts: { net: newNet, alpha: 0.35, beam: 8, depth: 3, topK: 12, tactics: true } },
  new_l4: { name: 'KamiNet v4 · 影舞（战术指令）', level: 4, opts: { net: newNet, alpha: 0.35, beam: 7, depth: 2, topK: 11, tactics: true } },
  old_l5: { name: 'KamiNet v3 · 神域（旧模型，无战术指令）', level: 5, opts: { net: oldNet, alpha: 0.35, beam: 8, depth: 3, topK: 12, tactics: false } },
  old_l4: { name: 'KamiNet v3 · 影舞（旧模型，无战术指令）', level: 4, opts: { net: oldNet, alpha: 0.35, beam: 7, depth: 2, topK: 11, tactics: false } },
  greedy: { name: '贪心浪人', level: 2, opts: { net: null, alpha: 0, beam: 3, depth: 1, topK: 8, tactics: false } },
  greedy_tactics: { name: '贪心浪人（会用战术指令）', level: 2, opts: { net: null, alpha: 0, beam: 3, depth: 1, topK: 8, tactics: true } },
};

const MATCHUPS = [
  ['new_l5', 'old_l5'],
  ['new_l5', 'old_l4'],
  ['new_l4', 'old_l5'],
  ['new_l5', 'greedy'],
  ['new_l5', 'greedy_tactics'],
  ['old_l5', 'greedy'],
];

function playGame(seed, cfgP, cfgE, heroP, heroE, deckP, deckE) {
  const st = createBattle({ seed, player: { heroId: heroP, deck: deckP, hp: 36, maxHp: 36 }, enemy: { heroId: heroE, deck: deckE, hp: 36, maxHp: 36 } });
  let guard = 0;
  while (!st.winner && guard++ < 40) {
    for (const [side, cfg] of [['player', cfgP], ['enemy', cfgE]]) {
      if (st.winner) break;
      const plan = planSearch(st, side, { ...cfg.opts, level: cfg.level });
      for (const a of plan) {
        if (st.winner) break;
        if (a.kind === 'end') break;
        const res = applyAction(st, side, a, null);
        if (!res.ok) break;
      }
    }
    if (!st.winner) runCombat(st, null);
  }
  return st.winner || 'draw';
}

const t0 = Date.now();
const results = [];
for (const [aKey, bKey] of MATCHUPS) {
  const A = CONFIGS[aKey], B = CONFIGS[bKey];
  let aWins = 0, bWins = 0, draws = 0;
  const pairs = Math.max(1, Math.floor(GAMES / 2));
  for (let g = 0; g < pairs; g++) {
    const h1 = HERO_LIST[g % HERO_LIST.length].id, h2 = HERO_LIST[(g + 2) % HERO_LIST.length].id;
    const a1 = ARCHETYPE_KEYS[h1][g % 3], a2 = ARCHETYPE_KEYS[h2][(g + 1) % 3];
    const deckA = rankedPresetDeck(h1, a1), deckB = rankedPresetDeck(h2, a2);
    const seed1 = 9100 + g * 17 + aKey.length * 29 + bKey.length * 11;
    let w = playGame(seed1, A, B, h1, h2, deckA, deckB);
    if (w === 'player') aWins++; else if (w === 'enemy') bWins++; else draws++;
    w = playGame(seed1 + 1, B, A, h1, h2, deckA, deckB);
    if (w === 'enemy') aWins++; else if (w === 'player') bWins++; else draws++;
  }
  const games = aWins + bWins + draws;
  results.push({ a: aKey, b: bKey, aName: A.name, bName: B.name, games, aWins, bWins, draws, aWinRate: +(aWins / Math.max(1, games - draws)).toFixed(3) });
  console.log(`${A.name} vs ${B.name}: ${aWins}-${bWins} (draw ${draws}) | ${(aWins / Math.max(1, games - draws) * 100).toFixed(1)}% | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
const out = {
  model: { version: info?.version, label: info?.label, params: info?.params },
  legacy: { version: oldNet.training?.version, label: oldNet.training?.label, trained_at: oldNet.training?.trained_at },
  note: 'Old KamiNet v3 (89 actions, 2-row board) plays without tactical orders; new KamiNet v4 uses tactical orders. Both on the current 3-row rules and current card pool.',
  generated_at: new Date().toISOString(), games_per_matchup: GAMES, seconds: +((Date.now() - t0) / 1000).toFixed(1), matchups: results,
};
const ART = path.join(__dirname, 'artifacts');
fs.writeFileSync(path.join(ART, `eval_${TAG}.json`), JSON.stringify(out, null, 2));
console.log('SAVED', path.join(ART, `eval_${TAG}.json`));
