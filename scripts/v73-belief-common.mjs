// KAMIDAI v7.3 · belief 消融评测共享工具（v73-belief-common）
//
// 只读取共享卡池 / 部署权重 / 信念模块；不修改 expert-weights.js、共享评测或其他子智能体文件。
// 提供：固定牌组池、PRNG、Wilson CI、配对 bootstrap、符号翻转 p 值、校准表、策略工厂与对局循环。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { DECK_DB } from '../src/v5/deck-db.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT_DIR = path.join(ROOT, 'training/v73/belief');
export const TMP_DIR = path.join(ROOT, '.tmp/v73-belief');
export const HERO_SET = new Set([
  'warrior', 'mage', 'paladin', 'hunter', 'druid', 'rogue', 'shaman',
  'warlock', 'priest', 'demonhunter', 'deathknight',
]);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// 确定性 PRNG（mulberry32 / 与 v71-eval 同口径的整数混合）
// ---------------------------------------------------------------------------
export function mkRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// 固定牌组池：11 职业各取 1 套（env/pro 优先），再补 1 套凑 12；确定性可复现
// ---------------------------------------------------------------------------
const SOURCE_RANK = { env: 0, pro: 1, historical: 2, starter: 3, external: 4, solo: 5 };

export function buildPool() {
  const valid = (DECK_DB || []).filter(
    (d) => d && HERO_SET.has(d.heroId) && Array.isArray(d.cards) && d.cards.length >= 20
  );
  const byHero = new Map();
  for (const d of valid) {
    if (!byHero.has(d.heroId)) byHero.set(d.heroId, []);
    byHero.get(d.heroId).push(d);
  }
  const picked = [];
  for (const [hero, list] of byHero) {
    list.sort((a, b) => (SOURCE_RANK[a.source] ?? 9) - (SOURCE_RANK[b.source] ?? 9));
    picked.push(list[0]);
  }
  // 再补一套：取 env 池中第二优、职业未重复优先
  const extra = valid
    .filter((d) => !picked.some((p) => p.id === d.id))
    .sort((a, b) => (SOURCE_RANK[a.source] ?? 9) - (SOURCE_RANK[b.source] ?? 9))[0];
  if (extra) picked.push(extra);
  return picked.map((d) => ({
    deckId: d.id, name: d.name, heroId: d.heroId,
    archetype: d.archetype, source: d.source, cards: d.cards,
  }));
}

// ---------------------------------------------------------------------------
// 统计
// ---------------------------------------------------------------------------
export function wilson(n, score) {
  if (n <= 0) return { lower: 0, upper: 0 };
  const p = score / n;
  const z = 1.96;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = z * Math.sqrt(Math.max(0, (p * (1 - p)) / n) + (z * z) / (4 * n * n)) / denom;
  return { lower: +Math.max(0, center - half).toFixed(4), upper: +Math.min(1, center + half).toFixed(4) };
}

/** 胜率汇总（平局计半分）。 */
export function winrateStats(records) {
  const n = records.length;
  const wins = records.filter((r) => r.won === true).length;
  const draws = records.filter((r) => r.draw === true).length;
  const score = wins + 0.5 * draws;
  const wr = n ? score / n : 0;
  const ci = wilson(n, score);
  return {
    games: n, wins, losses: n - wins - draws, draws,
    score: +score.toFixed(3), winrate: +wr.toFixed(4),
    ci95: { lower: ci.lower, upper: ci.upper },
  };
}

/**
 * 配对 bootstrap：每对 {base, treat} 局分（0/0.5/1），重采样对数估计 treat−base 均值差 95% CI。
 * @param {Array<{base:number, treat:number}>} pairs
 * @param {number} B 重采样次数
 * @returns {{meanDelta:number, ciLower:number, ciUpper:number, p:number}}
 */
export function pairedBootstrap(pairs, B = 10000, seed = 20261220) {
  const n = pairs.length;
  if (!n) return { meanDelta: 0, ciLower: 0, ciUpper: 0, p: 1 };
  const deltas = pairs.map((p) => p.treat - p.base);
  const meanDelta = deltas.reduce((a, b) => a + b, 0) / n;
  const rng = mkRng(seed);
  const boots = [];
  for (let b = 0; b < B; b++) {
    let acc = 0;
    for (let i = 0; i < n; i++) acc += deltas[Math.floor(rng() * n)];
    boots.push(acc / n);
  }
  boots.sort((a, b) => a - b);
  const lo = boots[Math.floor(B * 0.025)];
  const hi = boots[Math.floor(B * 0.975)];
  // 双侧 bootstrap p：均值差分布跨 0 的比例（按 2×min( P(d≤0), P(d≥0) )）
  let le = 0, ge = 0;
  for (const d of boots) { if (d <= 0) le++; if (d >= 0) ge++; }
  const p = Math.min(1, 2 * Math.min(le / B, ge / B));
  return { meanDelta: +meanDelta.toFixed(4), ciLower: +lo.toFixed(4), ciUpper: +hi.toFixed(4), p: +p.toFixed(4) };
}

/** 符号翻转（sign-flip）配对检验：双侧 p 值，基于配对差值。 */
export function signFlipP(deltas) {
  const n = deltas.length;
  if (!n) return 1;
  const nonzero = deltas.filter((d) => d !== 0);
  const m = nonzero.length;
  if (!m) return 1;
  const obs = Math.abs(nonzero.reduce((a, b) => a + b, 0));
  // 穷举 2^m 在 m ≤ 20；否则用正态近似（符号翻转下均值 ±S/√m）
  if (m <= 20) {
    let count = 0, total = 0;
    const rec = (i, sum) => {
      if (i === m) { total++; if (Math.abs(sum) >= obs - 1e-12) count++; return; }
      rec(i + 1, sum + nonzero[i]);
      rec(i + 1, sum - nonzero[i]);
    };
    rec(0, 0);
    return Math.min(1, count / total);
  }
  const mean = nonzero.reduce((a, b) => a + b, 0) / m;
  const sd = Math.sqrt(nonzero.reduce((a, b) => a + (b - mean) ** 2, 0) / m) || 1e-6;
  const z = obs / (sd * Math.sqrt(m));
  const p = 2 * (1 - normalCdf(Math.abs(z)));
  return Math.min(1, +p.toFixed(4));
}

function normalCdf(x) { return 0.5 * (1 + erf(x / Math.SQRT2)); }
function erf(x) {
  const sign = x < 0 ? -1 : 1; x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return sign * y;
}

/**
 * 校准表：按置信度分箱，统计 Top-1 识别准确率与 ECE。
 * @param {Array<{confidence:number, correct:boolean}>} records
 */
export function calibrationTable(records, bins = [0, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01]) {
  const rows = [];
  let ece = 0;
  for (let i = 0; i < bins.length - 1; i++) {
    const lo = bins[i], hi = bins[i + 1];
    const inBin = records.filter((r) => r.confidence >= lo && r.confidence < hi);
    const n = inBin.length;
    if (!n) continue;
    const acc = inBin.filter((r) => r.correct).length / n;
    const conf = inBin.reduce((a, r) => a + r.confidence, 0) / n;
    ece += (n / records.length) * Math.abs(acc - conf);
    rows.push({
      bin: `${lo.toFixed(2)}-${hi === 1.01 ? '1.00' : hi.toFixed(2)}`,
      n, avgConfidence: +conf.toFixed(4), accuracy: +acc.toFixed(4),
    });
  }
  return { rows, ece: +ece.toFixed(4), samples: records.length };
}

/** 部署权重（v6.5）只读快照，供评测 base 策略价值打分。 */
export function deployedModel() {
  return { bias: Number(EXPERT_MODEL.bias) || 0, w: (EXPERT_MODEL.w || []).slice(0, 20).map(Number) };
}
