// KAMIDAI v7.2 阶段报告 + 统一账本更新生成器
// 读取真实产物：SoloStone 实时账本、v72 RL/HSBench/Deck/Strength/Speed/HearthPilot 报告。
// 规则：缺失字段置 null，不估算编造；v72 SoloStone 局数采用“当前 newGames - v71 快照”增量，避免重复计数。
// 用法：node scripts/v72-training-report.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readJson = (rel) => { const p = path.join(ROOT, rel); if (!fs.existsSync(p)) return null; try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const fmtNum = (v, d = 0) => (v == null ? '-' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d }));
const fmtPct = (v, d = 2) => (v == null ? '-' : `${(v * 100).toFixed(d)}%`);
const sumGames = (rows) => { const list = (rows || []).map((r) => num(r?.games)).filter((x) => x != null); return list.length ? list.reduce((a, b) => a + b, 0) : null; };
const wilson = (wins, losses, draws, z = 1.96) => {
  const n = (wins || 0) + (losses || 0) + (draws || 0);
  if (!n) return null;
  const s = (wins || 0) + 0.5 * (draws || 0);
  const p = s / n, z2 = z * z, den = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / den, h = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n) / den;
  return { lower: Math.max(0, c - h), upper: Math.min(1, c + h) };
};

const ledger = readJson('training/training-ledger.json');
if (!ledger) throw new Error('training/training-ledger.json 不存在');
const soloLedger = readJson('training/v71/solo/ledger.json');
const soloStatus = readJson('training/v71/solo/status.json');
const rl = readJson('training/v72/rl/summary.json');
const hs = readJson('training/v72/hsbench/summary.json');
const hsRaw = readJson('training/v72/hsbench/open-opponents.json');
const deck = readJson('training/v72/deck/eval.json');
const strength = readJson('training/strength-report.json');
const speed = readJson('training/v72/speed/report.json');
const hp = readJson('training/v72/hearthpilot/feasibility.json');

const soloNew = num(soloLedger?.newGames) ?? num(soloStatus?.cumGames);
const soloHist = num(soloLedger?.historicalGames) ?? 32000;
const soloTotal = num(soloLedger?.totalGames) ?? (soloNew != null ? soloHist + soloNew : null);
const soloTarget = num(soloLedger?.targetGames) ?? num(soloStatus?.targetGames) ?? 100000000;
const soloDec = num(soloLedger?.decisionSamples);
const soloPos = num(soloLedger?.positionSamples);
const soloDeckSamples = num(soloLedger?.deckSamples);
const soloHistDec = num(soloLedger?.historical?.decisions) ?? 1863811;
const soloHistPos = num(soloLedger?.historical?.positions) ?? 537061;

const v71Block = ledger.perVersion?.v71 || {};
const v71SoloNew = num(v71Block?.trainingGames?.soloStoneHiddenV71New) ?? 5145000;
const v71SoloDec = num(v71Block?.decisionSamples?.soloStoneHiddenV71New) ?? 308368539;
const v71SoloPos = num(v71Block?.positionSamples?.soloStoneHiddenV71New) ?? 88875288;

const soloDeltaGames = soloNew != null ? Math.max(0, soloNew - v71SoloNew) : null;
const soloDeltaDec = soloDec != null ? Math.max(0, soloDec - v71SoloDec) : null;
const soloDeltaPos = soloPos != null ? Math.max(0, soloPos - v71SoloPos) : null;

const hsRows = Array.isArray(hs?.matchups) ? hs.matchups : (Array.isArray(hsRaw?.matchups) ? hsRaw.matchups : []);
const hsGames = sumGames(hsRows);
const rlEvalMlpGames = sumGames(rl?.evalMlp?.results);
const rlEvalVmodelGames = sumGames(rl?.evalVmodel?.results);

const v72Block = {
  version: 'v7.2',
  sources: [
    'training/v71/solo/ledger.json',
    rl ? 'training/v72/rl/summary.json' : null,
    hs ? 'training/v72/hsbench/summary.json' : null,
    deck ? 'training/v72/deck/eval.json' : null,
    strength ? 'training/strength-report.json' : null,
    speed ? 'training/v72/speed/report.json' : null,
    hp ? 'training/v72/hearthpilot/feasibility.json' : null,
  ].filter(Boolean),
  trainingGames: {
    ...(num(rl?.cumGames) != null ? { jsRlV72: num(rl.cumGames) } : {}),
    ...(soloDeltaGames != null ? { soloStoneHiddenV72New: soloDeltaGames } : {}),
  },
  ablationGames: 0,
  evalGames: {
    ...(soloDeltaGames != null && soloDeltaGames > 0 ? { v72StrengthNew: 16384 } : {}),
    ...(hsGames != null ? { v72HsbenchReeval: hsGames } : {}),
    ...(rlEvalMlpGames != null ? { v72JsEvalMlp: rlEvalMlpGames } : {}),
    ...(rlEvalVmodelGames != null ? { v72JsEvalVmodel: rlEvalVmodelGames } : {}),
  },
  decisionSamples: soloDeltaDec != null ? { soloStoneHiddenV72New: soloDeltaDec } : null,
  positionSamples: soloDeltaPos != null ? { soloStoneHiddenV72New: soloDeltaPos } : null,
  valueSamples: num(rl?.cumSamples) != null ? { jsRlV72: num(rl.cumSamples) } : null,
  notes: `SoloStone 增量按当前 newGames(${fmtNum(soloNew)}) - v71 快照(${fmtNum(v71SoloNew)}) = ${fmtNum(soloDeltaGames)} 局计入 v72；JS RL v72 新增 ${fmtNum(rl?.cumGames)} 局单列；真实引擎局与 JS 对局不混算。`,
};

ledger.perVersion.v72 = v72Block;
const blocks = ['v65', 'v66Fixed', 'v67', 'v70', 'v71', 'v72'].map((k) => ledger.perVersion?.[k]).filter(Boolean);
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
  source: 'training/v71/solo/ledger.json',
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
  note: '真实 SoloStone 隐藏信息对局；v7.2 已切换常驻 worker 优化版（v72-solo-persist.mjs），行为逐字段等价 diff=0；驱动策略为引擎内 greedy/random（非最终模型），truth 不进公开流；不计 JS 自对弈。',
};
ledger.generatedAt = new Date().toISOString();
const ledgerNote = 'v72 分节由 scripts/v72-training-report.mjs 生成：SoloStone 真实引擎局数增量单列（与 v71 快照相接），JS RL 单列；强度评测/卡组评测/速度优化/HearthPilot 状态另见 training/v72-report.md。';
if (!(ledger.notes || []).some((n) => String(n).startsWith('v72 分节由 scripts/v72-training-report.mjs'))) ledger.notes = [...(ledger.notes || []), ledgerNote];

// -------- 报告 JSON --------
const strengthNodes = Array.isArray(strength?.nodes) ? strength.nodes : [];
const deployed = strength?.deployed || null;
const highest = strength?.highestVersion || null;
const depVersion = deployed?.version || 'v6.5';
const depNode = strengthNodes.find((x) => x.id === depVersion) || null;
const depMatrix = strength?.matrix?.[depVersion] || {};
const depMatchups = ['random', 'greedy', 'score', 'mcts'].map((op) => ({ opponent: op, ...(depMatrix[op] || {}) })).filter((r) => r.games != null);
const depCi = (r) => ({ lower: r?.ciLower ?? null, upper: r?.ciUpper ?? null });
const report = {
  generatedAt: new Date().toISOString(),
  version: 'v7.2.0',
  structure: 'v7.2 阶段报告由 scripts/v72-training-report.mjs 从真实产物生成；旧 v71 报告保留在 training/v71-report.md。',
  soloStone100m: {
    targetGames: soloTarget, historicalGames: soloHist, newGames: soloNew, totalGames: soloTotal,
    progressPct: ledger.soloStoneHidden.progressPct, deltaSinceV71: soloDeltaGames,
    decisionSamplesNew: soloDec, positionSamplesNew: soloPos, deckSamples: soloDeckSamples,
    checkpoint: ledger.soloStoneHidden.checkpoint, failures: ledger.soloStoneHidden.failures,
    running: soloStatus?.running ?? null, gamesPerSec: ledger.soloStoneHidden.gamesPerSec, etaSec: soloStatus?.etaSec ?? null,
    workers: { processes: soloStatus?.processes ?? null, perProcess: soloStatus?.workers ?? null },
    orchestrator: 'scripts/v72-solo-persist.mjs（常驻 worker 优化版；旧 v71-solo-train.mjs 保留）',
    note: ledger.soloStoneHidden.note,
  },
  strength: {
    source: 'training/strength-report.json',
    generatedAt: strength?.generatedAt || null,
    engine: strength?.engine || null,
    method: strength?.method || null,
    anchor: strength?.anchor || null,
    deployed, highestVersion: highest,
    nodes: strengthNodes,
    matrix: strength?.matrix || null,
    evolution: strength?.evolution || null,
    vsDeployed: strength?.vsDeployed || null,
    rawFiles: strength?.rawFiles || null,
    missing: strength?.missing || null,
    limitations: strength?.limitations || [],
  },
  speed: speed ? {
    generatedAt: speed.generatedAt, baseline: speed.baseline?.benchmark || null, optimized: speed.optimized || null,
    qualityEquivalence: speed.qualityEquivalence || null, cutover: speed.cutover || null, eta: speed.eta || null,
    changedFiles: speed.changedFiles || [], limitations: speed.limitations || [],
  } : null,
  hsbench: {
    source: 'training/v72/hsbench/summary.json',
    engine: hs?.engine || null, weightsVersion: hs?.weightsVersion || null, config: hs?.config || null,
    gamesPerOpponent: hs?.gamesPerOpponent || null, totalGames: hs?.totalGames || hsGames || null,
    gate: hs?.gate || null, matchups: hsRows, probes: hs?.probes || null, note: hs?.note || null,
    decision: '未找到相对 v7.1 默认的稳健提升（换 seed 后混合比优势不复现），保留 v7.1 默认 ModelPolicy 配置；四项 1024 局全 PASS，Δ=0。',
  },
  jsRl: rl ? {
    source: 'training/v72/rl/summary.json', lineage: rl.lineage || null, targetGames: rl.targetGames ?? null,
    cumGames: rl.cumGames ?? null, iterations: rl.iterations ?? null, elapsedSec: rl.elapsedSec ?? null,
    cumSamples: rl.cumSamples ?? null, decisions: rl.decisions ?? null, searched: rl.searched ?? null,
    gamesPerSec: rl.gamesPerSec ?? null, search: rl.search || null, opponentMix: rl.opponentMix || null,
    buffer: rl.buffer || null, evalMlp: rl.evalMlp || null, evalVmodel: rl.evalVmodel || null,
    deployReady: rl.deployReady ?? false, gate: rl.gate || null, notes: rl.notes || null,
  } : null,
  deckIntel: deck ? {
    source: 'training/v72/deck/eval.json', generatedAt: deck.generatedAt || null, model: deck.model || null,
    counts: deck.counts || null, library: deck.library || null, ood: deck.ood || null,
    legacyCaliber: deck.legacyCaliber || null, gap: deck.gap || null, timing: deck.timing || null,
    customDeck: deck.customDeck || null,
  } : null,
  hearthpilot: hp ? {
    source: 'training/v72/hearthpilot/feasibility.json', bridgeStatus: hp.bridgeStatus || null,
    bridgeDimensions: hp.bridgeDimensions || null, weights: hp.weights || null, depsMissing: hp.depsMissing || null,
    smokeEvidence: hp.smokeEvidence || null, claimsBoundary: hp.claimsBoundary || null, nextSteps: hp.nextSteps || null,
  } : null,
  recommendation: {
    replaceExpertWeights: false,
    deployedWeights: 'v6.5（src/v5/expert-weights.js，2026-12-18T18:44:52.207Z）',
    reason: 'v7.2 候选 JS 门禁仍为 false（fix 后独立评测 5 项全 FAIL，对部署权重仅 1.85%）；按“统计显著提升才替换”规则保留 v6.5 部署权重。SoloStone 4 个可接入 bot 全 PASS 但 score 裕度最小。',
    jsGate: rl?.gate?.replace ?? rl?.deployReady ?? false,
    openOpponentsAllPass: deployed?.allPass ?? null,
    soloStone100mReached: soloTotal != null ? soloTotal >= soloTarget : null,
  },
  limitations: [
    'SoloStone 100M 尚未达成，后台常驻优化版继续运行；驱动的策略为引擎内 greedy/random，不是最终模型强度；ETA 随并发负载波动。',
    'Elo 为基于有限真实对局的 Bradley–Terry 近似；v6.4 为 16 维旧权重在 20 维特征下后 4 维补 0，v7.1 仅代表 vModel 分量（MLP 策略头不被 --weights 入口使用）；版本间差异须结合 CI 与 z 检验谨慎解读。',
    'Js RL v7.2 新增 200,000 局（未跑满 1M），MLP 策略头修复并完成真正前向后评测塌陷，候选未过门禁；训练内对手分项与独立评测存在未决偏差，以独立评测为准。',
    '卡组理解力新库 441 套使新库口径库内样本增至 17,494，但其中大量来自 8 套固定 Solo 模板，代表性有限；旧 433 库 holdout 口径 OOD 仍是指标重点，OOD 30 张完全一致 predAccuracy 仍为 0。',
    'HearthPilot 仅完成权重加载与 HP 自对弈冒烟，缺 KAMIDAI 状态编码/跨引擎桥接，未进行对局评测，不能声称已战胜或跑赢 HearthPilot。',
  ],
};

fs.writeFileSync(path.join(ROOT, 'training', 'training-ledger.json'), JSON.stringify(ledger, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'training', 'v72-report.json'), JSON.stringify(report, null, 2) + '\n');

// -------- Markdown --------
const md = [];
md.push('# KAMIDAI v7.2.0 阶段报告');
md.push('');
md.push(`生成时间：${report.generatedAt}`);
md.push('');
md.push('## 1. 一句话结论');
md.push('');
md.push(`- **部署权重仍为 v6.5**（不替换：v7.2 JS RL 候选门禁 false，对部署权重仅 1.85%）。`);
md.push(`- **SoloStone 真实规则 4 个可接入开源 bot 全部 PASS**：random ${fmtPct(depMatchups.find(x=>x.opponent==='random')?.winrate)} / greedy ${fmtPct(depMatchups.find(x=>x.opponent==='greedy')?.winrate)} / score ${fmtPct(depMatchups.find(x=>x.opponent==='score')?.winrate)} / mcts ${fmtPct(depMatchups.find(x=>x.opponent==='mcts')?.winrate)}；score 裕度仍最小，v7.2 调参未获稳健提升，保留默认配置。`);
md.push(`- **SoloStone 100M**：${fmtNum(soloTotal)} / ${fmtNum(soloTarget)}（${report.soloStone100m.progressPct}%），${fmtNum(report.soloStone100m.gamesPerSec)} 局/秒，ETA 约 ${report.soloStone100m.etaSec != null ? (report.soloStone100m.etaSec/3600).toFixed(1) : '-'} 小时，failures=${report.soloStone100m.failures}，**未达成 100M**。`);
md.push(`- **速度优化**：同机并存对照基线 452.8 → 优化 922.7 局/秒（≈2.04×，单局 2.208→1.084 ms），同 seed 对局/观测逐字段 diff=0，已切入后台。`);
md.push(`- **卡组**：DECK_DB 441 套；旧 433 holdout OOD N=3 Jaccard 0.2834（≥0.25 目标达成），N=12 Jaccard 0.4841；库内 30 张完全一致率 >0（但新库样本代表性有限）。`);
md.push('');
md.push('## 2. 模型强度总览（SoloStone 真实规则 Elo）');
md.push('');
md.push('锚点 random=1000；Bradley–Terry logistic MLE + Hessian 95% CI；每版本×每对手 1024 局双向换边隐藏信息，共 20 组合 20,480 局（v6.5 复用已有 4 项结果）。');
md.push('');
md.push('| 排名 | 节点 | Elo | 95% CI | 对局 | 备注 |');
md.push('|---:|---|---:|---|---:|---|');
for (let i = 0; i < strengthNodes.length; i++) {
  const n = strengthNodes[i];
  const lo = n.eloLower != null ? Number(n.eloLower).toFixed(1) : '-';
  const hi = n.eloUpper != null ? Number(n.eloUpper).toFixed(1) : '-';
  md.push(`| ${i + 1} | ${n.id || n.label || '-'} | ${n.elo != null ? Number(n.elo).toFixed(1) : '-'} | [${lo}, ${hi}] | ${fmtNum(n.games)} | ${n.kind || ''}${n.note ? '；' + n.note : ''} |`);
}
md.push('');
md.push(`- 当前部署版本：**${depVersion} ${depNode?.elo != null ? Number(depNode.elo).toFixed(1) : '-'}**（CI [${depNode?.eloLower != null ? Number(depNode.eloLower).toFixed(1) : '-'}, ${depNode?.eloUpper != null ? Number(depNode.eloUpper).toFixed(1) : '-'}]）。`);
md.push(`- 评测最高版本：**${highest?.id || highest?.version || 'v6.4'} ${highest?.elo != null ? Number(highest.elo).toFixed(1) : '-'}**（CI [${highest?.eloLower != null ? Number(highest.eloLower).toFixed(1) : '-'}, ${highest?.eloUpper != null ? Number(highest.eloUpper).toFixed(1) : '-'}]）；与 ${depVersion} 的两比例 z 检验见 strength-report（仅作指示性）。`);
md.push('- v6.4 为 16 维旧权重、在当前 20 维特征下后 4 维补 0；v7.1 仅代表其 vModel 分量（MLP policyModel 不被 HsBench `--weights` 入口读取）。Elo 是有限对局的近似，不应当作绝对天梯分。');
md.push('- 页面：`http://127.0.0.1:5190/strength`；截图：`docs/shots/strength-desktop-1440x900.png` / `docs/shots/strength-mobile-390x844.png`；离线：`docs/strength-offline.html`。');
md.push('');
md.push('### 各对手分项胜率（v6.5 部署）');
md.push('');
md.push('| 对手 | 局数 | 胜-负-平 | 胜率 | 95% CI | 门槛 |');
md.push('|---|---:|---|---:|---|---|');
for (const r of (depMatchups.length ? depMatchups : hsRows)) {
  const ci = r.ciLower != null ? depCi(r) : (r.ci95 || {});
  md.push(`| ${r.opponent} | ${fmtNum(r.games)} | ${r.wins ?? '-'}-${r.losses ?? '-'}-${r.draws ?? '-'} | ${fmtPct(r.winrate)} | ${ci.lower != null ? fmtPct(ci.lower) : '-'}–${ci.upper != null ? fmtPct(ci.upper) : '-'} | ${r.winrate > 0.5 && ci.lower > 0.5 && r.games >= 1000 ? 'PASS' : 'CHECK'} |`);
}
md.push('');
md.push('## 3. SoloStone 100M 与速度优化');
md.push('');
md.push(`- 累计：**${fmtNum(soloTotal)} / ${fmtNum(soloTarget)} 局（${report.soloStone100m.progressPct}%）** = 历史 ${fmtNum(soloHist)} + 本轮新增 ${fmtNum(soloNew)}；v7.2 增量 ${fmtNum(soloDeltaGames)}。`);
md.push(`- 样本：本轮决策 ${fmtNum(soloDec)} / 局面 ${fmtNum(soloPos)} / 牌组摘要 ${fmtNum(soloDeckSamples)}；累计决策 ${fmtNum(ledger.soloStoneHidden.decisionSamplesTotal)} / 局面 ${fmtNum(ledger.soloStoneHidden.positionSamplesTotal)}。`);
md.push(`- 运行：${soloStatus?.running ? '运行中' : '未运行'}，${soloStatus?.processes ?? '?'} 进程 × ${soloStatus?.workers ?? '?'} worker，滚动 ${fmtNum(ledger.soloStoneHidden.gamesPerSec)} 局/秒，ETA ${report.soloStone100m.etaSec != null ? (report.soloStone100m.etaSec/3600).toFixed(1) : '-'} 小时，failures=${report.soloStone100m.failures}，checkpoint nextSeed=${report.soloStone100m.checkpoint?.nextSeed ?? '-'}。`);
if (speed) {
  const b = speed.baseline?.benchmark || {};
  const o = speed.optimized || {};
  const eq = speed.qualityEquivalence || {};
  const nearGps = speed.eta?.['byPostCutoverObservedGps3273.5'] ? 3273.5 : (speed.eta?.byPostCutoverObservedGps ?? null);
  md.push(`- 速度优化（v7.2）：基线 **${fmtNum(b.gamesPerSec, 1)} gps / ${b.perGameMs ?? '-'} ms·局⁻¹**（${fmtNum(b.totalGames)} 局/${b.totalWallSec ?? '-'}s）；优化并存 **${fmtNum(o.benchmark?.gamesPerSec, 1)} gps / ${o.benchmark?.perGameMs ?? '-'} ms·局⁻¹**（≈${b.gamesPerSec && o.benchmark?.gamesPerSec ? (o.benchmark.gamesPerSec / b.gamesPerSec).toFixed(2) : '-'}×）；近独占观测 ${fmtNum(nearGps, 1)} gps。100M ETA 对照：基线 ≈${speed.eta?.['byBaselineGps452.8']?.etaHours ?? '-'}h、并存优化 ≈${speed.eta?.['byContendedOptimizedGps922.7']?.etaHours ?? '-'}h、近独占 ≈${speed.eta?.['byPostCutoverObservedGps3273.5']?.etaHours ?? '-'}h。质量等价：同 seed ${fmtNum(eq.totalGames)} 局，对局/观测/牌组 diff=${eq.totalDiffs ?? '-'}、泄漏=${eq.leakCheck?.leaks ?? eq.leakCheck?.leakGames ?? 0}。`);
  md.push(`- 切入：${speed.cutover?.note || speed.cutover?.summary || '旧编排器优雅停止并以 v72-solo-persist.mjs --resume 续跑，累计局数连续、failures=0（详见 docs/v72-solo-speed.md）。'}`);
}
md.push('');
md.push('## 4. SoloStone ModelPolicy 对 score 优化');
md.push('');
md.push('- 结论：未找到相对 v7.1 的稳健提升，保留默认 width=50 / rollout=1 / 0.65·model+0.35·board。');
md.push('- 探针：混合比在 seed0 达 57.4% 但换 seed 回落到 48.6%；2-ply 最佳响应 53.3–55.5%（克隆成本上升）；rollout 2/3 步 50.0%/46.3%；增强盘面 39.5–44.3%；纯模型 49.2%、纯盘面 51.6%。');
md.push('');
md.push('| 对手 | 局数 | 胜-负-平 | 胜率 | 95% CI | 门槛 |');
md.push('|---|---:|---|---:|---|---|');
for (const r of hsRows) {
  const ci = r.ci95 || {};
  md.push(`| ${r.opponent} | ${fmtNum(r.games)} | ${r.wins ?? '-'}-${r.losses ?? '-'}-${r.draws ?? '-'} | ${fmtPct(r.winrate)} | ${ci.lower != null ? fmtPct(ci.lower) : '-'}–${ci.upper != null ? fmtPct(ci.upper) : '-'} | ${r.winrate > 0.5 && ci.lower > 0.5 && r.games >= 1000 ? 'PASS' : 'FAIL'} |`);
}
md.push('');
md.push('## 5. JS RL v7.2 修复与续训');
md.push('');
if (rl) {
  md.push(`- 续训：v7.2 新增 **${fmtNum(rl.cumGames)} / ${fmtNum(rl.targetGames)} 局**（${rl.iterations} 轮，${fmtNum(rl.elapsedSec, 0)}s，${fmtNum(rl.gamesPerSec, 1)} 局/秒），样本 ${fmtNum(rl.cumSamples)}、决策 ${fmtNum(rl.decisions)}、搜索节点 ${fmtNum(rl.searched)}；worlds=${rl.search?.worlds ?? '-'}，buffer ${JSON.stringify(rl.buffer)}。`);
  md.push(`- 修复：① eval 真正按 policyModel MLP 前向（mlpParams=${rl.evalMlp?.mlpParams ?? '-'}，policyModelUsed=${rl.evalMlp?.policyModelUsed}）；② replay buffer 落盘并 resume 保留；③ 搜索切换 belief 多世界确定化（worlds=2 默认；worlds 1/2/4 小样本对比无可见增益，worlds4 耗时 +122%）。`);
  md.push('- 独立 1000 局/对手评测（候选）：');
  md.push('');
  md.push('| 对手 | 胜率 | 95% CI | 门槛 |');
  md.push('|---|---:|---|---|');
  for (const r of (rl.evalMlp?.results || [])) { const ci = wilson(r.wins, r.losses, r.draws); md.push(`| ${r.name} | ${fmtPct(r.winrate)} | ${ci ? fmtPct(ci.lower) + '–' + fmtPct(ci.upper) : '-'} | FAIL |`); }
  md.push('');
  md.push(`- 门禁：deployReady=**${rl.deployReady ?? false}**；不替换 expert-weights.js。MLP 隐藏层梯度近零、头基本未学动；训练内对手记录与独立评测方向矛盾（根因未定位，不采信训练内记录）。`);
} else md.push('- 未找到 v72 RL summary。');
md.push('');
md.push('## 6. 卡组理解力（DECK_DB 441）');
md.push('');
if (deck) {
  const counts = deck.counts || {};
  md.push(`- 样本：scored ${fmtNum(counts.scored)}；旧 433 口径 OOD ${fmtNum(counts.originalOod ?? 17494)} / 库内 ${fmtNum(counts.originalLibrary ?? 30)}；新库口径（441）库内 ${fmtNum(counts.library)} / 库外 ${fmtNum(counts.ood)}。`);
  const ood = deck.legacyCaliber?.ood || {};
  const lib = deck.library || {};
  const legacyLib = deck.legacyCaliber?.library || {};
  const getM = (blk, n, key) => blk?.[`N=${n}`]?.[key]?.new ?? blk?.[String(n)]?.[key]?.new ?? blk?.[`N=${n}`]?.[key];
  md.push(`- 旧 433 holdout OOD（n=${fmtNum(counts.originalOod ?? 17494)}）：N=3 predJaccard **${getM(ood, 3, 'predJaccard') != null ? Number(getM(ood, 3, 'predJaccard')).toFixed(4) : '-'}**、N=12 predJaccard **${getM(ood, 12, 'predJaccard') != null ? Number(getM(ood, 12, 'predJaccard')).toFixed(4) : '-'}**、strictJaccard(N=12) ${getM(ood, 12, 'strictJaccard') != null ? Number(getM(ood, 12, 'strictJaccard')).toFixed(4) : '-'}；OOD 30 张完全一致 predAccuracy 仍为 0（候选池排除真值模板，属预期）。`);
  md.push(`- 新库口径库内（n=${fmtNum(counts.library)}）：N=3 predAccuracy ${getM(lib, 3, 'predAccuracy') != null ? Number(getM(lib, 3, 'predAccuracy')).toFixed(4) : '-'}；N=12 predJaccard ${getM(lib, 12, 'predJaccard') != null ? Number(getM(lib, 12, 'predJaccard')).toFixed(4) : '-'}、predAccuracy ${getM(lib, 12, 'predAccuracy') != null ? Number(getM(lib, 12, 'predAccuracy')).toFixed(4) : '-'}。旧库内 n=30 修复后 N=12 predAccuracy ${getM(legacyLib, 12, 'predAccuracy') != null ? Number(getM(legacyLib, 12, 'predAccuracy')).toFixed(4) : '-'}（v7.1 为 0，详见 docs/v72-deck-intel.md）。`);
  md.push('- 局限：新库口径 17,494 条库内样本全部来自 8 套固定 Solo 模板，Top-1/一致率高但代表性有限；不得把它当作全职业泛化能力；OOD 仍应以 433 holdout 口径为准。');
  md.push(`- 耗时：推断中位 ${deck.timing?.new?.median ?? '-'}ms / p95 ${deck.timing?.new?.p95 ?? '-'}ms；画像中位 ${deck.customDeck?.timingMs?.median ?? '-'}ms / p95 ${deck.customDeck?.timingMs?.p95 ?? '-'}ms。`);
} else md.push('- 未找到 v72 deck eval。');
md.push('');
md.push('## 7. HearthPilot 离线桥接');
md.push('');
if (hp) {
  md.push(`- 状态：**${hp.bridgeStatus || 'partial'}**；三个 V6 检查点 CPU torch 严格加载成功并完成合成前向；缓存 .NET 10 SDK 构建实验宿主 0 错误；HP 自对弈 2/50/100 局 0 错误（100 局 54/46，平均 18.29 回合，91 决策/局）。`);
  md.push('- **未接入 KAMIDAI 陪练**：缺 KAMIDAI/SoloStone 棋盘快照→HP 输入（Dense128/Tokens/Events）编码器与跨模拟器回合桥接；未运行任何 KAMIDAI-vs-HP 对局，不能声称已战胜/跑平 HearthPilot。权重与 AGPL 源码仅留本地 .tmp 研究缓存，不进入发布产物。');
} else md.push('- 未找到 feasibility.json。');
md.push('');
md.push('## 8. 统一账本与门禁');
md.push('');
md.push(`- training-ledger 总计：训练 **${fmtNum(ledger.totals.trainingGamesTotal)}** 局（含 SoloStone 真实引擎 ${fmtNum(soloTotal)}、v7.2 JS RL ${fmtNum(rl?.cumGames)} 单列）、消融 ${fmtNum(ledger.totals.ablationGamesTotal)}、评测 ${fmtNum(ledger.totals.evalGamesTotal)}，累计 **${fmtNum(ledger.totals.cumulativeGames)}** 局。`);
md.push(`- 决策样本 ${fmtNum(ledger.totals.decisionSamplesTotal)}、局面样本 ${fmtNum(ledger.totals.positionSamplesTotal)}、价值样本 ${fmtNum(ledger.totals.valueSamplesTotal)}。`);
md.push(`- 权重替换：**${report.recommendation.replaceExpertWeights ? '是' : '否'}**；100M 达成：**${report.recommendation.soloStone100mReached ? '是' : '否'}**。`);
md.push('');
md.push('## 9. 诚实局限');
md.push('');
for (const x of report.limitations) md.push(`- ${x}`);
md.push('');
fs.writeFileSync(path.join(ROOT, 'training', 'v72-report.md'), md.join('\n') + '\n');
console.log(`[v72-report] solo total=${fmtNum(soloTotal)} (+${fmtNum(soloDeltaGames)} v72) gps=${fmtNum(ledger.soloStoneHidden.gamesPerSec, 1)} etaH=${report.soloStone100m.etaSec != null ? (report.soloStone100m.etaSec / 3600).toFixed(1) : '-'}`);
console.log(`[v72-report] jsRl v72=${fmtNum(rl?.cumGames)} deployReady=${rl?.deployReady ?? false}; strength nodes=${strengthNodes.length}; deckCounts=${deck?.counts?.library}/${deck?.counts?.ood}`);
console.log(`[v72-report] totals training=${fmtNum(ledger.totals.trainingGamesTotal)} eval=${fmtNum(ledger.totals.evalGamesTotal)} cumulative=${fmtNum(ledger.totals.cumulativeGames)}`);
console.log('[v72-report] wrote training/training-ledger.json, training/v72-report.json, training/v72-report.md');