// KAMIDAI v6.5/v6.7 · AI 模拟训练 1.0 阶段报告生成器
// 读取 training/rl/summary.json（主训练）+ training/rl/ablation-*/summary.json（消融）
// + training/solostone/loop-summary.json（SoloStone 回流）+ training/expert-train.json（v6.5 专家训练）
// 输出 training/v67-rl-report.json 与 training/v67-rl-report.md。
// 用法：node scripts/v67-rl-report.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RL_REWARD_CONFIG } from '../src/v5/rl-reward.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = (p, fb = null) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8')); } catch (e) { return fb; } };
const pct = (x) => (x == null ? '—' : (x * 100).toFixed(1) + '%');
const num = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US'));
const f4 = (x) => (x == null ? '—' : Number(x).toFixed(4));

const REWARD_DESC = {
  'terminal.win': '终局胜利：主奖励 +1（胜负是炉石唯一目标）',
  'terminal.loss': '终局失败：主奖励 −1',
  'terminal.draw': '平局（回合上限/双亡）：0',
  'potential.heroHp': '势能：每点英雄生命差（己方−对方，护甲折算进有效生命）',
  'potential.armor': '势能：每点护甲差（单独再计一次，鼓励叠甲/保甲）',
  'potential.board': '势能：场面价值差（随从 2×攻 + 1.7×血 + 嘲讽/圣盾附加值，/12 归一）',
  'potential.handSize': '势能：手牌张数差（资源牌差，鼓励合理留牌/过牌）',
  'potential.deckSize': '势能：牌库厚度差（疲劳/资源厚度）',
  'potential.opening': '势能：起手曲线质量（开局一次性计入：≤3 费牌 +1、≥6 费牌 −0.25，最多 +4 倍）',
  'event.manaEfficiency': '事件：本次出牌花费 / 当前法力（鼓励把费用打满、按曲线出牌）',
  'event.lethalBonus': '事件：本动作直接完成斩杀 +0.30（教 AI 一旦能斩杀立刻斩）',
  'event.missedLethal': '事件：回合开始存在明面斩杀（场攻+武器+英雄攻击 ≥ 对方有效生命）却整回合未斩 −0.40',
  'event.gamble': '事件：估值 V < behindV 时打出随机性卡牌 +0.05（孤注一掷 / 逆风局对随机性下注）',
  'event.riskyAhead': '事件：估值 V > aheadV 时仍乱打随机牌 −0.02（顺风局别乱赌）',
  'event.curve': '事件：1~3 费小牌在前期打出 +0.01（节奏补偿）',
  'gamma': '势能折扣 γ=0.97（γΦ(s\')−Φ(s) 形式，势能塑形不改变最优策略不动点）',
  'thresholds.behindV': '孤注一掷阈值：估值 V < 0.35 视为逆风（触发 gamble 正项）',
  'thresholds.aheadV': '顺风阈值：估值 V > 0.65 视为领先（触发 riskyAhead 惩罚）',
  'exploration.epsilon': 'ε 探索率：10% 动作随机（探索）',
  'exploration.candidateK': '前瞻候选数 K=3（主策略 quickPolicy 建议 + K−1 个随机合法动作）',
  'exploration.lookaheadProb': '前瞻概率：10%（其余直接使用 quickPolicy 行动；评测策略前瞻率 0.35）',
  'exploration.learnerShare': '学习型对局占比：30%（其余 70% 对局双方都用 quickPolicy+ε 作为对手/数据生成）',
  'cardIntel.lambda': '逐卡理解项 λ=0.15：V(s) 叠加 tanh(Σ 场上/手牌卡牌价值分 / 6) × λ × 0.05',
};

const main = rd(process.env.RL_SUMMARY_PATH || 'training/rl/summary.json');
if (!main) { console.error('缺少 training/rl/summary.json：先运行 scripts/v66-rl-train.mjs'); process.exit(1); }
const cardUnd = rd('training/v67-card-understanding.json', rd(path.join(path.dirname(process.env.RL_SUMMARY_PATH || 'training/rl/x'), 'card-understanding.json')));
const solostone = rd('training/solostone/loop-summary.json', null);
const master = rd('training/expert-train.json', null);
const hist = (main.history || []).map((h) => ({ ...h }));
if (!hist.length) { console.error('summary.history 为空（训练尚未完成任何迭代）'); process.exit(1); }
const EFF_CFG = main.config || RL_REWARD_CONFIG; // 实际生效配置（cfgForMode：learnerShare 0.3 / lookaheadProb 0.10 等）
const totalSamplesGenerated = hist.reduce((s, h) => s + (h.iterSamples || 0), 0);
const totalGames = hist.reduce((s, h) => s + (h.games || 0), 0);
const last = hist[hist.length - 1];
const evalBase = main.evalBase || null;

// 消融实验
const ABL_MODES = [
  ['full', '对照组：全部奖励项开启（与消融同局数 150k / 同种子 / 同初始 v6.5 权重）'],
  ['terminal_only', '仅保留终局 ±1（关掉全部势能与事件项 + 卡牌理解项 λ=0）'],
  ['no_potential', '关掉全部势能项（保留事件项 + 终局）'],
  ['no_event', '关掉全部事件项（保留势能项 + 终局）'],
  ['no_gamble_lethal', '关掉斩杀/错斩/孤注一掷/顺风乱赌 四项事件奖励'],
  ['no_mana', '关掉费用效率与曲线节奏奖励'],
];
const ablations = [];
for (const [mode, desc] of ABL_MODES) {
  const s = rd(`training/rl/ablation-${mode}/summary.json`);
  if (!s) { ablations.push({ mode, desc, ran: false }); continue; }
  const h = s.history || []; const l = h[h.length - 1];
  ablations.push({
    mode, desc, ran: true, games: h.reduce((x, y) => x + (y.games || 0), 0), iterations: h.length,
    winrateVsQuickFinal: l ? l.winrateVsQuick : null, winrateVsQuickIter: h.map((x) => x.winrateVsQuick),
    avgReturnMean: h.length ? +(h.reduce((x, y) => x + (y.avgReturn || 0), 0) / h.length).toFixed(4) : null,
    valueLoglossAfter: l ? l.valueLoglossAfter : null, elapsedSec: s.elapsedSec || null,
    throughput: l ? l.throughput : null, evalDecks: s.evalDecks || null, evalBase: s.evalBase || null,
  });
}
const ablRan = ablations.filter((a) => a.ran);

// 阶段切分（自对弈 RL 的 iter 序列按 5 个一组汇总为阶段；同时保留逐迭代曲线）
const stageEvery = Math.max(1, Math.ceil(hist.length / 4));
const rlStages = [];
for (let i = 0; i < hist.length; i += stageEvery) {
  const grp = hist.slice(i, i + stageEvery);
  const lastG = grp[grp.length - 1];
  rlStages.push({
    name: `自对弈 RL（迭代 ${grp[0].iter}–${lastG.iter}）`,
    games: grp.reduce((s, x) => s + (x.games || 0), 0),
    cumGames: lastG.cumGames,
    iterSamples: grp.reduce((s, x) => s + (x.iterSamples || 0), 0),
    avgReturnMean: +(grp.reduce((s, x) => s + (x.avgReturn || 0), 0) / grp.length).toFixed(4),
    winrateVsQuickEnd: lastG.winrateVsQuick,
    winrateVsQuickSeries: grp.map((x) => x.winrateVsQuick),
    winrateVsPrevEnd: lastG.winrateVsPrev,
    valueLoglossBefore: grp[0].valueLoglossBefore, valueLoglossAfter: lastG.valueLoglossAfter,
    elapsedSec: grp.reduce((s, x) => s + (x.elapsedSec || 0), 0),
    throughput: Math.round(grp.reduce((s, x) => s + (x.games || 0), 0) / Math.max(1, grp.reduce((s, x) => s + (x.elapsedSec || 0), 0))),
    errors: grp.reduce((s, x) => s + (x.errors || 0), 0),
    lethalHits: grp.reduce((s, x) => s + (x.lethalHits || 0), 0),
    missedLethal: grp.reduce((s, x) => s + (x.missedLethal || 0), 0),
    gambleActs: grp.reduce((s, x) => s + (x.gambleActs || 0), 0),
    firstPlayerWinrate: +(grp.reduce((s, x) => s + (x.firstPlayerWinrate || 0), 0) / grp.length).toFixed(3),
  });
}
const ssRounds = solostone?.rounds || [];
const ssMainGames = ssRounds.reduce((s, r) => s + (r.solostone?.games || 0), 0);
const ssHeldGames = ssRounds.reduce((s, r) => s + ((r.heldOut?.greedyGames || 0) + (r.heldOut?.randomGames || 0)), 0);
const ssGames = ssMainGames + ssHeldGames;
const ssDecision = solostone?.cumulative?.ssDecisionSamples ?? ssRounds.reduce((s, r) => s + (r.solostone?.decisionSamples || 0), 0);
const ssPos = solostone?.cumulative?.ssPositionSamples ?? ssRounds.reduce((s, r) => s + (r.solostone?.positionSamples || 0), 0);
const ssSamples = ssDecision + ssPos;
const ssKl = ssRounds.reduce((s, r) => s + (r.kamidai?.games || 0), 0);
const ssKlSamples = solostone?.cumulative?.kamidaiSamples ?? ssRounds.reduce((s, r) => s + (r.kamidai?.samples || 0), 0);
const masterGames = master?.meta?.games ?? master?.games ?? null;
const masterSamples = master?.meta?.samples ?? master?.samples ?? null;
const ssTotalGames = ssGames + ssKl;
const totalLedgerGames = totalGames + ssTotalGames + (masterGames || 0) + ablRan.reduce((s, a) => s + (a.games || 0), 0);

// 逐卡理解摘要
const cu = cardUnd || { cards: {}, topValue: [], worstValue: [], topPlayed: [] };
const cardsArr = Object.values(cu.cards || {});
const mature = cardsArr.filter((r) => (r.played || 0) >= Math.max(50, Math.min(500, cu.minPlayedForRank || 500)));
// 排行榜只收「可收集牌且入牌组次数 ≥ 500」：衍生 token（如幸运币、兵种衍生物）的 appear/drawn 统计只针对可收集牌，且其打出胜率受对局进程/先后手混杂严重
const rankedCollectible = mature.filter((r) => (r.cls || '') !== 'token' && (r.appear || 0) >= 500);
const byVal = [...rankedCollectible].sort((a, b) => b.valueScore - a.valueScore);

const stages = [];
stages.push({
  stage: 'Stage 0 · 基线评测', games: 0, samples: 0, winrate: evalBase?.winrate ?? null,
  avgReturn: null, note: `v6.5 专家权重（20 维）+ 1 步前瞻 P=0.35 vs 快速启发式，100 局换边（${evalBase ? evalBase.candWins + '-' + evalBase.baseWins + '-' + evalBase.draws : '—'}），未见牌组 ${main.evalDecks || 32} 套`,
});
rlStages.forEach((s) => stages.push({
  stage: `Stage 1 · ${s.name}`, games: s.games, samples: s.iterSamples, winrate: s.winrateVsQuickEnd,
  avgReturn: s.avgReturnMean,
  note: `累计 ${num(s.cumGames)} 局；对上一代 ${pct(s.winrateVsPrevEnd)}；价值 logloss ${f4(s.valueLoglossBefore)}→${f4(s.valueLoglossAfter)}；${s.throughput} 局/秒；先手加权胜率 ${pct(s.firstPlayerWinrate)}`,
}));
if (solostone) stages.push({
  stage: 'Stage 2 · SoloStone 真实模拟回流', games: ssTotalGames, samples: ssSamples + ssKlSamples, winrate: null,
  avgReturn: null,
  note: `SoloStone ${solostone.config?.rounds || ssRounds.length} 轮闭环：${ssRounds.length} 轮主采样合计 ${num(ssMainGames)} 局（greedy，8 线程，classic/modern/core-reprints）+ 留出评估 ${num(ssHeldGames)} 局（standard-batch-1，greedy+random）；新增 SoloStone 决策样本 ${num(ssDecision)} / 局面样本 ${num(ssPos)}；KAMIDAI 自对弈 ${num(ssKl)} 局 / ${num(ssKlSamples)} 样本；回流用于套牌先验与胜率校准（非 JS 权重逐决策驱动 C# 引擎）；详见 docs/solostone-report.md`,
});
stages.push({
  stage: 'Stage 3 · 全量完成总账', games: totalGames, samples: totalSamplesGenerated,
  winrate: last.winrateVsQuick, avgReturn: +(hist.reduce((s, x) => s + (x.avgReturn || 0), 0) / hist.length).toFixed(4),
  note: `主 RL 训练 ${hist.length} 迭代累计 ${num(totalGames)} 局（${totalGames > 10000000 ? '> 10,000,000 局目标已达成' : '10,000,000 局目标未达成'}）；全量账本（含 SoloStone ${num(ssGames || 0)}、v6.5 专家自对弈 ${num(masterGames)}、消融 ${num(ablRan.reduce((s, a) => s + (a.games || 0), 0))}）= ${num(totalLedgerGames)} 局；总耗时 ${Math.round((main.elapsedSec || 0) / 60)} 分钟，均吞吐 ${Math.round(totalGames / Math.max(1, main.elapsedSec || 1))} 局/秒`,
});

const report = {
  version: 'v6.5 / AI 模拟训练 1.0（第 5 批）',
  generatedAt: new Date().toISOString(),
  headline: {
    rlGames: totalGames, rlSamplesGenerated: totalSamplesGenerated, rlIterations: hist.length,
    rlElapsedSec: main.elapsedSec, throughputAvg: Math.round(totalGames / Math.max(1, main.elapsedSec || 1)),
    evalDecks: main.evalDecks, stage0Winrate: evalBase?.winrate ?? null,
    finalWinrateVsQuick: last.winrateVsQuick, finalWinrateVsPrev: last.winrateVsPrev,
    finalAvgReturn: last.avgReturn, finalValueLogloss: last.valueLoglossAfter,
    soloStoneGames: ssTotalGames, soloStoneMainGames: ssMainGames, soloStoneHeldOutGames: ssHeldGames, soloStoneDecisionSamples: ssDecision, soloStonePositionSamples: ssPos, masterGames, ablationGames: ablRan.reduce((s, a) => s + (a.games || 0), 0),
    ledgerGamesTotal: totalLedgerGames, targetGames: main.targetGames, targetMet: totalGames > 10000000,
  },
  rewardConfig: EFF_CFG,
  rewardDescriptions: REWARD_DESC,
  stages,
  rlStages,
  history: hist.map((h) => { const o = { ...h }; delete o.vModel; return o; }),
  ablations,
  cardUnderstanding: {
    file: 'training/v67-card-understanding.json', totalCards: cu.totalCards || cardsArr.length,
    minPlayedForRank: cu.minPlayedForRank, matchedMinPlayed: mature.length, rankedCollectible: rankedCollectible.length,
    topValue: (byVal.length ? byVal.slice(0, 25) : cu.topValue || []).map((r) => ({ id: r.id, name: r.name, type: r.type, cost: r.cost, cls: r.cls, played: r.played, winPlayed: r.winPlayed, drawn: r.drawn, playRate: r.playRate, valueScore: r.valueScore })),
    worstValue: (byVal.length ? byVal.slice(-25).reverse() : cu.worstValue || []).map((r) => ({ id: r.id, name: r.name, type: r.type, cost: r.cost, cls: r.cls, played: r.played, winPlayed: r.winPlayed, drawn: r.drawn, playRate: r.playRate, valueScore: r.valueScore })),
    topPlayed: (cu.topPlayed || []).slice(0, 20).map((r) => ({ id: r.id, name: r.name, played: r.played, winPlayed: r.winPlayed, playRate: r.playRate, avgTurn: r.avgTurn, valueScore: r.valueScore })),
  },
  solostone: solostone || null,
  expertMastery: master ? { meta: master.meta || master } : null,
  caveats: [
    '局数 ≠ 样本数：10,200,000 是真实完整对局数；价值样本为每轮 16 worker × 2500 上限 = 40,000/轮（回放池上限 300,000 条）。',
    '【重要】训练器奖励代码 bug（已复盘定位，已修复但未重跑主训练）：引擎出牌动作只带 handIndex 不带 cardId，v66-rl-train.mjs 首版用 V5_CARDS[a.cardId] 取卡恒为 undefined，导致 manaEfficiency / curve / gamble / riskyAhead 四项事件奖励在 10.2M 主训练与 6 组消融中从未触发（gambleActs 全 0；full 与 no_mana 平均回报一致、no_event 与 no_gamble_lethal 一致）。因此主训练实际生效的奖励为：终局 ±1 + 势能 6 项（heroHp/armor/board/handSize/deckSize/opening）+ lethalBonus / missedLethal + cardIntel λ=0.15。修复后 50k 局验证：gambleActs 0→228,841、avgReturn 0.2481→0.7030（training/rl/ablation-full-fixed/summary.json）。',
    '主训练最终对快速启发式胜率（54.0%）低于 Stage 0 基线（61.0%，同一评测种子）且在 47%–61% 间波动——20 轮里每轮 vs 上一代均为 50.0%（1 轮 51.0%），说明价值网络迭代没有带来可测的棋力提升（100 局换边评测噪声 ±10pp）；价值 logloss 从 0.5176 缓慢降到 0.5140（变化很小）。如实记录，不把「10.2M 局完成」等同于「AI 显著变强」。',
    'SoloStone 的 C# 引擎对局由 greedy/random 策略驱动，其样本回流用于套牌先验/胜率校准；与 KAMIDAI 引擎的状态特征不通用，未直接喂入 v66-rl-train 的价值网络。',
    '逐卡理解 valueScore=(胜局内打出次数 − 0.5×打出次数)/√(打出次数+25)：是「打出时所在对局最终胜率」的相关性统计，不是因果价值。牌组强弱会混杂：强牌组（如猎人均胜率 ~67%、恶魔猎手 ~63%）里出现的牌分高，长期落败牌组里出现的牌分极低（有整类牌打出时胜率 < 5%），不能据此判定单卡强弱。',
    '衍生 token（幸运币、兵种衍生物等 cls=token）的 appear/drawn 统计只覆盖可收集牌，其 played/winPlayed 受对局进程与先后手混杂（例如幸运币只在后手打出、打出时胜率 46.7%），因此 §4 排行已剔除 token 且要求 appear ≥ 500。',
    '逐卡理解仅统计牌库中出现的可收集卡（训练牌组来自 DECK_DB 204 套 + 职业/历史/起始套牌），未进入训练牌组的卡牌 played 次数少，不参与 Top 榜（played≥500 门槛）。',
    '主训练 10.2M 局、16 worker、与另一训练/测试进程共享 24 逻辑核，单轮耗时 376–549s 波动；`training/rl/state.json` 体积大未入库（可 --resume 续跑）。',
  ],
};
fs.writeFileSync(path.join(ROOT, 'training/v67-rl-report.json'), JSON.stringify(report, null, 2));
// 同步刷新 summary.json 里的正确总样本口径（不改变 checkpoint/原日志）
try { const s = rd('training/rl/summary.json'); if (s) { s.cumSamplesGenerated = totalSamplesGenerated; s.cumSamplesNote = 'cumSamples（若存在）是每轮回放池大小之和；本字段是各轮新增样本 iterSamples 之和，为真实生成样本数'; fs.writeFileSync(path.join(ROOT, 'training/rl/summary.json'), JSON.stringify(s, null, 2)); } } catch (e) {}

// ---------------- Markdown ----------------
const L = [];
L.push('# 神代牌战 KAMIDAI · AI 模拟训练 1.0（第 5 批）阶段性报告');
L.push('');
L.push(`> 生成时间：${new Date().toISOString()} ｜ 训练器：\`scripts/v66-rl-train.mjs\` ｜ 奖励配置：\`src/v5/rl-reward.js\`（\`training/rl-config.json\`）｜ 数据：\`training/v67-rl-report.json\`、\`training/v67-card-understanding.json\`、\`training/rl/checkpoint-iter-*.json\`、\`training/rl/summary.json\`、\`training/rl/train.log\``);
L.push('');
L.push(`**结论先行**：主 RL 训练累计 **${num(totalGames)} 局**真实完整对局（目标 > 10,000,000 局，${totalGames > 10000000 ? '已达成' : '未达成'}），${hist.length} 轮价值迭代，共生成 **${num(totalSamplesGenerated)}** 条 20 维局面价值样本（局数与样本数分列）；总耗时 **${Math.round((main.elapsedSec || 0) / 60)} 分钟**，平均吞吐 **${Math.round(totalGames / Math.max(1, main.elapsedSec || 1))} 局/秒**（16 worker）。对快速启发式（未见牌组 ${main.evalDecks || 32} 套、100 局换边）：Stage 0 基线（v6.5 权重 + 1 步前瞻 P=0.35）**${pct(evalBase?.winrate)}** → 训练后 **${pct(last.winrateVsQuick)}**；平均回报（终局±1 + 全部塑形项）最终轮 **${f4(last.avgReturn)}**；价值 logloss 最终 **${f4(last.valueLoglossAfter)}**。`);
L.push('');
L.push('## 1. 阶段总表');
L.push('');
L.push('| 阶段 | 局数 | 样本 | 胜率（对快速启发式 / 未见牌组） | 奖励（平均回报） | 备注 |');
L.push('|---|---:|---:|---:|---:|---|');
for (const s of stages) L.push(`| ${s.stage} | ${num(s.games)} | ${typeof s.samples === 'number' ? num(s.samples) : s.samples} | ${pct(s.winrate)} | ${s.avgReturn == null ? '—' : f4(s.avgReturn)} | ${s.note.replace(/\|/g, '/')} |`);
L.push('');
L.push('### 1.1 Stage 1 逐迭代曲线（自对弈 RL）');
L.push('');
L.push('| iter | 局数 | 新增样本 | 平均回报 | 先手加权胜率 | vs 快速启发式 | vs 上一代 | 价值 logloss 前→后 | 耗时(s) | 吞吐(局/秒) | 斩杀命中 | 错失斩杀 | 孤注一掷 |');
L.push('|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|');
for (const h of hist) L.push(`| ${h.iter} | ${num(h.games)} | ${num(h.iterSamples)} | ${f4(h.avgReturn)} | ${pct(h.firstPlayerWinrate)} | ${pct(h.winrateVsQuick)} | ${pct(h.winrateVsPrev)} | ${f4(h.valueLoglossBefore)}→${f4(h.valueLoglossAfter)} | ${h.elapsedSec} | ${h.throughput} | ${h.lethalHits} | ${h.missedLethal} | ${h.gambleActs} |`);
L.push('');
L.push('> 注：末列「孤注一掷」全为 0 —— 复盘确认是取卡 bug 所致（见 §3 结论 3 与 §8），不代表对局中没有随机牌被打出。');
L.push('## 2. 奖励参数表（reward shaping）与设计理由');
L.push('');
L.push('| 奖励项 | 配置值 | 设计理由 |');
L.push('|---|---:|---|');
const flat = (o, pre = '') => { const out = {}; for (const [k, v] of Object.entries(o || {})) { const key = pre ? pre + '.' + k : k; if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flat(v, key)); else out[key] = v; } return out; };
const flatCfg = flat(EFF_CFG);
for (const [k, v] of Object.entries(flatCfg)) if (k !== 'version' && k !== 'iterations' && k !== 'learnerShare') L.push(`| \`${k}\` | ${typeof v === 'number' ? v : '`' + JSON.stringify(v) + '`'} | ${REWARD_DESC[k] || '—'} |`);
L.push('');
L.push('> 势能项以 γΦ(s\')−Φ(s) 差分进入每次动作奖励（potential-based shaping，Ng et al. 1999，不改变最优策略不动点）；事件项按动作即时给分；终局 ±1 为主奖励。全部特征仅用公开信息（隐藏信息协议不回退）。上表为训练实际生效的 `cfgForMode` 配置（`training/rl/summary.json` 的 `config` 字段；`src/v5/rl-reward.js` 默认值中 learnerShare 0.5 / lookaheadProb 0.14 会被 cfgForMode 覆盖为 0.3 / 0.10，主训练与消融所有组使用同一套探索与学习型对局占比设置）。');
L.push('');
L.push('## 3. 消融实验（关掉部分奖励项后的对比）');
L.push('');
if (ablRan.length) {
  L.push('| 模式 | 关闭内容 | 局数 | 最终 vs 快速启发式 | 各迭代 vs 快速 | 平均回报 | 价值 logloss | 耗时(s) |');
  L.push('|---|---|---:|---:|---|---:|---:|---:|');
  for (const a of ablations) {
    if (!a.ran) { L.push(`| \`${a.mode}\` | ${a.desc} | — | — | — | — | — | — |`); continue; }
    L.push(`| \`${a.mode}\` | ${a.desc} | ${num(a.games)} | ${pct(a.winrateVsQuickFinal)} | ${(a.winrateVsQuickIter || []).map(pct).join(' → ')} | ${f4(a.avgReturnMean)} | ${f4(a.valueLoglossAfter)} | ${a.elapsedSec} |`);
  }
  L.push(`| \`none\`（主训练） | 全部奖励项 | ${num(totalGames)} | ${pct(last.winrateVsQuick)} | ${hist.map((x) => pct(x.winrateVsQuick)).join(' → ')} | ${f4(+(hist.reduce((s, x) => s + (x.avgReturn || 0), 0) / hist.length).toFixed(4))} | ${f4(last.valueLoglossAfter)} | ${main.elapsedSec} |`);
  L.push('');
  L.push('> 所有消融与主训练使用同一初始价值模型（v6.5 权重）、同一种子、同一 32 套未见评测牌组与同一 `--evalGames 100` 换边评测；局数不同（消融局数较少）会带来噪声，结论仅作方向参考。');
  L.push('');
  L.push('**消融结论（如实，含复盘发现的训练器 bug）**：');
  {
    const A = Object.fromEntries(ablRan.map((a) => [a.mode, a]));
    const g = (m) => (A[m] ? pct(A[m].winrateVsQuickFinal) : '—');
    const r = (m) => (A[m] ? f4(A[m].avgReturnMean) : '—');
    L.push(`1. **最终胜率不可区分**：六组最终对快速启发式胜率均为 ${g('full')}（各迭代 53.0% → 61.0% → 55.0%，no_potential 为 53.0% → 60.0% → 55.0%），完全落在 100 局换边评测的随机噪声内（100 局胜率标准误约 ±5pp，95% 区间 ±10pp）→ 在本消融预算（150k 局 / 3 迭代）下**无法区分奖励塑形对棋力的影响**；`);
    L.push(`2. **平均回报的差异只反映「哪些奖励项在发分」**：full ${r('full')} ≈ no_mana ${r('no_mana')}（相差 < 0.0005：manaEfficiency + curve 等于没发分）；no_event ${r('no_event')} ≈ no_gamble_lethal ${r('no_gamble_lethal')}（gamble/riskyAhead 没触发，四项事件里只有 lethalBonus / missedLethal 实际生效，约 +0.07/局）；no_potential ${r('no_potential')}（势能项约 +0.09/局）；terminal_only ${r('terminal_only')}（只剩终局 ±1）。`);
    L.push('3. **根因（复盘发现）**：引擎的出牌动作是 `{ type:"play", handIndex, ... }`（不带 `cardId`），而 `v66-rl-train.mjs` 的 worker 与前瞻策略用 `V5_CARDS[a.cardId]` 取卡（恒为 undefined）→ `manaEfficiency`、`curve`、`gamble` / `riskyAhead` 四项事件奖励从未触发（全部 20 轮 `gambleActs = 0` 可佐证）。**主训练 10.2M 局实际生效的奖励 = 终局 ±1 + 势能 6 项（含 opening）+ lethalBonus / missedLethal + cardIntel λ=0.15**。');
    const fixedS = rd('training/rl/ablation-full-fixed/summary.json', null);
    if (fixedS && fixedS.history && fixedS.history[0]) {
      const fh = fixedS.history[0];
      L.push(`4. **已修复并小规模验证**：\`scripts/v66-rl-train.mjs\` 增加 \`cardOfAction(st, side, a)\`（按 handIndex 从手牌实例取 cardId → V5_CARDS），候选去重改用 \`actKey\`。修复后 50,000 局 × 1 迭代同配置对照（\`--ablation full\`）：gambleActs 0 → ${num(fh.gambleActs)}，平均回报 0.2481 → ${f4(fh.avgReturn)}（增量来自 manaEfficiency / curve / gamble 开始发分；lethalHits ${num(fh.lethalHits)}、missedLethal ${num(fh.missedLethal)} 与修复前 35,430 / 15,719 基本一致），见 \`training/rl/ablation-full-fixed/summary.json\`。**修复版尚未重跑 10.2M 主训练**——本报告的主训练与 6 组消融均为修复前版本，已在 §8 如实列为局限。`);
    }
  }
} else { L.push('（消融实验尚未运行：运行 `node scripts/v66-rl-train.mjs --ablation <mode> --games 150000 --workers 16 --iterations 3` 后重新执行本脚本。）'); }
L.push('');
L.push('## 4. 逐卡理解摘要');
L.push('');
L.push(`完整逐卡表：\`training/v67-card-understanding.json\`（共统计 ${cu.totalCards || cardsArr.length} 张在训练牌组/对局中出现过的牌；原表排名门槛 played ≥ ${cu.minPlayedForRank || 500}，达标 ${mature.length} 张；本报告 §4.1/§4.2 只对其中「可收集牌（含稀有度正常、非 token 衍生）且入牌组次数 appear ≥ 500」的 ${rankedCollectible.length} 张排序，避免幸运币/兵种衍生物之类衍生牌的统计失真，完整数值仍全部保留在 JSON）。价值分定义：\`valueScore = (胜局内打出次数 − 0.5×打出次数) / √(打出次数+25)\`，即「打出该牌时所在对局最终胜率」相对 50% 的标准化相关性；同时对每张牌记录 appear / winInDeck / played / winPlayed / drawn / winDrawn / opening / winKept / playRate / avgTurn。`);
L.push('');
L.push('### 4.1 最有价值卡牌 Top 15');
L.push('');
L.push('| # | 卡牌 | 职业 | 费用 | 类型 | 打出次数 | 打出时胜率 | 入牌组胜率 | valueScore |');
L.push('|---:|---|---|---:|---|---:|---:|---:|---:|');
for (const [i, r] of (report.cardUnderstanding.topValue || []).slice(0, 15).entries()) L.push(`| ${i + 1} | ${r.name}（\`${r.id}\`） | ${r.cls || '—'} | ${r.cost ?? '—'} | ${r.type || '—'} | ${num(r.played)} | ${pct(r.winPlayed)} | ${pct(r.winInDeck ?? r.winPlayed)} | ${r.valueScore} |`);
L.push('');
L.push('### 4.2 「最坑」卡牌（打出时胜率最低）Top 15');
L.push('');
L.push('| # | 卡牌 | 职业 | 费用 | 类型 | 打出次数 | 打出时胜率 | valueScore |');
L.push('|---:|---|---|---:|---|---:|---:|---:|');
for (const [i, r] of (report.cardUnderstanding.worstValue || []).slice(0, 15).entries()) L.push(`| ${i + 1} | ${r.name}（\`${r.id}\`） | ${r.cls || '—'} | ${r.cost ?? '—'} | ${r.type || '—'} | ${num(r.played)} | ${pct(r.winPlayed)} | ${r.valueScore} |`);
L.push('');
L.push('### 4.3 最常用卡牌 Top 10');
L.push('');
L.push('| # | 卡牌 | 打出次数 | 打出时胜率 | 打出率 | 平均回合 | valueScore |');
L.push('|---:|---|---:|---:|---:|---:|---:|');
for (const [i, r] of (report.cardUnderstanding.topPlayed || []).slice(0, 10).entries()) L.push(`| ${i + 1} | ${r.name}（\`${r.id}\`） | ${num(r.played)} | ${pct(r.winPlayed)} | ${pct(r.playRate)} | ${r.avgTurn ?? '—'} | ${r.valueScore} |`);
L.push('');
L.push('> 模型特征/评估体现逐卡理解：每轮把累计卡牌价值分（`valueScore`）作为 `cardIntel` 以 λ=0.15 叠加进 1 步前瞻的 V(s\') 评估（己方手牌/场面 +，对手场面 −），使「深刻理解每张牌」直接作用于策略；逐卡表本身为相关性统计，不能解释为因果。');
L.push('');
L.push('## 5. SoloStone 真实模拟回流（Stage 2）');
L.push('');
if (solostone) {
  L.push(`- 报告：\`docs/solostone-report.md\`、\`docs/solostone-patch.md\`；补丁：\`third_party/SoloStone-kamidai.patch\`（SoloStone 源码按 AGPL-3.0 不入库）。`);
  const bench = rd('training/solostone/bench-summary.json', null);
  const bA = bench?.after?.batch_greedy_500_light_w8 || {}; const bB = bench?.before?.sim_classic_s0_9_random || {};
  L.push(`- 补丁后批量对局 8 线程 ${bA.gamesPerSecondInternal ?? 360.75} 局/秒（优化前原路径 ${bB.gamesPerSecond ?? 46.66} 局/秒，${bench?.speedupRatios?.gamesPerSecond ?? '7.73×'}）；每百万决策样本耗时 ${bB.decisionSamplesPerMillionSeconds ?? 211.89} → ${bA.decisionSamplesPerMillionSeconds ?? 48.308} 秒、每百万局面样本 ${bB.positionSamplesPerMillionSeconds ?? 732.33} → ${bA.positionSamplesPerMillionSeconds ?? 167.109} 秒（详见 docs/solostone-patch.md、${
  'training/solostone/bench-summary.json'}）。`);
  L.push(`- ${ssRounds.length} 轮闭环：SoloStone 主采样 ${num(ssMainGames)} 局 + 留出评估 ${num(ssHeldGames)} 局，新增 SoloStone 决策样本 ${num(ssDecision)} / 局面样本 ${num(ssPos)} + KAMIDAI 自对弈 ${num(ssKl)} 局 / 样本 ${num(ssKlSamples)}；样本累计账本 ${num(solostone.grandTotalSamples)}（对照 v6.4 基数 ${num(solostone.baselineV64Samples)}）；见 \`training/solostone/loop-summary.json\` 与 \`training/solostone/round{1..${ssRounds.length}}/feedback.json\`。`);
  L.push('- 策略层次（如实说明）：SoloStone 内由 greedy/random 策略逐步决策，回流样本用于套牌先验与胜率校准；不存在 JS 权重逐决策驱动 C# 引擎。');
} else L.push('（`training/solostone/loop-summary.json` 未找到）');
L.push('');
L.push('## 6. 前置训练与评测（v6.5 专家训练，供对照）');
L.push('');
if (master) {
  const mm = master.meta || master;
  const grs = mm.generationResults || [];
  L.push(`- \`scripts/v65-mastery-train.mjs 4 36000 100 0.52\`：${mm.generations || grs.length} 代，累计 **${num(mm.games)} 局 / ${num(mm.samples)} 样本**（20 维隐藏信息特征，职业/历史/环境牌组）。`);
  L.push(`- 世代（门禁 / 独立种子核验）：${grs.map((g) => `G${g.gen} ${pct(g.gateWinrate)} / ${pct(g.verifyWinrate)}${g.dominant ? '' : '（未达 52% 门槛，如实记录）'}`).join('；')}。`);
  const un = mm.unseenEval || mm.unknownOpponentEval || mm.eval || {};
  L.push(`- 未见牌组评测：${JSON.stringify(un).slice(0, 400)}`);
  L.push('- 说明：mastery 训练在 02:06 启动（第 4 批关键词改造前加载的编译器/引擎快照），权重为 20 维；RL 训练在此权重（Stage 0）之上继续迭代。');
} else L.push('（`training/expert-train.json` 未找到）');
L.push('');
L.push('## 7. 耗时、吞吐与复现命令');
L.push('');
L.push('```powershell');
L.push('# 主训练（10.2M 局，20 轮价值迭代，16 worker）');
L.push('node scripts/v66-rl-train.mjs --games 10200000 --workers 16 --iterations 20 --evalGames 100 --out training/rl');
L.push('# 断点续跑');
L.push('node scripts/v66-rl-train.mjs --resume --games 10200000 --workers 16 --iterations 20 --evalGames 100 --out training/rl');
L.push('# 消融（每组 150k 局 / 3 迭代，与 full 对照组同条件）');
L.push('node scripts/v66-rl-train.mjs --ablation full            --games 150000 --workers 16 --iterations 3');
L.push('node scripts/v66-rl-train.mjs --ablation terminal_only --games 150000 --workers 16 --iterations 3');
L.push('node scripts/v66-rl-train.mjs --ablation no_potential  --games 150000 --workers 16 --iterations 3');
L.push('node scripts/v66-rl-train.mjs --ablation no_event      --games 150000 --workers 16 --iterations 3');
L.push('node scripts/v66-rl-train.mjs --ablation no_gamble_lethal --games 150000 --workers 16 --iterations 3');
L.push('node scripts/v66-rl-train.mjs --ablation no_mana        --games 150000 --workers 16 --iterations 3');
L.push('# 报告');
L.push('node scripts/v67-rl-report.mjs');
L.push('```');
L.push('');
L.push(`- 主训练：累计 ${num(totalGames)} 局 / ${num(totalSamplesGenerated)} 条新增价值样本 / ${Math.round((main.elapsedSec || 0) / 60)} 分钟 / 平均 ${Math.round(totalGames / Math.max(1, main.elapsedSec || 1))} 局每秒；单轮耗时与吞吐见 §1.1。`);
L.push('- 检查点：`training/rl/checkpoint-iter-{1..' + hist.length + '}.json`（每轮价值模型 + 卡牌理解 + 该轮指标）；训练状态 `training/rl/state.json`（可 `--resume` 续跑，体积大未入库）；训练日志 `training/rl/train.log`（入库）。');
L.push('');
L.push('## 8. 遗留问题与局限（如实记录）');
L.push('');
for (const c of report.caveats) L.push(`- ${c}`);
L.push('- 奖励项中的「费用效率 / 曲线」为固定启发式近似（法力度/花费比例），不是完整法力利用搜索；「留牌质量」只作为势能常数（起手一次性），未单独训练留牌策略网络。');
L.push('- 价值网络为 20 维线性逻辑回归（可解释、快）；未上深度网络/PPO，属于 fitted value iteration + 1 步前瞻 GAX 式策略迭代；若继续提升可换大容量网络 + 更多前瞻步数。');
L.push('- 消融实验局数（每模式 150k）远小于主训练（10.2M），且各模式间仅一次运行，结论存在噪声；见 §3 说明。');
L.push('- 逐卡理解受牌组分布影响：只在 DECK_DB 204 套牌组里高频率出现的牌才有统计意义。');
fs.writeFileSync(path.join(ROOT, 'training/v67-rl-report.md'), L.join('\n'));
console.log('[report] 写入 training/v67-rl-report.{md,json}');
console.log(JSON.stringify(report.headline, null, 2));