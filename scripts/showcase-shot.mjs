// KAMIDAI v7.3 · 精选回放面板 CDP 截图脚本（零外部依赖；Node 22 全局 WebSocket/fetch）
// 用法：
//   node scripts/showcase-shot.mjs --width 1440 --height 900 --out docs/shots/showcase-desktop-1440x900.png
//   node scripts/showcase-shot.mjs --width 390  --height 844 --out docs/shots/showcase-mobile-390x844.png --replay 1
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
const OUT = arg('--out', path.join(ROOT, 'docs', 'shots', 'showcase.png'));
const URL = arg('--url', 'http://127.0.0.1:5191/');
const DEBUG_PORT = Number(arg('--debug-port', 9335));
const WAIT_MS = Number(arg('--wait', 8000));
const REPLAY = arg('--replay', '0') === '1';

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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kamidai-sc-shot-'));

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

    // 等待精选卡片渲染
    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < WAIT_MS) {
      const r = await send('Runtime.evaluate', { expression: `(() => ({
        cards: document.querySelectorAll('.sc-card').length,
        toolbar: !!document.querySelector('.sc-toolbar'),
        replayHidden: document.getElementById('scReplay')?.hidden,
      }))()`, returnByValue: true });
      const v = r.result?.value || {};
      if (v.cards > 0) { ready = true; break; }
      await sleep(250);
    }

    if (REPLAY) {
      await send('Runtime.evaluate', { expression: `(() => { const c = document.querySelector('.sc-card'); if (c) c.click(); return !!c; })()`, awaitPromise: true });
      await sleep(900);
      // 跳到中盘一步，展示决策候选 / 后验 Top-K / 胜率曲线
      await send('Runtime.evaluate', { expression: `(() => { const s = document.getElementById('scSlider'); const n = Number(s.max) || 0; s.value = Math.max(2, Math.floor(n * 0.4)); s.dispatchEvent(new Event('input')); return n; })()`, awaitPromise: true });
      await sleep(400);
      const r2 = await send('Runtime.evaluate', { expression: `(() => ({
        replayVisible: !document.getElementById('scReplay')?.hidden,
        steps: Number(document.getElementById('scSlider')?.max || 0),
        minions: document.querySelectorAll('#scReplay .minion').length,
        hands: document.querySelectorAll('#scReplay .hand-card').length,
        cand: document.querySelectorAll('#scCandTable .cand-row').length,
        intel: document.querySelectorAll('#scIntelBox .intel-row').length,
        pred: document.querySelectorAll('#scFullDeck .sc-deck-chip').length,
        winPts: (() => { const c = document.getElementById('scWinrateChart'); return c ? 'canvas-ok' : 'none'; })(),
      }))()`, returnByValue: true });
      console.log(`[showcase-shot] replay view`, JSON.stringify(r2.result?.value));
    }

    // 横向溢出检查
    const overflow = await send('Runtime.evaluate', { expression: `(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }))()`, returnByValue: true });
    console.log(`[showcase-shot] ready=${ready} viewport=${WIDTH}x${HEIGHT}`, JSON.stringify(overflow.result?.value));

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
    console.log(`[showcase-shot] 已保存 ${OUT}`);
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
