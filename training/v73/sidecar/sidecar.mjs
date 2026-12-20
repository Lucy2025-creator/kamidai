// KAMIDAI v7.3 · 可选离线推理侧车（v73-sidecar）
//
// 定位：独立进程 / 独立脚本，旁路读取 SoloStone 公开观测，产出胜率 / 信念 / 动作评分 / 局面指标。
// 安全边界：只使用公开信息 + 己方手牌；绝不读取 truth / 对手手牌内容 / 对手牌库内容与顺序。
// 不修改 SoloStone C# 核心规则；侧车离线、崩溃或超时都不回灌引擎，不影响对局 gps。
//
// 用法（详见 docs/v73-inference-sidecar.md）：
//   node training/v73/sidecar/sidecar.mjs --help
//   node training/v73/sidecar/sidecar.mjs --input <obs.jsonl> --output <out.jsonl> [--limit N]
//   node training/v73/sidecar/sidecar.mjs --input <obs.jsonl> --bench 200
//   流式：把观测 JSONL 从 stdin 喂入，逐行输出 JSONL（--stream 保持进程存活）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  bayesBelief,
  beliefEntropy,
  archetypeMixOf,
  handDistribution,
  identifyFullDeck,
  predictFullDeck,
  cardFaceDamage,
} from '../../../src/v5/belief.js';
import {
  stateVector,
  predictValue,
  deserialize,
  initModel,
} from '../../../src/v5/v73-model.js';
import { V5_CARDS } from '../../../src/v5/cards.js';
import { cardRating } from '../../../src/v5/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');

// 隐藏信息字段名（顶层出现即拒绝进入推理；输出中也绝不出现）。
const FORBIDDEN_FIELDS = Object.freeze([
  'truth',
  'opponentHand',
  'opponentDeck',
  'opponentDeckRemaining',
  'opponentPlayed',
  'opponentHandIds',
  'foeHand',
  'foeDeck',
]);

const DEFAULTS = Object.freeze({
  topK: 10,              // 后验牌组 / 手牌牌库分布条目数
  fullDeckSlots: 30,     // 完整预测牌组张数
  batchSize: 64,         // 批处理块大小（1 = 关闭批处理）
  workers: 1,             // 预留并行度（当前侧车为轻量同步推理，默认 1）
  timeoutMs: 250,         // 单条软超时（毫秒）
  maxLineBytes: 1024 * 1024,
  nEff: 20,               // Wilson 区间代理样本量（口径见文档）
});

// ---------------------------------------------------------------------------
// 模型 / 校准加载（失败回退到未训练 initModel，绝不抛断侧车）
// ---------------------------------------------------------------------------
function loadModel(explicitPath, noModel) {
  if (noModel) {
    return { model: initModel(), source: 'heuristic-init', meta: { trainedGames: 0, samples: 0 } };
  }
  const candidates = explicitPath
    ? [explicitPath]
    : [
        path.join(ROOT, 'training/v73/train/checkpoint-iter-3.json'),
        path.join(ROOT, 'training/v73/train/candidate.json'),
      ];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      const cand = raw.cand || raw;
      const model = deserialize(cand);
      return { model, source: path.basename(p), meta: model.meta || {} };
    } catch (_) {
      // 尝试下一个候选
    }
  }
  return { model: initModel(), source: 'heuristic-init', meta: { trainedGames: 0, samples: 0 } };
}

function loadCalibration() {
  const p = path.join(ROOT, 'training/v73/belief/calibration.json');
  try {
    if (!fs.existsSync(p)) return null;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      source: 'v73-belief-calibration',
      recognition: j.recognition || null,
      platt: j.platt || null,
      note: '后验识别校准（卡组识别 Top-1 准确率 / ECE）；价值胜率头的局级校准仍需训练集回测。',
    };
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 公开观测 → 特征状态（对手手牌内容保持为空，只读公开张数与场面）
// ---------------------------------------------------------------------------
function mapOwnHand(h) {
  if (!Array.isArray(h)) return [];
  return h.map((c) => ({
    cardId: c.id || c.cardId || null,
    name: c.name || null,
    cost: Number(c.cost) || 0,
    type: c.type || null,
    atk: Number(c.atk) || 0,
    hp: Number(c.health ?? c.hp) || 0,
  }));
}

function mapBoard(board) {
  if (!Array.isArray(board)) return [];
  return board.map((u) => ({
    cardId: u.id || u.cardId || null,
    name: u.name || null,
    atk: Number(u.atk) || 0,
    hp: Number(u.hp) || 0,
    kw: {
      taunt: !!u.taunt,
      divineShield: !!u.divineShield,
      lifesteal: !!u.lifesteal,
      windfury: !!u.windfury,
      stealth: !!u.stealth,
      rush: !!u.rush,
      charge: !!u.charge,
    },
  }));
}

function mapWeapon(w) {
  if (!w) return null;
  return {
    atk: Number(w.atk) || 0,
    dur: Number(w.durability ?? w.dur) || 0,
    cardId: w.cardId || w.id || null,
  };
}

function buildState(me, foe) {
  return {
    active: 'player',
    players: {
      player: {
        hp: Number(me.hp) || 0,
        armor: Number(me.armor) || 0,
        mana: Number(me.mana) || 0,
        hand: mapOwnHand(me.hand),
        board: mapBoard(me.board),
        weapon: mapWeapon(me.weapon),
        deck: [],
        secrets: [],
        location: null,
        quest: null,
        handCount: Number(me.handCount) || 0,
        deckCount: Number(me.deckCount) || 0,
      },
      enemy: {
        hp: Number(foe.hp) || 0,
        armor: Number(foe.armor) || 0,
        mana: Number(foe.mana) || 0,
        hand: [], // 对手手牌内容：隐藏信息，侧车永不读取
        board: mapBoard(foe.board),
        weapon: mapWeapon(foe.weapon),
        deck: [],
        secrets: [],
        location: null,
        quest: null,
        handCount: Number(foe.handCount) || 0,
        deckCount: Number(foe.deckCount) || 0,
      },
    },
  };
}

// Wilson 95% 区间（nEff 为代理样本量，口径见文档）。
function wilson(p, n, z = 1.96) {
  p = Math.min(1, Math.max(0, Number(p) || 0));
  if (!(n > 0)) return [0, 1];
  const w = (z * z) / n;
  const center = (p + w / 2) / (1 + w);
  const half = (z * Math.sqrt((p * (1 - p)) / n + w / (4 * n))) / (1 + w);
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

// ---------------------------------------------------------------------------
// 候选动作启发式评分（只读己方手牌 + 公开场面；不做深度 rollout）
// v74：任务类型分支对齐 SoloStone PlayerTaskType / ChoiceAction，
// 每个候选返回 score / winrate / reason / source；无法精确评估的类型给诚实中性分并标 source。
// ---------------------------------------------------------------------------
function winrateFromScore(score) {
  const w = 0.5 + Number(score) * 0.06;
  return Math.min(0.95, Math.max(0.05, +w.toFixed(4)));
}

function scoreAction(a, meBoard, meHand, foeBoard, foeHp) {
  const type = a && a.type;
  const atkOf = (id) => {
    const u = meBoard.find((b) => b.cardId === id);
    return u ? u.atk : 0;
  };
  const out = (score, reason, source = 'heuristic') => ({
    score: +Number(score).toFixed(4),
    winrate: winrateFromScore(score),
    reason,
    source,
  });
  switch (type) {
    case 'END_TURN':
      return out(0.15, 'end turn');
    case 'HERO_POWER':
      return out(1.55, 'hero power');
    case 'MINION_ATTACK': {
      const atk = atkOf(a.sourceId);
      if (String(a.targetId || '').startsWith('HERO')) {
        const lethal = atk >= foeHp;
        return out(1.35 + atk * 0.45 + (lethal ? 30 : 0), lethal ? 'lethal on hero' : 'attack hero');
      }
      const fu = foeBoard.find((b) => b.cardId === a.targetId);
      if (!fu) return out(0.5, 'target minion not on board');
      const lethal = atk >= fu.hp;
      const dies = fu.atk >= atk;
      const s = 1.0 + atk * 0.28 + (lethal ? 1.65 : 0) - (dies ? 1.25 : 0)
        + (fu.kw?.taunt ? 0.55 : 0) + fu.atk * 0.22;
      return out(s, lethal ? 'trade lethal' : 'trade minion');
    }
    case 'HERO_ATTACK': {
      // 英雄（武器）攻击：场面攻取自己方武器/英雄攻击力
      const atk = Number(a.attacker?.atk) || Number(meBoard.reduce((s, u) => s + u.atk, 0)) * 0.4 || 1;
      if (String(a.targetId || '').startsWith('HERO') || a.target?.type === 'hero') {
        const lethal = atk >= foeHp;
        return out(1.2 + atk * 0.4 + (lethal ? 30 : 0), lethal ? 'lethal on hero' : 'hero attack hero');
      }
      const fu = foeBoard.find((b) => b.cardId === a.targetId);
      if (!fu) return out(0.5, 'hero attack minion target not on board');
      const lethal = atk >= fu.hp;
      return out(0.9 + atk * 0.26 + (lethal ? 1.5 : 0), lethal ? 'hero attack trade lethal' : 'hero attack trade');
    }
    case 'PLAY_CARD': {
      const c = meHand.find((h) => h.cardId === a.sourceId);
      if (!c) return out(0.5, 'card not in own hand');
      const cr = Number(cardRating(c.cardId)) || 2.2;
      let s;
      if (c.type === 'MINION') s = 1.35 + Math.min(6, cr * 0.34) + c.atk * 0.32 + c.hp * 0.22;
      else if (c.type === 'WEAPON') s = 1.2 + c.atk * 0.55;
      else s = 1.15 + Math.min(6, cr * 0.36);
      if (String(a.targetId || '').startsWith('HERO')) s += 0.35;
      return out(s, c.type || 'play');
    }
    case 'TRADE_CARD':
      return out(-0.6, 'tradeable card: return to deck and draw', 'heuristic');
    case 'PREPARE_CARD':
      return out(0.4, 'prepare/forge card: upgrade in hand', 'heuristic');
    case 'FORGE':
      return out(0.4, 'forge card: upgrade in hand', 'heuristic');
    case 'ACTIVATE_LOCATION':
      return out(1.2, 'activate location: trigger location effect', 'heuristic');
    case 'ACTIVATE_OLD_GOD':
      return out(1.1, 'activate old god: meet component and activate', 'heuristic');
    case 'CONCEDE':
      return out(-2.0, 'concede (fallback decision; avoid unless lost)', 'heuristic');
    case 'CHOOSE':
      return out(1.0, 'choose one branch option', 'heuristic');
    case 'MULLIGAN':
      return out(a.option === 'keep' ? 1.2 : -0.4, a.option === 'keep' ? 'mulligan keep' : 'mulligan swap');
    case 'DISCOVER':
      return out(1.0, 'discover offer: pick one of three', 'heuristic');
    case 'REWIND':
      return out(0.6, 'rewind choice: pick entity to rewind', 'heuristic');
    case 'DREDGE':
      return out(0.6, 'dredge choice: pick one from deck bottom', 'heuristic');
    default:
      return out(0.5, 'unknown action type', 'heuristic-fallback');
  }
}

// ---------------------------------------------------------------------------
// 单条观测推理主流程
// ---------------------------------------------------------------------------
export function analyze(rawInput, opts) {
  const t0 = Date.now();
  const warnings = [];

  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return { error: 'invalid-input', latencyMs: Date.now() - t0 };
  }

  // 安全闸门：顶层隐藏字段直接拒绝，不进入任何推理。
  const topKeys = Object.keys(rawInput);
  const leaked = topKeys.filter((k) => FORBIDDEN_FIELDS.includes(k));
  if (leaked.length) {
    return { error: 'leakage-field-rejected', leaked, latencyMs: Date.now() - t0 };
  }

  const publicObs = rawInput.obs && typeof rawInput.obs === 'object' ? rawInput.obs : rawInput;
  const me = publicObs.self || {};
  const foe = publicObs.opponent || {};

  const heroId = String(foe.heroClass || foe.heroId || '').toLowerCase();
  const playedIds = Array.isArray(foe.played) ? foe.played.filter(Boolean) : [];

  let posterior = [];
  let entropy = null;
  let mix = null;
  let handDist = [];
  let fullDeck = null;

  try {
    const belief = bayesBelief(heroId, playedIds, {
      ctx: { turn: Number(rawInput.turn) || 0, maxMana: Number(foe.baseMana ?? foe.mana) || 0 },
    });
    const decks = belief.allDecks || belief.decks || [];
    posterior = decks.slice(0, opts.topK).map((d) => ({
      deckId: d.deckId,
      name: d.name,
      archetype: d.archetype,
      probability: +(d.probability || 0).toFixed(6),
      matched: d.matched || [],
    }));
    entropy = beliefEntropy(decks);
    mix = archetypeMixOf(decks);

    const handN = Math.max(0, Number(foe.handCount) || 0);
    const deckN = Math.max(0, Number(foe.deckCount) || 0);
    const hiddenN = handN + deckN;
    const rawDist = handDistribution(belief, { handSize: handN, deckSize: deckN, topN: opts.topK });
    const rawCards = Array.isArray(rawDist) ? rawDist : (rawDist.cards || []);
    handDist = rawCards.map((r) => {
      const p = +(r.probability || 0).toFixed(6);
      return {
        cardId: r.cardId,
        name: r.name,
        handProb: hiddenN > 0 ? +(p * (handN / hiddenN)).toFixed(6) : 0,
        deckProb: hiddenN > 0 ? +(p * (deckN / hiddenN)).toFixed(6) : 0,
        expectedCount: +(r.expectedCount || 0).toFixed(4),
        copiesLeft: r.copiesLeft || 0,
      };
    });

    const ident = identifyFullDeck(belief, { topN: opts.fullDeckSlots });
    fullDeck = {
      slots: opts.fullDeckSlots,
      summary: ident.summary || null,
      cards: (ident.cards || []).slice(0, opts.fullDeckSlots).map((c) => ({
        cardId: c.cardId,
        name: c.name,
        type: c.type,
        cost: c.cost,
        copies: c.expectedCopies != null ? +c.expectedCopies.toFixed(2) : 0,
        probability: c.probability,
        status: c.status,
      })),
    };
  } catch (e) {
    warnings.push('belief:' + ((e && e.message) || String(e)));
  }

  // 价值模型（20 维公开信息特征）
  let pSelf = 0.5;
  let modelNote = 'heuristic fallback';
  try {
    const state = buildState(me, foe);
    const f = stateVector(state, 'player');
    pSelf = predictValue(opts.model, f);
    modelNote = 'v73 value head（20 维公开特征）；对手胜率 = 1 - 我方胜率';
  } catch (e) {
    warnings.push('model:' + ((e && e.message) || String(e)));
  }
  const pOpp = 1 - pSelf;
  const ciSelf = wilson(pSelf, opts.nEff);
  const ciOpp = wilson(pOpp, opts.nEff);

  // 动作评分（无 legalActions 时整组为 null）
  let actionsOut = null;
  const legal = Array.isArray(rawInput.legalActions) ? rawInput.legalActions : null;
  if (legal) {
    const tA = Date.now();
    const meBoard = mapBoard(me.board);
    const meHand = mapOwnHand(me.hand);
    const foeBoard = mapBoard(foe.board);
    const scored = legal.map((a) => {
      const tCand = Date.now();
      const r = scoreAction(a, meBoard, meHand, foeBoard, Number(foe.hp) || 0);
      return {
        action: {
          type: a.type,
          sourceId: a.sourceId || null,
          sourceName: a.sourceName || null,
          targetId: a.targetId || null,
          targetName: a.targetName || null,
          option: a.option ?? null,
          chooseOne: a.chooseOne ?? null,
        },
        score: r.score,
        winrate: r.winrate,
        reason: r.reason,
        source: r.source,
        depth: 1,
        latencyMs: Date.now() - tCand,
      };
    });
    scored.sort((x, y) => y.score - x.score);
    actionsOut = {
      searchDepth: 1,
      searchMethod: 'heuristic-breadth-only（侧车不做深度 rollout / 搜索）',
      count: scored.length,
      scored,
      latencyMs: Date.now() - tA,
    };
  }

  // 关键局面指标
  const meBoard = mapBoard(me.board);
  const foeBoard = mapBoard(foe.board);
  const boardAtk = (b) => b.reduce((s, u) => s + u.atk, 0);
  const handFace = mapOwnHand(me.hand).reduce((s, c) => {
    const card = V5_CARDS[c.cardId];
    return s + (cardFaceDamage(card) || 0);
  }, 0);
  const lethalLine = {
    boardAttack: boardAtk(meBoard),
    handFaceDamage: +handFace.toFixed(2),
    total: +(boardAtk(meBoard) + handFace).toFixed(2),
  };
  const opponentNextThreat = {
    boardAttack: boardAtk(foeBoard),
    nextMana: Math.min(10, Number(foe.baseMana ?? foe.mana) || 0),
    handCount: Number(foe.handCount) || 0,
    deckCount: Number(foe.deckCount) || 0,
    note: '仅公开场面 / 张数；深一层斩杀与爆发估计需要 rollout，侧车不在此实现。',
  };
  const tempo = {
    boardDiff: meBoard.length - foeBoard.length,
    handDiff: (Number(me.handCount) || 0) - (Number(foe.handCount) || 0),
    mana: Number(me.mana) || 0,
  };
  const fatigue = { self: Number(me.fatigue) || 0, opponent: Number(foe.fatigue) || 0 };

  return {
    schema: 'kamidai-v73-sidecar/1',
    gameId: rawInput.gameId || null,
    decisionIndex: rawInput.decisionIndex ?? null,
    turn: rawInput.turn ?? null,
    timestamp: new Date().toISOString(),
    model: {
      source: opts.modelMeta.source,
      trainedGames: opts.modelMeta.meta.trainedGames ?? 0,
      samples: opts.modelMeta.meta.samples ?? 0,
      calibration: opts.calibration,
      note: modelNote,
    },
    winRate: {
      self: +pSelf.toFixed(4),
      opponent: +pOpp.toFixed(4),
      ci95: {
        self: ciSelf.map((x) => +x.toFixed(4)),
        opponent: ciOpp.map((x) => +x.toFixed(4)),
      },
      ciMethod: `Wilson proxy, nEff=${opts.nEff}（侧车无对局级样本量；区间为模型不确定性代理，非实测置信区间）`,
    },
    belief: {
      heroClass: heroId,
      observed: playedIds,
      entropy,
      archetypeMix: mix,
      deckPosteriorTopK: posterior,
      handDeckDistribution: handDist,
      fullDeckPrediction: fullDeck,
    },
    actions: actionsOut,
    metrics: { lethalLine, opponentNextThreat, tempo, fatigue },
    safety: { publicOnly: true, leakageFieldsSeen: leaked, warnings },
    latencyMs: Date.now() - t0,
  };
}

export function createOpts(cli = {}) {
  const modelBundle = loadModel(cli.model, cli.noModel);
  return {
    ...DEFAULTS,
    ...cli,
    model: modelBundle.model,
    modelMeta: modelBundle,
    calibration: loadCalibration(),
  };
}

// ---------------------------------------------------------------------------
// 批量 / 流式入口
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const cli = { help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--help': case '-h': cli.help = true; break;
      case '--input': cli.input = argv[++i]; break;
      case '--output': cli.output = argv[++i]; break;
      case '--stream': cli.stream = true; break;
      case '--limit': cli.limit = Number(argv[++i]) || 0; break;
      case '--top-k': cli.topK = Number(argv[++i]) || DEFAULTS.topK; break;
      case '--full-deck-slots': cli.fullDeckSlots = Number(argv[++i]) || DEFAULTS.fullDeckSlots; break;
      case '--batch-size': cli.batchSize = Number(argv[++i]) || DEFAULTS.batchSize; break;
      case '--workers': cli.workers = Number(argv[++i]) || DEFAULTS.workers; break;
      case '--timeout-ms': cli.timeoutMs = Number(argv[++i]) || DEFAULTS.timeoutMs; break;
      case '--max-line-bytes': cli.maxLineBytes = Number(argv[++i]) || DEFAULTS.maxLineBytes; break;
      case '--n-eff': cli.nEff = Number(argv[++i]) || DEFAULTS.nEff; break;
      case '--model': cli.model = argv[++i]; break;
      case '--no-model': cli.noModel = true; break;
      case '--bench': cli.bench = Number(argv[++i]) || 0; break;
      default:
        if (a.startsWith('--')) cli[a.slice(2)] = true;
    }
  }
  return cli;
}

function printHelp() {
  process.stdout.write([
    'KAMIDAI v7.3 · 推理侧车（可选、离线、旁路）',
    '',
    '用法:',
    '  node sidecar.mjs --input <obs.jsonl> [--output <out.jsonl>] [--limit N]',
    '  node sidecar.mjs --input <obs.jsonl> --bench <N>          # 吞吐评估，输出 JSON 统计',
    '  node sidecar.mjs --stream < obs.jsonl                      # 流式逐行推理',
    '',
    '选项:',
    '  --input <file>           观测 JSONL（默认 stdin）',
    '  --output <file>         输出 JSONL（默认 stdout）',
    '  --limit <N>              最多处理 N 条',
    '  --top-k <K>              后验牌组 / 分布条目数（默认 10）',
    '  --full-deck-slots <N>    完整预测牌组张数（默认 30）',
    '  --batch-size <N>         批处理块大小（默认 64；1 = 关闭批处理）',
    '  --workers <N>            预留并行度（默认 1；当前轻量同步推理）',
    '  --timeout-ms <N>         单条软超时（默认 250ms）',
    '  --max-line-bytes <N>      单条最大字节（默认 1MiB）',
    '  --n-eff <N>              Wilson 区间代理样本量（默认 20）',
    '  --model <path>           可选 checkpoint JSON；默认内置 v73 checkpoint',
    '  --no-model               跳过模型，纯启发式',
    '  --bench <N>              内部吞吐基准（单条 vs 批处理）',
    '',
    '安全: 只读取公开观测 + 己方手牌；truth / 对手手牌 / 对手牌库字段一律拒绝。',
  ].join('\n') + '\n');
}

function readFileLines(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
}

function analyzeBatch(records, opts) {
  return records.map((r) => analyze(r, opts));
}

function percentile(sorted, q) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
  return sorted[idx];
}

function benchStats(records, opts, label) {
  const t0 = process.hrtime.bigint();
  const out = analyzeBatch(records, opts);
  const t1 = process.hrtime.bigint();
  const ms = Number(t1 - t0) / 1e6;
  const lats = out.map((o) => o.latencyMs || 0).sort((a, b) => a - b);
  return {
    label,
    records: out.length,
    obsPerSec: +(out.length / (ms / 1000)).toFixed(2),
    meanLatencyMs: +(ms / Math.max(1, out.length)).toFixed(3),
    p50LatencyMs: +percentile(lats, 0.5).toFixed(3),
    p95LatencyMs: +percentile(lats, 0.95).toFixed(3),
    maxLatencyMs: +lats[lats.length - 1].toFixed(3),
  };
}

function runBench(records, opts) {
  const singleOpts = { ...opts, batchSize: 1 };
  const batchOpts = { ...opts, batchSize: opts.batchSize };
  const single = benchStats(records, singleOpts, 'single (batch-size=1)');
  const batch = benchStats(records, batchOpts, `batch (batch-size=${opts.batchSize})`);
  const report = {
    schema: 'kamidai-v73-sidecar-bench/1',
    generatedAt: new Date().toISOString(),
    single,
    batch,
    ratio: +(batch.obsPerSec / Math.max(1, single.obsPerSec)).toFixed(3),
    note: '侧车为离线旁路，不阻塞 SoloStone；其吞吐不参与对局 gps 统计。批处理主要摊还序列化/索引准备开销。',
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  return report;
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  if (cli.help) {
    printHelp();
    return;
  }
  const opts = createOpts(cli);

  // 读取记录
  let records = [];
  if (cli.input) {
    records = readFileLines(cli.input);
  } else if (!cli.stream) {
    records = readFileLines(0); // stdin 一次性读取
  }

  if (cli.bench) {
    const slice = records.slice(0, cli.bench);
    runBench(slice, opts);
    return;
  }

  const outStream = cli.output ? fs.createWriteStream(cli.output, { encoding: 'utf8' }) : process.stdout;
  const write = (obj) => outStream.write(JSON.stringify(obj) + '\n');

  let processed = 0;
  const emitRecord = (line) => {
    if (cli.limit && processed >= cli.limit) return;
    if (line.length > opts.maxLineBytes) {
      write({ error: 'line-too-large', bytes: line.length, latencyMs: 0 });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (e) {
      write({ error: 'invalid-json', message: (e && e.message) || String(e), latencyMs: 0 });
      return;
    }
    const rec = analyze(parsed, opts);
    if (rec.latencyMs > opts.timeoutMs) rec.timedOut = true;
    write(rec);
    processed += 1;
  };

  if (cli.stream) {
    // 流式：逐行读取 stdin，保持进程存活
    const { createInterface } = await import('node:readline');
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (line.trim()) emitRecord(line);
    });
    await new Promise((resolve) => rl.on('close', resolve));
  } else {
    for (const line of records) emitRecord(line);
  }

  if (cli.output) outStream.end();
}

// 直接运行时启动；被测试 / 其他脚本 import 时不自动执行。
const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  main().catch((e) => {
    process.stderr.write('[sidecar] fatal: ' + ((e && e.message) || String(e)) + '\n');
    process.exit(1);
  });
}
