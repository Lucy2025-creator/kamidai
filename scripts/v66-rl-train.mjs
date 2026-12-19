// KAMIDAI v6.7 · AI 模拟训练 1.0（scripts/v66-rl-train.mjs）
// 真正的强化学习循环：自我对弈（KAMIDAI 原版规则引擎 + 隐藏信息协议特征）→ 价值网络拟合（蒙特卡洛回报）
// → 用「势能塑形奖励 + 1 步前瞻 V(s')」的策略（fitted value iteration / Q-lookahead）迭代对弈 → 逐卡理解统计。
// 多线程（worker_threads）跑满多核；每轮存检查点，可 --resume 续跑；终局计数与样本数分开如实统计。
//
// 用法：
//   node scripts/v66-rl-train.mjs --games 10200000 --workers 22 --iterations 10
//   node scripts/v66-rl-train.mjs --resume --games 10200000 --workers 22 --iterations 10
//   node scripts/v66-rl-train.mjs --ablation no_event --games 300000 --workers 20 --iterations 3 --out training/rl/ablation-no_event
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// =====================================================================================
// WORKER
// =====================================================================================
if (!isMainThread) {
  const { createBattle, applyAction, enumerateActions, cloneState } = await import('../src/v5/engine.js');
  const { stateFeatures, quickPolicyAction, cardIsStochastic } = await import('../src/v5/expert.js');
  const { V5_CARDS, HS_HERO_IDS } = await import('../src/v5/cards.js');
  const { DECK_DB } = await import('../src/v5/deck-db.js');
  const { RL_REWARD_CONFIG, rlPotential, rlOpeningQuality, rlLethalAvailable, rlTerminalReward, rlSigmoid } = await import('../src/v5/rl-reward.js');

  const wd = workerData;
  const cfg = wd.cfg;
  const vModel = wd.vModel;
  const cardIntel = wd.cardIntel || null;
  const weights = wd.deckWeights || null;

  function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  // 牌库：DECK_DB 全量（env/pro/historical/starter），按来源加权；仅保留炉石原版 11 职业
  const HERO_SET = new Set(HS_HERO_IDS);
  const decks = [];
  for (const d of DECK_DB || []) {
    if (!d || !d.heroId || !Array.isArray(d.cards) || d.cards.length < 20) continue;
    // 防御：训练池只收炉石原版 11 职业，自创主将（blade/shrine/oni/onmyo/shinobi）不得进入自对弈/强化学习样本
    if (!HERO_SET.has(d.heroId)) continue;
    const w = weights ? (weights[d.source] || 1) : ({ env: 2.0, pro: 3.0, historical: 1.2, starter: 0.6 }[d.source] || 1.0);
    decks.push({ heroId: d.heroId, cards: d.cards, w });
  }
  let wTotal = 0; for (const d of decks) wTotal += d.w;
  function pickDeck(rng) { let x = rng() * wTotal; for (const d of decks) { x -= d.w; if (x <= 0) return d; } return decks[decks.length - 1]; }

  function vOf(st, side, model, ki) {
    const f = stateFeatures(st, side);
    let z = Number(model.bias) || 0;
    const w = model.w || [];
    for (let i = 0; i < f.length && i < w.length; i++) z += w[i] * f[i];
    let v = rlSigmoid(z);
    if (ki && ki.map && cfg.cardIntel && cfg.cardIntel.lambda) {
      let edge = 0;
      const me = st.players[side], foe = st.players[side === 'player' ? 'enemy' : 'player'];
      for (const c of me.hand || []) { const s = ki.map[c?.cardId]; if (s !== undefined) edge += s; }
      for (const u of me.board || []) { const s = ki.map[u?.cardId]; if (s !== undefined) edge += s; }
      for (const u of foe.board || []) { const s = ki.map[u?.cardId]; if (s !== undefined) edge -= s; }
      v = Math.max(0.001, Math.min(0.999, v + cfg.cardIntel.lambda * 0.05 * Math.tanh(edge / 6)));
    }
    return { v, f };
  }

  function randomAction(st, side, rng) {
    try { const acts = enumerateActions(st, side, { positions: false }); return acts.length ? acts[Math.floor(rng() * acts.length)] : { type: 'end' }; } catch (e) { return { type: 'end' }; }
  }
  // 引擎的出牌动作是 { type:'play', handIndex, ... }（不带 cardId）：必须先用 handIndex 从手牌取实例再查 V5_CARDS。
  // v6.5 首轮 10.2M 主训练时这里错用了 a.cardId（undefined），导致 manaEfficiency / curve / gamble / riskyAhead 四项事件奖励从未触发；此处修正。
  function cardOfAction(st, side, a) {
    if (!a || a.type !== 'play') return null;
    const p = st.players[side];
    const inst = (a.handIndex != null && p && p.hand) ? p.hand[a.handIndex] : null;
    const id = (inst && inst.cardId) || a.cardId;
    return id ? (V5_CARDS[id] || null) : null;
  }
  const actKey = (a) => (a ? [a.type, a.handIndex, a.uid, a.pos, a.option, a.target && a.target.side, a.target && a.target.uid, a.target && a.target.idx].join('|') : '');

  // 1 步前瞻策略：候选 = quickPolicy 建议 + (K-1) 个随机合法动作；比较 势能变化 + 事件奖励 + γV(s')
  function rlPolicy(st, side, rng, lookP, doExplore) {
    if (st.winner || side !== st.active) return { type: 'end' };
    let primary; try { primary = quickPolicyAction(st, side, rng); } catch (e) { primary = { type: 'end' }; }
    if (doExplore && rng() < cfg.exploration.epsilon) return randomAction(st, side, rng);
    if (lookP <= 0 || rng() > lookP) return primary;
    let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) {}
    if (!acts.length) return primary;
    const cands = [primary];
    const K = Math.max(1, cfg.exploration.candidateK | 0);
    for (let k = 1; k < K; k++) {
      const c = acts[Math.floor(rng() * acts.length)];
      if (c && !cands.some((x) => actKey(x) === actKey(c))) cands.push(c);
    }
    const p0 = rlPotential(st, side, cfg);
    let best = primary, bestS = -1e9;
    let vB = null;
    if (cfg.event.gamble || cfg.event.riskyAhead) vB = vOf(st, side, vModel, cardIntel).v;
    for (const c of cands) {
      let cl; try { cl = cloneState(st); applyAction(cl, side, c, []); } catch (e) { continue; }
      let s;
      if (cl.winner === side) s = 1e6;
      else if (cl.winner) s = -1e6;
      else {
        let evr = 0;
        if (c && c.type === 'play' && vB != null) {
          const card = cardOfAction(st, side, c);
          if (card && cardIsStochastic(card)) { if (vB < cfg.thresholds.behindV) evr += cfg.event.gamble; else if (vB > cfg.thresholds.aheadV) evr += cfg.event.riskyAhead; }
        }
        const vA = vOf(cl, side, vModel, cardIntel);
        s = evr + cfg.gamma * rlPotential(cl, side, cfg) - p0 + cfg.gamma * vA.v;
      }
      if (s > bestS) { bestS = s; best = c; }
    }
    return best;
  }

  // 逐卡统计：cs[cardId] = [appearN, appearW, playedN, playedW, drawnN, drawnW, openN, openW, turnSum]
  const cs = Object.create(null);
  function bump(id, idx, val) { let a = cs[id]; if (!a) a = cs[id] = [0, 0, 0, 0, 0, 0, 0, 0, 0]; a[idx] += val; }

  const rng = mkRng(wd.seedBase);
  let gamesDone = 0, totalSteps = 0, totalTurns = 0, rewardSum = 0, winP = 0, winE = 0, draws = 0, errors = 0, lethalHit = 0, missed = 0, gambleActs = 0;
  let evMana = 0, evCurve = 0, evGamble = 0, evRisky = 0, evLethal = 0, evMissed = 0, evGambleActs = 0, evRiskyActs = 0, evManaActs = 0, evCurveActs = 0;
  const sampleF = []; const sampleY = [];
  const sampleEvery = wd.sampleEvery || 3;
  const maxSamplesPerWorker = wd.maxSamples || 2500;
  const learnerShare = cfg.learnerShare != null ? cfg.learnerShare : 0.5;
  const ev = cfg.event, po = cfg.potential;

  for (let g = 0; g < wd.games; g++) {
    const da = pickDeck(rng), db = pickDeck(rng);
    const seed = (wd.seedBase + g * 131 + 7) >>> 0;
    let st;
    try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); }
    catch (e) { errors++; continue; }
    const grng = mkRng(seed ^ 0x9e3779b9);
    const openP = (st.players.player.hand || []).map((c) => c?.cardId).filter(Boolean);
    const openE = (st.players.enemy.hand || []).map((c) => c?.cardId).filter(Boolean);
    const useRL = grng() < learnerShare;
    const lookP = useRL ? cfg.exploration.lookaheadProb : 0;
    const sampled = (g % sampleEvery) === 0;
    const traj = [];
    const played = { player: [], enemy: [] }, drawn = { player: [], enemy: [] };
    let retP = rlOpeningQuality(st, 'player', cfg);   // 玩家视角：起手质量一次性计入
    let phiP = rlPotential(st, 'player', cfg);
    const evs = [];
    let steps = 0, outer = 0, prevActive = null;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn, foe = now === 'player' ? 'enemy' : 'player';
      const hadLethal = rlLethalAvailable(st, now);
      if (sampled && prevActive !== now && traj.length < 30) traj.push({ f: stateFeatures(st, now), side: now });
      prevActive = now;
      let inner = 0, endedWithWin = false;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a; try { a = useRL ? rlPolicy(st, now, grng, lookP, true) : quickPolicyAction(st, now, grng); } catch (e) { a = { type: 'end' }; }
        const manaBefore = st.players[now].mana || 0;
        const actCard = cardOfAction(st, now, a); // 必须在 applyAction 之前从手牌 handIndex 取卡（出牌后手牌会变）
        if (actCard && cardIsStochastic(actCard)) {
          gambleActs++;
          if (now === 'player') {
            // 按配置语义：估值 V < behindV(0.35) 才视为逆风孤注一掷（+gamble）；V > aheadV(0.65) 才是顺风乱赌（riskyAhead −0.02）；中间区间不加不减
            const vB = vOf(st, 'player', vModel, cardIntel).v;
            if (vB < cfg.thresholds.behindV) { evGamble += ev.gamble; evGambleActs++; retP += ev.gamble; }
            else if (vB > cfg.thresholds.aheadV) { evRisky += ev.riskyAhead; evRiskyActs++; retP += ev.riskyAhead; }
          }
        }
        evs.length = 0;
        try { applyAction(st, now, a, evs); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
        for (let i = 0; i < evs.length; i++) { const e = evs[i]; if (e.type === 'play') played[e.side]?.push([e.cardId, st.turn]); else if (e.type === 'draw' && e.cardId) drawn[e.side]?.push(e.cardId); }
        if (now === 'player') {
          if (actCard) {
            const cost = Number(actCard.cost) || 0;
            if (cost > 0 && ev.manaEfficiency) { const dm = ev.manaEfficiency * Math.min(1.6, cost / Math.max(1, manaBefore)); retP += dm; evMana += dm; evManaActs++; }
            if (ev.curve && cost >= 1 && cost <= 3) { retP += ev.curve; evCurve += ev.curve; evCurveActs++; }
          }
          if (st.winner === 'player' && ev.lethalBonus) { retP += ev.lethalBonus; evLethal += ev.lethalBonus; }
        }
        const phiP2 = rlPotential(st, 'player', cfg);
        retP += cfg.gamma * phiP2 - phiP; phiP = phiP2;
        steps++; if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, evs); } catch (e) { st.winner = st.winner || 'draw'; break; } }
      if (st.winner === now) endedWithWin = true;
      if (hadLethal && !endedWithWin && !st.winner) { missed++; if (now === 'player') { retP += ev.missedLethal; evMissed += ev.missedLethal; } }
      if (st.winner === now && hadLethal) lethalHit++;
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
    const winner = st.winner || 'draw';
    if (winner === 'player') winP++; else if (winner === 'enemy') winE++; else draws++;
    totalSteps += steps; totalTurns += st.turn; gamesDone++;
    retP += rlTerminalReward(winner, 'player', cfg);
    rewardSum += retP;
    // 卡牌统计
    const wonSide = (side) => winner === side ? 1 : winner === 'draw' ? 0.5 : 0;
    for (const [side, dk, open] of [['player', da.cards, openP], ['enemy', db.cards, openE]]) {
      const w = wonSide(side);
      const seen = new Set();
      for (const raw of dk) { const id = typeof raw === 'string' ? raw : raw?.cardId; if (!id || seen.has(id)) continue; seen.add(id); bump(id, 0, 1); bump(id, 1, w); }
      for (const id of open) { bump(id, 6, 1); bump(id, 7, w); }
      for (const id of drawn[side]) { bump(id, 4, 1); bump(id, 5, w); }
      for (const [id, turn] of played[side]) { if (!id) continue; bump(id, 2, 1); bump(id, 3, w); bump(id, 8, turn); }
    }
    if (sampled) {
      for (const tp of traj) { if (sampleY.length >= maxSamplesPerWorker) break; for (let i = 0; i < tp.f.length; i++) sampleF.push(tp.f[i]); sampleY.push(wonSide(tp.side)); }
    }
  }

  const f32 = Float32Array.from(sampleF), y32 = Float32Array.from(sampleY);
  parentPort.postMessage({ workerId: wd.workerId, games: gamesDone, steps: totalSteps, turns: totalTurns, rewardSum, winP, winE, draws, errors, lethalHit, missed, gambleActs, evMana, evCurve, evGamble, evRisky, evLethal, evMissed, evGambleActs, evRiskyActs, evManaActs, evCurveActs, cardStats: cs, sampleF: f32, sampleY: y32 });
  process.exit(0);
}

// =====================================================================================
// MAIN
// =====================================================================================
const { RL_REWARD_CONFIG, rlSigmoid } = await import('../src/v5/rl-reward.js');
const { createBattle, applyAction, enumerateActions, cloneState } = await import('../src/v5/engine.js');
const { stateFeatures, quickPolicyAction } = await import('../src/v5/expert.js');
const { V5_CARDS, HS_HERO_IDS } = await import('../src/v5/cards.js');
const { DECK_DB } = await import('../src/v5/deck-db.js');
const EXPERT_MOD = await import('../src/v5/expert-weights.js').catch(() => null);
// 炉石原版 11 职业；自创职业（blade/shrine/oni/onmyo/shinobi）不进入训练/评测牌池
const HERO_SET = new Set(HS_HERO_IDS);

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--resume') { out.resume = true; continue; }
    if (a === '--final') { out.final = true; continue; }
    if (a.startsWith('--')) { const v = argv[i + 1]; out[a.slice(2)] = (v === undefined || v.startsWith('--')) ? true : (isNaN(Number(v)) ? argv[++i] : Number(argv[++i])); }
  }
  return out;
}
const ARGS = parseArgs(process.argv);
const TOTAL_GAMES = Number(ARGS.games || 10200000);
const WORKERS = Math.max(1, Math.min(32, Number(ARGS.workers || Math.max(1, Math.min(22, os.cpus().length - 2)))));
const ITERATIONS = Math.max(1, Number(ARGS.iterations || 10));
const EVAL_PAIRS = Math.max(20, Math.floor(Number(ARGS.evalGames || 100) / 2));
const ABLATION = ARGS.ablation ? String(ARGS.ablation) : null;
const OUT_DIR = path.resolve(ROOT, ARGS.out || (ABLATION ? `training/rl/ablation-${ABLATION}` : 'training/rl'));
const SEED0 = Number(ARGS.seed || 20261219);
fs.mkdirSync(OUT_DIR, { recursive: true });

function cfgForMode(mode) {
  const c = JSON.parse(JSON.stringify(RL_REWARD_CONFIG));
  c.learnerShare = 0.3;
  c.exploration = { ...(c.exploration || {}), lookaheadProb: 0.10, candidateK: 3, epsilon: 0.10, learnerShare: 0.3 };
  c.cardIntel = c.cardIntel || { lambda: 0.15 };
  if (mode === 'terminal_only') { for (const k of Object.keys(c.potential)) c.potential[k] = 0; for (const k of Object.keys(c.event)) c.event[k] = 0; c.cardIntel.lambda = 0; }
  else if (mode === 'no_potential') { for (const k of Object.keys(c.potential)) c.potential[k] = 0; }
  else if (mode === 'no_event') { for (const k of Object.keys(c.event)) c.event[k] = 0; }
  else if (mode === 'no_gamble_lethal') { c.event.gamble = 0; c.event.riskyAhead = 0; c.event.lethalBonus = 0; c.event.missedLethal = 0; }
  else if (mode === 'no_mana') { c.event.manaEfficiency = 0; c.event.curve = 0; }
  return c;
}
const CFG = cfgForMode(ABLATION || 'full'); CFG.iterations = ITERATIONS;

function initialVModel() {
  const m = EXPERT_MOD?.EXPERT_MODEL || {};
  const w = Array.isArray(m.w) ? m.w.slice(0, 20) : [];
  while (w.length < 20) w.push(0);
  return { bias: Number(m.bias) || 0, w };
}
function fnv(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }

const allDecks = (DECK_DB || []).filter((d) => d && HERO_SET.has(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
const holdout = allDecks.filter((d) => fnv(d.heroId + ':' + d.cards.slice().sort().join(',')) % 5 === 0);
const evalDecks = holdout.length >= 6 ? holdout : allDecks.slice(0, 24);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function makePolicy(kind, vModel, cardIntel, lookaheadProb, cfg) {
  if (kind === 'quick') return (st, side, rng) => { try { return quickPolicyAction(st, side, rng); } catch (e) { return { type: 'end' }; } };
  return (st, side, rng) => {
    if (st.winner || side !== st.active) return { type: 'end' };
    let primary; try { primary = quickPolicyAction(st, side, rng); } catch (e) { primary = { type: 'end' }; }
    if (rng() > lookaheadProb) return primary;
    let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) {}
    if (!acts.length) return primary;
    const cands = [primary];
    for (let k = 1; k < cfg.exploration.candidateK; k++) { const c = acts[Math.floor(rng() * acts.length)]; if (c && !cands.includes(c)) cands.push(c); }
    const vOf2 = (s) => {
      const f = stateFeatures(s, side); let z = vModel.bias; const w = vModel.w;
      for (let i = 0; i < f.length && i < w.length; i++) z += w[i] * f[i];
      let v = rlSigmoid(z);
      if (cardIntel && cfg.cardIntel && cfg.cardIntel.lambda) {
        let edge = 0; const me = s.players[side], foe = s.players[side === 'player' ? 'enemy' : 'player'];
        for (const c of me.hand || []) { const x = cardIntel[c?.cardId]; if (x !== undefined) edge += x; }
        for (const u of me.board || []) { const x = cardIntel[u?.cardId]; if (x !== undefined) edge += x; }
        for (const u of foe.board || []) { const x = cardIntel[u?.cardId]; if (x !== undefined) edge -= x; }
        v = Math.max(0.001, Math.min(0.999, v + cfg.cardIntel.lambda * 0.05 * Math.tanh(edge / 6)));
      }
      return v;
    };
    let best = primary, bestS = -1e9;
    for (const c of cands) {
      let cl; try { cl = cloneState(st); applyAction(cl, side, c, []); } catch (e) { continue; }
      let s; if (cl.winner === side) s = 1e6; else if (cl.winner) s = -1e6; else s = cfg.gamma * vOf2(cl);
      if (s > bestS) { bestS = s; best = c; }
    }
    return best;
  };
}
function playEval(da, db, polA, polB, seed) {
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); } catch (e) { return 'draw'; }
  const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a; try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  return st.winner || 'draw';
}
function h2h(candPol, basePol, pairs, seedBase) {
  let cw = 0, bw = 0, dr = 0;
  for (let i = 0; i < pairs; i++) {
    const da = evalDecks[(i * 3 + 1) % evalDecks.length];
    let db = evalDecks[(i * 7 + 5) % evalDecks.length]; if (db === da) db = evalDecks[(i * 7 + 6) % evalDecks.length];
    const seed = seedBase + i * 104729;
    const w1 = playEval(da, db, candPol, basePol, seed);
    if (w1 === 'player') cw++; else if (w1 === 'enemy') bw++; else dr++;
    const w2 = playEval(da, db, basePol, candPol, seed);
    if (w2 === 'enemy') cw++; else if (w2 === 'player') bw++; else dr++;
  }
  const g = cw + bw + dr;
  return { games: g, candWins: cw, baseWins: bw, draws: dr, winrate: +(((cw + dr * 0.5) / Math.max(1, g))).toFixed(3) };
}

function fitValue(samples, init) {
  const D = 20, n = Math.floor(samples.f.length / D);
  let w = init.w.slice(0, D); let bias = init.bias;
  const epochs = 6, lr0 = 0.05, l2 = 0.0001, batch = 1024;
  const idx = new Int32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
  const rng = mkRng(777);
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
    const lr = lr0 * (0.4 + 0.6 * (1 - ep / epochs));
    for (let s0 = 0; s0 < n; s0 += batch) {
      const e0 = Math.min(n, s0 + batch); const gw = new Float64Array(D); let gb = 0;
      for (let k = s0; k < e0; k++) { const ii = idx[k]; const off = ii * D; let z = bias; for (let d = 0; d < D; d++) z += w[d] * samples.f[off + d]; const err = rlSigmoid(z) - samples.y[ii]; for (let d = 0; d < D; d++) gw[d] += err * samples.f[off + d]; gb += err; }
      const cnt = e0 - s0, lrEff = lr * 16 / Math.max(16, cnt);
      for (let d = 0; d < D; d++) w[d] -= lrEff * (gw[d] / cnt) + lr * l2 * w[d];
      bias -= lrEff * (gb / cnt);
    }
  }
  return { bias: +bias.toFixed(5), w: w.map((x) => +x.toFixed(5)) };
}
function loglossOf(model, samples) {
  const D = 20, n = Math.floor(samples.f.length / D); if (!n) return 0; let s = 0;
  for (let i = 0; i < n; i++) { let z = model.bias; for (let d = 0; d < D; d++) z += model.w[d] * samples.f[i * D + d]; const p = Math.min(0.999, Math.max(0.001, rlSigmoid(z))); const y = samples.y[i]; s += -(y * Math.log(p) + (1 - y) * Math.log(1 - p)); }
  return +(s / n).toFixed(4);
}

function buildCardIntel(cs) {
  const map = {};
  for (const [id, a] of Object.entries(cs || {})) {
    const pl = a[2] || 0; if (pl < 50) continue;
    map[id] = +(((a[3] || 0) - 0.5 * pl) / Math.sqrt(pl + 25)).toFixed(4);
  }
  return { map };
}
function buildCardUnderstanding(cs, totalGames) {
  const cards = {}; const list = [];
  for (const [id, a] of Object.entries(cs || {})) {
    const [ap, aw, pl, pw, dr, dw, op, ow, ts] = a;
    if (!pl && !dr && !op) continue;
    const c = V5_CARDS[id];
    const rec = {
      id, name: c?.name || id, type: c?.type || '', cost: c?.cost ?? null, cls: c?.cls || '',
      appear: ap, winInDeck: ap ? +(aw / ap).toFixed(4) : null,
      played: pl, winPlayed: pl ? +(pw / pl).toFixed(4) : null,
      drawn: dr, winDrawn: dr ? +(dw / dr).toFixed(4) : null,
      opening: op, winKept: op ? +(ow / op).toFixed(4) : null,
      playRate: dr ? +(pl / dr).toFixed(3) : null, avgTurn: pl ? +(ts / pl).toFixed(2) : null,
      valueScore: +(((pw - 0.5 * pl) / Math.sqrt(pl + 25))).toFixed(4),
    };
    cards[id] = rec; list.push(rec);
  }
  const mature = list.filter((r) => r.played >= 500);
  const byVal = [...mature].sort((x, y) => y.valueScore - x.valueScore);
  const byPlayed = [...list].sort((x, y) => y.played - x.played);
  return { generatedAt: new Date().toISOString(), totalGames, totalCards: list.length, minPlayedForRank: 500, cards, topValue: byVal.slice(0, 40), worstValue: byVal.slice(-40).reverse(), topPlayed: byPlayed.slice(0, 40) };
}

function runStageWorkers(stageIdx, gamesTotal, vModel, cardIntel) {
  return new Promise((resolve, reject) => {
    const per = Math.ceil(gamesTotal / WORKERS);
    let remaining = WORKERS; const acc = { games: 0, steps: 0, turns: 0, rewardSum: 0, winP: 0, winE: 0, draws: 0, errors: 0, lethalHit: 0, missed: 0, gambleActs: 0, evMana: 0, evCurve: 0, evGamble: 0, evRisky: 0, evLethal: 0, evMissed: 0, evGambleActs: 0, evRiskyActs: 0, evManaActs: 0, evCurveActs: 0, cardStats: {}, sF: [], sY: [] };
    let failCount = 0;
    const finish = () => { if (failCount >= WORKERS) reject(new Error('all workers failed')); else resolve(acc); };
    for (let w = 0; w < WORKERS; w++) {
      const wd = { workerId: w, games: Math.min(per, Math.max(0, gamesTotal - w * per)), seedBase: (SEED0 + stageIdx * 1000003 + w * 7919) >>> 0, vModel, cardIntel, cfg: CFG, sampleEvery: 3, maxSamples: 2500, deckWeights: { env: 2.0, pro: 3.0, historical: 1.2, starter: 0.6 } };
      if (wd.games <= 0) { if (--remaining === 0) finish(); continue; }
      const worker = new Worker(fileURLToPath(import.meta.url), { workerData: wd });
      worker.on('message', (m) => {
        if (m && m.games !== undefined) {
          acc.games += m.games; acc.steps += m.steps; acc.turns += m.turns; acc.rewardSum += m.rewardSum; acc.winP += m.winP; acc.winE += m.winE; acc.draws += m.draws; acc.errors += m.errors; acc.lethalHit += m.lethalHit; acc.missed += m.missed; acc.gambleActs += m.gambleActs;
          acc.evMana += m.evMana || 0; acc.evCurve += m.evCurve || 0; acc.evGamble += m.evGamble || 0; acc.evRisky += m.evRisky || 0; acc.evLethal += m.evLethal || 0; acc.evMissed += m.evMissed || 0;
          acc.evGambleActs += m.evGambleActs || 0; acc.evRiskyActs += m.evRiskyActs || 0; acc.evManaActs += m.evManaActs || 0; acc.evCurveActs += m.evCurveActs || 0;
          for (let i = 0; i < m.sampleF.length; i++) acc.sF.push(m.sampleF[i]);
          for (let i = 0; i < m.sampleY.length; i++) acc.sY.push(m.sampleY[i]);
          for (const [id, arr] of Object.entries(m.cardStats || {})) { let a = acc.cardStats[id]; if (!a) a = acc.cardStats[id] = [0, 0, 0, 0, 0, 0, 0, 0, 0]; for (let i = 0; i < 9; i++) a[i] += arr[i]; }
        }
      });
      worker.on('error', (err) => { failCount++; console.error(`[worker ${w}] error: ${err.message}`); });
      worker.on('exit', () => { if (--remaining === 0) finish(); });
    }
  });
}

let state;
const statePath = path.join(OUT_DIR, 'state.json');
if (ARGS.resume && fs.existsSync(statePath)) {
  state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  console.log(`[resume] iter=${state.iter} cumGames=${state.cumGames} elapsed=${Math.round(state.elapsedSec)}s`);
} else {
  state = { iter: 0, cumGames: 0, cumSamples: 0, elapsedSec: 0, vModel: initialVModel(), cardStats: {}, history: [], sampleBuf: { f: [], y: [] }, evalBase: null };
}
const tStart = Date.now() - (state.elapsedSec || 0) * 1000;
const gamesPerIter = Math.ceil(TOTAL_GAMES / ITERATIONS);
const log = (...a) => console.log(...a);
const saveState = () => { state.elapsedSec = (Date.now() - tStart) / 1000; fs.writeFileSync(statePath, JSON.stringify(state)); };
const cfgEval = { ...CFG, exploration: { ...CFG.exploration, candidateK: 3 } };
const baseQuick = makePolicy('quick');

if (!state.evalBase) {
  const cand0 = makePolicy('rl', state.vModel, null, 0.35, cfgEval);
  const r0 = h2h(cand0, baseQuick, EVAL_PAIRS, 900000 + (ABLATION ? 12345 : 0));
  state.evalBase = r0; saveState();
  log(`[stage0] 初始价值模型+前瞻(0.35) vs 快速启发式：${(r0.winrate * 100).toFixed(1)}% (${r0.candWins}-${r0.baseWins}-${r0.draws}) on ${evalDecks.length} 套未见牌组`);
}

for (let it = state.iter + 1; it <= ITERATIONS; it++) {
  const tIter = Date.now();
  log(`\n===== RL 迭代 ${it}/${ITERATIONS} | 本代目标 ${gamesPerIter} 局 | workers ${WORKERS} | 配置 ${ABLATION || 'full'} =====`);
  const cardIntel = buildCardIntel(state.cardStats);
  const res = await runStageWorkers(it, gamesPerIter, state.vModel, cardIntel);
  const iterSec = (Date.now() - tIter) / 1000;
  for (const [id, arr] of Object.entries(res.cardStats)) { let a = state.cardStats[id]; if (!a) a = state.cardStats[id] = [0, 0, 0, 0, 0, 0, 0, 0, 0]; for (let i = 0; i < 9; i++) a[i] += arr[i]; }
  for (let i = 0; i < res.sF.length; i++) state.sampleBuf.f.push(res.sF[i]);
  for (let i = 0; i < res.sY.length; i++) state.sampleBuf.y.push(res.sY[i]);
  const capF = 300000 * 20, capY = 300000;
  if (state.sampleBuf.f.length > capF) { const dropF = state.sampleBuf.f.length - capF; state.sampleBuf.f.splice(0, dropF - (dropF % 20)); state.sampleBuf.y.splice(0, Math.floor(dropF / 20)); }
  const sampleN = Math.floor(state.sampleBuf.f.length / 20);
  const llBefore = loglossOf(state.vModel, state.sampleBuf);
  const newModel = fitValue(state.sampleBuf, state.vModel);
  const llAfter = loglossOf(newModel, state.sampleBuf);
  const newIntel = buildCardIntel(state.cardStats);
  const candPol = makePolicy('rl', newModel, newIntel, 0.35, cfgEval);
  const vsQuick = h2h(candPol, baseQuick, EVAL_PAIRS, 950000 + it * 7717);
  let vsPrev = null;
  if (state.history.length) { const prevPol = makePolicy('rl', state.vModel, newIntel, 0.35, cfgEval); vsPrev = h2h(candPol, prevPol, EVAL_PAIRS, 960000 + it * 8887); }
  state.vModel = newModel;
  state.iter = it; state.cumGames += res.games; state.cumSamples += sampleN;
  const avgReward = res.games ? +(res.rewardSum / res.games).toFixed(4) : 0;
  const stage = {
    stage: `iter-${it}`, iter: it, games: res.games, cumGames: state.cumGames, samples: sampleN, iterSamples: res.sY.length,
    avgReturn: avgReward, winrateVsQuick: vsQuick.winrate, vsQuick,
    winrateVsPrev: vsPrev ? vsPrev.winrate : null, vsPrev,
    firstPlayerWinrate: +((res.winP + res.draws * 0.5) / Math.max(1, res.winP + res.winE + res.draws)).toFixed(3),
    avgSteps: res.games ? +(res.steps / res.games).toFixed(1) : 0, avgTurns: res.games ? +(res.turns / res.games).toFixed(1) : 0,
    errors: res.errors, lethalHits: res.lethalHit, missedLethal: res.missed, gambleActs: res.gambleActs,
    // v6.6：修复后各事件奖励的实际触发次数与累计值（验证 manaEfficiency / curve / gamble / riskyAhead 真的生效）
    ev: {
      manaEfficiency: { acts: res.evManaActs, sum: +res.evMana.toFixed(2) }, curve: { acts: res.evCurveActs, sum: +res.evCurve.toFixed(2) },
      gamble: { acts: res.evGambleActs, sum: +res.evGamble.toFixed(2) }, riskyAhead: { acts: res.evRiskyActs, sum: +res.evRisky.toFixed(2) },
      lethalBonus: { sum: +res.evLethal.toFixed(2) }, missedLethal: { sum: +res.evMissed.toFixed(2) },
    },
    valueLoglossBefore: llBefore, valueLoglossAfter: llAfter, elapsedSec: Math.round(iterSec), throughput: res.games ? Math.round(res.games / iterSec) : 0,
    vModel: newModel, evalDecks: evalDecks.length, cfgMode: ABLATION || 'full',
  };
  state.history.push(stage);
  fs.writeFileSync(path.join(OUT_DIR, `checkpoint-iter-${it}.json`), JSON.stringify({ iter: it, vModel: newModel, cardIntel: newIntel, stage: { ...stage, vModel: undefined }, cfg: CFG, cumGames: state.cumGames, savedAt: new Date().toISOString() }, null, 2));
  saveState();
  log(`[iter ${it}] ${res.games} 局 / +${res.sY.length} 新价值样本 (池 ${sampleN}) / 平均回报 ${avgReward} / 先手加权胜率 ${(stage.firstPlayerWinrate * 100).toFixed(1)}% / vs 快速启发式 ${(vsQuick.winrate * 100).toFixed(1)}%${vsPrev ? ` / vs 上一代 ${(vsPrev.winrate * 100).toFixed(1)}%` : ''} / 价值 logloss ${llBefore}→${llAfter} / ${iterSec.toFixed(0)}s (${stage.throughput} 局/秒) / 累计 ${state.cumGames} 局`);
  log(`   [事件奖励触发] manaEfficiency ${res.evManaActs} 次(Σ${stage.ev.manaEfficiency.sum}) / curve ${res.evCurveActs} 次(Σ${stage.ev.curve.sum}) / gamble ${res.evGambleActs} 次(Σ${stage.ev.gamble.sum}) / riskyAhead ${res.evRiskyActs} 次(Σ${stage.ev.riskyAhead.sum}) / lethalBonus ${stage.ev.lethalBonus.sum} / missedLethal ${stage.ev.missedLethal.sum}`);
}

const cardUnderstanding = buildCardUnderstanding(state.cardStats, state.cumGames);
fs.writeFileSync(path.join(OUT_DIR, 'card-understanding.json'), JSON.stringify(cardUnderstanding, null, 2));
const summary = {
  version: 'AI 模拟训练 1.0 (rl-1.0)', generatedAt: new Date().toISOString(), mode: ABLATION || 'full',
  targetGames: TOTAL_GAMES, workers: WORKERS, iterations: ITERATIONS, elapsedSec: Math.round((Date.now() - tStart) / 1000),
  cumGames: state.cumGames, cumSamples: state.cumSamples, evalDecks: evalDecks.length, evalBase: state.evalBase,
  history: state.history.map((h) => { const o = { ...h }; delete o.vModel; return o; }),
  finalVModel: state.vModel,
  cardUnderstanding: { totalCards: Object.keys(cardUnderstanding.cards || {}).length, topValue: cardUnderstanding.topValue.slice(0, 15), worstValue: cardUnderstanding.worstValue.slice(0, 15), file: path.relative(ROOT, path.join(OUT_DIR, 'card-understanding.json')).replace(/\\/g, '/') },
  config: CFG,
};
fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
if (!ABLATION && (ARGS.final || path.resolve(OUT_DIR) === path.join(ROOT, 'training/rl'))) {
  fs.writeFileSync(path.join(ROOT, 'training', 'v67-card-understanding.json'), JSON.stringify(cardUnderstanding, null, 2));
  fs.writeFileSync(path.join(ROOT, 'training', 'v67-rl-report.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(ROOT, 'training', 'rl-config.json'), JSON.stringify({ ...RL_REWARD_CONFIG, iterations: ITERATIONS, learnerShare: 0.5 }, null, 2));
}
log(`\n[done] mode=${ABLATION || 'full'} 累计 ${state.cumGames} 局 / ${state.cumSamples} 样本 / ${Math.round((Date.now() - tStart) / 1000)}s`);
log(`[saved] ${path.join(OUT_DIR, 'summary.json')} ; ${path.join(OUT_DIR, 'card-understanding.json')}`);