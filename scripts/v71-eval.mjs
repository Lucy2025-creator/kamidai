// KAMIDAI v7.1 · 隐藏信息评测脚本（scripts/v71-eval.mjs）
//
// 高功效、可复现的隐藏信息对局评测：
//   · 严格隐藏信息：模型/特征只使用公开观测 + 己方手牌；不读对手手牌/牌库/奥秘身份/真相。
//   · 双向换边：每对对局双方互换先后手/位置，消除先手偏差；每局记录我方所处位置。
//   · 确定性 seed；仅原版 11 职业牌组；Wilson 95% CI（以局为单位，平局记 0.5 胜）。
//   · 支持部署权重 / vModel JSON / policyModel；支持 --prev-model 上一代自对弈对照。
//   · 多 worker（worker_threads，默认 4，硬上限 4，避免抢占并行训练 CPU）。
//   · 门禁判定：全部条件通过才 replace=true；脚本不修改 src/v5/expert-weights.js。
//
// 用法：
//   # 基线：当前部署权重对 4 个 JS 陪练各 1000 局（双向换边，500 对）
//   node scripts/v71-eval.mjs --games 1000 --workers 4 --out baseline-deployed
//
//   # 候选模型最终评测（≥1000 局/对手）
//   node scripts/v71-eval.mjs --model training/v71/train/candidate.json --games 1000 --workers 4 --out candidate
//
//   # 候选 vs 上一代/部署权重自对弈对照
//   node scripts/v71-eval.mjs --model training/v71/train/candidate.json --prev-model src/v5/expert-weights.js --games 1000 --out candidate-vs-deployed
//
//   # 快速自检（100 局小样本）
//   node scripts/v71-eval.mjs --smoke
//
// 产物：training/v71/eval/<out>.json
//
// 门禁（严格，全部满足才 replace=true）：
//   ① 每个指定对手局数 ≥ min-games(默认1000) 且 95%CI 下界 > 0.50；
//   ② 分项点估计过线：vs random ≥0.90、vs greedy ≥0.60、vs score ≥0.50、vs mcts ≥0.65（CLI 可覆盖）；
//   ③ 若提供上一代/部署权重对照：候选对其胜率 ≥0.55 且 95%CI 下界 > 0.50；
//   ④ 无任何一项失败。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import { stateFeatures, quickPolicyAction } from '../src/v5/expert.js';
import { policyAction, BOT_POLICIES } from '../src/v5/v70-bots.js';
import { rlSigmoid } from '../src/v5/rl-reward.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'training/v71/eval');
const HERO_SET = new Set(['warrior', 'mage', 'paladin', 'hunter', 'druid', 'rogue', 'shaman', 'warlock', 'priest', 'demonhunter', 'deathknight']);

// ---------------------------------------------------------------- CLI 解析
const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2); const v = argv[i + 1];
    if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
  }
}
const SMOKE = !!cli.smoke;
const cfg = {
  games: SMOKE ? 100 : Math.max(2, Number(cli.games || 1000)),
  workers: Math.min(4, Math.max(1, Number(cli.workers || 4))),
  opponents: cli.opponent === 'none' ? [] : (cli.opponent || BOT_POLICIES.join(',')).split(',').map((s) => s.trim()).filter(Boolean),
  modelPath: cli.model || null,
  prevModelPath: cli['prev-model'] || null,
  policyMode: cli.policy || 'auto', // auto | vModel | policyModel
  mctsBudget: Math.max(2, Number(cli['mcts-budget'] || 8)),
  seedBase: Number(cli['seed-base'] || 7107101),
  decksFile: cli.decks || null,
  out: cli.out || (SMOKE ? 'smoke' : 'eval'),
  saveGames: !!cli['save-games'],
  minGames: Math.max(1, Number(cli['min-games'] || 1000)),
  thresh: {
    random: Number(cli['thresh-random'] ?? 0.90),
    greedy: Number(cli['thresh-greedy'] ?? 0.60),
    score: Number(cli['thresh-score'] ?? 0.50),
    mcts: Number(cli['thresh-mcts'] ?? 0.65),
  },
  prevThresh: Number(cli['thresh-prev'] ?? 0.55),
};
if (cfg.games % 2 !== 0) cfg.games -= 1; // 双向换边必须成对
cfg.pairs = cfg.games / 2;

// ---------------------------------------------------------------- 牌组池
let allDecks = (DECK_DB || []).filter((d) => d && HERO_SET.has(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
if (cfg.decksFile) {
  const fixed = JSON.parse(fs.readFileSync(path.resolve(ROOT, cfg.decksFile), 'utf8'));
  const fixedIds = new Set((fixed.decks || []).map((d) => d.id));
  allDecks = allDecks.filter((d) => fixedIds.has(d.id));
  if (!allDecks.length) throw new Error(`固定牌组集 ${cfg.decksFile} 在 DECK_DB 中无匹配`);
}
if (!allDecks.length) throw new Error('DECK_DB 中无可用 11 职业牌组');

// ---------------------------------------------------------------- 工具函数
function mkRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Wilson 95% 二项比例置信区间。score 为“成功次数”（平局按 0.5 计）。 */
function wilson(games, score) {
  if (!games) return { lower: 0, upper: 0 };
  const p = score / games, z = 1.96;
  const denom = 1 + z * z / games;
  const center = (p + z * z / (2 * games)) / denom;
  const half = z * Math.sqrt(Math.max(0, p * (1 - p) / games) + z * z / (4 * games * games)) / denom;
  return {
    lower: +Math.max(0, center - half).toFixed(4),
    upper: +Math.min(1, center + half).toFixed(4),
  };
}

/** 统计 MLP 头参数量（W1 行×列 + b1 + W2 + b2，价值/策略各一）。 */
function countMlpParams(pm) {
  if (!pm || !pm.value || !pm.policy) return 0;
  const one = (h) => (h.W1 || []).reduce((s, r) => s + r.length, 0) + (h.b1 || []).length + (h.W2 || []).length + 1;
  return one(pm.value) + one(pm.policy);
}

function normalizeModel(m, source) {
  const v = (m && m.vModel) || m || {};
  const w = Array.isArray(v.w) ? v.w.slice(0, 20).map(Number) : [];
  while (w.length < 20) w.push(0);
  const rawPm = m && m.policyModel;
  // MLP 结构（arch=mlp-2layer，含 value/policy 分支）原样保留，供真正的策略头前向
  const policyModelMlp = rawPm && rawPm.arch === 'mlp-2layer' && rawPm.value && rawPm.policy ? rawPm : null;
  // 旧 LR 结构 {bias,w}（向后兼容）
  const policyModel = rawPm && !policyModelMlp && Array.isArray(rawPm.w)
    ? { bias: Number(rawPm.bias) || 0, w: rawPm.w.slice(0, 20).map(Number) }
    : null;
  return {
    vModel: { bias: Number(v.bias) || 0, w },
    policyModel, policyModelMlp,
    mlpParams: countMlpParams(policyModelMlp),
    source,
  };
}

async function loadDeployedModel() {
  const dep = await import(pathToFileURL(path.join(ROOT, 'src/v5/expert-weights.js')).href);
  const d = dep.default || dep;
  const m = (d.EXPERT_MODEL) || dep.EXPERT_MODEL || d;
  return normalizeModel(m, 'src/v5/expert-weights.js（v6.5 部署权重）');
}

async function loadModelFromFile(p) {
  const abs = path.isAbsolute(p) ? p : path.join(ROOT, p);
  if (!fs.existsSync(abs)) throw new Error(`模型文件不存在: ${p}`);
  if (abs.endsWith('.js')) {
    const mod = await import(pathToFileURL(abs).href);
    const d = mod.default || mod;
    const m = d.EXPERT_MODEL || (d.bias != null && Array.isArray(d.w) ? d : mod.EXPERT_MODEL);
    return normalizeModel(m, p);
  }
  const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const vModel = raw.vModel || (raw.bias != null && Array.isArray(raw.w) ? raw : (raw.vModel && raw.vModel.bias != null ? raw.vModel : null));
  if (!vModel) throw new Error(`JSON 中未找到 vModel/{bias,w}: ${p}`);
  return normalizeModel({ vModel, policyModel: raw.policyModel || null }, p);
}

// ---------------------------------------------------------------- 主进程：模型加载
const t0All = Date.now();
let oursModel, prevModel = null;
try {
  oursModel = cfg.modelPath ? await loadModelFromFile(cfg.modelPath) : await loadDeployedModel();
  if (cfg.prevModelPath) prevModel = await loadModelFromFile(cfg.prevModelPath);
} catch (e) {
  console.error('[fatal] 模型加载失败:', e.message || e);
  process.exit(2);
}

// 解析实际使用的策略模型（优先真正的 MLP 策略头，其次旧 LR，最后 vModel 适配器）
function resolvePolicyModel(model) {
  if (cfg.policyMode === 'vModel') return { mode: 'vModel', kind: 'vModel', model: model.vModel };
  if (model.policyModelMlp) return { mode: 'policyModel', kind: 'mlp', model: model.policyModelMlp };
  if (model.policyModel) return { mode: 'policyModel', kind: 'lr', model: model.policyModel };
  return { mode: 'vModel', kind: 'vModel', model: model.vModel };
}
const oursPolicyRes = resolvePolicyModel(oursModel);
const prevPolicyRes = prevModel ? resolvePolicyModel(prevModel) : null;

// ---------------------------------------------------------------- 自测：隐藏信息 / Wilson / 换边
function selfChecks() {
  const notes = [];
  // 0) 静态检查：stateFeatures 特征代码中对手手牌只取张数，不读 cardId/内容
  const expertSrc = fs.readFileSync(path.join(ROOT, 'src/v5/expert.js'), 'utf8');
  const featBody = expertSrc.slice(expertSrc.indexOf('export function stateFeatures'), expertSrc.indexOf('export function evalState2'));
  const foeHandLines = featBody.split('\n').filter((l) => /foe\.hand/.test(l));
  const bad = foeHandLines.filter((l) => !/foe\.hand\s*\|\|\s*\[\]|\.length|foe\.hand\?\.\s*length/.test(l));
  if (bad.length) throw new Error(`隐藏信息静态检查失败：对手手牌被读取内容: ${bad.join(' | ')}`);
  notes.push(`隐藏信息静态检查通过（stateFeatures 内 foe.hand 仅引用张数，${foeHandLines.length} 处）`);

  // 1) Wilson CI 数值校验：n=100, 50 成功 → 区间应约 [0.4038, 0.5962]
  const ci = wilson(100, 50);
  if (!(ci.lower > 0.40 && ci.lower < 0.41 && ci.upper > 0.59 && ci.upper < 0.60)) {
    throw new Error(`Wilson CI 校验失败: ${JSON.stringify(ci)}`);
  }
  notes.push(`Wilson CI 校验通过（n=100,score=50 → [${ci.lower}, ${ci.upper}]）`);

  // 2) 隐藏信息运行时校验：篡改对手手牌 cardId，特征向量必须不变（对手手牌内容不可见）
  let st;
  try {
    st = createBattle({ heroId: 'druid', enemyHeroId: 'mage', playerDeck: allDecks[0].cards, enemyDeck: allDecks[1].cards, seed: 4242 });
  } catch (e) { st = null; }
  if (st) {
    const fBefore = stateFeatures(st, 'player');
    const foe = st.players.enemy;
    const saved = (foe.hand || []).map((c) => c && c.cardId);
    for (let i = 0; i < (foe.hand || []).length; i++) {
      if (foe.hand[i]) foe.hand[i].cardId = 'hs_fake_hidden_card';
    }
    const fAfter = stateFeatures(st, 'player');
    foe.hand.forEach((c, i) => { if (c) c.cardId = saved[i]; });
    if (fBefore.length !== fAfter.length || fBefore.some((x, i) => Math.abs(x - fAfter[i]) > 1e-9)) {
      throw new Error('隐藏信息校验失败：特征随对手手牌 cardId 变化');
    }
    notes.push('隐藏信息校验通过（篡改对手手牌 cardId 后 20 维特征不变）');
  } else {
    notes.push('隐藏信息运行时校验跳过（建局失败）');
  }
  // 3) MLP 策略头：参数量与候选文件一致、结构维度完整（若候选含兼容维度 MLP）；维度不匹配时跳过 MLP，回退 head20。
  if (oursModel.policyModelMlp) {
    const pm = oursModel.policyModelMlp;
    const dimOk = pm.stateDim === 20 && pm.actionDim === 16 && pm.value && pm.policy;
    if (dimOk) {
      const recomputed = countMlpParams(pm);
      if (recomputed !== oursModel.mlpParams) throw new Error(`MLP 参数量不一致: 文件 ${oursModel.mlpParams} / 重算 ${recomputed}`);
      notes.push(`MLP 策略头校验通过：arch=${pm.arch}，参数量 ${recomputed}，stateDim=${pm.stateDim} actionDim=${pm.actionDim} hidden=${pm.hidden}`);
    } else {
      notes.push(`MLP 维度不兼容（stateDim=${pm.stateDim} actionDim=${pm.actionDim}），门禁前向回退 head20 LR 1-ply。`);
    }
  }
  return notes;
}
const selfCheckNotes = selfChecks();

// ---------------------------------------------------------------- Worker 内联代码
// Worker 为 CJS 上下文；通过动态 import 加载 ESM 模块。
const WORKER_SRC = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const d = workerData;
  const eng = await import(d.rootUrl + 'src/v5/engine.js');
  const exp = await import(d.rootUrl + 'src/v5/expert.js');
  const bots = await import(d.rootUrl + 'src/v5/v70-bots.js');
  const rl = await import(d.rootUrl + 'src/v5/rl-reward.js');
  const mv = await import(d.rootUrl + 'src/v5/v71-model.js');

  const stateFeatures = exp.stateFeatures;
  const quickPolicyAction = exp.quickPolicyAction;
  const rlSigmoid = rl.rlSigmoid;

  function mkRng(seed) {
    let s = seed >>> 0 || 1;
    return () => {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), s | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function vScore(m, st, side) {
    const f = stateFeatures(st, side);
    let z = Number(m.bias) || 0;
    const w = m.w || [];
    for (let i = 0; i < f.length && i < w.length; i++) z += (Number(w[i]) || 0) * f[i];
    return rlSigmoid(z);
  }

  // 模型策略：MLP 策略头真正前向（forwardPolicy）选动作；无 MLP/维度不匹配/前向异常时退回 LR/vModel 价值 1-ply 选择
  function modelPolicy(model, mode, rng) {
    const lrSelector = (st, side, rng) => {
      if (st.winner || side !== st.active) return { type: 'end' };
      let primary;
      try { primary = quickPolicyAction(st, side, rng); } catch (e) { primary = { type: 'end' }; }
      let acts = [];
      try { acts = eng.enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
      if (!acts.length) return primary;
      const cands = [primary];
      for (const a of acts) { if (cands.length >= 4) break; cands.push(a); }
      const m = model.vModel;
      let best = primary, bestS = -1e9;
      for (const c of cands) {
        let cl;
        try { cl = eng.cloneState(st); eng.applyAction(cl, side, c, []); } catch (e) { continue; }
        let s;
        if (cl.winner === side) s = 1e6;
        else if (cl.winner) s = -1e6;
        else s = 0.97 * vScore(m, cl, side);
        if (s > bestS) { bestS = s; best = c; }
      }
      return best;
    };
    const pm = model.policyModelMlp;
    const dimOk = pm && pm.stateDim === mv.STATE_DIM && pm.actionDim === mv.ACTION_DIM;
    if (pm && mode === 'policyModel' && dimOk) {
      const internal = { value: pm.value, policy: pm.policy };
      return (st, side, rng) => {
        if (st.winner || side !== st.active) return { type: 'end' };
        let acts = [];
        try { acts = eng.enumerateActions(st, side, { positions: false }); } catch (e) { acts = []; }
        if (!acts.length) { try { return quickPolicyAction(st, side, rng); } catch (e) { return { type: 'end' }; } }
        const f = stateFeatures(st, side);
        const af = acts.map((a) => mv.actionVector(st, side, a));
        let probs;
        try { ({ probs } = mv.forwardPolicy(internal, f, af)); }
        catch (e) { return lrSelector(st, side, rng); }
        let best = 0, bestS = -1e18;
        for (let i = 0; i < acts.length; i++) { const s = probs[i] + (rng() - 0.5) * 0.03; if (s > bestS) { bestS = s; best = i; } }
        return acts[best];
      };
    }
    return lrSelector;
  }

  function botPolicy(name, budget) {
    return (st, side, rng) => bots.policyAction(name, st, side, rng, budget);
  }

  function playGame(da, db, polA, polB, seed) {
    let st;
    try {
      st = eng.createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed });
    } catch (e) {
      return { winner: 'draw', turns: 0, decisions: 0, decisionMs: 0, failure: String((e && e.message) || e) };
    }
    const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
    let steps = 0, outer = 0, decisions = 0;
    const t0 = Date.now();
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0turn = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0turn && inner++ < 16 && steps < 620) {
        let a;
        try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch (e) { a = { type: 'end' }; }
        try { eng.applyAction(st, now, a, []); }
        catch (e) {
          try { eng.applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; }
          break;
        }
        steps++; decisions++;
        if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0turn) {
        try { eng.applyAction(st, now, { type: 'end' }, []); }
        catch (e) { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0turn && !st.winner) break;
    }
    return { winner: st.winner || 'draw', turns: st.turn, decisions, decisionMs: decisions ? (Date.now() - t0) / decisions : 0 };
  }

  const decks = d.decks;
  const oursPol = modelPolicy(d.ours, d.oursMode);
  let foePol;
  if (d.kind === 'prev') {
    foePol = modelPolicy(d.prev, d.prevMode);
  } else {
    foePol = botPolicy(d.opponent, d.mctsBudget);
  }

  const games = [];
  for (let pair = d.pairStart; pair < d.pairEnd; pair++) {
    const da = decks[(pair * 3 + 1) % decks.length];
    let db = decks[(pair * 7 + 5) % decks.length];
    if (db === da) db = decks[(pair * 7 + 6) % decks.length];
    const seed = d.seedBase + pair * 104729;

    // g1：我方 player，敌方 enemy
    const g1 = playGame(da, db, oursPol, foePol, seed);
    games.push({ pair, ourSide: 'player', winner: g1.winner, turns: g1.turns, decisions: g1.decisions, decisionMs: g1.decisionMs, failure: g1.failure || null });
    // g2：双向换边，敌方 player，我方 enemy
    const g2 = playGame(da, db, foePol, oursPol, seed);
    games.push({ pair, ourSide: 'enemy', winner: g2.winner, turns: g2.turns, decisions: g2.decisions, decisionMs: g2.decisionMs, failure: g2.failure || null });
  }
  parentPort.postMessage({ games });
})().catch((e) => parentPort.postMessage({ error: String((e && e.stack) || e) }));
`;

// ---------------------------------------------------------------- Worker 池调度
function runWorkerBatch(workerData) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER_SRC, { eval: true, workerData });
    w.on('message', (msg) => {
      w.terminate();
      if (msg.error) reject(new Error(msg.error));
      else resolve(msg);
    });
    w.on('error', (err) => { w.terminate(); reject(err); });
  });
}

async function evalOpponent(kind, opponentName) {
  const batches = [];
  const per = Math.max(1, Math.ceil(cfg.pairs / cfg.workers));
  for (let s = 0; s < cfg.pairs; s += per) {
    batches.push({ pairStart: s, pairEnd: Math.min(cfg.pairs, s + per) });
  }
  const baseData = {
    rootUrl: pathToFileURL(ROOT + '/').href,
    decks: allDecks.map((d) => ({ heroId: d.heroId, cards: d.cards })),
    seedBase: cfg.seedBase,
    mctsBudget: cfg.mctsBudget,
    kind,
    opponent: opponentName,
    ours: oursModel,
    oursMode: oursPolicyRes.mode,
    prev: prevModel,
    prevMode: prevPolicyRes ? prevPolicyRes.mode : null,
  };
  const t0 = Date.now();
  const allGames = [];
  let donePairs = 0;
  await Promise.all(batches.map(async (b) => {
    const res = await runWorkerBatch({ ...baseData, pairStart: b.pairStart, pairEnd: b.pairEnd });
    allGames.push(...res.games);
    donePairs += (b.pairEnd - b.pairStart);
    console.log(`[${opponentName}] ${donePairs}/${cfg.pairs} 对（${donePairs * 2} 局）完成`);
  }));
  const elapsedSec = (Date.now() - t0) / 1000;

  // 汇总（我方视角）
  let wins = 0, losses = 0, draws = 0, failures = 0;
  let turnsSum = 0, msSum = 0, decisions = 0, playerGames = 0, enemyGames = 0;
  let firstPlayerWins = 0, firstPlayerGames = 0;
  const detail = [];
  for (const g of allGames) {
    if (g.failure) failures++;
    let result; // 1 胜 / 0 负 / 0.5 平
    if (g.winner === 'draw') { draws++; result = 0.5; }
    else if (g.ourSide === 'player') {
      if (g.winner === 'player') { wins++; result = 1; } else { losses++; result = 0; }
    } else {
      if (g.winner === 'enemy') { wins++; result = 1; } else { losses++; result = 0; }
    }
    if (g.ourSide === 'player') playerGames++; else enemyGames++;
    firstPlayerGames++;
    if (g.winner === 'player') firstPlayerWins++;
    turnsSum += g.turns || 0;
    msSum += g.decisionMs || 0;
    decisions += g.decisions || 0;
    if (cfg.saveGames) detail.push([g.pair, g.ourSide, result, g.winner, g.turns]);
  }
  const games = wins + losses + draws;
  const score = wins + draws * 0.5;
  const ci = wilson(games, score);
  const winrate = games ? score / games : 0;
  return {
    name: opponentName,
    kind,
    games, wins, losses, draws,
    winrate: +winrate.toFixed(4),
    score: +score.toFixed(2),
    ci95: ci,
    avgTurns: games ? +(turnsSum / games).toFixed(2) : 0,
    avgDecisionMs: decisions ? +(msSum / decisions).toFixed(3) : 0,
    gamesPerSec: +(games / Math.max(0.001, elapsedSec)).toFixed(1),
    elapsedSec: +elapsedSec.toFixed(2),
    failures,
    sideBalance: { playerGames, enemyGames },
    firstPlayerWinrate: firstPlayerGames ? +(firstPlayerWins / firstPlayerGames).toFixed(4) : null,
    ...(cfg.saveGames ? { gamesDetail: detail } : {}),
  };
}

// ---------------------------------------------------------------- 跑评测
const results = [];
for (const opp of cfg.opponents) {
  if (!BOT_POLICIES.includes(opp)) throw new Error(`未知对手: ${opp}（可选: ${BOT_POLICIES.join(',')}）`);
  console.log(`\n=== 评测 vs ${opp}：${cfg.games} 局（${cfg.pairs} 对，双向换边，${cfg.workers} workers）===`);
  results.push(await evalOpponent('bot', opp));
}
if (prevModel) {
  console.log(`\n=== 自对弈对照：候选 vs 上一代/部署权重：${cfg.games} 局（${cfg.pairs} 对）===`);
  results.push(await evalOpponent('prev', 'prev-model'));
}

// ---------------------------------------------------------------- 门禁判定
function evaluateGate(resultsArr) {
  const checks = [];
  for (const r of resultsArr) {
    if (r.kind === 'prev') {
      const pass = r.games >= cfg.minGames && r.winrate >= cfg.prevThresh && r.ci95.lower > 0.50;
      checks.push({
        name: 'prev-model', kind: 'prev', pass,
        reason: pass
          ? `对局 ${r.games}≥${cfg.minGames}，胜率 ${r.winrate}≥${cfg.prevThresh}，CI下界 ${r.ci95.lower}>0.50`
          : `未过线：对局 ${r.games}（需≥${cfg.minGames}），胜率 ${r.winrate}（需≥${cfg.prevThresh}），CI下界 ${r.ci95.lower}（需>0.50）`,
      });
      continue;
    }
    const th = cfg.thresh[r.name];
    const gamesOk = r.games >= cfg.minGames;
    const ciOk = r.ci95.lower > 0.50;
    const wrOk = r.winrate >= th;
    checks.push({
      name: r.name, kind: 'bot', pass: gamesOk && ciOk && wrOk,
      reason: `对局 ${r.games}${gamesOk ? '≥' : '<'}${cfg.minGames}；CI下界 ${r.ci95.lower}${ciOk ? '>' : '≤'}0.50；胜率 ${r.winrate}${wrOk ? '≥' : '<'}${th}`,
    });
  }
  const replace = checks.every((c) => c.pass);
  return { replace, checks, thresholdTable: { ...cfg.thresh, prev: cfg.prevThresh, minGames: cfg.minGames, minCiLower: 0.50 } };
}
const gate = evaluateGate(results);

// ---------------------------------------------------------------- 落盘与输出
const elapsedSec = (Date.now() - t0All) / 1000;
const totalGames = results.reduce((s, r) => s + r.games, 0);
const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  protocol: '严格隐藏信息：策略/特征只读公开观测 + 己方手牌；不读对手手牌/牌库/奥秘身份/真相。双向换边消除先手偏差；仅原版 11 职业牌组；确定性 seed。',
  model: {
    source: oursModel.source,
    policyMode: oursPolicyRes.mode,
    policyKind: oursPolicyRes.kind,
    policyModelUsed: oursPolicyRes.mode === 'policyModel' && oursPolicyRes.kind === 'mlp',
    mlpArch: oursModel.policyModelMlp ? oursModel.policyModelMlp.arch : null,
    mlpParams: oursModel.mlpParams,
    bias: oursModel.vModel.bias,
    wLen: oursModel.vModel.w.length,
  },
  comparePrev: prevModel ? { source: prevModel.source, policyMode: prevPolicyRes.mode } : null,
  config: {
    games: cfg.games, pairs: cfg.pairs, workers: cfg.workers, opponents: cfg.opponents,
    mctsBudget: cfg.mctsBudget, seedBase: cfg.seedBase, saveGames: cfg.saveGames,
    minGames: cfg.minGames, thresholds: cfg.thresh, prevThresh: cfg.prevThresh,
  },
  selfChecks: selfCheckNotes,
  results,
  gate,
  elapsedSec: +elapsedSec.toFixed(2),
  gamesPerSec: +(totalGames / Math.max(0.001, elapsedSec)).toFixed(1),
  note: 'JS 引擎非 SoloStone 真实规则；Wilson CI 以局为单位（平局记 0.5 胜），未按配对去相关；详见 docs/v71-eval.md。',
};

fs.mkdirSync(OUT_DIR, { recursive: true });
const outPath = path.join(OUT_DIR, `${cfg.out}.json`);
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));

// 控制台摘要
console.log('\n=== 评测摘要 ===');
for (const r of results) {
  console.log(`${r.name.padEnd(10)} 局 ${String(r.games).padStart(4)} 胜 ${r.wins} 负 ${r.losses} 平 ${r.draws} | 胜率 ${r.winrate} | CI [${r.ci95.lower}, ${r.ci95.upper}] | 均回合 ${r.avgTurns} | ${r.gamesPerSec} 局/秒`);
}
console.log(`\n门禁判定: replace=${gate.replace}`);
for (const c of gate.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name}: ${c.reason}`);
console.log(`\n[saved] ${path.relative(ROOT, outPath)}`);
console.log(`总耗时 ${summary.elapsedSec}s，吞吐 ${summary.gamesPerSec} 局/秒`);
