// 由训练 state.json + candidate.json 收尾生成 summary.json（不重跑对局、不改统计口径）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'training/v71/train');
const state = JSON.parse(fs.readFileSync(path.join(OUT, 'state.json'), 'utf8'));
const cand = JSON.parse(fs.readFileSync(path.join(OUT, 'candidate.json'), 'utf8'));

const elapsedSec = Math.round(state.elapsedSec || 0);
const summary = {
  version: 'v7.1',
  generatedAt: new Date().toISOString(),
  targetGames: 1000000,
  workers: '22（iter1-2）→ 10（iter3-6，为 SoloStone 让出约 12 核）',
  iterations: state.iter,
  elapsedSec,
  cumGames: state.cumGames,
  cumSamples: state.cumSamples,
  decisions: state.decisions,
  searched: state.searched,
  searchRatio: 0.02,
  gamesPerSec: state.cumGames ? +(state.cumGames / Math.max(1, elapsedSec)).toFixed(2) : 0,
  search: cand.search,
  opponentMix: cand.opponentMix,
  opponentRecord: state.opp,
  history: state.history.map((h) => ({ ...h })),
  candidate: path.join(OUT, 'candidate.json'),
  config: { lr: 0.03, epochs: 4, batch: 256, lambda: 1.0, epsilon: 0.08, valueCap: 300000, policyCap: 200000, sampleCapPerWorker: 8000 },
  modelCapacity: {
    stateDim: cand.policyModel.stateDim,
    actionDim: cand.policyModel.actionDim,
    hidden: cand.policyModel.hidden,
    policyHead: cand.policyModel.arch,
    valueHead: '20→24→1 sigmoid（MLP）',
    compatVModel: '20 维线性 bias+w，供现有脚本按 v70 口径加载',
    supportsPolicyModel: true,
  },
  evaluationProtocol: '隐藏信息：特征仅用公开观测 + 己方手牌，不读对手手牌/牌库/英雄牌/奥秘身份；确定性 seed；双向换边；牌池仅原版 11 职业。训练内评测为小样本（每对照 12–16 局，双向换边），95% 置信区间很宽，胜负差不构成统计显著结论。',
  runNote: '本次训练按两阶段吞吐设计：A 快速混合对抗（每步仅策略头前向，不克隆/不重搜索），B 搜索蒸馏（按 2% 比例对真实决策位置跑 depth2/width6/budget6/多世界 PUCT，visit 分布作 policy 软标签）。iter1-2 用 22 workers；iter3 起因 SoloStone 常驻争抢 24 核，按主控指令降至 10 workers。运行在 3300s 止损预算内于 iter6 自然停在检查点；iter7 已启动但未在预算内完成批次，其部分对局未计入 cumGames。最终真实完成对局 600000 / 目标 1000000（未跑满，此处为真实计数，非估算）。',
  knownLimitations: [
    '续跑（--resume）不持久化 replay buffer：state.json 旧格式未保存 vF/vY/pF/pActs/pPi，重启后缓冲重建为空；cumGames/cumSamples/history/opp 等统计量保留。',
    '训练内对照样本量小（vsQuick/vsPrev/vsScore/vsGreedy/vsMcts 各 12–16 局），vsPrev 多为 0.50 附近，与 v70 平台期现象一致；需独立大样本评测才能判定真实提升。',
    '每迭代仅 4 epochs × 256 batch 的 SGD，相对回放缓冲抽样偏保守；价值目标为终局 ±1（平局 0.5），策略目标为搜索 visit 分布（非搜索步用模型先验软分布）。',
    '搜索蒸馏预算有限：depth2/width6/budget6/worlds1，PUCT 先验来自策略头，未做后验确定化多信念采样；未接入外部预训练权重（本机无 HearthPilot 等 checkpoint）。',
    '评测策略口径：trainer 主线程用轻量策略头 argmax（不做重搜索）；候选的 PUCT 搜索强度对照由独立评测脚本另行完成，本 summary 未把搜索对局计入胜率。',
  ],
};

fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
console.log('[summary] cumGames=' + summary.cumGames + ' cumSamples=' + summary.cumSamples + ' decisions=' + summary.decisions + ' searched=' + summary.searched + ' elapsedSec=' + summary.elapsedSec);
