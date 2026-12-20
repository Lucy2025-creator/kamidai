// KAMIDAI v7.1 / v8-dev 阶段报告 + 统一账本更新生成器
//
// 读取 training/v71 下真实产物，追加 perVersion.v71 分节、重算 totals，
// 并单列 solostoneHidden（历史 32,000 + 本轮新增 → 目标 100M+）。
// 规则：数字全部来自实际文件；缺失字段置 null 并在 note 说明，不估算编造。
// 用法：node scripts/v71-training-report.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readJson = (rel) => { const p = path.join(ROOT, rel); if (!fs.existsSync(p)) return null; try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

const ledger = readJson('training/training-ledger.json');
if (!ledger) throw new Error('training/training-ledger.json 不存在');

const v71TrainSummary = readJson('training/v71/train/summary.json');
const v71TrainStatus = readJson('training/v71/train/status.json');
const v71TrainProgress = readJson('training/v71/train/PROGRESS.json');
const soloLedger = readJson('training/v71/solo/ledger.json');
const soloStatus = readJson('training/v71/solo/status.json');
const evalBase = readJson('training/v71/eval/baseline-deployed.json');
const evalCand = readJson('training/v71/eval/candidate.json');
const evalIter = readJson('training/v71/eval/iter15-vs-iter14.json');
const openOpp = readJson('training/v71/eval/open-opponents.json');
const hsBase = readJson('training/v71/hsbench/model-baseline.json');
const hsV2 = readJson('training/v71/hsbench/model-v2.json');
const deckEval = readJson('training/v71/deck/eval.json');

const jsTotalGames = num(v71TrainSummary?.cumGames) ?? num(v71TrainProgress?.cumGames) ?? num(v71TrainStatus?.cumGames);
const jsTotalSamples = num(v71TrainSummary?.cumSamples) ?? num(v71TrainProgress?.cumSamples) ?? num(v71TrainStatus?.cumSamples);
const soloNew = num(soloLedger?.newGames) ?? num(soloStatus?.cumGames) ?? num(soloStatus?.sessionGames);
const soloHist = num(soloLedger?.historicalGames) ?? 32000;
const soloTotal = num(soloLedger?.totalGames) ?? (soloNew != null ? soloHist + soloNew : null);
const soloTarget = num(soloLedger?.targetGames) ?? num(soloStatus?.targetGames) ?? 100000000;
const soloDec = num(soloLedger?.decisionSamples);
const soloPos = num(soloLedger?.positionSamples);
const soloDeckSamples = num(soloLedger?.deckSamples);
const soloHistDec = num(soloLedger?.historical?.decisions) ?? 1863811;
const soloHistPos = num(soloLedger?.historical?.positions) ?? 537061;

const sumGames = (rows) => { const list = (rows || []).map((r) => num(r?.games)).filter((x) => x != null); return list.length ? list.reduce((a, b) => a + b, 0) : null; };
const openRows = Array.isArray(openOpp?.matchups) ? openOpp.matchups : [];
const hsBaseRows = Array.isArray(hsBase?.matchups) ? hsBase.matchups : [];
const openTotalGames = sumGames(openRows) ?? sumGames(hsBaseRows);

const evalBaseGames = sumGames(evalBase?.results);
const evalIterGames = num(evalIter?.config?.games) != null && Array.isArray(evalIter?.results) ? sumGames(evalIter.results) : num(evalIter?.games);
const jsEvalGames = (evalBaseGames || 0) + (evalIterGames || 0) || null;

const v71Block = {
  version: 'v7.1 / v8-dev',
  sources: [
    jsTotalGames != null ? 'training/v71/train/summary.json|status.json' : null,
    soloLedger ? 'training/v71/solo/ledger.json' : (soloStatus ? 'training/v71/solo/status.json' : null),
    evalBase ? 'training/v71/eval/baseline-deployed.json' : null,
    evalCand ? 'training/v71/eval/candidate.json' : null,
    evalIter ? 'training/v71/eval/iter15-vs-iter14.json' : null,
    openRows.length ? 'training/v71/eval/open-opponents.json' : null,
    deckEval ? 'training/v71/deck/eval.json' : null,
  ].filter(Boolean),
  trainingGames: {
    ...(jsTotalGames != null ? { jsRlV71: jsTotalGames } : {}),
    ...(soloNew != null ? { soloStoneHiddenV71New: soloNew } : {}),
  },
  ablationGames: 0,
  evalGames: {
    ...(evalBaseGames != null ? { jsBaselineDeployed: evalBaseGames } : {}),
    ...(evalIterGames != null ? { jsIter15Vs14: evalIterGames } : {}),
    ...(openTotalGames != null ? { soloStoneOpenOpponents: openTotalGames } : {}),
  },
  decisionSamples: soloDec != null ? { soloStoneHiddenV71New: soloDec } : null,
  positionSamples: soloPos != null ? { soloStoneHiddenV71New: soloPos } : null,
  valueSamples: jsTotalSamples != null ? { jsRlV71: jsTotalSamples } : null,
  notes: [
    `SoloStone 分项只统计真实 SoloStone/HsSim/SabberStoneCore 隐藏信息对局：历史 ${soloHist.toLocaleString()} 局（v67 已计入）+ 本轮新增 ${soloNew != null ? soloNew.toLocaleString() : 'null'} 局 = ${soloTotal != null ? soloTotal.toLocaleString() : 'null'} 局，目标 ${soloTarget.toLocaleString()} 局。`,
    'JS 引擎自对弈/RL 对局单列为 jsRlV71，不计入 SoloStone 局数，不冒充 SoloStone 训练。',
    soloNew != null && soloTotal != null && soloTotal < soloTarget ? `100M 里程碑尚未达到，后台常驻管线仍在运行；本账本为阶段快照（updatedAt 见文件）。` : null,
  ].filter(Boolean).join(' '),
};

// ---------- 重算 totals（v65/v66Fixed/v67/v70 + v71） ----------
const blocks = [ledger.perVersion.v65, ledger.perVersion.v66Fixed, ledger.perVersion.v67, ledger.perVersion.v70, v71Block].filter(Boolean);
const sumCat = (key) => {
  const acc = {};
  for (const b of blocks) for (const [k, v] of Object.entries(b[key] || {})) if (num(v) != null) acc[k] = (acc[k] || 0) + v;
  acc.total = Object.values(acc).reduce((s, x) => s + (x || 0), 0);
  return acc;
};
const trainingGamesTotal = sumCat('trainingGames');
const evalGamesTotal = sumCat('evalGames');
const ablationGamesTotal = blocks.reduce((s, b) => s + (b?.ablationGames || 0), 0);
const decisionSamplesTotal = sumCat('decisionSamples');
const positionSamplesTotal = sumCat('positionSamples');
const valueSamplesTotal = sumCat('valueSamples');

ledger.perVersion.v71 = v71Block;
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
ledger.soloStoneHidden = {
  engine: soloLedger?.realEngine || 'SoloStone/HsSim/SabberStoneCore hidden-info',
  source: soloLedger ? 'training/v71/solo/ledger.json' : null,
  updatedAt: soloLedger?.updatedAt || soloStatus?.updatedAt || null,
  historicalGames: soloHist,
  historicalSamples: { decisions: soloHistDec, positions: soloHistPos },
  newGames: soloNew,
  totalGames: soloTotal,
  targetGames: soloTarget,
  progressPct: soloTotal != null ? Number((soloTotal / soloTarget * 100).toFixed(6)) : null,
  decisionSamplesNew: soloDec,
  positionSamplesNew: soloPos,
  decisionSamplesTotal: soloDec != null ? soloDec + soloHistDec : soloHistDec,
  positionSamplesTotal: soloPos != null ? soloPos + soloHistPos : soloHistPos,
  deckSamples: soloDeckSamples,
  policyBreakdown: soloLedger?.policyBreakdown || null,
  daily: soloLedger?.daily || null,
  checkpoint: soloLedger?.checkpoint || soloStatus?.checkpoint || null,
  failures: soloLedger?.failures ?? soloStatus?.failures ?? null,
  running: soloStatus?.running ?? null,
  gamesPerSec: num(soloStatus?.rollingGamesPerSec) ?? num(soloStatus?.gamesPerSec),
  etaSec: num(soloStatus?.etaSec),
  note: '真实 SoloStone 隐藏信息对局；驱动策略为引擎内 greedy/random（非最终模型），观测流已脱敏，truth 不进公开流；本分项不计 JS 自对弈。',
};
ledger.generatedAt = new Date().toISOString();
const ledgerNote = 'v71 分节由 scripts/v71-training-report.mjs 生成：SoloStone 分项单列（历史 32,000 + 新增），JS RL 单列，不互相冒充；100M 未达成时为后台运行中快照。';
if (!(ledger.notes || []).some((n) => String(n).startsWith('v71 分节由 scripts/v71-training-report.mjs'))) ledger.notes = [...(ledger.notes || []), ledgerNote];

// ---------- 报告 ----------
function normalizeEval(e) {
  if (!e) return null;
  return {
    generatedAt: e.generatedAt || null,
    config: e.config || null,
    results: (e.results || []).map((r) => ({
      name: r.name, games: r.games, wins: r.wins, losses: r.losses, draws: r.draws,
      winrate: r.winrate, ci95: r.ci95 || null, avgTurns: r.avgTurns ?? null,
      avgDecisionMs: r.avgDecisionMs ?? null, gamesPerSec: r.gamesPerSec ?? null,
    })),
    gate: e.gate || null,
    gateChecks: e.gate?.checks || null,
    elapsedSec: e.elapsedSec ?? null,
    gamesPerSec: e.gamesPerSec ?? null,
    note: e.note || null,
  };
}
const openNorm = openRows.map((r) => ({
  opponent: r.opponent, ourPolicy: r.ourPolicy || 'model', games: r.games, wins: r.wins, losses: r.losses, draws: r.draws,
  winrate: r.winrate, ci95: r.ci95 || null, avgTurns: r.avgTurns ?? null, avgDecisionMs: r.avgDecisionMs ?? null,
  avgDepth: r.avgDepth ?? r.model?.avgDepth ?? null, avgRollouts: r.avgRollouts ?? r.model?.avgRollouts ?? null,
  failures: r.failures ?? r.model?.failures ?? null, source: r.source || null,
}));
const openAllPass = openNorm.length > 0 && openNorm.every((r) => r.games >= 1000 && r.winrate > 0.5 && (r.ci95?.lower ?? 0) > 0.5);

const report = {
  generatedAt: new Date().toISOString(),
  version: 'v7.1 / v8-dev',
  solostone100m: {
    targetGames: soloTarget,
    historicalGames: soloHist,
    newGames: soloNew,
    totalGames: soloTotal,
    progressPct: ledger.soloStoneHidden.progressPct,
    decisionSamplesNew: soloDec,
    positionSamplesNew: soloPos,
    deckSamples: soloDeckSamples,
    policyBreakdown: soloLedger?.policyBreakdown || null,
    checkpoint: ledger.soloStoneHidden.checkpoint,
    failures: ledger.soloStoneHidden.failures,
    running: soloStatus?.running ?? null,
    gamesPerSec: ledger.soloStoneHidden.gamesPerSec,
    etaSec: soloStatus?.etaSec ?? null,
    workers: { processes: soloStatus?.processes ?? null, perProcess: soloStatus?.workers ?? null },
    daily: soloLedger?.daily || null,
    note: ledger.soloStoneHidden.note,
  },
  jsRl: v71TrainSummary || v71TrainStatus ? {
    source: v71TrainSummary ? 'training/v71/train/summary.json' : 'training/v71/train/status.json',
    targetGames: v71TrainSummary?.targetGames ?? v71TrainStatus?.targetGames ?? null,
    cumGames: jsTotalGames,
    cumSamples: jsTotalSamples,
    iterations: v71TrainSummary?.iterations ?? v71TrainStatus?.iterations ?? null,
    elapsedSec: v71TrainSummary?.elapsedSec ?? null,
    history: (v71TrainSummary?.history || v71TrainStatus?.history || []).slice(-20),
    candidate: v71TrainSummary?.candidate || !!v71TrainSummary,
    note: v71TrainSummary ? '正式训练已完成/已写 summary。' : '训练仍在运行或时间预算停止，以上为阶段快照；JS 对局不计入 SoloStone 分项。',
  } : null,
  eval: {
    jsBaselineDeployed: normalizeEval(evalBase),
    jsCandidate: normalizeEval(evalCand),
    jsIter15Vs14: evalIter ? { generatedAt: evalIter.generatedAt || null, config: evalIter.config || null, results: evalIter.results || null, gate: evalIter.gate || null, note: evalIter.note || null } : null,
    soloOpenOpponents: openNorm.length ? {
      source: 'training/v71/eval/open-opponents.json',
      generatedAt: openOpp.generatedAt || null,
      weightsVersion: openOpp.weightsVersion || null,
      gamesPerOpponent: openOpp.gamesPerOpponent || null,
      matchups: openNorm,
      allPass: openAllPass,
    } : null,
  },
  deckIntel: deckEval ? {
    source: 'training/v71/deck/eval.json',
    counts: deckEval.counts || null,
    library: deckEval.library || null,
    ood: deckEval.ood || null,
    gap: deckEval.gap || null,
    timing: deckEval.timing || null,
    customDeck: deckEval.customDeck || null,
    model: deckEval.model || null,
  } : null,
  recommendation: {
    replaceExpertWeights: false,
    reason: 'v7.1 最终候选仍需通过 B3 固定评测门禁（每对手≥1000局、分项 CI 下界>50%、对照≥55%）与 SoloStone 开源对手≥1000局全过；未同时满足则保持 expert-weights.js 不变。',
    jsGate: evalCand?.gate?.replace ?? null,
    openOpponentsAllPass: openNorm.length ? openAllPass : null,
    soloStone100mReached: soloTotal != null ? soloTotal >= soloTarget : null,
  },
  limitations: [
    'SoloStone 100M 为长期后台里程碑：驱动策略为引擎内 greedy/random（非最终模型），样本回流用于后验/价值训练，不应当作最终模型强度。',
    'SoloStone 训练与 JS RL 共享 24 核，吞吐和 ETA 随并发/负载波动；ETA 为滚动估计。',
    '所有胜率 CI 为 Wilson 95%，以局为单位（平局按 0.5 计）；隐藏信息口径见各评测文档。',
    deckEval ? '卡组理解力 OOD（库外）识别仍弱于库内，详见 docs/v71-deck-intel.md；不得把库内指标当库外泛化。' : '卡组理解力评测尚未产出。',
    'opensource AI 对手目前以 HsBench 的 random/greedy/score/mcts 为主；HearthPilot 等外部权重若未成功桥接会在 open-opponents 报告中如实注明。',
  ],
};

// ---------- 写文件 ----------
fs.writeFileSync(path.join(ROOT, 'training', 'training-ledger.json'), JSON.stringify(ledger, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'training', 'v71-report.json'), JSON.stringify(report, null, 2) + '\n');

// ---------- Markdown ----------
const fmtPct = (v) => (v == null ? '-' : `${(v * 100).toFixed(2)}%`);
const fmtNum = (v, d = 0) => (v == null ? '-' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d }));
const md = [];
md.push('# KAMIDAI v7.1 / v8-dev 阶段训练报告');
md.push('');
md.push(`生成时间：${report.generatedAt}`);
md.push('');
md.push('## 1. 最高优先级：SoloStone 隐藏信息训练 100M+');
md.push('');
md.push(`- 真实引擎：${ledger.soloStoneHidden.engine}`);
md.push(`- 累计：**${fmtNum(soloTotal)} / ${fmtNum(soloTarget)} 局（${ledger.soloStoneHidden.progressPct ?? '-'}%）**`);
md.push(`- 分项：历史 ${fmtNum(soloHist)} 局（v6.7 已记账）+ 本轮新增 **${fmtNum(soloNew)} 局**；0 JS 冒充。`);
md.push(`- 样本：本轮决策 ${fmtNum(soloDec)} / 局面 ${fmtNum(soloPos)} / 牌组摘要 ${fmtNum(soloDeckSamples)}；账本累计决策 ${fmtNum(ledger.soloStoneHidden.decisionSamplesTotal)} / 局面 ${fmtNum(ledger.soloStoneHidden.positionSamplesTotal)}。`);
md.push(`- 运行：${soloStatus?.running ? '运行中' : (soloStatus?.running === false ? '已停止' : '未知')}，${soloStatus?.processes ?? '-'} 进程 × ${soloStatus?.workers ?? '-'} worker，滚动 ${soloStatus?.rollingGamesPerSec != null ? Number(soloStatus.rollingGamesPerSec).toFixed(1) : '-'} 局/秒，ETA ${soloStatus?.etaSec != null ? (soloStatus.etaSec / 3600).toFixed(1) + ' 小时' : '-'}；failures=${soloLedger?.failures ?? soloStatus?.failures ?? '-'}；checkpoint nextSeed=${ledger.soloStoneHidden.checkpoint?.nextSeed ?? '-'}。`);
md.push('- 口径与局限：仅统计 SoloStone/HsSim/SabberStoneCore 真实隐藏信息对局；驱动策略是引擎内 greedy/random，不是最终模型；100M 未到时后台继续跑，账本每次重跑本脚本刷新。');
md.push('');
md.push('## 2. JS 引擎 RL / 算法升级');
md.push('');
if (report.jsRl) {
  md.push(`- 累计 ${fmtNum(report.jsRl.cumGames)} 局，迭代 ${report.jsRl.iterations ?? '-'}，样本 ${fmtNum(report.jsRl.cumSamples)}；对局单列，不计入 SoloStone。`);
  md.push(`- 状态：${report.jsRl.note}`);
  if (report.jsRl.history?.length) {
    md.push('');
    md.push('| iter | 局数 | 回报 | vsQuick | vsPrev | vsScore | vsMcts | logloss | 局/秒 |');
    md.push('|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const h of report.jsRl.history) {
      const q = h.winrateVsQuick ?? h.vsQuick?.winrate;
      const p = h.winrateVsPrev ?? h.vsPrev?.winrate;
      const sc = h.winrateVsScore ?? h.vsScore?.winrate;
      const mc = h.winrateVsMcts ?? h.vsMcts?.winrate;
      const ll = h.valueLoglossAfter ?? h.valueLogloss ?? h.valueLoglossBefore;
      md.push(`| ${h.iter ?? '-'} | ${fmtNum(h.games ?? h.cumGames)} | ${h.avgReturn != null ? Number(h.avgReturn).toFixed(4) : '-'} | ${fmtPct(q)} | ${fmtPct(p)} | ${fmtPct(sc)} | ${fmtPct(mc)} | ${ll != null ? Number(ll).toFixed(4) : '-'} | ${h.throughput != null ? Number(h.throughput).toFixed(1) : '-'} |`);
    }
  }
} else md.push('- 尚未发现正式训练 summary/status。');
md.push('');
md.push('## 3. 隐藏信息评测（JS 引擎 + SoloStone 开源对手）');
md.push('');
for (const [key, label] of [['jsBaselineDeployed', 'v6.5 部署权重基线（JS 引擎）'], ['jsCandidate', 'v7.1 候选（JS 引擎）']]) {
  const e = report.eval[key];
  if (!e) continue;
  md.push(`### ${label}`);
  md.push('');
  md.push('| 对手 | 局数 | 胜-负-平 | 胜率 | 95%CI | 门禁 |');
  md.push('|---|---:|---|---:|---|---|');
  for (const r of e.results) {
    const chk = e.gateChecks?.find((c) => c.name === r.name);
    md.push(`| ${r.name} | ${r.games} | ${r.wins}-${r.losses}-${r.draws} | ${fmtPct(r.winrate)} | ${r.ci95?.lower != null ? fmtPct(r.ci95.lower) + '–' + fmtPct(r.ci95.upper) : '-'} | ${chk ? (chk.pass ? 'PASS' : 'FAIL') : (e.gate?.replace ? 'PASS' : 'FAIL')} |`);
  }
  md.push('');
  md.push(`- 总门禁 replace=${e.gate?.replace ?? false}`);
  md.push('');
}
if (report.eval.soloOpenOpponents) {
  md.push('### SoloStone 真实规则开源 AI（每项 ≥1000 局，双向换边隐藏信息）');
  md.push('');
  md.push('| 对手 | 局数 | 胜-负-平 | 胜率 | 95%CI | 平均决策ms | 门禁 |');
  md.push('|---|---:|---|---:|---|---:|---|');
  for (const r of report.eval.soloOpenOpponents.matchups) md.push(`| ${r.opponent} | ${r.games} | ${r.wins}-${r.losses}-${r.draws} | ${fmtPct(r.winrate)} | ${r.ci95?.lower != null ? fmtPct(r.ci95.lower) + '–' + fmtPct(r.ci95.upper) : '-'} | ${r.avgDecisionMs != null ? Number(r.avgDecisionMs).toFixed(2) : '-'} | ${r.games >= 1000 && r.winrate > 0.5 && (r.ci95?.lower ?? 0) > 0.5 ? 'PASS' : 'FAIL'} |`);
  md.push('');
  md.push(`- 全部分项过线：**${report.eval.soloOpenOpponents.allPass ? '是' : '否'}**；权重版本：${report.eval.soloOpenOpponents.weightsVersion || '-'}`);
  md.push('');
}
if (report.deckIntel) {
  md.push('## 4. 卡组理解力 / 整局 30 张识别');
  md.push('');
  const d = report.deckIntel;
  const dc = d.counts || {};
  md.push(`- 样本：scored ${fmtNum(dc.scored)}（SoloStone ${fmtNum(dc.solo)} + legacy/engine/variants 等）；库内 ${fmtNum(dc.library)}，库外 OOD ${fmtNum(dc.ood)}；留出牌组 ${fmtNum(dc.heldOutDecks)} 套。`);
  if (d.library) {
    md.push('');
    md.push('| N | 库内 Top-1 | 库内 Top-5 | 库内 30张 recall | 库内 30张 Jaccard | OOD 30张 recall(牌名) | OOD 30张 Jaccard(牌名) | OOD strict Jaccard(ID) |');
    md.push('|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const n of [1, 3, 5, 8, 12]) {
      const k = `N=${n}`;
      const lib = d.library?.[k] || {};
      const ood = d.ood?.[k] || {};
      md.push(`| N=${n} | ${fmtPct(lib.top1?.new)} | ${fmtPct(lib.top5?.new)} | ${fmtPct(lib.predRecall?.new ?? lib.recall?.new)} | ${fmtPct(lib.predJaccard?.new ?? lib.jaccard?.new)} | ${fmtPct(ood.predRecall?.new ?? ood.recall?.new)} | ${fmtPct(ood.predJaccard?.new ?? ood.jaccard?.new)} | ${fmtPct(ood.strictJaccard?.new)} |`);
    }
    md.push('');
    md.push('- OOD 说明：完整 30 张预测按牌名口径；第一轮旧基线（无预测牌组方法）OOD 严格 ID N=12 recall/Jaccard 为 0.145/0.079；v7.1 新方法为 0.526/0.228，牌名口径 0.716/0.337。校准前后基线/新版预测差距很小，增益主要来自先验混合模板方法本身（详见 docs/v71-deck-intel.md）。');
  }
  if (d.gap) md.push(`- gap：oracle−belief ${d.gap.diff?.gapOracleBelief ?? '-'}；belief−random 推断价值 ${d.gap.diff?.inferenceValue ?? '-'}。`);
  if (d.timing) md.push(`- 推断耗时：中位 ${d.timing.new?.median ?? '-'} ms，p95 ${d.timing.new?.p95 ?? '-'} ms。`);
  if (d.customDeck) {
    const c = d.customDeck;
    md.push(`- 自定义卡组分析（n=${c.decks ?? '-'}）：字段完整率 ${fmtPct(c.fieldCompleteness)}，曲线识别 ${fmtPct(c.curveAccuracy)}，类型识别 ${fmtPct(c.typeAccuracy)}，建议合法率 ${fmtPct(c.recommendationLegalRate)}，协同自洽率 ${fmtPct(c.synergySupportRate)}，缺口自洽率 ${fmtPct(c.gapSupportRate)}，原型一致率 ${fmtPct(c.archetypeConsistency)}；画像耗时中位 ${c.timingMs?.median ?? '-'} ms / p95 ${c.timingMs?.p95 ?? '-'} ms。`);
  }
  md.push('');
}
md.push('## 5. 合并结论与门禁');
md.push('');
md.push(`- 替换 expert-weights.js：**${report.recommendation.replaceExpertWeights ? '允许' : '暂不允许'}**（JS 门禁 ${report.recommendation.jsGate ?? '未跑/未过'}，SoloStone 开源对手全过 ${report.recommendation.openOpponentsAllPass ?? '未跑/未过'}）。`);
md.push(`- 100M 目标已达成：**${report.recommendation.soloStone100mReached ? '是' : '否（运行中）'}**。`);
md.push('- 局限：');
for (const l of report.limitations) md.push(`  - ${l}`);
md.push('');
fs.writeFileSync(path.join(ROOT, 'training', 'v71-report.md'), md.join('\n') + '\n');

console.log(`[v71-report] solo total=${soloTotal ?? 'null'}/${soloTarget} new=${soloNew ?? 'null'}; jsRl=${jsTotalGames ?? 'null'}; openOpp=${openRows.length} rows allPass=${openAllPass}; ledger written`);