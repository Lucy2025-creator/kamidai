// KAMIDAI v6.7 · 卡组评估引擎（deck-eval）
// 负责：小规模快速自对弈胜率粗评、隐藏信息 archetype 推断鲁棒性模拟、按曲线缺口/缺陷推荐替换牌。
// 本模块依赖 engine.js / expert.js / deck-intel.js；deck-analysis.js 只调用本模块导出的纯函数，不反向依赖，避免循环引用。
// 所有对外返回值保证可 JSON 序列化：NaN/undefined 一律兜底为安全数字或空数组。

import { V5_CARDS, poolFor, HS_HERO_IDS } from './cards.js';
import { DECK_DB } from './deck-db.js';
import { createBattle } from './engine.js';
import { rolloutState } from './expert.js';
import { beliefFor } from './deck-intel.js';

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function baseId(x) {
  return String(x == null ? '' : (typeof x === 'string' ? x : x.cardId || x.id || '')).replace(/\+$/, '');
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function fxOf(card) {
  if (!card) return [];
  return [...(card.effects || []), ...(card.combo || [])];
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function safeNum(v, fb = 0) {
  return isFiniteNum(v) ? v : fb;
}

function round3(v) {
  return Math.round(safeNum(v, 0) * 1000) / 1000;
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}

const BURN_TARGETS = new Set([
  'enemyHero', 'enemyCharacter', 'anyCharacter', 'randomEnemyCharacter',
  'allEnemyMinions', 'allEnemyCharacters', 'allEnemies', 'allMinions', 'allCharacters',
]);
const AOE_TARGETS = new Set(['allEnemyMinions', 'allEnemyCharacters', 'allEnemies', 'allMinions', 'allCharacters']);
const REMOVAL_TARGETS = new Set(['enemyMinion', 'enemyCharacter', 'anyMinion', 'randomEnemyMinion', 'anyCharacter']);

/**
 * 归一化卡组。返回 { list, counts, total, invalidIds, warnings }。
 * list 项 { id, upgraded, card }；未知/无效 id 进入 invalidIds 并跳过。
 */
export function normalizeCards(cards) {
  const list = [];
  const counts = new Map();
  const invalidIds = [];
  const warnings = [];
  for (const raw of cards || []) {
    const id = baseId(raw);
    if (!id) continue;
    const upgraded = typeof raw === 'object' && raw ? !!raw.upgraded : /\+$/.test(String(raw || ''));
    const card = V5_CARDS[id] || V5_CARDS[id + '+'] || null;
    if (!card) { invalidIds.push(id); continue; }
    list.push({ id, upgraded, card });
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  if (invalidIds.length > 0) warnings.push(`含 ${invalidIds.length} 张无法识别的卡牌 id，已跳过`);
  if (list.length !== 30 && list.length > 0) warnings.push(`卡组 ${list.length} 张，偏离标准 30 张`);
  for (const [id, n] of counts) {
    const c = V5_CARDS[id];
    if (!c) continue;
    if (c.rarity === 'legendary' && n > 1) warnings.push(`传说牌「${c.name}」同名 ${n} 张（标准限 1 张）`);
    else if (n > 2) warnings.push(`「${c.name}」同名 ${n} 张（标准限 2 张）`);
  }
  return { list, counts, total: list.length, invalidIds, warnings };
}

// ---------------------------------------------------------------------------
// 特征签名（供 archetype 模拟与推荐替换共用）
// ---------------------------------------------------------------------------

/** 本地简化单卡质量（0.5~5），与 deck-analysis.fallbackRating 口径一致。 */
function cardQuality(card) {
  if (!card) return 0.5;
  let v = 1.2;
  if (card.type === 'minion') v += (card.atk || 0) * 1.0 + (card.hp || 0) * 0.9;
  else if (card.type === 'weapon') v += (card.atk || 0) * 1.1 + (card.dur || 0) * 0.8;
  else {
    for (const f of fxOf(card)) {
      if (['damage', 'heal', 'armor'].includes(f.op)) v += (f.v || 0) * 0.8;
      else if (f.op === 'draw') v += 1.2;
      else if (f.op === 'discover') v += 0.9;
    }
  }
  v -= (card.cost || 0) * 0.5;
  return Math.max(0.5, v);
}

function isRandomCard(card) {
  if (!card) return false;
  const text = card.text || '';
  const eff = fxOf(card);
  return /发现|随机/.test(text) || eff.some((e) => e.op === 'discover' || /^random/i.test(e.op) || e.op === 'castRandomSpell');
}

/** 公开可观测特征签名（不读取任何隐藏区域）。 */
export function featureSignature(norm) {
  const f = {
    minion: 0, spell: 0, weapon: 0, location: 0, hero: 0,
    burn: 0, aoe: 0, removal: 0, draw: 0, healArmor: 0, taunt: 0,
    summon: 0, secret: 0, spellDmg: 0, chargeRush: 0, weaponAtk: 0,
    curve: Array(11).fill(0),
  };
  for (const e of norm.list) {
    const c = e.card;
    if (!c) continue;
    const cost = safeNum(c.cost, 0);
    f.curve[Math.min(10, cost)]++;
    if (c.type === 'minion') f.minion++;
    else if (c.type === 'spell') f.spell++;
    else if (c.type === 'weapon') { f.weapon++; f.weaponAtk += (c.atk || 0) * (c.dur || 1); }
    else if (c.type === 'location') f.location++;
    else if (c.type === 'hero') f.hero++;
    if (c.quest) f.hero++;
    if (c.secret) f.secret++;
    const kws = c.kw || [];
    if (kws.includes('taunt')) f.taunt++;
    if (kws.includes('spellDamage')) f.spellDmg++;
    if (kws.includes('charge') || kws.includes('rush')) f.chargeRush++;
    for (const fx of fxOf(c)) {
      if (fx.op === 'damage' && fx.v > 0) {
        if (BURN_TARGETS.has(fx.t)) f.burn += fx.v;
        if (AOE_TARGETS.has(fx.t)) f.aoe++;
        else if (REMOVAL_TARGETS.has(fx.t)) f.removal++;
      } else if (fx.op === 'draw') f.draw += fx.v || 1;
      else if (fx.op === 'heal') f.healArmor += fx.v || 0;
      else if (fx.op === 'armor') f.healArmor += fx.v || 0;
      else if (fx.op === 'summon' || fx.op === 'summonCopy' || fx.op === 'recruit') f.summon += fx.v || 1;
    }
  }
  const n = norm.total || 1;
  f.avgCost = round3(norm.list.reduce((a, e) => a + safeNum(e.card.cost, 0), 0) / n);
  f.cheapShare = round3((f.curve[0] + f.curve[1] + f.curve[2]) / n);
  f.highShare = round3(f.curve.slice(6).reduce((a, b) => a + b, 0) / n);
  return f;
}

/**
 * 卡组画像（v7.1）：曲线/类型/角色配比、协同组合、结构缺口与匹配 archetype。
 * 纯公开卡牌列表分析，不读取任何隐藏区域；轻量计算，供 deepAnalyzeDeck 与自定义卡组评估复用。
 */
export function analyzeDeckProfile(heroId, cards, opts = {}) {
  const norm = normalizeCards(cards);
  const f = featureSignature(norm);
  const mix = featureMix(norm);
  const topArch = topOf(mix);

  const synergies = [];
  if (f.spellDmg >= 1 && f.burn >= 3) {
    synergies.push({ type: 'spell-burst', strength: clamp(2 + f.spellDmg, 1, 5), note: '法伤光环配合直伤/解场法术打出爆发' });
  }
  if (f.weapon >= 1 && f.chargeRush >= 1) {
    synergies.push({ type: 'tempo', strength: clamp(2 + Math.min(f.weapon, f.chargeRush), 1, 5), note: '武器持续走脸 + 冲锋/突袭随从前期压场' });
  }
  if (f.summon >= 2 && f.taunt >= 1) {
    synergies.push({ type: 'board', strength: clamp(2 + Math.min(f.summon, f.taunt), 1, 5), note: '召唤衍生物配合嘲讽稳住场面' });
  }
  if (f.draw >= 2) {
    synergies.push({ type: 'value', strength: clamp(2 + Math.floor(f.draw / 2), 1, 5), note: '过牌/发现维持长对局资源厚度' });
  }

  const early = f.curve[0] + f.curve[1] + f.curve[2];
  const mid = f.curve[3] + f.curve[4];
  const high = f.curve.slice(6).reduce((a, b) => a + b, 0);
  const gaps = [];
  if (norm.total >= 6 && early === 0) gaps.push('前期空窗：缺 0~2 费站场/解牌');
  if (norm.total >= 10 && mid < 2) gaps.push('中期断档：3~4 费中坚不足');
  if (norm.total >= 10 && high / norm.total > 0.25) gaps.push('高费占比过高，前期易卡手');
  if (f.removal + f.aoe === 0) gaps.push('缺少解牌/AOE，面对铺场返场手段不足');
  if (f.draw === 0) gaps.push('缺少过牌，后期容易断资源');
  if (f.healArmor === 0 && f.minion <= 12) gaps.push('缺少回血/护甲，对快攻血量承压');

  return {
    heroId,
    requestedCount: Array.isArray(cards) ? cards.length : 0,
    validCount: norm.total,
    avgCost: f.avgCost,
    cheapShare: f.cheapShare,
    highShare: f.highShare,
    curve: f.curve,
    types: { minion: f.minion, spell: f.spell, weapon: f.weapon, location: f.location, hero: f.hero },
    roles: {
      burn: f.burn, aoe: f.aoe, removal: f.removal, draw: f.draw, healArmor: f.healArmor,
      taunt: f.taunt, summon: f.summon, secret: f.secret, spellDmg: f.spellDmg, chargeRush: f.chargeRush,
    },
    archetypeMix: mix,
    matchedArchetype: topArch,
    archetypeConfidence: mix[topArch] || 0,
    synergies,
    gaps,
    warnings: [...norm.warnings],
  };
}

/** 由公开特征映射到 archetype 先验分布（兜底用，与 deck-intel 的后验口径对齐）。 */
function featureMix(norm) {
  const f = featureSignature(norm);
  const n = norm.total || 1;
  let aggro = 0.18 + f.cheapShare * 0.5 + (f.chargeRush / n) * 0.2 + (f.weapon / n) * 0.15 + Math.min(1, f.burn / 20) * 0.1;
  let control = 0.18 + (f.aoe / n) * 0.25 + (f.healArmor / 20) * 0.15 + (f.draw / n) * 0.15 + (f.taunt / n) * 0.15;
  let combo = 0.18 + (f.spellDmg / n) * 0.3 + Math.max(0, f.burn - 8) / 20 * 0.15;
  let midrange = 0.28 + Math.min(f.minion / n, f.spell / n) * 0.2;
  const sum = aggro + control + combo + midrange || 1;
  return { aggro: aggro / sum, midrange: midrange / sum, control: control / sum, combo: combo / sum };
}

function normalizeMix(mix) {
  const out = { aggro: 0, midrange: 0, control: 0, combo: 0 };
  for (const k of Object.keys(out)) out[k] = safeNum(mix && mix[k], 0);
  const sum = out.aggro + out.midrange + out.control + out.combo || 1;
  for (const k of Object.keys(out)) out[k] = round3(out[k] / sum);
  return out;
}

function topOf(mix) {
  return Object.entries(mix).sort((a, b) => b[1] - a[1])[0]?.[0] || 'midrange';
}

function archNote(arch) {
  switch (arch) {
    case 'aggro': return '快攻：前期站场/武器/冲锋抢血，追求快速压血斩杀';
    case 'control': return '控制：清场+回血/护甲+过牌，打后期资源差';
    case 'midrange': return '中速：曲线平滑，靠中期场面交换与返场取胜';
    case 'combo': return 'Combo：法术伤害/爆发联动，凑齐组件一波打满';
    default: return '环境主流构筑';
  }
}

// ---------------------------------------------------------------------------
// 环境对手选择（DECK_DB.env，按 archetype 轮换，确定性顺序）
// ---------------------------------------------------------------------------

export function selectEnvOpponents(heroId, opts = {}) {
  const maxN = Math.max(2, Math.min(8, safeNum(opts.opponentCount, 6) || 6));
  const env = (DECK_DB || []).filter((d) => d && d.source === 'env' && HS_HERO_IDS.includes(d.heroId) && Array.isArray(d.cards) && d.cards.length);
  if (!env.length) return [];
  const same = env.filter((d) => d.heroId === heroId);
  const pool = same.length >= maxN ? same : env;

  const byArch = new Map();
  for (const d of pool) {
    const a = d.archetype || 'midrange';
    if (!byArch.has(a)) byArch.set(a, []);
    byArch.get(a).push(d);
  }
  const arches = [...byArch.keys()];
  const out = [];
  let idx = 0;
  while (out.length < maxN) {
    let added = false;
    for (const a of arches) {
      const arr = byArch.get(a);
      if (idx < arr.length) { out.push(arr[idx]); added = true; }
    }
    idx += 1;
    if (!added) break;
  }
  return out.slice(0, maxN).map((d) => ({
    id: d.id, name: d.name, heroId: d.heroId,
    archetype: d.archetype || 'midrange', source: d.source || 'env', cards: d.cards,
  }));
}

// ---------------------------------------------------------------------------
// 小规模快速自对弈胜率粗评
// ---------------------------------------------------------------------------

function wilson(w, n, z = 1.96) {
  if (!n) return { lo: null, hi: null };
  const p = w / n;
  const den = 1 + z * z / n;
  const c = p + z * z / (2 * n);
  const adj = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return { lo: round3(Math.max(0, (c - adj) / den)), hi: round3(Math.min(1, (c + adj) / den)) };
}

/**
 * 用我方引擎做小规模快速自对弈，粗评胜率。
 * 对多套 DECK_DB.env 代表性牌组，每套默认 2 局（换边），确定性 seed，quickPolicyAction 级轻量策略。
 * 返回结构始终可序列化；引擎异常时返回 games=0、rate=null 的安全兜底。
 */
export function estimateDeckWinrate(heroId, cards, opts = {}) {
  const t0 = Date.now();
  const norm = normalizeCards(cards);
  const result = {
    games: 0, wins: 0, draws: 0, losses: 0, rate: null,
    opponents: [], confidence: { lo: null, hi: null, method: 'Wilson 区间（小样本粗评）' },
    sampleNote: '', elapsedMs: 0, warnings: [...norm.warnings],
  };
  if (norm.total === 0) {
    result.sampleNote = '卡组为空，未进行对局估算；补牌后再评估胜率。';
    return result;
  }

  const opponents = selectEnvOpponents(heroId, opts);
  const gamesPer = Math.max(1, safeNum(opts.gamesPerOpponent, 2) || 2);
  const seedBase = hashSeed(String(heroId) + '|' + norm.list.map((x) => x.id).join(','));
  const ourIds = norm.list.map((x) => x.id);

  let wins = 0, draws = 0, losses = 0, games = 0;
  const matchupRows = [];

  opponents.forEach((op, oi) => {
    for (let g = 0; g < gamesPer; g++) {
      const ourSide = g % 2 === 0 ? 'player' : 'enemy';
      const seed = (seedBase + oi * 97 + g * 13) >>> 0;
      let outcome = null;
      try {
        const state = createBattle({
          heroId: ourSide === 'player' ? heroId : op.heroId,
          enemyHeroId: ourSide === 'player' ? op.heroId : heroId,
          playerDeck: ourSide === 'player' ? ourIds : op.cards,
          enemyDeck: ourSide === 'player' ? op.cards : ourIds,
          seed,
        });
        const r = rolloutState(state, ourSide, (seed ^ 0x9e3779b9) >>> 0, {
          maxTurns: safeNum(opts.maxTurns, 28) || 28,
          maxSteps: safeNum(opts.maxSteps, 320) || 320,
        });
        const w = safeNum(r.win, 0.5);
        games += 1;
        if (w >= 0.75) { wins += 1; outcome = 'win'; }
        else if (w <= 0.25) { losses += 1; outcome = 'loss'; }
        else { draws += 1; outcome = 'draw'; }
      } catch (e) {
        outcome = 'error';
      }
      matchupRows.push({
        opponentId: op.id, opponentName: op.name, heroId: op.heroId,
        archetype: op.archetype, source: op.source, result: outcome,
      });
    }
  });

  result.games = games;
  result.wins = wins;
  result.draws = draws;
  result.losses = losses;
  result.opponents = matchupRows;
  if (games > 0) {
    const score = (wins + 0.5 * draws) / games;
    result.rate = round3(score);
    result.confidence = wilson(wins + 0.5 * draws, games);
    result.confidence.method = 'Wilson 区间（小样本粗评）';
    result.sampleNote = `小样本粗评：${games} 局快速自对弈（${opponents.length} 套环境牌组，换边），样本量小，胜率仅作量级参考，不代表天梯真实强度。`;
  } else {
    result.sampleNote = '对局估算未能执行（引擎异常或无可用对手牌组），胜率为空。';
  }
  result.elapsedMs = Date.now() - t0;
  return result;
}

// ---------------------------------------------------------------------------
// 隐藏信息 archetype 推断鲁棒性模拟
// ---------------------------------------------------------------------------

/**
 * 模拟「对手只看公开信息时，这套卡会被误判成哪些 archetype」。
 * 仅使用卡组公开卡牌列表，按确定性顺序逐步揭示若干张牌，调用 beliefFor 取后验分布；
 * beliefFor 不可用时退回公开特征映射。全程不读取/不依赖真实隐藏手牌、牌库、奥秘身份。
 */
export function analyzeArchetypeRobustness(heroId, cards) {
  const norm = normalizeCards(cards);
  const ids = norm.list.map((x) => x.id);
  const stages = [];
  const reveals = [4, 8, 12, Math.max(ids.length, 1)];
  const agg = { aggro: 0, midrange: 0, control: 0, combo: 0 };

  for (const k of reveals) {
    const observed = ids.slice(0, Math.min(k, ids.length));
    let mix = null;
    let source = 'none';
    try {
      const belief = beliefFor(heroId, observed);
      if (belief && belief.archetypeMix) { mix = belief.archetypeMix; source = 'beliefFor'; }
    } catch (e) {
      mix = null;
    }
    if (!mix) { mix = featureMix(norm); source = 'feature-fallback'; }
    const nm = normalizeMix(mix);
    for (const k2 of Object.keys(agg)) agg[k2] += nm[k2];
    stages.push({
      revealed: observed.length,
      source,
      archetypeMix: nm,
      top: topOf(nm),
    });
  }

  const mix = normalizeMix(agg);
  const topArchetypes = Object.entries(mix)
    .sort((a, b) => b[1] - a[1])
    .map(([arch, prob]) => ({ archetype: arch, prob, note: archNote(arch) }));
  const topProb = topArchetypes.length ? topArchetypes[0].prob : 0;
  const riskScore = round3(Math.max(0, 1 - topProb));
  const riskLevel = riskScore >= 0.6 ? '高' : riskScore >= 0.35 ? '中' : '低';

  return {
    stages,
    archetypeMix: mix,
    topArchetypes,
    misjudgmentRisk: {
      score: riskScore,
      level: riskLevel,
      explanation: `公开信息最像 ${topArchetypes[0]?.archetype || 'midrange'}，但仍有 ${Math.round(riskScore * 100)}% 的概率质量会被误判为其他 archetype；前期揭示牌越少，误判风险越高。`,
    },
    featureSignature: featureSignature(norm),
    caveat: '本分析仅使用公开卡牌列表与逐步揭示序列模拟对手视角，不读取也不依赖真实隐藏手牌/牌库/奥秘身份。',
  };
}

// ---------------------------------------------------------------------------
// 推荐替换牌
// ---------------------------------------------------------------------------

function roleOf(card) {
  const eff = fxOf(card);
  const has = (ops) => eff.some((x) => ops.includes(x.op));
  if (has(['draw'])) return 'draw';
  if (has(['heal', 'armor'])) return 'heal';
  if (eff.some((x) => x.op === 'damage' && AOE_TARGETS.has(x.t))) return 'removal';
  if (eff.some((x) => x.op === 'damage' && REMOVAL_TARGETS.has(x.t))) return 'removal';
  if (card.type === 'weapon') return 'weapon';
  if (card.type === 'minion') return 'minion';
  return 'spell';
}

function reasonFor(hit, card, flaws) {
  const names = flaws.map((x) => x.title || '').filter(Boolean);
  switch (hit) {
    case 'early': return `补充 1~2 费低费站场/解牌，避免开局空窗；候选「${card.name}」费用 ${safeNum(card.cost, 0)}。`;
    case 'mid': return `补强 3~4 费中坚曲线，衔接前期与中期节奏；候选「${card.name}」。`;
    case 'cheap': return `削减高费占比，换成更平滑的低费/价值牌；候选「${card.name}」费用 ${safeNum(card.cost, 0)}。`;
    case 'removal': return `补足单体解场/群体清场，应对铺场场面；候选「${card.name}」。`;
    case 'draw': return `加入过牌/发现补牌，避免中期断资源；候选「${card.name}」。`;
    case 'heal': return `补充回血/护甲/嘲讽，抬高对快攻生存线；候选「${card.name}」。`;
    case 'stable': return `用稳定站场/解牌替换过度随机的组件，降低上下限波动；候选「${card.name}」。`;
    default: return `按曲线与功能缺口候选「${card.name}」。`;
  }
}

function flawTitlesFor(hit, flaws) {
  const titles = (flaws || []).map((x) => x.title || '').filter(Boolean);
  const map = {
    early: /前期空窗|1~2 费/, mid: /中期断档/, cheap: /高费牌过多/,
    removal: /缺少解牌|缺少 AOE/, draw: /缺少过牌/, heal: /缺少回血/, stable: /随机性依赖/,
  };
  return titles.filter((t) => map[hit] && map[hit].test(t));
}

/**
 * 从同职业/中立环境牌池按费用曲线缺口与缺陷推荐 3~6 张替换牌。
 * 已在卡组中满编（传说 1 张、其他 2 张）的牌不再推荐；返回原因与针对的缺陷。
 */
export function recommendReplacements(heroId, cards, flaws = [], features = null) {
  const norm = normalizeCards(cards);
  const f = features || featureSignature(norm);
  const inDeck = new Map(norm.counts);
  const titles = (flaws || []).map((x) => x.title || '').join(' ');

  const need = new Set();
  if (/前期空窗|1~2 费/.test(titles)) need.add('early');
  if (/中期断档/.test(titles)) need.add('mid');
  if (/高费牌过多/.test(titles)) need.add('cheap');
  if (/缺少解牌|缺少 AOE/.test(titles)) need.add('removal');
  if (/缺少过牌/.test(titles)) need.add('draw');
  if (/缺少回血/.test(titles)) need.add('heal');
  if (/随机性依赖过高/.test(titles)) need.add('stable');
  if (!need.size) { need.add('mid'); need.add('value'); }

  const pool = poolFor(heroId).map((id) => V5_CARDS[id]).filter(Boolean);
  const scored = [];
  const seenNames = new Set();

  for (const c of pool) {
    if (c.token) continue;
    const copies = inDeck.get(c.id) || 0;
    if (c.rarity === 'legendary' && copies >= 1) continue;
    if (copies >= 2) continue;
    if (seenNames.has(c.name)) continue; // 同名多版本只保留第一张，避免重复推荐
    const cost = safeNum(c.cost, 0);
    const role = roleOf(c);
    let hit = null;
    if (need.has('early') && cost <= 2 && (role === 'minion' || role === 'removal')) hit = 'early';
    else if (need.has('mid') && cost >= 3 && cost <= 4) hit = 'mid';
    else if (need.has('cheap') && cost <= 3) hit = 'cheap';
    else if (need.has('removal') && role === 'removal') hit = 'removal';
    else if (need.has('draw') && role === 'draw') hit = 'draw';
    else if (need.has('heal') && role === 'heal') hit = 'heal';
    else if (need.has('stable') && !isRandomCard(c)) hit = 'stable';
    else if (need.has('value') && (role === 'minion' || role === 'draw') && cost >= 3) hit = 'value';
    if (!hit) continue;

    seenNames.add(c.name);
    const quality = round3(cardQuality(c) + 2);
    scored.push({
      id: c.id, name: c.name, cost,
      type: c.type || role, role: hit, quality,
      reason: reasonFor(hit, c, flaws),
      addresses: flawTitlesFor(hit, flaws),
    });
  }

  scored.sort((a, b) => b.quality - a.quality || a.cost - b.cost);
  return scored.slice(0, 6);
}
