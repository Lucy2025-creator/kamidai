// KAMIDAI v6.5 · 专家级对局 AI（隐藏信息 / 对手卡组推断 / 斩杀 / 赌随机性 / 实时最优解版）
// · evalState2：在 v5 评估函数基础上加入手牌质量 / 地标 / 奥秘 / 任务 / 牌库质量 / 回合主动权
// · v6.3 核心：stateFeatures 只使用「公开信息 + 己方信息」——对手的手牌内容、牌库内容、英雄牌、奥秘身份一律不可见；
//   对手未知部分只保留公开张数，并用职业牌池均值（先验）估计。推演前 determinizeHidden 会对隐藏区域做信念采样（determinization）。
// · v6.5 核心：
//   1) 对手卡组推断（deck-intel.js）：根据对手职业 + 已公开打出的牌推断对手最可能的卡组后验，
//      determinizeHidden / rolloutState 按「推断出的对手卡组」采样隐藏手牌、牌库与奥秘，而不是整个职业随机池；
//   2) 20 维公开信息特征（新增斩杀临近、手牌直伤、对手场面威胁、场面宽度 4 维）；
//   3) findLethalLine：有界 DFS 搜索本回合确定斩杀线，expertChooseAction / strongChooseAction 优先执行；
//   4) 孤注一掷：静态胜率低于阈值时自动提高推演权重与样本数，并偏向能靠发现/随机翻盘的路线；
//   5) searchBestAction（训练期最强策略：模型 + 同回合连招搜索）导出为共用策略，strongChooseAction 让 AI 代打 / 对手专家 AI 完全一致；
//   6) recommendMulligan 留牌建议、analyzeBestMove 任意中间局面的实时最优解分析。
import { V5_CARDS, V5_CARD_LIST, poolFor } from './cards.js';
import { enumerateActions, applyAction, cloneState, other, describeAction, cardCost, makeCardInstance } from './engine.js';
import { evalState, cardRating } from './ai.js';
import { EXPERT_MODEL } from './expert-weights.js';
import { sampleOpponentPool, sampleOpponentSecrets } from './deck-intel.js';
import { enumerateDecisionCandidates, classifyTask } from './v74-action-space.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => 1 / (1 + Math.exp(-clamp(x, -30, 30)));
const W2 = () => EXPERT_MODEL || { bias: 0, w: [0.34, 0.42, 0.18, 0.5, 0.22, 0.2, 0.06, 0.3, 0.12, 0.1, 0.08, 0.12, 0.1, 0.2, 0.08, 0.15], hand: 0.62, loc: 0.38, quest: 0.34, secret: 0.32, heroCard: 0.44, deck: 0.09 };

function handQuality(p) {
  let s = 0;
  const hand = p.hand || [];
  for (const c of hand) {
    if (!c || c.cardId === 'coin') { s += 0.9; continue; }
    const cost = Math.max(0, Number(c.cost) || 0);
    const r = Number(cardRating(c.cardId, !!c.upgraded));
    s += Math.max(1.2, Math.min(8.5, (Number.isFinite(r) ? r : 2.2) * 0.55 + cost * 0.14));
  }
  return s;
}

// ---------------------------------------------------------------- 隐藏信息（未知对手卡组）工具
// 公开信息 = 场面 / 英雄血量护甲 / 手牌张数 / 法力 / 武器 / 牌库张数 / 奥秘张数 / 任务与地标 / 已打出的牌。
// 隐藏信息 = 对手手牌内容、对手牌库内容与顺序、对手英雄牌、对手奥秘身份。AI 决策与评估一律不得读取。
const _classPrior = new Map();
/** 对手职业牌池的平均单卡评分（玩家仅知道对手职业，不知道对手卡组——这是合法先验） */
export function classPriorRating(heroId) {
  if (!heroId) return 3.2;
  if (_classPrior.has(heroId)) return _classPrior.get(heroId);
  let ids = [];
  try { ids = poolFor(heroId) || []; } catch (e) { ids = []; }
  let s = 0, n = 0;
  for (const id of ids) {
    const c = V5_CARDS[id]; if (!c) continue;
    const r = Number(cardRating(id, false));
    if (Number.isFinite(r) && r > 0) { s += r; n++; }
  }
  const v = n ? s / n : 3.2;
  _classPrior.set(heroId, v);
  return v;
}

const _beliefPool = new Map();
/** 信念采样池（兜底）：对手职业可用的非衍生物卡牌（职业牌 + 中立） */
function beliefPoolFor(heroId) {
  if (_beliefPool.has(heroId)) return _beliefPool.get(heroId);
  let ids = [];
  try { ids = poolFor(heroId) || []; } catch (e) { ids = []; }
  let out = ids.filter((id) => { const c = V5_CARDS[id]; return c && !c.token; });
  if (!out.length) out = ids.slice();
  _beliefPool.set(heroId, out);
  return out;
}

const _secretPool = new Map();
function secretPoolFor(heroId) {
  if (_secretPool.has(heroId)) return _secretPool.get(heroId);
  const out = (V5_CARD_LIST || []).filter((c) => c && c.secret && !c.token && (c.cls === heroId || c.cls === 'neutral'));
  _secretPool.set(heroId, out);
  return out;
}

function inPlaceShuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
  return arr;
}

function makeSecretInstance(pick) {
  return {
    cardId: pick.id || pick.cardId, name: pick.name,
    when: pick.when || pick.effects?.[0]?.when || null,
    effects: pick.effects
      ? (pick.effects || []).filter((x) => x.trigger === 'secret' || x.trigger === 'spell').map((x) => ({ ...x, trigger: undefined }))
      : [],
  };
}

/**
 * 信念采样（determinization）：把 state 里「side 看不到的隐藏信息」替换成从后验分布里抽出来的样本。
 * v6.5：对手隐藏区域按「对手卡组推断后验」采样——从 deck-intel 的候选牌组中按概率抽一套，
 * 用它扣除已公开打出牌的剩余牌池填充对手手牌 / 牌库；未知质量（不在库中的卡组）回退到职业牌池。
 * · 己方牌库：牌表已知、抽牌顺序未知 → 洗乱剩余牌库（保留自己剩余牌的多重集）
 * · 对手手牌：只知道张数 → 按推断牌组的剩余牌池采样替换（幸运币是公开的，保留）
 * · 对手牌库：只知道张数 → 同上
 * · 对手奥秘：只知道数量 → 按推断牌组中的奥秘 / 职业奥秘池采样替换
 * · 对手手牌里的英雄牌等隐藏字段 → 清空
 * 原地修改传入的 state（调用方先 clone），返回 state。
 */
export function determinizeHidden(state, side, rng) {
  const me = state.players[side], foe = state.players[other(side)];
  if (me.deck && me.deck.length > 1) inPlaceShuffle(me.deck, rng);
  // 只读取公开的已打出牌列表（cardsPlayed 是公开信息）
  const played = Array.isArray(foe.cardsPlayed) ? foe.cardsPlayed : [];
  let pool = null;
  try { pool = sampleOpponentPool(foe.heroId, played, rng); } catch (e) { pool = null; }
  if (!pool || !pool.length) pool = beliefPoolFor(foe.heroId);
  const drawCardId = () => pool[Math.floor(rng() * pool.length)];
  if (pool.length && foe.hand) {
    for (let i = 0; i < foe.hand.length; i++) {
      const c = foe.hand[i];
      if (!c || c.cardId === 'coin') continue; // 幸运币是否持有是公开信息
      foe.hand[i] = makeCardInstance(state, drawCardId(), false);
    }
  }
  if (pool.length && foe.deck) {
    for (let i = 0; i < foe.deck.length; i++) foe.deck[i] = makeCardInstance(state, drawCardId(), false);
  }
  if (foe.secrets && foe.secrets.length) {
    let sampled = [];
    try { sampled = sampleOpponentSecrets(foe.heroId, played, rng, foe.secrets.length) || []; } catch (e) { sampled = []; }
    const sp = secretPoolFor(foe.heroId);
    for (let i = 0; i < foe.secrets.length; i++) {
      if (sampled[i]) { foe.secrets[i] = sampled[i]; continue; }
      if (sp.length) { foe.secrets[i] = makeSecretInstance(sp[Math.floor(rng() * sp.length)]); }
    }
  }
  foe.heroCard = null;
  return state;
}

// ---------------------------------------------------------------- v6.5 公开信息辅助：斩杀 / 威胁 / 随机性
const FACE_DAMAGE_TARGETS = new Set(['anyCharacter', 'enemyCharacter', 'enemyHero', 'randomEnemyCharacter', 'allEnemies', 'allCharacters', 'target', 'randomEnemy', 'enemy']);
/** 一张牌能直接打到敌方英雄的伤害（含随机/全体目标，取标称值；只读公开卡牌数据） */
export function cardFaceDamage(card) {
  if (!card || !Array.isArray(card.effects)) return 0;
  let d = 0;
  for (const e of card.effects) {
    if (e && e.op === 'damage' && FACE_DAMAGE_TARGETS.has(e.t || 'target')) d += Math.max(0, Number(e.v) || 0);
  }
  return d;
}
/** 卡牌是否带发现 / 随机效果（文本或 effects op） */
export function cardIsStochastic(card) {
  if (!card) return false;
  if (/发现|随机/.test(String(card.text || ''))) return true;
  if (Array.isArray(card.mech) && card.mech.some((m) => /DISCOVER|RANDOM|UNSTABLE|FORGETFUL/i.test(String(m)))) return true;
  for (const e of card.effects || []) {
    const op = String((e && e.op) || '');
    if (op === 'discover' || op === 'castRandomSpell' || op.startsWith('random')) return true;
  }
  return false;
}
function boardAttackOf(p) {
  if (!p) return 0;
  let atk = 0;
  for (const u of p.board || []) {
    if (!u || u.frozen) continue;
    const a = Math.max(0, u.atk || 0);
    atk += a * ((u.kw && (u.kw.windfury || u.kw.megaWindfury)) ? 2 : 1);
  }
  const heroA = Math.max(0, p.heroAtk || 0, p.weapon?.atk || 0);
  if (heroA > 0 && !(p.attacksThisTurn > 0 && !(p.extraAttacksThisTurn > 0))) atk += heroA;
  return atk;
}
/** 己方手牌当前回合可打出的直伤总量（仅己方手牌可见信息）：按法力预算贪心选伤害/费用比最高的伤害牌 */
function handBurnPotential(p, manaOverride = null) {
  const mana = manaOverride == null ? (p.mana || 0) : manaOverride;
  const cards = [];
  let coin = 0;
  for (const c of p.hand || []) {
    if (!c) continue;
    if (c.cardId === 'coin') { coin += 1; continue; }
    const card = V5_CARDS[c.cardId] || V5_CARDS[(c.cardId || '') + '+'];
    const dmg = cardFaceDamage(card);
    if (dmg <= 0) continue;
    const cost = Math.max(0, Number(c.cost != null ? c.cost : (card?.cost || 0)) || 0);
    cards.push({ dmg, cost });
  }
  if (!cards.length) return 0;
  cards.sort((a, b) => (b.dmg / Math.max(0.5, b.cost)) - (a.dmg / Math.max(0.5, a.cost)));
  let budget = mana + coin, total = 0;
  for (const x of cards) {
    if (x.cost <= budget) { total += x.dmg; budget -= x.cost; }
  }
  return total;
}

/** 对 side 视角的完整状态特征向量（20 维，公开信息 + 己方信息；不含任何对手隐藏信息） */
export function stateFeatures(state, side) {
  const me = state.players[side], foe = state.players[other(side)];
  let mb = 0, fb = 0, matk = 0, fatk = 0;
  for (const u of me.board) { mb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0); matk += u.atk || 0; }
  for (const u of foe.board) { fb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0); fatk += u.atk || 0; }
  const mh = Math.max(0, me.hp) + (me.armor || 0), fh = Math.max(0, foe.hp) + (foe.armor || 0);
  // 仅用对手手牌「张数」（公开）+ 己方手牌质量；对手手牌内容不可见
  const hq = handQuality(me) - (foe.hand || []).length * 3.2;
  const wv = (me.weapon ? me.weapon.atk * me.weapon.dur : 0) - (foe.weapon ? foe.weapon.atk * foe.weapon.dur : 0);
  // 对手奥秘只计数量（公开），对手任务/地标是场上明牌（公开），对手手牌里的英雄牌不可见 → 不计
  const extras = 0
    + (me.location ? 1.4 + (me.location.dur || 0) * 0.8 : 0) - (foe.location ? 1.4 + (foe.location.dur || 0) * 0.8 : 0)
    + ((me.secrets || []).length - (foe.secrets || []).length) * 1.0
    + (me.quest ? 1.2 + Math.min(3, me.quest.progress || 0) * 0.3 : 0) - (foe.quest ? 1.2: 0)
    + (me.heroCard ? 1.6 : 0);
  const deckScore = Math.min(1, (me.deck?.length || 0) / 20) - Math.min(1, (foe.deck?.length || 0) / 20);
  const lowHp = (me.hp <= 12 ? -(12 - me.hp) * 0.12 : 0) - (foe.hp <= 12 ? -(12 - foe.hp) * 0.12 : 0);
  const activeEdge = state.active === side ? 0.35 : -0.35;
  const manaEdge = (me.mana || 0) * 0.11;
  // 牌库质量：只算己方（自己知道自己的牌表）；对手用职业牌池均值作先验（公开信息）
  const avgDeckRating = (p) => {
    const d = p.deck || []; if (!d.length) return 3.2;
    let s = 0; for (let i = 0; i < d.length; i++) { const c = d[i]; s += Number(cardRating(c.cardId, !!c.upgraded)) || 3.2; }
    return s / d.length;
  };
  const avgHandRating = (p) => {
    const h = p.hand || []; if (!h.length) return 0;
    let s = 0, n = 0; for (let i = 0; i < h.length; i++) { const c = h[i]; if (!c || c.cardId === 'coin') continue; s += Number(cardRating(c.cardId, !!c.upgraded)) || 3.2; n++; }
    return n ? s / n : 0;
  };
  const kwQuality = (p) => {
    let q = 0;
    for (const u of p.board || []) {
      const k = u.kw || {};
      q += (k.taunt ? 0.7 : 0) + (k.divineShield ? 1.1 : 0) + (k.lifesteal ? 0.9 : 0) + (k.poisonous ? 1.3 : 0) + (k.windfury ? 1.2 : 0) + (k.reborn ? 1.0 : 0) + (k.stealth ? 0.5 : 0);
    }
    return q;
  };
  const mdq = avgDeckRating(me);
  const enemyDeckPrior = classPriorRating(foe.heroId); // 对手卡组未知 → 职业先验
  const handDeltaOwn = (me.hand && me.hand.length ? avgHandRating(me) - mdq : 0);
  const kwEdge = kwQuality(me) - kwQuality(foe);
  const playableOf = (p) => { let n = 0; const mana = p.mana || 0; for (const c of p.hand || []) { if (!c) continue; const cost = c.cost != null ? c.cost : (V5_CARDS[c.cardId]?.cost || 0); if (cost <= mana) n++; } return n; };
  // 对手可打出手牌数不可见 → 仅用公开信息（手牌数、当前法力）做保守估计
  const foePlayableEst = Math.min((foe.hand || []).length, 1 + Math.floor((foe.mana || 0) / 3));
  // --- v6.5 新增 4 维（全部来自公开信息 + 己方手牌）---
  const myBoardAtk = boardAttackOf(me);
  const myBurn = handBurnPotential(me);
  const myReach = myBoardAtk + myBurn;
  const lethalCloseness = myReach >= fh ? 3 : clamp((myReach - fh) / 12, -2.5, 0); // 斩杀临近度：越接近击杀越高
  const handBurn = clamp(myBurn / 8, 0, 2); // 手牌直伤储量
  const foeReach = boardAttackOf(foe);
  const threatDefense = clamp((mh - foeReach) / 10, -3, 3); // 面对对手明面场攻的生存余量
  const widthEdge = clamp(((me.board?.length || 0) - (foe.board?.length || 0)) / 5, -1, 1); // 场面宽度差
  return [
    clamp((mb - fb) / 12, -3, 3),
    clamp((mh - fh) / 15, -3, 3),
    clamp(((me.hand?.length || 0) - (foe.hand?.length || 0)) / 5, -2, 2),
    clamp(hq / 15, -3, 3),
    clamp(manaEdge, -1.5, 1.5),
    clamp(wv / 8, -2, 2),
    clamp(deckScore, -1, 1),
    clamp(extras / 6, -2, 2),
    clamp((matk - fatk) / 12, -2, 2),
    clamp(lowHp, -2, 2),
    clamp(activeEdge, -1, 1),
    clamp((me.overload || 0) * -0.25, -1, 1),
    clamp((mdq - enemyDeckPrior) / 4, -2, 2),
    clamp(handDeltaOwn / 4, -1.5, 1.5),
    clamp(kwEdge / 8, -2, 2),
    clamp((playableOf(me) - foePlayableEst) / 3, -1.5, 1.5),
    clamp(lethalCloseness, -2.5, 3),
    clamp(handBurn, 0, 2),
    clamp(threatDefense, -3, 3),
    clamp(widthEdge, -1, 1),
  ];
}

/** 增强评估函数（数值尺度与 evalState 一致，用于比较与旧版 AI 对照） */
export function evalState2(state, side, opts = {}) {
  if (state.winner === side) return 100000;
  if (state.winner === 'draw') return 0;
  if (state.winner) return -100000;
  const m = opts.model || W2();
  const f = stateFeatures(state, side);
  const wArr = m.w || [];
  let learned = Number(m.bias) || 0;
  for (let i = 0; i < f.length; i++) learned += (Number(wArr[i]) || 0) * f[i];
  // learned 是对数几率（logit），转换成和 evalState 同量纲的分数
  const learnedScore = learned * 9;
  const base = Number(m.baseMix) || 0.45;
  return evalState(state, side) * base + learnedScore * (1 - base);
}

/** 极速策略：不克隆状态，仅按启发式为每个合法动作打分（rollout 推演引擎） */
export function quickPolicyAction(state, side, rng) {
  if (state.winner || side !== state.active) return { type: 'end' };
  const p = state.players[side];
  const acts = enumerateActions(state, side, { positions: false });
  let best = null, bestS = 0.15;
  for (let ai = 0; ai < acts.length; ai++) {
    const a = acts[ai];
    if (a.type === 'end') continue;
    let s = 0;
    if (a.type === 'play') {
      const c = p.hand[a.handIndex]; if (!c) continue;
      const cr = cardRating(c.cardId, !!c.upgraded);
      if (c.type === 'minion') s = 1.35 + Math.min(6, cr * 0.34) + (c.atk || 0) * 0.32 + (c.hp || 0) * 0.22;
      else if (c.type === 'weapon') s = 1.2 + (c.atk || 0) * 0.55 + (c.dur || 0) * 0.3;
      else if (c.type === 'location') s = 1.6 + Math.min(4, cr * 0.25);
      else s = 1.15 + Math.min(6, cr * 0.36);
      if (c.target && a.target) {
        const t = a.target;
        if (t.type === 'hero' && t.side !== side) s += 0.35;
        else if (t.type === 'minion') s += 0.15;
      }
    } else if (a.type === 'attack') {
      const atkU = a.attacker.type === 'hero' ? null : p.board.find((u) => u.uid === a.attacker.uid);
      const atk = a.attacker.type === 'hero' ? (p.heroAtk || p.weapon?.atk || 0) : (atkU?.atk || 0);
      const t = a.target;
      if (t.type === 'hero') {
        s = 1.35 + atk * 0.45 + (t.side !== side && state.players[t.side].hp <= atk ? 30 : 0);
      } else {
        const fu = state.players[t.side].board.find((u) => u.uid === t.uid);
        if (!fu) continue;
        const lethal = atk >= fu.hp;
        const dies = (fu.atk || 0) >= (atkU ? (atkU.hp || 0) : 999);
        s = 1.0 + atk * 0.28 + (lethal ? 1.65 : 0) - (dies && !(atkU?.kw?.divineShield) ? 1.25 : 0) + (fu.kw?.taunt ? 0.55 : 0) + (fu.atk || 0) * 0.22;
      }
    } else if (a.type === 'heroPower') {
      s = 1.55 + cardRating(p.heroPower?.cardId || '') * 0.0;
    } else if (a.type === 'location') {
      s = 1.7;
    } else if (a.type === 'trade') {
      s = 0.5;
    }
    // 轻微噪声打破平局（由调用方传入确定性 rng）
    if (rng) s += (rng() - 0.5) * 0.07;
    if (s > bestS) { bestS = s; best = a; }
  }
  return best || { type: 'end' };
}

function rngOf(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** 从给定状态打一整局极速推演；返回 side 的结果（1 胜 / 0.5 平 / 0 负）与终局评估
 *  v6.3：推演前对隐藏区域做信念采样（determinizeHidden）——对手手牌/牌库/奥秘身份未知，己方牌序未知，
 *  每次推演都是一次独立的「未知对手卡组」世界线（determinization），而不是偷看真实手牌。
 *  v6.5：信念采样改用对手卡组推断后验（deck-intel.js）。 */
export function rolloutState(state, side, seed, opts = {}) {
  const st = cloneState(state);
  st.rng = ((seed >>> 0) || 1) >>> 0;
  const rng = rngOf((seed ^ 0x9E3779B9) >>> 0);
  if (opts.determinize !== false) {
    try { determinizeHidden(st, side, rngOf((seed ^ 0x5BF03635) >>> 0)); } catch (e) { /* 采样失败则退回原始状态，保证不中断 */ }
  }
  const maxTurns = opts.maxTurns || 36;
  const maxSteps = opts.maxSteps || 460;
  let steps = 0;
  while (!st.winner && st.turn <= maxTurns && steps < maxSteps) {
    const now = st.active;
    const turn0 = st.turn;
    let inner = 0, acted = false;
    while (!st.winner && st.active === now && st.turn === turn0 && inner++ < 16 && steps < maxSteps) {
      const a = quickPolicyAction(st, now, rng);
      if (!a || a.type === 'end') { applyAction(st, now, { type: 'end' }, null); break; }
      applyAction(st, now, a, null);
      steps += 1; acted = true;
    }
    if (!st.winner && st.active === now && st.turn === turn0) applyAction(st, now, { type: 'end' }, null);
    if (!acted && inner > 16) break;
  }
  if (st.winner === side) return { win: 1, score: 100000 };
  if (st.winner === 'draw') return { win: 0.5, score: 0 };
  if (st.winner) return { win: 0, score: -100000 };
  const sc = evalState2(st, side);
  return { win: staticWinProb(st, side), score: sc };
}

/** 训练好的模型给出的静态胜率（0~1，逻辑回归在真实对局结果上校准过；只使用公开信息 + 己方信息） */
export function staticWinProb(state, side, model = null) {
  if (state.winner === side) return 1;
  if (state.winner === 'draw') return 0.5;
  if (state.winner) return 0;
  const m = model || W2();
  const f = stateFeatures(state, side);
  const wArr = m.w || [];
  let z = Number(m.bias) || 0;
  for (let i = 0; i < f.length; i++) z += (Number(wArr[i]) || 0) * f[i];
  return sigmoid(z);
}

// ---------------------------------------------------------------- v6.5 训练期最强策略（与部署态共用）
/** 模型评估分数（与 evalState 同量纲） */
export function modelEval(st, side, model = W2()) {
  if (st.winner === side) return 1e6;
  if (st.winner === 'draw') return 0;
  if (st.winner) return -1e6;
  const m = model || W2();
  const f = stateFeatures(st, side);
  let z = Number(m.bias) || 0;
  const w = m.w || [];
  for (let i = 0; i < f.length; i++) z += (Number(w[i]) || 0) * f[i];
  const mix = Number.isFinite(m.baseMix) ? m.baseMix : 0.45;
  return evalState(st, side) * mix + z * 9 * (1 - mix);
}

/** 候选动作启发式排序分（用于搜索剪枝；只读己方手牌 + 公开场面） */
export function cheapActionScore(st, side, a) {
  if (!a) return -1e9;
  if (a.type === 'end') return 0.15;
  const p = st.players[side];
  if (a.type === 'play') {
    const c = p.hand[a.handIndex]; if (!c) return -1e9; // 自己的手牌：对出牌方可见，合法
    const cr = cardRating(c.cardId, !!c.upgraded);
    let s = c.type === 'minion' ? 1.35 + Math.min(6, cr * 0.34) + (c.atk || 0) * 0.32 + (c.hp || 0) * 0.22
      : c.type === 'weapon' ? 1.2 + (c.atk || 0) * 0.55 + (c.dur || 0) * 0.3
      : c.type === 'location' ? 1.6 + Math.min(4, cr * 0.25) : 1.15 + Math.min(6, cr * 0.36);
    if (c.target && a.target) s += a.target.type === 'hero' && a.target.side !== side ? 0.35 : 0.15;
    return s;
  }
  if (a.type === 'attack') {
    const atkU = a.attacker.type === 'hero' ? null : p.board.find((u) => u.uid === a.attacker.uid);
    const atk = a.attacker.type === 'hero' ? (p.heroAtk || p.weapon?.atk || 0) : (atkU?.atk || 0);
    const t = a.target;
    if (t.type === 'hero') return 1.35 + atk * 0.45 + (t.side !== side && st.players[t.side].hp <= atk ? 30 : 0);
    const fu = st.players[t.side].board.find((u) => u.uid === t.uid); if (!fu) return -1e9;
    const lethal = atk >= fu.hp; const dies = (fu.atk || 0) >= (atkU ? (atkU.hp || 0) : 999);
    return 1.0 + atk * 0.28 + (lethal ? 1.65 : 0) - (dies && !(atkU?.kw?.divineShield) ? 1.25 : 0) + (fu.kw?.taunt ? 0.55 : 0) + (fu.atk || 0) * 0.22;
  }
  if (a.type === 'heroPower') return 1.55;
  if (a.type === 'location') return 1.7;
  if (a.type === 'trade') return 0.5;
  return 0.5;
}

/**
 * 最强 AI 的同回合连招搜索（深度 depth、候选宽度 width）：模型评估 + 多步连招（出牌/攻击/技能顺序）。
 * 返回 { a, val, leaf }，leaf 为最优线路走完后的局面（用于和静态胜率 / 推演衔接）。
 */
export function searchBestAction(st, root, model = W2(), depth = 2, width = 4, budgetMs = 40) {
  const t0 = Date.now();
  const inner = (s, rootSide, d) => {
    if (s.winner || s.active !== rootSide) return { a: { type: 'end' }, val: modelEval(s, rootSide, model), leaf: s };
    if (Date.now() - t0 > budgetMs) return { a: { type: 'end' }, val: modelEval(s, rootSide, model), leaf: s };
    const acts = enumerateActions(s, rootSide, { positions: false });
    if (acts.length <= 1) return { a: { type: 'end' }, val: modelEval(s, rootSide, model), leaf: s };
    const ranked = [];
    for (let i = 0; i < acts.length; i++) { const a = acts[i]; if (a.type === 'end') continue; ranked.push({ a, s: cheapActionScore(s, rootSide, a) }); }
    ranked.sort((x, y) => y.s - x.s);
    const cands = ranked.slice(0, width);
    let bestA = { type: 'end' }, bestV = modelEval(s, rootSide, model) + 0.02, bestLeaf = s;
    for (let ci = 0; ci < cands.length; ci++) {
      const a = cands[ci].a;
      const sim = cloneState(s);
      try { applyAction(sim, rootSide, a, null); } catch (e) { continue; }
      let v, leaf = sim;
      if (sim.winner === rootSide) { bestA = a; bestV = 1e5 + ci; bestLeaf = sim; break; }
      if (sim.winner === 'draw') v = 0; else if (sim.winner) v = -1e5;
      else if (d > 1 && sim.active === rootSide) { const r = inner(sim, rootSide, d - 1); v = r.val + 0.04; leaf = r.leaf || sim; }
      else v = modelEval(sim, rootSide, model) + 0.06;
      if (v > bestV) { bestV = v; bestA = a; bestLeaf = leaf; }
    }
    return { a: bestA, val: bestV, leaf: bestLeaf };
  };
  return inner(st, root, depth);
}

// ---------------------------------------------------------------- v6.5 斩杀线 / 孤注一掷 / 随机性感知
function lethalActionPriority(state, side, a) {
  const p = state.players[side];
  let s = 0;
  if (a.type === 'attack') {
    if (a.target && a.target.type === 'hero' && a.target.side !== side) s += 6 + (a.attacker?.type === 'hero' ? 1.5 : 0);
    else s += 2;
  } else if (a.type === 'play') {
    const c = p.hand?.[a.handIndex]; if (!c) return -99;
    const card = V5_CARDS[c.cardId] || V5_CARDS[(c.cardId || '') + '+'];
    s += 1 + cardFaceDamage(card) * 2;
    if (c.kw?.charge) s += 4 + (c.atk || 0) * 0.5;
    if (a.target && a.target.type === 'hero' && a.target.side !== side) s += 2;
    if (card && cardIsStochastic(card)) s -= 1;
  } else if (a.type === 'heroPower') {
    const hp = V5_CARDS[p.heroPower?.cardId];
    s += 2 + (hp ? cardFaceDamage(hp) * 1.5 : 0);
  } else if (a.type === 'location') s += 1.5;
  else if (a.type === 'trade') s -= 2;
  return s;
}

/**
 * 本回合确定斩杀线搜索（有界 DFS）：返回动作序列（全盘执行后获胜）或 null。
 * 只读取公开局面与己方手牌（合法信息）。默认最多 260 节点 / 深度 4 / 每层分支 10。
 */
export function findLethalLine(state, side = state.active, opts = {}) {
  if (!state || state.winner || state.active !== side) return null;
  const maxDepth = opts.maxDepth ?? 4;
  const maxNodes = opts.maxNodes ?? 260;
  const branch = opts.branch ?? 10;
  let nodes = 0;
  const dfs = (st, depth) => {
    if (st.winner === side) return [];
    if (st.winner || depth <= 0 || nodes >= maxNodes) return null;
    const acts = enumerateActions(st, side, { positions: false }).filter((a) => a.type !== 'end');
    if (!acts.length) return null;
    const scored = acts.map((a) => ({ a, s: lethalActionPriority(st, side, a) })).sort((x, y) => y.s - x.s).slice(0, branch);
    for (const { a } of scored) {
      if (nodes++ >= maxNodes) return null;
      const sim = cloneState(st);
      try { applyAction(sim, side, a, null); } catch (e) { continue; }
      if (sim.winner === side) return [a];
      if (sim.winner || sim.active !== side) continue;
      const rest = dfs(sim, depth - 1);
      if (rest) return [a, ...rest];
    }
    return null;
  };
  return dfs(state, maxDepth);
}

/** 一个动作的随机性等级（0~1）：出牌/技能/地标是否带发现/随机效果 */
export function actionStochasticLevel(state, side, a) {
  if (!a) return 0;
  const p = state.players[side];
  if (a.type === 'play') {
    const c = p.hand?.[a.handIndex]; if (!c) return 0;
    const card = V5_CARDS[c.cardId] || V5_CARDS[(c.cardId || '') + '+'];
    return cardIsStochastic(card) ? 1 : 0;
  }
  if (a.type === 'heroPower') { const c = V5_CARDS[p.heroPower?.cardId]; return c && cardIsStochastic(c) ? 0.7 : 0; }
  if (a.type === 'location') { const c = V5_CARDS[p.location?.cardId]; return c && cardIsStochastic(c) ? 0.8 : 0; }
  return 0;
}

function safeDescribe(state, side, a) {
  try { return describeAction(state, side, a) || ''; } catch (e) { return ''; }
}

/** 按时间预算对当前局面做蒙特卡洛推演，估计 side 的实时胜率 */
export function estimateWinrate(state, side = state.active, opts = {}) {
  if (state.winner === side) return { winrate: 1, samples: 0, static: 1 };
  if (state.winner === 'draw') return { winrate: 0.5, samples: 0, static: 0.5 };
  if (state.winner) return { winrate: 0, samples: 0, static: 0 };
  const budget = opts.budgetMs ?? 180;
  const maxSamples = opts.samples ?? 10;
  const t0 = Date.now();
  const baseSeed = ((state.seed || 1) + state.turn * 7919 + (state.players[side]?.hand?.length || 0) * 31 + (opts.salt || 0) * 9973) >>> 0;
  let sum = 0, n = 0;
  while (n < maxSamples) {
    const r = rolloutState(state, side, (baseSeed + n * 104729) >>> 0, opts);
    sum += r.win; n += 1;
    if (Date.now() - t0 >= budget) break;
  }
  const staticW = staticWinProb(state, side, opts.model);
  const winrate = n >= 1 ? (n >= 3 ? 0.72 * (sum / n) + 0.28 * staticW : (sum / n)) : staticW;
  return { winrate: +clamp(winrate, 0.01, 0.99).toFixed(3), samples: n, static: +(+staticW.toFixed(3)) };
}

/** 最强 AI 的统一配置：AI 代打（玩家侧）与对手专家 AI 使用完全相同的搜索强度 */
export const STRONG_AI_PROFILE = Object.freeze({
  rollouts: 3, candidates: 10, budgetMs: 420, maxTurns: 30, maxSteps: 360,
  searchDepth: 2, searchWidth: 12, desperationThreshold: 0.3,
});

/** 专家决策：本回合斩杀搜索 → 候选动作（含结束回合）→ 训练模型静态胜率 + 连招前瞻 + 信念采样推演（共同随机数）→ 期望胜率最大
 *  v6.5：解释模式 opt.explain=true 返回候选明细；孤注一掷（静态胜率 < 阈值）自动提高推演权重与样本并偏向随机翻盘线。 */
export function expertChooseAction(state, side = state.active, opts = {}) {
  if (state.winner || side !== state.active) return { type: 'end' };
  const explain = !!opts.explain;
  const t0 = Date.now();
  const model = opts.model || W2();
  const baseProb = staticWinProb(state, side, model);
  const desperate = baseProb < (opts.desperationThreshold ?? 0.3);
  let rollouts = Math.max(1, Number(opts.rollouts ?? (desperate ? 3 : 2)));
  // 孤注一掷：落后时至少推演 3 次（即使调用方传了更小的 rollouts）
  if (desperate) rollouts = Math.max(rollouts, 3);
  const maxCand = Math.max(1, Number(opts.candidates ?? (desperate ? 8 : 6)));
  const budgetMs = opts.budgetMs ?? 500;
  let alpha = opts.rolloutWeight ?? (desperate ? 0.85 : 0.5);
  if (desperate) alpha = Math.min(0.95, Math.max(alpha, 0.85));

  const mkExplain = (action, extra = {}) => ({ action, best: action, candidates: extra.candidates || [], baseProb: +baseProb.toFixed(3), desperation: desperate, lethal: !!extra.lethal, alpha: +alpha.toFixed(2), rollouts, elapsedMs: Date.now() - t0, ...extra });

  // 1) 本回合确定斩杀线：优先执行
  if (!opts.noLethalSearch) {
    let lethalLine = null;
    try {
      lethalLine = findLethalLine(state, side, { maxNodes: opts.lethalNodes ?? 180, branch: opts.lethalBranch ?? 10, maxDepth: opts.lethalDepth ?? 4 });
    } catch (e) { lethalLine = null; }
    if (lethalLine && lethalLine.length) {
      const res = lethalLine[0];
      if (explain) return mkExplain(res, { lethal: true, lethalLine, candidates: [{ action: res, text: safeDescribe(state, side, res), stat: 1, rollout: 1, value: 1, lethal: true, stochastic: 0 }] });
      return res;
    }
  }

  const acts = enumerateActions(state, side, { positions: false });
  if (acts.length <= 1) return explain ? mkExplain({ type: 'end' }) : { type: 'end' };
  // 结束回合基线：静态胜率取自「我方回合的当前局面」，推演状态取真正结束回合后的局面
  const endSim = cloneState(state);
  try { applyAction(endSim, side, { type: 'end' }, null); } catch (e) { /* ignore */ }
  const endNode = { a: { type: 'end' }, sim: endSim, stat: baseProb, stoch: 0 };
  const scored = [];
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i];
    if (a.type === 'end') continue;
    const sim = cloneState(state);
    try { applyAction(sim, side, a, null); } catch (e) { continue; }
    if (sim.winner === side) {
      if (explain) return mkExplain(a, { lethal: true });
      return a;
    }
    let stat = staticWinProb(sim, side, model);
    // 连招前瞻（与训练期最强 AI 一致）：本回合还能继续行动时，做 depth-1 的模型搜索
    if ((opts.searchDepth || 0) >= 2 && sim.active === side && !sim.winner) {
      try {
        const lh = searchBestAction(sim, side, model, Math.min(2, (opts.searchDepth || 2) - 1), opts.searchWidth ?? 8, Math.min(50, Math.max(4, Math.floor(budgetMs / 10))));
        if (lh && lh.a && lh.a.type !== 'end' && lh.leaf) {
          const s2 = staticWinProb(lh.leaf, side, model);
          if (s2 > stat) stat = s2;
        }
      } catch (e) { /* 前瞻失败不影响主流程 */ }
    }
    scored.push({ a, sim, stat, stoch: actionStochasticLevel(state, side, a) });
  }
  scored.sort((x, y) => y.stat - x.stat);
  const pool = [endNode, ...scored.slice(0, maxCand)];
  const baseSeed = ((state.seed || 1) * 13 + state.turn * 7919 + (opts.salt || 0) * 104729 + (state.uid || 0) * 31) >>> 0;
  let best = { type: 'end' }, bestVal = -1;
  const candOut = [];
  const decisionDepth = opts.searchDepth ?? 2;
  for (let ci = 0; ci < pool.length; ci++) {
    const node = pool[ci];
    const tCand = Date.now();
    let total = 0, used = 0;
    for (let r = 0; r < rollouts; r++) {
      // 共同随机数（common random numbers）：所有候选在同一个「对手未知卡组后验采样 + 随机种子」世界线下比较，降低评估方差
      const res = rolloutState(node.sim, side, (baseSeed + r * 104729 + 17) >>> 0, opts);
      total += res.win; used += 1;
      if (Date.now() - t0 >= budgetMs) break;
    }
    const rw = used ? total / used : node.stat;
    let val = alpha * rw + (1 - alpha) * node.stat;
    // 孤注一掷：落后时偏向带发现/随机、可能翻盘的高波动路线
    if (desperate && node.stoch) val += (1 - baseProb) * 0.035 * node.stoch;
    const latencyMs = Date.now() - tCand;
    if (explain) candOut.push({
      action: node.a,
      text: safeDescribe(state, side, node.a),
      stat: +node.stat.toFixed(3),
      rollout: +rw.toFixed(3),
      value: +val.toFixed(4),
      stochastic: node.stoch || 0,
      score: +node.stat.toFixed(3),
      winrate: +val.toFixed(4),
      depth: decisionDepth,
      latencyMs,
      taskType: classifyTask(node.a),
    });
    if (val > bestVal + 1e-9) { bestVal = val; best = node.a; }
    if (Date.now() - t0 >= budgetMs && ci >= 1) break;
  }
  if (explain) {
    candOut.sort((x, y) => y.value - x.value);
    return mkExplain(best, { candidates: candOut });
  }
  return best;
}

/** 最强 AI（AI 代打 / 对手专家 AI 共用）：斩杀搜索 + 连招前瞻 + 信念采样推演，强度与训练期最强策略对齐 */
export function strongChooseAction(state, side = state.active, opts = {}) {
  return expertChooseAction(state, side, { ...STRONG_AI_PROFILE, ...opts });
}

/** 动作对象稳定键（用于把评分结果对齐回统一候选结构） */
function actionKey(a) {
  if (!a) return '';
  return JSON.stringify({
    type: a.type, handIndex: a.handIndex, option: a.option, pos: a.pos,
    attacker: a.attacker ? { type: a.attacker.type, uid: a.attacker.uid } : null,
    target: a.target ? { type: a.target.type, uid: a.target.uid, side: a.target.side } : null,
  });
}

/** 任意中间场面的实时最优解分析：返回最优动作 + 中文描述 + 候选明细 + 实时胜率 */
export function analyzeBestMove(state, side = state.active, opts = {}) {
  if (state.winner) {
    const w = state.winner === side ? 1 : state.winner === 'draw' ? 0.5 : 0;
    return { best: null, bestText: '对局结束', candidates: [], chosenAction: null, baseProb: w, winrate: w, staticWinrate: w, lethal: false, desperation: false, elapsedMs: 0 };
  }
  const r = expertChooseAction(state, side, { ...opts, explain: true });
  const best = r.best || r.action || { type: 'end' };
  const wr = estimateWinrate(state, side, { budgetMs: opts.winrateBudgetMs ?? 140, samples: opts.winrateSamples ?? 8, maxTurns: opts.maxTurns, maxSteps: opts.maxSteps, model: opts.model });
  const decisionDepth = opts.searchDepth ?? 2;

  // 统一候选：v74-action-space 枚举全部决策类型，回填 expert 评分/胜率/深度/耗时
  const scoredByKey = new Map((r.candidates || []).map((c) => [actionKey(c.action), c]));
  const rawCands = enumerateDecisionCandidates(state, side, { depth: decisionDepth });
  const candidates = rawCands.map((cand) => {
    const s = scoredByKey.get(actionKey(cand.action));
    if (s) {
      return {
        ...cand,
        text: s.text, stat: s.stat, rollout: s.rollout, value: s.value, stochastic: s.stochastic,
        score: s.score, winrate: s.winrate, depth: cand.depth ?? decisionDepth, latencyMs: s.latencyMs ?? 0,
      };
    }
    // 未进入评分池的合法候选（认输等）：回填当前静态胜率；不可触发候选 winrate 保持 null
    return {
      ...cand,
      text: cand.label,
      score: cand.score,
      value: cand.legal ? wr.winrate : -1,
      winrate: cand.legal ? wr.winrate : null,
      depth: cand.depth ?? decisionDepth,
      latencyMs: 0,
    };
  });
  // 候选按期望价值降序（v6.5 契约：analyzeBestMove.candidates 必须按 value 降序）
  candidates.sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));

  const chosenScored = scoredByKey.get(actionKey(best));
  const chosenValue = chosenScored ? chosenScored.winrate : wr.winrate;
  return {
    best, chosenAction: best,
    chosenValue: +chosenValue.toFixed(4), chosenDepth: decisionDepth, chosenLatencyMs: chosenScored?.latencyMs ?? 0,
    bestText: safeDescribe(state, side, best), candidates,
    baseProb: r.baseProb, winrate: wr.winrate, staticWinrate: wr.static,
    lethal: !!r.lethal, desperation: !!r.desperation, alpha: r.alpha, elapsedMs: r.elapsedMs,
    summary: r.lethal ? '存在本回合斩杀线，直接执行。' : r.desperation ? '局面落后（孤注一掷）：提高推演权重并偏向随机翻盘线。' : '按当前胜率最高的动作执行。',
  };
}

/**
 * 留牌（起手调度）建议：hand 为起手手牌（card 实例或 cardId 字符串）。
 * 结合对手推断流派（opts.belief / opts.opponentArchetype）：对快攻留低费解牌/嘲讽/回血，对控制留引擎/过牌/成长，对 combo 留过牌与 combo 组件。
 */
export function recommendMulligan(hand, opts = {}) {
  const arche = opts.opponentArchetype || opts.belief?.archetype || 'midrange';
  const maxKeep = opts.maxKeep ?? 4;
  const keep = [], replace = [];
  const items = (hand || []).map((h) => {
    const rawId = typeof h === 'string' ? h : (h && h.cardId) || '';
    const upgraded = typeof h === 'object' && !!h?.upgraded;
    const cardId = rawId.replace(/\+$/, '');
    const card = V5_CARDS[upgraded ? cardId + '+' : cardId] || V5_CARDS[cardId];
    return { cardId, upgraded, card };
  }).filter((x) => x.card && x.cardId !== 'coin');
  const scored = items.map((it) => {
    const c = it.card, cost = Number(c.cost) || 0, r = Number(cardRating(it.cardId, it.upgraded)) || 3;
    const txt = String(c.text || '');
    let score = 0, reason = '';
    if (c.quest) { score += 14; reason = '任务必留'; }
    else if (cost <= 1) { score += 7 + (r - 3) * 0.5; reason = '1 费抢先手'; }
    else if (cost === 2) { score += 6 + (r - 3) * 0.5; reason = '2 费节奏'; }
    else if (cost === 3) { score += 3.5 + (r - 3) * 0.4; reason = '3 费可留'; }
    else if (cost === 4) { score += 1.5; reason = '4 费看对局'; }
    else { score -= (cost - 4) * 1.2; reason = '费用过高，换掉找低费'; }
    if (arche === 'aggro') {
      if (/嘲讽|对所有敌方|对所有随从|造成.*伤害|消灭|冻结|吸血|回复|恢复/.test(txt) || (c.kw && (c.kw.taunt || c.kw.lifesteal)) || c.type === 'weapon') { score += 3; reason += '· 对快攻留解/嘲讽'; }
      if (cost >= 4) score -= 2;
    } else if (arche === 'control') {
      if (/抽|发现|获得|召唤|成长|法力水晶|连击|战吼/.test(txt) || cost <= 3) score += 1.0;
      if (cost >= 6) score -= 1.5;
    } else if (arche === 'combo') {
      if (/抽|发现|减费|法术伤害|连击|冲锋/.test(txt) && cost <= 4) { score += 2.5; reason += '· 找 combo 组件'; }
    }
    if (c.rarity === 'legendary' && cost >= 6 && arche !== 'control') score -= 1.5;
    return { ...it, score, reason };
  }).sort((a, b) => b.score - a.score);
  const seen = new Map();
  for (const s of scored) {
    const cap = s.card.rarity === 'legendary' ? 1 : 2;
    const used = seen.get(s.cardId) || 0;
    if (keep.length < maxKeep && s.score > 2.5 && used < cap) {
      keep.push({ cardId: s.cardId, name: s.card.name, cost: Number(s.card.cost) || 0, score: +s.score.toFixed(1), reason: s.reason });
      seen.set(s.cardId, used + 1);
    } else {
      replace.push({ cardId: s.cardId, name: s.card.name, cost: Number(s.card.cost) || 0, score: +s.score.toFixed(1), reason: s.reason });
    }
  }
  const principle = arche === 'aggro' ? '对快攻：留 1~2 费随从、低费解牌/嘲讽/回血，高费全换找前期。'
    : arche === 'control' ? '对控制：留 1~2 费节奏牌与过牌/成长/关键引擎，保留后劲，高费单卡换掉。'
    : arche === 'combo' ? '对 combo：留过牌、减费与 combo 关键组件，抢在对手成型前完成自己的路线。'
    : '通用：留 1~2 费随从/解牌与关键引擎，高费牌换掉找曲线，同名牌最多留 2 张（传说 1 张）。';
  return { opponentArchetype: arche, keep, replace, principle };
}

/** 生成推荐打法（带中文描述与目标） */
export function recommendMove(state, side = state.active, opts = {}) {
  const action = expertChooseAction(state, side, opts);
  let text = '';
  try { text = describeAction(state, side, action); } catch (e) { text = '结束回合'; }
  return { action, text };
}

/** 逐步 AI 代打：在给定状态上执行一个最优动作（并记录事件）；结束时返回 end */
export function expertStep(state, side = state.active, events = null, opts = {}) {
  const a = expertChooseAction(state, side, opts);
  applyAction(state, side, a, events);
  return a;
}

export { describeAction };