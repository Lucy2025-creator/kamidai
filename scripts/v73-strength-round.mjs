// KAMIDAI v73 · 轮次 Elo 版本化 CLI
//
// 每轮新权重产生后：以上一轮冠军权重为新基准线，跑完整直接对局矩阵（新权重 vs 上一版权重、
// 历史世代权重、所有 bot、HearthPilot（若有真实对局）），重新拟合 Bradley–Terry Elo + 95%CI，
// 记录“相对上一代”的 Elo 变化与直接头对头胜率/CI/p。
//
// 用法：
//   · 归档当前榜为 round-1（无新候选时）：
//       node scripts/v73-strength-round.mjs
//   · 追加新候选为 round N：
//       node scripts/v73-strength-round.mjs --candidate training/v7x/train/candidate.json --round 2 \
//           --label "v7.x 候选" --mode vModel --games 4 --workers 4
//
// 档案：training/strength/elo-round-<N>.json；索引 training/strength/round-index.json。
// 诚实约束：没有新权重时只归档当前/上一轮基线，不伪造多轮迭代；HearthPilot 0 局不入榜。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleStrength, archiveRound, loadRoundIndex, findRecord, headToHead } from './v73-strength-model.mjs';
import { NODES, runPair, DECKS } from './v73-strength-bench.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseArgv() {
  const argv = process.argv.slice(2);
  const cli = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const v = argv[i + 1];
      if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
    }
  }
  return cli;
}

function rel(p) { return path.isAbsolute(p) ? path.relative(ROOT, p) : p; }

async function main() {
  const cli = parseArgv();
  const games = Number(cli.games || 4);
  const workers = Number(cli.workers || 4);
  const minGames = games * DECKS.split(',').length * DECKS.split(',').length * 2;
  const index = loadRoundIndex();

  let candidateId = null;
  if (cli.candidate) {
    const weightsRel = rel(cli.candidate);
    const mode = ['vModel', 'mlp', 'legacy16'].includes(cli.mode) ? cli.mode : 'vModel';
    candidateId = cli.label || path.basename(weightsRel, '.json');
    NODES[candidateId] = {
      kind: 'model', weights: weightsRel, mode, caliber: mode === 'legacy16' ? '16' : '20',
      label: candidateId,
    };
    console.log(`[round] 注册候选节点 ${candidateId} · ${weightsRel} · mode=${mode}`);
  }

  // 新候选需要打的对子：vs 历史版本节点 + 所有 bot。已有记录则复用。
  if (candidateId) {
    const historyVersions = Object.keys(NODES).filter((k) => k !== candidateId && NODES[k].kind === 'model');
    const bots = ['random', 'greedy', 'score', 'mcts'];
    const pairs = [...historyVersions.map((v) => [candidateId, v]), ...bots.map((b) => [candidateId, b])];
    let seed = 90000;
    for (const [a, b] of pairs) {
      const res = await runPair(a, b, games, workers, minGames, seed += 1000);
      if (!res.ok) console.warn(`[round] 对子未完成：${a} vs ${b} · ${res.error}`);
    }
  }

  const payload = assembleStrength();

  const prev = index.index.length ? index.index[index.index.length - 1] : null;
  const round = Number(cli.round || (prev ? prev.round + 1 : 1));

  let vsPrevious = null;
  if (prev) {
    const prevTop = prev.topNode?.id || 'v6.5';
    const h = findRecord(payload, candidateId || prevTop, prevTop);
    if (h) {
      const oriented = h.a === prevTop ? { ...h, a: h.b, b: h.a, wins: h.losses, losses: h.wins } : h;
      const hh = headToHead(oriented, prevTop);
      vsPrevious = {
        previousChampion: prevTop,
        eloDelta: payload.highestVersion ? Number((payload.highestVersion.elo - (prev.topNode?.elo ?? payload.highestVersion.elo)).toFixed(1)) : null,
        h2h: { winrate: hh.winrate, bootstrapCi: hh.bootstrapCi, mcnemar: hh.mcnemar, games: hh.games, clusters: hh.clusters },
      };
    } else {
      vsPrevious = { previousChampion: prevTop, note: '候选与上一冠军暂无直接对局记录' };
    }
  }

  const record = archiveRound(payload, round, {
    note: candidateId ? `追加候选 ${candidateId} 的第 ${round} 轮直接对局矩阵与 BT 重拟合。` : `第 ${round} 轮当前榜归档（无新候选，基线如实标注）。`,
    vsPrevious,
  });

  console.log(`[round] 已归档 elo-round-${round}.json · 节点 ${record.nodes.length} · 完成度 ${record.completeness.totalPairs}/${record.completeness.expectedPairs}`);
  if (vsPrevious) console.log(`[round] 相对上一代：${JSON.stringify(vsPrevious.h2h || vsPrevious.note)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
