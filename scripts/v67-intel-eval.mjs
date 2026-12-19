// KAMIDAI v6.7 · 对手卡组/手牌/威胁推断能力评测
// 指标：
//   - 对手第 N 张牌揭示后 Top-1 / Top-5 卡组命中率（deckId 命中）
//   - 后验熵（bits，按全部候选卡组概率）
//   - 整局卡组识别：top-1 精确命中率、card-level recall、Jaccard
//   - 信息价值 gap：同一批中局状态下，公开后验决策 vs 全知(oracle)决策 vs 随机决策的胜率差
// 数据源：优先 training/v67/ss-hidden-obs.jsonl（子任务 A 产出）；否则用我方引擎自动对局生成评测集。
// 全部推断只读公开信息；真实牌组/手牌只在评测评分与 oracle 对填时使用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, enumerateActions, applyAction, cloneState, other } from '../src/v5/engine.js';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { determinizeFromBelief } from '../src/v5/deck-intel.js';
import { bayesBelief, beliefEntropy, countOf, classPoolFallback } from '../src/v5/belief.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'training', 'v67');
const OBS_FILE = path.join(OUT_DIR, 'ss-hidden-obs.jsonl');

const GAMES = Math.max(20, Math.min(120, Number(process.argv[2] || 80)));
const REVEAL_POINTS = [1, 3, 5, 8, 12, 'all'];
const ROLLOUTS = Number(process.env.KAMIDAI_ROLLOUTS || 2);
const MAX_STEPS = 320;

// ---------------------------------------------------------------------------
// 本地轻量静态评估（不依赖 expert.js / ai.js，避免循环与隐藏信息）
// ---------------------------------------------------------------------------
function kwBonus(u) {
  const kw = u.kw || {};
  return (kw.taunt ? 0.8 : 0) + (kw.divineShield ? 1.0 : 0) + (kw.lifesteal ? 0.7 : 0)
    + (kw.poisonous ? 1.0 : 0) + (kw.windfury ? 0.8 : 0);
}

function evalStateLocal(st, side) {
  if (st.winner === side) return 1e6;
  if (st.winner === 'draw') return 0;
  if (st.winner) return -1e6;
  const me = st.players[side], foe = st.players[other(side)];
  let score = 0;
  for (const u of me.board || []) score += (u.atk || 0) * 1.0 + (u.hp || 0) * 0.9 + kwBonus(u);
  for (const u of foe.board || []) score -= (u.atk || 0) * 1.0 + (u.hp || 0) * 0.9 + kwBonus(u);
  score += ((me.hp || 0) + (me.armor || 0)) * 0.5 - ((foe.hp || 0) + (foe.armor || 0)) * 0.5;
  score += ((me.hand || []).length) * 0.15 - ((foe.hand || []).length) * 0.15;
  if (me.weapon) score += (me.weapon.atk || 0) * (me.weapon.dur || 0);
  if (foe.weapon) score -= (foe.weapon.atk || 0) * (foe.weapon.dur || 0);
  return score;
}

function greedyAction(st, side) {
  const acts = enumerateActions(st, side, { positions: false });
  if (acts.length <= 1) return { type: 'end' };
  let best = acts[0], bestV = -Infinity;
  for (const a of acts) {
    const sim = cloneState(st);
    try { applyAction(sim, side, a, null); } catch (e) { continue; }
    let v = evalStateLocal(sim, side);
    if (sim.winner === side) v += 1e5; else if (sim.winner) v -= 1e5;
    if (v > bestV) { bestV = v; best = a; }
  }
  return best;
}

/** 贪心策略推演到终局（或步数上限），返回 side 视角胜局 1 / 平 0.5 / 负 0。 */
function rolloutGreedy(st, side) {
  let steps = 0;
  while (!st.winner && st.turn <= 44 && steps < MAX_STEPS) {
    const now = st.active;
    const a = greedyAction(st, now);
    try { applyAction(st, now, a, null); } catch (e) { break; }
    steps++;
    if (a.type === 'end') continue;
  }
  if (st.winner === side) return 1;
  if (st.winner === 'draw') return 0.5;
  return 0;
}

// ---------------------------------------------------------------------------
// 隐藏区域对填（仅评测/oracle 使用；推断模块本身不读取这些字段）
// ---------------------------------------------------------------------------
function fillHandLike(st, hand, pool, keepCoin) {
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (!c || (keepCoin && c.cardId === 'coin')) continue;
    const id = pool.length ? pool.splice(Math.floor(Math.random() * pool.length), 1)[0] : pool[0];
    const card = V5_CARDS[id] || {};
    hand[i] = {
      uid: st.uid++, cardId: id, name: card.name || id, type: card.type || 'minion',
      cost: card.cost ?? 0, atk: card.atk || 0, hp: card.hp || card.dur || 1, kw: card.kw || {},
      effects: card.effects || [], upgraded: false,
    };
  }
}

/** Oracle：按真实牌组剩余多重集填对手手牌/牌库（评测专用，真实牌表只在这里使用）。 */
function oracleFill(st, side, trueCards, observed) {
  const foe = st.players[other(side)];
  const seen = countOf(observed);
  const deckCount = countOf(trueCards);
  const pool = [];
  for (const [id, dc] of deckCount) {
    const obs = Math.min(seen.get(id) || 0, dc);
    for (let k = 0; k < dc - obs; k++) pool.push(id);
  }
  fillHandLike(st, foe.hand, pool, true);
  fillHandLike(st, foe.deck, pool, false);
  foe.heroCard = null;
}

/** 随机先验填：职业/中立回退池随机（用于「无推断基线」）。 */
function randomFill(st, side) {
  const foe = st.players[other(side)];
  const fb = classPoolFallback(foe.heroId);
  const pool = [];
  for (let i = 0; i < foe.hand.length + foe.deck.length; i++) pool.push(fb[Math.floor(Math.random() * fb.length)]);
  fillHandLike(st, foe.hand, pool, true);
  fillHandLike(st, foe.deck, pool, false);
  foe.heroCard = null;
}

// ---------------------------------------------------------------------------
// 评测数据集生成
// ---------------------------------------------------------------------------
function pickDecks(i) {
  const list = DECK_DB.filter((d) => d && HS_HERO_IDS.includes(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20);
  const a = list[(i * 3 + 1) % list.length];
  let b = list[(i * 7 + 5) % list.length];
  if (b === a) b = list[(i * 7 + 6) % list.length];
  return { a, b };
}

/** 自动对局：记录对手打出牌序列与真实牌组；同时返回中局快照用于 gap 测量。 */
function generateGame(seed, i) {
  const { a, b } = pickDecks(i);
  const st = createBattle({
    heroId: a.heroId, enemyHeroId: b.heroId,
    playerDeck: a.cards, enemyDeck: b.cards, seed,
  });
  const trueDeck = b;
  const playedIds = [];
  const snapshots = [];
  let steps = 0;
  while (!st.winner && st.turn <= 44 && steps < MAX_STEPS) {
    const side = st.active;
    const before = (st.players[side].cardsPlayed || []).map((c) => (typeof c === 'string' ? c : c && c.cardId));
    const aAct = greedyAction(st, side);
    try { applyAction(st, side, aAct, null); } catch (e) { break; }
    steps++;
    if (side === 'enemy') {
      const after = (st.players.enemy.cardsPlayed || []).map((c) => (typeof c === 'string' ? c : c && c.cardId));
      for (const id of after) {
        if (id && id !== 'coin' && !before.includes(id) && !playedIds.includes(id)) playedIds.push(id);
      }
      // 中局快照：对手打出第 3、第 6 张时记录（用于 gap）
      if ((playedIds.length === 3 || playedIds.length === 6) && snapshots.length < 2) {
        snapshots.push(cloneState(st));
      }
    }
  }
  return {
    heroId: trueDeck.heroId,
    trueDeckId: trueDeck.id,
    trueCards: trueDeck.cards.slice(),
    playedIds,
    snapshots,
    winner: st.winner || 'draw',
  };
}

// raw HS id（如 CS2_106）→ 内部卡 id 反查表
const HS_ID_TO_INTERNAL = new Map();
for (const c of V5_CARD_LIST) {
  if (c.hsId) HS_ID_TO_INTERNAL.set(String(c.hsId).toUpperCase(), c.id);
}
function normCardId(raw) {
  if (!raw) return null;
  if (V5_CARDS[raw]) return raw;
  return HS_ID_TO_INTERNAL.get(String(raw).toUpperCase()) || null;
}
function normHero(cls) {
  const s = String(cls || '').toLowerCase();
  return HS_HERO_IDS.includes(s) ? s : s;
}

/** 卡牌规范键：优先 hsId 大写（消除 core/非 core 变体差异），回退内部 id。 */
function canonId(id) {
  if (!id) return null;
  const c = V5_CARDS[id];
  return (c && c.hsId && String(c.hsId).toUpperCase()) || id;
}

/** 按卡牌多重集（规范键）在 DECK_DB 中匹配真实牌组；未命中返回 null（库外构筑，仅做卡牌覆盖率评估）。 */
function matchDeckId(trueCards) {
  if (!trueCards.length) return null;
  const key = countOf(trueCards.map(canonId));
  for (const d of DECK_DB) {
    if (!Array.isArray(d.cards)) continue;
    const dc = countOf(d.cards.map(canonId));
    if (dc.size !== key.size) continue;
    let ok = true;
    for (const [id, n] of key) {
      if ((dc.get(id) || 0) !== n) { ok = false; break; }
    }
    if (ok) return d.id;
  }
  return null;
}

function loadObsJsonl() {
  if (!fs.existsSync(OBS_FILE)) return null;
  const byGame = new Map();
  for (const l of fs.readFileSync(OBS_FILE, 'utf8').split('\n').filter((x) => x.trim())) {
    let j;
    try { j = JSON.parse(l); } catch (e) { continue; }
    if (!j || !j.gameId) continue;
    if (!byGame.has(j.gameId)) byGame.set(j.gameId, []);
    byGame.get(j.gameId).push(j);
  }
  const out = [];
  for (const [gameId, bag] of byGame) {
    const rec = bag[bag.length - 1];
    const truth = rec.truth || {};
    const opp = (rec.obs && rec.obs.opponent) || {};
    // opponentPlayed / played 按决策记录分布在不同条目里，跨记录聚合并按回合排序去重
    const playByTurn = new Map();
    for (const r of bag) {
      const t = r.truth || {};
      const o = (r.obs && r.obs.opponent) || {};
      for (const x of (t.opponentPlayed || [])) {
        const id = typeof x === 'string' ? x : x && x.id;
        if (!id) continue;
        playByTurn.set(id, Math.min(playByTurn.has(id) ? playByTurn.get(id) : 1e9, x.turn || 0));
      }
      for (const id of (o.played || [])) {
        if (id && !playByTurn.has(id)) playByTurn.set(id, 0);
      }
    }
    const playedIds = [...playByTurn.entries()]
      .sort((a, b) => a[1] - b[1])
      .map(([id]) => normCardId(id))
      .filter(Boolean);
    const trueCards = (truth.opponentDeck || []).map(normCardId).filter(Boolean);
    const heroId = normHero(opp.heroClass || (rec.obs && rec.obs.self && rec.obs.self.heroClass));
    out.push({
      gameId, heroId,
      trueDeckId: matchDeckId(trueCards),
      trueCards, playedIds,
      snapshots: [],
      winner: rec.winner || 'draw',
    });
  }
  return out.length ? out : null;
}

// ---------------------------------------------------------------------------
// 推断质量指标
// ---------------------------------------------------------------------------
function setOf(ids) { return new Set((ids || []).map(canonId).filter((x) => x && x !== 'COIN')); }

function deckPrediction(heroId, observed) {
  const belief = bayesBelief(heroId, observed);
  const all = belief.allDecks || belief.decks || [];
  const top = all[0] || null;
  return { belief, all, top, entropy: beliefEntropy(all) };
}

function scoreAtReveal(sample, n) {
  const observed = sample.playedIds.slice(0, n);
  const { all, top, entropy } = deckPrediction(sample.heroId, observed);
  const trueSet = setOf(sample.trueCards);
  let top1 = 0, top5 = 0, recall = 0, jaccard = 0, exact = 0;
  if (sample.trueDeckId) {
    const ids = all.map((d) => d.deckId);
    top1 = ids[0] === sample.trueDeckId ? 1 : 0;
    top5 = ids.slice(0, 5).includes(sample.trueDeckId) ? 1 : 0;
    exact = top1;
  }
  if (top && trueSet.size) {
    const predSet = setOf(top.cards);
    let inter = 0;
    for (const id of trueSet) if (predSet.has(id)) inter++;
    recall = inter / trueSet.size;
    jaccard = inter / (trueSet.size + predSet.size - inter || 1);
  }
  return { top1, top5, entropy, recall, jaccard, exact, n: observed.length };
}

function aggregate(rows) {
  const avg = (k) => rows.length ? rows.reduce((a, r) => a + r[k], 0) / rows.length : 0;
  return {
    games: rows.length,
    top1: +avg('top1').toFixed(4),
    top5: +avg('top5').toFixed(4),
    entropy: +avg('entropy').toFixed(4),
    accuracy: +avg('exact').toFixed(4),
    recall: +avg('recall').toFixed(4),
    jaccard: +avg('jaccard').toFixed(4),
  };
}

// ---------------------------------------------------------------------------
// 信息价值 gap：belief vs oracle vs random 的中局推演胜率
// ---------------------------------------------------------------------------
function measureGap(samples) {
  const snaps = [];
  for (const s of samples) {
    for (const snap of s.snapshots) snaps.push({ state: snap, sample: s });
  }
  // 若无快照（jsonl 数据），从对局末段补造：跳过，gap 仅基于可用快照
  if (!snaps.length) {
    return { snapshots: 0, beliefWinrate: null, oracleWinrate: null, randomWinrate: null,
      gapOracleBelief: null, inferenceValue: null, note: '当前数据源无中局快照，未测量决策胜率 gap；仅给出推断质量指标。' };
  }
  let bel = 0, ora = 0, rnd = 0, n = 0;
  for (const { state, sample } of snaps) {
    for (let r = 0; r < ROLLOUTS; r++) {
      // 公开后验决策
      const sB = cloneState(state);
      determinizeFromBelief(sB, 'player', Math.random);
      bel += rolloutGreedy(sB, 'player');
      // 全知 oracle 决策（真实牌表只在此处使用）
      const sO = cloneState(state);
      oracleFill(sO, 'player', sample.trueCards, sample.playedIds);
      ora += rolloutGreedy(sO, 'player');
      // 随机先验决策（无推断基线）
      const sR = cloneState(state);
      randomFill(sR, 'player');
      rnd += rolloutGreedy(sR, 'player');
      n++;
    }
  }
  const beliefWinrate = +(bel / n).toFixed(4);
  const oracleWinrate = +(ora / n).toFixed(4);
  const randomWinrate = +(rnd / n).toFixed(4);
  return {
    snapshots: snaps.length, rollouts: ROLLOUTS,
    beliefWinrate, oracleWinrate, randomWinrate,
    gapOracleBelief: +(oracleWinrate - beliefWinrate).toFixed(4),
    inferenceValue: +(beliefWinrate - randomWinrate).toFixed(4),
    note: '贪心静态策略推演到终局的小样本胜率；oracle 为真实牌表对填的上界，belief 为公开后验确定化，random 为职业回退池随机。gap 为推断质量代理指标，不等同天梯真实胜率。',
  };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const t0 = Date.now();
  const obs = loadObsJsonl();
  const source = obs ? 'ss-hidden-obs.jsonl + auto-generated battles' : 'auto-generated battles';
  // 内部引擎对局：真实牌组取自 DECK_DB，用于 deckId 命中指标；jsonl 对局按卡牌覆盖率评估
  const internal = [];
  const INTERNAL = Math.max(20, Math.min(GAMES, 40));
  for (let i = 0; i < INTERNAL; i++) {
    internal.push(generateGame((7100017 + i * 104729) >>> 0, i));
  }
  const samples = [...(obs || []), ...internal];
  const dbMatched = samples.filter((s) => s.trueDeckId).length;
  // 中局快照只来自内部对局（jsonl 不含隐藏状态），gap 测量用内部批次
  const gapBatch = internal;
  console.log(`[v67-intel-eval] 数据源：${source} | jsonl ${obs ? obs.length : 0} + 内部 ${internal.length} = ${samples.length}（库内匹配 ${dbMatched}）| 推演局/快照：${ROLLOUTS}`);

  const rowsFor = (list, p) => list.map((s) => {
    const n = p === 'all' ? s.playedIds.length : Math.min(p, s.playedIds.length);
    return scoreAtReveal(s, n);
  });
  const byPoint = {};
  const bySource = { obs: {}, internal: {} };
  for (const p of REVEAL_POINTS) {
    const key = p === 'all' ? 'all' : `N=${p}`;
    byPoint[key] = aggregate(rowsFor(samples, p));
    bySource.obs[key] = aggregate(rowsFor(obs || [], p));
    bySource.internal[key] = aggregate(rowsFor(internal, p));
  }

  const gap = measureGap(gapBatch);

  // 整局结束前（all）汇总
  const final = byPoint['all'];

  const report = {
    at: new Date().toISOString(),
    source,
    games: samples.length,
    dbMatchedDecks: dbMatched,
    revealPoints: REVEAL_POINTS.map((p) => (p === 'all' ? 'all' : `N=${p}`)),
    byPoint,
    bySource,
    final,
    gap,
    method: {
      posterior: '贝叶斯后验：先验按卡组来源加权，似然按已见牌稀有度/职业/key card 匹配与未命中惩罚；传说牌重复出现近似排除。',
      handDistribution: '候选卡组后验加权的未打出牌池，按手牌/牌库公开张数约束，传说牌限 1 张；返回槽位概率与期望数量 Top-N。',
      threats: 'AOE/直伤/奥秘/场面展开分类，概率基于后验未打出牌槽位概率与手牌张数近似，伤害取卡牌标称值。',
      determinization: 'determinizeFromBelief 按后验采样候选牌组，扣除已公开牌后填充对手手牌/牌库/奥秘，张数不变；不读取真实隐藏字段。',
      metrics: {
        top1: '真实 deckId 出现在后验第 1 位',
        top5: '真实 deckId 出现在后验前 5 位',
        entropy: '-Σ p·log2 p（bits，全部候选卡组）',
        accuracy: 'top-1 与真实 deckId 完全一致的比例',
        recall: '真实牌组独有卡牌被 top-1 预测牌组包含的 card-level 召回',
        jaccard: '真实牌组与 top-1 预测牌组独有卡牌集合的 Jaccard',
        gapOracleBelief: 'oracle 全知推演胜率 − 公开后验推演胜率',
        inferenceValue: '公开后验推演胜率 − 随机先验推演胜率',
      },
    },
    elapsedMs: Date.now() - t0,
  };

  fs.writeFileSync(path.join(OUT_DIR, 'intel-eval.json'), JSON.stringify(report, null, 2));

  // Markdown 报告
  const rowsMd = Object.entries(byPoint).map(([k, v]) =>
    `| ${k} | ${v.top1} | ${v.top5} | ${v.entropy} | ${v.accuracy} | ${v.recall} | ${v.jaccard} |`).join('\n');
  const rowsSource = (src) => Object.entries(bySource[src]).map(([k, v]) =>
    `| ${k} | ${v.top1} | ${v.top5} | ${v.entropy} | ${v.accuracy} | ${v.recall} | ${v.jaccard} |`).join('\n');
  const md = `# KAMIDAI v6.7 推断能力评测报告

- 生成时间：${report.at}
- 数据源：${source}（${samples.length} 局，其中 ${dbMatched} 局真实牌组匹配到 DECK_DB）
- 推演设置：每快照 ${ROLLOUTS} 局贪心推演；上限 ${MAX_STEPS} 步

## 卡组识别指标（按揭示点数聚合）

| 揭示点 | Top-1 命中 | Top-5 命中 | 后验熵(bits) | 精确识别率 | Card recall | Jaccard |
|---|---|---|---|---|---|---|
${rowsMd}

### 内部引擎对局（真实牌组取自 DECK_DB，deckId 命中有效）

| 揭示点 | Top-1 | Top-5 | 熵(bits) | 精确识别率 | recall | Jaccard |
|---|---|---|---|---|---|---|
${rowsSource('internal')}

### jsonl 对局（库外构筑，deckId 命中不适用，仅卡牌覆盖率）

| 揭示点 | Top-1 | Top-5 | 熵(bits) | 精确识别率 | recall | Jaccard |
|---|---|---|---|---|---|---|
${rowsSource('obs')}

## 信息价值 gap（中局推演胜率）

| 口径 | 数值 |
|---|---|
| 公开后验 belief 胜率 | ${gap.beliefWinrate ?? '—'} |
| 全知 oracle 胜率（上界） | ${gap.oracleWinrate ?? '—'} |
| 随机先验 random 胜率 | ${gap.randomWinrate ?? '—'} |
| gap（oracle − belief） | ${gap.gapOracleBelief ?? '—'} |
| 推断价值（belief − random） | ${gap.inferenceValue ?? '—'} |

> ${gap.note}

## 口径说明

- **Top-1/Top-5**：真实牌组 deckId 在后验排序中的命中位置；真实牌组不在 DECK_DB 时（合成牌组），按同职业 + 共享卡牌覆盖率评估，不计 deckId 命中。
- **后验熵**：-Σ p·log2 p（bits），覆盖全部同职业候选卡组（非仅 Top-K）。
- **精确识别率**：top-1 预测牌组与真实牌组 deckId 完全一致的比例。
- **Card recall / Jaccard**：真实牌组独有卡牌集合与 top-1 预测牌组独有卡牌集合的召回与交并比。
- **威胁概率**：基于后验未打出牌的槽位概率与手牌公开张数近似，未读取对手真实手牌；直伤/AOE 伤害取卡牌标称值。
- **局限**：贪心静态策略强度有限，胜率 gap 为推断质量代理指标；先验受 DECK_DB 覆盖度限制，库外构筑只能给职业级先验；随机性/发现类牌的手牌分布为期望近似，不含条件概率。

## 产物

- training/v67/intel-eval.json：完整指标与方法口径
- training/v67/intel-report.md：本报告
`;
  fs.writeFileSync(path.join(OUT_DIR, 'intel-report.md'), md);

  console.log('[v67-intel-eval] 指标：');
  for (const [k, v] of Object.entries(byPoint)) {
    console.log(`  ${k}: Top1=${v.top1} Top5=${v.top5} 熵=${v.entropy} recall=${v.recall} Jaccard=${v.jaccard}`);
  }
  console.log(`  gap(oracle-belief)=${gap.gapOracleBelief} | 推断价值(belief-random)=${gap.inferenceValue}`);
  console.log('[saved] training/v67/intel-eval.json, training/v67/intel-report.md');
}

main();
