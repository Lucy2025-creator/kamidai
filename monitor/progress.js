/* KAMIDAI v7.3 · 进步追踪视图（纯静态，零外部依赖）
 * 数据通道：REST /api/progress（只读训练/评测 JSON 聚合）+ SSE type=progress；8s 轮询兜底。
 * 所有指标均标注来源/口径；缺失字段显示 —，不伪造。
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const fmt = (n, d = 2) => (n == null || Number.isNaN(n) ? '—' : Number(n).toFixed(d));
  const pct = (n) => (n == null ? '—' : Math.round(n * 100) + '%');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));

  function fmtEta(sec) {
    if (sec == null || !Number.isFinite(sec)) return '—';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  let timer = null;
  let active = false;

  // ---------- 渲染 ----------
  function renderOverview(p) {
    const w = p.weights || {};
    $('poVersion').textContent = w.version || '—';
    $('poWeightsMeta').textContent = [
      w.trainingDate ? `训练 ${w.trainingDate}` : null,
      w.unseenWinrate != null ? `未见牌组胜率 ${pct(w.unseenWinrate)}` : null,
    ].filter(Boolean).join(' · ') || '权重元信息缺失';

    const pr = p.progress || {};
    const total = pr.totalGames ?? 0, target = pr.targetGames || 100_000_000;
    const ratio = target > 0 ? Math.min(100, (total / target) * 100) : 0;
    $('poProgressBar').style.width = ratio.toFixed(2) + '%';
    $('poProgressStats').textContent = `累计 ${num(total)} / ${num(target)} · 滚动 ${fmt(pr.rollingGamesPerSec, 0)} gps · 会话 ${fmt(pr.sessionGamesPerSec, 0)} gps · 剩余 ${num(pr.remainingGames)} · ETA ${fmtEta(pr.etaSec)}`;

    const ph = p.phase && p.phase.current;
    $('poPhase').textContent = ph ? ph.name : '—';
    const hp = p.phase && p.phase.hpBridge;
    $('poHpBridge').textContent = hp
      ? `HP 桥接：${hp.status || 'unknown'}${hp.ready ? '（已就绪）' : '（未接入前不派发 HP 对局、不伪造样本）'}`
      : 'HP 桥接状态缺失';
  }

  function renderPhases(p) {
    const phases = (p.phase && p.phase.phases) || [];
    if (!phases.length) { $('poPhases').innerHTML = '<p class="muted">阶段配比缺失。</p>'; return; }
    $('poPhases').innerHTML = phases.map((ph) => {
      const opp = ph.opponents || {};
      const rows = Object.entries(opp).map(([k, v]) => `
        <div class="phase-row">
          <span class="p-name">${esc(k)}</span>
          <span class="p-bar"><i style="width:${Math.max(2, (v || 0) * 100)}%"></i></span>
          <span class="p-num">${pct(v)}</span>
        </div>`).join('');
      return `<div class="phase${ph.id === (p.phase && p.phase.current && p.phase.current.id) ? ' current' : ''}">
        <div class="phase-head">${esc(ph.name)}${ph.untilGames != null ? ` <em>≤ ${num(ph.untilGames)} 局</em>` : ''}${ph.hpAllowed ? ' · HP 允许' : ''}</div>
        ${rows}
      </div>`;
    }).join('');
  }

  function renderWinrate(p) {
    const w = p.winrate || {};
    const ci = w.ci95 || {};
    $('poWinrate').innerHTML = `
      <div class="wr-row"><span>对局</span><b>${num(w.games)}</b></div>
      <div class="wr-row"><span>胜 / 负 / 平</span><b>${num(w.wins)} / ${num(w.losses)} / ${num(w.draws)}</b></div>
      <div class="wr-row"><span>胜率</span><b>${pct(w.winrate)}</b><span class="muted">95% CI ${fmt(ci.lower)} – ${fmt(ci.upper)}</span></div>
      <div class="muted wr-src">来源：${esc(w.source || '—')}</div>`;
    drawWinrateChart(w.recent || []);
  }

  function drawWinrateChart(recent) {
    const c = $('poWinrateChart'), ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#3a3150'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(30, 8); ctx.lineTo(30, H - 20); ctx.lineTo(W - 10, H - 20); ctx.stroke();
    if (!recent.length) { ctx.fillStyle = '#9c93b5'; ctx.font = '12px sans-serif'; ctx.fillText('精选池暂无对局', 40, H / 2); return; }
    const x = (i) => 30 + (i / Math.max(1, recent.length - 1)) * (W - 40);
    const y = (v) => H - 20 - Math.max(0, Math.min(1, v)) * (H - 32);
    ctx.strokeStyle = '#7bc96f'; ctx.lineWidth = 2; ctx.beginPath();
    recent.forEach((r, i) => { i ? ctx.lineTo(x(i), y(r.outcome)) : ctx.moveTo(x(i), y(r.outcome)); });
    ctx.stroke();
    ctx.fillStyle = '#7bc96f';
    recent.forEach((r, i) => { ctx.beginPath(); ctx.arc(x(i), y(r.outcome), 2.2, 0, Math.PI * 2); ctx.fill(); });
  }

  function renderElo(p) {
    const elo = p.elo || {};
    const cur = elo.current;
    const delta = elo.delta || {};
    const nodes = elo.nodes || [];
    const head = cur
      ? `<div class="elo-current">当前榜：<b>${esc(cur.id)}</b> · ELO ${fmt(cur.elo, 1)} <span class="muted">${esc(delta.note || '')}</span></div>`
      : '<div class="muted">ELO 榜缺失。</div>';
    const rows = nodes.slice(0, 8).map((n) => `
      <div class="mini-row">
        <span>${esc(n.label)}</span>
        <span>${fmt(n.elo, 1)}</span>
        <span class="muted">${fmt(n.eloLower, 1)}–${fmt(n.eloUpper, 1)}</span>
        <span>${num(n.games)}</span>
        <span>${num(n.wins)}–${num(n.losses)}</span>
      </div>`).join('');
    $('poElo').innerHTML = head + (rows || '<p class="muted">无节点记录。</p>');
  }

  function renderBelief(p) {
    const b = p.belief;
    const s = p.search || {};
    if (!b) { $('poBelief').innerHTML = '<p class="muted">卡组识别评测缺失（belief/smoke）。</p>'; return; }
    const rows = b.byOpponent.map((o) => `
      <div class="mini-row">
        <span>${esc(o.opponent)}</span>
        <span>${pct(o.winrate)}</span>
        <span class="muted">${fmt(o.ci95?.lower)}–${fmt(o.ci95?.upper)}</span>
        <span>Top-1 ${pct(o.top1Accuracy)}</span>
        <span class="muted">触发 ${num(o.triggeredCorrect)}/${num(o.triggeredWrong)}</span>
      </div>`).join('');
    $('poBelief').innerHTML = `
      <div class="belief-summary">
        <span>平均 Top-1：<b>${pct(b.top1)}</b></span>
        <span>校准 ECE：<b>${fmt(b.ece, 3)}</b></span>
        <span class="muted">搜索：深度 ${s.depth ?? '—'} · 宽度 ${s.width ?? '—'} · 世界 ${s.worlds ?? '—'} · 预算 ${s.budget ?? '—'} · 搜索比 ${pct(s.searchRatio)}</span>
      </div>` + (rows || '<p class="muted">无分项记录。</p>');
  }

  function renderOpponents(p) {
    const o = p.opponents;
    if (!o || !o.record) { $('poOpponents').innerHTML = '<p class="muted">对手分项记录缺失（train/summary）。</p>'; return; }
    const rows = o.record.map((r) => `
      <div class="mini-row">
        <span>${esc(r.opponent)}</span>
        <span>${num(r.games)}</span>
        <span>${num(r.wins)}–${num(r.losses)}</span>
        <span>${pct(r.winrate)}</span>
        <span class="muted">${fmt(r.ci95?.lower)}–${fmt(r.ci95?.upper)}</span>
      </div>`).join('');
    $('poOpponents').innerHTML = rows || '<p class="muted">无分项记录。</p>';
  }

  function renderMilestones(p) {
    const ms = p.milestones || [];
    if (!ms.length) { $('poMilestones').innerHTML = '<p class="muted">里程碑时间线缺失（milestones/timeline）。</p>'; return; }
    $('poMilestones').innerHTML = ms.slice(-5).reverse().map((m) => {
      const r = m.recognition || {}, st = m.structure || {}, d = m.delta || {};
      return `<div class="milestone">
        <div class="ms-head">里程碑 ${num(m.milestone)} · 累计 ${num(m.totalGames)} <span class="muted">${esc(m.status || '')}</span></div>
        <div class="ms-grid">
          <span>Top-1 ${pct(r.top1)}</span><span>Top-5 ${pct(r.top5)}</span>
          <span>置信 ${pct(r.confidence)}</span><span>熵 ${fmt(r.entropy, 2)}</span>
          <span>关键牌召回 ${pct(st.keyCardRecall)}</span><span>曲线匹配 ${pct(st.curveMatch)}</span>
          <span>Combo 召回 ${pct(st.comboRecall)}</span>
        </div>
        <div class="ms-delta">Δ 上一轮：${d.previous != null ? `M${num(d.previous)}` : '—'} · 显著性：${esc(d.significance || '同源/不显著/样本不足')}${d.note ? ` · ${esc(d.note)}` : ''}</div>
      </div>`;
    }).join('');
  }

  function render(p) {
    if (!p) return;
    renderOverview(p);
    renderPhases(p);
    renderWinrate(p);
    renderElo(p);
    renderBelief(p);
    renderOpponents(p);
    renderMilestones(p);
  }

  async function loadProgress() {
    try {
      const res = await fetch('/api/progress');
      const data = await res.json();
      render(data);
    } catch { /* 轮询失败保留上次视图 */ }
  }

  function activate() {
    active = true;
    $('progressPane').hidden = false;
    loadProgress();
    if (!timer) timer = setInterval(loadProgress, 8000);
  }

  function deactivate() {
    active = false;
    $('progressPane').hidden = true;
  }

  // ---------- 页签与 SSE ----------
  function bindTab() {
    $('tabProgress').addEventListener('click', () => {
      document.dispatchEvent(new CustomEvent('kamidai:switch', { detail: 'progress' }));
    });
  }

  function connectSSE() {
    const es = new EventSource('/events');
    es.onmessage = (msg) => {
      let ev; try { ev = JSON.parse(msg.data); } catch { return; }
      if (ev.type === 'progress' && active) render(ev.data);
    };
    es.onerror = () => { /* 自动重连 */ };
  }

  bindTab();
  connectSSE();
  window.__kamidaiProgress = { activate, deactivate };
})();
