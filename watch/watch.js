(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const HERO_CN = {
    MAGE: '法师', WARRIOR: '战士', PRIEST: '牧师', PALADIN: '圣骑士', HUNTER: '猎人',
    ROGUE: '潜行者', DRUID: '德鲁伊', WARLOCK: '术士', SHAMAN: '萨满祭司',
    DEMONHUNTER: '恶魔猎手', DEATHKNIGHT: '死亡骑士', UNKNOWN: '未知职业',
  };
  const HERO_NUM = {
    '01': 'WARRIOR', '02': 'SHAMAN', '03': 'ROGUE', '04': 'PALADIN', '05': 'HUNTER', '06': 'DRUID',
    '07': 'WARLOCK', '08': 'MAGE', '09': 'PRIEST', '10': 'DEMONHUNTER', '11': 'DEATHKNIGHT',
  };
  const HERO_POWER = {
    MAGE: { icon: '✦', name: '火焰冲击' },
    WARRIOR: { icon: '⚔', name: '全副武装' },
    PRIEST: { icon: '✚', name: '次级治疗术' },
    PALADIN: { icon: '☀', name: '援军' },
    HUNTER: { icon: '➶', name: '稳固射击' },
    ROGUE: { icon: '🗡', name: '匕首精通' },
    DRUID: { icon: '❂', name: '变形' },
    WARLOCK: { icon: '☠', name: '生命分流' },
    SHAMAN: { icon: '⚡', name: '图腾召唤' },
    DEMONHUNTER: { icon: '◈', name: '恶魔之爪' },
    DEATHKNIGHT: { icon: '❄', name: '食尸鬼冲锋' },
    UNKNOWN: { icon: '✦', name: '英雄技能' },
  };
  const KW_CN = {
    taunt: '嘲讽', divineShield: '圣盾', rush: '突袭', charge: '冲锋', stealth: '潜行',
    frozen: '冻结', windfury: '风怒', lifesteal: '吸血', poisonous: '剧毒', reborn: '复生',
    spellDamage: '法伤', battlecry: '战吼', deathrattle: '亡语', discover: '发现', tradeable: '可交易',
  };

  const S = {
    status: null, snapshot: null, decision: null, log: [],
    prevSnapshot: null, cachedPlayerHand: null, lastTurnKey: null,
    connected: false, cards: new Map(), popKey: null, gameIndex: null,
    newestLog: null, timers: [],
  };

  // ---------- 工具 ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function later(fn, ms) {
    const t = setTimeout(() => {
      const i = S.timers.indexOf(t);
      if (i >= 0) S.timers.splice(i, 1);
      try { fn(); } catch { /* ignore */ }
    }, ms);
    S.timers.push(t);
    return t;
  }
  function clearTimers() {
    for (const t of S.timers) clearTimeout(t);
    S.timers = [];
  }
  function safeClass(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'unknown'; }
  function heroClassKey(v) {
    let s = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const m = /^HERO(0[1-9]|1[01])$/.exec(s);
    if (m) return HERO_NUM[m[1]];
    if (s.startsWith('HERO')) s = s.slice(4);
    return s || 'UNKNOWN';
  }
  function heroClassCn(heroId) {
    const key = heroClassKey(heroId);
    return HERO_CN[key] || String(heroId || '未知职业');
  }
  function deckLabel(id) {
    const map = {
      mage: '法师 · 经典', 'mage-frost': '冰法', warrior: '战士 · 经典', 'warrior-control': '防战',
      priest: '牧师 · 经典', 'priest-combo': '连击牧', paladin: '圣骑士 · 经典', 'paladin-control': '奶骑',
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
    node.style.backgroundImage = art ? `url("${art}")` : '';
  }
  function clamp01(v) { return Math.max(0, Math.min(1, Number(v) || 0)); }
  function typeOf(card) { return String(card?.type || '').toLowerCase(); }
  function isSpellType(type) { return /spell|法术/.test(String(type || '').toLowerCase()); }
  function isWeaponType(type) { return /weapon|武器/.test(String(type || '').toLowerCase()); }
  function isMinionType(type) { return /minion|随从/.test(String(type || '').toLowerCase()); }
  function cardTypeClass(type) {
    if (isSpellType(type)) return 'type-spell';
    if (isWeaponType(type)) return 'type-weapon';
    if (isMinionType(type)) return 'type-minion';
    if (/location|地标/.test(String(type || '').toLowerCase())) return 'type-other';
    return 'type-other';
  }
  function showStats(card) {
    if (!card) return false;
    if (isSpellType(card.type)) return false;
    if (isMinionType(card.type) || isWeaponType(card.type)) return true;
    return Number(card.atk) > 0 || Number(card.hp) > 0;
  }

  // ---------- 顶栏 / 状态 ----------
  function applyStatus(st) {
    if (!st) return;
    S.status = st;
    const scores = st.scores || { player: 0, enemy: 0, draw: 0 };
    $('scorePlayer').textContent = scores.player ?? 0;
    $('scoreEnemy').textContent = scores.enemy ?? 0;
    if (st.gameIndex != null) {
      S.gameIndex = st.gameIndex;
      $('gameIndex').textContent = st.gameIndex;
    }
    if (st.control) {
      const paused = !!st.control.paused;
      $('btnToggle').textContent = paused ? '继续' : '暂停';
      $('pausedMask').hidden = !(paused && st.phase === 'playing');
      document.querySelectorAll('.ctrl.speed').forEach((b) => {
        b.classList.toggle('active', Math.abs(Number(b.dataset.speed) - Number(st.control.speed || 1)) < 0.01);
      });
    }
    if (st.phase === 'error') $('liveText').textContent = '异常';
    else if (S.connected) $('liveText').textContent = st.phase === 'intermission' ? '局间休息' : (st.control?.paused ? '已暂停' : '实时');
  }

  function setConnected(ok) {
    S.connected = ok;
    const dot = $('liveDot');
    dot.classList.toggle('on', ok);
    dot.classList.toggle('err', !ok);
    if (!ok) $('liveText').textContent = '重连中…';
    else applyStatus(S.status);
  }

  // ---------- 水晶 ----------
  function buildCrystals(container, mana, maxMana) {
    if (!container) return;
    container.innerHTML = '';
    const cur = Math.max(0, Number(mana) || 0);
    const max = Math.max(0, Number(maxMana) || 0);
    const total = Math.max(10, max);
    for (let i = 0; i < total; i++) {
      const c = el('span', `crystal${i < cur ? '' : (i < max ? ' spent' : ' locked')}`);
      container.appendChild(c);
    }
  }

  // ---------- 英雄 / 牌库 / 手牌背面 ----------
  function renderHero(side) {
    const p = S.snapshot?.players?.[side] || {};
    const pref = side === 'player' ? 'player' : 'enemy';
    const heroKey = heroClassKey(p.heroId || p.heroClass || p.heroName);
    const img = $(`${pref}HeroImg`);
    const url = `/v5/hero_${heroKey.toLowerCase()}.jpg`;
    if (img && img.dataset.src !== url) {
      img.dataset.src = url;
      img.style.display = 'block';
      img.onerror = () => { img.style.display = 'none'; };
      img.src = url;
    }
    $(`${pref}Class`).textContent = `${side === 'player' ? '蓝方' : '红方'} · ${heroClassCn(heroKey)}`;
    const deck = S.snapshot?.decks?.[side] || S.snapshot?.[side === 'player' ? 'playerDeck' : 'enemyDeck'] || '';
    $(`${pref}Deck`).textContent = deck ? deckLabel(deck) : (p.heroName || 'AI 牌组');

    const hp = Number(p.hp ?? 0);
    const hpNode = $(`${pref}Hp`);
    hpNode.textContent = String(hp);
    hpNode.classList.toggle('low', hp > 0 && hp <= 10);
    const armor = Number(p.armor || 0);
    const armorNode = $(`${pref}Armor`);
    armorNode.hidden = armor <= 0;
    armorNode.textContent = String(armor);

    const weaponNode = $(`${pref}Weapon`);
    if (p.weapon) {
      weaponNode.hidden = false;
      weaponNode.innerHTML = '';
      weaponNode.append(el('span', 'w-name', p.weapon.name || '武器'));
      const stats = el('span', 'w-stats');
      stats.append(el('b', 'w-atk', p.weapon.atk ?? 0), el('b', 'w-dur', p.weapon.dur ?? 0));
      weaponNode.appendChild(stats);
    } else {
      weaponNode.hidden = true;
    }

    if ($(`${pref}HandCount`)) $(`${pref}HandCount`).textContent = String(p.handCount ?? (p.hand ? p.hand.length : 0) ?? 0);
    if ($(`${pref}DeckCount`)) $(`${pref}DeckCount`).textContent = String(p.deckCount ?? 0);
    $(`${pref}DeckCountBig`).textContent = String(p.deckCount ?? 0);

    if (side === 'player') {
      const hpw = HERO_POWER[heroKey] || HERO_POWER.UNKNOWN;
      $('heroPowerIcon').textContent = hpw.icon;
      const btn = $('playerHeroPower');
      btn.title = `英雄技能：${hpw.name}（纯旁观，不可操作）`;
      buildCrystals($('playerManaCrystals'), p.mana, p.maxMana);
      $('playerManaText').textContent = `${p.mana ?? 0}/${p.maxMana ?? 0}`;
    } else {
      const secrets = $('enemySecrets');
      secrets.innerHTML = '';
      const sec = Math.min(5, Number(p.secretCount || 0));
      for (let i = 0; i < sec; i++) secrets.appendChild(el('span', 'secret-chip', '?'));
      const row = $('enemyManaRow');
      row.innerHTML = '';
      row.append(el('span', 'mini-mana-text', `${p.mana ?? 0}/${p.maxMana ?? 0}`));
      const mini = el('div', 'mini-crystals');
      buildCrystals(mini, p.mana, p.maxMana);
      row.appendChild(mini);
    }
  }

  function renderOppHand(p) {
    const wrap = $('enemyHandBacks');
    wrap.innerHTML = '';
    const n = Math.min(10, Number(p?.handCount ?? (p?.hand ? p.hand.length : 0) ?? 0));
    if (!n) return;
    const mid = (n - 1) / 2;
    const spread = Math.min(30, 250 / Math.max(1, n - 1));
    for (let i = 0; i < n; i++) {
      const off = i - mid;
      const x = off * spread;
      const rot = n > 1 ? off * Math.min(4.2, 30 / Math.max(1, n - 1)) : 0;
      const y = Math.pow(Math.abs(off), 1.5) * 1.4;
      const b = el('span', 'opp-back');
      b.style.transform = `translateX(${x.toFixed(1)}px) rotate(${rot.toFixed(2)}deg) translateY(${y.toFixed(1)}px)`;
      b.style.zIndex = String(10 + i);
      wrap.appendChild(b);
    }
  }

  // ---------- 随从 ----------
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
  function minionKey(m, idx) {
    if (m.uid != null) return String(m.uid);
    return `${m.cardId || m.name || 'm'}-${idx}`;
  }
  function renderMinion(m, side, idx, isNew) {
    const card = {
      cardId: m.cardId, name: m.name, cost: m.cost, type: m.type, atk: m.atk, hp: m.hp,
      kw: keywordList(m), text: m.text || '', art: artOf(m),
    };
    const key = rememberCard(card, { stats: `${m.atk ?? 0}/${m.hp ?? 0}` });
    const node = el('div', `board-minion side-${side}`);
    const uid = minionKey(m, idx);
    node.dataset.uid = uid;
    node.dataset.name = card.name || '';
    node.dataset.popKey = key || '';
    if (m.taunt) node.classList.add('taunt');
    if (m.divineShield) node.classList.add('divine-shield');
    if (m.frozen) node.classList.add('frozen');
    if (m.stealth) node.classList.add('stealth');
    if (isNew) node.classList.add('spawning');

    const portrait = el('div', 'minion-portrait');
    const art = el('div', 'minion-art');
    setArtBackground(art, card.art);
    portrait.appendChild(art);
    const atk = el('div', 'atk-badge', m.atk ?? 0);
    const hp = el('div', 'hp-badge', m.hp ?? 0);
    if (m.maxHp && m.hp < m.maxHp) hp.classList.add('damaged');
    if (m.maxHp && m.hp > m.maxHp) hp.classList.add('buffed');
    const name = el('div', 'minion-name', card.name || '');
    node.append(portrait, atk, hp, name);
    return node;
  }

  function renderBoard(side, prevSnap) {
    const p = S.snapshot?.players?.[side] || {};
    const wrap = $(side === 'player' ? 'playerBoard' : 'enemyBoard');
    wrap.innerHTML = '';
    const list = p.board || [];
    if (!list.length) return;
    const prevKeys = new Set();
    if (prevSnap?.players?.[side]?.board) {
      prevSnap.players[side].board.forEach((m, i) => prevKeys.add(minionKey(m, i)));
    }
    list.forEach((m, i) => {
      const uid = minionKey(m, i);
      const isNew = !!prevSnap && !prevKeys.has(uid);
      wrap.appendChild(renderMinion(m, side, i, isNew));
    });
  }

  // ---------- 手牌 ----------
  function buildHCard(card) {
    const node = el('div', `hcard ${cardTypeClass(card.type)}`);
    const art = el('div', 'hcard-art');
    setArtBackground(art, artOf(card));
    const cost = el('div', 'hcard-cost', card.cost ?? 0);
    const name = el('div', 'hcard-name', card.name || '未知卡牌');
    const text = el('div', 'hcard-text', String(card.text || '').replace(/\s+/g, ' '));
    node.append(art, cost, name, text);
    if (showStats(card)) {
      node.append(el('div', 'hcard-atk', card.atk ?? 0), el('div', 'hcard-hp', card.hp ?? 0));
    }
    node.appendChild(el('div', 'hcard-type-gem'));
    return node;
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
    const note = $('playerHandNote');
    note.textContent = stale ? '最近公开 · 红方回合' : '公开观测';
    note.classList.toggle('stale', stale);
    if (!useHand.length) return;
    const n = useHand.length;
    const mid = (n - 1) / 2;
    useHand.forEach((c, i) => {
      const card = {
        cardId: c.cardId, name: c.name, cost: c.cost, type: c.type, atk: c.atk, hp: c.hp,
        kw: c.kw || [], text: c.text || '', art: artOf(c),
      };
      const key = rememberCard(card, { stats: showStats(card) ? `${card.atk ?? 0}/${card.hp ?? 0}` : '' });
      const node = el('div', `hand-card${stale ? ' stale' : ''}`);
      node.dataset.cardKey = key || '';
      const rot = n > 1 ? (i - mid) * Math.min(4.2, 33 / (n - 1)) : 0;
      const lift = Math.pow(Math.abs(i - mid), 1.55) * 2.2;
      node.style.setProperty('--rot', `${rot.toFixed(2)}deg`);
      node.style.setProperty('--lift', `${lift.toFixed(1)}px`);
      node.style.zIndex = String(10 + i);
      node.appendChild(buildHCard(card));
      wrap.appendChild(node);
    });
  }

  // ---------- 快照 ----------
  function collectRects() {
    const map = new Map();
    const boardRect = $('board').getBoundingClientRect();
    document.querySelectorAll('.board-minion[data-uid]').forEach((n) => {
      const r = n.getBoundingClientRect();
      map.set(n.dataset.uid, {
        x: r.left - boardRect.left + r.width / 2,
        y: r.top - boardRect.top + r.height / 2,
        name: n.dataset.name || '',
      });
    });
    return map;
  }

  function renderSnapshot(snap, { animate = true } = {}) {
    if (!snap) return;
    const prev = S.snapshot;
    const sameGame = !!prev && (prev.gameIndex == null || snap.gameIndex == null || prev.gameIndex === snap.gameIndex);
    const prevRects = animate && sameGame ? collectRects() : new Map();
    S.snapshot = snap;
    if (snap.gameIndex != null) {
      S.gameIndex = snap.gameIndex;
      $('gameIndex').textContent = snap.gameIndex;
    }
    const active = snap.active === 'enemy' ? 'enemy' : 'player';
    $('enemySide').classList.toggle('active', active === 'enemy');
    $('playerSide').classList.toggle('active', active === 'player');
    $('turnBadge').textContent = `回合 ${snap.turn ?? '–'}`;
    const ab = $('activeBadge');
    ab.textContent = active === 'player' ? '蓝方 AI 行动' : '红方 AI 行动';
    ab.className = `active-badge ${active}`;
    $('endTurnText').textContent = active === 'player' ? '结束回合' : '对手回合';
    $('endTurnBtn').classList.toggle('active', active === 'player');
    $('enemySide').classList.toggle('active', active === 'enemy');
    renderHero('enemy');
    renderHero('player');
    renderOppHand(snap.players?.enemy || {});
    renderBoard('enemy', animate && sameGame ? prev : null);
    renderBoard('player', animate && sameGame ? prev : null);
    renderPlayerHand();

    if (animate && sameGame && prev) {
      animateDiff(prev, snap, prevRects);
      const turnKey = `${snap.turn}|${active}`;
      if (S.lastTurnKey && turnKey !== S.lastTurnKey) showTurnBanner(active);
      S.lastTurnKey = turnKey;
    } else if (!animate) {
      S.lastTurnKey = `${snap.turn}|${active}`;
    } else {
      S.lastTurnKey = `${snap.turn}|${active}`;
    }
  }

  // ---------- 动画 ----------
  function floatAtPoint(x, y, text, cls) {
    const layer = $('floatLayer');
    if (!layer) return;
    const n = el('div', `float-num ${cls || 'dmg'}`, text);
    n.style.left = `${x}px`;
    n.style.top = `${y}px`;
    layer.appendChild(n);
    later(() => n.remove(), 1150);
  }
  function floatAtEl(target, text, cls) {
    if (!target) return;
    const r = target.getBoundingClientRect();
    const br = $('board').getBoundingClientRect();
    floatAtPoint(r.left - br.left + r.width / 2, r.top - br.top + r.height * 0.36, text, cls);
  }
  function impactAtEl(target) {
    if (!target) return;
    const r = target.getBoundingClientRect();
    const br = $('board').getBoundingClientRect();
    const n = el('div', 'impact-slash');
    n.style.left = `${r.left - br.left + r.width / 2}px`;
    n.style.top = `${r.top - br.top + r.height / 2}px`;
    $('floatLayer').appendChild(n);
    later(() => n.remove(), 480);
  }

  function animateDiff(prev, next, prevRects) {
    for (const side of ['enemy', 'player']) {
      const a = prev.players?.[side] || {};
      const b = next.players?.[side] || {};
      const hpA = Number(a.hp ?? 0), hpB = Number(b.hp ?? 0);
      const heroEl = $(`${side}HeroFrame`);
      if (hpA > hpB) floatAtEl(heroEl, `-${hpA - hpB}`, 'dmg');
      else if (hpB > hpA) floatAtEl(heroEl, `+${hpB - hpA}`, 'heal');
      const armA = Number(a.armor ?? 0), armB = Number(b.armor ?? 0);
      if (armB > armA) floatAtEl(heroEl, `+${armB - armA} 🛡`, 'armor');
      else if (armA > armB) floatAtEl(heroEl, `-${armA - armB} 🛡`, 'armor');

      const prevList = a.board || [];
      const nextList = b.board || [];
      const prevByKey = new Map();
      prevList.forEach((m, i) => prevByKey.set(minionKey(m, i), m));
      const nextKeys = new Set();
      nextList.forEach((m, i) => {
        const key = minionKey(m, i);
        nextKeys.add(key);
        const p = prevByKey.get(key);
        if (!p) return;
        const dmg = Number(p.hp ?? 0) - Number(m.hp ?? 0);
        if (!dmg) return;
        const node = findMinionNode(side, key);
        if (node) floatAtEl(node, dmg > 0 ? `-${dmg}` : `+${-dmg}`, dmg > 0 ? 'dmg' : 'heal');
      });
      for (const [key, m] of prevByKey) {
        if (nextKeys.has(key)) continue;
        const info = prevRects.get(key);
        if (info) floatAtPoint(info.x, info.y - 8, '阵亡', 'death');
        else {
          const zone = $(side === 'player' ? 'playerBoard' : 'enemyBoard').getBoundingClientRect();
          const br = $('board').getBoundingClientRect();
          floatAtPoint(zone.left - br.left + zone.width / 2, zone.top - br.top + zone.height / 2, '阵亡', 'death');
        }
      }
    }
  }

  function findMinionNode(side, key) {
    const wrap = $(side === 'player' ? 'playerBoard' : 'enemyBoard');
    return Array.from(wrap.querySelectorAll('.board-minion')).find((n) => n.dataset.uid === key) || null;
  }
  function findMinionByName(side, name) {
    if (!name) return null;
    const wrap = $(side === 'player' ? 'playerBoard' : 'enemyBoard');
    return Array.from(wrap.querySelectorAll('.board-minion')).find((n) => {
      const nm = n.dataset.name || '';
      return nm === name || nm.includes(name) || name.includes(nm);
    }) || null;
  }

  function showTurnBanner(actor) {
    const banner = $('turnBanner');
    $('turnBannerText').textContent = actor === 'enemy' ? '红方 AI 的回合' : '蓝方 AI 的回合';
    banner.classList.toggle('enemy', actor === 'enemy');
    banner.hidden = false;
    const span = banner.querySelector('span');
    span.style.animation = 'none';
    void span.offsetWidth;
    span.style.animation = '';
    later(() => { banner.hidden = true; }, 1320);
  }

  // ---------- 决策呈现 ----------
  function showPlayCard(card) {
    const node = $('playCard');
    node.innerHTML = '';
    if (!card) return;
    const c = {
      cardId: card.cardId, name: card.name, cost: card.cost, type: card.type,
      atk: card.atk, hp: card.hp, text: card.text || '', art: artOf(card),
    };
    rememberCard(c, { stats: showStats(c) ? `${c.atk ?? 0}/${c.hp ?? 0}` : '' });
    node.className = `play-card${isSpellType(c.type) ? ' spell' : ''}`;
    node.appendChild(buildHCard(c));
    node.hidden = false;
    node.style.animation = 'none';
    void node.offsetWidth;
    node.style.animation = '';
    later(() => { node.hidden = true; }, 980);
  }

  function animateAttack(d) {
    const side = d.side === 'enemy' ? 'enemy' : 'player';
    const other = side === 'player' ? 'enemy' : 'player';
    const type = String(d.action?.type || '').toUpperCase();
    const srcName = d.action?.sourceName || '';
    const tgtName = d.action?.targetName || '';
    let src;
    if (type === 'HERO_ATTACK' || !srcName || srcName === '英雄') src = $(`${side}HeroFrame`);
    else src = findMinionByName(side, srcName) || $(`${side}HeroFrame`);
    let tgt;
    if (tgtName) tgt = findMinionByName(other, tgtName) || $(`${other}HeroFrame`);
    else tgt = $(`${other}HeroFrame`);
    const lunge = side === 'player' ? 'lunge-up' : 'lunge-down';
    src.classList.remove(lunge);
    void src.offsetWidth;
    src.classList.add(lunge);
    if (tgt) {
      later(() => {
        tgt.classList.add('hit-shake');
        impactAtEl(tgt);
      }, 160);
      later(() => tgt.classList.remove('hit-shake'), 900);
    }
    later(() => src.classList.remove(lunge), 620);
  }

  function playDecisionFx(d) {
    if (!d) return;
    const side = d.side === 'enemy' ? 'enemy' : 'player';
    const type = String(d.action?.type || '').toUpperCase();
    if (type === 'PLAY_CARD') {
      const card = d.card || (d.action?.cardId ? S.cards.get(d.action.cardId) : null);
      if (card) showPlayCard(card);
      if (d.action?.targetName) {
        const target = findMinionByName(side === 'player' ? 'enemy' : 'player', d.action.targetName);
        if (target) impactAtEl(target);
      }
    } else if (type === 'MINION_ATTACK' || type === 'HERO_ATTACK') {
      animateAttack(d);
    } else if (type === 'HERO_POWER') {
      if (side === 'player') {
        const btn = $('playerHeroPower');
        btn.classList.remove('pulse');
        void btn.offsetWidth;
        btn.classList.add('pulse');
        later(() => btn.classList.remove('pulse'), 800);
      } else {
        impactAtEl($('enemyHeroFrame'));
      }
    } else if (type === 'END_TURN') {
      const btn = $('endTurnBtn');
      btn.classList.add('pressed');
      later(() => btn.classList.remove('pressed'), 260);
    }
  }

  function renderDecision(d) {
    if (!d) return;
    S.decision = d;
    const side = d.side === 'enemy' ? 'enemy' : 'player';
    const actor = side === 'player' ? '蓝方 AI' : '红方 AI';
    $('tickerDot').className = `ticker-dot ${side}`;
    $('tickerActor').textContent = actor;
    $('tickerAction').textContent = d.action?.text || '行动';
    const v = Number(d.value);
    const pct = Number.isFinite(v) ? `${(clamp01(v) * 100).toFixed(1)}%` : '';
    $('tickerValue').textContent = pct ? `胜率 ${pct}` : '';
    const topText = (d.top || []).slice(0, 3)
      .map((t) => `${t.text} ${(Number(t.prob) * 100).toFixed(1)}%`).join(' · ');
    $('aiTicker').title = [
      `${actor} · 第 ${d.turn ?? '–'} 回合`,
      `动作：${d.action?.text || '–'}`,
      `行动方胜率评估：${pct || '–'} · 思考 ${d.elapsedMs ?? '–'} ms`,
      `Top 候选：${topText || '–'}`,
      `权重：weights-${d.weightsVersion || 'v78-full-best'}.pt`,
    ].join('\n');
    playDecisionFx(d);
  }

  // ---------- 历史动作 ----------
  function actionGlyph(line) {
    const t = String(line.text || '');
    const type = String(line.type || '').toUpperCase();
    if (type === 'END_TURN' || t.includes('结束回合')) return '⟳';
    if (type === 'HERO_POWER' || t.includes('英雄技能')) return '✧';
    if (type === 'MINION_ATTACK' || type === 'HERO_ATTACK' || t.includes('攻击')) return '⚔';
    if (type === 'PLAY_CARD' || t.includes('打出')) return '✦';
    if (type === 'TRADE_CARD') return '⇄';
    return '•';
  }
  function addLog(line) {
    if (!line) return;
    S.log.push(line);
    if (S.log.length > 60) S.log.shift();
    S.newestLog = line;
    renderHistory();
  }
  function renderHistory() {
    const bar = $('historyBar');
    if (!bar) return;
    bar.innerHTML = '';
    const items = S.log.slice(-8);
    items.forEach((line, i) => {
      const side = line.side === 'enemy' ? 'enemy' : 'player';
      const tile = el('div', `history-tile ${side}${line === S.newestLog && i === items.length - 1 ? ' new' : ''}`);
      if (line.art) setArtBackground(tile, line.art);
      tile.appendChild(el('span', '', line.art ? '' : actionGlyph(line)));
      tile.title = `${side === 'player' ? '蓝方 AI' : '红方 AI'}${line.turn != null ? ` · 回合 ${line.turn}` : ''}\n${line.text || ''}`;
      if (line.cardKey && S.cards.has(line.cardKey)) tile.dataset.popKey = line.cardKey;
      bar.appendChild(tile);
    });
  }

  // ---------- 结算 / 清理 ----------
  function clearFx() {
    clearTimers();
    const layer = $('floatLayer');
    if (layer) layer.innerHTML = '';
    $('playCard').hidden = true;
    $('turnBanner').hidden = true;
  }
  function showEndgame(game) {
    if (!game) return;
    const box = $('endgame');
    const title = $('endgameTitle');
    $('endgameKicker').textContent = `第 ${game.gameIndex ?? '–'} 局结束`;
    if (game.winner === 'player') {
      title.textContent = '蓝方 AI 获胜';
      title.className = 'blue';
    } else if (game.winner === 'enemy') {
      title.textContent = '红方 AI 获胜';
      title.className = 'red';
    } else {
      title.textContent = '平局';
      title.className = '';
    }
    const pDeck = game.playerDeckLabel || deckLabel(game.playerDeck);
    const eDeck = game.enemyDeckLabel || deckLabel(game.enemyDeck);
    $('endgameSub').textContent = `${pDeck}  vs  ${eDeck} · 共 ${game.decisions ?? '–'} 步`;
    const stats = $('endgameStats');
    stats.innerHTML = '';
    stats.append(
      el('span', '', `蓝方 ${game.scores?.player ?? 0} : ${game.scores?.enemy ?? 0} 红方`),
      el('span', '', `回合 ${game.turns ?? '–'}`),
      el('span', '', `种子 ${game.seed ?? '–'}`),
    );
    box.hidden = false;
    $('pausedMask').hidden = true;
    $('tickerAction').textContent = '本局结束';
    $('tickerValue').textContent = '';
  }
  function hideEndgame() { $('endgame').hidden = true; }

  // ---------- 卡牌悬浮详情 ----------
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
    const bits = [];
    if (card.type) bits.push(typeOf(card));
    if (card.stats) bits.push(card.stats);
    if (card.kw?.length) bits.push(card.kw.join(' · '));
    if (bits.length) pop.appendChild(el('div', 'pop-sub', bits.join(' · ')));
    if (card.text) pop.appendChild(el('p', '', card.text));
    pop.hidden = false;
    S.popKey = key;
    const rect = target.getBoundingClientRect();
    const pw = 260;
    const ph = pop.offsetHeight || 230;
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

  // ---------- SSE 事件 ----------
  function handleEvent(ev) {
    switch (ev.type) {
      case 'init': {
        if (ev.status) applyStatus(ev.status);
        if (Array.isArray(ev.log)) {
          S.log = ev.log.slice(-60);
          S.newestLog = null;
          renderHistory();
        }
        if (ev.snapshot) renderSnapshot(ev.snapshot, { animate: false });
        if (ev.decision) renderDecision(ev.decision);
        if (ev.lastGame && S.status?.phase === 'intermission') showEndgame(ev.lastGame);
        break;
      }
      case 'status':
        applyStatus(ev);
        break;
      case 'game_start': {
        hideEndgame();
        clearFx();
        hideCardPop();
        S.log = [];
        S.newestLog = null;
        S.cachedPlayerHand = null;
        S.snapshot = null;
        S.prevSnapshot = null;
        S.decision = null;
        S.lastTurnKey = null;
        S.gameIndex = ev.gameIndex;
        $('gameIndex').textContent = ev.gameIndex ?? '–';
        $('enemyBoard').innerHTML = '';
        $('playerBoard').innerHTML = '';
        $('playerHand').innerHTML = '';
        $('enemyHandBacks').innerHTML = '';
        $('historyBar').innerHTML = '';
        $('enemySecrets').innerHTML = '';
        $('enemyManaRow').innerHTML = '';
        $('playerHandNote').textContent = '公开观测';
        $('playerHandNote').classList.remove('stale');
        $('tickerDot').className = 'ticker-dot';
        $('tickerActor').textContent = 'AI';
        $('tickerAction').textContent = '对局载入中…';
        $('tickerValue').textContent = '';
        $('turnBadge').textContent = '回合 –';
        $('activeBadge').textContent = '准备中';
        $('activeBadge').className = 'active-badge';
        $('endTurnText').textContent = '准备中';
        $('endTurnBtn').classList.remove('active');
        $('enemySide').classList.remove('active');
        $('playerSide').classList.remove('active');
        $('enemyWeapon').hidden = true;
        $('playerWeapon').hidden = true;
        break;
      }
      case 'snapshot':
        renderSnapshot(ev.snapshot, { animate: true });
        break;
      case 'decision': {
        const d = ev.decision;
        renderDecision(d);
        if (ev.logLine) {
          const card = d?.card || null;
          const key = card ? rememberCard(card, { stats: showStats(card) ? `${card.atk ?? 0}/${card.hp ?? 0}` : '' }) : null;
          addLog({
            ...ev.logLine,
            type: d?.action?.type || null,
            cardKey: key,
            art: card ? artOf(card) : null,
          });
        }
        break;
      }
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
        applyStatus({ ...(S.status || {}), control: j.control, scores: j.scores || S.status?.scores });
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
    document.addEventListener('mouseover', (e) => {
      const target = e.target.closest?.('[data-pop-key]');
      if (!target) return;
      if (S.popKey === target.dataset.popKey) return;
      showCardPop(target.dataset.popKey, target);
    });
    document.addEventListener('mouseout', (e) => {
      const target = e.target.closest?.('[data-pop-key]');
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