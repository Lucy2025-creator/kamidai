// KAMIDAI v7.3 · 里程碑「天梯常见卡组理解报告」生成器（M1）
//
// 每 1,000,000 局真实 SoloStone 训练产出一份 training/milestones/mega-<N>.json/.md，
// 并维护 training/milestones/timeline.json（供 /strength 页时间线渲染）。
//
// 用法：
//   node scripts/v73-milestone-report.mjs --milestone 39   # 生成指定里程碑
//   node scripts/v73-milestone-report.mjs --auto            # 补齐所有已达标但缺失的里程碑
//   node scripts/v73-milestone-report.mjs --from 38         # 从 38 到当前 floor 全部生成
//   node scripts/v73-milestone-report.mjs --watch --interval 600
//   node scripts/v73-milestone-report.mjs --force          # 忽略已有结果重算
//
// 开关：--no-engine-games（跳过 JS 引擎自对弈）、--per-hero K、--games-per-matchup G、
//       --max-samples M（识别评估抽样上限，默认 3000）。
//
// 约束：不 commit/push；不停止/重启/覆盖 SoloStone 后台；不改 monitor/strength.*、
//       expert-weights.js、v71-hsbench-model.mjs、其他子智能体目录与文档。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  ROOT, MILE_DIR, getProgress, milestoneWindow, selectDecks, loadSamples, evenlySample,
  recognize, deckSignature, costHistogram, curveMatch, mean, round4,
  wilson, readJsonSafe, REVEAL_POINTS, STRENGTH_DIRS,
} from './v73-milestone-common.mjs';
import { mulberry32 } from './v73-deckpool-common.mjs';

import { createBattle, enumerateActions, applyAction, cloneState, other } from '../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { staticWinProb } from '../src/v5/expert.js';

const DECK_ARCHETYPE = new Map(DECK_DB.map((d) => [d.id, d.archetype || 'midrange']));

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------
function parseArgv(argv) {
  const cli = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].startsWith('--') ? argv[i].slice(2) : null;
    if (!k) continue;
    const v = argv[i + 1];
    if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
  }
  const num = (x, d) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };
  return {
    milestone: cli.milestone ? num(cli.milestone, NaN) : null,
    from: cli.from ? num(cli.from, NaN) : null,
    auto: cli.auto === true,
    watch: cli.watch === true,
    force: cli.force === true,
    noEngineGames: cli['no-engine-games'] === true,
    perHero: num(cli['per-hero'], 6),
    gamesPerMatchup: num(cli['games-per-matchup'], 1),
    maxSamples: num(cli['max-samples'], 3000),
    intervalSec: num(cli.interval, 600),
  };
}

const opts = parseArgv(process.argv.slice(2));

function ensureDirs() {
  fs.mkdirSync(MILE_DIR, { recursive: true });
}

// ---------------------------------------------------------------------------
// 错误登记（子项失败不破坏其余结果，可重试）
// ---------------------------------------------------------------------------
function newErrors() { return []; }
function pushError(errors, subtask, e) {
  const msg = e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e);
  errors.push({ subtask, message: msg.slice(0, 500), at: new Date().toISOString() });
}

// ---------------------------------------------------------------------------
// 识别与结构指标
// ---------------------------------------------------------------------------
function revealSeries(sample) {
  return REVEAL_POINTS.map((n) => {
    const observed = sample.playedIds.slice(0, n);
    const rec = recognize(sample.heroId, observed);
    const hit = sample.trueDeckId ? rec.ranked[0]?.deckId === sample.trueDeckId : null;
    const top5 = sample.trueDeckId ? rec.ranked.slice(0, 5).some((r) => r.deckId === sample.trueDeckId) : null;
    return { n, top1: hit, top5, confidence: rec.confidence, entropy: rec.entropy, archetype: rec.archetype };
  });
}

/** 结构识别：关键牌召回 / 曲线匹配 / 组合牌召回（全量公开观测）。 */
function structureMetrics(sample) {
  const rec = recognize(sample.heroId, sample.playedIds);
  const top = rec.ranked[0];
  const observed = new Set(sample.playedIds);
  const sig = deckSignature(sample.trueCards);
  const topSet = new Set(top?.uniqueCards || []);
  const sigHit = sig.filter((s) => topSet.has(s.id)).length;
  const keyCardRecall = sig.length ? sigHit / sig.length : null;

  const obsCurve = costHistogram(sample.playedIds);
  const trueCurve = costHistogram(sample.trueCards);
  const curve = round4(curveMatch(obsCurve, trueCurve));

  // 组合牌召回：真值牌库内唯一牌对，双方都在公开观测中出现的比例
  const uniq = [...new Set(sample.trueCards)];
  let pairs = 0, pairHit = 0;
  for (let i = 0; i < uniq.length; i++) {
    for (let j = i + 1; j < uniq.length; j++) {
      pairs++;
      if (observed.has(uniq[i]) && observed.has(uniq[j])) pairHit++;
    }
  }
  const comboRecall = pairs ? pairHit / pairs : null;

  return {
    keyCardRecall: keyCardRecall == null ? null : round4(keyCardRecall),
    curveMatch: curve,
    comboRecall: comboRecall == null ? null : round4(comboRecall),
    posteriorTop: top ? { deckId: top.deckId, name: top.name, probability: top.probability } : null,
    posteriorRank: rec.ranked.slice(0, 5).map((r) => ({ deckId: r.deckId, probability: r.probability })),
  };
}

function aggReveal(rows) {
  const out = {};
  for (const n of REVEAL_POINTS) {
    const at = rows.map((r) => r.reveal.find((x) => x.n === n)).filter(Boolean);
    const sc = at.filter((x) => x.top1 != null);
    out[n] = {
      samples: at.length,
      scored: sc.length,
      top1: sc.length ? round4(mean(sc.map((x) => x.top1))) : null,
      top5: sc.length ? round4(mean(sc.map((x) => x.top5))) : null,
      confidence: at.length ? round4(mean(at.map((x) => x.confidence))) : null,
      entropy: at.length ? round4(mean(at.map((x) => x.entropy))) : null,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// 纯数据驱动：牌张贡献 / 共现 PMI / embedding 探针 / 反事实替换
// ---------------------------------------------------------------------------

/** 牌张后验关联强度（lift）：真值牌库含该牌时，后验分配给这些牌库的平均概率。 */
function cardLift(samples) {
  const byCard = new Map(); // card -> { decks:Set, mass:[] }
  const deckSum = new Map(); // deckId -> Σ posterior
  const deckCnt = new Map(); // deckId -> 样本数
  for (const s of samples) {
    if (!s.trueDeckId) continue;
    deckCnt.set(s.trueDeckId, (deckCnt.get(s.trueDeckId) || 0) + 1);
    const rec = recognize(s.heroId, s.playedIds);
    for (const r of rec.ranked) {
      deckSum.set(r.deckId, (deckSum.get(r.deckId) || 0) + r.probability);
    }
    const sig = deckSignature(s.trueCards, 12).map((x) => x.id);
    for (const id of sig) {
      if (!byCard.has(id)) byCard.set(id, { decks: new Set(), mass: [] });
      const e = byCard.get(id);
      e.decks.add(s.trueDeckId);
      const own = rec.ranked.find((r) => r.deckId === s.trueDeckId);
      e.mass.push(own ? own.probability : 0);
    }
  }
  const deckPrior = (d) => (deckCnt.get(d) ? (deckSum.get(d) || 0) / deckCnt.get(d) : 0);
  const out = [];
  for (const [id, e] of byCard) {
    const card = V5_CARDS[id];
    const prior = mean([...e.decks].map(deckPrior));
    const post = mean(e.mass);
    out.push({
      cardId: id, name: card?.name || id, rarity: card?.rarity || 'common',
      decks: e.decks.size, posterior: round4(post), prior: round4(prior),
      lift: round4(post - prior),
    });
  }
  out.sort((a, b) => (b.lift - a.lift) || (b.posterior - a.posterior));
  return out;
}

/** 置换重要性：打乱某牌的观测指示后 Top-1 准确率下降（抽样上限内计算）。 */
function permutationImportance(samples, maxSamples = 300, minSupport = 6) {
  const scored = samples.filter((s) => s.trueDeckId);
  const subset = scored.slice(0, maxSamples);
  if (!subset.length) return { baseline: null, features: [] };
  const baseline = mean(subset.map((s) => {
    const r = recognize(s.heroId, s.playedIds);
    return r.ranked[0]?.deckId === s.trueDeckId ? 1 : 0;
  }));
  // 特征：出现过的牌
  const cardSupport = new Map();
  for (const s of subset) for (const id of new Set(s.playedIds)) cardSupport.set(id, (cardSupport.get(id) || 0) + 1);
  const features = [...cardSupport.entries()].filter(([, n]) => n >= minSupport).map(([id]) => id);
  const drops = [];
  const rng = mulberry32(20261220);
  for (const id of features) {
    // 打乱该牌在样本间的指示（保留其余观测）
    const shuffled = subset.map((s) => {
      const has = s.playedIds.includes(id);
      const target = subset[Math.floor(rng() * subset.length)];
      const tHas = target.playedIds.includes(id);
      const rest = s.playedIds.filter((x) => x !== id);
      if (tHas) rest.push(id);
      return { heroId: s.heroId, playedIds: rest, trueDeckId: s.trueDeckId };
    });
    const permAcc = mean(shuffled.map((s) => {
      const r = recognize(s.heroId, s.playedIds);
      return r.ranked[0]?.deckId === s.trueDeckId ? 1 : 0;
    }));
    drops.push({ cardId: id, name: V5_CARDS[id]?.name || id, support: cardSupport.get(id), accuracy: round4(permAcc), drop: round4(baseline - permAcc) });
  }
  drops.sort((a, b) => b.drop - a.drop);
  return { baseline: round4(baseline), features: drops.slice(0, 25) };
}

/** 共现 PMI（真值牌库之间）。 */
function cooccurrencePMI(samples) {
  const decks = new Map(); // deckId -> unique cards
  for (const s of samples) {
    if (!s.trueDeckId) continue;
    decks.set(s.trueDeckId, [...new Set(s.trueCards)]);
  }
  const deckIds = [...decks.keys()];
  if (deckIds.length < 2) return { pairs: [], deckCount: deckIds.length };
  const cardDecks = new Map();
  for (const d of deckIds) for (const id of decks.get(d)) {
    if (!cardDecks.has(id)) cardDecks.set(id, new Set());
    cardDecks.get(id).add(d);
  }
  const n = deckIds.length;
  const pairs = [];
  const cards = [...cardDecks.keys()];
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i], b = cards[j];
      let both = 0;
      for (const d of deckIds) if (decks.get(d).includes(a) && decks.get(d).includes(b)) both++;
      if (both < 2) continue;
      const pa = cardDecks.get(a).size / n;
      const pb = cardDecks.get(b).size / n;
      const pab = both / n;
      const pmi = Math.log2(pab / (pa * pb));
      pairs.push({
        cardA: a, cardAName: V5_CARDS[a]?.name || a,
        cardB: b, cardBName: V5_CARDS[b]?.name || b,
        support: both, pmi: round4(pmi), lift: round4(pab / (pa * pb)),
      });
    }
  }
  pairs.sort((a, b) => b.pmi - a.pmi);
  return { pairs: pairs.slice(0, 25), deckCount: n };
}

/** 卡牌 BoW 向量（按牌库内张数，归一化）。 */
function deckVector(cards, universe) {
  const v = new Array(universe.length).fill(0);
  const idx = new Map(universe.map((id, i) => [id, i]));
  for (const id of cards) { const i = idx.get(id); if (i != null) v[i] += 1; }
  const norm = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}
function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Embedding 探针：BoW 向量留一最近原型，预测原型（archetype）；报告准确率与最近邻一致率。 */
function embeddingProbe(samples) {
  const truth = [];
  const seen = new Set();
  for (const s of samples) {
    if (!s.trueDeckId || seen.has(s.trueDeckId)) continue;
    seen.add(s.trueDeckId);
    truth.push({ deckId: s.trueDeckId, archetype: DECK_ARCHETYPE.get(s.trueDeckId) || 'midrange', cards: s.trueCards });
  }
  if (truth.length < 3) return { deckCount: truth.length, archetypeAccuracy: null, neighborAgreement: null, note: '真值牌库样本不足，未训练探针。' };
  const universe = [...new Set(truth.flatMap((d) => d.cards))];
  const vecs = truth.map((d) => deckVector(d.cards, universe));
  let agree = 0;
  for (let i = 0; i < truth.length; i++) {
    let best = -1, bestJ = -1;
    for (let j = 0; j < truth.length; j++) {
      if (j === i) continue;
      const c = cosine(vecs[i], vecs[j]);
      if (c > best) { best = c; bestJ = j; }
    }
    if (truth[bestJ].archetype === truth[i].archetype) agree++;
  }
  const agreement = round4(agree / truth.length);
  return {
    deckCount: truth.length,
    universeSize: universe.length,
    archetypeAccuracy: agreement,
    neighborAgreement: agreement,
    note: 'BoW 卡牌频率向量 · 留一最近邻；原型标签取 DECK_DB 元数据 archetype，非人工强度先验。',
  };
}

/** 反事实替换：移除真值牌库关键牌后，后验对原牌库的概率下降。 */
function counterfactual(samples, maxSamples = 400) {
  const scored = samples.filter((s) => s.trueDeckId).slice(0, maxSamples);
  const perDeck = new Map();
  const volatile = [];
  const rng = mulberry32(987654321);
  for (const s of scored) {
    const sig = deckSignature(s.trueCards, 5).map((x) => x.id);
    if (!sig.length) continue;
    const base = recognize(s.heroId, s.playedIds);
    const baseProb = base.ranked.find((r) => r.deckId === s.trueDeckId)?.probability ?? 0;
    for (const id of sig) {
      const rest = s.playedIds.filter((x) => x !== id);
      // 同职业/中立库中抽一张不在牌库内的牌作为替换候选
      const pool = V5_CARD_LIST.filter((c) => c && !c.token && (c.cls === s.heroId || c.cls === 'neutral') && !s.trueCards.includes(c.id));
      const repl = pool.length ? pool[Math.floor(rng() * pool.length)].id : null;
      const cf = repl ? [...rest, repl] : rest;
      const cfRec = recognize(s.heroId, cf);
      const cfProb = cfRec.ranked.find((r) => r.deckId === s.trueDeckId)?.probability ?? 0;
      const drop = round4(baseProb - cfProb);
      if (!perDeck.has(s.trueDeckId)) perDeck.set(s.trueDeckId, []);
      perDeck.get(s.trueDeckId).push({ cardId: id, drop });
      volatile.push({ deckId: s.trueDeckId, cardId: id, name: V5_CARDS[id]?.name || id, drop, baseProb: round4(baseProb), cfProb: round4(cfProb) });
    }
  }
  volatile.sort((a, b) => b.drop - a.drop);
  const deckSummary = [...perDeck.entries()].map(([deckId, arr]) => ({
    deckId, meanDrop: round4(mean(arr.map((x) => x.drop))), n: arr.length,
  }));
  deckSummary.sort((a, b) => b.meanDrop - a.meanDrop);
  return { perDeck: deckSummary, topVolatile: volatile.slice(0, 20) };
}

// ---------------------------------------------------------------------------
// 真实对局：现成 SoloStone 头对头聚合（只读）+ JS 引擎自对弈小样本
// ---------------------------------------------------------------------------
function loadExistingSoloStone() {
  const byDeck = new Map();
  const files = [];
  for (const dir of STRENGTH_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json') && (x.startsWith('solo-') || x.startsWith('pair-')))) {
      files.push(path.join(dir, f));
    }
  }
  let filesRead = 0;
  for (const file of files) {
    const j = readJsonSafe(file, null);
    if (!j || !Array.isArray(j.matchups)) continue;
    filesRead++;
    const opp = j.opponent || j.pair?.b || j.b?.id || 'unknown';
    for (const m of j.matchups) {
      for (const [deckKey, side] of [[m.deckA, 1], [m.deckB, 2]]) {
        if (!deckKey) continue;
        const won = m.winner === side;
        const draw = m.winner == null || m.winner === 0;
        const key = `${deckKey}::${opp}`;
        if (!byDeck.has(key)) byDeck.set(key, { deck: deckKey, opponent: opp, games: 0, wins: 0, draws: 0, turns: [] });
        const e = byDeck.get(key);
        e.games++; e.draws += draw ? 1 : 0;
        if (won) e.wins++;
        if (m.turns) e.turns.push(m.turns);
      }
    }
  }
  const agg = [...byDeck.values()].map((e) => {
    const score = e.wins + 0.5 * e.draws;
    const ci = wilson(e.games, score);
    return {
      hero: e.deck, level: 'hero', opponent: e.opponent, games: e.games, wins: e.wins, draws: e.draws,
      winrate: round4(e.games ? score / e.games : null),
      ci95: { lower: round4(ci.lower), upper: round4(ci.upper) },
      avgTurns: e.turns.length ? round4(mean(e.turns)) : null,
    };
  });
  agg.sort((a, b) => a.hero.localeCompare(b.hero) || a.opponent.localeCompare(b.opponent));
  return { filesRead, matchups: agg, note: '现成 SoloStone 头对头为职业级（hero）对照，非具体卡组级；结果跨 v6.4–v7.1 各策略版本聚合。' };
}

/** 节奏条件胜率：按平均回合数分桶（≤16 快 / 17–22 中 / >22 慢），局数加权胜率。 */
function paceConditional(matchups) {
  const buckets = { fast: { games: 0, wins: 0, draws: 0 }, medium: { games: 0, wins: 0, draws: 0 }, slow: { games: 0, wins: 0, draws: 0 } };
  for (const m of matchups) {
    if (m.avgTurns == null) continue;
    const b = m.avgTurns <= 16 ? buckets.fast : m.avgTurns <= 22 ? buckets.medium : buckets.slow;
    b.games += m.games; b.wins += m.wins; b.draws += m.draws;
  }
  return Object.entries(buckets).map(([pace, b]) => ({
    pace, games: b.games, draws: b.draws,
    winrate: b.games ? round4((b.wins + 0.5 * b.draws) / b.games) : null,
  }));
}

// ---- JS 引擎自对弈（规则同内置 JS 引擎；隐藏信息由双方只操作己方手牌保证） ----
function evalStateLocal(st, side) {
  if (st.winner === side) return 1e6;
  if (st.winner === 'draw') return 0;
  if (st.winner) return -1e6;
  const me = st.players[side], foe = st.players[other(side)];
  let score = 0;
  for (const u of me.board || []) score += (u.atk || 0) + (u.hp || 0) * 0.9;
  for (const u of foe.board || []) score -= (u.atk || 0) + (u.hp || 0) * 0.9;
  score += ((me.hp || 0) + (me.armor || 0)) * 0.5 - ((foe.hp || 0) + (foe.armor || 0)) * 0.5;
  return score;
}
function greedyAction(st, side) {
  const acts = enumerateActions(st, side, { positions: false });
  if (acts.length <= 1) return { type: 'end' };
  let best = acts[0], bestV = -Infinity;
  for (const a of acts) {
    const sim = cloneState(st);
    try { applyAction(sim, side, a, null); } catch { continue; }
    let v = evalStateLocal(sim, side);
    if (sim.winner === side) v += 1e5; else if (sim.winner) v -= 1e5;
    if (v > bestV) { bestV = v; best = a; }
  }
  return best;
}
// 模型/score 操盘：部署权重静态胜率（staticWinProb）对候选动作打分，取最优；
// 不做 rollout 搜索，避免抢占 SoloStone 后台 CPU。异常回退贪心。
function modelAction(st, side) {
  try {
    const acts = enumerateActions(st, side, { positions: false });
    if (acts.length <= 1) return { type: 'end' };
    let best = acts[0], bestV = -Infinity;
    for (const a of acts) {
      const sim = cloneState(st);
      try { applyAction(sim, side, a, null); } catch { continue; }
      let v = staticWinProb(sim, side);
      if (sim.winner === side) v = 1; else if (sim.winner) v = 0;
      if (v > bestV) { bestV = v; best = a; }
    }
    return best && best.type ? best : { type: 'end' };
  } catch {
    return greedyAction(st, side);
  }
}

function playGame(deckA, deckB, controllerA, controllerB, seed) {
  const st = createBattle({
    heroId: deckA.heroId, enemyHeroId: deckB.heroId,
    playerDeck: deckA.cards, enemyDeck: deckB.cards, seed,
  });
  const ctrl = { player: controllerA === 'model' ? modelAction : greedyAction, enemy: controllerB === 'model' ? modelAction : greedyAction };
  let steps = 0;
  while (!st.winner && st.turn <= 44 && steps < 320) {
    const side = st.active;
    const aAct = ctrl[side](st, side);
    try { applyAction(st, side, aAct, null); } catch { break; }
    steps++;
    if (aAct.type === 'end') continue;
  }
  const winner = st.winner || 'draw';
  return { winner, turns: st.turn, steps, seed };
}

/** 引擎自对弈调度：每卡组与一个错开对手打 G 局 × 双向换边；顺序执行避免抢占 CPU。 */
function engineSelfPlay(decks, gamesPerMatchup, errors) {
  const n = decks.length;
  const stride = Math.max(1, Math.ceil(n / 2));
  const records = [];
  const perDeck = new Map();
  const t0 = Date.now();
  let games = 0, failures = 0;
  const pairSet = new Set();
  for (let i = 0; i < n; i++) {
    const j = (i + stride) % n;
    const key = [i, j].sort((a, b) => a - b).join('-');
    if (pairSet.has(key)) continue;
    pairSet.add(key);
    const A = decks[i], B = decks[j];
    for (let g = 0; g < gamesPerMatchup; g++) {
      const seed = 7_300_000 + games * 7 + i;
      try {
        // 第一局：A=greedy 座位 player，B=model 座位 enemy；第二局双向换边
        const r1 = playGame(A, B, 'greedy', 'model', seed);
        games++;
        recordResult(perDeck, records, A, B, 'greedy', 'model', r1, 'player');
        const r2 = playGame(B, A, 'model', 'greedy', seed + 1);
        games++;
        recordResult(perDeck, records, B, A, 'model', 'greedy', r2, 'enemy');
      } catch (e) {
        failures++;
        pushError(errors, 'engine-self-play', e);
      }
    }
  }
  const wallSec = round4((Date.now() - t0) / 1000);
  const summary = [...perDeck.entries()].map(([deckId, e]) => {
    const score = e.wins + 0.5 * e.draws;
    const ci = wilson(e.games, score);
    return {
      deckId, games: e.games, wins: e.wins, draws: e.draws,
      winrate: round4(e.games ? score / e.games : null),
      ci95: { lower: round4(ci.lower), upper: round4(ci.upper) },
      avgTurns: e.turns.length ? round4(mean(e.turns)) : null,
      vsGreedy: e.vsGreedy.games ? { games: e.vsGreedy.games, winrate: round4((e.vsGreedy.wins + 0.5 * e.vsGreedy.draws) / e.vsGreedy.games) } : null,
      vsModel: e.vsModel.games ? { games: e.vsModel.games, winrate: round4((e.vsModel.wins + 0.5 * e.vsModel.draws) / e.vsModel.games) } : null,
    };
  });
  summary.sort((a, b) => a.deckId.localeCompare(b.deckId));
  return { games, failures, wallSec, perDeck: summary, records: records.slice(0, 200) };
}

function recordResult(perDeck, records, A, B, ca, cb, r, seat) {
  // 以 A 视角记胜：seat=player 时 A 是 player；winner=player 则 A 胜
  const aWon = r.winner === seat;
  const draw = r.winner === 'draw';
  for (const [deck, sideCtrl, oppCtrl, view] of [
    [A, ca, cb, 'A'], [B, cb, ca, 'B'],
  ]) {
    if (!perDeck.has(deck.deckId)) perDeck.set(deck.deckId, { games: 0, wins: 0, draws: 0, turns: [], vsGreedy: { games: 0, wins: 0, draws: 0 }, vsModel: { games: 0, wins: 0, draws: 0 } });
    const e = perDeck.get(deck.deckId);
    e.games++;
    const myWon = view === 'A' ? aWon : !aWon;
    if (draw) e.draws++; else if (myWon) e.wins++;
    e.turns.push(r.turns);
    const myCtrl = view === 'A' ? ca : cb;
    const bucket = myCtrl === 'greedy' ? e.vsGreedy : e.vsModel;
    bucket.games++; if (draw) bucket.draws++; else if (myWon) bucket.wins++;
  }
  records.push({ deckA: A.deckId, deckB: B.deckId, controllerA: ca, controllerB: cb, seat, winner: r.winner, turns: r.turns, seed: r.seed });
}

// ---------------------------------------------------------------------------
// 里程碑构建
// ---------------------------------------------------------------------------
function timelinePath() { return path.join(MILE_DIR, 'timeline.json'); }
function deckListPath() { return path.join(MILE_DIR, 'decks.json'); }
function megaPath(N, ext) { return path.join(MILE_DIR, `mega-${N}.${ext}`); }

function loadTimeline() {
  const j = readJsonSafe(timelinePath(), { schema: 1, milestones: [] });
  if (!Array.isArray(j.milestones)) j.milestones = [];
  return j;
}

function buildMilestone(N, progress) {
  const errors = newErrors();
  const meta = {
    milestone: N,
    totalGames: progress.totalGames,
    sessionGames: progress.sessionGames,
    historicalGames: progress.historicalGames,
    generatedAt: new Date().toISOString(),
    progressSource: progress.source,
    running: progress.running,
    failures: progress.failures,
    window: milestoneWindow(N, progress.historicalGames),
    dataSources: {
      deckObs: 'training/v71/solo/deck-obs.jsonl',
      deckTruth: 'training/v71/solo/deck-truth/',
      obsStream: 'training/v71/solo/obs-stream/',
      deckDb: 'src/v5/deck-db.js',
      existingSoloStone: 'training/v72|v73/strength (只读聚合)',
    },
    method: {
      recognition: 'bayesBelief 后验，仅用对手公开已打出的牌；Top-1/Top-5 对多重集精确匹配的真值牌库评分。',
      selection: 'DECK_DB source ∈ {env, pro} × 原版 11 职业；env 优先，同来源按 deckId 哈希稳定排序，每职业取前 perHero。',
      leakage: 'truthOppDeck 仅作评测标签，不进入识别特征；不引入人工“强度/攻略”标签。',
    },
  };

  // 1) 卡组清单（固定规则，跨里程碑可比）
  let decks = [];
  try {
    decks = selectDecks(opts.perHero);
    fs.writeFileSync(deckListPath(), JSON.stringify({
      schema: 1,
      generatedAt: new Date().toISOString(),
      rule: `source ∈ {env, pro} × 原版 11 职业；env 优先，同来源按 deckId 哈希稳定排序，每职业前 ${opts.perHero}`,
      count: decks.length,
      decks,
    }, null, 2));
  } catch (e) { pushError(errors, 'deck-selection', e); }

  // 2) 样本（pooled 快照；内部 seed 与对局序号不可靠映射，不做逐时点切片）
  let samples = [];
  let windowStats = {
    pooled: true, sliced: false, loaded: 0, withTruth: 0, matchedDb: 0,
    seedRange: null, note: '',
  };
  try {
    const allSamples = loadSamples({});
    const truthAll = allSamples.filter((s) => s.hasTruth);
    samples = evenlySample(truthAll, opts.maxSamples);
    const seeds = truthAll.map((s) => s.seed).filter((x) => x != null).sort((a, b) => a - b);
    windowStats.loaded = allSamples.length;
    windowStats.withTruth = truthAll.length;
    windowStats.matchedDb = truthAll.filter((s) => s.trueDeckId).length;
    windowStats.seedRange = seeds.length ? [seeds[0], seeds[seeds.length - 1]] : null;
    windowStats.note = 'truth 标签为 pooled 快照，无法回溯各里程碑时点；早期里程碑的逐时点进步标注 retrospective unavailable。';
  } catch (e) { pushError(errors, 'sample-load', e); }

  const scored = samples;

  // 3) 识别评估
  let recognition = { byReveal: {}, overall: {}, byHero: {}, byDeck: {}, samples: 0 };
  try {
    const rows = scored.map((s) => ({ sample: s, reveal: revealSeries(s) }));
    recognition.samples = rows.length;
    recognition.byReveal = aggReveal(rows.map((r) => ({ reveal: r.reveal })));
    const last = rows.map((r) => r.reveal[r.reveal.length - 1]);
    recognition.overall = {
      samples: last.length,
      top1: last.length ? round4(mean(last.map((x) => x.top1))) : null,
      top5: last.length ? round4(mean(last.map((x) => x.top5))) : null,
      confidence: last.length ? round4(mean(last.map((x) => x.confidence))) : null,
      entropy: last.length ? round4(mean(last.map((x) => x.entropy))) : null,
    };
    const heroMap = new Map();
    for (const r of rows) {
      const h = r.sample.heroId;
      if (!heroMap.has(h)) heroMap.set(h, []);
      heroMap.get(h).push(r.reveal[r.reveal.length - 1]);
    }
    recognition.byHero = [...heroMap.entries()].map(([hero, arr]) => ({
      heroId: hero, samples: arr.length,
      top1: round4(mean(arr.map((x) => x.top1))),
      top5: round4(mean(arr.map((x) => x.top5))),
      confidence: round4(mean(arr.map((x) => x.confidence))),
    }));
    const deckMap = new Map();
    for (const s of scored) {
      if (!s.trueDeckId) continue;
      if (!deckMap.has(s.trueDeckId)) deckMap.set(s.trueDeckId, []);
      deckMap.get(s.trueDeckId).push(s);
    }
    recognition.byDeck = [...deckMap.entries()].map(([deckId, arr]) => {
      const last = arr.map((s) => {
        const rec = recognize(s.heroId, s.playedIds);
        return { top1: rec.ranked[0]?.deckId === deckId ? 1 : 0, top5: rec.ranked.slice(0, 5).some((r) => r.deckId === deckId) ? 1 : 0, confidence: rec.confidence };
      });
      return {
        deckId, samples: arr.length,
        top1: round4(mean(last.map((x) => x.top1))),
        top5: round4(mean(last.map((x) => x.top5))),
        confidence: round4(mean(last.map((x) => x.confidence))),
      };
    });
  } catch (e) { pushError(errors, 'recognition', e); }

  // 4) 结构识别（关键牌/曲线/组合）
  let structure = { overall: {}, byDeck: [] };
  try {
    const rows = scored.map((s) => ({ s, m: structureMetrics(s) }));
    const avg = (k) => rows.length ? round4(mean(rows.map((r) => r.m[k]).filter((x) => x != null))) : null;
    structure.overall = {
      samples: rows.length,
      keyCardRecall: avg('keyCardRecall'),
      curveMatch: avg('curveMatch'),
      comboRecall: avg('comboRecall'),
    };
    const dm = new Map();
    for (const r of rows) {
      if (!r.s.trueDeckId) continue;
      if (!dm.has(r.s.trueDeckId)) dm.set(r.s.trueDeckId, []);
      dm.get(r.s.trueDeckId).push(r.m);
    }
    structure.byDeck = [...dm.entries()].map(([deckId, arr]) => ({
      deckId, samples: arr.length,
      keyCardRecall: round4(mean(arr.map((x) => x.keyCardRecall).filter((x) => x != null))),
      curveMatch: round4(mean(arr.map((x) => x.curveMatch))),
      comboRecall: round4(mean(arr.map((x) => x.comboRecall).filter((x) => x != null))),
    }));
  } catch (e) { pushError(errors, 'structure', e); }

  // 5) 纯数据驱动强点分析
  let drivers = { cardLift: [], permutation: null, cooccurrence: null, probe: null, counterfactual: null };
  try { drivers.cardLift = cardLift(scored).slice(0, 25); } catch (e) { pushError(errors, 'card-lift', e); }
  try { drivers.permutation = permutationImportance(scored, Math.min(opts.maxSamples, 300)); } catch (e) { pushError(errors, 'permutation', e); }
  try { drivers.cooccurrence = cooccurrencePMI(scored); } catch (e) { pushError(errors, 'cooccurrence', e); }
  try { drivers.probe = embeddingProbe(scored); } catch (e) { pushError(errors, 'probe', e); }
  try { drivers.counterfactual = counterfactual(scored); } catch (e) { pushError(errors, 'counterfactual', e); }

  // 6) 对局胜率：现成 SoloStone 聚合 + JS 引擎自对弈
  let existing = { filesRead: 0, matchups: [] };
  try { existing = loadExistingSoloStone(); } catch (e) { pushError(errors, 'existing-solostone', e); }

  let engineGames = { games: 0, failures: 0, wallSec: 0, perDeck: [], skipped: false };
  if (opts.noEngineGames) {
    engineGames.skipped = true;
    engineGames.note = '--no-engine-games 已启用；未跑 JS 引擎自对弈。';
  } else {
    try { engineGames = engineSelfPlay(decks, opts.gamesPerMatchup, errors); }
    catch (e) { pushError(errors, 'engine-self-play', e); }
  }

  // 节奏条件胜率（按平均回合数分桶）
  let pace = { existing: [], engine: { avgTurns: null, perDeck: [] } };
  try {
    pace.existing = paceConditional(existing.matchups);
    const turns = engineGames.perDeck.flatMap((d) => (d.avgTurns == null ? [] : [d.avgTurns]));
    pace.engine.avgTurns = turns.length ? round4(mean(turns)) : null;
    pace.engine.perDeck = engineGames.perDeck.map((d) => ({ deckId: d.deckId, avgTurns: d.avgTurns, winrate: d.winrate }));
  } catch (e) { pushError(errors, 'pace', e); }

  // 7) 与上一里程碑 delta
  let delta = { previous: null, recognition: {}, structure: {}, note: '' };
  try {
    const prevPath = megaPath(N - 1, 'json');
    if (fs.existsSync(prevPath)) {
      const prev = readJsonSafe(prevPath, null);
      if (prev && prev.status === 'complete') {
        delta.previous = prev.meta.milestone;
        const a = recognition.overall, b = prev.recognition?.overall || {};
        delta.recognition = {
          top1: diff(a.top1, b.top1), top5: diff(a.top5, b.top5), confidence: diff(a.confidence, b.confidence),
        };
        const sa = structure.overall, sb = prev.structure?.overall || {};
        delta.structure = {
          keyCardRecall: diff(sa.keyCardRecall, sb.keyCardRecall),
          curveMatch: diff(sa.curveMatch, sb.curveMatch),
          comboRecall: diff(sa.comboRecall, sb.comboRecall),
        };
      } else {
        delta.note = '上一里程碑未完成或不可读；本里程碑为首个可考快照，早期进步不可回溯。';
      }
    } else {
      delta.note = '上一里程碑报告不存在（历史里程碑未采集快照）；retrospective unavailable。';
    }
  } catch (e) { pushError(errors, 'delta', e); }

  const report = {
    schema: 1,
    status: errors.length ? 'partial' : 'complete',
    meta,
    decks: {
      rule: `source ∈ {env, pro} × 11 职业；env 优先，同来源按 deckId 哈希排序，每职业前 ${opts.perHero}`,
      count: decks.length,
      decks,
    },
    windowStats,
    recognition,
    structure,
    drivers,
    winrate: {
      existingSoloStone: existing,
      engineSelfPlay: engineGames,
      pace,
    },
    delta,
    limitations: [
      '识别后验基于当前部署 belief 口径；公开观测不含对手手牌/牌库/奥秘身份，天然存在歧义。',
      'env/pro 卡组在 SoloStone 隐藏批次中的直接对局样本尚不足；引擎自对弈为 JS 引擎小样本，胜率带 Wilson 95% CI，不等同天梯真实胜率。',
      '历史 32k 局及未采集快照的早期里程碑无法回溯；逐时点进步以首个可考里程碑为基准。',
      '牌张贡献/共现/反事实均由样本统计算出，不引用人工攻略标签；小样本下排序不稳定。',
    ],
    errors,
  };
  return report;
}

function diff(a, b) {
  if (a == null || b == null) return null;
  return round4(a - b);
}

// ---------------------------------------------------------------------------
// 落盘
// ---------------------------------------------------------------------------
function writeReport(report) {
  const N = report.meta.milestone;
  const jsonPath = megaPath(N, 'json');
  const mdPath = megaPath(N, 'md');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(mdPath, renderMarkdown(report));
  return { jsonPath, mdPath };
}

function renderMarkdown(r) {
  const L = [];
  const m = r.meta;
  L.push(`# 里程碑 Mega-${m.milestone} · 天梯常见卡组理解报告`);
  L.push('');
  L.push(`- 生成时间：${m.generatedAt}`);
  L.push(`- 累计局数：${m.totalGames ?? '未知'}（会话 ${m.sessionGames ?? '?'} / 历史 ${m.historicalGames}）`);
  L.push(`- 进度来源：${m.progressSource}；运行中：${m.running}；后台失败数：${m.failures}`);
  L.push(`- 样本窗口 seed：${m.window.seedLo} ~ ${m.window.seedHi}`);
  L.push(`- 状态：${r.status}；错误子项：${r.errors.length}`);
  L.push('');
  const o = r.recognition.overall;
  L.push('## 识别总览（窗口末段公开观测）');
  L.push('');
  L.push(`| 样本 | Top-1 | Top-5 | 平均置信度 | 后验熵(bits) |`);
  L.push(`|---|---|---|---|---|`);
  L.push(`| ${o.samples ?? 0} | ${fmt(o.top1)} | ${fmt(o.top5)} | ${fmt(o.confidence)} | ${fmt(o.entropy)} |`);
  L.push('');
  L.push('### 逐揭示点');
  L.push('');
  L.push('| 揭示牌数 | 样本 | Top-1 | Top-5 | 置信度 | 熵 |');
  L.push('|---|---|---|---|---|---|');
  for (const n of REVEAL_POINTS) {
    const x = r.recognition.byReveal[n];
    if (!x) continue;
    L.push(`| ${n} | ${x.scored} | ${fmt(x.top1)} | ${fmt(x.top5)} | ${fmt(x.confidence)} | ${fmt(x.entropy)} |`);
  }
  L.push('');
  const s = r.structure.overall;
  L.push('## 结构识别');
  L.push('');
  L.push(`- 关键牌召回：${fmt(s.keyCardRecall)}；曲线匹配：${fmt(s.curveMatch)}；组合牌召回：${fmt(s.comboRecall)}（样本 ${s.samples}）`);
  L.push('');
  L.push('## 分职业识别');
  L.push('');
  L.push('| 职业 | 样本 | Top-1 | Top-5 | 置信度 |');
  L.push('|---|---|---|---|---|');
  for (const h of r.recognition.byHero) L.push(`| ${h.heroId} | ${h.samples} | ${fmt(h.top1)} | ${fmt(h.top5)} | ${fmt(h.confidence)} |`);
  L.push('');
  L.push('## 数据驱动强点（无人工先验）');
  L.push('');
  L.push('### 牌张后验关联 Top（lift）');
  L.push('');
  L.push('| 牌 | 稀有度 | 覆盖牌库 | 后验 | 先验 | lift |');
  L.push('|---|---|---|---|---|---|');
  for (const c of (r.drivers.cardLift || []).slice(0, 12)) L.push(`| ${c.name} | ${c.rarity} | ${c.decks} | ${fmt(c.posterior)} | ${fmt(c.prior)} | ${fmt(c.lift)} |`);
  L.push('');
  const pi = r.drivers.permutation;
  if (pi) {
    L.push(`### 置换重要性（基线 Top-1 ${fmt(pi.baseline)}）`);
    L.push('');
    L.push('| 牌 | 支持样本 | 打乱后 Top-1 | 下降 |');
    L.push('|---|---|---|---|');
    for (const f of (pi.features || []).slice(0, 12)) L.push(`| ${f.name} | ${f.support} | ${fmt(f.accuracy)} | ${fmt(f.drop)} |`);
    L.push('');
  }
  const co = r.drivers.cooccurrence;
  if (co && co.pairs.length) {
    L.push('### 共现 PMI Top');
    L.push('');
    L.push('| 牌 A | 牌 B | 支持牌库 | PMI | lift |');
    L.push('|---|---|---|---|---|');
    for (const p of co.pairs.slice(0, 12)) L.push(`| ${p.cardAName} | ${p.cardBName} | ${p.support} | ${fmt(p.pmi)} | ${fmt(p.lift)} |`);
    L.push('');
  }
  const pr = r.drivers.probe;
  if (pr) {
    L.push(`### Embedding 探针：原型准确率 ${fmt(pr.archetypeAccuracy)}；最近邻一致率 ${fmt(pr.neighborAgreement)}（牌库 ${pr.deckCount}）`);
    L.push('');
  }
  const cf = r.drivers.counterfactual;
  if (cf && cf.topVolatile.length) {
    L.push('### 反事实替换：识别最依赖的牌（移除后后验下降）');
    L.push('');
    L.push('| 牌库 | 牌 | 原始后验 | 替换后 | 下降 |');
    L.push('|---|---|---|---|---|');
    for (const v of cf.topVolatile.slice(0, 12)) L.push(`| ${v.deckId} | ${v.name} | ${fmt(v.baseProb)} | ${fmt(v.cfProb)} | ${fmt(v.drop)} |`);
    L.push('');
  }
  L.push('## 对局胜率');
  L.push('');
  const ex = r.winrate.existingSoloStone;
  L.push(`### 现成 SoloStone 头对头（只读聚合，${ex.filesRead} 个结果文件；职业级对照，非卡组级）`);
  L.push('');
  if (ex.matchups.length) {
    L.push('| 职业 | 对手策略 | 局数 | 胜率 | 95% CI | 平均回合 |');
    L.push('|---|---|---|---|---|---|');
    for (const x of ex.matchups.slice(0, 30)) L.push(`| ${x.hero} | ${x.opponent} | ${x.games} | ${fmt(x.winrate)} | ${fmt(x.ci95.lower)}~${fmt(x.ci95.upper)} | ${fmt(x.avgTurns)} |`);
  } else L.push('（无现成头对头记录）');
  L.push('');
  const eg = r.winrate.engineSelfPlay;
  L.push(`### JS 引擎自对弈小样本（${eg.games} 局，失败 ${eg.failures}，耗时 ${eg.wallSec}s）`);
  L.push('');
  if (eg.perDeck && eg.perDeck.length) {
    L.push('| 牌库 | 局数 | 胜率 | 95% CI | vs Greedy | vs Model | 平均回合 |');
    L.push('|---|---|---|---|---|---|---|');
    for (const x of eg.perDeck) L.push(`| ${x.deckId} | ${x.games} | ${fmt(x.winrate)} | ${fmt(x.ci95.lower)}~${fmt(x.ci95.upper)} | ${x.vsGreedy ? fmt(x.vsGreedy.winrate) : '–'} | ${x.vsModel ? fmt(x.vsModel.winrate) : '–'} | ${fmt(x.avgTurns)} |`);
  } else L.push('（未跑引擎自对弈）');
  L.push('');
  const pc = r.winrate.pace;
  if (pc) {
    L.push('### 节奏条件胜率（平均回合数分桶：快 ≤16 / 中 17–22 / 慢 >22）');
    L.push('');
    L.push('| 来源 | 节奏 | 局数 | 胜率 |');
    L.push('|---|---|---|---|');
    for (const b of pc.existing) L.push(`| 现成 SoloStone | ${b.pace} | ${b.games} | ${fmt(b.winrate)} |`);
    if (pc.engine.avgTurns != null) L.push(`| 引擎自对弈 | 整体 | ${eg.games} | 平均回合 ${fmt(pc.engine.avgTurns)} |`);
    L.push('');
  }
  L.push('## 与上一里程碑 delta');
  L.push('');
  if (r.delta.previous) {
    L.push(`- 对照 Mega-${r.delta.previous}：Top-1 ${fmt(r.delta.recognition.top1)}，Top-5 ${fmt(r.delta.recognition.top5)}，置信度 ${fmt(r.delta.recognition.confidence)}`);
    L.push(`- 结构：关键牌召回 ${fmt(r.delta.structure.keyCardRecall)}，曲线匹配 ${fmt(r.delta.structure.curveMatch)}，组合召回 ${fmt(r.delta.structure.comboRecall)}`);
  } else {
    L.push(`- ${r.delta.note}`);
  }
  L.push('');
  L.push('## 局限');
  for (const x of r.limitations) L.push(`- ${x}`);
  if (r.errors.length) {
    L.push('');
    L.push('## 失败子项（可重试）');
    for (const e of r.errors) L.push(`- [${e.subtask}] ${e.message}`);
  }
  return L.join('\n');
}

function fmt(x) { return x == null ? '–' : x; }

// ---------------------------------------------------------------------------
// timeline 汇总
// ---------------------------------------------------------------------------
function upsertTimeline(report) {
  const tl = loadTimeline();
  const m = report.meta;
  const eg = report.winrate.engineSelfPlay;
  const entry = {
    milestone: m.milestone,
    totalGames: m.totalGames,
    generatedAt: m.generatedAt,
    status: report.status,
    window: m.window,
    samples: report.windowStats,
    recognition: report.recognition.overall,
    structure: report.structure.overall,
    engineGames: { games: eg.games, failures: eg.failures, wallSec: eg.wallSec, perDeck: eg.perDeck },
    existingSoloStoneFiles: report.winrate.existingSoloStone.filesRead,
    pace: report.winrate.pace,
    byHero: report.recognition.byHero,
    byDeck: report.recognition.byDeck,
    delta: report.delta,
    errors: report.errors.map((e) => ({ subtask: e.subtask, message: e.message })),
  };
  const idx = tl.milestones.findIndex((x) => x.milestone === m.milestone);
  if (idx >= 0) tl.milestones[idx] = entry; else tl.milestones.push(entry);
  // 清理已无对应报告文件的陈旧条目（失败/删除的中间产物不进时间线）
  tl.milestones = tl.milestones.filter((x) => x.milestone === m.milestone || fs.existsSync(megaPath(x.milestone, 'json')));
  tl.milestones.sort((a, b) => a.milestone - b.milestone);
  tl.updatedAt = new Date().toISOString();
  fs.writeFileSync(timelinePath(), JSON.stringify(tl, null, 2));
  return tl;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function resolveTargets(progress) {
  const floorN = progress.totalGames != null ? Math.floor(progress.totalGames / 1_000_000) : 0;
  if (opts.milestone != null && !Number.isNaN(opts.milestone)) return { targets: [opts.milestone], floorN };
  if (opts.from != null && !Number.isNaN(opts.from)) return { targets: range(opts.from, floorN), floorN };
  // auto / watch：历史里程碑快照不可回溯，只生成最新达标里程碑；
  // 旧里程碑如需重算用 --milestone N / --from N 显式指定。
  const targets = [];
  if (floorN >= 1) targets.push(floorN);
  return { targets, floorN };
}
function range(a, b) { const out = []; for (let n = a; n <= b; n++) out.push(n); return out; }

function runOnce() {
  ensureDirs();
  const progress = getProgress();
  if (progress.totalGames == null) {
    console.error('[milestone] 无法读取训练进度（status/ledger/state 均缺失）。');
    process.exitCode = 2;
    return;
  }
  const { targets, floorN } = resolveTargets(progress);
  console.log(`[milestone] totalGames=${progress.totalGames} floor=${floorN} targets=${targets.join(',') || '(无)'}`);
  for (const N of targets) {
    const jsonPath = megaPath(N, 'json');
    if (!opts.force && fs.existsSync(jsonPath)) {
      const j = readJsonSafe(jsonPath, null);
      if (j && j.status === 'complete') { console.log(`[milestone] Mega-${N} 已完成，跳过（--force 重算）。`); continue; }
    }
    console.log(`[milestone] 构建 Mega-${N} ...`);
    const t0 = Date.now();
    let report;
    try {
      report = buildMilestone(N, progress);
      const { mdPath } = writeReport(report);
      upsertTimeline(report);
      console.log(`[milestone] Mega-${N} 完成：${report.status}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s，报告 ${mdPath}`);
    } catch (e) {
      pushError((report?.errors || []), 'fatal', e);
      console.error(`[milestone] Mega-${N} 致命错误：`, e);
    }
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  if (opts.watch) {
    const loop = () => {
      runOnce();
      setTimeout(loop, opts.intervalSec * 1000);
    };
    loop();
  } else {
    runOnce();
  }
}

// 供测试/其他脚本复用
export { buildMilestone, upsertTimeline, renderMarkdown, engineSelfPlay, selectDecks };
