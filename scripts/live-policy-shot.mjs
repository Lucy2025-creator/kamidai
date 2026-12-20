// KAMIDAI v7.4 · 在线策略分布实时学习区块 CDP 截图脚本（零外部依赖；Node 22 全局 WebSocket/fetch）
// 用法：
//   node scripts/live-policy-shot.mjs
// 产出：
//   docs/shots/progress-live-desktop-1440x900.png
//   docs/shots/progress-live-mobile-390x844.png
// 独立 data-dir 5191；不触碰 5190，不停止 SoloStone。
// 数据：live-policy/gpu 用 fixture 渲染；reanalysis 读真实 training/v74/reanalysis/run-summary.json。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const PORT = 5191;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = path.join(ROOT, 'monitor-data-live-policy-shot');
const LP_DIR = path.join(TMP, 'live-policy');
const GPU_DIR = path.join(TMP, 'env');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function writeFixtures() {
  fs.mkdirSync(LP_DIR, { recursive: true });
  fs.mkdirSync(GPU_DIR, { recursive: true });
  const opps = ['greedy', 'score', 'mcts', 'random'];
  const events = [];
  for (let i = 1; i <= 25; i++) {
    const win = i % 3 !== 0;
    events.push({
      schema: 'v7.4-live-policy-1', gameId: `lp-${i}`, ts: new Date(Date.now() - i * 1000).toISOString(),
      episode: i, opponent: opps[i % 4], winner: win ? 'player' : 'enemy',
      reward: 0.3 + i * 0.01 + (win ? 0.1 : -0.1), shaping: 0.05,
      rollingWinrate100: Math.min(1, 0.5 + i * 0.01), entropy: Math.max(0.2, 1.6 - i * 0.02),
      policyLoss: Math.max(0.2, 0.9 - i * 0.02), valueLoss: Math.max(0.2, 0.8 - i * 0.015),
      evalScore: 0.4 + i * 0.01, evalDelta: 0.01, weightsVersion: 'v7.4-live-r1', elapsedMs: 12 + (i % 5),
    });
  }
  fs.writeFileSync(path.join(LP_DIR, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(LP_DIR, 'status.json'), JSON.stringify({
    running: true, totalGames: 25, winrate: 0.68, gamesPerSec: 3.2, updateMsAvg: 14.5, lastEval: 0.64,
    curve: [{ episode: 1, winrate: 0.5 }, { episode: 25, winrate: 0.68 }],
  }), 'utf8');
  fs.writeFileSync(path.join(LP_DIR, 'curve.json'), JSON.stringify({ entries: [{ episode: 1, eval: 0.4 }, { episode: 25, eval: 0.65 }] }), 'utf8');
  fs.writeFileSync(path.join(LP_DIR, 'ablation.json'), JSON.stringify({
    summary: '消融：去除策略熵正则后胜率回落、探索多样性下降。',
    cards: [
      { name: '熵正则', winrate: 0.66, games: 25, delta: 0.04, note: '保持探索' },
      { name: '价值回填', winrate: 0.61, games: 25, delta: -0.02, note: '缺结果关联' },
    ],
  }), 'utf8');
  fs.writeFileSync(path.join(GPU_DIR, 'gpu-accel.json'), JSON.stringify({
    enabled: true, device: 'NVIDIA RTX 4060 Laptop', utilizationPct: 72, vramUsedMb: 5120, vramTotalMb: 8192, note: 'CUDA 在线采样',
  }), 'utf8');
}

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

async function getTarget(debugPort) {
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error('CDP target 未就绪');
}

async function shoot({ width, height, out, debugPort }) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kamidai-lp-shot-'));
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
  const result = { width, height, scrollW: 0, innerW: width, overflow: false, rows: 0, raRows: 0, gpu: '', dual: false };
  try {
    const target = await getTarget(debugPort);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const i = ++id; pending.set(i, { resolve, reject });
      ws.send(JSON.stringify({ id: i, method, params }));
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await send('Page.navigate', { url: `${BASE}/` });
    await sleep(600);

    // 切到进步追踪
    await send('Runtime.evaluate', { expression: `document.getElementById('tabProgress').click()` });

    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < 8000) {
      const r = await send('Runtime.evaluate', { expression: `(() => ({
        visible: !document.getElementById('progressPane')?.hidden,
        rows: document.querySelectorAll('#lpEvents .lp-row').length,
        raRows: document.querySelectorAll('#lpReanalysis .ra-row').length,
        gpu: document.getElementById('lpGpuBadge')?.textContent,
        dual: document.querySelectorAll('#lpDual .dual-row').length,
      }))()`, returnByValue: true });
      const v = r.result?.value || {};
      result.rows = v.rows; result.raRows = v.raRows; result.gpu = v.gpu || ''; result.dual = !!v.dual;
      if (v.visible && v.rows > 0 && v.raRows > 0) { ready = true; break; }
      await sleep(250);
    }

    const overflow = await send('Runtime.evaluate', { expression: `(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }))()`, returnByValue: true });
    const ov = overflow.result?.value || {};
    result.scrollW = ov.scrollW; result.innerW = ov.innerW; result.overflow = !!ov.overflow;
    console.log(`[live-policy-shot] ready=${ready} viewport=${width}x${height}`, JSON.stringify(ov));

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log(`[live-policy-shot] 已保存 ${out}`);
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    edge.kill();
    await sleep(400);
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(400); }
    }
  }
  return result;
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  writeFixtures();

  const server = spawn(process.execPath, [
    path.join(ROOT, 'scripts', 'monitor-server.mjs'),
    '--port', String(PORT),
    '--data-dir', TMP,
  ], {
    stdio: 'ignore',
    env: {
      ...process.env,
      KAMIDAI_LIVE_POLICY_DIR: LP_DIR,
      KAMIDAI_GPU_FILE: path.join(GPU_DIR, 'gpu-accel.json'),
      // reanalysis 默认读真实 training/v74/reanalysis
    },
  });

  const shots = [];
  try {
    const healthy = await waitHealthy();
    if (!healthy) throw new Error('测试服务未就绪');

    shots.push(await shoot({
      width: 1440, height: 900,
      out: path.join(ROOT, 'docs', 'shots', 'progress-live-desktop-1440x900.png'),
      debugPort: 9338,
    }));
    shots.push(await shoot({
      width: 390, height: 844,
      out: path.join(ROOT, 'docs', 'shots', 'progress-live-mobile-390x844.png'),
      debugPort: 9339,
    }));
  } finally {
    try { server.kill(); } catch { /* ignore */ }
    await sleep(300);
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  const summary = { generatedAt: new Date().toISOString(), shots };
  console.log('[live-policy-shot] ' + JSON.stringify(summary));
  const bad = shots.filter((s) => s.overflow);
  if (bad.length) { console.error(`存在横向溢出：${JSON.stringify(bad)}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
