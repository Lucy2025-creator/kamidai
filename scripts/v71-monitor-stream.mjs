// KAMIDAI v7.1 · 训练流 → 5190 监控面板适配器
// 读取训练器输出的 training/v71/train/status.json（或 stream.json）与 decisions.jsonl，
// 归一化成 /ingest 的 metrics / decision 事件，驱动 5190 面板的「训练流 + 候选评分/深度/耗时」。
// 不包含任何对手隐藏信息；只转发训练器写出的公开决策样本字段白名单。
//
// 用法：
//   node scripts/v71-monitor-stream.mjs [--port 5190] [--status training/v71/train/status.json]
//        [--decisions training/v71/train/decisions.jsonl] [--interval 2000] [--once]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function arg(name, def) { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : def; }
const PORT = Number(arg('port', '5190'));
const STATUS_FILE = path.resolve(ROOT, arg('status', 'training/v71/train/status.json'));
const STREAM_FILE = path.resolve(ROOT, arg('stream', 'training/v71/train/stream.json'));
const DECISIONS_FILE = path.resolve(ROOT, arg('decisions', 'training/v71/train/decisions.jsonl'));
const INTERVAL = Number(arg('interval', '2000'));
const ONCE = args.includes('--once');
const BASE = `http://127.0.0.1:${PORT}`;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function readStatus() {
  const st = readJson(STATUS_FILE);
  if (st) return st;
  return readJson(STREAM_FILE);
}
function pickNum(o, keys) {
  for (const k of keys) if (o && o[k] != null && Number.isFinite(Number(o[k]))) return Number(o[k]);
  return null;
}
function normalizeMetrics(st) {
  if (!st) return null;
  const tr = st.training || {};
  const history = Array.isArray(st.history) ? st.history.slice(-40) : undefined;
  const m = {
    source: st.source || 'v71-train',
    policy: st.policy || 'v71-search',
    suite: st.suite || 'v7.1',
    games: pickNum(st, ['cumGames', 'games', 'totalGames']),
    decisions: pickNum(st, ['decisions', 'iterDecisions', 'stepDecisions']),
    decisionsPerSec: pickNum(st, ['decisionsPerSec', 'decPerSec']),
    gamesPerSec: pickNum(st, ['gamesPerSec', 'gamesPerSecond']),
    iterations: pickNum(st, ['iteration', 'iterations', 'iter']),
    samples: pickNum(st, ['cumSamples', 'samples', 'valueSamples']),
    winrate: pickNum(st, ['winrateVsQuick', 'winrate', 'vsQuick', 'winrateVsDeployed']),
    winrateVsPrev: pickNum(st, ['winrateVsPrev', 'vsPrev']),
    avgReturn: pickNum(st, ['avgReturn', 'meanReturn']),
    loss: pickNum(st, ['valueLogloss', 'loss', 'finalValueLogloss']),
    policyLoss: pickNum(st, ['policyLoss', 'policyLossAfter', 'valuePolicyLoss']),
    lambda: pickNum(st, ['lambda', 'lambdaGlobal']) ?? pickNum(tr, ['lambda', 'lambdaGlobal']),
    depth: pickNum(st, ['depth']) ?? pickNum(tr, ['depth']),
    width: pickNum(st, ['width']) ?? pickNum(tr, ['width']),
    worlds: pickNum(st, ['worlds', 'worldSamples', 'worldCount']) ?? pickNum(tr, ['worlds', 'worldSamples', 'worldCount']),
    worldSamples: pickNum(st, ['worldSamples']) ?? pickNum(tr, ['worldSamples']),
    opponentMix: st.opponentMix || tr.opponentMix || undefined,
    weightsVersion: st.weightsVersion || tr.weightsVersion || undefined,
    candidate: st.candidate || tr.candidate || undefined,
    updatedAt: st.updatedAt || new Date().toISOString(),
  };
  if (history && history.length) m.history = history;
  m.training = {
    lambda: m.lambda, depth: m.depth, width: m.width, worlds: m.worlds,
    worldSamples: m.worldSamples, opponentMix: m.opponentMix, candidate: m.candidate,
    weightsVersion: m.weightsVersion, gamesPerSec: m.gamesPerSec, winrateVsPrev: m.winrateVsPrev,
    policyLoss: m.policyLoss,
  };
  return m;
}
async function post(ev) {
  try {
    const res = await fetch(`${BASE}/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev),
    });
    return res.ok;
  } catch { return false; }
}
function normalizeDecision(d, idx = 0) {
  if (!d || typeof d !== 'object') return null;
  const candidates = (Array.isArray(d.candidates) ? d.candidates : []).slice(0, 40).map((c) => ({
    text: c?.text ?? c?.name ?? c?.action ?? '动作',
    action: c?.action,
    cardId: c?.cardId ?? c?.id,
    name: c?.name,
    target: c?.target ?? c?.targetName,
    score: c?.score ?? c?.value,
    winrate: c?.winrate ?? c?.stat,
    heuristic: c?.heuristic,
    visits: c?.visits,
    visitProb: c?.visitProb ?? c?.visitShare,
    visitShare: c?.visitShare,
    rollouts: c?.rollouts,
    depth: c?.depth,
    elapsedMs: c?.elapsedMs,
  }));
  if (!candidates.length) return null;
  return {
    kind: 'decision',
    source: 'v71-train',
    gameId: 'v71-train-samples',
    meta: {
      playerHero: d.playerDeck || 'v71 训练样本',
      enemyHero: d.enemyDeck || '混合对手',
      seed: d.seed ?? null,
    },
    acting: d.acting || 'player',
    turn: d.turn ?? null,
    step: d.step ?? idx,
    bestText: d.bestText ?? candidates[0].text,
    bestCard: d.bestCard || null,
    candidates,
    winrate: d.winrate ?? null,
    depth: d.depth ?? null,
    width: d.width ?? candidates.length,
    rollouts: d.rollouts ?? null,
    elapsedMs: d.elapsedMs ?? null,
    worldSamples: d.worldSamples ?? null,
    policyTarget: d.policyTarget ?? null,
    reason: d.reason || '按 v7.1 搜索 visit/评分选择最高动作。',
    weightsVersion: d.weightsVersion || null,
    seed: d.seed ?? null,
    playerDeck: d.playerDeck || null,
    enemyDeck: d.enemyDeck || null,
  };
}

let offset = 0;
function initDecisionOffset() {
  try {
    if (!fs.existsSync(DECISIONS_FILE)) return;
    const size = fs.statSync(DECISIONS_FILE).size;
    // 启动时取末尾最多 64KB 的最后一条真实决策样本先展示，再跟随新增。
    const start = Math.max(0, size - 65536);
    const buf = Buffer.alloc(size - start);
    const fd = fs.openSync(DECISIONS_FILE, 'r');
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    offset = size;
    if (lines.length) {
      try {
        const last = JSON.parse(lines[lines.length - 1]);
        const ev = normalizeDecision(last, 0);
        if (ev) return ev;
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return null;
}
function readNewDecisions() {
  try {
    if (!fs.existsSync(DECISIONS_FILE)) return [];
    const size = fs.statSync(DECISIONS_FILE).size;
    if (size <= offset) return [];
    const buf = Buffer.alloc(size - offset);
    const fd = fs.openSync(DECISIONS_FILE, 'r');
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    offset = size;
    const out = [];
    for (const line of buf.toString('utf8').split('\n').filter(Boolean)) {
      try { out.push(JSON.parse(line)); } catch { /* skip partial */ }
    }
    return out;
  } catch { return []; }
}

async function tick(postInitialDecision = false) {
  const st = readStatus();
  if (st) {
    const m = normalizeMetrics(st);
    if (m) {
      const ok = await post({ kind: 'metrics', source: 'v71-train', metrics: m });
      if (!ok) console.error(`[v71-stream] POST metrics failed (${BASE} 是否已启动？)`);
    }
  }
  const incoming = readNewDecisions();
  let lastEv = null;
  for (let i = 0; i < incoming.length; i++) {
    const ev = normalizeDecision(incoming[i], i);
    if (!ev) continue;
    await post(ev);
    lastEv = ev;
  }
  if (postInitialDecision) {
    const last = initDecisionOffset();
    if (last) { await post(last); lastEv = last; }
  }
  return lastEv;
}

async function main() {
  console.log(`[v71-stream] target=${BASE} status=${STATUS_FILE} decisions=${DECISIONS_FILE} interval=${INTERVAL}ms`);
  if (ONCE) {
    await tick(true);
    console.log('[v71-stream] once done');
    return;
  }
  let seeded = false;
  let timer = null;
  const loop = async () => {
    try {
      const st = readStatus();
      const m = st ? normalizeMetrics(st) : null;
      if (m) {
        const ok = await post({ kind: 'metrics', source: 'v71-train', metrics: m });
        if (!ok) console.error(`[v71-stream] POST failed (${BASE})`);
      }
      if (!seeded) {
        const last = initDecisionOffset();
        if (last) { await post(last); console.log(`[v71-stream] seeded latest decision: ${last.bestText}`); }
        seeded = true;
      } else {
        const incoming = readNewDecisions();
        let n = 0;
        for (let i = 0; i < incoming.length; i++) {
          const ev = normalizeDecision(incoming[i], i);
          if (ev) { await post(ev); n += 1; }
        }
        if (n) console.log(`[v71-stream] posted ${n} new decision(s)`);
      }
    } catch (e) { console.error('[v71-stream] tick error', e?.message || e); }
    timer = setTimeout(loop, INTERVAL);
  };
  loop();
  process.on('SIGTERM', () => { if (timer) clearTimeout(timer); process.exit(0); });
  process.on('SIGINT', () => { if (timer) clearTimeout(timer); process.exit(0); });
}
main();