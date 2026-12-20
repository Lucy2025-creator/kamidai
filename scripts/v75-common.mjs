// KAMIDAI v7.5 · 评测 / 闭环共享运行时（零第三方依赖，只读 src/v5）
//
// 职责：
//   · 固定评测集装载（training/v74/ladder/meta-decks.json 优先，回退 src/v5/deck-db.js 的 DECK_DB）
//   · 双向换边 / 隐藏信息 / 固定种子的 JS 引擎对局 harness
//   · 统计：Wilson 95%CI、配对 bootstrap 95%CI、符号检验、Elo 重锚
//   · 对手策略注册表：greedy / score / mcts / lookahead / uct-strong / v65-anchor / prev-gen
//
// 合规边界：本模块不修改 src/、不修改 expert-weights.js；不读取对手 truth 手牌。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import * as bots from '../src/v5/v70-bots.js';
import * as expert from '../src/v5/expert.js';
import * as strong from '../src/v5/v73-search-strong.js';
import * as P from '../src/v5/v74-policy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const V75_DIR = path.join(ROOT, 'training', 'v75');
export const EVAL_DIR = path.join(V75_DIR, 'eval');
export const RESULTS_DIR = path.join(EVAL_DIR, 'results');
export const LOOP_DIR = path.join(V75_DIR, 'loop');
export const TRAJ_DIR = path.join(LOOP_DIR, 'trajectory');
export const CKPT_DIR = path.join(LOOP_DIR, 'checkpoints');
export const TRAIN_DIR = path.join(V75_DIR, 'train');

export const HERO_IDS = [
  'druid', 'hunter', 'mage', 'paladin', 'priest', 'rogue',
  'shaman', 'warlock', 'warrior', 'deathknight', 'demonhunter',
];
export const ARCHETYPES = ['aggro', 'midrange', 'control', 'combo'];

// ---------------------------------------------------------------- 装载

export function loadJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

export function atomicWrite(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const t = p + '.tmp';
  fs.writeFileSync(t, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(t, p);
}

function normalizeDeck(d, source) {
  const cards = Array.isArray(d.cards) ? d.cards : [];
  return {
    id: d.id,
    name: d.name || d.id,
    nameEn: d.nameEn || null,
    heroId: d.heroId,
    archetype: ARCHETYPES.includes(d.archetype) ? d.archetype : 'midrange',
    source: d.source || source,
    format: d.format || d.era || 'standard',
    cards,
    cardCount: cards.length,
    sizeOk: cards.length === 30,
    isStandard: (d.format || d.era || 'standard') === 'standard',
    tier: d.tier || null,
    bucket: d.bucket || null,
    sourceDetail: d.sourceDetail || null,
  };
}

/** 装载固定评测池；优先 v74 ladder meta，回退 DECK_DB。 */
export function loadDeckPool() {
  const metaPath = path.join(ROOT, 'training', 'v74', 'ladder', 'meta-decks.json');
  if (fs.existsSync(metaPath)) {
    const meta = loadJson(metaPath, { decks: [] });
    const decks = (meta.decks || []).map((d) => normalizeDeck(d, 'meta-decks'));
    if (decks.length >= 10) return { decks, source: 'training/v74/ladder/meta-decks.json' };
  }
  const decks = DECK_DB.map((d) => normalizeDeck(d, 'DECK_DB'));
  return { decks, source: 'src/v5/deck-db.js DECK_DB' };
}

import { DECK_DB } from '../src/v5/deck-db.js';

let _poolCache = null;
/** 同步缓存版评测池装载（测试 / 闭环复用）。 */
export function loadDeckPoolSync() {
  if (!_poolCache) _poolCache = loadDeckPool();
  return _poolCache;
}

// ---------------------------------------------------------------- 弱项牌组（任务点名）

export const WEAK_DECK_SPECS = [
  { id: 'ladder_wild_quest-druid', label: '任务德', archetype: 'quest', note: '任务组件上手率 / 进度节奏弱项' },
  { id: 'ladder_wild_quest-warlock', label: '任务术', archetype: 'quest', note: '任务线展开与反手解场弱项' },
  { id: 'ext_npc_npc-warrior-egg', label: '战士蛋', archetype: 'egg', note: '蛋体系铺场 / 破蛋节奏弱项' },
  { id: 'hist_053', label: 'hist_053', archetype: 'historical', note: '历史归档牌组，动作空间覆盖抽检' },
  { id: 'solo_7', label: 'solo_7', archetype: 'solo', note: '自对弈历史快照牌组' },
  { id: 'starter_demonhunter', label: 'starter-demonhunter', archetype: 'starter', note: '起始恶魔猎手，新手线弱项' },
];

/** 弱项训练配比（占一轮产局的比例；random=0）。缺失牌组自动剔除并记 omitted。 */
export function buildWeakMix(pool) {
  const byId = new Map(pool.map((d) => [d.id, d]));
  const included = [], omitted = [];
  for (const spec of WEAK_DECK_SPECS) {
    const d = byId.get(spec.id);
    if (d) included.push({ ...spec, heroId: d.heroId, cards: d.cards });
    else omitted.push(spec);
  }
  // 基础配比：任务类 0.22×2，蛋 0.18，历史/快照 0.12×2，新手 0.14；归一化到 1。
  const raw = { quest: 0.22, egg: 0.18, historical: 0.12, solo: 0.12, starter: 0.14 };
  const totalRaw = included.reduce((s, w) => s + (raw[w.archetype] || 0.1), 0) || 1;
  const mix = included.map((w) => ({
    id: w.id, label: w.label, archetype: w.archetype, heroId: w.heroId,
    weight: +((raw[w.archetype] || 0.1) / totalRaw).toFixed(4),
  }));
  return { mix, omitted, note: '弱项牌组专项配比；random 基线占比为 0，不进入课程。' };
}

// ---------------------------------------------------------------- 评测集选择

/**
 * 挑选 ≥minDecks 套、覆盖 11 职业的固定评测集。
 * 优先：env 来源、30 张、标准环境；同职业内按环境报告排名；弱项点名牌组强制纳入。
 */
export function selectEvalDecks(pool, opts = {}) {
  const minDecks = opts.minDecks || 57;
  const perHero = opts.perHero || 6;
  const byHero = new Map(HERO_IDS.map((h) => [h, []]));
  const rankOf = (d) => d.sourceDetail?.rank ?? 999;
  for (const d of pool) {
    if (!HERO_IDS.includes(d.heroId)) continue;
    byHero.get(d.heroId).push(d);
  }
  for (const list of byHero.values()) {
    list.sort((a, b) => {
      const sa = (a.source === 'env' ? 0 : 1) + (a.sizeOk ? 0 : 1) + (a.isStandard ? 0 : 1);
      const sb = (b.source === 'env' ? 0 : 1) + (b.sizeOk ? 0 : 1) + (b.isStandard ? 0 : 1);
      return sa - sb || rankOf(a) - rankOf(b);
    });
  }

  const picked = new Map();
  const push = (d) => { if (d && !picked.has(d.id)) picked.set(d.id, d); };

  // 1) 弱项强制纳入
  const weakMissing = [];
  for (const spec of WEAK_DECK_SPECS) {
    const d = pool.find((x) => x.id === spec.id);
    if (d) push(d); else weakMissing.push(spec);
  }
  // 2) 每职业取前 perHero 套（排序后 env/30 张/标准优先）
  for (const h of HERO_IDS) {
    const list = byHero.get(h);
    for (let i = 0; i < Math.min(perHero, list.length); i++) push(list[i]);
  }
  // 3) 若总数仍不足 minDecks，按职业轮转补齐
  let hIdx = 0, guard = 0;
  while (picked.size < minDecks && guard < pool.length * 2) {
    const h = HERO_IDS[hIdx % HERO_IDS.length];
    const list = byHero.get(h);
    const d = list[pickedByHero(picked, h)];
    if (d) push(d);
    hIdx++; guard++;
  }

  const decks = [...picked.values()];
  const byHeroCount = {};
  const byArch = {};
  for (const d of decks) {
    byHeroCount[d.heroId] = (byHeroCount[d.heroId] || 0) + 1;
    byArch[d.archetype] = (byArch[d.archetype] || 0) + 1;
  }
  return {
    decks,
    coverage: { total: decks.length, byHero: byHeroCount, byArchetype: byArch, heroesCovered: Object.keys(byHeroCount).length },
    weakMissing,
  };
}

function pickedByHero(picked, hero) {
  let n = 0;
  for (const d of picked.values()) if (d.heroId === hero) n++;
  return n;
}

// ---------------------------------------------------------------- PRNG

export function mkRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- 策略注册表

/** 把 v74-policy 模型包成策略函数（评测用确定性 argmax，记录熵）。 */
function modelPolicy(model) {
  return (state, side, rng) => {
    if (!state || state.winner || side !== state.active) return { type: 'end' };
    const f = P.stateFeaturesFromObs(state, side);
    const acts = safeActions(state, side);
    if (!acts.length) return { type: 'end' };
    const afs = acts.map(P.actionFeatures);
    const res = P.forwardPolicy(model, f, afs);
    let best = 0;
    for (let i = 1; i < res.probs.length; i++) if (res.probs[i] > res.probs[best]) best = i;
    return acts[best] || { type: 'end' };
  };
}

function safeActions(state, side) {
  try { return enumerateActions(state, side, { positions: false }); } catch { return []; }
}

/**
 * 取对手策略。
 * @param {string} name greedy|score|mcts|lookahead|uct-strong|v65-anchor|prev-gen|candidate
 * @param {object} opts { model, budget, mctsPlayouts }
 */
export function getPolicy(name, opts = {}) {
  switch (name) {
    case 'greedy':
      return (st, side, r) => bots.policyAction('greedy', st, side, r, 8);
    case 'score':
      return (st, side, r) => bots.policyAction('score', st, side, r, 8);
    case 'mcts':
      return (st, side, r) => bots.policyAction('mcts', st, side, r, opts.mctsPlayouts || 16);
    case 'lookahead':
      return (st, side, r) => strong.chooseStrongAction(st, side, { ...strong.STRONG_PRESETS.strong, rng: r });
    case 'uct-strong':
      return (st, side, r) => strong.chooseStrongAction(st, side, { ...strong.STRONG_PRESETS.deep, rng: r });
    case 'v65-anchor':
      return (st, side, r) => {
        try { return expert.quickPolicyAction(st, side, r); } catch { return { type: 'end' }; }
      };
    case 'prev-gen':
    case 'candidate':
      if (opts.model) return modelPolicy(opts.model);
      return (st, side, r) => {
        try { return expert.quickPolicyAction(st, side, r); } catch { return { type: 'end' }; }
      };
    default:
      throw new Error(`unknown policy: ${name}`);
  }
}

// ---------------------------------------------------------------- 对局 harness

/**
 * 单局：A 先手（player）、B 后手（enemy）。隐藏信息：策略只读公开观测 + 己方手牌。
 * @returns {{winner:'player'|'enemy'|'draw', turns:number, failure:string|null}}
 */
export function playGame(deckA, deckB, polA, polB, seed) {
  let st;
  try {
    st = createBattle({
      heroId: deckA.heroId, enemyHeroId: deckB.heroId,
      playerDeck: deckA.cards, enemyDeck: deckB.cards, seed,
    });
  } catch (e) {
    return { winner: 'draw', turns: 0, failure: String((e && e.message) || e) };
  }
  const ra = mkRng(seed * 3 + 1);
  const rb = mkRng(seed * 5 + 3);
  let steps = 0, outer = 0;
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a;
        try { a = now === 'player' ? polA(st, 'player', ra) : polB(st, 'enemy', rb); } catch { a = { type: 'end' }; }
        try { applyAction(st, now, a, []); }
        catch {
          try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; }
          break;
        }
        steps++;
        if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) {
    return { winner: 'draw', turns: st?.turn || 0, failure: String((e && e.message) || e) };
  }
  return { winner: st.winner || 'draw', turns: st.turn, failure: null };
}

// ---------------------------------------------------------------- 统计

export function wilsonCI(wins, n, z = 1.96) {
  if (!n) return { winrate: 0, lower: 0, upper: 0, n: 0, wins: 0 };
  const p = wins / n, denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const half = z * Math.sqrt(Math.max(0, p * (1 - p) / n) + z * z / (4 * n * n)) / denom;
  return {
    winrate: +p.toFixed(4),
    lower: +Math.max(0, center - half).toFixed(4),
    upper: +Math.min(1, center + half).toFixed(4),
    n, wins,
  };
}

/**
 * 配对 bootstrap：逐局成对采样（A/B 同 seed 换边），估计胜率差 Δ 的 95% CI。
 * @param {number[]} scoresA 我方视角每局得分（胜=1, 平=0.5, 负=0）
 * @param {number[]} scoresB 对手视角每局得分（与 A 对齐成对）
 */
export function pairedBootstrap(scoresA, scoresB, B = 2000, seed = 1) {
  const n = Math.min(scoresA.length, scoresB.length);
  if (!n) return { meanDelta: 0, ci95: [0, 0], winrateA: 0, n: 0, B: 0 };
  const diff = [];
  for (let i = 0; i < n; i++) diff.push(scoresA[i] - scoresB[i]);
  const rng = mkRng(seed);
  const means = [];
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += diff[Math.floor(rng() * n)];
    means.push(s / n);
  }
  means.sort((a, b) => a - b);
  const lo = means[Math.floor(0.025 * B)];
  const hi = means[Math.floor(0.975 * B)];
  const meanA = scoresA.reduce((s, x) => s + x, 0) / n;
  return {
    meanDelta: +(diff.reduce((s, x) => s + x, 0) / n).toFixed(4),
    ci95: [+(lo || 0).toFixed(4), +(hi || 0).toFixed(4)],
    winrateA: +meanA.toFixed(4),
    n, B,
  };
}

/** 符号检验：成对胜负，返回正负局数与双侧 p（正态近似）。 */
export function signTest(scoresA, scoresB) {
  const n = Math.min(scoresA.length, scoresB.length);
  let pos = 0, neg = 0, tie = 0;
  for (let i = 0; i < n; i++) {
    const d = scoresA[i] - scoresB[i];
    if (d > 1e-9) pos++; else if (d < -1e-9) neg++; else tie++;
  }
  const m = pos + neg;
  let p = 1;
  if (m > 0) {
    const z = Math.abs((pos - neg) / Math.sqrt(m));
    p = +(2 * (1 - normalCdf(z))).toFixed(4);
  }
  return { pos, neg, tie, n, pTwoSided: p };
}

function normalCdf(z) { return 0.5 * (1 + erf(z / Math.SQRT2)); }
function erf(x) {
  const sign = x < 0 ? -1 : 1; x = Math.abs(x);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return sign * y;
}

// ---------------------------------------------------------------- Elo

export function eloExpected(rA, rB) { return 1 / (1 + Math.pow(10, (rB - rA) / 400)); }
export function eloUpdate(rA, rB, scoreA, k = 32) {
  const eA = eloExpected(rA, rB);
  return [rA + k * (scoreA - eA), rB - k * (scoreA - eA)];
}

/** Elo 重锚：把一组评分平移到指定均值（默认 1000），保留相对差。 */
export function eloReanchor(ratings, targetMean = 1000) {
  const ids = Object.keys(ratings);
  if (!ids.length) return { ratings, mean: targetMean };
  const mean = ids.reduce((s, id) => s + ratings[id], 0) / ids.length;
  const out = {};
  for (const id of ids) out[id] = Math.round(ratings[id] - mean + targetMean);
  return { ratings: out, mean: targetMean, rawMean: +mean.toFixed(2) };
}
