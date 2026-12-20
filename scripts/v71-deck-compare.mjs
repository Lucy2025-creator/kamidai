// KAMIDAI v7.1 · 汇总基线 vs 新版评测，生成 eval.json 与 eval-table.md
// 读取 training/v71/deck/eval-baseline.json（改动前）与 eval-new.json（改动后），
// 计算分阶段 / 分库内·OOD 的指标差（new − baseline）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v71', 'deck');

const b = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'eval-baseline.json'), 'utf8'));
const n = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'eval-new.json'), 'utf8'));

const METRICS = ['top1', 'top5', 'entropy', 'accuracy', 'recall', 'jaccard', 'predRecall', 'predJaccard', 'predAccuracy', 'strictRecall', 'strictJaccard'];
const STAGES = n.revealPoints;

function delta(rowsB, rowsN) {
  const out = {};
  for (const stage of STAGES) {
    out[stage] = {};
    for (const m of METRICS) {
      const bv = rowsB[stage] ? rowsB[stage][m] : null;
      const nv = rowsN[stage] ? rowsN[stage][m] : null;
      out[stage][m] = { baseline: bv, new: nv, diff: bv == null || nv == null ? null : +(nv - bv).toFixed(4) };
    }
  }
  return out;
}

const report = {
  generatedAt: new Date().toISOString(),
  counts: n.counts,
  revealPoints: STAGES,
  overall: delta(b.byPoint, n.byPoint),
  library: delta(b.bySplit.library, n.bySplit.library),
  ood: delta(b.bySplit.ood, n.bySplit.ood),
  gap: {
    baseline: { beliefWinrate: b.gap.beliefWinrate, oracleWinrate: b.gap.oracleWinrate, randomWinrate: b.gap.randomWinrate, gapOracleBelief: b.gap.gapOracleBelief, inferenceValue: b.gap.inferenceValue },
    new: { beliefWinrate: n.gap.beliefWinrate, oracleWinrate: n.gap.oracleWinrate, randomWinrate: n.gap.randomWinrate, gapOracleBelief: n.gap.gapOracleBelief, inferenceValue: n.gap.inferenceValue },
    diff: {
      gapOracleBelief: +(n.gap.gapOracleBelief - b.gap.gapOracleBelief).toFixed(4),
      inferenceValue: +(n.gap.inferenceValue - b.gap.inferenceValue).toFixed(4),
    },
    note: b.gap.note,
  },
  timing: {
    baseline: b.timingMs, new: n.timingMs,
    diff: { median: +(n.timingMs.median - b.timingMs.median).toFixed(4), p95: +(n.timingMs.p95 - b.timingMs.p95).toFixed(4) },
  },
  customDeck: n.customDeck,
  model: n.model,
  method: n.method,
};

fs.writeFileSync(path.join(OUT_DIR, 'eval.json'), JSON.stringify(report, null, 2), 'utf8');

// Markdown 表格
const fmt = (v) => v == null ? '—' : (typeof v === 'number' ? v.toFixed(4) : String(v));
const sign = (v) => v == null ? '' : (v > 0 ? `+${v.toFixed(4)}` : v.toFixed(4));
function sectionTable(title, rows) {
  let md = `### ${title}\n\n| 阶段 | 指标 | 基线 | 新版 | Δ(新−基) |\n|---|---|---|---|---|\n`;
  for (const stage of STAGES) {
    for (const m of METRICS) {
      const r = rows[stage][m];
      md += `| ${stage} | ${m} | ${fmt(r.baseline)} | ${fmt(r.new)} | ${sign(r.diff)} |\n`;
    }
  }
  return md + '\n';
}

let md = `# v7.1/v7.2 对手卡组推断 / 整局识别 评测对比\n\n`;
md += `样本量：solo=${n.counts.solo}，legacy=${n.counts.legacy}，engine=${n.counts.engine}，variants=${n.counts.variants}；library=${n.counts.library}，ood=${n.counts.ood}（held-out=${n.counts.heldOutDecks}）。\n\n`;
md += `## 总体\n\n` + sectionTable('总体（库内+OOD 混合）', report.overall);
md += `## 库内（library，真实牌组在候选池中）\n\n` + sectionTable('库内', report.library);
md += `## 库外（OOD，候选池排除留出牌组；deckId 命中不适用，card-level / 完整预测牌组为准）\n\n` + sectionTable('OOD', report.ood);
md += `## 决策胜率 gap 与推断价值\n\n`;
md += `| 指标 | 基线 | 新版 | Δ |\n|---|---|---|---|\n`;
md += `| oracle−belief gap | ${fmt(report.gap.baseline.gapOracleBelief)} | ${fmt(report.gap.new.gapOracleBelief)} | ${sign(report.gap.diff.gapOracleBelief)} |\n`;
md += `| belief−random 推断价值 | ${fmt(report.gap.baseline.inferenceValue)} | ${fmt(report.gap.new.inferenceValue)} | ${sign(report.gap.diff.inferenceValue)} |\n\n`;
md += `## 推断耗时（ms）\n\n| 口径 | 基线 | 新版 | Δ |\n|---|---|---|---|\n`;
md += `| 中位 | ${fmt(report.timing.baseline.median)} | ${fmt(report.timing.new.median)} | ${sign(report.timing.diff.median)} |\n`;
md += `| p95 | ${fmt(report.timing.baseline.p95)} | ${fmt(report.timing.new.p95)} | ${sign(report.timing.diff.p95)} |\n\n`;
const cd = n.customDeck || {};
md += `## 自定义卡组画像（customDeck，n=${cd.decks ?? 0}）\n\n`;
md += `| 指标 | 数值 |\n|---|---|\n`;
md += `| 字段完整率 | ${fmt(cd.fieldCompleteness)} |\n`;
md += `| 曲线识别正确率 | ${fmt(cd.curveAccuracy)} |\n`;
md += `| 类型识别正确率 | ${fmt(cd.typeAccuracy)} |\n`;
md += `| 协同自洽率 | ${fmt(cd.synergySupportRate)} |\n`;
md += `| 缺口自洽率 | ${fmt(cd.gapSupportRate)} |\n`;
md += `| 建议合法率 | ${fmt(cd.recommendationLegalRate)} |\n`;
md += `| 原型一致性 | ${fmt(cd.archetypeConsistency)} |\n`;
md += `| 画像耗时中位 / p95 (ms) | ${fmt(cd.timingMs?.median)} / ${fmt(cd.timingMs?.p95)} |\n\n`;
md += `> 口径说明：${n.method.ood}；${n.method.gapOracleBelief}；${n.method.inferenceValue}；${n.method.customDeck}。\n`;

fs.writeFileSync(path.join(OUT_DIR, 'eval-table.md'), md, 'utf8');
console.log('[compare] saved eval.json / eval-table.md');
console.log('[compare] gap', report.gap.diff.gapOracleBelief, 'inferenceValue', report.gap.diff.inferenceValue);
