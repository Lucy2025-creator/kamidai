// KAMIDAI v7.3 · 里程碑报告共享模块（M1：天梯常见卡组理解报告）
//
// 只读：training/v71/solo/*（后台仍在写）、DECK_DB、部署权重 expert-weights.js（仅 import 不修改）。
// 本模块不写任何训练产物；落盘由 v73-milestone-report.mjs 完成。
//
// 口径要点：
//   · 里程碑 N：累计局数 totalGames 落在 ((N-1)*1M, N*1M]；seed≈会话内对局序号（历史 32k 局无 seed 记录）。
//   · 识别评估只使用公开观测（对手已公开打出的牌）；truth 仅作评分标签，绝不进入特征。
//   · 不喂“这些卡组为什么强”的人工先验；卡组筛选只按来源(env/pro)/职业/元数据。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DECK_DB } from '../src/v5/deck-db.js';
import { V5_CARDS, HS_HERO_IDS } from '../src/v5/cards.js';
import { bayesBelief, beliefEntropy, countOf } from '../src/v5/belief.js';
import { matchDeckNew } from './v72-deck-samples.mjs';
import { normCardId, canonId } from './v71-deck-samples.mjs';
import { wilson, winrateStats } from './v73-deckpool-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const MILE_DIR = path.join(ROOT, 'training', 'milestones');
export const SOLO_DIR = path.join(ROOT, 'training', 'v71', 'solo');
export const STATUS_FILE = path.join(SOLO_DIR, 'status.json');
export const LEDGER_FILE = path.join(SOLO_DIR, 'ledger.json');
export const STATE_FILE = path.join(SOLO_DIR, 'state.json');
export const DECK_OBS_FILE = path.join(SOLO_DIR, 'deck-obs.jsonl');
export const TRUTH_DIR = path.join(SOLO_DIR, 'deck-truth');
export const STREAM_DIR = path.join(SOLO_DIR, 'obs-stream');
// 只读引用：A1 强度页产物（不修改），用于现成 SoloStone 头对头对照聚合。
export const STRENGTH_DIRS = [
  path.join(ROOT, 'training', 'v72', 'strength'),
  path.join(ROOT, 'training', 'v73', 'strength'),
];

export const HISTORICAL_GAMES = 32000;
export const MILESTONE_GAMES = 1_000_000;
export const REVEAL_POINTS = [1, 3, 5, 8, 12];
export const ENV_PRO_SOURCES = ['env', 'pro'];

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
export function readJsonSafe(file, fallback = null) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

export function mean(xs) {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}
export function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
export function round4(x) {
  return Number.isFinite(x) ? +x.toFixed(4) : null;
}
export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < String(s).length; i++) {
    h ^= String(s).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/** 从 gameId 提取内部 seed（sNNNNNNNN）；无法解析返回 null。 */
export function seedOf(gameId) {
  if (!gameId) return null;
  const m = String(gameId).match(/-s(\d+)-/);
  return m ? Number(m[1]) : null;
}

/** 里程碑 N 对应的会话 seed 窗口（含端点）。历史 32k 局无 seed，单列说明。 */
export function milestoneWindow(N, historical = HISTORICAL_GAMES) {
  const lo = (N - 1) * MILESTONE_GAMES - historical + 1;
  const hi = N * MILESTONE_GAMES - historical;
  return { seedLo: lo, seedHi: hi };
}

/** 读取训练进度（status.json → ledger.json → state.json 回退）。 */
export function getProgress() {
  const status = readJsonSafe(STATUS_FILE, null);
  const ledger = readJsonSafe(LEDGER_FILE, null);
  const state = readJsonSafe(STATE_FILE, null);
  const totalGames = status?.totalGames ?? ledger?.totalGames ?? (state ? HISTORICAL_GAMES + state.cumGames : null);
  const sessionGames = status?.sessionGames ?? ledger?.newGames ?? state?.cumGames ?? null;
  const historicalGames = status?.historicalGames ?? ledger?.historicalGames ?? HISTORICAL_GAMES;
  return {
    totalGames: Number.isFinite(totalGames) ? totalGames : null,
    sessionGames: Number.isFinite(sessionGames) ? sessionGames : null,
    historicalGames,
    running: !!(status?.running ?? state?.running ?? null),
    failures: status?.failures ?? ledger?.failures ?? state?.failures ?? null,
    deckSamples: status?.deckSamples ?? ledger?.deckSamples ?? null,
    updatedAt: status?.updatedAt ?? ledger?.updatedAt ?? state?.updatedAt ?? null,
    source: status ? 'status.json' : ledger ? 'ledger.json' : state ? 'state.json' : 'none',
    checkpoint: status?.checkpoint ?? state?.checkpoint ?? null,
  };
}

// ---------------------------------------------------------------------------
// 卡组筛选（只按来源/职业/元数据；不引入强度先验）
// ---------------------------------------------------------------------------
/**
 * 选择天梯常见卡组：DECK_DB 中 source ∈ {env, pro} 且原版 11 职业；
 * 每职业按 env 优先、再 pro，同来源按 deckId 哈希稳定排序，取前 perHero 套。
 * 返回带元数据的卡组列表（含卡牌、费用曲线、原型）。
 */
export function selectDecks(perHero = 6) {
  const pool = DECK_DB.filter(
    (d) => d && ENV_PRO_SOURCES.includes(d.source) && HS_HERO_IDS.includes(d.heroId)
      && Array.isArray(d.cards) && d.cards.length >= 20,
  );
  const byHero = new Map();
  for (const d of pool) {
    if (!byHero.has(d.heroId)) byHero.set(d.heroId, []);
    byHero.get(d.heroId).push(d);
  }
  const out = [];
  for (const [hero, arr] of byHero) {
    arr.sort((a, b) => {
      const sa = a.source === 'env' ? 0 : 1;
      const sb = b.source === 'env' ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return hashStr(a.id) - hashStr(b.id);
    });
    for (const d of arr.slice(0, perHero)) {
      out.push(deckSummary(d));
    }
  }
  return out;
}

function cardCost(id) {
  return V5_CARDS[id]?.cost ?? 0;
}
function cardRarity(id) {
  return V5_CARDS[id]?.rarity || 'common';
}

/** 卡组摘要（落盘 decks.json 用）。 */
export function deckSummary(d) {
  const costs = d.cards.map(cardCost);
  const curve = Array.from({ length: 11 }, (_, c) => costs.filter((x) => x === c).length);
  const unique = [...new Set(d.cards)];
  return {
    deckId: d.id,
    name: d.name,
    heroId: d.heroId,
    archetype: d.archetype || 'midrange',
    era: d.era || '',
    source: d.source,
    cards: d.cards.slice(),
    uniqueCards: unique,
    copies: [...countOf(d.cards).entries()].map(([id, n]) => ({ id, n })),
    curve,
    avgCost: round4(unique.length ? costs.reduce((a, b) => a + b, 0) / d.cards.length : 0),
    size: d.cards.length,
  };
}

// ---------------------------------------------------------------------------
// 样本加载：deck-obs × deck-truth 按 gameId 关联（truth 仅标签）
// ---------------------------------------------------------------------------
function loadTruthMap() {
  const truth = new Map();
  if (!fs.existsSync(TRUTH_DIR)) return truth;
  for (const f of fs.readdirSync(TRUTH_DIR).filter((x) => x.endsWith('.jsonl'))) {
    let raw;
    try { raw = fs.readFileSync(path.join(TRUTH_DIR, f), 'utf8'); } catch { continue; }
    for (const l of raw.split('\n')) {
      if (!l.trim()) continue;
      try {
        const j = JSON.parse(l);
        if (j.gameId) truth.set(j.gameId, j.truthOppDeck || []);
      } catch { /* 坏行跳过 */ }
    }
  }
  return truth;
}

/**
 * 加载 SoloStone 公开观测样本（可选 seed 窗口、条数上限）。
 * 每条：{ gameId, heroId, oppHeroId, seed, trueCards, trueDeckId, playedIds, turns, hasTruth }
 * trueDeckId 为多重集精确匹配 DECK_DB 的结果；库外/变体为 null（计入 OOD 覆盖统计）。
 */
let _sampleCache = null;

/** 全量样本（进程内缓存，避免重复扫描 403MB 观测流）。 */
export function loadAllSamples() {
  if (_sampleCache) return _sampleCache;
  const truth = loadTruthMap();
  const out = [];
  if (!fs.existsSync(DECK_OBS_FILE)) { _sampleCache = out; return out; }
  // 与 v71/v72 现有加载器同一口径：readFileSync 全量切行（403MB 观测，单次扫描）。
  const raw = fs.readFileSync(DECK_OBS_FILE, 'utf8');
  for (const l of raw.split('\n')) {
    if (!l.trim()) continue;
    let j;
    try { j = JSON.parse(l); } catch { continue; }
    if (!j || !j.gameId) continue;
    const seed = seedOf(j.gameId);
    const heroRaw = String(j.opponentHeroId || j.heroId || '').split('-')[0].toLowerCase();
    const heroId = HS_HERO_IDS.includes(heroRaw) ? heroRaw : null;
    if (!heroId) continue;
    const trueCards = (truth.get(j.gameId) || []).map(normCardId).filter(Boolean);
    const playedIds = (j.opponentPlayed || []).map(normCardId).filter(Boolean);
    out.push({
      gameId: j.gameId,
      heroId,
      oppHeroId: j.opponentHeroId || null,
      seed,
      trueCards,
      trueDeckId: trueCards.length ? matchDeckNew(trueCards) : null,
      playedIds,
      turns: j.turns ?? null,
      hasTruth: trueCards.length > 0,
    });
  }
  _sampleCache = out;
  return out;
}

export function loadSamples(opts = {}) {
  const { maxSamples = Infinity } = opts;
  const all = loadAllSamples();
  // 注：内部 seed 与对局序号不是可靠单调映射（truth 快照为 pooled），不按 seed 切片；
  // 逐时点回溯不可得时在报告中标注 retrospective unavailable。
  return all.slice(0, maxSamples);
}

/** 均匀等距抽样（覆盖整份文件，避免只取头部聚类）。 */
export function evenlySample(arr, n) {
  if (!Number.isFinite(n) || n >= arr.length) return arr.slice();
  if (n <= 0) return [];
  const out = [];
  const step = arr.length / n;
  for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)]);
  return out;
}

// ---------------------------------------------------------------------------
// 识别后验（公开观测 → DECK_DB 候选）
// ---------------------------------------------------------------------------
/**
 * 后验排序：返回 { ranked: [{deckId,name,heroId,archetype,source,probability,matched}],
 *   top1, top5, confidence, entropy }。allowedIds 可限定候选集（env/pro 评测用）。
 */
export function recognize(heroId, playedIds, allowedIds = null) {
  const allowed = allowedIds instanceof Set ? allowedIds : Array.isArray(allowedIds) ? new Set(allowedIds) : null;
  const belief = bayesBelief(heroId, playedIds, { allowedDeckIds: allowed });
  const all = belief.allDecks || belief.decks || [];
  const ranked = all.map((d) => ({
    deckId: d.deckId,
    name: d.name,
    heroId: d.heroId,
    archetype: d.archetype,
    source: d.source,
    probability: round4(d.probability),
    matched: d.matched || [],
    uniqueCards: d.unique || [],
    cards: d.cards || [],
  }));
  const top = ranked[0] || null;
  return {
    ranked,
    top,
    confidence: top ? top.probability : 0,
    entropy: beliefEntropy(all),
    archetype: belief.archetype || null,
    unknownMass: belief.unknownMass ?? null,
  };
}

/** 卡组签名（用于关键牌识别）：传说/史诗优先，其次稀有，按出现份数排序。 */
export function deckSignature(trueCards, topK = 8) {
  const counts = countOf(trueCards);
  const rank = { legendary: 0, epic: 1, rare: 2, common: 3, token: 4 };
  const ids = [...counts.entries()].sort((a, b) => {
    const ra = rank[cardRarity(a[0])] ?? 3;
    const rb = rank[cardRarity(b[0])] ?? 3;
    if (ra !== rb) return ra - rb;
    return b[1] - a[1];
  });
  return ids.slice(0, topK).map(([id, n]) => ({ id, n, rarity: cardRarity(id) }));
}

/** 费用曲线直方图（0..10 费）。 */
export function costHistogram(cards) {
  const h = Array.from({ length: 11 }, () => 0);
  for (const id of cards) h[Math.min(10, Math.max(0, cardCost(id)))] += 1;
  return h;
}

/** 两条曲线的重叠系数（1 - 直方图距离 / 2）。 */
export function curveMatch(a, b) {
  if (!a.length || !b.length) return 0;
  let inter = 0;
  for (let i = 0; i < 11; i++) inter += Math.min(a[i] || 0, b[i] || 0);
  const total = a.reduce((x, y) => x + y, 0) + b.reduce((x, y) => x + y, 0);
  return total > 0 ? (2 * inter) / total : 0;
}

export { wilson, winrateStats, normCardId, canonId, countOf };
