# v7.4 HP 桥接保真升级报告（B- → v74 增补口径；未达 S/A）

> 范围：盘点 HearthPilot 上游源码与 `scripts/v73-hearthpilot-encoder.py` / `bridge.py`，
> 补齐 SoloStone 公开观测可得的事实层，走上游 `prepare_policy_rows` / EOT 掩码口径；
> 跑一批真实对局对照 B- 口径，逐项列出 SoloStone 无法提供的剩余缺口。
> AGPL 隔离：第三方源码/权重仅在 `.tmp/` 与 gitignored `third_party/external-ai/`，不进发布产物。

## 1. 上游对齐依据（本地快照）

- `third_party/external-ai/amazingambundance-HearthPilot/exp/MetaSearchNet.cs`
  - `FillDense64`：稠密 0–37 槽位语义；
  - `FillLiveGlobalRules12`：rules 0–11（MaxMana/DeckCount/Fatigue/OverloadOwed/OverloadLocked/Corpses 双方）；
  - `FillLiveGlobalRules20`：rules 12–19（剩余 mana/双方英雄攻击/双方冻结/双方免疫/敌方奥秘数）。
- `exp/RerankLab.cs::FillBoardAtomAttributes`：44 维随从/手牌属性口径。
- `exp/train_autostone.py`
  - `eot_mask_tag_ids` / `strip_global_dead_tags_row`：EOT 全局死标签剥离；
  - `encode_state` / `pack_states` / `pack_history`：参考行打包与历史通道。
- 参考夹具：`.tmp/hp-out/selfplay-smoke.jsonl`（Step 含 State/Actions/ChosenIdx）。

## 2. v7.4 已补齐的事实层

### 2.1 观测层（`third_party/SoloStone/sim/HsBench/BenchObserver.cs`）

| 事实层 | 旧口径 | v7.4 来源 |
|---|---|---|
| BaseMana（双方） | 仅 RemainingMana | `Controller.BaseMana` |
| Fatigue（双方） | 未编码 | `Hero.Fatigue` |
| 过载 owed / locked（双方） | 未编码 | `Controller.OverloadOwed/OverloadLocked` |
| 尸体 Corpses（双方） | 未编码 | `Controller.GraveyardZone.Count` |
| 冻结 / 免疫 / 潜行 / 剧毒 / 复生 / 风怒 / 吸血 / 冲锋 / 突袭 | 部分为 0 | 随从实体属性 + 手牌 Card 属性 |
| 死亡反击 / 战吼 | 置零 | `Minion.HasDeathrattle/HasBattleCry`；手牌按 Card 标签 |
| 就绪可攻击（CanAttack）、法术强度、休眠、沉默 | 置零 | 随从实体属性 |
| 任务进度 / 进度上限 | 置零 | 任务可玩实体 `QUEST_PROGRESS/QUEST_PROGRESS_TOTAL` |
| 已打出历史（公开 PlayHistory 完整序列） | 仅场面随从子集 | 侧 `Played` 列表（`Controller.PlayHistory`） |
| 己方牌库剩余 cardId（合规己方信息） | 只给 `DeckCount` | `Controller.DeckZone` 枚举 cardId |
| 随从法术派系 | 手牌标签可得，场面随从未单独取派系 | 随从实体 `SPELL_SCHOOL` 索引器 |
| 英雄攻击（rules 13/14） | 置零 | 英雄实体攻击 |

### 2.2 编码器（`scripts/v73-hearthpilot-encoder.py`）

- 稠密槽位按上游 `FillDense64` / `FillLiveGlobalRules20` 重填：
  19/20 双方 BaseMana；25/26 双方场面费用和；27/28 双方死亡反击数；29/30 就绪压力；31/32 双方就绪；
  64–75 rules12；77–82 英雄攻击/冻结/免疫；83 敌方奥秘数；68/69 疲劳；70–73 过载；74/75 尸体。
- 属性 44 维补齐：6 死亡反击、12 突袭、13 冲锋、14 吸血、15 剧毒、16 复生、17 风怒、18 战吼；
  新增 21 冻结、22 免疫、23 潜行、24 就绪、25 法术强度、26 休眠、27 沉默、28 地标。
- 桥接侧（`bridge.py`）：决策前调用 `ta.eot_mask_tag_ids` + `strip_global_dead_tags_row`，
  按 checkpoint `eot_mask_version` 走上游 EOT/全局死标签掩码；响应回传 `eotMaskVersion`、
  `maskEotDeadFeatures`、`globalStripTags`。

## 3. 保真度测试结果（离线参考夹具，118 个有效 Step）

产物：`training/v74/hp/fidelity-smoke.json`；脚本：`training/v74/hp/fidelity_diff.py`。

| 指标 | 数值 | 口径 |
|---|---|---|
| 对比 Step 数 | 118（另 300 步见 `fidelity-sa-300.json`） | selfplay-smoke，过滤无合法动作 |
| A 口径重放一致率（模型 argmax vs 记录 ChosenIdx） | **74.58%**（300 步 66.33%） | 完整事实层参考行 |
| A vs B- top-1 一致率 | **84.75%**（300 步 79.00%） | B- 置零 v7.4 补全槽位后的策略分歧 15.25%–21.00% |
| A vs B- 动作分数平均绝对差 | 1.046（300 步 1.220） | 每动作 logit 差均值 |
| A vs B- 秩相关（Spearman 近似） | 0.8301（300 步 0.8731） | 排序接近但非一致 |

> 说明：B- 行只是用来度量「缺失事实层导致的策略分歧」，不代表 HP 原生输入；
> A 口径也不等于 S 级——本脚本尚未对 SoloStone 原生公开观测做逐字段夹具重放（见第 5 节）。

## 4. v7.4 真实对局对照（升级编码器）

产物：`.tmp/hp-v74-out/games-a-fidelity.jsonl`；汇总：`training/v74/hp/v74-batch-summary.json`。

| 项目 | 数值 |
|---|---|
| 对局数 | 220（11 套牌组 × 镜像 × 双向换边，每侧 10 局） |
| KAMIDAI 胜 / 负 / 平 | 204 / 16 / 0 |
| 整体胜率 | **92.73%** |
| Wilson 95% CI | **[88.51%, 95.47%]** |
| HP 决策累计（hpDecisions） | 7,026 |
| HP 决策占总决策比例（近似） | 45.25% |
| HP fallback / 超时 / 非法 / 崩溃 | **0 / 0 / 0 / 0**（hpFailures=0，failure 字段全空） |
| 总决策数 | 15,527 |
| 墙钟 | 82.27 s |

注意：这批对局仍是桥接口径（公开观测 + 升级编码器），**不能作为满血 HP 强度结论**；
后续 57 套 × 22,800 局大批次结果见 `training/v74/hp/summary-57x200.json`，
保真度分级与解读见 `docs/v74-hp-winrate-analysis.md` 与 `docs/v74-hp-fidelity-sa.md`。

## 5. 剩余缺口（SoloStone 公开观测无法提供，逐项登记）

| 缺口通道 | 现状 | 影响 | 补全条件 |
|---|---|---|---|
| 对手手牌 / 牌库身份 | 刻意不枚举 | 隐藏信息不可见（与 HP 真实客户端一致） | 不补；评测只使用公开信息 |
| 组件分组（modular/assemble/old-god/enchantment/stored-spell/held-minion/creator） | `tok_comp_ids/roles` 置零宽 6 | 组合件/衍生物归属关系丢失 | 需引擎暴露组件链接与派生关系 |
| 历史事件流（ev_meta/ev_delta 与 aura 溯源） | 已按 `EventCursor` 还原本侧事件序列，事件元数据/增量与 aura 来源未建模 | 时序/aura/进度事件通道不完整 | 需引擎输出完整事件流并对齐上游事件编码 |
| 任务奖励实体链 | 进度可读，奖励链未建模 | 任务完成临界判断偏弱 | 引擎补任务奖励实体与触发事件 |
| 增益/aura 临时数值 | 读当前值，不溯源自 aura | 数值来源不可解释 | 需 aura 溯源通道 |
| 职业 one-hot（双方 HeroId） | 编码器未填 42–63 槽位 | 职业先验通道缺失 | 可由公开 HeroId 推导，待补 |

## 6. 保真度定级（对照标准见 v74-hp-fidelity-sa.md）

- 本轮口径：**B（旧 B- 基础上补全公开可得事实层）**，未达 A，更未达 S。
- 与 B- 相比：稠密/属性缺口收敛，但组件分组、事件流、牌库身份等核心通道仍置零；
  A vs B- 策略分歧约 21%，说明缺失事实层仍实质影响策略选择。
- 未声称 A 级；S 级所需的夹具逐字段重放测试尚未实现。
