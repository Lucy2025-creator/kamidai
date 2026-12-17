// KAMIDAI v5.2 · 卡牌费效比审计（以炉石白板曲线与效果预算为基准）
// 用法：node scripts/v5-balance.mjs [--top 40] [--json]
import { V5_CARD_LIST, V5_CARDS, STARTER_DECKS } from '../src/v5/cards.js';

const T_FACTOR = {
  enemyMinion: 0.9, anyMinion: 0.9, anyCharacter: 1.0, enemyCharacter: 0.95, friendlyCharacter: 0.6,
  enemyHero: 0.42, friendlyHero: -0.34, friendlyMinion: -0.6, self: 0.8,
  allEnemyMinions: 1.9, allMinions: 1.55, allCharacters: 1.3, allEnemyCharacters: 1.5, allFriendlyCharacters: 0.9,
  otherFriendlyMinions: 1.0, otherMinions: 0.95, allFriendlyMinions: 1.25, friendlyMinions: 1.2,
  randomEnemyMinion: 0.7, randomFriendlyMinion: 0.4, randomEnemyCharacter: 0.68, randomFriendlyCharacter: 0.4,
};
const KW_VAL = { taunt: 0.6, charge: 1.45, rush: 0.6, windfury: 1.65, divineShield: 1.15, lifesteal: 0.8, poisonous: 1.4, stealth: 0.5, reborn: 1.05 };
const STATUS_VAL = { str: 0.95, dex: 0.7, weak: 0.38, vuln: 0.42, frail: 0.3, poison: 0.55, regen: 0.42, thorns: 0.42, ritual: 0.95, plating: 0.55 };
const TOKEN_STATS = { t_paper: [1, 1], t_fox: [1, 1], t_grunt: [2, 2], t_samurai: [2, 2], t_mirror: [0, 2], t_shadow: [1, 1], token_dagger: [1, 2], t_samurai_no: [2, 2] };
const TOKEN_KW = { t_samurai: ['rush'], t_mirror: ['taunt'], t_shadow: ['stealth'], token_dagger: [] };

function tokenValue(id) {
  const st = TOKEN_STATS[id] || [1, 1];
  const kwv = (TOKEN_KW[id] || []).reduce((a, k) => a + (KW_VAL[k] || 0.5), 0);
  return Math.max(0.6, (st[0] + st[1]) * 0.42 + kwv);
}

const HEAL_FACTOR = {
  friendlyHero: 0.42, anyCharacter: 0.62, friendlyMinion: 0.58, enemyMinion: 0.5, friendlyCharacter: 0.55,
  allFriendlyCharacters: 1.15, allFriendlyMinions: 1.1, self: 0.4,
};
export function effectValue(e, depth = 0) {
  const v = e.v || 0, t = e.t || 'self', f = T_FACTOR[t] ?? 0.8;
  if (e.op === 'heal') {
    const hf = HEAL_FACTOR[t] ?? 0.55;
    return hf * v * (v > 8 ? 0.72 : v > 5 ? 0.85 : 1) * (t === 'friendlyHero' ? 0.86 : 1);
  }
  switch (e.op) {
    case 'damage': return f * v * (v > 4 ? 0.93 : v >= 3 ? 0.98 : 1.04);
    case 'draw': return 1.42 * Math.min(v, 2) + 1.15 * Math.max(0, v - 2);
    case 'buff': {
      const a = e.x?.atk || 0, h = e.x?.hp || 0;
      const per = (t === 'allFriendlyMinions' || t === 'friendlyMinions') ? (a * 0.52 + h * 0.42) : (a * 0.55 + h * 0.52);
      return per * (f > 1 ? f : 1);
    }
    case 'summon': return v * tokenValue(e.cardId) * (e.cardId === 't_mirror' ? 0.95 : 1);
    case 'destroy': {
      if (t === 'allMinions') return 7.4;
      if (t === 'friendlyMinion') return -1.1;
      return 3.1 * f;
    }
    case 'freeze': return t === 'allEnemyMinions' ? 1.7 * Math.max(1, v) : (t === 'randomEnemyMinion' ? 0.4 : 0.65) * Math.max(1, v);
    case 'armor': return 0.46 * v;
    case 'mana': return 0.9 * v;
    case 'equip': return v5WeaponBase(e.cardId) * 0.9 + 0.4;
    case 'addKw': {
      const k = e.kw; const base = k === 'taunt' ? 0.6 : k === 'divineShield' ? 1.15 : k === 'poisonous' ? 1.3 : k === 'stealth' ? 0.55 : k === 'reborn' ? 1.05 : k === 'lifesteal' ? 0.75 : k === 'windfury' ? 1.6 : k === 'charge' ? 1.4 : 0.7;
      return base * (t === 'allFriendlyMinions' ? 1.9 : f < 0.3 ? 0.9 : 1);
    }
    case 'buffWeapon': return (e.v || 0) * 0.95 + (e.dur || 0) * 0.5;
    case 'status': {
      const base = (STATUS_VAL[e.status] || 0.5) * v;
      const targetFactor = t === 'friendlyHero' ? 1 : t === 'enemyHero' || t === 'enemyCharacter' ? 0.85 : t === 'anyCharacter' ? 0.9 : f < 0 ? -0.7 : 0.7;
      return base * targetFactor;
    }
    default: return 0;
  }
}

function v5WeaponBase(id) {
  const c = V5_CARDS[id];
  if (!c) return 1.6;
  return Math.max(1, (c.atk + c.dur) - 2);
}

function effectsValue(list, weight) {
  return (list || []).reduce((a, e) => a + effectValue(e) * weight, 0);
}

/** 计算一张基础（未升级）卡牌的公平费用与超模/亏模分 */
export function evaluateCard(c) {
  const cost = c.cost || 0;
  const overloadCredit = (c.overload || 0) * 0.55;
  const effCost = cost + overloadCredit;
  const parts = [];
  let fair = 0;
  if (c.type === 'minion') {
    // 炉石白板曲线：2c+1 点身材 ≈ c 费；每点身材价值 = c / (2c + 1)（1 费约 0.33，6 费以上约 0.5）
    const perStat = cost <= 0 ? 0.42 : (cost >= 7 ? 0.49 : cost / (2 * cost + 1));
    const statBudget = (c.atk + c.hp) * perStat;
    fair += statBudget; parts.push(['身材', +statBudget.toFixed(2)]);
    for (const k of c.kw || []) {
      let v = KW_VAL[k] || 0.6;
      if (k === 'spellDamage') v = 0.95 * (c.spellPower || 1) + 0.2;
      if (k === 'poisonous' && c.atk >= 3) v += 0.35;
      if (k === 'windfury' && c.atk >= 4) v += 0.5;
      if (k === 'stealth' && (c.effects?.length || 0) > 0) v += 0.15;
      fair += v; parts.push([k, +v.toFixed(2)]);
    }
    const bc = effectsValue((c.effects || []).filter((e) => e.trigger === 'battlecry'), 1);
    const dr = effectsValue((c.effects || []).filter((e) => e.trigger === 'deathrattle'), 0.78);
    const other = effectsValue((c.effects || []).filter((e) => e.trigger !== 'battlecry' && e.trigger !== 'deathrattle'), 1);
    const combo = effectsValue(c.combo, 0.55);
    const sp = c.spellPower && !(c.kw || []).includes('spellDamage') ? 0.95 * c.spellPower + 0.2 : 0;
    if (bc) { fair += bc; parts.push(['战吼', +bc.toFixed(2)]); }
    if (dr) { fair += dr; parts.push(['亡语', +dr.toFixed(2)]); }
    if (other) { fair += other; parts.push(['效果', +other.toFixed(2)]); }
    if (combo) { fair += combo; parts.push(['连击', +combo.toFixed(2)]); }
    if (sp) { fair += sp; parts.push(['法伤', +sp.toFixed(2)]); }
    if (cost === 0) fair = Math.max(fair, 0.5);
  } else if (c.type === 'weapon') {
    const base = Math.max(0.8, (c.atk + c.dur) - 2);
    fair += base; parts.push(['武器基础', +base.toFixed(2)]);
    for (const k of c.kw || []) { if (k !== 'spellDamage') { const v = KW_VAL[k] || 0.6; fair += v; parts.push([k, +v.toFixed(2)]); } }
    const bc = effectsValue((c.effects || []).filter((e) => e.trigger === 'battlecry'), 0.85);
    const dr = effectsValue((c.effects || []).filter((e) => e.trigger === 'deathrattle'), 0.6);
    if (bc) { fair += bc; parts.push(['战吼', +bc.toFixed(2)]); }
    if (dr) { fair += dr; parts.push(['亡语', +dr.toFixed(2)]); }
    if (cost === 0) fair = Math.max(fair, 0.6);
  } else {
    const base = effectsValue((c.effects || []).filter((e) => e.trigger !== 'battlecry'), 1);
    const combo = effectsValue(c.combo, 0.55);
    fair += base; if (base) parts.push(['法术效果', +base.toFixed(2)]);
    if (combo) { fair += combo; parts.push(['连击', +combo.toFixed(2)]); }
    if (c.spellPower) { const v = 1.05 * c.spellPower; fair += v; parts.push(['法伤', +v.toFixed(2)]); }
    fair = Math.max(fair, 0);
  }
  const fairCost = Math.round(fair * 2) / 2;
  // >0：你实际付的费用比公平费用高（亏模/偏弱）；<0：付费低于公平价值（超模/偏强）
  const delta = +(effCost - fairCost).toFixed(2);
  return { id: c.id, name: c.name, cls: c.cls, type: c.type, cost, effCost: +effCost.toFixed(2), atk: c.atk, hp: c.hp, dur: c.dur, rarity: c.rarity, fair: +fair.toFixed(2), fairCost, delta, parts };
}

export function auditAll() {
  const list = V5_CARD_LIST.filter((c) => !c.token && c.cls !== 'token' && c.id !== 'coin' && c.rarity !== 'unused');
  const rows = list.map(evaluateCard);
  const buckets = { op: [], fair: [], weak: [] };
  for (const r of rows) {
    if (r.delta <= -1) buckets.op.push(r); else if (r.delta >= 1) buckets.weak.push(r); else buckets.fair.push(r);
  }
  const avgAbs = rows.reduce((a, r) => a + Math.abs(r.delta), 0) / Math.max(1, rows.length);
  return { rows, buckets, avgAbs: +avgAbs.toFixed(2), count: rows.length };
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('v5-balance.mjs')) {
  const a = auditAll();
  const json = process.argv.includes('--json');
  if (json) { console.log(JSON.stringify(a, null, 2)); }
  else {
    console.log(`卡牌数 ${a.count} · 平均偏差 ${a.avgAbs} 费 · 超模(<= -1) ${a.buckets.op.length} · 合理 ${a.buckets.fair.length} · 偏弱(>= +1) ${a.buckets.weak.length}`);
    const top = (arr, dir) => arr.sort((x, y) => dir === 'op' ? x.delta - y.delta : y.delta - x.delta).slice(0, 120);
    console.log('\n== 最超模（实际费用 << 公平费用，需要削弱/加费）==');
    for (const r of top(a.buckets.op, 'op')) console.log(`${r.delta.toFixed(1)}  ${r.id.padEnd(18)} ${r.name}  ${r.cost}费 ${r.type === 'spell' ? '' : `${r.atk}/${r.type === 'weapon' ? r.dur : r.hp}`} 公平${r.fairCost}费  [${r.parts.map(p => p[0] + '+' + p[1]).join(' ')}]`);
    console.log('\n== 最亏模（实际费用 >> 公平费用，需要加强/减费）==');
    for (const r of top(a.buckets.weak, 'weak')) console.log(`+${r.delta.toFixed(1)}  ${r.id.padEnd(18)} ${r.name}  ${r.cost}费 ${r.type === 'spell' ? '' : `${r.atk}/${r.type === 'weapon' ? r.dur : r.hp}`} 公平${r.fairCost}费  [${r.parts.map(p => p[0] + '+' + p[1]).join(' ')}]`);
  }
}