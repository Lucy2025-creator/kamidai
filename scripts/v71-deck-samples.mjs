// KAMIDAI v7.1/v7.2 · 卡组推断评测共享样本加载（纯同步、无 DOM）
//
// 数据源：
//   A. training/v71/solo/deck-obs.jsonl（公开观测：gameId/heroId/opponentHeroId/opponentPlayed/turns）
//      真值 training/v71/solo/deck-truth/deck-truth-*.jsonl（truthOppDeck），仅按 gameId 关联作标签/评测，
//      绝不进入推断特征。
//   B. training/v67/ss-hidden-obs.jsonl（上一轮固定 80 局观测，保留可比）
//   C. 我方引擎确定性对局（在 eval 脚本内生成）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS, V5_CARD_LIST, HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HS_ID_TO_INTERNAL = new Map();
for (const c of V5_CARD_LIST) {
  if (c.hsId) HS_ID_TO_INTERNAL.set(String(c.hsId).toUpperCase(), c.id);
}
export function normCardId(raw) {
  if (!raw) return null;
  if (V5_CARDS[raw]) return raw;
  return HS_ID_TO_INTERNAL.get(String(raw).toUpperCase()) || null;
}
export function canonId(id) {
  if (!id) return null;
  const c = V5_CARDS[id];
  return (c && c.hsId && String(c.hsId).toUpperCase()) || id;
}
export function countOf(ids) {
  const m = new Map();
  for (const id of ids || []) {
    if (!id || id === 'coin' || id === 'GAME_005') continue;
    m.set(id, (m.get(id) || 0) + 1);
  }
  return m;
}
export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

// 留出划分：按 deckId 哈希取 25% 作为留出牌组；OOD 批次候选池排除这些牌组
export const HELD_OUT = new Set(DECK_DB.filter((d) => hashStr(d.id) < 0.25).map((d) => d.id));
export const OOD_ALLOWED = new Set(DECK_DB.filter((d) => !HELD_OUT.has(d.id)).map((d) => d.id));

/** 多重集精确匹配库内牌组，返回 deckId；库外/变体返回 null。 */
export function matchDeckId(trueCards) {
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
  for (const l of fs.readFileSync(obsFile, 'utf8').split('\n')) {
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
      trueDeckId: matchDeckId(trueCards), trueCards, playedIds, snapshots: [], winner: 'draw',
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
    const truth = rec.truth || {};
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
    const trueCards = (truth.opponentDeck || []).map(normCardId).filter(Boolean);
    const heroId = String(opp.heroClass || (rec.obs && rec.obs.self && rec.obs.self.heroClass) || '').toLowerCase();
    out.push({
      source: 'legacy', gameId, heroId, hasTruth: trueCards.length > 0,
      trueDeckId: matchDeckId(trueCards), trueCards, playedIds, snapshots: [], winner: rec.winner || 'draw',
    });
  }
  return out;
}
