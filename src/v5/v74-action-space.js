// KAMIDAI v7.4 · 统一决策候选枚举层（v74-action-space）
//
// 职责：把引擎（engine.js）枚举的合法动作，与目前挂起/可触发的抉择类决策
// （mulligan / discover / choose / rewind / forge / trade / titan / magnetic /
//  dredge / hero attack / hero power / location / play / attack / end / concede /
//  activateOldGod）统一收敛为同一候选结构：
//
//   { id, type, sourceId, targetId, option, pos, label,
//     taskType, optionType, choiceKind, score, winrate, depth, latencyMs,
//     legal, reason, action }
//
// 说明：
//   · 本层只做枚举 + 轻量启发式初评分；winrate / 深度 / 耗时由 expert 评估层填充，
//     不在这里做 rollout（避免与 expert 循环依赖）。
//   · 引擎内自动择优的发现/探底/回溯等，若当前局面没有挂起选择（state.pendingChoice），
//     则以 legal:false + reason 记录“不可触发”，不伪造候选。
//   · 不修改引擎规则；纯只读枚举 + 候选结构映射。

import { enumerateActions } from './engine.js';
import { V5_CARDS } from './cards.js';

// SoloStone PlayerTaskType / ChoiceType 对齐的任务类型标签（与侧车/监督落盘口径一致）
export const TASK_TYPES = Object.freeze([
  'END_TURN', 'HERO_POWER', 'MINION_ATTACK', 'HERO_ATTACK', 'PLAY_CARD',
  'TRADE_CARD', 'PREPARE_CARD', 'ACTIVATE_LOCATION', 'ACTIVATE_OLD_GOD',
  'CONCEDE', 'CHOOSE', 'MULLIGAN', 'DISCOVER', 'REWIND', 'DREDGE',
]);

const CARD = (inst) => (inst && (V5_CARDS[inst.cardId] || V5_CARDS[(inst.cardId || '') + '+'])) || null;

/** 引擎动作 → SoloStone 任务类型标签 */
export function classifyTask(action) {
  if (!action) return 'CHOOSE';
  switch (action.type) {
    case 'end': return 'END_TURN';
    case 'heroPower': return 'HERO_POWER';
    case 'location': return 'ACTIVATE_LOCATION';
    case 'trade': return 'TRADE_CARD';
    case 'forge': return 'PREPARE_CARD';
    case 'attack': return action.attacker && action.attacker.type === 'hero' ? 'HERO_ATTACK' : 'MINION_ATTACK';
    case 'play': return 'PLAY_CARD';
    default: return 'CHOOSE';
  }
}

/** 引擎动作 → OptionType（PASS/END_TURN/POWER 对齐） */
function optionTypeOf(action) {
  if (!action) return 'POWER';
  if (action.type === 'end') return 'END_TURN';
  return 'POWER';
}

function cardLabel(inst) {
  const c = CARD(inst);
  if (!inst) return '';
  return c ? c.name : inst.name || inst.cardId || '';
}

/** 轻量启发式初评分（0~4 量级，仅用于候选排序；最终 winrate/score 以 expert 为准） */
function heuristicScore(state, side, action) {
  const p = state.players[side];
  switch (action.type) {
    case 'end': return 0.15;
    case 'heroPower': {
      const hp = CARD(p.heroPower);
      return 1.4 + (hp?.text ? Math.min(1.2, hp.text.length / 30) : 0);
    }
    case 'location': return 1.2;
    case 'trade': return -0.8;
    case 'forge': return 0.4;
    case 'attack': {
      const attacker = action.attacker && action.attacker.type === 'minion'
        ? p.board.find((u) => u.uid === action.attacker.uid) : null;
      const atk = attacker ? attacker.atk : (p.heroAtk || (p.weapon?.atk || 0));
      const onHero = action.target && action.target.type === 'hero';
      return 0.9 + atk * 0.3 + (onHero ? 0.8 : 0);
    }
    case 'play': {
      const inst = p.hand?.[action.handIndex];
      const c = CARD(inst);
      if (!c) return 0.5;
      let s = 1.0 + Math.min(1.5, Number(c.cost || 0) * 0.12);
      if (c.type === 'minion') s += (inst.atk || 0) * 0.25 + (inst.hp || 0) * 0.18;
      else if (c.type === 'weapon') s += (inst.atk || 0) * 0.4;
      else if (c.type === 'secret') s += 0.3;
      else if (c.type === 'hero') s += 0.4;
      else if (c.type === 'location') s += 0.25;
      if (action.target && action.target.type === 'hero') s += 0.3;
      return s;
    }
    default: return 0.5;
  }
}

function actionLabel(state, side, action) {
  const p = state.players[side];
  switch (action.type) {
    case 'end': return '结束回合';
    case 'heroPower': return `英雄技能：${cardLabel(p.heroPower)}`;
    case 'location': return `启动地标：${cardLabel(p.location)}`;
    case 'trade': return `交易：${cardLabel(p.hand?.[action.handIndex])}`;
    case 'forge': return `锻造：${cardLabel(p.hand?.[action.handIndex])}`;
    case 'attack': {
      const t = action.target;
      const tLabel = t?.type === 'hero' ? '敌方英雄' : (t?.type === 'minion' ? '随从' : '目标');
      return `攻击 ${tLabel}`;
    }
    case 'play': return `出牌：${cardLabel(p.hand?.[action.handIndex])}`;
    default: return '抉择';
  }
}

let __seq = 0;
function makeCandidate(state, side, action, extra = {}) {
  const taskType = extra.taskType || classifyTask(action);
  return {
    id: `${taskType}:${++__seq}`,
    type: action.type,
    sourceId: action.attacker?.uid ?? action.handIndex ?? null,
    targetId: action.target?.uid ?? null,
    option: action.option ?? extra.option ?? null,
    pos: action.pos ?? null,
    label: extra.label || actionLabel(state, side, action),
    taskType,
    optionType: extra.optionType || optionTypeOf(action),
    choiceKind: extra.choiceKind || null,
    score: extra.score ?? +heuristicScore(state, side, action).toFixed(3),
    winrate: extra.winrate ?? null,
    depth: extra.depth ?? 1,
    latencyMs: extra.latencyMs ?? 0,
    legal: extra.legal ?? true,
    reason: extra.reason || null,
    action,
  };
}

/** 扫描挂起选择（state.pendingChoice）：{ kind, options:[{id,label,cardId}] } */
function pendingChoice(state) {
  return state.pendingChoice || null;
}

/**
 * 枚举当前局面全部决策候选。
 * @param {object} state 引擎局面
 * @param {'player'|'enemy'} side
 * @param {object} opts
 * @param {boolean} [opts.mulligan=false] 起手阶段（逐张留/换决策）
 * @param {number} [opts.depth=1] 记录搜索深度（由评估层回填）
 * @returns {Array} 统一候选结构数组
 */
export function enumerateDecisionCandidates(state, side, opts = {}) {
  const candidates = [];
  const depth = opts.depth ?? 1;
  const p = state.players[side];
  if (!p) return candidates;

  // 1) 引擎合法动作（出牌/攻击/技能/地标/交易/锻造/结束回合）
  const engineActs = enumerateActions(state, side, { positions: true });
  for (const a of engineActs) {
    candidates.push(makeCandidate(state, side, a, { depth }));
  }

  // 2) 认输（始终作为合法兜底决策；不经过引擎动作枚举）
  candidates.push(makeCandidate(state, side, { type: 'concede' }, {
    taskType: 'CONCEDE', optionType: 'PASS', label: '认输', depth,
  }));

  // 3) 起手换牌（逐张保留 / 换回）
  if (opts.mulligan || state.mulliganPhase) {
    p.hand.forEach((inst, idx) => {
      candidates.push(makeCandidate(state, side, { type: 'mulligan', handIndex: idx }, {
        taskType: 'MULLIGAN', choiceKind: 'Mulligan', option: 'keep',
        label: `保留：${cardLabel(inst)}`, depth, score: 2,
      }));
      candidates.push(makeCandidate(state, side, { type: 'mulligan', handIndex: idx }, {
        taskType: 'MULLIGAN', choiceKind: 'Mulligan', option: 'swap',
        label: `换回：${cardLabel(inst)}`, depth, score: -0.5,
      }));
    });
  }

  // 4) 挂起抉择（发现/抉择/回溯/探底/上古之神/泰坦）
  const pc = pendingChoice(state);
  if (pc && Array.isArray(pc.options) && pc.options.length) {
    const kindMap = {
      discover: 'DISCOVER', choose: 'CHOOSE', rewind: 'REWIND',
      dredge: 'DREDGE', oldGod: 'ACTIVATE_OLD_GOD', titan: 'CHOOSE',
    };
    const taskType = kindMap[pc.kind] || 'CHOOSE';
    pc.options.forEach((opt, idx) => {
      candidates.push(makeCandidate(state, side, { type: pc.kind, option: idx }, {
        taskType, choiceKind: pc.kind, option: idx,
        label: opt.label || `选项 ${idx + 1}`, depth, score: 1,
      }));
    });
  } else {
    // 无挂起选择时，把当前不可触发的抉择类决策如实登记为 legal:false
    const nonTriggerable = nonTriggerableReasons(state, side);
    for (const nt of nonTriggerable) {
      candidates.push(makeCandidate(state, side, { type: nt.kind }, {
        taskType: nt.taskType, choiceKind: nt.kind, legal: false, reason: nt.reason,
        label: nt.label, depth, score: 0,
      }));
    }
  }

  return candidates;
}

/**
 * 当前局面不可触发的抉择类决策及原因（用于覆盖率核对，不产生合法候选）。
 */
export function nonTriggerableReasons(state, side) {
  const p = state.players[side];
  const reasons = [];
  const hasTitan = [...p.board, ...p.hand].some((u) => Array.isArray(u.titan) && u.titan.length > 0);
  const pc = pendingChoice(state);

  if (!pc || pc.kind !== 'discover') {
    reasons.push({ kind: 'discover', taskType: 'DISCOVER', label: '发现三选一',
      reason: '引擎内 discover 效果自动择优，当前无挂起候选；需 state.pendingChoice(kind=discover) 触发。' });
  }
  if (!pc || pc.kind !== 'rewind') {
    reasons.push({ kind: 'rewind', taskType: 'REWIND', label: '回溯选择',
      reason: '回溯效果在引擎内自动结算，当前无挂起实体选择。' });
  }
  if (!pc || pc.kind !== 'dredge') {
    reasons.push({ kind: 'dredge', taskType: 'DREDGE', label: '探底选择',
      reason: '引擎内 dredge 自动择优，当前无挂起候选。' });
  }
  if (!pc || pc.kind !== 'oldGod') {
    reasons.push({ kind: 'oldGod', taskType: 'ACTIVATE_OLD_GOD', label: '激活上古之神',
      reason: '无上古之神挂起激活事件；当前牌面/局面不可触发。' });
  }
  if (!hasTitan && (!pc || pc.kind !== 'titan')) {
    reasons.push({ kind: 'titan', taskType: 'CHOOSE', label: '泰坦三技能',
      reason: 'V5_CARDS 中 titan 卡组为 0 张，场上/手牌无泰坦，链路不可触发。' });
  }
  return reasons;
}

/** 候选是否为可触发（legal）决策 */
export function isLegal(candidate) {
  return !!candidate && candidate.legal !== false;
}
