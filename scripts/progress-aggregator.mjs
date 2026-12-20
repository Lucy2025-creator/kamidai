// KAMIDAI v7.3 · 进步追踪聚合器（只读 JSON，防御式降级；缺失字段为 null，不伪造数据）
//
// 数据源（均为公开训练/评测汇总，不含对手隐藏手牌/牌库/奥秘身份）：
//   · training/v73/solo/mix-design.json     阶段配比 / HP 桥接状态
//   · training/strength/round-index.json     按轮次 ELO 榜归档
//   · training/strength-report.json           节点 ELO / CI / 对局记录
//   · training/v73/belief/smoke.json         卡组识别 Top-1 / 触发分层 / 校准 ECE / 配对对比
//   · training/v73/train/summary.json        搜索配置 / 决策质量 / 对手分项
//   · training/milestones/timeline.json       每 1M 局里程碑识别/结构指标与 delta
//   · training/v71/solo/status.json          100M 进度 / 局每秒 / ETA
//   · showcase 精选池                          旁路真实对局滚动胜率（明确标注来源）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWeightsMeta } from './monitor-common.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJsonSafe(rel) {
  try {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }

// Wilson 95% 置信区间（胜率 p = wins/games）
function wilson(wins, games) {
  if (!games || games <= 0) return { lower: null, upper: null };
  const p = wins / games;
  const z = 1.96;
  const denom = 1 + (z * z) / games;
  const center = (p + (z * z) / (2 * games)) / denom;
  const half = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * games)) / games) / denom;
  return { lower: Number(Math.max(0, center - half).toFixed(4)), upper: Number(Math.min(1, center + half).toFixed(4)) };
}

function pickPhase(totalGames, mix) {
  if (!mix || !Array.isArray(mix.phases) || !mix.phases.length) return null;
  const phases = mix.phases;
  let current = phases[phases.length - 1];
  for (const ph of phases) {
    if (ph.untilGames == null || totalGames == null || totalGames < ph.untilGames) { current = ph; break; }
  }
  // HP 主配比阶段仅在桥接 ready 后进入
  if (current.id === 2 && !(mix.bridges?.hp?.ready)) current = phases[1] || current;
  return {
    id: current.id,
    name: current.name,
    untilGames: num(current.untilGames),
    hpAllowed: !!current.hpAllowed,
    opponents: current.opponents ? { ...current.opponents } : null,
    description: current.description || null,
  };
}

function buildElo(roundIndex, report) {
  const rounds = Array.isArray(roundIndex?.index) ? roundIndex.index.map((r) => ({
    round: num(r.round),
    archivedAt: r.archivedAt || null,
    note: r.note || null,
    topNode: r.topNode ? { id: r.topNode.id, elo: num(r.topNode.elo) } : null,
  })) : [];

  const nodes = Array.isArray(report?.nodes) ? report.nodes.map((n) => ({
    id: n.id, label: n.label || n.id, kind: n.kind || null,
    elo: num(n.elo), eloLower: num(n.eloLower), eloUpper: num(n.eloUpper), seElo: num(n.seElo),
    games: num(n.games), wins: num(n.wins), losses: num(n.losses), draws: num(n.draws),
    source: n.source || null,
  })) : [];

  const current = rounds.length ? rounds[rounds.length - 1].topNode : (nodes[0] || null);
  let eloDelta = null;
  let note = 'round-1 基线，无上一轮对比';
  if (rounds.length >= 2) {
    const a = rounds[rounds.length - 2].topNode?.elo;
    const b = rounds[rounds.length - 1].topNode?.elo;
    if (a != null && b != null) {
      eloDelta = Number((b - a).toFixed(2));
      note = eloDelta >= 0 ? `较上一轮 +${eloDelta}` : `较上一轮 ${eloDelta}`;
    }
  }
  return {
    current,
    nodes,
    rounds,
    delta: { eloDelta, note },
    highestVersion: report?.highestVersion || null,
    deployed: report?.deployed || null,
  };
}

function buildBelief(smoke) {
  if (!smoke) return null;
  const results = Array.isArray(smoke.results) ? smoke.results : [];
  const byOpponent = results.map((r) => {
    const o = r.overall || {};
    const rec = r.recognition || {};
    const layers = r.layers || {};
    const cal = r.calibration || {};
    return {
      opponent: r.opponent || null,
      games: num(o.games), wins: num(o.wins), losses: num(o.losses), draws: num(o.draws),
      winrate: num(o.winrate), ci95: o.ci95 || null,
      gamesWithPrediction: num(rec.gamesWithPrediction),
      top1Accuracy: num(rec.top1Accuracy),
      triggeredCorrect: num(layers.triggeredCorrect?.games),
      triggeredWrong: num(layers.triggeredWrong?.games),
      ece: num(cal.ece),
    };
  });
  const top1s = byOpponent.map((b) => b.top1Accuracy).filter((v) => v != null);
  const eces = byOpponent.map((b) => b.ece).filter((v) => v != null);
  const comparisons = Array.isArray(smoke.comparisons) ? smoke.comparisons.map((c) => ({
    opponent: c.opponent || null,
    baselineWinrate: num(c.baselineWinrate),
    treatmentWinrate: num(c.treatmentWinrate),
    deltaWinrate: num(c.deltaWinrate),
    p: num(c.pairedBootstrap?.p),
    pairs: num(c.pairs),
  })) : [];
  return {
    source: 'training/v73/belief/smoke.json',
    protocol: smoke.protocol || null,
    top1: top1s.length ? Number((top1s.reduce((a, b) => a + b, 0) / top1s.length).toFixed(4)) : null,
    ece: eces.length ? Number((eces.reduce((a, b) => a + b, 0) / eces.length).toFixed(4)) : null,
    byOpponent,
    comparisons,
  };
}

function buildSearch(summary) {
  if (!summary) return null;
  const s = summary.search || {};
  return {
    source: 'training/v73/train/summary.json',
    iterations: num(summary.iterations),
    cumGames: num(summary.cumGames),
    cumSamples: num(summary.cumSamples),
    decisions: num(summary.decisions),
    searched: num(summary.searched),
    searchRatio: num(summary.searchRatio),
    avgReturn: num(summary.avgReturn),
    entropy: num(summary.entropy),
    depth: num(s.depth), width: num(s.width), worlds: num(s.worlds), budget: num(s.budget),
    puctC: num(s.puctC), determinize: s.determinize || null,
  };
}

function buildMilestones(timeline) {
  if (!timeline || !Array.isArray(timeline.milestones)) return [];
  return timeline.milestones.map((m) => ({
    milestone: num(m.milestone),
    totalGames: num(m.totalGames),
    generatedAt: m.generatedAt || null,
    status: m.status || null,
    recognition: m.recognition ? {
      top1: num(m.recognition.top1), top5: num(m.recognition.top5),
      confidence: num(m.recognition.confidence), entropy: num(m.recognition.entropy),
      samples: num(m.recognition.samples),
    } : null,
    structure: m.structure ? {
      keyCardRecall: num(m.structure.keyCardRecall),
      curveMatch: num(m.structure.curveMatch),
      comboRecall: num(m.structure.comboRecall),
      samples: num(m.structure.samples),
    } : null,
    delta: m.delta ? {
      previous: num(m.delta.previous),
      recognition: m.delta.recognition || null,
      structure: m.delta.structure || null,
      note: m.delta.note || null,
      // 无显著性字段时如实标注
      significance: m.delta.significance || '同源/不显著/样本不足',
    } : null,
  }));
}

function buildOpponents(summary) {
  if (!summary) return null;
  const mix = summary.opponentMix || null;
  const record = summary.opponentRecord || null;
  const out = { mix, record: null };
  if (record && typeof record === 'object') {
    out.record = Object.entries(record).map(([k, v]) => {
      const g = v?.games || 0, w = v?.wins || 0, l = v?.losses || 0, d = v?.draws || 0;
      return {
        opponent: k, games: num(v?.games), wins: num(v?.wins), losses: num(v?.losses), draws: num(v?.draws),
        winrate: g ? Number((w / g).toFixed(4)) : null,
        ci95: wilson(w, g),
      };
    });
  }
  return out;
}

function buildProgress(showcasePool) {
  const mix = readJsonSafe(path.join('training', 'v73', 'solo', 'mix-design.json'));
  const roundIndex = readJsonSafe(path.join('training', 'strength', 'round-index.json'));
  const report = readJsonSafe(path.join('training', 'strength-report.json'));
  const smoke = readJsonSafe(path.join('training', 'v73', 'belief', 'smoke.json'));
  const summary = readJsonSafe(path.join('training', 'v73', 'train', 'summary.json'));
  const timeline = readJsonSafe(path.join('training', 'milestones', 'timeline.json'));
  const soloStatus = readJsonSafe(path.join('training', 'v71', 'solo', 'status.json'));

  // 精选池滚动胜率（旁路真实对局；非 SoloStone 非模型对局）
  let winrate = { source: 'showcase 精选池（旁路 JS 引擎对局）', games: 0, wins: 0, losses: 0, draws: 0, winrate: null, ci95: null, recent: [] };
  if (showcasePool && typeof showcasePool.list === 'function') {
    const items = showcasePool.list({ pageSize: 1000 }).items;
    const wins = items.filter((m) => m.winner === 'player').length;
    const losses = items.filter((m) => m.winner === 'enemy').length;
    const draws = items.filter((m) => m.winner === 'draw').length;
    const games = items.length;
    winrate = {
      source: 'showcase 精选池（旁路 JS 引擎对局；非 SoloStone 非模型对局）',
      games, wins, losses, draws,
      winrate: games ? Number((wins / games).toFixed(4)) : null,
      ci95: wilson(wins, games),
      recent: items.slice(-100).map((m) => ({
        ts: m.ts || null, winner: m.winner || null,
        outcome: m.winner === 'player' ? 1 : m.winner === 'enemy' ? 0 : 0.5,
        opponentType: m.opponentType || null,
      })),
    };
  }

  const totalGames = num(soloStatus?.totalGames) ?? num(summary?.cumGames);
  const rolling = num(soloStatus?.rollingGamesPerSec);
  const session = num(soloStatus?.sessionGamesPerSec);
  const TARGET = 100_000_000;
  const remaining = totalGames != null ? Math.max(0, TARGET - totalGames) : null;
  const etaSec = remaining != null && rolling && rolling > 0 ? Number((remaining / rolling).toFixed(1)) : null;

  let weights = null;
  try { weights = readWeightsMeta(); } catch { weights = { available: false }; }

  return {
    generatedAt: new Date().toISOString(),
    sources: {
      mixDesign: 'training/v73/solo/mix-design.json',
      eloRounds: 'training/strength/round-index.json',
      eloReport: 'training/strength-report.json',
      belief: 'training/v73/belief/smoke.json',
      search: 'training/v73/train/summary.json',
      milestones: 'training/milestones/timeline.json',
      solo: 'training/v71/solo/status.json',
      showcase: 'showcase 精选池',
    },
    weights: weights ? { version: weights.version || null, trainingDate: weights.trainingDate || null, unseenWinrate: weights.unseenWinrate ?? null, available: !!weights.available } : null,
    phase: pickPhase(totalGames, mix) ? (() => {
      const bridges = mix?.bridges || {};
      const bridge = (b) => (bridges?.[b] ? { status: bridges[b].status || null, ready: !!bridges[b].ready, adapter: bridges[b].adapter || null, note: bridges[b].note || null } : null);
      return {
        current: pickPhase(totalGames, mix),
        phases: Array.isArray(mix?.phases) ? mix.phases.map((p) => ({
          id: p.id, name: p.name, untilGames: num(p.untilGames), hpAllowed: !!p.hpAllowed,
          opponents: p.opponents ? { ...p.opponents } : null,
        })) : [],
        hpBridge: bridge('hp'),
        bridges: { hp: bridge('hp'), league: bridge('league'), openai: bridge('openai') },
      };
    })() : null,
    winrate,
    elo: buildElo(roundIndex, report),
    belief: buildBelief(smoke),
    search: buildSearch(summary),
    milestones: buildMilestones(timeline),
    opponents: buildOpponents(summary),
    progress: {
      targetGames: TARGET,
      totalGames,
      rollingGamesPerSec: rolling,
      sessionGamesPerSec: session,
      remainingGames: remaining,
      etaSec,
      source: 'training/v71/solo/status.json（100M 常驻训练）',
    },
  };
}

export { buildProgress, wilson };
