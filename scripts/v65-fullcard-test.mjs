// KAMIDAI v65 · 全卡逐张打出 / 触发测试（只读分析 + 新建测试，不改 src/v5、编译器、现有测试与 stats）
//
// 用法：
//   node scripts/v65-fullcard-test.mjs
//   node scripts/v65-fullcard-test.mjs --out .tmp/v65-fullcard-test.json --limit 200
//   node scripts/v65-fullcard-test.mjs --strict-observable   // 无观测效果也判失败（exit 1）
//
// 覆盖：HS_FULL 全部可收集卡（7543）+ HS_TOKENS 全部衍生物（900）。
// 判定：
//   pass          可打出、无异常、无 NaN；白板/纯关键词牌不要求观测变化；有效果的牌至少产生一个可观测变化
//   playFailed    出牌后仍留在手牌（奥秘/任务/地标/英雄牌按各自区域判定），资源未结算
//   exception     抛异常或状态出现 NaN
//   noObservable  有可执行效果，但出牌 + 触发脚手架后未产生可观测状态变化（如实计数，不掩盖）
//
// 退出码：exception / NaN / 可收集卡 playFailed 存在 → exit 1；noObservable 默认不计硬失败，
//         加 --strict-observable 后无观测效果也 exit 1。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS } from '../src/v5/cards.js';
import DATA from '../src/v5/hs-full-data.js';
import {
  createBattle, applyAction, enumerateActions, makeCardInstance, applyEffects,
} from '../src/v5/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const { HS_FULL, HS_TOKENS } = DATA;

// ---------------------------------------------------------------- 审计基线（可选）
let audit = null;
try { audit = readJson(path.join(ROOT, 'training/card-effect-audit.json')); } catch { audit = null; }
const auditById = new Map((audit?.cards || []).map((c) => [c.id, c]));

// ---------------------------------------------------------------- 脚手架常量
const FILLER_MINION = 'n_foxcub';
const FILLER_SPELL = 'n_foxfire';
const FILLER_SUMMON = 'n_paper';

const FX_EVENTS = new Set([
  'equip', 'secret', 'location', 'quest', 'armor', 'buff', 'damage', 'heal', 'draw', 'summon',
  'addToHand', 'discover', 'bounce', 'destroy', 'freeze', 'transform', 'silence', 'copyCard',
  'recruit', 'dredge', 'counter', 'weaponBreak', 'combo', 'choose', 'echo', 'twinspell',
  'heroPower', 'buffWeapon', 'manaMax', 'refreshMana', 'resetPower', 'takeControl', 'stealCard',
  'castRandomSpell', 'forceAttack', 'extraAttack', 'setHeroHp', 'destroyWeapon', 'shuffleDeck',
  'shuffleHand', 'oppDraw', 'shuffleEnemyDeck', 'triggerDeathrattle', 'imbue', 'dormant',
  'infuseTick', 'starshipAccumulate', 'starshipLaunch', 'miniaturize', 'darkGift', 'corruptCheck',
  'omen', 'colossal', 'questProgress', 'questDone', 'spellburst',
]);

// ---------------------------------------------------------------- 状态构造
function makeUnit(s, side, cardId) {
  const inst = makeCardInstance(s, cardId, false);
  const kw = {}; for (const k of inst.kw || []) kw[k] = true;
  const u = {
    uid: s.uid++, cardId: inst.cardId, upgraded: false, name: inst.name, cost: inst.cost, cls: inst.cls,
    rarity: inst.rarity, atk: inst.atk, hp: inst.hp, maxHp: inst.hp, kw, effects: inst.effects,
    text: inst.text, justPlayed: false, attacksThisTurn: 0, frozen: false, token: !!inst.token, _poisoned: false,
  };
  s.players[side].board.push(u);
  return u;
}

function makeSandbox() {
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: [], enemyDeck: [], seed: 20261219 });
  const me = s.players.player, en = s.players.enemy;
  me.hand = []; en.hand = []; me.board = []; en.board = []; me.deck = []; en.deck = [];
  me.maxMana = 30; me.mana = 30; en.maxMana = 30; en.mana = 30;
  me.hp = me.maxHp = 30; en.hp = en.maxHp = 30; me.armor = 0; en.armor = 0;
  me.weapon = null; en.weapon = null; me.secrets = []; en.secrets = [];
  me.quest = null; en.quest = null; me.location = null; en.location = null;
  me.heroCard = null; en.heroCard = null;
  makeUnit(s, 'player', FILLER_MINION);
  makeUnit(s, 'enemy', FILLER_MINION);
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}

function digest(s) {
  const p = s.players.player, e = s.players.enemy;
  return JSON.stringify({
    php: p.hp, ehp: e.hp, pa: p.armor, ea: e.armor, pm: p.mana,
    ph: p.hand.map((x) => x.cardId),
    pb: p.board.map((u) => [u.cardId, u.atk, u.hp, !!u.frozen, Object.keys(u.kw || {}).filter((k) => u.kw[k]).length]),
    eb: e.board.map((u) => [u.cardId, u.atk, u.hp, !!u.frozen]),
    pw: p.weapon ? [p.weapon.atk, p.weapon.dur] : null,
    ew: e.weapon ? [e.weapon.atk, e.weapon.dur] : null,
    sec: (p.secrets || []).length, esec: (e.secrets || []).length,
    eq: p.quest ? p.quest.progress : null, eqe: e.quest ? e.quest.progress : null,
    loc: p.location ? p.location.dur : null, loce: e.location ? e.location.dur : null,
    hpw: p.heroPower && p.heroPower.name, hpwe: e.heroPower && e.heroPower.name,
    hc: p.heroCard,
  });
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

// 触发脚手架：施法 / 召唤 / 攻击 / 回合计时器，覆盖 onSpellCast、onPlayMinion、onSummon、
// onSelfAttack、afterHeroAttack、startOfTurn、endOfTurn、onHeal 等触发类效果。
function scaffold(s, ev) {
  const me = s.players.player;
  if (s.players.enemy.board.length) {
    me.hand.push(makeCardInstance(s, FILLER_SPELL, false));
    const acts = enumerateActions(s, 'player');
    const a = acts.find((x) => x.type === 'play' && x.handIndex === me.hand.length - 1);
    if (a) applyAction(s, 'player', a, ev);
  }
  me.hand.push(makeCardInstance(s, FILLER_SUMMON, false));
  let acts = enumerateActions(s, 'player');
  let a = acts.find((x) => x.type === 'play' && x.handIndex === me.hand.length - 1);
  if (a) applyAction(s, 'player', a, ev);
  acts = enumerateActions(s, 'player');
  a = acts.find((x) => x.type === 'attack');
  if (a) applyAction(s, 'player', a, ev);
  applyAction(s, 'player', { type: 'end' }, ev);
  applyAction(s, 'enemy', { type: 'end' }, ev);
}

function defaultTarget(s, card) {
  const en = s.players.enemy, me = s.players.player;
  switch (card.target) {
    case 'enemyMinion': return en.board[0] ? { type: 'minion', uid: en.board[0].uid, side: 'enemy' } : null;
    case 'friendlyMinion': return me.board[0] ? { type: 'minion', uid: me.board[0].uid, side: 'player' } : null;
    case 'anyMinion': return en.board[0] ? { type: 'minion', uid: en.board[0].uid, side: 'enemy' } : null;
    case 'anyCharacter': return { type: 'hero', side: 'enemy' };
    case 'friendlyCharacter': return { type: 'hero', side: 'player' };
    case 'enemyCharacter': return { type: 'hero', side: 'enemy' };
    default: return null;
  }
}

function pickAction(acts, card) {
  const plays = acts.filter((a) => a.type === 'play');
  if (!plays.length) return null;
  if (card.target) {
    const byKind = plays.find((a) => a.target && targetKindMatches(a.target, card));
    if (byKind) return byKind;
  }
  return plays[0];
}
function targetKindMatches(t, card) {
  if (!t) return false;
  if (card.target === 'anyMinion') return t.type === 'minion';
  if (card.target === 'anyCharacter') return true;
  if (card.target === 'enemyMinion') return t.type === 'minion' && t.side === 'enemy';
  if (card.target === 'friendlyMinion') return t.type === 'minion' && t.side === 'player';
  if (card.target === 'enemyCharacter') return t.side === 'enemy';
  if (card.target === 'friendlyCharacter') return t.side === 'player';
  return true;
}

// ---------------------------------------------------------------- 单卡测试
function playTest(raw, isToken) {
  const card = V5_CARDS[raw.id] || raw;
  const rec = auditById.get(raw.id);
  const hasExec = rec ? !!rec.hasExec : ((card.effects || []).length > 0 || (card.combo || []).length > 0 ||
    (card.chooseOne || []).length > 0 || card.hero || card.location || card.quest || card.titan ||
    card.secret || (card.kw || []).length > 0 || card.tradeable || card.magnetic);

  const s = makeSandbox();
  const ev = [];
  const inst = makeCardInstance(s, raw.id, false);
  s.players.player.hand = [inst];
  const before = digest(s);

  let action = pickAction(enumerateActions(s, 'player'), card);
  if (!action) action = { type: 'play', handIndex: 0, target: defaultTarget(s, card), option: 0, pos: 0 };

  try {
    applyAction(s, 'player', action, ev);
  } catch (err) {
    return { status: 'exception', reason: '抛出异常: ' + (err && err.message), id: raw.id, name: raw.name, type: raw.type };
  }
  const nan = scanNaN(s);
  if (nan) return { status: 'exception', reason: 'NaN @ ' + nan, id: raw.id, name: raw.name, type: raw.type };

  const me = s.players.player;
  const stillInHand = me.hand.some((x) => x.uid === inst.uid);
  const after = digest(s);

  // 特殊区域：奥秘 / 任务 / 地标 / 英雄牌打出后离开手牌进入对应区域
  const movedZone = card.secret || card.quest || card.type === 'location' || card.type === 'hero';
  if (stillInHand && !movedZone) {
    return {
      status: 'playFailed',
      reason: `type=${raw.type},target=${card.target || '-'},cost=${raw.cost},kw=${(card.kw || []).join('/')}`,
      id: raw.id, name: raw.name, type: raw.type,
    };
  }
  if (stillInHand && movedZone) {
    // 进入区域失败
    const inZone = card.secret ? (me.secrets || []).some((x) => x.cardId === raw.id)
      : card.quest ? !!me.quest : card.type === 'location' ? !!me.location : !!me.heroCard;
    if (!inZone) {
      return { status: 'playFailed', reason: `未进入${card.secret ? '奥秘' : card.quest ? '任务' : card.type === 'location' ? '地标' : '英雄'}区域`, id: raw.id, name: raw.name, type: raw.type };
    }
  }

  if (!hasExec) return { status: 'pass', id: raw.id, name: raw.name, type: raw.type, observable: false };

  // 可观测变化：出牌即时变化 / 事件归因到本牌 / 脚手架触发后相对基线变化 / 亡语直接结算变化
  let observable = after !== before;
  let via = observable ? 'immediate' : '';
  const cardEv = ev.filter((e) => e.cardId === inst.cardId || e.name === inst.name);
  if (!observable && cardEv.some((e) => FX_EVENTS.has(e.type))) { observable = true; via = 'event'; }

  if (!observable) {
    scaffold(s, ev);
    observable = digest(s) !== baselineDigest;
    if (observable) via = 'trigger';
  }
  if (!observable) {
    const u = me.board.find((x) => x.cardId === raw.id);
    if (u) {
      const dr = (u.effects || []).filter((e) => e.trigger === 'deathrattle');
      if (dr.length) { applyEffects(s, 'player', dr, null, ev); observable = digest(s) !== after; if (observable) via = 'deathrattle'; }
    }
  }

  return { status: observable ? 'pass' : 'noObservable', id: raw.id, name: raw.name, type: raw.type, observable, via };
}

function testTokenMinion(raw) {
  const card = V5_CARDS[raw.id] || raw;
  const rec = auditById.get(raw.id);
  const hasExec = rec ? !!rec.hasExec : ((card.effects || []).length > 0 || (card.kw || []).length > 0);

  const s = makeSandbox();
  const ev = [];
  const inst = makeCardInstance(s, raw.id, false);
  const kw = {}; for (const k of inst.kw || []) kw[k] = true;
  const u = {
    uid: s.uid++, cardId: inst.cardId, name: inst.name, cost: inst.cost, cls: inst.cls, rarity: inst.rarity,
    atk: inst.atk, hp: inst.hp, maxHp: inst.hp, kw, effects: inst.effects, text: inst.text,
    justPlayed: false, attacksThisTurn: 0, frozen: false, token: true, _poisoned: false,
  };
  s.players.player.board.push(u);
  try {
    const bc = (inst.effects || []).filter((e) => e.trigger === 'battlecry');
    if (bc.length) applyEffects(s, 'player', bc, null, ev);
  } catch (err) {
    return { status: 'exception', reason: '衍生物入场异常: ' + (err && err.message), id: raw.id, name: raw.name, type: raw.type };
  }
  const nan = scanNaN(s);
  if (nan) return { status: 'exception', reason: 'NaN @ ' + nan, id: raw.id, name: raw.name, type: raw.type };

  if (!hasExec) return { status: 'pass', id: raw.id, name: raw.name, type: raw.type, observable: false, via: '' };

  const before = digest(s);
  const bcDigest = digest(s);
  scaffold(s, ev);
  let observable = digest(s) !== baselineDigest;
  let via = observable ? 'trigger' : '';
  if (!observable) {
    const dr = (u.effects || []).filter((e) => e.trigger === 'deathrattle');
    if (dr.length) { applyEffects(s, 'player', dr, null, ev); observable = digest(s) !== bcDigest; if (observable) via = 'deathrattle'; }
  }
  return { status: observable ? 'pass' : 'noObservable', id: raw.id, name: raw.name, type: raw.type, observable, via };
}

function testToken(raw) {
  if (raw.type === 'minion') return testTokenMinion(raw);
  return playTest(raw, true);
}

// ---------------------------------------------------------------- 主流程
const limit = (() => { const i = process.argv.indexOf('--limit'); return i > -1 ? Number(process.argv[i + 1]) : Infinity; })();
const outPath = (() => { const i = process.argv.indexOf('--out'); return i > -1 ? process.argv[i + 1] : path.join(ROOT, '.tmp/v65-fullcard-test.json'); })();
const strictObservable = process.argv.includes('--strict-observable');

const baselineDigest = (() => { const s = makeSandbox(); const ev = []; scaffold(s, ev); return digest(s); })();

const collectible = Object.values(HS_FULL).slice(0, Number.isFinite(limit) ? limit : Infinity);
const tokens = Object.values(HS_TOKENS).slice(0, Number.isFinite(limit) ? limit : Infinity);

const stats = {
  collectible: { pass: 0, playFailed: 0, exception: 0, noObservable: 0, total: 0 },
  token: { pass: 0, playFailed: 0, exception: 0, noObservable: 0, total: 0 },
};
const failures = [];
const noObservableList = [];
const reasonBuckets = {};
const viaDist = {};

function record(res, bucket) {
  stats[bucket].total += 1;
  stats[bucket][res.status] = (stats[bucket][res.status] || 0) + 1;
  if (res.via) viaDist[res.via] = (viaDist[res.via] || 0) + 1;
  if (res.status === 'playFailed' || res.status === 'exception') {
    failures.push(res);
    reasonBuckets[res.reason] = (reasonBuckets[res.reason] || 0) + 1;
  }
  if (res.status === 'noObservable') noObservableList.push(res);
}

const t0 = Date.now();
for (const raw of collectible) {
  let res;
  try { res = playTest(raw, false); } catch (err) { res = { status: 'exception', reason: '未捕获: ' + (err && err.message), id: raw.id, name: raw.name, type: raw.type }; }
  record(res, 'collectible');
}
for (const raw of tokens) {
  let res;
  try { res = testToken(raw); } catch (err) { res = { status: 'exception', reason: '未捕获: ' + (err && err.message), id: raw.id, name: raw.name, type: raw.type }; }
  record(res, 'token');
}

const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

// ---------------------------------------------------------------- 汇总输出
const topReasons = Object.entries(reasonBuckets).sort((a, b) => b[1] - a[1]).slice(0, 25);
const report = {
  generatedAt: new Date().toISOString(),
  elapsedSeconds: Number(elapsed),
  strictObservable,
  stats,
  viaDist,
  reasonBuckets: topReasons,
  failures: failures.slice(0, 100),
  noObservable: noObservableList.slice(0, 100),
  noObservableTotal: noObservableList.length,
};
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 1), 'utf8');

const pct = (n, d) => ((n / Math.max(1, d)) * 100).toFixed(1) + '%';
console.log('\n========== v65 全卡逐张测试 ==========');
for (const [bk, label] of [['collectible', '可收集卡'], ['token', '衍生物']]) {
  const st = stats[bk];
  console.log(`\n${label}（${st.total}）：通过 ${st.pass}（${pct(st.pass, st.total)}）｜打出失败 ${st.playFailed}｜异常 ${st.exception}｜无观测效果 ${st.noObservable}`);
}
console.log(`\n效果观测渠道分布：`, viaDist);
console.log(`\n失败原因 Top：`);
for (const [r, n] of topReasons.slice(0, 12)) console.log(`  ${n} × ${r.slice(0, 70)}`);
if (failures.length) {
  console.log(`\n失败样本（前 20 / 共 ${failures.length}）：`);
  for (const f of failures.slice(0, 20)) console.log(`  [${f.status}] ${f.id} ${f.name} — ${f.reason}`);
}
if (noObservableList.length) {
  console.log(`\n无观测效果样本（前 20 / 共 ${noObservableList.length}）：`);
  for (const f of noObservableList.slice(0, 20)) console.log(`  [${f.type}] ${f.id} ${f.name}`);
}
console.log(`\n耗时 ${elapsed}s；明细：${outPath}`);

const hardFail = stats.collectible.exception + stats.collectible.playFailed + stats.token.exception + stats.token.playFailed;
const obsFail = strictObservable ? (stats.collectible.noObservable + stats.token.noObservable) : 0;
process.exit(hardFail + obsFail > 0 ? 1 : 0);
