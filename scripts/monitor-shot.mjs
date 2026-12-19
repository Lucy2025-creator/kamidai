// KAMIDAI 监控面板截图脚本（CDP，零外部依赖；Node 22 全局 WebSocket/fetch）
// 用法：
//   node scripts/monitor-shot.mjs --width 1440 --height 900 --out docs/shots/monitor-desktop.png
//   node scripts/monitor-shot.mjs --width 390  --height 844 --out docs/shots/monitor-mobile.png
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const WIDTH = Number(arg('--width', 1440));
const HEIGHT = Number(arg('--height', 900));
const OUT = arg('--out', path.join(ROOT, 'docs', 'shots', 'monitor.png'));
const URL = arg('--url', 'http://127.0.0.1:5190/');
const DEBUG_PORT = Number(arg('--debug-port', 9333));
const WAIT_MS = Number(arg('--wait', 8000));
const REPLAY_STEP = arg('--replay-step', '-1'); // -1 直播末帧；>=0 回放指定步

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTarget() {
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error('CDP target 未就绪');
}

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kamidai-shot-'));

  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
  try {
    const target = await getTarget();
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
    await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: WIDTH < 500 });
    await send('Page.navigate', { url: URL });

    // 等待面板拿到真实数据（棋盘/手牌/指标任一渲染完成）
    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < WAIT_MS) {
      const r = await send('Runtime.evaluate', { expression: `(() => ({
        badge: document.getElementById('turnBadge')?.textContent || '',
        minions: document.querySelectorAll('.minion').length,
        hands: document.querySelectorAll('.hand-card').length,
        metrics: document.querySelectorAll('.metric').length,
        cand: document.querySelectorAll('.cand-row').length,
        intel: document.querySelectorAll('.intel-row').length,
      }))()`, returnByValue: true });
      const v = r.result?.value || {};
      if ((v.minions > 0 || v.hands > 0) && v.metrics > 0) { ready = true; break; }
      await sleep(250);
    }
    if (REPLAY_STEP !== '-1') {
      await send('Runtime.evaluate', { expression: `(() => { const m = document.getElementById('modeSwitch'); m.value='replay'; m.dispatchEvent(new Event('change')); })()`, awaitPromise: true });
      await sleep(600);
      const idx = Math.max(0, Number(REPLAY_STEP));
      await send('Runtime.evaluate', { expression: `(() => { const s = document.getElementById('replaySlider'); const n = Number(s.max)||0; s.value = Math.min(${idx}, n); s.dispatchEvent(new Event('input')); })()`, awaitPromise: true });
      await sleep(300);
    }
    const frame = await send('Runtime.evaluate', { expression: `(() => ({badge: document.getElementById('turnBadge')?.textContent||'', minions: document.querySelectorAll('.minion').length, hands: document.querySelectorAll('.hand-card').length, metrics: document.querySelectorAll('.metric').length}))()`, returnByValue: true });
    console.log(`[monitor-shot] ready=${ready} viewport=${WIDTH}x${HEIGHT}`, JSON.stringify(frame.result?.value));

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
    console.log(`[monitor-shot] 已保存 ${OUT}`);
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    edge.kill();
    await sleep(400);
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(400); }
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
