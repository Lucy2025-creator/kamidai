// KAMIDAI v5 · 炉石式对局 —— 卡池定义（纯数据 + 自动描述）
// 设计口径：费用 1–10、英雄 30 血、单排 7 随从位、手牌上限 10；
// 关键词完全按炉石：嘲讽 / 冲锋 / 突袭 / 风怒 / 圣盾 / 吸血 / 剧毒 / 潜行；另含冻结与战吼/亡语。
import HS_LADDER_DATA from './hs-ladder-data.js';
import HS_FULL_DATA from './hs-full-data.js';
import HS_INDEX from './hs-card-index.js';
const { HS_FULL, HS_TOKENS } = HS_FULL_DATA;
const { HS_CARDS, HS_STARTERS, HS_LADDER_META } = HS_LADDER_DATA;
const { CARD_RUNES, SPECIAL_CARD_IDS, ZILLIAX_MODULES, STANDARD_SETS, SET_NAMES, HERO_CLASS_DEFAULT } = HS_INDEX;
export { HS_LADDER_META, HS_CARDS, CARD_RUNES, SPECIAL_CARD_IDS, ZILLIAX_MODULES, STANDARD_SETS, SET_NAMES, HERO_CLASS_DEFAULT };

/** 死亡骑士卡牌符文消耗：{blood, frost, unholy} 或 null */
export function runeCostOf(cardOrId) {
  const id = typeof cardOrId === 'string' ? cardOrId : (cardOrId && (cardOrId.cardId || cardOrId.id));
  const base = String(id || '').replace(/\+$/, '');
  return CARD_RUNES[base] || null;
}
/** 牌组符文需求：按炉石规则取所有卡牌符文消耗的逐项最大值（3 个符文槽内自由分配，而不是把每张牌的符文相加） */
export function deckRuneTotals(cards) {
  const totals = { blood: 0, frost: 0, unholy: 0 };
  for (const raw of cards || []) {
    const id = String(typeof raw === 'string' ? raw : raw.cardId || '').replace(/\+$/, '');
    const r = CARD_RUNES[id]; if (!r) continue;
    totals.blood = Math.max(totals.blood, r.blood || 0);
    totals.frost = Math.max(totals.frost, r.frost || 0);
    totals.unholy = Math.max(totals.unholy, r.unholy || 0);
  }
  return totals;
}
/** 卡牌所属扩展包代码 / 中文名 / 是否属于当前标准环境 */
export function cardSetOf(card) { return (card && (card.set || '')) || ''; }
export function setNameOf(setCode) { return SET_NAMES[setCode] || setCode || '未知'; }
export function isStandardCard(card) { return !!(card && STANDARD_SETS.includes(card.set || '')); }

export const KW_NAME = {
  taunt: '嘲讽', charge: '冲锋', rush: '突袭', windfury: '风怒', divineShield: '圣盾',
  lifesteal: '吸血', poisonous: '剧毒', stealth: '潜行',
  spellDamage: '法术伤害', reborn: '复生', elusive: '扰魔', immune: '免疫', cantAttack: '无法攻击',
  battlecry: '战吼', deathrattle: '亡语', freeze: '冻结', combo: '连击', overload: '过载',
  magnetic: '磁力', tradeable: '可交易', echo: '回响', twinspell: '双生法术',
};
export const KW_ORDER = ['taunt', 'charge', 'rush', 'windfury', 'divineShield', 'lifesteal', 'poisonous', 'stealth', 'spellDamage', 'reborn', 'elusive', 'immune', 'cantAttack'];
export const KW_DESC = {
  taunt: '嘲讽：敌方必须优先攻击该随从。',
  charge: '冲锋：入场当回合即可攻击随从或英雄。',
  rush: '突袭：入场当回合即可攻击随从，但不能攻击英雄。',
  windfury: '风怒：每回合可以攻击两次。',
  megaWindfury: '超级风怒：每回合可以攻击四次。',
  divineShield: '圣盾：抵消下一次受到的伤害。',
  lifesteal: '吸血：造成伤害时为你的英雄恢复等量生命。',
  poisonous: '剧毒：造成伤害后消灭受到伤害的随从。',
  stealth: '潜行：无法被攻击或成为法术目标，主动攻击后显形。',
  spellDamage: '法术伤害：你的法术牌造成的伤害提高（+数值）。',
  reborn: '复生：第一次死亡后以 1 点生命复活（失去所有附加效果）。',
  elusive: '扰魔：无法成为对手法术或英雄技能的目标。',
  immune: '免疫：不会受到伤害。',
  cantAttack: '无法攻击：该随从不能进行攻击。',
  magnetic: '磁力：可与其他机械合体，或作为随从单独打出。',
  tradeable: '可交易：消耗 1 点法力值，将这张牌洗回牌库并抽一张牌。',
  echo: '回响：本回合中每打出一张回响牌，都会在手中生成一张它的复制。',
  twinspell: '双生法术：施放后会将一张复制置入你的手牌。',
  battlecry: '战吼：从手牌打出该随从时触发。',
  deathrattle: '亡语：该随从死亡时触发。',
  freeze: '冻结：被冻结的角色跳过下一次攻击。',
  combo: '连击：本回合已经打出过另一张牌时触发额外效果。',
  overload: '过载：本回合使用后，下回合锁住等量法力水晶。',
  // ---- 文本关键词（按官方规则解释；用于悬浮/长按说明）
  discover: '发现：从三张符合条件的不同卡牌中选择一张，置入你的手牌。',
  imbue: '灌注：首次灌注会获得本职业的灌注英雄技能；之后每次灌注都会让该技能中的全部数值提升。',
  rewind: '回溯：打出并看到随机结果后，可以选择保留当前结果，或回溯时间重新结算一次。',
  joust: '揭示：双方各揭示牌库顶的一张随从牌，比较法力值消耗；你的更大时触发后续加成。',
  forge: '锻造：支付 2 点法力值，将这张牌锻造成强化版本（保持在手牌中）。',
  manathirst: '法力渴求：当你的法力水晶达到指定数量时，获得额外效果。',
  finale: '压轴：当这张牌消耗掉你剩余的全部法力值时，获得额外效果。',
  quickdraw: '快枪：如果这张牌是在本回合抽到的，则获得额外效果。',
  infuse: '注能：此牌在你手中时，每有一个友方随从死亡就积累进度，达到要求后升级。',
  miniaturize: '微缩：打出后获取一张该牌法力值消耗为 (1) 的 1/1 复制。',
  excavate: '发掘：挖出一件宝藏，稀有度随发掘次数提升，达到传说后重置。',
  tourist: '游客：构筑时可以把该职业的资料片卡牌加入你的套牌。',
  starship: '星舰：星舰会继承此前死亡的星舰组件的属性与效果，点击即可发射。',
  fabled: '奇闻：构筑时自动把额外的传说卡牌加入你的套牌（占用套牌卡位）。',
  spellburst: '法术迸发：你施放法术后的第一次触发效果。',
  overheal: '过量治疗：治疗量超过受伤量时触发。',
  kindred: '延系：如果上个回合你打出过相同随从类型或法术派系的牌，则获得加成。',
  prepare: '预备：消耗剩余法力值使本牌费用降低等量点数再减 1，本回合被锁定。',
  darkGift: '黑暗之赐：发现随从时，每个选项都会附带一项额外的强化效果。',
  dormant: '休眠：休眠期间无法被攻击、指定或影响，满足条件后唤醒。',
  titan: '泰坦：泰坦拥有三个技能，登场后每回合使用一个，全部用完才能攻击。',
};
export const COMBO_NAME = '连击';
export const OVERLOAD_NAME = '过载';

// 可被玩家选择的合法目标类型（其余目标类型由效果自动结算）
export const CHOSEN_TARGETS = new Set([
  'enemyMinion', 'friendlyMinion', 'anyMinion', 'anyCharacter', 'friendlyCharacter', 'enemyCharacter',
]);

const TARGET_NAME = {
  self: '自身',
  enemyHero: '敌方英雄', friendlyHero: '你的英雄',
  enemyMinion: '一个敌方随从', friendlyMinion: '一个友方随从', anyMinion: '一个随从',
  anyCharacter: '一个角色', friendlyCharacter: '一个友方角色', enemyCharacter: '一个敌方角色',
  randomEnemyMinion: '一个随机敌方随从', randomFriendlyMinion: '一个随机友方随从',
  randomEnemyCharacter: '一个随机敌方角色', randomFriendlyCharacter: '一个随机友方角色',
  allEnemyMinions: '所有敌方随从', allFriendlyMinions: '所有友方随从', allMinions: '所有随从',
  allEnemyCharacters: '所有敌方角色', allFriendlyCharacters: '所有友方角色', allCharacters: '所有角色',
  otherFriendlyMinions: '所有其他友方随从', otherMinions: '所有其他随从',
};

const op = (o, v, t, x) => ({ op: o, v, t, ...(x || {}) });
const bc = (...e) => e.map((x) => ({ trigger: 'battlecry', ...x }));
const dr = (...e) => e.map((x) => ({ trigger: 'deathrattle', ...x }));
const sp = (...e) => e.map((x) => ({ trigger: 'spell', ...x }));

const X = {}; // card index, filled by defs
// 实时天梯牌表译制的炉石卡牌（随 v5.3 打包，归属 11 位炉石英雄 / 中立）
for (const [id, c] of Object.entries(HS_CARDS)) { if (!X[id]) X[id] = { ...c, id }; }
// v5.6 全量炉石卡牌（7543 张可收集 + 900 张衍生物，全部带可执行效果）
for (const [id, c] of Object.entries(HS_FULL)) { X[id] = { ...c, id }; }
for (const [id, c] of Object.entries(HS_TOKENS)) { if (!X[id]) X[id] = { ...c, id, token: true, cls: 'token' }; }
function add(cls, c) { c.cls = cls; c.id = c.id; X[c.id] = c; return c; }
const extra = (o) => ({ combo: o.combo || [], overload: o.overload || 0, spellPower: o.spellPower || 0, art: o.art || null, ...(o.diesAtEnd ? { diesAtEnd: true } : {}) });
const mn = (cls, id, name, cost, atk, hp, o = {}) => add(cls, { id, name, cost, atk, hp, type: 'minion', kw: o.kw || [], effects: o.fx || [], rarity: o.r || 'common', token: !!o.token, ...extra(o) });
const sl = (cls, id, name, cost, o = {}) => add(cls, { id, name, cost, type: 'spell', effects: o.fx || [], rarity: o.r || 'common', token: !!o.token, ...extra(o) });
const wp = (cls, id, name, cost, atk, dur, o = {}) => add(cls, { id, name, cost, type: 'weapon', atk, dur, effects: o.fx || [], rarity: o.r || 'common', token: !!o.token, ...extra(o) });
const st = (status, v, t, x) => op('status', v, t, { status, ...(x || {}) });

// ---------------------------------------------------------------- 衍生物 / 基础牌
sl('token', 'coin', '幸运币', 0, { fx: sp(op('mana', 1, 'self')), token: true });
sl('token', 'token_dagger', '匕首', 0, { fx: [], token: true }); // placeholder replaced below by weapon def
delete X.token_dagger;
wp('token', 'token_dagger', '匕首', 0, 1, 2, { token: true });
mn('token', 't_paper', '纸式神', 0, 1, 1, { token: true });
mn('token', 't_fox', '狐灵', 0, 1, 1, { token: true, r: 'common' });
mn('token', 't_grunt', '恶鬼', 0, 2, 2, { token: true });
mn('token', 't_samurai', '武士', 0, 2, 2, { token: true, kw: ['rush'] });
mn('token', 't_mirror', '镜像', 0, 0, 2, { token: true, kw: ['taunt'] });
mn('token', 't_shadow', '影分身', 0, 1, 1, { token: true, kw: ['stealth'] });
// 炉石英雄技能衍生物
mn('token', 'token_recruit', '白银新兵', 0, 1, 1, { token: true });
mn('token', 'token_ghoul', '食尸鬼', 0, 1, 1, { token: true, kw: ['charge'], diesAtEnd: true });
mn('token', 'token_totem', '石爪图腾', 0, 0, 2, { token: true, kw: ['taunt'] });

// ---------------------------------------------------------------- 中立（30）
mn('neutral', 'n_foxcub', '稻荷小狐', 1, 1, 2);
mn('neutral', 'n_paper', '纸式神', 1, 1, 1, { fx: bc(op('draw', 1, 'self')) });
mn('neutral', 'n_torii', '鸟居守卫', 2, 2, 3, { kw: ['taunt'] });
mn('neutral', 'n_drum', '太鼓手', 2, 2, 2, { fx: bc(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 1 } })) });
mn('neutral', 'n_lantern', '石灯笼', 3, 3, 4, { kw: ['taunt'] });
mn('neutral', 'n_tengu', '鸦天狗', 3, 3, 2, { kw: ['rush'] });
mn('neutral', 'n_wolf', '山狼', 2, 1, 3, { kw: ['stealth'] });
mn('neutral', 'n_carp', '鲤鱼旗', 3, 2, 4, { fx: bc(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 0 } })) });
mn('neutral', 'n_monk', '云游僧', 4, 4, 4, { fx: bc(op('heal', 2, 'friendlyHero')) });
mn('neutral', 'n_ronin', '浪人剑客', 4, 3, 2, { kw: ['charge'] });
mn('neutral', 'n_wall', '城墙', 5, 5, 6, { kw: ['taunt'] });
mn('neutral', 'n_cat', '猫妖', 4, 3, 5, { fx: bc(op('draw', 1, 'self')) });
mn('neutral', 'n_kappa', '河童', 3, 3, 3, { fx: dr(op('summon', 1, 'self', { cardId: 't_paper' })) });
mn('neutral', 'n_guardian', '守庭石像', 6, 6, 7, { kw: ['taunt'] });
mn('neutral', 'n_giant', '巨人僧', 8, 8, 8, { kw: ['taunt'] });
mn('neutral', 'n_falcon', '隼', 1, 1, 1, { kw: ['rush'] });
mn('neutral', 'n_bear', '熊武者', 5, 5, 5, { kw: ['taunt'] });
mn('neutral', 'n_archer', '潮见弓手', 2, 2, 2, { fx: bc(op('damage', 1, 'enemyHero')) });
sl('neutral', 'n_foxfire', '狐火术', 1, { fx: sp(op('damage', 2, 'enemyMinion')) });
sl('neutral', 'n_bolt', '落雷', 2, { fx: sp(op('damage', 3, 'enemyMinion')) });
sl('neutral', 'n_rain', '甘霖', 2, { fx: sp(op('heal', 4, 'friendlyHero')) });
sl('neutral', 'n_insight', '洞察', 2, { fx: sp(op('draw', 2, 'self')) });
sl('neutral', 'n_ambush', '奇袭', 1, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 2, hp: 0 } })) });
sl('neutral', 'n_smash', '破城锤', 3, { fx: sp(op('damage', 4, 'enemyMinion')) });
sl('neutral', 'n_whirl', '旋风', 2, { fx: sp(op('damage', 1, 'allEnemyMinions')) });
sl('neutral', 'n_frost', '霜符', 1, { fx: sp(op('freeze', 1, 'enemyMinion'), op('draw', 1, 'self')) });
sl('neutral', 'n_inspire', '鼓舞', 3, { fx: sp(op('buff', 0, 'allFriendlyMinions', { x: { atk: 1, hp: 1 } })) });
sl('neutral', 'n_execute', '断头台', 5, { fx: sp(op('destroy', 1, 'enemyMinion')) });
sl('neutral', 'n_spring', '温泉', 3, { fx: sp(op('heal', 6, 'friendlyHero')) });
sl('neutral', 'n_double', '影分身术', 2, { fx: sp(op('summon', 2, 'self', { cardId: 't_paper' })) });

// ---------------------------------------------------------------- 绯月武士 blade（武器 / 护甲 / 冲锋）
mn('blade', 'b_ash', '灰烬侍从', 1, 1, 2);
mn('blade', 'b_duelist', '决斗者', 2, 2, 2, { fx: bc(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 0 } })) });
mn('blade', 'b_oni_blade', '鬼刃武士', 3, 3, 3, { kw: ['charge'] });
mn('blade', 'b_veteran', '老兵', 4, 4, 5, { kw: ['taunt'] });
mn('blade', 'b_blood', '血武士', 4, 3, 4, { fx: bc(op('damage', 2, 'enemyHero')) });
mn('blade', 'b_berserker', '狂战士', 6, 4, 4, { kw: ['windfury'] });
mn('blade', 'b_general', '月守大将', 6, 6, 6, { kw: ['taunt'], fx: bc(op('armor', 3, 'friendlyHero')) });
mn('blade', 'b_party', '武士团', 4, 0, 0, { fx: bc(op('summon', 2, 'self', { cardId: 't_samurai' })) });
mn('blade', 'b_mountain', '不破铁卫', 5, 3, 7, { kw: ['taunt'] });
mn('blade', 'b_ronin2', '赤月浪人', 3, 4, 2, { kw: ['rush'] });
wp('blade', 'b_tachi', '太刀', 2, 2, 2);
wp('blade', 'b_keris', '绯月长刀', 3, 3, 2);
wp('blade', 'b_axe', '战斧', 5, 4, 3);
sl('blade', 'b_armor', '铁壁', 2, { fx: sp(op('armor', 5, 'friendlyHero')) });
sl('blade', 'b_warcry', '战吼', 1, { fx: sp(op('buff', 0, 'allFriendlyMinions', { x: { atk: 1, hp: 0 } })) });
sl('blade', 'b_shieldbash', '盾击', 2, { fx: sp(op('damage', 2, 'enemyMinion'), op('draw', 1, 'self')) });
sl('blade', 'b_cleave', '横扫', 4, { fx: sp(op('damage', 2, 'allEnemyMinions')) });
sl('blade', 'b_execute', '处决', 3, { fx: sp(op('destroy', 1, 'enemyMinion'), op('heal', 2, 'friendlyHero')) });
sl('blade', 'b_storm', '剑刃风暴', 5, { fx: sp(op('damage', 3, 'allMinions')) });
sl('blade', 'b_unyield', '不屈', 2, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 2 } }), op('addKw', 0, 'friendlyMinion', { kw: 'taunt' })) });
sl('blade', 'b_heroic', '英雄之证', 6, { fx: sp(op('buff', 0, 'allFriendlyMinions', { x: { atk: 2, hp: 2 } })) });
sl('blade', 'b_bloodthirst', '嗜血', 3, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 3, hp: 0 } })) });
sl('blade', 'b_mash', '猛击', 2, { fx: sp(op('damage', 1, 'anyCharacter'), op('draw', 1, 'self')) });
sl('blade', 'b_rally', '集结', 4, { fx: sp(op('summon', 1, 'self', { cardId: 't_samurai' }), op('buff', 0, 'allFriendlyMinions', { x: { atk: 1, hp: 1 } })) });

// ---------------------------------------------------------------- 白狐巫女 shrine（治疗 / 圣盾 / 亡语 / 后期）
mn('shrine', 's_miko', '巫女见习', 1, 1, 3, { fx: dr(op('heal', 2, 'friendlyHero')) });
mn('shrine', 's_fox', '白狐', 2, 2, 2, { kw: ['divineShield'] });
mn('shrine', 's_kitsune', '灵狐使', 3, 2, 3, { fx: bc(op('heal', 3, 'friendlyMinion')) });
mn('shrine', 's_guardian', '狐面守卫', 3, 2, 4, { kw: ['taunt'], fx: dr(op('summon', 1, 'self', { cardId: 't_fox' })) });
mn('shrine', 's_priest', '高阶巫女', 4, 3, 5, { fx: bc(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 2 } })) });
mn('shrine', 's_seraph', '六尾白狐', 6, 5, 6, { kw: ['divineShield'], fx: bc(op('buff', 0, 'otherFriendlyMinions', { x: { atk: 1, hp: 1 } })) });
mn('shrine', 's_avatar', '巫女长', 7, 6, 6, { kw: ['taunt'], fx: bc(op('heal', 6, 'friendlyHero')) });
mn('shrine', 's_acolyte', '祈祷侍从', 1, 1, 2, { fx: bc(op('heal', 2, 'friendlyHero')) });
mn('shrine', 's_healer', '治愈师', 2, 2, 2, { fx: bc(op('heal', 3, 'friendlyHero')) });
mn('shrine', 's_sentinel', '圣域哨兵', 4, 3, 5, { kw: ['taunt', 'divineShield'] });
mn('shrine', 's_scribe', '经文抄写员', 3, 2, 3, { fx: bc(op('draw', 1, 'self'), op('heal', 1, 'friendlyHero')) });
mn('shrine', 's_miracle', '祈愿少女', 5, 4, 5, { fx: bc(op('buff', 0, 'allFriendlyMinions', { x: { hp: 2 } })) });
sl('shrine', 's_charm', '御守', 1, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 0, hp: 2 } }), op('addKw', 0, 'friendlyMinion', { kw: 'taunt' })) });
sl('shrine', 's_heal', '治愈之光', 1, { fx: sp(op('heal', 4, 'anyCharacter')) });
sl('shrine', 's_shield', '狐神圣盾', 2, { fx: sp(op('addKw', 0, 'friendlyMinion', { kw: 'divineShield' })) });
sl('shrine', 's_ward', '结界', 2, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 2 } })) });
sl('shrine', 's_pray', '祈愿', 3, { fx: sp(op('draw', 2, 'self'), op('heal', 2, 'friendlyHero')) });
sl('shrine', 's_bless', '祝福', 3, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 2, hp: 3 } })) });
sl('shrine', 's_light', '圣光', 4, { fx: sp(op('heal', 8, 'friendlyHero')) });
sl('shrine', 's_revive', '回魂', 4, { fx: sp(op('heal', 6, 'friendlyHero'), op('draw', 1, 'self')) });
sl('shrine', 's_smite', '圣惩', 1, { fx: sp(op('damage', 2, 'enemyMinion')) });
sl('shrine', 's_nova', '圣光新星', 5, { fx: sp(op('damage', 2, 'allEnemyMinions'), op('heal', 3, 'friendlyHero')) });
sl('shrine', 's_faith', '不灭信仰', 4, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 3, hp: 4 } }), op('addKw', 0, 'friendlyMinion', { kw: 'divineShield' })) });
sl('shrine', 's_judge', '神罚', 3, { fx: sp(op('damage', 3, 'enemyMinion'), op('heal', 3, 'friendlyHero')) });

// ---------------------------------------------------------------- 鬼王 oni（自伤 / 抽牌 / 恶鬼 / 狂攻）
mn('oni', 'o_imp', '小鬼', 1, 1, 1, { fx: bc(op('damage', 1, 'enemyHero')) });
mn('oni', 'o_demon', '鬼仆', 2, 3, 3, { fx: bc(op('damage', 2, 'friendlyHero')) });
mn('oni', 'o_ogre', '鬼武者', 3, 3, 3);
mn('oni', 'o_terror', '鬼车', 4, 3, 5, { kw: ['taunt'] });
mn('oni', 'o_razor', '刀鬼', 4, 4, 4, { fx: bc(op('damage', 1, 'allMinions')) });
mn('oni', 'o_abyss', '深渊领主', 6, 6, 6, { fx: bc(op('damage', 3, 'friendlyHero')) });
mn('oni', 'o_sucubus', '魅魔', 2, 3, 2, { fx: bc(op('damage', 2, 'randomEnemyMinion')) });
mn('oni', 'o_vampire', '吸血姬', 3, 3, 3, { kw: ['lifesteal'] });
mn('oni', 'o_giant', '鬼大将', 7, 7, 7, { fx: bc(op('damage', 2, 'otherMinions')) });
mn('oni', 'o_fiend', '残暴恶鬼', 5, 5, 4, { kw: ['charge'] });
mn('oni', 'o_acolyte', '献祭侍僧', 2, 2, 2, { fx: dr(op('draw', 1, 'self')) });
mn('oni', 'o_hound', '地狱犬', 3, 4, 2, { kw: ['rush'] });
sl('oni', 'o_drain', '吸取生命', 2, { fx: sp(op('damage', 2, 'enemyHero'), op('heal', 2, 'friendlyHero')) });
sl('oni', 'o_contract', '契约', 1, { fx: sp(op('draw', 2, 'self'), op('damage', 2, 'friendlyHero')) });
sl('oni', 'o_fire', '地狱火', 3, { fx: sp(op('damage', 4, 'enemyMinion')) });
sl('oni', 'o_bloodpact', '血契', 3, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 3, hp: 3 } }), op('damage', 2, 'friendlyHero')) });
sl('oni', 'o_summon', '鬼众召来', 4, { fx: sp(op('summon', 2, 'self', { cardId: 't_grunt' })) });
sl('oni', 'o_siphon', '灵魂虹吸', 6, { fx: sp(op('destroy', 1, 'enemyMinion'), op('heal', 3, 'friendlyHero')) });
sl('oni', 'o_inferno', '炼狱火雨', 4, { fx: sp(op('damage', 3, 'allCharacters')) });
sl('oni', 'o_madness', '黑暗知识', 2, { fx: sp(op('draw', 2, 'self'), op('damage', 1, 'friendlyHero')) });
sl('oni', 'o_sacrifice', '血祭', 1, { fx: sp(op('destroy', 1, 'friendlyMinion'), op('draw', 2, 'self')) });
sl('oni', 'o_doom', '末日', 8, { fx: sp(op('destroy', 1, 'allMinions')) });
sl('oni', 'o_frenzy', '血之狂热', 2, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 2, hp: 0 } }), op('addKw', 0, 'friendlyMinion', { kw: 'lifesteal' })) });
sl('oni', 'o_halo', '诅咒之环', 3, { fx: sp(op('damage', 1, 'allEnemyMinions'), op('draw', 1, 'self')) });

// ---------------------------------------------------------------- 阴阳师 onmyo（法术直伤 / 冻结 / 元素）
mn('onmyo', 'y_apprentice', '符术学徒', 1, 1, 2, { fx: bc(op('freeze', 1, 'randomEnemyMinion')) });
mn('onmyo', 'y_fireling', '火灵', 2, 2, 3, { fx: bc(op('damage', 1, 'randomEnemyMinion')) });
mn('onmyo', 'y_ice_elem', '冰灵', 3, 2, 4, { fx: bc(op('freeze', 1, 'enemyMinion')) });
mn('onmyo', 'y_golem', '奥术傀儡', 3, 3, 3, { fx: bc(op('draw', 1, 'self')) });
mn('onmyo', 'y_walker', '炎行者', 4, 4, 4, { fx: bc(op('damage', 2, 'randomEnemyMinion')) });
mn('onmyo', 'y_phoenix', '不死鸟', 5, 4, 5, { fx: dr(op('damage', 3, 'enemyHero')) });
mn('onmyo', 'y_dragon', '符龙', 6, 5, 6, { fx: bc(op('damage', 2, 'allEnemyMinions')) });
mn('onmyo', 'y_shikigami', '雷式神', 3, 4, 2, { kw: ['rush'] });
mn('onmyo', 'y_scribe', '咒术抄写员', 2, 2, 2, { fx: bc(op('heal', 2, 'friendlyHero')) });
mn('onmyo', 'y_frost_walker', '霜行者', 4, 3, 5, { fx: bc(op('freeze', 1, 'randomEnemyMinion')) });
mn('onmyo', 'y_stargazer', '观星者', 5, 4, 4, { fx: bc(op('draw', 2, 'self')) });
mn('onmyo', 'y_kirin', '麒麟', 8, 8, 8, { kw: ['rush'] });
sl('onmyo', 'y_spark', '火符', 1, { fx: sp(op('damage', 1, 'anyCharacter')) });
sl('onmyo', 'y_bolt', '雷电符', 2, { fx: sp(op('damage', 3, 'enemyMinion')) });
sl('onmyo', 'y_frostbolt', '冰咒', 2, { fx: sp(op('damage', 2, 'enemyMinion'), op('freeze', 1, 'enemyMinion')) });
sl('onmyo', 'y_barrier', '冰霜护盾', 3, { fx: sp(op('armor', 5, 'friendlyHero'), op('freeze', 1, 'randomEnemyMinion')) });
sl('onmyo', 'y_fireball', '炽炎符', 4, { fx: sp(op('damage', 5, 'anyCharacter')) });
sl('onmyo', 'y_blizzard', '暴风雪', 5, { fx: sp(op('damage', 2, 'allEnemyMinions'), op('freeze', 1, 'allEnemyMinions')) });
sl('onmyo', 'y_bomber', '爆裂符', 2, { fx: sp(op('damage', 4, 'randomEnemyMinion')) });
sl('onmyo', 'y_mirror', '镜影', 2, { fx: sp(op('summon', 2, 'self', { cardId: 't_mirror' })) });
sl('onmyo', 'y_wisdom', '奥术智慧', 3, { fx: sp(op('draw', 2, 'self')) });
sl('onmyo', 'y_meteor', '陨石', 6, { fx: sp(op('damage', 4, 'allEnemyMinions')) });
sl('onmyo', 'y_starfire', '星火', 7, { fx: sp(op('damage', 8, 'anyCharacter')) });
sl('onmyo', 'y_leyline', '地脉术', 2, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 1 } }), op('addKw', 0, 'friendlyMinion', { kw: 'lifesteal' })) });

// ---------------------------------------------------------------- 疾风忍者 shinobi（低费 / 匕首 / 潜行 / 剧毒）
mn('shinobi', 'k_thief', '盗贼学徒', 1, 1, 2);
mn('shinobi', 'k_scout', '斥候', 2, 2, 2, { kw: ['stealth'] });
mn('shinobi', 'k_assassin', '暗影刺客', 3, 3, 3, { kw: ['stealth'] });
mn('shinobi', 'k_chunin', '中忍', 4, 4, 3, { kw: ['rush'] });
mn('shinobi', 'k_twin', '双生刃', 5, 3, 3, { kw: ['windfury'] });
mn('shinobi', 'k_poisonblade', '毒刺', 3, 2, 2, { kw: ['poisonous', 'stealth'] });
mn('shinobi', 'k_master', '影众首领', 5, 5, 5, { fx: bc(op('buff', 0, 'friendlyMinion', { x: { atk: 2, hp: 2 } })) });
mn('shinobi', 'k_bomb', '爆弹忍者', 3, 3, 2, { fx: dr(op('damage', 2, 'randomEnemyMinion')) });
mn('shinobi', 'k_thrower', '飞镖手', 2, 2, 2, { fx: bc(op('damage', 1, 'enemyMinion')) });
mn('shinobi', 'k_wind', '疾风步者', 4, 3, 4, { kw: ['rush'], fx: bc(op('draw', 1, 'self')) });
mn('shinobi', 'k_oniblade', '鬼刃忍者', 6, 6, 4, { kw: ['stealth'] });
mn('shinobi', 'k_shadow', '影武者', 1, 1, 1, { kw: ['stealth'] });
wp('shinobi', 'k_dagger', '苦无', 1, 1, 2);
wp('shinobi', 'k_blade', '毒刃', 2, 2, 2);
wp('shinobi', 'k_dual', '双刃', 4, 3, 2);
sl('shinobi', 'k_backstab', '背刺', 1, { fx: sp(op('damage', 2, 'enemyMinion')) });
sl('shinobi', 'k_evis', '剔骨', 2, { fx: sp(op('damage', 2, 'enemyMinion'), op('draw', 1, 'self')) });
sl('shinobi', 'k_poison', '淬毒', 2, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 0 } }), op('addKw', 0, 'friendlyMinion', { kw: 'poisonous' })) });
sl('shinobi', 'k_fan', '扇刃', 2, { fx: sp(op('damage', 1, 'allEnemyMinions')) });
sl('shinobi', 'k_smoke', '烟雾弹', 2, { fx: sp(op('freeze', 1, 'enemyMinion'), op('draw', 1, 'self')) });
sl('shinobi', 'k_sprint', '疾跑', 3, { fx: sp(op('draw', 2, 'self')) });
sl('shinobi', 'k_kunai', '投掷苦无', 2, { fx: sp(op('damage', 3, 'enemyMinion')) });
sl('shinobi', 'k_shadow_clone', '影分身', 3, { fx: sp(op('summon', 2, 'self', { cardId: 't_shadow' })) });
sl('shinobi', 'k_evade', '回避', 2, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 1 } }), op('addKw', 0, 'friendlyMinion', { kw: 'stealth' })) });
sl('shinobi', 'k_shunpo', '瞬步', 1, { fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 2, hp: 1 } })) });
sl('shinobi', 'k_flash', '瞬影斩', 4, { fx: sp(op('damage', 4, 'enemyMinion'), op('draw', 1, 'self')) });
sl('shinobi', 'k_bladestorm', '刃舞', 6, { fx: sp(op('damage', 3, 'allEnemyMinions')) });

// ================================================================ v5.1 扩充卡池：联动 / 连击 / 过载 / 复生 / 法术伤害 / 状态
// ---- 中立
mn('neutral', 'n_sage', '星读僧', 2, 2, 3, { fx: bc(st('str', 1, 'friendlyHero')), r: 'rare' });
mn('neutral', 'n_shieldbearer', '铁盾侍从', 2, 1, 4, { kw: ['taunt'], fx: dr(op('armor', 2, 'friendlyHero')), r: 'common' });
mn('neutral', 'n_spellweaver', '咒术织者', 3, 2, 3, { kw: ['spellDamage'], spellPower: 1, r: 'rare' });
mn('neutral', 'n_alchemist', '炼金术士', 3, 3, 3, { fx: bc(op('addKw', 0, 'friendlyMinion', { kw: 'poisonous' })), r: 'rare' });
mn('neutral', 'n_thorns', '荆棘卫士', 4, 3, 5, { kw: ['taunt'], fx: bc(st('thorns', 2, 'friendlyHero')), r: 'rare' });
mn('neutral', 'n_herbalist', '药草师', 2, 2, 2, { fx: bc(st('regen', 2, 'friendlyHero')), r: 'common' });
mn('neutral', 'n_flagbearer', '军旗手', 3, 2, 4, { fx: bc(op('buff', 0, 'otherFriendlyMinions', { x: { atk: 1, hp: 0 } })), r: 'rare' });
mn('neutral', 'n_heal_wisp', '回春灵', 1, 1, 1, { fx: dr(op('heal', 3, 'friendlyHero')), r: 'common' });
mn('neutral', 'n_tengu_king', '天狗大将', 7, 6, 6, { kw: ['windfury'], r: 'legendary' });
mn('neutral', 'n_kitsune_queen', '九尾狐后', 9, 7, 7, { fx: bc(op('summon', 2, 'self', { cardId: 't_fox' }), op('buff', 0, 'otherFriendlyMinions', { x: { atk: 1, hp: 1 } })), r: 'legendary' });
mn('neutral', 'n_dragon', '荒海龙神', 8, 7, 7, { kw: ['rush'], fx: bc(op('damage', 2, 'allEnemyMinions')), r: 'epic' });
mn('neutral', 'n_duelist', '浪客', 2, 2, 2, { kw: ['rush'], fx: bc(st('dex', 1, 'friendlyHero')), r: 'common' });
sl('neutral', 'n_oath', '武者誓约', 3, { fx: sp(st('str', 2, 'friendlyHero')), r: 'rare' });
sl('neutral', 'n_barrier', '结界符', 2, { fx: sp(st('plating', 3, 'friendlyHero')), r: 'common' });
sl('neutral', 'n_venom', '淬毒术', 2, { fx: sp(op('addKw', 0, 'friendlyMinion', { kw: 'poisonous' }), op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 1 } })), r: 'common' });
sl('neutral', 'n_rebirth', '回生符', 3, { fx: sp(op('addKw', 0, 'friendlyMinion', { kw: 'reborn' }), op('buff', 0, 'friendlyMinion', { x: { atk: 1, hp: 1 } })), r: 'rare' });
sl('neutral', 'n_snipe', '狙击', 3, { fx: sp(op('damage', 4, 'enemyMinion')), combo: sp(op('draw', 1, 'self')), r: 'common' });
sl('neutral', 'n_storm_call', '唤雷', 4, { fx: sp(op('damage', 2, 'allEnemyMinions')), overload: 1, r: 'rare' });
sl('neutral', 'n_salve', '急救草药', 1, { fx: sp(op('heal', 4, 'anyCharacter'), st('regen', 1, 'anyCharacter')), r: 'common' });

// ---- 绯月武士 blade（武器 / 护甲 / 冲锋 / 力量）
mn('blade', 'b_smith', '锻刀师', 3, 2, 4, { fx: bc(op('equip', 0, 'self', { cardId: 't_samurai_no' })), r: 'rare' });
mn('blade', 'b_warlord', '赤备大将', 5, 4, 5, { fx: bc(op('buffWeapon', 2, 'self', { dur: 1 })), r: 'rare' });
mn('blade', 'b_standard', '绯月战旗', 4, 0, 4, { fx: bc(op('buff', 0, 'friendlyMinions', { x: { atk: 1, hp: 0 } })), r: 'unused' });
mn('blade', 'b_ironwill', '铁血武士', 4, 3, 3, { kw: ['charge'], fx: bc(st('str', 1, 'friendlyHero')), r: 'rare' });
mn('blade', 'b_reborn', '不灭剑鬼', 5, 4, 4, { kw: ['reborn'], fx: bc(op('buffWeapon', 1, 'self')), r: 'epic' });
mn('blade', 'b_legend', '剑圣·月读', 8, 7, 7, { kw: ['charge', 'windfury'], r: 'legendary' });
mn('blade', 'b_guard', '铁壁武士', 2, 2, 3, { kw: ['taunt'], fx: bc(op('armor', 2, 'friendlyHero')), r: 'common' });
sl('blade', 'b_duel', '决斗', 2, { fx: sp(op('damage', 2, 'enemyMinion')), combo: sp(op('damage', 1, 'enemyMinion'), op('draw', 1, 'self')), r: 'common' });
sl('blade', 'b_battlecry', '破阵战吼', 3, { fx: sp(st('str', 2, 'friendlyHero')), overload: 1, r: 'rare' });
sl('blade', 'b_armorup', '甲胄精通', 1, { fx: sp(st('dex', 2, 'friendlyHero')), r: 'rare' });
sl('blade', 'b_shieldwall', '盾墙', 4, { fx: sp(op('armor', 8, 'friendlyHero'), st('thorns', 1, 'friendlyHero')), r: 'rare' });
wp('blade', 'b_odachi', '大太刀', 4, 4, 2, { fx: bc(st('str', 1, 'friendlyHero')), r: 'rare' });
wp('blade', 'b_meteor', '陨铁刀', 2, 2, 3, { r: 'common' });

// ---- 白狐巫女 shrine（圣盾 / 亡语 / 回复 / 仪式 / 复生）
mn('shrine', 's_oracle', '狐巫祝', 2, 1, 3, { fx: bc(op('addKw', 0, 'friendlyMinion', { kw: 'divineShield' })), r: 'rare' });
mn('shrine', 's_reborn', '转生巫女', 3, 2, 3, { kw: ['reborn'], fx: bc(op('heal', 2, 'friendlyHero')), r: 'rare' });
mn('shrine', 's_ritualist', '祭仪巫女', 3, 2, 4, { fx: bc(st('ritual', 1, 'friendlyHero')), r: 'epic' });
mn('shrine', 's_barrier', '狐面结界兵', 4, 3, 4, { kw: ['taunt'], fx: bc(st('plating', 3, 'friendlyHero')), r: 'rare' });
mn('shrine', 's_guardian2', '圣域守卫', 5, 4, 6, { kw: ['divineShield'], fx: bc(op('heal', 4, 'friendlyHero')), r: 'common' });
mn('shrine', 's_legend', '稻荷神使·铃', 8, 6, 8, { kw: ['taunt'], fx: bc(op('summon', 2, 'self', { cardId: 't_fox' }), st('regen', 3, 'friendlyHero')), r: 'legendary' });
mn('shrine', 's_fox_shield', '白狐护法', 2, 2, 2, { kw: ['divineShield'], r: 'common' });
sl('shrine', 's_blessing', '狐神祝祷', 3, { fx: sp(op('buff', 0, 'allFriendlyMinions', { x: { atk: 1, hp: 1 } }), st('regen', 2, 'friendlyHero')), r: 'rare' });
sl('shrine', 's_purify', '净化', 2, { fx: sp(op('heal', 3, 'anyCharacter'), op('draw', 1, 'self')), r: 'common' });
sl('shrine', 's_revive2', '复生仪式', 4, { fx: sp(op('addKw', 0, 'friendlyMinion', { kw: 'reborn' }), op('buff', 0, 'friendlyMinion', { x: { atk: 2, hp: 2 } })), r: 'rare' });
sl('shrine', 's_judgement', '狐火审判', 4, { fx: sp(op('damage', 3, 'enemyMinion'), st('weak', 2, 'enemyHero')), r: 'rare' });
sl('shrine', 's_ritual_spell', '祈年祭', 2, { fx: sp(st('ritual', 2, 'friendlyHero')), overload: 1, r: 'epic' });

// ---- 鬼王 oni（自伤 / 过载 / 连击 / 力量 / 鬼众）
mn('oni', 'o_overload', '雷鬼', 2, 4, 3, { overload: 2, r: 'rare' });
mn('oni', 'o_berserk', '狂血鬼', 3, 3, 3, { fx: bc(op('damage', 1, 'friendlyHero'), op('draw', 1, 'self')), r: 'common' });
mn('oni', 'o_combo', '双鬼', 2, 2, 2, { combo: bc(op('buff', 0, 'self', { x: { atk: 2, hp: 1 } })), r: 'rare' });
mn('oni', 'o_shaman', '鬼祭司', 3, 2, 4, { fx: bc(st('str', 2, 'friendlyHero'), op('damage', 2, 'friendlyHero')), r: 'rare' });
mn('oni', 'o_reborn', '重生恶鬼', 4, 4, 3, { kw: ['reborn'], r: 'rare' });
mn('oni', 'o_legend', '鬼王·夜叉', 8, 7, 7, { kw: ['lifesteal'], fx: bc(op('damage', 2, 'allEnemyMinions'), st('str', 2, 'friendlyHero')), r: 'legendary' });
mn('oni', 'o_imp_master', '小鬼头目', 1, 1, 2, { fx: bc(op('summon', 1, 'self', { cardId: 't_grunt' })), r: 'common' });
sl('oni', 'o_combos', '连环血斩', 2, { fx: sp(op('damage', 2, 'anyCharacter')), combo: sp(op('damage', 2, 'anyCharacter'), op('heal', 2, 'friendlyHero')), r: 'common' });
sl('oni', 'o_overload2', '熔岩爆裂', 3, { fx: sp(op('damage', 5, 'enemyMinion'), op('damage', 1, 'allEnemyMinions')), overload: 2, r: 'rare' });
sl('oni', 'o_ritual', '血肉仪式', 2, { fx: sp(op('damage', 2, 'friendlyHero'), st('str', 2, 'friendlyHero')), r: 'common' });
sl('oni', 'o_poison', '腐蚀之血', 3, { fx: sp(st('poison', 4, 'enemyHero'), op('draw', 1, 'self')), r: 'rare' });
sl('oni', 'o_thorns', '尖刺甲', 2, { fx: sp(st('thorns', 2, 'friendlyHero'), op('armor', 2, 'friendlyHero')), r: 'common' });
wp('oni', 'o_axe', '鬼金棒', 4, 4, 2, { fx: bc(op('damage', 2, 'friendlyHero')), r: 'rare' });

// ---- 阴阳师 onmyo（法术伤害 / 冻结 / 连击 / 过载 / 星象）
mn('onmyo', 'y_spellweaver', '符咒织者', 2, 2, 3, { kw: ['spellDamage'], spellPower: 1, r: 'rare' });
mn('onmyo', 'y_combo', '连珠术士', 3, 3, 3, { combo: bc(op('draw', 1, 'self')), r: 'rare' });
mn('onmyo', 'y_overload', '雷云精', 2, 3, 3, { overload: 1, fx: bc(op('damage', 1, 'randomEnemyMinion')), r: 'common' });
mn('onmyo', 'y_reborn', '转生式神', 4, 3, 4, { kw: ['reborn'], r: 'rare' });
mn('onmyo', 'y_archmage', '大阴阳师', 5, 4, 5, { kw: ['spellDamage'], spellPower: 2, r: 'epic' });
mn('onmyo', 'y_legend', '星神·织女', 8, 6, 7, { kw: ['spellDamage'], spellPower: 1, fx: bc(op('freeze', 1, 'allEnemyMinions'), op('draw', 2, 'self')), r: 'legendary' });
mn('onmyo', 'y_ward', '符阵守卫', 1, 1, 2, { kw: ['taunt'], r: 'common' });
sl('onmyo', 'y_combo_spell', '元素连弹', 1, { fx: sp(op('damage', 1, 'anyCharacter')), combo: sp(op('damage', 2, 'anyCharacter'), op('freeze', 1, 'enemyMinion')), r: 'common' });
sl('onmyo', 'y_chain', '连锁雷击', 3, { fx: sp(op('damage', 2, 'randomEnemyMinion'), op('damage', 2, 'randomEnemyMinion'), op('damage', 2, 'randomEnemyMinion')), r: 'rare' });
sl('onmyo', 'y_overload3', '天雷', 4, { fx: sp(op('damage', 7, 'anyCharacter')), overload: 2, r: 'epic' });
sl('onmyo', 'y_weaken', '迟滞符', 2, { fx: sp(st('weak', 2, 'enemyHero'), st('vuln', 2, 'enemyHero')), r: 'rare' });
sl('onmyo', 'y_frostnova', '寒霜新星', 4, { fx: sp(op('damage', 1, 'allEnemyMinions'), op('freeze', 1, 'allEnemyMinions'), op('draw', 1, 'self')), r: 'rare' });
sl('onmyo', 'y_insight2', '观星', 2, { fx: sp(op('draw', 2, 'self'), st('dex', 1, 'friendlyHero')), r: 'common' });

// ---- 疾风忍者 shinobi（连击 / 潜行 / 剧毒 / 匕首 / 易伤）
mn('shinobi', 'k_combo', '连斩忍者', 3, 3, 3, { combo: bc(op('summon', 1, 'self', { cardId: 't_shadow' })), r: 'rare' });
mn('shinobi', 'k_reborn', '不死忍者', 4, 3, 4, { kw: ['reborn'], r: 'rare' });
mn('shinobi', 'k_weakener', '破甲刺客', 3, 2, 3, { fx: bc(st('vuln', 2, 'enemyHero')), r: 'rare' });
mn('shinobi', 'k_poisoner', '剧毒大师', 4, 3, 4, { kw: ['poisonous'], fx: bc(op('draw', 1, 'self')), r: 'epic' });
mn('shinobi', 'k_legend', '影王·疾风', 8, 6, 6, { kw: ['stealth', 'windfury'], fx: bc(op('buff', 0, 'otherFriendlyMinions', { x: { atk: 2, hp: 1 } })), r: 'legendary' });
mn('shinobi', 'k_shade', '影足', 1, 2, 1, { kw: ['stealth'], r: 'common' });
sl('shinobi', 'k_combo_spell', '连环背刺', 2, { fx: sp(op('damage', 2, 'enemyMinion')), combo: sp(op('damage', 2, 'enemyMinion'), op('addKw', 0, 'friendlyMinion', { kw: 'stealth' })), r: 'common' });
sl('shinobi', 'k_vuln', '破绽', 1, { fx: sp(st('vuln', 2, 'enemyHero')), r: 'common' });
sl('shinobi', 'k_overload', '雷遁', 3, { fx: sp(op('damage', 4, 'enemyMinion'), op('damage', 2, 'enemyHero')), overload: 1, r: 'rare' });
sl('shinobi', 'k_poison_spell', '毒雾', 3, { fx: sp(st('poison', 3, 'enemyHero'), op('damage', 1, 'allEnemyMinions')), r: 'rare' });
sl('shinobi', 'k_evade2', '替身术', 2, { fx: sp(op('addKw', 0, 'friendlyMinion', { kw: 'stealth' }), op('draw', 1, 'self')), r: 'common' });
wp('shinobi', 'k_poison_dagger', '毒牙', 3, 2, 2, { fx: bc(st('vuln', 1, 'enemyHero')), r: 'rare' });
wp('shinobi', 'k_shadow_blade', '影刃', 5, 4, 2, { fx: bc(op('draw', 1, 'self')), r: 'epic' });

// 补一个衍生素材武器
wp('token', 't_samurai_no', '武士刀', 0, 2, 2, { token: true });
delete X.b_standard; // 占位清理

// ================================================================ v5.2 费效比平衡补丁
// 以炉石白板曲线（2c+1 点身材 ≈ c 费）与效果预算为基准，由 scripts/v5-balance.mjs 审计后统一校准：
// 低费超模牌优先削身材/效果保持曲线，高费超模牌加费或压缩战吼；亏模牌减费或补强。
export const BALANCE_PATCH = {
  // ---- 中立
  n_paper: { cost: 2, hp: 2 },
  n_cat: { hp: 4 },
  n_foxfire: { fx: sp(op('damage', 2, 'randomEnemyMinion')) },
  n_insight: { cost: 3 },
  n_frost: { cost: 2 },
  n_shieldbearer: { hp: 3, fx: dr(op('armor', 1, 'friendlyHero')) },
  n_sage: { atk: 1, hp: 2 },
  n_thorns: { hp: 4 },
  n_snipe: { fx: sp(op('damage', 3, 'enemyMinion')), combo: sp(op('draw', 1, 'self')) },
  n_salve: { cost: 2, fx: sp(op('heal', 3, 'anyCharacter'), st('regen', 1, 'anyCharacter')) },
  n_dragon: { cost: 10, atk: 6, hp: 6 },
  n_tengu_king: { atk: 5 },
  n_duelist: { hp: 1 },
  n_oath: { cost: 2 },
  n_rebirth: { cost: 2 },
  n_inspire: { cost: 1 },
  n_execute: { cost: 3 },
  n_spring: { cost: 2 },
  // ---- 绯月武士
  b_guard: { hp: 2, fx: bc(op('armor', 1, 'friendlyHero')) },
  b_duel: { cost: 3 },
  b_shieldbash: { cost: 3 },
  b_meteor: { dur: 2 },
  b_odachi: { atk: 3 },
  b_smith: { cost: 4, hp: 3 },
  b_warlord: { hp: 4, fx: bc(op('buffWeapon', 2, 'self')) },
  b_ironwill: { atk: 2 },
  b_oni_blade: { hp: 2 },
  b_legend: { cost: 9, atk: 6, hp: 6 },
  b_heroic: { cost: 4, fx: sp(op('buff', 0, 'allFriendlyMinions', { x: { atk: 3, hp: 3 } })) },
  b_bloodthirst: { cost: 2, fx: sp(op('buff', 0, 'friendlyMinion', { x: { atk: 3, hp: 1 } })) },
  b_battlecry: { cost: 2, overload: 0 },
  b_general: { atk: 5, fx: bc(op('armor', 2, 'friendlyHero')) },
  // ---- 白狐巫女
  s_miko: { hp: 2 },
  s_fox_shield: { cost: 3, atk: 3, hp: 3 },
  s_kitsune: { fx: bc(op('heal', 2, 'friendlyMinion')) },
  s_guardian: { hp: 3 },
  s_scribe: { hp: 2 },
  s_priest: { hp: 4 },
  s_seraph: { cost: 7 },
  s_avatar: { cost: 8 },
  s_sentinel: { hp: 4 },
  s_guardian2: { atk: 4, hp: 4, fx: bc(op('heal', 2, 'friendlyHero')) },
  s_legend: { hp: 7, fx: bc(op('summon', 2, 'self', { cardId: 't_fox' }), st('regen', 1, 'friendlyHero')) },
  s_heal: { fx: sp(op('heal', 3, 'anyCharacter')) },
  s_shield: { cost: 1 },
  s_barrier: { fx: bc(st('plating', 2, 'friendlyHero')) },
  s_purify: { fx: sp(op('heal', 2, 'anyCharacter'), op('draw', 1, 'self')) },
  s_faith: { cost: 5 },
  s_light: { cost: 3 },
  s_blessing: { cost: 2 },
  s_reborn: { hp: 2 },
  s_revive2: { cost: 3 },
  // ---- 鬼王
  o_imp_master: { cost: 2 },
  o_sucubus: { cost: 3 },
  o_razor: { atk: 3 },
  o_giant: { cost: 8 },
  o_abyss: { cost: 5 },
  o_contract: { cost: 2 },
  o_combos: { fx: sp(op('damage', 2, 'anyCharacter')), combo: sp(op('damage', 1, 'anyCharacter'), op('heal', 1, 'friendlyHero')) },
  o_overload2: { overload: 1, fx: sp(op('damage', 4, 'enemyMinion'), op('damage', 2, 'enemyHero')) },
  o_legend: { cost: 9, atk: 6, hp: 6, fx: bc(op('damage', 1, 'allEnemyMinions'), st('str', 1, 'friendlyHero')) },
  o_fiend: { atk: 4 },
  o_siphon: { cost: 4 },
  o_ritual: { cost: 1 },
  // ---- 阴阳师
  y_spellweaver: { hp: 2 },
  y_combo_spell: { combo: sp(op('damage', 1, 'anyCharacter'), op('freeze', 1, 'enemyMinion')) },
  y_golem: { atk: 2 },
  y_insight2: { cost: 3 },
  y_archmage: { atk: 4, hp: 4 },
  y_legend: { cost: 10, atk: 5, hp: 6, fx: bc(op('freeze', 1, 'allEnemyMinions'), op('draw', 1, 'self')) },
  y_walker: { hp: 3 },
  y_dragon: { cost: 8, hp: 5 },
  y_stargazer: { atk: 3, hp: 3 },
  y_meteor: { cost: 7 },
  y_overload3: { fx: sp(op('damage', 6, 'anyCharacter')) },
  y_chain: { cost: 4 },
  y_frostnova: { cost: 5 },
  // ---- 疾风忍者
  k_combo_spell: { cost: 3 },
  k_poisoner: { cost: 5, atk: 2, hp: 3 },
  k_master: { atk: 4, hp: 4 },
  k_legend: { atk: 5, hp: 5, fx: bc(op('buff', 0, 'otherFriendlyMinions', { x: { atk: 1, hp: 1 } })) },
  k_wind: { hp: 3 },
  k_evis: { cost: 3 },
  k_flash: { fx: sp(op('damage', 3, 'enemyMinion'), op('draw', 1, 'self')) },
  k_dual: { atk: 4 },
  k_oniblade: { cost: 5 },
};
for (const [pid, p] of Object.entries(BALANCE_PATCH)) {
  const c = X[pid]; if (!c) continue;
  for (const k of ['cost', 'atk', 'hp', 'dur', 'spellPower', 'overload', 'rarity']) if (p[k] !== undefined) c[k] = p[k];
  if (p.kw) c.kw = p.kw;
  if (p.fx) c.effects = p.fx;
  if (p.combo) c.combo = p.combo;
}

// ---------------------------------------------------------------- 自动描述
function effectText(e) {
  const t = TARGET_NAME[e.t] || '';
  switch (e.op) {
    case 'damage': return `对${t}造成${e.v}点伤害`;
    case 'heal': return `使${t}恢复${e.v}点生命`;
    case 'draw': return `抽${e.v}张牌`;
    case 'buff': { const a = e.x?.atk || 0, h = e.x?.hp || 0; return `使${t}获得${a >= 0 ? '+' : ''}${a}/${h >= 0 ? '+' : ''}${h}`; }
    case 'summon': return `召唤${e.v}个${X[e.cardId]?.name || '随从'}`;
    case 'destroy': return `消灭${t}`;
    case 'freeze': return `冻结${t === '所有敌方随从' ? '所有敌方随从' : t}`;
    case 'armor': return `获得${e.v}点护甲`;
    case 'mana': return `本回合获得${e.v}点法力水晶`;
    case 'equip': return `装备一把${X[e.cardId]?.atk}/${X[e.cardId]?.dur}的${X[e.cardId]?.name || '武器'}`;
    case 'addKw': return `使${t}获得【${KW_NAME[e.kw] || e.kw}】`;
    case 'buffWeapon': return e.v ? `使你的武器获得+${e.v}攻击${e.dur ? `与+${e.dur}耐久` : ''}` : `使你的武器获得+${e.dur || 1}耐久`;
    case 'status': {
      const sn = ({ str: '力量', dex: '敏捷', weak: '虚弱', vuln: '易伤', frail: '脆弱', poison: '中毒', regen: '再生', thorns: '荆棘', ritual: '仪式', plating: '多层护甲' })[e.status] || e.status;
      const who = t ? `使${t}` : '';
      return `${who}获得${e.v}层【${sn}】`;
    }
    default: return '';
  }
}

export function describeCard(c) {
  const parts = [];
  if (c.type === 'minion' && c.kw?.length) parts.push(c.kw.map((k) => `【${KW_NAME[k]}】`).join(''));
  if (c.type === 'weapon' && c.kw?.length) parts.push(c.kw.map((k) => `【${KW_NAME[k]}】`).join(''));
  if (c.type === 'weapon') parts.push(`武器 ${c.atk}/${c.dur}`);
  if (c.spellPower) parts.push(`【法术伤害+${c.spellPower}】`);
  const bcE = (c.effects || []).filter((e) => e.trigger === 'battlecry');
  const spE = (c.effects || []).filter((e) => e.trigger === 'spell');
  const drE = (c.effects || []).filter((e) => e.trigger === 'deathrattle');
  if (bcE.length) parts.push('战吼：' + bcE.map(effectText).join('，'));
  if (spE.length) parts.push(spE.map(effectText).join('；'));
  if (drE.length) parts.push('亡语：' + drE.map(effectText).join('，'));
  if (c.combo?.length) {
    const ce = c.combo.filter((e) => e.trigger !== 'deathrattle');
    if (ce.length) parts.push('连击：' + ce.map(effectText).join('，'));
  }
  if (c.type === 'weapon' && c.effects?.filter((e) => e.trigger === 'battlecry').length) parts.push('战吼：' + c.effects.filter((e) => e.trigger === 'battlecry').map(effectText).join('，'));
  let text = parts.join('。');
  if (c.overload) text += (text ? '。' : '') + `过载（${c.overload}）。`;
  return text ? text.replace(/。+/g, '。').replace(/；。/g, '；') : '';
}

function chosenTargetOf(card) {
  if (card.type === 'spell') {
    const e = (card.effects || []).find((x) => CHOSEN_TARGETS.has(x.t));
    return e ? e.t : null;
  }
  if (card.type === 'minion') {
    const e = (card.effects || []).find((x) => x.trigger === 'battlecry' && CHOSEN_TARGETS.has(x.t));
    return e ? e.t : null;
  }
  return null;
}

// 升级：优先使用显式 up；默认 随从 +1/+1、武器 +1/+1、法术伤害/治疗/护甲类 v+1 或费用 -1
export const UPGRADES = {
  // 个别卡面把升级做成质变
  n_execute: { cost: -1 }, s_shield: { cost: -1 }, k_poison: { cost: -1 }, y_frostbolt: { v: 1 },
  b_execute: { cost: -1 }, o_siphon: { cost: -1 }, s_faith: { cost: -1 }, b_heroic: { cost: -1 },
};

function defaultUpgrade(c) {
  if (UPGRADES[c.id]) return UPGRADES[c.id];
  if (c.type === 'minion') return { atk: 1, hp: 1 };
  if (c.type === 'weapon') return { atk: 1, dur: 1 };
  const fx = c.effects || [];
  if (fx.some((e) => ['damage', 'heal', 'armor'].includes(e.op))) return { v: 1 };
  if (fx.some((e) => e.op === 'buff')) return { v: 1 };
  if (c.cost > 0) return { cost: -1 };
  return {};
}

function variantOf(c) {
  const up = defaultUpgrade(c);
  const v = { ...c, upgraded: true, name: c.name + '+', effects: (c.effects || []).map((e) => ({ ...e, ...(e.x ? { x: { ...e.x } } : {}) })), combo: (c.combo || []).map((e) => ({ ...e, ...(e.x ? { x: { ...e.x } } : {}) })) };
  if (up.cost) v.cost = Math.max(0, c.cost + up.cost);
  if (up.atk) v.atk = (c.atk || 0) + up.atk;
  if (up.hp) { v.hp = (c.hp || 0) + up.hp; v.dur = undefined; }
  if (up.dur && c.type === 'weapon') v.dur = (c.dur || 0) + up.dur;
  if (up.v) {
    for (const e of [...v.effects, ...v.combo]) {
      if (['damage', 'heal', 'armor', 'status'].includes(e.op)) e.v = (e.v || 0) + up.v;
      else if (e.op === 'buff' && e.x) {
        if (e.x.atk) e.x.atk += up.v; else e.x.hp += up.v;
      } else if (e.op === 'buffWeapon') e.v = (e.v || 0) + up.v;
    }
  }
  if (v.overload) v.overload = Math.max(0, v.overload - (c.id === 'o_legend' ? 1 : 0));
  if (v.spellPower) v.spellPower = c.spellPower;
  v.text = c.hs ? (c.text || '（无特殊效果）') : describeCard(v);
  v.target = c.hs ? (c.target || null) : chosenTargetOf(v);
  return v;
}

// 每张牌至多生成一个 '+' 变体；构造变体是 O(1)，但大卡池下延迟生成（首次访问时）以加速启动
// 奇利亚斯豪华版3000型：8 个模块两两组合成 28 张可构筑的合成随从
const _ZLX_KW = [[/圣盾/, 'divineShield'], [/嘲讽/, 'taunt'], [/吸血/, 'lifesteal'], [/突袭/, 'rush'], [/扰魔/, 'elusive'], [/剧毒/, 'poisonous']];
const _encodeZlxIdx = (id) => { const m = /t(\d+)$/.exec(id); return m ? +m[1] : 0; };
for (let a = 0; a < ZILLIAX_MODULES.length; a++) {
  for (let b = a + 1; b < ZILLIAX_MODULES.length; b++) {
    const mA = ZILLIAX_MODULES[a], mB = ZILLIAX_MODULES[b];
    const text = `奇利亚斯模块组合：${mA.name}（${mA.text}）+ ${mB.name}（${mB.text}）`;
    const kw = [];
    for (const [re, k] of _ZLX_KW) if (re.test(mA.text + mB.text) && !kw.includes(k)) kw.push(k);
    const fx = [];
    if (/召唤一个本随从的复制/.test(mA.text + mB.text)) fx.push({ ...op('summonCopy', 0, 'self', { trigger: 'battlecry' }) });
    if (/你的其他随从拥有\+1攻击力/.test(mA.text + mB.text)) fx.push({ ...op('buff', 0, 'otherFriendlyMinions', { x: { atk: 1, hp: 0 } }), trigger: 'aura' });
    if (/洗入你的牌库/.test(mA.text + mB.text)) fx.push({ ...op('draw', 1, 'self', { trigger: 'deathrattle' }) });
    X[`hs_zlx_${a}_${b}`] = {
      id: `hs_zlx_${a}_${b}`, name: '奇利亚斯豪华版3000型', cost: Math.max(1, Math.min(10, (mA.cost || 0) + (mB.cost || 0))),
      atk: (mA.atk || 0) + (mB.atk || 0), hp: Math.max(1, (mA.hp || 0) + (mB.hp || 0)), type: 'minion', cls: 'neutral', rarity: 'legendary',
      hs: true, hsId: `ZLX_${a}_${b}`, kw, effects: fx, combo: [], overload: 0, text, set: 'WHIZBANGS_WORKSHOP', zilliaxModules: [mA.id, mB.id],
      unimpl: fx.length === 0 && kw.length === 0,
    };
  }
}

export const V5_CARDS = {};
export const V5_CARD_LIST = [];
for (const id of Object.keys(X)) {
  const c = X[id];
  if (!c.name) continue;
  const base = { ...c, upgraded: false, effects: (c.effects || []).map((e) => ({ ...e, ...(e.x ? { x: { ...e.x } } : {}) })), combo: (c.combo || []).map((e) => ({ ...e, ...(e.x ? { x: { ...e.x } } : {}) })), overload: c.overload || 0, spellPower: c.spellPower || 0 };
  base.text = c.hs ? (c.text || '（无特殊效果）') : describeCard(base);
  base.target = c.hs ? (c.target || null) : chosenTargetOf(base);
  base.upgrade = defaultUpgrade(base);
  if (CARD_RUNES[id]) base.runes = CARD_RUNES[id];
  V5_CARDS[id] = base;
  V5_CARD_LIST.push(base);
}
/** 对局前解析特殊构筑牌：把奇利亚斯豪华版3000型替换为按所选模块合成的随从 */
export function resolveSpecialDeckCards(cards, opts = {}) {
  const list = (cards || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : { ...c }));
  const zlx = Array.isArray(opts.zilliax) ? opts.zilliax : [];
  let repl = null;
  if (zlx.length === 2) {
    const ia = ZILLIAX_MODULES.findIndex((m) => m.id === zlx[0]), ib = ZILLIAX_MODULES.findIndex((m) => m.id === zlx[1]);
    if (ia >= 0 && ib >= 0 && ia !== ib) repl = `hs_zlx_${Math.min(ia, ib)}_${Math.max(ia, ib)}`;
  }
  if (!repl) repl = 'hs_zlx_5_7'; // 默认：复制模块(97) + 完美模块(99) 的稳健组合
  const out = list.map((c) => { const id = String(c.cardId || c).replace(/\+$/, ''); return id === 'hs_toy_330' ? { ...c, cardId: repl } : c; });
  // 指挥官碧阿崔克丝：开局把所选 2 费随从的 10 张复制洗入牌库
  const hasBeatrix = list.some((c) => String(c.cardId || c).replace(/\+$/, '') === DECK_RULE_IDS.beatrix[0]);
  if (hasBeatrix) {
    const pickId = opts.beatrixPick || (list.find((c) => { const id = String(c.cardId || c).replace(/\+$/, ''); const cc = V5_CARDS[id]; return id !== DECK_RULE_IDS.beatrix[0] && cc && cc.cost === 2 && cc.type === 'minion'; }) || {}).cardId;
    if (pickId) for (let i = 0; i < 10; i++) out.push({ cardId: pickId, upgraded: false });
  }
  return out;
}
// '+' 变体（升级版）：全量炉石牌同样需要，但按需惰性生成，避免启动时一次性克隆 7500 张
const _variantCache = new Map();
export function getVariant(base) {
  if (!base || base.token || base.id === 'coin' || base.id.endsWith('+')) return null;
  if (_variantCache.has(base.id)) return _variantCache.get(base.id);
  let up = null;
  try { up = variantOf(base); } catch (e) { up = null; }
  if (up) up.id = base.id + '+';
  _variantCache.set(base.id, up);
  if (up) V5_CARDS[up.id] = up;
  return up;
}
// 兼容旧代码：直接访问 V5_CARDS[id + '+'] 时也能拿到已生成的变体
for (const base of V5_CARD_LIST) { getVariant(base); }
for (const id of Object.keys(V5_CARDS)) {
  const c = V5_CARDS[id];
  if (!c.upgrade && c.upgraded) c.upgrade = UPGRADES[c.id.replace(/\+$/, '')] || null;
}

export const KAMIDAI_CLASSES = ['blade', 'shrine', 'oni', 'onmyo', 'shinobi'];
export const HS_HERO_IDS = ['warrior', 'paladin', 'priest', 'deathknight', 'warlock', 'demonhunter', 'mage', 'shaman', 'rogue', 'hunter', 'druid'];
export const CLASSES = [...KAMIDAI_CLASSES, ...HS_HERO_IDS];
export const NEUTRAL_IDS = Object.keys(X).filter((id) => X[id].cls === 'neutral' && !X[id].hs);
export const HS_NEUTRAL_IDS = Object.keys(X).filter((id) => X[id].cls === 'neutral' && X[id].hs);

// 收藏/构筑卡池：每个职业的专属牌（炉石英雄 = 该职业炉石牌（含双职业）+ 炉石中立牌）
const _classCache = new Map();
const _poolCache = new Map();
export function classCardIds(heroId) {
  if (_classCache.has(heroId)) return _classCache.get(heroId);
  const out = V5_CARD_LIST.filter((c) => !c.token && (c.cls === heroId || (c.classes && c.classes.includes(heroId)))).map((c) => c.id);
  _classCache.set(heroId, out);
  return out;
}
export function poolFor(heroId) {
  if (_poolCache.has(heroId)) return _poolCache.get(heroId);
  let out;
  if (HS_HERO_IDS.includes(heroId)) out = [...classCardIds(heroId), ...HS_NEUTRAL_IDS];
  else out = [...classCardIds(heroId), ...NEUTRAL_IDS];
  _poolCache.set(heroId, out);
  return out;
}

// 起始牌组（18 张，按 AI 爬塔模拟校准的难度适中的固定构筑）
export const STARTER_DECKS = {
  blade: ['b_ash', 'b_ash', 'b_guard', 'b_guard', 'b_duelist', 'b_duelist', 'b_ironwill', 'b_ironwill', 'b_duel', 'b_duel', 'b_armor', 'b_armor', 'b_tachi', 'b_meteor', 'n_foxcub', 'n_foxcub', 'n_torii', 'n_shieldbearer'],
  shrine: ['s_miko', 's_miko', 's_fox', 's_fox', 's_guardian', 's_guardian', 's_priest', 's_priest', 's_seraph', 's_sentinel', 's_scribe', 's_scribe', 's_ritualist', 's_bless', 's_bless', 's_faith', 's_judge', 's_guardian2'],
  oni: ['o_imp', 'o_imp', 'o_imp_master', 'o_imp_master', 'o_demon', 'o_demon', 'o_drain', 'o_drain', 'o_contract', 'o_contract', 'o_acolyte', 'o_acolyte', 'o_combos', 'n_foxcub', 'n_foxcub', 'n_torii', 'n_torii', 'o_ogre'],
  onmyo: ['y_apprentice', 'y_apprentice', 'y_spellweaver', 'y_spellweaver', 'y_fireling', 'y_fireling', 'y_golem', 'y_golem', 'y_ice_elem', 'y_ice_elem', 'y_shikigami', 'y_shikigami', 'y_archmage', 'y_fireball', 'y_fireball', 'y_meteor', 'y_starfire', 'y_phoenix'],
  shinobi: ['k_shade', 'k_shade', 'k_thrower', 'k_thrower', 'k_scout', 'k_scout', 'k_assassin', 'k_assassin', 'k_weakener', 'k_weakener', 'k_poisoner', 'k_wind', 'k_wind', 'k_master', 'k_blade', 'k_combo_spell', 'k_poison_spell', 'k_dual'],
};
// 11 位炉石英雄的起始牌组：取自各自职业最便宜的一套实时天梯牌表（由 scripts/v5-hs-ladder.mjs 生成）
Object.assign(STARTER_DECKS, HS_STARTERS);

// ============================================================ 牌组规则（v6：基础 30 张 + 特殊牌改写规则）
export const DECK_BASE_SIZE = 30;
export const DECK_RULE_IDS = {
  renathal: ['hs_rev_018', 'hs_core_rev_018'], // 雷纳索尔王子：套牌容量与初始生命值为 40
  azalina: ['hs_jail_430'], // 裂魂者阿扎莉娜：20 张套牌 + 开局 20 张敌方牌库复制，生命 40
  rafaam: ['hs_time_005'], // 时空大盗拉法姆：套牌容量 40（奇闻：其中 10 张拉法姆）
  baku: ['hs_gil_826', 'hs_core_gil_826'], // 噬月者巴库：只能带奇数牌，升级英雄技能
  genn: ['hs_gil_692', 'hs_core_gil_692'], // 吉恩·格雷迈恩：只能带偶数牌，英雄技能 1 费
  zilliax: SPECIAL_CARD_IDS.zilliax, // 奇利亚斯豪华版3000型：构筑时挑选 2 个模块
  etc: SPECIAL_CARD_IDS.etc, // 乐队经理精英牛头人酋长：携带 3 张备牌（牛里藏三张）
  beastKing: SPECIAL_CARD_IDS.beastKing, // 下水道之王：构筑时私藏三张野兽牌
  beatrix: SPECIAL_CARD_IDS.beatrix, // 指挥官碧阿崔克丝：指定一张 2 费随从，加入 10 张复制（共 40 张）
};
export function deckMaxCopies(card) { return card && card.rarity === 'legendary' ? 1 : 2; }
function _baseCardId(x) { return String(x == null ? '' : x).replace(/\+$/, ''); }
/** 当前牌组 / 构筑上下文下单卡最多可带几张（含碧阿崔克丝 11 张特例） */
export function deckMaxCopiesIn(card, cards, opts = {}) {
  if (!card) return 2;
  if (card.id !== DECK_RULE_IDS.beatrix[0] && card.cost === 2 && card.type === 'minion' && card.rarity !== 'legendary') {
    const list = (cards || []).map(_baseCardId);
    if (list.some((id) => DECK_RULE_IDS.beatrix.includes(id))) return 11;
  }
  return deckMaxCopies(card);
}
export function deckRuleInfo(cards, opts = {}) {
  const list = cards || [];
  const has = (arr) => list.some((id) => arr.includes(_baseCardId(id)));
  const sideboard = Array.isArray(opts.sideboard) ? opts.sideboard : [];
  const info = {
    base: DECK_BASE_SIZE, size: DECK_BASE_SIZE, hp: 30, heroPowerCost: null, upgradePower: false,
    oddOnly: false, evenOnly: false, renathal: false, azalina: false, rafaam: false, baku: false, genn: false,
    zilliax: false, etc: false, beastKing: false, beatrix: false,
    zilliaxModules: Array.isArray(opts.zilliax) ? opts.zilliax : [],
    sideboard,
    labels: [], warnings: [], rafaamCount: 0, count: list.length, remaining: 0,
    runes: deckRuneTotals(list),
  };
  info.renathal = has(DECK_RULE_IDS.renathal);
  info.azalina = has(DECK_RULE_IDS.azalina);
  info.rafaam = has(DECK_RULE_IDS.rafaam);
  info.baku = has(DECK_RULE_IDS.baku);
  info.genn = has(DECK_RULE_IDS.genn);
  info.zilliax = has(DECK_RULE_IDS.zilliax);
  info.etc = has(DECK_RULE_IDS.etc);
  info.beastKing = has(DECK_RULE_IDS.beastKing);
  info.beatrix = has(DECK_RULE_IDS.beatrix);
  if (info.renathal) { info.size = 40; info.hp = 40; info.labels.push('雷纳索尔王子：套牌容量与初始生命值 40'); }
  if (info.rafaam) {
    info.size = 40;
    const rc = list.filter((id) => /拉法姆/.test((V5_CARDS[_baseCardId(id)] || {}).name || '')).length;
    info.rafaamCount = rc;
    info.labels.push('时空大盗拉法姆：套牌容量 40（奇闻：需 10 张拉法姆）');
    if (rc < 10) info.warnings.push(`时空大盗拉法姆：需要 10 张拉法姆（当前 ${rc} 张）`);
  }
  if (info.azalina) { info.size = 20; info.hp = 40; info.labels.push('裂魂者阿扎莉娜：套牌 20 张，开局补入 20 张敌方牌库的复制'); }
  if (info.baku) { info.oddOnly = true; info.upgradePower = true; info.labels.push('噬月者巴库：只能带奇数法力值消耗的牌，英雄技能升级'); }
  if (info.genn) { info.evenOnly = true; info.heroPowerCost = 1; info.labels.push('吉恩·格雷迈恩：只能带偶数法力值消耗的牌，英雄技能消耗变为 1'); }
  if (info.zilliax) {
    const mods = info.zilliaxModules.filter((m) => ZILLIAX_MODULES.some((z) => z.id === m));
    info.labels.push(`奇利亚斯豪华版3000型：选择 2 个模块（已选 ${mods.length}/2）`);
    if (mods.length !== 2 || new Set(mods).size !== 2) info.warnings.push('奇利亚斯豪华版3000型：需要选择 2 个不同的模块');
  }
  if (info.etc) {
    info.labels.push(`乐队经理精英牛头人酋长：携带 3 张备牌（已选 ${sideboard.length}/3）`);
    if (sideboard.length !== 3) info.warnings.push('乐队经理精英牛头人酋长：需要用 3 张牌组建乐队（备牌）');
  }
  if (info.beastKing) {
    info.labels.push(`下水道之王：私藏 3 张野兽牌（已选 ${sideboard.length}/3）`);
    if (sideboard.length !== 3) info.warnings.push('下水道之王：需要选择 3 张私藏的野兽牌');
  }
  if (info.beatrix) {
    info.labels.push('指挥官碧阿崔克丝：选择一张 2 费随从，开局它的 10 张复制会加入你的套牌（套牌仍为 30 张）');
    const pick = list.find((id) => _baseCardId(id) !== DECK_RULE_IDS.beatrix[0] && (V5_CARDS[_baseCardId(id)] || {}).cost === 2 && (V5_CARDS[_baseCardId(id)] || {}).type === 'minion');
    if (!pick) info.warnings.push('指挥官碧阿崔克丝：套牌中需要至少一张 2 费随从作为复制对象');
  }
  if (info.baku && info.genn) info.warnings.push('巴库与吉恩的奇偶限制互相冲突，无法同时生效');
  info.remaining = Math.max(0, info.size - list.length);
  return info;
}
export function validateDeck(heroId, cards, opts = {}) {
  const list = cards || [];
  const info = deckRuleInfo(list, opts);
  const errors = [...info.warnings];
  const seen = {};
  const pool = new Set(poolFor(heroId));
  for (const raw of list) {
    const id = _baseCardId(raw);
    const c = V5_CARDS[id];
    if (!c || c.token || c.rarity === 'unused') { errors.push(`无效卡牌：${raw}`); continue; }
    if (!pool.has(id)) { errors.push(`「${c.name}」不是该英雄可用的卡牌`); continue; }
    seen[id] = (seen[id] || 0) + 1;
    if (c.rarity === 'legendary' && seen[id] > 1) errors.push(`传说卡牌「${c.name}」只能带 1 张`);
    else if (seen[id] > 2) errors.push(`「${c.name}」最多带 2 张`);
    const cost = Number(c.cost) || 0;
    if (info.oddOnly && cost % 2 === 0) errors.push(`巴库限制：只能带奇数费用牌（「${c.name}」为 ${cost} 费）`);
    if (info.evenOnly && cost % 2 === 1) errors.push(`吉恩限制：只能带偶数费用牌（「${c.name}」为 ${cost} 费）`);
  }
  if (info.beatrix) {
    const hasPick = list.some((id) => _baseCardId(id) !== DECK_RULE_IDS.beatrix[0] && (V5_CARDS[_baseCardId(id)] || {}).cost === 2 && (V5_CARDS[_baseCardId(id)] || {}).type === 'minion');
    if (!hasPick) errors.push('指挥官碧阿崔克丝：需要选择一张 2 费随从作为复制对象');
  }
  // 死亡骑士符文：鲜血 / 冰霜 / 邪能 各最多 3 个
  if (heroId === 'deathknight' || info.runes.blood || info.runes.frost || info.runes.unholy) {
    const r = info.runes; const used = (r.blood || 0) + (r.frost || 0) + (r.unholy || 0);
    if (r.blood > 3 || r.frost > 3 || r.unholy > 3 || used > 3) errors.push(`死亡骑士符文配置不合法：3 个符文槽内最多携带 红${r.blood}/蓝${r.frost}/绿${r.unholy}（共 ${used} 个，逐项最多 3 且合计不超过 3）`);
  }
  // 特殊构筑：乐队经理 / 下水道之王 的 3 张备牌
  const sideboard = Array.isArray(opts.sideboard) ? opts.sideboard : [];
  if (info.etc || info.beastKing) {
    if (sideboard.length !== 3) errors.push(`${info.etc ? '乐队经理精英牛头人酋长' : '下水道之王'}：需要选择正好 3 张${info.beastKing ? '野兽' : '备牌'}牌（当前 ${sideboard.length} 张）`);
    const sseen = {};
    for (const raw of sideboard) {
      const sid = _baseCardId(raw); const sc = V5_CARDS[sid];
      if (!sc || sc.token || sc.rarity === 'unused') { errors.push(`备牌无效：${raw}`); continue; }
      if (!pool.has(sid) && sc.cls !== 'neutral') { errors.push(`备牌「${sc.name}」不是该英雄可用的卡牌`); continue; }
      if (info.etc && sid === DECK_RULE_IDS.etc[0]) errors.push('乐队经理精英牛头人酋长不能把自己放进乐队');
      if (info.beastKing && sc.race !== 'BEAST') errors.push(`下水道之王只能私藏野兽牌（「${sc.name}」不是野兽）`);
      sseen[sid] = (sseen[sid] || 0) + 1;
      if (sc.rarity === 'legendary' && sseen[sid] > 1) errors.push(`备牌中的传说卡牌「${sc.name}」只能带 1 张`);
      else if (sseen[sid] > 2) errors.push(`备牌「${sc.name}」最多带 2 张`);
    }
  }
  // 奇利亚斯模块
  if (info.zilliax) {
    const mods = Array.isArray(opts.zilliax) ? opts.zilliax : [];
    if (mods.length !== 2 || new Set(mods).size !== 2 || mods.some((m) => !ZILLIAX_MODULES.some((z) => z.id === m))) errors.push('奇利亚斯豪华版3000型：需要选择 2 个不同的模块');
  }
  const uniq = [...new Set(errors)];
  if (list.length !== info.size) uniq.unshift(`套牌需要正好 ${info.size} 张（当前 ${list.length} 张，还差 ${Math.max(0, info.size - list.length)} 张）`);
  return { ok: uniq.length === 0, errors: uniq, info, size: info.size };
}
// 将起始牌组补足/裁剪为合法的 30 张（遵循传说 1 张、其余 2 张上限）
function _padStarterDeck(heroId, rawIds, targetSize = DECK_BASE_SIZE) {
  const pool = poolFor(heroId).filter((id) => { const c = V5_CARDS[id]; return c && !c.token && c.rarity !== 'unused'; });
  const cand = pool.slice().sort((a, b) => {
    const ca = V5_CARDS[a], cb = V5_CARDS[b];
    return (ca.cost - cb.cost) || ((ca.rarity === 'legendary' ? 1 : 0) - (cb.rarity === 'legendary' ? 1 : 0)) || a.localeCompare(b);
  });
  const poolSet = new Set(pool);
  const seen = {}; const out = [];
  const tryAdd = (id) => {
    if (!poolSet.has(id)) return false;
    const c = V5_CARDS[id]; if (!c) return false;
    const n = seen[id] || 0; if (n >= deckMaxCopies(c)) return false;
    seen[id] = n + 1; out.push(id); return true;
  };
  for (const id of rawIds || []) { if (out.length >= targetSize) break; tryAdd(id); }
  for (const pass of [0, 1, 2]) {
    for (const id of cand) {
      if (out.length >= targetSize) break;
      const c = V5_CARDS[id];
      if (pass === 0 && (c.rarity === 'legendary' || c.cost < 1 || c.cost > 4)) continue;
      if (pass === 1 && (c.rarity === 'legendary' || c.cost > 7)) continue;
      tryAdd(id);
    }
  }
  return out;
}
for (const h of CLASSES) STARTER_DECKS[h] = _padStarterDeck(h, STARTER_DECKS[h], DECK_BASE_SIZE);

// 英雄与英雄技能（完全按炉石：2 费、每回合一次；职业被动 = 杀戮尖塔式初始状态）
export const HEROES = {
  blade: {
    name: '绯月武士·焰司', cls: 'blade', short: '绯月武士', title: '赤月下的誓约剑士',
    story: '绯月城破那夜，焰司在燃烧的鸟居前立誓：以手中太刀重铸武士之名。他背负着全族最后的刀铭，行走于妖乱之地，每斩一妖，刀身便多一道赤纹。',
    passive: { label: '赤月誓约', text: '战斗开始时获得 1 层【力量】。', status: { str: 1 } },
    power: { name: '全副武装', cost: 2, fx: [{ op: 'armor', v: 2, t: 'friendlyHero' }], text: '获得2点护甲。' },
  },
  shrine: {
    name: '白狐巫女·铃音', cls: 'shrine', short: '白狐巫女', title: '稻荷神社最后的奉火人',
    story: '铃音自小能听见狐火中的低语。当幽狐林的封印松动，她带着神社的御守与半截断箭出发，要找回失踪的九尾白狐，也找回被封印夺走的春天。',
    passive: { label: '狐神庇佑', text: '战斗开始时获得 2 层【再生】。', status: { regen: 2 } },
    power: { name: '次级治疗术', cost: 2, fx: [{ op: 'heal', v: 2, t: 'anyCharacter' }], text: '为一个角色恢复2点生命。' },
  },
  oni: {
    name: '鬼王·赤牙', cls: 'oni', short: '鬼王', title: '以血为契的鬼族大将',
    story: '赤牙曾是鬼族最年轻的王，为救族人签下血契，将自己的名字一半交给深渊。他不在乎世人如何称呼鬼神，只在乎熔岩尽头是否还有能与他痛饮的对手。',
    passive: { label: '血之契约', text: '战斗开始时获得 1 层【仪式】——每回合开始时获得 1 点力量。', status: { ritual: 1 } },
    power: { name: '生命分流', cost: 2, fx: [{ op: 'draw', v: 1, t: 'self' }, { op: 'damage', v: 2, t: 'friendlyHero' }], text: '抽1张牌并受到2点伤害。' },
  },
  onmyo: {
    name: '阴阳师·晴明', cls: 'onmyo', short: '阴阳师', title: '观星卜命的末代阴阳师',
    story: '晴明在星盘中窥见天守阁上盘踞的“无明”，那是一位被遗忘的星辰。他收起折扇，以符咒为笔、星象为墨，决定独自去改写那一页早已写好的命数。',
    passive: { label: '星象护体', text: '战斗开始时获得 1 层【敏捷】与 1 层【多层护甲】。', status: { dex: 1, plating: 1 } },
    power: { name: '火焰冲击', cost: 2, fx: [{ op: 'damage', v: 1, t: 'anyCharacter' }], text: '对1个角色造成1点伤害。' },
  },
  shinobi: {
    name: '疾风忍者·疾风', cls: 'shinobi', short: '疾风忍者', title: '无主之影，风中之刃',
    story: '疾风不属于任何忍者里。他曾在雨夜接下最后一单委托——刺杀“无明”，却在交手中失去记忆，只记得一句话：风过无痕，唯义长存。',
    passive: { label: '影遁', text: '战斗开始时获得 1 层【力量】与 1 层【多层护甲】。', status: { str: 1, plating: 1 } },
    power: { name: '装备匕首', cost: 2, fx: [{ op: 'equip', v: 0, t: 'self', cardId: 'token_dagger' }], text: '装备一把1/2的匕首。' },
  },
};

// ---------------------------------------------------------------- 11 位炉石英雄（等级 30 血、2 费英雄技能完全按炉石；被动 = 杀戮尖塔式初始状态）
export const HS_HEROES = {
  warrior: {
    name: '加尔鲁什·地狱咆哮', cls: 'warrior', short: '加尔鲁什', title: '部落的大酋长',
    story: '他曾因父亲的罪孽在流放中长大，却在鲜血与雷鸣中找回了兽人失落的荣耀。如今他扛起部落战旗，用战歌与铁拳向每一个轻视他的人证明：地狱咆哮之子绝不低头。',
    passive: { label: '为了部落', text: '战斗开始时获得 1 层【力量】。', status: { str: 1 } },
    power: { name: '全副武装', cost: 2, fx: [{ op: 'armor', v: 2, t: 'friendlyHero' }], text: '获得2点护甲。' },
  },
  paladin: {
    name: '乌瑟尔·光明使者', cls: 'paladin', short: '乌瑟尔', title: '白银之手骑士团创始人',
    story: '他是最早追随圣光的圣骑士，将白银之手的教义传遍洛丹伦。即使面对最深的黑暗，他也相信：只要还有一个人愿意举盾，光明就未曾熄灭。',
    passive: { label: '圣光庇护', text: '战斗开始时获得 1 层【多层护甲】与 1 层【再生】。', status: { plating: 1, regen: 1 } },
    power: { name: '援军', cost: 2, fx: [{ op: 'summon', v: 1, t: 'self', cardId: 'token_recruit' }], text: '召唤1个1/1的白银新兵。' },
  },
  priest: {
    name: '安度因·乌瑞恩', cls: 'priest', short: '安度因', title: '暴风城的年轻国王',
    story: '他曾在暴风城的花园里读着圣典长大，也曾在战场上学着放下武器。作为国王，他的祷言既是治愈伤者的光，也是安抚亡者的宁静。',
    passive: { label: '圣言术', text: '战斗开始时获得 1 层【再生】与 1 层【多层护甲】。', status: { regen: 1, plating: 1 } },
    power: { name: '次级治疗术', cost: 2, fx: [{ op: 'heal', v: 2, t: 'anyCharacter' }], text: '为一个角色恢复2点生命。' },
  },
  deathknight: {
    name: '巫妖王', cls: 'deathknight', short: '巫妖王', title: '冰封王座的统治者',
    story: '耐奥祖的低语与阿尔萨斯的坠落，最终在冰封王座上合二为一。他统御着无尽的亡灵大军，每一次倒下的仆从都会成为他新的兵器。',
    passive: { label: '天灾军团', text: '战斗开始时获得 1 层【多层护甲】与 1 层【仪式】。', status: { plating: 1, ritual: 1 } },
    power: { name: '食尸鬼冲锋', cost: 2, fx: [{ op: 'summon', v: 1, t: 'self', cardId: 'token_ghoul' }], text: '召唤1个1/1并具有冲锋的食尸鬼，它会在回合结束时死亡。' },
  },
  warlock: {
    name: '古尔丹', cls: 'warlock', short: '古尔丹', title: '暗影议会的术士',
    story: '为了追寻力量，他喝下了恶魔之血，也将整个兽人氏族推入深渊。对古尔丹而言，生命不过是账本上的数字，而契约，永远是最划算的交易。',
    passive: { label: '血之契约', text: '战斗开始时获得 1 层【仪式】——每回合开始时获得 1 点力量。', status: { ritual: 1 } },
    power: { name: '生命分流', cost: 2, fx: [{ op: 'draw', v: 1, t: 'self' }, { op: 'damage', v: 2, t: 'friendlyHero' }], text: '抽1张牌并受到2点伤害。' },
  },
  demonhunter: {
    name: '伊利丹·怒风', cls: 'demonhunter', short: '伊利丹', title: '背叛者，也是拯救者',
    story: '他舍弃双眼换来了看清恶魔本质的力量，却因此被族人永远放逐。伊利丹从不后悔走上那条无人理解的道路——他只知道，有些敌人必须有人去猎杀。',
    passive: { label: '恶魔之怒', text: '战斗开始时获得 1 层【力量】。', status: { str: 1 } },
    power: { name: '恶魔之爪', cost: 2, fx: [{ op: 'heroAtk', v: 1, t: 'self' }], text: '本回合获得+1攻击力。' },
  },
  mage: {
    name: '吉安娜·普罗德摩尔', cls: 'mage', short: '吉安娜', title: '达拉然的肯瑞托领袖',
    story: '她曾在魔法之都的塔楼里学习冰雪与火焰的奥秘，也曾在战争中选择放下仇恨。吉安娜的奥术精准而克制，每一道寒冰都藏着她的决断。',
    passive: { label: '奥术智慧', text: '战斗开始时获得 2 层【敏捷】。', status: { dex: 2 } },
    power: { name: '火焰冲击', cost: 2, fx: [{ op: 'damage', v: 1, t: 'anyCharacter' }], text: '对1个角色造成1点伤害。' },
  },
  shaman: {
    name: '萨尔', cls: 'shaman', short: '萨尔', title: '霜狼氏族的萨满',
    story: '从角斗场的奴隶到部落的领袖，萨尔一生都在为族人的自由而战。他聆听四大元素的低语，风暴、火焰与大地的力量在他掌中汇成守护之盾。',
    passive: { label: '元素共鸣', text: '战斗开始时获得 1 层【敏捷】与 1 层【再生】。', status: { dex: 1, regen: 1 } },
    power: { name: '图腾召唤', cost: 2, fx: [{ op: 'summon', v: 1, t: 'self', cardId: 'token_totem' }], text: '召唤1个0/2并具有嘲讽的石爪图腾。' },
  },
  rogue: {
    name: '瓦莉拉·萨古纳尔', cls: 'rogue', short: '瓦莉拉', title: '血精灵的暗影刺客',
    story: '她曾是角斗场里的常胜冠军，也曾在暴风城的阴影中为王权效力。瓦莉拉只忠于自己的判断，两把淬毒匕首比任何誓言都更可靠。',
    passive: { label: '暗影步', text: '战斗开始时获得 1 层【敏捷】与 1 层【多层护甲】。', status: { dex: 1, plating: 1 } },
    power: { name: '匕首精通', cost: 2, fx: [{ op: 'equip', v: 0, t: 'self', cardId: 'token_dagger' }], text: '装备一把1/2的匕首。' },
  },
  hunter: {
    name: '雷克萨', cls: 'hunter', short: '雷克萨', title: '火刃氏族的荒野游侠',
    story: '他只身穿越贫瘠之地，与野兽为伴，与风沙为伍。雷克萨不善于言辞，但他的弓弦每次响起，都会让敌人记住荒野的法则。',
    passive: { label: '野兽本能', text: '战斗开始时获得 1 层【力量】与 1 层【荆棘】。', status: { str: 1, thorns: 1 } },
    power: { name: '稳固射击', cost: 2, fx: [{ op: 'damage', v: 2, t: 'enemyHero' }], text: '对敌方英雄造成2点伤害。' },
  },
  druid: {
    name: '玛法里奥·怒风', cls: 'druid', short: '玛法里奥', title: '塞纳里奥议会的领袖',
    story: '他在翡翠梦境中沉睡了无数岁月，守护着自然与凡世之间的平衡。当森林再次被烈焰惊醒，玛法里奥回应了召唤，以月火与利爪守护万物。',
    passive: { label: '自然之愈', text: '战斗开始时获得 2 层【再生】。', status: { regen: 2 } },
    power: { name: '变形', cost: 2, fx: [{ op: 'armor', v: 1, t: 'friendlyHero' }, { op: 'heroAtk', v: 1, t: 'self' }], text: '获得1点护甲，本回合获得+1攻击力。' },
  },
};
Object.assign(HEROES, HS_HEROES);
for (const h of Object.values(HEROES)) {
  const t = h.power.fx.find((e) => CHOSEN_TARGETS.has(e.t));
  h.power.target = t ? t.t : null;
}

if (typeof console !== 'undefined' && typeof process !== 'undefined' && process.env && process.env.V5_DEBUG) {
  console.log('v5 cards:', V5_CARD_LIST.length, 'variants:', Object.keys(V5_CARDS).length);
}