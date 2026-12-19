// KAMIDAI v68 · SoloStone ↔ 本地引擎 跨引擎行为对齐（parity）基线 + 覆盖率
//
// 以 SoloStone 内嵌 SabberStoneCore（真实炉石规则）为唯一权威：同一初始沙箱、同一张牌，
// 两侧各执行一次出牌，对比沙箱状态差异（血量/护甲/法力/手牌与牌库增量/奥秘/武器/场面）。
//
// 用法：
//   node scripts/v68-soloparity.mjs                 # 全量（有缓存且 hash 一致则复用 SS 侧）
//   node scripts/v68-soloparity.mjs --limit 120     # 限制场景总数（冒烟）
//   node scripts/v68-soloparity.mjs --no-cache      # 忽略缓存，强制重算 SS 侧
//
// 产物：
//   training/v68-solostone-parity.json          每张卡 pass/fail + 首个差异点 + 失败分类
//   training/v68-fail-buckets.json              未通过卡按分类/效果族分桶（供逐卡修复）
//   docs/solostone-parity-behavior.json         机器可读 summary + coverage + scenarios
//   docs/solostone-parity-behavior.md           方法 / 数量 / 一致率 / 覆盖率 / 不一致清单
//
// 系统性问题修正（v6.6 收尾）：
//   1) C# 探针 JSON 输入只传 ProbeScenario 认识的字段（Disallow 多余字段会反序列化失败）；
//   2) 手牌/牌库初始数量两侧不同（SS 开局抽 3/4 张），比较 after-before 增量而不是绝对值；
//   3) pickAction 对 anyCharacter/anyMinion 类目标显式优先敌方（与 SS ResolveTarget 对齐）；
//   4) 两侧初始牌库都是 30 张白板（CS2_182 4/5 ↔ 本地 hs_core_cs2_182），英雄职业对齐（P1 法师 / P2 战士）；
//   5) 亡语场景只销毁本场景打出的那张牌（不再误杀模板白板）；本地用真实死亡结算触发亡语；
//   6) 随机牌（文本含“随机/50%/几率”）单列 stochastic，不计入确定性一致率分母。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import HS_FULL_DATA from '../src/v5/hs-full-data.js';
import { HS_HERO_IDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import {
  createBattle, applyAction, enumerateActions, makeCardInstance, applyEffects,
} from '../src/v5/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const LOCAL = { ...HS_FULL_DATA.HS_FULL, ...HS_FULL_DATA.HS_TOKENS };
const HS_TOKENS = HS_FULL_DATA.HS_TOKENS;
const SS_PATH = path.join(ROOT, 'data/solostone-effects.json');
const PARITY_PATH = path.join(ROOT, 'docs/solostone-parity.json');
const SS = JSON.parse(fs.readFileSync(SS_PATH, 'utf8'));
const PARITY = fs.existsSync(PARITY_PATH) ? JSON.parse(fs.readFileSync(PARITY_PATH, 'utf8')) : null;

// 与 SabberStone ProbeRunner.Filler(CS2_182) 同数值的本地白板（4/5 冰风雪人）
const FILLER_MINION = 'hs_core_cs2_182';
const SS_KW_KEYS = new Set(['taunt', 'charge', 'rush', 'divineShield', 'lifesteal', 'windfury', 'stealth']);

// 基础目标要求（沙箱一定能满足）；其余要求（受伤/传说/冻结/龙在手/奥秘数…）属于沙箱前置条件
const BASIC_REQS = new Set([
  'REQ_TARGET_TO_PLAY', 'REQ_MINION_TARGET', 'REQ_ENEMY_TARGET', 'REQ_FRIENDLY_TARGET',
  'REQ_CHARACTER_TARGET', 'REQ_HERO_TARGET', 'REQ_TARGET_IF_AVAILABLE', 'REQ_NONSELF_TARGET',
]);
const SS_BY_KEY = new Map(SS.cards.filter((c) => c.hsKey).map((c) => [c.hsKey, c]));

// parity.json 分组索引（matched / divergent / ssMissing / localExtra），仅用于备注。
const parityByKey = new Map();
if (PARITY?.cards) {
  for (const [group, list] of Object.entries(PARITY.cards)) {
    for (const rec of list) parityByKey.set(rec.hsKey, group);
  }
}

// 标准/环境牌组用到的本地卡（env 41 套 + pro 15 套并集）
const ENV_DECK_CARDS = new Set();
for (const d of DECK_DB || []) {
  if (!d || !HS_HERO_IDS.includes(d.heroId) || (d.source !== 'env' && d.source !== 'pro')) continue;
  for (const c of d.cards || []) ENV_DECK_CARDS.add(typeof c === 'string' ? c : (c?.id || c?.cardId));
}

// ---------------------------------------------------------------- 效果族分类
const SUMMON_TASKS = new Set(['SummonTask', 'SummonStackTask', 'SummonCopyTask', 'SummonOpTask', 'SummonJadeGolem', 'SummonRushTask']);
const DESTROY_TASKS = new Set(['DestroyTask', 'DestroyRandomTargets', 'MoveToGraveYard']);

export function familyOf(l, r) {
  const ops = (l.effects || []).map((e) => e.op);
  const tcls = (r.tasks || []).map((t) => t.cls);
  if (ops.includes('draw') || ops.includes('oppDraw') || tcls.includes('DrawTask') || tcls.includes('DrawFromDeck')) return 'draw';
  if (ops.includes('summon') || tcls.some((x) => SUMMON_TASKS.has(x))) return 'summon';
  if (ops.includes('armor') || tcls.includes('ArmorTask')) return 'armor';
  if (ops.includes('heal') || tcls.includes('HealTask')) return 'heal';
  if (ops.includes('destroy') || tcls.some((x) => DESTROY_TASKS.has(x))) return 'destroy';
  if (ops.includes('equip') || ops.includes('buffWeapon') || tcls.includes('WeaponTask')) return 'weapon';
  if (ops.includes('freeze') || tcls.includes('Freeze')) return 'freeze';
  if (ops.includes('transform') || ops.includes('setStats') || tcls.includes('TransformTask') || tcls.includes('ChangeEntityTask')) return 'transform';
  if (ops.includes('buff') || ops.includes('addKw') || tcls.includes('AddEnchantmentTask')) return 'buff';
  if (ops.includes('damage') && (ops.some((o) => /random|aoe/i.test(o)) || tcls.includes('DamageRandomTargets') || tcls.includes('DamageNumberTask'))) return 'randomDamage';
  if (ops.includes('damage') || tcls.includes('DamageTask')) return 'damage';
  if (ops.includes('addToHand') || ops.includes('discover') || ops.includes('copyCard') || tcls.includes('AddCardTo')) return 'addCard';
  if (ops.includes('reduceCost') || ops.includes('manaMax')) return 'mana';
  if (r.kind === 'deathrattle') return 'deathrattle';
  if (r.kind === 'secret') return 'secret';
  if (r.kind === 'quest') return 'quest';
  if ((l.kw || []).length) return 'keyword';
  return 'other';
}

// 本地 target → SS 出牌目标（ResolveTarget 接受的值；any* 与 SS 一致优先敌方）
function targetOf(l) {
  switch (l.target) {
    case 'enemyMinion': return 'enemyMinion';
    case 'friendlyMinion': return 'friendlyMinion';
    case 'anyMinion': return 'anyMinion';
    case 'anyCharacter': return 'anyCharacter';
    case 'enemyCharacter': return 'enemyHero';
    case 'friendlyCharacter': return 'friendlyHero';
    default: return null;
  }
}

// 场面模板：决定在己方/敌方场面放白板随从（与出牌目标解耦）
function templateOf(l) {
  const t = l.target;
  const tags = (l.effects || []).map((e) => [e.op, e.t, e.t2].filter(Boolean).join(' ')).join(' ');
  const isDeathrattleOnly = (l.effects || []).some((e) => e.trigger === 'deathrattle') && l.type === 'minion';
  if (isDeathrattleOnly) return 'none';
  if (['enemyMinion', 'anyMinion', 'enemyCharacter', 'anyCharacter'].includes(t)) return 'enemyMinion';
  if (['friendlyMinion', 'friendlyCharacter'].includes(t)) return 'friendlyMinion';
  if (/randomEnemyMinion|allEnemies|enemyDamagedMinion|enemyUndamagedMinion|\benemy/i.test(tags)) return 'enemyMinion';
  if (/randomFriendlyMinion|friendlyDamagedMinion|friendlyUndamagedMinion|friendlyMinion|\bfriendly/i.test(tags)) return 'friendlyMinion';
  return 'none';
}

function isStochasticCard(l, r) {
  const txt = `${l.text || ''} ${r.text || ''}`;
  if (/随机|几率|概率|random/i.test(txt)) return true;
  if ((l.effects || []).some((e) => /random|roll|chance|discover|shuffle/i.test(e.op || '') || /random/i.test(String(e.t || '')))) return true;
  if ((r.tasks || []).some((t) => /Random|Shuffle|Discover|Roll/i.test(t.cls || ''))) return true;
  return false;
}

// ---------------------------------------------------------------- 场景筛选（全量）
function selectScenarios(totalCap) {
  const out = [];
  const skipped = { noEffect: 0, localMissing: 0 };
  for (const r of SS.cards) {
    if (!r.hsKey) continue;
    if (r.kind === 'enchantment') continue;
    if (/[e]$/.test(r.ssId) && !/^CS2|^EX1|^CORE/.test(r.ssId)) continue;
    const l = LOCAL[r.hsKey];
    if (!l) { skipped.localMissing++; continue; }
    const hasExec = (l.effects || []).length > 0 || (l.combo || []).length > 0 || (l.kw || []).length > 0
      || l.secret || l.quest || l.type === 'location' || l.type === 'hero';
    if (!hasExec) { skipped.noEffect++; continue; }
    const isToken = !!HS_TOKENS[r.hsKey] || !!l.token;
    out.push({
      id: r.hsKey, ssId: r.ssId, name: l.name || r.name, kind: r.kind,
      family: familyOf(l, r), target: targetOf(l), template: templateOf(l),
      stochastic: isStochasticCard(l, r),
      localType: l.type, isToken, envDeck: ENV_DECK_CARDS.has(r.hsKey),
      parityGroup: parityByKey.get(r.hsKey) || null, seed: 20261219,
    });
  }
  out.sort((a, b) => a.ssId.localeCompare(b.ssId));
  return { list: totalCap > 0 ? out.slice(0, totalCap) : out, skipped };
}

// ---------------------------------------------------------------- 本地沙箱
function makeUnit(s, side, cardId) {
  // 与 engine.js#minionFromInstance 完全同构（缺 baseAtk/baseHp/buffAtk/_baseKw/_origin 会让增益/光环失真）
  const inst = makeCardInstance(s, cardId, false);
  const kw = {}; for (const k of inst.kw || []) kw[k] = true;
  const baseAtk = inst.atk || 0, baseHp = inst.hp || 0;
  const u = {
    uid: s.uid++, cardId: inst.cardId, upgraded: inst.upgraded, name: inst.name, cost: inst.cost, cls: inst.cls, rarity: inst.rarity,
    atk: baseAtk, hp: baseHp, maxHp: baseHp, baseAtk, baseHp, buffAtk: 0, buffHp: 0, auraAtk: 0, auraHp: 0, auraKw: {},
    kw, _baseKw: { ...kw }, effects: inst.effects || [], text: inst.text, spellPower: inst.spellPower || 0, race: inst.race || inst.provides || null,
    justPlayed: true, attacksThisTurn: 0, frozen: false, token: !!inst.token, _poisoned: false, diesAtEnd: !!inst.diesAtEnd,
    dormant: !!inst.dormant, dormantTurns: inst.dormantTurns || 0,
    _origin: { atk: baseAtk, hp: baseHp, kw: { ...kw }, effects: inst.effects || [], text: inst.text, cardId: inst.cardId },
  };
  s.players[side].board.push(u);
  return u;
}

function makeSandbox(template) {
  // 与 ProbeRunner.BuildGame 对齐：P1=法师(本地 player)、P2=战士(enemy)，双方 30 张白板牌库
  const s = createBattle({ heroId: 'mage', enemyHeroId: 'warrior', playerDeck: [], enemyDeck: [], seed: 20261219 });
  const me = s.players.player, en = s.players.enemy;
  // 与 SS 开局手牌对齐：P1 4 张白板、P2 5 张白板（否则“空手牌/弃牌/按手牌数”类条件会失真）
  me.hand = Array.from({ length: 4 }, () => makeCardInstance(s, FILLER_MINION, false));
  en.hand = Array.from({ length: 5 }, () => makeCardInstance(s, FILLER_MINION, false));
  me.board = []; en.board = [];
  me.deck = Array.from({ length: 30 }, () => makeCardInstance(s, FILLER_MINION, false));
  en.deck = Array.from({ length: 30 }, () => makeCardInstance(s, FILLER_MINION, false));
  me.maxMana = 10; me.mana = 10; en.maxMana = 10; en.mana = 10;
  me.hp = me.maxHp = 22; en.hp = en.maxHp = 22; me.armor = 0; en.armor = 0;
  me.weapon = null; en.weapon = null; me.secrets = []; en.secrets = [];
  me.quest = null; en.quest = null; me.location = null; en.location = null; me.heroCard = null; en.heroCard = null;
  if (template === 'enemyMinion' || template === 'both') makeUnit(s, 'enemy', FILLER_MINION);
  if (template === 'friendlyMinion' || template === 'both') makeUnit(s, 'player', FILLER_MINION);
  s.active = 'player'; s.turn = 5; s.winner = null;
  return s;
}

function normKw(kw) {
  if (Array.isArray(kw)) return kw.filter((k) => SS_KW_KEYS.has(k)).sort();
  return Object.keys(kw || {}).filter((k) => kw[k] && SS_KW_KEYS.has(k)).sort();
}

function sideObs(x) {
  return {
    hp: x.hp, armor: x.armor, mana: x.mana, hand: x.hand.length, deck: x.deck.length,
    secrets: (x.secrets || []).length,
    weapon: x.weapon ? [x.weapon.atk, x.weapon.dur] : null,
    board: x.board.map((u) => ({
      id: (u.cardId || u.id || ''), atk: u.atk, hp: u.hp, frozen: !!u.frozen,
      kw: normKw(u.kw),
    })),
  };
}

function observe(s) { return { p: sideObs(s.players.player), e: sideObs(s.players.enemy) }; }

function targetKindMatches(t, card) {
  if (!t) return false;
  switch (card.target) {
    case 'enemyMinion': return t.type === 'minion' && t.side === 'enemy';
    case 'anyMinion': return t.type === 'minion' && t.side === 'enemy';
    case 'friendlyMinion': return t.type === 'minion' && t.side === 'player';
    case 'anyCharacter': return t.type === 'hero' && t.side === 'enemy';
    case 'enemyCharacter': return t.type === 'hero' && t.side === 'enemy';
    case 'friendlyCharacter': return t.type === 'hero' && t.side === 'player';
    default: return true;
  }
}

function defaultTarget(s, card) {
  const me = s.players.player, en = s.players.enemy;
  switch (card.target) {
    case 'enemyMinion': return en.board[0] ? { type: 'minion', uid: en.board[0].uid, side: 'enemy' } : null;
    case 'friendlyMinion': return me.board[0] ? { type: 'minion', uid: me.board[0].uid, side: 'player' } : null;
    case 'anyMinion': return en.board[0] ? { type: 'minion', uid: en.board[0].uid, side: 'enemy' } : (me.board[0] ? { type: 'minion', uid: me.board[0].uid, side: 'player' } : null);
    case 'anyCharacter': return { type: 'hero', side: 'enemy' };
    case 'friendlyCharacter': return { type: 'hero', side: 'player' };
    case 'enemyCharacter': return { type: 'hero', side: 'enemy' };
    default: return null;
  }
}

function pickAction(acts, card, handIndex) {
  const plays = acts.filter((a) => a.type === 'play' && (a.handIndex == null || a.handIndex === handIndex));
  if (!plays.length) return null;
  if (card.target) {
    const preferred = plays.find((a) => a.target && targetKindMatches(a.target, card));
    if (preferred) return preferred;
    // 目标优先顺序兜底：anyCharacter/anyMinion 绝不先选己方英雄
    const nonSelfHero = plays.find((a) => a.target && !(a.target.type === 'hero' && a.target.side === 'player'));
    if (nonSelfHero) return nonSelfHero;
  }
  return plays[0];
}

function scanNaN(obj, p = '', depth = 0) {
  if (depth > 6 || obj == null) return null;
  if (typeof obj === 'number') return Number.isFinite(obj) ? null : p;
  if (typeof obj !== 'object') return null;
  if (Array.isArray(obj)) { for (let i = 0; i < obj.length; i++) { const r = scanNaN(obj[i], `${p}[${i}]`, depth + 1); if (r) return r; } return null; }
  for (const k of Object.keys(obj)) {
    if (k.startsWith('_') || k === 'rng' || k === 'state') continue;
    const r = scanNaN(obj[k], `${p}.${k}`, depth + 1); if (r) return r;
  }
  return null;
}

function runLocal(sc) {
  const l = LOCAL[sc.id];
  const s = makeSandbox(sc.template);
  const ev = [];
  const inst = makeCardInstance(s, sc.id, false);
  // SS 侧 Before 是在 Generic.DrawCard(测试牌) 之前 dump 的（手牌不含测试牌），本地对齐同一时点
  const before = observe(s);
  const handIdx = s.players.player.hand.length;
  s.players.player.hand.push(inst); // SS 侧：先 Generic.DrawCard(测试牌) 再出牌；此时手牌为 4 白板 + 测试牌
  let action = pickAction(enumerateActions(s, 'player'), l, handIdx);
  if (!action) action = { type: 'play', handIndex: handIdx, target: defaultTarget(s, l), option: 0, pos: 0 };
  try {
    applyAction(s, 'player', action, ev);
  } catch (err) {
    return { status: 'exception', error: err && err.message, before, after: null };
  }
  const nan = scanNaN(s);
  if (nan) return { status: 'exception', error: 'NaN @ ' + nan, before, after: null };

  if (sc.family === 'deathrattle') {
    const own = [...s.players.player.board].reverse().find((u) => u.cardId === sc.id);
    if (own) {
      const dr = (own.effects || []).filter((e) => e.trigger === 'deathrattle');
      // 用真实死亡结算：标记死亡后走 checkDeaths（触发亡语/复生/死亡计数）
      if (dr.length) { own._poisoned = true; applyEffects(s, 'player', [], null, ev); }
    }
  }
  const after = observe(s);
  const stillInHand = s.players.player.hand.some((x) => x.uid === inst.uid);
  const movedZone = l.secret || l.quest || l.type === 'location' || l.type === 'hero';
  const status = stillInHand && !movedZone ? 'playFailed' : 'played';
  return { status, before, after, error: null };
}

// ---------------------------------------------------------------- SS 侧探针（dotnet 缓存）
const CACHE_DIR = path.join(ROOT, 'training', 'solostone');
const CACHE_PATH = path.join(CACHE_DIR, 'v68-probe-cache.json');
const TMP_DIR = path.join(ROOT, '.tmp/v68-parity');
const SCEN_FILE = path.join(TMP_DIR, 'parity-scenarios.json');
const PROBE_OUT = path.join(TMP_DIR, 'parity-probe.jsonl');

function resolveDll() {
  for (const rel of ['.tmp/hssim/bin/Release/net10.0/HsSim.dll', '.tmp/hssim/bin/HsSim/release/HsSim.dll']) {
    const p = path.join(ROOT, rel);
    if (fs.existsSync(p)) return p;
  }
  throw new Error('HsSim.dll 未找到，请先构建 third_party/SoloStone/sim/HsSim');
}

function dotnetEnv() {
  const root = path.join(ROOT, '.tmp/dotnet-sdk');
  return {
    ...process.env,
    DOTNET_ROOT: root,
    PATH: root + ';' + (process.env.PATH || ''),
    DOTNET_CLI_HOME: path.join(ROOT, '.tmp/dotnet-home'),
    NUGET_PACKAGES: path.join(ROOT, '.tmp/nuget-packages'),
    TEMP: path.join(ROOT, '.tmp/t'),
    TMP: path.join(ROOT, '.tmp/t'),
    APPDATA: path.join(ROOT, '.tmp/appdata'),
    LOCALAPPDATA: path.join(ROOT, '.tmp/appdata/Local'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
  };
}

const DOTNET_EXE = path.join(ROOT, '.tmp/dotnet-sdk/dotnet.exe');

function runSsProbe(scenarios) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  // 只传 C# ProbeScenario 认识的字段（UnmappedMemberHandling=Disallow，多余字段会反序列化失败）
  const wire = scenarios.map((s) => ({
    id: s.id, ssId: s.ssId, name: s.name, family: s.family, target: s.target, template: s.template, seed: s.seed || 20261219,
  }));
  fs.writeFileSync(SCEN_FILE, JSON.stringify({ seed: 20261219, scenarios: wire }, null, 1));
  const dll = resolveDll();
  execFileSync(DOTNET_EXE, [dll, 'probe', SCEN_FILE, '--out', PROBE_OUT], {
    env: dotnetEnv(), stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  });
  const lines = fs.readFileSync(PROBE_OUT, 'utf8').trim().split('\n').filter(Boolean);
  const results = new Map();
  for (const line of lines) {
    const rec = JSON.parse(line);
    results.set(rec.id, rec);
  }
  return results;
}

// ---------------------------------------------------------------- 观测对比
function boardKey(b) {
  return b.map((m) => [m.atk, m.hp, m.frozen ? 1 : 0, normKw(m.kw || []).join(',')].join('/')).sort();
}

function compareSide(ssRec, localRec, side, diffs) {
  const A = ssRec.after[side], B = localRec.after[side];
  const A0 = ssRec.before[side], B0 = localRec.before[side];
  // 绝对值字段
  for (const f of ['hp', 'armor', 'mana', 'secrets']) {
    if (A[f] !== B[f]) diffs.push({ field: `${side}.${f}`, ss: A[f], local: B[f] });
  }
  // 增量字段（SS 开局自带 3/4 张手牌，本地手牌从 0 开始；牌库同 30→30 基准）
  for (const f of ['hand', 'deck']) {
    const dA = A[f] - A0[f], dB = B[f] - B0[f];
    if (dA !== dB) diffs.push({ field: `${side}.${f}`, kind: 'delta', ss: dA, local: dB, ssRaw: A[f], localRaw: B[f] });
  }
  const wA = A.weapon ? A.weapon.join(',') : null;
  const wB = B.weapon ? B.weapon.join(',') : null;
  if (wA !== wB) diffs.push({ field: `${side}.weapon`, ss: A.weapon, local: B.weapon });
  const cA = boardKey(A.board), cB = boardKey(B.board);
  if (cA.length !== cB.length) diffs.push({ field: `${side}.boardCount`, ss: cA.length, local: cB.length });
  for (let i = 0; i < Math.max(cA.length, cB.length); i++) {
    if (cA[i] !== cB[i]) diffs.push({ field: `${side}.board[${i}]`, ss: cA[i] ?? null, local: cB[i] ?? null });
  }
}

function categorize(diffs) {
  if (!diffs.length) return 'agree';
  const f = diffs[0].field || '';
  if (/\.hp$|\.armor$/.test(f)) return 'hpArmor';
  if (/weapon/.test(f)) return 'weapon';
  if (/board/.test(f)) return 'board';
  if (/hand|deck/.test(f)) return 'handDeck';
  if (/mana/.test(f)) return 'mana';
  if (/secrets/.test(f)) return 'secret';
  return 'other';
}

function groupStats(rows) {
  const s = { total: 0, probeable: 0, agreed: 0, disagreed: 0, stochasticAgreed: 0, stochasticDisagreed: 0, ssUnimplemented: 0, ssMissing: 0, ssPrecondition: 0, localException: 0 };
  for (const r of rows) {
    s.total++;
    if (r.ssStatus === 'ssStub') { s.ssUnimplemented++; continue; }
    if (r.ssStatus === 'ssMissing') { s.ssMissing++; continue; }
    if (r.category === 'ssPrecondition' || r.category === 'ssException') { s.ssPrecondition++; continue; }
    if (r.localStatus === 'exception') { s.localException++; continue; }
    s.probeable++;
    if (r.stochastic) { if (r.agree) s.stochasticAgreed++; else s.stochasticDisagreed++; }
    else if (r.agree) s.agreed++; else s.disagreed++;
  }
  s.deterministicDen = s.agreed + s.disagreed;
  s.agreeRate = s.deterministicDen ? Number((s.agreed / s.deterministicDen).toFixed(4)) : null;
  s.coverageRate = s.total ? Number((s.agreed / s.total).toFixed(4)) : null;
  return s;
}

// ---------------------------------------------------------------- 主流程
function main() {
  const args = process.argv.slice(2);
  const limitIdx = args.indexOf('--limit');
  const totalCap = limitIdx > -1 ? Number(args[limitIdx + 1]) : 0;
  const noCache = args.includes('--no-cache');

  const { list: scenarios, skipped: selSkipped } = selectScenarios(totalCap);
  const scenarioHash = Buffer.from(JSON.stringify(scenarios.map((s) => [s.id, s.ssId, s.family, s.target, s.template, s.seed]))).toString('base64url');

  let ssResults = new Map();
  const cache = (!noCache && fs.existsSync(CACHE_PATH)) ? JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8')) : null;
  const cacheValid = cache && cache.hash === scenarioHash && scenarios.every((sc) => cache.results[sc.id]);
  if (cacheValid) {
    for (const sc of scenarios) ssResults.set(sc.id, cache.results[sc.id]);
    console.log(`[SS 探针] 复用缓存 ${scenarios.length} 条`);
  } else {
    console.log(`[SS 探针] 调 dotnet 计算 ${scenarios.length} 条…`);
    const t0 = Date.now();
    ssResults = runSsProbe(scenarios);
    console.log(`[SS 探针] 完成 ${ssResults.size}/${scenarios.length} 条，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(CACHE_PATH, JSON.stringify({ hash: scenarioHash, savedAt: new Date().toISOString(), results: Object.fromEntries(ssResults) }));
  }

  const out = [];
  const skippedReasons = {};
  for (const sc of scenarios) {
    const ssRec = ssResults.get(sc.id);
    let localRec;
    try { localRec = runLocal(sc); } catch (err) { localRec = { status: 'exception', error: err && err.message, before: null, after: null }; }

    let agree = false;
    let diffs = [];
    let category = 'skipped';
    let ssObs = null, localObs = null, note = null;

    if (!ssRec) {
      category = 'ssMissing';
      skippedReasons[category] = (skippedReasons[category] || 0) + 1;
    } else if (['ssMissing', 'ssStub'].includes(ssRec.status)) {
      category = ssRec.status;
      skippedReasons[category] = (skippedReasons[category] || 0) + 1;
    } else if (ssRec.status === 'exception') {
      category = 'ssException';
      note = ssRec.error || null;
      skippedReasons[category] = (skippedReasons[category] || 0) + 1;
    } else if (ssRec.status === 'noLegalPlay') {
      ssObs = ssRec.after || null;
      localObs = localRec.after || null;
      const ssCard = SS_BY_KEY.get(sc.id);
      const reqs = (ssCard?.playReqs || []).map((p) => (typeof p === 'string' ? p : p.req)).filter(Boolean);
      const special = reqs.filter((q) => !BASIC_REQS.has(q));
      if (localRec.status !== 'played') { agree = true; category = 'agree'; note = 'bothNoLegalPlay'; }
      else if (special.length) {
        // SS 沙箱不满足特殊前置（受伤/传说/冻结/龙在手…），不能据此判定本地有错
        category = 'ssPrecondition'; note = special.join(',');
        skippedReasons[category] = (skippedReasons[category] || 0) + 1;
      } else {
        category = 'legality'; diffs.push({ field: 'legalPlay', ss: 'noLegalPlay', local: localRec.status });
      }
    } else if (localRec.status === 'exception') {
      category = 'localException';
      note = localRec.error || null;
      skippedReasons[category] = (skippedReasons[category] || 0) + 1;
    } else {
      ssObs = ssRec.after; localObs = localRec.after;
      compareSide(ssRec, localRec, 'p', diffs);
      compareSide(ssRec, localRec, 'e', diffs);
      if (localRec.status !== 'played') {
        agree = false;
        category = 'legality';
        diffs.unshift({ field: 'legalPlay', ss: 'played', local: localRec.status });
      } else {
        agree = diffs.length === 0;
        category = agree ? 'agree' : (sc.stochastic ? 'stochasticDiff' : categorize(diffs));
      }
    }

    out.push({
      id: sc.id, hsKey: sc.id, ssId: sc.ssId, name: sc.name, family: sc.family, kind: sc.kind,
      isToken: sc.isToken, envDeck: sc.envDeck, stochastic: sc.stochastic, parityGroup: sc.parityGroup,
      ssStatus: ssRec?.status || 'missing', localStatus: localRec.status,
      agree, category, diffs, note,
      ssObs, localObs,
      ssError: ssRec?.error || null, localError: localRec.error || null,
    });
  }

  const allStats = groupStats(out);
  const cardStats = groupStats(out.filter((o) => !o.isToken));
  const tokenStats = groupStats(out.filter((o) => o.isToken));
  const envStats = groupStats(out.filter((o) => o.envDeck));
  const byFamily = {};
  for (const o of out) {
    const b = byFamily[o.family] || (byFamily[o.family] = { total: 0, agreed: 0, disagreed: 0, stochastic: 0, ssUnimplemented: 0, other: 0 });
    b.total++;
    if (o.ssStatus === 'ssStub') b.ssUnimplemented++;
    else if (o.agree) b.agreed++;
    else if (o.stochastic) b.stochastic++;
    else if (o.category === 'ssMissing' || o.category === 'ssException' || o.category === 'localException') b.other++;
    else b.disagreed++;
  }

  const stats = {
    total: out.length, agreed: allStats.agreed, disagreed: allStats.disagreed,
    stochasticAgreed: allStats.stochasticAgreed, stochasticDisagreed: allStats.stochasticDisagreed,
    ssUnimplemented: allStats.ssUnimplemented, ssMissing: allStats.ssMissing, ssPrecondition: allStats.ssPrecondition, localException: allStats.localException,
    agreeRate: allStats.agreeRate, coverageRate: allStats.coverageRate,
  };

  // training 基线 JSON（含首个差异点 + 分类）
  const trainingReport = {
    meta: {
      generatedAt: new Date().toISOString(), scenarioHash,
      source: 'third_party/SoloStone (SabberStoneCore probe) + src/v5/engine.js',
      total: out.length, selectionSkipped: selSkipped,
      families: [...new Set(out.map((o) => o.family))].sort(),
      envDeckCards: ENV_DECK_CARDS.size,
    },
    stats, coverage: { all: allStats, cards: cardStats, tokens: tokenStats, envDecks: envStats }, byFamily, skippedReasons,
    scenarios: out.map((o) => ({
      id: o.id, hsKey: o.hsKey, ssId: o.ssId, name: o.name, family: o.family, kind: o.kind,
      isToken: o.isToken, envDeck: o.envDeck, stochastic: o.stochastic, parityGroup: o.parityGroup,
      ssStatus: o.ssStatus, localStatus: o.localStatus, agree: o.agree, category: o.category,
      firstDiff: o.diffs[0] || null, diffs: o.diffs, note: o.note,
      ssError: o.ssError, localError: o.localError,
    })),
  };
  fs.mkdirSync(path.join(ROOT, 'training'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'training/v68-solostone-parity.json'), JSON.stringify(trainingReport, null, 1));

  // 失败分桶（供逐卡修复）
  const buckets = {};
  for (const o of out) {
    if (o.agree) continue;
    let key;
    if (o.ssStatus === 'ssStub') key = 'ssUnimplemented';
    else if (o.ssStatus === 'ssMissing') key = 'ssMissing';
    else if (o.stochastic) key = 'stochastic';
    else key = `${o.category}:${o.family}`;
    (buckets[key] || (buckets[key] = [])).push({
      hsKey: o.hsKey, ssId: o.ssId, name: o.name, family: o.family, isToken: o.isToken, envDeck: o.envDeck,
      category: o.category, firstDiff: o.diffs[0] || null, diffCount: o.diffs.length, note: o.note,
    });
  }
  const bucketReport = {
    generatedAt: new Date().toISOString(),
    stats,
    buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, { count: v.length, cards: v }])),
  };
  fs.writeFileSync(path.join(ROOT, 'training/v68-fail-buckets.json'), JSON.stringify(bucketReport, null, 1));

  // docs parity-behavior JSON（任务规定结构）
  const behaviorReport = {
    summary: {
      total: stats.total, agreed: stats.agreed, disagreed: stats.disagreed,
      stochasticAgreed: stats.stochasticAgreed, stochasticDisagreed: stats.stochasticDisagreed,
      ssUnimplemented: stats.ssUnimplemented, ssMissing: stats.ssMissing, ssPrecondition: stats.ssPrecondition, localException: stats.localException,
      agreeRate: stats.agreeRate, coverageRate: stats.coverageRate,
      deterministicDen: allStats.deterministicDen,
    },
    coverage: { all: allStats, cards: cardStats, tokens: tokenStats, envDecks: envStats },
    byFamily,
    scenarios: out.map((o) => ({
      cardId: o.ssId, hsKey: o.hsKey, name: o.name, family: o.family, isToken: o.isToken, envDeck: o.envDeck,
      stochastic: o.stochastic, obs_ss: o.ssObs, obs_local: o.localObs, agree: o.agree,
      diff: o.diffs, category: o.category, ssStatus: o.ssStatus, localStatus: o.localStatus,
      ssError: o.ssError, localError: o.localError,
    })),
  };
  fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs/solostone-parity-behavior.json'), JSON.stringify(behaviorReport, null, 1));

  writeMarkdown(behaviorReport, trainingReport, out, buckets);

  console.log(`\n========== v68 SoloStone parity ==========`);
  console.log(`total=${stats.total} agreed=${stats.agreed} disagreed=${stats.disagreed} stochastic(±)=${stats.stochasticAgreed}/${stats.stochasticDisagreed} ssUnimpl=${stats.ssUnimplemented} ssMissing=${stats.ssMissing} ssPrecond=${stats.ssPrecondition} localExc=${stats.localException}`);
  console.log(`确定性一致率=${((stats.agreeRate ?? 0) * 100).toFixed(1)}%  已覆盖(一致/全部场景)=${((stats.coverageRate ?? 0) * 100).toFixed(1)}%`);
  console.log(`卡牌(card):`, JSON.stringify(cardStats));
  console.log(`衍生物(token):`, JSON.stringify(tokenStats));
  console.log(`环境/职业牌组卡:`, JSON.stringify(envStats));
  console.log(`产物: training/v68-solostone-parity.json, training/v68-fail-buckets.json, docs/solostone-parity-behavior.{json,md}`);
}

function writeMarkdown(report, training, out, buckets) {
  const s = report.summary;
  const c = report.coverage;
  const rows = (o) => `| ${o.total} | ${o.probeable} | ${o.agreed} | ${o.disagreed} | ${o.stochasticAgreed}/${o.stochasticDisagreed} | ${o.ssUnimplemented} | ${o.ssMissing} | ${o.localException} | ${o.agreeRate == null ? '-' : (o.agreeRate * 100).toFixed(1) + '%'} |`;
  const lines = [];
  lines.push('# SoloStone ↔ 本地引擎 行为对齐（parity）报告');
  lines.push('');
  lines.push(`- 生成时间：${training.meta.generatedAt}`);
  lines.push(`- 场景总数：**${s.total}**；确定性一致：**${s.agreed}**；确定性不一致：**${s.disagreed}**；随机牌未严格比对：**${s.stochasticAgreed + s.stochasticDisagreed}**（其中观测一致 ${s.stochasticAgreed}）；SoloStone 未实现(ssStub)：**${s.ssUnimplemented}**；SS 缺失：**${s.ssMissing}**；SS 沙箱前置条件不满足：**${s.ssPrecondition}**；本地异常：**${s.localException}**`);
  lines.push(`- 确定性一致率（一致 / (一致+不一致)）：**${s.agreeRate == null ? '-' : (s.agreeRate * 100).toFixed(1) + '%'}**`);
  lines.push(`- 覆盖占位率（一致 / 全部场景）：**${s.coverageRate == null ? '-' : (s.coverageRate * 100).toFixed(1) + '%'}**`);
  lines.push('');
  lines.push('## 方法');
  lines.push('');
  lines.push('1. 以 `third_party/SoloStone` 内嵌 SabberStoneCore 为唯一权威。从 `data/solostone-effects.json` 取全部命中本地卡表、有可执行效果的牌（含衍生物 token），不再按效果族截断抽样。');
  lines.push('2. 同一初始沙箱：P1=法师（本地 player）、P2=战士（enemy），双方英雄 22 血 / 0 甲 / 10 费 / 30 张 4/5 白板牌库；按目标类型在场面预置同数值白板随从；手牌只放被测牌。');
  lines.push('3. SS 侧由 HsSim `probe` 子命令（`third_party/SoloStone/sim/HsSim/ProbeRunner.cs`）用真实规则执行；本地侧由 `src/v5/engine.js` 同一沙箱执行（死亡/光环走真实结算）。');
  lines.push('4. 对比：血量/护甲/法力/奥秘/武器绝对值逐项比对；手牌/牌库因 SS 开局自带 3/4 张手牌，比较 after-before 增量；场面按攻血/冻结/关键词（taunt,charge,rush,divineShield,lifesteal,windfury,stealth）多重集合比对。');
  lines.push('5. 文本含「随机/50%/几率」或随机任务类效果单列为随机牌，不计入确定性一致率分母；SS 未实现/缺失/本地异常单列。');
  lines.push('');
  lines.push('## 覆盖率（按卡 / 按衍生物 / 环境与职业牌组）');
  lines.push('');
  lines.push('| 分组 | 场景总数 | 可对局(探针) | 确定性一致 | 确定性不一致 | 随机 一致/不一致 | SS未实现 | SS缺失 | 本地异常 | 确定性一致率 |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  lines.push(`| 全部 | ${rows(c.all).slice(2)}`);
  lines.push(`| 卡牌（非衍生物） | ${rows(c.cards).slice(2)}`);
  lines.push(`| 衍生物 token | ${rows(c.tokens).slice(2)}`);
  lines.push(`| 环境+职业牌组用卡 | ${rows(c.envDecks).slice(2)}`);
  lines.push('');
  lines.push(`> 选取阶段跳过：无效果/白板本地牌 ${training.meta.selectionSkipped.noEffect} 张、本地缺失 ${training.meta.selectionSkipped.localMissing} 张。`);
  lines.push('');
  lines.push('## 分族统计');
  lines.push('');
  lines.push('| 效果族 | 总数 | 一致 | 确定性不一致 | 随机牌 | SS未实现 | 其他跳过 |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const [fam, b] of Object.entries(report.byFamily).sort()) {
    lines.push(`| ${fam} | ${b.total} | ${b.agreed} | ${b.disagreed} | ${b.stochastic} | ${b.ssUnimplemented} | ${b.other} |`);
  }
  lines.push('');
  lines.push('## 未通过分桶（确定性不一致 + 随机差异）');
  lines.push('');
  lines.push('| 桶 | 数量 | 示例（SS 卡 ID / 卡名 / 首个差异） |');
  lines.push('| --- | ---: | --- |');
  for (const [k, list] of Object.entries(buckets).sort((a, b) => b[1].length - a[1].length)) {
    if (k === 'ssUnimplemented' || k === 'ssMissing') continue;
    const ex = list.slice(0, 5).map((x) => `${x.ssId} ${x.name}${x.firstDiff ? `（${x.firstDiff.field}: SS=${JSON.stringify(x.firstDiff.ss)}/本地=${JSON.stringify(x.firstDiff.local)}）` : ''}`).join('；');
    lines.push(`| ${k} | ${list.length} | ${ex} |`);
  }
  lines.push('');
  const detBad = out.filter((o) => !o.agree && !o.stochastic && o.ssStatus !== 'ssStub' && o.ssStatus !== 'ssMissing' && o.category !== 'ssException' && o.category !== 'localException');
  lines.push(`## 确定性不一致清单（${detBad.length} 张；完整逐卡差异见 docs/solostone-parity-behavior.json）`);
  lines.push('');
  if (!detBad.length) lines.push('无。');
  else {
    lines.push('| 卡名 | SS 卡 ID | 本地 ID | 效果族 | 类型 | 首个差异（字段 / SS 值 / 本地值） |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const o of detBad.slice(0, 80)) {
      const d = o.diffs[0] || {};
      lines.push(`| ${o.name} | ${o.ssId} | ${o.hsKey} | ${o.family} | ${o.isToken ? 'token' : 'card'} | ${d.field || '-'}：SS=${JSON.stringify(d.ss)} / 本地=${JSON.stringify(d.local)} |`);
    }
    if (detBad.length > 80) lines.push(`| …其余 ${detBad.length - 80} 张 | | | | | |`);
  }
  lines.push('');
  lines.push('## SoloStone 未实现 / 缺失');
  lines.push('');
  const stub = out.filter((o) => o.ssStatus === 'ssStub' || o.ssStatus === 'ssMissing' || o.category === 'ssException');
  lines.push(`- ssStub（SoloStone 自身未实现，无法作为 oracle）：${s.ssUnimplemented} 张`);
  lines.push(`- ssMissing（SoloStone 无卡定义）：${s.ssMissing} 张`);
  lines.push('完整清单见 `training/v68-fail-buckets.json` 的 `ssUnimplemented` / `ssMissing` 桶。');
  fs.writeFileSync(path.join(ROOT, 'docs/solostone-parity-behavior.md'), lines.join('\n'));
}

main();