// KAMIDAI v7.8 · 跨引擎规则校准合并（SoloStone 自研 / TavernLab Fireplace / SabberStone-Modern）
//
// 读取：
//   · training/v78-open/internal-calibration.json（自研 SoloStone 静态矩阵 + 动态普查 + 抽样关键卡）
//   · .tmp/opensource-v77/tavern-matchup-v78-cal.json（Fireplace 实测一局，含阶段/played/类映射）
//   · .tmp/opensource-v77/modern-oracle/smoke-report.json（Modern Lab 观测面 + 一局 62 决策）
// 输出：training/v78-open/rule-calibration.json
//
// 口径声明：本合并是“机制覆盖 + 观测面 + 实测对局证据”层级的校准；跨引擎逐卡结算一致性
// （同一张卡在两引擎触发/数值/召唤结果完全一致）尚未执行，已在 mismatches 中如实标注。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const V78_DIR = __dirname;
const TMP = path.join(ROOT, '.tmp', 'opensource-v77');

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

const internal = readJson(path.join(V78_DIR, 'internal-calibration.json'), {});
const tavern = readJson(path.join(TMP, 'tavern-matchup-v78-cal.json'), {});
const modern = readJson(path.join(TMP, 'modern-oracle', 'smoke-report.json'), {});

// ---------------------------------------------------------------- 机制覆盖对照
// soloStone: 自研引擎 kw/触发字段；fireplace: observation.py 已投影字段；modern: Lab PlayerView/Board 投影面。

const MECHANICS = [
  { key: 'taunt', soloStone: 'kw.taunt', fireplace: 'obs.taunt', modern: 'FriendlyBoard/OpponentBoard 嘲讽标记', evidence: 'Fireplace 实测局棋盘普查；SoloStone 8 局 boardCensusAgg taunt=19' },
  { key: 'charge', soloStone: 'kw.charge', fireplace: 'obs.charge', modern: 'Board 冲锋标记', evidence: '观测面存在；逐卡结算未 diff' },
  { key: 'rush', soloStone: 'kw.rush', fireplace: 'obs.rush', modern: 'Board 突袭标记', evidence: '观测面存在；逐卡结算未 diff' },
  { key: 'windfury', soloStone: 'kw.windfury', fireplace: 'obs.windfury', modern: 'Board 风怒标记', evidence: '观测面存在；逐卡结算未 diff' },
  { key: 'divineShield', soloStone: 'kw.divineShield', fireplace: 'obs.divine_shield', modern: 'Board 圣盾标记', evidence: '观测面存在；逐卡结算未 diff' },
  { key: 'lifesteal', soloStone: 'kw.lifesteal', fireplace: 'obs.lifesteal', modern: 'Board 吸血标记', evidence: 'SoloStone 8 局 boardCensusAgg lifesteal=1；观测面存在' },
  { key: 'poisonous', soloStone: 'kw.poisonous', fireplace: 'obs.poisonous', modern: 'Board 剧毒标记', evidence: '观测面存在；逐卡结算未 diff' },
  { key: 'stealth', soloStone: 'kw.stealth', fireplace: 'obs.stealthed', modern: 'Board 潜行标记', evidence: '观测面存在；逐卡结算未 diff' },
  { key: 'reborn', soloStone: 'kw.reborn', fireplace: 'obs.reborn', modern: 'Board 复生标记', evidence: 'SoloStone boardCensusAgg reborn=1；观测面存在' },
  { key: 'freeze', soloStone: 'kw.frozen', fireplace: 'obs.frozen', modern: 'Board 冻结标记', evidence: '观测面存在；逐卡结算未 diff' },
  { key: 'deathrattle', soloStone: 'trigger deathrattle', fireplace: 'obs.has_deathrattle + 对局内 Processing Deathrattle', modern: 'Core 亡语结算；Lab 投影不含亡语旗标', evidence: 'Fireplace v78-cal 局多次触发亡语（银手新兵/战争头领/蛇人等）；Modern 经 Core 执行，观测面未见亡语旗标' },
  { key: 'battlecry', soloStone: 'trigger battlecry', fireplace: '对局内 Battlecry 激活', modern: 'Core 战吼结算', evidence: 'Fireplace v78-cal 局大量战吼；SoloStone battlecry=2976' },
  { key: 'aura', soloStone: 'trigger aura', fireplace: 'Board 随从经光环刷新（无独立 aura 旗标）', modern: 'Core 光环刷新', evidence: 'SoloStone aura=231；Fireplace 战争头领类光环在对局内生效；观测面无显式 aura 字段' },
  { key: 'secret', soloStone: 'trigger secret', fireplace: 'obs.secrets / secret_classes / secrets_count', modern: 'Secrets[]（Card.Id 列表）', evidence: '三端均暴露奥秘计数/身份；SoloStone secret=116' },
  { key: 'buff', soloStone: 'op buff', fireplace: 'Enchantment/Buff 施加（对局内可见）', modern: 'Core 增益结算', evidence: 'Fireplace v78-cal 局 Rocky Carapace/Volcanic Might/Massive 等多次 Buff；SoloStone buff=1704' },
  { key: 'copy', soloStone: 'op summonCopy/discover', fireplace: 'Give/Copy 触发（对局内可见）', modern: 'Core 复制结算', evidence: 'Fireplace v78-cal 局 Lady Liadrin Give(Copy) 触发；SoloStone copy=187' },
  { key: 'weapon', soloStone: 'weapon 卡', fireplace: 'obs.weapon (atk/durability)', modern: 'Board/Hand 武器实体', evidence: '三端均暴露武器；SoloStone weapon=365' },
  { key: 'discover', soloStone: 'op discover', fireplace: 'Choices[]（发现/适应选项）', modern: 'Choices[]（CardChoice）', evidence: 'Fireplace v78-cal 局 Vicious Fledgling 多次适应选 3；CHOICE 阶段=4' },
  { key: 'tradeable', soloStone: 'kw.tradeable', fireplace: '观测面无独立 tradeable 旗标', modern: '观测面无独立 tradeable 旗标', evidence: 'SoloStone tradeable=61；两端投影未单列，待补' },
];

// ---------------------------------------------------------------- 阶段 / 编码 / 历史 / 职业映射状态

const phaseMapping = {
  soloStone: {
    mulligan: '引擎 createBattle 直接使用传入牌组，未建模换牌决策阶段（与 Modern StartWithFullKeep 同类：mulligan 不由策略决定）。',
    choice: '动作枚举含 location/trade 等可选；侧车动作表用 CHOOSE/TRADE_CARD 编码。',
    played: 'self.played = cardsPlayed 截断 24（公开打出历史）。',
    class: 'self.ourClass / foe.oppClass 取 player.heroId。',
  },
  fireplace: {
    mulligan: 'observation.phase=MULLIGAN 已出现（v78-cal 局 MULLIGAN=2）；桥接动作表已映射 MULLIGAN。',
    choice: 'observation.phase=CHOICE（v78-cal 局 CHOICE=4）；CHOOSE 动作经 choice_entity_id 解析，选项身份仅在可见实体范围内。',
    played: 'Fireplace 自身投影不给出 played 列表；由 KamidaiFireplaceAgent 在本地记录已打出牌（公开信息），本局 kamidaiPlayed 已落盘。',
    class: 'HERO_xx → 职业表映射（WARRIOR/PALADIN/…/DRUID），按观测 self 侧 hero.card_id 推导；报告级首观测职业字段为轮换视角，仅展示用途。',
    gaps: [
      '手牌卡牌类型在投影里发 OTHER；minion/spell/weapon 标签未在 observation 投影中带出。',
      '卡级静态关键词普查未枚举（hearthstone 包仅暴露 version）；机制一致性基于观测面 + 一局完整对局，非逐卡 DB 对照。',
    ],
  },
  modern: {
    mulligan: 'Reset 调 TrajectoryRunner.StartWithFullKeep，换牌被自动接受；Lab 决策循环内没有 mulligan 动作可观测/可选择。',
    choice: 'Observation.Choices[]（CardChoice: Id/Card）已暴露；动作经 PolicyDecision.FormatActionId 编码；桥接侧 CHOOSE 选项身份映射尚未对齐。',
    played: 'PlayerView 仅含 CardsPlayedThisTurn，无累计 played 历史投影；侧车 played 列表为空或缺。',
    class: 'PlayerView.Class = Hero.Card.Class.ToString()，职业面可用。',
    gaps: [
      'Modern Lab 观测面（firstObservationKeys）无显式 mulligan/choice 阶段字段；Step 字段为回合步进。',
      'Modern 无随仓 NN 权重；侧车决策回喂 Modern 引擎的 oracle 桥接本轮未打通（仅本地 Lab 一局 62 决策冒烟）。',
    ],
  },
};

// ---------------------------------------------------------------- 不一致 / 未校准项（如实列）

const mismatches = [
  {
    id: 'M1',
    area: 'MULLIGAN 阶段',
    detail: 'Modern 换牌自动全留（StartWithFullKeep），策略无法观测/选择；SoloStone 引擎本身也未建模换牌决策；Fireplace 已暴露 MULLIGAN 阶段。三端 mulligan 口径未统一，跨引擎对手上桌前需补齐换牌行为对齐或明确标注跳过。',
    status: 'open',
  },
  {
    id: 'M2',
    area: 'played 历史投影',
    detail: 'Modern PlayerView 无累计 played 列表；Fireplace 靠桥接代理本地补记；SoloStone 侧车协议期望 self.played。桥接层需统一 played 口径（长度/来源/是否含衍生物）。',
    status: 'open',
  },
  {
    id: 'M3',
    area: 'CHOICE 选项编码',
    detail: 'Modern Choices[] 与 Fireplace CHOICE 都把选项作为实体给出；SoloStone 侧车动作表 CHOOSE 仅带 sourceId，选项目标身份未完整编码。发现/适应/三选一在三端的选项序号→实体映射需补一张对照表。',
    status: 'open',
  },
  {
    id: 'M4',
    area: 'Fireplace 手牌类型',
    detail: 'Fireplace 观测投影未带 minion/spell/weapon 标签，桥接发 OTHER；SoloStone 手牌有 type 字段。分类信息缺失会影响侧车对牌种分布的判断。',
    status: 'open',
  },
  {
    id: 'M5',
    area: '卡级静态普查',
    detail: 'Fireplace/hearthstone 包未暴露卡库枚举，静态关键词计数只在 SoloStone 侧完成；现代与 Fireplace 卡池版本/年代不同，未做逐卡关键词 diff。',
    status: 'open',
  },
  {
    id: 'M6',
    area: '逐卡结算一致性',
    detail: '本轮未执行“同一张卡在 SoloStone vs Fireplace/Modern 触发条件、数值、召唤/复制结果完全一致”的黄金对照；现有证据是机制覆盖 + 观测面 + 实测对局。规则等价性结论暂不可下。',
    status: 'open-blocked',
  },
  {
    id: 'M7',
    area: 'Modern oracle 桥接',
    detail: 'Modern 侧车编译通过、一局 62 决策 Completed=true；但 KAMIDAI 模型决策回喂 Modern 引擎的逐决策桥接尚未打通，Modern 暂不能作为主循环对手。',
    status: 'open',
  },
];

// ---------------------------------------------------------------- 实测证据

const evidence = {
  soloStone: {
    source: 'training/v78-open/internal-calibration.json',
    staticTotalCards: internal.static?.totalCards,
    mechanics: internal.static?.mechanics,
    dynamicGames: internal.dynamic?.games?.length ?? 0,
    boardCensusAgg: internal.dynamic?.boardCensusAgg,
    sampledKeyCards: (internal.keyCards || []).map((c) => ({
      label: c.label, cardId: c.cardId, name: c.name, type: c.type,
      keywords: c.keywords, triggers: c.triggers, ops: c.ops,
    })),
  },
  fireplace: {
    source: '.tmp/opensource-v77/tavern-matchup-v78-cal.json',
    seed: tavern.seed,
    policyA: tavern.policyA,
    policyB: tavern.policyB,
    ended: tavern.ended,
    winnerSeat: tavern.winnerSeat,
    decisions: tavern.decisions,
    phaseCounts: tavern.phaseCounts,
    bridgeErrors: (tavern.kamidaiErrors || []).length,
    kamidaiPlayed: tavern.kamidaiPlayed,
    exercised: ['battlecry', 'deathrattle', 'buff', 'adapt/CHOICE', 'copy', 'aura'],
  },
  modern: {
    source: '.tmp/opensource-v77/modern-oracle/smoke-report.json',
    rc: modern.rc,
    decisions: modern.decisions,
    outcome: modern.outcome,
    observationKeys: modern.firstObservationKeys,
    note: '本地 Lab 一局冒烟；KAMIDAI 决策回喂桥接未打通（见 M7）。',
  },
};

const report = {
  schema: 'v78-rule-calibration/1',
  generatedAt: new Date().toISOString(),
  scope: '跨引擎规则逐张校准（阶段/编码/历史/职业映射 + 机制覆盖 + 实测证据）；不含逐卡结算黄金对照（M6）。',
  mechanics: MECHANICS,
  phaseMapping,
  mismatches,
  evidence,
  counts: {
    mechanicsRows: MECHANICS.length,
    openMismatches: mismatches.filter((m) => m.status !== 'open-blocked').length,
    blockedMismatches: mismatches.filter((m) => m.status === 'open-blocked').length,
    sampledKeyCards: evidence.soloStone.sampledKeyCards.length,
  },
};

const outPath = path.join(V78_DIR, 'rule-calibration.json');
fs.mkdirSync(V78_DIR, { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({ ok: true, out: outPath, rows: report.counts }, null, 2));
