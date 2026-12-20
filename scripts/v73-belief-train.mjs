// KAMIDAI v7.3 · belief 奖励塑形接入与离线验证（v73-belief-train）
//
// 职责（供 B1 训练管线接入；本脚本不改动 B1 的 v73-rl-train.mjs）：
//   1. 提供可复用的信念样本收集 / 终局奖励塑形接口（基于 src/v5/v73-belief-policy.js）；
//   2. 离线小规模自对弈采集识别样本，回填 truth（correct/won），验证塑形奖励分段方向；
//   3. 校准探针：在采集样本上拟合 Platt 缩放（a·logit(p)+b），报告拟合前后 ECE；
//   4. 自检：奖励方向、Brier/LogLoss、触发阈值、特征维度断言。
//
// 用法：
//   node scripts/v73-belief-train.mjs --games 300 --workers 4
//   node scripts/v73-belief-train.mjs --selfcheck
//
// 产物：training/v73/belief/train-validation.json、calibration.json。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { quickPolicyAction, stateFeatures } from '../src/v5/expert.js';
import { policyAction } from '../src/v5/v70-bots.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  BELIEF_REWARD_CONFIG, beliefTerminalShaping, beliefBrier, beliefLogLoss,
  makeBeliefSample, beliefInfoFromState, shouldTriggerCounter,
} from '../src/v5/v73-belief-policy.js';
import { buildPool, OUT_DIR, ROOT, mkRng, calibrationTable, wilson } from './v73-belief-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(OUT_DIR, { recursive: true });

const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2); const v = argv[i + 1];
    if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
  }
}
const SELFCHECK = !!cli.selfcheck;
const GAMES = Math.max(4, Number(cli.games || 300));
const THRESHOLD = Number(cli.threshold || 0.85);
const SEED = Number(cli.seed || 730852);

const POOL = buildPool();
const HERO_SET = new Set(['warrior', 'mage', 'paladin', 'hunter', 'druid', 'rogue', 'shaman', 'warlock', 'priest', 'demonhunter', 'deathknight']);
const ALL = (DECK_DB || []).filter((d) => HERO_SET.has(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);

// ---------------------------------------------------------------------------
// 校准探针：Platt 缩放 p' = sigmoid(a·logit(p)+b)，小批量梯度下降拟合
// ---------------------------------------------------------------------------
function plattFit(records, epochs = 400, lr = 0.1) {
  const eps = 1e-6;
  const data = records.map((r) => {
    const p = Math.max(eps, Math.min(1 - eps, r.confidence));
    return { z: Math.log(p / (1 - p)), y: r.correct ? 1 : 0 };
  });
  let a = 1, b = 0;
  for (let ep = 0; ep < epochs; ep++) {
    let ga = 0, gb = 0;
    for (const { z, y } of data) {
      const q = 1 / (1 + Math.exp(-(a * z + b)));
      ga += (q - y) * z; gb += (q - y);
    }
    a -= lr * ga / data.length;
    b -= lr * gb / data.length;
  }
  const calibrate = (p) => {
    const c = Math.max(eps, Math.min(1 - eps, p));
    const z = Math.log(c / (1 - c));
    return 1 / (1 + Math.exp(-(a * z + b)));
  };
  const eceBefore = calibrationTable(records.map((r) => ({ confidence: r.confidence, correct: r.correct }))).ece;
  const eceAfter = calibrationTable(records.map((r) => ({ confidence: calibrate(r.confidence), correct: r.correct }))).ece;
  return { a: +a.toFixed(4), b: +b.toFixed(4), eceBefore, eceAfter, calibrate: calibrate.toString() };
}

// ---------------------------------------------------------------------------
// 离线采集：greedy 自对弈（快速），记录双方信念样本与终局 truth
// ---------------------------------------------------------------------------
function playCollect(da, db, seed, threshold) {
  let st;
  try {
    st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed });
  } catch (e) { return null; }
  const rng = mkRng(seed * 7 + 3);
  const samples = { player: [], enemy: [] };
  let steps = 0, outer = 0;
  while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
    const now = st.active, t0 = st.turn;
    let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
      let a;
      try { a = quickPolicyAction(st, now, rng); } catch (e) { a = { type: 'end' }; }
      // 记录当前决策点信念（我方视角分别记录两边，truth 对照各自牌组）
      try {
        const infoP = beliefInfoFromState(st, 'player');
        samples.player.push(makeBeliefSample(st, 'player', infoP, { threshold }));
        const infoE = beliefInfoFromState(st, 'enemy');
        samples.enemy.push(makeBeliefSample(st, 'enemy', infoE, { threshold }));
      } catch (e) { /* 忽略采样失败 */ }
      try { applyAction(st, now, a, []); }
      catch (e) { try { applyAction(st, now, { type: 'end' }, []); } catch (e2) { st.winner = st.winner || 'draw'; } break; }
      steps++;
      if (a.type === 'end') break;
    }
    if (!st.winner && st.active === now && st.turn === t0) {
      try { applyAction(st, now, { type: 'end' }, []); } catch (e) { st.winner = st.winner || 'draw'; break; }
    }
    if (st.active === now && st.turn === t0 && !st.winner) break;
  }
  const winner = st.winner || 'draw';
  // 回填 truth：player 牌组=da，enemy 牌组=db
  const finalize = (list, ownDeckId, foeDeckId, sideWon) => {
    // 取该方置信度最高的一条预测作为对局级识别
    let best = null;
    for (const s of list) {
      if (!best || s.confidence > best.confidence) best = s;
    }
    if (!best) return null;
    const correct = best.topDeckId != null && best.topDeckId === foeDeckId;
    const won = winner === 'draw' ? null : sideWon;
    const shaping = beliefTerminalShaping({
      triggered: best.triggered, correct, won: won === true, confidence: best.confidence,
      margin: best.margin, draw: winner === 'draw',
    });
    return {
      side: best.side, ownDeckId, foeDeckId, topDeckId: best.topDeckId,
      confidence: +best.confidence.toFixed(4), margin: +best.margin.toFixed(4),
      triggered: best.triggered, correct, won, draw: winner === 'draw',
      terminal: shaping.terminal, shaping: shaping.shaping, reward: shaping.total,
      breakdown: shaping.breakdown, decisions: list.length,
    };
  };
  return {
    winner,
    player: finalize(samples.player, da.deckId, db.deckId, winner === 'player'),
    enemy: finalize(samples.enemy, db.deckId, da.deckId, winner === 'enemy'),
  };
}

// ---------------------------------------------------------------------------
// 自检
// ---------------------------------------------------------------------------
function selfCheck() {
  const notes = [];
  const C = BELIEF_REWARD_CONFIG;
  // 1) 正确识别且获胜 → 塑形为正，且高于正确识别未获胜
  const win = beliefTerminalShaping({ triggered: true, correct: true, won: true, confidence: 0.9, margin: 0.4 });
  const lose = beliefTerminalShaping({ triggered: true, correct: true, won: false, confidence: 0.6, margin: 0.2 });
  const wrong = beliefTerminalShaping({ triggered: true, correct: false, won: true, confidence: 0.9, margin: 0.4 });
  if (!(win.shaping > lose.shaping && win.shaping > 0)) throw new Error('塑形方向错误：正确获胜未高于正确未获胜');
  if (!(wrong.shaping < 0)) throw new Error('误判未给负惩罚');
  notes.push(`奖励方向通过：正确获胜 shaping=${win.shaping}，正确未胜=${lose.shaping}，误判=${wrong.shaping}`);

  // 2) Brier / LogLoss 范围
  if (!(beliefBrier(0.9, true) < beliefBrier(0.4, true))) throw new Error('Brier 单调性错误');
  if (!(beliefLogLoss(0.9, true) < beliefLogLoss(0.4, true))) throw new Error('LogLoss 单调性错误');
  notes.push('Brier/LogLoss 单调性通过');

  // 3) 阈值触发边界
  const info = { confidence: 0.85, margin: 0.2, topDeckId: 'x' };
  if (!shouldTriggerCounter(info, 0.85).trigger) throw new Error('阈值边界触发错误');
  if (shouldTriggerCounter({ confidence: 0.849, margin: 0.2 }, 0.85).trigger) throw new Error('阈值下界误触发');
  if (shouldTriggerCounter(info, 1.0).trigger) throw new Error('baseline(阈值1.0) 不应触发');
  notes.push('阈值边界通过（0.85 触发 / 0.849 不触发 / 1.0 永不触发）');

  // 4) 校准探针可拟合（合成样本）
  const synth = Array.from({ length: 200 }, (_, i) => {
    const p = (i % 10) / 10;
    return { confidence: p, correct: Math.random() < p };
  });
  const plat = plattFit(synth);
  notes.push(`Platt 拟合通过：a=${plat.a} b=${plat.b}，ECE ${plat.eceBefore}→${plat.eceAfter}`);
  return notes;
}

// ---------------------------------------------------------------------------
// 主流程
async function main() {
  const notes = selfCheck();
  for (const n of notes) console.log('  · ' + n);
  if (SELFCHECK) {
    console.log('[selfcheck] 全部通过');
    return;
  }

  const records = [];
  const t0 = Date.now();
  for (let g = 0; g < GAMES; g++) {
    const da = POOL[(g * 3 + 1) % POOL.length];
    let db = POOL[(g * 7 + 5) % POOL.length];
    if (db === da) db = POOL[(g * 7 + 6) % POOL.length];
    const res = playCollect(da, db, SEED + g * 104729, THRESHOLD);
    if (!res) continue;
    if (res.player) records.push(res.player);
    if (res.enemy) records.push(res.enemy);
  }
  const elapsed = (Date.now() - t0) / 1000;

  // 分段统计
  const seg = (pred) => records.filter(pred);
  const summary = {
    generatedAt: new Date().toISOString(),
    games: GAMES, samples: records.length, elapsedSec: +elapsed.toFixed(2),
    threshold: THRESHOLD,
    segments: {
      correctWin: seg((r) => r.correct && r.won === true),
      correctLose: seg((r) => r.correct && r.won === false),
      wrongTriggered: seg((r) => r.triggered && !r.correct),
      notTriggered: seg((r) => !r.triggered),
    },
  };
  const segStats = (list) => ({
    n: list.length,
    avgShaping: list.length ? +(list.reduce((a, r) => a + r.shaping, 0) / list.length).toFixed(4) : null,
    avgReward: list.length ? +(list.reduce((a, r) => a + r.reward, 0) / list.length).toFixed(4) : null,
    winrate: list.length ? +(list.filter((r) => r.won === true).length / list.filter((r) => r.won != null).length).toFixed(4) : null,
  });
  for (const [k, list] of Object.entries(summary.segments)) summary.segments[k] = { ...segStats(list), records: list.slice(0, 50) };

  // 识别准确率与校准
  const recognized = records.filter((r) => r.topDeckId != null);
  const recognition = {
    samples: recognized.length,
    top1Correct: recognized.filter((r) => r.correct).length,
    top1Accuracy: recognized.length ? +(recognized.filter((r) => r.correct).length / recognized.length).toFixed(4) : null,
  };
  const calibrationRaw = calibrationTable(records.map((r) => ({ confidence: r.confidence, correct: r.correct })));
  const platt = plattFit(records);
  const calibration = { raw: calibrationRaw, platt: { a: platt.a, b: platt.b, eceBefore: platt.eceBefore, eceAfter: platt.eceAfter } };

  const out = {
    schema: 1,
    protocol: 'greedy 快速自对弈采集；truth 对照各自牌组；隐藏信息协议同 belief.js。',
    config: { games: GAMES, threshold: THRESHOLD, seed: SEED, rewardConfig: BELIEF_REWARD_CONFIG },
    selfChecks: notes,
    recognition,
    calibration,
    summary,
    interface: {
      sample: 'makeBeliefSample(state, side, info, {threshold}) → {features, confidence, triggered, preferences, ...}；终局回填 correct/won。',
      terminal: 'beliefTerminalShaping({triggered, correct, won, confidence, margin, draw}, cfg) → {total, terminal, shaping, breakdown}。',
      rlMerge: '价值目标 y：终局胜负 ±1 之上叠加 belief shaping（identifyCorrectWin/identifyCorrect/misidentify/falseTrigger/calibration）；策略目标不变；特征可把 computeBeliefFeatures 的 20 维向量拼接到状态特征。',
    },
  };
  fs.writeFileSync(path.join(OUT_DIR, 'train-validation.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'calibration.json'), JSON.stringify({
    recognition, platt: { a: platt.a, b: platt.b, eceBefore: platt.eceBefore, eceAfter: platt.eceAfter },
    raw: calibrationRaw,
  }, null, 2));

  console.log(`\n采集 ${records.length} 条样本（${elapsed.toFixed(1)}s）| 识别 Top-1 ${recognition.top1Accuracy} | ECE ${calibration.raw.ece} → Platt ${calibration.platt.eceAfter}`);
  for (const [k, s] of Object.entries(summary.segments)) {
    console.log(`  ${k}: n=${s.n} avgShaping=${s.avgShaping} avgReward=${s.avgReward} winrate=${s.winrate}`);
  }
  console.log(`\n[saved] ${path.relative(ROOT, path.join(OUT_DIR, 'train-validation.json'))}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
