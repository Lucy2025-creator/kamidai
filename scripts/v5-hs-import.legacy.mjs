// KAMIDAI v5.2 · 炉石传说全卡数据导入 + 标准/狂野环境卡组生成 + 近似译制
// 数据源：HearthSim / HearthstoneJSON  https://api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json
// 输出：
//   data/hearthstone/hs-env.json          环境卡组 + 译制卡牌（训练/模拟用）
//   public/v5/hs/env.json                 浏览器端环境对局/分析用（同上）
//   public/v5/hs/catalog.json             全部可收集卡牌（图鉴检索/数据分析）
//   public/v5/hs/stats.json               炉石数据集统计
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'data/hearthstone/cards.collectible.zhCN.json');
const raw = JSON.parse(fs.readFileSync(RAW, 'utf8'));

const GAME_TYPES = new Set(['MINION', 'SPELL', 'WEAPON']);
const gameCards = raw.filter((c) => GAME_TYPES.has(c.type) && c.id && c.name && c.cost != null);
const poolExcludeSets = new Set(['CORE_HIDDEN', 'VANILLA', 'LEGACY', 'EXPERT1', 'EVENT', 'PATH_OF_ARTHAS', 'DEMON_HUNTER_INITIATE', 'YEAR_OF_THE_DRAGON']);
const STANDARD_SETS = ['CORE', 'EMERALD_DREAM', 'BATTLE_OF_THE_BANDS', 'THE_LOST_CITY', 'TIME_TRAVEL', 'SPACE', 'CATACLYSM', 'ISLAND_VACATION', 'WILD_WEST'];
const stand = new Set(STANDARD_SETS);
const ERAS = [
  { id: 'standard', name: '标准环境', format: 'standard', sets: STANDARD_SETS },
  { id: 'wild', name: '狂野环境', format: 'wild', sets: null },
  { id: 'era_2025a', name: '2025·上（翡翠梦境 / 安戈洛）', format: 'standard', sets: ['CORE', 'EMERALD_DREAM', 'THE_LOST_CITY', 'BATTLE_OF_THE_BANDS'] },
  { id: 'era_2025b', name: '2025·下（乐坛 / 时光）', format: 'standard', sets: ['CORE', 'BATTLE_OF_THE_BANDS', 'TIME_TRAVEL', 'ISLAND_VACATION'] },
  { id: 'era_2026', name: '2026·期（太空 / 灾变 / 西荒）', format: 'standard', sets: ['CORE', 'SPACE', 'CATACLYSM', 'WILD_WEST', 'ISLAND_VACATION'] },
];
const HS_TO_K = {
  WARRIOR: 'blade', PALADIN: 'shrine', PRIEST: 'shrine', DEATHKNIGHT: 'oni', WARLOCK: 'oni', DEMONHUNTER: 'oni',
  MAGE: 'onmyo', SHAMAN: 'onmyo', ROGUE: 'shinobi', HUNTER: 'shinobi', DRUID: 'shinobi',
};
const HS_CLASS_CN = { WARRIOR: '战士', PALADIN: '圣骑士', PRIEST: '牧师', DEATHKNIGHT: '死亡骑士', WARLOCK: '术士', DEMONHUNTER: '恶魔猎手', MAGE: '法师', SHAMAN: '萨满', ROGUE: '潜行者', HUNTER: '猎人', DRUID: '德鲁伊', NEUTRAL: '中立' };
const ARCH = { WARRIOR: 'midrange', PALADIN: 'midrange', PRIEST: 'control', DEATHKNIGHT: 'midrange', WARLOCK: 'control', DEMONHUNTER: 'aggro', MAGE: 'control', SHAMAN: 'midrange', ROGUE: 'aggro', HUNTER: 'aggro', DRUID: 'midrange' };
const CURVES = {
  aggro: { 0: 0, 1: 6, 2: 8, 3: 7, 4: 4, 5: 2, 6: 1, 7: 1, 8: 1 },
  midrange: { 0: 0, 1: 4, 2: 7, 3: 7, 4: 5, 5: 3, 6: 2, 7: 1, 8: 1 },
  control: { 0: 0, 1: 3, 2: 5, 3: 6, 4: 5, 5: 4, 6: 3, 7: 2, 8: 2 },
};
const RARITY_K = { FREE: 'common', COMMON: 'common', RARE: 'rare', EPIC: 'epic', LEGENDARY: 'legendary' };

function cleanText(t) { return (t || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); }

// ---------- 炉石卡牌评分（用于选牌构筑环境卡组） ----------
function hsCardScore(c) {
  const text = cleanText(c.text);
  let v = 2;
  if (c.type === 'MINION') v += ((c.attack || 0) + (c.health || 1)) * 0.55;
  else if (c.type === 'WEAPON') v += ((c.attack || 0) + (c.durability || 1) * 1.15) * 0.7;
  else v += 1.2;
  v -= (c.cost || 0) * 0.28;
  const mech = new Set(c.mechanics || []);
  const kwB = { TAUNT: 0.7, DIVINE_SHIELD: 1.1, RUSH: 0.7, CHARGE: 1.2, WINDFURY: 1.4, LIFESTEAL: 0.8, POISONOUS: 1.2, STEALTH: 0.6, REBORN: 1.0, SPELLPOWER: 1.0, COMBO: 0.5, OVERLOAD: 0.2, BATTLECRY: 0.55, DEATHRATTLE: 0.45, FREEZE: 0.5, DISCOVER: 0.8, TITAN: 1.5, COLOSSAL: 1.2, QUEST: -0.4, SECRET: -0.2 };
  for (const [m, w] of Object.entries(kwB)) if (mech.has(m) || text.includes({ TAUNT: '嘲讽', DIVINE_SHIELD: '圣盾', RUSH: '突袭', CHARGE: '冲锋', WINDFURY: '风怒', LIFESTEAL: '吸血', POISONOUS: '剧毒', STEALTH: '潜行', REBORN: '复生', SPELLPOWER: '法术伤害', BATTLECRY: '战吼', DEATHRATTLE: '亡语', FREEZE: '冻结', COMBO: '连击', DISCOVER: '发现' }[m] || '##')) v += w;
  for (const m of text.matchAll(/造成(\d+)点伤害/g)) v += Math.min(6, +m[1]) * 0.4;
  for (const m of text.matchAll(/抽(\d+)张牌/g)) v += Math.min(3, +m[1]) * 1.1;
  for (const m of text.matchAll(/召唤(\d+)个/g)) v += Math.min(3, +m[1]) * 0.8;
  if (/消灭/.test(text)) v += 1.8;
  if (/恢复(\d+)点生命/.test(text)) v += 0.6;
  if (/无法攻击|过载|弃掉|对你的英雄造成/.test(text)) v -= 0.8;
  if (c.rarity === 'LEGENDARY') v += 0.15;
  return v + (c.cost <= 2 ? 0.35 : 0);
}

// 环境构筑：职业/流派/版本偏好（让每个职业与每期环境的卡组有真实区分度）
function contextScore(c, hsClass, arch) {
  const text = cleanText(c.text);
  let v = hsCardScore(c);
  if (c.cardClass === hsClass) v += 1.15; else if (c.cardClass === 'NEUTRAL') v -= 0.25;
  if (c.set !== 'CORE') v += 0.35; // 优先当期扩展包而非核心重印
  if (c.type === 'MINION') v += arch === 'aggro' ? 0.35 : 0.65;
  if (c.type === 'WEAPON') v += arch === 'control' ? 0.2 : 0.95;
  if (arch === 'aggro') {
    if ((c.cost || 0) <= 3) v += 0.6; if ((c.cost || 0) >= 6) v -= 1.6;
    if (/造成\d+点伤害|冲锋|突袭|武器/.test(text) || (c.mechanics || []).some((m) => ['CHARGE', 'RUSH'].includes(m))) v += 0.7;
  } else if (arch === 'control') {
    if ((c.cost || 0) >= 5) v += 0.45; if ((c.cost || 0) <= 1) v -= 0.5;
    if (/消灭|所有|冻结|嘲讽|恢复\d+点生命|获得\d+点护甲|抽\d+张牌/.test(text) || (c.mechanics || []).some((m) => ['TAUNT', 'LIFESTEAL', 'SPELLPOWER'].includes(m))) v += 0.85;
  } else {
    if ((c.cost || 0) >= 2 && (c.cost || 0) <= 5) v += 0.4;
    if (/战吼|亡语|召唤|抽\d+张牌/.test(text)) v += 0.55;
  }
  // 稳定哈希微扰：不同职业/期数不会选出完全相同的 15 张
  const h = [...(c.id || '')].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7 + arch.length * 13 + hsClass.length * 7);
  v += ((h % 1000) / 1000 - 0.5) * 0.7;
  return v;
}

function dedupePool(cards, hsClass, arch) {
  // 同名卡只保留评分最高的一张（不同核心/版本重复）
  const byName = new Map();
  for (const c of cards) {
    const sc = contextScore(c, hsClass, arch) + (c.set === 'CORE' || stand.has(c.set) ? 0.25 : 0);
    const prev = byName.get(c.name);
    if (!prev || sc > prev._score) byName.set(c.name, { ...c, _score: sc });
  }
  return [...byName.values()];
}

const poolAll = gameCards.filter((c) => !poolExcludeSets.has(c.set) && c.cost >= 0 && c.cost <= 10 && c.cardClass !== 'NEUTRAL' || (c.cardClass === 'NEUTRAL' && !poolExcludeSets.has(c.set) && c.cost >= 0 && c.cost <= 10));

function buildEnvDeck(hsClass, era) {
  const arch = ARCH[hsClass] || 'midrange';
  const sets = era.sets ? new Set(era.sets) : null;
  let pool = poolAll.filter((c) => (c.cardClass === hsClass || c.cardClass === 'NEUTRAL') && (!sets || sets.has(c.set)));
  if (pool.length < 20) pool = poolAll.filter((c) => c.cardClass === hsClass || c.cardClass === 'NEUTRAL');
  pool = dedupePool(pool, hsClass, arch).filter((c) => {
    const t = cleanText(c.text);
    if (/无法攻击|无法成为|休眠|休眠。|抽到时施放|对战开始时|如果你的牌库中没有|如果你的牌库中只有/.test(t) && !/嘲讽|造成|召唤|抽/.test(t)) return false;
    return true;
  });
  const quota = { ...CURVES[arch] };
  const deck = [], used = new Map();
  const maxCopies = (c) => (c.rarity === 'LEGENDARY' ? 1 : 2);
  const byCost = (cost) => pool.filter((c) => (c.cost || 0) === cost || (cost >= 8 && (c.cost || 0) >= 8)).sort((a, b) => b._score - a._score);
  const pickCost = (cost, need) => {
    const cands = byCost(cost);
    for (const c of cands) {
      if (need <= 0) break;
      const have = used.get(c.name) || 0;
      const lim = maxCopies(c);
      while (have + (used.get(c.name) || 0) * 0 < lim && need > 0 && (used.get(c.name) || 0) < lim) {
        used.set(c.name, (used.get(c.name) || 0) + 1); deck.push(c); need -= 1;
        if ((used.get(c.name) || 0) >= lim) break;
      }
    }
    return need;
  };
  for (const cost of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    let need = quota[cost] || 0;
    if (cost === 8 && deck.length < 30) need += 0;
    pickCost(cost, need);
  }
  // 补满 30 张：按费用从低到高补齐，避免曲线断档
  const sortedAll = pool.slice().sort((a, b) => (b._score + (b.cost <= 3 ? 0.5 : 0)) - (a._score + (a.cost <= 3 ? 0.5 : 0)));
  for (const c of sortedAll) {
    if (deck.length >= 30) break;
    const lim = maxCopies(c);
    while (deck.length < 30 && (used.get(c.name) || 0) < lim) { used.set(c.name, (used.get(c.name) || 0) + 1); deck.push(c); }
  }
  return deck.slice(0, 30);
}

// ---------- 炉石卡牌 → KAMIDAI 引擎近似译制 ----------
const CHOSEN = new Set(['enemyMinion', 'friendlyMinion', 'anyMinion', 'anyCharacter', 'friendlyCharacter', 'enemyCharacter']);
const AUTO_MAP = { enemyMinion: 'randomEnemyMinion', friendlyMinion: 'randomFriendlyMinion', anyMinion: 'randomEnemyMinion', anyCharacter: 'randomEnemyCharacter', friendlyCharacter: 'randomFriendlyCharacter', enemyCharacter: 'randomEnemyCharacter' };
const OP_TYPES = new Set(['enemyMinion', 'anyMinion', 'anyCharacter', 'friendlyMinion', 'friendlyCharacter', 'enemyCharacter', 'enemyHero', 'friendlyHero', 'self', 'randomEnemyMinion', 'randomFriendlyMinion', 'randomEnemyCharacter', 'allEnemyMinions', 'allFriendlyMinions', 'allMinions', 'allEnemyCharacters', 'allFriendlyCharacters', 'allCharacters', 'otherFriendlyMinions', 'otherMinions']);

function parseClauses(text, defaultTarget) {
  const out = [];
  const add = (op, t, v, extra) => { if (out.length < 3) out.push({ op, t: OP_TYPES.has(t) ? t : defaultTarget, v, ...(extra || {}) }); };
  // 抽牌
  for (const m of text.matchAll(/抽(\d+)张牌/g)) add('draw', 'self', Math.min(3, +m[1]));
  // 伤害
  for (const m of text.matchAll(/造成(\d+)点伤害/g)) {
    const idx = m.index || 0; const around = text.slice(Math.max(0, idx - 30), idx + m[0].length + 14); const dmg = Math.min(10, +m[1]);
    let t = 'randomEnemyMinion';
    if (/所有敌方随从|全部敌方随从/.test(around)) t = /随机/.test(around) ? 'randomEnemyMinion' : 'allEnemyMinions';
    else if (/所有敌方角色/.test(around)) t = 'allEnemyCharacters';
    else if (/所有角色/.test(around)) t = 'allCharacters';
    else if (/所有随从|其他随从/.test(around)) t = /其他/.test(around) ? 'otherMinions' : 'allMinions';
    else if (/敌方英雄/.test(around)) t = 'enemyHero';
    else if (/你的英雄/.test(around) && /对你的英雄/.test(around)) t = 'friendlyHero';
    else if (/随机.*敌方.*随从|随机对一个敌方随从/.test(around)) t = 'randomEnemyMinion';
    else if (/敌方随从/.test(around)) t = /一个敌方随从/.test(around) ? 'enemyMinion' : (/随机/.test(around) ? 'randomEnemyMinion' : 'enemyMinion');
    else if (/一个随从/.test(around)) t = 'anyMinion';
    else if (/一个角色/.test(around)) t = 'anyCharacter';
    add('damage', t, dmg);
  }
  // 增益
  for (const m of text.matchAll(/获得\+(\d+)\/\+\+?(\d+)/g)) {
    const idx = m.index || 0; const around = text.slice(Math.max(0, idx - 26), idx + 10);
    let t = 'friendlyMinion';
    if (/所有友方随从|你的所有随从|所有其他友方随从|所有随从/.test(around)) t = /其他/.test(around) ? 'otherFriendlyMinions' : 'allFriendlyMinions';
    else if (/随机.*友方随从/.test(around)) t = 'randomFriendlyMinion';
    add('buff', t, 0, { x: { atk: Math.min(5, +m[1]), hp: Math.min(5, +m[2]) } });
  }
  for (const m of text.matchAll(/获得\+(\d+)攻击力/g)) { add('buff', 'friendlyMinion', 0, { x: { atk: Math.min(5, +m[1]), hp: 0 } }); }
  // 护甲
  for (const m of text.matchAll(/获得(\d+)点护甲/g)) add('armor', 'friendlyHero', Math.min(10, +m[1]));
  // 治疗
  for (const m of text.matchAll(/恢复(\d+)点生命/g)) {
    const idx = m.index || 0; const around = text.slice(Math.max(0, idx - 26), idx + 8);
    let t = 'friendlyHero';
    if (/一个角色|任意角色/.test(around)) t = 'anyCharacter'; else if (/随从/.test(around)) t = 'friendlyMinion';
    add('heal', t, Math.min(10, +m[1]));
  }
  // 冻结
  if (/冻结/.test(text)) {
    const all = /所有敌方随从/.test(text);
    add('freeze', all ? 'allEnemyMinions' : (/随机/.test(text) ? 'randomEnemyMinion' : 'enemyMinion'), 1);
  }
  // 消灭
  if (/消灭所有随从/.test(text)) add('destroy', 'allMinions', 1);
  else if (/消灭.*敌方随从|消灭一个敌方随从/.test(text)) add('destroy', 'enemyMinion', 1);
  // 召唤
  for (const m of text.matchAll(/召唤(?:(\d+|一|两|三)个)?/g)) {
    const num = m[1] === '两' ? 2 : m[1] === '三' ? 3 : Math.max(1, Math.min(3, parseInt(m[1] || '1', 10) || 1));
    if (/召唤/.test(text.slice(Math.max(0, (m.index || 0) - 20), (m.index || 0) + 12))) add('summon', 'self', num, { cardId: 't_paper' });
  }
  // 赋予关键词
  for (const [re, kw] of [[/获得圣盾/, 'divineShield'], [/获得嘲讽/, 'taunt'], [/获得突袭/, 'rush'], [/获得吸血/, 'lifesteal'], [/获得风怒/, 'windfury']]) {
    if (re.test(text) && out.length < 3) add('addKw', 'friendlyMinion', 1, { kw });
  }
  return out;
}

function translateCard(c) {
  const text = cleanText(c.text || '');
  const mech = new Set(c.mechanics || []);
  const type = c.type.toLowerCase();
  const cls = HS_TO_K[c.cardClass] || 'neutral';
  const kw = [];
  const has = (re, m) => re.test(text) || (m && mech.has(m));
  if (has(/嘲讽/, 'TAUNT')) kw.push('taunt');
  if (has(/冲锋/, 'CHARGE')) kw.push('charge');
  if (has(/突袭/, 'RUSH')) kw.push('rush');
  if (has(/风怒/, 'WINDFURY')) kw.push('windfury');
  if (has(/圣盾/, 'DIVINE_SHIELD')) kw.push('divineShield');
  if (has(/吸血/, 'LIFESTEAL')) kw.push('lifesteal');
  if (has(/剧毒|致命/, 'POISONOUS')) kw.push('poisonous');
  if (has(/潜行/, 'STEALTH')) kw.push('stealth');
  if (has(/复生/, 'REBORN')) kw.push('reborn');
  let spellPower = 0;
  const spm = text.match(/法术伤害\+(\d+)/);
  if (spm) { spellPower = Math.min(4, +spm[1]); kw.push('spellDamage'); }
  else if (mech.has('SPELLPOWER')) { spellPower = 1; kw.push('spellDamage'); }
  const om = text.match(/过载[：:]?[（(]?(\d+)/);
  const overload = Math.min(4, om ? +om[1] : (mech.has('OVERLOAD') ? 1 : 0));

  const effects = [];
  const combo = [];
  const stripCombo = (s) => s.replace(/连击[：:][^。]*[。]?/g, '');
  let mainText = text;
  if (type === 'spell') {
    // 法术：正常部分 + 连击部分
    const cm = text.match(/连击[：:](.*)$/);
    let normal = text;
    if (cm) { normal = text.slice(0, cm.index); combo.push(...parseClauses(cm[1], 'anyCharacter').map((e) => ({ ...e, trigger: 'spell' }))); }
    for (const e of parseClauses(normal, 'enemyMinion')) effects.push({ ...e, trigger: 'spell' });
  } else if (type === 'minion') {
    const bcM = text.match(/战吼[：:](.*?)(?=亡语[：:]|连击[：:]|$)/);
    const drM = text.match(/亡语[：:](.*)/);
    if (bcM) for (const e of parseClauses(bcM[1].slice(0, 80), 'enemyMinion')) effects.push({ ...e, trigger: 'battlecry' });
    if (drM) for (const e of parseClauses(drM[1].slice(0, 80), 'randomEnemyMinion')) effects.push({ ...e, trigger: 'deathrattle' });
    if (text.includes('连击')) {
      const cm = text.match(/连击[：:](.*)$/);
      if (cm) combo.push(...parseClauses(cm[1].slice(0, 80), 'anyCharacter'));
    }
    if (!effects.length && !combo.length && kw.length === 0 && text.length > 0 && text.length < 160) {
      // 纯描述未识别的卡：保留名字/身材作为近似白板；若为高价值复杂战吼则补一个抽牌近似
      if (/战吼|亡语/.test(text) && !/无法攻击|无法成为|休眠/.test(text)) effects.push({ trigger: text.includes('亡语') ? 'deathrattle' : 'battlecry', op: 'draw', t: 'self', v: 1 });
    }
  } else if (type === 'weapon') {
    const bcM = text.match(/战吼[：:](.*)$/);
    if (bcM) for (const e of parseClauses(bcM[1].slice(0, 80), 'enemyMinion')) effects.push({ ...e, trigger: 'battlecry' });
    if (kw.length === 0 && text && !/战吼/.test(text)) { if (/亡语/.test(text)) effects.push({ ...parseClauses(text, 'randomEnemyMinion')[0], trigger: 'deathrattle' }); }
  }
  // 只保留首个“需选择目标”的效果为目标位，其余改为随机/自动类型（引擎只支持单选目标）
  let target = null; let usedChosen = false;
  const fixTargets = (arr) => arr?.map((e) => {
    if (!CHOSEN.has(e.t)) return e;
    if (!usedChosen) { usedChosen = true; target = e.t; return e; }
    const at = AUTO_MAP[e.t] || 'randomEnemyCharacter';
    return { ...e, t: at };
  }) || [];
  const effFixed = fixTargets(effects);
  const comboFixed = fixTargets(combo);
  // deathrattle 使用选择目标时引擎不会传 target，改为随机
  for (const e of effFixed) if (e.trigger === 'deathrattle' && CHOSEN.has(e.t)) { e.t = AUTO_MAP[e.t] || 'randomEnemyMinion'; if (target === e.t) target = null; }
  if (type === 'spell' && !target) {
    const firstChosen = effFixed.find((e) => CHOSEN.has(e.t));
    if (firstChosen) target = firstChosen.t;
  }
  if (type === 'minion' && target && !effFixed.some((e) => e.trigger === 'battlecry' && CHOSEN.has(e.t))) target = null;
  if (type === 'weapon' && target && !effFixed.some((e) => e.trigger === 'battlecry' && CHOSEN.has(e.t))) target = null;

  const out = {
    id: 'hs_' + c.id.toLowerCase(), name: c.name, cost: Math.max(0, Math.min(10, c.cost || 0)),
    cls, rarity: RARITY_K[c.rarity] || 'common', type, hs: true, hsId: c.id, hsClass: c.cardClass, set: c.set,
    desc: `【炉石译制】${text.slice(0, 120)}${text.length > 120 ? '…' : ''}`, text: text.slice(0, 200),
    hsText: text, kw, effects: effFixed, combo: comboFixed, overload, spellPower: spellPower || undefined,
    target,
  };
  if (type === 'minion') {
    out.atk = Math.max(0, Math.min(20, c.attack ?? 0)); out.hp = Math.max(1, Math.min(30, c.health ?? 1)); out.provides = c.race || undefined;
    // 引擎内平衡归一：现代炉石身材普遍超出本作「2×费用+1」白板基准，按关键词/效果价值扣减后收敛总身材，避免环境卡组碾压本作卡池
    const KW_PEN = { taunt: 0.6, divineShield: 1.2, rush: 0.7, charge: 1.2, windfury: 1.4, lifesteal: 0.8, poisonous: 1.2, stealth: 0.5, reborn: 0.8, spellDamage: 0.8 };
    let pen = 0;
    for (const k of kw) pen += KW_PEN[k] ?? 0.5;
    let fxVal = 0;
    for (const e of effFixed) { fxVal += 0.9 + 0.35 * Math.abs((e.v && typeof e.v === 'object' ? (e.v.dmg || e.v.heal || e.v.draw || e.v.buff || 0) : (e.v || 0)) || 0); }
    for (const e of comboFixed) fxVal += 0.9;
    pen += Math.min(4.5, fxVal);
    const cost = out.cost;
    let target = 2 * cost + 1 - pen;
    target = Math.max(Math.max(2, 2 + Math.floor(cost * 0.55)), Math.min(2 * cost + 1, Math.round(target)));
    const total = out.atk + out.hp;
    if (total > target) {
      const k = target / Math.max(1, total);
      let atk = out.atk > 0 ? Math.max(1, Math.round(out.atk * k)) : 0;
      let hp = Math.max(1, target - atk);
      if (hp < 1) { hp = 1; atk = Math.max(1, target - 1); }
      out.atk = atk; out.hp = hp;
    }
  }
  if (type === 'weapon') { out.atk = Math.max(0, Math.min(20, c.attack ?? 1)); out.dur = Math.max(1, Math.min(8, c.durability ?? 2)); }
  return out;
}

// ---------- 生成环境卡组 ----------
const envDecks = [];
const neededHs = new Map();
const HS_CLASSES = ['WARRIOR', 'PALADIN', 'PRIEST', 'DEATHKNIGHT', 'WARLOCK', 'DEMONHUNTER', 'MAGE', 'SHAMAN', 'ROGUE', 'HUNTER', 'DRUID'];
let deckSeq = 0;
for (const era of ERAS) {
  for (const hc of HS_CLASSES) {
    const rawDeck = buildEnvDeck(hc, era);
    if (rawDeck.length < 15) continue;
    const ids = []; const seen = new Map();
    for (const c of rawDeck) { if (!neededHs.has(c.id)) neededHs.set(c.id, c); ids.push('hs_' + c.id.toLowerCase()); }
    const arch = ARCH[hc] || 'midrange';
    deckSeq += 1;
    envDecks.push({
      id: `env_${era.id}_${hc.toLowerCase()}`, name: `${era.name}·${HS_CLASS_CN[hc]}${arch === 'aggro' ? '快攻' : arch === 'control' ? '控制' : '中速'}`,
      format: era.format, era: era.id, eraName: era.name, hsClass: hc, hsClassCn: HS_CLASS_CN[hc], heroId: HS_TO_K[hc], archetype: arch,
      deck: ids, hsDeckNames: rawDeck.map((c) => c.name),
      avgCost: +(rawDeck.reduce((a, c) => a + (c.cost || 0), 0) / rawDeck.length).toFixed(1),
    });
  }
}

const translated = {};
const translationStats = { total: 0, parsedEffects: 0, keywordCards: 0, unparsedStub: 0 };
for (const [hsId, c] of neededHs) {
  const t = translateCard(c); translated[t.id] = t; translationStats.total += 1;
  if (t.effects.length || t.combo.length) translationStats.parsedEffects += 1;
  if (t.kw.length) translationStats.keywordCards += 1;
  if (!t.effects.length && !t.combo.length && !t.kw.length && c.type !== 'MINION') translationStats.unparsedStub += 1;
}

// ---------- 全卡图鉴（紧凑） ----------
const catalog = gameCards.map((c) => ({
  id: c.id, name: c.name, cost: c.cost ?? 0, type: c.type, cls: c.cardClass || 'NEUTRAL', set: c.set,
  rarity: c.rarity || 'FREE', atk: c.attack ?? null, hp: c.type === 'WEAPON' ? (c.durability ?? null) : (c.health ?? null),
  text: cleanText(c.text || '').slice(0, 180), kw: (c.mechanics || []).filter((m) => ['TAUNT', 'CHARGE', 'RUSH', 'WINDFURY', 'DIVINE_SHIELD', 'LIFESTEAL', 'POISONOUS', 'STEALTH', 'REBORN', 'SPELLPOWER', 'BATTLECRY', 'DEATHRATTLES', 'DEATHRATTLE', 'COMBO', 'OVERLOAD', 'FREEZE', 'DISCOVER', 'TITAN', 'COLOSSAL', 'QUEST', 'SECRET'].includes(m)),
}));

const setCounts = {}; for (const c of gameCards) setCounts[c.set] = (setCounts[c.set] || 0) + 1;
const classCounts = {}; for (const c of gameCards) classCounts[c.cardClass || 'NEUTRAL'] = (classCounts[c.cardClass || 'NEUTRAL'] || 0) + 1;
const typeCounts = {}; for (const c of gameCards) typeCounts[c.type] = (typeCounts[c.type] || 0) + 1;
const stats = {
  source: 'HearthSim / HearthstoneJSON · api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json',
  github: 'https://github.com/HearthSim/hs-data',
  importedAt: new Date().toISOString(),
  rawCollectible: raw.length, playableCards: gameCards.length, catalogCount: catalog.length,
  typeCounts, classCounts, setCounts, standardSets: STANDARD_SETS,
  envDeckCount: envDecks.length, eraCount: ERAS.length,
  envDecksByFormat: envDecks.reduce((m, d) => { m[d.format] = (m[d.format] || 0) + 1; return m; }, {}),
  translationStats,
};

const env = {
  source: stats.source, importedAt: stats.importedAt, eras: ERAS.map((e) => ({ id: e.id, name: e.name, format: e.format })),
  heroesMap: HS_TO_K, classesCn: HS_CLASS_CN, decks: envDecks, cards: translated, stats,
};

fs.mkdirSync(path.join(ROOT, 'public/v5/hs'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data/hearthstone/hs-env.json'), JSON.stringify(env));
fs.writeFileSync(path.join(ROOT, 'public/v5/hs/env.json'), JSON.stringify(env));
fs.writeFileSync(path.join(ROOT, 'public/v5/hs/catalog.json'), JSON.stringify(catalog));
fs.writeFileSync(path.join(ROOT, 'public/v5/hs/stats.json'), JSON.stringify(stats, null, 2));

console.log(`炉石全卡导入：可收集 ${raw.length} → 可用 ${gameCards.length} 张（${Object.entries(typeCounts).map(([k, v]) => k + ':' + v).join(' ')}）`);
console.log(`环境卡组 ${envDecks.length} 套（标准 ${stats.envDecksByFormat.standard} / 狂野 ${stats.envDecksByFormat.wild}，${ERAS.length} 期 × ${HS_CLASSES.length} 职业）`);
console.log(`环境译制卡牌 ${translationStats.total} 张：带效果 ${translationStats.parsedEffects}，带关键词 ${translationStats.keywordCards}`);
console.log(`输出：public/v5/hs/env.json ${(fs.statSync(path.join(ROOT, 'public/v5/hs/env.json')).size / 1024).toFixed(0)} KB · catalog.json ${(fs.statSync(path.join(ROOT, 'public/v5/hs/catalog.json')).size / 1024).toFixed(0)} KB`);
console.log('样例环境卡组：', envDecks[0].name, envDecks[0].hsDeckNames.slice(0, 8).join('、'), '…');