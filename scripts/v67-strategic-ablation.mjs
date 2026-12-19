// KAMIDAI v6.7 · 「整局最优 vs 局部最优」两级 AI 消融实验
// -----------------------------------------------------------------------------
// 评测协议（与 v65-mastery-train 的 headToHead 对齐）：
//   · 未见牌组（DECK_DB 按 fnv1a 哈希每 5 套取 1 套的 holdout 集）；
//   · 每个配置对 baseline（纯局部贪心，globalWeight=0）打双向换边局，抵消先手优势；
//   · 确定性种子：同一牌组同一随机种子交换先后手各一局；
//   · 记录每组配置：局数、候选胜率、对 local-only 差值、耗时、局/秒、95% 置信半宽。
//
// 配置网格：
//   baseline : 局部-only（λ=0, depth=1, rollouts=1）
//   λ ∈ {0.25, 0.5, 0.75, 1.0}（depth=2, rollouts=2）
//   depth/rollouts 消融：λ=0.5 下 (d1,r1)、(d1,r3)
//   对照：现有 expert / strong 策略（限预算，保证总时长可控）
//
// 用法：node scripts/v67-strategic-ablation.mjs [每对局对数=12] [种子基=810001]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions, cloneState } from '../src/v5/engine.js';
import { HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { expertChooseAction, strongChooseAction, quickPolicyAction } from '../src/v5/expert.js';
import { twoLevelChooseAction } from '../src/v5/strategic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N_PAIRS = Math.max(4, Number(process.argv[2] || process.env.KAMIDAI_ABLATION_PAIRS || 20));
const SEED_BASE = Number(process.argv[3] || 810001);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }

// ---------------------------------------------------------------- 牌库切分（与 v65-mastery-train 同协议）
const uniqueDecks = (DECK_DB || []).filter((d) => d && d.heroId && HS_HERO_IDS.includes(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20)
  .map((d) => ({ heroId: d.heroId, deck: d.cards, name: d.name || d.id, id: d.id, source: d.source }));
const holdoutDecks = [], trainDecks = [];
for (const d of uniqueDecks) {
  const k = d.heroId + ':' + d.deck.slice().sort().join(',');
  if (fnv1a(k) % 5 === 0) holdoutDecks.push(d); else trainDecks.push(d);
}
const evalDecks = holdoutDecks.length >= 12 ? holdoutDecks : uniqueDecks;
console.log(`[decks] 库 ${uniqueDecks.length} 套 | 留出（未见） ${holdoutDecks.length} 套 | 训练池 ${trainDecks.length} 套 | 评测用 ${evalDecks.length} 套`);

// ---------------------------------------------------------------- 策略工厂
function policyFor(cfg) {
  if (cfg.kind === 'expert') return (st, side) => expertChooseAction(st, side, { budgetMs: 60, rollouts: 1, candidates: 4, maxTurns: 18, maxSteps: 160 });
  if (cfg.kind === 'strong') return (st, side) => strongChooseAction(st, side, { budgetMs: 60, rollouts: 1, candidates: 4, maxTurns: 18, maxSteps: 160 });
  if (cfg.kind === 'quick') return (st, side) => quickPolicyAction(st, side, mkRng((st.seed || 1) * 31 + st.turn * 7 + (side === 'player' ? 1 : 2)));
  return (st, side) => twoLevelChooseAction(st, side, {
    globalWeight: cfg.lambda, depth: cfg.depth, rollouts: cfg.rollouts,
    candidateLimit: cfg.candidateLimit || 6, budgetMs: cfg.budgetMs || 120,
  }).action;
}

// ---------------------------------------------------------------- 对局
function playGame(da, db, polA, polB, seed) {
  const st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.deck, enemyDeck: db.deck, seed });
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      try { a = (now === 'player' ? polA : polB)(st, now); } catch (e) { a = { type: 'end' }; }
      try { applyAction(st, now, a, []); } catch (e) {
        try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; }
        break;
      }
      steps++; if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) {
      try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; }
    }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  return st.winner || 'draw';
}

/** 双向换边头对头：cand 先后手各打一局，胜率按候选策略视角统计 */
function headToHead(candCfg, baseCfg, nPairs, seedBase, decks) {
  const polC = policyFor(candCfg), polB = policyFor(baseCfg);
  let cw = 0, bw = 0, dr = 0;
  const t0 = Date.now();
  for (let i = 0; i < nPairs; i++) {
    const da = decks[(i * 3 + 1) % decks.length];
    let db = decks[(i * 7 + 5) % decks.length];
    if (db === da) db = decks[(i * 7 + 6) % decks.length];
    const seed = seedBase + i * 104729;
    const w1 = playGame(da, db, polC, polB, seed);
    if (w1 === 'player') cw++; else if (w1 === 'enemy') bw++; else dr++;
    const w2 = playGame(da, db, polB, polC, seed);
    if (w2 === 'enemy') cw++; else if (w2 === 'player') bw++; else dr++;
  }
  const g = cw + bw + dr;
  const winrate = g ? (cw + dr * 0.5) / g : 0;
  const elapsedMs = Date.now() - t0;
  const ciHalf = g ? 1.96 * Math.sqrt(Math.max(0, winrate * (1 - winrate)) / g) : 0;
  return {
    games: g, candWins: cw, baseWins: bw, draws: dr,
    winrate: +winrate.toFixed(3),
    ci95HalfWidth: +ciHalf.toFixed(3),
    elapsedMs, gamesPerSec: g ? +(g / (elapsedMs / 1000)).toFixed(2) : 0,
  };
}

// ---------------------------------------------------------------- 配置网格
const BASELINE = { kind: 'two', name: 'baseline · 局部-only (λ=0, d1, r1)', lambda: 0, depth: 1, rollouts: 1 };
const configs = [
  BASELINE,
  { kind: 'two', name: 'λ=0.25, d2, r2', lambda: 0.25, depth: 2, rollouts: 2 },
  { kind: 'two', name: 'λ=0.5, d2, r2', lambda: 0.5, depth: 2, rollouts: 2 },
  { kind: 'two', name: 'λ=0.75, d2, r2', lambda: 0.75, depth: 2, rollouts: 2 },
  { kind: 'two', name: 'λ=1.0, d2, r2', lambda: 1.0, depth: 2, rollouts: 2 },
  { kind: 'two', name: 'λ=0.5, d1, r1', lambda: 0.5, depth: 1, rollouts: 1 },
  { kind: 'two', name: 'λ=0.5, d1, r3', lambda: 0.5, depth: 1, rollouts: 3 },
  { kind: 'expert', name: '对照 · expertChooseAction' },
  { kind: 'strong', name: '对照 · strongChooseAction' },
];

// 基线自对弈 sanity：baseline vs baseline 应接近 0.5
console.log('\n[sanity] baseline 自对弈（应接近 0.5）');
const sanity = headToHead(BASELINE, BASELINE, Math.max(4, Math.floor(N_PAIRS / 2)), SEED_BASE + 40000, evalDecks);
console.log(`  ${sanity.candWins}-${sanity.baseWins}-${sanity.draws} 胜率 ${sanity.winrate}`);

const results = [];
for (const cfg of configs) {
  const res = headToHead(cfg, BASELINE, N_PAIRS, SEED_BASE + results.length * 60013, evalDecks);
  const diff = +(res.winrate - sanity.winrate).toFixed(3);
  results.push({ ...cfg, ...res, diffVsLocalOnly: cfg.lambda === 0 ? 0 : diff });
  console.log(`[ablation] ${cfg.name.padEnd(34)} 局 ${res.games} | 胜率 ${(res.winrate * 100).toFixed(1)}% (±${(res.ci95HalfWidth * 100).toFixed(1)}pp) | 对局部 ${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)}pp | ${res.elapsedMs}ms | ${res.gamesPerSec} 局/秒`);
}

// ---------------------------------------------------------------- 结论（基于真实数字）
const twoResults = results.filter((r) => r.kind === 'two' && r.lambda > 0);
const best = twoResults.slice().sort((a, b) => b.winrate - a.winrate)[0];
const lambdaTrend = [0, 0.25, 0.5, 0.75, 1.0].map((l) => {
  const r = results.find((x) => x.lambda === l);
  return { lambda: l, winrate: r ? r.winrate : null, games: r ? r.games : 0 };
});
const globalVsLocal = best ? +(best.winrate - sanity.winrate).toFixed(3) : 0;

const conclusion = {
  bestConfig: best ? best.name : null,
  bestWinrate: best ? best.winrate : null,
  globalVsLocalDiff: globalVsLocal,
  lambdaTrend,
  statement: best
    ? `全局层占比 λ=${best.lambda}（depth=${best.depth}, rollouts=${best.rollouts}）对纯局部贪心胜率 ${(best.winrate * 100).toFixed(1)}%，差值 ${globalVsLocal >= 0 ? '+' : ''}${(globalVsLocal * 100).toFixed(1)}pp；λ 趋势见 lambdaTrend。`
    : '未取得全局配置结果。',
  balanceNote: '局部层负责本回合斩杀/交换/出牌顺序的即时最优；全局层用确定化 rollout + 价值网评估跨回合胜率。融合权重 λ 决定两者话语权：纯局部易短视（场面交换亏节奏、错过翻盘路线），纯全局在 rollout 方差大/样本少时会牺牲本回合确定性收益。',
};

const limitations = [
  '样本量小：每组局数有限，95% 置信半宽见各结果；差值在 ±10pp 以内时不应过度解读。',
  'rollout 用快速策略落子，对手/己方中盘决策质量有限，推演胜率存在系统性偏差。',
  '确定化只采样对手未知区域；己方牌序已洗牌，多世界线之间仍有相关性，方差未被完全消除。',
  '计算成本随 candidateLimit × rollouts × depth 增长；当前默认预算 120ms/步，移动端需进一步压缩。',
  '价值网特征不含对手手牌内容（隐藏信息协议），面对手牌Combo/斩杀时只能靠公开场面威胁估算。',
];

const report = {
  meta: {
    generatedAt: new Date().toISOString(),
    version: 'v6.7-strategic',
    protocol: 'hidden-info: 只读公开信息+己方信息；rollout 前 determinizeHidden 按 deck-intel 后验信念采样；双向换边抵消先手优势',
    decks: { library: uniqueDecks.length, holdout: holdoutDecks.length, train: trainDecks.length, eval: evalDecks.length },
    nPairs: N_PAIRS, gamesPerConfig: N_PAIRS * 2, seedBase: SEED_BASE,
  },
  sanity: { baselineVsBaseline: sanity },
  results,
  conclusion,
  limitations,
};

fs.mkdirSync(path.join(ROOT, 'training/v67'), { recursive: true });
const outFile = path.join(ROOT, 'training/v67/global-local-ablation.json');
fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
console.log('\n[saved]', outFile);
console.log(JSON.stringify({ best: conclusion.bestConfig, bestWinrate: conclusion.bestWinrate, globalVsLocalDiff: conclusion.globalVsLocalDiff, configs: results.length }, null, 2));
