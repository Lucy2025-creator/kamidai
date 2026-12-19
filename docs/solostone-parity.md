# SoloStone × 本地引擎 卡牌效果一致性比对（第一阶段）

- 生成时间：2026-12-18T22:19:45.327Z
- SoloStone 卡定义总数：3709（1602 个 .cs，递归 CardSets）
- 命中本地：HS_FULL 2295 / HS_TOKENS 432 / 未命中 982
- 纳入四类比对：2727 张

## 一、四类计数与一致率

| 类别 | 数量 | 占比对上比例 |
| --- | ---: | ---: |
| 一致（matched） | 1529 | 56.1% |
| 语义偏差（divergent） | 639 | 23.4% |
| 本地缺失（ssMissing） | 261 | 9.6% |
| 本地多余（localExtra） | 298 | 10.9% |
| **一致率** | **56.1%** | 一致 / 纳入比对 |

## 二、Top 缺口榜（供下一阶段移植排优先级）

### 2.1 本地缺失卡中 SoloStone task class 频次 Top 30

| 任务类 | 出现卡数 |
| --- | ---: |
| AddEnchantmentTask | 79 |
| AdaptiveCostEffect | 18 |
| SummonTask | 15 |
| AdaptTask | 14 |
| AdaptiveEffect | 13 |
| ChangeEntityTask | 12 |
| TransformTask | 11 |
| CopyTask | 11 |
| DamageTask | 10 |
| QuestProgressTask | 9 |
| MagneticTask | 8 |
| RandomMinionTask | 7 |
| AddCardTo | 7 |
| MoveToGraveYard | 7 |
| SummonOpTask | 6 |
| DrawTask | 6 |
| AddStackTo | 6 |
| DamageNumberTask | 5 |
| DestroyTask | 5 |
| ControlTask | 4 |
| RemoveFromHand | 4 |
| RandomCardTask | 4 |
| WeaponTask | 4 |
| RemoveFromDeck | 4 |
| ReturnHandTask | 3 |
| TransformMinionTask | 3 |
| HealFullTask | 3 |
| SilenceTask | 3 |
| SummonCopyTask | 3 |
| SummonStackTask | 3 |

### 2.2 本地缺失/偏差中缺的本地 op Top 20

| 本地 op | 出现卡数 |
| --- | ---: |
| buff | 205 |
| copyCard | 55 |
| discover | 39 |
| summon | 19 |
| destroy | 19 |
| addToHand | 12 |
| reveal | 12 |
| resurrect | 11 |
| transform | 11 |
| manaMax | 9 |
| shuffleDeck | 8 |
| reduceCost | 8 |
| discard | 4 |
| heroPower | 4 |
| oppDraw | 3 |
| summonCopy | 3 |
| addKw | 3 |
| heal | 3 |
| forceAttack | 3 |
| draw | 3 |

### 2.3 本地多余/偏差中多出的本地 op Top 20

| 本地 op | 出现卡数 |
| --- | ---: |
| damage | 143 |
| addToHand | 131 |
| summon | 120 |
| buff | 96 |
| addKw | 85 |
| draw | 76 |
| destroy | 46 |
| summonCopy | 33 |
| reduceCost | 28 |
| discover | 26 |
| heal | 22 |
| shuffleDeck | 21 |
| bounce | 17 |
| armor | 15 |
| setStats | 15 |
| buffWeapon | 14 |
| transform | 12 |
| freeze | 10 |
| castRandomSpell | 9 |
| heroAtk | 7 |

### 2.4 未映射的 SoloStone task class Top 30

| 任务类 | 出现次数 |
| --- | ---: |
| Doppelgangster | 3 |
| DiamondSpellstone | 3 |
| JusticarTrueheart | 2 |
| SwapDecks | 2 |
| DarknessCandle | 2 |
| CastRandomSecret | 2 |
| Betrayal | 2 |
| PatchesThePirate | 1 |
| MayorNoggenfogger | 1 |
| KezanMystic | 1 |
| Jeeves | 1 |
| PutRandomSecret | 1 |
| Simulacrum | 1 |
| ExplosiveRunes | 1 |
| LynessaSunsorrow | 1 |
| Kingsbane | 1 |
| RenonunceDarkness | 1 |
| GetRandomDrBoomHeroPower | 1 |
| ArchmageVargoth | 1 |
| ArcaneKeysmith | 1 |
| GetRandomPastLegendary | 1 |
| TessGreymane | 1 |
| Shudderwock | 1 |
| AzalinaSoulthief | 1 |
| Zuljin | 1 |
| MastersCall | 1 |
| ImmortalPrelate | 1 |
| LivingMana | 1 |
| CuriousGlimmerroot | 1 |
| UngoroPack | 1 |

## 三、前 40 张差异样例

> 顺序：语义偏差 → 本地缺失 → 本地多余；字段：ssId / 名称 / kind / ssOps → localOps / 差异原因。

| ssId | 名称 | kind | SoloStone ops | 本地 ops | 差异 |
| --- | --- | --- | --- | --- | --- |
| BRM_002 | Flamewaker | trigger | damage | damage | value=[{"op":"damage","ss":1,"local":2}] |
| BRM_003 | Dragon's Breath | aura | damage | damage | trigger=[{"ss":"aura","local":["spell"]}] |
| BRM_001 | Solemn Vigil | aura | draw | draw | trigger=[{"ss":"aura","local":["spell"]}] |
| BRM_017 | Resurrect | spell-script | resurrect | summon | missingInLocal=["resurrect"]；extraInLocal=["summon"] |
| BRM_007 | Gang Up | spell-script | copyCard | shuffleDeck | missingInLocal=["copyCard"]；extraInLocal=["shuffleDeck"] |
| BRM_006 | Imp Gang Boss | trigger | summon | summon | trigger=[{"ss":"trigger","local":["battlecry"]}] |
| BRM_016 | Axe Flinger | trigger | damage | damage | trigger=[{"ss":"trigger","local":["battlecry"]}] |
| BRM_015 | Revenge | spell-script | damage | damage | value=[{"op":"damage","ss":3,"local":1}] |
| BRM_022 | Dragon Egg | trigger | summon | summon | trigger=[{"ss":"trigger","local":["battlecry"]}] |
| BRM_030 | Nefarian | spell-script | discover,buff | addToHand | missingInLocal=["discover","buff"]；extraInLocal=["addToHand"] |
| BRM_031 | Chromaggus | trigger | copyCard | addToHand | missingInLocal=["copyCard"]；extraInLocal=["addToHand"] |
| CFM_616 | Pilfered Power | spell-script | manaMax | manaMax | value=[{"op":"manaMax","ss":0,"local":1}] |
| CFM_811 | Lunar Visions | spell-script | draw,buff | draw | missingInLocal=["buff"] |
| CFM_660 | Manic Soulcaster | spell-script | copyCard | shuffleDeck | missingInLocal=["copyCard"]；extraInLocal=["shuffleDeck"] |
| CFM_623 | Greater Arcane Missiles | spell-script | damage | damage | value=[{"op":"damage","ss":1,"local":3}] |
| CFM_800 | Getaway Kodo | secret | copyCard | bounce | missingInLocal=["copyCard"]；extraInLocal=["bounce"] |
| CFM_905 | Small-Time Recruits | spell-script | draw | draw | value=[{"op":"draw","ss":3,"local":1}] |
| CFM_604 | Greater Healing Potion | spell-script | heal | heal,draw | extraInLocal=["draw"] |
| CFM_661 | Pint-Size Potion | enchantment | buff | buff | target=[{"op":"buff","ss":"EntityType.OP_MINIONS","local":"allEnemyMinions"}] |
| CFM_781 | Shaku, the Collector | trigger | discover,buff | addToHand | missingInLocal=["discover","buff"]；extraInLocal=["addToHand"] |
| CFM_690 | Jade Shuriken | spell-script | damage,summon | damage | missingInLocal=["summon"] |
| CFM_697 | Lotus Illusionist | trigger | transform | transform | value=[{"op":"transform","ss":2,"local":1}] |
| CFM_707 | Jade Lightning | spell-script | damage,summon | damage,summon | value=[{"op":"damage","ss":4,"local":3}] |
| CFM_663 | Kabal Trafficker | trigger | summon,buff | addToHand | missingInLocal=["summon","buff"]；extraInLocal=["addToHand"] |
| CFM_608 | Blastcrystal Potion | spell-script | destroy,manaMax | destroy | missingInLocal=["manaMax"] |
| CFM_752 | Stolen Goods | spell-script | buff | draw,buff | extraInLocal=["draw"] |
| CFM_940 | I Know a Guy | spell-script | discover | discover,buff | extraInLocal=["buff"] |
| CFM_064 | Blubber Baron | trigger | buff | buff | target=[{"op":"buff","ss":"EntityType.SOURCE","local":"friendlyMinion"}]；trigger |
| CFM_095 | Weasel Tunneler | deathrattle | shuffleDeck | shuffleEnemyDeck | missingInLocal=["shuffleDeck"]；extraInLocal=["shuffleEnemyDeck"] |
| CFM_325 | Small-Time Buccaneer | aura | buff | buff | value=[{"op":"buff","ss":2,"local":0}] |
| CFM_341 | Sergeant Sally | deathrattle | damage | damage | target=[{"op":"damage","ss":"EntityType.OP_MINIONS","local":"allEnemyMinions"}] |
| CFM_344 | Finja, the Flying Star | trigger | summon | destroy,recruit | missingInLocal=["summon"]；extraInLocal=["destroy","recruit"]；trigger=[{"ss":"tri |
| CFM_619 | Kabal Chemist | spell-script | addToHand,buff | addToHand | missingInLocal=["buff"] |
| CFM_637 | Patches the Pirate | trigger |  | recruit | unknownSsTasks=["PatchesThePirate"] |
| CFM_651 | Naga Corsair | enchantment | buff | buffWeapon | missingInLocal=["buff"]；extraInLocal=["buffWeapon"] |
| CFM_652 | Second-Rate Bruiser | aura | reduceCost | reduceCost | trigger=[{"ss":"aura","local":["battlecry"]}] |
| CFM_667 | Bomb Squad | deathrattle | damage | damage | target=[{"op":"damage","ss":"EntityType.HERO","local":"enemyMinion"}] |
| CFM_668 | Doppelgangster | spell-script |  | summonCopy | unknownSsTasks=["Doppelgangster"] |
| CFM_669 | Burgly Bully | trigger | addToHand | addToHand | trigger=[{"ss":"trigger","local":["battlecry"]}] |
| CFM_672 | Madam Goya | spell-script | destroy,shuffleDeck,summon | summonCopy | missingInLocal=["destroy","shuffleDeck","summon"]；extraInLocal=["summonCopy"] |

## 四、统计口径与方法

- 仅比对命中本地（HS_FULL 优先，其次 HS_TOKENS）的卡；未命中卡不进四类。
- SoloStone task class 经 SS_TASK_TO_OP 映射为本地 op；映射为 null 的条件/旗帜/脚手架不计入实质效果。
- 一致：两侧实质 op 集合相同，且可提取的数值/目标/触发无冲突。
- 语义偏差：两侧都有实质效果，但 op 覆盖、数值、目标类别或触发时机有差异（diff 字段列出差异项）。
- 本地缺失：SoloStone 有实质任务，本地 effects 为空或仅 noop。
- 本地多余：本地有 effects，SoloStone 映射后无实质任务且不含未映射委托；若 ss 含未映射委托/任务（SpecificTask 等），保守归入语义偏差待核对。

### 局限

- 第一阶段为可核对的粗粒度比对：op 类别对齐即视为主效果匹配，不做牌内分支/条件谓词逐条等价证明。
- 数值比对取每侧首个同 op 参数；目标类别为粗映射（minion/hero/self/friendly/enemy/all），TARGET 等依赖上下文的目标不做强判。
- ComplexTask 包装内的成员与 CustomTask 委托逻辑未展开，可能被归入未知类或脚手架。

### 未命中本地分布

- 命中 HS_FULL：2295；命中 HS_TOKENS：432；都未命中：982
- 未命中分类：附魔(e 结尾) 629 / 衍生物(t 结尾) 20 / 其他 333
- 其他后缀样本：BRM_027h, BRM_027p, BRM_027pH, BRM_010a, BRM_010b, CFM_308a, CFM_308b, CFM_602a, CFM_602b, CFM_643e2, CFM_611e2, CFM_621e2, CFM_621e3, TB_HealthAttackSwap_Ench, CFM_712_t02, CFM_712_t03, CFM_712_t05, CFM_712_t06, CFM_712_t08, CFM_712_t09, CFM_712_t10, CFM_712_t11, CFM_712_t12, CFM_712_t13, CFM_712_t14, CFM_712_t15, CFM_712_t16, CFM_712_t17, CFM_712_t18, CFM_712_t19

## 五、产物

- `data/solostone-effects.json`：SoloStone 全量卡效果规格（ss-extract.mjs 产出）
- `docs/solostone-parity.json`：四类逐卡清单、计数、映射表与缺口排行（本文件数据源）
- `scripts/ss-extract.mjs` / `scripts/ss-diff.mjs`：可重复运行：`node scripts/ss-extract.mjs && node scripts/ss-diff.mjs`
