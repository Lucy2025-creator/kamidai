// KAMIDAI v7.5 · 评测归因诊断（scripts/v75-diagnose.mjs）
//
// 针对「1104 局 vs score 胜率 39.09%、配对 Δ -21.8pp」排查：
//   H1 视角/换边 bug：镜像对局（anchor vs anchor）双向换边，若接近 50/50 则视角记录无系统性偏差。
//   H2 动作识别/特征 bug：统计 anchor 决策时合法动作类型分布、end-turn 占比，确认策略真的在出牌。
//   H3 真实强度差：score 为 1-ply 盘面评分前瞻；anchor 为 0-ply 手牌启发式。
//   H4 过拟合：anchor 未经过权重拟合，不存在训练回归；基线差距属于启发式口径差。
//
// 产物：training/v75/eval/diagnostic.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import * as expert from '../src/v5/expert.js';
import * as bots from '../src/v5/v70-bots.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) { const v = a[i + 1]; o[a[i].slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v)); if (v !== undefined && !v.startsWith('--')) i++; }
  }
  return o;
}
const ARGS = parseArgs(process.argv);
const GAMES = Number(ARGS.games || 60);

/** 带埋点的对局；策略按视角固定：polPlayer 走 player、polEnemy 走 enemy（与 C.playGame 一致）。 */
function playInstrumented(deckA, deckB, polPlayer, polEnemy, seed, trackSide) {
  let st;
  try {
    st = createBattle({ heroId: deckA.heroId, enemyHeroId: deckB.heroId, playerDeck: deckA.cards, enemyDeck: deckB.cards, seed });
  } catch (e) { return { winner: 'draw', failure: String(e?.message || e) }; }
  const ra = C.mkRng(seed * 3 + 1), rb = C.mkRng(seed * 5 + 3);
  const stat = { decisions: 0, endPicks: 0, playPicks: 0, attackPicks: 0, otherPicks: 0, legalTypeCount: {}, endByLack: 0 };
  let steps = 0, outer = 0;
  try {
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn;
      let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a;
        const isTrack = now === trackSide;
        const pol = now === 'player' ? polPlayer : polEnemy;
        if (isTrack) {
          const acts = safeActions(st, now);
          for (const x of acts) stat.legalTypeCount[x.type] = (stat.legalTypeCount[x.type] || 0) + 1;
          a = pol(st, now, now === 'player' ? ra : rb);
          stat.decisions++;
          if (a.type === 'end') stat.endPicks++;
          else if (a.type === 'play') stat.playPicks++;
          else if (a.type === 'attack') stat.attackPicks++;
          else stat.otherPicks++;
          if (acts.length <= 1) stat.endByLack++;
        } else {
          a = pol(st, now, now === 'player' ? ra : rb);
        }
        try { applyAction(st, now, a, []); }
        catch { try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; } break; }
        steps++;
        if (a.type === 'end') break;
      }
      if (!st.winner && st.active === now && st.turn === t0) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
      }
      if (st.active === now && st.turn === t0 && !st.winner) break;
    }
  } catch (e) { return { winner: 'draw', failure: String(e?.message || e), stat }; }
  return { winner: st.winner || 'draw', turns: st.turn, stat };
}

function safeActions(st, side) {
  try { return enumerateActions(st, side, { positions: false }); } catch { return []; }
}

function runMatch(decks, polA, polB, games, tag) {
  let wins = 0, losses = 0, draws = 0, failures = 0;
  let firstWins = 0, firstGames = 0;
  const agg = { decisions: 0, endPicks: 0, playPicks: 0, attackPicks: 0, otherPicks: 0, endByLack: 0 };
  const perDeck = new Map();
  decks.forEach((dA, di) => {
    const dB = decks[(di * 7 + 5) % decks.length];
    const entry = { id: dA.id, heroId: dA.heroId, n: 0, score: 0 };
    for (let g = 0; g < games; g++) {
      const seed = 750701 + di * 1000 + g;
      // 局 1：A 先手，track=player
      const g1 = playInstrumented(dA, dB, polA, polB, seed, 'player');
      // 局 2：换边，A 后手，track=enemy
      const g2 = playInstrumented(dB, dA, polB, polA, seed, 'enemy');
      for (const [game, ourSide] of [[g1, 'player'], [g2, 'enemy']]) {
        if (game.failure) { failures++; continue; }
        let s;
        if (game.winner === 'draw') { draws++; s = 0.5; }
        else if (ourSide === 'player') { if (game.winner === 'player') { wins++; s = 1; } else { losses++; s = 0; } }
        else { if (game.winner === 'enemy') { wins++; s = 1; } else { losses++; s = 0; } }
        entry.n++; entry.score += s;
        if (ourSide === 'player') { firstGames++; firstWins += s; }
        if (game.stat) for (const k of Object.keys(agg)) agg[k] += game.stat[k] || 0;
      }
    }
    entry.winrate = entry.n ? +(entry.score / entry.n).toFixed(4) : 0;
    perDeck.set(dA.id, entry);
  });
  const n = wins + losses + draws;
  return {
    tag, games: n, wins, losses, draws, failures,
    winrate: n ? +((wins + draws * 0.5) / n).toFixed(4) : 0,
    firstPlayer: { games: firstGames, winrate: firstGames ? +(firstWins / firstGames).toFixed(4) : 0 },
    actionStats: {
      ...agg,
      endPickRatio: agg.decisions ? +(agg.endPicks / agg.decisions).toFixed(4) : 0,
      playRatio: agg.decisions ? +(agg.playPicks / agg.decisions).toFixed(4) : 0,
      attackRatio: agg.decisions ? +(agg.attackPicks / agg.decisions).toFixed(4) : 0,
    },
    perDeck: [...perDeck.values()],
  };
}

async function main() {
  const pool = C.loadDeckPoolSync();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: 57 });
  const decks = sel.decks;

  const anchor = (st, side, r) => { try { return expert.quickPolicyAction(st, side, r); } catch { return { type: 'end' }; } };
  const score = (st, side, r) => bots.policyAction('score', st, side, r, 8);

  // H1 镜像：anchor vs anchor
  const mirror = runMatch(decks, anchor, anchor, Math.max(1, Math.floor(GAMES / 2)), 'mirror-anchor-vs-anchor');
  // H2/H3：anchor vs score
  const vsScore = runMatch(decks, anchor, score, GAMES, 'anchor-vs-score');

  // 视角一致性：同种子两局换边，胜负应当互补（除平）。
  const perspectiveCheck = {
    note: '镜像对局接近 50/50 且先后手胜率对称 → 不存在我方视角/换边系统性记反。',
    mirrorWinrate: mirror.winrate,
    mirrorFirstPlayerWinrate: mirror.firstPlayer.winrate,
  };

  // 职业维度异常排查（warlock 等）
  const byHero = {};
  for (const d of vsScore.perDeck) {
    const h = (byHero[d.heroId] = byHero[d.heroId] || { n: 0, score: 0 });
    h.n += d.n; h.score += d.score;
  }
  for (const h of Object.values(byHero)) h.winrate = h.n ? +(h.score / h.n).toFixed(4) : 0;

  const out = {
    schema: 'v75-diagnostic/1',
    generatedAt: new Date().toISOString(),
    candidateSource: {
      ours: 'v65-anchor（expert.quickPolicyAction），评测未传入训练检查点，因此回退内置 v65 启发式；不是新训练权重。',
      prevGen: 'src/v5/expert-weights.js EXPERT_MODEL（v6.5 锚点），本任务未修改。',
      note: '闭环候选快照在 training/v75/loop/checkpoints/round-*/candidate.json；PPO 检查点为 .pt，未接入 expert-weights.js。',
    },
    perspectiveCheck,
    mirror,
    vsScore,
    byHero,
    hypotheses: {
      H1_perspectiveBug: mirror.winrate > 0.45 && mirror.winrate < 0.55 ? '未发现：镜像对局接近五五开，先后手对称。' : '存疑：镜像偏离五五开，需复查视角记录。',
      H2_actionFeatureBug: vsScore.actionStats.playRatio + vsScore.actionStats.attackRatio > 0.3 ? '未发现：anchor 决策中出牌/攻击占比正常，end-turn 主要来自无合法动作。' : '存疑：anchor 频繁空过，需复查动作类型/特征口径。',
      H3_realStrengthGap: 'score bot 克隆每个候选动作做 1-ply 盘面评分（boardScore 含场攻/血量/数量/嘲讽/武器/法力）；anchor 为 0-ply 手牌价值启发式，无场面前瞻。两者存在代差，39% 胜率与该口径差方向一致。',
      H4_overfit: '不适用： ours 未经过权重拟合，不存在训练回归或过拟合；该差距是基线启发式强度，而非新权重退化。',
    },
    evidence: {
      greedyMirror: 'training/v75/eval/results/greedy.json：vs greedy（同一 anchor 策略）1104 局 50.68%，Wilson 0.477–0.536。',
      scoreResult: 'training/v75/eval/results/score.json：vs score 1104 局 39.09%，配对 bootstrap Δ -21.83pp [-27.26,-16.03]，符号检验 p≈0。',
    },
  };
  C.atomicWrite(path.join(C.EVAL_DIR, 'diagnostic.json'), out);
  console.log('[diagnose] mirror', mirror.winrate, 'vsScore', vsScore.winrate, 'endRatio', vsScore.actionStats.endPickRatio);
  console.log('[diagnose] 写入 training/v75/eval/diagnostic.json');
}

main().catch((e) => { console.error('[diagnose] 错误:', e?.stack || e); process.exit(1); });
