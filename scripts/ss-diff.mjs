// KAMIDAI · SoloStone oracle × 本地引擎 逐卡一致性比对（第二阶段）
// 读取 data/solostone-effects.json（ss-extract.mjs 产出）与 src/v5/hs-full-data.js，
// 五类归类：一致 / 语义偏差 / 本地缺失 / 本地多余 / SoloStone 未实现(ssStub)。
// 产出：docs/solostone-parity.json、docs/solostone-parity.md、docs/solostone-parity-gaps.json
// 用法：node scripts/ss-diff.mjs
// 口径见 docs/solostone-parity.md「统计口径与局限」。只读，不改动 src/v5/*。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EFFECTS_JSON = path.join(ROOT, 'data', 'solostone-effects.json');
const OUT_JSON = path.join(ROOT, 'docs', 'solostone-parity.json');
const OUT_MD = path.join(ROOT, 'docs', 'solostone-parity.md');
const GAPS_JSON = path.join(ROOT, 'docs', 'solostone-parity-gaps.json');

// ---------- SoloStone task class → 本地 op 映射 ----------
// 值为 null 表示条件/旗帜/脚手架，不计实质效果；undefined(未在表中) 计入未知委托。
const SS_TASK_TO_OP = {
  // 伤害
  DamageTask: 'damage',
  DamageNumberTask: 'damage',
  DamageRandomTargets: 'damage',
  DamageWeaponTask: 'destroyWeapon',
  // 治疗
  HealTask: 'heal',
  HealFullTask: 'heal',
  HealNumberTask: 'heal',
  // 护甲
  ArmorTask: 'armor',
  // 抽牌
  DrawTask: 'draw',
  DrawOpTask: 'oppDraw',
  DrawMinionTask: 'draw',
  DrawStackTask: 'draw',
  DrawNumberTask: 'draw',
  DrawFromDeck: 'draw',
  // 召唤
  SummonTask: 'summon',
  SummonOpTask: 'summon',
  SummonCopyTask: 'summonCopy',
  SummonStackTask: 'summon',
  SummonNumberTask: 'summon',
  SummonCompanionTask: 'summon',
  SummonJadeGolem: 'summon',
  SummonRandomMinion: 'summon',
  SummonRandomMinionNumberTag: 'summon',
  SummonFriendlyDeathrattles: 'summon',
  RecruitTask: 'recruit',
  AdaptTask: 'summon',
  RandomMinionTask: 'summon',
  RandomMinionNumberTask: 'summon',
  // 入手牌/牌库（区域细化见 resolveOp）
  AddCardTo: 'addToHand',
  AddLackeyTask: 'addToHand',
  RandomEntourageTask: 'addToHand',
  RandomCardTask: 'addToHand',
  RandomCardCopyToHandFrom: 'addToHand',
  GetRandomEntourageCardToHand: 'addToHand',
  PlaceSecretFromDeck: 'addToHand',
  // 消灭
  DestroyTask: 'destroy',
  MoveToGraveYard: 'destroy',
  DestroyRandomTargets: 'destroy',
  RemoveFromDeck: 'destroy',
  // 变形
  TransformTask: 'transform',
  TransformMinionTask: 'transform',
  TransformCopyTask: 'transform',
  ChangeEntityTask: 'transform',
  ReplaceTask: 'transform',
  // 增益/附魔
  BuffTask: 'buff',
  AddEnchantmentTask: 'buff',
  ApplyEffectTask: 'buff',
  AddStackTo: 'buff',
  RitualTask: 'buff',
  MagneticTask: 'buff',
  AdaptiveEffect: 'buff',
  BuffRandomMinion: 'buff',
  EnrageEffect: 'buff',
  AddAuraEffect: 'buff',
  MultiAura: 'buff',
  SwitchingAura: 'buff',
  SummoningPortalAura: 'buff',
  AdjacentAura: 'buff',
  AdaptiveCostEffect: 'reduceCost',
  // 沉默
  SilenceTask: 'silence',
  // 回手
  ReturnHandTask: 'bounce',
  // 控制
  ControlTask: 'takeControl',
  // 武器
  WeaponTask: 'equip',
  ReplaceWeaponTask: 'equip',
  // 攻击
  AttackTask: 'forceAttack',
  ChangeAttackingTargetTask: 'forceAttack',
  // 法力
  ManaCrystalEmptyTask: 'manaMax',
  TempManaTask: 'manaMax',
  ManaCrystalFullTask: 'manaMax',
  ManaCrystalSetTask: 'manaMax',
  SpendAllManaTask: 'manaMax',
  // 弃牌
  DiscardTask: 'discard',
  RemoveFromHand: 'discard',
  DiscardRandomCard: 'discard',
  // 揭示
  RevealTask: 'reveal',
  RevealStackTask: 'reveal',
  RevealStealthTask: 'reveal',
  // 复制
  CopyTask: 'copyCard',
  CopyCthun: 'copyCard',
  // 发现
  DiscoverTask: 'discover',
  DiscoverThenContinueTask: 'discover',
  DiscoverWithDarkGiftThenContinueTask: 'darkGift',
  DrawOneFromEachCategory: 'discover',
  PotionGenerating: 'discover',
  // 亡语/触发
  QuestProgressTask: 'triggerDeathrattle',
  ActivateDeathrattleTask: 'triggerDeathrattle',
  PickDeathrattles: 'triggerDeathrattle',
  // 属性互换
  SwapAttackHealthTask: 'swapStats',
  // 随机法术
  CastRandomSpellTask: 'castRandomSpell',
  // 额外行动
  ExtraTurnEffectTask: 'extraAttack',
  ExtraAttacksThisTurn: 'extraAttack',
  // 替换英雄/英雄技能
  ReplaceHeroTask: 'replaceHero',
  ReplaceHeroPower: 'heroPower',
  // 复活
  ResurrectTask: 'resurrect',
  SummonRandomMinionThatDied: 'resurrect',
  SummonAllFriendlyDiedThisTurn: 'resurrect',
  // 关键词授予
  DivineShield: 'addKw',
  Taunt: 'addKw',
  Charge: 'addKw',
  WindFury: 'addKw',
  LifeSteal: 'addKw',
  Freeze: 'freeze',
  // 洗入牌库
  MoveToDeck: 'shuffleDeck',
  // ---- 脚手架/条件/旗帜/内部状态（不计实质效果）----
  ConditionTask: null,
  FlagTask: null,
  IncludeTask: null,
  IncludeAdjacentTask: null,
  FilterStackTask: null,
  RandomTask: null,
  CountTask: null,
  GetGameTagTask: null,
  SetGameTagTask: null,
  SetGameTagNumberTask: null,
  SetControllerGameTagTask: null,
  GetGameTagControllerTask: null,
  GetGameTagGameTask: null,
  FuncNumberTask: null,
  FuncPlayablesTask: null,
  MathNumberIndexTask: null,
  MathMultiplyTask: null,
  MathRandTask: null,
  MathAddTask: null,
  MathSubstractionTask: null,
  NumberConditionTask: null,
  GetEventNumberTask: null,
  SetEventNumberTask: null,
  SelectEntityThenContinueTask: null,
  DecisionBattlecryTask: null,
  DecisionSpellTask: null,
  PlayTask: null,
  CustomTask: null,
  Enchant: null,
  Conditional: null,
  ChanceTask: null,
  RecursiveTask: null,
  MoveToSetaside: null,
  ProgressSpellStoneUpdate: null,
  ProgressSpellStoneUpdateUsingEventNumber: null,
  EnqueuePendingTask: null,
  ClearStackTask: null,
  DormantDefinition: null,
  RemoveEnchantmentTask: null,
  ExtraHeroPowerUseAura: null,
  Scheme: null,
  MultiTrigger: null,
  SecretWithHandSpace: null,
  Repeat: null,
  EnqueueTask: null,
  EnqueueNumberTask: null,
};

// 语义等价族：族内 op 在比对时视为同类（标签仍原样保留在清单中）
const OP_EQUIV = {
  summon: ['summon', 'resurrect', 'recruit'],
};
const CANON = {};
for (const [fam, ops] of Object.entries(OP_EQUIV)) for (const op of ops) CANON[op] = fam;
const canonOp = (op) => CANON[op] || op;

// EntityType/Zone → 本地目标类别
const SS_TARGET_CAT = {
  SOURCE: 'self',
  SELF: 'self',
  TARGET: null,
  FRIENDLY_MINIONS: 'friendly',
  FRIENDLY: 'friendly',
  ENEMY_MINIONS: 'enemy',
  ENEMY: 'enemy',
  MINIONS: 'minion',
  ALL_MINIONS: 'minion',
  HERO: 'hero',
  ENEMY_HERO: 'hero',
  FRIENDLY_HERO: 'hero',
  ALL: 'all',
  OP_MINIONS: 'enemy',
  OP_HERO: 'hero',
  DECK: 'deck',
  OP_DECK: 'enemyDeck',
  HAND: 'hand',
};

// SetGameTagTask 中可视为关键词授予的 GameTag
const KEYWORD_TAGS = new Set([
  'DIVINE_SHIELD', 'TAUNT', 'CHARGE', 'WINDFURY', 'POISONOUS', 'VENOMOUS', 'LIFESTEAL',
  'STEALTH', 'REBORN', 'RUSH', 'SPELLPOWER', 'IMMUNE', 'FROZEN', 'DEATHRATTLE', 'TIER',
  'SPLASH', 'CLEAVE', 'ELUSIVE', 'TRADEABLE', 'COLOSSAL', 'DORMANT', 'OMEN', 'FRENZY',
  'QUICKDRAW', 'OUTCAST', 'COMBO', 'OVERLOAD', 'SECRET', 'QUEST', 'BATTLECRY',
]);

// 解析单个任务 → 本地 op；null = 脚手架/条件；undefined = 未映射（计入未知）
function resolveOp(t) {
  if (t.cls === 'SetGameTagTask') {
    const gt = (t.args || []).find((a) => a.startsWith('GameTag.'));
    if (gt) {
      const tag = gt.split('.')[1];
      if (tag === 'EXHAUSTED') return 'resetPower';
      if (KEYWORD_TAGS.has(tag)) return 'addKw';
    }
    return null;
  }
  if (t.cls === 'AddCardTo') {
    const target = t.target || '';
    if (/OP_DECK/.test(target)) return 'shuffleEnemyDeck';
    if (/DECK/.test(target)) return 'shuffleDeck';
    return 'addToHand';
  }
  if (t.cls === 'CopyTask') {
    const zone = (t.args || []).find((a) => a.startsWith('Zone.')) || '';
    if (/DECK/.test(zone)) return 'shuffleDeck';
    return 'copyCard';
  }
  if (t.cls === 'AddStackTo') {
    const target = t.target || '';
    if (/HAND/.test(target)) return 'addToHand';
    return 'buff';
  }
  if (Object.prototype.hasOwnProperty.call(SS_TASK_TO_OP, t.cls)) return SS_TASK_TO_OP[t.cls];
  return undefined;
}

function localTargetCat(t) {
  if (!t) return null;
  if (t.includes('Minion')) return 'minion';
  if (t.includes('Hero')) return 'hero';
  if (t === 'self') return 'self';
  if (t === 'enemy') return 'enemy';
  if (t === 'friendly') return 'friendly';
  if (t === 'all') return 'all';
  if (t.includes('Enemy')) return 'enemy';
  if (t.includes('Friendly')) return 'friendly';
  if (t.includes('Deck')) return 'deck';
  return null;
}

function ssTargetCat(target) {
  if (!target) return null;
  const enumName = target.split('.')[1] || target;
  return SS_TARGET_CAT[enumName] ?? null;
}

// 本地 trigger 字段 → 标准时机类
function normLocalTrigger(trig) {
  switch (trig) {
    case 'battlecry': return 'battlecry';
    case 'spell': return 'spell';
    case 'deathrattle': return 'deathrattle';
    case 'aura': return 'aura';
    case 'secret': return 'secret';
    case 'quest': return 'quest';
    default: return 'trigger';
  }
}

// SS kind → 标准时机类
function normSsKind(kind) {
  switch (kind) {
    case 'battlecry': return 'battlecry';
    case 'spell-script': return 'spell';
    case 'deathrattle': return 'deathrattle';
    case 'aura': return 'aura';
    case 'trigger': return 'trigger';
    case 'secret': return 'secret';
    case 'quest': return 'quest';
    case 'weapon': return 'weapon';
    case 'hero-power': return 'hero-power';
    case 'enchantment': return 'enchantment';
    case 'keyword-only': return 'keyword';
    default: return 'none';
  }
}

function familyOf(ss, entry) {
  switch (ss.kind) {
    case 'deathrattle': return '亡语';
    case 'aura': return '光环';
    case 'trigger': return '触发';
    case 'secret': return '奥秘';
    case 'quest': return '任务';
    case 'weapon': return '武器';
    case 'hero-power': return '英雄技能';
    case 'enchantment': return '附魔';
    case 'keyword-only': return '关键词';
    case 'spell-script': return entry?.type === 'location' ? '地标' : '法术';
    case 'battlecry': return '战吼';
    default:
      if (entry?.type === 'minion') return '战吼';
      if (entry?.type === 'spell') return '法术';
      if (entry?.type === 'location') return '地标';
      return '其他';
  }
}

const uniq = (arr) => [...new Set(arr)];

async function main() {
  const effects = JSON.parse(fs.readFileSync(EFFECTS_JSON, 'utf8'));
  const localMod = await import('../src/v5/hs-full-data.js');
  const local = localMod.default ?? localMod;

  const fullByHsId = new Map();
  const tokenByHsId = new Map();
  for (const e of Object.values(local.HS_FULL || {})) if (e.hsId) fullByHsId.set(e.hsId.toUpperCase(), e);
  for (const e of Object.values(local.HS_TOKENS || {})) if (e.hsId) tokenByHsId.set(e.hsId.toUpperCase(), e);

  const buckets = { consistent: [], divergent: [], ssMissing: [], localExtra: [], ssStub: [] };
  const unknownCls = new Map();

  for (const ss of effects.cards) {
    if (!ss.hsKey) continue; // 未命中本地的卡不进五类，分布见 meta
    const entry = fullByHsId.get(ss.ssId.toUpperCase()) || tokenByHsId.get(ss.ssId.toUpperCase()) || null;
    if (!entry) continue;

    const localFx = entry.effects || [];
    const localOps = uniq(localFx.map((x) => x.op).filter((op) => op && op !== 'noop'));
    const localEmpty = localOps.length === 0;

    const ssOps = [];
    const ssUnknown = [];
    for (const t of ss.tasks) {
      const op = resolveOp(t);
      if (op === undefined) {
        ssUnknown.push(t.cls);
        unknownCls.set(t.cls, (unknownCls.get(t.cls) || 0) + 1);
      } else if (op) {
        ssOps.push(op);
      }
    }
    const ssOpSet = uniq(ssOps);
    const ssCanon = uniq(ssOpSet.map(canonOp));
    const localCanon = uniq(localOps.map(canonOp));
    const ssSubstantive = ssOpSet.length > 0;
    const hasUnknown = ssUnknown.length > 0;
    const family = familyOf(ss, entry);

    const base = {
      ssId: ss.ssId,
      hsKey: ss.hsKey,
      name: ss.name || entry.name,
      ssKind: ss.kind,
      family,
      hsPool: ss.hsPool,
      ssTasks: ss.tasks.map((t) => t.cls),
      ssOps: ssOpSet,
      localOps,
    };

    // ---- 五类判定 ----
    // 1) SS 未实现（stub）且本地有自研效果 → ssStub，不计入一致率分母
    if (ss.ssStub && !localEmpty) {
      buckets.ssStub.push({
        ...base,
        reason: 'SoloStone 未实现（空 CardDef/空 Power/InfoCardId 壳/TODO），本地为自研效果',
        ssStubReason: ss.ssStubReason,
        ssUnknown: uniq(ssUnknown),
      });
      continue;
    }
    // 2) 两侧都无实质效果 → 一致（空壳/关键词一致）
    if (!ssSubstantive && localEmpty) {
      buckets.consistent.push({ ...base, reason: '两侧均无实质效果（关键词/空壳一致）' });
      continue;
    }
    // 3) SS 有实质效果，本地为空 → 本地缺失
    if (ssSubstantive && localEmpty) {
      buckets.ssMissing.push({
        ...base,
        reason: 'SoloStone 有实质效果任务，本地 effects 为空/仅 noop 占位',
        ssUnknown: uniq(ssUnknown),
      });
      continue;
    }
    // 4) SS 未实现但本地也为空（已在 2 处理）；此处 ssStub && localEmpty 不会到达
    if (ss.ssStub) {
      buckets.consistent.push({ ...base, reason: 'SS 未实现且本地亦无效果' });
      continue;
    }

    // 5) 两侧都有实质效果 → op 集合 + 数值/目标/触发比对
    const missingInLocal = ssOpSet.filter((op) => !localCanon.includes(canonOp(op)));
    const extraInLocal = localOps.filter((op) => !ssCanon.includes(canonOp(op)));

    const diff = {};
    if (missingInLocal.length) diff.missingInLocal = missingInLocal;
    if (extraInLocal.length) diff.extraInLocal = extraInLocal;
    if (hasUnknown) diff.unknownSsTasks = uniq(ssUnknown);

    // 数值比对：ss n 为首个数字参数；0/缺参视为动态或缺省，不做强判
    const ssNumByOp = {};
    for (const t of ss.tasks) {
      const op = resolveOp(t);
      if (op && t.n != null && t.n !== 0 && ssNumByOp[op] == null) ssNumByOp[op] = t.n;
    }
    const localNumByOp = {};
    for (const fx of localFx) {
      if (fx.v != null && localNumByOp[fx.op] == null) localNumByOp[fx.op] = fx.v;
    }
    const valueDiffs = [];
    for (const op of Object.keys(ssNumByOp)) {
      if (localNumByOp[op] != null && ssNumByOp[op] !== localNumByOp[op]) {
        valueDiffs.push({ op, ss: ssNumByOp[op], local: localNumByOp[op] });
      }
    }
    if (valueDiffs.length) diff.value = valueDiffs;

    // 目标比对（粗类别）
    const targetDiffs = [];
    for (const t of ss.tasks) {
      const op = resolveOp(t);
      if (!op) continue;
      const ssCat = ssTargetCat(t.target);
      const localEntry = localFx.find((x) => x.op === op);
      const localCat = localEntry ? localTargetCat(localEntry.t) : null;
      if (ssCat && localCat && ssCat !== localCat) targetDiffs.push({ op, ss: t.target, local: localEntry.t });
    }
    if (targetDiffs.length) diff.target = targetDiffs;

    // 触发时机比对（标准类归一后）
    const localTrig = uniq(localFx.map((x) => x.trigger).filter(Boolean)).map(normLocalTrigger);
    const ssTrig = normSsKind(ss.kind);
    const STANDARD = new Set(['battlecry', 'spell', 'deathrattle', 'aura', 'secret', 'quest', 'trigger', 'weapon', 'hero-power']);
    const triggerDiffs = [];
    if (STANDARD.has(ssTrig) && localTrig.length && localTrig.every((l) => STANDARD.has(l))) {
      for (const l of localTrig) if (l !== ssTrig) triggerDiffs.push({ ss: ssTrig, local: l });
    }
    if (triggerDiffs.length) diff.trigger = triggerDiffs;

    const identical = missingInLocal.length === 0 && extraInLocal.length === 0
      && !diff.value && !diff.target && !diff.trigger && !hasUnknown;

    if (identical) {
      buckets.consistent.push({ ...base, reason: 'op 类别/数值/目标/触发时机对得上' });
    } else if (missingInLocal.length === 0 && extraInLocal.length > 0 && !diff.value && !diff.target && !diff.trigger) {
      buckets.localExtra.push({ ...base, diff, reason: 'SoloStone 已实现的效果本地都覆盖，本地多出额外 op' });
    } else {
      buckets.divergent.push({ ...base, diff, reason: '两侧都有效果，但 op 覆盖/数值/目标/触发存在差异（含未映射委托待核对）' });
    }
  }

  // ---------- 缺口排行 ----------
  const freq = (arr, keyFn) => {
    const m = new Map();
    for (const c of arr) for (const k of keyFn(c)) m.set(k, (m.get(k) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const ssMissingTaskFreq = freq(buckets.ssMissing, (c) => c.ssTasks.filter((cls) => SS_TASK_TO_OP[cls]));
  const missingOpFreq = freq([...buckets.divergent, ...buckets.ssMissing], (c) => c.diff?.missingInLocal || []);
  const extraOpFreq = freq([...buckets.divergent, ...buckets.localExtra], (c) => c.diff?.extraInLocal || c.localOps);
  const top = (rows, n) => rows.slice(0, n).map(([op, count]) => ({ op, count }));

  const implementedBuckets = ['consistent', 'divergent', 'ssMissing', 'localExtra'];
  const total = implementedBuckets.reduce((s, k) => s + buckets[k].length, 0);
  const consistentRate = total ? +(buckets.consistent.length / total).toFixed(4) : 0;

  // ---------- 效果族分组 ----------
  const families = {};
  for (const [bk, arr] of Object.entries(buckets)) {
    for (const c of arr) {
      families[c.family] = families[c.family] || { consistent: 0, divergent: 0, ssMissing: 0, localExtra: 0, ssStub: 0 };
      families[c.family][bk]++;
    }
  }

  const out = {
    meta: {
      schema: 'kamidai-solostone-parity/v2',
      generatedAt: new Date().toISOString(),
      sourceEffects: 'data/solostone-effects.json',
      localData: 'src/v5/hs-full-data.js',
      ssTotal: effects.meta.totalCards,
      localMatched: total + buckets.ssStub.length,
      counts: {
        total,
        consistent: buckets.consistent.length,
        divergent: buckets.divergent.length,
        ssMissing: buckets.ssMissing.length,
        localExtra: buckets.localExtra.length,
        ssStub: buckets.ssStub.length,
        consistentRate,
      },
      denominator: '一致率分母 = 一致 + 语义偏差 + 本地缺失 + 本地多余（仅 SoloStone 已实现且命中本地的卡）；ssStub（SS 未实现）单列，不计入分母。',
      method: [
        '仅比对命中本地（HS_FULL 优先，其次 HS_TOKENS）的卡；未命中卡不进五类。',
        'SoloStone task class 经 SS_TASK_TO_OP 映射为本地 op；映射为 null 的条件/旗帜/脚手架不计入实质效果。',
        '一致：两侧实质 op 集合（按语义等价族归一）相同，且可提取的数值/目标/触发无冲突。',
        '语义偏差：两侧都有实质效果，但 op 覆盖、数值、目标类别或触发时机有差异（diff 字段列出差异项）。',
        '本地缺失：SoloStone 有实质任务，本地 effects 为空或仅 noop。',
        '本地多余：SoloStone 已实现的效果本地均覆盖，本地多出额外 op。',
        'ssStub：SoloStone 未实现（空 CardDef/空 Power/InfoCardId 壳/TODO），本地为自研效果；不计入一致率分母。',
        '语义等价族：summon ≈ resurrect ≈ recruit；族内视为同类，标签原样保留。',
      ],
      limitations: [
        '第二阶段为可核对的粗粒度比对：op 类别对齐即视为主效果匹配，不做牌内分支/条件谓词逐条等价证明。',
        '数值比对取每侧首个同 op 参数；ss 参数为 0/缺省或动态计数（CountTask/FuncNumberTask 等脚手架已排除）不做强判。',
        '目标类别为粗映射（minion/hero/self/friendly/enemy/all/deck/hand），TARGET 等上下文目标不做强判。',
        'ComplexTask 包装成员与 SpecificTask/CustomTask 委托逻辑未展开，未映射者计入 unknownSsTasks，保守归入偏差待核对。',
      ],
    },
    mapping: { ssTaskToOp: SS_TASK_TO_OP, opEquiv: OP_EQUIV, note: 'null = 条件/旗帜/脚手架；未列出的 task class 计入 unknownSsTasks。' },
    counts: {
      total,
      consistent: buckets.consistent.length,
      divergent: buckets.divergent.length,
      ssMissing: buckets.ssMissing.length,
      localExtra: buckets.localExtra.length,
      ssStub: buckets.ssStub.length,
      consistentRate,
    },
    families,
    topGaps: {
      ssMissingTaskClasses: top(ssMissingTaskFreq, 30),
      missingInLocalOps: top(missingOpFreq, 20),
      localExtraOps: top(extraOpFreq, 20),
      unknownTaskClasses: top([...unknownCls.entries()].sort((a, b) => b[1] - a[1]), 30),
    },
    cards: buckets,
  };

  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(out));

  // ---------- 真实缺口清单（移植用） ----------
  const pick = (arr) => arr.map((c) => ({
    ssId: c.ssId, hsKey: c.hsKey, name: c.name, ssKind: c.ssKind, family: c.family,
    ssTasks: c.ssTasks, ssOps: c.ssOps, localOps: c.localOps,
    diff: c.diff, reason: c.reason,
  }));
  const gaps = {
    meta: {
      generatedAt: out.meta.generatedAt,
      counts: out.counts,
      consistentRate,
      denominator: out.meta.denominator,
      note: 'ssMissing=SS 有效果本地缺；divergent=两侧都有但不一致；localExtra=本地多出；ssStub=SS 未实现本地自研。',
    },
    families,
    ssMissing: pick(buckets.ssMissing),
    divergent: pick(buckets.divergent),
    localExtra: pick(buckets.localExtra),
    ssStub: buckets.ssStub.map((c) => ({
      ssId: c.ssId, hsKey: c.hsKey, name: c.name, ssKind: c.ssKind, family: c.family,
      localOps: c.localOps, ssStubReason: c.ssStubReason, reason: c.reason,
    })),
    topTaskClasses: out.topGaps.ssMissingTaskClasses,
    topMissingLocalOps: out.topGaps.missingInLocalOps,
    topExtraLocalOps: out.topGaps.localExtraOps,
    unknownTaskClasses: out.topGaps.unknownTaskClasses,
  };
  fs.writeFileSync(GAPS_JSON, JSON.stringify(gaps));

  // ---------- Markdown ----------
  const pct = (n) => (total ? (100 * n / total).toFixed(1) : '0.0');
  const md = [];
  md.push('# SoloStone × 本地引擎 卡牌效果一致性比对（第二阶段）');
  md.push('');
  md.push(`- 生成时间：${out.meta.generatedAt}`);
  md.push(`- SoloStone 卡定义总数：${effects.meta.totalCards}（${effects.meta.sourceFiles} 个 .cs，递归 CardSets）`);
  md.push(`- 命中本地：HS_FULL ${effects.meta.localMatchedFull} / HS_TOKENS ${effects.meta.localMatchedTokens} / 未命中 ${effects.meta.localUnmatched}`);
  md.push(`- SS 已实现：${effects.meta.ssImplemented}；SS 未实现(stub)：${effects.meta.ssStub}`);
  md.push(`- 纳入一致率分母（SS 已实现且命中本地）：${total} 张`);
  md.push('');
  md.push('## 一、五类计数与一致率');
  md.push('');
  md.push('| 类别 | 数量 | 占已实现比对比例 |');
  md.push('| --- | ---: | ---: |');
  md.push(`| 一致（consistent） | ${buckets.consistent.length} | ${pct(buckets.consistent.length)}% |`);
  md.push(`| 语义偏差（divergent） | ${buckets.divergent.length} | ${pct(buckets.divergent.length)}% |`);
  md.push(`| 本地缺失（ssMissing） | ${buckets.ssMissing.length} | ${pct(buckets.ssMissing.length)}% |`);
  md.push(`| 本地多余（localExtra） | ${buckets.localExtra.length} | ${pct(buckets.localExtra.length)}% |`);
  md.push(`| SoloStone 未实现（ssStub，不计分母） | ${buckets.ssStub.length} | — |`);
  md.push(`| **一致率**（一致 / 已实现比对） | **${(consistentRate * 100).toFixed(1)}%** | 分母 ${total} |`);
  md.push('');

  md.push('## 二、按效果族分组');
  md.push('');
  md.push('| 效果族 | 一致 | 偏差 | 本地缺失 | 本地多余 | SS未实现 |');
  md.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const [fam, r] of Object.entries(families).sort((a, b) => (b[1].ssMissing + b[1].divergent) - (a[1].ssMissing + a[1].divergent))) {
    md.push(`| ${fam} | ${r.consistent} | ${r.divergent} | ${r.ssMissing} | ${r.localExtra} | ${r.ssStub} |`);
  }
  md.push('');

  md.push('## 三、Top 缺口榜（供下一阶段移植排优先级）');
  md.push('');
  md.push('### 3.1 本地缺失卡中 SoloStone task class 频次 Top 30');
  md.push('');
  md.push('| 任务类 | 出现卡数 |');
  md.push('| --- | ---: |');
  for (const g of out.topGaps.ssMissingTaskClasses) md.push(`| ${g.op} | ${g.count} |`);
  md.push('');
  md.push('### 3.2 本地缺失/偏差中缺的本地 op Top 20');
  md.push('');
  md.push('| 本地 op | 出现卡数 |');
  md.push('| --- | ---: |');
  for (const g of out.topGaps.missingInLocalOps) md.push(`| ${g.op} | ${g.count} |`);
  md.push('');
  md.push('### 3.3 本地多余/偏差中多出的本地 op Top 20');
  md.push('');
  md.push('| 本地 op | 出现卡数 |');
  md.push('| --- | ---: |');
  for (const g of out.topGaps.localExtraOps) md.push(`| ${g.op} | ${g.count} |`);
  md.push('');
  if (out.topGaps.unknownTaskClasses.length) {
    md.push('### 3.4 未映射的 SoloStone task/委托 Top 30');
    md.push('');
    md.push('| 任务类/委托 | 出现次数 |');
    md.push('| --- | ---: |');
    for (const g of out.topGaps.unknownTaskClasses) md.push(`| ${g.op} | ${g.count} |`);
    md.push('');
  }

  md.push('## 四、前 40 张差异样例');
  md.push('');
  md.push('> 顺序：语义偏差 → 本地缺失 → 本地多余 → SS 未实现；字段：ssId / 名称 / 族 / ssOps → localOps / 差异原因。');
  md.push('');
  md.push('| ssId | 名称 | 族 | SoloStone ops | 本地 ops | 差异 |');
  md.push('| --- | --- | --- | --- | --- | --- |');
  const sample = [...buckets.divergent, ...buckets.ssMissing, ...buckets.localExtra, ...buckets.ssStub].slice(0, 40);
  for (const c of sample) {
    const diffStr = c.diff
      ? Object.entries(c.diff).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('；')
      : c.reason;
    const cell = (s) => String(s ?? '').replace(/\|/g, '/').slice(0, 80);
    md.push(`| ${c.ssId} | ${cell(c.name)} | ${c.family} | ${cell(c.ssOps.join(','))} | ${cell(c.localOps.join(','))} | ${cell(diffStr)} |`);
  }
  md.push('');

  md.push('## 五、统计口径与方法');
  md.push('');
  for (const line of out.meta.method) md.push(`- ${line}`);
  md.push('');
  md.push('### 局限');
  md.push('');
  for (const line of out.meta.limitations) md.push(`- ${line}`);
  md.push('');
  md.push('### 未命中本地分布');
  md.push('');
  md.push(`- 命中 HS_FULL：${effects.meta.localMatchedFull}；命中 HS_TOKENS：${effects.meta.localMatchedTokens}；都未命中：${effects.meta.localUnmatched}`);
  md.push(`- 未命中分类：附魔(e 结尾) ${effects.meta.unmatchedBreakdown.enchantmentEndingE} / 衍生物(t 结尾) ${effects.meta.unmatchedBreakdown.tokenEndingT} / 其他 ${effects.meta.unmatchedBreakdown.other}`);
  md.push('');
  md.push('## 六、产物');
  md.push('');
  md.push('- `data/solostone-effects.json`：SoloStone 全量卡效果规格（含 ssImplemented/ssStub）');
  md.push('- `docs/solostone-parity.json`：五类逐卡清单、计数、映射表、效果族与缺口排行');
  md.push('- `docs/solostone-parity-gaps.json`：移植用真实缺口清单（ssMissing/divergent/localExtra/ssStub 分组 + Top 榜）');
  md.push('- `scripts/ss-extract.mjs` / `scripts/ss-diff.mjs`：可重复运行：`node scripts/ss-extract.mjs && node scripts/ss-diff.mjs`');
  md.push('');

  fs.writeFileSync(OUT_MD, md.join('\n'));

  // ---------- 控制台 ----------
  console.log(`[ss-diff] 已实现比对: ${total} | 一致: ${buckets.consistent.length} | 偏差: ${buckets.divergent.length} | 本地缺失: ${buckets.ssMissing.length} | 本地多余: ${buckets.localExtra.length} | SS未实现: ${buckets.ssStub.length}`);
  console.log(`[ss-diff] 一致率: ${(consistentRate * 100).toFixed(1)}%（分母 ${total}，ssStub 不计入）`);
  console.log(`[ss-diff] 本地缺失 Top task class: ${out.topGaps.ssMissingTaskClasses.slice(0, 10).map((g) => `${g.op}(${g.count})`).join(', ')}`);
  console.log(`[ss-diff] 输出: docs/solostone-parity.json, docs/solostone-parity.md, docs/solostone-parity-gaps.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
