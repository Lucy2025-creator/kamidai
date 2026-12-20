// KAMIDAI 实时监控服务（零依赖，Node 内置 http/fs/path）
// 启动：node scripts/monitor-server.mjs [--port 5190] [--data-dir <dir>]
// 通道：
//   GET  /            静态托管 monitor/ 面板
//   GET  /events      SSE 实时事件推送
//   GET  /api/status  训练状态文件 + 实时指标
//   GET  /api/replays 回放对局列表
//   GET  /api/replay/:id 单局回放 JSONL（解析后 lines）
//   POST /ingest      接收对局/训练事件（state snapshot / action / decision / intel / metrics / gameend）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { sanitizeEvent, readWeightsMeta, MAIN_ROOT } from './monitor-common.mjs';
import { assembleStrength } from './v73-strength-model.mjs';
import { createShowcasePool, SHOWCASE_MAX } from './showcase-pool.mjs';
import { buildProgress } from './progress-aggregator.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MONITOR_DIR = path.join(ROOT, 'monitor');
const PUBLIC_DIR = path.join(MAIN_ROOT, 'public', 'v5');

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const PORT = Number(process.env.KAMIDAI_MONITOR_PORT || argValue('--port', 5190));
const DATA_DIR = process.env.KAMIDAI_MONITOR_DATA_DIR || argValue('--data-dir', path.join(ROOT, 'monitor-data'));
const REPLAY_DIR = path.join(DATA_DIR, 'replays');
const SHOWCASE_DIR = path.join(DATA_DIR, 'showcase');

fs.mkdirSync(REPLAY_DIR, { recursive: true });

// 精选对局池（容量 1000，启动时从磁盘恢复索引）
const showcasePool = createShowcasePool(DATA_DIR);
showcasePool.onChange((meta) => {
  broadcast({ type: 'showcase', data: meta });
});

// 进步追踪聚合（只读训练/评测 JSON；低负载：10s 刷新一次，签名变化才广播）
let lastProgress = null;
let progressTimer = null;
function refreshProgress() {
  try {
    const next = buildProgress(showcasePool);
    const sig = JSON.stringify({
      g: next.progress.totalGames,
      m: next.milestones.length,
      e: next.elo.current?.elo,
      w: next.weights?.version,
      wg: next.winrate.games,
      ww: next.winrate.wins,
    });
    // 无论签名是否变化都刷新本地快照（精选池滚动胜率随入池更新）；签名变化才广播，避免低负载下重复推送。
    const changed = !lastProgress || sig !== lastProgress.__sig;
    lastProgress = { ...next, __sig: sig };
    if (changed) broadcast({ type: 'progress', data: lastProgress });
  } catch { /* 聚合异常不影响主服务 */ }
}
refreshProgress();

// ---------- 内存状态 ----------
const RING_MAX = 600;
const ring = [];
/** @type {Map<string, any[]>} gameEvents */
const gameEvents = new Map();
/** @type {Map<string, object>} gameMeta */
const gameMeta = new Map();
let lastSnapshot = null;
let latestMetrics = null;
/** @type {Set<import('node:http').ServerResponse>} sseClients */
const sseClients = new Set();

// ---------- 工具 ----------
function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function safeId(id) { return String(id).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80); }

// ---------- 训练账本读取（防御式：字段缺失不崩溃） ----------
function collectStatus() {
  const summary = readJsonSafe(path.join(ROOT, 'training', 'rl', 'summary.json'));
  const report = readJsonSafe(path.join(ROOT, 'training', 'v67-rl-report.json'));
  const audit = readJsonSafe(path.join(ROOT, 'training', 'card-effect-audit.json'));
  const ssLoop = readJsonSafe(path.join(ROOT, 'training', 'solostone', 'loop-summary.json'));
  const ssBench = readJsonSafe(path.join(ROOT, 'training', 'solostone', 'bench-summary.json'));
  // v7.1 新训练流（v71 训练器每轮写 status/stream + summary）
  const v71Status = readJsonSafe(path.join(ROOT, 'training', 'v71', 'train', 'status.json'))
    || readJsonSafe(path.join(ROOT, 'training', 'v71', 'train', 'stream.json'));
  const v71Summary = readJsonSafe(path.join(ROOT, 'training', 'v71', 'train', 'summary.json'));
  const v71 = v71Status || v71Summary || null;
  // v7.1/v8：SoloStone 100M 常驻训练、双引擎评测、开源 AI 分项、卡组理解力
  const soloStatus = readJsonSafe(path.join(ROOT, 'training', 'v71', 'solo', 'status.json'));
  const soloLedger = readJsonSafe(path.join(ROOT, 'training', 'v71', 'solo', 'ledger.json'));
  const solostoneV71 = soloStatus || soloLedger ? { status: soloStatus, ledger: soloLedger } : null;
  const openFinal = readJsonSafe(path.join(ROOT, 'training', 'v71', 'eval', 'open-opponents.json'));
  const hsBenchFinal = readJsonSafe(path.join(ROOT, 'training', 'v71', 'hsbench', 'model-final.json'));
  const hsBenchBase = readJsonSafe(path.join(ROOT, 'training', 'v71', 'hsbench', 'model-baseline.json'));
  const openSrc = openFinal || hsBenchFinal || hsBenchBase;
  const openOpponents = Array.isArray(openSrc?.matchups) ? {
    source: openFinal ? 'training/v71/eval/open-opponents.json' : (hsBenchFinal ? 'training/v71/hsbench/model-final.json' : 'training/v71/hsbench/model-baseline.json'),
    generatedAt: openSrc.generatedAt || null,
    matchups: openSrc.matchups,
  } : null;
  const v71EvalBase = readJsonSafe(path.join(ROOT, 'training', 'v71', 'eval', 'baseline-deployed.json'));
  const v71EvalCand = readJsonSafe(path.join(ROOT, 'training', 'v71', 'eval', 'candidate.json'));
  const v71Eval = { baseline: v71EvalBase, candidate: v71EvalCand };
  const deckEval = readJsonSafe(path.join(ROOT, 'training', 'v71', 'deck', 'eval.json'));

  const oldHistory = Array.isArray(summary?.history) ? summary.history.slice(-30) : [];
  const v71History = Array.isArray(v71?.history) ? v71.history.slice(-40) : [];
  const history = v71History.length ? v71History : oldHistory;
  const rl = {
    cumGames: summary?.cumGames ?? null,
    cumSamples: summary?.cumSamples ?? null,
    iterations: summary?.iterations ?? null,
    history,
  };

  let ss = { games: null, decisionSamples: null, positionSamples: null };
  if (Array.isArray(ssLoop?.rounds)) {
    let games = 0, dec = 0, pos = 0;
    for (const r of ssLoop.rounds) {
      games += r?.solostone?.games || 0;
      dec += r?.solostone?.decisionSamples || 0;
      pos += r?.solostone?.positionSamples || 0;
    }
    ss = { games, decisionSamples: dec, positionSamples: pos };
  } else if (ssBench) {
    const batches = Object.values(ssBench.batches || {});
    ss = {
      games: batches.reduce((a, b) => a + (b.games || 0), 0) || null,
      decisionSamples: batches.reduce((a, b) => a + (b.decisionSamples || 0), 0) || null,
      positionSamples: batches.reduce((a, b) => a + (b.positionSamples || 0), 0) || null,
    };
  }
  if (!ss.games && report?.headline?.soloStoneGames != null) ss.games = report.headline.soloStoneGames;
  if (!ss.decisionSamples && report?.headline?.soloStoneDecisionSamples != null) ss.decisionSamples = report.headline.soloStoneDecisionSamples;
  if (!ss.positionSamples && report?.headline?.soloStonePositionSamples != null) ss.positionSamples = report.headline.soloStonePositionSamples;

  let parityCoverage = null;
  const cov = audit?.metrics?.coverage;
  const base = audit?.metrics?.baseline;
  if (cov && base?.total) parityCoverage = Number((cov.matched / base.total).toFixed(4));

  let checkpoints = 0;
  try {
    checkpoints = fs.readdirSync(path.join(ROOT, 'training', 'rl')).filter((f) => /^checkpoint-iter-\d+\.json$/.test(f)).length;
  } catch { checkpoints = 0; }

  let weights = null;
  try { weights = readWeightsMeta(); } catch { weights = { available: false }; }

  return {
    live: latestMetrics,
    source: latestMetrics?.source || null,
    rl,
    v71,
    solostoneV71,
    openOpponents,
    v71Eval,
    deckEval,
    report: report?.headline || null,
    solostone: ss,
    parityCoverage,
    weights,
    files: {
      summary: !!summary,
      report: !!report,
      checkpoints,
      solostone: !!(ssLoop || ssBench || soloStatus || soloLedger),
      v71: !!(v71Status || v71Summary),
      openOpponents: !!openSrc,
      deckEval: !!deckEval,
    },
    updatedAt: new Date().toISOString(),
  };
}

// ---------- 回放持久化 ----------
function flushReplay(gameId) {
  const events = gameEvents.get(gameId) || [];
  if (!events.length) return;
  const file = path.join(REPLAY_DIR, `${safeId(gameId)}.jsonl`);
  const lines = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.writeFileSync(file, lines, 'utf8');
  const meta = gameMeta.get(gameId) || {};
  meta.id = gameId;
  meta.actions = events.filter((e) => e.kind === 'snapshot' || e.kind === 'actionlog').length;
  meta.endedAt = meta.endedAt || new Date().toISOString();
  gameMeta.set(gameId, meta);
}

function loadReplaysFromDisk() {
  gameMeta.clear();
  let files = [];
  try { files = fs.readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.jsonl')); } catch { files = []; }
  for (const f of files) {
    const id = safeId(f.replace(/\.jsonl$/, ''));
    const meta = { id, label: id, startedAt: null, endedAt: null, actions: 0, winner: null, playerHero: null, enemyHero: null };
    try {
      const lines = fs.readFileSync(path.join(REPLAY_DIR, f), 'utf8').split('\n').filter(Boolean);
      if (lines.length) {
        const first = JSON.parse(lines[0]);
        const last = JSON.parse(lines[lines.length - 1]);
        meta.startedAt = first.ts || null;
        meta.endedAt = last.ts || null;
        meta.actions = lines.length;
        meta.winner = last.winner || last.snapshot?.winner || null;
        meta.decisions = last.decisions ?? null;
        meta.seed = last.seed ?? null;
        meta.gameIndex = last.gameIndex ?? null;
        meta.playerDeck = last.playerDeck || null;
        meta.enemyDeck = last.enemyDeck || null;
        meta.playerHero = first.snapshot?.players?.player?.heroName || first.playerHero || null;
        meta.enemyHero = first.snapshot?.players?.enemy?.heroName || first.enemyHero || null;
        meta.label = replayLabel(meta);
      }
    } catch { /* 损坏文件跳过 */ }
    gameMeta.set(id, meta);
  }
}

function replayLabel(meta) {
  if (!meta) return '';
  const p = meta.playerDeck || meta.playerHero || 'P';
  const e = meta.enemyDeck || meta.enemyHero || 'E';
  const win = meta.winner === 'player' ? '我方胜' : meta.winner === 'enemy' ? '敌方胜' : meta.winner === 'draw' ? '平局' : '进行中';
  const steps = meta.decisions ?? meta.actions ?? 0;
  return `${p} vs ${e} · seed ${meta.seed ?? '-'} · ${win} · ${steps} 步`;
}

function replayMetaList() {
  return [...gameMeta.values()].sort((a, b) => (b.endedAt || '').localeCompare(a.endedAt || ''));
}

function readReplay(id) {
  const file = path.join(REPLAY_DIR, `${safeId(id)}.jsonl`);
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { meta: gameMeta.get(safeId(id)) || { id: safeId(id) }, lines };
}

// ---------- SSE ----------
function broadcast(ev) {
  ring.push(ev);
  if (ring.length > RING_MAX) ring.shift();
  const payload = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function handleSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });
  sseClients.add(res);
  res.write(`data: ${JSON.stringify({ type: 'replays', data: replayMetaList() })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: 'showcase', data: showcasePool.list({ pageSize: SHOWCASE_MAX }).items })}\n\n`);
  if (lastProgress) res.write(`data: ${JSON.stringify({ type: 'progress', data: lastProgress })}\n\n`);
  if (lastSnapshot) res.write(`data: ${JSON.stringify(lastSnapshot)}\n\n`);
  if (latestMetrics) res.write(`data: ${JSON.stringify({ type: 'status', data: latestMetrics })}\n\n`);

  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 25000);
  req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
}

// ---------- 事件接收 ----------
function handleIngest(req, res) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 1024 * 1024) req.destroy();
  });
  req.on('end', () => {
    let raw;
    try { raw = JSON.parse(body || '{}'); } catch { res.writeHead(400); return res.end('bad json'); }
    if (!raw.kind) { res.writeHead(400); return res.end('missing kind'); }
    // 字段级掩码：默认剔除对手手牌/牌库/奥秘身份/英雄牌/任务与一切 truth；godView 仅显式开启时保留完整手牌。
    const godView = raw.godView === true;
    let ev = sanitizeEvent(raw, { godView });
    ev.id = raw.id || crypto.randomUUID();
    ev.ts = raw.ts || new Date().toISOString();
    ev.godView = godView;

    const gameId = ev.gameId ? safeId(ev.gameId) : null;
    if (gameId) {
      const list = gameEvents.get(gameId) || [];
      list.push(ev);
      if (list.length > 2000) list.shift();
      gameEvents.set(gameId, list);
      const meta = gameMeta.get(gameId) || { id: gameId, label: gameId, startedAt: null, endedAt: null, actions: 0, winner: null };
      if (ev.meta) Object.assign(meta, ev.meta);
      if (ev.snapshot?.players?.player?.heroName) meta.playerHero = ev.snapshot.players.player.heroName;
      if (ev.snapshot?.players?.enemy?.heroName) meta.enemyHero = ev.snapshot.players.enemy.heroName;
      if (ev.seed != null) meta.seed = ev.seed;
      if (ev.gameIndex != null) meta.gameIndex = ev.gameIndex;
      if (ev.playerDeck) meta.playerDeck = ev.playerDeck;
      if (ev.enemyDeck) meta.enemyDeck = ev.enemyDeck;
      if (ev.decisions != null) meta.decisions = ev.decisions;
      if (ev.kind === 'gameend') {
        meta.winner = ev.winner ?? meta.winner ?? null;
        meta.endedAt = ev.ts;
      }
      meta.startedAt = meta.startedAt || ev.ts;
      meta.label = replayLabel(meta);
      gameMeta.set(gameId, meta);
      meta._dirty = true;
    }

    if (ev.kind === 'snapshot') lastSnapshot = ev;
    if (ev.metrics) latestMetrics = ev.metrics;
    // 事件即写即落盘：持久化文件始终只含掩码后的公开事件（gameend 仅用于元信息收尾）
    if (gameId) flushReplay(gameId);

    broadcast(ev);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, id: ev.id }));
  });
}

// ---------- 精选对局池 ----------
function handleShowcaseList(req, res, u) {
  const f = {
    hero: u.searchParams.get('hero') || '',
    class: u.searchParams.get('class') || u.searchParams.get('heroClass') || '',
    opponent: u.searchParams.get('opponent') || '',
    result: u.searchParams.get('result') || '',
    tag: u.searchParams.get('tag') || '',
    sort: u.searchParams.get('sort') || 'score',
    page: Number(u.searchParams.get('page') || 1),
    pageSize: Number(u.searchParams.get('pageSize') || 20),
  };
  const out = showcasePool.list(f);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
  res.end(JSON.stringify(out));
}

function handleShowcaseRead(req, res, id) {
  const data = showcasePool.read(id);
  if (!data) { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'showcase replay not found' })); }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
  res.end(JSON.stringify(data));
}

function handleShowcaseIngest(req, res) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 4 * 1024 * 1024) req.destroy();
  });
  req.on('end', () => {
    let raw;
    try { raw = JSON.parse(body || '{}'); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('bad json'); }
    const meta = raw.meta || raw;
    const events = Array.isArray(raw.events) ? raw.events : [];
    if (!meta || typeof meta !== 'object') { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('missing meta'); }
    const result = showcasePool.addGame(meta, events);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(result));
  });
}

// ---------- 静态文件 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function placeholderCard() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="360" viewBox="0 0 256 360">
    <rect x="8" y="8" width="240" height="344" rx="22" fill="#22304a" stroke="#6b7fa3" stroke-width="4"/>
    <rect x="28" y="70" width="200" height="180" rx="14" fill="#162033"/>
    <text x="128" y="170" font-size="28" fill="#8fa3c7" text-anchor="middle" font-family="sans-serif">?</text>
  </svg>`;
  return Buffer.from(svg, 'utf8');
}

function serveCardArt(req, res, urlPath) {
  const m = urlPath.match(/^\/v5\/(cardart-hd|cardart)\/([a-z0-9_.-]+\.webp)$/i);
  if (!m) { res.writeHead(404); return res.end('not found'); }
  const sub = m[1], file = m[2].toLowerCase();
  const candidate = path.join(PUBLIC_DIR, sub, file);
  if (fs.existsSync(candidate)) {
    res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache' });
    return fs.createReadStream(candidate).pipe(res);
  }
  if (sub === 'cardart-hd') {
    const fallback = path.join(PUBLIC_DIR, 'cardart', file);
    if (fs.existsSync(fallback)) {
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(fallback).pipe(res);
    }
  }
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
  res.end(placeholderCard());
}

function serveStatic(req, res, urlPath) {
  let rel;
  if (urlPath === '/' || urlPath === '/index.html') rel = 'index.html';
  else if (urlPath.startsWith('/monitor/')) rel = urlPath.slice('/monitor/'.length);
  else rel = urlPath.replace(/^\//, '');
  const file = path.join(MONITOR_DIR, rel);
  if (!file.startsWith(MONITOR_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); return res.end('not found');
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

// ---------- 路由 ----------
const server = http.createServer((req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = u.pathname;

  if (req.method === 'GET' && p === '/events') return handleSse(req, res);
  if (req.method === 'POST' && p === '/ingest') return handleIngest(req, res);
  if (req.method === 'GET' && p === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(collectStatus()));
  }
  if (req.method === 'GET' && p === '/api/replays') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(replayMetaList()));
  }
  if (req.method === 'GET' && p.startsWith('/api/replay/')) {
    const id = safeId(p.slice('/api/replay/'.length));
    const data = readReplay(id);
    if (!data) { res.writeHead(404); return res.end('replay not found'); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(data));
  }
  if (req.method === 'GET' && p === '/api/progress') {
    refreshProgress();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(lastProgress));
  }
  if (req.method === 'GET' && p === '/api/showcase') return handleShowcaseList(req, res, u);
  if (req.method === 'POST' && p === '/api/showcase/ingest') return handleShowcaseIngest(req, res);
  if (req.method === 'GET' && p.startsWith('/api/showcase/')) {
    const id = safeId(p.slice('/api/showcase/'.length));
    return handleShowcaseRead(req, res, id);
  }
  if (req.method === 'GET' && p === '/api/strength') {
    let strength;
    try { strength = assembleStrength(); }
    catch (err) { res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: String(err && err.message || err) })); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(strength));
  }
  if (req.method === 'GET' && (p === '/strength' || p === '/strength.html')) {
    return serveStatic(req, res, '/strength.html');
  }
  if (req.method === 'GET' && p === '/api/weights') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(readWeightsMeta()));
  }
  if (req.method === 'GET' && (p.startsWith('/v5/cardart-hd/') || p.startsWith('/v5/cardart/'))) {
    return serveCardArt(req, res, p);
  }
  if (req.method === 'GET' && (p === '/healthz' || p === '/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, port: PORT, dataDir: DATA_DIR, showcase: showcasePool.stats() }));
  }
  if (req.method === 'GET') return serveStatic(req, res, p);
  res.writeHead(405); res.end('method not allowed');
});

loadReplaysFromDisk();

function start() {
  progressTimer = setInterval(refreshProgress, 10_000);
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[monitor-server] http://127.0.0.1:${PORT}/  data=${DATA_DIR}`);
  });
  server.on('close', () => { if (progressTimer) clearInterval(progressTimer); });
}

// 直接运行时启动；被测试脚本 import 时不自动监听
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start();
}

export { server, start, PORT, DATA_DIR, REPLAY_DIR, SHOWCASE_DIR, showcasePool, SHOWCASE_MAX, collectStatus, replayMetaList, readReplay, flushReplay };
