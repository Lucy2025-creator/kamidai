#!/usr/bin/env node
// scripts/analyze-cards.mjs — KAMIDAI 卡牌平衡 / 费用效率分析（KamiNet value head + 真实战斗引擎）
//
// 用法:
//   node scripts/analyze-cards.mjs [--seeds 8] [--seed 20261215] [--no-upgraded]
//                                  [--out training/artifacts/card_balance.json]
//                                  [--md training/artifacts/card_balance.md]
//
// 方法概览（详见脚本末尾生成的 md 报告与 json.meta.methodology）:
//   1) 对每张可收藏、可打出的卡牌（单位/法术/装备；跳过衍生 token、诅咒、unplayable），
//      构造同一个“中期基准状态”：第 7 回合，双方主将 36 血、7 能量、无遗物/修正；
//      双方场上各有 3 个无关键词/无效果的木桩（妖狐 5/6、受伤的式神 4/3(上限 5)、精怪 3/5 远程，费用记 3）；
//      我方手牌 = 待测牌 + 4 张固定填充牌，敌方 5 张固定牌；牌库各 15 张；我方墓地预置 2 张真实单位供复活类效果使用。
//   2) 不修改任何全局卡牌数据；每次评估都 cloneState 出新状态，再经真实引擎 playCard / runCombat。
//   3) 指标:
//      - winRateDelta（主指标，百分点）：出牌结算后把能量还原到基准 7，与“空过对照”（仅移除此牌、无效果、能量仍为 7）
//        的 estimateWinRate 之差。能量归一化用于抵消值网络对“剩余能量”的强偏置（训练旧规则导致，见报告局限），
//        因此该指标衡量的是“这张牌结算后的即时净效果”，与费用无关，便于统一比较后再除以费用。
//      - deltaPerCost = winRateDelta / 费用（0 费为 null）。
//      - immediateDelta = 出牌前 → 出牌后（不还原能量）的胜率差；受剩余能量偏置影响，仅作诊断。
//      - realizedDelta = 出牌并结算一回合（战斗 + 进入下一回合）后的胜率 − 不出牌同样结算后的胜率（不出牌方保留手牌）；
//        覆盖亡语/攻击/回合结束等延迟效果，是“出一张牌 vs 留着不出、过一回合”的实现价值。
//      - 随机效果按多个固定种子取均值，并报告标准差 / 标准误。
//   4) 建议费用（启发式）:
//      对全部有效卡牌拟合 OLS: winRateDelta = a + b * cost；referenceDelta = a + b * cost；
//      powerScore = (winRateDelta - referenceDelta) / 残差σ；suggestedCost = clamp(round((winRateDelta - a) / b), 0, 7)；
//      |powerScore| >= 1 分别标 overpowered / underpowered，否则 balanced。白板单位基准另用“费用中位身材”的合成探针评估。
//   5) 合理性检查（脚本每次都会运行并写入输出）:
//      镜像基准胜率≈50；白板探针随费用单调；5 费强牌 > 1 费弱牌 / 1 费白板；升级版整体高于原版等。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARDS, CARD_MAP } from '../src/game/cards.js';
import {
  createBattle, makeInst, makeUnitFromCard, getVariant, getPlayCost, canPlay, legalTargets,
  playCard, cloneState, runCombat, autoPlaceSlot,
} from '../src/game/engine.js';
import { estimateWinRate, WIN_RATE_MODEL } from '../src/game/analysis.js';
import { getNet, getNetInfo } from '../src/game/ai.js';
import { HEROES, RARITY_INFO } from '../src/game/content.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const HELP = `KAMIDAI 卡牌平衡分析（KamiNet value head + 真实引擎）

用法:
  node scripts/analyze-cards.mjs [options]

选项:
  --seeds N        每张牌的随机种子数量（默认 8，范围 1-32）
  --seed N         基础种子（默认 20261215；决定所有种子序列，保证可复现）
  --no-upgraded    跳过升级版（up）评估（默认基础版 + 升级版都评估）
  --out PATH       JSON 输出路径（默认 training/artifacts/card_balance.json）
  --md PATH        Markdown 报告输出路径（默认 training/artifacts/card_balance.md）
  --help, -h       显示本帮助

输出:
  training/artifacts/card_balance.json   全量逐卡指标、聚合、排名、白板基准、合理性检查
  training/artifacts/card_balance.md     中文报告（含 TOP 30 超模/亏模）
`;
function rawOpt(name) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return undefined;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
function strOpt(name, def) {
  const v = rawOpt(name);
  return typeof v === 'string' && v.length ? v : def;
}
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const SEED_COUNT = Math.max(1, Math.min(32, Number.parseInt(strOpt('seeds', '8'), 10) || 8));
const BASE_SEED = (Number.parseInt(strOpt('seed', '20261215'), 10) || 20261215) | 0;
const INCLUDE_UPGRADED = !process.argv.includes('--no-upgraded');
const OUT_JSON = path.resolve(ROOT, strOpt('out', 'training/artifacts/card_balance.json'));
const OUT_MD = path.resolve(ROOT, strOpt('md', 'training/artifacts/card_balance.md'));
const STARTED_AT = Date.now();

// ---------------------------------------------------------------------------
// Reference state configuration (documented in the report / JSON meta)
// ---------------------------------------------------------------------------
const REF_ROUND = 7;
const REF_ENERGY = 7; // max card cost in the pool (7), so every card is playable in the identical setup
const REF_HP = 36;
const REF_SEED = 20261215;
const REF_DECK_SIZE = 15;
const REF_SAMPLES_DEFAULT = SEED_COUNT;
const FLAG_Z = 1.0;
const BALANCE_SCHEMA = 'card-balance-v1';

// Fixed hand / deck cards (all real, neutral, mid-cost cards; they are never played in the reference state,
// only their hand features and drawn-card identities matter to the value head).
const HAND_FILLERS = ['neutral_spirit_u05', 'neutral_caravan_u05', 'neutral_caravan_s05', 'neutral_yokai_g03'];
const EXTRA_FILLER = 'neutral_ronin_u07';
const DECK_CYCLE = [EXTRA_FILLER, ...HAND_FILLERS];
// Non-empty graveyard for revive effects. Two identical real 4-cost units keep revive deterministic.
const REVIVE_POOL = ['neutral_ronin_u09', 'neutral_ronin_u09'];
const PROBE_HOLDER = EXTRA_FILLER;

// Vanilla stumps built from real targetless low-cost units from CARD_MAP; stats, cost, keywords and effects
// are overwritten to neutral fixed values. Tribe is kept so tribal-buff cards have a legal/relevant target.
const STUMP_COST = 3;
const BOARD_STUMPS = [
  { slot: 0, sourceCardId: 'shrine_prayer_u01', name: '白板木桩·妖狐', atk: 5, hp: 6, maxHp: 6, tribe: '妖狐', range: 'melee' },
  { slot: 1, sourceCardId: 'onmyo_shikigami_u01', name: '白板木桩·式神(受伤)', atk: 4, hp: 3, maxHp: 5, tribe: '式神', range: 'melee' },
  { slot: 3, sourceCardId: 'neutral_yokai_u01', name: '白板木桩·精怪', atk: 3, hp: 5, maxHp: 5, tribe: '精怪', range: 'ranged' },
];

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------
const HERO_NAMES = { ...Object.fromEntries(Object.values(HEROES).map((h) => [h.id, h.name])), neutral: '中立' };
const HERO_ORDER = ['blade', 'shrine', 'oni', 'onmyo', 'shinobi', 'neutral'];
const ARCH_NAMES = {};
for (const h of Object.values(HEROES)) for (const [k, v] of Object.entries(h.archetypes || {})) ARCH_NAMES[`${h.id}:${k}`] = v.name;
Object.assign(ARCH_NAMES, { 'neutral:yokai': '妖怪', 'neutral:ronin': '浪人', 'neutral:caravan': '商队', 'neutral:spirit': '精怪' });
const TYPE_NAMES = { unit: '单位', spell: '法术', gear: '装备' };
const RARITY_NAMES = Object.fromEntries(RARITY_INFO.map((r) => [r.idx, r.name]));
const CAVEAT_LABELS = {
  'energy-effects': '含能量/上限效果，主指标未计入（值网络能量特征异常）',
  'delayed-triggers': '含亡语/攻击/回合结束等延迟效果，主指标只计登场效果，参考 realizedDelta',
  random: '含随机效果，已按多颗种子取均值与方差',
  'tribal-buff': '部落增益只命中基准场上对应木桩（妖狐/式神/精怪各 1）',
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
function rnd(v, d = 2) {
  if (!isNum(v)) return null;
  const f = 10 ** d;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}
function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null; }
function quantile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}
function describe(arr) {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, stdDev: null, stdErr: null, min: null, max: null, median: null };
  const m = mean(arr);
  const variance = arr.reduce((a, v) => a + (v - m) * (v - m), 0) / n;
  const sd = Math.sqrt(variance);
  return { n, mean: m, stdDev: sd, stdErr: sd / Math.sqrt(n), min: Math.min(...arr), max: Math.max(...arr), median: quantile(arr, 0.5) };
}
function makeSeeds(n, baseSeed) {
  // Deterministic 32-bit stream (mulberry32-style, independent of engine RNG use).
  let a = baseSeed | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) & 0x7fffffff) || 1;
  };
  const playSeeds = [], combatSeeds = [];
  for (let i = 0; i < n; i++) { playSeeds.push(next()); combatSeeds.push(next()); }
  return { playSeeds, combatSeeds };
}
const SEEDS = makeSeeds(REF_SAMPLES_DEFAULT, BASE_SEED);

// ---------------------------------------------------------------------------
// Card pool
// ---------------------------------------------------------------------------
const PLAYABLE_CARDS = CARDS
  .filter((c) => c.collectible && !c.unplayable && !c.token && ['unit', 'spell', 'gear'].includes(c.type))
  .slice()
  .sort((a, b) => a.cost - b.cost || HERO_ORDER.indexOf(a.hero) - HERO_ORDER.indexOf(b.hero)
    || String(a.archetype || '').localeCompare(String(b.archetype || '')) || a.id.localeCompare(b.id));

function validateInputs() {
  const missing = [];
  for (const id of [...HAND_FILLERS, EXTRA_FILLER, ...DECK_CYCLE, ...REVIVE_POOL, ...BOARD_STUMPS.map((b) => b.sourceCardId)]) {
    if (!CARD_MAP[id]) missing.push(id);
  }
  if (missing.length) throw new Error('Missing reference-state cards: ' + [...new Set(missing)].join(', '));
  for (const b of BOARD_STUMPS) {
    const c = CARD_MAP[b.sourceCardId];
    if (c.type !== 'unit' || (c.target && c.target !== 'none')) throw new Error(`Board stump source ${b.sourceCardId} must be a targetless unit`);
  }
  for (const id of REVIVE_POOL) if (CARD_MAP[id].type !== 'unit') throw new Error(`Revive pool card ${id} must be a unit`);
  const net = getNet();
  if (!net || !net.ok) throw new Error('KamiNet value head is unavailable (getNet() failed)');
}

// ---------------------------------------------------------------------------
// Reference state construction
// ---------------------------------------------------------------------------
function resetSide(side) {
  Object.assign(side, {
    hp: REF_HP, maxHp: REF_HP, shield: 0, energy: REF_ENERGY, energyMaxMod: 0,
    spellDiscUsed: false, unitDiscUsed: false, mulliganUsed: false, orders: {}, orderUsed: {},
    deck: [], hand: [], discard: [], exhausted: [], board: [null, null, null, null, null], dead: [], fatigue: 0,
    mods: [], relics: [], status: { vuln: 0, weak: 0, burn: 0, poison: 0, frost: 0 },
  });
}

function makeStump(state, sideName, spec) {
  const base = CARD_MAP[spec.sourceCardId];
  const u = makeUnitFromCard(state, sideName, base, false, {});
  u.name = spec.name;
  u.atk = spec.atk; u.hp = spec.hp; u.maxHp = spec.maxHp; u.shield = 0;
  u.kw = {}; u.effects = []; u.keywordList = [];
  u.status = { frost: 0, burn: 0, poison: 0, vuln: 0, weak: 0 };
  u.tribe = spec.tribe; u.cost = STUMP_COST; u.range = spec.range;
  u.hero = 'none'; u.archetype = 'token'; u.target = 'none';
  u.upgraded = false; u.token = false;
  return u;
}

/**
 * Build a fresh reference state with the test card at hand index 0 (or no test card for the mirror check).
 * NOTE: never mutates CARD_MAP / CARDS / shared engine globals.
 */
function buildReferenceState(testCardId = null, upgraded = false) {
  const state = createBattle({
    seed: REF_SEED, kind: 'card-balance',
    player: { heroId: 'blade', leaderName: '基准玩家', deck: DECK_CYCLE.slice(), hp: REF_HP, maxHp: REF_HP },
    enemy: { heroId: 'blade', leaderName: '基准对手', deck: DECK_CYCLE.slice(), hp: REF_HP, maxHp: REF_HP },
  });
  state.round = REF_ROUND;
  state.winner = null;
  state.phase = 'planning';
  state.log = [];
  state.lastDiscard = [];
  state.rng = REF_SEED;
  for (const s of ['player', 'enemy']) resetSide(state.sides[s]);

  for (const spec of BOARD_STUMPS) {
    state.sides.player.board[spec.slot] = makeStump(state, 'player', spec);
    state.sides.enemy.board[spec.slot] = makeStump(state, 'enemy', spec);
  }

  const P = state.sides.player, E = state.sides.enemy;
  const enemyHandIds = [...HAND_FILLERS, EXTRA_FILLER];
  const playerHandIds = testCardId ? [testCardId, ...HAND_FILLERS] : enemyHandIds;
  P.hand = playerHandIds.map((id, i) => makeInst(state, id, testCardId != null && i === 0 ? !!upgraded : false));
  E.hand = enemyHandIds.map((id) => makeInst(state, id, false));

  P.deck = Array.from({ length: REF_DECK_SIZE }, (_, i) => makeInst(state, DECK_CYCLE[i % DECK_CYCLE.length], false));
  E.deck = Array.from({ length: REF_DECK_SIZE }, (_, i) => makeInst(state, DECK_CYCLE[i % DECK_CYCLE.length], false));
  P.dead = REVIVE_POOL.map((id) => ({ cardId: id, upgraded: false, token: false }));
  E.dead = REVIVE_POOL.map((id) => ({ cardId: id, upgraded: false, token: false }));
  return state;
}

// ---------------------------------------------------------------------------
// Target selection (deterministic, effect-aware; see report for the rule)
// ---------------------------------------------------------------------------
function playEffects(variant) {
  return (variant.effects || []).filter((e) => !e.when || e.when === 'play');
}
function targetScore(state, sideName, variant, t) {
  const u = state.sides[t.side]?.board?.[t.slot];
  if (!u) return -Infinity;
  const targeted = playEffects(variant).filter((e) => e.tgt === 'target');
  const isEnemy = t.side !== sideName;
  if (isEnemy) {
    const destroy = targeted.find((e) => e.op === 'destroy');
    if (destroy) {
      const condOk = !destroy.cond || (destroy.cond === 'damaged' && u.hp < u.maxHp);
      const costOk = destroy.maxCost == null || (u.cost || 0) <= destroy.maxCost;
      return (condOk && costOk ? 1e6 : 0) + u.atk * 2 + u.hp;
    }
    // damage / status: hit the biggest threat, slight preference for already damaged units
    return u.atk * 1.3 + u.hp + (u.maxHp - u.hp) * 0.2;
  }
  const hasSacrifice = targeted.some((e) => e.op === 'sacrifice');
  if (hasSacrifice) return -(u.atk * 1.2 + u.hp + (u.maxHp - u.hp) * 0.2); // sacrifice the weakest ally
  const hasBuff = targeted.some((e) => e.op === 'buff' || e.op === 'gainKeyword');
  if (hasBuff) return u.atk * 1.3 + u.hp + (u.maxHp - u.hp) * 0.4; // buff / equip the strongest ally
  return (u.maxHp - u.hp) * 3 + u.atk * 0.5 + u.hp; // shield / heal the most damaged ally
}
function rankTargets(state, sideName, handIndex, variant) {
  const ts = legalTargets(state, sideName, handIndex);
  const sideOrder = (t) => (t.side === sideName ? 1 : 0);
  return ts
    .map((t) => ({ ...t, score: targetScore(state, sideName, variant, t) }))
    .sort((a, b) => (b.score - a.score) || (sideOrder(a) - sideOrder(b)) || (a.slot - b.slot));
}

// ---------------------------------------------------------------------------
// Evaluation of one card / one variant
// ---------------------------------------------------------------------------
function emptyMetrics(error, extra = {}) {
  return {
    error: error || 'unknown', winRateDelta: null, deltaPerCost: null, stdDev: null, stdErr: null, samples: 0,
    immediateDelta: null, immediateEffectDelta: null, nullPlayDelta: null, realizedDelta: null,
    ...extra,
  };
}

/**
 * Evaluate a card variant (base or upgraded) in the reference state.
 * Returns primary net-effect metrics plus immediate / realized / null-play diagnostics.
 */
function evaluateVariant(cardId, upgraded) {
  const card = CARD_MAP[cardId];
  if (!card) return emptyMetrics('missing-card');
  let template;
  try { template = buildReferenceState(cardId, upgraded); } catch (e) { return emptyMetrics('build-failed: ' + (e && e.message)); }
  const variant = getVariant(card, upgraded);
  const costInfo = getPlayCost(template, 'player', 0);
  const playCost = costInfo.cost;
  let baseEnergy = template.sides.player.energy;
  let energyAdjusted = false;
  if (playCost > baseEnergy) { baseEnergy = playCost; template.sides.player.energy = baseEnergy; energyAdjusted = true; }
  const winRateBefore = estimateWinRate(template, 'player');
  if (winRateBefore == null) return emptyMetrics('estimate-before-failed');

  // Pick target / placement using the real canPlay/legalTargets API.
  let selectedTarget = null;
  let check = null;
  const mode = variant.target || 'none';
  if (mode === 'none') {
    check = canPlay(template, 'player', 0, null, null);
    if (!check.ok) return emptyMetrics('canPlay: ' + check.error, { winRateBefore });
  } else {
    const ranked = rankTargets(template, 'player', 0, variant);
    if (!ranked.length) return emptyMetrics('no-legal-target', { winRateBefore });
    for (const t of ranked) {
      const cand = { side: t.side, slot: t.slot };
      const c = canPlay(template, 'player', 0, cand, null);
      if (c.ok) { selectedTarget = cand; check = c; break; }
    }
    if (!check) return emptyMetrics('no-playable-target', { winRateBefore });
  }
  const playSlot = Number.isInteger(check.placeSlot) && check.placeSlot >= 0 ? check.placeSlot : null;

  // Control for the primary metric: cost and hand loss are neutralised (energy stays at baseEnergy).
  const control = cloneState(template);
  control.sides.player.hand.splice(0, 1);
  const winRateControl = estimateWinRate(control, 'player');
  if (winRateControl == null) return emptyMetrics('estimate-control-failed', { winRateBefore });

  // Null-play immediate control: card removed AND cost paid (used to expose the energy bias in immediateDelta).
  const nullPlay = cloneState(control);
  nullPlay.sides.player.energy = baseEnergy - playCost;
  const winRateNullPlay = estimateWinRate(nullPlay, 'player');
  if (winRateNullPlay == null) return emptyMetrics('estimate-nullplay-failed', { winRateBefore, winRateControl });

  const net = [], immediate = [], immediateEffect = [], realized = [], afterImmediateList = [], afterTurnList = [], notPlayTurnList = [];
  let seedErrors = 0, lastError = null;
  const { playSeeds, combatSeeds } = SEEDS;
  for (let i = 0; i < playSeeds.length; i++) {
    try {
      const s = cloneState(template);
      s.rng = playSeeds[i] | 0;
      const res = playCard(s, 'player', 0, selectedTarget, [], null);
      if (!res.ok) { seedErrors++; lastError = 'playCard: ' + res.error; continue; }
      const wrImmediate = estimateWinRate(s, 'player');
      const energyAfterPlay = s.sides.player.energy;
      // Primary metric: restore the reference energy (7), so the value head's resource-hoarding bias cancels.
      s.sides.player.energy = baseEnergy;
      const wrNormalized = estimateWinRate(s, 'player');
      s.sides.player.energy = energyAfterPlay; // restore actual play energy for the realized turn
      if (wrImmediate == null || wrNormalized == null) { seedErrors++; lastError = 'estimate-after-failed'; continue; }

      if (!s.winner) {
        s.rng = combatSeeds[i] | 0;
        runCombat(s, []);
      }
      const wrAfterTurn = estimateWinRate(s, 'player');

      const n = cloneState(template);
      n.rng = combatSeeds[i] | 0;
      if (!n.winner) runCombat(n, []);
      const wrNotPlayTurn = estimateWinRate(n, 'player');
      if (wrAfterTurn == null || wrNotPlayTurn == null) { seedErrors++; lastError = 'estimate-turn-failed'; continue; }

      net.push(wrNormalized - winRateControl);
      immediate.push(wrImmediate - winRateBefore);
      immediateEffect.push(wrImmediate - winRateNullPlay);
      realized.push(wrAfterTurn - wrNotPlayTurn);
      afterImmediateList.push(wrImmediate);
      afterTurnList.push(wrAfterTurn);
      notPlayTurnList.push(wrNotPlayTurn);
    } catch (e) {
      seedErrors++;
      lastError = 'exception: ' + (e && e.message ? e.message : String(e));
    }
  }
  if (!net.length) return emptyMetrics(lastError || 'no-samples', { winRateBefore, winRateControl, winRateNullPlay });

  const ns = describe(net), im = describe(immediate), rl = describe(realized);
  const winRateDelta = ns.mean;
  return {
    error: null,
    winRateDelta: rnd(winRateDelta, 2),
    deltaPerCost: playCost > 0 ? rnd(winRateDelta / playCost, 2) : null,
    stdDev: rnd(ns.stdDev, 2),
    stdErr: rnd(ns.stdErr, 2),
    samples: ns.n,
    seedErrors,
    minDelta: rnd(ns.min, 2),
    maxDelta: rnd(ns.max, 2),
    immediateDelta: rnd(im.mean, 2),
    immediateStdDev: rnd(im.stdDev, 2),
    immediateEffectDelta: rnd(mean(immediateEffect), 2),
    nullPlayDelta: rnd(winRateNullPlay - winRateBefore, 2),
    realizedDelta: rnd(rl.mean, 2),
    realizedStdDev: rnd(rl.stdDev, 2),
    realizedStdErr: rnd(rl.stdErr, 2),
    winRateBefore: rnd(winRateBefore, 1),
    winRateControl: rnd(winRateControl, 1),
    winRateNullPlay: rnd(winRateNullPlay, 1),
    winRateAfterImmediate: rnd(mean(afterImmediateList), 1),
    winRateAfterNormalized: rnd(winRateControl + winRateDelta, 1),
    winRateAfterTurn: rnd(mean(afterTurnList), 1),
    winRateNotPlayTurn: rnd(mean(notPlayTurnList), 1),
    selectedTarget,
    playSlot,
    playCost,
    energyAdjusted,
    targetMode: mode,
    seedErrors: seedErrors,
    ...(seedErrors > 0 ? { partial: true, lastSeedError: lastError } : {}),
  };
}

// ---------------------------------------------------------------------------
// Vanilla baseline probes
// ---------------------------------------------------------------------------
function buildProbeSpecs() {
  const units = PLAYABLE_CARDS.filter((c) => c.type === 'unit');
  const specs = [{ cost: 0, atk: 1, hp: 1, note: '牌池无 0 费单位，取 1/1 作为基准' }];
  for (let cost = 1; cost <= 7; cost++) {
    const totals = units.filter((u) => u.cost === cost).map((u) => u.atk + u.hp).sort((a, b) => a - b);
    if (!totals.length) { specs.push({ cost, atk: cost + 1, hp: cost + 1, note: '该费用无真实单位，按公式取 2c+2' }); continue; }
    const total = totals[Math.floor(totals.length / 2)]; // upper median
    specs.push({ cost, atk: Math.ceil(total / 2), hp: Math.floor(total / 2), note: `${totals.length} 张 ${cost} 费单位的 攻+血 上中位数=${total}` });
  }
  return specs;
}

function evaluateVanillaProbe(spec, seeds) {
  const template = buildReferenceState(PROBE_HOLDER, false);
  const before = estimateWinRate(template, 'player');
  const control = cloneState(template);
  control.sides.player.hand.splice(0, 1); // holder removed, energy stays at REF_ENERGY
  const winRateControl = estimateWinRate(control, 'player');
  const probeCard = {
    id: `__vanilla_probe_${spec.cost}`, name: `白板探针 ${spec.cost} 费`, hero: 'none', type: 'unit', rarity: 0,
    cost: spec.cost, atk: spec.atk, hp: spec.hp, keywords: [], effects: [], target: 'none', tribe: '无', archetype: 'token', range: 'melee',
  };
  const addProbe = (s) => {
    const slot = autoPlaceSlot(s, 'player', { range: 'melee', keywords: [] });
    if (slot < 0) return null;
    s.sides.player.board[slot] = makeUnitFromCard(s, 'player', probeCard, false, {});
    return slot;
  };
  const normalized = cloneState(control);
  const slot = addProbe(normalized); // energy 7 -> primary effect (cost neutralised)
  if (slot == null) return null;
  const wrNormalized = estimateWinRate(normalized, 'player');
  const immediate = cloneState(normalized);
  immediate.sides.player.energy = REF_ENERGY - spec.cost;
  const wrImmediate = estimateWinRate(immediate, 'player');
  const realized = [];
  for (let i = 0; i < seeds.combatSeeds.length; i++) {
    const s = cloneState(control); addProbe(s); s.sides.player.energy = REF_ENERGY - spec.cost; s.rng = seeds.combatSeeds[i] | 0;
    if (!s.winner) runCombat(s, []);
    const n = cloneState(template); n.rng = seeds.combatSeeds[i] | 0;
    if (!n.winner) runCombat(n, []);
    const a = estimateWinRate(s, 'player'), b = estimateWinRate(n, 'player');
    if (a != null && b != null) realized.push(a - b);
  }
  const rl = describe(realized);
  return {
    cost: spec.cost, atk: spec.atk, hp: spec.hp, statTotal: spec.atk + spec.hp, statNote: spec.note,
    winRateDelta: rnd(wrNormalized - winRateControl, 2),
    deltaPerCost: spec.cost > 0 ? rnd((wrNormalized - winRateControl) / spec.cost, 2) : null,
    immediateDelta: rnd(wrImmediate - before, 2),
    realizedDelta: rnd(rl.mean, 2),
    realizedStdDev: rnd(rl.stdDev, 2),
    winRateBefore: rnd(before, 1),
    winRateControl: rnd(winRateControl, 1),
    winRateAfterNormalized: rnd(wrNormalized, 1),
  };
}

// ---------------------------------------------------------------------------
// Cost reference curve (OLS over the card pool) and annotations
// ---------------------------------------------------------------------------
function fitCostCurve(items) {
  const n = items.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const it of items) { sx += it.cost; sy += it.delta; sxx += it.cost * it.cost; sxy += it.cost * it.delta; }
  const denom = n * sxx - sx * sx;
  const slope = denom !== 0 ? (n * sxy - sx * sy) / denom : 0;
  const intercept = n ? (sy - slope * sx) / n : 0;
  const my = n ? sy / n : 0;
  let sse = 0, sst = 0;
  for (const it of items) {
    const e = it.delta - (intercept + slope * it.cost);
    sse += e * e;
    sst += (it.delta - my) * (it.delta - my);
  }
  return {
    method: 'OLS: winRateDelta = intercept + slope * cost（对全部有效牌逐张拟合，非按费用分层）',
    n,
    intercept,
    slope,
    r2: sst > 0 ? 1 - sse / sst : 0,
    residualStdDev: n > 2 ? Math.sqrt(sse / (n - 2)) : 0,
    example: n ? `winRateDelta ≈ ${rnd(intercept, 2)} + ${rnd(slope, 2)} × cost` : null,
  };
}
function annotateEval(ev, cost, ref, probesByCost, realizedRef) {
  if (!ev || ev.error) {
    return {
      ...(ev || {}),
      referenceDelta: null, residual: null, powerScore: null, powerRatio: null,
      suggestedCost: null, suggestedCostDelta: null, flag: 'error',
      realizedReferenceDelta: null, realizedPowerScore: null, realizedFlag: null, consensusScore: null,
      vanillaDelta: probesByCost[cost]?.winRateDelta ?? null, deltaOverVanilla: null,
    };
  }
  const referenceDelta = ref.intercept + ref.slope * cost;
  const residual = ev.winRateDelta - referenceDelta;
  const z = ref.residualStdDev > 0 ? residual / ref.residualStdDev : 0;
  const rawSuggested = ref.slope > 1e-9 ? (ev.winRateDelta - ref.intercept) / ref.slope : cost;
  const suggestedCost = Math.max(0, Math.min(7, Math.round(rawSuggested)));
  const flag = z >= FLAG_Z ? 'overpowered' : z <= -FLAG_Z ? 'underpowered' : 'balanced';
  // Cross-check: fit realizedDelta against cost as well, so both metrics get their own residual z.
  const rRefDelta = realizedRef ? realizedRef.intercept + realizedRef.slope * cost : null;
  const rZ = realizedRef && isNum(ev.realizedDelta) && realizedRef.residualStdDev > 0
    ? (ev.realizedDelta - rRefDelta) / realizedRef.residualStdDev : null;
  const realizedFlag = rZ == null ? null : rZ >= FLAG_Z ? 'overpowered' : rZ <= -FLAG_Z ? 'underpowered' : 'balanced';
  const consensusScore = rZ == null ? z : (z + rZ) / 2;
  const vanilla = probesByCost[cost];
  return {
    ...ev,
    referenceDelta: rnd(referenceDelta, 2),
    residual: rnd(residual, 2),
    powerScore: rnd(z, 2),
    powerRatio: referenceDelta !== 0 ? rnd(ev.winRateDelta / referenceDelta, 2) : null,
    suggestedCost,
    suggestedCostDelta: suggestedCost - cost,
    suggestedCostRaw: rnd(rawSuggested, 2),
    flag,
    realizedReferenceDelta: rnd(rRefDelta, 2),
    realizedPowerScore: rnd(rZ, 2),
    realizedFlag,
    consensusScore: rnd(consensusScore, 2),
    vanillaDelta: vanilla ? vanilla.winRateDelta : null,
    deltaOverVanilla: vanilla ? rnd(ev.winRateDelta - vanilla.winRateDelta, 2) : null,
  };
}
function caveatsOf(card) {
  const allEffs = [...(card.effects || []), ...((card.up && card.up.effects) || [])];
  const kw = new Set([...(card.keywords || []), ...((card.up && card.up.keywords) || [])].map((k) => (typeof k === 'string' ? k : k.k)));
  const randomTgts = new Set(['randomEnemyUnit', 'randomEnemyUnit2', 'randomAlliedUnit', 'randomOtherAlly', 'randomUnit']);
  const out = [];
  if (allEffs.some((e) => e.op === 'energy' || e.op === 'maxEnergy')) out.push('energy-effects');
  if (allEffs.some((e) => ['death', 'attack', 'end'].includes(e.when))) out.push('delayed-triggers');
  if (allEffs.some((e) => randomTgts.has(e.tgt) || ['revive', 'discard', 'cycle'].includes(e.op)) || kw.has('thunder')) out.push('random');
  if (allEffs.some((e) => typeof e.tgt === 'string' && e.tgt.startsWith('allAlliedTribe:'))) out.push('tribal-buff');
  return out;
}
const kwIds = (v) => (v.keywords || []).map((k) => (typeof k === 'string' ? k : k.k));
function variantDisplay(card, upgraded) {
  const v = getVariant(card, upgraded);
  return {
    cost: v.cost,
    desc: v.desc || '',
    keywords: kwIds(v),
    keywordCount: kwIds(v).length,
    atk: v.type === 'unit' ? v.atk : null,
    hp: v.type === 'unit' ? v.hp : null,
    targetMode: v.target || 'none',
  };
}

// ---------------------------------------------------------------------------
// Aggregates / rankings / sanity checks
// ---------------------------------------------------------------------------
function aggregateRows(list, extra = {}) {
  const valid = list.filter((c) => c && !c.error && isNum(c.winRateDelta));
  const ds = valid.map((c) => c.winRateDelta);
  const eff = valid.map((c) => c.deltaPerCost).filter(isNum);
  const im = valid.map((c) => c.immediateDelta).filter(isNum);
  const ie = valid.map((c) => c.immediateEffectDelta).filter(isNum);
  const rl = valid.map((c) => c.realizedDelta).filter(isNum);
  const sc = valid.map((c) => c.suggestedCost).filter(isNum);
  return {
    ...extra,
    count: valid.length,
    meanWinRateDelta: rnd(mean(ds), 2),
    medianWinRateDelta: rnd(quantile(ds, 0.5), 2),
    p25WinRateDelta: rnd(quantile(ds, 0.25), 2),
    p75WinRateDelta: rnd(quantile(ds, 0.75), 2),
    meanDeltaPerCost: rnd(mean(eff), 2),
    medianDeltaPerCost: rnd(quantile(eff, 0.5), 2),
    meanImmediateDelta: rnd(mean(im), 2),
    meanImmediateEffectDelta: rnd(mean(ie), 2),
    meanRealizedDelta: rnd(mean(rl), 2),
    meanCost: rnd(mean(valid.map((c) => c.cost)), 2),
    meanSuggestedCost: rnd(mean(sc), 2),
    overCount: valid.filter((c) => c.flag === 'overpowered').length,
    underCount: valid.filter((c) => c.flag === 'underpowered').length,
    balancedCount: valid.filter((c) => c.flag === 'balanced').length,
  };
}

function buildAggregates(records) {
  const valid = records.filter((c) => !c.error);
  const costs = [...new Set(valid.map((c) => c.cost))].sort((a, b) => a - b);
  const types = ['unit', 'spell', 'gear'];
  const byCost = costs.map((cost) => aggregateRows(valid.filter((c) => c.cost === cost), { cost }));
  const byHero = HERO_ORDER.map((hero) => aggregateRows(valid.filter((c) => c.hero === hero), { hero, heroName: HERO_NAMES[hero] || hero })).filter((g) => g.count > 0);
  const archKeys = [...new Set(valid.map((c) => `${c.hero}:${c.archetype}`))].sort((a, b) => HERO_ORDER.indexOf(a.split(':')[0]) - HERO_ORDER.indexOf(b.split(':')[0]) || a.localeCompare(b));
  const byArchetype = archKeys.map((key) => {
    const [hero, archetype] = key.split(':');
    return aggregateRows(valid.filter((c) => c.hero === hero && c.archetype === archetype), { key, hero, archetype, heroName: HERO_NAMES[hero] || hero, archetypeName: ARCH_NAMES[key] || archetype });
  });
  const byType = types.map((type) => aggregateRows(valid.filter((c) => c.type === type), { type, typeName: TYPE_NAMES[type] })).filter((g) => g.count > 0);
  const byRarity = [...new Set(valid.map((c) => c.rarity))].sort((a, b) => a - b).map((rarity) => aggregateRows(valid.filter((c) => c.rarity === rarity), { rarity, rarityName: RARITY_NAMES[rarity] || String(rarity) }));
  const byTypeCost = [];
  for (const type of types) for (const cost of costs) {
    const g = aggregateRows(valid.filter((c) => c.type === type && c.cost === cost), { type, typeName: TYPE_NAMES[type], cost });
    if (g.count > 0) byTypeCost.push(g);
  }
  const countFlags = (key) => ({
    overpowered: valid.filter((c) => c[key] === 'overpowered').length,
    underpowered: valid.filter((c) => c[key] === 'underpowered').length,
    balanced: valid.filter((c) => c[key] === 'balanced').length,
    missing: valid.filter((c) => c[key] == null).length,
  });
  const flagCounts = {
    powerRule: `|powerScore| >= ${FLAG_Z}`,
    primary: countFlags('flag'),
    realized: countFlags('realizedFlag'),
    bothOverpowered: valid.filter((c) => c.flag === 'overpowered' && c.realizedFlag === 'overpowered').length,
    bothUnderpowered: valid.filter((c) => c.flag === 'underpowered' && c.realizedFlag === 'underpowered').length,
    divergent: valid.filter((c) => (c.flag === 'overpowered' && c.realizedFlag === 'underpowered') || (c.flag === 'underpowered' && c.realizedFlag === 'overpowered')).length,
  };
  return { byCost, byHero, byArchetype, byType, byRarity, byTypeCost, flagCounts };
}

const RANK_FIELDS = ['id', 'name', 'hero', 'heroName', 'archetype', 'archetypeName', 'type', 'typeName', 'rarity', 'rarityName', 'cost',
  'winRateDelta', 'referenceDelta', 'residual', 'powerScore', 'powerRatio', 'deltaPerCost', 'suggestedCost', 'suggestedCostDelta',
  'flag', 'immediateDelta', 'immediateEffectDelta', 'realizedDelta', 'realizedReferenceDelta', 'realizedPowerScore', 'realizedFlag',
  'consensusScore', 'stdDev', 'realizedStdDev', 'samples', 'caveats'];
function rankEntry(c, rank) {
  const out = { rank };
  for (const k of RANK_FIELDS) out[k] = c[k] === undefined ? null : c[k];
  return out;
}
function buildRankings(records, limit = 30) {
  const valid = records.filter((c) => !c.error && isNum(c.powerScore));
  const byScoreDesc = valid.slice().sort((a, b) => b.powerScore - a.powerScore || b.winRateDelta - a.winRateDelta || a.id.localeCompare(b.id));
  const byScoreAsc = valid.slice().sort((a, b) => a.powerScore - b.powerScore || a.winRateDelta - b.winRateDelta || a.id.localeCompare(b.id));
  const byImmDesc = valid.slice().sort((a, b) => b.immediateDelta - a.immediateDelta || b.winRateDelta - a.winRateDelta || a.id.localeCompare(b.id));
  const byRealDesc = valid.slice().sort((a, b) => b.realizedDelta - a.realizedDelta || b.winRateDelta - a.winRateDelta || a.id.localeCompare(b.id));
  const byVar = valid.slice().sort((a, b) => Math.max(b.realizedStdDev || 0, b.stdDev || 0) - Math.max(a.realizedStdDev || 0, a.stdDev || 0) || a.id.localeCompare(b.id));
  const byTurnGapDesc = valid.slice().sort((a, b) => (b.realizedDelta - b.winRateDelta) - (a.realizedDelta - a.winRateDelta) || a.id.localeCompare(b.id));
  const byTurnGapAsc = valid.slice().sort((a, b) => (a.realizedDelta - a.winRateDelta) - (b.realizedDelta - b.winRateDelta) || a.id.localeCompare(b.id));
  const byConsensusDesc = valid.slice().sort((a, b) => b.consensusScore - a.consensusScore || b.winRateDelta - a.winRateDelta || a.id.localeCompare(b.id));
  const byConsensusAsc = valid.slice().sort((a, b) => a.consensusScore - b.consensusScore || a.winRateDelta - b.winRateDelta || a.id.localeCompare(b.id));
  return {
    topOverpowered: byScoreDesc.slice(0, limit).map((c, i) => rankEntry(c, i + 1)),
    topUnderpowered: byScoreAsc.slice(0, limit).map((c, i) => rankEntry(c, i + 1)),
    consensusOverpowered: byConsensusDesc.slice(0, 15).map((c, i) => rankEntry(c, i + 1)),
    consensusUnderpowered: byConsensusAsc.slice(0, 15).map((c, i) => rankEntry(c, i + 1)),
    topImmediate: byImmDesc.slice(0, 10).map((c, i) => rankEntry(c, i + 1)),
    topRealized: byRealDesc.slice(0, 10).map((c, i) => rankEntry(c, i + 1)),
    bottomRealized: byRealDesc.slice(-10).reverse().map((c, i) => rankEntry(c, i + 1)),
    mostVariance: byVar.slice(0, 10).map((c, i) => ({
      rank: i + 1, id: c.id, name: c.name, cost: c.cost, type: c.type,
      winRateDelta: c.winRateDelta, stdDev: c.stdDev, realizedDelta: c.realizedDelta, realizedStdDev: c.realizedStdDev, caveats: c.caveats,
    })),
    biggestDelayedGain: byTurnGapDesc.slice(0, 10).map((c, i) => ({
      rank: i + 1, id: c.id, name: c.name, cost: c.cost, type: c.type, winRateDelta: c.winRateDelta, realizedDelta: c.realizedDelta,
      realizedMinusPrimary: rnd(c.realizedDelta - c.winRateDelta, 2), caveats: c.caveats,
    })),
    biggestImmediateGain: byTurnGapAsc.slice(0, 10).map((c, i) => ({
      rank: i + 1, id: c.id, name: c.name, cost: c.cost, type: c.type, winRateDelta: c.winRateDelta, realizedDelta: c.realizedDelta,
      realizedMinusPrimary: rnd(c.realizedDelta - c.winRateDelta, 2), caveats: c.caveats,
    })),
  };
}

function buildSpecialLists(records) {
  const valid = records.filter((c) => !c.error);
  const pick = (c) => ({
    id: c.id, name: c.name, cost: c.cost, type: c.type, rarity: c.rarity, hero: c.hero, archetype: c.archetype,
    winRateDelta: c.winRateDelta, deltaPerCost: c.deltaPerCost, suggestedCost: c.suggestedCost, flag: c.flag,
    immediateDelta: c.immediateDelta, realizedDelta: c.realizedDelta, caveats: c.caveats, desc: c.desc,
  });
  return {
    energyCards: valid.filter((c) => c.caveats.includes('energy-effects')).map(pick),
    zeroCostCards: valid.filter((c) => c.cost === 0).map(pick),
    delayedTriggerCards: valid.filter((c) => c.caveats.includes('delayed-triggers')).map(pick),
    randomCards: valid.filter((c) => c.caveats.includes('random')).map(pick),
    tribalBuffCards: valid.filter((c) => c.caveats.includes('tribal-buff')).map(pick),
  };
}

function buildSanityChecks(records, probes, referenceCurve, upCurve) {
  const checks = [];
  const base = records.filter((c) => c.variantKind === 'base');
  const valid = base.filter((c) => !c.error);
  const upValid = records.filter((c) => c.variantKind === 'up' && !c.error);

  const mirror = buildReferenceState(null, false);
  const mirrorP = estimateWinRate(mirror, 'player');
  const mirrorE = estimateWinRate(mirror, 'enemy');
  checks.push({
    id: 'mirror-state', pass: isNum(mirrorP) && isNum(mirrorE) && Math.abs(mirrorP - 50) <= 1 && Math.abs(mirrorE - 50) <= 1,
    detail: `完全镜像基准状态（双方同 5 张手牌、同木桩）胜率：player=${mirrorP}，enemy=${mirrorE}（期望 50）`,
  });

  const probeMonotonic = probes.every((p, i) => i === 0 || p.winRateDelta > probes[i - 1].winRateDelta);
  checks.push({
    id: 'vanilla-probes-monotonic', pass: probeMonotonic,
    detail: '白板单位探针主指标：' + probes.map((p) => `${p.cost}费(${p.atk}/${p.hp})=${p.winRateDelta}`).join('，'),
  });

  const strong5 = valid.filter((c) => c.cost === 5).sort((a, b) => b.winRateDelta - a.winRateDelta)[0];
  const strongAny = valid.filter((c) => c.cost >= 5).sort((a, b) => b.winRateDelta - a.winRateDelta)[0];
  const weak1 = valid.filter((c) => c.cost <= 1).sort((a, b) => a.winRateDelta - b.winRateDelta)[0];
  const vanilla1 = probes[1], vanilla5 = probes[5];
  checks.push({
    id: 'strongest-5cost-vs-weakest-1cost', pass: !!strong5 && !!weak1 && strong5.winRateDelta > weak1.winRateDelta,
    detail: `5 费最强 ${strong5 ? `${strong5.name}(${strong5.id})=+${strong5.winRateDelta}` : '—'} vs 1 费最弱 ${weak1 ? `${weak1.name}(${weak1.id})=${weak1.winRateDelta}` : '—'}`,
  });
  checks.push({
    id: 'strongest-5cost-vs-1cost-vanilla', pass: !!strong5 && strong5.winRateDelta > vanilla1.winRateDelta,
    detail: `5 费最强 ${strong5 ? `${strong5.name}=+${strong5.winRateDelta}` : '—'} vs 1 费白板(2/2)=${vanilla1.winRateDelta}`,
  });
  checks.push({
    id: 'strongest-5plus-vs-weakest-1cost', pass: !!strongAny && !!weak1 && strongAny.winRateDelta > weak1.winRateDelta,
    detail: `5 费及以上最强 ${strongAny ? `${strongAny.name}=+${strongAny.winRateDelta}` : '—'} vs 1 费最弱 ${weak1 ? `${weak1.name}=${weak1.winRateDelta}` : '—'}`,
  });
  checks.push({
    id: 'vanilla-5cost-above-1cost', pass: vanilla5.winRateDelta > vanilla1.winRateDelta,
    detail: `5 费白板(7/6)=+${vanilla5.winRateDelta} vs 1 费白板(2/2)=+${vanilla1.winRateDelta}`,
  });
  const meanUp = mean(upValid.map((c) => c.winRateDelta));
  const meanBase = mean(valid.map((c) => c.winRateDelta));
  checks.push(upValid.length
    ? {
      id: 'upgraded-mean-above-base', pass: isNum(meanUp) && isNum(meanBase) && meanUp > meanBase,
      detail: `升级版平均 winRateΔ=${rnd(meanUp, 2)} vs 原版平均=${rnd(meanBase, 2)}（升级牌 ${upValid.length} 张）`,
    }
    : { id: 'upgraded-mean-above-base', pass: true, detail: '未评估升级版（--no-upgraded）' });
  checks.push({
    id: 'coverage', pass: records.filter((c) => c.variantKind === 'base' && !c.error).length === PLAYABLE_CARDS.length,
    detail: `可分析牌 ${PLAYABLE_CARDS.length} 张；基础版有效 ${records.filter((c) => c.variantKind === 'base' && !c.error).length} 张，失败 ${records.filter((c) => c.variantKind === 'base' && c.error).length} 张；升级版有效 ${upValid.length} 张，失败 ${records.filter((c) => c.variantKind === 'up' && c.error).length} 张`,
  });
  checks.push({
    id: 'reference-fit', pass: !!referenceCurve && referenceCurve.slope > 0 && referenceCurve.n > 0 && referenceCurve.r2 >= 0 && referenceCurve.r2 <= 1,
    detail: `费用参考曲线：${referenceCurve.example}，R²=${rnd(referenceCurve.r2, 3)}，残差σ=${rnd(referenceCurve.residualStdDev, 2)}；升级版曲线：${upCurve ? upCurve.example : '—'}`,
  });
  return { checks, allPass: checks.every((c) => c.pass) };
}

// ---------------------------------------------------------------------------
// Markdown report
// ---------------------------------------------------------------------------
function fmt(v, d = 1, signed = false) {
  if (!isNum(v)) return '—';
  const s = v.toFixed(d);
  return signed && v > 0 ? '+' + s : s;
}
function mdTable(headers, rows) {
  const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n+/g, ' ');
  return ['| ' + headers.join(' | ') + ' |', '| ' + headers.map(() => '---').join(' | ') + ' |', ...rows.map((r) => '| ' + r.map(esc).join(' | ') + ' |')].join('\n');
}
function flagZh(flag) {
  return flag === 'overpowered' ? '超模' : flag === 'underpowered' ? '亏模' : flag === 'balanced' ? '均衡' : flag === 'error' ? '错误' : String(flag || '—');
}
function rankCardLabel(c) { return `${c.name}（${c.id}）`; }
function rankRow(c, rank) {
  return [rank, rankCardLabel(c), `${c.heroName || c.hero}·${c.archetypeName || c.archetype}`, `${c.typeName || TYPE_NAMES[c.type] || c.type}·${c.rarityName || RARITY_NAMES[c.rarity] || c.rarity}`,
    c.cost, fmt(c.winRateDelta, 1, true), fmt(c.referenceDelta, 1), fmt(c.powerScore, 2, true), fmt(c.deltaPerCost, 1, true),
    c.suggestedCost, fmt(c.immediateDelta, 1, true), fmt(c.realizedDelta, 1, true), fmt(c.realizedPowerScore, 2, true)];
}

function buildMarkdown(out) {
  const { meta, methodology, reference, upgrades, vanillaBaseline, aggregates, rankings, specialLists, sanity, cards } = out;
  const lines = [];
  const baseValid = cards.filter((c) => !c.error);
  const upValid = cards.filter((c) => c.up && !c.up.error);
  const p = (s = '') => lines.push(s);

  p('# 神代牌战 KAMIDAI · 卡牌平衡与费用效率分析');
  p('');
  p(`> 生成时间：${meta.generatedAtLocal}（Asia/Shanghai） ｜ 模型：${meta.model.name}（${meta.model.label}，参数 ${meta.model.params}） ｜ 种子数：${meta.seeds.count} ｜ 耗时：${meta.runtimeSeconds}s`);
  p(`> 分析范围：${baseValid.length} 张可收藏可打出卡牌（基础版）${upValid.length ? ` + ${upValid.length} 个升级版` : ''}；错误 ${meta.errors.base + meta.errors.up} 个。`);
  p('');

  // ---- speed-read conclusions ------------------------------------------------
  const rc = reference.base;
  const byCost = aggregates.byCost;
  const byType = aggregates.byType;
  const byHero = aggregates.byHero;
  const byArch = aggregates.byArchetype;
  const bestHero = byHero.slice().sort((a, b) => b.meanWinRateDelta - a.meanWinRateDelta)[0];
  const worstHero = byHero.slice().sort((a, b) => a.meanWinRateDelta - b.meanWinRateDelta)[0];
  const bestArch = byArch.slice().sort((a, b) => b.meanWinRateDelta - a.meanWinRateDelta)[0];
  const worstArch = byArch.slice().sort((a, b) => a.meanWinRateDelta - b.meanWinRateDelta)[0];
  const typeLine = byType.map((t) => `${t.typeName} ${fmt(t.meanWinRateDelta, 1, true)}（每能量 ${fmt(t.meanDeltaPerCost, 2, true)}，中位 ${fmt(t.medianWinRateDelta, 1, true)}）`).join('；');
  const costsEff = byCost.filter((g) => g.cost > 0 && isNum(g.meanDeltaPerCost));
  const bestEffCost = costsEff.slice().sort((a, b) => b.meanDeltaPerCost - a.meanDeltaPerCost)[0];
  const worstEffCost = costsEff.slice().sort((a, b) => a.meanDeltaPerCost - b.meanDeltaPerCost)[0];
  const top5 = rankings.topOverpowered.slice(0, 5).map((c) => `${c.name}(+${fmt(c.winRateDelta, 1)}, ${c.cost}费)`).join('、');
  const bot5 = rankings.topUnderpowered.slice(0, 5).map((c) => `${c.name}(${fmt(c.winRateDelta, 1, true)}, ${c.cost}费)`).join('、');

  p('## 结论速览（自动生成）');
  p('');
  p(`- 费用曲线：${rc.example}（R²=${fmt(rc.r2, 3)}，残差σ=${fmt(rc.residualStdDev, 2)}）。每多 1 费，平均战力约 +${fmt(rc.slope, 2)} 个百分点。`);
  p(`- 主指标（净效果）均值：${typeLine}。`);
  p(`- 每能量效率（按费用段均值）：最高 ${bestEffCost ? `${bestEffCost.cost} 费（${fmt(bestEffCost.meanDeltaPerCost, 2, true)}/能量）` : '—'}，最低 ${worstEffCost ? `${worstEffCost.cost} 费（${fmt(worstEffCost.meanDeltaPerCost, 2, true)}/能量）` : '—'}；0 费牌不适用。`);
  p(`- 英雄平均战力：最高 ${bestHero ? `${bestHero.heroName}（${fmt(bestHero.meanWinRateDelta, 1, true)}）` : '—'}，最低 ${worstHero ? `${worstHero.heroName}（${fmt(worstHero.meanWinRateDelta, 1, true)}）` : '—'}；流派最高 ${bestArch ? `${bestArch.heroName}·${bestArch.archetypeName}（${fmt(bestArch.meanWinRateDelta, 1, true)}）` : '—'}，最低 ${worstArch ? `${worstArch.heroName}·${worstArch.archetypeName}（${fmt(worstArch.meanWinRateDelta, 1, true)}）` : '—'}。`);
  p(`- 标记数量（|z|≥${FLAG_Z}）：超模 ${baseValid.filter((c) => c.flag === 'overpowered').length} 张，亏模 ${baseValid.filter((c) => c.flag === 'underpowered').length} 张，均衡 ${baseValid.filter((c) => c.flag === 'balanced').length} 张。`);
  p(`- 交叉验证（realizedΔ 独立费用曲线）：主指标与 realizedΔ 同时判为超模 ${aggregates.flagCounts.bothOverpowered} 张、同时判为亏模 ${aggregates.flagCounts.bothUnderpowered} 张；两者结论相反 ${aggregates.flagCounts.divergent} 张（多为依赖延迟触发、能量或值网络即时偏好的牌）。`);
  p(`- 最超模（按powerScore）：${top5 || '—'}。`);
  p(`- 最亏模（按powerScore）：${bot5 || '—'}。`);
  p(`- 升级版：${upValid.length} 个升级版平均 winRateΔ=${fmt(upgrades.meanWinRateDelta, 2, true)}，比原版同卡平均高 ${fmt(upgrades.meanGainVsBase, 2, true)} 个百分点；升级费用降低的牌 ${upgrades.costReducedCount} 张，提升最大的牌：${upgrades.topGains.slice(0, 3).map((u) => `${u.name}(+${fmt(u.gainVsBase, 1)})`).join('、') || '—'}。`);
  p(`- 需人工复核：含能量/上限效果 ${specialLists.energyCards.length} 张；含延迟触发 ${specialLists.delayedTriggerCards.length} 张；含随机效果 ${specialLists.randomCards.length} 张；含部族加成 ${specialLists.tribalBuffCards.length} 张。`);
  p('');

  // ---- methodology ------------------------------------------------------------
  p('## 参考状态与指标定义');
  p('');
  p(`- **参考状态**：第 ${REF_ROUND} 回合；双方主将 ${REF_HP} 血；无遗物/修正；能量 ${REF_ENERGY}。双方场上各有 3 个白板木桩（取自真实无指向低费单位并覆写数值）：${BOARD_STUMPS.map((b) => `${b.tribe}${b.range === 'ranged' ? '远程' : '近战'} ${b.atk}/${b.hp}${b.hp < b.maxHp ? `（受伤，上限 ${b.maxHp}）` : ''}`).join('、')}，费用均记 3，无关键词/效果。`);
  p(`- **手牌/牌库**：我方手牌 = 待测牌（第 1 格）+ 4 张固定填充牌（${HAND_FILLERS.join('、')}）；敌方 5 张固定牌；双方牌库各 ${REF_DECK_SIZE} 张；我方墓地预置 2 张真实单位（${REVIVE_POOL[0]} ×2）供复活类效果结算。`);
  p('- **出牌方式**：调用真实 `canPlay` / `legalTargets` / `playCard`；单位自动站位（近战优先 2 号位、远程优先 4 号位）。指向牌按固定规则选目标：敌方优先可被条件消灭（如已受伤 / 费用上限）的目标，否则选攻击+生命最高的威胁；友方增益/装备优先攻击最高的单位，护盾/治疗优先最受伤单位，献祭优先最弱单位。');
  p('- **主指标 `winRateDelta`**：出牌结算后把能量还原到基准值，与“空过对照”（仅移除该牌、无任何效果、能量仍为基准值）的 `estimateWinRate(state,"player")` 之差，单位百分点。它衡量这张牌结算后的即时净效果，已剔除费用与值网络对剩余能量的偏置，因此与费用无关，便于再除以费用比较效率。');
  p('- **`deltaPerCost`**：`winRateDelta / 费用`（0 费为 null），即每 1 点能量换来的百分点。');
  p('- **`immediateDelta`**：出牌前 → 出牌后（不还原能量）的差；值网络明显偏好“留着能量”，该指标会被费用与手牌留存偏置主导，仅作诊断。');
  p('- **`realizedDelta`**：出牌并结算本回合战斗、进入下一回合后的胜率 − 不出牌并同样结算后的胜率（不出牌方保留手牌）。它覆盖亡语、攻击、回合结束等延迟效果，也包含“弃掉一张手牌 vs 留住它”的机会成本，并混入战斗随机性。');
  p(`- **建议费用 / 标记（启发式）**：对全部有效基础牌做 OLS：winRateΔ = ${fmt(rc.intercept, 2)} + ${fmt(rc.slope, 2)}·cost（升级版另拟合同样形式的曲线，见 JSON reference.up）；\`referenceDelta\` 为该费用期望值；\`powerScore\` =（winRateΔ − referenceDelta）/ 残差σ；\`suggestedCost\` = clamp(round((winRateΔ − 截距)/斜率), 0, 7)；|powerScore| ≥ ${FLAG_Z} 标 overpowered / underpowered。该建议**只是启发式**，不能替代设计师判断，尤其对高费少数牌、0 费牌与含特殊机制的牌。`);
  p(`- **交叉验证曲线（realizedΔ）**：对 realizedΔ 同样拟合 OLS：${reference.realizedBase.example}（R²=${fmt(reference.realizedBase.r2, 3)}，残差σ=${fmt(reference.realizedBase.residualStdDev, 2)}）；得到独立的 \`realizedPowerScore\` / \`realizedFlag\`；\`consensusScore\` = 两个 z 的平均值。`);
  p(`- **白板单位基准**：花费 c 的纯身材探针（无关键词/效果；攻击+生命取该费用真实单位的（上）中位数，攻击=ceil(总/2)、生命=floor(总/2)；0 费取 1/1）；用同一参考状态与同一“空过对照”评估，持有者固定为 ${PROBE_HOLDER}。`);
  p(`- **模型与种子**：${meta.model.name}（${meta.model.label}，trained_at=${meta.model.trained_at || '—'}）；每张牌 ${meta.seeds.count} 组固定 \`playSeed\`/\`combatSeed\`，随机效果与战斗随机性取均值并报 stdDev / stdErr。`);
  p('');

  // ---- sanity checks -----------------------------------------------------------
  p('## 合理性检查');
  p('');
  p(mdTable(['检查', '结果', '证据'], sanity.checks.map((c) => [c.id, c.pass ? 'PASS' : 'FAIL', c.detail])));
  p('');
  p(`整体：${sanity.allPass ? '全部通过' : '存在失败项，请先检查值网络/引擎/参考状态'}。`);
  p('');

  // ---- cost curve / overall -----------------------------------------------------
  p('## 费用曲线与总体分布');
  p('');
  p(mdTable(['费用', '牌数', 'winRateΔ均值', '中位', 'P25/P75', '每能量均值', 'immediateΔ均值', 'realizedΔ均值', '建议费用均值', '超模/亏模'],
    byCost.map((g) => [g.cost, g.count, fmt(g.meanWinRateDelta, 1, true), fmt(g.medianWinRateDelta, 1, true), `${fmt(g.p25WinRateDelta, 1, true)} / ${fmt(g.p75WinRateDelta, 1, true)}`, fmt(g.meanDeltaPerCost, 2, true), fmt(g.meanImmediateDelta, 1, true), fmt(g.meanRealizedDelta, 1, true), fmt(g.meanSuggestedCost, 1), `${g.overCount}/${g.underCount}`])));
  p('');
  p('**白板单位探针（同参考状态、同一空过对照；持有者固定）**');
  p('');
  p(mdTable(['费用', '身材', 'winRateΔ', '每能量', 'immediateΔ', 'realizedΔ', '身材来源'], vanillaBaseline.probes.map((q) => [q.cost, `${q.atk}/${q.hp}`, fmt(q.winRateDelta, 1, true), fmt(q.deltaPerCost, 2, true), fmt(q.immediateDelta, 1, true), fmt(q.realizedDelta, 1, true), q.statNote])));
  p('');
  p(`白板探针主指标随费用单调递增：${vanillaBaseline.monotonic ? '是' : '否'}；白板拟合：${vanillaBaseline.fit.example}（R²=${fmt(vanillaBaseline.fit.r2, 3)}）。`);
  p('');
  p('> 注：realizedΔ 在基准场中会受“战斗后双方木桩同归于尽”的影响（见“局限”），因此白板探针的 realizedΔ 不单调；主指标（结算瞬间净效果）才是费用效率与建议费用的基准。');
  p('');

  // ---- type / hero / archetype --------------------------------------------------
  p('## 类型 / 英雄 / 流派');
  p('');
  p('**按类型**');
  p('');
  p(mdTable(['类型', '牌数', 'winRateΔ均值', '中位', '每能量均值', 'immediateΔ均值', 'realizedΔ均值', '建议费用均值'],
    byType.map((g) => [g.typeName, g.count, fmt(g.meanWinRateDelta, 1, true), fmt(g.medianWinRateDelta, 1, true), fmt(g.meanDeltaPerCost, 2, true), fmt(g.meanImmediateDelta, 1, true), fmt(g.meanRealizedDelta, 1, true), fmt(g.meanSuggestedCost, 1)])));
  p('');
  p('**按英雄**');
  p('');
  p(mdTable(['英雄', '牌数', 'winRateΔ均值', '中位', '每能量均值', 'immediateΔ均值', 'realizedΔ均值', '超模/亏模'],
    byHero.map((g) => [g.heroName, g.count, fmt(g.meanWinRateDelta, 1, true), fmt(g.medianWinRateDelta, 1, true), fmt(g.meanDeltaPerCost, 2, true), fmt(g.meanImmediateDelta, 1, true), fmt(g.meanRealizedDelta, 1, true), `${g.overCount}/${g.underCount}`])));
  p('');
  p('**按流派（英雄·流派）**');
  p('');
  p(mdTable(['流派', '牌数', '平均费用', 'winRateΔ均值', '中位', '每能量均值', 'realizedΔ均值', '超模/亏模'],
    byArch.map((g) => [`${g.heroName}·${g.archetypeName}`, g.count, fmt(g.meanCost, 1), fmt(g.meanWinRateDelta, 1, true), fmt(g.medianWinRateDelta, 1, true), fmt(g.meanDeltaPerCost, 2, true), fmt(g.meanRealizedDelta, 1, true), `${g.overCount}/${g.underCount}`])));
  p('');
  p('**类型 × 费用（winRateΔ 均值 / 数量）**');
  p('');
  {
    const costs = byCost.map((g) => g.cost);
    const types = ['unit', 'spell', 'gear'];
    const lookup = new Map(aggregates.byTypeCost.map((g) => [`${g.type}:${g.cost}`, g]));
    p(mdTable(['类型', ...costs.map((c) => `${c}费`)], types.map((t) => [TYPE_NAMES[t], ...costs.map((c) => { const g = lookup.get(`${t}:${c}`); return g ? `${fmt(g.meanWinRateDelta, 1, true)} (${g.count})` : '—'; })])));
  }
  p('');

  // ---- upgrades ------------------------------------------------------------------
  p('## 原版 vs 升级版');
  p('');
  p(`- 升级版数量：${upValid.length}；升级后费用降低：${upgrades.costReducedCount} 张；升级版平均 winRateΔ=${fmt(upgrades.meanWinRateDelta, 2, true)}（原版 ${fmt(upgrades.meanWinRateDeltaBase, 2, true)}），平均提升 ${fmt(upgrades.meanGainVsBase, 2, true)} 个百分点。`);
  p(`- 升级版费用参考曲线：${upgrades.reference.example}（R²=${fmt(upgrades.reference.r2, 3)}，残差σ=${fmt(upgrades.reference.residualStdDev, 2)}）；升级版中超模 ${upgrades.overCount} 张、亏模 ${upgrades.underCount} 张。`);
  p('');
  p('**升级提升最大的牌（按 up.winRateDelta − base.winRateDelta）**');
  p('');
  p(mdTable(['#', '卡牌', '费用 原→升', '原版 winRateΔ', '升级版 winRateΔ', '提升', '升级版建议费'],
    upgrades.topGains.slice(0, 10).map((u, i) => [i + 1, `${u.name}（${u.id}）`, `${u.cost}→${u.upCost}`, fmt(u.baseWinRateDelta, 1, true), fmt(u.upWinRateDelta, 1, true), fmt(u.gainVsBase, 1, true), u.suggestedCostUp])));
  p('');

  // ---- top 30 ---------------------------------------------------------------------
  const rankHeaders = ['#', '卡牌', '英雄·流派', '类型·稀有度', '费用', 'winRateΔ', '参考Δ', 'powerScore', 'Δ/费用', '建议费', 'immediateΔ', 'realizedΔ', '实现z'];
  p('## TOP 30 超模（按 powerScore，基础版）');
  p('');
  p('> 参考Δ / powerScore / 建议费基于主指标（主指标 = 结算后净效果，能量归一化）；末列“实现z”是 realizedΔ 相对其独立费用曲线的残差 z，用作交叉验证。');
  p('');
  p(mdTable(rankHeaders, rankings.topOverpowered.map((c) => rankRow(c, c.rank))));
  p('');
  p('## TOP 30 亏模（按 powerScore，基础版）');
  p('');
  p(mdTable(rankHeaders, rankings.topUnderpowered.map((c) => rankRow(c, c.rank))));
  p('');

  // ---- outliers / special ---------------------------------------------------------
  p('## 随机性、延迟效果与特殊机制');
  p('');
  p('**随机性最大的牌（按 stdDev 较大者）**');
  p('');
  p(rankings.mostVariance.length
    ? mdTable(['#', '卡牌', '费用', '类型', 'winRateΔ', 'winRateΔ stdDev', 'realizedΔ', 'realizedΔ stdDev', '备注'], rankings.mostVariance.slice(0, 8).map((c) => [c.rank, `${c.name}（${c.id}）`, c.cost, TYPE_NAMES[c.type] || c.type, fmt(c.winRateDelta, 1, true), fmt(c.stdDev, 1), fmt(c.realizedDelta, 1, true), fmt(c.realizedStdDev, 1), c.caveats.join(', ') || '—']))
    : '无');
  p('');
  p('**延迟/后续价值明显高于即时净效果的牌（realizedΔ − winRateΔ 最大）**');
  p('');
  p(rankings.biggestDelayedGain.length
    ? mdTable(['#', '卡牌', '费用', '类型', 'winRateΔ', 'realizedΔ', '差值'], rankings.biggestDelayedGain.slice(0, 6).map((c) => [c.rank, `${c.name}（${c.id}）`, c.cost, TYPE_NAMES[c.type] || c.type, fmt(c.winRateDelta, 1, true), fmt(c.realizedDelta, 1, true), fmt(c.realizedMinusPrimary, 1, true)]))
    : '无');
  p('');
  p('**即时净效果明显高于后续实现价值的牌（realizedΔ − winRateΔ 最小）**');
  p('');
  p(rankings.biggestImmediateGain.length
    ? mdTable(['#', '卡牌', '费用', '类型', 'winRateΔ', 'realizedΔ', '差值'], rankings.biggestImmediateGain.slice(0, 6).map((c) => [c.rank, `${c.name}（${c.id}）`, c.cost, TYPE_NAMES[c.type] || c.type, fmt(c.winRateDelta, 1, true), fmt(c.realizedDelta, 1, true), fmt(c.realizedMinusPrimary, 1, true)]))
    : '无');
  p('');
  p(`- **含能量/上限效果的牌（${specialLists.energyCards.length} 张）**：${specialLists.energyCards.map((c) => `${c.name}(${c.cost}费, 主${fmt(c.winRateDelta, 1, true)}, 立即${fmt(c.immediateDelta, 1, true)}, 实现${fmt(c.realizedDelta, 1, true)})`).join('；') || '无'}。原因见“局限”：主指标把能量固定在基准值，无法体现能量增加；immediateΔ 又受值网络 8+ 能量异常跳变影响，这类牌建议人工复核。`);
  p(`- **0 费牌（${specialLists.zeroCostCards.length} 张）**：每能量效率不适用；主指标均值 ${fmt(mean(specialLists.zeroCostCards.map((c) => c.winRateDelta)), 2, true)}，其中最高 ${specialLists.zeroCostCards.slice().sort((a, b) => b.winRateDelta - a.winRateDelta).slice(0, 3).map((c) => `${c.name}(${fmt(c.winRateDelta, 1, true)})`).join('、') || '—'}。`);
  p(`- **部族加成牌（${specialLists.tribalBuffCards.length} 张）**：基准场只提供妖狐/式神/精怪各 1 个木桩，这类牌只能命中 1 个单位。`);
  p('');

  // ---- insights ---------------------------------------------------------------------
  p('## 观察与改版启示');
  p('');
  const overByCost = byCost.map((g) => ({ cost: g.cost, bias: g.count ? (g.meanWinRateDelta - (rc.intercept + rc.slope * g.cost)) : null })).filter((x) => isNum(x.bias));
  const highBias = overByCost.slice().sort((a, b) => b.bias - a.bias)[0];
  const lowBias = overByCost.slice().sort((a, b) => a.bias - b.bias)[0];
  p(`- 费用段整体偏离拟合曲线：${highBias ? `${highBias.cost} 费整体最高（均值 − 拟合 = ${fmt(highBias.bias, 1, true)}）` : '—'}，${lowBias ? `${lowBias.cost} 费整体最低（${fmt(lowBias.bias, 1, true)}）` : '—'}；若某费用段均值显著低于曲线，说明该费用段整体偏弱（或高费牌收益未兑现），可优先审视。`);
  const typeSorted = byType.slice().sort((a, b) => b.meanWinRateDelta - a.meanWinRateDelta);
  p(`- 类型差异：${typeSorted.map((t) => `${t.typeName} ${fmt(t.meanWinRateDelta, 1, true)}`).join(' > ')}（主指标均值）。${typeSorted.length && (typeSorted[typeSorted.length - 1].meanWinRateDelta < 0 || typeSorted[typeSorted.length - 1].meanWinRateDelta + 8 < typeSorted[0].meanWinRateDelta) ? '类型间差距明显，弱势类型需要单独检视（尤其计入其关键词/装备目标价值是否被基准场低估）。' : '类型间总体接近。'}`);
  p(`- 英雄/流派：${bestHero ? bestHero.heroName : '—'} 平均最强（${bestHero ? fmt(bestHero.meanWinRateDelta, 1, true) : '—'}），${worstHero ? worstHero.heroName : '—'} 最弱（${worstHero ? fmt(worstHero.meanWinRateDelta, 1, true) : '—'}）；流派层面 ${bestArch ? `${bestArch.heroName}·${bestArch.archetypeName}` : '—'} 与 ${worstArch ? `${worstArch.heroName}·${worstArch.archetypeName}` : '—'} 分居两端。注意每个流派约 26–44 张牌，受单卡方差影响较大。`);
  p(`- 双指标共识（consensusScore 前 10，优先改版候选）：${rankings.consensusOverpowered.slice(0, 10).map((c) => `${c.name}(${c.cost}费, 主z${fmt(c.powerScore, 2, true)}, 实z${fmt(c.realizedPowerScore, 2, true)})`).join('、') || '—'}。`);
  p(`- 双指标共识亏模（consensusScore 后 10）：${rankings.consensusUnderpowered.slice(0, 10).map((c) => `${c.name}(${c.cost}费, 主z${fmt(c.powerScore, 2, true)}, 实z${fmt(c.realizedPowerScore, 2, true)})`).join('、') || '—'}。`);
  p(`- 建议改版优先级：先处理 powerScore 高且费用偏低的牌（TOP 30 超模前半），以及持续为负、费用高的牌（TOP 30 亏模后半）；对 \`energy-effects\` / \`delayed-triggers\` / \`random\` 标记的牌结合 immediateΔ 与 realizedΔ 人工复核，不要只凭单一指标改费。`);
  p('- 升级版提升明显的牌（见上表）说明升级收益集中；若升级后建议费用明显低于/高于当前费用，可考虑调整升级效果或费用。');
  p('');

  // ---- limitations ---------------------------------------------------------------------
  p('## 局限');
  p('');
  p('- **值网络训练于旧规则**：estimateWinRate 是单次 value head 前向的近似胜率，不是搜索/严格胜率；存在噪声与规则漂移（例如个别关键词、状态的估值可能偏离当前规则）。');
  {
    const ev = meta.diagnostics && meta.diagnostics.energySensitivity ? meta.diagnostics.energySensitivity.values : [];
    const e7 = ev.find((x) => x.energy === 7), e8 = ev.find((x) => x.energy === 8), e10 = ev.find((x) => x.energy === 10);
    p(`- **值网络的能量特征异常**：镜像基准状态下仅改变玩家能量，胜率估值为 ${ev.map((x) => `${x.energy}→${x.playerWinRate}`).join('、')}（玩家能量 7→8 时 ${e7 && e8 ? `${fmt(e8.playerWinRate - e7.playerWinRate, 1, true)}` : '—'}，10 时 ${e10 ? fmt(e10.playerWinRate, 1) : '—'}）。额外能量被显著高估、8 以上接近饱和，因此主指标把能量固定在基准值，immediateΔ 只作诊断；代价是“获得能量/能量上限”类效果无法被主指标正确衡量（见 specialLists.energyCards 与 caveats）。`);
  }
  {
    const star = cards.find((c) => c.id === 'onmyo_star_u01');
    const poisonBottom = rankings.topUnderpowered.filter((c) => c.archetype === 'poison').length;
    const example = star && !star.error
      ? `例如「${star.name}」主Δ ${fmt(star.winRateDelta, 1, true)} 而 realizedΔ 仅 ${fmt(star.realizedDelta, 1, true)}`
      : '例如冻结/护盾类在主指标上常偏高';
    p(`- **值网络的机制偏差**：主指标是“结算瞬间”的 AI 估值，会偏向即时状态效果：${example}；当前亏模 TOP 30 中有 ${poisonBottom} 张属于「毒刃」流派。这些是值网络与旧规则训练的偏差，不应直接当成真实平衡结论。报告同时给出 realizedΔ 及两条曲线的独立 z 值，分歧大的牌应人工复核并优先看 immediateΔ、realizedΔ 与卡牌文本。`);
  }
  p('- **合成参考状态**：固定 3 个白板木桩、固定手牌/牌库、无遗物与英雄技能；同英雄同流派单位的 +1/+1 联动在基准场不会触发（木桩为无英雄/无流派），部族加成也只能命中 1 个对应木桩；依赖铺场、牌序、遗物、英雄或特定配合的牌会被系统性低估/高估。');
  p('- **realizedΔ 的基准战斗会清场**：第 7 回合的白板木桩在“同时反击”规则下通常会两败俱伤（战斗后双方空场），因此 realizedΔ 更奖励能留下场面/直伤主将/召唤的牌，可能低估纯增益与装备；它与主指标的分歧本身是有用的复核信号，而不是绝对真理。');
  p('- **只测单张牌的边际**：不衡量多张牌组合、费用曲线/牌库 30 张上限、稀有度与可获得性；不同费用的牌在同一基准能量 7 下比较。');
  p('- **延迟效果只在 realizedΔ 中体现**：主指标只计登场即结算的效果；亡语/攻击/回合结束触发、以及战斗后位置的价值，需要参考 realizedΔ；但 realizedΔ 混入战斗随机性、手牌保留价值（不出牌省钱留牌）与值网络在结算后状态的噪声。');
  p(`- **建议费用/标记是启发式**：OLS 斜率与残差 σ 由当前牌池决定（单卡战力方差大：残差σ≈${fmt(rc.residualStdDev, 1)}，而每费斜率≈${fmt(rc.slope, 1)}），极端牌的建议费用会被截断在 0 或 7，应把 suggestedCost 当作方向性信号；0 费牌 deltaPerCost 不适用；7 费牌仅 11 张，参考曲线两端外推不可靠；随机效果仅取固定数量种子（可调 --seeds 增加）。`);
  p('- **目标与站位规则固定且简化**：指向牌按固定启发式选最佳目标、单位自动站位；实战中目标/站位选择会改变数值，尤其对条件消灭、献祭、护盾/治疗目标与阵型敏感。');
  p('');
  p('---');
  p(`_由 scripts/analyze-cards.mjs（${BALANCE_SCHEMA}）生成；原始逐卡数据、聚合、排名、白板探针与检查见同名 JSON。_`);
  p('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  validateInputs();
  const netInfo = getNetInfo() || {};
  console.log(`[card-balance] ${WIN_RATE_MODEL} | ${netInfo.label || 'KamiNet'} | params=${netInfo.params || '?'} | seeds=${SEED_COUNT} | cards=${PLAYABLE_CARDS.length}`);

  // 1) vanilla probes
  const probeSpecs = buildProbeSpecs();
  const probeResults = probeSpecs.map((spec) => evaluateVanillaProbe(spec, SEEDS));
  if (probeResults.some((p) => !p)) throw new Error('Vanilla probe evaluation failed');
  const probesByCost = Object.fromEntries(probeResults.map((p) => [p.cost, p]));
  const probeFit = fitCostCurve(probeResults.map((p) => ({ cost: p.cost, delta: p.winRateDelta })));
  const probeMonotonic = probeResults.every((p, i) => i === 0 || p.winRateDelta > probeResults[i - 1].winRateDelta);
  console.log('[card-balance] 白板探针：' + probeResults.map((p) => `${p.cost}费(${p.atk}/${p.hp})=${p.winRateDelta}`).join(' '));

  // Diagnostic: the value head's raw response to unspent energy in the mirror reference state.
  // This is the evidence behind normalising energy in the primary metric.
  const energyBase = buildReferenceState(null, false);
  const energySensitivity = Array.from({ length: 11 }, (_, e) => {
    const s = cloneState(energyBase);
    s.sides.player.energy = e;
    return { energy: e, playerWinRate: estimateWinRate(s, 'player') };
  });

  // 2) evaluate base and upgraded variants of every playable card
  const raw = [];
  let done = 0;
  const totalVariants = PLAYABLE_CARDS.length * (INCLUDE_UPGRADED ? 2 : 1);
  const tEval = Date.now();
  for (const card of PLAYABLE_CARDS) {
    const base = evaluateVariant(card.id, false);
    raw.push({ card, variantKind: 'base', upgraded: false, result: base });
    done++;
    if (INCLUDE_UPGRADED && card.up) {
      const up = evaluateVariant(card.id, true);
      raw.push({ card, variantKind: 'up', upgraded: true, result: up });
      done++;
    }
    if (done % 100 === 0 || done === totalVariants) {
      console.log(`[card-balance] 评估进度 ${done}/${totalVariants}（${((Date.now() - tEval) / 1000).toFixed(1)}s）`);
    }
  }

  // 3) fit reference curves (base and upgraded separately) on primary winRateDelta
  const baseItems = raw.filter((r) => r.variantKind === 'base' && !r.result.error).map((r) => ({ cost: r.card.cost, delta: r.result.winRateDelta }));
  const upItems = raw.filter((r) => r.variantKind === 'up' && !r.result.error).map((r) => ({ cost: r.result.playCost ?? (r.card.up?.cost ?? r.card.cost), delta: r.result.winRateDelta }));
  const baseRef = fitCostCurve(baseItems);
  const upRef = fitCostCurve(upItems);
  const realizedBaseRef = fitCostCurve(raw.filter((r) => r.variantKind === 'base' && !r.result.error).map((r) => ({ cost: r.card.cost, delta: r.result.realizedDelta })));
  const realizedUpRef = fitCostCurve(raw.filter((r) => r.variantKind === 'up' && !r.result.error).map((r) => ({ cost: r.result.playCost ?? (r.card.up?.cost ?? r.card.cost), delta: r.result.realizedDelta })));
  console.log(`[card-balance] 费用曲线(base)：${baseRef.example} R²=${rnd(baseRef.r2, 3)} σ=${rnd(baseRef.residualStdDev, 2)}；up：${upRef.example}`);

  // 4) merge metadata + metrics into final card records
  const rawByKey = new Map(raw.map((r) => [`${r.card.id}:${r.variantKind}`, r]));
  const records = [];
  for (const card of PLAYABLE_CARDS) {
    const baseRaw = rawByKey.get(`${card.id}:base`);
    const upRaw = rawByKey.get(`${card.id}:up`);
    const bDisp = variantDisplay(card, false);
    const uDisp = upRaw ? variantDisplay(card, true) : null;
    const baseCost = card.cost;
    const upCost = uDisp ? uDisp.cost : null;
    const baseEval = annotateEval(baseRaw.result, baseCost, baseRef, probesByCost, realizedBaseRef);
    const upEval = upRaw ? annotateEval(upRaw.result, upCost, upRef, probesByCost, realizedUpRef) : null;
    if (upEval && baseEval && !baseEval.error && !upEval.error) {
      upEval.gainVsBase = rnd(upEval.winRateDelta - baseEval.winRateDelta, 2);
    } else if (upEval) {
      upEval.gainVsBase = null;
    }
    const base = { variantKind: 'base', ...baseEval };
    const up = upEval ? { variantKind: 'up', ...upEval, cost: upCost, costBase: baseCost, desc: uDisp.desc, keywords: uDisp.keywords, keywordCount: uDisp.keywordCount } : null;
    const record = {
      id: card.id, name: card.name, hero: card.hero, heroName: HERO_NAMES[card.hero] || card.hero,
      archetype: card.archetype, archetypeName: ARCH_NAMES[`${card.hero}:${card.archetype}`] || card.archetype,
      type: card.type, typeName: TYPE_NAMES[card.type] || card.type, rarity: card.rarity, rarityName: RARITY_NAMES[card.rarity] || String(card.rarity),
      cost: baseCost, upCost, keywordCount: bDisp.keywordCount, keywords: bDisp.keywords, upKeywordCount: uDisp ? uDisp.keywordCount : null,
      desc: bDisp.desc, descUp: uDisp ? uDisp.desc : null,
      targetMode: bDisp.targetMode, caveats: caveatsOf(card), upgradeCostDelta: uDisp ? upCost - baseCost : null,
      ...base,
      up,
    };
    records.push(record);
  }

  // 5) aggregates / rankings / special lists / sanity
  const baseRecords = records.map((r) => ({ ...r, variantKind: 'base' }));
  const upRecords = records.filter((r) => r.up).map((r) => ({ ...r.up, id: r.id, name: r.name, hero: r.hero, heroName: r.heroName, archetype: r.archetype, archetypeName: r.archetypeName, type: r.type, typeName: r.typeName, rarity: r.rarity, rarityName: r.rarityName, variantKind: 'up', caveats: r.caveats }));
  const aggregates = buildAggregates(baseRecords);
  const upAggFull = buildAggregates(upRecords);
  const upAggregates = { byCost: upAggFull.byCost, byType: upAggFull.byType, flagCounts: upAggFull.flagCounts };
  const rankings = buildRankings(baseRecords, 30);
  const specialLists = buildSpecialLists(baseRecords);
  const sanity = buildSanityChecks([...baseRecords, ...upRecords], probeResults, baseRef, upRef);

  const baseMean = mean(baseRecords.filter((c) => !c.error).map((c) => c.winRateDelta));
  const upMean = mean(upRecords.filter((c) => !c.error).map((c) => c.winRateDelta));
  const gains = upRecords.filter((u) => isNum(u.gainVsBase));
  const upgradesSummary = {
    count: upRecords.length,
    validCount: upRecords.filter((u) => !u.error).length,
    costReducedCount: upRecords.filter((u) => isNum(u.cost) && u.cost < u.costBase).length,
    meanWinRateDelta: rnd(upMean, 2),
    meanWinRateDeltaBase: rnd(baseMean, 2),
    meanGainVsBase: rnd(mean(gains.map((u) => u.gainVsBase)), 2),
    medianGainVsBase: rnd(quantile(gains.map((u) => u.gainVsBase), 0.5), 2),
    topGains: gains.slice().sort((a, b) => b.gainVsBase - a.gainVsBase).slice(0, 10).map((u) => ({
      id: u.id, name: u.name, cost: u.costBase, upCost: u.cost, baseWinRateDelta: baseRecords.find((b) => b.id === u.id)?.winRateDelta ?? null,
      upWinRateDelta: u.winRateDelta, gainVsBase: u.gainVsBase, suggestedCostUp: u.suggestedCost, flagUp: u.flag,
    })),
    reference: upRef,
    realizedReference: realizedUpRef,
    overCount: upRecords.filter((u) => u.flag === 'overpowered').length,
    underCount: upRecords.filter((u) => u.flag === 'underpowered').length,
    byCost: upAggregates.byCost,
    byType: upAggregates.byType,
  };

  const meta = {
    schemaVersion: BALANCE_SCHEMA,
    generatedAt: new Date().toISOString(),
    generatedAtLocal: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }),
    script: 'scripts/analyze-cards.mjs',
    command: 'node scripts/analyze-cards.mjs',
    runtimeSeconds: rnd((Date.now() - STARTED_AT) / 1000, 1),
    model: {
      name: WIN_RATE_MODEL, version: netInfo.version || null, label: netInfo.label || null, trained_at: netInfo.trained_at || null,
      params: netInfo.params || null, metrics: netInfo.metrics || null, arch: netInfo.arch || null,
    },
    seeds: { count: SEED_COUNT, baseSeed: BASE_SEED, playSeeds: SEEDS.playSeeds, combatSeeds: SEEDS.combatSeeds },
    pool: {
      totalCards: CARDS.length,
      playableBaseCards: PLAYABLE_CARDS.length,
      analyzedBase: baseRecords.filter((c) => !c.error).length,
      analyzedUp: upRecords.filter((c) => !c.error).length,
      skipped: 'token/非收藏/不可打出/诅咒（由 cards.js 的 collectible、!unplayable、!token、type∈unit|spell|gear 过滤）',
      baseCounts: {
        unit: PLAYABLE_CARDS.filter((c) => c.type === 'unit').length,
        spell: PLAYABLE_CARDS.filter((c) => c.type === 'spell').length,
        gear: PLAYABLE_CARDS.filter((c) => c.type === 'gear').length,
      },
    },
    errors: { base: baseRecords.filter((c) => c.error).length, up: upRecords.filter((c) => c.error).length },
    countSamples: { seedsPerCard: SEED_COUNT },
    referenceState: {
      round: REF_ROUND, energy: REF_ENERGY, heroHp: REF_HP, deckSize: REF_DECK_SIZE,
      board: BOARD_STUMPS.map((b) => ({ slot: b.slot, sourceCard: b.sourceCardId, tribe: b.tribe, atk: b.atk, hp: b.hp, maxHp: b.maxHp, range: b.range, cost: STUMP_COST })),
      handFillers: HAND_FILLERS, extraEnemyHandCard: EXTRA_FILLER, deckCycle: DECK_CYCLE, revivePool: REVIVE_POOL, vanillaProbeHolder: PROBE_HOLDER,
    },
    metricDefinitions: {
      winRateDelta: '主指标（百分点）：出牌结算后把能量还原到基准值的 estimateWinRate(player) − 空过对照（仅移除此牌、无效果、能量为基准值）的 estimateWinRate(player)。衡量结算后的即时净效果，已剔除费用与值网络能量偏置。',
      deltaPerCost: 'winRateDelta / 费用；0 费为 null。',
      immediateDelta: '出牌前 → 出牌后（不还原能量）的 estimateWinRate 差；受值网络对剩余能量的偏好影响，仅作诊断。',
      immediateEffectDelta: '出牌后（原样）− 空过且已付费用对照（仅移除此牌并扣除费用）的 estimateWinRate 差；即 immediateDelta − nullPlayDelta。',
      nullPlayDelta: '空过且付费用对照 − 出牌前；负值主要反映值网络对“花掉费用 + 少一张手牌”的定价，是 immediateDelta 偏置的来源。',
      realizedDelta: '出牌并结算一回合（runCombat：战斗、回合结束触发、进入下一回合）后的 estimateWinRate − 不出牌并同样结算（保留手牌）的 estimateWinRate；覆盖延迟触发与战斗，包含保留手牌的机会成本。',
      powerScore: '（winRateDelta − referenceDelta）/ 残差σ；|powerScore| ≥ 1 标 overpowered / underpowered，否则 balanced。',
      realizedPowerScore: '（realizedDelta − realizedReferenceDelta）/ realized 残差σ；实时结算曲线的交叉验证 z 值。',
      consensusScore: '（powerScore + realizedPowerScore）/ 2；同时高于两条费用曲线时为正，用于交叉验证两个指标。',
      suggestedCost: 'clamp(round((winRateDelta − 截距)/斜率), 0, 7)，由费用参考曲线反推的启发式建议费用。',
      deltaOverVanilla: 'winRateDelta − 同费用白板单位探针的 winRateDelta（真实牌相对纯身材的附加值）。',
    },
    methodology: {
      play: '真实引擎 playCard；单位自动站位（autoPlaceSlot）；指向牌用 legalTargets + canPlay 校验并按固定目标评分规则选目标。',
      targetRule: '敌方：若效果含 destroy，优先满足 cond=damaged / maxCost 的目标，其余按 atk*1.3+hp+missingHp*0.2；友方：sacrifice 选 atk*1.2+hp+missingHp*0.2 最小者，buff/gainKeyword 选 atk*1.3+hp+missingHp*0.4 最大者，shield/heal 选 missingHp*3+atk*0.5+hp 最大者。',
      control: '主指标对照状态 = 从同一参考状态移除手牌第 1 格（待测牌），能量保持基准值，不触发任何效果；所有分支每次 cloneState。',
      turnResolution: 'realizedDelta：play 后以 combatSeed 重置 state.rng 再 runCombat；不出牌分支同样重置 rng 后 runCombat，保证成对比较。',
      random: '每张牌使用同一组 playSeeds/combatSeeds；主指标 stdDev/stdErr 基于 netEffect 的逐种子结果。',
      vanillaProbes: '费用 1-7 的身材取真实单位 攻+血 的上中位数，攻击=ceil(总/2)、生命=floor(总/2)；0 费取 1/1；合成卡不入 CARD_MAP，仅用 makeUnitFromCard 放到场上。',
      referenceFit: '基础版与升级版分别拟合 OLS（逐张牌，不按费用加权）；残差σ = sqrt(SSE/(n-2))。',
      energyNormalisation: '主指标评估前把玩家能量设回基准 7；因此费用与“获得能量”都被抵消（后者见 caveats: energy-effects，改看 immediateDelta / realizedDelta）。',
      crossCheck: 'realized 曲线同样按 OLS 拟合；realizedPowerScore / realizedFlag 与主指标独立计算；consensusScore 为两者 z 的平均。',
    },
    diagnostics: {
      energySensitivity: {
        description: '镜像基准状态（双方同手牌同场面，第 7 回合）下仅改变玩家能量时的 estimateWinRate(player)，用于说明主指标为何归一化能量。',
        values: energySensitivity,
      },
    },
  };

  const out = {
    meta,
    reference: {
      base: { ...baseRef, example: `winRateDelta ≈ ${rnd(baseRef.intercept, 2)} + ${rnd(baseRef.slope, 2)} × cost` },
      up: { ...upRef, example: `winRateDelta ≈ ${rnd(upRef.intercept, 2)} + ${rnd(upRef.slope, 2)} × cost` },
      realizedBase: { ...realizedBaseRef, example: `realizedDelta ≈ ${rnd(realizedBaseRef.intercept, 2)} + ${rnd(realizedBaseRef.slope, 2)} × cost` },
      realizedUp: { ...realizedUpRef, example: `realizedDelta ≈ ${rnd(realizedUpRef.intercept, 2)} + ${rnd(realizedUpRef.slope, 2)} × cost` },
    },
    vanillaBaseline: { holder: PROBE_HOLDER, monotonic: probeMonotonic, probes: probeResults, fit: { ...probeFit, example: `winRateDelta ≈ ${rnd(probeFit.intercept, 2)} + ${rnd(probeFit.slope, 2)} × cost` } },
    aggregates: { ...aggregates, upgraded: { ...upAggregates, reference: upRef } },
    upgrades: upgradesSummary,
    rankings,
    specialLists,
    sanity,
    cards: records,
  };

  // 6) write outputs
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
  out.meta.runtimeSeconds = rnd((Date.now() - STARTED_AT) / 1000, 1);
  const md = buildMarkdown(out);
  fs.writeFileSync(OUT_JSON, JSON.stringify(out, null, 2));
  fs.writeFileSync(OUT_MD, md);

  // 7) console summary
  console.log('');
  console.log('==================== 卡牌平衡分析摘要 ====================');
  console.log(`模型: ${WIN_RATE_MODEL} / ${netInfo.label} | 基础版有效 ${baseRecords.filter((c) => !c.error).length}/${PLAYABLE_CARDS.length} | 升级版有效 ${upRecords.filter((c) => !c.error).length} | 错误 ${baseRecords.filter((c) => c.error).length + upRecords.filter((c) => c.error).length}`);
  console.log(`费用曲线(base): ${out.reference.base.example} | R²=${rnd(baseRef.r2, 3)} | 残差σ=${rnd(baseRef.residualStdDev, 2)}`);
  console.log(`费用曲线(realized): ${out.reference.realizedBase.example} | R²=${rnd(realizedBaseRef.r2, 3)} | 残差σ=${rnd(realizedBaseRef.residualStdDev, 2)}`);
  console.log(`白板基准: ${probeResults.map((q) => `${q.cost}费(${q.atk}/${q.hp})=${fmt(q.winRateDelta, 1, true)}`).join(' ')}`);
  console.log('能量敏感性(镜像基准, 玩家能量0..10):', energySensitivity.map((x) => `${x.energy}→${x.playerWinRate}`).join(' '));
  console.log('费用段均值:', aggregates.byCost.map((g) => `${g.cost}费 ${fmt(g.meanWinRateDelta, 1, true)} (n=${g.count}, /能量 ${fmt(g.meanDeltaPerCost, 1, true)})`).join(' | '));
  console.log('类型均值:', aggregates.byType.map((g) => `${g.typeName} ${fmt(g.meanWinRateDelta, 1, true)} /能量 ${fmt(g.meanDeltaPerCost, 2, true)}`).join(' | '));
  console.log('合理性检查:', sanity.checks.map((c) => `${c.id}=${c.pass ? 'PASS' : 'FAIL'}`).join(' '), '=>', sanity.allPass ? 'ALL PASS' : 'FAILED');
  console.log('标记数量(base): 主指标 超模/亏模/均衡 =', `${aggregates.flagCounts.primary.overpowered}/${aggregates.flagCounts.primary.underpowered}/${aggregates.flagCounts.primary.balanced}`, '| realized =', `${aggregates.flagCounts.realized.overpowered}/${aggregates.flagCounts.realized.underpowered}/${aggregates.flagCounts.realized.balanced}`, `| 双超模 ${aggregates.flagCounts.bothOverpowered} 双亏模 ${aggregates.flagCounts.bothUnderpowered} 冲突 ${aggregates.flagCounts.divergent}`);
  console.log('TOP 5 超模:', rankings.topOverpowered.slice(0, 5).map((c) => `${c.name}(${c.cost}费, Δ${fmt(c.winRateDelta, 1, true)}, z${fmt(c.powerScore, 2, true)}, 建议${c.suggestedCost}费)`).join(' | '));
  console.log('TOP 5 亏模:', rankings.topUnderpowered.slice(0, 5).map((c) => `${c.name}(${c.cost}费, Δ${fmt(c.winRateDelta, 1, true)}, z${fmt(c.powerScore, 2, true)}, 建议${c.suggestedCost}费)`).join(' | '));
  console.log(`输出: ${path.relative(ROOT, OUT_JSON)} (${(fs.statSync(OUT_JSON).size / 1024).toFixed(1)} KB) | ${path.relative(ROOT, OUT_MD)} (${(fs.statSync(OUT_MD).size / 1024).toFixed(1)} KB)`);
  console.log(`耗时: ${((Date.now() - STARTED_AT) / 1000).toFixed(1)}s`);
  if (!sanity.allPass) process.exitCode = 1;
}

try {
  main();
} catch (e) {
  console.error('[card-balance] 致命错误:', e && e.stack ? e.stack : e);
  process.exit(1);
}
