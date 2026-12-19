// KAMIDAI 监控面板自测（Node 内置 fetch / SSE，零依赖）
// 运行：node scripts/monitor-test.mjs
// 覆盖：静态面板、/api/status、/ingest 事件、回放列表与单局 JSONL、SSE 推送。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5191;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = path.join(ROOT, 'monitor-data-test');

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok  ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealthy(timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return true;
    } catch { /* retry */ }
    await sleep(150);
  }
  return false;
}

async function readSse(ms = 1500) {
  const res = await fetch(`${BASE}/events`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const messages = [];
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = dec.decode(value, { stream: true });
    for (const line of chunk.split('\n')) {
      if (line.startsWith('data: ')) {
        try { messages.push(JSON.parse(line.slice(6))); } catch { /* ignore */ }
      }
    }
    if (messages.length >= 2) break;
  }
  try { reader.releaseLock(); } catch { /* ignore */ }
  return messages;
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });

  const child = spawn(process.execPath, [
    path.join(ROOT, 'scripts', 'monitor-server.mjs'),
    '--port', String(PORT),
    '--data-dir', TMP,
  ], { stdio: 'pipe' });

  child.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
  child.stderr.on('data', (d) => process.stderr.write('[server-err] ' + d));

  try {
    const healthy = await waitHealthy();
    ok(healthy, 'monitor-server 在 5191 启动并响应 /healthz');

    // 1) 静态面板
    const page = await fetch(`${BASE}/`);
    const pageText = await page.text();
    ok(page.status === 200 && pageText.includes('KAMIDAI 实时监控面板'), 'GET / 返回监控面板 HTML');
    const appJs = await fetch(`${BASE}/app.js`);
    ok(appJs.status === 200 && (await appJs.text()).includes('applyEvent'), 'GET /app.js 可访问');

    // 2) 训练状态
    const status = await fetch(`${BASE}/api/status`);
    const statusJson = await status.json();
    ok(status.status === 200 && statusJson && Array.isArray(statusJson.rl.history), 'GET /api/status 返回 rl.history 账本');
    ok(statusJson.parityCoverage == null || typeof statusJson.parityCoverage === 'number', 'parityCoverage 为数值或 null');

    // 3) ingest 事件 + 回放落盘
    const gameId = 'test-game-001';
    const ev1 = {
      kind: 'snapshot', gameId, side: 'player',
      snapshot: { turn: 3, active: 'player', winner: null, players: { player: { heroName: '战士' }, enemy: { heroName: '法师' } } },
      decision: { bestText: '出随从', candidates: [{ text: '出随从', stat: 0.6, rollout: 0.55, value: 0.58, stochastic: 0 }], winrate: 0.55, staticWinrate: 0.6, baseProb: 0.6, lethal: false, desperation: false, alpha: 0.5, elapsedMs: 12 },
      intel: { candidates: [], summary: '无', keyThreats: [] },
      metrics: { games: 1, samples: 1, iteration: 1, gamesPerSec: 2 },
    };
    const post1 = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev1) });
    ok(post1.status === 200, 'POST /ingest 接收 snapshot 事件');

    const evEnd = { kind: 'gameend', gameId, winner: 'player', turn: 5, steps: 8, metrics: { games: 1, samples: 8, iteration: 1, gamesPerSec: 3 } };
    const post2 = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(evEnd) });
    ok(post2.status === 200, 'POST /ingest 接收 gameend 事件并落盘回放');

    const replays = await fetch(`${BASE}/api/replays`);
    const replayList = await replays.json();
    ok(Array.isArray(replayList) && replayList.some((r) => r.id === gameId), '/api/replays 列出刚结束的对局');

    const replay = await fetch(`${BASE}/api/replay/${gameId}`);
    const replayJson = await replay.json();
    ok(replay.status === 200 && Array.isArray(replayJson.lines) && replayJson.lines.length >= 2, '/api/replay/:id 返回完整 JSONL 事件序列');
    ok(replayJson.lines.some((l) => l.kind === 'gameend' && l.winner === 'player'), '回放末帧为 gameend 且胜负正确');

    // 4) SSE 通道
    const messages = await readSse(1500);
    ok(messages.some((m) => m.type === 'replays'), 'SSE 首条消息携带回放列表');
    ok(messages.some((m) => m.kind === 'snapshot'), 'SSE 推送 snapshot 事件');

    // 5) 404 兜底
    const miss = await fetch(`${BASE}/nope-404`);
    ok(miss.status === 404, '未知静态路径返回 404');
  } finally {
    child.kill();
    await sleep(200);
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  console.log(`\n[monitor-test] 通过 ${pass} / ${pass + fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
