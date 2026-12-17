// KAMIDAI potions — pure static data + battle-effect helpers shared by UI, store and Node tests.
//
// Battle integration contract (see report / store.tsx):
//   validatePotionUse(state, sideName, potionId) -> { ok, error? }   (read-only pre-check; planning phase only)
//   applyPotion(state, sideName, potionId, events?) -> { ok, potionId, name, side, summary } | { ok:false, error }
// applyPotion mutates only `state.sides[sideName]` (+ optional event log array), never throws, and returns an
// explicit error string when the potion cannot be used right now (full HP, full energy, full hand, no units …).
// The potion bag lives on the campaign run (`run.potions`, array of potion ids, capacity 3).
import { drawCards, healLeader, updateWinner } from './engine.js';

export const POTION_CAPACITY = 3;

export const POTION_RARITIES = [
  { idx: 0, name: '普通', color: '#cfd6e4' },
  { idx: 1, name: '稀有', color: '#6fd5ff' },
  { idx: 2, name: '史诗', color: '#d9a0ff' },
];

export const POTIONS = {
  heal: {
    id: 'heal', name: '治疗药', glyph: '愈', rarity: 0, color: '#7de0c5',
    desc: '恢复主将 12 点生命（不超过生命上限）。行囊中也可直接使用。',
    battleDesc: '恢复主将 12 点生命（不超过生命上限）；主将生命已满时无法使用。',
    outOfBattle: { heal: 12, label: '恢复主将 12 点生命' },
    heal: 12,
  },
  shield: {
    id: 'shield', name: '护盾药', glyph: '盾', rarity: 0, color: '#8fd8ff',
    desc: '主将获得 10 点护盾，所有友方单位各获得 4 点护盾。',
    battleDesc: '主将获得 10 点护盾，所有友方单位各获得 4 点护盾。',
    leaderShield: 10, unitShield: 4,
  },
  swift: {
    id: 'swift', name: '迅捷药', glyph: '迅', rarity: 1, color: '#ffd27a',
    desc: '立即抽 2 张牌（手牌上限 10，牌库抽空会受到疲劳伤害）。',
    battleDesc: '立即抽 2 张牌（手牌上限 10）；手牌已满时无法使用。',
    draw: 2,
  },
  energy: {
    id: 'energy', name: '能量药', glyph: '能', rarity: 1, color: '#ff9f5c',
    desc: '本回合立即获得 2 点能量（不超过能量上限）。',
    battleDesc: '本回合立即获得 2 点能量（不超过能量上限）；能量已满时无法使用。',
    energy: 2,
  },
  strength: {
    id: 'strength', name: '力量药', glyph: '力', rarity: 1, color: '#ff8f7a',
    desc: '所有友方单位获得 +1 攻击与 +1 生命（本场战斗）。',
    battleDesc: '所有友方单位获得 +1/+1；场上没有友方单位时无法使用。',
    atk: 1, hp: 1,
  },
  cleanse: {
    id: 'cleanse', name: '净化药', glyph: '净', rarity: 2, color: '#d9a0ff',
    desc: '移除主将与所有友方单位的负面状态（易伤、虚弱、霜冻、灼烧、中毒），并恢复主将 5 点生命。',
    battleDesc: '净化主将与友方单位的全部负面状态，并恢复主将 5 点生命。',
    heal: 5,
  },
};
export const POTION_LIST = Object.values(POTIONS);
export const POTION_IDS = POTION_LIST.map((p) => p.id);
const POTION_WEIGHTS = [1, 0.7, 0.4];
const STATUS_KEYS = ['vuln', 'weak', 'frost', 'burn', 'poison'];

export function potionById(id) { return POTIONS[id] || null; }
export function potionRarity(rarity) { return POTION_RARITIES[rarity] || POTION_RARITIES[0]; }

/** Normalize any stored potion bag (string list, [{id,count}], or {id:count} map) into a legal id array. */
export function normalizePotions(raw) {
  const out = [];
  const push = (id, n = 1) => {
    if (typeof id !== 'string' || !POTIONS[id]) return;
    for (let i = 0; i < n && out.length < POTION_CAPACITY; i++) out.push(id);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') push(item, 1);
      else if (item && typeof item === 'object') push(item.id || item.potionId, Math.max(1, Math.floor(Number(item.count) || 1)));
    }
  } else if (raw && typeof raw === 'object') {
    for (const [id, n] of Object.entries(raw)) push(id, Math.max(0, Math.floor(Number(n) || 0)));
  }
  return out;
}

/** Ensure `run.potions` exists and is a legal bag (mutates the run, returns it). */
export function normalizeRunPotions(run) {
  if (!run || typeof run !== 'object') return run;
  run.potions = normalizePotions(run.potions);
  return run;
}

/** Add potions to a run bag, respecting capacity. Mutates `run.potions`. */
export function addPotionToRun(run, potionId, count = 1) {
  if (!run || typeof run !== 'object') return { ok: false, added: 0, error: '没有进行中的远征' };
  if (!POTIONS[potionId]) return { ok: false, added: 0, error: '未知药品' };
  const bag = normalizePotions(run.potions);
  run.potions = bag;
  if (bag.length >= POTION_CAPACITY) return { ok: false, added: 0, full: true, error: '药品背包已满' };
  let added = 0;
  const want = Math.max(1, Math.floor(Number(count) || 1));
  for (let i = 0; i < want && run.potions.length < POTION_CAPACITY; i++) { run.potions.push(potionId); added += 1; }
  return { ok: added > 0, added, full: run.potions.length >= POTION_CAPACITY, ...(added ? {} : { error: '药品背包已满' }) };
}

/** Remove one copy of a potion from a run bag. Mutates `run.potions`. */
export function consumePotionFromRun(run, potionId) {
  if (!run || typeof run !== 'object') return { ok: false, error: '没有进行中的远征' };
  if (!Array.isArray(run.potions)) return { ok: false, error: '背包中没有该药品' };
  const idx = run.potions.indexOf(potionId);
  if (idx < 0) return { ok: false, error: '背包中没有该药品' };
  run.potions.splice(idx, 1);
  return { ok: true };
}

/** Count owned potions by id for UI lists. */
export function potionCounts(potions) {
  const counts = {};
  for (const id of normalizePotions(potions)) counts[id] = (counts[id] || 0) + 1;
  return counts;
}

/** Weighted random potion (rarity-weighted). `rng` is an optional seeded function; `opts.filter` narrows the pool. */
export function randomPotion(rng = Math.random, opts = {}) {
  const r = typeof rng === 'function' ? rng : Math.random;
  const filter = typeof opts === 'function' ? opts : opts?.filter;
  const pool = POTION_LIST.filter((p) => !filter || filter(p));
  if (!pool.length) return null;
  const weights = pool.map((p) => POTION_WEIGHTS[p.rarity] || 0.5);
  let roll = r() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) { roll -= weights[i]; if (roll <= 0) return pool[i]; }
  return pool[pool.length - 1];
}

function energyCap(side) { return Math.max(0, 10 + (Number(side?.energyMaxMod) || 0)); }
function activeUnits(side) {
  const out = [];
  const board = side?.board || [];
  for (let slot = 0; slot < board.length; slot++) { const u = board[slot]; if (u && u.hp > 0) out.push({ slot, unit: u }); }
  return out;
}
function hasDebuff(side, units) {
  if (STATUS_KEYS.some((k) => (side.status?.[k] || 0) > 0)) return true;
  return units.some(({ unit }) => STATUS_KEYS.some((k) => (unit.status?.[k] || 0) > 0));
}

/** Read-only check: can `potionId` be used by `sideName` right now? Returns { ok, error? }. */
export function validatePotionUse(state, sideName, potionId) {
  if (!POTIONS[potionId]) return { ok: false, error: '未知药品' };
  if (!state || !state.sides || !state.sides[sideName]) return { ok: false, error: '战场状态无效' };
  if (state.winner) return { ok: false, error: '战斗已结束' };
  if (state.phase !== 'planning') return { ok: false, error: '只能在规划阶段使用药品' };
  const side = state.sides[sideName];
  if (!side || (Number(side.hp) || 0) <= 0) return { ok: false, error: '主将已倒下，无法使用药品' };
  const units = activeUnits(side);
  switch (potionId) {
    case 'heal':
      if (side.hp >= side.maxHp) return { ok: false, error: '主将生命已满' };
      break;
    case 'shield':
      break;
    case 'energy':
      if (side.energy >= energyCap(side)) return { ok: false, error: '能量已达上限' };
      break;
    case 'swift':
      if ((side.hand?.length || 0) >= 10) return { ok: false, error: '手牌已满，无法抽牌' };
      break;
    case 'strength':
      if (!units.length) return { ok: false, error: '没有可强化的友方单位' };
      break;
    case 'cleanse':
      if (!hasDebuff(side, units) && side.hp >= side.maxHp) return { ok: false, error: '没有需要净化的负面状态' };
      break;
    default:
      return { ok: false, error: '未知药品' };
  }
  return { ok: true };
}
export function canUsePotion(state, sideName, potionId) { return validatePotionUse(state, sideName, potionId).ok; }

/**
 * Apply a potion to `sideName` in a battle state during the planning phase.
 * Mutates the state only on success; returns { ok:true, potionId, name, side, summary, events }.
 * `events` is an optional log array (engine event shape) for the battle screen's FX/log pipeline.
 */
export function applyPotion(state, sideName, potionId, events = null) {
  const check = validatePotionUse(state, sideName, potionId);
  if (!check.ok) return { ok: false, error: check.error, potionId };
  const potion = POTIONS[potionId];
  const side = state.sides[sideName];
  const evs = Array.isArray(events) ? events : [];
  if (!side.status) side.status = {};
  let summary = '';
  try {
    switch (potionId) {
      case 'heal': {
        const healed = healLeader(state, sideName, potion.heal || 12, evs, { reason: 'potion' });
        summary = `主将恢复 ${healed} 点生命`;
        break;
      }
      case 'shield': {
        const ls = potion.leaderShield || 10;
        side.shield = (side.shield || 0) + ls;
        evs.push({ type: 'shield', target: { side: sideName, leader: true }, amt: ls, shieldAfter: side.shield, reason: 'potion' });
        const us = potion.unitShield || 4;
        const hit = activeUnits(side);
        for (const { slot, unit } of hit) {
          unit.shield = (unit.shield || 0) + us;
          evs.push({ type: 'shield', target: { side: sideName, slot, uid: unit.uid }, amt: us, shieldAfter: unit.shield, reason: 'potion' });
        }
        summary = `主将获得 ${ls} 点护盾${hit.length ? `，${hit.length} 个单位各获得 ${us} 点护盾` : ''}`;
        break;
      }
      case 'energy': {
        const cap = energyCap(side);
        const before = Number(side.energy) || 0;
        side.energy = Math.min(cap, before + (potion.energy || 2));
        const gain = side.energy - before;
        evs.push({ type: 'energy', side: sideName, energyAfter: side.energy, amt: gain, reason: 'potion' });
        summary = `获得 ${gain} 点能量（当前 ${side.energy}）`;
        break;
      }
      case 'swift': {
        const before = side.hand?.length || 0;
        drawCards(state, sideName, potion.draw || 2, evs);
        const gained = (side.hand?.length || 0) - before;
        summary = gained > 0 ? `抽了 ${gained} 张牌` : '牌库已空，未能抽牌';
        break;
      }
      case 'strength': {
        const atk = potion.atk || 1; const hp = potion.hp || 1;
        const hit = activeUnits(side);
        for (const { slot, unit } of hit) {
          if (!unit.status) unit.status = {};
          unit.atk = Math.max(0, (Number(unit.atk) || 0) + atk);
          unit.maxHp = (Number(unit.maxHp) || unit.hp || 1) + hp;
          unit.hp = (Number(unit.hp) || 0) + hp;
          evs.push({ type: 'buff', target: { side: sideName, slot, uid: unit.uid }, atk, hp, atkAfter: unit.atk, hpAfter: unit.hp, maxHpAfter: unit.maxHp, reason: 'potion' });
        }
        summary = `${hit.length} 个友方单位获得 +${atk}/+${hp}`;
        break;
      }
      case 'cleanse': {
        let cleaned = 0;
        for (const k of STATUS_KEYS) { if ((side.status[k] || 0) > 0) cleaned += 1; side.status[k] = 0; }
        for (const { unit } of activeUnits(side)) {
          if (!unit.status) unit.status = {};
          for (const k of STATUS_KEYS) { if ((unit.status[k] || 0) > 0) cleaned += 1; unit.status[k] = 0; }
        }
        const healed = healLeader(state, sideName, potion.heal || 5, evs, { reason: 'potion' });
        summary = [cleaned ? '净化了全部负面状态' : '', healed ? `主将恢复 ${healed} 点生命` : ''].filter(Boolean).join('，') || '气息一清';
        break;
      }
      default:
        return { ok: false, error: '未知药品', potionId };
    }
    // Drawing from an empty deck deals fatigue damage; reflect a possible death immediately.
    updateWinner(state);
  } catch (e) {
    return { ok: false, error: '药品效果结算失败', potionId };
  }
  return { ok: true, potionId, name: potion.name, side: sideName, summary, events: evs };
}
