// KAMIDAI v6 · 专家 AI 自对弈训练
// 数据：炉石实时天梯环境 42 套牌 + 16 职业起始牌组；对局由极速策略（带 ε 探索）与旧版 AI 混合产生
// 模型：逻辑回归预测「当前局面 side 获胜概率」；特征 = stateFeatures(state, side) 12 维
// 产物：src/v5/expert-weights.js（EXPERT_MODEL + EXPERT_META）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBattle, applyAction, enumerateActions } from '../src/v5/engine.js';
import { STARTER_DECKS, HS_HERO_IDS, V5_CARDS } from '../src/v5/cards.js';
import { chooseAction } from '../src/v5/ai.js';
import { stateFeatures, quickPolicyAction } from '../src/v5/expert.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/v5/hs/env.json'), 'utf8'));
const envDecks = (env.decks || []).filter((d) => Array.isArray(d.deck) && d.deck.length >= 20).map((d) => ({ heroId: d.heroId, deck: d.deck, name: d.name }));
const starters = HS_HERO_IDS.map((h) => ({ heroId: h, deck: STARTER_DECKS[h], name: 'starter:' + h }));
const allDecks = [...envDecks, ...starters];

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const QUICK_GAMES = Number(process.argv[2] || 700);
const FAST_GAMES = Number(process.argv[3] || 90);
const MIX = Number(process.argv[4] || 0.72); // 旧权重与新权重混合
const samples = [];

function record(st, side, label) {
  const f = stateFeatures(st, side);
  samples.push({ f, y: label });
}

// 1) 极速策略自对弈（ε 探索 + 随机 rng），快速覆盖大量局面
let done = 0, wins0 = 0;
for (let g = 0; g < QUICK_GAMES; g++) {
  const rng = mkRng(1000 + g * 7919);
  const da = allDecks[Math.floor(rng() * allDecks.length)];
  let db = allDecks[Math.floor(rng() * allDecks.length)];
  if (db === da) db = allDecks[(allDecks.indexOf(da) + 1) % allDecks.length];
  const st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.deck, enemyDeck: db.deck, seed: 5000 + g * 131 });
  const eps = 0.1 + rng() * 0.12;
  let steps = 0;
  const snap = [];
  while (!st.winner && st.turn <= 40 && steps < 520) {
    const now = st.active;
    if (st.turn % 2 === 1 || snap.length < 24) {
      const f = stateFeatures(st, now);
      snap.push({ f, side: now, turn: st.turn });
    }
    const t0 = st.turn; let inner = 0;
    while (!st.winner && st.active === now && st.turn === t0 && inner++ < 18 && steps < 520) {
      let a;
      if (rng() < eps) {
        const acts = enumerateActions(st, now, { positions: false });
        a = acts[Math.floor(rng() * acts.length)] || { type: 'end' };
      } else a = quickPolicyAction(st, now, rng);
      applyAction(st, now, a, []);
      steps++;
      if (a.type === 'end') break;
    }
  }
  const winner = st.winner;
  if (winner === 'player') wins0++;
  for (const sp of snap) {
    if (!sp.f.every((x) => Number.isFinite(x))) continue;
    const y = winner === sp.side ? 1 : winner === 'draw' ? 0.5 : 0;
    samples.push({ f: sp.f, y });
  }
  done++;
}
console.log('quick self-play games:', done, 'samples:', samples.length, 'p1 wins:', wins0);

// 2) 旧版 AI（fast）对局产生的局面（更接近真实对局分布）
for (let g = 0; g < FAST_GAMES; g++) {
  const rng = mkRng(90000 + g * 3571);
  const da = allDecks[Math.floor(rng() * allDecks.length)];
  let db = allDecks[Math.floor(rng() * allDecks.length)];
  if (db === da) db = allDecks[(allDecks.indexOf(da) + 1) % allDecks.length];
  const st = createBattle({ heroId: da.heroId, enemyHeroId: db.heroId, playerDeck: da.deck, enemyDeck: db.deck, seed: 80000 + g * 17 });
  const snap = [];
  let steps = 0;
  while (!st.winner && st.turn <= 45 && steps < 700) {
    const now = st.active;
    const f = stateFeatures(st, now);
    snap.push({ f, side: now });
    const a = chooseAction(st, now, { level: 'fast', fast: true, budget: 8 });
    const list = a.type === 'seq' ? a.actions : [a];
    for (const one of list) {
      if (st.winner || st.active !== now) break;
      applyAction(st, now, one, []);
      steps++;
      if (one.type === 'end') break;
    }
    if (!st.winner && st.active === now) applyAction(st, now, { type: 'end' }, []);
  }
  const winner = st.winner || 'draw';
  for (const sp of snap) if (sp.f.every((x) => Number.isFinite(x))) samples.push({ f: sp.f, y: winner === sp.side ? 1 : winner === 'draw' ? 0.5 : 0 });
  done++;
}
console.log('total games:', done, 'total samples:', samples.length);

// 3) 逻辑回归（全批量梯度下降 + L2）
const D = samples[0].f.length;
let w = new Array(D).fill(0), bias = 0;
function sig(x) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x)))); }
function logloss(ww, bb) {
  let s = 0; for (const sp of samples) { let z = bb; for (let i = 0; i < D; i++) z += ww[i] * sp.f[i]; const p = Math.min(0.999, Math.max(0.001, sig(z))); s += -(sp.y * Math.log(p) + (1 - sp.y) * Math.log(1 - p)); } return s / samples.length;
}
const l0 = logloss(w, bias);
const lr = 0.35, l2 = 0.0015, epochs = 260;
for (let ep = 0; ep < epochs; ep++) {
  const gw = new Array(D).fill(0); let gb = 0;
  for (const sp of samples) {
    let z = bias; for (let i = 0; i < D; i++) z += w[i] * sp.f[i];
    const err = sig(z) - sp.y;
    for (let i = 0; i < D; i++) gw[i] += err * sp.f[i];
    gb += err;
  }
  const n = samples.length;
  for (let i = 0; i < D; i++) w[i] -= lr * (gw[i] / n + l2 * w[i]);
  bias -= lr * (gb / n);
}
const l1 = logloss(w, bias);
console.log('logloss before:', l0.toFixed(4), 'after:', l1.toFixed(4));
console.log('weights:', w.map((x) => +x.toFixed(3)).join(', '), 'bias:', +bias.toFixed(3));

// 4) 写入 expert-weights.js（保留已有手调字段）
const file = path.join(ROOT, 'src/v5/expert-weights.js');
let cur = { bias: 0, w: [], baseMix: 0.45 };
try { const mod = await import('../src/v5/expert-weights.js?' + Date.now()); cur = mod.EXPERT_MODEL || cur; } catch (e) { /* ignore */ }
const baseMix = MIX;
const model = {
  bias: +bias.toFixed(4), w: w.map((x) => +x.toFixed(4)), baseMix,
  hand: cur.hand ?? 0.62, loc: cur.loc ?? 0.38, quest: cur.quest ?? 0.34, secret: cur.secret ?? 0.32, heroCard: cur.heroCard ?? 0.44, deck: cur.deck ?? 0.09,
};
let prevMeta = {};
try { const mod2 = await import('../src/v5/expert-weights.js?' + Date.now()); prevMeta = mod2.EXPERT_META || {}; } catch (e) { /* ignore */ }
const meta = { trainedAt: new Date().toISOString(), games: done, samples: samples.length, envDecks: envDecks.length, loglossBefore: +l0.toFixed(4), loglossAfter: +l1.toFixed(4), winrateSelfPlay: +(wins0 / QUICK_GAMES).toFixed(3), prev: prevMeta.winrateSelfPlay ?? null };
const out = `// 自动生成：scripts/v6-expert-train.mjs —— 专家 AI 自对弈训练得到的评估权重\nexport const EXPERT_MODEL = ${JSON.stringify(model, null, 2)};\nexport const EXPERT_META = ${JSON.stringify(meta)};\nexport default { EXPERT_MODEL, EXPERT_META };\n`;
fs.writeFileSync(file, out, 'utf8');
fs.writeFileSync(path.join(ROOT, 'training/expert-train.json'), JSON.stringify({ meta, model }, null, 2));
console.log('saved', file, JSON.stringify(meta));