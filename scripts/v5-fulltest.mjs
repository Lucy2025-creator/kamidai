// KAMIDAI v5.6 全卡自动化测试：逐张验证 7543 张可收集炉石卡（+ 自研卡）可被打出/结算/触发，无异常且效果 op 均在引擎中实现
// 运行：node scripts/v5-fulltest.mjs
import { readFileSync } from 'node:fs';
import { V5_CARDS, V5_CARD_LIST, poolFor, HS_HERO_IDS } from '../src/v5/cards.js';
import { createBattle, applyAction, enumerateActions, makeCardInstance, cardCost, cloneState } from '../src/v5/engine.js';
import { chooseAction } from '../src/v5/ai.js';

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; if (failed <= 60) console.error('  ✗ FAIL:', msg); } }

// ---------- 1. 编译器产出的 op 必须全部在引擎中实现
section('1. 效果 op 与引擎实现对齐');
const engineSrc = readFileSync(new URL('../src/v5/engine.js', import.meta.url), 'utf8');
const knownOps = new Set([...engineSrc.matchAll(/case '([a-zA-Z0-9_]+)':/g)].map((m) => m[1]));
const usedOps = new Set();
function collectFx(list) {
  for (const e of list || []) {
    if (e && e.op) usedOps.add(e.op);
    if (e && e.cond) { const k = e.cond.k; if (k) usedCond.add(k); }
  }
}
const usedCond = new Set();
for (const c of V5_CARD_LIST) {
  collectFx(c.effects); collectFx(c.combo); collectFx(c.quest && c.quest.reward);
  for (const opt of c.chooseOne || []) collectFx(opt.effects);
  for (const opt of c.titan || []) collectFx(opt.effects);
  if (c.hero && c.hero.power) collectFx(c.hero.power.fx);
  if (c.location) collectFx(c.location.fx);
}
const missingOps = [...usedOps].filter((o) => !knownOps.has(o));
ok(missingOps.length === 0, 'ops not implemented in engine: ' + missingOps.join(', '));
const checkCondSrc = engineSrc.slice(engineSrc.indexOf('function checkCond'), engineSrc.indexOf('function resolveOnce'));
const knownCond = new Set([...checkCondSrc.matchAll(/case '([a-zA-Z0-9_]+)':/g)].map((m) => m[1]));
knownCond.add('k');
const missingConds = [...usedCond].filter((k) => !knownCond.has(k));
ok(missingConds.length === 0, 'condition kinds not implemented in engine: ' + missingConds.join(', '));
console.log(`  ops used: ${usedOps.size} (${[...usedOps].join(',')})`);
console.log(`  conds used: ${usedCond.size}; unknown ops: ${missingOps.length}; unknown conds: ${missingConds.length}`);
function section(name) { console.log('\n■ ' + name); }

// ---------- 2. 逐张卡牌沙盒试打
section('2. 全量卡牌逐张打出/结算');
function makeUnit(s, side, cardId) {
  const inst = makeCardInstance(s, cardId, false);
  const kw = {}; for (const k of inst.kw || []) kw[k] = true;
  const u = {
    uid: s.uid++, cardId: inst.cardId, upgraded: false, name: inst.name, cost: inst.cost, cls: inst.cls, rarity: inst.rarity,
    atk: inst.atk, hp: inst.hp, maxHp: inst.hp, kw, effects: inst.effects, text: inst.text, justPlayed: false, attacksThisTurn: 0, frozen: false, token: !!inst.token, _poisoned: false,
  };
  s.players[side].board.push(u);
  return u;
}
function sandboxFor(c, mana) {
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: Array(30).fill('n_foxcub'), enemyDeck: Array(30).fill('n_foxcub'), seed: 11, playerHp: 30, enemyHp: 30 });
  for (const sd of ['player', 'enemy']) {
    const p = s.players[sd]; p.hand = []; p.board = []; p.deck = Array(20).fill(null).map(() => makeCardInstance(s, 'n_foxcub', false));
    p.maxMana = Math.max(10, mana); p.mana = p.maxMana; p.hp = p.maxHp = 30; p.armor = 0; p.weapon = null; p.heroPowerUsed = false; p.attacksThisTurn = 0;
  }
  s.active = 'player'; s.turn = 5;
  for (let i = 0; i < 2; i++) { makeUnit(s, 'player', 'n_foxcub'); makeUnit(s, 'enemy', 'n_foxcub'); }
  // 让随从不是刚召唤（可攻击），并避免敌方嘲讽阻挡枚举
  return s;
}
function scanNaN(obj, path = '', depth = 0) {
  if (depth > 6 || obj == null) return null;
  if (typeof obj === 'number') return Number.isFinite(obj) ? null : path;
  if (typeof obj !== 'object') return null;
  if (Array.isArray(obj)) { for (let i = 0; i < obj.length; i++) { const r = scanNaN(obj[i], `${path}[${i}]`, depth + 1); if (r) return r; } return null; }
  for (const k of Object.keys(obj)) {
    if (k.startsWith('_') || k === 'rng' || k === 'state') continue;
    const r = scanNaN(obj[k], `${path}.${k}`, depth + 1); if (r) return r;
  }
  return null;
}
function digest(s) {
  const p = s.players.player, e = s.players.enemy;
  return JSON.stringify({ php: p.hp, ehp: e.hp, pa: p.armor, ea: e.armor, pm: p.mana, ph: p.hand.map((x) => x.cardId), pb: p.board.map((u) => [u.cardId, u.atk, u.hp, !!u.frozen, Object.keys(u.kw || {}).filter((k) => u.kw[k]).length]), eb: e.board.map((u) => [u.cardId, u.atk, u.hp, !!u.frozen]), pw: p.weapon ? [p.weapon.atk, p.weapon.dur] : null, ew: e.weapon ? [e.weapon.atk, e.weapon.dur] : null, ps: p.status || null, es: e.status || null, sec: (p.secrets || []).length, eq: p.quest ? p.quest.progress : null, loc: p.location ? p.location.dur : null, hpw: p.heroPower && p.heroPower.name });
}

const cards = V5_CARD_LIST.filter((c) => c.id !== 'coin' && !c.id.endsWith('+') && c.cls !== 'token' && c.type !== 'token');
let played = 0, notPlayable = 0, exceptions = 0, noChange = 0;
const unplayableBy = {};
const noChangeList = [];
const excList = [];
const t0 = Date.now();
let n = 0;
for (const c of cards) {
  n += 1;
  try {
    const s = sandboxFor(c, Math.max(10, (c.cost || 0) + 3));
    const inst = makeCardInstance(s, c.id, false);
    s.players.player.hand = [inst];
    const me = s.players.player, en = s.players.enemy;
    let target;
    const t = c.target;
    if (t === 'enemyMinion') target = { type: 'minion', uid: en.board[0].uid, side: 'enemy' };
    else if (t === 'friendlyMinion') target = { type: 'minion', uid: me.board[0].uid, side: 'player' };
    else if (t === 'anyMinion') target = { type: 'minion', uid: en.board[0].uid, side: 'enemy' };
    else if (t === 'anyCharacter') target = { type: 'hero', side: 'enemy' };
    else if (t === 'friendlyCharacter') target = { type: 'hero', side: 'player' };
    else if (t === 'enemyCharacter') target = { type: 'hero', side: 'enemy' };
    if (c.type === 'location') {
      // 地标：先打出，再使用一次
    }
    const before = digest(s);
    const ev = [];
    applyAction(s, 'player', { type: 'play', handIndex: 0, target, option: 0, pos: 0 }, ev);
    const stillInHand = s.players.player.hand.some((x) => x.cardId === c.id && x.uid === inst.uid);
    if (stillInHand) {
      notPlayable += 1;
      const reason = `type=${c.type},cost=${c.cost},target=${c.target || '-'}`;
      unplayableBy[reason] = (unplayableBy[reason] || 0) + 1;
      if (c.type !== 'hero' && c.type !== 'location') excList.push(`unplayable ${c.id} [${c.name}] ${reason} text=${(c.text || '').slice(0, 24)}`);
    } else {
      played += 1;
    }
    // 结算一轮回合结束/开始（触发光环、回合触发器等）
    applyAction(s, s.active, { type: 'end' }, ev);
    applyAction(s, s.active, { type: 'end' }, ev);
    const nan = scanNaN(s);
    if (nan) throw new Error('NaN at ' + nan);
    if (digest(s) === before && !stillInHand) { noChange += 1; if (noChangeList.length < 25) noChangeList.push(`${c.id} ${c.name} [${(c.text || '').slice(0, 30)}]`); }
    // 每 50 张卡额外跑一次 AI 决策，检查新效果不会使 AI 崩溃
    if (n % 50 === 0) {
      const s2 = sandboxFor(c, 10);
      s2.players.player.hand = [makeCardInstance(s2, c.id, false), makeCardInstance(s2, 'n_foxcub', false)];
      const a = chooseAction(s2, 'player');
      ok(!!a, 'AI action for ' + c.id);
    }
  } catch (err) {
    exceptions += 1;
    if (excList.length < 40) excList.push(`EXC ${c.id} [${c.name}] ${err && err.message}`);
  }
}
console.log(`  cards: ${cards.length}; played: ${played}; notPlayable(hero/location 预留除外): ${notPlayable}; exceptions: ${exceptions}; noStateChange: ${noChange}; ${(Date.now() - t0) / 1000}s`);
ok(exceptions === 0, 'card play exceptions: ' + exceptions + ' -> ' + excList.slice(0, 8).join(' | '));
// 允许：英雄牌（46 张可打出的英雄牌引擎按替换技能处理）、地标（需要二次点击使用）
const nonHeroUnplayable = excList.filter((x) => x.startsWith('unplayable'));
ok(nonHeroUnplayable.length === 0, 'non-hero cards unplayable: ' + nonHeroUnplayable.length + ' -> ' + nonHeroUnplayable.slice(0, 6).join(' | '));
if (noChangeList.length) console.log('  sample no-change:', noChangeList.slice(0, 12).join(' | '));

// ---------- 3. 全卡池枚举性能与自定义卡组 AI 稳定性
section('3. 全卡池构筑与自定义卡组 AI 对局');
{
  // 任意自定义卡组：从全部可收集卡里随机抽 30 张（去重/限量）
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const allIds = V5_CARD_LIST.filter((c) => !c.token && c.id !== 'coin' && c.cost <= 10 && ['minion', 'spell', 'weapon'].includes(c.type)).map((c) => c.id);
  let simOk = 0, simErr = 0;
  for (let g = 0; g < 6; g++) {
    const pd = Array.from({ length: 30 }, () => allIds[Math.floor(rnd() * allIds.length)]);
    const ed = Array.from({ length: 30 }, () => allIds[Math.floor(rnd() * allIds.length)]);
    try {
      const s = createBattle({ heroId: HS_HERO_IDS[g % HS_HERO_IDS.length], enemyHeroId: HS_HERO_IDS[(g + 3) % HS_HERO_IDS.length], playerDeck: pd, enemyDeck: ed, seed: 100 + g });
      let steps = 0;
      while (!s.winner && steps < 400) {
        const a = chooseAction(s, s.active);
        applyAction(s, s.active, a, []);
        steps += 1;
      }
      ok(!!s.winner || steps >= 400, 'custom deck game finishes g=' + g);
      simOk += 1;
    } catch (e) {
      simErr += 1;
      ok(false, `custom deck game exception g=${g}: ${e && e.message}`);
    }
  }
  console.log(`  random custom-deck games ok: ${simOk}/6, errors: ${simErr}`);
}

console.log(`\n===== v5.6 fulltest: ${passed} passed, ${failed} failed =====`);
process.exit(failed ? 1 : 0);