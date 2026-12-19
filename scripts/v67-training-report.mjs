// KAMIDAI v6.7/v6.8 阶段报告 + 统一训练账本生成器
//
// 从既有训练/评测产物读取真实数字，生成：
//   training/training-ledger.json          统一账本（trainingGames / ablationGames / evalGames 分栏）
//   training/v68-rl-report.json            阶段报告结构化数据
//   training/v68-rl-report.md              阶段报告 Markdown
//
// 口径：
//   decisionSample = 每局 actions 数之和；positionSample = 每局 turns 数之和（SoloStone 口径）；
//   valueSample = RL/专家训练器写入价值网络的局面样本（与 SoloStone 决策/局面样本口径不同，分列不混算）。
// 用法：node scripts/v67-training-report.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readJson = (rel) => { const p = path.join(ROOT, rel); if (!fs.existsSync(p)) return null; return JSON.parse(fs.readFileSync(p, 'utf8')); };
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

// ---------- 读取产物 ----------
const v65 = readJson('training/v67-rl-report.json');
const v66 = readJson('training/rl-fixed/summary.json');
const v66Eval = readJson('training/rl-fixed/final-eval.json');
const v67Exp = readJson('training/v67/rl-expanded/summary.json');
const ssA = readJson('training/v67/ss-hidden-stats.json');
const ssExp = readJson('training/v67/ss-hidden-expanded-stats.json');
const intel = readJson('training/v67/intel-eval.json');
const ablation = readJson('training/v67/global-local-ablation.json');
const bench = readJson('training/v67/custom-deck-bench.json');
const hiddenEval = readJson('training/v67/unseen-hidden-eval.json');

// ---------- v6.5 基线（从旧报告核对） ----------
const h65 = v65?.headline || {};
const expert65 = v65?.expertMastery?.meta || {};
const ss65 = v65?.solostone?.cumulative || {};
const v65Block = {
  version: 'v6.5',
  sources: ['training/v67-rl-report.json', 'training/solostone/loop-summary.json'],
  trainingGames: {
    rl: num(h65.rlGames),
    solostoneLoop: num(h65.soloStoneGames),
    expertSelfPlay: num(h65.masterGames),
  },
  ablationGames: num(h65.ablationGames),
  evalGames: {
    solostoneHeldOut: v65?.solostone?.rounds ? v65.solostone.rounds.reduce((s, r) => s + (r.heldOut?.greedyGames || 0) + (r.heldOut?.randomGames || 0), 0) : null,
    expertUnseen: expert65.generationResults ? expert65.generationResults.reduce((s, g) => s + (g.record?.games || 0), 0) : null,
    ablationFinal: v65?.ablations ? v65.ablations.reduce((s, a) => s + (a.evalBase?.games || 0), 0) : null,
  },
  decisionSamples: { solostoneLoop: num(ss65.ssDecisionSamples) },
  positionSamples: { solostoneLoop: num(ss65.ssPositionSamples) },
  valueSamples: {
    rl: num(h65.rlSamplesGenerated),
    expertSelfPlay: num(expert65.samples),
  },
  notes: 'v6.5 RL 主训练曾存在事件奖励代码 bug（见旧报告 caveats）；消融 900,000 局为奖励项消融实验，单独列 ablationGames，不计入 shipped 模型训练局数。',
};

// ---------- v6.6 修复版 RL ----------
const v66PerIterEval = (v66?.history || []).reduce((s, it) => s + (it.vsQuick?.games || 0) + (it.vsPrev?.games || 0), 0);
const v66Block = {
  version: 'v6.6-fixed',
  sources: ['training/rl-fixed/summary.json', 'training/rl-fixed/final-eval.json'],
  trainingGames: { rl: num(v66?.cumGames) },
  ablationGames: 0,
  evalGames: {
    finalHeadToHead: v66Eval ? (v66Eval.finalVsInitial?.games || 0) + (v66Eval.initialVsQuick?.games || 0) + (v66Eval.finalVsQuick?.games || 0) : null,
    evalBase: num(v66?.evalBase?.games),
    perIterEvals: v66PerIterEval || null,
  },
  decisionSamples: null,
  positionSamples: null,
  valueSamples: { rl: num(v66?.cumSamples) },
  notes: 'RL 训练器不记录 SoloStone 口径的决策/局面样本；记录样本为价值网络局面样本（cumSamples）。',
};

// ---------- v6.7 新增 ----------
const v67ExpAddedGames = v67Exp && v66 ? Math.max(0, (v67Exp.cumGames || 0) - (v66.cumGames || 0)) : null;
const v67ExpAddedSamples = v67Exp && v66 ? Math.max(0, (v67Exp.cumSamples || 0) - (v66.cumSamples || 0)) : null;
const benchGames = bench?.decks ? bench.decks.reduce((s, d) => s + (d.winrate?.games || 0), 0) : null;
const ablationGames = ablation?.results ? ablation.results.reduce((s, r) => s + (r.games || 0), 0) : null;
const hiddenEvalGames = hiddenEval?.matchups ? Object.values(hiddenEval.matchups).reduce((s, m) => s + (m.games || 0), 0) : null;

const v67Block = {
  version: 'v6.7',
  sources: [
    'training/v67/rl-expanded/summary.json',
    'training/v67/ss-hidden-stats.json',
    'training/v67/ss-hidden-expanded-stats.json',
    'training/v67/global-local-ablation.json',
    'training/v67/custom-deck-bench.json',
    'training/v67/intel-eval.json',
    'training/v67/unseen-hidden-eval.json',
  ],
  trainingGames: {
    rlExpanded: v67ExpAddedGames,
    solostoneHiddenA: num(ssA?.games),
    solostoneHiddenExpanded: num(ssExp?.games),
  },
  ablationGames: 0,
  evalGames: {
    globalLocalAblation: ablationGames,
    customDeckBench: benchGames,
    intelRevealEval: num(intel?.games),
    hiddenUnseenHeadToHead: hiddenEvalGames,
  },
  decisionSamples: {
    solostoneHiddenA: num(ssA?.decisions),
    solostoneHiddenExpanded: num(ssExp?.decisions),
  },
  positionSamples: {
    solostoneHiddenA: num(ssA?.positionSamples),
    solostoneHiddenExpanded: num(ssExp?.positionSamples),
  },
  valueSamples: {
    rlExpanded: v67ExpAddedSamples,
  },
  notes: 'SoloStone 隐藏信息对局由 greedy 策略驱动，样本回流仅作牌组先验/校准，未逐决策驱动 JS 价值网；全局-局部消融 360 局与自定义卡组基准 192 局均为评测局数，计入 evalGames。',
};

// ---------- 合计 ----------
const sumTrain = (...blocks) => blocks.reduce((acc, b) => {
  for (const [k, v] of Object.entries(b.trainingGames || {})) acc[k] = (acc[k] || 0) + (v || 0);
  acc.total = (acc.total || 0) + Object.values(b.trainingGames || {}).reduce((s, x) => s + (x || 0), 0);
  return acc;
}, {});
const sumEval = (...blocks) => blocks.reduce((acc, b) => {
  for (const [k, v] of Object.entries(b.evalGames || {})) acc[k] = (acc[k] || 0) + (v || 0);
  acc.total = (acc.total || 0) + Object.values(b.evalGames || {}).reduce((s, x) => s + (x || 0), 0);
  return acc;
}, {});
const sumAb = (...blocks) => blocks.reduce((s, b) => s + (b.ablationGames || 0), 0);
const sumSamples = (blocks, kind) => blocks.reduce((acc, b) => {
  const src = b[kind] || {};
  for (const [k, v] of Object.entries(src)) acc[k] = (acc[k] || 0) + (v || 0);
  acc.total = (acc.total || 0) + Object.values(src).reduce((s, x) => s + (x || 0), 0);
  return acc;
}, {});

const trainingGamesTotal = sumTrain(v65Block, v66Block, v67Block);
const evalGamesTotal = sumEval(v65Block, v66Block, v67Block);
const ablationGamesTotal = sumAb(v65Block, v66Block, v67Block);
const decisionSamplesTotal = sumSamples([v65Block, v66Block, v67Block], 'decisionSamples');
const positionSamplesTotal = sumSamples([v65Block, v66Block, v67Block], 'positionSamples');
const valueSamplesTotal = sumSamples([v65Block, v66Block, v67Block], 'valueSamples');

const ledger = {
  generatedAt: new Date().toISOString(),
  sampleDefinition: {
    decisionSample: '每局 actions 数之和（每次选定一个合法任务）—— SoloStone 引擎口径',
    positionSample: '每局 turns 数之和（每个回合一个局面）—— SoloStone 引擎口径',
    valueSample: 'RL/专家训练器写入价值网络的局面样本（JS 训练器口径），与 SoloStone 样本分列不混算',
  },
  perVersion: { v65: v65Block, v66Fixed: v66Block, v67: v67Block },
  totals: {
    trainingGamesTotal: trainingGamesTotal.total,
    ablationGamesTotal,
    evalGamesTotal: evalGamesTotal.total,
    cumulativeGames: trainingGamesTotal.total + ablationGamesTotal + evalGamesTotal.total,
    decisionSamplesTotal: decisionSamplesTotal.total,
    positionSamplesTotal: positionSamplesTotal.total,
    valueSamplesTotal: valueSamplesTotal.total,
    breakdown: {
      training: trainingGamesTotal,
      eval: evalGamesTotal,
      decisionSamples: decisionSamplesTotal,
      positionSamples: positionSamplesTotal,
      valueSamples: valueSamplesTotal,
    },
  },
  notes: [
    '数字全部来自 training/ 下实际产物；缺失口径在对应字段置 null 并说明，未做估算编造。',
    '旧 v6.5 账本把消融 900,000 局并入总局数；本账本将 ablationGames 单列，cumulativeGames = training + ablation + eval 三类合计。',
  ],
};

// ---------- 报告结构化数据 ----------
const rlExpHistory = (v67Exp?.history || []).map((it) => ({
  iter: it.iter, isExpansion: it.iter >= 12, games: it.games, cumGames: it.cumGames, samples: it.samples, iterSamples: it.iterSamples,
  avgReturn: it.avgReturn, winrateVsQuick: it.winrateVsQuick, winrateVsPrev: it.winrateVsPrev,
  valueLoglossBefore: it.valueLoglossBefore, valueLoglossAfter: it.valueLoglossAfter,
  elapsedSec: it.elapsedSec, throughput: it.throughput, firstPlayerWinrate: it.firstPlayerWinrate,
}));

const report = {
  generatedAt: new Date().toISOString(),
  version: 'v6.7 → v6.8 RL 阶段报告（子任务 E：扩容训练 + 隐藏信息重评）',
  rlExpanded: {
    source: 'training/v67/rl-expanded/summary.json',
    resumedFrom: 'training/rl-fixed/state.json（iter=11, cumGames=10,107,273）',
    targetGames: num(v67Exp?.targetGames),
    iterations: num(v67Exp?.iterations),
    workers: num(v67Exp?.workers),
    elapsedSec: num(v67Exp?.elapsedSec),
    cumGames: num(v67Exp?.cumGames),
    cumSamples: num(v67Exp?.cumSamples),
    addedGames: v67ExpAddedGames,
    addedValueSamples: v67ExpAddedSamples,
    history: rlExpHistory,
  },
  rlFixedReference: {
    cumGames: num(v66?.cumGames), cumSamples: num(v66?.cumSamples), iterations: num(v66?.iterations),
    elapsedSec: num(v66?.elapsedSec), evalBase: v66?.evalBase || null,
    finalVsQuick: v66Eval?.finalVsQuick || null, finalVsInitial: v66Eval?.finalVsInitial || null,
  },
  solostoneHidden: {
    batchA: ssA ? { games: ssA.games, decisions: ssA.decisions, positionSamples: ssA.positionSamples, winner1: ssA.winner1, winner2: ssA.winner2, draw: ssA.draw, failures: ssA.failures, wallSeconds: ssA.wallSeconds, gamesPerSecond: ssA.gamesPerSecond, masked: ssA.masked } : null,
    batchExpanded: ssExp ? { games: ssExp.games, decisions: ssExp.decisions, positionSamples: ssExp.positionSamples, winner1: ssExp.winner1, winner2: ssExp.winner2, draw: ssExp.draw, failures: ssExp.failures, wallSeconds: ssExp.wallSeconds, gamesPerSecond: ssExp.gamesPerSecond, masked: ssExp.masked } : null,
  },
  intelEvaluation: intel ? {
    games: intel.games, final: intel.final, bySource: intel.bySource, gap: intel.gap,
  } : null,
  globalLocalAblation: ablation ? {
    meta: ablation.meta, conclusion: ablation.conclusion,
    results: ablation.results.map((r) => ({ name: r.name, lambda: r.lambda, depth: r.depth, rollouts: r.rollouts, games: r.games, winrate: r.winrate, ci95HalfWidth: r.ci95HalfWidth })),
  } : null,
  unseenHiddenEval: hiddenEval ? {
    pairs: hiddenEval.pairs, evalDecks: hiddenEval.evalDecks, matchups: hiddenEval.matchups, recommendation: hiddenEval.recommendation,
  } : null,
  ledger: {
    trainingGamesTotal: ledger.totals.trainingGamesTotal,
    ablationGamesTotal: ledger.totals.ablationGamesTotal,
    evalGamesTotal: ledger.totals.evalGamesTotal,
    cumulativeGames: ledger.totals.cumulativeGames,
    decisionSamplesTotal: ledger.totals.decisionSamplesTotal,
    positionSamplesTotal: ledger.totals.positionSamplesTotal,
    valueSamplesTotal: ledger.totals.valueSamplesTotal,
  },
  limitations: [
    '小样本置信区间：头对头评测每组 240 对（480 局）量级，95% Wald 半宽约 ±4.5pp；差值在 ±10pp 内不应过度解读。',
    '贪心 rollout：前瞻仅 1 步、候选 K=3，推演对手/己方中盘决策质量有限，胜率存在系统性偏差。',
    '推断 gap 口径：gapOracleBelief = oracle 全知推演胜率 − 公开后验推演胜率，是推断质量代理指标，不等同天梯真实胜率。',
    'SoloStone policy 仍为贪心（greedy），无信息集搜索/多世界线采样；其样本未逐决策驱动 JS 价值网。',
    'RL 价值网提升不显著：v6.6 修复版各轮 vs 上一代基本为 50.0%，扩容后未见统计显著的棋力跃迁（详见未见牌组重评）。',
    '特征不含对手手牌内容（隐藏信息协议），面对手牌 Combo/斩杀只能靠公开场面威胁估算。',
  ],
};

// ---------- 写文件 ----------
fs.writeFileSync(path.join(ROOT, 'training/training-ledger.json'), JSON.stringify(ledger, null, 2));
fs.writeFileSync(path.join(ROOT, 'training/v68-rl-report.json'), JSON.stringify(report, null, 2));

// ---------- Markdown ----------
const md = [];
const pct = (x) => (x == null ? '—' : (x * 100).toFixed(1) + '%');
md.push(`# KAMIDAI v6.7 → v6.8 RL 阶段报告`, '');
md.push(`- 生成时间：${report.generatedAt}`);
md.push(`- 口径：隐藏信息协议（特征不含对手手牌/牌库/奥秘身份）；确定性 seed；双向换边；1 步前瞻策略。`, '');

md.push(`## 1. 扩容训练概览`);
const rx = report.rlExpanded;
md.push(`| 指标 | v6.6 修复版（基线） | v6.7 扩容后 |`);
md.push(`|---|---:|---:|`);
md.push(`| 累计训练局数 | ${v66?.cumGames ?? '—'} | ${rx.cumGames ?? '—'} |`);
md.push(`| 累计价值样本 | ${v66?.cumSamples ?? '—'} | ${rx.cumSamples ?? '—'} |`);
md.push(`| 本轮新增局数 | — | ${rx.addedGames ?? '—'} |`);
md.push(`| 本轮新增价值样本 | — | ${rx.addedValueSamples ?? '—'} |`);
md.push(`| 迭代轮数 | ${v66?.iterations ?? '—'} | ${rx.iterations ?? '—'} |`);
md.push(`| 耗时（秒） | ${v66?.elapsedSec ?? '—'} | ${rx.elapsedSec ?? '—'} |`);
md.push('');

if (rlExpHistory.length) {
  md.push(`### 1.1 RL 各轮曲线（1–11 继承自 v6.6 修复版，12–13 为本任务扩容）`);
  md.push(`| 批次 | 轮次 | 本局数 | 累计局数 | 价值样本(池) | 新样本 | 平均回报 | vsQuick | vsPrev | logloss 前→后 | 耗时(s) | 局/秒 |`);
  md.push(`|:--:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|`);
  for (const it of rlExpHistory) {
    md.push(`| ${it.isExpansion ? '扩容' : 'v6.6'} | ${it.iter} | ${it.games} | ${it.cumGames} | ${it.samples} | ${it.iterSamples} | ${it.avgReturn} | ${pct(it.winrateVsQuick)} | ${it.winrateVsPrev == null ? '—' : pct(it.winrateVsPrev)} | ${it.valueLoglossBefore}→${it.valueLoglossAfter} | ${it.elapsedSec} | ${it.throughput} |`);
  }
  md.push('');
}

md.push(`## 2. SoloStone 隐藏信息对局扩容`);
md.push(`| 批次 | 局数 | 决策样本 | 局面样本 | 胜1 | 胜2 | 平 | 失败 | 墙钟(s) | 局/秒 | 掩码 |`);
md.push(`|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|:--:|`);
for (const [label, b] of [['A（子任务 A）', report.solostoneHidden.batchA], ['扩容（本任务）', report.solostoneHidden.batchExpanded]]) {
  if (!b) continue;
  md.push(`| ${label} | ${b.games} | ${b.decisions} | ${b.positionSamples} | ${b.winner1} | ${b.winner2} | ${b.draw} | ${b.failures} | ${b.wallSeconds} | ${b.gamesPerSecond} | ${b.masked ? '✓' : '✗'} |`);
}
md.push('');

if (report.intelEvaluation) {
  md.push(`## 3. v6.7 推理指标（牌组后验推断）`);
  const it = report.intelEvaluation;
  md.push(`评测局数：${it.games}；指标：Top-1 / Top-5 / 熵(bits) / 召回 / Jaccard。`);
  md.push('');
  md.push(`**混合样本（obs 80 + internal 40）：**`);
  md.push('');
  md.push(`| 揭示点 | Top-1 | Top-5 | 熵 | 召回 | Jaccard |`);
  md.push(`|---|---:|---:|---:|---:|---:|`);
  const bp = intel?.byPoint || {};
  for (const k of ['N=1', 'N=3', 'N=5', 'N=8', 'N=12', 'all']) {
    const r = bp[k]; if (!r) continue;
    md.push(`| ${k} | ${r.top1} | ${r.top5} | ${r.entropy} | ${r.recall} | ${r.jaccard} |`);
  }
  md.push('');
  const bi = intel?.bySource?.internal || {};
  if (Object.keys(bi).length) {
    md.push(`**internal 来源（40 局，牌库可匹配回测）：**`);
    md.push('');
    md.push(`| 揭示点 | Top-1 | Top-5 | 熵 | 召回 | Jaccard |`);
    md.push(`|---|---:|---:|---:|---:|---:|`);
    for (const k of ['N=1', 'N=3', 'N=5', 'N=8', 'N=12', 'all']) {
      const r = bi[k]; if (!r) continue;
      md.push(`| ${k} | ${r.top1} | ${r.top5} | ${r.entropy} | ${r.recall} | ${r.jaccard} |`);
    }
    md.push('');
  }
  md.push(`### 3.1 推断质量 gap（小样本贪心静态推演）`);
  const g = it.gap || {};
  md.push(`- 信念后验胜率 belief：${g.beliefWinrate ?? '—'}；oracle 全知胜率：${g.oracleWinrate ?? '—'}；随机先验胜率：${g.randomWinrate ?? '—'}`);
  md.push(`- gap（oracle − belief）：${g.gapOracleBelief ?? '—'}；推断价值（belief − random）：${g.inferenceValue ?? '—'}`);
  md.push(`- 注：oracle 为真实牌表对填上界；gap 为推断质量代理指标，不等同天梯真实胜率。`, '');
}

if (report.globalLocalAblation) {
  md.push(`## 4. 全局-局部融合消融（${report.globalLocalAblation.meta?.gamesPerConfig ?? '—'} 局/组）`);
  md.push(`| 配置 | λ | 深度 | rollouts | 局数 | 胜率 | 95% 半宽(pp) |`);
  md.push(`|---|---:|---:|---:|---:|---:|---:|`);
  for (const r of report.globalLocalAblation.results) {
    md.push(`| ${r.name} | ${r.lambda ?? '—'} | ${r.depth ?? '—'} | ${r.rollouts ?? '—'} | ${r.games} | ${pct(r.winrate)} | ${r.ci95HalfWidth != null ? (r.ci95HalfWidth * 100).toFixed(1) : '—'} |`);
  }
  md.push('');
  md.push(`结论：${report.globalLocalAblation.conclusion?.statement || '—'}`);
  md.push(`平衡说明：${report.globalLocalAblation.conclusion?.balanceNote || ''}`, '');
}

if (report.unseenHiddenEval) {
  md.push(`## 5. 未见牌组隐藏信息重评（${report.unseenHiddenEval.pairs} 对 / ${report.unseenHiddenEval.evalDecks} 套 holdout 牌组）`);
  md.push(`| 对局 | 局数 | 候选胜 | 基线胜 | 平 | 胜率 | 95%CI 下界 | 95%CI 上界 |`);
  md.push(`|---|---:|---:|---:|---:|---:|---:|---:|`);
  for (const [k, m] of Object.entries(report.unseenHiddenEval.matchups)) {
    md.push(`| ${k} | ${m.games} | ${m.candWins} | ${m.baseWins} | ${m.draws} | ${pct(m.winrate)} | ${m.ci95Lower} | ${m.ci95Upper} |`);
  }
  md.push('');
  const rec = report.unseenHiddenEval.recommendation || {};
  md.push(`### 5.1 是否替换 expert-weights.js`);
  md.push(`- 建议替换：**${rec.replaceExpertWeights ? '是' : '否，保留原 v6.5 专家权重'}**`);
  md.push(`- 判据：${rec.criterion || '—'}`);
  md.push(`- 实测：${JSON.stringify(rec.observed || {})}`);
  md.push(`- 理由：${rec.rationale || '—'}`);
  md.push(`- 注：本次仅评估，未修改 src/v5/expert-weights.js 或任何 src/ 文件。`, '');
} else {
  md.push(`## 5. 未见牌组隐藏信息重评`, '', `（产物 unseen-hidden-eval.json 暂缺，待评测完成后由本脚本复算。）`, '');
}

md.push(`## 6. 训练账本累计`);
md.push(`| 类别 | 局数 |`);
md.push(`|---|---:|`);
md.push(`| 训练局数（training） | ${ledger.totals.trainingGamesTotal ?? '—'} |`);
md.push(`| 消融实验局数（ablation） | ${ledger.totals.ablationGamesTotal ?? '—'} |`);
md.push(`| 评测局数（eval） | ${ledger.totals.evalGamesTotal ?? '—'} |`);
md.push(`| **累计局数（合计）** | **${ledger.totals.cumulativeGames ?? '—'}** |`);
md.push(`| 决策样本（SoloStone 口径） | ${ledger.totals.decisionSamplesTotal ?? '—'} |`);
md.push(`| 局面样本（SoloStone 口径） | ${ledger.totals.positionSamplesTotal ?? '—'} |`);
md.push(`| 价值样本（JS 训练器口径） | ${ledger.totals.valueSamplesTotal ?? '—'} |`);
md.push('');
md.push(`明细见 \`training/training-ledger.json\`。`, '');

md.push(`## 7. 局限`);
for (const l of report.limitations) md.push(`- ${l}`);
md.push('');

fs.writeFileSync(path.join(ROOT, 'training/v68-rl-report.md'), md.join('\n'));

console.log('[saved] training/training-ledger.json');
console.log('[saved] training/v68-rl-report.json');
console.log('[saved] training/v68-rl-report.md');
console.log(JSON.stringify(ledger.totals, null, 2));
