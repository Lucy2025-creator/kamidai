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
  const fmtSign = (v) => (v == null || Number.isNaN(v) ? '—' : (v >= 0 ? '+' : '') + Number(v).toFixed(3));

  let timer = null;
  let lpTimer = null;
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

  // ---------- v7.4 在线策略分布实时学习（policy-live） ----------
  function lpBadge(status) {
    if (!status) return { text: '暂无数据', cls: 'lp-off' };
    if (status.running === true) return { text: '运行中', cls: 'lp-on' };
    if (status.running === false) return { text: '已停止', cls: 'lp-paused' };
    return { text: '状态未知', cls: 'lp-off' };
  }

  function lpChip(label, value, cls) {
    return `<span class="lp-kv"><span class="muted">${label}</span> <b class="${cls || ''}">${value}</b></span>`;
  }

  function drawSeries(canvas, series) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#3a3150'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(34, 8); ctx.lineTo(34, H - 18); ctx.lineTo(W - 10, H - 18); ctx.stroke();
    const n = (series[0] && series[0].data.length) || 0;
    if (!n) { ctx.fillStyle = '#9c93b5'; ctx.font = '12px sans-serif'; ctx.fillText('暂无数据', 44, H / 2); return; }
    const x = (i) => 34 + (i / Math.max(1, n - 1)) * (W - 44);
    for (const s of series) {
      const vals = s.data.filter((v) => typeof v === 'number');
      if (!vals.length) continue;
      const lo = Math.min(...vals), hi = Math.max(...vals);
      const span = hi - lo || 1;
      const y = (v) => H - 18 - ((v - lo) / span) * (H - 30);
      ctx.strokeStyle = s.color; ctx.lineWidth = 2;
      ctx.beginPath();
      s.data.forEach((v, i) => { if (typeof v !== 'number') return; i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); });
      ctx.stroke();
      ctx.fillStyle = s.color;
      s.data.forEach((v, i) => { if (typeof v !== 'number') return; ctx.beginPath(); ctx.arc(x(i), y(v), 2, 0, Math.PI * 2); ctx.fill(); });
    }
  }

  function drawLpCharts(events) {
    const reward = events.map((e) => e.reward ?? null);
    const evalScore = events.map((e) => e.evalScore ?? null);
    drawSeries($('lpChart'), [
      { color: '#7bc96f', data: reward },
      { color: '#5aa9e6', data: evalScore },
    ]);
    drawSeries($('lpLossChart'), [
      { color: '#a98ce0', data: events.map((e) => e.entropy ?? null) },
      { color: '#e0a45c', data: events.map((e) => e.policyLoss ?? null) },
      { color: '#e06c6c', data: events.map((e) => e.valueLoss ?? null) },
    ]);
  }

  function renderLpEvents(events, st) {
    $('lpCount').textContent = `${num(st.eventsCount)} 局`;
    if (!events.length) { $('lpEvents').innerHTML = '<p class="muted">暂无对局记录。</p>'; return; }
    const rows = [...events].reverse().slice(0, 30).map((e) => {
      const win = e.winner === 'player';
      const res = e.winner === 'draw' ? '平' : win ? '胜' : '负';
      const cls = e.winner === 'draw' ? '' : win ? 'ok' : 'bad';
      const wr = e.rollingWinrate100;
      const shaping = (typeof e.shaping === 'object' && e.shaping) ? e.shaping.reward : e.shaping;
      return `<div class="lp-row">
        <span class="lp-ep">#${e.episode ?? '-'}</span>
        <span class="lp-opp-name">${esc(e.opponent ?? '—')}</span>
        <span class="lp-res ${cls}">${res}</span>
        <span class="lp-reward">${fmt(e.reward, 2)}</span>
        <span class="lp-sub">胜率 ${wr == null ? '—' : pct(wr)} · 形奖 ${fmt(shaping, 2)} · 熵 ${fmt(e.entropy, 2)} · Δ评估 ${fmtSign(e.evalDelta)} · PL ${fmt(e.policyLoss, 3)} / VL ${fmt(e.valueLoss, 3)} · ${esc(e.weightsVersion || '—')}</span>
      </div>`;
    }).join('');
    $('lpEvents').innerHTML = rows;
  }

  function renderLpAblation(ab) {
    const box = $('lpAblation');
    if (!ab) { box.innerHTML = ''; return; }
    let html = '<div class="lp-ab-head">消融摘要（ablation）</div>';
    if (ab.summary) html += `<div class="lp-ab-summary">${esc(ab.summary)}</div>`;
    if (Array.isArray(ab.cards) && ab.cards.length) {
      html += '<div class="lp-ab-cards">' + ab.cards.map((c) => `
        <div class="lp-ab-card">
          <div class="lp-ab-name">${esc(c.name || c.id || '—')}</div>
          <div class="lp-ab-meta">胜率 ${pct(c.winrate)} · 对局 ${num(c.games)} · Δ ${fmtSign(c.delta)}</div>
          ${c.note ? `<div class="lp-ab-note">${esc(c.note)}</div>` : ''}
        </div>`).join('') + '</div>';
    }
    box.innerHTML = html;
  }

  function renderLpGpu(gpu) {
    const box = $('lpGpu');
    const badge = $('lpGpuBadge');
    const empty = !gpu || (!gpu.enabled && gpu.utilizationPct == null && !gpu.device);
    if (empty) {
      box.innerHTML = '<p class="muted">GPU 未启用 / 未采样（无 gpu-accel.json 或 status.gpu 字段）。</p>';
      badge.textContent = '未采样';
      badge.className = 'badge lp-off';
      return;
    }
    const util = gpu.utilizationPct == null ? '—' : Math.round(gpu.utilizationPct) + '%';
    const vram = gpu.vramUsedMb == null ? '—' : (gpu.vramTotalMb ? `${fmt(gpu.vramUsedMb, 0)} / ${fmt(gpu.vramTotalMb, 0)} MB` : `${fmt(gpu.vramUsedMb, 0)} MB`);
    badge.textContent = gpu.enabled ? 'GPU 启用' : 'GPU 关闭';
    badge.className = 'badge ' + (gpu.enabled ? 'lp-on' : 'lp-paused');
    box.innerHTML = [
      lpChip('设备', esc(gpu.device || '—')),
      lpChip('利用率', util),
      lpChip('显存', vram),
      gpu.note ? lpChip('备注', esc(gpu.note)) : '',
    ].filter(Boolean).join('');
  }

  function renderLpDual(st, ra) {
    const box = $('lpDual');
    const target = 100_000_000;
    const online = st.totalGames ?? 0;
    const onlineRatio = target > 0 ? Math.min(100, (online / target) * 100) : 0;
    const roundsDone = (ra?.rounds || []).length;
    const roundsTotal = ra?.roundsTotal || 3;
    const raRatio = roundsTotal ? Math.min(100, (roundsDone / roundsTotal) * 100) : 0;
    const pipe = ra?.pipeline || {};
    box.innerHTML = `
      <div class="dual-row">
        <div class="dual-head"><span>在线策略新局（on-policy）</span><b>${num(online)} / ${num(target)}</b></div>
        <div class="progress-track"><i style="width:${onlineRatio.toFixed(2)}%"></i></div>
      </div>
      <div class="dual-row">
        <div class="dual-head"><span>离线再分析轮次（reanalysis）</span><b>${roundsDone} / ${roundsTotal}</b></div>
        <div class="progress-track"><i style="width:${raRatio.toFixed(2)}%"></i></div>
      </div>
      <div class="dual-pipe muted">旧管线切换点：${num(pipe.switchGames ?? 66_153_000)} 局 · pipeline=${esc(pipe.id || 'v74-on-policy')}</div>`;
  }

  function renderLpReanalysis(ra) {
    const box = $('lpReanalysis');
    if (!ra || (!ra.rounds.length && !ra.gate.length)) {
      box.innerHTML = '<p class="muted">离线再分析数据缺失（run-summary.json / rounds.json）。</p>';
      return;
    }
    let html = '';
    if (ra.collection) {
      const c = ra.collection, s = ra.search;
      html += `<div class="ra-collection muted">样本 ${num(c.samples ?? c.games ?? 0)} · 训练 ${num(c.train ?? 0)} · 留出 ${num(c.holdout ?? 0)} · 决策 ${num(c.decisions ?? 0)}${s?.avgMsPerState != null ? ` · 平均 ${fmt(s.avgMsPerState, 2)} ms/局面` : ''}${s?.totalMs != null ? ` · 总耗时 ${fmt(s.totalMs, 0)} ms` : ''}</div>`;
    }
    if (ra.rounds.length) {
      html += '<div class="ra-table"><div class="ra-row head"><span>轮次</span><span>样本</span><span>耗时</span><span>CE</span><span>Top-1</span><span>价值 loss</span><span>ΔTop-1</span></div>';
      html += ra.rounds.map((r) => `
        <div class="ra-row">
          <span>${esc(r.label)}</span>
          <span>${num(r.n ?? 0)}</span>
          <span>${ra.search?.avgMsPerState != null ? `${fmt(ra.search.avgMsPerState, 2)} ms` : '—'}</span>
          <span>${fmt(r.policyCE, 3)}</span>
          <span>${pct(r.policyTop1)}</span>
          <span>${fmt(r.valueLoss, 3)}</span>
          <span>${fmtSign(r.top1Delta)}</span>
        </div>`).join('');
      html += '</div>';
    }
    if (ra.gate.length) {
      html += '<div class="ra-gate"><div class="ra-gate-head">固定评测门禁（候选 vs 基线，Wilson 95% CI）</div>';
      html += ra.gate.map((g) => `
        <div class="ra-gate-row">
          <span>${esc(g.opponent)}</span>
          <span>${num(g.candWins)}–${num(g.baseWins)}${g.draws ? ` · 平 ${num(g.draws)}` : ''}</span>
          <span>胜率 ${g.winrate == null ? '—' : pct(g.winrate)}</span>
          <span class="muted">CI ${g.ci95.lower == null ? '—' : `${fmt(g.ci95.lower)}–${fmt(g.ci95.upper)}`}</span>
        </div>`).join('');
      html += '</div>';
    }
    if (ra.source) html += `<div class="ra-src muted">来源：${esc(ra.source)}${ra.generatedAt ? ' · ' + esc(ra.generatedAt) : ''}</div>`;
    box.innerHTML = html;
  }

  function renderV76(v) {
    const box = $('v76Training');
    if (!box) return;
    const runs = v && v.runs && typeof v.runs === 'object' ? Object.values(v.runs).filter(Boolean) : (v ? [v] : []);
    if (!runs.length || !runs.some((r) => Array.isArray(r.curve) && r.curve.length)) {
      box.innerHTML = '<p class="muted">暂无 v7.6 14M 全量训练看板数据（等待 training/v75/scaling/result-14m-full*.json）。</p>';
      return;
    }
    const section = (r, idx) => {
      const div = r.divergence || null;
      const title = idx === 0 && runs.length > 1 ? 'v1（已早停）' : (r.tag || '14m-full');
      const STATUS_CN = { completed: '已完成', 'aborted-diverged': '已中止（发散，无 val 数字）', running: '运行中', 'stopped-after-epoch': '已中断 · 部分 epoch 落盘', 'stopped-before-epoch': '已中断 · 未完成 epoch' };
      const state = STATUS_CN[r.status] || (div ? `已中止（发散，${div.detectedAt || '见 v2-divergence.json'}）` : (r.live?.lastStep != null ? '已启动，尚无完整 epoch' : '—'));
      const bestEp = r.best?.epoch ?? null;
      const last = r.curve.length ? r.curve[r.curve.length - 1] : null;
      const lv = r.live || {};
      const liveLine = lv.lastStep != null
        ? `<div class="muted">实时进度：ep ${lv.lastEpoch} step ${lv.lastStep}/${lv.stepsPerEpoch}，trainLoss=${fmt(lv.loss, 3)}、NLL=${fmt(lv.nll, 3)}、valueLoss=${fmt(lv.valueLoss, 3)}、${num(lv.samplesPerSec)} s/s、GPU ${fmt(lv.gpuPct, 0)}%、已用 ${lv.elapsedSec}s。</div>`
        : '';
      const chips = [
        lpChip('模型', `${r.tag || '14m-full'} · ${num(r.params)} 参数`),
        lpChip('全量样本', num(r.totalExamplesApprox)),
        lpChip('局数', num(r.gamesApprox)),
        lpChip('进度', last ? `epoch ${last.epoch}/${r.epochs}` : `0/${r.epochs ?? '—'}`),
        lpChip('当前/最佳 val CE', `${fmt(last?.val?.CE, 4)} / ${fmt(r.best?.CE, 4)}`),
        lpChip('最佳 epoch', bestEp == null ? '—' : String(bestEp)),
        lpChip('步批/学习率', `${num(r.batch)} / ${r.lr ?? '—'}`),
      ];
      const rows = (r.curve || []).map((c) => {
        const g = c.gpu || {};
        return `<tr${c.epoch === bestEp ? ' style="font-weight:600"' : ''}><td>${c.epoch}${c.epoch === bestEp ? ' ★' : ''}</td><td>${fmt(c.sec, 0)}</td><td>${num(c.samplesPerSec)}</td>` +
          `<td>${fmt(c.trainLoss, 3)}</td><td>${fmt(c.trainNLL, 3)}</td><td>${fmt(c.trainTypeCE, 3)} / ${pct(c.trainTypeTop1)}</td>` +
          `<td>${fmt(c.val?.CE, 4)}</td><td>${fmt(c.val?.top1, 4)}</td><td>${fmt(c.val?.typeCE, 4)} / ${pct(c.val?.typeTop1)}</td><td>${fmt(c.val?.valueLogloss, 4)}</td>` +
          `<td>${fmt(g.utilMean, 1)}% / ${fmt(g.utilP95, 1)}%</td><td>${fmt(g.vramMeanMB, 0)} / ${fmt(g.vramMaxMB, 0)}</td><td>${fmt(c.peakAllocMB, 0)}</td></tr>`;
      }).join('');
      const table = rows
        ? `<div style="overflow-x:auto"><table class="lp-table"><thead><tr><th>ep</th><th>秒</th><th>样本/秒</th><th>train loss</th><th>train NLL</th><th>train type CE/Top1</th>` +
          `<th>val CE</th><th>val Top1</th><th>val type CE/Top1</th><th>val vLL</th><th>GPU 均值/P95</th><th>VRAM 均值/峰值 MB</th><th>峰值分配 MB</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : '<p class="muted">该轮尚无完整 epoch 的 val 指标（训练进行中，不伪造）。</p>';
      let divBlock = '';
      if (div) {
        const obs = div.observed || {};
        divBlock = `<div class="ra-gate"><div class="ra-gate-head">发散证据与归因（v2 中止）</div>` +
          `<div class="ra-gate-row"><span>检测时间</span><span>${esc(div.detectedAt || '—')}</span></div>` +
          `<div class="ra-gate-row"><span>训练 loss 轨迹</span><span>step7200 ${fmt(obs.step7200_trainLoss, 3)} → step9600 ${fmt(obs.step9600_trainLoss, 3)} → step14400 ${fmt(obs.step14400_trainLoss, 3)}（NLL ${fmt(obs.step14400_trainNLL, 3)}）</span></div>` +
          `<div class="ra-gate-row"><span>说明</span><span>${esc(obs.note || 'ep1 未完成即发散；last checkpoint 未保存，故无 val 数字。')}</span></div>` +
          `<div class="ra-gate-row"><span>处置</span><span>${esc(div.decision || '—')}</span></div></div>`;
      }
      return `<div class="lp-sub"><span class="badge">v7.6 · 14M V75PlusNet ${esc(title)} · ${esc(state)}</span>` +
        `<span class="muted">来源 ${esc(r.source || 'result-14m-full.json')} · 更新 ${esc(r.updatedAt || '—')} · 早停无提升 ${r.noImp ?? 0}</span></div>` +
        `<div class="lp-summary">${chips.join('')}</div>${liveLine}${table}${divBlock}`;
    };
    box.innerHTML = runs.map(section).join('<hr style="border:0;border-top:1px solid var(--line,#2a2f3a);margin:10px 0">');
  }

  function renderL1Gates(l1, t100, hpFid, hpTrain, openAi) {
    const box = $('v76Gates');
    if (!box) return;
    const rounds = l1?.rounds || [];
    const levels = l1?.levels || {};
    let html = '';

    if (t100) {
      const pct100 = t100.totalGames != null && t100.targetGames ? Math.min(100, t100.totalGames / t100.targetGames * 100) : null;
      html += `<div class="dual-row"><div class="dual-head"><span>100M 常驻训练进度</span><b>${t100.totalGames == null ? '—' : num(t100.totalGames)} / ${num(t100.targetGames)}</b></div>` +
        `<div class="progress-track"><i style="width:${pct100 == null ? 0 : pct100.toFixed(2)}%"></i></div>` +
        `<div class="dual-pipe muted">吞吐 ${t100.rollingGamesPerSec == null ? '—' : fmt(t100.rollingGamesPerSec, 1) + ' g/s'}${t100.etaSec != null ? ` · 剩余约 ${fmt(t100.etaSec / 3600, 1)} h` : ''}${t100.running ? ' · 运行中' : ' · 未运行'}</div></div>`;
    }

    html += '<div class="ra-gate"><div class="ra-gate-head">L1 对局门禁（候选 vs v6.5 锚点，Wilson 95% CI）</div>';
    if (!rounds.length) {
      html += '<div class="ra-gate-row"><span>暂无 L1 对局记录。</span></div>';
    } else {
      html += rounds.map((r) => {
        const g = r.gate || {};
        const wr = r.winrate == null ? '—' : pct(r.winrate);
        const ci = r.wilson95?.lower == null ? '—' : `${fmt(r.wilson95.lower)}–${fmt(r.wilson95.upper)}`;
        const pb = r.pairedBootstrap95?.meanDelta == null ? '—' : `Δ ${fmt(r.pairedBootstrap95.meanDelta, 3)} [${fmt(r.pairedBootstrap95.ci95[0], 3)}, ${fmt(r.pairedBootstrap95.ci95[1], 3)}]`;
        const st = r.signTest || {};
        const stTxt = st.pos == null ? '—' : `${num(st.pos)} 胜 / ${num(st.neg)} 负`;
        return `<div class="ra-gate-row">` +
          `<span>${esc(r.weights || '—')}</span>` +
          `<span>${num(r.valid)} 局 · ${wr} · CI ${ci}</span>` +
          `<span>${pb}</span><span class="muted">符号检验 ${stTxt}</span>` +
          `<span class="badge ${g.decision === 'pass' ? 'badge-ok' : 'badge-no'}">${esc(g.decision || '—')}</span>` +
          `<span class="muted">${esc(g.reason || r.note || '')}</span></div>`;
      }).join('');
    }
    html += '</div>';

    const l2 = levels.L2 || {};
    const l3 = levels.L3 || {};
    html += '<div class="ra-gate"><div class="ra-gate-head">L2 / L3 门禁状态</div>' +
      `<div class="ra-gate-row"><span>L1 · ${esc(levels.L1?.label || '候选 vs 锚点')}</span><span class="badge ${levels.L1?.status === 'pass' ? 'badge-ok' : 'badge-no'}">${esc(levels.L1?.status || '—')}</span><span class="muted">${esc(levels.L1?.reason || '')}</span></div>` +
      `<div class="ra-gate-row"><span>L2 · ${esc(l2.label || '满血 HP 对局门禁')}</span><span class="badge badge-no">${esc(l2.status || 'blocked')}</span><span class="muted">${esc(l2.reason || '')}</span></div>` +
      `<div class="ra-gate-row"><span>L3 · ${esc(l3.label || '理解力 vs HP')}</span><span class="badge badge-no">${esc(l3.status || 'not-started')}</span><span class="muted">${esc(l3.reason || '')}</span></div></div>`;

    // HP 保真 / HP 训练 / 开源 AI 的完整区块由 renderV78 渲染（v7.8 状态卡）

    box.innerHTML = html;
  }

  function renderV78(data) {
    const box = $('v78Summary');
    if (!box) return;
    const ds = data?.dataset || null;
    const v77 = data?.v77Training || null;
    const v77L1 = data?.v77L1 || null;
    const hpFid = data?.hpFidelity || null;
    const hpTrain = data?.hpTraining || null;
    const openAi = data?.openAi || null;
    const t100 = data?.training100m || null;
    const loop = data?.loop || null;
    const v78 = data?.v78Training || null;
    const v77net = data?.v77net || null;
    const openSource = data?.openSource || null;
    let html = '';

    // 数据规模（缩放集 + 教师集，目标 20M）
    if (ds) {
      const p = ds.progressPct == null ? null : Math.min(100, ds.progressPct * 100);
      html += `<div class="dual-row"><div class="dual-head"><span>训练数据规模（缩放集 + 教师集 · 目标 20M）</span><b>${ds.currentExamples == null ? '—' : num(ds.currentExamples)} / ${num(ds.targetExamples)}</b></div>` +
        `<div class="progress-track"><i style="width:${p == null ? 0 : p.toFixed(2)}%"></i></div>` +
        `<div class="dual-pipe muted">缩放集 ${num(ds.scalingExamples)} · 教师集 ${num(ds.teacherExamples)}（${num(ds.teacherGames)} 局 / ${num(ds.teacherFiles)} npz） · 缺口 ${num(ds.gapExamples)}${ds.updatedAt ? ' · 更新 ' + esc(ds.updatedAt) : ''}</div></div>`;
    }

    // V77 全量训练 epoch / val
    html += '<div class="ra-gate"><div class="ra-gate-head">V77 全量训练（result-v77-full.json + train-v77-full.log）</div>';
    if (!v77?.available) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(v77?.source || 'training/v77/result-v77-full.json')}</span></div>`;
    } else {
      const lv = v77.live || {};
      html += `<div class="ra-gate-row"><span>状态</span><span class="badge ${v77.alive ? 'badge-ok' : 'badge-no'}">${esc(v77.status || '—')}</span><span class="muted">${num(v77.params)} 参数 · ${num(v77.files)} 文件 · ${num(v77.totalExamplesApprox)} 例 / ${num(v77.gamesApprox)} 局</span></div>`;
      if (lv.lastStep != null) {
        html += `<div class="ra-gate-row"><span>实时进度</span><span>ep ${lv.lastEpoch} step ${lv.lastStep}/${lv.stepsPerEpoch} · trainLoss=${fmt(lv.loss, 3)} · NLL=${fmt(lv.nll, 3)} · valueLoss=${fmt(lv.valueLoss, 3)} · ${num(lv.samplesPerSec)} s/s · 已用 ${lv.elapsedSec}s</span></div>`;
      }
      const curve = Array.isArray(v77.curve) ? v77.curve : [];
      if (curve.length) {
        html += '<div class="ra-table"><div class="ra-row head"><span>ep</span><span>val CE</span><span>val Top-1</span><span>type CE/Top1</span><span>val vLL</span></div>';
        html += curve.map((c) => `<div class="ra-row"><span>${c.epoch}</span><span>${fmt(c.val?.CE, 4)}</span><span>${pct(c.val?.top1)}</span><span>${fmt(c.val?.typeCE, 4)} / ${pct(c.val?.typeTop1)}</span><span>${fmt(c.val?.valueLogloss, 4)}</span></div>`).join('');
        html += '</div>';
      } else {
        html += '<div class="ra-gate-row"><span>val</span><span class="muted">尚无完整 epoch 落盘的 val 指标（训练进行中，不伪造）。</span></div>';
      }
      if (v77.note) html += `<div class="ra-gate-row"><span>口径</span><span class="muted">${esc(v77.note)}</span></div>`;
    }
    html += '</div>';

    // V77 v78 最终训练（completed）+ v78 L1 门禁 + data-v3 审计
    html += '<div class="ra-gate"><div class="ra-gate-head">V77 v78 训练（result-v78-full.json · 最终 completed）</div>';
    if (!v78?.available) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(v78?.source || 'training/v77/result-v78-full.json')}</span></div>`;
    } else {
      const lv = v78.live || {};
      html += `<div class="ra-gate-row"><span>状态</span><span class="badge ${v78.running ? 'badge-ok' : 'badge-no'}">${esc(v78.status || '—')}</span><span class="muted">ep ${lv.epoch}/${lv.targetEpoch} · ${num(v78.params)} 参数 · ${num(v78.files)} 文件 · ${num(v78.totalExamplesApprox)} 例 / ${num(v78.gamesApprox)} 局</span></div>`;
      const curve = Array.isArray(v78.curve) ? v78.curve : [];
      if (curve.length) {
        html += '<div class="ra-table"><div class="ra-row head"><span>ep</span><span>val CE</span><span>val Top-1</span><span>type CE/Top1</span><span>val vLL</span></div>';
        html += curve.map((c) => `<div class="ra-row"><span>${c.epoch}</span><span>${fmt(c.val?.CE, 4)}</span><span>${pct(c.val?.top1)}</span><span>${fmt(c.val?.typeCE, 4)} / ${pct(c.val?.typeTop1)}</span><span>${fmt(c.val?.valueLogloss, 4)}</span></div>`).join('');
        html += '</div>';
      }
      if (v78.best) {
        html += `<div class="ra-gate-row"><span>best（ep ${v78.best.epoch}）</span><span class="muted">CE ${fmt(v78.best.CE, 4)} · Top-1 ${pct(v78.best.top1)} · typeCE ${fmt(v78.best.typeCE, 4)} · typeTop1 ${pct(v78.best.typeTop1)} · vLL ${fmt(v78.best.valueLogloss, 4)} · score ${fmt(v78.best.score, 5)}</span></div>`;
      }
      // v78 L1 门禁
      const l1v = v78.l1;
      if (l1v?.available) {
        const g = l1v.gate || {};
        const wr = l1v.winrate == null ? '—' : pct(l1v.winrate);
        const ci = l1v.wilson95?.lower == null ? '—' : `${fmt(l1v.wilson95.lower)}–${fmt(l1v.wilson95.upper)}`;
        const pb = l1v.pairedBootstrap95;
        const dci = pb?.ci95?.[0] == null ? '—' : `${fmt(pb.meanDelta)} [${fmt(pb.ci95[0])}, ${fmt(pb.ci95[1])}]`;
        const side = l1v.sideSplit;
        html += `<div class="ra-gate-row"><span>v78 L1 门禁</span><span>${num(l1v.games?.wins)}/${num(l1v.games?.losses)} · ${wr} · CI ${ci} · Δ ${dci} · 失败 ${num(l1v.games?.failures)}</span><span class="badge badge-no">${esc(g.decision || '—')}</span></div>`;
        if (side) html += `<div class="ra-gate-row"><span>先后手</span><span class="muted">先手 ${pct(side.first?.winrate)}（${num(side.first?.score)}/${num(side.first?.n)}）· 后手 ${pct(side.second?.winrate)}（${num(side.second?.score)}/${num(side.second?.n)}）</span></div>`;
        if (v78.comparison) html += `<div class="ra-gate-row"><span>对照旧 ep3</span><span class="muted">${esc(v78.comparison.note || '')}</span></div>`;
      } else {
        html += `<div class="ra-gate-row"><span>v78 L1 门禁</span><span class="muted">未产出（not-available）</span></div>`;
      }
      // data-v3 审计
      const da = v78.dataAudit;
      if (da) {
        const al = da.activateLocationAction;
        html += `<div class="ra-gate-row"><span>data-v3 编码</span><span class="muted">${num(da.shards)} 片 / ${num(da.rows)} 行 / ${num(da.games)} 局 · global ${num(da.globalWidth)} 维 · self/foe OTHER ${num(da.selfOtherPct)}%/${num(da.foeOtherPct)}% · OOV ${num(da.oovTokenCount)} · 武器在场 ${pct(da.weaponRowsPct / 100)} · ACTIVATE_LOCATION ${al && al.zeroShot ? '零样本' : '—'}</span></div>`;
      }
      if (v78.rlStage) html += `<div class="ra-gate-row"><span>RL 阶段</span><span class="muted">${esc(v78.rlStage.note || '')}</span></div>`;
    }
    html += '</div>';

    // V77 L1 门禁（latest=修复后桥接+ep3 全量；before=修复前全量；subset=320 局参考；smoke=n=8 回归）
    html += '<div class="ra-gate"><div class="ra-gate-head">V77 L1 门禁（修复后 ep3 全量 vs v6.5 锚点，Wilson 95% CI）</div>';
    if (!v77L1?.available) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(v77L1?.source || 'training/v77/l1/result-v77-patch-full.json')}</span></div>`;
    } else {
      const g = v77L1.games || {};
      const wr = v77L1.winrate == null ? '—' : pct(v77L1.winrate);
      const ci = v77L1.wilson95?.lower == null ? '—' : `${fmt(v77L1.wilson95.lower)}–${fmt(v77L1.wilson95.upper)}`;
      const pb = v77L1.pairedBootstrap95?.meanDelta == null ? '—' : `Δ ${fmt(v77L1.pairedBootstrap95.meanDelta, 3)} [${fmt(v77L1.pairedBootstrap95.ci95[0], 3)}, ${fmt(v77L1.pairedBootstrap95.ci95[1], 3)}]`;
      const pass = v77L1.gate?.decision === 'pass';
      html += `<div class="ra-gate-row"><span>最新全量（修复后）</span><span>${num(g.wins)}/${num(g.losses)} · ${wr} · CI ${ci}</span><span>${pb}</span><span class="badge ${pass ? 'badge-ok' : 'badge-no'}">${esc(v77L1.gate?.decision || '—')}</span><span class="muted">${esc(v77L1.gate?.reason || '')}</span></div>`;
      if (v77L1.weights?.tag) html += `<div class="ra-gate-row"><span>权重</span><span class="muted">${esc(v77L1.weights.tag)}</span></div>`;
      const b4 = v77L1.before;
      if (b4?.available) {
        const bw = b4.winrate == null ? '—' : pct(b4.winrate);
        const bci = b4.wilson95?.lower == null ? '—' : `${fmt(b4.wilson95.lower)}–${fmt(b4.wilson95.upper)}`;
        const bpb = b4.pairedBootstrap95?.meanDelta == null ? '—' : `Δ ${fmt(b4.pairedBootstrap95.meanDelta, 3)} [${fmt(b4.pairedBootstrap95.ci95[0], 3)}, ${fmt(b4.pairedBootstrap95.ci95[1], 3)}]`;
        html += `<div class="ra-gate-row"><span>修复前全量（保留对照）</span><span>${num(b4.games.wins)}/${num(b4.games.losses)} · ${bw} · CI ${bci}</span><span>${bpb}</span><span class="badge badge-no">${esc(b4.gate?.decision || '—')}</span></div>`;
      }
      const sub = v77L1.subset;
      if (sub?.available) {
        const sw = sub.winrate == null ? '—' : pct(sub.winrate);
        const sci = sub.wilson95?.lower == null ? '—' : `${fmt(sub.wilson95.lower)}–${fmt(sub.wilson95.upper)}`;
        html += `<div class="ra-gate-row"><span>20 套 320 局子集（参考）</span><span>${num(sub.wins)}/${num(sub.losses)} · ${sw} · CI ${sci}</span><span class="badge badge-no">偏斜/混淆</span><span class="muted">${esc(sub.note || '')}</span></div>`;
      }
      const smk = v77L1.smoke;
      if (smk?.available) {
        const sw = smk.winrate == null ? '—' : pct(smk.winrate);
        const sci = smk.wilson95?.lower == null ? '—' : `${fmt(smk.wilson95.lower)}–${fmt(smk.wilson95.upper)}`;
        html += `<div class="ra-gate-row"><span>n=8 链路回归 smoke</span><span>${num(smk.wins)}/${num(smk.losses)} · ${sw} · CI ${sci}</span><span class="badge badge-no">hold</span><span class="muted">${esc(smk.note || '')}</span></div>`;
      }
    }
    html += '</div>';

    // HP 保真目标 A
    html += '<div class="ra-gate"><div class="ra-gate-head">HP 保真等级 / 重放一致率（目标 A）</div>';
    if (!hpFid?.available) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(hpFid?.source || 'training/v77/hp-fidelity/summary.json')}</span></div>`;
    } else {
      const rc = hpFid.replayConsistency == null ? '—' : pct(hpFid.replayConsistency);
      const meets = hpFid.meetsTarget == null ? '—' : (hpFid.meetsTarget ? '已达 A' : '未达 A');
      html += `<div class="ra-gate-row"><span>等级</span><span>${esc(hpFid.grade || '—')} / 目标 ${esc(hpFid.targetGrade || 'A')}</span><span class="badge ${hpFid.meetsTarget ? 'badge-ok' : 'badge-no'}">${meets}</span></div>` +
        `<div class="ra-gate-row"><span>全通道一致率</span><span>${rc}（A 门槛 90%）</span></div>`;
      if (hpFid.reachableCeilingPct != null) {
        const cond = hpFid.cleanConditionalAgreePct == null ? '—' : pct(hpFid.cleanConditionalAgreePct);
        html += `<div class="ra-gate-row"><span>协议合规可达天花板</span><span>${pct(hpFid.reachableCeilingPct)}（条件一致率 ${cond}，A 门槛 90%；两口径分离，禁止混用）</span><span class="badge badge-no">A 不可达</span></div>`;
      }
        `<div class="ra-gate-row"><span>夹具 / 失败 / fallback</span><span>${num(hpFid.fixtures)} / ${num(hpFid.failures)} / ${num(hpFid.fallbackCount)}</span></div>` +
        `<div class="ra-gate-row"><span>步数 / 动作</span><span>${num(hpFid.steps)} / ${num(hpFid.actions)}</span></div>` +
        `<div class="ra-gate-row"><span>待消除阻塞</span><span class="muted">${Array.isArray(hpFid.blockers) ? hpFid.blockers.length : 0} 条</span></div>` +
        `<div class="ra-gate-row"><span>更新</span><span class="muted">${esc(hpFid.updatedAt || '—')}</span></div>`;
      const sm = hpFid.hostRuntimeSmoke;
      if (sm?.available) {
        html += `<div class="ra-gate-row"><span>C# 运行时冒烟</span><span>${num(sm.wins)}/${num(sm.losses)} 局 · exit ${num(sm.exitCode)} · HP 决策 ${num(sm.hpDecisions)} · HP 失败 ${num(sm.hpFailures)} · 编译错误 ${num(sm.compileErrors)} · 墙钟 ${fmt(sm.wallSeconds, 2)}s</span><span class="badge badge-no">小样本</span></div>`;
      }
      const oldRef = hpFid.oldCaliberReference;
      if (oldRef) {
        html += `<div class="ra-gate-row"><span>旧口径对照</span><span class="muted">${esc(oldRef.note || '非桥接保真口径')} · smoke-118 ${oldRef['selfplay-smoke-118'] ?? '—'}% · 50-300 ${oldRef['selfplay-50-300'] ?? '—'}%</span></div>`;
      }
    }
    html += '</div>';

    // HP 模型闭环真实胜率（区分 Node 专家 sanity）
    html += '<div class="ra-gate"><div class="ra-gate-head">HP 训练闭环胜率（轨迹 · 弱项牌组 · 对 HP）</div>';
    if (!hpTrain?.available) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(hpTrain?.source || 'training/v77/hp-train/summary.json')}</span></div>`;
    } else {
      if (hpTrain.fidelity?.level) html += `<div class="ra-gate-row"><span>保真口径</span><span class="muted">${esc(hpTrain.fidelity.level)}</span></div>`;
      html += `<div class="ra-gate-row"><span>轨迹数</span><span>${num(hpTrain.trajectories)}</span></div>`;
      // 模型闭环序列：r3 / r4-best / r4-latest（真实模型出决策）
      if (hpTrain.closedLoopSeries?.length) {
        html += '<div class="ra-table"><div class="ra-row head"><span>闭环版本</span><span>胜/局</span><span>胜率</span><span>Wilson CI</span><span>归属</span></div>';
        html += hpTrain.closedLoopSeries.map((c) => {
          const wr = c.winrate == null ? '—' : pct(c.winrate);
          const ci = c.wilson95?.lower == null ? '—' : `${fmt(c.wilson95.lower)}–${fmt(c.wilson95.upper)}`;
          const badge = c.modelClosedLoop ? 'badge-ok' : 'badge-no';
          const badgeTxt = c.modelClosedLoop ? '模型闭环' : '专家 sanity';
          return `<div class="ra-row"><span>${esc(c.tag || '—')}</span><span>${num(c.wins)}/${num(c.games)}</span><span>${wr}</span><span>${ci}</span><span class="badge ${badge}">${badgeTxt}</span></div>`;
        }).join('');
        html += '</div>';
      }
      if (hpTrain.latestRl) {
        const lr = hpTrain.latestRl;
        const daggerTotal = lr.daggerExamplesTotal != null ? `（磁盘 ${num(lr.daggerExamplesTotal)}）` : '';
        const trainWr = lr.trainWinrate == null ? '—' : pct(lr.trainWinrate);
        html += `<div class="ra-gate-row"><span>最新 RL 迭代</span><span>${esc(lr.tag || '—')} · 闭环 ${lr.winrate == null ? '—' : pct(lr.winrate)}（${num(lr.wins)}/${num(lr.games)}）· 训练 ${num(lr.episodes)} 局 / ${num(lr.steps)} 步 · 训练胜率 ${trainWr} · DAgger 载入 ${num(lr.daggerExamples)}${daggerTotal} · 未达标</span><span class="muted">样本 240 局，CI 与基线/前序迭代重叠，仅可观测上行信号、非统计显著；距 65.23% 锚点仍远。</span></div>`;
        if (lr.valueLoss != null || lr.daggerValue != null) {
          html += `<div class="ra-gate-row"><span>训练损失（末轮）</span><span class="muted">valueLoss ${fmt(lr.valueLoss, 4)} · daggerValue ${fmt(lr.daggerValue, 4)} · bc ${lr.bcCoef ?? '—'} · kl ${lr.klRefCoef ?? '—'} · 设备 ${esc(lr.device || '—')}</span></div>`;
        }
      }
      const vc = hpTrain.valueCalibration;
      if (vc) {
        html += `<div class="ra-gate-row"><span>纯价值校准</span><span class="muted">val MSE ${fmt(vc.valMSE0, 4)} → ${fmt(vc.valMSE, 4)} · ECE ${fmt(vc.ece, 4)} · ${num(vc.examples)} 例 · 冻结策略/编码器</span></div>`;
      }
      const rc = hpTrain.rlIter1Collect;
      if (rc?.available) {
        const rwr = rc.winrate == null ? '—' : pct(rc.winrate);
        html += `<div class="ra-gate-row"><span>RL iter1 采集基线</span><span>${num(rc.wins)}/${num(rc.games)} · ${rwr} · 我方失败 ${num(rc.ourFailures)}</span><span class="badge badge-no">非模型战绩</span><span class="muted">${esc(rc.note || '')}</span></div>`;
      }
      const i5 = hpTrain.iter5;
      if (i5) {
        const badge = i5.closedLoopEvalLanded ? 'badge-ok' : 'badge-no';
        const badgeTxt = i5.closedLoopEvalLanded ? '闭环评估已落盘' : '训练/采集中';
        html += `<div class="ra-gate-row"><span>HP iter5</span><span class="badge ${badge}">${badgeTxt}</span><span class="muted">${esc(i5.note || '')}</span></div>`;
        if (i5.train) {
          const t = i5.train;
          html += `<div class="ra-gate-row"><span>iter5 训练</span><span class="muted">episodes ${num(t.episodes)} · steps ${num(t.steps)} · 胜 ${num(t.wins)} / 负 ${num(t.losses)} / 平 ${num(t.draws)} · 训练胜率 ${pct(t.winrate)} · epochs ${num(t.epochs)} · bc ${t.bcCoef ?? '—'} · kl ${t.klRefCoef ?? '—'} · valueLoss ${fmt(t.valueLoss, 4)} · daggerValue ${fmt(t.daggerValue, 4)} · DAgger ${num(t.daggerExamples)}（磁盘 ${num(t.daggerExamplesTotal)}）</span></div>`;
        }
        if (i5.collect?.length) {
          html += '<div class="ra-table"><div class="ra-row head"><span>iter5 采集（非闭环战绩）</span><span>胜/局</span><span>胜率</span><span>Wilson CI</span><span>我方失败</span></div>';
          html += i5.collect.map((m) => {
            const ci = m.wilsonCI?.lower == null ? '—' : `${fmt(m.wilsonCI.lower)}–${fmt(m.wilsonCI.upper)}`;
            return `<div class="ra-row"><span>${esc(m.deck || '—')}</span><span>${num(m.wins)}/${num(m.games)}</span><span>${pct(m.winrate)}</span><span>${ci}</span><span>${num(m.ourFailures)}</span></div>`;
          }).join('');
          html += '</div>';
        }
      }
      if (hpTrain.weakDecks?.length) {
        html += '<div class="ra-gate-row"><span>弱项牌组离线 Top-1</span><span>' + hpTrain.weakDecks.map((d) => `${esc(d.id || '—')} ${d.offlineTop1 == null ? '—' : pct(d.offlineTop1)}`).join('；') + '</span></div>';
      }
      const off = hpTrain.offline;
      if (off) {
        html += `<div class="ra-gate-row"><span>r4 离线</span><span>best Top-1 ${off.bestTop1 == null ? '—' : pct(off.bestTop1)}（ep ${off.bestEpoch ?? '—'}）· 全量 Top-1 ${off.offlineTop1 == null ? '—' : pct(off.offlineTop1)} · CE ${fmt(off.offlineCE, 4)} · vLL ${fmt(off.offlineValueLogloss, 4)} · n ${num(off.offlineN)}</span></div>`;
      }
      const lh = hpTrain.latestVsHp;
      if (lh) {
        const wr = lh.winrate == null ? '—' : pct(lh.winrate);
        const ci = lh.wilson95?.lower == null ? '—' : `${fmt(lh.wilson95.lower)}–${fmt(lh.wilson95.upper)}`;
        const qualified = hpTrain.closedLoopQualified;
        const badge = qualified ? 'badge-ok' : 'badge-no';
        const badgeTxt = lh.modelClosedLoop ? (qualified ? '模型闭环达标' : '模型闭环·未达标') : '专家 sanity · 非模型战绩';
        html += `<div class="ra-gate-row"><span>最新对 HP（${esc(lh.tag || lh.policy || '—')}）</span><span>${wr} · CI ${ci} · ${num(lh.wins)}/${num(lh.games)} 局</span><span class="badge ${badge}">${badgeTxt}</span></div>`;
        html += `<div class="ra-gate-row"><span>决策归属</span><span class="muted">我方决策 ${num(lh.ourDecisions)} · HP 决策 ${num(lh.hpDecisions)} · 我方失败 ${num(lh.ourFailures)} · host 失败 ${num(lh.hpFailures)} · sampleSufficient=${lh.sampleSufficient ?? '—'}</span></div>`;
        const best = hpTrain.bestClosedLoop;
        if (best && best.winrate !== lh.winrate) {
          const bwr = best.winrate == null ? '—' : pct(best.winrate);
          const bci = best.wilson95?.lower == null ? '—' : `${fmt(best.wilson95.lower)}–${fmt(best.wilson95.upper)}`;
          html += `<div class="ra-gate-row"><span>best / 部署建议（${esc(best.tag || '—')}）</span><span>${bwr} · CI ${bci} · ${num(best.wins)}/${num(best.games)} 局</span><span class="badge badge-no">历史最高权重</span><span class="muted">latest 为最新迭代；当前回撤，部署建议沿用 best 权重</span></div>`;
        }
        if (Array.isArray(lh.matchups) && lh.matchups.length) {
          const deckTxt = lh.matchups.map((m) => `${esc(m.id || '—')} ${num(m.wins)}/${num(m.games)} ${m.winrate == null ? '—' : pct(m.winrate)}`).join('；');
          html += `<div class="ra-gate-row"><span>分套战绩</span><span class="muted">${deckTxt}</span></div>`;
        }
      }
      if (hpTrain.caution) html += `<div class="ra-gate-row"><span>诚实提示</span><span class="muted">${esc(hpTrain.caution)}</span></div>`;
    }
    html += '</div>';

    // V77 PPO 在线闭环（loop/status.json）：轮次 / 门禁 / acceptedRef，动态读取
    if (loop?.available) {
      const g = loop.gate;
      const b = loop.base;
      const gwr = g?.winrate == null ? '—' : pct(g.winrate);
      const gci = g?.ci95?.[0] == null ? '—' : `${fmt(g.ci95[0], 3)}–${fmt(g.ci95[1], 3)}`;
      const gateBadge = g?.decision === 'accept' ? 'badge-ok' : 'badge-no';
      html += `<div class="ra-gate"><div class="ra-gate-head">V77 PPO 在线闭环（loop/status.json）</div>` +
        `<div class="ra-gate-row"><span>运行状态</span><span class="badge ${loop.running ? 'badge-ok' : 'badge-no'}">${loop.running ? '运行中' : '未运行'}</span><span class="muted">round ${num(loop.round)} · phase ${esc(loop.phase || '—')} · acceptedRef ${loop.acceptedRef == null ? 'null（未回灌）' : esc(loop.acceptedRef)}</span></div>` +
        `<div class="ra-gate-row"><span>门禁（round ${num(g?.atRound)}）</span><span>胜率 ${gwr} · Δ CI ${gci}</span><span class="badge ${gateBadge}">${esc(g?.decision || '—')}</span></div>` +
        `<div class="ra-gate-row"><span>累计基线</span><span class="muted">${num(b?.games)} 局 · ${num(b?.decisions)} 决策 · 失败 ${num(b?.failures)}</span></div>` +
        (loop.lastCheckpoint ? `<div class="ra-gate-row"><span>最近检查点</span><span class="muted">round ${num(loop.lastCheckpoint.round)} · ${esc(loop.lastCheckpoint.gate || '—')} · ${num(loop.lastCheckpoint.decisions)} 决策</span></div>` : '') +
        `<div class="ra-gate-row"><span>更新</span><span class="muted">${esc(loop.updatedAt || '—')}</span></div></div>`;
    }

    // 开源 AI 对战胜率 / CI / Elo + 1024 局进度（进行中对手不计完成）
    html += '<div class="ra-gate"><div class="ra-gate-head">开源 AI 对战胜率（Wilson 95% CI / Elo · 每对手目标 1024 局）</div>';
    if (!openAi?.available || !openAi.opponents?.length) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(openAi?.source || 'training/v77/open-eval/summary.json')}</span></div>`;
    } else {
      const totPct = openAi.progressPct == null ? null : Math.min(100, openAi.progressPct * 100);
      html += `<div class="ra-gate-row"><span>受测方</span><span class="muted">${esc(openAi.subject || '—')}</span><span>已完成 ${num(openAi.totalWins)}/${num(openAi.totalGames)} 局 · 目标 ${num(openAi.targetGamesPerOpponent)}/对手${openAi.pending?.length ? ` · 进行中：${openAi.pending.map(esc).join('、')}` : ''}</span></div>` +
        `<div class="progress-track"><i style="width:${totPct == null ? 0 : totPct.toFixed(2)}%"></i></div>`;
      html += openAi.opponents.map((o) => {
        if (o.status !== 'completed') {
          return `<div class="ra-gate-row"><span>${esc(o.id || '—')}</span><span class="muted">独立进程运行中，暂不计完成</span><span class="badge badge-no">running</span></div>`;
        }
        const wr = o.winrate == null ? '—' : pct(o.winrate);
        const ci = o.wilsonCI?.lower == null ? '—' : `${fmt(o.wilsonCI.lower)}–${fmt(o.wilsonCI.upper)}`;
        const elo = o.elo == null ? '—' : fmt(o.elo, 1);
        const suff = o.sampleSufficient === false ? ' · 样本不足' : '';
        return `<div class="ra-gate-row"><span>${esc(o.id || '—')}</span><span>${num(o.wins)}/${num(o.games)} · ${wr} · CI ${ci}</span><span class="muted">Elo ${elo}${suff}</span></div>`;
      }).join('');
    }
    html += '</div>';

    // 100M 训练（SoloStone 真实隐藏信息 1 亿局达成；协议口径 0 泄漏）
    if (t100) {
      const pct100 = t100.totalGames != null && t100.targetGames ? Math.min(100, t100.totalGames / t100.targetGames * 100) : null;
      const fp = t100.fastPolicy;
      const ms = t100.milestone;
      const done = ms?.reached === true;
      html += `<div class="dual-row"><div class="dual-head"><span>100M 训练（SoloStone 真实隐藏信息 1 亿局）</span><b>${t100.totalGames == null ? '—' : num(t100.totalGames)} / ${num(t100.targetGames)}</b></div>` +
        `<div class="progress-track"><i style="width:${pct100 == null ? 0 : pct100.toFixed(2)}%"></i></div>` +
        `<div class="dual-pipe muted">${done ? '已达成 · ' : ''}生产滚动 gps ${t100.rollingGamesPerSec == null ? '—' : fmt(t100.rollingGamesPerSec, 1)}${t100.completedAt ? ' · 完成于 ' + esc(t100.completedAt) : ''} · 失败 ${num(t100.failures)} · 决策 ${num(t100.decisionSamples)} · 局面 ${num(t100.positionSamples)}` +
        `${fp ? ` · fast ${num(fp.games)} 局 · 胜率 ${pct(fp.winrate)}${fp.ci95?.lower != null ? ` [${fmt(fp.ci95.lower)}–${fmt(fp.ci95.upper)}]` : ''} · ${fmt(fp.gps, 0)} gps` : ''}</div>`;
      if (ms) {
        const idle = ms.gpsIdleRetest;
        const exit = ms.processExit;
        html += `<div class="dual-pipe muted">协议口径 ${ms.leakageCount == null ? '—' : ms.leakageCount} 泄漏（HsSim hidden + 公开特征；本轮 fast 仅聚合统计、无 obs-stream 逐局扫描）${idle ? ` · 空闲 JS 基准均值 ${fmt(idle.meanGamesPerSec, 2)} g/s（口径不同不可直比）` : ''}${exit ? ` · 残留进程 ${num(exit.residualProcesses)}（${esc(exit.verifiedAt || '—')}）` : ''}</div>`;
      }
      html += `</div>`;
    }

    // V77Net 接管 SoloStone 完整对局（Python 侧车只读推理，区别于旧 16 维 loop）
    if (v77net?.available) {
      html += '<div class="ra-gate"><div class="ra-gate-head">V77Net 接管对局（training/v78-ppo · 每对手 96 局 · 旧基线）</div>';
      const aud = v77net.audit;
      html += `<div class="ra-gate-row"><span>审计</span><span class="muted">决策 ${num(aud?.decisions)} · 对手手牌泄漏 ${num(aud?.handLeakCount)} · 轨迹 ${v77net.trajectorySizeMB == null ? '—' : v77net.trajectorySizeMB + ' MB'}</span></div>`;
      if (v77net.opponents?.length) {
        html += '<div class="ra-table"><div class="ra-row head"><span>对手</span><span>胜/局</span><span>胜率</span><span>Wilson CI</span><span>失败/桥接错误</span></div>';
        html += v77net.opponents.map((o) => {
          const wr = o.winrate == null ? '—' : pct(o.winrate);
          const ci = o.wilsonCI?.lower == null ? '—' : `${fmt(o.wilsonCI.lower)}–${fmt(o.wilsonCI.upper)}`;
          return `<div class="ra-row"><span>${esc(o.id || '—')}</span><span>${num(o.wins)}/${num(o.games)}</span><span>${wr}</span><span>${ci}</span><span>${num(o.failures)} / ${num(o.bridgeErrors)}</span></div>`;
        }).join('');
        html += '</div>';
      }
      const fc = v77net.finetuneCheck;
      if (fc) {
        html += `<div class="ra-gate-row"><span>轨迹回报微调验证</span><span class="muted">val ${num(fc.valN)} · CE ${fmt(fc.valCE, 4)} · Top-1 ${pct(fc.valTop1)} · vLL ${fmt(fc.valValueLogloss, 4)} · 权重写回 ${fc.weightsWritten ? '是' : '否（未写回权重）'}</span></div>`;
      }
      html += `<div class="ra-gate-row"><span>口径</span><span class="muted">${esc(v77net.note || '')}</span></div></div>`;

      // 真 RL 轮次（round1/round2 动态读取；与旧 96 局基线分列，不混写）
      const rl = v77net.rl;
      if (rl) {
        const sigBadge = rl.significant ? 'badge-ok' : 'badge-no';
        const sigTxt = rl.significant ? '检出显著提升' : '未检出显著提升';
        const baLabels = rl.beforeAfter?.labels || {};
        const baHeadBefore = esc(baLabels.before || '前');
        const baHeadAfter = esc(baLabels.after || '后');
        html += '<div class="ra-gate"><div class="ra-gate-head">真 RL 链路（rlIteration=' + num(rl.rlIteration) + ' · ' + baHeadBefore + '→' + baHeadAfter + '）</div>';
        const ro = rl.rollout;
        if (ro) {
          html += `<div class="ra-gate-row"><span>采样探索</span><span class="muted">episodes ${num(ro.episodes)} · 决策 ${num(ro.decisions)} · old-logp 缺失 ${num(ro.missingLogp)} · 手牌泄漏 ${num(ro.handLeakCount)} · 覆盖率 ${num(ro.logpCoverage)}</span></div>`;
          if (ro.opponents?.length) {
            html += '<div class="ra-table"><div class="ra-row head"><span>对手</span><span>采样局</span><span>胜率</span><span>Wilson CI</span></div>';
            html += ro.opponents.map((o) => {
              const wr = o.winrate == null ? '—' : pct(o.winrate);
              const ci = o.wilsonCI?.lower == null ? '—' : `${fmt(o.wilsonCI.lower)}–${fmt(o.wilsonCI.upper)}`;
              return `<div class="ra-row"><span>${esc(o.id || '—')}</span><span>${num(o.games)}</span><span>${wr}</span><span>${ci}</span></div>`;
            }).join('');
            html += '</div>';
          }
        }
        const cur = rl.curriculum;
        if (cur) {
          const rs = cur.rewardStats ?? {};
          html += `<div class="ra-gate-row"><span>课程配置</span><span class="muted">阶段 ${esc(cur.activeStage || '—')} · episodes ${num(cur.consumedConfig)} · 奖励 胜 ${num(rs.wins)} / 平 ${num(rs.draws)} / 负 ${num(rs.losses)} · bonusTotal ${num(rs.bonusTotal, 2)} · bcWeight ${cur.bcConfig?.bcWeight ?? '—'} · maxTraj ${cur.bcConfig?.maxTrajectoryRatio ?? '—'}</span></div>`;
        }
        const pp = rl.ppo;
        if (pp) {
          const last = pp.history?.length ? pp.history[pp.history.length - 1] : null;
          const vTarget = pp.config?.valueTarget ?? 'gae';
          html += `<div class="ra-gate-row"><span>PPO 回灌</span><span class="muted">records ${num(pp.records)} · train ${num(pp.train)} · val ${num(pp.val)} · epochs ${pp.config?.epochs ?? '—'} · lr ${pp.config?.lr ?? '—'} · 价值目标 ${esc(vTarget)} · KL 早停 ${pp.config?.klStop ?? '—'} · 末轮 Top-1 ${last?.val?.top1 == null ? '—' : pct(last.val.top1)} · vLL ${last?.val?.valueLogloss == null ? '—' : fmt(last.val.valueLogloss, 4)} · KL ${last?.approxKL == null ? '—' : fmt(last.approxKL, 4)} · 熵 ${last?.entropy == null ? '—' : fmt(last.entropy, 4)}</span></div>`;
        }
        if (rl.risk) {
          const rk = rl.risk;
          html += `<div class="ra-gate-row"><span>偏离风险</span><span class="muted">熵 ${fmt(rk.entropyFirst, 4)}→${fmt(rk.entropyLast, 4)} · KL ${fmt(rk.approxKLLast, 4)} / 早停阈值 ${fmt(rk.klStop, 4)} · ${rk.klEarlyStopTriggered ? '已触发早停' : '未触发'} · ${esc(rk.note || '')}</span></div>`;
        }
        const ba = rl.beforeAfter;
        if (ba?.opponents?.length) {
          html += `<div class="ra-table"><div class="ra-row head"><span>对手（前后同口径 argmax）</span><span>${baHeadBefore}</span><span>${baHeadAfter}</span><span>Δ</span><span>Wald 95% CI</span><span>显著</span></div>`;
          html += ba.opponents.map((o) => {
            const f = o.before, a = o.after;
            const fCell = f == null ? '—' : `${num(f.wins)}/${num(f.games)} · ${f.winrate == null ? '—' : pct(f.winrate)}`;
            const aCell = a == null ? '—' : `${num(a.wins)}/${num(a.games)} · ${a.winrate == null ? '—' : pct(a.winrate)}`;
            const d = o.deltaAfterMinusBefore == null ? '—' : `${o.deltaAfterMinusBefore >= 0 ? '+' : ''}${(o.deltaAfterMinusBefore * 100).toFixed(2)}pp`;
            const ci = o.deltaWald95?.length === 2 ? `${fmt(o.deltaWald95[0])}–${fmt(o.deltaWald95[1])}` : '—';
            return `<div class="ra-row"><span>${esc(o.id || '—')}</span><span>${fCell}</span><span>${aCell}</span><span>${d}</span><span>${ci}</span><span class="badge ${sigBadge}">${sigTxt}</span></div>`;
          }).join('');
          html += '</div>';
        }
        const r1 = rl.round1;
        if (r1?.opponents?.length) {
          html += '<div class="ra-gate-row"><span>round1 历史 96 局</span><span class="muted">v78-best→r1，与本轮 300 局口径分列、不混比</span></div>';
          html += '<div class="ra-table"><div class="ra-row head"><span>对手</span><span>前 v78-best</span><span>后 r1</span><span>Δ</span><span>Wald 95% CI</span><span>显著</span></div>';
          html += r1.opponents.map((o) => {
            const f = o.before, a = o.after;
            const fCell = f == null ? '—' : `${num(f.wins)}/${num(f.games)} · ${f.winrate == null ? '—' : pct(f.winrate)}`;
            const aCell = a == null ? '—' : `${num(a.wins)}/${num(a.games)} · ${a.winrate == null ? '—' : pct(a.winrate)}`;
            const d = o.deltaAfterMinusBefore == null ? '—' : `${o.deltaAfterMinusBefore >= 0 ? '+' : ''}${(o.deltaAfterMinusBefore * 100).toFixed(2)}pp`;
            const ci = o.deltaWald95?.length === 2 ? `${fmt(o.deltaWald95[0])}–${fmt(o.deltaWald95[1])}` : '—';
            return `<div class="ra-row"><span>${esc(o.id || '—')}</span><span>${fCell}</span><span>${aCell}</span><span>${d}</span><span>${ci}</span><span class="badge ${sigBadge}">${sigTxt}</span></div>`;
          }).join('');
          html += '</div>';
          if (r1.ppo) {
            const r1last = r1.ppo.history?.length ? r1.ppo.history[r1.ppo.history.length - 1] : null;
            html += `<div class="ra-gate-row"><span>round1 PPO</span><span class="muted">records ${num(r1.ppo.records)} · train ${num(r1.ppo.train)} · val ${num(r1.ppo.val)} · epochs ${r1.ppo.config?.epochs ?? '—'} · 末轮 Top-1 ${r1last?.val?.top1 == null ? '—' : pct(r1last.val.top1)} · vLL ${r1last?.val?.valueLogloss == null ? '—' : fmt(r1last.val.valueLogloss, 4)} · KL ${r1last?.approxKL == null ? '—' : fmt(r1last.approxKL, 4)} · 熵 ${r1last?.entropy == null ? '—' : fmt(r1last.entropy, 4)}</span></div>`;
          }
        }
        html += `<div class="ra-gate-row"><span>判定</span><span class="muted">significant=${rl.significant ? 'true' : 'false'} · qualified=${rl.qualified ? 'true' : 'false'} · ${esc(rl.note || '')}</span></div></div>`;
      }
    }

    // 开源 AI 校准 / 改进曲线 / 课程控制器（基线 1024 vs 接线检查点 64，权重未变不构成提升）
    if (openSource?.available) {
      const cal = openSource.calibration;
      const imp = openSource.improvementCurve;
      const cur = openSource.curriculum;
      html += '<div class="ra-gate"><div class="ra-gate-head">开源 AI 规则校准 / 改进曲线 / 课程控制器（training/v78-open）</div>';
      if (cal) {
        const bk = cal.m6Buckets;
        const m6Txt = bk ? ` · M6 ${num(bk.consistent)} 一致 / ${num(bk.inconsistent)} 不一致 / ${num(bk.partial)} 部分可比 / ${num(bk.notComparable)} 不可比（partial/notComparable ≠ 等价）` : '';
        html += `<div class="ra-gate-row"><span>规则校准</span><span class="muted">机制 ${num(cal.mechanicsRows)} · 抽样卡 ${num(cal.sampledKeyCards)} · 已解决 ${num(cal.resolvedMismatches)} · open ${num(cal.openMismatches)} · blocked ${num(cal.blockedMismatches)}${m6Txt}</span></div>`;
        if (cal.engineSmoke?.length) {
          html += '<div class="ra-table"><div class="ra-row head"><span>开源引擎主评测</span><span>局</span><span>完成</span><span>决策</span><span>错误</span><span>返回码</span></div>';
          html += cal.engineSmoke.map((e) => `<div class="ra-row"><span>${esc(e.engine || '—')}</span><span>${num(e.games)}</span><span>${num(e.completed)}</span><span>${num(e.decisions)}</span><span>${num(e.errors)}</span><span>${num(e.returnCode)}</span></div>`).join('');
          html += '</div>';
        }
      }
      if (imp?.points?.length) {
        html += '<div class="ra-table"><div class="ra-row head"><span>对手</span><span>旧基线 1024</span><span>接线检查点 64</span><span>v78-best 基线 1024</span><span>备注</span></div>';
        html += imp.points.map((p) => {
          const b = p.baseline, c = p.checkpoint, v = p.v78Baseline;
          const bwr = b?.winrate == null ? '—' : pct(b.winrate);
          const cwr = c?.winrate == null ? '—' : pct(c.winrate);
          const vwr = v?.winrate == null ? '—' : pct(v.winrate);
          const vci = v?.ci?.lower == null ? '—' : `${fmt(v.ci.lower)}–${fmt(v.ci.upper)}`;
          return `<div class="ra-row"><span>${esc(p.opponent || '—')}</span><span>${num(b?.wins)}/${num(b?.n)} · ${bwr}</span><span>${num(c?.wins)}/${num(c?.n)} · ${cwr}</span><span>${num(v?.wins)}/${num(v?.n)} · ${vwr} · ${vci}</span><span class="muted">权重未更新 · 小样本检查点</span></div>`;
        }).join('');
        html += '</div>';
        html += `<div class="ra-gate-row"><span>改进判定</span><span class="muted">postTrainingComplete=${imp.status?.postTrainingComplete ? 'true' : 'false'} · postTrainingGames=${num(imp.status?.postTrainingGames)}；${esc(imp.note || '')}</span></div>`;
      }
      if (cur) {
        const rs = cur.rewardStats ?? {};
        html += `<div class="ra-gate-row"><span>课程控制器</span><span class="muted">阶段 ${esc(cur.activeStage || '—')} · episodes ${num(cur.episodes)} · 奖励 胜 ${num(rs.wins)} / 平 ${num(rs.draws)} / 负 ${num(rs.losses)} · bonusTotal ${num(rs.bonusTotal, 2)} · bcWeight ${cur.bc?.bcWeight ?? '—'} · maxTraj ${cur.bc?.maxTrajectoryRatio ?? '—'} · 采样/奖励/BC 已接通，未接进 V77 梯度步</span></div>`;
      }
      html += '</div>';
    }

    box.innerHTML = html;
  }

  function renderLivePolicy(data) {
    const st = data?.stats || null;
    const status = data?.status || null;
    const badge = lpBadge(status);
    $('lpBadge').textContent = badge.text;
    $('lpBadge').className = `badge ${badge.cls}`;
    renderV76(data?.v76 || null);
    renderL1Gates(data?.l1 || null, data?.training100m || null, data?.hpFidelity || null, data?.hpTraining || null, data?.openAi || null);
    renderV78(data);

    if (!st || (!st.games && !status)) {
      $('lpSummary').innerHTML = '<p class="muted">暂无在线策略训练数据（等待 policy-live 写入 events.jsonl / status.json）。</p>';
      $('lpEvents').innerHTML = '<p class="muted">暂无对局记录。</p>';
      $('lpAblation').innerHTML = '';
      renderLpGpu(data?.gpu || null);
      renderLpDual({ totalGames: 0 }, data?.reanalysis || null);
      renderLpReanalysis(data?.reanalysis || null);
      renderV76(data?.v76 || null);
      renderL1Gates(data?.l1 || null, data?.training100m || null, data?.hpFidelity || null, data?.hpTraining || null, data?.openAi || null);
      renderV78(data);
      drawLpCharts([]);
      return;
    }

    const chips = [
      lpChip('总对局', num(st.totalGames)),
      lpChip('吞吐', st.gamesPerSec == null ? '—' : `${fmt(st.gamesPerSec, 1)} g/s`),
      lpChip('更新耗时', st.updateMsAvg == null ? '—' : `${fmt(st.updateMsAvg, 1)} ms`),
      lpChip('滚动胜率', pct(st.rollingWinrate100)),
      lpChip('95% CI', st.ci95.lower == null ? '—' : `${fmt(st.ci95.lower)} – ${fmt(st.ci95.upper)}`),
      lpChip('策略熵', fmt(st.entropyAvg, 2)),
      lpChip('policy loss', fmt(st.policyLossAvg, 3)),
      lpChip('value loss', fmt(st.valueLossAvg, 3)),
      lpChip('评估分', fmt(st.lastEval, 2)),
      lpChip('Δ相对初始', fmtSign(st.evalDeltaBase)),
      lpChip('Δ上一代', fmtSign(st.evalDelta)),
      lpChip('权重', st.weightsVersion || '—'),
    ];
    $('lpSummary').innerHTML = chips.join('');

    const opps = Object.entries(st.opponents || {});
    if (opps.length) {
      const oppRows = opps.map(([k, v]) => `<span class="lp-opp">${esc(k)} · ${num(v)}</span>`).join('');
      $('lpSummary').insertAdjacentHTML('beforeend', `<div class="lp-opps"><span class="muted">对手分布：</span>${oppRows}</div>`);
    }
    const ups = st.recentUps || [], downs = st.recentDowns || [];
    if (ups.length || downs.length) {
      const u = ups.map((r) => `#${r.episode} ${esc(r.opponent)} ${fmtSign(r.delta)}`).join('；');
      const d = downs.map((r) => `#${r.episode} ${esc(r.opponent)} ${fmtSign(r.delta)}`).join('；');
      $('lpSummary').insertAdjacentHTML('beforeend', `<div class="lp-ud"><span class="ok">最近上升：${u || '—'}</span><span class="bad">最近回落：${d || '—'}</span></div>`);
    }

    drawLpCharts(data.events || []);
    renderLpEvents(data.events || [], st);
    renderLpAblation(data.ablation || null);
    renderLpGpu(data.gpu || null);
    renderLpDual(st, data.reanalysis || null);
    renderLpReanalysis(data.reanalysis || null);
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

  async function loadLivePolicy() {
    try {
      const res = await fetch('/api/live-policy?limit=100');
      const data = await res.json();
      renderLivePolicy(data);
    } catch { /* 轮询失败保留上次视图 */ }
  }

  function activate() {
    active = true;
    $('progressPane').hidden = false;
    loadProgress();
    loadLivePolicy();
    if (!timer) timer = setInterval(loadProgress, 8000);
    if (!lpTimer) lpTimer = setInterval(loadLivePolicy, 5000);
  }

  function deactivate() {
    active = false;
    $('progressPane').hidden = true;
    if (lpTimer) { clearInterval(lpTimer); lpTimer = null; }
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
      if (ev.type === 'live-policy' && active) renderLivePolicy(ev.data);
    };
    es.onerror = () => { /* 自动重连 */ };
  }

  bindTab();
  connectSSE();
  window.__kamidaiProgress = { activate, deactivate };
})();
