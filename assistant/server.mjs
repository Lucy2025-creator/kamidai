// KAMIDAI v7.4 · 只读辅助面板 · 本地服务（Node 内置 http，零外部依赖）
//
// 启动:
//   node assistant/server.mjs [--port 5195]
//   环境变量: KAMIDAI_ASSISTANT_PORT=5195
//
// 合规声明（面板与接口一致）:
//   仅用于本地练习 / 复盘分析；不用于排位；不点击、不注入、不改内存、不自动出牌；
//   只做屏幕捕获 + 视觉识别 + 公开信息推理。本服务不含任何鼠标/键盘/进程操作代码。
//
// 接口:
//   GET  /                 静态面板 public/
//   GET  /api/health       服务健康信息
//   GET  /api/state        当前识别状态（含置信度 / 手动修正标记）
//   POST /api/recognize    提交截图（base64 / 路径 / 目录 / 样例），返回识别状态
//   POST /api/advice       对当前状态推理：胜率/后验/动作/威胁/资源
//   GET  /api/weights      权重注册表 + 当前版本与训练信息
//   POST /api/weights/select  权重热切换 {id}
//   POST /api/correct      手动修正 JSON（深合并到当前状态）
//   GET  /api/demo         内置样例端到端演示（识别 + 推理），供测试 / 文档快照

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { analyze } from '../training/v73/sidecar/sidecar.mjs';
import { listWeights, getWeight, defaultWeightId } from './lib/weights.mjs';
import { recognize, SAMPLES } from './lib/recognize.mjs';
import { deriveActions } from './lib/action-space.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOT = path.resolve(__dirname, '..');

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const PORT = Number(process.env.KAMIDAI_ASSISTANT_PORT || argValue('--port', 5195));

// ---- 校准（只读；失败为 null，不影响主流程） ----
function loadCalibration() {
  const p = path.join(ROOT, 'training/v73/belief/calibration.json');
  try {
    if (!fs.existsSync(p)) return null;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { source: 'v73-belief-calibration', recognition: j.recognition || null, platt: j.platt || null,
      note: '后验识别校准；价值胜率头局级校准仍需训练集回测。' };
  } catch {
    return null;
  }
}
const CALIBRATION = loadCalibration();

// ---- 运行时状态 ----
const stateStore = {
  state: null,
  recognition: null,
  manualCorrection: false,
  updatedAt: null,
  weightId: defaultWeightId(),
};

function currentWeight() {
  return getWeight(stateStore.weightId) || getWeight(defaultWeightId());
}

function buildOpts() {
  const w = currentWeight();
  return {
    topK: 10,
    fullDeckSlots: 30,
    nEff: 20,
    timeoutMs: 250,
    model: w.model,
    modelMeta: { model: w.model, meta: w.meta, source: w.id },
    calibration: CALIBRATION,
  };
}

/** 状态 → sidecar 推理；公开信息闸门由 sidecar 负责。 */
function runAdvice(state) {
  const self = state.self || {};
  const foe = state.opponent || {};
  // 清洗识别占位空槽（null 条目），避免侧car 映射器读到 null.id
  const cleanArr = (arr) => (Array.isArray(arr) ? arr.filter((x) => x && typeof x === 'object') : []);
  self.hand = cleanArr(self.hand);
  self.board = cleanArr(self.board);
  foe.board = cleanArr(foe.board);
  // 识别未给出卡牌 ID 时补占位 ID，避免评分侧读到 null（不映射真实卡牌）。
  self.hand.forEach((c, i) => { if (!c.cardId) c.cardId = `hand-${i}`; });
  self.board.forEach((u, i) => { if (!u.cardId) u.cardId = `board-${i}`; });
  foe.board.forEach((u, i) => { if (!u.cardId) u.cardId = `foe-${i}`; });

  // 候选动作：优先动态接入 v74 统一动作空间模块；缺省回退本面板推导。
  const { actions: legalActions, candidates: actionCandidates, source: actionSource, module: actionModule } = deriveActions({ self, opponent: foe });

  const rawInput = {
    gameId: state.gameId || 'assistant-local',
    decisionIndex: state.decisionIndex ?? 0,
    turn: state.turn ?? 0,
    self,
    opponent: foe,
    legalActions,
  };
  const advice = analyze(rawInput, buildOpts());
  const w = currentWeight();
  advice.weights = {
    id: w.id,
    label: w.label,
    sourceFile: w.sourceFile,
    meta: w.meta,
    hotSwappable: true,
  };
  advice.actionSource = { source: actionSource, module: actionModule };
  advice.actionCandidates = actionCandidates;
  advice.assistant = {
    mode: 'read-only-practice-review',
    compliance: '仅本地练习/复盘分析；不用于排位；不点击/注入/改内存/自动出牌；仅屏幕捕获+视觉识别。',
    simulated: true,
  };
  // 缺数据动作类别：候选为 null，说明原因（不臆造评分）。
  advice.unsupported = [
    { type: 'DISCOVER', status: null, note: '发现框选项需 OCR/模板识别；当前未提供候选动作。' },
    { type: 'FORGE', status: null, note: '锻造状态需界面标定；当前无数据。' },
    { type: 'RETRACE', status: null, note: '回溯牌可用性需引擎状态；当前无数据。' },
    { type: 'MULLIGAN', status: null, note: '换牌阶段决策需开局观测；当前无数据。' },
  ];
  return advice;
}

// ---- HTTP 工具 ----
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 4 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try { resolve(JSON.parse(data)); } catch { resolve({ __invalid: true }); }
    });
    req.on('error', () => resolve({ __invalid: true }));
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };

function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

// ---- 路由 ----
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = url.pathname;

  try {
    if (req.method === 'GET' && p === '/api/health') {
      return sendJson(res, 200, { ok: true, port: PORT, time: new Date().toISOString(),
        compliance: '只读本地练习/复盘辅助；不操作游戏。' });
    }

    if (req.method === 'GET' && p === '/api/state') {
      return sendJson(res, 200, {
        state: stateStore.state,
        recognition: stateStore.recognition,
        manualCorrection: stateStore.manualCorrection,
        updatedAt: stateStore.updatedAt,
        weights: { id: stateStore.weightId },
      });
    }

    if (req.method === 'POST' && p === '/api/recognize') {
      const body = await readBody(req);
      if (body.__invalid) return sendJson(res, 400, { error: 'invalid-json' });
      const out = recognize(body);
      stateStore.state = out.state;
      stateStore.recognition = { confidence: out.confidence, fallback: out.fallback, warnings: out.warnings,
        recognizer: out.recognizer, imagePath: out.imagePath || null, schema: out.schema };
      stateStore.manualCorrection = false;
      stateStore.updatedAt = new Date().toISOString();
      return sendJson(res, 200, { state: out.state, recognition: stateStore.recognition });
    }

    if (req.method === 'POST' && p === '/api/advice') {
      const body = await readBody(req);
      let state = stateStore.state;
      if (body && body.state && typeof body.state === 'object') state = body.state;
      if (!state) return sendJson(res, 400, { error: 'no-state', note: '先提交截图识别，或在 body.state 提供状态。' });
      const advice = runAdvice(state);
      return sendJson(res, 200, advice);
    }

    if (req.method === 'GET' && p === '/api/weights') {
      return sendJson(res, 200, { current: stateStore.weightId, registry: listWeights(), samples: SAMPLES });
    }

    if (req.method === 'POST' && p === '/api/weights/select') {
      const body = await readBody(req);
      const w = getWeight(String(body.id || ''));
      if (!w) return sendJson(res, 400, { error: 'unknown-weight', available: listWeights().map((x) => x.id) });
      stateStore.weightId = w.id;
      return sendJson(res, 200, { current: w.id, descriptor: { id: w.id, label: w.label, meta: w.meta, sourceFile: w.sourceFile } });
    }

    if (req.method === 'POST' && p === '/api/correct') {
      const body = await readBody(req);
      if (body.__invalid) return sendJson(res, 400, { error: 'invalid-json' });
      if (!stateStore.state) return sendJson(res, 400, { error: 'no-state' });
      const corrections = body.corrections && typeof body.corrections === 'object' ? body.corrections : {};
      deepMerge(stateStore.state, corrections);
      stateStore.manualCorrection = true;
      stateStore.updatedAt = new Date().toISOString();
      stateStore.recognition = stateStore.recognition || {};
      stateStore.recognition.manualCorrection = true;
      return sendJson(res, 200, { state: stateStore.state, manualCorrection: true });
    }

    if (req.method === 'GET' && p === '/api/demo') {
      const out = recognize({ sample: SAMPLES[0] || 'board-trade.png' });
      stateStore.state = out.state;
      stateStore.recognition = { confidence: out.confidence, fallback: out.fallback, warnings: out.warnings,
        recognizer: out.recognizer, imagePath: out.imagePath || null };
      stateStore.manualCorrection = false;
      stateStore.updatedAt = new Date().toISOString();
      const advice = runAdvice(out.state);
      return sendJson(res, 200, { state: out.state, recognition: stateStore.recognition, advice });
    }

    if (req.method === 'GET') return serveStatic(res, p);
    return sendJson(res, 405, { error: 'method-not-allowed' });
  } catch (e) {
    return sendJson(res, 500, { error: 'internal', message: String(e && e.message || e) });
  }
});

function deepMerge(target, src) {
  for (const k of Object.keys(src)) {
    const sv = src[k];
    if (sv && typeof sv === 'object' && !Array.isArray(sv) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      deepMerge(target[k], sv);
    } else if (sv !== undefined) {
      target[k] = sv;
    }
  }
}

export function start(port = PORT) {
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  start(PORT).then(() => {
    process.stdout.write(`[assistant] 只读辅助面板已启动: http://127.0.0.1:${PORT}/\n`);
    process.stdout.write('[assistant] 合规: 仅本地练习/复盘分析；不点击/注入/改内存/自动出牌。\n');
  });
}
