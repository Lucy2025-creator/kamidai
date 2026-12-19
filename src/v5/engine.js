// KAMIDAI v5.6 · 炉石式回合制对局引擎（纯 ESM，无 DOM，可用于 UI / AI / 训练 / Node 测试）
// 规则口径（完全按炉石）：
//  · 英雄 30 血（可带护甲），后手多 1 张手牌 + 幸运币
//  · 法力水晶每回合 +1、上限 10（卡牌可改写上限），回合开始回满
//  · 随从单排最多 7 个，手牌上限 10（超出手牌直接爆掉），牌库抽空后疲劳伤害递增且无视护甲
//  · 随从出场当回合不能攻击（除冲锋 / 突袭），每个随从每回合攻击 1 次（风怒 2 次）
//  · 嘲讽必须先打；潜行不能被选中为目标；圣盾抵消一次伤害；剧毒在造成伤害后消灭随从；
//    吸血按造成的伤害为英雄回血；冻结的随从跳过下一次攻击后解冻；突袭当回合只能打随从
//  · v5.6 全量炉石效果：战吼/亡语/连击/流放/法术迸发/奥秘/任务/英雄牌/地标/泰坦/磁力/可交易/
//    光环（属性与减费）/ 回合与事件触发器 / 条件 / 发现 / 变形 / 沉默 / 控制 / 复活 / 复制 / 随机施法 等
import { V5_CARDS, V5_CARD_LIST, HEROES, KW_NAME, CHOSEN_TARGETS, deckRuleInfo } from './cards.js';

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
function pickRand(state, arr) { return arr[Math.floor(rand(state) * arr.length)]; }
// 快速深拷贝（对局状态均为纯 JSON 数据）：比 structuredClone 快约 5 倍，专家 AI 推演与训练提速
function fastClone(o) {
  if (o === null || typeof o !== 'object') return o;
  if (Array.isArray(o)) { const n = o.length, a = new Array(n); for (let i = 0; i < n; i++) a[i] = fastClone(o[i]); return a; }
  const r = {}; for (const k in o) r[k] = fastClone(o[k]); return r;
}
export function cloneState(state) { return fastClone(state); }
export function findUnit(state, ref) {
  if (!ref || ref.type !== 'minion') return null;
  return state.players[ref.side].board.find((u) => u.uid === ref.uid) || null;
}

// ------------------------------------------------------------------ 实例化
export function makeCardInstance(state, cardId, upgraded = false) {
  let c = upgraded ? V5_CARDS[cardId + '+'] : null;
  if (!c) c = V5_CARDS[cardId];
  if (!c) {
    // 动态衍生物（dyn_*，例如随机召唤的野兽等）不在卡表中：构造一个等价的白板实例，保证不会中断对局
    const nm = String(cardId || '').replace(/^dyn_/, '');
    c = { id: String(cardId || ('dyn_' + nm)), name: nm || '衍生物', cost: 0, type: 'minion', atk: 1, hp: 1, text: '', kw: [], effects: [], cls: 'token', rarity: 'common', token: true };
  }
  const inst = {
    uid: state.uid++, cardId: c.id.replace(/\+$/, ''), upgraded: !!c.upgraded, name: c.name, cost: c.cost, type: c.type,
    atk: c.atk || 0, hp: c.hp || 0, dur: c.dur || 0, kw: [...(c.kw || [])], effects: c.effects || [], text: c.text, target: c.target || null,
    cls: c.cls, rarity: c.rarity || 'common', token: !!c.token,
    combo: c.combo || [], overload: c.overload || 0, spellPower: c.spellPower || 0, diesAtEnd: !!c.diesAtEnd,
  };
  if (c.chooseOne?.length) inst.chooseOne = c.chooseOne;
  if (c.hero) { inst.hero = c.hero; }
  if (c.location) inst.location = c.location;
  if (c.quest) inst.quest = c.quest;
  if (c.secret) inst.secret = true;
  if (c.magnetic) inst.magnetic = true;
  if (c.tradeable) inst.tradeable = true;
  if (c.titan?.length) inst.titan = c.titan;
  if (c.armor) inst.heroArmor = c.armor;
  if (c.race || c.provides) inst.race = c.race || c.provides;
  if (c.colossal) inst.colossal = c.colossal;
  if (c.power) inst.power = c.power;
  if (c.forge) inst.forge = c.forge;
  if (c.dormant) { inst.dormant = true; inst.dormantTurns = c.dormant; }
  if (c.prepare) inst.prepare = true;
  if (c.infuse) { inst.infuseNeed = c.infuse.need; inst.infuseFx = c.infuse.fx || null; inst.infuseAtk = c.infuse.atk || 0; inst.infuseHp = c.infuse.hp || 0; }
  if (c.corrupt) { inst.corrupt = c.corrupt; inst.corruptId = c.corrupt.id || null; inst.corruptFx = c.corrupt.fx || null; inst.corruptAtk = c.corrupt.atk || 0; inst.corruptHp = c.corrupt.hp || 0; }
  return inst;
}
function minionFromInstance(inst, justPlayed) {
  const kw = {};
  for (const k of inst.kw || []) kw[k] = true;
  const baseAtk = inst.atk || 0, baseHp = inst.hp || 0;
  return {
    uid: inst.uid, cardId: inst.cardId, upgraded: inst.upgraded, name: inst.name, cost: inst.cost, cls: inst.cls, rarity: inst.rarity,
    atk: baseAtk, hp: baseHp, maxHp: baseHp, baseAtk, baseHp, buffAtk: 0, buffHp: 0, auraAtk: 0, auraHp: 0, auraKw: {},
    kw, _baseKw: { ...kw }, effects: inst.effects || [], text: inst.text, spellPower: inst.spellPower || 0, race: inst.race || inst.provides || null,
    justPlayed: !!justPlayed, attacksThisTurn: 0, frozen: false, token: !!inst.token, _poisoned: false, diesAtEnd: !!inst.diesAtEnd,
    dormant: !!inst.dormant, dormantTurns: inst.dormantTurns || 0,
    _origin: { atk: baseAtk, hp: baseHp, kw: { ...kw }, effects: inst.effects || [], text: inst.text, cardId: inst.cardId },
  };
}
function makeDynUnit(state, d, fixedSide) {
  const kw = {}; for (const k of d.kw || []) kw[k] = true;
  const atk = Math.max(0, d.atk ?? 0), hp = Math.max(1, d.hp ?? 1);
  const id = d.cardId || ('dyn_' + String(d.name || 'token').replace(/\s+/g, '_'));
  const u = {
    uid: state.uid++, cardId: id, upgraded: false, name: d.name || '衍生物', cost: 0, cls: d.cls || 'token', rarity: 'common', type: 'minion',
    atk, hp, maxHp: hp, baseAtk: atk, baseHp: hp, buffAtk: 0, buffHp: 0, auraAtk: 0, auraHp: 0, auraKw: {}, kw, _baseKw: { ...kw },
    effects: d.effects || [], text: d.text || '', spellPower: 0, justPlayed: true, attacksThisTurn: 0, frozen: false, token: true,
    _poisoned: false, race: d.race || null, _origin: { atk, hp, kw: { ...kw }, effects: d.effects || [], text: d.text || '', cardId: id },
  };
  if (d.charge) { u.justPlayed = false; }
  if (d.dormant) { u.dormant = true; u.dormantTurns = d.dormantTurns || 2; }
  return u;
}
function normalizeDeck(list) {
  return (list || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : { cardId: c.cardId, upgraded: !!c.upgraded, ...(c.cost != null ? { cost: c.cost } : {}) }));
}

// ------------------------------------------------------------------ 创建对局
function makeBattleHeroPower(power, rule) {
  let pw = JSON.parse(JSON.stringify(power || { cost: 2, fx: [], name: '英雄技能', text: '' }));
  if (rule && rule.heroPowerCost != null) pw.cost = rule.heroPowerCost;
  if (rule && rule.upgradePower) {
    pw.name = '强化·' + (pw.name || '英雄技能');
    pw.upgraded = true;
    if (pw.name === '强化·生命分流') {
      pw.fx = [{ op: 'draw', v: 1, t: 'self' }];
      pw.text = '抽1张牌。（强化后不再受到伤害）';
    } else {
      for (const e of pw.fx || []) {
        if (e.op === 'damage' || e.op === 'armor' || e.op === 'heroAtk') e.v = (Number(e.v) || 0) + 1;
        else if (e.op === 'heal') e.v = (Number(e.v) || 0) + 2;
        else if (e.op === 'summon') e.v = Math.max(2, Number(e.v) || 1) + (e.v >= 2 ? 1 : 0);
      }
    }
    const parts = (pw.fx || []).map((e) => {
      if (e.op === 'damage') return `造成${e.v}点伤害`;
      if (e.op === 'armor') return `获得${e.v}点护甲`;
      if (e.op === 'heal') return `恢复${e.v}点生命`;
      if (e.op === 'heroAtk') return `本回合获得+${e.v}攻击力`;
      if (e.op === 'draw') return `抽${e.v}张牌`;
      if (e.op === 'summon') return `召唤${e.v}个随从`;
      if (e.op === 'equip') return '装备武器';
      return '';
    }).filter(Boolean);
    if (parts.length) pw.text = parts.join('，') + '。';
  }
  return pw;
}

export function createBattle(opts = {}) {
  const seed = (opts.seed ?? 20261217) >>> 0;
  const state = { v: 6, seed, rng: seed || 1, turn: 0, active: 'player', winner: null, uid: 1, events: [], players: {}, boardTheme: opts.boardTheme ?? seed, _depth: 0 };
  const ruleOf = {};
  for (const side of ['player', 'enemy']) {
    const heroId = side === 'player' ? (opts.heroId || 'blade') : (opts.enemyHeroId || opts.heroId || 'shrine');
    const hero = HEROES[heroId] || HEROES.blade;
    const rawDeck = (side === 'player' ? (opts.playerDeck || opts.deck) : (opts.enemyDeck || opts.deck)) || [];
    const rule = deckRuleInfo(rawDeck.map((x) => (typeof x === 'string' ? x : (x && x.cardId))));
    ruleOf[side] = rule;
    const maxHp = opts[side + 'MaxHp'] ?? Math.max(HERO_HP, rule.hp || HERO_HP);
    const hp = Math.max(1, Math.min(maxHp, opts[side + 'Hp'] ?? maxHp));
    const deckList = opts[side + 'Deck'] || opts.deck || [];
    const p = {
      side, heroId: hero.id || heroId, heroName: hero.name, hp, maxHp, armor: opts[side + 'Armor'] || 0,
      mana: 0, maxMana: 0, maxManaCap: 10, fatigue: 0, deck: shuffle(state, normalizeDeck(deckList)), hand: [], board: [], weapon: null,
      heroPowerUsed: false, heroPower: makeBattleHeroPower(hero.power, rule), attacksThisTurn: 0, heroAtk: 0, stats: { cardsPlayed: 0 },
      overload: 0, locked: 0, cardsPlayedThisTurn: 0, extraMana: opts.extraMana || 0, startHandBonus: opts.startHandBonus || 0,
      secrets: [], quest: null, location: null, heroCard: null,
      cardsPlayed: [], spellsCast: [], graveyard: [], cardsPlayedThisGame: 0,
      deathsThisGame: 0, deathsThisTurn: 0, spellsThisTurn: 0, heroDamagedThisTurn: 0, extraAttacks: 0, _spellDepth: 0,
      imbueLevel: 0, starship: { atk: 0, hp: 0, built: false }, lastPlayedType: null, lastPlayedRace: null,
      corpses: 0, powerCharges: 1, powerBonus: 0, powerUsedCount: 0, excavateCount: 0, forgedCount: 0,
      lastSpellCost: 0, kindredDouble: false, matchCorrupted: false,
    };
    state.players[side] = p;
  }
  // 裂魂者阿扎莉娜：套牌 20 张 + 开局补入 20 张敌方牌库的复制
  for (const side of ['player', 'enemy']) {
    if (!ruleOf[side] || !ruleOf[side].azalina) continue;
    const p = state.players[side], oe = state.players[other(side)];
    const src = shuffle(state, oe.deck.map((d) => ({ cardId: d.cardId, upgraded: d.upgraded })));
    for (let i = 0; i < 20 && src.length; i++) { const s = src[i % src.length]; p.deck.push(makeCardInstance(state, s.cardId, !!s.upgraded)); }
    shuffle(state, p.deck);
  }
  const p0 = state.players.player, e0 = state.players.enemy;
  if (opts.bothArmor) { p0.armor += opts.bothArmor; e0.armor += opts.bothArmor; }
  if (opts.extraCards) { p0.startHandBonus += opts.extraCards; e0.startHandBonus += opts.extraCards; }
  for (let i = 0; i < 3 + p0.startHandBonus; i++) drawCard(state, 'player', null, true);
  for (let i = 0; i < 4 + e0.startHandBonus; i++) drawCard(state, 'enemy', null, true);
  addToHand(state, 'enemy', makeCardInstance(state, 'coin', false));
  // 任务牌必定进入起手手牌（炉石起手必摸到任务）
  for (const sd of ['player', 'enemy']) {
    const p = state.players[sd];
    const qi = p.deck.findIndex((d) => V5_CARDS[d.cardId]?.quest);
    if (qi >= 0 && p.hand.length < MAX_HAND) { const [q] = p.deck.splice(qi, 1); p.hand.push(makeCardInstance(state, q.cardId, q.upgraded)); }
  }
  // 对战开始时（起手完成前的一次性效果，例如任务 / 起始光环 / 对战开始时效果）
  beginTurn(state, 'player', []);
  // startOfGame triggers
  for (const sd of ['player', 'enemy']) {
    const p = state.players[sd];
    for (const inst of p.hand.slice()) fireHandTriggers(state, sd, inst, 'startOfGame', null);
    for (const inst of p.deck.slice()) fireHandTriggers(state, sd, inst, 'startOfGame', null);
  }
  refreshAuras(state);
  return state;
}

// 手牌/牌库中的「对战开始时」效果（任务等）
function fireHandTriggers(state, side, inst, trigger, events) {
  const c = V5_CARDS[inst.cardId]; if (!c) return;
  if (trigger === 'startOfGame') {
    for (const e of (inst.effects || []).filter((x) => x.trigger === 'startOfGame')) resolveEffect(state, e, { side, source: null, target: null, events });
    if (inst.quest && !state.players[side].quest) {
      state.players[side].quest = { ...inst.quest, cardId: inst.cardId, name: inst.name, progress: 0 };
      const p = state.players[side];
      // 从手牌中移除任务牌（已被置入任务栏）
      p.hand = p.hand.filter((x) => x.uid !== inst.uid);
      if (events) events.push({ type: 'quest', side, name: inst.name });
    }
  }
}

function addToHand(state, side, inst) {
  const p = state.players[side];
  if (p.hand.length >= MAX_HAND) { if (state._evBatch) state._evBatch.push({ type: 'burn', side, name: inst.name }); return false; } // 爆牌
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
  let inst;
  try { inst = makeCardInstance(state, next.cardId, next.upgraded); } catch { return; }
  if (next.cost != null) inst._costSet = next.cost;
  if (p.hand.length >= MAX_HAND) { if (events && !silent) events.push({ type: 'burn', side, name: inst.name }); return; }
  p.hand.push(inst);
  inst._drawnThisTurn = state.turn > 0;
  if (events && !silent) events.push({ type: 'draw', side, cardId: inst.cardId, uid: inst.uid, name: inst.name, upgraded: inst.upgraded, handIndex: p.hand.length - 1 });
  if (!silent && state.turn > 0 && !state._noTriggers) {
    fireTriggers(state, 'onDraw', { side, cardId: inst.cardId, race: V5_CARDS[inst.cardId]?.race || V5_CARDS[inst.cardId]?.provides || null, inst }, events);
  }
}
function drawCards(state, side, n, events) { for (let i = 0; i < n; i++) { if (state.winner) break; drawCard(state, side, events, false); } }

function drawFiltered(state, side, filter, n, events) {
  const p = state.players[side];
  for (let k = 0; k < n; k++) {
    if (state.winner) break;
    let idx = -1;
    for (let i = p.deck.length - 1; i >= 0; i--) {
      const c = V5_CARDS[p.deck[i].cardId];
      if (c && matchFilter(c, filter, state, side)) { idx = i; break; }
    }
    if (idx < 0) break;
    const [next] = p.deck.splice(idx, 1);
    const inst = makeCardInstance(state, next.cardId, next.upgraded);
    if (p.hand.length >= MAX_HAND) { if (events) events.push({ type: 'burn', side, name: inst.name }); continue; }
    p.hand.push(inst);
    if (events) events.push({ type: 'draw', side, cardId: inst.cardId, uid: inst.uid, name: inst.name, upgraded: inst.upgraded, handIndex: p.hand.length - 1 });
    fireTriggers(state, 'onDraw', { side, cardId: inst.cardId, race: V5_CARDS[inst.cardId]?.race || V5_CARDS[inst.cardId]?.provides || null, inst }, events);
  }
}

// ------------------------------------------------------------------ 过滤器 / 牌池
const RACE_KEYS = { mech: 'MECHANICAL', mechanical: 'MECHANICAL', beast: 'BEAST', dragon: 'DRAGON', demon: 'DEMON', pirate: 'PIRATE', totem: 'TOTEM', undead: 'UNDEAD', naga: 'NAGA', elemental: 'ELEMENTAL', quilboar: 'QUILBOAR', all: 'ALL' };
export function raceMatch(card, race) {
  if (!race) return true;
  if (!card) return false;
  const r = String(race).toLowerCase();
  const R = RACE_KEYS[r] || race;
  if (R === 'ALL') return true;
  if (Array.isArray(card.races) && card.races.length) return card.races.includes(R) || card.races.includes(race);
  return card.race === R || card.provides === R || card.race === race || card.provides === race;
}
export function matchFilter(c, f, state = null, side = null) {
  if (!f) return true;
  if (!c) return false;
  if (f.tokenOnly && !c.token) return false;
  if (f.noToken && c.token) return false;
  if (f.type && c.type !== f.type) return false;
  if (f.cls && c.cls !== f.cls) return false;
  if (f.race && !raceMatch(c, f.race)) return false;
  if (f.school && c.school !== f.school) return false;
  if (f.costMax != null && (c.cost || 0) > f.costMax) return false;
  if (f.costMin != null && (c.cost || 0) < f.costMin) return false;
  if (f.costEq != null && (c.cost || 0) !== f.costEq) return false;
  if (f.kw && !(c.kw || []).includes(f.kw)) return false;
  if (f.mech && !(c.mech || c.mechanics || []).includes(f.mech)) return false;
  if (f.legendary && c.rarity !== 'legendary') return false;
  if (f.notLegendary && c.rarity === 'legendary') return false;
  if (f.raceNot && raceMatch(c, f.raceNot)) return false;
  if (f.school2 && c.school !== f.school2) return false;
  if (f.spell && c.type !== 'spell') return false;
  if (f.minion && c.type !== 'minion') return false;
  if (f.notType && c.type === f.notType) return false;
  if (f.otherClass && state && side) {
    const heroCls = state.players[side].heroId;
    if (c.cls === 'neutral' || c.cls === heroCls) return false;
  }
  return true;
}
function poolIds(filter, state = null, side = null) {
  const out = [];
  for (const c of V5_CARD_LIST) {
    if (!c || c.token || c.rarity === 'unused') continue;
    if (c.type !== 'minion' && c.type !== 'spell' && c.type !== 'weapon') continue;
    if (matchFilter(c, filter, state, side)) out.push(c.id);
  }
  return out;
}
function simpleCardValue(c) {
  if (!c) return 0;
  let v = (c.cost || 0) * 1 + (c.atk || 0) + (c.hp || c.dur || 0) * 0.9 + (c.kw?.length || 0) * 0.8 + ((c.effects?.length || 0) * 1.2);
  return v;
}
function genCard(state, side, filter) {
  const pool = poolIds(filter, state, side);
  if (!pool.length) return null;
  const id = pickRand(state, pool);
  return makeCardInstance(state, id, false);
}

// ------------------------------------------------------------------ 关键字 / 光环 / 有效费用
export function cardCost(state, side, inst) {
  if (!inst) return 0;
  if (inst._costSet != null) return Math.max(0, inst._costSet);
  let cost = (inst.cost || 0) + (inst._costMod || 0);
  if (!state || state._noAuras) return Math.max(0, cost);
  for (const sd of ['player', 'enemy']) {
    for (const u of state.players[sd].board) {
      if (!u.effects || !u.effects.length) continue;
      for (const e of u.effects) {
        if (e.trigger !== 'aura') continue;
        let owner = sd;
        if (e.who === 'enemy') owner = other(sd);
        if (e.who !== 'all' && owner !== side) continue;
        if (!auraTargetMatches(e.t, u, inst, owner, state)) continue;
        if (e.op === 'costSet') { cost = Math.min(cost, e.v || 0); continue; }
        if (e.op !== 'costMod') continue;
        cost += (e.v || 0);
      }
    }
  }
  return Math.max(0, Math.min(20, cost));
}
function auraTargetMatches(t, source, target, ownerSide, state) {
  switch (t) {
    case 'handSpells': return target.type === 'spell';
    case 'handMinions': return target.type === 'minion';
    case 'handWeapons': return target.type === 'weapon';
    case 'handSecrets': return target.type === 'spell' && !!target.secret;
    case 'handAll': return true;
    case 'handOtherClass': return ownerSide && target.cls && target.cls !== 'neutral' && target.cls !== state.players[ownerSide].heroId;
    default: return true;
  }
}

function recomputeUnit(u) {
  if (!u) return;
  // 兼容外部手工构造的随从对象（没有 baseAtk/buffAtk 字段）
  if (u.baseAtk == null) {
    u.baseAtk = u.atk ?? 0; u.baseHp = u.maxHp ?? u.hp ?? 1;
    u.buffAtk = 0; u.buffHp = 0; u.auraAtk = u.auraAtk || 0; u.auraHp = u.auraHp || 0; u.auraKw = u.auraKw || {};
    if (!u._baseKw) u._baseKw = { ...(u.kw || {}) };
  }
  const newMaxHp = Math.max(1, (u.baseHp || 0) + (u.buffHp || 0) + (u.auraHp || 0));
  const oldMax = u.maxHp ?? newMaxHp;
  const delta = newMaxHp - oldMax;
  u.maxHp = newMaxHp;
  if (delta) u.hp += delta;
  u.atk = Math.max(0, (u.baseAtk || 0) + (u.buffAtk || 0) + (u.auraAtk || 0));
  const kw = { ...(u._baseKw || {}) };
  for (const k of Object.keys(u.auraKw || {})) if (u.auraKw[k]) kw[k] = true;
  u.kw = kw;
}

function refreshAuras(state) {
  if (!state || state._inAura) return;
  state._inAura = true;
  try {
    const all = [...state.players.player.board, ...state.players.enemy.board];
    for (const u of all) { u.auraAtk = 0; u.auraHp = 0; u.auraKw = {}; }
    const auraEffects = [];
    for (const sd of ['player', 'enemy']) {
      for (const u of state.players[sd].board) {
        if (!u.effects) continue;
        for (const e of u.effects) if (e.trigger === 'aura') auraEffects.push({ e, u, sd });
      }
    }
    for (const { e, u: src, sd } of auraEffects) {
      if (e.op === 'noop') continue;
      if (e.cond && !checkCond(state, e.cond, { side: sd, source: src, target: null })) continue;
      const targets = auraTargets(state, e, src, sd);
      for (const t of targets) {
        if (e.op === 'buff') { t.auraAtk += (e.x?.atk || 0) + (e.v || 0); t.auraHp += (e.x?.hp || 0) + (e.v || 0); }
        else if (e.op === 'addKw' && e.kw) { if (!t._kwBroken || !t._kwBroken[e.kw]) t.auraKw[e.kw] = true; }
      }
    }
    for (const u of all) recomputeUnit(u);
  } finally { state._inAura = false; }
}
function auraTargets(state, e, src, ownerSide) {
  const me = state.players[ownerSide], foe = state.players[other(ownerSide)];
  const t = e.t || 'otherFriendlyMinions';
  switch (t) {
    case 'otherFriendlyMinions': return me.board.filter((u) => u !== src);
    case 'friendlyMinions': return me.board.slice();
    case 'allFriendly': return me.board.slice();
    case 'allMinions': return [...me.board, ...foe.board];
    case 'otherMinions': return [...me.board.filter((u) => u !== src), ...foe.board];
    case 'enemyMinions': return foe.board.slice();
    case 'adjacent': { const i = me.board.indexOf(src); return i < 0 ? [] : [me.board[i - 1], me.board[i + 1]].filter(Boolean); }
    default: {
      const m = /^friendlyRace:(.+)$/.exec(t); if (m) return me.board.filter((u) => u !== src && raceMatch(V5_CARDS[u.cardId] || u, m[1]));
      const m2 = /^otherFriendlyRace:(.+)$/.exec(t); if (m2) return me.board.filter((u) => u !== src && raceMatch(V5_CARDS[u.cardId] || u, m2[1]));
      const m3 = /^friendlyType:(.+)$/.exec(t); if (m3) return me.board.filter((u) => u !== src && (V5_CARDS[u.cardId]?.type || 'minion') === m3[1]);
      return me.board.filter((u) => u !== src);
    }
  }
}

// ------------------------------------------------------------------ 回合流程
function beginTurn(state, side, events) {
  const p = state.players[side];
  state.active = side;
  state.turn += 1;
  p.maxMana = Math.min(p.maxManaCap || MAX_MANA, p.maxMana + 1 + (p.extraMana || 0));
  p.locked = p.overload || 0;
  p.overload = 0;
  p.mana = Math.max(0, p.maxMana - p.locked);
  p.heroPowerUsed = false;
  p.powerUsedCount = 0;
  p.attacksThisTurn = 0;
  p.heroAtk = 0;
  p.cardsPlayedThisTurn = 0;
  p.spellsThisTurn = 0;
  p.deathsThisTurn = 0;
  p.heroDamagedThisTurn = 0;
  p.extraAttacks = 0;
  if (p.location) p.location.ready = true;
  for (const u of p.board) {
    u.justPlayed = false; u.attacksThisTurn = 0; u._spellburstUsed = false;
    if (u.dormant) { u.dormantTurns = (u.dormantTurns || 1) - 1; if (u.dormantTurns <= 0) { u.dormant = false; if (events) events.push({ type: 'wake', side, uid: u.uid, name: u.name }); } }
  }
  for (const h of p.hand) h._drawnThisTurn = false;
  if (events) events.push({ type: 'turn', side, turn: state.turn });
  if (p.locked > 0 && events) events.push({ type: 'overload', side, amount: p.locked });
  drawCard(state, side, events, false);
  if (state.turn > 1 && !state._noTriggers) {
    fireTriggers(state, 'startOfTurn', { side }, events);
    refreshAuras(state);
  }
}
function endTurn(state, events) {
  if (state.winner) return;
  const side = state.active;
  for (const u of state.players[side].board) if (u.frozen) u.frozen = false; // 冻结的随从错过一次攻击后解冻
  // 「回合结束时死亡」的随从（如死亡骑士英雄技能召唤的食尸鬼）
  const dying = state.players[side].board.filter((u) => u.diesAtEnd);
  if (dying.length) { for (const u of dying) u.hp = 0; checkDeaths(state, events); if (state.winner) return; }
  fireTriggers(state, 'endOfTurn', { side }, events);
  if (state.winner) return;
  // 回响 / 双生法术的临时复制在回合结束时消失
  const hp = state.players[side].hand;
  for (let i = hp.length - 1; i >= 0; i--) {
    if (hp[i] && hp[i]._tempCopy) { const nm = hp[i].name || ''; hp.splice(i, 1); if (events) events.push({ type: 'fade', side, name: nm }); }
  }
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
  let healed = 0;
  if (ref.type === 'hero') {
    const p = state.players[ref.side];
    const before = p.hp; p.hp = Math.min(p.maxHp, p.hp + amount);
    healed = p.hp - before;
    const overflow = Math.max(0, amount - (p.maxHp - before));
    if (healed > 0 && events) events.push({ type: 'heal', target: ref, amount: healed });
    if (healed > 0 && state.turn > 0) fireTriggers(state, 'onHeroHeal', { side: ref.side, amount: healed }, events);
    if (overflow > 0 && healed > 0 && state.turn > 0) fireTriggers(state, 'onOverheal', { side: ref.side, amount: overflow }, events);
  } else {
    const u = findUnit(state, ref); if (!u) return 0;
    const before = u.hp; u.hp = Math.min(u.maxHp, u.hp + amount);
    healed = u.hp - before;
    const overflow = Math.max(0, amount - (u.maxHp - before));
    if (healed > 0 && events) events.push({ type: 'heal', target: ref, amount: healed });
    if (healed > 0 && state.turn > 0) fireTriggers(state, 'onHeal', { side: ref.side, target: ref, amount: healed }, events);
    if (overflow > 0 && healed > 0 && state.turn > 0) fireTriggers(state, 'onOverheal', { side: ref.side, target: ref, amount: overflow }, events);
  }
  return healed;
}

function damageCharacter(state, ref, amount, opts = {}) {
  const events = opts.events;
  if (!amount || amount <= 0) return 0;
  let dealt = 0;
  if (ref.type === 'hero') {
    const p = state.players[ref.side];
    const absorbed = Math.min(p.armor, amount);
    p.armor -= absorbed;
    dealt = amount - absorbed;
    p.hp -= dealt;
    if (events) events.push({ type: 'damage', target: ref, amount: dealt, absorbed });
    if (dealt > 0 && state.turn > 0) {
      p.heroDamagedThisTurn = (p.heroDamagedThisTurn || 0) + dealt;
      fireTriggers(state, 'onHeroDamaged', { side: ref.side, amount: dealt, source: opts.source || null, sourceSide: opts.sourceSide || null }, events);
    }
  } else {
    const u = findUnit(state, ref); if (!u) return 0;
    const beforeHp = u.hp;
    if (u.kw && u.kw.divineShield) {
      u._baseKw = u._baseKw || { ...u.kw };
      u._baseKw.divineShield = false; u.kw = { ...u.kw, divineShield: false }; u._kwBroken = { ...(u._kwBroken || {}), divineShield: true };
      if (events) events.push({ type: 'shield', target: ref });
      return 0; // 圣盾抵消，无伤害、不触发剧毒/吸血
    }
    if (u.kw && u.kw.immune) return 0;
    u.hp -= amount; dealt = amount;
    if (opts.source && opts.source.kw && opts.source.kw.poisonous && amount > 0) u._poisoned = true;
    if (events) events.push({ type: 'damage', target: ref, amount, poison: !!(opts.source && opts.source.kw && opts.source.kw.poisonous) });
    if (state.turn > 0 && dealt > 0) {
      const side = ref.side;
      const dctx = { side, target: ref, source: opts.source || null, sourceSide: opts.sourceSide || null, amount: dealt, beforeHp };
      fireTriggers(state, 'onDamaged', dctx, events);
      if (u.hp > 0) {
        fireTriggers(state, 'onFriendlyDamaged', dctx, events);
        if (!u._frenzied) { const hasFrenzy = (u.effects || []).some((e) => e.trigger === 'frenzy'); if (hasFrenzy) { u._frenzied = true; fireTriggers(state, 'frenzy', dctx, events); } }
      }
    }
    if (state._inAura !== true) refreshAuras(state);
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
      const p = state.players[side];
      p.graveyard.push({ cardId: u.cardId, upgraded: !!u.upgraded, name: u.name });
      p.deathsThisGame = (p.deathsThisGame || 0) + 1;
      p.deathsThisTurn = (p.deathsThisTurn || 0) + 1;
      // 亡语
      for (const e of (u.effects || []).filter((x) => x.trigger === 'deathrattle')) {
        resolveEffect(state, e, { side, source: u, target: null, events });
      }
      // 注能：友方随从死亡为手牌中的注能牌积累进度
      resolveEffect(state, { op: 'infuseTick' }, { side, source: u, target: null, events });
      if (!u._silenced) fireTriggers(state, 'onFriendlyDeath', { side, dead: u, deadSide: side, race: u.race || null }, events);
      fireTriggers(state, 'onAnyDeath', { side, dead: u, deadSide: side }, events);
      // 复生：第一次死亡后以 1 点生命复活（回到原牌面，不带复生）
      if (u.kw && u.kw.reborn && !u._reborned) {
        if (p.board.length < MAX_BOARD) {
          const kw = { ...u.kw }; delete kw.reborn;
          const orig = u._origin || {};
          const baseKw = { ...kw }; delete baseKw.reborn;
          const nu = {
            ...u, uid: state.uid++, hp: 1, maxHp: 1, baseHp: 1, baseAtk: orig.atk ?? u.atk, atk: orig.atk ?? u.atk, buffAtk: 0, buffHp: 0, auraAtk: 0, auraHp: 0, auraKw: {},
            kw, _baseKw: { ...kw }, justPlayed: true, attacksThisTurn: 0, frozen: false, _poisoned: false, _reborned: true,
            effects: orig.effects || u.effects || [], text: orig.text ?? u.text, cardId: orig.cardId || u.cardId, _silenced: false,
          };
          p.board.push(nu);
          if (events) events.push({ type: 'reborn', side, uid: nu.uid, name: nu.name, cardId: nu.cardId });
        }
      }
    }
    refreshAuras(state);
  }
  updateWinner(state, events);
}

// ------------------------------------------------------------------ 目标与条件
export function targetsFor(state, side, kind) {
  if (!kind) return [];
  const foe = other(side), me = state.players[side], en = state.players[foe];
  const mr = (u, sd) => minionRef(u, sd);
  const visible = (u) => !u.kw.stealth && !u.kw.elusive && !u.dormant; // 潜行/扰魔/休眠：不能被对手指定为目标
  const showAll = (u) => !u.kw.stealth && !u.dormant;
  const fBoard = me.board.filter(showAll), eBoard = en.board.filter(visible);
  const raceOf = (u) => V5_CARDS[u.cardId] || u;
  const raceKind = /^(?:friendly|enemy|any|otherFriendly)Race:(.+)$/.exec(kind)?.[1];
  if (raceKind) {
    const r = raceMatch;
    if (kind === 'friendlyRace:' + raceKind) return fBoard.filter((u) => r(raceOf(u), raceKind)).map((u) => mr(u, side));
    if (kind === 'otherFriendlyRace:' + raceKind) return fBoard.filter((u) => u !== state._ctxSource && r(raceOf(u), raceKind)).map((u) => mr(u, side));
    if (kind === 'enemyRace:' + raceKind) return eBoard.filter((u) => r(raceOf(u), raceKind)).map((u) => mr(u, foe));
    return [...fBoard.filter((u) => r(raceOf(u), raceKind)).map((u) => mr(u, side)), ...eBoard.filter((u) => r(raceOf(u), raceKind)).map((u) => mr(u, foe))];
  }
  switch (kind) {
    case 'enemyMinion': return eBoard.map((u) => mr(u, foe));
    case 'friendlyMinion': return fBoard.map((u) => mr(u, side));
    case 'friendlyOtherMinion': return fBoard.map((u) => mr(u, side));
    case 'anyMinion': return [...fBoard.map((u) => mr(u, side)), ...eBoard.map((u) => mr(u, foe))];
    case 'anyCharacter': return [...fBoard.map((u) => mr(u, side)), heroRef(side), ...eBoard.map((u) => mr(u, foe)), heroRef(foe)];
    case 'friendlyCharacter': return [...fBoard.map((u) => mr(u, side)), heroRef(side)];
    case 'enemyCharacter': return [...eBoard.map((u) => mr(u, foe)), heroRef(foe)];
    case 'friendlyHero': return [heroRef(side)];
    case 'enemyHero': return [heroRef(foe)];
    case 'bothHeroes': return [heroRef(side), heroRef(foe)];
    case 'anyHero': return [heroRef(foe), heroRef(side)];
    case 'friendlyDamagedMinion': return fBoard.filter((u) => u.hp < u.maxHp).map((u) => mr(u, side));
    case 'enemyDamagedMinion': return eBoard.filter((u) => u.hp < u.maxHp).map((u) => mr(u, foe));
    case 'anyDamagedMinion': return [...fBoard.filter((u) => u.hp < u.maxHp).map((u) => mr(u, side)), ...eBoard.filter((u) => u.hp < u.maxHp).map((u) => mr(u, foe))];
    case 'friendlyUndamagedMinion': return fBoard.filter((u) => u.hp >= u.maxHp).map((u) => mr(u, side));
    case 'enemyUndamagedMinion': return eBoard.filter((u) => u.hp >= u.maxHp).map((u) => mr(u, foe));
    case 'friendlyMech': return fBoard.filter((u) => raceMatch(raceOf(u), 'mech')).map((u) => mr(u, side));
    case 'adjacentFriendlyMinion': return fBoard.map((u) => mr(u, side));
    default: return [];
  }
}

function targetsForInst(state, side, kind, inst) {
  let list = targetsFor(state, side, kind);
  if (kind && kind.startsWith('other') && inst) list = list.filter((t) => !(t.type === 'minion' && t.uid === inst.uid));
  return list;
}

function targetsOfEffect(state, t, ctx) {
  const side = ctx.side, foe = other(side), me = state.players[side], en = state.players[foe];
  const rs = (u, sd) => minionRef(u, sd);
  switch (t) {
    case 'self': case 'source': return ctx.source ? [minionRef(ctx.source, ctx.sourceSide || side)] : [];
    case 'target': return ctx.target ? [ctx.target] : [];
    case 'adjacent': {
      if (!ctx.source) return [];
      const si = me.board.indexOf(ctx.source); if (si < 0) return [];
      return [me.board[si - 1], me.board[si + 1]].filter(Boolean).map((u) => minionRef(u, side));
    }
    case 'otherFriendlyMinion': { const b = me.board.filter((u) => u !== ctx.source); return b.length ? [minionRef(b[0], side)] : []; }
    case 'otherFriendlyCharacter': return ctx.source ? [minionRef(ctx.source, side)] : [heroRef(side)];
    case 'enemyHero': return [heroRef(foe)];
    case 'friendlyHero': return [heroRef(side)];
    case 'bothHeroes': return [heroRef(side), heroRef(foe)];
    case 'anyHero': return [heroRef(foe), heroRef(side)];
    case 'randomEnemyMinion': { const b = en.board.filter((u) => !u.kw.stealth && !u.kw.elusive); return b.length ? [minionRef(pickRand(state, b), foe)] : []; }
    case 'randomFriendlyMinion': { const b = me.board; return b.length ? [minionRef(pickRand(state, b), side)] : []; }
    case 'randomOtherFriendlyMinion': { const b = me.board.filter((u) => u !== ctx.source); return b.length ? [minionRef(pickRand(state, b), side)] : []; }
    case 'randomEnemyCharacter': {
      const b = [...en.board.filter((u) => !u.kw.stealth && !u.kw.elusive).map((u) => minionRef(u, foe)), heroRef(foe)];
      return [pickRand(state, b)];
    }
    case 'randomEnemyCharacterNoHero': { const b = en.board.filter((u) => !u.kw.stealth && !u.kw.elusive); return b.length ? [minionRef(pickRand(state, b), foe)] : [heroRef(foe)]; }
    case 'randomAdjacentEnemyMinion': {
      const pool = en.board.filter((u) => !u.kw.stealth && !u.kw.elusive);
      const pick = pool.length ? pickRand(state, pool) : null;
      if (!pick) return [];
      const i = en.board.indexOf(pick);
      const adj = [en.board[i - 1], en.board[i + 1]].filter((u) => u && u !== pick && !u.kw.stealth && !u.kw.elusive);
      return [pick, ...adj].map((u) => minionRef(u, foe));
    }
    case 'leftmostEnemyMinion': { const b = en.board.filter((u) => !u.kw.stealth && !u.kw.elusive); return b.length ? [minionRef(b[0], foe)] : []; }
    case 'rightmostEnemyMinion': { const b = en.board.filter((u) => !u.kw.stealth && !u.kw.elusive); return b.length ? [minionRef(b[b.length - 1], foe)] : []; }
    case 'leftmostFriendlyMinion': { const b = me.board; return b.length ? [minionRef(b[0], side)] : []; }
    case 'rightmostFriendlyMinion': { const b = me.board; return b.length ? [minionRef(b[b.length - 1], side)] : []; }
    case 'otherFriendlyWeapon': return [];
    case 'damagedFriendlyMinion': { const b = me.board.filter((u) => u.hp < u.maxHp); return b.length ? [minionRef(b[0], side)] : []; }
    case 'damagedEnemyMinion': { const b = en.board.filter((u) => u.hp < u.maxHp && !u.kw.stealth && !u.kw.elusive); return b.length ? [minionRef(b[0], foe)] : []; }
    case 'randomOtherFriendlyRaceBeast': { const b = me.board.filter((u) => u !== ctx.source && raceMatch(V5_CARDS[u.cardId] || u, 'beast')); return b.length ? [minionRef(pickRand(state, b), side)] : []; }
    case 'randomFriendlyCharacter': { const b = [...me.board.map((u) => minionRef(u, side)), heroRef(side)]; return [pickRand(state, b)]; }
    case 'randomDamagedFriendlyMinion': { const b = me.board.filter((u) => u.hp < u.maxHp); return b.length ? [minionRef(pickRand(state, b), side)] : []; }
    case 'randomDamagedEnemyMinion': { const b = en.board.filter((u) => u.hp < u.maxHp); return b.length ? [minionRef(pickRand(state, b), foe)] : []; }
    case 'allEnemyMinions': return en.board.map((u) => minionRef(u, foe));
    case 'allFriendlyMinions': return me.board.map((u) => minionRef(u, side));
    case 'allMinions': return [...me.board.map((u) => minionRef(u, side)), ...en.board.map((u) => minionRef(u, foe))];
    case 'otherFriendlyMinions': return me.board.filter((u) => u !== ctx.source).map((u) => minionRef(u, side));
    case 'otherMinions': return [...me.board.filter((u) => u !== ctx.source).map((u) => minionRef(u, side)), ...en.board.filter((u) => u !== ctx.source).map((u) => minionRef(u, foe))];
    case 'allEnemyCharacters': return [...en.board.map((u) => minionRef(u, foe)), heroRef(foe)];
    case 'allEnemies': return [...en.board.map((u) => minionRef(u, foe)), heroRef(foe)];
    case 'allFriendlyCharacters': return [...me.board.map((u) => minionRef(u, side)), heroRef(side)];
    case 'allCharacters': return [...me.board.map((u) => minionRef(u, side)), heroRef(side), ...en.board.map((u) => minionRef(u, foe)), heroRef(foe)];
    case 'allCharactersInclStealth': return [...me.board.map((u) => minionRef(u, side)), heroRef(side), ...en.board.map((u) => minionRef(u, foe)), heroRef(foe)];
    case 'allMinionsInclStealth': return [...me.board.map((u) => minionRef(u, side)), ...en.board.map((u) => minionRef(u, foe))];
    default: {
      // race 目标
      const rm = /^(random)?(friendly|enemy|any|otherFriendly)Race:(.+)$/.exec(t || '');
      if (rm) {
        const random = !!rm[1], who = rm[2], r = rm[3];
        const match = (u) => raceMatch(V5_CARDS[u.cardId] || u, r);
        if (who === 'friendly') { const b = me.board.filter(match); return (random ? (b.length ? [pickRand(state, b)] : []) : b).map((u) => rs(u, side)); }
        if (who === 'otherFriendly') { const b = me.board.filter((u) => u !== ctx.source && match(u)); return (random ? (b.length ? [pickRand(state, b)] : []) : b).map((u) => rs(u, side)); }
        if (who === 'enemy') { const b = en.board.filter(match); return (random ? (b.length ? [pickRand(state, b)] : []) : b).map((u) => rs(u, foe)); }
        const b = [...me.board.filter(match).map((u) => rs(u, side)), ...en.board.filter(match).map((u) => rs(u, foe))];
        return random ? (b.length ? [pickRand(state, b)] : []) : b;
      }
      // 已选择的目标（来自 playCard / heroPower / 触发器）
      if (ctx.target && (!t || CHOSEN_TARGETS.has(t) || !/^(all|random|other|friendly|enemy|any|self|source)/.test(t))) return [ctx.target];
      return ctx.target ? [ctx.target] : [];
    }
  }
}

function dynValue(state, ctx, vd) {
  const side = ctx.side, foe = other(side), me = state.players[side], en = state.players[foe];
  switch (vd) {
    case 'heroArmor': return me.armor || 0;
    case 'enemyHeroArmor': return en.armor || 0;
    case 'heroHp': return me.hp;
    case 'enemyHeroHp': return en.hp;
    case 'missingHeroHp': return Math.max(0, me.maxHp - me.hp);
    case 'friendlyMinions': return me.board.length;
    case 'enemyMinions': return en.board.length;
    case 'otherFriendlyMinions': return me.board.filter((u) => u !== ctx.source).length;
    case 'allMinions': return me.board.length + en.board.length;
    case 'friendlyHand': return me.hand.length;
    case 'enemyHand': return en.hand.length;
    case 'friendlyDeck': return me.deck.length;
    case 'enemyDeck': return en.deck.length;
    case 'cardsPlayedThisTurn': return me.cardsPlayedThisTurn || 0;
    case 'otherCardsPlayedThisTurn': return Math.max(0, (me.cardsPlayedThisTurn || 0) - 1);
    case 'spellsCastThisTurn': return me.spellsThisTurn || 0;
    case 'spellsCastThisGame': return (me.spellsCast || []).length;
    case 'cardsPlayedThisGame': return me.cardsPlayedThisGame || 0;
    case 'friendlyDeaths': return me.deathsThisGame || 0;
    case 'deathsThisTurn': return me.deathsThisTurn || 0;
    case 'sourceAtk': return ctx.source ? ctx.source.atk : 0;
    case 'sourceHp': return ctx.source ? ctx.source.hp : 0;
    case 'sourceMaxHp': return ctx.source ? ctx.source.maxHp : 0;
    case 'weaponAtk': return me.weapon ? me.weapon.atk : 0;
    case 'weaponDur': return me.weapon ? me.weapon.dur : 0;
    case 'spellDamage': return spellPowerOf(state, side);
    case 'targetAtk': { const u = ctx.target && findUnit(state, ctx.target); return u ? u.atk : 0; }
    case 'targetHp': { const u = ctx.target && findUnit(state, ctx.target); return u ? u.hp : 0; }
    case 'targetMaxHp': { const u = ctx.target && findUnit(state, ctx.target); return u ? u.maxHp : 0; }
    case 'triggerAmount': return Math.max(0, ctx.amount || 0);
    case 'heroDamagedThisTurn': return me.heroDamagedThisTurn || 0;
    case 'spellCost': return me.lastSpellCost || 0;
    default: return 0;
  }
}
function numVal(state, ctx, e, key = 'v') {
  if (e[key + 'd']) return Math.max(0, dynValue(state, ctx, e[key + 'd']));
  return e[key] ?? 0;
}

function checkCond(state, cond, ctx) {
  if (!cond) return true;
  const c = cond;
  const side = ctx.side, foe = other(side), me = state.players[side], en = state.players[foe];
  const whoP = (w) => (w === 'enemy' ? en : w === 'target' && ctx.target ? state.players[ctx.target.side] : me);
  const targetU = ctx.target && ctx.target.type === 'minion' ? findUnit(state, ctx.target) : null;
  switch (c.k) {
    case 'heroHpLE': return whoP(c.who).hp <= (c.v ?? 0);
    case 'heroHpLT': return whoP(c.who).hp < (c.v ?? 0);
    case 'heroHpGE': return whoP(c.who).hp >= (c.v ?? 0);
    case 'heroHpGT': return whoP(c.who).hp > (c.v ?? 0);
    case 'selfDamaged': return !!(ctx.source && ctx.source.hp < ctx.source.maxHp);
    case 'selfHealthy': return !!(ctx.source && ctx.source.hp >= ctx.source.maxHp);
    case 'targetDamaged': return !!targetU && targetU.hp < targetU.maxHp;
    case 'targetUndamaged': return !!targetU && targetU.hp >= targetU.maxHp;
    case 'targetFrozen': return !!targetU && targetU.frozen;
    case 'targetRace': return !!targetU && raceMatch(V5_CARDS[targetU.cardId] || targetU, c.race);
    case 'boardHasRace': { const w = c.who || 'self'; const boards = w === 'enemy' ? [en.board] : w === 'any' ? [me.board, en.board] : [me.board]; return boards.some((b) => b.some((u) => raceMatch(V5_CARDS[u.cardId] || u, c.race))); }
    case 'boardHasType': { const w = c.who || 'self'; const P = w === 'enemy' ? en : me; if (c.type === 'secret') return (P.secrets || []).length > 0; if (c.type === 'quest') return !!P.quest; if (c.type === 'location') return !!P.location; if (c.type === 'weapon') return !!P.weapon; return false; }
    case 'boardEmpty': return (c.who === 'enemy' ? en : me).board.length === 0;
    case 'boardFull': return (c.who === 'enemy' ? en : me).board.length >= MAX_BOARD;
    case 'handEmpty': return (c.who === 'enemy' ? en : me).hand.length === 0;
    case 'handFull': return (c.who === 'enemy' ? en : me).hand.length >= MAX_HAND;
    case 'cardsInHandGE': return (c.who === 'enemy' ? en : me).hand.length >= (c.v || 0);
    case 'cardsPlayedThisTurnGE': return (me.cardsPlayedThisTurn || 0) >= (c.v || 0);
    case 'spellCastThisTurnGE': return (me.spellsThisTurn || 0) >= (c.v || 0);
    case 'deckNoDuplicates': { const seen = new Set(); for (const d of me.deck) { if (seen.has(d.cardId)) return false; seen.add(d.cardId); } return true; }
    case 'hasWeapon': return !!me.weapon;
    case 'friendlyDeathsGE': return (me.deathsThisGame || 0) >= (c.v || 0);
    case 'deathsThisTurnGE': return (me.deathsThisTurn || 0) >= (c.v || 0);
    case 'weaponEquipped': case 'hasWeapon': return !!me.weapon;
    case 'boardCountGE': { const w = c.who === 'enemy' ? en : c.who === 'any' ? null : me; const n = (p) => p.board.length; const cnt = w ? n(w) : n(me) + n(en); return cnt >= (c.v || 1); }
    case 'handHasType': { const w = c.who === 'enemy' ? en : me; return w.hand.some((x) => x.type === c.type); }
    case 'handHasRace': return me.hand.some((x) => raceMatch(V5_CARDS[x.cardId] || x, c.race));
    case 'deckEmpty': return (c.who === 'enemy' ? en : me).deck.length === 0;
    case 'maxManaGE': return (me.maxMana || 0) >= (c.v || 0);
    case 'manaZero': return (me.mana || 0) === 0;
    case 'overloaded': return (me.locked || 0) > 0 || (me.overload || 0) > 0;
    case 'heroDamagedThisTurn': return (me.heroDamagedThisTurn || 0) > 0;
    case 'heroDamagedThisTurnGE': return (me.heroDamagedThisTurn || 0) >= (c.v || 0);
    case 'drawnThisTurn': return !!(ctx.source && ctx.source._drawnThisTurn);
    case 'sameTypePlayed': return !!c.type && me.lastPlayedType === c.type;
    case 'sameRacePlayed': return !!c.race && me.lastPlayedRace === c.race;
    case 'forgedCountGE': return (me.forgedCount || 0) >= (c.v || 1);
    case 'starshipBuilt': return !!(me.starship && me.starship.built);
    case 'starshipComponentsGE': return ((me.starship && me.starship.components) || 0) >= (c.v || 1);
    case 'excavateCountGE': return (me.excavateCount || 0) >= (c.v || 0);
    case 'otherCardPlayedThisTurn': return (me.cardsPlayedThisTurn || 0) >= 2;
    case 'corpsesGE': return (me.corpses || 0) >= (c.v || 1);
    default: return true;
  }
}

function emit(state, events, type, extra) {
  if (events) events.push({ type, ...(extra || {}) });
  else if (state._evBatch) state._evBatch.push({ type, ...(extra || {}) });
}

// ------------------------------------------------------------------ 效果结算
export function resolveEffect(state, e, ctx) {
  if (!e || !e.op) return;
  const events = ctx.events || state._evBatch || null;
  const side = ctx.side;
  const times = Math.max(1, Math.min(12, e.times || 1));
  for (let ti = 0; ti < times; ti++) resolveOnce(state, e, { ...ctx, events }, side);
  // 延系翻倍：下一个延系（同类/同种族）效果触发两次，触发后消耗标记
  const p = state.players[side];
  if (p && p.kindredDouble && e.cond && (e.cond.k === 'sameTypePlayed' || e.cond.k === 'sameRacePlayed')) {
    p.kindredDouble = false;
    resolveOnce(state, e, { ...ctx, events }, side);
  }
}
function resolveOnce(state, e, ctx, side) {
  const events = ctx.events || null;
  if (e.cond && !checkCond(state, e.cond, ctx)) return;
  const foe = other(side);
  const me = state.players[side], en = state.players[foe];
  const targets = targetsOfEffect(state, e.t, ctx);
  const v = numVal(state, ctx, e);
  switch (e.op) {
    case 'damage': {
      let amt = v;
      if (ctx.spell) amt += spellPowerOf(state, side);
      if (amt <= 0) break;
      for (const tg of targets) {
        const src = ctx.source && tg.type === 'minion' && tg.uid === ctx.source.uid ? null : ctx.source;
        damageCharacter(state, tg, amt, { events, source: src || ctx.source, sourceSide: side });
      }
      break;
    }
    case 'heal': { for (const tg of targets) healCharacter(state, tg, v, events); break; }
    case 'draw': {
      if (e.filter) drawFiltered(state, side, e.filter, Math.max(1, v || 1), events);
      else drawCards(state, side, Math.max(0, v), events);
      break;
    }
    case 'discard': {
      const hand = me.hand;
      if (!hand.length) break;
      let picks = [];
      if (e.t === 'allHand') picks = hand.slice();
      else if (e.t === 'lowestCost') picks = hand.slice().sort((a, b) => a.cost - b.cost).slice(0, Math.max(1, v || 1));
      else if (e.t === 'highestCost') picks = hand.slice().sort((a, b) => b.cost - a.cost).slice(0, Math.max(1, v || 1));
      else { const pool = hand.slice(); for (let i = 0; i < (v || 1) && pool.length; i++) { const k = Math.floor(rand(state) * pool.length); picks.push(pool.splice(k, 1)[0]); } }
      for (const c of picks) {
        me.hand = me.hand.filter((x) => x.uid !== c.uid);
        emit(state, events, 'discard', { side, name: c.name, cardId: c.cardId });
        fireTriggers(state, 'onDiscard', { side, cardId: c.cardId }, events);
      }
      break;
    }
    case 'oppDraw': { drawCards(state, foe, Math.max(0, v), events); break; }
    case 'mill': { for (let i = 0; i < v && en.deck.length; i++) { const c = en.deck.pop(); emit(state, events, 'mill', { side: foe, name: V5_CARDS[c.cardId]?.name || '' }); } break; }
    case 'buff': {
      let a = e.x?.atk || 0, h = e.x?.hp || 0;
      if (e.x?.atkVd) a = dynValue(state, ctx, e.x.atkVd);
      if (e.x?.hpVd) h = dynValue(state, ctx, e.x.hpVd);
      if (e.x?.atkPer) a = (e.x.atkPer || 0) * dynValue(state, ctx, e.x.atkVd || 'friendlyMinions');
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        u.buffAtk = (u.buffAtk || 0) + a; u.buffHp = (u.buffHp || 0) + h;
        recomputeUnit(u);
        if (events) events.push({ type: 'buff', target: tg, atk: a, hp: h });
      }
      refreshAuras(state);
      break;
    }
    case 'setStats': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        if (e.atkOnly) { u.baseAtk = Math.max(0, e.atk); u.buffAtk = 0; u.auraAtk = 0; if (u.auraAtk) u.auraAtk = 0; recomputeUnit(u); if (events) events.push({ type: 'buff', target: tg, atk: 0, hp: 0, set: true }); continue; }
        if (e.hpOnly) { const nh = Math.max(1, e.hp); u.baseHp = nh; u.buffHp = 0; u.auraHp = 0; recomputeUnit(u); u.hp = Math.min(u.hp, u.maxHp); if (events) events.push({ type: 'buff', target: tg, atk: 0, hp: 0, set: true }); continue; }
        if (e.atk != null || e.atkVd) u.baseAtk = e.atkVd ? dynValue(state, ctx, e.atkVd) : e.atk;
        if (e.hp != null || e.hpVd) { u.baseHp = e.hpVd ? dynValue(state, ctx, e.hpVd) : e.hp; }
        u.buffAtk = 0; u.buffHp = 0; u.auraAtk = 0; u.auraHp = 0;
        const fullHp = Math.max(1, u.baseHp + (u.auraHp || 0));
        u.maxHp = fullHp; u.hp = Math.min(u.hp > 0 ? fullHp : 1, fullHp);
        if (e.healFull || e.setStats) u.hp = fullHp;
        if (u.hp <= 0) u.hp = 1;
        recomputeUnit(u); u.hp = u.maxHp;
        if (events) events.push({ type: 'buff', target: tg, atk: 0, hp: 0, set: true });
      }
      refreshAuras(state);
      break;
    }
    case 'doubleStats': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        if (e.atk !== false) u.baseAtk = Math.max(0, u.atk * 2);
        if (e.hp !== false) u.baseHp = Math.max(1, u.maxHp * 2);
        u.buffAtk = 0; u.buffHp = 0;
        recomputeUnit(u); u.hp = u.maxHp;
        if (events) events.push({ type: 'buff', target: tg, atk: u.atk, hp: u.maxHp });
      }
      refreshAuras(state);
      break;
    }
    case 'swapStats': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        const a = u.atk, h = u.maxHp;
        u.baseAtk = h; u.baseHp = Math.max(1, a); u.buffAtk = 0; u.buffHp = 0;
        recomputeUnit(u); u.hp = u.maxHp;
        if (events) events.push({ type: 'buff', target: tg, atk: 0, hp: 0 });
      }
      refreshAuras(state);
      break;
    }
    case 'silence': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        const o = u._origin || {};
        u._silenced = true; u.effects = []; u.kw = {}; u._baseKw = {}; u.auraAtk = 0; u.auraHp = 0; u.auraKw = {};
        u.buffAtk = 0; u.buffHp = 0; u.baseAtk = o.atk ?? u.baseAtk; u.baseHp = o.hp ?? u.baseHp; u.spellPower = 0; u.diesAtEnd = false; u.frozen = u.frozen;
        recomputeUnit(u); u.hp = Math.min(u.hp, u.maxHp);
        if (events) events.push({ type: 'silence', target: tg });
      }
      refreshAuras(state);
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
        const u = findUnit(state, tg); if (u && !u.frozen) { u.frozen = true; if (events) events.push({ type: 'freeze', target: tg }); fireTriggers(state, 'onFreeze', { side, target: tg }, events); }
      }
      break;
    case 'transform': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        let cardId = e.cardId;
        const p = state.players[tg.side];
        if (e.dyn) {
          const nu = makeDynUnit(state, e.dyn, tg.side);
          const idx = p.board.indexOf(u);
          if (idx >= 0) p.board.splice(idx, 1, nu);
          if (events) events.push({ type: 'transform', target: tg, cardId: nu.cardId, name: nu.name, uid: nu.uid });
          continue;
        }
        if (!cardId && e.filter) { const pool = poolIds(e.filter, state, side); cardId = pool.length ? pickRand(state, pool) : null; }
        const c = cardId && V5_CARDS[cardId]; if (!c) continue;
        const inst = makeCardInstance(state, cardId, false);
        const nu = minionFromInstance(inst, true);
        nu.uid = state.uid++; nu._reborned = true;
        const idx = p.board.indexOf(u);
        if (idx >= 0) p.board.splice(idx, 1, nu);
        if (events) events.push({ type: 'transform', target: tg, cardId, name: c.name, uid: nu.uid });
      }
      refreshAuras(state);
      break;
    }
    case 'summon': {
      const toSide = e.to === 'enemy' ? foe : e.to === 'both' ? null : side;
      const sides = toSide ? [toSide] : ['player', 'enemy'];
      for (const sd of sides) {
        const p = state.players[sd];
        const n = Math.max(1, v || 1);
        for (let i = 0; i < n; i++) {
          if (p.board.length >= MAX_BOARD) break;
          let inst = null;
          if (e.dyn) {
            // 直接插入一个按描述生成的衍生物
            const u = makeDynUnit(state, e.dyn);
            let at = p.board.length;
            if (ctx.source && p === me) { const si = p.board.indexOf(ctx.source); if (si >= 0) at = si + 1 + i; }
            at = Math.max(0, Math.min(p.board.length, at));
            p.board.splice(at, 0, u);
            if (events) events.push({ type: 'summon', side: sd, uid: u.uid, cardId: u.cardId, name: u.name });
            fireTriggers(state, 'onSummon', { side: sd, summoned: u, race: u.race || null }, events);
            continue;
          }
          if (e.cardId && V5_CARDS[e.cardId]) inst = makeCardInstance(state, e.cardId, !!e.upgraded);
          else if (e.filter) inst = genCard(state, sd, e.filter);
          if (!inst || inst.type !== 'minion') continue;
          const u = minionFromInstance(inst, false); // 召唤的随从当回合不能攻击
          u.justPlayed = !(e.charge || false);
          let at = p.board.length;
          if (ctx.source && p === me) { const si = p.board.indexOf(ctx.source); if (si >= 0) at = si + 1 + i; }
          at = Math.max(0, Math.min(p.board.length, at));
          p.board.splice(at, 0, u);
          if (events) events.push({ type: 'summon', side: sd, uid: u.uid, cardId: u.cardId, name: u.name });
          fireTriggers(state, 'onSummon', { side: sd, summoned: u, race: u.race || null }, events);
        }
      }
      refreshAuras(state);
      break;
    }
    case 'summonCopy': {
      const n = Math.max(1, v || 1);
      let list = targets;
      if (e.t === 'selfCopy') {
        if (ctx.source) { const ownerSide = ctx.sourceSide || side; list = [{ type: 'minion', side: ownerSide, uid: ctx.source.uid, _obj: ctx.source }]; }
        else list = [];
      }
      for (const tg of list) {
        const u = tg._obj || findUnit(state, tg); if (!u) continue;
        const owner = state.players[tg.side];
        for (let i = 0; i < n; i++) {
          if (owner.board.length >= MAX_BOARD) break;
          const copy = structuredClone(u);
          copy.uid = state.uid++; copy.justPlayed = true; copy.attacksThisTurn = 0; copy._reborned = true; copy._poisoned = false; copy._spellburstUsed = false;
          copy._origin = { ...(u._origin || { atk: u.baseAtk, hp: u.baseHp, kw: { ...u._baseKw }, effects: u.effects, text: u.text, cardId: u.cardId }) };
          copy.hp = copy.maxHp;
          owner.board.push(copy);
          if (events) events.push({ type: 'summon', side: tg.side, uid: copy.uid, cardId: copy.cardId, name: copy.name });
        }
      }
      refreshAuras(state);
      break;
    }
    case 'resurrect': {
      const n = Math.max(1, v || 1);
      for (let i = 0; i < n; i++) {
        if (me.board.length >= MAX_BOARD) break;
        const pool = (me.graveyard || []).filter((g) => { const c = V5_CARDS[g.cardId]; return c && c.type === 'minion' && (!e.filter || matchFilter(c, e.filter, state, side)); });
        if (!pool.length) break;
        const g = pickRand(state, pool);
        const inst = makeCardInstance(state, g.cardId, g.upgraded);
        const u = minionFromInstance(inst, true);
        me.board.push(u);
        if (events) events.push({ type: 'summon', side, uid: u.uid, cardId: u.cardId, name: u.name });
      }
      refreshAuras(state);
      break;
    }
    case 'bounce': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        const owner = state.players[tg.side];
        owner.board = owner.board.filter((x) => x.uid !== u.uid);
        const toSide = e.toSelf ? side : tg.side;
        const inst = makeCardInstance(state, u.cardId, !!u.upgraded);
        const added = addToHand(state, toSide, inst);
        if (events) events.push({ type: 'bounce', side: toSide, name: u.name, uid: u.uid, burned: !added });
      }
      refreshAuras(state);
      break;
    }
    case 'takeControl': {
      for (const tg of targets) {
        if (tg.type !== 'minion' || tg.side === side) continue;
        const u = findUnit(state, tg); if (!u) continue;
        if (me.board.length >= MAX_BOARD) continue;
        const owner = state.players[tg.side];
        owner.board = owner.board.filter((x) => x.uid !== u.uid);
        u.justPlayed = true; u.attacksThisTurn = 0;
        me.board.push(u);
        if (events) events.push({ type: 'takeControl', side, uid: u.uid, name: u.name });
      }
      refreshAuras(state);
      break;
    }
    case 'stealCard': {
      const n = Math.max(1, v || 1);
      for (let i = 0; i < n; i++) {
        if (e.from === 'enemyHand') {
          if (!en.hand.length) break;
          const k = Math.floor(rand(state) * en.hand.length);
          const [c] = en.hand.splice(k, 1);
          addToHand(state, side, c);
          if (events) events.push({ type: 'discover', side, cardId: c.cardId, name: c.name, how: 'steal' });
        } else if (e.from === 'enemyDeck') {
          if (!en.deck.length) break;
          const next = en.deck.pop();
          const inst = makeCardInstance(state, next.cardId, next.upgraded);
          addToHand(state, side, inst);
          if (events) events.push({ type: 'discover', side, cardId: inst.cardId, name: inst.name, how: 'steal' });
        } else if (e.from === 'enemyBoard') {
          const b = en.board; if (!b.length) break;
          const u = pickRand(state, b);
          en.board = en.board.filter((x) => x.uid !== u.uid);
          addToHand(state, side, makeCardInstance(state, u.cardId, !!u.upgraded));
          if (events) events.push({ type: 'discover', side, cardId: u.cardId, name: u.name, how: 'steal' });
          refreshAuras(state);
        }
      }
      break;
    }
    case 'copyCard': {
      const n = Math.max(1, v || 1);
      for (let i = 0; i < n; i++) {
        let inst = null;
        if (e.from === 'source') { if (ctx.source) inst = makeCardInstance(state, ctx.source.cardId, !!ctx.source.upgraded); }
        else if (e.from === 'enemyDeck') { if (!en.deck.length) break; inst = makeCardInstance(state, pickRand(state, en.deck).cardId, false); }
        else if (e.from === 'enemyHand') { if (!en.hand.length) break; const c = pickRand(state, en.hand); inst = makeCardInstance(state, c.cardId, c.upgraded); }
        else if (e.from === 'friendlyDeck') { if (!me.deck.length) break; inst = makeCardInstance(state, pickRand(state, me.deck).cardId, false); }
        else if (e.from === 'enemyBoard') { if (!en.board.length) break; const u = pickRand(state, en.board); inst = makeCardInstance(state, u.cardId, !!u.upgraded); }
        if (!inst) break;
        const added = addToHand(state, side, inst);
        if (events) events.push({ type: 'discover', side, cardId: inst.cardId, name: inst.name, how: 'copy', burned: !added });
      }
      break;
    }
    case 'shuffleDeck': {
      const n = Math.max(1, v || 1);
      for (let i = 0; i < n; i++) {
        let cardId = e.cardId, toSide = e.to === 'enemy' ? foe : side, upgraded = false;
        if (e.fromTarget) { const tg = targets[0]; const u = tg && findUnit(state, tg); if (!u) continue; cardId = u.cardId; toSide = e.toSelf ? side : tg.side; upgraded = !!u.upgraded; }
        if (!cardId && e.filter) { const pool = poolIds(e.filter, state, side); if (!pool.length) continue; cardId = pickRand(state, pool); }
        if (!cardId || !V5_CARDS[cardId]) continue;
        const entry = { cardId, upgraded, ...(e.cost != null ? { cost: e.cost } : {}) };
        const dp = state.players[toSide];
        // 洗入牌库（随机插入）
        const at = Math.floor(rand(state) * (dp.deck.length + 1));
        dp.deck.splice(at, 0, entry);
        if (events) events.push({ type: 'shuffle', side: toSide, name: V5_CARDS[cardId].name });
      }
      break;
    }
    case 'addToHand': {
      const sides = e.to === 'both' ? ['player', 'enemy'] : [e.to === 'enemy' ? foe : side];
      const n = Math.max(1, v || 1);
      for (const sd of sides) {
        for (let i = 0; i < n; i++) {
          let inst = null;
          if (e.cardId && V5_CARDS[e.cardId]) inst = makeCardInstance(state, e.cardId, false);
          else if (e.filter) inst = genCard(state, sd, e.filter);
          if (!inst) continue;
          if (e.cost != null) inst._costSet = e.cost;
          if (e.temp) inst._temp = true;
          const added = addToHand(state, sd, inst);
          if (events) events.push({ type: 'discover', side: sd, cardId: inst.cardId, name: inst.name, how: 'add', burned: !added });
        }
      }
      break;
    }
    case 'discover': {
      const pool = poolIds(e.filter || {}, state, side);
      if (!pool.length) break;
      const picks = [];
      const copy = pool.slice();
      for (let i = 0; i < Math.min(3, copy.length); i++) { const k = Math.floor(rand(state) * copy.length); picks.push(copy.splice(k, 1)[0]); }
      // 自动选择评分最高的一项
      let best = picks[0], bestV = -1;
      for (const id of picks) { const c = V5_CARDS[id]; const val = simpleCardValue(c) + rand(state) * 0.01; if (val > bestV) { bestV = val; best = id; } }
      const inst = makeCardInstance(state, best, false);
      if (e.cost != null) inst._costSet = e.cost;
      const added = addToHand(state, side, inst);
      if (events) events.push({ type: 'discover', side, cardId: best, name: inst.name, options: picks, burned: !added });
      break;
    }
    case 'castRandomSpell': {
      const n = Math.max(1, v || 1);
      if ((state._spellDepth || 0) > 4) break;
      for (let i = 0; i < n; i++) {
        const pool = poolIds({ type: 'spell', ...(e.filter || {}) }, state, side).filter((id) => { const c = V5_CARDS[id]; return c && !(c.effects || []).some((x) => x.op === 'castRandomSpell'); });
        if (!pool.length) break;
        const id = pickRand(state, pool);
        const sc = V5_CARDS[id];
        state._spellDepth = (state._spellDepth || 0) + 1;
        try {
          emit(state, events, 'castSpell', { side, cardId: id, name: sc.name });
          for (const se of (sc.effects || []).filter((x) => x.trigger === 'spell')) {
            resolveEffect(state, se, { side, source: null, target: null, events, spell: true });
          }
          checkDeaths(state, events);
        } finally { state._spellDepth -= 1; }
      }
      break;
    }
    case 'addKw':
      if (e.t === 'handMinions' || e.t === 'handSpells' || e.t === 'handAll') {
        const list = e.t === 'handMinions' ? me.hand.filter((x) => x.type === 'minion')
          : e.t === 'handSpells' ? me.hand.filter((x) => x.type === 'spell') : me.hand;
        for (const c of list) { if (Array.isArray(c.kw) && !c.kw.includes(e.kw)) c.kw.push(e.kw); }
        if (events) events.push({ type: 'keyword', hand: true, kw: e.kw });
        break;
      }
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        if (!u.kw[e.kw]) {
          u.kw = { ...u.kw, [e.kw]: true };
          u._baseKw = { ...(u._baseKw || u.kw), [e.kw]: true };
          if (u._kwBroken) delete u._kwBroken[e.kw];
          if (e.kw === 'spellDamage' && !u.spellPower) u.spellPower = 1;
          if (events) events.push({ type: 'keyword', target: tg, kw: e.kw });
        }
      }
      break;
    case 'removeKw':
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        if (u.kw[e.kw]) { const kw = { ...u.kw }; delete kw[e.kw]; u.kw = kw; u._baseKw = { ...kw }; if (e.kw === 'divineShield') u._kwBroken = { ...(u._kwBroken || {}), divineShield: true }; if (events) events.push({ type: 'keyword', target: tg, kw: e.kw, removed: true }); }
      }
      break;
    case 'armor': {
      const p = me;
      const gain = v;
      p.armor += gain;
      if (events) events.push({ type: 'armor', side, amount: gain, total: p.armor });
      break;
    }
    case 'heroAtk': {
      const p = me;
      p.heroAtk = (p.heroAtk || 0) + (v || 1);
      if (events) events.push({ type: 'heroAtk', side, amount: v || 1, total: p.heroAtk });
      break;
    }
    case 'setHeroHp': {
      const hs = e.t === 'friendlyHero' ? [me] : e.t === 'enemyHero' ? [en] : [me, en];
      for (const P of hs) { if (P.hp > 0) { P.hp = Math.max(1, v || 1); if (events) events.push({ type: 'heal', target: { type: 'hero', side: P === me ? side : foe }, amount: 0, setHp: P.hp }); } }
      break;
    }
    case 'shuffleEnemyDeck': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const idx = en.board.findIndex((x) => x.uid === tg.uid); if (idx < 0) continue;
        const [u] = en.board.splice(idx, 1);
        let ci;
        if (V5_CARDS[u.cardId]) ci = makeCardInstance(state, u.cardId, !!u.upgraded);
        else ci = { uid: state.uid++, cardId: u.cardId, upgraded: false, name: u.name, cost: 0, type: 'minion', atk: u.baseAtk ?? u.atk ?? 0, hp: u.baseHp ?? u.maxHp ?? u.hp ?? 1, dur: 0, kw: Object.keys(u.kw || {}).filter((k) => u.kw[k]), effects: u.effects || [], text: u.text || '', target: null, cls: u.cls || 'token', rarity: 'common', token: true };
        en.deck.push(ci);
        shuffle(state, en.deck);
        if (events) events.push({ type: 'shuffle', target: tg, side: foe });
      }
      refreshAuras(state);
      break;
    }
    case 'buffWeapon': {
      const p = me;
      if (p.weapon) {
        if (v) p.weapon.atk += v;
        if (e.dur) { p.weapon.dur += e.dur; p.weapon.maxDur += e.dur; }
        if (events) events.push({ type: 'buffWeapon', side, atk: v || 0, dur: e.dur || 0 });
      }
      break;
    }
    case 'mana': {
      me.mana = me.mana + v; // 炉石：幸运币/激活可暂时超过 10 上限（如 10 费时幸运币 → 11 费），回合结束/下回合重置
      if (me.mana > 10 && me.maxMana <= 10 && events) events.push({ type: 'tempMana', side, amount: me.mana - 10 });
      if (events) events.push({ type: 'mana', side, amount: v });
      break;
    }
    case 'manaMax': {
      me.maxManaCap = Math.max(me.maxManaCap || 10, 10);
      me.maxMana = Math.min(me.maxManaCap + (me.extraMaxMana || 0), me.maxMana + v);
      if (!e.empty) me.mana = Math.min(me.maxMana, me.mana + v);
      if (events) events.push({ type: 'mana', side, amount: v });
      break;
    }
    case 'setMaxMana': {
      me.maxManaCap = Math.max(10, v || 10) + (me.extraMaxMana || 0);
      me.maxMana = Math.min(me.maxManaCap, Math.max(me.maxMana, v || 10));
      if (e.refill) me.mana = Math.min(me.maxMana, me.mana + ((v || 10) - 10));
      if (events) events.push({ type: 'mana', side, amount: 0 });
      break;
    }
    case 'refreshMana': { me.mana = v > 0 ? Math.min(me.maxMana, me.mana + v) : Math.max(0, me.maxMana - (me.locked || 0)); if (v === 0) me.locked = 0; if (events) events.push({ type: 'mana', side, amount: v || 0 }); break; }
    case 'resetPower': { me.heroPowerUsed = false; me.powerUsedCount = 0; break; }
    case 'powerCharges': { me.powerCharges = Math.max(1, v || 2); if (events) events.push({ type: 'powerCharges', side, charges: me.powerCharges }); break; }
    case 'powerBonus': { me.powerBonus = (me.powerBonus || 0) + v; if (events) events.push({ type: 'powerBonus', side, bonus: me.powerBonus }); break; }
    case 'buffHand': {
      let list = me.hand;
      if (e.t === 'handMinions') list = me.hand.filter((c) => c.type === 'minion');
      else if (e.t === 'handSpells') list = me.hand.filter((c) => c.type === 'spell');
      else if (e.t === 'handWeapons') list = me.hand.filter((c) => c.type === 'weapon');
      else if (e.t === 'randomHand') list = me.hand.length ? [pickRand(state, me.hand)] : [];
      for (const c of list) { c._buffAtk = (c._buffAtk || 0) + (e.x?.atk || 0); c._buffHp = (c._buffHp || 0) + (e.x?.hp || 0); }
      if (events) events.push({ type: 'buff', side, hand: true });
      break;
    }
    case 'shuffleHand': {
      const cnt = me.hand.length;
      for (const c of me.hand) me.deck.splice(Math.floor(rand(state) * (me.deck.length + 1)), 0, { cardId: c.cardId, upgraded: !!c.upgraded });
      me.hand = [];
      if (events) events.push({ type: 'shuffle', side, handToDeck: true });
      drawCards(state, side, cnt, events);
      break;
    }
    case 'triggerDeathrattle': {
      let list = [];
      if (e.t === 'self' || e.t === 'source') list = ctx.source ? [ctx.source] : [];
      else if (e.t === 'allFriendlyMinions') list = me.board.slice();
      else if (e.t === 'randomFriendlyMinion') list = me.board.length ? [pickRand(state, me.board)] : [];
      else list = me.board.slice();
      for (const u of list) {
        if (!u || u._silenced) continue;
        for (const x of (u.effects || []).filter((y) => y.trigger === 'deathrattle')) resolveEffect(state, x, { side, source: u, target: null, events });
      }
      checkDeaths(state, events);
      break;
    }
    case 'forceAttack': {
      const src = ctx.source; if (!src) break;
      const foeBoard = en.board.filter((u) => !u.kw.stealth && !u.kw.elusive);
      const pool = e.t === 'randomEnemyMinion' ? foeBoard.map((u) => minionRef(u, foe)) : [...foeBoard.map((u) => minionRef(u, foe)), heroRef(foe)];
      if (e.t === 'randomEnemyMinion' && !pool.length) break;
      const tg = pickRand(state, pool);
      const dmg = src.atk;
      events && events.push({ type: 'attack', attacker: minionRef(src, side), target: tg });
      damageCharacter(state, tg, dmg, { events, source: src, sourceSide: side });
      if (tg.type === 'minion') { const tu = findUnit(state, tg); if (tu && tu.atk > 0) damageCharacter(state, minionRef(src, side), tu.atk, { events, source: tu, sourceSide: foe }); }
      checkDeaths(state, events);
      break;
    }
    case 'grantDeathrattle': case 'grantBattlecry': {
      const trig = e.op === 'grantDeathrattle' ? 'deathrattle' : 'battlecry';
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        const fx = (e.fx || []).map((x) => ({ ...x, trigger: trig }));
        u.effects = [...(u.effects || []), ...fx];
        if (e.kw) { u.kw = { ...u.kw, [e.kw]: true }; u._baseKw = { ...(u._baseKw || u.kw), [e.kw]: true }; }
        if (events) events.push({ type: 'grant', target: tg, trigger: trig });
      }
      break;
    }
    case 'addCorpse': { me.corpses = (me.corpses || 0) + v; if (events) events.push({ type: 'corpse', side, amount: v }); break; }
    case 'fullHealHero': { me.hp = me.maxHp; if (events) events.push({ type: 'heal', target: { type: 'hero', side }, amount: me.maxHp }); break; }
    case 'destroyEnemySecrets': { en.secrets = []; if (events) events.push({ type: 'secretsCleared', side: foe }); break; }
    case 'copyEnemySecrets': { me.secrets = [...me.secrets, ...en.secrets]; if (events) events.push({ type: 'secretsCopied', side }); break; }
    case 'unlockOverload': { me.locked = 0; me.overload = 0; if (events) events.push({ type: 'unlockOverload', side }); break; }
    case 'giveCoinToEnemy': { addToHand(state, foe, makeCardInstance(state, 'coin', false)); break; }
    case 'forceAttackTarget': {
      const src = ctx.source; if (!src) break;
      const pool = en.board.filter((u) => !u.kw.stealth && !u.kw.elusive);
      if (!pool.length) break;
      const atk = pickRand(state, pool);
      events && events.push({ type: 'attack', attacker: minionRef(atk, foe), target: minionRef(src, side) });
      damageCharacter(state, minionRef(src, side), atk.atk, { events, source: atk, sourceSide: foe });
      if (src.atk > 0) damageCharacter(state, minionRef(atk, foe), src.atk, { events, source: src, sourceSide: side });
      checkDeaths(state, events);
      break;
    }
    case 'drawCostSpells': {
      const costs = e.costs || [];
      for (const cc of costs) {
        const idx = me.deck.findIndex((d) => { const c = V5_CARDS[d.cardId]; return c && c.type === 'spell' && (c.cost ?? 0) === cc; });
        if (idx < 0) continue;
        const [next] = me.deck.splice(idx, 1);
        addToHand(state, side, makeCardInstance(state, next.cardId, next.upgraded));
      }
      break;
    }
    case 'overload': { me.overload = (me.overload || 0) + v; if (events) events.push({ type: 'overload', side, amount: v }); break; }
    case 'equip': {
      if (e.cardId && V5_CARDS[e.cardId]) {
        const c = V5_CARDS[e.cardId];
        me.weapon = { cardId: c.id, upgraded: false, name: c.name, atk: c.atk, dur: c.dur, maxDur: c.dur };
        if (events) events.push({ type: 'equip', side, name: c.name, atk: c.atk, dur: c.dur });
      } else if (e.atk != null || e.dur != null) {
        const atk = e.atk ?? 1, dur = e.dur ?? 1;
        me.weapon = { cardId: 'token_weapon', upgraded: false, name: e.name || '武器', atk, dur, maxDur: dur };
        if (events) events.push({ type: 'equip', side, name: e.name || '武器', atk, dur });
      }
      break;
    }
    case 'extraAttack': { me.extraAttacks = (me.extraAttacks || 0) + (v || 1); break; }
    case 'costMod': case 'costSet': {
      let list = me.hand;
      if (e.t === 'handMinions') list = me.hand.filter((c) => c.type === 'minion');
      else if (e.t === 'handSpells') list = me.hand.filter((c) => c.type === 'spell');
      else if (e.t === 'handWeapons') list = me.hand.filter((c) => c.type === 'weapon');
      for (const c of list) { if (e.op === 'costSet') c._costSet = e.v; else c._costMod = (c._costMod || 0) + (e.v || 0); }
      break;
    }
    case 'reduceCost': {
      const hand = me.hand;
      let list = [];
      if (e.t === 'randomHand') { if (hand.length) list = [pickRand(state, hand)]; }
      else if (e.t === 'handSpells') list = hand.filter((c) => c.type === 'spell');
      else if (e.t === 'handMinions') list = hand.filter((c) => c.type === 'minion');
      else if (e.t === 'handNotSource') list = hand.filter((c) => c.uid !== (ctx.sourceInst?.uid));
      else list = hand.slice();
      for (const c of list) { c._costMod = (c._costMod || 0) + (e.delta ?? -Math.abs(v || 1)); if (e.setCost != null) c._costSet = e.setCost; }
      if (events) events.push({ type: 'buff', side, cost: true });
      break;
    }
    case 'setCost': {
      for (const tg of targets) {
        if (tg.type !== 'minion') continue;
        const u = findUnit(state, tg); if (!u) continue;
        u.cost = e.v ?? u.cost;
      }
      break;
    }
    case 'recruit': {
      const n = Math.max(1, v || 1);
      for (let i = 0; i < n; i++) {
        if (me.board.length >= MAX_BOARD) break;
        let idx = -1;
        for (let k = me.deck.length - 1; k >= 0; k--) { const c = V5_CARDS[me.deck[k].cardId]; if (c && c.type === 'minion' && matchFilter(c, e.filter || {}, state, side)) { idx = k; break; } }
        if (idx < 0) break;
        const [next] = me.deck.splice(idx, 1);
        const inst = makeCardInstance(state, next.cardId, next.upgraded);
        const u = minionFromInstance(inst, true);
        me.board.push(u);
        if (events) events.push({ type: 'summon', side, uid: u.uid, cardId: u.cardId, name: u.name });
      }
      refreshAuras(state);
      break;
    }
    case 'dredge': {
      const n = Math.min(3, me.deck.length);
      if (!n) break;
      const bottom = me.deck.slice(0, n);
      let best = bottom[0], bestV = -1;
      for (const d of bottom) { const c = V5_CARDS[d.cardId]; const val = simpleCardValue(c) + rand(state) * 0.01; if (val > bestV) { bestV = val; best = d; } }
      me.deck = me.deck.filter((d) => d !== best);
      me.deck.push(best);
      if (events) events.push({ type: 'dredge', side, name: V5_CARDS[best.cardId]?.name || '' });
      break;
    }
    case 'counter': { if (ctx.triggerCtx) ctx.triggerCtx.cancel = true; break; }
    case 'counterMinion': { /* handled by secret ctx.cancelSummon */ if (ctx.triggerCtx) ctx.triggerCtx.cancel = true; break; }
    case 'destroyWeapon': { const wp = state.players[e.t === 'friendly' ? side : foe].weapon; if (wp) { state.players[e.t === 'friendly' ? side : foe].weapon = null; if (events) events.push({ type: 'weaponBreak', side: e.t === 'friendly' ? side : foe }); } break; }
    // ---- 灌注：升级当前英雄技能（数值随灌注等级提升）
    case 'imbue': {
      me.imbueLevel = (me.imbueLevel || 0) + 1;
      const lv = me.imbueLevel;
      const base = me.heroPower || { cost: 2, fx: [], name: '英雄技能', text: '' };
      const fx = (base.fx || []).map((x) => {
        const o = { ...x };
        if (['damage', 'heal', 'armor', 'heroAtk', 'setHeroHp'].includes(o.op)) o.v = (Number(o.v) || 0) + lv;
        else if (o.op === 'summon') o.v = Math.max(1, (Number(o.v) || 1) + (lv >= 2 ? 1 : 0));
        return o;
      });
      me.heroPower = { ...base, fx, upgraded: true, name: lv > 1 ? '强化·' + (base.name || '英雄技能') : (base.name || '灌注技能') };
      if (events) events.push({ type: 'imbue', side, level: lv, name: me.heroPower.name });
      break;
    }
    // ---- 休眠：N 回合内不能攻击/被选中，回合开始递减
    case 'dormant': {
      let u = ctx.source;
      const tRef = ctx.target;
      if (tRef) { const tu = findUnit(state, tRef); if (tu) u = tu; }
      if (u) { u.dormant = true; u.dormantTurns = e.v || 2; if (events) events.push({ type: 'dormant', side, uid: u.uid, turns: u.dormantTurns }); }
      break;
    }
    // ---- 注能：友方随从死亡时为手牌中的注能牌积累进度，达标后升级
    case 'infuseTick': {
      for (const inst of me.hand.slice()) {
        if (!(inst.infuseNeed > 0)) continue;
        inst.infuseNeed -= 1;
        if (inst.infuseNeed <= 0) {
          if (inst.infuseFx) { inst.effects = [...(inst.effects || []), ...inst.infuseFx]; }
          if (inst.infuseAtk) inst._buffAtk = (inst._buffAtk || 0) + inst.infuseAtk;
          if (inst.infuseHp) inst._buffHp = (inst._buffHp || 0) + inst.infuseHp;
          inst.infused = true;
          if (events) events.push({ type: 'infused', side, name: inst.name });
        }
      }
      break;
    }
    // ---- 星舰：组件死亡累加属性；发射时按累计属性召唤星舰
    case 'starshipAccumulate': {
      const src = ctx.source; if (!src) break;
      me.starship = me.starship || { atk: 0, hp: 0, built: false, components: 0 };
      me.starship.atk += Math.max(0, src.baseAtk ?? src.atk ?? 0);
      me.starship.hp += Math.max(1, src.baseHp ?? src.maxHp ?? src.hp ?? 1);
      me.starship.components = (me.starship.components || 0) + 1;
      me.starship.built = true;
      if (events) events.push({ type: 'starshipBuild', side, atk: me.starship.atk, hp: me.starship.hp, components: me.starship.components });
      break;
    }
    case 'starshipLaunch': {
      const st = me.starship;
      if (!st || !st.built) break;
      if (me.board.length >= MAX_BOARD) break;
      const u = makeDynUnit(state, { name: '星舰', atk: Math.min(12, st.atk), hp: Math.min(12, st.hp), kw: [] });
      me.board.push(u);
      if (events) events.push({ type: 'summon', side, uid: u.uid, cardId: u.cardId, name: u.name });
      fireTriggers(state, 'onSummon', { side, summoned: u, race: u.race || null }, events);
      me.starship = { atk: 0, hp: 0, built: false, components: 0 };
      refreshAuras(state);
      break;
    }
    // ---- 微缩：获取一张 1 费 1/1 的复制置入手牌
    case 'miniaturize': {
      const src = ctx.source;
      const name = src ? src.name + ' 复制' : '微缩复制';
      const inst = { ...makeCardInstance(state, 'token_tokenminion', false), name, cost: 1, type: 'minion', atk: 1, hp: 1, _costSet: 1 };
      addToHand(state, side, inst);
      if (events) events.push({ type: 'miniaturize', side, name });
      break;
    }
    // ---- 黑暗赠礼：随机获得一项赠礼加成
    case 'darkGift': {
      const gifts = ['buff', 'shield', 'armor', 'draw'];
      const g = gifts[Math.floor(rand(state) * gifts.length)];
      if (g === 'buff' && me.board.length) { const u = pickRand(state, me.board); u.buffAtk = (u.buffAtk || 0) + 2; u.buffHp = (u.buffHp || 0) + 2; recomputeUnit(u); }
      else if (g === 'shield' && me.board.length) { const u = pickRand(state, me.board); u.kw = { ...u.kw, divineShield: true }; u._baseKw = { ...(u._baseKw || u.kw), divineShield: true }; }
      else if (g === 'armor') { me.armor += 4; if (events) events.push({ type: 'armor', side, amount: 4, total: me.armor }); }
      else drawCards(state, side, 1, events);
      if (events) events.push({ type: 'darkGift', side, gift: g });
      break;
    }
    // ---- 腐蚀：手中存在更高费牌时升级为腐蚀版本
    case 'corruptCheck': {
      for (const inst of me.hand.slice()) {
        if (!inst.corrupt || inst.corrupted) continue;
        const thr = inst.corrupt.threshold ?? 0;
        const higher = me.hand.some((x) => x.uid !== inst.uid && (x.cost || 0) >= thr);
        if (!higher) continue;
        if (inst.corruptId && V5_CARDS[inst.corruptId]) {
          const ci = makeCardInstance(state, inst.corruptId, false);
          const idx = me.hand.findIndex((x) => x.uid === inst.uid);
          if (idx >= 0) me.hand[idx] = ci;
        } else if (inst.corruptFx) {
          inst.effects = [...(inst.effects || []), ...inst.corruptFx];
          if (inst.corruptAtk) inst._buffAtk = (inst._buffAtk || 0) + inst.corruptAtk;
          if (inst.corruptHp) inst._buffHp = (inst._buffHp || 0) + inst.corruptHp;
          inst.corrupted = true;
        }
        if (events) events.push({ type: 'corrupt', side, name: inst.name });
      }
      break;
    }
    // ---- 腐蚀术：腐蚀你手牌中的所有卡牌（有腐蚀定义的升级，其余标记为已腐蚀）
    case 'corruptAllHand': {
      for (const inst of me.hand.slice()) {
        if (inst.corrupt && !inst.corrupted) {
          if (inst.corruptId && V5_CARDS[inst.corruptId]) {
            const ci = makeCardInstance(state, inst.corruptId, false);
            const idx = me.hand.findIndex((x) => x.uid === inst.uid);
            if (idx >= 0) me.hand[idx] = ci;
          } else if (inst.corruptFx) {
            inst.effects = [...(inst.effects || []), ...inst.corruptFx];
            if (inst.corruptAtk) inst._buffAtk = (inst._buffAtk || 0) + inst.corruptAtk;
            if (inst.corruptHp) inst._buffHp = (inst._buffHp || 0) + inst.corruptHp;
            inst.corrupted = true;
          }
        }
        inst.corrupted = true;
        if (events) events.push({ type: 'corruptAllHand', side, name: inst.name });
      }
      break;
    }
    // ---- 暮光头领古加尔：对战开始时 50% 几率用随机畸变腐蚀本局对战
    case 'matchCorrupt': {
      const roll = rand(state);
      if (roll >= 0.5) { if (events) events.push({ type: 'matchCorruptMiss', side, roll: +roll.toFixed(4) }); break; }
      me.matchCorrupted = true;
      const gifts = ['buff', 'shield', 'armor', 'draw'];
      const g = gifts[Math.floor(rand(state) * gifts.length)];
      if (g === 'buff' && me.board.length) { const u = pickRand(state, me.board); u.buffAtk = (u.buffAtk || 0) + 2; u.buffHp = (u.buffHp || 0) + 2; recomputeUnit(u); }
      else if (g === 'shield' && me.board.length) { const u = pickRand(state, me.board); u.kw = { ...u.kw, divineShield: true }; u._baseKw = { ...(u._baseKw || u.kw), divineShield: true }; }
      else if (g === 'armor') { me.armor += 4; if (events) events.push({ type: 'armor', side, amount: 4, total: me.armor }); }
      else drawCards(state, side, 1, events);
      if (events) events.push({ type: 'matchCorrupt', side, gift: g });
      break;
    }
    // ---- 蛮鱼挑战者：你的下一个延系效果会触发两次
    case 'doubleNextKindred': {
      me.kindredDouble = true;
      if (events) events.push({ type: 'kindredDouble', side });
      break;
    }
    // ---- 星系投影（法术迸发）：吸收法术能量，按所施法术法力值获得护甲
    case 'spellburstAbsorb': {
      const amt = Math.max(1, me.lastSpellCost || 1);
      me.armor += amt;
      if (events) events.push({ type: 'spellburstAbsorb', side, amount: amt });
      break;
    }
    // ---- 兆示：揭示牌库顶并择优（近似为探底）
    case 'omen': {
      const n = Math.min(3, me.deck.length);
      if (!n) break;
      const bottom = me.deck.slice(0, n);
      let best = bottom[0], bestV = -1;
      for (const d of bottom) { const c = V5_CARDS[d.cardId]; const val = simpleCardValue(c) + rand(state) * 0.01; if (val > bestV) { bestV = val; best = d; } }
      me.deck = me.deck.filter((d) => d !== best);
      me.deck.push(best);
      if (events) events.push({ type: 'omen', side, name: V5_CARDS[best.cardId]?.name || '' });
      break;
    }
    // ---- 发掘：发掘一个宝藏（发现一张牌，费用-1；发掘次数累计，供“发掘过两次”条件判定）
    case 'excavate': {
      me.excavateCount = (me.excavateCount || 0) + 1;
      const tier = me.excavateCount;
      const pool = poolIds(e.filter || {}, state, side);
      if (pool.length) {
        const picks = [];
        const copy = pool.slice();
        for (let i = 0; i < Math.min(3, copy.length); i++) { const k = Math.floor(rand(state) * copy.length); picks.push(copy.splice(k, 1)[0]); }
        let best = picks[0], bestV = -1;
        for (const id of picks) { const c = V5_CARDS[id]; const val = simpleCardValue(c) + rand(state) * 0.01; if (val > bestV) { bestV = val; best = id; } }
        const inst = makeCardInstance(state, best, false);
        inst._excavateTier = tier;
        if (e.setCost != null) inst._costSet = e.setCost;
        else inst._costMod = (inst._costMod || 0) + (e.delta ?? -1);
        addToHand(state, side, inst);
        if (events) events.push({ type: 'excavate', side, cardId: best, name: inst.name, tier });
      }
      break;
    }
    // ---- 巨型：召唤附属肢体 token
    case 'colossal': {
      const ids = (e.ids || []).filter((id) => V5_CARDS[id]);
      for (const id of ids) {
        if (me.board.length >= MAX_BOARD) break;
        const inst = makeCardInstance(state, id, false);
        if (inst.type !== 'minion') continue;
        const u = minionFromInstance(inst, false);
        me.board.push(u);
        if (events) events.push({ type: 'summon', side, uid: u.uid, cardId: u.cardId, name: u.name });
        fireTriggers(state, 'onSummon', { side, summoned: u, race: u.race || null }, events);
      }
      // 无附属肢体牌时：按描述生成巨型肢体衍生物（dyn 或默认 3/3）
      if (!ids.length) {
        const limbs = Math.max(1, e.v || 1);
        for (let i = 0; i < limbs; i++) {
          if (me.board.length >= MAX_BOARD) break;
          const dyn = e.dyn || { name: '巨型肢体', atk: 3, hp: 3, kw: [] };
          const u = makeDynUnit(state, dyn);
          me.board.push(u);
          if (events) events.push({ type: 'summon', side, uid: u.uid, cardId: u.cardId, name: u.name });
          fireTriggers(state, 'onSummon', { side, summoned: u, race: u.race || null }, events);
        }
      }
      refreshAuras(state);
      break;
    }
    // ---- 溅射：对攻击目标相邻的随从造成等同攻击力的伤害
    // ---- 回溯：两种结果均保留（再执行一次本来源的战吼/法术效果）
    case 'rewind': {
      const src = ctx.source;
      if (!src) break;
      const fx = (src.effects || []).filter((e) => e.op !== 'rewind' && (e.trigger === 'battlecry' || e.trigger === 'spell'));
      for (const e of fx) {
        resolveEffect(state, { ...e }, { side, source: src, target: ctx.target, events, sourceSide: side });
      }
      break;
    }
    case 'splashAdjacent': {
      const src = ctx.source;
      const tgt = ctx.target ? findUnit(state, ctx.target) : null;
      if (!src || !tgt) break;
      // 棋盘单位不带 side 字段：目标归属以 ref.side 为准，回退为按棋盘包含关系推断
      const tSide = (ctx.target && (ctx.target.side === 'player' || ctx.target.side === 'enemy')) ? ctx.target.side : (state.players[side].board.includes(tgt) ? side : foe);
      const board = state.players[tSide].board;
      const idx = board.indexOf(tgt);
      const neighbors = [board[idx - 1], board[idx + 1]].filter(Boolean);
      for (const nb of neighbors) {
        resolveOnce(state, { op: 'damage', t: 'target', v: src.atk }, { source: src, target: minionRef(nb, tSide), events }, side);
      }
      break;
    }
    case 'noop': default: break;
  }
}

// ------------------------------------------------------------------ 触发器系统
function minionTriggers(state, trigger, ctx, events, opts = {}) {
  for (const sd of ['player', 'enemy']) {
    const p = state.players[sd];
    for (const u of p.board.slice()) {
      if (u._silenced || !u.effects || !u.effects.length) continue;
      for (const e of u.effects) {
        if (e.trigger !== trigger) continue;
        if (e.who === 'enemy' && ctx.side === sd) continue;
        if (e.who === 'friendly' && ctx.side !== sd) continue;
        if (e.when && e.when !== ctx.kind) continue;
        // 只对本随从或友方/敌方相关事件：按目标归属过滤
        if (trigger === 'onSelfDamaged' && ctx.targetUid && ctx.targetUid !== u.uid) continue;
        if (trigger === 'onFriendlyDamaged' && ctx.side !== sd) continue;
        if (trigger === 'onFriendlyDeath' && ctx.side !== sd) continue;
        if (trigger === 'onHeal' && ctx.side !== sd) continue;
        if (trigger === 'onOverheal') {
          if (ctx.side !== sd) continue;
          if (ctx.target && ctx.target.type === 'hero') continue; // 英雄过量不触发随从的过量效果
          if (ctx.targetUid && ctx.targetUid !== u.uid) continue; // 仅被过量治疗的随从自身触发
        }
        if (trigger === 'onHeroHeal' && ctx.side !== sd) continue;
        if (trigger === 'onHeroDamaged' && ctx.side !== sd) continue;
        if ((trigger === 'onCardPlayed' || trigger === 'onPlayMinion') && ctx.playedUid && u.uid === ctx.playedUid) continue; // 打出的随从自身不触发自己的“使用/打出随从后”
        if (trigger === 'onSummon' && ctx.side !== sd) continue;
        if (trigger === 'onDraw' && ctx.side !== sd) continue;
        if (trigger === 'onDiscard' && ctx.side !== sd) continue;
        if (trigger === 'onFreeze' && ctx.side !== sd) continue;
        if ((trigger === 'endOfTurn' || trigger === 'startOfTurn') && ctx.side !== sd && e.who !== 'any') continue;
        if ((trigger === 'onSpellCast' || trigger === 'onPlayMinion' || trigger === 'onCardPlayed' || trigger === 'onHeroPower')) {
          if (e.who === 'enemy') { if (ctx.side === sd) continue; }
          else if (ctx.side !== sd) continue;
        }
        if (trigger === 'afterHeroAttack' && ctx.side !== sd) continue;
        if (trigger === 'frenzy') { if (ctx.targetUid !== u.uid) continue; }
        // ctx 侧相对 owner 的敌人视角
        const localCtx = { ...ctx, side: sd, source: u, sourceSide: sd, target: relTargetFor(u, sd, ctx) };
        if (e.cond && !checkCond(state, e.cond, localCtx)) continue;
        resolveEffect(state, e, { side: sd, source: u, target: localCtx.target, events, triggerCtx: ctx, sourceSide: sd, amount: ctx.amount || 0, targetUid: ctx.targetUid, kind: ctx.kind });
        if (opts.once) break;
      }
    }
  }
}
function relTargetFor(u, sd, ctx) {
  if (!ctx.target) return null;
  // 若触发与某随从相关（例如受伤的随从），当它在自己方时给它正确的 side
  if (ctx.target.type === 'minion') return ctx.target;
  return ctx.target;
}
function secretMatches(when, trigger, secretSide, ctx) {
  switch (when) {
    case 'enemySpell': return trigger === 'onSpellCast' && ctx.side !== secretSide;
    case 'enemyMinionPlayed': return trigger === 'onPlayMinion' && ctx.side !== secretSide;
    case 'enemyCardPlayed': return trigger === 'onCardPlayed' && ctx.side !== secretSide;
    case 'enemyAttacks': return trigger === 'onAttackDeclared' && ctx.side !== secretSide;
    case 'enemyAttacksHero': return trigger === 'onHeroAttacked' && ctx.side !== secretSide;
    case 'enemyAttacksMinion': return trigger === 'onMinionAttacked' && ctx.side !== secretSide;
    case 'selfHeroDamaged': return trigger === 'onHeroDamaged' && ctx.side === secretSide;
    case 'selfMinionAttacked': return trigger === 'onFriendlyAttacked' && ctx.side === secretSide;
    case 'selfMinionDies': return trigger === 'onFriendlyDeath' && ctx.side === secretSide;
    case 'enemyDraws': return trigger === 'onDraw' && ctx.side !== secretSide;
    case 'turnStart': return trigger === 'startOfTurn' && ctx.side === secretSide;
    case 'enemyHeroAttack': return trigger === 'onHeroAttacked' && ctx.side !== secretSide;
    default: return false;
  }
}
function fireSecrets(state, trigger, ctx, events) {
  for (const sd of ['player', 'enemy']) {
    const p = state.players[sd];
    if (!p.secrets || !p.secrets.length) continue;
    for (const sec of p.secrets.slice()) {
      if (!secretMatches(sec.when, trigger, sd, ctx)) continue;
      p.secrets = p.secrets.filter((x) => x !== sec);
      if (events) events.push({ type: 'secretTrigger', side: sd, name: sec.name });
      for (const e of sec.effects || []) resolveEffect(state, e, { side: sd, source: null, target: ctx.target || null, events, triggerCtx: ctx });
    }
  }
}

export function fireTriggers(state, trigger, ctx = {}, events = null) {
  if (state._noTriggers || state.winner) return;
  if ((state._trigDepth || 0) > 12) return;
  state._trigDepth = (state._trigDepth || 0) + 1;
  try {
    // 把事件目标补全（用于 onSelfDamaged 等）
    const c2 = { ...ctx };
    if (c2.target && c2.target.type === 'minion' && c2.targetUid == null) c2.targetUid = c2.target.uid;
    if (trigger === 'onDamaged') {
      // 直接对受伤随从触发 onSelfDamaged & onFriendlyDamaged 通过 onDamaged 组合
      minionTriggers(state, 'onSelfDamaged', c2, events);
      minionTriggers(state, 'onFriendlyDamaged', c2, events);
    }
    minionTriggers(state, trigger, c2, events);
    fireSecrets(state, trigger, c2, events);
    // 任务进度
    questTick(state, trigger, c2, events);
  } finally { state._trigDepth -= 1; }
}

function questTick(state, trigger, ctx, events) {
  const map = { onSpellCast: 'spell', onPlayMinion: 'minion', onSummon: 'summon', onAttackDeclared: 'attack', onHeroDamaged: 'heroDamaged', onDraw: 'draw', onHeroPower: 'heroPower', onDiscard: 'discard', onFreeze: 'freeze', onCardPlayed: 'card', onFriendlyDeath: 'death' };
  const on = map[trigger]; if (!on) return;
  for (const sd of ['player', 'enemy']) {
    const p = state.players[sd]; const q = p.quest;
    if (!q || q.on !== on) continue;
    if (trigger === 'onHeroDamaged' && ctx.side !== sd) continue;
    if ((trigger === 'onSpellCast' || trigger === 'onPlayMinion' || trigger === 'onSummon' || trigger === 'onAttackDeclared' || trigger === 'onDraw' || trigger === 'onHeroPower' || trigger === 'onDiscard' || trigger === 'onCardPlayed' || trigger === 'onFreeze' || trigger === 'onFriendlyDeath') && ctx.side !== sd) continue;
    if (q.filter) {
      if (on === 'minion' && !raceMatch(V5_CARDS[ctx.cardId] || {}, q.filter.race || '')) continue;
    }
    q.progress = (q.progress || 0) + (q.step || 1);
    if (events) events.push({ type: 'questProgress', side: sd, name: q.name, progress: q.progress, need: q.need });
    if (q.progress >= (q.need || 1)) {
      p.quest = null;
      if (events) events.push({ type: 'questDone', side: sd, name: q.name });
      for (const e of q.reward || []) resolveEffect(state, e, { side: sd, source: null, target: null, events });
      checkDeaths(state, events);
    }
  }
}

// ------------------------------------------------------------------ 出牌 / 攻击 / 英雄技能
function resolveChoose(state, inst, action, side, events, source) {
  let list = null;
  if (inst.chooseOne?.length) list = inst.chooseOne;
  else if (inst.titan?.length && action.option != null) list = inst.titan;
  if (!list) return false;
  let opt = action.option;
  if (opt == null || opt < 0 || opt >= list.length) {
    // 自动选择：评价值最高的一项
    let best = 0, bestV = -1;
    for (let i = 0; i < list.length; i++) {
      let val = 0;
      for (const e of list[i].effects || list[i]) { val += (e.v || 1) * ({ damage: 1.1, draw: 1.6, buff: 1.3, summon: 1.5, destroy: 1.8, heal: 0.6, armor: 0.6, addKw: 1.2 }[e.op] || 1); }
      if (val > bestV) { bestV = val; best = i; }
    }
    opt = best;
  }
  const chosen = list[opt] || list[0];
  const effs = Array.isArray(chosen) ? chosen : (chosen.effects || chosen.fx || []);
  if (events) events.push({ type: 'combo', side, name: inst.name, choose: opt });
  const tgt = action.target || null;
  for (const e of effs) resolveEffect(state, e, { side, source, target: tgt, events, spell: inst.type === 'spell' });
  return true;
}

function playCard(state, side, action, events) {
  const p = state.players[side];
  const foe = other(side);
  const inst = p.hand[action.handIndex];
  if (!inst || state.winner) return false;
  const cost = cardCost(state, side, inst);
  if (cost > p.mana) return false;
  const isMagneticAttach = inst.magnetic && action.target && action.target.type === 'minion';
  if (inst.type === 'minion' && !isMagneticAttach && p.board.length >= MAX_BOARD) return false;
  if (inst.target) {
    const ok = targetsForInst(state, side, inst.target, inst).some((t) => sameRef(t, action.target));
    if (!ok) return false;
  }
  if (inst.secret) {
    if ((p.secrets || []).length >= 5) return false;
    if ((p.secrets || []).some((s) => s.cardId === inst.cardId)) return false;
  }
  // 出牌前：秘密拦截（法术反制等）
  if (inst.type === 'spell' && !inst.secret) {
    const pre = { side, cardId: inst.cardId, name: inst.name, kind: null, cancel: false };
    fireSecrets(state, 'onSpellCast', { ...pre, target: action.target || null }, events);
    if (pre.cancel) {
      p.mana -= cost; p.hand.splice(action.handIndex, 1); p.stats.cardsPlayed += 1;
      p.cardsPlayedThisTurn = (p.cardsPlayedThisTurn || 0) + 1; p.cardsPlayedThisGame = (p.cardsPlayedThisGame || 0) + 1;
      events.push({ type: 'play', side, cardId: inst.cardId, name: inst.name, upgraded: inst.upgraded, type2: inst.type, uid: inst.uid, countered: true });
      events.push({ type: 'countered', side, name: inst.name });
      return true;
    }
  }
  p.mana -= cost;
  const handLenBefore = p.hand.length;
  const handIdx = action.handIndex;
  p.hand.splice(handIdx, 1);
  p.stats.cardsPlayed += 1;
  p.cardsPlayedThisGame = (p.cardsPlayedThisGame || 0) + 1;
  p.cardsPlayed.push(inst.cardId);
  p.lastPlayedType = inst.type;
  p.lastPlayedRace = inst.race || inst.provides || null;
  const comboActive = (inst.combo && inst.combo.length) && (p.cardsPlayedThisTurn || 0) > 0;
  // 流放：从手牌最左或最右打出
  const outcastActive = handLenBefore === 1 || handIdx === 0 || handIdx === handLenBefore - 1;
  p.cardsPlayedThisTurn = (p.cardsPlayedThisTurn || 0) + 1;
  if (inst.type === 'spell') { p.spellsThisTurn = (p.spellsThisTurn || 0) + 1; p.lastSpellCost = inst.cost || 0; }
  if (inst.type === 'spell') p.spellsCast.push(inst.cardId);
  if (inst.overload) p.overload = (p.overload || 0) + inst.overload;
  events.push({ type: 'play', side, cardId: inst.cardId, name: inst.name, upgraded: inst.upgraded, type2: inst.type, uid: inst.uid, combo: !!comboActive });

  const tgt = action.target || null;
  if (inst.type === 'minion') {
    if (isMagneticAttach) {
      const host = findUnit(state, action.target);
      if (host && p.board.includes(host)) {
        const addA = inst.atk + (inst._buffAtk || 0), addH = inst.hp + (inst._buffHp || 0);
        host.baseAtk = (host.baseAtk ?? host.atk ?? 0) + addA;
        host.baseHp = (host.baseHp ?? host.maxHp ?? host.hp ?? 1) + addH;
        for (const k of inst.kw) { host.kw = { ...host.kw, [k]: true }; host._baseKw = { ...(host._baseKw || {}), [k]: true }; }
        if (inst.effects?.length) host.effects = [...(host.effects || []), ...inst.effects];
        if (inst.spellPower) host.spellPower = (host.spellPower || 0) + inst.spellPower;
        recomputeUnit(host);
        for (const e of (inst.effects || []).filter((x) => x.trigger === 'battlecry' || (x.trigger === 'quickdraw' && inst._drawnThisTurn))) resolveEffect(state, e, { side, source: host, target: tgt, events });
        if (comboActive) for (const e of inst.combo) resolveEffect(state, e, { side, source: host, target: tgt, events });
        if (events) events.push({ type: 'buff', target: minionRef(host, side), atk: inst.atk, hp: inst.hp, magnetic: true });
        refreshAuras(state); checkDeaths(state, events);
        return true;
      }
    }
    const u = minionFromInstance(inst, true);
    inst._playedUid = u.uid; // v6.6：用于 onCardPlayed 排除“打出自己触发自己”
    if (inst._buffAtk || inst._buffHp) { u.baseAtk += inst._buffAtk || 0; u.baseHp = Math.max(1, u.baseHp + (inst._buffHp || 0)); u.maxHp = u.baseHp; u.hp = u.maxHp; }
    const pos = Math.max(0, Math.min(p.board.length, action.pos == null ? p.board.length : action.pos));
    p.board.splice(pos, 0, u);
    refreshAuras(state);
    for (const e of (u.effects || []).filter((x) => x.trigger === 'battlecry' || (x.trigger === 'quickdraw' && inst._drawnThisTurn))) resolveEffect(state, e, { side, source: u, target: tgt, events, sourceSide: side });
    if (comboActive) {
      events.push({ type: 'combo', side, name: inst.name });
      for (const e of inst.combo) resolveEffect(state, e, { side, source: u, target: tgt, events });
    }
    if (inst.chooseOne?.length) resolveChoose(state, inst, action, side, events, u);
    if (inst.titan?.length && action.option != null) resolveChoose(state, inst, { ...action, option: action.option }, side, events, u);
    if (outcastActive) for (const e of (inst.effects || []).filter((x) => x.trigger === 'outcast')) resolveEffect(state, e, { side, source: u, target: tgt, events });
    checkDeaths(state, events);
    fireTriggers(state, 'onPlayMinion', { side, cardId: inst.cardId, target: minionRef(u, side), race: inst.race || null, playedUid: u.uid }, events);
  } else if (inst.type === 'spell') {
    if (inst.secret) {
      (p.secrets || (p.secrets = [])).push({ cardId: inst.cardId, name: inst.name, when: inst.effects[0]?.when || null, effects: (inst.effects || []).filter((x) => x.trigger === 'secret' || x.trigger === 'spell').map((x) => ({ ...x, trigger: undefined })) });
      events.push({ type: 'secret', side, name: inst.name, cardId: inst.cardId });
      refreshAuras(state);
    } else {
      for (const e of (inst.effects || []).filter((x) => x.trigger === 'spell' || (x.trigger === 'quickdraw' && inst._drawnThisTurn))) resolveEffect(state, e, { side, source: null, target: tgt, events, spell: true });
      if (comboActive) {
        events.push({ type: 'combo', side, name: inst.name });
        for (const e of inst.combo) resolveEffect(state, e, { side, source: null, target: tgt, events, spell: true });
      }
      if (inst.chooseOne?.length) resolveChoose(state, inst, action, side, events, null);
      if (outcastActive) for (const e of (inst.effects || []).filter((x) => x.trigger === 'outcast')) resolveEffect(state, e, { side, source: null, target: tgt, events, spell: true });
      checkDeaths(state, events);
      // 法术迸发 + 施法触发
      for (const sd of ['player', 'enemy']) {
        for (const u of state.players[sd].board.slice()) {
          if (u._silenced) continue;
          if (sd === side && !u._spellburstUsed && (u.effects || []).some((e) => e.trigger === 'spellburst')) {
            u._spellburstUsed = true;
            for (const e of u.effects.filter((x) => x.trigger === 'spellburst')) resolveEffect(state, e, { side: sd, source: u, target: null, events });
          }
        }
        // 地标法术迸发：己方主动地标在施法后触发其法术迸发效果（一次性）
        if (sd === side) {
          const loc = state.players[sd].location;
          if (loc && !loc._spellburstUsed && (loc.fx || []).some((x) => x.trigger === 'spellburst')) {
            loc._spellburstUsed = true;
            for (const e of loc.fx.filter((x) => x.trigger === 'spellburst')) resolveEffect(state, e, { side: sd, source: null, target: null, events });
          }
        }
      }
      fireTriggers(state, 'onSpellCast', { side, cardId: inst.cardId, name: inst.name }, events);
    }
  } else if (inst.type === 'weapon') {
    p.weapon = { cardId: inst.cardId, upgraded: inst.upgraded, name: inst.name, atk: inst.atk, dur: inst.dur, maxDur: inst.dur };
    events.push({ type: 'equip', side, name: inst.name, atk: inst.atk, dur: inst.dur });
    for (const e of (inst.effects || []).filter((x) => x.trigger === 'battlecry')) resolveEffect(state, e, { side, source: null, target: tgt, events });
    if (comboActive) {
      events.push({ type: 'combo', side, name: inst.name });
      for (const e of inst.combo) resolveEffect(state, e, { side, source: null, target: tgt, events });
    }
    checkDeaths(state, events);
  } else if (inst.type === 'hero') {
    if (inst.heroArmor) { p.armor += inst.heroArmor; events.push({ type: 'armor', side, amount: inst.heroArmor, total: p.armor }); }
    p.heroCard = inst.cardId;
    if (inst.name) p.heroName = inst.name;
    if (inst.power) {
      p.heroPower = { name: inst.power.name || '英雄技能', cost: inst.power.cost ?? 2, fx: inst.power.fx || [], target: inst.power.target || null, text: inst.power.text || '' };
      p.heroPowerUsed = false;
      events.push({ type: 'heroPower', side, name: '新的英雄技能：' + p.heroPower.name });
    }
    for (const e of (inst.effects || []).filter((x) => x.trigger === 'battlecry')) resolveEffect(state, e, { side, source: null, target: tgt, events });
    if (comboActive) for (const e of inst.combo) resolveEffect(state, e, { side, source: null, target: tgt, events });
    checkDeaths(state, events);
  } else if (inst.type === 'location') {
    const loc = inst.location || { cost: 2, fx: [] };
    p.location = { cardId: inst.cardId, name: inst.name, cost: loc.cost ?? 2, fx: loc.fx || [], target: loc.target || null, dur: loc.dur ?? 2, maxDur: loc.dur ?? 2, ready: true, text: inst.text };
    events.push({ type: 'location', side, name: inst.name, cardId: inst.cardId });
    refreshAuras(state);
  }
  // 回响：本回合可重复使用，每次使用后再复制一张回到手牌（回合结束消失）
  if (Array.isArray(inst.kw) && inst.kw.includes('echo') && p.hand.length < MAX_HAND) {
    const cp = { ...inst, uid: state.uid++, _tempCopy: true, effects: inst.effects || [] };
    if (cp.kw) cp.kw = [...cp.kw];
    p.hand.push(cp);
    events.push({ type: 'echo', side, name: inst.name, cardId: inst.cardId });
  }
  // 双生法术：施放后再获得一张不带双生法术的复制（回合结束消失）
  if (inst.type === 'spell' && Array.isArray(inst.kw) && inst.kw.includes('twinspell') && p.hand.length < MAX_HAND) {
    const cp = { ...inst, uid: state.uid++, _tempCopy: true, kw: inst.kw.filter((k) => k !== 'twinspell'), effects: inst.effects || [] };
    p.hand.push(cp);
    events.push({ type: 'twinspell', side, name: inst.name, cardId: inst.cardId });
  }
  if (inst.quest) {
    p.quest = { ...inst.quest, cardId: inst.cardId, name: inst.name, progress: 0 };
    events.push({ type: 'quest', side, name: inst.name });
  }
  if (inst.type === 'spell' || inst.type === 'minion' || inst.type === 'weapon' || inst.type === 'hero') {
    fireTriggers(state, 'onCardPlayed', { side, cardId: inst.cardId, name: inst.name, cardType: inst.type, playedUid: inst._playedUid || null }, events);
  }
  // 腐蚀：打出更高费牌后，升级手中的腐蚀牌
  resolveEffect(state, { op: 'corruptCheck' }, { side, source: null, target: null, events });
  refreshAuras(state);
  updateWinner(state, events);
  return true;
}

export function attackersFor(state, side) {
  const p = state.players[side];
  const list = [];
  for (const u of p.board) {
    if (u.atk <= 0 || u.frozen || u.dormant) continue;
    if (u.kw && u.kw.cantAttack) continue;
    const max = u.kw.windfury ? 2 : 1;
    if ((u.attacksThisTurn || 0) >= max) continue;
    if (u.justPlayed && !u.kw.charge && !u.kw.rush) continue;
    list.push({ type: 'minion', uid: u.uid });
  }
  const hasWeapon = !!(p.weapon && p.weapon.atk > 0 && p.weapon.dur > 0);
  const maxHeroAtk = 1 + (p.extraAttacks || 0) + (p.heroPower?.extraAttacks || 0);
  if ((hasWeapon || (p.heroAtk || 0) > 0) && (p.attacksThisTurn || 0) < maxHeroAtk) list.push({ type: 'hero' });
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
    if (!taunts.length && !(a.kw.cantAttackHero)) out.push(heroRef(foe));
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
    if (a.kw.stealth) { a.kw = { ...a.kw, stealth: false }; if (a._baseKw) a._baseKw.stealth = false; } // 潜行随从攻击后显形
    events.push({ type: 'attack', attacker: minionRef(a, side), target: tgtRef });
    fireTriggers(state, 'onAttackDeclared', { side, attacker: minionRef(a, side), target: tgtRef }, events);
    if (tgtRef.type === 'hero') fireTriggers(state, 'onHeroAttacked', { side, attacker: minionRef(a, side), target: tgtRef }, events);
    else { fireTriggers(state, 'onHeroAttacked', { side, attacker: minionRef(a, side), target: tgtRef, toMinion: true }, events); fireTriggers(state, 'onMinionAttacked', { side: tgtRef.side, attacker: minionRef(a, side), target: tgtRef }, events); fireTriggers(state, 'onFriendlyAttacked', { side: tgtRef.side, attacker: minionRef(a, side), target: tgtRef }, events); }
    // 本随从攻击时
    if (!a._silenced) for (const e of (a.effects || []).slice()) if (e.trigger === 'onSelfAttack') resolveEffect(state, e, { side, source: a, target: tgtRef, events, triggerCtx: {} });
    const foeP = state.players[foe];
    const dmg = a.atk;
    const targetHpBefore = tgt ? tgt.hp : 0, targetAtkBefore = tgt ? tgt.atk : 0;
    let firstStrike = !!a.kw.megaWindfury && (a.attacksThisTurn || 0) === 1;
    damageCharacter(state, tgtRef, dmg, { events, source: a, sourceSide: side });
    if (tgt && tgt.atk > 0 && !(a.kw.divineShield && false)) {
      const ret = tgt.atk;
      damageCharacter(state, minionRef(a, side), ret, { events, source: tgt, sourceSide: foe });
    }
    const atkRef = minionRef(a, side);
    const killedTarget = !!(tgt && (tgt.hp <= 0 || tgt._poisoned));
    checkDeaths(state, events);
    const attackerAlive = !!findUnit(state, atkRef);
    // 击杀 / 荣誉击杀 / 过量击杀
    if (killedTarget && attackerAlive && tgt) {
      const a2 = findUnit(state, atkRef);
      if (a2 && !a2._silenced) for (const e of (a2.effects || []).slice()) if (e.trigger === 'onSelfKill') resolveEffect(state, e, { side, source: a2, target: null, events });
      if (targetAtkBefore >= 1 && targetAtkBefore >= (a.atk || 0)) {
        if (!a2._silenced) for (const e of (a2.effects || []).slice()) if (e.trigger === 'onHonorableKill') resolveEffect(state, e, { side, source: a2, target: null, events });
      }
      if (dmg > targetHpBefore) {
        if (!a2._silenced) for (const e of (a2.effects || []).slice()) if (e.trigger === 'onOverkill') resolveEffect(state, e, { side, source: a2, target: null, events });
      }
    }
    if (attackerAlive) {
      const a2 = findUnit(state, atkRef);
      if (a2 && !a2._silenced) for (const e of (a2.effects || []).slice()) if (e.trigger === 'afterSelfAttack') resolveEffect(state, e, { side, source: a2, target: null, events });
    }
    checkDeaths(state, events);
    return true;
  }
  // 英雄攻击
  if (action.attacker.type === 'hero') {
    const hasWeapon = !!(p.weapon && p.weapon.atk > 0 && p.weapon.dur > 0);
    const bonusAtk = p.heroAtk || 0;
    const maxHeroAtk = 1 + (p.extraAttacks || 0);
    if ((!hasWeapon && bonusAtk <= 0) || (p.attacksThisTurn || 0) >= maxHeroAtk) return false;
    const tgt = tgtRef.type === 'hero' ? null : findUnit(state, tgtRef);
    if (tgtRef.type === 'minion' && !tgt) return false;
    const foeP = state.players[foe];
    let wAtk = (hasWeapon ? p.weapon.atk : bonusAtk) + (hasWeapon ? bonusAtk : 0);
    if (hasWeapon) { p.weapon.dur -= 1; if (p.weapon.dur <= 0) { const w = p.weapon; events.push({ type: 'weaponBreak', side }); p.weapon = null; for (const e of (V5_CARDS[w.cardId]?.effects || []).filter((x) => x.trigger === 'deathrattle')) resolveEffect(state, e, { side, target: null, events }); } }
    p.heroAtk = 0;
    p.attacksThisTurn = (p.attacksThisTurn || 0) + 1;
    events.push({ type: 'attack', attacker: { type: 'hero', side }, target: tgtRef });
    fireTriggers(state, 'onAttackDeclared', { side, attacker: { type: 'hero', side }, target: tgtRef }, events);
    if (tgtRef.type === 'hero') fireTriggers(state, 'onHeroAttacked', { side, attacker: { type: 'hero', side }, target: tgtRef }, events);
    else { fireTriggers(state, 'onMinionAttacked', { side: tgtRef.side, attacker: { type: 'hero', side }, target: tgtRef }, events); fireTriggers(state, 'onFriendlyAttacked', { side: tgtRef.side, attacker: { type: 'hero', side }, target: tgtRef }, events); }
    damageCharacter(state, tgtRef, wAtk, { events, source: null, sourceSide: side });
    if (tgt && tgt.atk > 0) {
      const ret = tgt.atk;
      damageCharacter(state, heroRef(side), ret, { events });
    }
    checkDeaths(state, events);
    // 「在你的英雄攻击后」
    fireTriggers(state, 'afterHeroAttack', { side, target: tgtRef }, events);
    return true;
  }
  return false;
}
function fireTriggersByUnit(state, unit, trigger, ctx) {
  if (!unit || unit._silenced) return;
  for (const e of (unit.effects || []).slice()) if (e.trigger === trigger) resolveEffect(state, e, { side: ctx.side, source: unit, target: ctx.target || null, events: ctx.events, triggerCtx: ctx });
}

function useHeroPower(state, side, action, events) {
  const p = state.players[side];
  const hpw = p.heroPower;
  const charges = p.powerCharges || 1;
  if (p.powerUsedCount >= charges || p.mana < hpw.cost || state.winner) return false;
  if (hpw.target) {
    const ok = targetsFor(state, side, hpw.target).some((t) => sameRef(t, action.target));
    if (!ok) return false;
  }
  p.mana -= hpw.cost;
  p.powerUsedCount += 1;
  p.heroPowerUsed = true;
  events.push({ type: 'heroPower', side, name: hpw.name });
  const bonus = p.powerBonus || 0;
  for (const e of hpw.fx) {
    const e2 = e.op === 'damage' && bonus ? { ...e, v: (e.v || 0) + bonus } : e;
    resolveEffect(state, e2, { side, source: null, target: action.target || null, events });
  }
  checkDeaths(state, events);
  fireTriggers(state, 'onHeroPower', { side, target: action.target || null }, events);
  return true;
}

function useLocation(state, side, action, events) {
  const p = state.players[side];
  const loc = p.location;
  if (!loc || !loc.ready || loc.dur <= 0 || p.mana < loc.cost || state.winner) return false;
  if (loc.target) {
    const ok = targetsFor(state, side, loc.target).some((t) => sameRef(t, action.target));
    if (!ok) return false;
  }
  p.mana -= loc.cost;
  loc.ready = false; loc.dur -= 1;
  events.push({ type: 'locationUse', side, name: loc.name });
  for (const e of loc.fx || []) resolveEffect(state, e, { side, source: null, target: action.target || null, events });
  checkDeaths(state, events);
  if (loc.dur <= 0) { p.location = null; events.push({ type: 'locationBreak', side }); }
  refreshAuras(state);
  return true;
}

function forgeCard(state, side, action, events) {
  const p = state.players[side];
  const inst = p.hand[action.handIndex];
  if (!inst || !inst.forge || p.mana < 2) return false;
  const alt = inst.forge.alt || {};
  p.mana -= 2;
  p.forgedCount = (p.forgedCount || 0) + 1;
  const up = makeCardInstance(state, inst.cardId, false);
  up.effects = [...(up.effects || []), ...(alt.fx || [])];
  if (alt.kw) up.kw = [...new Set([...up.kw, ...alt.kw])];
  if (alt.atk != null) up.atk = alt.atk;
  if (alt.hp != null) up.hp = alt.hp;
  if (alt.cost != null) up.cost = alt.cost;
  up.forge = null; up.forged = true;
  p.hand[action.handIndex] = up;
  if (events) events.push({ type: 'forge', side, name: up.name });
  fireTriggers(state, 'onForge', { side, cardId: up.cardId, forged: up }, events);
  return true;
}

function tradeCard(state, side, action, events) {
  const p = state.players[side];
  const inst = p.hand[action.handIndex];
  if (!inst || !inst.tradeable || p.mana < 1 || state.winner) return false;
  p.mana -= 1;
  p.hand.splice(action.handIndex, 1);
  const dp = p.deck;
  const at = Math.floor(rand(state) * (dp.length + 1));
  dp.splice(at, 0, { cardId: inst.cardId, upgraded: !!inst.upgraded });
  events.push({ type: 'trade', side, name: inst.name });
  drawCard(state, side, events, false);
  return true;
}

// ------------------------------------------------------------------ 合法动作
export function enumerateActions(state, side = state.active, opts = {}) {
  if (state.winner || side !== state.active) return [];
  const p = state.players[side];
  const acts = [];
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    const cost = cardCost(state, side, c);
    if (cost > p.mana) continue;
    if (c.secret && ((p.secrets || []).length >= 5 || (p.secrets || []).some((s) => s.cardId === c.cardId))) continue;
    if (c.type === 'minion' && p.board.length >= MAX_BOARD) continue;
    const chosenT = c.target || (c.magnetic && p.board.some((u) => raceMatch(V5_CARDS[u.cardId] || u, 'mech')) ? 'friendlyMech' : null);
    const addOpts = c.chooseOne?.length ? c.chooseOne.map((_, opt) => opt) : (c.titan?.length ? c.titan.map((_, opt) => opt) : [null]);
    if (chosenT) {
      const tlist = targetsForInst(state, side, chosenT, c);
      if (!tlist.length) continue;
      for (const t of tlist) {
        for (const opt of addOpts) {
          const base = { type: 'play', handIndex: i, target: t, ...(opt != null ? { option: opt } : {}) };
          if (c.type === 'minion' && !(c.magnetic && t.type === 'minion') && opts.positions !== false) { for (let pos = 0; pos <= p.board.length; pos++) acts.push({ ...base, pos }); }
          else acts.push(base);
        }
      }
      if (c.magnetic) {
        for (const opt of addOpts) {
          if (c.type === 'minion' && opts.positions !== false) { for (let pos = 0; pos <= p.board.length; pos++) acts.push({ type: 'play', handIndex: i, pos, ...(opt != null ? { option: opt } : {}) }); }
          else acts.push({ type: 'play', handIndex: i, ...(opt != null ? { option: opt } : {}) });
        }
      }
    } else if (c.type === 'minion' && opts.positions !== false) {
      for (const opt of addOpts) for (let pos = 0; pos <= p.board.length; pos++) acts.push({ type: 'play', handIndex: i, pos, ...(opt != null ? { option: opt } : {}) });
    } else {
      for (const opt of addOpts) acts.push({ type: 'play', handIndex: i, ...(opt != null ? { option: opt } : {}) });
    }
    if (c.tradeable && p.mana >= 1) acts.push({ type: 'trade', handIndex: i });
    if (c.forge && !c.forge.forged && p.mana >= 2) acts.push({ type: 'forge', handIndex: i });
  }
  if (!p.heroPowerUsed && p.mana >= p.heroPower.cost) {
    if (p.heroPower.target) { for (const t of targetsFor(state, side, p.heroPower.target)) acts.push({ type: 'heroPower', target: t }); }
    else acts.push({ type: 'heroPower' });
  }
  if (p.location && p.location.ready && p.location.dur > 0 && p.mana >= p.location.cost) {
    if (p.location.target) { for (const t of targetsFor(state, side, p.location.target)) acts.push({ type: 'location', target: t }); }
    else acts.push({ type: 'location' });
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
  else if (action.type === 'location') useLocation(state, side, action, ev);
  else if (action.type === 'trade') tradeCard(state, side, action, ev);
  else if (action.type === 'forge') forgeCard(state, side, action, ev);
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
  if (action.type === 'location') return `${side === 'player' ? '我方' : '敌方'}启动地标【${state.players[side].location?.name || ''}】`;
  if (action.type === 'trade') return `${side === 'player' ? '我方' : '敌方'}交易卡牌`;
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
  refreshAuras(state);
}

export { V5_CARDS, HEROES, KW_NAME, CHOSEN_TARGETS };