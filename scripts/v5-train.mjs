// KAMIDAI v5.1 · AI 自对弈训练脚本
// 运行：node scripts/v5-train.mjs [--gens 6] [--games 48]
// 做法：以当前 ai-weights.js 为初始策略，在固定对局池上进行“候选权重 vs 当前最优权重”的
// 对称配对自对弈（同一对牌组交换先后手各打一局，消除牌组/先后手偏差），用锦标赛式爬山
// 迭代更新评估权重，最后在独立验证集上对比初始权重，并把训练后的权重写回 ai-weights.js。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_WEIGHTS } from '../src/v5/ai-weights.js';
import { chooseAction, buildDeck, deckStrengthOf } from '../src/v5/ai.js';
import { createBattle, applyAction } from '../src/v5/engine.js';
import { HS_HERO_IDS } from '../src/v5/cards.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argNum = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? +(args[i + 1] || def) : def; };
const GENS = argNum('gens', 6);
const CAND_GAMES = argNum('games', 48); // 每个候选参与的自对弈局数（偶数，成对交换先后手）

function mulberry(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const BASE = { ...AI_WEIGHTS };
const KEYS = Object.keys(BASE);
const BOUNDS = {
  atk: [0.7, 1.6], hp: [0.6, 1.5], taunt: [0.15, 1.5], divineShield: [0.5, 2.2], windfury: [0.2, 1.2], lifesteal: [0.2, 1.4], poisonous: [0.5, 2.2],
  stealth: [0.1, 1.0], rush: [0.05, 0.7], charge: [0.05, 0.7], spellDamage: [0.4, 1.8], reborn: [0.4, 2.0], frozen: [0.2, 1.2],
  hpSelf: [0.8, 2.2], lowHp: [0.5, 2.2], statusStr: [0.3, 1.6], statusDex: [0.2, 1.1], statusThorns: [0.2, 1.2], statusRitual: [0.5, 2.2],
  statusRegen: [0.2, 1.1], statusPlating: [0.2, 1.1], statusPoison: [0.2, 1.1], statusVuln: [0.2, 1.1],
  hand: [0.5, 1.8], deck: [0.4, 1.6], weapon: [0.15, 1.1], foeBoard: [0.8, 1.7], manaLeft: [0.0, 0.25], overload: [0.1, 0.9],
};
const setW = (w) => { for (const k of KEYS) AI_WEIGHTS[k] = w[k]; };

// 构建对局池：职业起始牌组 + 随机曲线牌组，牌组大小 20~30，贴近平时的天梯/爬塔对局
function makeMatchups(seedBase, count) {
  const rng = mulberry(seedBase);
  const decks = [];
  for (const h of HS_HERO_IDS) {
    for (let k = 0; k < 3; k++) decks.push(buildDeck(h, seedBase + decks.length * 31 + k * 7, 22 + (k % 3) * 3));
  }
  const out = [];
  for (let i = 0; i < count; i++) {
    const a = decks[Math.floor(rng() * decks.length)];
    const b = decks[Math.floor(rng() * decks.length)];
    const ha = HS_HERO_IDS[Math.floor(rng() * HS_HERO_IDS.length)], hb = HS_HERO_IDS[Math.floor(rng() * HS_HERO_IDS.length)];
    out.push({ ha, hb, da: a, db: b, seed: (seedBase * 13 + i * 977 + 5) >>> 0 });
  }
  return out;
}

// 打一整局；candSide 一方用 cand 权重，另一方用 base 权重
function playGame(m, candSide, cand, base) {
  const state = createBattle({
    heroId: m.ha, enemyHeroId: m.hb, seed: m.seed,
    playerDeck: m.da.map((id) => ({ cardId: id, upgraded: false })),
    enemyDeck: m.db.map((id) => ({ cardId: id, upgraded: false })),
  });
  let steps = 0;
  while (!state.winner && state.turn <= 110 && steps < 3600) {
    const sideNow = state.active;
    const before = state.turn;
    let ended = false;
    for (let inner = 0; inner < 60 && !state.winner && state.active === sideNow && state.turn === before && steps < 3600; inner++) {
      setW(sideNow === candSide ? cand : base);
      const a = chooseAction(state, sideNow, { level: 'fast', fast: true, budget: 12 });
      const one = a.type === 'seq' ? a.actions[0] : a;
      applyAction(state, sideNow, one, []);
      steps += 1;
      if (one.type === 'end') { ended = true; break; }
    }
    if (ended && state.active === sideNow && state.turn === before) { applyAction(state, sideNow, { type: 'end' }, []); steps += 1; }
  }
  if (!state.winner) state.winner = state.players.player.hp >= state.players.enemy.hp ? 'player' : 'enemy';
  return state.winner;
}

// 对称配对评估：每个 matchup 打两局（交换牌组/先后手），候选分别执 A、B 牌组各一次
function evaluate(cand, base, matchups) {
  let score = 0, games = 0, wins = 0, losses = 0, draws = 0;
  for (const m of matchups) {
    const w1 = playGame(m, 'player', cand, base); // 候选执 A（先手）
    const m2 = { ...m, da: m.db, db: m.da, ha: m.hb, hb: m.ha, seed: (m.seed + 7919) >>> 0 };
    const w2 = playGame(m2, 'enemy', cand, base); // 候选执 B（后手）
    // w1: 'player' 表示候选赢；w2: 'enemy' 表示候选赢
    for (const [w, cs] of [[w1, 'player'], [w2, 'enemy']]) {
      games += 1;
      if (w === cs) { wins += 1; score += 1; }
      else if (w === 'draw') { draws += 1; score += 0.5; }
      else { losses += 1; }
    }
  }
  return { score, games, wins, losses, draws, rate: games ? score / games : 0.5 };
}

function mutate(weights, rng, strength = 1) {
  const w = { ...weights };
  const n = 2 + Math.floor(rng() * 4); // 每代扰动 2~5 个权重
  const used = new Set();
  for (let i = 0; i < n; i++) {
    const k = KEYS[Math.floor(rng() * KEYS.length)];
    if (used.has(k)) continue; used.add(k);
    const [lo, hi] = BOUNDS[k] || [0.1, 2.5];
    const span = hi - lo;
    let v = w[k] + (rng() - 0.5) * 2 * span * 0.16 * strength;
    v = Math.max(lo, Math.min(hi, +v.toFixed(3)));
    w[k] = v;
  }
  return w;
}

const trainPool = makeMatchups(20261217, CAND_GAMES / 2);
const valPool = makeMatchups(775533, 24);

console.log(`[train] base = ${JSON.stringify(BASE)}`);
console.log(`[train] gens=${GENS} candGames=${CAND_GAMES} trainPairs=${trainPool.length} valPairs=${valPool.length}`);
const t0 = Date.now();
let best = { ...BASE };
let bestRate = 0.5;
const rng = mulberry(424242);
for (let g = 0; g < GENS; g++) {
  let genBest = null, genBestRate = 0;
  const trials = 4;
  for (let c = 0; c < trials; c++) {
    const cand = mutate(best, rng, 1 + g * 0.08);
    const res = evaluate(cand, best, trainPool);
    // 候选胜率显著高于 50% 才替换，防止噪声把权重带偏
    if (res.rate > 0.53 && res.rate > genBestRate) { genBest = cand; genBestRate = res.rate; }
    console.log(`  gen ${g} cand ${c}: vs best ${res.wins}-${res.losses}-${res.draws} (${(res.rate * 100).toFixed(1)}%)`);
  }
  if (genBest) {
    // 二次确认：在更大的合并样本上再测一次，避免假阳性
    const confirm = evaluate(genBest, best, makeMatchups(9000 + g * 101, 24));
    if (confirm.rate > 0.52) {
      best = genBest; bestRate = confirm.rate;
      console.log(`  -> gen ${g} accepted (confirm ${(confirm.rate * 100).toFixed(1)}%)`);
    } else {
      console.log(`  -> gen ${g} rejected on confirm (${(confirm.rate * 100).toFixed(1)}%)`);
    }
  } else {
    console.log(`  -> gen ${g} no improvement candidate`);
  }
}

// 最终基准：训练后权重 vs 初始权重（独立验证集）
setW(best);
const bench = evaluate(best, BASE, valPool);
console.log(`[train] final benchmark vs initial weights on ${bench.games} games: ${bench.wins}W-${bench.losses}L-${bench.draws}D = ${(bench.rate * 100).toFixed(1)}%  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

// 写回 ai-weights.js
const outPath = path.join(__dirname, '..', 'src', 'v5', 'ai-weights.js');
const lines = [];
lines.push('// AUTO-GENERATED by scripts/v5-train.mjs（自对弈训练得到的评估权重；可重新运行脚本覆盖）');
lines.push('export const AI_WEIGHTS = {');
let line = '  ';
for (const k of KEYS) {
  const piece = `${k}: ${best[k]}, `;
  if (line.length + piece.length > 118) { lines.push(line.trimEnd()); line = '  '; }
  line += piece;
}
if (line.trim()) lines.push(line.trimEnd());
lines.push('};');
lines.push(`export const AI_TRAINED_AT = ${JSON.stringify(new Date().toISOString())};`);
lines.push(`export const AI_TRAIN_META = ${JSON.stringify({ gens: GENS, candGames: CAND_GAMES, trainPairs: trainPool.length, valGames: bench.games, vsInitial: { wins: bench.wins, losses: bench.losses, draws: bench.draws, rate: +bench.rate.toFixed(3) } })};`);
fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
console.log('[train] wrote', outPath);