// KAMIDAI v6.1 · 炉石传说官方卡组代码（deckstring）导入 / 导出
// 格式：base64( varint 0, varint version, varint format, varint heroCount, heroDbfIds..., varint singleCount, dbfIds..., varint doubleCount, dbfIds... )
// format: 1=狂野 2=标准 3=经典 4=混乱
import { DBF_TO_ID, ID_TO_DBF, HERO_DBF_TO_CLASS, HERO_CLASS_DEFAULT } from './hs-card-index.js';
import { V5_CARDS, HS_HERO_IDS } from './cards.js';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function b64ToBytes(str) {
  let s = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  while (s.length % 4) s += '=';
  if (typeof atob === 'function') {
    const bin = atob(s); const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(s, 'base64'));
}
function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  if (typeof btoa === 'function') return btoa(bin);
  return Buffer.from(bytes).toString('base64');
}
function writeVarint(out, n) {
  n = Number(n) >>> 0;
  while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
  out.push(n & 0x7f);
}
function readVarint(bytes, pos) {
  let n = 0, shift = 0;
  while (pos.i < bytes.length) {
    const b = bytes[pos.i++];
    n |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return n >>> 0;
    shift += 7;
    if (shift > 35) break;
  }
  return null;
}

/** 从一段文本中提取炉石卡组代码 */
export function extractDeckCode(text) {
  const s = String(text || '');
  const m = /(?:AAE[A-Za-z0-9+/=_-]{6,})/.exec(s);
  return m ? m[0] : s.trim();
}

/** 解码为原始结构：{ version, format, heroes:[dbfId], cards:[{dbfId,count}] } */
export function decodeDeckstring(code) {
  const clean = extractDeckCode(code);
  if (!clean || clean.length < 8) throw new Error('卡组代码为空或格式不正确');
  const bytes = b64ToBytes(clean);
  const pos = { i: 0 };
  const reserved = readVarint(bytes, pos); // 0
  const version = readVarint(bytes, pos);
  const format = readVarint(bytes, pos);
  if (reserved === null || version === null || format === null || version > 5 || format > 12) throw new Error('不是有效的炉石卡组代码');
  const heroN = readVarint(bytes, pos) || 0;
  const heroes = [];
  for (let i = 0; i < heroN; i++) { const h = readVarint(bytes, pos); if (h != null) heroes.push(h); }
  const cards = [];
  for (let pass = 0; pass < 2; pass++) {
    const n = readVarint(bytes, pos) || 0;
    for (let i = 0; i < n; i++) {
      const dbfId = readVarint(bytes, pos);
      if (dbfId == null) throw new Error('卡组代码数据不完整');
      cards.push({ dbfId, count: pass === 0 ? 1 : 2 });
    }
  }
  // 新版本兼容：尾部备牌段（乐队经理 / 下水道之王等）：[0, 1, n] + n × (cardDbfId, hostDbfId)
  let sideboards = [];
  try {
    const mark = { i: pos.i };
    const a = readVarint(bytes, mark), b = readVarint(bytes, mark), n = readVarint(bytes, mark);
    if (a === 0 && b >= 1 && b <= 8 && n > 0 && n <= 12 && (bytes.length - mark.i) >= n * 2) {
      const list = [];
      for (let k = 0; k < n; k++) {
        const cardDbf = readVarint(bytes, mark), hostDbf = readVarint(bytes, mark);
        if (cardDbf == null || hostDbf == null) { list.length = 0; break; }
        list.push({ dbfId: cardDbf, hostDbfId: hostDbf });
      }
      if (list.length === n) sideboards = list;
    }
  } catch (e) { /* 忽略尾部 */ }
  return { version, format, heroes, cards, sideboards };
}

/** 编码原始结构为卡组代码 */
export function encodeDeckstring({ heroes = [], cards = [], sideboards = [], format = 2, version = 1 }) {
  const singles = [], doubles = [];
  for (const c of cards) {
    const dbf = Number(c.dbfId || c);
    if (!dbf) continue;
    if ((c.count || 1) <= 1) singles.push(dbf); else doubles.push(dbf);
  }
  const out = [];
  writeVarint(out, 0); writeVarint(out, version); writeVarint(out, format);
  writeVarint(out, heroes.length);
  for (const h of heroes) writeVarint(out, h);
  writeVarint(out, singles.length);
  for (const d of singles) writeVarint(out, d);
  writeVarint(out, doubles.length);
  for (const d of doubles) writeVarint(out, d);
  if (sideboards && sideboards.length) {
    writeVarint(out, 0); writeVarint(out, 1); writeVarint(out, sideboards.length);
    for (const s of sideboards) { writeVarint(out, s.dbfId); writeVarint(out, s.hostDbfId || 0); }
  }
  return bytesToB64(new Uint8Array(out));
}

export function cardIdToDbf(id) {
  const base = String(id || '').replace(/\+$/, '');
  return ID_TO_DBF[base] || (V5_CARDS[base] && V5_CARDS[base].dbfId) || null;
}
export function dbfToCardId(dbf) { return DBF_TO_ID[dbf] || null; }

/** 导出：heroId + V5 卡牌 id 数组 → 炉石卡组代码 */
export function encodeDeck(heroId, cards, opts = {}) {
  const cnt = new Map();
  const unknown = [];
  for (const raw of cards || []) {
    const id = String(typeof raw === 'string' ? raw : raw.cardId || '').replace(/\+$/, '');
    const dbf = cardIdToDbf(id);
    if (!dbf) { unknown.push(id); continue; }
    cnt.set(dbf, (cnt.get(dbf) || 0) + 1);
  }
  const list = [...cnt.entries()].map(([dbfId, count]) => ({ dbfId, count: Math.min(2, count) }));
  const sideboards = [];
  if (Array.isArray(opts.sideboard) && opts.sideboard.length) {
    const hostDbf = cardIdToDbf('hs_etc_080') || cardIdToDbf('hs_jail_831') || 0;
    for (const sid of opts.sideboard) { const sd = cardIdToDbf(sid); if (sd) sideboards.push({ dbfId: sd, hostDbfId: hostDbf }); }
  }
  // 若某卡超过 2 张（如指挥官碧阿崔克丝复制），卡组代码只能表示 2 张，其余忽略
  const hero = HERO_CLASS_DEFAULT[heroId] || null;
  const format = opts.format === 'wild' ? 1 : 2;
  const code = encodeDeckstring({ heroes: hero ? [hero] : [], cards: list, sideboards, format });
  return { code, unknown, exported: list.reduce((s, x) => s + x.count, 0) };
}

/** 导入：卡组代码 → { heroId, cards, format, heroDbf, unknown, warnings } */
export function decodeDeck(code, opts = {}) {
  const raw = decodeDeckstring(code);
  const cards = [];
  const unknown = [];
  const classVotes = {};
  for (const c of raw.cards) {
    const id = dbfToCardId(c.dbfId);
    if (!id || !V5_CARDS[id]) { unknown.push(c.dbfId); continue; }
    const card = V5_CARDS[id];
    if (card.cls && card.cls !== 'neutral' && card.cls !== 'token') classVotes[card.cls] = (classVotes[card.cls] || 0) + c.count;
    for (let i = 0; i < c.count; i++) cards.push(id);
  }
  let heroId = opts.heroId || null;
  if (!heroId) {
    for (const h of raw.heroes) { const cls = HERO_DBF_TO_CLASS[h]; if (cls && HS_HERO_IDS.includes(cls)) { heroId = cls; break; } }
  }
  if (!heroId) {
    // 从卡牌职业推断（取非中立最多的职业；若为双职业任选其一）
    const top = Object.entries(classVotes).sort((a, b) => b[1] - a[1])[0];
    if (top && HS_HERO_IDS.includes(top[0])) heroId = top[0];
  }
  const sideboard = [];
  const sideUnknown = [];
  for (const s of raw.sideboards || []) {
    const id = dbfToCardId(s.dbfId);
    if (id && V5_CARDS[id]) sideboard.push(id); else sideUnknown.push(s.dbfId);
  }
  if (!heroId) heroId = 'warrior';
  return {
    heroId, cards, sideboard, format: raw.format === 1 ? 'wild' : 'standard',
    heroDbf: raw.heroes[0] || null, version: raw.version,
    unknown, sideboardUnknown: sideUnknown,
    warnings: unknown.length ? [`有 ${unknown.length} 张卡牌不在本地卡池中，已忽略`] : [],
  };
}

export default { decodeDeck, encodeDeck, decodeDeckstring, encodeDeckstring, extractDeckCode, cardIdToDbf, dbfToCardId };