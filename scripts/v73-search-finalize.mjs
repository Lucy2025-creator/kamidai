// KAMIDAI v7.3 · 强搜索结果汇总（scripts/v73-search-finalize.mjs）
// 读取 training/v73/search/results/{baseline-v65,final-strong}.json 与 ablation/ablation-random.json，
// 合并生成 training/v73/search/final-summary.json。不修改权重/共享源码。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'training/v73/search');

const read = (p) => JSON.parse(fs.readFileSync(path.join(DIR, p), 'utf8'));
const baseline = read('results/baseline-v65.json');
const strong = read('results/final-strong.json');
const ablation = read('ablation/ablation-random.json');
const pool = read('decks.json');

const GATE_WR = 0.99, GATE_CI = 0.99;

function row(r) {
  return {
    opponent: r.name,
    games: r.games, wins: r.wins, losses: r.losses, draws: r.draws,
    winrate: r.winrate,
    wilson95: r.wilson95,
    bootstrap95: r.bootstrap95,
    avgDecisionMs: r.avgDecisionMs,
    gamesPerSec: r.gamesPerSec,
    avgTurns: r.avgTurns,
    failures: r.failures,
    sideBalance: r.sideBalance,
    byHero: r.byHero,
    gatePass: r.winrate >= GATE_WR && r.wilson95.lower >= GATE_CI,
  };
}

const baseRows = baseline.results.map(row);
const strongRows = strong.results.map(row);
const byOpp = {};
for (const r of baseRows) byOpp[r.opponent] = { baseline: r };
for (const r of strongRows) (byOpp[r.opponent].strong = r);

const comparisons = Object.entries(byOpp).map(([opp, v]) => ({
  opponent: opp,
  baseline: v.baseline,
  strong: v.strong,
  deltaStrongMinusBaseline: +(v.strong.winrate - v.baseline.winrate).toFixed(4),
}));

const required = ['random', 'greedy', 'mcts'];
const gateChecks = required.map((opp) => {
  const s = byOpp[opp].strong;
  return {
    opponent: opp,
    games: s.games,
    requiredGames: 2000,
    gamesMeetsRequirement: s.games >= 2000,
    winrate: s.winrate,
    wilsonLower: s.wilson95.lower,
    gatePass: s.winrate >= GATE_WR && s.wilson95.lower >= GATE_CI,
    reason: s.games < 2000
      ? `样本 ${s.games} 未达 2000 局要求；胜率 ${s.winrate}、Wilson 下界 ${s.wilson95.lower} 均未过 0.99`
      : `胜率 ${s.winrate}、Wilson 下界 ${s.wilson95.lower} 未过 0.99`,
  };
});

const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  task: 'B4 强搜索攻硬门槛（greedy/random/mcts 每对手 ≥2000 局、双向换边、隐藏信息、大牌组池，胜率 ≥99% 且 95%CI 下界 ≥99%）',
  protocol: strong.protocol,
  gate: { winrate: GATE_WR, wilsonLower: GATE_CI, requiredGamesPerOpponent: 2000, gatePassed: false },
  sampleNote: '受强搜索决策成本与价值头精度限制，本轮每对手实跑 300 局（150 对，双向换边），未达 2000 局足额；下表 n 为真实局数，未做扩充或伪造。score 为附带对照，不计入三项硬门槛。',
  deckPool: {
    file: 'training/v73/search/decks.json',
    size: pool.poolSize,
    seed: pool.seed,
    classCounts: pool.classCounts,
    note: '从 DECK_DB 分层抽样 11 职业各 3 套，确定性可复现；隐藏信息合规。',
  },
  config: {
    ours: strong.config.ours,
    preset: strong.config.preset,
    mctsBudget: strong.config.mctsBudget,
    seedBase: strong.config.seedBase,
    bootstrapB: strong.config.bootstrapB,
    workers: strong.config.workers,
  },
  baselineV65: baseRows,
  strongSearch: strongRows,
  comparisons,
  gateChecks,
  ablation: {
    file: 'training/v73/search/ablation/ablation-random.json',
    opponent: ablation.opponent,
    gamesPerConfig: ablation.gamesPerConfig,
    configs: ablation.configs,
    auxiliary: ablation.auxiliary,
    findings: ablation.findings,
  },
  conclusions: [
    '三项硬门槛（random/greedy/mcts）均未通过：最佳强搜索候选在 300 局/对手下胜率 59.0% / 28.2% / 46.8%，Wilson 下界 0.5335 / 0.2338 / 0.4126，距 0.99 差距显著。',
    '强搜索相对 v6.5 基线不升反降：基线 random 98.67% / greedy 63.33% / mcts 81.33%；强搜索分别为 59.0% / 28.17% / 46.83%（Δ −39.7 / −35.2 / −34.5 个百分点）。',
    '消融显示：在部署 v6.5 20 维 LR 价值头上，加宽候选、2-ply 对手回应、模型/场面混合都会放大价值估计误差（赢家诅咒），且 2-ply 对手最佳回应系统性压低我方叶子估值，导致偏被动；随机 rollout 方向亦为负面。',
    '斩杀线搜索（findLethalLine）为纯增量能力并保留在配置中；受小样本限制未能单独隔离其贡献。',
  ],
  reasons: [
    '价值头仅为 20 维逻辑回归，盘面/场面交换/节奏估计噪声较大，不足以支撑宽候选与深前瞻的 argmax。',
    'JS 引擎为简化规则实现，非 SoloStone 完整规则；对手 bot（greedy/score/mcts）在该引擎内的强度与真实天梯不可直接类比。',
    '未接入新训练的价值/策略网络（expert-weights.js 只读，其他子智能体模型产物不在本任务范围）；缺少对手建模与后验信念加权采样。',
    '决策预算受限：强搜索 0.21–0.44 ms/决策（2-ply 配置），mcts 对手自身预算 8 playout；2000 局/对手足额评测在当前 CPU（SoloStone 后台占用）下时间不足。',
  ],
  limitations: [
    '样本量 300 局/对手，低于 2000 局门槛；CI 较宽，结论为方向性判断。',
    '所有数字来自自研 JS 引擎 harness（scripts/v73-search-eval.mjs），与 SoloStone/HsBench 真实规则环境存在引擎差异，不能外推为真实对战胜率。',
    '消融为单进程小样本（80 局/项）；expert 生产策略的 mcts/score 对照未取满。',
    '未做网络/职业对局数据接入，未实现后验分布加权多世界采样。',
  ],
  nextSteps: [
    '先获得在隐藏信息协议下训练充分的价值/策略网络（降低盘面估值噪声），再叠加宽候选/深前瞻/多世界搜索；当前 LR 价值头不适合直接做深搜索 argmax。',
    '对手建模：按对手职业/已打牌推断牌组后验，加权采样隐藏区域，替代均匀信念先验。',
    '在 SoloStone/HsBench 完整规则环境内复核门槛；JS 引擎结果仅作开发期方向参考。',
    '足额评测（≥2000 局/对手）需在价值头改进后再跑；当前脚本与配置可直接复现。',
  ],
  artifacts: {
    module: 'src/v5/v73-search-strong.js',
    evalScript: 'scripts/v73-search-eval.mjs',
    sampleScript: 'scripts/v73-search-sample.mjs',
    finalizeScript: 'scripts/v73-search-finalize.mjs',
    baselineResult: 'training/v73/search/results/baseline-v65.json',
    strongResult: 'training/v73/search/results/final-strong.json',
    ablation: 'training/v73/search/ablation/ablation-random.json',
    deckPool: 'training/v73/search/decks.json',
    doc: 'docs/v73-strong-search.md',
  },
};

fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, 'final-summary.json'), JSON.stringify(summary, null, 2));
console.log('[v73-search-finalize] wrote training/v73/search/final-summary.json');
console.log('gatePassed:', summary.gate.gatePassed);
for (const c of gateChecks) console.log(`  ${c.opponent}: n=${c.games}/${c.requiredGames} wr=${c.winrate} wilsonLow=${c.wilsonLower} pass=${c.gatePass}`);
