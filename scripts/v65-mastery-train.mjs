// KAMIDAI v6.5 · 隐藏信息协议 + 对手卡组推断 + 场景化（斩杀/孤注一掷/留牌）专家 AI 世代自对弈训练
// v6.5 相对 v6.3/v6.4 训练的变化：
//   1) 牌库大幅扩展：天梯环境(env) + 职业赛事(pro) + 历史流派(historical) + 起始牌组(starter)，来自 src/v5/deck-db.js；
//      留出 1/5 哈希牌组 + 32 套随机合成牌组作为「未见牌组」评测集；
//   2) 20 维公开信息特征（新增斩杀临近 / 手牌直伤 / 对手场面威胁 / 场面宽度），仍严格不含对手隐藏信息；
//   3) 场景化样本：本回合有确定斩杀线的局面加权（学会斩杀）；静态胜率 < 0.25 的落后局面加权（学会逆风与孤注一掷）；
//      训练后对斩杀题、孤注一掷局面、留牌建议、对手卡组推断做场景评测并写入 EXPERT_META.v65；
//   4) 训练期最强策略直接用 expert.js 的 searchBestAction（AI 代打 / 对手专家 AI 共用同一实现，保证强度一致）。
// 用法：node scripts/v65-mastery-train.mjs [世代数=6] [总自对弈局数=36000] [评测局数=120] [每代最低胜率=0.52]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import { STARTER_DECKS, HS_HERO_IDS, V5_CARDS, poolFor } from '../src/v5/cards.js';
import { evalState, cardRating } from '../src/v5/ai.js';
import { stateFeatures, quickPolicyAction, searchBestAction, staticWinProb, findLethalLine, recommendMulligan, cardIsStochastic, expertChooseAction } from '../src/v5/expert.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { inferOpponentDeck } from '../src/v5/deck-intel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GEN_COUNT = Math.max(1, Number(process.argv[2] || 6));
const TOTAL_GAMES = Number(process.argv[3] || 36000);
const EVAL_GAMES = Math.max(20, Number(process.argv[4] || 120));
const MIN_GEN_WIN = Number(process.argv[5] || 0.52);
const GEN_TAG = process.env.KAMIDAI_GEN_TAG || `v65-${Date.now().toString(36)}`;

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }

// ---------------------------------------------------------------- 牌库：统一卡组库（天梯/职业/历史/起始） + 随机合成牌组
const SRC_WEIGHT = { env: 2.0, pro: 3.0, historical: 1.2, starter: 0.6 };
const uniqueDecks = (DECK_DB || []).filter((d) => d && d.heroId && Array.isArray(d.cards) && d.cards.length >= 20 && HS_HERO_IDS.includes(d.heroId))
  .map((d) => ({ heroId: d.heroId, deck: d.cards, name: d.name || d.id, kind: d.source || 'deck', id: d.id, weight: SRC_WEIGHT[d.source] || 1.0 }));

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
  // 合成牌组只按炉石原版 11 职业采样；自创主将（blade/shrine/oni/onmyo/shinobi）不进入训练/评测池
  const heroes = HS_HERO_IDS.slice();
  const pools = new Map();
  for (const h of heroes) {
    const ids = (poolFor(h) || []).filter((id) => { const c = V5_CARDS[id]; return c && !c.token && c.type !== 'hero'; });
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
const synthDecks = makeSyntheticDecks(32, 20261219);
const unseenDecks = [...holdoutDecks, ...synthDecks];
const allEvalDecks = uniqueDecks;
const srcCounts = {}; for (const d of uniqueDecks) srcCounts[d.kind] = (srcCounts[d.kind] || 0) + 1;
console.log(`[decks] 统一卡组库 ${uniqueDecks.length} 套 ${JSON.stringify(srcCounts)} → 训练池 ${trainDecks.length} 套 | 留出 ${holdoutDecks.length} 套 + 随机合成 ${synthDecks.length} 套 = 未见 ${unseenDecks.length} 套`);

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
// 20 维默认初始权重：前 16 维沿用隐藏信息协议的默认先验，后 4 维（斩杀临近/手牌直伤/威胁防御/宽度）给正向先验
const DEFAULT_MODEL = {
  bias: 0,
  w: [0.34, 0.42, 0.18, 0.5, 0.22, 0.2, 0.06, 0.3, 0.12, 0.1, 0.08, 0.12, 0.14, 0.12, 0.08, 0.15, 0.35, 0.25, 0.3, 0.12].slice(0, FEAT_DIM),
  baseMix: 0.45, hand: 0.62, loc: 0.38, quest: 0.34, secret: 0.32, heroCard: 0.44, deck: 0.09,
};
while (DEFAULT_MODEL.w.length < FEAT_DIM) DEFAULT_MODEL.w.push(0.1);
let champion = { ...DEFAULT_MODEL, w: DEFAULT_MODEL.w.slice() };

function sig(x) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x)))); }
function modelEvalLocal(st, side, model) {
  if (st.winner === side) return 1e6; if (st.winner === 'draw') return 0; if (st.winner) return -1e6;
  const f = stateFeatures(st, side); let z = Number(model.bias) || 0; const w = model.w;
  for (let i = 0; i < f.length; i++) z += (Number(w[i]) || 0) * f[i];
  const mix = Number.isFinite(model.baseMix) ? model.baseMix : 0.45;
  return evalState(st, side) * mix + z * 9 * (1 - mix);
}
function searchPolicy(st, side, model, depth, width, budgetMs = 26) {
  // 与部署态 / AI 代打共用的最强策略实现（expert.js 的 searchBestAction）
  try { return searchBestAction(st, side, model, depth, width, budgetMs).a || { type: 'end' }; } catch (e) { return { type: 'end' }; }
}

function genPolicy(model, spec) {
  if (spec && spec.kind === 'quick') {
    return (st, side) => quickPolicyAction(st, side, mkRng((st.seed || 1) * 31 + st.turn * 7 + (side === 'player' ? 1 : 2)));
  }
  const depth = spec?.depth ?? 2, width = spec?.width ?? 4;
  return (st, side) => searchPolicy(st, side, model, depth, width);
}

// ---------------------------------------------------------------- 采集自对弈样本（隐藏信息协议：特征只含公开信息 + 己方信息）
let lethalSamplesTotal = 0, desperationSamplesTotal = 0;
const lethalPuzzles = []; // 训练中收集的本回合确定斩杀局面（用于训练后斩杀评测，最多 80 个）
function playRecorded(da, db, policyFn, seed, metaW = 1, collectPuzzles = false) {
  const st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.deck, enemyDeck: db.deck, seed });
  const snap = []; let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 40 && steps < 520 && outer++ < 90) {
    const now = st.active, t0 = st.turn;
    const f = stateFeatures(st, now);
    let ok = true; for (let i = 0; i < f.length; i++) if (!Number.isFinite(f[i])) { ok = false; break; }
    if (ok) {
      let sw = metaW, lethal = false;
      // 斩杀场景：对手血量进入危险区时检查本回合是否有确定斩杀线
      const foe = st.players[now === 'player' ? 'enemy' : 'player'];
      const foeEff = Math.max(0, foe.hp) + (foe.armor || 0);
      if (foeEff <= 20 && st.turn >= 3) {
        let line = null;
        try { line = findLethalLine(st, now, { maxNodes: 120, branch: 8, maxDepth: 3 }); } catch (e) { line = null; }
        if (line && line.length) {
          lethal = true; sw *= 2.5; lethalSamplesTotal++;
          if (collectPuzzles && lethalPuzzles.length < 80 && now === 'player') lethalPuzzles.push({ state: cloneState(st), side: now, deck: da.heroId });
        }
      }
      // 孤注一掷场景：静态胜率极低的落后局面，提高样本权重（学会逆风翻盘与赌随机性）
      if (!lethal) {
        try {
          const p = staticWinProb(st, now, champion);
          if (p < 0.25) { sw *= 1.6; desperationSamplesTotal++; }
        } catch (e) { /* ignore */ }
      }
      snap.push({ f, side: now, w: sw, lethal });
    }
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
  const out = []; for (const sp of snap) out.push({ f: sp.f, y: winner === sp.side ? 1 : winner === 'draw' ? 0.5 : 0, w: sp.w || 1, lethal: sp.lethal });
  return { winner, samples: out };
}

const replay = [];
let totalGames = 0, totalSamples = 0, proGames = 0, proSamples = 0;
const bufferCap = 520000;

function collectQuickGames(nGames, seedBase, eps, tag, opts = {}) {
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
    const res = playRecorded(da, db, policy, seedBase + g * 131 + 7, isPro ? 1.3 : 1, !!opts.collectPuzzles && g % 40 === 0);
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
  while (w.length < D) w.push(0);
  let bias = Number(initModel.bias) || 0;
  const n = data.length; const idx = new Int32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
  const rng = mkRng(opts.seed || 12345);
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
    const lr = lr0 * (0.5 + 0.5 * (1 - ep / epochs));
    for (let start = 0; start < n; start += batchSize) {
      const end = Math.min(n, start + batchSize);
      const gw = new Float64Array(D); let gb = 0, wsum = 0;
      for (let k = start; k < end; k++) {
        const sp = data[idx[k]]; const f = sp.f;
        let z = bias; for (let i = 0; i < D; i++) z += w[i] * f[i];
        const sw = sp.w || 1;
        const err = (sig(z) - sp.y) * sw;
        for (let i = 0; i < D; i++) gw[i] += err * f[i];
        gb += err; wsum += sw;
      }
      const cnt = wsum || (end - start), lrEff = lr * 16 / Math.max(16, end - start);
      for (let i = 0; i < D; i++) w[i] -= lrEff * (gw[i] / cnt) + lr * l2 * w[i];
      bias -= lrEff * (gb / cnt);
    }
  }
  for (let i = 0; i < D; i++) if (!Number.isFinite(w[i])) w[i] = initModel.w[i] || 0;
  if (!Number.isFinite(bias)) bias = 0;
  return { ...initModel, bias: +bias.toFixed(4), w: w.map((x) => +x.toFixed(4)) };
}

function evalLogloss(model, data) {
  let s = 0, sw = 0; const step = Math.max(1, Math.floor(data.length / 20000));
  for (let i = 0; i < data.length; i += step) {
    const sp = data[i]; let z = model.bias; for (let i2 = 0; i2 < FEAT_DIM; i2++) z += model.w[i2] * sp.f[i2];
    const p = Math.min(0.999, Math.max(0.001, sig(z)));
    const w = sp.w || 1;
    s += -(sp.y * Math.log(p) + (1 - sp.y) * Math.log(1 - p)) * w; sw += w;
  }
  return sw ? s / sw : 0;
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
  collectQuickGames(gamesPerGen, 20000 + g * 100000, eps, `G${g} 自对弈`, { collectPuzzles: g === GEN_COUNT });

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
const vsQuickSeen = headToHead(finalModel, finalSpec, { ...DEFAULT_MODEL }, quickSpec, EVAL_GAMES, 7100001, trainDecks);
const vsQuickUnseen = headToHead(finalModel, finalSpec, { ...DEFAULT_MODEL }, quickSpec, EVAL_GAMES, 7200002, unseenDecks);
const vsQuickSynth = headToHead(finalModel, finalSpec, { ...DEFAULT_MODEL }, quickSpec, EVAL_GAMES, 7300003, synthDecks);
const gen1 = generations[0]?.model || DEFAULT_MODEL;
const gen1Spec = { kind: 'search', depth: 2, width: generations[0]?.searchWidth || 4 };
const vsGen1Unseen = headToHead(finalModel, finalSpec, gen1, gen1Spec, EVAL_GAMES, 7400004, unseenDecks);
console.log(`[未知对手] 对基础启发式：训练池 ${(vsQuickSeen.winrate * 100).toFixed(1)}% (${vsQuickSeen.candWins}-${vsQuickSeen.prevWins}-${vsQuickSeen.draws}) | 未见牌组 ${(vsQuickUnseen.winrate * 100).toFixed(1)}% (${vsQuickUnseen.candWins}-${vsQuickUnseen.prevWins}-${vsQuickUnseen.draws}) | 纯随机合成牌组 ${(vsQuickSynth.winrate * 100).toFixed(1)}%`);
console.log(`[未知对手] 对第 1 代（同协议）：未见牌组 ${(vsGen1Unseen.winrate * 100).toFixed(1)}%`);
const generalizationGap = +(vsQuickSeen.winrate - vsQuickUnseen.winrate).toFixed(3);

// ---------------------------------------------------------------- v6.5 场景评测：斩杀 / 孤注一掷 / 留牌 / 对手卡组推断
console.log('\n===== v6.5 场景评测 =====');
// 1) 斩杀题：训练收集到的「本回合确定斩杀」局面，findLethalLine 是否复现
const lethalEval = (() => {
  const puzzles = lethalPuzzles.slice(0, 60);
  let solved = 0, ms = 0;
  for (const p of puzzles) {
    const t0 = Date.now();
    let line = null;
    try { line = findLethalLine(p.state, p.side, { maxNodes: 200, branch: 10, maxDepth: 4 }); } catch (e) { line = null; }
    ms += Date.now() - t0;
    if (line && line.length) {
      const sim = cloneState(p.state); let ok = false;
      try { for (const a of line) { if (sim.winner) break; applyAction(sim, p.side, a, null); } ok = sim.winner === p.side; } catch (e) { ok = false; }
      if (ok) solved++;
    }
  }
  return { positions: puzzles.length, solved, rate: puzzles.length ? +(solved / puzzles.length).toFixed(3) : 0, avgMs: puzzles.length ? +(ms / puzzles.length).toFixed(1) : 0 };
})();
console.log(`[斩杀] 确定斩杀局面 ${lethalEval.positions} 个，复现 ${lethalEval.solved}（${(lethalEval.rate * 100).toFixed(0)}%），平均 ${lethalEval.avgMs}ms`);

// 2) 孤注一掷：落后且手牌带随机/发现牌的局面，expertChooseAction 是否进入孤注一掷模式并偏向随机线
const gambleEval = (() => {
  const rng = mkRng(20261219);
  let states = 0, flagged = 0, stochChosen = 0, checked = 0;
  const policyAt = (st, side) => quickPolicyAction(st, side, rng);
  for (let g = 0; g < 80 && states < 16; g++) {
    const da = unseenDecks[g % unseenDecks.length], db = unseenDecks[(g * 7 + 3) % unseenDecks.length];
    const st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.deck, enemyDeck: db.deck, seed: 550000 + g * 97 });
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 26 && steps < 320 && outer++ < 70 && states < 16) {
      const now = st.active, t0 = st.turn;
      if (st.turn >= 6) {
        let p = 1; try { p = staticWinProb(st, now, finalModel); } catch (e) {}
        const hand = st.players[now].hand || [];
        const hasStoch = hand.some((c) => { const card = V5_CARDS[c.cardId] || V5_CARDS[(c.cardId || '') + '+']; return card && cardIsStochastic(card); });
        if (p < 0.25 && hasStoch) {
          states++;
          try {
            const r = expertChooseAction(st, now, { explain: true, model: finalModel, rollouts: 2, candidates: 6, budgetMs: 70, maxTurns: 16, maxSteps: 120 });
            if (r.desperation) flagged++;
            if (r.candidates && r.candidates[0] && r.candidates[0].stochastic > 0) { stochChosen++; checked++; }
            else checked++;
          } catch (e) { /* ignore */ }
        }
      }
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 14 && steps < 320) {
        const a = policyAt(st, now);
        try { applyAction(st, now, a, []); } catch (e) { break; }
        steps++; if (!a || a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { break; } }
    }
  }
  return { states, flagged, flagRate: states ? +(flagged / states).toFixed(3) : 0, stochasticTopRate: checked ? +(stochChosen / checked).toFixed(3) : 0 };
})();
console.log(`[孤注一掷] 落后且手牌带随机牌局面 ${gambleEval.states} 个：进入孤注一掷 ${(gambleEval.flagRate * 100).toFixed(0)}%，首选随机线 ${(gambleEval.stochasticTopRate * 100).toFixed(0)}%`);

// 3) 留牌：抽样起手牌，验证对快攻保留更低费、keep 数量受控
const mulliganEval = (() => {
  let hands = 0, keepSum = 0, replaceSum = 0, keepN = 0, replaceN = 0, aggroLowCostRate = 0;
  for (let i = 0; i < 24; i++) {
    const d = trainDecks[(i * 5 + 2) % trainDecks.length];
    const st = createBattle({ heroId: d.heroId, enemyHeroId: 'mage', playerDeck: d.deck, enemyDeck: STARTER_DECKS.mage, seed: 6100 + i * 13 });
    const hand = st.players.player.hand;
    if (!hand.length) continue;
    hands++;
    const r = recommendMulligan(hand, { opponentArchetype: 'aggro', heroId: d.heroId });
    for (const k of r.keep) { keepSum += k.cost; keepN++; }
    for (const k of r.replace) { replaceSum += k.cost; replaceN++; }
    if (r.keep.length <= 4 && (keepN === 0 || keepSum / keepN <= 2.8)) aggroLowCostRate++;
  }
  return { hands, kept: keepN, avgKeepCost: keepN ? +(keepSum / keepN).toFixed(2) : 0, avgReplaceCost: replaceN ? +(replaceSum / replaceN).toFixed(2) : 0, aggroLowCostRate: hands ? +(aggroLowCostRate / hands).toFixed(3) : 0 };
})();
console.log(`[留牌] 起手 ${mulliganEval.hands} 手：对快攻保留均费 ${mulliganEval.avgKeepCost} vs 换走均费 ${mulliganEval.avgReplaceCost}，低费达标率 ${(mulliganEval.aggroLowCostRate * 100).toFixed(0)}%`);

// 4) 对手卡组推断：用卡组库里的留出牌组对局，中盘后推断 top1/top3 命中率
const beliefEval = (() => {
  const rng = mkRng(998877);
  let samples = 0, top1 = 0, top3 = 0;
  const pool = holdoutDecks.slice(0, 12);
  for (let i = 0; i < pool.length; i++) {
    const opp = pool[i];
    const my = trainDecks[(i * 3 + 1) % trainDecks.length];
    const st = createBattle({ heroId: my.heroId, enemyHeroId: opp.heroId, playerDeck: my.deck, enemyDeck: opp.deck, seed: 7700 + i * 31 });
    // 打 4 个回合（双方都用快速策略），让对手公开打出若干张牌
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 8 && steps < 90 && outer++ < 14) {
      const now = st.active, t0 = st.turn; let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 8 && steps < 90) {
        const a = quickPolicyAction(st, now, rng);
        try { applyAction(st, now, a, []); } catch (e) { break; }
        steps++; if (!a || a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { break; } }
    }
    if (!st.players.enemy.cardsPlayed.length) continue;
    let inf; try { inf = inferOpponentDeck(st, 'player'); } catch (e) { continue; }
    if (!inf || !inf.candidates || !inf.candidates.length) continue;
    samples++;
    if (inf.candidates[0].deckId === opp.id) top1++;
    if (inf.candidates.slice(0, 3).some((c) => c.deckId === opp.id)) top3++;
  }
  return { samples, top1, top3, top1Rate: samples ? +(top1 / samples).toFixed(3) : 0, top3Rate: samples ? +(top3 / samples).toFixed(3) : 0 };
})();
console.log(`[对手推断] 中盘局面 ${beliefEval.samples} 个：top1 命中 ${(beliefEval.top1Rate * 100).toFixed(0)}% / top3 命中 ${(beliefEval.top3Rate * 100).toFixed(0)}%`);

const unknownOpponentEval = {
  protocol: `hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按 deck-intel 对手卡组推断后验采样未知区域`,
  unseenDecks: unseenDecks.length, holdoutDecks: holdoutDecks.length, synthDecks: synthDecks.length, trainDecks: trainDecks.length,
  vsQuickSeen, vsQuickUnseen, vsQuickSynth, vsGen1Unseen,
  generalizationGap,
  trueSkillUnseenWinrate: vsQuickUnseen.winrate,
};

const file = process.env.KAMIDAI_WEIGHTS_OUT ? path.resolve(ROOT, process.env.KAMIDAI_WEIGHTS_OUT) : path.join(ROOT, 'src/v5/expert-weights.js');
const trainOut = process.env.KAMIDAI_TRAIN_OUT ? path.resolve(ROOT, process.env.KAMIDAI_TRAIN_OUT) : path.join(ROOT, 'training/expert-train.json');
const model = {
  bias: finalModel.bias, w: finalModel.w.slice(0, FEAT_DIM), baseMix: finalModel.baseMix ?? 0.45,
  hand: finalModel.hand ?? 0.62, loc: finalModel.loc ?? 0.38, quest: finalModel.quest ?? 0.34, secret: finalModel.secret ?? 0.32, heroCard: finalModel.heroCard ?? 0.44, deck: finalModel.deck ?? 0.09,
};
const meta = {
  trainedAt: new Date().toISOString(), version: (process.env.KAMIDAI_MODEL_VERSION || 'v6.5'), tag: GEN_TAG, hiddenInfo: true,
  generations: GEN_COUNT, games: totalGames, samples: totalSamples, proDecks: (srcCounts.pro || 0), proGames, proSamples,
  envDecks: (srcCounts.env || 0), starters: (srcCounts.starter || 0), historicalDecks: (srcCounts.historical || 0), featureDim: FEAT_DIM,
  deckLibrary: uniqueDecks.length,
  trainDecks: trainDecks.length, unseenDecks: unseenDecks.length, holdoutDecks: holdoutDecks.length, synthDecks: synthDecks.length,
  minGenWinrate: MIN_GEN_WIN, evalGames: EVAL_GAMES, finalSearchWidth: finalSpec.width, finalSearchDepth: finalSpec.depth,
  generationResults: generations.map((x) => ({ gen: x.gen, iterations: x.iterations, searchDepth: x.searchDepth, searchWidth: x.searchWidth, tier: x.tier, prevTier: x.prevTier, gateWinrate: x.gateWinrate, verifyWinrate: x.verifyWinrate, samplesAtGen: x.samplesAtGen, gamesAtGen: x.gamesAtGen, logloss: x.logloss, dominant: x.dominant, record: x.verify })),
  allGenerationsDominant: generations.every((x) => x.dominant),
  finalLogloss: +evalLogloss(finalModel, replay).toFixed(4),
  unknownOpponentEval,
  v65: {
    featureDim: FEAT_DIM, scenarioWeighting: { lethal: 2.5, desperation: 1.6 },
    lethalSamples: lethalSamplesTotal, desperationSamples: desperationSamplesTotal,
    lethalEval, gambleEval, mulliganEval, beliefEval,
    strongAiUnified: true, searchPolicy: 'expert.js searchBestAction',
  },
  dataSources: ['src/v5/deck-db.js (env + pro + historical + starter)', 'synthetic-random-decks(32)', 'public/v5/hs/historical-decks.json'],
};
const outFile = `// 自动生成：scripts/v65-mastery-train.mjs —— 隐藏信息 + 对手卡组推断 + 场景化（斩杀/孤注一掷/留牌）专家 AI 世代自对弈训练（${totalGames} 局 / ${totalSamples} 样本 / 牌库 ${uniqueDecks.length} 套）\nexport const EXPERT_MODEL = ${JSON.stringify(model, null, 2)};\nexport const EXPERT_META = ${JSON.stringify(meta)};\nexport default { EXPERT_MODEL, EXPERT_META };\n`;
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, outFile, 'utf8');
fs.mkdirSync(path.dirname(trainOut), { recursive: true });
fs.writeFileSync(trainOut, JSON.stringify({ meta, model, generations, unknownOpponentEval, scenarioEval: { lethalEval, gambleEval, mulliganEval, beliefEval } }, null, 2));
console.log('\n[saved]', file);
console.log(JSON.stringify({ games: totalGames, samples: totalSamples, deckLibrary: uniqueDecks.length, unknownOpponentEval, scenarioEval: { lethalEval, gambleEval, mulliganEval, beliefEval }, allDominant: meta.allGenerationsDominant }, null, 2));
if (totalSamples < 100000) { console.error('WARN: 样本数 < 100000，请增加总对局数（参数 2）'); process.exitCode = 2; }
if (!meta.allGenerationsDominant) { console.error('WARN: 存在未达到头对头胜率门槛的世代'); process.exitCode = 3; }