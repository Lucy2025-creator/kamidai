# SoloStone ↔ 本地引擎 行为对齐（parity）报告

- 生成时间：2026-12-19T16:39:33.745Z
- 场景总数：**1905**；确定性一致：**1172**；确定性不一致：**215**；随机牌未严格比对：**482**（其中观测一致 251）；SoloStone 未实现(ssStub)：**12**；SS 缺失：**0**；SS 沙箱前置条件不满足：**24**；本地异常：**0**
- 确定性一致率（一致 / (一致+不一致)）：**84.5%**
- 覆盖占位率（一致 / 全部场景）：**61.5%**

## 方法

1. 以 `third_party/SoloStone` 内嵌 SabberStoneCore 为唯一权威。从 `data/solostone-effects.json` 取全部命中本地卡表、有可执行效果的牌（含衍生物 token），不再按效果族截断抽样。
2. 同一初始沙箱：P1=法师（本地 player）、P2=战士（enemy），双方英雄 22 血 / 0 甲 / 10 费 / 30 张 4/5 白板牌库；按目标类型在场面预置同数值白板随从；手牌只放被测牌。
3. SS 侧由 HsSim `probe` 子命令（`third_party/SoloStone/sim/HsSim/ProbeRunner.cs`）用真实规则执行；本地侧由 `src/v5/engine.js` 同一沙箱执行（死亡/光环走真实结算）。
4. 对比：血量/护甲/法力/奥秘/武器绝对值逐项比对；手牌/牌库因 SS 开局自带 3/4 张手牌，比较 after-before 增量；场面按攻血/冻结/关键词（taunt,charge,rush,divineShield,lifesteal,windfury,stealth）多重集合比对。
5. 文本含「随机/50%/几率」或随机任务类效果单列为随机牌，不计入确定性一致率分母；SS 未实现/缺失/本地异常单列。

## 覆盖率（按卡 / 按衍生物 / 环境与职业牌组）

| 分组 | 场景总数 | 可对局(探针) | 确定性一致 | 确定性不一致 | 随机 一致/不一致 | SS未实现 | SS缺失 | 本地异常 | 确定性一致率 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 全部 | 1905 | 1869 | 1172 | 215 | 251/231 | 12 | 0 | 0 | 84.5% |
| 卡牌（非衍生物） | 1686 | 1654 | 1006 | 205 | 232/211 | 9 | 0 | 0 | 83.1% |
| 衍生物 token | 219 | 215 | 166 | 10 | 19/20 | 3 | 0 | 0 | 94.3% |
| 环境+职业牌组用卡 | 64 | 61 | 40 | 10 | 5/6 | 0 | 0 | 0 | 80.0% |

> 选取阶段跳过：无效果/白板本地牌 507 张、本地缺失 0 张。

## 分族统计

| 效果族 | 总数 | 一致 | 确定性不一致 | 随机牌 | SS未实现 | 其他跳过 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| addCard | 222 | 117 | 22 | 79 | 4 | 0 |
| armor | 31 | 24 | 7 | 0 | 0 | 0 |
| buff | 240 | 187 | 38 | 14 | 1 | 0 |
| damage | 224 | 187 | 18 | 18 | 1 | 0 |
| deathrattle | 15 | 11 | 2 | 2 | 0 | 0 |
| destroy | 80 | 48 | 24 | 8 | 0 | 0 |
| draw | 154 | 104 | 37 | 12 | 1 | 0 |
| freeze | 27 | 19 | 4 | 4 | 0 | 0 |
| heal | 66 | 62 | 3 | 1 | 0 | 0 |
| keyword | 292 | 273 | 14 | 1 | 4 | 0 |
| mana | 7 | 7 | 0 | 0 | 0 | 0 |
| other | 105 | 73 | 11 | 20 | 1 | 0 |
| quest | 26 | 25 | 1 | 0 | 0 | 0 |
| randomDamage | 47 | 25 | 3 | 19 | 0 | 0 |
| secret | 3 | 3 | 0 | 0 | 0 | 0 |
| summon | 316 | 221 | 39 | 56 | 0 | 0 |
| transform | 37 | 28 | 3 | 6 | 0 | 0 |
| weapon | 13 | 9 | 4 | 0 | 0 | 0 |

## 未通过分桶（确定性不一致 + 随机差异）

| 桶 | 数量 | 示例（SS 卡 ID / 卡名 / 首个差异） |
| --- | ---: | --- |
| stochastic | 240 | AT_007 嗜法者（e.hand: SS=1/本地=0）；AT_012 暗影子嗣（p.mana: SS=6/本地=5）；AT_015 策反（legalPlay: SS="noLegalPlay"/本地="played"）；AT_018 银色神官帕尔崔丝（p.boardCount: SS=1/本地=2）；AT_022 加拉克苏斯之拳（e.hp: SS=22/本地=18） |
| board:buff | 34 | AT_029 锈水海盗（p.board[1]: SS="4/5/0/"/本地="5/5/0/"）；AT_075 战马训练师（p.board[0]: SS="2/4/0/"/本地="3/4/0/taunt"）；AT_108 重甲战马（p.board[0]: SS="5/3/0/"/本地="5/3/0/charge"）；AT_112 大师级枪骑士（p.board[0]: SS="5/6/0/"/本地="5/6/0/divineShield,taunt"）；AT_121 人气选手（p.board[0]: SS="4/4/0/"/本地="5/5/0/"） |
| handDeck:draw | 32 | AT_058 皇家雷象（p.hand: SS=0/本地=1）；AT_072 瓦里安·乌瑞恩（p.hand: SS=0/本地=4）；BOT_103 观星者露娜（p.hand: SS=0/本地=1）；BOT_242 迈拉的不稳定元素（p.hand: SS=6/本地=1）；BOT_573 实验体9号（p.hand: SS=0/本地=1） |
| board:summon | 27 | BOT_407 雷云元素（p.boardCount: SS=1/本地=3）；DAL_064 爆破之王砰砰（p.boardCount: SS=1/本地=3）；DAL_256ts 森林的援助（p.boardCount: SS=5/本地=1）；DAL_799 晶角雄鹿（p.boardCount: SS=1/本地=2）；DRG_056 空降歹徒（p.boardCount: SS=1/本地=2） |
| handDeck:addCard | 19 | DAL_546 咖啡师林彻（p.hand: SS=0/本地=1）；DAL_589 狩猎盛宴（p.hand: SS=0/本地=1）；DAL_719 塔克·诺兹维克（p.hand: SS=0/本地=1）；DAL_732 守护者斯塔拉蒂斯（p.hand: SS=0/本地=1）；DRG_027 幽影潜藏者（p.hand: SS=0/本地=3） |
| board:destroy | 15 | AT_078 精英对决（e.boardCount: SS=1/本地=0）；EX1_002 黑骑士（e.boardCount: SS=1/本地=0）；EX1_005 王牌猎人（e.boardCount: SS=1/本地=0）；EX1_304 虚空恐魔（e.boardCount: SS=1/本地=0）；FP1_025 转生（e.boardCount: SS=1/本地=0） |
| board:keyword | 12 | BOT_563 战争机兵（p.board[0]: SS="5/5/0/"/本地="6/5/0/"）；CFM_815 燃鬃·自走炮（p.board[0]: SS="2/2/0/divineShield,lifesteal,taunt"/本地="3/3/0/divineShield,lifesteal,taunt"）；DRG_079 辟法巨龙（p.board[0]: SS="5/3/0/divineShield,rush"/本地="5/4/0/divineShield,rush"）；EX1_062 老瞎眼（p.board[0]: SS="3/4/0/charge"/本地="2/4/0/charge"）；EX1_089 奥术傀儡（p.board[0]: SS="4/4/0/"/本地="4/2/0/charge"） |
| hpArmor:damage | 7 | AT_122 穿刺者戈莫克（e.hp: SS=22/本地=18）；BOT_552 群星罗列者（e.hp: SS=22/本地=20）；DAL_539 夺日者战斗法师（e.hp: SS=22/本地=18）；EX1_625 暗影形态（p.hp: SS=22/本地=20）；GIL_530 阴燃电鳗（e.hp: SS=22/本地=20） |
| board:other | 6 | CFM_668 魅影歹徒（p.boardCount: SS=3/本地=1）；CFM_668t 魅影歹徒（p.boardCount: SS=3/本地=1）；CFM_668t2 魅影歹徒（p.boardCount: SS=3/本地=1）；DINO_435 环形山实验体（p.boardCount: SS=1/本地=2）；ICC_832 污染者玛法里奥（p.boardCount: SS=2/本地=0） |
| board:damage | 5 | CFM_751 渊狱惩击者（p.board[0]: SS="6/6/0/"/本地="6/3/0/"）；CS2_064 恐惧地狱火（p.board[0]: SS="6/6/0/"/本地="6/5/0/"）；DAL_770 欧米茄毁灭者（e.boardCount: SS=1/本地=0）；EX1_249 迦顿男爵（p.board[0]: SS="7/5/0/"/本地="7/7/0/"）；GVG_101 血色净化者（e.board[0]: SS="4/5/0/"/本地="4/3/0/"） |
| ssPrecondition:destroy | 5 | CS2_108 斩杀；CS2_233 剑刃乱舞；CS2_234 暗言术：痛；EX1_622 暗言术：灭；OG_081 冰爆 |
| ssPrecondition:summon | 5 | EX1_538 关门放狗；KAR_026 保卫国王；LOOT_187 暮光召唤；TRL_566 荒野的复仇；ULD_134 蜂群来袭 |
| hpArmor:armor | 5 | LOOT_231 奥术工匠（p.armor: SS=0/本地=3）；LOOT_367 枯须铸甲师（p.armor: SS=0/本地=2）；OG_301 上古之神护卫（p.armor: SS=0/本地=10）；TRL_533 冰淇淋小贩（p.armor: SS=0/本地=8）；UNG_946 贪食软泥怪（p.armor: SS=0/本地=3） |
| mana:buff | 4 | AT_034 淬毒利刃（p.mana: SS=6/本地=8）；GVG_046 百兽之王（p.mana: SS=5/本地=7）；OG_302 渡魂者（p.mana: SS=5/本地=6）；OG_321 疯狂的信徒（p.mana: SS=5/本地=6） |
| board:freeze | 4 | CS2_033 水元素（e.board[0]: SS="4/5/0/"/本地="4/5/1/"）；GVG_002 碎雪机器人（e.board[0]: SS="4/5/0/"/本地="4/5/1/"）；ICC_088 巫毒妖术师（e.board[0]: SS="4/5/0/"/本地="4/5/1/"）；ICC_833t 水元素（e.board[0]: SS="4/5/0/"/本地="4/5/1/"） |
| handDeck:damage | 4 | GIL_134 圣水（p.hand: SS=0/本地=1）；GIL_687 通缉令（p.hand: SS=0/本地=1）；UNG_057 刀瓣齐射（p.hand: SS=2/本地=0）；UNG_058 刀瓣鞭笞者（p.hand: SS=1/本地=0） |
| mana:draw | 3 | BOT_568 莫瑞甘的灵界（p.mana: SS=9/本地=8）；EX1_365 神圣愤怒（p.mana: SS=5/本地=7）；EX1_391 猛击（p.mana: SS=8/本地=9） |
| mana:summon | 3 | CFM_707 青玉闪电（p.mana: SS=6/本地=7）；EX1_190 大检察官怀特迈恩（p.mana: SS=3/本地=4）；OG_114 禁忌仪式（p.mana: SS=0/本地=10） |
| weapon:weapon | 3 | DRG_232 光铸狂热者（p.weapon: SS=undefined/本地=[4,2]）；EX1_536 鹰角弓（p.weapon: SS=[3,2]/本地=[3,3]）；GIL_672 幽灵弯刀（p.weapon: SS=[2,2]/本地=[2,3]） |
| mana:destroy | 2 | AT_063 酸喉（p.mana: SS=3/本地=7）；DAL_723 禁忌咒文（p.mana: SS=0/本地=10） |
| board:deathrattle | 2 | AT_128 骷髅骑士（p.boardCount: SS=0/本地=1）；GVG_035 玛洛恩（p.boardCount: SS=1/本地=0） |
| handDeck:other | 2 | CFM_637 海盗帕奇斯（p.deck: SS=0/本地=-1）；LOOT_521 欧克哈特大师（p.deck: SS=0/本地=-1） |
| handDeck:destroy | 2 | DAL_366 未鉴定的合约（p.hand: SS=2/本地=0）；DRG_037 菲里克·飞刺（p.hand: SS=-4/本地=0） |
| board:transform | 2 | DRG_076 无面腐蚀者（e.board[0]: SS="4/5/0/"/本地="1/4/0/taunt"）；TRL_341 树语者（e.board[0]: SS="4/5/0/"/本地="5/5/0/"） |
| weapon:summon | 2 | DRG_620t3 世界末日迦拉克隆（p.weapon: SS=[5,2]/本地=null）；LOOT_209 巨龙之魂（p.weapon: SS=[0,3]/本地=[1,3]） |
| legality:addCard | 2 | EX1_564 无面操纵者（legalPlay: SS="noLegalPlay"/本地="played"）；TRL_097 灵媒术（legalPlay: SS="noLegalPlay"/本地="played"） |
| ssPrecondition:other | 2 | GIL_813 鲜活梦魇；ICC_233 末日回旋镖 |
| weapon:armor | 1 | BOT_042 武器计划（p.weapon: SS=[2,3]/本地=null） |
| mana:damage | 1 | BRM_008 黑铁潜藏者（p.mana: SS=5/本地=6） |
| handDeck:heal | 1 | DAL_432 女巫杂酿（p.hand: SS=1/本地=0） |
| legality:heal | 1 | DRG_226 琥珀看守者（legalPlay: SS="noLegalPlay"/本地="played"） |
| board:quest | 1 | DRG_258 庇护（p.boardCount: SS=0/本地=1） |
| legality:other | 1 | EX1_144 暗影步（legalPlay: SS="noLegalPlay"/本地="played"） |
| hpArmor:weapon | 1 | EX1_323 加拉克苏斯大王（p.hp: SS=15/本地=22） |
| hpArmor:randomDamage | 1 | GVG_038 连环爆裂（e.hp: SS=18/本地=17） |
| legality:summon | 1 | GVG_045 小鬼爆破（legalPlay: SS="noLegalPlay"/本地="played"） |
| handDeck:summon | 1 | ICC_314t2 冰封王座卫队（p.deck: SS=-5/本地=0） |
| ssPrecondition:transform | 1 | ICC_827t 暗影映像 |
| weapon:keyword | 1 | LOOT_044 铁刃护手（p.weapon: SS=[0,2]/本地=[1,2]） |
| weapon:draw | 1 | LOOT_108 艾露尼斯（p.weapon: SS=[0,3]/本地=[1,3]） |
| legality:armor | 1 | LOOT_285 未鉴定的盾牌（legalPlay: SS="noLegalPlay"/本地="played"） |
| ssPrecondition:heal | 1 | NEW1_003 牺牲契约 |
| mana:randomDamage | 1 | OG_086 禁忌烈焰（p.mana: SS=0/本地=10） |
| board:draw | 1 | TLC_226 咒术图书管理员（p.boardCount: SS=1/本地=2） |
| board:randomDamage | 1 | TRL_240 野蛮先锋（e.board[0]: SS="4/5/0/"/本地="4/3/0/"） |
| ssPrecondition:damage | 1 | TRL_321 毁灭打击 |
| mana:addCard | 1 | TRL_900 哈尔拉兹，山猫之神（p.mana: SS=5/本地=6） |
| mana:keyword | 1 | UNG_838 焦油兽王（p.mana: SS=3/本地=4） |

## 确定性不一致清单（230 张；完整逐卡差异见 docs/solostone-parity-behavior.json）

| 卡名 | SS 卡 ID | 本地 ID | 效果族 | 类型 | 首个差异（字段 / SS 值 / 本地值） |
| --- | --- | --- | --- | --- | --- |
| 锈水海盗 | AT_029 | hs_at_029 | buff | card | p.board[1]：SS="4/5/0/" / 本地="5/5/0/" |
| 淬毒利刃 | AT_034 | hs_at_034 | buff | card | p.mana：SS=6 / 本地=8 |
| 皇家雷象 | AT_058 | hs_at_058 | draw | card | p.hand：SS=0 / 本地=1 |
| 酸喉 | AT_063 | hs_at_063 | destroy | card | p.mana：SS=3 / 本地=7 |
| 瓦里安·乌瑞恩 | AT_072 | hs_at_072 | draw | card | p.hand：SS=0 / 本地=4 |
| 战马训练师 | AT_075 | hs_at_075 | buff | card | p.board[0]：SS="2/4/0/" / 本地="3/4/0/taunt" |
| 精英对决 | AT_078 | hs_at_078 | destroy | card | e.boardCount：SS=1 / 本地=0 |
| 重甲战马 | AT_108 | hs_at_108 | buff | card | p.board[0]：SS="5/3/0/" / 本地="5/3/0/charge" |
| 大师级枪骑士 | AT_112 | hs_at_112 | buff | card | p.board[0]：SS="5/6/0/" / 本地="5/6/0/divineShield,taunt" |
| 人气选手 | AT_121 | hs_at_121 | buff | card | p.board[0]：SS="4/4/0/" / 本地="5/5/0/" |
| 穿刺者戈莫克 | AT_122 | hs_at_122 | damage | card | e.hp：SS=22 / 本地=18 |
| 骷髅骑士 | AT_128 | hs_at_128 | deathrattle | card | p.boardCount：SS=0 / 本地=1 |
| 武器计划 | BOT_042 | hs_bot_042 | armor | card | p.weapon：SS=[2,3] / 本地=null |
| 观星者露娜 | BOT_103 | hs_bot_103 | draw | card | p.hand：SS=0 / 本地=1 |
| 迈拉的不稳定元素 | BOT_242 | hs_bot_242 | draw | card | p.hand：SS=6 / 本地=1 |
| 雷云元素 | BOT_407 | hs_bot_407 | summon | card | p.boardCount：SS=1 / 本地=3 |
| 群星罗列者 | BOT_552 | hs_bot_552 | damage | card | e.hp：SS=22 / 本地=20 |
| 战争机兵 | BOT_563 | hs_bot_563 | keyword | card | p.board[0]：SS="5/5/0/" / 本地="6/5/0/" |
| 莫瑞甘的灵界 | BOT_568 | hs_bot_568 | draw | card | p.mana：SS=9 / 本地=8 |
| 实验体9号 | BOT_573 | hs_bot_573 | draw | card | p.hand：SS=0 / 本地=1 |
| 水晶学 | BOT_909 | hs_bot_909 | draw | card | p.hand：SS=0 / 本地=1 |
| 黑铁潜藏者 | BRM_008 | hs_brm_008 | damage | card | p.mana：SS=5 / 本地=6 |
| 黑金大亨 | CFM_064 | hs_cfm_064 | buff | card | p.board[1]：SS="4/5/0/" / 本地="5/6/0/" |
| 竞技推广员 | CFM_328 | hs_cfm_328 | draw | card | p.hand：SS=0 / 本地=2 |
| 海盗帕奇斯 | CFM_637 | hs_cfm_637 | other | card | p.deck：SS=0 / 本地=-1 |
| 魅影歹徒 | CFM_668 | hs_cfm_668 | other | card | p.boardCount：SS=3 / 本地=1 |
| 魅影歹徒 | CFM_668t | hs_cfm_668t | other | token | p.boardCount：SS=3 / 本地=1 |
| 魅影歹徒 | CFM_668t2 | hs_cfm_668t2 | other | token | p.boardCount：SS=3 / 本地=1 |
| 野猪骑士斯派克 | CFM_688 | hs_cfm_688 | buff | card | p.board[0]：SS="5/5/0/" / 本地="5/5/0/charge" |
| 青玉闪电 | CFM_707 | hs_cfm_707 | summon | card | p.mana：SS=6 / 本地=7 |
| 渊狱惩击者 | CFM_751 | hs_cfm_751 | damage | card | p.board[0]：SS="6/6/0/" / 本地="6/3/0/" |
| 新月视界 | CFM_811 | hs_cfm_811 | draw | card | p.hand：SS=2 / 本地=3 |
| 燃鬃·自走炮 | CFM_815 | hs_cfm_815 | keyword | card | p.board[0]：SS="2/2/0/divineShield,lifesteal,taunt" / 本地="3/3/0/divineShield,lifesteal,taunt" |
| 水元素 | CS2_033 | hs_cs2_033 | freeze | card | e.board[0]：SS="4/5/0/" / 本地="4/5/1/" |
| 恐惧地狱火 | CS2_064 | hs_cs2_064 | damage | card | p.board[0]：SS="6/6/0/" / 本地="6/5/0/" |
| 斩杀 | CS2_108 | hs_cs2_108 | destroy | card | -：SS=undefined / 本地=undefined |
| 剑刃乱舞 | CS2_233 | hs_cs2_233 | destroy | card | -：SS=undefined / 本地=undefined |
| 暗言术：痛 | CS2_234 | hs_cs2_234 | destroy | card | -：SS=undefined / 本地=undefined |
| 饥饿的秃鹫 | CS2_237 | hs_cs2_237 | draw | card | p.hand：SS=0 / 本地=1 |
| 爆破之王砰砰 | DAL_064 | hs_dal_064 | summon | card | p.boardCount：SS=1 / 本地=3 |
| 魔法订书匠 | DAL_089 | hs_dal_089 | draw | card | p.hand：SS=0 / 本地=1 |
| 森林的援助 | DAL_256ts | hs_dal_256ts | summon | token | p.boardCount：SS=5 / 本地=1 |
| 未鉴定的合约 | DAL_366 | hs_dal_366 | destroy | card | p.hand：SS=2 / 本地=0 |
| 女巫杂酿 | DAL_432 | hs_dal_432 | heal | card | p.hand：SS=1 / 本地=0 |
| 夺日者战斗法师 | DAL_539 | hs_dal_539 | damage | card | e.hp：SS=22 / 本地=18 |
| 咖啡师林彻 | DAL_546 | hs_dal_546 | addCard | card | p.hand：SS=0 / 本地=1 |
| 骄傲的防御者 | DAL_551 | hs_dal_551 | buff | card | p.board[0]：SS="4/6/0/taunt" / 本地="2/6/0/taunt" |
| 狩猎盛宴 | DAL_589 | hs_dal_589 | addCard | card | p.hand：SS=0 / 本地=1 |
| 邪能领主贝图格 | DAL_607 | hs_dal_607 | buff | card | p.boardCount：SS=1 / 本地=2 |
| 塔克·诺兹维克 | DAL_719 | hs_dal_719 | addCard | card | p.hand：SS=0 / 本地=1 |
| 禁忌咒文 | DAL_723 | hs_dal_723 | destroy | card | p.mana：SS=0 / 本地=10 |
| 守护者斯塔拉蒂斯 | DAL_732 | hs_dal_732 | addCard | card | p.hand：SS=0 / 本地=1 |
| 欧米茄毁灭者 | DAL_770 | hs_dal_770 | damage | card | e.boardCount：SS=1 / 本地=0 |
| 晶角雄鹿 | DAL_799 | hs_dal_799 | summon | card | p.boardCount：SS=1 / 本地=2 |
| 环形山实验体 | DINO_435 | hs_dino_435 | other | card | p.boardCount：SS=1 / 本地=2 |
| 俯冲狮鹫 | DRG_010 | hs_drg_010 | draw | card | p.hand：SS=0 / 本地=1 |
| 幽影潜藏者 | DRG_027 | hs_drg_027 | addCard | card | p.hand：SS=0 / 本地=3 |
| 菲里克·飞刺 | DRG_037 | hs_drg_037 | destroy | card | p.hand：SS=-4 / 本地=0 |
| 空降歹徒 | DRG_056 | hs_drg_056 | summon | card | p.boardCount：SS=1 / 本地=2 |
| 幼龙饲养员 | DRG_070 | hs_drg_070 | addCard | card | p.hand：SS=0 / 本地=1 |
| 迷彩飞艇 | DRG_074 | hs_drg_074 | buff | card | p.board[0]：SS="4/5/0/" / 本地="4/5/0/stealth" |
| 无面腐蚀者 | DRG_076 | hs_drg_076 | transform | card | e.board[0]：SS="4/5/0/" / 本地="1/4/0/taunt" |
| 乌特加德鱼叉射手 | DRG_077 | hs_drg_077 | draw | card | e.hand：SS=1 / 本地=0 |
| 辟法巨龙 | DRG_079 | hs_drg_079 | keyword | card | p.board[0]：SS="5/3/0/divineShield,rush" / 本地="5/4/0/divineShield,rush" |
| 齐恩瓦拉 | DRG_104 | hs_drg_104 | summon | card | p.boardCount：SS=1 / 本地=2 |
| 暗藏的信徒 | DRG_203 | hs_drg_203 | draw | card | p.hand：SS=0 / 本地=3 |
| 深渊召唤者 | DRG_207 | hs_drg_207 | summon | card | p.board[0]：SS="2/2/0/" / 本地="2/2/0/stealth" |
| 瓦迪瑞斯·邪噬 | DRG_208 | hs_drg_208 | draw | card | p.hand：SS=4 / 本地=1 |
| 扭曲巨龙泽拉库 | DRG_209 | hs_drg_209 | summon | card | p.boardCount：SS=1 / 本地=2 |
| 巨龙的兽群 | DRG_217 | hs_drg_217 | summon | card | p.board[2]：SS="4/5/0/" / 本地="7/8/0/" |
| 琥珀看守者 | DRG_226 | hs_drg_226 | heal | card | legalPlay：SS="noLegalPlay" / 本地="played" |
| 光铸狂热者 | DRG_232 | hs_drg_232 | weapon | card | p.weapon：SS=undefined / 本地=[4,2] |
| 庇护 | DRG_258 | hs_drg_258 | quest | card | p.boardCount：SS=0 / 本地=1 |
| 玛里苟斯的奥术智慧 | DRG_270t1 | hs_drg_270t1 | draw | token | p.hand：SS=4 / 本地=1 |
| 萨索瓦尔 | DRG_402 | hs_drg_402 | addCard | card | p.hand：SS=0 / 本地=1 |
| 世界末日迦拉克隆 | DRG_620t3 | hs_drg_620t3 | summon | token | p.weapon：SS=[5,2] / 本地=null |
| 世界末日迦拉克隆 | DRG_650t3 | hs_drg_650t3 | draw | token | p.hand：SS=4 / 本地=1 |
| 黑骑士 | EX1_002 | hs_ex1_002 | destroy | card | e.boardCount：SS=1 / 本地=0 |
| 王牌猎人 | EX1_005 | hs_ex1_005 | destroy | card | e.boardCount：SS=1 / 本地=0 |
| 老瞎眼 | EX1_062 | hs_ex1_062 | keyword | card | p.board[0]：SS="3/4/0/charge" / 本地="2/4/0/charge" |
| …其余 150 张 | | | | | |

## SoloStone 未实现 / 缺失

- ssStub（SoloStone 自身未实现，无法作为 oracle）：12 张
- ssMissing（SoloStone 无卡定义）：0 张
完整清单见 `training/v68-fail-buckets.json` 的 `ssUnimplemented` / `ssMissing` 桶。