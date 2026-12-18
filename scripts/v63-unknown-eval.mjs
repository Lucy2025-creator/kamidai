// KAMIDAI v6.3 · 「未知对手卡组」真实水平评测（可复现）
// 用法：node scripts/v63-unknown-eval.mjs [每组对局数=360]
// 评测内容：
//   A. 训练好的模型 + 连招搜索，在训练池牌组上对基础启发式的胜率
//   B. 同一模型在「从未在训练中出现过的牌组」（留出天梯/职业牌组 + 随机合成牌组）上的胜率 ← 未知对手卡组真实水平
//   C. 部署态实际使用的 expertChooseAction（含未知区域信念采样 determinization）在未见牌组上的小样本实测与耗时
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadDeckPools, modelPolicy, quickPolicy, headToHead, playGame, rngOf } from './v63-eval-core.mjs';
import { expertChooseAction } from '../src/v5/expert.js';
import { EXPERT_MODEL, EXPERT_META } from '../src/v5/expert-weights.js';

const GAMES = Math.max(40, Number(process.argv[2] || 360));
const pools = loadDeckPools();
const spec = { depth: 2, width: Number(EXPERT_META?.finalSearchWidth || 12) };
const cand = modelPolicy(EXPERT_MODEL, spec.depth, spec.width);
const quick = quickPolicy();

console.log(`[unknown-eval] 模型：${EXPERT_META?.version} ${EXPERT_META?.generations} 代 / ${EXPERT_META?.samples} 样本 | 搜索 depth${spec.depth} width${spec.width}`);
console.log(`[unknown-eval] 牌组：训练池 ${pools.trainDecks.length} | 未见（留出 ${pools.holdoutDecks.length} + 随机合成 ${pools.synthDecks.length}）= ${pools.unseenDecks.length}`);

const t0 = Date.now();
const seen = headToHead(cand, quick, pools.trainDecks, GAMES, 5100001);
const unseen = headToHead(cand, quick, pools.unseenDecks, GAMES, 5200002);
const holdout = headToHead(cand, quick, pools.holdoutDecks, GAMES, 5300003);
const synth = headToHead(cand, quick, pools.synthDecks, GAMES, 5400004);
console.log(`[A] 训练池牌组  vs 基础启发式: ${(seen.winrate * 100).toFixed(1)}% (${seen.wins}-${seen.losses}-${seen.draws})`);
console.log(`[B] 未见牌组    vs 基础启发式: ${(unseen.winrate * 100).toFixed(1)}% (${unseen.wins}-${unseen.losses}-${unseen.draws})  ← 未知对手卡组真实胜率`);
console.log(`     ├ 留出天梯/职业牌组: ${(holdout.winrate * 100).toFixed(1)}% (${holdout.wins}-${holdout.losses}-${holdout.draws})`);
console.log(`     └ 随机合成牌组:      ${(synth.winrate * 100).toFixed(1)}% (${synth.wins}-${synth.losses}-${synth.draws})`);
console.log(`    泛化差距（训练池 − 未见）: ${((seen.winrate - unseen.winrate) * 100).toFixed(1)} 个百分点`);

// C. 部署态 expertChooseAction（含 determinizeHidden 信念采样推演）：在未见牌组上小样本实测
const EXP_GAMES = Math.max(4, Math.min(24, Number(process.env.KAMIDAI_EXPERT_GAMES || 8)));
let cw = 0, pw = 0, dr = 0, ms = 0, moves = 0;
const expertPol = (st, side) => { const t = Date.now(); const a = expertChooseAction(st, side, { rollouts: 2, candidates: 6, budgetMs: 220, maxTurns: 26, maxSteps: 300 }); ms += Date.now() - t; moves++; return a; };
for (let gi = 0; gi < EXP_GAMES; gi++) {
  const da = pools.unseenDecks[(gi * 5 + 3) % pools.unseenDecks.length]; let db = pools.unseenDecks[(gi * 11 + 7) % pools.unseenDecks.length]; if (db === da) db = pools.unseenDecks[(gi * 11 + 8) % pools.unseenDecks.length];
  const seed = (6100007 + gi * 104729) >>> 0;
  if (gi % 2 === 0) { const w = playGame(da, db, expertPol, quick, seed); if (w === 'player') cw++; else if (w === 'enemy') pw++; else dr++; }
  else { const w = playGame(da, db, quick, expertPol, seed); if (w === 'enemy') cw++; else if (w === 'player') pw++; else dr++; }
}
console.log(`[C] 部署态 expertChooseAction（信念采样推演）在未见牌组 vs 基础启发式: ${cw}-${pw}-${dr}（${(100 * (cw + dr * 0.5) / Math.max(1, EXP_GAMES)).toFixed(1)}%，${EXP_GAMES} 局）| 每步平均 ${(ms / Math.max(1, moves)).toFixed(0)}ms`);

const out = {
  at: new Date().toISOString(), model: { version: EXPERT_META?.version, gens: EXPERT_META?.generations, samples: EXPERT_META?.samples, selectedGeneration: EXPERT_META?.selectedGeneration ?? EXPERT_META?.generations },
  spec, GAMES, decks: { train: pools.trainDecks.length, unseen: pools.unseenDecks.length, holdout: pools.holdoutDecks.length, synth: pools.synthDecks.length },
  seen, unseen, holdout, synth, generalizationGap: +(seen.winrate - unseen.winrate).toFixed(3),
  expertRuntime: { games: EXP_GAMES, wins: cw, losses: pw, draws: dr, avgMsPerMove: Math.round(ms / Math.max(1, moves)) },
  elapsedMs: Date.now() - t0,
};
fs.writeFileSync(path.join(ROOT, 'training/unknown-deck-eval.json'), JSON.stringify(out, null, 2));
fs.mkdirSync(path.join(ROOT, 'training'), { recursive: true });
// 同步写入 expert-weights.js 的 EXPERT_META.unknownOpponentEval（供界面读取）
try {
  const wf = path.join(ROOT, 'src/v5/expert-weights.js');
  let src = fs.readFileSync(wf, 'utf8');
  const metaLine = src.split('\n').find((l) => l.startsWith('export const EXPERT_META = '));
  if (metaLine) {
    const meta = JSON.parse(metaLine.slice('export const EXPERT_META = '.length).replace(/;\s*$/, ''));
    meta.unknownOpponentEval = { ...(meta.unknownOpponentEval || {}), protocol: 'hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按职业先验采样未知区域', unseenDecks: pools.unseenDecks.length, holdoutDecks: pools.holdoutDecks.length, synthDecks: pools.synthDecks.length, trainDecks: pools.trainDecks.length, vsQuickSeen: seen, vsQuickUnseen: unseen, vsQuickHoldout: holdout, vsQuickSynth: synth, generalizationGap: out.generalizationGap, trueSkillUnseenWinrate: unseen.winrate, runtimeExpert: out.expertRuntime };
    src = src.replace(metaLine, `export const EXPERT_META = ${JSON.stringify(meta)};`);
    fs.writeFileSync(wf, src, 'utf8');
    const tf = path.join(ROOT, 'training/expert-train.json');
    if (fs.existsSync(tf)) { const tj = JSON.parse(fs.readFileSync(tf, 'utf8')); if (tj.meta) { tj.meta.unknownOpponentEval = meta.unknownOpponentEval; tj.unknownOpponentEval = meta.unknownOpponentEval; fs.writeFileSync(tf, JSON.stringify(tj, null, 2)); } }
    console.log('[saved] EXPERT_META.unknownOpponentEval 已同步');
  }
} catch (e) { console.warn('[warn] 同步 EXPERT_META 失败：', e.message); }
console.log('[saved] training/unknown-deck-eval.json');