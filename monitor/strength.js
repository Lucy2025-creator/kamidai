// KAMIDAI 模型强度总览 · 渲染逻辑
// 在线：fetch /api/strength；离线快照：window.__STRENGTH__（由 strength-report.mjs 内嵌）。
(function () {
  'use strict';

  const OPPONENTS = ['random', 'greedy', 'score', 'mcts'];

  const $ = (id) => document.getElementById(id);
  const pct = (x) => (x == null || Number.isNaN(x)) ? '-' : (x * 100).toFixed(1) + '%';
  const f1 = (x) => (x == null || Number.isNaN(x)) ? '-' : Number(x).toFixed(1);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function heatColor(wr) {
    // 0 → 暗红，0.5 → 暗紫，1 → 绿；返回 rgba 字符串。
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
    const gate = dep.gate;
    $('gateBadge').textContent = gate.allPass ? '门禁全 PASS' : '门禁未全 PASS';
    $('gateBadge').className = 'badge ' + (gate.allPass ? 'pass' : 'fail');

    const cards = $('overviewCards');
    const highIsDep = high && high.id === dep.version;
    cards.innerHTML = `
      <div class="ov-card deployed">
        <div class="k">部署版本（当前线上权重）<span class="tag">DEPLOYED</span></div>
        <div class="v">${esc(dep.version)}</div>
        <div class="sub">权重生成：${esc(dep.weightsTrainedAt || '-')}<br>权重文件：${esc(dep.weightsFile || '-')}</div>
      </div>
      <div class="ov-card highest">
        <div class="k">本次评测最高版本<span class="tag">TOP</span></div>
        <div class="v">${esc(high ? high.id : '-')}</div>
        <div class="sub">Elo ${f1(high && high.elo)}（95% CI [${f1(high && high.eloLower)}, ${f1(high && high.eloUpper)}]）${highIsDep ? '· 即当前部署版' : '· 与部署版不同，见排行榜'}</div>
      </div>`;

    const rows = $('gateRows');
    rows.innerHTML = gate.rows.map((r) => `
      <div class="gate-row">
        <span class="opp">${esc(r.opponent)}</span>
        <span class="wr ${r.pass ? 'gate-pass' : 'gate-fail'}">胜率 ${pct(r.winrate)} · ${r.pass ? 'PASS' : 'FAIL'}</span>
        <span class="ci">CI [${pct(r.ciLower)}, ${pct(r.ciUpper)}] · n=${r.games}</span>
        <span class="ci">${esc(r.reason)}</span>
      </div>`).join('');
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
          <td><span class="node-name">${esc(n.id)}</span></td>
          <td><span class="node-kind">${kind}</span></td>
          <td class="num">
            <div style="display:flex;align-items:center;gap:8px;justify-content:flex-end">
              <span class="elo-bar"><i style="width:${barW}%"></i></span>
              <strong>${f1(n.elo)}</strong>
            </div>
          </td>
          <td class="ci-text">[${f1(n.eloLower)}, ${f1(n.eloUpper)}]</td>
          <td class="num">${n.games}</td>
          <td class="src-text">${esc(n.source || n.engine || '-')}</td>
          <td class="note-text">${esc(n.note || '')}</td>
        </tr>`;
    }).join('');
  }

  function renderMatrix(S) {
    const head = $('matrixHead');
    const body = $('matrixBody');
    head.innerHTML = '<th>版本 \\\\ 对手</th>' + OPPONENTS.map((o) => `<th class="num">${esc(o)}</th>`).join('');
    body.innerHTML = S.evolution.map((e) => {
      const cells = OPPONENTS.map((o) => {
        const c = S.matrix[e.version]?.[o];
        if (!c) return '<td class="cell muted">—</td>';
        return `<td class="cell" style="background:${heatColor(c.winrate)}">
          <div class="wr">${pct(c.winrate)}</div>
          <div class="ci">[${pct(c.ciLower)}, ${pct(c.ciUpper)}]</div>
          <div class="gn">n=${c.games}${c.failures ? ' · 失败' + c.failures : ''}</div>
        </td>`;
      }).join('');
      return `<tr><td><span class="node-name">${esc(e.version)}</span></td>${cells}</tr>`;
    }).join('');
  }

  function renderOpponentBars(S) {
    const dep = S.deployed.version;
    const high = S.highestVersion ? S.highestVersion.id : null;
    const root = $('opponentBars');

    const blocks = OPPONENTS.map((o) => {
      const d = S.matrix[dep]?.[o];
      const h = high && high !== dep ? S.matrix[high]?.[o] : null;
      const row = (label, c, cls) => {
        if (!c) return '';
        const left = Math.max(0, c.ciLower * 100);
        const right = Math.min(100, c.ciUpper * 100);
        return `
          <div class="bar-row">
            <span class="label">${esc(label)}</span>
            <div class="bar-track">
              <div class="bar-fill ${cls}" style="width:${(c.winrate * 100).toFixed(1)}%"></div>
              <div class="bar-ci" style="left:${left}%;width:${(right - left).toFixed(1)}%"></div>
            </div>
            <span class="bar-value">${pct(c.winrate)} <span class="ci">[${pct(c.ciLower)}, ${pct(c.ciUpper)}]</span></span>
          </div>`;
      };
      return `<div class="opp-block">
        <h3>对 ${esc(o)}</h3>
        <div class="legend">
          <span><i class="sw" style="background:var(--blue)"></i>${esc(dep)} 部署版</span>
          ${high && high !== dep ? `<span><i class="sw" style="background:var(--gold)"></i>${esc(high)} 最高版</span>` : ''}
        </div>
        ${row(dep + '（部署）', d, 'deployed')}
        ${high && high !== dep ? row(high + '（最高）', h, 'highest') : ''}
      </div>`;
    }).join('');

    root.innerHTML = blocks;
  }

  function renderEvolution(S) {
    const ev = S.evolution.filter((e) => e.elo != null);
    const canvas = $('evolutionChart');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    if (!ev.length) {
      ctx.fillStyle = '#9c93b5';
      ctx.font = '13px sans-serif';
      ctx.fillText('暂无演进数据', 20, H / 2);
      return;
    }

    const padL = 64, padR = 24, padT = 24, padB = 46;
    const iw = W - padL - padR, ih = H - padT - padB;
    const eloSorted = ev.flatMap((e) => [e.eloLower, e.eloUpper]);
    let yMin = Math.min(...eloSorted), yMax = Math.max(...eloSorted);
    const pad = (yMax - yMin) * 0.15 || 50;
    yMin -= pad; yMax += pad;

    const x = (i) => padL + (ev.length === 1 ? iw / 2 : (i / (ev.length - 1)) * iw);
    const y = (v) => padT + ih - ((v - yMin) / (yMax - yMin)) * ih;

    // 网格 + Y 轴
    ctx.strokeStyle = '#3a3150';
    ctx.fillStyle = '#9c93b5';
    ctx.font = '11px sans-serif';
    const ticks = 5;
    for (let t = 0; t <= ticks; t++) {
      const v = yMin + ((yMax - yMin) * t) / ticks;
      const yy = y(v);
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
      ctx.textAlign = 'right'; ctx.fillText(v.toFixed(0), padL - 8, yy + 4);
    }

    // CI 带
    ctx.beginPath();
    ev.forEach((e, i) => { i === 0 ? ctx.moveTo(x(i), y(e.eloUpper)) : ctx.lineTo(x(i), y(e.eloUpper)); });
    for (let i = ev.length - 1; i >= 0; i--) ctx.lineTo(x(i), y(ev[i].eloLower));
    ctx.closePath();
    ctx.fillStyle = 'rgba(232,182,76,0.16)';
    ctx.fill();

    // 连线
    ctx.beginPath();
    ev.forEach((e, i) => { i === 0 ? ctx.moveTo(x(i), y(e.elo)) : ctx.lineTo(x(i), y(e.elo)); });
    ctx.strokeStyle = '#e8b64c';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 点 + 标签
    ev.forEach((e, i) => {
      ctx.beginPath(); ctx.arc(x(i), y(e.elo), 5, 0, Math.PI * 2);
      ctx.fillStyle = '#e8b64c'; ctx.fill();
      ctx.strokeStyle = '#17141f'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#ece7f5'; ctx.textAlign = 'center';
      ctx.fillText(`${e.elo.toFixed(0)}`, x(i), y(e.elo) - 12);
      ctx.fillStyle = '#9c93b5';
      ctx.fillText(e.version, x(i), H - 18);
    });

    // 图例
    ctx.fillStyle = '#9c93b5'; ctx.textAlign = 'left'; ctx.font = '11px sans-serif';
    ctx.fillRect(padL, 8, 14, 4); ctx.fillText('Elo（点线）', padL + 20, 14);
    ctx.fillStyle = 'rgba(232,182,76,0.16)'; ctx.fillRect(padL + 130, 8, 14, 4);
    ctx.fillStyle = '#9c93b5'; ctx.fillText('95% CI 带', padL + 150, 14);

    // 下方明细表
    const tbl = $('evolutionTable');
    tbl.innerHTML = `<table class="strength-table">
      <thead><tr><th>版本</th><th class="num">Elo</th><th>95% CI</th><th class="num">4 bot 平均胜率</th><th>平均 CI</th><th class="num">总对局</th><th>权重时间</th></tr></thead>
      <tbody>${ev.map((e) => `<tr>
        <td><span class="node-name">${esc(e.version)}</span></td>
        <td class="num">${f1(e.elo)}</td>
        <td class="ci-text">[${f1(e.eloLower)}, ${f1(e.eloUpper)}]</td>
        <td class="num">${pct(e.meanWinrate)}</td>
        <td class="ci-text">[${pct(e.meanCiLower)}, ${pct(e.meanCiUpper)}]</td>
        <td class="num">${e.games}</td>
        <td class="src-text">${esc(e.weightsTrainedAt || '-')}</td>
      </tr>`).join('')}</tbody></table>`;
  }

  function renderSolo(S) {
    const s = S.solo100m;
    const el = $('soloPanel');
    if (!s.available) { el.innerHTML = `<p class="muted">${esc(s.note || '暂无 100M 进度数据')}</p>`; return; }
    const pctVal = s.percent ?? 0;
    el.innerHTML = `
      <div class="progress-track"><i style="width:${Math.min(100, pctVal)}%"></i></div>
      <div class="metric-line"><span class="k">累计对局</span><span class="v">${s.totalGames.toLocaleString()} / ${s.targetGames.toLocaleString()}（${pctVal}%）</span></div>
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
    if (!d.available) { el.innerHTML = `<p class="muted">${esc(d.note || '暂无卡组评测数据')}</p>`; return; }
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
    renderOpponentBars(S);
    renderEvolution(S);
    renderSolo(S);
    renderDeck(S);
    renderLimitations(S);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})();
