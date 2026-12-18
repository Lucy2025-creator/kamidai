// KAMIDAI v5.1 · 视觉设定（炉石式卡框 / 杀戮尖塔式羊皮纸 / 职业故事 / 关键词 / 状态 / 棋盘）
import { KW_DESC } from '../cards.js';
import { STATUS_META } from '../status.js';

export const CLS_META = {
  blade: { name: '绯月武士', short: '绯月武士', color: '#e2574c', deep: '#3c0d14', mid: '#8c1d28', glow: '#ffb35c', emblem: 'katana', hero: './v5/hero_blade.jpg', archetype: '武器 · 护甲 · 冲锋', difficulty: 2, rating: '★★☆☆☆' },
  shrine: { name: '白狐巫女', short: '白狐巫女', color: '#ff9d6e', deep: '#4a1710', mid: '#a83a26', glow: '#ffe0b0', emblem: 'torii', hero: './v5/hero_shrine.jpg', archetype: '圣盾 · 亡语 · 仪式', difficulty: 1, rating: '★☆☆☆☆' },
  oni: { name: '鬼王', short: '鬼王', color: '#ff8a3c', deep: '#301006', mid: '#8f2f10', glow: '#ffd05c', emblem: 'oni', hero: './v5/hero_oni.jpg', archetype: '自伤 · 过载 · 力量', difficulty: 3, rating: '★★★☆☆' },
  onmyo: { name: '阴阳师', short: '阴阳师', color: '#9b8cff', deep: '#16143e', mid: '#3d328f', glow: '#bfe3ff', emblem: 'star', hero: './v5/hero_onmyo.jpg', archetype: '法术伤害 · 冻结 · 连击', difficulty: 4, rating: '★★★★☆' },
  shinobi: { name: '疾风忍者', short: '忍者', color: '#4fe0b8', deep: '#0a2724', mid: '#145a52', glow: '#d8ffe8', emblem: 'shuriken', hero: './v5/hero_shinobi.jpg', archetype: '连击 · 潜行 · 剧毒', difficulty: 3, rating: '★★★☆☆' },
  neutral: { name: '中立', short: '中立', color: '#d8b36a', deep: '#33261a', mid: '#6b5136', glow: '#ffe8b8', emblem: 'cloud', hero: '' },
  token: { name: '衍生', short: '衍生', color: '#b8a890', deep: '#2a241c', mid: '#4f4434', glow: '#efe3c8', emblem: 'cloud', hero: '' },
  // ---- 11 位炉石英雄（肖像与卡面底图来自 HearthstoneJSON 原始美术）
  warrior: { name: '战士·加尔鲁什', short: '战士', color: '#c0392b', deep: '#3a0f0c', mid: '#8c2a1d', glow: '#ffb37a', emblem: 'sword', hero: './v5/hero_warrior.jpg', archetype: '护甲 · 武器 · 冲锋', difficulty: 2, rating: '★★☆☆☆' },
  paladin: { name: '圣骑士·乌瑟尔', short: '圣骑士', color: '#f2c14e', deep: '#3a2a08', mid: '#a87b1e', glow: '#fff0b8', emblem: 'shield', hero: './v5/hero_paladin.jpg', archetype: '圣盾 · 治疗 · 新兵', difficulty: 1, rating: '★☆☆☆☆' },
  priest: { name: '牧师·安度因', short: '牧师', color: '#f5e6a8', deep: '#2e2a3a', mid: '#7a6a8a', glow: '#ffffff', emblem: 'light', hero: './v5/hero_priest.jpg', archetype: '治疗 · 圣盾 · 后期', difficulty: 1, rating: '★☆☆☆☆' },
  deathknight: { name: '死亡骑士·巫妖王', short: '死亡骑士', color: '#5ec8e8', deep: '#0a1f2a', mid: '#1d5a70', glow: '#d6f6ff', emblem: 'skull', hero: './v5/hero_deathknight.jpg', archetype: '亡灵 · 冲锋 · 复生', difficulty: 3, rating: '★★★☆☆' },
  warlock: { name: '术士·古尔丹', short: '术士', color: '#a569d8', deep: '#1e0f2a', mid: '#4f2370', glow: '#e0b3ff', emblem: 'eye', hero: './v5/hero_warlock.jpg', archetype: '抽牌 · 自伤 · 恶魔', difficulty: 3, rating: '★★★☆☆' },
  demonhunter: { name: '恶魔猎手·伊利丹', short: '恶魔猎手', color: '#39c96f', deep: '#0d2a18', mid: '#1e6b3a', glow: '#b6ffd0', emblem: 'claw', hero: './v5/hero_demonhunter.jpg', archetype: '利爪 · 强攻 · 恶魔', difficulty: 3, rating: '★★★☆☆' },
  mage: { name: '法师·吉安娜', short: '法师', color: '#4aa8ff', deep: '#0c2140', mid: '#1f5596', glow: '#bfe3ff', emblem: 'frost', hero: './v5/hero_mage.jpg', archetype: '法术伤害 · 冻结 · 直伤', difficulty: 4, rating: '★★★★☆' },
  shaman: { name: '萨满·萨尔', short: '萨满', color: '#3d7bd9', deep: '#0c1a33', mid: '#1f3f7a', glow: '#bcd4ff', emblem: 'totem', hero: './v5/hero_shaman.jpg', archetype: '图腾 · 过载 · 元素', difficulty: 3, rating: '★★★☆☆' },
  rogue: { name: '潜行者·瓦莉拉', short: '潜行者', color: '#c9b37e', deep: '#1a1712', mid: '#4a3f2c', glow: '#f2e2b8', emblem: 'dagger', hero: './v5/hero_rogue.jpg', archetype: '连击 · 武器 · 潜行', difficulty: 3, rating: '★★★☆☆' },
  hunter: { name: '猎人·雷克萨', short: '猎人', color: '#7ccf5a', deep: '#132a0e', mid: '#37631f', glow: '#d6ffb8', emblem: 'bow', hero: './v5/hero_hunter.jpg', archetype: '野兽 · 直伤 · 快攻', difficulty: 2, rating: '★★☆☆☆' },
  druid: { name: '德鲁伊·玛法里奥', short: '德鲁伊', color: '#e8a04c', deep: '#2e1a08', mid: '#7a4718', glow: '#ffe0a8', emblem: 'leaf', hero: './v5/hero_druid.jpg', archetype: '跳费 · 自然 · 利爪', difficulty: 2, rating: '★★☆☆☆' },
};

export { KW_DESC, STATUS_META };

export const RARITY_META = {
  common: { name: '普通', color: '#d9d0bd', dust: 5 },
  rare: { name: '稀有', color: '#5ab0ff', dust: 20 },
  epic: { name: '史诗', color: '#c884ff', dust: 100 },
  legendary: { name: '传说', color: '#ffb23e', dust: 400 },
};

export const TYPE_NAME = { minion: '随从', spell: '法术', weapon: '武器', hero: '英雄', location: '地标' };

export function clsOf(card) {
  if (!card) return 'neutral';
  if (card.token) return 'token';
  const c = card.cls || 'neutral';
  return CLS_META[c] ? c : 'neutral';
}

const ART_KEYS = new Set([
  'blade_minion', 'blade_spell', 'blade_weapon', 'shrine_minion', 'shrine_spell', 'shrine_weapon',
  'oni_minion', 'oni_spell', 'oni_weapon', 'onmyo_minion', 'onmyo_spell', 'onmyo_weapon',
  'shinobi_minion', 'shinobi_spell', 'shinobi_weapon', 'neutral_minion', 'neutral_spell', 'neutral_weapon',
  ...['warrior', 'paladin', 'priest', 'deathknight', 'warlock', 'demonhunter', 'mage', 'shaman', 'rogue', 'hunter', 'druid']
    .flatMap((c) => [`${c}_minion`, `${c}_spell`, `${c}_weapon`]),
]);

/** 卡面插画：按 职业 × 类型 取图，缺图时回退到该职业随从图 / 中立图 */
export function artOf(cls, type = 'minion') {
  let c = cls && CLS_META[cls] && cls !== 'token' ? cls : 'neutral';
  let t = type || 'minion';
  if (!ART_KEYS.has(`${c}_${t}`)) t = 'minion';
  if (!ART_KEYS.has(`${c}_${t}`)) c = 'neutral';
  return `./v5/art_${c}_${t}.jpg`;
}

/** 由卡牌 id 稳定地取一个插画裁切焦点（百分比） */
export function artPos(seed = 0) {
  const x = 26 + (seed % 49);
  const y = 18 + ((seed >> 3) % 41);
  return `${x}% ${y}%`;
}

/** 描述文本里出现的关键词（用于卡面/悬浮说明，按炉石官方语义） */
const TEXT_KW = [
  ['发现', 'discover'], ['灌注', 'imbue'], ['回溯', 'rewind'], ['揭示', 'joust'], ['锻造', 'forge'],
  ['法力渴求', 'manathirst'], ['压轴', 'finale'], ['快枪', 'quickdraw'], ['注能', 'infuse'], ['微缩', 'miniaturize'],
  ['发掘', 'excavate'], ['游客', 'tourist'], ['星舰', 'starship'], ['奇闻', 'fabled'], ['法术迸发', 'spellburst'],
  ['过量治疗', 'overheal'], ['延系', 'kindred'], ['预备', 'prepare'], ['黑暗之赐', 'darkGift'], ['休眠', 'dormant'],
  ['泰坦', 'titan'],
];
export function textKeywordsOf(text) {
  if (!text) return [];
  return TEXT_KW.filter(([zh]) => text.includes(zh)).map(([, k]) => k);
}

export function kwListOf(unit) {
  if (!unit) return [];
  const base = Array.isArray(unit.kw) ? unit.kw : unit.kw ? Object.keys(unit.kw).filter((k) => unit.kw[k]) : [];
  const extra = textKeywordsOf(unit.text).filter((k) => !base.includes(k));
  return extra.length ? [...base, ...extra] : base;
}

/** 多种棋盘随机展示（按对局种子选择） */
export const BOARDS = [
  { id: 0, name: '樱落道场', img: './v5/board_0.jpg', accent: '#ff9d8a', motes: 'petal' },
  { id: 1, name: '幽狐竹林', img: './v5/board_1.jpg', accent: '#7ee0a8', motes: 'firefly' },
  { id: 2, name: '熔岩鬼砦', img: './v5/board_2.jpg', accent: '#ff9a4c', motes: 'ember' },
  { id: 3, name: '星象天守', img: './v5/board_3.jpg', accent: '#a99bff', motes: 'star' },
  { id: 4, name: '冰冠冰川', img: '', accent: '#9fd8ff', motes: 'snow' },
  { id: 5, name: '翡翠梦域', img: '', accent: '#8fe08a', motes: 'leaf' },
  { id: 6, name: '黑石熔炉', img: '', accent: '#ff7a3c', motes: 'ember' },
];
export function boardForSeed(seed = 0) {
  return BOARDS[Math.abs(seed >>> 0) % BOARDS.length];
}

/** 把卡牌描述拆成富文本片段（关键词 / 状态高亮，供悬浮提示与卡面显示） */
export function richTextOf(text) {
  const parts = [];
  const KW_WORDS = '超级风怒|战吼|亡语|连击|流放|法术迸发|暴怒|激励|荣誉消灭|超杀|过量治疗|压轴|快枪|奥秘|任务线|支线任务|任务|抉择|嘲讽|圣盾|突袭|冲锋|风怒|吸血|剧毒|潜行|复生|扰魔|磁力|可交易|回响|双生法术|休眠|泰坦|锻造|兆示|起始休眠状态|发现|随机|在本回合中|在本局对战中|如果你的牌库里没有相同的牌';
  const re = new RegExp(`【[^】]+】|${KW_WORDS}`, 'g');
  let last = 0, m;
  const s = String(text || '');
  while ((m = re.exec(s))) {
    if (m.index > last) parts.push({ t: s.slice(last, m.index) });
    const raw = m[0];
    if (raw.startsWith('【')) parts.push({ k: raw.slice(1, -1), t: raw });
    else parts.push({ k: raw, t: raw });
    last = m.index + raw.length;
  }
  if (last < s.length) parts.push({ t: s.slice(last) });
  return parts;
}
/** v6.4：炉石真实卡面文件路径 —— 一律小写 `hs_<id>.webp`（大小写混用的旧 id 也能命中） */
function hsFaceBase(card) {
  const raw = String((card && (card.cardId || card.id)) || '').trim();
  const base = raw.replace(/\+$/, '').toLowerCase();
  if (!/^hs_[a-z0-9_]+$/.test(base)) return null;
  return base;
}

/** v6：本地打包的炉石真实卡面（public/v5/cardart/hs_<id>.webp 128px 兜底）；非炉石卡返回 null，回退本作立绘 */
export function faceUrlOf(card) {
  const base = hsFaceBase(card);
  return base ? `./v5/cardart/${base}.webp` : null;
}

/** v6.4 · 高清卡面（512px 宽，标准环境/全衍生 token 已打包）：public/v5/cardart-hd/hs_<id>.webp，缺图时回退 128px */
export function faceUrlHdOf(card) {
  const base = hsFaceBase(card);
  return base ? `./v5/cardart-hd/${base}.webp` : null;
}
