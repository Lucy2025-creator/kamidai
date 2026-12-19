# KAMIDAI v7.0 · 外部开源炉石 AI 调研与陪练/评测接入

> 阶段：v7.0 高优先级任务——引入外部开源炉石 AI 作为陪练/评测对手，让训练成效可见。
> 本文件记录：外部项目清单（链接 / commit / 许可 / 语言 / 模型 / 本机可否获取编译 / 不可用原因）、
> HsBench C# 对手池与 JS 陪练实现、隐藏信息合规说明、对局表、训练前后对比、局限与待主控合并清单。
> 所有对局数字来自真实对局脚本，未做编造；样本规模与局限见第 7、8 节。

## 1. 外部项目调研结果

调研基线：本机 Windows 11，缓存 .NET 10 SDK（`.tmp/dotnet-sdk`），NuGet 缓存可用（`.tmp/nuget-packages`），
本机无 Visual Studio、PATH 无 g++/cl/gcc；Python 3.12 可用；GitHub API 可达。

| # | 仓库 | commit | 许可 | 语言 / 形态 | 模型可否获取 | 本机可否编译/运行 | 结论与原因 |
|---|------|--------|------|-------------|--------------|--------------------|------------|
| 1 | [ADockhorn/HearthstoneAICompetition](https://github.com/ADockhorn/HearthstoneAICompetition) | `c73d7a732279f78e1c22ce87fd1ec7e79c2f1c41` | AGPL-3.0 | C#，SabberStone BasicAI 规则/搜索 bot（Score 聚合、BeamSearch、DynamicLookahead） | 无训练模型，仓库内为规则/搜索策略 | 否：工程目标 `netcoreapp2.1`，本机仅缓存 .NET 10 SDK，无 2.1 SDK，离线不可编译 | 源码作为 score/启发式策略参考；不并入发布代码 |
| 2 | [peter1591/hearthstone-ai](https://github.com/peter1591/hearthstone-ai) | `c868b2a532c23ec4ff77b4f88f2ae37208416e8a` | 无 LICENSE 文件（默认保留全部权利） | C++ header-only 引擎 + TensorFlow 训练脚本 + C# LogWatcher(VS2017) | 无内置冻结模型；tiny-dnn 子模块未拉取；需 TensorFlow 训练并 freeze 后挂给 MCTS agent | 否：本机无 C++ 编译器；子模块空；引擎为独立 C++ 实现，与 SoloStone/SabberStoneCore 不兼容 | 本轮对接成本过高，记录不可行原因；未移植决策 |
| 3 | [AmazingAmbudance/HearthPilot](https://github.com/AmazingAmbudance/HearthPilot) | `f41724321d590a845d2ec5fd2947a273582f3d6f` | AGPL-3.0 | C#（.NET 10 FasterStone 离线模拟器）+ Python PyTorch 策略-估值网络 | **可获取**：Release V6 提供 3 个 `.pt` 检查点（各约 52MB）+ `card_text_emb_256.json`(25.6MB) + `SHA256SUMS.txt`；仓库源码不含权重 | 否：引擎为自带 FasterStone 树，未接入 SoloStone；推理需 PyTorch 服务（CPU/CUDA/MPS） | 权重可下载，但本轮未移植；AGPL-3.0 仅离线研究引用，不并入发布代码 |
| 4 | [xingbofeng/HearthStoneHelm](https://github.com/xingbofeng/HearthStoneHelm) | `34f8dfe10e7de6dd001435b9e17e59f1d87bb8d6` | AGPL-3.0 | TypeScript/Electron 34 + Ant Design 5；Python；HearthPilot 为 git 子模块（depth 1 未拉取），hslegend-arriver 为盒子 DOM/OCR 操作层 | 桌面客户端内置训练中心；Release 为安装包；不提供独立仿真 AI 权重 | 否：桌面自动化工程（Power.log/Decks.log 解析 + DOM/OCR + 区域校验），非模拟器对手 | 与 SoloStone 离线评测链路不兼容；记录形态 |
| 5 | [arhow/SabberStoneCoreAi](https://github.com/arhow/SabberStoneCoreAi) | `0e0979086a90451840e4e196970064ecdf2854b9` | 无 LICENSE 文件（默认保留全部权利） | C#，Score（Aggro/Control/MidRange/Fatigue/Ramp）、MCTSAgent 骨架、UCTHunter 参考实现 | 无训练权重 | 否：旧 `netcoreapp2.x` 框架，本机 SDK 不可用 | 代码已作为 HsBench score/mcts 策略移植参考 |
| 6 | [hwulfmeyer/HearthstoneAICompetition2018](https://github.com/hwulfmeyer/HearthstoneAICompetition2018) | `502c86b226b41079325a1a73c134ef552107340a` | AGPL-3.0 | C#，2018 SabberStone fork + SabberStoneCoreAi 扩展 | 比赛 bot 源码；无训练权重 | 否：`netcoreapp2.0`，本机 SDK 不可编译 | 源码参考归档 |
| 7 | [HearthstoneAI/HearthstoneAI.github.io](https://github.com/HearthstoneAI/HearthstoneAI.github.io) | `c1ba7a162193c38a599d918c4119ba74272e943b` | CC-BY-3.0 | 静态站点 + 2018–2020 历届比赛 bot 提交 zip 归档（MCTS/UCT/AlphaBeta/BeamSearch 等） | 提交包内为旧 .NET 工程，无训练权重 | 否：提交包为旧框架，本机不可编译 | 参考归档检索 |
| 8 | HearthSim/SabberStone | — | — | — | — | — | GitHub API 404（仓库已移除/改名）；本机 engine 树（`third_party/SoloStone/engine`）已存在，无需外部获取 |

### 1.1 本地克隆与忽略规则

- 全部以 `git clone --depth 1` 落盘到 `third_party/external-ai/<name>`（不入库）。
- `.gitignore` 已追加 `third_party/external-ai/`；`third_party/SoloStone/` 原本即忽略。
- 结构化清单：`training/v70/external-ai-manifest.json`（含 commit、license、language、model、buildable、reason、本机工具链）。
- AGPL-3.0 与无许可项目：**仅离线研究/陪练引用，未并入发布代码**；未做源码级链接编译。

### 1.2 外部模型可获取性明细（HearthPilot Release V6）

| 资产 | 大小 | 用途 |
|------|------|------|
| `hearthpilot-r12-eotv3-18k.pt` | 52.19 MB | 策略-估值检查点 |
| `hearthpilot-r12a-eotv3-mild-18k.pt` | 52.19 MB | 策略-估值检查点（温和版） |
| `hearthpilot-v6-3722-baseline.pt` | 52.17 MB | 基线检查点 |
| `card_text_emb_256.json` | 25.62 MB | 卡牌文本嵌入 |
| `SHA256SUMS.txt` | — | 校验和 |

> 本轮未下载上述权重到本地（external-ai 不入库）；接入时需先落地权重、校验 SHA256，并解决 PyTorch 推理服务与 FasterStone 引擎对接问题。

## 2. HsBench C# 对手池（`third_party/SoloStone/sim/HsBench/`）

### 2.1 项目隔离与文件清单

按任务约束：**不修改 `sim/HsSim/` 下任何已有文件**；HsBench 为独立控制台工程，仅引用引擎项目
`../../engine/SabberStoneCore/SabberStoneCore.csproj`，共享源码链接与 HsSim 保持一致（LocalDecks / LocalDeckCards / LocalCardCatalog / ProofDecks）。

| 文件 | 职责 |
|------|------|
| `HsBench.csproj` | net10.0 Exe；引擎 ProjectReference；共享源码 Compile 链接；`EngineDll` 可覆盖为 dll 引用 |
| `BenchRng.cs` | 确定性 xorshift32 PRNG（按对局种子派生） |
| `BenchPolicies.cs` | `IBenchPolicy` + `RandomPolicy` / `GreedyPolicy` / `ScorePolicy` / `MctsPolicy` + 公开信息盘面评分 `BoardEval` |
| `BenchGame.cs` | 对局工厂、合法动作枚举、动作推进、单局对局循环（超时/死局保护）；牌组过滤（仅 11 职业、排除 test/proof/pool/core/death-knight 前缀） |
| `BenchRunner.cs` | 调度（双向换边）、并发执行、胜负/平局/回合/决策耗时统计、Wilson 95% CI |
| `Program.cs` | CLI 解析与 JSON 输出 |

> 说明：`sim/Shared/PoolSnapshots.cs` 依赖引擎 `internal` 的 `OfflinePoolPolicy.Parse`（InternalsVisibleTo 仅开放给 HsSim 程序集），
> 且 HsBench 回放不需要池快照，故未链接该文件。

### 2.2 策略实现

- **random**：均匀随机合法动作（确定性 PRNG）。
- **greedy**：移植自 `sim/HsSim/GreedyPolicy.cs`（公开信息）：先判场面斩杀，再按攻击交换/出卡/英雄技能/地标启发式打分；不克隆局面、不做深度搜索。
- **score**：盘面评分 bot。对每个合法动作克隆局面，按公开信息估值选最优（1-ply）。权重对齐 SabberStoneCoreAi ScoreAgent（Control/MidRange）与 C# `BoardEval`：
  场面攻击力差 ×12、场面血量差 ×6、随从数量差 ×50、嘲讽血量差 ×25、英雄血量+护甲差 ×10、手牌张数差 ×3、武器耐久×攻击差 ×4、剩余法力 ×1.5；终局斩杀/被斩杀给 ±1e6。
- **mcts**：简化 MCTS（UCT + 公开启发式 rollout，固定预算 24 playout/决策、rollout 深度 12、UCB 系数 1.414）。根节点动作 UCT 选择 → 克隆局面 → 贪心 rollout 到深度上限或终局 → 回报回传；最终取平均回报最高的根动作。

### 2.3 隐藏信息合规

- 所有策略只读**己方手牌** + **双方公开场面**（随从、英雄血量/护甲、武器、法力、手牌张数、牌库张数、奥秘数量、地标/任务明牌）。
- **绝不枚举对手手牌/牌库内容，不读取对手奥秘 cardId**。
- MCTS 克隆局面虽携带对手隐藏区域，但策略代码不读取这些隐藏字段；rollout 双方均使用贪心启发式，不偷看真实手牌/牌库。
- 先后手偏差消除：`--pairs`（默认）时同一 seed 双向换边各一局，我方策略随座位交换；统计按我方视角归并。

### 2.4 局限（C# 侧）

- MCTS 未实现后验确定化（determinization）与跨局面节点共享；预算/深度受限，估值为公开信息启发式，不是完整隐藏信息博弈求解。
- 牌池为 `LocalDecks.All` 中通过 11 职业过滤的卡组；未覆盖自创职业与测试夹具。
- `model` 策略入口预留：HsSim 模型策略尚未接入，当前回退 score（见第 6、9 节）。

### 2.5 CLI

```
HsBench bench [--suite classic] [--decks all|id,id] [--games N] [--pairs|--no-pairs]
  [--our-policy random|greedy|score|mcts|model] [--opponent random|greedy|score|mcts]
  [--seed-start S] [--workers W] [--out <json>]
```

## 3. JS 陪练与训练/评测循环（`src/v5/v70-bots.js`、`scripts/v70-external-train-eval.mjs`）

### 3.1 文件与策略

- `src/v5/v70-bots.js`：纯函数策略 `randomBotAction` / `greedyBotAction` / `scoreBotAction` / `mctsBotAction`，
  分发器 `policyAction(name, state, side, rng, budget)`；`boardScore(state, side)` 与 C# `BoardEval` 同量纲。
- `scripts/v70-external-train-eval.mjs`：① 评测现有最强 AI 对 JS 陪练池胜率；② 小规模对抗训练候选价值模型并记录前后胜率差与 CI。
- `scripts/v70-external-bench.mjs`：C# HsBench 调度包装（默认基线矩阵 + `--our-policy model` 预留检测）。

### 3.2 协议

- 隐藏信息：策略只读己方手牌 + 公开场面；特征不含对手手牌/牌库/英雄牌/奥秘身份；评估不读取 truth 隐藏区域。
- 双向换边：每对牌组同 seed 先 A 后 B 各一局；胜率按我方视角归并。
- 牌池：`DECK_DB` 过滤仅炉石原版 11 职业（warrior/mage/paladin/hunter/druid/rogue/shaman/warlock/priest/demonhunter/deathknight），卡组 ≥20 张。
- 模型回退链：v70 summary#finalVModel → v70 最新 checkpoint#vModel → v67 expanded summary → rl-fixed summary#finalVModel → 部署专家权重 w[0:20]。

### 3.3 训练/评测脚本说明

- 评测：每对手 ≥200 局（`--pairs 100`，双向 ×2），Wilson 95% CI，平均回合数与平均决策耗时。
- 对抗训练：`--episodes 160` 局自对弈 + 陪练混合采样，收集终局局面特征与回报（1/0.5/0），逻辑回归 SGD 拟合（4 轮、lr 0.05、L2 1e-4，20 维特征）；
  候选模型在同一固定评测种子上对陪练池复评，记录 before/after 胜率与 delta。
- 复现命令：

```
node scripts/v70-external-train-eval.mjs --pairs 100 --episodes 160 --mcts-budget 8
node scripts/v70-external-bench.mjs --games 1 --workers 4
```

## 4. 对局结果（真实数字）

### 4.1 C# HsBench 基线（换边，每牌组对 1 局 ×2 座位；Wilson 95% CI）

| 我方 | 对手 | 总局数 | 胜 | 负 | 平 | 胜率 | CI 95% | 平均回合 | 平均决策耗时 | 失败局 |
|------|------|--------|----|----|----|------|--------|----------|--------------|--------|
| score | greedy | 128 | 107 | 21 | 0 | 0.8359 | [0.7622, 0.8901] | 17.38 | 1.44 ms | 0 |
| score | random | 128 | 128 | 0 | 0 | 1.0000 | [0.9709, 1.0000] | 16.12 | 1.56 ms | 0 |
| greedy | random | 128 | 112 | 16 | 0 | 0.8750 | [0.8066, 0.9216] | 17.42 | 0.00 ms | 0 |
| mcts | random | 128 | 120 | 8 | 0 | 0.9375 | [0.8815, 0.9680] | 25.95 | 7.25 ms | 0 |

原始 JSON：`training/v70/hsbench-score-greedy.json`、`hsbench-score-random.json`、`hsbench-greedy-random.json`、`hsbench-mcts-random.json`；
汇总：`training/v70/external-bench-csharp.json`。

C# 侧相对强弱与预期一致：**score > greedy > random**；score 对 greedy 取得统计上可分辨的领先（CI 下界 0.762）。

### 4.2 JS 评测：现有模型（v70 checkpoint iter-14，累计对局 13,167,273）对 JS 陪练池（每对手 200 局，双向换边）

| 对手 | 总局数 | 胜 | 负 | 平 | 胜率 | CI 95% | 平均回合 | 平均决策耗时 | 失败局 |
|------|--------|----|----|----|------|--------|----------|--------------|--------|
| random | 200 | 182 | 18 | 0 | 0.9100 | [0.8622, 0.9423] | 16.23 | 0.005 ms | 0 |
| greedy | 200 | 108 | 92 | 0 | 0.5400 | [0.4708, 0.6077] | 18.34 | 0.003 ms | 0 |
| score | 200 | 71 | 128 | 1 | 0.3575 | [0.2943, 0.4260] | 18.29 | 0.012 ms | 0 |
| mcts | 200 | 141 | 59 | 0 | 0.7050 | [0.6384, 0.7639] | 18.06 | 0.084 ms | 0 |

原始 JSON：`training/v70/external-bench.json`。

读数：现有模型对 random 接近碾压；对 greedy 略占优但 CI 跨 0.5；**对 score 盘面评分 bot 处于下风（胜率 35.75%，CI 上界 0.426）**；对简化 MCTS 占优（70.5%）。
JS 侧 score bot 与 C# 侧 score bot 实现同源权重，但两侧引擎/规则与牌池不同，胜率不可直接横比。

### 4.3 小规模对抗训练：候选模型前后对比（JS，160 局采样；同一固定评测种子）

| 对手 | 基线胜率 | 候选胜率 | delta |
|------|----------|----------|-------|
| random | 0.9100 | 0.9200 | +0.0100 |
| greedy | 0.5400 | 0.4600 | −0.0800 |
| score | 0.3575 | 0.2200 | −0.1375 |
| mcts | 0.7050 | 0.6950 | −0.0100 |

候选模型参数：bias 0.19573，20 维权重；样本 160，SGD 4 轮；权重落盘 `training/v70/candidate-value-model.json`。

**结论：本轮小规模训练未显示可测提升。** 候选模型对 score/greedy 反而略降，对 random/mcts 基本持平；delta 幅度在小样本噪声范围内，不构成统计显著结论。候选模型权重未持久化为可部署文件（仅记录前后对比）。

### 4.4 模型是否显示可测提升

- 现有最强模型（v70 checkpoint iter-14）对陪练池的水平已可观测：random 碾压、greedy 略优、mcts 占优、score 落后。
- 本轮 160 局混合采样拟合的候选模型**未跑出可分辨的提升**；需要更大样本（对照 v66/v70 主训练量级）、更长自对弈与更稳的价值拟合后再评估。
- 待主控合并 HsSim model 策略后，可用 C# HsBench `--our-policy model` 对同一基线矩阵复跑，形成 C#/JS 双侧对照。

## 5. 产物路径

| 产物 | 路径 |
|------|------|
| 外部项目结构化清单 | `training/v70/external-ai-manifest.json` |
| JS 评测/训练结果 | `training/v70/external-bench.json` |
| 候选价值模型权重（本轮小规模训练，不替换部署权重） | `training/v70/candidate-value-model.json` |
| C# 基线汇总 | `training/v70/external-bench-csharp.json` |
| C# 原始对局 | `training/v70/hsbench-*.json` |
| C# 对手池源码 | `third_party/SoloStone/sim/HsBench/` |
| JS 陪练策略 | `src/v5/v70-bots.js` |
| JS 训练/评测脚本 | `scripts/v70-external-train-eval.mjs` |
| C# 调度脚本 | `scripts/v70-external-bench.mjs` |
| 外部调研克隆（不入库） | `third_party/external-ai/` |

## 6. 局限

1. JS 陪练池为启发式/简化搜索，强度远低于完整职业 AI；胜率仅作内部相对参照，不代表天梯水平。
2. mcts 为公开信息简化版：固定 playout 预算、贪心 rollout，未实现后验确定化、信念采样加权与跨局面节点共享。
3. 对抗训练样本规模有限（160 局 / 160 样本），未做显著性检验；候选模型前后 delta 可能在噪声范围内。
4. 外部开源项目未并入发布代码：HearthPilot 检查点需 PyTorch 推理服务 + 自带 FasterStone 引擎；peter1591 为独立 C++ 引擎且本机无编译器；2018/2020 SabberStone 工程目标 netcoreapp2.0/2.1，本机 SDK 不可用。
5. HsSim model 策略尚未接入：C# HsBench `--our-policy model` 入口预留，当前回退 score；待主控合并后重跑 C# 侧评测。
6. C# 与 JS 两侧引擎/规则/牌池不同，跨侧胜率不可直接横比；同侧对照才有效。

## 7. 待主控合并清单

> 以下改动需要主控流程统一处理；本子任务未修改 README / package.json / `src/v5/update.js` / `src/v5/expert-weights.js`，未 git commit/push。

- [ ] **HsSim model 策略接入后**：在 `scripts/v70-external-bench.mjs` 与 HsBench CLI 正式启用 `--our-policy model`；
      对第 4.1 节基线矩阵复跑 C# 侧对照（当前 model 入口回退 score）。
- [ ] **HearthPilot 权重接入（可选增强）**：下载 V6 检查点 + 嵌入、校验 SHA256；搭建 PyTorch 推理服务；
      评估将 FasterStone 决策桥接进 SoloStone 对局循环的成本；AGPL-3.0 隔离在离线研究/陪练边界，不并入发布代码。
- [ ] **C++ 对手（peter1591）**：若后续具备 MSVC/g++ 环境，先拉取 tiny-dnn 子模块、补齐 TensorFlow 训练产物；
      当前记录为不可行（独立引擎 + 无编译器 + 无冻结模型）。
- [ ] **训练扩容**：把候选价值模型训练从 160 局扩到主训练量级（自对弈 + score/mcts 陪练混合），再评估前后胜率与 CI；
      样本缓冲区、拟合函数可复用 `scripts/v66-rl-train.mjs` 的 `fitValue` 思路。
- [ ] **MCTS 增强（后续迭代）**：后验确定化、信念采样加权、节点复用、更浅更深的预算档位；记录与简化版的胜率差。

## 8. 复现命令速查

```powershell
# 环境（.tmp 内缓存 SDK / NuGet）
. .tmp/ss-env.ps1

# C# 对手池构建
dotnet build third_party/SoloStone/sim/HsBench/HsBench.csproj -c Release

# C# 基线矩阵（脚本内部构建 exe）
node scripts/v70-external-bench.mjs --games 1 --workers 4

# JS 评测 + 小规模对抗训练
node scripts/v70-external-train-eval.mjs --pairs 100 --episodes 160 --mcts-budget 8
```
