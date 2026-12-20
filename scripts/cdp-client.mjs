// Minimal Chrome DevTools Protocol client (no external deps, uses Node 22+ global WebSocket/fetch).
import fs from 'node:fs';
export async function connectCDP(port = 9223) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  let target = list.find((t) => t.type === 'page');
  if (!target) throw new Error('no page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const errors = []; const logs = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      const srcUrl = d.url || d.stackTrace?.callFrames?.[0]?.url || '';
      if (/^(chrome-extension|edge-extension|moz-extension):/.test(srcUrl)) return; // browser extension noise, not page JS
      errors.push(d.exception?.description || d.text);
    }
    if (m.method === 'Runtime.consoleAPICalled') { const txt = m.params.args.map((a) => a.value ?? a.description ?? '').join(' '); if (m.params.type === 'error' || m.params.type === 'warning') logs.push(`[${m.params.type}] ${txt}`); else logs.push(`[${m.params.type}] ${txt}`); }
    if (m.method === 'Log.entryAdded') { const e = m.params.entry; if (e.level === 'error' || e.level === 'warning') logs.push(`[log:${e.level}] ${e.text}`); }
  });
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable');
  const api = {
    send, errors, logs,
    async viewport(w = 1680, h = 960, dpr = 1, mobile = false) { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile }); },
    async goto(url, waitMs = 2500) { await send('Page.navigate', { url }); await new Promise((r) => setTimeout(r, waitMs)); },
    async eval(expr, awaitPromise = true) { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true }); if (r.exceptionDetails) { errors.push(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return undefined; } return r.result?.value; },
    async wait(ms) { await new Promise((r) => setTimeout(r, ms)); },
    async screenshot(file, quality = 90) { const r = await send('Page.captureScreenshot', { format: 'jpeg', quality }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return file; },
    async click(selector) { return api.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'not found: ' + ${JSON.stringify(selector)}; el.click(); return 'clicked'; })()`); },
    async clickText(text, sel = 'button') { return api.eval(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})]; const el = els.find(e => (e.innerText || '').includes(${JSON.stringify(text)})); if (!el) return 'not found text: ' + ${JSON.stringify(text)}; el.click(); return 'clicked'; })()`); },
    async mouseMove(x, y) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); },
    async clickAt(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 40));
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    },
    async drag(x1, y1, x2, y2) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + (x2 - x1) * i / 10, y: y1 + (y2 - y1) * i / 10, buttons: 1 }); await new Promise((r) => setTimeout(r, 25)); }
      await new Promise((r) => setTimeout(r, 80));
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
    },
    async key(key) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: key === ' ' ? 32 : 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key }); },
    close() { try { ws.close(); } catch (e) {} },
  };
  return api;
}
