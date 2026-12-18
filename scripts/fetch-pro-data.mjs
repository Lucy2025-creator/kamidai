// v6.1：从网络抓取职业选手赛事牌表并解析为 deckstring 数据，供 AI 自训练投喂
// 数据源：BeerBrick Hearthstone 官方赛事战报（含 2026 世界锦标赛等职业选手卡组代码）
import fs from 'node:fs';
import path from 'node:path';
import { decodeDeck } from '../src/v5/deckcode.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const OUT = path.join(ROOT, 'public/v5/hs/pro-decks.json');

const SOURCES = [
  { id: 'beerbrick-wc2026', url: 'https://beerbrick.com/2026/09/14/2026-world-championship-result/', label: '2026 世界锦标赛' },
  { id: 'beerbrick-winter2026', url: 'https://beerbrick.com/2026/04/13/2026041301/', label: '2026 冬季锦标赛' },
  { id: 'beerbrick-summer2024', url: 'https://beerbrick.com/2024/08/19/2024-masters-tour-summer-championship-result/', label: '2024 夏季锦标赛' },
  { id: 'beerbrick-wc2024', url: 'https://beerbrick.com/2024/12/16/the-2024-masters-tour-world-championship-result/', label: '2024 世界锦标赛' },
];

async function fetchText(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (KAMIDAI pro-data fetcher)' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(timer); }
}

function htmlToLines(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function parsePage(html, src) {
  const lines = htmlToLines(html);
  const out = [];
  let player = '', archetype = '';
  for (const line of lines) {
    const mPlayer = line.match(/^([A-Za-z0-9_\-\.]{2,24})\s*[（(](優勝|準優勝|ベスト\d+|Top\s*\d+|.*?位|.*?名).*?[)）]/);
    if (mPlayer) { player = mPlayer[1]; archetype = ''; continue; }
    if (/^(マッチ|グループ|TOP|対戦結果|賞金|アーカイブ)/.test(line)) { if (line.length < 24) { player = player && out.some((d) => d.player === player) ? '' : player; } }
    const mArch = line.match(/^(?:\d+[\.\s、]*)?([^\s]{2,26}(?:デスナイト|デーモンハンター|ドルイド|ハンター|メイジ|パラディン|プリースト|ローグ|シャーマン|ウォーロック|ウォリアー))$/);
    if (mArch && !/AAE/.test(line) && line.length <= 26) { archetype = mArch[1]; continue; }
    const mCode = line.match(/\b(AAE[A-Za-z0-9+/=_-]{10,})\b/);
    if (mCode) {
      const code = mCode[1];
      try {
        const dec = decodeDeck(code);
        if (dec.cards && dec.cards.length >= 10) {
          out.push({
            code, player: player || 'Pro', archetypeRaw: archetype || '', heroId: dec.heroId || 'neutral',
            format: 'standard', cards: dec.cards, sideboard: dec.sideboard || [], source: src.label, sourceUrl: src.url,
          });
        }
      } catch (e) { /* 忽略无法解析的代码片段 */ }
    }
  }
  // 去重（同页同 code 只保留一条）
  const seen = new Set();
  return out.filter((d) => { const k = d.code; if (seen.has(k)) return false; seen.add(k); return true; });
}

const all = [];
const errors = [];
for (const src of SOURCES) {
  let html = null;
  for (let attempt = 0; attempt < 2 && html == null; attempt++) {
    try { html = await fetchText(src.url); } catch (e) { if (attempt === 1) { errors.push(`${src.label}: ${e.message}`); console.warn(`[pro-data] ${src.label} 抓取失败：${e.message}`); } }
  }
  if (html == null) continue;
  const decks = parsePage(html, src);
  all.push(...decks);
  console.log(`[pro-data] ${src.label}: ${decks.length} 套职业牌组`);
}
// 网络不可用/解析不足时，回退到已人工核验的职业赛事牌表种子（同样为真实选手 deckstring）
const SEED = path.join(ROOT, 'data/hearthstone/pro-decks-seed.json');
if (all.length < 8 && fs.existsSync(SEED)) {
  try {
    const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
    for (const d of seed.decks || []) {
      try {
        const dec = decodeDeck(d.code);
        if (dec.cards && dec.cards.length >= 10) all.push({ code: d.code, player: d.player || 'Pro', archetypeRaw: d.archetypeRaw || '', heroId: dec.heroId || 'neutral', format: 'standard', cards: dec.cards, sideboard: dec.sideboard || [], source: seed.source, sourceUrl: seed.sourceUrl });
      } catch (e) { /* skip */ }
    }
    console.log(`[pro-data] 使用种子职业牌表：${(seed.decks || []).length} 套`);
  } catch (e) { console.warn('[pro-data] 种子读取失败：' + e.message); }
}
// 全局去重
const seen = new Set();
const decks = all.filter((d) => { if (seen.has(d.code)) return false; seen.add(d.code); return true; })
  .map((d, i) => ({ id: `pro_${String(i + 1).padStart(3, '0')}`, ...d }));

const prev = fs.existsSync(OUT) ? (() => { try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) { return null; } })() : null;
const payload = {
  updatedAt: new Date().toISOString(), sources: SOURCES.map((s) => ({ id: s.id, url: s.url, label: s.label })),
  count: decks.length, decks,
};
if (!decks.length && prev && prev.decks && prev.decks.length) {
  fs.writeFileSync(OUT, JSON.stringify(prev, null, 2));
  console.log(`[pro-data] 未抓到新数据，保留既有 ${prev.decks.length} 套`);
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2));
  console.log(`[pro-data] 写入 ${decks.length} 套职业选手牌组 → ${path.relative(ROOT, OUT)}` + (errors.length ? `（${errors.length} 个源失败）` : ''));
}