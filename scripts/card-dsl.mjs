// KAMIDAI card DSL — shared vocabulary, effect constructors, description/upgrade helpers and
// the stable token / curse definitions. Used by scripts/generate-cards.mjs (the card foundry) and
// by scripts/cards-data.mjs (the hand-curated card set, v3.5 "减量重置" pool).
// The effect DSL is executed 1:1 by src/game/engine.js — do not add ops here without engine support.

// ---------- vocabulary ----------
export const KEYWORDS = {
  guard: { name: '守护', desc: '敌方单位攻击时优先攻击拥有守护的单位（无论前后排）。' },
  first: { name: '先手', desc: '比其他单位更早攻击；若击杀目标，目标无法反击。' },
  double: { name: '连击', desc: '每次战斗额外攻击一次。' },
  pierce: { name: '贯穿', desc: '击杀单位时，溢出伤害打向敌方主将。' },
  deadly: { name: '剧毒', desc: '对单位造成伤害时，直接将其摧毁。' },
  lifesteal: { name: '吸血', desc: '造成伤害时，为友方主将恢复等量生命。' },
  thorns: { name: '反伤', valued: true, desc: '被单位攻击时，对攻击者造成 X 点伤害。' },
  ward: { name: '不屈', desc: '首次受到致命伤害时免疫，并保留 1 点生命。' },
  stealth: { name: '潜行', desc: '无法被敌方单位攻击；自身攻击后解除。' },
  thunder: { name: '雷印', valued: true, desc: '攻击时，对随机敌方单位造成 X 点伤害（无单位则打向主将）。' },
  spellpower: { name: '法强', valued: true, desc: '你的法术的伤害、护盾与治疗 +X。' },
  regen: { name: '再生', valued: true, desc: '回合结束时恢复 X 点生命。' },
  frenzy: { name: '狂怒', valued: true, desc: '每次受到伤害后，永久获得 +X 攻击。' },
  echo: { name: '回响', desc: '打出时，此牌的效果额外结算一次。' },
  exile: { name: '放逐', desc: '打出后移出本场战斗，不进入弃牌堆。' },
};
export const TRIBES = ['武士', '浪人', '妖狐', '神灵', '式神', '鬼', '妖怪', '忍者', '机关', '精怪', '旅人'];
export const STATUS = { frost: '霜冻', burn: '灼烧', poison: '中毒', vuln: '易伤', weak: '虚弱' };

// ---------- effect constructors ----------
export const E = {
  dmg: (amt, tgt = 'target') => ({ op: 'damage', amt, tgt }),
  heal: (amt, tgt = 'target') => ({ op: 'heal', amt, tgt }),
  buff: (atk, hp, tgt = 'target') => ({ op: 'buff', atk, hp, tgt }),
  shield: (amt, tgt = 'target') => ({ op: 'shield', amt, tgt }),
  summon: (token, n = 1) => ({ op: 'summon', token, n }),
  draw: (n = 1) => ({ op: 'draw', n }),
  cycle: (n = 1, draw = null, extra = {}) => ({ op: 'cycle', n, ...(draw != null ? { draw } : {}), ...extra }),
  energy: (n = 1) => ({ op: 'energy', n }),
  maxEnergy: (n = 1) => ({ op: 'maxEnergy', n }),
  discard: (n = 1) => ({ op: 'discard', n }),
  apply: (status, amt, tgt = 'target') => ({ op: 'apply', status, amt, tgt }),
  addHand: (token, n = 1) => ({ op: 'addHand', token, n }),
  destroy: (tgt = 'target', extra = {}) => ({ op: 'destroy', tgt, ...extra }),
  revive: (hp = 1) => ({ op: 'revive', hp }),
  gainKw: (k, v = 1, tgt = 'target') => ({ op: 'gainKeyword', k, v, tgt }),
  sacrifice: (tgt = 'target') => ({ op: 'sacrifice', tgt }),
};

// ---------- card definition helpers (used by cards-data.mjs) ----------
// U = unit, S = spell, G = gear. n = slot number (kept cards reuse their legacy slot numbers).
export const U = (n, name, rarity, cost, atk, hp, o = {}) => ({ kind: 'unit', n, name, rarity, cost, atk, hp, ...o });
export const S = (n, name, rarity, cost, o = {}) => ({ kind: 'spell', n, name, rarity, cost, ...o });
export const G = (n, name, rarity, cost, o = {}) => ({ kind: 'gear', n, name, rarity, cost, ...o });

// ---------- stable tokens (IDs are referenced by cards, UI stage art and legacy saves) ----------
export const TOKEN_DEFS = [
  // units
  { id: 'tok_fox_spirit', name: '灵狐', type: 'unit', atk: 1, hp: 1, tribe: '妖狐', keywords: ['stealth'], effects: [], motif: 'fox', range: 'ranged' },
  { id: 'tok_fox_guardian', name: '白狐守护', type: 'unit', atk: 2, hp: 4, tribe: '妖狐', keywords: ['guard', { k: 'ward', v: 1 }], effects: [], motif: 'fox', range: 'ranged' },
  { id: 'tok_paper_crane', name: '纸鹤', type: 'unit', atk: 1, hp: 2, tribe: '妖狐', keywords: ['first'], effects: [], motif: 'paper', range: 'ranged' },
  { id: 'tok_paper_doll', name: '纸人', type: 'unit', atk: 1, hp: 1, tribe: '式神', keywords: [], effects: [{ op: 'damage', amt: 1, tgt: 'randomEnemyUnit', when: 'death' }], motif: 'talisman', range: 'ranged' },
  { id: 'tok_shikigami', name: '式神·白', type: 'unit', atk: 2, hp: 2, tribe: '式神', keywords: [], effects: [], motif: 'talisman', range: 'ranged' },
  { id: 'tok_ogre_shikigami', name: '式神·黑', type: 'unit', atk: 3, hp: 3, tribe: '式神', keywords: ['guard'], effects: [], motif: 'talisman' },
  { id: 'tok_star_spirit', name: '星灵', type: 'unit', atk: 1, hp: 3, tribe: '式神', keywords: [{ k: 'spellpower', v: 1 }], effects: [], motif: 'star', range: 'ranged' },
  { id: 'tok_thunder_spirit', name: '雷精', type: 'unit', atk: 2, hp: 1, tribe: '式神', keywords: [{ k: 'thunder', v: 2 }], effects: [], motif: 'thunder', range: 'ranged' },
  { id: 'tok_imp', name: '鬼火小鬼', type: 'unit', atk: 2, hp: 1, tribe: '鬼', keywords: [], effects: [], motif: 'flame' },
  { id: 'tok_sword_guard', name: '剑侍', type: 'unit', atk: 2, hp: 3, tribe: '武士', keywords: ['guard'], effects: [], motif: 'blade' },
  { id: 'tok_ashigaru', name: '足轻', type: 'unit', atk: 2, hp: 2, tribe: '武士', keywords: [], effects: [], motif: 'blade' },
  { id: 'tok_shadow_clone', name: '影分身', type: 'unit', atk: 2, hp: 2, tribe: '忍者', keywords: ['stealth', 'first'], effects: [], motif: 'shadow' },
  { id: 'tok_komainu', name: '狛犬', type: 'unit', atk: 2, hp: 3, tribe: '精怪', keywords: ['guard'], effects: [], motif: 'shrine' },
  { id: 'tok_bamboo', name: '竹灵', type: 'unit', atk: 1, hp: 2, tribe: '精怪', keywords: [{ k: 'regen', v: 1 }], effects: [], motif: 'bamboo' },
  { id: 'tok_merchant_guard', name: '商队护卫', type: 'unit', atk: 2, hp: 4, tribe: '旅人', keywords: ['guard'], effects: [], motif: 'travel' },
  { id: 'tok_sacred_beast', name: '神兽', type: 'unit', atk: 4, hp: 4, tribe: '神灵', keywords: ['first', 'ward'], effects: [], motif: 'shrine' },
  // spell tokens (0-cost cards added to hand)
  { id: 'tok_fox_fire', name: '狐火', type: 'spell', target: 'enemyUnit', effects: [E.dmg(2, 'target')], motif: 'fox', keywords: [] },
  { id: 'tok_oni_fire', name: '鬼火', type: 'spell', target: 'none', effects: [E.dmg(2, 'randomEnemyUnit')], motif: 'flame', keywords: [] },
  { id: 'tok_shuriken', name: '手里剑', type: 'spell', target: 'enemyUnit', effects: [E.dmg(2, 'target')], motif: 'shuriken', keywords: [] },
  { id: 'tok_poison_kunai', name: '毒苦无', type: 'spell', target: 'enemyUnit', effects: [E.apply('poison', 2, 'target')], motif: 'poison', keywords: [] },
  { id: 'tok_sword_qi', name: '剑气', type: 'spell', target: 'enemyUnit', effects: [E.dmg(3, 'target')], motif: 'blade', keywords: [] },
  { id: 'tok_talisman', name: '符咒', type: 'spell', target: 'enemyUnit', effects: [E.apply('vuln', 2, 'target'), E.dmg(1, 'target')], motif: 'talisman', keywords: [] },
  { id: 'tok_sakura_seal', name: '樱之护', type: 'spell', target: 'none', effects: [E.shield(3, 'allAlliedUnits')], motif: 'sakura', keywords: [] },
];
export const TOKEN_NAMES = Object.fromEntries(TOKEN_DEFS.map((t) => [t.id, t.name]));

// ---------- curses (12 kept from the legacy 14; IDs curse_1..curse_12 stay stable, curse_9 = 诅咒之刃) ----------
export const CURSE_DEFS = [
  { name: '重负', unplayable: true, motif: 'curse', flavor: '背负太多的人，走不快。' },
  { name: '迷惘', unplayable: true, motif: 'curse', flavor: '雾起时，连刀都找不到方向。' },
  { name: '沉默', unplayable: true, motif: 'curse', flavor: '被夺走声音的契约。' },
  { name: '迟滞', unplayable: true, motif: 'curse', flavor: '时间在指尖结成了冰。' },
  { name: '心魔', cost: 1, target: 'none', effects: [E.dmg(3, 'allyLeader'), E.discard(1)], motif: 'curse', flavor: '最大的敌人住在心里。' },
  { name: '血色契约', cost: 0, target: 'none', effects: [E.dmg(4, 'allyLeader'), E.energy(2)], motif: 'curse', flavor: '力量从不免费。' },
  { name: '鬼手', cost: 2, target: 'enemyUnit', effects: [E.dmg(4, 'target'), E.dmg(2, 'allyLeader')], motif: 'curse', flavor: '借来的手，总要还的。' },
  { name: '厄运缠身', cost: 1, target: 'none', effects: [E.dmg(2, 'allyLeader'), E.draw(1)], motif: 'curse', flavor: '好运与厄运，总是一起登门。' },
  { name: '诅咒之刃', cost: 2, target: 'allyUnit', effects: [E.buff(3, 0, 'target'), E.apply('burn', 2, 'target')], motif: 'curse', flavor: '锋利得连主人也割伤。' },
  { name: '贪婪', cost: 0, target: 'none', effects: [E.discard(2), E.energy(1)], motif: 'curse', flavor: '拿得越多，失去的也越多。' },
  { name: '枯竭', cost: 1, target: 'allyUnit', effects: [E.apply('weak', 2, 'target'), E.apply('vuln', 2, 'target')], motif: 'curse', flavor: '灵气从指缝间流走。' },
  { name: '怨念', cost: 2, target: 'none', effects: [E.dmg(3, 'allyLeader'), E.apply('vuln', 2, 'allyLeader')], motif: 'curse', flavor: '怨恨是最沉重的铠甲。' },
];

// ---------- description ----------
const TARGET_LABEL = { enemyUnit: '1个敌军', allyUnit: '1个友军', anyUnit: '1个单位', none: '目标' };
function selLabel(s, targetMode) {
  if (s === 'target') return TARGET_LABEL[targetMode] || '目标';
  if (s === 'self') return '自身';
  switch (s) {
    case 'randomEnemyUnit': return '随机敌军';
    case 'randomEnemyUnit2': return '随机敌军';
    case 'allEnemyUnits': return '所有敌军';
    case 'allAlliedUnits': return '所有友军';
    case 'allUnits': return '所有单位';
    case 'randomAlliedUnit': return '随机友军';
    case 'randomOtherAlly': return '随机其他友军';
    case 'weakestEnemy': return '最弱敌军';
    case 'strongestEnemy': return '最强敌军';
    case 'weakestAlly': return '最弱友军';
    case 'strongestAlly': return '最强友军';
    case 'enemyLeader': return '敌方主将';
    case 'allyLeader': return '己方主将';
    default:
      if (s.startsWith('allAlliedTribe:')) return `所有友方${s.split(':')[1]}`;
      if (s.startsWith('allEnemyTribe:')) return `所有敌方${s.split(':')[1]}`;
      return '目标';
  }
}
const fmtSigned = (n) => `${n > 0 ? '+' : ''}${n}`;
function buffText(e) {
  if (e.atk && e.hp) return `${fmtSigned(e.atk)}/${fmtSigned(e.hp)}`;
  if (e.atk) return `${fmtSigned(e.atk)}攻`;
  if (e.hp) return `${fmtSigned(e.hp)}血`;
  return '';
}
function statusText(status, label, amt) {
  switch (status) {
    case 'frost': return `冻结${label}`;
    case 'burn': return `${label}灼烧${amt}`;
    case 'poison': return `${label}中毒${amt}`;
    case 'vuln': return `${label}易伤${amt}`;
    case 'weak': return `${label}虚弱${amt}`;
    default: return '';
  }
}
function descEffect(e, targetMode, labelOverride) {
  const L = (t) => labelOverride || selLabel(t, targetMode);
  switch (e.op) {
    case 'damage': return e.tgt === 'allyLeader' ? `己方主将受到${e.amt}伤害` : `对${L(e.tgt)}造成${e.amt}伤害`;
    case 'heal': return `${L(e.tgt)}恢复${e.amt}生命`;
    case 'buff': { const p = buffText(e); return p ? `${L(e.tgt)} ${p}` : ''; }
    case 'shield': return `${L(e.tgt)}获得${e.amt}护盾`;
    case 'summon': return e.n > 1 ? `召唤${e.n}个「${TOKEN_NAMES[e.token] || '衍生物'}」` : `召唤「${TOKEN_NAMES[e.token] || '衍生物'}」`;
    case 'draw': return `抽${e.n}张牌`;
    case 'cycle': return `弃${e.n}张手牌，抽${e.draw != null ? e.draw : e.n}张牌`;
    case 'energy': return `获得${e.n}能量`;
    case 'maxEnergy': return `能量上限 +${e.n}`;
    case 'discard': return `随机弃${e.n}张手牌`;
    case 'apply': return statusText(e.status, L(e.tgt), e.amt);
    case 'addHand': return e.n > 1 ? `获得${e.n}张「${TOKEN_NAMES[e.token]}」` : `获得「${TOKEN_NAMES[e.token]}」`;
    case 'destroy': {
      if (e.cond === 'damaged') return `摧毁${L(e.tgt)}中已受伤单位`;
      if (e.maxCost != null) return `摧毁${L(e.tgt)}中费用≤${e.maxCost}的单位`;
      return `摧毁${L(e.tgt)}`;
    }
    case 'revive': return `复活1个友军（${e.hp}血）`;
    case 'gainKeyword': return `${L(e.tgt)}获得【${KEYWORDS[e.k].name}${KEYWORDS[e.k].valued ? ' ' + e.v : ''}】`;
    case 'sacrifice': return `献祭${L(e.tgt)}`;
    default: return '';
  }
}
function descEffectTarget(e, label, targetMode) {
  switch (e.op) {
    case 'damage': return `对${label}造成${e.amt}伤害`;
    case 'heal': return `${label}恢复${e.amt}生命`;
    case 'buff': { const p = buffText(e); return p ? `${label} ${p}` : ''; }
    case 'shield': return `${label}获得${e.amt}护盾`;
    case 'apply': return statusText(e.status, label, e.amt);
    case 'destroy': {
      if (e.cond === 'damaged') return targetMode === 'enemyUnit' ? '摧毁1个已受伤的敌军' : `摧毁${label}中已受伤单位`;
      if (e.maxCost != null) return targetMode === 'enemyUnit' ? `摧毁1个费用≤${e.maxCost}的敌军` : `摧毁${label}中费用≤${e.maxCost}的单位`;
      return `摧毁${label}`;
    }
    case 'gainKeyword': return `${label}获得【${KEYWORDS[e.k].name}${KEYWORDS[e.k].valued ? ' ' + e.v : ''}】`;
    case 'sacrifice': return `献祭${label}`;
    default: return '';
  }
}
export function describeEffects(effects, targetMode) {
  let firstTarget = true;
  const out = [];
  for (const e of effects) {
    if (e.tgt === 'target') {
      const label = firstTarget ? (TARGET_LABEL[targetMode] || '目标') : '其';
      firstTarget = false;
      out.push(descEffectTarget(e, label, targetMode));
    } else {
      out.push(descEffect(e, targetMode));
    }
  }
  return out.filter(Boolean).join('，');
}
export function describeCard(c) {
  const out = [];
  if (c.unplayable) out.push('无法打出');
  const groups = { play: [], death: [], attack: [], end: [] };
  for (const e of c.effects || []) groups[e.when || 'play'].push(e);
  if (groups.play.length) out.push((c.type === 'unit' ? '登场：' : '') + describeEffects(groups.play, c.target));
  if (groups.death.length) out.push('亡语：' + describeEffects(groups.death, c.target));
  if (groups.attack.length) out.push('攻击：' + describeEffects(groups.attack, c.target));
  if (groups.end.length) out.push('回合结束：' + describeEffects(groups.end, c.target));
  return out.join('\n').trim();
}
// Default upgrade scaling (used when a card does not provide an explicit `up` override):
// damage/heal/shield amounts +1 (+2 when already >= 6), buffs +1, burn/poison/vuln/weak +1, cycle draws +1.
export function upgradeEffects(effects) {
  return (effects || []).map((e) => {
    const n = { ...e };
    // self-damage (allyLeader) is a drawback and must not grow on upgrade.
    if (n.op === 'damage' && n.tgt === 'allyLeader') return n;
    if (n.op === 'damage' || n.op === 'heal' || n.op === 'shield') n.amt = n.amt + (n.amt >= 6 ? 2 : 1);
    else if (n.op === 'buff') { if (n.atk) n.atk += n.atk > 0 ? 1 : -1; if (n.hp) n.hp += n.hp > 0 ? 1 : -1; }
    else if (n.op === 'apply') { if (n.status === 'burn' || n.status === 'poison' || n.status === 'vuln' || n.status === 'weak') n.amt += 1; }
    else if (n.op === 'cycle') n.draw = (n.draw != null ? n.draw : n.n) + 1;
    return n;
  });
}
export function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
