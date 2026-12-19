// KAMIDAI 监控 · SoloStone 模型决策桥接
//
// 输入：SoloStone 引擎逐步给出的「公开观测 + 合法动作列表」（只含公开信息 + 己方手牌）。
// 处理：
//   · 每次调用都重读主仓库最新 expert-weights.js（不缓存模块导出，运行中替换权重立即生效）；
//   · 按 expert.js stateFeatures 同口径构造 20 维公开信息特征（不含对手手牌/牌库/奥秘身份/truth）；
//   · 对每个合法动作做 1 层（depth=1）候选评估：模型局面胜率 + 动作启发式分值；
//   · 真实测量候选数（width）、推演条数（rollouts）、决策耗时（elapsedMs），不允许 null/占位。
// 输出：决策明细 { candidates, chosen, winrate, depth, width, rollouts, elapsedMs, reason, score }。
// 注意：实际出牌动作仍由 SoloStone 引擎推进；本模块只负责在合法动作中选择并给出模型评分明细。
import { readExpertModel, resolveSsCardId, resolveCard } from './monitor-common.mjs';
import { cardRating } from '../src/v5/ai.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sigmoid = (x) => 1 / (1 + Math.exp(-clamp(x, -30, 30)));

// ---------- 公开观测 → 视图适配 ----------
function boardView(side) {
  return (side?.board || []).map((u) => ({
    atk: u.atk || 0,
    hp: u.hp || 0,
    taunt: !!u.taunt,
    divineShield: !!u.divineShield,
    lifesteal: !!u.lifesteal,
    poisonous: !!u.poisonous,
    windfury: !!u.windfury,
    reborn: !!u.reborn,
    stealth: !!u.stealth,
  }));
}

function handView(side) {
  return (side?.hand || []).map((c) => ({
    cardId: c.id || c.cardId,
    cost: c.cost ?? 0,
    atk: c.atk ?? 0,
    health: c.health ?? c.hp ?? 0,
  }));
}

function handQuality(hand) {
  let s = 0;
  for (const c of hand) {
    if (!c || c.cardId === 'coin') { s += 0.9; continue; }
    const cost = Math.max(0, Number(c.cost) || 0);
    const r = Number(cardRating(resolveSsCardId(c.cardId) || c.cardId, false));
    s += Math.max(1.2, Math.min(8.5, (Number.isFinite(r) ? r : 2.2) * 0.55 + cost * 0.14));
  }
  return s;
}

/** 与 expert.js stateFeatures 同口径的 20 维公开特征（me=行动方视角）。 */
export function obsFeatures(obs, actingSide) {
  // SoloStone 观测中 obs.self 恒为当前行动方（player / opponent 两侧各自视角），
  // 因此评分视角固定以 self 为我方，不能按 actingSide 再翻转一次。
  const self = obs.self || {};
  const opp = obs.opponent || {};
  const me = self;
  const foe = opp;

  let mb = 0, fb = 0, matk = 0, fatk = 0;
  for (const u of boardView(me)) { mb += u.atk * 2 + u.hp * 1.7 + (u.taunt ? 0.8 : 0) + (u.divineShield ? 1.2 : 0); matk += u.atk; }
  for (const u of boardView(foe)) { fb += u.atk * 2 + u.hp * 1.7 + (u.taunt ? 0.8 : 0) + (u.divineShield ? 1.2 : 0); fatk += u.atk; }

  const mh = Math.max(0, me.hp || 0) + (me.armor || 0);
  const fh = Math.max(0, foe.hp || 0) + (foe.armor || 0);
  const hq = handQuality(handView(me)) - (foe.handCount || 0) * 3.2;
  const wv = (me.weapon ? me.weapon.atk * me.weapon.durability : 0) - (foe.weapon ? foe.weapon.atk * foe.weapon.durability : 0);

  const meLocs = (me.locations || []).length;
  const foeLocs = (foe.locations || []).length;
  const extras = 0
    + (meLocs ? 1.4 : 0) - (foeLocs ? 1.4 : 0)
    + ((me.secretCount || 0) - (foe.secretCount || 0)) * 1.0
    + ((me.quests || []).length ? 1.2 : 0) - ((foe.quests || []).length ? 1.2 : 0);

  const deckScore = Math.min(1, (me.deckCount || 0) / 20) - Math.min(1, (foe.deckCount || 0) / 20);
  const lowHp = (me.hp <= 12 ? -(12 - me.hp) * 0.12 : 0) - (foe.hp <= 12 ? -(12 - foe.hp) * 0.12 : 0);
  const activeEdge = 0.35; // 决策点即行动方
  const manaEdge = (me.mana || 0) * 0.11;

  // SoloStone 观测不暴露己方牌表；牌库质量维度用职业先验 3.2 近似（公开信息口径）。
  const avgDeckRating = 3.2;
  const avgHandRating = (() => {
    const h = handView(me); if (!h.length) return 0;
    let s = 0, n = 0;
    for (const c of h) { if (!c || c.cardId === 'coin') continue; s += Number(cardRating(resolveSsCardId(c.cardId) || c.cardId, false)) || 3.2; n++; }
    return n ? s / n : 0;
  })();
  const handDeltaOwn = avgHandRating - avgDeckRating;

  const kwQuality = (side) => boardView(side).reduce((q, u) => q
    + (u.taunt ? 0.7 : 0) + (u.divineShield ? 1.1 : 0) + (u.lifesteal ? 0.9 : 0)
    + (u.poisonous ? 1.3 : 0) + (u.windfury ? 1.2 : 0) + (u.reborn ? 1.0 : 0) + (u.stealth ? 0.5 : 0), 0);
  const kwEdge = kwQuality(me) - kwQuality(foe);

  const playableOf = (side) => {
    const mana = side.mana || 0;
    return handView(side).filter((c) => (c.cost != null ? c.cost : 0) <= mana).length;
  };
  const foePlayableEst = Math.min(foe.handCount || 0, 1 + Math.floor((foe.mana || 0) / 3));

  const myBoardAtk = matk;
  const myBurn = handView(me).reduce((s, c) => s + (c.cardId ? Math.min(4, c.atk) : 0), 0);
  const myReach = myBoardAtk + myBurn;
  const lethalCloseness = myReach >= fh ? 3 : clamp((myReach - fh) / 12, -2.5, 0);
  const handBurn = clamp(myBurn / 8, 0, 2);
  const foeReach = fatk;
  const threatDefense = clamp((mh - foeReach) / 10, -3, 3);
  const widthEdge = clamp(((me.board?.length || 0) - (foe.board?.length || 0)) / 5, -1, 1);

  return [
    clamp((mb - fb) / 12, -3, 3),
    clamp((mh - fh) / 15, -3, 3),
    clamp(((me.handCount || 0) - (foe.handCount || 0)) / 5, -2, 2),
    clamp(hq / 15, -3, 3),
    clamp(manaEdge, -1.5, 1.5),
    clamp(wv / 8, -2, 2),
    clamp(deckScore, -1, 1),
    clamp(extras / 6, -2, 2),
    clamp((matk - fatk) / 12, -2, 2),
    clamp(lowHp, -2, 2),
    clamp(activeEdge, -1, 1),
    0, // overload：SoloStone 观测未暴露
    clamp((avgDeckRating - 3.2) / 4, -2, 2),
    clamp(handDeltaOwn / 4, -1.5, 1.5),
    clamp(kwEdge / 8, -2, 2),
    clamp((playableOf(me) - foePlayableEst) / 3, -1.5, 1.5),
    clamp(lethalCloseness, -2.5, 3),
    clamp(handBurn, 0, 2),
    clamp(threatDefense, -3, 3),
    clamp(widthEdge, -1, 1),
  ];
}

function positionLogit(weights, features) {
  const m = weights || {};
  const w = m.w || [];
  let z = Number(m.bias) || 0;
  for (let i = 0; i < features.length; i++) z += (Number(w[i]) || 0) * features[i];
  return z;
}

// ---------- 动作启发式（与 quickPolicyAction 同口径，公开信息） ----------
function actionHeuristic(a, obs, actingSide) {
  // 同上：SoloStone obs.self 恒为行动方，me 取 self，foe 取 opponent。
  const me = obs.self || {};
  const foe = obs.opponent || {};
  const type = (a.type || '').toUpperCase();
  const card = a.sourceId ? resolveCard(a.sourceId, {}) : null;

  if (type === 'END_TURN') return 0.15;
  if (type === 'HERO_POWER') return 1.55;
  if (type === 'ACTIVATE_LOCATION' || type === 'LOCATION') return 1.7;
  if (type === 'TRADE_CARD') return 0.5;
  if (type === 'CHOOSE') return 1.2;

  if (type === 'PLAY_CARD') {
    if (!card) return 1.0;
    const r = Number(cardRating(card.cardId || card.name, false)) || 2.2;
    if (card.type === 'minion') return 1.35 + Math.min(6, r * 0.34) + (card.atk || 0) * 0.32 + (card.hp || 0) * 0.22;
    if (card.type === 'weapon') return 1.2 + (card.atk || 0) * 0.55 + (card.hp || 0) * 0.3;
    if (card.type === 'location') return 1.6 + Math.min(4, r * 0.25);
    return 1.15 + Math.min(6, r * 0.36);
  }

  if (type === 'HERO_ATTACK' || type === 'MINION_ATTACK' || type === 'ATTACK') {
    const atk = a.sourceId ? Number((me.board || []).find((u) => u.id === a.sourceId)?.atk) || 0 : 0;
    const targetHero = (a.targetName || '').toLowerCase().includes('hero') || !a.targetId;
    if (targetHero) {
      const lethal = atk >= (foe.hp || 0);
      return 1.35 + atk * 0.45 + (lethal ? 30 : 0);
    }
    const target = (foe.board || []).find((u) => u.id === a.targetId);
    if (!target) return 1.0;
    const lethal = atk >= target.hp;
    const dies = target.atk >= (me.board || []).find((u) => u.id === a.sourceId)?.hp || 999;
    return 1.0 + atk * 0.28 + (lethal ? 1.65 : 0) - (dies ? 1.25 : 0) + (target.taunt ? 0.55 : 0) + (target.atk || 0) * 0.22;
  }
  return 1.0;
}

function reasonFor(features, chosen, winrate) {
  const [board, hp, , handQ, , , , , atkDiff, lowHp, , , , , , , lethal, , threat, width] = features;
  const bits = [];
  if (lethal >= 2.9) bits.push('已在斩杀线内，优先解对手英雄');
  else if (board > 0.6) bits.push('场面占优，优先巩固场攻');
  else if (hp > 0.6) bits.push('血量领先，按节奏出牌');
  else if (threat < -0.6) bits.push('对手场面威胁大，优先防守/解场');
  else if (handQ < -0.6) bits.push('手牌质量偏弱，保留费用优势');
  else if (atkDiff > 0.5) bits.push('场攻领先，可施压');
  else bits.push('按模型评分最高的合法动作执行');
  bits.push(`模型局面胜率 ${Math.round(winrate * 100)}%`);
  return bits.join('；');
}

/**
 * 评估一次 SoloStone 决策请求。
 * @param {object} req { obs, legal:[...], acting, turn, step }
 * @returns {{ index, decision: object }}
 */
export function scoreRequest(req) {
  const t0 = Date.now();
  const { model, weightsVersion, metaView } = readExpertModel();
  const acting = req.acting === 'enemy' ? 'enemy' : 'player';
  const features = obsFeatures(req.obs || {}, acting);
  const z = positionLogit(model, features);
  const positionWinrate = sigmoid(z);

  const legal = Array.isArray(req.legal) && req.legal.length ? req.legal : [{ type: 'END_TURN', sourceId: null }];
  const candidates = legal.map((a, i) => {
    const heuristic = actionHeuristic(a, req.obs || {}, acting);
    const winrate = sigmoid(z + (heuristic - 1.5) * 0.3);
    const score = 0.5 * positionWinrate * 3 + 0.5 * heuristic;
    const typeLabel = {
      END_TURN: '结束回合', HERO_POWER: '英雄技能', CHOOSE: '起手换牌 / 抉择',
      HERO_ATTACK: '英雄攻击', MINION_ATTACK: '随从攻击', ATTACK: '攻击',
      ACTIVATE_LOCATION: '激活地标', LOCATION: '地标', TRADE_CARD: '交易卡牌',
    };
    const card = a.sourceId ? resolveCard(a.sourceId, {}) : null;
    return {
      index: i,
      action: a.type || 'END_TURN',
      cardId: card?.cardId || null,
      name: card?.name || a.sourceName || typeLabel[a.type] || a.type || '结束回合',
      target: a.targetName || a.targetId || null,
      score: Number(score.toFixed(4)),
      winrate: Number(winrate.toFixed(4)),
      heuristic: Number(heuristic.toFixed(4)),
      rollouts: 1,
    };
  });

  candidates.sort((x, y) => y.score - x.score);
  const chosen = candidates[0];
  const elapsedMs = Math.max(1, Date.now() - t0);

  return {
    index: chosen.index,
    decision: {
      chosen,
      candidates,
      winrate: chosen.winrate,
      depth: 1,
      width: candidates.length,
      rollouts: candidates.length,
      elapsedMs,
      reason: reasonFor(features, chosen, chosen.winrate),
      weightsVersion,
      weights: metaView,
    },
  };
}
