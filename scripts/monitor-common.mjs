// KAMIDAI 监控公共模块：隐藏信息掩码 + 卡牌解析 + SoloStone 观测映射
// 零依赖；只读取共享卡池/权重的公开数据，不修改共享模块。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS } from '../src/v5/cards.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_ROOT = process.env.KAMIDAI_MAIN_ROOT || 'D:\\DSH\\Future\\kamidai';

// ---------- 卡牌索引（模块加载即构建） ----------
const byId = new Map(Object.entries(V5_CARDS || {}));
const byHsId = new Map();
for (const [id, c] of Object.entries(V5_CARDS || {})) {
  const hsId = String(c.hsId || '').toLowerCase();
  if (hsId) byHsId.set(hsId, id);
}

/** 规范化 SoloStone / 原始 HS id → 本仓库 cardId */
export function resolveSsCardId(ssId) {
  if (!ssId) return null;
  const raw = String(ssId);
  if (byId.has(raw)) return raw;
  const low = raw.toLowerCase();
  const base = low.replace(/^hs_/, '');
  const candidates = [`hs_${base}`, `hs_core_${base}`, `hs_${base.replace(/_/g, '')}`];
  for (const cand of candidates) if (byId.has(cand)) return cand;
  if (byHsId.has(low)) return byHsId.get(low);
  if (byHsId.has(base)) return byHsId.get(base);
  return null;
}

function normalizeKw(kw) {
  if (Array.isArray(kw)) return kw;
  if (kw && typeof kw === 'object') return Object.keys(kw).filter((k) => kw[k]);
  return [];
}

const FLAG_KW = ['taunt', 'divineShield', 'rush', 'charge', 'stealth', 'frozen', 'windfury', 'lifesteal'];

/** 解析为面板统一卡结构（卡名/费用/攻血/类型/关键词/描述/卡面路径） */
function enrichCard(rawId, c) {
  const cardId = resolveSsCardId(rawId);
  const base = cardId ? byId.get(cardId) : null;
  const kw = Array.from(new Set([...normalizeKw(base?.kw), ...normalizeKw(c.kw)]));
  for (const f of FLAG_KW) if (c[f] && !kw.includes(f)) kw.push(f);
  return {
    cardId,
    name: base?.name || c.name || rawId || '未知牌',
    cost: base?.cost ?? c.cost ?? 0,
    type: base?.type || c.type || 'unknown',
    atk: c.atk ?? base?.atk ?? 0,
    hp: c.hp ?? c.health ?? base?.hp ?? 0,
    kw,
    race: base?.race || c.race || null,
    text: base?.text || c.text || '',
    art: cardId ? `/v5/cardart-hd/${cardId}.webp` : null,
  };
}

/** 解析为公开卡结构（供适配器构造动作卡牌） */
export function resolveCard(ssId, fallback = {}) {
  return enrichCard(ssId, fallback);
}

// ---------- 公开视图（隐藏信息掩码） ----------
function minionView(c) {
  if (!c) return null;
  const v = enrichCard(c.cardId || c.id, c);
  return {
    uid: c.uid ?? null,
    ...v,
    maxHp: c.maxHp ?? v.hp,
    frozen: !!c.frozen,
    taunt: !!c.taunt,
    charge: !!c.charge,
    rush: !!c.rush,
    divineShield: !!c.divineShield,
    lifesteal: !!c.lifesteal,
    windfury: !!c.windfury,
    stealth: !!c.stealth,
  };
}

function handCardView(c) {
  if (!c) return null;
  return enrichCard(c.cardId || c.id, c);
}

/**
 * 生成某一侧的公开视图。
 * godView=false（默认）：对手手牌/牌库/奥秘身份/英雄牌/任务全部剔除，只保留张数与公开场面。
 * godView=true：调试用，保留手牌完整信息；对手侧默认仍强制掩码。
 */
export function publicSide(side, opts = {}) {
  const god = !!opts.godView;
  const showHand = god || !!opts.ownHand;
  return {
    heroId: side.heroId || side.heroClass || 'unknown',
    heroName: side.heroName || side.heroClass || '未知英雄',
    hp: side.hp ?? 0,
    maxHp: side.maxHp ?? side.hp ?? 0,
    armor: side.armor || 0,
    mana: side.mana ?? 0,
    maxMana: side.maxMana ?? side.baseMana ?? side.mana ?? 0,
    fatigue: side.fatigue || 0,
    handCount: side.handCount ?? (Array.isArray(side.hand) ? side.hand.length : 0),
    deckCount: side.deckCount ?? (Array.isArray(side.deck) ? side.deck.length : 0),
    secretCount: side.secretCount ?? (Array.isArray(side.secrets) ? side.secrets.length : 0),
    secretsFired: side.secretsFired || 0,
    weapon: side.weapon ? {
      cardId: side.weapon.cardId || null,
      name: side.weapon.name || '武器',
      atk: side.weapon.atk ?? 0,
      dur: side.weapon.dur ?? side.weapon.durability ?? 0,
    } : null,
    board: (side.board || []).map(minionView).filter(Boolean),
    quests: god ? (side.quests || []).map((q) => ({ cardId: q.cardId || q.id, name: q.name, modern: !!q.modern })) : [],
    locations: (side.locations || (side.location ? [side.location.name] : [])),
    hand: showHand ? (side.hand || []).map(handCardView).filter(Boolean) : [],
  };
}

/** 从引擎状态构造掩码快照（JS 引擎源） */
export function maskEngineSnapshot(state, opts = {}) {
  const P = state.players.player, E = state.players.enemy;
  return {
    turn: state.turn,
    active: state.active,
    winner: state.winner,
    seed: state.seed,
    source: opts.source || 'kamidai-engine',
    players: {
      player: publicSide(P, opts),
      enemy: publicSide(E, { ...opts, godView: false }),
    },
  };
}

/**
 * SoloStone 公开观测（obs）→ 面板快照。
 * obs.self 为当前行动方，按 playerSide 映射到固定左右侧；truth 绝不进入快照。
 */
export function mapSsObsToSnapshot(obs, opts = {}) {
  if (!obs) return null;
  const o = obs.obs || obs;
  const self = o.self || {}, opp = o.opponent || {};
  const acting = (obs.playerSide === 'enemy' || obs.playerSide === 'opponent') ? 'enemy' : 'player';
  const playerSide = acting === 'player' ? self : opp;
  const enemySide = acting === 'player' ? opp : self;
  return {
    turn: obs.turn ?? o.turn ?? null,
    active: acting,
    winner: null,
    seed: obs.gameId || o.gameId || null,
    source: 'solostone',
    players: {
      player: publicSide(playerSide, { ...opts, ownHand: acting === 'player', godView: false }),
      enemy: publicSide(enemySide, { ...opts, godView: false, ownHand: false }),
    },
  };
}

/** 清洗事件：删除 truth/隐藏字段，对手侧掩码。godView 仅显式开启时保留完整手牌。 */
export function sanitizeEvent(ev, opts = {}) {
  if (!ev || typeof ev !== 'object') return ev;
  const clean = JSON.parse(JSON.stringify(ev));
  delete clean.truth;
  delete clean.opponentTruth;
  delete clean.hidden;
  if (clean.snapshot?.players) {
    const P = clean.snapshot.players.player;
    const E = clean.snapshot.players.enemy;
    // 己方（player）手牌可见（公开信息）；对手手牌始终默认强制掩码，仅显式 godView=true 保留（调试）。
    if (P) clean.snapshot.players.player = publicSide(P, { ...opts, ownHand: true });
    if (E) clean.snapshot.players.enemy = publicSide(E, { ...opts, godView: !!opts.godView, ownHand: false });
  }
  return clean;
}

// ---------- 权重元信息 ----------
function parseLiteralObject(text, key) {
  const re = new RegExp(`export const ${key}\\s*=\\s*`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length;
  if (text[i] === '{') {
    let depth = 0, start = i;
    for (; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') { depth--; if (depth === 0) { i++; break; } }
    }
    const literal = text.slice(start, i);
    try { return new Function(`return (${literal});`)(); } catch { return null; }
  }
  return null;
}

/** 读取主仓库最新权重文件（EXPERT_MODEL + EXPERT_META）。
 *  每局/每请求都重新解析文件文本，不缓存模块导出，运行中替换权重后立即生效。 */
export function readExpertModel() {
  const candidates = [
    path.join(MAIN_ROOT, 'src', 'v5', 'expert-weights.js'),
    path.join(ROOT, 'src', 'v5', 'expert-weights.js'),
  ];
  let model = null, meta = null, source = null;
  for (const f of candidates) {
    try {
      if (fs.existsSync(f)) {
        const text = fs.readFileSync(f, 'utf8');
        model = parseLiteralObject(text, 'EXPERT_MODEL') || model;
        meta = parseLiteralObject(text, 'EXPERT_META') || meta;
        if (model || meta) { source = f; break; }
      }
    } catch { /* 跳过 */ }
  }
  const unseen = meta?.unknownOpponentEval?.trueSkillUnseenWinrate
    ?? meta?.unknownOpponentEval?.vsQuickUnseen?.winrate ?? null;
  return {
    model,
    meta,
    source,
    weightsVersion: meta?.version || 'unknown',
    metaView: meta ? {
      available: true,
      version: meta.version || 'unknown',
      trainedAt: meta.trainedAt || null,
      tag: meta.tag || null,
      generations: meta.generations ?? null,
      games: meta.games ?? null,
      samples: meta.samples ?? null,
      finalLogloss: meta.finalLogloss ?? null,
      unseenWinrate: unseen,
    } : { available: false },
  };
}

/** 读取最新专家权重元信息（version / trainedAt / 未知牌组胜率 / 世代 / 样本） */
export function readWeightsMeta() {
  const candidates = [
    path.join(MAIN_ROOT, 'src', 'v5', 'expert-weights.js'),
    path.join(ROOT, 'src', 'v5', 'expert-weights.js'),
  ];
  let meta = null;
  let source = null;
  for (const f of candidates) {
    try {
      if (fs.existsSync(f)) {
        const text = fs.readFileSync(f, 'utf8');
        meta = parseLiteralObject(text, 'EXPERT_META');
        if (meta) { source = f; break; }
      }
    } catch { /* 跳过 */ }
  }
  if (!meta) return { available: false };
  const unseen = meta.unknownOpponentEval?.trueSkillUnseenWinrate
    ?? meta.unknownOpponentEval?.vsQuickUnseen?.winrate ?? null;
  return {
    available: true,
    version: meta.version || 'unknown',
    trainedAt: meta.trainedAt || null,
    tag: meta.tag || null,
    generations: meta.generations ?? null,
    games: meta.games ?? null,
    samples: meta.samples ?? null,
    finalLogloss: meta.finalLogloss ?? null,
    unseenWinrate: unseen,
    generationResults: meta.generationResults || [],
    source,
  };
}

export { ROOT, MAIN_ROOT };
