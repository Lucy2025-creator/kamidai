// KAMIDAI v5 · 杀戮尖塔式远征（幕 / 分支路线 / 事件 / 商店 / 营火 / 遗物 / 药水 / 卡牌奖励）
// 对局采用 v5 炉石式引擎：生命值跨战斗保留，营火回复 30% 最大生命或升级一张牌；
// 战斗奖励 = 灵玉 + 三选一卡牌（可跳过）+ 概率药水；精英掉遗物；宝箱给灵玉+遗物；Boss 后进入下一幕。

import { V5_CARDS, HEROES, STARTER_DECKS, poolFor } from './cards.js';
import { createBattle, applyEffects, targetsFor } from './engine.js';
import { buildDeck, deckStrengthOf, buildAdaptiveDeck } from './ai.js';
import { generateActMap, NODE_TYPES, FLOOR_COUNT } from './map.js';

export const ACT_COUNT = 3;
export const ACT_NAMES = ['樱落城', '幽狐林', '天守阁'];
export const ACT_BOSSES = [
  { heroId: 'oni', name: '鬼将·赤牙' },
  { heroId: 'shrine', name: '白狐·玉藻' },
  { heroId: 'onmyo', name: '天守·无明' },
];
export const MAX_POTIONS = 3;
export const MAX_POTIONS_HARD = 5;

export const RELIC_MOD_KEYS = ['armor', 'maxHp', 'gold', 'eliteHeal', 'postHeal', 'shopDiscount', 'startStr', 'startDex', 'startRegen', 'startThorns', 'startPlating', 'startRitual', 'potionSlots', 'rewardCardExtra', 'startMana'];

export const RELICS = {
  r_red_moon: { name: '赤月印', cls: 'blade', rarity: 'starter', art: 'moon', desc: '每场战斗开始时获得2点护甲；战斗胜利后恢复9点生命。', mods: { armor: 2, postHeal: 9 } },
  r_fox_charm: { name: '白狐御守', cls: 'shrine', rarity: 'starter', art: 'fox', desc: '最大生命 +4；战斗胜利后恢复9点生命。', mods: { maxHp: 4, postHeal: 9 } },
  r_blood_pact: { name: '血契', cls: 'oni', rarity: 'starter', art: 'blood', desc: '战斗胜利后恢复10点生命，额外获得5灵玉。', mods: { gold: 5, postHeal: 10 } },
  r_star_map: { name: '星图', cls: 'onmyo', rarity: 'starter', art: 'star', desc: '每场战斗开始时获得1点护甲，最大生命 +2；战斗胜利后恢复8点生命。', mods: { armor: 1, maxHp: 2, postHeal: 8 } },
  r_wind_ring: { name: '疾风戒', cls: 'shinobi', rarity: 'starter', art: 'wind', desc: '战斗胜利后恢复9点生命，额外获得4灵玉。', mods: { gold: 4, postHeal: 9 } },
  r_iron_belt: { name: '铁腰带', rarity: 'common', art: 'belt', desc: '最大生命 +5，战斗胜利后恢复3点生命。', mods: { maxHp: 5, postHeal: 3 } },
  r_guard_seal: { name: '守护符', rarity: 'common', art: 'seal', desc: '每场战斗开始时获得3点护甲。', mods: { armor: 3 } },
  r_gold_idol: { name: '招财猫', rarity: 'common', art: 'cat', desc: '战斗胜利额外获得6灵玉。', mods: { gold: 6 } },
  r_phoenix: { name: '不死鸟之羽', rarity: 'rare', art: 'feather', desc: '击败精英后恢复5点生命，最大生命 +2。', mods: { eliteHeal: 5, maxHp: 2 } },
  r_war_banner: { name: '赤备战旗', rarity: 'rare', art: 'banner', desc: '战斗开始时获得1层【力量】。', mods: { startStr: 1 } },
  r_jade_pendant: { name: '翡翠玉佩', rarity: 'rare', art: 'jade', desc: '战斗开始时获得2层【敏捷】。', mods: { startDex: 2 } },
  r_herb_satchel: { name: '药草香囊', rarity: 'common', art: 'herb', desc: '战斗开始时获得2层【再生】。', mods: { startRegen: 2 } },
  r_thorn_mail: { name: '荆棘胴甲', rarity: 'rare', art: 'thorn', desc: '战斗开始时获得2层【荆棘】。', mods: { startThorns: 2 } },
  r_iron_plating: { name: '铁甲片', rarity: 'common', art: 'plate', desc: '战斗开始时获得2层【多层护甲】。', mods: { startPlating: 2 } },
  r_ritual_candle: { name: '不灭祭烛', rarity: 'epic', art: 'candle', desc: '战斗开始时获得1层【仪式】——每回合获得1点力量。', mods: { startRitual: 1 } },
  r_merchant_ring: { name: '商人指环', rarity: 'rare', art: 'ring', desc: '商店所有商品与删牌服务打 75 折。', mods: { shopDiscount: 0.25 } },
  r_potion_belt: { name: '药师腰带', rarity: 'rare', art: 'potion', desc: '药水栏上限 +1。', mods: { potionSlots: 1 } },
  r_extra_card: { name: '招福神签', rarity: 'rare', art: 'omikuji', desc: '战斗胜利后的卡牌奖励多 1 个选项。', mods: { rewardCardExtra: 1 } },
  r_mana_lens: { name: '法力透镜', rarity: 'epic', art: 'lens', desc: '每场战斗的第一个回合额外获得 1 点法力水晶。', mods: { startMana: 1 } },
  r_smoke_bomb: { name: '烟玉', rarity: 'common', art: 'smoke', desc: '最大生命 +3，战斗胜利额外获得3灵玉。', mods: { maxHp: 3, gold: 3 } },
  r_blood_hourglass: { name: '血沙漏', rarity: 'epic', art: 'hourglass', desc: '战斗胜利后恢复12点生命。', mods: { postHeal: 12 } },
  r_spirit_stone: { name: '魂石', rarity: 'rare', art: 'stone', desc: '战斗开始时获得1点护甲与1层【力量】。', mods: { armor: 1, startStr: 1 } },
  r_dragon_pearl: { name: '龙珠', rarity: 'epic', art: 'pearl', desc: '最大生命 +6，战斗开始时获得2层【力量】。', mods: { maxHp: 6, startStr: 2 } },
  r_crimson_lantern: { name: '绯红灯笼', rarity: 'common', art: 'lantern', desc: '最大生命 +8。', mods: { maxHp: 8 } },
  r_shrine_bell: { name: '神社古铃', rarity: 'common', art: 'bell', desc: '战斗胜利后恢复6点生命，额外获得4灵玉。', mods: { postHeal: 6, gold: 4 } },
  // ---- 11 位炉石英雄专属初始遗物（各自独立矢量美术）
  r_hs_horde: { name: '部落战旗', cls: 'warrior', rarity: 'starter', art: 'hs_horde', desc: '每场战斗开始时获得2点护甲；战斗胜利后恢复8点生命。', mods: { armor: 2, postHeal: 8 } },
  r_hs_light: { name: '圣光徽记', cls: 'paladin', rarity: 'starter', art: 'hs_light', desc: '每场战斗开始时获得1层【多层护甲】，最大生命 +2；战斗胜利后恢复8点生命。', mods: { startPlating: 1, maxHp: 2, postHeal: 8 } },
  r_hs_eye: { name: '圣言残页', cls: 'priest', rarity: 'starter', art: 'hs_eye', desc: '最大生命 +4；战斗胜利后恢复9点生命。', mods: { maxHp: 4, postHeal: 9 } },
  r_hs_frost: { name: '霜之哀伤碎片', cls: 'deathknight', rarity: 'starter', art: 'hs_frost', desc: '每场战斗开始时获得2层【多层护甲】；战斗胜利后恢复7点生命。', mods: { startPlating: 2, postHeal: 7 } },
  r_hs_skull: { name: '灵魂契约', cls: 'warlock', rarity: 'starter', art: 'hs_skull', desc: '战斗胜利后恢复10点生命，额外获得5灵玉。', mods: { gold: 5, postHeal: 10 } },
  r_hs_claw: { name: '恶魔之爪徽', cls: 'demonhunter', rarity: 'starter', art: 'hs_claw', desc: '战斗开始时获得1层【力量】，战斗胜利额外获得4灵玉。', mods: { startStr: 1, gold: 4, postHeal: 5 } },
  r_hs_flame: { name: '奥术余烬', cls: 'mage', rarity: 'starter', art: 'hs_flame', desc: '每场战斗开始时获得1点护甲，最大生命 +2；战斗胜利后恢复8点生命。', mods: { armor: 1, maxHp: 2, postHeal: 8 } },
  r_hs_totem: { name: '图腾之魂', cls: 'shaman', rarity: 'starter', art: 'hs_totem', desc: '战斗开始时获得1层【再生】；战斗胜利后恢复9点生命。', mods: { startRegen: 1, postHeal: 9 } },
  r_hs_dagger: { name: '淬毒匕首', cls: 'rogue', rarity: 'starter', art: 'hs_dagger', desc: '战斗开始时获得1层【敏捷】，战斗胜利额外获得4灵玉。', mods: { startDex: 1, gold: 4, postHeal: 5 } },
  r_hs_bow: { name: '荒野长弓', cls: 'hunter', rarity: 'starter', art: 'hs_bow', desc: '战斗开始时获得1层【力量】；战斗胜利后恢复9点生命。', mods: { startStr: 1, postHeal: 9 } },
  r_hs_leaf: { name: '自然之种', cls: 'druid', rarity: 'starter', art: 'hs_leaf', desc: '战斗开始时获得2层【再生】；战斗胜利后恢复7点生命。', mods: { startRegen: 2, postHeal: 7 } },
};
export const STARTER_RELIC = {
  blade: 'r_red_moon', shrine: 'r_fox_charm', oni: 'r_blood_pact', onmyo: 'r_star_map', shinobi: 'r_wind_ring',
  warrior: 'r_hs_horde', paladin: 'r_hs_light', priest: 'r_hs_eye', deathknight: 'r_hs_frost', warlock: 'r_hs_skull', demonhunter: 'r_hs_claw',
  mage: 'r_hs_flame', shaman: 'r_hs_totem', rogue: 'r_hs_dagger', hunter: 'r_hs_bow', druid: 'r_hs_leaf',
};

export const POTIONS = {
  heal: { name: '治愈药水', text: '为一个角色恢复8点生命。', target: 'anyCharacter', fx: [{ op: 'heal', v: 8, t: 'anyCharacter' }] },
  fire: { name: '烈焰药水', text: '对一个敌方随从造成4点伤害。', target: 'enemyMinion', fx: [{ op: 'damage', v: 4, t: 'enemyMinion' }] },
  draw: { name: '疾风药水', text: '抽2张牌。', target: null, fx: [{ op: 'draw', v: 2, t: 'self' }] },
  armor: { name: '铁壁药水', text: '获得6点护甲。', target: null, fx: [{ op: 'armor', v: 6, t: 'friendlyHero' }] },
};
const POTION_IDS = Object.keys(POTIONS);

export const EVENTS = [
  { id: 'e_spring', name: '灵泉', desc: '林间一眼灵泉，水面浮着淡淡的狐火。', options: [
    { label: '饮下泉水（恢复 8 点生命）', kind: 'heal', v: 8 },
    { label: '以泉洗炼（最大生命 +2）', kind: 'maxhp', v: 2 },
  ] },
  { id: 'e_gambler', name: '地下赌徒', desc: '“三十灵玉，换一件宝贝，敢不敢？”', options: [
    { label: '付 30 灵玉换一件遗物', kind: 'relic', cost: 30 },
    { label: '离开', kind: 'none' },
  ] },
  { id: 'e_monk', name: '云游老僧', desc: '“施主牌组太重，可愿舍去一张？”', options: [
    { label: '付 40 灵玉删去一张牌', kind: 'remove', cost: 40 },
    { label: '离开', kind: 'none' },
  ] },
  { id: 'e_shrine', name: '荒废神社', desc: '赛钱箱里还留着几枚旧钱。', options: [
    { label: '拾取香火钱（+25 灵玉）', kind: 'gold', v: 25 },
    { label: '祈祷（一张随机手牌升级）', kind: 'upgradeRandom' },
  ] },
  { id: 'e_potion', name: '药师小屋', desc: '架子上摆着几瓶没贴标签的药水。', options: [
    { label: '拿一瓶药水', kind: 'potion' },
    { label: '拿 15 灵玉', kind: 'gold', v: 15 },
  ] },
  { id: 'e_fox_tea', name: '狐狸茶屋', desc: '戴着狐面的老板娘端来一盏冒着金光的茶。', options: [
    { label: '饮茶（恢复 6 点生命）', kind: 'heal', v: 6 },
    { label: '付 25 灵玉求一道护身符（最大生命 +3）', kind: 'maxhp_cost', v: 3, cost: 25 },
  ] },
  { id: 'e_test', name: '古试炼场', desc: '残破的石碑上刻着：以血换力，以力破局。', options: [
    { label: '接受试炼（失去 4 点生命，获得 2 层力量）', kind: 'status', status: 'str', v: 2, costHp: 4 },
    { label: '离开', kind: 'none' },
  ] },
  { id: 'e_merchant', name: '行脚商', desc: '“灵玉不白花，宝贝管够。”', options: [
    { label: '付 35 灵玉换一件随机遗物', kind: 'relic', cost: 35 },
    { label: '付 18 灵玉换一瓶药水', kind: 'potion_cost', cost: 18 },
    { label: '离开', kind: 'none' },
  ] },
  { id: 'e_mirror', name: '心魔镜', desc: '镜中的你笑得意味深长：“有些东西，该放下了。”', options: [
    { label: '付 20 灵玉删去一张牌', kind: 'remove', cost: 20 },
    { label: '对镜自省（获得 1 层敏捷）', kind: 'status', status: 'dex', v: 1 },
  ] },
  { id: 'e_wolf', name: '白狼幼崽', desc: '一只受伤的白狼幼崽在雪地里呜咽，见你靠近却并不逃开。', options: [
    { label: '为它包扎（获得 1 层再生）', kind: 'status', status: 'regen', v: 1 },
    { label: '留下草药（最大生命 +2）', kind: 'maxhp', v: 2 },
  ] },
  { id: 'e_armory', name: '旧兵器库', desc: '尘封的架子上还挂着几件未锈透的兵刃。', options: [
    { label: '取走一件兵器（随机武器牌）', kind: 'card', rarity: 'weapon' },
    { label: '拆下铜钉换钱（+22 灵玉）', kind: 'gold', v: 22 },
  ] },
  { id: 'e_altar', name: '血之祭坛', desc: '祭坛上的烛火无风自动，低语着古老的交易。', options: [
    { label: '献上 12 点生命（获得 2 层荆棘）', kind: 'status', status: 'thorns', v: 2, costHp: 12 },
    { label: '投入 20 灵玉（获得 2 层多层护甲）', kind: 'status_cost', status: 'plating', v: 2, cost: 20 },
  ] },
  { id: 'e_story', name: '路边的旧斗笠', desc: '斗笠下压着一封没寄出的信，字迹被雨水晕开。', options: [
    { label: '把信收好（获得 1 张稀有牌）', kind: 'card', rarity: 'rare' },
    { label: '在信背面写下自己的名字（最大生命 +2）', kind: 'maxhp', v: 2 },
  ] },
  { id: 'room_shrine', name: '荒野神龛', desc: '一座被藤蔓缠绕的小神龛，石台上还留着未熄的香火。', options: [
    { label: '合掌祈愿（随机获得 2 层力量 / 敏捷 / 再生）', kind: 'blessing' },
    { label: '掸去香灰（恢复 8 点生命）', kind: 'heal', v: 8 },
  ] },
  { id: 'room_gamble', name: '地下赌坊', desc: '骰盅一开，众人屏息——这里只认灵玉。', options: [
    { label: '押 20 灵玉赌一把（赢则得 45 灵玉，输则空手）', kind: 'gamble', cost: 20 },
    { label: '不赌为赢（离开）', kind: 'none' },
  ] },
  { id: 'room_forge', name: '流浪铁匠', desc: '铁匠敲了敲炉台：“有灵玉，就有好活。”', options: [
    { label: '付 20 灵玉锻造一张牌（随机升级一张牌）', kind: 'upgrade_cost', cost: 20 },
    { label: '付 30 灵玉购买一件遗物', kind: 'relic', cost: 30 },
  ] },
];

function rngFrom(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const int = (rng, a, b) => a + Math.floor(rng() * (b - a + 1));

export function relicMods(run) {
  const m = {};
  for (const k of RELIC_MOD_KEYS) m[k] = 0;
  for (const id of run.relics) {
    const r = RELICS[id]; if (!r) continue;
    for (const k of RELIC_MOD_KEYS) m[k] += r.mods[k] || 0;
  }
  return m;
}
export function potionCap(run) { return Math.min(MAX_POTIONS_HARD, MAX_POTIONS + (relicMods(run).potionSlots || 0)); }

export function createRun({ heroId = 'blade', seed = 1 } = {}) {
  const run = {
    v: 5, seed: seed >>> 0, heroId, act: 0, current: null, floor: 0, hp: 30, maxHp: 30, gold: 99, path: [],
    deck: [], relics: [], potions: [], maps: [], pending: null, dead: false, won: false,
    uid: 1, picks: 0, battles: 0, elites: 0, removals: 0,
  };
  for (const id of STARTER_DECKS[heroId] || STARTER_DECKS.blade) run.deck.push({ uid: run.uid++, cardId: id, upgraded: false });
  run.relics.push(STARTER_RELIC[heroId] || 'r_red_moon');
  const mods = relicMods(run);
  run.maxHp = 30 + mods.maxHp;
  run.hp = run.maxHp;
  run.maps.push(generateActMap(run.seed, 0));
  run.rngSeed = (run.seed ^ 0x51f15e) >>> 0;
  return run;
}

export function getMap(run) { return run.maps[run.act]; }
export function getNode(run, id) { return getMap(run).nodes[id]; }

export function availableNodes(run) {
  const map = getMap(run);
  if (run.current == null) return map.start.slice();
  return getNode(run, run.current).next.slice();
}

function runRng(run) {
  const r = rngFrom(run.rngSeed);
  // 取 4 次推进种子，保持可复现
  let s = run.rngSeed;
  for (let i = 0; i < 4; i++) s = r();
  run.rngSeed = ((run.rngSeed + 0x9e3779b9) >>> 0) || 1;
  return (n) => Math.floor(r() * n);
}

function enemyHeroFor(run, node) {
  if (node.type === 'boss') return ACT_BOSSES[run.act].heroId;
  const heroes = ['blade', 'shrine', 'oni', 'onmyo', 'shinobi'];
  const i = (run.seed + node.id * 31 + run.act * 7 + (node.type === 'elite' ? 3 : 0)) % heroes.length;
  return heroes[i];
}

// 各职业初始牌组的基准强度：用于把“玩家牌组强度”校准成跨职业可比的成长分，
// 避免某些职业卡面评分虚高/偏低导致敌人难度失衡（自对弈校准）。
const STARTER_POWERS = {};
for (const h of Object.keys(STARTER_DECKS)) {
  STARTER_POWERS[h] = deckStrengthOf(h, STARTER_DECKS[h].map((id) => ({ cardId: id, upgraded: false })));
}
export function calibratedDeckPower(run) {
  const raw = deckStrengthOf(run.heroId, run.deck.map((c) => ({ cardId: c.cardId, upgraded: c.upgraded })));
  const base = STARTER_POWERS[run.heroId] || 90;
  return 95 + Math.max(-10, raw - base) * 0.35;
}

// 自对弈校准出的职业难度系数：鬼族牌组实际战力高于评分，作为敌人时下调；阴阳师牌组低于评分，上调。
const CLASS_ENEMY_SCALE = { blade: 1.0, shrine: 0.94, oni: 0.76, onmyo: 1.05, shinobi: 1.0 };

// 敌人牌组：先用 AI 评估玩家当前牌组强度（按职业基准校准的成长分），再生成一套略弱于玩家、且每场不同的构筑
function enemyDeckFor(run, heroId, node, enemyMaxHp) {
  const seed = run.seed + run.act * 101 + node.id * 7 + 1;
  const raw = deckStrengthOf(run.heroId, run.deck.map((c) => ({ cardId: c.cardId, upgraded: c.upgraded })));
  const growth = Math.max(-10, raw - (STARTER_POWERS[run.heroId] || 90));
  const calPower = 95 + growth * 0.35;
  const enemyBase = (STARTER_POWERS[heroId] || 90) * (CLASS_ENEMY_SCALE[heroId] || 1);
  const factor = node.type === 'elite' ? 0.55 : node.type === 'boss' ? 0.62 : 0.44 - run.act * 0.02;
  const rawTarget = enemyBase * factor + Math.min(14, growth * 0.2) + (node.type === 'elite' ? 1 : node.type === 'boss' ? 2 : 0);
  // 硬上限：无论敌人职业基准多高，精英/Boss/普通敌人的实际目标强度都不超过玩家校准强度的 66% / 74% / 53%
  const cap = node.type === 'elite' ? 0.66 : node.type === 'boss' ? 0.74 : 0.53;
  const target = Math.max(6, Math.min(rawTarget, calPower * cap));
  const size = node.type === 'monster' ? 20 : node.type === 'elite' ? 22 : 24;
  return buildAdaptiveDeck(heroId, seed, target, size);
}
function enemyHpFor(run, node) {
  if (node.type === 'elite') return 15 + run.act * 3;
  if (node.type === 'boss') return 21 + run.act * 4;
  return 10 + run.act * 2;
}

// 进入一个节点：设置 run.pending，由界面/调用方继续（战斗/事件/商店/营火/宝箱）
export function enterNode(run, nodeId) {
  if (run.pending || run.dead || run.won) return { error: 'busy' };
  const map = getMap(run);
  if (!availableNodes(run).includes(nodeId)) return { error: 'not adjacent' };
  const node = map.nodes[nodeId];
  run.current = nodeId;
  if (!Array.isArray(run.path)) run.path = [];
  run.path.push(nodeId);
  run.floor = Math.max(run.floor, node.row + 1);
  if (node.type === 'monster' || node.type === 'elite' || node.type === 'boss') {
    const heroId = enemyHeroFor(run, node);
    const enemyMaxHp = enemyHpFor(run, node);
    const enemyDeck = enemyDeckFor(run, heroId, node, enemyMaxHp);
    run.pending = { type: 'battle', nodeId, nodeType: node.type, enemyHeroId: heroId, enemyDeck, enemyMaxHp };
    return { type: 'battle' };
  }
  const rng = rngFrom(run.rngSeed ^ (nodeId * 2654435761)); run.rngSeed = ((run.rngSeed + 0x9e3779b9) >>> 0) || 1;
  if (node.type === 'rest') {
    run.pending = { type: 'rest', nodeId };
    return { type: 'rest' };
  }
  if (node.type === 'forge') {
    run.pending = { type: 'rest', nodeId, forge: true };
    return { type: 'rest' };
  }
  if (node.type === 'shop') {
    const owned = new Set(run.relics);
    const space = Math.max(0, potionCap(run) - run.potions.length);
    const mods = relicMods(run);
    const disc = 1 - Math.min(0.5, mods.shopDiscount || 0);
    run.pending = { type: 'shop', nodeId, removed: false, cards: genCardReward(run, 5, rng), relics: genRelics(run, 2, rng), potions: genPotions(run, Math.min(2, space), rng), prices: null };
    const shop = run.pending;
    shop.cards = shop.cards.map((c) => ({ ...c, price: Math.round((45 + V5_CARDS[c.cardId].cost * 10) * disc), sold: false }));
    shop.relics = shop.relics.map((id) => ({ id, price: Math.round((130 + rng() * 50) * disc), sold: false }));
    shop.potions = shop.potions.map((id) => ({ id, price: Math.round((45 + rng() * 15) * disc), sold: false }));
    shop.removePrice = Math.round(75 * disc);
    return { type: 'shop' };
  }
  if (node.type === 'treasure') {
    const gold = int(rng, 28, 48) + run.act * 6;
    const relic = genRelics(run, 1, rng)[0] || null;
    run.pending = { type: 'treasure', nodeId, gold, relic };
    return { type: 'treasure' };
  }
  if (node.type === 'event') {
    const ev = pick(rng, EVENTS.filter((e) => !e.id.startsWith('room_')));
    run.pending = { type: 'event', nodeId, eventId: ev.id, resolved: false };
    return { type: 'event' };
  }
  if (node.type === 'shrine') {
    run.pending = { type: 'event', nodeId, eventId: 'room_shrine', resolved: false, room: 'shrine' };
    return { type: 'event' };
  }
  if (node.type === 'gamble') {
    run.pending = { type: 'event', nodeId, eventId: 'room_gamble', resolved: false, room: 'gamble' };
    return { type: 'event' };
  }
  run.pending = null;
  return { type: node.type };
}

// ---------------------------------------------------------------- 奖励生成
export function genCardReward(run, count = 3, rng = null, opts = {}) {
  const r = rng || rngFrom((run.rngSeed = ((run.rngSeed + 0x9e3779b9) >>> 0) || 1));
  const pool = poolFor(run.heroId).filter((id) => V5_CARDS[id] && !V5_CARDS[id].token);
  const out = []; const used = new Set();
  let guard = 0;
  while (out.length < count && guard++ < 100) {
    const id = pick(r, pool);
    if (used.has(id)) continue;
    used.add(id);
    out.push({ cardId: id, upgraded: !!(opts.upgradedChance && r() < opts.upgradedChance) });
  }
  return out;
}
export function genRelics(run, count, rng) {
  const owned = new Set(run.relics);
  const pool = Object.keys(RELICS).filter((id) => !owned.has(id) && (!RELICS[id].cls || RELICS[id].cls === run.heroId));
  const out = [];
  for (let i = 0; i < count && pool.length; i++) { const j = Math.floor(rng() * pool.length); out.push(pool.splice(j, 1)[0]); }
  return out;
}
export function genPotions(run, count, rng) {
  const out = [];
  const cap = potionCap(run);
  for (let i = 0; i < count && run.potions.length + out.length < cap; i++) out.push(POTION_IDS[Math.floor(rng() * POTION_IDS.length)]);
  return out;
}

// ---------------------------------------------------------------- 战斗
export function startBattle(run) {
  if (!run.pending || run.pending.type !== 'battle') return null;
  const pend = run.pending;
  const mods = relicMods(run);
  run.battles += 1;
  const myPassive = { ...(HEROES[run.heroId]?.passive?.status || {}) };
  for (const [k, v] of Object.entries({ str: mods.startStr, dex: mods.startDex, regen: mods.startRegen, thorns: mods.startThorns, plating: mods.startPlating, ritual: mods.startRitual })) if (v) myPassive[k] = (myPassive[k] || 0) + v;
  const enemyPassive = { ...(HEROES[pend.enemyHeroId]?.passive?.status || {}) };
  for (const k of Object.keys(enemyPassive)) enemyPassive[k] = Math.max(1, Math.floor(enemyPassive[k] * 0.6));
  for (const [k, v] of Object.entries(run.statuses || {})) if (v) myPassive[k] = (myPassive[k] || 0) + v;
  const nodeType = pend.nodeType;
  const state = createBattle({
    heroId: run.heroId, enemyHeroId: pend.enemyHeroId, seed: (run.seed + run.battles * 977 + run.act * 31) >>> 0,
    playerDeck: run.deck.map((c) => ({ cardId: c.cardId, upgraded: c.upgraded })), enemyDeck: pend.enemyDeck,
    playerHp: run.hp, playerMaxHp: run.maxHp, enemyHp: pend.enemyMaxHp, enemyMaxHp: pend.enemyMaxHp,
    playerArmor: mods.armor, boardTheme: (run.seed + run.act * 17 + run.battles * 5) >>> 0, startHandBonus: 1,
  });
  // 开局被动 / 遗物 / 事件状态在首回合抽牌之后附加，避免开场直接结算再生影响跨战斗生命值
  for (const [k, v] of Object.entries(myPassive)) if (v) state.players.player.status[k] = (state.players.player.status[k] || 0) + v;
  for (const [k, v] of Object.entries(enemyPassive)) if (v) state.players.enemy.status[k] = (state.players.enemy.status[k] || 0) + v;
  if (mods.startMana) state.players.player.mana = Math.min(10, state.players.player.mana + mods.startMana);
  state.runRef = { heroId: run.heroId, enemyHeroId: pend.enemyHeroId, enemyName: nodeType === 'boss' ? ACT_BOSSES[run.act].name : (HEROES[pend.enemyHeroId]?.short || '对手'), nodeType };
  return state;
}

export function syncBattleHp(run, state) {
  run.hp = Math.max(0, Math.min(run.maxHp, state.players.player.hp));
}

// 战斗结束：写回生命，生成奖励；返回奖励面板数据
export function finishBattle(run, state) {
  const pend = run.pending;
  if (!pend || pend.type !== 'battle') return null;
  syncBattleHp(run, state);
  if (state.winner !== 'player') {
    run.dead = true; run.pending = null;
    return { won: false };
  }
  const rng = rngFrom((run.rngSeed = ((run.rngSeed + 0x9e3779b9) >>> 0) || 1));
  const mods = relicMods(run);
  const isElite = pend.nodeType === 'elite', isBoss = pend.nodeType === 'boss';
  const gold = (isBoss ? int(rng, 90, 110) : isElite ? int(rng, 26, 40) : int(rng, 10, 20)) + run.act * 2 + mods.gold;
  run.gold += gold;
  if (mods.postHeal) run.hp = Math.min(run.maxHp, run.hp + mods.postHeal); // 起始遗物：战后休整回复（类杀戮尖塔“燃烧之血”）
  if (isElite) { run.elites += 1; if (mods.eliteHeal) run.hp = Math.min(run.maxHp, run.hp + mods.eliteHeal); }
  const cards = genCardReward(run, 3 + (mods.rewardCardExtra || 0), rng, { upgradedChance: isElite ? 0.35 : 0 });
  const potion = rng() < 0.32 ? genPotions(run, 1, rng)[0] || null : null;
  const relic = isElite ? (genRelics(run, 1, rng)[0] || null) : null;
  run.pending = { type: 'reward', nodeId: pend.nodeId, nodeType: pend.nodeType, gold, cards, potion, relic, picked: false, isBoss };
  return { won: true, gold, cards, potion, relic };
}

// 奖励三选一（cardId 为 null 表示跳过）
export function claimCardReward(run, cardId) {
  const pend = run.pending;
  if (!pend || pend.type !== 'reward' || pend.picked) return false;
  if (cardId) {
    const c = pend.cards.find((x) => x.cardId === cardId);
    if (!c) return false;
    addCardToDeck(run, c.cardId, c.upgraded);
    run.picks += 1;
  }
  if (pend.potion && run.potions.length < potionCap(run)) run.potions.push(pend.potion);
  if (pend.relic && !run.relics.includes(pend.relic)) {
    run.relics.push(pend.relic);
    const m = RELICS[pend.relic]?.mods?.maxHp || 0;
    if (m) { run.maxHp += m; run.hp = Math.min(run.maxHp, run.hp + m); }
  }
  pend.picked = true;
  return true;
}

export function addCardToDeck(run, cardId, upgraded = false) {
  if (!V5_CARDS[cardId] && !V5_CARDS[cardId + '+']) return null;
  const inst = { uid: run.uid++, cardId, upgraded: !!upgraded };
  run.deck.push(inst);
  return inst;
}
export function removeCardFromDeck(run, uid) {
  const i = run.deck.findIndex((c) => c.uid === uid);
  if (i < 0 || run.deck.length <= 1) return false;
  run.deck.splice(i, 1); return true;
}

// ---------------------------------------------------------------- 宝箱
export function openTreasure(run) {
  const pend = run.pending;
  if (!pend || pend.type !== 'treasure' || pend.opened) return false;
  run.gold += pend.gold || 0;
  if (pend.relic && !run.relics.includes(pend.relic)) {
    run.relics.push(pend.relic);
    const m = RELICS[pend.relic]?.mods?.maxHp || 0;
    if (m) { run.maxHp += m; run.hp = Math.min(run.maxHp, run.hp + m); }
  }
  pend.opened = true;
  return true;
}

// ---------------------------------------------------------------- 营火
export function restHeal(run) {
  if (!run.pending || run.pending.type !== 'rest' || run.pending.done) return false;
  run.hp = Math.min(run.maxHp, run.hp + Math.ceil(run.maxHp * 0.35));
  run.pending.done = true; return true;
}
export function restUpgrade(run, cardUid) {
  if (!run.pending || run.pending.type !== 'rest' || run.pending.done) return false;
  const c = run.deck.find((x) => x.uid === cardUid);
  if (!c || c.upgraded) return false;
  if (!V5_CARDS[c.cardId + '+']) return false;
  c.upgraded = true; run.pending.done = true; return true;
}

/** 锻造坊专属：花 35 灵玉向流浪铁匠买一件遗物（每个锻造坊一次） */
export function restForgeRelic(run) {
  const pend = run.pending;
  if (!pend || pend.type !== 'rest' || !pend.forge || pend.forgeBought) return false;
  const cost = 35;
  if (run.gold < cost) return false;
  const rng = rngFrom(run.seed + run.act * 97 + run.floor * 13 + 7);
  const r = genRelics(run, 1, rng)[0];
  if (!r) return false;
  run.gold -= cost;
  run.relics.push(r);
  const m = RELICS[r].mods;
  if (m.maxHp) { run.maxHp += m.maxHp; run.hp = Math.min(run.maxHp, run.hp + m.maxHp); }
  pend.forgeBought = true;
  return r;
}

// ---------------------------------------------------------------- 事件
export function resolveEvent(run, optionIndex, payload = {}) {
  const pend = run.pending;
  if (!pend || pend.type !== 'event' || pend.resolved) return false;
  const ev = EVENTS.find((e) => e.id === pend.eventId);
  const opt = ev && ev.options[optionIndex];
  if (!opt) return false;
  const rng = rngFrom((run.rngSeed = ((run.rngSeed + 0x9e3779b9) >>> 0) || 1));
  switch (opt.kind) {
    case 'heal': run.hp = Math.min(run.maxHp, run.hp + (opt.v || 0)); break;
    case 'maxhp': run.maxHp += opt.v || 0; run.hp += opt.v || 0; break;
    case 'maxhp_cost': {
      if (run.gold < (opt.cost || 0)) return false;
      run.gold -= opt.cost; run.maxHp += opt.v || 0; run.hp += opt.v || 0; break;
    }
    case 'gold': run.gold += opt.v || 0; break;
    case 'relic': {
      if (run.gold < (opt.cost || 0)) return false;
      const r = genRelics(run, 1, rng)[0]; if (!r) return false;
      run.gold -= opt.cost || 0; run.relics.push(r);
      if (RELICS[r].mods.maxHp) { run.maxHp += RELICS[r].mods.maxHp; run.hp = Math.min(run.maxHp, run.hp + RELICS[r].mods.maxHp); }
      break;
    }
    case 'remove': {
      if (run.gold < (opt.cost || 0) || !payload.cardUid) return false;
      if (!removeCardFromDeck(run, payload.cardUid)) return false;
      run.gold -= opt.cost || 0; run.removals += 1; break;
    }
    case 'upgradeRandom': {
      const cands = run.deck.filter((c) => !c.upgraded && V5_CARDS[c.cardId + '+']);
      if (cands.length) pick(rng, cands).upgraded = true;
      break;
    }
    case 'upgrade_cost': {
      if (run.gold < (opt.cost || 0)) return false;
      const cands = run.deck.filter((c) => !c.upgraded && V5_CARDS[c.cardId + '+']);
      if (!cands.length) return false;
      pick(rng, cands).upgraded = true; run.gold -= opt.cost; break;
    }
    case 'potion': {
      const p = pick(rng, POTION_IDS);
      if (run.potions.length < potionCap(run)) run.potions.push(p);
      else run.gold += 10;
      break;
    }
    case 'potion_cost': {
      if (run.gold < (opt.cost || 0) || run.potions.length >= potionCap(run)) return false;
      run.gold -= opt.cost; run.potions.push(pick(rng, POTION_IDS)); break;
    }
    case 'status': {
      if (opt.costHp) run.hp = Math.max(1, run.hp - opt.costHp);
      run.events = run.events || {};
      run.statuses = run.statuses || {};
      run.statuses[opt.status] = (run.statuses[opt.status] || 0) + (opt.v || 0);
      break;
    }
    case 'status_cost': {
      if (run.gold < (opt.cost || 0)) return false;
      run.gold -= opt.cost; run.statuses = run.statuses || {};
      run.statuses[opt.status] = (run.statuses[opt.status] || 0) + (opt.v || 0); break;
    }
    case 'blessing': {
      const s = pick(rng, ['str', 'dex', 'regen']);
      run.statuses = run.statuses || {};
      run.statuses[s] = (run.statuses[s] || 0) + 2; break;
    }
    case 'gamble': {
      if (run.gold < (opt.cost || 0)) return false;
      run.gold -= opt.cost;
      if (rng() < 0.48) run.gold += 45;
      break;
    }
    case 'card': {
      const pool = poolFor(run.heroId).filter((id) => {
        const c = V5_CARDS[id]; if (!c) return false;
        if (opt.rarity === 'weapon') return c.type === 'weapon' && !c.token;
        return c.rarity === opt.rarity && !c.token;
      });
      const id = pool.length ? pick(rng, pool) : pick(rng, poolFor(run.heroId));
      if (id) addCardToDeck(run, id, false);
      break;
    }
    default: break;
  }
  pend.resolved = true;
  return true;
}

// ---------------------------------------------------------------- 商店
export function shopBuyCard(run, index) {
  const s = run.pending; if (!s || s.type !== 'shop') return false;
  const it = s.cards[index]; if (!it || it.sold || run.gold < it.price) return false;
  run.gold -= it.price; it.sold = true; addCardToDeck(run, it.cardId, it.upgraded); run.picks += 1; return true;
}
export function shopBuyRelic(run, index) {
  const s = run.pending; if (!s || s.type !== 'shop') return false;
  const it = s.relics[index]; if (!it || it.sold || run.gold < it.price) return false;
  run.gold -= it.price; it.sold = true; run.relics.push(it.id);
  const m = RELICS[it.id]?.mods?.maxHp || 0; if (m) { run.maxHp += m; run.hp += m; }
  return true;
}
export function shopBuyPotion(run, index) {
  const s = run.pending; if (!s || s.type !== 'shop') return false;
  const it = s.potions[index]; if (!it || it.sold || run.gold < it.price || run.potions.length >= potionCap(run)) return false;
  run.gold -= it.price; it.sold = true; run.potions.push(it.id); return true;
}
export function shopRemoveCard(run, cardUid) {
  const s = run.pending; if (!s || s.type !== 'shop' || s.removed || run.gold < s.removePrice) return false;
  if (!removeCardFromDeck(run, cardUid)) return false;
  run.gold -= s.removePrice; s.removed = true; run.removals += 1; return true;
}

// ---------------------------------------------------------------- 药水（战斗内使用）
export function usePotion(run, state, index, target = null) {
  const id = run.potions[index]; if (!id || !POTIONS[id] || !state || state.winner) return false;
  const p = POTIONS[id];
  if (p.target && !targetsFor(state, state.active, p.target).some((t) => t.side === target?.side && t.uid === target?.uid && t.type === target?.type)) return false;
  run.potions.splice(index, 1);
  applyEffects(state, state.active, p.fx, target, state.events || null);
  return true;
}

// ---------------------------------------------------------------- 节点收尾 / 换幕
export function completeNode(run) {
  const pend = run.pending;
  if (!pend) return { act: run.act };
  if (pend.type === 'battle') return { error: 'battle pending' };
  if (pend.type === 'reward' && !pend.picked) claimCardReward(run, null);
  const wasBoss = pend.isBoss || pend.nodeType === 'boss' || (pend.type !== 'reward' && pend.nodeId != null && getNode(run, pend.nodeId).type === 'boss');
  run.pending = null;
  if (wasBoss) {
    if (run.act + 1 >= ACT_COUNT) { run.won = true; return { won: true }; }
    run.act += 1; run.current = null; run.floorsCleared = (run.floorsCleared || 0) + 1;
    run.maps.push(generateActMap(run.seed, run.act));
    run.hp = run.maxHp; // 与杀戮尖塔一致：进入新一幕时生命完全恢复
    return { act: run.act };
  }
  return { act: run.act };
}