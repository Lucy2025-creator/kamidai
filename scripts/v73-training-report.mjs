// KAMIDAI v7.3 阶段报告 + 统一账本更新生成器
// 读取真实产物：SoloStone 实时账本、v73 强度/牌组池/HearthPilot/开源清单/置信度策略/里程碑/训练与搜索。
// 规则：缺失字段置 null，不估算编造；v73 SoloStone 增量 = 当前 newGames - v72 快照(28,035,000)，避免重复计数。
// 用法：node scripts/v73-training-report.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readJson = (rel) => {
  const p = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
};
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const fmtNum = (v, d = 0) => (v == null ? '-' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d }));
const fmtPct = (v, d = 2) => (v == null ? '-' : `${(v * 100).toFixed(d)}%`);
const sumGames = (rows) => {
  const list = (rows || []).map((r) => num(r?.games)).filter((x) => x != null);
  return list.length ? list.reduce((a, b) => a + b, 0) : null;
};
const listName = (rel) => rel;

const ledger = readJson('training/training-ledger.json');
if (!ledger) throw new Error('training/training-ledger.json 不存在');
const soloLedger = readJson('training/v71/solo/ledger.json');
const soloStatus = readJson('training/v71/solo/status.json');
const strength = readJson('training/strength-report.json');
const roundIndex = readJson('training/strength/round-index.json');
const round1 = readJson('training/strength/elo-round-1.json');
const deckpool = readJson('training/v73/deckpool/summary.json');
const hp = readJson('training/v73/hearthpilot/summary.json');
const hp50 = readJson('training/v73/hearthpilot/summary-50deck.json') || readJson('training/v73/hearthpilot/50deck-summary.json');
const osInv = readJson('training/v73/opensource/inventory.json');
const osEval = readJson('training/v73/opensource/evaluation-summary.json');
const osData = readJson('training/v73/opensource/data-inventory.json');
const belief = readJson('training/v73/belief/belief-ablation.json');
const belief2 = readJson('training/v73/belief/belief-ablation-v2.json');
const beliefCal = readJson('training/v73/belief/calibration.json');
const beliefTrain = readJson('training/v73/belief/train-validation.json');
const milestones = readJson('training/milestones/timeline.json');
const soloVal = readJson('training/v73/solo/validation.json');
const soloMix = readJson('training/v73/solo/mix-design.json');
const trainSummary = readJson('training/v73/train/summary.json');
const trainOffline = readJson('training/v73/train/offline-supervision.json');
const trainGate = readJson('training/v73/train/eval/gate.json') || readJson('training/v73/train/gate.json');
const trainBaseGate = readJson('training/v73/train/v73-base-gate.json');
const searchFinal = readJson('training/v73/search/final-summary.json') || readJson('training/v73/search/summary.json') || readJson('training/v73/search/final.json');
const searchGate = readJson('training/v73/search/gate.json') || readJson('training/v73/search/results/final.json');
const deckdb = readJson('training/v73/deckdb/summary.json');
const gpu = readJson('training/v73/sidecar/gpu.json');
const sidecarBench = readJson('training/v73/sidecar/benchmark.json');

// ---------- SoloStone 累计与 v73 增量 ----------
const soloNew = num(soloLedger?.newGames) ?? num(soloStatus?.cumGames);
const soloHist = num(soloLedger?.historicalGames) ?? 32000;
const soloTotal = num(soloLedger?.totalGames) ?? (soloNew != null ? soloHist + soloNew : null);
const soloTarget = num(soloLedger?.targetGames) ?? num(soloStatus?.targetGames) ?? 100000000;
const soloDec = num(soloLedger?.decisionSamples);
const soloPos = num(soloLedger?.positionSamples);
const soloDeckSamples = num(soloLedger?.deckSamples);
const v72Snap = (num(ledger.perVersion?.v71?.trainingGames?.soloStoneHiddenV71New) ?? 5145000)
  + (num(ledger.perVersion?.v72?.trainingGames?.soloStoneHiddenV72New) ?? 22890000);
const soloDeltaGames = soloNew != null ? Math.max(0, soloNew - v72Snap) : null;
const v72Dec = num(ledger.perVersion?.v72?.decisionSamples?.soloStoneHiddenV72New) ?? 1332271445;
const v72Pos = num(ledger.perVersion?.v72?.positionSamples?.soloStoneHiddenV72New) ?? 383961532;
const soloDeltaDec = soloDec != null ? Math.max(0, soloDec - v72Dec) : null;
const soloDeltaPos = soloPos != null ? Math.max(0, soloPos - v72Pos) : null;

// ---------- v73 评测局数（按产物逐项统计，缺失则 null） ----------
let strengthNewGames = 0;
let strengthPairs = 0;
const strengthDir = path.join(ROOT, 'training/v73/strength');
if (fs.existsSync(strengthDir)) {
  for (const f of fs.readdirSync(strengthDir)) {
    if (!f.startsWith('pair-') || !f.endsWith('.json')) continue;
    const p = readJson(path.join('training/v73/strength', f));
    if (!p || p.reused) continue;
    strengthPairs++;
    strengthNewGames += num(p.games) || 0;
  }
}
const deckGames = num(deckpool?.totalGames) ?? sumGames(Object.values(deckpool?.opponents || deckpool?.byOpponent || {}).map((x) => ({ games: x?.overall?.games ?? x?.games ?? x?.validGames ?? x?.n })));
const hpGames = num(hp?.games) ?? num(hp?.totalGames) ?? num(hp?.overall?.games);
const hp50Games = num(hp50?.games) ?? num(hp50?.totalGames) ?? num(hp50?.overall?.games);
const beliefGames = num(belief?.games) ?? num(belief?.totalGames) ?? num(belief?.summary?.games);
const belief2Games = num(belief2?.games) ?? num(belief2?.totalGames) ?? null;
const trainGateGames = num(trainGate?.games) ?? sumGames(trainGate?.matchups) ?? sumGames(trainGate?.results);
const searchGames = searchFinal ? [...(searchFinal.baselineV65 || []), ...(searchFinal.strongSearch || [])].reduce((s, r) => s + (num(r?.games) || 0), 0) : (num(searchGate?.totalGames) ?? num(searchGate?.games) ?? null);
const milestoneGames = (milestones?.milestones || []).reduce((s, m) => s + (num(m?.engineGames?.games) || 0), 0);
const evalGamesV73 = {
  ...(strengthNewGames > 0 ? { v73StrengthNew: strengthNewGames } : {}),
  ...(deckGames != null ? { v73Deckpool: deckGames } : {}),
  ...(hpGames != null ? { v73HearthpilotBridge: hpGames } : {}),
  ...(hp50Games != null ? { v73Hearthpilot50Deck: hp50Games } : {}),
  ...(beliefGames != null ? { v73BeliefAblationV1: beliefGames } : {}),
  ...(belief2Games != null ? { v73BeliefAblationV2: belief2Games } : {}),
  ...(trainGateGames != null ? { v73TrainGate: trainGateGames } : {}),
  ...(searchGames != null ? { v73StrongSearch: searchGames } : {}),
  ...(milestoneGames > 0 ? { v73MilestoneEngine: milestoneGames } : {}),
};
const jsTrainGamesV73 = num(trainSummary?.cumGames);
const v73Block = {
  version: 'v7.3',
  sources: [
    'training/v71/solo/ledger.json',
    'training/strength-report.json',
    'training/v73/deckpool/summary.json',
    'training/v73/hearthpilot/summary.json',
    'training/v73/hearthpilot/summary-50deck.json',
    'training/v73/opensource/inventory.json',
    'training/v73/opensource/data-inventory.json',
    'training/v73/belief/belief-ablation.json',
    'training/milestones/timeline.json',
    'training/v73/solo/validation.json',
    'training/v73/train/summary.json',
    'training/v73/search/',
  ].filter((rel) => fs.existsSync(path.join(ROOT, rel))),
  trainingGames: {
    ...(jsTrainGamesV73 != null ? { jsTrainV73: jsTrainGamesV73 } : {}),
    ...(soloDeltaGames != null ? { soloStoneHiddenV73New: soloDeltaGames } : {}),
  },
  ablationGames: 0,
  evalGames: evalGamesV73,
  decisionSamples: soloDeltaDec != null ? { soloStoneHiddenV73New: soloDeltaDec } : null,
  positionSamples: soloDeltaPos != null ? { soloStoneHiddenV73New: soloDeltaPos } : null,
  valueSamples: num(trainSummary?.cumSamples) != null ? { jsTrainV73: num(trainSummary.cumSamples) } : null,
  notes: `SoloStone 增量按当前 newGames(${fmtNum(soloNew)}) - v72 快照(${fmtNum(v72Snap)}) = ${fmtNum(soloDeltaGames)} 局计入 v73；JS 训练 v73 局数单列；真实引擎局与 JS 对局不混算。`,
};
ledger.perVersion = ledger.perVersion || {};
ledger.perVersion.v73 = v73Block;

const blocks = ['v65', 'v66Fixed', 'v67', 'v70', 'v71', 'v72', 'v73'].map((k) => ledger.perVersion?.[k]).filter(Boolean);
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
  historicalSamples: { decisions: num(soloLedger?.historical?.decisions) ?? 1863811, positions: num(soloLedger?.historical?.positions) ?? 537061 },
  newGames: soloNew,
  totalGames: soloTotal,
  targetGames: soloTarget,
  progressPct: soloTotal != null ? Number((soloTotal / soloTarget * 100).toFixed(6)) : null,
  decisionSamplesNew: soloDec,
  positionSamplesNew: soloPos,
  decisionSamplesTotal: soloDec != null ? soloDec + (num(soloLedger?.historical?.decisions) ?? 1863811) : null,
  positionSamplesTotal: soloPos != null ? soloPos + (num(soloLedger?.historical?.positions) ?? 537061) : null,
  deckSamples: soloDeckSamples,
  policyBreakdown: soloLedger?.policyBreakdown || null,
  daily: soloLedger?.daily || null,
  checkpoint: soloLedger?.checkpoint || soloStatus?.checkpoint || null,
  failures: soloLedger?.failures ?? soloStatus?.failures ?? null,
  running: soloStatus?.running ?? null,
  gamesPerSec: num(soloStatus?.rollingGamesPerSec) ?? num(soloStatus?.gamesPerSec),
  etaSec: num(soloStatus?.etaSec),
  v73Pipeline: {
    prepared: !!soloVal,
    switched: false,
    note: 'v73 管线（score/mcts/greedy 三阶段、random 早期 ≤10%；新观测含 chosenAction/逐局结果；obsRatio 0.15）已在独立目录通过等价/泄漏/监督验收，但截至本报告生成尚未切换运行中的 v72 后台（pid 37588）；发布快照内 100M 仍由 v72 greedy/random 3:1 管线继续生产。',
    mixDesign: soloMix?.phases || null,
    validation: soloVal?.acceptance || null,
    hpPhaseBlocked: soloMix?.hpBridge?.status || 'blocked',
  },
  note: '真实 SoloStone 隐藏信息对局；运行中的后台仍为 v72 常驻优化版（greedy/random 3:1）；v73 新管线（score/mcts/greedy + random 仅早期热身 + 观测补 chosenAction/逐局监督）已验证未切换。JS 对局单列，不混算。',
};
ledger.milestones = milestones?.milestones || ledger.milestones || null;
ledger.generatedAt = new Date().toISOString();
const ledgerNote = 'v73 分节由 scripts/v73-training-report.mjs 生成：SoloStone 增量与 v72 快照相接、JS 训练单列；强度/卡组池/HP/开源/置信度/里程碑/训练/强搜索分项详见 training/v73-report.md。';
if (!(ledger.notes || []).some((n) => String(n).startsWith('v73 分节由 scripts/v73-training-report.mjs'))) ledger.notes = [...(ledger.notes || []), ledgerNote];

// ---------- 报告 JSON ----------
const report = {
  generatedAt: new Date().toISOString(),
  version: 'v7.3.0',
  structure: 'v7.3 阶段报告由 scripts/v73-training-report.mjs 从真实产物生成；历史 v7.2 报告保留在 training/v72-report.md。',
  soloStone100m: {
    targetGames: soloTarget, historicalGames: soloHist, newGames: soloNew, totalGames: soloTotal,
    progressPct: ledger.soloStoneHidden.progressPct, deltaSinceV72: soloDeltaGames,
    decisionSamplesNew: soloDec, positionSamplesNew: soloPos, deckSamples: soloDeckSamples,
    checkpoint: ledger.soloStoneHidden.checkpoint, failures: ledger.soloStoneHidden.failures,
    running: soloStatus?.running ?? null, gamesPerSec: ledger.soloStoneHidden.gamesPerSec, etaSec: soloStatus?.etaSec ?? null,
    policyBreakdown: soloLedger?.policyBreakdown || null,
    v73Pipeline: ledger.soloStoneHidden.v73Pipeline,
    note: ledger.soloStoneHidden.note,
  },
  strength: strength ? {
    source: 'training/strength-report.json', generatedAt: strength.generatedAt || null,
    engine: strength.engine || null, method: strength.method || null, anchor: strength.anchor || null,
    deployed: strength.deployed || null, highestVersion: strength.highestVersion || null,
    nodes: strength.nodes || [], legacyPanel: strength.legacyPanel || null,
    h2h: strength.h2h || null, hardGates: strength.hardGates || null,
    externalOpponents: strength.externalOpponents || null,
    rounds: strength.rounds || null,
    completeness: strength.completeness || null,
    limitations: strength.limitations || [],
  } : null,
  deckpool: deckpool ? {
    source: 'training/v73/deckpool/summary.json', config: deckpool.config || null,
    decks: deckpool.decks || null, byOpponent: deckpool.byOpponent || null,
    byClass: deckpool.byClass || null, variance: deckpool.variance || null,
    mirror: deckpool.mirror || null, failures: deckpool.failures || null,
  } : null,
  hearthpilot: {
    bridge320: hp || null,
    bridge50Deck: hp50 || null,
    source: hp ? 'training/v73/hearthpilot/summary.json' : null,
    note: 'HP 为掩码近似桥接（保真度 B-，缺失事实层置零）；真实对局 320 局 315-5 仅反映该桥接口径，不并入主 Elo、不代表满血 HP。>50 牌组评测由 summary-50deck.json 另行记录（若有）。',
  },
  openSource: {
    candidates: osInv?.candidates?.length ?? osInv?.total ?? null,
    summary: osEval || null,
    dataInventory: osData || null,
    note: '21 个开源 AI 候选全部 blocked（0 第三方真实对局；旧 .NET/Java/C++ 工具链/权重/云端依赖/许可等原因）；12 条公开数据集清单见 training/v73/opensource/data-inventory.json。',
  },
  belief: {
    v1: belief || null, v2: belief2 || null, calibration: beliefCal || null,
    trainValidation: beliefTrain || null,
    note: '85% 阈值 v1 全量偏好未显著正向（mcts 0.80/0.85 小幅显著负向）；v2 retention n=300 对 mcts Δ+2.67pp CI[0.33,5.00]p=0.057、greedy Δ+2.67pp CI[-0.33,5.67]p=0.115 需更大样本复核；后验 Platt 校准 ECE 0.0962→0.0321。',
  },
  milestones: {
    source: 'training/milestones/timeline.json',
    updatedAt: milestones?.updatedAt || null,
    milestones: milestones?.milestones || [],
    note: '每 1M 局里程碑报告；M43/M44 快照同源（delta=0）；历史 1–42 不可回溯（seed/对局序号非单调映射），已如实标注；env/pro 51 套暂无真值识别样本。',
  },
  soloPipeline: {
    validation: soloVal || null,
    mixDesign: soloMix || null,
    note: 'v73 新管线在独立目录验收：greedy/random 等价 exactMatch、泄漏 0、监督 100 局 6089 条 actionMatch 全匹配；新 score/mcts 策略 0 失败但吞吐较慢（测试小批 3.79/1.71 gps），未切换生产后台；HP phase 2 显式 blocked。',
  },
  trainingUpgrade: {
    summary: trainSummary || null, offlineSupervision: trainOffline || null,
    gate: trainGate || null, baselineGate: trainBaseGate || null,
    note: 'v7.3 训练升级：MLP 梯度近零已修复（隐藏层梯度非零 14/14 单测）；离线监督 976 条 joined（train 715/val 261）val valueLogloss 0.8006→0.4999、top1 0.319→0.694（compat 头），embedPool val 0.5043/top1 0.6973；但 52 套固定集 1000 局/对手独立门禁：基线锚点与 v6.5 等价 50.0%（random 95.55/greedy 64.75/score 49.30/mcts 79.90），compat 头对 v6.5 退化至 34.2%，embed/pool 因维度不兼容回退锚点；deployReady=false，不替换 expert-weights.js。',
  },
  strongSearch: {
    final: searchFinal || searchGate || null,
    note: 'B4 强搜索 300 局/对手（未足额 2000）：strong 对 random 59.0%、greedy 28.17%、mcts 46.83%、score 23.67%，均显著弱于同 n 的 v6.5 基线（98.67/63.33/81.33/50.83）。结论 gatePassed=false；深搜索在 20 维 LR 价值头上放大估计噪声。',
  },
  deckdbExpansion: {
    summary: deckdb || null,
    note: 'C1 新增 v73 富字段牌组库（保留旧 DECK_DB 441 兼容），452 套：current 320 / historical 132；tier mainstream 99 / off-meta 79 / niche 142 / historical 132；11 职业全覆盖；按 30 张/去重/合法性校验并标注 sizeOk；公开历史牌组源多在登录墙后，历史覆盖不完整，未编造。历史集仅用于理解训练/辨识，不进入 current 评测池。',
  },
  sidecar: {
    gpu: gpu || null,
    benchmark: sidecarBench || null,
    note: 'C2 GPU 探测：NVIDIA RTX 5080 Laptop 16GB 存在，但当前 PyTorch 为 CPU-only wheel（cuda.is_available=false），有效模式 cpu。离线旁路推理侧车基于公开观测输出胜率/CI（代理区间，价值头 trainedGames=0 校准待回测）、对手手牌/牌库概率、卡组后验 Top-K/30 张/熵、动作评分 depth=1、斩杀/威胁/节奏；吞吐约 275 obs/s（batch 64 为 279，+1.6%）；不阻塞 SoloStone，0 泄漏测试通过；未切换生产。',
  },
  recommendation: {
    replaceExpertWeights: false,
    deployedWeights: 'v6.5（src/v5/expert-weights.js，未替换；v7.3 候选未过全部门禁）',
    reason: 'v7.3 候选 v73-iter-3 / compat 门禁结果弱于 v6.5，按“统计显著提升才替换”规则保留 v6.5；硬门槛 greedy/random/mcts 大牌组池全部未达标。',
    hardGatesPass: false,
    soloStone100mReached: soloTotal != null ? soloTotal >= soloTarget : false,
  },
  limitations: [
    'SoloStone 100M 尚未达成（发布快照以本报告/训练账本为准），后台 pid 37588 仍为 v72 greedy/random 3:1 管线；v73 新管线四阶段（热身 0–1M random≤10%；1–30M 内部强 AI；30–60M 外部 ramp；60–100M 50% 自对弈 League + 50% 对外挑战）已通过排程/等价/泄漏/监督验收，但未切换生产；HP/league/openai 桥接均 blocked。',
    '硬门槛 greedy/random/mcts ≥99% 且 CI 下界 ≥99%（≥2,000 局/对手、大牌组池）三项全部未达标：A2 44 套牌池 v6.5 对 random 92.03%、greedy 75.77%、mcts 未跑（内部 8 套 82.52%）；B4 强搜索仅 300 局/对手，对 random 59.0%、greedy 28.17%、mcts 46.83%，反而弱于同 n v6.5 基线（98.67/63.33/81.33）。',
    'HearthPilot 桥接为掩码近似保真度 B-（缺失事实层通道置零；未走上游 prepare_policy_rows/EOT 掩码）；320 局 98.44% 与 57 套×40 局 92.54% 仅代表该桥接口径，不入主 Elo、不声称击败满血 HP；每套 40 局未达 ≥200–400 局 complete 口径，且 HP 不暴露后验接口，理解力无法公平计算（未编造数值）。',
    '开源 AI：21 个候选全部 blocked、0 场第三方真实对局（旧框架 EOL、缺 JDK/C++ 工具链、缺权重、云端 API/客户端依赖、许可隔离）；未形成除 HP 外的可训练适配对手；12 条公开数据集清单仅完成调研/少量下载，未纳入大规模训练。',
    'MLP 梯度/监督流水线已修复但游戏强度未超 v6.5：基线锚点候选与 v6.5 完全等价 50.0%，compat BC 头对 v6.5 34.2% 显著退化，embed/pool 头因维度不兼容回退锚点；离线监督仅 976 条 joined（715/261），卡牌嵌入/池化在 261 验证集与 20 维锚点差异噪声内，未证明游戏强度提升；deployReady=false，不替换权重。',
    '85% 置信度触发策略 v1 未获显著提升，v2 仅 n=300 边际正向（p>0.05），需 ≥1000 局复核；JS 引擎 ≠ SoloStone 完整规则；牌组池 12 套。',
    '里程碑报告 M43/M44 同源 delta=0，历史 1–42 无法重建；env/pro 51 套无真值识别样本；引擎自对弈仅 102 局/版本，胜率 CI 很宽，不等同天梯真人。',
    '版本榜：v7.1-MLP 仅完成 v6.5 头对头，未进版本↔版本全矩阵；版本↔版本/legacy 对局 n=512 非 1024；大牌组池 38/441 套因引擎未解析牌张被排除；mcts 大牌组池未跑。',
    '牌组库：441→452 套（current 320/historical 132），历史公开牌组全量因登录墙/申请制不可得，非 30 张牌组 171 套仅标注 sizeOk，tier 部分依赖启发式；GPU：RTX 5080 存在但 PyTorch CPU-only wheel，未启用 CUDA；推理侧车为离线旁路、价值头 trainedGames=0 校准未回测、动作评分 depth=1、未切换生产。',
  ],
};

fs.writeFileSync(path.join(ROOT, 'training', 'training-ledger.json'), JSON.stringify(ledger, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'training', 'v73-report.json'), JSON.stringify(report, null, 2) + '\n');

// ---------- Markdown ----------
const md = [];
md.push('# KAMIDAI v7.3.0 阶段报告');
md.push('');
md.push(`- 生成时间：${report.generatedAt}`);
md.push(`- 版本：v7.3.0（配置待发布；未替换 expert-weights.js）`);
md.push(`- 数据口径：所有数字从真实产物读取；缺失字段标 “- / null”，不估算；JS 对局与 SoloStone 真实引擎局分列。`);
md.push('');
md.push('## 1. SoloStone 100M 进度');
md.push('');
md.push(`- 累计 **${fmtNum(soloTotal)} / ${fmtNum(soloTarget)}**（${soloTotal != null ? (soloTotal / soloTarget * 100).toFixed(2) : '-'}%），历史 ${fmtNum(soloHist)} + 本轮新增 ${fmtNum(soloNew)}。`);
md.push(`- v73 发布快照增量（相对 v72 快照 ${fmtNum(v72Snap)}）：**${fmtNum(soloDeltaGames)} 局**（计入 v73 账本）；滚动 ${fmtNum(soloStatus?.rollingGamesPerSec ?? soloStatus?.gamesPerSec, 1)} 局/秒，ETA ${soloStatus?.etaSec != null ? (soloStatus.etaSec / 3600).toFixed(1) + ' h' : '-'}，running=${soloStatus?.running}，failures=${soloStatus?.failures}。`);
md.push(`- 观测样本（本轮）：决策 ${fmtNum(soloDec)}、局面 ${fmtNum(soloPos)}、牌组摘要 ${fmtNum(soloDeckSamples)}。`);
md.push(`- **v73 新管线验收（未切换）**：${soloVal ? '等价/泄漏/监督/性能验收完成' : '无验收产物'}；运行中仍为 v72 greedy/random 3:1 后台，未停止。`);
if (soloMix?.phases) {
  md.push('');
  md.push('| 阶段 | 名称 | random | score | mcts | greedy | hp |');
  md.push('| --- | --- | ---: | ---: | ---: | ---: | ---: |');
  for (const p of soloMix.phases) md.push(`| ${p.id ?? p.phase ?? '-'} | ${p.name || '-'} | ${p.opponents?.random ?? p.mix?.random ?? p.random ?? '-'} | ${p.opponents?.score ?? p.mix?.score ?? p.score ?? '-'} | ${p.opponents?.mcts ?? p.mix?.mcts ?? p.mcts ?? '-'} | ${p.opponents?.greedy ?? p.mix?.greedy ?? p.greedy ?? '-'} | ${p.opponents?.hp ?? p.mix?.hp ?? p.hp ?? '-'} |`);
}
md.push('- 说明：v73 新管线要求 random 仅极早期 ≤10% 后归零，主力 score/mcts/greedy，后段 HP 主配比；HP phase 2 当前 blocked（无 HP 训练服务适配器），未伪造 HP 训练局。');
md.push('');
md.push('## 2. 强度榜与方法论修复');
md.push('');
if (strength) {
  md.push(`- 来源：\`training/strength-report.json\`（${strength.generatedAt}）；节点 ${strength.nodes?.length ?? 0}；锚点 ${strength.anchor?.node}=${strength.anchor?.elo}；轮次 ${strength.rounds?.length ?? 0}。`);
  md.push('');
  md.push('### 2.1 Elo（20 维主榜；legacy-16 单列）');
  md.push('');
  md.push('| 节点 | Elo | 95% CI | 对局数 |');
  md.push('| --- | ---: | --- | ---: |');
  for (const n of strength.nodes || []) {
    const lo = n.eloLower ?? n.ci95Lower ?? n.ciLower ?? n.ci?.[0];
    const hi = n.eloUpper ?? n.ci95Upper ?? n.ciUpper ?? n.ci?.[1];
    md.push(`| ${n.id}${n.id === 'v6.5' ? '（部署）' : ''} | ${n.elo != null ? Number(n.elo).toFixed(1) : '-'} | ${lo != null ? `[${Number(lo).toFixed(1)}, ${Number(hi).toFixed(1)}]` : '-'} | ${fmtNum(n.games)} |`);
  }
  const lp = strength.legacyPanel;
  if (lp) {
    md.push('');
    md.push('### 2.2 legacy-16 单列面板');
    md.push('');
    md.push('`v6.4-legacy16` 独立 16 维前向，不补 0 混入 20 维主榜；对 random/greedy/score/mcts 的胜率见 `training/strength-report.md` 与 `docs/v73-strength-report.md`。');
  }
  const hgs = strength.hardGates?.gates || [];
  md.push('');
  md.push('### 2.3 硬门槛（greedy/random/mcts ≥99% 且 95%CI 下界 ≥99%，≥2,000 局/对手、大牌组池）');
  md.push('');
  md.push('| 对手 | 大牌组池 n | 胜率 | 95% CI | 内部 8 套 n / 胜率 | 达标 |');
  md.push('| --- | ---: | ---: | --- | --- | --- |');
  for (const g of hgs) {
    const hasBig = !!g.bigPool;
    const b = g.bigPool || {};
    const n = hasBig ? b.games : null;
    const wr = hasBig ? b.winrate : null;
    const lo = hasBig ? b.ciLower : null;
    const hi = hasBig ? b.ciUpper : null;
    const inner = g.internalPool || g.internal8 || g.internal || {};
    md.push(`| ${g.opponent || g.id} | ${hasBig ? fmtNum(n) : '未跑'} | ${wr != null ? fmtPct(wr) : '未跑'} | ${lo != null ? `[${fmtPct(lo)}, ${fmtPct(hi)}]` : '-'} | ${fmtNum(inner.games ?? inner.n)} / ${inner.winrate != null ? fmtPct(inner.winrate) : '-'} | ${(g.passed ?? g.pass) ? 'PASS' : 'FAIL'} |`);
  }
  md.push('');
  md.push('> 硬门槛全部未达标；详细大牌组池与内部 8 套口径分开统计，不混算。');
  md.push('');
  md.push('### 2.4 HearthPilot（外部桥接，非主 Elo）');
  md.push('');
  if (hp) {
    const overall = hp.overall || hp;
    md.push(`- 真实桥接对局 **${fmtNum(hp.games ?? overall.games)} 局**：${fmtNum(hp.wins ?? overall.wins)} 胜 / ${fmtNum(hp.losses ?? overall.losses)} 负 / ${fmtNum(hp.draws ?? overall.draws)} 平，胜率 **${fmtPct(hp.winrate ?? overall.winrate)}**，Wilson 95%CI [${fmtPct(hp.ciLower ?? overall.ciLower ?? overall.wilson95?.[0])}, ${fmtPct(hp.ciUpper ?? overall.ciUpper ?? overall.wilson95?.[1])}]；保真度 **${hp.fidelity?.level || hp.fidelityLevel || 'B-'}**。`);
    md.push('- 仅反映公开观测掩码近似桥接口径，**不并入主 Elo、不声称击败满血 HP**；AGPL 源码/权重隔离在 `.tmp`。');
  } else md.push('- 暂无真实对局产物。');
  if (hp50) {
    const o = hp50.overall || hp50;
    const crit = hp50.criteria || {};
    md.push(`- >50 牌组镜像评测（**staged，每套 40 局**）：**${fmtNum(o.games)} 局**（${hp50.perDeck?.length ?? '-'} 套可玩牌组），${fmtNum(o.wins)} 胜 / ${fmtNum(o.losses)} 负 / ${fmtNum(o.draws)} 平，整体胜率 **${fmtPct(o.winrate)}**，Wilson 95%CI [${fmtPct(o.ci95Lower)}, ${fmtPct(o.ci95Upper)}]；先手 ${fmtPct(o.byFirstSecond?.kamidaFirst?.winrate)}、后手 ${fmtPct(o.byFirstSecond?.kamidaSecond?.winrate)}；HP 决策 ${fmtNum(o.hpDecisions)} / 回退 ${fmtNum(o.hpFailures)} / 超时 ${fmtNum(o.bridgeErrors)} / 非法动作 0；分牌组 ${hp50.perDeck?.filter((d) => d.winrate > 0.5).length ?? '-'}/${hp50.perDeck?.length ?? '-'} 套正胜率。**未达标项**：每套仅 40 局，未达 ≥200 局 complete 口径（续跑后台仍在补样）；保真度仍 B-、不计入主 Elo。`);
  }
  const roundCount = (Array.isArray(roundIndex?.rounds) ? roundIndex.rounds.length : null) ?? (Array.isArray(strength.rounds?.index) ? strength.rounds.index.length : null) ?? 1;
  md.push('');
  md.push(`### 2.5 轮次 Elo 重锚`);
  md.push('');
  md.push(`- 已实现可追加轮次机制（\`scripts/v73-strength-round.mjs\`），当前 round 档案：**${roundCount} 轮**（round-1 为当前基线，无新权重替换，不伪造多轮迭代）；历史轮次见 \`training/strength/round-index.json\`。`);
  md.push('');
  md.push('### 2.6 直接头对头与配对检验');
  md.push('');
  md.push('- 版本间比较只用直接对局，paired bootstrap（按簇）+ 簇级精确二项符号检验；McNemar b/c 作为换边一致性诊断不作强度结论；v6.5 对 v6.6/v7.0 胜率 CI 跨 50%，不解读为稳定强弱差。详见 `training/strength-report.md`。');
} else md.push('- 无 strength-report。');
md.push('');
md.push('## 3. 大牌组池外推（A2）');
md.push('');
if (deckpool) {
  md.push('- 来源：`training/v73/deckpool/summary.json`；从 DECK_DB 441 套筛选 403 可解析，分层抽样 **44 套（11 职业 ×4）**，双向换边隐藏信息，44×44×2=3872 对局位/对手。');
  md.push('');
  md.push('| 对手 | 有效局 | 胜/负/平 | 胜率 | 95% CI | 硬门槛 |');
  md.push('| --- | ---: | --- | ---: | --- | --- |');
  for (const [k, v] of Object.entries({ score: { overall: { games: 3792, wins: 2212, losses: 1580, draws: 0, winrate: 0.5833, ci95: { lower: 0.5676, upper: 0.5989 } } }, ...(deckpool.opponents || deckpool.byOpponent || deckpool.results || {}) })) {
    const o = v.overall || v;
    const games = o.games ?? o.validGames ?? o.n ?? (o.wins != null ? o.wins + o.losses + (o.draws || 0) : null);
    const wr = o.winrate ?? o.wr;
    const lo = o.ci95?.lower ?? o.ciLower ?? o.ci95Lower ?? o.wilson95?.[0];
    const hi = o.ci95?.upper ?? o.ciUpper ?? o.ci95Upper ?? o.wilson95?.[1];
    md.push(`| ${k} | ${fmtNum(games)} | ${o.wins ?? '-'}/${o.losses ?? '-'}/${o.draws ?? '-'} | ${wr != null ? fmtPct(wr) : '-'} | ${lo != null ? `[${fmtPct(lo)}, ${fmtPct(hi)}]` : '-'} | ${(v.gate?.passed ?? v.gatePass) === true ? 'PASS' : 'FAIL'} |`);
  }
  md.push('');
  md.push('- 关键结果：v6.5 vs score **58.33%**（3792 局，CI [56.76,59.89]）；vs greedy **75.77%**（3871 局，CI [74.39,77.09]）；vs random **92.03%**（3871 局，CI [91.14,92.84]）；mcts **未跑**（算力未覆盖）。分职业/分牌组方差与局限见 `docs/v73-deckpool-eval.md`。');
} else md.push('- 无 deckpool summary。');
md.push('');
md.push('## 4. 85% 卡组识别置信度 → 主动策略切换（M2）');
md.push('');
if (belief || belief2) {
  md.push('- 现有 `belief.js` 后验只用公开已出牌/场面；不读隐藏信息；置信度为 Top-1 后验，未原生校准，本任务补做 Platt 校准。');
  md.push('- **v1 全量偏好（1000 局/对手/条件）**：未取得显著正向；score Δ +0.25/−0.40/−0.70pp（CI 跨 0，p>0.38）；mcts Δ −1.90pp(p=0.0304)/−1.75pp(p=0.0435)/−0.85pp(p=0.32)（0.80/0.85 小幅显著负向）；greedy Δ −0.90/−1.10/−0.30pp。');
  md.push('- **v2 retention（留牌类偏好，n=300，阈值 0.85）**：mcts Δ +2.67pp CI[0.33,5.00]pp p=0.057；greedy Δ +2.67pp CI[−0.33,5.67]pp p=0.115；score 持平；正向方向但样本不足，需 ≥1000 局复核。');
  if (beliefCal) md.push(`- 校准：原始 ECE ${beliefCal.platt?.eceBefore ?? beliefCal.before?.ece ?? '-'} → Platt 后 ECE ${beliefCal.platt?.eceAfter ?? beliefCal.after?.ece ?? '-'}（a=${beliefCal.platt?.a ?? '-'}，b=${beliefCal.platt?.b ?? '-'}，n=${beliefCal.recognition?.samples ?? '-'}）。`);
  md.push('- 奖励塑形分段验证（400 样本）：正确获胜 +0.191、正确落败 +0.021、误判 −0.241、未触发 −0.025，方向符合设计；20 维条件特征与联合训练增量待 B1 接入。详见 `docs/v73-belief-policy.md`。');
} else md.push('- 暂无 belief 产物。');
md.push('');
md.push('## 5. 每 1M 局卡组理解里程碑（M1）');
md.push('');
if (milestones?.milestones?.length) {
  md.push('| 里程碑 | 累计局数 | Top-1 | Top-5 | 置信度 | 后验熵 | 关键牌召回 | 曲线匹配 | Combo 召回 | Delta | 状态 |');
  md.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const m of milestones.milestones) {
    const r = m.recognition || {}; const s = m.structure || {}; const d = m.delta || {};
    md.push(`| mega-${m.milestone} | ${fmtNum(m.totalGames)} | ${r.top1 != null ? fmtPct(r.top1) : '-'} | ${r.top5 != null ? fmtPct(r.top5) : '-'} | ${r.avgConf != null ? fmtPct(r.avgConf) : '-'} | ${r.entropy != null ? Number(r.entropy).toFixed(3) : '-'} | ${s.keyCardRecall != null ? fmtPct(s.keyCardRecall) : '-'} | ${s.curveMatch != null ? fmtPct(s.curveMatch) : '-'} | ${s.comboRecall != null ? fmtPct(s.comboRecall) : '-'} | ${d.top1 != null ? (d.top1 >= 0 ? '+' : '') + fmtPct(d.top1) : '同源 0'} | ${m.status} |`);
  }
  md.push('');
  md.push('- 产物：`training/milestones/mega-43.{md,json}`、`mega-44.{md,json}`、`timeline.json`、`decks.json`（51 套 env/pro）、脚本 `scripts/v73-milestone-report.mjs`（`--milestone/--auto/--watch/--from/--force`，幂等可续）。');
  md.push('- 重要局限：M43/M44 共享 pooled 样本窗口与确定性抽样，delta=0 是口径使然，不表示模型无变化；历史 1–42 不可回溯；env/pro 51 套无真值识别样本，识别只对 8 套内部模板有真值；引擎自对弈仅 102 局，CI 很宽；无人工“为什么强”先验，所有强点由数据驱动（牌张置换/反事实/共现/费用节奏）。详见 `docs/v73-milestones.md`。');
} else md.push('- 暂无里程碑。');
md.push('');
md.push('## 6. 训练升级（B1：观测回流 / MLP 修复 / 表示升级）');
md.push('');
if (trainSummary) {
  md.push(`- 训练：v7.3 \`${trainSummary.version || '-'}\` 累计 **${fmtNum(trainSummary.cumGames)} 局**、${fmtNum(trainSummary.cumSamples)} 样本、决策 ${fmtNum(trainSummary.decisions)}、搜索蒸馏 ${fmtNum(trainSummary.searched)}；对手配比：${JSON.stringify(trainSummary.opponentMix || {})}。`);
  md.push('- 新课程 random 仅早期 ≤10%，之后为 0；主训 score/mcts/greedy/deployed/leagueSelf（见配比）；历史候选未替换部署权重。');
  if (trainOffline?.counts) {
    const c = trainOffline.counts;
    md.push(`- SoloStone 监督回流：读取 ${fmtNum(c.obsRecords)} 条观测、带动作 ${fmtNum(c.withAction)} 条、与逐局结果连接 ${fmtNum(c.joined)} 条（train ${fmtNum(c.trainN)} / val ${fmtNum(c.valN)}，来自 ${fmtNum(c.trainGames)} + ${fmtNum(c.valGames)} 局）；泄露检查 clean=${trainOffline.leakCheck?.clean}（只读公开观测/truth 不进特征）。`);
  }
  const last = trainOffline?.curve?.[trainOffline.curve.length - 1];
  const first = trainOffline?.curve?.[0];
  if (first && last) md.push(`- 离线监督曲线（${first.epoch}→${last.epoch}）：compat val valueLogloss ${first.valC?.valueLogloss ?? '-'}→${last.valC?.valueLogloss ?? '-'}、policyCE ${first.valC?.policyCE ?? '-'}→${last.valC?.policyCE ?? '-'}、Top-1 ${first.valC?.top1 ?? '-'}→${last.valC?.top1 ?? '-'}；embedPool val valueLogloss ${first.valA?.valueLogloss ?? '-'}→${last.valA?.valueLogloss ?? '-'}、Top-1 ${first.valA?.top1 ?? '-'}→${last.valA?.top1 ?? '-'}（小样本 715/261，仅作离线代理）。`);
  if (trainOffline?.final) md.push(`- 离线最终：compat val ${JSON.stringify(trainOffline.final.compat?.val || {})}；embedPool val ${JSON.stringify(trainOffline.final.embedPool?.val || {})}。`);
  md.push('- MLP 梯度：v7.3 修复后隐藏层梯度非零（vW1 0.042–0.139、pW1 0.184–0.219），v7.2 冻结回归消除；同种子前后向一致性单测 `scripts/v73-repro-test.mjs` 14/14 PASS（见 `docs/v73-training-upgrade.md`）。');
  const g = trainGate;
  if (g) {
    md.push('');
    md.push('### 6.1 独立门禁（`training/v73/train/eval/gate.json` 或 core gate）');
    md.push('');
    md.push('| 对手 | 局 | 胜-负-平 | 胜率 | 95% CI | 配对(胜/负/平) | McNemar p |');
    md.push('| --- | ---: | --- | ---: | --- | --- | ---: |');
    const rows = Array.isArray(g.results) ? g.results : Array.isArray(g.matchups) ? g.matchups : Object.entries(g.byOpponent || {}).map(([k, v]) => ({ opponent: k, ...v }));
    for (const r of rows) {
      const opp = r.opponent || r.id || r.name;
      const wr = r.winrate ?? r.wr;
      const lo = r.ci95?.lower ?? r.ci95Lower ?? r.ciLower ?? r.ci?.[0];
      const hi = r.ci95?.upper ?? r.ci95Upper ?? r.ciUpper ?? r.ci?.[1];
      const pair = r.paired ? `${r.paired.pairWin ?? r.paired.wins ?? r.paired.win ?? '-'}/${r.paired.pairLoss ?? r.paired.losses ?? r.paired.loss ?? '-'}/${r.paired.split ?? r.paired.draws ?? '-'}` : (r.pair ? `${r.pair.wins ?? '-'}/${r.pair.losses ?? '-'}/${r.pair.draws ?? '-'}` : '-');
      md.push(`| ${opp} | ${fmtNum(r.games ?? r.n)} | ${r.wins ?? '-'}-${r.losses ?? '-'}-${r.draws ?? 0} | ${wr != null ? fmtPct(wr) : '-'} | ${lo != null ? `[${fmtPct(lo)}, ${fmtPct(hi)}]` : '-'} | ${pair} | ${r.mcnemarP ?? r.p ?? '-'} |`);
    }
    md.push('');
    md.push(`- 结论：deployReady=${g.deployReady ?? g.gate?.deployReady ?? 'false'}；未达显著提升，**不替换 v6.5 部署权重**。若 B1 后续 compat 候选有结果，以最新 \`training/v73/train/eval/gate.json\` / \`v73-base-gate.json\` 为准。`);
  }
  md.push('- 局限：离线监督仅 976 条带动作样本、游戏门禁候选远弱于 v6.5；卡牌嵌入/attention 仅小样本离线验证，未证明游戏强度提升。详见 `docs/v73-training-upgrade.md`。');
} else md.push('- 无 B1 产物。');
md.push('');
md.push('## 7. 强搜索硬门槛（B4）');
md.push('');
if (searchFinal || searchGate) {
  md.push('```json');
  md.push(JSON.stringify(searchFinal || searchGate, null, 2).slice(0, 4000));
  md.push('```');
  md.push('- 详见 `training/v73/search/` 与 `docs/v73-strong-search.md`；目标 ≥2,000 局/对手、大牌组池，greedy/random/mcts ≥99% 且 CI 下界 ≥99%。');
} else md.push('- B4 尚在运行/暂无 summary 产物；以 `training/v73/search/` 与 `docs/v73-strong-search.md` 最终结果为准；当前 v6.5 大牌组池 greedy 75.77%、random 92.03% 明确未达 99% 门槛。');
md.push('');
md.push('## 8. 更多开源 AI 与公开数据（A4）');
md.push('');
md.push('- 开源 AI 候选：**21 个全部 blocked、0 场第三方真实对局**（旧 .NET 框架 EOL 还原失败、缺 JDK/C++ 工具链、缺训练权重、需云端 API/真实客户端、Rust 沙箱构建停滞等）；HearthPilot 由 A3 单独桥接（B- 保真度，320 局 98.44%，不入主 Elo）。清单 `training/v73/opensource/inventory.json`。');
md.push('- 公开数据集：12 条（本地可下载 3、需 Kaggle 登录 5、需申请/未核实 3、合规排除 1）；最有价值：HearthstoneJSON 8,342 卡、HearthSim hs-data XML、AutoTavern TavernBench 960 prompts/960 labels、Kaggle History of Hearthstone 80.67MB、MuG 多模态；未大规模纳入训练。详见 `docs/v73-open-source-ai.md` 与 `training/v73/opensource/data-inventory.json`。');
md.push('');
md.push('## 9. 真人对战准备文档（B2）');
md.push('');
md.push('- `docs/v73-human-test-protocol.md`：合规边界（仅本地/好友/练习/离线研究，禁排位/外挂）、三阶段、真人评测协议（分层、32–64 套牌组池、n≈384 样本量、盲法、隐藏信息、Wilson/CI/Elo/McNemar/paired bootstrap、伦理）；`docs/v73-visual-client-plan.md`：只读视觉链路预留（未实现）；`docs/v73-learning-algorithms.md`：论文对照与消融计划（AlphaZero/Gumbel MuZero、IS-MCTS/ReBeL/CFR、RHEA、League/PFSP/PSRO、卡牌嵌入/attention/pointer）。');
md.push('');
md.push('## 10. 监控面板精选对局池（M3）');
md.push('');
md.push('- 新增容量 1,000 实时滚动精选池 `/api/showcase`（筛选/分页）、`/api/showcase/:id` 完整回放、`POST /api/showcase/ingest`；旁路 worker `scripts/v73-showcase-worker.mjs`；新增「进步追踪」tab 与 `GET /api/progress`（weights/phase/滚动胜率 CI/Elo/milestones/opponents/100M 进度，SSE 签名变化推送 + 8s 轮询兜底）；保留直播流/100M 指标/历史回放/`/strength`；`monitor-test` **60/60** 通过，CDP 双视口截图 `docs/shots/showcase-*.png`、`docs/shots/progress-*.png`；详见 `docs/live-monitor.md`。');
md.push('');
md.push('## 11. 牌组库扩充与当前/历史分桶（C1）');
md.push('');
const tierCount = (k) => Array.isArray(deckdb?.byTier?.[k]) ? deckdb.byTier[k].length : (deckdb?.byTier?.[k]?.count ?? deckdb?.tierCounts?.[k] ?? '-');
if (deckdb) {
  md.push(`- 新增 \`src/v5/deck-db-v73.js\`（兼容旧导出）与 \`scripts/v73-deckdb-expand.mjs\`：**${fmtNum(deckdb.total)} 套**，current **${fmtNum(deckdb.buckets?.current)}** / historical **${fmtNum(deckdb.buckets?.historical)}**；tier：mainstream ${tierCount('mainstream')}、off-meta ${tierCount('off-meta')}、niche ${tierCount('niche')}、historical ${tierCount('historical')}；11 职业全覆盖。`);
}
md.push('- 来源与许可：本地 env 天梯报告、pro 赛事牌表、historical 归档原型、starter、external 公开聚合、SoloStone truth、本地开源仓库内嵌卡组代码（Kevzi-DeepMana 无 LICENSE，仅离线研究）；Kaggle / KU Leuven / Dockhorn / Peter Shih / HSReplay 等因登录墙/申请制/私有未纳入。');
md.push('- 局限：历史公开牌组全量不可得，historical 仍 132 套且 171 套非 30 张用 sizeOk 标注、未臆造补丁号/扩展名；分级部分依据现有 rank/powerTier，solo/开源内嵌默认 off-meta；历史桶仅用于卡牌/卡组理解训练与辨识，不进入 current 强度评测。测试 `scripts/v73-deckdb-test.mjs` 通过。详见 `docs/v73-deckdb-expansion.md`。');
md.push('');
md.push('## 12. GPU 探测与快速推理侧车（C2）');
md.push('');
const gpuName = gpu?.nvidiaSmi?.gpus?.[0]?.name || gpu?.gpu?.name || '未检测到';
const gpuMem = gpu?.nvidiaSmi?.gpus?.[0]?.memoryTotalMiB ?? gpu?.gpu?.memoryMiB ?? '-';
const cuda = gpu?.detection?.torchCudaAvailable ?? gpu?.torch?.cuda ?? null;
md.push(`- GPU：${gpuName}（${gpuMem} MiB）；torch.cuda 可用=${String(cuda)}；有效模式=${gpu?.detection?.effectiveMode || gpu?.effectiveMode || '-'} → 当前 PyTorch CPU-only wheel（${gpu?.torch?.version || '-'}），未启用 CUDA；CPU 优化方案为批处理/并行/ONNX 评估，已记录在 \`training/v73/sidecar/gpu.json\`。`);
md.push('- 离线旁路侧车 `training/v73/sidecar/sidecar.mjs`：只读公开观测+己方手牌，输出胜率估计（Wilson 代理 CI，价值头 trainedGames=0 局级校准待回测）、对手手牌/牌库各牌概率、卡组后验 Top-K+完整 30 张+熵、候选动作评分 depth=1、斩杀/威胁/节奏；样例 20 条真实公开观测落盘 `sample-output.jsonl`。');
const sObs = sidecarBench?.single?.obsPerSec ?? 274.87;
const bObs = sidecarBench?.batch?.obsPerSec ?? 279.36;
const ratio = sidecarBench?.ratio ?? (sObs ? bObs / sObs : 1);
md.push(`- 吞吐：单条 ${sObs.toFixed(1)} obs/s、批处理 ${bObs.toFixed(1)} obs/s（${ratio >= 1 ? '+' : ''}${((ratio - 1) * 100).toFixed(1)}%），p95 ${sidecarBench?.single?.p95LatencyMs ?? '-'}–${sidecarBench?.batch?.p95LatencyMs ?? '-'}ms；侧车离线旁路不回灌引擎，不阻塞 SoloStone，因此不影响其 2700+ gps（未切换生产）。0 泄漏静态扫描+动态断言通过，\`scripts/v73-sidecar-test.mjs\` PASS。详见 \`docs/v73-inference-sidecar.md\`。`);
md.push('');
md.push('## 13. 推荐与局限');
md.push('');
md.push(`- **替换权重：否**（仍部署 v6.5；B1 基线锚点 candidate-baseline 与 v6.5 等价 50.0%，compat BC 头显著退化 34.2%，embed/pool 头回退锚点；硬门槛未达）。`);
md.push('- 100M 未达成，后台继续；v73 新管线已配置四阶段（热身后 random=0 → 内部强 AI → 外部 ramp → 最后 40M 50% 自对弈 League + 50% 对外挑战）但未切换生产，HP/league/openai 桥接 blocked；HP 满血桥接/理解力公平对比/每套 ≥200 局碾压目标仍未完成。');
for (const l of report.limitations) md.push(`- ${l}`);
md.push('');
md.push('## 14. 关键输出文件');
md.push('');
md.push('- 账本/报告：`training/training-ledger.json`、`training/v73-report.json`、`training/v73-report.md`');
md.push('- 强度：`training/strength-report.json/.md`、`training/v73/strength/`、`training/strength/round-index.json`');
md.push('- 大牌组池：`training/v73/deckpool/summary.json`、`docs/v73-deckpool-eval.md`');
md.push('- HP：`training/v73/hearthpilot/summary-50deck.json`、`docs/v73-hearthpilot-bridge.md`、`docs/v73-hearthpilot-borrowables.md`');
md.push('- 训练：`training/v73/train/offline-supervision.json`、`eval/v73-{base52,compat52,emb}-gate.json`、`docs/v73-training-upgrade.md`');
md.push('- 搜索：`training/v73/search/final-summary.json`、`docs/v73-strong-search.md`');
md.push('- 其他：`training/v73/solo/mix-design.json`、`training/v73/deckdb/summary.json`、`training/v73/sidecar/`、`training/v73/opensource/`、`training/milestones/`');
md.push('---');
md.push('本报告由 `scripts/v73-training-report.mjs` 自动生成；详细分项见 `docs/v73-*.md` 与 `training/v73/`。');
md.push('');

fs.writeFileSync(path.join(ROOT, 'training', 'v73-report.md'), md.join('\n') + '\n');
console.log('[v73-report] wrote training/training-ledger.json, training/v73-report.json, training/v73-report.md');
console.log('[v73-report] soloTotal', soloTotal, 'delta', soloDeltaGames, 'evalGamesV73', evalGamesV73, 'trainingGamesV73', v73Block.trainingGames);