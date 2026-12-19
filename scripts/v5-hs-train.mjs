// KAMIDAI v5.2 · 炉石环境数据投喂的自对抗训练 + 全卡组熟练度评估
// 数据：data/hearthstone/hs-env.json（由 scripts/v5-hs-import.mjs 从 HearthSim 炉石全卡生成：标准/狂野 × 5 期 × 11 职业）
// 用法：node scripts/v5-hs-train.mjs [--gens 4] [--games 48] [--no-mastery]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_WEIGHTS } from '../src/v5/ai-weights.js';
import { chooseAction, simulateMatchup, autoPlayBattle } from '../src/v5/ai.js';
import { createBattle, applyAction } from '../src/v5/engine.js';
import { HS_HERO_IDS, STARTER_DECKS, HEROES } from '../src/v5/cards.js';
import { registerHsEnv } from '../src/v5/hs-registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const argNum = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? +(args[i + 1] || def) : def; };
const GENS = argNum('gens', 4);
const CAND_GAMES = argNum('games', 48);
const NO_MASTERY = args.includes('--no-mastery');

const env = registerHsEnv(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/hearthstone/hs-env.json'), 'utf8')));
const envDecks = env.decks.map((d) => ({ ...d }));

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

const starterPool = HS_HERO_IDS.map((h) => ({ heroId: h, deck: (STARTER_DECKS[h] || []).map((id) => ({ cardId: id, upgraded: false })), name: `KAMIDAI·${HEROES[h]?.short || h}`, format: 'hs' }));

// 混合对局池：环境卡组（标准/狂野/各期）为主 + KAMIDAI 五职业起始牌组
function makeMatchups(seedBase, count, mode = 'train') {
  const rng = mulberry(seedBase);
  const out = [];
  for (let i = 0; i < count; i++) {
    const useEnvA = rng() < 0.8;
    const useEnvB = rng() < 0.9;
    const A = useEnvA ? envDecks[Math.floor(rng() * envDecks.length)] : starterPool[Math.floor(rng() * starterPool.length)];
    const B = useEnvB ? envDecks[Math.floor(rng() * envDecks.length)] : starterPool[Math.floor(rng() * starterPool.length)];
    out.push({ nameA: A.name, nameB: B.name, ha: A.heroId, hb: B.heroId, da: A.deck, db: B.deck, seed: (seedBase * 13 + i * 977 + 5) >>> 0 });
  }
  return out;
}

function playGame(m, candSide, cand, base) {
  const state = createBattle({
    heroId: m.ha, enemyHeroId: m.hb, seed: m.seed,
    playerDeck: m.da.map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : c)),
    enemyDeck: m.db.map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : c)),
  });
  let steps = 0;
  while (!state.winner && state.turn <= 110 && steps < 3600) {
    const sideNow = state.active; const before = state.turn; let ended = false;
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

function evaluate(cand, base, matchups) {
  let score = 0, games = 0, wins = 0, losses = 0, draws = 0;
  for (const m of matchups) {
    const w1 = playGame(m, 'player', cand, base);
    const m2 = { ...m, da: m.db, db: m.da, ha: m.hb, hb: m.ha, seed: (m.seed + 7919) >>> 0 };
    const w2 = playGame(m2, 'enemy', cand, base);
    for (const [w, cs] of [[w1, 'player'], [w2, 'enemy']]) {
      games += 1;
      if (w === cs) { wins += 1; score += 1; } else if (w === 'draw') { draws += 1; score += 0.5; } else losses += 1;
    }
  }
  return { score, games, wins, losses, draws, rate: games ? score / games : 0.5 };
}

function mutate(weights, rng, strength = 1) {
  const w = { ...weights }; const n = 1 + Math.floor(rng() * 2); // 每代精细扰动 1~2 个权重，降低评估噪声
  const used = new Set();
  for (let i = 0; i < n; i++) {
    const k = KEYS[Math.floor(rng() * KEYS.length)]; if (used.has(k)) continue; used.add(k);
    const [lo, hi] = BOUNDS[k] || [0.1, 2.5]; const span = hi - lo;
    let v = w[k] + (rng() < 0.5 ? -1 : 1) * (0.06 + 0.06 * rng()) * span * strength;
    w[k] = Math.max(lo, Math.min(hi, +v.toFixed(3)));
  }
  return w;
}

const PAIRS = Math.max(24, Math.round(CAND_GAMES));
const trainPool = makeMatchups(20261218, PAIRS);
const valPool = makeMatchups(889900, 26);
console.log(`[hs-train] 环境卡组 ${envDecks.length} 套（标准 ${envDecks.filter((d) => d.format === 'standard').length} / 狂野 ${envDecks.filter((d) => d.format === 'wild').length}）+ 起始牌组 ${starterPool.length} 套`);
console.log(`[hs-train] gens=${GENS} trainPairs=${trainPool.length}（每候选 ${trainPool.length * 2} 局）valPairs=${valPool.length}`);
const t0 = Date.now();
let best = { ...BASE };
const rng = mulberry(20261218);
for (let g = 0; g < GENS; g++) {
  let genBest = null, genBestCombined = 0;
  for (let c = 0; c < 3; c++) {
    const cand = mutate(best, rng, 0.75 + g * 0.06);
    const res = evaluate(cand, best, trainPool);
    if (res.rate > 0.515) {
      // 确认集：同一批牌组对局换随机种子重打，避免牌组对位波动造成假阳性
      const confirmPool = trainPool.map((m, i) => ({ ...m, seed: (m.seed + 104729 + i * 37) >>> 0 }));
      const confirm = evaluate(cand, best, confirmPool);
      const comb = (res.rate + confirm.rate) / 2;
      if (confirm.rate > 0.505 && comb > 0.52 && comb > genBestCombined) { genBest = cand; genBestCombined = comb; }
      console.log(`  gen ${g} cand ${c}: train ${res.wins}-${res.losses} (${(res.rate * 100).toFixed(1)}%) confirm ${confirm.wins}-${confirm.losses} (${(confirm.rate * 100).toFixed(1)}%)`);
    } else {
      console.log(`  gen ${g} cand ${c}: train ${res.wins}-${res.losses} (${(res.rate * 100).toFixed(1)}%) — skip confirm`);
    }
  }
  if (genBest) { best = genBest; console.log(`  -> gen ${g} accepted (combined ${(genBestCombined * 100).toFixed(1)}%)`); }
  else console.log(`  -> gen ${g} no improvement candidate`);
}

setW(best);
const bench = evaluate(best, BASE, valPool);
console.log(`[hs-train] 最终基准 vs 初始权重 ${bench.games} 局：${bench.wins}W-${bench.losses}L-${bench.draws}D = ${(bench.rate * 100).toFixed(1)}%  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

// 写回权重
const outPath = path.join(ROOT, 'src/v5/ai-weights.js');
const lines = [];
lines.push('// AUTO-GENERATED by scripts/v5-hs-train.mjs（炉石标准/狂野环境卡组 + 起初牌组混合自对弈训练；可重新运行脚本覆盖）');
lines.push('export const AI_WEIGHTS = {');
let line = '  ';
for (const k of KEYS) { const piece = `${k}: ${best[k]}, `; if (line.length + piece.length > 118) { lines.push(line.trimEnd()); line = '  '; } line += piece; }
if (line.trim()) lines.push(line.trimEnd());
lines.push('};');
lines.push(`export const AI_TRAINED_AT = ${JSON.stringify(new Date().toISOString())};`);
lines.push(`export const AI_TRAIN_META = ${JSON.stringify({ source: 'HearthSim/HearthstoneJSON', envDecks: envDecks.length, gens: GENS, candGames: CAND_GAMES, trainPairs: trainPool.length, valGames: bench.games, vsInitial: { wins: bench.wins, losses: bench.losses, draws: bench.draws, rate: +bench.rate.toFixed(3) } })};`);
fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
console.log('[hs-train] wrote', outPath);

if (!NO_MASTERY) {
  const tM = Date.now();
  const { enumerateActions, cloneState } = await import('../src/v5/engine.js');
  // 随机 AIt（对照组）：随机打出一张合法牌/攻击，能出就出直到没牌可出
  function randomPilot(state, side) {
    const acts = enumerateActions(state, side, { positions: false }).filter((a) => a.type !== 'end');
    if (!acts.length) return { type: 'end' };
    return acts[Math.floor(Math.random() * acts.length)];
  }
  function playPilot(m, pilotSide, pilotFn) {
    const state = createBattle({
      heroId: m.ha, enemyHeroId: m.hb, seed: m.seed,
      playerDeck: m.da.map((id) => ({ cardId: id, upgraded: false })), enemyDeck: m.db.map((id) => ({ cardId: id, upgraded: false })),
    });
    let steps = 0;
    while (!state.winner && state.turn <= 90 && steps < 3000) {
      const sideNow = state.active; const before = state.turn; let ended = false;
      for (let inner = 0; inner < 50 && !state.winner && state.active === sideNow && state.turn === before && steps < 3000; inner++) {
        let one;
        if (sideNow === pilotSide) one = pilotFn(state, sideNow);
        else one = (() => { const a = chooseAction(state, sideNow, { level: 'fast', fast: true, budget: 12 }); return a.type === 'seq' ? a.actions[0] : a; })();
        applyAction(state, sideNow, one, []); steps += 1;
        if (one.type === 'end') { ended = true; break; }
      }
      if (ended && state.active === sideNow && state.turn === before) { applyAction(state, sideNow, { type: 'end' }, []); steps += 1; }
    }
    if (!state.winner) state.winner = state.players.player.hp >= state.players.enemy.hp ? 'player' : 'enemy';
    return state;
  }
  function playStrong(m, strongSide, weightsStrong = best, weightsWeak = BASE) {
    const state = createBattle({
      heroId: m.ha, enemyHeroId: m.hb, seed: m.seed,
      playerDeck: m.da.map((id) => (typeof id === 'string' ? { cardId: id, upgraded: false } : id)),
      enemyDeck: m.db.map((id) => (typeof id === 'string' ? { cardId: id, upgraded: false } : id)),
    });
    let steps = 0;
    while (!state.winner && state.turn <= 100 && steps < 3000) {
      const sideNow = state.active; const before = state.turn; let ended = false;
      for (let inner = 0; inner < 55 && !state.winner && state.active === sideNow && state.turn === before && steps < 3000; inner++) {
        let one;
        if (sideNow === strongSide) {
          setW(weightsStrong);
          const a = chooseAction(state, sideNow, { level: 'normal', fast: false, budget: 8, beam: 3, depth: 2 });
          one = a.type === 'seq' ? a.actions[0] : a;
        } else {
          setW(weightsWeak);
          const a = chooseAction(state, sideNow, { level: 'fast', fast: true, budget: 12 });
          one = a.type === 'seq' ? a.actions[0] : a;
        }
        applyAction(state, sideNow, one, []); steps += 1;
        if (one.type === 'end') { ended = true; break; }
      }
      if (ended && state.active === sideNow && state.turn === before) { applyAction(state, sideNow, { type: 'end' }, []); steps += 1; }
    }
    setW(best);
    if (!state.winner) state.winner = state.players.player.hp >= state.players.enemy.hp ? 'player' : 'enemy';
    return state;
  }
  // 全卡组熟练度：每套环境卡组分别测
  //  ① 同环境对局胜率（同格式对手；训练后 AI 启用 2 层束搜索，对手为快速 AI）
  //  ② 镜像对旧版 AI（同一套牌；训练后束搜索 vs 初始权重快速 AI，交换先后手）
  //  ③ 对随机 AI 胜率
  const masteryDecks = [];
  const rngM = mulberry(777);
  for (const d of envDecks) {
    const sameFmt = envDecks.filter((x) => x.format === d.format && x.id !== d.id);
    let wins = 0, draws = 0, games = 0, turns = 0;
    for (let i = 0; i < 4; i++) {
      const opp = sameFmt[Math.floor(rngM() * sameFmt.length)];
      const swap = i % 2 === 1;
      const st2 = playStrong({
        ha: swap ? opp.heroId : d.heroId, hb: swap ? d.heroId : opp.heroId, seed: (50000 + d.name.length * 37 + i * 191) >>> 0,
        da: swap ? opp.deck : d.deck, db: swap ? d.deck : opp.deck,
      }, swap ? 'enemy' : 'player');
      const won = swap ? st2.winner === 'enemy' : st2.winner === 'player';
      if (won) wins += 1; else if (st2.winner === 'draw') draws += 1;
      games += 1; turns += st2.turn;
    }
    const wr = games ? (wins + draws * 0.5) / games : 0;
    // 镜像对旧版 AI：训练后权重驾驶 d 对阵初始权重驾驶 d
    let mw = 0, md = 0, mg = 0;
    for (let i = 0; i < 2; i++) {
      const candSide = i === 0 ? 'player' : 'enemy';
      const seed = (77000 + d.name.length * 53 + i * 277) >>> 0;
      const state = playStrong({ ha: d.heroId, hb: d.heroId, da: d.deck, db: d.deck, seed }, candSide, best, BASE);
      const won = state.winner === candSide;
      if (won) mw += 1; else if (state.winner === 'draw') md += 1;
      mg += 1;
    }
    const mirrorOld = mg ? (mw + md * 0.5) / mg : 0.5;
    // 对随机 AI：训练后权重驾驶 d，对手随机出牌
    let rw = 0, rd = 0, rg = 0;
    for (let i = 0; i < 2; i++) {
      const pilotSide = i === 0 ? 'player' : 'enemy';
      const oppHero = sameFmt[Math.floor(rngM() * sameFmt.length)] || d;
      const m = { ha: pilotSide === 'player' ? d.heroId : oppHero.heroId, hb: pilotSide === 'player' ? oppHero.heroId : d.heroId, da: pilotSide === 'player' ? d.deck : oppHero.deck, db: pilotSide === 'player' ? oppHero.deck : d.deck, seed: (88000 + d.name.length * 71 + i * 313) >>> 0 };
      const st3 = playPilot(m, pilotSide, randomPilot);
      const aiWon = st3.winner !== pilotSide && st3.winner !== 'draw'; // pilotSide 由随机 AI 操作，另一方是训练后 AI
      const drew = st3.winner === 'draw';
      if (aiWon) rw += 1; else if (drew) rd += 1;
      rg += 1;
    }
    const randomWr = rg ? (rw + rd * 0.5) / rg : 0;
    const mastery = Math.round(Math.min(100, wr * 25 + mirrorOld * 35 + randomWr * 40));
    masteryDecks.push({ id: d.id, name: d.name, format: d.format, era: d.era, eraName: d.eraName, hsClassCn: d.hsClassCn, heroId: d.heroId, archetype: d.archetype, avgCost: d.avgCost, games, wins, draws, winrate: +wr.toFixed(3), avgTurns: +(turns / games).toFixed(1), mirrorOld: +mirrorOld.toFixed(3), randomWinrate: +randomWr.toFixed(3), mastery });
  }
  const avgWr = masteryDecks.reduce((a, d) => a + d.winrate, 0) / masteryDecks.length;
  const avgMirror = masteryDecks.reduce((a, d) => a + d.mirrorOld, 0) / masteryDecks.length;
  const avgRandom = masteryDecks.reduce((a, d) => a + d.randomWinrate, 0) / masteryDecks.length;
  const avgMastery = Math.round(masteryDecks.reduce((a, d) => a + d.mastery, 0) / masteryDecks.length);
  const byFormat = {};
  for (const d of masteryDecks) { const b = byFormat[d.format] || (byFormat[d.format] = { decks: 0, winrateSum: 0, masterySum: 0 }); b.decks += 1; b.winrateSum += d.winrate; b.masterySum += d.mastery; }
  for (const k of Object.keys(byFormat)) { byFormat[k].avgWinrate = +(byFormat[k].winrateSum / byFormat[k].decks).toFixed(3); byFormat[k].avgMastery = Math.round(byFormat[k].masterySum / byFormat[k].decks); delete byFormat[k].winrateSum; delete byFormat[k].masterySum; }
  const out = {
    generatedAt: new Date().toISOString(), source: env.source, aiTrainedAt: new Date().toISOString(),
    summary: { decks: masteryDecks.length, avgWinrate: +avgWr.toFixed(3), avgMirrorOld: +avgMirror.toFixed(3), avgRandomWinrate: +avgRandom.toFixed(3), avgMastery, byFormat, weightsVsInitial: +bench.rate.toFixed(3), elapsedSec: +((Date.now() - tM) / 1000).toFixed(1) },
    decks: masteryDecks.sort((a, b) => b.mastery - a.mastery),
  };
  fs.writeFileSync(path.join(ROOT, 'data/hearthstone/mastery.json'), JSON.stringify(out));
  fs.writeFileSync(path.join(ROOT, 'public/v5/hs/mastery.json'), JSON.stringify(out));
  console.log(`[hs-train] 全卡组熟练度：${masteryDecks.length} 套，同格式胜率 ${(avgWr * 100).toFixed(1)}%，镜像胜旧版 ${(avgMirror * 100).toFixed(1)}%，对随机 ${(avgRandom * 100).toFixed(1)}%，平均熟练度 ${avgMastery} / 100（${out.summary.elapsedSec}s）`);
  console.log('  按环境：', Object.entries(byFormat).map(([k, v]) => `${k} ${v.decks}套 胜率${(v.avgWinrate * 100).toFixed(1)}% 熟练${v.avgMastery}`).join(' | '));
  console.log('  Top5：', masteryDecks.slice(0, 5).map((d) => `${d.name} ${d.mastery}`).join(' / '));
}