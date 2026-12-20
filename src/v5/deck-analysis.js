// KAMIDAI v5 · 卡组深度分析纯函数模块
// 不依赖 ai.js / expert.js（避免循环依赖）；cardRating 由调用方经 ctx.cardRating 传入，缺失时用本地简化估算。
// 入参 cards 支持 [{cardId, upgraded}] 或卡 id 字符串数组；对 1~40 张乃至空卡组都返回安全结构。
import { V5_CARDS, HS_HERO_IDS } from './cards.js';
import { DECK_DB } from './deck-db.js';
import {
  normalizeCards,
  featureSignature,
  estimateDeckWinrate,
  analyzeArchetypeRobustness,
  recommendReplacements,
  analyzeDeckProfile,
} from './deck-eval.js';

// ---------------------------------------------------------------------------
// 基础归一化与工具
// ---------------------------------------------------------------------------

function baseId(x) {
  return String(x == null ? '' : (typeof x === 'string' ? x : x.cardId || x.id || '')).replace(/\+$/, '');
}

/** 归一化卡组：返回 { list, counts, total }；list 项 { id, upgraded, card } */
function normalize(cards) {
  const list = [];
  const counts = new Map();
  for (const raw of cards || []) {
    const id = baseId(raw);
    if (!id) continue;
    const upgraded = typeof raw === 'object' && raw ? !!raw.upgraded : /\+$/.test(String(raw || ''));
    const card = V5_CARDS[id] || V5_CARDS[id + '+'] || null;
    if (!card) continue; // 未知/无效 id：静默跳过，保证不崩溃
    list.push({ id, upgraded, card });
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return { list, counts, total: list.length };
}

function fxOf(card) {
  if (!card) return [];
  return [...(card.effects || []), ...(card.combo || [])];
}

const BURN_TARGETS = new Set([
  'enemyHero', 'enemyCharacter', 'anyCharacter', 'randomEnemyCharacter',
  'allEnemyMinions', 'allEnemyCharacters', 'allEnemies', 'allMinions', 'allCharacters',
]);
const AOE_TARGETS = new Set(['allEnemyMinions', 'allEnemyCharacters', 'allEnemies', 'allMinions', 'allCharacters']);
const REMOVAL_TARGETS = new Set(['enemyMinion', 'enemyCharacter', 'anyMinion', 'randomEnemyMinion', 'anyCharacter']);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function cardEntry(id, count) {
  const c = V5_CARDS[id];
  return { id, name: c ? c.name : id, cost: Number(c ? c.cost : 0) || 0, count: count || 1 };
}

/** 本地简化评分（ctx.cardRating 缺失时兜底）：按身材/效果/费用粗估，量级 0.5~5 */
function fallbackRating(card) {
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

function ratingOf(ctx, id, upgraded) {
  if (typeof ctx.cardRating === 'function') {
    try { return Number(ctx.cardRating(id, upgraded)) || 0.5; } catch (e) { /* 兜底走本地 */ }
  }
  return fallbackRating(V5_CARDS[id]);
}

// ---------------------------------------------------------------------------
// 随机性识别：扫描中文文本（/发现|随机/）与 effects op（discover / random* / castRandomSpell）
// ---------------------------------------------------------------------------

function randomKind(card) {
  if (!card) return null;
  const text = card.text || '';
  const eff = fxOf(card);
  const hasDiscover = /发现/.test(text) || eff.some((e) => e.op === 'discover');
  const hasRandom = /随机/.test(text) || eff.some((e) => /^random/i.test(e.op) || e.op === 'castRandomSpell');
  if (hasDiscover && hasRandom) return '发现+随机';
  if (hasDiscover) return '发现';
  if (hasRandom) return '随机';
  return null;
}

/**
 * 随机性分析。
 * 返回 { total, discoverCount, randomCount, variance, score, cards, assessment, gambleOuts }
 * discoverCount = 含发现的副本数；randomCount = 含随机成分的副本数（发现+随机两边都计入）。
 */
export function analyzeRandomness(cards) {
  const { list, total } = normalize(cards);
  let discoverCount = 0;
  let randomCount = 0;
  const byId = new Map();

  for (const e of list) {
    const c = e.card;
    if (!c) continue;
    const kind = randomKind(c);
    if (!kind) continue;
    if (kind === '发现' || kind === '发现+随机') discoverCount++;
    if (kind === '随机' || kind === '发现+随机') randomCount++;
    if (!byId.has(e.id)) {
      const risk = kind === '发现' ? 1 : kind === '随机' ? 3 : 2;
      const note = kind === '发现'
        ? '三选一，下限较高，可定向找解牌/直伤'
        : kind === '随机'
          ? '纯随机目标，结果波动大，孤注一掷时可赌'
          : '既有发现也有随机成分，上下限都偏高';
      byId.set(e.id, { id: e.id, name: c.name, cost: Number(c.cost) || 0, count: 0, kind, risk, note });
    }
    byId.get(e.id).count++;
  }

  const cardRows = [...byId.values()];
  const mixed = discoverCount + randomCount;
  const variance = mixed <= 4 ? '低' : mixed <= 8 ? '中' : '高';
  // 依赖度分数：发现每张权重 18，纯随机每张权重 30，封顶 100
  const score = clamp(Math.round(discoverCount * 18 + randomCount * 30), 0, 100);

  const gambleOuts = [];
  if (discoverCount > 0) gambleOuts.push('发现找直伤/清场，按场面定向补牌');
  if (cardRows.some((r) => r.kind === '随机' || r.kind === '发现+随机')) {
    if (cardRows.some((r) => /法术|spell/i.test(r.name))) gambleOuts.push('随机法术打出爆发或清场');
    else gambleOuts.push('随机伤害打脸斩杀');
  }
  if (gambleOuts.length === 0) gambleOuts.push('无明显随机翻盘点');

  const assessment = variance === '高'
    ? '随机性占比偏高，不宜把随机结果当成稳定制胜点；随机/发现牌过多会导致下限低、节奏不稳，属于需要补强的缺陷。'
    : variance === '中'
      ? '存在一定随机性，关键对局中可利用发现定向找解，但不能把纯随机结果当作制胜保障。'
      : '随机性低，胜负主要取决于稳定构筑与节奏，随机牌只是锦上添花。';

  const dependencyNote = score >= 66
    ? '随机性/发现依赖度高：对局结果波动大，需保留稳定站场与解牌作为下限。'
    : score >= 33
      ? '存在一定随机性依赖：关键回合可借发现定向补牌，纯随机结果不宜作为制胜保障。'
      : '随机性依赖度低：胜负主要由稳定构筑、曲线与场面交换决定。';

  return {
    total, discoverCount, randomCount, variance, score,
    dependencyScore: score, dependencyNote,
    cards: cardRows, assessment, gambleOuts: gambleOuts.slice(0, 3),
  };
}

// ---------------------------------------------------------------------------
// 直伤/斩杀线：识别 damage op 打到敌方英雄/敌方角色/随机敌方/全体敌方的牌
// ---------------------------------------------------------------------------

/**
 * 计算卡组直伤/斩杀线。
 * 返回 { damage, cards: [{id,name,cost,count,damage}] }
 */
export function burnReach(cards) {
  const { list } = normalize(cards);
  let damage = 0;
  const byId = new Map();
  for (const e of list) {
    const c = e.card;
    if (!c) continue;
    let d = 0;
    for (const f of fxOf(c)) {
      if (f.op === 'damage' && f.v > 0 && BURN_TARGETS.has(f.t)) d += f.v;
    }
    if (d > 0) {
      damage += d;
      if (!byId.has(e.id)) byId.set(e.id, { id: e.id, name: c.name, cost: Number(c.cost) || 0, count: 0, damage: 0 });
      const row = byId.get(e.id);
      row.count++;
      row.damage += d;
    }
  }
  return { damage, cards: [...byId.values()] };
}

// ---------------------------------------------------------------------------
// 特征提取（制胜点 / 缺陷共用）
// ---------------------------------------------------------------------------

function extract(cards) {
  const { list, counts, total } = normalize(cards);
  const f = {
    total, counts, list,
    minion: 0, spell: 0, weapon: 0, location: 0, hero: 0,
    burn: 0, burnCards: [],
    aoe: 0, removal: 0,
    draw: 0, healArmor: 0, taunt: 0,
    summon: 0, quest: 0, secret: 0,
    spellDmg: 0, chargeRush: 0, weaponAtk: 0,
    curve: Array(11).fill(0),
  };

  for (const e of list) {
    const c = e.card;
    if (!c) continue;
    const cost = Number(c.cost) || 0;
    f.curve[Math.min(10, cost)]++;
    if (c.type === 'minion') f.minion++;
    else if (c.type === 'spell') f.spell++;
    else if (c.type === 'weapon') { f.weapon++; f.weaponAtk += (c.atk || 0) * (c.dur || 1); }
    else if (c.type === 'location') f.location++;
    else if (c.type === 'hero') f.hero++;
    if (c.quest) f.quest++;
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

  const rnd = analyzeRandomness(list);
  f.discover = rnd.discoverCount;
  f.random = rnd.randomCount;
  f.randomCards = rnd.cards;
  f.burnCards = burnReach(list).cards;
  return f;
}

// ---------------------------------------------------------------------------
// 制胜点识别
// ---------------------------------------------------------------------------

/**
 * 检测卡组制胜点。返回按 strength 降序、最多 5 条的结构数组；空卡组也给一条兜底。
 */
export function detectWinConditions(heroId, cards, ctx = {}) {
  const f = extract(cards);
  const combos = Array.isArray(ctx.combos) ? ctx.combos : [];
  const out = [];

  // 1. 直伤爆发 / 法术斩杀
  if (f.burn >= 5) {
    const cards = f.burnCards.map((b) => cardEntry(b.id, b.count));
    out.push({
      title: `直伤爆发：法术斩杀线 ${f.burn} 点`,
      type: 'burn',
      strength: clamp(2 + Math.round(f.burn / 6), 1, 5),
      description: `卡组共有 ${f.burn} 点可直接打到敌方英雄/全体敌方的伤害，配合节奏随从可在中期一波抢血斩杀；注意对面回血与护甲，留好直伤的斩杀回合。`,
      evidence: [`直伤合计 ${f.burn} 点`, ...f.burnCards.slice(0, 4).map((b) => `${b.name} ${b.damage} 点 ×${b.count}`)],
      cards,
    });
  }

  // 2. 铺场 / 亡语召唤
  if (f.minion >= 6 || f.summon >= 3) {
    const summonCards = f.list.filter((e) => fxOf(e.card).some((x) => ['summon', 'summonCopy', 'recruit'].includes(x.op)));
    out.push({
      title: `铺场推进：${f.minion} 张随从站场压制`,
      type: 'board',
      strength: clamp(2 + Math.floor(f.minion / 6) + (f.summon >= 3 ? 1 : 0), 1, 5),
      description: `依靠随从数量与召唤效果滚起场面，靠站场随从持续交换并压低对手血线；注意保留返场 buff，避免一波清场后断档。`,
      evidence: [`随从 ${f.minion} 张`, `召唤效果 ${f.summon} 次`, ...summonCards.slice(0, 3).map((e) => `${e.card.name}（召唤）`)],
      cards: f.list.filter((e) => e.card.type === 'minion').slice(0, 6).map((e) => cardEntry(e.id, f.counts.get(e.id))),
    });
  }

  // 3. 节奏 / 冲锋突袭抢血
  if (f.weaponAtk >= 3 || f.chargeRush >= 2) {
    out.push({
      title: `节奏压制：武器与冲锋随从抢血`,
      type: 'tempo',
      strength: clamp(2 + Math.round(f.weaponAtk / 4) + (f.chargeRush >= 2 ? 1 : 0), 1, 5),
      description: `用武器持续走脸、冲锋/突袭随从直接压场，前期抢节奏、中期随从压血线，把对手血量逼进斩杀区间。`,
      evidence: [`武器攻击力合计 ${f.weaponAtk}`, `冲锋/突袭随从 ${f.chargeRush} 张`],
      cards: f.list
        .filter((e) => e.card.type === 'weapon' || (e.card.kw || []).some((k) => ['charge', 'rush'].includes(k)))
        .slice(0, 6).map((e) => cardEntry(e.id, f.counts.get(e.id))),
    });
  }

  // 4. 控制：清场 + 回血/护甲 + 过牌打后期
  if (f.aoe >= 1 && f.healArmor > 0 && f.draw >= 1) {
    out.push({
      title: `控制后期：清场回血 + 过牌消耗`,
      type: 'control',
      strength: clamp(3 + (f.taunt >= 2 ? 1 : 0), 1, 5),
      description: `用 AOE 与解牌清掉对面场面，靠回血/护甲和嘲讽拖后期，再通过过牌与资源差把对局带进自己的节奏。`,
      evidence: [`AOE ${f.aoe} 张`, `回血/护甲 ${f.healArmor} 点`, `过牌 ${f.draw} 张`, `嘲讽 ${f.taunt} 张`],
      cards: f.list.slice(0, 6).map((e) => cardEntry(e.id, f.counts.get(e.id))),
    });
  }

  // 5. 关键 Combo：法术伤害联动 / 冲锋风怒增益 / ctx.combos
  const comboFromCtx = combos.length > 0;
  const comboSynergy = f.spellDmg >= 1 && (f.burn + f.removal) >= 3;
  if (comboFromCtx || comboSynergy) {
    const comboCards = new Set();
    for (const cb of combos.slice(0, 3)) { if (cb.a) comboCards.add(cb.a); if (cb.b) comboCards.add(cb.b); }
    if (f.spellDmg >= 1) f.list.filter((e) => (e.card.kw || []).includes('spellDamage')).forEach((e) => comboCards.add(e.id));
    out.push({
      title: `关键 Combo：联动组合打出爆发`,
      type: 'combo',
      strength: clamp(3 + (combos.length >= 2 ? 1 : 0), 1, 5),
      description: `卡组存在明确的牌组联动：法术伤害加成配合直伤/解场，或冲锋/风怒随从配合增益；凑齐组件时一波打满伤害，是核心制胜路线。`,
      evidence: [`ctx.combos ${combos.length} 组`, `法术伤害牌 ${f.spellDmg} 张`, `直伤/解场 ${f.burn + f.removal} 张`],
      cards: [...comboCards].slice(0, 6).map((id) => cardEntry(id, f.counts.get(id) || 1)),
    });
  }

  // 6. 资源价值 / 疲劳续航
  if (f.draw >= 3 || f.summon >= 4) {
    out.push({
      title: `资源价值：持续过牌打疲劳`,
      type: 'value',
      strength: clamp(2 + Math.floor(f.draw / 3), 1, 5),
      description: `靠过牌、发现与召唤维持手牌和场面优势，逐步消耗对手资源，后期靠牌库厚度与资源差取胜。`,
      evidence: [`过牌 ${f.draw} 张`, `召唤/衍生 ${f.summon} 次`],
      cards: f.list.filter((e) => fxOf(e.card).some((x) => ['draw', 'discover', 'summonCopy', 'addToHand'].includes(x.op))).slice(0, 6).map((e) => cardEntry(e.id, f.counts.get(e.id))),
    });
  }

  // 7. 发现/随机高上限
  if (f.discover + f.random >= 4) {
    out.push({
      title: `随机上限：发现与随机牌搏爆发`,
      type: 'random',
      strength: 3,
      description: `卡组带较多发现/随机牌，上限高时可找齐直伤、清场或强力站场；但结果波动大，不能作为唯一稳定制胜点。`,
      evidence: [`发现 ${f.discover} 张`, `随机 ${f.random} 张`],
      cards: f.randomCards.slice(0, 6).map((r) => cardEntry(r.id, r.count)),
    });
  }

  // 8. 武器路线
  if (f.weapon >= 2) {
    out.push({
      title: `武器路线：持续走脸压血线`,
      type: 'weapon',
      strength: clamp(2 + Math.floor(f.weapon / 2), 1, 5),
      description: `多张武器保证持续的脸伤输出，配合随从解场、武器走脸，把对手血量逐步压进斩杀范围。`,
      evidence: [`武器 ${f.weapon} 把`, `武器攻击力合计 ${f.weaponAtk}`],
      cards: f.list.filter((e) => e.card.type === 'weapon').slice(0, 6).map((e) => cardEntry(e.id, f.counts.get(e.id))),
    });
  }

  // 9. 任务 / 英雄牌
  if (f.quest >= 1 || f.hero >= 1) {
    out.push({
      title: `任务/英雄牌：奖励终结对局`,
      type: 'quest',
      strength: 3,
      description: `卡组携带任务或英雄牌，完成任务/替换英雄技能后获得强力奖励，作为中后期的核心取胜手段。`,
      evidence: [`任务牌 ${f.quest} 张`, `英雄牌 ${f.hero} 张`],
      cards: f.list.filter((e) => e.card.quest || e.card.type === 'hero').slice(0, 6).map((e) => cardEntry(e.id, f.counts.get(e.id))),
    });
  }

  // 兜底：空卡组或特征都不明显时，按占比最高的类型给一条通用制胜点
  if (out.length === 0) {
    const mainType = f.minion >= f.spell ? '随从站场与交换' : '法术解场与直伤';
    out.push({
      title: `稳健取胜：依靠${mainType}积累场面优势`,
      type: f.minion >= f.spell ? 'board' : 'control',
      strength: 2,
      description: f.total === 0
        ? '当前卡组为空，暂无明确制胜点；补牌后再评估。'
        : '卡组特征不突出，需靠稳步场面交换、保住血量并在中期找到返场点来取胜。',
      evidence: [`卡组 ${f.total} 张`, `随从 ${f.minion} 张`, `法术 ${f.spell} 张`],
      cards: [],
    });
  }

  out.sort((a, b) => b.strength - a.strength);
  return out.slice(0, 5);
}

// ---------------------------------------------------------------------------
// 致命缺陷识别
// ---------------------------------------------------------------------------

const SEVERITY_RANK = { '致命': 3, '严重': 2, '一般': 1 };

/**
 * 检测卡组致命缺陷。返回按严重度降序、最多 6 条；每条带可执行 advice。
 */
export function detectFatalFlaws(heroId, cards, ctx = {}) {
  const f = extract(cards);
  const flaws = [];
  const { total, counts, curve } = f;

  // A. 曲线断档
  const c1 = curve[0] + curve[1];
  const c2 = curve[2];
  const c34 = curve[3] + curve[4];
  const c6 = curve.slice(6).reduce((a, b) => a + b, 0);

  if (total >= 6 && c1 === 0 && c2 === 0) {
    flaws.push({
      title: '前期空窗：没有 1~2 费随从/法术',
      severity: '严重',
      description: '前两回合没有可打的低费牌，容易被快攻滚起雪球，场面和血量同时被动。',
      evidence: ['1 费 0 张', '2 费 0 张'],
      advice: '补充 1~2 费低费随从或低费解牌，保证前两回合有事可做，避免开局崩盘。',
    });
  } else if (total >= 10 && c34 < 2) {
    flaws.push({
      title: '中期断档：3~4 费牌太少',
      severity: '一般',
      description: '3~4 费中坚牌不足，前期过后容易接不上节奏，场面交换吃亏。',
      evidence: [`3~4 费 ${c34} 张`],
      advice: '补 2~3 张 3~4 费站场/解场牌，保证曲线中段平滑过渡。',
    });
  }

  if (total >= 10 && c6 / total > 0.25) {
    flaws.push({
      title: `高费牌过多：6+ 费占比 ${Math.round((c6 / total) * 100)}%`,
      severity: '严重',
      description: '高费大哥/传说占比过高，前期卡手概率大，容易在发力前被压垮。',
      evidence: [`6+ 费 ${c6} 张 / 共 ${total} 张（${Math.round((c6 / total) * 100)}%）`],
      advice: '削减高费传说与大哥数量，补 3~5 费中坚牌，降低前期卡手风险。',
    });
  }

  // B. 缺解牌 / 缺 AOE
  if (f.removal + f.aoe === 0) {
    flaws.push({
      title: '缺少解牌：面对铺场场面无解',
      severity: '严重',
      description: '既没有单体解场也没有群体清场，对面一波铺场后无法返场，只能被动挨打。',
      evidence: [`单体解场 ${f.removal} 张`, `AOE ${f.aoe} 张`],
      advice: '加入单体直伤/消灭，并至少带一张群体清场，保证遇到铺场时有返场手段。',
    });
  } else if (f.aoe === 0 && f.minion >= 8) {
    flaws.push({
      title: '缺少 AOE：面对铺场只能逐个解',
      severity: '一般',
      description: '没有群体伤害牌，遇到多随从场面时逐个交换效率低，容易被滚雪球。',
      evidence: [`AOE ${f.aoe} 张`, `随从 ${f.minion} 张`],
      advice: '补一张群体伤害/清场法术，提升对快攻的返场与翻盘能力。',
    });
  }

  // C. 缺过牌
  if (f.draw === 0) {
    flaws.push({
      title: '缺少过牌：后期容易断资源',
      severity: '严重',
      description: '没有抽牌/补牌手段，中期之后手牌会越打越少，难以维持场面与解牌。',
      evidence: [`过牌效果 ${f.draw} 次`],
      advice: '加入抽牌或发现类补牌，保证中期之后手牌不断档。',
    });
  } else if (f.draw === 1) {
    flaws.push({
      title: '过牌偏少：续航不足',
      severity: '一般',
      description: '仅一张补牌手段，后期资源续航偏薄，对局拉长后容易断手牌。',
      evidence: [`过牌效果 ${f.draw} 次`],
      advice: '再补一张过牌/发现牌，提高长对局的资源厚度。',
    });
  }

  // D. 缺回血 / 护甲
  if (f.healArmor === 0 && f.minion <= 12) {
    flaws.push({
      title: '缺少回血/护甲：对快攻血量承压',
      severity: '一般',
      description: '没有回血、护甲或吸血手段，面对快攻抢血时血量安全线偏低。',
      evidence: [`回血/护甲 ${f.healArmor} 点`],
      advice: '补充回血、护甲或吸血随从，抬高对快攻的生存线。',
    });
  }

  // E. 制胜点单一 / 关键牌仅 1 张
  const winTypes = new Set(detectWinConditions(heroId, cards, ctx).map((w) => w.type));
  const legendaries = f.list.filter((e) => e.card.rarity === 'legendary');
  if (winTypes.size <= 1 && total >= 12) {
    flaws.push({
      title: '制胜点单一：关键牌被解即崩盘',
      severity: '严重',
      description: '卡组只依赖一条取胜路线，核心牌被沉默/消灭/针对后缺少第二套方案，容错率低。',
      evidence: [`制胜路线 ${winTypes.size} 条`, `传说牌 ${legendaries.length} 张`],
      advice: '增加第二条制胜路线（铺场/武器/价值/Combo 任选其一），避免依赖单张核心牌。',
    });
  }

  // F. 随机性依赖过高
  const randCopies = f.discover + f.random;
  const ratio = total > 0 ? randCopies / total : 0;
  if (ratio >= 0.3 || f.discover >= 6) {
    flaws.push({
      title: '随机性依赖过高：下限低、节奏不稳',
      severity: ratio >= 0.45 ? '致命' : '严重',
      description: '发现/随机牌占比过高，对局结果波动大；纯随机牌多了之后下限低，关键回合拿不到需要的牌。',
      evidence: [`发现/随机 ${randCopies}/${total}（${Math.round(ratio * 100)}%）`, `发现 ${f.discover} 张`, `随机 ${f.random} 张`],
      advice: '削减纯随机与过度依赖发现的牌，换成稳定解场/站场牌；随机牌只保留 1~2 张作为上限补充。',
    });
  }

  // G. 单卡质量偏低（依赖 ctx.cardRating）
  if (typeof ctx.cardRating === 'function') {
    const scored = f.list.map((e) => ({ id: e.id, upgraded: e.upgraded, rating: ratingOf(ctx, e.id, e.upgraded), name: e.card.name }))
      .sort((a, b) => a.rating - b.rating);
    const low = scored.slice(0, 3).filter((s) => s.rating < 1.2);
    if (low.length > 0) {
      flaws.push({
        title: '存在低质量单卡：效率偏低',
        severity: '一般',
        description: '以下单卡身材/效果与费用不匹配，占用卡位却难以产生场面价值。',
        evidence: low.map((s) => `${s.name}（评分 ${s.rating.toFixed(1)}）`),
        advice: '用同费用更强的站场/解牌替换这些低效单卡，提升整体卡池质量。',
      });
    }
  }

  // H. 构筑合法性
  if (total !== 30 && total > 0) {
    flaws.push({
      title: `构筑张数异常：当前 ${total} 张（标准 30 张）`,
      severity: '一般',
      description: '套牌张数偏离标准 30 张，曲线与资源平衡需要重新核对。',
      evidence: [`当前 ${total} 张`],
      advice: '补足或裁剪到 30 张，并同步检查曲线分布与关键牌上手率。',
    });
  }
  for (const [id, n] of counts) {
    const c = V5_CARDS[id];
    if (!c) continue;
    if (c.rarity === 'legendary' && n > 1) {
      flaws.push({ title: '同名传说超限', severity: '一般', description: `传说牌「${c.name}」只能带 1 张，当前 ${n} 张。`, evidence: [`${c.name} ×${n}`], advice: '删除多余的同名传说，保留 1 张即可。' });
    } else if (n > 2) {
      flaws.push({ title: '同名牌超限', severity: '一般', description: `「${c.name}」最多带 2 张，当前 ${n} 张。`, evidence: [`${c.name} ×${n}`], advice: '裁剪到 2 张以内，把卡位让给其他功能牌。' });
    }
  }

  // 兜底：结构均衡、未检测到明显短板时，给一条通用微调建议（保证至少 1 条）
  if (flaws.length === 0) {
    flaws.push({
      title: '整体均衡：可按环境继续微调',
      severity: '一般',
      description: '未检测到曲线、解场、过牌、续航或随机性上的明显结构性短板。',
      evidence: [`卡组 ${total} 张`, `随从 ${f.minion}`, `法术 ${f.spell}`, `过牌 ${f.draw}`, `解场 ${f.removal + f.aoe}`],
      advice: '保持当前功能配比，按当前环境主流对手微调 1~2 张低费解场或过牌即可。',
    });
  }

  flaws.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  return flaws.slice(0, 6);
}

// ---------------------------------------------------------------------------
// 留牌指南
// ---------------------------------------------------------------------------

/**
 * 起手留牌建议。返回 { vsAggro:{keep,replace}, vsControl:{keep,replace}, principle }。
 * keep/replace 均为中文卡名。
 */
export function buildMulliganGuide(heroId, cards, ctx = {}) {
  const f = extract(cards);

  const byRole = {
    cheapMinion: [], taunt: [], earlyRemoval: [], heal: [],
    value: [], draw: [], discover: [], weapon: [], quest: [], big: [],
  };
  for (const e of f.list) {
    const c = e.card;
    const name = c.name;
    const cost = Number(c.cost) || 0;
    const kws = c.kw || [];
    const hasFx = (ops) => fxOf(c).some((x) => ops.includes(x.op));
    if (c.type === 'weapon') byRole.weapon.push(name);
    else if (c.quest || c.type === 'hero') byRole.quest.push(name);
    else if (kws.includes('taunt')) byRole.taunt.push(name);
    else if (hasFx(['draw'])) byRole.draw.push(name);
    else if (hasFx(['discover'])) byRole.discover.push(name);
    else if (c.type === 'minion' && cost <= 3) byRole.cheapMinion.push(name);
    else if (hasFx(['heal', 'armor'])) byRole.heal.push(name);
    else if (cost >= 5) byRole.big.push(name);
    if (c.type === 'minion' && cost >= 2 && cost <= 4) byRole.value.push(name);
  }

  const vsAggroKeep = [
    ...byRole.cheapMinion.slice(0, 3),
    ...byRole.taunt.slice(0, 2),
    ...byRole.earlyRemoval.slice(0, 2),
    ...byRole.heal.slice(0, 1),
  ].filter(Boolean);
  const vsAggroReplace = [...byRole.big.slice(0, 3), ...byRole.quest.slice(0, 1)].filter(Boolean);

  const vsControlKeep = [
    ...byRole.quest.slice(0, 1),
    ...byRole.value.slice(0, 3),
    ...byRole.draw.slice(0, 2),
    ...byRole.discover.slice(0, 2),
    ...byRole.weapon.slice(0, 1),
  ].filter(Boolean);
  const vsControlReplace = [...byRole.cheapMinion.slice(0, 2), ...byRole.big.slice(0, 1)].filter(Boolean);

  const principle = '对快攻优先留低费站场与解场，稳住前四回合；对控制优先留核心 Combo/价值牌与过牌，前期低费填充随从可换，避免起手全是高费大哥。';

  return {
    vsAggro: { keep: [...new Set(vsAggroKeep)].slice(0, 5), replace: [...new Set(vsAggroReplace)].slice(0, 5) },
    vsControl: { keep: [...new Set(vsControlKeep)].slice(0, 5), replace: [...new Set(vsControlReplace)].slice(0, 5) },
    principle,
  };
}

// ---------------------------------------------------------------------------
// 卡组内 Combo / 配合识别
// ---------------------------------------------------------------------------

/**
 * 识别卡组内明确的 combo 对/三卡配合、费用曲线峰值与爆发组合。
 * 返回按 strength 降序、最多 6 条；每条含 members（角色定位）、description、evidence。
 */
export function detectCombos(heroId, cards, ctx = {}) {
  const f = extract(cards);
  const combos = Array.isArray(ctx.combos) ? ctx.combos : [];
  const out = [];
  const memberOf = (e, role) => ({
    id: e.id, name: e.card.name, cost: Number(e.card.cost) || 0,
    role, count: f.counts.get(e.id) || 1,
  });

  // 1. 法术伤害随从 + 直伤/解场法术
  const spellDmg = f.list.filter((e) => (e.card.kw || []).includes('spellDamage'));
  const burnSpells = f.list.filter((e) => fxOf(e.card).some((x) => x.op === 'damage' && BURN_TARGETS.has(x.t)));
  if (spellDmg.length && burnSpells.length) {
    out.push({
      title: '法术伤害联动：法伤随从配合直伤法术打爆发',
      type: 'spell-burst',
      strength: clamp(3 + Math.min(2, spellDmg.length), 1, 5),
      description: '法术伤害光环放大直伤/解场法术的命中伤害，凑齐随从与法术的回合可一波压低血线或返场；注意光环随从被解后法术伤害回落。',
      evidence: [`法术伤害牌 ${spellDmg.length} 张`, `直伤法术 ${burnSpells.length} 张`, `卡组直伤合计 ${f.burn} 点`],
      members: [
        ...spellDmg.slice(0, 2).map((e) => memberOf(e, '法伤光环')),
        ...burnSpells.slice(0, 2).map((e) => memberOf(e, '直伤法术')),
      ],
    });
  }

  // 2. 武器 + 冲锋/突袭随从（节奏压制 combo）
  const weapons = f.list.filter((e) => e.card.type === 'weapon');
  const charge = f.list.filter((e) => (e.card.kw || []).includes('charge') || (e.card.kw || []).includes('rush'));
  if (weapons.length && charge.length) {
    out.push({
      title: '武器与冲锋随从：前期节奏抢血组合',
      type: 'tempo',
      strength: clamp(2 + Math.min(2, weapons.length) + (charge.length >= 2 ? 1 : 0), 1, 5),
      description: '武器持续走脸，冲锋/突袭随从当回合压场，配合交换把对手血量快速逼进斩杀区间；注意嘲讽与解牌会切断节奏。',
      evidence: [`武器 ${weapons.length} 把`, `冲锋/突袭 ${charge.length} 张`],
      members: [
        ...weapons.slice(0, 2).map((e) => memberOf(e, '武器')),
        ...charge.slice(0, 2).map((e) => memberOf(e, '冲锋/突袭')),
      ],
    });
  }

  // 3. 连击（combo）机制牌 + 其他手牌
  const comboMech = f.list.filter((e) => (e.card.combo || []).length || (e.card.mech || []).includes('COMBO'));
  const otherCards = f.list.filter((e) => !comboMech.includes(e));
  if (comboMech.length && otherCards.length) {
    out.push({
      title: '连击配合：先出铺垫牌触发连击增益',
      type: 'combo',
      strength: clamp(2 + Math.min(2, comboMech.length), 1, 5),
      description: '连击牌需要本回合先使用其他牌才能解锁增益效果，起手与出牌顺序要预留铺垫；凑齐连击组件时可打出额外伤害/站场价值。',
      evidence: [`连击机制牌 ${comboMech.length} 张`, `可铺垫手牌 ${otherCards.length} 张`],
      members: [
        ...comboMech.slice(0, 2).map((e) => memberOf(e, '连击核心')),
        ...otherCards.slice(0, 1).map((e) => memberOf(e, '铺垫牌')),
      ],
    });
  }

  // 4. 爆发直伤簇：直伤牌 ≥3 且合计 ≥8
  if (burnSpells.length >= 3 && f.burn >= 8) {
    out.push({
      title: `爆发直伤簇：${f.burn} 点法术伤害集中收尾`,
      type: 'burst',
      strength: clamp(2 + Math.round(f.burn / 6), 1, 5),
      description: '卡组携带多张可直接打脸的伤害牌，中期可保留直伤一波斩杀；注意对面回血/护甲会吃掉部分斩杀线。',
      evidence: [`直伤合计 ${f.burn} 点`, `直伤牌 ${burnSpells.length} 张`],
      members: burnSpells.slice(0, 4).map((e) => memberOf(e, '直伤来源')),
    });
  }

  // 5. 召唤/铺场 + 嘲讽站场（资源 combo）
  const summoners = f.list.filter((e) => fxOf(e.card).some((x) => ['summon', 'summonCopy', 'recruit'].includes(x.op)));
  const taunts = f.list.filter((e) => (e.card.kw || []).includes('taunt'));
  if (summoners.length && taunts.length) {
    out.push({
      title: '铺场与嘲讽：召唤衍生物配合墙随从稳住场面',
      type: 'board',
      strength: clamp(2 + Math.min(2, summoners.length), 1, 5),
      description: '召唤牌持续补场面，嘲讽随从挡住对面冲锋/抢血，形成站场压制；注意群体清场会同时清除衍生物与墙。',
      evidence: [`召唤效果 ${f.summon} 次`, `嘲讽 ${taunts.length} 张`],
      members: [
        ...summoners.slice(0, 2).map((e) => memberOf(e, '召唤')),
        ...taunts.slice(0, 2).map((e) => memberOf(e, '嘲讽')),
      ],
    });
  }

  // 6. ctx.combos 显式声明
  for (const cb of combos.slice(0, 3)) {
    const members = [];
    for (const id of [cb.a, cb.b, cb.c]) {
      if (!id) continue;
      const entry = f.list.find((e) => e.id === id);
      members.push(entry
        ? memberOf(entry, 'combo 组件')
        : { id, name: V5_CARDS[id]?.name || id, cost: Number(V5_CARDS[id]?.cost) || 0, role: 'combo 组件', count: f.counts.get(id) || 1 });
    }
    out.push({
      title: cb.title || '声明 Combo：指定组件联动',
      type: 'declared',
      strength: 3,
      description: cb.description || '卡组配置中显式声明的联动组合，凑齐组件时打出。',
      evidence: [`声明组件 ${members.length} 张`],
      members,
    });
  }

  // 7. 曲线峰值说明
  const peakIdx = f.curve.indexOf(Math.max(...f.curve));
  if (f.total >= 6 && f.curve[peakIdx] >= 4) {
    const avgCost = f.curve.reduce((a, n, i) => a + n * i, 0) / f.total;
    out.push({
      title: `曲线峰值：${peakIdx} 费密集（${f.curve[peakIdx]} 张）`,
      type: 'curve',
      strength: 2,
      description: `卡组在 ${peakIdx} 费档位最集中，对局节奏围绕该费用段展开；留意该档位手牌的上手率与上下限衔接。`,
      evidence: [`${peakIdx} 费 ${f.curve[peakIdx]} 张`, `平均费用 ${avgCost.toFixed(1)}`],
      members: [],
    });
  }

  out.sort((a, b) => b.strength - a.strength);
  return out.slice(0, 6);
}

// ---------------------------------------------------------------------------
// 相似环境牌组（与 DECK_DB 同职业按卡表重叠度取前 3）
// ---------------------------------------------------------------------------

function similarMetaDecks(heroId, cards) {
  const own = new Set(normalize(cards).counts.keys());
  const pool = (DECK_DB || []).filter((d) => d.heroId === heroId && HS_HERO_IDS.includes(d.heroId));
  const scored = pool.map((d) => {
    const theirs = new Set(d.cards || []);
    const inter = [...own].filter((x) => theirs.has(x)).length;
    const union = new Set([...own, ...theirs]).size;
    const similarity = union > 0 ? inter / union : 0;
    return { deck: d, similarity };
  }).sort((a, b) => b.similarity - a.similarity);

  const hint = (arch) => {
    switch (arch) {
      case 'aggro': return '同类快攻：比前期节奏与抢血速度，注意留低费解场。';
      case 'control': return '同类控制：拼后期资源厚度与解牌质量，注意拖疲劳。';
      case 'midrange': return '同类中速：看场面交换与中期返场，曲线尽量平滑。';
      default: return '环境主流构筑，可参考其曲线与核心牌配置。';
    }
  };

  return scored.slice(0, 3).map(({ deck, similarity }) => ({
    id: deck.id,
    name: deck.name,
    archetype: deck.archetype || 'midrange',
    source: deck.source || 'env',
    similarity: Number(similarity.toFixed(3)),
    winHint: hint(deck.archetype),
  }));
}

// ---------------------------------------------------------------------------
// 主控入口：deepAnalyzeDeck
// ---------------------------------------------------------------------------

/**
 * 深度分析卡组。
 * @param {string} heroId 英雄/职业 id
 * @param {Array<string|{cardId:string, upgraded:boolean}>} cards 卡组
 * @param {object} ctx 可选 { cardRating, curve, types, avgCost, archetype, combos, envDecks, simulation }
 */
export function deepAnalyzeDeck(heroId, cards, ctx = {}) {
  const c = ctx || {};
  const f = extract(cards);
  const combos = Array.isArray(c.combos) ? c.combos : [];

  const winConditions = detectWinConditions(heroId, cards, c);
  const fatalFlaws = detectFatalFlaws(heroId, cards, c);
  const randomness = analyzeRandomness(cards);
  const mulligan = buildMulliganGuide(heroId, cards, c);
  const similarMetaDecksList = similarMetaDecks(heroId, cards);
  const combosDetected = detectCombos(heroId, cards, c);
  const recommendations = recommendReplacements(heroId, cards, fatalFlaws, f);
  const archetypeRobustness = analyzeArchetypeRobustness(heroId, cards);
  const profile = analyzeDeckProfile(heroId, cards);

  // 输入归一化记录：请求张数 / 有效张数 / 无效 id / 合法性告警
  const norm = normalizeCards(cards);
  const duplicatedLegendary = [];
  for (const [id, n] of norm.counts) {
    const cc = V5_CARDS[id];
    if (cc && cc.rarity === 'legendary' && n > 1) duplicatedLegendary.push({ id, name: cc.name, copies: n });
  }
  const normalization = {
    requestedCount: Array.isArray(cards) ? cards.length : 0,
    validCount: norm.total,
    invalidIds: norm.invalidIds,
    duplicatedLegendary,
    warnings: norm.warnings,
  };

  // 胜率粗评（可用 ctx.simulation 调参；ctx.skipWinrate=true 时跳过引擎对局，返回空安全结构）
  let winrateEstimate;
  if (c.skipWinrate) {
    winrateEstimate = {
      games: 0, wins: 0, draws: 0, losses: 0, rate: null,
      opponents: [], confidence: { lo: null, hi: null, method: '已跳过对局估算' },
      sampleNote: '本次分析按配置跳过了引擎自对弈胜率估算。', elapsedMs: 0, warnings: norm.warnings,
    };
  } else {
    winrateEstimate = estimateDeckWinrate(heroId, cards, c.simulation || {});
  }

  // 关键牌整理：按角色挑出代表牌
  const keyCards = [];
  const pushRole = (ids, role, why) => {
    for (const id of ids.slice(0, 3)) {
      const entry = f.list.find((e) => e.id === id);
      if (!entry) continue;
      keyCards.push({
        id,
        name: entry.card.name,
        cost: Number(entry.card.cost) || 0,
        count: f.counts.get(id) || 1,
        rating: ratingOf(c, id, entry.upgraded),
        role,
        why,
      });
    }
  };
  pushRole(f.burnCards.map((b) => b.id), '核心输出', '直伤/打脸伤害的主要来源，负责压血线与斩杀。');
  const aoeRemoval = f.list.filter((e) => fxOf(e.card).some((x) => AOE_TARGETS.has(x.t) || REMOVAL_TARGETS.has(x.t))).map((e) => e.id);
  pushRole(aoeRemoval, '清场/解场', '处理对面场面，提供返场与防守能力。');
  const drawIds = f.list.filter((e) => fxOf(e.card).some((x) => x.op === 'draw')).map((e) => e.id);
  pushRole(drawIds, '过牌', '补充手牌，维持长对局的资源续航。');
  const comboIds = new Set();
  for (const cb of combos) { if (cb.a) comboIds.add(cb.a); if (cb.b) comboIds.add(cb.b); }
  pushRole([...comboIds], '关键 combo', '与其他牌形成联动，凑齐后打出爆发或返场。');
  pushRole(f.randomCards.slice(0, 3).map((r) => r.id), '随机发动机', '提供高上限发现/随机效果，按场面补牌。');
  const weaponIds = f.list.filter((e) => e.card.type === 'weapon').map((e) => e.id);
  pushRole(weaponIds, '武器', '持续提供脸伤输出，配合随从解场走脸。');

  // 去重（同一张牌只保留第一个角色）
  const seen = new Set();
  const keyCardsDedup = keyCards.filter((k) => {
    if (seen.has(k.id)) return false;
    seen.add(k.id); return true;
  }).slice(0, 10);

  // 打法总纲
  const mainWin = winConditions[0];
  const mainFlaw = fatalFlaws[0];
  const early = f.curve[0] + f.curve[1] + f.curve[2];
  let gamePlan;
  if (f.total === 0) {
    gamePlan = '当前卡组为空，暂无打法；补充卡牌后再分析起手、中期与收尾路线。';
  } else {
    const planStart = early >= 6
      ? '起手留低费站场与解场，稳住前四回合场面'
      : '起手优先找 2~4 费核心牌，尽量保证前期不空过';
    const planMid = mainWin.type === 'control' || mainWin.type === 'value'
      ? '中期靠清场、回血与过牌消耗对手，逐步拉开资源差'
      : mainWin.type === 'burn' || mainWin.type === 'tempo' || mainWin.type === 'weapon'
        ? '中期用随从压场、武器/直伤持续走脸，把血量逼进斩杀区间'
        : '中期按 Combo 组件凑齐节奏，保持场面与手牌优势';
    const planEnd = mainWin.type === 'burn' || mainWin.type === 'combo'
      ? '收尾留好直伤/Combo 一波斩杀，避免提前交掉核心伤害'
      : '收尾靠站场压制或资源差磨死对手，留意对面反场与斩杀';
    gamePlan = `${planStart}；${planMid}；${planEnd}。`;
    if (mainFlaw) {
      gamePlan += ` 需重点规避：${mainFlaw.title}——${mainFlaw.advice}`;
    }
  }

  // 总结
  const summary = f.total === 0
    ? '卡组为空，尚无制胜点与缺陷结论，补牌后再评估。'
    : `${mainWin.title}。${mainFlaw ? `最大隐患：${mainFlaw.title}。` : ''}${randomness.variance === '低' ? '随机性低，胜负靠稳定构筑与节奏。' : `随机性${randomness.variance}，${randomness.assessment}`}`;

  // 可执行建议（取缺陷 advice，最多 5 条）
  const suggestions = fatalFlaws.slice(0, 5).map((fl) => fl.advice);
  if (suggestions.length === 0) {
    suggestions.push('保持当前曲线与功能配比，可根据对手环境微调低费解场与过牌。');
  }

  return {
    winConditions,
    fatalFlaws,
    randomness,
    combos: combosDetected,
    recommendations,
    archetypeRobustness,
    winrateEstimate,
    normalization,
    keyCards: keyCardsDedup,
    mulligan,
    similarMetaDecks: similarMetaDecksList,
    profile,
    gamePlan,
    summary,
    suggestions: suggestions.slice(0, 5),
  };
}

export default deepAnalyzeDeck;
