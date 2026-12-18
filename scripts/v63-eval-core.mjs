// KAMIDAI v6.3 · 未知对手卡组评测公用核心（牌池划分 / 搜索策略 / 头对头）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import { STARTER_DECKS, CLASSES, HS_HERO_IDS, V5_CARDS, poolFor } from '../src/v5/cards.js';
import { evalState, cardRating } from '../src/v5/ai.js';
import { stateFeatures, quickPolicyAction } from '../src/v5/expert.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function rngOf(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }

function dedupe(list) {
  const seen = new Set(), out = [];
  for (const d of list) {
    const k = d.heroId + ':' + (d.deck || []).map((c) => (typeof c === 'string' ? c : c.cardId)).slice().sort().join(',');
    if (!d.deck || !d.deck.length || seen.has(k)) continue;
    seen.add(k); out.push(d);
  }
  return out;
}

export function makeSyntheticDecks(n, seed) {
  const rng = rngOf(seed), out = [];
  const heroes = [...HS_HERO_IDS, ...CLASSES.filter((c) => !HS_HERO_IDS.includes(c))];
  const pools = new Map();
  for (const h of heroes) {
    const ids = (poolFor(h) || []).filter((id) => { const c = V5_CARDS[id]; return c && !c.token && c.type !== 'hero'; });
    const bag = [];
    for (const id of ids) { const c = V5_CARDS[id]; if (!c) continue; const cost = Number(c.cost) || 0; const w = cost <= 2 ? 3 : cost <= 4 ? 2 : cost <= 6 ? 1.2 : 0.7; for (let i = 0; i < Math.max(1, Math.round(w * 2)); i++) bag.push(id); }
    pools.set(h, bag);
  }
  for (let i = 0; i < n; i++) {
    const h = heroes[i % heroes.length]; const bag = pools.get(h); const deck = []; const cnt = new Map(); let guard = 0;
    while (deck.length < 30 && guard++ < 4000) { const id = bag[Math.floor(rng() * bag.length)]; const c = V5_CARDS[id]; if (!c) continue; const maxC = c.rarity === 'legendary' ? 1 : 2; const used = cnt.get(id) || 0; if (used >= maxC) continue; cnt.set(id, used + 1); deck.push(id); }
    out.push({ heroId: h, deck, name: `synth:${h}#${i}` });
  }
  return out;
}

/** 与 scripts/v63-hidden-train.mjs 相同的牌池划分：训练池 4/5，留出 1/5（哈希），再加 24 套随机合成牌组 */
export function loadDeckPools() {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));
  const envDecks = (env.decks || []).filter((d) => Array.isArray(d.deck) && d.deck.length >= 20).map((d) => ({ heroId: d.heroId, deck: d.deck, name: d.name, kind: 'env', weight: 2.0 }));
  const starterDecks = CLASSES.map((h) => ({ heroId: h, deck: STARTER_DECKS[h], name: 'starter:' + h, kind: 'starter', weight: 1.0 }));
  let proDecks = [];
  try { const pro = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/pro-decks.json'), 'utf8')); proDecks = (pro.decks || []).map((d) => ({ heroId: d.heroId, deck: d.cards, name: `pro:${d.player}:${d.archetypeRaw || d.id}`, kind: 'pro', weight: 3.0 })); } catch (e) {}
  const unique = dedupe([...proDecks, ...envDecks, ...starterDecks]);
  const trainDecks = [], holdoutDecks = [];
  for (const d of unique) {
    const k = d.heroId + ':' + d.deck.map((c) => (typeof c === 'string' ? c : c.cardId)).slice().sort().join(',');
    (fnv1a(k) % 5 === 0 ? holdoutDecks : trainDecks).push(d);
  }
  const synthDecks = makeSyntheticDecks(24, 20261218);
  return { trainDecks, holdoutDecks, synthDecks, unseenDecks: [...holdoutDecks, ...synthDecks], unique };
}

export function modelEval(st, side, model) {
  if (st.winner === side) return 1e6; if (st.winner === 'draw') return 0; if (st.winner) return -1e6;
  const f = stateFeatures(st, side); let z = Number(model.bias) || 0; const w = model.w;
  for (let i = 0; i < f.length; i++) z += (Number(w[i]) || 0) * f[i];
  const mix = Number.isFinite(model.baseMix) ? model.baseMix : 0.45;
  return evalState(st, side) * mix + z * 9 * (1 - mix);
}

export function cheapActionScore(st, side, a) {
  if (!a) return -1e9;
  if (a.type === 'end') return 0.15;
  const p = st.players[side];
  if (a.type === 'play') {
    const c = p.hand[a.handIndex]; if (!c) return -1e9;
    const cr = cardRating(c.cardId, !!c.upgraded);
    let s = c.type === 'minion' ? 1.35 + Math.min(6, cr * 0.34) + (c.atk || 0) * 0.32 + (c.hp || 0) * 0.22
      : c.type === 'weapon' ? 1.2 + (c.atk || 0) * 0.55 + (c.dur || 0) * 0.3
      : c.type === 'location' ? 1.6 + Math.min(4, cr * 0.25) : 1.15 + Math.min(6, cr * 0.36);
    if (c.target && a.target) s += a.target.type === 'hero' && a.target.side !== side ? 0.35 : 0.15;
    return s;
  }
  if (a.type === 'attack') {
    const atkU = a.attacker.type === 'hero' ? null : p.board.find((u) => u.uid === a.attacker.uid);
    const atk = a.attacker.type === 'hero' ? (p.heroAtk || p.weapon?.atk || 0) : (atkU?.atk || 0);
    const t = a.target;
    if (t.type === 'hero') return 1.35 + atk * 0.45 + (t.side !== side && st.players[t.side].hp <= atk ? 30 : 0);
    const fu = st.players[t.side].board.find((u) => u.uid === t.uid); if (!fu) return -1e9;
    const lethal = atk >= fu.hp; const dies = (fu.atk || 0) >= (atkU ? (atkU.hp || 0) : 999);
    return 1.0 + atk * 0.28 + (lethal ? 1.65 : 0) - (dies && !(atkU?.kw?.divineShield) ? 1.25 : 0) + (fu.kw?.taunt ? 0.55 : 0) + (fu.atk || 0) * 0.22;
  }
  if (a.type === 'heroPower') return 1.55;
  if (a.type === 'location') return 1.7;
  if (a.type === 'trade') return 0.5;
  return 0.5;
}

export function searchBestAction(st, root, model, depth, width) {
  if (st.winner || st.active !== root) return { a: { type: 'end' }, val: modelEval(st, root, model) };
  const acts = enumerateActions(st, root, { positions: false });
  if (acts.length <= 1) return { a: { type: 'end' }, val: modelEval(st, root, model) };
  const ranked = [];
  for (let i = 0; i < acts.length; i++) { const a = acts[i]; if (a.type === 'end') continue; ranked.push({ a, s: cheapActionScore(st, root, a) }); }
  ranked.sort((x, y) => y.s - x.s);
  const cands = ranked.slice(0, width);
  let bestA = { type: 'end' }, bestV = modelEval(st, root, model) + 0.02;
  for (let ci = 0; ci < cands.length; ci++) {
    const a = cands[ci].a; const sim = cloneState(st);
    try { applyAction(sim, root, a, null); } catch (e) { continue; }
    let v;
    if (sim.winner === root) { bestA = a; bestV = 1e5 + ci; break; }
    if (sim.winner === 'draw') v = 0; else if (sim.winner) v = -1e5;
    else if (depth > 1 && sim.active === root) v = searchBestAction(sim, root, model, depth - 1, width).val + 0.04;
    else v = modelEval(sim, root, model) + 0.06;
    if (v > bestV) { bestV = v; bestA = a; }
  }
  return { a: bestA, val: bestV };
}

export function modelPolicy(model, depth, width) {
  return (st, side) => searchBestAction(st, side, model, depth, width).a;
}
export function quickPolicy() {
  return (st, side) => quickPolicyAction(st, side, rngOf((st.seed || 1) * 31 + st.turn * 7 + (side === 'player' ? 1 : 2)));
}

export function playGame(da, db, policyA, policyB, seed) {
  const st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.deck, enemyDeck: db.deck, seed });
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a; try { a = (now === 'player' ? policyA : policyB)(st, now); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  return st.winner || 'draw';
}

/** 交换先后手各打一局（同种子同牌组），返回候选方战绩 */
export function headToHead(polCand, polOpp, decks, nGames, seedBase) {
  let cw = 0, pw = 0, dr = 0; const pairs = Math.ceil(nGames / 2);
  for (let i = 0; i < pairs; i++) {
    const da = decks[(i * 3 + 1) % decks.length]; let db = decks[(i * 7 + 5) % decks.length]; if (db === da) db = decks[(i * 7 + 6) % decks.length];
    const seed = (seedBase + i * 104729) >>> 0;
    const w1 = playGame(da, db, polCand, polOpp, seed);
    if (w1 === 'player') cw++; else if (w1 === 'enemy') pw++; else dr++;
    const w2 = playGame(da, db, polOpp, polCand, seed);
    if (w2 === 'enemy') cw++; else if (w2 === 'player') pw++; else dr++;
  }
  const g = cw + pw + dr;
  return { games: g, wins: cw, losses: pw, draws: dr, winrate: +((cw + dr * 0.5) / Math.max(1, g)).toFixed(3) };
}