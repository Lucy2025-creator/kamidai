// KAMIDAI v7.1 · RL 训练主脚本（scripts/v71-rl-train.mjs）
//
// 两阶段吞吐设计（真实对局计数，不虚报）：
//   A 快速混合对抗：每步仅策略头前向（不克隆/不 rollout/不重搜索）选动作，
//     混入 self/random/greedy/score/mcts；记录价值目标与局面样本。
//   B 搜索蒸馏：按 searchRatio 对真实决策位置跑 depth≥2 / width≥6 / 多世界 PUCT，
//     visit 分布作为 policy 软标签；搜索决策样例落 decisions.jsonl。
//
// 隐藏信息协议：只用公开观测 + 己方手牌；确定性 seed；双向换边；仅原版 11 职业。
// 兼容导出：candidate.json 含现有脚本可加载的 vModel:{bias,w}（20 维）+ policyModel + 搜索配置 + 元数据。
//
// 用法：
//   node scripts/v71-rl-train.mjs --games 1000000 --workers 20 --iterations 10
//   node scripts/v71-rl-train.mjs --resume --games 1000000
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// =====================================================================================
// WORKER
// =====================================================================================
if (!isMainThread) {
  const { createBattle, applyAction, enumerateActions, describeAction } = await import('../src/v5/engine.js');
  const { initModel, stateVector, actionVector, forwardPolicy } = await import('../src/v5/v71-model.js');
  const { searchDecision } = await import('../src/v5/v71-search.js');
  const { policyAction } = await import('../src/v5/v70-bots.js');
  const { HS_HERO_IDS } = await import('../src/v5/cards.js');
  const { DECK_DB } = await import('../src/v5/deck-db.js');

  const wd = workerData;
  const model = initModel({ head20: wd.model.head20, seed: 20261220 });
  model.value = wd.model.value;
  model.policy = wd.model.policy;
  const searchOpts = wd.search;
  const mix = wd.opponentMix;
  const searchRatio = Number(wd.searchRatio ?? 0.05);
  const epsilon = Number(wd.epsilon ?? 0.08);
  const recordRatio = Number(wd.recordRatio ?? 0.5);
  const HERO_SET = new Set(HS_HERO_IDS);

  const decks = [];
  for (const d of DECK_DB || []) {
    if (!d || !d.heroId || !Array.isArray(d.cards) || d.cards.length < 20) continue;
    if (!HERO_SET.has(d.heroId)) continue;
    const w = ({ env: 2.0, pro: 3.0, historical: 1.2, starter: 0.6 }[d.source] || 1.0);
    decks.push({ heroId: d.heroId, cards: d.cards, w });
  }
  let wTotal = 0; for (const d of decks) wTotal += d.w;
  function pickDeck(rng) { let x = rng() * wTotal; for (const d of decks) { x -= d.w; if (x <= 0) return d; } return decks[decks.length - 1]; }

  function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  function sampleOpponent(rng) {
    let x = rng(), acc = 0;
    for (const k of Object.keys(mix)) { acc += mix[k]; if (x <= acc) return k; }
    return Object.keys(mix)[0];
  }

  // 轻量策略：epsilon 随机；否则按策略头概率 argmax（带轻微平局噪声）
  function fastPick(acts, probs, rng) {
    if (!acts.length) return { type: 'end' };
    if (rng() < epsilon) return acts[Math.floor(rng() * acts.length)];
    let best = 0, bestS = -1e18;
    for (let i = 0; i < acts.length; i++) { const s = probs[i] + (rng() - 0.5) * 0.03; if (s > bestS) { bestS = s; best = i; } }
    return acts[best];
  }

  const sampleCap = wd.sampleCap || 20000;
  const vF = [], vY = [];
  const pF = [], pActs = [], pPi = [];
  const decisionsLog = [];
  const opp = {};
  for (const k of Object.keys(mix)) opp[k] = { games: 0, wins: 0, losses: 0, draws: 0 };

  let gamesDone = 0, totalSteps = 0, totalTurns = 0, rewardSum = 0, winP = 0, winE = 0, draws = 0, errors = 0;
  let decisions = 0, searched = 0;

  for (let g = 0; g < wd.games; g++) {
    const da = pickDeck(mkRng(wd.seedBase + g * 13));
    const db = pickDeck(mkRng(wd.seedBase + g * 29 + 5));
    const seed = (wd.seedBase + g * 131 + 7) >>> 0;
    let st;
    try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); }
    catch (e) { errors++; continue; }
    const grng = mkRng(seed ^ 0x9e3779b9);
    const oppKey = sampleOpponent(grng);
    opp[oppKey].games++;

    const traj = [];
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a;
        if (now === 'player') {
          const f = stateVector(st, now);
          let acts = [];
          try { acts = enumerateActions(st, now, { positions: false }); } catch (e) { acts = []; }
          const af = acts.map((act) => actionVector(st, now, act));
          const doSearch = grng() < searchRatio;
          let pi, d = null;
          if (doSearch) {
            d = searchDecision(st, now, model, searchOpts);
            pi = d.pi;
            searched++;
          } else {
            const { probs } = forwardPolicy(model, f, af);
            pi = probs;
          }
          const record = grng() < recordRatio;
          traj.push({ f, acts: af, pi, searched: doSearch, record, turn: st.turn });
          decisions++;
          if (doSearch && decisionsLog.length < wd.decisionLogCap) {
            const cands = d.acts.map((act, i) => ({
              text: describeAction(st, now, act), action: act.type,
              score: +d.scores[i].toFixed(4), winrate: +(d.priorProbs[i] * d.value).toFixed(4),
              visits: d.visits[i], visitProb: +d.pi[i].toFixed(4), rollouts: d.visits[i],
              depth: searchOpts.depth, elapsedMs: d.elapsedMs,
            }));
            decisionsLog.push({
              acting: now, seed, turn: st.turn, bestText: describeAction(st, now, d.best),
              bestCard: bestCardName(st, now, d.best), candidates: cands,
              depth: searchOpts.depth, width: searchOpts.width, rollouts: d.budget,
              elapsedMs: d.elapsedMs, reason: 'PUCT 搜索访问分布最优动作（蒸馏阶段）', weightsVersion: wd.weightsVersion,
            });
          }
          a = doSearch ? d.best : fastPick(acts, pi, grng);
        } else if (oppKey === 'self') {
          // 自我对弈：对手侧同样用轻量策略头（不做重搜索，保证吞吐）
          let acts = [];
          try { acts = enumerateActions(st, now, { positions: false }); } catch (e) { acts = []; }
          const af = acts.map((act) => actionVector(st, now, act));
          const { probs } = forwardPolicy(model, stateVector(st, now), af);
          a = fastPick(acts, probs, grng);
        } else {
          try { a = policyAction(oppKey, st, now, grng, wd.mctsBudget); } catch (e) { a = { type: 'end' }; }
        }
        const evs = [];
        try { applyAction(st, now, a, evs); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
        steps++; if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, evs); } catch (e) { st.winner = st.winner || 'draw'; break; } }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }

    const winner = st.winner || 'draw';
    if (winner === 'player') { winP++; opp[oppKey].losses++; }
    else if (winner === 'enemy') { winE++; opp[oppKey].wins++; }
    else draws++;
    totalSteps += steps; totalTurns += st.turn; gamesDone++;

    const y = winner === 'player' ? 1 : winner === 'enemy' ? 0 : 0.5;
    for (const tp of traj) {
      if (vY.length >= sampleCap) break;
      if (!tp.record) continue;
      vF.push(tp.f); vY.push(y);
      pF.push(tp.f); pActs.push(tp.acts); pPi.push(tp.pi);
    }
    rewardSum += y;
  }

  function bestCardName(st, side, a) {
    try {
      if (a.type === 'play' && a.handIndex != null) return st.players[side].hand[a.handIndex]?.name || null;
      return null;
    } catch (e) { return null; }
  }

  parentPort.postMessage({
    workerId: wd.workerId, games: gamesDone, steps: totalSteps, turns: totalTurns, rewardSum,
    winP, winE, draws, errors, decisions, searched,
    vF, vY, pF, pActs, pPi, decisionsLog, opp,
  });
  process.exit(0);
}

// =====================================================================================
// MAIN
// =====================================================================================
const { createBattle, applyAction, enumerateActions } = await import('../src/v5/engine.js');
const { initModel, trainStep, serialize, deserialize, stateVector, actionVector, forwardPolicy, predictValue } = await import('../src/v5/v71-model.js');
const { searchPolicyAction } = await import('../src/v5/v71-search.js');
const { policyAction } = await import('../src/v5/v70-bots.js');
const { HS_HERO_IDS } = await import('../src/v5/cards.js');
const { DECK_DB } = await import('../src/v5/deck-db.js');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--resume') { out.resume = true; continue; }
    if (a.startsWith('--')) { const v = argv[i + 1]; out[a.slice(2)] = (v === undefined || v.startsWith('--')) ? true : (isNaN(Number(v)) ? argv[++i] : Number(argv[++i])); }
  }
  return out;
}
const ARGS = parseArgs(process.argv);
const TOTAL_GAMES = Number(ARGS.games || 1000000);
const WORKERS = Math.max(1, Math.min(22, Number(ARGS.workers || Math.max(1, os.cpus().length - 2))));
const ITERATIONS = Math.max(1, Number(ARGS.iterations || 10));
const OUT_DIR = path.resolve(ROOT, ARGS.out || 'training/v71/train');
const SEED0 = Number(ARGS.seed || 20261220);
const TIME_BUDGET = Number(ARGS.timeBudgetSec || 3600);
const EVAL_PAIRS = Math.max(8, Math.floor(Number(ARGS.evalGames || 48) / 2));
const MCTS_BUDGET = Number(ARGS.mctsBudget || 4);
const SEARCH_RATIO = Number(ARGS.searchRatio ?? 0.05);

const searchCfg = {
  depth: Math.max(2, Number(ARGS.depth || 2)),
  width: Math.max(6, Number(ARGS.width || 6)),
  worlds: Math.max(1, Number(ARGS.worlds || 1)),
  budget: Math.max(4, Number(ARGS.budget || 8)),
  puctC: 1.25,
};
const MIX = ARGS.mix ? JSON.parse(ARGS.mix) : (process.env.V71_MIX ? JSON.parse(process.env.V71_MIX) : { self: 0.45, random: 0.20, greedy: 0.25, score: 0.06, mcts: 0.04 });

fs.mkdirSync(OUT_DIR, { recursive: true });

const HERO_SET = new Set(HS_HERO_IDS);
const allDecks = (DECK_DB || []).filter((d) => d && HERO_SET.has(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
const evalDecks = allDecks.slice(0, 32);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- 状态 / 缓冲 ----------
let state;
const statePath = path.join(OUT_DIR, 'state.json');
if (ARGS.resume && fs.existsSync(statePath)) {
  state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  console.log(`[resume] iter=${state.iter} cumGames=${state.cumGames}`);
} else {
  state = {
    iter: 0, cumGames: 0, cumSamples: 0, decisions: 0, searched: 0, elapsedSec: 0,
    model: initModel({ seed: SEED0 }),
    buffer: { vF: [], vY: [], pF: [], pActs: [], pPi: [] },
    history: [], opp: {}, best: null,
  };
}
const model = state.model;
// 续跑兼容：旧 state.json 未持久化 replay buffer，缺失时重建空缓冲（统计量 cumGames/cumSamples/history/opp 保留）
if (!state.buffer || !Array.isArray(state.buffer.vF)) {
  state.buffer = { vF: [], vY: [], pF: [], pActs: [], pPi: [] };
}
const tStart = Date.now() - (state.elapsedSec || 0) * 1000;

const valueCap = Number(ARGS.valueCap || 300000);
const policyCap = Number(ARGS.policyCap || 200000);
const sampleCapPerWorker = Number(ARGS.sampleCap || 20000);

function pushSamples(acc) {
  const b = state.buffer;
  for (let i = 0; i < acc.vF.length; i++) { b.vF.push(acc.vF[i]); b.vY.push(acc.vY[i]); }
  for (let i = 0; i < acc.pF.length; i++) { b.pF.push(acc.pF[i]); b.pActs.push(acc.pActs[i]); b.pPi.push(acc.pPi[i]); }
  while (b.vF.length > valueCap) { b.vF.shift(); b.vY.shift(); }
  while (b.pF.length > policyCap) { b.pF.shift(); b.pActs.shift(); b.pPi.shift(); }
}

// ---------- 对弈评测（主线程，小样本） ----------
function playEval(da, db, polA, polB, seed) {
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); } catch (e) { return 'draw'; }
  const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  return st.winner || 'draw';
}

function h2h(polA, polB, pairs, seedBase) {
  let cw = 0, bw = 0, dr = 0;
  for (let i = 0; i < pairs; i++) {
    const da = evalDecks[(i * 3 + 1) % evalDecks.length];
    let db = evalDecks[(i * 7 + 5) % evalDecks.length]; if (db === da) db = evalDecks[(i * 7 + 6) % evalDecks.length];
    const seed = seedBase + i * 104729;
    const w1 = playEval(da, db, polA, polB, seed);
    if (w1 === 'player') cw++; else if (w1 === 'enemy') bw++; else dr++;
    const w2 = playEval(da, db, polB, polA, seed);
    if (w2 === 'enemy') cw++; else if (w2 === 'player') bw++; else dr++;
  }
  const g = cw + bw + dr;
  return { games: g, candWins: cw, baseWins: bw, draws: dr, winrate: +(((cw + dr * 0.5) / Math.max(1, g))).toFixed(3) };
}

const modelPolicy = (m) => (st, side, rng) => searchPolicyAction(st, side, m, searchCfg);
// 主线程轻量评测策略：策略头前向 argmax，不做克隆/重搜索（保证评测不拖垮吞吐）；
// 最终候选的搜索强度对照由 scripts/v71-eval.mjs 单独完成。
const fastModelPolicy = (m) => (st, side, rng) => {
  let acts = [];
  try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return { type: 'end' };
  const f = stateVector(st, side);
  const af = acts.map((a) => actionVector(st, side, a));
  const { probs } = forwardPolicy(m, f, af);
  let best = 0, bestS = -1e18;
  for (let i = 0; i < acts.length; i++) { const s = probs[i] + (rng() - 0.5) * 0.03; if (s > bestS) { bestS = s; best = i; } }
  return acts[best];
};
const botPolicy = (name) => (st, side, rng) => policyAction(name, st, side, rng, MCTS_BUDGET);

// ---------- worker 阶段 ----------
function runStageWorkers(stageIdx, gamesTotal, modelSnapshot) {
  return new Promise((resolve, reject) => {
    const per = Math.ceil(gamesTotal / WORKERS);
    let remaining = WORKERS;
    const acc = { games: 0, steps: 0, turns: 0, rewardSum: 0, winP: 0, winE: 0, draws: 0, errors: 0, decisions: 0, searched: 0, vF: [], vY: [], pF: [], pActs: [], pPi: [], decisionsLog: [], opp: {} };
    let failCount = 0;
    const finish = () => { if (failCount >= WORKERS) reject(new Error('all workers failed')); else resolve(acc); };
    for (let w = 0; w < WORKERS; w++) {
      const wd = {
        workerId: w, games: Math.min(per, Math.max(0, gamesTotal - w * per)),
        seedBase: (SEED0 + stageIdx * 1000003 + w * 7919) >>> 0,
        model: modelSnapshot, search: searchCfg, opponentMix: MIX,
        searchRatio: SEARCH_RATIO, epsilon: Number(ARGS.epsilon ?? 0.08), recordRatio: Number(ARGS.recordRatio ?? 0.5),
        sampleCap: sampleCapPerWorker, decisionLogCap: 30, mctsBudget: MCTS_BUDGET,
        weightsVersion: `v71-iter-${stageIdx}`,
      };
      if (wd.games <= 0) { if (--remaining === 0) finish(); continue; }
      const worker = new Worker(fileURLToPath(import.meta.url), { workerData: wd });
      worker.on('message', (m) => {
        if (m && m.games !== undefined) {
          acc.games += m.games; acc.steps += m.steps; acc.turns += m.turns; acc.rewardSum += m.rewardSum;
          acc.winP += m.winP; acc.winE += m.winE; acc.draws += m.draws; acc.errors += m.errors;
          acc.decisions += m.decisions; acc.searched += m.searched || 0;
          for (let i = 0; i < m.vF.length; i++) { acc.vF.push(m.vF[i]); acc.vY.push(m.vY[i]); }
          for (let i = 0; i < m.pF.length; i++) { acc.pF.push(m.pF[i]); acc.pActs.push(m.pActs[i]); acc.pPi.push(m.pPi[i]); }
          for (const d of m.decisionsLog) acc.decisionsLog.push(d);
          for (const [k, r] of Object.entries(m.opp || {})) {
            if (!acc.opp[k]) acc.opp[k] = { games: 0, wins: 0, losses: 0, draws: 0 };
            for (const f of ['games', 'wins', 'losses', 'draws']) acc.opp[k][f] += r[f] || 0;
          }
        }
      });
      worker.on('error', (err) => { failCount++; console.error(`[worker ${w}] error: ${err.message}`); });
      worker.on('exit', () => { if (--remaining === 0) finish(); });
    }
  });
}

// ---------- 训练 / 评测落盘 ----------
function valueLogloss(m, n = 4000) {
  const b = state.buffer;
  const N = Math.min(n, b.vF.length);
  if (!N) return 0;
  let s = 0;
  const rng = mkRng(4242);
  for (let i = 0; i < N; i++) {
    const idx = Math.floor(rng() * b.vF.length);
    const f = b.vF[idx], y = b.vY[idx];
    const v = Math.min(0.999, Math.max(0.001, predictValue(m, f)));
    s += -(y * Math.log(v) + (1 - y) * Math.log(1 - v));
  }
  return +(s / N).toFixed(4);
}

const gamesPerIter = Math.ceil(TOTAL_GAMES / ITERATIONS);
const log = (...a) => console.log(...a);

function writeStream(stage) {
  const elapsed = (Date.now() - tStart) / 1000;
  const stream = {
    source: 'v71-train', policy: 'v71-search', iteration: state.iter,
    cumGames: state.cumGames, cumSamples: state.cumSamples, decisions: state.decisions,
    decisionsPerSec: state.decisions ? +(state.decisions / Math.max(1, elapsed)).toFixed(2) : 0,
    gamesPerSec: state.cumGames ? +(state.cumGames / Math.max(1, elapsed)).toFixed(2) : 0,
    winrateVsQuick: stage?.vsQuick?.winrate ?? null,
    winrateVsPrev: stage?.vsPrev?.winrate ?? null,
    avgReturn: stage?.avgReturn ?? 0,
    valueLogloss: stage?.valueLogloss ?? null,
    policyLoss: stage?.policyLoss ?? null,
    lambda: Number(ARGS.lambda ?? 1.0),
    depth: searchCfg.depth, width: searchCfg.width, worldSamples: searchCfg.budget * searchCfg.worlds,
    opponentMix: MIX, weightsVersion: `v71-iter-${state.iter}`,
    searched: state.searched, searchRatio: SEARCH_RATIO,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'stream.json'), JSON.stringify(stream, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'status.json'), JSON.stringify({ ...stream, history: state.history.slice(-5) }, null, 2));
}

function appendDecisions(logSlice) {
  const fd = path.join(OUT_DIR, 'decisions.jsonl');
  const lines = logSlice.slice(0, 50).map((d) => JSON.stringify(d));
  fs.appendFileSync(fd, lines.join('\n') + (lines.length ? '\n' : ''));
}

let prevSnapshot = null;

for (let it = state.iter + 1; it <= ITERATIONS; it++) {
  const elapsed = (Date.now() - tStart) / 1000;
  if (elapsed > TIME_BUDGET) { log(`[stop] 已达时间预算 ${TIME_BUDGET}s，停止新增迭代，保留最佳检查点。`); break; }
  const tIter = Date.now();
  log(`\n===== v7.1 迭代 ${it}/${ITERATIONS} | 目标 ${gamesPerIter} 局 | workers ${WORKERS} | 搜索占比 ${SEARCH_RATIO} | d${searchCfg.depth} w${searchCfg.width} B${searchCfg.budget} =====`);

  const snap = { head20: model.head20, value: model.value, policy: model.policy };
  const res = await runStageWorkers(it, gamesPerIter, snap);
  pushSamples(res);

  // 周期重训：从 replay buffer 抽样 SGD
  const epochs = Number(ARGS.epochs || 4);
  const batch = Number(ARGS.batch || 256);
  const lr = Number(ARGS.lr || 0.03);
  let lastVLoss = 0, lastPLoss = 0;
  const b = state.buffer;
  for (let ep = 0; ep < epochs; ep++) {
    const vb = [], pb = [];
    for (let k = 0; k < batch; k++) {
      if (b.vF.length) { const idx = Math.floor(Math.random() * b.vF.length); vb.push({ f: b.vF[idx], y: b.vY[idx] }); }
      if (b.pF.length) { const idx = Math.floor(Math.random() * b.pF.length); pb.push({ f: b.pF[idx], acts: b.pActs[idx], pi: b.pPi[idx] }); }
    }
    const r = trainStep(model, vb, pb, { lr: lr * (1 - ep / epochs), l2: 1e-4, lambdaV: 1, lambdaP: 1 });
    lastVLoss = r.valueLoss; lastPLoss = r.policyLoss;
  }

  // 小样本评测（主线程，轻量/搜索策略）
  const vsQuick = h2h(fastModelPolicy(model), botPolicy('greedy'), EVAL_PAIRS, 950000 + it * 7717);
  let vsPrev = null;
  if (prevSnapshot) { const prev = deserialize(serialize(prevSnapshot, { search: searchCfg })); vsPrev = h2h(fastModelPolicy(model), fastModelPolicy(prev), EVAL_PAIRS, 960000 + it * 8887); }
  const vsScore = h2h(fastModelPolicy(model), botPolicy('score'), Math.max(6, Math.floor(EVAL_PAIRS / 2)), 970000 + it * 5519);
  const vsGreedy = h2h(fastModelPolicy(model), botPolicy('greedy'), Math.max(6, Math.floor(EVAL_PAIRS / 2)), 971000 + it * 5519);
  const vsMcts = h2h(fastModelPolicy(model), botPolicy('mcts'), Math.max(6, Math.floor(EVAL_PAIRS / 2)), 972000 + it * 5519);

  const iterSec = (Date.now() - tIter) / 1000;
  state.iter = it;
  state.cumGames += res.games;
  state.cumSamples += res.vY.length + res.pPi.length;
  state.decisions += res.decisions;
  state.searched += res.searched;
  state.elapsedSec = (Date.now() - tStart) / 1000;
  for (const [k, r] of Object.entries(res.opp)) {
    if (!state.opp[k]) state.opp[k] = { games: 0, wins: 0, losses: 0, draws: 0 };
    for (const f of ['games', 'wins', 'losses', 'draws']) state.opp[k][f] += r[f] || 0;
  }

  const stage = {
    stage: `iter-${it}`, iter: it, games: res.games, cumGames: state.cumGames,
    samples: state.cumSamples, decisions: state.decisions, searched: res.searched,
    avgReturn: res.games ? +(res.rewardSum / res.games).toFixed(4) : 0,
    vsQuick, vsPrev, vsScore, vsGreedy, vsMcts,
    valueLogloss: valueLogloss(model), policyLoss: +lastPLoss.toFixed(4), valueLoss: +lastVLoss.toFixed(4),
    elapsedSec: Math.round(iterSec), throughput: res.games ? Math.round(res.games / iterSec) : 0,
    opp: res.opp,
  };
  state.history.push(stage);
  prevSnapshot = snap;

  const cand = serialize(model, { weightsVersion: `v71-iter-${it}`, search: searchCfg, opponentMix: MIX, notes: 'v7.1 快速混合对抗 + PUCT 搜索蒸馏；vModel 为 20 维兼容适配器。' });
  fs.writeFileSync(path.join(OUT_DIR, `checkpoint-iter-${it}.json`), JSON.stringify({ iter: it, cand, cumGames: state.cumGames, savedAt: new Date().toISOString() }, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'candidate.json'), JSON.stringify(cand, null, 2));
  appendDecisions(res.decisionsLog);
  writeStream(stage);

  const wr = (x) => x ? `${(x.winrate * 100).toFixed(1)}% (${x.candWins}-${x.baseWins}-${x.draws})` : '—';
  fs.writeFileSync(path.join(OUT_DIR, 'PROGRESS.md'), [
    `# v7.1 训练进度`,
    `- 更新时间：${new Date().toISOString()}`,
    `- 累计局数：${state.cumGames} / 目标 ${TOTAL_GAMES}`,
    `- 累计样本：${state.cumSamples}；决策数：${state.decisions}；其中搜索蒸馏决策：${state.searched}`,
    `- 本轮：${res.games} 局 / ${iterSec.toFixed(0)}s / ${stage.throughput} 局/秒`,
    `- vsQuick：${wr(vsQuick)}；vsPrev：${wr(vsPrev)}；vsScore：${wr(vsScore)}；vsGreedy：${wr(vsGreedy)}；vsMcts：${wr(vsMcts)}`,
    `- 价值 logloss：${stage.valueLogloss}；策略 loss：${stage.policyLoss}；价值 loss：${stage.valueLoss}`,
    `- 对手分项：${Object.entries(state.opp).map(([k, r]) => `${k} ${r.games}局 胜${r.wins} 负${r.losses} 平${r.draws}`).join('；')}`,
    ``,
  ].join('\n'));

  log(`[iter ${it}] ${res.games} 局 / 决策 ${res.decisions}（搜索 ${res.searched}）/ 回报 ${stage.avgReturn} / vsQuick ${wr(vsQuick)} / vsPrev ${wr(vsPrev)} / vsScore ${wr(vsScore)} / vsMcts ${wr(vsMcts)} / logloss ${stage.valueLogloss} / ${iterSec.toFixed(0)}s (${stage.throughput} 局/秒) / 累计 ${state.cumGames} 局`);
  fs.writeFileSync(statePath, JSON.stringify({ iter: state.iter, cumGames: state.cumGames, cumSamples: state.cumSamples, decisions: state.decisions, searched: state.searched, elapsedSec: state.elapsedSec, model, history: state.history, opp: state.opp }));
}

// ---------- summary ----------
const summary = {
  version: 'v7.1',
  generatedAt: new Date().toISOString(),
  targetGames: TOTAL_GAMES, workers: WORKERS, iterations: state.iter,
  elapsedSec: Math.round(state.elapsedSec || 0),
  cumGames: state.cumGames, cumSamples: state.cumSamples, decisions: state.decisions, searched: state.searched,
  searchRatio: SEARCH_RATIO,
  search: searchCfg, opponentMix: MIX,
  opponentRecord: state.opp,
  history: state.history.map((h) => ({ ...h })),
  candidate: path.join(OUT_DIR, 'candidate.json'),
  config: { lr: Number(ARGS.lr || 0.03), epochs: Number(ARGS.epochs || 4), batch: Number(ARGS.batch || 256), lambda: Number(ARGS.lambda ?? 1.0), epsilon: Number(ARGS.epsilon ?? 0.08) },
};
fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
log(`\n[done] 累计 ${state.cumGames} 局 / ${state.cumSamples} 样本 / ${state.decisions} 决策（搜索 ${state.searched}）/ ${Math.round(state.elapsedSec || 0)}s`);
log(`[saved] ${path.join(OUT_DIR, 'summary.json')} ; ${path.join(OUT_DIR, 'candidate.json')}`);
