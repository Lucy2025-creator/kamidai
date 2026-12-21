// KAMIDAI v7.8 · M6 逐卡黄金对照 —— SoloStone 侧快照（静态定义 + 最小对局结算）
//
// 输出 training/v78-open/m6-solo-snapshot.json
// 口径：
//   * 静态：卡定义的 type/cost/atk/hp/kw/触发/效果/奥秘/种族。
//   * 动态：最小对局（敌方空场、英雄 30 血），把目标牌置入我方手牌、法力拉满，
//     执行该牌的首个合法动作；快照结算后的场面/英雄/手牌/奥秘/武器/衍生物与事件。
//   * 引擎无法合法打出的牌标 exercised=false 并给原因，不伪造结算结果。
// 只读 src/v5，不修改引擎。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST } from '../../src/v5/cards.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'm6-solo-snapshot.json');
const CATALOG = path.join(__dirname, 'm6-db-catalog.json');

// Fireplace DB 目录（Python 侧转储）；选代表卡时只取两端都有的交集，
// 保证跨引擎对照能在同一卡上做静态 + 结果级比较。
const DB_CATALOG = fs.existsSync(CATALOG) ? JSON.parse(fs.readFileSync(CATALOG, 'utf8')) : {};
const OVERLAP = V5_CARD_LIST.filter((c) => c.hsId && DB_CATALOG[c.hsId]);

const FIXED = [
  'hs_be_204', 'hs_jail_421', 'hs_cata_153', 'hs_core_icc_038', 'hs_jail_719',
  'hs_be_193', 'hs_time_047', 'hs_core_dmf_067', 'hs_be_349', 'hs_core_loot_101',
  'hs_cata_130', 'hs_dino_426', 'hs_core_wc_042',
];

// 补充代表卡：按触发/效果类别各取首条匹配，覆盖战吼/亡语/奥秘/光环/buff/复制/发现/武器。
const REP_RULES = [
  ['battlecry-damage', (c) => (c.effects || []).some((e) => e.trigger === 'battlecry' && e.op === 'damage')],
  ['battlecry-heal', (c) => (c.effects || []).some((e) => e.trigger === 'battlecry' && e.op === 'heal')],
  ['battlecry-summon', (c) => (c.effects || []).some((e) => e.trigger === 'battlecry' && (e.op === 'summon' || e.op === 'summonCopy'))],
  ['battlecry-addToHand', (c) => (c.effects || []).some((e) => e.trigger === 'battlecry' && e.op === 'addToHand')],
  ['deathrattle-summon', (c) => (c.effects || []).some((e) => e.trigger === 'deathrattle' && e.op === 'summon')],
  ['deathrattle-damage', (c) => (c.effects || []).some((e) => e.trigger === 'deathrattle' && e.op === 'damage')],
  ['secret-damage', (c) => !!c.secret && (c.effects || []).some((e) => e.op === 'damage')],
  ['aura-buff', (c) => (c.effects || []).some((e) => e.trigger === 'aura' && (e.op === 'buff' || e.op === 'addKw'))],
  ['copy-effect', (c) => (c.effects || []).some((e) => e.op === 'copy' || e.op === 'summonCopy')],
  ['discover-effect', (c) => (c.effects || []).some((e) => e.op === 'discover')],
  ['weapon-card', (c) => c.type === 'weapon'],
  ['spell-damage', (c) => c.type === 'spell' && (c.effects || []).some((e) => e.op === 'damage')],
  ['freeze-effect', (c) => (c.effects || []).some((e) => e.op === 'freeze')],
  ['draw-effect', (c) => (c.effects || []).some((e) => e.op === 'draw')],
  ['bounce-effect', (c) => (c.effects || []).some((e) => e.op === 'bounce')],
  ['destroy-effect', (c) => (c.effects || []).some((e) => e.op === 'destroy')],
  ['armor-effect', (c) => (c.effects || []).some((e) => e.op === 'armor')],
  ['resurrect-effect', (c) => (c.effects || []).some((e) => e.op === 'resurrect')],
  ['windfury-minion', (c) => c.type === 'minion' && (c.kw || []).includes('windfury')],
  ['divine-shield-minion', (c) => c.type === 'minion' && (c.kw || []).includes('divineShield')],
  ['lifesteal-minion', (c) => c.type === 'minion' && (c.kw || []).includes('lifesteal')],
  ['poisonous-minion', (c) => c.type === 'minion' && (c.kw || []).includes('poisonous')],
  ['stealth-minion', (c) => c.type === 'minion' && (c.kw || []).includes('stealth')],
  ['rush-minion', (c) => c.type === 'minion' && (c.kw || []).includes('rush')],
];

function repCandidates() {
  const out = [];
  for (const [label, pred] of REP_RULES) {
    const c = OVERLAP.find(pred);
    if (c && !out.includes(c.id)) out.push(c.id);
  }
  return out;
}

function staticDef(c) {
  return {
    type: c.type || null,
    cost: c.cost ?? null,
    atk: c.atk ?? null,
    hp: c.hp ?? null,
    kw: c.kw || [],
    triggers: (c.effects || []).map((e) => e.trigger).filter(Boolean),
    ops: (c.effects || []).map((e) => e.op).filter(Boolean),
    secret: !!c.secret,
    race: c.race || c.provides || null,
  };
}

function boardSnap(board) {
  return (board || []).map((u) => ({
    id: u.cardId, atk: u.atk || 0, hp: u.hp || 0,
    kw: Object.keys(u.kw || {}).filter((k) => u.kw[k]),
  }));
}

function snapshotState(st) {
  const me = st.players.player, foe = st.players.enemy;
  return {
    handCount: me.hand.length,
    handAfter: me.hand.map((h) => h.cardId),
    boardAfter: boardSnap(me.board),
    opponentBoard: boardSnap(foe.board),
    heroHp: me.hp, opponentHp: foe.hp,
    secrets: (me.secrets || []).map((s) => s.cardId),
    weapon: me.weapon ? me.weapon.cardId : null,
  };
}

function runDynamic(cardId) {
  const c = V5_CARDS[cardId];
  if (!c) return { exercised: false, reason: 'card-def-missing' };
  let st;
  try {
    st = createBattle({
      heroId: 'blade', enemyHeroId: 'shrine',
      playerDeck: [cardId, cardId, cardId], enemyDeck: ['hs_at_001', 'hs_at_001'], seed: 771601,
    });
  } catch (e) {
    return { exercised: false, reason: `createBattle: ${(e && e.message) || e}` };
  }
  const me = st.players.player;
  // 确保目标在手牌：从牌库补入。
  let idx = me.hand.findIndex((h) => h.cardId === cardId);
  if (idx < 0) {
    const di = me.deck.findIndex((d) => d.cardId === cardId);
    if (di >= 0) {
      const [inst] = me.deck.splice(di, 1);
      me.hand.push(inst);
      idx = me.hand.length - 1;
    }
  }
  if (idx < 0) return { exercised: false, reason: 'target-not-in-hand-or-deck' };

  me.mana = 10; me.maxMana = 10;
  let acts;
  try { acts = enumerateActions(st, 'player', { positions: false }); }
  catch (e) { return { exercised: false, reason: `enumerateActions: ${(e && e.message) || e}` }; }

  const targetAct = acts.find((a) => a.handIndex === idx);
  if (!targetAct) return { exercised: false, reason: 'no-legal-action-for-target' };

  const eventsBefore = st.events.length;
  try {
    applyAction(st, 'player', targetAct, []);
  } catch (e) {
    return { exercised: false, reason: `applyAction: ${(e && e.message) || e}` };
  }
  // 回合结束，触发亡语/死亡结算。
  try { applyAction(st, 'player', { type: 'end' }, []); } catch { /* noop */ }

  const snap = snapshotState(st);
  const events = st.events.slice(eventsBefore).map((ev) => ({ type: ev.type, cardId: ev.cardId }));
  snap.exercised = true;
  snap.reason = null;
  snap.events = events;
  snap.summons = snap.boardAfter.map((b) => b.id);
  return snap;
}

function main() {
  const ids = [...new Set([...FIXED, ...repCandidates()])];
  const cards = ids.map((id) => {
    const c = V5_CARDS[id];
    if (!c) return { id, found: false };
    return {
      id, hsId: c.hsId || null, name: c.name, found: true,
      dbAvailable: !!(c.hsId && DB_CATALOG[c.hsId]),
      static: staticDef(c), dynamic: runDynamic(id),
    };
  });

  const exercised = cards.filter((x) => x.found && x.dynamic.exercised).length;
  const dbAvailable = cards.filter((x) => x.found && x.dbAvailable).length;
  const report = {
    schema: 'v78-m6-solo-snapshot/1',
    generatedAt: new Date().toISOString(),
    engine: 'src/v5/engine.js (自研 SoloStone)',
    totalCards: cards.length,
    dbAvailable,
    dynamicExercised: exercised,
    cards,
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({ ok: true, out: OUT, cards: cards.length, dbAvailable, exercised }, null, 2));
}

main();
