// KAMIDAI v7.3 · 强搜索门槛评测脚本（scripts/v73-search-eval.mjs）
//
// 协议（严格隐藏信息 / 双向换边 / 大牌组池）：
//   · 策略与特征只读公开观测 + 己方手牌；不读对手手牌/牌库/英雄牌/奥秘身份/真相。
//   · 双向换边：每对牌组打两局，我方先后手各一次；同 seed 配对，消除先手偏差。
//   · 牌组池：training/v73/search/decks.json（≥32 套，11 职业，确定性抽样）。
//   · 对手：greedy / random / mcts / score（v70-bots）；每对手 ≥2000 局（1000 对）。
//   · 统计：胜率、Wilson 95%CI、按 pair 簇 paired bootstrap 95%CI、失败/超时数、
//     局均决策耗时、分职业拆分；与基线 v65 对照。
//
// 用法：
//   # 基线：部署 v6.5（1-ply）对四项各 1000 局
//   node scripts/v73-search-eval.mjs --ours v65 --games 1000 --out baseline-v65
//
//   # 强搜索最终门槛评测（2000 局/对手）
//   node scripts/v73-search-eval.mjs --ours strong --games 2000 --workers 4 --out final-strong
//
//   # 消融指定预设（deep / belief / strong）
//   node scripts/v73-search-eval.mjs --ours deep --games 600 --out ablation-deep
//
// 产物：training/v73/search/results/<out>.json（消融副本写入 ablation/<name>.json）
// 说明：JS 引擎非 SoloStone 真实规则；本脚本不修改 expert-weights.js 与其他子智能体文件。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import { stateFeatures, staticWinProb, quickPolicyAction } from '../src/v5/expert.js';
import { policyAction, BOT_POLICIES } from '../src/v5/v70-bots.js';
import { STRONG_PRESETS, loadDeployedModel } from '../src/v5/v73-search-strong.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'training/v73/search/results');
const ABL_DIR = path.join(ROOT, 'training/v73/search/ablation');

// ---------------------------------------------------------------- CLI
const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2); const v = argv[i + 1];
    if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
  }
}
const cfg = {
  ours: cli.ours || 'strong', // v65 | strong | deep | belief
  games: Math.max(2, Number(cli.games || 2000)),
  workers: Math.min(4, Math.max(1, Number(cli.workers || 4))),
  opponents: (cli.opponents || 'greedy,random,mcts,score').split(',').map((s) => s.trim()).filter(Boolean),
  mctsBudget: Math.max(2, Number(cli['mcts-budget'] || 8)),
  seedBase: Number(cli['seed-base'] || 7307301),
  out: cli.out || 'eval',
  saveGames: !!cli['save-games'],
  bootstrapB: Math.max(100, Number(cli['bootstrap-b'] || 1000)),
};
if (cfg.games % 2 !== 0) cfg.games -= 1;
cfg.pairs = cfg.games / 2;
if (!STRONG_PRESETS[cfg.ours] && cfg.ours !== 'v65') throw new Error(`未知 ours 配置: ${cfg.ours}（可选 v65/strong/deep/belief）`);

// ---------------------------------------------------------------- 牌组池
const decksPath = path.join(ROOT, 'training/v73/search/decks.json');
if (!fs.existsSync(decksPath)) throw new Error(`牌组池不存在: ${decksPath}（先跑 v73-search-sample.mjs）`);
const deckPool = JSON.parse(fs.readFileSync(decksPath, 'utf8'));
const decks = deckPool.decks.map((d) => ({ id: d.id, name: d.name, heroId: d.heroId, cards: d.cards }));
if (decks.length < 32) throw new Error(`牌组池仅 ${decks.length} 套，不足 32`);

// ---------------------------------------------------------------- 统计
function wilson(games, score) {
  if (!games) return { lower: 0, upper: 0 };
  const p = score / games, z = 1.96;
  const denom = 1 + z * z / games;
  const center = (p + z * z / (2 * games)) / denom;
  const half = z * Math.sqrt(Math.max(0, p * (1 - p) / games) + z * z / (4 * games * games)) / denom;
  return { lower: +Math.max(0, center - half).toFixed(4), upper: +Math.min(1, center + half).toFixed(4) };
}

/** 按 pair 簇 paired bootstrap：每对取两局平均胜率，有放回重采样 pair，B 次。 */
function pairedBootstrap(pairResults, B) {
  const n = pairResults.length;
  if (!n) return { lower: 0, upper: 0, mean: 0 };
  const rng = (() => { let s = 20261220 >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const boots = [];
  for (let b = 0; b < B; b++) {
    let acc = 0;
    for (let i = 0; i < n; i++) acc += pairResults[Math.floor(rng() * n)];
    boots.push(acc / n);
  }
  boots.sort((a, b) => a - b);
  const mean = pairResults.reduce((a, b) => a + b, 0) / n;
  return {
    mean: +mean.toFixed(4),
    lower: +boots[Math.floor(0.025 * B)].toFixed(4),
    upper: +boots[Math.floor(0.975 * B)].toFixed(4),
  };
}

// ---------------------------------------------------------------- Worker 内联
const WORKER_SRC = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const d = workerData;
  const eng = await import(d.rootUrl + 'src/v5/engine.js');
  const exp = await import(d.rootUrl + 'src/v5/expert.js');
  const bots = await import(d.rootUrl + 'src/v5/v70-bots.js');
  const strong = await import(d.rootUrl + 'src/v5/v73-search-strong.js');

  function mkRng(seed) {
    let s = seed >>> 0 || 1;
    return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  const model = strong.loadDeployedModel();
  const preset = d.ours === 'v65' ? null : strong.STRONG_PRESETS[d.ours];

  // v65 基线：1-ply 模型价值（≤4 候选），与 v71-eval 回退口径一致
  function v65Action(st, side, rng) {
    if (st.winner || side !== st.active) return { type: 'end' };
    let primary;
    try { primary = exp.quickPolicyAction(st, side, rng); } catch (e) { primary = { type: 'end' }; }
    let acts = [];
    try { acts = eng.enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
    if (!acts.length) return primary;
    const cands = [primary];
    for (const a of acts) { if (cands.length >= 4) break; cands.push(a); }
    let best = primary, bestS = -1e9;
    for (const c of cands) {
      let cl;
      try { cl = eng.cloneState(st); eng.applyAction(cl, side, c, []); } catch (e) { continue; }
      let s;
      if (cl.winner === side) s = 1e6;
      else if (cl.winner) s = -1e6;
      else s = 0.97 * exp.staticWinProb(cl, side, model);
      if (s > bestS) { bestS = s; best = c; }
    }
    return best;
  }

  function oursAction(st, side, rng) {
    if (d.ours === 'v65') return v65Action(st, side, rng);
    try { return strong.chooseStrongAction(st, side, { ...preset, model }); }
    catch (e) { return v65Action(st, side, rng); }
  }

  function botAction(name, st, side, rng) {
    return bots.policyAction(name, st, side, rng, d.mctsBudget);
  }

  function playGame(da, db, polA, polB, seed) {
    let st;
    try {
      st = eng.createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed });
    } catch (e) {
      return { winner: 'draw', turns: 0, decisions: 0, decisionMs: 0, failure: String((e && e.message) || e) };
    }
    const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
    let steps = 0, outer = 0, decisions = 0, msSum = 0;
    const t0 = Date.now();
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0turn = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0turn && inner++ < 16 && steps < 620) {
        let a;
        const d0 = Date.now();
        try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch (e) { a = { type: 'end' }; }
        msSum += Date.now() - d0;
        try { eng.applyAction(st, now, a, []); }
        catch (e) {
          try { eng.applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; }
          break;
        }
        steps++; decisions++;
        if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0turn) {
        try { eng.applyAction(st, now, { type: 'end' }, []); }
        catch (e) { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0turn && !st.winner) break;
    }
    return { winner: st.winner || 'draw', turns: st.turn, decisions, decisionMs: decisions ? msSum / decisions : 0, failure: null };
  }

  const out = [];
  for (let pair = d.pairStart; pair < d.pairEnd; pair++) {
    const da = d.decks[(pair * 3 + 1) % d.decks.length];
    let db = d.decks[(pair * 7 + 5) % d.decks.length];
    if (db === da) db = d.decks[(pair * 7 + 6) % d.decks.length];
    const seed = d.seedBase + pair * 104729;
    const g1 = playGame(da, db, oursAction, (st, side, rng) => botAction(d.opponent, st, side, rng), seed);
    out.push({ pair, ourSide: 'player', winner: g1.winner, turns: g1.turns, decisions: g1.decisions, decisionMs: g1.decisionMs, failure: g1.failure, ourHero: da.heroId, foeHero: db.heroId });
    const g2 = playGame(da, db, (st, side, rng) => botAction(d.opponent, st, side, rng), oursAction, seed);
    out.push({ pair, ourSide: 'enemy', winner: g2.winner, turns: g2.turns, decisions: g2.decisions, decisionMs: g2.decisionMs, failure: g2.failure, ourHero: db.heroId, foeHero: da.heroId });
  }
  parentPort.postMessage({ games: out });
})().catch((e) => parentPort.postMessage({ error: String((e && e.stack) || e) }));
`;

function runWorkerBatch(workerData) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER_SRC, { eval: true, workerData });
    w.on('message', (msg) => { w.terminate(); if (msg.error) reject(new Error(msg.error)); else resolve(msg); });
    w.on('error', (err) => { w.terminate(); reject(err); });
  });
}

// ---------------------------------------------------------------- 汇总
function aggregate(games, opponentName) {
  let wins = 0, losses = 0, draws = 0, failures = 0;
  let turnsSum = 0, msSum = 0, decisions = 0, playerGames = 0, enemyGames = 0;
  const byPair = new Map();
  const byHero = {};
  for (const g of games) {
    if (g.failure) failures++;
    let result;
    if (g.winner === 'draw') { draws++; result = 0.5; }
    else if (g.ourSide === 'player') { if (g.winner === 'player') { wins++; result = 1; } else { losses++; result = 0; } }
    else { if (g.winner === 'enemy') { wins++; result = 1; } else { losses++; result = 0; } }
    if (g.ourSide === 'player') playerGames++; else enemyGames++;
    turnsSum += g.turns || 0; msSum += g.decisionMs || 0; decisions += g.decisions || 0;
    if (!byPair.has(g.pair)) byPair.set(g.pair, []);
    byPair.get(g.pair).push(result);
    const h = g.ourHero || 'unknown';
    byHero[h] = byHero[h] || { n: 0, score: 0 };
    byHero[h].n += 1; byHero[h].score += result;
  }
  const gamesN = wins + losses + draws;
  const score = wins + draws * 0.5;
  const pairResults = [...byPair.values()].map((r) => r.reduce((a, b) => a + b, 0) / r.length);
  const ci = wilson(gamesN, score);
  const boot = pairedBootstrap(pairResults, cfg.bootstrapB);
  const heroTable = Object.fromEntries(Object.entries(byHero).map(([h, v]) => [h, { n: v.n, winrate: +(v.score / v.n).toFixed(4) }]));
  return {
    name: opponentName,
    games: gamesN, wins, losses, draws,
    winrate: gamesN ? +(score / gamesN).toFixed(4) : 0,
    score: +score.toFixed(2),
    wilson95: ci,
    bootstrap95: boot,
    avgTurns: gamesN ? +(turnsSum / gamesN).toFixed(2) : 0,
    avgDecisionMs: decisions ? +(msSum / decisions).toFixed(3) : 0,
    decisionsPerGame: gamesN ? +(decisions / gamesN).toFixed(1) : 0,
    failures,
    sideBalance: { playerGames, enemyGames },
    byHero: heroTable,
  };
}

async function evalOpponent(opponentName) {
  const batches = [];
  const per = Math.max(1, Math.ceil(cfg.pairs / cfg.workers));
  for (let s = 0; s < cfg.pairs; s += per) batches.push({ pairStart: s, pairEnd: Math.min(cfg.pairs, s + per) });
  const baseData = {
    rootUrl: pathToFileURL(ROOT + '/').href,
    decks, seedBase: cfg.seedBase, mctsBudget: cfg.mctsBudget,
    opponent: opponentName, ours: cfg.ours,
  };
  const t0 = Date.now();
  const allGames = [];
  let donePairs = 0;
  await Promise.all(batches.map(async (b) => {
    const res = await runWorkerBatch({ ...baseData, pairStart: b.pairStart, pairEnd: b.pairEnd });
    allGames.push(...res.games);
    donePairs += (b.pairEnd - b.pairStart);
    console.log(`[${opponentName}] ${donePairs}/${cfg.pairs} 对（${donePairs * 2} 局）完成`);
  }));
  const agg = aggregate(allGames, opponentName);
  agg.elapsedSec = +((Date.now() - t0) / 1000).toFixed(2);
  agg.gamesPerSec = +(agg.games / Math.max(0.001, agg.elapsedSec)).toFixed(1);
  return agg;
}

// ---------------------------------------------------------------- 主流程
(async () => {
  const t0All = Date.now();
  const results = [];
  for (const opp of cfg.opponents) {
    if (!BOT_POLICIES.includes(opp)) throw new Error(`未知对手: ${opp}（可选: ${BOT_POLICIES.join(',')}）`);
    console.log(`\n=== 评测 vs ${opp}：${cfg.games} 局（${cfg.pairs} 对，双向换边，${cfg.workers} workers，ours=${cfg.ours}）===`);
    results.push(await evalOpponent(opp));
  }

  // 门槛判定：目标胜率 ≥0.99 且 Wilson 下界 ≥0.99（bootstrap 下界作参考）
  const GATE_WR = 0.99, GATE_CI = 0.99;
  const checks = results.map((r) => {
    const pass = r.games >= cfg.games && r.winrate >= GATE_WR && r.wilson95.lower >= GATE_CI;
    return {
      name: r.name, pass,
      winrate: r.winrate, wilson: r.wilson95, bootstrap: r.bootstrap95,
      reason: pass
        ? `对局 ${r.games}≥${cfg.games}，胜率 ${r.winrate}≥${GATE_WR}，Wilson 下界 ${r.wilson95.lower}≥${GATE_CI}`
        : `未过线：对局 ${r.games}（需≥${cfg.games}），胜率 ${r.winrate}（需≥${GATE_WR}），Wilson 下界 ${r.wilson95.lower}（需≥${GATE_CI}）`,
    };
  });

  const summary = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    protocol: '严格隐藏信息：策略/特征只读公开观测 + 己方手牌；不读对手手牌/牌库/英雄牌/奥秘身份/真相。双向换边消除先手偏差；原版 11 职业牌组池；确定性 seed。',
    config: {
      ours: cfg.ours, games: cfg.games, pairs: cfg.pairs, workers: cfg.workers,
      opponents: cfg.opponents, mctsBudget: cfg.mctsBudget, seedBase: cfg.seedBase,
      bootstrapB: cfg.bootstrapB, preset: cfg.ours === 'v65' ? null : STRONG_PRESETS[cfg.ours],
    },
    deckPool: { size: decks.length, byHero: Object.fromEntries(decks.map((d) => [d.heroId, (deckPool.decks.filter((x) => x.heroId === d.heroId).length)])) },
    results,
    gate: { threshold: { winrate: GATE_WR, wilsonLower: GATE_CI }, checks, replace: checks.every((c) => c.pass) },
    elapsedSec: +((Date.now() - t0All) / 1000).toFixed(2),
    note: 'JS 引擎非 SoloStone 真实规则；Wilson CI 以局为单位，bootstrap 按 pair 簇重采样；score 项附带报告，不牺牲对其竞争力。',
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, `${cfg.out}.json`);
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  // 消融副本
  if (cfg.ours !== 'v65') {
    fs.mkdirSync(ABL_DIR, { recursive: true });
    fs.writeFileSync(path.join(ABL_DIR, `${cfg.out}.json`), JSON.stringify(summary, null, 2));
  }

  console.log('\n=== 评测摘要 ===');
  for (const r of results) {
    console.log(`${r.name.padEnd(8)} 局 ${String(r.games).padStart(4)} 胜 ${r.wins} 负 ${r.losses} 平 ${r.draws} | 胜率 ${r.winrate} | Wilson [${r.wilson95.lower}, ${r.wilson95.upper}] | boot [${r.bootstrap95.lower}, ${r.bootstrap95.upper}] | ${r.avgDecisionMs} ms/决策 | ${r.gamesPerSec} 局/秒`);
  }
  console.log(`\n门禁 replace=${summary.gate.replace}`);
  for (const c of checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name}: ${c.reason}`);
  console.log(`\n[saved] ${path.relative(ROOT, outPath)}`);
})().catch((e) => { console.error('[fatal]', e); process.exit(2); });
