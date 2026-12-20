// KAMIDAI v73 · 强度报告生成器
// 装配真实对局结果 → 写 training/strength-report.{json,md}、docs/v73-strength-report.md、
// docs/v73-strength-methods.md、docs/strength-offline.html。
//
// 用法：node scripts/v73-strength-report.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleStrength, archiveRound } from './v73-strength-model.mjs';
import { NODES } from './v73-strength-bench.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(x, d = 1) { return x == null ? 'N/A' : Number(x).toFixed(d); }
function pct(x) { return x == null ? 'N/A' : `${(x * 100).toFixed(1)}%`; }

function buildMarkdown(s) {
  const lines = [];
  lines.push(`# KAMIDAI v73 强度报告（${s.generatedAt}）`);
  lines.push('');
  lines.push(`- 引擎：${s.engine}`);
  lines.push(`- 锚点：${s.anchor.node} = ${s.anchor.elo} Elo`);
  lines.push(`- 方法：${s.method}`);
  lines.push(`- 完成度：${s.completeness.totalPairs} 对 / 预期 ${s.completeness.expectedPairs} 对；缺失 ${s.completeness.missingCount} 对`);
  if (s.completeness.missing.length) lines.push(`  - 缺失：${s.completeness.missing.join('、')}`);
  lines.push('');

  lines.push('## 硬门槛（greedy / random / mcts）');
  lines.push('');
  lines.push(`- 目标：对局 ≥ ${s.hardGates.target.minGames}、胜率 ≥ ${(s.hardGates.target.minWinrate * 100).toFixed(0)}%、95%CI 下界 ≥ ${(s.hardGates.target.minCiLower * 100).toFixed(0)}%、大牌组池。`);
  lines.push(`- 口径：${esc(s.hardGates.caliber)}`);
  lines.push('');
  lines.push('| 门槛对手 | 大牌池 n | 大牌池胜率 | 大牌池 95% CI | 内部 8 套 n | 内部 8 套胜率 | 内部 8 套 CI | 达标 | 未达标原因 |');
  lines.push('|---|---:|---:|---|---:|---:|---|---|---|');
  for (const g of s.hardGates.gates) {
    if (g.missing) { lines.push(`| ${esc(g.opponent)} | N/A | - | - | N/A | - | - | 否 | ${esc(g.note)} |`); continue; }
    const bp = g.bigPool, ip = g.internalPool;
    lines.push(`| ${esc(g.opponent)} | ${bp ? bp.games : '未跑'} | ${bp ? pct(bp.winrate) : '-'} | ${bp ? `[${pct(bp.ciLower)}, ${pct(bp.ciUpper)}]` : '-'} | ${ip ? ip.games : 'N/A'} | ${ip ? pct(ip.winrate) : '-'} | ${ip ? `[${pct(ip.ciLower)}, ${pct(ip.ciUpper)}]` : '-'} | ${g.passed ? '是' : '否'} | ${esc(g.reasons.join('；'))} |`);
  }
  lines.push('');

  lines.push('## 主榜 Elo（20 维，含 95% cluster bootstrap CI）');
  lines.push('');
  lines.push('| 节点 | 类型 | Elo | 95% CI | 对局 | 胜 | 负 | 平 | 说明 |');
  lines.push('|---|---|---:|---|---:|---:|---:|---:|---|');
  for (const n of [...s.nodes].sort((a, b) => b.elo - a.elo)) {
    lines.push(`| ${esc(n.label)} (${n.id}) | ${n.kind} | ${fmt(n.elo)} | [${fmt(n.eloLower)}, ${fmt(n.eloUpper)}] | ${n.games} | ${n.wins} | ${n.losses} | ${n.draws} | ${esc(n.note)} |`);
  }
  lines.push('');

  lines.push('## 版本 × 内置 bot 直接对局（胜率，95% Wilson CI）');
  lines.push('');
  const bots = ['random', 'greedy', 'score', 'mcts'];
  lines.push('| 版本 | ' + bots.map(esc).join(' | ') + ' |');
  lines.push('|---' + '|---:'.repeat(bots.length) + '|');
  for (const v of Object.keys(s.matrix)) {
    const cells = bots.map((b) => {
      const r = s.matrix[v][b];
      return r ? `${pct(r.winrate)} [${pct(r.ciLower)}, ${pct(r.ciUpper)}] (n=${r.games})` : 'N/A';
    });
    lines.push(`| ${esc(v)} | ${cells.join(' | ')} |`);
  }
  lines.push('');

  lines.push('## 部署版 v6.5 直接头对头（paired bootstrap + 簇级符号检验；McNemar 仅核对换边一致性）');
  lines.push('');
  lines.push('| 对手 | 对局 | 胜/负/平 | 胜率 | bootstrap 95% CI | 簇多数胜/负/平 | 强度 p（符号检验） | McNemar b/c | McNemar p（换边对称） |');
  lines.push('|---|---:|---:|---:|---|---|---:|---|---:|');
  for (const t of Object.keys(s.h2h)) {
    const h = s.h2h[t];
    if (h.missing) { lines.push(`| ${esc(t)} | N/A | - | - | - | - | - | - | - | 未跑 |`); continue; }
    const st = h.strengthTest;
    lines.push(`| ${esc(t)} | ${h.games} | ${h.wins}/${h.losses}/${h.draws} | ${pct(h.winrate)} | [${pct(h.bootstrapCi.lower)}, ${pct(h.bootstrapCi.upper)}] | ${st.majorityWin}/${st.majorityLoss}/${st.tie} | ${fmt(st.p, 4)} | ${h.mcnemar.b}/${h.mcnemar.c} | ${fmt(h.mcnemar.p, 4)} |`);
  }
  lines.push('');
  lines.push('> 强度显著性以簇级符号检验 p 为准（按簇多数票、平簇剔除、双侧精确二项）；McNemar b/c 与 p 只核对换边一致性/先后手对称，不作为强弱结论。');
  lines.push('');

  lines.push('## 版本 ↔ 版本直接对局矩阵（行视角胜率）');
  lines.push('');
  const vids = Object.keys(s.vvMatrix);
  lines.push('| 行 \\ 列 | ' + vids.map(esc).join(' | ') + ' |');
  lines.push('|---' + '|---:'.repeat(vids.length) + '|');
  for (const v of vids) {
    const cells = vids.map((u) => {
      const r = s.vvMatrix[v][u];
      if (!r) return 'N/A';
      if (r.self) return '—';
      return `${pct(r.winrate)} (n=${r.games})`;
    });
    lines.push(`| ${esc(v)} | ${cells.join(' | ')} |`);
  }
  lines.push('');

  lines.push('## legacy-16 单列面板（v6.4，不进入 20 维 Elo 拟合）');
  lines.push('');
  for (const L of s.legacyPanel) {
    lines.push(`### ${esc(L.label)} (${L.id}) · ${L.note}`);
    lines.push('');
    lines.push('| bot | 对局 | 胜 | 负 | 平 | 胜率 | 95% CI |');
    lines.push('|---|---:|---:|---:|---:|---:|---|');
    for (const b of Object.keys(L.bots)) {
      const r = L.bots[b];
      if (!r) { lines.push(`| ${b} | N/A | - | - | - | - | - |`); continue; }
      lines.push(`| ${b} | ${r.games} | ${r.wins} | ${r.losses} | ${r.draws} | ${pct(r.winrate)} | [${pct(r.ciLower)}, ${pct(r.ciUpper)}] |`);
    }
    lines.push('');
  }

  lines.push('## 外部对手：HearthPilot（保真度 B-，不并入主 Elo）');
  lines.push('');
  const hp = s.externalOpponents && s.externalOpponents[0];
  if (!hp) {
    lines.push('- 暂无 HearthPilot 跨引擎对局记录。');
  } else {
    lines.push(`- 对局：${hp.games} 局 · ${hp.wins} 胜 / ${hp.losses} 负 / ${hp.draws} 平 · 胜率 ${pct(hp.winrate)} · Wilson 95% CI [${pct(hp.ciLower)}, ${pct(hp.ciUpper)}]`);
    if (hp.first) lines.push(`- 先手（KAMIDAI 先）：${hp.first.wins}/${hp.first.games}（${pct(hp.first.winrate)}）`);
    if (hp.second) lines.push(`- 后手（KAMIDAI 后）：${hp.second.wins}/${hp.second.games}（${pct(hp.second.winrate)}）`);
    lines.push(`- 局均回合：${fmt(hp.avgTurns, 2)}；HP 决策 ${hp.hpDecisions} 次；回退贪心 ${hp.hpFailures} 次；引擎崩溃 ${hp.bridgeErrors} 次。`);
    lines.push(`- 保真度：${esc(hp.fidelity.level)}。${esc(hp.fidelity.note)}`);
    lines.push(`- 合规隔离：${esc(hp.inclusion)}`);
    if (hp.fidelity.missingFeatures?.length) lines.push(`- 缺失事实层（掩码置零）：${hp.fidelity.missingFeatures.map(esc).join('；')}`);
  }
  lines.push('');

  lines.push('## 大牌组池（A2，44 套分层抽样；与内部 8 套口径分开）');
  lines.push('');
  const dp = s.deckpool;
  if (!dp) {
    lines.push('- 大牌组池结果未接入。');
  } else {
    lines.push('| 对手 | 对局 | 胜/负/平 | 胜率 | 95% CI |');
    lines.push('|---|---:|---:|---:|---|');
    for (const [k, o] of Object.entries(dp.opponents)) {
      lines.push(`| ${esc(k)} | ${o.games} | ${o.wins}/${o.losses}/${o.draws} | ${pct(o.winrate)} | [${pct(o.ciLower)}, ${pct(o.ciUpper)}] |`);
    }
    lines.push(`| mcts | 未跑 | - | - | - |`);
    lines.push('');
    lines.push(`- 牌池：${dp.deckCount} 套 DECK_DB 分层抽样（11 职业×4）；口径局限见 ${esc(dp.docs)}。`);
  }
  lines.push('');

  lines.push('## 每 1M 局卡组理解里程碑（timeline）');
  lines.push('');
  const ms = s.milestones;
  if (!ms || !ms.available) {
    lines.push('- 里程碑时间线未接入（training/milestones/timeline.json 缺失）。');
  } else {
    lines.push(`- 共 ${ms.count} 个里程碑；更新时间 ${esc(ms.updatedAt || '-')}；来源 ${esc(ms.source)}。`);
    lines.push('');
    lines.push('| 里程碑 | 累计局数 | Top-1 | Top-5 | 置信度 | 关键牌召回 | 曲线匹配 | Combo 召回 | 较上一里程碑 Δ | 报告 |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---|---|');
    for (const m of ms.items) {
      const r = m.recognition || {}, st = m.structure || {}, d = m.delta || {};
      const dRec = d.recognition || {}, dSt = d.structure || {};
      const delta = [
        dRec.top1 != null ? `Top-1 ${dRec.top1 >= 0 ? '+' : ''}${(dRec.top1 * 100).toFixed(1)}pt` : null,
        dRec.top5 != null ? `Top-5 ${dRec.top5 >= 0 ? '+' : ''}${(dRec.top5 * 100).toFixed(1)}pt` : null,
        dSt.keyCardRecall != null ? `召回 ${dSt.keyCardRecall >= 0 ? '+' : ''}${(dSt.keyCardRecall * 100).toFixed(1)}pt` : null,
      ].filter(Boolean).join('，') || (d.note || '—');
      const report = m.reportMd ? `[mega-${m.milestone}.md](${m.reportMd})` : (m.reportJson || '-');
      lines.push(`| M${m.milestone} | ${m.totalGames ?? '-'} | ${pct(r.top1)} | ${pct(r.top5)} | ${pct(r.confidence)} | ${pct(st.keyCardRecall)} | ${pct(st.curveMatch)} | ${pct(st.comboRecall)} | ${esc(delta)} | ${report} |`);
    }
    lines.push('');
    for (const m of ms.items) {
      if (!m.byHero?.length) continue;
      const heroCells = m.byHero.map((h) => `${esc(h.heroId)} ${pct(h.top1)} / ${pct(h.top5)}（置信 ${pct(h.confidence)}）`);
      lines.push(`- M${m.milestone} 分职业：${heroCells.join('；')}`);
    }
  }
  lines.push('');

  lines.push('## 局限与口径');
  lines.push('');
  for (const l of s.limitations) lines.push(`- ${esc(l)}`);
  lines.push('');

  if (s.solo100m) {
    lines.push('## 1000 万局级 SoloStone 自对弈参考（historical）');
    lines.push('');
    lines.push(`- 最新一代：${esc(s.solo100m.latest?.generation)} 局 ${fmt(s.solo100m.latest?.games)} 万局；近 5 代 Elo 均值 ${fmt(s.solo100m.elo?.last5Mean)}。`);
    if (s.solo100m.elo?.history?.length) {
      lines.push('');
      lines.push('| 代 | 局(万) | Elo | 95% CI |');
      lines.push('|---|---:|---:|---|');
      for (const h of s.solo100m.elo.history) lines.push(`| ${h.generation} | ${fmt(h.games)} | ${fmt(h.elo)} | [${fmt(h.eloLower)}, ${fmt(h.eloUpper)}] |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function buildOfflineHtml(s) {
  const payload = esc(JSON.stringify(s));
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KAMIDAI v73 强度报告（离线）</title>
<style>
:root{--bg:#0f1115;--card:#1a1d24;--line:#2a2e38;--text:#e8eaf0;--muted:#9aa1b0;--accent:#c8a45d;--good:#4caf7d;--bad:#d96666}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;padding:24px}
.wrap{max-width:1080px;margin:0 auto}h1{font-size:22px}h2{font-size:17px;margin-top:32px;color:var(--accent)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:12px 0}
table{border-collapse:collapse;width:100%;font-size:13.5px}th,td{padding:7px 9px;border-bottom:1px solid var(--line);text-align:right}
th:first-child,td:first-child{text-align:left}th{color:var(--muted)}
.muted{color:var(--muted)} .good{color:var(--good)} .bad{color:var(--bad)}
.note{font-size:12.5px;color:var(--muted);margin-top:8px}
.bar{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--accent),#e8c98a)}
</style></head>
<body><div class="wrap" id="app"></div>
<script>
const DATA = JSON.parse('${payload}');
const el=(t,c)=>{const e=document.createElement(t);if(c)e.className=c;return e};
const fmt=(x,d=1)=>x==null?'N/A':Number(x).toFixed(d);
const pct=x=>x==null?'N/A':(x*100).toFixed(1)+'%';
const root=document.getElementById('app');
const h1=el('h1');h1.textContent='KAMIDAI v73 强度报告（离线）';root.appendChild(h1);
const meta=el('div','muted');meta.textContent='生成 '+DATA.generatedAt+' · 锚点 '+DATA.anchor.node+'='+DATA.anchor.elo+' · '+DATA.engine;root.appendChild(meta);

// 主榜
const c1=el('div','card');c1.appendChild(el('h2')).textContent='主榜 Elo（20 维，95% cluster bootstrap CI）';
const t1=el('table');t1.innerHTML='<tr><th>节点</th><th>类型</th><th>Elo</th><th>95% CI</th><th>对局</th><th>胜/负/平</th><th>说明</th></tr>';
[...DATA.nodes].sort((a,b)=>b.elo-a.elo).forEach(n=>{
  const r=t1.insertRow();
  r.insertCell().textContent=n.label+' ('+n.id+')';r.insertCell().textContent=n.kind;
  r.insertCell().textContent=fmt(n.elo);r.insertCell().textContent='['+fmt(n.eloLower)+', '+fmt(n.eloUpper)+']';
  r.insertCell().textContent=n.games;r.insertCell().textContent=n.wins+'/'+n.losses+'/'+n.draws;
  r.insertCell().textContent=n.note;
});
c1.appendChild(t1);root.appendChild(c1);

// 矩阵
const c2=el('div','card');c2.appendChild(el('h2')).textContent='版本 × 内置 bot 直接对局（胜率 / Wilson CI）';
const bots=['random','greedy','score','mcts'];const t2=el('table');
t2.innerHTML='<tr><th>版本</th>'+bots.map(b=>'<th>'+b+'</th>').join('')+'</tr>';
Object.keys(DATA.matrix).forEach(v=>{const r=t2.insertRow();r.insertCell().textContent=v;
  bots.forEach(b=>{const x=DATA.matrix[v][b];r.insertCell().innerHTML=x?pct(x.winrate)+'<br><span class=muted>['+pct(x.ciLower)+', '+pct(x.ciUpper)+'] n='+x.games+'</span>':'N/A';});});
c2.appendChild(t2);root.appendChild(c2);

// 头对头
const c3=el('div','card');c3.appendChild(el('h2')).textContent='部署版 v6.5 直接头对头（paired bootstrap + 簇级符号检验；McNemar 仅核对换边一致性）';
const t3=el('table');t3.innerHTML='<tr><th>对手</th><th>对局</th><th>胜/负/平</th><th>胜率</th><th>bootstrap CI</th><th>簇胜/负/平</th><th>强度 p</th><th>McNemar b/c</th><th>McNemar p</th></tr>';
Object.keys(DATA.h2h).forEach(k=>{const h=DATA.h2h[k];if(h.missing){t3.insertRow().insertCell().textContent=k+'（未跑）';return;}
  const st=h.strengthTest;
  const r=t3.insertRow();r.insertCell().textContent=k;r.insertCell().textContent=h.games;r.insertCell().textContent=h.wins+'/'+h.losses+'/'+h.draws;
  r.insertCell().textContent=pct(h.winrate);r.insertCell().textContent='['+pct(h.bootstrapCi.lower)+', '+pct(h.bootstrapCi.upper)+']';
  r.insertCell().textContent=st.majorityWin+'/'+st.majorityLoss+'/'+st.tie;
  const ps=r.insertCell();ps.textContent=fmt(st.p,4);ps.className=st.significant?'bad':'good';
  r.insertCell().textContent=h.mcnemar.b+'/'+h.mcnemar.c;r.insertCell().textContent=fmt(h.mcnemar.p,4);});
c3.appendChild(t3);
const note3=el('div','note');note3.textContent='强度显著性以簇级符号检验 p 为准；McNemar b/c 与 p 只核对换边一致性/先后手对称，不作为强弱结论。';c3.appendChild(note3);
root.appendChild(c3);

// 版本矩阵
const c4=el('div','card');c4.appendChild(el('h2')).textContent='版本 ↔ 版本直接对局矩阵（行视角胜率）';
const vids=Object.keys(DATA.vvMatrix);const t4=el('table');t4.innerHTML='<tr><th>行 \\ 列</th>'+vids.map(v=>'<th>'+v+'</th>').join('')+'</tr>';
vids.forEach(v=>{const r=t4.insertRow();r.insertCell().textContent=v;vids.forEach(u=>{const x=DATA.vvMatrix[v][u];r.insertCell().innerHTML=(!x||x.self)?'—':pct(x.winrate)+'<br><span class=muted>n='+x.games+'</span>';});});
c4.appendChild(t4);root.appendChild(c4);

// legacy
const c5=el('div','card');c5.appendChild(el('h2')).textContent='legacy-16 单列面板（不进入 20 维 Elo 拟合）';
DATA.legacyPanel.forEach(L=>{const p=el('div','note');p.textContent=L.label+' ('+L.id+') · '+L.note;c5.appendChild(p);
  const t=el('table');t.innerHTML='<tr><th>bot</th><th>对局</th><th>胜/负/平</th><th>胜率</th><th>CI</th></tr>';
  Object.keys(L.bots).forEach(b=>{const x=L.bots[b];if(!x){t.insertRow().insertCell().textContent=b+' N/A';return;}
    const r=t.insertRow();r.insertCell().textContent=b;r.insertCell().textContent=x.games;r.insertCell().textContent=x.wins+'/'+x.losses+'/'+x.draws;
    r.insertCell().textContent=pct(x.winrate);r.insertCell().textContent='['+pct(x.ciLower)+', '+pct(x.ciUpper)+']';});
  c5.appendChild(t);});
root.appendChild(c5);

// 硬门槛
const cG=el('div','card');cG.appendChild(el('h2')).textContent='硬门槛（greedy / random / mcts；以大牌组池为准，内部 8 套仅旁证）';
const gMeta=el('div','note');gMeta.textContent='目标 n≥'+DATA.hardGates.target.minGames+'、胜率≥'+(DATA.hardGates.target.minWinrate*100)+'%、CI 下界≥'+(DATA.hardGates.target.minCiLower*100)+'%、大牌组池；口径：'+DATA.hardGates.caliber;cG.appendChild(gMeta);
const tG=el('table');tG.innerHTML='<tr><th>对手</th><th class="num">大牌池 n</th><th class="num">大牌池胜率</th><th>大牌池 CI</th><th class="num">内部 8 套 n</th><th class="num">内部 8 套胜率</th><th>内部 8 套 CI</th><th>达标</th><th>未达标原因</th></tr>';
DATA.hardGates.gates.forEach(g=>{const r=tG.insertRow();
  if(g.missing){r.insertCell().textContent=g.opponent;r.insertCell().textContent='N/A';r.insertCell().textContent='-';r.insertCell().textContent='-';r.insertCell().textContent='N/A';r.insertCell().textContent='-';r.insertCell().textContent='-';r.insertCell().textContent='否';r.insertCell().textContent=g.note;return;}
  const bp=g.bigPool,ip=g.internalPool;
  r.insertCell().textContent=g.opponent;r.insertCell().textContent=bp?bp.games:'未跑';r.insertCell().textContent=bp?pct(bp.winrate):'-';r.insertCell().textContent=bp?'['+pct(bp.ciLower)+', '+pct(bp.ciUpper)+']':'-';
  r.insertCell().textContent=ip?ip.games:'N/A';r.insertCell().textContent=ip?pct(ip.winrate):'-';r.insertCell().textContent=ip?'['+pct(ip.ciLower)+', '+pct(ip.ciUpper)+']':'-';
  const sig=r.insertCell();sig.textContent=g.passed?'是':'否';sig.className=g.passed?'good':'bad';
  r.insertCell().textContent=g.reasons.join('；');});
cG.appendChild(tG);root.appendChild(cG);

// 外部对手 HP
const cHP=el('div','card');cHP.appendChild(el('h2')).textContent='外部对手：HearthPilot（保真度 B-，不并入主 Elo）';
const hp=(DATA.externalOpponents||[])[0];
if(!hp){cHP.appendChild(el('div','note')).textContent='暂无 HearthPilot 跨引擎对局记录。';}
else{
  const rows=[
    ['对局', hp.games+' 局 · '+hp.wins+' 胜 / '+hp.losses+' 负 / '+hp.draws+' 平 · 胜率 '+pct(hp.winrate)+' · Wilson CI ['+pct(hp.ciLower)+', '+pct(hp.ciUpper)+']'],
    ['先手 / 后手', (hp.first?('先手 '+hp.first.wins+'/'+hp.first.games+'（'+pct(hp.first.winrate)+'）'):'-')+' · '+(hp.second?('后手 '+hp.second.wins+'/'+hp.second.games+'（'+pct(hp.second.winrate)+'）'):'-')],
    ['对局细节', '局均回合 '+fmt(hp.avgTurns,2)+'；HP 决策 '+hp.hpDecisions+' 次；回退贪心 '+hp.hpFailures+' 次；引擎崩溃 '+hp.bridgeErrors+' 次'],
    ['保真度', hp.fidelity.level+' · '+hp.fidelity.note],
    ['合规隔离', hp.inclusion],
  ];
  const tHP=el('table');
  rows.forEach(([k,v])=>{const r=tHP.insertRow();r.insertCell().textContent=k;r.insertCell().textContent=v;});
  cHP.appendChild(tHP);
  if(hp.fidelity.missingFeatures?.length){const mf=el('div','note');mf.textContent='缺失事实层（掩码置零）：'+hp.fidelity.missingFeatures.join('；');cHP.appendChild(mf);}
}
root.appendChild(cHP);

// 大牌组池
const cDP=el('div','card');cDP.appendChild(el('h2')).textContent='大牌组池（A2，44 套分层抽样；与内部 8 套口径分开）';
if(!DATA.deckpool){cDP.appendChild(el('div','note')).textContent='大牌组池结果未接入。';}
else{
  const tDP=el('table');tDP.innerHTML='<tr><th>对手</th><th class="num">对局</th><th class="num">胜/负/平</th><th class="num">胜率</th><th>95% CI</th></tr>';
  Object.entries(DATA.deckpool.opponents).forEach(([k,o])=>{const r=tDP.insertRow();r.insertCell().textContent=k;r.insertCell().textContent=o.games;r.insertCell().textContent=o.wins+'/'+o.losses+'/'+o.draws;r.insertCell().textContent=pct(o.winrate);r.insertCell().textContent='['+pct(o.ciLower)+', '+pct(o.ciUpper)+']';});
  const rm=tDP.insertRow();rm.insertCell().textContent='mcts';rm.insertCell().textContent='未跑';rm.insertCell().textContent='-';rm.insertCell().textContent='-';rm.insertCell().textContent='-';
  cDP.appendChild(tDP);
  const dpn=el('div','note');dpn.textContent='牌池 '+DATA.deckpool.deckCount+' 套 DECK_DB 分层抽样（11 职业×4）；口径局限见 '+DATA.deckpool.docs+'。';cDP.appendChild(dpn);
}
root.appendChild(cDP);

// 里程碑时间线
const cM=el('div','card');cM.appendChild(el('h2')).textContent='每 1M 局卡组理解里程碑（timeline）';
const MS=DATA.milestones;
if(!MS||!MS.available){cM.appendChild(el('div','note')).textContent='里程碑时间线未接入（training/milestones/timeline.json 缺失）。';}
else{
  const mMeta=el('div','note');mMeta.textContent='共 '+MS.count+' 个里程碑 · 更新 '+(MS.updatedAt||'-')+' · 来源 '+MS.source;cM.appendChild(mMeta);
  const tM=el('table');tM.innerHTML='<tr><th>里程碑</th><th class="num">累计局数</th><th class="num">Top-1</th><th class="num">Top-5</th><th class="num">置信度</th><th class="num">关键牌召回</th><th class="num">曲线匹配</th><th class="num">Combo 召回</th><th>较上一里程碑 Δ</th><th>报告</th></tr>';
  MS.items.forEach(m=>{
    const r=m.recognition||{},st=m.structure||{},d=m.delta||{},dr=d.recognition||{},ds=d.structure||{};
    const delta=[dr.top1!=null?('Top-1 '+(dr.top1>=0?'+':'')+(dr.top1*100).toFixed(1)+'pt'):null,dr.top5!=null?('Top-5 '+(dr.top5>=0?'+':'')+(dr.top5*100).toFixed(1)+'pt'):null,ds.keyCardRecall!=null?('召回 '+(ds.keyCardRecall>=0?'+':'')+(ds.keyCardRecall*100).toFixed(1)+'pt'):null].filter(Boolean).join('，')||(d.note||'—');
    const row=tM.insertRow();
    row.insertCell().textContent='M'+m.milestone;row.insertCell().textContent=m.totalGames??'-';
    row.insertCell().textContent=pct(r.top1);row.insertCell().textContent=pct(r.top5);row.insertCell().textContent=pct(r.confidence);
    row.insertCell().textContent=pct(st.keyCardRecall);row.insertCell().textContent=pct(st.curveMatch);row.insertCell().textContent=pct(st.comboRecall);
    row.insertCell().textContent=delta;row.insertCell().textContent=m.reportMd||m.reportJson||'-';
  });
  cM.appendChild(tM);
  MS.items.forEach(m=>{
    if(!m.byHero||!m.byHero.length)return;
    const hp=el('div','note');hp.textContent='M'+m.milestone+' 分职业：'+m.byHero.map(h=>h.heroId+' '+pct(h.top1)+' / '+pct(h.top5)+'（置信 '+pct(h.confidence)+'）').join('；');cM.appendChild(hp);
  });
}
root.appendChild(cM);

// 轮次归档
const cR=el('div','card');cR.appendChild(el('h2')).textContent='轮次 Elo 归档';
const rd=DATA.rounds||{index:[]};
if(!rd.index.length){const n=el('div','note');n.textContent='暂无轮次归档。';cR.appendChild(n);}
rd.index.forEach(e=>{const r=el('div','note');r.textContent='round '+e.round+' · '+(e.archivedAt||'-')+' · 最高 '+(e.topNode?.id||'-')+' (Elo '+(e.topNode?.elo??'-')+') · '+(e.note||'');cR.appendChild(r);});
root.appendChild(cR);

const c6=el('div','card');c6.appendChild(el('h2')).textContent='局限与口径';
DATA.limitations.forEach(l=>{const li=el('div','note');li.textContent='· '+l;c6.appendChild(li);});
root.appendChild(c6);
</script></body></html>`;
}

function main() {
  const s = assembleStrength();
  fs.mkdirSync(path.join(ROOT, 'training/v73/strength'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });

  fs.writeFileSync(path.join(ROOT, 'training/strength-report.json'), JSON.stringify(s, null, 2));
  const md = buildMarkdown(s);
  fs.writeFileSync(path.join(ROOT, 'training/strength-report.md'), md);
  fs.writeFileSync(path.join(ROOT, 'docs/v73-strength-report.md'), md);
  fs.writeFileSync(path.join(ROOT, 'docs/strength-offline.html'), buildOfflineHtml(s));
  // 节点口径 manifest（权重 / 策略模式 / 量纲）。
  const manifest = {
    schema: 1,
    generatedAt: s.generatedAt,
    nodes: Object.fromEntries(Object.entries(NODES).map(([id, n]) => [id, {
      label: n.label, kind: n.kind, mode: n.mode || null, caliber: n.caliber || null,
      weights: n.weights || null,
    }])),
    notes: [
      'v6.4-legacy16 为旧 16 维原生前向，不补 0 混入 20 维主榜。',
      'v7.1-LR 仅 vModel 逻辑回归分量；v7.1-MLP 使用 policyModel MLP 价值头真正前向。',
      '内置 bot 不等同天梯真人；牌池为内部 8 套原版职业。',
    ],
  };
  fs.writeFileSync(path.join(ROOT, 'training/v73/strength/manifest.json'), JSON.stringify(manifest, null, 2));

  // 归档当前榜为 round-1（无新候选；轮次机制可追加）。
  archiveRound(s, 1, { note: 'v7.3 当前榜归档（无新候选；基线如实标注）。' });
  console.log('[report] 写入 training/strength-report.json/.md, docs/v73-strength-report.md, docs/strength-offline.html');
  console.log(`[report] 主榜 ${s.nodes.length} 节点，直接对局 ${s.completeness.totalPairs}/${s.completeness.expectedPairs}，缺失 ${s.completeness.missingCount}`);
}

main();
