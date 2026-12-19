// KAMIDAI 监控演示 / 采集脚本：用真实引擎 + 最强 AI（strong / expertChooseAction）实跑对局，
// 逐步把公开快照 / 候选评分 / 卡组推断后验 / 指标推送到 monitor-server。
//
// 默认关闭网络推送（不影响现有测试与性能）；启用方式：
//   1) 环境变量 KAMIDAI_MONITOR=1 （可选 KAMIDAI_MONITOR_URL=http://127.0.0.1:5190）
//   2) 命令行 --monitor
//
// 用法：
//   node scripts/monitor-play.mjs [--games 1] [--seed 4242] [--delay 80] [--budget 420] [--monitor]
import { createBattle, applyAction } from '../src/v5/engine.js';
import { analyzeBestMove, STRONG_AI_PROFILE } from '../src/v5/expert.js';
import { inferOpponentDeck } from '../src/v5/deck-intel.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { maskEngineSnapshot, readWeightsMeta } from './monitor-common.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPLAY_DIR = path.join(ROOT, 'monitor-data', 'replays');
fs.mkdirSync(REPLAY_DIR, { recursive: true });

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const opts = {
  games: Number(arg('--games', 1)),
  seed: Number(arg('--seed', 4242)),
  delay: Number(arg('--delay', 80)),
  budget: Number(arg('--budget', STRONG_AI_PROFILE.budgetMs)),
  monitor: process.env.KAMIDAI_MONITOR === '1' || process.argv.includes('--monitor'),
  url: process.env.KAMIDAI_MONITOR_URL || 'http://127.0.0.1:5190',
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

// ---------- 事件上报 ----------
async function postEvent(ev) {
  if (!opts.monitor) return { ok: false, skipped: true };
  try {
    const res = await fetch(`${opts.url}/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ev),
    });
    if (!res.ok) throw new Error(`ingest ${res.status}`);
    return { ok: true };
  } catch (e) {
    console.warn(`[monitor-play] 推送失败（将本地落盘）：${e.message}`);
    return { ok: false, error: e.message };
  }
}

function decisionView(dec) {
  return {
    acting: dec.acting || null,
    bestText: dec.bestText,
    bestCard: dec.bestCard || null,
    candidates: (dec.candidates || []).map((c) => ({
      text: c.text,
      value: c.value,
      stat: c.stat,
      rollout: c.rollout,
      stochastic: c.stochastic,
      depth: dec.rollouts ?? null,
    })),
    depth: dec.rollouts ?? null,
    elapsedMs: dec.elapsedMs ?? null,
    winrate: dec.winrate ?? null,
    lethal: !!dec.lethal,
    desperation: !!dec.desperation,
    reason: dec.summary || '',
  };
}

async function playOne(gameIdx, rng) {
  const [da, db] = pickDecks(rng);
  const gameId = `g-${opts.seed}-${gameIdx}-${Date.now().toString(36)}`;
  const st = createBattle({
    heroId: da.heroId, enemyHeroId: db.heroId,
    playerDeck: da.cards, enemyDeck: db.cards,
    seed: (opts.seed + gameIdx * 7919) >>> 0,
  });

  const localEvents = [];
  const t0 = Date.now();
  let steps = 0, outer = 0, winner = st.winner;

  const push = async (ev) => {
    localEvents.push(ev);
    await postEvent(ev);
  };

  while (!st.winner && st.turn <= 40 && steps < 520 && outer++ < 90) {
    const now = st.active;
    const t0Turn = st.turn;
    let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0Turn && inner++ < 16 && steps < 520) {
      let dec;
      try {
        dec = analyzeBestMove(st, now, {
          budgetMs: opts.budget,
          rollouts: STRONG_AI_PROFILE.rollouts,
          candidates: STRONG_AI_PROFILE.candidates,
          searchDepth: STRONG_AI_PROFILE.searchDepth,
          searchWidth: STRONG_AI_PROFILE.searchWidth,
          winrateBudgetMs: Math.floor(opts.budget / 3),
        });
        dec.acting = now;
      } catch (e) {
        dec = {
          best: { type: 'end' }, bestText: '结束回合（分析异常兜底）', candidates: [],
          winrate: 0, staticWinrate: 0, baseProb: 0, lethal: false, desperation: false,
          alpha: 0, elapsedMs: 0, summary: String(e.message), acting: now,
        };
      }

      const intel = inferOpponentDeck(st, 'player');
      const snapshot = maskEngineSnapshot(st, { godView: false, source: 'kamidai-engine' });

      await push({ kind: 'snapshot', gameId, source: 'kamidai-engine', snapshot, ts: new Date().toISOString() });
      await push({ kind: 'decision', gameId, source: 'kamidai-engine', ...decisionView(dec), ts: new Date().toISOString() });
      await push({ kind: 'intel', gameId, source: 'kamidai-engine', intel, ts: new Date().toISOString() });

      const action = dec.best || { type: 'end' };
      try {
        applyAction(st, now, action, []);
      } catch (e) {
        try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; }
        break;
      }
      steps++;
      if (opts.delay > 0) await new Promise((r) => setTimeout(r, opts.delay));
    }
    if (!st.winner && st.active === now && st.turn === t0Turn) {
      try { applyAction(st, now, { type: 'end' }, []); } catch { st.winner = st.winner || 'draw'; break; }
    }
  }

  winner = st.winner || 'draw';
  await push({
    kind: 'gameend', gameId, source: 'kamidai-engine', winner, turn: st.turn, steps,
    playerHero: st.players.player.heroName, enemyHero: st.players.enemy.heroName,
    metrics: {
      source: 'kamidai-engine', games: gameIdx + 1, samples: steps, iterations: 1,
      gamesPerSec: steps / Math.max(0.1, (Date.now() - t0) / 1000),
      weights: readWeightsMeta(),
    },
    ts: new Date().toISOString(),
  });

  // 本地镜像（服务端不可用时仍可从 monitor-data/replays 读取回放；事件已按公开信息掩码）
  const file = path.join(REPLAY_DIR, `${gameId}.jsonl`);
  fs.writeFileSync(file, localEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

  console.log(`[monitor-play] 对局 ${gameIdx + 1}: ${da.name} vs ${db.name} → ${winner === 'draw' ? '平局' : winner === 'player' ? '我方胜' : '敌方胜'}（${steps} 步 / 回合 ${st.turn}）`);
  return { gameId, winner, steps, file, player: da.name, enemy: db.name };
}

async function main() {
  console.log(`[monitor-play] monitor=${opts.monitor} url=${opts.url} games=${opts.games} seed=${opts.seed}`);
  const rng = mkRng(opts.seed);
  const results = [];
  for (let g = 0; g < opts.games; g++) {
    results.push(await playOne(g, rng));
  }
  console.log('[monitor-play] 完成：');
  for (const r of results) console.log(`  - ${r.gameId}  ${r.player} vs ${r.enemy}  ${r.winner}  ${r.steps}步`);
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

export { playOne, opts };
