// KAMIDAI v5.3 · 炉石卡牌 → 引擎近似译制（共享模块）
// 供 scripts/v5-hs-ladder.mjs 使用；炉石职业直接映射为 11 位炉石英雄（cls = 职业小写）。
export const HS_CLASSES = ['WARRIOR', 'PALADIN', 'PRIEST', 'DEATHKNIGHT', 'WARLOCK', 'DEMONHUNTER', 'MAGE', 'SHAMAN', 'ROGUE', 'HUNTER', 'DRUID'];
export const HS_CLASS_CN = { WARRIOR: '战士', PALADIN: '圣骑士', PRIEST: '牧师', DEATHKNIGHT: '死亡骑士', WARLOCK: '术士', DEMONHUNTER: '恶魔猎手', MAGE: '法师', SHAMAN: '萨满', ROGUE: '潜行者', HUNTER: '猎人', DRUID: '德鲁伊', NEUTRAL: '中立' };
export const HS_CLASS_TO_HERO = Object.fromEntries([...HS_CLASSES, 'NEUTRAL'].map((k) => [k, k === 'NEUTRAL' ? 'neutral' : k.toLowerCase()]));
export const HS_CLASS_NAME_EN = { WARRIOR: 'Warrior', PALADIN: 'Paladin', PRIEST: 'Priest', DEATHKNIGHT: 'Death Knight', WARLOCK: 'Warlock', DEMONHUNTER: 'Demon Hunter', MAGE: 'Mage', SHAMAN: 'Shaman', ROGUE: 'Rogue', HUNTER: 'Hunter', DRUID: 'Druid', NEUTRAL: 'Neutral' };
export const RARITY_K = { FREE: 'common', COMMON: 'common', RARE: 'rare', EPIC: 'epic', LEGENDARY: 'legendary' };
export const GAME_TYPES = new Set(['MINION', 'SPELL', 'WEAPON']);

export function cleanText(t) { return (t || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); }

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

// 近似译制：保留炉石原版中文描述 text（卡面显示），并生成引擎可结算的 effects/kw/target。
export function translateCard(c) {
  const text = cleanText(c.text || '');
  const mech = new Set(c.mechanics || []);
  const rawType = c.type;
  // HERO（英雄牌）与 LOCATION（地标）在炉石里都是可打出的卡牌；引擎无对应牌种，近似译制为一次性法术
  const type = (rawType === 'HERO' || rawType === 'LOCATION') ? 'spell' : rawType.toLowerCase();
  const hsClass = c.cardClass && c.cardClass !== 'NEUTRAL' ? c.cardClass : 'NEUTRAL';
  const cls = HS_CLASS_TO_HERO[hsClass] || 'neutral';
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
  if (type === 'spell') {
    let spellText = text;
    if (rawType === 'HERO' || rawType === 'LOCATION') spellText = spellText.replace(/^(战吼|英雄技能)[：:]/, '');
    const cm = spellText.match(/连击[：:](.*)$/);
    let normal = spellText;
    if (cm) { normal = spellText.slice(0, cm.index); combo.push(...parseClauses(cm[1], 'anyCharacter').map((e) => ({ ...e, trigger: 'spell' }))); }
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
  for (const e of effFixed) if (e.trigger === 'deathrattle' && CHOSEN.has(e.t)) { e.t = AUTO_MAP[e.t] || 'randomEnemyMinion'; if (target === e.t) target = null; }
  if (type === 'spell' && !target) {
    const firstChosen = effFixed.find((e) => CHOSEN.has(e.t));
    if (firstChosen) target = firstChosen.t;
  }
  if (type === 'minion' && target && !effFixed.some((e) => e.trigger === 'battlecry' && CHOSEN.has(e.t))) target = null;
  if (type === 'weapon' && target && !effFixed.some((e) => e.trigger === 'battlecry' && CHOSEN.has(e.t))) target = null;

  let cardText = text.slice(0, 200);
  if (!cardText && type !== 'minion') cardText = '（无特殊效果）';
  const out = {
    id: 'hs_' + c.id.toLowerCase(), name: c.name, cost: Math.max(0, Math.min(10, c.cost || 0)),
    cls, rarity: RARITY_K[c.rarity] || 'common', type, hs: true, hsId: c.id, hsClass, hsType: rawType, set: c.set,
    desc: `【炉石译制】${text.slice(0, 120)}${text.length > 120 ? '…' : ''}`, text: cardText,
    hsText: text, kw, effects: effFixed, combo: comboFixed, overload, spellPower: spellPower || undefined,
    target,
  };
  if (type === 'minion') {
    out.atk = Math.max(0, Math.min(20, c.attack ?? 0)); out.hp = Math.max(1, Math.min(30, c.health ?? 1)); out.provides = c.race || undefined;
    // 引擎内平衡归一：现代炉石身材按关键词/效果价值扣减后收敛到本作「2×费用+1」白板基准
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
  if (type === 'weapon') { out.atk = Math.max(1, Math.min(20, c.attack || 1)); out.dur = Math.max(1, Math.min(8, c.durability ?? 2)); }
  return out;
}