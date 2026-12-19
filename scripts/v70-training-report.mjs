// KAMIDAI v7.0 阶段报告 + 统一账本更新生成器
//
// 在既有 training/training-ledger.json 基础上追加 v70 分节、重算 totals，
// 并产出 training/v70-rl-report.json / .md。所有数字来自 training/ 下实际产物；
// 缺失口径置 null 并说明，不编造。
// 用法：node scripts/v70-training-report.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readJson = (rel) => { const p = path.join(ROOT, rel); if (!fs.existsSync(p)) return null; return JSON.parse(fs.readFileSync(p, 'utf8')); };
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

// ---------- 读取产物 ----------
const ledger = readJson('training/training-ledger.json');
const v70Exp = readJson('training/v70/rl-expanded/summary.json');
const v67Exp = readJson('training/v67/rl-expanded/summary.json');
const v70Eval = readJson('training/v70/unseen-hidden-eval.json');
const ssModel = readJson('training/v70/ss-model-stats.json');
const externalBench = readJson('training/v70/external-bench.json');
const intel = readJson('training/v67/intel-eval.json');
const ablation = readJson('training/v67/global-local-ablation.json');

if (!ledger) throw new Error('training/training-ledger.json 不存在，无法追加 v70 分节');

// ---------- v70 分节 ----------
const v70AddedGames = v70Exp && v67Exp ? Math.max(0, (v70Exp.cumGames || 0) - (v67Exp.cumGames || 0)) : null;
const v70AddedSamples = v70Exp && v67Exp ? Math.max(0, (v70Exp.cumSamples || 0) - (v67Exp.cumSamples || 0)) : null;
const v70EvalGames = v70Eval?.matchups ? Object.values(v70Eval.matchups).reduce((s, m) => s + (m.games || 0), 0) : null;

// 归一化外部开源 AI 对手池评测（schema 由并行子智能体产出，兼容 matchups / results / opponents 三种常见结构）
function normalizeExternalBench(bench) {
  if (!bench) return { available: false, rows: [], totalGames: null, note: '未发现 training/v70/external-bench.json；外部对手池（random/greedy/Score/MCTS/开源 AI）评测待主控合并。' };
  const rows = [];
  const push = (name, r) => {
    if (!r) return;
    const games = num(r.games ?? r.totalGames);
    const ci = r.ci95 ?? {};
    rows.push({
      opponent: name,
      games,
      candWins: num(r.candWins ?? r.wins ?? r.candidateWins),
      baseWins: num(r.baseWins ?? r.losses ?? r.opponentWins),
      draws: num(r.draws),
      winrate: num(r.winrate ?? r.winRate),
      ci95Lower: num(r.ci95Lower ?? r.ciLower ?? ci.lower),
      ci95Upper: num(r.ci95Upper ?? r.ciUpper ?? ci.upper),
      policy: r.policy ?? r.type ?? r.kind ?? null,
    });
  };
  if (bench.matchups && typeof bench.matchups === 'object') for (const [k, v] of Object.entries(bench.matchups)) push(k, v);
  if (Array.isArray(bench.results)) for (const r of bench.results) push(r.opponent ?? r.name ?? r.policy ?? `opp-${rows.length}`, r);
  if (Array.isArray(bench.opponents)) for (const r of bench.opponents) push(r.opponent ?? r.name ?? r.policy ?? `opp-${rows.length}`, r);
  const totalGames = rows.reduce((s, r) => s + (r.games || 0), 0) || null;
  return { available: true, rows, totalGames, source: 'training/v70/external-bench.json', note: bench.note || null };
}
const ext = normalizeExternalBench(externalBench);
ext.ourModel = externalBench?.ourModel || null;
ext.jsTraining = externalBench?.jsTraining || null;
ext.limitations = externalBench?.limitations || null;

// C# SoloStone 策略基线（model 策略未接入，仅 policy 互搏参照）
const extCsharpRaw = readJson('training/v70/external-bench-csharp.json');
const extCsharp = { available: !!extCsharpRaw, rows: [], modelPolicyAvailable: extCsharpRaw?.modelPolicy?.available ?? false, note: extCsharpRaw?.modelPolicy?.note || null };
if (extCsharpRaw?.benches) {
  for (const b of extCsharpRaw.benches) {
    extCsharp.rows.push({
      opponent: `${b.ourPolicy} vs ${b.opponent}`,
      games: num(b.games), candWins: num(b.wins), baseWins: num(b.losses), draws: num(b.draws),
      winrate: num(b.winrate), ci95Lower: b.ci95?.lower != null ? num(b.ci95.lower) : null, ci95Upper: b.ci95?.upper != null ? num(b.ci95.upper) : null,
      policy: b.ourPolicy,
    });
  }
}
extCsharp.totalGames = extCsharp.rows.reduce((s, r) => s + (r.games || 0), 0) || null;

const jsTrain = externalBench?.jsTraining;
const v70Block = {
  version: 'v7.0',
  sources: [
    'training/v70/rl-expanded/summary.json',
    'training/v70/unseen-hidden-eval.json',
    ssModel ? 'training/v70/ss-model-stats.json' : null,
    ext.available ? 'training/v70/external-bench.json' : null,
  ].filter(Boolean),
  trainingGames: {
    rlExpanded: v70AddedGames,
    ...(ssModel?.games != null ? { solostoneModelPolicy: num(ssModel.games) } : {}),
    ...(jsTrain?.performed ? { jsSparringPostTrain: num(jsTrain.episodes) } : {}),
  },
  ablationGames: 0,
  evalGames: {
    hiddenUnseenHeadToHead: v70EvalGames,
    ...(ext.totalGames != null ? { externalBenchmark: ext.totalGames } : {}),
    ...(extCsharp.totalGames != null ? { externalBenchmarkCsharpBaseline: extCsharp.totalGames } : {}),
  },
  decisionSamples: ssModel?.decisions != null ? { solostoneModelPolicy: num(ssModel.decisions) } : null,
  positionSamples: ssModel?.positionSamples != null ? { solostoneModelPolicy: num(ssModel.positionSamples) } : null,
  valueSamples: {
    rlExpanded: v70AddedSamples,
    ...(jsTrain?.samples != null ? { jsSparringPostTrain: num(jsTrain.samples) } : {}),
  },
  notes: [
    ssModel
      ? 'SoloStone 模型策略推流统计来自 ss-model-stats.json；口径以该文件为准。'
      : '未发现 training/v70/ss-model-stats.json：SoloStone 隐藏信息对局仍为 v6.7 的 32,000 局 greedy（已计入 v67 分节），本批无模型策略新增局数。',
    jsTrain?.performed
      ? `JS 陪练混合微调 ${jsTrain.episodes} episodes / ${jsTrain.epochs} epochs / ${jsTrain.samples} 样本；样本量小、陪练池偏弱，delta 不构成统计显著结论（见 external-bench.json jsTraining.note）。`
      : '外部对手池评测见 external-bench.json；JS 侧未做陪练微调。',
  ].join(' '),
};

// ---------- 重算 totals ----------
const blocks = [ledger.perVersion.v65, ledger.perVersion.v66Fixed, ledger.perVersion.v67, v70Block];
const sumCat = (blocks, key) => {
  const acc = {};
  for (const b of blocks) {
    if (!b) continue;
    for (const [k, v] of Object.entries(b[key] || {})) acc[k] = (acc[k] || 0) + (v || 0);
  }
  acc.total = Object.values(acc).reduce((s, x) => s + (x || 0), 0);
  return acc;
};
const sumAb = (blocks) => blocks.reduce((s, b) => s + (b?.ablationGames || 0), 0);
const sumSamples = (blocks, key) => {
  const acc = {};
  for (const b of blocks) {
    const src = b?.[key] || {};
    for (const [k, v] of Object.entries(src)) acc[k] = (acc[k] || 0) + (v || 0);
  }
  acc.total = Object.values(acc).reduce((s, x) => s + (x || 0), 0);
  return acc;
};

const trainingGamesTotal = sumCat(blocks, 'trainingGames');
const evalGamesTotal = sumCat(blocks, 'evalGames');
const ablationGamesTotal = sumAb(blocks);
const decisionSamplesTotal = sumSamples(blocks, 'decisionSamples');
const positionSamplesTotal = sumSamples(blocks, 'positionSamples');
const valueSamplesTotal = sumSamples(blocks, 'valueSamples');

ledger.perVersion.v70 = v70Block;
ledger.totals = {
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
};
ledger.generatedAt = new Date().toISOString();
ledger.notes = [
  ...(ledger.notes || []),
  'v70 分节由 scripts/v70-training-report.mjs 追加；SoloStone 模型策略局数仅在 ss-model-stats.json 存在时计入。',
];

// ---------- 报告结构化数据 ----------
const rlHistory = (v70Exp?.history || []).filter((it) => it.iter >= 14).map((it) => ({
  iter: it.iter, games: it.games, cumGames: it.cumGames, samples: it.samples, iterSamples: it.iterSamples,
  avgReturn: it.avgReturn, winrateVsQuick: it.winrateVsQuick, winrateVsPrev: it.winrateVsPrev,
  valueLoglossBefore: it.valueLoglossBefore, valueLoglossAfter: it.valueLoglossAfter,
  elapsedSec: it.elapsedSec, throughput: it.throughput, firstPlayerWinrate: it.firstPlayerWinrate,
}));

const report = {
  generatedAt: new Date().toISOString(),
  version: 'v7.0 RL 阶段报告（续跑扩容 + 隐藏信息重评）',
  rlExpanded: {
    source: 'training/v70/rl-expanded/summary.json',
    resumedFrom: 'training/v67/rl-expanded/state.json（iter=13, cumGames=12,147,273）',
    targetGames: num(v70Exp?.targetGames),
    iterations: num(v70Exp?.iterations),
    workers: num(v70Exp?.workers),
    elapsedSec: num(v70Exp?.elapsedSec),
    cumGames: num(v70Exp?.cumGames),
    cumSamples: num(v70Exp?.cumSamples),
    addedGames: v70AddedGames,
    addedValueSamples: v70AddedSamples,
    history: rlHistory,
  },
  deckPool: {
    note: '训练/评测牌池仅保留炉石原版 11 职业（warrior,mage,paladin,hunter,druid,rogue,shaman,warlock,priest,demonhunter,deathknight）；本批过滤掉 5 套自创职业 starter：blade、shrine、oni、onmyo、shinobi。',
    dropped: ['blade', 'shrine', 'oni', 'onmyo', 'shinobi'],
    retainedDecks: 199,
  },
  solostoneModel: ssModel ? {
    games: num(ssModel.games), decisions: num(ssModel.decisions), positionSamples: num(ssModel.positionSamples),
    wallSeconds: num(ssModel.wallSeconds ?? ssModel.elapsedSec), gamesPerSecond: num(ssModel.gamesPerSecond),
    masked: ssModel.masked, source: 'training/v70/ss-model-stats.json',
  } : { available: false, note: '未发现 ss-model-stats.json；SoloStone 隐藏信息训练仍为 v6.7 greedy 32,000 局。' },
  externalBench: ext,
  externalBenchCsharp: extCsharp,
  jsTraining: jsTrain?.performed ? {
    episodes: num(jsTrain.episodes), epochs: num(jsTrain.epochs), lr: num(jsTrain.lr), samples: num(jsTrain.samples),
    baselineWinrate: jsTrain.baselineWinrate ?? null,
    candidateWinrate: jsTrain.candidateWinrate ?? null,
    delta: jsTrain.delta ?? null,
    note: jsTrain.note,
  } : null,
  unseenHiddenEval: v70Eval ? {
    pairs: v70Eval.pairs, evalDecks: v70Eval.evalDecks, matchups: v70Eval.matchups, recommendation: v70Eval.recommendation,
  } : null,
  priorIntelReference: intel ? {
    source: 'training/v67/intel-eval.json', final: intel.final, gap: intel.gap,
    note: 'v6.7 推断指标沿用，未在本批重跑。',
  } : null,
  recommendation: (() => {
    const local = v70Eval?.recommendation || null;
    const localPass = !!local?.replaceExpertWeights;
    // 外部对手池判据：文件缺失 → pending，不提前下替换结论；文件存在时由主控按分项 CI 合并判定。
    let externalPass = null, status;
    if (!ext.available) {
      status = 'pending-external-bench';
    } else {
      const minGames = ext.rows.every((r) => (r.games || 0) >= 200);
      const allAbove = ext.rows.length > 0 && ext.rows.every((r) => (r.winrate ?? 0) >= 0.55 && (r.ci95Lower ?? 0) > 0.50);
      externalPass = minGames && allAbove;
      status = externalPass ? 'external-pass' : 'external-below-threshold';
    }
    const replace = localPass && externalPass === true;
    return {
      replaceExpertWeights: replace,
      status,
      localEval: local,
      externalBenchAvailable: ext.available,
      externalPass,
      criterion: '同时满足：① 隐藏信息未见牌组对当前部署 expert-weights 胜率 ≥55% 且 95%CI 下界 >50%；② 外部开源 AI 对手池（random/greedy/Score/MCTS 等）每对手 ≥200 局且分项 CI 通过。',
      rationale: replace
        ? '本地与外部对手池均通过判据，可由主控替换 expert-weights.js。'
        : ext.available
          ? '外部对手池评测未全部达到判据，保留当前专家权重。'
          : '外部对手池评测（external-bench.json）尚未产出；本地未提前写死替换结论，expert-weights.js 保持不变，待主控合并外部评测后确认去留。',
    };
  })(),
  ledger: ledger.totals,
  limitations: [
    '小样本置信区间：头对头每组 240 对（480 局）量级，95% Wald 半宽约 ±4.5pp；差值 ±10pp 内不应过度解读。',
    '贪心 rollout：前瞻仅 1 步、候选 K=3，中盘决策推演质量有限，胜率存在系统性偏差。',
    '推断 gap 口径：gapOracleBelief = oracle 全知推演胜率 − 公开后验推演胜率，是推断质量代理指标，不等同天梯真实胜率。',
    'SoloStone policy 若仍为 greedy 则无信息集搜索/多世界线采样；样本未逐决策驱动 JS 价值网。',
    'RL 价值网存在平台期：v6.6/v6.7 各轮 vs 上一代基本 50.0%，扩容后未见统计显著棋力跃迁时不应伪造提升。',
    '特征不含对手手牌内容（隐藏信息协议），面对手牌 Combo/斩杀只能靠公开场面威胁估算。',
    '外部开源 AI（Score/MCTS/开源 bot）陪练对局尚未混入本批 RL 主循环；当前对手池仅为 quick/greedy 与本地模型互搏，下一步需在外部评测产出后做对抗微调并复测。',
  ],
};

// ---------- 写文件 ----------
fs.writeFileSync(path.join(ROOT, 'training/training-ledger.json'), JSON.stringify(ledger, null, 2));
fs.writeFileSync(path.join(ROOT, 'training/v70-rl-report.json'), JSON.stringify(report, null, 2));

// ---------- Markdown ----------
const pct = (x) => (x == null ? '—' : (x * 100).toFixed(1) + '%');
const md = [];
md.push(`# KAMIDAI v7.0 RL 阶段报告`, '');
md.push(`- 生成时间：${report.generatedAt}`);
md.push(`- 口径：隐藏信息协议（特征不含对手手牌/牌库/奥秘身份）；确定性 seed；双向换边；1 步前瞻策略；牌池仅原版 11 职业。`, '');

md.push(`## 1. 扩容训练概览`);
md.push(`| 指标 | v6.7 基线 | v7.0 续跑后 |`);
md.push(`|---|---:|---:|`);
md.push(`| 累计训练局数 | ${v67Exp?.cumGames ?? '—'} | ${report.rlExpanded.cumGames ?? '—'} |`);
md.push(`| 累计价值样本 | ${v67Exp?.cumSamples ?? '—'} | ${report.rlExpanded.cumSamples ?? '—'} |`);
md.push(`| 本轮新增局数 | — | ${report.rlExpanded.addedGames ?? '—'} |`);
md.push(`| 本轮新增价值样本 | — | ${report.rlExpanded.addedValueSamples ?? '—'} |`);
md.push(`| 迭代轮数 | ${v67Exp?.iterations ?? '—'} | ${report.rlExpanded.iterations ?? '—'} |`);
md.push(`| 耗时（秒，含基线） | ${v67Exp?.elapsedSec ?? '—'} | ${report.rlExpanded.elapsedSec ?? '—'} |`);
md.push('');

if (rlHistory.length) {
  md.push(`### 1.1 RL 续跑逐轮曲线（iter 14–15）`);
  md.push(`| 轮次 | 本局数 | 累计局数 | 价值样本(池) | 新样本 | 平均回报 | vsQuick | vsPrev | logloss 前→后 | 耗时(s) | 局/秒 |`);
  md.push(`|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|`);
  for (const it of rlHistory) {
    md.push(`| ${it.iter} | ${it.games} | ${it.cumGames} | ${it.samples} | ${it.iterSamples} | ${it.avgReturn} | ${pct(it.winrateVsQuick)} | ${it.winrateVsPrev == null ? '—' : pct(it.winrateVsPrev)} | ${it.valueLoglossBefore}→${it.valueLoglossAfter} | ${it.elapsedSec} | ${it.throughput} |`);
  }
  md.push('');
}

md.push(`## 2. 牌池职业清理`);
md.push(report.deckPool.note);
md.push('');

if (report.solostoneModel.available) {
  const s = report.solostoneModel;
  md.push(`## 3. SoloStone 模型策略对局`);
  md.push(`| 局数 | 决策样本 | 局面样本 | 墙钟(s) | 局/秒 | 掩码 |`);
  md.push(`|---:|---:|---:|---:|---:|:--:|`);
  md.push(`| ${s.games} | ${s.decisions} | ${s.positionSamples} | ${s.wallSeconds ?? '—'} | ${s.gamesPerSecond ?? '—'} | ${s.masked ? '✓' : '✗'} |`);
  md.push('');
} else {
  md.push(`## 3. SoloStone 模型策略对局`);
  md.push(`- ${report.solostoneModel.note}`);
  md.push('');
}

md.push(`## 4. 外部开源 AI 对手池评测`);
if (report.externalBench.available) {
  if (report.externalBench.ourModel) {
    md.push(`- 评测所用我方模型：${report.externalBench.ourModel.source}（iter ${report.externalBench.ourModel.iterations}，cumGames ${report.externalBench.ourModel.cumGames}）；${report.externalBench.ourModel.note || ''}`);
  }
  md.push(`| 对手 | 策略 | 局数 | 候选胜 | 对手胜 | 平 | 胜率 | 95%CI 下界 | 95%CI 上界 |`);
  md.push(`|---|---|---:|---:|---:|---:|---:|---:|---:|`);
  for (const r of report.externalBench.rows) {
    md.push(`| ${r.opponent} | ${r.policy ?? '—'} | ${r.games ?? '—'} | ${r.candWins ?? '—'} | ${r.baseWins ?? '—'} | ${r.draws ?? '—'} | ${pct(r.winrate)} | ${r.ci95Lower ?? '—'} | ${r.ci95Upper ?? '—'} |`);
  }
} else {
  md.push(`- ${report.externalBench.note}`);
}
if (report.jsTraining) {
  const j = report.jsTraining;
  md.push('');
  md.push(`**JS 陪练混合微调**：${j.episodes} episodes / ${j.epochs} epochs / lr ${j.lr} / ${j.samples} 样本。`);
  md.push('');
  md.push(`| 对手 | 基线胜率 | 候选胜率 | Δ |`);
  md.push(`|---|---:|---:|---:|`);
  for (const k of Object.keys(j.baselineWinrate || {})) {
    md.push(`| ${k} | ${pct(j.baselineWinrate[k])} | ${pct(j.candidateWinrate?.[k])} | ${(j.delta?.[k] ?? 0).toFixed(4)} |`);
  }
  md.push('');
  md.push(`- 注：${j.note}`);
}
if (report.externalBenchCsharp.available) {
  md.push('');
  md.push(`**C# SoloStone 策略基线（我方 model 策略未接入，仅 policy 互搏参照）**`);
  md.push('');
  md.push(`| 对局 | 策略 | 局数 | 胜 | 负 | 胜率 | 95%CI 下界 | 95%CI 上界 |`);
  md.push(`|---|---|---:|---:|---:|---:|---:|---:|`);
  for (const r of report.externalBenchCsharp.rows) {
    md.push(`| ${r.opponent} | ${r.policy ?? '—'} | ${r.games} | ${r.candWins} | ${r.baseWins} | ${pct(r.winrate)} | ${r.ci95Lower ?? '—'} | ${r.ci95Upper ?? '—'} |`);
  }
  if (report.externalBenchCsharp.note) md.push(`- ${report.externalBenchCsharp.note}`);
}
md.push('');

if (report.unseenHiddenEval) {
  md.push(`## 5. 未见牌组隐藏信息重评（${report.unseenHiddenEval.pairs} 对 / ${report.unseenHiddenEval.evalDecks} 套 holdout 牌组）`);
  md.push(`| 对局 | 局数 | 候选胜 | 基线胜 | 平 | 胜率 | 95%CI 下界 | 95%CI 上界 |`);
  md.push(`|---|---:|---:|---:|---:|---:|---:|---:|`);
  for (const [k, m] of Object.entries(report.unseenHiddenEval.matchups)) {
    md.push(`| ${k} | ${m.games} | ${m.candWins} | ${m.baseWins} | ${m.draws} | ${pct(m.winrate)} | ${m.ci95Lower} | ${m.ci95Upper} |`);
  }
  md.push('');
  const rec = report.recommendation;
  md.push(`### 5.1 是否替换 expert-weights.js（本地 + 外部对手池综合判定）`);
  md.push(`- 综合建议替换：**${rec.replaceExpertWeights ? '是' : '否，保留当前专家权重'}**`);
  md.push(`- 状态：\`${rec.status}\`；本地评测通过：${rec.localEval?.replaceExpertWeights === true ? '是' : '否'}；外部对手池通过：${rec.externalBenchAvailable ? (rec.externalPass === true ? '是' : '否') : '待评测'}`);
  md.push(`- 判据：${rec.criterion}`);
  md.push(`- 理由：${rec.rationale}`);
  md.push(`- 注：未修改 src/v5/expert-weights.js 或任何 src/ 文件；最终权重去留由主控合并外部评测后确认。`, '');
} else {
  md.push(`## 5. 未见牌组隐藏信息重评`, '', `（产物 unseen-hidden-eval.json 暂缺。）`, '');
}

if (report.priorIntelReference) {
  const it = report.priorIntelReference;
  md.push(`## 6. v6.7 推断指标（沿用，未重跑）`);
  md.push(`- 最终口径：Top-1 ${it.final?.top1} / Top-5 ${it.final?.top5} / 熵 ${it.final?.entropy} / 召回 ${it.final?.recall} / Jaccard ${it.final?.jaccard}`);
  md.push(`- gap：oracle−belief ${it.gap?.gapOracleBelief}；推断价值 belief−random ${it.gap?.inferenceValue}`);
  md.push('');
}

md.push(`## 7. 训练账本累计`);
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

md.push(`## 8. 局限与下一步`);
for (const l of report.limitations) md.push(`- ${l}`);
for (const l of (report.externalBench?.limitations || [])) md.push(`- 外部评测：${l}`);
md.push('');

fs.writeFileSync(path.join(ROOT, 'training/v70-rl-report.md'), md.join('\n'));

console.log('[saved] training/training-ledger.json');
console.log('[saved] training/v70-rl-report.json');
console.log('[saved] training/v70-rl-report.md');
console.log(JSON.stringify(ledger.totals, null, 2));
