// KAMIDAI v6.3 · 按「未知对手卡组（未见牌组）」胜率选出最终权重
// 读 training/expert-train.json 里每一代的模型 → 在未见牌组上统一规格（depth2 width12）对基础启发式各打 N 局
// → 选未见牌组胜率最高的一代（并列取更新代）→ 写回 src/v5/expert-weights.js 与 training/expert-train.json
// 用法：node scripts/v63-select-final.mjs [每代评测局数=120]
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadDeckPools, modelPolicy, quickPolicy, headToHead } from './v63-eval-core.mjs';

const GAMES = Math.max(40, Number(process.argv[2] || 120));
const pools = loadDeckPools();
const quick = quickPolicy();
const SPEC = { depth: 2, width: 12 };
const tf = path.join(ROOT, 'training/expert-train.json');
const tj = JSON.parse(fs.readFileSync(tf, 'utf8'));
const gens = (tj.generations || []).filter((g) => g.model && Array.isArray(g.model.w));
if (!gens.length) { console.error('no generations in training/expert-train.json'); process.exit(1); }

const results = [];
for (const g of gens) {
  const pol = modelPolicy(g.model, SPEC.depth, SPEC.width);
  const un = headToHead(pol, quick, pools.unseenDecks, GAMES, 8300000 + g.gen * 7919);
  const se = headToHead(pol, quick, pools.trainDecks, Math.max(40, Math.floor(GAMES / 2)), 8400000 + g.gen * 7919);
  results.push({ gen: g.gen, unseen: un, seen: se, combined: +((un.winrate * 0.7 + se.winrate * 0.3)).toFixed(4) });
  console.log(`[select] 第 ${g.gen} 代：未见牌组 ${(un.winrate * 100).toFixed(1)}% (${un.wins}-${un.losses}-${un.draws}) | 训练池 ${(se.winrate * 100).toFixed(1)}%`);
}
results.sort((a, b) => (b.combined - a.combined) || (b.gen - a.gen));
const best = results[0];
const bestGen = gens.find((g) => g.gen === best.gen);
console.log(`[select] 选中第 ${best.gen} 代作为最终权重（未见牌组 ${(best.unseen.winrate * 100).toFixed(1)}%）`);

// 重写 expert-weights.js
const wf = path.join(ROOT, 'src/v5/expert-weights.js');
let src = fs.readFileSync(wf, 'utf8');
const metaLine = src.split('\n').find((l) => l.startsWith('export const EXPERT_META = '));
let meta = {};
try { meta = JSON.parse(metaLine.slice('export const EXPERT_META = '.length).replace(/;\s*$/, '')); } catch (e) {}
const model = { bias: bestGen.model.bias, w: bestGen.model.w, baseMix: bestGen.model.baseMix ?? 0.45, hand: 0.62, loc: 0.38, quest: 0.34, secret: 0.32, heroCard: 0.44, deck: 0.09 };
meta.selectedGeneration = best.gen;
meta.selectedBy = 'unseen-deck winrate (holdout + synthetic, vs quick heuristic, depth2 width12)';
meta.finalSearchDepth = SPEC.depth; meta.finalSearchWidth = SPEC.width;
meta.selectionEval = results;
// 保持注释与导出结构，只替换 EXPERT_MODEL（多行 JSON）与 EXPERT_META（单行 JSON）两段
src = src.replace(/export const EXPERT_MODEL = [\s\S]*?;\nexport const EXPERT_META = [\s\S]*?;\nexport default/, `export const EXPERT_MODEL = ${JSON.stringify(model, null, 2)};\nexport const EXPERT_META = ${JSON.stringify(meta)};\nexport default`);
fs.writeFileSync(wf, src, 'utf8');

// 同步 expert-train.json
tj.model = model;
tj.meta = { ...(tj.meta || {}), selectedGeneration: best.gen, selectedBy: meta.selectedBy, selectionEval: results, finalSearchDepth: SPEC.depth, finalSearchWidth: SPEC.width };
tj.selectedModel = { generation: best.gen, selection: results };
fs.writeFileSync(tf, JSON.stringify(tj, null, 2));
console.log('[select] 已写入 expert-weights.js 与 training/expert-train.json');