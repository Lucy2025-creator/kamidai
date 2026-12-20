# v7.4-C · SoloStone/炉石全决策操作覆盖报告（v7.4 跟进实现回归）

- 生成时间：2026-12-20T14:54:23.123Z
- 枚举来源：SabberStoneCore 源码解析（非记忆）；JS 链路核对自引擎/专家/v74 决策层/侧车/助手/回放代码。
- 口径：`covered`=候选枚举且 expert 回填 winrate/score/depth/latencyMs；`partial`=部分映射/字段缺失；`missing`=无决策映射；`rule`=被动规则；`sentinel`=哨兵。

## 1. 引擎真实枚举清单

### OptionType（3）

| 成员 | 值 | 归类 | 映射操作 |
|---|---|---|---|
| PASS | 1 | sentinel | 哨兵/透传枚举值，不产生可触发决策。 |
| END_TURN | 2 | covered | end-turn |
| POWER | 3 | covered | play-minion |

### ChoiceType（4）

| 成员 | 值 | 归类 | 映射操作 |
|---|---|---|---|
| INVALID | 0 | sentinel | 哨兵/透传枚举值，不产生可触发决策。 |
| MULLIGAN | 1 | partial | mulligan |
| GENERAL | 2 | missing | discover |
| TARGET | 3 | covered | play-spell-target |

### ChoiceAction（15）

| 成员 | 值 | 归类 | 映射操作 |
|---|---|---|---|
| ADAPT | 0 | missing | adapt |
| HAND | 1 | missing | discover |
| SUMMON | 2 | missing | discover |
| HEROPOWER | 3 | covered | hero-power |
| KAZAKUS | 4 | missing | kazakus |
| TRACKING | 5 | missing | tracking |
| INVALID | 6 | sentinel | 哨兵/透传枚举值，不产生可触发决策。 |
| SPELL_RANDOM | 7 | missing | spell-random |
| GLIMMERROOT | 8 | missing | glimmerroot |
| BUILDABEAST | 9 | missing | buildabeast |
| CAST | 10 | missing | discover |
| STACK | 11 | missing | discover |
| REWIND | 12 | partial | rewind |
| RUN_PASSIVE | 13 | partial | play-quest |
| PUT_SECRET | 14 | partial | play-secret |

### PlayerTaskType（11）

| 成员 | 值 | 归类 | 映射操作 |
|---|---|---|---|
| CHOOSE | 0 | partial | mulligan |
| CONCEDE | 1 | partial | concede |
| END_TURN | 2 | covered | end-turn |
| HERO_ATTACK | 3 | partial | attack-hero |
| HERO_POWER | 4 | covered | hero-power |
| MINION_ATTACK | 5 | covered | attack-minion |
| PLAY_CARD | 6 | covered | play-minion |
| TRADE_CARD | 7 | partial | tradeable |
| PREPARE_CARD | 8 | partial | forge |
| ACTIVATE_LOCATION | 9 | partial | play-location |
| ACTIVATE_OLD_GOD | 10 | missing | old-god |

### DecisionKind（6）

| 成员 | 值 | 归类 | 映射操作 |
|---|---|---|---|
| Mulligan | 0 | partial | mulligan |
| GeneralChoice | 1 | missing | discover |
| Options | 2 | covered | end-turn |
| ChooseOne | 3 | partial | choose-one |
| Target | 4 | covered | hero-power |
| SuspendedEffect | 5 | missing | choose-suspended |

### TargetingType（12）

| 成员 | 值 | 归类 | 映射操作 |
|---|---|---|---|
| None | 0 | sentinel | 哨兵/透传枚举值，不产生可触发决策。 |
| Friendly | 1 | covered | buff-target |
| Enemy | 2 | covered | buff-target |
| Minion | 4 | covered | buff-target |
| Hero | 8 | covered | buff-target |
| All | 15 | covered | buff-target |
| FriendlyCharacters | 13 | covered | buff-target |
| EnemyCharacters | 14 | covered | buff-target |
| AllMinions | 7 | covered | buff-target |
| FriendlyMinions | 5 | covered | buff-target |
| EnemyMinions | 6 | covered | buff-target |
| Heroes | 11 | covered | buff-target |

### 1.x 参考枚举（不计入主缺失统计）

#### Mulligan（5）

| 成员 | 值 |
|---|---|
| INVALID | 0 |
| INPUT | 1 |
| DEALING | 2 |
| WAITING | 3 |
| DONE | 4 |

#### HistoryPlayerActionKind（8）

| 成员 | 值 |
|---|---|
| PlayCard | 0 |
| MinionAttack | 1 |
| HeroAttack | 2 |
| HeroPower | 3 |
| TradeCard | 4 |
| PrepareCard | 5 |
| ActivateLocation | 6 |
| ActivateOldGod | 7 |

#### DiscoverEntityAction（5）

| 成员 | 值 |
|---|---|
| Select | 0 |
| Draw | 1 |
| PutOnTop | 2 |
| CopyToHand | 3 |
| CopyToCast | 4 |

#### RejectedOfferAction（3）

| 成员 | 值 |
|---|---|
| Keep | 0 |
| Bottom | 1 |
| Destroy | 2 |

## 2. 操作 × 链路覆盖表

| 操作 | 引擎枚举 | 触发样例 | JS 动作 | 候选 | 胜率 | 评分 | 深度 | 耗时 | 训练样本 | 侧车 | 助手 | 回放 | 状态 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 结束回合 | OptionType:END_TURN<br>PlayerTaskType:END_TURN<br>DecisionKind:Options | 任何回合的合法兜底动作 | end | ✅ | ✅ | ✅ | ✅ | ✅ | — | END_TURN | ✅ | ✅ | **covered** |
| 认输（Concede） | PlayerTaskType:CONCEDE | 玩家主动认输（UI 按钮 / 决策候选） | concede | ✅ | ✅ | ✅ | ✅ | ✅ | — | CONCEDE | ✅ | ✅ | **partial** |
| 英雄技能（含指向目标） | PlayerTaskType:HERO_POWER<br>DecisionKind:Target/Options<br>ChoiceAction:HEROPOWER | 技能可用且费用足够；指向型技能枚举合法目标 | heroPower (+target) | ✅ | ✅ | ✅ | ✅ | ✅ | — | HERO_POWER | ✅ | ✅ | **covered** |
| 随从攻击（随从目标） | PlayerTaskType:MINION_ATTACK<br>DecisionKind:Target/Options | 己方可攻击随从 → 敌方/己方随从 | attack (attacker.type=minion) | ✅ | ✅ | ✅ | ✅ | ✅ | — | MINION_ATTACK | ✅ | ✅ | **covered** |
| 英雄攻击（随从/英雄） | PlayerTaskType:MINION_ATTACK/HERO_ATTACK<br>DecisionKind:Target/Options | 随从打脸；己方武器/英雄攻击力 → 敌方英雄 | attack (target.type=hero) | ✅ | ✅ | ✅ | ✅ | ✅ | — | HERO_ATTACK | ✅ | ✅ | **partial** |
| 攻击先后顺序（多随从/多次攻击） | PlayerTaskType:MINION_ATTACK/HERO_ATTACK | 场面多随从；风怒/超风怒多次攻击；斩杀线顺序 | attack 序列（逐个动作枚举） | ✅ | ✅ | ✅ | ✅ | ✅ | — | MINION_ATTACK | ✅ | ✅ | **partial** |
| 出随从 + 站位 | PlayerTaskType:PLAY_CARD<br>DecisionKind:Options<br>OptionType:POWER | 手牌随从 → 场上 0..board.length 站位 | play (type=minion, pos) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **covered** |
| 法术 + 指向目标 | PlayerTaskType:PLAY_CARD<br>ChoiceType:TARGET<br>DecisionKind:Target | 指向性法术（伤害/buff/消灭/沉默等）枚举合法目标 | play (target) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **covered** |
| 非指向法术 | PlayerTaskType:PLAY_CARD<br>DecisionKind:Options | 无目标法术/buff 全场效果 | play | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **covered** |
| 装备武器 | PlayerTaskType:PLAY_CARD<br>DecisionKind:Options | 手牌武器牌 → 替换/装备 p.weapon | play (type=weapon) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **covered** |
| 打出英雄牌（切换英雄/技能） | PlayerTaskType:PLAY_CARD<br>DecisionKind:Options | 手牌英雄牌 → p.heroCard / 英雄替换 | play (type=hero) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **partial** |
| 布置奥秘 | PlayerTaskType:PLAY_CARD<br>ChoiceAction:PUT_SECRET<br>DecisionKind:Options | 手牌奥秘牌 → p.secrets（≤5、不重复） | play (secret) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **partial** |
| 地标布置与启动 | PlayerTaskType:ACTIVATE_LOCATION/PLAY_CARD<br>DecisionKind:Options | 地标牌入场；已就位地标消耗费用启动效果 | play (location) + location (activate) | ✅ | ✅ | ✅ | ✅ | ✅ | — | ACTIVATE_LOCATION | ✅ | ✅ | **partial** |
| 任务/奖励牌 | PlayerTaskType:PLAY_CARD<br>ChoiceAction:RUN_PASSIVE | 任务牌入手牌并打出；进度满足后奖励自动触发 | play (quest) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **partial** |
| 起手换牌（每张留/换） | ChoiceType:MULLIGAN<br>DecisionKind:Mulligan<br>PlayerTaskType:CHOOSE | 开局起手：逐张保留(keep)或换回(swap)，空保留列表合法 | mulligan (keep/swap) | ✅ | ✅ | ✅ | ✅ | ✅ | — | MULLIGAN | ✅ | ✅ | **partial** |
| 抉择（Choose One 分支） | DecisionKind:ChooseOne<br>PlayerTaskType:CHOOSE<br>OptionType:POWER | 抉择牌/部分随从：主选项 + 分支子选项 | play (option=branchIndex) | ✅ | ✅ | ✅ | ✅ | ✅ | — | CHOOSE | ✅ | ✅ | **partial** |
| 发现（三选一） | ChoiceType:GENERAL<br>ChoiceAction:HAND/STACK/CAST/SUMMON<br>DecisionKind:GeneralChoice<br>PlayerTaskType:CHOOSE | 发现牌：3 候选 → 入手/堆叠/施放/进场 | none（pendingChoice 挂起时枚举） | 预留 | — | — | — | — | — | DISCOVER（预留） | ✅ | ✅ | **missing** |
| 适应性进化（Adapt 三选一） | ChoiceAction:ADAPT<br>ChoiceType:GENERAL | 适应性进化类：3 个进化方向三选一 | none（并入自动 discover） | 预留 | — | — | — | — | — | DISCOVER（预留） | ✅ | ✅ | **missing** |
| 卡扎库斯/药水制造（两步配料） | ChoiceAction:KAZAKUS | 药水配方：两步选择配料，合成药水 | none | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |
| 追踪（三选二/保留选择） | ChoiceAction:TRACKING | 追踪类：展示牌库顶若干，选择保留/弃置 | none | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |
| 微光root（Glimmerroot 抉择） | ChoiceAction:GLIMMERROOT | Glimmerroot 候选选择 | none | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |
| 拼兽（两步合成野兽 BUILDABEAST） | ChoiceAction:BUILDABEAST | 两步连续选择部件合成野兽 | none | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |
| 随机法术（SPELL_RANDOM） | ChoiceAction:SPELL_RANDOM | 随机生成/施放法术 | none（随机效果自动结算） | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |
| 回溯 Rewind | ChoiceAction:REWIND | 回溯类效果：撤回实体/状态选择 | none（rewind 效果 op 内部自动处理） | ✅ | ✅ | ✅ | ✅ | ✅ | — | REWIND | ✅ | ✅ | **partial** |
| 选择置入奥秘（PUT_SECRET） | ChoiceAction:PUT_SECRET | 从候选奥秘中选择一张置入己方奥秘区 | none（见 play-secret） | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |
| 锻造 Forge（PrepareCard） | PlayerTaskType:PREPARE_CARD | 手牌可锻造牌支付 2 费锻造升级 | forge | ✅ | ✅ | ✅ | ✅ | ✅ | — | PREPARE_CARD | ✅ | ✅ | **partial** |
| 交易 Tradeable | PlayerTaskType:TRADE_CARD | 手牌可交易牌支付 1 费回牌库并抽一张 | trade | ✅ | ✅ | ✅ | ✅ | ✅ | — | TRADE_CARD | ✅ | ✅ | **partial** |
| 泰坦三技能 | DecisionKind:ChooseOne<br>PlayerTaskType:CHOOSE | 泰坦随从登场：三个限定技能三选一轮次使用 | play (option=titanIndex)（字段预留） | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |
| 磁力 Magnetic（贴友方机械） | PlayerTaskType:PLAY_CARD<br>DecisionKind:Target | 磁力机械 → 友方机械随从（合体）或直接进场 | play (target=friendlyMech) / play (pos) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **covered** |
| 探底 Dredge | ChoiceType:GENERAL<br>PlayerTaskType:CHOOSE | 展示牌库底若干，选择一张置入手牌 | none（dredge 效果自动择优） | 预留 | — | — | — | — | — | DREDGE（预留） | ✅ | ✅ | **missing** |
| 回响 Echo / 双生法术 Twinspell | PlayerTaskType:PLAY_CARD | 回响：本回合再次使用；双生法术：施放后复制入手 | none（被动自动复制/再用） | — | — | — | — | — | — | PLAY_CARD | ✅ | ✅ | **rule** |
| 过载 Overload（被动规则） | PlayerTaskType:PLAY_CARD | 出牌积累过载，下回合锁定法力水晶 | rule（无独立动作） | — | — | — | — | — | — | PLAY_CARD | ✅ | ✅ | **rule** |
| Buff/消灭/沉默等指向目标选择 | ChoiceType:TARGET<br>DecisionKind:Target<br>TargetingType:Friendly/Enemy/Minion/Hero/All/FriendlyCharacters/EnemyCharacters/AllMinions/FriendlyMinions/EnemyMinions/Heroes | 增益/解场/沉默/治疗等指向己方/敌方随从/英雄 | play (target) | ✅ | ✅ | ✅ | ✅ | ✅ | — | PLAY_CARD | ✅ | ✅ | **covered** |
| 激活上古之神（ACTIVATE_OLD_GOD） | PlayerTaskType:ACTIVATE_OLD_GOD | 上古之神组件满足后激活 | none | 预留 | — | — | — | — | — | ACTIVATE_OLD_GOD（预留） | ✅ | ✅ | **missing** |
| 悬浮效果续接选择（SuspendedEffect） | DecisionKind:SuspendedEffect | 被挂起的效果续接选择（SelectEntityThenContinue 等） | none | 预留 | — | — | — | — | — | CHOOSE（预留） | ✅ | ✅ | **missing** |

## 3. 动态探针结果

### 3.1 v74 决策候选枚举（夹具局面）

- 常规候选：17；起手 mulligan 候选：25（[null,null,null,null,null,null,null,null,null,null,null,null,"keep","swap","keep","swap","keep","swap","keep","swap",null,null,null,null,null]）
- 按任务类型：

| 任务类型 | legal | 不可触发 | 评估字段完整 |
|---|---|---|---|
| PLAY_CARD | 7 | 0 | ✅ |
| HERO_POWER | 1 | 0 | ✅ |
| MINION_ATTACK | 2 | 0 | ✅ |
| END_TURN | 1 | 0 | ✅ |
| CONCEDE | 1 | 0 | ✅ |
| DISCOVER | 0 | 1 | ✅ |
| REWIND | 0 | 1 | ✅ |
| DREDGE | 0 | 1 | ✅ |
| ACTIVATE_OLD_GOD | 0 | 1 | ✅ |
| CHOOSE | 0 | 1 | ✅ |

- expert 候选数：17；chosen={"action":{"type":"play","handIndex":2},"value":0.8803,"depth":2,"latencyMs":26,"winrate":0.599}
- 登记不可触发项：DISCOVER、REWIND、DREDGE、ACTIVATE_OLD_GOD、CHOOSE

### 3.2 强搜索 / 专家 schema

- strongSearch 根字段：`acts, best, candidates, cfg, elapsedMs, errors, lethal, nodes, value`
- 候选字段：`action, mixed, prior, terminal, value`
- depth=2 width=4 elapsedMs=12；候选级耗时：无（仅根节点 elapsedMs）

### 3.3 侧车动作评分

- 已评分 case：`END_TURN, HERO_POWER, MINION_ATTACK, HERO_ATTACK, PLAY_CARD, TRADE_CARD, PREPARE_CARD, FORGE, ACTIVATE_LOCATION, ACTIVATE_OLD_GOD, CONCEDE, CHOOSE, MULLIGAN, DISCOVER, REWIND, DREDGE`
- 仍缺分支：``

### 3.4 训练样本（obs-stream）字段

- 扫描记录：82（文件 2）
- 动作/选择：false；候选：false；chosen：false；评分：false；深度：false；耗时：false
- 顶层字段：`decisionIndex, gameId, heroId, obs, obs.opponent, obs.opponent.armor, obs.opponent.baseMana, obs.opponent.board, obs.opponent.board.0, obs.opponent.board.0.atk, obs.opponent.board.0.charge, obs.opponent.board.0.divineShield, obs.opponent.board.0.frozen, obs.opponent.board.0.hp, obs.opponent.board.0.id, obs.opponent.board.0.lifesteal, obs.opponent.board.0.name, obs.opponent.board.0.rush, obs.opponent.board.0.stealth, obs.opponent.board.0.taunt, obs.opponent.board.0.windfury, obs.opponent.board.1, obs.opponent.board.1.atk, obs.opponent.board.1.charge, obs.opponent.board.1.divineShield, obs.opponent.board.1.frozen, obs.opponent.board.1.hp, obs.opponent.board.1.id, obs.opponent.board.1.lifesteal, obs.opponent.board.1.name, obs.opponent.board.1.rush, obs.opponent.board.1.stealth, obs.opponent.board.1.taunt, obs.opponent.board.1.windfury, obs.opponent.board.2, obs.opponent.board.2.atk, obs.opponent.board.2.charge, obs.opponent.board.2.divineShield, obs.opponent.board.2.frozen, obs.opponent.board.2.hp, obs.opponent.board.2.id, obs.opponent.board.2.lifesteal, obs.opponent.board.2.name, obs.opponent.board.2.rush, obs.opponent.board.2.stealth, obs.opponent.board.2.taunt, obs.opponent.board.2.windfury, obs.opponent.board.3, obs.opponent.board.3.atk, obs.opponent.board.3.charge, obs.opponent.board.3.divineShield, obs.opponent.board.3.frozen, obs.opponent.board.3.hp, obs.opponent.board.3.id, obs.opponent.board.3.lifesteal, obs.opponent.board.3.name, obs.opponent.board.3.rush, obs.opponent.board.3.stealth, obs.opponent.board.3.taunt, obs.opponent.board.3.windfury, obs.opponent.board.4, obs.opponent.board.4.atk, obs.opponent.board.4.charge, obs.opponent.board.4.divineShield, obs.opponent.board.4.frozen, obs.opponent.board.4.hp, obs.opponent.board.4.id, obs.opponent.board.4.lifesteal, obs.opponent.board.4.name, obs.opponent.board.4.rush, obs.opponent.board.4.stealth, obs.opponent.board.4.taunt, obs.opponent.board.4.windfury, obs.opponent.board.5, obs.opponent.board.5.atk, obs.opponent.board.5.charge, obs.opponent.board.5.divineShield, obs.opponent.board.5.frozen, obs.opponent.board.5.hp, obs.opponent.board.5.id, obs.opponent.board.5.lifesteal, obs.opponent.board.5.name, obs.opponent.board.5.rush, obs.opponent.board.5.stealth, obs.opponent.board.5.taunt, obs.opponent.board.5.windfury, obs.opponent.board.6, obs.opponent.board.6.atk, obs.opponent.board.6.charge, obs.opponent.board.6.divineShield, obs.opponent.board.6.frozen, obs.opponent.board.6.hp, obs.opponent.board.6.id, obs.opponent.board.6.lifesteal, obs.opponent.board.6.name, obs.opponent.board.6.rush, obs.opponent.board.6.stealth, obs.opponent.board.6.taunt, obs.opponent.board.6.windfury, obs.opponent.deckCount, obs.opponent.fatigue, obs.opponent.handCount, obs.opponent.heroClass, obs.opponent.heroName, obs.opponent.hp, obs.opponent.locations, obs.opponent.mana, obs.opponent.played, obs.opponent.played.0, obs.opponent.played.1, obs.opponent.played.10, obs.opponent.played.11, obs.opponent.played.12, obs.opponent.played.13, obs.opponent.played.14, obs.opponent.played.15, obs.opponent.played.16, obs.opponent.played.17, obs.opponent.played.2, obs.opponent.played.3, obs.opponent.played.4, obs.opponent.played.5, obs.opponent.played.6, obs.opponent.played.7, obs.opponent.played.8, obs.opponent.played.9, obs.opponent.quests, obs.opponent.secretCount, obs.opponent.secretsFired, obs.opponent.weapon, obs.opponent.weapon.atk, obs.opponent.weapon.durability, obs.self, obs.self.armor, obs.self.baseMana, obs.self.board, obs.self.board.0, obs.self.board.0.atk, obs.self.board.0.charge, obs.self.board.0.divineShield, obs.self.board.0.frozen, obs.self.board.0.hp, obs.self.board.0.id, obs.self.board.0.lifesteal, obs.self.board.0.name, obs.self.board.0.rush, obs.self.board.0.stealth, obs.self.board.0.taunt, obs.self.board.0.windfury, obs.self.board.1, obs.self.board.1.atk, obs.self.board.1.charge, obs.self.board.1.divineShield, obs.self.board.1.frozen, obs.self.board.1.hp, obs.self.board.1.id, obs.self.board.1.lifesteal, obs.self.board.1.name, obs.self.board.1.rush, obs.self.board.1.stealth, obs.self.board.1.taunt, obs.self.board.1.windfury, obs.self.board.2, obs.self.board.2.atk, obs.self.board.2.charge, obs.self.board.2.divineShield, obs.self.board.2.frozen, obs.self.board.2.hp, obs.self.board.2.id, obs.self.board.2.lifesteal, obs.self.board.2.name, obs.self.board.2.rush, obs.self.board.2.stealth, obs.self.board.2.taunt, obs.self.board.2.windfury, obs.self.board.3, obs.self.board.3.atk, obs.self.board.3.charge, obs.self.board.3.divineShield, obs.self.board.3.frozen, obs.self.board.3.hp, obs.self.board.3.id, obs.self.board.3.lifesteal, obs.self.board.3.name, obs.self.board.3.rush, obs.self.board.3.stealth, obs.self.board.3.taunt, obs.self.board.3.windfury, obs.self.board.4, obs.self.board.4.atk, obs.self.board.4.charge, obs.self.board.4.divineShield, obs.self.board.4.frozen, obs.self.board.4.hp, obs.self.board.4.id, obs.self.board.4.lifesteal, obs.self.board.4.name, obs.self.board.4.rush, obs.self.board.4.stealth, obs.self.board.4.taunt, obs.self.board.4.windfury, obs.self.board.5, obs.self.board.5.atk, obs.self.board.5.charge, obs.self.board.5.divineShield, obs.self.board.5.frozen, obs.self.board.5.hp, obs.self.board.5.id, obs.self.board.5.lifesteal, obs.self.board.5.name, obs.self.board.5.rush, obs.self.board.5.stealth, obs.self.board.5.taunt, obs.self.board.5.windfury, obs.self.deckCount, obs.self.fatigue, obs.self.hand, obs.self.hand.0, obs.self.hand.0.atk, obs.self.hand.0.cost, obs.self.hand.0.health, obs.self.hand.0.id, obs.self.hand.0.name, obs.self.hand.0.type, obs.self.hand.1, obs.self.hand.1.atk, obs.self.hand.1.cost, obs.self.hand.1.health, obs.self.hand.1.id, obs.self.hand.1.name, obs.self.hand.1.type, obs.self.hand.2, obs.self.hand.2.atk, obs.self.hand.2.cost, obs.self.hand.2.health, obs.self.hand.2.id, obs.self.hand.2.name, obs.self.hand.2.type, obs.self.hand.3, obs.self.hand.3.atk, obs.self.hand.3.cost, obs.self.hand.3.health, obs.self.hand.3.id, obs.self.hand.3.name, obs.self.hand.3.type, obs.self.hand.4, obs.self.hand.4.atk, obs.self.hand.4.cost, obs.self.hand.4.health, obs.self.hand.4.id, obs.self.hand.4.name, obs.self.hand.4.type, obs.self.hand.5, obs.self.hand.5.atk, obs.self.hand.5.cost, obs.self.hand.5.health, obs.self.hand.5.id, obs.self.hand.5.name, obs.self.hand.5.type, obs.self.hand.6, obs.self.hand.6.atk, obs.self.hand.6.cost, obs.self.hand.6.health, obs.self.hand.6.id, obs.self.hand.6.name, obs.self.hand.6.type, obs.self.hand.7, obs.self.hand.7.atk, obs.self.hand.7.cost, obs.self.hand.7.health, obs.self.hand.7.id, obs.self.hand.7.name, obs.self.hand.7.type, obs.self.hand.8, obs.self.hand.8.atk, obs.self.hand.8.cost, obs.self.hand.8.health, obs.self.hand.8.id, obs.self.hand.8.name, obs.self.hand.8.type, obs.self.handCount, obs.self.heroClass, obs.self.heroName, obs.self.hp, obs.self.locations, obs.self.mana, obs.self.played, obs.self.played.0, obs.self.played.1, obs.self.played.10, obs.self.played.11, obs.self.played.12, obs.self.played.13, obs.self.played.14, obs.self.played.15, obs.self.played.16, obs.self.played.17, obs.self.played.18, obs.self.played.19, obs.self.played.2, obs.self.played.3, obs.self.played.4, obs.self.played.5, obs.self.played.6, obs.self.played.7, obs.self.played.8, obs.self.played.9, obs.self.quests, obs.self.secretCount, obs.self.secretsFired, obs.self.weapon, obs.self.weapon.atk, obs.self.weapon.durability, opponentHeroId, opponentPlayed, opponentPlayed.0, opponentPlayed.1, opponentPlayed.10, opponentPlayed.11, opponentPlayed.2, opponentPlayed.3, opponentPlayed.4, opponentPlayed.5, opponentPlayed.6, opponentPlayed.7, opponentPlayed.8, opponentPlayed.9, playerSide, turn, turns`
- 备注：磁盘 obs 记录为 C# 字段补齐前落盘；candidates/chosenAction/value/depth/latencyMs 需在下次 SoloStone 重建 + 监督对局后随新记录出现。

### 3.5 助手 / 回放展示

- 助手(AIAdvisor)：胜率=true；评分=true；深度=false；耗时=false
- 回放：记录字段=side, name, type, target, atRound, winRate, board；候选列表=false；评分=false；深度=false；耗时=false

### 3.6 C# 监督落盘

- 源码标记：{"candidates":true,"chosenValue":true,"chosenDepth":true,"chosenLatencyMs":true,"evaluate":true,"obsCandidate":true}
- 最新产物：third_party\SoloStone\sim\HsSim\bin\Debug\net10.0\HsSim.dll（94.9 分钟前）
- 源码已编译通过（dotnet build --no-restore，0 错误）；运行中的 SoloStone 实例未重启，仍使用既有 DLL，待下次重建后生效。

### 3.7 卡牌事实（V5_CARDS）

```json
{
  "titan": 0,
  "hero": 121,
  "weapon": 627,
  "location": 166,
  "secret": 212,
  "tradeable": 116,
  "forge": 64,
  "chooseOne": 216,
  "magnetic": 74
}
```

## 4. 缺项与最小补齐建议（未实现部分）

- **发现（三选一）** (`discover`)：无挂起选择时登记为不可触发（legal:false）；引擎内 discover 效果自动择优，三选一决策尚未交给候选/胜率链路。
- **适应性进化（Adapt 三选一）** (`adapt`)：ADAPT 候选选择未单独建模；走通用自动择优路径。
- **卡扎库斯/药水制造（两步配料）** (`kazakus`)：两步连续选择（NextChoice）未桥接；牌表无对应可触发夹具。
- **追踪（三选二/保留选择）** (`tracking`)：TRACKING 选择链路未桥接。
- **微光root（Glimmerroot 抉择）** (`glimmerroot`)：GLIMMERROOT 候选选择未桥接；牌表内无对应夹具。
- **拼兽（两步合成野兽 BUILDABEAST）** (`buildabeast`)：BUILDABEAST 双步选择未桥接；无夹具。
- **随机法术（SPELL_RANDOM）** (`spell-random`)：SPELL_RANDOM 为随机生成分支，无玩家决策；引擎侧仅作分类标记。
- **选择置入奥秘（PUT_SECRET）** (`put-secret-choice`)：选择奥秘候选的决策动作未枚举；仅有直接打出奥秘牌的链路。
- **泰坦三技能** (`titan`)：engine.js 读取 c.titan 数组生成 option 分支；V5_CARDS 中 titan 卡组为 0 张，链路实际不可触发（已登记原因）。
- **探底 Dredge** (`dredge`)：engine.js dredge 自动选择；探底决策动作未暴露；无挂起选择时登记不可触发。
- **激活上古之神（ACTIVATE_OLD_GOD）** (`old-god`)：ActivateOldGodTask 在我方动作空间无对应动作类型；无夹具触发（已登记原因）。
- **悬浮效果续接选择（SuspendedEffect）** (`choose-suspended`)：SuspendedEffect 续接选择未桥接到我方决策。

### 已落地的 v7.4 补齐

1. `src/v5/v74-action-space.js`：统一决策候选枚举，覆盖出牌/攻击/技能/地标/交易/锻造/认输/起手换牌/抉择/发现/回溯/探底/上古之神/泰坦登记；候选结构含 `id/type/sourceId/targetId/option/pos/label/score/winrate/depth/latencyMs/legal`。
2. `expert.analyzeBestMove`：候选回填 `score/winrate/depth/latencyMs`，输出 `chosenAction/chosenValue/chosenDepth/chosenLatencyMs`。
3. 侧车 `scoreAction`：补齐 HERO_ATTACK/TRADE_CARD/PREPARE_CARD/ACTIVATE_LOCATION/ACTIVATE_OLD_GOD/CONCEDE/CHOOSE/MULLIGAN/DISCOVER/REWIND/DREDGE/FORGE 分支，候选带 winrate/depth/latencyMs/source。
4. HsSim：`ObsCandidate` + `HiddenScorePolicy.Evaluate`，obs 记录落盘 `candidates/chosenValue/chosenDepth/chosenLatencyMs`（score 策略）。

## 5. 测试结果

- 主决策枚举成员：51（已映射 33，哨兵 4，待补 14）；归类覆盖率 100%。
- 通过：6/6

| 测试 | 通过 | 细节 |
|---|---|---|
| v74 决策层产出候选且任务类型可归类 | ✅ | candidates=17 tasks=["PLAY_CARD","HERO_POWER","MINION_ATTACK","END_TURN","CONCEDE","DISCOVER","REWIND","DREDGE","ACTIVATE_OLD_GOD","CHOOSE"] |
| 每个 legal 候选均带 winrate/score/depth/latencyMs | ✅ | badLegal=0 |
| expert 回填 chosenAction/value/depth/latencyMs | ✅ | chosen={"action":{"type":"play","handIndex":2},"value":0.8803,"depth":2,"latencyMs":26,"winrate":0.599} |
| 侧车 scoreAction 补齐任务类型分支 | ✅ | cases=["END_TURN","HERO_POWER","MINION_ATTACK","HERO_ATTACK","PLAY_CARD","TRADE_CARD","PREPARE_CARD","FORGE","ACTIVATE_LOCATION","ACTIVATE_OLD_GOD","CONCEDE","CHOOSE","MULLIGAN","DISCOVER","REWIND","DREDGE"] missing=[] |
| 侧车候选携带 winrate/score/depth/latencyMs | ✅ | winrate/depth/latencyMs present in actionsOut |
| C# 落盘 candidates/chosenValue/chosenDepth/chosenLatencyMs 字段已接入 | ✅ | {"candidates":true,"chosenValue":true,"chosenDepth":true,"chosenLatencyMs":true,"evaluate":true,"obsCandidate":true} |
