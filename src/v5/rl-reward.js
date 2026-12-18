// KAMIDAI v6.7 · AI 模拟训练 1.0：奖励塑形（reward shaping）配置与可复用的奖励/势能函数
// 所有参数集中在 RL_REWARD_CONFIG（同时落盘 training/rl-config.json 供调参与消融），worker 与主进程共用。
// 设计原则：
//  - 主奖励是终局胜负 ±1（胜负是炉石唯一目标）；
//  - 势能项 Φ(s) 用「势能差 γΦ(s') − Φ(s)」的形式进入每次动作奖励（Ng et al. 1999 potential-based shaping，不改变最优策略的不动点）；
//  - 事件项只奖励我们明确想教会 AI 的对局认知：费用打满（费用效率）、斩杀把握（斩杀奖励 / 错斩惩罚）、
//    逆风局对随机性下注（孤注一掷正项）、顺风局乱赌惩罚、起手曲线质量；
//  - 全部基于公开信息（隐藏信息协议不回退）：对手手牌只计张数，对手牌库只计张数。

export const RL_REWARD_CONFIG = {
  version: 'rl-1.0',
  terminal: { win: 1.0, loss: -1.0, draw: 0.0 },
  // 势能项：对 (己方−对方) 的差量加权
  potential: {
    heroHp: 0.012,        // 每点英雄生命差（含护甲折算进 heroHp）
    armor: 0.004,         // 每点护甲差
    board: 0.010,         // 每点场面分差（随从 2×atk + 1.7×hp + 关键词附加值，再除以 12 归一）
    handSize: 0.015,      // 每张手牌差
    deckSize: 0.003,      // 每张牌库差（资源厚度）
    opening: 0.020,       // 起手曲线质量（每张 ≤3 费牌计一点，仅起手快照）
  },
  // 事件项（每动作即时奖励）
  event: {
    manaEfficiency: 0.04, // 出牌时按本次花费占当前法力的比例给分（把法力打满/打顺）
    lethalBonus: 0.30,    // 本动作直接完成斩杀
    missedLethal: -0.40,  // 回合开始时存在明面斩杀（场攻+武器+英雄攻击 ≥ 对方英雄有效生命）却整回合未斩杀
    gamble: 0.05,         // 估值 V < behindV 时打出带随机性的牌（孤注一掷下注）
    riskyAhead: -0.02,    // 估值 V > aheadV 时仍乱赌随机牌
    curve: 0.01,          // 1~3 费小牌在后手/前期打出的节奏补偿（每张）
  },
  gamma: 0.97,            // 势能折扣
  thresholds: { behindV: 0.35, aheadV: 0.65 },
  exploration: { epsilon: 0.10, candidateK: 3, lookaheadProb: 0.14, learnerShare: 0.5 },
  cardIntel: { lambda: 0.15 }, // 卡牌级理解项在价值评估中的权重
};

export function rlPotential(state, side, cfg = RL_REWARD_CONFIG) {
  const me = state.players[side], foe = state.players[side === 'player' ? 'enemy' : 'player'];
  if (!me || !foe) return 0;
  let mb = 0, fb = 0;
  for (const u of me.board || []) mb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0);
  for (const u of foe.board || []) fb += (u.atk || 0) * 2 + (u.hp || 0) * 1.7 + (u.kw?.taunt ? 0.8 : 0) + (u.kw?.divineShield ? 1.2 : 0);
  const mh = Math.max(0, me.hp || 0) + (me.armor || 0), fh = Math.max(0, foe.hp || 0) + (foe.armor || 0);
  const mA = me.armor || 0, fA = foe.armor || 0;
  const p = cfg.potential;
  return (
    p.heroHp * (mh - fh) +
    p.armor * (mA - fA) +
    p.board * ((mb - fb) / 12) +
    p.handSize * ((me.hand?.length || 0) - (foe.hand?.length || 0)) +
    p.deckSize * ((me.deck?.length || 0) - (foe.deck?.length || 0))
  );
}

// 起手曲线质量（开局快照，一次性计入势能常数；不随风变化）
export function rlOpeningQuality(state, side, cfg = RL_REWARD_CONFIG) {
  const me = state.players[side];
  let q = 0;
  for (const c of me?.hand || []) {
    if (!c || c.cardId === 'coin') continue;
    const cost = c.cost != null ? c.cost : 5;
    if (cost <= 3) q += 1;
    else if (cost >= 6) q -= 0.25; // 起手卡高费亏节奏
  }
  return cfg.potential.opening * Math.min(4, q);
}

// 明面斩杀可用性（公开信息：己方场攻 + 武器/英雄攻击 vs 对方英雄有效生命）
export function rlLethalAvailable(state, side) {
  const me = state.players[side], foe = state.players[side === 'player' ? 'enemy' : 'player'];
  let atk = 0;
  for (const u of me.board || []) { if ((u.atk || 0) > 0 && !u.frozen && !u.cantAttack && (u.attacksLeft == null || u.attacksLeft > 0)) atk += u.atk || 0; }
  if (me.weapon && (me.weapon.dur || 0) > 0) atk += me.weapon.atk || 0;
  if (me.heroAtk && me.attacksLeft !== 0) atk += me.heroAtk;
  return atk >= Math.max(0, foe.hp || 0) + (foe.armor || 0);
}

export function rlTerminalReward(winner, side, cfg = RL_REWARD_CONFIG) {
  const t = cfg.terminal;
  if (winner === side) return t.win;
  if (!winner || winner === 'draw') return t.draw;
  return t.loss;
}

export function rlSigmoid(z) { return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)); }

export function rlValue(vModel, state, side, cardIntel = null, cfg = RL_REWARD_CONFIG) {
  const f = state.__rlFeat || null;
  let z = Number(vModel.bias) || 0;
  const w = vModel.w || [];
  if (f) { for (let i = 0; i < f.length && i < w.length; i++) z += (Number(w[i]) || 0) * f[i]; }
  let v = rlSigmoid(z);
  if (cardIntel && cfg.cardIntel && cfg.cardIntel.lambda) {
    // 卡牌级理解项：己方手牌/场面已理解牌的价值分 − 对手明面牌（只看公开的场上随从）
    let edge = 0;
    const me = state.players[side], foe = state.players[side === 'player' ? 'enemy' : 'player'];
    for (const c of me?.hand || []) { const s = cardIntel[c?.cardId]; if (s) edge += s; }
    for (const u of me?.board || []) { const s = cardIntel[u?.cardId]; if (s) edge += s; }
    for (const u of foe?.board || []) { const s = cardIntel[u?.cardId]; if (s) edge -= s; }
    v = Math.max(0.001, Math.min(0.999, v + cfg.cardIntel.lambda * 0.05 * Math.tanh(edge / 6)));
  }
  return v;
}