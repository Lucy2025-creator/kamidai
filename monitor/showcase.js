/* KAMIDAI v7.3 · 精选回放面板（纯静态，零外部依赖）
 * 数据通道：REST /api/showcase、/api/showcase/:id + SSE /events（type=showcase）
 * 隐私：服务端已按公开信息掩码；本面板只渲染公开信息，不展示对手真实手牌/牌库/奥秘身份。
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const state = {
    filters: { class: '', opponent: '', result: '', tag: '', search: '' },
    page: 1,
    pageSize: 12,
    total: 0,
    items: [],
    replay: null,
    index: 0,
    timer: null,
    speed: 1,
    activeTab: 'showcase',
  };

  // ---------- 工具 ----------
  const fmt = (n, d = 2) => (n == null || Number.isNaN(n) ? '-' : Number(n).toFixed(d));
  const pct = (n) => (n == null ? '-' : Math.round(n * 100) + '%');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sideLabel = (side) => (side === 'player' ? '我方' : '敌方');

  const KW_LABEL = {
    taunt: '嘲讽', divineShield: '圣盾', rush: '突袭', charge: '冲锋', stealth: '潜行',
    frozen: '冻结', windfury: '风怒', lifesteal: '吸血', rebirth: '复生', poisonous: '剧毒',
  };
  const kwList = (kw) => Array.isArray(kw) ? kw : (kw && typeof kw === 'object') ? Object.keys(kw).filter((k) => kw[k]) : [];
  const kwChips = (kw) => kwList(kw).map((k) => `<span class="kw">${esc(KW_LABEL[k] || k)}</span>`).join('');

  const TAG_LABEL = {
    'close-win': '险胜', comeback: '翻盘', 'long-game': '长局', 'high-confidence': '后验≥85%',
    'high-entropy': '高分歧', lethal: '斩杀线', 'secret-game': '奥秘博弈', otk: 'OTK',
  };

  function cardShort(c) {
    if (!c) return null;
    return {
      cardId: c.cardId, name: c.name || c.cardId, cost: c.cost ?? 0, type: c.type,
      atk: c.atk ?? 0, hp: c.hp ?? c.hp, maxHp: c.maxHp ?? c.hp, dur: c.dur ?? c.durability,
      kw: kwList(c.kw), race: c.race || null, text: c.text || '', art: c.art || null,
    };
  }

  // ---------- 棋盘渲染 ----------
  function renderHero(side, p) {
    const prefix = side === 'player' ? 'scPlayer' : 'scEnemy';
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

    const secEl = $(prefix + 'Secrets');
    const secCount = p.secretCount ?? (p.secrets || []).length;
    secEl.innerHTML = Array.from({ length: secCount }, () => '<span class="secret" title="奥秘（身份隐藏）">?</span>').join('');

    $(prefix + 'Counts').innerHTML =
      `<span>手牌 ${p.handCount ?? (p.hand || []).length}</span><span>牌库 ${p.deckCount ?? 0}</span><span>疲劳 ${p.fatigue || 0}</span>`;
  }

  function minionHtml(c, side) {
    const cc = cardShort(c);
    return `<div class="minion side-${side}" data-card='${esc(JSON.stringify(cc))}'>
      <img class="m-art" src="${cc.art || ''}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
      <div class="m-name">${esc(cc.name)}</div>
      <div class="m-kw">${kwChips(cc.kw)}</div>
      <div class="m-stat"><span class="m-atk">${cc.atk}</span><span class="m-hp">${cc.hp}/${cc.maxHp}</span></div>
    </div>`;
  }

  function handCardHtml(c) {
    const cc = cardShort(c);
    return `<div class="hand-card" data-card='${esc(JSON.stringify(cc))}'>
      <span class="h-cost">${cc.cost}</span>
      <img class="h-art" src="${cc.art || ''}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
      <span class="h-name">${esc(cc.name)}</span>
    </div>`;
  }

  function renderBoard(snap) {
    if (!snap || !snap.players) return;
    const P = snap.players.player, E = snap.players.enemy;
    renderHero('player', P);
    renderHero('enemy', E);
    $('scPlayerBoard').innerHTML = (P.board || []).map((c) => minionHtml(c, 'player')).join('');
    $('scEnemyBoard').innerHTML = (E.board || []).map((c) => minionHtml(c, 'enemy')).join('');
    $('scPlayerHand').innerHTML = (P.hand || []).map(handCardHtml).join('');

    const enemyHand = $('scEnemyHand');
    const enemyCount = E.handCount ?? (E.hand || []).length;
    enemyHand.classList.add('back');
    enemyHand.innerHTML = Array.from({ length: enemyCount }, () => '<div class="hand-card back"></div>').join('');

    $('scTurnBadge').textContent = `回合 ${snap.turn ?? '-'}`;
    $('scActiveBadge').textContent = `当前回合：${snap.active ? sideLabel(snap.active) : '-'}`;
  }

  // ---------- 决策 / 后验渲染 ----------
  function renderDecision(dec) {
    if (!dec) return;
    const summary = $('scDecisionSummary');
    const reason = dec.reason || (dec.lethal ? '存在本回合斩杀线，直接执行。' : '按当前胜率最高的动作执行。');
    const metaLine = [
      dec.winrate != null ? `模型胜率 ${pct(dec.winrate)}` : null,
      dec.depth != null ? `搜索深度 ${dec.depth}` : null,
      dec.width != null ? `候选宽度 ${dec.width}` : null,
      dec.rollouts != null ? `推演数 ${dec.rollouts}` : null,
      dec.elapsedMs != null ? `耗时 ${dec.elapsedMs}ms` : null,
      dec.weightsVersion ? `权重 ${dec.weightsVersion}` : null,
      dec.acting ? `行动方 ${sideLabel(dec.acting)}` : null,
      dec.lethal ? '斩杀线' : null,
      dec.desperation ? '孤注一掷' : null,
    ].filter(Boolean).join(' · ');
    summary.innerHTML = `
      <div class="chosen">${esc(dec.bestText || '结束回合')}</div>
      <div class="reason">${esc(reason)}</div>
      ${metaLine ? `<div class="reason">${esc(metaLine)}</div>` : ''}`;

    const cc = dec.chosen ? cardShort(dec.chosen.cardId ? { cardId: dec.chosen.cardId, name: dec.chosen.name } : null) : null;
    $('scChosenCard').innerHTML = cc ? handCardHtml(cc) : '';

    const tbl = $('scCandTable');
    const rows = (dec.candidates || []).map((c, i) => `
      <div class="cand-row ${i === 0 ? 'best' : ''}" title="评分 ${fmt(c.score)} · 胜率 ${pct(c.winrate)} · 推演 ${c.rollouts} · 深度 ${c.depth} · 耗时 ${c.elapsedMs}ms">
        <span class="c-text">${esc(c.name || '动作')}${c.target ? ` → ${esc(String(c.target))}` : ''}</span>
        <span class="num">${fmt(c.score)}</span>
        <span class="num">${pct(c.winrate)}</span>
        <span class="num">${c.rollouts}次·d${c.depth ?? '-'}</span>
        <span class="num stoch">${c.elapsedMs != null ? `${c.elapsedMs}ms` : '-'}</span>
      </div>`).join('');
    tbl.innerHTML = `<div class="cand-row head"><span>候选动作</span><span>评分</span><span>胜率</span><span>推演/深度</span><span>耗时</span></div>` +
      (rows || '<div class="cand-row muted"><span>当前策略未输出候选评分</span><span></span><span></span><span></span><span></span></div>');
  }

  function intelCardName(c) {
    if (!c) return '';
    if (typeof c === 'string') return c;
    return c.name || c.cardId || '';
  }

  function renderIntel(intel) {
    if (!intel) return;
    const box = $('scIntelBox');
    const topDecks = intel.topDecks || [];
    if (!topDecks.length) {
      box.innerHTML = `<p class="muted">${esc(intel.summary || '无已见牌信息。')}</p>`;
    } else {
      const rows = topDecks.slice(0, 6).map((d) => `
        <div class="intel-row">
          <span class="i-name">${esc(d.name || d.deckId || '-')}<em class="i-arche">${esc(d.archetype || '')}</em></span>
          <span class="intel-bar"><i style="width:${Math.max(2, (d.probability || 0) * 100)}%"></i></span>
          <span>${pct(d.probability)}</span>
        </div>`).join('');
      const threats = (intel.keyThreats || []).slice(0, 4).map((t) => esc(t.name || t.cardId || String(t))).join('、');
      box.innerHTML = `
        <div class="muted">${esc(intel.summary || '')}</div>
        ${rows}
        ${intel.unknownMass > 0.01 ? `<div class="muted">未匹配牌组概率质量：${pct(intel.unknownMass)}</div>` : ''}
        ${threats ? `<div class="intel-threats">关键威胁：${threats}</div>` : ''}`;
    }

    const conf = intel.confidence ?? 0;
    const badge = $('scConfBadge');
    badge.textContent = `置信 ${pct(conf)} · 熵 ${fmt(intel.entropy, 2)} bits${intel.threshold85 ? ' · ≥85% 触发' : ''}`;
    badge.classList.toggle('live', !!intel.threshold85);

    const full = $('scFullDeck');
    const pred = intel.fullDeckPrediction || [];
    if (!pred.length) {
      full.innerHTML = '<p class="muted">暂无预测。</p>';
    } else {
      full.innerHTML = pred.map((c) => {
        const name = intelCardName(c);
        const cost = c && typeof c === 'object' ? (c.cost ?? '') : '';
        return `<span class="sc-deck-chip">${cost != null && cost !== '' ? `<em>${cost}</em> ` : ''}${esc(name)}</span>`;
      }).join('');
    }
  }

  function drawWinrate(curve) {
    const canvas = $('scWinrateChart');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#3a3150'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(30, 10); ctx.lineTo(30, H - 24); ctx.lineTo(W - 10, H - 24); ctx.stroke();
    if (!curve.length) {
      ctx.fillStyle = '#9c93b5'; ctx.font = '12px sans-serif';
      ctx.fillText('暂无胜率曲线', 40, H / 2); return;
    }
    const x = (i) => 30 + (i / Math.max(1, curve.length - 1)) * (W - 40);
    const y = (v) => H - 24 - Math.max(0, Math.min(1, v)) * (H - 40);
    ctx.strokeStyle = '#5aa9e6'; ctx.lineWidth = 2; ctx.beginPath();
    curve.forEach((v, i) => { if (v.winrate == null) return; i ? ctx.lineTo(x(i), y(v.winrate)) : ctx.moveTo(x(i), y(v.winrate)); });
    ctx.stroke();
    ctx.fillStyle = '#5aa9e6';
    curve.forEach((v, i) => { if (v.winrate == null) return; ctx.beginPath(); ctx.arc(x(i), y(v.winrate), 2.5, 0, Math.PI * 2); ctx.fill(); });
  }

  // ---------- 精选列表 ----------
  function resultLabel(w) {
    return w === 'player' ? '我方胜' : w === 'enemy' ? '敌方胜' : w === 'draw' ? '平局' : '进行中';
  }

  function cardHtml(m) {
    const tags = (m.tags || []).map((t) => `<span class="kw sc-tag">${esc(TAG_LABEL[t] || t)}</span>`).join('');
    const time = m.endedAt || m.ts || '';
    return `<button type="button" class="sc-card" data-id="${esc(m.id)}">
      <div class="sc-card-head">
        <span class="sc-side">${esc(m.playerHero || m.playerDeck || '我方')}</span>
        <span class="sc-vs">vs</span>
        <span class="sc-side">${esc(m.enemyHero || m.enemyDeck || '敌方')}</span>
        <span class="badge sc-winner ${m.winner === 'player' ? 'live' : ''}">${resultLabel(m.winner)}</span>
      </div>
      <div class="sc-card-deck">${esc(m.playerDeck || '-')} · ${esc(m.enemyDeck || '-')}</div>
      <div class="sc-card-meta">
        <span>回合 ${m.turns ?? '-'}</span><span>步 ${m.steps ?? '-'}</span>
        <span>对手 ${esc(m.opponentType || '-')}</span>
        <span>${time ? esc(String(time).slice(11, 19)) : '-'}</span>
      </div>
      <div class="sc-card-tags">${tags}</div>
    </button>`;
  }

  async function loadList() {
    const q = new URLSearchParams();
    const f = state.filters;
    if (f.class) q.set('class', f.class);
    if (f.opponent) q.set('opponent', f.opponent);
    if (f.result) q.set('result', f.result);
    if (f.tag) q.set('tag', f.tag);
    if (f.search) q.set('hero', f.search);
    q.set('page', state.page);
    q.set('pageSize', state.pageSize);
    q.set('sort', 'score');
    try {
      const res = await fetch(`/api/showcase?${q.toString()}`);
      const data = await res.json();
      state.items = data.items || [];
      state.total = data.total || 0;
      const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
      if (state.page > pages) state.page = pages;
      $('scCount').textContent = `${state.total} 局 · 容量 1000`;
      $('scCards').innerHTML = state.items.length
        ? state.items.map(cardHtml).join('')
        : '<p class="muted">没有符合条件的精选对局。</p>';
      $('scPageLabel').textContent = `${state.page} / ${pages}`;
      $('scPrev').disabled = state.page <= 1;
      $('scNext').disabled = state.page >= pages;
    } catch {
      $('scCards').innerHTML = '<p class="muted">精选池暂不可用。</p>';
    }
  }

  // ---------- 回放 ----------
  async function openReplay(id) {
    stopReplay();
    try {
      const res = await fetch('/api/showcase/' + encodeURIComponent(id));
      if (!res.ok) throw new Error('replay ' + res.status);
      const data = await res.json();
      state.replay = { meta: data.meta, events: data.events || [] };
      state.index = 0;
      $('scSlider').max = Math.max(0, state.replay.events.length - 1);
      $('scSlider').value = 0;
      renderFrame();
      $('scReplay').hidden = false;
      document.querySelector('#showcasePane .sc-toolbar').hidden = true;
    } catch { state.replay = null; }
  }

  function renderFrame() {
    if (!state.replay) return;
    const evs = state.replay.events.slice(0, state.index + 1);
    let snap = null, dec = null, intel = null;
    const log = [];
    const curve = [];
    for (const ev of evs) {
      if (ev.kind === 'snapshot') { snap = ev.snapshot; }
      else if (ev.kind === 'decision') {
        dec = ev;
        if (ev.winrate != null) curve.push({ turn: ev.turn, winrate: ev.winrate });
        if (ev.acting) log.push({ side: ev.acting, text: ev.bestText || '行动' });
      } else if (ev.kind === 'intel') { intel = ev.intel; }
      else if (ev.kind === 'gameend') {
        log.push({ side: ev.winner === 'draw' ? 'player' : ev.winner, text: `对局结束：${ev.winner === 'draw' ? '平局' : sideLabel(ev.winner)}获胜（回合 ${ev.turn}）` });
      }
    }
    renderBoard(snap);
    renderDecision(dec);
    renderIntel(intel);
    drawWinrate(curve);
    $('scActionLog').innerHTML = log.map((l) =>
      `<div class="log-line"><span class="log-side-${l.side === 'player' ? 'player' : 'enemy'}">${sideLabel(l.side)}</span>：${esc(l.text)}</div>`
    ).join('');
    $('scReplayPos').textContent = `${state.index + 1} / ${state.replay.events.length}`;
    $('scSlider').value = state.index;

    const m = state.replay.meta || {};
    $('scReplayTitle').textContent = `${m.playerHero || m.playerDeck || '我方'} vs ${m.enemyHero || m.enemyDeck || '敌方'}`;
    $('scReplayMeta').textContent = `${resultLabel(m.winner)} · 回合 ${m.turns ?? '-'} · 步 ${m.steps ?? '-'} · 对手 ${m.opponentType || '-'} · seed ${m.seed ?? '-'}`;
  }

  function stepReplay(dir) {
    if (!state.replay) return;
    state.index = Math.max(0, Math.min(state.replay.events.length - 1, state.index + dir));
    renderFrame();
  }

  function stopReplay() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    $('scBtnPlay').textContent = '自动播放';
  }

  function toggleReplayPlay() {
    if (!state.replay) return;
    if (state.timer) { stopReplay(); return; }
    $('scBtnPlay').textContent = '暂停';
    const interval = 600 / state.speed;
    state.timer = setInterval(() => {
      if (state.index >= state.replay.events.length - 1) { stopReplay(); return; }
      stepReplay(1);
    }, interval);
  }

  function backToList() {
    stopReplay();
    state.replay = null;
    $('scReplay').hidden = true;
    document.querySelector('#showcasePane .sc-toolbar').hidden = false;
    loadList();
  }

  // ---------- 页签切换 ----------
  function switchTab(tab) {
    state.activeTab = tab;
    ['showcase', 'progress', 'live'].forEach((t) => {
      $(`tab${t[0].toUpperCase()}${t.slice(1)}`).classList.toggle('active', t === tab);
      $(`tab${t[0].toUpperCase()}${t.slice(1)}`).setAttribute('aria-selected', String(t === tab));
    });
    $('showcasePane').hidden = tab !== 'showcase';
    $('livePane').hidden = tab !== 'live';
    if (tab === 'showcase') loadList();
    if (window.__kamidaiProgress) {
      if (tab === 'progress') window.__kamidaiProgress.activate(); else window.__kamidaiProgress.deactivate();
    }
  }

  // ---------- 事件绑定 ----------
  $('tabShowcase').addEventListener('click', () => switchTab('showcase'));
  $('tabLive').addEventListener('click', () => switchTab('live'));
  document.addEventListener('kamidai:switch', (e) => switchTab(e.detail));

  $('scReload').addEventListener('click', loadList);
  $('scPrev').addEventListener('click', () => { state.page = Math.max(1, state.page - 1); loadList(); });
  $('scNext').addEventListener('click', () => { state.page += 1; loadList(); });
  $('scCards').addEventListener('click', (e) => {
    const card = e.target.closest('[data-id]');
    if (card) openReplay(card.dataset.id);
  });
  $('scBack').addEventListener('click', backToList);

  $('scBtnPrev').addEventListener('click', () => stepReplay(-1));
  $('scBtnNext').addEventListener('click', () => stepReplay(1));
  $('scBtnPlay').addEventListener('click', toggleReplayPlay);
  $('scSpeed').addEventListener('change', (e) => {
    state.speed = Number(e.target.value) || 1;
    if (state.timer) { stopReplay(); toggleReplayPlay(); }
  });
  $('scSlider').addEventListener('input', (e) => {
    state.index = Number(e.target.value); renderFrame();
  });

  const bindFilter = (id, key) => $(id).addEventListener('change', () => { state.filters[key] = $(id).value; state.page = 1; loadList(); });
  bindFilter('scFClass', 'class');
  bindFilter('scFOpp', 'opponent');
  bindFilter('scFResult', 'result');
  bindFilter('scFTag', 'tag');
  $('scSearch').addEventListener('input', () => { state.filters.search = $('scSearch').value.trim(); state.page = 1; loadList(); });

  // SSE：新入池对局刷新列表（仅在精选页）
  function connectSSE() {
    const es = new EventSource('/events');
    es.onmessage = (msg) => {
      let ev;
      try { ev = JSON.parse(msg.data); } catch { return; }
      if (ev.type === 'showcase' && state.activeTab === 'showcase') loadList();
    };
    es.onerror = () => { /* 浏览器自动重连 */ };
  }

  // ---------- 启动 ----------
  loadList();
  connectSSE();
})();
