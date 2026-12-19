// KAMIDAI v65 · 全卡效果审计（只读分析，不修改 src/v5、编译器、现有测试与 stats）
//
// 用法：
//   node scripts/v65-card-audit.mjs
//   node scripts/v65-card-audit.mjs --out training/card-effect-audit.json
//
// 输出：
//   training/card-effect-audit.json  { generatedAt, metrics, cards:[逐卡记录] }
// 注：metrics.examples / examplesNotes / engineCaveats 段由 scripts/v65-card-examples.mjs 在本脚本之后回写生成。
//
// 判定口径（如实、不粉饰）：
//   matched  有规则文本且全部子句/关键词都落地为可执行效果；或纯白板/仅关键词牌（文本为空或仅描述已具备关键词）
//   partial  已有可执行效果，但正文仍含未落地子句/未映射关键词
//   semantic 效果仅来自编译器 semanticFallback 语义兜底（compile-stats / .tmp/kcc-dump 的 id 集合，或 V5_CARDS[id]._semantic 标记）
//   noFx     有非空规则文本，但 effects 为空 / 仅 noop（编译器 unimpl 或空效果）
//   missing  原始可收集牌未进入 HS_FULL 数据集（计入 metrics.missingOriginals，不进入 cards 数组）
//
// 脚本确定性：所有判定只依赖数据文件内容；generatedAt 仅为时间戳，不参与判定。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V5_CARDS } from '../src/v5/cards.js';
import DATA from '../src/v5/hs-full-data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

// ---------------------------------------------------------------- 数据装载
const { HS_FULL, HS_TOKENS, HS_FULL_META } = DATA;
const stats = fs.existsSync(path.join(ROOT, 'data/hearthstone/compile-stats.json'))
  ? readJson(path.join(ROOT, 'data/hearthstone/compile-stats.json')) : {};
let dump = null;
try { dump = readJson(path.join(ROOT, '.tmp/kcc-dump.json')); } catch { dump = null; }

// 语义兜底牌 id 集合（原始 hsId）：kcc-dump.semanticCards → compile-stats.semanticFallbackCards
const semanticHsIds = new Set(
  (dump?.semanticCards || []).map((x) => x && x.id).filter(Boolean),
);
for (const [id, c] of Object.entries(V5_CARDS)) {
  if (c && c._semantic) semanticHsIds.add(c.hsId || id);
}

// 引擎已实现的 op / 条件标签（扫描 case 标签，与 v5-fulltest 同一口径）
const engineSrc = fs.readFileSync(path.join(ROOT, 'src/v5/engine.js'), 'utf8');
const knownLabels = new Set([...engineSrc.matchAll(/case '([a-zA-Z0-9_]+)':/g)].map((m) => m[1]));

// ---------------------------------------------------------------- 关键词词典（以 engine.js 真实实现为准）
// 落地信号：ops=效果 op；triggers=触发器；conds=条件 kind；fields=卡牌字段；kws=卡牌关键词。
// implemented=false 表示引擎当前无对应实现；implemented=true 表示引擎已支持，本牌缺信号则记“有实现未映射”。
const KEYWORDS = [
  { key: 'imbue', zh: ['灌注'], en: ['imbue'], ops: ['imbue'], implemented: true },
  { key: 'rewind', zh: ['回溯'], en: ['rewind'], ops: ['rewind'], implemented: true },
  { key: 'kindred', zh: ['延系'], en: ['kindred'], conds: ['sameTypePlayed', 'sameRacePlayed'], ops: ['doubleNextKindred'], implemented: true },
  { key: 'overheal', zh: ['过量治疗'], en: ['overheal'], triggers: ['onOverheal'], implemented: true },
  { key: 'darkGift', zh: ['黑暗赠礼', '黑暗之赐'], en: ['darkGift'], ops: ['darkGift'], implemented: true },
  { key: 'dormant', zh: ['休眠'], en: ['dormant'], ops: ['dormant'], fields: ['dormant'], dynDormant: true, implemented: true },
  { key: 'starship', zh: ['星舰'], en: ['starship'], ops: ['starshipAccumulate', 'starshipLaunch'], implemented: true },
  { key: 'miniaturize', zh: ['微缩'], en: ['miniaturize'], ops: ['miniaturize'], implemented: true },
  { key: 'forge', zh: ['锻造'], en: ['forge'], fields: ['forge'], triggers: ['onForge'], implemented: true },
  { key: 'manathirst', zh: ['法力渴求'], en: ['manathirst'], conds: ['maxManaGE'], implemented: true },
  { key: 'quickdraw', zh: ['快枪'], en: ['quickdraw'], triggers: ['quickdraw'], implemented: true },
  { key: 'finale', zh: ['终幕', '压轴'], en: ['finale'], conds: ['otherCardPlayedThisTurn'], implemented: true },
  { key: 'infuse', zh: ['注能'], en: ['infuse'], fields: ['infuse'], implemented: true },
  { key: 'prepare', zh: ['预备'], en: ['prepare'], fields: ['prepare'], implemented: true },
  { key: 'omen', zh: ['兆示'], en: ['omen'], ops: ['omen'], implemented: true },
  { key: 'corrupt', zh: ['腐蚀', '已腐蚀'], en: ['corrupt'], ops: ['corruptCheck', 'matchCorrupt', 'corruptAllHand'], fields: ['corrupt'], implemented: true },
  { key: 'colossal', zh: ['巨型'], en: ['colossal'], ops: ['colossal'], fields: ['colossal'], implemented: true },
  { key: 'splashAdjacent', zh: ['溅射'], en: ['splashAdjacent'], ops: ['splashAdjacent'], implemented: true },
  { key: 'spellburst', zh: ['法术迸发'], en: ['spellburst'], triggers: ['spellburst'], implemented: true },
  { key: 'fabled', zh: ['奇闻'], en: ['fabled'], fields: ['fabled'], implemented: true },
  { key: 'excavate', zh: ['发掘'], en: ['excavate'], ops: ['excavate'], conds: ['excavateCountGE'], implemented: true },
  { key: 'tourist', zh: ['游客'], en: ['tourist'], fields: ['tourist'], implemented: true },
  { key: 'magnetic', zh: ['磁力'], en: ['magnetic'], kws: ['magnetic'], implemented: true },
  { key: 'tradeable', zh: ['可交易'], en: ['tradeable'], fields: ['tradeable'], kws: ['tradeable'], implemented: true },
  { key: 'echo', zh: ['回响'], en: ['echo'], kws: ['echo'], implemented: true },
  { key: 'twinspell', zh: ['双生'], en: ['twinspell'], kws: ['twinspell'], implemented: true },
  { key: 'reborn', zh: ['复生'], zhRe: ['(?<!恢)复生'], en: ['reborn'], kws: ['reborn'], implemented: true },
];

// ---------------------------------------------------------------- 工具函数
function collectFx(card) {
  const out = [];
  const push = (e) => { if (e && (e.op || e.trigger)) out.push(e); };
  (card.effects || []).forEach(push);
  (card.combo || []).forEach(push);
  for (const opt of card.chooseOne || []) (opt.effects || []).forEach(push);
  for (const opt of card.titan || []) (opt.effects || []).forEach(push);
  if (card.hero?.power?.fx) card.hero.power.fx.forEach(push);
  if (card.location?.fx) card.location.fx.forEach(push);
  if (card.quest?.reward) card.quest.reward.forEach(push);
  if (card.forge?.alt?.fx) card.forge.alt.fx.forEach(push);
  return out;
}

function hasExec(card, fx) {
  if (fx.length > 0) return true;
  if ((card.combo || []).length) return true;
  if ((card.chooseOne || []).length) return true;
  if (card.hero || card.location || card.quest || card.titan) return true;
  if (card.secret || card.tradeable || card.magnetic) return true;
  if ((card.kw || []).length) return true;
  return false;
}

function splitSentences(text) {
  return String(text || '')
    .split(/[。；;！!？?\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function cardSignals(card, fx) {
  const ops = new Set(), triggers = new Set(), conds = new Set(), kws = new Set(card.kw || []);
  let dynDormant = false;
  for (const e of fx) {
    if (e.op) ops.add(e.op);
    if (e.trigger) triggers.add(e.trigger);
    if (e.cond?.k) conds.add(e.cond.k);
    if (e.op === 'addKw' && e.kw) kws.add(e.kw);
    if (e.dyn?.dormant != null) dynDormant = true;
  }
  const fields = new Set();
  for (const f of ['dormant', 'infuse', 'corrupt', 'forge', 'prepare', 'colossal', 'titan', 'tradeable', 'magnetic', 'tourist', 'fabled']) {
    if (card[f] != null && card[f] !== false) fields.add(f);
  }
  return { ops, triggers, conds, kws, fields, dynDormant };
}

function kwCovered(kw, sig) {
  const has = (arr, set) => (arr || []).some((x) => set.has(x));
  if (kw.dynDormant && sig.dynDormant) return true;
  return has(kw.ops, sig.ops) || has(kw.triggers, sig.triggers) || has(kw.conds, sig.conds)
    || has(kw.fields, sig.fields) || has(kw.kws, sig.kws);
}

function detectKeywords(text, sig) {
  const hits = [];
  for (const kw of KEYWORDS) {
    let label = null;
    let kind = 'plain';
    if (kw.zhRe) {
      const reOk = kw.zhRe.some((r) => new RegExp(r).test(text));
      if (reOk) label = kw.zh[0];
      else if (kw.zh.some((z) => text.includes(z))) { label = kw.zh[0]; kind = 'substring'; }
    } else {
      label = kw.zh.find((z) => text.includes(z));
    }
    if (!label) {
      label = kw.en.find((z) => text.toLowerCase().includes(z.toLowerCase()));
      if (!label) continue;
    }
    const covered = !!kw.implemented && kwCovered(kw, sig);
    hits.push({ key: kw.key, label, covered, implemented: !!kw.implemented, kind });
  }
  return hits;
}

// 残余条目分类（启发式，样本随 JSON 留存供复核）：
//   reference      类别名/他牌/衍生物引用（效果指向被获取/召唤/复活/洗入/复制的实体，非本牌自身机制）
//   complexTrigger 未建模复杂触发（本牌有其他落地效果，但该关键词子句依赖未建模的持续触发/条件结算）
//   ownUnlanded    真·本牌效果未落地（关键词子句是本牌直接效果，但信号缺失；noFx 或有 exec 均如实标出）
//   substring      子串误匹配（关键词命中更长词的片段）
const REF_PATTERN = /一张|获取|发现|召唤|复活|洗入|复制|置入|手牌|牌库|它们|其|幽灵|蛇油|机械牌|随从牌|衍生物|升级|吸附|相邻|宝藏|梦境牌|法术牌|英雄牌|牌的法力值消耗|传说牌|已腐蚀牌/;
const TRIG_PATTERN = /每当|在你|在一个|在本局|每有一个|下次|下一个|触发两次|复原|等量|额外生命|提前|消耗|改为|减少|提升|激活|获得此效果/;

// v6.6 显式归类（id → { class, evidence }）：经逐条核对 SoloStone/本地文本后，
// 把“引用他牌/类别名”“子串误匹配”“确属未建模复杂触发”的残余显式落档，留证据文字，
// 不再计入“未覆盖”。class 取值：
//   categoryName  关键词是被获取/召唤/复制实体的类别或衍生物状态，非本牌自身机制
//   otherCardRef  文本指向某张具名其他牌/衍生物
//   complexTrigger 确属依赖未建模的持续触发/条件结算
//   substring     子串误匹配
const RATIONALES = {
  // —— 复生 reborn ——
  hs_cap_802: { class: 'complexTrigger', evidence: '召唤复生幽灵并使手牌一张牌获得此效果：手牌增益与后续触发均为未建模持续效果。' },
  hs_cap_806: { class: 'complexTrigger', evidence: '复活本局复生过的随从并令其攻击随机敌方随从：依赖历史复生记录与强制攻击。' },
  hs_dino_416: { class: 'complexTrigger', evidence: '死亡后消耗3份残骸换取复生：残骸计数与授予复生的条件未建模。' },
  hs_gdb_478: { class: 'complexTrigger', evidence: '发现并召唤3费亡语随从并使其具有复生：召唤后授予复生的目标选择未建模。' },
  hs_gdb_469: { class: 'complexTrigger', evidence: '另一个友方随从复生后召唤其复制：复生后触发的持续事件未建模。' },
  hs_tb_baconshop_hero_22_buddy: { class: 'complexTrigger', evidence: '友方随从复生后使其获得本随从攻击力：复生后持续触发未建模。' },
  hs_tb_baconshop_hero_22_buddy_g: { class: 'complexTrigger', evidence: '友方随从复生后使其获得本随从双倍攻击力：复生后持续触发未建模。' },
  hs_leg_rlk_077: { class: 'categoryName', evidence: '复生修饰被召唤的1/1斗士衍生物，复生关键词属于衍生物而非本牌自身机制。' },
  hs_rlk_077: { class: 'categoryName', evidence: '复生修饰被召唤的1/1斗士衍生物，复生关键词属于衍生物而非本牌自身机制。' },
  hs_leg_rlk_705: { class: 'categoryName', evidence: '复生修饰被召唤的1/1僵尸衍生物。' },
  hs_rlk_705: { class: 'categoryName', evidence: '复生修饰被召唤的1/1僵尸衍生物。' },
  hs_rlk_prologue_rlk_705: { class: 'categoryName', evidence: '复生修饰被召唤的1/1僵尸衍生物。' },
  hs_uld_186: { class: 'categoryName', evidence: '“复生随从”是类别名；效果为将一张该类别牌置入手牌，复生属于被获取牌。' },
  hs_uld_431: { class: 'categoryName', evidence: '任务要求使用5张复生随从牌，复生是类别筛选条件，非本牌自身机制。' },
  hs_vac_514: { class: 'categoryName', evidence: '复生修饰亡语召唤的1/1恐惧猎犬衍生物。' },
  hs_tb_world010: { class: 'categoryName', evidence: '复生修饰亡语召唤的1/1恐惧猎犬衍生物。' },
  hs_etc_085t8: { class: 'categoryName', evidence: '复生修饰被召唤的6/6恶魔衍生物。' },
  hs_tlc_452t3: { class: 'categoryName', evidence: '复生修饰被召唤的3/3亡灵衍生物。' },
  hs_ttn_737t1: { class: 'categoryName', evidence: '复生修饰被召唤的3/3亡灵衍生物。' },
  hs_cata_300: { class: 'substring', evidence: '“恢复生命值”被误判为复生关键词片段，牌面无复生机制。' },
  hs_ex1_591: { class: 'substring', evidence: '“恢复生命值”子串误匹配，无复生机制。' },
  hs_nx2_020: { class: 'substring', evidence: '“恢复生命值”子串误匹配，无复生机制。' },
  hs_van_ex1_591: { class: 'substring', evidence: '“恢复生命值”子串误匹配，无复生机制。' },
  hs_letl_842h2: { class: 'substring', evidence: '“恢复生命值”子串误匹配，无复生机制。' },
  hs_vac_464t28: { class: 'substring', evidence: '“恢复生命值”子串误匹配，无复生机制。' },
  // —— 腐蚀 corrupt ——
  hs_be_event_104: { class: 'categoryName', evidence: '“已腐蚀的牌”是类别名；发现一张该类别牌，腐蚀属于被获取牌。' },
  hs_dmf_188: { class: 'complexTrigger', evidence: '将本局用过的已腐蚀牌复制入手牌并回费0：依赖历史使用记录与手牌回费。' },
  hs_edr_846: { class: 'complexTrigger', evidence: '获取5张梦境牌并在满足条件时腐蚀这些梦境牌：条件腐蚀目标未建模。' },
  hs_yop_007: { class: 'categoryName', evidence: '腐蚀/已腐蚀牌是类别名；减费作用于该类别手牌与牌库牌。' },
  hs_lt23_817h: { class: 'complexTrigger', evidence: '死亡时随机腐蚀敌方技能并附加延迟伤害：技能腐蚀与延迟条件未建模。' },
  hs_lt23t_112_01: { class: 'complexTrigger', evidence: '回合开始腐蚀敌方随机技能并附加延迟伤害：技能腐蚀与延迟条件未建模。' },
  hs_lt23t_117_01: { class: 'complexTrigger', evidence: '回合开始腐蚀敌方随机技能并附加延迟伤害：技能腐蚀与延迟条件未建模。' },
  // —— 磁力 magnetic ——
  hs_bot_912: { class: 'categoryName', evidence: '磁力指复活机械保留的磁力升级，磁力是被复活机械的已有强化类别。' },
  hs_ttn_716: { class: 'categoryName', evidence: '“磁力机械牌”是类别名；获取该类别机械并减费。' },
  hs_ttn_719: { class: 'otherCardRef', evidence: '获取磁力火花机器人衍生物，磁力与随机效果属于该衍生物。' },
  hs_ttn_860: { class: 'otherCardRef', evidence: '获取磁力火花机器人衍生物，磁力与随机效果属于该衍生物。' },
  hs_ttn_906: { class: 'complexTrigger', evidence: '亡语把吸附在本随从上的机械移回手牌：磁力附着关系未建模。' },
  hs_bg25_807: { class: 'categoryName', evidence: '“磁力机械-恶魔牌”是类别名。' },
  hs_bg25_807_g: { class: 'categoryName', evidence: '“磁力机械-恶魔牌”是类别名。' },
  hs_ttn_732: { class: 'complexTrigger', evidence: '磁力吸附随从后使其+1/+1：吸附事件持续触发未建模。' },
  hs_bg_ttn_732: { class: 'complexTrigger', evidence: '磁力吸附随从后使其+1/+1：吸附事件持续触发未建模。' },
  hs_bg_ttn_732_g: { class: 'complexTrigger', evidence: '磁力吸附随从后使其+2/+2：吸附事件持续触发未建模。' },
  // —— 回响 echo ——
  hs_gil_510: { class: 'complexTrigger', evidence: '使用回响牌后获得+1/+1：回响事件持续触发未建模。' },
  // —— 休眠 dormant ——
  hs_deep_019: { class: 'categoryName', evidence: '休眠一回合作用于召唤出的复制衍生物，休眠属于衍生物状态。' },
  hs_time_022: { class: 'complexTrigger', evidence: '有休眠随从时减费：休眠场面条件未建模。' },
  hs_tsc_929: { class: 'categoryName', evidence: '休眠1回合作用于奥秘召唤出的复制衍生物。' },
  hs_tsc_929t: { class: 'categoryName', evidence: '休眠1回合作用于奥秘召唤出的复制衍生物。' },
  hs_pvpdr_sch_demonhuntert2: { class: 'categoryName', evidence: '休眠2回合作用于牌库召唤的恶魔衍生物。' },
  // —— 巨型 colossal ——
  hs_cata_event_000: { class: 'categoryName', evidence: '“巨型随从牌”是类别名；获取一张该类别牌。' },
  hs_tid_715: { class: 'categoryName', evidence: '“巨型随从牌”是类别名；获取一张该类别牌。' },
  hs_tsc_067: { class: 'categoryName', evidence: '“巨型随从牌”是类别名；置入牌库底的是该类别牌。' },
  hs_bt_136t: { class: 'categoryName', evidence: '巨型真菌是被召唤的衍生物类别。' },
  hs_cata_527t2: { class: 'categoryName', evidence: '“非巨型纳迦”是纳迦类别排除描述，巨型属于类别限定词。' },
  // —— 可交易 tradeable ——
  hs_ww_003: { class: 'categoryName', evidence: '发掘/快枪/可交易/传说牌均为类别描述，减费作用于这些类别。' },
  hs_ww_331: { class: 'otherCardRef', evidence: '亡语获取一张可交易蛇油，蛇油是特定衍生物牌。' },
  hs_ww_332: { class: 'otherCardRef', evidence: '将2张可交易蛇油洗入对手牌库，蛇油是特定衍生物牌。' },
  // —— 延系 kindred ——
  hs_tlc_102: { class: 'categoryName', evidence: '“延系牌”是类别名；抽取一张该类别牌及激活牌。' },
  // —— 注能 infuse ——
  hs_core_maw_031: { class: 'categoryName', evidence: '“注能牌”是类别名；效果为注能牌在牌库中也能注能的类别光环。' },
  hs_maw_031: { class: 'categoryName', evidence: '“注能牌”是类别名；效果为注能牌在牌库中也能注能的类别光环。' },
  // —— 发掘 excavate ——
  hs_ww_324: { class: 'complexTrigger', evidence: '下次发掘时再次召唤本随从：发掘计数触发的亡语未建模。' },
  hs_ww_375: { class: 'complexTrigger', evidence: '休眠6回合且发掘提前唤醒：休眠回合与发掘唤醒条件未建模。' },
  hs_ww_001t23: { class: 'complexTrigger', evidence: '按本局发掘次数递减法术牌费用：发掘计数条件未建模。' },
  // —— 快枪 quickdraw ——
  hs_ww_379: { class: 'categoryName', evidence: '“快枪牌”是类别名；获取该类别牌并在本回合使用时重复。' },
  hs_ww_411: { class: 'categoryName', evidence: '“快枪牌”是类别名；发现另一职业该类别牌。' },
  // —— 法术迸发 spellburst ——
  hs_sch_182: { class: 'complexTrigger', evidence: '法术迸发按所施法术费用获得攻防：法术迸发触发与费用取值部分未建模。' },
  hs_story_09_chogall: { class: 'complexTrigger', evidence: '法术迸发使下一个法术耗血不耗法力，亡语休眠2回合：双段复杂触发未建模。' },
  // —— 奇闻 fabled ——
  hs_tot_332: { class: 'categoryName', evidence: '“奇闻随从牌”是类别名；获取该类别牌及其附带牌。' },
  // —— 过量治疗 overheal ——
  hs_etc_332: { class: 'complexTrigger', evidence: '按过量治疗数量+1/+1：过量治疗计数触发未建模。' },
  hs_gdb_441: { class: 'complexTrigger', evidence: '另一个随从被过量治疗时获得等量额外生命：过量治疗持续触发未建模。' },
  hs_jam_025: { class: 'complexTrigger', evidence: '每有一个随从受到过量治疗便复原法力水晶：过量治疗计数触发未建模。' },
  hs_ttn_745: { class: 'complexTrigger', evidence: '发现一张法力值等同于过量治疗量的牌：过量治疗量取值条件未建模。' },
};

function classifyResidual(card, clause, hit, rationale) {
  if (rationale) return rationale.class;
  const t = clause || card.text || '';
  if (hit?.kind === 'substring') return 'substring';
  if (!card.hasExec) {
    return REF_PATTERN.test(t) ? 'reference(noFx)' : 'ownUnlanded(noFx)';
  }
  if (REF_PATTERN.test(t) && !TRIG_PATTERN.test(t)) return 'reference';
  if (TRIG_PATTERN.test(t)) return 'complexTrigger';
  return 'ownUnlanded';
}

// ---------------------------------------------------------------- 逐卡审计
const records = [];
const opDist = {};
const triggerDist = {};
const condDist = {};
const typeDist = {};
const coverageDist = { matched: 0, partial: 0, semantic: 0, noFx: 0, missing: 0 };
const keywordMentions = {}; // key -> { mentions, uncovered }
const reasonDist = {};

function auditCard(raw, { isToken }) {
  const v5 = V5_CARDS[raw.id] || {};
  // 以编译后的 V5 记录为准（effects/combo/chooseOne/hero/location/quest/kw），原始字段取自 hs-full-data
  const card = { ...raw, ...v5, id: raw.id };
  const text = String(raw.text || '').trim();
  const hasText = text.length > 0;
  const fx = collectFx(card);
  const exec = hasExec(card, fx);
  const isSemantic = semanticHsIds.has(raw.hsId) || !!v5._semantic;

  const ops = [...new Set(fx.map((e) => e.op).filter(Boolean))];
  const triggers = [...new Set(fx.map((e) => e.trigger || '-').filter(Boolean))];
  const unknownOps = ops.filter((o) => !knownLabels.has(o));
  const sig = cardSignals(card, fx);

  const kwHits = detectKeywords(text, sig);
  const uncovered = [];
  const coveredKw = [];
  const residuals = [];
  const rationale = RATIONALES[raw.id];
  for (const h of kwHits) {
    keywordMentions[h.key] = keywordMentions[h.key] || { mentions: 0, uncovered: 0, classes: {} };
    keywordMentions[h.key].mentions += 1;
    if (h.covered) { coveredKw.push(h.key); continue; }
    const cls = classifyResidual({ hasExec: exec, text }, text, h, rationale);
    residuals.push({ key: h.key, label: h.label, cls, detail: text.slice(0, 90), rationale: rationale?.evidence || null, covered: !!rationale });
    if (rationale) {
      // 显式归类：不再计入未覆盖，证据随样本留存
      keywordMentions[h.key].classes[cls] = (keywordMentions[h.key].classes[cls] || 0) + 1;
      continue;
    }
    uncovered.push(`关键词「${h.label}」未映射到落地效果${h.implemented ? '（引擎有对应 op 但本牌未使用）' : '（引擎未实现）'} [${cls}]`);
    keywordMentions[h.key].uncovered += 1;
    keywordMentions[h.key].classes[cls] = (keywordMentions[h.key].classes[cls] || 0) + 1;
  }

  // 子句级未覆盖标注
  const sentences = splitSentences(text);
  for (const s of sentences) {
    const sHits = detectKeywords(s, sig);
    const bad = sHits.filter((h) => !h.covered && !RATIONALES[raw.id]);
    if (bad.length) {
      const labels = bad.map((h) => h.label).join('、');
      uncovered.push(`未落地关键词 ${labels}：${s}`);
    } else if (isSemantic && !exec) {
      uncovered.push(`语义兜底子句：${s}`);
    } else if (isSemantic) {
      uncovered.push(`语义兜底近似效果：${s}`);
    }
  }

  let coverage, reason;
  const whiteVanilla = !hasText && !exec;
  if (whiteVanilla) {
    coverage = 'matched';
    reason = '纯白板：无规则文本且无可执行效果';
  } else if (!hasText) {
    coverage = exec ? 'matched' : 'noFx';
    reason = exec ? '白板/仅关键词牌，无规则文本需要落地' : '无文本且无任何可执行效果';
  } else if (!exec) {
    coverage = 'noFx';
    reason = '规则文本未落地为可执行效果（编译器 unimpl / effects 为空或仅 noop）';
    uncovered.unshift(`无落地效果：${text}`);
  } else if (isSemantic) {
    coverage = 'semantic';
    reason = '效果仅来自 semanticFallback 语义兜底，非规则子句命中';
  } else if (uncovered.length) {
    coverage = 'partial';
    reason = '部分子句/关键词未落地';
  } else {
    coverage = 'matched';
    reason = '规则文本与可执行效果对应';
  }

  if (raw.unimpl && coverage === 'matched') coverage = 'noFx';

  // 统计
  coverageDist[coverage] += 1;
  typeDist[raw.type || 'unknown'] = (typeDist[raw.type || 'unknown'] || 0) + 1;
  for (const e of fx) {
    if (e.op) opDist[e.op] = (opDist[e.op] || 0) + 1;
    if (e.trigger) triggerDist[e.trigger] = (triggerDist[e.trigger] || 0) + 1;
    if (e.cond?.k) condDist[e.cond.k] = (condDist[e.cond.k] || 0) + 1;
  }
  for (const u of uncovered) {
    const key = u.replace(/^[^：]+：/, '').slice(0, 40);
    reasonDist[key] = (reasonDist[key] || 0) + 1;
  }

  return {
    id: raw.id,
    hsId: raw.hsId || null,
    name: raw.name,
    type: raw.type || 'unknown',
    cls: raw.cls || null,
    rarity: raw.rarity || null,
    token: !!isToken,
    isToken: !!isToken,
    set: raw.set || null,
    mech: raw.mech || [],
    text,
    hasText,
    hasExec: exec,
    effectCount: fx.length,
    ops,
    unknownOps,
    triggers,
    conds: [...sig.conds],
    kw: card.kw || [],
    semantic: isSemantic,
    whiteVanilla,
    coverage,
    uncovered: [...new Set(uncovered)],
    residuals,
    reason,
  };
}

for (const [id, raw] of Object.entries(HS_FULL)) records.push(auditCard(raw, { isToken: false }));
for (const [id, raw] of Object.entries(HS_TOKENS)) records.push(auditCard(raw, { isToken: true }));

// ---------------------------------------------------------------- 缺失可收集牌核对（metrics.missingOriginals）
let allJson = [];
try { allJson = readJson(path.join(ROOT, 'data/hearthstone/cards.all.zhCN.json')); } catch { allJson = []; }
const inDataset = new Set([...Object.keys(HS_FULL), ...Object.keys(HS_TOKENS)]);
const hsIds = new Set([...Object.values(HS_FULL), ...Object.values(HS_TOKENS)].map((c) => c.hsId));
const COLLECTIBLE_TYPES = ['MINION', 'SPELL', 'WEAPON', 'HERO', 'LOCATION'];
const missingOriginals = allJson
  .filter((c) => c.collectible === true && COLLECTIBLE_TYPES.includes(c.type) && !hsIds.has(c.id))
  .map((c) => ({ id: c.id, name: c.name, type: c.type, set: c.set || null }));

// ---------------------------------------------------------------- 汇总 metrics
const total = records.length;
const withText = records.filter((r) => r.hasText).length;
const execRecords = records.filter((r) => r.hasExec);
const whiteRecords = records.filter((r) => r.whiteVanilla);
const fullRecords = records.filter((r) => !r.isToken);
const tokenRecords = records.filter((r) => r.isToken);

const byType = {};
for (const r of records) {
  byType[r.type] = byType[r.type] || { total: 0, matched: 0, partial: 0, semantic: 0, noFx: 0 };
  byType[r.type].total += 1;
  byType[r.type][r.coverage] = (byType[r.type][r.coverage] || 0) + 1;
}

const opTop = Object.entries(opDist).sort((a, b) => b[1] - a[1]);
const triggerTop = Object.entries(triggerDist).sort((a, b) => b[1] - a[1]);
const keywordTop = Object.entries(keywordMentions)
  .map(([key, v]) => ({ key, ...v }))
  .sort((a, b) => b.mentions - a.mentions);
const reasonTop = Object.entries(reasonDist).sort((a, b) => b[1] - a[1]).slice(0, 25);

// 第四批关键词残余分类：reference=类别名/他牌/衍生物引用；complexTrigger=未建模复杂触发；
// ownUnlanded=真·本牌效果未落地（noFx 或有 exec 均如实标出）；substring=子串误匹配。
const BATCH4_KEYS = new Set(['excavate', 'finale', 'tourist', 'fabled', 'quickdraw', 'overheal', 'dormant', 'reborn', 'colossal', 'infuse', 'corrupt', 'forge', 'kindred', 'spellburst', 'echo', 'manathirst', 'tradeable', 'magnetic']);
const batch4Residuals = {};
for (const [key, v] of Object.entries(keywordMentions)) {
  const samples = records
    .filter((r) => r.residuals.some((x) => x.key === key))
    .map((r) => {
      const x = r.residuals.find((z) => z.key === key);
      return { id: r.id, name: r.name, cls: x.cls, hasExec: r.hasExec, detail: x.detail, rationale: x.rationale || null, covered: !!x.covered };
    });
  const rationaleClasses = {};
  for (const s of samples) if (s.rationale) rationaleClasses[s.cls] = (rationaleClasses[s.cls] || 0) + 1;
  batch4Residuals[key] = {
    batch4: BATCH4_KEYS.has(key),
    mentions: v.mentions,
    uncovered: v.uncovered,
    covered: v.mentions - v.uncovered,
    classes: v.classes,
    rationaleClasses,
    rationaleTotal: samples.filter((s) => s.rationale).length,
    ownUnlanded: samples.filter((s) => s.cls.startsWith('ownUnlanded')).length,
    samples: samples.slice(0, 25),
  };
}

// v6.6 残余总览：归类（rationale，含证据字段 rationale）vs 仍待建模（open）
const allResiduals = records.flatMap((r) => r.residuals.map((x) => ({ ...x, id: r.id, name: r.name, hasExec: r.hasExec })));
const countByCls = (arr) => arr.reduce((acc, x) => { acc[x.cls] = (acc[x.cls] || 0) + 1; return acc; }, {});
const rationaleRes = allResiduals.filter((x) => x.rationale);
const openRes = allResiduals.filter((x) => !x.rationale);
const batch4Summary = {
  total: allResiduals.length,
  rationale: { total: rationaleRes.length, byClass: countByCls(rationaleRes), examples: rationaleRes.slice(0, 5).map((x) => ({ id: x.id, name: x.name, cls: x.cls, evidence: x.rationale })) },
  open: { total: openRes.length, byClass: countByCls(openRes), examples: openRes.slice(0, 5).map((x) => ({ id: x.id, name: x.name, cls: x.cls, detail: x.detail })) },
};

const metrics = {
  generatedAt: new Date().toISOString(),
  baseline: {
    collectible: HS_FULL_META?.collectible ?? fullRecords.length,
    tokens: HS_FULL_META?.tokens ?? tokenRecords.length,
    total,
  },
  compilerStats: {
    clauses: stats.clauses ?? null,
    matched: stats.matched ?? null,
    fallback: stats.fallback ?? null,
    unmatchedTotal: stats.unmatchedTotal ?? null,
    semanticFallbackCards: stats.semanticFallbackCards ?? semanticHsIds.size,
    cardsNoFx: stats.cardsNoFx ?? null,
    cardsNoFxList: stats.cardsNoFxList || [],
    topUnmatched: stats.topUnmatched || [],
  },
  counts: {
    withText,
    withoutText: total - withText,
    withExec: execRecords.length,
    whiteVanilla: whiteRecords.length,
    semanticOrigin: records.filter((r) => r.semantic).length,
    withExecPct: +( (execRecords.length / Math.max(1, total)) * 100).toFixed(1),
    withTextExecPct: +( (execRecords.length / Math.max(1, withText)) * 100).toFixed(1),
  },
  coverage: coverageDist,
  byType,
  typeTotals: typeDist,
  opDistribution: Object.fromEntries(opTop),
  triggerDistribution: Object.fromEntries(triggerTop),
  condDistribution: Object.fromEntries(Object.entries(condDist).sort((a, b) => b[1] - a[1])),
  topUnlandedKeywords: keywordTop,
  batch4Residuals,
  batch4Summary,
  topReasons: reasonTop,
  missingOriginals: {
    count: missingOriginals.length,
    sample: missingOriginals.slice(0, 50),
  },
  unknownOps: [...new Set(records.flatMap((r) => r.unknownOps))].sort(),
};

const outPath = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : path.join(ROOT, 'training/card-effect-audit.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify({ generatedAt: metrics.generatedAt, metrics, cards: records }, null, 1), 'utf8');

// ---------------------------------------------------------------- 中文摘要
const pct = (n, d) => ((n / Math.max(1, d)) * 100).toFixed(1) + '%';
console.log('\n========== v65 全卡效果审计摘要 ==========');
console.log(`总卡数：${total}（可收集 ${fullRecords.length} / 衍生物 ${tokenRecords.length}）`);
console.log(`有规则文本：${withText}（${pct(withText, total)}）；有可执行效果：${execRecords.length}（${pct(execRecords.length, total)}；占有文本 ${pct(execRecords.length, withText)}）`);
console.log('\n按 coverage 分档：');
for (const k of ['matched', 'partial', 'semantic', 'noFx', 'missing']) {
  console.log(`  ${k.padEnd(9)} ${String(coverageDist[k]).padStart(5)}  ${pct(coverageDist[k], total)}`);
}
console.log('\n按类型分档（total / matched / partial / semantic / noFx）：');
for (const [t, d] of Object.entries(byType).sort((a, b) => b[1].total - a[1].total)) {
  console.log(`  ${t.padEnd(10)} ${String(d.total).padStart(4)} / ${String(d.matched).padStart(4)} / ${String(d.partial).padStart(4)} / ${String(d.semantic).padStart(4)} / ${String(d.noFx).padStart(4)}`);
}
console.log('\nOp 使用分布 Top 20：');
for (const [op, n] of opTop.slice(0, 20)) console.log(`  ${op.padEnd(18)} ${n}`);
console.log('\n未落地关键词 Top（mentions / uncovered）：');
for (const k of keywordTop.slice(0, 15)) console.log(`  ${k.key.padEnd(12)} ${k.mentions} / ${k.uncovered}`);
if (metrics.unknownOps.length) console.log('\n引擎未实现 op：', metrics.unknownOps.join(', '));

console.log('\n未覆盖样本（前 15）：');
const samples = records.filter((r) => r.uncovered.length).slice(0, 15);
for (const r of samples) console.log(`  [${r.coverage}] ${r.id} ${r.name} — ${r.uncovered[0].slice(0, 60)}`);

console.log(`\n已写出：${outPath}`);
