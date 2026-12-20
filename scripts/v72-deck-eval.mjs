// KAMIDAI v7.2 · 对手卡组后验 / 整局 30 张识别 / 自定义卡组分析评测
//
// 数据源（与 v71 对齐并扩展）：
//   A. training/v71/solo/deck-obs.jsonl × deck-truth/（公开观测；truth 仅评分标签，不进推断特征）
//   B. training/v67/ss-hidden-obs.jsonl + obs-stream（固定集；无 truth 不计分）
//   C. 我方引擎确定性自对弈对局（真实牌组取自 DECK_DB；记录公开出牌序列）
//
// 双库口径：
//   - 新库口径：当前 DECK_DB（433 原始 + solo 真实牌组）；library = 多重集命中且非留出；
//   - 旧口径（433 库 holdout）：对 original-433-signatures.json 命中；未命中一律 OOD，
//     新入库样本不会被误算成 OOD。
//
// 指标（揭示点 N=1,3,5,8,12）：Top-1/Top-5、后验熵(bits)、整局 30 张 predRecall/predJaccard/
// predAccuracy、严格 ID strictRecall/strictJaccard、信息价值 gap、推断价值、单样本推断耗时中位/p95。
//
// 用法：
//   node scripts/v72-deck-eval.mjs --mode baseline   # 改动前基线（忽略 model.json）
//   node scripts/v72-deck-eval.mjs --mode new         # 改动后（加载 training/v72/deck/model.json）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, enumerateActions, applyAction, cloneState, other } from '../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { determinizeFromBelief } from '../src/v5/deck-intel.js';
import { bayesBelief, beliefEntropy, countOf, classPoolFallback, setBeliefModel, predictFullDeck } from '../src/v5/belief.js';
import { analyzeDeckProfile, normalizeCards, recommendReplacements } from '../src/v5/deck-eval.js';
import {
  loadSoloSamples, loadLegacyObsSamples, HELD_OUT, OOD_ALLOWED, ORIGINAL_HELD_OUT,
  ORIGINAL_ALLOWED, canonId,
} from './v72-deck-samples.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v72', 'deck');
const MODEL_FILE = path.join(OUT_DIR, 'model.json');

const argv = process.argv.slice(2);
const mode = (argv.includes('--mode') ? argv[argv.indexOf('--mode') + 1] : 'new');
const ENGINE_GAMES = Math.max(10, Math.min(80, Number(process.env.KAMIDAI_DECK_GAMES || 36)));
const REVEAL_POINTS = [1, 3, 5, 8, 12];
const ROLLOUTS = Number(process.env.KAMIDAI_ROLLOUTS || 2);
const MAX_STEPS = 320;

// ---------------------------------------------------------------------------
// 公开静态评估（贪心），与 v67-intel-eval 口径一致
// ---------------------------------------------------------------------------
function kwBonus(u) {
  const kw = u.kw || {};
  return (kw.taunt ? 0.8 : 0) + (kw.divineShield ? 1.0 : 0) + (kw.lifesteal ? 0.7 : 0)
    + (kw.poisonous ? 1.0 : 0) + (kw.windfury ? 0.8 : 0);
}
function evalStateLocal(st, side) {
  if (st.winner === side) return 1e6;
  if (st.winner === 'draw') return 0;
  if (st.winner) return -1e6;
  const me = st.players[side], foe = st.players[other(side)];
  let score = 0;
  for (const u of me.board || []) score += (u.atk || 0) * 1.0 + (u.hp || 0) * 0.9 + kwBonus(u);
  for (const u of foe.board || []) score -= (u.atk || 0) * 1.0 + (u.hp || 0) * 0.9 + kwBonus(u);
  score += ((me.hp || 0) + (me.armor || 0)) * 0.5 - ((foe.hp || 0) + (foe.armor || 0)) * 0.5;
  score += ((me.hand || []).length) * 0.15 - ((foe.hand || []).length) * 0.15;
  if (me.weapon) score += (me.weapon.atk || 0) * (me.weapon.dur || 0);
  if (foe.weapon) score -= (foe.weapon.atk || 0) * (foe.weapon.dur || 0);
  return score;
}
function greedyAction(st, side) {
  const acts = enumerateActions(st, side, { positions: false });
  if (acts.length <= 1) return { type: 'end' };
  let best = acts[0], bestV = -Infinity;
  for (const a of acts) {
    const sim = cloneState(st);
    try { applyAction(sim, side, a, null); } catch (e) { continue; }
    let v = evalStateLocal(sim, side);
    if (sim.winner === side) v += 1e5; else if (sim.winner) v -= 1e5;
    if (v > bestV) { bestV = v; best = a; }
  }
  return best;
}
function rolloutGreedy(st, side) {
  let steps = 0;
  while (!st.winner && st.turn <= 44 && steps < MAX_STEPS) {
    const aAct = greedyAction(st, st.active);
    try { applyAction(st, st.active, aAct, null); } catch (e) { break; }
    steps++;
    if (aAct.type === 'end') continue;
  }
  if (st.winner === side) return 1;
  if (st.winner === 'draw') return 0.5;
  return 0;
}

// ---------------------------------------------------------------------------
// 隐藏区域对填（仅评测/oracle；推断模块不读取）
// ---------------------------------------------------------------------------
function fillHandLike(st, hand, pool, keepCoin) {
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (!c || (keepCoin && c.cardId === 'coin')) continue;
    const id = pool.length ? pool.splice(Math.floor(Math.random() * pool.length), 1)[0] : pool[0];
    const card = V5_CARDS[id] || {};
    hand[i] = {
      uid: st.uid++, cardId: id, name: card.name || id, type: card.type || 'minion',
      cost: card.cost ?? 0, atk: card.atk || 0, hp: card.hp || card.dur || 1, kw: card.kw || {},
      effects: card.effects || [], upgraded: false,
    };
  }
}
function oracleFill(st, side, trueCards, observed) {
  const foe = st.players[other(side)];
  const seen = countOf(observed);
  const deckCount = countOf(trueCards);
  const pool = [];
  for (const [id, dc] of deckCount) {
    const obs = Math.min(seen.get(id) || 0, dc);
    for (let k = 0; k < dc - obs; k++) pool.push(id);
  }
  fillHandLike(st, foe.hand, pool, true);
  fillHandLike(st, foe.deck, pool, false);
  foe.heroCard = null;
}
function randomFill(st, side) {
  const foe = st.players[other(side)];
  const fb = classPoolFallback(foe.heroId);
  const pool = [];
  for (let i = 0; i < foe.hand.length + foe.deck.length; i++) pool.push(fb[Math.floor(Math.random() * fb.length)]);
  fillHandLike(st, foe.hand, pool, true);
  fillHandLike(st, foe.deck, pool, false);
  foe.heroCard = null;
}

function pickDecks(i) {
  const list = DECK_DB.filter((d) => d && HS_HERO_IDS.includes(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
  const a = list[(i * 3 + 1) % list.length];
  let b = list[(i * 7 + 5) % list.length];
  if (b === a) b = list[(i * 7 + 6) % list.length];
  return { a, b };
}

function generateEngineGame(seed, i) {
  const { a, b } = pickDecks(i);
  const st = createBattle({ heroId: a.heroId, enemyHeroId: b.heroId, playerDeck: a.cards, enemyDeck: b.cards, seed });
  const trueDeck = b;
  const playedIds = [];
  const snapshots = [];
  let steps = 0;
  while (!st.winner && st.turn <= 44 && steps < MAX_STEPS) {
    const side = st.active;
    const before = (st.players[side].cardsPlayed || []).map((c) => (typeof c === 'string' ? c : c && c.cardId));
    const aAct = greedyAction(st, side);
    try { applyAction(st, side, aAct, null); } catch (e) { break; }
    steps++;
    if (side === 'enemy') {
      const after = (st.players.enemy.cardsPlayed || []).map((c) => (typeof c === 'string' ? c : c && c.cardId));
      for (const id of after) {
        if (id && id !== 'coin' && !before.includes(id) && !playedIds.includes(id)) playedIds.push(id);
      }
      if ((playedIds.length === 3 || playedIds.length === 6) && snapshots.length < 2) snapshots.push(cloneState(st));
    }
  }
  return {
    source: 'engine', heroId: trueDeck.heroId, trueDeckId: trueDeck.id,
    trueDeckIdOriginal: trueDeck.id,
    trueCards: trueDeck.cards.slice(), playedIds, snapshots, winner: st.winner || 'draw',
  };
}

// 合法变体：从留出牌组替换 ≤3 张同职业/中立牌，构造 OOD 牌组（truth 为变体）
function makeVariant(deck, rng) {
  const pool = V5_CARD_LIST.filter((c) => c && !c.token && (c.cls === deck.heroId || c.cls === 'neutral'));
  const counts = countOf(deck.cards);
  const cards = deck.cards.slice();
  const swaps = 1 + Math.floor(rng() * 3);
  for (let k = 0; k < swaps; k++) {
    const repl = pool[Math.floor(rng() * pool.length)];
    if (!repl) break;
    const max = repl.rarity === 'legendary' ? 1 : 2;
    if ((counts.get(repl.id) || 0) >= max) continue;
    const idx = Math.floor(rng() * cards.length);
    cards[idx] = repl.id;
    counts.set(repl.id, (counts.get(repl.id) || 0) + 1);
  }
  return cards;
}

// ---------------------------------------------------------------------------
// 预测与指标
// ---------------------------------------------------------------------------
function nameOf(id) {
  const c = V5_CARDS[id];
  return c ? c.name : null;
}
// 卡级重合按牌名归并（同名多版本视为同一张牌）；排除幸运币
function setOf(ids) {
  return new Set((ids || []).map(nameOf).filter((x) => x && !/幸运币/.test(x)));
}
function idSetOf(ids) {
  return new Set((ids || []).map(canonId).filter((x) => x && x !== 'COIN'));
}
function overlap(trueSet, predSet) {
  let inter = 0;
  for (const id of trueSet) if (predSet.has(id)) inter++;
  const recall = trueSet.size ? inter / trueSet.size : 0;
  const jaccard = trueSet.size ? inter / (trueSet.size + predSet.size - inter || 1) : 0;
  return { inter, recall, jaccard };
}

function predict(heroId, observed, allowedIds) {
  const belief = bayesBelief(heroId, observed, { allowedDeckIds: allowedIds || null });
  const all = belief.allDecks || belief.decks || [];
  const top = all[0] || null;
  return { belief, all, top, entropy: beliefEntropy(all) };
}

function multisetEqual(a, b) {
  const ca = countOf(a), cb = countOf(b);
  if (ca.size !== cb.size) return false;
  for (const [id, n] of ca) if ((cb.get(id) || 0) !== n) return false;
  return true;
}

function scoreAtReveal(sample, n, allowedIds) {
  if (!sample.trueCards || !sample.trueCards.length) return null; // 无 truth：仅自监督监控，不参与评分
  const observed = sample.playedIds.slice(0, n);
  const { belief, all, top, entropy } = predict(sample.heroId, observed, allowedIds);
  const trueName = setOf(sample.trueCards);
  const trueId = idSetOf(sample.trueCards);
  let top1 = 0, top5 = 0, deckRecall = 0, deckJaccard = 0, exact = 0;
  if (sample.trueDeckId) {
    const ids = all.map((d) => d.deckId);
    top1 = ids[0] === sample.trueDeckId ? 1 : 0;
    top5 = ids.slice(0, 5).includes(sample.trueDeckId) ? 1 : 0;
    exact = top1;
  }
  if (top) {
    const dName = overlap(trueName, setOf(top.cards));
    deckRecall = dName.recall; deckJaccard = dName.jaccard;
  }
  // v7.2 完整 30 张预测牌组（高置信锚定 × 后验模板混合 × 同职业先验混合，整数分配）
  const pred = predictFullDeck(belief);
  const pName = overlap(trueName, setOf(pred.deck));
  const pId = overlap(trueId, idSetOf(pred.deck));
  const predExact = multisetEqual(pred.deck, sample.trueCards) ? 1 : 0;
  return {
    top1, top5, entropy,
    recall: deckRecall, jaccard: deckJaccard, exact,
    predRecall: pName.recall, predJaccard: pName.jaccard, predExact,
    strictRecall: pId.recall, strictJaccard: pId.jaccard,
    confidence: pred.summary.confidence,
    anchored: !!pred.summary.anchored,
    n: observed.length,
  };
}

function aggregate(rows) {
  const valid = rows.filter(Boolean);
  const avg = (k) => valid.length ? valid.reduce((a, r) => a + r[k], 0) / valid.length : 0;
  return {
    games: rows.length,
    top1: +avg('top1').toFixed(4),
    top5: +avg('top5').toFixed(4),
    entropy: +avg('entropy').toFixed(4),
    accuracy: +avg('exact').toFixed(4),
    recall: +avg('recall').toFixed(4),
    jaccard: +avg('jaccard').toFixed(4),
    predRecall: +avg('predRecall').toFixed(4),
    predJaccard: +avg('predJaccard').toFixed(4),
    predAccuracy: +avg('predExact').toFixed(4),
    strictRecall: +avg('strictRecall').toFixed(4),
    strictJaccard: +avg('strictJaccard').toFixed(4),
  };
}

function measureGap(samples) {
  const snaps = [];
  for (const s of samples) for (const snap of s.snapshots) snaps.push({ state: snap, sample: s });
  if (!snaps.length) {
    return { snapshots: 0, beliefWinrate: null, oracleWinrate: null, randomWinrate: null,
      gapOracleBelief: null, inferenceValue: null, note: '当前数据源无中局快照，未测量决策胜率 gap。' };
  }
  let bel = 0, ora = 0, rnd = 0, n = 0;
  for (const { state, sample } of snaps) {
    for (let r = 0; r < ROLLOUTS; r++) {
      const sB = cloneState(state); determinizeFromBelief(sB, 'player', Math.random); bel += rolloutGreedy(sB, 'player');
      const sO = cloneState(state); oracleFill(sO, 'player', sample.trueCards, sample.playedIds); ora += rolloutGreedy(sO, 'player');
      const sR = cloneState(state); randomFill(sR, 'player'); rnd += rolloutGreedy(sR, 'player');
      n++;
    }
  }
  const beliefWinrate = +(bel / n).toFixed(4);
  const oracleWinrate = +(ora / n).toFixed(4);
  const randomWinrate = +(rnd / n).toFixed(4);
  return {
    snapshots: snaps.length, rollouts: ROLLOUTS,
    beliefWinrate, oracleWinrate, randomWinrate,
    gapOracleBelief: +(oracleWinrate - beliefWinrate).toFixed(4),
    inferenceValue: +(beliefWinrate - randomWinrate).toFixed(4),
    note: '贪心静态策略推演到终局的小样本胜率；oracle 为真实牌表对填上界，belief 为公开后验确定化，random 为职业回退池随机。gap 为推断质量代理指标，不等同天梯真实胜率。',
  };
}

// ---------------------------------------------------------------------------
// 自定义卡组分析评测（≥30 套：库内参考 + 合法变体 + 构造快攻/控制/缺前期牌组）
// ---------------------------------------------------------------------------
function buildCustomDecks() {
  const decks = [];
  const refs = DECK_DB.filter((d) => d && HS_HERO_IDS.includes(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
  refs.slice(0, 12).forEach((d) => decks.push({ label: 'reference', heroId: d.heroId, cards: d.cards.slice() }));
  const heroes = ['warrior', 'paladin', 'priest', 'mage'];
  for (const h of heroes) {
    const pool = V5_CARD_LIST.filter((c) => c && !c.token && (c.cls === h || c.cls === 'neutral'));
    const byCost = [...pool].sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0));
    const aggro = byCost.slice(0, 30).map((c) => c.id);
    const control = [...byCost].reverse().slice(0, 30).map((c) => c.id);
    const earlyGap = byCost.filter((c) => (c.cost ?? 0) >= 4).slice(0, 30).map((c) => c.id);
    decks.push({ label: 'aggro', heroId: h, cards: aggro });
    decks.push({ label: 'control', heroId: h, cards: control });
    decks.push({ label: 'gap-early', heroId: h, cards: earlyGap });
  }
  const rng = (() => { let s = 20261220 >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  refs.slice(0, 10).forEach((d) => decks.push({ label: 'variant', heroId: d.heroId, cards: makeVariant(d, rng) }));
  return decks;
}

function evaluateCustomDecks() {
  const decks = buildCustomDecks();
  const rows = [];
  const timing = [];
  let complete = 0, curveCorrect = 0, typeCorrect = 0, archetypeConsistent = 0;
  let synergySupported = 0, synergyTotal = 0, gapSupported = 0, gapTotal = 0, recLegal = 0, recTotal = 0;
  for (const d of decks) {
    const t = process.hrtime.bigint();
    const profile = analyzeDeckProfile(d.heroId, d.cards);
    timing.push(Number(process.hrtime.bigint() - t) / 1e6);

    const rawCurve = Array(11).fill(0);
    const rawTypes = { minion: 0, spell: 0, weapon: 0, location: 0, hero: 0 };
    for (const id of d.cards) {
      const c = V5_CARDS[id]; if (!c) continue;
      rawCurve[Math.min(10, c.cost ?? 0)]++;
      if (c.type === 'minion') rawTypes.minion++;
      else if (c.type === 'spell') rawTypes.spell++;
      else if (c.type === 'weapon') rawTypes.weapon++;
      else if (c.type === 'location') rawTypes.location++;
      else if (c.type === 'hero') rawTypes.hero++;
      if (c.quest) rawTypes.hero++; // 与 featureSignature 口径一致：任务牌同时计入 hero
    }
    const fields = ['heroId', 'validCount', 'avgCost', 'curve', 'types', 'roles', 'archetypeMix', 'matchedArchetype', 'synergies', 'gaps'];
    const missing = fields.filter((f) => profile[f] === undefined || profile[f] === null);
    if (missing.length === 0) complete++;
    if (profile.curve.every((v, i) => v === rawCurve[i])) curveCorrect++;
    if (Object.entries(rawTypes).every(([k, v]) => (profile.types[k] || 0) === v)) typeCorrect++;

    for (const s of profile.synergies) {
      synergyTotal++;
      const r = profile.roles;
      let ok = false;
      if (s.type === 'spell-burst') ok = r.spellDmg >= 1 && r.burn >= 3;
      else if (s.type === 'tempo') ok = r.weapon >= 1 && r.chargeRush >= 1;
      else if (s.type === 'board') ok = r.summon >= 2 && r.taunt >= 1;
      else if (s.type === 'value') ok = r.draw >= 2;
      if (ok) synergySupported++;
    }
    for (const g of profile.gaps) {
      gapTotal++;
      const r = profile.roles;
      let ok = true;
      if (g.includes('前期空窗')) ok = (rawCurve[0] + rawCurve[1] + rawCurve[2]) === 0;
      else if (g.includes('中期断档')) ok = (rawCurve[3] + rawCurve[4]) < 2;
      else if (g.includes('高费')) ok = (rawCurve.slice(6).reduce((a, b) => a + b, 0) / profile.validCount) > 0.25;
      else if (g.includes('解牌')) ok = r.removal + r.aoe === 0;
      else if (g.includes('过牌')) ok = r.draw === 0;
      else if (g.includes('回血')) ok = r.healArmor === 0 && r.minion <= 12;
      if (ok) gapSupported++;
    }
    const recs = recommendReplacements(d.heroId, d.cards, profile.gaps, profile);
    for (const r of recs) {
      recTotal++;
      const c = V5_CARDS[r.id];
      if (c && !c.token && (c.cls === d.heroId || c.cls === 'neutral')) recLegal++;
    }
    const early = rawCurve[0] + rawCurve[1] + rawCurve[2];
    const high = rawCurve.slice(6).reduce((a, b) => a + b, 0);
    let expected = 'midrange';
    if (early >= 18) expected = 'aggro'; else if (high >= 10) expected = 'control';
    if (profile.matchedArchetype === expected) archetypeConsistent++;

    rows.push({
      label: d.label, heroId: d.heroId, requestedCount: profile.requestedCount, validCount: profile.validCount,
      matchedArchetype: profile.matchedArchetype, expectedArchetype: expected,
      synergies: profile.synergies.map((s) => s.type), gaps: profile.gaps, missing,
    });
  }
  timing.sort((a, b) => a - b);
  const n = decks.length;
  return {
    decks: n,
    fieldCompleteness: +(complete / n).toFixed(4),
    curveAccuracy: +(curveCorrect / n).toFixed(4),
    typeAccuracy: +(typeCorrect / n).toFixed(4),
    synergySupportRate: synergyTotal ? +(synergySupported / synergyTotal).toFixed(4) : null,
    gapSupportRate: gapTotal ? +(gapSupported / gapTotal).toFixed(4) : null,
    recommendationLegalRate: recTotal ? +(recLegal / recTotal).toFixed(4) : null,
    archetypeConsistency: +(archetypeConsistent / n).toFixed(4),
    timingMs: {
      samples: timing.length,
      median: timing.length ? +timing[Math.floor(timing.length / 2)].toFixed(4) : 0,
      p95: timing.length ? +timing[Math.floor(timing.length * 0.95)].toFixed(4) : 0,
      max: timing.length ? +timing[timing.length - 1].toFixed(4) : 0,
    },
    rows,
  };
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const t0 = Date.now();

  // 模型加载（baseline 忽略；new 模式读取 model.json 并注入 belief）
  let model = null;
  if (mode !== 'baseline' && fs.existsSync(MODEL_FILE)) {
    model = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8'));
    setBeliefModel(model.params || {});
  }

  const solo = loadSoloSamples();
  const legacy = loadLegacyObsSamples();
  const engine = [];
  for (let i = 0; i < ENGINE_GAMES; i++) engine.push(generateEngineGame((7200017 + i * 104729) >>> 0, i));

  // OOD 变体：为留出牌组各造 1 套合法变体
  const rng = (() => { let s = 20261220 >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const heldOutDecks = DECK_DB.filter((d) => HELD_OUT.has(d.id));
  const variants = heldOutDecks.slice(0, Math.min(heldOutDecks.length, 24)).map((d) => ({
    source: 'variant', heroId: d.heroId, trueDeckId: null, trueDeckIdOriginal: null,
    trueCards: makeVariant(d, rng), playedIds: [], snapshots: [], winner: 'draw',
  }));

  // 无 truth 的流样本仅作自监督监控；truth 样本进入库内/OOD 评分
  const scored = [...solo, ...legacy.filter((s) => s.hasTruth), ...engine];
  const selfSupervised = legacy.length - legacy.filter((s) => s.hasTruth).length;

  // 新库口径划分
  const library = [], ood = [];
  for (const s of scored) {
    if (s.trueDeckId && !HELD_OUT.has(s.trueDeckId)) library.push(s); else ood.push(s);
  }
  for (const v of variants) ood.push(v);

  // 旧口径（433 库 holdout）划分：命中旧库且非旧留出 → 旧库内；其余旧口径 OOD
  const origLibrary = [], origOod = [];
  for (const s of scored) {
    if (s.trueDeckIdOriginal && !ORIGINAL_HELD_OUT.has(s.trueDeckIdOriginal)) origLibrary.push(s); else origOod.push(s);
  }
  for (const v of variants) origOod.push(v);

  const rowsFor = (list, p, excludeHeld, pool) => list.map((s) => {
    const n = Math.min(p, s.playedIds.length);
    const allowed = excludeHeld ? pool : null;
    return scoreAtReveal(s, n, allowed);
  });

  const byPoint = {};
  const bySplit = { library: {}, ood: {} };
  const legacyCaliber = { library: {}, ood: {} };
  const timing = [];
  for (const p of REVEAL_POINTS) {
    const key = `N=${p}`;
    const libRows = rowsFor(library, p, false, null);
    const oodRows = rowsFor(ood, p, true, OOD_ALLOWED);
    const origLibRows = rowsFor(origLibrary, p, true, ORIGINAL_ALLOWED);
    const origOodRows = rowsFor(origOod, p, true, ORIGINAL_ALLOWED);
    byPoint[key] = aggregate([...libRows, ...oodRows]);
    bySplit.library[key] = aggregate(libRows);
    bySplit.ood[key] = aggregate(oodRows);
    legacyCaliber.library[key] = aggregate(origLibRows);
    legacyCaliber.ood[key] = aggregate(origOodRows);
  }

  // 耗时：在每个 reveal 点对 library 样本计时（冷/热混合）
  for (const s of library.slice(0, 30)) {
    for (const p of REVEAL_POINTS) {
      const observed = s.playedIds.slice(0, p);
      const t = process.hrtime.bigint();
      predict(s.heroId, observed, null);
      timing.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
  }
  timing.sort((a, b) => a - b);
  const timingMs = {
    samples: timing.length,
    median: timing.length ? +timing[Math.floor(timing.length / 2)].toFixed(4) : 0,
    p95: timing.length ? +timing[Math.floor(timing.length * 0.95)].toFixed(4) : 0,
    max: timing.length ? +timing[timing.length - 1].toFixed(4) : 0,
  };

  const gap = measureGap(engine);
  const customDeck = evaluateCustomDecks();

  const report = {
    at: new Date().toISOString(),
    mode,
    model: model ? { version: model.version, trainedAt: model.trainedAt, nSamples: model.nSamples, params: model.params, metrics: model.metrics } : null,
    counts: {
      solo: solo.length, legacy: legacy.length, legacyWithTruth: legacy.filter((s) => s.hasTruth).length,
      selfSupervised, engine: engine.length, variants: variants.length,
      library: library.length, ood: ood.length, heldOutDecks: heldOutDecks.length,
      originalLibrary: origLibrary.length, originalOod: origOod.length, originalHeldOut: ORIGINAL_HELD_OUT.size,
      dbTotal: DECK_DB.length,
      scored: scored.length,
    },
    revealPoints: REVEAL_POINTS.map((p) => `N=${p}`),
    byPoint, bySplit, legacyCaliber, gap, timingMs, customDeck,
    method: {
      top1: '真实 deckId 出现在后验第 1 位（library 有效）',
      top5: '真实 deckId 出现在后验前 5 位（library 有效）',
      entropy: '-Σ p·log2 p（bits，全部候选卡组）',
      accuracy: 'top-1 与真实 deckId 完全一致的比例',
      recall: '真实牌组独有卡牌被 top-1 库内候选牌组包含的 card-level 召回',
      jaccard: '真实牌组与 top-1 库内候选牌组独有卡牌集合的 Jaccard',
      predRecall: 'v7.2 完整 30 张预测牌组（高置信锚定 × 后验模板混合 × 同职业先验混合）的 card-level 召回',
      predJaccard: '真实牌组与完整预测牌组独有卡牌集合的 Jaccard',
      predAccuracy: '完整预测牌组多重集与真实牌组完全一致的比例',
      strictRecall: '严格 ID（canonId）口径的完整预测召回',
      strictJaccard: '严格 ID（canonId）口径的完整预测 Jaccard',
      gapOracleBelief: 'oracle 全知推演胜率 − 公开后验推演胜率',
      inferenceValue: '公开后验推演胜率 − 随机先验推演胜率',
      caliber: '新库口径=当前 DECK_DB 命中；旧口径=433 库签名快照命中；两口径分列，新入库样本不计入旧口径 OOD',
      ood: '留出牌组 + 合法变体 + 未匹配 obs；OOD 批次后验候选排除留出牌组',
      customDeck: '自定义卡组画像完整率/曲线类型正确率/协同缺口自洽率/建议合法率/分析耗时',
    },
    elapsedMs: Date.now() - t0,
  };

  fs.writeFileSync(path.join(OUT_DIR, `eval-${mode}.json`), JSON.stringify(report, null, 2), 'utf8');
  console.log(`[v72-deck-eval] mode=${mode} | solo=${solo.length} legacy=${legacy.length} engine=${engine.length} variants=${variants.length} | library=${library.length} ood=${ood.length} (旧口径 lib=${origLibrary.length} ood=${origOod.length}) custom=${customDeck.decks}`);
  for (const [k, v] of Object.entries(byPoint)) {
    console.log(`  ${k}: Top1=${v.top1} Top5=${v.top5} 熵=${v.entropy} predRecall=${v.predRecall} predJaccard=${v.predJaccard} predAcc=${v.predAccuracy} strictR=${v.strictRecall} strictJ=${v.strictJaccard}`);
  }
  console.log(`  gap(oracle-belief)=${gap.gapOracleBelief} | 推断价值(belief-random)=${gap.inferenceValue} | 耗时中位=${timingMs.median}ms p95=${timingMs.p95}ms`);
  console.log(`  customDeck: 完整率=${customDeck.fieldCompleteness} 曲线=${customDeck.curveAccuracy} 类型=${customDeck.typeAccuracy} 协同自洽=${customDeck.synergySupportRate} 缺口自洽=${customDeck.gapSupportRate} 建议合法=${customDeck.recommendationLegalRate} 画像耗时中位=${customDeck.timingMs.median}ms p95=${customDeck.timingMs.p95}ms`);
  console.log('[saved]', path.relative(ROOT, path.join(OUT_DIR, `eval-${mode}.json`)));
}

main();
