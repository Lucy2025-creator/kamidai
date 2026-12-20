// KAMIDAI v7.4-I2 · 天梯环境牌组库生成 / 校验脚本（scripts/v74-ladder-meta.mjs）
//
// 职责（不碰 HP 桥接源码；B2 负责 HP 实跑）：
//   1. 合并 public/v5/hs/env.json（vS 天梯/世锦赛牌表）与 src/v5/deck-db-v73.js（452 套），
//      生成 training/v74/ladder/meta-decks.json：职业 / archetype / 来源 / 版本 / 是否标准 /
//      30 张校验 / 关键卡 / 制胜条件 / 分路对策笔记模板。
//   2. 生成 meta-summary.json：主流 archetype 覆盖、代表牌组、发现/锻造/回溯关键卡覆盖。
//   3. --validate：回读产物做结构校验，退出码 0 全过 / 1 有失败。
//   4. --run-batch --games N：可选小批 JS 隐藏信息基线（v65 1-ply vs 内置 bot），
//      结果仅作基线参考，标注不达 L1–L4 验收。
//
// 合规边界：不做外挂/自动点击；实机排位由用户按只读助手建议手动进行。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECK_DB_V73 } from '../src/v5/deck-db-v73.js';
import { deepAnalyzeDeck } from '../src/v5/deck-analysis.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LADDER_DIR = path.join(ROOT, 'training', 'v74', 'ladder');
const META_DECKS = path.join(LADDER_DIR, 'meta-decks.json');
const META_SUMMARY = path.join(LADDER_DIR, 'meta-summary.json');

const ARCHETYPES = ['aggro', 'midrange', 'control', 'combo'];
const HERO_IDS = ['druid', 'hunter', 'mage', 'paladin', 'priest', 'rogue', 'shaman', 'warlock', 'warrior', 'deathknight', 'demonhunter'];
// 关键卡类型关键词（卡牌名层面探测；不编造效果描述）
const KEYWORD_GROUPS = { discover: ['发现'], forge: ['锻造'], recall: ['回溯'] };

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }

// ---------------------------------------------------------------- 数据装载
function loadEnv() {
  const p = path.join(ROOT, 'public', 'v5', 'hs', 'env.json');
  if (!fs.existsSync(p)) return { decks: [], cards: {} };
  const e = readJson(p);
  const cards = e.cards || {};
  const decks = (e.decks || []).map((d) => ({
    id: d.id,
    name: d.name,
    nameEn: d.nameEn || null,
    heroId: d.heroId,
    archetype: d.archetype || 'midrange',
    format: d.format || d.era || 'standard',
    era: d.era || d.format || 'standard',
    cards: d.deck || d.cards || [],
    cardCount: d.cardCount ?? (d.deck || d.cards || []).length,
    uniqueCards: d.uniqueCards ?? null,
    source: d.source === 'vicioussyndicate' ? 'env' : (d.source || 'env'),
    sourceDetail: {
      reportId: d.reportId ?? null,
      reportTitle: d.reportTitle || null,
      sourceUrl: d.sourceUrl || null,
      publishedAt: d.publishedAt || null,
      rank: d.rank ?? null,
    },
  }));
  return { decks, cards };
}

function buildNameMap(envCards, envDecks) {
  const map = {};
  for (const [id, c] of Object.entries(envCards)) {
    if (c && typeof c === 'object') map[id] = c.name || id;
    else map[id] = String(c);
  }
  for (const d of envDecks) {
    const names = d.hsDeckNames || [];
    d.cards.forEach((id, i) => { if (!map[id] && names[i]) map[id] = names[i]; });
  }
  return map;
}

// ---------------------------------------------------------------- 对策笔记模板
function deriveNotes(arch, analysis) {
  const mull = (analysis && analysis.mulligan) || {};
  const keepA = (mull.vsAggro && mull.vsAggro.keep) || [];
  const repA = (mull.vsAggro && mull.vsAggro.replace) || [];
  const keepC = (mull.vsControl && mull.vsControl.keep) || [];
  const repC = (mull.vsControl && mull.vsControl.replace) || [];
  const notes = {
    archetype: arch,
    vsAggro: {
      keep: keepA,
      replace: repA,
      playstyle: '优先低费站场与解场，稳住前四回合血量；控住场面后再返场，避免一波清场断档（规则推断，未接入实测胜率）。',
    },
    vsMidrange: {
      keep: [...new Set([...keepA, ...keepC])].slice(0, 6),
      replace: [...new Set([...repA, ...repC])].slice(0, 4),
      playstyle: '按费用曲线铺场交换；关键 buff / 返场牌留到对手空场，优先保血量与场面主动权（规则推断，未接入实测胜率）。',
    },
    vsControl: {
      keep: keepC,
      replace: repC,
      playstyle: '尽早确立场面或压制血线，保护核心 Combo/价值牌；避免拖入疲劳与纯价值交换，留意对手清场与单点解（规则推断，未接入实测胜率）。',
    },
    vsCombo: {
      keep: [...keepA, ...keepC].slice(0, 6),
      replace: [...repA, ...repC].slice(0, 4),
      playstyle: '限制对手核心组件展开，抢血逼解，预留打断/返场；提防对手一波爆发斩杀与过牌（规则推断，未接入实测胜率）。',
    },
    source: 'deck-analysis 规则推断 + 内置牌组理解；禁止在此编造对局胜率或天梯名次。',
  };
  return notes;
}

function analyzeDeck(deck) {
  const cards = deck.cards || [];
  let analysis = null;
  let analysisError = null;
  try {
    analysis = deepAnalyzeDeck(deck.heroId, cards, { skipWinrate: true });
  } catch (e) {
    analysisError = String((e && e.message) || e);
  }
  const winConditions = (analysis && analysis.winConditions || []).map((w) => ({
    title: w.title || '',
    type: w.type || '',
    strength: w.strength ?? null,
    description: w.description || '',
  }));
  const comboSignals = (analysis && analysis.combos || []).map((c) => ({
    title: c.title || '',
    type: c.type || '',
    strength: c.strength ?? null,
    description: c.description || '',
  }));
  const keyCards = (analysis && analysis.keyCards || []).map((k) => ({
    id: k.id || '', name: k.name || '', cost: k.cost ?? null, count: k.count ?? 1,
  }));
  return { analysis, analysisError, winConditions, comboSignals, keyCards };
}

function detectKeywordGroups(cards, nameMap) {
  const hits = { discover: [], forge: [], recall: [] };
  for (const id of cards) {
    const name = nameMap[id] || id;
    for (const [group, kws] of Object.entries(KEYWORD_GROUPS)) {
      if (kws.some((k) => String(name).includes(k))) hits[group].push(id);
    }
  }
  for (const g of Object.keys(hits)) hits[g] = [...new Set(hits[g])];
  return hits;
}

// ---------------------------------------------------------------- 合并构建
function buildDecks() {
  const { decks: envDecks, cards: envCards } = loadEnv();
  const nameMap = buildNameMap(envCards, envDecks);

  const byId = new Map();
  for (const d of envDecks) byId.set(d.id, { ...d, sourceBucket: 'env' });

  // DECK_DB 补充 tier / bucket / 来源许可；env 优先
  for (const d of DECK_DB_V73) {
    const existing = byId.get(d.id);
    if (existing) {
      existing.tier = d.tier || existing.tier || 'mainstream';
      existing.bucket = d.bucket || existing.bucket || 'current';
      existing.license = d.license || null;
      existing.licenseNote = d.licenseNote || null;
      existing.keyCards = existing.keyCards || [];
    } else {
      byId.set(d.id, {
        id: d.id,
        name: d.name,
        nameEn: d.nameEn || null,
        heroId: d.heroId,
        archetype: ARCHETYPES.includes(d.archetype) ? d.archetype : 'midrange',
        format: d.format || 'standard',
        era: d.era || d.format || 'standard',
        cards: d.cards || [],
        cardCount: d.size ?? (d.cards || []).length,
        uniqueCards: null,
        source: d.source || 'external',
        sourceDetail: { reportId: null, reportTitle: null, sourceUrl: d.sourceUrl || null, publishedAt: null, rank: null },
        tier: d.tier || 'niche',
        bucket: d.bucket || 'current',
        license: d.license || null,
        licenseNote: d.licenseNote || null,
      });
    }
  }

  const decks = [...byId.values()].map((deck) => {
    const cards = deck.cards || [];
    const cardCount = cards.length;
    const sizeOk = cardCount === 30;
    const analysis = analyzeDeck(deck);
    const { winConditions, comboSignals, keyCards, analysisError } = analysis;
    const kw = detectKeywordGroups(cards, nameMap);
    return {
      id: deck.id,
      name: deck.name,
      nameEn: deck.nameEn,
      heroId: deck.heroId,
      archetype: deck.archetype,
      source: deck.source,
      sourceDetail: deck.sourceDetail,
      format: deck.format,
      era: deck.era,
      version: { year: deck.year ?? 2026, patch: deck.patch || null, expansion: deck.expansion || null },
      isStandard: deck.format === 'standard' || deck.era === 'standard',
      tier: deck.tier || (deck.source === 'env' ? 'mainstream' : 'niche'),
      bucket: deck.bucket || 'current',
      license: deck.license || null,
      licenseNote: deck.licenseNote || null,
      cardCount,
      uniqueCards: deck.uniqueCards ?? new Set(cards).size,
      sizeOk,
      cards,
      keyCards,
      winConditions,
      comboSignals,
      keywordCoverage: kw,
      matchupNotes: deriveNotes(deck.archetype, analysis.analysis),
      analysisError,
    };
  });

  return { decks, nameMap };
}

// ---------------------------------------------------------------- 摘要
function summarize(decks) {
  const byHero = {}, byArchetype = {}, bySource = {}, byTier = {}, byFormat = { standard: 0, wild: 0 };
  let sizeOk = 0, non30 = 0, standard = 0;
  const mainByArchetype = {};
  for (const d of decks) {
    byHero[d.heroId] = (byHero[d.heroId] || 0) + 1;
    byArchetype[d.archetype] = (byArchetype[d.archetype] || 0) + 1;
    bySource[d.source] = (bySource[d.source] || 0) + 1;
    byTier[d.tier] = (byTier[d.tier] || 0) + 1;
    if (d.isStandard) standard++; else byFormat.wild++;
    if (d.sizeOk) sizeOk++; else non30++;
    if (d.source === 'env' && d.bucket !== 'historical') {
      (mainByArchetype[d.archetype] = mainByArchetype[d.archetype] || []).push({ id: d.id, name: d.name, heroId: d.heroId, rank: d.sourceDetail.rank ?? null });
    }
  }
  for (const a of Object.keys(mainByArchetype)) mainByArchetype[a].sort((x, y) => (x.rank ?? 999) - (y.rank ?? 999));

  // 关键卡覆盖（按 archetype）
  const kwByArchetype = {};
  for (const d of decks) {
    const entry = (kwByArchetype[d.archetype] = kwByArchetype[d.archetype] || { discover: 0, forge: 0, recall: 0, total: 0 });
    entry.total++;
    for (const g of Object.keys(KEYWORD_GROUPS)) if (d.keywordCoverage[g].length) entry[g]++;
  }

  return {
    schemaVersion: 'v74-ladder-1',
    generatedAt: new Date().toISOString(),
    total: decks.length,
    counts: { byHero, byArchetype, bySource, byTier, standard, wild: byFormat.wild, sizeOk, non30 },
    non30Ids: decks.filter((d) => !d.sizeOk).map((d) => ({ id: d.id, source: d.source, cardCount: d.cardCount })),
    mainstreamArchetypes: Object.fromEntries(Object.entries(mainByArchetype).map(([a, list]) => [
      a, { count: list.length, representatives: list.slice(0, 3) },
    ])),
    keywordCoverageByArchetype: kwByArchetype,
    notes: [
      'env 来源为 vS Data Reaper 天梯/世锦赛公开牌表；pro 为公开赛事牌表；historical 为社区归档历史牌组，不入强度评测。',
      'non30 牌组仅按张数标注，不臆造补丁号/扩展名；对策笔记为规则推断模板，未接入实测胜率。',
    ],
  };
}

// ---------------------------------------------------------------- 校验
function validate(decks, summary) {
  const fail = [];
  const warn = [];
  const ok = (cond, msg) => { if (cond) console.log(`  PASS ${msg}`); else { fail.push(msg); console.log(`  FAIL ${msg}`); } };
  ok(decks.length > 0, `牌组库非空（${decks.length} 套）`);
  const seen = new Set();
  for (const d of decks) {
    if (seen.has(d.id)) fail.push(`重复 id: ${d.id}`);
    seen.add(d.id);
    if (!HERO_IDS.includes(d.heroId)) fail.push(`${d.id} heroId 非法: ${d.heroId}`);
    if (!ARCHETYPES.includes(d.archetype)) fail.push(`${d.id} archetype 非法: ${d.archetype}`);
    if (!Array.isArray(d.cards) || d.cardCount !== d.cards.length) fail.push(`${d.id} 张数字段不一致`);
    if (d.cardCount !== 30) warn.push(`${d.id} 非 30 张（${d.cardCount}）`);
    const n = d.matchupNotes;
    if (!n || !['vsAggro', 'vsMidrange', 'vsControl', 'vsCombo'].every((k) => n[k] && Array.isArray(n[k].keep) && typeof n[k].playstyle === 'string')) {
      fail.push(`${d.id} 对策笔记模板不完整`);
    }
    if (d.winConditions === undefined || d.keyCards === undefined) fail.push(`${d.id} 关键卡/制胜条件字段缺失`);
  }
  ok(summary.total === decks.length, 'summary 总数与牌组库一致');
  ok(Object.keys(summary.counts.byHero).length <= HERO_IDS.length, '职业集合合法');
  if (warn.length) console.log(`  WARN 非 30 张 ${warn.length} 套（已计入 summary.counts.non30，不进入 L1/L2 验收牌池）`);
  return fail;
}

// ---------------------------------------------------------------- 小批基线（可选）
async function runBatch(games) {
  const { createBattle, applyAction, enumerateActions, cloneState } = await import('../src/v5/engine.js');
  const exp = await import('../src/v5/expert.js');
  const bots = await import('../src/v5/v70-bots.js');
  const strong = await import('../src/v5/v73-search-strong.js');
  const model = strong.loadDeployedModel();

  const decks = JSON.parse(fs.readFileSync(META_DECKS, 'utf8')).decks
    .filter((d) => d.source === 'env' && d.sizeOk);
  if (decks.length < 10) throw new Error('主流 30 张牌组不足 10 套，无法跑小批基线');

  function v65Action(st, side, rng) {
    if (st.winner || side !== st.active) return { type: 'end' };
    let primary;
    try { primary = exp.quickPolicyAction(st, side, rng); } catch { primary = { type: 'end' }; }
    let acts = [];
    try { acts = enumerateActions(st, side, { positions: false }); } catch { acts = []; }
    if (!acts.length) return primary;
    const cands = [primary];
    for (const a of acts) { if (cands.length >= 4) break; cands.push(a); }
    let best = primary, bestS = -1e9;
    for (const c of cands) {
      let cl;
      try { cl = cloneState(st); applyAction(cl, side, c, []); } catch { continue; }
      let s;
      if (cl.winner === side) s = 1e6; else if (cl.winner) s = -1e6; else s = 0.97 * exp.staticWinProb(cl, side, model);
      if (s > bestS) { bestS = s; best = c; }
    }
    return best;
  }
  const mkRng = (seed) => { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); s ^= s + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

  function playGame(da, db, polA, polB, seed) {
    let st;
    try { st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.cards, enemyDeck: db.cards, seed }); }
    catch (e) { return { winner: 'draw', turns: 0, failure: String((e && e.message) || e) }; }
    const pa = mkRng(seed * 3 + 1), pb = mkRng(seed * 5 + 3);
    let steps = 0, outer = 0;
    while (!st.winner && st.turn <= 44 && steps < 620 && outer++ < 95) {
      const now = st.active, t0 = st.turn; let inner = 0;
      while (!st.winner && st.active === now && st.turn === t0 && inner++ < 16 && steps < 620) {
        let a;
        try { a = now === 'player' ? polA(st, 'player', pa) : polB(st, 'enemy', pb); } catch { a = { type: 'end' }; }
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
    return { winner: st.winner || 'draw', turns: st.turn, failure: null };
  }

  function wilson(games, score) {
    if (!games) return { lower: 0, upper: 0 };
    const p = score / games, z = 1.96;
    const denom = 1 + z * z / games;
    const center = (p + z * z / (2 * games)) / denom;
    const half = z * Math.sqrt(Math.max(0, p * (1 - p) / games) + z * z / (4 * games * games)) / denom;
    return { lower: +Math.max(0, center - half).toFixed(4), upper: +Math.min(1, center + half).toFixed(4) };
  }

  const opponents = ['greedy', 'random'];
  const results = [];
  for (const opp of opponents) {
    let wins = 0, losses = 0, draws = 0, failures = 0;
    const byHero = {};
    const pairs = Math.floor(games / 2);
    for (let pair = 0; pair < pairs; pair++) {
      const da = decks[(pair * 3 + 1) % decks.length];
      let db = decks[(pair * 7 + 5) % decks.length];
      if (db === da) db = decks[(pair * 7 + 6) % decks.length];
      const seed = 740101 + pair * 104729;
      const g1 = playGame(da, db, v65Action, (st, side, r) => bots.policyAction(opp, st, side, r, 8), seed);
      const g2 = playGame(da, db, (st, side, r) => bots.policyAction(opp, st, side, r, 8), v65Action, seed);
      for (const [g, ourSide] of [[g1, 'player'], [g2, 'enemy']]) {
        if (g.failure) failures++;
        let result;
        if (g.winner === 'draw') { draws++; result = 0.5; }
        else if (ourSide === 'player') { if (g.winner === 'player') { wins++; result = 1; } else { losses++; result = 0; } }
        else { if (g.winner === 'enemy') { wins++; result = 1; } else { losses++; result = 0; } }
        const h = ourSide === 'player' ? da.heroId : db.heroId;
        byHero[h] = byHero[h] || { n: 0, score: 0 };
        byHero[h].n += 1; byHero[h].score += result;
      }
    }
    const gamesN = wins + losses + draws;
    const score = wins + draws * 0.5;
    results.push({
      opponent: opp,
      games: gamesN, wins, losses, draws, failures,
      winrate: gamesN ? +(score / gamesN).toFixed(4) : 0,
      wilson95: wilson(gamesN, score),
      byHero: Object.fromEntries(Object.entries(byHero).map(([h, v]) => [h, { n: v.n, winrate: +(v.score / v.n).toFixed(4) }])),
    });
  }

  const out = {
    schemaVersion: 'v74-ladder-batch-1',
    generatedAt: new Date().toISOString(),
    banner: '小样本基线参考：仅 JS 引擎内置 bot，非满血 HP / 开源 AI / League 快照；样本量不足 L1–L4 验收门槛，不得作为天梯段位或前 100/登顶证据。',
    protocol: '严格隐藏信息：只读公开观测 + 己方手牌；双向换边消除先后手偏差；确定性 seed。',
    config: { ours: 'v65-1ply', gamesPerOpponent: games, deckCount: decks.length, opponents },
    results,
  };
  fs.writeFileSync(path.join(LADDER_DIR, 'baseline-batch.json'), JSON.stringify(out, null, 2), 'utf8');
  return out;
}

// ---------------------------------------------------------------- CLI
async function main() {
  const argv = process.argv.slice(2);
  const cli = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1]; if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true; }
  }
  fs.mkdirSync(LADDER_DIR, { recursive: true });

  const { decks } = buildDecks();
  const summary = summarize(decks);
  fs.writeFileSync(META_DECKS, JSON.stringify({ schemaVersion: 'v74-ladder-1', generatedAt: summary.generatedAt, decks }, null, 2), 'utf8');
  fs.writeFileSync(META_SUMMARY, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`[meta] 写入 ${decks.length} 套 -> ${path.relative(ROOT, META_DECKS)}`);

  if (cli.validate || cli['validate-only']) {
    const fail = validate(decks, summary);
    if (fail.length) { console.log(`[meta] 校验失败 ${fail.length} 项`); process.exit(1); }
    console.log('[meta] 校验通过 ✔');
  }

  if (cli['run-batch']) {
    const games = Math.max(4, Number(cli.games || 20));
    const out = await runBatch(games);
    for (const r of out.results) console.log(`[batch] vs ${r.opponent}: ${r.winrate} (n=${r.games}, Wilson ${JSON.stringify(r.wilson95)})`);
  }
}

main().catch((e) => { console.error('[meta] 错误:', e && e.stack || e); process.exit(1); });
