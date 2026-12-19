/* KAMIDAI 实时监控面板（纯静态，零依赖）
 * 数据通道：SSE /events + REST /api/status /api/replays /api/replay/:id
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const state = {
    mode: 'live',
    godView: false,
    followLive: true,
    snapshot: null,
    decision: null,
    intel: null,
    liveMetrics: null,
    status: null,
    log: [],
    replay: null,       // { meta, events: [...] }
    replayIndex: 0,
    replayTimer: null,
    replays: [],
  };

  // ---------- 工具 ----------
  const fmt = (n, d = 2) => (n == null || Number.isNaN(n) ? '-' : Number(n).toFixed(d));
  const pct = (n) => (n == null ? '-' : Math.round(n * 100) + '%');
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function sideLabel(side) { return side === 'player' ? '我方' : '敌方'; }

  // ---------- 渲染：棋盘 ----------
  function cardShort(c) {
    if (!c) return null;
    const kw = Array.isArray(c.kw) ? c.kw : (c.kw && typeof c.kw === 'object') ? Object.keys(c.kw).filter((k) => c.kw[k]) : [];
    return {
      cardId: c.cardId, name: c.name || c.cardId, cost: c.cost, type: c.type,
      atk: c.atk, hp: c.hp, maxHp: c.maxHp ?? c.hp, dur: c.dur, kw, race: c.race || null, text: c.text || '',
    };
  }

  function renderHero(side, p) {
    const prefix = side === 'player' ? 'player' : 'enemy';
    $(prefix + 'Name').textContent = p.heroName || sideLabel(side);
    $(prefix + 'Hp').textContent = p.hp;
    const armorEl = $(prefix + 'Armor');
    if (p.armor > 0) { armorEl.hidden = false; armorEl.textContent = '🛡 ' + p.armor; } else { armorEl.hidden = true; }
    $(prefix + 'Mana').textContent = `${p.mana}/${p.maxMana}`;
    $(prefix + 'Portrait').textContent = (p.heroName || '?').slice(0, 1);

    const weaponEl = $(prefix + 'Weapon');
    if (p.weapon) {
      weaponEl.hidden = false;
      weaponEl.textContent = `⚔ ${p.weapon.name} ${p.weapon.atk}/${p.weapon.dur ?? p.weapon.maxDur}`;
    } else { weaponEl.hidden = true; }

    const locEl = $(prefix + 'Location');
    if (p.location) {
      locEl.hidden = false;
      locEl.textContent = `📍 ${p.location.name}（耐久 ${p.location.dur ?? '?'}）`;
    } else { locEl.hidden = true; }

    const secEl = $(prefix + 'Secrets');
    secEl.innerHTML = (p.secrets || []).map((s) => `<span class="secret" title="${escapeHtml(s.name || '奥秘')}">?</span>`).join('');
  }

  function minionHtml(c, side) {
    const kw = (c.kw || []).join(' · ');
    return `<div class="minion side-${side}">
      <div class="m-name">${escapeHtml(c.name)}</div>
      <div class="m-kw">${escapeHtml(kw)}</div>
      <div class="m-stat"><span class="m-atk">${c.atk ?? 0}</span><span class="m-hp">${c.hp ?? 0}</span></div>
    </div>`;
  }

  function renderBoard(snap) {
    if (!snap || !snap.players) return;
    const P = snap.players.player, E = snap.players.enemy;
    renderHero('player', P);
    renderHero('enemy', E);

    $('playerBoard').innerHTML = (P.board || []).map((c) => minionHtml(cardShort(c), 'player')).join('');
    $('enemyBoard').innerHTML = (E.board || []).map((c) => minionHtml(cardShort(c), 'enemy')).join('');

    // 手牌
    $('playerHand').innerHTML = (P.hand || []).map((c) => {
      const cc = cardShort(c);
      return `<div class="hand-card"><span class="h-cost">${cc.cost ?? 0}</span><span class="h-name">${escapeHtml(cc.name)}</span></div>`;
    }).join('');

    const enemyHand = $('enemyHand');
    if (state.godView) {
      enemyHand.classList.remove('back');
      enemyHand.innerHTML = (E.hand || []).map((c) => {
        const cc = cardShort(c);
        return `<div class="hand-card"><span class="h-cost">${cc.cost ?? 0}</span><span class="h-name">${escapeHtml(cc.name)}</span></div>`;
      }).join('');
    } else {
      enemyHand.classList.add('back');
      enemyHand.innerHTML = (E.hand || []).map(() => `<div class="hand-card back"></div>`).join('');
    }

    $('turnBadge').textContent = `回合 ${snap.turn ?? '-'}`;
    const active = snap.active ? sideLabel(snap.active) : '-';
    $('activeBadge').textContent = `当前回合：${active}`;

    if (snap.winner) {
      const w = snap.winner === 'draw' ? '平局' : `${sideLabel(snap.winner)}获胜`;
      $('decisionBadge').textContent = `对局结束：${w}`;
      $('decisionBadge').classList.add('live');
    }
  }

  // ---------- 渲染：决策解释 ----------
  function renderDecision(dec, intel) {
    if (dec) {
      state.decision = dec;
      const summary = $('decisionSummary');
      const reason = dec.summary || (dec.lethal ? '存在本回合斩杀线，直接执行。' : '按当前胜率最高的动作执行。');
      summary.innerHTML = `
        <div class="chosen">${escapeHtml(dec.bestText || '结束回合')}</div>
        <div class="reason">${escapeHtml(reason)}</div>
        <div class="reason">静态胜率 ${pct(dec.staticWinrate ?? dec.baseProb)} · 推演胜率 ${pct(dec.winrate)} · 推演权重 α=${fmt(dec.alpha)} · 耗时 ${dec.elapsedMs ?? 0}ms${dec.lethal ? ' · 斩杀线' : ''}${dec.desperation ? ' · 孤注一掷' : ''}</div>`;

      const tbl = $('candTable');
      const rows = (dec.candidates || []).map((c, i) => `
        <div class="cand-row ${i === 0 ? 'best' : ''}">
          <span class="c-text">${escapeHtml(c.text || '动作')}</span>
          <span class="num">${fmt(c.stat)}</span>
          <span class="num">${fmt(c.rollout)}</span>
          <span class="num">${fmt(c.value)}</span>
          <span class="num stoch">${fmt(c.stochastic, 1)}</span>
        </div>`).join('');
      tbl.innerHTML = `<div class="cand-row head"><span>动作</span><span>静态胜率</span><span>推演胜率</span><span>综合价值</span><span>波动</span></div>` + rows;
    }

    if (intel) {
      state.intel = intel;
      const box = $('intelBox');
      const cands = (intel.candidates || []).slice(0, 5);
      if (!cands.length) {
        box.innerHTML = `<p class="muted">${escapeHtml(intel.summary || '无已见牌信息。')}</p>`;
      } else {
        const rows = cands.map((c) => `
          <div class="intel-row">
            <span class="i-name">${escapeHtml(c.name || c.id)}</span>
            <span class="intel-bar"><i style="width:${Math.max(2, (c.probability || 0) * 100)}%"></i></span>
            <span>${pct(c.probability)}</span>
          </div>`).join('');
        const threats = (intel.keyThreats || []).slice(0, 4).map((t) => escapeHtml(t.name || t.cardId || String(t))).join('、');
        box.innerHTML = `
          <div class="muted">${escapeHtml(intel.summary || '')}</div>
          ${rows}
          ${intel.unknownMass > 0.01 ? `<div class="muted">未匹配牌组概率质量：${pct(intel.unknownMass)}</div>` : ''}
          ${threats ? `<div class="intel-threats">关键威胁：${threats}</div>` : ''}`;
      }
    }
  }

  // ---------- 渲染：监控指标 ----------
  function renderMetrics(status, live) {
    const metrics = [];
    const rl = status?.rl || {};
    const report = status?.report || {};
    const ss = status?.solostone || {};

    const liveGames = live?.games ?? rl.cumGames ?? report.rlGames ?? 0;
    const liveSamples = live?.samples ?? rl.cumSamples ?? report.rlSamplesGenerated ?? 0;
    const iter = live?.iteration ?? rl.iterations ?? report.rlIterations ?? '-';

    metrics.push({ label: '已跑局数', value: Number(liveGames).toLocaleString(), foot: '累计对局' });
    metrics.push({ label: '样本数', value: Number(liveSamples).toLocaleString(), foot: '局面/决策样本' });
    metrics.push({ label: '迭代 / 世代', value: String(iter), foot: '训练轮次' });
    metrics.push({ label: '局 / 秒吞吐', value: live?.gamesPerSec != null ? fmt(live.gamesPerSec, 0) : '-', foot: live?.gamesPerSec ? '实时速率' : '来自历史账本' });

    const lastHist = (rl.history || []).slice(-1)[0] || {};
    metrics.push({ label: '胜率 vs 启发式', value: pct(lastHist.winrateVsQuick ?? report.finalWinrateVsQuick), foot: '快速策略基线' });
    metrics.push({ label: '胜率 vs 上一代', value: pct(lastHist.winrateVsPrev ?? report.finalWinrateVsPrev), foot: '前一代模型' });
    metrics.push({ label: '平均回报', value: fmt(lastHist.avgReturn ?? report.finalAvgReturn), foot: 'reward 均值' });
    metrics.push({ label: '价值 logloss', value: fmt(lastHist.valueLoglossAfter ?? report.finalValueLogloss, 4), foot: '拟合损失' });
    metrics.push({ label: 'SoloStone 对局', value: Number(ss.games ?? report.soloStoneGames ?? 0).toLocaleString(), foot: ss.decisionSamples ? `决策样本 ${Number(ss.decisionSamples).toLocaleString()}` : '真实对战闭环' });
    metrics.push({ label: 'parity 覆盖', value: status?.parityCoverage != null ? pct(status.parityCoverage) : '-', foot: '效果对齐审计' });

    $('metricsGrid').innerHTML = metrics.map((m) => `
      <div class="metric">
        <div class="m-label">${escapeHtml(m.label)}</div>
        <div class="m-value">${escapeHtml(m.value)}</div>
        <div class="m-foot">${escapeHtml(m.foot)}</div>
      </div>`).join('');

    drawCharts(rl.history || []);
  }

  function drawLineChart(canvasId, series, labels) {
    const canvas = $(canvasId);
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#3a3150'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(30, 10); ctx.lineTo(30, H - 24); ctx.lineTo(W - 10, H - 24); ctx.stroke();

    if (!labels.length) {
      ctx.fillStyle = '#9c93b5'; ctx.font = '12px sans-serif';
      ctx.fillText('暂无历史数据', 40, H / 2); return;
    }
    const x = (i) => 30 + (i / Math.max(1, labels.length - 1)) * (W - 40);
    const y = (v) => H - 24 - Math.max(0, Math.min(1, v)) * (H - 40);

    series.forEach((s) => {
      ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.beginPath();
      s.data.forEach((v, i) => { if (v == null) return; i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); });
      ctx.stroke();
      ctx.fillStyle = s.color;
      s.data.forEach((v, i) => { if (v == null) return; ctx.beginPath(); ctx.arc(x(i), y(v), 2.5, 0, Math.PI * 2); ctx.fill(); });
    });

    ctx.fillStyle = '#9c93b5'; ctx.font = '10px sans-serif';
    labels.forEach((l, i) => ctx.fillText(String(l), x(i) - 8, H - 8));
  }

  function drawCharts(history) {
    const labels = history.map((h) => h.iter ?? h.stage ?? '');
    drawLineChart('winrateChart', [
      { color: '#5aa9e6', data: history.map((h) => h.winrateVsQuick) },
      { color: '#a98ce0', data: history.map((h) => h.winrateVsPrev) },
    ], labels);
    drawLineChart('rewardChart', [
      { color: '#6fc98a', data: history.map((h) => h.avgReturn) },
      { color: '#e06c6c', data: history.map((h) => h.valueLoglossAfter) },
    ], labels);
  }

  // ---------- 事件日志 ----------
  function pushLog(side, text) {
    if (!text) return;
    state.log.push({ side, text, ts: Date.now() });
    if (state.log.length > 120) state.log.shift();
    renderLog();
  }
  function renderLog() {
    $('actionLog').innerHTML = state.log.map((l) =>
      `<div class="log-line"><span class="log-side-${l.side === 'player' ? 'player' : 'enemy'}">${sideLabel(l.side)}</span>：${escapeHtml(l.text)}</div>`
    ).join('');
    const el = $('actionLog');
    el.scrollTop = el.scrollHeight;
  }

  // ---------- 事件处理 ----------
  function applyEvent(ev) {
    if (!ev || ev.kind === 'status') { if (ev?.metrics) state.liveMetrics = ev.metrics; return; }
    if (ev.kind === 'snapshot') {
      state.snapshot = ev.snapshot;
      renderBoard(ev.snapshot);
      if (ev.decision || ev.intel) renderDecision(ev.decision, ev.intel);
      if (ev.side) pushLog(ev.side, ev.decision?.bestText || ev.actionText || '行动');
    } else if (ev.kind === 'decision') {
      renderDecision(ev.decision, state.intel);
    } else if (ev.kind === 'intel') {
      renderDecision(state.decision, ev.intel);
    } else if (ev.kind === 'gameend') {
      renderBoard(state.snapshot);
      pushLog(ev.winner === 'draw' ? 'player' : ev.winner, `对局结束：${ev.winner === 'draw' ? '平局' : sideLabel(ev.winner)}获胜（回合 ${ev.turn}）`);
    }
    if (ev.metrics) state.liveMetrics = ev.metrics;
  }

  async function loadStatus() {
    try {
      const res = await fetch('/api/status');
      state.status = await res.json();
      renderMetrics(state.status, state.liveMetrics);
    } catch (e) { /* 服务未就绪时保持空白 */ }
  }

  async function loadReplayList() {
    try {
      const res = await fetch('/api/replays');
      state.replays = await res.json();
      const sel = $('replaySelect');
      sel.innerHTML = state.replays.map((r, i) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label || r.id)}</option>`).join('');
    } catch (e) { state.replays = []; }
  }

  function connectSSE() {
    const es = new EventSource('/events');
    es.onmessage = (msg) => {
      let ev;
      try { ev = JSON.parse(msg.data); } catch { return; }
      if (ev.type === 'replays') { state.replays = ev.data || []; return; }
      if (ev.type === 'status') { state.liveMetrics = ev.data; renderMetrics(state.status, state.liveMetrics); return; }
      if (state.mode === 'live' && state.followLive) applyEvent(ev);
    };
    es.onerror = () => { /* 自动重连由浏览器处理 */ };
  }

  // ---------- 回放 ----------
  async function openReplay(id) {
    stopReplay();
    try {
      const res = await fetch('/api/replay/' + encodeURIComponent(id));
      const data = await res.json();
      state.replay = { meta: data.meta, events: data.lines || [] };
      state.replayIndex = 0;
      $('replaySlider').max = Math.max(0, state.replay.events.length - 1);
      $('replaySlider').value = 0;
      renderReplayFrame();
    } catch (e) { state.replay = null; }
  }

  function renderReplayFrame() {
    if (!state.replay) return;
    const evs = state.replay.events.slice(0, state.replayIndex + 1);
    // 重放累计到当前帧
    state.snapshot = null; state.decision = null; state.intel = null; state.log = [];
    for (const ev of evs) applyEvent(ev);
    $('replayPos').textContent = `${state.replayIndex + 1} / ${state.replay.events.length}`;
    $('replaySlider').value = state.replayIndex;
  }

  function stepReplay(dir) {
    if (!state.replay) return;
    state.replayIndex = Math.max(0, Math.min(state.replay.events.length - 1, state.replayIndex + dir));
    renderReplayFrame();
  }

  function stopReplay() {
    if (state.replayTimer) { clearInterval(state.replayTimer); state.replayTimer = null; }
    $('btnPlay').textContent = '自动播放';
  }

  function toggleReplayPlay() {
    if (!state.replay) return;
    if (state.replayTimer) { stopReplay(); return; }
    $('btnPlay').textContent = '暂停';
    state.replayTimer = setInterval(() => {
      if (state.replayIndex >= state.replay.events.length - 1) { stopReplay(); return; }
      stepReplay(1);
    }, 600);
  }

  // ---------- 事件绑定 ----------
  $('godView').addEventListener('change', (e) => {
    state.godView = e.target.checked;
    renderBoard(state.snapshot);
  });
  $('followLive').addEventListener('change', (e) => { state.followLive = e.target.checked; });
  $('modeSwitch').addEventListener('change', (e) => {
    state.mode = e.target.value;
    const replayMode = state.mode === 'replay';
    $('replaySelect').hidden = !replayMode;
    $('replayControls').hidden = !replayMode;
    if (replayMode) {
      if (state.replays.length) openReplay(state.replays[0].id);
    } else { stopReplay(); }
  });
  $('replaySelect').addEventListener('change', (e) => openReplay(e.target.value));
  $('btnPrev').addEventListener('click', () => stepReplay(-1));
  $('btnNext').addEventListener('click', () => stepReplay(1));
  $('btnPlay').addEventListener('click', toggleReplayPlay);
  $('replaySlider').addEventListener('input', (e) => {
    state.replayIndex = Number(e.target.value); renderReplayFrame();
  });

  // ---------- 启动 ----------
  loadStatus();
  loadReplayList();
  connectSSE();
  setInterval(loadStatus, 5000);
})();
