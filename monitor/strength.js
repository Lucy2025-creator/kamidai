// KAMIDAI v73 模型强度总览 · 渲染逻辑
// 在线：fetch /api/strength；离线快照：window.__STRENGTH__（由 strength-report.mjs 内嵌）。
(function () {
  'use strict';

  const OPPONENTS = ['random', 'greedy', 'score', 'mcts'];

  const $ = (id) => document.getElementById(id);
  const pct = (x) => (x == null || Number.isNaN(x)) ? '-' : (x * 100).toFixed(1) + '%';
  const f1 = (x) => (x == null || Number.isNaN(x)) ? '-' : Number(x).toFixed(1);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function heatColor(wr) {
    if (wr == null) return '#2b2438';
    const t = Math.max(0, Math.min(1, wr));
    let r, g, b;
    if (t < 0.5) {
      const k = t / 0.5;
      r = Math.round(0xe0 - (0xe0 - 0xa9) * k);
      g = Math.round(0x6c + (0x8c - 0x6c) * k);
      b = Math.round(0x6c + (0xe0 - 0x6c) * k);
    } else {
      const k = (t - 0.5) / 0.5;
      r = Math.round(0xa9 - (0xa9 - 0x6f) * k);
      g = Math.round(0x8c + (0xc9 - 0x8c) * k);
      b = Math.round(0xe0 - (0xe0 - 0x8a) * k);
    }
    return `rgba(${r},${g},${b},0.55)`;
  }

  function renderOverview(S) {
    const dep = S.deployed;
    const high = S.highestVersion;
    $('gateBadge').textContent = `${dep.version} 部署版 · 见头对头显著性表`;
    $('gateBadge').className = 'badge pass';

    const cards = $('overviewCards');
    const highIsDep = high && high.id === dep.version;
    cards.innerHTML = `
      <div class="ov-card deployed">
        <div class="k">部署版本（当前线上权重）<span class="tag">DEPLOYED</span></div>
        <div class="v">${esc(dep.version)}</div>
        <div class="sub">权重文件：${esc(dep.weightsFile || '-')}</div>
      </div>
      <div class="ov-card highest">
        <div class="k">本次评测最高版本<span class="tag">TOP</span></div>
        <div class="v">${esc(high ? high.id : '-')}</div>
        <div class="sub">Elo ${f1(high && high.elo)}（95% CI [${f1(high && high.eloLower)}, ${f1(high && high.eloUpper)}]）${highIsDep ? '· 即当前部署版' : '· 与部署版不同，见排行榜与头对头表'}</div>
      </div>`;

    // 概览行：v6.5 对每个节点的直接胜率与强度显著性（明细在头对头表）。
    const rows = $('gateRows');
    rows.innerHTML = Object.keys(S.h2h).map((t) => {
      const h = S.h2h[t];
      if (h.missing) return `<div class="gate-row"><span class="opp">${esc(t)}</span><span class="wr muted">无直接对局</span><span class="ci">未跑或失败</span></div>`;
      const st = h.strengthTest;
      const cls = st.significant ? 'gate-fail' : 'gate-pass';
      return `<div class="gate-row">
        <span class="opp">${esc(t)}</span>
        <span class="wr ${cls}">胜率 ${pct(h.winrate)} · ${st.significant ? '显著' : '不显著'}</span>
        <span class="ci">CI [${pct(h.bootstrapCi.lower)}, ${pct(h.bootstrapCi.upper)}] · n=${h.games} · 簇=${h.clusters} · 强度 p=${f1(st.p, 4)}</span>
      </div>`;
    }).join('');
  }

  function renderEloTable(S) {
    const tbody = $('eloTable').querySelector('tbody');
    const sorted = [...S.nodes].sort((a, b) => b.elo - a.elo);
    const eloMin = Math.min(...sorted.map((n) => n.eloLower));
    const eloMax = Math.max(...sorted.map((n) => n.eloUpper));
    const span = Math.max(1, eloMax - eloMin);
    $('anchorBadge').textContent = `锚定 ${esc(S.anchor.node)} = ${S.anchor.elo} Elo`;

    tbody.innerHTML = sorted.map((n, i) => {
      const barW = Math.round(((n.elo - eloMin) / span) * 100);
      const kind = n.kind === 'version' ? '模型版本' : '内置 bot';
      return `
        <tr>
          <td class="num">${i + 1}</td>
          <td><span class="node-name">${esc(n.label)}<br><span class="node-kind">${esc(n.id)}</span></span></td>
          <td><span class="node-kind">${kind}</span></td>
          <td class="num">
            <div style="display:flex;align-items:center;gap:8px;justify-content:flex-end">
              <span class="elo-bar"><i style="width:${barW}%"></i></span>
              <strong>${f1(n.elo)}</strong>
            </div>
          </td>
          <td class="ci-text">[${f1(n.eloLower)}, ${f1(n.eloUpper)}]</td>
          <td class="num">${n.games}</td>
          <td class="src-text">${esc(n.source || S.engine || '-')}</td>
          <td class="note-text">${esc(n.note || '')}</td>
        </tr>`;
    }).join('');
  }

  function renderMatrix(S) {
    const head = $('matrixHead');
    const body = $('matrixBody');
    head.innerHTML = '<th>版本 \\ 对手</th>' + OPPONENTS.map((o) => `<th class="num">${esc(o)}</th>`).join('');
    body.innerHTML = Object.keys(S.matrix).map((v) => {
      const cells = OPPONENTS.map((o) => {
        const c = S.matrix[v]?.[o];
        if (!c) return '<td class="cell muted">—</td>';
        return `<td class="cell" style="background:${heatColor(c.winrate)}">
          <div class="wr">${pct(c.winrate)}</div>
          <div class="ci">[${pct(c.ciLower)}, ${pct(c.ciUpper)}]</div>
          <div class="gn">n=${c.games}${c.failures ? ' · 失败' + c.failures : ''}</div>
        </td>`;
      }).join('');
      return `<tr><td><span class="node-name">${esc(v)}</span></td>${cells}</tr>`;
    }).join('');
  }

  function renderHardGates(S) {
    const g = S.hardGates;
    if (!g) return;
    $('gateCaliber').textContent = `目标 n≥${g.target.minGames} · 胜率≥${(g.target.minWinrate * 100)}% · CI 下界≥${(g.target.minCiLower * 100)}% · 大牌组池`;
    $('gateBody').innerHTML = g.gates.map((x) => {
      if (x.missing) return `<tr><td>${esc(x.opponent)}</td><td class="num muted">N/A</td><td class="muted">-</td><td class="muted">-</td><td class="num muted">N/A</td><td class="muted">-</td><td class="muted">-</td><td class="gate-fail">否</td><td class="note-text">${esc(x.note)}</td></tr>`;
      const bp = x.bigPool, ip = x.internalPool;
      const cls = x.passed ? 'gate-pass' : 'gate-fail';
      return `<tr>
        <td><span class="node-name">${esc(x.opponent)}</span></td>
        <td class="num">${bp ? bp.games : '未跑'}</td>
        <td class="num">${bp ? pct(bp.winrate) : '-'}</td>
        <td class="ci-text">${bp ? `[${pct(bp.ciLower)}, ${pct(bp.ciUpper)}]` : '-'}</td>
        <td class="num">${ip ? ip.games : 'N/A'}</td>
        <td class="num">${ip ? pct(ip.winrate) : '-'}</td>
        <td class="ci-text">${ip ? `[${pct(ip.ciLower)}, ${pct(ip.ciUpper)}]` : '-'}</td>
        <td class="${cls}">${x.passed ? '是' : '否'}</td>
        <td class="note-text">${esc(x.reasons.join('；'))}</td>
      </tr>`;
    }).join('');
  }

  function renderHearthPilot(S) {
    const root = $('hpPanel');
    const hp = (S.externalOpponents || [])[0];
    if (!hp) { root.innerHTML = '<p class="muted">暂无 HearthPilot 跨引擎对局记录。</p>'; return; }
    const rows = [
      ['对局（320 局批次）', `${hp.games} 局 · ${hp.wins} 胜 / ${hp.losses} 负 / ${hp.draws} 平 · 胜率 ${pct(hp.winrate)} · Wilson 95% CI [${pct(hp.ciLower)}, ${pct(hp.ciUpper)}]`],
      ['先手 / 后手', `${hp.first ? `先手 ${hp.first.wins}/${hp.first.games}（${pct(hp.first.winrate)}）` : '-'} · ${hp.second ? `后手 ${hp.second.wins}/${hp.second.games}（${pct(hp.second.winrate)}）` : '-'}`],
      ['对局细节', `局均回合 ${f1(hp.avgTurns, 2)}；HP 决策 ${hp.hpDecisions} 次；回退贪心 ${hp.hpFailures} 次；引擎崩溃 ${hp.bridgeErrors} 次`],
    ];
    if (hp.fiftyDeck) {
      const f50 = hp.fiftyDeck;
      rows.push(['vs HearthPilot（>50 牌组，staged）', `${f50.deckCount} 套可玩牌组 × ${f50.gamesPerDeck} 局 = ${f50.games} 局 · ${f50.wins} 胜 / ${f50.losses} 负 / ${f50.draws} 平 · 胜率 ${pct(f50.winrate)} · Wilson 95% CI [${pct(f50.ciLower)}, ${pct(f50.ciUpper)}] · 每套正胜率 ${f50.positiveDecks}/${f50.deckCount}（先手 ${pct(f50.first?.winrate)} / 后手 ${pct(f50.second?.winrate)}；HP 决策 ${f50.hpDecisions}、回退 ${f50.hpFailures}、超时/崩溃 ${f50.bridgeErrors}）`]);
      rows.push(['>50 牌组达标口径（如实）', '整体 ≥75% 且 CI 下界 >70% 在该 staged 口径通过；但每套仅 40 局，未达 ≥200–400 局 complete 口径；保真度仍 B-，不计入主 Elo。']);
    }
    rows.push(['理解力对比（vs HP，如实）', `${esc(hp.understandingComparison?.method || 'HP 无后验接口，无法公平计算')}<br>${esc(hp.understandingComparison?.ourReference || '')}<br>${esc(hp.understandingComparison?.limitation || '')}`]);
    rows.push(['保真度', `${esc(hp.fidelity.level)} · ${esc(hp.fidelity.note)}`]);
    rows.push(['合规隔离', esc(hp.inclusion)]);
    root.innerHTML = `
      <div class="table-scroll">
        <table class="strength-table">
          <tbody>
            ${rows.map(([k, v]) => `<tr><td><span class="node-name">${esc(k)}</span></td><td class="note-text">${v}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      ${hp.fidelity.missingFeatures?.length ? `<p class="muted" style="font-size:11.5px;line-height:1.6">缺失事实层（掩码置零）：${esc(hp.fidelity.missingFeatures.join('；'))}</p>` : ''}`;
  }

  function renderMilestones(S) {
    const root = $('milestonePanel');
    const MS = S.milestones;
    if (!MS || !MS.available) {
      root.innerHTML = '<p class="muted">里程碑时间线未接入（training/milestones/timeline.json 缺失）。</p>';
      return;
    }
    const rows = MS.items.map((m) => {
      const r = m.recognition || {}, st = m.structure || {}, d = m.delta || {}, dr = d.recognition || {}, ds = d.structure || {};
      const delta = [
        dr.top1 != null ? `Top-1 ${dr.top1 >= 0 ? '+' : ''}${(dr.top1 * 100).toFixed(1)}pt` : null,
        dr.top5 != null ? `Top-5 ${dr.top5 >= 0 ? '+' : ''}${(dr.top5 * 100).toFixed(1)}pt` : null,
        ds.keyCardRecall != null ? `召回 ${ds.keyCardRecall >= 0 ? '+' : ''}${(ds.keyCardRecall * 100).toFixed(1)}pt` : null,
      ].filter(Boolean).join('，') || (d.note || '—');
      const heroCells = (m.byHero || []).map((h) => `${esc(h.heroId)} ${pct(h.top1)} / ${pct(h.top5)}（置信 ${pct(h.confidence)}）`);
      const report = m.reportMd || m.reportJson || '-';
      return `<tr>
        <td><span class="node-name">M${m.milestone}</span></td>
        <td class="num">${m.totalGames ?? '-'}</td>
        <td class="num">${pct(r.top1)}</td>
        <td class="num">${pct(r.top5)}</td>
        <td class="num">${pct(r.confidence)}</td>
        <td class="num">${pct(st.keyCardRecall)}</td>
        <td class="num">${pct(st.curveMatch)}</td>
        <td class="num">${pct(st.comboRecall)}</td>
        <td class="note-text">${esc(delta)}</td>
        <td class="note-text">${esc(report)}</td>
      </tr>${heroCells.length ? `<tr><td colspan="10" class="note-text muted">分职业：${heroCells.join('；')}</td></tr>` : ''}`;
    }).join('');
    root.innerHTML = `
      <p class="muted" style="font-size:12px">共 ${MS.count} 个里程碑 · 更新 ${esc(MS.updatedAt || '-')} · 来源 ${esc(MS.source || '-')}</p>
      <table class="strength-table">
        <thead><tr><th>里程碑</th><th class="num">累计局数</th><th class="num">Top-1</th><th class="num">Top-5</th><th class="num">置信度</th><th class="num">关键牌召回</th><th class="num">曲线匹配</th><th class="num">Combo 召回</th><th>较上一里程碑 Δ</th><th>报告</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  function renderRounds(S) {
    const rd = S.rounds || { index: [] };
    const root = $('roundPanel');
    if (!rd.index.length) { root.innerHTML = '<p class="muted">暂无轮次归档。</p>'; return; }
    root.innerHTML = rd.index.map((e) => `
      <div class="gate-row">
        <span class="opp">round ${e.round}</span>
        <span class="wr">最高 ${esc(e.topNode?.id || '-')} · Elo ${f1(e.topNode?.elo)}</span>
        <span class="ci">${esc(e.archivedAt || '-')} · ${esc(e.note || '')}</span>
      </div>`).join('');
  }

  function renderH2H(S) {
    const body = $('h2hBody');
    body.innerHTML = Object.keys(S.h2h).map((t) => {
      const h = S.h2h[t];
      if (h.missing) {
        return `<tr><td><span class="node-name">${esc(t)}</span></td><td class="num muted">N/A</td><td class="muted">-</td><td class="muted">-</td><td class="muted">-</td><td class="muted">-</td><td class="muted">-</td><td class="muted">-</td><td class="muted">-</td></tr>`;
      }
      const st = h.strengthTest;
      const pCls = st.significant ? 'gate-fail' : 'gate-pass';
      return `<tr>
        <td><span class="node-name">${esc(t)}</span></td>
        <td class="num">${h.games} <span class="muted">/ 簇 ${h.clusters}</span></td>
        <td class="num">${h.wins}/${h.losses}/${h.draws}</td>
        <td class="num">${pct(h.winrate)}</td>
        <td class="ci-text">[${pct(h.bootstrapCi.lower)}, ${pct(h.bootstrapCi.upper)}]</td>
        <td class="num">${st.majorityWin}/${st.majorityLoss}/${st.tie}</td>
        <td class="num ${pCls}">${f1(st.p, 4)}</td>
        <td class="num">${h.mcnemar.b}/${h.mcnemar.c}</td>
        <td class="num">${f1(h.mcnemar.p, 4)}</td>
      </tr>`;
    }).join('');
  }

  function renderVvMatrix(S) {
    const vids = Object.keys(S.vvMatrix);
    $('vvHead').innerHTML = '<th>行 \\ 列</th>' + vids.map((v) => `<th class="num">${esc(v)}</th>`).join('');
    $('vvBody').innerHTML = vids.map((v) => {
      const cells = vids.map((u) => {
        const r = S.vvMatrix[v][u];
        if (!r) return '<td class="num muted">N/A</td>';
        if (r.self) return '<td class="num muted">—</td>';
        return `<td class="num">${pct(r.winrate)}<br><span class="ci">n=${r.games}</span></td>`;
      });
      return `<tr><td><span class="node-name">${esc(v)}</span></td>${cells.join('')}</tr>`;
    }).join('');
  }

  function renderLegacy(S) {
    const root = $('legacyPanel');
    root.innerHTML = S.legacyPanel.map((L) => {
      const rows = Object.keys(L.bots).map((b) => {
        const x = L.bots[b];
        if (!x) return `<tr><td>${esc(b)}</td><td class="num muted">N/A</td><td class="muted">-</td><td class="muted">-</td><td class="muted">-</td></tr>`;
        return `<tr>
          <td>${esc(b)}</td>
          <td class="num">${x.games}</td>
          <td class="num">${x.wins}/${x.losses}/${x.draws}</td>
          <td class="num">${pct(x.winrate)}</td>
          <td class="ci-text">[${pct(x.ciLower)}, ${pct(x.ciUpper)}]</td>
        </tr>`;
      }).join('');
      return `<div class="gate-rows" style="margin-top:10px">
        <div class="note-text">${esc(L.label)} (${esc(L.id)}) · ${esc(L.note)}</div>
        <table class="strength-table"><thead><tr><th>bot</th><th class="num">对局</th><th class="num">胜/负/平</th><th class="num">胜率</th><th>95% CI</th></tr></thead><tbody>${rows}</tbody></table>
      </div>`;
    }).join('');
  }

  function renderSolo(S) {
    const s = S.solo100m;
    const el = $('soloPanel');
    if (!s || !s.available) { el.innerHTML = `<p class="muted">${esc(s?.note || '暂无 100M 进度数据')}</p>`; return; }
    const pctVal = s.percent ?? 0;
    el.innerHTML = `
      <div class="progress-track"><i style="width:${Math.min(100, pctVal)}%"></i></div>
      <div class="metric-line"><span class="k">累计对局</span><span class="v">${(s.totalGames ?? 0).toLocaleString()} / ${(s.targetGames ?? 0).toLocaleString()}（${pctVal}%）</span></div>
      <div class="metric-line"><span class="k">速率</span><span class="v">${f1(s.gamesPerSec)} 局/秒</span></div>
      <div class="metric-line"><span class="k">ETA</span><span class="v">${esc(s.etaHuman || '-')}</span></div>
      <div class="metric-line"><span class="k">进程 × worker</span><span class="v">${esc(s.processes)} × ${esc(s.workers)}</span></div>
      <div class="metric-line"><span class="k">失败</span><span class="v">${s.failures}</span></div>
      <div class="metric-line"><span class="k">更新时间</span><span class="v">${esc(s.updatedAt || '-')}</span></div>
      <div class="metric-line"><span class="k">来源</span><span class="v" style="font-weight:400">${esc(s.source || '-')}</span></div>
      ${s.note ? `<p class="muted" style="font-size:11px;line-height:1.6">${esc(s.note)}</p>` : ''}`;
  }

  function renderDeck(S) {
    const d = S.deck;
    const el = $('deckPanel');
    if (!d || !d.available) { el.innerHTML = `<p class="muted">${esc(d?.note || '暂无卡组评测数据')}</p>`; return; }
    const lib = d.library || {}, ood = d.ood || {}, oodN3 = d.oodN3 || {}, legacyLib = d.legacyLibrary || {};
    const cell = (k, v) => `<div class="deck-cell"><div class="k">${esc(k)}</div><div class="v">${v}</div></div>`;
    el.innerHTML = `
      <div class="metric-line"><span class="k">模型</span><span class="v">${esc(d.model.version || '-')}</span></div>
      <div class="metric-line"><span class="k">训练时间 / 样本</span><span class="v">${esc(d.model.trainedAt || '-')} · n=${esc(d.model.nSamples ?? '-')}</span></div>
      <div class="deck-grid">
        ${cell('库内 Top-1（N=12·新441库）', pct(lib.top1))}
        ${cell('库内 30 张一致（N=12·新441库）', pct(lib.predAccuracy))}
        ${cell('OOD N=3 Jaccard（旧433·n=17494）', pct(oodN3.predJaccard))}
        ${cell('OOD N=12 Jaccard（旧433·n=17494）', pct(ood.predJaccard))}
        ${cell('OOD N=12 strict Jaccard', pct(ood.strictJaccard))}
        ${cell('OOD N=12 predRecall', pct(ood.predRecall))}
        ${cell('旧库内 n=30 30张一致（N=12）', pct(legacyLib.predAccuracy))}
        ${cell('OOD 30张完全一致率', '0%（真值模板不在候选池）')}
      </div>
      ${d.note ? `<div class="metric-line"><span class="k">口径说明</span><span class="v" style="font-weight:400">${esc(d.note)}</span></div>` : ''}
      ${d.timing ? `<div class="metric-line"><span class="k">推理耗时</span><span class="v">median ${d.timing.median}ms · p95 ${d.timing.p95}ms · max ${d.timing.max}ms（n=${d.timing.samples}）</span></div>` : ''}
      <div class="metric-line"><span class="k">来源</span><span class="v" style="font-weight:400">${esc(d.source || '-')}</span></div>`;
  }

  function renderLimitations(S) {
    $('limitationsList').innerHTML = S.limitations.map((l) => `<li>${esc(l)}</li>`).join('');
  }

  function renderMeta(S) {
    $('metaBadge').textContent = `生成 ${S.generatedAt || '-'}`;
  }

  async function load() {
    let S = window.__STRENGTH__ || null;
    if (!S) {
      try {
        const res = await fetch('/api/strength', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        S = await res.json();
      } catch (e) {
        $('overviewCards').innerHTML = `<p class="muted">强度数据加载失败：${esc(e.message)}</p>`;
        return;
      }
    }
    renderMeta(S);
    renderOverview(S);
    renderEloTable(S);
    renderMatrix(S);
    renderHardGates(S);
    renderHearthPilot(S);
    renderMilestones(S);
    renderRounds(S);
    renderH2H(S);
    renderVvMatrix(S);
    renderLegacy(S);
    renderSolo(S);
    renderDeck(S);
    renderLimitations(S);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})();
