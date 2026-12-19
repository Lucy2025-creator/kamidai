// KAMIDAI v7.0 · 外部陪练策略（JS 纯函数版）
//
// 策略清单：
//   random  — 均匀随机合法动作（确定性 PRNG）
//   greedy  — 复用 expert.js quickPolicyAction（公开信息启发式）
//   score   — 盘面评分 bot：对每个合法动作克隆局面，按公开信息评分选最优（1-ply），
//             权重对齐 SabberStoneCoreAi ScoreAgent（Control/MidRange）与 HsBench BoardEval。
//   mcts    — 简化 MCTS（UCT + 公开启发式 rollout，固定预算）。
//
// 隐藏信息合规：所有策略只读己方手牌 + 双方公开场面（随从/血量/护甲/武器/法力/手牌张数/
// 牌库张数/奥秘数量/地标任务明牌）；绝不枚举对手手牌、牌库内容或奥秘 cardId。
// MCTS rollout 复用 expert.js rolloutState：其隐藏区域按信念先验做采样（determinization），
// 不读取真实对手手牌/牌库。局限：未实现后验分布加权采样与跨局面节点共享；预算与深度受限。

import { enumerateActions, cloneState, applyAction } from './engine.js';
import { quickPolicyAction, rolloutState } from './expert.js';

const otherSide = (side) => (side === 'player' ? 'enemy' : 'player');

function boardAggregate(p) {
  let atk = 0, hp = 0, tauntHp = 0, count = 0;
  for (const u of p.board || []) {
    atk += u.atk || 0;
    hp += u.hp || 0;
    count += 1;
    if (u.kw?.taunt) tauntHp += u.hp || 0;
  }
  return { atk, hp, tauntHp, count };
}

/** 公开信息盘面评分（与 HsBench BoardEval 同量纲；side 为评估视角） */
export function boardScore(state, side) {
  const me = state.players[side];
  const foe = state.players[otherSide(side)];
  const m = boardAggregate(me);
  const f = boardAggregate(foe);
  const ownHp = Math.max(0, me.hp) + (me.armor || 0);
  const foeHp = Math.max(0, foe.hp) + (foe.armor || 0);
  const ownWeapon = me.weapon ? me.weapon.atk * me.weapon.dur : 0;
  const foeWeapon = foe.weapon ? foe.weapon.atk * foe.weapon.dur : 0;

  if (foe.hp < 1) return 1_000_000;
  if (me.hp < 1) return -1_000_000;

  return (
    12 * (m.atk - f.atk) +
    6 * (m.hp - f.hp) +
    50 * (m.count - f.count) +
    25 * (m.tauntHp - f.tauntHp) +
    10 * (ownHp - foeHp) +
    3 * ((me.hand || []).length - (foe.hand || []).length) +
    4 * (ownWeapon - foeWeapon) +
    1.5 * (me.mana || 0)
  );
}

/** 随机动作 */
export function randomBotAction(state, side, rng) {
  let acts = [];
  try { acts = enumerateActions(state, side, { positions: false }); } catch (e) { acts = []; }
  if (!acts.length) return { type: 'end' };
  return acts[Math.floor(rng() * acts.length)];
}

/** 贪心动作（公开信息启发式，与 HsBench greedy 对齐） */
export function greedyBotAction(state, side, rng) {
  try { return quickPolicyAction(state, side, rng); } catch (e) { return { type: 'end' }; }
}

/** 盘面评分 bot：克隆每个候选动作并评分，选最优；end turn 作为基线。 */
export function scoreBotAction(state, side, rng) {
  let acts = [];
  try { acts = enumerateActions(state, side, { positions: false }); } catch (e) { return { type: 'end' }; }
  if (!acts.length) return { type: 'end' };
  const baseline = boardScore(state, side);
  let best = acts.find((a) => a.type === 'end') || acts[0];
  let bestScore = baseline;
  for (const a of acts) {
    if (a.type === 'end') continue;
    let s;
    let cl;
    try { cl = cloneState(state); applyAction(cl, side, a, []); } catch (e) { continue; }
    if (cl.winner === side) s = 1_000_000;
    else if (cl.winner) s = -1_000_000;
    else s = boardScore(cl, side);
    if (s > bestScore) { bestScore = s; best = a; }
  }
  return best;
}

/**
 * 简化 MCTS：根节点动作 UCT 选择 + 公开启发式 rollout。
 * @param state 当前局面（只读公开信息 + 己方手牌）
 * @param side 视角
 * @param budget 根节点 playout 预算（默认 16）
 * @param rng 确定性随机源
 */
export function mctsBotAction(state, side, budget = 16, rng = Math.random) {
  let acts = [];
  try { acts = enumerateActions(state, side, { positions: false }); } catch (e) { return { type: 'end' }; }
  if (acts.length <= 1) return acts[0] || { type: 'end' };

  const children = acts.map((task) => ({ task, n: 0, q: 0 }));
  const ucbCoef = 1.414;

  for (let p = 0; p < budget; p++) {
    let child;
    const untried = children.find((c) => c.n === 0);
    if (untried) child = untried;
    else {
      const parentN = children.reduce((s, c) => s + c.n, 0);
      child = children
        .map((c) => ({ c, ucb: c.q / c.n + ucbCoef * Math.sqrt((2 * Math.log(Math.max(1, parentN))) / c.n) }))
        .sort((x, y) => y.ucb - x.ucb)[0].c;
    }
    let cl;
    try { cl = cloneState(state); applyAction(cl, side, child.task, []); } catch (e) { continue; }
    let reward;
    if (cl.winner === side) reward = 1;
    else if (cl.winner) reward = -1;
    else {
      // 公开信息启发式推演（内部按信念采样隐藏区域，不偷看真实手牌/牌库）
      const roll = rolloutState(cl, side, (p * 2654435761) >>> 0, { maxTurns: 12, determinize: true });
      reward = roll.win === 1 ? 1 : roll.win === 0.5 ? 0 : -1;
    }
    child.n += 1;
    child.q += reward;
  }

  const best = children
    .map((c) => ({ c, mean: c.n > 0 ? c.q / c.n : -Infinity }))
    .sort((x, y) => y.mean - x.mean)[0].c;
  return best.task;
}

/** 策略分发：按名字返回动作函数。 */
export function policyAction(name, state, side, rng, budget = 16) {
  switch (name) {
    case 'random': return randomBotAction(state, side, rng);
    case 'greedy': return greedyBotAction(state, side, rng);
    case 'score': return scoreBotAction(state, side, rng);
    case 'mcts': return mctsBotAction(state, side, budget, rng);
    default: throw new Error(`unknown v70 bot policy: ${name}`);
  }
}

export const BOT_POLICIES = ['random', 'greedy', 'score', 'mcts'];
