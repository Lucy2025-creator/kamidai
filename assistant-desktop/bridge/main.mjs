// KAMIDAI 桌面助手 · Node 桥接（持久子进程，行分隔 JSON-RPC）
//
// 复用既有管线（只读加载，不回写训练产物）:
//   - assistant/lib/weights.mjs        权重注册表 + 热切换
//   - assistant/lib/action-space.mjs   v74 统一动作空间适配
//   - training/v73/sidecar/sidecar.mjs 公开信息推理（胜率/CI/后验/分布/威胁/斩杀线）
//   - src/v5/deck-code.js              炉石卡组代码解码
//   - recognition/recognize_desktop.py 离线视觉识别（无 OCR 依赖，色点/模板/连通域）
//
// 合规: 本进程不调用任何鼠标/键盘/消息注入，不读写进程内存，不自动出牌。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.KAMIDAI_ROOT || path.resolve(__dirname, '../..');

import { listWeights, getWeight, defaultWeightId } from '../../assistant/lib/weights.mjs';
import { deriveActions } from '../../assistant/lib/action-space.mjs';
import { analyze } from '../../training/v73/sidecar/sidecar.mjs';
import { decodeDeckCode, encodeDeckCode } from '../../src/v5/deck-code.js';
import { V5_CARDS } from '../../src/v5/cards.js';

const PYTHON = process.env.KAMIDAI_PYTHON || 'C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe';
const RECOGNIZE_PY = path.join(__dirname, '..', 'recognition', 'recognize_desktop.py');

// ---- 权重状态（热切换） ----
let weightId = defaultWeightId();

function currentWeight() {
  return getWeight(weightId) || getWeight(defaultWeightId());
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
  };
}

// 识别: 调用离线 Python 识别器；失败回退中性公开状态 + 低置信度。
function recognizeImage(imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) {
    return fallbackState(['截图路径不存在: ' + (imagePath || '(空)')], '未提供有效截图');
  }
  const res = spawnSync(PYTHON, [RECOGNIZE_PY, imagePath], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (res.error) return fallbackState(['Python 识别器不可用: ' + res.error.message], '识别器启动失败');
  const line = (res.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
  if (!line) return fallbackState(['识别器无输出: ' + (res.stderr || '').slice(0, 200)], '识别器无输出');
  try {
    const out = JSON.parse(line);
    if (out.error || out.fallback) {
      return fallbackState([...(out.warnings || [])], out.error || '识别器回退');
    }
    out.imagePath = path.relative(ROOT, imagePath);
    return out;
  } catch (e) {
    return fallbackState(['识别结果 JSON 解析失败: ' + e.message], '识别结果损坏');
  }
}

function fallbackState(warnings, reason) {
  return {
    state: {
      self: { hp: 30, armor: 0, mana: 0, hand: [], handCount: 0, deckCount: 30, board: [], secrets: [], weapon: null },
      opponent: { heroClass: null, hp: 30, armor: 0, mana: 0, handCount: 0, deckCount: 30, board: [], secrets: [], weapon: null, played: [] },
      meta: { fieldsParsed: {}, simulated: true, source: 'fallback', note: reason || '识别回退' },
    },
    confidence: 'low',
    fallback: true,
    warnings: [...warnings, reason || '进入低置信回退；请在面板手动修正 JSON。'],
    recognizer: { engine: 'none', layout: 'fallback' },
  };
}

// 状态 → sidecar 推理（公开信息闸门由 sidecar 负责）
function runAdvice(state) {
  const self = state.self || {};
  const foe = state.opponent || {};
  const cleanArr = (arr) => (Array.isArray(arr) ? arr.filter((x) => x && typeof x === 'object') : []);
  self.hand = cleanArr(self.hand);
  self.board = cleanArr(self.board);
  foe.board = cleanArr(foe.board);
  self.hand.forEach((c, i) => { if (!c.cardId) c.cardId = `hand-${i}`; });
  self.board.forEach((u, i) => { if (!u.cardId) u.cardId = `board-${i}`; });
  foe.board.forEach((u, i) => { if (!u.cardId) u.cardId = `foe-${i}`; });

  const { actions: legalActions, candidates: actionCandidates, source: actionSource, module: actionModule } =
    deriveActions({ self, opponent: foe });

  // 基础合法动作并入候选表（出牌/攻击/技能/结束回合），与模块枚举的抉择类候选同表展示
  const baseCandidates = legalActions.map((a) => ({
    id: null,
    type: a.type,
    moduleType: a.type,
    sourceId: a.sourceId,
    sourceName: a.sourceName,
    targetId: a.targetId,
    targetName: a.targetName,
    label: a.sourceName || a.type,
    taskType: a.type,
    optionType: null,
    choiceKind: null,
    score: null,
    winrate: null,
    depth: 1,
    latencyMs: 0,
    legal: true,
    reason: null,
  }));
  const mergedCandidates = [...baseCandidates, ...actionCandidates];

  // 全操作类型覆盖核对（与 v74 TASK_TYPES 对齐）
  const ALL_TASK_TYPES = [
    'END_TURN', 'HERO_POWER', 'MINION_ATTACK', 'HERO_ATTACK', 'PLAY_CARD',
    'TRADE_CARD', 'PREPARE_CARD', 'ACTIVATE_LOCATION', 'ACTIVATE_OLD_GOD',
    'CONCEDE', 'CHOOSE', 'MULLIGAN', 'DISCOVER', 'REWIND', 'DREDGE',
  ];
  // 未触发的操作类型也如实登记为 legal:false，候选表覆盖全部操作类型
  const NOTRIGGER_REASON = {
    MINION_ATTACK: '当前场面无可攻击随从',
    HERO_ATTACK: '当前无武器/英雄不可攻击',
    TRADE_CARD: '手牌无可交易牌',
    PREPARE_CARD: '手牌无可锻造牌',
    ACTIVATE_LOCATION: '场面无可启动地标',
    MULLIGAN: '非开局换牌阶段',
  };
  const NOTRIGGER_LABEL = {
    MINION_ATTACK: '随从攻击', HERO_ATTACK: '英雄攻击', TRADE_CARD: '交易',
    PREPARE_CARD: '锻造', ACTIVATE_LOCATION: '启动地标', MULLIGAN: '起手换牌',
  };
  const covered = new Set(mergedCandidates.map((c) => c.taskType || c.type));
  for (const t of ALL_TASK_TYPES) {
    if (!covered.has(t)) {
      mergedCandidates.push({
        id: null, type: t, moduleType: t, sourceId: null, sourceName: null,
        targetId: null, targetName: null, label: NOTRIGGER_LABEL[t] || t,
        taskType: t, optionType: null, choiceKind: null, score: null, winrate: null,
        depth: 1, latencyMs: 0, legal: false, reason: NOTRIGGER_REASON[t] || '当前局面未触发',
      });
    }
  }

  const actionCoverage = ALL_TASK_TYPES.map((t) => {
    const hits = mergedCandidates.filter((c) => (c.taskType || c.type) === t);
    return {
      type: t,
      present: hits.length > 0,
      legal: hits.some((h) => h.legal),
      candidateCount: hits.length,
      reason: hits.map((h) => h.reason).filter(Boolean).join('；') || null,
    };
  });

  const rawInput = {
    gameId: state.gameId || 'assistant-desktop',
    decisionIndex: state.decisionIndex ?? 0,
    turn: state.turn ?? 0,
    self,
    opponent: foe,
    legalActions,
  };
  const advice = analyze(rawInput, buildOpts());
  const w = currentWeight();
  advice.weights = {
    id: w.id, label: w.label, sourceFile: w.sourceFile, meta: w.meta, hotSwappable: true,
  };
  advice.actionSource = { source: actionSource, module: actionModule };
  advice.actionCandidates = mergedCandidates;
  advice.actionCoverage = actionCoverage;
  advice.assistant = {
    mode: 'read-only-practice-review',
    compliance: '仅本地练习/复盘分析；不用于排位；不点击/注入/改内存/自动出牌；仅屏幕捕获+视觉识别。',
    simulated: true,
  };
  advice.unsupported = [
    { type: 'DISCOVER', status: null, note: '发现框选项需 OCR/模板识别；当前未提供候选动作。' },
    { type: 'FORGE', status: null, note: '锻造状态需界面标定；当前无数据。' },
    { type: 'RETRACE', status: null, note: '回溯牌可用性需引擎状态；当前无数据。' },
    { type: 'MULLIGAN', status: null, note: '换牌阶段决策需开局观测；当前无数据。' },
  ];
  return advice;
}

// ---- JSON-RPC 分发 ----
const handlers = {
  weights() {
    return { current: weightId, registry: listWeights() };
  },
  weightsSelect(payload) {
    const w = getWeight(String(payload?.id || ''));
    if (!w) return { error: 'unknown-weight', available: listWeights().map((x) => x.id) };
    weightId = w.id;
    return { current: w.id, descriptor: { id: w.id, label: w.label, meta: w.meta, sourceFile: w.sourceFile } };
  },
  decodeDeck(payload) {
    const text = String(payload?.text || '');
    try {
      const deck = decodeDeckCode(text);
      return { ok: true, deck };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  },
  encodeDeck(payload) {
    const hero = String(payload?.hero || 'warrior');
    const cards = Array.isArray(payload?.cards) ? payload.cards : [];
    try {
      const deck = encodeDeckCode(hero, cards);
      return { ok: true, deck };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  },
  sampleCards() {
    // 本地卡池前 30 张（测试用；保证 1/2 张编码可回环）
    const ids = Object.keys(V5_CARDS).filter((id) => V5_CARDS[id] && !V5_CARDS[id].token).slice(0, 30);
    return { cards: ids };
  },
  recognize(payload) {
    return recognizeImage(String(payload?.imagePath || ''));
  },
  advice(payload) {
    let state;
    try {
      state = typeof payload?.stateJson === 'string' && payload.stateJson.trim()
        ? JSON.parse(payload.stateJson)
        : payload?.state;
    } catch {
      return { error: 'invalid-state-json' };
    }
    if (!state || typeof state !== 'object') return { error: 'no-state' };
    return runAdvice(state);
  },
};

function send(id, ok, body) {
  process.stdout.write(JSON.stringify({ id, ok, ...body }) + '\n');
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let req;
    try { req = JSON.parse(line); } catch { send(null, false, { error: 'invalid-json' }); continue; }
    const fn = handlers[req.cmd];
    try {
      const result = fn(req.payload || {});
      send(req.id, true, { result });
    } catch (e) {
      send(req.id, false, { error: String(e && e.message || e) });
    }
  }
});

process.stdin.on('end', () => process.exit(0));
console.error('[bridge] 桌面助手桥接已就绪（只读模式）');
