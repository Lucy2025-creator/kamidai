// KAMIDAI v6.5 · 任意卡组的快速自对弈适配（deck adaptation）
// 思路：AI 不只会那几十套预设卡组——拿到任何玩家提供的卡组，先用该卡组与卡组库里的多套对手快速自对弈，
// 采集「该卡组视角」的隐藏信息局面样本（公开信息 + 己方信息，20 维），从 EXPERT_MODEL 出发做几轮逻辑回归微调，
// 得到一个针对这套牌的轻量适配权重（调整它对节奏/直伤/随机性/资源交换的偏好），并给出自对弈胜率与适配前后的 logloss。
// 这是一个 1~3 秒级的「快速自对弈训练」，配合 analyzeBestMove 的实时最优解分析，让 AI 拿到任何卡组都能快速掌握打法。
import { createBattle, applyAction } from './engine.js';
import { EXPERT_MODEL } from './expert-weights.js';
import { stateFeatures, quickPolicyAction } from './expert.js';
import { HS_HERO_IDS } from './cards.js';
import { DECK_DB } from './deck-db.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => 1 / (1 + Math.exp(-clamp(x, -30, 30)));

function mkRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
function normalizeDeck(deck) {
  return (deck || []).map((c) => String(typeof c === 'string' ? c : (c && c.cardId) || '').replace(/\+$/, '')).filter(Boolean);
}
export function deckKeyOf(heroId, deck) {
  const ids = normalizeDeck(deck).slice().sort();
  return `${heroId}:${fnv1a(ids.join(','))}:${ids.length}`;
}

const _adaptCache = new Map();
export function getAdaptedModel(heroId, deck) {
  const k = deckKeyOf(heroId, deck);
  return _adaptCache.get(k)?.adaptedModel || null;
}
export function getAdaptation(heroId, deck) {
  return _adaptCache.get(deckKeyOf(heroId, deck)) || null;
}
export function clearAdaptCache() { _adaptCache.clear(); }

function loglossOf(model, samples, D) {
  if (!samples.length) return 0;
  let s = 0;
  for (const sp of samples) {
    let z = Number(model.bias) || 0;
    for (let i = 0; i < D; i++) z += (Number(model.w?.[i]) || 0) * sp.f[i];
    const p = Math.min(0.999, Math.max(0.001, sigmoid(z)));
    s += -(sp.y * Math.log(p) + (1 - sp.y) * Math.log(1 - p));
  }
  return s / samples.length;
}

/**
 * 对任意卡组做快速自对弈适配。
 * opts: { games=10, epochs=8, lr=0.035, l2=0.002, budgetMs=2200, seed=1, opponents?, policy?: 'quick'|'lookahead' }
 * 返回 { heroId, deckKey, games, samples, winrate, avgTurns, baseLogloss, adaptedLogloss, adaptedModel, delta, elapsedMs, budgetMs, cached }
 */
export function adaptToDeck(heroId, deck, opts = {}) {
  const ids = normalizeDeck(deck);
  const key = deckKeyOf(heroId, ids);
  if (!opts.force && _adaptCache.has(key)) return { ..._adaptCache.get(key), cached: true };
  const base = EXPERT_MODEL || { bias: 0, w: [] };
  const D = 20;
  const baseModel = { ...base, w: Array.from({ length: D }, (_, i) => Number(base.w?.[i]) || 0) };
  const t0 = Date.now();
  const budgetMs = Math.max(400, Number(opts.budgetMs) || 2200);
  const maxGames = Math.max(1, Number(opts.games) || 10);
  const seedBase = (Number(opts.seed) || 1) >>> 0;
  const rng = mkRng(seedBase * 7919 + 17);

  // 对手池：优先同职业以外的环境/职业/历史牌组，保证对局多样性
  let oppPool = Array.isArray(opts.opponents) && opts.opponents.length ? opts.opponents : null;
  if (!oppPool) {
    const all = (DECK_DB || []).filter((d) => d && HS_HERO_IDS.includes(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
    const weightOf = (d) => (d.source === 'env' ? 3 : d.source === 'pro' ? 2.5 : d.source === 'historical' ? 1.2 : 0.5);
    const bag = [];
    for (const d of all) { const w = Math.max(1, Math.round(weightOf(d))); for (let i = 0; i < w; i++) bag.push(d); }
    oppPool = bag.length ? bag : all;
  }

  const samples = [];
  let games = 0, wins = 0, draws = 0, turns = 0;
  for (let g = 0; g < maxGames && Date.now() - t0 < budgetMs * 0.72; g++) {
    const opp = oppPool[Math.floor(rng() * oppPool.length)];
    if (!opp) break;
    let st;
    try {
      st = createBattle({ heroId, enemyHeroId: opp.heroId, playerDeck: ids, enemyDeck: opp.cards, seed: seedBase * 977 + g * 53 + 11 });
    } catch (e) { continue; }
    const snap = [];
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 40 && steps < 520 && outer++ < 90) {
      const now = st.active, turn0 = st.turn;
      if (now === 'player') {
        const f = stateFeatures(st, 'player');
        let ok = true; for (let i = 0; i < f.length; i++) if (!Number.isFinite(f[i])) { ok = false; break; }
        if (ok) snap.push(f);
      }
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === turn0 && inner++ < 16 && steps < 520) {
        let a; try { a = quickPolicyAction(st, now, rng); } catch (e) { a = { type: 'end' }; }
        try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
        steps++;
        if (!a || a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === turn0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
      if (st.active === now && st.turn === turn0 && !st.winner) break;
    }
    const winner = st.winner || 'draw';
    if (winner === 'player') wins++; else if (winner === 'draw') draws++;
    games++; turns += st.turn;
    const y = winner === 'player' ? 1 : winner === 'draw' ? 0.5 : 0;
    for (const f of snap) samples.push({ f, y });
  }

  // 逻辑回归微调（从 EXPERT_MODEL 出发，小学习率 + L2，保护通用知识不被少量样本带偏）
  const epochs = Math.max(1, Number(opts.epochs) || 8);
  const lr = Number(opts.lr) || 0.035;
  const l2 = Number(opts.l2) || 0.002;
  let w = baseModel.w.slice();
  let bias = Number(baseModel.bias) || 0;
  const n = samples.length;
  if (n >= 8) {
    const idx = new Int32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
    for (let ep = 0; ep < epochs && Date.now() - t0 < budgetMs; ep++) {
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
      const gw = new Float64Array(D); let gb = 0;
      for (let k = 0; k < n; k++) {
        const sp = samples[idx[k]]; const f = sp.f;
        let z = bias; for (let i = 0; i < D; i++) z += w[i] * f[i];
        // 对局结果样本有共享噪声：按小批量均值更新（全量梯度）更稳
        const err = (sigmoid(z) - sp.y) / n;
        for (let i = 0; i < D; i++) gw[i] += err * f[i];
        gb += err;
      }
      for (let i = 0; i < D; i++) w[i] -= lr * (gw[i] + l2 * w[i]);
      bias -= lr * gb;
    }
  }
  for (let i = 0; i < D; i++) if (!Number.isFinite(w[i])) w[i] = baseModel.w[i] || 0;
  if (!Number.isFinite(bias)) bias = baseModel.bias || 0;
  const adaptedModel = { ...baseModel, bias: +bias.toFixed(4), w: w.map((x) => +x.toFixed(4)) };
  let maxDelta = 0;
  for (let i = 0; i < D; i++) maxDelta = Math.max(maxDelta, Math.abs(adaptedModel.w[i] - baseModel.w[i]));
  const result = {
    heroId, deckKey: key, games, samples: n,
    winrate: games ? +(((wins + draws * 0.5) / games)).toFixed(3) : 0,
    avgTurns: games ? +(turns / games).toFixed(1) : 0,
    baseLogloss: +loglossOf(baseModel, samples, D).toFixed(4),
    adaptedLogloss: +loglossOf(adaptedModel, samples, D).toFixed(4),
    adaptedModel,
    delta: { maxAbs: +maxDelta.toFixed(4), weights: adaptedModel.w.map((x, i) => +(x - baseModel.w[i]).toFixed(4)) },
    elapsedMs: Date.now() - t0, budgetMs, cached: false,
  };
  _adaptCache.set(key, result);
  if (_adaptCache.size > 64) { const first = _adaptCache.keys().next().value; _adaptCache.delete(first); }
  return result;
}