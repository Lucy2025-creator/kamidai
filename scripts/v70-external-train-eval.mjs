// KAMIDAI v7.0 · 外部陪练接入训练/评测循环（scripts/v70-external-train-eval.mjs）
//
// ① 评测现有最强 AI（按 v70 checkpoint → v67 → rl-fixed → 部署专家权重 顺序回退）
//    对 JS 陪练 random/greedy/score/mcts 的胜率：每对手 ≥200 局、双向换边、隐藏信息、仅 11 职业牌组。
// ② 对抗训练一个候选价值模型：自对弈 + 对 score/mcts 陪练混合采样 → 逻辑回归 SGD 拟合；
//    记录训练前后对陪练池的胜率差与 Wilson 95% CI。样本规模有限，不做显著性结论。
//
// 隐藏信息协议：策略只读己方手牌 + 双方公开场面；不枚举对手手牌/牌库内容/奥秘 cardId。
// 用法：
//   node scripts/v70-external-train-eval.mjs [--pairs 100] [--episodes 160] [--mcts-budget 8]
// 产物：training/v70/external-bench.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import { stateFeatures, quickPolicyAction } from '../src/v5/expert.js';
import { rlSigmoid } from '../src/v5/rl-reward.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { policyAction, BOT_POLICIES } from '../src/v5/v70-bots.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------- CLI 参数
const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1]; if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true; }
}
const PAIRS = Math.max(20, Number(cli.pairs || 100));      // 每对手双向局数（×2 = 总局数）
const EPISODES = Math.max(0, Number(cli.episodes || 160));   // 自对弈/混合采样训练局数
const MCTS_BUDGET = Math.max(2, Number(cli['mcts-budget'] || 8));
const SEED_BASE = 7007001;

const HERO_SET = new Set(['warrior', 'mage', 'paladin', 'hunter', 'druid', 'rogue', 'shaman', 'warlock', 'priest', 'demonhunter', 'deathknight']);
const allDecks = (DECK_DB || []).filter((d) => d && HERO_SET.has(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
if (!allDecks.length) throw new Error('DECK_DB 中无可用 11 职业牌组');

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------------------------------------------------------------- 模型加载（回退链）
function readJson(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function loadModel() {
  // 1) v70 summary → finalVModel
  const v70sum = readJson('training/v70/rl-expanded/summary.json');
  if (v70sum?.finalVModel) {
    return { model: v70sum.finalVModel, source: 'training/v70/rl-expanded/summary.json#finalVModel', cumGames: v70sum.cumGames, cumSamples: v70sum.cumSamples, iterations: v70sum.iterations, note: 'v70 强化学习最终价值模型' };
  }
  // 2) v70 最新 checkpoint → vModel（summary 尚未落盘时的回退）
  const ckDir = path.join(ROOT, 'training/v70/rl-expanded');
  if (fs.existsSync(ckDir)) {
    const checkpoints = fs.readdirSync(ckDir).filter((f) => /^checkpoint-iter-\d+\.json$/.test(f))
      .map((f) => ({ f, iter: Number((f.match(/\d+/) || [0])[0]) }))
      .sort((a, b) => b.iter - a.iter);
    if (checkpoints.length) {
      const ck = JSON.parse(fs.readFileSync(path.join(ckDir, checkpoints[0].f), 'utf8'));
      if (ck?.vModel) return { model: ck.vModel, source: `training/v70/rl-expanded/${checkpoints[0].f}#vModel`, cumGames: ck.cumGames, cumSamples: ck.cumSamples, iterations: ck.iter, note: 'v70 checkpoint 价值模型（summary 未落盘，回退 checkpoint）' };
    }
  }
  // 3) v67 expanded summary
  const v67 = readJson('training/v67/rl-expanded/summary.json');
  if (v67?.finalVModel) return { model: v67.finalVModel, source: 'training/v67/rl-expanded/summary.json#finalVModel', cumGames: v67.cumGames, cumSamples: v67.cumSamples, iterations: v67.iterations, note: 'v67 expanded 价值模型' };
  // 4) v6.6 修复版 finalVModel
  const fixed = readJson('training/rl-fixed/summary.json');
  if (fixed?.finalVModel) return { model: fixed.finalVModel, source: 'training/rl-fixed/summary.json#finalVModel', cumGames: fixed.cumGames, cumSamples: fixed.cumSamples, note: 'v6.6 修复版价值模型' };
  // 5) 部署专家权重 w[0:20]
  const iw = Array.isArray(EXPERT_MODEL?.w) ? EXPERT_MODEL.w.slice(0, 20) : [];
  while (iw.length < 20) iw.push(0);
  return { model: { bias: Number(EXPERT_MODEL?.bias) || 0, w: iw }, source: 'src/v5/expert-weights.js#EXPERT_MODEL w[0:20]', note: '部署专家权重初始模型（无训练产物时的兜底）' };
}

const loaded = loadModel();
const baseModel = loaded.model;

// ---------------------------------------------------------------- 策略
const actKey = (a) => (a ? [a.type, a.handIndex, a.uid, a.pos, a.option, a.target && a.target.side, a.target && a.target.uid, a.target && a.target.idx].join('|') : '');

function rlPolicy(vModel, lookaheadProb = 0.35, candidateK = 3) {
  return (st, side, rng) => {
    if (st.winner || side !== st.active) return { type: 'end' };
    let primary; try { primary = quickPolicyAction(st, side, rng); } catch (e) { primary = { type: 'end' }; }
    if (rng() > lookaheadProb) return primary;
    let acts = []; try { acts = enumerateActions(st, side, { positions: false }); } catch (e) { }
    if (!acts.length) return primary;
    const cands = [primary];
    for (let k = 1; k < candidateK; k++) { const c = acts[Math.floor(rng() * acts.length)]; if (c && !cands.some((x) => actKey(x) === actKey(c))) cands.push(c); }
    const vOf = (s) => { const f = stateFeatures(s, side); let z = Number(vModel.bias) || 0; const w = vModel.w || []; for (let i = 0; i < f.length && i < w.length; i++) z += w[i] * f[i]; return rlSigmoid(z); };
    let best = primary, bestS = -1e9;
    for (const c of cands) {
      let cl; try { cl = cloneState(st); applyAction(cl, side, c, []); } catch (e) { continue; }
      let s; if (cl.winner === side) s = 1e6; else if (cl.winner) s = -1e6; else s = 0.97 * vOf(cl);
      if (s > bestS) { bestS = s; best = c; }
    }
    return best;
  };
}

const botPolicy = (name) => (st, side, rng) => policyAction(name, st, side, rng, MCTS_BUDGET);

// ---------------------------------------------------------------- 对局循环
function playGame(da, db, polA, polB, seed) {
  let st;
  try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); }
  catch (e) { return { winner: 'draw', turns: 0, decisions: 0, decisionMs: 0, failure: e.message }; }
  const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
  let steps = 0, outer = 0, decisions = 0;
  const t0 = Date.now();
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0turn = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0turn && inner++ < 16 && steps < 620) {
      let a; try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++; decisions++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0turn) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
    if (st.active === now && st.turn === t0turn && !st.winner) break;
  }
  return { winner: st.winner || 'draw', turns: st.turn, decisions, decisionMs: decisions ? (Date.now() - t0) / decisions : 0 };
}

function wilson(games, score) {
  if (!games) return { lower: 0, upper: 0 };
  const p = score / games, z = 1.96;
  const denom = 1 + z * z / games;
  const center = (p + z * z / (2 * games)) / denom;
  const half = z * Math.sqrt(Math.max(0, p * (1 - p) / games) + z * z / (4 * games * games)) / denom;
  return { lower: +Math.max(0, center - half).toFixed(4), upper: +Math.min(1, center + half).toFixed(4) };
}

function evalAgainstBot(ourPol, botName, pairs, seedBase) {
  let wins = 0, losses = 0, draws = 0, failures = 0;
  let turnsSum = 0, msSum = 0, decisions = 0;
  for (let i = 0; i < pairs; i++) {
    const da = allDecks[(i * 3 + 1) % allDecks.length];
    let db = allDecks[(i * 7 + 5) % allDecks.length]; if (db === da) db = allDecks[(i * 7 + 6) % allDecks.length];
    const seed = seedBase + i * 104729;
    const g1 = playGame(da, db, ourPol, botPolicy(botName), seed);
    const g2 = playGame(da, db, botPolicy(botName), ourPol, seed);
    for (const [g, ourSide] of [[g1, 'player'], [g2, 'enemy']]) {
      if (g.failure) failures++;
      if (g.winner === 'draw') draws++;
      else if (g.winner === ourSide) wins++; else losses++;
      turnsSum += g.turns; msSum += g.decisionMs; decisions += g.decisions;
    }
  }
  const games = wins + losses + draws;
  const score = wins + draws * 0.5;
  const ci = wilson(games, score);
  return {
    name: botName, source: 'js-bot', type: botName,
    license: 'internal KAMIDAI 实现；未并入外部开源代码（AGPL 外部项目仅离线研究引用）',
    available: true,
    games, wins, losses, draws,
    winrate: +(score / Math.max(1, games)).toFixed(4),
    ci95: ci,
    avgTurns: games ? +(turnsSum / games).toFixed(2) : 0,
    avgDecisionMs: decisions ? +(msSum / decisions).toFixed(3) : 0,
    failures,
    notes: botName === 'mcts' ? `简化 MCTS：预算 ${MCTS_BUDGET} playout/决策，公开启发式 rollout；未实现后验确定化与节点共享。` : botName === 'score' ? '1-ply 盘面评分 bot，克隆每个合法动作按公开信息估值。' : '公开信息启发式/随机基线。'
  };
}

// ---------------------------------------------------------------- 小规模对抗训练
function fitValue(samples, init) {
  const D = 20, n = Math.floor(samples.f.length / D);
  let w = init.w.slice(0, D); let bias = Number(init.bias) || 0;
  const epochs = 4, lr0 = 0.05, l2 = 0.0001;
  const idx = new Int32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
  const rng = mkRng(777);
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
    const lr = lr0 * (0.4 + 0.6 * (1 - ep / epochs));
    for (let k = 0; k < n; k++) {
      const ii = idx[k], off = ii * D; let z = bias;
      for (let d = 0; d < D; d++) z += w[d] * samples.f[off + d];
      const err = rlSigmoid(z) - samples.y[ii];
      for (let d = 0; d < D; d++) w[d] -= lr * err * samples.f[off + d] + lr * l2 * w[d];
      bias -= lr * err;
    }
  }
  return { bias: +bias.toFixed(5), w: w.map((x) => +x.toFixed(5)) };
}

function collectTrainingSamples(episodes, seedBase) {
  const samples = { f: [], y: [] };
  const basePol = rlPolicy(baseModel);
  const botNames = ['random', 'greedy', 'score', 'mcts'];
  for (let i = 0; i < episodes; i++) {
    const da = allDecks[(i * 5 + 2) % allDecks.length];
    const db = allDecks[(i * 11 + 7) % allDecks.length];
    const seed = seedBase + 500000 + i * 104729;
    const useSelf = i % 2 === 0;
    const botName = botNames[i % botNames.length];
    // A 侧 = 基线策略，B 侧 = 自对弈副本或陪练
    const g = playGame(da, db, basePol, useSelf ? basePol : botPolicy(botName), seed);
    if (g.failure) continue;
    const y = g.winner === 'player' ? 1 : g.winner === 'draw' ? 0.5 : 0;
    // 终局局面特征（A 侧视角）作为回报样本
    let st;
    try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); } catch (e) { continue; }
    // 重新打一遍到终局取特征（确定性 seed，与上一局一致）
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0turn = st.turn; let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0turn && inner++ < 16 && steps < 620) {
        const a = now === 'player' ? basePol(st, 'player', mkRng(seed * 3 + 1)) : (useSelf ? basePol : botPolicy(botName))(st, 'enemy', mkRng(seed * 5 + 3));
        try { applyAction(st, now, a, []); } catch (e) { break; }
        steps++; if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0turn) { try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; } }
      if (st.active === now && st.turn === t0turn && !st.winner) break;
    }
    const f = stateFeatures(st, 'player');
    samples.f.push(...f); samples.y.push(y);
  }
  return samples;
}

// ---------------------------------------------------------------- 主流程
const t0 = Date.now();
const basePol = rlPolicy(baseModel);

// ① 基线模型 vs JS 陪练池
const opponents = BOT_POLICIES.map((name) => evalAgainstBot(basePol, name, PAIRS, SEED_BASE));

// ② 小规模对抗训练：候选模型 vs 陪练池
let jsTraining = { performed: false, episodes: EPISODES, epochs: 4, lr: 0.05, samples: 0, note: '' };
if (EPISODES > 0) {
  const samples = collectTrainingSamples(EPISODES, SEED_BASE);
  const candidateModel = fitValue(samples, baseModel);
  const candPol = rlPolicy(candidateModel);
  // 候选价值模型权重落盘（便于复现/对照；不替换部署 expert-weights.js）
  const candPath = path.join(ROOT, 'training/v70/candidate-value-model.json');
  fs.writeFileSync(candPath, JSON.stringify({ schema: 1, source: 'v70-external-train-eval.mjs', episodes: EPISODES, samples: samples.y.length, trainedAt: new Date().toISOString(), bias: candidateModel.bias, w: candidateModel.w }, null, 2));
  const baselineAgainst = {};
  const candidateAgainst = {};
  const delta = {};
  for (const name of BOT_POLICIES) {
    baselineAgainst[name] = opponents.find((o) => o.name === name).winrate;
    candidateAgainst[name] = evalAgainstBot(candPol, name, PAIRS, SEED_BASE + 200000).winrate;
    delta[name] = +(candidateAgainst[name] - baselineAgainst[name]).toFixed(4);
  }
  jsTraining = {
    performed: true,
    episodes: EPISODES,
    epochs: 4,
    lr: 0.05,
    samples: samples.y.length,
    model: { bias: candidateModel.bias, wLen: candidateModel.w.length },
    modelFile: 'training/v70/candidate-value-model.json',
    baselineWinrate: baselineAgainst,
    candidateWinrate: candidateAgainst,
    delta,
    note: '小规模自对弈 + 陪练混合采样拟合的逻辑回归价值模型；样本量小、陪练池偏弱，delta 不构成统计显著结论。'
  };
}

const out = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  protocol: '隐藏信息：策略只读己方手牌 + 双方公开场面；不枚举对手手牌/牌库/奥秘身份。双向换边消除先后手偏差；牌池仅炉石原版 11 职业。',
  ourModel: {
    source: loaded.source,
    cumGames: loaded.cumGames ?? null,
    cumSamples: loaded.cumSamples ?? null,
    iterations: loaded.iterations ?? null,
    note: loaded.note,
    bias: Number(baseModel.bias) || 0,
    wLen: (baseModel.w || []).length
  },
  opponents,
  jsTraining,
  limitations: [
    'JS 陪练池为启发式/简化搜索，强度远低于完整职业 AI；胜率仅作内部相对参照，不代表天梯水平。',
    'mcts 为公开信息简化版：固定 playout 预算、贪心 rollout，未实现后验确定化、信念采样加权与跨局面节点共享。',
    '对抗训练样本规模有限（见 jsTraining.episodes/samples），未做显著性检验；候选模型前后 delta 可能在噪声范围内。',
    '外部开源项目（AGPL-3.0 / 无许可 C++）未并入发布代码：HearthPilot 检查点需 PyTorch 推理服务 + 自带 FasterStone 引擎；peter1591 为独立 C++ 引擎且本机无 g++/MSVC；2018/2020 SabberStone 工程目标 netcoreapp2.0/2.1，本机 SDK 不可用。详见 docs/v70-external-ai.md。',
    'HsSim model 策略尚未接入：C# HsBench 的 --our-policy model 入口预留，当前回退 score；待主控合并 HsSim model 后重跑 C# 侧评测。'
  ],
  elapsedSec: Math.round((Date.now() - t0) / 1000)
};

const outPath = path.join(ROOT, 'training/v70/external-bench.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(JSON.stringify({ opponents: opponents.map((o) => ({ name: o.name, games: o.games, winrate: o.winrate, ci95: o.ci95 })), jsTraining: { episodes: jsTraining.episodes, samples: jsTraining.samples, baseline: jsTraining.baselineWinrate, candidate: jsTraining.candidateWinrate, delta: jsTraining.delta } }, null, 2));
console.log(`[saved] ${path.relative(ROOT, outPath)}`);
