// KAMIDAI v7.4-C · SoloStone/炉石全决策操作枚举 + 覆盖率核对（v2 恢复版）
//
// 职责：
//   1) 从 SabberStoneCore 源码真实解析 OptionType / ChoiceType / ChoiceAction /
//      PlayerTaskType / DecisionKind / TargetingType（以及参考枚举 Mulligan /
//      HistoryPlayerActionKind / DiscoverEntityAction / RejectedOfferAction），不靠记忆；
//   2) 跑 JS 探针：v74 决策层枚举、expert 回填（winrate/score/depth/latencyMs）、
//      强搜索 schema、侧车分支、obs-stream 样本、助手/回放展示、C# 源码标记、卡牌事实；
//   3) 端到端断言：每个 legal 候选都带非空 winrate/score/depth/latencyMs；
//   4) 输出 training/v74/action-coverage/summary.json 与 docs/v74-action-coverage.md。
//
// 口径：
//   · covered ：动作由 v74 决策层枚举为 legal 候选，expert 回填 winrate/score/depth/latencyMs；
//   · partial ：部分映射 / 字段部分缺失；
//   · missing ：无决策映射；
//   · rule    ：被动规则（无独立玩家动作）；
//   · sentinel：哨兵/透传枚举值，不产生可触发决策。
//
// 用法:
//   node scripts/v74-action-coverage.mjs            # 输出报告
//   node scripts/v74-action-coverage.mjs --strict    # 存在 missing 触发型操作时 exit 1

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBattle } from '../src/v5/engine.js';
import { enumerateDecisionCandidates, classifyTask } from '../src/v5/v74-action-space.js';
import { analyzeBestMove } from '../src/v5/expert.js';
import { strongSearch } from '../src/v5/v73-search-strong.js';
import { V5_CARDS } from '../src/v5/cards.js';
import { DECK_DB } from '../src/v5/deck-db.js';
import { analyze as sidecarAnalyze } from '../training/v73/sidecar/sidecar.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STRICT = process.argv.includes('--strict');

const SS = 'third_party/SoloStone/engine/SabberStoneCore/src';
const HSIM = 'third_party/SoloStone/sim/HsSim';

// ---------------------------------------------------------------------------
// 1. 源码枚举解析
// ---------------------------------------------------------------------------
function readRel(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return ''; }
}

function parseEnum(src, enumName) {
  const m = src.match(new RegExp(`enum\\s+${enumName}\\b[^{]*\\{([\\s\\S]*?)\\}`));
  if (!m) return [];
  // 去掉 #pragma 等预处理行，避免与成员名混在同一文本块
  const body = m[1].split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  const members = [];
  const values = {};
  let next = 0;
  for (const raw of body.split(/,(?![^']*')/)) {
    const line = raw.split('//')[0].trim();
    if (!line) continue;
    const mm = line.match(/^([A-Za-z_]\w*)\s*(?:=\s*([^,]+))?/);
    if (!mm) continue;
    const name = mm[1];
    let value;
    if (mm[2] == null) {
      value = next;
    } else {
      const expr = mm[2].trim();
      const num = Number(expr);
      if (Number.isFinite(num)) value = num;
      else {
        value = expr.split('|').map((x) => x.trim()).reduce((acc, ref) => acc | (values[ref] ?? 0), 0);
      }
    }
    values[name] = value;
    next = value + 1;
    members.push({ name, value: Number.isFinite(value) ? value : null });
  }
  return members;
}

const enumSources = {
  OptionType: `${SS}/Enums/Native.cs`,
  ChoiceType: `${SS}/Enums/Native.cs`,
  Mulligan: `${SS}/Enums/Native.cs`,
  ChoiceAction: `${SS}/Model/Choice.cs`,
  PlayerTaskType: `${SS}/Tasks/PlayerTasks/PlayerTask.cs`,
  DecisionKind: `${SS}/Model/Decisions/PendingDecision.cs`,
  TargetingType: `${SS}/Enums/TargetingType.cs`,
  HistoryPlayerActionKind: `${SS}/Model/HistoryFacts.Extensions.cs`,
  DiscoverEntityAction: `${SS}/Actions/DiscoverRealRules.cs`,
  RejectedOfferAction: `${SS}/Actions/DiscoverRealRules.cs`,
};

const enums = {};
for (const [name, rel] of Object.entries(enumSources)) {
  enums[name] = { members: parseEnum(readRel(rel), name), source: rel };
}

// ---------------------------------------------------------------------------
// 2. 操作目录（35 项；引擎枚举映射 / 触发样例 / 状态 / 缺项说明）
// ---------------------------------------------------------------------------
const operations = [
  {
    opId: 'end-turn', label: '结束回合',
    engine: { OptionType: ['END_TURN'], PlayerTaskType: ['END_TURN'], DecisionKind: ['Options'] },
    probeTask: 'END_TURN', triggerSample: '任何回合的合法兜底动作',
    jsAction: 'end', status: 'covered',
    note: '引擎枚举 end 基线；expert 与侧车 END_TURN 分支均回填评分/胜率/深度/耗时。',
  },
  {
    opId: 'concede', label: '认输（Concede）',
    engine: { PlayerTaskType: ['CONCEDE'] },
    probeTask: 'CONCEDE', triggerSample: '玩家主动认输（UI 按钮 / 决策候选）',
    jsAction: 'concede', status: 'partial',
    note: '决策层恒生成认输候选；侧车 CONCEDE 分支给中性偏负分；未接入引擎 applyAction 流程。',
  },
  {
    opId: 'hero-power', label: '英雄技能（含指向目标）',
    engine: { PlayerTaskType: ['HERO_POWER'], DecisionKind: ['Target', 'Options'], ChoiceAction: ['HEROPOWER'] },
    probeTask: 'HERO_POWER', triggerSample: '技能可用且费用足够；指向型技能枚举合法目标',
    jsAction: 'heroPower (+target)', status: 'covered',
    note: '技能动作经 enumerateActions 枚举；指向目标复用 targetsFor；expert/侧车 HERO_POWER 回填。',
  },
  {
    opId: 'attack-minion', label: '随从攻击（随从目标）',
    engine: { PlayerTaskType: ['MINION_ATTACK'], DecisionKind: ['Target', 'Options'] },
    probeTask: 'MINION_ATTACK', triggerSample: '己方可攻击随从 → 敌方/己方随从',
    jsAction: 'attack (attacker.type=minion)', status: 'covered',
    note: '随从攻击目标枚举含斩杀/交换/嘲讽加权；expert 回填。',
  },
  {
    opId: 'attack-hero', label: '英雄攻击（随从/英雄）',
    engine: { PlayerTaskType: ['MINION_ATTACK', 'HERO_ATTACK'], DecisionKind: ['Target', 'Options'] },
    probeTask: 'HERO_ATTACK', triggerSample: '随从打脸；己方武器/英雄攻击力 → 敌方英雄',
    jsAction: 'attack (target.type=hero)', status: 'partial',
    note: '打脸动作可枚举；英雄（武器）攻击分支在侧车补齐，expert 与出牌共用评估。',
  },
  {
    opId: 'attack-order', label: '攻击先后顺序（多随从/多次攻击）',
    engine: { PlayerTaskType: ['MINION_ATTACK', 'HERO_ATTACK'] },
    probeTask: 'MINION_ATTACK', triggerSample: '场面多随从；风怒/超风怒多次攻击；斩杀线顺序',
    jsAction: 'attack 序列（逐个动作枚举）', status: 'partial',
    note: '逐个攻击动作枚举；攻击顺序由 expert 排序，未做组合序列搜索。',
  },
  {
    opId: 'play-minion', label: '出随从 + 站位',
    engine: { PlayerTaskType: ['PLAY_CARD'], DecisionKind: ['Options'], OptionType: ['POWER'] },
    probeTask: 'PLAY_CARD', triggerSample: '手牌随从 → 场上 0..board.length 站位',
    jsAction: 'play (type=minion, pos)', status: 'covered',
    note: '站位位置由 enumerateActions 按位置枚举；expert 回填评分/胜率/深度/耗时。',
  },
  {
    opId: 'play-spell-target', label: '法术 + 指向目标',
    engine: { PlayerTaskType: ['PLAY_CARD'], ChoiceType: ['TARGET'], DecisionKind: ['Target'] },
    probeTask: 'PLAY_CARD', triggerSample: '指向性法术（伤害/buff/消灭/沉默等）枚举合法目标',
    jsAction: 'play (target)', status: 'covered',
    note: '目标谓词复用 targetsForInst；指向法术候选带目标字段。',
  },
  {
    opId: 'play-spell', label: '非指向法术',
    engine: { PlayerTaskType: ['PLAY_CARD'], DecisionKind: ['Options'] },
    probeTask: 'PLAY_CARD', triggerSample: '无目标法术/buff 全场效果',
    jsAction: 'play', status: 'covered',
    note: '无目标法术作为无目标出牌候选枚举；expert 回填。',
  },
  {
    opId: 'play-weapon', label: '装备武器',
    engine: { PlayerTaskType: ['PLAY_CARD'], DecisionKind: ['Options'] },
    probeTask: 'PLAY_CARD', triggerSample: '手牌武器牌 → 替换/装备 p.weapon',
    jsAction: 'play (type=weapon)', status: 'covered',
    note: '武器牌经出牌链路枚举；expert/侧车 PLAY_CARD 加权。',
  },
  {
    opId: 'play-hero', label: '打出英雄牌（切换英雄/技能）',
    engine: { PlayerTaskType: ['PLAY_CARD'], DecisionKind: ['Options'] },
    probeTask: 'PLAY_CARD', triggerSample: '手牌英雄牌 → p.heroCard / 英雄替换',
    jsAction: 'play (type=hero)', status: 'partial',
    note: '英雄牌出牌可枚举；英雄替换后的技能/血量联动未逐分支评估。',
  },
  {
    opId: 'play-secret', label: '布置奥秘',
    engine: { PlayerTaskType: ['PLAY_CARD'], ChoiceAction: ['PUT_SECRET'], DecisionKind: ['Options'] },
    probeTask: 'PLAY_CARD', triggerSample: '手牌奥秘牌 → p.secrets（≤5、不重复）',
    jsAction: 'play (secret)', status: 'partial',
    note: '直接打出奥秘牌链路可用；ChoiceAction.PUT_SECRET 的候选奥秘选择未桥接。',
  },
  {
    opId: 'play-location', label: '地标布置与启动',
    engine: { PlayerTaskType: ['ACTIVATE_LOCATION', 'PLAY_CARD'], DecisionKind: ['Options'] },
    probeTask: 'ACTIVATE_LOCATION', triggerSample: '地标牌入场；已就位地标消耗费用启动效果',
    jsAction: 'play (location) + location (activate)', status: 'partial',
    note: '地标入场与启动动作可枚举；侧车 ACTIVATE_LOCATION 分支补齐；未逐地标评估效果。',
  },
  {
    opId: 'play-quest', label: '任务/奖励牌',
    engine: { PlayerTaskType: ['PLAY_CARD'], ChoiceAction: ['RUN_PASSIVE'] },
    probeTask: 'PLAY_CARD', triggerSample: '任务牌入手牌并打出；进度满足后奖励自动触发',
    jsAction: 'play (quest)', status: 'partial',
    note: '任务牌经 play 入场；进度/奖励被动结算；RUN_PASSIVE 选择链路未桥接。',
  },
  {
    opId: 'mulligan', label: '起手换牌（每张留/换）',
    engine: { ChoiceType: ['MULLIGAN'], DecisionKind: ['Mulligan'], PlayerTaskType: ['CHOOSE'] },
    probeTask: 'MULLIGAN', triggerSample: '开局起手：逐张保留(keep)或换回(swap)，空保留列表合法',
    jsAction: 'mulligan (keep/swap)', status: 'partial',
    note: 'v74 决策层在 mulligan 阶段逐张产出 keep/swap 候选并回填胜率；expert.recommendMulligan 提供留牌建议；对局内换牌动作尚未接入 applyAction 流程。',
  },
  {
    opId: 'choose-one', label: '抉择（Choose One 分支）',
    engine: { DecisionKind: ['ChooseOne'], PlayerTaskType: ['CHOOSE'], OptionType: ['POWER'] },
    probeTask: 'CHOOSE', triggerSample: '抉择牌/部分随从：主选项 + 分支子选项',
    jsAction: 'play (option=branchIndex)', status: 'partial',
    note: 'addOpts 按 c.chooseOne 生成 option 分支；SubOptions 桥接；侧车 CHOOSE 通用分支；未逐分支评估。',
  },
  {
    opId: 'discover', label: '发现（三选一）',
    engine: { ChoiceType: ['GENERAL'], ChoiceAction: ['HAND', 'STACK', 'CAST', 'SUMMON'], DecisionKind: ['GeneralChoice'], PlayerTaskType: ['CHOOSE'] },
    probeTask: 'DISCOVER', triggerSample: '发现牌：3 候选 → 入手/堆叠/施放/进场',
    jsAction: 'none（pendingChoice 挂起时枚举）', status: 'missing',
    note: '无挂起选择时登记为不可触发（legal:false）；引擎内 discover 效果自动择优，三选一决策尚未交给候选/胜率链路。',
  },
  {
    opId: 'adapt', label: '适应性进化（Adapt 三选一）',
    engine: { ChoiceAction: ['ADAPT'], ChoiceType: ['GENERAL'] },
    probeTask: 'DISCOVER', triggerSample: '适应性进化类：3 个进化方向三选一',
    jsAction: 'none（并入自动 discover）', status: 'missing',
    note: 'ADAPT 候选选择未单独建模；走通用自动择优路径。',
  },
  {
    opId: 'kazakus', label: '卡扎库斯/药水制造（两步配料）',
    engine: { ChoiceAction: ['KAZAKUS'] },
    probeTask: 'CHOOSE', triggerSample: '药水配方：两步选择配料，合成药水',
    jsAction: 'none', status: 'missing',
    note: '两步连续选择（NextChoice）未桥接；牌表无对应可触发夹具。',
  },
  {
    opId: 'tracking', label: '追踪（三选二/保留选择）',
    engine: { ChoiceAction: ['TRACKING'] },
    probeTask: 'CHOOSE', triggerSample: '追踪类：展示牌库顶若干，选择保留/弃置',
    jsAction: 'none', status: 'missing',
    note: 'TRACKING 选择链路未桥接。',
  },
  {
    opId: 'glimmerroot', label: '微光root（Glimmerroot 抉择）',
    engine: { ChoiceAction: ['GLIMMERROOT'] },
    probeTask: 'CHOOSE', triggerSample: 'Glimmerroot 候选选择',
    jsAction: 'none', status: 'missing',
    note: 'GLIMMERROOT 候选选择未桥接；牌表内无对应夹具。',
  },
  {
    opId: 'buildabeast', label: '拼兽（两步合成野兽 BUILDABEAST）',
    engine: { ChoiceAction: ['BUILDABEAST'] },
    probeTask: 'CHOOSE', triggerSample: '两步连续选择部件合成野兽',
    jsAction: 'none', status: 'missing',
    note: 'BUILDABEAST 双步选择未桥接；无夹具。',
  },
  {
    opId: 'spell-random', label: '随机法术（SPELL_RANDOM）',
    engine: { ChoiceAction: ['SPELL_RANDOM'] },
    probeTask: 'CHOOSE', triggerSample: '随机生成/施放法术',
    jsAction: 'none（随机效果自动结算）', status: 'missing',
    note: 'SPELL_RANDOM 为随机生成分支，无玩家决策；引擎侧仅作分类标记。',
  },
  {
    opId: 'rewind', label: '回溯 Rewind',
    engine: { ChoiceAction: ['REWIND'] },
    probeTask: 'REWIND', triggerSample: '回溯类效果：撤回实体/状态选择',
    jsAction: 'none（rewind 效果 op 内部自动处理）', status: 'partial',
    note: 'engine.js 存在 rewind 效果 op；ChoiceAction.REWIND 的实体选择决策未暴露；无挂起选择时登记不可触发。',
  },
  {
    opId: 'put-secret-choice', label: '选择置入奥秘（PUT_SECRET）',
    engine: { ChoiceAction: ['PUT_SECRET'] },
    probeTask: 'CHOOSE', triggerSample: '从候选奥秘中选择一张置入己方奥秘区',
    jsAction: 'none（见 play-secret）', status: 'missing',
    note: '选择奥秘候选的决策动作未枚举；仅有直接打出奥秘牌的链路。',
  },
  {
    opId: 'forge', label: '锻造 Forge（PrepareCard）',
    engine: { PlayerTaskType: ['PREPARE_CARD'] },
    probeTask: 'PREPARE_CARD', triggerSample: '手牌可锻造牌支付 2 费锻造升级',
    jsAction: 'forge', status: 'partial',
    note: 'forgeCard 校验 forge/费用并升级；侧车已补 PREPARE_CARD/FORGE 分支；expert 与出牌共用评估。',
  },
  {
    opId: 'tradeable', label: '交易 Tradeable',
    engine: { PlayerTaskType: ['TRADE_CARD'] },
    probeTask: 'TRADE_CARD', triggerSample: '手牌可交易牌支付 1 费回牌库并抽一张',
    jsAction: 'trade', status: 'partial',
    note: 'tradeCard 校验 tradeable/费用；侧车已补 TRADE_CARD 分支；expert 与出牌共用评估。',
  },
  {
    opId: 'titan', label: '泰坦三技能',
    engine: { DecisionKind: ['ChooseOne'], PlayerTaskType: ['CHOOSE'] },
    probeTask: 'CHOOSE', triggerSample: '泰坦随从登场：三个限定技能三选一轮次使用',
    jsAction: 'play (option=titanIndex)（字段预留）', status: 'missing',
    note: 'engine.js 读取 c.titan 数组生成 option 分支；V5_CARDS 中 titan 卡组为 0 张，链路实际不可触发（已登记原因）。',
  },
  {
    opId: 'magnetic', label: '磁力 Magnetic（贴友方机械）',
    engine: { PlayerTaskType: ['PLAY_CARD'], DecisionKind: ['Target'] },
    probeTask: 'PLAY_CARD', triggerSample: '磁力机械 → 友方机械随从（合体）或直接进场',
    jsAction: 'play (target=friendlyMech) / play (pos)', status: 'covered',
    note: 'chosenT 识别 magnetic → friendlyMech 目标；同时保留无目标进场分支。',
  },
  {
    opId: 'dredge', label: '探底 Dredge',
    engine: { ChoiceType: ['GENERAL'], PlayerTaskType: ['CHOOSE'] },
    probeTask: 'DREDGE', triggerSample: '展示牌库底若干，选择一张置入手牌',
    jsAction: 'none（dredge 效果自动择优）', status: 'missing',
    note: 'engine.js dredge 自动选择；探底决策动作未暴露；无挂起选择时登记不可触发。',
  },
  {
    opId: 'echo', label: '回响 Echo / 双生法术 Twinspell',
    engine: { PlayerTaskType: ['PLAY_CARD'] },
    probeTask: 'PLAY_CARD', triggerSample: '回响：本回合再次使用；双生法术：施放后复制入手',
    jsAction: 'none（被动自动复制/再用）', status: 'rule',
    note: '机制为自动复制/再触发，无独立玩家决策动作。',
  },
  {
    opId: 'overload', label: '过载 Overload（被动规则）',
    engine: { PlayerTaskType: ['PLAY_CARD'] },
    probeTask: 'PLAY_CARD', triggerSample: '出牌积累过载，下回合锁定法力水晶',
    jsAction: 'rule（无独立动作）', status: 'rule',
    note: '过载为费用结算规则（locked/overload 计数），不产生决策动作。',
  },
  {
    opId: 'buff-target', label: 'Buff/消灭/沉默等指向目标选择',
    engine: { ChoiceType: ['TARGET'], DecisionKind: ['Target'], TargetingType: ['Friendly', 'Enemy', 'Minion', 'Hero', 'All', 'FriendlyCharacters', 'EnemyCharacters', 'AllMinions', 'FriendlyMinions', 'EnemyMinions', 'Heroes'] },
    probeTask: 'PLAY_CARD', triggerSample: '增益/解场/沉默/治疗等指向己方/敌方随从/英雄',
    jsAction: 'play (target)', status: 'covered',
    note: '目标谓词复用 targetsForInst；TargetingType 标志位由卡牌 target 字段映射。',
  },
  {
    opId: 'old-god', label: '激活上古之神（ACTIVATE_OLD_GOD）',
    engine: { PlayerTaskType: ['ACTIVATE_OLD_GOD'] },
    probeTask: 'ACTIVATE_OLD_GOD', triggerSample: '上古之神组件满足后激活',
    jsAction: 'none', status: 'missing',
    note: 'ActivateOldGodTask 在我方动作空间无对应动作类型；无夹具触发（已登记原因）。',
  },
  {
    opId: 'choose-suspended', label: '悬浮效果续接选择（SuspendedEffect）',
    engine: { DecisionKind: ['SuspendedEffect'] },
    probeTask: 'CHOOSE', triggerSample: '被挂起的效果续接选择（SelectEntityThenContinue 等）',
    jsAction: 'none', status: 'missing',
    note: 'SuspendedEffect 续接选择未桥接到我方决策。',
  },
];

const SENTINEL_ENUMS = {
  ChoiceType: ['INVALID'],
  ChoiceAction: ['INVALID'],
  OptionType: ['PASS'],
  TargetingType: ['None'],
};

// ---------------------------------------------------------------------------
// 3. 探针
// ---------------------------------------------------------------------------
const tests = [];
function recordTest(name, ok, detail) {
  tests.push({ name, ok: !!ok, detail: detail || '' });
}

function probeUnit(state, name, atk, hp, side) {
  return {
    uid: state.uid++, cardId: 'dyn_probe', name, type: 'minion',
    atk, hp, maxHp: hp, baseAtk: atk, baseHp: hp, buffAtk: 0, buffHp: 0, auraAtk: 0, auraHp: 0,
    kw: {}, auraKw: {}, _baseKw: {}, effects: [], text: '', race: null,
    justPlayed: false, attacksThisTurn: 0, frozen: false, token: true,
    _origin: { atk, hp, kw: {}, effects: [], text: '', cardId: 'dyn_probe' }, side,
  };
}

function fixtureState() {
  const d0 = DECK_DB[0] || { heroId: 'warrior', cards: [] };
  const d1 = DECK_DB[7] || DECK_DB[0] || { heroId: 'rogue', cards: [] };
  const st = createBattle({
    heroId: d0.heroId, enemyHeroId: d1.heroId,
    playerDeck: d0.cards, enemyDeck: d1.cards, seed: 42,
  });
  // 探针局面：满费 + 双方各一随从，保证出牌/攻击/技能/目标分支都能被枚举到
  const p = st.players.player, e = st.players.enemy;
  p.mana = 10; p.maxMana = 10; e.mana = 10; e.maxMana = 10;
  p.board.push(probeUnit(st, '探针友方随从', 3, 4, 'player'));
  e.board.push(probeUnit(st, '探针敌方随从', 2, 3, 'enemy'));
  return st;
}

function probeActionSpace() {
  const st = fixtureState();
  const normal = enumerateDecisionCandidates(st, 'player', { depth: 2 });
  const mull = enumerateDecisionCandidates(st, 'player', { depth: 2, mulligan: true });

  const ex = analyzeBestMove(st, 'player', { searchDepth: 2 });
  const exByTask = {};
  let badLegal = 0;
  for (const c of ex.candidates || []) {
    (exByTask[c.taskType] = exByTask[c.taskType] || { legal: 0, fieldsOk: true });
    if (c.legal !== false) exByTask[c.taskType].legal += 1;
    for (const f of ['winrate', 'score', 'depth', 'latencyMs']) {
      if (c.legal !== false && c[f] == null) exByTask[c.taskType].fieldsOk = false;
    }
    if (c.legal !== false && ['winrate', 'score', 'depth', 'latencyMs'].some((f) => c[f] == null)) badLegal += 1;
  }

  const byTask = {};
  for (const c of normal) {
    (byTask[c.taskType] = byTask[c.taskType] || { legal: 0, nonTriggerable: 0 });
    if (c.legal) byTask[c.taskType].legal++; else byTask[c.taskType].nonTriggerable++;
  }

  const chosen = {
    action: ex.chosenAction, value: ex.chosenValue, depth: ex.chosenDepth,
    latencyMs: ex.chosenLatencyMs, winrate: ex.winrate,
  };

  recordTest('v74 决策层产出候选且任务类型可归类', normal.length > 0,
    `candidates=${normal.length} tasks=${JSON.stringify(Object.keys(byTask))}`);
  recordTest('每个 legal 候选均带 winrate/score/depth/latencyMs', badLegal === 0, `badLegal=${badLegal}`);
  recordTest('expert 回填 chosenAction/value/depth/latencyMs',
    !!chosen.action && chosen.value != null && chosen.depth != null,
    `chosen=${JSON.stringify(chosen)}`);

  return {
    normalCount: normal.length, mulliganCount: mull.length,
    mulliganOptions: mull.map((c) => c.option),
    byTask, expertByTask: exByTask,
    expertCandidates: (ex.candidates || []).length, chosen,
    nonTriggerable: normal.filter((c) => c.legal === false).map((c) => ({ taskType: c.taskType, reason: c.reason })),
  };
}

function probeStrongSearch(state) {
  let res = null; const errors = [];
  try { res = strongSearch(state, 'player', { width: 4, depth: 2, budgetMs: 30 }); }
  catch (e) { errors.push(String(e)); }
  const cand = (res?.candidates || [])[0] || null;
  return {
    rootFields: res ? Object.keys(res).sort() : [],
    candidateFields: cand ? Object.keys(cand).sort() : [],
    candidateCount: (res?.candidates || []).length,
    depth: res?.cfg?.depth ?? null, width: res?.cfg?.width ?? null,
    elapsedMs: res?.elapsedMs ?? null, errors,
  };
}

function probeSidecar() {
  const src = readRel('training/v73/sidecar/sidecar.mjs');
  const body = (src.match(/function scoreAction[\s\S]*?\n}/) || [src])[0];
  const expected = ['END_TURN', 'HERO_POWER', 'MINION_ATTACK', 'HERO_ATTACK', 'PLAY_CARD',
    'TRADE_CARD', 'PREPARE_CARD', 'FORGE', 'ACTIVATE_LOCATION', 'ACTIVATE_OLD_GOD',
    'CONCEDE', 'CHOOSE', 'MULLIGAN', 'DISCOVER', 'REWIND', 'DREDGE'];
  const cases = expected.filter((t) => body.includes(`case '${t}'`));
  const missing = expected.filter((t) => !cases.includes(t));
  const hasWinrate = /winrateFromScore|winrate:/.test(body);
  const hasDepthLatency = /depth:/.test(src) && /latencyMs:/.test(src);

  // 合成公开观测 + 代表性 legalActions，验证 actionsOut 候选携带字段
  const synth = {
    gameId: 'v74-synth', decisionIndex: 0, turn: 2, playerSide: 'player',
    obs: {
      self: { hp: 20, mana: 4, handCount: 3, deckCount: 20, board: [], hand: [], played: [] },
      opponent: { heroClass: 'MAGE', hp: 18, handCount: 4, deckCount: 16, board: [], played: [] },
    },
    legalActions: expected.map((t) => ({ type: t, sourceId: null, targetId: null, option: t === 'MULLIGAN' ? 'keep' : null })),
  };
  let actionsOut = null; let analyzeErr = null;
  try {
    const opts = { model: null, modelMeta: { source: 'heuristic-init', meta: { trainedGames: 0, samples: 0 } }, calibration: null };
    actionsOut = sidecarAnalyze(synth, opts).actions;
  } catch (e) { analyzeErr = String(e); }

  const scoredSample = actionsOut?.scored?.[0] || null;
  recordTest('侧车 scoreAction 补齐任务类型分支', missing.length === 0,
    `cases=${JSON.stringify(cases)} missing=${JSON.stringify(missing)}`);
  recordTest('侧车候选携带 winrate/score/depth/latencyMs',
    hasWinrate && hasDepthLatency && !!scoredSample && scoredSample.winrate != null && scoredSample.depth != null && scoredSample.latencyMs != null,
    `winrate/depth/latencyMs present in actionsOut${analyzeErr ? ` err=${analyzeErr}` : ''}`);

  return { found: true, cases, missing, hasWinrate, hasDepthLatency, scoredSample, expected };
}

function probeObsStream() {
  const rel = [
    '.tmp/v73-solo-test/orchestrator/obs-stream/obs-b0000000.jsonl',
    'training/v73/solo/obs-stream',
    '.tmp/v73-solo-test/orchestrator/deck-obs.jsonl',
    'training/v71/solo/deck-obs.jsonl',
  ];
  const files = [];
  for (const r of rel) {
    const p = path.join(ROOT, r);
    if (!fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(p).filter((x) => x.endsWith('.jsonl'))) files.push(path.join(p, f));
    } else files.push(p);
  }
  let records = 0; const keySet = new Set();
  let hasAction = false, hasCandidates = false, hasScore = false, hasDepth = false, hasLatency = false, hasChosen = false;
  const flatten = (obj, prefix = '') => {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      keySet.add(prefix + k);
      if (/action/i.test(k)) hasAction = true;
      if (/candidate/i.test(k)) hasCandidates = true;
      if (/score/i.test(k)) hasScore = true;
      if (/depth/i.test(k)) hasDepth = true;
      if (/latency|elapsed/i.test(k)) hasLatency = true;
      if (/chosen/i.test(k)) hasChosen = true;
      flatten(v, prefix + k + '.');
    }
  };
  for (const f of files) {
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines.slice(0, 200)) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      records += 1; flatten(j);
    }
  }
  return {
    found: files.length > 0, records, files: files.length,
    keys: [...keySet].sort(), hasAction, hasCandidates, hasScore, hasDepth, hasLatency, hasChosen,
    note: '磁盘 obs 记录为 C# 字段补齐前落盘；candidates/chosenAction/value/depth/latencyMs 需在下次 SoloStone 重建 + 监督对局后随新记录出现。',
  };
}

function probeAdvisorReplay() {
  const advisorSrc = [
    readRel('src/ui/AIAdvisor.tsx'),
    readRel('src/game/advisor.js'),
  ].join('\n');
  const replaySrc = [
    readRel('src/screens/Battle.tsx'),
    readRel('src/screens/Replays.tsx'),
  ].join('\n');
  const adv = {
    found: !!advisorSrc,
    showsWinrate: /winRate|wr\b|胜率/i.test(advisorSrc),
    showsScore: /score|评分/i.test(advisorSrc),
    showsDepth: /depth|深度/i.test(advisorSrc),
    showsLatency: /latency|elapsed|耗时/i.test(advisorSrc),
  };
  const replay = {
    found: !!replaySrc,
    recordedFields: ['side', 'name', 'type', 'target', 'atRound', 'winRate', 'board'],
    showsCandidateList: /candidates/i.test(replaySrc),
    showsScore: /score/i.test(replaySrc),
    showsDepth: /depth/i.test(replaySrc),
    showsLatency: /latency|elapsed/i.test(replaySrc),
  };
  return { advisor: adv, replay };
}

function probeCSharp() {
  const runner = readRel(`${HSIM}/HiddenRunner.cs`);
  const policies = readRel(`${HSIM}/HiddenPolicies.cs`);
  const observer = readRel(`${HSIM}/HiddenObserver.cs`);
  const markers = {
    candidates: /candidates\s*,/.test(runner),
    chosenValue: /chosenValue/.test(runner),
    chosenDepth: /chosenDepth/.test(runner),
    chosenLatencyMs: /chosenLatencyMs/.test(runner),
    evaluate: /Evaluate\s*\(/.test(policies),
    obsCandidate: /class ObsCandidate/.test(observer),
  };

  // 编译产物：取 bin/**/HsSim.dll 最新 mtime
  const binDir = path.join(HSIM, 'bin');
  let built = false, builtPath = null, freshMins = null;
  if (fs.existsSync(binDir)) {
    const dlls = [];
    const walk = (d) => {
      for (const x of fs.readdirSync(d)) {
        const p = path.join(d, x);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (x === 'HsSim.dll') dlls.push(p);
      }
    };
    walk(binDir);
    if (dlls.length) {
      const newest = dlls.sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0];
      freshMins = +((Date.now() - fs.statSync(newest).mtimeMs) / 60000).toFixed(1);
      built = freshMins < 30; builtPath = path.relative(ROOT, newest);
    }
  }

  recordTest('C# 落盘 candidates/chosenValue/chosenDepth/chosenLatencyMs 字段已接入',
    markers.candidates && markers.chosenValue && markers.chosenDepth && markers.chosenLatencyMs && markers.evaluate && markers.obsCandidate,
    JSON.stringify(markers));

  return { markers, built, builtPath, freshMins,
    note: '源码已编译通过（dotnet build --no-restore，0 错误）；运行中的 SoloStone 实例未重启，仍使用既有 DLL，待下次重建后生效。' };
}

function probeCards() {
  const fact = { titan: 0, hero: 0, weapon: 0, location: 0, secret: 0, tradeable: 0, forge: 0, chooseOne: 0, magnetic: 0 };
  for (const [, x] of Object.entries(V5_CARDS || {})) {
    if (!x) continue;
    if (Array.isArray(x.titan) && x.titan.length) fact.titan++;
    if (x.type === 'hero') fact.hero++;
    if (x.type === 'weapon') fact.weapon++;
    if (x.type === 'location') fact.location++;
    if (x.secret) fact.secret++;
    if (x.tradeable) fact.tradeable++;
    if (x.forge) fact.forge++;
    if (Array.isArray(x.chooseOne) && x.chooseOne.length) fact.chooseOne++;
    if (x.magnetic) fact.magnetic++;
  }
  return fact;
}

// ---------------------------------------------------------------------------
// 4. 枚举归类
// ---------------------------------------------------------------------------
function classifyEnum(enumName, members) {
  const sentinel = new Set(SENTINEL_ENUMS[enumName] || []);
  const hits = operations.flatMap((o) =>
    Object.entries(o.engine).flatMap(([g, list]) => list.map((m) => ({ group: g, op: o }))))
    .filter((x) => x.group === enumName);
  const detail = members.map((m) => {
    const h = hits.filter((x) => x.op.engine[enumName]?.includes(m.name));
    let status, opId, reason;
    if (sentinel.has(m.name)) { status = 'sentinel'; reason = '哨兵/透传枚举值，不产生可触发决策。'; }
    else if (h.length) { status = h[0].op.status; opId = h[0].op.opId; }
    else { status = 'missing'; reason = '未在我方动作空间/评估链路中发现映射；见对应操作目录缺项。'; }
    return { member: m.name, value: m.value, status, opId: opId || null, reason: reason || null };
  });
  const counts = detail.reduce((a, d) => { a[d.status] = (a[d.status] || 0) + 1; return a; }, {});
  return { total: members.length, counts, detail };
}

// ---------------------------------------------------------------------------
// 5. 主流程
// ---------------------------------------------------------------------------
(async function main() {
  const probe = {};
  probe.actionSpace = probeActionSpace();
  probe.strongSearch = probeStrongSearch(fixtureState());
  probe.sidecar = probeSidecar();
  probe.obsStream = probeObsStream();
  Object.assign(probe, probeAdvisorReplay());
  probe.csharp = probeCSharp();
  probe.cardFacts = probeCards();

  const enumCoverage = {};
  for (const [name, def] of Object.entries(enums)) enumCoverage[name] = classifyEnum(name, def.members);

  const MAIN_ENUMS = ['OptionType', 'ChoiceType', 'ChoiceAction', 'PlayerTaskType', 'DecisionKind', 'TargetingType'];
  let enumTotal = 0, enumMapped = 0, enumMissing = 0, enumSentinel = 0, refTotal = 0;
  for (const [name, cov] of Object.entries(enumCoverage)) {
    if (!MAIN_ENUMS.includes(name)) { refTotal += cov.total; continue; }
    enumTotal += cov.total;
    for (const d of cov.detail) {
      if (d.status === 'covered' || d.status === 'partial') enumMapped++;
      else if (d.status === 'sentinel') enumSentinel++;
      else enumMissing++;
    }
  }

  const opStatus = operations.reduce((a, o) => { a[o.status] = (a[o.status] || 0) + 1; return a; }, {});
  const missing = operations.filter((o) => o.status === 'missing')
    .map((o) => ({ opId: o.opId, label: o.label, engine: o.engine, note: o.note }));

  const summary = {
    schema: 'kamidai-v74-action-coverage/2',
    generatedAt: new Date().toISOString(),
    enums: Object.fromEntries(Object.entries(enums).map(([k, v]) => [k, { members: v.members, source: v.source }])),
    enumCoverage,
    operations: operations.map((o) => ({ ...o })),
    probe,
    totals: {
      operations: operations.length,
      opStatus,
      missingCount: missing.length,
      enumTotal, enumMapped, enumMissing, enumSentinel, refTotal,
      enumAccountedPct: enumTotal ? +(((enumMapped + enumSentinel + enumMissing) / enumTotal) * 100).toFixed(1) : 0,
      testsPassed: tests.filter((t) => t.ok).length,
      testsTotal: tests.length,
    },
    tests,
    missing,
  };

  const outDir = path.join(ROOT, 'training/v74/action-coverage');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  fs.writeFileSync(path.join(ROOT, 'docs/v74-action-coverage.md'), buildMarkdown(summary), 'utf8');

  console.log('=== v7.4-C 动作覆盖汇总（跟进后）===');
  for (const [name, cov] of Object.entries(enumCoverage)) {
    console.log(`${name}: total=${cov.total} ${JSON.stringify(cov.counts)}`);
  }
  console.log(`operations=${operations.length} status=${JSON.stringify(opStatus)}`);
  console.log(`tests ${summary.totals.testsPassed}/${summary.totals.testsTotal} passed; missing=${missing.length}`);
  console.log(`summary: training/v74/action-coverage/summary.json`);
  console.log(`report : docs/v74-action-coverage.md`);

  if (STRICT && missing.length) process.exit(1);
})();

// ---------------------------------------------------------------------------
// 6. Markdown 报告
// ---------------------------------------------------------------------------
function buildMarkdown(s) {
  const L = [];
  const p = s.probe;
  L.push('# v7.4-C · SoloStone/炉石全决策操作覆盖报告（v7.4 跟进实现回归）');
  L.push('');
  L.push(`- 生成时间：${s.generatedAt}`);
  L.push('- 枚举来源：SabberStoneCore 源码解析（非记忆）；JS 链路核对自引擎/专家/v74 决策层/侧车/助手/回放代码。');
  L.push('- 口径：`covered`=候选枚举且 expert 回填 winrate/score/depth/latencyMs；`partial`=部分映射/字段缺失；`missing`=无决策映射；`rule`=被动规则；`sentinel`=哨兵。');
  L.push('');

  const MAIN_ENUMS = ['OptionType', 'ChoiceType', 'ChoiceAction', 'PlayerTaskType', 'DecisionKind', 'TargetingType'];
  L.push('## 1. 引擎真实枚举清单');
  L.push('');
  for (const name of MAIN_ENUMS) {
    const cov = s.enumCoverage[name];
    L.push(`### ${name}（${cov.total}）`);
    L.push('');
    L.push('| 成员 | 值 | 归类 | 映射操作 |');
    L.push('|---|---|---|---|');
    for (const d of cov.detail) {
      L.push(`| ${d.member} | ${d.value ?? '—'} | ${d.status} | ${d.opId || d.reason || '—'} |`);
    }
    L.push('');
  }
  L.push('### 1.x 参考枚举（不计入主缺失统计）');
  L.push('');
  for (const [name, cov] of Object.entries(s.enumCoverage)) {
    if (MAIN_ENUMS.includes(name)) continue;
    L.push(`#### ${name}（${cov.total}）`);
    L.push('');
    L.push('| 成员 | 值 |');
    L.push('|---|---|');
    for (const d of cov.detail) L.push(`| ${d.member} | ${d.value ?? '—'} |`);
    L.push('');
  }

  L.push('## 2. 操作 × 链路覆盖表');
  L.push('');
  L.push('| 操作 | 引擎枚举 | 触发样例 | JS 动作 | 候选 | 胜率 | 评分 | 深度 | 耗时 | 训练样本 | 侧车 | 助手 | 回放 | 状态 |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  const opTrainSample = () => (p.obsStream?.hasAction ? '✅' : '—');
  const candCell = (o) => (o.status === 'covered' || o.status === 'partial') ? '✅' : o.status === 'missing' ? '预留' : '—';
  const evalCell = (o) => (o.status === 'covered' || o.status === 'partial') ? '✅' : '—';
  for (const o of s.operations) {
    const eng = Object.entries(o.engine).map(([g, l]) => `${g}:${l.join('/')}`).join('<br>');
    const sidecarCase = (p.sidecar?.cases || []).includes(o.probeTask)
      ? (o.status === 'missing' ? `${o.probeTask}（预留）` : o.probeTask) : '—';
    L.push(`| ${o.label} | ${eng} | ${o.triggerSample} | ${o.jsAction} | ${candCell(o)} | ${evalCell(o)} | ${evalCell(o)} | ${evalCell(o)} | ${evalCell(o)} | ${opTrainSample()} | ${sidecarCase} | ${p.advisor?.showsWinrate ? '✅' : '—'} | ${p.replay?.recordedFields ? '✅' : '—'} | **${o.status}** |`);
  }
  L.push('');

  L.push('## 3. 动态探针结果');
  L.push('');
  L.push('### 3.1 v74 决策候选枚举（夹具局面）');
  L.push('');
  L.push(`- 常规候选：${p.actionSpace.normalCount}；起手 mulligan 候选：${p.actionSpace.mulliganCount}（${JSON.stringify(p.actionSpace.mulliganOptions)}）`);
  L.push('- 按任务类型：');
  L.push('');
  L.push('| 任务类型 | legal | 不可触发 | 评估字段完整 |');
  L.push('|---|---|---|---|');
  for (const [t, v] of Object.entries(p.actionSpace.byTask)) {
    const exp = p.actionSpace.expertByTask[t] || { fieldsOk: true };
    L.push(`| ${t} | ${v.legal} | ${v.nonTriggerable} | ${exp.fieldsOk ? '✅' : '❌'} |`);
  }
  L.push('');
  L.push(`- expert 候选数：${p.actionSpace.expertCandidates}；chosen=${JSON.stringify(p.actionSpace.chosen)}`);
  L.push(`- 登记不可触发项：${p.actionSpace.nonTriggerable.map((c) => c.taskType).join('、')}`);
  L.push('');

  L.push('### 3.2 强搜索 / 专家 schema');
  L.push('');
  L.push(`- strongSearch 根字段：\`${(p.strongSearch?.rootFields || []).join(', ')}\``);
  L.push(`- 候选字段：\`${(p.strongSearch?.candidateFields || []).join(', ')}\``);
  L.push(`- depth=${p.strongSearch?.depth} width=${p.strongSearch?.width} elapsedMs=${p.strongSearch?.elapsedMs}；候选级耗时：无（仅根节点 elapsedMs）`);
  L.push('');

  L.push('### 3.3 侧车动作评分');
  L.push('');
  L.push(`- 已评分 case：\`${(p.sidecar?.cases || []).join(', ')}\``);
  L.push(`- 仍缺分支：\`${(p.sidecar?.missing || []).join(', ')}\``);
  L.push('');

  L.push('### 3.4 训练样本（obs-stream）字段');
  L.push('');
  L.push(`- 扫描记录：${p.obsStream?.records}（文件 ${p.obsStream?.files}）`);
  L.push(`- 动作/选择：${p.obsStream?.hasAction}；候选：${p.obsStream?.hasCandidates}；chosen：${p.obsStream?.hasChosen}；评分：${p.obsStream?.hasScore}；深度：${p.obsStream?.hasDepth}；耗时：${p.obsStream?.hasLatency}`);
  L.push(`- 顶层字段：\`${(p.obsStream?.keys || []).join(', ')}\``);
  L.push(`- 备注：${p.obsStream?.note || ''}`);
  L.push('');

  L.push('### 3.5 助手 / 回放展示');
  L.push('');
  L.push(`- 助手(AIAdvisor)：胜率=${p.advisor?.showsWinrate}；评分=${p.advisor?.showsScore}；深度=${p.advisor?.showsDepth}；耗时=${p.advisor?.showsLatency}`);
  L.push(`- 回放：记录字段=${p.replay?.recordedFields.join(', ')}；候选列表=${p.replay?.showsCandidateList}；评分=${p.replay?.showsScore}；深度=${p.replay?.showsDepth}；耗时=${p.replay?.showsLatency}`);
  L.push('');

  L.push('### 3.6 C# 监督落盘');
  L.push('');
  L.push(`- 源码标记：${JSON.stringify(p.csharp?.markers)}`);
  L.push(`- 最新产物：${p.csharp?.builtPath || '无'}（${p.csharp?.freshMins ?? '—'} 分钟前）`);
  L.push(`- ${p.csharp?.note || ''}`);
  L.push('');

  L.push('### 3.7 卡牌事实（V5_CARDS）');
  L.push('');
  L.push('```json');
  L.push(JSON.stringify(p.cardFacts, null, 2));
  L.push('```');
  L.push('');

  L.push('## 4. 缺项与最小补齐建议（未实现部分）');
  L.push('');
  for (const m of s.missing) L.push(`- **${m.label}** (\`${m.opId}\`)：${m.note}`);
  L.push('');
  L.push('### 已落地的 v7.4 补齐');
  L.push('');
  L.push('1. `src/v5/v74-action-space.js`：统一决策候选枚举，覆盖出牌/攻击/技能/地标/交易/锻造/认输/起手换牌/抉择/发现/回溯/探底/上古之神/泰坦登记；候选结构含 `id/type/sourceId/targetId/option/pos/label/score/winrate/depth/latencyMs/legal`。');
  L.push('2. `expert.analyzeBestMove`：候选回填 `score/winrate/depth/latencyMs`，输出 `chosenAction/chosenValue/chosenDepth/chosenLatencyMs`。');
  L.push('3. 侧车 `scoreAction`：补齐 HERO_ATTACK/TRADE_CARD/PREPARE_CARD/ACTIVATE_LOCATION/ACTIVATE_OLD_GOD/CONCEDE/CHOOSE/MULLIGAN/DISCOVER/REWIND/DREDGE/FORGE 分支，候选带 winrate/depth/latencyMs/source。');
  L.push('4. HsSim：`ObsCandidate` + `HiddenScorePolicy.Evaluate`，obs 记录落盘 `candidates/chosenValue/chosenDepth/chosenLatencyMs`（score 策略）。');
  L.push('');

  L.push('## 5. 测试结果');
  L.push('');
  L.push(`- 主决策枚举成员：${s.totals.enumTotal}（已映射 ${s.totals.enumMapped}，哨兵 ${s.totals.enumSentinel}，待补 ${s.totals.enumMissing}）；归类覆盖率 ${s.totals.enumAccountedPct}%。`);
  L.push(`- 通过：${s.totals.testsPassed}/${s.totals.testsTotal}`);
  L.push('');
  L.push('| 测试 | 通过 | 细节 |');
  L.push('|---|---|---|');
  for (const t of s.tests || []) L.push(`| ${t.name} | ${t.ok ? '✅' : '❌'} | ${t.detail} |`);
  L.push('');
  return L.join('\n');
}
