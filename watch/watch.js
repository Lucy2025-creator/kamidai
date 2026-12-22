(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const HERO_CN = {
    MAGE: '法师', WARRIOR: '战士', PRIEST: '牧师', PALADIN: '圣骑士', HUNTER: '猎人',
    ROGUE: '潜行者', DRUID: '德鲁伊', WARLOCK: '术士', SHAMAN: '萨满祭司',
    DEMONHUNTER: '恶魔猎手', DEATHKNIGHT: '死亡骑士', UNKNOWN: '未知职业',
  };
  const KW_CN = {
    taunt: '嘲讽', divineShield: '圣盾', rush: '突袭', charge: '冲锋', stealth: '潜行',
    frozen: '冻结', windfury: '风怒', lifesteal: '吸血', poisonous: '剧毒', reborn: '复生',
    spellDamage: '法伤', battlecry: '战吼', deathrattle: '亡语', discover: '发现', tradeable: '可交易',
  };

  const S = {
    status: null, snapshot: null, decision: null, log: [],
    cachedPlayerHand: null, prevBoardSigs: { player: [], enemy: [] },
    lastGame: null, steps: 0, connected: false,
    cards: new Map(), popKey: null,
  };

  // ---------- 工具 ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function safeClass(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, ''); }
  function heroClassCn(heroId) {
    const key = String(heroId || '').toUpperCase().replace(/[^A-Z]/g, '');
    return HERO_CN[key] || String(heroId || '未知职业');
  }
  function deckLabel(id) {
    const map = {
      mage: '法师 · 经典', 'mage-frost': '冰法', warrior: '战士 · 经典', 'warrior-control': '防战',
      priest: '牧师 · 经典', 'priest-combo': '连击牧', paladin: '圣骑士 · 经典', 'paladin-control': '奶骑',
      'starter_demonhunter': '恶魔猎手 · 起始', 'hist_053': '历史牌组 053',
    };
    return map[id] || id || '随机牌组';
  }
  function artOf(card) {
    if (!card) return '';
    if (card.art && String(card.art).startsWith('/')) return card.art;
    if (card.cardId) return `/v5/cardart-hd/${card.cardId}.webp`;
    return '';
  }
  function rememberCard(card, extra = {}) {
    if (!card) return null;
    const key = card.cardId || card.name || 'unknown';
    S.cards.set(key, { ...card, ...extra });
    if (card.cardId) S.cards.set(card.cardId, { ...card, ...extra });
    return key;
  }
  function setArtBackground(node, art) {
    if (!node) return;
    if (art) {
      node.style.backgroundImage = `url("${art}")`;
    } else {
      node.style.backgroundImage = '';
    }
  }

  // ---------- 顶栏 / 状态 ----------
  function applyStatus(st) {
    if (!st) return;
    S.status = st;
    const scores = st.scores || { player: 0, enemy: 0, draw: 0 };
    $('scorePlayer').textContent = scores.player ?? 0;
    $('scoreEnemy').textContent = scores.enemy ?? 0;
    $('sessionGames').textContent = (scores.player || 0) + (scores.enemy || 0) + (scores.draw || 0);
    if (st.gameIndex) $('gameIndex').textContent = st.gameIndex;
    if (st.control) {
      const paused = !!st.control.paused;
      $('btnToggle').textContent = paused ? '继续' : '暂停';
      $('pausedMask').hidden = !(paused && st.phase === 'playing');
      document.querySelectorAll('.ctrl.speed').forEach((b) => {
        b.classList.toggle('active', Math.abs(Number(b.dataset.speed) - Number(st.control.speed)) < 0.01);
      });
    }
    if (st.weights) {
      $('weightsChip').textContent = `${st.weights.label || 'V78 最强权重'}`;
      $('decisionWeights').textContent = st.weights.file || 'weights-v78-full-best.pt';
    }
    if (st.phase === 'error') {
      $('liveText').textContent = '异常';
    } else if (S.connected) {
      $('liveText').textContent = st.phase === 'intermission' ? '局间休息' : (st.control?.paused ? '已暂停' : '实时');
    }
  }

  function setConnected(ok) {
    S.connected = ok;
    const dot = $('liveDot');
    dot.classList.toggle('on', ok);
    dot.classList.toggle('err', !ok);
    if (!ok) $('liveText').textContent = '重连中…';
    else applyStatus(S.status);
  }

  // ---------- 棋盘渲染 ----------
  function renderSideStatic(side) {
    const snap = S.snapshot;
    const p = snap?.players?.[side] || {};
    const prefix = side === 'player' ? 'player' : 'enemy';
    const heroId = p.heroId || p.heroClass || 'unknown';
    const heroClassKey = String(heroId).toUpperCase().replace(/[^A-Z]/g, '');
    const img = $(`${prefix}HeroImg`);
    const url = `/v5/hero_${safeClass(heroId)}.jpg`;
    if (img.dataset.src !== url) {
      img.dataset.src = url;
      img.onerror = () => { img.style.display = 'none'; };
      img.onload = () => { img.style.display = 'block'; };
      img.src = url;
    }
    $(`${prefix}Class`).textContent = `${side === 'player' ? '蓝方' : '红方'} · ${heroClassCn(heroClassKey)}`;
    const deck = snap?.decks?.[side] || snap?.[side === 'player' ? 'playerDeck' : 'enemyDeck'] || '';
    $(`${prefix}Deck`).textContent = deck ? deckLabel(deck) : (p.heroName || 'AI 牌组');

    const hp = Number(p.hp ?? 0);
    const hpNode = $(`${prefix}Hp`);
    hpNode.innerHTML = `<i>♥</i> ${hp}`;
    hpNode.classList.toggle('low', hp > 0 && hp <= 10);
    const armor = Number(p.armor || 0);
    const armorNode = $(`${prefix}Armor`);
    armorNode.hidden = armor <= 0;
    armorNode.textContent = `🛡 ${armor}`;

    $(`${prefix}Mana`).textContent = `${p.mana ?? 0} / ${p.maxMana ?? 0}`;
    const weaponNode = $(`${prefix}Weapon`);
    if (p.weapon) {
      weaponNode.hidden = false;
      weaponNode.textContent = `${p.weapon.name || '武器'} ${p.weapon.atk ?? 0}/${p.weapon.dur ?? 0}`;
    } else {
      weaponNode.hidden = true;
    }

    $(`${prefix}HandCount`).textContent = p.handCount ?? (p.hand ? p.hand.length : 0) ?? 0;
    $(`${prefix}DeckCount`).textContent = p.deckCount ?? 0;
    const sec = Number(p.secretCount || 0);
    $(`${prefix}SecretPill`).hidden = sec <= 0;
    $(`${prefix}SecretCount`).textContent = sec;

    if (side === 'enemy') {
      const backs = $('enemyHandBacks');
      backs.innerHTML = '';
      const n = Math.min(14, Number(p.handCount ?? (p.hand || []).length ?? 0));
      for (let i = 0; i < n; i++) backs.appendChild(el('span', 'card-back'));
      if ((p.handCount || 0) > 14) backs.appendChild(el('span', 'pill', `+${(p.handCount || 0) - 14}`));
    }
  }

  function keywordList(m) {
    const out = [];
    const flags = ['taunt', 'divineShield', 'rush', 'charge', 'stealth', 'frozen', 'windfury', 'lifesteal'];
    for (const f of flags) if (m[f]) out.push(KW_CN[f] || f);
    if (Array.isArray(m.kw)) {
      for (const k of m.kw) {
        const lk = String(k).toLowerCase();
        const cn = KW_CN[k] || KW_CN[lk];
        if (cn && !out.includes(cn)) out.push(cn);
      }
    }
    return out;
  }

  function renderMinion(m, side) {
    const card = {
      cardId: m.cardId, name: m.name, cost: m.cost, type: m.type, atk: m.atk, hp: m.hp,
      kw: keywordList(m), text: m.text || '', art: artOf(m),
    };
    const key = rememberCard(card, { stats: `${m.atk ?? 0}/${m.hp ?? 0}` });
    const node = el('div', `minion side-${side}`);
    if (m.taunt) node.classList.add('taunt');
    if (m.frozen) node.classList.add('frozen');
    if (m.stealth) node.classList.add('stealth');
    node.dataset.cardKey = key || '';

    const art = el('div', 'm-art');
    setArtBackground(art, card.art);
    const name = el('div', 'm-name', card.name || '未知随从');
    const kws = keywordList(m);
    const kw = el('div', 'm-kw', kws.join(' · '));
    const atk = el('div', 'stat atk', m.atk ?? 0);
    const hp = el('div', 'stat hp', m.hp ?? 0);
    if (m.maxHp && m.hp < m.maxHp) hp.classList.add('damaged');
    if (m.maxHp && m.hp > m.maxHp) hp.classList.add('buffed');
    node.append(art, name, kw, atk, hp);
    return { node, sig: `${m.cardId || m.name}|${m.atk ?? 0}|${m.hp ?? 0}|${m.taunt ? 1 : 0}` };
  }

  function renderBoard(side) {
    const snap = S.snapshot;
    const p = snap?.players?.[side] || {};
    const wrap = $(side === 'player' ? 'playerBoard' : 'enemyBoard');
    const list = p.board || [];
    wrap.innerHTML = '';
    if (!list.length) {
      wrap.appendChild(el('div', 'empty-tip', side === 'player' ? '蓝方场面暂无随从' : '红方场面暂无随从'));
      S.prevBoardSigs[side] = [];
      return;
    }
    const prev = S.prevBoardSigs[side] || [];
    const prevCount = new Map();
    for (const s of prev) prevCount.set(s, (prevCount.get(s) || 0) + 1);
    const newSigs = [];
    for (const m of list) {
      const { node, sig } = renderMinion(m, side);
      const remain = prevCount.get(sig) || 0;
      if (remain > 0) prevCount.set(sig, remain - 1);
      else if (prev.length) node.classList.add('spawning');
      newSigs.push(sig);
      wrap.appendChild(node);
    }
    S.prevBoardSigs[side] = newSigs;
  }

  function renderPlayerHand() {
    const snap = S.snapshot;
    const p = snap?.players?.player || {};
    const hand = p.hand || [];
    const serverStale = !!snap?.playerHandStale;
    if (hand.length && !serverStale) S.cachedPlayerHand = hand.map((c) => ({ ...c }));
    const useHand = hand.length ? hand : (S.cachedPlayerHand || []);
    const stale = serverStale || (!hand.length && useHand.length > 0);
    const wrap = $('playerHand');
    wrap.innerHTML = '';
    $('playerHandNote').textContent = stale ? '最近公开 · 红方回合' : '公开观测';
    if (!useHand.length) {
      const n = Math.min(12, Number(p.handCount || 0));
      if (n > 0) {
        for (let i = 0; i < n; i++) wrap.appendChild(el('div', 'hand-back-mini'));
      } else {
        wrap.appendChild(el('div', 'empty-tip small', '等待蓝方手牌公开…'));
      }
      return;
    }
    for (const c of useHand) {
      const card = {
        cardId: c.cardId, name: c.name, cost: c.cost, type: c.type, atk: c.atk, hp: c.hp,
        kw: c.kw || [], text: c.text || '', art: artOf(c),
      };
      const key = rememberCard(card, { stats: card.type && /MINION/i.test(card.type) ? `${card.atk ?? 0}/${card.hp ?? 0}` : '' });
      const node = el('div', `hand-card${stale ? ' stale' : ''}`);
      node.dataset.cardKey = key || '';
      const art = el('div', 'hc-art');
      setArtBackground(art, card.art);
      node.append(art, el('div', 'hc-name', card.name || '未知卡牌'));
      node.appendChild(el('div', 'hc-cost', card.cost ?? 0));
      if (card.type && /MINION/i.test(card.type)) {
        const stats = el('div', 'hc-stats');
        stats.append(el('span', 'a', card.atk ?? 0), el('span', '/', ''), el('span', 'h', card.hp ?? 0));
        node.appendChild(stats);
      }
      wrap.appendChild(node);
    }
  }

  function showActionToast(action) {
    if (!action || !action.text) return;
    const node = $('actionToast');
    const actor = action.side === 'player' ? '蓝方 AI' : '红方 AI';
    node.textContent = `${action.side === 'player' ? '🔵' : '🔴'} ${actor} · ${action.text}`;
    node.className = `action-toast ${action.side}`;
    node.hidden = false;
    node.style.animation = 'none';
    void node.offsetWidth;
    node.style.animation = '';
    clearTimeout(showActionToast._t);
    showActionToast._t = setTimeout(() => { node.hidden = true; }, 1250);
  }

  function renderSnapshot(snap, { toast = true } = {}) {
    if (!snap) return;
    S.snapshot = snap;
    if (snap.gameIndex) $('gameIndex').textContent = snap.gameIndex;
    $('sessionSeed').textContent = snap.seed ?? '–';
    const active = snap.active === 'enemy' ? 'enemy' : 'player';
    $('enemySide').classList.toggle('active', active === 'enemy');
    $('playerSide').classList.toggle('active', active === 'player');
    $('turnBadge').textContent = `回合 ${snap.turn ?? '–'}`;
    const ab = $('activeBadge');
    ab.textContent = active === 'player' ? '蓝方 AI 行动中' : '红方 AI 行动中';
    ab.className = `active-badge ${active}`;
    $('logTurn').textContent = `回合 ${snap.turn ?? '–'}`;

    renderSideStatic('enemy');
    renderSideStatic('player');
    renderBoard('enemy');
    renderBoard('player');
    renderPlayerHand();
    if (toast && snap.action) showActionToast(snap.action);
  }

  // ---------- 决策渲染 ----------
  function renderDecision(d, { addLog = false } = {}) {
    if (!d) return;
    S.decision = d;
    const side = d.side === 'enemy' ? 'enemy' : 'player';
    const actorPill = $('actorPill');
    actorPill.textContent = side === 'player' ? '蓝方 AI 思考' : '红方 AI 思考';
    actorPill.className = `actor-pill ${side}`;

    const actionText = d.action?.text || '行动';
    $('decisionAction').textContent = actionText;
    const metaBits = [];
    if (d.turn != null) metaBits.push(`第 ${d.turn} 回合`);
    metaBits.push(`${d.legalCount ?? '–'} 个合法动作`);
    metaBits.push('V78 策略头 argmax');
    $('decisionMeta').textContent = metaBits.join(' · ');

    const artNode = $('decisionArt');
    const card = d.card || (d.action?.cardId ? S.cards.get(d.action.cardId) : null);
    const art = card ? artOf(card) : '';
    if (art) {
      artNode.classList.add('has-art');
      setArtBackground(artNode, art);
    } else {
      artNode.classList.remove('has-art');
      setArtBackground(artNode, '');
      artNode.innerHTML = '<span>V78</span>';
    }

    const v = Number(d.value);
    if (Number.isFinite(v)) {
      const pct = Math.max(0, Math.min(100, v * 100));
      $('valueText').textContent = `${pct.toFixed(1)}%`;
      $('valueBar').style.width = `${pct}%`;
    } else {
      $('valueText').textContent = '–';
      $('valueBar').style.width = '0%';
    }

    const list = $('candList');
    list.innerHTML = '';
    const top = Array.isArray(d.top) ? d.top : [];
    $('candCount').textContent = `Top ${top.length || 0} / ${d.legalCount ?? '–'}`;
    if (!top.length) {
      list.appendChild(el('div', 'cand-empty', '本步策略未返回候选概率'));
    } else {
      for (const c of top) {
        const prob = Math.max(0, Math.min(1, Number(c.prob) || 0));
        const row = el('div', `cand-row${c.index === d.chosenIndex ? ' chosen' : ''}`);
        const fill = el('div', 'cand-fill');
        fill.style.width = `${(prob * 100).toFixed(1)}%`;
        const txt = el('span', 'cand-text', `${c.index === d.chosenIndex ? '★ ' : ''}${c.text}`);
        const pr = el('span', 'cand-prob', `${(prob * 100).toFixed(1)}%`);
        row.append(fill, txt, pr);
        list.appendChild(row);
      }
    }
    $('decisionElapsed').textContent = `思考 ${d.elapsedMs ?? '–'} ms`;
    $('decisionWeights').textContent = d.weightsVersion ? `weights-${d.weightsVersion}.pt` : 'weights-v78-full-best.pt';

    if (addLog) appendLogLineFromDecision(d);
  }

  function appendLogLineFromDecision(d) {
    const side = d.side === 'enemy' ? 'enemy' : 'player';
    addLog({ side, text: d.action?.text || '行动', turn: d.turn });
  }
  function addLog(line) {
    if (!line) return;
    S.log.push(line);
    if (S.log.length > 80) S.log.shift();
    S.steps += 1;
    $('sessionSteps').textContent = S.steps;
    renderLog();
  }
  function renderLog() {
    const box = $('logList');
    box.innerHTML = '';
    if (!S.log.length) {
      box.appendChild(el('div', 'log-empty', '对局开始后，动作会实时显示在这里。'));
      return;
    }
    for (const line of S.log.slice(-40)) {
      const side = line.side === 'enemy' ? 'enemy' : 'player';
      const row = el('div', `log-line ${side}`);
      row.append(
        el('span', 'log-turn', line.turn != null ? `T${line.turn}` : '–'),
        el('span', 'log-who', side === 'player' ? '蓝方' : '红方'),
        el('span', 'log-text', line.text || ''),
      );
      box.appendChild(row);
    }
    box.scrollTop = box.scrollHeight;
  }

  // ---------- 结算遮罩 ----------
  function showEndgame(game) {
    if (!game) return;
    stateLastGame(game);
    const box = $('endgame');
    const title = $('endgameTitle');
    const kicker = $('endgameKicker');
    const sub = $('endgameSub');
    const stats = $('endgameStats');
    kicker.textContent = `第 ${game.gameIndex ?? '–'} 局结束`;
    if (game.winner === 'player') {
      title.textContent = '🔵 蓝方 AI 获胜';
      title.className = 'blue';
    } else if (game.winner === 'enemy') {
      title.textContent = '🔴 红方 AI 获胜';
      title.className = 'red';
    } else {
      title.textContent = '⚖ 平局';
      title.className = '';
    }
    const pDeck = game.playerDeckLabel || deckLabel(game.playerDeck);
    const eDeck = game.enemyDeckLabel || deckLabel(game.enemyDeck);
    sub.textContent = `${pDeck}  vs  ${eDeck} · 共 ${game.decisions ?? '–'} 步`;
    stats.innerHTML = '';
    stats.append(
      el('span', '', `蓝方 ${game.scores?.player ?? 0} : ${game.scores?.enemy ?? 0} 红方`),
      el('span', '', `种子 ${game.seed ?? '–'}`),
      el('span', '', `回合 ${game.turns ?? '–'}`),
    );
    box.hidden = false;
    $('pausedMask').hidden = true;
  }
  function stateLastGame(game) {
    S.lastGame = game;
    $('sessionGames').textContent = (game.scores?.player || 0) + (game.scores?.enemy || 0) + (game.scores?.draw || 0);
  }
  function hideEndgame() {
    $('endgame').hidden = true;
  }

  // ---------- 卡牌悬浮 ----------
  function showCardPop(key, target) {
    const card = S.cards.get(key);
    if (!card) return;
    const pop = $('cardPop');
    pop.innerHTML = '';
    const art = artOf(card);
    if (art) {
      const img = el('img');
      img.src = art;
      img.alt = '';
      pop.appendChild(img);
    }
    pop.appendChild(el('h4', '', `${card.cost != null ? `(${card.cost}) ` : ''}${card.name || '未知卡牌'}`));
    const subBits = [];
    if (card.type) subBits.push(String(card.type).toUpperCase());
    if (card.stats) subBits.push(card.stats);
    if (card.kw?.length) subBits.push(card.kw.join(' · '));
    if (subBits.length) pop.appendChild(el('div', 'pop-sub', subBits.join(' · ')));
    if (card.text) pop.appendChild(el('p', '', card.text));
    pop.hidden = false;
    S.popKey = key;
    const rect = target.getBoundingClientRect();
    const pw = 280, ph = pop.offsetHeight || 230;
    let left = rect.left - pw - 12;
    if (left < 8) left = rect.right + 12;
    if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
    let top = Math.min(Math.max(8, rect.top - 10), window.innerHeight - ph - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }
  function hideCardPop() {
    $('cardPop').hidden = true;
    S.popKey = null;
  }

  // ---------- 事件处理 ----------
  function handleEvent(ev) {
    switch (ev.type) {
      case 'init': {
        document.body.classList.add('booting');
        if (ev.status) applyStatus(ev.status);
        if (Array.isArray(ev.log)) {
          S.log = ev.log.slice(-60);
          S.steps = S.log.length;
          $('sessionSteps').textContent = S.steps;
          renderLog();
        }
        if (ev.snapshot) renderSnapshot(ev.snapshot, { toast: false });
        if (ev.decision) renderDecision(ev.decision, { addLog: false });
        if (ev.lastGame && S.status?.phase === 'intermission') showEndgame(ev.lastGame);
        requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('booting')));
        break;
      }
      case 'status':
        applyStatus(ev);
        break;
      case 'game_start': {
        hideEndgame();
        S.log = [];
        S.steps = 0;
        S.cachedPlayerHand = null;
        S.prevBoardSigs = { player: [], enemy: [] };
        S.lastGame = null;
        S.snapshot = null;
        S.decision = null;
        $('sessionSteps').textContent = '0';
        $('sessionSeed').textContent = ev.seed ?? '–';
        $('gameIndex').textContent = ev.gameIndex ?? '–';
        $('decisionAction').textContent = '对局载入中…';
        $('decisionMeta').textContent = 'SoloStone · V78 策略头';
        $('actorPill').textContent = '等待行动';
        $('actorPill').className = 'actor-pill';
        $('valueText').textContent = '–';
        $('valueBar').style.width = '0%';
        $('candList').innerHTML = '<div class="cand-empty">等待第一步决策…</div>';
        $('candCount').textContent = '–';
        renderLog();
        break;
      }
      case 'snapshot':
        renderSnapshot(ev.snapshot, { toast: true });
        break;
      case 'decision':
        renderDecision(ev.decision, { addLog: false });
        if (ev.logLine) addLog(ev.logLine);
        break;
      case 'gameend':
        if (ev.scores) applyStatus({ ...(S.status || {}), scores: ev.scores });
        showEndgame(ev.game);
        break;
      case 'error':
        $('liveText').textContent = '异常';
        break;
      default:
        break;
    }
  }

  function connect() {
    if (!window.EventSource) {
      setConnected(false);
      return;
    }
    const es = new EventSource('/events');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (ev.type !== 'init') setConnected(true);
        handleEvent(ev);
      } catch { /* ignore bad line */ }
    };
    // 兜底：SSE 长时间断开时轮询状态
    setInterval(async () => {
      if (S.connected) return;
      try {
        const r = await fetch('/api/status', { cache: 'no-store' });
        const j = await r.json();
        applyStatus(j);
      } catch { /* ignore */ }
    }, 3000);
  }

  // ---------- 控制 ----------
  async function control(action, value) {
    try {
      const url = `/api/control?action=${encodeURIComponent(action)}${value != null ? `&value=${encodeURIComponent(value)}` : ''}`;
      const r = await fetch(url, { cache: 'no-store' });
      const j = await r.json();
      if (j.control) {
        const base = { ...(S.status || {}) };
        base.control = j.control;
        applyStatus(base);
      }
    } catch (err) {
      console.warn('[watch] control failed', err);
    }
  }

  function bindUI() {
    $('btnToggle').addEventListener('click', () => control('toggle'));
    $('btnSkip').addEventListener('click', () => control('skip'));
    $('btnNextNow').addEventListener('click', () => { hideEndgame(); control('skip'); });
    document.querySelectorAll('.ctrl.speed').forEach((b) => {
      b.addEventListener('click', () => control('speed', b.dataset.speed));
    });
    $('btnFull').addEventListener('click', () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
      else document.exitFullscreen?.();
    });
    window.addEventListener('keydown', (e) => {
      if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); control('toggle'); }
      else if (e.key === 'n' || e.key === 'N') control('skip');
      else if (e.key === 'f' || e.key === 'F') $('btnFull').click();
    });
    // 悬浮卡牌详情
    document.addEventListener('mouseover', (e) => {
      const target = e.target.closest?.('[data-card-key]');
      if (!target) return;
      if (S.popKey === target.dataset.cardKey) return;
      showCardPop(target.dataset.cardKey, target);
    });
    document.addEventListener('mouseout', (e) => {
      const target = e.target.closest?.('[data-card-key]');
      if (!target) return;
      if (e.relatedTarget && target.contains(e.relatedTarget)) return;
      hideCardPop();
    });
    document.addEventListener('scroll', hideCardPop, true);
    window.addEventListener('resize', hideCardPop);
  }

  bindUI();
  connect();
})();