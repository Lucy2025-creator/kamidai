// 生成 src/v5/hs-card-index.js：dbfId 映射、英雄映射、死亡骑士符文、扩展包名称、标准环境集合、特殊构筑牌
// 数据源：data/hearthstone/cards.collectible.zhCN.json + cards.all.zhCN.json + src/v5/hs-full-data.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const col = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/hearthstone/cards.collectible.zhCN.json'), 'utf8'));
const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/hearthstone/cards.all.zhCN.json'), 'utf8'));
const fullMod = await import('../src/v5/hs-full-data.js');
const FULL = fullMod.default.HS_FULL;

const DBF_TO_ID = {};
const ID_TO_DBF = {};
const CARD_RUNES = {};
for (const c of col) {
  const id = 'hs_' + String(c.id).toLowerCase();
  if (!FULL[id]) continue;
  DBF_TO_ID[c.dbfId] = id;
  ID_TO_DBF[id] = c.dbfId;
  if (c.runeCost) {
    const r = c.runeCost;
    if (r && (r.blood || r.frost || r.unholy)) CARD_RUNES[id] = { blood: r.blood || 0, frost: r.frost || 0, unholy: r.unholy || 0 };
  }
}

const CLASS_MAP = { WARRIOR: 'warrior', PALADIN: 'paladin', HUNTER: 'hunter', ROGUE: 'rogue', PRIEST: 'priest', DEATHKNIGHT: 'deathknight', SHAMAN: 'shaman', MAGE: 'mage', WARLOCK: 'warlock', DRUID: 'druid', DEMONHUNTER: 'demonhunter' };
const HERO_DBF_TO_CLASS = {};
for (const c of all) {
  if (c.type === 'HERO' && c.dbfId && CLASS_MAP[c.cardClass]) HERO_DBF_TO_CLASS[c.dbfId] = CLASS_MAP[c.cardClass];
}
// 每职业一个默认英雄 dbfId（导出时尽量用标准原版英雄）
const HERO_CLASS_DEFAULT = {};
for (const c of all) {
  if (c.type === 'HERO' && c.dbfId && CLASS_MAP[c.cardClass]) {
    const cls = CLASS_MAP[c.cardClass];
    if (!HERO_CLASS_DEFAULT[cls] || /^HERO_0/.test(String(c.id))) HERO_CLASS_DEFAULT[cls] = c.dbfId;
  }
}

// 扩展包中文名（按上线顺序；未列出的使用代码本身）
const SET_NAMES = {
  CORE: '核心系列', EVENT: '活动系列', VANILLA: '经典', LEGACY: '传承', EXPERT1: '专家级', CORE_HIDDEN: '核心隐藏',
  NAXX: '纳克萨玛斯', GVG: '地精大战侏儒', BRM: '黑石山', TGT: '冠军的试炼', LOE: '探险者协会', WOG: '上古之神的低语', KARA: '卡拉赞', GANGS: '加基森', UNG: '安戈洛', ICC: '冰封王座', LOOT: '狗头人', GIL: '女巫森林', TBP: '砰砰计划', DALARAN: '暗影崛起', ULDUM: '奥丹姆', DRG: '巨龙降临', YOP: '迦拉克隆的觉醒', BT: '外域的灰烬', SCH: '通灵学园', DMF: '疯狂的暗月马戏团', BAR: '贫瘠之地', STORMWIND: '暴风城', ALTERAC: '奥特兰克', TID: '沉没之城', REVENDRETH: '纳斯利亚堡', MARCH_OF_THE_LICH_KING: '巫妖王的进军', FESTIVAL_OF_LEGENDS: '传奇音乐节', TITANS: '泰坦诸神', WILD_WEST: '狂野西部', WHIZBANGS_WORKSHOP: '威兹班的工坊', ISLAND_VACATION: '胜地历险记', THE_LOST_CITY: '失落之城', EMERALD_DREAM: '翡翠梦境', TIME_TRAVEL: '时空漫游', ESCAPEFROM_VIOLET_HOLD: '逃离紫罗兰监狱', CATACLYSM: '大灾变', WONDERS: '奇观', BE: '黑暗帝国', SPACE: '星舰', DEEP: '深渊', JAIL: '紫罗兰监狱', MEND: '治愈', FIR: '炉火', END: '终局', TLC: '失落之城',
};
// 标准环境（2026 轮换后）：核心 + 2025–2026 扩展包
const STANDARD_SETS = ['CORE', 'EVENT', 'THE_LOST_CITY', 'EMERALD_DREAM', 'TIME_TRAVEL', 'ESCAPEFROM_VIOLET_HOLD', 'CATACLYSM', 'BE'];

// 特殊构筑牌
const SPECIAL = {
  renathal: ['hs_rev_018', 'hs_core_rev_018'],
  azalina: ['hs_jail_430'],
  rafaam: ['hs_time_005'],
  baku: ['hs_gil_826', 'hs_core_gil_826'],
  genn: ['hs_gil_692', 'hs_core_gil_692'],
  zilliax: ['hs_toy_330'],
  etc: ['hs_etc_080'],
  beastKing: ['hs_jail_831'],
  beatrix: ['hs_jail_397'],
};
const allById = new Map(all.map((c) => [c.id, c]));
const ZILLIAX_MODULES = ['TOY_330t92', 'TOY_330t93', 'TOY_330t94', 'TOY_330t95', 'TOY_330t96', 'TOY_330t97', 'TOY_330t98', 'TOY_330t99']
  .map((rawId) => allById.get(rawId)).filter(Boolean).map((c) => ({
    id: 'hs_zilliax_' + c.id.toLowerCase().split('t').pop(), name: c.name, cost: c.cost || 0, atk: c.attack || 0, hp: c.health || 0,
    text: String(c.text || '').replace(/<[^>]+>/g, '').replace(/\$/g, '').replace(/\n/g, ' ').trim(),
  }));

const out = `// 自动生成：scripts/build-hs-card-index.mjs —— 炉石 dbfId 映射 / 英雄 / 死亡骑士符文 / 扩展包 / 标准环境 / 特殊构筑牌
export const DBF_TO_ID = ${JSON.stringify(DBF_TO_ID)};
export const ID_TO_DBF = ${JSON.stringify(ID_TO_DBF)};
export const HERO_DBF_TO_CLASS = ${JSON.stringify(HERO_DBF_TO_CLASS)};
export const HERO_CLASS_DEFAULT = ${JSON.stringify(HERO_CLASS_DEFAULT)};
export const CARD_RUNES = ${JSON.stringify(CARD_RUNES)};
export const SET_NAMES = ${JSON.stringify(SET_NAMES)};
export const STANDARD_SETS = ${JSON.stringify(STANDARD_SETS)};
export const SPECIAL_CARD_IDS = ${JSON.stringify(SPECIAL)};
export const ZILLIAX_MODULES = ${JSON.stringify(ZILLIAX_MODULES)};
export const HS_CARD_INDEX_META = ${JSON.stringify({ generatedAt: new Date().toISOString(), mapped: Object.keys(DBF_TO_ID).length, runeCards: Object.keys(CARD_RUNES).length, heroDbf: Object.keys(HERO_DBF_TO_CLASS).length })};
export default { DBF_TO_ID, ID_TO_DBF, HERO_DBF_TO_CLASS, HERO_CLASS_DEFAULT, CARD_RUNES, SET_NAMES, STANDARD_SETS, SPECIAL_CARD_IDS, ZILLIAX_MODULES };
`;
fs.writeFileSync(path.join(ROOT, 'src/v5/hs-card-index.js'), out, 'utf8');
console.log('hs-card-index.js written', Object.keys(DBF_TO_ID).length, 'dbf,', Object.keys(CARD_RUNES).length, 'rune cards,', Object.keys(HERO_DBF_TO_CLASS).length, 'heroes, zilliax modules', ZILLIAX_MODULES.length);