// v7.2 收尾汇总：由 state.json + 候选 + 独立评测 JSON 生成 summary.json（不重跑对局、不改统计口径）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'training/v72/rl');
const state = JSON.parse(fs.readFileSync(path.join(OUT, 'state.json'), 'utf8'));
const cand = JSON.parse(fs.readFileSync(path.join(OUT, 'candidate.json'), 'utf8'));

const readEval = (p) => {
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp)) return null;
  const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return {
    file: p, policyKind: j.model?.policyKind, policyModelUsed: j.model?.policyModelUsed, mlpParams: j.model?.mlpParams,
    results: (j.results || []).map((r) => ({ name: r.name, games: r.games, wins: r.wins, losses: r.losses, draws: r.draws, winrate: r.winrate, ci: r.ci })),
    gate: j.gate,
  };
};
const evalMlp = readEval('training/v71/eval/v72-candidate.json');
const evalVmodel = readEval('training/v71/eval/v72-candidate-vmodel2.json');

const prevResult = (evalMlp?.results || []).find((r) => r.name === 'prev-model');
const summary = {
  version: 'v7.2',
  generatedAt: new Date().toISOString(),
  lineage: '模型热启动自 training/v71/train/candidate.json（v71 累计 600,000 局）；本目录累计为 v7.2 新增对局。',
  targetGames: 1000000,
  workers: 8,
  iterations: state.iter,
  elapsedSec: Math.round(state.elapsedSec || 0),
  cumGames: state.cumGames,
  cumSamples: state.cumSamples,
  decisions: state.decisions,
  searched: state.searched,
  gamesPerSec: state.cumGames ? +(state.cumGames / Math.max(1, state.elapsedSec)).toFixed(2) : 0,
  searchRatio: 0.04,
  search: cand.search,
  opponentMix: cand.opponentMix,
  opponentRecord: state.opp,
  buffer: { value: state.buffer.vF.length, policy: state.buffer.pF.length },
  history: state.history.map((h) => ({ ...h })),
  candidate: path.join(OUT, 'candidate.json'),
  modelCapacity: {
    stateDim: cand.policyModel.stateDim, actionDim: cand.policyModel.actionDim, hidden: cand.policyModel.hidden,
    policyHead: cand.policyModel.arch, valueHead: '20→24→1 sigmoid', compatVModel: '20 维 LR bias+w', mlpParams: evalMlp?.mlpParams,
  },
  evalMlp, evalVmodel,
  deployReady: false,
  gate: evalMlp?.gate || null,
  notes: [
    '独立 1000 局头对头评测（双向换边、隐藏信息）：候选在 MLP 策略头与 vModel(LR) 两分支均接近随机水平，对部署 v6.5 权重 0.0185，未达门禁，保留 expert-weights.js 不替换。',
    '训练内对手分项记录（opp）与独立评测结果方向不一致：训练侧记高分胜 greedy/score/mcts，但独立评测同口径 bot 近零胜率；本 summary 以独立评测为准，该偏差列为未决问题，未据此声称训练增益。',
    '续训未跑满目标：预算 2400s 内完成 200,000 局（+v71 600,000 谱系）；iter5 批次未在预算内完成检查点，其部分对局未计入 cumGames。',
    'replay buffer 已随 state.json 落盘并可 resume 恢复（vF/pF 计数见上）；旧结构向后兼容。',
  ],
};
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
console.log('[summary] cumGames=' + summary.cumGames + ' samples=' + summary.cumSamples + ' decisions=' + summary.decisions + ' searched=' + summary.searched + ' deployReady=' + summary.deployReady);
