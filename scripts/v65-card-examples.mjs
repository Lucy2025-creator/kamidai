// KAMIDAI v65 · 真实执行卡牌效果示例生成（只读分析 + 回写审计 JSON 的 examples 段）
//
// 用法：
//   node scripts/v65-card-examples.mjs
//
// 流程：对每个主题在固定候选列表中跑引擎沙盒（出牌 → 本牌攻击 → 脚手架触发 → 亡语直接结算），
// 收集归因到本牌的事件，生成“卡名 + 卡 id + 观测状态变化摘要”，回写
// training/card-effect-audit.json 的 metrics.examples。
// 确定性：沙盒 seed 固定、候选顺序固定；generatedAt 不参与判定。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import DATA from '../src/v5/hs-full-data.js';
import {
  createBattle, applyAction, enumerateActions, makeCardInstance, applyEffects, resolveEffect,
} from '../src/v5/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const AUDIT = path.join(ROOT, 'training/card-effect-audit.json');

const { HS_FULL, HS_TOKENS } = DATA;
const BY_ID = new Map([...Object.entries(HS_FULL), ...Object.entries(HS_TOKENS)]);

const FILLER_MINION = 'n_foxcub';
const FILLER_SPELL = 'n_foxfire';
const FILLER_SUMMON = 'n_paper';
const FILLER = new Set([FILLER_MINION, FILLER_SPELL, FILLER_SUMMON]);

// 主题 → 候选卡 id（按优先级）；脚本取第一个在沙盒中真实产生可观测变化的牌
const THEMES = [
  { theme: 'dormant', label: '休眠', ids: ['hs_bt_004', 'hs_bt_009', 'hs_bt_121'] },
  { theme: 'infuse', label: '注能', ids: ['hs_core_maw_009', 'hs_core_rev_013', 'hs_core_maw_033'] },
  { theme: 'corrupt', label: '腐蚀', ids: ['hs_dmf_073', 'hs_dmf_054', 'hs_dmf_061'] },
  { theme: 'forge', label: '锻造', ids: ['hs_ttn_039', 'hs_ttn_042', 'hs_ttn_076'] },
  { theme: 'starship', label: '星舰', ids: ['hs_gdb_100', 'hs_gdb_101', 'hs_gdb_104'] },
  { theme: 'imbue', label: '灌注', ids: ['hs_edr_226', 'hs_edr_227', 'hs_edr_231'] },
  { theme: 'colossal', label: '巨型', ids: ['hs_cata_139', 'hs_cata_150', 'hs_cata_151'] },
  { theme: 'darkGift', label: '黑暗赠礼', ids: ['hs_edr_105', 'hs_edr_102', 'hs_edr_456'] },
  { theme: 'rewind', label: '回溯', ids: ['hs_end_036', 'hs_time_000', 'hs_time_001'] },
  { theme: 'omen', label: '兆示', ids: ['hs_cata_158', 'hs_cata_156', 'hs_cata_160'] },
  { theme: 'spellburst', label: '法术迸发', ids: ['hs_gdb_106', 'hs_gdb_104', 'hs_gdb_134'] },
  { theme: 'overheal', label: '过量治疗', ids: ['hs_etc_334', 'hs_cfm_606', 'hs_etc_339'] },
  { theme: 'splashAdjacent', label: '溅射相邻', ids: ['hs_core_rev_352', 'hs_dmf_070', 'hs_jam_004', 'hs_at_067'] },
];

// 引擎侧已知问题（src/v5 受保护，本脚本不修改，仅如实标注）
const ENGINE_CAVEATS = [
  { key: 'splashAdjacent', label: '溅射相邻', reason: '引擎 splashAdjacent 分支按邻位单位构造目标引用，但引擎单位未挂载 side 字段，邻位解析会落空（触发时存在崩溃风险）；留待引擎侧修复，本脚本不改动 src/v5' },
];

// 引擎已实现、但当前编译器数据未 emit 对应信号的关键词（残余，详见 audit.batch4Residuals）
const NO_DATA_SIGNALS = [
  { key: 'spellburst', label: '法术迸发', reason: '部分本牌法术迸发子句未 emit spellburst 触发器（hs_sch_182 / hs_story_09_chogall / hs_gdb_136t）' },
  { key: 'overheal', label: '过量治疗', reason: '部分“每有一个被过量治疗”子句未 emit onOverheal 触发器（hs_etc_332 / hs_jam_025 / hs_ttn_745 / hs_gdb_441）' },
  { key: 'excavate', label: '发掘', reason: '发掘计数减费/提前唤醒子句未 emit excavateCountGE 条件（hs_ww_375 / hs_ww_001t23）' },
  { key: 'kindred', label: '延系', reason: '“下一个延系效果触发两次”无落地（hs_tlc_251，noFx）' },
  { key: 'corrupt', label: '腐蚀', reason: '全局腐蚀/腐蚀全手牌未生成 corrupt 字段（hs_yog_530 / hs_dmf_188t）' },
];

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
  me.quest = null; en.quest = null; me.location = null; en.location = null; me.heroCard = null; en.heroCard = null;
  makeUnit(s, 'player', FILLER_MINION);
  makeUnit(s, 'enemy', FILLER_MINION);
  makeUnit(s, 'enemy', FILLER_MINION);
  // 给牌库塞几张占位牌，保证兆示/抽牌类效果在空牌库沙盒里也能走到分支
  for (let i = 0; i < 3; i++) me.deck.push(makeCardInstance(s, FILLER_SUMMON, false));
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}

function digest(s) {
  const p = s.players.player, e = s.players.enemy;
  return JSON.stringify({
    php: p.hp, ehp: e.hp, pa: p.armor, ea: e.armor, pm: p.mana,
    ph: p.hand.map((x) => x.cardId),
    pb: p.board.map((u) => [u.cardId, u.atk, u.hp, !!u.frozen]),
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

// op → 对应事件类型（用于把触发/亡语阶段的事件归到本牌，排除脚手架填充牌噪声）
const OP_EVENT = {
  damage: 'damage', heal: 'heal', fullHealHero: 'heal', armor: 'armor', summon: 'summon', summonCopy: 'summon',
  resurrect: 'summon', draw: 'draw', addToHand: 'discover', discover: 'discover', bounce: 'bounce', destroy: 'destroy',
  freeze: 'freeze', transform: 'transform', silence: 'silence', equip: 'equip', buff: 'buff', buffHand: 'buff',
  addKw: 'keyword', dormant: 'dormant', infuseTick: 'infused', starshipAccumulate: 'starshipBuild',
  starshipLaunch: 'summon', miniaturize: 'miniaturize', darkGift: 'darkGift', corruptCheck: 'corrupt', omen: 'omen',
  colossal: 'summon', rewind: 'rewind', splashAdjacent: 'splashAdjacent', grantDeathrattle: 'grant',
  grantBattlecry: 'grant', triggerDeathrattle: 'triggerDeathrattle', imbue: 'imbue', recruit: 'recruit',
  dredge: 'dredge', takeControl: 'takeControl', stealCard: 'stealCard', shuffleDeck: 'shuffle', shuffleHand: 'shuffle',
  shuffleEnemyDeck: 'shuffle', manaMax: 'mana', mana: 'mana', refreshMana: 'mana', reduceCost: 'buff', costSet: 'buff',
  setCost: 'buff', heroAtk: 'heroAtk', buffWeapon: 'buffWeapon', setStats: 'buff', swapStats: 'buff', doubleStats: 'buff',
  destroyEnemySecrets: 'secretsCleared', copyEnemySecrets: 'secretsCopied', unlockOverload: 'unlockOverload',
  forceAttack: 'attack', extraAttack: 'attack', overload: 'overload', discard: 'discard', oppDraw: 'oppDraw',
  addCorpse: 'corpse', copyCard: 'discover', counter: 'counter', counterMinion: 'counter', destroyWeapon: 'weaponBreak',
};

function ownFx(raw) {
  const out = [];
  const push = (e) => { if (e && (e.op || e.trigger)) out.push(e); };
  (raw.effects || []).forEach(push);
  (raw.combo || []).forEach(push);
  for (const o of raw.chooseOne || []) (o.effects || []).forEach(push);
  return out;
}

function ownEventTypes(fx) {
  const types = new Set();
  for (const e of fx) if (e.op) types.add(OP_EVENT[e.op] || e.op);
  return types;
}

function refName(t) {
  if (!t) return '目标';
  const who = t.side === 'player' ? '己方' : t.side === 'enemy' ? '敌方' : '';
  if (t.type === 'hero') return `${who}英雄`;
  return `${who}随从`;
}

const GIFT_ZH = { buff: '+2/+2', shield: '神圣护盾', armor: '4 护甲', draw: '抽 1 张牌' };

function evPhrase(e) {
  switch (e.type) {
    case 'damage': return `对${refName(e.target)}造成${e.amount}点伤害`;
    case 'heal': return `治疗${refName(e.target)}${e.amount}点生命`;
    case 'armor': return `英雄获得${e.amount}点护甲`;
    case 'summon': return `召唤随从「${e.name}」（${e.cardId}）`;
    case 'draw': return `抽到手牌「${e.name}」`;
    case 'discover': return `发现「${e.name}」`;
    case 'bounce': return `将「${e.name}」移回手牌`;
    case 'destroy': return `消灭${refName(e.target)}`;
    case 'freeze': return `冻结${refName(e.target)}`;
    case 'transform': return `变形为「${e.name}」`;
    case 'silence': return `沉默${refName(e.target)}`;
    case 'equip': return `装备「${e.name}」（${e.atk}/耐久${e.dur}）`;
    case 'buff': return e.hand ? '强化手牌' : `强化${refName(e.target)} ${e.atk}/${e.hp}`;
    case 'keyword': return `获得关键词${e.kw}${e.removed ? '（移除）' : ''}`;
    case 'dormant': return `进入休眠 ${e.turns} 回合`;
    case 'infused': return '注能完成并升级效果';
    case 'starshipBuild': return `星舰组件累积（${e.atk}/${e.hp}，${e.components} 件）`;
    case 'darkGift': return `黑暗赠礼：${GIFT_ZH[e.gift] || e.gift}`;
    case 'omen': return `兆示：将「${e.name}」置为牌库顶`;
    case 'corrupt': return `腐蚀完成：「${e.name}」`;
    case 'imbue': return `灌注英雄技能（等级 ${e.level}：${e.name}）`;
    case 'miniaturize': return `微缩获得「${e.name}」`;
    case 'rewind': return '回溯：重复执行本来源战吼/法术';
    case 'splashAdjacent': return '溅射目标相邻随从';
    case 'reborn': return `复生「${e.name}」`;
    case 'grant': return `授予${refName(e.target)}${e.trigger || ''}效果`;
    case 'triggerDeathrattle': return '触发一个随机友方随从的亡语';
    default: return e.type;
  }
}

function runOne(raw, theme) {
  const s = makeSandbox();
  const ev = [];
  const inst = makeCardInstance(s, raw.id, false);
  s.players.player.hand = [inst];
  const before = digest(s);
  const fx = ownFx(raw);
  const ownTypes = ownEventTypes(fx);

  let action = (() => {
    const acts = enumerateActions(s, 'player');
    const plays = acts.filter((x) => x.type === 'play');
    if (!plays.length) return { type: 'play', handIndex: 0, target: null, option: 0, pos: 0 };
    if (raw.target) {
      const byKind = plays.find((a) => a.target && (
        (raw.target === 'anyMinion' && a.target.type === 'minion') ||
        (raw.target === 'enemyMinion' && a.target.type === 'minion' && a.target.side === 'enemy') ||
        (raw.target === 'friendlyMinion' && a.target.type === 'minion' && a.target.side === 'player') ||
        (raw.target === 'anyCharacter') ||
        (raw.target === 'enemyCharacter' && a.target.side === 'enemy') ||
        (raw.target === 'friendlyCharacter' && a.target.side === 'player')
      ));
      if (byKind) return byKind;
    }
    return plays[0];
  })();

  let err = null;
  try { applyAction(s, 'player', action, ev); } catch (e) { err = e && e.message; }
  if (err) return { status: 'exception', reason: err };

  // 本牌为随从且存活时，让其攻击一次，触发 onSelfAttack / 攻击类效果
  const selfUnit = s.players.player.board.find((x) => x.cardId === raw.id);
  if (selfUnit) {
    const atk = enumerateActions(s, 'player').find((x) => x.type === 'attack' && x.attacker && x.attacker.uid === selfUnit.uid);
    if (atk) { try { applyAction(s, 'player', atk, ev); } catch { /* 忽略 */ } }
  }
  const afterImmediate = digest(s);
  let observable = afterImmediate !== before;
  let via = observable ? 'immediate' : '';
  const imEnd = ev.length;

  scaffold(s, ev);
  const scafEnd = ev.length;
  if (!observable) { observable = digest(s) !== before; if (observable) via = 'trigger'; }

  // 亡语直接结算（与全卡测试同口径，source 显式传为本随从，保证依赖来源的 op 可执行）
  const u = s.players.player.board.find((x) => x.cardId === raw.id);
  if (u) {
    const dr = (u.effects || []).filter((e) => e.trigger === 'deathrattle');
    for (const e of dr) { try { resolveEffect(s, e, { side: 'player', source: u, target: null, events: ev }); } catch { /* 忽略 */ } }
  }
  if (!observable) { observable = digest(s) !== afterImmediate; if (observable) via = 'deathrattle'; }
  const noise = (e) => FILLER.has(e.cardId) || FILLER.has(e.name) || e.type === 'play' || e.type === 'turn' || e.type === 'overload';
  // 触发阶段（脚手架）只采信本牌以触发类触发器挂载的效果，避免把填充牌的攻击/法术事件误记到本牌
  const hasPhaseTrigger = fx.some((e) => e.trigger && !['battlecry', 'spell', 'combo', 'deathrattle'].includes(e.trigger));
  const own = [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (noise(e) || !ownTypes.has(e.type)) continue;
    // 脚手架阶段只在本牌挂载了触发类能力时才采信其对应事件，避免误记填充牌动作
    if (i >= imEnd && i < scafEnd && !hasPhaseTrigger) continue;
    own.push(e);
  }

  let phrases = own.map(evPhrase).filter(Boolean);
  if (raw.dormant != null) phrases.push(`休眠 ${raw.dormant} 回合（卡牌字段 dormant）`);
  const forgeOps = (raw.forge?.alt?.fx || []).map((e) => e.op).filter(Boolean);
  if (raw.forge) phrases.push(`锻造备选效果（forge 字段，备选 ops：${forgeOps.join('/') || '无'}）`);
  const staticKw = (raw.kw || []).filter((k) => ['reborn', 'echo', 'twinspell', 'magnetic', 'tradeable'].includes(k));
  if (!phrases.length && staticKw.length) phrases.push(`静态关键词：${staticKw.join('、')}`);
  if (!phrases.length) {
    phrases.push(theme === 'splashAdjacent'
      ? '沙盒内未触发专属效果（引擎 splashAdjacent 邻位解析当前不生效，见 metrics.engineCaveats）'
      : '沙盒内未触发专属效果（能力依赖攻击/死亡/特定手牌或牌库条件）');
  }
  phrases = [...new Set(phrases)];

  return {
    status: observable ? 'pass' : 'noObservable', observable, via,
    events: [...new Set(own.map((e) => e.type))],
    ops: [...new Set(fx.map((e) => e.op).filter(Boolean))],
    triggers: [...new Set(fx.map((e) => e.trigger).filter(Boolean))],
    summary: phrases,
  };
}

const examples = [];
const skipped = [];
for (const t of THEMES) {
  let picked = null;
  for (const id of t.ids) {
    const raw = BY_ID.get(id);
    if (!raw) continue;
    const r = runOne(raw, t.theme);
    if (r.status === 'pass' && r.observable) {
      picked = { theme: t.theme, label: t.label, id: raw.id, hsId: raw.hsId || null, name: raw.name, type: raw.type, ...r };
      break;
    }
    skipped.push({ theme: t.theme, id, status: r.status, reason: r.reason || '无观测变化' });
  }
  if (picked) examples.push(picked);
}

const audit = JSON.parse(fs.readFileSync(AUDIT, 'utf8'));
audit.metrics.examples = examples;
audit.metrics.examplesNotes = NO_DATA_SIGNALS;
audit.metrics.engineCaveats = ENGINE_CAVEATS;
fs.writeFileSync(AUDIT, JSON.stringify(audit, null, 1), 'utf8');

console.log(`已写入示例 ${examples.length} 个：`);
for (const e of examples) console.log(`  [${e.label}] ${e.id} ${e.name} — ${e.summary.join('；')}`);
if (skipped.length) {
  console.log('\n未取到可观测示例的候选：');
  for (const s of skipped) console.log(`  [${s.theme}] ${s.id} ${s.status} ${s.reason}`);
}
console.log(`\n回写：${AUDIT}`);
