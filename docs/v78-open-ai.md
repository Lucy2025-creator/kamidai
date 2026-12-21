# KAMIDAI v7.8 · 第⑤项「开源 AI 进主循环」进展报告

> 时间：2026-12-21（Asia/Shanghai）。范围：跨引擎规则逐张校准、`curriculum-rl.json` 接入训练循环、弱项对手提升曲线。
> 合规：未修改 `training/v77/train_v77.py`、`model_v77.py` 等 V77 重建 agent 文件；未停未改 v77/100M/HP/monitor 训练与 fast pipeline；侧车只推理不训练；AGPL 产物只留在 `.tmp/opensource-v77/`，不进 Web/APK 发布树；未 bump / 未 push。
> 受测权重：`training/v75/scaling/weights-14m-full-v3-best.pt`（14m-full-v3，val n=103804、CE 0.3874、Top-1 0.9938）。

## 1. 跨引擎规则逐张校准

### 1.1 校准对象与证据

| 引擎 | 角色 | 本轮证据 |
| --- | --- | --- |
| SoloStone（自研 JS `src/v5/engine.js`） | 主循环引擎 / 受测方 | 静态特性矩阵 + 8 局贪心 vs 随机动态普查 + 13 张关键卡抽样，落 `training/v78-open/internal-calibration.json` |
| TavernLab-HSsim（Fireplace） | 开源桥接候选 | 实测一局 mcts(seat0) vs 14M(CPU, seat1)，52 决策，ended=true，winner seat0，0 桥接错误；阶段 MULLIGAN=2 / CHOICE=4 / MAIN=47；played 历史已落盘；证据 `.tmp/opensource-v77/tavern-matchup-v78-cal.json` |
| SabberStone-Modern（C# .NET 8 侧车） | 开源桥接候选 | 本地 Lab 一局 62 决策，`Outcome.Completed=true`，stderr 空；观测面 21 键；证据 `.tmp/opensource-v77/modern-oracle/smoke-report.json` |

### 1.2 机制覆盖对照（19 行，全表见 `rule-calibration.json`）

静态口径（SoloStone 卡池 11,867 张）：taunt 958、charge 90、rush 442、windfury 63、divineShield 155、lifesteal 219、poisonous 79、stealth 134、deathrattle 933、battlecry 2976、aura 231、secret 116、buff 1704、copy 187、weapon 365、tradeable 61、discover 460、reborn 68、freeze 149。

- **三端观测面均覆盖**：嘲讽 / 冲锋 / 突袭 / 风怒 / 圣盾 / 吸血 / 剧毒 / 潜行 / 复生 / 冻结 / 奥秘 / 武器 / 发现（CHOICE）。
- **实测对局中触发**（Fireplace v78-cal 局）：战吼、亡语、增益 Buff、适应（三选一 CHOICE）、复制（Lady Liadrin Give/Copy）、光环（战争头领类）。
- **观测面缺口**：光环无独立旗标（经随从数值刷新体现）；可交易（tradeable）两端投影未单列；Modern Lab 投影不含亡语旗标。

### 1.3 阶段 / 选项编码 / played 历史 / 职业映射

| 项 | SoloStone | Fireplace（TavernLab） | Modern（SabberStone） |
| --- | --- | --- | --- |
| MULLIGAN | 引擎直接使用传入牌组，未建模换牌决策 | `phase=MULLIGAN` 已出现，动作表映射 MULLIGAN | `Reset` 调 `StartWithFullKeep`，换牌自动全留，决策循环内无 mulligan 动作 |
| CHOICE | 动作枚举含 location/trade，侧车表用 CHOOSE/TRADE_CARD | `phase=CHOICE`（本局 4 次）；CHOOSE 经 choice_entity_id 解析，选项身份仅限可见实体 | `Observation.Choices[]`（CardChoice: Id/Card）已暴露；桥接选项身份映射未对齐 |
| played 历史 | `self.played = cardsPlayed` 截断 24 | 引擎投影不给 played；由 `KamidaiFireplaceAgent` 本地记录已打出牌（公开信息），本局 `kamidaiPlayed` 落盘 | PlayerView 仅 `CardsPlayedThisTurn`，无累计 played 投影 |
| 职业映射 | `ourClass/oppClass` 取 `player.heroId` | `HERO_xx → 职业表`，按观测 self 侧 hero.card_id 推导；报告级首观测职业为轮换视角，仅展示 | `PlayerView.Class = Hero.Card.Class.ToString()`，职业面可用 |

### 1.4 不一致 / 未校准项（如实列，7 项）

| ID | 区域 | 现状 | 状态 |
| --- | --- | --- | --- |
| M1 | MULLIGAN 阶段 | 三端口径统一为 keep-all：SoloStone 未建模换牌；Modern `StartWithFullKeep` 自动全留；Fireplace 透传 MULLIGAN 但策略不取舍（空 mulligan 实体） | **resolved**（证据 `tavern_bridge.py` `MULLIGAN_POLICY`、`tavern-kamidai-report.json`） |
| M2 | played 历史投影 | 桥接代理本地累计最近 24 张公开打出牌，衍生物入场即计入、去重；对手隐藏手牌/牌库不入轨；Modern host 同口径截断 | **resolved**（`tavern_bridge.py` / `modern_kamidai_host.py`） |
| M3 | CHOICE 选项编码 | `choices=[{index,entityId,cardId,name}]`；CHOOSE 带 choiceId，PLAY_CARD/HERO_POWER 带 optionId；解析不到保持 None | **resolved**（`choice_encoding` / `fireplace_action_to_solostone` / Modern `map_action`） |
| M4 | Fireplace 手牌类型 | 优先 DB `cards.db` 按 card_id 取 CardType 枚举映射；未收录按观测属性回退（耐久→WEAPON，攻/血→MINION，否则 SPELL），不再无条件 OTHER | **resolved**（`_card_type_label`；自检 16 断言 PASS） |
| M5 | 卡级静态普查 | Modern 侧隔离克隆 `CardDefs.xml`（build 38377）解析并与 SoloStone 并表；18 机制标签两端计数；战吼/光环/buff/复制/发现无静态 Tag，标 not-static-tag | **resolved**（`m5-census.json`：SoloStone 11,867 / Modern 8,303） |
| M6 | 逐卡结算一致性 | 34 卡跨引擎黄金对照（静态字段 + 最小对局可观测结果类）：9 卡两端动态打出且结果类一致，12 卡静态一致但一端未合法打出（partial），13 张较新扩展卡不在 Fireplace 9,611 卡库（not-comparable）；可比字段内未检出引擎分叉 | **completed-partial**（`m6-golden-diff.json`） |
| M7 | Modern oracle 桥接 | KAMIDAI 决策逐决策回喂 Modern oracle 已打通：host 常驻 v77 侧车 + `ModernOracle.dll`，观测投影→侧车 decide→按 actionIndex 回选 Modern legal 动作；实测 1 局 49 决策、0 错误、Completed | **resolved**（`modern_kamidai_host.py` / `modern-kamidai-report.json`） |

### 1.5 抽样关键卡（13 张，覆盖奥秘/亡语/buff/复制/光环等）

滑行者巨怪（嘲讽）、突牙（冲锋）、奥拉基尔风暴之主（突袭/风怒/战吼）、正义保护者（嘲讽/圣盾）、伊莉达·寻罪（吸血）、膨水鳐（剧毒）、狡诈的郊狼（潜行）、奖品商贩（战吼/亡语）、附眼战槌（武器/攻击后触发）、爆炸符文（奥秘）、炫晶小熊（战吼 buff）、生命仪式（发现/复制）、哀嚎蒸汽（光环 buff）。

## 2. `curriculum-rl.json` 接入训练循环

### 2.1 接入点与产物

| 层 | 是否接通 | 说明 | 产物 |
| --- | --- | --- | --- |
| 课程采样（阶段权重 / 弱项过采样） | **已接通** | `CurriculumController.sampleOpponent()` 按 A/B/C 阶段权重抽对手/自对弈；C 阶段外部权重按 tiltAdjustedExternal 归一化（uct-strong 0.1476 / score 0.1148 / greedy 0.0799 / lookahead 0.0922 / mcts 0.0656），selfPlay 0.50，random 排除 | `training/v78-open/curriculum_controller.mjs` |
| 奖励塑形（基础分 + 困难胜利加成） | **已接通** | win 1.0 / draw 0 / loss -1.0；困难对手胜利加成 uct-strong +0.25 / score +0.15 / greedy +0.10；**加成只作用于胜利，不放大失败惩罚**，后手不额外加权 | 同上 `shapeReward()` |
| BC / 模仿轨迹配置 | **已暴露** | bcWeight 0.3、maxTrajectoryRatio 0.25、记录字段 turn/phase/self/foe/legalActions/chosenActionId/opponentId/result；轨迹只含公开观测，对手手牌仅张数 | `consumed-config.json` 的 `bc` 块 |
| 真实对局入口 | **已接通（v78 新脚本）** | `train_v78_curriculum.mjs` 把控制器接到真实 SoloStone 对局循环：采样 → 14M 侧车(CPU) vs 内建策略/自对弈 → 塑形奖励 → 落盘 episode 日志 | `training/v78-open/train_v78_curriculum.mjs` |
| 已消费配置快照 / 日志 | **已落盘** | consumed-config 快照含解析后权重、计数、BC 配置、奖励统计、接入层说明；episode 日志 jsonl | `consumed-config.json`、`episode-log.jsonl`（干跑 300 局备份于 `episode-log.dryrun.jsonl`） |
| **权重更新（PPO / 梯度步）** | **未接通** | 受保护 V77 训练主循环尚未直接调用本控制器；本进程不更新权重，真实 PPO/更新仍在原训练进程内。BC 轨迹落盘供离线克隆分支读取 | `consumed-config.json` → `integrationLayer.notWired` |

### 2.2 自测记录

- 控制器干跑 300 局：selfPlay 146（≈0.5），外部 uct 42 / score 38 / lookahead 33 / greedy 28 / mcts 19，与 C 阶段倾斜比例吻合；修复过两个采样 bug（外部权重归一化、selfPlay:external 缩放）。
- 真实对局冒烟：4 局（C 阶段，CPU 侧车），0 失败；episode 日志记录 deck/seed/决策数/回合/胜负/奖励/加成；`rewardStats` wins 2 / losses 2 / bonusTotal 0.15（score 胜利 +0.15 加成生效）。

### 2.3 边界声明

- 本目录脚本为 v78 新增；未改 `training/v77/train_v77.py`、`model_v77.py`、`scripts/v77-open-eval.mjs` 的既有评测口径（仅复用其驱动跑检查点）。
- 侧车默认 CPU 避让 10M Reanalysis；不占 GPU。

## 3. 弱项对手提升曲线

### 3.1 基线（round-3，已归档，≥1024 局/对手，Wilson 95%CI）

| 对手 | 基线局数 | 胜/负/平 | 基线胜率 | Wilson 95% CI | 失败数 |
| --- | --- | --- | --- | --- | --- |
| uct-strong | 1024 | 337 / 685 / 2 | 33.01% | [0.3020, 0.3595] | 0 |
| score | 1024 | 437 / 581 / 6 | 42.97% | [0.3997, 0.4602] | 0 |
| greedy | 1024 | 466 / 558 / 0 | 45.51% | [0.4248, 0.4857] | 0 |

来源：`training/v77/open-eval/summary.json`（种子基址 771201，CUDA 侧车 vram-frac 0.15，16 套牌 × 32 局/牌组 × 双向换边）。

### 3.2 接线检查点（控制器接通后，权重未更新）

> 说明：本检查点由既有 v77 评测 harness（`scripts/v77-open-eval.mjs`）在 v78 接线路径下驱动真实 SoloStone 对局，**当前权重自基线以来未变**；它验证的是评测/采样链路可跑通，**不代表训练提升**。课程控制器自身的采样/奖励塑形在 §2.2 的 4 局真实冒烟中验证；192 局检查点未走控制器采样（固定三对手轮替），其结果不进入控制器 episode 日志。样本量以实际对局为准，未达 1024/对手 的点标 `smallSample=true`，不做提升/压制判定。
>
> 检查点口径：16 套牌 × 2 局/牌组 × 双向换边 = **64 局/对手**；CPU 侧车（避让 10M Reanalysis）；种子基址 772301；Wilson 95% CI；3 对手共 192 局、0 失败；wall 3453.9s；侧车均时 668.98ms/决策。

| 对手 | 检查点局数 | 胜/负/平 | 检查点胜率 | Wilson 95% CI | 先手 | 后手 | 失败数 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| uct-strong | 64 | 30 / 34 / 0 | 46.88% | [0.3518, 0.5893] | 62.50% | 31.25% | 0 | 权重未更新；CI 与基线 [0.3020, 0.3595] 重叠，非提升证据 |
| score | 64 | 24 / 40 / 0 | 37.50% | [0.2667, 0.4975] | 43.75% | 31.25% | 0 | 同上；CI 与基线 [0.3997, 0.4602] 重叠 |
| greedy | 64 | 23 / 41 / 0 | 35.94% | [0.2529, 0.4818] | 34.38% | 37.50% | 0 | 同上；CI 与基线 [0.4248, 0.4857] 重叠 |

曲线合并产物：`training/v78-open/curve-checkpoints/improvement-curve.json`（基线 + 检查点 + 待补 post-training 点标记；`postTrainingComplete=false`）。

> 读数提示：检查点胜率与基线的差方向不一致（uct-strong 偏高、score/greedy 偏低），且 n=64 区间很宽，属小样本波动；在权重未更新的前提下，不得把任何方向的差值记为训练效果。

### 3.3 待补的 post-training 曲线点

- 条件：真实训练轮次更新权重（V77 主循环接入控制器或等价管线）后，GPU 侧车对 uct-strong / score / greedy 各 ≥1024 局重跑。
- 口径：与基线同一 harness（隐藏信息、双向换边、Wilson 95%CI、种子可追溯）；禁止用离线指标或小样本冒充。
- 当前状态：`postTrainingComplete=false`。

## 4. 未完成与风险

1. **逐卡黄金对照未做**（M6）：跨引擎规则等价性尚未证明，Fireplace/Modern 对局胜率不能与自研引擎基线直接相减。
2. **主循环权重更新未接通**（§2.1 末行）：控制器目前是前置采样/奖励层；PPO/梯度步仍在受保护 V77 进程内，需后续在不改 V77 重建文件的前提下接入。
3. **检查点样本量受限**：CPU 侧车避让 10M Reanalysis，本轮未达 1024/对手；post-training 曲线点待权重更新后补采。
4. **Modern 桥接未打通**（M7）：仅本地 Lab 冒烟；KAMIDAI 决策回喂、选项编码、played 投影均待补。
5. 环境偏差：Fireplace `hearthstone` 9.23.0（仓库 pin 9.21.1）；Scholomance.xml 需 CRLF→LF 对齐校验和。

## 5. 产物清单与复现命令

| 路径 | 内容 |
| --- | --- |
| `training/v78-open/curriculum_controller.mjs` | 课程控制器：采样 / 奖励塑形 / BC 配置 / consumed-config / episode 日志 |
| `training/v78-open/train_v78_curriculum.mjs` | 课程训练入口：控制器 → 真实 SoloStone 对局（14M CPU 侧车）→ 奖励落盘 |
| `training/v78-open/merge_calibration.mjs` / `rule-calibration.json` | 三端机制覆盖、阶段/编码/历史/职业映射、7 项不一致、抽样关键卡与证据 |
| `training/v78-open/internal_calibration.mjs` / `internal-calibration.json` | 自研 SoloStone 静态矩阵 + 动态普查 + 13 张抽样卡 |
| `training/v78-open/build_curve.mjs` / `curve-checkpoints/improvement-curve.json` | 基线 + 接线检查点曲线合并（含待补 post-training 标记） |
| `training/v78-open/consumed-config.json` | 已消费课程配置快照（解析权重 / 计数 / BC / 奖励统计 / 接入层说明） |
| `training/v78-open/episode-log.jsonl` / `episode-log.dryrun.jsonl` | 真实回合日志 / 干跑 300 局备份 |
| `training/v78-open/m5_static_census.py` / `m5-census.json` | 双引擎卡级静态普查（18 机制标签 + 牌型分布） |
| `training/v78-open/m6_golden_solo.mjs` / `m6_golden_fireplace.py` / `m6_compare.py` | M6 逐卡快照与 diff 合并脚本 |
| `training/v78-open/m6-golden-diff.json` / `m6-solo-snapshot.json` / `m6-fireplace-snapshot.json` / `m6-db-catalog.json` | M6 对照结果与两端快照 |
| `training/v78-open/run_open_engine_eval.py` / `open-engines-report.json` | TavernLab + Modern 可重复对局编排入口与结果 |
| `training/v78-open/update_calibration.py` / `rule-calibration.json` | M1–M7 状态回写（6 resolved + 1 completed-partial） |
| `training/v77/open-eval/v78-baseline.json` | v78-best 基线 1,024 局/对手（Wilson 95% CI，0 失败） |
| `.tmp/opensource-v77/` | Modern 侧车工程、TavernLab venv、桥接脚本与对局证据（AGPL 隔离区，不入发布树） |

复现：

```powershell
$env:TEMP='D:\DSH\Future\kamidai\.tmp\t'; $env:TMP='D:\DSH\Future\kamidai\.tmp\t'
$node='C:\Users\Admir\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node\node.exe'
$py='C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe'

# 控制器干跑自检
& $node training/v78-open/curriculum_controller.mjs --dry-run --episodes 24

# 课程入口真实对局（CPU 侧车，避让 GPU）
$env:KAMIDAI_PYTHON=$py
& $node training/v78-open/train_v78_curriculum.mjs --episodes 24 --stage C-后期 --device cpu

# 规则校准合并 / 曲线合并
& $node training/v78-open/merge_calibration.mjs
& $node training/v78-open/build_curve.mjs

# 弱项对手检查点评测（复用 v77 驱动；CPU 侧车）
& $node scripts/v77-open-eval.mjs --subjects 14m-v3best `
  --opponents uct-strong,score,greedy --decks 16 --games-per-pair 2 `
  --device cpu --vram-frac 0.15 --out v78-wiring-ckpt.json --seed-base 772301
```

## 6. v7.8 第3项：开源 AI 课程与逐卡对照（2026-12-21 晚）

> 受测权重：`training/v77/weights-v78-full-best.pt`（V77Net，nDecks=13，val n=55,458，CE 0.328 / Top-1 0.9916 / valueLogloss 0.4181）。侧车 `training/v77/l1_sidecar.py` 只推理不训练。
> 边界：本轮只改 `training/v78-open/`、`.tmp/opensource-v77/`、`scripts/v77-open-eval.mjs`、本文件；未改 `training/v77/train_v77.py` / `model_v77.py` / `encoding.py`；AGPL 克隆与编译产物只留 `.tmp/`，未进 release/public/android/assistant-desktop/src 发布树；未 bump / 未 build / 未 push。

### 6.1 六项 open 不一致修复（M1/M2/M3/M4/M5/M7）

| ID | 修前 | 修后 | 证据 / 测试 |
| --- | --- | --- | --- |
| M1 | 三端 mulligan 口径未统一，Fireplace 阶段已暴露但策略行为不明 | 三端统一 keep-all；SoloStone 未建模换牌；Modern `StartWithFullKeep`；Fireplace `MULLIGAN_POLICY="keep-all"`，换牌动作带空实体列表 | `.tmp/opensource-v77/tavern_bridge.py`；`training/v78-open/tavern-kamidai-report.json`（`mulliganPolicy=keep-all`） |
| M2 | Modern 无累计 played；Fireplace 靠代理补记；长度/来源/衍生物口径不齐 | 两端桥接均本地累计最近 24 张公开打出牌，衍生物入场即计入、去重；对手隐藏区不入轨 | `tavern_bridge.py` `played[-24:]`；`modern_kamidai_host.py` 同口径 |
| M3 | 侧车 CHOOSE 仅带 sourceId，缺选项序号→实体对照表 | 选项编码表 `choices=[{index,entityId,cardId,name}]`；CHOOSE 带 choiceId，PLAY_CARD/HERO_POWER 带 optionId；实体解析不到保持 None | `tavern_bridge.py` `choice_encoding/choice_index/fireplace_action_to_solostone`；Modern `build_entity_index/map_action` |
| M4 | 观测投影无牌种标签，桥发 OTHER | DB `cards.db` CardType 枚举映射（HERO/MINION/SPELL/ENCHANTMENT/WEAPON/LOCATION）；未收录按耐久→WEAPON、攻/血→MINION、否则 SPELL 回退 | `tavern_bridge.py` `_card_type_label/_CARD_TYPE_MAP`；`.tmp/opensource-v77/tavern_bridge_test.py` 16 断言全 PASS |
| M5 | 静态关键词计数只在 SoloStone 侧，未做双引擎普查 | 解析 Modern 隔离克隆 `CardDefs.xml`（build 38377）与 SoloStone 并表；18 机制标签两端计数 + 差值；战吼/光环/buff/复制/发现/tradeable 无静态 GameTag，标 not-static-tag，不做差值结论 | `training/v78-open/m5_static_census.py`；`m5-census.json`（SoloStone 11,867 / Modern 8,303） |
| M7 | Modern 仅本地 Lab 冒烟，KAMIDAI 决策未回喂 | host 常驻 v77 侧车 + `ModernOracle.dll`；每个 decision 把 Modern 21 键公开观测投影成侧车请求，decide 后按 actionIndex 回选 Modern legal 动作；动作类型映射 PLAY_CARD/MINION_ATTACK/HERO_ATTACK/HERO_POWER/CHOOSE/END_TURN/TRADE/ACTIVATE_LOCATION/FORGE/TITAN_ABILITY 等 | `.tmp/opensource-v77/modern_kamidai_host.py`；`modern-kamidai-report.json`：1 局 49 决策、0 错误、`Completed=true`、WinnerPlayerId=2 |

### 6.2 M6 逐卡黄金对照（34 卡，≥20 达标）

选卡口径：固定上一轮 13 张抽样卡 + 战吼伤害/治疗/召唤/入手、亡语召唤/伤害、奥秘、光环、buff、复制、发现、武器、法术伤害、冻结、抽牌、消灭、护甲、复生、风怒/圣盾/吸血/剧毒/潜行/突袭等代表卡，两端卡库取交集。

对照口径：静态字段（牌种/费用/攻/血/关键词/亡语旗标/奥秘旗标）+ 最小对局可观测结果类（场上随从集合、武器、奥秘、衍生物数量；英雄/对手血与手牌数因两端开局基线不同，仅作上下文记录，不参与判错）。战吼/光环/buff/复制/发现无独立蓝图旗标，只对照可观测结算结果，不宣称效果级等价。

| 分桶 | 数量 | 说明 |
| --- | --- | --- |
| consistent（两端动态打出且结果类一致） | 9 | 阴燃电鳗 GIL_530、分裂战斧 ULD_413、南海船工 CS2_146、暗影视界 UNG_029、亡者复生 SCH_514、冰钓术 ICC_089、小型法术钻石 LOOT_507、奇利亚斯 BOT_548、滑板机器人 BOT_020 |
| partial（静态一致，一端未合法打出，不下结算结论） | 12 | 海象人龟骑士 AT_104、资深探险者 YOD_030、机械袋鼠 BOT_445、巴罗夫领主 SCH_526、以眼还眼 EX1_132、冰霜新星 CS2_026、撼世者格朗勃尔 LOOT_358、暗影收割者安度因 ICC_830、爪击 CS2_005、功夫大师 CFM_666、毒箭机器人 BOT_035、沉默的骑士 AT_095 |
| not-comparable（Fireplace 9,611 卡库缺失，不冒充对照） | 13 | BE_204、JAIL_421、CATA_153、CORE_ICC_038、JAIL_719、BE_193、TIME_047、CORE_DMF_067、BE_349、CORE_LOOT_101、CATA_130、DINO_426、CORE_WC_042（多为较新扩展） |

- 两端同时动态打出 11 卡；可比字段内 **未检出引擎分叉（engine-mismatch=0）**；26 个 probe-gap 字段仅代表探针拿不到对应标签（如潜行/亡语在 Fireplace 蓝图以动作代码实现而非 GameTag），不判定为引擎行为分叉。
- 产物：`training/v78-open/m6-golden-diff.json`、`m6-solo-snapshot.json`、`m6-fireplace-snapshot.json`、`m6-db-catalog.json`；脚本 `m6_golden_solo.mjs`、`m6_golden_fireplace.py`、`m6_compare.py`。

### 6.3 主评测纳入 TavernLab 与 Modern（可重复入口）

编排入口 `training/v78-open/run_open_engine_eval.py`：各引擎跑 N 场完整对局（默认 1，`--games` 可扩量），受测侧 v78-best 侧车，对手为引擎内建策略；输出 `training/v78-open/open-engines-report.json`。

| 引擎 | 对局 | 完成 | 决策数 | 桥接错误 | 胜者 | 设备 |
| --- | --- | --- | --- | --- | --- | --- |
| TavernLab-HSsim（Fireplace，对手 RandomAgent） | 1 | 1 | 29 | 0 | seat0（Kamidai） | cpu |
| SabberStone-Modern（oracle，host 驱动决策） | 1 | 1 | 49 | 0 | WinnerPlayerId=2 | cpu |

复现：

```powershell
$env:TEMP='D:\DSH\Future\kamidai\.tmp\t'; $env:TMP='D:\DSH\Future\kamidai\.tmp\t'
$py='C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe'
& $py training/v78-open/run_open_engine_eval.py --games 1 --device cpu
```

### 6.4 v78-best 基线 CI 曲线（≥1024 局/对手）

本轮用 V77Net 当前权重 `weights-v78-full-best.pt` 对 uct-strong / score / greedy 各跑 **1,024 局**（16 套牌 × 32 局/牌组 × 双向换边，种子基址 771101，CUDA 侧车 vram-frac 0.22，隐藏信息：对手仅手牌张数，Wilson 95% CI，0 失败）。

| 对手 | 局数 | 胜/负/平 | 胜率 | Wilson 95% CI | 决策数 | 均决策耗时 | 先手胜率 | 后手胜率 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| uct-strong | 1024 | 191 / 320 / 1（先手）；153 / 359 / 0（后手） | 33.64% | [0.3081, 0.3659] | 62,306 | 18.44 ms | 37.40% | 29.88% |
| score | 1024 | 209 / 300 / 3（先手）；170 / 339 / 3（后手） | 37.30% | [0.3440, 0.4031] | 61,696 | 22.18 ms | 41.11% | 33.50% |
| greedy | 1024 | 240 / 271 / 1（先手）；213 / 299 / 0（后手） | 44.29% | [0.4127, 0.4735] | 64,335 | 19.48 ms | 46.97% | 41.60% |

- 来源：`training/v77/open-eval/v78-baseline.json`；曲线合并 `training/v78-open/curve-checkpoints/improvement-curve.json`（`v78BaselineComplete=true`）。
- **协议差异提示**：round-3 存档（§3.1）受测侧为 14m-v3best/CUDA，与本轮 v78-best 权重/架构不同，两组胜率不可直接相减；表内 CI 仅在同权重同口径下比较。
- **post-training 点**：`training/v78-ppo/` 下本轮无新 candidate `.pt`（rollout 产物仅轨迹与既有 v78-full-best 引用），`postTrainingComplete=false`、`postTrainingGames=0`；待 V77 主循环产出候选权重后，同 harness 追评 ≥1024 局/对手，禁止用离线指标或小样本冒充。

### 6.5 课程控制器接口回归

`training/v78-open/curriculum_controller.mjs` 本轮**未改接口**，可被 V77 RL 入口 import：`loadCurriculum()`、`CurriculumController{stage(), externalWeights(), sampleOpponent(), shapeReward(), bcConfig(), logEpisode(), consumedConfig(), writeConsumedConfig()}` 回归通过；C 阶段采样、困难胜利加成、BC 记录字段行为不变。控制器仍为前置采样/奖励层，PPO/梯度步在受保护 V77 进程内，本进程不更新权重。

### 6.6 自测与未完成项

- 回归：`node --check scripts/v77-open-eval.mjs` exit 0；`node scripts/v75-eval-test.mjs` PASS=40 / FAIL=0；新增 Python 脚本均 `ast.parse` 通过；落盘 JSON 均可解析。
- 未完成：post-training 曲线点（无候选权重）；M6 中 12 张 partial 卡的两端同时合法打出对照、13 张新扩展卡的 Fireplace 卡库补齐；课程控制器与 V77 主循环梯度步的直接接通（受保护文件，留待 V77 agent 侧）。
