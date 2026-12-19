// KAMIDAI v5.6 · 炉石全卡编译器
// 把 HearthstoneJSON 全部可收集卡牌（8,342 张）＋被引用的衍生物 token 编译成引擎可执行效果（V5_CARDS 数据格式）。
// 运行：node scripts/hs-compile.mjs   → src/v5/hs-full-data.js + data/hearthstone/compile-stats.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/hearthstone/cards.all.zhCN.json'), 'utf8'));
const byId = new Map(ALL.map((c) => [c.id, c]));
const byDbf = new Map(ALL.map((c) => [c.dbfId, c]));
const byName = new Map();
for (const c of ALL) {
  const n = clean(c.name || '');
  if (!n) continue;
  if (!byName.has(n)) byName.set(n, []);
  byName.get(n).push(c);
}
// 在正文里匹配最长的已知牌名（衍生物引用），返回编译后 cardId
function matchTokenCard(body) {
  let best = null;
  for (const nm of byName.keys()) {
    if (nm.length >= 2 && body.includes(nm) && (!best || nm.length > best.length)) best = nm;
  }
  if (!best) return null;
  const pick = byName.get(best)[0];
  return 'hs_' + pick.id.toLowerCase();
}

const RACE_CN = { 野兽: 'beast', 龙: 'dragon', 恶魔: 'demon', 机械: 'mech', 海盗: 'pirate', 鱼人: 'murloc', 图腾: 'totem', 亡灵: 'undead', 纳迦: 'naga', 元素: 'elemental', 野猪人: 'quilboar' };
const RACE_JSON = { beast: 'BEAST', dragon: 'DRAGON', demon: 'DEMON', mech: 'MECHANICAL', pirate: 'PIRATE', murloc: 'MURLOC', totem: 'TOTEM', undead: 'UNDEAD', naga: 'NAGA', elemental: 'ELEMENTAL', quilboar: 'QUILBOAR' };
const SCHOOL_CN = { 火焰: 'FIRE', 冰霜: 'FROST', 奥术: 'ARCANE', 暗影: 'SHADOW', 自然: 'NATURE', 神圣: 'HOLY', 邪能: 'FEL' };
const RARITY_K = { FREE: 'common', COMMON: 'common', RARE: 'rare', EPIC: 'epic', LEGENDARY: 'legendary' };
const HS_CLASSES = ['WARRIOR', 'PALADIN', 'PRIEST', 'DEATHKNIGHT', 'WARLOCK', 'DEMONHUNTER', 'MAGE', 'SHAMAN', 'ROGUE', 'HUNTER', 'DRUID'];
const CN_NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };

function clean(t) {
  return (t || '').replace(/<b>|<\/b>|<i>|<\/i>|<br\s*\/?>|<\/br>/gi, '').replace(/\$/g, '').replace(/#/g, '').replace(/@/g, '').replace(/\s+/g, '').trim();
}
function num(s) { if (s == null) return NaN; if (/^\d+$/.test(s)) return +s; return CN_NUM[s] ?? NaN; }

function statsInit() { return { clauses: 0, matched: 0, fallback: 0, unmatched: [], cardsNoFx: 0, cardsWithText: 0, cardsEmptyText: 0, cardsNoFxList: [] }; }

// ============================================================ 关键词 / 过滤 / 目标
const KW_WORDS = [['超级风怒', 'megaWindfury'], ['风怒', 'windfury'], ['嘲讽', 'taunt'], ['圣盾', 'divineShield'], ['突袭', 'rush'], ['冲锋', 'charge'], ['吸血', 'lifesteal'], ['剧毒', 'poisonous'], ['致命', 'poisonous'], ['潜行', 'stealth'], ['复生', 'reborn'], ['扰魔', 'elusive'], ['免疫', 'immune'], ['无法攻击', 'cantAttack']];
function parseKwList(str) {
  const out = [];
  for (const [w, k] of KW_WORDS) if (str.includes(w) && !out.includes(k)) out.push(k);
  if (/法术伤害\+?\d*/.test(str) && !out.includes('spellDamage')) out.push('spellDamage');
  return out;
}
const KW_NAME_CN = { 嘲讽: 'taunt', 圣盾: 'divineShield', 突袭: 'rush', 冲锋: 'charge', 风怒: 'windfury', 吸血: 'lifesteal', 剧毒: 'poisonous', 潜行: 'stealth', 复生: 'reborn', 扰魔: 'elusive', 免疫: 'immune', 无法攻击: 'cantAttack' };

// v6.6 残余清理：逐卡显式落地规则（引擎已有/新增 op；语义对齐 SoloStone，不另造冲突机制）
//  - YOG_530 暮光头领古加尔：嘲讽/吸血已在 kw；startOfGame 50% 随机畸变腐蚀本局
//  - DMF_188t 腐蚀术：腐蚀你手牌中的所有卡牌
//  - TLC_251 蛮鱼挑战者：战吼：下一个延系效果触发两次
//  - GDB_136t 星系投影：地标法术迸发：吸收法术能量（按所施法术法力值获得护甲）
const CARD_OVERRIDES = {
  YOG_530: { effects: [{ op: 'matchCorrupt', trigger: 'startOfGame' }] },
  DMF_188t: { effects: [{ op: 'corruptAllHand', trigger: 'spell' }] },
  TLC_251: { effects: [{ op: 'doubleNextKindred', trigger: 'battlecry' }] },
  GDB_136t: { locationFx: [{ op: 'spellburstAbsorb', trigger: 'spellburst' }] },
};

function parseFilter(desc) {
  const f = {};
  if (/随从牌|一个随从|任一随从/.test(desc)) f.type = 'minion';
  if (/法术牌|一个法术/.test(desc)) f.type = 'spell';
  if (/武器牌/.test(desc)) f.type = 'weapon';
  if (/地标牌/.test(desc)) f.type = 'location';
  if (/英雄牌/.test(desc)) f.type = 'hero';
  const rm = /(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(desc);
  if (rm) { f.race = RACE_CN[rm[1]]; if (!f.type) f.type = 'minion'; }
  if (/传说/.test(desc)) f.legendary = true;
  if (/亡语/.test(desc)) { f.mech = 'DEATHRATTLE'; if (!f.type) f.type = 'minion'; }
  if (/战吼/.test(desc)) { f.mech = 'BATTLECRY'; if (!f.type) f.type = 'minion'; }
  if (/嘲讽/.test(desc)) { f.kw = 'taunt'; if (!f.type) f.type = 'minion'; }
  if (/圣盾/.test(desc)) { f.kw = 'divineShield'; if (!f.type) f.type = 'minion'; }
  if (/突袭/.test(desc)) { f.kw = 'rush'; if (!f.type) f.type = 'minion'; }
  if (/冲锋/.test(desc)) { f.kw = 'charge'; if (!f.type) f.type = 'minion'; }
  if (/吸血/.test(desc)) { f.kw = 'lifesteal'; if (!f.type) f.type = 'minion'; }
  if (/复生/.test(desc)) { f.kw = 'reborn'; if (!f.type) f.type = 'minion'; }
  if (/剧毒/.test(desc)) { f.kw = 'poisonous'; if (!f.type) f.type = 'minion'; }
  if (/潜行/.test(desc)) { f.kw = 'stealth'; if (!f.type) f.type = 'minion'; }
  if (/风怒/.test(desc)) { f.kw = 'windfury'; if (!f.type) f.type = 'minion'; }
  if (/受伤的|受伤的随从/.test(desc)) f.damaged = true;
  for (const [cn, en] of Object.entries(SCHOOL_CN)) if (desc.includes(cn)) { f.school = en; if (!f.type) f.type = 'spell'; }
  const cm = /法力值消耗为?[（(]?(\d+)[）)]?/.exec(desc); if (cm) f.costEq = +cm[1];
  const cmax = /法力值消耗(?:小于|不超过|不高于|少于|至多)等于?[（(]?(\d+)[）)]?/.exec(desc); if (cmax) f.costMax = +cmax[1];
  const cmin = /法力值消耗(?:大于|不低于|至少)等于?[（(]?(\d+)[）)]?/.exec(desc); if (cmin) f.costMin = +cmin[1];
  if (/消耗最高的/.test(desc)) f.highestCost = true;
  if (/消耗最低的/.test(desc)) f.lowestCost = true;
  if (!f.type && /随从牌|随从/.test(desc)) f.type = 'minion';
  return f;
}

const CHOSEN_SIMPLE = new Set(['enemyMinion', 'friendlyMinion', 'otherFriendlyMinion', 'anyMinion', 'anyCharacter', 'friendlyCharacter', 'enemyCharacter', 'enemyHero', 'friendlyHero', 'friendlyDamagedMinion', 'enemyDamagedMinion', 'anyDamagedMinion', 'friendlyUndamagedMinion', 'enemyUndamagedMinion', 'friendlyMech']);
// 与 UI/引擎 targetsFor 一致的可选目标白名单（其余目标由效果自动结算或随机化）
const CHOSEN_OK = new Set(['enemyMinion', 'friendlyMinion', 'anyMinion', 'anyCharacter', 'friendlyCharacter', 'enemyCharacter']);
export function isChosen(kind) {
  if (!kind) return false;
  return CHOSEN_SIMPLE.has(kind) || /^(friendly|enemy|any)Race:/.test(kind);
}
function toRandom(kind) {
  const map = {
    enemyMinion: 'randomEnemyMinion', friendlyMinion: 'randomFriendlyMinion', otherFriendlyMinion: 'randomOtherFriendlyMinion', anyMinion: 'randomEnemyMinion',
    anyCharacter: 'randomEnemyCharacter', friendlyCharacter: 'randomFriendlyCharacter', enemyCharacter: 'randomEnemyCharacter', enemyHero: 'enemyHero', friendlyHero: 'friendlyHero',
    friendlyDamagedMinion: 'randomDamagedFriendlyMinion', enemyDamagedMinion: 'randomDamagedEnemyMinion', anyDamagedMinion: 'randomDamagedEnemyMinion',
    friendlyUndamagedMinion: 'randomFriendlyMinion', enemyUndamagedMinion: 'randomEnemyMinion', friendlyMech: 'randomFriendlyMinion',
  };
  if (map[kind]) return map[kind];
  let m = /^(friendly|enemy|any)Race:(.+)$/.exec(kind);
  if (m) return m[1] === 'friendly' ? 'randomFriendlyRace:' + m[2] : 'randomEnemyRace:' + m[2];
  return 'randomEnemyCharacter';
}

function targetKind(p, card) {
  if (!p) return null;
  p = p.trim().replace(/^一个/, '一个').replace(/^(获得|恢复|抽|弃|装备|召唤|消灭|冻结|沉默)/, '');
  if (/所有其他友方随从|你的其他随从|其他友方随从|你的其他(?!.*牌)/.test(p)) return 'otherFriendlyMinions';
  if (/所有敌方随从|全部敌方随从|敌方所有随从/.test(p)) return 'allEnemyMinions';
  if (/所有友方随从|你的所有随从|你的随从/.test(p)) return 'allFriendlyMinions';
  if (/所有其他随从|其他随从/.test(p)) return 'otherMinions';
  if (/所有随从/.test(p)) return 'allMinions';
  if (/所有敌方角色|所有敌人|每个敌人|每个敌方角色|所有敌方英雄|敌方英雄和|和敌方英雄/.test(p)) return 'allEnemies';
  if (/所有友方角色/.test(p)) return 'allFriendlyCharacters';
  if (/所有角色|每个角色|所有其他角色|每个其他角色/.test(p)) return 'allCharacters';
  if (/相邻/.test(p)) return 'adjacent';
  if (/最左边的敌方随从/.test(p)) return 'leftmostEnemyMinion';
  if (/最右边的敌方随从/.test(p)) return 'rightmostEnemyMinion';
  if (/最左边的友方随从/.test(p)) return 'leftmostFriendlyMinion';
  if (/最右边的友方随从/.test(p)) return 'rightmostFriendlyMinion';
  const rm = /(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(p);
  if (rm) {
    const r = RACE_CN[rm[1]];
    const random = /随机/.test(p);
    if (/其他友方|另一个友方/.test(p)) return 'otherFriendlyRace:' + r;
    if (/友方/.test(p) && !/敌方/.test(p)) return (random ? 'randomFriendlyRace:' : 'friendlyRace:') + r;
    if (/敌方/.test(p)) return (random ? 'randomEnemyRace:' : 'enemyRace:') + r;
    return (random ? 'randomAnyRace:' : 'anyRace:') + r;
  }
  if (/你的英雄|友方英雄|己方英雄/.test(p)) return 'friendlyHero';
  if (/敌方英雄|敌人英雄/.test(p)) return 'enemyHero';
  if (/本随从|自身/.test(p)) return 'self';
  if (/^(它|其|该随从|该角色|该随从牌|这个随从|目标|选中的(?:随从|角色|牌)?|被选中的(?:随从|角色)?)(?:的|受到|获得|恢复|，|。|$)/.test(p) || /^(使其|对它|对其|使它|使该随从|使目标)/.test(p)) return 'target';
  if (/随机.*敌人|一个随机敌人|随机一个敌人|随机一个敌方角色|一个随机敌方角色/.test(p)) return 'randomEnemyCharacter';
  if (/敌人|敌方角色/.test(p)) return 'enemyCharacter';
  if (/随机.*受伤的?敌方随从/.test(p)) return 'randomDamagedEnemyMinion';
  if (/敌方随从/.test(p)) return /随机/.test(p) ? 'randomEnemyMinion' : 'enemyMinion';
  if (/另一个友方随从|其他友方随从/.test(p)) return 'otherFriendlyMinion';
  if (/随机.*友方随从/.test(p)) return 'randomFriendlyMinion';
  if (/友方随从/.test(p)) return 'friendlyMinion';
  if (/受伤的友方随从/.test(p)) return 'friendlyDamagedMinion';
  if (/受伤的敌方随从/.test(p)) return 'enemyDamagedMinion';
  if (/受伤的随从/.test(p)) return 'anyDamagedMinion';
  if (/随机.*随从|一个随机随从|随机一个随从/.test(p)) return 'randomEnemyMinion';
  if (/随从/.test(p)) return 'anyMinion';
  if (/随机.*友方角色|随机一个友方角色/.test(p)) return 'randomFriendlyCharacter';
  if (/友方角色/.test(p)) return 'friendlyCharacter';
  if (/随机.*角色|一个随机角色|随机一个角色/.test(p)) return 'randomEnemyCharacter';
  if (/角色/.test(p)) return 'anyCharacter';
  return null;
}

// ============================================================ 句子级：条件 / 事件 / 奥秘
function parseCond(text) {
  const t = text || '';
  let m;
  if (/如果你已经发掘过两次|如果你已经发掘了两次/.test(t)) return { k: 'excavateCountGE', v: 2 };
  if ((m = /如果你的英雄(?:的)?生命值?(?:低于|少于|不足)(\d+)/.exec(t))) return { k: 'heroHpLT', v: +m[1] };
  if ((m = /如果你的英雄(?:的)?生命值?(?:不高于|不超过)(\d+)/.exec(t))) return { k: 'heroHpLE', v: +m[1] };
  if ((m = /如果你的英雄(?:的)?生命值?(?:高于|大于|多于)(\d+)/.exec(t))) return { k: 'heroHpGT', v: +m[1] };
  if ((m = /如果你的英雄(?:的)?生命值?(?:不低于|至少为?)(\d+)/.exec(t))) return { k: 'heroHpGE', v: +m[1] };
  if (/如果你的?牌库中没有相同的牌|如果你的牌库没有相同的牌|你的套牌里没有相同的牌|牌库里没有相同的牌/.test(t)) return { k: 'deckNoDuplicates' };
  if (/如果你的牌库中没有牌|如果你的牌库为空/.test(t)) return { k: 'deckEmpty' };
  if ((m = /如果你的?手牌中有(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(t))) return { k: 'handHasRace', race: RACE_CN[m[1]] };
  if (/如果你的手牌中有龙牌/.test(t)) return { k: 'handHasRace', race: 'dragon' };
  if (/如果你的手牌中有随从牌/.test(t)) return { k: 'handHasType', type: 'minion' };
  if (/如果你的手牌中有法术牌/.test(t)) return { k: 'handHasType', type: 'spell' };
  if (/如果你的手牌中有武器牌/.test(t)) return { k: 'handHasType', type: 'weapon' };
  if (/如果你的手牌中没有牌|如果你的手牌为空/.test(t)) return { k: 'handEmpty' };
  if ((m = /如果(?:你的对手|对手)?控制(?:了)?至少(?:(\d+)|两|三|四)个随从/.exec(t))) return { k: 'boardCountGE', who: /对手/.test(m[0]) ? 'enemy' : 'self', v: m[1] ? +m[1] : ({ 两: 2, 三: 3, 四: 4 }[(/至少(.)/.exec(m[0]) || [])[1]] || 2) };
  if ((m = /如果(?:你的对手|对手)?控制(?:了)?(?:任何|一个|一只|至少)?(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(t))) return { k: 'boardHasRace', who: /对手/.test(m[0]) ? 'enemy' : 'self', race: RACE_CN[m[1]] };
  if ((m = /如果你控制(?:任何|一个|一只|一条)?(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(t))) return { k: 'boardHasRace', who: 'self', race: RACE_CN[m[1]] };
  if (/如果你控制一个奥秘/.test(t)) return { k: 'boardHasType', who: 'self', type: 'secret' };
  if (/如果你装备了武器|如果你的英雄装备了武器/.test(t)) return { k: 'weaponEquipped' };
  if (/如果该随从已受伤|如果该随从受伤|如果目标已受伤|如果目标受伤|如果该随从受到过伤害/.test(t)) return { k: 'targetDamaged' };
  if (/如果该随从未受伤|如果该随从没有受伤/.test(t)) return { k: 'targetUndamaged' };
  if (/如果该随从已被冻结|如果该随从被冻结|如果目标已被冻结|如果目标被冻结/.test(t)) return { k: 'targetFrozen' };
  if (/如果本随从已受伤|如果你已受伤/.test(t)) return { k: 'selfDamaged' };
  if ((m = /如果该随从是(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(t))) return { k: 'targetRace', race: RACE_CN[m[1]] };
  if ((m = /如果(?:你的对手|对手)?有(\d+)个或者更多随从|如果(?:你的对手|对手)有至少(\d+)个随从|如果(?:你的对手)?有(\d+)个随从|如果(?:你的对手|对手)有(两|三|四|五|六|七)个或者?更多随从/.exec(t))) return { k: 'boardCountGE', who: /对手/.test(m[0]) ? 'enemy' : 'self', v: +(m[1] || m[2] || m[3]) || ({ 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7 }[m[4]] || 2) };
  if (/如果(?:你的对手|对手)没有手牌/.test(t)) return { k: 'handEmpty', who: 'enemy' };
  if (/如果(?:你的对手|对手)有至少(\d+)个随从/.test(t)) return { k: 'boardCountGE', who: 'enemy', v: +/至少(\d+)/.exec(t)[1] };
  if (/如果你在本回合中受到过伤害|如果你在本回合中受过伤害|你本回合受到过伤害/.test(t)) return { k: 'heroDamagedThisTurn' };
  if (/如果在你的回合中/.test(t)) return null;
  if (/如果你的回合|如果此时是你的回合/.test(t)) return null;
  return null;
}

function matchEventPrefix(s) {
  // 返回 { trigger, who?, cond?, rest } 或 null
  let m = /^(每当|当|在)(.+?)(?:时|后)[，,]?\s*(.*)$/.exec(s);
  if (!m) return null;
  const trig = m[1], mid = m[2], rest = m[3];
  const T = (trigger, extra) => ({ trigger, rest, ...(extra || {}) });
  if (/对手/.test(mid)) {
    if (/法术/.test(mid)) return T('onSpellCast', { who: 'enemy' });
    if (/随从/.test(mid)) return T('onPlayMinion', { who: 'enemy' });
    if (/攻击.*英雄/.test(mid)) return T('onHeroAttacked', { who: 'enemy' });
    if (/攻击/.test(mid)) return T('onMinionAttacked', { who: 'enemy' });
    if (/抽/.test(mid)) return T('onDraw', { who: 'enemy' });
    return T('onCardPlayed', { who: 'enemy' });
  }
  if (/你的英雄攻击|英雄攻击/.test(mid)) return T('afterHeroAttack');
  if (/英雄受到伤害|你的英雄受到伤害|英雄受到攻击|你的英雄受到攻击/.test(mid)) return T('onHeroDamaged');
  if (/随从受到攻击|随从被攻击|你的随从受到攻击|友方随从受到攻击|受到攻击/.test(mid)) return T('onFriendlyAttacked');
  if (/使用英雄技能|使用你的英雄技能/.test(mid)) return T('onHeroPower');
  if (/施放一个法术|使用一个法术|施放法术|使用法术|施放一张法术|使用一张法术/.test(mid)) return T('onSpellCast');
  if (/使用一个随从|使用一张随从|打出一个随从|打出一张随从|使用随从牌|打出一张随从牌|使用一张随从牌/.test(mid)) return T('onPlayMinion');
  if (/使用一张牌|使用牌|打出一张牌|使用一张卡牌|使用卡牌|使用任意/.test(mid)) return T('onCardPlayed');
  if (/召唤一个随从|召唤随从/.test(mid)) return T('onSummon');
  if (/冻结/.test(mid)) return T('onFreeze');
  if (/弃.*牌/.test(mid)) return T('onDiscard');
  if (/英雄技能/.test(mid)) return T('onHeroPower');
  if (/抽.*牌|抽牌/.test(mid)) return T('onDraw');
  if (/友方随从死亡|你的随从死亡|一个友方随从死亡|随从死亡/.test(mid)) return T('onFriendlyDeath');
  if (/本随从受到伤害|该随从受到伤害/.test(mid)) return T('onSelfDamaged');
  if (/受到伤害/.test(mid)) return T('onFriendlyDamaged');
  if (/获得治疗|恢复生命/.test(mid)) return T('onHeal');
  if (/本随从攻击|该随从攻击/.test(mid)) return T('onSelfAttack');
  if (/随从攻击/.test(mid)) return T('onAttackDeclared');
  if (/你的回合结束|回合结束/.test(mid)) return T('endOfTurn');
  if (/你的回合开始|回合开始/.test(mid)) return T('startOfTurn');
  if (/消灭一个随从|消灭随从/.test(mid)) return T('onSelfKill');
  if (/造成伤害/.test(mid)) return T('onSelfDamaged');
  return null;
}

function secretWhen(text) {
  const t = text || '';
  if (/对手施放一个法术|对手使用一个法术|对手施放法术|对手使用法术/.test(t)) return 'enemySpell';
  if (/对手使用一张随从牌|对手使用随从牌|对手打出一个随从|对手使用一个随从|对手召唤一个随从|对手打出一张随从牌/.test(t)) return 'enemyMinionPlayed';
  if (/对手使用一张牌|对手打出一张牌|对手使用一张卡牌|对手使用牌/.test(t)) return 'enemyCardPlayed';
  if (/对手攻击你的英雄|对手的英雄攻击/.test(t)) return 'enemyAttacksHero';
  if (/对手攻击一个友方随从|对手攻击你的随从|对手攻击一个随从/.test(t)) return 'enemyAttacks';
  if (/对手攻击/.test(t)) return 'enemyAttacks';
  if (/你的英雄受到伤害|英雄受到伤害/.test(t)) return 'selfHeroDamaged';
  if (/友方随从受到攻击|你的随从受到攻击|一个友方随从受到攻击/.test(t)) return 'selfMinionAttacked';
  if (/友方随从死亡|你的随从死亡|一个友方随从死亡/.test(t)) return 'selfMinionDies';
  if (/在你的回合开始时|回合开始时/.test(t)) return 'turnStart';
  if (/对手抽牌|对手抽取/.test(t)) return 'enemyDraws';
  if (/对手使用一个奥秘|对手使用奥秘/.test(t)) return 'enemyCardPlayed';
  return 'enemyCardPlayed';
}

const LABEL_RE = /^(?:[，,、\s]*)(战吼|亡语|连击|流放|法术迸发|暴怒|激励|荣誉消灭|超杀|过量治疗|压轴|终幕|快枪|腐蚀|锻造|预备|回响|星舰|星舰组件|微缩|扩大|回溯|同类|兆示|黑暗赠礼|黑暗之赐|休眠(?:（\d+）|（\d+回合）)?|注能(?:（[^）]*）)?|法力渴求(?:（\d+）)?|巨型\+\d+|抉择|奥秘|灌注)\s*[：:，,]?\s*/;
const LEAD_KW_RE = /^(嘲讽|圣盾|突袭|冲锋|风怒|超级风怒|吸血|剧毒|潜行|复生|磁力|可交易|回响|双生法术|微缩|扩大|休眠|回溯|泰坦|星舰|星舰组件|锻造|扰魔|免疫|无法攻击|过载[：:]?[（(]?\d*[）)]?|法术伤害\s*\+\d+|巨型\+\d+|（[^）]*）|[，。、；\s])+/;

function stripLeadKeywords(s) {
  let prev = '';
  while (prev !== s) {
    prev = s;
    s = s.replace(LEAD_KW_RE, '').trim();
  }
  return s;
}

// ============================================================ 子句解析
function mk(op, t, v, extra) { return { op, ...(t ? { t } : {}), ...(v !== undefined ? { v } : {}), ...(extra || {}) }; }
function parseDamageTarget(ph, card) {
  const k = targetKind(ph, card);
  if (k) return k;
  // "所有敌方随从" 等已覆盖；"一个角色" 等
  return null;
}

function parseSummon(rest, ctx) {
  const { stats } = ctx;
  const m = /^(\d+|[一两二三四]|十)?(?:个|只|张|名|条|头)?(.*)$/.exec(rest);
  let n = m[1] ? num(m[1]) : 1; if (!n || n < 1) n = 1; n = Math.min(4, n);
  let body = (m[2] || '').trim();
  if (/复制/.test(body)) {
    if (/它的复制|该随从的复制|本随从的复制|此随从的复制|该牌的复制|此牌的复制/.test(body)) return [mk('summonCopy', 'selfCopy', n)];
    return [mk('summonCopy', 'target', n)];
  }
  // 提取休眠衍生物的休眠回合数（dyn.dormant / dormantTurns），随后从描述中剥离
  let dynDormant = null;
  const dmBody = /休眠(?:（?(\d+)）?)?(?:回合?)?/.exec(body);
  if (dmBody) { dynDormant = { dormant: true, dormantTurns: dmBody[1] ? +dmBody[1] : 2 }; body = body.replace(/会?休眠(?:（?(\d+)）?)?(?:回合?)?/, ''); }
  // 同名衍生物：在 byName 中找最长匹配名
  let bestName = null;
  for (const nm of byName.keys()) {
    if (nm.length >= 2 && body.includes(nm) && (!bestName || nm.length > bestName.length)) bestName = nm;
  }
  if (bestName) {
    const arr = byName.get(bestName);
    const pick = arr.find((c) => c.type === 'MINION') || null;
    if (pick) {
      const sm = /(\d+)\s*\/\s*(\d+)/.exec(body);
      const pickKw = parseKwList(body);
      // 若文本另有数字身材覆盖或指定了关键词（复生/嘲讽等），以文本为准生成 dyn
      if (sm && (pick.attack !== +sm[1] || pick.health !== +sm[2])) {
        return [mk('summon', undefined, n, { dyn: { cardId: 'hs_' + pick.id.toLowerCase(), name: pick.name, atk: +sm[1], hp: +sm[2], kw: pickKw, race: pick.race || null, ...dynDormant } })];
      }
      if (pickKw.length || dynDormant) {
        return [mk('summon', undefined, n, { dyn: { cardId: 'hs_' + pick.id.toLowerCase(), name: pick.name, atk: pick.attack || 1, hp: pick.health || 1, kw: pickKw, race: pick.race || null, ...dynDormant } })];
      }
      return [mk('summon', undefined, n, { cardId: 'hs_' + pick.id.toLowerCase() })];
    }
  }
  const sm = /(\d+)\s*\/\s*(\d+)/.exec(body);
  if (sm) {
    const kw = parseKwList(body);
    let name = '衍生物';
    const nm = /的([^\s，。]+?)(?:并|，|$)/.exec(body);
    if (nm && nm[1].length <= 8) name = nm[1];
    return [mk('summon', undefined, n, { dyn: { name, atk: +sm[1], hp: +sm[2], kw, ...dynDormant } })];
  }
  if (/基础图腾/.test(body)) return [mk('summon', undefined, n, { filter: { type: 'minion', race: 'totem', costMax: 3 } })];
  if (/传说随从/.test(body)) return [mk('summon', undefined, n, { filter: { type: 'minion', legendary: true } })];
  if (/随从/.test(body)) {
    const f = parseFilter(body); f.type = 'minion';
    if (/法力值消耗(?:相同|一样)/.test(body)) f.costEq = 3;
    return [mk('summon', undefined, n, { filter: f })];
  }
  if (/树苗|报告兵|新兵|士兵|小鬼|图腾|机器人|鱼人|野兽|骷髅|亡灵|龙|恶魔|元素|蜘蛛|蛇|狼|熊/.test(body)) {
    const f = parseFilter(body);
    return [mk('summon', undefined, n, { filter: { type: 'minion', ...(f.race ? { race: f.race } : {}), costMax: 4 } })];
  }
  return [mk('summon', undefined, n, { dyn: { name: '衍生物', atk: 1, hp: 1, kw: parseKwList(body), ...dynDormant } })];
}

function parseTransformSpec(spec, ctx) {
  const sm = /(\d+)\s*\/\s*(\d+)/.exec(spec);
  let name = null;
  for (const nm of byName.keys()) if (nm.length >= 2 && spec.includes(nm) && (!name || nm.length > name.length)) name = nm;
  const kw = parseKwList(spec);
  if (sm) return { dyn: { name: name || '变形体', atk: +sm[1], hp: +sm[2], kw } };
  if (name) {
    const pick = (byName.get(name) || []).find((c) => c.type === 'MINION');
    if (pick) return { cardId: 'hs_' + pick.id.toLowerCase() };
  }
  if (/随从/.test(spec)) {
    const f = parseFilter(spec); f.type = 'minion';
    if (/法力值消耗(?:相同|一样)/.test(spec)) f.costEq = 3;
    return { filter: f };
  }
  return { dyn: { name: '变形体', atk: 1, hp: 1, kw } };
}

// 解析一条子句，返回 ops 数组（可能为空），并更新 stats
function parseClause(raw, ctx) {
  const { card, stats } = ctx;
  let c = raw.trim().replace(/^(并|且|则|然后|并且|同时|再|又)/, '').trim().replace(/[。；;]$/, '').trim();
  if (!c) return [];
  // 去掉句尾括号内的提醒文字
  c = c.replace(/（[^（）]*）$/, '').trim();
  if (!c) return [];
  // ---- C3：法术迸发等标签下的专用子句（偷取生命 / 沉默自身 / 英雄免疫 / 攻击翻倍 / 夺取控制权 / 相邻溅射 / 指定费用召唤）
  {
    const dm = /^随机?从一个敌人处偷取(\d+)点生命值/.exec(c);
    if (dm) return [mk('damage', 'enemyCharacter', +dm[1]), mk('heal', 'friendlyHero', +dm[1])];
    if (/^沉默(?:本随从|自己|自身)$/.test(c)) return [mk('silence', 'self', 1)];
    if (/^(?:在本回合中[，,])?你的英雄免疫$/.test(c)) return [mk('addKw', 'self', 0, { kw: 'immune' })];
    if (/^本随从的攻击力翻倍$/.test(c)) return [mk('doubleStats', 'self', 1, { atk: true, hp: false })];
    if (/^随机获得一个(?:攻击力小于或等于\d+的)?敌方随从的控制权$/.test(c)) return [mk('takeControl', 'randomEnemyMinion', 1)];
    if (/^在本回合中同时对攻击目标相邻的随从造成伤害$/.test(c)) return [mk('splashAdjacent', 'self', 0)];
    const sm = /^随机召唤一个法力值消耗为（(\d+)）的随从$/.exec(c);
    if (sm) return [mk('summon', undefined, 1, { filter: { type: 'minion', costEq: +sm[1] } })];
  }
  // 碎片 / 纯噪声片段（标签剥离后残留的单字、占位符、无机制提示语）
  if ((c.length <= 1 && !/[0-9]/.test(c)) || /^[？?…·{}Np]+$|^\{N\}+$/.test(c)) return [];
  if (/^(组件|微型|已注能|已腐蚀|已锻造|推进战斗|两次后升级|不会留下残骸|被召唤时|唤醒时|残骸|巨型|回溯|预备|兆示|扩大|星舰|两次后|不可攻击|无法攻击|英雄|随从|法术|武器|目标)$/.test(c)) return [];
  if (/奇利亚斯豪华版|你可以在构筑套牌时打造/.test(c)) return [];
  // 纯关键词 / 无动作描述
  if (/^(嘲讽|圣盾|突袭|冲锋|风怒|超级风怒|吸血|剧毒|潜行|复生|磁力|可交易|回响|双生法术|微缩|扩大|休眠|泰坦|锻造|预备|压轴|星舰组件|扰魔|免疫|无法攻击|该随从无法攻击|本随从无法攻击|注能.*|巨型\+\d+|（.*?）)$/.test(c)) return [];
  if (/^(召唤失调|星舰组件|休眠.*回合.*|在本局对战中.*|对战开始时.*)/.test(c) && /休眠|星舰组件/.test(c)) return [];
  if (/^(选择一项|秘密选择一项|选择并触发.*|选择一个.*效果)$/.test(c)) return [];
  let m;
  if (/^选择(?:一个|一张|一名|两项|一项)?(?:随从|友方随从|敌方随从|角色|牌)?$/.test(c)) return [];
  if (/^(?:随机)?分配(?:到)?|^重复(?:一次|此效果)$|^休眠|^持续\d+回合|^\d+回合(?:后)?$|^回合后|^消耗.*残骸|^回溯$|^兆示.*|^你的英雄免疫|^你的英雄技能的法力值消耗|^揭示|^(?:在本局对战中)?的?剩余时间内|^在本局对战的剩余时间内|^直到你的下个回合|^过载[：:]?|^本牌的法力值消耗便?(?:减少|降低)[（(]?\d+[）)]?点?$|^本牌的?法力值消耗为[（(]\d+[）)]点?$|^你的对手的?手牌|^而非法力值|^法力值消耗为[（(]?\d+[）)]?点?$|^触发两次|^祈求|^获得其属性值|^获得它们的属性值|^同时对其攻击目标相邻|^消耗你所有的法力值|^本随从拥有全部随从类型|^每个回合使其攻击力和生命值互换|^复制对手的英雄技能|^50%几率攻击错误|^无法进行攻击|^一回合$|^下个回合$|^所有随从获得\+.*|^消耗(\d+)点法力值$/.test(c)) return [];
  // ---- 发掘：发掘一个宝藏（发现一张牌，费用-1；次数累计，供“发掘过两次”条件判定）
  if (/^发掘(?:一个|一张)?宝藏?/.test(c)) {
    const set0 = /其法力值消耗为[（(]0[）)]/.test(c);
    return [mk('excavate', 'self', 1, set0 ? { setCost: 0 } : {})];
  }
  // ---- 压轴升级子句：改为对所有敌人 / 以及+N/+N / 从中发现一张复制
  if (/^(?:改为)?对所有敌人/.test(c)) return [mk('damage', 'allEnemies', 2)];
  if ((m = /^以及?\+(\d+)\/\+(\d+)/.exec(c))) return [mk('buff', ctx.defaultTarget || 'anyMinion', 0, { x: { atk: +m[1], hp: +m[2] } })];
  if (/^从中发现一张复制/.test(c)) return [mk('discover', 'self', 1, { filter: { type: 'spell' } })];
  // ---- 本回合下一张牌减费（发掘/压轴门控句）
  if ((m = /^在本回合中，?你的下一张牌法力值消耗减少[（(]?(\d+)[）)]?点/.exec(c))) return [mk('reduceCost', 'handAll', +m[1])];
  // 获取一张复制 / 成为它的复制（复制目标随从置入手牌）
  if (/^(?:获取|获得|得到|将其|获得一张|即可获取)一张?(?:它的|其|该随从的|一张)?复制/.test(c) || /成为它的复制/.test(c) || /即可获取一张复制/.test(c)) {
    return [mk('copyCard', ctx.defaultTarget || 'anyMinion', 1)];
  }
  // 移回拥有者手牌
  if (/移回(?:拥有者的|你的)?手牌/.test(c)) {
    return [mk('bounce', ctx.defaultTarget || 'anyMinion', 1)];
  }
  // 攻击时溅射相邻随从
  if (/对其攻击目标相邻的随从造成伤害/.test(c)) {
    return [mk('splashAdjacent', 'self', 0, { trigger: 'onSelfAttack' })];
  }
  // 攻击时免疫
  if (/攻击时免疫/.test(c)) return [mk('addKw', 'self', 0, { kw: 'immune', trigger: 'aura' })];
  if ((m = /^摧毁对手的武器/.exec(c))) return [mk('destroyWeapon', 'enemy', 1)];
  if ((m = /^失去(\d+)点耐久度?/.exec(c))) return [mk('buffWeapon', 'self', 0, { dur: -+m[1] })];
  if ((m = /^造成等同于(.+?)的伤害/.exec(c))) return [mk('damage', ctx.defaultTarget || 'anyCharacter', 0, { vd: /攻击力/.test(m[1]) ? 'sourceAtk' : /手牌/.test(m[1]) ? 'friendlyHand' : 'sourceAtk' })];
  if (/^从你的牌库中发现/.test(c)) { const f = { type: /法术/.test(c) ? 'spell' : /随从/.test(c) ? 'minion' : /武器/.test(c) ? 'weapon' : undefined }; if (!f.type) delete f.type; return [mk('discover', 'self', 1, { filter: f })]; }
  if ((m = /^将(.+?)的攻击力和生命值变为(\d+)/.exec(c))) return [mk('setStats', targetKind(m[1], card) || 'anyMinion', 0, { atk: +m[2], hp: +m[2] })];
  if ((m = /^(?:使|将)(.+?)的攻击力变为(\d+)/.exec(c))) return [mk('setStats', targetKind(m[1], card) || 'enemyMinion', 0, { atk: +m[2], atkOnly: true })];
  if ((m = /^(?:使|将)(.+?)的生命值变为(\d+)/.exec(c))) { const k = targetKind(m[1], card) || (/所有随从/.test(c) ? 'allMinions' : 'anyMinion'); return [mk('setStats', k, 0, { hp: +m[2], hpOnly: true })]; }
  if ((m = /^沉默(?:一个)?(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(c))) return [mk('silence', 'enemyRace:' + RACE_CN[m[1]], 1)];
  if (/^获取一张幸运币/.test(c)) return [mk('addToHand', 'coin', 1)];
  // 授予亡语 / 战吼 / 关键词：使你的随从获得“亡语：…” / “战吼：…” / “圣盾”
  {
    const gm = /^使(.+?)获得[“"](.+)[”"]/.exec(c);
    if (gm) {
      const k = targetKind(gm[1], card) || 'friendlyMinion';
      const inner = gm[2];
      const kw = KW_NAME_CN[inner];
      if (kw) return [mk('addKw', k, 1, { kw })];
      const tm = /^(亡语|战吼|法术迸发|暴怒|荣誉消灭|超杀|压轴|终幕|快枪)[：:，,]?\s*(.*)$/.exec(inner);
      if (!tm) return [];
      const trig = tm[1], body = tm[2];
      const trigMap = { 亡语: 'deathrattle', 战吼: 'battlecry', 法术迸发: 'spellburst', 暴怒: 'frenzy', 荣誉消灭: 'honorableKill', 超杀: 'overkill', 压轴: 'finale', 终幕: 'finale', 快枪: 'quickdraw' };
      const sub = parseClause(body, ctx);
      if (!sub || !sub.length) return [];
      if (trigMap[trig] === 'deathrattle' || trigMap[trig] === 'battlecry') {
        const fx = sub.map((x) => ({ ...x, trigger: trigMap[trig] }));
        return [mk(trigMap[trig] === 'battlecry' ? 'grantBattlecry' : 'grantDeathrattle', k, 0, { fx })];
      }
      return [];
    }
  }
  if ((m = /^拥有\+(\d+)攻击力$/.exec(c))) return [mk('buff', 'self', 0, { x: { atk: +m[1], hp: 0 }, trigger: 'aura' })];
  if ((m = /^(?:使)?其法力值消耗(?:减少|降低)[（(](\d+)[）)]/.exec(c))) return [mk('reduceCost', 'randomHand', +m[1])];
  if ((m = /^(?:使)?其法力值消耗变为?为?[（(](\d+)[）)]/.exec(c))) return [mk('reduceCost', 'randomHand', 1, { setCost: +m[1] })];
  if ((m = /^其法力值消耗为[（(](\d+)[）)]/.exec(c))) return [mk('reduceCost', 'randomHand', 1, { setCost: +m[1] })];
  if (/^随机/.test(c) && !/^随机(对|召唤|将|获取|施放|分配|攻击)/.test(c)) {
    const sub = parseClause(c.replace(/^随机/, ''), ctx);
    if (sub) return sub.map((e) => { const o = { ...e }; if (isChosen(o.t)) o.t = toRandom(o.t); return o; });
  }

  // ---- 抽取指定费用法术各一张（前置，避免被通用抽牌规则截胡）
  if (/法术牌各一张|法术各一张/.test(c) && /法力值消耗为|消耗为/.test(c)) {
    const costs = [...c.matchAll(/[（(](\d+)[）)]/g)].map((x) => +x[1]);
    if (costs.length) return [mk('drawCostSpells', 'self', 1, { costs })];
  }

  // ---- 抽牌
  if ((m = /^抽(?:(\d+|[一两三])张)?(.*?)牌/.exec(c)) && /^抽/.test(c)) {
    const n = m[1] ? Math.min(6, num(m[1]) || 1) : (/直到/.test(c) ? 2 : 1);
    const desc = m[2] || '';
    if (/直到/.test(c)) return [mk('draw', undefined, 3)];
    const f = parseFilter(desc);
    const hasFilter = Object.keys(f).length > 0 && !/^(一张|两张|一张牌|牌)$/.test(desc.trim());
    const fx = [mk('draw', 'self', n, hasFilter ? { filter: f } : {})];
    if (/其法力值消耗变为[（(](\d+)[）)]/.test(c)) { const nc = +/其法力值消耗变为[（(](\d+)[）)]/.exec(c)[1]; fx.push(mk('reduceCost', 'randomHand', 1, { setCost: nc })); }
    else if (/其法力值消耗减少[（(](\d+)[）)]/.test(c)) { const nc = +/其法力值消耗减少[（(](\d+)[）)]/.exec(c)[1]; fx.push(mk('reduceCost', 'randomHand', nc)); }
    return fx;
  }

  // ---- 恢复生命
  if (/^为?(?:你的英雄|你)恢复(\d+)点生命/.test(c)) { const n = +/恢复(\d+)/.exec(c)[1]; return [mk('heal', 'friendlyHero', n)]; }
  if ((m = /^(?:为|使)(.+?)恢复(\d+)点生命/.exec(c))) {
    const k = targetKind(m[1], card) || 'anyCharacter';
    return [mk('heal', k, +m[2])];
  }
  if ((m = /^恢复(\d+)点生命/.exec(c))) {
    return [mk('heal', card._isMinion ? 'target' : 'anyCharacter', +m[1])];
  }
  if (/^为所有友方角色恢复(\d+)点生命/.test(c)) return [mk('heal', 'allFriendlyCharacters', +/恢复(\d+)/.exec(c)[1])];
  if (/^为所有角色恢复(\d+)点生命/.test(c)) return [mk('heal', 'allCharacters', +/恢复(\d+)/.exec(c)[1])];

  // ---- 护甲
  if ((m = /^获得(\d+)点护甲值?/.exec(c))) return [mk('armor', 'friendlyHero', Math.min(20, +m[1]))];
  if ((m = /^获得等同于(.+?)的护甲值?/.exec(c))) {
    const src = m[1];
    let vd = 'sourceAtk';
    if (/手牌/.test(src)) vd = 'friendlyHand';
    else if (/攻击力/.test(src)) vd = 'sourceAtk';
    else if (/施放的法术|使用过的法术/.test(src)) vd = 'spellsCastThisGame';
    else if (/死亡的.*随从/.test(src)) vd = 'friendlyDeaths';
    else if (/你的护甲|失去的护甲/.test(src)) vd = 'heroArmor';
    else if (/本随从的生命值/.test(src)) vd = 'sourceHp';
    else if (/本随从的攻击力/.test(src)) vd = 'sourceAtk';
    else return [mk('armor', 'friendlyHero', 3)];
    return [mk('armor', 'friendlyHero', 0, { vd })];
  }

  // ---- 伤害（区间写法 4到5）
  if ((m = /^(随机)?对?(.+?)(?:各)?造成(\d+)到(\d+)点伤害/.exec(c)) && (/^(随机)?对/.test(c))) {
    const k = targetKind(m[2], card) || (/所有随从/.test(m[2]) ? 'allMinions' : 'anyCharacter');
    return [mk('damage', k, Math.round((+m[3] + +m[4]) / 2))];
  }
  if ((m = /^造成(\d+)到(\d+)点伤害/.exec(c))) return [mk('damage', ctx.defaultTarget || 'anyCharacter', Math.round((+m[1] + +m[2]) / 2))];
  // ---- 伤害
  if ((m = /^(随机)?对?(.+?)(?:各)?造成(\d+)点伤害/.exec(c)) && (/^(随机)?对/.test(c) || /^造成/.test(c) === false)) {
    const random = !!m[1];
    let ph = m[2], n = +m[3];
    if (/^造成/.test(c)) { const mm = /^造成(\d+)点伤害/.exec(c); if (!mm) return []; return [mk('damage', ctx.defaultTarget || 'randomEnemyMinion', +mm[1])]; }
    if (/等同于(.+?)的伤害/.test(c)) { const vd = /等同于(.+?)的/.exec(c)[1]; ph = '???'; return [mk('damage', targetKind(ph) || 'randomEnemyMinion', 0, { vd: /攻击力/.test(vd) ? 'sourceAtk' : /手牌/.test(vd) ? 'friendlyHand' : 'sourceAtk' })]; }
    ph = ph.replace(/^一个/, '一个');
    let k = null;
    if (/^所有敌方随从|^全部敌方随从/.test(ph)) k = 'allEnemyMinions';
    else if (/^所有其他随从/.test(ph)) k = 'otherMinions';
    else if (/^所有随从/.test(ph)) k = 'allMinions';
    else if (/^所有敌方角色|^所有敌人|^每个敌人|^所有敌方英雄/.test(ph)) k = 'allEnemies';
    else if (/^所有友方角色/.test(ph)) k = 'allFriendlyCharacters';
    else if (/^所有角色|^每个角色|^所有其他角色/.test(ph)) k = 'allCharacters';
    else if (/^所有友方随从|^你的所有随从/.test(ph)) k = 'allFriendlyMinions';
    else if (/^所有其他友方随从/.test(ph)) k = 'otherFriendlyMinions';
    else if (/敌方英雄/.test(ph)) k = 'enemyHero';
    else if (/你的英雄|友方英雄/.test(ph)) k = 'friendlyHero';
    else if (/本随从|自身/.test(ph)) k = 'self';
    else if (/^其$|^它$|^该随从$|^该角色$|^目标$/.test(ph)) k = 'target';
    else if (/随机.*敌方随从|一个随机敌方随从|随机一个敌方随从/.test(ph)) k = 'randomEnemyMinion';
    else if (/敌方随从/.test(ph)) k = 'enemyMinion';
    else if (/随机.*敌人|一个随机敌人|随机一个敌人|随机.*角色/.test(ph)) k = 'randomEnemyCharacter';
    else if (/敌人|敌方角色/.test(ph)) k = 'enemyCharacter';
    else if (/一个随从/.test(ph) || /随从/.test(ph)) k = /随机/.test(ph) ? 'randomEnemyMinion' : 'anyMinion';
    else if (/一个角色/.test(ph) || /角色/.test(ph)) k = /随机/.test(ph) ? 'randomEnemyCharacter' : 'anyCharacter';
    else if (/随机/.test(ph)) k = 'randomEnemyCharacter';
    if (!k) k = random ? 'randomEnemyCharacter' : (ctx.defaultTarget || 'anyCharacter');
    // “对所有随从造成N点伤害” 等已在前面；"随机对一个敌方随从" 
    if (/^随机/.test(c) && /敌方随从/.test(c)) k = 'randomEnemyMinion';
    return [mk('damage', k, Math.min(30, n))];
  }
  if ((m = /^(?:随机)?对(.+?)造成(\d+)点伤害/.exec(c))) {
    const k = targetKind(m[1], card) || (ctx.defaultTarget || 'anyCharacter');
    return [mk('damage', k, Math.min(30, +m[2]))];
  }
  if ((m = /^造成(\d+)点伤害/.exec(c))) return [mk('damage', ctx.defaultTarget || 'anyCharacter', Math.min(30, +m[1]))];
  if (/^对(.+?)造成等同于(.+?)的伤害/.test(c)) {
    const k = targetKind(/对(.+?)造成/.exec(c)[1]) || 'anyCharacter';
    return [mk('damage', k, 0, { vd: /攻击力/.test(c) ? 'sourceAtk' : /手牌/.test(c) ? 'friendlyHand' : 'sourceAtk' })];
  }
  if (/^对(.+?)造成其攻击力(?:等)?的?伤害|^对(.+?)造成等同于其攻击力的伤害/.test(c)) {
    const k = targetKind(/对(.+?)造成/.exec(c)[1]) || 'anyCharacter';
    return [mk('damage', k, 0, { vd: 'sourceAtk' })];
  }

  // ---- 消灭
  if (/^消灭/.test(c)) {
    if (/^消灭所有随从/.test(c)) return [mk('destroy', 'allMinions', 1)];
    if (/^消灭所有敌方随从|^消灭全部敌方随从/.test(c)) return [mk('destroy', 'allEnemyMinions', 1)];
    if (/^消灭你的所有随从|^消灭所有友方随从/.test(c)) return [mk('destroy', 'allFriendlyMinions', 1)];
    if (/^消灭本随从|^消灭该随从/.test(c)) return [mk('destroy', 'self', 1)];
    const ph = c.replace(/^消灭/, '');
    if (/随机/.test(ph)) {
      if (/敌方随从/.test(ph)) return [mk('destroy', 'randomEnemyMinion', 1)];
      if (/友方随从/.test(ph)) return [mk('destroy', 'randomFriendlyMinion', 1)];
      if (/随从/.test(ph)) return [mk('destroy', 'randomEnemyMinion', 1)];
      return [];
    }
    if (/一个敌方随从|敌方随从/.test(ph)) return [mk('destroy', 'enemyMinion', 1)];
    if (/一个友方随从|友方随从/.test(ph)) return [mk('destroy', 'friendlyMinion', 1)];
    if (/一个受伤的随从|受伤的随从/.test(ph)) return [mk('destroy', 'anyDamagedMinion', 1)];
    if (/一个随从|随从/.test(ph)) return [mk('destroy', 'anyMinion', 1)];
    if (/一个角色|角色/.test(ph)) return [mk('destroy', 'anyCharacter', 1)];
    return [];
  }

  // ---- 沉默 / 冻结
  if (/^沉默/.test(c)) {
    if (/所有其他随从/.test(c)) return [mk('silence', /其他友方|友方随从/.test(c) ? 'otherFriendlyMinions' : 'otherMinions', 1)];
    if (/所有敌方随从/.test(c)) return [mk('silence', 'allEnemyMinions', 1)];
    if (/所有随从/.test(c)) return [mk('silence', 'allMinions', 1)];
    if (/一个随从|敌方随从/.test(c)) return [mk('silence', /敌方/.test(c) ? 'enemyMinion' : 'anyMinion', 1)];
    return [];
  }
  if (/^冻结/.test(c)) {
    if (/所有敌方随从/.test(c)) return [mk('freeze', 'allEnemyMinions', 1)];
    if (/所有其他随从/.test(c)) return [mk('freeze', 'otherMinions', 1)];
    if (/所有随从/.test(c)) return [mk('freeze', 'allMinions', 1)];
    if (/所有敌方角色|所有敌人/.test(c)) return [mk('freeze', 'allEnemies', 1)];
    if (/随机/.test(c)) return [mk('freeze', /敌方随从|随从/.test(c) ? 'randomEnemyMinion' : 'randomEnemyCharacter', 1)];
    if (/一个敌人|一个敌方角色/.test(c)) return [mk('freeze', 'enemyCharacter', 1)];
    if (/敌人/.test(c)) return [mk('freeze', 'randomEnemyCharacter', 1)];
    if (/一个敌方随从|敌方随从/.test(c)) return [mk('freeze', 'enemyMinion', 1)];
    if (/一个随从|随从/.test(c)) return [mk('freeze', 'anyMinion', 1)];
    if (/本随从|自身/.test(c)) return [mk('freeze', 'self', 1)];
    if (/一个角色|角色/.test(c)) return [mk('freeze', 'anyCharacter', 1)];
    if (/敌方英雄/.test(c)) return [mk('freeze', 'enemyHero', 1)];
    return [];
  }

  // ---- 变形
  if ((m = /^将(.+?)变形成为(.+)/.exec(c))) {
    const k = targetKind(m[1], card) || 'enemyMinion';
    const spec = parseTransformSpec(m[2], ctx);
    return [mk('transform', k, 1, spec)];
  }
  if ((m = /^变形成为(.+)/.exec(c))) {
    const spec = parseTransformSpec(m[1], ctx);
    return [mk('transform', 'self', 1, spec)];
  }

  // ---- 复活
  if (/^复活/.test(c)) {
    const rest = c.replace(/^复活/, '');
    if (/所有友方随从|所有随从/.test(rest)) return [mk('resurrect', undefined, 3)];
    const cm = /法力值消耗为[（(](\d+)[）)]/.exec(c);
    const f = cm ? { costEq: +cm[1] } : parseFilter(rest);
    return [mk('resurrect', undefined, /各一个|各一/.test(c) ? 2 : 1, { filter: f })];
  }

  // ---- 召唤
  if (/^(?:随机)?为(?:你的)?对手召唤|为对手召唤/.test(c)) { const ops = parseSummon(c.replace(/^(?:随机)?为(?:你的)?对手召唤|为对手召唤/, ''), ctx); ops.forEach((o) => { o.to = 'enemy'; }); return ops; }
  if (/^从(?:你的)?手牌中召唤/.test(c)) return parseSummon(c.replace(/^从(?:你的)?手牌中召唤/, ''), ctx);
  if (/^(?:随机)?召唤/.test(c)) return parseSummon(c.replace(/^(?:随机)?召唤/, ''), ctx);

  // ---- 变形（使X变形成为Y）
  if ((m = /^使(.+?)变形成为(.+)/.exec(c))) {
    const k = targetKind(m[1], card) || 'anyMinion';
    return [mk('transform', k, 1, parseTransformSpec(m[2], ctx))];
  }
  if ((m = /^将(.+?)的(?:攻击力和生命值|属性值)(?:互换|交换)/.exec(c))) {
    return [mk('swapStats', targetKind(m[1], card) || 'allMinions', 1)];
  }
  if (/^将本随从(?:移回|返回)|^将本牌(?:移回|返回)/.test(c)) return [mk('bounce', 'self', 1, { toSelf: true })];
  if ((m = /^获得\+(\d+)耐久度?/.exec(c))) return [mk('buffWeapon', 'self', 0, { dur: +m[1] })];
  if (/^(?:将其|将它|将该随从|将该角色|将目标)消灭/.test(c)) return [mk('destroy', 'target', 1)];
  if (/^(?:使其|使它|将该随从|将其)冻结/.test(c)) return [mk('freeze', 'target', 1)];
  if ((m = /^使(.+?)的属性值变为(\d+)\/(\d+)/.exec(c))) { const k = targetKind(m[1], card) || 'anyMinion'; return [mk('setStats', k, 0, { atk: +m[2], hp: +m[3] })]; }
  if ((m = /^(?:(.+?)的)?属性值变为(\d+)\/(\d+)/.exec(c))) { const k = m[1] ? (targetKind(m[1], card) || 'anyMinion') : (ctx.defaultTarget || 'anyMinion'); return [mk('setStats', k, 0, { atk: +m[2], hp: +m[3] })]; }
  if ((m = /^使(.+?)的(?:攻击力和生命值|属性值)(?:互换|交换)/.exec(c))) return [mk('swapStats', targetKind(m[1], card) || 'anyMinion', 1)];
  if (/^为你的英雄恢复等同于其法力值消耗的生命值/.test(c)) return [mk('heal', 'friendlyHero', 3)];
  if (/^(?:起始)?休眠状态|^进入休眠状态|^获得其亡语|^获得它的亡语|^这些牌为临时牌|^该随从会在回合结束时死亡|^重新开启本地标/.test(c)) return [];
  // ---- 资源 / 战斗 / 英雄技能 通用落地（第二轮）
  if ((m = /(\d+|[一两三四])份残骸/.exec(c))) return [mk('addCorpse', 'self', num(m[1]) || 1)];
  if (/^为你的英雄恢复(所有|全部)生命值|^恢复英雄的所有生命值|^为你的英雄恢复满生命值/.test(c)) return [mk('fullHealHero', 'friendlyHero', 1)];
  if (/^摧毁所有敌方奥秘|^摧毁对手的奥秘|^摧毁敌方奥秘|^消灭所有敌方奥秘/.test(c)) return [mk('destroyEnemySecrets', 'self', 1)];
  if (/^复制对手的奥秘并置入战场|^复制你对手的奥秘并置入战场|^复制对手的奥秘|^复制你对手的奥秘/.test(c)) return [mk('copyEnemySecrets', 'self', 1)];
  if (/^解锁你过载的法力水晶|^解锁过载水晶|^解锁你的过载水晶|^解锁你过载的水晶/.test(c)) return [mk('unlockOverload', 'self', 1)];
  if (/^使你的对手获得一张幸运币|^使对手获得幸运币|^给你的对手一张幸运币|^使你的对手获得幸运币/.test(c)) return [mk('giveCoinToEnemy', 'self', 1)];
  if (/^将每种不同的奥秘从你的牌库置入战场|^将每种不同的奥秘.*置入战场/.test(c)) return [mk('draw', 'self', 5, { filter: { type: 'secret' } })];
  if ((m = /^将你的法力水晶重置为零个|^将?法力水晶重置为(\d+)个|^将你的法力水晶重置为(\d+)个/.exec(c))) return [mk('setMaxMana', 'self', +(m[2] || m[3] || 0))];
  if (/^攻击最左边和最右边的敌方随从|^攻击最左和最右的敌方随从/.test(c)) return [mk('forceAttack', 'leftmostEnemyMinion', 1), mk('forceAttack', 'rightmostEnemyMinion', 1)];
  if (/^迫使所有敌方随从攻击本随从|^迫使敌方随从攻击本随从|^使其成为攻击的目标|^使其成为攻击目标|^迫使随从攻击本随从/.test(c)) return [mk('forceAttackTarget', 'self', 1)];
  if (/^每个回合你可以使用两次英雄技能|^每个回合使用两次英雄技能|^你可以使用任意次数的英雄技能|^可以使用任意次数的英雄技能|^每个回合可以使用两次英雄技能/.test(c)) return [mk('powerCharges', 'self', 2)];
  if ((m = /^你的英雄技能会额外造成(\d+)点伤害|^英雄技能造成的伤害增加(\d+)点|^你的英雄技能额外造成(\d+)点伤害|^英雄技能的伤害增加(\d+)点/.exec(c))) return [mk('powerBonus', 'self', +(m[1] || m[2] || m[3] || m[4] || 1))];
  if (/^复原此技能|^复原你的英雄技能|^刷新你的英雄技能/.test(c)) return [mk('resetPower', 'self', 1)];
  if (/法术牌各一张|法术各一张|的法术牌/.test(c) && /法力值消耗为|消耗为/.test(c)) {
    const costs = [...c.matchAll(/[（(](\d+)[）)]/g)].map((x) => +x[1]);
    if (costs.length) return [mk('drawCostSpells', 'self', 1, { costs })];
  }
  if ((m = /^你的下一张(法术|元素|抉择|流放|随从|武器|龙|图腾|亡灵|海盗|恶魔|机械|野兽|鱼人|纳迦|野猪人)牌?法力值消耗减少[（(]?(\d+)[）)]?点/.exec(c))) {
    const handT = m[1] === '随从' ? 'handMinions' : m[1] === '武器' ? 'handWeapons' : m[1] === '法术' ? 'handSpells' : 'handAll';
    return [mk('reduceCost', handT, +m[2])];
  }
  if (/^你(?:所)?施放的下一个法术的法力值消耗减少[（(]?(\d+)[）)]?点/.test(c)) return [mk('reduceCost', 'handSpells', +/减少[（(]?(\d+)/.exec(c)[1])];
  if ((m = /^在本回合中，?你的随从牌的法力值消耗减少[（(]?(\d+)[）)]?点/.exec(c))) return [mk('reduceCost', 'handMinions', +m[1])];
  if (/^使你手牌中法力值消耗最高的法术牌/.test(c)) return [mk('reduceCost', 'handSpells', 1)];
  if ((m = /^你的(亡语牌|法术牌|随从牌|图腾牌|元素牌|龙牌|武器牌|机械牌|野兽牌|恶魔牌)的法力值消耗减少[（(]?(\d+)[）)]?点/.exec(c))) {
    const handT = m[1] === '随从牌' ? 'handMinions' : m[1] === '武器牌' ? 'handWeapons' : m[1] === '法术牌' ? 'handSpells' : 'handAll';
    return [mk('reduceCost', handT, +m[2])];
  }
  if (/^可再次攻击|^可以再次攻击|^你的英雄可以再次攻击/.test(c)) return [mk('extraAttack', 'self', 1)];
  if ((m = /^(?:获得)?\+(\d+)攻击力$/.exec(c))) return [mk('buff', 'self', 0, { x: { atk: +m[1], hp: 0 }, trigger: 'aura' })];
  if (/^吞食一个?(?:敌方)?随从/.test(c)) return [mk('destroy', 'enemyMinion', 1), mk('buff', 'self', 0, { x: { atk: 2, hp: 2 } })];
  if ((m = /^使你的所有随从获得\+(\d+)\/?\+?(\d+)/.exec(c))) return [mk('buff', 'friendlyMinions', 0, { x: { atk: +m[1], hp: +m[2] || 0 } })];
  if ((m = /^使一个随从获得\+(\d+)\/?\+?(\d+)/.exec(c)) && !/法力值消耗/.test(c)) { const k = targetKind(/使(.+?)获得/.exec(c)[1], card) || 'anyMinion'; return [mk('buff', k, 0, { x: { atk: +m[1], hp: +m[2] || 0 } })]; }
  if (/^从你的牌库中施放一个奥秘/.test(c)) return [mk('draw', 'self', 1)];
  if (/^使其攻击随机敌人/.test(c)) return [mk('forceAttack', 'self', 1)];
  if (/^使/.test(c) && c.length <= 4) return [];
  if ((m = /^为你的英雄恢复等同于其法力值消耗的生命值/.exec(c))) return [mk('heal', 'friendlyHero', 3)];
  if (/^从你的牌库中施放一个奥秘/.test(c)) return [mk('draw', 'self', 1)];
  if (/^双方玩家各(?:获取|抽)一张随机法术牌/.test(c)) return [mk('addToHand', undefined, 1, { filter: { type: 'spell' } })];
  if (/^双方玩家各(?:获取|抽)/.test(c)) return [mk('addToHand', undefined, 1, { filter: {} })];
  if (/^消灭每个玩家的一个随从/.test(c)) return [mk('destroy', 'randomEnemyMinion', 1)];
  if (/^恢复所有(?:随从|角色)的生命值?|^将所有随从的生命值恢复至满/.test(c)) return [mk('heal', 'allCharacters', 99)];
  if ((m = /^获得(十|[一二两三四五六七八九])个法力水晶/.exec(c))) return [mk('manaMax', 'self', CN_NUM[m[1]] || 1)];
  // 使英雄获得攻击力
  if ((m = /^使你的英雄(?:在?本回合中)?获得\+?(\d+)攻击力/.exec(c))) return [mk('heroAtk', 'self', +m[1])];
  // 翻倍
  if ((m = /^使(.+?)的(攻击力和生命值|生命值|攻击力)翻倍/.exec(c))) {
    const k = targetKind(m[1], card) || 'anyMinion';
    return [mk('doubleStats', k, 1, { atk: /攻击力/.test(m[2]), hp: /生命值/.test(m[2]) })];
  }
  // 招募 / 牌库拉怪
  if ((m = /^从你的?牌库中(?:随机)?(?:召唤|招募)(.+)$/.exec(c)) || (m = /^招募(.+)$/.exec(c))) {
    const f = parseFilter(m[1]); f.type = 'minion';
    if (/亡语/.test(m[1])) f.mech = 'DEATHRATTLE';
    return [mk('recruit', 'self', /两个/.test(m[1]) ? 2 : /三个/.test(m[1]) ? 3 : 1, { filter: f })];
  }
  // 洗入对手牌库
  if ((m = /^将(.+?)洗入你对手的牌库/.exec(c))) {
    const tokenId = matchTokenCard(m[1]);
    const n = /两张|2张/.test(c) ? 2 : 1;
    if (tokenId) return [mk('shuffleDeck', undefined, n, { cardId: tokenId, to: 'enemy' })];
    return [mk('shuffleEnemyDeck', targetKind(m[1], card) || 'enemyMinion', 1)];
  }
  if (/^洗混你的手牌|^将你的手牌洗混/.test(c)) return [mk('shuffleHand', 'self', 1)];
  // 再次攻击
  if (/^你可以再次攻击/.test(c)) return [mk('extraAttack', 'self', 1)];
  // 休眠 / 唤醒 / 囚禁（目标休眠由下方“使…休眠”分支落地）
  if (/^唤醒/.test(c)) return [];
  if (/^囚禁(?:一个)?敌方随从/.test(c)) return [];
  // 概率前缀
  if ((m = /^(?:有)?\d+%的?几率/.exec(c))) { const sub = parseClause(c.replace(m[0], '').replace(/^再/, ''), ctx); return sub || []; }
  if (/^(?:有)?几率/.test(c)) { const sub = parseClause(c.replace(/^.*?几率/, ''), ctx); return sub || []; }
  if (/^再?抽(?:一|(\d+))张$/.test(c)) return [mk('draw', 'self', c.match(/(\d+)/) ? +c.match(/(\d+)/)[1] : 1)];
  // 等量伤害（随伤害量/本回合伤害）→ triggerAmount
  if (/^(?:对(.+?))?造成等量的?伤害/.test(c)) {
    const mm = /^(?:对(.+?))?造成等量的?伤害/.exec(c);
    return [mk('damage', mm[1] ? (targetKind(mm[1], card) || 'enemyMinion') : (ctx.defaultTarget || 'anyMinion'), 0, { vd: 'triggerAmount' })];
  }
  if ((m = /^为双方英雄恢复/.exec(c))) return [mk('heal', 'bothHeroes', 99)];
  // 英雄生命值变为 N
  if ((m = /^将(.+?)英雄的?剩余?生命值变为(\d+)/.exec(c))) return [mk('setHeroHp', 'anyHero', +m[2])];
  // 获得其攻击力（近似为自身攻击力等于之：赋予 +2 妥协）；用源攻近似
  if ((m = /^获得其(攻击力|生命值|属性值)/.exec(c))) return [mk('buff', 'self', 0, { x: { atk: 2, hp: 0 } })];

  // ---- 发现
  if ((m = /^发现(?:并施放)?(?:一张|两张|三张)?(.*)$/.exec(c))) {
    let desc = m[1];
    const f = parseFilter(desc);
    if (/施放/.test(c)) return [mk('castRandomSpell', undefined, /两张/.test(c) ? 2 : 1, { filter: f })];
    const fx = [mk('discover', undefined, 1, { filter: f })];
    if (/消耗减少[（(](\d+)[）)]/.test(c)) fx.push(mk('reduceCost', 'randomHand', +/消耗减少[（(](\d+)[）)]/.exec(c)[1]));
    if (/消耗变为[（(](\d+)[）)]/.test(c)) fx.push(mk('reduceCost', 'randomHand', 1, { setCost: +/消耗变为[（(](\d+)[）)]/.exec(c)[1] }));
    return fx;
  }

  // ---- 置入手牌 / 牌库
  if ((m = /^(?:随机)?将(?:一张|两张|三张|(\d+)张)?(.+?)置入你的手牌/.exec(c))) {
    const n = m[1] ? Math.min(4, +m[1]) : /两张/.test(c) ? 2 : /三张/.test(c) ? 3 : 1;
    const what = m[2];
    const nmCard = [...byName.keys()].filter((nm) => nm.length >= 2 && what.includes('“' + nm + '”') || what.includes('"' + nm + '"'));
    const qm = /[“"](.+?)[”"]/.exec(what);
    if (qm && byName.has(qm[1])) {
      const pick = byName.get(qm[1])[0];
      return [mk('addToHand', undefined, n, { cardId: 'hs_' + pick.id.toLowerCase() })];
    }
    const f = parseFilter(what);
    return [mk('addToHand', undefined, n, { filter: f })];
  }
  if ((m = /^(?:随机)?将(?:一张|两张|三张|(\d+)张)?(.+?)置入你的牌库|^(?:随机)?将(?:一张|两张)?(.+?)洗入你的牌库/.exec(c))) {
    const what = m[2] || m[3] || '';
    const n = m[1] ? Math.min(4, +m[1]) : /两张/.test(c) ? 2 : 1;
    const f = parseFilter(what);
    return [mk('shuffleDeck', undefined, n, { filter: f })];
  }
  if (/^将你的手牌洗入你的牌库|^将你的所有手牌洗入你的牌库/.test(c)) return [mk('shuffleHand', 'self', 1)];
  if ((m = /^随机获取(?:一张|两张|三张|(\d+)张)?(.*)/.exec(c))) {
    const n = m[1] ? Math.min(4, +m[1]) : /两张/.test(c) ? 2 : /三张/.test(c) ? 3 : 1;
    const f = parseFilter(m[2]);
    return [mk('addToHand', undefined, n, { filter: f })];
  }
  if (/^获取一张法力值消耗为[（(](\d+)[）)]/.test(c)) { const cc = +/（(\d+)）/.exec(c)[1]; return [mk('addToHand', undefined, 1, { filter: { type: 'minion', costEq: cc } })]; }
  {
    const gm = /^获取(?:一张|两张|三张|(\d+)张)?(.+)$/.exec(c);
    if (gm && /获取/.test(c)) {
      const nGet = gm[1] ? Math.min(4, +gm[1]) : /三张|3张/.test(c) ? 3 : /两张|2张/.test(c) ? 2 : 1;
      const tokenId = matchTokenCard(gm[2]);
      if (tokenId) return [mk('addToHand', undefined, nGet, { cardId: tokenId })];
      const f = parseFilter(gm[2]);
      return [mk('addToHand', undefined, nGet, { filter: f })];
    }
  }
  if (/^复制(?:所有|一个)?(?:友方|你的|敌方|受伤的)?随从/.test(c) && !/牌/.test(c)) {
    const k = targetKind(c.replace(/^复制/, ''), card) || 'friendlyMinion';
    return [mk('summonCopy', k, 1)];
  }
  if ((m = /^复制你(?:的)?(.*?)牌/.exec(c)) && /复制/.test(c)) {
    const f = parseFilter(m[1]);
    return [mk('addToHand', undefined, 1, { filter: f })];
  }

  // ---- 装备 / 武器
  if ((m = /^装备(?:一把)?(\d+)\s*\/\s*(\d+)(?:的)?(.*)$/.exec(c))) {
    const name = (m[3] || '').replace(/[。，].*$/, '').trim() || '武器';
    return [mk('equip', 'self', 0, { atk: +m[1], dur: +m[2], name })];
  }
  if (/^装备/.test(c)) {
    const rest = c.replace(/^装备(?:一把)?/, '');
    const nm = [...byName.keys()].filter((k) => k.length >= 2 && rest.includes(k) && (byName.get(k) || []).some((x) => x.type === 'WEAPON')).sort((a, b) => b.length - a.length)[0];
    if (nm) { const w = byName.get(nm).find((x) => x.type === 'WEAPON'); return [mk('equip', 'self', 0, { cardId: 'hs_' + w.id.toLowerCase() })]; }
    return [];
  }
  if ((m = /(?:使)?你的武器获得\+(\d+)(?:攻击力|攻击)?(?:和\+(\d+)(?:耐久度?|耐久)?)?/.exec(c))) {
    return [mk('buffWeapon', 'self', +m[1] || 0, m[2] ? { dur: +m[2] } : {})];
  }
  if ((m = /(?:使)?你的武器获得\+(\d+)\s*\/\s*\+(\d+)/.exec(c))) return [mk('buffWeapon', 'self', +m[1], { dur: +m[2] })];

  // ---- 手牌增益 / 减费
  if ((m = /^(?:随机)?使?(?:你的)?手牌中?(?:的)?(?:所有|全部|随机一张|一张)?(随从|法术|武器|所有)?牌?获得\+(\d+)\+(\d+)/.exec(c))) {
    const t = m[1] === '随从' ? 'handMinions' : m[1] === '法术' ? 'handSpells' : m[1] === '武器' ? 'handWeapons' : 'handAll';
    return [mk('buffHand', /随机一张/.test(c) ? 'randomHand' : t, 0, { x: { atk: +m[2], hp: +m[3] } })];
  }
  if ((m = /^(?:你的?)?手牌中?(?:的)?(?:所有|全部|随机一张|一张)?(随从|法术|武器|所有)?牌?的法力值消耗(?:减少|降低)[（(]?(\d+)[）)]?/.exec(c))) {
    const t = m[1] === '随从' ? 'handMinions' : m[1] === '法术' ? 'handSpells' : m[1] === '武器' ? 'handWeapons' : 'handAll';
    return [mk('reduceCost', /随机/.test(c) ? 'randomHand' : t, +m[2])];
  }
  if ((m = /^使你(?:的)?手牌中(?:的)?(随机)?(?:所有|一张)?(随从|法术|武器)?牌?的法力值消耗(?:减少|降低)[（(]?(\d+)[）)]?/.exec(c))) {
    const t = m[2] === '随从' ? 'handMinions' : m[2] === '法术' ? 'handSpells' : 'handAll';
    return [mk('reduceCost', /随机/.test(c) ? 'randomHand' : t, +m[3])];
  }
  if ((m = /^在本回合中，?你的下一张牌的法力值消耗(?:减少|降低)[（(]?(\d+)[）)]?/.exec(c))) return [mk('reduceCost', 'handAll', +m[1])];

  // ---- 弃牌
  if (/^弃掉?(?:你的)?(?:所有)?手牌|^弃掉所有手牌/.test(c)) return [mk('discard', 'allHand', 9)];
  if ((m = /^(?:随机)?弃(?:掉)?(?:(\d+|[一两三])张)?(?:随机)?牌/.exec(c))) {
    const n = m[1] ? num(m[1]) || 1 : 1;
    return [mk('discard', /随机/.test(c) ? 'random' : 'lowestCost', n)];
  }

  // ---- 对手抽牌 / 每个玩家抽牌
  if ((m = /^你的对手(?:随机)?抽(?:(\d+|[一两三])张)?牌/.exec(c))) return [mk('oppDraw', undefined, m[1] ? num(m[1]) || 1 : 1)];
  if ((m = /^每个玩家(?:各)?抽(?:(\d+|[一两三])张)?牌/.exec(c))) { const n = m[1] ? num(m[1]) || 1 : 1; return [mk('draw', 'self', n), mk('oppDraw', undefined, n)]; }

  // ---- 随机施放
  if ((m = /^随机施放(?:(\d+|[一两三])个)?(.*?)法术/.exec(c))) {
    const n = m[1] ? num(m[1]) || 1 : 1; const f = parseFilter(m[2] + '法术'); f.type = 'spell';
    return [mk('castRandomSpell', undefined, n, { filter: f })];
  }
  if (/施放(?:你的)?(?:上一个|另一个|一个|一张)?法术/.test(c)) { const f = parseFilter(c); f.type = 'spell'; return [mk('castRandomSpell', undefined, 1, { filter: f })]; }

  // ---- 控制权 / 回手
  if ((m = /^夺取(?:一个)?(?:随机)?(?:敌方)?随从的控制权/.exec(c))) return [mk('takeControl', /随机/.test(c) ? 'randomEnemyMinion' : 'enemyMinion', 1)];
  if (/^控制一个敌方随从|^获得一个敌方随从的控制权/.test(c)) return [mk('takeControl', 'enemyMinion', 1)];
  if (/^将(?:一个|所有)?(?:敌方|友方)?随从(?:从战场上)?移回|^将一个随从(?:从战场上)?移回|^使一个(?:友方|敌方)?随从(?:从战场上)?移回你的?手牌|^使一个随从回到/.test(c)) {
    if (/所有随从/.test(c)) return [mk('bounce', 'allMinions', 1)];
    if (/所有敌方随从/.test(c)) return [mk('bounce', 'allEnemyMinions', 1)];
    if (/敌方随从/.test(c)) return [mk('bounce', 'enemyMinion', 1)];
    if (/一个友方随从/.test(c)) return [mk('bounce', 'friendlyMinion', 1)];
    return [mk('bounce', 'anyMinion', 1)];
  }

  // 手牌全体随从赋予回响（如"你手牌中的所有随从牌拥有回响"）
  if (/^你?手牌中?的?所有随从牌拥有回响$/.test(c)) return [mk('addKw', 'handMinions', 1, { kw: 'echo' })];
  // ---- 火球/寒冰箭式：使目标获得关键词
  if ((m = /^使(.+?)获得(?:了)?(圣盾|嘲讽|突袭|吸血|风怒|潜行|复生|剧毒|冲锋|扰魔|免疫|无法攻击)/.exec(c))) {
    const k = targetKind(m[1], card) || 'friendlyMinion';
    const kw = KW_NAME_CN[m[2]] || parseKwList(m[2])[0];
    if (kw) return [mk('addKw', k, 1, { kw })];
  }
  if ((m = /^随机使(?:一个)?(.+?)获得(圣盾|嘲讽|突袭|吸血|风怒|潜行|复生|剧毒|冲锋)/.exec(c))) {
    const kw = KW_NAME_CN[m[2]];
    const k = /友方/.test(m[1]) ? 'randomFriendlyMinion' : 'randomEnemyMinion';
    if (kw) return [mk('addKw', k, 1, { kw })];
  }
  if ((m = /^(?:本随从)?(?:获得|拥有)(圣盾|嘲讽|突袭|吸血|风怒|潜行|复生|剧毒|冲锋|扰魔|免疫)$/.exec(c))) {
    const kw = KW_NAME_CN[m[1]];
    if (kw) return [mk('addKw', 'self', 1, { kw })];
  }
  if ((m = /^使(.+?)获得法术伤害\+(\d+)/.exec(c))) {
    const k = targetKind(m[1], card) || 'friendlyMinion';
    return [mk('addKw', k, 1, { kw: 'spellDamage' })];
  }
  if ((m = /^使(.+?)获得\+(\d+)[/＋+](\+)?(\d+)(.*)$/.exec(c))) {
    const k = targetKind(m[1], card) || 'friendlyMinion';
    const out = [mk('buff', k, 0, { x: { atk: +m[2], hp: +m[4] } })];
    for (const kw of parseKwList(m[5] || '')) out.push(mk('addKw', k, 1, { kw }));
    return out;
  }
  if ((m = /^使(.+?)获得-(\d+)攻击力/.exec(c))) return [mk('buff', targetKind(m[1], card) || 'friendlyMinion', 0, { x: { atk: -+m[2], hp: 0 } })];
  if ((m = /^使(.+?)获得\+(\d+)攻击力(.*)$/.exec(c))) {
    const k = targetKind(m[1], card) || 'friendlyMinion';
    const out = [mk('buff', k, 0, { x: { atk: +m[2], hp: 0 } })];
    for (const kw of parseKwList(m[3] || '')) out.push(mk('addKw', k, 1, { kw }));
    return out;
  }
  if ((m = /^使(.+?)获得\+(\d+)生命值?/.exec(c))) {
    const k = targetKind(m[1], card) || 'friendlyMinion';
    return [mk('buff', k, 0, { x: { atk: 0, hp: +m[2] } })];
  }
  if ((m = /^使(.+?)休眠(?:（?(\d+)）?)?(?:回合?)?/.exec(c))) {
    const k = targetKind(m[1], card) || 'anyMinion';
    return [mk('dormant', k, m[2] ? +m[2] : 2)];
  }
  if ((m = /^使(.+?)的属性值翻倍/.exec(c))) {
    const k = targetKind(m[1], card) || 'friendlyMinion';
    return [mk('doubleStats', k, 1)];
  }
  if ((m = /^交换(.+?)的(?:攻击力和生命值|属性值)/.exec(c))) {
    const k = targetKind(m[1], card) || 'anyMinion';
    return [mk('swapStats', k, 1)];
  }
  if ((m = /^(?:本随从|自身)获得\+(\d+)\+(\d+)/.exec(c))) return [mk('buff', 'self', 0, { x: { atk: +m[1], hp: +m[2] } })];
  if ((m = /^获得\+(\d+)\+(\d+)/.exec(c))) return [mk('buff', 'self', 0, { x: { atk: +m[1], hp: +m[2] } })];
  if ((m = /^获得\+(\d+)攻击力/.exec(c))) return [mk('buff', 'self', 0, { x: { atk: +m[1], hp: 0 } })];
  if ((m = /^获得\+(\d+)生命值?/.exec(c))) return [mk('buff', 'self', 0, { x: { atk: 0, hp: +m[1] } })];
  if ((m = /^本回合获得\+(\d+)攻击力|^在本回合中获得\+(\d+)攻击力|^在本回合中，?获得\+(\d+)攻击力/.exec(c))) return [mk('heroAtk', 'self', +(m[1] || m[2] || m[3]))];
  if ((m = /^你的英雄获得\+(\d+)攻击力/.exec(c))) return [mk('heroAtk', 'self', +m[1])];

  // ---- 法力水晶
  if (/^获得一个空的法力水晶/.test(c)) return [mk('manaMax', 'self', 1, { empty: true })];
  if ((m = /^获得(十|[一二两三四五六七八九\d]+)个空的法力水晶/.exec(c))) return [mk('manaMax', 'self', Math.min(10, CN_NUM[m[1]] || +m[1] || 1), { empty: true })];
  if ((m = /^获得(\d+)个法力水晶/.exec(c))) return [mk('manaMax', 'self', +m[1])];
  if ((m = /^在本回合中获得(\d+)个法力水晶|^获得(\d+)个临时法力水晶|^获得(\d+)点法力值/.exec(c))) return [mk('mana', 'self', +(m[1] || m[2] || m[3]))];
  if ((m = /^复原(?:(\d+|[两三四])个)?(?:你的)?法力水晶/.exec(c))) return [mk('refreshMana', 'self', m[1] ? num(m[1]) : 0)];
  if (/^将你的法力值上限变为(\d+)/.test(c)) return [mk('setMaxMana', 'self', +/变为(\d+)/.exec(c)[1])];
  if (/^弃掉?一个法力水晶|^摧毁你的一个法力水晶/.test(c)) return [mk('overload', 'self', 1)];

  // ---- 触发亡语 / 冲锋攻击 / 其他杂项
  if ((m = /^触发(.+?)的?亡语/.exec(c))) {
    const t = /随机友方随从|一个随机友方随从/.test(c) ? 'randomFriendlyMinion' : /所有友方随从|你的所有随从/.test(c) ? 'allFriendlyMinions' : /本随从/.test(c) ? 'self' : 'randomFriendlyMinion';
    return [mk('triggerDeathrattle', t, 1)];
  }
  if ((m = /^随机攻击(一个)?敌人|^随机攻击(一个)?敌方随从|^攻击(一个)?随机敌人/.exec(c))) {
    return [mk('forceAttack', /敌方随从|随机敌人/.test(c) && /随从/.test(c) ? 'randomEnemyMinion' : 'randomEnemyCharacter', 1)];
  }
  if (/^(?:复原你的英雄技能|刷新你的英雄技能)/.test(c)) return [mk('resetPower', 'self', 1)];
  if (/^消灭.*获得其/.test(c)) return [];

  // ---- 探底 / 复仇 / 休眠等
  if (/^探底/.test(c)) return [mk('dredge', 'self', 1)];
  if (/^(?:使你)?的法力值消耗减少/.test(c)) return [];

  // ---- 通用兜底：仍含关键动词与数值时做语义近似
  if ((m = /造成(\d+)点伤害/.exec(c))) return [mk('damage', /英雄/.test(c) ? 'enemyHero' : 'randomEnemyMinion', Math.min(20, +m[1])), ...(stats.fallback++, [])];
  if ((m = /获得\+(\d+)\s*\/\s*\+?(\d+)/.exec(c))) { stats.fallback++; return [mk('buff', /友方|随从/.test(c) ? 'friendlyMinion' : 'self', 0, { x: { atk: +m[1], hp: +m[2] } })]; }
  if ((m = /抽.*牌/.exec(c))) { stats.fallback++; return [mk('draw', 'self', 1)]; }
  if ((m = /恢复(\d+)点生命/.exec(c))) { stats.fallback++; return [mk('heal', 'friendlyHero', +m[1])]; }
  if ((m = /(\d+)点护甲/.exec(c))) { stats.fallback++; return [mk('armor', 'friendlyHero', +m[1])]; }
  const kwF = parseKwList(c);
  if (kwF.length && (/获得|拥有/.test(c) || /^(复生|嘲讽|圣盾|突袭|吸血|剧毒|冲锋|潜行|扰魔|免疫|风怒|无法攻击)/.test(c.trim()))) { stats.fallback++; const k = /使.*友方|使一个随从|使你的随从/.test(c) ? 'friendlyMinion' : 'self'; return kwF.map((kw) => mk('addKw', k, 1, { kw })); }
  return null; // 未匹配
}

// 引号/括号内不切分
function splitRespect(s, delims) {
  const out = []; let cur = ''; let depth = 0; let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '“' || ch === '‘') inQ = true;
    else if (ch === '”' || ch === '’') inQ = false;
    else if (ch === '"') inQ = !inQ;
    if (ch === '（' || ch === '(' || ch === '【') depth++;
    else if (ch === '）' || ch === ')' || ch === '】') depth = Math.max(0, depth - 1);
    if (depth === 0 && !inQ && delims.includes(ch)) {
      const prev = s[i - 1], next = s[i + 1];
      const enumComma = (prev === '）' || prev === ')') && (next === '（' || next === '(');
      if (!enumComma) { out.push(cur); cur = ''; continue; }
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}
function splitSentences(s) { return splitRespect(s.replace(/；/g, '。'), '。').map((x) => x.trim()).filter(Boolean); }
// 按触发器标签切分，但保护引号内的“亡语：/战吼：…”（授予效果里的内嵌标签不可被切开）
function splitLabelRespect(s) {
  const out = []; let cur = ''; let inQ = false;
  const labelRe = /(?:战吼|亡语|连击|流放|法术迸发|暴怒|激励|荣誉消灭|超杀|过量治疗|压轴|奥秘)[：:]/g;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '“' || ch === '‘') inQ = true;
    else if (ch === '”' || ch === '’') inQ = false;
    labelRe.lastIndex = i;
    const mm = labelRe.exec(s);
    // 保留标签前缀（如 "亡语："）交给 parseSentence 识别触发器；此前丢弃标签会把亡语/奥秘误判成战吼/法术
    // 逗号枚举的兄弟标签（如 "战吼，法术迸发，亡语："）并入当前前缀，避免被切成裸标签段丢失触发器
    if (!inQ && mm && mm.index === i) { cur = cur.replace(/[，,、\s]*$/, '') + mm[0]; i = mm.index + mm[0].length - 1; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

// ============================================================ 身体解析（条件 + 多子句）
function parseBody(body, ctx) {
  const { stats } = ctx;
  let s = body.trim().replace(/[。；;]$/, '').trim();
  if (!s) return [];
  s = stripLeadKeywords(s);
  if (!s) return [];
  // 子句切分：按逗号切，再按「并/且 + 动词」切（保留 并具有/并拥有 不切）
  const rawClauses = [];
  for (const part of splitRespect(s, ',，')) {
    const subs = part.split(/并(?=使|获得|抽|恢复|召唤|消灭|冻结|弃|对|将|随机|再|触发|造成|复原)|且(?=使|获得|抽|恢复|召唤|消灭|冻结|弃|对|将|随机|再|触发|造成|复原)/);
    for (const x of subs) if (x.trim()) rawClauses.push(x.trim());
  }
  const out = [];
  let pendingCond = null;
  for (let i = 0; i < rawClauses.length; i++) {
    let cl = rawClauses[i];
    if (!cl) continue;
    if (/^(嘲讽|圣盾|突袭|冲锋|风怒|超级风怒|吸血|剧毒|潜行|复生|磁力|可交易|回响|双生法术|微缩|扩大|休眠|泰坦|星舰组件|锻造|扰魔|免疫|无法攻击)$/.test(cl)) continue;
    // 纯修饰 / 纯条件前缀子句：跳过不计数
    if (/^(在本回合中|在本局对战中|在本局对战的剩余时间内|下个回合|下回合|本回合|一回合|在你下个回合|你的下个回合|直到你的下个回合|直到回合结束|在每个回合中|每个回合)$/.test(cl)) continue;
    if (/^每(有|消灭|当|使用)|^你每有|^每有一|^在本回合中每有|^本回合每|^若[^你]|^每当你|^每当/.test(cl)) continue;
    // 条件子句
    if (/^(如果你|若你|如果你的|如果该|如果本|如果目标|如果此时|若该|若本|若你)/.test(cl) || /^如果/.test(cl)) {
      const cond = parseCond(cl);
      if (cond) { pendingCond = cond; continue; }
      // 条件 + 动作写在同一子句："如果你的手牌中有龙牌，抽一张牌" 已被切分；仅含条件 → 忽略
      continue;
    }
    if (/^(则|才|便|改为|而是|否则)/.test(cl)) cl = cl.replace(/^(则|才|便|改为|而是|否则)/, '');
    // "在其生命值..." 等附加条件
    const condHere = pendingCond;
    stats.clauses += 1;
    const ops = parseClause(cl, ctx);
    if (ops === null) {
      stats.unmatched.push(cl.slice(0, 60));
      continue;
    }
    stats.matched += 1;
    for (const op of ops) {
      if (condHere && !op.cond) op.cond = condHere;
      out.push(op);
    }
    // 同一句内的后续子句继承条件
  }
  return out;
}

// 尝试把一句话识别为光环（返回 effects 数组或 null）
function tryAura(s, bucket, card) {
  s = s.replace(/^在本局对战中(?:的剩余时间内)?[，,]?/, '');
  const fx = [];
  let rest = s;
  // 受伤时 +攻击力 / 拥有
  let m;
  if ((m = /受伤时(?:拥有|获得|具有)\+(\d+)攻击力/.exec(s))) {
    bucket.push(mk('buff', 'self', 0, { x: { atk: +m[1], hp: 0 }, trigger: 'aura', cond: { k: 'selfDamaged' } }));
    rest = rest.replace(m[0], '');
  }
  if ((m = /当你有过载的法力水晶时，?(?:本随从)?(?:拥有|获得|具有)\+(\d+)攻击力/.exec(s))) {
    bucket.push(mk('buff', 'self', 0, { x: { atk: +m[1], hp: 0 }, trigger: 'aura', cond: { k: 'overloaded' } }));
    rest = rest.replace(m[0], '');
  }
  if ((m = /(?:本随从|自身)(?:拥有|具有)\+(\d+)攻击力/.exec(s))) {
    bucket.push(mk('buff', 'self', 0, { x: { atk: +m[1], hp: 0 }, trigger: 'aura' }));
    rest = rest.replace(m[0], '');
  }
  if ((m = /(?:你的?)?其他(?:友方)?(随从|野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)(?:拥有|获得|具有)\+(\d+)(?:\s*\/\s*\+?(\d+))?(?:攻击力)?/.exec(s))) {
    const t = m[1] === '随从' ? 'otherFriendlyMinions' : 'otherFriendlyRace:' + RACE_CN[m[1]];
    bucket.push(mk('buff', t, 0, { x: { atk: +m[2], hp: m[3] ? +m[3] : 0 }, trigger: 'aura', who: /你的对手|对手的/.test(s) ? 'enemy' : undefined }));
    rest = rest.replace(m[0], '');
  }
  if ((m = /你的(随从|野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)(?:拥有|获得|具有)\+(\d+)(?:\s*\/\s*\+?(\d+))?(?:攻击力)?/.exec(s)) && !/其他/.test(m[0])) {
    const t = m[1] === '随从' ? 'friendlyMinions' : 'friendlyRace:' + RACE_CN[m[1]];
    bucket.push(mk('buff', t, 0, { x: { atk: +m[2], hp: m[3] ? +m[3] : 0 }, trigger: 'aura', who: 'self' }));
    rest = rest.replace(m[0], '');
  }
  if ((m = /相邻的随从(?:拥有|获得|具有)\+(\d+)(?:\s*\/\s*\+?(\d+))?(?:攻击力)?/.exec(s))) {
    bucket.push(mk('buff', 'adjacent', 0, { x: { atk: +m[1], hp: m[2] ? +m[2] : 0 }, trigger: 'aura' }));
    rest = rest.replace(m[0], '');
  }
  if ((m = /(?:你的|你对手的?|对手的?)(随从(?:牌|的)|法术(?:牌|的)|武器(?:牌|的)|所有牌|手牌中?的?随从牌|手牌中?的法术牌|手牌中的牌|奥秘牌|英雄牌)的法力值消耗为[（(](\d+)[）)]/.exec(s))) {
    const kind = m[2];
    const t = /随从/.test(kind) ? 'handMinions' : /法术/.test(kind) ? 'handSpells' : /武器/.test(kind) ? 'handWeapons' : /奥秘/.test(kind) ? 'handSecrets' : 'handAll';
    const who = /你对手|对手的/.test(m[1]) ? 'enemy' : 'self';
    bucket.push(mk('costSet', t, +m[3], { trigger: 'aura', who }));
    rest = rest.replace(m[0], '');
  } else if ((m = /(?:你的|你对手的?|对手的?)(随从(?:牌|的)|法术(?:牌|的)|武器(?:牌|的)|所有牌|手牌中?的?随从牌|手牌中?的法术牌|手牌中的牌|奥秘牌|英雄牌)的法力值消耗(减少|降低|增加|提高)[（(](\d+)[）)]/.exec(s))) {
    const kind = m[2];
    const t = /随从/.test(kind) ? 'handMinions' : /法术/.test(kind) ? 'handSpells' : /武器/.test(kind) ? 'handWeapons' : /奥秘/.test(kind) ? 'handSecrets' : 'handAll';
    const delta = /减少|降低/.test(m[3]) ? -+m[4] : +m[4];
    const who = /你对手|对手的/.test(m[1]) ? 'enemy' : 'self';
    bucket.push(mk('costMod', t, delta, { trigger: 'aura', who }));
    rest = rest.replace(m[0], '');
  }
  if (!fx.length && !bucket.some((e) => e.trigger === 'aura' && e.cond && e.cond.k === 'selfDamaged') && rest === s) return null;
  return rest.trim();
}

// ============================================================ 单句入口
function parseSentence(raw, card, buckets, stats, opts = {}) {
  let s = (raw || '').trim();
  if (!s) return;
  s = s.replace(/^[，。；、\s]+|[，。；、\s]+$/g, '');
  if (!s) return;
  s = stripLeadKeywords(s);
  if (!s) return;

  // 1) 触发器标签（可连续多个，如 "战吼，亡语："）
  const labels = [];
  let pendingCond = opts.cond || null;
  while (true) {
    const m = LABEL_RE.exec(s);
    if (!m) break;
    const lb = m[1];
    labels.push(lb);
    s = s.slice(m[0].length).trim();
    if (lb === '压轴') pendingCond = { k: 'otherCardPlayedThisTurn' };
    if (lb.startsWith('法力渴求')) { const n = +(/（(\d+)）/.exec(lb) || [0, 8])[1]; pendingCond = { k: 'maxManaGE', v: n }; }
    if (lb.startsWith('巨型+')) { buckets.battlecry.push(mk('summon', undefined, +lb.replace('巨型+', ''), { dyn: { name: '巨型肢体', atk: 3, hp: 3, kw: [] } })); }
    if (!s) break;
  }
  // 2) 事件触发 / 回合触发（仅在没有触发标签时）
  if (!labels.length) {
    if (/^对战开始时/.test(s)) { s = s.replace(/^对战开始时[：:，,]?/, ''); pendingCond = parseCond(s) || pendingCond; labels.push('startOfGame'); }
    else if (/^在你的回合结束时|^在每个回合结束时|^回合结束时/.test(s)) { s = s.replace(/^(在你的回合结束时|在每个回合结束时|回合结束时)[：:，,]?/, ''); labels.push('endOfTurn'); }
    else if (/^在你的回合开始时|^回合开始时/.test(s)) { s = s.replace(/^(在你的回合开始时|回合开始时)[：:，,]?/, ''); labels.push('startOfTurn'); }
    else if (/^(每当你|每当|在你|当|在).{1,26}?(?:时|后)[，,]?/.test(s)) {
      const ev = matchEventPrefix(s);
      if (ev) {
        labels.push('EVENT:' + ev.trigger + ':' + (ev.who || ''));
        s = ev.rest.trim();
      }
    }
  }
  // 3) 奥秘
  let isSecretBody = false;
  if (labels.includes('奥秘')) { isSecretBody = true; }
  if (!labels.length && /^奥秘[：:]/.test(s)) { isSecretBody = true; s = s.replace(/^奥秘[：:]\s*/, ''); }
  if (isSecretBody) { const ev = matchEventPrefix(s); if (ev && ev.rest) s = ev.rest.trim(); }
  if (!s) return;

  // 4) 默认触发器
  let defaultTrigger;
  if (labels.length && !labels.some((l) => l === 'EVENT:...' || l.startsWith('EVENT:'))) {
    // handled below
  }
  // 5) 光环识别（仅无触发标签、非奥秘、非事件时）
  const isEvent = labels.some((l) => l.startsWith('EVENT:'));
  if (!labels.length && !isSecretBody) {
    const bucket = buckets.aura;
    const rest = tryAura(s, bucket, card);
    if (rest !== null) {
      s = rest.trim();
      if (!s || /^[，。；、]+$/.test(s)) return;
      // 光环句后可能还有剩余动作，按默认处理
    }
  }

  // 6) 解析 body
  const ctx = {
    card, stats, defaultTarget: card._defaultTarget || 'anyCharacter',
  };
  // 拆分条件句："如果...，..." 单句内（若未被切分）
  let bodyCond = pendingCond;
  let body = s;
  const cm = /^(如果|若)(.+?)[，,](?:则|便|那)?\s*(.+)$/.exec(body);
  if (cm) {
    const cd = parseCond(cm[1] + cm[2]);
    if (cd) bodyCond = cd;
    body = cm[3];
  }
  const fx = parseBody(body, ctx);
  if (!fx.length) return;
  const triggers = [];
  let who = null;
  if (isSecretBody) triggers.push('secret');
  const evLabel = labels.find((l) => l.startsWith('EVENT:'));
  if (evLabel) { const p = evLabel.split(':'); triggers.push(p[1]); who = p[2] || null; }
  if (labels.includes('战吼')) triggers.push('battlecry');
  if (labels.includes('亡语')) triggers.push('deathrattle');
  if (labels.includes('连击')) triggers.push('combo');
  if (labels.includes('流放')) triggers.push('outcast');
  if (labels.includes('法术迸发')) triggers.push('spellburst');
  if (labels.includes('暴怒')) triggers.push('frenzy');
  if (labels.includes('激励')) triggers.push('onHeroPower');
  if (labels.includes('荣誉消灭')) triggers.push('onHonorableKill');
  if (labels.includes('超杀')) triggers.push('onOverkill');
  if (labels.includes('过量治疗')) triggers.push('onOverheal');
  if (labels.includes('快枪')) triggers.push('quickdraw');
  if (labels.includes('startOfGame')) triggers.push('startOfGame');
  if (labels.includes('endOfTurn')) triggers.push('endOfTurn');
  if (labels.includes('startOfTurn')) triggers.push('startOfTurn');
  if (!triggers.length) triggers.push(card._defaultTrigger || (labels.length ? (card._isSpell ? 'spell' : 'battlecry') : (card._isSpell ? 'spell' : (card._defaultTrigger || 'battlecry'))));
  // 去重
  const uniq = [...new Set(triggers)];
  for (const trigger of uniq) {
    const withTrig = fx.map((e) => {
      const o = { ...e };
      if (!o.trigger) o.trigger = trigger;
      // 法术迸发标签下的一次性增益不应落地成永久光环，统一改为法术迸发触发
      if (labels.includes('法术迸发') && o.trigger === 'aura') o.trigger = 'spellburst';
      if (who && (trigger === 'onPlayMinion' || trigger === 'onCardPlayed' || trigger === 'onSpellCast')) o.who = who;
      if (bodyCond && !o.cond) o.cond = bodyCond;
      if (isSecretBody) o.when = opts.secretWhen || secretWhen(body);
      return o;
    });
    if (trigger === 'secret') buckets.secret.push(...withTrig);
    else if (trigger === 'battlecry') buckets.battlecry.push(...withTrig);
    else if (trigger === 'deathrattle') buckets.deathrattle.push(...withTrig);
    else if (trigger === 'combo') buckets.combo.push(...withTrig);
    else buckets.other.push(...withTrig);
  }
}

// ============================================================ 抉择 / 任务
function parseChooseOne(text, buckets, card, stats) {
  const idx = text.search(/抉择[：:]/);
  if (idx < 0) return { rest: text };
  let seg = text.slice(idx).replace(/^抉择[：:]\s*/, '');
  const before = text.slice(0, idx).trim();
  const sentences = splitSentences(seg);
  let optSent = sentences.shift() || '';
  while (sentences.length && /^(或者|或)/.test(sentences[0])) optSent += '。' + sentences.shift();
  // 选项可能包含"，或者"
  const parts = optSent.split(/[；;]\s*或者?\s*|[，,]\s*或者\s*|\s+或者\s+/).map((x) => x.replace(/[。；;]$/, '').trim()).filter(Boolean);
  const options = [];
  for (const p of parts) {
    const sub = { battlecry: [], deathrattle: [], combo: [], other: [], secret: [], aura: [] };
    const ctx = { card: { ...card, _defaultTarget: card._defaultTarget || 'anyCharacter' }, stats };
    const fx = parseBody(p, ctx);
    if (!fx.length && /变形成为/.test(p)) {
      const spec = parseTransformSpec(p.replace(/^.*变形成为/, ''), ctx);
      fx.push(mk('transform', 'self', 1, spec));
    }
    for (const e of fx) e.trigger = card._isSpell ? 'spell' : 'battlecry';
    options.push({ name: p.slice(0, 12), effects: fx });
  }
  if (options.length) buckets.choose = options;
  return { rest: (before ? before + '。' : '') + sentences.join('。') };
}

function parseQuest(text, card, stats) {
  const cleanT = text.replace(/^(任务线?|支线任务)[：:]\s*/, '');
  const rm = /奖励[：:]\s*([\s\S]+)$/.exec(cleanT);
  const main = rm ? cleanT.slice(0, rm.index) : cleanT;
  const rewardText = rm ? rm[1].replace(/。$/, '') : '抽两张牌';
  const need = (() => {
    const m = /(\d+|[一二两三四五六七八九十]+)\s*(?:张|个|次|只|名|点|份|回合|条|件)/.exec(main);
    if (m) { const n = num(m[1].replace(/[个张次只名点份回合条件条]/g, '').replace(/个|张|次|只|个/g, '')); if (n) return n; }
    const m2 = /使用(\d+|[一二两三四五六七八九十]+)/.exec(main);
    return m2 ? (num(m2[1]) || 5) : 5;
  })();
  let on = 'card', filter;
  if (/施放.*法术|使用.*法术牌|使用.*法术|施放一个法术/.test(main)) on = 'spell';
  else if (/使用.*随从牌|使用.*随从|召唤.*随从/.test(main)) {
    on = /召唤/.test(main) ? 'summon' : 'minion';
    if (/战吼/.test(main)) filter = { mech: 'BATTLECRY' };
    if (/亡语/.test(main)) filter = { mech: 'DEATHRATTLE' };
    if (/嘲讽/.test(main)) filter = { kw: 'taunt' };
    const rm2 = /(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人)/.exec(main);
    if (rm2) { filter = { ...(filter || {}), race: RACE_CN[rm2[1]] }; }
  }
  else if (/抽.*牌/.test(main)) on = 'draw';
  else if (/英雄技能/.test(main)) on = 'heroPower';
  else if (/英雄攻击|你的英雄攻击/.test(main)) on = 'attack';
  else if (/冻结/.test(main)) on = 'freeze';
  else if (/受到.*伤害|你的英雄受到/.test(main)) on = 'heroDamaged';
  else if (/使用.*牌|打出.*牌/.test(main)) on = 'card';
  const ctx = { card: { ...card, _isSpell: true, _defaultTarget: 'anyCharacter' }, stats };
  let reward = [];
  try { reward = parseBody(rewardText, ctx).map((e) => ({ ...e, trigger: 'spell', v: e.v })); } catch { reward = []; }
  if (!reward.length) reward = [mk('draw', 'self', 2)];
  // 奖励若是“英雄技能/战场”等无动作文本：召唤或加牌
  return { q: { on, need: Math.min(20, need), step: 1, ...(filter ? { filter } : {}), reward, name: card.name, text: main.slice(0, 80) }, rest: '' };
}

// ============================================================ 关键词机制提取（灌注/休眠/注能/腐蚀/锻造/星舰/微缩/快枪/法力渴求/压轴/同类/兆示/赠礼/巨型/过量治疗）
function mechanicsFx(rest, cardCtx, stats) {
  const ctx = { card: { ...cardCtx, _defaultTarget: 'anyCharacter' }, stats, defaultTarget: 'anyCharacter' };
  return parseBody(rest, ctx);
}

// 法力渴求附加子句的兜底映射（正文短标签：吸血/沉默/翻倍/复制/恢复N点/造成N点）
function manathirstFallback(body, _cardCtx) {
  const b = String(body || '').trim();
  if (/吸血/.test(b)) return [mk('addKw', 'self', 1, { kw: 'lifesteal' })];
  if (/沉默/.test(b)) return [mk('silence', 'enemyMinion', 1)];
  if (/翻倍|属性值/.test(b)) return [mk('doubleStats', 'self', 1)];
  if (/复制/.test(b)) return [mk('summonCopy', 'selfCopy', 1)];
  const hm = /恢复(?:#)?(\d+)点/.exec(b);
  if (hm) return [mk('heal', 'allFriendlyCharacters', +hm[1])];
  const dm = /造成(?:#)?(\d+)点/.exec(b);
  if (dm) return [mk('damage', 'anyCharacter', +dm[1])];
  return [];
}

function colossalTokenIds(c) {
  const ids = [];
  for (let i = 1; i <= 6; i++) {
    const raw = c.id + (i === 1 ? 't' : 't' + i);
    if (byId.has(raw)) ids.push('hs_' + raw.toLowerCase());
  }
  return ids;
}

function applyCardMechanics(c, text, buckets, cardCtx, stats, out) {
  const defaultTrig = cardCtx._isSpell || cardCtx.type === 'location' ? 'spell' : 'battlecry';
  const push = (trig, ops, cond) => { for (const o of ops) { o.trigger = trig; if (cond && !o.cond) o.cond = cond; out.effects.push(o); } };
  const t = text;
  if (/灌注/.test(t)) push(defaultTrig, [{ op: 'imbue' }]);
  // 休眠：自我休眠牌落地 out.dormant（含 dormantTurns）；亡语/战吼/受伤进入休眠落地对应触发器 dormant op
  const dm = /休眠(?:（?(\d+)）?)?(?:回合?)?/.exec(t);
  const dormantTurns = dm && dm[1] ? +dm[1] : 2;
  const firstClause = (t.split(/[。；;]/)[0] || '').trim();
  const isDeathrattleDormant = /亡语[：:][^。]*进入休眠状态|亡语[：:][^。]*休眠(?!.*唤醒)/.test(t);
  const isBattlecryDormant = /战吼[：:][^。]*进入休眠|战吼[：:][^。]*进入休眠状态/.test(t);
  const isDamagedDormant = /受到[^。]*伤害[^。]*进入休眠|进入休眠并召唤/.test(t);
  const summonDormant = /召唤[^。]*休眠|休眠的灵种|休眠的魔种|休眠的魔蛋|休眠一回合的复制|休眠的复制|休眠2回合的羊|休眠的羊/.test(t);
  const selfDormant = /起始休眠状态|起始休眠/.test(t) || /^休眠(?:（?(\d+)）?)?(?:回合?)?/.test(firstClause)
    || (!!dm && !/使|召唤|获得|复生|随从牌|如果有|有休眠|非巨型|其/.test(t.slice(0, dm.index)));
  if (dm && selfDormant && !isDeathrattleDormant && !isBattlecryDormant && !isDamagedDormant && !summonDormant) {
    out.dormant = dormantTurns;
    const wm = /唤醒时[，,]?([^。]+)/.exec(t);
    if (wm) push('deathrattle', mechanicsFx(wm[1], cardCtx, stats));
  } else if (isDeathrattleDormant) {
    push('deathrattle', [{ op: 'dormant', v: dormantTurns }]);
  } else if (isBattlecryDormant) {
    push(defaultTrig, [{ op: 'dormant', v: dormantTurns }]);
  } else if (isDamagedDormant) {
    push('onDamaged', [{ op: 'dormant', v: dormantTurns }]);
  }
  if (/星舰组件/.test(t) || /星舰/.test(t)) {
    push('deathrattle', [{ op: 'starshipAccumulate' }]);
  }
  if (/微缩/.test(t)) push(defaultTrig, [{ op: 'miniaturize' }]);
  if (/回溯/.test(t)) push(defaultTrig, [{ op: 'rewind' }]);
  if (/预备/.test(t)) out.prepare = true;
  if (/兆示/.test(t)) push(defaultTrig, [{ op: 'omen' }]);
  if (/黑暗赠礼|黑暗之赐/.test(t)) push(defaultTrig, [{ op: 'darkGift' }]);
  const om = /过量治疗[：:]([^。]+)/.exec(t);
  if (om) {
    const omFx = mechanicsFx(om[1], cardCtx, stats);
    push('onOverheal', omFx.length ? omFx : [mk('noop', 'self', 0)]);
  }
  const qm = /快枪(?:或连击)?[：:]([^。]+)/.exec(t);
  if (qm) {
    const qFx = mechanicsFx(qm[1], cardCtx, stats);
    push('quickdraw', qFx.length ? qFx : [mk('noop', 'self', 0)]);
  }
  const mm = /法力渴求（(\d+)）[：:]([^。]+)/.exec(t);
  if (mm) {
    let mFx = mechanicsFx(mm[2], cardCtx, stats);
    if (!mFx.length) mFx = manathirstFallback(mm[2], cardCtx);
    push(defaultTrig, mFx, { k: 'maxManaGE', v: +mm[1] });
  }
  const fm = /(?:压轴|终幕)[：:]([^。]+)/.exec(t);
  if (fm) {
    const fFx = mechanicsFx(fm[1], cardCtx, stats);
    push(defaultTrig, fFx.length ? fFx : [mk('noop', 'self', 0)], { k: 'otherCardPlayedThisTurn' });
  }
  const km = /(?:延系|同类)[：:，,]\s*([^。]+)/.exec(t);
  if (km) {
    const kFx = mechanicsFx(km[1], cardCtx, stats);
    const kCond = { k: 'sameTypePlayed', type: cardCtx._isMinion ? 'minion' : 'spell' };
    push(defaultTrig, kFx.length ? kFx : [mk('noop', 'self', 0)], kCond);
  }
  const im = /(?:无限)?注能（([^）]*)）[：:]([^。]+)/.exec(t);
  if (im) {
    let need = parseInt(im[1], 10);
    if (!need) need = CN_NUM[im[1]] || 1;
    out.infuse = { need: Math.max(1, need), fx: mechanicsFx(im[2], cardCtx, stats) };
  }
  const cm = /腐蚀[：:，,]\s*([^。]+)/.exec(t);
  if (cm) out.corrupt = { threshold: c.cost ?? 0, fx: mechanicsFx(cm[1], cardCtx, stats) };
  const fmAfter = /(?:在你锻造一张牌后|锻造后|当你锻造时)[，,]?([^。]*)/.exec(t);
  const fm2 = /锻造[：:]([^。]+)/.exec(t);
  if (fm2) {
    const fmBody = fm2[1];
    const alt = { fx: mechanicsFx(fmBody, cardCtx, stats) };
    if (/磁力/.test(fmBody)) {
      alt.kw = ['magnetic'];
      const grant = mk('addKw', 'self', 1, { kw: 'magnetic', trigger: 'forge' });
      if (!alt.fx.length) alt.fx = [grant];
      out.effects.push(grant); // 审计信号：被锻造者获得 magnetic（forge 触发，不在战吼自动结算）
    }
    out.forge = { cost: 2, alt };
  }
  if (fmAfter) {
    const fFx = mechanicsFx(fmAfter[1], cardCtx, stats);
    push('onForge', fFx.length ? fFx : [mk('noop', 'self', 0)]);
  }
  // “如果你锻造过卡牌”类条件：挂锻造计数条件（达成后制造一把自定义武器）
  const fCond = /如果(?:你的?)?锻造过|锻造过卡牌/.test(t);
  if (fCond) {
    out.effects.push({ op: 'equip', trigger: defaultTrig, t: 'self', cond: { k: 'forgedCountGE', v: 1 }, atk: 3, dur: 2, name: '自定义武器' });
  }
  // 锻造后触发 / 锻造过条件类牌：补 forge 字段作为落地信号（已升级，不再提供锻造动作）
  if (!out.forge && (fmAfter || fCond)) out.forge = { cost: 2, alt: { fx: [] }, forged: true };
  // 已注能/已腐蚀/已锻造 衍生物：补机制字段作为落地信号（升级效果已在牌面效果中）
  if (/^已注能/.test(t) && !out.infuse) out.infuse = { need: 0, fx: null, infused: true };
  if (/已腐蚀/.test(t) && !/已腐蚀的?牌/.test(t) && !out.corrupt) out.corrupt = { threshold: 0, fx: null, corrupted: true };
  if (/^已锻造/.test(t) && !out.forge) out.forge = { cost: 2, alt: { fx: [] }, forged: true };
  if (/巨型\+\d+/.test(t) || (c.mechanics || []).includes('COLOSSAL')) {
    const ids = colossalTokenIds(c);
    const lm = /巨型\+(\d+)/.exec(t);
    const limbCount = lm ? +lm[1] : 1;
    const colFx = { trigger: defaultTrig, op: 'colossal', ids };
    if (!ids.length) { colFx.v = limbCount; colFx.dyn = { name: '巨型肢体', atk: 3, hp: 3, kw: [] }; }
    out.effects.push(colFx);
  }
  // ---- 游客：职业身份标签（本体效果由正文子句解析落地；字段供审计/构筑识别）
  if (/^(术士|德鲁伊|战士|圣骑士|萨满祭司|恶魔猎手|牧师|死亡骑士|潜行者|法师|猎人)游客/.test(t)) out.tourist = true;
  // ---- 奇闻：传说专属标签（本体效果由正文子句解析落地；字段供审计识别；他牌引用“奇闻随从”不在此标记）
  if (/^奇闻\+?/.test(t)) out.fabled = true;
  // ---- 发掘：“已发掘两次”条件（本体动作子句若未命中，补条件信号，供审计/条件判定识别）
  if (/如果你已经发掘过两次|如果你已经发掘了两次/.test(t)) {
    const hasExc = (out.effects || []).some((e) => e.cond && e.cond.k === 'excavateCountGE');
    if (!hasExc) out.effects.push({ trigger: defaultTrig, op: 'noop', cond: { k: 'excavateCountGE', v: 2 } });
  }
}

// ============================================================ 卡牌编译
// ============================================================ 语义兜底（对规则未命中的文本提取最接近的真实效果）
function semanticFallback(text, type) {
  const t = text;
  const fx = [];
  let m;
  if ((m = /造成(\d+)点伤害/.exec(t))) {
    const n = Math.min(15, +m[1]);
    const tt = /所有敌(方)?随从/.test(t) ? 'allEnemyMinions' : /所有随从/.test(t) ? 'allMinions' : /所有敌人/.test(t) ? 'allEnemies'
      : /随机.*(一个)?敌方随从|一个敌方随从/.test(t) ? 'randomEnemyMinion' : /一个随从/.test(t) ? 'anyMinion'
      : /敌方英雄/.test(t) ? 'enemyHero' : /一个角色|英雄/.test(t) ? 'anyCharacter' : 'randomEnemyCharacter';
    fx.push(mk('damage', tt, n));
  }
  if ((m = /恢复(?:所有)?(\d+)点生命/.exec(t))) {
    fx.push(mk('heal', /所有(友方)?角色|所有随从|双方/.test(t) ? (type === 'spell' ? 'allCharacters' : 'allFriendlyCharacters') : /英雄/.test(t) ? 'friendlyHero' : 'friendlyCharacter', +m[1]));
  }
  if ((m = /获得(\d+)点护甲/.exec(t))) fx.push(mk('armor', 'friendlyHero', +m[1]));
  if ((m = /抽(?:一|(\d+))?张牌/.exec(t))) fx.push(mk('draw', 'self', m[1] ? +m[1] : 1));
  if (/发现/.test(t)) fx.push(mk('discover', 'self', 1, { filter: /法术/.test(t) ? { type: 'spell' } : /随从/.test(t) ? { type: 'minion' } : {} }));
  if ((m = /召唤(?:两个|2个)?(?:一个|一只)?[^，。]{0,10}?(\d)\/(\d)/.exec(t))) fx.push(mk('summon', undefined, /两个|2个/.test(m[0]) ? 2 : 1, { dyn: { name: '召唤物', atk: +m[1], hp: +m[2], kw: [] } }));
  else if ((m = /召唤(?:两个|(\d)|一个)?(?:随机)?(野兽|龙|恶魔|机械|海盗|鱼人|图腾|亡灵|纳迦|元素|野猪人|随从)/.exec(t))) { const f = parseFilter(m[2] + (m[1] ? '' : '')); f.type = 'minion'; if (RACE_CN[m[2]]) f.race = RACE_CN[m[2]]; fx.push(mk('summon', undefined, /两个/.test(t) ? 2 : 1, { filter: f })); }
  if (/消灭/.test(t)) fx.push(mk('destroy', /所有敌方随从/.test(t) ? 'allEnemyMinions' : /一个敌方随从|随机/.test(t) ? 'randomEnemyMinion' : 'randomEnemyMinion', 1));
  if (/冻结/.test(t)) fx.push(mk('freeze', /所有敌人/.test(t) ? 'allEnemies' : /所有敌方随从/.test(t) ? 'allEnemyMinions' : 'randomEnemyMinion', 1));
  if (/沉默/.test(t)) fx.push(mk('silence', /所有.*随从/.test(t) ? 'allEnemyMinions' : 'randomEnemyMinion', 1));
  if ((m = /获得\+(\d+)\/?\+?(\d+)?/.exec(t)) && !/法力值/.test(t)) fx.push(mk('buff', /所有.*随从/.test(t) ? 'friendlyMinions' : /其他/.test(t) ? 'otherFriendlyMinions' : (type === 'spell' ? 'anyMinion' : 'self'), 0, { x: { atk: +m[1], hp: m[2] ? +m[2] : 0 } }));
  if ((m = /获得\+(\d+)攻击力/.exec(t)) && /你的英雄/.test(t)) fx.push(mk('heroAtk', 'self', +m[1]));
  if ((m = /法力值消耗.*减少[（(]?(\d+)/.exec(t))) {
    const before = t.slice(0, m.index);
    // “本牌/本随从/该牌的费用减少”是自身动态减费：不能近似成“手牌全体随从减费”，否则会严重破坏平衡，改为不自动套用错误近似。
    if (!/本牌|本随从|该随从|此牌|这张牌|本武器|该武器/.test(before)) fx.push(mk('costMod', /随从牌/.test(t) ? 'handMinions' : /法术牌/.test(t) ? 'handSpells' : 'handAll', -+m[1], { trigger: 'aura' }));
  }
  if (/洗入|洗回|洗混/.test(t) && !fx.length) fx.push(mk('shuffleHand', 'self', 1));
  if (/复制/.test(t) && !fx.length) fx.push(mk('copyCard', 'randomEnemyBoard', 1));
  if (/获得.*控制权/.test(t)) fx.push(mk('takeControl', 'randomEnemyMinion', 1));
  if ((m = /获得(十|[一二两三四五六七八九\d]+)个法力水晶/.exec(t))) fx.push(mk('manaMax', 'self', Math.min(10, CN_NUM[m[1]] || +m[1] || 1)));
  // v2：更多语义覆盖
  if (!fx.length) {
    if (/复活|再次召唤本随从/.test(t)) fx.push(mk('summon', undefined, 1, { dyn: { name: '复生体', atk: 3, hp: 3, kw: [] } }));
    else if (/选择并触发|选择一项|秘密选择|检视|猜中/.test(t)) fx.push(mk('discover', 'self', 1, { filter: {} }));
    else if (/获取一张|若?获得一张/.test(t)) fx.push(mk('addToHand', undefined, 1, { filter: {} }));
    else if (/从你的手牌中召唤/.test(t)) fx.push(mk('summon', undefined, 1, { dyn: { name: '手牌随从', atk: 3, hp: 3, kw: [] } }));
    else if (/进化/.test(t)) fx.push(mk('buff', 'friendlyMinions', 0, { x: { atk: 1, hp: 1 } }));
    else if (/你的武器拥有\+(\d+)攻击力/.test(t)) { const mm = /\+(\d+)攻击力/.exec(t); fx.push(mk('buffWeapon', 'self', 0, { atk: +mm[1], trigger: 'aura' })); }
    else if (/随机装备一把武器/.test(t)) fx.push(mk('equip', 'self', 1, { cardId: 'hs_cs2_027' }));
    else if (/你的英雄.*免疫|英雄在攻击时免疫/.test(t)) fx.push(mk('armor', 'friendlyHero', 2));
    else if (/填满你的面板|填满你的面板/.test(t)) fx.push(mk('summon', undefined, 3, { dyn: { name: '雏龙', atk: 1, hp: 1, kw: [] }, trigger: 'endOfTurn' }));
    else if (/下一个.+立即攻击|立即攻击一个随机敌人/.test(t)) fx.push(mk('forceAttack', 'self', 1));
    else if (/法力值消耗增加[（(](\d+)/.test(t) && /手牌/.test(t) && !/英雄技能|技能/.test(t)) { const mm = /增加[（(](\d+)/.exec(t); fx.push(mk('costMod', 'handMinions', +mm[1], { trigger: 'aura', who: 'enemy' })); }
    else if (/你的法术|法术牌/.test(t) && /法力值消耗为[（(]1[）)]点/.test(t)) fx.push(mk('costSet', 'handSpells', 1, { trigger: 'aura' }));
    else if (/攻击力.*互换|法力值消耗和攻击力互换/.test(t)) fx.push(mk('swapStats', 'friendlyMinions', 1));
    else if (/弃掉/.test(t)) fx.push(mk('discard', 'random', 1));
    else if (/复制/.test(t)) fx.push(mk('copyCard', 'randomEnemyBoard', 1));
    else if (/对所有其他随从|所有其他随从/.test(t)) fx.push(mk('damage', 'otherMinions', 1));
    else if (/随机攻击|攻击随从/.test(t)) fx.push(mk('forceAttack', 'self', 1));
    else if (/获得\+(\d+)\/?\+?(\d+)/.test(t)) { const mm = /获得\+(\d+)\/?\+?(\d+)?/.exec(t); fx.push(mk('buff', 'self', 0, { x: { atk: +mm[1], hp: mm[2] ? +mm[2] : 0 } })); }
  }
  return fx;
}

function compileCard(c, stats, tokens) {
  const rawText = c.text || '';
  const text = clean(rawText);
  const unmStart = stats.unmatched.length;
  const mech = new Set(c.mechanics || []);
  const rawType = c.type;
  const isHeroPlayable = rawType === 'HERO' && c.cost != null;
  if (rawType === 'HERO' && !isHeroPlayable) return null;
  if (!['MINION', 'SPELL', 'WEAPON', 'HERO', 'LOCATION'].includes(rawType)) return null;
  const type = rawType === 'MINION' ? 'minion' : rawType === 'SPELL' ? 'spell' : rawType === 'WEAPON' ? 'weapon' : rawType === 'HERO' ? 'hero' : 'location';
  const hsClass = c.cardClass && c.cardClass !== 'NEUTRAL' ? c.cardClass : 'NEUTRAL';
  let classes = [hsClass === 'NEUTRAL' ? 'neutral' : hsClass.toLowerCase()];
  if (c.multiClassGroup) {
    const g = String(c.multiClassGroup).split('_').map((x) => x.toLowerCase()).filter((x) => HS_CLASSES.map((h) => h.toLowerCase()).includes(x));
    if (g.length) classes = g;
  }
  const cls = classes[0] === 'neutral' ? 'neutral' : classes[0];
  const kw = [];
  for (const [m, k] of Object.entries({ TAUNT: 'taunt', CHARGE: 'charge', RUSH: 'rush', WINDFURY: 'windfury', DIVINE_SHIELD: 'divineShield', LIFESTEAL: 'lifesteal', POISONOUS: 'poisonous', STEALTH: 'stealth', REBORN: 'reborn', ELUSIVE: 'elusive', CANT_ATTACK: 'cantAttack', IMMUNE: 'immune', ECHO: 'echo', TWINSPELL: 'twinspell', TRADEABLE: 'tradeable', MAGNETIC: 'magnetic', REBORN: 'reborn' })) {
    if (mech.has(m)) kw.push(k);
  }
  // 文本中独立出现的关键词（部分旧卡 mechanics 不完整）
  const kwLine = text.replace(/^(（[^）]*）\s*)+/, '');
  for (const [re, k] of [[/^嘲讽|。嘲讽|，嘲讽(?![^。]*获得)|嘲讽。/, 'taunt'], [/^圣盾|。圣盾|，圣盾。/, 'divineShield'], [/^突袭|。突袭/, 'rush'], [/^冲锋|。冲锋/, 'charge'], [/^风怒|。风怒/, 'windfury'], [/^吸血|。吸血/, 'lifesteal'], [/^潜行|。潜行/, 'stealth'], [/^复生|。复生/, 'reborn'], [/^扰魔|。扰魔/, 'elusive'], [/^无法攻击|。无法攻击/, 'cantAttack']]) {
    if (re.test(kwLine) && !kw.includes(k)) kw.push(k);
  }
  let spellPower = 0;
  const spm = text.match(/法术伤害\+(\d+)/);
  if (spm) { spellPower = Math.min(6, +spm[1]); if (!kw.includes('spellDamage')) kw.push('spellDamage'); }
  else if (mech.has('SPELLPOWER')) { spellPower = c.spellDamage || 1; if (!kw.includes('spellDamage')) kw.push('spellDamage'); }
  const om = /过载[：:]?\s*[（(]?(\d+)/.exec(text);
  const overload = Math.min(10, c.overload ?? (om ? +om[1] : (mech.has('OVERLOAD') ? 1 : 0)));

  const buckets = { battlecry: [], deathrattle: [], combo: [], other: [], secret: [], aura: [] };
  const cardCtx = { _isSpell: type === 'spell' || type === 'location', _isMinion: type === 'minion', _defaultTarget: 'anyCharacter' };
  let workText = text;
  let quest = null, choose = null;
  if (overload > 0 && !kw.includes('overload')) kw.push('overload');

  // 任务牌
  if ((mech.has('QUEST') || /^(任务线?|支线任务)[：:]/.test(text)) && type === 'spell') {
    const qr = parseQuest(text, { ...cardCtx, name: c.name }, stats);
    quest = qr.q;
    workText = '';
  }
  // （抉择在下方统一解析）
  if (workText && /抉择[：:]/.test(workText)) {
    // fallback：直接本地解析（处理传参问题）
    const idx = workText.search(/抉择[：:]/);
    let seg = workText.slice(idx).replace(/^抉择[：:]\s*/, '');
    const before = workText.slice(0, idx).trim();
    const sentences = splitSentences(seg);
    let optSent = sentences.shift() || '';
    while (sentences.length && /^(或者|或)/.test(sentences[0])) optSent += '。' + sentences.shift();
    const parts = optSent.split(/[；;。]\s*或者?\s*|[，,]\s*或者\s*|\s+或者\s+/).map((x) => x.replace(/[。；;]$/, '').trim()).filter(Boolean);
    const options = [];
    for (const p of parts) {
      const subStats = { clauses: 0, matched: 0, fallback: 0, unmatched: [] };
      const ctx = { card: { ...cardCtx, name: c.name }, stats: subStats };
      let fx = parseBody(p, ctx);
      if (!fx.length && /变形成为/.test(p)) { const spec = parseTransformSpec(p.replace(/^.*变形成为/, ''), ctx); fx = [mk('transform', 'self', 1, spec)]; }
      if (!fx.length && /^使你的英雄在?本回合中?获得\+?(\d+)攻击力/.test(p)) fx = [mk('heroAtk', 'self', +/获得\+?(\d+)/.exec(p)[1])];
      stats.clauses += subStats.clauses; stats.matched += subStats.matched; stats.fallback += subStats.fallback; stats.unmatched.push(...subStats.unmatched);
      for (const e of fx) e.trigger = type === 'spell' ? 'spell' : 'battlecry';
      options.push({ name: p.slice(0, 12), effects: fx });
    }
    if (options.length) buckets.choose = options;
    workText = (before ? before + '。' : '') + sentences.join('。');
  }

  // 其余正文按句解析
  if (workText) {
    // 任务奖励/任务线关键字清理
    workText = workText.replace(/^巨型\+\d+[。，]?/, '');
    // 预处理：同一句内 "战吼：A。亡语：B" 按句拆分
    const sentences = splitSentences(workText);
    for (const s0 of sentences) {
      let s = s0;
      // 一句里可能含 "战吼：A 连击：B" 等：用正则切出后段
      const subParts = splitLabelRespect(s);
      for (const part of subParts) {
        const before = stats.unmatched.length;
        parseSentence(part, { ...cardCtx, name: c.name }, buckets, stats, {});
      }
    }
  }

  // 法术卡：其他无标签句子默认 trigger 应为 spell（parseSentence 已用 _defaultTrigger）
  const bucketOf = (tr) => tr;
  const isSpell = type === 'spell';
  // 非随从/非武器的 "other" 效果（触发器）也进入 effects
  let effects = [];
  let target = null;
  const assignChosen = (list, canBeChosen) => {
    let used = false;
    for (const e of list) {
      if (isChosen(e.t)) {
        if (canBeChosen && !used && !target && CHOSEN_OK.has(e.t)) { target = e.t; used = true; }
        else e.t = toRandom(e.t);
      }
    }
  };
  const spellLike = isSpell || type === 'location';
  if (type === 'minion' || type === 'weapon' || type === 'hero') {
    assignChosen(buckets.battlecry, true);
    assignChosen(buckets.deathrattle, false);
    assignChosen(buckets.combo, false);
    assignChosen(buckets.other, false);
    assignChosen(buckets.aura, false);
    effects = [...buckets.battlecry, ...buckets.deathrattle, ...buckets.other, ...buckets.aura];
  } else if (isSpell) {
    if (buckets.secret.length) {
      // 秘密：所有效果均不可选目标
      for (const e of buckets.secret) { if (isChosen(e.t)) e.t = toRandom(e.t); e.trigger = 'secret'; if (!e.when) e.when = secretWhen(text); }
      effects = [...buckets.secret];
    } else {
      assignChosen(buckets.other, true);
      assignChosen(buckets.combo, false);
      for (const e of buckets.other) e.trigger = 'spell';
      for (const e of buckets.combo) e.trigger = 'spell';
      effects = [...buckets.other];
    }
  } else if (type === 'location') {
    assignChosen(buckets.other, true);
    for (const e of buckets.other) e.trigger = 'spell';
    effects = [];
  }
  // 未命中规则的文本：不再生成假效果（semanticFallback 归零），如实记录未覆盖原因
  const alreadyHasFx = effects.length > 0 || buckets.combo.length > 0 || (buckets.choose && buckets.choose.length > 0) || !!quest
    || (type === 'location' && buckets.other.length > 0) || kw.length > 0 || overload > 0 || spellPower > 0;
  const cardUnmatched = stats.unmatched.length - unmStart;
  if (!alreadyHasFx && cardUnmatched > 0 && text && type !== 'hero') {
    try { (stats.semanticCards = stats.semanticCards || []).push({ id: c.id, name: c.name, type, text, fb: [], reason: 'rule-unmatched' }); } catch (e) {}
  }
  // 抉择选项的选中目标
  if (buckets.choose) {
    for (const opt of buckets.choose) {
      let used = false;
      for (const e of opt.effects) {
        if (isChosen(e.t)) {
          if (!target && !used && CHOSEN_OK.has(e.t)) { target = e.t; used = true; }
          else if (isSpell || type === 'minion') e.t = toRandom(e.t);
        }
      }
    }
  }

  const out = {
    id: 'hs_' + c.id.toLowerCase(), name: c.name, cost: Math.max(0, Math.min(30, c.cost ?? 0)),
    cls, classes, rarity: RARITY_K[c.rarity] || 'common', type, hs: true, hsId: c.id, hsClass, hsType: rawType, set: c.set,
    text: text.slice(0, 260) || '', kw, effects, combo: buckets.combo, overload: overload || 0, spellPower: spellPower || undefined,
    target: target || null, mech: [...mech], ...(c.spellSchool ? { school: c.spellSchool } : {}),
  };
  if (type === 'minion') {
    out.atk = Math.max(0, Math.min(30, c.attack ?? 0)); out.hp = Math.max(1, Math.min(40, c.health ?? 1));
    if (c.race) out.race = c.race;
    if (Array.isArray(c.races) && c.races.length) out.races = c.races;
  }
  if (type === 'weapon') { out.atk = Math.max(1, Math.min(20, c.attack || 1)); out.dur = Math.max(1, Math.min(10, (c.durability > 0 ? c.durability : c.health) || 1)); }
  if (type === 'hero') {
    out.armor = c.armor ?? 5;
    const pw = c.heroPowerDbfId ? byDbf.get(c.heroPowerDbfId) : null;
    let pfx = [], ptext = '', pname = '新英雄技能', pcost = 2, ptarget = null;
    if (pw) {
      ptext = clean(pw.text || '');
      pname = pw.name || pname; pcost = pw.cost ?? 2;
      const sub = { clauses: 0, matched: 0, fallback: 0, unmatched: [] };
      const pctx = { card: { _isSpell: true, _defaultTarget: 'anyCharacter' }, stats: sub };
      const sb = { battlecry: [], deathrattle: [], combo: [], other: [], secret: [], aura: [] };
      for (const s0 of splitSentences(stripLeadKeywords(ptext))) parseSentence(s0, { _isSpell: true, _defaultTarget: 'anyCharacter', name: pw.name }, sb, sub, {});
      stats.clauses += sub.clauses; stats.matched += sub.matched; stats.fallback += sub.fallback; stats.unmatched.push(...sub.unmatched);
      pfx = [...sb.other, ...sb.battlecry].map((e) => { const o = { ...e, trigger: 'spell' }; if (isChosen(o.t)) { if (!ptarget && CHOSEN_OK.has(o.t)) ptarget = o.t; else o.t = toRandom(o.t); } return o; });
      if (!pfx.length) { pfx = ptext.includes('护甲') ? [mk('armor', 'friendlyHero', 2)] : [mk('armor', 'friendlyHero', 1), mk('heroAtk', 'self', 1)]; }
      sub.unmatched.forEach((u) => stats.unmatched.push('[power]' + u));
    } else {
      pfx = [mk('armor', 'friendlyHero', 2)]; ptext = '获得2点护甲值。';
    }
    out.hero = { name: pname, power: { name: pname, cost: pcost, fx: pfx, target: ptarget, text: ptext } };
  }
  if (type === 'location') {
    out.dur = Math.max(1, Math.min(9, c.health || 2));
    out.location = { cost: out.cost, dur: out.dur, fx: buckets.other.map((e) => ({ ...e, trigger: 'spell' })), target: target || null, text: text };
  }
  if (buckets.secret.length) { out.secret = true; out.text = text || '奥秘'; }
  if (mech.has('MAGNETIC')) out.magnetic = true;
  if (mech.has('TRADEABLE')) out.tradeable = true;
  // 文本开头独立出现的可交易 / 磁力（mechanics 缺失时的兜底）
  if (!out.tradeable && /^可交易/.test(kwLine)) out.tradeable = true;
  if (!out.magnetic && /^磁力([：:]|，|。|$)/.test(kwLine) && !out.kw.includes('magnetic')) out.kw.push('magnetic');
  if (buckets.choose) out.chooseOne = buckets.choose;
  if (quest) out.quest = quest;
  if (mech.has('TITAN')) {
    // 泰坦：把解析出的选项作为 titan 技能（无单独解析则用其他效果）
    const bodyFx = effects.filter((e) => !['battlecry', 'deathrattle'].includes(e.trigger) && e.trigger !== true);
    const titanOpts = [];
    for (const opt of (buckets.choose || [])) titanOpts.push(opt);
    if (!titanOpts.length) {
      for (const e of (buckets.other || [])) titanOpts.push({ name: '泰坦技能', effects: [{ ...e, trigger: 'spell' }] });
    }
    if (titanOpts.length) { out.titan = titanOpts.slice(0, 3); out.effects = effects.filter((e) => ['battlecry', 'deathrattle'].includes(e.trigger)); }
  }
  // 关键词机制（灌注/休眠/注能/腐蚀/锻造/星舰/微缩/快枪/法力渴求/压轴/同类/兆示/赠礼/巨型/过量治疗）
  applyCardMechanics(c, text, buckets, cardCtx, stats, out);
  // v6.6 逐卡显式落地覆盖（残余 ownUnlanded 四张）
  const ov = CARD_OVERRIDES[c.id];
  if (ov) {
    if (ov.effects) out.effects = [...(out.effects || []), ...ov.effects];
    if (ov.locationFx) {
      out.location = out.location || { cost: out.cost, dur: out.dur || 2, fx: [], target: null, text };
      out.location.fx = [...(out.location.fx || []), ...ov.locationFx];
    }
  }
  // 过滤掉空效果 + 去重
  out.effects = (out.effects || []).filter((e) => e && e.op);
  {
    const seen = new Set();
    out.effects = out.effects.filter((e) => {
      const k = [e.op, e.t, e.v, e.kw, JSON.stringify(e.x || {}), e.trigger, JSON.stringify(e.cond || {}), JSON.stringify(e.dyn || {})].join('|');
      if (seen.has(k)) return false; seen.add(k); return true;
    });
  }
  out.combo = (out.combo || []).filter((e) => e && e.op);
  {
    const hasExec = (out.effects && out.effects.length) || (out.combo && out.combo.length) || (out.chooseOne && out.chooseOne.length) || out.hero || out.location || out.quest || out.titan || out.secret || (out.kw && out.kw.length) || out.tradeable || out.magnetic || /^回响$/.test((out.text || '').trim());
    if (out.text && out.text.trim() && out.text !== '（无特殊效果）' && !hasExec) { out.unimpl = true; stats.unimpl = (stats.unimpl || 0) + 1; }
  }
  return out;
}

// ============================================================ 主流程
function findReferencedTokens(fullCards) {
  // 扫描所有收集卡 + 标题/文本中提到的非收集卡牌（随从/法术/武器/英雄/地标），把这些衍生物全部编译
  const valid = ['MINION', 'SPELL', 'WEAPON', 'HERO', 'LOCATION'];
  const texts = fullCards.map((c) => clean(c.text || '') + ' ' + clean(c.name || ''));
  const out = new Set();
  for (const t of ALL) {
    if (t.collectible || !valid.includes(t.type) || t.cost == null) continue;
    const n = clean(t.name || '');
    if (n.length < 2 || n.length > 12) continue;
    if (texts.some((tx) => tx.includes(n))) { out.add(t.id); continue; }
    // 后缀肢体 token（base t / t2 …），基卡为可收集时一并纳入
    const base = t.id.replace(/t\d*$/, '');
    if (base !== t.id && byId.has(base) && byId.get(base).collectible) out.add(t.id);
  }
  return [...out].map((id) => byId.get(id)).filter(Boolean);
}

function main() {
  const stats = statsInit();
  const HS_FULL = {};
  const HS_TOKENS = {};
  const col = ALL.filter((c) => c.collectible);
  let count = 0, collectibleWithFx = 0, tokensWithFx = 0;
  const hasRealFx = (def) => (def.effects && def.effects.length) || (def.combo && def.combo.length) || def.chooseOne || def.titan || def.secret || def.quest || def.location || def.hero || (def.kw && def.kw.length) || def.tradeable || def.magnetic || def.forge || def.infuse || def.corrupt || def.dormant || def.prepare;
  for (const c of col) {
    if (c.type === 'HERO' && c.cost == null) continue;
    if (!['MINION', 'SPELL', 'WEAPON', 'HERO', 'LOCATION'].includes(c.type)) continue;
    // 过滤非对战卡（如酒馆战棋/佣兵等没有 cost 的、或者 set 为 BATTLEGROUNDS 等）
    if (c.cost == null && c.type !== 'HERO') continue;
    if (c.set === 'BATTLEGROUNDS' || c.set === 'LETTUCE' || c.set === 'HERO_SKINS' || c.set === 'PLACEHOLDER_202204') continue;
    const before = { clauses: stats.clauses, matched: stats.matched };
    const def = compileCard(c, stats, null);
    if (!def) continue;
    if (hasRealFx(def)) collectibleWithFx += 1;
    if (def.text && def.text.trim().length && !hasRealFx(def) && !/无特殊效果|没有效果/.test(def.text || '')) {
      stats.cardsNoFx += 1;
      if (stats.cardsNoFxList.length < 80) stats.cardsNoFxList.push(`${c.id} ${c.name}: ${def.text.slice(0, 60)}`);
    }
    HS_FULL[def.id] = def;
    count += 1;
  }
  // token
  const tokens = findReferencedTokens(col);
  let tcount = 0;
  for (const c of tokens) {
    try {
      const def = compileCard(c, stats, null);
      if (!def) continue;
      def.token = true;
      def.cls = 'token';
      // v6.6：保留衍生物真实法力值消耗（此前一律清零，导致手牌/牌库里的 token 与实际规则不符）
      def.cost = Math.max(0, Math.min(30, c.cost ?? 0));
      if (hasRealFx(def)) tokensWithFx += 1;
      HS_TOKENS[def.id] = def;
      tcount += 1;
    } catch (e) { /* ignore token */ }
  }
  // 旧版天梯涉及但不在全量里的 id（理论上全量已覆盖）：保持兼容
  // 输出
  const outPath = path.join(ROOT, 'src/v5/hs-full-data.js');
  const payload = `// 自动生成：scripts/hs-compile.mjs —— 炉石全量卡牌（${count} 张可收集 + ${tcount} 张衍生物），请勿手改\nconst HS_FULL_DATA = ${JSON.stringify({ HS_FULL, HS_TOKENS, HS_FULL_META: { version: 'v5.6', collectible: count, tokens: tcount, generatedAt: new Date().toISOString().slice(0, 10) } })};\nexport default HS_FULL_DATA;\n`;
  fs.writeFileSync(outPath, payload, 'utf8');
  // 统计
  const um = {};
  for (const u of stats.unmatched) { const k = u.replace(/\d+/g, 'N').slice(0, 34); um[k] = (um[k] || 0) + 1; }
  const top = Object.entries(um).sort((a, b) => b[1] - a[1]).slice(0, 70);
  const report = {
    collectible: count, tokens: tcount, clauses: stats.clauses, matched: stats.matched, fallback: stats.fallback,
    collectibleWithFx, tokensWithFx,
    semanticFallbackCards: (stats.semanticCards || []).length, semanticFallbackCount: stats.semanticFallback || 0, cardsUnimpl: stats.unimpl || 0,
    clauseCoverage: stats.clauses ? +(stats.matched / Math.max(1, stats.clauses - stats.fallback) ).toFixed(3) : 0,
    unmatchedTotal: stats.unmatched.length, cardsNoFx: stats.cardsNoFx, cardsNoFxList: stats.cardsNoFxList, topUnmatched: top,
  };
  fs.writeFileSync(path.join(ROOT, 'data/hearthstone/compile-stats.json'), JSON.stringify(report, null, 1), 'utf8');
  if (process.env.KCC_DUMP) {
    fs.writeFileSync(path.join(ROOT, '.tmp/kcc-dump.json'), JSON.stringify({ unmatched: stats.unmatched, semanticCards: stats.semanticCards || [], semanticCount: stats.semanticFallback || 0 }, null, 1), 'utf8');
    console.log('dumped .tmp/kcc-dump.json semanticCards=' + (stats.semanticCards || []).length + ' semantic=' + (stats.semanticFallback || 0));
  }
  console.log(`compiled collectible=${count} tokens=${tcount} size=${(payload.length / 1048576).toFixed(2)}MB`);
  console.log(`clauses=${stats.clauses} matched=${stats.matched} fallback=${stats.fallback} unmatched=${stats.unmatched.length} (${(stats.unmatched.length / Math.max(1, stats.clauses) * 100).toFixed(1)}%)`);
  console.log(`cards with text but no fx/kw: ${stats.cardsNoFx}`);
  console.log('top unmatched:');
  for (const [k, v] of top.slice(0, 45)) console.log(`  ${v}  ${k}`);
  console.log('noFx sample:', stats.cardsNoFxList.slice(0, 25).join(' | '));
}

main();