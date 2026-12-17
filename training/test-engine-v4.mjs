// KAMIDAI v4 regression test: 3-row board rules, unit roles, tactical AI action space, model compatibility.
// Run: node training/test-engine-v4.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBattle, runCombat, autoPlaceSlot, placementSlots, slotRow, slotColumn, slotLabel, FRONT_SLOTS, MID_SLOTS, BACK_SLOTS,
  enumerateActions, applyAction as apply, setUnitOrder, moveUnit, CARD_MAP, unitRole, UNIT_ROLES,
} from '../src/game/engine.js';
import { actionIndex, POLICY_SIZE, END_ACTION, ORDER_HOLD_BASE, ORDER_CHARGE_BASE, ORDER_FOCUS_BASE, ORDER_MOVE_BASE, STATE_FEATURE_SIZE, encodeState } from '../src/game/features.js';
import { planAITurn, planSearch, KamiNet, getNet, getNetInfo } from '../src/game/ai.js';
import { policyDistribution, describeAction } from '../src/game/policy.js';
import { estimateWinRate } from '../src/game/analysis.js';
import { rankedPresetDeck } from '../src/game/content.js';
import { simulateCampaignBattle } from '../src/game/route.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let uid = 0, passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; }
function eq(a, b, msg) { assert.deepEqual(a, b, msg); passed++; }
function mkUnit(over = {}) {
  return {
    uid: 't' + (++uid), cardId: 'test', name: over.name || 'T', atk: 2, hp: 5, maxHp: 5, shield: 0,
    kw: {}, status: { frost: 0, burn: 0, poison: 0, vuln: 0, weak: 0 }, tribe: 'none', cost: 2, range: 'melee',
    effects: [], token: false, upgraded: false, target: 'none', ...over,
  };
}
function mkState(playerBoard, enemyBoard) {
  // Build a real engine state, then overwrite the boards with deterministic test units.
  const st = createBattle({ seed: 1, player: { heroId: 'blade', deck: [], hp: 40, maxHp: 40 }, enemy: { heroId: 'oni', deck: [], hp: 40, maxHp: 40 } });
  st.winner = null; st.phase = 'planning';
  for (const side of ['player', 'enemy']) {
    st.sides[side].board = [null, null, null, null, null];
    st.sides[side].orders = {}; st.sides[side].orderUsed = {};
    st.sides[side].hand = []; st.sides[side].deck = [];
    st.sides[side].hp = 40; st.sides[side].shield = 0;
  }
  for (const [side, board] of [['player', playerBoard], ['enemy', enemyBoard]]) {
    for (const k of Object.keys(board || {})) st.sides[side].board[Number(k)] = board[k];
  }
  return st;
}
function firstAttackTarget(st, side = 'player') {
  const evs = [];
  runCombat(st, evs);
  const atk = evs.find((e) => e.type === 'attack' && e.side === side);
  return atk ? (atk.target.leader ? 'leader' : atk.target.slot) : null;
}

// ---------------- A. three-row board ----------------
eq(FRONT_SLOTS, [0, 1]); eq(MID_SLOTS, [2]); eq(BACK_SLOTS, [3, 4]);
eq([0, 1, 2, 3, 4].map(slotRow), ['front', 'front', 'mid', 'back', 'back']);
eq([0, 1, 2, 3, 4].map(slotColumn), [0, 2, 1, 0, 2]);
eq([0, 1, 2, 3, 4].map(slotLabel), ['前排1', '前排2', '中排1', '后排1', '后排2']);

{
  const st = mkState({}, {});
  const ranged = { range: 'ranged', keywords: [] };
  const melee = { range: 'melee', keywords: [] };
  const guardRanged = { range: 'ranged', keywords: [{ k: 'guard', v: 1 }] };
  const ro = [], mo = [];
  for (let i = 0; i < 5; i++) { const s = autoPlaceSlot(st, 'player', ranged); ro.push(s); st.sides.player.board[s] = mkUnit(); }
  for (const u of [...st.sides.player.board]) { void u; }
  st.sides.player.board = [null, null, null, null, null];
  for (let i = 0; i < 5; i++) { const s = autoPlaceSlot(st, 'player', melee); mo.push(s); st.sides.player.board[s] = mkUnit(); }
  eq(ro, [3, 4, 2, 0, 1], 'ranged prefers back -> mid -> front');
  eq(mo, [0, 1, 2, 3, 4], 'melee prefers front -> mid -> back');
  st.sides.player.board = [null, null, null, null, null];
  eq(autoPlaceSlot(st, 'player', guardRanged), 0, 'ranged guard is placed on the front line');
  eq(placementSlots(mkState({}, {}), 'player').map((p) => p.row), ['front', 'front', 'mid', 'back', 'back']);
}

// melee: front -> mid -> back, one line at a time
eq(firstAttackTarget(mkState({ 0: mkUnit() }, { 2: mkUnit({ name: 'MID' }), 3: mkUnit({ name: 'BACK' }) })), 2, 'melee reaches mid when front empty');
eq(firstAttackTarget(mkState({ 0: mkUnit() }, { 0: mkUnit(), 2: mkUnit(), 3: mkUnit() })), 0, 'melee stops at front');
eq(firstAttackTarget(mkState({ 0: mkUnit() }, { 3: mkUnit() })), 3, 'melee reaches back only after front/mid cleared');
// ranged: back -> mid -> front
eq(firstAttackTarget(mkState({ 3: mkUnit({ range: 'ranged' }) }, { 0: mkUnit(), 2: mkUnit(), 4: mkUnit() })), 4, 'ranged snipes back first');
eq(firstAttackTarget(mkState({ 3: mkUnit({ range: 'ranged' }) }, { 0: mkUnit(), 2: mkUnit() })), 2, 'ranged reaches mid when back empty');
eq(firstAttackTarget(mkState({ 3: mkUnit({ range: 'ranged' }) }, { 1: mkUnit() })), 1, 'ranged falls back to front');
// same-column tie-break (left/right columns)
eq(firstAttackTarget(mkState({ 3: mkUnit({ range: 'ranged' }) }, { 3: mkUnit(), 4: mkUnit() })), 3, 'same-column tie-break left');
eq(firstAttackTarget(mkState({ 4: mkUnit({ range: 'ranged' }) }, { 3: mkUnit(), 4: mkUnit() })), 4, 'same-column tie-break right');
// guards override row order and focus
eq(firstAttackTarget(mkState({ 0: mkUnit() }, { 0: mkUnit(), 4: mkUnit({ kw: { guard: true } }) })), 4, 'guard overrides rows');
{
  const st = mkState({ 0: mkUnit() }, { 0: mkUnit(), 4: mkUnit({ name: 'GUARD', kw: { guard: true } }) });
  eq(setUnitOrder(st, 'player', 0, { kind: 'focus', target: { side: 'enemy', slot: 0, uid: st.sides.enemy.board[0].uid } }).ok, true);
  eq(firstAttackTarget(st), 4, 'guard overrides focus on a non-guard');
}
// focus obeys legal-row pool
{
  let st = mkState({ 0: mkUnit() }, { 2: mkUnit(), 3: mkUnit({ name: 'BACK' }) });
  setUnitOrder(st, 'player', 0, { kind: 'focus', target: { side: 'enemy', slot: 3, uid: st.sides.enemy.board[3].uid } });
  eq(firstAttackTarget(st), 2, 'melee focus outside legal row pool is ignored');
  st = mkState({ 0: mkUnit() }, { 0: mkUnit({ hp: 1 }), 1: mkUnit({ hp: 9 }) });
  setUnitOrder(st, 'player', 0, { kind: 'focus', target: { side: 'enemy', slot: 1, uid: st.sides.enemy.board[1].uid } });
  eq(firstAttackTarget(st), 1, 'focus inside legal row pool is honored');
  st = mkState({ 3: mkUnit({ range: 'ranged' }) }, { 0: mkUnit(), 4: mkUnit() });
  setUnitOrder(st, 'player', 3, { kind: 'focus', target: { side: 'enemy', slot: 0, uid: st.sides.enemy.board[0].uid } });
  eq(firstAttackTarget(st), 4, 'ranged focus outside legal row pool is ignored');
}
// hold / charge / move
{
  let st = mkState({ 0: mkUnit({ atk: 4 }) }, { 0: mkUnit({ hp: 20, maxHp: 20, atk: 0 }) });
  eq(setUnitOrder(st, 'player', 0, { kind: 'charge' }).ok, true);
  const evs = []; runCombat(st, evs);
  eq(evs.find((e) => e.type === 'attack' && e.side === 'player').damage, 6, 'charge adds +2 attack');
  st = mkState({ 0: mkUnit({ atk: 4 }) }, { 0: mkUnit({ hp: 20, maxHp: 20, atk: 0 }) });
  eq(setUnitOrder(st, 'player', 0, { kind: 'hold' }).ok, true);
  eq(st.sides.player.board[0].shield, 2);
  const e2 = []; runCombat(st, e2);
  eq(e2.some((e) => e.type === 'attack' && e.side === 'player'), false, 'hold skips the unit attack');
  eq(setUnitOrder(mkState({ 3: mkUnit({ range: 'ranged' }) }, {}), 'player', 3, { kind: 'charge' }).ok, false, 'ranged cannot charge');
  st = mkState({ 0: mkUnit({ name: 'A' }), 1: mkUnit({ name: 'B', range: 'ranged' }) }, {});
  const ev = [];
  eq(moveUnit(st, 'player', 0, 2, ev).ok, true);
  eq(st.sides.player.board[2].name, 'A');
  eq(ev[0].toRow, 'mid'); eq(ev[0].toLabel, '中排1');
  eq(moveUnit(st, 'player', 0, 2, []).ok, false, 'moved unit cannot be ordered again');
}

// ---------------- B. roles ----------------
eq(unitRole({ kw: { guard: true }, range: 'ranged' }), 'guard');
eq(unitRole({ kw: { stealth: true }, range: 'melee' }), 'assassin');
eq(unitRole({ kw: { double: true }, range: 'ranged' }), 'assassin');
eq(unitRole({ kw: {}, range: 'ranged' }), 'archer');
eq(unitRole({ kw: { spellpower: 1 }, range: 'melee' }), 'caster');
eq(unitRole({ kw: { thunder: 2 }, range: 'ranged' }), 'caster');
eq(unitRole({ kw: {}, range: 'melee' }), 'swordsman');
eq(unitRole({ keywords: [{ k: 'guard', v: 1 }], range: 'melee' }), 'guard');
ok(UNIT_ROLES.guard.name === '守卫' && UNIT_ROLES.archer.name === '弓手' && UNIT_ROLES.assassin.name === '刺客' && UNIT_ROLES.caster.name === '术士' && UNIT_ROLES.swordsman.name === '剑士');

// ---------------- C. action space & tactical AI ----------------
{
  const st = mkState({ 0: mkUnit({ name: 'S0' }), 2: mkUnit({ name: 'S2', range: 'ranged' }) }, { 1: mkUnit(), 3: mkUnit() });
  st.sides.player.energy = 0; st.sides.player.hand = [];
  eq(enumerateActions(st, 'player').length, 1, 'default enumerateActions keeps end-only behavior');
  const acts = enumerateActions(st, 'player', { tactics: true });
  eq(acts.filter((a) => a.kind === 'order' && a.order.kind === 'hold').length, 2);
  eq(acts.filter((a) => a.kind === 'order' && a.order.kind === 'charge').length, 1);
  eq(acts.filter((a) => a.kind === 'order' && a.order.kind === 'focus').length, 4);
  eq(acts.filter((a) => a.kind === 'move').length, 8);
  const seen = new Set();
  for (const a of acts) { const i = actionIndex(a, 'player'); ok(i >= 0 && i < POLICY_SIZE && !seen.has(i), 'unique action index'); seen.add(i); }
  eq(POLICY_SIZE, 144); eq(END_ACTION, 88); eq(STATE_FEATURE_SIZE, 404);
  eq(encodeState(st, 'player').length, 404);
  eq(actionIndex({ kind: 'order', slot: 2, order: { kind: 'hold' } }, 'player'), ORDER_HOLD_BASE + 2);
  eq(actionIndex({ kind: 'order', slot: 2, order: { kind: 'charge' } }, 'player'), ORDER_CHARGE_BASE + 2);
  eq(actionIndex({ kind: 'order', slot: 1, order: { kind: 'focus', target: { side: 'enemy', slot: 3 } } }, 'player'), ORDER_FOCUS_BASE + 8);
  eq(actionIndex({ kind: 'order', slot: 1, order: { kind: 'focus', target: { side: 'player', slot: 3 } } }, 'player'), -1);
  eq(actionIndex({ kind: 'move', fromSlot: 4, toSlot: 2 }, 'player'), ORDER_MOVE_BASE + 18);
  eq(actionIndex({ kind: 'move', fromSlot: 2, toSlot: 4 }, 'player'), ORDER_MOVE_BASE + 11);
  const s2 = mkState({ 0: mkUnit(), 1: mkUnit() }, { 1: mkUnit() });
  eq(apply(s2, 'player', { kind: 'order', slot: 0, order: { kind: 'hold' } }, []).ok, true);
  eq(apply(s2, 'player', { kind: 'order', slot: 0, order: { kind: 'charge' } }, []).ok, false, 'second order on same unit is rejected');
  eq(apply(s2, 'player', { kind: 'order', slot: 1, order: { kind: 'focus', target: { side: 'enemy', slot: 1 } } }, []).ok, true, 'compact focus target resolves uid');
  const s3 = mkState({ 0: mkUnit(), 1: mkUnit() }, {});
  eq(apply(s3, 'player', { kind: 'move', fromSlot: 0, toSlot: 2 }, []).ok, true);
  eq(apply(s3, 'player', { kind: 'move', fromSlot: 2, toSlot: 4 }, []).ok, false);
}

// model compatibility: old 89-action model must be rejected; current exported model must load with 144 actions
{
  const oldPath = path.join(__dirname, 'artifacts', 'kaminet_3.json');
  if (fs.existsSync(oldPath)) {
    const oldNet = new KamiNet(JSON.parse(fs.readFileSync(oldPath, 'utf8')));
    eq(oldNet.ok, false, 'legacy 89-action KamiNet is rejected gracefully');
  }
  const net = getNet();
  ok(net && net.ok, 'current KamiNet loads');
  eq(net.arch.policy, POLICY_SIZE, 'current KamiNet policy head covers the tactical action space');
  eq(net.arch.input, STATE_FEATURE_SIZE);
  eq(getNetInfo().version, '4');
}

// default planAITurn (route.js callers) never emits tactical kinds; tactics:true does and is executable
{
  const mkBattle = (seed) => createBattle({ seed, player: { heroId: 'blade', deck: rankedPresetDeck('blade', 'iai'), hp: 36, maxHp: 36 }, enemy: { heroId: 'oni', deck: rankedPresetDeck('oni', 'rage'), hp: 36, maxHp: 36 } });
  let defaultTactical = 0, tacticsPlans = 0, tacticalPlans = 0, appliedOrders = 0, appliedMoves = 0, errs = 0;
  for (let seed = 900; seed < 912; seed++) {
    for (const side of ['player', 'enemy']) {
      for (const mode of [{}, { tactics: true }]) {
        const st = mkBattle(seed);
        const plan = planAITurn(st, side, 3, { ...mode });
        if (!mode.tactics && plan.some((a) => a.kind !== 'play' && a.kind !== 'end')) defaultTactical++;
        if (mode.tactics) {
          tacticsPlans++;
          if (plan.some((a) => a.kind === 'order' || a.kind === 'move')) tacticalPlans++;
        }
      }
    }
  }
  eq(defaultTactical, 0, 'default planAITurn emits no tactical actions');
  ok(tacticsPlans > 0, 'tactics plans computed');
  // full games with tactical AI on both sides
  for (let seed = 1; seed <= 8; seed++) {
    const st = mkBattle(seed);
    let g = 0;
    while (!st.winner && g++ < 40) {
      for (const side of ['player', 'enemy']) {
        if (st.winner) break;
        const plan = planAITurn(st, side, side === 'player' ? 4 : 3, { tactics: true });
        for (const a of plan) {
          if (st.winner) break;
          if (a.kind === 'order') appliedOrders++;
          if (a.kind === 'move') appliedMoves++;
          const r = apply(st, side, a, null);
          if (!r.ok) { errs++; break; }
        }
      }
      if (!st.winner) runCombat(st, null);
    }
  }
  eq(errs, 0, 'tactical AI plans apply cleanly in full games');
  ok(appliedOrders > 0 && appliedMoves > 0, 'AI actually issues orders and moves');
  console.log(`  tactical plans seen: ${tacticalPlans}/${tacticsPlans} (opening states); applied orders=${appliedOrders} moves=${appliedMoves}`);
  // policy.js descriptions / distribution / highlight data
  const st = mkState({ 0: mkUnit({ name: 'A' }) }, { 1: mkUnit({ name: 'B' }) });
  const dist = policyDistribution(st, 'player', {});
  ok(dist.candidates.some((c) => c.action.kind === 'order'), 'policy distribution enumerates orders');
  ok(describeAction(st, 'player', { kind: 'order', slot: 0, order: { kind: 'hold' } }).main.includes('固守'));
  ok(describeAction(st, 'player', { kind: 'order', slot: 0, order: { kind: 'focus', target: { side: 'enemy', slot: 1 } } }).targetText.includes('B'));
  ok(describeAction(st, 'player', { kind: 'move', fromSlot: 0, toSlot: 2 }).targetText.includes('中排'));
}

// analysis + route default caller still work
{
  const st = createBattle({ seed: 31, player: { heroId: 'blade', deck: rankedPresetDeck('blade', 'iai'), hp: 36, maxHp: 36 }, enemy: { heroId: 'oni', deck: rankedPresetDeck('oni', 'rage'), hp: 36, maxHp: 36 } });
  const wr = estimateWinRate(st, 'player');
  ok(typeof wr === 'number' && wr >= 1 && wr <= 99, 'win-rate estimate works with retrained value head');
  const res = simulateCampaignBattle({ heroId: 'blade', deck: rankedPresetDeck('blade', 'iai'), relics: [], hp: 36, maxHp: 36, actIdx: 0, floorIdx: 3, nodeType: 'battle', seed: 12345, ease: 0, playerLevel: 5 });
  ok(res && (res.winner === 'player' || res.winner === 'enemy' || res.winner === 'draw'), 'route simulation (default planAITurn caller) still runs');
}

console.log(`ALL v4 CHECKS PASSED (${passed} assertions)`);
