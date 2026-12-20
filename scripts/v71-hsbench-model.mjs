// KAMIDAI v7.1 · HsBench / SoloStone 模型策略桥接（JSONL stdin/stdout 长驻子进程）
//
// 拓扑：C# HsBench.exe 为父进程，本脚本为长驻 Node 子进程；每步由 C# 写入一行请求，
// 本脚本回传一行决策（合法下标 + 决策明细）。引擎仍由 SoloStone 推进，本进程只做评分选择。
//
// 协议（纯 JSONL，每行一条消息；stdout 输出强制 ASCII 安全转义，避免 Windows 控制台 GBK 误解码）：
//   请求：{ id, gameId, step, turn, side:"player"|"opponent",
//           obs:{ self:{...公开场面+己方手牌}, opponent:{...仅公开场面与张数} },
//           legal:[{ type, sourceId, sourceName, targetId, targetName, chooseOne }] }
//   响应：{ id, index,
//           decision:{ chosen, candidates, score, winrate, depth, width, rollouts,
//                      elapsedMs, reason, weightsVersion, weights } }
//
// 隐藏信息合规：obs.opponent 只含手牌/牌库张数与公开场面；绝不枚举对手手牌/牌库内容、
// 不输出对手奥秘 cardId；牌池仅原版 11 职业。
//
// 权重形态兼容：
//   · 默认读取 src/v5/expert-weights.js（EXPERT_MODEL {bias,w} + EXPERT_META）；
//   · --weights <path>：.js 同上解析；.json 接受 {bias,w}、{vModel:{bias,w}}、
//     {finalVModel:{bias,w}}、{model:{bias,w}}；含 policyModel(mlp-2layer) 时一并解析。
//
// --policy-mode：
//   · vModel （默认）：仅 vModel 20 维逻辑回归分量；
//   · mlp ：policyModel MLP 价值头（20→24→1）真正前向参与评分；
//   · legacy16 ：v6.4 旧 16 维权重按原生 16 维特征前向（不补 0 进 20 维榜）。
//
// 复用：obsFeatures 来自 scripts/monitor-model.mjs（不改动其现有导出/部署行为）；
// 卡牌解析来自 scripts/monitor-common.mjs。动作启发式与 monitor-model.scoreRequest 同口径，
// 在此本地镜像一份以便接入外部候选权重。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readExpertModel, resolveSsCardId, resolveCard, MAIN_ROOT } from './monitor-common.mjs';
import { obsFeatures } from './monitor-model.mjs';
import { cardRating } from '../src/v5/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.KAMIDAI_ROOT || MAIN_ROOT || path.resolve(__dirname, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

const WEIGHTS_PATH = arg('weights', null);
const POLICY_MODE = ['vModel', 'mlp', 'legacy16'].includes(arg('policy-mode', 'vModel'))
  ? arg('policy-mode', 'vModel')
  : 'vModel';

// ---------- 权重加载 ----------
function parseLiteralObject(text, key) {
  const re = new RegExp(`export const ${key}\\s*=\\s*`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length;
  if (text[i] !== '{') return null;
  let depth = 0, start = i;
  for (; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  const literal = text.slice(start, i);
  try { return new Function(`return (${literal});`)(); } catch { return null; }
}

function loadWeights() {
  if (!WEIGHTS_PATH) {
    // 默认：每次决策重读主仓库最新 expert-weights.js（与 monitor-model 行为一致）。
    return null;
  }
  const abs = path.isAbsolute(WEIGHTS_PATH) ? WEIGHTS_PATH : path.join(ROOT, WEIGHTS_PATH);
  const text = fs.readFileSync(abs, 'utf8');
  let model = null;
  let meta = null;
  if (abs.endsWith('.json')) {
    const j = JSON.parse(text);
    model = j.vModel || j.finalVModel || j.model || (j.bias != null && j.w ? j : null);
    // 解析 policyModel MLP（arch=mlp-2layer，含 value/policy 分支），供 mlp 模式真正前向。
    const rawPm = j.policyModel || null;
    const mlp = rawPm && rawPm.arch === 'mlp-2layer' && rawPm.value && rawPm.policy ? rawPm : null;
    meta = j;
    return {
      model,
      mlp,
      meta,
      source: abs,
      weightsVersion: j.version || j.tag || path.basename(abs),
      metaView: {
        available: !!model,
        version: j.version || j.tag || path.basename(abs),
        trainedAt: j.trainedAt || null,
        tag: j.tag || null,
        generations: j.generations ?? null,
        games: j.games ?? null,
        samples: j.samples ?? null,
        finalLogloss: j.finalLogloss ?? null,
        policyModel: mlp ? { arch: mlp.arch, stateDim: mlp.stateDim, actionDim: mlp.actionDim, hidden: mlp.hidden } : null,
      },
    };
  }
  model = parseLiteralObject(text, 'EXPERT_MODEL');
  meta = parseLiteralObject(text, 'EXPERT_META');
  return {
    model,
    meta,
    source: abs,
    weightsVersion: meta?.version || 'unknown',
    metaView: meta ? {
      available: true,
      version: meta.version || 'unknown',
      trainedAt: meta.trainedAt || null,
      tag: meta.tag || null,
      generations: meta.generations ?? null,
      games: meta.games ?? null,
      samples: meta.samples ?? null,
      finalLogloss: meta.finalLogloss ?? null,
    } : { available: false },
  };
}

const CACHED_WEIGHTS = WEIGHTS_PATH ? loadWeights() : null;

function currentWeights() {
  if (CACHED_WEIGHTS) return CACHED_WEIGHTS;
  const fresh = readExpertModel();
  return fresh;
}

// ---------- 评分（与 monitor-model.scoreRequest 同口径） ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => 1 / (1 + Math.exp(-clamp(x, -30, 30)));

function positionLogit(weights, features) {
  const m = weights || {};
  const w = m.w || [];
  let z = Number(m.bias) || 0;
  for (let i = 0; i < features.length; i++) z += (Number(w[i]) || 0) * features[i];
  return z;
}

// MLP 价值头前向（20→24→1，与 src/v5/v71-model.js predictValue 同口径）。
function mlpValue(mlp, f) {
  const V = mlp.value;
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
  return sigmoid(V.b2 + dot(V.W2, h));
}

// 旧 16 维原生特征：obs 可复现的 16 项与 legacy v6.4 stateFeatures 对齐；
// SoloStone 观测不暴露己方牌表/overload，对应两项保持中性 0（与 20 维抽取器一致），
// 因此 legacy-16 单列展示，不与 20 维模型混排。
function legacy16Features(obs) {
  const f20 = obsFeatures(obs || {}, 'player');
  const f16 = f20.slice(0, 16);
  f16[11] = 0; // overload：观测未暴露
  f16[12] = 0; // 己方牌表质量：观测不暴露牌表
  return f16;
}

// 局面胜率按策略模式分派：vModel 逻辑回归 / MLP 价值头 / legacy16 原生 16 维。
function positionWinrateFor(weights, obs) {
  const f = POLICY_MODE === 'legacy16' ? legacy16Features(obs) : obsFeatures(obs || {}, 'player');
  if (POLICY_MODE === 'mlp' && weights.mlp) return mlpValue(weights.mlp, f);
  return sigmoid(positionLogit(weights.model, f));
}

function actionHeuristic(a, obs) {
  const me = obs.self || {};
  const foe = obs.opponent || {};
  const type = (a.type || '').toUpperCase();
  const card = a.sourceId ? resolveCard(a.sourceId, {}) : null;

  if (type === 'END_TURN') return 0.15;
  if (type === 'HERO_POWER') return 1.55;
  if (type === 'ACTIVATE_LOCATION' || type === 'LOCATION') return 1.7;
  if (type === 'TRADE_CARD') return 0.5;
  if (type === 'CHOOSE') return 1.2;

  if (type === 'PLAY_CARD') {
    if (!card) return 1.0;
    const r = Number(cardRating(card.cardId || card.name, false)) || 2.2;
    if (card.type === 'minion') return 1.35 + Math.min(6, r * 0.34) + (card.atk || 0) * 0.32 + (card.hp || 0) * 0.22;
    if (card.type === 'weapon') return 1.2 + (card.atk || 0) * 0.55 + (card.hp || 0) * 0.3;
    if (card.type === 'location') return 1.6 + Math.min(4, r * 0.25);
    return 1.15 + Math.min(6, r * 0.36);
  }

  if (type === 'HERO_ATTACK' || type === 'MINION_ATTACK' || type === 'ATTACK') {
    const atk = a.sourceId ? Number((me.board || []).find((u) => u.id === a.sourceId)?.atk) || 0 : 0;
    const targetHero = (a.targetName || '').toLowerCase().includes('hero') || !a.targetId;
    if (targetHero) {
      const lethal = atk >= (foe.hp || 0);
      return 1.35 + atk * 0.45 + (lethal ? 30 : 0);
    }
    const target = (foe.board || []).find((u) => u.id === a.targetId);
    if (!target) return 1.0;
    const lethal = atk >= target.hp;
    const dies = target.atk >= (me.board || []).find((u) => u.id === a.sourceId)?.hp || 999;
    return 1.0 + atk * 0.28 + (lethal ? 1.65 : 0) - (dies ? 1.25 : 0) + (target.taunt ? 0.55 : 0) + (target.atk || 0) * 0.22;
  }
  return 1.0;
}

function reasonFor(features, winrate) {
  const [board, hp, , handQ, , , , , atkDiff, lowHp, , , , , , , lethal, , threat, width] = features;
  const bits = [];
  if (lethal >= 2.9) bits.push('已在斩杀线内，优先解对手英雄');
  else if (board > 0.6) bits.push('场面占优，优先巩固场攻');
  else if (hp > 0.6) bits.push('血量领先，按节奏出牌');
  else if (threat < -0.6) bits.push('对手场面威胁大，优先防守/解场');
  else if (handQ < -0.6) bits.push('手牌质量偏弱，保留费用优势');
  else if (atkDiff > 0.5) bits.push('场攻领先，可施压');
  else bits.push('按模型评分最高的合法动作执行');
  bits.push(`模型局面胜率 ${Math.round(winrate * 100)}%`);
  return bits.join('；');
}

function evaluateBatch(req) {
  const t0 = Date.now();
  const weights = currentWeights();
  const model = weights.model || {};
  const obsList = Array.isArray(req.obs) ? req.obs : [];
  const values = obsList.map((obs) => {
    const wr = positionWinrateFor(weights, obs);
    return Number(wr.toFixed(6));
  });
  return {
    id: req.id,
    phase: 'evaluate',
    values,
    decision: {
      width: obsList.length,
      depth: 1,
      rollouts: obsList.length,
      elapsedMs: Math.max(1, Date.now() - t0),
      weightsVersion: weights.weightsVersion,
      weights: weights.metaView,
    },
  };
}

function decide(req) {
  const t0 = Date.now();
  const weights = currentWeights();
  const acting = req.side === 'opponent' ? 'enemy' : 'player';
  const features = obsFeatures(req.obs || {}, acting);
  const positionWinrate = positionWinrateFor(weights, req.obs || {});
  const z = POLICY_MODE === 'mlp' && weights.mlp ? 0 : positionLogit(weights.model, features);

  const legal = Array.isArray(req.legal) && req.legal.length
    ? req.legal
    : [{ type: 'END_TURN', sourceId: null }];

  const candidates = legal.map((a, i) => {
    const heuristic = actionHeuristic(a, req.obs || {});
    const winrate = sigmoid(z + (heuristic - 1.5) * 0.3);
    const score = 0.5 * positionWinrate * 3 + 0.5 * heuristic;
    const typeLabel = {
      END_TURN: '结束回合', HERO_POWER: '英雄技能', CHOOSE: '起手换牌 / 抉择',
      HERO_ATTACK: '英雄攻击', MINION_ATTACK: '随从攻击', ATTACK: '攻击',
      ACTIVATE_LOCATION: '激活地标', LOCATION: '地标', TRADE_CARD: '交易卡牌',
    };
    const card = a.sourceId ? resolveCard(a.sourceId, {}) : null;
    return {
      index: i,
      action: a.type || 'END_TURN',
      cardId: card?.cardId || null,
      name: card?.name || a.sourceName || typeLabel[a.type] || a.type || '结束回合',
      target: a.targetName || a.targetId || null,
      score: Number(score.toFixed(4)),
      winrate: Number(winrate.toFixed(4)),
      heuristic: Number(heuristic.toFixed(4)),
      rollouts: 1,
    };
  });

  candidates.sort((x, y) => y.score - x.score);
  const chosen = candidates[0];
  const elapsedMs = Math.max(1, Date.now() - t0);

  return {
    id: req.id,
    index: chosen.index,
    decision: {
      chosen,
      candidates,
      score: chosen.score,
      winrate: chosen.winrate,
      depth: 1,
      width: candidates.length,
      rollouts: candidates.length,
      elapsedMs,
      reason: reasonFor(features, chosen.winrate),
      weightsVersion: weights.weightsVersion,
      weights: weights.metaView,
    },
  };
}

// ---------- JSONL 输入循环 ----------
function asciiJson(obj) {
  const s = JSON.stringify(obj);
  return s.replace(/[^\x20-\x7E]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      process.stdout.write(asciiJson({ id: null, index: 0, decision: { error: 'bad-request' } }) + '\n');
      continue;
    }
    try {
      const resp = req.phase === 'evaluate' ? evaluateBatch(req) : decide(req);
      process.stdout.write(asciiJson(resp) + '\n');
    } catch (err) {
      process.stdout.write(asciiJson({
        id: req.id, index: 0,
        decision: { error: String(err && err.message || err), elapsedMs: 0 },
      }) + '\n');
    }
  }
});

process.stdin.on('end', () => process.exit(0));
process.stderr.on('data', () => { /* 吞掉子进程内部告警，避免阻塞管道 */ });
