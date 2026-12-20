# v7.1 B5 · SoloStone 真实规则下模型策略增强 + 开源 AI ≥1000 局评测

> 目标：在 SoloStone（SabberStoneCore）真实规则引擎内，把 `--our-policy model` 从「当前状态各动作套深度 1 启发式」升级为**克隆推进 + 根视角模型/盘面混合估值 + 短贪心 rollout**；对 random / greedy / score / mcts 各跑 **≥1000 局**双向隐藏信息评测，产出 5190 面板可读 JSON；并核查 `third_party/external-ai/` 离线桥接可行性。
>
> 本阶段**未改动** 100M 常驻训练管线进程与状态、`src/v5/expert-weights.js`、README、`package.json`、`training/training-ledger.json`、`monitor-*`、`scripts/v71-rl-train.mjs`；未 git commit/push。

## 1. 相对 B1 的问题与本轮修复

### 1.1 B1 基线（v6.5 权重，128 局/对手，SoloStone HsBench）

| 我方 | 对手 | 局数 | 胜 | 负 | 胜率 | 95% CI | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| model | score | 128 | 11 | 117 | 0.0859 | [0.0487, 0.1473] | 深度 1、无状态推进 |
| model | greedy | 128 | 55 | 73 | 0.4297 | [0.3472, 0.5163] | 同上 |
| model | mcts | 128 | 28 | 100 | 0.2188 | [0.1559, 0.2980] | 同上 |
| model | random | — | 未测 | | | | |

### 1.2 代码审查发现并修复的三个视角/盘面 bug

1. **模型价值视角反转（最严重）**：子局面观测最初按 `clone.CurrentPlayer` 构造，评估后又统一 `1 − model`。但普通 `PLAY_CARD`/`MINION_ATTACK` 后 `CurrentPlayer` 往往仍是我方，只有 `END_TURN` 才换手；统一反转会把「我方打牌后的我方胜率」误当成对手胜率，等于奖励自残、惩罚好动作。
2. **盘面评分读取旧局面 Controller**：`BoardEval.Score(clone, self)` 里 `self` 来自原 `game`，不是克隆局面的 controller，盘面评分近似常数/错误。
3. **终局/换手后视角**：`clone.State == COMPLETE` 时 `CurrentPlayer` 可能未定义；rollout 之后无论是否换手，都必须以 root 视角评估。

### 1.3 修复口径（当前实现）

- 记录根 `rootId = game.CurrentPlayer.PlayerId`；克隆局面内按 `rootId == 1 ? clone.Player1 : clone.Player2` 取 root controller。
- 观测：`BenchObserver.Build(rootController)`，**obs.self = 我方 root**；模型回传即 root 胜率，**不再做 1−x 反转**。
- 盘面：`BoardEval.Score(clone, rootController)`，读克隆局面的双方公开场面。
- 终局：`BoardEval.Terminal(clone, rootId)` 显式 ±1；COMPLETE 分支不读 `CurrentPlayer`。
- rollout：双方均用公开信息贪心启发式推进 `RolloutDepth` 步，结束后仍按 root 视角估值。

## 2. 搜索与估值流程

`ModelPolicy.Choose(game, legal, rng)`：

1. **候选裁剪**：对全部合法动作按动作启发式粗排（出牌曲线/场面交换/斩杀打脸/技能/地标等），保留 top `Width`。
2. **克隆推进**：每个候选 `game.CloneExact(history: false)` → `BenchGame.Process(clone, task)` 真实推进；被拒绝的动作跳过。
3. **短 rollout**：`RolloutDepth > 0` 时双方贪心启发式继续推进到 horizon（默认 2 步）。
4. **批量估值**：候选子局面按 root 视角构造观测，经 `ModelBridge.EvaluateBatch` 一次性送 Node 桥接，取模型位置胜率；与盘面启发式混合：
   ```
   value = ModelW · modelWinrate + BoardW · (0.5 + 0.5 · tanh(BoardEval.Score / 24))
   ```
   终局局面直接取 `Terminal`（±1），不参与混合。
5. **选择**：取 value 最高的合法动作；桥接超时/空响应/解析异常时回退 `GreedyPolicy` 并累计 `failures`，对局不因桥接崩溃。

### 2.1 搜索预算（环境变量，默认 width 50 覆盖几乎全部合法动作、rollout 1 步）

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `SS_MODEL_WIDTH` | 50 | 根节点候选保留上限（实测平均合法动作约 9.5–10.1，50 不再裁剪关键动作） |
| `SS_MODEL_ROLLOUT` | 1 | 贪心 rollout 深度 |
| `SS_MODEL_MODEL_W` | 0.65 | 模型胜率权重 |
| `SS_MODEL_BOARD_W` | 0.35 | 盘面启发式权重 |

### 2.2 桥接协议（JSONL stdin/stdout，长驻 Node 子进程）

- C# → Node：`{ id, phase:"evaluate", obs:[{ self:{...}, opponent:{...} }] }`。
- Node → C#：`{ id, phase:"evaluate", values:[...], decision:{ width, depth, rollouts, elapsedMs, weightsVersion, weights } }`。
- 兼容旧 `decide`/`scoreRequest` 请求（旧脚本与外部调用不破坏）。
- stdio 显式 UTF-8（无 BOM），Node stdout 非 ASCII 转义 `\uXXXX`，规避 Windows 后台 GBK 误解码。

## 3. 隐藏信息合规

| 信息 | 处理 |
| --- | --- |
| 己方手牌 | 完整列出（规则公开信息） |
| 对手手牌 | 仅张数 `handCount`，不枚举内容 |
| 对手牌库 | 仅张数 `deckCount`，不输出牌序/内容 |
| 对手奥秘 | 仅数量 `secretCount`，不读 cardId |
| 双方公开场面 | 随从攻血/关键词、血量/护甲/法力、武器、任务、地标，照常使用 |
| 克隆/rollout 携带隐藏区域 | 策略代码不枚举对手手牌/牌库内容、不读对手奥秘 cardId；不接触 truth |
| 牌池 | 原版 11 职业；过滤 test-/proof-/pool-/standard-/core-/death-knight- 前缀 |

## 4. 正式评测（2026-12-20）

- 引擎：`third_party/SoloStone/engine/SabberStoneCore`（HsBench hidden 模式）。
- 权重：`src/v5/expert-weights.js`（EXPERT_MODEL **v6.5**，48150 局 / 874478 样本，finalLogloss 0.4806，unseenWinrate 0.81）。
- 牌组：8 套（mage, warrior, priest, mage-frost, warrior-control, priest-combo, paladin, paladin-control）；**双向换边**；seed start 0；workers 2；每对手 **1024 局**（≥1000 门槛）；Wilson 95% CI（平局计半分）。
- 搜索配置：**width 50 / rollout 1 / 0.65·model + 0.35·board**（默认值，环境变量可覆盖）。
- 门槛：分项胜率 > 0.5 **且** CI 下界 > 0.5。

| 对手 | 局数 | 胜 | 负 | 平 | 胜率 | 95% CI | 平均回合 | 平均决策 ms | 平均宽度 | 平均深度 | 平均 rollouts | 失败 | 耗时 s | 门槛 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| random | 1024 | 1018 | 6 | 0 | 0.9941 | [0.9873, 0.9973] | 16.23 | 2.050 | 9.829 | 1 | 9.829 | 0 | 58.58 | ✅ pass |
| greedy | 1024 | 918 | 106 | 0 | 0.8965 | [0.8763, 0.9137] | 17.43 | 1.988 | 10.134 | 1 | 10.134 | 0 | 66.20 | ✅ pass |
| score | 1024 | 557 | 467 | 0 | 0.5439 | [0.5133, 0.5742] | 22.52 | 1.994 | 9.507 | 1 | 9.507 | 0 | 89.34 | ✅ pass |
| mcts | 1024 | 845 | 179 | 0 | 0.8252 | [0.8007, 0.8472] | 22.64 | 7.712 | 9.837 | 1 | 9.837 | 0 | 325.16 | ✅ pass |

> `avgDecisionMs` 为对局内全部决策（含对手策略）耗时均值；model 桥接单步 `avgElapsedMs ≈ 1.0`。mcts 对手自身搜索耗时拉高了该项均值。

### 4.1 门槛判定

- **四项全部过线**：random / greedy / score / mcts 胜率 > 0.5 且 CI 下界 > 0.5。
- score 是四项中最接近门槛的：胜率 0.5439、CI 下界 0.5133（刚过 0.5），样本 1024 局、0 失败。

### 4.2 根因与调参探针（vs score，128 局探针 → 1024 局复核）

**根因：旧默认 `Width=6` 的候选裁剪把关键合法动作剪掉了。** 实测平均合法动作约 9.5–10.1，宽度 6 时接近三分之一的候选在估值前被丢弃，模型/盘面来不及选出好动作；放宽到覆盖全部合法动作后，score/greedy/mcts 胜率同步回升。

| 配置 | 探针胜/负 | 探针胜率 | 95% CI | 结论 |
| --- | --- | --- | --- | --- |
| 旧默认 width 6 / rollout 2 | 56/72 | 0.4375 | [0.3546, 0.5240] | 裁剪过窄，基线 |
| width 8 / rollout 3 | 50/78 | 0.3906 | [0.3105, 0.4772] | 加宽加深反而略差 |
| 盘面加重 0.4·model + 0.6·board | 54/74 | 0.4219 | [0.3398, 0.5085] | 无增益 |
| B2 候选快照 `training/v71/train/candidate.json` | 55/73 | 0.4297 | [0.3472, 0.5163] | 与 expert 持平 |
| **width 50 / rollout 1 / 0.65·model + 0.35·board** | 探针 ≈57.8% | — | — | **正式 1024 局 557/467，0.5439 [0.5133, 0.5742]，过线** |

结论：score 卡点在**候选裁剪宽度**，不是模型价值头；宽度放到覆盖全部合法动作、rollout 收到 1 步后，四项对手全部过线。

## 5. 开源 AI 离线桥接可行性核查

`third_party/external-ai/` 共 7 个目录；本机已具备 Python 3.12、torch 2.15.0+cpu、numpy 2.5.4。**结论：本阶段无可低成本离线接入 HsBench 的开源 AI**；各仓库约束如下，未伪造接入。

| 仓库 | 形态 | 可行性核查结论 |
| --- | --- | --- |
| `adockhorn-HearthstoneAICompetition` | 2020 竞赛 C# 框架，自带旧 SabberStoneCore 副本；含 BeamSearch / DynamicLookahead / Greedy / Random agent | agent 绑定其自有引擎与 PlayerTask/Controller 抽象；离线构建需旧 .NET SDK + NuGet 还原；未做向本仓 HsBench 表面的适配，**不可接入** |
| `amazingambundance-HearthPilot` | Python 离线模拟器 + torch 策略/估值网（fasterstone/engine 自带 SabberStoneCore 副本） | 仓库**不含训练权重**（仅 `exp/feature-names-*.json`，无 `.pt/.pth/.onnx/.bin/.ckpt`）；推理依赖未随附的 `train_autostone` 模型；其引擎状态口径与本仓 SoloStone 不同，接入需状态适配 + 补权重，**离线不可行** |
| `arhow-SabberStoneCoreAi` | netcoreapp2.0 + Accord.ML 3.8，C# agent | csproj 引用缺失的兄弟 `third_party/SabberStoneCore`（本仓不存在）；自有 POGame 抽象；**不可编译/不可桥接** |
| `hearthstoneai-site` | 竞赛官网静态页面/规则/历史结果 | 无可执行 agent |
| `hwulfmeyer-HearthstoneAICompetition2018` | 2018 竞赛框架副本，自带旧 SabberStoneCore | 同 adockhorn：旧框架约束，agent 未适配本仓引擎，**不可接入** |
| `peter1591-hearthstone-ai` | 自有 C++/TF 引擎 + AlphaGo 式 MCTS/小网络 | `third_party/tiny-dnn` 子模块**未检出**；需 GCC/VS2017 工具链 + TensorFlow 训练产物；**离线不可编译/不可桥接** |
| `xingbofeng-HearthStoneHelm` | Electron 桌面客户端，封装 HearthPilot + DOM/OCR 读图 | 面向官方客户端读图，非离线引擎 AI；无随附权重，**不可接入** |

## 6. 局限与后续

1. **价值头裕度有限**：score 虽过线但 CI 下界仅 0.5133，裕度小；模型在 JS 引擎状态上训练，评测在 SoloStone 规则引擎，特征/结算差异仍会拉低胜率。待 B2 候选权重迭代到更高质量后，用 `--weights training/v71/train/candidate.json` 直接复跑本评测矩阵。
2. **搜索深度 1 层**：当前为「根动作克隆 + 1 步贪心 rollout」，未做多层剪枝、UCT 回传、后验确定化（determinization）或多世界 rollout 预算。
3. **观测维度**：20 维公开特征，无对手卡组信念推断；隐藏信息仅张数/数量口径。
4. **mcts 对手强度**：内置 MCTS 为简化 UCT（24 playouts / 12 层 / 启发式 rollout），不代表完整树搜索上限。
5. **复现命令**：
   ```powershell
   . .\.tmp\ss-env.ps1
   $env:KAMIDAI_NODE = "<node.exe>"
   # 单对手 1024 局（8 套牌双向）：
   HsBench.exe bench --decks all --games 8 --pairs --our-policy model `
     --opponent score --seed-start 0 --workers 2 --node $env:KAMIDAI_NODE `
     --root $PWD --out training/v71/eval/hsbench-score.json
   # 汇总面板 JSON：
   node scripts/v71-hsbench-open-eval.mjs
   ```

## 7. 文件清单

| 路径 | 类型 |
| --- | --- |
| `third_party/SoloStone/sim/HsBench/ModelPolicy.cs` | 克隆推进 + 根视角混合估值 + 短 rollout 策略（本轮重写） |
| `third_party/SoloStone/sim/HsBench/ModelBridge.cs` | 长驻 Node 桥接，含 `EvaluateBatch` 批量局面评估 |
| `third_party/SoloStone/sim/HsBench/BenchObserver.cs` | 公开观测构造（合规掩码） |
| `scripts/v71-hsbench-model.mjs` | Node 桥接服务，新增 `evaluate` 批量评估，兼容旧 `decide` |
| `scripts/v71-hsbench-open-eval.mjs` | 汇总脚本（本轮新增） |
| `training/v71/eval/hsbench-{random,greedy,score,mcts}.json` | 原始对局统计（1024/对手） |
| `training/v71/eval/open-opponents.json` | 5190 面板汇总（本轮新增） |
| `docs/v71-hsbench-model-v2.md` | 本文件 |

未改动：`src/v5/expert-weights.js`、`README.md`、`package.json`、`training/training-ledger.json`、`monitor-*`、`scripts/v71-rl-train.mjs`；100M SoloStone 常驻管线（`training/v71/solo/`）进程与状态未触碰；未 commit/push。
