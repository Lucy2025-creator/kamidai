// KAMIDAI v7.3 · SoloStone 离线监督预训练（scripts/v73-solo-pretrain.mjs）
//
// 消费 B3 公开观测监督样本（隐藏信息合规：不读 truth / games-truth / deck-truth）：
//   · obs-stream/obs-*.jsonl 或测试目录 obs.jsonl：actionIndex / chosenAction / legalActions / obs / playerSide / gameId
//   · games/games-*.jsonl 或 games.jsonl：winner / winnerSide / turns / ourClass / oppClass / policy
//
// 做法：
//   1) 由公开 obs 重建 20 维 stateFeatures（仅 self 手牌 + 双方明面场面；对手侧只张数/明面数值）。
//   2) 两套表示并行训练，便于离线消融：
//      · candidate-compat：20 维状态 + 16 维动作向量（与 v71-eval/v71-model 同 schema，门禁可直接前向）；
//      · candidate：20 维状态 + 手牌/场面卡牌 ID 哈希嵌入池（dim16×2=32）+ 24 维动作描述（离线消融用）。
//   3) 价值：head20（v6.5 锚点）+ MLP 残差；策略：BC 分类到 legalActions。
//   4) 按 gameId 80/20 确定性划分；报告 train/val 价值 logloss、策略 CE、top-1 动作准确率曲线。
//
// 产物：
//   training/v73/train/candidate.json           —— 嵌入/池增强模型（离线消融）
//   training/v73/train/candidate-compat.json    —— harness 兼容 20+16 BC 头 + head20 锚点（门禁可评测）
//   training/v73/train/candidate-baseline.json   —— 仅 vModel head20（评测走 v6.5 LR 1-ply，基线等价）
//   training/v73/train/offline-supervision.json —— 消费量、划分、曲线、消融口径
//
// 边界：不改 expert-weights.js；不写 B4/M2/M1/B3 专有路径；不停止 SoloStone。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateFeatures, cardIsStochastic, cardFaceDamage } from '../src/v5/expert.js';
import { cardRating } from '../src/v5/ai.js';
import { V5_CARDS } from '../src/v5/cards.js';
import { cardCost } from '../src/v5/engine.js';
import { EXPERT_MODEL } from '../src/v5/expert-weights.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(a) { const o = {}; for (let i = 2; i < a.length; i++) { const k = a[i]; if (k.startsWith('--')) { const v = a[i + 1]; o[k.slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v)); } } return o; }
const ARGS = parseArgs(process.argv);
const OUT_DIR = path.resolve(ROOT, ARGS.out || 'training/v73/train');
const EMB_DIM = 16;
const POOL_DIM = EMB_DIM * 2;
const ADESC = 24; // 5 类型 one-hot + 16 源卡嵌入 + 3 目标 one-hot
const ACT_DIM = 16; // harness 兼容动作向量
const HIDDEN = 24;
const EPOCHS = Math.max(1, Number(ARGS.epochs || 12));
const LR_V = Number(ARGS.lrV || 0.015);
const LR_P = Number(ARGS.lrP || 0.012);
const SEED = Number(ARGS.seed || 20261220);

function mkRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (s >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const rng = mkRng(SEED);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const sig = (x) => { const z = clamp(x, -30, 30); return 1 / (1 + Math.exp(-z)); };

// ---------- 样本读取（兼容测试目录与生产目录；新旧 schema） ----------
const OBS_SOURCES = [
  '.tmp/v73-solo-test/supervision/obs.jsonl',
  'training/v73/solo/obs-stream',
  'training/v71/solo/obs-stream',
];
const GAMES_SOURCES = [
  '.tmp/v73-solo-test/supervision/games.jsonl',
  'training/v73/solo/games',
  'training/v71/solo/games',
];

function listJsonl(dirOrFile) {
  const p = path.resolve(ROOT, dirOrFile);
  if (!fs.existsSync(p)) return [];
  if (fs.statSync(p).isFile()) return [p];
  return fs.readdirSync(p).filter((x) => x.endsWith('.jsonl')).sort().map((f) => path.join(p, f));
}

// 逐局结果对齐：gameId -> { outcome, policy, ourClass, oppClass }
const gamesBy = new Map();
let gameRows = 0;
for (const src of GAMES_SOURCES) {
  for (const fp of listJsonl(src)) {
    for (const line of fs.readFileSync(fp, 'utf8').trim().split('\n').filter(Boolean)) {
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      if (!rec.gameId) continue;
      gameRows++;
      const w = rec.winner ?? rec.winnerSide;
      let outcome = null;
      if (w === 1 || w === 'player' || w === 'win') outcome = 1;
      else if (w === 2 || w === 'opponent' || w === 'loss') outcome = 0;
      else if (w === 0 || w === 'draw') outcome = 0.5;
      gamesBy.set(rec.gameId, { outcome, policy: rec.policy ?? null, ourClass: rec.ourClass ?? null, oppClass: rec.oppClass ?? null });
    }
  }
}

// ---------- 公开 obs → 伪引擎局面（只含公开信息） ----------
function mapPublic(o) {
  return {
    hand: (o.hand || []).map((c) => ({ cardId: c.id, type: (c.type || '').toLowerCase(), cost: c.cost, atk: c.atk, hp: c.health, upgraded: false })),
    board: (o.board || []).map((u) => ({ id: u.id, cardId: u.id, type: 'minion', atk: u.atk || 0, hp: u.hp || 0, kw: { taunt: !!u.taunt, divineShield: !!u.divineShield, lifesteal: !!u.lifesteal, windfury: !!u.windfury, stealth: !!u.stealth, poisonous: !!u.poisonous, reborn: !!u.reborn } })),
    hp: o.hp || 0, armor: o.armor || 0, mana: o.mana || 0, baseMana: o.baseMana || 0,
    deck: [], weapon: null, secrets: [], location: null, quest: null, heroCard: false, overload: 0,
  };
}

function hashId(id) { let h = 2166136261; const s = String(id || ''); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0); }
const embTable = new Map();
function embed(id) {
  if (!id) return new Array(EMB_DIM).fill(0);
  let e = embTable.get(id);
  if (!e) { e = new Array(EMB_DIM).fill(0); for (let i = 0; i < EMB_DIM; i++) e[i] = (rng() * 2 - 1) * Math.sqrt(2 / EMB_DIM); embTable.set(id, e); }
  return e;
}
function poolEncode(o) {
  const hand = (o.hand || []).map((c) => embed(c.id));
  const board = (o.board || []).map((u) => embed(u.id));
  const mean = (arr) => { const v = new Array(EMB_DIM).fill(0); if (!arr.length) return v; for (const e of arr) for (let i = 0; i < EMB_DIM; i++) v[i] += e[i]; for (let i = 0; i < EMB_DIM; i++) v[i] /= arr.length; return v; };
  return [...mean(hand), ...mean(board)];
}

// 24 维离线动作描述（嵌入/池分支）
const TYPE_IDX = { END_TURN: 0, HERO_POWER: 1, MINION_ATTACK: 2, PLAY_CARD: 3 };
function actionDesc(act) {
  const v = new Array(ADESC).fill(0);
  if (!act) { v[4] = 1; return v; }
  const ti = TYPE_IDX[act.type] ?? 4;
  v[ti] = 1;
  const e = embed(act.sourceId);
  for (let i = 0; i < EMB_DIM; i++) v[5 + i] = e[i];
  if (act.targetId === 'HERO' || String(act.targetId || '').startsWith('HERO_')) v[21] = 1;
  else if (act.targetId) v[22] = 1;
  return v;
}

// 16 维 harness 兼容动作向量（复刻 v71-model.actionVector 口径；由 sourceId 回查手牌/场面实例）
function actVec(st, side, act) {
  const p = st.players[side];
  const f = new Array(ACT_DIM).fill(0);
  if (!act) { f[5] = 1; return f; }
  switch (act.type) {
    case 'PLAY_CARD': f[0] = 1; break;
    case 'MINION_ATTACK': f[1] = 1; break;
    case 'HERO_POWER': f[2] = 1; break;
    case 'END_TURN': f[5] = 1; break;
    default: f[5] = 1;
  }
  let inst = null;
  if (act.type === 'PLAY_CARD') inst = p.hand.find((h) => h.cardId === act.sourceId) || null;
  else if (act.type === 'MINION_ATTACK') inst = p.board.find((b) => b.id === act.sourceId) || null;
  if (inst) {
    const card = V5_CARDS[inst.cardId] || null;
    const cost = cardCost(st, side, inst);
    f[6] = clamp(cost / 10, -1, 1);
    if (inst.type === 'minion') { f[7] = clamp((inst.atk || 0) / 6, -1, 1); f[8] = clamp((inst.hp || 0) / 6, -1, 1); }
    f[12] = clamp(cardFaceDamage(card) / 8, -1, 1);
    f[13] = clamp((Number(cardRating(inst.cardId, !!inst.upgraded)) || 2.2) / 8, -1, 1);
    if (cardIsStochastic(card)) f[14] = 1;
    f[15] = clamp(((p.board?.length || 0) + (inst.type === 'minion' ? 1 : 0)) / 7, -1, 1);
  }
  if (act.targetId) {
    if (String(act.targetId).startsWith('HERO_')) f[9] = 1;
    else if (p.board.some((b) => b.id === act.targetId)) f[11] = 1;
    else f[10] = 1;
  }
  return f;
}

// ---------- 解析观测样本 ----------
const examples = [];
let obsRecords = 0, withAction = 0, joined = 0, leakIssues = 0;
for (const src of OBS_SOURCES) {
  for (const fp of listJsonl(src)) {
    for (const line of fs.readFileSync(fp, 'utf8').trim().split('\n').filter(Boolean)) {
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      obsRecords++;
      if (rec.truth !== undefined && rec.truth !== null) leakIssues++; // 测试转储含 truth；特征不使用
      if (rec.actionIndex == null || !Array.isArray(rec.legalActions)) continue;
      withAction++;
      const g = rec.gameId ? gamesBy.get(rec.gameId) : null;
      if (!g || g.outcome === null) continue;
      joined++;
      const side = rec.playerSide === 'opponent' ? 'enemy' : 'player';
      const obs = rec.obs || {};
      const st = { players: { player: mapPublic(obs.self || {}), enemy: mapPublic(obs.opponent || {}) }, active: side, winner: null };
      let f; try { f = stateFeatures(st, side); } catch { continue; }
      const pool = poolEncode(obs.self || {});
      const adesc = rec.legalActions.map(actionDesc);
      const acts16 = rec.legalActions.map((a) => actVec(st, side, a));
      const y = side === 'player' ? g.outcome : 1 - g.outcome; // 转到当前行动方视角
      examples.push({ gameId: rec.gameId, f, pool, adesc, acts16, actionIndex: rec.actionIndex, y, policy: g.policy });
    }
  }
}

// ---------- 80/20 划分（gameId 哈希） ----------
const train = [], val = [];
const trainGames = new Set(), valGames = new Set();
for (const ex of examples) {
  if (hashId(ex.gameId) % 100 < 80) { train.push(ex); trainGames.add(ex.gameId); } else { val.push(ex); valGames.add(ex.gameId); }
}

// ---------- 模型 ----------
function initLayer(rows, cols) { const m = []; for (let i = 0; i < rows; i++) { const r = []; for (let j = 0; j < cols; j++) r[j] = (rng() * 2 - 1) * Math.sqrt(2 / cols); m.push(r); } return m; }
const head20 = { bias: Number(EXPERT_MODEL.bias) || 0, w: (EXPERT_MODEL.w || []).slice(0, 20) };

// 兼容分支：价值 20 输入，策略 20+16
const modelC = {
  head20,
  value: { W1: initLayer(HIDDEN, 20), b1: new Array(HIDDEN).fill(0), W2: new Array(HIDDEN).fill(0), b2: 0 },
  policy: { W1: initLayer(HIDDEN, 20 + ACT_DIM), b1: new Array(HIDDEN).fill(0), W2: new Array(HIDDEN).fill(0), b2: 0 },
};
// 嵌入/池分支：价值 20+pool，策略 20+pool+adesc（离线消融）
const modelA = {
  head20,
  value: { W1: initLayer(HIDDEN, 20 + POOL_DIM), b1: new Array(HIDDEN).fill(0), W2: new Array(HIDDEN).fill(0), b2: 0 },
  policy: { W1: initLayer(HIDDEN, 20 + POOL_DIM + ADESC), b1: new Array(HIDDEN).fill(0), W2: new Array(HIDDEN).fill(0), b2: 0 },
};

function valueForwardC(m, f) {
  const V = m.value;
  const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], f)));
  const z20 = m.head20.bias + dot(m.head20.w, f);
  return [sig(z20 + V.b2 + dot(V.W2, h)), h];
}
function policyLogitsC(m, f, acts) {
  const P = m.policy;
  return acts.map((a) => { const x = f.concat(a); const h = P.b1.map((b, i) => Math.tanh(b + dot(P.W1[i], x))); return P.b2 + dot(P.W2, h); });
}

function metricsForC(set) {
  let vLoss = 0, pLoss = 0, top1 = 0;
  for (const ex of set) {
    const [v] = valueForwardC(modelC, ex.f);
    vLoss += -(ex.y * Math.log(v + 1e-9) + (1 - ex.y) * Math.log(1 - v + 1e-9));
    const lg = policyLogitsC(modelC, ex.f, ex.acts16);
    const mx = Math.max(...lg, 0); const exx = lg.map((l) => Math.exp(l - mx)); const Z = exx.reduce((s, x) => s + x, 0) || 1;
    const q = exx.map((e) => e / Z);
    pLoss += -Math.log(q[ex.actionIndex] + 1e-9);
    if (q.indexOf(Math.max(...q)) === ex.actionIndex) top1++;
  }
  const n = set.length || 1;
  return { valueLogloss: +(vLoss / n).toFixed(4), policyCE: +(pLoss / n).toFixed(4), top1: +(top1 / n).toFixed(4), n: set.length };
}
function metricsForA(set) {
  let vLoss = 0, pLoss = 0, top1 = 0;
  for (const ex of set) {
    const xV = [...ex.f, ...ex.pool];
    const V = modelA.value;
    const h = V.b1.map((b, i) => Math.tanh(b + dot(V.W1[i], xV)));
    const z20 = modelA.head20.bias + dot(modelA.head20.w, ex.f);
    const v = sig(z20 + V.b2 + dot(V.W2, h));
    vLoss += -(ex.y * Math.log(v + 1e-9) + (1 - ex.y) * Math.log(1 - v + 1e-9));
    const P = modelA.policy; const xBase = [...ex.f, ...ex.pool];
    const lg = ex.adesc.map((a) => { const x = [...xBase, ...a]; const hh = P.b1.map((b, i) => Math.tanh(b + dot(P.W1[i], x))); return P.b2 + dot(P.W2, hh); });
    const mx = Math.max(...lg, 0); const exx = lg.map((l) => Math.exp(l - mx)); const Z = exx.reduce((s, x) => s + x, 0) || 1;
    const q = exx.map((e) => e / Z);
    pLoss += -Math.log(q[ex.actionIndex] + 1e-9);
    if (q.indexOf(Math.max(...q)) === ex.actionIndex) top1++;
  }
  const n = set.length || 1;
  return { valueLogloss: +(vLoss / n).toFixed(4), policyCE: +(pLoss / n).toFixed(4), top1: +(top1 / n).toFixed(4), n: set.length };
}

// ---------- 离线训练 ----------
const curve = [];
curve.push({ epoch: 0, trainC: metricsForC(train), valC: metricsForC(val), trainA: metricsForA(train), valA: metricsForA(val) });
for (let ep = 1; ep <= EPOCHS; ep++) {
  for (const ex of train) {
    // 兼容分支：价值残差（20）
    const [v, h] = valueForwardC(modelC, ex.f);
    const dv = v - ex.y;
    const V = modelC.value;
    for (let i = 0; i < HIDDEN; i++) {
      const dh = dv * V.W2[i] * (1 - h[i] * h[i]);
      V.W2[i] -= LR_V * dv * h[i]; V.b1[i] -= LR_V * dh;
      for (let j = 0; j < ex.f.length; j++) V.W1[i][j] -= LR_V * dh * ex.f[j];
    }
    V.b2 -= LR_V * dv;
    // 兼容分支：策略 BC（20+16）
    const lg = policyLogitsC(modelC, ex.f, ex.acts16);
    const mx = Math.max(...lg, 0); const exx = lg.map((l) => Math.exp(l - mx)); const Z = exx.reduce((s, x) => s + x, 0) || 1;
    const q = exx.map((e) => e / Z);
    const P = modelC.policy;
    for (let k = 0; k < ex.acts16.length; k++) {
      const dq = clamp(q[k] - (k === ex.actionIndex ? 1 : 0), -1, 1);
      const x = ex.f.concat(ex.acts16[k]);
      const hh = P.b1.map((b, i) => Math.tanh(b + dot(P.W1[i], x)));
      for (let i = 0; i < HIDDEN; i++) {
        const dh = clamp(dq * P.W2[i] * (1 - hh[i] * hh[i]), -1, 1);
        P.W2[i] -= LR_P * dq * hh[i]; P.b1[i] -= LR_P * dh;
        for (let j = 0; j < x.length; j++) P.W1[i][j] -= LR_P * dh * x[j];
      }
      P.b2 -= LR_P * dq;
    }

    // 嵌入/池分支：价值残差（20+pool）+ 策略 BC（20+pool+adesc）
    const VA = modelA.value; const xVA = [...ex.f, ...ex.pool];
    const hA = VA.b1.map((b, i) => Math.tanh(b + dot(VA.W1[i], xVA)));
    const z20A = modelA.head20.bias + dot(modelA.head20.w, ex.f);
    const vA = sig(z20A + VA.b2 + dot(VA.W2, hA));
    const dvA = vA - ex.y;
    for (let i = 0; i < HIDDEN; i++) {
      const dhA = dvA * VA.W2[i] * (1 - hA[i] * hA[i]);
      VA.W2[i] -= LR_V * dvA * hA[i]; VA.b1[i] -= LR_V * dhA;
      for (let j = 0; j < xVA.length; j++) VA.W1[i][j] -= LR_V * dhA * xVA[j];
    }
    VA.b2 -= LR_V * dvA;
    const PA = modelA.policy; const xBaseA = [...ex.f, ...ex.pool];
    const lgA = ex.adesc.map((a) => { const x = [...xBaseA, ...a]; const hh = PA.b1.map((b, i) => Math.tanh(b + dot(PA.W1[i], x))); return PA.b2 + dot(PA.W2, hh); });
    const mxA = Math.max(...lgA, 0); const exxA = lgA.map((l) => Math.exp(l - mxA)); const ZA = exxA.reduce((s, x) => s + x, 0) || 1;
    const qA = exxA.map((e) => e / ZA);
    for (let k = 0; k < ex.adesc.length; k++) {
      const dqA = clamp(qA[k] - (k === ex.actionIndex ? 1 : 0), -1, 1);
      const x = [...xBaseA, ...ex.adesc[k]];
      const hhA = PA.b1.map((b, i) => Math.tanh(b + dot(PA.W1[i], x)));
      for (let i = 0; i < HIDDEN; i++) {
        const dhA = clamp(dqA * PA.W2[i] * (1 - hhA[i] * hhA[i]), -1, 1);
        PA.W2[i] -= LR_P * dqA * hhA[i]; PA.b1[i] -= LR_P * dhA;
        for (let j = 0; j < x.length; j++) PA.W1[i][j] -= LR_P * dhA * x[j];
      }
      PA.b2 -= LR_P * dqA;
    }
  }
  curve.push({ epoch: ep, trainC: metricsForC(train), valC: metricsForC(val), trainA: metricsForA(train), valA: metricsForA(val) });
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// 候选 A：嵌入/池增强（离线消融，schema 与 harness 不同，门禁回退 head20）
const candidate = {
  version: 'v7.3', weightsVersion: `v73-offline-emb-ep${EPOCHS}`, generatedAt: new Date().toISOString(),
  vModel: { bias: +modelA.head20.bias.toFixed(5), w: modelA.head20.w.map((x) => +x.toFixed(5)), baseMix: 0.45 },
  policyModel: { arch: 'mlp-2layer', stateDim: 20, actionDim: ADESC, hidden: HIDDEN, embedDim: EMB_DIM, poolDim: POOL_DIM, value: modelA.value, policy: modelA.policy },
  meta: { featureCompat: 'v70 20-dim stateFeatures + hand/board hash-embed pool', hiddenInfo: true, trainedAt: new Date().toISOString() },
  opponentMix: null, notes: '离线 SoloStone 监督：head20 v6.5 锚点 + MLP 价值残差 + BC 策略；卡牌哈希嵌入 dim16。schema 与 v71-eval 不同，门禁前向会回退 head20。',
};
fs.writeFileSync(path.join(OUT_DIR, 'candidate.json'), JSON.stringify(candidate, null, 2));

// 候选 C：harness 兼容 20+16 BC 头 + head20 锚点（门禁可直接评测）
const candidateCompat = {
  version: 'v7.3', weightsVersion: `v73-offline-compat-ep${EPOCHS}`, generatedAt: new Date().toISOString(),
  vModel: { bias: +modelC.head20.bias.toFixed(5), w: modelC.head20.w.map((x) => +x.toFixed(5)), baseMix: 0.45 },
  policyModel: { arch: 'mlp-2layer', stateDim: 20, actionDim: ACT_DIM, hidden: HIDDEN, value: modelC.value, policy: modelC.policy },
  meta: { featureCompat: 'v70 20-dim stateFeatures + 16-dim actionVector（v71-model 同 schema）', hiddenInfo: true, trainedAt: new Date().toISOString() },
  opponentMix: null, notes: '离线 SoloStone 监督：head20 v6.5 锚点 + 20 维价值残差 + 20+16 BC 策略头；维度与 v71-eval 兼容。',
};
fs.writeFileSync(path.join(OUT_DIR, 'candidate-compat.json'), JSON.stringify(candidateCompat, null, 2));

// 候选 B：仅 vModel head20（评测走 v6.5 LR 1-ply，基线等价对照）
const baseline = {
  version: 'v7.3', weightsVersion: 'v73-baseline-anchor', generatedAt: new Date().toISOString(),
  vModel: { bias: +head20.bias.toFixed(5), w: head20.w.map((x) => +x.toFixed(5)), baseMix: 0.45 },
  policyModel: null,
  meta: { featureCompat: 'v6.5 20-dim LR 锚点', hiddenInfo: true, trainedAt: new Date().toISOString() },
  notes: '基线等价候选：不挂 MLP 策略头，评测由 v6.5 LR 1-ply 决策。',
};
fs.writeFileSync(path.join(OUT_DIR, 'candidate-baseline.json'), JSON.stringify(baseline, null, 2));

const last = curve[curve.length - 1];
const report = {
  generatedAt: new Date().toISOString(),
  sources: { obs: OBS_SOURCES, games: GAMES_SOURCES },
  counts: {
    obsRecords, gameRows, withAction, joined, trainN: train.length, valN: val.length,
    trainGames: trainGames.size, valGames: valGames.size, uniqueCards: embTable.size,
  },
  leakCheck: { clean: leakIssues === 0, note: '特征与监督输入不读取 truth / games-truth / deck-truth；测试转储里的 truth 字段已排除。' },
  split: { ratio: 0.8, method: 'gameId hash mod 100 < 80 → train, else val' },
  ablation: {
    design: '基线 = 20 维 LR（v6.5 部署权重，无 MLP/嵌入）；compat = 20 LR 锚点 + 20 维价值残差 + 20+16 BC 头；embed/pool = 20 LR 锚点 + MLP 残差/BC + 卡牌哈希嵌入池（dim16×2）。',
    note: '离线验证集指标为消融对照；门禁强度以候选 B（v6.5 1-ply）与候选 C（compat 头）独立评测为准；候选 A 维度与 harness 不同，门禁前向回退 head20。',
  },
  curve,
  final: { compat: { train: last.trainC, val: last.valC }, embedPool: { train: last.trainA, val: last.valA } },
  outputs: {
    candidate: 'training/v73/train/candidate.json',
    candidateCompat: 'training/v73/train/candidate-compat.json',
    baseline: 'training/v73/train/candidate-baseline.json',
  },
};
fs.writeFileSync(path.join(OUT_DIR, 'offline-supervision.json'), JSON.stringify(report, null, 2));
console.log(`[pretrain] obs=${obsRecords} games=${gameRows} withAction=${withAction} joined=${joined} train=${train.length} val=${val.length} cards=${embTable.size}`);
console.log(`[pretrain] compat  val=${JSON.stringify(last.valC)} embed/pool val=${JSON.stringify(last.valA)}`);
console.log(`[saved] ${path.join(OUT_DIR, 'offline-supervision.json')}`);
