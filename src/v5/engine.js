// KAMIDAI v5 · 炉石式回合制对局引擎（纯 ESM，无 DOM，可用于 UI / AI / 训练 / Node 测试）
// 规则口径（完全按炉石）：
//  · 英雄 30 血（可带护甲），后手多 1 张手牌 + 幸运币
//  · 法力水晶每回合 +1、上限 10，回合开始回满
//  · 随从单排最多 7 个，手牌上限 10（超出手牌直接爆掉），牌库抽空后疲劳伤害递增且无视护甲
//  · 随从出场当回合不能攻击（除冲锋 / 突袭），每个随从每回合攻击 1 次（风怒 2 次）
//  · 嘲讽必须先打；潜行不能被选中为目标；圣盾抵消一次伤害；剧毒在造成伤害后消灭随从；
//    吸血按造成的伤害为英雄回血；冻结的随从跳过下一次攻击后解冻；突袭当回合只能打随从
//  · 英雄技能 2 费、每回合一次；武器让英雄可以攻击，攻击后消耗 1 点耐久
//  · 战吼在随从入场后结算；亡语在随从死亡后结算；死亡结算会循环处理直到没有新的死亡
//  · 受伤/治疗/召唤/消灭/冻结/护甲/抽牌/召唤/增益 均产生事件（供 UI 动画与日志）

import { V5_CARDS, HEROES, KW_NAME, CHOSEN_TARGETS } from './cards.js';

export const MAX_MANA = 10;
export const MAX_BOARD = 7;
export const MAX_HAND = 10;
export const HERO_HP = 30;

export const other = (s) => (s === 'player' ? 'enemy' : 'player');
export const refKey = (r) => (r ? (r.type === 'hero' ? `hero:${r.side}` : `minion:${r.side}:${r.uid}`) : '');
export const sameRef = (a, b) => !!a && !!b && refKey(a) === refKey(b);
const minionRef = (u, side) => ({ type: 'minion', side, uid: u.uid });
const heroRef = (side) => ({ type: 'hero', side });

function rand(state) {
  state.rng = (state.rng + 0x6D2B79F5) | 0;
  let t = state.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffle(state, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand(state) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
export function cloneState(state) { return structuredClone(state); }
export function findUnit(state, ref) {
  if (!ref || ref.type !== 'minion') return null;
  return state.players[ref.side].board.find((u) => u.uid === ref.uid) || null;
}

// ------------------------------------------------------------------ 实例化
export function makeCardInstance(state, cardId, upgraded = false) {
  let c = upgraded ? V5_CARDS[cardId + '+'] : null;
  if (!c) c = V5_CARDS[cardId];
  if (!c) throw new Error('v5 unknown card: ' + cardId);
  return {
    uid: state.uid++, cardId: c.id.replace(/\+$/, ''), upgraded: !!c.upgraded, name: c.name, cost: c.cost, type: c.type,
    atk: c.atk || 0, hp: c.hp || 0, dur: c.dur || 0, kw: c.kw || [], effects: c.effects || [], text: c.text, target: c.target || null,
    cls: c.cls, rarity: c.rarity || 'common', token: !!c.token,
    combo: c.combo || [], overload: c.overload || 0, spellPower: c.spellPower || 0, diesAtEnd: !!c.diesAtEnd,
  };
}
function minionFromInstance(inst, justPlayed) {
  const kw = {};
  for (const k of inst.kw || []) kw[k] = true;
  return {
    uid: inst.uid, cardId: inst.cardId, upgraded: inst.upgraded, name: inst.name, cost: inst.cost, cls: inst.cls, rarity: inst.rarity,
    atk: inst.atk, hp: inst.hp, maxHp: inst.hp, kw, effects: inst.effects || [], text: inst.text, spellPower: inst.spellPower || 0,
    justPlayed: !!justPlayed, attacksThisTurn: 0, frozen: false, token: !!inst.token, _poisoned: false, status: {}, diesAtEnd: !!inst.diesAtEnd,
    _origin: { atk: inst.atk, hp: inst.hp, kw: { ...kw }, effects: inst.effects || [], text: inst.text, cardId: inst.cardId },
  };
}
function normalizeDeck(list) {
  return (list || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : { cardId: c.cardId, upgraded: !!c.upgraded }));
}

// ------------------------------------------------------------------ 创建对局
export function createBattle(opts = {}) {
  const seed = (opts.seed ?? 20261217) >>> 0;
  const state = { v: 5, seed, rng: seed || 1, turn: 0, active: 'player', winner: null, uid: 1, events: [], players: {}, boardTheme: opts.boardTheme ?? seed };
  for (const side of ['player', 'enemy']) {
    const heroId = side === 'player' ? (opts.heroId || 'blade') : (opts.enemyHeroId || opts.heroId || 'shrine');
    const hero = HEROES[heroId] || HEROES.blade;
    const maxHp = opts[side + 'MaxHp'] ?? HERO_HP;
    const hp = Math.max(1, Math.min(maxHp, opts[side + 'Hp'] ?? maxHp));
    const deckList = opts[side + 'Deck'] || opts.deck || [];
    const p = {
      side, heroId: hero.id || heroId, heroName: hero.name, hp, maxHp, armor: opts[side + 'Armor'] || 0,
      mana: 0, maxMana: 0, fatigue: 0, deck: shuffle(state, normalizeDeck(deckList)), hand: [], board: [], weapon: null,
      heroPowerUsed: false, heroPower: hero.power, attacksThisTurn: 0, heroAtk: 0, stats: { cardsPlayed: 0 },
      status: {}, overload: 0, locked: 0, cardsPlayedThisTurn: 0, extraMana: opts.extraMana || 0, startHandBonus: opts.startHandBonus || 0,
    };
    if (opts[side + 'Status']) for (const [k, v] of Object.entries(opts[side + 'Status'])) p.status[k] = (p.status[k] || 0) + v;
    state.players[side] = p;
  }
  const p0 = state.players.player, e0 = state.players.enemy;
  if (opts.bothArmor) { p0.armor += opts.bothArmor; e0.armor += opts.bothArmor; }
  if (opts.extraCards) { p0.startHandBonus += opts.extraCards; e0.startHandBonus += opts.extraCards; }
  for (let i = 0; i < 3 + p0.startHandBonus; i++) drawCard(state, 'player', null, true);
  for (let i = 0; i < 4 + e0.startHandBonus; i++) drawCard(state, 'enemy', null, true);
  addToHand(state, 'enemy', makeCardInstance(state, 'coin', false));
  beginTurn(state, 'player', []);
  return state;
}

function addToHand(state, side, inst) {
  const p = state.players[side];
  if (p.hand.length >= MAX_HAND) return false; // 爆牌
  p.hand.push(inst);
  return true;
}

function drawCard(state, side, events, silent = false) {
  const p = state.players[side];
  if (state.winner) return;
  if (!p.deck.length) {
    p.fatigue += 1;
    p.hp -= p.fatigue; // 疲劳伤害无视护甲
    if (events) events.push({ type: 'fatigue', side, amount: p.fatigue });
    updateWinner(state, events);
    return;
  }
  const next = p.deck.pop();
  const inst = makeCardInstance(state, next.cardId, next.upgraded);
  if (p.hand.length >= MAX_HAND) { if (events && !silent) events.push({ type: 'burn', side, name: inst.name }); return; }
  p.hand.push(inst);
  if (events && !silent) events.push({ type: 'draw', side, cardId: inst.cardId, uid: inst.uid, name: inst.name, upgraded: inst.upgraded, handIndex: p.hand.length - 1 });
}
function drawCards(state, side, n, events) { for (let i = 0; i < n; i++) { if (state.winner) break; drawCard(state, side, events, false); } }

// ------------------------------------------------------------------ 回合流程
function beginTurn(state, side, events) {
  const p = state.players[side];
  state.active = side;
  state.turn += 1;
  p.maxMana = Math.min(MAX_MANA, p.maxMana + 1 + (p.extraMana || 0));
  p.locked = p.overload || 0;
  p.overload = 0;
  p.mana = Math.max(0, p.maxMana - p.locked);
  p.heroPowerUsed = false;
  p.attacksThisTurn = 0;
  p.heroAtk = 0;
  p.cardsPlayedThisTurn = 0;
  for (const u of p.board) { u.justPlayed = false; u.attacksThisTurn = 0; }
  if (events) events.push({ type: 'turn', side, turn: state.turn });
  // 杀戮尖塔式状态：回合开始时结算
  const st = p.status || (p.status = {});
  if (st.poison > 0) {
    const d = st.poison; p.hp -= d; st.poison -= 1;
    if (events) events.push({ type: 'poison', side, amount: d, target: { type: 'hero', side } });
    updateWinner(state, events);
  }
  if (st.regen > 0) { healCharacter(state, heroRef(side), st.regen, events); st.regen -= 1; }
  if (st.ritual > 0) { st.str = (st.str || 0) + st.ritual; if (events) events.push({ type: 'status', side, status: 'str', amount: st.ritual }); }
  if (st.plating > 0) { const gain = Math.max(0, st.plating + (st.dex || 0)); p.armor += gain; st.plating -= 1; if (events) events.push({ type: 'armor', side, amount: gain, total: p.armor }); }
  for (const k of Object.keys(st)) if (!st[k]) delete st[k];
  if (p.locked > 0 && events) events.push({ type: 'overload', side, amount: p.locked });
  drawCard(state, side, events, false);
}
function endTurn(state, events) {
  if (state.winner) return;
  const side = state.active;
  for (const u of state.players[side].board) if (u.frozen) u.frozen = false; // 冻结的随从错过一次攻击后解冻
  // 「回合结束时死亡」的随从（如死亡骑士英雄技能召唤的食尸鬼）
  const dying = state.players[side].board.filter((u) => u.diesAtEnd);
  if (dying.length) { for (const u of dying) u.hp = 0; checkDeaths(state, events); if (state.winner) return; }
  const st = state.players[side].status || {};
  for (const k of ['weak', 'vuln', 'frail']) if (st[k] > 0) { st[k] -= 1; if (!st[k]) delete st[k]; }
  if (state.winner) return;
  beginTurn(state, other(side), events);
}

export function updateWinner(state, events) {
  // 允许「先判一方死亡、随后另一方也被同一次法术打死」升级为平局（炉石同时结算）
  const a = state.players.player.hp <= 0, b = state.players.enemy.hp <= 0;
  const w = a && b ? 'draw' : a ? 'enemy' : b ? 'player' : null;
  if (!w || state.winner === w) return;
  state.winner = w;
  if (events) events.push({ type: 'win', winner: w });
}

// ------------------------------------------------------------------ 伤害 / 治疗 / 死亡
function healCharacter(state, ref, amount, events) {
  if (!amount || amount <= 0) return 0;
  if (ref.type === 'hero') {
    const p = state.players[ref.side];
    const before = p.hp; p.hp = Math.min(p.maxHp, p.hp + amount);
    const healed = p.hp - before;
    if (healed > 0 && events) events.push({ type: 'heal', target: ref, amount: healed });
    return healed;
  }
  const u = findUnit(state, ref); if (!u) return 0;
  const before = u.hp; u.hp = Math.min(u.maxHp, u.hp + amount);
  const healed = u.hp - before;
  if (healed > 0 && events) events.push({ type: 'heal', target: ref, amount: healed });
  return healed;
}

function damageCharacter(state, ref, amount, opts = {}) {
  const events = opts.events;
  if (!amount || amount <= 0) return 0;
  let dealt = 0;
  if (ref.type === 'hero') {
    const p = state.players[ref.side];
    if (p.status && p.status.vuln > 0) amount = Math.floor(amount * 1.5);
    const absorbed = Math.min(p.armor, amount);
    p.armor -= absorbed;
    dealt = amount - absorbed;
    p.hp -= dealt;
    if (events) events.push({ type: 'damage', target: ref, amount: dealt, absorbed });
  } else {
    const u = findUnit(state, ref); if (!u) return 0;
    if (u.kw && u.kw.divineShield) {
      u.kw = { ...u.kw, divineShield: false };
      if (events) events.push({ type: 'shield', target: ref });
      return 0; // 圣盾抵消，无伤害、不触发剧毒/吸血
    }
    if (u.status && u.status.vuln > 0) amount = Math.floor(amount * 1.5);
    u.hp -= amount; dealt = amount;
    if (opts.source && opts.source.kw && opts.source.kw.poisonous && amount > 0) u._poisoned = true;
    if (events) events.push({ type: 'damage', target: ref, amount, poison: !!(opts.source && opts.source.kw && opts.source.kw.poisonous) });
  }
  if (dealt > 0 && opts.source && opts.source.kw && opts.source.kw.lifesteal && opts.sourceSide) {
    const healed = healCharacter(state, heroRef(opts.sourceSide), dealt, events);
    if (healed > 0 && events) events.push({ type: 'lifesteal', side: opts.sourceSide, amount: healed });
  }
  updateWinner(state, events);
  return dealt;
}

export function spellPowerOf(state, side) {
  let sp = 0;
  for (const u of state.players[side].board) if (u.kw && u.kw.spellDamage) sp += (u.spellPower || 1);
  return sp;
}

function checkDeaths(state, events) {
  let guard = 0;
  while (guard++ < 16) {
    const dead = [];
    for (const side of ['player', 'enemy']) {
      for (const u of state.players[side].board) if (u.hp <= 0 || u._poisoned) dead.push({ side, u });
    }
    if (!dead.length) break;
    for (const side of ['player', 'enemy']) state.players[side].board = state.players[side].board.filter((u) => !(u.hp <= 0 || u._poisoned));
    for (const { side, u } of dead) {
      if (events) events.push({ type: 'death', side, uid: u.uid, name: u.name, cardId: u.cardId });
      for (const e of (u.effects || []).filter((x) => x.trigger === 'deathrattle')) {
        resolveEffect(state, e, { side, source: u, target: null, events });
      }
      // 复生：第一次死亡后以 1 点生命复活（回到原牌面，不带复生）
      if (u.kw && u.kw.reborn && !u._reborned) {
        const p = state.players[side];
        if (p.board.length < MAX_BOARD) {
          const kw = { ...u.kw }; delete kw.reborn;
          const orig = u._origin || {};
          const nu = {
            ...u, uid: state.uid++, hp: 1, maxHp: 1, atk: orig.atk ?? u.atk, kw,
            justPlayed: true, attacksThisTurn: 0, frozen: false, _poisoned: false, _reborned: true,
            status: {}, effects: orig.effects || u.effects || [], text: orig.text ?? u.text, cardId: orig.cardId || u.cardId,
          };
          p.board.push(nu);
          if (events) events.push({ type: 'reborn', side, uid: nu.uid, name: nu.name, cardId: nu.cardId });
        }
      }
    }
  }
  updateWinner(state, events);
}

// ------------------------------------------------------------------ 目标与效果
export function targetsFor(state, side, kind) {
  const foe = other(side), me = state.players[side], en = state.players[foe];
  const mr = (u, sd) => minionRef(u, sd);
  switch (kind) {
    case 'enemyMinion': return en.board.filter((u) => !u.kw.stealth).map((u) => mr(u, foe));
    case 'friendlyMinion': return me.board.map((u) => mr(u, side));
    case 'anyMinion': return [...me.board.map((u) => mr(u, side)), ...en.board.filter((u) => !u.kw.stealth).map((u) => mr(u, foe))];
    case 'anyCharacter': return [...me.board.map((u) => mr(u, side)), heroRef(side), ...en.board.filter((u) => !u.kw.stealth).map((u) => mr(u, foe)), heroRef(foe)];
    case 'friendlyCharacter': return [...me.board.map((u) => mr(u, side)), heroRef(side)];
    case 'enemyCharacter': return [...en.board.filter((u) => !u.kw.stealth).map((u) => mr(u, foe)), heroRef(foe)];
    default: return [];
  }
}

function targetsOfEffect(state, t, ctx) {
  const side = ctx.side, foe = other(side), me = state.players[side], en = state.players[foe];
  switch (t) {
    case 'self': return ctx.source ? [minionRef(ctx.source, side)] : [];
    case 'enemyHero': return [heroRef(foe)];
    case 'friendlyHero': return [heroRef(side)];
    case 'randomEnemyMinion': { const b = en.board; return b.length ? [minionRef(b[Math.floor(rand(state) * b.length)], foe)] : []; }
    case 'randomFriendlyMinion': { const b = me.board; return b.length ? [minionRef(b[Math.floor(rand(state) * b.length)], side)] : []; }
    case 'randomEnemyCharacter': { const b = [...en.board.map((u) => minionRef(u, foe)), heroRef(foe)]; return [b[Math.floor(rand(state) * b.length)]]; }
    case 'randomFriendlyCharacter': { const b = [...me.board.map((u) => minionRef(u, side)), heroRef(side)]; return [b[Math.floor(rand(state) * b.length)]]; }
    case 'allEnemyMinions': return en.board.map((u) => minionRef(u, foe));
    case 'allFriendlyMinions': return me.board.map((u) => minionRef(u, side));
    case 'allMinions': return [...me.board.map((u) => minionRef(u, side)), ...en.board.map((u) => minionRef(u, foe))];
    case 'otherFriendlyMinions': return me.board.filter((u) => u !== ctx.source).map((u) => minionRef(u, side));
    case 'otherMinions': return [...me.board.filter((u) => u !== ctx.source).map((u) => minionRef(u, side)), ...en.board.filter((u) => u !== ctx.source).map((u) => minionRef(u, foe))];
    case 'allEnemyCharacters': return [...en.board.map((u) => minionRef(u, foe)), heroRef(foe)];
    case 'allFriendlyCharacters': return [...me.board.map((u) => minionRef(u, side)), heroRef(side)];
    case 'allCharacters': return [...me.board.map((u) => minionRef(u, side)), heroRef(side), ...en.board.map((u) => minionRef(u, foe)), heroRef(foe)];
    default: return ctx.target ? [ctx.target] : [];
  }
}

export function resolveEffect(state, e, ctx) {
  const events = ctx.events || null;
  const side = ctx.side;
  const targets = targetsOfEffect(state, e.t, ctx);
  switch (e.op) {
    case 'damage': {
      let amt = e.v || 0;
      if (ctx.spell) amt += spellPowerOf(state, side);
      for (const tg of targets) damageCharacter(state, tg, amt, { events, source: ctx.source, sourceSide: side });
      break;
    }
    case 'heal':
      for (const tg of targets) healCharacter(state, tg, e.v, events);
      break;
    case 'draw':
      drawCards(state, side, e.v || 1, events);
      break;
    case 'buff':
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        const a = e.x?.atk || 0, h = e.x?.hp || 0;
        u.atk += a; u.maxHp += h; u.hp += h;
        if (events) events.push({ type: 'buff', target: tg, atk: a, hp: h });
      }
      break;
    case 'summon': {
      const p = state.players[side];
      const n = e.v || 1;
      for (let i = 0; i < n; i++) {
        if (p.board.length >= MAX_BOARD) break;
        const inst = makeCardInstance(state, e.cardId, false);
        const u = minionFromInstance(inst, false); // 召唤的随从视为已就绪？炉石中召唤的随从当回合不能攻击 → justPlayed true
        u.justPlayed = true;
        let at = p.board.length;
        if (ctx.source) { const si = p.board.indexOf(ctx.source); if (si >= 0) at = si + 1 + i; }
        at = Math.max(0, Math.min(p.board.length, at));
        p.board.splice(at, 0, u);
        if (events) events.push({ type: 'summon', side, uid: u.uid, cardId: u.cardId, name: u.name });
      }
      break;
    }
    case 'destroy':
      for (const tg of targets) {
        if (tg.type === 'hero') { state.players[tg.side].hp = 0; }
        else { const u = findUnit(state, tg); if (u) u.hp = 0; } // 消灭无视圣盾
        if (events) events.push({ type: 'destroy', target: tg });
      }
      updateWinner(state, events);
      break;
    case 'freeze':
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (u && !u.frozen) { u.frozen = true; if (events) events.push({ type: 'freeze', target: tg }); }
      }
      break;
    case 'armor': {
      const p = state.players[side];
      let gain = (e.v || 0) + (p.status?.dex || 0);
      if (p.status?.frail > 0) gain = Math.max(1, Math.floor(gain * 0.75));
      p.armor += gain;
      if (events) events.push({ type: 'armor', side, amount: gain, total: p.armor });
      break;
    }
    case 'heroAtk': {
      const p = state.players[side];
      p.heroAtk = (p.heroAtk || 0) + (e.v || 1);
      if (events) events.push({ type: 'heroAtk', side, amount: e.v || 1, total: p.heroAtk });
      break;
    }
    case 'status': {
      if (!e.status) break;
      for (const tg of targets) {
        if (tg.type === 'hero') {
          const t = state.players[tg.side]; if (!t.status) t.status = {};
          t.status[e.status] = (t.status[e.status] || 0) + (e.v || 0);
          if (events) events.push({ type: 'status', target: tg, side: tg.side, status: e.status, amount: e.v || 0 });
        } else {
          const u = findUnit(state, tg); if (!u) continue;
          if (!u.status) u.status = {};
          u.status[e.status] = (u.status[e.status] || 0) + (e.v || 0);
          if (events) events.push({ type: 'status', target: tg, side: tg.side, status: e.status, amount: e.v || 0 });
        }
      }
      break;
    }
    case 'buffWeapon': {
      const p = state.players[side];
      if (p.weapon) {
        if (e.v) p.weapon.atk += e.v;
        if (e.dur) { p.weapon.dur += e.dur; p.weapon.maxDur += e.dur; }
        if (events) events.push({ type: 'buffWeapon', side, atk: e.v || 0, dur: e.dur || 0 });
      }
      break;
    }
    case 'mana': {
      const p = state.players[side]; p.mana = Math.min(MAX_MANA, p.mana + e.v);
      if (events) events.push({ type: 'mana', side, amount: e.v });
      break;
    }
    case 'equip': {
      const c = V5_CARDS[e.cardId]; if (!c) break;
      state.players[side].weapon = { cardId: c.id, upgraded: false, name: c.name, atk: c.atk, dur: c.dur, maxDur: c.dur };
      if (events) events.push({ type: 'equip', side, name: c.name, atk: c.atk, dur: c.dur });
      break;
    }
    case 'addKw':
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        if (!u.kw[e.kw]) { u.kw = { ...u.kw, [e.kw]: true }; if (events) events.push({ type: 'keyword', target: tg, kw: e.kw }); }
      }
      break;
    default: break;
  }
}

// ------------------------------------------------------------------ 出牌 / 攻击 / 英雄技能
function playCard(state, side, action, events) {
  const p = state.players[side];
  const inst = p.hand[action.handIndex];
  if (!inst || state.winner) return false;
  if (inst.cost > p.mana) return false;
  if (inst.type === 'minion' && p.board.length >= MAX_BOARD) return false;
  if (inst.target) {
    const ok = targetsFor(state, side, inst.target).some((t) => sameRef(t, action.target));
    if (!ok) return false;
  }
  p.mana -= inst.cost;
  p.hand.splice(action.handIndex, 1);
  p.stats.cardsPlayed += 1;
  const comboActive = (inst.combo && inst.combo.length) && (p.cardsPlayedThisTurn || 0) > 0;
  p.cardsPlayedThisTurn = (p.cardsPlayedThisTurn || 0) + 1;
  if (inst.overload) p.overload = (p.overload || 0) + inst.overload;
  events.push({ type: 'play', side, cardId: inst.cardId, name: inst.name, upgraded: inst.upgraded, type2: inst.type, uid: inst.uid, combo: !!comboActive });
  if (inst.type === 'minion') {
    const u = minionFromInstance(inst, true);
    const pos = Math.max(0, Math.min(p.board.length, action.pos == null ? p.board.length : action.pos));
    p.board.splice(pos, 0, u);
    for (const e of (u.effects || []).filter((x) => x.trigger === 'battlecry')) resolveEffect(state, e, { side, source: u, target: action.target || null, events });
    if (comboActive) {
      events.push({ type: 'combo', side, name: inst.name });
      for (const e of inst.combo) resolveEffect(state, e, { side, source: u, target: action.target || null, events });
    }
    checkDeaths(state, events);
  } else if (inst.type === 'spell') {
    for (const e of (inst.effects || []).filter((x) => x.trigger === 'spell')) resolveEffect(state, e, { side, source: null, target: action.target || null, events, spell: true });
    if (comboActive) {
      events.push({ type: 'combo', side, name: inst.name });
      for (const e of inst.combo) resolveEffect(state, e, { side, source: null, target: action.target || null, events, spell: true });
    }
    checkDeaths(state, events);
  } else if (inst.type === 'weapon') {
    p.weapon = { cardId: inst.cardId, upgraded: inst.upgraded, name: inst.name, atk: inst.atk, dur: inst.dur, maxDur: inst.dur };
    for (const e of (inst.effects || []).filter((x) => x.trigger === 'battlecry')) resolveEffect(state, e, { side, source: null, target: action.target || null, events });
    if (comboActive) {
      events.push({ type: 'combo', side, name: inst.name });
      for (const e of inst.combo) resolveEffect(state, e, { side, source: null, target: action.target || null, events });
    }
    checkDeaths(state, events);
  }
  return true;
}

export function attackersFor(state, side) {
  const p = state.players[side];
  const list = [];
  for (const u of p.board) {
    if (u.atk <= 0 || u.frozen) continue;
    const max = u.kw.windfury ? 2 : 1;
    if ((u.attacksThisTurn || 0) >= max) continue;
    if (u.justPlayed && !u.kw.charge && !u.kw.rush) continue;
    list.push({ type: 'minion', uid: u.uid });
  }
  const hasWeapon = !!(p.weapon && p.weapon.atk > 0 && p.weapon.dur > 0);
  if ((hasWeapon || (p.heroAtk || 0) > 0) && (p.attacksThisTurn || 0) < 1) list.push({ type: 'hero' });
  return list;
}

export function attackTargets(state, side, attacker) {
  if (!attacker) return [];
  const foe = other(side);
  const eb = state.players[foe].board;
  const minions = eb.filter((u) => !u.kw.stealth).map((u) => minionRef(u, foe));
  const taunts = [];
  for (const t of minions) { const u = eb.find((x) => x.uid === t.uid); if (u && u.kw.taunt) taunts.push(t); }
  const pool = taunts.length ? taunts : minions;
  const out = [...pool];
  if (attacker.type === 'minion') {
    const a = state.players[side].board.find((u) => u.uid === attacker.uid);
    if (!a) return [];
    // 突袭 / 当回合入场且没有冲锋：只能攻击随从（嘲讽优先仍然生效）
    if (a.justPlayed && !a.kw.charge) return pool.filter((t) => t.type === 'minion');
    if (!taunts.length) out.push(heroRef(foe));
    return out;
  }
  // 英雄攻击
  if (taunts.length) return out;
  out.push(heroRef(foe));
  return out;
}

function executeAttack(state, side, action, events) {
  const p = state.players[side];
  const foe = other(side);
  const tgtRef = action.target;
  if (!tgtRef || state.winner) return false;
  const legal = attackTargets(state, side, action.attacker).some((t) => sameRef(t, tgtRef));
  if (!legal) return false;
  if (action.attacker.type === 'minion') {
    const a = p.board.find((u) => u.uid === action.attacker.uid);
    if (!a) return false;
    const tgt = tgtRef.type === 'hero' ? null : findUnit(state, tgtRef);
    if (tgtRef.type === 'minion' && !tgt) return false;
    a.attacksThisTurn = (a.attacksThisTurn || 0) + 1;
    if (a.kw.stealth) a.kw = { ...a.kw, stealth: false }; // 潜行随从攻击后显形
    events.push({ type: 'attack', attacker: minionRef(a, side), target: tgtRef });
    const foeP = state.players[foe];
    let dmg = a.atk + (p.status?.str || 0) + (a.status?.str || 0);
    if ((p.status?.weak || 0) > 0 || (a.status?.weak || 0) > 0) dmg = Math.floor(dmg * 0.75);
    damageCharacter(state, tgtRef, dmg, { events, source: a, sourceSide: side });
    if (tgt && tgt.atk > 0) {
      let ret = tgt.atk + (foeP.status?.str || 0) + (tgt.status?.str || 0);
      if ((foeP.status?.weak || 0) > 0 || (tgt.status?.weak || 0) > 0) ret = Math.floor(ret * 0.75);
      damageCharacter(state, minionRef(a, side), ret, { events, source: tgt, sourceSide: foe });
    }
    if (tgtRef.type === 'hero' && (foeP.status?.thorns || 0) > 0) damageCharacter(state, minionRef(a, side), foeP.status.thorns, { events });
    checkDeaths(state, events);
    return true;
  }
  // 英雄攻击
  if (action.attacker.type === 'hero') {
    const hasWeapon = !!(p.weapon && p.weapon.atk > 0 && p.weapon.dur > 0);
    const bonusAtk = p.heroAtk || 0;
    if ((!hasWeapon && bonusAtk <= 0) || (p.attacksThisTurn || 0) >= 1) return false;
    const tgt = tgtRef.type === 'hero' ? null : findUnit(state, tgtRef);
    if (tgtRef.type === 'minion' && !tgt) return false;
    const foeP = state.players[foe];
    let wAtk = (hasWeapon ? p.weapon.atk : bonusAtk) + (hasWeapon ? bonusAtk : 0) + (p.status?.str || 0);
    if ((p.status?.weak || 0) > 0) wAtk = Math.floor(wAtk * 0.75);
    if (hasWeapon) { p.weapon.dur -= 1; if (p.weapon.dur <= 0) { events.push({ type: 'weaponBreak', side }); p.weapon = null; } }
    p.heroAtk = 0;
    p.attacksThisTurn = (p.attacksThisTurn || 0) + 1;
    events.push({ type: 'attack', attacker: { type: 'hero', side }, target: tgtRef });
    damageCharacter(state, tgtRef, wAtk, { events, source: null, sourceSide: side });
    if (tgt && tgt.atk > 0) {
      let ret = tgt.atk + (foeP.status?.str || 0) + (tgt.status?.str || 0);
      if ((foeP.status?.weak || 0) > 0) ret = Math.floor(ret * 0.75);
      damageCharacter(state, heroRef(side), ret, { events });
    }
    if (tgtRef.type === 'hero' && (foeP.status?.thorns || 0) > 0) damageCharacter(state, heroRef(side), foeP.status.thorns, { events });
    checkDeaths(state, events);
    return true;
  }
  return false;
}

function useHeroPower(state, side, action, events) {
  const p = state.players[side];
  const hpw = p.heroPower;
  if (p.heroPowerUsed || p.mana < hpw.cost || state.winner) return false;
  if (hpw.target) {
    const ok = targetsFor(state, side, hpw.target).some((t) => sameRef(t, action.target));
    if (!ok) return false;
  }
  p.mana -= hpw.cost;
  p.heroPowerUsed = true;
  events.push({ type: 'heroPower', side, name: hpw.name });
  for (const e of hpw.fx) resolveEffect(state, e, { side, source: null, target: action.target || null, events });
  checkDeaths(state, events);
  return true;
}

// ------------------------------------------------------------------ 合法动作
export function enumerateActions(state, side = state.active, opts = {}) {
  if (state.winner || side !== state.active) return [];
  const p = state.players[side];
  const acts = [];
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.cost > p.mana) continue;
    if (c.type === 'minion' && p.board.length >= MAX_BOARD) continue;
    if (c.target) {
      for (const t of targetsFor(state, side, c.target)) {
        if (c.type === 'minion' && opts.positions !== false) { for (let pos = 0; pos <= p.board.length; pos++) acts.push({ type: 'play', handIndex: i, target: t, pos }); }
        else acts.push({ type: 'play', handIndex: i, target: t });
      }
    } else if (c.type === 'minion' && opts.positions !== false) {
      for (let pos = 0; pos <= p.board.length; pos++) acts.push({ type: 'play', handIndex: i, pos });
    } else acts.push({ type: 'play', handIndex: i });
  }
  if (!p.heroPowerUsed && p.mana >= p.heroPower.cost) {
    if (p.heroPower.target) { for (const t of targetsFor(state, side, p.heroPower.target)) acts.push({ type: 'heroPower', target: t }); }
    else acts.push({ type: 'heroPower' });
  }
  for (const a of attackersFor(state, side)) {
    for (const t of attackTargets(state, side, a)) acts.push({ type: 'attack', attacker: a, target: t });
  }
  acts.push({ type: 'end' });
  return acts;
}

export function applyAction(state, side, action, events = null) {
  const ev = events || [];
  if (state.winner || !action || side !== state.active) return state;
  if (action.type === 'end') { endTurn(state, ev); return state; }
  if (action.type === 'play') playCard(state, side, action, ev);
  else if (action.type === 'attack') executeAttack(state, side, action, ev);
  else if (action.type === 'heroPower') useHeroPower(state, side, action, ev);
  return state;
}

// ------------------------------------------------------------------ 文本
export function describeAction(state, side, action) {
  if (!action) return '';
  if (action.type === 'end') return `${side === 'player' ? '我方' : '敌方'}结束回合`;
  if (action.type === 'play') {
    const p = state.players[side]; const c = p.hand[action.handIndex]; if (!c) return '出牌';
    return `${side === 'player' ? '我方' : '敌方'}打出【${c.name}】`;
  }
  if (action.type === 'heroPower') return `${side === 'player' ? '我方' : '敌方'}使用英雄技能【${state.players[side].heroPower.name}】`;
  if (action.type === 'attack') {
    const p = state.players[side];
    const aName = action.attacker.type === 'hero' ? (p.weapon?.name || '英雄') : (p.board.find((u) => u.uid === action.attacker.uid)?.name || '随从');
    const foe = other(side);
    const tName = action.target.type === 'hero' ? '敌方英雄' : (state.players[foe].board.find((u) => u.uid === action.target.uid)?.name || '随从');
    return `${aName} 攻击 ${tName}`;
  }
  return '';
}

export function keywordList(unit) {
  return Object.keys(unit.kw || {}).filter((k) => unit.kw[k]).sort((a, b) => Object.keys(KW_NAME).indexOf(a) - Object.keys(KW_NAME).indexOf(b));
}

// 供药水 / 事件 / 外部脚本复用的一次性效果结算
export function applyEffects(state, side, fx, target = null, events = null) {
  for (const e of fx) resolveEffect(state, e, { side, source: null, target, events });
  checkDeaths(state, events);
}

export { V5_CARDS, HEROES, KW_NAME, CHOSEN_TARGETS };