// KAMIDAI v7.4 · on-policy 在线闭环核心（对局驱动 / 训练更新 / 评测 / 落盘）
//
// 被 v74-policy-live.mjs（小实验）与 v74-solo-onpolicy.mjs（产线编排）复用。
// 真实对局内核优先 SoloStone/HsSim 逐步 oracle 桥接；桥接不可用时回退 JS 引擎（status/账本显式标注 engine=js-engine，不冒充 SoloStone）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import * as P from '../src/v5/v74-policy.js';
import {
  DECKS, mkRng, resolveEngine, stateFeaturesFromObs, actionFeatures, botPick,
  sampleAction, shapingForTrajectory, ReplayBuffer, wilsonCI, atomicWrite, appendJsonl,
  probeGpu, detectReanalysisWeights, makeEvent, EVENT_SCHEMA_VERSION,
} from './v74-live-common.mjs';
export { sampleAction, DECKS };
export { snapshot, restore } from '../src/v5/v74-policy.js';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { GpuSidecar, detectGpuCapability } from './v74-gpu-sidecar.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ---------------- 上下文 ----------------

export async function initContext(opts = {}) {
  const seed = opts.seed || 20261220;
  const reanalysis = detectReanalysisWeights(opts.reanalysisDir);
  let model;
  let modelSource = 'random-init';
  if (opts.modelPath && fs.existsSync(opts.modelPath)) {
    try { model = P.deserialize(JSON.parse(fs.readFileSync(opts.modelPath, 'utf8'))); modelSource = 'checkpoint'; }
    catch { model = P.mkModel({ seed }); }
  } else if (reanalysis && reanalysis.candidate.policyModel) {
    try { model = P.deserialize(reanalysis.candidate); modelSource = 'reanalysis'; }
    catch { model = P.mkModel({ seed }); }
  } else {
    model = P.mkModel({ seed });
  }
  const ref = P.snapshot(model);
  const gpuCap = detectGpuCapability();
  const sidecar = new GpuSidecar(gpuCap);
  let sidecarStarted = false;
  try { sidecarStarted = await sidecar.start(); } catch { sidecarStarted = false; }
  const ctx = {
    opts,
    seed,
    model,
    ref,
    sidecar,
    gpu: { ...gpuCap, sidecarStarted },
    replayPath: opts.replayPath || null,
    buffer: new ReplayBuffer(opts.bufferCapacity || 20000),
    league: [],
    reanalysis,
    counters: {
      games: 0, decisions: 0, wins: 0, losses: 0, draws: 0,
      entropySum: 0, policyLossSum: 0, valueLossSum: 0, klSum: 0,
      updateMsSum: 0, updates: 0, failures: 0,
    },
    curve: [],
    lastEvents: [],
    seenGameIds: new Set(),
    weightsVersion: opts.weightsVersion || `v74-onpolicy-s${seed}`,
    modelSource,
    startedAt: Date.now(),
  };
  return ctx;
}

// ---------------- 策略前向 + 采样 ----------------

function softmaxTemp(logits, T = 1) {
  const xs = logits.map((l) => l / T);
  const mx = Math.max(...xs, 0);
  const ex = xs.map((l) => Math.exp(l - mx));
  const Z = ex.reduce((a, b) => a + b, 0) || 1;
  const probs = ex.map((e) => e / Z);
  let entropy = 0;
  for (const p of probs) if (p > 1e-9) entropy -= p * Math.log(p);
  return { probs, entropy };
}

export async function policyDecide(ctx, obs, side, legal, rng, opts = {}) {
  const f = stateFeaturesFromObs(obs, side);
  const afs = legal.map(actionFeatures);
  let probs, entropy, value, source;
  const sc = ctx.sidecar;
  if (sc && ctx.gpu.sidecarStarted && legal.length <= 16) {
    try {
      const K = afs.length;
      const pad = Array.from({ length: 16 }, (_, k) => afs[k] || new Array(16).fill(0));
      const mask = Array.from({ length: 16 }, (_, k) => (k < K ? 1 : 0));
      const out = await sc.decide(f, pad, mask);
      const sm = softmaxTemp(out.scores.slice(0, K), opts.temperature ?? 1);
      probs = sm.probs; entropy = sm.entropy; value = out.value; source = 'gpu-dml-onnx';
    } catch (e) {
      ctx.gpu.lastError = String(e?.message || e);
      sc.failures++;
      const js = P.forwardPolicy(ctx.model, f, afs);
      probs = js.probs; entropy = js.entropy; value = P.predictValue(ctx.model, f); source = 'js-fallback';
    }
  } else {
    const js = P.forwardPolicy(ctx.model, f, afs);
    probs = js.probs; entropy = js.entropy; value = P.predictValue(ctx.model, f); source = 'pure-js-mlp';
  }
  const sample = sampleAction(probs, rng, opts);
  return { index: sample.index, probs: sample.probs, f, afs, entropy, value, source };
}

// ---------------- 轨迹终局化 + 在线更新 ----------------

export function finalizeTrajectory(ctx, traj, outcome, opts = {}) {
  const t0 = Date.now();
  const shaping = shapingForTrajectory(traj, outcome);
  const shapingW = opts.shapingWeight ?? 0.3;
  const ret = Math.max(0, Math.min(1, outcome + shapingW * shaping.reward));
  const samples = [];
  for (const step of traj) {
    const vPred = P.predictValue(ctx.model, step.f);
    const advantage = ret - vPred;
    samples.push({
      f: step.f, afs: step.afs, idx: step.idx, piOld: step.pi,
      ret, vTarget: outcome, advantage, weight: 1,
    });
    ctx.buffer.push({ f: step.f, afs: step.afs, idx: step.idx, piOld: step.pi, ret, vTarget: outcome, advantage });
  }
  // 回放优先采样混入（off-policy 修正：重要性比裁剪在 trainStep 内）
  const replayN = opts.replayN ?? 16;
  const replay = ctx.buffer.sample(replayN);
  const trainBatch = [...samples, ...replay];

  const trainOpt = {
    lrV: opts.lrV ?? 0.02, lrP: opts.lrP ?? 0.02, l2: 1e-4, clipNorm: 5,
    entropyBeta: opts.entropyBeta ?? 0.02, klCoef: opts.klCoef ?? 0.05, clipRatio: 0.2,
  };
  const res = P.trainStep(ctx.model, trainBatch, ctx.ref, trainOpt);
  const updateMs = Date.now() - t0;

  const c = ctx.counters;
  c.updates++; c.updateMsSum += updateMs;
  c.decisions += traj.length;
  c.games++;
  if (outcome === 1) c.wins++; else if (outcome === 0) c.losses++; else c.draws++;
  c.entropySum += res.entropy; c.policyLossSum += res.policyLoss;
  c.valueLossSum += res.valueLoss; c.klSum += res.kl;

  return {
    reward: +ret.toFixed(4), shaping,
    policyLoss: +res.policyLoss.toFixed(4), valueLoss: +res.valueLoss.toFixed(4),
    entropy: +res.entropy.toFixed(4), kl: +res.kl.toFixed(4),
    advantage: +(samples.reduce((a, s) => a + s.advantage, 0) / Math.max(1, samples.length)).toFixed(4),
    decisions: traj.length, updateMs, gNorm: res.gNorm,
  };
}

// ---------------- 对手课程 ----------------

export function pickOpponent(course, rng, league) {
  const names = Object.keys(course);
  const weights = names.map((n) => course[n] || 0);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let x = rng() * total, acc = 0;
  for (let i = 0; i < names.length; i++) { acc += weights[i]; if (x <= acc) {
    if (names[i] === 'league') return league.length ? `league:${league[Math.floor(rng() * league.length)].name}` : 'greedy';
    return names[i];
  } }
  return names[names.length - 1];
}

function leagueSnapshotByName(ctx, name) {
  const m = ctx.league.find((L) => L.name === name);
  return m ? m.model : null;
}

// ---------------- SoloStone 逐步桥接 ----------------

/**
 * 驱动一批 SoloStone/HsSim oracle 对局。
 * 每步：引擎发公开观测 + 合法动作 → 我方策略分布采样（对手侧课程 bot）→ 回传索引推进。
 * 终局：按 games-out 结果行对齐轨迹，立即在线更新。
 */
export function driveSoloBatch(ctx, cfg) {
  const { exe, startSeed, games, decks, opponentBot, opts, onEvent } = cfg;
  const rng = mkRng(startSeed ^ 0x9e3779b9);
  const gamesOut = path.join(ROOT, '.tmp', `v74-solo-games-${startSeed}.jsonl`);
  fs.mkdirSync(path.dirname(gamesOut), { recursive: true });
  try { fs.unlinkSync(gamesOut); } catch { /* 忽略 */ }

  const trajBy = new Map();
  const finalized = new Set();
  const stats = { games: 0, decisions: 0, failures: 0, wallMs: 0, events: [] };
  const t0 = Date.now();

  const child = spawn(exe, [
    'hidden', '--policy', 'oracle', '--games', String(games),
    '--seeds', `${startSeed}..${startSeed + games - 1}`,
    '--decks', decks.join(','), '--games-out', gamesOut,
  ], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });

  let buf = '';
  let stderr = '';
  const gameLines = [];

  function flushGameLines() {
    if (!fs.existsSync(gamesOut)) return;
    const text = fs.readFileSync(gamesOut, 'utf8');
    for (const line of text.trim().split('\n')) {
      if (!line) continue;
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      if (!gameLines.some((g) => g.gameId === rec.gameId)) gameLines.push(rec);
    }
    for (const rec of gameLines) {
      if (finalized.has(rec.gameId) || ctx.seenGameIds.has(rec.gameId)) continue;
      const traj = trajBy.get(rec.gameId);
      if (!traj) continue; // 结果先到，等轨迹
      finalized.add(rec.gameId);
      ctx.seenGameIds.add(rec.gameId);
      const outcome = rec.winner === 1 ? 1 : rec.winner === 2 ? 0 : 0.5;
      const opp = opponentBot;
      const m = finalizeTrajectory(ctx, traj, outcome, opts);
      if (ctx.replayPath) {
        const lines = traj.map((step, i) => JSON.stringify({
          schema: 'v74-onpolicy-sample/1',
          gameId: rec.gameId, seed: rec.seed, episode: ctx.counters.games,
          decisionIndex: i, turn: step.obs?.turn ?? null,
          playerSide: 'player', obs: step.obs, legalActions: step.legal,
          actionIndex: step.idx, chosenAction: step.chosen,
          pi: step.pi, value: step.value, winner: rec.winner, reward: m.reward,
          policy: 'onpolicy', weightsVersion: ctx.weightsVersion,
          engine: 'solostone', ts: new Date().toISOString(),
        }));
        if (lines.length) fs.appendFileSync(ctx.replayPath, lines.join('\n') + '\n');
      }
      const ev = makeEvent({
        gameId: rec.gameId, ts: new Date().toISOString(), episode: ctx.counters.games,
        opponent: opp, winner: rec.winner === 1 ? 'player' : rec.winner === 2 ? 'opponent' : 'draw',
        reward: m.reward, shaping: m.shaping,
        rollingWinrate100: null,
        entropy: m.entropy, policyLoss: m.policyLoss, valueLoss: m.valueLoss,
        weightsVersion: ctx.weightsVersion, elapsedMs: m.updateMs,
        kl: m.kl, decisions: m.decisions, advantage: m.advantage,
        engine: 'solostone', reanalysis: ctx.reanalysis?.round || null,
      });
      ctx.lastEvents.push(ev);
      ev.rollingWinrate100 = rollingWinrate(ctx, 100);
      stats.events.push(ev);
      stats.games++; stats.decisions += m.decisions;
      if (rec.failure) stats.failures++;
      if (onEvent) onEvent(ev, m);
    }
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return; settled = true;
      flushGameLines();
      stats.wallMs = Date.now() - t0;
      resolve(stats);
    };
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.on('data', (d) => { void onChunk(d).catch(() => {}); });
    child.on('close', () => done());
    child.on('error', () => done());
    setTimeout(done, cfg.timeoutMs || 120000);

    async function onChunk(d) {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let req; try { req = JSON.parse(line); } catch { continue; }
        if (req.phase !== 'decision') continue;
        const { gameId, side, obs, legal } = req;
        const legalArr = Array.isArray(legal) ? legal : [];
        let traj = trajBy.get(gameId);
        if (!traj) { traj = []; trajBy.set(gameId, traj); }

        let answer;
        if (side === 'player') {
          const d = await policyDecide(ctx, obs, side, legalArr, rng, opts);
          traj.push({ f: d.f, afs: d.afs, idx: d.index, pi: d.probs, obs, legal: legalArr, chosen: legalArr[d.index] || null, value: d.value });
          answer = { index: d.index, decision: { probs: d.probs, value: d.value, entropy: d.entropy, source: d.source } };
        } else {
          const idx = botPick(legalArr, opponentBot, obs, side, rng);
          answer = { index: idx, decision: { bot: opponentBot } };
        }
        try { child.stdin.write(JSON.stringify(answer) + '\n'); } catch { /* 子进程关闭 */ }
      }
      flushGameLines();
    }
  });
}

// ---------------- JS 引擎兜底对局（隐藏信息口径：特征只用公开+己方） ----------------

function engineActionToHsSim(state, side, a) {
  const p = state.players[side];
  let sourceId = null;
  if (a.type === 'play' && a.handIndex != null) sourceId = p.hand[a.handIndex]?.cardId || null;
  else if (a.type === 'attack' && a.attacker != null) sourceId = p.board[a.attacker]?.cardId || null;
  const type = a.type === 'play' ? 'PLAY_CARD' : a.type === 'attack' ? 'MINION_ATTACK' : a.type === 'heroPower' ? 'HERO_POWER' : a.type === 'end' ? 'END_TURN' : 'CHOOSE';
  let targetId = null;
  if (a.target) targetId = a.target.type === 'hero' ? 'HERO' : (a.target.side === side ? 'FRIENDLY_' : 'ENEMY_') + (a.target.index ?? 0);
  return { type, sourceId, targetId, chooseOne: a.option ?? null };
}

function obsFromEngine(state, side) {
  const p = state.players[side], o = state.players[side === 'player' ? 'enemy' : 'player'];
  return {
    self: {
      heroClass: p.heroId, hp: p.hp, armor: p.armor || 0, mana: p.mana || 0, baseMana: p.maxMana || 0,
      handCount: p.hand.length, deckCount: p.deck.length, secretCount: (p.secrets || []).length,
      board: p.board.map((u) => ({ id: u.cardId, atk: u.atk || 0, hp: u.hp || 0 })),
      hand: p.hand.map((c) => ({ id: c.cardId, cost: c.cost, type: c.type, atk: c.atk || 0, health: c.hp || 0 })),
      played: [],
    },
    opponent: {
      heroClass: o.heroId, hp: o.hp, armor: o.armor || 0, mana: o.mana || 0, baseMana: o.maxMana || 0,
      handCount: o.hand.length, deckCount: o.deck.length, secretCount: (o.secrets || []).length,
      board: o.board.map((u) => ({ id: u.cardId, atk: u.atk || 0, hp: u.hp || 0 })),
      played: [],
    },
  };
}

export async function driveJsBatch(ctx, cfg) {
  const { startSeed, games, opponentBot, opts, onEvent } = cfg;
  const rng = mkRng(startSeed ^ 0x51f15e);
  const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);
  const stats = { games: 0, decisions: 0, failures: 0, wallMs: 0, events: [] };
  const t0 = Date.now();

  for (let g = 0; g < games; g++) {
    const da = decks[Math.floor(rng() * decks.length)] || null;
    const db = decks[Math.floor(rng() * decks.length)] || null;
    let st;
    try {
      st = createBattle({
        heroId: da?.heroId, enemyHeroId: db?.heroId,
        playerDeck: da?.cards, enemyDeck: db?.cards,
        seed: (startSeed + g) >>> 0,
      });
    } catch { stats.failures++; continue; }

    const traj = [];
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0t = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0t && inner++ < 16 && steps < 620) {
        let acts = [];
        try { acts = enumerateActions(st, now, { positions: false }); } catch { acts = []; }
        if (!acts.length) { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        const obs = obsFromEngine(st, now);
        let a;
        if (now === 'player') {
          const d = await policyDecide(ctx, obs, now, acts.map((x) => engineActionToHsSim(st, now, x)), rng, opts);
          a = acts[d.index] || acts[acts.length - 1];
          traj.push({ f: d.f, afs: d.afs, idx: d.index, pi: d.probs, obs });
        } else {
          const idx = botPick(acts.map((x) => engineActionToHsSim(st, now, x)), opponentBot, obs, now, rng);
          a = acts[idx] || acts[0];
        }
        try { applyAction(st, now, a, []); } catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        steps++; if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0t) { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; } }
      if (st.active === now && st.turn === t0t && !st.winner) break;
    }

    const winner = st.winner || 'draw';
    if (ctx.seenGameIds.has(`js-${startSeed}-${g}`)) continue;
    ctx.seenGameIds.add(`js-${startSeed}-${g}`);
    const outcome = winner === 'player' ? 1 : winner === 'enemy' ? 0 : 0.5;
    const m = finalizeTrajectory(ctx, traj, outcome, opts);
    const ev = makeEvent({
      gameId: `js-${startSeed}-${g}`, ts: new Date().toISOString(), episode: ctx.counters.games,
      opponent: opponentBot, winner: winner === 'player' ? 'player' : winner === 'enemy' ? 'opponent' : 'draw',
      reward: m.reward, shaping: m.shaping, rollingWinrate100: null,
      entropy: m.entropy, policyLoss: m.policyLoss, valueLoss: m.valueLoss,
      weightsVersion: ctx.weightsVersion, elapsedMs: m.updateMs,
      kl: m.kl, decisions: m.decisions, advantage: m.advantage,
      engine: 'js-engine', reanalysis: ctx.reanalysis?.round || null,
    });
    ctx.lastEvents.push(ev);
    ev.rollingWinrate100 = rollingWinrate(ctx, 100);
    stats.events.push(ev);
    stats.games++; stats.decisions += m.decisions;
    if (onEvent) onEvent(ev, m);
  }
  stats.wallMs = Date.now() - t0;
  return stats;
}

// ---------------- 胜率 / 评测 ----------------

export function rollingWinrate(ctx, n = 100) {
  const ev = ctx.lastEvents.slice(-n);
  if (!ev.length) return null;
  const wins = ev.filter((e) => e.winner === 'player').length;
  return +(wins / ev.length).toFixed(4);
}

/** 固定基线 mini-eval：当前模型 vs 基线 bot（JS 引擎，双向换边），返回胜率 + Wilson CI。 */
export function miniEval(ctx, { games = 30, baseline = 'greedy', rng = Math.random, vsSnapshot = null }) {
  const snap = P.snapshot(ctx.model);
  const evalModel = vsSnapshot || snap;
  const results = { modelWins: 0, baseWins: 0, draws: 0, games: 0 };
  const decks = (DECK_DB || []).filter((d) => d && Array.isArray(d.cards) && d.cards.length >= 20);

  const playOne = (sideModelA, seed) => {
    const da = decks[Math.floor(rng() * decks.length)] || null;
    const db = decks[Math.floor(rng() * decks.length)] || null;
    let st;
    try { st = createBattle({ heroId: da?.heroId, enemyHeroId: db?.heroId, playerDeck: da?.cards, enemyDeck: db?.cards, seed }); }
    catch { return 'draw'; }
    const ra = mkRng(seed ^ 0x1111), rb = mkRng(seed ^ 0x2222);
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0t = st.turn; let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0t && inner++ < 16 && steps < 620) {
        let acts = []; try { acts = enumerateActions(st, now, { positions: false }); } catch { acts = []; }
        if (!acts.length) { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        const hs = acts.map((x) => engineActionToHsSim(st, now, x));
        const obs = obsFromEngine(st, now);
        let a;
        if ((now === 'player') === sideModelA) {
          const d = policyDecideModel(evalModel, obs, now, hs, ra, { temperature: 1, dirichletEps: 0 });
          a = acts[d.index] || acts[acts.length - 1];
        } else {
          const idx = botPick(hs, baseline, obs, now, rb); a = acts[idx] || acts[0];
        }
        try { applyAction(st, now, a, []); } catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        steps++; if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0t) { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; } }
      if (st.active === now && st.turn === t0t && !st.winner) break;
    }
    return st.winner || 'draw';
  };

  for (let i = 0; i < games; i++) {
    const seed = 900000 + i * 104729;
    const w1 = playOne(true, seed);
    if (w1 === 'player') results.modelWins++; else if (w1 === 'enemy') results.baseWins++; else results.draws++;
    const w2 = playOne(false, seed);
    if (w2 === 'enemy') results.modelWins++; else if (w2 === 'player') results.baseWins++; else results.draws++;
    results.games += 2;
  }
  const ci = wilsonCI(results.modelWins, results.games);
  return { baseline, ...results, winrate: ci.winrate, ci };
}

function policyDecideModel(model, obs, side, legal, rng, opts) {
  const f = stateFeaturesFromObs(obs, side);
  const afs = legal.map(actionFeatures);
  const { probs } = P.forwardPolicy(model, f, afs);
  const sample = sampleAction(probs, rng, opts);
  return { index: sample.index, probs: sample.probs };
}

// ---------------- 状态 / 曲线落盘 ----------------

export function buildStatus(ctx, extra = {}) {
  const c = ctx.counters;
  const elapsedSec = Math.max(1, (Date.now() - ctx.startedAt) / 1000);
  const gps = c.games > 0 ? c.games / elapsedSec : 0;
  const recent = ctx.lastEvents.slice(-100);
  const recentWr = recent.length ? recent.filter((e) => e.winner === 'player').length / recent.length : null;
  const gpu = ctx.sidecar ? ctx.sidecar.status() : detectGpuCapability();
  return {
    running: extra.running !== false,
    updatedAt: new Date().toISOString(),
    schema: EVENT_SCHEMA_VERSION,
    source: 'v74-on-policy-live',
    engine: extra.engine || 'solostone',
    realEngine: 'SoloStone/HsSim/SabberStoneCore hidden-info',
    totalGames: c.games,
    sessionGames: c.games,
    winrate: {
      all: c.games ? +(c.wins / c.games).toFixed(4) : null,
      recent100: recentWr == null ? null : +recentWr.toFixed(4),
      vsBaseline: extra.lastEval?.winrate ?? null,
    },
    entropy: c.updates ? +(c.entropySum / c.updates).toFixed(4) : null,
    losses: {
      policy: c.updates ? +(c.policyLossSum / c.updates).toFixed(4) : null,
      value: c.updates ? +(c.valueLossSum / c.updates).toFixed(4) : null,
      kl: c.updates ? +(c.klSum / c.updates).toFixed(4) : null,
    },
    throughput: {
      gamesPerSec: +gps.toFixed(3),
      gamesSinceStart: c.games,
      updateMsAvg: c.updates ? +(c.updateMsSum / c.updates).toFixed(2) : null,
      decisions: c.decisions,
      updates: c.updates,
    },
    gpu: {
      enabled: gpu.available || false,
      started: gpu.started || false,
      device: gpu.device,
      backend: gpu.started ? gpu.backend : 'pure-js-mlp',
      provider: gpu.provider,
      cudaAvailable: false,
      onnxModel: gpu.onnxModel,
      gpu: gpu.gpu,
      failures: gpu.failures || 0,
      lastError: gpu.lastError || null,
      note: gpu.note,
    },
    lastEval: extra.lastEval || null,
    curve: ctx.curve.slice(-50),
    reanalysis: ctx.reanalysis ? { round: ctx.reanalysis.round, file: ctx.reanalysis.file } : null,
    league: ctx.league.map((L) => L.name),
    failures: c.failures,
    weightsVersion: ctx.weightsVersion,
    ...extra.statusExtra,
  };
}

export function pushCurve(ctx, entry) {
  ctx.curve.push(entry);
  if (ctx.curve.length > 500) ctx.curve.shift();
}

export { atomicWrite, appendJsonl, EVENT_SCHEMA_VERSION };
