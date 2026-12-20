// KAMIDAI v73 · A4 牌组外推评测 —— 分层抽样
//
// 从 DECK_DB（441 套）按职业分层、固定 seed 可复现抽样：每职业 4 套（共 44 套），
// 尽量覆盖 aggro / midrange / control / combo 四种 archetype；只保留全部卡牌可被
// SoloStone 引擎 facts 卡池解析的牌组；无法解析的牌组进入 excluded 清单并说明原因。
//
// 产物：training/v73/deckpool/decks.json
// 用法：node scripts/v73-deckpool-sample.mjs [--per-class 4] [--seed 20261220]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  ROOT, OUT_DIR, CLASSES, HERO_MAP, factIds, resolveEngineId, mulberry32,
} from './v73-deckpool-common.mjs';

function parseArgv() {
  const cli = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const v = argv[i + 1];
      if (v && !v.startsWith('--')) { cli[k] = v; i++; } else cli[k] = true;
    }
  }
  return cli;
}

const cli = parseArgv();
const PER_CLASS = Number(cli['per-class'] || 4);
const SEED = Number(cli.seed || 20261220);
const MIN_SIZE = 20;

const idSet = factIds();
const ARCH_ORDER = ['aggro', 'midrange', 'control', 'combo'];

function deckResolution(deck) {
  const cards = deck.cards.map((original) => {
    const engineId = resolveEngineId(original, idSet);
    return { original, engineId, resolved: engineId != null };
  });
  const unresolved = cards.filter((c) => !c.resolved).map((c) => c.original);
  return { cards, unresolved };
}

//  eligibility 判定
const eligible = [];
const excluded = [];
for (const deck of DECK_DB) {
  const reason = [];
  if (!CLASSES.includes(deck.heroId)) reason.push(`unsupported-class:${deck.heroId}`);
  if (!Array.isArray(deck.cards) || deck.cards.length < MIN_SIZE) reason.push(`deck-size:${deck.cards?.length ?? 0}`);
  const { cards, unresolved } = deckResolution(deck);
  if (unresolved.length > 0) reason.push(`unresolved-cards:${unresolved.length}`);
  if (reason.length > 0) {
    excluded.push({
      deckId: deck.id, class: deck.heroId, name: deck.name,
      reason: reason.join(';'), unresolved,
    });
    continue;
  }
  eligible.push({
    deckId: deck.id,
    class: deck.heroId,
    hero: HERO_MAP[deck.heroId],
    name: deck.name,
    archetype: deck.archetype || 'midrange',
    source: deck.source || null,
    cards,
  });
}

// 分层 + archetype 均衡抽样（确定性 Fisher–Yates + 轮询取 archetype）。
const rng = mulberry32(SEED);
const picked = [];
const eligibleByClass = {};
for (const cls of CLASSES) {
  const pool = eligible.filter((d) => d.class === cls);
  eligibleByClass[cls] = pool.length;
  // 洗牌
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const buckets = Object.fromEntries(ARCH_ORDER.map((a) => [a, []]));
  for (const d of pool) buckets[ARCH_ORDER.includes(d.archetype) ? d.archetype : 'midrange'].push(d);

  const chosen = [];
  let guard = 0;
  while (chosen.length < Math.min(PER_CLASS, pool.length) && guard++ < pool.length + 4) {
    for (const arch of ARCH_ORDER) {
      if (chosen.length >= Math.min(PER_CLASS, pool.length)) break;
      const next = buckets[arch].shift();
      if (next) chosen.push(next);
    }
  }
  picked.push(...chosen);
}

const summary = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  seed: SEED,
  perClass: PER_CLASS,
  minDeckSize: MIN_SIZE,
  dbTotal: DECK_DB.length,
  eligibleCount: eligible.length,
  eligibleByClass,
  pickedCount: picked.length,
  classes: CLASSES,
  method:
    '按职业分层；每职业内 mulberry32(seed) Fisher–Yates 洗牌后，按 aggro→midrange→control→combo 轮询抽取，保证 archetype 覆盖；仅保留全部卡牌可被引擎 facts 卡池解析的牌组。',
  deckFile: '由 scripts/v73-deckpool-eval.mjs 生成到 .tmp/v73-deckpool/deck-file.json（engineId 口径）。',
  decks: picked.map((d) => ({
    deckId: d.deckId,
    class: d.class,
    hero: d.hero,
    name: d.name,
    archetype: d.archetype,
    source: d.source,
    cardCount: d.cards.length,
    cards: d.cards,
  })),
  excluded,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'decks.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

const byClass = {};
for (const d of picked) byClass[d.class] = (byClass[d.class] || 0) + 1;
console.log(`[sample] picked ${picked.length}/${eligible.length} eligible (DB ${DECK_DB.length})`);
console.log('[sample] by class:', JSON.stringify(byClass));
console.log('[sample] excluded:', excluded.length);
console.log('[saved]', path.relative(ROOT, path.join(OUT_DIR, 'decks.json')));
