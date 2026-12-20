// KAMIDAI v7.1 · 对手卡组后验校准（轻量）
//
// 只用公开观测（对手已打出牌、职业）作为特征；truth 牌组仅作为训练标签，不进入推断特征。
// 样本：training/v67/ss-hidden-obs.jsonl（SoloStone 公开 obs，truth 标签）+ 我方引擎确定性对局。
// 校准目标：在留出验证集上最大化真实牌组后验对数似然（兼看 Top-1/Top-5）。
// 拟合内容：softmax 温度 T、来源先验乘子、匹配/未命中权重的轻量网格 + 坐标搜索。
// 产物：training/v71/deck/model.json（params 供 belief.js 注入；metrics 为拟合/验证口径）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { countOf, bayesBelief, predictFullDeck, setBeliefModel } from '../src/v5/belief.js';
import { createBattle, enumerateActions, applyAction, other } from '../src/v5/engine.js';
import { loadSoloSamples, loadLegacyObsSamples, matchDeckId, HELD_OUT, canonId, hashStr } from './v71-deck-samples.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v71', 'deck');


// ---------------------------------------------------------------------------
// 样本构造（真实 SoloStone 隐藏信息样本 + 上一轮固定集 + 引擎确定性对局）
// ---------------------------------------------------------------------------

// 引擎对局：确定性，记录公开出牌序列（truth 仅标签）
function loadEngineSamples(n) {
  const list = DECK_DB.filter((d) => d && HS_HERO_IDS.includes(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
  const out = [];
  const evalStateLocal = (st, side) => {
    if (st.winner === side) return 1e6;
    if (st.winner === 'draw') return 0;
    if (st.winner) return -1e6;
    const me = st.players[side], foe = st.players[other(side)];
    let score = 0;
    for (const u of me.board || []) score += (u.atk || 0) + (u.hp || 0) * 0.9;
    for (const u of foe.board || []) score -= (u.atk || 0) + (u.hp || 0) * 0.9;
    score += ((me.hp || 0) + (me.armor || 0)) * 0.5 - ((foe.hp || 0) + (foe.armor || 0)) * 0.5;
    return score;
  };
  for (let i = 0; i < n; i++) {
    const a = list[(i * 3 + 1) % list.length];
    let b = list[(i * 7 + 5) % list.length];
    if (b === a) b = list[(i * 7 + 6) % list.length];
    const st = createBattle({ heroId: a.heroId, enemyHeroId: b.heroId, playerDeck: a.cards, enemyDeck: b.cards, seed: (7100017 + i * 104729) >>> 0 });
    const playedIds = [];
    let steps = 0;
    while (!st.winner && st.turn <= 44 && steps < 320) {
      const side = st.active;
      const before = (st.players[side].cardsPlayed || []).map((c) => (typeof c === 'string' ? c : c && c.cardId));
      const acts = enumerateActions(st, side, { positions: false });
      let act = acts[0] || { type: 'end' };
      let bestV = -Infinity;
      for (const x of acts) {
        const sim = JSON.parse(JSON.stringify(st));
        try { applyAction(sim, side, x, null); } catch (e) { continue; }
        const v = evalStateLocal(sim, side);
        if (v > bestV) { bestV = v; act = x; }
      }
      try { applyAction(st, side, act, null); } catch (e) { break; }
      steps++;
      if (side === 'enemy') {
        const after = (st.players.enemy.cardsPlayed || []).map((c) => (typeof c === 'string' ? c : c && c.cardId));
        for (const id of after) if (id && id !== 'coin' && !before.includes(id) && !playedIds.includes(id)) playedIds.push(id);
      }
    }
    out.push({ source: 'engine', heroId: b.heroId, trueDeckId: b.id, trueCards: b.cards.slice(), playedIds });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 后验评分（与 belief.js 口径一致；参数可校准）
// ---------------------------------------------------------------------------
const DEFAULT_PARAMS = {
  temperature: 1.0,
  matchScale: 1.0,
  sourceWeight: { env: 1.0, pro: 0.9, historical: 0.45, starter: 0.15, external: 0.6 },
  rarityBonus: { legendary: 0.55, epic: 0.38, rare: 0.25, common: 0.12 },
  classBonus: 0.15,
  keyCardBonus: 0.3,
  rarityPenalty: { legendary: -1.5, epic: -1.1, rare: -0.8, common: -0.35 },
  classPenalty: -0.5,
  discoverableFactor: 0.5,
  unknownCardPenalty: -0.2,
  // v7.2 · OOD 整局预测先验混合
  priorBlend: 0.5, priorPower: 1.0, cooccurBoost: 0.25, confidenceSharpness: 1.0,
  oodFullDeckSlots: 30,
};

function cardMeta(id) {
  const c = V5_CARDS[id];
  if (!c) return null;
  const rarity = c.rarity || 'common';
  const isClass = !!c.cls && c.cls !== 'neutral' && c.cls !== 'token';
  const discoverable = !!c.token || (c.cls === 'neutral' && rarity === 'common') || (c.effects || []).some((e) => e.op === 'discover' || e.op === 'random' || e.op === 'generate');
  return { c, rarity, isClass, discoverable };
}

function buildIndex() {
  const byHero = new Map();
  for (const d of DECK_DB) {
    if (!d || !d.heroId || !Array.isArray(d.cards)) continue;
    if (!HS_HERO_IDS.includes(d.heroId)) continue;
    const count = new Map();
    const unique = [];
    for (const id of d.cards) {
      const n = count.get(id) || 0;
      if (!n) unique.push(id);
      count.set(id, n + 1);
    }
    if (!byHero.has(d.heroId)) byHero.set(d.heroId, []);
    byHero.get(d.heroId).push({ deckId: d.id, name: d.name, heroId: d.heroId, archetype: d.archetype, source: d.source, cards: d.cards, count, unique, keyCards: d.keyCards || [] });
  }
  return byHero;
}

function scoreDeck(d, observed, seenCount, p) {
  let s = 0;
  let excluded = false;
  for (const id of observed) {
    const meta = cardMeta(id);
    const inDeck = d.count.get(id) || 0;
    const n = seenCount.get(id) || 1;
    if (inDeck > 0) {
      const bonus = (p.rarityBonus[meta?.rarity] ?? 0.12) * p.matchScale + (meta?.isClass ? p.classBonus : 0);
      s += bonus * Math.min(n, inDeck);
      if (d.keyCards.includes(id)) s += p.keyCardBonus;
      if (n > inDeck) {
        if (inDeck === 1) { excluded = true; break; }
        s -= 1.5 * (n - inDeck);
      }
    } else if (meta) {
      let pen = p.rarityPenalty[meta.rarity] ?? -0.35;
      if (meta.isClass) pen += p.classPenalty;
      if (meta.discoverable) pen *= p.discoverableFactor;
      s += pen;
    } else {
      s += p.unknownCardPenalty;
    }
  }
  if (excluded) return null;
  const priorW = p.sourceWeight[d.source] ?? 0.3;
  const clipped = Math.max(-20, Math.min(20, s));
  return Math.log(Math.max(1e-9, priorW)) + clipped / p.temperature;
}

function posterior(heroId, observed, p, index) {
  const decks = index.get(heroId) || [];
  const scored = [];
  for (const d of decks) {
    const lv = scoreDeck(d, observed, countOf(observed), p);
    if (lv == null) continue;
    scored.push({ d, lv });
  }
  if (!scored.length) return { all: [], top: null };
  const maxLv = Math.max(...scored.map((x) => x.lv));
  const w = scored.map((x) => ({ ...x, w: Math.exp(x.lv - maxLv) }));
  const total = w.reduce((a, x) => a + x.w, 0);
  const all = w.map((x) => ({ deckId: x.d.deckId, probability: x.w / total, cards: x.d.cards }));
  all.sort((a, b) => b.probability - a.probability);
  return { all, top: all[0] || null };
}

// 分阶段揭示点（与评测口径一致），避免按完整序列过拟合导致早期/OOD 过度锐化
const STAGES = [1, 3, 5, 8, 12];

function evaluate(samples, p, index) {
  let ll = 0, top1 = 0, top5 = 0, entropy = 0, n = 0;
  for (const s of samples) {
    if (!s.trueDeckId) continue;
    for (const stage of STAGES) {
      const observed = s.playedIds.slice(0, stage);
      if (!observed.length) continue;
      const { all } = posterior(s.heroId, observed, p, index);
      if (!all.length) continue;
      const ids = all.map((x) => x.deckId);
      const idx = ids.indexOf(s.trueDeckId);
      if (idx === 0) top1++;
      if (idx >= 0 && idx < 5) top5++;
      ll += Math.log(Math.max(1e-9, all[idx] ? all[idx].probability : 0));
      for (const x of all) if (x.probability > 1e-12) entropy -= x.probability * Math.log2(x.probability);
      n++;
    }
  }
  return {
    n, top1: n ? +(top1 / n).toFixed(4) : 0, top5: n ? +(top5 / n).toFixed(4) : 0,
    logLik: n ? +(ll / n).toFixed(4) : 0, entropy: n ? +(entropy / n).toFixed(4) : 0,
  };
}

// OOD 整局 30 张预测评分（库外/变体；truth 仅标签，特征全部来自公开观测）
const OOD_STAGES = [5, 12];
function multisetEqual(a, b) {
  const ca = countOf(a), cb = countOf(b);
  if (ca.size !== cb.size) return false;
  for (const [id, n] of ca) if ((cb.get(id) || 0) !== n) return false;
  return true;
}
function evaluateOOD(samples, p) {
  setBeliefModel(p);
  let recall = 0, jaccard = 0, exact = 0, n = 0;
  for (const s of samples) {
    if (!s.trueCards.length) continue;
    const trueSet = new Set(s.trueCards.map(canonId));
    for (const stage of OOD_STAGES) {
      const observed = s.playedIds.slice(0, stage);
      if (!observed.length) continue;
      const belief = bayesBelief(s.heroId, observed);
      const pred = predictFullDeck(belief);
      const predSet = new Set(pred.deck.map(canonId));
      let inter = 0;
      for (const id of trueSet) if (predSet.has(id)) inter++;
      recall += inter / trueSet.size;
      jaccard += inter / (trueSet.size + predSet.size - inter || 1);
      exact += multisetEqual(pred.deck, s.trueCards) ? 1 : 0;
      n++;
    }
  }
  return {
    n, recall: n ? +(recall / n).toFixed(4) : 0,
    jaccard: n ? +(jaccard / n).toFixed(4) : 0,
    exact: n ? +(exact / n).toFixed(4) : 0,
  };
}

function main() {
  const solo = loadSoloSamples();
  const legacy = loadLegacyObsSamples().filter((s) => s.hasTruth);
  const engine = loadEngineSamples(40);
  const all = [...solo, ...legacy, ...engine];

  // 库内样本按 deckId 哈希 70/30 切分；库外样本按 gameId 哈希 70/30 切分（OOD 校验）
  const train = [], val = [], oodTrain = [], oodVal = [];
  for (const s of all) {
    if (s.trueDeckId) {
      (hashStr(s.trueDeckId) < 0.7 ? train : val).push(s);
    } else {
      (hashStr(s.gameId || s.heroId) < 0.7 ? oodTrain : oodVal).push(s);
    }
  }
  // 网格拟合抽样控量（CPU 2–4 线程以内；完整样本在评测脚本上跑）
  const cap = (arr, n) => arr.slice(0, n);
  const [trainF, valF, oodTrainF, oodValF] = [cap(train, 500), cap(val, 300), cap(oodTrain, 500), cap(oodVal, 250)];

  const index = buildIndex();
  const base = JSON.parse(JSON.stringify(DEFAULT_PARAMS));

  // 网格搜索温度 / 匹配强度 / 未命中惩罚（温度不下调到 1 以下，避免早期与 OOD 过度锐化）
  const grid = {
    temperature: [1.0, 1.15, 1.3, 1.5],
    matchScale: [0.9, 1.0, 1.1],
    missPenaltyScale: [0.7, 0.85, 1.0],
  };
  let best = { params: base, val: evaluate(valF, base, index), ood: evaluateOOD(oodValF, base) };
  const score = (v, o) => v.logLik + 0.5 * o.jaccard;
  for (const temperature of grid.temperature) {
    for (const matchScale of grid.matchScale) {
      for (const missPenaltyScale of grid.missPenaltyScale) {
        const p = JSON.parse(JSON.stringify(base));
        p.temperature = temperature; p.matchScale = matchScale;
        for (const k of Object.keys(p.rarityPenalty)) p.rarityPenalty[k] *= missPenaltyScale;
        const v = evaluate(valF, p, index);
        const o = evaluateOOD(oodValF, p);
        if (score(v, o) > score(best.val, best.ood)) best = { params: p, val: v, ood: o };
      }
    }
  }
  // 来源先验乘子坐标搜索（env/pro/historical/starter/external）
  const p = best.params;
  for (const src of Object.keys(p.sourceWeight)) {
    let bestW = p.sourceWeight[src], bestScore = score(best.val, best.ood);
    for (const m of [0.7, 0.85, 1.0, 1.15, 1.3]) {
      const q = JSON.parse(JSON.stringify(p)); q.sourceWeight[src] = m;
      const v = evaluate(valF, q, index);
      const o = evaluateOOD(oodValF, q);
      if (score(v, o) > bestScore) { bestScore = score(v, o); bestW = m; }
    }
    p.sourceWeight[src] = bestW;
  }
  // v7.2 OOD 先验混合参数坐标搜索（先验份额 / 牌频幂次 / 共现加成）
  const priorGrid = {
    priorBlend: [0.35, 0.5, 0.65],
    priorPower: [0.8, 1.0, 1.2],
    cooccurBoost: [0.1, 0.25, 0.4],
  };
  for (const key of Object.keys(priorGrid)) {
    let bestV = p[key], bestScore = score(best.val, best.ood);
    for (const m of priorGrid[key]) {
      const q = JSON.parse(JSON.stringify(p)); q[key] = m;
      const v = evaluate(valF, q, index);
      const o = evaluateOOD(oodValF, q);
      if (score(v, o) > bestScore) { bestScore = score(v, o); bestV = m; }
    }
    p[key] = bestV;
  }
  best.val = evaluate(valF, p, index);
  best.ood = evaluateOOD(oodValF, p);
  const trainMetrics = evaluate(trainF, p, index);
  const oodTrainMetrics = evaluateOOD(oodTrainF, p);

  const report = {
    version: 'v71-deck-2',
    trainedAt: new Date().toISOString(),
    nSamples: all.length,
    split: {
      train: train.length, val: val.length, oodTrain: oodTrain.length, oodVal: oodVal.length,
      fitted: { train: trainF.length, val: valF.length, oodTrain: oodTrainF.length, oodVal: oodValF.length },
      solo: solo.length, legacy: legacy.length, engine: engine.length,
    },
    params: p,
    metrics: { train: trainMetrics, val: best.val, oodTrain: oodTrainMetrics, oodVal: best.ood },
    notes: '轻量后验校准 + v7.2 OOD 先验混合：温度/来源先验/匹配未命中权重 + 同职业牌频/共现/曲线牌型先验；truth 仅作标签，特征全部来自公开观测。样本量有限，参数仅作先验缩放，不代表天梯真实胜率。',
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'model.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('[v71-deck-train] 样本', all.length, 'train', train.length, 'val', val.length, 'oodTrain', oodTrain.length, 'oodVal', oodVal.length);
  console.log('[v71-deck-train] 库内验证集:', JSON.stringify(best.val));
  console.log('[v71-deck-train] OOD 验证集:', JSON.stringify(best.ood));
  console.log('[v71-deck-train] 参数:', JSON.stringify(p));
  console.log('[saved]', path.relative(ROOT, path.join(OUT_DIR, 'model.json')));
}

main();
