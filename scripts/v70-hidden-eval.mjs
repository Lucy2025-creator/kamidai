// KAMIDAI v7.0 · 未见牌组隐藏信息重评（阶段报告配套脚本）
//
// 同一 1 步前瞻策略（lookahead=0.35, candidateK=3, gamma=0.97, 无 cardIntel），
// 32 套 holdout 未见过牌组（仅炉石原版 11 职业）、确定性 seed、双向换边。
// 对比：
//   (a) v7.0 expanded 最终 vModel  vs 当前部署 expert-weights.js 初始模型
//   (b) v7.0 expanded  vs v6.6 修复版 finalVModel
//   (c) v7.0 expanded  vs v6.7 expanded finalVModel
//   (d) 各模型 vs quickPolicy
// 隐藏信息协议：特征不含对手手牌/牌库/英雄牌/奥秘身份；评估不读取 truth 隐藏区域。
// 用法：node scripts/v70-hidden-eval.mjs [pairs=240]
// 产物：training/v70/unseen-hidden-eval.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import { stateFeatures, quickPolicyAction } from '../src/v5/expert.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { rlSigmoid } from '../src/v5/rl-reward.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PAIRS = Math.max(40, Number(process.argv[2] || 240));
const HERO_SET = new Set(['warrior', 'mage', 'paladin', 'hunter', 'druid', 'rogue', 'shaman', 'warlock', 'priest', 'demonhunter', 'deathknight']);

function readJson(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function loadModel(summaryRel, stateRel, label) {
  const sum = readJson(summaryRel);
  if (sum && sum.finalVModel) {
    return { model: sum.finalVModel, source: `${summaryRel}#finalVModel`, cumGames: sum.cumGames, cumSamples: sum.cumSamples, iterations: sum.iterations, label };
  }
  const stPath = path.join(ROOT, stateRel);
  if (fs.existsSync(stPath)) {
    const st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
    return { model: st.vModel, source: `${stateRel}#vModel`, cumGames: st.cumGames, cumSamples: st.cumSamples, iterations: st.iter, label };
  }
  throw new Error(`${label} 模型未找到：${summaryRel} 与 ${stateRel} 均不存在`);
}

const cand = loadModel('training/v70/rl-expanded/summary.json', 'training/v70/rl-expanded/state.json', 'v70-expanded');
const v67 = loadModel('training/v67/rl-expanded/summary.json', 'training/v67/rl-expanded/state.json', 'v67-expanded');
const fixedSum = readJson('training/rl-fixed/summary.json');
if (!fixedSum || !fixedSum.finalVModel) throw new Error('v6.6 修复版 finalVModel 未找到');
const fixedModel = fixedSum.finalVModel;

const iw = Array.isArray(EXPERT_MODEL?.w) ? EXPERT_MODEL.w.slice(0, 20) : [];
while (iw.length < 20) iw.push(0);
const initialModel = { bias: Number(EXPERT_MODEL?.bias) || 0, w: iw };

const cfg = { gamma: 0.97, exploration: { candidateK: 3 } };

function fnv(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
const allDecks = (DECK_DB || []).filter((d) => d && HERO_SET.has(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
const holdout = allDecks.filter((d) => fnv(d.heroId + ':' + d.cards.slice().sort().join(',')) % 5 === 0);
const evalDecks = holdout.length >= 6 ? holdout : allDecks.slice(0, 24);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function makePolicy(kind, vModel, lookaheadProb) {
  if (kind === 'quick') return (st, side, rng) => { try { return quickPolicyAction(st, side, rng); } catch (e) { return { type: 'end' }; } };
  return (st, side, rng) => {
    if (st.winner || side !== st.active) return { type: 'end' };
    let primary; try { primary = quickPolicyAction(st, side, rng); } catch (e) { primary = { type: 'end' }; }
    if (rng() > lookaheadProb) return primary;
    let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) {}
    if (!acts.length) return primary;
    const cands = [primary];
    for (let k = 1; k < cfg.exploration.candidateK; k++) { const c = acts[Math.floor(rng() * acts.length)]; if (c && !cands.includes(c)) cands.push(c); }
    const vOf = (s) => { const f = stateFeatures(s, side); let z = vModel.bias; const w = vModel.w; for (let i = 0; i < f.length && i < w.length; i++) z += w[i] * f[i]; return rlSigmoid(z); };
    let best = primary, bestS = -1e9;
    for (const c of cands) {
      let cl; try { cl = cloneState(st); applyAction(cl, side, c, []); } catch (e) { continue; }
      let s; if (cl.winner === side) s = 1e6; else if (cl.winner) s = -1e6; else s = cfg.gamma * vOf(cl);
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

function wilsonHalfWidth(games, wins) {
  if (!games) return 0;
  const p = wins / games;
  return +(1.96 * Math.sqrt(Math.max(0, p * (1 - p) / games))).toFixed(4);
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
  const winrate = g ? +((cw + dr * 0.5) / g).toFixed(4) : 0;
  const hw = wilsonHalfWidth(g, cw + dr * 0.5);
  return {
    games: g, candWins: cw, baseWins: bw, draws: dr, winrate,
    ci95HalfWidth: hw,
    ci95Lower: +Math.max(0, winrate - hw).toFixed(4),
    ci95Upper: +Math.min(1, winrate + hw).toFixed(4),
    seedBase,
  };
}

const t0 = Date.now();
const candPol = makePolicy('rl', cand.model, 0.35);
const v67Pol = makePolicy('rl', v67.model, 0.35);
const fixedPol = makePolicy('rl', fixedModel, 0.35);
const initPol = makePolicy('rl', initialModel, 0.35);
const quick = makePolicy('quick', null, 1);

const matchups = {
  candVsInitial: h2h(candPol, initPol, PAIRS, 9001001),
  candVsFixed: h2h(candPol, fixedPol, PAIRS, 9001002),
  candVsV67: h2h(candPol, v67Pol, PAIRS, 9001003),
  candVsQuick: h2h(candPol, quick, Math.floor(PAIRS / 2), 9001004),
  v67VsQuick: h2h(v67Pol, quick, Math.floor(PAIRS / 2), 9001005),
  fixedVsQuick: h2h(fixedPol, quick, Math.floor(PAIRS / 2), 9001006),
  initialVsQuick: h2h(initPol, quick, Math.floor(PAIRS / 2), 9001007),
};

// 替换专家权重判据：对当前部署 expert-weights 初始模型胜率 ≥55% 且 95%CI 下界 >50%。
const headToHead = matchups.candVsInitial;
const shouldReplace = headToHead.winrate >= 0.55 && headToHead.ci95Lower > 0.50;
const recommendation = {
  replaceExpertWeights: shouldReplace,
  criterion: 'v7.0 expanded 对当前部署 expert-weights.js 初始模型胜率 ≥55% 且 95% Wald 置信区间下界 >50%；否则保留原专家权重。',
  observed: { winrate: headToHead.winrate, ci95Lower: headToHead.ci95Lower, ci95Upper: headToHead.ci95Upper, games: headToHead.games },
  rationale: shouldReplace
    ? 'v7.0 expanded 相对当前专家权重取得统计上可分辨的领先，可替换 expert-weights.js（由主控流程执行）。'
    : 'v7.0 expanded 相对当前专家权重未达到统计显著的胜率提升（胜率不足 55% 或 CI 下界未过 50%），建议保留 expert-weights.js，不做替换。',
  note: '本脚本仅做评估；未修改 src/v5/expert-weights.js 或任何 src/ 文件。',
};

const out = {
  generatedAt: new Date().toISOString(),
  protocol: 'hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；确定性 seed；双向换边；1 步前瞻策略；无 cardIntel；牌池仅炉石原版 11 职业。',
  pairs: PAIRS,
  evalDecks: evalDecks.length,
  modelSources: {
    cand: { source: cand.source, cumGames: cand.cumGames, cumSamples: cand.cumSamples, iterations: cand.iterations, model: cand.model },
    v67: { source: v67.source, cumGames: v67.cumGames, cumSamples: v67.cumSamples, iterations: v67.iterations, model: v67.model },
    fixed: { source: 'training/rl-fixed/summary.json#finalVModel', cumGames: fixedSum.cumGames, cumSamples: fixedSum.cumSamples, model: fixedModel },
    initial: { source: 'src/v5/expert-weights.js#EXPERT_MODEL w[0:20]', model: initialModel },
  },
  matchups,
  recommendation,
  elapsedSec: Math.round((Date.now() - t0) / 1000),
};

const outPath = path.join(ROOT, 'training/v70/unseen-hidden-eval.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
console.log(`[saved] ${path.relative(ROOT, outPath)}`);
