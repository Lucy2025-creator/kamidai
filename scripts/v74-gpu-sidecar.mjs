// KAMIDAI v7.4 · GPU 攒批策略服务侧车（Node 客户端）
//
// 定位：在线管线（v74-live-core.mjs）在策略前向阶段可选地把推理旁路到 Python
// policy_server.py（ONNX Runtime DirectML EP，RTX 5080 Laptop GPU）；服务端在 tick 窗口内
// 攒批前向。侧车不可用/超时/报错时，调用方回退纯 JS MLP 前向（CPU fallback），状态显式标注。
//
// 契约（与 training/v74/gpu/policy_server.py、export_onnx_from_js.py 配套）：
//   请求 {op:"decide", id, features:[20], actionFeatures:[16][16], legalMask:[16]}
//   响应 {id, scores:[16], value, numActions, batchSize, provider, model}
//
// 启用方式：环境变量 V74_GPU_SIDECAR=1（默认关闭；DML EP 仅前向，训练反向仍在 JS 侧）。
// 隐藏信息合规：只传公开场面 + 己方手牌特征；不传 truth / 对手手牌 / 牌库顺序。

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const __dirname = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(__dirname, '..');

const PY = path.join(ROOT, '.tmp', 'ort-dml-venv', 'Scripts', 'python.exe');
const SERVER = path.join(ROOT, 'training', 'v74', 'gpu', 'policy_server.py');
const EXPORTER = path.join(ROOT, 'training', 'v74', 'gpu', 'export_onnx_from_js.py');
const MODEL_JSON = path.join(ROOT, 'training', 'v74', 'live-policy', 'model.json');
const ONNX = path.join(ROOT, '.tmp', 'onnx', 'v74-live.onnx');

export function detectGpuCapability() {
  const hasPy = fs.existsSync(PY);
  const hasServer = fs.existsSync(SERVER);
  const hasExporter = fs.existsSync(EXPORTER);
  const onnxExists = fs.existsSync(ONNX);
  const enabled = process.env.V74_GPU_SIDECAR === '1';
  const ready = hasPy && hasServer && hasExporter;

  let gpuName = null, gpuMemMiB = null, baselineUtil = null;
  try {
    const smi = spawnSync('nvidia-smi', ['--query-gpu=name,memory.total,utilization.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 5000 });
    const line = (smi.stdout || '').trim().split('\n')[0];
    if (line) {
      const [n, mem, util] = line.split(',').map((x) => x.trim());
      gpuName = n; gpuMemMiB = Number(mem) || null; baselineUtil = Number(util) || null;
    }
  } catch { /* 无 nvidia-smi 时留空 */ }

  let provider = null;
  if (ready) {
    try {
      const probe = spawnSync(PY, ['-c', 'import onnxruntime as o; print("|".join(o.get_available_providers()))'], { encoding: 'utf8', timeout: 8000 });
      const prov = (probe.stdout || '').trim();
      provider = prov.includes('DmlExecutionProvider') ? 'DmlExecutionProvider' : (prov || 'CPUExecutionProvider');
    } catch { provider = 'unknown'; }
  }

  return {
    ready,
    enabled,
    sidecarAvailable: ready && enabled,
    backend: ready ? (provider === 'DmlExecutionProvider' ? 'dml-onnx' : 'cpu-onnx') : 'pure-js-mlp',
    device: gpuName || 'cpu(js)',
    provider,
    onnxModel: onnxExists ? path.relative(ROOT, ONNX) : null,
    onnxStale: onnxExists && fs.existsSync(MODEL_JSON) && fs.statSync(MODEL_JSON).mtimeMs > fs.statSync(ONNX).mtimeMs,
    gpu: { name: gpuName, memoryTotalMiB: gpuMemMiB, baselineUtilizationGpuPct: baselineUtil },
    note: ready
      ? (enabled
        ? 'DML ONNX 侧车已启用；服务端 tick 攒批前向，训练反向仍在 JS 侧。'
        : 'DML ONNX 侧车就绪但未启用（V74_GPU_SIDECAR≠1）；当前 JS CPU 前向。')
      : '未探测到 DML venv / policy_server / ONNX 导出器；策略-价值网络在 JS 侧前向与反传。',
  };
}

/** 确保 ONNX 与当前 model.json 对齐；模型更新后由编排器周期性触发。 */
export function ensureOnnx(cap) {
  if (!cap.ready) return { ok: false, reason: 'sidecar-not-ready' };
  if (!fs.existsSync(MODEL_JSON)) return { ok: false, reason: 'model-json-missing' };
  const fresh = fs.existsSync(ONNX) && fs.statSync(ONNX).mtimeMs >= fs.statSync(MODEL_JSON).mtimeMs;
  if (fresh) return { ok: true, reused: true };
  const res = spawnSync(PY, [EXPORTER, '--model', MODEL_JSON, '--out', ONNX], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
  });
  if (res.status !== 0) return { ok: false, reason: 'exporter-failed', stderr: (res.stderr || res.stdout || '').slice(0, 300) };
  return { ok: true, exported: true };
}

export class GpuSidecar {
  constructor(cap) {
    this.cap = cap || detectGpuCapability();
    this.child = null;
    this.pending = new Map();
    this.failures = 0;
    this.lastError = null;
    this._seq = 0;
    this._buf = '';
  }

  start() {
    if (!this.cap.sidecarAvailable) return false;
    const onnx = ensureOnnx(this.cap);
    if (!onnx.ok) { this.lastError = onnx.reason; return false; }
    this.child = spawn(PY, [SERVER, '--provider', 'dml', '--batch-size', '64', '--tick-ms', '8', '--max-queue', '512', '--model', ONNX], {
      cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, TEMP: path.join(ROOT, '.tmp'), TMP: path.join(ROOT, '.tmp') },
    });
    this.child.stdout.on('data', (d) => this._onStdout(d));
    this.child.stderr.on('data', (d) => { this.lastError = (d.toString() || '').slice(0, 300); });
    this.child.on('close', () => { this._flushPending('sidecar-closed'); });
    this.child.on('error', (e) => { this.lastError = String(e?.message || e); this._flushPending('sidecar-error'); });

    // 握手 ping（响应无 id，按 ok 字段识别）
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      const timer = setTimeout(() => done(false), 3000);
      this._pingResolve = (msg) => { clearTimeout(timer); done(msg.ok === true); };
      try { this.child.stdin.write(JSON.stringify({ op: 'ping' }) + '\n'); }
      catch (e) { clearTimeout(timer); done(false); }
    });
  }

  _onStdout(d) {
    this._buf += d.toString();
    let nl;
    while ((nl = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, nl).trim();
      this._buf = this._buf.slice(nl + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      const p = msg.id != null ? this.pending.get(String(msg.id)) : null;
      if (p) { this.pending.delete(String(msg.id)); p.resolve(msg); }
      else if (this._pingResolve) { const r = this._pingResolve; this._pingResolve = null; r(msg); }
    }
  }

  _flushPending(reason) {
    for (const [, p] of this.pending) p.resolve({ errors: [reason] });
    this.pending.clear();
    if (this._pingResolve) { const r = this._pingResolve; this._pingResolve = null; r({ ok: false }); }
  }

  _request(payload, timeoutMs = 600) {
    return new Promise((resolve, reject) => {
      const id = `req-${++this._seq}`;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('sidecar-timeout')); }, timeoutMs);
      this.pending.set(id, {
        resolve: (msg) => { clearTimeout(timer); resolve(msg); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try { this.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n'); }
      catch (e) { this.pending.delete(id); clearTimeout(timer); reject(e); }
    });
  }

  /** 前向：feat[20]、afs[16][16]、mask[16]；返回 scores/value/provider。失败抛错由调用方回退。 */
  async decide(feat, afs, mask) {
    if (!this.child) throw new Error('sidecar-not-started');
    const resp = await this._request({ op: 'decide', features: feat, actionFeatures: afs, legalMask: mask }, 600);
    if (resp.errors && resp.errors.length) throw new Error(resp.errors.join(','));
    return {
      scores: resp.scores || [],
      value: typeof resp.value === 'number' ? resp.value : null,
      provider: resp.provider || this.cap.provider,
      model: resp.model || this.cap.onnxModel,
      batchSize: resp.batchSize || 1,
    };
  }

  status() {
    return {
      available: this.cap.sidecarAvailable,
      started: this.child != null,
      enabled: this.cap.enabled,
      backend: this.cap.backend,
      device: this.cap.device,
      provider: this.cap.provider,
      onnxModel: this.cap.onnxModel,
      gpu: this.cap.gpu,
      failures: this.failures,
      lastError: this.lastError,
      note: this.cap.note,
    };
  }

  close() {
    try { this.child?.stdin?.end(); } catch { /* 忽略 */ }
    try { this.child?.kill(); } catch { /* 忽略 */ }
    this.child = null;
  }
}
