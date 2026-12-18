// KAMIDAI v6 · 卡组梯度划分与「T2 专家 AI 挑战 T0」评测
// 用法：
//   node scripts/v6-tier-eval.mjs rank            # 用旧 AI 快棋循环赛给 42 套环境牌组排名，输出 .tmp/v6-tier.json
//   node scripts/v6-tier-eval.mjs eval [games] [rollouts] [cands] [budgetMs]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { STARTER_DECKS, CLASSES } from '../src/v5/cards.js';
import { chooseAction } from '../src/v5/ai.js';
import { expertChooseAction, quickPolicyAction } from '../src/v5/expert.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIER_FILE = path.join(ROOT, '.tmp/v6-tier.json');
const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));
const envDecks = env.decks.filter((d) => Array.isArray(d.deck) && d.deck.length >= 20).map((d, i) => ({ key: 'env:' + (d.id ?? i), heroId: d.heroId, deck: d.deck, name: d.name, format: d.format, rank: i + 1 }));

function rngOf(seed) { let s = (seed >>> 0) || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function playBaseline(da, db, seed, swap) {
  const p = swap ? db : da, e = swap ? da : db;
  const st = createBattle({ heroId: p.heroId, enemyHeroId: e.heroId, playerDeck: p.deck, enemyDeck: e.deck, seed });
  let steps = 0;
  while (!st.winner && st.turn <= 45 && steps < 700) {
    const side = st.active;
    const a = chooseAction(st, side, { level: 'fast', fast: true, budget: 5, sequence: true });
    const list = a.type === 'seq' ? a.actions : [a];
    for (const one of list) {
      if (st.winner || st.active !== side) break;
      applyAction(st, side, one, []);
      steps++;
      if (one.type === 'end') break;
    }
    if (!st.winner && st.active === side) applyAction(st, side, { type: 'end' }, []);
  }
  return st.winner === 'player' ? 1 : st.winner === 'draw' ? 0.5 : 0;
}

async function rank() {
  const n = envDecks.length;
  const scores = new Array(n).fill(0), wins = new Array(n).fill(0), games = new Array(n).fill(0);
  const t0 = Date.now();
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    for (let g = 0; g < 2; g++) {
      const r = playBaseline(envDecks[i], envDecks[j], 1000 + i * 977 + j * 131 + g * 7, g === 1);
      const opp = g === 1 ? 1 - r : r;
      wins[i] += r; games[i]++; scores[i] += r;
      wins[j] += opp; games[j]++; scores[j] += opp;
    }
  }
  const ranked = envDecks.map((d, i) => ({ ...d, winRate: +(scores[i] / games[i]).toFixed(3), wins: +scores[i].toFixed(1), games: games[i] }))
    .sort((a, b) => b.winRate - a.winRate);
  const tier = { madeAt: new Date().toISOString(), method: '旧版 AI(fast) 循环赛，42 套环境牌组分主客两局', ranked };
  fs.mkdirSync(path.dirname(TIER_FILE), { recursive: true });
  fs.writeFileSync(TIER_FILE, JSON.stringify(tier, null, 2));
  console.log(`rank done in ${((Date.now() - t0) / 1000).toFixed(1)}s, decks=${n}`);
  console.log(ranked.slice(0, 8).map((d, i) => `${i + 1}. ${d.name} (${d.heroId}) ${(d.winRate * 100).toFixed(1)}%`).join('\n'));
  console.log('...\n' + ranked.slice(-4).map((d, i) => `${n - 3 + i}. ${d.name} ${(d.winRate * 100).toFixed(1)}%`).join('\n'));
}

// 专家 pilot 执行一整个回合
function expertTurn(st, side, opts) {
  let guard = 0;
  while (!st.winner && st.active === side && guard++ < 20) {
    const a = expertChooseAction(st, side, opts);
    applyAction(st, side, a, []);
    if (a.type === 'end') break;
  }
  if (!st.winner && st.active === side) applyAction(st, side, { type: 'end' }, []);
}
function baselineTurn(st, side, opts) {
  let guard = 0;
  while (!st.winner && st.active === side && guard++ < 20) {
    const a = chooseAction(st, side, opts);
    const list = a.type === 'seq' ? a.actions : [a];
    for (const one of list) {
      if (st.winner || st.active !== side) break;
      applyAction(st, side, one, []);
      if (one.type === 'end') break;
    }
    if (st.winner || st.active !== side) break;
    if (a.type !== 'seq') applyAction(st, side, { type: 'end' }, []);
  }
  if (!st.winner && st.active === side) applyAction(st, side, { type: 'end' }, []);
}

function playMatch(da, db, seed, aIsPlayer, cfg) {
  const p = aIsPlayer ? da : db, e = aIsPlayer ? db : da;
  const st = createBattle({ heroId: p.heroId, enemyHeroId: e.heroId, playerDeck: p.deck, enemyDeck: e.deck, seed });
  let turns = 0;
  while (!st.winner && st.turn <= 45 && turns++ < 90) {
    const side = st.active;
    if (side === 'player') {
      if (cfg.playerExpert) expertTurn(st, side, cfg.expertOpts); else baselineTurn(st, side, cfg.playerBaseOpts);
    } else {
      if (cfg.enemyExpert) expertTurn(st, side, cfg.expertOpts); else baselineTurn(st, side, cfg.enemyBaseOpts);
    }
  }
  return { winner: st.winner, turns: st.turn };
}

async function evalRun(args) {
  const gamesPerPair = Number(args[0] || 4);
  const rollouts = Number(args[1] || 2);
  const candidates = Number(args[2] || 5);
  const budgetMs = Number(args[3] || 120);
  // 优先使用极速循环赛得到的排名；若不存在则由基线下 sequence 排名重新生成
  const tierFile = fs.existsSync(TIER_FILE) ? JSON.parse(fs.readFileSync(TIER_FILE, 'utf8')) : null;
  if (!tierFile) { console.error('先运行 rank（或 .tmp/rank-quick.mjs）'); process.exit(1); }
  const ranked = tierFile.ranked;
  const T0 = ranked.slice(0, 3);
  const T2 = ranked.slice(8, 14);
  console.log('T0:', T0.map((d) => `${d.name}(${(d.winRate * 100).toFixed(0)}%)`).join(' / '));
  console.log('T2:', T2.map((d) => `${d.name}(${(d.winRate * 100).toFixed(0)}%)`).join(' / '));
  const expertOpts = { rollouts, candidates, budgetMs, maxTurns: 32, maxSteps: 380 };
  const baseOpts = { level: 'fast', fast: true, budget: 6, sequence: true };
  let total = 0, wins = 0, draws = 0, losses = 0, ms = 0, turnSum = 0, nGames = 0;
  const t0 = Date.now();
  const perMatch = [];
  for (const t0d of T0) for (const t2d of T2) {
    let mw = 0, mn = 0;
    for (let g = 0; g < gamesPerPair; g++) {
      const seed = 30000 + g * 1013 + Math.abs(hashStr(t2d.key + t0d.key)) % 5000;
      const aIsPlayer = g % 2 === 0; // T2(专家) 交替先后手
      const gs = Date.now();
      const r = playMatch(t2d, t0d, seed, aIsPlayer, { playerExpert: true, enemyExpert: false, expertOpts, playerBaseOpts: baseOpts, enemyBaseOpts: baseOpts });
      ms += Date.now() - gs; nGames++; turnSum += r.turns;
      const t2Side = aIsPlayer ? 'player' : 'enemy';
      mn++;
      if (r.winner === t2Side) { mw++; wins++; } else if (r.winner === 'draw') { draws++; } else losses++;
      total++;
    }
    perMatch.push({ t2: t2d.name, t0: t0d.name, wr: +(mw / mn).toFixed(2) });
  }
  const wr = wins / Math.max(1, total);
  console.log(`T2(Expert) vs T0(Baseline AI): ${wins}W-${losses}L-${draws}D  WR=${(wr * 100).toFixed(1)}%  games=${total}  avgMs/game=${(ms / Math.max(1, nGames)).toFixed(0)}  avgTurns=${(turnSum / Math.max(1, nGames)).toFixed(1)}  total=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(perMatch.map((m) => `${m.t2} vs ${m.t0}: ${(m.wr * 100).toFixed(0)}%`).join(' | '));
  const out = { at: new Date().toISOString(), mode: 'T2_expert_vs_T0_baseline', gamesPerPair, rollouts, candidates, budgetMs, wins, losses, draws, total, winrate: +wr.toFixed(4), avgMsPerGame: +(ms / Math.max(1, nGames)).toFixed(0), T0: T0.map((d) => d.name), T2: T2.map((d) => d.name), perMatch };
  const outFile = path.join(ROOT, '.tmp/v6-eval-result.json');
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log('saved', outFile);
}

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

const cmd = process.argv[2] || 'rank';
if (cmd === 'rank') await rank();
else if (cmd === 'eval') await evalRun(process.argv.slice(3));
else console.log('usage: rank | eval [games] [rollouts] [cands] [budgetMs]');