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
        dec.worldSamples != null ? `多世界 ${dec.worldSamples}` : null,
        dec.policyTarget ? `策略目标 ${dec.policyTarget}` : null,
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
      const rows = (dec.candidates || []).map((c, i) => {
        const infer = c.rollouts != null ? `${c.rollouts}次` : (c.visits != null ? `${c.visits}访问` : '-');
        const extra = [
          c.depth != null ? `d${c.depth}` : null,
          c.visitProb != null ? pct(c.visitProb) : null,
          c.visitShare != null ? pct(c.visitShare) : null,
        ].filter(Boolean).join('·');
        return `
        <div class="cand-row ${i === 0 ? 'best' : ''}" title="评分 ${fmt(c.score ?? c.value)} · 胜率 ${pct(c.winrate ?? c.stat)} · 访问 ${c.visits ?? '-'} · 策略分布 ${pct(c.visitProb ?? c.visitShare)} · 深度 ${c.depth ?? dec.depth ?? '-'} · 耗时 ${c.elapsedMs ?? '-'}ms">
          <span class="c-text">${escapeHtml(c.text || '动作')}${c.target ? ` → ${escapeHtml(String(c.target))}` : ''}</span>
          <span class="num">${fmt(c.score ?? c.value)}</span>
          <span class="num">${pct(c.winrate ?? c.stat)}</span>
          <span class="num">${infer}${extra ? `·${extra}` : ''}</span>
          <span class="num stoch">${c.elapsedMs != null ? `${c.elapsedMs}ms` : '-'}</span>
        </div>`; }).join('');
      tbl.innerHTML = `<div class="cand-row head"><span>候选动作</span><span>评分</span><span>胜率</span><span>推演/深度</span><span>耗时</span></div>` +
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

  function fmtDuration(sec) {
    if (sec == null || !isFinite(sec)) return '-';
    const s = Math.max(0, Math.round(sec));
    if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    return `${(s / 86400).toFixed(2)}d`;
  }

  function renderV71Extras(status) {
    const wrap = $('solo100mCard');
    if (!wrap) return;
    const solo = status?.solostoneV71?.status || status?.solostoneV71?.ledger || {};
    const led = status?.solostoneV71?.ledger || {};
    const total = solo.totalGames ?? solo.cumGames ?? led.totalGames ?? null;
    const target = solo.targetGames ?? led.targetGames ?? 100000000;
    const historical = solo.historicalGames ?? led.historicalGames ?? 32000;
    const newGames = solo.cumGames ?? solo.newGames ?? led.newGames ?? (total != null ? total - historical : null);
    const gps = solo.rollingGamesPerSec ?? solo.gamesPerSec ?? null;
    const eta = solo.etaSec ?? (total != null && gps ? (target - total) / gps : null);
    const progress = total != null ? Math.min(100, (total / target) * 100) : 0;
    const bar = $('solo100mBar');
    if (bar) bar.style.width = `${Math.max(0.2, progress)}%`;
    $('solo100mBadge').textContent = solo.running ? `运行中 · ${fmt(gps, 1)} 局/秒` : (solo.running === false ? '已停止' : '--');
    const dec = solo.decisionSamples ?? led.decisionSamples ?? null;
    const pos = solo.positionSamples ?? led.positionSamples ?? null;
    const ck = solo.checkpoint || led.checkpoint || {};
    const progressStr = progress < 0.01 ? progress.toFixed(4) : progress.toFixed(2);
    $('solo100mStats').innerHTML = `
      <b>${total != null ? Number(total).toLocaleString() : '-'}</b> / ${Number(target).toLocaleString()} 局（${progressStr}%）
      · 历史 <b>${Number(historical).toLocaleString()}</b> · 本轮 <b>${newGames != null ? Number(newGames).toLocaleString() : '-'}</b>
      · 进程 <b>${solo.processes ?? '-'}×${solo.workers ?? '-'}</b> 线程
      · 滚动 <b>${gps != null ? fmt(gps, 1) : '-'}</b> 局/秒
      · ETA <b>${fmtDuration(eta)}</b><br>
      决策样本 <b>${dec != null ? Number(dec).toLocaleString() : '-'}</b>
      · 局面样本 <b>${pos != null ? Number(pos).toLocaleString() : '-'}</b>
      · checkpoint nextSeed <b>${ck.nextSeed ?? '-'}</b>
      · 失败 <b>${solo.failures ?? led.failures ?? 0}</b>
      · 更新 ${solo.updatedAt ? escapeHtml(String(solo.updatedAt).slice(11, 19)) : '-'}`;

    const oppBox = $('openOppTable');
    if (oppBox) {
      const m = status?.openOpponents?.matchups || [];
      if (!m.length) {
        oppBox.innerHTML = '<span class="muted">暂无评测</span>';
      } else {
        const rows = m.map((x) => {
          const lower = x.ci95?.lower ?? x.ci?.lower;
          const upper = x.ci95?.upper ?? x.ci?.upper;
          const ok = x.games >= 1000 && lower > 0.5 && x.winrate > 0.5;
          const enough = x.games >= 1000;
          const verdict = ok ? '<span class="ok">PASS</span>' : (enough ? '<span class="bad">FAIL</span>' : '<span class="bad">样本&lt;1000</span>');
          return `<div class="mini-row"><span>${escapeHtml(x.opponent || x.name || '-')}${x.ourPolicy ? ` <em class="muted">(${escapeHtml(x.ourPolicy)})</em>` : ''}</span><span>${x.games ?? '-'}</span><span>${pct(x.winrate)}</span><span>${lower != null ? pct(lower) : '-'}–${upper != null ? pct(upper) : '-'}</span><span>${verdict}</span></div>`;
        }).join('');
        oppBox.innerHTML = `<div class="mini-row head"><span>对手</span><span>局数</span><span>胜率</span><span>95% CI</span><span>判定</span></div>${rows}`;
      }
    }

    const deckBox = $('deckIntelStats');
    if (deckBox) {
      const cand = status?.v71Eval?.candidate;
      const deck = status?.deckEval;
      const parts = [];
      if (Array.isArray(cand?.results)) {
        parts.push(`<div class="mini-kv"><span>候选评测（JS 引擎）</span>${cand.results.map((r) => `<span>${escapeHtml(r.name)} <b>${pct(r.winrate)}</b></span>`).join('')}<span>门禁 <b>${cand.gate?.replace ? 'PASS' : 'FAIL'}</b></span></div>`);
      }
      if (deck) {
        const metric = (split, n, key) => deck?.[split]?.[`N=${n}`]?.[key]?.new ?? deck?.[split]?.[String(n)]?.[key]?.new;
        const library5Top1 = metric('library', 5, 'top1');
        const library5Top5 = metric('library', 5, 'top5');
        const library12PredRecall = metric('library', 12, 'predRecall') ?? metric('library', 12, 'recall');
        const library12PredJaccard = metric('library', 12, 'predJaccard') ?? metric('library', 12, 'jaccard');
        const ood12PredRecall = metric('ood', 12, 'predRecall') ?? metric('ood', 12, 'recall');
        const ood12PredJaccard = metric('ood', 12, 'predJaccard') ?? metric('ood', 12, 'jaccard');
        const customMs = deck.customDeck?.timingMs?.median ?? deck.customDeck?.medianMs ?? deck.customDeck?.timing?.median ?? null;
        const s = [];
        if (library5Top1 != null) s.push(`库内N5 Top-1 <b>${pct(library5Top1)}</b>`);
        if (library5Top5 != null) s.push(`Top-5 <b>${pct(library5Top5)}</b>`);
        if (library12PredRecall != null) s.push(`30张 recall(12) <b>${pct(library12PredRecall)}</b>`);
        if (library12PredJaccard != null) s.push(`Jaccard <b>${pct(library12PredJaccard)}</b>`);
        if (ood12PredRecall != null) s.push(`OOD 30张 recall(12) <b>${pct(ood12PredRecall)}</b>`);
        if (ood12PredJaccard != null) s.push(`OOD Jaccard(12) <b>${pct(ood12PredJaccard)}</b>`);
        if (customMs != null) s.push(`自定义分析中位 <b>${fmt(customMs, 2)} ms</b>`);
        if (deck.counts?.scored) s.push(`truth样本 <b>${Number(deck.counts.scored).toLocaleString()}</b>`);
        if (deck.counts?.library != null) s.push(`库内/库外 <b>${deck.counts.library}/${Number(deck.counts.ood).toLocaleString()}</b>`);
        parts.push(`<div class="mini-kv"><span>卡组理解力</span>${s.length ? s.join('') : '<span class="muted">无摘要字段，详见 training/v71/deck/eval.json</span>'}</div>`);
      }
      deckBox.innerHTML = parts.length ? parts.join('<br>') : '<span class="muted">暂无评测</span>';
    }
  }

  // ---------- 渲染：监控指标 ----------
  function renderMetrics(status, live) {
    const metrics = [];
    const rl = status?.rl || {};
    const v71 = status?.v71 || {};
    const report = status?.report || {};
    const ss = status?.solostone || {};
    const w = live?.weights || v71?.weights || status?.weights || {};
    const liveSource = live?.source || status?.source || '';
    const tr = live?.training || {};
    const isV71 = liveSource === 'v71-train' || liveSource === 'v71'
      || (!!live && tr && Object.keys(tr).length > 0)
      || (!live && v71 && (v71.cumGames != null || v71.iteration != null));
    const data = isV71 ? { ...v71, ...(live || {}) } : {};

    const liveGames = (isV71 ? (data.cumGames ?? data.games ?? v71.cumGames) : null)
      ?? live?.games ?? rl.cumGames ?? report.rlGames ?? 0;
    const liveSamples = (isV71 ? (data.cumSamples ?? data.samples ?? v71.cumSamples) : null)
      ?? live?.samples ?? rl.cumSamples ?? report.rlSamplesGenerated ?? 0;
    const iter = (isV71 ? (data.iteration ?? data.iterations ?? v71.iteration) : null)
      ?? live?.iterations ?? live?.iteration ?? rl.iterations ?? report.rlIterations ?? '-';
    const sourceLabel = liveSource || (isV71 ? 'v71-train' : '未知来源');

    metrics.push({ label: '数据来源', value: sourceLabel, foot: isV71 ? 'v7.1 多世界搜索对抗训练' : 'SoloStone 对局 / 自对弈' });
    metrics.push({ label: '已跑局数', value: Number(liveGames).toLocaleString(), foot: isV71 ? `候选 ${data.candidate || tr.candidate || 'v7.1'}` : (live?.gameIndex != null ? `当前第 ${live.gameIndex + 1} 局` : '累计对局') });
    metrics.push({ label: '累计决策样本', value: Number(liveSamples).toLocaleString(), foot: isV71 ? `本步决策 ${data.decisions ?? '-'} 条` : (live?.decisions != null ? `本局 ${live.decisions} 步` : '局面/决策样本') });
    metrics.push({ label: '迭代 / 世代', value: String(iter), foot: '训练轮次' });
    metrics.push({ label: '决策 / 秒', value: data.decisionsPerSec != null ? fmt(data.decisionsPerSec, 2) : (live?.decisionsPerSec != null ? fmt(live.decisionsPerSec, 2) : (live?.gamesPerSec != null ? fmt(live.gamesPerSec, 2) : '-')), foot: isV71 ? `局/秒 ${fmt(data.gamesPerSec ?? tr.gamesPerSec, 2)}` : '实时吞吐' });

    const lastHist = (rl.history || []).slice(-1)[0] || {};
    let liveWin;
    if (isV71) {
      liveWin = { label: '胜率 vs 快速启发式', value: pct(data.winrate ?? data.winrateVsQuick ?? tr.winrateVsQuick), foot: `vsPrev ${pct(data.winrateVsPrev ?? tr.winrateVsPrev)} · 混合对手` };
    } else if (live?.source === 'solostone' && live?.winrate != null) {
      liveWin = { label: '我方对局胜率', value: pct(live.winrate), foot: `我方 ${live.playerWins ?? 0} 胜 · 敌方 ${live.enemyWins ?? 0} 胜` };
    } else {
      liveWin = { label: '胜率 vs 启发式', value: pct(lastHist.winrateVsQuick ?? report.finalWinrateVsQuick), foot: '快速策略基线' };
    }
    metrics.push(liveWin);
    if (live?.source === 'solostone' && !isV71) {
      metrics.push({ label: '当前牌组', value: live.playerDeck && live.enemyDeck ? `${live.playerDeck} vs ${live.enemyDeck}` : '-', foot: `seed ${live.seed ?? '-'} · ${live.winner ? (live.winner === 'player' ? '我方胜' : live.winner === 'enemy' ? '敌方胜' : '平局') : '进行中'}` });
    }
    if (isV71) {
      metrics.push({ label: '胜率 vs 上一代', value: pct(data.winrateVsPrev ?? tr.winrateVsPrev), foot: '上一代自对弈/部署权重' });
      metrics.push({ label: '平均回报', value: fmt(data.avgReturn ?? tr.avgReturn), foot: '终局 / 势能价值目标' });
      metrics.push({ label: '价值 logloss', value: fmt(data.valueLogloss ?? data.loss ?? tr.valueLogloss, 4), foot: '价值头拟合' });
      metrics.push({ label: '策略 loss', value: fmt(data.policyLoss ?? tr.policyLoss, 4), foot: 'search visit 分布目标' });
      const mix = data.opponentMix || tr.opponentMix;
      const mixStr = mix && typeof mix === 'object'
        ? Object.entries(mix).map(([k, val]) => `${k} ${typeof val === 'number' && val <= 1 ? Math.round(val * 100) + '%' : val}`).join(' · ')
        : '-';
      metrics.push({ label: '对手池混合', value: mixStr, foot: 'self / random / greedy / score / mcts' });
      const depth = data.depth ?? tr.depth;
      const width = data.width ?? tr.width;
      const worlds = data.worlds ?? tr.worlds ?? data.worldSamples ?? tr.worldSamples;
      const lambda = data.lambda ?? tr.lambda;
      metrics.push({ label: '搜索配置', value: `深度 ${depth ?? '-'} · 宽度 ${width ?? '-'}`, foot: `多世界 ${worlds ?? '-'} · λ ${lambda ?? '-'}` });
      metrics.push({ label: '权重版本', value: w?.version || tr.weightsVersion || '-', foot: w?.trainedAt ? `${String(w.trainedAt).slice(0, 10)} · 未见牌组胜率 ${pct(w.unseenWinrate)}` : '候选 / 部署权重' });
    } else {
      metrics.push({ label: '胜率 vs 上一代', value: pct(lastHist.winrateVsPrev ?? report.finalWinrateVsPrev), foot: '前一代模型' });
      metrics.push({ label: '平均回报', value: fmt(live?.reward ?? lastHist.avgReturn ?? report.finalAvgReturn), foot: 'reward 均值' });
      metrics.push({ label: '价值 logloss', value: fmt(live?.loss ?? lastHist.valueLoglossAfter ?? report.finalValueLogloss, 4), foot: '拟合损失' });
      metrics.push({ label: 'SoloStone 对局', value: Number(ss.games ?? report.soloStoneGames ?? 0).toLocaleString(), foot: ss.decisionSamples ? `决策样本 ${Number(ss.decisionSamples).toLocaleString()}` : '真实对战闭环' });
    }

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
    srcBadge.textContent = `来源：${sourceLabel === 'solostone' ? 'SoloStone 对局' : sourceLabel === 'kamidai-engine' ? 'KAMIDAI 自对弈' : (sourceLabel === 'v71-train' || sourceLabel === 'v71') ? 'v7.1 训练流' : sourceLabel}`;
    $('metricsBadge').textContent = isV71 ? `迭代 ${iter}` : (live?.games != null ? `对局 ${live.games}` : '--');

    const rawHist = Array.isArray(data.history) && data.history.length
      ? data.history
      : (isV71 && Array.isArray(v71.history) && v71.history.length ? v71.history : (rl.history || []));
    const hist = rawHist.map((h) => ({
      ...h,
      winrateVsQuick: h.winrateVsQuick ?? h.vsQuick?.winrate ?? null,
      winrateVsPrev: h.winrateVsPrev ?? h.vsPrev?.winrate ?? null,
      valueLoglossAfter: h.valueLoglossAfter ?? h.valueLogloss ?? null,
    }));
    drawCharts(hist);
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
    if (ev.metrics) { state.liveMetrics = ev.metrics; renderMetrics(state.status, state.liveMetrics); }
  }

  async function loadStatus() {
    try {
      const res = await fetch('/api/status');
      state.status = await res.json();
      renderMetrics(state.status, state.liveMetrics);
      renderV71Extras(state.status);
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
