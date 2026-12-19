// KAMIDAI v5.1 · 自训练炉石式对局 AI
// · evalState 使用 scripts/v5-train.mjs 自对弈训练得到的权重（ai-weights.js）
// · chooseAction：快速贪心（fast）/ 多步束搜索 + 斩杀搜索（normal，界面与排位使用）
// · analyzeDeck：任意数量（1~40+ 张）自定义卡组的胜率、曲线、联动 combo 分析
// · deckStrengthOf / buildAdaptiveDeck：评估玩家卡组强度并生成略弱的对手卡组
import { V5_CARDS, CLASSES, NEUTRAL_IDS, poolFor, HEROES, KW_NAME, HS_HERO_IDS } from './cards.js';
import { createBattle, enumerateActions, applyAction, cloneState, other, spellPowerOf } from './engine.js';
import { AI_WEIGHTS } from './ai-weights.js';
import { searchBestAction } from './expert.js';
import { EXPERT_MODEL } from './expert-weights.js';
import { deepAnalyzeDeck } from './deck-analysis.js';
import { adaptToDeck } from './deck-adapt.js';

export { AI_WEIGHTS };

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

const W = () => AI_WEIGHTS;

export function unitValue(u) {
  if (!u) return 0;
  const w = W();
  let v = u.atk * w.atk + u.hp * w.hp;
  const k = u.kw || {};
  if (k.taunt) v += w.taunt;
  if (k.divineShield) v += w.divineShield;
  if (k.windfury) v += u.atk * w.windfury;
  if (k.lifesteal) v += w.lifesteal;
  if (k.poisonous) v += w.poisonous;
  if (k.stealth) v += w.stealth;
  if (k.rush) v += w.rush;
  if (k.charge) v += w.charge;
  if (k.spellDamage) v += (u.spellPower || 1) * w.spellDamage;
  if (k.reborn) v += w.reborn;
  if (u.frozen) v -= w.frozen;
  return Math.max(0.1, v);
}

export function heroValue(p, w) {
  const hp = Math.max(0, p.hp) + p.armor;
  let v = hp * w.hpSelf;
  // 低血量惩罚（非线性）：更容易被斩杀
  if (p.hp + p.armor < 14) v -= (14 - p.hp - p.armor) * w.lowHp;
  v += (p.heroAtk || 0) * (w.atk || 3) * 0.4;
  return v;
}

export function evalState(state, side) {
  if (state.winner === side) return 100000;
  if (state.winner === 'draw') return 0;
  if (state.winner) return -100000;
  const w = W();
  const me = state.players[side], foe = state.players[other(side)];
  let s = 0;
  for (const u of me.board) s += unitValue(u);
  for (const u of foe.board) s -= unitValue(u) * w.foeBoard;
  s += heroValue(me, w) - heroValue(foe, w);
  s += me.hand.length * w.hand - foe.hand.length * w.hand * 0.85;
  s += Math.min(me.deck.length, 12) * w.deck * 0.2 - Math.min(foe.deck.length, 12) * w.deck * 0.2 * 0.85;
  if (me.weapon) s += me.weapon.atk * me.weapon.dur * w.weapon;
  if (foe.weapon) s -= foe.weapon.atk * foe.weapon.dur * w.weapon * w.foeBoard;
  s += me.mana * w.manaLeft;
  s -= (me.overload || 0) * w.overload;
  if (me.heroPowerUsed) s += 0.15 * w.hand;
  return s;
}

// ---------------------------------------------------------------- 单牌评分（用于卡组强度 / 对手构筑 / 分析）
const OP_VALUE = {
  damage: 1.05, heal: 0.45, draw: 1.7, buff: 1.35, summon: 2.0, destroy: 2.6, freeze: 1.15, armor: 0.55,
  mana: 1.4, equip: 1.8, addKw: 1.5, buffWeapon: 1.4, manaMax: 1.8,
  setStats: 1.6, doubleStats: 2.2, swapStats: 1.0, silence: 1.3, transform: 1.8, bounce: 0.7,
  takeControl: 3.0, stealCard: 1.6, copyCard: 1.3, shuffleDeck: 0.5, addToHand: 1.5, discover: 2.2,
  castRandomSpell: 1.8, reduceCost: 1.0, costMod: 1.0, costSet: 1.0, recruit: 2.4, resurrect: 2.2,
  summonCopy: 2.0, discard: 0.1, mill: 0.8, oppDraw: 0.2, forceAttack: 0.9, extraAttack: 1.1,
  refreshMana: 1.0, resetPower: 1.0, buffHand: 1.2, shuffleHand: 0.3, triggerDeathrattle: 1.8, dredge: 1.2,
  counter: 1.2, heroAtk: 0.8, destroyWeapon: 1.0, shuffleEnemyDeck: 1.2, setHeroHp: 1.0, overload: -0.55,
  spellDamage: 1.6, multiClass: 0.4,
};
function effectValue(e, card) {
  let v = (OP_VALUE[e.op] || 0) * (e.v || 1);
  if (e.op === 'buff') v = ((e.x?.atk || 0) * 1.25 + (e.x?.hp || 0) * 0.95) * (e.t === 'friendlyMinion' ? 1 : e.t === 'allFriendlyMinions' || e.t === 'otherFriendlyMinions' ? 1.7 : 0.9);
  if (e.op === 'damage') { if (e.t === 'allEnemyMinions') v *= 2.2; if (e.t === 'anyCharacter' || e.t === 'enemyCharacter') v *= 1.15; if (e.t === 'allCharacters' || e.t === 'allMinions') v *= 1.9; if (e.t === 'randomEnemyMinion') v *= 0.8; }
  if (e.op === 'heal') { if (e.t === 'friendlyHero' || e.t === 'anyCharacter') v *= 1; else v *= 0.8; }
  if (e.op === 'summon') v = (effectValueRawCard(e.cardId) || 3) * (e.v || 1) * 0.9;
  if (e.op === 'addKw') { const kw = { taunt: 0.6, divineShield: 1.4, poisonous: 1.8, lifesteal: 0.9, windfury: 1.5, stealth: 0.7, reborn: 1.6 }[e.kw] || 0.6; v = kw; }
  return v;
}
function effectValueRawCard(id) {
  const c = V5_CARDS[id]; if (!c) return 0;
  return (c.atk || 0) + (c.hp || 0);
}

export function cardRating(cardOrId, upgraded = false) {
  const id = typeof cardOrId === 'string' ? cardOrId : cardOrId.cardId;
  if (typeof cardOrId === 'string' && _ratingCache.has(id + (upgraded ? '+' : ''))) return _ratingCache.get(id + (upgraded ? '+' : ''));
  const base = V5_CARDS[id]; if (!base) return 0;
  const c = upgraded ? (V5_CARDS[id + '+'] || base) : base;
  let v = 1.2 + (c.atk || 0) * 1.05 + (c.hp || c.dur || 0) * 0.92;
  for (const k of c.kw || []) {
    v += { taunt: 0.55, charge: 1.35, rush: 0.7, windfury: 1.45, divineShield: 1.25, lifesteal: 0.95, poisonous: 1.55, stealth: 0.65, spellDamage: 1.9, reborn: 1.65 }[k] || 0.5;
  }
  v += (c.spellPower || 0) * 1.1;
  for (const e of c.effects || []) {
    let ev = effectValue(e, c);
    if (e.trigger === 'deathrattle') ev *= 0.85;
    if (e.trigger === 'spell') ev *= 1.12;
    if (c.type === 'minion' && e.trigger === 'battlecry') ev *= 0.95;
    v += ev;
  }
  for (const e of c.combo || []) v += effectValue(e, c) * 0.55;
  for (const opt of c.chooseOne || []) {
    let best = 0; for (const e of opt.effects || []) best = Math.max(best, effectValue(e, c));
    v += best * 0.85;
  }
  if (c.hero && c.hero.power) {
    let hv = 0; for (const e of c.hero.power.fx || []) hv += effectValue(e, c);
    v += (c.armor || 0) * 0.5 + hv * 0.75 + 2.0;
  }
  if (c.location && c.location.fx) {
    let lv = 0; for (const e of c.location.fx) lv += effectValue(e, c);
    v += lv * (c.location.dur || 2) * 0.75;
  }
  if (c.quest) v += 2.6 + (c.quest.reward || []).reduce((a, e) => a + effectValue(e, c), 0) * 0.5;
  if (c.titan && c.titan.length) { let tv = 0; for (const opt of c.titan) for (const e of opt.effects || []) tv = Math.max(tv, effectValue(e, c)); v += tv * 0.9; }
  if (c.overload) v -= c.overload * 0.9;
  // 费用效率：高费牌需要更强的效果才值得
  v = v - (c.cost || 0) * 0.55;
  if (c.cost === 0) v += 0.4;
  let result = Math.max(0.5, v);
  if (!Number.isFinite(result)) result = Math.max(0.5, 1.5 + (c.atk || 0) * 0.8 + (c.hp || c.dur || 0) * 0.7);
  if (typeof cardOrId === 'string') _ratingCache.set(id + (upgraded ? '+' : ''), result);
  return result;
}
const _ratingCache = new Map();

export function deckStrengthOf(heroId, deck) {
  const cards = (deck || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : c)).filter((c) => V5_CARDS[c.cardId]);
  if (!cards.length) return 0;
  let sum = 0, synergy = 0;
  const tags = new Map();
  for (const c of cards) {
    sum += cardRating(c.cardId, c.upgraded);
    for (const t of cardTags(c.cardId)) tags.set(t, (tags.get(t) || 0) + 1);
  }
  for (const [a, b, s] of SYNERGY) if ((tags.get(a) || 0) > 0 && (tags.get(b) || 0) > 0) synergy += s * Math.min(3, Math.min(tags.get(a), tags.get(b))) * 0.45;
  const avg = sum / cards.length;
  return (avg * 18 + Math.min(18, synergy));
}

export function buildAdaptiveDeck(heroId, seed = 1, targetPower = 80, size = 30) {
  const rng = rngFrom(seed * 7919 + 17);
  const pool = poolFor(heroId).filter((id) => V5_CARDS[id] && !V5_CARDS[id].token && ['common', 'rare', 'epic', 'legendary'].includes(V5_CARDS[id].rarity));
  if (!pool.length) return Array.from({ length: size }, () => 'n_foxcub');
  const targetAvg = Math.max(2.2, targetPower / 18);
  const scored = pool.map((id) => ({ id, score: cardRating(id), cost: V5_CARDS[id].cost }));
  const scoreOf = new Map(scored.map((s) => [s.id, s.score]));
  // 加入少量随机扰动，让同一种子强度附近也能生成不同构筑
  for (const s of scored) s.jitter = s.score + (rng() - 0.5) * 1.6;
  const sorted = scored.slice().sort((a, b) => a.jitter - b.jitter);
  const pickFrom = (cands, want) => {
    let best = cands[0], bestD = Infinity;
    const tries = Math.min(cands.length, 7);
    for (let i = 0; i < tries; i++) {
      const c = cands[Math.floor(rng() * cands.length)];
      if (!c) continue;
      const d = Math.abs(c.score - want) + rng() * 1.2;
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  };
  const curve = size <= 22 ? { 1: 3, 2: 4, 3: 4, 4: 4, 5: 2, 6: 1, 7: 1, 8: 1 } : size <= 24 ? { 1: 3, 2: 5, 3: 5, 4: 4, 5: 3, 6: 2, 7: 1, 8: 1 } : { 1: 4, 2: 6, 3: 6, 4: 5, 5: 3, 6: 2, 7: 1, 8: 1 };
  const count = {}, deck = [];
  let sum = 0;
  for (const cost of Object.keys(curve).map(Number)) {
    let need = curve[cost] || 0;
    let cands = sorted.filter((s) => s.cost === cost);
    // 低目标时先排除明显超模的单卡，避免低保曲线被高费炸弹拉高
    const capped = cands.filter((s) => s.score <= targetAvg + 3.2 + (cost <= 3 ? 0.6 : 0));
    if (capped.length >= 2) cands = capped;
    let guard = 0;
    while (need > 0 && guard++ < 80 && deck.length < size) {
      const avail = cands.filter((s) => (count[s.id] || 0) < 2);
      if (!avail.length) break;
      const pickC = pickFrom(avail, targetAvg + (deck.length / Math.max(1, size) - 0.5) * 1.2);
      count[pickC.id] = (count[pickC.id] || 0) + 1; deck.push(pickC.id); sum += pickC.score; need -= 1;
    }
  }
  // 补满：把平均分往目标靠拢
  let guard = 0;
  while (deck.length < size && guard++ < 300) {
    const currentAvg = sum / Math.max(1, deck.length);
    const avail = sorted.filter((s) => (count[s.id] || 0) < 2);
    if (!avail.length) break;
    let cands = avail.filter((s) => s.score <= Math.max(targetAvg + 1.2, currentAvg + 0.8));
    if (!cands.length) cands = avail.slice(0, Math.min(6, avail.length));
    const pickC = pickFrom(cands, targetAvg - 0.3);
    count[pickC.id] = (count[pickC.id] || 0) + 1; deck.push(pickC.id); sum += pickC.score;
  }
  // 强制校准：超目标就把最高分牌换成最低分的可用牌；不足则反向补强（每张最多 2 张）
  const byScoreAsc = scored.slice().sort((a, b) => a.score - b.score);
  let fix = 0;
  while (deck.length && sum / deck.length > targetAvg + 0.22 && fix++ < 120) {
    let hi = -1, hiScore = -1;
    for (let i = 0; i < deck.length; i++) { const s = scoreOf.get(deck[i]) ?? 0; if (s > hiScore) { hiScore = s; hi = i; } }
    if (hi < 0) break;
    const oldId = deck[hi];
    // 选满足数量上限的最低分牌（带少量随机）
    const lows = byScoreAsc.filter((s) => s.score < hiScore - 0.15 && (count[s.id] || 0) < 2);
    if (!lows.length) break;
    const rep = lows[Math.floor(rng() * Math.min(4, lows.length))];
    count[oldId] -= 1; count[rep.id] = (count[rep.id] || 0) + 1;
    deck[hi] = rep.id; sum += rep.score - hiScore;
  }
  fix = 0;
  while (deck.length && sum / deck.length < targetAvg - 0.5 && fix++ < 60) {
    let lo = -1, loScore = 1e9;
    for (let i = 0; i < deck.length; i++) { const s = scoreOf.get(deck[i]) ?? 0; if (s < loScore) { loScore = s; lo = i; } }
    if (lo < 0) break;
    const oldId = deck[lo];
    const highs = byScoreAsc.slice().reverse().filter((s) => s.score > loScore + 0.4 && (count[s.id] || 0) < 2);
    if (!highs.length) break;
    const rep = highs[Math.floor(rng() * Math.min(4, highs.length))];
    count[oldId] -= 1; count[rep.id] = (count[rep.id] || 0) + 1;
    deck[lo] = rep.id; sum += rep.score - loScore;
  }
  return deck.slice(0, size);
}

// ---------------------------------------------------------------- 联动分析
const SYNERGY = [
  ['spellDamage', 'cheapSpell', 1.9, '法术伤害随从 + 低费法术：每张低费法术都能多打伤害'],
  ['divineShield', 'buff', 1.5, '圣盾随从 + 增益：护盾保住场面，增益滚大雪球'],
  ['taunt', 'heal', 1.3, '嘲讽随从 + 治疗：护住英雄，拖到后期'],
  ['deathrattle', 'summon', 1.4, '亡语随从 + 召唤：铺场链源源不断'],
  ['weapon', 'buff', 1.5, '武器 + 增益：英雄每回合稳定输出'],
  ['rush', 'buff', 1.3, '突袭随从 + 增益：当回合解场抢节奏'],
  ['poisonous', 'stealth', 1.7, '潜行 + 剧毒：无法被选中的必杀威胁'],
  ['freeze', 'aoe', 1.5, '冻结 + 群体伤害：控住场面再清场'],
  ['combo', 'comboFodder', 1.6, '连击牌 + 低费启动牌：先打低费牌即可触发连击额外效果'],
  ['overload', 'aoe', 1.1, '过载高爆发 + 群解：爆发回合后清理场面'],
  ['reborn', 'buff', 1.4, '复生随从 + 增益：死一次还能再站场'],
  ['battlecry', 'draw', 1.2, '战吼 + 过牌：资源不断，持续施压'],
  ['armor', 'heal', 1.3, '护甲/治疗 + 防御：让快攻无从下手'],
];

export function cardTags(cardOrId) {
  const id = typeof cardOrId === 'string' ? cardOrId : cardOrId.cardId;
  const c = V5_CARDS[id]; if (!c) return [];
  const t = new Set();
  for (const k of c.kw || []) t.add(k);
  if (c.cost <= 2) t.add('cheapSpell');
  if (c.cost <= 2 && !(c.combo?.length)) t.add('comboFodder');
  if (c.type === 'weapon') t.add('weapon');
  if (c.overload) t.add('overload');
  if (c.combo?.length) t.add('combo');
  if (c.spellPower) t.add('spellDamage');
  if (c.type === 'spell' && c.cost <= 3) t.add('cheapSpell');
  for (const e of [...(c.effects || []), ...(c.combo || [])]) {
    if (e.trigger === 'battlecry') t.add('battlecry');
    if (e.trigger === 'deathrattle') t.add('deathrattle');
    if (e.op === 'buff') t.add('buff');
    if (e.op === 'heal') t.add('heal');
    if (e.op === 'draw') t.add('draw');
    if (e.op === 'damage') { t.add('damage'); if (/allEnemy|allMinions|allCharacters/.test(e.t || '')) t.add('aoe'); }
    if (e.op === 'freeze') t.add('freeze');
    if (e.op === 'armor') t.add('armor');
    if (e.op === 'summon') t.add('summon');
  }
  if (c.type === 'spell') t.add('spell');
  return [...t];
}

function cardName(id, upgraded) { const c = upgraded ? V5_CARDS[id + '+'] : V5_CARDS[id]; return c?.name || id; }

export function analyzeCombos(deck) {
  const cards = (deck || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : c)).filter((c) => V5_CARDS[c.cardId]);
  const uniq = new Map();
  for (const c of cards) { const k = c.cardId + (c.upgraded ? '+' : ''); if (!uniq.has(k)) uniq.set(k, { cardId: c.cardId, upgraded: c.upgraded, count: 0, tags: new Set(cardTags(c.cardId)) }); uniq.get(k).count += 1; }
  const list = [...uniq.values()];
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i; j < list.length; j++) {
    if (i === j && list[i].count < 2) continue;
    let best = null;
    for (const [a, b, score, why] of SYNERGY) {
      const hasA = list[i].tags.has(a) && list[j].tags.has(b);
      const hasB = list[i].tags.has(b) && list[j].tags.has(a);
      if (hasA || hasB) {
        const mult = Math.min(3, list[i].count, list[j].count) * (i === j ? 0.7 : 1);
        if (!best || score > best.score) best = { a: cardName(list[i].cardId, list[i].upgraded), b: cardName(list[j].cardId, list[j].upgraded), score: +(score * mult).toFixed(1), why };
      }
    }
    if (best) out.push(best);
  }
  out.sort((x, y) => y.score - x.score);
  // 去重名称组合
  const seen = new Set(); const res = [];
  for (const c of out) { const k = [c.a, c.b].sort().join('|') + c.why; if (!seen.has(k)) { seen.add(k); res.push(c); } if (res.length >= 6) break; }
  return res;
}

/** v6.5：用最强 AI 策略（训练模型 + 同回合连招搜索 searchBestAction，与 AI 代打 / 对手专家 AI 同一实现）自动打完一局，供卡组分析模拟对局使用 */
export function strongAutoPlayBattle(state, opts = {}) {
  const maxTurns = opts.maxTurns || 80;
  const maxSteps = opts.maxSteps || 1600;
  const depth = opts.depth ?? 2, width = opts.width ?? 4, budgetMs = opts.budgetMs ?? 10;
  const model = opts.model || EXPERT_MODEL;
  let steps = 0, outer = 0;
  while (!state.winner && state.turn <= maxTurns && steps < maxSteps && outer++ < 160) {
    const sideNow = state.active, turn0 = state.turn;
    let inner = 0, ended = false;
    while (!state.winner && state.active === sideNow && state.turn === turn0 && inner++ < 20 && steps < maxSteps) {
      let a;
      try { a = searchBestAction(state, sideNow, model, depth, width, budgetMs).a || { type: 'end' }; } catch (e) { a = chooseAction(state, sideNow, { level: 'fast', fast: true }); }
      if (!a || a.type === 'end') {
        try { applyAction(state, sideNow, { type: 'end' }, []); } catch (e) { state.winner = state.winner || 'draw'; }
        ended = true; break;
      }
      try { applyAction(state, sideNow, a, []); } catch (e) { try { applyAction(state, sideNow, { type: 'end' }, []); } catch (e2) { state.winner = state.winner || 'draw'; } break; }
      steps += 1;
    }
    if (!state.winner && state.active === sideNow && state.turn === turn0) { try { applyAction(state, sideNow, { type: 'end' }, []); } catch (e) { state.winner = state.winner || 'draw'; break; } }
    if (ended && steps >= maxSteps) break;
  }
  if (!state.winner) state.winner = state.players.player.hp >= state.players.enemy.hp ? 'player' : 'enemy';
  return state;
}

export function analyzeDeck(heroId, deckList, opts = {}) {
  const cards = (deckList || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : { cardId: c.cardId, upgraded: !!c.upgraded })).filter((c) => V5_CARDS[c.cardId]);
  const curve = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const types = { minion: 0, spell: 0, weapon: 0 };
  const kw = {}; const tagCount = {};
  let costSum = 0, ratingSum = 0;
  for (const c of cards) {
    const card = c.upgraded ? (V5_CARDS[c.cardId + '+'] || V5_CARDS[c.cardId]) : V5_CARDS[c.cardId];
    curve[Math.min(10, card.cost || 0)] += 1; types[card.type] = (types[card.type] || 0) + 1;
    costSum += card.cost || 0; ratingSum += cardRating(c.cardId, c.upgraded);
    for (const k of card.kw || []) kw[k] = (kw[k] || 0) + 1;
    for (const t of new Set(cardTags(c.cardId))) tagCount[t] = (tagCount[t] || 0) + 1;
  }
  const avgCost = cards.length ? costSum / cards.length : 0;
  const avgRating = cards.length ? ratingSum / cards.length : 0;
  const combos = analyzeCombos(cards);
  const archetype = (() => {
    if (!cards.length) return '空牌组';
    if ((tagCount.spell || 0) >= cards.length * 0.55) return '法术流';
    if ((tagCount.taunt || 0) + (tagCount.heal || 0) >= cards.length * 0.35) return '控制 / 防守';
    if ((tagCount.rush || 0) + (tagCount.charge || 0) + (tagCount.weapon || 0) >= cards.length * 0.25) return '节奏进攻';
    if ((tagCount.deathrattle || 0) + (tagCount.summon || 0) >= cards.length * 0.25) return '铺场亡语';
    if ((tagCount.combo || 0) + (tagCount.stealth || 0) + (tagCount.poisonous || 0) >= cards.length * 0.2) return '连击刺客';
    return '中速均衡';
  })();

  // 对局模拟：任意数量卡组都可以直接参战；传入 envDecks 时与炉石标准/狂野环境卡组逐一对局
  const games = opts.games ?? 12;
  let wins = 0, draws = 0, played = 0, totalTurns = 0;
  const envRecord = { games: 0, wins: 0, draws: 0, byFormat: {}, byDeck: [] };
  if (cards.length && games > 0) {
    const playDeck = cards.map((c) => ({ cardId: c.cardId, upgraded: c.upgraded }));
    const envDecks = (opts.envDecks || []).filter((d) => d && V5_CARDS[d.heroId] === undefined && Array.isArray(d.deck) && d.deck.length && d.heroId);
    if (envDecks.length) {
      // 公平基准：环境卡组固定 30 张；任意张数（含 18 张起始牌组）的自定义卡组不足 30 张时循环补齐到 30 张再参战
      if (playDeck.length < 30) { const base = playDeck.slice(); for (let i = playDeck.length; i < 30; i++) playDeck.push({ ...base[i % base.length] }); }
      // 均匀抽取最多 `games` 套环境卡组（若环境卡组更少则每套打多局）
      const picks = [];
      if (envDecks.length <= games) { for (let i = 0; i < games; i++) picks.push(envDecks[i % envDecks.length]); }
      else { for (let i = 0; i < games; i++) picks.push(envDecks[Math.floor((i + 0.5) * envDecks.length / games)]); }
      for (let i = 0; i < picks.length; i++) {
        const opp = picks[i]; const fmt = opp.format || 'standard';
        const state = createBattle({
          heroId: heroId || 'blade', enemyHeroId: opp.heroId, seed: (opts.seed || 1) * 977 + i * 53 + 11,
          playerDeck: playDeck, enemyDeck: opp.deck.map((id) => (typeof id === 'string' ? { cardId: id, upgraded: false } : id)),
        });
        strongAutoPlayBattle(state, { maxTurns: 70, maxSteps: 1400, depth: 2, width: 4, budgetMs: 8 });
        const won = state.winner === 'player', drew = state.winner === 'draw';
        if (won) wins += 1; else if (drew) draws += 1;
        played += 1; totalTurns += state.turn;
        envRecord.games += 1; if (won) envRecord.wins += 1; else if (drew) envRecord.draws += 1;
        const bf = envRecord.byFormat[fmt] || (envRecord.byFormat[fmt] = { games: 0, wins: 0, draws: 0 });
        bf.games += 1; if (won) bf.wins += 1; else if (drew) bf.draws += 1;
        envRecord.byDeck.push({ id: opp.id, name: opp.name, format: fmt, era: opp.era, arch: opp.archetype, result: won ? '胜' : drew ? '平' : '负', turns: state.turn });
      }
    } else {
      for (let i = 0; i < games; i++) {
        const enemyHero = HS_HERO_IDS[(i + (opts.seed || 1)) % HS_HERO_IDS.length];
        const enemyDeck = buildDeck(enemyHero, (opts.seed || 1) * 131 + i * 7 + 3);
        const state = createBattle({
          heroId: heroId || 'blade', enemyHeroId: enemyHero, seed: (opts.seed || 1) * 977 + i * 53 + 11,
          playerDeck: playDeck, enemyDeck,
        });
        strongAutoPlayBattle(state, { maxTurns: 70, maxSteps: 1400, depth: 2, width: 4, budgetMs: 8 });
        if (state.winner === 'player') wins += 1; else if (state.winner === 'draw') draws += 1;
        played += 1; totalTurns += state.turn;
      }
    }
  }
  const winrate = played ? (wins + draws * 0.5) / played : 0;
  const score = Math.round(avgRating * 10 + combos.reduce((s, c) => s + c.score, 0) * 2 + (curve[1] + curve[2]) * 0.4);
  const fmtRate = (f) => { const o = envRecord.byFormat[f]; return o && o.games ? +((o.wins + o.draws * 0.5) / o.games).toFixed(3) : null; };
  // v6.1：深度分析 —— 按当前环境牌表给出 加入/替换/降费卡组 建议
  const envPool = (opts.envDecks || []).filter((d) => d && Array.isArray(d.deck) && d.deck.length && d.heroId);
  const rec = buildDeckRecommendations(heroId, cards, envPool, { avgCost, archetype: 'auto', curve });
  // v6.5：深度分析（制胜点 / 致命缺陷 / 发现与随机性 / 留牌 / 打法总纲）+ 任意卡组的快速自对弈适配
  let deep = null, adaptation = null;
  try {
    if (opts.adapt !== false && cards.length) {
      const ad = adaptToDeck(heroId || 'blade', cards.map((c) => ({ cardId: c.cardId, upgraded: c.upgraded })), {
        games: opts.adaptGames ?? 6, budgetMs: opts.adaptBudgetMs ?? 1500, seed: opts.seed || 1,
      });
      adaptation = {
        games: ad.games, samples: ad.samples, winrate: ad.winrate, avgTurns: ad.avgTurns,
        baseLogloss: ad.baseLogloss, adaptedLogloss: ad.adaptedLogloss, elapsedMs: ad.elapsedMs, deltaMax: ad.delta?.maxAbs ?? 0,
      };
    }
    deep = deepAnalyzeDeck(heroId || 'blade', cards.map((c) => ({ cardId: c.cardId, upgraded: !!c.upgraded })), {
      cardRating, curve, types, avgCost, archetype, combos, envDecks: envPool,
      simulation: { games: played, wins, draws, winrate: +winrate.toFixed(3), byDeck: envRecord.byDeck.slice(0, 12) },
      adaptation,
    });
    if (deep) deep.adaptation = adaptation;
  } catch (e) { deep = null; }
  const baseSug = [...suggest(cards, curve, combos), ...(rec?.summaryLines || [])];
  const mergedSug = baseSug.slice();
  for (const s of (deep?.suggestions || [])) if (!mergedSug.includes(s)) mergedSug.push(s);
  const baseVerdict = `${winrate >= 0.66 ? '强势牌组：可冲击更高天梯 / 更高幕数' : winrate >= 0.45 ? '均衡牌组：运营得当就有较高通关率' : '偏弱牌组：建议补充低费随从与联动 combo'}${rec && rec.metaDecks ? ` · 已对照当前环境 ${rec.metaDecks} 套同职业/环境牌表` : ''}`;
  return {
    heroId, size: cards.length, avgCost: +avgCost.toFixed(1), avgRating: +avgRating.toFixed(1), curve, types, keywords: kw,
    combos, archetype, games: played, wins, draws, winrate: +winrate.toFixed(3),
    avgTurns: played ? +(totalTurns / played).toFixed(1) : 0, score,
    envRecord: envRecord.games ? {
      games: envRecord.games, wins: envRecord.wins, draws: envRecord.draws,
      winrate: +((envRecord.wins + envRecord.draws * 0.5) / envRecord.games).toFixed(3),
      standardWinrate: fmtRate('standard'), wildWinrate: fmtRate('wild'), byDeck: envRecord.byDeck,
    } : null,
    recommendations: rec,
    verdict: deep?.summary ? `${baseVerdict} · ${deep.summary}` : baseVerdict,
    suggestions: mergedSug,
    deep, adaptation,
  };
}

/** v6.1：针对用户卡组的换牌/加入/降费替代建议（基于当前环境牌表 + 单卡评分） */
export function buildDeckRecommendations(heroId, cards, envDecks, opts = {}) {
  const list = (cards || []).map((c) => String(typeof c === 'string' ? c : c.cardId || '').replace(/\+$/, '')).filter((id) => V5_CARDS[id]);
  const userCount = {}; for (const id of list) userCount[id] = (userCount[id] || 0) + 1;
  const pool = new Set(poolFor(heroId || 'neutral'));
  const sameHero = (envDecks || []).filter((d) => d.heroId === heroId);
  const metaDecks = sameHero.length ? sameHero : (envDecks || []).filter((d) => d.format === 'standard');
  const freq = {};
  for (const d of metaDecks) for (const raw of d.deck || []) {
    const id = String(typeof raw === 'string' ? raw : raw.cardId || '').replace(/\+$/, '');
    if (V5_CARDS[id]) freq[id] = (freq[id] || 0) + 1;
  }
  const totalMeta = Math.max(1, metaDecks.length);
  // 计算牌组当前平均费用（用于推荐更低费卡组）
  let costSum = 0, cnt = 0; for (const id of list) { costSum += Number(V5_CARDS[id]?.cost) || 0; cnt++; }
  const userAvgCost = cnt ? costSum / cnt : 0;
  const addCandidates = Object.entries(freq).map(([id, n]) => {
    const c = V5_CARDS[id];
    return { id, name: c?.name || id, cost: Number(c?.cost) || 0, rating: cardRating(id), freq: n, share: +(n / totalMeta).toFixed(2), inDeck: !!userCount[id], playable: pool.has(id) };
  }).filter((x) => x.playable && x.inDeck === false).sort((a, b) => b.freq - a.freq || b.rating - a.rating);
  const adds = addCandidates.slice(0, 6).map((x) => ({ ...x, why: `当前环境 ${x.freq}/${totalMeta} 套（${Math.round(x.share * 100)}%）采用 · 单卡评分 ${x.rating.toFixed(1)}` }));
  const uniqUser = [...new Set(list)].map((id) => ({ id, name: V5_CARDS[id]?.name || id, cost: Number(V5_CARDS[id]?.cost) || 0, rating: cardRating(id), copies: userCount[id] }));
  const cuts = uniqUser.filter((x) => x.id !== 'hs_toy_330' && !freq[x.id]).sort((a, b) => a.rating - b.rating || b.cost - a.cost).slice(0, 6).map((x) => ({ ...x, why: `单卡评分 ${x.rating.toFixed(1)}，且未出现在同职业环境牌表中` }));
  if (cuts.length < 4) {
    for (const x of uniqUser.slice().sort((a, b) => a.rating - b.rating || b.cost - a.cost)) {
      if (cuts.find((c) => c.id === x.id)) continue;
      cuts.push({ ...x, why: `单卡评分 ${x.rating.toFixed(1)}（牌组内偏低）` });
      if (cuts.length >= 4) break;
    }
  }
  const swaps = [];
  for (const cut of cuts) {
    const match = addCandidates.find((a) => Math.abs(a.cost - cut.cost) <= 1 && !swaps.some((s) => s.inId === a.id));
    if (!match) continue;
    swaps.push({ outId: cut.id, outName: cut.name, outCost: cut.cost, inId: match.id, inName: match.name, inCost: match.cost, why: `用环境热门 ${match.name}（${match.freq}/${totalMeta} 套采用，评分 ${match.rating.toFixed(1)}）替换评分偏低的 ${cut.name}（评分 ${cut.rating.toFixed(1)}），费用基本不变` });
    if (swaps.length >= 4) break;
  }
  // 更低费用卡组推荐：优先同职业、标准环境、均费明显更低且单卡质量不差的牌表
  const scoreOfDeck = (d) => { let s = 0, n = 0; for (const raw of d.deck || []) { const id = String(typeof raw === 'string' ? raw : raw.cardId || ''); if (V5_CARDS[id]) { s += cardRating(id); n++; } } return n ? s / n : 0; };
  const cheapDeck = (() => {
    const std = (envDecks || []).filter((d) => (d.format || 'standard') === 'standard' && Array.isArray(d.deck) && d.deck.length >= 20);
    const cands = std.map((d) => {
      let s = 0, n = 0; for (const raw of d.deck) { const id = String(typeof raw === 'string' ? raw : raw.cardId || ''); if (V5_CARDS[id]) { s += Number(V5_CARDS[id].cost) || 0; n++; } }
      return { d, avgCost: n ? +(s / n).toFixed(2) : 99, quality: +scoreOfDeck(d).toFixed(1) };
    }).filter((x) => x.avgCost <= userAvgCost - 0.5 && x.avgCost <= 4.2);
    const same = cands.filter((x) => x.d.heroId === heroId);
    const pick = (same.length ? same : cands).sort((a, b) => b.quality - a.quality || a.avgCost - b.avgCost)[0];
    if (!pick) return null;
    return { id: pick.d.id, name: pick.d.name, heroId: pick.d.heroId, heroName: HEROES[pick.d.heroId]?.name || pick.d.heroId, avgCost: pick.avgCost, quality: pick.quality, deck: pick.d.deck, deckstring: pick.d.deckstring || '', sourceUrl: pick.d.sourceUrl || '' };
  })();
  const summaryLines = [];
  if (adds.length) summaryLines.push(`环境热门可加入：${adds.slice(0, 3).map((a) => `${a.name}（${a.cost}费）`).join('、')}`);
  if (swaps.length) summaryLines.push(`推荐替换：${swaps.slice(0, 2).map((s) => `${s.outName} → ${s.inName}`).join('；')}`);
  if (cheapDeck) summaryLines.push(`更低费用替代卡组：${cheapDeck.name}（${cheapDeck.heroName}，均费 ${cheapDeck.avgCost}，当前牌组均费 ${userAvgCost.toFixed(1)}）`);
  return { metaDecks: metaDecks.length, userAvgCost: +userAvgCost.toFixed(1), adds, cuts, swaps, lowCostDeck: cheapDeck, summaryLines };
}

/** v6.1：让 AI 按自己的理解组当前版本最强卡组（可选指定职业；综合单卡评分、环境热度与熟练度） */
export function buildBestMetaDeck(envDecks, heroId = null, opts = {}) {
  const std = (envDecks || []).filter((d) => Array.isArray(d.deck) && d.deck.length >= 20 && (d.format || 'standard') === 'standard');
  const pool = heroId ? std.filter((d) => d.heroId === heroId) : std;
  const list = pool.length ? pool : (envDecks || []).filter((d) => Array.isArray(d.deck) && d.deck.length >= 20);
  const masteryMap = opts.mastery || {};
  const scored = list.map((d) => {
    let s = 0, n = 0; for (const raw of d.deck) { const id = String(typeof raw === 'string' ? raw : raw.cardId || '').replace(/\+$/, ''); if (V5_CARDS[id]) { s += cardRating(id); n++; } }
    const avg = n ? s / n : 0;
    const mastery = masteryMap[d.id]?.mastery ?? masteryMap[d.id]?.winrate * 100;
    const archBonus = d.archetype === 'aggro' ? 1.6 : d.archetype === 'midrange' ? 1.2 : d.archetype === 'control' ? 0.8 : 1;
    const score = avg + archBonus + (Number.isFinite(mastery) ? mastery * 0.04 : 0);
    return { d, score, avg, mastery };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best) return null;
  return {
    heroId: best.d.heroId, cards: best.d.deck.map((x) => (typeof x === 'string' ? x : x.cardId)), name: best.d.name, deckId: best.d.id,
    format: best.d.format || 'standard', avgCost: best.d.avgCost, deckstring: best.d.deckstring || '', sourceUrl: best.d.sourceUrl || '',
    reasoning: `AI 评估：${best.d.name}（${best.d.hsClassCn || HEROES[best.d.heroId]?.short || best.d.heroId}）单卡均分 ${best.avg.toFixed(1)}，原型 ${best.d.archetype || '中速'}，综合强度分 ${best.score.toFixed(1)}，为标准环境最强牌组候选。`,
  };
}

/** 独立对局模拟：A 用 heroA/deckA 对阵 B 用 heroB/deckB（双方均由自训练 AI 驾驶），返回 A 的胜率 */
export function simulateMatchup(heroA, deckA, heroB, deckB, opts = {}) {
  const games = opts.games ?? 4; const seed = opts.seed ?? 1;
  const A = (deckA || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : c));
  const B = (deckB || []).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : c));
  let wins = 0, draws = 0, turns = 0;
  for (let i = 0; i < games; i++) {
    const swap = opts.swap && i % 2 === 1;
    const state = createBattle({
      heroId: swap ? heroB : heroA, enemyHeroId: swap ? heroA : heroB, seed: (seed * 977 + i * 131 + 7) >>> 0,
      playerDeck: swap ? B : A, enemyDeck: swap ? A : B,
    });
    autoPlayBattle(state, { maxTurns: opts.maxTurns || 100, maxSteps: opts.maxSteps || 2800, fast: true });
    turns += state.turn;
    const winnerIsA = swap ? state.winner === 'enemy' : state.winner === 'player';
    if (winnerIsA) wins += 1; else if (state.winner === 'draw') draws += 1;
  }
  return { games, wins, draws, losses: games - wins - draws, winrate: games ? +((wins + draws * 0.5) / games).toFixed(3) : 0, avgTurns: games ? +(turns / games).toFixed(1) : 0 };
}
function suggest(cards, curve, combos) {
  const out = [];
  if (!cards.length) return ['牌组为空：先在收藏 / 构筑里加入卡牌'];
  if (curve[1] + curve[2] < Math.max(2, cards.length * 0.25)) out.push('低费牌偏少：容易被快攻压制，建议增加 1–2 费随从');
  if (curve[6] + curve[7] + curve[8] + curve[9] + curve[10] > cards.length * 0.25) out.push('高费牌偏多：容易卡手，可减少 6 费以上卡牌');
  if (!combos.length) out.push('缺少明显联动：尝试加入「法术伤害 + 低费法术」或「圣盾 + 增益」等组合');
  if ((curve[1] || 0) === 0) out.push('没有 1 费牌：起手可能空过，加入 1 费随从或低费法术');
  return out;
}

// ---------------------------------------------------------------- 决策
export function chooseAction(state, side = state.active, opts = {}) {
  if (state.winner || side !== state.active) return { type: 'end' };
  const level = opts.level || (opts.fast ? 'fast' : 'normal');
  const wantSeqOut = !!opts.sequence;
  const wrap = (x) => (x && x.type === 'seq' && !wantSeqOut ? x.actions[0] : x);
  const t0 = Date.now();
  const budget = opts.budget ?? (level === 'fast' ? 12 : 10);
  const base = evalState(state, side);
  const acts = enumerateActions(state, side, { positions: false });
  let best = { type: 'end' };
  let bestVal = base + 0.02;

  // 1) 单步：斩杀 / 最优单动作
  const scored = [];
  for (const a of acts) {
    if (a.type === 'end') continue;
    const sim = cloneState(state);
    applyAction(sim, side, a, null);
    let val = evalState(sim, side);
    if (sim.winner === side) return a;
    if (a.type === 'attack') val += 0.25;
    scored.push({ a, sim, val });
    if (val > bestVal) { bestVal = val; best = a; }
    if (Date.now() - t0 > budget && level === 'fast') break;
  }

  // 2) 多步束搜索：把本回合能打出的连招（多张牌 / 攻击 / 英雄技能）一次排好
  const wantSeq = level !== 'fast' || wantSeqOut;
  if (wantSeq) {
    const beamWidth = opts.beam || 4;
    const maxDepth = opts.depth ?? 2;
    let beam = [{ state, seq: [], val: base }];
    for (let d = 0; d < maxDepth; d++) {
      const next = [];
      for (const node of beam) {
        if (Date.now() - t0 > budget * 2) break;
        const s = node.state;
        if (s.winner === side) { if (node.seq.length && 100000 > bestVal) return wrap(seqResult(node.seq)); continue; }
        if (s.winner) continue;
        const as = enumerateActions(s, side, { positions: false });
        for (const a of as) {
          if (a.type === 'end') continue;
          const sim = cloneState(s);
          applyAction(sim, side, a, null);
          const v = evalState(sim, side) + (a.type === 'attack' ? 0.12 : 0);
          if (sim.winner === side) return wrap(seqResult([...node.seq, a]));
          if (v > bestVal) { bestVal = v; best = seqResult([...node.seq, a]); }
          next.push({ state: sim, seq: [...node.seq, a], val: v });
        }
      }
      if (!next.length) break;
      next.sort((x, y) => y.val - x.val);
      beam = next.slice(0, beamWidth);
    }
  }
  // 3) 僵局破解：随从攻击次数不用就作废——即使交换略亏，也要换掉对方随从打破僵持
  if (best.type === 'end' && scored.length) {
    let atk = scored.filter((x) => x.a.type === 'attack').sort((x, y) => y.val - x.val)[0];
    if (atk && atk.val > base - 1.0) best = atk.a;
  }
  return wrap(best);
}
function seqResult(seq) { return seq.length === 1 ? seq[0] : { type: 'seq', actions: seq }; }

export function autoPlayBattle(state, opts = {}) {
  const maxTurns = opts.maxTurns || 160;
  let steps = 0;
  const limit = opts.maxSteps || 4000;
  const spectator = opts.spectator || null;
  while (!state.winner && state.turn <= maxTurns && steps < limit) {
    const sideNow = state.active;
    const before = state.turn;
    let inner = 0, ended = false;
    // 同一个回合内持续选择最优动作，直到 AI 选择结束回合（或回合/胜负变化）
    while (!state.winner && state.active === sideNow && state.turn === before && inner++ < 80 && steps < limit) {
      const a = chooseAction(state, sideNow, { level: 'fast', fast: true, ...(opts.aiOpts || {}) });
      const list = a.type === 'seq' ? a.actions : [a];
      for (const one of list) {
        if (state.winner || state.active !== sideNow) break;
        const ev = [];
        applyAction(state, sideNow, one, ev);
        steps += 1;
        if (spectator) spectator(ev, state);
        if (one.type === 'end') { ended = true; break; }
      }
      if (ended) break;
      // 防止非法 / 无效动作导致死循环
      if (a.type === 'end') break;
    }
    if (!state.winner && state.active === sideNow && state.turn === before) applyAction(state, sideNow, { type: 'end' }, []);
  }
  if (!state.winner) state.winner = state.players.player.hp >= state.players.enemy.hp ? 'player' : 'enemy';
  return state;
}

// 构筑一套 30 张的 AI / 测试牌组：按费用曲线 + 稀有度随机抽取，保证每张最多 2 张
export function buildDeck(heroId, seed = 1, size = 30) {
  const rng = rngFrom(seed * 7919 + 13);
  const pool = poolFor(heroId).filter((id) => V5_CARDS[id] && !V5_CARDS[id].token).slice();
  const deck = [];
  const count = {};
  const curveTarget = { 1: 6, 2: 8, 3: 7, 4: 5, 5: 2, 6: 1, 7: 1 };
  const byCost = (c) => pool.filter((id) => V5_CARDS[id].cost === c);
  for (const cost of Object.keys(curveTarget).map(Number)) {
    let need = curveTarget[cost];
    if (size < 30) need = Math.ceil(need * size / 30);
    let guard = 0;
    while (need > 0 && guard++ < 80 && deck.length < size) {
      const cands = byCost(cost).filter((id) => (count[id] || 0) < 2);
      if (!cands.length) break;
      const id = cands[Math.floor(rng() * cands.length)];
      count[id] = (count[id] || 0) + 1;
      deck.push(id); need -= 1;
    }
  }
  let guard = 0;
  while (deck.length < size && guard++ < 300) {
    const cands = pool.filter((id) => (count[id] || 0) < 2);
    if (!cands.length) break;
    const id = cands[Math.floor(rng() * cands.length)];
    count[id] = (count[id] || 0) + 1; deck.push(id);
  }
  return deck.slice(0, size);
}

export function quickBattle(heroId, enemyHeroId, seed = 1, opts = {}) {
  const state = createBattle({
    heroId, enemyHeroId, seed,
    playerDeck: opts.playerDeck || buildDeck(heroId, seed + 1),
    enemyDeck: opts.enemyDeck || buildDeck(enemyHeroId, seed + 2),
    playerHp: opts.playerHp, playerMaxHp: opts.playerMaxHp,
    enemyHp: opts.enemyHp, enemyMaxHp: opts.enemyMaxHp,
  });
  return autoPlayBattle(state, opts);
}

export { CLASSES, NEUTRAL_IDS };