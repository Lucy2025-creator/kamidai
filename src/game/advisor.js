// v3.5 AI advisor: choice rates (softmax over AI value estimates) for non-battle planning.
// Card values come from the KamiNet value-head balance report for the current 293-card pool.
// Map/event/relic values are transparent heuristics; Battle uses the real value head separately.
import { CARD_RATINGS } from './cardRatings.js';
import { CARD_MAP } from './cards.js';

export function cardAIValue(cardId, upgraded = false) {
  const r = CARD_RATINGS[cardId];
  if (!r) return { winRateDelta: 0, powerScore: 0, score: 0 };
  const w = (r.w || 0) + (upgraded ? 1.5 : 0);
  return { winRateDelta: w, powerScore: r.p || 0, score: w };
}

export function cardName(cardId) {
  return CARD_MAP[cardId]?.name || cardId || '未知卡牌';
}

/** Softmax over options' `score`; returns a new array with `choiceRate` (0..100 sum ≈ 100). */
export function withChoiceRates(options, temperature = 4) {
  const list = (options || []).map((o) => ({ ...o }));
  const live = list.filter((o) => !o.disabled && Number.isFinite(Number(o.score)));
  if (!live.length) return list.map((o) => ({ ...o, choiceRate: 0 }));
  const tmp = Math.max(0.1, Number(temperature) || 4);
  const max = Math.max(...live.map((o) => Number(o.score)));
  let sum = 0;
  for (const o of live) { o._w = Math.exp((Number(o.score) - max) / tmp); sum += o._w; }
  for (const o of list) {
    o.choiceRate = !o.disabled && Number.isFinite(o._w) && sum > 0 ? (100 * o._w) / sum : 0;
    delete o._w;
  }
  const top = list.filter((o) => !o.disabled).sort((a, b) => b.choiceRate - a.choiceRate)[0];
  for (const o of list) o.top = top ? top.key === o.key : false;
  return list;
}

/**
 * Card choices from rewards / discover / draft.
 * items: array of card IDs, or { cardId, upgraded, key?, label? }.
 */
export function analyzeCardChoices(items, { temperature = 4, valueLabel = '胜率影响' } = {}) {
  const opts = (items || []).map((it, i) => {
    const cardId = typeof it === 'string' ? it : it?.cardId;
    const upgraded = typeof it === 'object' && !!it?.upgraded;
    const v = cardAIValue(cardId, upgraded);
    return {
      key: (typeof it === 'object' && it?.key) || `${cardId}:${i}`,
      cardId, upgraded,
      label: (typeof it === 'object' && it?.label) || `${cardName(cardId)}${upgraded ? '+' : ''}`,
      winRateDelta: v.winRateDelta, powerScore: v.powerScore, score: v.score, valueLabel,
    };
  });
  return withChoiceRates(opts, temperature);
}

/** Relic choices: transparent heuristic value based on text/rarity (relics have no value-head report yet). */
export function analyzeRelicChoices(relics, { temperature = 2.4 } = {}) {
  const opts = (relics || []).map((r, i) => ({
    key: r?.id || `relic:${i}`, label: r?.name || '遗物',
    score: 3.2 + (String(r?.tier || r?.rarity || '').length ? 0.2 : 0) + (String(r?.desc || '').length > 45 ? 0.7 : 0),
    valueLabel: 'AI 评估',
  }));
  return withChoiceRates(opts, temperature);
}

/** Map node choice utilities. Melee/HP/jade-aware heuristics, not a battle value-head evaluation. */
export function analyzeNodeChoices(nodes, run, { temperature = 2.2 } = {}) {
  const hpRatio = run ? Math.max(0, Math.min(1, (run.hp || 1) / Math.max(1, run.maxHp || 1))) : 0.7;
  const jade = Number(run?.jade || 0);
  const base = { battle: 3.2, elite: 3.0, event: 3.8, shop: 3.0, rest: hpRatio < 0.5 ? 4.8 : 2.8, boss: 4.0, start: 0 };
  const opts = (nodes || []).map((n, i) => {
    let score = base[n?.type] ?? 3.0;
    if (n?.type === 'rest' && hpRatio < 0.4) score += 1.1;
    if (n?.type === 'shop') score += jade > 120 ? 0.5 : -0.3;
    if (n?.type === 'elite' && hpRatio < 0.5) score -= 1.0;
    if (n?.type === 'event' && hpRatio < 0.35) score += 0.3;
    return { key: n?.id || `node:${i}`, label: n?.name || n?.type || '节点', nextType: n?.type, score, valueLabel: 'AI 评分' };
  });
  return withChoiceRates(opts, temperature);
}

/** Event options: caller supplies semantic scores (expected value estimates in percentage-like units). */
export function analyzeEventChoices(options, { temperature = 2.0 } = {}) {
  return withChoiceRates((options || []).map((o, i) => ({
    key: o.key || o.id || `opt:${i}`, label: o.label || o.text || '选项', score: Number(o.score) || 0,
    winRateDelta: o.winRateDelta != null ? o.winRateDelta : null, valueLabel: o.valueLabel || 'AI 评估',
  })), temperature);
}
