/* KAMIDAI 实时监控面板（纯静态，零依赖）
 * 数据通道：SSE /events + REST /api/status /api/replays /api/replay/:id /api/weights
 * 隐私：事件已在服务端按公开信息掩码；本面板只渲染公开信息，不展示对手真实手牌/牌库/奥秘身份。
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
    source: null,
    log: [],
    replay: null,
    replayIndex: 0,
    replayTimer: null,
    replays: [],
  };

  // ---------- 工具 ----------
  const fmt = (n, d = 2) => (n == null || Number.isNaN(n) ? '-' : Number(n).toFixed(d));
  const pct = (n) => (n == null ? '-' : Math.round(n * 100) + '%');
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sideLabel = (side) => (side === 'player' ? '我方' : '敌方');

  const KW_LABEL = {
    taunt: '嘲讽', divineShield: '圣盾', rush: '突袭', charge: '冲锋', stealth: '潜行',
    frozen: '冻结', windfury: '风怒', lifesteal: '吸血', rebirth: '复生', poisonous: '剧毒',
  };
  const kwList = (kw) => Array.isArray(kw) ? kw : (kw && typeof kw === 'object') ? Object.keys(kw).filter((k) => kw[k]) : [];
  const kwChips = (kw) => kwList(kw).map((k) => `<span class="kw">${escapeHtml(KW_LABEL[k] || k)}</span>`).join('');

  function cardShort(c) {
    if (!c) return null;
    return {
      cardId: c.cardId, name: c.name || c.cardId, cost: c.cost ?? 0, type: c.type,
      atk: c.atk ?? 0, hp: c.hp ?? c.hp, maxHp: c.maxHp ?? c.hp, dur: c.dur ?? c.durability,
      kw: kwList(c.kw), race: c.race || null, text: c.text || '', art: c.art || null,
    };
  }

  // ---------- 渲染：英雄 / 场面 ----------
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
      weaponEl.textContent = `⚔ ${p.weapon.name} ${p.weapon.atk}/${p.weapon.dur ?? p.weapon.maxDur ?? '?'}`;
    } else { weaponEl.hidden = true; }

    const locEl = $(prefix + 'Location');
    const locs = p.locations || (p.location ? [p.location.name] : []);
    if (locs.length) {
      locEl.hidden = false;
      locEl.textContent = `📍 ${locs.map((l) => typeof l === 'string' ? l : l.name).join('、')}`;
    } else { locEl.hidden = true; }

    const secEl = $(prefix + 'Secrets');
    const secCount = p.secretCount ?? (p.secrets || []).length;
    secEl.innerHTML = Array.from({ length: secCount }, () => '<span class="secret" title="奥秘（身份隐藏）">?</span>').join('');

    $(prefix + 'Counts').innerHTML =
      `<span>手牌 ${p.handCount ?? (p.hand || []).length}</span><span>牌库 ${p.deckCount ?? 0}</span><span>疲劳 ${p.fatigue || 0}</span>`;
  }

  function minionHtml(c, side) {
    const cc = cardShort(c);
    const attackable = !cc.frozen && cc.atk > 0;
    return `<div class="minion side-${side} ${attackable ? 'can-attack' : 'restrained'}" data-card='${escapeHtml(JSON.stringify(cc))}'>
      <img class="m-art" src="${cc.art || ''}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
      <div class="m-name">${escapeHtml(cc.name)}</div>
      <div class="m-kw">${kwChips(cc.kw)}</div>
      <div class="m-stat"><span class="m-atk">${cc.atk}</span><span class="m-hp">${cc.hp}/${cc.maxHp}</span></div>
    </div>`;
  }

  function handCardHtml(c) {
    const cc = cardShort(c);
    return `<div class="hand-card" data-card='${escapeHtml(JSON.stringify(cc))}'>
      <span class="h-cost">${cc.cost}</span>
      <img class="h-art" src="${cc.art || ''}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
      <span class="h-name">${escapeHtml(cc.name)}</span>
    </div>`;
  }

  function renderBoard(snap) {
    if (!snap || !snap.players) return;
    const P = snap.players.player, E = snap.players.enemy;
    renderHero('player', P);
    renderHero('enemy', E);

    $('playerBoard').innerHTML = (P.board || []).map((c) => minionHtml(c, 'player')).join('');
    $('enemyBoard').innerHTML = (E.board || []).map((c) => minionHtml(c, 'enemy')).join('');

    $('playerHand').innerHTML = (P.hand || []).map(handCardHtml).join('');

    // 对手手牌：默认只渲染张数（卡背），不携带任何牌名/费用/描述
    const enemyHand = $('enemyHand');
    const enemyCount = E.handCount ?? (E.hand || []).length;
    if (state.godView && (E.hand || []).length) {
      enemyHand.classList.remove('back');
      enemyHand.innerHTML = (E.hand || []).map(handCardHtml).join('');
    } else {
      enemyHand.classList.add('back');
      enemyHand.innerHTML = Array.from({ length: enemyCount }, () => '<div class="hand-card back"></div>').join('');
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
      const reason = dec.reason || (dec.lethal ? '存在本回合斩杀线，直接执行。' : '按当前胜率最高的动作执行。');
      const metaLine = [
        dec.winrate != null ? `模型胜率 ${pct(dec.winrate)}` : null,
        dec.depth != null ? `搜索深度 ${dec.depth}` : null,
        dec.width != null ? `候选宽度 ${dec.width}` : null,
        dec.rollouts != null ? `推演数 ${dec.rollouts}` : null,
        dec.elapsedMs != null ? `耗时 ${dec.elapsedMs}ms` : null,
        dec.weightsVersion ? `权重 ${dec.weightsVersion}` : null,
        dec.acting ? `行动方 ${sideLabel(dec.acting)}` : null,
        dec.gameIndex != null ? `第 ${dec.gameIndex + 1} 局` : null,
        dec.seed != null ? `seed ${dec.seed}` : null,
        dec.playerDeck && dec.enemyDeck ? `${dec.playerDeck} vs ${dec.enemyDeck}` : null,
        dec.lethal ? '斩杀线' : null,
        dec.desperation ? '孤注一掷' : null,
      ].filter(Boolean).join(' · ');
      summary.innerHTML = `
        <div class="chosen">${escapeHtml(dec.bestText || '结束回合')}</div>
        <div class="reason">${escapeHtml(reason)}</div>
        ${metaLine ? `<div class="reason">${escapeHtml(metaLine)}</div>` : ''}
        ${dec.note ? `<div class="reason note">${escapeHtml(dec.note)}</div>` : ''}`;

      const cc = dec.bestCard ? cardShort(dec.bestCard) : null;
      $('chosenCard').innerHTML = cc ? handCardHtml(cc) : '';

      const tbl = $('candTable');
      const rows = (dec.candidates || []).map((c, i) => `
        <div class="cand-row ${i === 0 ? 'best' : ''}">
          <span class="c-text">${escapeHtml(c.text || '动作')}${c.target ? ` → ${escapeHtml(String(c.target))}` : ''}</span>
          <span class="num">${fmt(c.score ?? c.value)}</span>
          <span class="num">${pct(c.winrate ?? c.stat)}</span>
          <span class="num">${c.rollouts != null ? `${c.rollouts} 次` : '-'}</span>
          <span class="num stoch">${c.elapsedMs != null ? `${c.elapsedMs}ms` : '-'}</span>
        </div>`).join('');
      tbl.innerHTML = `<div class="cand-row head"><span>候选动作</span><span>评分</span><span>胜率</span><span>推演数</span><span>耗时</span></div>` +
        (rows || '<div class="cand-row muted"><span>当前策略未输出候选评分</span><span></span><span></span><span></span><span></span></div>');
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
            <span class="i-name">${escapeHtml(c.name || c.deckId || c.id)}<em class="i-arche">${escapeHtml(c.archetype || '')}</em></span>
            <span class="intel-bar"><i style="width:${Math.max(2, (c.probability || 0) * 100)}%"></i></span>
            <span>${pct(c.probability)}</span>
          </div>`).join('');
        const threats = (intel.keyThreats || []).slice(0, 4).map((t) => escapeHtml(t.name || t.cardId || String(t))).join('、');
        const mix = intel.archetypeMix ? Object.entries(intel.archetypeMix)
          .filter(([, v]) => v > 0.05).map(([k, v]) => `${k} ${pct(v)}`).join(' · ') : '';
        box.innerHTML = `
          <div class="muted">${escapeHtml(intel.summary || '')}</div>
          ${rows}
          ${intel.unknownMass > 0.01 ? `<div class="muted">未匹配牌组概率质量：${pct(intel.unknownMass)}</div>` : ''}
          ${mix ? `<div class="muted">流派混合：${escapeHtml(mix)}</div>` : ''}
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
    const w = live?.weights || status?.weights || {};

    const liveGames = live?.games ?? rl.cumGames ?? report.rlGames ?? 0;
    const liveSamples = live?.samples ?? rl.cumSamples ?? report.rlSamplesGenerated ?? 0;
    const iter = live?.iterations ?? live?.iteration ?? rl.iterations ?? report.rlIterations ?? '-';
    const sourceLabel = live?.source || status?.source || '未知来源';

    metrics.push({ label: '数据来源', value: sourceLabel, foot: 'SoloStone 对局 / 自对弈' });
    metrics.push({ label: '已跑局数', value: Number(liveGames).toLocaleString(), foot: live?.gameIndex != null ? `当前第 ${live.gameIndex + 1} 局` : '累计对局' });
    metrics.push({ label: '累计决策样本', value: Number(live?.samples ?? liveSamples).toLocaleString(), foot: live?.decisions != null ? `本局 ${live.decisions} 步` : '局面/决策样本' });
    metrics.push({ label: '迭代 / 世代', value: String(iter), foot: '训练轮次' });
    metrics.push({ label: '决策 / 秒', value: live?.decisionsPerSec != null ? fmt(live.decisionsPerSec, 2) : (live?.gamesPerSec != null ? fmt(live.gamesPerSec, 2) : '-'), foot: '实时吞吐' });

    const lastHist = (rl.history || []).slice(-1)[0] || {};
    const liveWin = live?.source === 'solostone' && live?.winrate != null
      ? { label: '我方对局胜率', value: pct(live.winrate), foot: `我方 ${live.playerWins ?? 0} 胜 · 敌方 ${live.enemyWins ?? 0} 胜` }
      : { label: '胜率 vs 启发式', value: pct(lastHist.winrateVsQuick ?? report.finalWinrateVsQuick), foot: '快速策略基线' };
    metrics.push(liveWin);
    if (live?.source === 'solostone') {
      metrics.push({ label: '当前牌组', value: live.playerDeck && live.enemyDeck ? `${live.playerDeck} vs ${live.enemyDeck}` : '-', foot: `seed ${live.seed ?? '-'} · ${live.winner ? (live.winner === 'player' ? '我方胜' : live.winner === 'enemy' ? '敌方胜' : '平局') : '进行中'}` });
    }
    metrics.push({ label: '胜率 vs 上一代', value: pct(lastHist.winrateVsPrev ?? report.finalWinrateVsPrev), foot: '前一代模型' });
    metrics.push({ label: '平均回报', value: fmt(live?.reward ?? lastHist.avgReturn ?? report.finalAvgReturn), foot: 'reward 均值' });
    metrics.push({ label: '价值 logloss', value: fmt(live?.loss ?? lastHist.valueLoglossAfter ?? report.finalValueLogloss, 4), foot: '拟合损失' });
    metrics.push({ label: 'SoloStone 对局', value: Number(ss.games ?? report.soloStoneGames ?? 0).toLocaleString(), foot: ss.decisionSamples ? `决策样本 ${Number(ss.decisionSamples).toLocaleString()}` : '真实对战闭环' });

    $('metricsGrid').innerHTML = metrics.map((m) => `
      <div class="metric">
        <div class="m-label">${escapeHtml(m.label)}</div>
        <div class="m-value">${escapeHtml(m.value)}</div>
        <div class="m-foot">${escapeHtml(m.foot)}</div>
      </div>`).join('');

    // 权重信息条
    const chip = $('weightsChip');
    if (w?.available) {
      chip.textContent = `权重 ${w.version || '?'} · ${w.trainedAt ? String(w.trainedAt).slice(0, 10) : '未知日期'} · 未知牌组胜率 ${pct(w.unseenWinrate)}`;
    } else {
      chip.textContent = '权重 -';
    }

    const srcBadge = $('sourceBadge');
    srcBadge.textContent = `来源：${sourceLabel === 'solostone' ? 'SoloStone 对局' : sourceLabel === 'kamidai-engine' ? 'KAMIDAI 自对弈' : sourceLabel}`;
    $('metricsBadge').textContent = live?.games != null ? `对局 ${live.games}` : '--';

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
    $('actionLog').scrollTop = $('actionLog').scrollHeight;
  }

  // ---------- 事件处理 ----------
  function applyEvent(ev) {
    if (!ev) return;
    if (ev.kind === 'status') { if (ev.metrics) state.liveMetrics = ev.metrics; return; }
    if (ev.source) state.source = ev.source;

    if (ev.kind === 'snapshot') {
      state.snapshot = ev.snapshot;
      renderBoard(ev.snapshot);
      if (ev.decision || ev.intel) renderDecision(ev.decision, ev.intel);
      const acting = ev.side || ev.decision?.acting;
      if (acting) pushLog(acting, ev.decision?.bestText || ev.actionText || '行动');
    } else if (ev.kind === 'decision') {
      renderDecision(ev, state.intel);
      if (ev.acting) pushLog(ev.acting, ev.bestText || '行动');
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
    } catch { /* 服务未就绪时保持空白 */ }
  }

  function renderReplayHistory() {
    const box = $('replayHistory');
    if (!box) return;
    if (!state.replays.length) { box.innerHTML = '<p class="muted">暂无历史对局。</p>'; return; }
    const cur = state.replay?.meta?.id || $('replaySelect').value;
    box.innerHTML = state.replays.slice(0, 60).map((r) => `
      <button type="button" class="replay-item ${r.id === cur ? 'active' : ''}" data-replay="${escapeHtml(r.id)}">
        <span class="r-label">${escapeHtml(r.label || r.id)}</span>
        <span class="r-meta">${r.endedAt ? escapeHtml(String(r.endedAt).slice(11, 19)) : '进行中'}</span>
      </button>`).join('');
  }

  function enterReplay(id) {
    state.mode = 'replay';
    $('modeSwitch').value = 'replay';
    $('replaySelect').hidden = false;
    $('replayControls').hidden = false;
    $('replaySelect').value = id;
    openReplay(id);
    renderReplayHistory();
  }

  async function loadReplayList() {
    try {
      const res = await fetch('/api/replays');
      state.replays = await res.json();
      const sel = $('replaySelect');
      const prev = sel.value;
      sel.innerHTML = state.replays.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label || r.id)}</option>`).join('');
      if (prev && state.replays.some((r) => r.id === prev)) sel.value = prev;
      renderReplayHistory();
    } catch { state.replays = []; renderReplayHistory(); }
  }

  function connectSSE() {
    const es = new EventSource('/events');
    es.onmessage = (msg) => {
      let ev;
      try { ev = JSON.parse(msg.data); } catch { return; }
      if (ev.type === 'replays') { state.replays = ev.data || []; const sel = $('replaySelect'); if (sel) sel.innerHTML = state.replays.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label || r.id)}</option>`).join(''); renderReplayHistory(); return; }
      if (ev.type === 'status') { state.liveMetrics = ev.data; renderMetrics(state.status, state.liveMetrics); return; }
      if (state.mode === 'live' && state.followLive) applyEvent(ev);
      if (ev.kind === 'gameend') loadReplayList();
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
    } catch { state.replay = null; }
  }

  function renderReplayFrame() {
    if (!state.replay) return;
    const evs = state.replay.events.slice(0, state.replayIndex + 1);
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

  // ---------- 卡牌详情弹窗 ----------
  function openCardModal(c) {
    if (!c) return;
    $('modalArt').src = c.art || '';
    const kw = kwChips(c.kw);
    $('modalBody').innerHTML = `
      <div class="m-title">${escapeHtml(c.name)}</div>
      <div class="m-sub">费用 ${c.cost} · ${escapeHtml(c.type || '')}${c.atk != null ? ` · 攻 ${c.atk}` : ''}${c.hp != null ? ` · 血 ${c.hp}` : ''}</div>
      ${kw ? `<div class="m-kw">${kw}</div>` : ''}
      <div class="m-text">${escapeHtml(c.text || '（无描述文本）')}</div>`;
    $('cardModal').hidden = false;
  }
  function closeCardModal() { $('cardModal').hidden = true; }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-card]');
    if (el) {
      try { openCardModal(JSON.parse(el.dataset.card)); } catch { /* ignore */ }
    }
  });
  $('modalClose').addEventListener('click', closeCardModal);
  $('cardModal').addEventListener('click', (e) => { if (e.target === $('cardModal')) closeCardModal(); });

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
  $('replaySelect').addEventListener('change', (e) => { openReplay(e.target.value); renderReplayHistory(); });
  $('replayHistory').addEventListener('click', (e) => {
    const item = e.target.closest('[data-replay]');
    if (item) enterReplay(item.dataset.replay);
  });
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
