// KAMIDAI v7.3 · belief 主动策略切换消融评测（v73-belief-eval）
//
// 消融设计（真实 JS 引擎规则，隐藏信息协议；双向换边、同 seed 配对）：
//   · baseline：信念反制永不触发（阈值 = 1.0），仅基础 v6.5 部署策略；
//   · 阈值 0.80 / 0.85 / 0.90：Top-1 后验 ≥ 阈值时触发 deck 数据画像反制偏置；
//   · 分层胜率：触发且识别正确 / 触发且识别错误 / 未触发；每层 n 与 Wilson 95% CI；
//   · 对手：score / mcts / greedy（random 可选 sanity）；固定牌组池 12 套；
//   · 统计：胜率 Wilson 95% CI、配对 bootstrap 95% CI、符号翻转配对 p 值；
//   · 校准：按置信度分箱的 Top-1 准确率与 ECE。
//
// 用法：
//   node scripts/v73-belief-eval.mjs --smoke
//   node scripts/v73-belief-eval.mjs --games 1000 --workers 4 --opponents score,mcts,greedy
//
// 产物：training/v73/belief/<out>.json；牌组池 training/v73/belief/pool.json。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  buildPool, wilson, winrateStats, pairedBootstrap, signFlipP,
  calibrationTable, deployedModel, ROOT, OUT_DIR, mkRng,
} from './v73-belief-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- CLI
const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2); const v = argv[i + 1];
    if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
  }
}
const SMOKE = !!cli.smoke;
const cfg = {
  games: SMOKE ? 40 : Math.max(2, Number(cli.games || 1000)),
  workers: Math.min(4, Math.max(1, Number(cli.workers || 4))),
  opponents: (cli.opponents || 'score,mcts,greedy').split(',').map((s) => s.trim()).filter(Boolean),
  thresholds: (cli.thresholds || '1.0,0.80,0.85,0.90').split(',').map(Number),
  seedBase: Number(cli['seed-base'] || 730851),
  out: cli.out || 'belief-ablation',
  biasWeight: Number(cli['bias-weight'] ?? 0.15),
  biasMode: cli['bias-mode'] || 'full',
  mctsBudget: Math.max(2, Number(cli['mcts-budget'] || 8)),
  bootstrapB: Number(cli['bootstrap-b'] || 10000),
};
if (cfg.games % 2 !== 0) cfg.games -= 1;
cfg.pairs = cfg.games / 2;

const POOL = buildPool();
fs.writeFileSync(path.join(OUT_DIR, 'pool.json'), JSON.stringify({
  schema: 1, generatedAt: new Date().toISOString(),
  pool: POOL.map(({ deckId, name, heroId, archetype, source }) => ({ deckId, name, heroId, archetype, source })),
}, null, 2));

// ---------------------------------------------------------------- 自测
async function selfChecks() {
  const notes = [];
  // 1) 信念模块源码静态检查：不读取对手手牌/牌库/奥秘 cardId
  const beliefSrc = fs.readFileSync(path.join(ROOT, 'src/v5/v73-belief-policy.js'), 'utf8');
  const profSrc = fs.readFileSync(path.join(ROOT, 'src/v5/v73-belief-profile.js'), 'utf8');
  for (const [name, src] of [['policy', beliefSrc], ['profile', profSrc]]) {
    const bad = src.split('\n').filter((l) => /foe\.(hand|deck)\b/.test(l) && !/length|secrets/.test(l));
    if (bad.length) throw new Error(`隐藏信息静态检查失败(${name}): ${bad.join(' | ')}`);
  }
  notes.push('隐藏信息静态检查通过：v73-belief-* 未读取对手手牌/牌库内容');

  // 2) Wilson CI 校验
  const ci = wilson(100, 50);
  if (!(ci.lower > 0.40 && ci.lower < 0.41 && ci.upper > 0.59 && ci.upper < 0.60)) {
    throw new Error(`Wilson CI 校验失败: ${JSON.stringify(ci)}`);
  }
  notes.push(`Wilson CI 校验通过（n=100,score=50 → [${ci.lower}, ${ci.upper}]）`);

  // 3) 特征维度对齐
  const { BELIEF_FEATURE_DIM } = await import('../src/v5/v73-belief-policy.js');
  if (BELIEF_FEATURE_DIM !== 20) throw new Error(`信念特征维度异常: ${BELIEF_FEATURE_DIM}`);
  notes.push(`信念特征维度校验通过（dim=${BELIEF_FEATURE_DIM}）`);
  return notes;
}
const selfCheckNotes = await selfChecks();

// ---------------------------------------------------------------- Worker 内联源码
const WORKER_SRC = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const d = workerData;
  const eng = await import(d.rootUrl + 'src/v5/engine.js');
  const exp = await import(d.rootUrl + 'src/v5/expert.js');
  const bots = await import(d.rootUrl + 'src/v5/v70-bots.js');
  const rl = await import(d.rootUrl + 'src/v5/rl-reward.js');
  const belief = await import(d.rootUrl + 'src/v5/v73-belief-policy.js');

  const stateFeatures = exp.stateFeatures;
  const quickPolicyAction = exp.quickPolicyAction;
  const rlSigmoid = rl.rlSigmoid;
  const model = d.model;

  function mkRng(seed) {
    let s = seed >>> 0 || 1;
    return () => {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), s | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function vScore(m, st, side) {
    const f = stateFeatures(st, side);
    let z = Number(m.bias) || 0;
    const w = m.w || [];
    for (let i = 0; i < f.length && i < w.length; i++) z += (Number(w[i]) || 0) * f[i];
    return rlSigmoid(z);
  }

  // 基础策略：v6.5 部署权重 1-ply（与 v71-eval vModel 回退口径一致）
  function basePolicy(st, side, rng) {
    if (st.winner || side !== st.active) return { type: 'end' };
    let primary;
    try { primary = quickPolicyAction(st, side, rng); } catch (e) { primary = { type: 'end' }; }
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
      else s = 0.97 * vScore(model, cl, side);
      if (s > bestS) { bestS = s; best = c; }
    }
    return best;
  }

  // 信念反制包装：触发时在基础 1-ply 打分上叠加画像偏置
  function beliefPolicyFactory(threshold, biasWeight, biasMode) {
    return (st, side, rng, ctx) => {
      if (st.winner || side !== st.active) return { type: 'end' };
      let info;
      try { info = belief.beliefInfoFromState(st, side); } catch (e) { info = null; }
      if (info) {
        if (info.confidence > (ctx.bestConf || 0)) {
          ctx.bestConf = info.confidence;
          ctx.predDeckId = info.topDeckId;
        }
        const trig = belief.shouldTriggerCounter(info, threshold);
        if (trig.trigger) ctx.triggered = true;
        if (trig.trigger) {
          let acts = [];
          try { acts = eng.enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
          if (acts.length) {
            const cands = acts.map((a) => {
              let cl;
              try { cl = eng.cloneState(st); eng.applyAction(cl, side, a, []); } catch (e) { cl = null; }
              let base;
              if (!cl) base = -1e9;
              else if (cl.winner === side) base = 1e6;
              else if (cl.winner) base = -1e6;
              else base = 0.97 * vScore(model, cl, side);
              return { action: a, baseScore: base };
            });
            const sel = belief.selectCounterAction(st, side, cands, info, { biasWeight, preferenceMode: biasMode });
            return sel.best || basePolicy(st, side, rng);
          }
        }
      }
      return basePolicy(st, side, rng);
    };
  }

  function playGame(da, db, polA, polB, seed, record, ourCtxIsA) {
    let st;
    try {
      st = eng.createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed });
    } catch (e) {
      record.winner = 'draw'; record.failure = String((e && e.message) || e); return;
    }
    const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
    const ctxA = {}, ctxB = {};
    let steps = 0, outer = 0, decisions = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a;
        try { a = now === 'player' ? polA(st, 'player', pa, ctxA) : polB(st, 'enemy', pb, ctxB); } catch (e) { a = { type: 'end' }; }
        try { eng.applyAction(st, now, a, []); }
        catch (e) {
          try { eng.applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; }
          break;
        }
        steps++; decisions++;
        if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { eng.applyAction(st, now, { type: 'end' }, []); }
        catch (e) { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
    const ourCtx = ourCtxIsA ? ctxA : ctxB;
    record.winner = st.winner || 'draw';
    record.turns = st.turn; record.decisions = decisions;
    record.predDeckId = ourCtx.predDeckId || null;
    record.confidence = ourCtx.bestConf || 0;
    record.triggered = !!ourCtx.triggered;
  }

  const decks = d.decks;
  const oursPol = beliefPolicyFactory(d.threshold, d.biasWeight, d.biasMode);
  const foePol = (st, side, rng) => bots.policyAction(d.opponent, st, side, rng, d.mctsBudget);

  const games = [];
  for (let pair = d.pairStart; pair < d.pairEnd; pair++) {
    const da = decks[(pair * 3 + 1) % decks.length];
    let db = decks[(pair * 7 + 5) % decks.length];
    if (db === da) db = decks[(pair * 7 + 6) % decks.length];
    const seed = d.seedBase + pair * 104729;

    const g1 = { pair, ourSide: 'player', foeDeckId: db.deckId };
    playGame(da, db, oursPol, foePol, seed, g1, true);
    games.push(g1);
    const g2 = { pair, ourSide: 'enemy', foeDeckId: da.deckId };
    playGame(da, db, foePol, oursPol, seed, g2, false);
    games.push(g2);
  }
  parentPort.postMessage({ games });
})().catch((e) => parentPort.postMessage({ error: String((e && e.stack) || e) }));
`;

function runWorkerBatch(workerData) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER_SRC, { eval: true, workerData });
    w.on('message', (msg) => { w.terminate(); if (msg.error) reject(new Error(msg.error)); else resolve(msg); });
    w.on('error', (err) => { w.terminate(); reject(err); });
  });
}

// ---------------------------------------------------------------- 跑单条件 × 对手
async function runCondition(threshold, opponent) {
  const batches = [];
  const per = Math.max(1, Math.ceil(cfg.pairs / cfg.workers));
  for (let s = 0; s < cfg.pairs; s += per) batches.push({ pairStart: s, pairEnd: Math.min(cfg.pairs, s + per) });

  const baseData = {
    rootUrl: pathToFileURL(ROOT + '/').href,
    decks: POOL,
    seedBase: cfg.seedBase,
    opponent,
    threshold,
    biasWeight: cfg.biasWeight,
    biasMode: cfg.biasMode,
    mctsBudget: cfg.mctsBudget,
    model: deployedModel(),
  };

  const allGames = [];
  let donePairs = 0;
  const t0 = Date.now();
  await Promise.all(batches.map(async (b) => {
    const res = await runWorkerBatch({ ...baseData, pairStart: b.pairStart, pairEnd: b.pairEnd });
    allGames.push(...res.games);
    donePairs += (b.pairEnd - b.pairStart);
  }));
  const elapsedSec = (Date.now() - t0) / 1000;

  // 汇总（我方视角）
  const records = allGames.map((g) => {
    let won, draw = false;
    if (g.winner === 'draw') { won = null; draw = true; }
    else if (g.ourSide === 'player') won = g.winner === 'player';
    else won = g.winner === 'enemy';
    const correct = g.predDeckId != null && g.predDeckId === g.foeDeckId;
    return {
      pair: g.pair, ourSide: g.ourSide, won, draw, turns: g.turns, decisions: g.decisions,
      foeDeckId: g.foeDeckId, predDeckId: g.predDeckId, confidence: g.confidence || 0,
      triggered: !!g.triggered, correct, failure: g.failure || null,
    };
  });

  const overall = winrateStats(records);
  const layer = (pred) => winrateStats(records.filter(pred));
  const layers = {
    triggeredCorrect: layer((r) => r.triggered && r.correct),
    triggeredWrong: layer((r) => r.triggered && !r.correct),
    notTriggered: layer((r) => !r.triggered),
    triggeredAll: layer((r) => r.triggered),
  };
  const calibration = calibrationTable(records.map((r) => ({ confidence: r.confidence, correct: r.correct })));

  // 识别准确率（Top-1 / Top-3 未在此口径存；记录 Top-1）
  const recognized = records.filter((r) => r.predDeckId != null);
  const recognition = {
    gamesWithPrediction: recognized.length,
    top1Correct: recognized.filter((r) => r.correct).length,
    top1Accuracy: recognized.length ? +(recognized.filter((r) => r.correct).length / recognized.length).toFixed(4) : null,
  };

  return {
    opponent, threshold,
    games: records.length,
    overall, layers, calibration, recognition,
    failures: records.filter((r) => r.failure).length,
    elapsedSec: +elapsedSec.toFixed(2),
    gamesPerSec: +(records.length / Math.max(0.001, elapsedSec)).toFixed(1),
    records,
  };
}

// ---------------------------------------------------------------- 主流程
console.log(`=== belief 消融：${cfg.games} 局（${cfg.pairs} 对/条件），workers=${cfg.workers}，对手=${cfg.opponents.join(',')} ===`);
for (const n of selfCheckNotes) console.log('  · ' + n);

const results = [];
for (const threshold of cfg.thresholds) {
  for (const opponent of cfg.opponents) {
    process.stdout.write(`\n[thr=${threshold} vs ${opponent}] 运行中…`);
    const r = await runCondition(threshold, opponent);
    results.push(r);
    console.log(` 局 ${r.games} 胜 ${r.overall.wins} 负 ${r.overall.losses} 平 ${r.overall.draws} | 胜率 ${r.overall.winrate} CI [${r.overall.ci95.lower}, ${r.overall.ci95.upper}] | 识别 Top-1 ${r.recognition.top1Accuracy} | ${r.gamesPerSec} 局/秒`);
  }
}

// ---------------------------------------------------------------- 配对比较（baseline 阈值 1.0 vs 各触发阈值）
const baselineByOpp = new Map();
for (const r of results) {
  if (r.threshold >= 1.0) baselineByOpp.set(r.opponent, r);
}
const comparisons = [];
for (const r of results) {
  if (r.threshold >= 1.0) continue;
  const base = baselineByOpp.get(r.opponent);
  if (!base) continue;
  // 按 pair 聚合局分
  const byPair = new Map();
  for (const rec of [...base.records, ...r.records]) {
    if (!byPair.has(rec.pair)) byPair.set(rec.pair, { base: 0, treat: 0, n: 0 });
    const entry = byPair.get(rec.pair);
    const score = rec.draw ? 0.5 : (rec.won ? 1 : 0);
    if (r.records.includes(rec)) entry.treat += score; else entry.base += score;
    entry.n++;
  }
  const pairs = [...byPair.values()].map((e) => ({ base: e.base / (e.n / 2), treat: e.treat / (e.n / 2) }));
  const boot = pairedBootstrap(pairs, cfg.bootstrapB, cfg.seedBase);
  const deltas = pairs.map((p) => p.treat - p.base);
  const pSign = signFlipP(deltas);
  comparisons.push({
    opponent: r.opponent, threshold: r.threshold,
    baselineWinrate: base.overall.winrate,
    treatmentWinrate: r.overall.winrate,
    deltaWinrate: +(r.overall.winrate - base.overall.winrate).toFixed(4),
    pairedBootstrap: boot,
    signFlipP: +pSign.toFixed(4),
    pairs: pairs.length,
  });
}

// ---------------------------------------------------------------- 落盘
const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  protocol: 'JS 引擎公开规则；严格隐藏信息（只读公开观测+己方手牌，不读对手手牌/牌库/奥秘身份）；双向换边、同 seed 配对；固定牌组池。',
  config: {
    games: cfg.games, pairs: cfg.pairs, workers: cfg.workers,
    opponents: cfg.opponents, thresholds: cfg.thresholds,
    biasWeight: cfg.biasWeight, biasMode: cfg.biasMode, mctsBudget: cfg.mctsBudget, seedBase: cfg.seedBase,
    bootstrapB: cfg.bootstrapB,
  },
  selfChecks: selfCheckNotes,
  pool: POOL.map(({ deckId, name, heroId, archetype, source }) => ({ deckId, name, heroId, archetype, source })),
  results: results.map(({ records, ...r }) => r),
  comparisons,
  note: 'JS 引擎非 SoloStone 真实规则；Wilson CI 以局为单位；配对 bootstrap 与符号翻转按 pair 聚合。未提升项如实保留。',
};

const outPath = path.join(OUT_DIR, `${cfg.out}.json`);
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));

// 同时落盘明细记录（供分层/校准二次分析）
const detailPath = path.join(OUT_DIR, `${cfg.out}-games.json`);
fs.writeFileSync(detailPath, JSON.stringify({
  config: summary.config,
  games: results.flatMap((r) => r.records.map((g) => ({ opponent: r.opponent, threshold: r.threshold, ...g }))),
}, null, 2));

console.log('\n=== 配对比较（treatment vs baseline）===');
for (const c of comparisons) {
  console.log(`vs ${c.opponent} thr=${c.threshold}: 基线 ${c.baselineWinrate} → 触发 ${c.treatmentWinrate}（Δ ${c.deltaWinrate}）| bootstrap CI [${c.pairedBootstrap.ciLower}, ${c.pairedBootstrap.ciUpper}] | signFlip p=${c.signFlipP}`);
}
console.log(`\n[saved] ${path.relative(ROOT, outPath)}`);
console.log(`[saved] ${path.relative(ROOT, detailPath)}`);
