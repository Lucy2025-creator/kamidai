// KAMIDAI 强度页截图脚本（CDP，零外部依赖）。
// 采集页面 JS 异常/控制台错误，检测横向溢出，再按视口全页截图。
// 用法：
//   node scripts/strength-shot.mjs --width 1440 --height 900 --out docs/shots/strength-desktop-1440x900.png
//   node scripts/strength-shot.mjs --width 390  --height 844 --out docs/shots/strength-mobile-390x844.png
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
const OUT = arg('--out', path.join(ROOT, 'docs', 'shots', 'strength.png'));
const URL = arg('--url', 'http://127.0.0.1:5190/strength');
const DEBUG_PORT = Number(arg('--debug-port', 9341));
const WAIT_MS = Number(arg('--wait', 9000));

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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kamidai-strength-shot-'));
  const errors = [];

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
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        errors.push('exception: ' + (d.exception?.description || d.text));
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        errors.push('console: ' + m.params.args.map((a) => a.value || a.description || '').join(' '));
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const i = ++id; pending.set(i, { resolve, reject });
      ws.send(JSON.stringify({ id: i, method, params }));
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: WIDTH < 500 });
    await send('Page.navigate', { url: URL });

    // 等待关键区块渲染完成。
    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < WAIT_MS) {
      const r = await send('Runtime.evaluate', { expression: `(() => ({
        eloRows: document.querySelectorAll('#eloTable tbody tr').length,
        matrixRows: document.querySelectorAll('#matrixBody tr').length,
        oppBlocks: document.querySelectorAll('#opponentBars .opp-block').length,
        hasChart: !!document.getElementById('evolutionChart'),
        limitItems: document.querySelectorAll('#limitationsList li').length,
      }))()`, returnByValue: true });
      const v = r.result?.value || {};
      if (v.eloRows > 0 && v.matrixRows > 0 && v.limitItems > 0) { ready = true; break; }
      await sleep(250);
    }

    const metrics = await send('Runtime.evaluate', { expression: `(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      scrollH: document.documentElement.scrollHeight,
      eloRows: document.querySelectorAll('#eloTable tbody tr').length,
      matrixRows: document.querySelectorAll('#matrixBody tr').length,
      oppBlocks: document.querySelectorAll('#opponentBars .opp-block').length,
      limitItems: document.querySelectorAll('#limitationsList li').length,
      soloFilled: document.getElementById('soloPanel')?.children.length || 0,
      deckFilled: document.getElementById('deckPanel')?.children.length || 0,
      offenders: [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.right > document.documentElement.clientWidth + 1 && r.width > 0; }).slice(0, 6).map((e) => e.tagName + '#' + e.id + '.' + String(e.className || '').slice(0, 40) + ':' + Math.round(e.getBoundingClientRect().right)),
    }))()`, returnByValue: true });
    const v = metrics.result?.value || {};
    const overflow = v.scrollW > v.clientW + 1;

    const frame = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(OUT, Buffer.from(frame.data, 'base64'));

    console.log(`[strength-shot] viewport=${WIDTH}x${HEIGHT} ready=${ready} overflow=${overflow}`);
    console.log(`[strength-shot] metrics=${JSON.stringify(v)}`);
    if (errors.length) {
      console.error('[strength-shot] JS 错误：');
      for (const e of errors) console.error('  - ' + e);
    } else {
      console.log('[strength-shot] 无 JS 异常 / 控制台错误');
    }
    console.log(`[strength-shot] 已保存 ${OUT}`);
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
