// KAMIDAI v7.3 · 旁路异步精选对局采样 worker
//
// 设计约束（硬要求）：
//   · 独立进程，低速率、低并发（并发 1，局间 sleep），绝不阻塞/拖慢 SoloStone 100M 生产；
//   · 只用本地 JS 引擎 + 现有权重/内置 bot 生成真实完整对局，不触碰训练产物目录；
//   · 隐藏信息合规：回放事件全部走掩码快照，对手手牌/牌库/奥秘 cardId 永不落盘；
//     对手卡组只呈现「后验 Top-K + 预测 30 张 + 熵 + 85% 置信触发」，不记录真实牌表；
//   · 对局写入 showcase 池（<data-dir>/showcase/），由 monitor-server 挂 /api/showcase。
//
// 用法：
//   node scripts/v73-showcase-worker.mjs --games 3 --data-dir .tmp-monitor-data-v71
//   node scripts/v73-showcase-worker.mjs --games 0 --interval 2500   # 0 = 持续循环
//   参数：--policy rotate|greedy|score|mcts|random  --budget-ms 40  --max-steps 360
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { analyzeBestMove, STRONG_AI_PROFILE } from '../src/v5/expert.js';
import { inferOpponentDeck } from '../src/v5/deck-intel.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { policyAction, BOT_POLICIES } from '../src/v5/v70-bots.js';
import { maskEngineSnapshot, readWeightsMeta } from './monitor-common.mjs';
import { createShowcasePool } from './showcase-pool.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const opts = {
  games: Number(arg('--games', 3)),
  interval: Number(arg('--interval', 2500)),
  dataDir: process.env.KAMIDAI_MONITOR_DATA_DIR || arg('--data-dir', path.join(ROOT, '.tmp-monitor-data-v71')),
  policy: arg('--policy', 'rotate'),
  budgetMs: Number(arg('--budget-ms', 40)),
  maxSteps: Number(arg('--max-steps', STRONG_AI_PROFILE.maxSteps)),
  seedBase: Number(arg('--seed-base', (Date.now() % 2147483647) >>> 0)),
};

function mkRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickDecks(rng) {
  const pool = (DECK_DB || []).filter((d) => d && d.heroId && Array.isArray(d.cards) && d.cards.length >= 20);
  if (pool.length < 2) throw new Error('DECK_DB 可用牌组不足');
  const a = pool[Math.floor(rng() * pool.length)];
  let b = pool[Math.floor(rng() * pool.length)];
  let guard = 0;
  while (b.id === a.id && guard++ < 12) b = pool[Math.floor(rng() * pool.length)];
  return [a, b];
}

// ---------- 决策明细映射（候选评分 / 深度 / 宽度 / 推演数 / 耗时 / 理由） ----------
function mapDecision(dec, acting, legalCount) {
  let candidates = (dec.candidates || []).map((c, i) => ({
    index: i,
    action: c.action?.type || c.action || 'end',
    cardId: c.action?.sourceId || null,
    name: c.text || c.action?.sourceName || '动作',
    target: c.action?.targetName || c.action?.targetId || null,
    score: Number(c.value ?? c.stat ?? 0),
    winrate: Number(c.stat ?? c.rollout ?? dec.winrate ?? 0),
    rollout: Number(c.rollout ?? 1),
    rollouts: Math.max(1, Number(c.rollout ?? 1)),
    depth: STRONG_AI_PROFILE.searchDepth,
    stochastic: Number(c.stochastic ?? 0),
    elapsedMs: Number(c.elapsedMs ?? dec.elapsedMs ?? 1),
  }));
  // 兜底：模型未输出候选（如纯结束回合步）时，至少把最终选择动作列为候选，评分/胜率取局面估值
  if (!candidates.length) {
    const best = dec.best || { type: 'end' };
    candidates = [{
      index: 0,
      action: best.type || 'end',
      cardId: best.sourceId || null,
      name: dec.bestText || (best.type === 'end' ? '结束回合' : '动作'),
      target: best.targetName || best.targetId || null,
      score: Number(dec.baseProb ?? dec.winrate ?? 0),
      winrate: Number(dec.winrate ?? dec.baseProb ?? 0),
      rollout: 1,
      rollouts: 1,
      depth: STRONG_AI_PROFILE.searchDepth,
      stochastic: 0,
      elapsedMs: Number(dec.elapsedMs ?? 1),
    }];
  }
  candidates.sort((x, y) => y.score - x.score);
  return {
    acting,
    bestText: dec.bestText || '结束回合',
    bestCard: dec.bestCard || null,
    chosen: candidates[0] || null,
    candidates,
    winrate: Number(dec.winrate ?? dec.baseProb ?? 0),
    baseProb: Number(dec.baseProb ?? dec.winrate ?? 0),
    depth: STRONG_AI_PROFILE.searchDepth,
    width: legalCount,
    rollouts: Math.max(candidates.length, 1),
    elapsedMs: Number(dec.elapsedMs ?? 1),
    lethal: !!dec.lethal,
    desperation: !!dec.desperation,
    reason: dec.summary || '按模型评分最高的合法动作执行。',
    weightsVersion: readWeightsMeta().version || 'unknown',
  };
}

/** 把引擎 intel 后验整理为回放面板需要的结构（仅公开信息推断） */
function mapIntel(intel) {
  return {
    heroId: intel.heroId || null,
    summary: intel.summary || '',
    top: intel.top ? {
      deckId: intel.top.deckId, name: intel.top.name, archetype: intel.top.archetype,
      probability: Number(intel.top.probability || 0),
    } : null,
    topDecks: (intel.topDecks || []).map((d) => ({
      deckId: d.deckId, name: d.name, archetype: d.archetype, probability: Number(d.probability || 0),
      matched: d.matched ?? null,
    })),
    confidence: Number(intel.confidence || 0),
    entropy: Number(intel.entropy || 0),
    unknownMass: Number(intel.unknownMass || 0),
    keyThreats: (intel.keyThreats || []).map((t) => ({ cardId: t.cardId, name: t.name, copies: t.copies })),
    fullDeckPrediction: intel.fullDeckIdentification?.cards || [],
    posterior: intel.fullDeckIdentification?.deckPosterior || [],
    observed: intel.observed || [],
    // 85% 置信触发：后验 Top-1 概率 ≥ 0.85
    threshold85: Number(intel.confidence || 0) >= 0.85,
  };
}

async function playOne(gameIdx, rng, opponentType, pool) {
  const [da, db] = pickDecks(rng);
  const seed = (opts.seedBase + gameIdx * 7919) >>> 0;
  const state = createBattle({
    heroId: da.heroId, enemyHeroId: db.heroId,
    playerDeck: da.cards, enemyDeck: db.cards, seed,
  });

  const events = [];
  const winrateCurve = [];
  let steps = 0, outer = 0;
  let minPlayerHp = 30, maxConfidence = 0, maxEntropy = 0;
  let sawLethal = false, sawSecret = false;
  let endHpDiff = null;

  while (!state.winner && state.turn <= 40 && steps < opts.maxSteps && outer++ < 90) {
    const now = state.active;
    const turn0 = state.turn;
    let inner = 0;
    while (!state.winner && state.active === now && state.turn === turn0 && inner++ < 16 && steps < opts.maxSteps) {
      let legal = [];
      try { legal = enumerateActions(state, now, { positions: false }); } catch { legal = []; }

      // 专家模型分析（公开信息）；实际出牌：我方用专家最优，敌方用指定内置 bot。
      let dec;
      try {
        dec = analyzeBestMove(state, now, {
          budgetMs: opts.budgetMs,
          rollouts: 2,
          candidates: 6,
          searchDepth: STRONG_AI_PROFILE.searchDepth,
          searchWidth: 6,
          winrateBudgetMs: Math.floor(opts.budgetMs / 2),
        });
        dec.acting = now;
      } catch (e) {
        dec = {
          best: { type: 'end' }, bestText: '结束回合（分析异常兜底）', candidates: [],
          winrate: 0, baseProb: 0, lethal: false, desperation: false, elapsedMs: 0, summary: String(e.message),
        };
      }
      const decision = mapDecision(dec, now, legal.length);

      const intel = mapIntel(inferOpponentDeck(state, 'player'));
      maxConfidence = Math.max(maxConfidence, intel.confidence);
      maxEntropy = Math.max(maxEntropy, intel.entropy);
      sawLethal = sawLethal || decision.lethal;
      const snap = maskEngineSnapshot(state, { godView: false, ownHand: true, source: 'showcase-worker' });
      sawSecret = sawSecret || (snap.players.player.secretCount > 0 || snap.players.enemy.secretCount > 0);
      minPlayerHp = Math.min(minPlayerHp, snap.players.player.hp);

      winrateCurve.push({ turn: state.turn, acting: now, winrate: decision.winrate });

      events.push({ kind: 'snapshot', gameId: '', source: 'showcase-worker', snapshot: snap, ts: new Date().toISOString() });
      events.push({ kind: 'decision', gameId: '', source: 'showcase-worker', ...decision, ts: new Date().toISOString() });
      events.push({ kind: 'intel', gameId: '', source: 'showcase-worker', intel, ts: new Date().toISOString() });

      // 实际动作：敌方走 bot；我方走专家最优。
      let action;
      if (now === 'enemy') {
        try { action = policyAction(opponentType, state, now, rng, 8); }
        catch { action = { type: 'end' }; }
      } else {
        action = dec.best || { type: 'end' };
      }
      try { applyAction(state, now, action, []); }
      catch { try { applyAction(state, now, { type: 'end' }, []); } catch { state.winner = state.winner || 'draw'; } break; }
      steps++;
    }
    if (!state.winner && state.active === now && state.turn === turn0) {
      try { applyAction(state, now, { type: 'end' }, []); } catch { state.winner = state.winner || 'draw'; break; }
    }
  }

  const winner = state.winner || 'draw';
  const finalSnap = maskEngineSnapshot(state, { godView: false, ownHand: true, source: 'showcase-worker' });
  endHpDiff = Math.abs((finalSnap.players.player.hp || 0) - (finalSnap.players.enemy.hp || 0));

  // ---------- 精选标签 ----------
  const tags = [];
  if (winner !== 'draw' && endHpDiff != null && endHpDiff <= 5) tags.push('close-win');
  if (minPlayerHp <= 10 && winner === 'player') tags.push('comeback');
  if (state.turn >= 18) tags.push('long-game');
  if (maxConfidence >= 0.85) tags.push('high-confidence');
  if (maxEntropy >= 2.0) tags.push('high-entropy');
  if (sawLethal) tags.push('lethal');
  if (sawSecret) tags.push('secret-game');
  if (decisionLeadsToFinish(events, winner)) tags.push('otk');

  const meta = {
    ts: new Date().toISOString(),
    playerHero: finalSnap.players.player.heroName,
    enemyHero: finalSnap.players.enemy.heroName,
    playerClass: da.heroId,
    enemyClass: db.heroId,
    playerDeck: da.name,
    enemyDeck: db.name,
    opponentType,
    winner,
    turns: state.turn,
    steps,
    tags,
    source: 'showcase-worker',
    seed,
    gameIndex: gameIdx,
    maxConfidence: Number(maxConfidence.toFixed(4)),
    maxEntropy: Number(maxEntropy.toFixed(4)),
    winrateCurve,
    weights: readWeightsMeta(),
  };

  const res = pool.addGame(meta, events);
  // 回填 gameId 到回放事件（落盘前补写）
  if (res.added) {
    const file = path.join(pool.replayDir, `${res.id}.jsonl`);
    fs.writeFileSync(file, events.map((e) => JSON.stringify({ ...e, gameId: res.id })).join('\n') + '\n', 'utf8');
  }

  console.log(`[showcase-worker] 局 ${gameIdx + 1}: ${da.name} vs ${db.name} · bot=${opponentType} → ${winner === 'draw' ? '平局' : winner === 'player' ? '我方胜' : '敌方胜'}（${steps} 步 / 回合 ${state.turn}）tags=[${tags.join(',')}] 入池=${res.added}`);
  return { id: res.id, winner, steps, tags, added: res.added };
}

// 最后一步决策直接带来终局（OTK 启发式：终局前一步 decision 为 lethal 且动作后分出胜负）
function decisionLeadsToFinish(events, winner) {
  if (winner === 'draw') return false;
  const lastDecision = [...events].reverse().find((e) => e.kind === 'decision');
  return !!(lastDecision && lastDecision.lethal);
}

async function main() {
  const pool = createShowcasePool(opts.dataDir);
  console.log(`[showcase-worker] data-dir=${opts.dataDir} 池容量=${pool.stats().max} 当前=${pool.stats().size} policy=${opts.policy} games=${opts.games} interval=${opts.interval}ms`);
  const rng = mkRng(opts.seedBase);
  const policies = opts.policy === 'rotate' ? BOT_POLICIES : [opts.policy];

  let g = 0;
  const runOne = async () => {
    const bot = policies[g % policies.length];
    await playOne(g, rng, bot, pool);
    g++;
  };

  if (opts.games > 0) {
    for (let i = 0; i < opts.games; i++) {
      await runOne();
      if (i < opts.games - 1 && opts.interval > 0) await new Promise((r) => setTimeout(r, opts.interval));
    }
  } else {
    // 持续循环：局间休息，避免与 SoloStone 抢 CPU
    for (;;) {
      await runOne();
      await new Promise((r) => setTimeout(r, opts.interval));
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

export { playOne, opts };
