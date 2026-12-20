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

    // HP 保真等级（replay 一致率）
    html += '<div class="ra-gate"><div class="ra-gate-head">HP 保真等级 / 重放一致率</div>';
    if (!hpFid?.available) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(hpFid?.source || 'training/v77/hp-fidelity/summary.json')}</span></div>`;
    } else {
      const rc = hpFid.replayConsistency == null ? '—' : pct(hpFid.replayConsistency);
      html += `<div class="ra-gate-row"><span>等级</span><span>${esc(hpFid.grade || '—')}</span></div>` +
        `<div class="ra-gate-row"><span>重放一致率</span><span>${rc}</span></div>` +
        `<div class="ra-gate-row"><span>夹具 / 失败</span><span>${num(hpFid.fixtures)} / ${num(hpFid.failures)}</span></div>` +
        `<div class="ra-gate-row"><span>更新</span><span class="muted">${esc(hpFid.updatedAt || '—')}</span></div>`;
    }
    html += '</div>';

    // HP 训练：轨迹数 / 弱项牌组 / 最新对 HP 胜率 CI
    html += '<div class="ra-gate"><div class="ra-gate-head">HP 训练（轨迹 · 弱项牌组 · 对 HP 胜率）</div>';
    if (!hpTrain?.available) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(hpTrain?.source || 'training/v77/hp-train/summary.json')}</span></div>`;
    } else {
      html += `<div class="ra-gate-row"><span>轨迹数</span><span>${num(hpTrain.trajectories)}</span></div>`;
      if (hpTrain.weakDecks?.length) {
        html += '<div class="ra-gate-row"><span>弱项牌组</span><span>' + hpTrain.weakDecks.map((d) => `${esc(d.id || '—')} ${d.winrate == null ? '—' : pct(d.winrate)} (${num(d.games)} 局)`).join('；') + '</span></div>';
      }
      const lh = hpTrain.latestVsHp;
      if (lh) {
        const wr = lh.winrate == null ? '—' : pct(lh.winrate);
        const ci = lh.wilson95?.lower == null ? '—' : `${fmt(lh.wilson95.lower)}–${fmt(lh.wilson95.upper)}`;
        html += `<div class="ra-gate-row"><span>最新对 HP</span><span>${wr} · CI ${ci}</span></div>`;
      }
    }
    html += '</div>';

    // 开源 AI 对战胜率 / CI / elo
    html += '<div class="ra-gate"><div class="ra-gate-head">开源 AI 对战胜率（Wilson 95% CI / Elo）</div>';
    if (!openAi?.available || !openAi.opponents?.length) {
      html += `<div class="ra-gate-row"><span>未产出（not-available）</span><span class="muted">${esc(openAi?.source || 'training/v77/open-eval/summary.json')}</span></div>`;
    } else {
      html += openAi.opponents.map((o) => {
        const wr = o.winrate == null ? '—' : pct(o.winrate);
        const ci = o.wilsonCI?.lower == null ? '—' : `${fmt(o.wilsonCI.lower)}–${fmt(o.wilsonCI.upper)}`;
        const elo = o.elo == null ? '—' : fmt(o.elo, 1);
        return `<div class="ra-gate-row"><span>${esc(o.id || '—')}</span><span>${num(o.wins)}/${num(o.games)} · ${wr} · CI ${ci}</span><span class="muted">Elo ${elo}</span></div>`;
      }).join('');
    }
    html += '</div>';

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

    if (!st || (!st.games && !status)) {
      $('lpSummary').innerHTML = '<p class="muted">暂无在线策略训练数据（等待 policy-live 写入 events.jsonl / status.json）。</p>';
      $('lpEvents').innerHTML = '<p class="muted">暂无对局记录。</p>';
      $('lpAblation').innerHTML = '';
      renderLpGpu(data?.gpu || null);
      renderLpDual({ totalGames: 0 }, data?.reanalysis || null);
      renderLpReanalysis(data?.reanalysis || null);
      renderV76(data?.v76 || null);
      renderL1Gates(data?.l1 || null, data?.training100m || null, data?.hpFidelity || null, data?.hpTraining || null, data?.openAi || null);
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
