// KAMIDAI v7.4-D · 炉石标准卡组代码（deckstring）编解码
// ---------------------------------------------------------------------------
// 标准 Hearthstone deckstring 格式：
//   base64( varint reserved=0, varint version, varint format,
//           varint heroCount, heroDbfIds...,
//           varint singleCount, dbfId... ,
//           varint doubleCount, dbfId... ,
//           [可选 sideboard: varint 0, varint hostCount, varint n, (cardDbfId, hostDbfId) × n] )
// format: 1=狂野(wild) 2=标准(standard) 3=经典(classic) 4=混乱/扭曲(twist)
//
// 本模块在既有 deckcode.js 的 varint/base64 编解码之上，提供：
//   · 脏输入清洗（注释行 / 中文卡组名 / 多行 / Markdown 代码块 / 空白）
//   · dbfId ↔ 项目卡表 ID 映射，未知/非法卡牌单独列出、不混入牌组
//   · 职业推断（英雄字段 → 卡牌职业投票 → 兜底）
//   · 费用曲线、平均费用、合法性校验、轻量分析报告（制胜点 / 缺陷 / 连招）
//
// 注意：卡组代码只能表达「单张 / 双张」，超过 2 张的复制（碧阿崔克丝特例）
// 在导出时按 2 张截断；令牌/衍生物不参与编码。

import {
  decodeDeckstring,
  encodeDeckstring,
  extractDeckCode,
  cardIdToDbf,
  dbfToCardId,
} from './deckcode.js';
import { V5_CARDS, validateDeck, HS_HERO_IDS } from './cards.js';
import { HERO_DBF_TO_CLASS, HERO_CLASS_DEFAULT } from './hs-card-index.js';
import { detectWinConditions, detectFatalFlaws, detectCombos } from './deck-analysis.js';

export const FORMAT_IDENT = { 1: 'wild', 2: 'standard', 3: 'classic', 4: 'twist' };
export const FORMAT_LABEL = { wild: '狂野', standard: '标准', classic: '经典', twist: '混乱' };

/**
 * 清洗一段可能包含注释、卡组名、多行文本、代码块的输入，提取卡组代码。
 * 保留原始代码中的 -/_/+ 等字符（base64 变体），由编解码层统一归一化。
 */
export function cleanDeckInput(text) {
  if (text == null) return '';
  let s = String(text);
  // 去除 Markdown 代码围栏
  s = s.replace(/```[A-Za-z0-9]*\n?/g, '').replace(/```/g, '');
  // 丢弃注释行（//、#、--），保留卡组名与代码所在行
  s = s
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|#|--)/.test(line))
    .join('\n');
  return extractDeckCode(s);
}

/** 把卡表条目（可能是 id 字符串或 {cardId,count}）规整为 { cardId, count } */
function normalizeCardEntry(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') return { cardId: raw.replace(/\+$/, ''), count: 1 };
  const cardId = String(raw.cardId || raw.id || '').replace(/\+$/, '');
  if (!cardId) return null;
  return { cardId, count: Math.max(1, Number(raw.count) || 1) };
}

/** 由卡牌列表计算费用曲线（0..10 费各几张）与平均费用 */
export function deckCurve(cardIds) {
  const curve = Array(11).fill(0);
  let costSum = 0;
  for (const id of cardIds || []) {
    const c = V5_CARDS[id];
    const cost = Math.min(10, Math.max(0, Number(c?.cost) || 0));
    curve[cost] += 1;
    costSum += cost;
  }
  const total = (cardIds || []).length;
  return { curve, total, avgCost: total ? +(costSum / total).toFixed(2) : 0 };
}

/** 卡牌职业投票：返回 { classId: 票数 }，中立/令牌不计入 */
function classVote(cards) {
  const votes = {};
  for (const c of cards || []) {
    const card = V5_CARDS[c.cardId];
    if (!card) continue;
    const cls = card.cls;
    if (!cls || cls === 'neutral' || cls === 'token') continue;
    votes[cls] = (votes[cls] || 0) + c.count;
  }
  return votes;
}

/** 轻量分析报告：制胜点 / 致命缺陷 / 连招 + 结论文案 */
function buildReport(heroId, cardIds) {
  const report = { winConditions: [], flaws: [], combos: [], verdict: '', suggestions: [] };
  if (!cardIds || !cardIds.length) {
    report.verdict = '空牌组：无法生成分析结论';
    return report;
  }
  try {
    report.winConditions = detectWinConditions(heroId, cardIds, {}) || [];
  } catch (e) { report.winConditions = []; }
  try {
    report.flaws = detectFatalFlaws(heroId, cardIds, {}) || [];
  } catch (e) { report.flaws = []; }
  try {
    report.combos = detectCombos(heroId, cardIds, {}) || [];
  } catch (e) { report.combos = []; }

  const wv = report.winConditions.map((w) => w.name || w.title || String(w));
  const fv = report.flaws.map((f) => f.text || f.title || String(f));
  report.suggestions = [...new Set([...wv.map((x) => `制胜点：${x}`), ...fv.map((x) => `缺陷：${x}`)])];
  const parts = [];
  if (wv.length) parts.push(`已识别制胜点：${wv.slice(0, 3).join('、')}`);
  if (fv.length) parts.push(`需关注缺陷：${fv.slice(0, 3).join('、')}`);
  if (!parts.length) parts.push('曲线与卡牌联动未见明显极端问题');
  report.verdict = parts.join('；');
  return report;
}

/**
 * 解码炉石卡组代码为结构化牌组。
 * @param {string} text 原始输入（可含注释/卡组名/多行）
 * @param {object} opts { heroId?: 强制英雄职业, format?: 'standard'|'wild' }
 * @returns {object} { code, version, format, formatName, heroId, heroDbf,
 *   cards: [{cardId,name,cost,cls,type,rarity,count}], sideboard: [{cardId,name}],
 *   unknown: [dbfId], totalCards, uniqueCards, avgCost, curve,
 *   legality: {ok,size,errors,warnings}, report }
 * @throws {Error} 输入为空 / 非法 base64 / 版本格式越界 / 数据不完整
 */
export function decodeDeckCode(text, opts = {}) {
  const code = cleanDeckInput(text);
  if (!code || code.length < 8) throw new Error('卡组代码为空或长度不足');

  const raw = decodeDeckstring(code);
  const format = FORMAT_IDENT[raw.format] || 'standard';

  // 主牌映射
  const cards = [];
  const unknown = [];
  const cardIds = [];
  for (const entry of raw.cards || []) {
    const id = dbfToCardId(entry.dbfId);
    if (!id || !V5_CARDS[id]) {
      unknown.push(entry.dbfId);
      continue;
    }
    const card = V5_CARDS[id];
    cards.push({
      cardId: id,
      name: card.name || id,
      cost: Number(card.cost) || 0,
      cls: card.cls || 'neutral',
      type: card.type || 'minion',
      rarity: card.rarity || 'common',
      count: entry.count,
    });
    for (let i = 0; i < entry.count; i++) cardIds.push(id);
  }

  // 备牌映射（可选段）
  const sideboard = [];
  const sideboardUnknown = [];
  const sideIds = [];
  for (const sb of raw.sideboards || []) {
    const id = dbfToCardId(sb.dbfId);
    if (!id || !V5_CARDS[id]) {
      sideboardUnknown.push(sb.dbfId);
      continue;
    }
    sideboard.push({ cardId: id, name: V5_CARDS[id].name || id });
    sideIds.push(id);
  }

  // 职业解析：强制指定 → 英雄 dbf → 卡牌职业投票
  let heroId = opts.heroId || null;
  let heroDbf = raw.heroes && raw.heroes[0] != null ? raw.heroes[0] : null;
  if (!heroId) {
    for (const h of raw.heroes || []) {
      const cls = HERO_DBF_TO_CLASS[h];
      if (cls && HS_HERO_IDS.includes(cls)) { heroId = cls; break; }
    }
  }
  if (!heroId) {
    const votes = classVote(cards);
    const top = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
    if (top && HS_HERO_IDS.includes(top[0])) heroId = top[0];
  }
  if (!heroId) heroId = 'warrior';

  // 合法性校验（包装为结构化结果，validateDeck 内部不抛异常，仅收集错误）
  let legality = { ok: false, size: 30, errors: [], warnings: [] };
  try {
    const v = validateDeck(heroId, cardIds, { sideboard: sideIds });
    legality = { ok: !!v.ok, size: v.size || 30, errors: v.errors || [], warnings: [] };
  } catch (e) {
    legality.errors.push(`校验异常：${e.message || e}`);
  }
  if (unknown.length) legality.warnings.push(`${unknown.length} 张卡牌不在本地卡池中，已忽略（dbfId: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}）`);
  if (sideboardUnknown.length) legality.warnings.push(`${sideboardUnknown.length} 张备牌不在本地卡池中，已忽略`);

  const { curve, total, avgCost } = deckCurve(cardIds);
  const report = buildReport(heroId, cardIds);

  return {
    code,
    version: raw.version,
    format,
    formatName: FORMAT_LABEL[format] || format,
    heroId,
    heroDbf,
    cards,
    sideboard,
    unknown,
    sideboardUnknown,
    cardIds,
    totalCards: total,
    uniqueCards: cards.length,
    avgCost,
    curve,
    legality,
    report,
  };
}

/**
 * 由当前牌组（英雄 + 卡牌列表）编码为炉石卡组代码。
 * @param {string} heroId 英雄职业 ID
 * @param {Array<string|{cardId|id, count}>} cards 卡牌列表
 * @param {object} opts { format?: 'standard'|'wild', sideboard?: string[] }
 * @returns {object} { code, unknown, exported, cards: [{cardId,count}], sideboard: [{cardId}] }
 */
export function encodeDeckCode(heroId, cards, opts = {}) {
  const counts = new Map();
  const unknown = [];
  for (const raw of cards || []) {
    const entry = normalizeCardEntry(raw);
    if (!entry) continue;
    const dbf = cardIdToDbf(entry.cardId);
    if (!dbf) { unknown.push(entry.cardId); continue; }
    counts.set(dbf, (counts.get(dbf) || 0) + entry.count);
  }
  const list = [...counts.entries()].map(([dbfId, count]) => ({
    dbfId,
    count: Math.min(2, count), // 卡组代码仅支持 1/2 张
  }));

  const sideboards = [];
  for (const sid of opts.sideboard || []) {
    const dbf = cardIdToDbf(sid);
    if (dbf) sideboards.push({ dbfId: dbf, hostDbfId: 0 });
  }

  const format = opts.format === 'wild' ? 1 : 2;
  const heroDbf = HERO_CLASS_DEFAULT[heroId] || null;
  const code = encodeDeckstring({
    heroes: heroDbf ? [heroDbf] : [],
    cards: list,
    sideboards,
    format,
    version: 1,
  });

  const mapped = list.map((l) => ({ cardId: dbfToCardId(l.dbfId) || null, count: l.count }));
  return {
    code,
    unknown,
    exported: list.reduce((s, x) => s + x.count, 0),
    cards: mapped,
    sideboard: sideboards.map((s) => ({ cardId: dbfToCardId(s.dbfId) || null })),
  };
}

export default {
  decodeDeckCode,
  encodeDeckCode,
  cleanDeckInput,
  deckCurve,
  FORMAT_IDENT,
  FORMAT_LABEL,
};
