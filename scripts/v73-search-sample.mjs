// KAMIDAI v7.3 · 强搜索评测牌组池抽样（scripts/v73-search-sample.mjs）
//
// 从 DECK_DB 分层抽样 ≥32 套原版 11 职业牌组，固定可复现（seed），
// 落盘 training/v73/search/decks.json。本脚本只读 src/v5/deck-db.js 与 src/v5/cards.js。
//
// 用法：node scripts/v73-search-sample.mjs [--seed 20261220] [--per-class 3]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECK_DB } from '../src/v5/deck-db.js';
import { V5_CARDS } from '../src/v5/cards.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'training/v73/search');

const HERO_SET = new Set(['warrior', 'mage', 'paladin', 'hunter', 'druid', 'rogue', 'shaman', 'warlock', 'priest', 'demonhunter', 'deathknight']);

const argv = process.argv.slice(2);
const cli = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2); const v = argv[i + 1];
    if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
  }
}
const SEED = Number(cli.seed || 20261220);
const PER_CLASS = Math.max(2, Number(cli['per-class'] || 3));

function mkRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 保留可被卡牌库解析的牌；牌表长度 >= 20 才纳入
function validCards(cards) {
  if (!Array.isArray(cards)) return [];
  return cards.filter((c) => c && typeof c === 'string' && (V5_CARDS[c] || V5_CARDS[c + '+']));
}

const byHero = {};
const dropped = [];
for (const d of DECK_DB) {
  if (!d || !HERO_SET.has(d.heroId)) continue;
  const cards = validCards(d.cards);
  if (cards.length < 20) { dropped.push({ id: d.id, reason: 'too few known cards', n: cards.length }); continue; }
  (byHero[d.heroId] ||= []).push({ id: d.id, name: d.name, heroId: d.heroId, archetype: d.archetype || '', cards });
}

const rng = mkRng(SEED);
const decks = [];
const classCounts = {};
for (const hero of [...HERO_SET].sort()) {
  const pool = (byHero[hero] || []).slice();
  // 确定性 Fisher–Yates 洗牌
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const picked = pool.slice(0, PER_CLASS);
  classCounts[hero] = picked.length;
  decks.push(...picked);
}

if (decks.length < 32) throw new Error(`牌组池仅 ${decks.length} 套，不足 32`);

const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  seed: SEED,
  perClass: PER_CLASS,
  poolSize: decks.length,
  classCounts,
  source: 'src/v5/deck-db.js (DECK_DB)',
  protocol: '原版 11 职业；隐藏信息合规：评测策略只读公开观测 + 己方手牌；抽样确定性可复现。',
  dropped,
  decks,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
const outPath = path.join(OUT_DIR, 'decks.json');
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(`[v73-search-sample] 牌组池 ${decks.length} 套，落盘 ${path.relative(ROOT, outPath)}`);
console.log('分职业:', JSON.stringify(classCounts));
if (dropped.length) console.log(`剔除 ${dropped.length} 套（牌表可解析牌不足 20）`);
