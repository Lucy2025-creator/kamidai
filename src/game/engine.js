// KAMIDAI combat engine — pure ESM, deterministic given state.rng, shared by UI, AI and training.
import { CARD_MAP, CARDS, KEYWORDS, STATUS_INFO, TRIBES } from './cards.js';

export { CARD_MAP, CARDS, KEYWORDS, STATUS_INFO, TRIBES };
export const SIDES = ['player', 'enemy'];
export const other = (s) => (s === 'player' ? 'enemy' : 'player');
// Three-line formation (still 5 slots for compatibility):
//   slots 0-1 = front line (2 columns), slot 2 = mid line (center), slots 3-4 = back line (2 columns).
export const BOARD_SLOTS = 5;
export const FRONT_SLOTS = [0, 1];
export const MID_SLOTS = [2];
export const BACK_SLOTS = [3, 4];
export const ROW_SLOTS = { front: FRONT_SLOTS, mid: MID_SLOTS, back: BACK_SLOTS };
export const ROW_ORDER = ['front', 'mid', 'back'];
export const ROW_LABEL = { front: '前排', mid: '中排', back: '后排' };
// Same-column tie-break coordinates: front/back occupy the left (0) and right (2) columns, mid is centre (1).
const SLOT_COLUMN = [0, 2, 1, 0, 2];
export const slotRow = (slot) => (slot <= 1 ? 'front' : slot === 2 ? 'mid' : 'back');
export const slotColumn = (slot) => SLOT_COLUMN[slot] ?? 0;
export const rowLabel = (slot) => ROW_LABEL[slotRow(slot)] || '前排';
export function slotLabel(slot) {
  const row = slotRow(slot);
  if (row === 'front') return `前排${slot + 1}`;
  if (row === 'back') return `后排${slot - 2}`;
  return '中排1';
}
export function unitRange(u) {
  if (u && u.range) return u.range;
  if (u && u.cost != null && !u.range) return 'melee';
  return 'melee';
}

// ---------------- unit roles (visual / UI classification derived from existing keywords + range) ----------------
// Five roles: guard (盾卫), swordsman (剑士), assassin (刺客), archer (弓手), caster (术士).
// They do not change combat rules; the AI/UI/3D stage use them for badges and piece variants.
export const UNIT_ROLES = {
  guard: { key: 'guard', name: '守卫', glyph: '盾', color: '#bfe1ff', desc: '拥有【守护】或【不屈】+【反伤】的前排铁壁，优先被敌人攻击。' },
  swordsman: { key: 'swordsman', name: '剑士', glyph: '剑', color: '#ffc08a', desc: '近战主力，按前排→中排→后排的顺序接战。' },
  assassin: { key: 'assassin', name: '刺客', glyph: '刺', color: '#c9adff', desc: '拥有【潜行】或【连击】的杀手，可越过前排威胁要害。' },
  archer: { key: 'archer', name: '弓手', glyph: '弓', color: '#9fe6c8', desc: '远程单位，优先射击敌方后排→中排→前排。' },
  caster: { key: 'caster', name: '术士', glyph: '术', color: '#9fe0ff', desc: '拥有【法术强度】或【雷击】的施法者，后排最安全。' },
};
export const UNIT_ROLE_LIST = ['guard', 'swordsman', 'assassin', 'archer', 'caster'];
export function unitRole(u) {
  if (!u) return 'swordsman';
  const kw = u.kw && typeof u.kw === 'object' && !Array.isArray(u.kw) ? u.kw : kwToMap(u.keywords || []);
  const has = (k) => kw[k] != null && kw[k] !== false && kw[k] !== 0;
  const range = u.range || 'melee';
  if (has('guard') || (has('ward') && has('thorns'))) return 'guard';
  if (has('stealth') || has('double')) return 'assassin';
  if (has('spellpower') || has('thunder')) return 'caster';
  if (range === 'ranged') return 'archer';
  return 'swordsman';
}
export function unitRoleInfo(u) {
  const role = unitRole(u);
  return UNIT_ROLES[role] || UNIT_ROLES.swordsman;
}
/** Preferred auto-placement for AI and quick play: ranged units hide in the back line, melee holders take the front. */
export function autoPlaceSlot(state, sideName, variant) {
  const board = state.sides[sideName].board;
  const empty = [];
  for (let i = 0; i < 5; i++) if (board[i] === null) empty.push(i);
  if (!empty.length) return -1;
  const ranged = variant?.range === 'ranged';
  const guard = (variant?.keywords || []).some((k) => (typeof k === 'string' ? k : k.k) === 'guard');
  // Ranged: back -> mid -> front. Melee / guards: front -> mid -> back.
  const pref = ranged && !guard ? [3, 4, 2, 0, 1] : [0, 1, 2, 3, 4];
  for (const s of pref) if (empty.includes(s)) return s;
  return empty[0];
}
export function placementSlots(state, sideName) {
  const board = state.sides[sideName].board; const out = [];
  for (let slot = 0; slot < 5; slot++) if (board[slot] === null) out.push({ side: sideName, slot, row: slotRow(slot) });
  return out;
}

// ---------------- card helpers ----------------
export function getVariant(card, upgraded) {
  if (!upgraded || !card.up) return card;
  const up = card.up;
  return { ...card, cost: up.cost ?? card.cost, atk: up.atk ?? card.atk, hp: up.hp ?? card.hp, effects: up.effects ?? card.effects, desc: up.desc ?? card.desc, keywords: up.keywords ?? card.keywords };
}
export function getCard(cardId) { return CARD_MAP[cardId]; }
export function makeInst(state, cardId, upgraded = false) {
  return { uid: 'c' + (++state.uidSeq), cardId, upgraded: !!upgraded };
}
export function hasKw(u, k) { return !!(u && u.kw && u.kw[k] != null && u.kw[k] !== false); }
export function kwVal(u, k) { return u && u.kw && u.kw[k] != null ? (u.kw[k] === true ? 1 : u.kw[k]) : 0; }
export function addKeyword(unit, k, v = 1) {
  const numeric = KEYWORDS[k]?.valued;
  if (numeric) {
    const cur = typeof unit.kw[k] === 'number' ? unit.kw[k] : 0;
    unit.kw[k] = cur + (v || 1);
  } else {
    unit.kw[k] = true;
  }
}
function kwToMap(kws) {
  const m = {};
  for (const k of kws || []) {
    if (KEYWORDS[k.k]?.valued) m[k.k] = (typeof m[k.k] === 'number' ? m[k.k] : 0) + (k.v || 1);
    else m[k.k] = true;
  }
  return m;
}
export function slimUnit(u) {
  if (!u) return null;
  return { uid: u.uid, cardId: u.cardId, name: u.name, atk: u.atk, hp: u.hp, maxHp: u.maxHp, shield: u.shield, kw: u.kw, status: u.status, tribe: u.tribe, cost: u.cost, token: !!u.token, upgraded: !!u.upgraded, range: u.range || 'melee' };
}
function cloneUnit(u) {
  return {
    uid: u.uid, cardId: u.cardId, name: u.name, atk: u.atk, hp: u.hp, maxHp: u.maxHp, shield: u.shield,
    kw: { ...u.kw }, status: { ...u.status }, tribe: u.tribe, cost: u.cost, token: !!u.token, upgraded: !!u.upgraded,
    effects: u.effects, target: u.target, hero: u.hero, archetype: u.archetype, range: u.range || 'melee',
  };
}

// ---------------- rng ----------------
export function nextRand(state) {
  let a = (state.rng = (state.rng + 0x6d2b79f5) | 0);
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export function shuffleArr(arr, state) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand(state) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function randInt(state, max) { return Math.floor(nextRand(state) * max); }
function pickOne(state, arr) { return arr[randInt(state, arr.length)]; }

// ---------------- mods helpers ----------------
export function modSum(side, type) {
  let s = 0;
  for (const m of side.mods || []) if (m.type === type) s += m.value || 0;
  return s;
}

function emit(events, ev) { if (events) events.push(ev); }
function eventRef(target) {
  if (!target) return null;
  if (target.leader) return { side: target.side, leader: true };
  return { side: target.side, slot: target.slot, uid: target.uid };
}

// ---------------- battle setup ----------------
function makeSide(cfg, sideName, state) {
  const deck = shuffleArr((cfg.deck || []).map((d) => {
    const cardId = typeof d === 'string' ? d : d.cardId;
    return makeInst(state, cardId, typeof d === 'object' && !!d.upgraded);
  }), state);
  const side = {
    id: sideName, heroId: cfg.heroId || cfg.hero || 'blade', leaderName: cfg.leaderName || (sideName === 'player' ? '旅人' : '对手'),
    hp: cfg.hp ?? 40, maxHp: cfg.maxHp ?? cfg.hp ?? 40, shield: 0,
    energy: 0, energyMaxMod: 0, spellDiscUsed: false, unitDiscUsed: false, mulliganUsed: false,
    orders: {}, orderUsed: {},
    deck, hand: [], discard: [], exhausted: [], board: [null, null, null, null, null], dead: [], fatigue: 0,
    mods: (cfg.mods || []).slice(), relics: (cfg.relics || []).slice(), status: { vuln: 0, weak: 0, burn: 0, poison: 0, frost: 0 },
    bot: cfg.bot || null, lore: cfg.lore || '',
  };
  side.energyMaxMod = modSum(side, 'energyMax');
  return side;
}

export function createBattle(config) {
  const state = {
    sides: {}, round: 0, rng: (config.seed ?? 1) | 0, uidSeq: 0, winner: null, phase: 'planning',
    meta: config.meta || {}, log: [], kind: config.kind || 'battle', lastDiscard: [], seed: config.seed ?? 1,
  };
  state.sides.player = makeSide(config.player, 'player', state);
  state.sides.enemy = makeSide(config.enemy, 'enemy', state);
  // opening hands + start-of-battle mods
  const initEvents = [];
  for (const s of SIDES) {
    const side = state.sides[s];
    const startShield = modSum(side, 'startShield');
    if (startShield > 0) side.shield += startShield;
    const open = 3 + modSum(side, 'startDraw');
    drawCards(state, s, open, initEvents, true);
  }
  advanceRound(state, initEvents);
  updateWinner(state, initEvents);
  return state;
}

export function advanceRound(state, events) {
  state.round += 1;
  for (const s of SIDES) {
    const side = state.sides[s];
    side.spellDiscUsed = false; side.unitDiscUsed = false;
    side.orders = {}; side.orderUsed = {};
    const em = side.energyMaxMod || 0;
    const startE = state.round === 1 ? modSum(side, 'startEnergy') : 0;
    // Energy starts at 1 on turn 1 and grows by 1 each turn (max 10, relics can raise the cap).
    side.energy = Math.max(0, Math.min(10 + em, state.round + em + startE));
    const rs = modSum(side, 'roundShield');
    if (rs > 0) { side.shield += rs; emit(events, { type: 'shield', target: { side: s, leader: true }, amt: rs, shieldAfter: side.shield, reason: 'relic' }); }
  }
  state.phase = 'planning';
  emit(events, { type: 'roundStart', round: state.round });
  for (const s of SIDES) drawCards(state, s, 1, events);
}

// ---------------- drawing ----------------
export function drawCards(state, sideName, n, events, silent = false) {
  const side = state.sides[sideName];
  for (let i = 0; i < n; i++) {
    if (!side.deck.length) {
      side.fatigue += 1;
      damageLeader(state, sideName, side.fatigue, events, { reason: 'fatigue' });
      emit(events, { type: 'fatigue', side: sideName, amt: side.fatigue });
    } else {
      const inst = side.deck.shift();
      if (side.hand.length >= 10) {
        side.exhausted.push(inst);
        emit(events, { type: 'burnCard', side: sideName });
      } else {
        side.hand.push(inst);
        emit(events, { type: 'draw', side: sideName, n: 1, cardId: sideName === 'player' ? inst.cardId : undefined });
      }
    }
  }
}

// ---------------- cost / playability ----------------
export function getPlayCost(state, sideName, handIndex) {
  const side = state.sides[sideName];
  const inst = side.hand[handIndex];
  if (!inst) return { cost: 0, base: 0, discounted: false, card: null, variant: null };
  const card = getCard(inst.cardId);
  const variant = getVariant(card, inst.upgraded);
  let cost = variant.cost;
  let discounted = false;
  if (variant.type === 'spell' && !side.spellDiscUsed) {
    const d = modSum(side, 'spellDiscount');
    if (d > 0) { cost = Math.max(0, cost - d); discounted = true; }
  }
  if (variant.type === 'unit' && !side.unitDiscUsed) {
    const d = modSum(side, 'unitDiscount');
    if (d > 0) { cost = Math.max(0, cost - d); discounted = true; }
  }
  return { cost, base: variant.cost, discounted, card, variant };
}

function targetValid(state, casterSide, target, mode, isSpellOrGear) {
  if (mode === 'none') return true;
  if (!target) return false;
  const wantSide = mode === 'enemyUnit' ? other(casterSide) : mode === 'allyUnit' ? casterSide : target.side;
  if (target.side !== wantSide) return false;
  const u = state.sides[target.side]?.board?.[target.slot];
  if (!u || u.hp <= 0) return false;
  if (!isSpellOrGear && false) return false;
  return true;
}
export function legalTargets(state, sideName, handIndex) {
  const side = state.sides[sideName];
  const inst = side.hand[handIndex];
  if (!inst) return [];
  const card = getCard(inst.cardId);
  const variant = getVariant(card, inst.upgraded);
  const mode = variant.target || 'none';
  if (mode === 'none') return [];
  const out = [];
  const add = (s) => {
    const b = state.sides[s].board;
    for (let slot = 0; slot < 5; slot++) if (b[slot] && b[slot].hp > 0) out.push({ side: s, slot, uid: b[slot].uid });
  };
  if (mode === 'enemyUnit') add(other(sideName));
  else if (mode === 'allyUnit') add(sideName);
  else if (mode === 'anyUnit') { add(other(sideName)); add(sideName); }
  return out;
}
export function canPlay(state, sideName, handIndex, target = null, slot = null) {
  if (state.winner) return { ok: false, error: '战斗已结束' };
  const side = state.sides[sideName];
  const inst = side.hand[handIndex];
  if (!inst) return { ok: false, error: '没有这张牌' };
  const card = getCard(inst.cardId);
  const variant = getVariant(card, inst.upgraded);
  if (variant.type === 'curse' && variant.unplayable) return { ok: false, error: '这张牌无法打出' };
  if (variant.unplayable) return { ok: false, error: '这张牌无法打出' };
  const cost = getPlayCost(state, sideName, handIndex).cost;
  if (cost > side.energy) return { ok: false, error: '能量不足' };
  if (variant.type === 'unit' && side.board.every((u) => u !== null)) return { ok: false, error: '战场已满' };
  const mode = variant.target || 'none';
  if (mode !== 'none') {
    const isSG = variant.type === 'spell' || variant.type === 'gear';
    if (!targetValid(state, sideName, target, mode, isSG)) {
      const ts = legalTargets(state, sideName, handIndex);
      if (!ts.length) return { ok: false, error: '没有合法目标' };
      return { ok: false, error: '需要选择目标' };
    }
  }
  const placeSlot = variant.type === 'unit' ? (slot != null && slot >= 0 ? slot : autoPlaceSlot(state, sideName, variant)) : -1;
  if (variant.type === 'unit') {
    if (placeSlot < 0 || placeSlot > 4) return { ok: false, error: '战场已满' };
    if (side.board[placeSlot] !== null) return { ok: false, error: '该位置已有单位' };
  }
  return { ok: true, cost, card, variant, placeSlot };
}

// ---------------- unit construction ----------------
export function makeUnitFromCard(state, sideName, card, upgraded, opts = {}) {
  const variant = getVariant(card, upgraded);
  if (variant.type !== 'unit') return null;
  const side = state.sides[sideName];
  const kw = kwToMap(variant.keywords);
  let atk = variant.atk, hp = variant.hp;
  atk += modSum(side, 'unitAtk');
  hp += modSum(side, 'unitHp');
  if (opts.token) {
    const b = modSum(side, 'tokenBoost');
    atk += b; hp += b;
  }
  atk = Math.max(0, atk); hp = Math.max(1, hp);
  return {
    uid: 'u' + (++state.uidSeq), cardId: card.id, name: card.name, atk, hp, maxHp: hp, shield: 0,
    kw, status: { frost: 0, burn: 0, poison: 0, vuln: 0, weak: 0 }, tribe: variant.tribe || '无',
    cost: variant.cost || 0, token: !!opts.token, upgraded: !!upgraded, effects: variant.effects || [],
    target: variant.target || 'none', hero: card.hero, archetype: card.archetype, keywordList: (variant.keywords || []).slice(),
    range: variant.range || card.range || 'melee',
  };
}

function firstEmptySlot(board) { return board.findIndex((u) => u === null); }

function summonUnit(state, sideName, card, upgraded, opts = {}, events = null, slotOverride = -1) {
  const side = state.sides[sideName];
  const slot = slotOverride >= 0 ? slotOverride : firstEmptySlot(side.board);
  if (slot < 0 || side.board[slot] !== null) return null;
  const unit = makeUnitFromCard(state, sideName, card, upgraded, opts);
  if (!unit) return null;
  side.board[slot] = unit;
  emit(events, { type: 'summon', side: sideName, slot, unit: slimUnit(unit), reason: opts.reason || 'token' });
  return unit;
}
export function summonToken(state, sideName, tokenId, count, events, opts = {}) {
  const card = getCard(tokenId);
  if (!card) return [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const u = summonUnit(state, sideName, card, false, { token: true, reason: opts.reason || 'token' }, events);
    if (!u) break;
    out.push(u);
  }
  return out;
}

// ---------------- damage & healing primitives ----------------
export function damageLeader(state, sideName, amount, events, opts = {}) {
  const side = state.sides[sideName];
  let amt = Math.max(0, amount || 0);
  if (opts.applyVuln !== false && side.status.vuln > 0) amt = Math.floor(amt * 1.5);
  if (amt <= 0) return 0;
  const blocked = opts.ignoreShield ? 0 : Math.min(side.shield, amt);
  side.shield -= blocked;
  const rem = opts.ignoreShield ? amt : amt - blocked;
  const hpBefore = side.hp;
  let newHp = Math.max(0, side.hp - rem);
  if (opts.reason === 'fatigue') newHp = Math.max(0, side.hp - amt);
  side.hp = newHp;
  emit(events, { type: 'damage', target: { side: sideName, leader: true }, amt, blocked, hpBefore, hpAfter: newHp, shieldAfter: side.shield, reason: opts.reason || 'effect', sourceSide: opts.sourceSide, sourceUid: opts.sourceUid, critical: hpBefore > 0 && newHp <= 0 });
  return amt;
}
export function healLeader(state, sideName, amount, events, opts = {}) {
  const side = state.sides[sideName];
  if (side.hp <= 0) return 0;
  const actual = Math.min(amount, side.maxHp - side.hp);
  if (actual <= 0) return 0;
  side.hp += actual;
  emit(events, { type: 'heal', target: { side: sideName, leader: true }, amt: actual, hpAfter: side.hp, reason: opts.reason || 'effect' });
  return actual;
}
function makeTargetRef(sideName, unit) { return { side: sideName, slot: unit.__slot, uid: unit.uid }; }

function findUnitBySlot(state, sideName, slot) { return state.sides[sideName].board[slot]; }

// damage a unit (handles shield, vuln, ward, frenzy). Returns {amt, blocked, hpLoss}
function damageUnit(state, sideName, slot, amount, events, opts = {}) {
  const side = state.sides[sideName];
  const u = side.board[slot];
  if (!u || u.hp <= 0) return { amt: 0, blocked: 0, hpLoss: 0, dead: false };
  let amt = Math.max(0, amount || 0);
  if (amt <= 0) return { amt: 0, blocked: 0, hpLoss: 0, dead: false };
  if (opts.applyVuln !== false && u.status.vuln > 0) amt = Math.floor(amt * 1.5);
  const shieldBefore = u.shield, hpBefore = u.hp;
  let blocked = 0, hpLoss = 0;
  if (opts.ignoreShield) {
    hpLoss = Math.min(hpBefore, amt);
  } else {
    blocked = Math.min(u.shield, amt);
    u.shield -= blocked;
    hpLoss = Math.min(u.hp, amt - blocked);
  }
  let wardBroken = false;
  if (hpLoss >= u.hp && hasKw(u, 'ward') && !opts.ignoreWard) {
    wardBroken = true;
    u.kw.ward = false;
    hpLoss = Math.max(0, u.hp - 1);
  }
  u.hp -= hpLoss;
  const ref = { side: sideName, slot, uid: u.uid };
  emit(events, { type: 'damage', target: ref, amt, blocked, hpBefore, hpAfter: u.hp, shieldBefore, shieldAfter: u.shield, reason: opts.reason || 'effect', sourceSide: opts.sourceSide, sourceUid: opts.sourceUid });
  if (wardBroken) emit(events, { type: 'ward', target: ref });
  // frenzy triggers when the unit survives damage
  if (u.hp > 0 && amt > 0 && hasKw(u, 'frenzy')) {
    const v = kwVal(u, 'frenzy');
    u.atk += v;
    emit(events, { type: 'buff', target: ref, atk: v, hp: 0, atkAfter: u.atk, hpAfter: u.hp, maxHpAfter: u.maxHp, reason: 'frenzy' });
  }
  return { amt, blocked, hpLoss, dead: u.hp <= 0, hpBefore, shieldBefore };
}

function healUnit(state, sideName, slot, amount, events, opts = {}) {
  const u = state.sides[sideName].board[slot];
  if (!u || u.hp <= 0) return 0;
  const actual = Math.min(amount, u.maxHp - u.hp);
  if (actual <= 0) return 0;
  u.hp += actual;
  emit(events, { type: 'heal', target: { side: sideName, slot, uid: u.uid }, amt: actual, hpAfter: u.hp, reason: opts.reason || 'effect' });
  return actual;
}

function sacrificeUnit(state, sideName, slot, events) {
  const u = state.sides[sideName].board[slot];
  if (!u || u.hp <= 0) return false;
  u.hp = 0;
  u.kw.ward = false;
  emit(events, { type: 'destroyed', target: { side: sideName, slot, uid: u.uid }, reason: 'sacrifice' });
  return true;
}

function tryDestroyUnit(state, sideName, slot, events, opts = {}) {
  const u = state.sides[sideName].board[slot];
  if (!u || u.hp <= 0) return false;
  if (opts.bypassWard) { u.kw.ward = false; u.hp = 0; return true; }
  if (hasKw(u, 'ward')) {
    u.kw.ward = false;
    if (u.hp < 1) u.hp = 1;
    else u.hp = Math.min(u.hp, 1);
    emit(events, { type: 'ward', target: { side: sideName, slot, uid: u.uid } });
    return false;
  }
  u.hp = 0;
  if (u.shield > 0) u.shield = 0;
  return true;
}

function addShield(state, sideName, slot, amount, events, reason = 'effect') {
  const u = state.sides[sideName].board[slot];
  if (!u || u.hp <= 0) return;
  u.shield += amount;
  emit(events, { type: 'shield', target: { side: sideName, slot, uid: u.uid }, amt: amount, shieldAfter: u.shield, reason });
}
function addShieldLeader(state, sideName, amount, events, reason = 'effect') {
  const side = state.sides[sideName];
  if (side.hp <= 0) return;
  side.shield += amount;
  emit(events, { type: 'shield', target: { side: sideName, leader: true }, amt: amount, shieldAfter: side.shield, reason });
}
function applyStatusUnit(state, sideName, slot, status, amt, events) {
  const u = state.sides[sideName].board[slot];
  if (!u || u.hp <= 0) return;
  if (status === 'frost') u.status.frost = Math.max(u.status.frost + 1, amt || 1);
  else u.status[status] = (u.status[status] || 0) + (amt || 1);
  emit(events, { type: 'status', target: { side: sideName, slot, uid: u.uid }, status, amt: amt || 1 });
}
function applyStatusLeader(state, sideName, status, amt, events) {
  const side = state.sides[sideName];
  if (side.hp <= 0) return;
  if (status === 'frost') side.status.frost = Math.max(side.status.frost || 0, amt || 1);
  else side.status[status] = (side.status[status] || 0) + (amt || 1);
  emit(events, { type: 'status', target: { side: sideName, leader: true }, status, amt: amt || 1 });
}

// ---------------- death processing ----------------
export function checkDeaths(state, events, depth = 0) {
  if (depth > 12) return;
  let guard = 0;
  while (guard++ < 60) {
    const dead = [];
    for (const s of SIDES) {
      const side = state.sides[s];
      for (let slot = 0; slot < 5; slot++) {
        const u = side.board[slot];
        if (u && u.hp <= 0) dead.push({ side: s, slot, uid: u.uid, unit: u });
      }
    }
    if (!dead.length) break;
    for (const d of dead) {
      const side = state.sides[d.side];
      side.board[d.slot] = null;
      side.dead.push({ cardId: d.unit.cardId, upgraded: d.unit.upgraded, token: d.unit.token });
      emit(events, { type: 'death', side: d.side, slot: d.slot, uid: d.unit.uid, name: d.unit.name, cardId: d.unit.cardId });
    }
    for (const d of dead) {
      const effs = (d.unit.effects || []).filter((e) => e.when === 'death');
      if (effs.length) {
        const ctx = { side: d.side, source: d.unit, targetUnit: null, trigger: 'death' };
        resolveEffects(state, ctx, effs, events, depth + 1);
      }
    }
  }
}

// ---------------- selectors & effects ----------------
function aliveUnits(state, sideName) {
  const out = [];
  const b = state.sides[sideName].board;
  for (let slot = 0; slot < 5; slot++) if (b[slot] && b[slot].hp > 0) out.push({ side: sideName, slot, unit: b[slot] });
  return out;
}
function selectUnits(state, ctx, sel) {
  const me = ctx.side, opp = other(ctx.side);
  switch (sel) {
    case 'target': {
      if (!ctx.targetUnit) return [];
      const t = ctx.targetUnit;
      const u = state.sides[t.side]?.board?.[t.slot];
      return u && u.hp > 0 ? [{ side: t.side, slot: t.slot, unit: u }] : [];
    }
    case 'self': {
      const src = ctx.source;
      if (!src) return [];
      for (let slot = 0; slot < 5; slot++) {
        const u = state.sides[me].board[slot];
        if (u && u.uid === src.uid) return [{ side: me, slot, unit: u }];
      }
      return [];
    }
    case 'allEnemyUnits': return aliveUnits(state, opp);
    case 'allAlliedUnits': {
      // includes source if it is on board; all alive units on own side
      return aliveUnits(state, me);
    }
    case 'allUnits': return [...aliveUnits(state, me), ...aliveUnits(state, opp)];
    case 'randomEnemyUnit': {
      const a = aliveUnits(state, opp);
      return a.length ? [pickOne(state, a)] : [];
    }
    case 'randomEnemyUnit2': {
      const a = aliveUnits(state, opp);
      return a.length ? [pickOne(state, a)] : [];
    }
    case 'randomAlliedUnit': {
      const a = aliveUnits(state, me);
      return a.length ? [pickOne(state, a)] : [];
    }
    case 'randomOtherAlly': {
      const a = aliveUnits(state, me).filter((x) => !ctx.source || x.unit.uid !== ctx.source.uid);
      return a.length ? [pickOne(state, a)] : [];
    }
    case 'randomUnit': {
      const a = [...aliveUnits(state, me), ...aliveUnits(state, opp)];
      return a.length ? [pickOne(state, a)] : [];
    }
    case 'weakestEnemy': {
      const a = aliveUnits(state, opp).sort((x, y) => x.unit.hp - y.unit.hp || x.slot - y.slot);
      return a.length ? [a[0]] : [];
    }
    case 'strongestEnemy': {
      const a = aliveUnits(state, opp).sort((x, y) => y.unit.atk - x.unit.atk || x.slot - y.slot);
      return a.length ? [a[0]] : [];
    }
    case 'weakestAlly': {
      const a = aliveUnits(state, me).sort((x, y) => x.unit.hp - y.unit.hp || x.slot - y.slot);
      return a.length ? [a[0]] : [];
    }
    case 'strongestAlly': {
      const a = aliveUnits(state, me).sort((x, y) => y.unit.atk - x.unit.atk || x.slot - y.slot);
      return a.length ? [a[0]] : [];
    }
    default: {
      if (sel?.startsWith('allAlliedTribe:')) return aliveUnits(state, me).filter((x) => x.unit.tribe === sel.split(':')[1]);
      if (sel?.startsWith('allEnemyTribe:')) return aliveUnits(state, opp).filter((x) => x.unit.tribe === sel.split(':')[1]);
      return [];
    }
  }
}

function spellBonus(state, ctx) {
  if (!ctx.isSpell) return 0;
  let sp = 0;
  for (const s of SIDES) {
    if (s !== ctx.side) continue;
    sp += modSum(state.sides[s], 'spellPower');
    for (const u of aliveUnits(state, s)) sp += kwVal(u.unit, 'spellpower');
  }
  return sp;
}

function resolveOneEffect(state, ctx, eff, events, depth) {
  const me = ctx.side, opp = other(ctx.side);
  const bonus = spellBonus(state, ctx);
  const op = eff.op;
  const sel = eff.tgt;
  switch (op) {
    case 'damage': {
      let amt = Math.max(0, eff.amt || 0);
      if (bonus && ctx.isSpell) amt += bonus;
      if (sel === 'enemyLeader' || sel === 'allyLeader') {
        damageLeader(state, sel === 'enemyLeader' ? opp : me, amt, events, { reason: 'effect', sourceSide: me, sourceUid: ctx.source?.uid });
      } else {
        const targets = selectUnits(state, ctx, sel);
        for (const t of targets) {
          damageUnit(state, t.side, t.slot, amt, events, { reason: 'effect', sourceSide: me, sourceUid: ctx.source?.uid });
        }
      }
      break;
    }
    case 'heal': {
      let amt = Math.max(0, eff.amt || 0);
      if (bonus && ctx.isSpell) amt += bonus;
      if (sel === 'enemyLeader') healLeader(state, opp, amt, events, { reason: 'effect' });
      else if (sel === 'allyLeader') healLeader(state, me, amt, events, { reason: 'effect' });
      else {
        for (const t of selectUnits(state, ctx, sel)) healUnit(state, t.side, t.slot, amt, events, { reason: 'effect' });
      }
      break;
    }
    case 'shield': {
      let amt = Math.max(0, eff.amt || 0);
      if (bonus && ctx.isSpell) amt += bonus;
      if (sel === 'enemyLeader') addShieldLeader(state, opp, amt, events);
      else if (sel === 'allyLeader') addShieldLeader(state, me, amt, events);
      else for (const t of selectUnits(state, ctx, sel)) addShield(state, t.side, t.slot, amt, events);
      break;
    }
    case 'buff': {
      for (const t of selectUnits(state, ctx, sel)) {
        const u = t.unit;
        if (u.hp <= 0) continue;
        if (eff.atk) u.atk = Math.max(0, u.atk + eff.atk);
        if (eff.hp) {
          if (eff.hp > 0) { u.maxHp += eff.hp; u.hp += eff.hp; }
          else { u.maxHp = Math.max(1, u.maxHp + eff.hp); u.hp = Math.min(u.hp, Math.max(1, u.maxHp)); }
        }
        emit(events, { type: 'buff', target: { side: t.side, slot: t.slot, uid: u.uid }, atk: eff.atk || 0, hp: eff.hp || 0, atkAfter: u.atk, hpAfter: u.hp, maxHpAfter: u.maxHp, reason: 'effect' });
      }
      break;
    }
    case 'apply': {
      const amt = eff.amt || 1;
      if (sel === 'enemyLeader') applyStatusLeader(state, opp, eff.status, amt, events);
      else if (sel === 'allyLeader') applyStatusLeader(state, me, eff.status, amt, events);
      else for (const t of selectUnits(state, ctx, sel)) applyStatusUnit(state, t.side, t.slot, eff.status, amt, events);
      break;
    }
    case 'gainKeyword': {
      for (const t of selectUnits(state, ctx, sel)) {
        const u = t.unit;
        if (u.hp <= 0) continue;
        addKeyword(u, eff.k, eff.v || 1);
        emit(events, { type: 'keyword', target: { side: t.side, slot: t.slot, uid: t.unit.uid }, keyword: eff.k, value: eff.v || 1 });
      }
      break;
    }
    case 'summon': {
      for (let i = 0; i < (eff.n || 1); i++) summonToken(state, me, eff.token, 1, events);
      break;
    }
    case 'draw': drawCards(state, me, eff.n || 1, events); break;
    case 'energy': state.sides[me].energy += eff.n || 1; emit(events, { type: 'energy', side: me, energyAfter: state.sides[me].energy, amt: eff.n || 1 }); break;
    case 'maxEnergy': {
      const side = state.sides[me];
      side.energyMaxMod += eff.n || 1;
      emit(events, { type: 'maxEnergy', side: me, energyMaxAfter: 10 + side.energyMaxMod });
      break;
    }
    case 'discard': {
      const side = state.sides[me];
      for (let i = 0; i < (eff.n || 1); i++) {
        if (!side.hand.length) break;
        const idx = randInt(state, side.hand.length);
        const [inst] = side.hand.splice(idx, 1);
        side.discard.push(inst);
        emit(events, { type: 'discard', side: me, n: 1 });
      }
      break;
    }
    case 'cycle': {
      // discard random cards, then draw the same amount (plus bonus). Hand refresh / discard synergy.
      const side = state.sides[me];
      const n = Math.min(eff.n || 1, side.hand.length);
      for (let i = 0; i < n; i++) {
        if (!side.hand.length) break;
        const idx = randInt(state, side.hand.length);
        const [inst] = side.hand.splice(idx, 1);
        side.discard.push(inst);
        emit(events, { type: 'discard', side: me, n: 1 });
      }
      drawCards(state, me, eff.draw != null ? eff.draw : n + (eff.bonus || 0), events);
      break;
    }
    case 'addHand': {
      const side = state.sides[me];
      for (let i = 0; i < (eff.n || 1); i++) {
        const inst = makeInst(state, eff.token, false);
        if (side.hand.length < 10) { side.hand.push(inst); emit(events, { type: 'addHand', side: me, cardId: eff.token, n: 1 }); }
        else { side.exhausted.push(inst); emit(events, { type: 'burnCard', side: me }); }
      }
      break;
    }
    case 'destroy': {
      let targets = selectUnits(state, ctx, sel);
      if (eff.cond === 'damaged') targets = targets.filter((t) => t.unit.hp < t.unit.maxHp);
      if (eff.maxCost != null) targets = targets.filter((t) => t.unit.cost <= eff.maxCost);
      // if targeting a single specific target with condition failing, nothing happens
      for (const t of targets) tryDestroyUnit(state, t.side, t.slot, events, {});
      break;
    }
    case 'sacrifice': {
      for (const t of selectUnits(state, ctx, sel)) sacrificeUnit(state, t.side, t.slot, events);
      break;
    }
    case 'revive': {
      const side = state.sides[me];
      if (!side.dead.length) break;
      // prefer highest cost, with a little randomness among top entries
      const sorted = [...side.dead].sort((a, b) => {
        const ca = getCard(a.cardId), cb = getCard(b.cardId);
        return (cb?.cost || 0) - (ca?.cost || 0);
      });
      const pickPool = sorted.slice(0, Math.min(3, sorted.length));
      const pick = pickOne(state, pickPool);
      const idx = side.dead.findIndex((d) => d.cardId === pick.cardId && d.upgraded === pick.upgraded);
      if (idx >= 0) side.dead.splice(idx, 1);
      const card = getCard(pick.cardId);
      if (!card) break;
      const u = summonUnit(state, me, card, pick.upgraded, { token: !!pick.token, reason: 'revive' }, events);
      if (u) { u.hp = Math.max(1, Math.min(u.maxHp, eff.hp || 1)); events && (events[events.length - 1].reviveHp = u.hp); }
      break;
    }
    default: break;
  }
}

export function resolveEffects(state, ctx, effects, events, depth = 0) {
  if (!effects || !effects.length) return;
  for (const eff of effects) {
    if (state.winner) break;
    if (eff.when && eff.when !== 'play' && ctx.trigger && eff.when !== ctx.trigger) continue;
    if (!eff.when && ctx.trigger && ctx.trigger !== 'play') continue;
    if (ctx.trigger === 'play' && eff.when && eff.when !== 'play') continue;
    resolveOneEffect(state, ctx, eff, events, depth);
    checkDeaths(state, events, depth);
  }
}

// ---------------- playing cards ----------------
export function playCard(state, sideName, handIndex, target = null, events = [], slot = null) {
  const check = canPlay(state, sideName, handIndex, target, slot);
  if (!check.ok) return { ok: false, error: check.error, events };
  const side = state.sides[sideName];
  const { cost, variant, card } = check;
  const inst = side.hand[handIndex];
  const upgraded = inst.upgraded;
  // pay & mark discounts
  if (variant.type === 'spell' && !side.spellDiscUsed && modSum(side, 'spellDiscount') > 0) side.spellDiscUsed = true;
  if (variant.type === 'unit' && !side.unitDiscUsed && modSum(side, 'unitDiscount') > 0) side.unitDiscUsed = true;
  side.energy -= cost;
  side.hand.splice(handIndex, 1);
  emit(events, { type: 'play', side: sideName, cardId: card.id, upgraded, cost, name: card.name, cardType: variant.type, target: target ? { side: target.side, slot: target.slot } : null });
  let tgt = null;
  if (target && variant.target !== 'none') {
    const u = state.sides[target.side]?.board?.[target.slot];
    if (u && u.hp > 0) tgt = { side: target.side, slot: target.slot, uid: u.uid };
  }
  const keywords = new Set((variant.keywords || []).map((k) => k.k));
  const isSpell = variant.type === 'spell';
  if (variant.type === 'unit') {
    const placeSlot = slot != null && slot >= 0 ? slot : autoPlaceSlot(state, sideName, variant);
    if (placeSlot < 0 || placeSlot > 4 || side.board[placeSlot] !== null) { side.discard.push(inst); return { ok: false, error: '位置无效', events }; }
    const unit = makeUnitFromCard(state, sideName, card, upgraded, {});
    unit.uid = 'u' + (++state.uidSeq);
    side.board[placeSlot] = unit;
    emit(events, { type: 'summon', side: sideName, slot: placeSlot, unit: slimUnit(unit), reason: 'play', cardId: card.id });
    // Archetype synergy: a unit played while you already control another friendly unit of the same hero + archetype gets +1/+1.
    if (unit.archetype && unit.archetype !== 'token') {
      const linked = side.board.some((o, i) => i !== placeSlot && o && o.hero === unit.hero && o.archetype === unit.archetype);
      if (linked) {
        unit.atk += 1; unit.maxHp += 1; unit.hp += 1;
        emit(events, { type: 'buff', target: { side: sideName, slot: placeSlot, uid: unit.uid }, atk: 1, hp: 1, atkAfter: unit.atk, hpAfter: unit.hp, maxHpAfter: unit.maxHp, reason: 'synergy' });
        emit(events, { type: 'synergy', side: sideName, slot: placeSlot, uid: unit.uid, name: unit.name, archetype: unit.archetype });
      }
    }
    const meta = { side: sideName, source: unit, targetUnit: tgt, isSpell: false, trigger: 'play' };
    const playEffects = (variant.effects || []).filter((e) => !e.when || e.when === 'play');
    resolveEffects(state, meta, playEffects, events);
    // card enters discard (units are represented by unit; instance not kept in hand)
    side.discard.push(inst);
  } else {
    const meta = { side: sideName, source: null, targetUnit: tgt, isSpell, trigger: 'play', isCurse: variant.type === 'curse' };
    const effects = variant.effects || [];
    resolveEffects(state, meta, effects, events);
    if (keywords.has('echo')) resolveEffects(state, meta, effects, events);
    // discard or exile
    if (keywords.has('exile')) side.exhausted.push(inst); else side.discard.push(inst);
  }
  state.phase = 'planning';
  updateWinner(state, events);
  return { ok: true, events, variant, card, cost };
}

// ---------------- tactical unit orders (player-issued during the planning phase) ----------------
// Each friendly unit may receive one order per turn:
//   { kind: 'focus', target: { side, slot, uid } } — prefer that enemy if it is a legal attack target
//   { kind: 'hold' }                               — skip this unit's own attack this round
// Movement is applied immediately by moveUnit (swap / advance to an empty slot) and also uses the unit's order.
export function setUnitOrder(state, sideName, slot, order, events = []) {
  const side = state?.sides?.[sideName];
  const unit = side?.board?.[slot];
  if (!side || !unit || unit.hp <= 0) return { ok: false, error: '没有可指挥的单位' };
  if (state.winner) return { ok: false, error: '战斗已经结束' };
  if (side.orderUsed?.[unit.uid]) return { ok: false, error: '该单位本回合已经下过指令' };
  if (order?.kind === 'hold') {
    // Brace: gain a small shield and skip this unit's own attack this round.
    unit.shield = (unit.shield || 0) + 2;
    side.orders[unit.uid] = { kind: 'hold' };
    side.orderUsed[unit.uid] = true;
    emit(events, { type: 'command', side: sideName, slot, uid: unit.uid, name: unit.name, kind: 'hold' });
    emit(events, { type: 'shield', target: { side: sideName, slot, uid: unit.uid }, amt: 2, shieldAfter: unit.shield, reason: 'hold' });
    return { ok: true };
  }
  if (order?.kind === 'charge') {
    if (unitRange(unit) !== 'melee') return { ok: false, error: '只有近战单位可以强攻' };
    side.orders[unit.uid] = { kind: 'charge' };
    side.orderUsed[unit.uid] = true;
    emit(events, { type: 'command', side: sideName, slot, uid: unit.uid, name: unit.name, kind: 'charge' });
    return { ok: true };
  }
  if (order?.kind === 'focus') {
    const ref = order.target;
    const targetSide = state.sides?.[ref?.side];
    if (!targetSide || ref.side === sideName) return { ok: false, error: '集火目标必须是敌方单位' };
    const target = targetSide.board?.[ref.slot];
    if (!target || target.hp <= 0 || target.uid !== ref.uid) return { ok: false, error: '集火目标已经不在场' };
    side.orders[unit.uid] = { kind: 'focus', target: { side: ref.side, slot: ref.slot, uid: ref.uid } };
    side.orderUsed[unit.uid] = true;
    emit(events, { type: 'command', side: sideName, slot, uid: unit.uid, name: unit.name, kind: 'focus', target: { side: ref.side, slot: ref.slot, uid: ref.uid, name: target.name } });
    return { ok: true };
  }
  return { ok: false, error: '未知指令' };
}

export function moveUnit(state, sideName, fromSlot, toSlot, events = []) {
  const side = state?.sides?.[sideName];
  const from = side?.board?.[fromSlot];
  if (!side || !from || from.hp <= 0) return { ok: false, error: '没有可移动的单位' };
  if (state.winner) return { ok: false, error: '战斗已经结束' };
  if (!Number.isInteger(toSlot) || toSlot < 0 || toSlot > 4 || toSlot === fromSlot) return { ok: false, error: '请选择另一个位置' };
  if (side.orderUsed?.[from.uid]) return { ok: false, error: '该单位本回合已经下过指令' };
  const otherUnit = side.board[toSlot];
  // Swapping with a friendly unit is allowed, but both units consume their command for this turn.
  side.orderUsed[from.uid] = true;
  if (otherUnit) side.orderUsed[otherUnit.uid] = true;
  delete side.orders[from.uid];
  if (otherUnit) delete side.orders[otherUnit.uid];
  side.board[fromSlot] = otherUnit || null;
  side.board[toSlot] = from;
  emit(events, { type: 'move', side: sideName, from: fromSlot, to: toSlot, swapped: !!otherUnit, name: from.name, otherName: otherUnit?.name || null, toRow: slotRow(toSlot), toLabel: slotLabel(toSlot) });
  return { ok: true, from: fromSlot, to: toSlot };
}

// ---------------- attack phase ----------------
function effAtk(u) {
  let a = u.atk;
  if (u.status.weak > 0) a = Math.floor(a * 0.75);
  return Math.max(0, a);
}
function targetableEnemies(state, sideName) {
  return aliveUnits(state, sideName).filter((x) => !hasKw(x.unit, 'stealth'));
}
function chooseAttackTarget(state, attackerSide, slot, attacker) {
  const opp = other(attackerSide);
  const targets = targetableEnemies(state, opp);
  if (!targets.length) return null;
  const order = state.sides[attackerSide].orders?.[attacker.uid];
  const focus = order?.kind === 'focus' ? order.target : null;
  const isFocus = (t) => !!focus && t.side === focus.side && t.slot === focus.slot && t.unit.uid === focus.uid;
  const guards = targets.filter((t) => hasKw(t.unit, 'guard'));
  if (guards.length) {
    const focusedGuard = guards.find(isFocus);
    if (focusedGuard) return focusedGuard;
    guards.sort((a, b) => a.unit.hp - b.unit.hp || a.slot - b.slot);
    return guards[0];
  }
  const ranged = unitRange(attacker) === 'ranged';
  // Melee must chew through front -> mid -> back, one line at a time.
  // Ranged units snipe back -> mid -> front, one line at a time.
  const rowOrder = ranged ? ['back', 'mid', 'front'] : ['front', 'mid', 'back'];
  let pool = [];
  for (const row of rowOrder) {
    const inRow = targets.filter((t) => slotRow(t.slot) === row);
    if (inRow.length) { pool = inRow; break; }
  }
  if (!pool.length) pool = targets;
  // Focus only applies inside the currently legal row pool; otherwise normal row/column rules decide.
  const focused = pool.find(isFocus);
  if (focused) return focused;
  const myCol = slotColumn(slot);
  let best = null, bestScore = Infinity;
  for (const t of pool) {
    const col = slotColumn(t.slot);
    const score = Math.abs(col - myCol) * 10 + t.unit.hp * 0.01 + t.slot * 0.001;
    if (score < bestScore) { best = t; bestScore = score; }
  }
  return best;
}

function performAttack(state, sideName, slot, uid, events, attackIndex) {
  const side = state.sides[sideName], oppName = other(sideName), opp = state.sides[oppName];
  let attacker = side.board[slot];
  if (!attacker || attacker.hp <= 0 || attacker.uid !== uid) return false;
  if (state.winner) return false;
  // "固守" order: this unit skips its own attack this round (it can still be attacked and retaliate).
  if (side.orders?.[attacker.uid]?.kind === 'hold') {
    emit(events, { type: 'hold', side: sideName, slot, uid, name: attacker.name });
    return false;
  }
  // resolve attack triggers
  const attackEffs = (attacker.effects || []).filter((e) => e.when === 'attack');
  if (attackEffs.length) {
    resolveEffects(state, { side: sideName, source: attacker, targetUnit: null, trigger: 'attack' }, attackEffs, events);
    checkDeaths(state, events);
    attacker = side.board[slot];
    if (!attacker || attacker.uid !== uid || attacker.hp <= 0) return false;
  }
  if (hasKw(attacker, 'stealth')) {
    attacker.kw.stealth = false;
    emit(events, { type: 'reveal', side: sideName, slot, uid });
  }
  const order = side.orders?.[attacker.uid];
  const atkBase = Math.max(0, effAtk(attacker) + (order?.kind === 'charge' ? 2 : 0));
  const target = chooseAttackTarget(state, sideName, slot, attacker);
  const targetRef = target ? { side: target.side, slot: target.slot, uid: target.unit.uid } : { side: oppName, leader: true };
  emit(events, { type: 'attack', side: sideName, slot, uid, attackerName: attacker.name, target: targetRef, leader: !target, damage: atkBase, hitIndex: attackIndex });
  const firstStrike = hasKw(attacker, 'first');
  const piercing = hasKw(attacker, 'pierce');
  const deadly = hasKw(attacker, 'deadly');
  const lifesteal = hasKw(attacker, 'lifesteal');
  let dealtTotal = 0;
  if (!target) {
    // attack leader
    if (atkBase > 0) {
      const beforeShield = opp.shield, beforeHp = opp.hp;
      dealtTotal = damageLeader(state, oppName, atkBase, events, { reason: 'attack', sourceSide: sideName, sourceUid: uid });
      if (lifesteal && dealtTotal > 0) healLeader(state, sideName, dealtTotal, events, { reason: 'lifesteal' });
    }
    // leader thorns mod
    const lt = modSum(opp, 'leaderThorns');
    if (lt > 0 && attacker.hp > 0) damageUnit(state, sideName, slot, lt, events, { reason: 'thorns', sourceSide: oppName });
    checkDeaths(state, events);
    return true;
  }
  // unit target
  const defSide = target.side, defSlot = target.slot;
  let defender = state.sides[defSide].board[defSlot];
  if (!defender || defender.hp <= 0) { checkDeaths(state, events); return true; }
  const defUid = defender.uid;
  const retalAtk = effAtk(defender);
  const defThorns = kwVal(defender, 'thorns');
  const hpBefore = defender.hp, shieldBefore = defender.shield;
  const defVuln = defender.status.vuln > 0;
  let hpLossDealt = 0, blockedDealt = 0;
  if (atkBase > 0) {
    const res = damageUnit(state, defSide, defSlot, atkBase, events, { reason: 'attack', sourceSide: sideName, sourceUid: uid });
    blockedDealt = res.blocked; hpLossDealt = res.hpLoss;
  }
  // deadly: destroys damaged surviving units
  if (deadly && defender && defender.hp > 0) {
    const deadNow = tryDestroyUnit(state, defSide, defSlot, events, {});
  }
  const defDeadAfter = !defender || defender.hp <= 0;
  // retaliation
  let retalAllowed = true;
  if (firstStrike && defDeadAfter) retalAllowed = false;
  if (defDeadAfter && !firstStrike) retalAllowed = true; // simultaneous: dying defender still hits back
  if (retalAllowed && retalAtk > 0) {
    const attackerStill = side.board[slot];
    if (attackerStill && attackerStill.uid === uid && attackerStill.hp > 0) {
      damageUnit(state, sideName, slot, retalAtk, events, { reason: 'retaliation', sourceSide: defSide });
    }
  }
  // pierce: excess of the attack's damage over shield+hp before
  if (piercing && atkBase > 0 && defDeadAfter) {
    const excess = Math.max(0, atkBase - (shieldBefore + hpBefore));
    if (excess > 0) damageLeader(state, oppName, excess, events, { reason: 'pierce', sourceSide: sideName, sourceUid: uid });
  }
  // lifesteal based on actual damage dealt to the unit
  if (lifesteal && (blockedDealt + hpLossDealt) > 0) healLeader(state, sideName, blockedDealt + hpLossDealt, events, { reason: 'lifesteal' });
  // thorns damage to attacker (even if thorns unit died)
  if (defThorns > 0) {
    const attackerStill = side.board[slot];
    if (attackerStill && attackerStill.uid === uid && attackerStill.hp > 0) {
      damageUnit(state, sideName, slot, defThorns, events, { reason: 'thorns', sourceSide: defSide });
    }
  }
  checkDeaths(state, events);
  // thunder keyword after attacking
  const atkAfter = side.board[slot];
  if (atkAfter && atkAfter.uid === uid && atkAfter.hp > 0 && hasKw(atkAfter, 'thunder')) {
    const v = kwVal(atkAfter, 'thunder');
    for (let i = 0; i < v; i++) {
      const enemies = aliveUnits(state, oppName);
      if (enemies.length) {
        const t = pickOne(state, enemies);
        damageUnit(state, t.side, t.slot, 1, events, { reason: 'thunder', sourceSide: sideName, sourceUid: uid });
      } else {
        damageLeader(state, oppName, 1, events, { reason: 'thunder', sourceSide: sideName, sourceUid: uid });
      }
    }
    checkDeaths(state, events);
  }
  return true;
}

function endOfRound(state, events) {
  // regen, end triggers, burn/poison, decay
  for (const s of SIDES) {
    const side = state.sides[s];
    for (let slot = 0; slot < 5; slot++) {
      const u = side.board[slot];
      if (!u || u.hp <= 0) continue;
      if (hasKw(u, 'regen')) {
        healUnit(state, s, slot, kwVal(u, 'regen'), events, { reason: 'regen' });
      }
    }
  }
  for (const s of SIDES) {
    const side = state.sides[s];
    for (let slot = 0; slot < 5; slot++) {
      const u = side.board[slot];
      if (!u || u.hp <= 0) continue;
      const endEffs = (u.effects || []).filter((e) => e.when === 'end');
      if (endEffs.length) {
        resolveEffects(state, { side: s, source: u, targetUnit: null, trigger: 'end' }, endEffs, events);
        checkDeaths(state, events);
      }
    }
  }
  for (const s of SIDES) {
    const side = state.sides[s];
    for (let slot = 0; slot < 5; slot++) {
      const u = side.board[slot];
      if (!u || u.hp <= 0) continue;
      if (u.status.burn > 0) {
        damageUnit(state, s, slot, u.status.burn, events, { reason: 'burn' });
        u.status.burn -= 1;
      }
      if (u.hp > 0 && u.status.poison > 0) {
        damageUnit(state, s, slot, u.status.poison, events, { reason: 'poison', ignoreShield: true });
        u.status.poison -= 1;
      }
    }
  }
  checkDeaths(state, events);
  // decay marks on units
  for (const s of SIDES) {
    const side = state.sides[s];
    for (let slot = 0; slot < 5; slot++) {
      const u = side.board[slot];
      if (!u) continue;
      if (u.status.vuln > 0) u.status.vuln -= 1;
      if (u.status.weak > 0) u.status.weak -= 1;
    }
    if (side.status.vuln > 0) side.status.vuln -= 1;
    if (side.status.weak > 0) side.status.weak -= 1;
  }
  // relics: heal after combat
  for (const s of SIDES) {
    const side = state.sides[s];
    const heal = modSum(side, 'healAfterCombat');
    if (heal > 0 && side.hp > 0) healLeader(state, s, heal, events, { reason: 'relic' });
  }
}

export function computeWinner(state) {
  const p = state.sides.player.hp <= 0, e = state.sides.enemy.hp <= 0;
  if (p && e) return 'draw';
  if (e) return 'player';
  if (p) return 'enemy';
  return null;
}
export function updateWinner(state, events = null) {
  if (state.winner) return state.winner;
  const w = computeWinner(state);
  if (w) {
    state.winner = w;
    state.phase = 'ended';
    emit(events, { type: 'gameOver', winner: w });
  }
  return w;
}

// Runs combat and advances to the next round (unless someone died).
export function runCombat(state, events = []) {
  if (state.winner) return events;
  state.phase = 'combat';
  emit(events, { type: 'combatStart' });
  // start-of-combat mods: enemyBurn
  for (const s of SIDES) {
    const side = state.sides[s];
    const burn = modSum(side, 'enemyBurn');
    if (burn > 0) {
      for (const t of aliveUnits(state, other(s))) applyStatusUnit(state, t.side, t.slot, 'burn', burn, events);
    }
  }
  // queue
  const queue = [];
  for (const firstGroup of [true, false]) {
    for (const row of [FRONT_SLOTS, MID_SLOTS, BACK_SLOTS]) {
      for (const slot of row) {
        for (const s of SIDES) {
          const u = state.sides[s].board[slot];
          if (u && u.hp > 0 && hasKw(u, 'first') === firstGroup) queue.push({ side: s, slot, uid: u.uid });
        }
      }
    }
  }
  for (const q of queue) {
    if (computeWinner(state)) break;
    const u = state.sides[q.side].board[q.slot];
    if (!u || u.uid !== q.uid || u.hp <= 0) continue;
    if (u.status.frost > 0) {
      u.status.frost -= 1;
      emit(events, { type: 'skip', side: q.side, slot: q.slot, uid: q.uid, reason: 'frost' });
      continue;
    }
    const hits = hasKw(u, 'double') ? 2 : 1;
    for (let h = 0; h < hits; h++) {
      const cur = state.sides[q.side].board[q.slot];
      if (!cur || cur.uid !== q.uid || cur.hp <= 0) break;
      if (computeWinner(state)) break;
      performAttack(state, q.side, q.slot, q.uid, events, h);
    }
  }
  emit(events, { type: 'combatEnd' });
  if (!computeWinner(state)) endOfRound(state, events);
  updateWinner(state, events);
  if (!state.winner) {
    advanceRound(state, events);
    updateWinner(state, events);
  }
  return events;
}

// Convenience: clone state for search
export function cloneState(state) { return structuredClone(state); }

// All legal actions for side (hand plays with target variants), used by AI and autoplay.
// opts.tactics = true additionally exposes tactical order actions (hold / charge / focus / move).
export function enumerateActions(state, sideName, opts = {}) {
  const out = [{ kind: 'end' }];
  if (state.winner) return out;
  const side = state.sides[sideName];
  for (let h = 0; h < side.hand.length; h++) {
    const inst = side.hand[h];
    const card = getCard(inst.cardId);
    const variant = getVariant(card, inst.upgraded);
    if (!card) continue;
    if (variant.unplayable) continue;
    if (variant.type === 'unit' && side.board.every((u) => u !== null)) continue;
    if (getPlayCost(state, sideName, h).cost > side.energy) continue;
    const mode = variant.target || 'none';
    const slot = variant.type === 'unit' ? autoPlaceSlot(state, sideName, variant) : null;
    if (variant.type === 'unit' && slot < 0) continue;
    if (mode === 'none') out.push({ kind: 'play', handIndex: h, target: null, ...(slot != null ? { slot } : {}) });
    else {
      for (const t of legalTargets(state, sideName, h)) out.push({ kind: 'play', handIndex: h, target: { side: t.side, slot: t.slot }, ...(slot != null ? { slot } : {}) });
    }
  }
  if (opts && opts.tactics) {
    const oppName = other(sideName);
    const opp = state.sides[oppName];
    for (let slot = 0; slot < 5; slot++) {
      const u = side.board[slot];
      if (!u || u.hp <= 0) continue;
      if (side.orderUsed?.[u.uid]) continue;
      out.push({ kind: 'order', slot, order: { kind: 'hold' } });
      if (unitRange(u) === 'melee') out.push({ kind: 'order', slot, order: { kind: 'charge' } });
      for (let tSlot = 0; tSlot < 5; tSlot++) {
        const t = opp.board[tSlot];
        if (!t || t.hp <= 0) continue;
        out.push({ kind: 'order', slot, order: { kind: 'focus', target: { side: oppName, slot: tSlot, uid: t.uid } } });
      }
      for (let toSlot = 0; toSlot < 5; toSlot++) {
        if (toSlot === slot) continue;
        const otherUnit = side.board[toSlot];
        // Swapping consumes the command of the friendly unit too; skip moves that would be rejected.
        if (otherUnit && (otherUnit.hp <= 0 || side.orderUsed?.[otherUnit.uid])) continue;
        out.push({ kind: 'move', fromSlot: slot, toSlot });
      }
    }
  }
  return out;
}

// Apply an AI/autoplay action descriptor. Returns result.
export function applyAction(state, sideName, action, events = null) {
  if (!action) return { ok: false, error: '无效行动', events: events || [] };
  if (action.kind === 'end') return { ok: true, events: events || [] };
  if (action.kind === 'order') {
    const order = action.order ? { ...action.order } : null;
    if (!order || !order.kind) return { ok: false, error: '未知指令', events: events || [] };
    if (order.kind === 'focus') {
      // Accept compact action descriptors ({ side, slot }) and resolve the uid from the live board.
      const t = order.target ? state.sides?.[order.target.side]?.board?.[order.target.slot] : null;
      if (t && !order.target.uid) order.target = { ...order.target, uid: t.uid };
    }
    const res = setUnitOrder(state, sideName, action.slot, order, events || []);
    return { ...res, events: events || [] };
  }
  if (action.kind === 'move') {
    const res = moveUnit(state, sideName, action.fromSlot, action.toSlot, events || []);
    return { ...res, events: events || [] };
  }
  if (action.kind !== 'play') return { ok: false, error: '未知行动', events: events || [] };
  return playCard(state, sideName, action.handIndex, action.target || null, events || [], action.slot != null ? action.slot : null);
}

export function sideHasActions(state, sideName) {
  return enumerateActions(state, sideName).length > 1;
}

/** Opening mulligan: put the chosen opening-hand cards aside, draw the same number, then shuffle the set-aside cards back into the deck. */
export function mulligan(state, sideName, indices = [], events = []) {
  const side = state.sides[sideName];
  if (!side || state.winner) return { ok: false, error: '战斗已结束' };
  if (side.mulliganUsed) return { ok: false, error: '已经换过牌了' };
  const uniq = [...new Set(indices)].filter((i) => Number.isInteger(i) && i >= 0 && i < side.hand.length).sort((a, b) => b - a);
  if (uniq.length > 4) return { ok: false, error: '最多换 4 张' };
  const aside = [];
  for (const i of uniq) aside.push(side.hand.splice(i, 1)[0]);
  for (let i = 0; i < aside.length; i++) drawCards(state, sideName, 1, events, true);
  for (const inst of aside) side.deck.push(inst);
  shuffleArr(side.deck, state);
  side.mulliganUsed = true;
  emit(events, { type: 'mulligan', side: sideName, n: aside.length });
  return { ok: true, replaced: aside.length };
}
