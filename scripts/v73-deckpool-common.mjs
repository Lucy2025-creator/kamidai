// KAMIDAI v73 · deckpool 评测共享工具（抽样 / 对局调度 / 统计）
// 仅读取共享卡池与默认权重；不修改 expert-weights.js、不触碰 A1 strength 产物。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FACTS_JSON = path.join(ROOT, 'third_party/SoloStone/facts/violet-hold-2026-09.json');
export const OUT_DIR = path.join(ROOT, 'training/v73/deckpool');
export const FORK_DIR = path.join(ROOT, '.tmp/v73-deckpool/HsBench');
export const FORK_EXE = path.join(FORK_DIR, 'bin/Release/net10.0/HsBenchDeckPool.exe');

// DECK_DB heroId → SoloStone 英雄卡（与 SabberStoneCore Cards.DefaultHero 同序）。
export const HERO_MAP = {
  warrior: 'HERO_01',
  shaman: 'HERO_02',
  rogue: 'HERO_03',
  paladin: 'HERO_04',
  hunter: 'HERO_05',
  druid: 'HERO_06',
  warlock: 'HERO_07',
  mage: 'HERO_08',
  priest: 'HERO_09',
  demonhunter: 'HERO_10',
  deathknight: 'HERO_11',
};

export const CLASSES = Object.keys(HERO_MAP);

// 可复现 PRNG（mulberry32）。
export function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 引擎 facts 卡池 id 集合（cards ∪ overlay.cards）。
let _factIds = null;
export function factIds() {
  if (_factIds) return _factIds;
  const facts = JSON.parse(fs.readFileSync(FACTS_JSON, 'utf8'));
  _factIds = new Set([...facts.cards, ...(facts.overlay?.cards || [])].map((c) => c.id));
  return _factIds;
}

// DECK_DB 原始 id → 引擎 id；无法解析返回 null。
// 兼容 hs_core_xxx：先试 CORE_XXX，再退一步去 CORE_ 前缀试 XXX。
export function resolveEngineId(raw, idSet) {
  const up = String(raw).replace(/^hs_/, '').toUpperCase();
  const noCore = up.replace(/^CORE_/, '');
  if (idSet.has(up)) return up;
  if (idSet.has(noCore)) return noCore;
  return null;
}

// Wilson 95% 置信区间；score 为胜场（平局计半分）。
export function wilson(n, score) {
  if (n <= 0) return { lower: 0, upper: 0 };
  const p = score / n;
  const z = 1.96;
  const denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n)) / denom;
  return {
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
  };
}

export function winrateStats(records) {
  const n = records.length;
  const wins = records.filter((r) => r.won).length;
  const draws = records.filter((r) => r.draw).length;
  const score = wins + 0.5 * draws;
  const wr = n > 0 ? score / n : 0;
  const ci = wilson(n, score);
  return {
    games: n,
    wins,
    losses: n - wins - draws,
    draws,
    score: +score.toFixed(3),
    winrate: +wr.toFixed(4),
    ci95: { lower: +ci.lower.toFixed(4), upper: +ci.upper.toFixed(4) },
  };
}
