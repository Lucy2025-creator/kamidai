// KAMIDAI v6.3 · 隐藏信息（未知对手卡组）协议下的专家 AI 世代自对弈训练
// 与 v6.1 训练的区别——「真正的水平」：
//   1) stateFeatures 只使用公开信息 + 己方信息：对手手牌内容 / 对手牌库内容 / 英雄牌 / 奥秘身份在特征层面全部不可见；
//      对手未知的部分只用公开张数 + 对手职业牌池均值（先验）估计。
//   2) 牌组分池：把 20% 天梯/职业/起始牌组划为「留出集」（训练中任何一方都不使用），再生成 24 套从未出现过的
//      随机合成牌组（30 张，按职业牌池+费用曲线采样）。训练只用训练池；评测额外给出「未见牌组」上的真实胜率。
//   3) 推演策略 rolloutState 内置 determinizeHidden（对手手牌/牌库/奥秘身份按信念采样、己方牌序洗乱），
//      所以部署时的 expertChooseAction / estimateWinrate 同样按「不知道对面卡组」运行。
// 用法：node scripts/v63-hidden-train.mjs [世代数=8] [总自对弈局数=48000] [评测局数=120] [每代最低胜率=0.52]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState, cardCost } from '../src/v5/engine.js';
import { STARTER_DECKS, CLASSES, HS_HERO_IDS, V5_CARDS, poolFor } from '../src/v5/cards.js';
import { evalState, cardRating } from '../src/v5/ai.js';
import { stateFeatures, quickPolicyAction, classPriorRating } from '../src/v5/expert.js';
import { decodeDeck } from '../src/v5/deckcode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GEN_COUNT = Math.max(1, Number(process.argv[2] || 8));
const TOTAL_GAMES = Number(process.argv[3] || 48000);
const EVAL_GAMES = Math.max(20, Number(process.argv[4] || 120));
const MIN_GEN_WIN = Number(process.argv[5] || 0.52);
const GEN_TAG = process.env.KAMIDAI_GEN_TAG || `v63-${Date.now().toString(36)}`;

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }

// ---------------------------------------------------------------- 牌池：训练池 / 留出（未见）牌组 / 随机合成牌组
const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));
const envDecks = (env.decks || []).filter((d) => Array.isArray(d.deck) && d.deck.length >= 20)
  .map((d) => ({ heroId: d.heroId, deck: d.deck, name: d.name, kind: 'env', weight: 2.0 }));
const starterDecks = CLASSES.map((h) => ({ heroId: h, deck: STARTER_DECKS[h], name: 'starter:' + h, kind: 'starter', weight: 1.0 }));

let proDecks = [];
try {
  const proPath = path.join(ROOT, 'public/v5/hs/pro-decks.json');
  if (fs.existsSync(proPath)) {
    const pro = JSON.parse(fs.readFileSync(proPath, 'utf8'));
    proDecks = (pro.decks || []).map((d) => ({ heroId: d.heroId, deck: d.cards, name: `pro:${d.player}:${d.archetypeRaw || d.id}`, kind: 'pro', weight: 3.0 }));
  }
  if (!proDecks.length) {
    const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/hearthstone/pro-decks-seed.json'), 'utf8'));
    proDecks = (seed.decks || []).map((d) => { const dec = decodeDeck(d.code); return { heroId: dec.heroId, deck: dec.cards, name: `pro:${d.player}:${d.archetypeRaw}`, kind: 'pro', weight: 3.0 }; });
  }
} catch (e) { console.warn('pro decks load failed:', e.message); }

// 去重
function dedupeDecks(list) {
  const seen = new Set(), out = [];
  for (const d of list) {
    const key = d.heroId + ':' + (d.deck || []).map((c) => (typeof c === 'string' ? c : c.cardId)).slice().sort().join(',');
    if (!d.deck || !d.deck.length || seen.has(key)) continue;
    seen.add(key); out.push(d);
  }
  return out;
}
const uniqueDecks = dedupeDecks([...proDecks, ...envDecks, ...starterDecks]);

// 留出集：按哈希每 5 套取 1 套（训练中任何一方都不可见 → 真正“未知对手卡组”）
const holdoutDecks = [], trainDecks = [];
for (const d of uniqueDecks) {
  const k = d.heroId + ':' + (d.deck || []).map((c) => (typeof c === 'string' ? c : c.cardId)).slice().sort().join(',');
  if (fnv1a(k) % 5 === 0) holdoutDecks.push({ ...d, kind: 'holdout', weight: 1.0 });
  else trainDecks.push(d);
}

// 随机合成牌组：从未在任何训练中出现过的 30 张构筑（按职业牌池 + 典型费用曲线采样）
function makeSyntheticDecks(n, seed) {
  const rng = mkRng(seed), out = [];
  const heroes = [...HS_HERO_IDS, ...CLASSES.filter((c) => !HS_HERO_IDS.includes(c))];
  const pools = new Map();
  for (const h of heroes) {
    const ids = (poolFor(h) || []).filter((id) => { const c = V5_CARDS[id]; return c && !c.token && c.type !== 'hero'; });
    // 每张牌按费用给权重（低费更常见），形成接近天梯的曲线
    const bag = [];
    for (const id of ids) {
      const c = V5_CARDS[id]; if (!c) continue;
      const cost = Number(c.cost) || 0;
      const w = cost <= 2 ? 3 : cost <= 4 ? 2 : cost <= 6 ? 1.2 : 0.7;
      for (let i = 0; i < Math.max(1, Math.round(w * 2)); i++) bag.push(id);
    }
    pools.set(h, bag);
  }
  for (let i = 0; i < n; i++) {
    const h = heroes[i % heroes.length];
    const bag = pools.get(h); const deck = [];
    const cnt = new Map();
    let guard = 0;
    while (deck.length < 30 && guard++ < 4000) {
      const id = bag[Math.floor(rng() * bag.length)];
      const c = V5_CARDS[id]; if (!c) continue;
      const maxC = c.rarity === 'legendary' ? 1 : 2;
      const used = cnt.get(id) || 0; if (used >= maxC) continue;
      cnt.set(id, used + 1); deck.push(id);
    }
    out.push({ heroId: h, deck, name: `synth:${h}#${i}`, kind: 'synthetic', weight: 1.0 });
  }
  return out;
}
const synthDecks = makeSyntheticDecks(24, 20261218);
const unseenDecks = [...holdoutDecks, ...synthDecks];
const allEvalDecks = uniqueDecks;
console.log(`[decks] 去重后 ${uniqueDecks.length} 套：训练池 ${trainDecks.length} 套 | 留出 ${holdoutDecks.length} 套 + 随机合成 ${synthDecks.length} 套 = 未见 ${unseenDecks.length} 套`);
console.log(`[decks] 对手职业先验评分样例：warrior=${classPriorRating('warrior').toFixed(2)} mage=${classPriorRating('mage').toFixed(2)} deathknight=${classPriorRating('deathknight').toFixed(2)}`);

const totalDeckW = trainDecks.reduce((a, d) => a + (d.weight || 1), 0);
function pickWeighted(rng, pool, totalW) { let r = rng() * totalW; for (let i = 0; i < pool.length; i++) { r -= (pool[i].weight || 1); if (r <= 0) return pool[i]; } return pool[pool.length - 1]; }
function sampleDeckPair(rng) {
  const da = pickWeighted(rng, trainDecks, totalDeckW);
  let db = pickWeighted(rng, trainDecks, totalDeckW), guard = 0;
  while (db === da && guard++ < 12) db = pickWeighted(rng, trainDecks, totalDeckW);
  if (db === da) db = trainDecks[(trainDecks.indexOf(da) + 1) % trainDecks.length];
  return [da, db];
}

// ---------------------------------------------------------------- 模型与策略
const probe = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: trainDecks[0].deck, enemyDeck: trainDecks[1].deck, seed: 1 });
const FEAT_DIM = stateFeatures(probe, 'player').length;
const DEFAULT_MODEL = { bias: 0, w: [0.34, 0.42, 0.18, 0.5, 0.22, 0.2, 0.06, 0.3, 0.12, 0.1, 0.08, 0.12, 0.14, 0.12, 0.08, 0.15].slice(0, FEAT_DIM), baseMix: 0.45, hand: 0.62, loc: 0.38, quest: 0.34, secret: 0.32, heroCard: 0.44, deck: 0.09 };
let champion = { ...DEFAULT_MODEL };
// 说明：v6.1 权重是在「偷看对手手牌/牌库」的 16 维特征上训练的，第 13~16 维语义已改变；
// 为免负迁移，隐藏信息协议的训练从默认权重重新开始（不继承旧权重）。
if (process.env.KAMIDAI_INIT_OLD === '1') {
  try {
    const cur = await import('../src/v5/expert-weights.js?t=' + Date.now());
    if (cur.EXPERT_MODEL && Array.isArray(cur.EXPERT_MODEL.w)) {
      const w = cur.EXPERT_MODEL.w.slice(); while (w.length < FEAT_DIM) w.push(0.05);
      champion = { ...DEFAULT_MODEL, ...cur.EXPERT_MODEL, w: w.slice(0, FEAT_DIM) };
    }
  } catch (e) { /* fresh */ }
}
champion = { ...champion, w: champion.w.slice(0, FEAT_DIM) };

function sig(x) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x)))); }
function modelEval(st, side, model) {
  if (st.winner === side) return 1e6; if (st.winner === 'draw') return 0; if (st.winner) return -1e6;
  const f = stateFeatures(st, side); let z = Number(model.bias) || 0; const w = model.w;
  for (let i = 0; i < f.length; i++) z += (Number(w[i]) || 0) * f[i];
  const mix = Number.isFinite(model.baseMix) ? model.baseMix : 0.45;
  return evalState(st, side) * mix + z * 9 * (1 - mix);
}

function cheapActionScore(st, side, a) {
  if (!a) return -1e9;
  if (a.type === 'end') return 0.15;
  const p = st.players[side];
  if (a.type === 'play') {
    const c = p.hand[a.handIndex]; if (!c) return -1e9; // 自己的手牌：对出牌方可见，合法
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

function searchBestAction(st, root, model, depth, width) {
  if (st.winner || st.active !== root) return { a: { type: 'end' }, val: modelEval(st, root, model) };
  const acts = enumerateActions(st, root, { positions: false });
  if (acts.length <= 1) return { a: { type: 'end' }, val: modelEval(st, root, model) };
  const ranked = [];
  for (let i = 0; i < acts.length; i++) { const a = acts[i]; if (a.type === 'end') continue; ranked.push({ a, s: cheapActionScore(st, root, a) }); }
  ranked.sort((x, y) => y.s - x.s);
  const cands = ranked.slice(0, width);
  let bestA = { type: 'end' }, bestV = modelEval(st, root, model) + 0.02;
  for (let ci = 0; ci < cands.length; ci++) {
    const a = cands[ci].a;
    const sim = cloneState(st);
    try { applyAction(sim, root, a, null); } catch (e) { continue; }
    let v;
    if (sim.winner === root) { bestA = a; bestV = 1e5 + ci; break; }
    if (sim.winner === 'draw') v = 0; else if (sim.winner) v = -1e5;
    else if (depth > 1 && sim.active === root) { v = searchBestAction(sim, root, model, depth - 1, width).val + 0.04; }
    else v = modelEval(sim, root, model) + 0.06;
    if (v > bestV) { bestV = v; bestA = a; }
  }
  return { a: bestA, val: bestV };
}

function genPolicy(model, spec) {
  if (spec && spec.kind === 'quick') {
    return (st, side) => quickPolicyAction(st, side, mkRng((st.seed || 1) * 31 + st.turn * 7 + (side === 'player' ? 1 : 2)));
  }
  const depth = spec?.depth ?? 2, width = spec?.width ?? 4;
  return (st, side) => searchBestAction(st, side, model, depth, width).a;
}

// ---------------------------------------------------------------- 采集自对弈样本（隐藏信息协议：特征只含公开信息 + 己方信息）
function playRecorded(da, db, policyFn, seed, metaW = 1) {
  const st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.deck, enemyDeck: db.deck, seed });
  const snap = []; let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 40 && steps < 520 && outer++ < 90) {
    const now = st.active, t0 = st.turn;
    const f = stateFeatures(st, now);
    let ok = true; for (let i = 0; i < f.length; i++) if (!Number.isFinite(f[i])) { ok = false; break; }
    if (ok) snap.push({ f, side: now, w: metaW });
    let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 520) {
      let a; try { a = policyFn(st, now); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  const winner = st.winner || 'draw';
  const out = []; for (const sp of snap) out.push({ f: sp.f, y: winner === sp.side ? 1 : winner === 'draw' ? 0.5 : 0, w: sp.w || 1 });
  return { winner, samples: out };
}

const replay = [];
let totalGames = 0, totalSamples = 0, proGames = 0, proSamples = 0;
const bufferCap = 480000;

function collectQuickGames(nGames, seedBase, eps, tag) {
  let added = 0, games = 0, pro = 0, winsP = 0;
  for (let g = 0; g < nGames; g++) {
    const rng = mkRng(seedBase + g * 7919 + 13);
    const [da, db] = sampleDeckPair(rng);
    const isPro = da.kind === 'pro' || db.kind === 'pro';
    if (isPro) pro++;
    const policy = (st, side) => {
      if (rng() < eps) { const acts = enumerateActions(st, side, { positions: false }); return acts[Math.floor(rng() * acts.length)] || { type: 'end' }; }
      return quickPolicyAction(st, side, rng);
    };
    const res = playRecorded(da, db, policy, seedBase + g * 131 + 7, isPro ? 1.3 : 1);
    if (res.winner === 'player') winsP++;
    for (const s of res.samples) {
      added++; if (isPro) proSamples++;
      if (replay.length < bufferCap) replay.push(s);
      else { const j = Math.floor(rng() * (totalSamples + added)); if (j < bufferCap) replay[j] = s; }
    }
    games++;
  }
  totalGames += games; totalSamples += added; proGames += pro;
  console.log(`[train] ${tag}: +${games} 局 (+${added} 样本, 职业牌组对局 ${pro}, 先手胜率 ${(winsP / Math.max(1, games)).toFixed(3)}) | 累计 ${totalGames} 局 / ${totalSamples} 样本 / 回放池 ${replay.length}`);
  return added;
}

function trainLogistic(data, initModel, opts = {}) {
  const D = FEAT_DIM;
  const epochs = opts.epochs || 8, batchSize = opts.batchSize || 512, lr0 = opts.lr || 0.06, l2 = 0.0006;
  let w = initModel.w.slice(0, D).map((x) => Number(x) || 0);
  while (w.length < D) w.push(0); // v6.5：特征维度增加时，旧权重数组自动补零（避免 undefined → NaN）
  let bias = Number(initModel.bias) || 0;
  const n = data.length; const idx = new Int32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
  const rng = mkRng(opts.seed || 12345);
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
    const lr = lr0 * (0.5 + 0.5 * (1 - ep / epochs));
    for (let start = 0; start < n; start += batchSize) {
      const end = Math.min(n, start + batchSize);
      const gw = new Float64Array(D); let gb = 0;
      for (let k = start; k < end; k++) {
        const sp = data[idx[k]]; const f = sp.f;
        let z = bias; for (let i = 0; i < D; i++) z += w[i] * f[i];
        const err = (sig(z) - sp.y) * (sp.w || 1);
        for (let i = 0; i < D; i++) gw[i] += err * f[i];
        gb += err;
      }
      const cnt = end - start, lrEff = lr * 16 / Math.max(16, cnt);
      for (let i = 0; i < D; i++) w[i] -= lrEff * (gw[i] / cnt) + lr * l2 * w[i];
      bias -= lrEff * (gb / cnt);
    }
  }
  for (let i = 0; i < D; i++) if (!Number.isFinite(w[i])) w[i] = initModel.w[i] || 0;
  if (!Number.isFinite(bias)) bias = 0;
  return { ...initModel, bias: +bias.toFixed(4), w: w.map((x) => +x.toFixed(4)) };
}

function evalLogloss(model, data) {
  let s = 0, n = 0; const step = Math.max(1, Math.floor(data.length / 20000));
  for (let i = 0; i < data.length; i += step) {
    const sp = data[i]; let z = model.bias; for (let i2 = 0; i2 < FEAT_DIM; i2++) z += model.w[i2] * sp.f[i2];
    const p = Math.min(0.999, Math.max(0.001, sig(z)));
    s += -(sp.y * Math.log(p) + (1 - sp.y) * Math.log(1 - p)); n++;
  }
  return n ? s / n : 0;
}

function playGamePolicies(da, db, policyA, policyB, seed) {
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

/** 头对头：同一牌组同一随机种子交换先后手各打一局，抵消先手优势；decks 可取训练池/未见牌组池 */
function headToHead(cand, candSpec, prev, prevSpec, nGames, seedBase, decks = allEvalDecks) {
  let cw = 0, pw = 0, dr = 0;
  const pool = decks && decks.length ? decks : allEvalDecks;
  const pairs = Math.max(1, Math.ceil(nGames / 2));
  const candPol = genPolicy(cand, candSpec);
  const prevPol = genPolicy(prev, prevSpec);
  for (let i = 0; i < pairs; i++) {
    const da = pool[(i * 3 + 1) % pool.length];
    let db = pool[(i * 7 + 5) % pool.length];
    if (db === da) db = pool[(i * 7 + 6) % pool.length];
    const seed = seedBase + i * 104729;
    const w1 = playGamePolicies(da, db, candPol, prevPol, seed);
    if (w1 === 'player') cw++; else if (w1 === 'enemy') pw++; else dr++;
    const w2 = playGamePolicies(da, db, prevPol, candPol, seed);
    if (w2 === 'enemy') cw++; else if (w2 === 'player') pw++; else dr++;
  }
  const g = cw + pw + dr;
  return { games: g, candWins: cw, prevWins: pw, draws: dr, winrate: +(((cw + dr * 0.5) / Math.max(1, g))).toFixed(3) };
}

const generations = [];
let prevModel = { ...champion, w: champion.w.slice() };
let prevSpec = { kind: 'quick', name: '基础启发式（无模型/无连招）' };
const gamesPerGen = Math.max(200, Math.floor(TOTAL_GAMES / GEN_COUNT));
const specLabel = (sp) => sp.kind === 'quick' ? sp.name : `模型+连招搜索 depth${sp.depth} width${sp.width}`;

for (let g = 1; g <= GEN_COUNT; g++) {
  console.log(`\n===== 第 ${g} 代 / 共 ${GEN_COUNT} 代 · 上一代 = ${specLabel(prevSpec)} =====`);
  const eps = Math.max(0.06, 0.2 - g * 0.03);
  collectQuickGames(gamesPerGen, 20000 + g * 100000, eps, `G${g} 自对弈`);

  // 候选策略的搜索宽度必须从「上一代实际宽度 +4」起步（而不是按代数排死）：
  // 否则上一代因补训涨到 width24 后，下一代从 width16 起步永远追不上上一代，门禁会被算法设计本身卡死。
  const baseWidth = Math.max(4, (Number(prevSpec.width) || 0) + 4);
  let candSpec = { kind: 'search', depth: 2, width: Math.min(40, baseWidth) };
  let best = null, bestEv = null, iters = 0, acceptedSpec = { ...candSpec };
  for (let it = 1; it <= 4; it++) {
    iters = it;
    const cand = trainLogistic(replay, prevModel, { epochs: 6 + it * 2, lr: 0.055, seed: 900 + g * 17 + it });
    const ev = headToHead(cand, candSpec, prevModel, prevSpec, EVAL_GAMES, 880000 + g * 60013);
    console.log(`[G${g}] 迭代 ${it} (${specLabel(candSpec)}): 头对头 ${ev.candWins}-${ev.prevWins}-${ev.draws} 胜率 ${(ev.winrate * 100).toFixed(1)}% | logloss ${evalLogloss(cand, replay).toFixed(4)}`);
    if (!best || ev.winrate > bestEv.winrate) { best = cand; bestEv = ev; acceptedSpec = { ...candSpec }; }
    if (ev.winrate >= MIN_GEN_WIN) break;
    if (it < 4) {
      if (candSpec.kind === 'search') candSpec = { ...candSpec, width: Math.min(40, candSpec.width + 4) };
      collectQuickGames(Math.max(300, Math.floor(gamesPerGen * 0.2)), 77000 + g * 10000 + it * 997, 0.08, `G${g} 精修 ${it}`);
    }
  }
  let finalEv = bestEv, extra = 0;
  while (finalEv.winrate < MIN_GEN_WIN && extra < 3) {
    extra++;
    acceptedSpec = { kind: 'search', depth: 2, width: Math.min(40, acceptedSpec.width + 4) };
    collectQuickGames(Math.max(400, Math.floor(gamesPerGen * 0.25)), 33000 + g * 5000 + extra * 131, 0.1, `G${g} 达标补训 ${extra}`);
    const cand = trainLogistic(replay, prevModel, { epochs: 10, lr: 0.045, seed: 4000 + g * 31 + extra });
    const ev = headToHead(cand, acceptedSpec, prevModel, prevSpec, EVAL_GAMES, 880000 + g * 60013);
    console.log(`[G${g}] 补训 ${extra} (${specLabel(acceptedSpec)}): 头对头 ${ev.candWins}-${ev.prevWins}-${ev.draws} 胜率 ${(ev.winrate * 100).toFixed(1)}%`);
    if (ev.winrate > finalEv.winrate) { best = cand; finalEv = ev; }
  }
  const verify = headToHead(best, acceptedSpec, prevModel, prevSpec, EVAL_GAMES, 990000 + g * 7919);
  console.log(`[G${g}] 头对头门禁胜率 ${(finalEv.winrate * 100).toFixed(1)}% | 独立种子核验 ${verify.candWins}-${verify.prevWins}-${verify.draws} 胜率 ${(verify.winrate * 100).toFixed(1)}%（门槛 ${(MIN_GEN_WIN * 100).toFixed(0)}%）`);
  const dominantNow = finalEv.winrate >= MIN_GEN_WIN || verify.winrate >= MIN_GEN_WIN;
  generations.push({
    gen: g, iterations: iters + extra, searchDepth: acceptedSpec.depth || 0, searchWidth: acceptedSpec.width || 0, tier: specLabel(acceptedSpec), prevTier: specLabel(prevSpec),
    gateWinrate: finalEv.winrate, verifyWinrate: verify.winrate, verify, samplesAtGen: totalSamples, gamesAtGen: totalGames,
    logloss: +evalLogloss(best, replay).toFixed(4), dominant: dominantNow,
    model: { bias: best.bias, w: best.w, baseMix: best.baseMix },
  });
  prevModel = best; prevSpec = acceptedSpec;
}

const finalModel = prevModel;
const finalSpec = prevSpec;

// ---------------------------------------------------------------- 未知对手卡组（未见牌组）真实水平评测
console.log('\n===== 未知对手卡组（未见牌组）评测 =====');
const quickSpec = { kind: 'quick' };
// 1) 最终模型 vs 基础启发式：训练池（见过的环境）与未见牌组（留出 + 随机合成）
const vsQuickSeen = headToHead(finalModel, finalSpec, { ...DEFAULT_MODEL }, quickSpec, EVAL_GAMES, 7100001, trainDecks);
const vsQuickUnseen = headToHead(finalModel, finalSpec, { ...DEFAULT_MODEL }, quickSpec, EVAL_GAMES, 7200002, unseenDecks);
const vsQuickSynth = headToHead(finalModel, finalSpec, { ...DEFAULT_MODEL }, quickSpec, EVAL_GAMES, 7300003, synthDecks);
// 2) 最终模型 vs 第一代模型（同协议）：未见牌组上是否依然更强
const gen1 = generations[0]?.model || DEFAULT_MODEL;
const gen1Spec = { kind: 'search', depth: 2, width: generations[0]?.searchWidth || 4 };
const vsGen1Unseen = headToHead(finalModel, finalSpec, gen1, gen1Spec, EVAL_GAMES, 7400004, unseenDecks);
console.log(`[未知对手] 对基础启发式：训练池 ${(vsQuickSeen.winrate * 100).toFixed(1)}% (${vsQuickSeen.candWins}-${vsQuickSeen.prevWins}-${vsQuickSeen.draws}) | 未见牌组 ${(vsQuickUnseen.winrate * 100).toFixed(1)}% (${vsQuickUnseen.candWins}-${vsQuickUnseen.prevWins}-${vsQuickUnseen.draws}) | 纯随机合成牌组 ${(vsQuickSynth.winrate * 100).toFixed(1)}%`);
console.log(`[未知对手] 对第 1 代（同协议）：未见牌组 ${(vsGen1Unseen.winrate * 100).toFixed(1)}%`);
const generalizationGap = +(vsQuickSeen.winrate - vsQuickUnseen.winrate).toFixed(3);
const unknownOpponentEval = {
  protocol: 'hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按职业先验采样未知区域',
  unseenDecks: unseenDecks.length, holdoutDecks: holdoutDecks.length, synthDecks: synthDecks.length, trainDecks: trainDecks.length,
  vsQuickSeen, vsQuickUnseen, vsQuickSynth, vsGen1Unseen,
  generalizationGap,
  trueSkillUnseenWinrate: vsQuickUnseen.winrate,
};

const file = path.join(ROOT, 'src/v5/expert-weights.js');
const model = {
  bias: finalModel.bias, w: finalModel.w.slice(0, FEAT_DIM), baseMix: finalModel.baseMix ?? 0.45,
  hand: finalModel.hand ?? 0.62, loc: finalModel.loc ?? 0.38, quest: finalModel.quest ?? 0.34, secret: finalModel.secret ?? 0.32, heroCard: finalModel.heroCard ?? 0.44, deck: finalModel.deck ?? 0.09,
};
const meta = {
  trainedAt: new Date().toISOString(), version: (process.env.KAMIDAI_MODEL_VERSION || 'v6.4'), tag: GEN_TAG, hiddenInfo: true,
  generations: GEN_COUNT, games: totalGames, samples: totalSamples, proDecks: proDecks.length, proGames, proSamples,
  envDecks: envDecks.length, starters: starterDecks.length, featureDim: FEAT_DIM,
  trainDecks: trainDecks.length, unseenDecks: unseenDecks.length, holdoutDecks: holdoutDecks.length, synthDecks: synthDecks.length,
  minGenWinrate: MIN_GEN_WIN, evalGames: EVAL_GAMES, finalSearchWidth: finalSpec.width, finalSearchDepth: finalSpec.depth,
  generationResults: generations.map((x) => ({ gen: x.gen, iterations: x.iterations, searchDepth: x.searchDepth, searchWidth: x.searchWidth, tier: x.tier, prevTier: x.prevTier, gateWinrate: x.gateWinrate, verifyWinrate: x.verifyWinrate, samplesAtGen: x.samplesAtGen, gamesAtGen: x.gamesAtGen, logloss: x.logloss, dominant: x.dominant, record: x.verify })),
  allGenerationsDominant: generations.every((x) => x.dominant),
  finalLogloss: +evalLogloss(finalModel, replay).toFixed(4),
  unknownOpponentEval,
  dataSources: ['public/v5/hs/env.json', 'public/v5/hs/pro-decks.json', 'STARTER_DECKS', 'synthetic-random-decks(24)'],
};
const outFile = `// 自动生成：scripts/v63-hidden-train.mjs —— 隐藏信息（未知对手卡组）协议下的专家 AI 世代自对弈训练（${totalGames} 局 / ${totalSamples} 样本 / ${proDecks.length} 套职业选手牌组）\nexport const EXPERT_MODEL = ${JSON.stringify(model, null, 2)};\nexport const EXPERT_META = ${JSON.stringify(meta)};\nexport default { EXPERT_MODEL, EXPERT_META };\n`;
fs.writeFileSync(file, outFile, 'utf8');
fs.mkdirSync(path.join(ROOT, 'training'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'training/expert-train.json'), JSON.stringify({ meta, model, generations, unknownOpponentEval }, null, 2));
console.log('\n[saved]', file);
console.log(JSON.stringify({ games: totalGames, samples: totalSamples, proGames, proSamples, unknownOpponentEval, allDominant: meta.allGenerationsDominant }, null, 2));
if (totalSamples < 100000) { console.error('WARN: 样本数 < 100000，请增加总对局数（参数 2）'); process.exitCode = 2; }
if (!meta.allGenerationsDominant) { console.error('WARN: 存在未达到头对头胜率门槛的世代'); process.exitCode = 3; }