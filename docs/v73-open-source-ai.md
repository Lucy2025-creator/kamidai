# KAMIDAI v7.3 A4 — 开源炉石 AI 搜寻、接入与击败评估

> 子任务 A4：联网搜寻开源炉石传说 AI/bot（往届 Hearthstone AI Competition 提交、SabberStone/Fireplace bot、开源 MCTS/规则 bot 等），形成候选清单；对可行候选离线克隆、核查构建/推理并尝试接入 SoloStone/HsBench 真实规则；记录真实对局战绩与失败原因。HearthPilot 由 A3 专责，本清单仅登记、不重复研究。

## 1. 结论摘要

| 指标 | 数值 |
| --- | --- |
| 候选总数 | 21（20 个 GitHub 仓库/镜像 + 1 个官方比赛提交包归档） |
| 已接入并实测对局 | **0** |
| 可接未跑 | 0 |
| 不能接入（blocked） | 21 |
| 第三方真实对局总局数 | **0**（未接入即不伪造战绩，未生成逐局 jsonl） |
| 受测侧 | KAMIDAI v6.5（`src/v5/expert-weights.js`，`EXPERT_META.version = v6.5`），隐藏信息协议 |
| 公开数据集条目 | 12（本地可下载 3、需 Kaggle 登录 5、需申请/未核实 3、合规排除 1） |

> 第二轮补强结论：复查比赛归档/ Releases 无可直接运行的编译后二进制；除 ails-lab 随仓附带 Keras `.h5` 剪枝网络外，多数仓库未附训练权重（且 ails-lab 的 xgboost 胜者预测 `.pkl` 缺失）。本机缺 Java/C++ 工具链与旧 .NET 运行时；便携编译器 alone 不能解决缺权重、旧栈兼容与跨引擎适配问题。

> 第三轮补强结论：补查 2023–2026 新 agent（DeepBattler、HearthRock、AutoTavern/TavernGym、HSBRSIM）。Rust 工具链与 MSVC/SDK 本机就绪、crates.io 可达，但沙箱运行时内 cargo→rustc 子进程于编译阶段停滞，BG 兜底引擎未编译成功；新 LLM 候选均依赖云端 API Key 且为 BG 模式。公开数据集已结构化落盘 `training/v73/opensource/data-inventory.json`。

**说明**：本批离线环境缺少 Java/JDK、C++ 编译器后端与旧 .NET Core 2.x/3.1 运行时；多数候选要么绑定已 EOL 的旧框架工程，要么依赖私有在线客户端/云端推理，要么只提供模拟器而无随附决策 bot，要么未随仓库附带训练权重。因此本轮没有任何第三方对手能在 SoloStone/HsBench 规则内真实上桌，也就没有可上报的第三方胜率/置信区间。

> 内部基线（random / greedy / score / mcts）不是第三方对手，其 v7.2 战绩见 `training/v72/hsbench/open-opponents.json` 与 `docs/v72-hsbench-model.md`，不计入本 A4。

## 2. 环境与方法

### 2.1 运行环境（实测）

- OS：Windows；Shell：PowerShell 7（pwsh 7.6.4）
- .NET：SDK 10.0.402；已安装运行时/ref pack 仅 `Microsoft.NETCore.App 10.0.13`、ASP.NET 10、WindowsDesktop 10；**无** netcoreapp2.0 / 2.1 / 3.1 运行时与引用包
- Python：3.12.10（torch 2.15.0+cpu）
- Node：v22.23.2
- Java 工具链：`java` / `javac` / `gradle` 均 **MISSING**
- C++ 工具链：`cl` / `g++` / `clang` 均 **MISSING**；`cmake` 已安装但无编译器后端

### 2.2 方法

1. 中英文关键词检索（Hearthstone AI Competition 2018/2019/2020 submission、SabberStone bot、Fireplace bot、Hearthstone MCTS、hearthstone AI github、Metastone agent、RosettaStone RL 等），结合 GitHub 仓库元数据与比赛归档站 `hearthstoneai.github.io`。
2. 有希望的候选浅克隆到 `.tmp/opensource-v73/<name>`，核查：许可、语言、框架/引擎、agent 类型、最近提交、是否随附权重、入口可运行性。
3. C# 旧框架候选实际执行 `dotnet build`/`restore` 并留存日志；Java/C++ 候选核查本地工具链；Python/云服务候选核查权重与服务依赖。
4. 仅在候选能于 SoloStone/HsBench 真实规则内被驱动时才跑对局；未接入候选只记录阻塞原因与证据，不填战绩。

### 2.3 许可隔离确认

- 所有第三方克隆/编译/权重均位于 `.tmp/opensource-v73/`（`.tmp/` 已被 `.gitignore` 排除），**不进入 git 历史、不进入 Web/APK 发布产物**。
- AGPL-3.0 / GPL-3.0 / GPL-2.0 / 无许可仓库本轮仅离线研究；未复制其大段代码到本仓库，未做链接并入发布树。
- 本文档与清单只记录：公开 URL、许可类型、我们自己的核查结论与阻塞证据；不含第三方源码转载。
- 本轮未修改共享源码/权重，未停止 SoloStone 后台进程，未执行 `git commit`/`push`。

## 3. 候选清单与状态

状态枚举：`blocked`（不能接入，原因见下）、`connectable-not-run`（可接未跑）、`connected-measured`（已接入有战绩）。

| # | 候选 | 语言/框架 | 许可 | 最近更新 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | [ADockhorn/HearthstoneAICompetition](https://github.com/ADockhorn/HearthstoneAICompetition) | C# / SabberStone 比赛框架 | AGPL-3.0 | 2020-06-29 | blocked |
| 2 | [matgar03/TFGHS](https://github.com/matgar03/TFGHS) | C# / 比赛框架 + MCTS+遗传 | GPL-3.0 | 2020-06-23 | blocked |
| 3 | [ails-lab/hearthstone_ai](https://github.com/ails-lab/hearthstone_ai) | Java Metastone + Python xgboost | GPL-2.0 | 2022-05-05 | blocked |
| 4 | [peter1591/hearthstone-ai](https://github.com/peter1591/hearthstone-ai) | C++ / 自研引擎 + 信息集 MCTS + NN | 无许可 | 2018-03-02 | blocked |
| 5 | [jleclanche/fireplace](https://github.com/jleclanche/fireplace) | Python / Fireplace 模拟器 | AGPL-3.0 | 2025-12-19 | blocked |
| 6 | [demilich1/metastone](https://github.com/demilich1/metastone) | Java / Metastone 模拟器 | GPL-2.0 | 2018-08-16 | blocked |
| 7 | [YuleYu/HS_Bot](https://github.com/YuleYu/HS_Bot) | C# / 真实客户端界面自动化 | MIT | 2018-10-29 | blocked |
| 8 | [JEndler/hearthstoneAI](https://github.com/JEndler/hearthstoneAI) | Python / 自研简化模拟 + MCTree | MIT | 2022-05-27 | blocked |
| 9 | [Kevzi/DeepMana](https://github.com/Kevzi/DeepMana) | Python PyTorch / PPO 联赛 + 自研模拟 | 无许可 | 2026-01-06 | blocked |
| 10 | [IftekharUddin/augur](https://github.com/IftekharUddin/augur) | Rust / 酒馆战棋规划教练 | Apache-2.0 | 2026-08-30 | blocked |
| 11 | [ChristianPoglitsch/HearthStoneAICompetition](https://github.com/ChristianPoglitsch/HearthStoneAICompetition) | C# / 2020 框架分支 + LLM/评分搜索 | AGPL-3.0 | 2026-02-03 | blocked |
| 11b | [TadaoYamaoka/HearthstoneAICompetition](https://github.com/TadaoYamaoka/HearthstoneAICompetition) | C# / 比赛框架 UCT/MCTS agent | AGPL-3.0 | 2020 快照 | blocked |
| 12 | [Bebersohl/hp-redux](https://github.com/Bebersohl/hp-redux) | Node/Redux / 模拟器 | MIT | 2017-03-21 | blocked |
| 13 | [danielyule/hearthbreaker](https://github.com/danielyule/hearthbreaker) | Python / 数据挖掘模拟器库 | MIT | 2018-04-28 | blocked |
| 14 | [utilForever/RosettaStone](https://github.com/utilForever/RosettaStone) | C++23 / 模拟器 + PUCT/IS 搜索 + RL 策略价值网 | AGPL-3.0 | 2026-12-10 | blocked |
| 15 | [fergunet/SabberStone](https://github.com/fergunet/SabberStone) | C# / 旧 SabberStone 分支 + 进化权重 agent | AGPL-3.0 | 2023-10-06 | blocked |
| 16 | [比赛归档提交包](https://hearthstoneai.github.io/)（2018/2019/2020 预构筑赛道） | C# / 比赛框架 AbstractAgent | 混合（框架 AGPL-3.0，随提交者） | 2018–2020 快照 | blocked |
| 17 | [william-Dic/DeepBattler](https://github.com/william-Dic/DeepBattler) | Python LLM 调用 + C# HDT 插件 | 无许可 | 2025-12 | blocked |
| 18 | [yangyuan/hearthrock](https://github.com/yangyuan/hearthrock) | C# 客户端钩子引擎 + 外部 bot 服务 | MIT | 2019-02-09 | blocked |
| 19 | [MCG-NJU/AutoTavern](https://github.com/MCG-NJU/AutoTavern) | Rust + Python / TavernGym BG 模拟器 + TavernBench | MIT | 2026-10-28 | blocked |
| 20 | [Gallo13th/HSBRSIM](https://github.com/Gallo13th/HSBRSIM) | Rust 引擎 + Python PPO（BG） | MIT | 2026-12-02 | blocked |

## 4. 逐候选阻塞原因与证据

### 4.1 ADockhorn/HearthstoneAICompetition（AGPL-3.0）
- **类型**：比赛官方框架，自带参考 bot：Greedy / Random / BeamSearch / DynamicLookahead。
- **阻塞原因**：离线无法构建。工程目标框架 `netcoreapp2.1` 已 EOL；本机仅 .NET 10 SDK/运行时与 net10.0/netstandard2.1 ref pack，离线缓存无 2.1 引用包。NuGet 还原阶段失败（v3-cache 文件占用/冲突 NU1900；旧 `Microsoft.NETCore.App 2.1.0` 漏洞审计被当作错误 NU1903/1902）。Agent 接口绑定框架私有 `POGame`/`PartialObservation`/`Score`，未提供对 SoloStone 引擎的映射层。
- **证据**：`.tmp/opensource-v73/build-adockhorn.log`、`build-adockhorn2.log`；csproj `TargetFramework=netcoreapp2.1`。

### 4.2 matgar03/TFGHS（GPL-3.0）
- **类型**：MCTS + 遗传权重优化的比赛 agent，建立在 ADockhorn 框架之上。
- **阻塞原因**：与 ADockhorn 同一旧 TFM/还原链路，离线无法编译；agent 依赖框架 POGame 与自带 Score/Nodes，未映射到 SoloStone 规则。仓库未提供独立可加载的进化权重产物。
- **证据**：`.tmp/opensource-v73/matgar03-TFGHS`（克隆成功）；继承 ADockhorn-HSAC 的 netcoreapp2.x 工程结构。

### 4.3 ails-lab/hearthstone_ai（GPL-2.0）
- **类型**：Metastone Java 分支 + Python xgboost 评分服务；agent：MCTSxgb / MCTSPruningNets / MCTSxgbPruningNets（对应 IEEE CIG / Mathematics 论文）。
- **阻塞原因**：本机无 JDK 1.8 / `javac` / `gradle`（工具链检测均 MISSING），Java 侧无法构建；xgboost 1.0.2 旧版 REST 模型未随仓库附带；运行在自有 Metastone 规则上，与 SoloStone 规则不一致，且没有可对接的本地 agent 进程接口。
- **证据**：README 要求 Oracle JDK 1.8、`xgboost==1.0.2`、Gradle 2.9，REST 起 `xgb_model.py`/`pruning_nets.py`；`build.gradle` `sourceCompatibility = 1.8`；仓库内无 `.pkl/.model/.xgb` 训练产物。

### 4.4 peter1591/hearthstone-ai（无许可）
- **类型**：信息集 MCTS + 神经网络的现代 C++ 实现（自研引擎、并行 MCTS）。
- **阻塞原因**：本机无 C++ 编译器（cl/g++/clang 均 MISSING）；tiny-dnn 为 git 子模块，浅克隆未拉取；仓库未附带训练好的 TF 权重（无 `.pb/.ckpt/.h5/.onnx`）；自研引擎规则无法映射到 SoloStone。
- **证据**：`.tmp/opensource-v73/peter1591-hearthstone-ai`；`.gitmodules` 子模块未初始化；工具链检测无编译器；无模型权重文件。
- **隔离**：无开源许可，仅离线研究，禁止并入发布树。

### 4.5 jleclanche/fireplace（AGPL-3.0）
- **类型**：HearthSim Python 模拟器（Kettle 协议）。
- **阻塞原因**：它是规则模拟器而不是可独立驱动的对手 bot；仓库未附带决策策略/权重；`player.py` 为实体类而非决策 bot；自有规则与 SoloStone 不一致，未做桥接。
- **证据**：`.tmp/opensource-v73/jleclanche-fireplace`；递归检索 agent/ai/bot/mcts/player 仅命中实体类与测试脚本。

### 4.6 demilich1/metastone（GPL-2.0）
- **类型**：Java 模拟器（GUI），框架内置启发式 AI。
- **阻塞原因**：本机无 JDK/gradle，无法离线构建；运行在 Metastone 自有规则上，与 SoloStone 规则实现不同，未对接。
- **证据**：`.tmp/opensource-v73/demilich1-metastone`；工具链检测 java/javac/gradle MISSING。

### 4.7 YuleYu/HS_Bot（MIT）
- **类型**：读取真实炉石客户端界面/日志并驱动操作的客户端脚本 bot（半成品 WIP）。
- **阻塞原因**：依赖私有在线客户端与屏幕/输入自动化，离线环境无客户端可挂接；仓库不含模拟器内可推理的 agent，无法在 SoloStone 对局中作为对手。
- **证据**：`.tmp/opensource-v73/YuleYu-HS_Bot`（克隆成功，自述 incomplete/WIP）。

### 4.8 JEndler/hearthstoneAI（MIT）
- **类型**：自研高度简化模拟器 `HearthSimulation` + `MCTree` 蒙特卡洛树。
- **阻塞原因**：使用自研简化卡牌/随从规则，与 SoloStone 完整规则不一致；决策代码绑定自有 Gamestate/Move/HSCard 模型，未提供到 SoloStone 的状态映射；依赖 numpy/pickle，归档项目。
- **证据**：`.tmp/opensource-v73/JEndler-hearthstoneAI`；`Bot.py` 顶部硬编码测试手牌与自己的 HearthSimulation/MCTree/Gamestate。

### 4.9 Kevzi/DeepMana / HearthstoneOne（无许可）
- **类型**：PyTorch PPO 自博弈联赛 + 自研模拟器；厚服务器/薄客户端，云端推理大脑。
- **阻塞原因**：仓库未附带训练好的策略/价值网络检查点（`models/league_ppo` 仅 `league_state.pkl`）；README 明确生产推理依赖 CUDA GPU 与厚服务器（云端大脑、保护 IP），本机为 torch CPU；自有模拟器规则，未桥接 SoloStone。
- **证据**：`.tmp/opensource-v73/Kevzi-DeepMana`；`requirements.txt`（torch≥2.0.0、PySide6、websockets、fastapi、uvicorn、CUDA 服务端）；无 `.pt/.pth/.onnx` 权重。
- **隔离**：无许可，仅离线研究；云端 brain 属私有服务。

### 4.10 IftekharUddin/augur（Apache-2.0）
- **类型**：Rust 酒馆战棋（Battlegrounds）规划建议工具。
- **阻塞原因**：面向 BG 的规划建议，不是构筑模式可对战的完整 agent；本机无 Rust 工具链；模式与 SoloStone 构筑对局不匹配。
- **证据**：`.tmp/opensource-v73/IftekharUddin-augur`；README 定位为 BG coach/planning。

### 4.11 ChristianPoglitsch/HearthStoneAICompetition（AGPL-3.0）
- **类型**：2020 比赛框架分支；agent：LLMAgent（OpenAI/Azure ChatClient）、Naive_Score_Lookahead、Weighted_Score。
- **阻塞原因**：离线构建受阻——`netcoreapp3.1/2.1/2.0` 已 EOL，本机仅 .NET 10；还原/审计阶段失败（NU1903/1902 旧运行时漏洞被当作错误）。LLMAgent 依赖外部 OpenAI/Azure 聊天服务与 API Key（私有云服务）及 CsvHelper，离线不可用；其余评分 agent 同样绑定框架 POGame。
- **证据**：`.tmp/opensource-v73/build-poglitsch.log`；`LLMAgent.cs` 使用 `OpenAI`/`OpenAI.Chat`/`CsvHelper`，ChatClient 需 API 密钥；csproj 混合目标框架 netcoreapp3.1/2.1/2.0。

### 4.12 Bebersohl/hp-redux（MIT）
- **类型**：Redux 风格 action/reducer 模拟器（Hearthpebble）。
- **阻塞原因**：模拟器库，无随附可对战 bot；2017 老旧 Node 工程，自有规则，未桥接 SoloStone。
- **证据**：`.tmp/opensource-v73/Bebersohl-hp-redux`；`src` 仅 reducers/actions/utils。

### 4.13 danielyule/hearthbreaker（MIT）
- **类型**：Python ML/数据挖掘模拟器库（曾被 Google 用于卡牌生成研究）。
- **阻塞原因**：定位为库与模拟器，仓库内无决策 bot；项目已停止维护，自有规则未对接 SoloStone。
- **证据**：`.tmp/opensource-v73/danielyule-hearthbreaker`；README 自述 no longer under active development。

### 4.14 utilForever/RosettaStone（AGPL-3.0）
- **类型**：C++23 模拟器 + Python 绑定；Agents：RandomAgent / InformationSetSearch / PUCTSearch；RosettaRL 策略价值网络 + 自博弈训练。
- **阻塞原因**：本机无 C++ 编译器后端（cl/g++/clang MISSING；仅有 cmake）；仓库未附带训练好的策略/价值网（无 `.onnx/.pt/.pth/.bin` 权重）；自有引擎规则，未提供到 SoloStone 的桥接层。
- **证据**：`.tmp/opensource-v73/utilForever-RosettaStone`；`Sources/Rosetta/PlayMode/Agents` 与 `Extensions/RosettaRL`（PolicyValueNetwork/NativeTrainer/Training）；无权重产物。

### 4.15 fergunet/SabberStone（AGPL-3.0）
- **类型**：旧 SabberStone 分支；ParametricGreedyAgent / MCTSAgent / RandomAgent + 21 维权重进化优化（inspyred 协同进化，对应 arXiv 2410.19681）。
- **阻塞原因**：目标框架 `netcoreapp1.1/2.0` 已 EOL，本机 .NET 10 离线缓存无对应引用包，无法编译；旧 SabberStoneCore 与 SoloStone 引擎 API 已分叉，未做适配；进化权重未以独立可加载产物发布。
- **证据**：`.tmp/opensource-v73/fergunet-SabberStone`；csproj netcoreapp1.1/netcoreapp2.0，SabberStoneCore netstandard2.0；`core-extensions/SabberStoneCoreAi/src/Agent`。

### 4.16 比赛归档提交包（混合许可）
- **类型**：2018/2019/2020 预构筑赛道官方提交；代表：SebastianMiller（2020 #1）、BotPredatorMCTS（2018 #1）、Bornemann Tyche MCTS、Daniel Weschke UCT、MCTS Alvaro rank2。
- **阻塞原因**：各提交均继承旧框架 `AbstractAgent` 并依赖 `SabberStoneBasicAI.PartialObservation/Score`；与框架本体同受 EOL TFM/离线还原阻碍，无法在 SoloStone 内作为对手构建。
- **证据**：`.tmp/opensource-v73/competition-zips/PremadeDeckPlaying2018.zip`、`PremadeDeckPlaying2019.zip`、`PremadeDeckPlaying2020.zip`；`SebastianMiller.zip` 内 `MyAgentSebastianMiller2 : AbstractAgent`，`using SabberStoneBasicAI.PartialObservation/Score`。

### 4.17 TadaoYamaoka/HearthstoneAICompetition（AGPL-3.0）
- **类型**：2020 预构筑赛道第 8（UCT，胜率 0.549）；`MyAgent` UCT/MCTS + 框架示例（Alvaro/ParametricGreedy/BeamSearch 等）。
- **阻塞原因**：与其余 C# 比赛提交同一旧框架/`POGame` 依赖，受 EOL netcoreapp TFM 与离线还原阻碍；无独立 NN 权重产物。
- **证据**：`.tmp/opensource-v73/TadaoYamaoka-HSAC`（克隆成功）；`MyAgent.cs` `using SabberStoneBasicAI.PartialObservation`、继承 `AbstractAgent`；`LICENSE` AGPL-3.0。

### 4.18 william-Dic/DeepBattler（无许可）
- **类型**：HDT 插件采集盘面，经 Gemini Live / OpenAI / Gemma 云端 LLM 给出 BG 实时建议与语音交互；论文口径 GRPO，8000 分欧服 Top 0.1%。
- **阻塞原因**：决策依赖外部 LLM 云服务与 API Key，离线不可用；定位 BG 教练建议，不是构筑模式可对战对手；仓库无项目 LICENSE、无 NN 权重；C# 插件挂接 HDT 真实客户端，离线环境无客户端。
- **证据**：`.tmp/opensource-v73/william-Dic-DeepBattler`；`Agent/api_caller/{Gemma,Openai}_caller.py`、`Agent/real_time_caller/gemini_live.py`；递归检索无 `.pth/.pt/.onnx/.h5/.pkl`。
- **隔离**：无许可，仅离线研究；云端大脑属私有服务。

### 4.19 yangyuan/hearthrock（MIT）
- **类型**：真实客户端 Unity 钩子 bot 引擎框架；bot 作为独立 web 服务被调用，自带 Knapsack / PlayActionScore 评分示例，附 Node/Python 示例 bot。
- **阻塞原因**：依赖真实炉石客户端与界面/钩子自动化，离线环境无客户端；不是模拟器内可驱动对手；旧 .NET 工程，未桥接 SoloStone。
- **证据**：`.tmp/opensource-v73/yangyuan-hearthrock`；`src/Hearthrock/{Hooks,Engine,Pegasus}`、`examples/{node.js,python}`；`LICENSE` MIT。

### 4.20 MCG-NJU/AutoTavern / TavernGym + TavernBench（MIT）
- **类型**：Rust 1.98 + Python 3.10（pyo3 abi3-py310）；TavernGym 8 人酒馆战棋确定性模拟器，内置脚本 bot；TavernBench 960 条决策任务（40 场景 8 类）。论文中的 TavernAgent 策略/价值网与训练代码**未随仓发布**。
- **阻塞原因**：本机 cargo/rustc 1.98.1、MSVC 14.44.35207、Windows SDK 10.0.26100.0 就绪、crates.io 可达，但沙箱运行时内 cargo→rustc 子进程在 build-script 完成后停滞（rustc 未拉起），cdylib 未编译成功；缺 TavernAgent 权重；模式为 BG，与 SoloStone 构筑对局不匹配——即便编译跑通，也只记第三方引擎内脚本 bot 自对弈，与 KAMIDAI 不同引擎、**不进 Elo**。
- **证据**：`.tmp/opensource-v73/MCG-NJU-AutoTavern`；`crates/taverngym`、`crates/taverngym-py`、`tavernbench/data/full`（labels/prompts 各 960 行）；日志 `.tmp/opensource-v73/build-taverngym.log`、`build-taverngym-cargo.log`；便携 venv `.tmp/opensource-v73/tools/venv-taverngym`（maturin 1.16.0、numpy 2.5.5）。
- **缺口**：工具链需解除沙箱对 rustc 子进程的阻塞（或在非沙箱 Windows 环境编译）；权重需自训 PPO；BG↔构筑适配另计；预计 20–35 h（编译打通 + 脚本 bot 自对弈，SoloStone 桥接另计）。

### 4.21 Gallo13th/HSBRSIM（MIT）
- **类型**：复刻 TavernGym 的 BG 引擎（37.2.0.258741，4293 卡）+ 纯 PPO 基线 agent（245 离散动作，观测 3317 floats + 124 cards）；项目 2026-11-28 暂停。
- **阻塞原因**：同 AutoTavern 的 cargo→rustc 编译停滞；无训练 checkpoint；BG 模式与构筑对局不匹配；引擎为 AutoTavern fork。
- **证据**：`.tmp/opensource-v73/Gallo13th-HSBRSIM`；`hsbg/{az,env,eval,live}`；递归检索无 `.pth/.pt/.onnx/.ckpt`。
- **缺口**：工具链/权重/适配同 4.20；预计 20–35 h；优先级 low。

## 5. 第二轮补强：预编译产物 / 权重 / 工具链核查

### 5.1 可直接下载的编译后 submission？
- 扫描官方归档 `PremadeDeckPlaying2018/2019/2020.zip`：条目内 **0 个** `.exe/.jar/.dll/.nupkg/.pak/.bin` 二进制，提交均为源码 `.cs` 或多文件 `.zip`。
- GitHub Releases 侧：本地克隆不含 release 资产；API 受 403 限流，未发现随仓库发布的可执行包。比赛提交规则本身也要求提交 `.cs`/源码 zip，不发布编译产物。
- **结论**：没有可下载即跑的第三方二进制对手；必须自行编译或适配。

### 5.2 训练权重/模型文件核查
| 候选 | 随仓权重 | 缺口 |
| --- | --- | --- |
| ails-lab/hearthstone_ai | Keras `.h5`：probability/safety_network_{bimodal,uniform}.h5（剪枝/概率网络） | xgboost 胜者预测 `whs_mcts_best_xgb5.pkl` **缺失**；需 TF 2.5.0/Keras/xgboost 1.0.2/pandas 旧栈 |
| Kevzi/DeepMana | 仅 `league_state.pkl`（联赛状态，非策略权重） | 缺 PPO 策略/价值网络检查点；生产推理需 CUDA GPU + 服务端 |
| utilForever/RosettaStone | 无 | 需 RosettaRL 策略/价值网检查点；仓库无 `.onnx/.pt/.pth` |
| peter1591/hearthstone-ai | 无 | 需自行训练并冻结 TF 模型；tiny-dnn 子模块未拉取 |
| fergunet/SabberStone | 无 NN 权重 | 进化 21 维权重未以独立可加载产物发布 |
| 其余 C# 比赛提交 | 无 | 规则/搜索策略，无网络权重 |

### 5.3 工具链现状（实测）
- .NET：SDK 10.0.402，运行时/ref pack 仅 net10.0 / netstandard2.1；**无** netcoreapp2.0/2.1/3.1 运行时与引用包。
- Java：`java`/`javac`/`gradle` 均 **MISSING**（无 JDK/JRE）。
- C++：`cl`/`g++`/`clang` 均 **MISSING**；`cmake` 已安装但无编译器后端。
- Python：3.12.10，torch 2.15.0+cpu；`pip list` 无 tensorflow/keras/xgboost；`fireplace` 包安装路径已失效（`ModuleNotFoundError: fireplace`）。
- 便携工具链评估：理论上可向 `.tmp/opensource-v73/tools/` 解压便携 JDK/MinGW/LLVM，但即便补齐编译器，仍受 ① 缺训练权重、② 旧运行时/旧栈（Gradle 2.9、TF 2.5、xgboost 1.0.2）兼容、③ 自研引擎 ↔ SoloStone 跨引擎适配层 三重阻塞；编译器 alone 不能产出可上桌的第三方对手。

### 5.4 高价值候选接入缺口与预计工作量（优先级表）
| 优先级 | 候选 | 缺什么工具链 | 缺什么权重 | 适配层 | 预计工作量 |
| --- | --- | --- | --- | --- | --- |
| high | ails-lab/hearthstone_ai | JDK 1.8 + Gradle 2.9；Python TF2.5/Keras/xgboost1.0.2/pandas | 补 xgboost 胜者 `.pkl`；.h5 剪枝网在仓 | Metastone Java ↔ Python REST(:8000)；进 SoloStone 另需跨引擎状态/动作映射 | 30–50 h（旧栈排障 + 自对弈；桥接另计） |
| high | utilForever/RosettaStone | LLVM/MinGW 或 MSVC C++23 + CMake 依赖 | RosettaRL 策略/价值网检查点（需训练/取得） | 引擎 ↔ SoloStone 状态/动作适配；PUCT/IS 搜索接入对手策略 | 40–70 h（工具链 + 编译 + 桥接；训练另计） |
| medium | ADockhorn/HearthstoneAICompetition | 旧 .NET Core 2.1 运行时或重定向 net10.0；还原旧 NuGet | 无网络权重（规则/搜索 bot） | 框架私有 POGame/Score/Nodes ↔ SoloStone Game；GetMove 对接 HsBench 策略索引 | 24–40 h |
| medium | TadaoYamaoka/HearthstoneAICompetition | 同旧 .NET Core TFM/还原 | 无网络权重（UCT 纯搜索） | 同 ADockhorn 适配层 | 24–40 h |
| medium | peter1591/hearthstone-ai | C++ 编译器 + tiny-dnn 子模块 + 旧 TF 链路 | 需训练冻结 TF NN 权重 | 自研引擎 ↔ SoloStone 状态/动作映射；信息集 MCTS 接入 | 35–60 h |
| low | Kevzi/DeepMana | Python PyTorch 本地推理；去云端厚服务器 | 需 PPO 策略/价值检查点 | 自研 simulator ↔ SoloStone 适配；本地大脑决策接入对手策略 | 40–70 h |

### 5.5 本轮实际执行的命令与日志证据
- `git clone --depth 1 <repo> .tmp/opensource-v73/<name>`：16 个仓库候选 + 比赛归档 zip。
- `dotnet build` / `dotnet restore` 比赛框架工程：
  - `.tmp/opensource-v73/build-adockhorn.log`（ADockhorn，netcoreapp2.1，NU1900/1903/1902）
  - `.tmp/opensource-v73/build-adockhorn2.log`（重定向 NuGet HTTP 缓存后复测）
  - `.tmp/opensource-v73/build-poglitsch.log`（Poglitsch，netcoreapp3.1/2.1/2.0）
- `dotnet --list-runtimes` / `dotnet --list-sdks`；`Get-Command java/javac/gradle/cl/g++/clang`（均 MISSING）。
- `python -m pip list`（核查 torch/numpy/tensorflow/keras/xgboost/fireplace/hearthstone）；`import fireplace` → `ModuleNotFoundError`。
- `System.IO.Compression` 扫描比赛 zip 二进制扩展名；递归检索 `.pth/.pt/.onnx/.pb/.ckpt/.h5/.pkl/.model/.weights/.bin` 权重文件。

## 6. 公开数据集清单（第三轮）

> 结构化清单见 `training/v73/opensource/data-inventory.json`。合规底线：只登记公开、研究用途允许的数据；不抓取需登录/付费/违反 ToS 的站点；不收集个人信息；CC BY-NC-SA / GPL / AGPL / 无许可数据仅在 `.tmp` 离线使用，不并入 git 历史与发布产物。

### 6.1 统计

| 获取途径 | 条数 |
| --- | --- |
| 本地可下载（已核验样本） | 3 |
| 需 Kaggle 登录 | 5 |
| 需申请 / 公开下载未核实 | 3 |
| 合规排除（私有 / ToS 限制） | 1 |
| **合计** | **12** |

### 6.2 最有价值的 3–5 个数据集

| 数据集 | 许可 | 规模 | 建议用途 | 获取途径 |
| --- | --- | --- | --- | --- |
| HearthstoneJSON 可收集卡牌 JSON（enUS） | 社区提取（暴雪保留资产版权，非商业研究） | 8342 卡（MINION 4832 / SPELL 2349 / HERO 845 / WEAPON 251 / LOCATION 65），约 3.29 MB；字段 artist/cardClass/collectible/cost/dbfId/flavor/id/name/rarity/set/spellSchool/text/type | 卡牌库扩充、模拟器规则校准、特征字典与卡组签名校验 | 已下载核验：`.tmp/opensource-v73/data/hsjson-cards.collectible.json` |
| HearthSim/hs-data 原始 XML 卡牌定义 | 社区提取（无显式 LICENSE） | 本地浅克隆，版本 37.2.2.260747；CardDefs / Bacon / Lettuce / MercenaryDefs XML | 卡牌字段交叉校验、Bacon/佣兵数据补充 | git clone 直接 |
| AutoTavern TavernBench BG 决策任务 | MIT | 960 prompts + 960 labels；states.jsonl.gz 3.62 MB；labels 157 KB、prompts 3.06 MB；40 场景 8 类；字段 id/category/scenario/system/prompt/max_output_tokens/answer[]/scoring | 决策规则校验、LLM/agent 能力基准、盘面校准 | 随仓库直接（本地已含） |
| Kaggle History of Hearthstone（牌组清单） | Unknown（Kaggle 页面未标注） | data.csv 80.67 MB + refs.json，41 列；2013–2017 HearthPwn，牌组匿名 id | 牌组先验、卡组库扩充、环境分布参考 | 需 Kaggle 登录 |
| MuG 基准炉石卡牌多模态任务（hs_ac/hs_as/hs_mr/hs_ss） | CC BY-NC-SA 4.0（非商业、相同方式共享） | hs_ac 8569 行/536 卡/1605 图；hs_as 8566/533/1607；80/5/15 划分 | 卡牌多模态分类参考、卡牌嵌入预训练（非对局对手数据） | 需 Kaggle/仓库下载；CC BY-NC-SA 禁商用 |

### 6.3 其余条目摘要

- **Kaggle What card should I select next**（竞赛条款，约 183.23 MB train/test/cards.csv）：选牌/牌组推荐建模，匿名，需 Kaggle 登录。
- **Kaggle Sparse Matrix Hearthstone**（Unknown）：ICM/URM 稀疏矩阵 + 卡牌 id 映射，协同过滤/推荐基线，需 Kaggle 登录。
- **Kaggle Hearthstone Translations**（许可待核实）：多语言卡牌名/文本平行语料，本地化对齐，需 Kaggle 登录。
- **KU Leuven 专家对局集**（研究论文，>2000 局欧洲 top 1%，回合级特征 + 胜负/战略事件标签）：原始数据未随论文公开，需向作者申请；适合行为克隆/对手建模（若可获取）。
- **Peter Shih 模拟器快照**（研究论文，200 万训练 / 75 万测试快照）：公开下载渠道未核实，年代较早、卡牌池与当前版本差距大。
- **Dockhorn 544,628 局回放**（研究论文，2016-06~2017-10 人类对局，牌组 + 动作历史 + 原型标签）：原始 replay 库未随论文再分发，仅作共现知识库参考，不可直接取用。
- **HSReplay.net / Vicious Syndicate Data Reaper**（私有，ToS 限制）：合规排除，不下载、不引用其统计；Eger 2020 FDG 的 16,622 标准局 replay 同属未再分发的 ToS 敏感数据。

### 6.4 隐私与隐藏信息核查

- 卡牌 JSON / XML / TavernBench 任务均为公开盘面或静态数据，**不含**玩家手牌、牌库、身份等隐藏信息。
- 牌组/回放类条目均为匿名化牌组或回合级特征；真实对局回放若含双方手牌/牌库，本环境未下载，接入前须复核隐私条款。
- 本仓库既有自有数据（`data/hearthstone/`、`data/decks/`、`public/v5/hs/`）不计入外部公开源，避免重复登记。

## 7. 对局战绩记录

本轮**未接入任何第三方对手**，因此：

- 无第三方真实对局局数、胜率、95% 置信区间、耗时与错误数记录（对应字段在 `inventory.json` / `evaluation-summary.json` 中为空/`null`，未填估算值）。
- 未生成逐局 jsonl（避免用占位/随机对手冒充第三方战绩）。
- 内部基线战绩（v7.2，KAMIDAI v6.5 vs random/greedy/score/mcts，1024 局量级）见 `training/v72/hsbench/open-opponents.json`，属于自对弈/内建策略对照，不属于本 A4 的第三方击败证据。

## 8. 限制与后续建议

1. **工具链补齐**：若要评估 Java/C++ 系候选（ails-lab、metastone、RosettaStone、peter1591），需先在本机安装对应 JDK 与 C++ 编译器后端；旧 .NET Core 2.x/3.1 候选需在可联网环境补齐引用包或把工程重定向到受支持 TFM（仅限 .tmp 离线实验工程）。
2. **第三方 agent 适配路径**：在 `.tmp` 复制一份 HsBench 实验工程，把第三方决策逻辑适配为对手策略，或经 JSON/子进程接口喂入 SoloStone 真实规则状态；两侧隐藏信息协议保持一致；补齐后按本脚手架补跑 ≥100–500 局（争取 1000 局）并落盘逐局 jsonl。
3. **权重可得性**：DeepMana、peter1591、fergunet 等未随仓库发布训练权重；即便工具链就绪，未训练/随机策略不能作为有强度的第三方对手，需先取得或复现其训练产物。
4. **许可复核**：后续若引入 AGPL/GPL 代码做离线对照，继续保持隔离；任何进入 Web/APK 发布树的代码须先确认许可兼容。

## 9. 交付文件清单

| 文件 | 说明 |
| --- | --- |
| `training/v73/opensource/inventory.json` | 候选清单：许可/URL/语言/框架/最近更新/状态/战绩/阻塞原因/证据 |
| `training/v73/opensource/evaluation-summary.json` | 评测汇总：受测侧、对局汇总、blocked 清单与注意事项（本轮第三方真实对局 0） |
| `training/v73/opensource/data-inventory.json` | 公开数据集清单：许可/类型/规模/字段/隐私/合规/获取途径/项目用途 |
| `scripts/v73-opensource-inventory.mjs` | 清单生成器：固化元数据并产出 `inventory.json` |
| `scripts/v73-opensource-eval.mjs` | 离线对局评测脚手架：仅对已接入候选跑真实对局，未接入不伪造战绩 |
| `scripts/v73-opensource-data.mjs` | 数据集清单生成器：固化元数据并产出 `data-inventory.json` |
| `docs/v73-open-source-ai.md` | 本文档 |

### 改动文件清单（本轮 A4）

- 新增：`training/v73/opensource/inventory.json`、`training/v73/opensource/evaluation-summary.json`、`training/v73/opensource/data-inventory.json`
- 新增：`scripts/v73-opensource-inventory.mjs`、`scripts/v73-opensource-eval.mjs`、`scripts/v73-opensource-data.mjs`
- 新增：`docs/v73-open-source-ai.md`
- 未改动：`src/v5/expert-weights.js`、`scripts/v71-hsbench-model.mjs`、`monitor/strength.*`、`third_party/SoloStone` 共享源码、其他子智能体的 `training/v73/{strength,deckpool,train,hearthpilot}` 与对应 docs。
- 第三方克隆/编译产物仅在 `.tmp/opensource-v73/`（gitignored），未 commit/push。
