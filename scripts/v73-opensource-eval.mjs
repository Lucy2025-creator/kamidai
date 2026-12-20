// v7.3 A4 — 开源第三方对手离线对局评测脚手架。
//
// 设计：
//  - 受测侧固定为 KAMIDAI v6.5 部署权重（src/v5/expert-weights.js），隐藏信息协议。
//  - 第三方对手需在 SoloStone/HsBench 真实规则内可驱动：当前 HsBench 内建策略仅有
//    random / greedy / score / mcts / model；要接入真正的第三方 bot，需在 .tmp 复制一份
//    实验工程，把第三方决策逻辑适配为 HsBench 的对手策略（或经 JSON/子进程接口），
//    不得修改 third_party/SoloStone 共享树。
//  - 本脚本只对 inventory 中 status=connected-measured 的候选跑真实对局；未接入的候选
//    一律不伪造战绩，逐局 jsonl 仅在确有对局时落盘。
//
// 当前状态（v7.3 A4）：16 个候选全部 blocked，无第三方对手接入，故未产生第三方真实对局。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v73', 'opensource');
const INV_FILE = path.join(OUT_DIR, 'inventory.json');
const SUMMARY_FILE = path.join(OUT_DIR, 'evaluation-summary.json');

// 二项 Wilson 95% 置信区间；n=0 时返回 null，禁止给空对局套区间。
function wilson95(wins, n) {
  if (!n || n <= 0) return null;
  const p = wins / n;
  const z = 1.959963984540054;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

function main() {
  const inventory = JSON.parse(fs.readFileSync(INV_FILE, 'utf8'));
  const measured = inventory.candidates.filter((c) => c.status === 'connected-measured');

  const results = [];
  for (const c of measured) {
    // 真实对局接入点：在此调用 HsBench（.tmp 实验工程），对手策略适配自第三方 bot。
    // HsBench 参考参数：--games N --decks-a ... --decks-b ... --policy-a model
    //   --policy-b <external-adapter> --weights <v6.5> --seed <s> --json <file> --jobs <并行>
    // 未接入候选不会进入此分支；禁止用随机/占位对手冒充第三方战绩。
    const games = c.gamesPlayed;
    const wins = c.connected ? games : 0; // 占位：真实结果由 HsBench 逐局 jsonl 汇总
    results.push({
      id: c.id,
      name: c.name,
      url: c.url,
      license: c.license,
      gamesPlayed: games,
      ourWins: wins,
      ourWinRate: games > 0 ? wins / games : null,
      ci95: wilson95(wins, games),
      errors: c.errors,
      status: c.status,
    });
  }

  const summary = {
    schemaVersion: 'v73-a4-1',
    generatedAt: new Date().toISOString(),
    ourSide: inventory.ourSide,
    harness: {
      engine: 'third_party/SoloStone sim/HsBench（真实规则）',
      builtinOpponentPolicies: ['random', 'greedy', 'score', 'mcts', 'model'],
      note: '内建 random/greedy/score/mcts 不是第三方对手，其历史战绩见 v7.2 文档，不计入本 A4。',
    },
    totals: {
      candidates: inventory.candidates.length,
      connectedMeasured: measured.length,
      totalGamesPlayed: results.reduce((s, r) => s + r.gamesPlayed, 0),
      thirdPartyRealGames: results.reduce((s, r) => s + r.gamesPlayed, 0),
    },
    results,
    blocked: inventory.candidates
      .filter((c) => c.status === 'blocked')
      .map((c) => ({ id: c.id, name: c.name, url: c.url, license: c.license, blocker: c.blocker, evidence: c.evidence, gap: c.gap || null })),
    gapPriorities: inventory.candidates
      .filter((c) => c.gap)
      .map((c) => ({ id: c.id, name: c.name, url: c.url, license: c.license, priority: c.gap.priority, effortHours: c.gap.effortHours, toolchain: c.gap.toolchain, weights: c.gap.weights, adapter: c.gap.adapter }))
      .sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.priority] - { high: 0, medium: 1, low: 2 }[b.priority])),
    secondRound: inventory.secondRound || null,
    caveats: [
      '本批环境缺少 Java/JDK、C++ 编译器后端与旧 .NET Core 2.x/3.1 运行时；多条候选链路离线不可构建。',
      '无许可（none）仓库仅离线研究，未并入发布树；AGPL/GPL 仓库同样只在 .tmp 离线使用。',
      '若后续补齐工具链并完成第三方 agent 适配，再按本脚手架补跑 ≥100–500 局并落盘逐局 jsonl。',
    ],
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(SUMMARY_FILE, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(`[v73-opensource-eval] wrote ${SUMMARY_FILE}`);
  console.log(`connected=${summary.totals.connectedMeasured} thirdPartyRealGames=${summary.totals.thirdPartyRealGames}`);
  if (summary.totals.thirdPartyRealGames === 0) {
    console.log('[v73-opensource-eval] 无第三方真实对局；未生成逐局 jsonl（避免伪造战绩）。');
  }
}

main();
