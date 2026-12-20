// KAMIDAI v7.2 · 汇总基线 vs 新版评测，生成 eval.json 与 eval-table.md
// 读取 training/v72/deck/eval-baseline.json（改动前）与 eval-new.json（改动后），
// 计算分阶段 / 分新库口径·旧口径库内·OOD 的指标差（new − baseline）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v72', 'deck');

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
  legacyCaliber: {
    library: delta(b.legacyCaliber.library, n.legacyCaliber.library),
    ood: delta(b.legacyCaliber.ood, n.legacyCaliber.ood),
  },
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

const c = n.counts;
let md = `# v7.2 对手卡组推断 / 整局识别 评测对比\n\n`;
md += `样本量：solo=${c.solo}，legacy=${c.legacy}，engine=${c.engine}，variants=${c.variants}；DB=${c.dbTotal} 套。\n\n`;
md += `**新库口径**：library=${c.library}，ood=${c.ood}（held-out=${c.heldOutDecks}）。\n\n`;
md += `**旧口径（433 库 holdout）**：library=${c.originalLibrary}，ood=${c.originalOod}（original held-out=${c.originalHeldOut}）。\n\n`;
md += `## 总体（新库口径 库内+OOD 混合）\n\n` + sectionTable('总体', report.overall);
md += `## 新库口径 · 库内（library，真实牌组在新库候选池中）\n\n` + sectionTable('新库口径库内', report.library);
md += `## 新库口径 · 库外（OOD，候选池排除留出牌组）\n\n` + sectionTable('新库口径 OOD', report.ood);
md += `## 旧口径 · 库内（原始 433 库非留出候选池）\n\n` + sectionTable('旧口径库内', report.legacyCaliber.library);
md += `## 旧口径 · 库外（原始 433 库候选池；未命中旧库的样本一律 OOD，不含新入库 solo 牌组）\n\n` + sectionTable('旧口径 OOD', report.legacyCaliber.ood);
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
md += `> 口径说明：${n.method.caliber}；${n.method.gapOracleBelief}；${n.method.inferenceValue}；${n.method.customDeck}。\n`;

fs.writeFileSync(path.join(OUT_DIR, 'eval-table.md'), md, 'utf8');
console.log('[compare] saved eval.json / eval-table.md');
console.log('[compare] gap', report.gap.diff.gapOracleBelief, 'inferenceValue', report.gap.diff.inferenceValue);
