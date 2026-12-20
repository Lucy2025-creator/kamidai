// KAMIDAI v72 · 模型强度静态报告生成器
//
// 用法：
//   node scripts/strength-report.mjs
//
// 产物：
//   · training/strength-report.json   机器可读汇总（排名/Elo±CI/胜率矩阵/演进/100M/卡组指标/局限）
//   · training/strength-report.md     人类可读 Markdown 报告
//   · docs/strength-offline.html      内嵌数据、零外部依赖的离线页面
//
// 数据全部来自真实 SoloStone/HsBench 结果文件；之后重跑本脚本即可刷新报告与截图数据。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleStrength, VERSIONS, OPPONENTS, ROOT } from './v72-strength-model.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const REPORT_JSON = path.join(ROOT, 'training', 'strength-report.json');
const REPORT_MD = path.join(ROOT, 'training', 'strength-report.md');
const OFFLINE_HTML = path.join(ROOT, 'docs', 'strength-offline.html');

function fmtPct(x) { return x == null ? '-' : `${(x * 100).toFixed(1)}%`; }
function fmtElo(x) { return x == null ? '-' : x.toFixed(1); }
function fmtNum(x) { return x == null ? '-' : String(x); }

function buildMarkdown(S) {
  const L = [];
  L.push('# KAMIDAI 模型强度总览（Strength）报告');
  L.push('');
  L.push(`- 生成时间：${S.generatedAt}`);
  L.push(`- 评测引擎：${S.engine}`);
  L.push(`- 强度模型：${S.method}`);
  L.push(`- 锚点：${S.anchor.node} = ${S.anchor.elo} Elo`);
  L.push(`- 部署版本：**${S.deployed.version}**（权重生成时间：${S.deployed.weightsTrainedAt || '-'}）`);
  L.push(`- 评测最高版本：**${S.highestVersion?.id || '-'}**（Elo ${fmtElo(S.highestVersion?.elo)}，95% CI [${fmtElo(S.highestVersion?.eloLower)}, ${fmtElo(S.highestVersion?.eloUpper)}]）`);
  const gate = S.deployed.gate;
  L.push(`- 部署门禁：${gate.allPass ? '✅ 全 PASS' : '❌ 未全 PASS'}`);
  L.push('');

  // 门禁明细
  L.push('## 部署版门禁明细（v6.5）');
  L.push('');
  L.push('| 对手 | 对局数 | 胜率 | 95% CI | 失败 | 门禁 |');
  L.push('|---|---:|---:|---|---:|---|');
  for (const r of gate.rows) {
    L.push(`| ${r.opponent} | ${fmtNum(r.games)} | ${fmtPct(r.winrate)} | [${fmtPct(r.ciLower)}, ${fmtPct(r.ciUpper)}] | - | ${r.pass ? 'PASS' : 'FAIL'} |`);
  }
  L.push('');

  // Elo 排行榜
  L.push('## Elo 排行榜（版本与内置 bot 同表）');
  L.push('');
  L.push('| 排名 | 节点 | 类型 | Elo | 95% CI | 对局数 | 胜/负(半分) | 来源/引擎 | 备注 |');
  L.push('|---:|---|---|---:|---|---:|---|---|---|');
  const sorted = [...S.nodes].sort((a, b) => b.elo - a.elo);
  sorted.forEach((n, i) => {
    const note = n.note ? n.note.replace(/\|/g, '/') : '';
    L.push(`| ${i + 1} | ${n.id} | ${n.kind === 'version' ? '模型版本' : '内置 bot'} | ${fmtElo(n.elo)} | [${fmtElo(n.eloLower)}, ${fmtElo(n.eloUpper)}] | ${n.games} | ${n.wins}/${n.losses} | ${n.source || n.engine} | ${note} |`);
  });
  L.push('');

  // 胜率矩阵
  L.push('## 胜率矩阵（行=模型版本，列=内置 bot）');
  L.push('');
  L.push('格内：胜率（95% CI，对局数）。');
  L.push('');
  const head = '| 版本 | ' + OPPONENTS.map((o) => `${o}`).join(' | ') + ' |';
  L.push(head);
  L.push('|---|' + OPPONENTS.map(() => '---:').join('|') + '|');
  for (const v of VERSIONS) {
    const cells = OPPONENTS.map((o) => {
      const c = S.matrix[v]?.[o];
      if (!c) return '—';
      return `${fmtPct(c.winrate)}<br>[${fmtPct(c.ciLower)}, ${fmtPct(c.ciUpper)}]<br>n=${c.games}`;
    });
    L.push(`| ${v} | ${cells.join(' | ')} |`);
  }
  L.push('');

  // 版本演进
  L.push('## 版本强度演进（v6.4 → v6.5 → v6.6 → v7.0 → v7.1）');
  L.push('');
  L.push('| 版本 | Elo | 95% CI | 4 bot 平均胜率 | 平均 CI | 总对局 | 权重生成时间 | 备注 |');
  L.push('|---|---:|---|---:|---|---:|---|---|');
  for (const e of S.evolution) {
    L.push(`| ${e.version} | ${fmtElo(e.elo)} | [${fmtElo(e.eloLower)}, ${fmtElo(e.eloUpper)}] | ${fmtPct(e.meanWinrate)} | [${fmtPct(e.meanCiLower)}, ${fmtPct(e.meanCiUpper)}] | ${e.games} | ${e.weightsTrainedAt || '-'} | ${e.note ? e.note.replace(/\|/g, '/') : ''} |`);
  }
  L.push('');

  // 版本 vs 部署版显著性
  L.push('## 版本 vs 部署版（合并胜率两比例 z 检验，指示性）');
  L.push('');
  L.push('| 版本 | 合并胜率(vs v6.5) | 差值 | z | p | 0.05 显著 | 说明 |');
  L.push('|---|---:|---:|---:|---:|---|---|');
  for (const v of VERSIONS) {
    const t = S.vsDeployed[v];
    L.push(`| ${v} | ${t.gamesA ? fmtPct(t.scoreA / t.gamesA) : '-'} | ${t.diff ?? '-'} | ${t.z ?? '-'} | ${t.p ?? '-'} | ${t.significant ? '是' : '否'} | ${t.note || ''} |`);
  }
  L.push('');

  // 各对手分项
  L.push('## 各对手分项胜率（含 95% CI）');
  L.push('');
  for (const o of OPPONENTS) {
    L.push(`### 对 ${o}`);
    L.push('');
    L.push('| 版本 | 对局数 | 胜率 | 95% CI |');
    L.push('|---|---:|---:|---|');
    for (const v of VERSIONS) {
      const c = S.matrix[v]?.[o];
      if (!c) continue;
      L.push(`| ${v} | ${c.games} | ${fmtPct(c.winrate)} | [${fmtPct(c.ciLower)}, ${fmtPct(c.ciUpper)}] |`);
    }
    L.push('');
  }

  // 100M 进度
  L.push('## SoloStone 隐藏信息训练 · 100M 进度');
  L.push('');
  const s = S.solo100m;
  if (s.available) {
    L.push(`- 累计对局：${s.totalGames.toLocaleString()} / ${s.targetGames.toLocaleString()}（${s.percent}%）`);
    L.push(`- 速率：${s.gamesPerSec.toFixed(1)} 局/秒；ETA：${s.etaHuman || '-'}`);
    L.push(`- 进程 × worker：${fmtNum(s.processes)} × ${fmtNum(s.workers)}；失败：${s.failures}`);
    L.push(`- 更新时间：${s.updatedAt || '-'}；来源：${s.source}`);
    if (s.note) L.push(`- 备注：${s.note}`);
  } else {
    L.push(`- ${s.note || '暂无进度数据'}`);
  }
  L.push('');

  // 卡组理解力
  L.push('## 卡组理解力指标');
  L.push('');
  const d = S.deck;
  if (d.available) {
    L.push(`- 来源：${d.source}；生成时间：${d.generatedAt || '-'}`);
    L.push(`- 模型：${d.model.version || '-'}（训练时间 ${d.model.trainedAt || '-'}，样本 ${fmtNum(d.model.nSamples)}）`);
    const lib = d.library, ood = d.ood, oodN3 = d.oodN3, legacyLib = d.legacyLibrary;
    if (lib) L.push(`- 新 441 库库内（${lib.revealPoint}）：Top-1 ${fmtPct(lib.top1)}，Top-5 ${fmtPct(lib.top5)}，30 张完全一致 predAccuracy ${fmtPct(lib.predAccuracy)}，30 张 recall ${fmtPct(lib.recall)}，Jaccard ${fmtPct(lib.jaccard)}，熵 ${lib.entropy ?? '-'}`);
    if (ood) L.push(`- 旧 433 holdout OOD（${ood.revealPoint}，n=17,494，与 v7.1 可比）：N=12 牌名 predRecall ${fmtPct(ood.predRecall)} / predJaccard ${fmtPct(ood.predJaccard)} / strict Jaccard ${fmtPct(ood.strictJaccard)}；N=3 predJaccard ${fmtPct(oodN3?.predJaccard)}（≥25% 目标）；30 张完全一致 0%（真值模板被排除）`);
    if (legacyLib) L.push(`- 旧库内 n=30（${legacyLib.revealPoint}）：30 张完全一致 predAccuracy ${fmtPct(legacyLib.predAccuracy)}（v7.1 为 0）`);
    if (d.note) L.push(`- 口径提示：${d.note}`);
    if (d.timing) L.push(`- 推理耗时：median ${d.timing.median}ms，p95 ${d.timing.p95}ms，max ${d.timing.max}ms（n=${d.timing.samples}）`);
  } else {
    L.push(`- ${d.note || '暂无卡组评测数据'}`);
  }
  L.push('');

  // 原始结果文件
  L.push('## 原始结果文件');
  L.push('');
  for (const f of S.rawFiles) L.push(`- ${f}`);
  if (S.missing.length) {
    L.push('');
    L.push('### 缺失文件');
    for (const f of S.missing) L.push(`- ${f}`);
  }
  L.push('');

  // 局限
  L.push('## 方法与局限');
  L.push('');
  for (const lim of S.limitations) L.push(`- ${lim}`);
  L.push('');

  return L.join('\n');
}

function buildOfflineHtml(S) {
  const data = JSON.stringify(S).replace(/</g, '\\u003c');
  const read = (p) => fs.existsSync(path.join(ROOT, p)) ? fs.readFileSync(path.join(ROOT, p), 'utf8') : '';
  let html = read('monitor/strength.html');
  const baseCss = read('monitor/style.css');
  const strengthCss = read('monitor/strength.css');
  const strengthJs = read('monitor/strength.js');

  // 内联两份 CSS，替换外部 <link>。
  const cssBlock = `<style>\n${baseCss}\n${strengthCss}\n</style>`;
  html = html.replace(/<link[^>]*href=["']\.\/style\.css["'][^>]*\/?\s*>/g, cssBlock);
  html = html.replace(/<link[^>]*href=["']\.\/strength\.css["'][^>]*\/?\s*>/g, '');

  // 内联渲染器，并在其前注入离线数据。
  const jsBlock = `<script>\nwindow.__STRENGTH__ = ${data};\n</script>\n<script>\n${strengthJs}\n</script>`;
  html = html.replace(/<script[^>]*src=["']\.\/strength\.js["'][^>]*>\s*<\/script>/g, jsBlock);

  // 离线快照标记：替换返回链接文案，去掉对实时监控的依赖。
  html = html.replace(/<a class="back-link" href="\/">[^<]*<\/a>/g, '<span class="badge">离线快照</span>');

  return html;
}

function main() {
  const S = assembleStrength();
  fs.mkdirSync(path.dirname(REPORT_JSON), { recursive: true });
  fs.mkdirSync(path.dirname(OFFLINE_HTML), { recursive: true });

  fs.writeFileSync(REPORT_JSON, JSON.stringify(S, null, 2));
  fs.writeFileSync(REPORT_MD, buildMarkdown(S));
  fs.writeFileSync(OFFLINE_HTML, buildOfflineHtml(S));

  console.log(`[strength-report] JSON  -> ${path.relative(ROOT, REPORT_JSON)}`);
  console.log(`[strength-report] MD    -> ${path.relative(ROOT, REPORT_MD)}`);
  console.log(`[strength-report] HTML  -> ${path.relative(ROOT, OFFLINE_HTML)}`);
  console.log(`[strength-report] 节点=${S.nodes.length} 原始文件=${S.rawFiles.length} 缺失=${S.missing.length}`);
}

main();
