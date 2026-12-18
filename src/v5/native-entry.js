// KAMIDAI v6 · 原生 Android（Rhino）桥接层：全部以 JSON 字符串输入输出，供 Java Canvas UI 调用
import { createBattle, enumerateActions, applyAction, attackersFor, attackTargets, targetsFor, cardCost, refKey } from './engine.js';
import { V5_CARDS, HEROES, STARTER_DECKS, CLASSES, KW_DESC } from './cards.js';
import { chooseAction } from './ai.js';
import { expertChooseAction, estimateWinrate, recommendMove } from './expert.js';
import { CLS_META, RARITY_META, TYPE_NAME, BOARDS } from './ui/meta.js';

if (typeof globalThis !== 'undefined' && !globalThis.structuredClone) globalThis.structuredClone = (o) => JSON.parse(JSON.stringify(o));

let ST = null;
let ENEMY_Q = [];
let REC = null;

function safe(fn, fb) { try { return fn(); } catch (e) { return fb; } }
function parse(s) { if (s == null || s === '') return null; try { return JSON.parse(s); } catch (e) { return null; } }
function R(x) { return JSON.stringify(x); }

function evText(evs) {
  const out = [];
  for (const ev of (evs || [])) {
    switch (ev.type) {
      case 'turn': out.push(ev.side === 'player' ? '—— 你的回合 ——' : '—— 对手回合 ——'); break;
      case 'play': out.push((ev.side === 'player' ? '你' : '对手') + '打出「' + (ev.name || '') + '」'); break;
      case 'heroPower': out.push((ev.side === 'player' ? '你' : '对手') + '使用英雄技能「' + (ev.name || '') + '」'); break;
      case 'attack': out.push((ev.side === 'player' ? '你' : '对手') + '发起攻击'); break;
      case 'damage': out.push((ev.target && ev.target.side === 'player' ? '我方' : '敌方') + '受到 ' + ev.amount + ' 点伤害'); break;
      case 'heal': out.push('恢复 ' + ev.amount + ' 点生命'); break;
      case 'armor': out.push('获得 ' + (ev.amount ?? '') + ' 点护甲'); break;
      case 'summon': out.push((ev.side === 'player' ? '你' : '对手') + '召唤「' + (ev.name || '') + '」'); break;
      case 'death': out.push('「' + (ev.name || '随从') + '」阵亡'); break;
      case 'draw': if (ev.side === 'player') out.push('抽到「' + (ev.name || '') + '」'); break;
      case 'win': out.push(ev.winner === 'player' ? '★ 胜利！' : ev.winner === 'draw' ? '平局' : '败北…'); break;
      default: break;
    }
  }
  return out.slice(0, 3).join(' · ');
}

function mkSide(side) {
  const p = ST.players[side];
  const acts = side === ST.active ? safe(() => enumerateActions(ST, side, { positions: false }), []) : [];
  const playableIdx = {}, targetableIdx = {};
  for (const a of acts) {
    if (a.type === 'play') {
      playableIdx[a.handIndex] = true;
      if (a.target) { (targetableIdx[a.handIndex] = targetableIdx[a.handIndex] || {})[refKey(a.target)] = true; }
    }
  }
  const atkMap = {};
  const attackers = safe(() => attackersFor(ST, side), []);
  for (const at of attackers) {
    const key = refKey(at);
    atkMap[key] = safe(() => attackTargets(ST, side, at), []).map(refKey);
  }
  const hand = p.hand.map((c, i) => {
    const cost = safe(() => cardCost(ST, side, c), c.cost || 0);
    const base = V5_CARDS[c.cardId.replace(/\+$/, '')] || null;
    return {
      i, cardId: c.cardId, name: c.name, cost, baseCost: c.cost, type: c.type, atk: c.atk || 0, hp: c.hp || 0,
      text: c.text || '', playable: !!playableIdx[i], needTarget: !!(c.target || (base && base.target)), targetKeys: Object.keys(targetableIdx[i] || {}),
      kw: c.kw || [], rarity: c.rarity || 'common', cls: c.cls || 'neutral', token: !!c.token,
    };
  });
  const board = p.board.map((u) => ({
    uid: u.uid, cardId: u.cardId, name: u.name, atk: u.atk, hp: u.hp, maxHp: u.maxHp ?? u.hp, cost: u.cost || 0,
    canAtk: !!atkMap[refKey({ type: 'minion', side, uid: u.uid })],
    taunt: !!(u.kw && u.kw.taunt), shield: !!(u.kw && u.kw.divineShield), stealth: !!(u.kw && u.kw.stealth), frozen: !!u.frozen,
    kws: Object.keys(u.kw || {}).filter((k) => u.kw[k]), canTarget: false, text: u.text || '', cls: u.cls || 'neutral',
  }));
  const hp = p.heroPower || { name: '英雄技能', cost: 2, text: '' };
  const hpwTarget = !!(hp && hp.target);
  const hpTargets = hpwTarget && side === 'player' && ST.active === side && !p.heroPowerUsed && p.mana >= hp.cost ? safe(() => targetsFor(ST, side, hp.target), []).map(refKey) : [];
  const loc = p.location && p.location.dur > 0 ? { name: p.location.name, cost: p.location.cost || 0, dur: p.location.dur, text: p.location.text || '', target: !!(p.location.target), ready: !!p.location.ready } : null;
  return {
    heroId: p.heroId || (side === 'player' ? ST.meta?.playerHeroId : ST.meta?.enemyHeroId) || 'warrior', heroName: p.heroName || HEROES[p.heroId]?.name || '',
    hp: p.hp, maxHp: p.maxHp, armor: p.armor || 0, mana: p.mana, maxMana: p.maxMana, overload: p.overload || 0,
    heroPower: { name: hp.name, cost: hp.cost, text: hp.text || '', used: !!p.heroPowerUsed, usable: side === 'player' && ST.active === side && !p.heroPowerUsed && p.mana >= hp.cost && !ST.winner, target: hpwTarget },
    weapon: p.weapon ? { name: p.weapon.name, atk: p.weapon.atk, dur: p.weapon.dur, canAtk: !!atkMap['hero:' + side] } : null,
    deckCount: (p.deck || []).length, handCount: (p.hand || []).length, hand, board, atkMap, hpTargets, location: loc,
    secrets: (p.secrets || []).length, quest: p.quest ? { name: p.quest.name, progress: p.quest.progress || 0 } : null,
  };
}

function snapshot() {
  if (!ST) return R({ error: 'no battle' });
  let me = null, foe = null;
  try { me = mkSide('player'); foe = mkSide('enemy'); } catch (e) { return R({ error: String(e && e.message || e) }); }
  const themeIdx = Math.abs((ST.boardTheme ?? 0)) % BOARDS.length;
  const bd = BOARDS[themeIdx] || BOARDS[0];
  return R({
    turn: ST.turn, active: ST.active, winner: ST.winner || null, player: me, enemy: foe,
    board: { id: bd.id, name: bd.name, accent: bd.accent, img: bd.img || '' },
    myTurn: ST.active === 'player' && !ST.winner, rec: REC,
  });
}

const api = {
  heroes() {
    return R(CLASSES.map((id) => {
      const h = HEROES[id] || {}; const m = CLS_META[id] || {};
      return { id, name: h.name || m.name || id, title: h.title || '', story: h.story || '', color: m.color || '#d8b36a', archetype: m.archetype || '', power: h.power ? { name: h.power.name, cost: h.power.cost, text: h.power.text || '' } : null, passive: null, deckSize: (STARTER_DECKS[id] || []).length };
    }));
  },
  start(heroId, enemyHeroId, seed) {
    const s = (Number(seed) || (Date.now() % 1000003)) >>> 0;
    ST = createBattle({ heroId, enemyHeroId, deck: null, playerDeck: STARTER_DECKS[heroId], enemyDeck: STARTER_DECKS[enemyHeroId], seed: s, boardTheme: s });
    ENEMY_Q = []; REC = null;
    return snapshot();
  },
  snap() { return snapshot(); },
  card(cardId) {
    const c = V5_CARDS[String(cardId || '').replace(/\+$/, '')];
    if (!c) return R({ error: 'unknown' });
    const kws = (c.kw || []).map((k) => ({ k, d: KW_DESC[k] || '' }));
    return R({ id: c.id, cardId: c.cardId, name: c.name, cost: c.cost, type: c.type, atk: c.atk || 0, hp: c.hp || 0, dur: c.dur || 0, text: c.text || '', cls: c.cls, rarity: c.rarity || 'common', kws, typeName: TYPE_NAME[c.type] || '卡牌', rarityName: (RARITY_META[c.rarity || 'common'] || {}).name || '', token: !!c.token, spellPower: c.spellPower || 0, windfury: (c.kw || []).includes('windfury') });
  },
  play(arg) {
    const q = parse(arg) || {};
    if (!ST || ST.winner || ST.active !== 'player') return R({ ok: false, msg: '现在不是你的回合' });
    const acts = enumerateActions(ST, 'player', { positions: true });
    const cands = acts.filter((a) => a.type === 'play' && a.handIndex === q.i && refKey(a.target) === refKey(q.target || null));
    let act = null;
    if (cands.length) {
      if (q.pos != null) act = cands.find((a) => !a.target || a.pos === undefined ? true : true) && (cands.find((a) => (a.pos ?? 0) === q.pos) || cands[0]);
      else act = cands.find((a) => a.pos === undefined) || cands[0];
      if (q.pos != null && cands.some((a) => a.pos !== undefined)) { act = cands.find((a) => a.pos === q.pos) || cands.reduce((b, x) => Math.abs((x.pos || 0) - q.pos) < Math.abs((b.pos || 0) - q.pos) ? x : b, cands[0]); }
    }
    if (!act) return R({ ok: false, msg: '无法使用这张牌' });
    const ev = []; applyAction(ST, 'player', act, ev);
    REC = null;
    return R({ ok: true, msg: evText(ev) || ('打出「' + (ST.players.player.hand[q.i]?.name || '') + '」') });
  },
  attack(arg) {
    const q = parse(arg) || {};
    if (!ST || ST.winner || ST.active !== 'player') return R({ ok: false, msg: '现在不是你的回合' });
    const atkRef = q.kind === 'hero' ? { type: 'hero', side: 'player' } : { type: 'minion', side: 'player', uid: Number(q.uid) };
    const tgt = q.target || null;
    const acts = enumerateActions(ST, 'player', { positions: false });
    const act = acts.find((a) => a.type === 'attack' && refKey(a.attacker) === refKey(atkRef) && refKey(a.target) === refKey(tgt));
    if (!act) return R({ ok: false, msg: '不能攻击该目标' });
    const ev = []; applyAction(ST, 'player', act, ev); REC = null;
    return R({ ok: true, msg: evText(ev) || '攻击！' });
  },
  power(arg) {
    const q = parse(arg) || {};
    if (!ST || ST.winner || ST.active !== 'player') return R({ ok: false, msg: '现在不是你的回合' });
    const tgt = q.target || null;
    const acts = enumerateActions(ST, 'player', { positions: false });
    const act = acts.find((a) => a.type === 'heroPower' && refKey(a.target || null) === refKey(tgt));
    if (!act) return R({ ok: false, msg: '无法使用英雄技能' });
    const ev = []; applyAction(ST, 'player', act, ev); REC = null;
    return R({ ok: true, msg: evText(ev) || '英雄技能' });
  },
  endTurn() {
    if (!ST || ST.winner || ST.active !== 'player') return R({ ok: false, msg: '' });
    const ev = []; applyAction(ST, 'player', { type: 'end' }, ev); ENEMY_Q = []; REC = null;
    return R({ ok: true, msg: evText(ev) });
  },
  enemyStep() {
    if (!ST || ST.winner) return R({ done: true, msg: '' });
    if (ST.active !== 'enemy') return R({ done: true, msg: '' });
    if (!ENEMY_Q.length) {
      const a = safe(() => chooseAction(ST, 'enemy', { level: 'fast', fast: true, budget: 8, sequence: true }), { type: 'end' });
      ENEMY_Q = a && a.type === 'seq' ? a.actions.slice() : [a || { type: 'end' }];
    }
    const one = ENEMY_Q.shift() || { type: 'end' };
    const ev = []; applyAction(ST, 'enemy', one, ev);
    if (ST.active === 'enemy' && !ST.winner && (one.type === 'end' || !ENEMY_Q.length)) { ENEMY_Q = []; }
    return R({ done: ST.active !== 'enemy' || !!ST.winner, msg: evText(ev) });
  },
  expert(budgetMs) {
    if (!ST || ST.winner || ST.active !== 'player') return R({ action: 'end', msg: '' });
    let a;
    try { a = expertChooseAction(ST, 'player', { rollouts: 1, candidates: 5, budgetMs: Math.max(40, Number(budgetMs) || 120), maxTurns: 24, maxSteps: 280 }); } catch (e) { a = { type: 'end' }; }
    const ev = []; applyAction(ST, 'player', a, ev); REC = null;
    return R({ action: a.type || 'end', msg: evText(ev) });
  },
  winrate(budgetMs) {
    if (!ST) return '0.5';
    if (ST.winner === 'player') return '1'; if (ST.winner === 'draw') return '0.5'; if (ST.winner) return '0';
    try { return String(estimateWinrate(ST, 'player', { budgetMs: Math.max(30, Number(budgetMs) || 70), samples: 5, maxTurns: 22, maxSteps: 240 }).winrate); } catch (e) { return '0.5'; }
  },
  recommend(budgetMs) {
    if (!ST || ST.winner || ST.active !== 'player') { REC = null; return R({ text: '', action: null }); }
    try {
      const r = recommendMove(ST, 'player', { rollouts: 1, candidates: 5, budgetMs: Math.max(40, Number(budgetMs) || 110), maxTurns: 22, maxSteps: 240 });
      REC = { text: (r.text || '').replace(/^我方/, ''), type: r.action && r.action.type };
      return R(REC);
    } catch (e) { REC = null; return R({ text: '', action: null }); }
  },
  deckView() {
    if (!ST) return R([]);
    const p = ST.players.player;
    const all = [];
    const seen = {};
    const add = (c) => { const key = c.cardId + (c.upgraded ? '+' : '') + (seen[c.cardId + (c.upgraded ? '+' : '')] = (seen[c.cardId + (c.upgraded ? '+' : '')] || 0) + 1); if (!seen[key + '#']) { seen[key + '#'] = 1; all.push({ cardId: c.cardId, name: c.name, cost: c.cost }); } };
    for (const c of (p.deck || [])) add(c);
    for (const c of (p.hand || [])) add(c);
    for (const u of (p.board || [])) if (u.cardId) add({ cardId: u.cardId, name: u.name, cost: u.cost || 0 });
    // Fisher-Yates（每次打开重新乱序）
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = all[i]; all[i] = all[j]; all[j] = t; }
    return R(all);
  },
  boardCount() { return String(BOARDS.length); },
  statusMeta() { return R({}); },
};

globalThis.KMR = api;