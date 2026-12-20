// KAMIDAI v7.5 · 固定评测集 harness + 新权重门禁（scripts/v75-eval.mjs）
//
// 能力：
//   1. 固定评测集：meta-decks.json / DECK_DB 选 ≥57 套覆盖 11 职业；分牌组 + 分对手报告。
//   2. 双向换边、隐藏信息、固定种子；对手：greedy/score/mcts/lookahead/uct-strong/v65-anchor/prev-gen。
//   3. 统计：Wilson 95%CI、配对 bootstrap 95%CI、符号检验；Elo 重锚。
//   4. 门禁：新权重 vs 上一代直接对局；输出 gate 结果与回灌建议。
//      本脚本不修改 src/v5/expert-weights.js，只产出 gate JSON 与建议。
//
// 用法：
//   node scripts/v75-eval.mjs --games-per-deck 16 --opponents greedy,score,mcts,lookahead,uct-strong,v65-anchor
//   node scripts/v75-eval.mjs --gate --gate-ours <candidate.json> --gate-prev <prev.json> --games-per-deck 24
//
// 样本量口径：小样本为真实对局数字；≥1000–2000 局/对手为框架目标，未跑完在报告中如实标注。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from './v75-common.mjs';
import * as P from '../src/v5/v74-policy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = C.ROOT;

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (k.startsWith('--')) {
      const v = a[i + 1];
      o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
      if (v !== undefined && !v.startsWith('--')) i++;
    }
  }
  return o;
}

const ARGS = parseArgs(process.argv);

const GAMES_PER_DECK = Math.max(1, Number(ARGS['games-per-deck'] || ARGS.gamesPerDeck || 16));
const MIN_DECKS = Number(ARGS.decks || 57);
const SEED_BASE = Number(ARGS['seed-base'] || 750101);
const OPPONENTS = String(ARGS.opponents || 'greedy,score,mcts,lookahead,uct-strong,v65-anchor')
  .split(',').map((s) => s.trim()).filter(Boolean);
const ENGINE = String(ARGS.engine || 'js'); // js | hssim
const HSSIM_EXE = path.join(ROOT, '.tmp', 'hssim-v74', 'HsSim.exe');

const TARGET_GAMES_PER_OPP = Number(ARGS['target-games-per-opp'] || 1500); // 框架目标，未跑完如实标注

// ---------------------------------------------------------------- 模型装载

function loadModelFromFile(p) {
  if (!p || p === 'v65-anchor' || p === 'anchor') return { model: null, source: 'v65-anchor' };
  const cand = C.loadJson(p, null);
  if (!cand) return { model: null, source: 'missing-file-fallback-v65-anchor' };
  try { return { model: P.deserialize(cand), source: `checkpoint:${path.basename(p)}` }; }
  catch (e) { return { model: null, source: `deserialize-failed:${String(e.message || e).slice(0, 80)}` }; }
}

// ---------------------------------------------------------------- 评测运行

/** 跑我方 vs 单个对手；双向换边；返回聚合 + 分牌组报告。 */
function runOpponent(decks, oppName, opts = {}) {
  const oursPolicy = C.getPolicy(opts.oursName || 'candidate', { model: opts.oursModel });
  const oppPolicy = C.getPolicy(oppName, {});

  let wins = 0, losses = 0, draws = 0, failures = 0;
  const scoresOurs = [], scoresOpp = [];
  const byDeck = new Map();

  decks.forEach((deckA, di) => {
    const deckB = decks[(di * 7 + 5) % decks.length];
    const entry = { id: deckA.id, heroId: deckA.heroId, name: deckA.name, n: 0, wins: 0, draws: 0, score: 0 };
    for (let g = 0; g < GAMES_PER_DECK; g++) {
      const seed = SEED_BASE + di * 1000 + g;
      // 局 1：我方先手
      const g1 = C.playGame(deckA, deckB, oursPolicy, oppPolicy, seed);
      // 局 2：换边，我方后手
      const g2 = C.playGame(deckB, deckA, oppPolicy, oursPolicy, seed);
      for (const [game, ourSide] of [[g1, 'player'], [g2, 'enemy']]) {
        if (game.failure) { failures++; continue; }
        let s;
        if (game.winner === 'draw') { draws++; s = 0.5; }
        else if (ourSide === 'player') { if (game.winner === 'player') { wins++; s = 1; } else { losses++; s = 0; } }
        else { if (game.winner === 'enemy') { wins++; s = 1; } else { losses++; s = 0; } }
        scoresOurs.push(s); scoresOpp.push(1 - s);
        entry.n++; entry.score += s; if (s === 1) entry.wins++; if (s === 0.5) entry.draws++;
      }
    }
    entry.winrate = entry.n ? +(entry.score / entry.n).toFixed(4) : 0;
    byDeck.set(deckA.id, entry);
  });

  const n = wins + losses + draws;
  const score = wins + draws * 0.5;
  const wilson = C.wilsonCI(wins, n);
  const boot = C.pairedBootstrap(scoresOurs, scoresOpp, Number(ARGS.bootstrap || 2000), SEED_BASE);
  const sign = C.signTest(scoresOurs, scoresOpp);

  const byHero = {};
  for (const e of byDeck.values()) {
    const h = (byHero[e.heroId] = byHero[e.heroId] || { n: 0, score: 0 });
    h.n += e.n; h.score += e.score;
  }
  for (const h of Object.values(byHero)) h.winrate = h.n ? +(h.score / h.n).toFixed(4) : 0;

  return {
    opponent: oppName,
    engine: ENGINE,
    games: n, wins, losses, draws, failures,
    winrate: n ? +(score / n).toFixed(4) : 0,
    wilson95: wilson,
    pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B },
    signTest: sign,
    byDeck: [...byDeck.values()],
    byHero,
    targetGamesPerOpponent: TARGET_GAMES_PER_OPP,
    sampleStatus: n >= TARGET_GAMES_PER_OPP ? 'target-met' : 'below-target (small sample, real games)',
  };
}

// ---------------------------------------------------------------- HsSim 原生基线（可选）

function runHssimBaseline(oppName, games) {
  return new Promise((resolve) => {
    if (!fs.existsSync(HSSIM_EXE)) { resolve({ opponent: oppName, engine: 'solostone-hiddensim', available: false, note: 'HsSim.exe 不存在，跳过原生基线' }); return; }
    const tmp = path.join(ROOT, '.tmp', 'v75-eval');
    fs.mkdirSync(tmp, { recursive: true });
    const gamesOut = path.join(tmp, `hssim-${oppName}-${SEED_BASE}.jsonl`);
    try { fs.unlinkSync(gamesOut); } catch { }
    const policy = ['greedy', 'score', 'mcts', 'v74sample'].includes(oppName) ? oppName : 'greedy';
    const args = ['hidden', '--policy', policy, '--games', String(games), '--seeds', `${SEED_BASE}..${SEED_BASE + games - 1}`, '--workers', '4', '--games-out', gamesOut];
    const child = spawn(HSSIM_EXE, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch { } }, 300000);
    child.on('close', () => {
      clearTimeout(timer);
      let w1 = 0, w2 = 0, dr = 0, n = 0;
      try {
        for (const line of fs.readFileSync(gamesOut, 'utf8').trim().split('\n')) {
          if (!line) continue;
          const r = JSON.parse(line); n++;
          if (r.winner === 1) w1++; else if (r.winner === 2) w2++; else dr++;
        }
      } catch { }
      const wilson = C.wilsonCI(w1, n);
      resolve({
        opponent: oppName, engine: 'solostone-hiddensim', available: n > 0, games: n,
        winner1: w1, winner2: w2, draw: dr, winrate: n ? +(w1 / n).toFixed(4) : 0,
        wilson95: wilson, sampleStatus: n >= TARGET_GAMES_PER_OPP ? 'target-met' : 'below-target (small sample, real games)',
        note: 'HsSim 原生隐藏信息基线；牌组池为模拟器内置池，不出分牌组报告。', stderrTail: stderr.slice(-200),
      });
    });
  });
}

// ---------------------------------------------------------------- 门禁

function runGate(decks) {
  const oursFile = ARGS['gate-ours'] || null;
  const prevFile = ARGS['gate-prev'] || null;
  const ours = loadModelFromFile(oursFile);
  const prev = loadModelFromFile(prevFile);

  const oursPolicy = C.getPolicy('candidate', { model: ours.model });
  const prevPolicy = C.getPolicy('prev-gen', { model: prev.model });

  let wins = 0, losses = 0, draws = 0, failures = 0;
  const scoresOurs = [], scoresPrev = [];
  const byDeck = new Map();

  decks.forEach((deckA, di) => {
    const deckB = decks[(di * 7 + 5) % decks.length];
    const entry = { id: deckA.id, heroId: deckA.heroId, n: 0, wins: 0, score: 0 };
    for (let g = 0; g < GAMES_PER_DECK; g++) {
      const seed = SEED_BASE + 900000 + di * 1000 + g;
      const g1 = C.playGame(deckA, deckB, oursPolicy, prevPolicy, seed);
      const g2 = C.playGame(deckB, deckA, prevPolicy, oursPolicy, seed);
      for (const [game, ourSide] of [[g1, 'player'], [g2, 'enemy']]) {
        if (game.failure) { failures++; continue; }
        let s;
        if (game.winner === 'draw') { draws++; s = 0.5; }
        else if (ourSide === 'player') { if (game.winner === 'player') { wins++; s = 1; } else { losses++; s = 0; } }
        else { if (game.winner === 'enemy') { wins++; s = 1; } else { losses++; s = 0; } }
        scoresOurs.push(s); scoresPrev.push(1 - s);
        entry.n++; entry.score += s; if (s === 1) entry.wins++;
      }
    }
    entry.winrate = entry.n ? +(entry.score / entry.n).toFixed(4) : 0;
    byDeck.set(deckA.id, entry);
  });

  const n = wins + losses + draws;
  const score = wins + draws * 0.5;
  const wilson = C.wilsonCI(wins, n);
  const boot = C.pairedBootstrap(scoresOurs, scoresPrev, Number(ARGS.bootstrap || 2000), SEED_BASE + 17);
  const sign = C.signTest(scoresOurs, scoresPrev);

  const passLower = Number(ARGS['pass-lower'] || 0.50);
  const passPoint = Number(ARGS['pass-point'] || 0.52);
  let decision;
  if (n < 200) decision = 'undecided';
  else if (wilson.lower >= passLower && boot.ci95[0] >= 0 && score / n >= passPoint) decision = 'pass';
  else if (score / n < 0.5 || boot.ci95[1] < 0) decision = 'reject';
  else decision = 'hold';

  const recommendation = {
    pass: '门禁下界过线：允许回灌 src/v5/expert-weights.js（CI 与配对检验见本 JSON；本任务未直接改写权重文件，需 CI/人工二次确认）。',
    hold: '未达门禁下界但点估略占优：保留上一代权重，继续产局/训练后复测。',
    reject: '新权重未击败上一代（点估<0.5 或 CI 上界<0.5）：拒绝回灌，回退上一代快照。',
    undecided: '样本量不足（n<200）：CI 跨越阈值，先扩大对局再判门禁；当前不回灌。',
  }[decision];

  const gate = {
    schema: 'v75-gate/1',
    generatedAt: new Date().toISOString(),
    ours: { source: ours.source, file: oursFile },
    prev: { source: prev.source, file: prevFile },
    config: { gamesPerDeck: GAMES_PER_DECK, decks: decks.length, passLower, passPoint, bootstrapB: boot.B, seedBase: SEED_BASE },
    games: n, wins, losses, draws, failures,
    winrate: n ? +(score / n).toFixed(4) : 0,
    wilson95: wilson,
    pairedBootstrap95: { meanDelta: boot.meanDelta, ci95: boot.ci95, n: boot.n, B: boot.B },
    signTest: sign,
    byDeck: [...byDeck.values()],
    decision,
    recommendation,
    note: '门禁仅输出结果与建议；expert-weights.js 未被本脚本修改。',
  };
  return gate;
}

// ---------------------------------------------------------------- 主流程

async function main() {
  fs.mkdirSync(C.RESULTS_DIR, { recursive: true });
  const pool = await C.loadDeckPool();
  const sel = C.selectEvalDecks(pool.decks, { minDecks: MIN_DECKS });
  const weak = C.buildWeakMix(pool.decks);

  const evalSet = {
    schema: 'v75-eval-set/1',
    generatedAt: new Date().toISOString(),
    poolSource: pool.source,
    poolSize: pool.decks.length,
    selection: { minDecks: MIN_DECKS, perHero: 6, prefer: ['env', '30-card', 'standard'] },
    coverage: sel.coverage,
    weakMissing: sel.weakMissing,
    decks: sel.decks.map((d) => ({ id: d.id, name: d.name, heroId: d.heroId, archetype: d.archetype, source: d.source, cardCount: d.cardCount, sizeOk: d.sizeOk })),
  };
  C.atomicWrite(path.join(C.EVAL_DIR, 'eval-set.json'), evalSet);
  C.atomicWrite(path.join(C.EVAL_DIR, 'weak-decks.json'), {
    schema: 'v75-weak-decks/1', generatedAt: new Date().toISOString(),
    weak: weak.mix, omitted: weak.omitted, note: weak.note,
  });
  console.log(`[v75-eval] 评测集 ${sel.coverage.total} 套，职业覆盖 ${sel.coverage.heroesCovered}/11`);

  if (ARGS.gate) {
    const gate = runGate(sel.decks);
    C.atomicWrite(path.join(C.EVAL_DIR, 'gate-latest.json'), gate);
    console.log(`[v75-gate] decision=${gate.decision} winrate=${gate.winrate} n=${gate.games} Wilson=${JSON.stringify(gate.wilson95)}`);
    return;
  }

  const results = [];
  for (const opp of OPPONENTS) {
    const r = runOpponent(sel.decks, opp, {});
    results.push(r);
    C.atomicWrite(path.join(C.RESULTS_DIR, `${opp}.json`), r);
    console.log(`[v75-eval] vs ${opp}: ${r.winrate} n=${r.games} Wilson=${JSON.stringify(r.wilson95)} CI=${JSON.stringify(r.pairedBootstrap95.ci95)}`);
  }

  // HsSim 原生基线（可选，独立记录）
  if (ENGINE === 'hssim' || ARGS.includeHssim) {
    const hssim = [];
    for (const opp of ['greedy', 'score', 'mcts']) {
      const r = await runHssimBaseline(opp, Math.max(20, Math.floor(TARGET_GAMES_PER_OPP / 4)));
      hssim.push(r);
      console.log(`[v75-eval][hssim] ${r.opponent}: ${r.winrate} n=${r.games}`);
    }
    C.atomicWrite(path.join(C.RESULTS_DIR, 'hssim-baseline.json'), { schema: 'v75-hssim-baseline/1', generatedAt: new Date().toISOString(), results: hssim });
  }

  // Elo 重锚（以我方 + 各对手为节点；小样本口径，仅作相对参考）
  const ratings = { ours: 1000 };
  for (const r of results) ratings[r.opponent] = 1000;
  // 用聚合胜率做首轮 Elo 更新（k=32）
  for (const r of results) {
    const score = r.games ? (r.wins + r.draws * 0.5) / r.games : 0.5;
    const [ra, rb] = C.eloUpdate(ratings.ours, ratings[r.opponent], score, 32);
    ratings.ours = ra; ratings[r.opponent] = rb;
  }
  const anchored = C.eloReanchor(ratings, 1000);
  C.atomicWrite(path.join(C.EVAL_DIR, 'elo-anchors.json'), {
    schema: 'v75-elo/1', generatedAt: new Date().toISOString(), note: '小样本 Elo 重锚，仅作相对强弱参考，不代表天梯段位。',
    rawRatings: ratings, anchored: anchored.ratings, mean: anchored.mean,
  });

  const summary = {
    schema: 'v75-eval-summary/1', generatedAt: new Date().toISOString(),
    evalSet: { total: sel.coverage.total, heroesCovered: sel.coverage.heroesCovered },
    config: { gamesPerDeck: GAMES_PER_DECK, opponents: OPPONENTS, targetGamesPerOpponent: TARGET_GAMES_PER_OPP, engine: ENGINE },
    results: results.map((r) => ({ opponent: r.opponent, games: r.games, winrate: r.winrate, wilson95: r.wilson95, bootstrap95: r.pairedBootstrap95.ci95, sampleStatus: r.sampleStatus })),
    honesty: {
      realGames: results.reduce((s, r) => s + r.games, 0),
      frameworkOnly: `每对手 ≥${TARGET_GAMES_PER_OPP} 局为框架目标；本轮实际样本见各结果 JSON，未达标部分标注 below-target。`,
    },
  };
  C.atomicWrite(path.join(C.EVAL_DIR, 'eval-summary.json'), summary);
  console.log(`[v75-eval] 完成：真实对局 ${summary.honesty.realGames} 局；结果目录 training/v75/eval/`);
}

main().catch((e) => { console.error('[v75-eval] 错误:', e && e.stack || e); process.exit(1); });
