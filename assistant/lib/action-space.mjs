// KAMIDAI v7.4 · 动作空间适配（动态接入统一动作枚举模块，缺省回退本面板实现）
//
// 若 src/v5/v74-action-space.js 就绪并导出 enumerateDecisionCandidates，
// 则把识别状态包装成引擎局面（players.player / players.enemy）后枚举候选，
// 保留标准化字段 id/type/label/score/winrate/depth/latencyMs/legal/reason/taskType，
// 并映射为侧车可评分的动作形状；模块不存在 / 导出缺失 / 调用失败时回退本文件
// 自有的出牌 / 攻击 / 技能 / 结束回合推导。
//
// 合规: 只生成候选动作描述与评分；不触发任何输入、不操作游戏。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ACTION_SPACE_PATH = path.resolve(__dirname, '../../src/v5/v74-action-space.js');

let mod = null;
let loadError = null;
if (fs.existsSync(ACTION_SPACE_PATH)) {
  try {
    mod = await import(pathToFileURL(ACTION_SPACE_PATH).href);
  } catch (e) {
    loadError = e && e.message || String(e);
    mod = null;
  }
}

// 模块动作类型 → 侧车评分动作类型
const TYPE_MAP = {
  play: 'PLAY_CARD',
  attack: 'MINION_ATTACK',
  heroPower: 'HERO_POWER',
  end: 'END_TURN',
  location: 'ACTIVATE_LOCATION',
  trade: 'TRADE_CARD',
  forge: 'FORGE',
  mulligan: 'MULLIGAN',
  concede: 'CONCEDE',
  discover: 'DISCOVER',
  choose: 'CHOOSE',
  rewind: 'REWIND',
  dredge: 'DREDGE',
};

function ownActions(state) {
  const self = state.self || {};
  const foe = state.opponent || {};
  const acts = [];
  for (const c of self.hand || []) {
    acts.push({ type: 'PLAY_CARD', sourceId: c.cardId, sourceName: c.name || '手牌', targetId: null, targetName: null });
  }
  for (const u of self.board || []) {
    acts.push({ type: 'MINION_ATTACK', sourceId: u.cardId, sourceName: u.name || '随从', targetId: 'HERO_OPPONENT', targetName: '敌方英雄' });
    for (const f of foe.board || []) {
      acts.push({ type: 'MINION_ATTACK', sourceId: u.cardId, sourceName: u.name || '随从', targetId: f.cardId, targetName: f.name || '敌方随从' });
    }
  }
  acts.push({ type: 'HERO_POWER', sourceId: null, sourceName: '英雄技能', targetId: null, targetName: null });
  acts.push({ type: 'END_TURN', sourceId: null, sourceName: '结束回合', targetId: null, targetName: null });
  return acts;
}

function mapCandidate(a) {
  const moduleType = a.type || a.action?.type || 'UNKNOWN';
  return {
    id: a.id ?? null,
    type: TYPE_MAP[moduleType] || moduleType,
    moduleType,
    sourceId: a.sourceId ?? a.action?.attacker?.uid ?? a.action?.handIndex ?? null,
    sourceName: a.label ?? a.sourceName ?? a.name ?? null,
    targetId: a.targetId ?? a.action?.target?.uid ?? null,
    targetName: a.action?.target?.type === 'hero' ? '敌方英雄' : (a.action?.target?.type === 'minion' ? '敌方随从' : null),
    label: a.label ?? null,
    taskType: a.taskType ?? null,
    optionType: a.optionType ?? null,
    choiceKind: a.choiceKind ?? null,
    score: typeof a.score === 'number' ? a.score : null,
    winrate: typeof a.winrate === 'number' ? a.winrate : null,
    depth: typeof a.depth === 'number' ? a.depth : null,
    latencyMs: typeof a.latencyMs === 'number' ? a.latencyMs : null,
    legal: typeof a.legal === 'boolean' ? a.legal : true,
    reason: a.reason ?? null,
  };
}

export function deriveActions(state) {
  const base = ownActions(state);
  if (!mod) {
    return { actions: base, candidates: base, source: 'assistant-own-fallback', module: 'v74-action-space.js 未就绪', loadError };
  }
  const fn = mod.enumerateDecisionCandidates || mod.buildActions || mod.deriveActions || mod.listActions;
  if (typeof fn !== 'function') {
    return { actions: base, candidates: base, source: 'assistant-own-fallback', module: '导出函数缺失', loadError };
  }
  let ext = [];
  try {
    const engineState = {
      players: { player: state.self || {}, enemy: state.opponent || {} },
      pendingChoice: state.pendingChoice || null,
      mulliganPhase: !!state.mulliganPhase,
    };
    ext = fn(engineState, 'player', { depth: 1 }) || [];
  } catch (e) {
    loadError = e && e.message || String(e);
    ext = [];
  }
  const candidates = ext.map(mapCandidate);
  // 侧车评分动作：本面板推导的合法动作 + 模块判定合法的引擎动作；不可触发类别只进候选表。
  const legalExt = candidates.filter((c) => c.legal);
  return { actions: [...base, ...legalExt], candidates, source: 'v74-action-space+assistant', module: 'v74-action-space.js', loadError };
}
