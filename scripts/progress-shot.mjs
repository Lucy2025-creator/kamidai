// KAMIDAI v7.3 · 进步追踪面板 CDP 截图脚本（零外部依赖；Node 22 全局 WebSocket/fetch）
// 用法：
//   node scripts/progress-shot.mjs --width 1440 --height 900 --out docs/shots/progress-desktop-1440x900.png
//   node scripts/progress-shot.mjs --width 390  --height 844 --out docs/shots/progress-mobile-390x844.png
// 独立 data-dir 5191；不触碰 5190，不停止 SoloStone。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const PORT = 5191;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = path.join(ROOT, 'monitor-data-progress-shot');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 精选池样例（旁路 JS 引擎对局；仅用于截图渲染，非 SoloStone 对局） ----------
function fixtures() {
  const mk = (n, meta) => ({
    meta,
    events: [
      { type: 'snapshot', turn: 1, snapshot: { players: { player: { hand: [], board: [] }, enemy: { hand: [], board: [] } } } },
      { type: 'decision', turn: 5, candidates: [{ action: 'attack', score: 0.72 }], depth: 2, width: 6, worlds: 3, elapsedMs: 38 },
    ],
  });
  return [
    mk(1, {
      id: `shot-p1-${Date.now()}`, playerHero: 'Grommash Hellscream', playerClass: 'warrior',
      enemyHero: 'Uther Lightbringer', enemyClass: 'paladin', deck: 'Control Warrior',
      opponentType: 'score', winner: 'player', turns: 12, steps: 48, tags: ['close-win', 'high-confidence'],
    }),
    mk(2, {
      id: `shot-p2-${Date.now()}`, playerHero: 'Jaina Proudmoore', playerClass: 'mage',
      enemyHero: 'Rexxar', enemyClass: 'hunter', deck: 'Combo Mage',
      opponentType: 'mcts', winner: 'player', turns: 16, steps: 62, tags: ['comeback'],
    }),
    mk(3, {
      id: `shot-e1-${Date.now()}`, playerHero: 'Thrall', playerClass: 'shaman',
      enemyHero: 'Garrosh Hellscream', enemyClass: 'warrior', deck: 'Mid Shaman',
      opponentType: 'greedy', winner: 'enemy', turns: 20, steps: 74, tags: ['long-game'],
    }),
  ];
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kamidai-progress-shot-'));
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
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

    // 默认页仍是精选回放
    await sleep(600);
    const defaultView = await send('Runtime.evaluate', { expression: `(() => ({
      showcaseVisible: !document.getElementById('showcasePane')?.hidden,
      cards: document.querySelectorAll('.sc-card').length,
    }))()`, returnByValue: true });
    console.log(`[progress-shot] 默认页`, JSON.stringify(defaultView.result?.value));

    // 切到进步追踪
    await send('Runtime.evaluate', { expression: `document.getElementById('tabProgress').click()` });

    // 等待进度分区渲染
    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < 8000) {
      const r = await send('Runtime.evaluate', { expression: `(() => ({
        visible: !document.getElementById('progressPane')?.hidden,
        version: document.getElementById('poVersion')?.textContent,
        phase: document.getElementById('poPhase')?.textContent,
        phases: document.querySelectorAll('#poPhases .phase').length,
        wrGames: document.getElementById('poWinrate')?.textContent,
        eloRows: document.querySelectorAll('#poElo .mini-row').length,
        beliefRows: document.querySelectorAll('#poBelief .mini-row').length,
        oppRows: document.querySelectorAll('#poOpponents .mini-row').length,
        milestones: document.querySelectorAll('#poMilestones .milestone').length,
      }))()`, returnByValue: true });
      const v = r.result?.value || {};
      if (v.visible && v.version !== '--' && v.phase !== '--') { ready = true; break; }
      await sleep(250);
    }

    const overflow = await send('Runtime.evaluate', { expression: `(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }))()`, returnByValue: true });
    console.log(`[progress-shot] ready=${ready} viewport=${width}x${height}`, JSON.stringify(overflow.result?.value));

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log(`[progress-shot] 已保存 ${out}`);
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    edge.kill();
    await sleep(400);
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(400); }
    }
  }
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });

  const server = spawn(process.execPath, [
    path.join(ROOT, 'scripts', 'monitor-server.mjs'),
    '--port', String(PORT),
    '--data-dir', TMP,
  ], { stdio: 'ignore' });

  try {
    const healthy = await waitHealthy();
    if (!healthy) throw new Error('测试服务未就绪');

    // 样例精选局入池（供滚动胜率/来源口径渲染）
    for (const fx of fixtures()) {
      const res = await fetch(`${BASE}/api/showcase/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fx),
      });
      const body = await res.json();
      console.log(`[progress-shot] ingest added=${body.added} size=${body.size}`);
    }

    await shoot({
      width: 1440, height: 900,
      out: path.join(ROOT, 'docs', 'shots', 'progress-desktop-1440x900.png'),
      debugPort: 9336,
    });
    await shoot({
      width: 390, height: 844,
      out: path.join(ROOT, 'docs', 'shots', 'progress-mobile-390x844.png'),
      debugPort: 9337,
    });
  } finally {
    try { server.kill(); } catch { /* ignore */ }
    await sleep(300);
    fs.rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
