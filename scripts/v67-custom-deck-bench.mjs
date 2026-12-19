// v6.7 自定义卡组分析基准脚本
// 运行：node scripts/v67-custom-deck-bench.mjs
// 对 ≥10 套随机自定义卡组（含边界）真实跑完整深度分析，记录每套耗时、胜率粗评、Top archetype、
// 推荐替换、combo 与归一化告警；结果写入 training/v67/custom-deck-bench.json。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECK_DB } from '../src/v5/deck-db.js';
import { deepAnalyzeDeck } from '../src/v5/deck-analysis.js';
import { mulberry32, randomDeck, duplicateLegendaryDeck, neutralPool } from './v67-custom-deck-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, '..', 'training', 'v67');
const OUT_FILE = path.join(OUT_DIR, 'custom-deck-bench.json');

const rng = mulberry32(20261220);
const plans = [];

const MIXED_HEROES = ['warrior', 'mage', 'priest', 'rogue', 'hunter', 'druid', 'warlock', 'shaman', 'paladin', 'blade', 'onmyo', 'shinobi'];
for (const h of MIXED_HEROES) {
  plans.push({ label: `mixed:${h}`, heroId: h, deck: randomDeck(rng, h, { size: 30 }) });
}
plans.push({ label: 'edge:neutral-only', heroId: 'mage', deck: randomDeck(rng, 'mage', { size: 30, mode: 'neutral' }) });
plans.push({ label: 'edge:short-24', heroId: 'rogue', deck: randomDeck(rng, 'rogue', { size: 24 }) });
plans.push({ label: 'edge:dup-legendary', heroId: 'paladin', deck: duplicateLegendaryDeck(rng, 'paladin') });
const envDeck = DECK_DB.find((d) => d.source === 'env');
plans.push({ label: 'control:env', heroId: envDeck.heroId, deck: envDeck.cards });

const decks = [];
let totalMs = 0;

for (const plan of plans) {
  const t0 = Date.now();
  let res = null;
  let error = null;
  try {
    res = deepAnalyzeDeck(plan.heroId, plan.deck);
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  }
  const elapsedMs = Date.now() - t0;
  totalMs += elapsedMs;

  const wr = res?.winrateEstimate || {};
  const rob = res?.archetypeRobustness || {};
  decks.push({
    label: plan.label,
    heroId: plan.heroId,
    size: plan.deck.length,
    elapsedMs,
    error,
    winrate: {
      rate: wr.rate,
      games: wr.games,
      wins: wr.wins,
      draws: wr.draws,
      losses: wr.losses,
      confidence: wr.confidence,
      sampleNote: wr.sampleNote,
      opponents: (wr.opponents || []).map((o) => ({
        name: o.opponentName, archetype: o.archetype, result: o.result,
      })),
    },
    topArchetype: rob.topArchetypes?.[0]?.archetype || null,
    archetypeMix: rob.archetypeMix || null,
    misjudgmentRisk: rob.misjudgmentRisk || null,
    combos: (res?.combos || []).map((c) => ({ type: c.type, title: c.title, strength: c.strength, members: c.members.map((m) => m.name) })),
    recommendations: (res?.recommendations || []).map((r) => ({ id: r.id, name: r.name, cost: r.cost, role: r.role, reason: r.reason })),
    warnings: res?.normalization?.warnings || [],
    winConditions: (res?.winConditions || []).map((w) => w.type),
    flaws: (res?.fatalFlaws || []).map((f) => ({ title: f.title, severity: f.severity })),
  });
}

const report = {
  meta: {
    time: new Date().toISOString(),
    node: process.version,
    total: decks.length,
    totalMs,
    avgMs: decks.length ? Math.round(totalMs / decks.length) : 0,
    neutralPoolSize: neutralPool().length,
    note: '胜率为小规模快速自对弈粗评（quickPolicyAction 级策略），样本量小，仅作量级参考，不代表天梯真实强度。',
  },
  decks,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), 'utf8');

console.log(`== v6.7 基准：${decks.length} 套，总耗时 ${totalMs} ms，平均 ${report.meta.avgMs} ms/套 ==`);
for (const d of decks) {
  console.log(`• ${d.label}：${d.size} 张，胜率 ${d.winrate.rate ?? '—'}（${d.winrate.games} 局），Top ${d.topArchetype}，推荐 ${d.recommendations.length} 张，${d.elapsedMs} ms`);
}
console.log(`\n结果已写入：${OUT_FILE}`);
