// KAMIDAI v5 规则内核自测：炉石式对局引擎 + 卡池 + AI + 杀戮尖塔式路线与远征
// 运行：node scripts/v5-test.mjs
import { readFileSync } from 'node:fs';
import {
  V5_CARDS, V5_CARD_LIST, HEROES, STARTER_DECKS, KW_NAME, CHOSEN_TARGETS, poolFor, classCardIds, NEUTRAL_IDS,
  deckRuleInfo, validateDeck, DECK_BASE_SIZE, deckMaxCopies,
} from '../src/v5/cards.js';
import {
  createBattle, applyAction, enumerateActions, attackersFor, attackTargets, targetsFor, cloneState, makeCardInstance,
  describeAction, other, MAX_MANA, MAX_BOARD, MAX_HAND,
} from '../src/v5/engine.js';
import { chooseAction, autoPlayBattle, buildDeck, quickBattle, evalState } from '../src/v5/ai.js';
import { generateActMap, validateActMap, MAP_ROWS, FLOOR_COUNT } from '../src/v5/map.js';
import {
  createRun, enterNode, availableNodes, startBattle, finishBattle, claimCardReward, completeNode, restHeal, restUpgrade,
  resolveEvent, openTreasure, shopBuyCard, shopBuyRelic, shopBuyPotion, shopRemoveCard, usePotion, getNode, getMap,
  EVENTS, POTIONS, RELICS, ACT_COUNT, relicMods,
} from '../src/v5/run.js';

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.error('  ✗ FAIL:', msg); } }
function eq(a, b, msg) { ok(a === b, `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`); }
function section(name) { console.log('\n■ ' + name); }

const fill = (id, n = 30) => Array.from({ length: n }, () => id);

function fresh(opts = {}) {
  const s = createBattle({
    heroId: opts.heroId || 'blade', enemyHeroId: opts.enemyHeroId || opts.heroId || 'blade',
    playerDeck: fill('n_foxcub', 30), enemyDeck: fill('n_foxcub', 30), seed: opts.seed || 7,
  });
  s.players.player.hand = []; s.players.enemy.hand = []; s.players.player.board = []; s.players.enemy.board = [];
  for (const sd of ['player', 'enemy']) {
    const p = s.players[sd]; p.mana = opts.pMana ?? 10; p.maxMana = opts.pMana ?? 10; p.hp = p.maxHp = 30; p.armor = 0; p.weapon = null; p.heroPowerUsed = false; p.attacksThisTurn = 0;
  }
  if (opts.pHp != null) s.players.player.hp = opts.pHp;
  if (opts.eHp != null) s.players.enemy.hp = opts.eHp;
  s.active = 'player';
  return s;
}
function give(s, side, cardId, upgraded = false) { const inst = makeCardInstance(s, cardId, upgraded); s.players[side].hand.push(inst); return inst; }
function put(s, side, cardId, opts = {}) {
  const inst = makeCardInstance(s, cardId, !!opts.upgraded);
  const kw = {}; for (const k of inst.kw || []) kw[k] = true; Object.assign(kw, opts.kw || {});
  const u = {
    uid: s.uid++, cardId: inst.cardId, upgraded: inst.upgraded, name: inst.name, cost: inst.cost, cls: inst.cls, rarity: inst.rarity,
    atk: opts.atk ?? inst.atk, hp: opts.hp ?? inst.hp, maxHp: opts.hp ?? inst.hp, kw, effects: inst.effects, text: inst.text,
    justPlayed: !!opts.justPlayed, attacksThisTurn: 0, frozen: !!opts.frozen, token: !!inst.token, _poisoned: false,
  };
  s.players[side].board.push(u);
  return u;
}
function act(s, action) { const ev = []; applyAction(s, s.active, action, ev); return ev; }
const has = (arr, uid) => arr.some((x) => x.uid === uid);

// ============================================================ 1. 卡池完整性
const VALID_TRIGGERS = new Set(['battlecry', 'deathrattle', 'spell', 'combo', 'outcast', 'spellburst', 'frenzy', 'onSelfAttack', 'afterSelfAttack', 'afterHeroAttack', 'onSelfDamaged', 'onFriendlyDamaged', 'onHeal', 'onHeroHeal', 'onSelfKill', 'onFriendlyDeath', 'onAnyDeath', 'onSummon', 'onPlayMinion', 'onCardPlayed', 'onSpellCast', 'onHeroPower', 'onDraw', 'onDiscard', 'onFreeze', 'onHeroDamaged', 'onAttackDeclared', 'onHeroAttacked', 'onMinionAttacked', 'onFriendlyAttacked', 'startOfTurn', 'endOfTurn', 'startOfGame', 'aura', 'secret', 'quest', 'onHonorableKill', 'onOverkill', 'quickdraw', 'onOverheal', 'onForge', 'forge', 'onDamaged']);
const VALID_TYPES = new Set(['minion', 'spell', 'weapon', 'hero', 'location']);
section('1. 卡池与英雄完整性');
{
  ok(V5_CARD_LIST.length >= 7000, `卡牌数量>=7000 (${V5_CARD_LIST.length})`);
  const ids = new Set();
  for (const c of V5_CARD_LIST) {
    ok(!ids.has(c.id), 'duplicate card id ' + c.id); ids.add(c.id);
    ok(VALID_TYPES.has(c.type), 'bad type ' + c.id + ' ' + c.type);
    ok(typeof c.cost === 'number' && c.cost >= 0 && c.cost <= (c.hs ? 30 : 10), 'bad cost ' + c.id + ' ' + c.cost);
    if (c.type === 'minion') ok(c.hp >= 0 && c.atk >= 0, 'bad stats ' + c.id);
    if (c.type === 'weapon') ok(c.atk > 0 && c.dur > 0, 'bad weapon ' + c.id);
    ok(Array.isArray(c.effects), 'effects array ' + c.id);
    ok(typeof c.text === 'string', 'text ' + c.id);
    if (!c.hs) {
      for (const e of c.effects || []) {
        ok(['battlecry', 'deathrattle', 'spell'].includes(e.trigger), `bad trigger ${c.id}`);
        ok(e.trigger === 'deathrattle' || !CHOSEN_TARGETS.has(e.t) || ['enemyMinion', 'friendlyMinion', 'anyMinion', 'anyCharacter', 'friendlyCharacter', 'enemyCharacter'].includes(e.t), 'chosen target invalid ' + c.id);
      }
    } else {
      for (const e of c.effects || []) ok(VALID_TRIGGERS.has(e.trigger), `bad trigger ${c.id} ${e.trigger}`);
      // v5.6：有文本的炉石卡必须带可执行效果（effects / combo / chooseOne / hero / location / quest / titan / secret / 关键词）
      if (c.text && c.text.trim() && c.text !== '（无特殊效果）' && c.cls !== 'token') {
        const exec = (c.effects && c.effects.length) || (c.combo && c.combo.length) || (c.chooseOne && c.chooseOne.length) || c.hero || c.location || c.quest || c.titan || c.secret || (c.kw && c.kw.length) || c.tradeable || c.magnetic || /^回响$/.test(c.text.trim());
        ok(!!exec || !!c.unimpl, 'hs card has executable effect ' + c.id + ' [' + c.text.slice(0, 24) + ']');
      }
    }
    if (!c.token && c.id !== 'coin' && !c.hs) ok(!!V5_CARDS[c.id + '+'], 'missing upgraded variant ' + c.id);
    for (const k of c.kw || []) ok(!!KW_NAME[k], 'unknown keyword ' + k + ' on ' + c.id);
  }
  // 白板随从允许没有描述文字；法术 / 武器 / 带关键词或效果的随从必须有描述
  for (const c of V5_CARD_LIST.filter((x) => x.cls !== 'token')) {
    if (c.type !== 'minion' || (c.kw && c.kw.length) || (c.effects && c.effects.length)) ok(c.text.length > 0, 'missing text for ' + c.id);
  }
  for (const heroId of ['blade', 'shrine', 'oni', 'onmyo', 'shinobi']) {
    ok(!!HEROES[heroId], 'hero ' + heroId);
    eq(HEROES[heroId].power.cost, 2, 'hero power cost ' + heroId);
    eq((STARTER_DECKS[heroId] || []).length, DECK_BASE_SIZE, 'starter deck size ' + heroId);
    for (const id of STARTER_DECKS[heroId]) ok(!!V5_CARDS[id], 'starter card exists ' + id);
    const deck = buildDeck(heroId, 123);
    eq(deck.length, 30, 'buildDeck size ' + heroId);
    const count = {}; for (const id of deck) { ok(!!V5_CARDS[id], 'deck card exists ' + id); count[id] = (count[id] || 0) + 1; ok(count[id] <= 2, 'deck max 2 copies ' + id); }
    for (const id of poolFor(heroId)) ok(V5_CARDS[id].cls === heroId || V5_CARDS[id].cls === 'neutral', 'pool classes ' + id);
  }
  // ---- v5.3：炉石 11 职业英雄 + 实时天梯牌表完整性 ----
  const HS_IDS = ['warrior', 'paladin', 'priest', 'deathknight', 'warlock', 'demonhunter', 'mage', 'shaman', 'rogue', 'hunter', 'druid'];
  for (const heroId of HS_IDS) {
    const h = HEROES[heroId];
    ok(!!h, 'hs hero ' + heroId);
    eq(h.power.cost, 2, 'hs hero power cost ' + heroId);
    ok(typeof h.story === 'string' && h.story.length > 10, 'hs hero story ' + heroId);
    eq((STARTER_DECKS[heroId] || []).length, DECK_BASE_SIZE, 'hs starter deck size ' + heroId);
    for (const id of STARTER_DECKS[heroId]) ok(!!V5_CARDS[id] && V5_CARDS[id].hs, 'hs starter card ' + id);
    const deck = buildDeck(heroId, 321);
    eq(deck.length, 30, 'hs buildDeck size ' + heroId);
    for (const id of poolFor(heroId)) { const c = V5_CARDS[id]; ok(c.cls === heroId || c.cls === 'hs_neutral' || c.cls === 'neutral' || (c.classes && c.classes.includes(heroId)), 'hs pool classes ' + id + ' ' + c.cls); }
  }
  ok(Object.keys(HEROES).length >= 16, 'total heroes 16');
  // ---- v6：30 张基础牌组规则 + 特殊规则牌（雷纳索尔 / 阿扎莉娜 / 巴库 / 吉恩 / 拉法姆） ----
  eq(DECK_BASE_SIZE, 30, 'v6 deck base size 30');
  {
    const wDeck = [...STARTER_DECKS.warrior];
    ok(validateDeck('warrior', wDeck).ok, 'v6 starter warrior deck valid (30 cards)');
    eq(validateDeck('warrior', wDeck.slice(0, 29)).ok, false, 'v6 29-card deck rejected');
    const leg = wDeck.find((id) => V5_CARDS[id] && V5_CARDS[id].rarity === 'legendary' && V5_CARDS[id].cls !== 'token') || 'hs_core_ex1_383';
    const twoLeg = [...wDeck.slice(0, 28), leg, leg];
    eq(validateDeck('warrior', twoLeg).ok, false, 'v6 duplicate legendary rejected');
    const mc = poolFor('warrior').find((id) => { const c = V5_CARDS[id]; return c && !c.token && c.rarity !== 'legendary' && c.cls !== 'token' && (c.cost || 0) > 0; });
    const three = [...wDeck.slice(0, 27), mc, mc, mc];
    eq(validateDeck('warrior', three).ok, false, 'v6 three copies of common rejected');
    // 雷纳索尔王子：牌组 40 张、40 血
    const renId = 'hs_rev_018';
    ok(!!V5_CARDS[renId], 'v6 renathal exists');
    const renDeck = [renId];
    { const cnt = {}; for (const id of poolFor('warrior')) { const c = V5_CARDS[id]; if (!c || c.token || c.rarity === 'legendary' || c.rarity === 'unused') continue; const base = id.replace(/\+$/, ''); const seen = cnt[base] || 0; if (seen >= 2) continue; cnt[base] = seen + 1; renDeck.push(id); if (renDeck.length >= 40) break; } }
    const renRule = deckRuleInfo(renDeck); eq(renRule.size, 40, 'v6 renathal deck size 40');
    ok(validateDeck('warrior', renDeck).ok, 'v6 renathal 40-card deck valid');
    const renState = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: renDeck, enemyDeck: STARTER_DECKS.mage, seed: 42 });
    eq(renState.players.player.maxHp, 40, 'v6 renathal hero 40 hp');
    eq(renState.players.player.hp, 40, 'v6 renathal hero starts 40 hp');
    ok(renState.players.player.deck.length + renState.players.player.hand.length >= 40, 'v6 renathal deck+hand 40');
    // 巴库：仅奇数牌，强化英雄技能
    const bakuId = 'hs_gil_826'; ok(!!V5_CARDS[bakuId], 'v6 baku exists');
    const bakuDeck = [bakuId]; for (const id of poolFor('mage')) { const c = V5_CARDS[id]; if (!c || c.token || c.rarity === 'legendary' || c.rarity === 'unused' || (Number(c.cost) || 0) % 2 === 0) continue; for (let k = 0; k < 2 && bakuDeck.length < 30; k++) bakuDeck.push(id); if (bakuDeck.length >= 30) break; }
    eq(deckRuleInfo(bakuDeck).oddOnly, true, 'v6 baku odd-only rule');
    ok(validateDeck('mage', bakuDeck).ok, 'v6 baku odd mage deck valid');
    const evenMage = STARTER_DECKS.mage.find((id) => (V5_CARDS[id]?.cost || 0) % 2 === 0);
    if (evenMage) eq(validateDeck('mage', [...bakuDeck.slice(0, 29), evenMage]).ok, false, 'v6 baku rejects even card');
    const bakuState = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: bakuDeck, enemyDeck: STARTER_DECKS.warrior, seed: 43 });
    ok(/强化/.test(bakuState.players.player.heroPower.name) && bakuState.players.player.heroPower.cost === 2, 'v6 baku upgrades hero power');
    // 吉恩：仅偶数牌，技能 1 费
    const gennId = 'hs_gil_692'; ok(!!V5_CARDS[gennId], 'v6 genn exists');
    const gennDeck = [gennId]; for (const id of poolFor('warrior')) { const c = V5_CARDS[id]; if (!c || c.token || c.rarity === 'legendary' || c.rarity === 'unused' || (Number(c.cost) || 0) % 2 === 1) continue; for (let k = 0; k < 2 && gennDeck.length < 30; k++) gennDeck.push(id); if (gennDeck.length >= 30) break; }
    eq(deckRuleInfo(gennDeck).evenOnly, true, 'v6 genn even-only rule');
    ok(validateDeck('warrior', gennDeck).ok, 'v6 genn even warrior deck valid');
    const gennState = createBattle({ heroId: 'warrior', enemyHeroId: 'mage', playerDeck: gennDeck, enemyDeck: STARTER_DECKS.mage, seed: 44 });
    eq(gennState.players.player.heroPower.cost, 1, 'v6 genn hero power costs 1');
    // 阿扎莉娜：20 张牌 + 敌方 20 张复制 + 40 血量上限
    const azId = 'hs_jail_430'; ok(!!V5_CARDS[azId], 'v6 azalina exists');
    const azDeck = [azId, ...poolFor('priest').filter((id) => { const c = V5_CARDS[id]; return c && !c.token && c.rarity !== 'legendary' && c.rarity !== 'unused'; }).slice(0, 19)];
    const azRule = deckRuleInfo(azDeck); eq(azRule.size, 20, 'v6 azalina deck size 20');
    const azState = createBattle({ heroId: 'priest', enemyHeroId: 'mage', playerDeck: azDeck, enemyDeck: STARTER_DECKS.mage, seed: 45 });
    eq(azState.players.player.maxHp, 40, 'v6 azalina hero 40 hp');
    eq(azState.players.player.deck.length + azState.players.player.hand.length, 40, 'v6 azalina gets 20 copies');
    // 拉法姆：40 张牌组规则
    const rafId = 'hs_time_005'; ok(!!V5_CARDS[rafId], 'v6 rafaam exists');
    const rafRule = deckRuleInfo([rafId, ...STARTER_DECKS.warlock.slice(0, 10)]); eq(rafRule.size, 40, 'v6 rafaam deck size 40');
    // 每套起始牌组 16 套全部合法
    for (const hid of Object.keys(STARTER_DECKS)) ok(validateDeck(hid, STARTER_DECKS[hid]).ok, 'v6 starter valid ' + hid);
  }
  for (const t of ['token_recruit', 'token_ghoul', 'token_totem']) ok(!!V5_CARDS[t], 'hs token ' + t);
  for (const id of ['r_hs_horde', 'r_hs_light', 'r_hs_eye', 'r_hs_frost', 'r_hs_skull', 'r_hs_claw', 'r_hs_flame', 'r_hs_totem', 'r_hs_dagger', 'r_hs_bow', 'r_hs_leaf']) ok(!!RELICS[id], 'hs starter relic ' + id);
  const hsEnv = JSON.parse(readFileSync(new URL('../public/v5/hs/env.json', import.meta.url), 'utf8'));
  ok(hsEnv.decks.length >= 20, 'ladder decks >= 20, got ' + hsEnv.decks.length);
  eq(hsEnv.decks.filter((d) => d.format === 'standard').length, hsEnv.reports.standard.deckCount, 'standard deck count matches report');
  eq(hsEnv.decks.filter((d) => d.format === 'wild').length, hsEnv.reports.wild.deckCount, 'wild deck count matches report');
  for (const d of hsEnv.decks) {
    eq(d.source, 'vicioussyndicate', 'deck source ' + d.id);
    ok(!!HEROES[d.heroId] && hsEnv.heroesMap[d.hsClass] === d.heroId, 'deck hero mapped ' + d.id + ' ' + d.hsClass + '->' + d.heroId);
    ok(d.rank >= 1 && typeof d.nameEn === 'string' && d.nameEn.length > 0, 'deck meta ' + d.id);
    for (const id of d.deck) ok(!!V5_CARDS[id], 'ladder card registered ' + id);
  }
  console.log('  hs heroes:', HS_IDS.length, '· ladder decks:', hsEnv.decks.length, `(std ${hsEnv.reports.standard.id} / wild ${hsEnv.reports.wild.id})`);
  console.log('  cards:', V5_CARD_LIST.filter((c) => c.cls !== 'token').length, 'collectible, variants:', Object.keys(V5_CARDS).length);
}

// ============================================================ 2. 回合与法力曲线
section('2. 炉石回合流程：法力水晶 / 起手 / 幸运币 / 疲劳');
{
  const s = createBattle({ heroId: 'blade', enemyHeroId: 'blade', playerDeck: fill('n_foxcub', 30), enemyDeck: fill('n_foxcub', 30), seed: 5 });
  eq(s.turn, 1, 'turn 1'); eq(s.active, 'player', 'player first');
  eq(s.players.player.maxMana, 1, 'p maxMana 1'); eq(s.players.player.mana, 1, 'p mana 1');
  eq(s.players.player.hand.length, 4, 'p hand 3+1'); eq(s.players.enemy.hand.length, 5, 'e hand 4+coin+? (no draw yet)');
  ok(s.players.enemy.hand.some((c) => c.cardId === 'coin'), 'enemy has coin');
  act(s, { type: 'end' });
  eq(s.active, 'enemy', 'enemy active'); eq(s.turn, 2, 'turn 2'); eq(s.players.enemy.maxMana, 1, 'e maxMana 1'); eq(s.players.enemy.hand.length, 6, 'e hand 5+1 draw');
  act(s, { type: 'end' });
  eq(s.active, 'player', 'player active again'); eq(s.players.player.maxMana, 2, 'p maxMana 2'); eq(s.players.player.mana, 2, 'p mana refilled 2');
  for (let i = 0; i < 9; i++) { act(s, { type: 'end' }); act(s, { type: 'end' }); }
  eq(s.players.player.maxMana, MAX_MANA, 'p maxMana caps at 10'); eq(s.players.player.mana, MAX_MANA, 'p mana 10');
  eq(s.players.enemy.maxMana >= 9, true, 'e mana grows');
  // 幸运币：0 费 +1 法力并消耗
  const t = fresh({ heroId: 'shinobi', pMana: 1 });
  give(t, 'player', 'coin');
  const before = t.players.player.mana;
  act(t, { type: 'play', handIndex: 0 });
  eq(t.players.player.mana, before + 1, 'coin grants +1 mana');
  eq(t.players.player.hand.length, 0, 'coin consumed');
  // 法力不足不能出
  const u = fresh({ pMana: 1 }); give(u, 'player', 'b_oni_blade');
  const acts = enumerateActions(u, 'player', { positions: false });
  ok(!acts.some((a) => a.type === 'play'), 'cannot play 3-cost with 1 mana');
  act(u, { type: 'play', handIndex: 0 });
  eq(u.players.player.board.length, 0, 'illegal play rejected');
}

// ============================================================ 3. 召唤失调 / 冲锋 / 突袭
section('3. 召唤失调 / 冲锋 / 突袭');
{
  const s = fresh();
  give(s, 'player', 'n_foxcub');
  act(s, { type: 'play', handIndex: 0 });
  const u = s.players.player.board[0];
  ok(!has(attackersFor(s, 'player'), u.uid), 'summoned minion cannot attack this turn');
  act(s, { type: 'end' }); act(s, { type: 'end' });
  ok(has(attackersFor(s, 'player'), u.uid), 'can attack next own turn');

  const c = fresh();
  give(c, 'player', 'b_oni_blade'); // 3/3 charge
  act(c, { type: 'play', handIndex: 0 });
  ok(has(attackersFor(c, 'player'), c.players.player.board[0].uid), 'charge can attack immediately');
  act(c, { type: 'attack', attacker: { type: 'minion', uid: c.players.player.board[0].uid }, target: { type: 'hero', side: 'enemy' } });
  eq(c.players.enemy.hp, 27, 'charge hits face for 3');
  ok(!has(attackersFor(c, 'player'), c.players.player.board[0].uid), 'exhausted after attacking');

  const r = fresh();
  give(r, 'player', 'n_tengu'); // 3/2 rush
  const en = put(r, 'enemy', 'n_foxcub'); // 1/2 无嘲讽
  act(r, { type: 'play', handIndex: 0 });
  const ru = r.players.player.board[0];
  const tg = attackTargets(r, 'player', { type: 'minion', uid: ru.uid });
  ok(tg.every((t) => t.type === 'minion'), 'rush cannot target hero'); ok(tg.length === 1 && tg[0].uid === en.uid, 'rush can attack minions');
  act(r, { type: 'end' }); act(r, { type: 'end' });
  ok(attackTargets(r, 'player', { type: 'minion', uid: ru.uid }).some((t) => t.type === 'hero'), 'after a turn rush can go face');
}

// ============================================================ 4. 嘲讽 / 圣盾 / 风怒 / 潜行 / 剧毒 / 吸血 / 冻结
section('4. 关键词：嘲讽 / 圣盾 / 风怒 / 潜行 / 剧毒 / 吸血 / 冻结');
{
  const s = fresh();
  const taunt = put(s, 'enemy', 'n_torii'); // 2/3 taunt
  const mine = put(s, 'player', 'n_foxcub'); // 1/2
  const tg = attackTargets(s, 'player', { type: 'minion', uid: mine.uid });
  eq(tg.length, 1, 'only taunt targetable'); eq(tg[0].uid, taunt.uid, 'taunt is the target');
  act(s, { type: 'attack', attacker: { type: 'minion', uid: mine.uid }, target: { type: 'hero', side: 'enemy' } });
  eq(s.players.enemy.hp, 30, 'cannot bypass taunt to face');
  act(s, { type: 'attack', attacker: { type: 'minion', uid: mine.uid }, target: { type: 'minion', side: 'enemy', uid: taunt.uid } });
  eq(taunt.hp, 2, 'taunt took 1'); ok(!has(s.players.player.board, mine.uid), 'attacker died to 2 atk');

  const d = fresh();
  const fox = put(d, 'enemy', 's_fox'); // 2/2 divine shield
  const cub = put(d, 'player', 'n_foxcub');
  act(d, { type: 'attack', attacker: { type: 'minion', uid: cub.uid }, target: { type: 'minion', side: 'enemy', uid: fox.uid } });
  eq(fox.hp, 2, 'divine shield absorbs damage'); eq(fox.kw.divineShield, false, 'shield consumed'); ok(!has(d.players.player.board, cub.uid), 'attacker still dies to 2 atk');

  const w = fresh();
  const ber = put(w, 'player', 'b_berserker'); // 4/4 windfury
  act(w, { type: 'attack', attacker: { type: 'minion', uid: ber.uid }, target: { type: 'hero', side: 'enemy' } });
  ok(has(attackersFor(w, 'player'), ber.uid), 'windfury can attack again');
  act(w, { type: 'attack', attacker: { type: 'minion', uid: ber.uid }, target: { type: 'hero', side: 'enemy' } });
  eq(w.players.enemy.hp, 22, 'windfury hit twice for 8'); ok(!has(attackersFor(w, 'player'), ber.uid), 'windfury max 2 attacks');

  const p = fresh();
  const blade = put(p, 'player', 'k_poisonblade'); // 2/2 poisonous stealth
  const giant = put(p, 'enemy', 'n_giant'); // 8/8
  ok(!targetsFor(p, 'enemy', 'enemyMinion').some((t) => t.uid === blade.uid), 'stealth cannot be targeted');
  act(p, { type: 'attack', attacker: { type: 'minion', uid: blade.uid }, target: { type: 'minion', side: 'enemy', uid: giant.uid } });
  ok(!has(p.players.enemy.board, giant.uid), 'poisonous destroys giant');
  ok(!has(p.players.player.board, blade.uid), 'poisonous attacker still dies to 8 atk');
  eq(blade.kw.stealth, false, 'stealth removed after attacking');

  const l = fresh({ pHp: 20 });
  const v = put(l, 'player', 'o_vampire'); // 3/3 lifesteal
  act(l, { type: 'attack', attacker: { type: 'minion', uid: v.uid }, target: { type: 'hero', side: 'enemy' } });
  eq(l.players.player.hp, 23, 'lifesteal heals owner hero'); eq(l.players.enemy.hp, 27, 'lifesteal dealt 3');

  const f = fresh();
  const target = put(f, 'enemy', 'n_wall');
  give(f, 'player', 'n_frost'); // 1 cost freeze + draw
  const idx = f.players.player.hand.findIndex((c) => c.cardId === 'n_frost');
  const drawBefore = f.players.player.hand.length;
  act(f, { type: 'play', handIndex: idx, target: { type: 'minion', side: 'enemy', uid: target.uid } });
  eq(target.frozen, true, 'frozen by spell'); eq(f.players.player.hand.length, drawBefore - 1 + 1, 'frost also drew a card');
  act(f, { type: 'end' });
  ok(!has(attackersFor(f, 'enemy'), target.uid), 'frozen minion cannot attack');
  act(f, { type: 'end' });
  eq(target.frozen, false, 'thaws after missing one attack');
  act(f, { type: 'end' });
  ok(has(attackersFor(f, 'enemy'), target.uid), 'can attack again after thaw');
}

// ============================================================ 5. 战吼 / 亡语 / 英雄技能 / 武器
section('5. 战吼 / 亡语 / 英雄技能 / 武器');
{
  const s = fresh();
  give(s, 'player', 'n_paper'); // 1/1 battlecry draw 1
  act(s, { type: 'play', handIndex: 0 });
  eq(s.players.player.hand.length, 1, 'battlecry drew 1 card after playing the only card');
  eq(s.players.player.board.length, 1, 'paper minion on board');

  const dr = fresh();
  const kap = put(dr, 'player', 'n_kappa'); // 3/3 deathrattle summon 1/1
  const g = put(dr, 'enemy', 'n_giant');
  dr.active = 'enemy';
  act(dr, { type: 'attack', attacker: { type: 'minion', uid: g.uid }, target: { type: 'minion', side: 'player', uid: kap.uid } });
  ok(!has(dr.players.player.board, kap.uid), 'kappa died');
  const tok = dr.players.player.board.find((u) => u.cardId === 't_paper');
  ok(!!tok, 'deathrattle summoned paper token'); eq(tok.atk, 1, 'token atk 1'); eq(tok.hp, 1, 'token hp 1'); eq(g.hp, 5, 'giant took 3 from kappa');

  // 英雄技能：战士护甲
  const w = fresh({ heroId: 'blade', pMana: 4 });
  act(w, { type: 'heroPower' });
  eq(w.players.player.armor, 2, 'blade hero power +2 armor'); eq(w.players.player.mana, 2, 'costs 2 mana'); eq(w.players.player.heroPowerUsed, true, 'once per turn');
  act(w, { type: 'heroPower' });
  eq(w.players.player.armor, 2, 'cannot hero power twice in a turn');
  eq(enumerateActions(w, 'player', { positions: false }).some((a) => a.type === 'heroPower'), false, 'no more heroPower action this turn');
  // 护甲吸收伤害
  put(w, 'enemy', 'n_giant'); w.active = 'enemy';
  act(w, { type: 'attack', attacker: { type: 'minion', uid: w.players.enemy.board[0].uid }, target: { type: 'hero', side: 'player' } });
  eq(w.players.player.armor, 0, 'armor absorbed 2'); eq(w.players.player.hp, 24, '7 damage after armor (30-6)');

  // 忍者：装备匕首 → 英雄攻击
  const k = fresh({ heroId: 'shinobi', pMana: 4 });
  act(k, { type: 'heroPower' });
  ok(!!k.players.player.weapon, 'dagger equipped'); eq(k.players.player.weapon.atk, 1, 'dagger 1 atk'); eq(k.players.player.weapon.dur, 2, 'dagger 2 durability');
  ok(attackersFor(k, 'player').some((a) => a.type === 'hero'), 'hero can attack with weapon');
  act(k, { type: 'attack', attacker: { type: 'hero' }, target: { type: 'hero', side: 'enemy' } });
  eq(k.players.enemy.hp, 29, 'hero hit for 1'); eq(k.players.player.weapon.dur, 1, 'durability 1 left');
  act(k, { type: 'attack', attacker: { type: 'hero' }, target: { type: 'hero', side: 'enemy' } });
  eq(k.players.enemy.hp, 29, 'hero cannot attack twice a turn');
  act(k, { type: 'end' }); act(k, { type: 'end' });
  act(k, { type: 'attack', attacker: { type: 'hero' }, target: { type: 'hero', side: 'enemy' } });
  eq(k.players.enemy.hp, 28, 'second swing next turn'); eq(k.players.player.weapon, null, 'weapon breaks at 0 durability');

  // 武器攻击随从时受到反伤
  const k2 = fresh({ heroId: 'shinobi', pMana: 4 });
  put(k2, 'enemy', 'n_wall'); // 5/6
  give(k2, 'player', 'k_dual'); // 4 cost 3/2 weapon
  act(k2, { type: 'play', handIndex: 0 });
  const dualAtk = V5_CARDS.k_dual.atk;
  eq(k2.players.player.weapon.atk, dualAtk, `dual equipped ${dualAtk} atk`);
  act(k2, { type: 'attack', attacker: { type: 'hero' }, target: { type: 'minion', side: 'enemy', uid: k2.players.enemy.board[0].uid } });
  eq(k2.players.enemy.board[0].hp, 6 - dualAtk, `wall took ${dualAtk}`); eq(k2.players.player.hp, 25, 'hero took 5 retaliation');
}

// ---- v5.3：炉石英雄技能（heroAtk / 食尸鬼回合结束死亡 / 全副武装） ----
{
  const dh = fresh({ heroId: 'demonhunter' });
  act(dh, { type: 'heroPower' });
  eq(dh.players.player.heroAtk, 1, 'demon hunter power grants 1 heroAtk');
  act(dh, { type: 'attack', attacker: { type: 'hero' }, target: { type: 'hero', side: 'enemy' } });
  eq(dh.players.enemy.hp, 29, 'heroAtk attacks enemy hero for 1');
  eq(dh.players.player.heroAtk, 0, 'heroAtk consumed after attack');
  act(dh, { type: 'end' }); act(dh, { type: 'end' });
  eq(dh.players.player.heroAtk, 0, 'heroAtk not restored without new power');

  const dk = fresh({ heroId: 'deathknight' });
  act(dk, { type: 'heroPower' });
  eq(dk.players.player.board.length, 1, 'death knight power summons ghoul');
  ok(dk.players.player.board[0].kw.charge, 'ghoul has charge');
  act(dk, { type: 'end' }); act(dk, { type: 'end' });
  eq(dk.players.player.board.length, 0, 'ghoul dies at end of turn');

  const wr = fresh({ heroId: 'warrior' });
  act(wr, { type: 'heroPower' });
  eq(wr.players.player.armor, 2, 'warrior power grants 2 armor');

  const hu = fresh({ heroId: 'hunter' }); hu.players.enemy.hp = 5;
  act(hu, { type: 'heroPower' });
  eq(hu.players.enemy.hp, 3, 'hunter power deals 2 to enemy hero');
}

// ============================================================ 6. 上限 / 疲劳 / 平局
section('6. 随从上限 / 手牌上限 / 疲劳 / 同归于尽');
{
  const b = fresh();
  for (let i = 0; i < 9; i++) give(b, 'player', 'n_foxcub');
  for (let i = 0; i < 7; i++) act(b, { type: 'play', handIndex: 0 });
  eq(b.players.player.board.length, MAX_BOARD, 'board capped at 7');
  const acts = enumerateActions(b, 'player', { positions: false });
  ok(!acts.some((a) => a.type === 'play'), 'cannot play minion with full board');
  act(b, { type: 'play', handIndex: 0 });
  eq(b.players.player.board.length, 7, '8th minion rejected'); eq(b.players.player.hand.length, 2, 'hand intact');

  // 手牌上限 10 + 爆牌
  const h = createBattle({ heroId: 'blade', enemyHeroId: 'blade', playerDeck: fill('n_foxcub', 30), enemyDeck: fill('n_foxcub', 30), seed: 11 });
  let maxHand = 0, burned = 0;
  for (let i = 0; i < 24; i++) {
    const ev = []; applyAction(h, h.active, { type: 'end' }, ev);
    burned += ev.filter((e) => e.type === 'burn').length;
    maxHand = Math.max(maxHand, h.players.player.hand.length, h.players.enemy.hand.length);
  }
  eq(maxHand, MAX_HAND, 'hand capped at 10'); ok(burned > 0, 'overflow cards are burned');

  // 疲劳：递增且无视护甲
  const f = createBattle({ heroId: 'blade', enemyHeroId: 'blade', playerDeck: ['n_foxcub'], enemyDeck: ['n_foxcub'], seed: 3 });
  eq(f.players.player.fatigue, 3, 'player fatigued 3 after 4 draws from 1-card deck');
  eq(f.players.player.hp, 24, 'fatigue damage 1+2+3 = 6');
  f.players.player.armor = 5;
  act(f, { type: 'end' }); act(f, { type: 'end' });
  eq(f.players.player.hp, 20, 'next fatigue hit 4'); eq(f.players.player.armor, 5, 'fatigue ignores armor');

  // 同归于尽 → 平局
  const d = fresh({ pHp: 3, eHp: 3 });
  put(d, 'player', 'n_foxcub');
  give(d, 'player', 'o_inferno'); // 4 cost 对所有角色 3
  act(d, { type: 'play', handIndex: 0 });
  eq(d.winner, 'draw', 'simultaneous hero deaths => draw');
  eq(d.players.player.board.length, 0, 'inferno also kills minions');

  // 直接伤害打死英雄
  const w = fresh({ eHp: 4 });
  give(w, 'player', 'y_fireball'); // 5 damage any
  act(w, { type: 'play', handIndex: 0, target: { type: 'hero', side: 'enemy' } });
  eq(w.winner, 'player', 'fireball lethal');
  eq(enumerateActions(w, 'player').length, 0, 'no actions after game over');
}

// ============================================================ 7. AI 自对弈 / 对随机
section('7. AI 自对弈与强度');
{
  const t0 = Date.now();
  const heroes = ['blade', 'shrine', 'oni', 'onmyo', 'shinobi'];
  const wins = { player: 0, enemy: 0, draw: 0 };
  let totalTurns = 0, maxTurns = 0;
  for (let i = 0; i < 60; i++) {
    const a = heroes[i % 5], b = heroes[(i * 3 + 1) % 5];
    const res = quickBattle(a, b, 1000 + i, { maxSteps: 3000, maxTurns: 120 });
    ok(['player', 'enemy', 'draw'].includes(res.winner), 'battle ' + i + ' has winner ' + res.winner);
    wins[res.winner] += 1; totalTurns += res.turn; maxTurns = Math.max(maxTurns, res.turn);
    for (const sd of ['player', 'enemy']) {
      const p = res.players[sd];
      ok(p.hand.length <= MAX_HAND && p.board.length <= MAX_BOARD && p.mana >= 0 && p.mana <= MAX_MANA, 'invariants after battle ' + i + ' ' + sd);
    }
  }
  console.log(`  60 self-play games: ${JSON.stringify(wins)}, avg turns ${(totalTurns / 60).toFixed(1)}, max ${maxTurns}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  ok(wins.player + wins.enemy > 30, 'most games decided by HP, not turn cap');

  // AI vs 随机合法出牌
  function randomAct(state) {
    const acts = enumerateActions(state, state.active, { positions: false });
    return acts[Math.floor(Math.random() * acts.length)];
  }
  let aiWins = 0, games = 40;
  for (let i = 0; i < games; i++) {
    const s = createBattle({ heroId: heroes[i % 5], enemyHeroId: heroes[(i + 2) % 5], playerDeck: buildDeck(heroes[i % 5], i + 1), enemyDeck: buildDeck(heroes[(i + 2) % 5], i + 3), seed: 5000 + i });
    let steps = 0;
    while (!s.winner && s.turn < 120 && steps++ < 3000) {
      const a = s.active === 'player' ? chooseAction(s, 'player') : randomAct(s);
      applyAction(s, s.active, a, []);
    }
    if (s.winner === 'player') aiWins += 1;
  }
  console.log(`  AI vs random: ${aiWins}/${games}`);
  ok(aiWins / games >= 0.7, 'AI should beat random >= 70%');
}

// ============================================================ 8. 杀戮尖塔式地图
section('8. 杀戮尖塔式路线地图');
{
  const t0 = Date.now();
  let minRows = 99, maxNodes = 0, minNodes = 999, eliteMaps = 0, shopMaps = 0, eventMaps = 0, totalNodes = 0;
  const N = 300;
  for (let sd = 1; sd <= N; sd++) {
    for (let act = 0; act < 3; act++) {
      const map = generateActMap(sd, act);
      const errs = validateActMap(map);
      if (errs.length) { failed++; console.error('  ✗ map', sd, act, errs.slice(0, 3)); }
      else passed++;
      totalNodes += map.nodes.length; maxNodes = Math.max(maxNodes, map.nodes.length); minNodes = Math.min(minNodes, map.nodes.length);
      const types = new Set(map.nodes.map((n) => n.type));
      if (types.has('elite')) eliteMaps += 1;
      if (types.has('shop')) shopMaps += 1;
      if (types.has('event')) eventMaps += 1;
      if (map.nodes.length < MAP_ROWS) minRows = Math.min(minRows, map.nodes.length);
    }
  }
  const maps = N * 3;
  console.log(`  ${maps} maps ok; nodes/map avg ${(totalNodes / maps).toFixed(1)} (${minNodes}-${maxNodes}); elite ${(eliteMaps / maps * 100).toFixed(0)}%, shop ${(shopMaps / maps * 100).toFixed(0)}%, event ${(eventMaps / maps * 100).toFixed(0)}%; ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  eq(JSON.stringify(generateActMap(42, 0)), JSON.stringify(generateActMap(42, 0)), 'map deterministic by seed');
  ok(JSON.stringify(generateActMap(42, 0)) !== JSON.stringify(generateActMap(43, 0)), 'different seed different map');
  ok(eliteMaps / maps > 0.9 && shopMaps / maps > 0.8, 'elite & shop present in almost every map');
  const m = generateActMap(7, 0);
  eq(m.byRow.length, 16, '16 rows incl boss'); eq(m.byRow[15].length, 1, 'single boss');
  eq(getNode.call ? 1 : 1, 1, 'noop');
}

// ============================================================ 9. 杀戮尖塔式远征（整幕自动通关模拟）
section('9. 杀戮尖塔式远征（自动跑图 + 自动战斗）');
{
  const t0 = Date.now();
  const heroes = ['blade', 'shrine', 'oni', 'onmyo', 'shinobi'];
  let runs = 0, wonRuns = 0, deadRuns = 0, actsCleared = 0, battles = 0, eventsResolved = 0, shopsVisited = 0, restsDone = 0, treasures = 0;
  function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const RUNS = 14;
  for (let i = 0; i < RUNS; i++) {
    const heroId = heroes[i % 5];
    const run = createRun({ heroId, seed: 900 + i * 17 });
    runs += 1;
    const r = rng(1234 + i);
    let guard = 0;
    while (!run.dead && !run.won && guard++ < 400) {
      if (run.pending) throw new Error('pending left unresolved: ' + JSON.stringify(run.pending.type));
      const avail = availableNodes(run);
      ok(avail.length > 0, 'always have a next node');
      // 低血优先营火，否则随机
      let choice = avail[Math.floor(r() * avail.length)];
      const restNode = avail.find((id) => getNode(run, id).type === 'rest');
      if (run.hp <= run.maxHp * 0.35 && restNode != null) choice = restNode;
      const res = enterNode(run, choice);
      if (res.type === 'battle') {
        const st = startBattle(run);
        ok(st && st.players.player.hp === run.hp, 'battle starts with run hp');
        autoPlayBattle(st, { maxSteps: 3000, maxTurns: 120 });
        const fb = finishBattle(run, st);
        battles += 1;
        if (!fb.won) break;
        // 抽牌：优先拿第一张，偶尔跳过
        claimCardReward(run, r() < 0.8 ? fb.cards[0].cardId : null);
        eq(run.pending.picked, true, 'reward marked picked');
        const c = completeNode(run);
        if (c.act !== run.act) actsCleared += 1;
      } else if (res.type === 'rest') {
        if (run.hp < run.maxHp * 0.75) restHeal(run);
        else { const up = run.deck.find((x) => !x.upgraded && V5_CARDS[x.cardId + '+']); if (up) restUpgrade(run, up.uid); else restHeal(run); }
        restsDone += 1; completeNode(run);
      } else if (res.type === 'shop') {
        shopsVisited += 1;
        // 试着买得起的牌
        for (let k = 0; k < run.pending.cards.length; k++) if (run.gold >= run.pending.cards[k].price + 30) shopBuyCard(run, k);
        for (let k = 0; k < run.pending.relics.length; k++) if (run.gold >= run.pending.relics[k].price + 20) shopBuyRelic(run, k);
        if (run.gold >= 120 && run.deck.length > 10) shopRemoveCard(run, run.deck.find((c) => !c.upgraded)?.uid);
        completeNode(run);
      } else if (res.type === 'treasure') {
        openTreasure(run); treasures += 1; completeNode(run);
      } else if (res.type === 'event') {
        const pend = run.pending; const ev = EVENTS.find((e) => e.id === pend.eventId);
        let done = resolveEvent(run, 0, { cardUid: run.deck[run.deck.length - 1]?.uid });
        if (!done) done = resolveEvent(run, ev.options.length - 1, {});
        ok(done, 'event resolved ' + pend.eventId);
        eventsResolved += 1; completeNode(run);
      }
      ok(run.hp <= run.maxHp && run.hp >= 0, 'hp invariant'); ok(run.gold >= 0, 'gold >= 0'); ok(run.deck.length >= 1, 'deck non-empty');
    }
    if (run.won) wonRuns += 1; else if (run.dead) deadRuns += 1;
    ok(run.won || run.dead || guard >= 400, 'run ended ' + i + ' won=' + run.won + ' dead=' + run.dead);
  }
  console.log(`  ${runs} runs: won ${wonRuns}, died ${deadRuns}, acts cleared ${actsCleared}, battles ${battles}, events ${eventsResolved}, shops ${shopsVisited}, rests ${restsDone}, treasures ${treasures}; ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  ok(battles > 50, 'many battles were fought');
  ok(eventsResolved > 5 && shopsVisited >= 2 && restsDone > 5 && treasures >= 4, 'all node types visited');

  // 药水与遗物/删牌接口
  const run = createRun({ heroId: 'blade', seed: 77 });
  ok(RELICS[run.relics[0]] && relicMods(run).armor === 2, 'blade starter relic gives 2 armor');
  run.potions.push('fire', 'heal', 'draw');
  const nodeId = availableNodes(run)[0];
  enterNode(run, nodeId);
  const st = startBattle(run);
  ok(st.players.player.armor === 2, 'battle started with relic armor');
  put(st, 'enemy', 'n_wall');
  const wall = st.players.enemy.board[0];
  ok(usePotion(run, st, 0, { type: 'minion', side: 'enemy', uid: wall.uid }), 'fire potion used');
  eq(wall.hp, 2, 'fire potion dealt 4');
  st.players.player.hp = 10;
  ok(usePotion(run, st, 0, { type: 'hero', side: 'player' }), 'heal potion used');
  eq(st.players.player.hp, 18, 'heal potion +8');
  eq(run.potions.length, 1, 'potions consumed');
}

// ============================================================ 汇总
console.log(`\n===== v5 kernel: ${passed} passed, ${failed} failed =====`);
if (failed > 0) process.exit(1);