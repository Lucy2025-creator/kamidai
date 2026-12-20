// KAMIDAI v7.2 · 卡组推断评测共享样本加载（v71 口径扩展，双库口径）
//
// 与 v71-deck-samples.mjs 相同的公开观测接入：
//   A. training/v71/solo/deck-obs.jsonl × deck-truth/（按 gameId 关联去重；truth 仅作标签/评测）
//   B. training/v67/ss-hidden-obs.jsonl + obs-stream（上一轮固定集；无 truth 不计分）
//   C. 我方引擎确定性对局（eval 脚本内生成）
//
// v7.2 新增双口径匹配：
//   - matchDeckNew：对当前 DECK_DB（433 原始 + solo 真实牌组）多重集精确匹配；
//   - matchDeckOriginal：对 data/decks/original-433-signatures.json（建库前 433 套签名快照）匹配。
//   评测同时报告「旧口径（433 库 holdout）」与「新库口径」，新入库样本不会被误算成 OOD。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { normCardId, canonId, countOf, hashStr, HELD_OUT, OOD_ALLOWED } from './v71-deck-samples.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 旧口径（433 库）签名快照（建库前生成；缺失时退化为仅用当前 DECK_DB）
let ORIGINAL_SIGS = [];
try {
  const sigFile = path.join(ROOT, 'data', 'decks', 'original-433-signatures.json');
  if (fs.existsSync(sigFile)) ORIGINAL_SIGS = JSON.parse(fs.readFileSync(sigFile, 'utf8')).decks || [];
} catch (e) { ORIGINAL_SIGS = []; }

function multisetKey(ids) {
  const m = countOf(ids);
  return [...m.entries()].map(([id, n]) => `${id}:${n}`).sort().join('|');
}

/** 当前 DECK_DB 多重集精确匹配，返回 deckId；库外/变体返回 null。 */
export function matchDeckNew(trueCards) {
  if (!trueCards.length) return null;
  const key = multisetKey(trueCards.map(canonId));
  for (const d of DECK_DB) {
    if (!Array.isArray(d.cards)) continue;
    if (multisetKey(d.cards.map(canonId)) === key) return d.id;
  }
  return null;
}

/** 旧口径 433 库多重集精确匹配，返回 deckId；不在旧库返回 null。 */
export function matchDeckOriginal(trueCards) {
  if (!trueCards.length) return null;
  const key = multisetKey(trueCards.map(canonId));
  for (const d of ORIGINAL_SIGS) {
    if (multisetKey(d.canon) === key) return d.id;
  }
  return null;
}

/** 旧口径留出集合：433 库中按 deckId 哈希 25%（与 v71 一致）。 */
export const ORIGINAL_HELD_OUT = new Set(
  ORIGINAL_SIGS.filter((d) => hashStr(d.id) < 0.25).map((d) => d.id),
);
/** 旧口径候选池：原始 433 库中非留出牌组（不含 v7.2 新入库的 solo 牌组）。 */
export const ORIGINAL_ALLOWED = new Set(
  ORIGINAL_SIGS.filter((d) => !ORIGINAL_HELD_OUT.has(d.id)).map((d) => d.id),
);

/** 读取文件头部若干 MB 的完整行（避免生产 deck-obs.jsonl 增长到 >512MB 时 readFileSync 触发 ERR_STRING_TOO_LONG）。 */
function readHeadLines(file, maxBytes = 24 * 1024 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, 0);
    let s = buf.toString('utf8');
    const cut = s.lastIndexOf('\n');
    if (cut >= 0) s = s.slice(0, cut);
    return s.split('\n');
  } finally { fs.closeSync(fd); }
}

/** 真实 SoloStone 隐藏信息样本：obs × truth 按 gameId 关联去重。 */
export function loadSoloSamples() {
  const obsFile = path.join(ROOT, 'training', 'v71', 'solo', 'deck-obs.jsonl');
  const truthDir = path.join(ROOT, 'training', 'v71', 'solo', 'deck-truth');
  const truth = {};
  if (fs.existsSync(truthDir)) {
    for (const f of fs.readdirSync(truthDir).filter((x) => x.endsWith('.jsonl'))) {
      for (const l of fs.readFileSync(path.join(truthDir, f), 'utf8').split('\n')) {
        if (!l.trim()) continue;
        try { const j = JSON.parse(l); if (j.gameId) truth[j.gameId] = j.truthOppDeck || []; } catch (e) { /* 跳过坏行 */ }
      }
    }
  }
  const out = [];
  if (!fs.existsSync(obsFile)) return out;
  for (const l of readHeadLines(obsFile)) {
    if (!l.trim()) continue;
    let j; try { j = JSON.parse(l); } catch (e) { continue; }
    if (!j || !j.gameId) continue;
    const heroRaw = String(j.opponentHeroId || j.heroId || '').split('-')[0].toLowerCase();
    const heroId = HS_HERO_IDS.includes(heroRaw) ? heroRaw : null;
    const trueCards = (truth[j.gameId] || []).map(normCardId).filter(Boolean);
    const playedIds = (j.opponentPlayed || []).map(normCardId).filter(Boolean);
    if (!heroId || !trueCards.length) continue;
    out.push({
      source: 'solo', gameId: j.gameId, heroId, hasTruth: true,
      trueDeckId: matchDeckNew(trueCards),
      trueDeckIdOriginal: matchDeckOriginal(trueCards),
      trueCards, playedIds, snapshots: [], winner: 'draw',
    });
  }
  return out;
}

/** 上一轮 v67 固定观测集（保留可比；无 truth 的流样本不计分）。 */
export function loadLegacyObsSamples() {
  const files = [];
  const legacy = path.join(ROOT, 'training', 'v67', 'ss-hidden-obs.jsonl');
  if (fs.existsSync(legacy)) files.push(legacy);
  const streamDir = path.join(ROOT, 'training', 'v71', 'solo', 'obs-stream');
  if (fs.existsSync(streamDir)) {
    for (const f of fs.readdirSync(streamDir).filter((x) => x.endsWith('.jsonl'))) files.push(path.join(streamDir, f));
  }
  const byGame = new Map();
  for (const file of files) {
    for (const l of fs.readFileSync(file, 'utf8').split('\n').filter((x) => x.trim())) {
      let j; try { j = JSON.parse(l); } catch (e) { continue; }
      if (!j || !j.gameId) continue;
      if (!byGame.has(j.gameId)) byGame.set(j.gameId, []);
      byGame.get(j.gameId).push(j);
    }
  }
  const out = [];
  for (const [gameId, bag] of byGame) {
    const rec = bag[bag.length - 1];
    const truthRec = rec.truth || {};
    const opp = (rec.obs && rec.obs.opponent) || {};
    const playByTurn = new Map();
    for (const r of bag) {
      const t = r.truth || {};
      const o = (r.obs && r.obs.opponent) || {};
      for (const x of (t.opponentPlayed || [])) {
        const id = typeof x === 'string' ? x : x && x.id;
        if (!id) continue;
        playByTurn.set(id, Math.min(playByTurn.has(id) ? playByTurn.get(id) : 1e9, x.turn || 0));
      }
      for (const id of (o.played || [])) if (id && !playByTurn.has(id)) playByTurn.set(id, 0);
    }
    const playedIds = [...playByTurn.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => normCardId(id)).filter(Boolean);
    const trueCards = (truthRec.opponentDeck || []).map(normCardId).filter(Boolean);
    const heroId = String(opp.heroClass || (rec.obs && rec.obs.self && rec.obs.self.heroClass) || '').toLowerCase();
    out.push({
      source: 'legacy', gameId, heroId, hasTruth: trueCards.length > 0,
      trueDeckId: matchDeckNew(trueCards),
      trueDeckIdOriginal: matchDeckOriginal(trueCards),
      trueCards, playedIds, snapshots: [], winner: rec.winner || 'draw',
    });
  }
  return out;
}

export { HELD_OUT, OOD_ALLOWED, ORIGINAL_SIGS, hashStr, canonId, normCardId, countOf };
