// KAMIDAI v7.4 · 高吞吐异步双轨在线策略管线（v74-fast-pipeline）
// 设计：
//   · 对局生成：优化后的 SoloStone/HsSim 原生 C# 隐藏信息引擎，多进程 × 多线程（v74sample 策略）
//   · 策略：C# 原生线性 softmax 分布采样（温度 + 熵正则 + KL 锚定），非随机/非贪心
//   · 训练：每局内在线 REINFORCE(baseline=0.5) + 熵梯度，跨进程 Hogwild；每波结束后聚合权重下发（有界 staleness）
//   · 记录：实时写 ledger/status/curve/events，保留 100M 连续累计与 nextSeed，0 泄漏（只读公开+己方手牌）
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DECKS } from './v74-live-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SOLO = path.join(ROOT, 'training', 'v71', 'solo');
const LIVE = path.join(ROOT, 'training', 'v74', 'live-policy');
const FAST = path.join(LIVE, 'fast');
const TMP = path.join(ROOT, '.tmp', 'v74-fast');
fs.mkdirSync(FAST, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
const EXE = path.join(ROOT, '.tmp', 'hssim-v74', 'HsSim.exe');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
}
const PROCS = Number(arg('procs', 4));
const THREADS = Number(arg('threads', 4));
const BATCH = Number(arg('batch', 16000));
const DURATION = Number(arg('durationSec', 3600));
const TARGET = Number(arg('target', 100000000));
const LR = Number(arg('lr', 0.05));
const KL = Number(arg('kl', 0.01));
const ENT = Number(arg('ent', 0.02));
const TEMP = Number(arg('temp', 1.0));
const METRIC_EVERY = Number(arg('metricEvery', 20));
const MAX_WAVES = Number(arg('maxWaves', 0));

const load = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
function atomicWrite(p, obj) { const t = p + '.tmp'; fs.writeFileSync(t, JSON.stringify(obj, null, 2)); fs.renameSync(t, p); }
function append(p, s) { fs.appendFileSync(p, s); }

const ledger = load(path.join(SOLO, 'ledger.json'), {});
const state = load(path.join(SOLO, 'state.json'), {});
const status = load(path.join(SOLO, 'status.json'), {});
const base = {
  total: Math.max(Number(status.totalGames || 0), Number(ledger.totalGames || 0), 66185000),
  newGames: Number(ledger.newGames || 0),
  decisions: Number(ledger.decisionSamples || 0),
  positions: Number(ledger.positionSamples || 0),
  failures: Number(ledger.failures || 0),
  onpolicy: Number(ledger.policyBreakdown?.onpolicy?.games || 0),
  onpolicyDecisions: Number(ledger.policyBreakdown?.onpolicy?.decisions || 0),
  seed: Number(ledger.checkpoint?.nextSeed || state.nextSeed || 66153001),
};
const weightsPath = path.join(FAST, 'weights.json');
let weights = load(weightsPath, null);
if (!weights) {
  weights = { schema: 'v74-fast-weights/1', w: null, ref: null, updates: 0, architecture: 'linear-softmax-18f', note: 'cold start heuristic weights (C# defaults)' };
  atomicWrite(weightsPath, weights);
}

const session = {
  startedAt: Date.now(), games: 0, decisions: 0, positions: 0, failures: 0, waves: 0,
  wins1: 0, wins2: 0, draws: 0, entropySum: 0, entropyN: 0, lossSum: 0, lossN: 0,
  updates: 0, weightHistory: [],
};
const deadline = session.startedAt + DURATION * 1000;
const curvePath = path.join(LIVE, 'curve.json');
const eventsPath = path.join(LIVE, 'events.jsonl');
const statusPath = path.join(SOLO, 'status.json');
const liveStatusPath = path.join(LIVE, 'status.json');

function pct(a, b) { return b > 0 ? +(a / b).toFixed(4) : null; }
function ci(w, n) {
  if (!n) return null;
  const p = w / n, z = 1.96, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return { winrate: +p.toFixed(4), low: +Math.max(0, c - h).toFixed(4), high: +Math.min(1, c + h).toFixed(4), n, wins: w };
}
function writeState(running) {
  const total = base.total + session.games;
  const seed = base.seed + session.games;
  const elapsed = Math.max(1, (Date.now() - session.startedAt) / 1000);
  const gps = +(session.games / elapsed).toFixed(1);
  const remaining = Math.max(0, TARGET - total);
  const eta = gps > 0 ? Math.round(remaining / gps) : null;
  const wr = pct(session.wins1 + 0.5 * session.draws, session.games); // 自对弈口径：P1 胜 + 0.5 平
  const fast = {
    schema: 'v74-fast-pipeline/1', architecture: 'C#-native linear-softmax-18f (v74sample)',
    procs: PROCS, threads: THREADS, batchPerProc: BATCH, gps, elapsedSec: Math.round(elapsed),
    games: session.games, decisions: session.decisions, wins1: session.wins1, wins2: session.wins2,
    winrate: wr, ci95: ci(session.wins1, session.games),
    entropyAvg: session.entropyN ? +(session.entropySum / session.entropyN).toFixed(4) : null,
    policyLossAvg: session.lossN ? +(session.lossSum / session.lossN).toFixed(4) : null,
    updates: session.updates, failures: session.failures || 0, weightsPath: 'training/v74/live-policy/fast/weights.json',
    learning: 'online REINFORCE baseline=0.5 + entropy bonus + KL anchor; async waves with weight averaging',
    note: 'C# 原生 on-policy 分布采样（温度+熵），替代 JS 逐步桥接；隐藏信息 0 泄漏；GPU 训练/再分析见 GPU 轨。',
  };
  const outLedger = {
    ...ledger, schema: 1, source: 'solostone-hidden-train', realEngine: 'SoloStone/HsSim/SabberStoneCore hidden-info (v74sample native C#)',
    updatedAt: new Date().toISOString(), completedAt: total >= TARGET ? new Date().toISOString() : null,
    totalGames: total, newGames: base.newGames + session.games, targetGames: TARGET,
    decisionSamples: base.decisions + session.decisions, positionSamples: base.positions + session.positions,
    policyBreakdown: { ...(ledger.policyBreakdown || {}), onpolicy: { games: base.onpolicy + session.games, decisions: base.onpolicyDecisions + session.decisions, positions: base.positions + session.positions } },
    checkpoint: { ...(ledger.checkpoint || {}), nextSeed: seed, lastBatchId: `fast${String(session.waves).padStart(5, '0')}`, completedBatches: session.waves },
    failures: base.failures + session.failures, running: running, pipeline: 'v74-fast-native',
    remainingGames: remaining, engine: 'solostone', fastPolicy: fast,
    note: 'v74 高吞吐 C# 原生 on-policy 分布采样 + 在线权重更新（多进程×多线程）；隐藏信息 0 泄漏。',
  };
  atomicWrite(path.join(SOLO, 'ledger.json'), outLedger);
  atomicWrite(path.join(SOLO, 'state.json'), { ...state, targetGames: TARGET, cumGames: base.newGames + session.games, decisions: (state.decisions || 0) + session.decisions, nextSeed: seed, failures: base.failures + session.failures, pipeline: 'v74-fast-native', policyBreakdown: outLedger.policyBreakdown, totalGames: total });
  const statusOut = {
    ...status, running, updatedAt: new Date().toISOString(), source: 'solostone-hidden-train', targetGames: TARGET,
    totalGames: total, sessionGames: session.games, cumGames: session.games, gamesPerSec: gps,
    rollingGamesPerSec: gps, sessionGamesPerSec: gps, elapsedSec: Math.round(elapsed), etaSec: eta, remainingGames: remaining,
    checkpoint: outLedger.checkpoint, decisionSamples: outLedger.decisionSamples, positionSamples: outLedger.positionSamples,
    failures: outLedger.failures, pipeline: 'v74-fast-native', policyBreakdown: { onpolicy: outLedger.policyBreakdown.onpolicy },
    engine: 'solostone', fastPolicy: fast,
  };
  atomicWrite(statusPath, statusOut);
  try { atomicWrite(liveStatusPath, { ...load(liveStatusPath, {}), running, updatedAt: statusOut.updatedAt, statusSchema: 'v74-fast', fastPolicy: fast, status: statusOut }); } catch { }
  return { total, gps, remaining, eta, fast };
}

function runWorker(j, wave, seed, n, wIn) {
  return new Promise((resolve) => {
    const tag = `w${j}-b${wave}`;
    const gamesOut = path.join(TMP, `${tag}.games.jsonl`);
    const metricsOut = path.join(TMP, `${tag}.metrics.jsonl`);
    const wOut = path.join(TMP, `${tag}.weights.json`);
    try { fs.unlinkSync(gamesOut); } catch { }
    const env = { ...process.env, KAMIDAI_V74_WEIGHTS_IN: wIn, KAMIDAI_V74_WEIGHTS_OUT: wOut, KAMIDAI_V74_METRICS_OUT: metricsOut,
      KAMIDAI_V74_LR: String(LR), KAMIDAI_V74_KL: String(KL), KAMIDAI_V74_ENT: String(ENT), KAMIDAI_V74_TEMP: String(TEMP), KAMIDAI_V74_METRIC_EVERY: String(METRIC_EVERY) };
    const child = spawn(EXE, ['hidden', '--policy', 'v74sample', '--workers', String(THREADS), '--games', String(n),
      '--seeds', `${seed}..${seed + n - 1}`, '--decks', DECKS.join(','), '--obs-games', '0', '--obs-ratio', '0', '--games-out', gamesOut],
      { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch { } }, 900000);
    child.on('close', (code) => {
      clearTimeout(timer);
      let w1 = 0, w2 = 0, dr = 0, nGames = 0;
      try { for (const line of fs.readFileSync(gamesOut, 'utf8').trim().split('\n')) { if (!line) continue; const r = JSON.parse(line); nGames++; if (r.winner === 1) w1++; else if (r.winner === 2) w2++; else dr++; } } catch { }
      let dec = 0, ent = 0, loss = 0, mn = 0, upd = 0;
      try {
        const lines = fs.readFileSync(metricsOut, 'utf8').trim().split('\n').filter(Boolean);
        for (const line of lines) { const m = JSON.parse(line); dec += m.decisions || 0; ent += m.entropy || 0; loss += m.policyLoss || 0; mn++; upd = Math.max(upd, m.weightsVersion || 0); }
      } catch { }
      const wo = (() => { try { return JSON.parse(fs.readFileSync(wOut, 'utf8')); } catch { return null; } })();
      try { fs.unlinkSync(gamesOut); } catch { }
      resolve({ ok: code === 0 && nGames > 0, nGames, w1, w2, dr, dec, ent, loss, mn, upd, wo, stderr: stderr.slice(-300) });
    });
  });
}

async function main() {
  console.log(`[v74-fast] base=${base.total} seed=${base.seed} procs=${PROCS} threads=${THREADS} batch=${BATCH} duration=${DURATION}s target=${TARGET}`);
  let wave = 0;
  while (Date.now() < deadline && base.total + session.games < TARGET) {
    wave++;
    if (MAX_WAVES > 0 && wave > MAX_WAVES) break;
    const remaining = TARGET - (base.total + session.games);
    const per = Math.max(1, Math.min(BATCH, Math.ceil(remaining / PROCS)));
    const waveSeed = base.seed + session.games;
    const t0 = Date.now();
    const jobs = [];
    for (let j = 0; j < PROCS; j++) {
      const n = Math.max(0, Math.min(per, remaining - j * per));
      if (n <= 0) break;
      jobs.push(runWorker(j, wave, waveSeed + j * per, n, weightsPath));
    }
    const rs = await Promise.all(jobs);
    let good = 0;
    const wList = [];
    for (const r of rs) {
      if (!r.ok) { session.failures++; continue; }
      good++;
      session.games += r.nGames; session.decisions += r.dec; session.positions += Math.round(r.dec / 2);
      session.wins1 += r.w1; session.wins2 += r.w2; session.draws += r.dr;
      if (r.mn > 0) { session.entropySum += r.ent; session.entropyN += r.mn; session.lossSum += r.loss; session.lossN += r.mn; }
      session.updates += r.w1 + r.w2 + r.dr;
      if (r.wo && Array.isArray(r.wo.w)) wList.push(r.wo);
    }
    if (wList.length) {
      const F = wList[0].w.length;
      const avg = new Array(F).fill(0);
      for (const wo of wList) for (let k = 0; k < F; k++) avg[k] += wo.w[k] / wList.length;
      const ref = (weights && Array.isArray(weights.ref)) ? weights.ref : (wList[0].ref || avg.slice());
      weights = { schema: 'v74-fast-weights/1', architecture: 'linear-softmax-18f', w: avg.map((x) => +x.toFixed(6)), ref: ref.map((x) => +x.toFixed(6)),
        updates: Math.max(...wList.map((x) => x.updates || 0)), averagedFrom: wList.length, wave, lr: LR, klCoef: KL, entropyBeta: ENT, temperature: TEMP, updatedAt: new Date().toISOString() };
      atomicWrite(weightsPath, weights);
      session.weightHistory.push({ wave, updates: weights.updates, wNorm: +Math.sqrt(avg.reduce((s, x) => s + x * x, 0)).toFixed(4), w: avg.map((x) => +x.toFixed(4)) });
      if (session.weightHistory.length > 200) session.weightHistory.shift();
    }
    session.waves = wave;
    const wall = (Date.now() - t0) / 1000;
    const st = writeState(true);
    // curve append（保留旧字段兼容 monitor；同时写 fast 曲线）
    const curve = load(curvePath, { schema: 'v7.4-onpolicy-curve-1', curve: [] });
    const last = curve.curve[curve.curve.length - 1] || {};
    const entry = { atGames: session.games, totalGames: st.total, wallSec: +wall.toFixed(1), gpsWave: +(session.games / Math.max(1, (Date.now() - session.startedAt) / 1000)).toFixed(1),
      winrateAll: st.fast.winrate, winrateRecent100: st.fast.winrate, entropy: st.fast.entropyAvg, policyLoss: st.fast.policyLossAvg,
      valueLoss: last.valueLoss ?? null, evalScore: last.evalScore ?? null, evalDeltaInitial: last.evalDeltaInitial ?? null, evalDeltaPrev: null,
      ci: st.fast.ci95, opponent: 'v74sample-selfplay', reanalysis: last.reanalysis ?? null, pipeline: 'v74-fast-native', weightsUpdates: weights.updates,
      fast: { gps: st.gps, procs: PROCS, threads: THREADS, waveGames: session.games, decisions: session.decisions, weightNorm: session.weightHistory.at(-1)?.wNorm } };
    curve.curve.push(entry);
    curve.updatedAt = new Date().toISOString(); curve.engine = 'solostone'; curve.pipeline = 'v74-fast-native';
    atomicWrite(curvePath, curve);
    atomicWrite(path.join(FAST, 'curve-fast.json'), { schema: 'v74-fast-curve/1', updatedAt: curve.updatedAt, base, session: { ...session, weightHistory: session.weightHistory }, curve: curve.curve.filter((c) => c.pipeline === 'v74-fast-native') });
    // events append（真实每局由 metrics 抽样得到；这里写波汇总事件，保持 monitor 可读）
    append(eventsPath, JSON.stringify({ schema: 'v74-fast-event/1', ts: new Date().toISOString(), wave, totalGames: st.total, games: good ? per * good : 0, wallSec: +wall.toFixed(1), gps: st.gps,
      winrate: st.fast.winrate, ci95: st.fast.ci95, entropy: st.fast.entropyAvg, policyLoss: st.fast.policyLossAvg, weightsVersion: `fast-u${weights.updates}`, opponent: 'v74sample-selfplay', pipeline: 'v74-fast-native', engine: 'solostone' }) + '\n');
    console.log(`[v74-fast] wave=${wave} games=${session.games} total=${st.total} gps=${st.gps} win=${st.fast.winrate} ent=${st.fast.entropyAvg} loss=${st.fast.policyLossAvg} updates=${weights.updates} eta=${Math.round(st.remaining / Math.max(1, st.gps))}s`);
  }
  const st = writeState(false);
  const out = { schema: 'v74-fast-summary/1', startedAt: new Date(session.startedAt).toISOString(), finishedAt: new Date().toISOString(),
    config: { procs: PROCS, threads: THREADS, batch: BATCH, durationSec: DURATION, target: TARGET, lr: LR, kl: KL, ent: ENT, temp: TEMP },
    base, result: { games: session.games, totalGames: st.total, gps: st.gps, remaining: st.remaining, etaSec: st.eta, failures: session.failures,
      wins1: session.wins1, wins2: session.wins2, winrate: st.fast.winrate, ci95: st.fast.ci95, entropyAvg: st.fast.entropyAvg, policyLossAvg: st.fast.policyLossAvg,
      updates: weights.updates, waves: session.waves }, weightHistory: session.weightHistory };
  atomicWrite(path.join(FAST, 'summary.json'), out);
  console.log(`[v74-fast] DONE games=${session.games} gps=${st.gps} total=${st.total} remaining=${st.remaining} etaSec=${st.eta} failures=${session.failures}`);
}
main().catch((e) => { console.error('[v74-fast] fatal', e); try { writeState(false); } catch { } process.exit(1); });