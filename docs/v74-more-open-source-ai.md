# KAMIDAI v74 · 更多开源炉石 AI 搜寻与评估（B1-3）

> 子任务：在 v73 已评估的 21 个候选之外，继续检索开源炉石 AI / bot / 模拟器 / LLM agent，逐一核查名称、URL、commit、许可、语言、是否需要训练权重、依赖、能否接 SoloStone；可用者写 adapter 计划，不可用者写明具体 blocked 原因。结构化清单见 `training/v74/env/opensource-ai-v74.json`。

## 1. 结论摘要

| 指标 | 数值 |
| --- | --- |
| 本轮检查候选 | 12 |
| 已接入并实测对局 | **0** |
| 可接候选（有离线入口/预编译产物，未上桌） | 2 |
| blocked | 10 |
| 第三方真实对局总局数 | **0**（未接入即不伪造战绩，未生成逐局 jsonl） |
| 受测侧 | KAMIDAI 自有管线；本轮未对第三方跑对局 |

> 与 v73 清单的关系：v73 的 21 个仓库/比赛归档见 `docs/v73-open-source-ai.md`，本批不重复登记。本轮新发现的候选以 2025–2026 新仓、BG 模拟器、伴侣/浮窗工具与 LLM 教练为主。

## 2. 环境与方法

### 2.1 运行环境（实测，详见 `docs/v74-env-upgrade.md`）

- OS：Windows；PowerShell 7.6.4；Node v22.23.2；Python 3.12.10（torch 2.15.0+cpu，ORT 1.32.0 CPU）；隔离 venv `.tmp/ort-dml-venv`（ORT-DML 1.24.4）。
- .NET SDK 10.0.402；Rust 1.96.0；CMake 4.4.4；**缺** MSVC cl、MinGW g++/clang、JDK/Maven/Gradle、Go、Docker、WSL 分发。

### 2.2 方法

1. GitHub Search API 按 `hearthstone ai` / `hearthstone bot` / `hearthstone simulator` / `hearthstone reinforcement` 检索，按最近更新排序，取前 12–15 条去重。
2. 拉取仓库元数据（语言、星标、推送时间、许可、体积）与递归文件树，核查：训练权重文件（`.pt/.pth/.onnx/.pb/.ckpt/.h5/.pkl`）、agent 入口、依赖清单、是否自带可运行引擎。
3. 小仓库浅克隆到 `.tmp/opensource-v74/` 记录真实 commit SHA 与 LICENSE；API 403 限流或克隆 SSL 握手失败的，commit 记为 `unknown` 并注明原因，**不伪造 SHA**。
4. 仅当候选能在 SoloStone/HsBench 规则内被驱动才跑对局；本轮未接入任何第三方对手，不填胜率/局数/置信区间。

### 2.3 许可隔离

- 第三方克隆/编译产物仅在 `.tmp/opensource-v74/`（gitignored），不进 git 历史、不进 Web/APK 发布产物。
- AGPL/GPL/无许可仓库本轮仅离线研究；未复制大段代码并入发布树。
- 本文档只记录公开 URL、许可类型、本项目核查结论与阻塞证据。

## 3. 候选清单与状态

状态枚举：`connectable-candidate`（有离线入口/预编译产物，理论上可做适配层，未上桌）、`blocked`（不能接入，原因见第 4 节）。

| # | 候选 | 语言/框架 | 许可 | 最近推送 | 权重 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | [SabOrg228/SabberStone-Modern](https://github.com/SabOrg228/SabberStone-Modern) | C# / 现代 SabberStone 引擎 | AGPL-3.0 | 2026-12-17 | 无 NN 权重（引擎内策略对比） | connectable-candidate |
| 2 | [Hanqi-b/TavernLab-HSsim](https://github.com/Hanqi-b/TavernLab-HSsim) | Python 3.10+ / Fireplace fork | AGPL-3.0-or-later | 2026-10-31 | 无 NN 权重（启发式/MCTS/规则/编码 agent） | connectable-candidate |
| 3 | [DanielZhuZhang/...Self-Play-RL](https://github.com/DanielZhuZhang/Learning-to-Play-Hearthstone-Battlegrounds-Through-Self-Play-Reinforcement-Learning) | Python / 自研 BG 引擎 + PPO | 无 LICENSE | 2026-12-10 | **有** 5 个 `ppo_latest.pt` | blocked |
| 4 | [thes7412/hs-agent-arena](https://github.com/thes7412/hs-agent-arena) | Python / 多 agent 组牌演化平台 | 无 LICENSE | 2026-12-05 | 无（LLM/规则 policy.py） | blocked |
| 5 | [Jianhua-Huang/hearthstone-simulator](https://github.com/Jianhua-Huang/hearthstone-simulator) | Python / 战斗内核 + HTML UI | AGPL-3.0 | 2026-11-05 | 无 | blocked |
| 6 | [ZelKnow/Hearthbot](https://github.com/ZelKnow/Hearthbot) | Python / NoneBot2 QQ 机器人 | AGPL-3.0 | 2026-10-14 | 无 | blocked |
| 7 | [yunwuneo/AI-Hearthstone](https://github.com/yunwuneo/AI-Hearthstone) | Python / 日志监听 + OpenAI LLM 教练 | 无 LICENSE | 2026-12-15 | 无（外部 LLM） | blocked |
| 8 | [lihan3238/TavernCompass](https://github.com/lihan3238/TavernCompass) | Python / BG 浮窗 | AGPL-3.0 | 2026-12-19 | 无随仓权重 | blocked |
| 9 | [hrabanazviking/RuneForgeAI-Runmal](https://github.com/hrabanazviking/RuneForgeAI-Runmal) | Python / 通用 AI 聊天伴侣 | Apache-2.0 | 2026-12-11 | 无 | blocked（off-topic） |
| 10 | [megusto0/cinder-hs](https://github.com/megusto0/cinder-hs) | Rust / BG 追踪器浮窗 | GPL-3.0 | 2026-12-16 | 无 | blocked |
| 11 | [EvalAlan/HearthAI](https://github.com/EvalAlan/HearthAI) | Python / Linux 炉石伴侣 | MIT | 2026-12-04 | 无 | blocked |
| 12 | [Fansky123/Tavern](https://github.com/Fansky123/Tavern) | C#/Go / WPF BG 桌面助手 | MIT | 2026-12-17 | 无 | blocked |

## 4. 逐候选阻塞原因与证据

### 4.1 SabOrg228/SabberStone-Modern（AGPL-3.0）— connectable-candidate

- **类型**：SabberStone 的现代延续，C# 规则引擎；追踪局面、枚举合法动作、结算卡牌效果与触发，供 agent 同条件对局对比策略。卡牌数据快照 Hearthstone build 255130（37.0.0），实现 Excavate/Titans/Starships/Assemble 等机制；Morphing Card、Kindred 个别边缘案例仍待核对。
- **离线入口**：Releases 提供预编译产物——便携控制台 `SabberStone-Modern-v1.0-win-x64.exe`（95.4 MB）与 `SabberStone-Lab-v1.0-win-x64-setup.exe`（321.6 MB，含 .NET 运行时与 WebView2 离线安装），附 SHA256SUMS。
- **权重**：无 NN 权重；引擎内置策略对比，不随附模型。
- **接 SoloStone 缺口**：需把引擎局面/动作映射到 SoloStone 公开观测与动作索引；规则差异逐张校准；适配层在 `.tmp` 实验工程内完成。
- **adapter 计划**：① 下载便携 exe 跑 `--help` 与对局示例；② 抽取合法动作枚举与公开局面特征；③ 在适配层把 agent 决策接到 HsBench 策略接口；④ 对齐卡牌池与触发规则后再跑 ≥100 局。AGPL 隔离，不并入发布树。
- **证据**：README 与 Releases API；文件树 1527 文件；AGPL-3.0。commit SHA 未取到（API 403 + 克隆 SSL 失败）。

### 4.2 Hanqi-b/TavernLab-HSsim（AGPL-3.0-or-later）— connectable-candidate

- **类型**：HearthSim Fireplace 基础上继续开发的本地模拟与 AI 实验平台；本机浏览器 GUI、竞技场、收藏/卡组管理、本地账号、多种 Agent、对局日志与回放。
- **agent 入口**：`fireplace/heuristic_agent.py`、`fireplace/mcts_agent.py`、`fireplace/radical_agent.py`、`fireplace/codex_agent.py`、`fireplace/agent_factory.py`、`fireplace/agent_api.py`。
- **权重**：无 NN 权重；agent 为启发式/MCTS/规则/编码策略。
- **接 SoloStone 缺口**：Python 进程内可调用 agent；需把 Fireplace 局面映射到 SoloStone 公开观测、动作枚举对齐；自有规则与 SoloStone 差异需校准。
- **adapter 计划**：① 建隔离 venv 装仓库依赖；② 用 `agent_factory` 取默认 agent 跑通自有引擎对局；③ 观测/动作双向适配层；④ 规则抽样对照 SoloStone 后接入评测。
- **证据**：README 与文件树 1458 文件；AGPL-3.0-or-later；CI `build.yml`。commit SHA 未取到（API 403 + 克隆 SSL 失败）。

### 4.3 DanielZhuZhang/...Self-Play-RL（无 LICENSE）— blocked

- **类型**：酒馆战棋自博弈 PPO 研究原型；种子可复现 8 人对局引擎（酒馆/经济/等级/战斗），PPO 对自身冻结副本自博弈，无人类数据。
- **权重**：随仓 5 个 checkpoint——`checkpoints/ppo_latest.pt`、`checkpoints/best_9000/ppo_latest.pt`、`checkpoints/overnight1/ppo_latest.pt`、`checkpoints/run1/ppo_latest.pt`、`checkpoints/selfplay1/ppo_latest.pt`。
- **依赖**：基础依赖空；rl 可选 numpy≥1.24、torch≥2.1；gui 可选 pygame；report matplotlib。
- **阻塞原因**：BG 模式不匹配构筑对局；自研简化引擎（15.6 版本 29 卡池、部分卡牌效果子集）规则与 SoloStone 不一致；权重基于旧小卡池，跨引擎适配价值低；仓库无 LICENSE，仅离线研究。
- **证据**：README/METHOD.md/RUNNING.md；`pyproject.toml`；checkpoints 目录。

### 4.4 thes7412/hs-agent-arena（无 LICENSE）— blocked

- **类型**：标准模式多 AI agent 自动组牌/战法演化 + 轻量 NN 专精实验平台；M0 已完成，M1 核心引擎与共享契约在建。
- **权重**：无；agents 下为 antigravity/claude/codex 的 `policy.py` 与 `baseline/npc.py`，策略来自 LLM 提示/规则，无训练产物。
- **依赖**：Python 3.10.6 + 独立 `.venv`；pytest；HearthstoneJSON 同步脚本。
- **阻塞原因**：阶段过早（M0，模拟器核心 M1 TBD）；无权重；policy.py 绑定自有盘面；未提供到 SoloStone 的接口。
- **证据**：浅克隆 `.tmp/opensource-v74/thes7412-hs-agent-arena`，commit `43968be01d4e52dbced2df1fd251bd71767e127e`；README 里程碑 M0/M1。

### 4.5 Jianhua-Huang/hearthstone-simulator（AGPL-3.0）— blocked

- **类型**：传统炉石对战模拟器：Python 战斗内核、机制验证与本地 HTML 界面（实验范围）。
- **权重**：无；`data/cards` 下为 JSON 卡牌/机制数据；`AGENTS.md` 为工程说明。
- **阻塞原因**：自研简化战斗内核，规则覆盖与 SoloStone 不一致；未提供局面/动作对外接口；无决策策略产物。
- **证据**：README 描述；文件树 9945 文件，data/cards JSON；AGPL-3.0。

### 4.6 ZelKnow/Hearthbot（AGPL-3.0）— blocked

- **类型**：基于 NoneBot2 的炉石传说 QQ 聊天机器人（伴侣/查询类）。
- **阻塞原因**：不在对局引擎内推理；依赖 QQ 客户端/平台，离线环境无挂接点；无模拟器、无权重。
- **证据**：README 描述；AGPL-3.0。

### 4.7 yunwuneo/AI-Hearthstone（无 LICENSE）— blocked

- **类型**：智能炉石 AI 教练工具：实时监听游戏日志，经 OpenAI 大语言模型给玩家最优决策建议。
- **阻塞原因**：决策依赖外部 LLM 云服务与 API Key，离线不可用；无本地 agent/权重；为建议型伴侣而非对局策略。
- **证据**：README 描述；仓库无 LICENSE。

### 4.8 lihan3238/TavernCompass（AGPL-3.0）— blocked

- **类型**：酒馆罗盘：国服炉石酒馆战棋开源浮窗；致命提醒、战斗模拟、对手阵容、流派攻略，出牌 AI 用玩家真实对局训练；只读日志，攻略数据由去中心化节点共建。
- **阻塞原因**：BG 模式；浮窗/提醒工具而非引擎 agent；缺随仓权重与离线数据；依赖客户端日志与外部节点。
- **证据**：README 描述；AGPL-3.0。

### 4.9 hrabanazviking/RuneForgeAI-Runmal（Apache-2.0）— blocked（off-topic）

- **类型**：通用开源 AI 聊天应用：人设、设定集、活记忆，含 VRChat 与游戏伴侣实时语音；与炉石传说游戏规则无关（名称为 hearth/runal 双关）。
- **阻塞原因**：题材不相关，不含炉石规则/盘面/策略，不能作为炉石对局 AI。
- **证据**：README 描述；Apache-2.0。

### 4.10 megusto0/cinder-hs（GPL-3.0）— blocked

- **类型**：Windows 原生炉石酒馆战棋追踪器、浮窗与战斗模拟器。
- **阻塞原因**：BG 模式；overlay/tracker 性质；无可对接的对局策略接口；本轮未尝试 Rust 编译。
- **证据**：README 描述；GPL-3.0。

### 4.11 EvalAlan/HearthAI（MIT）— blocked

- **类型**：Linux 炉石伴侣：实时 AI 建议、盘面读取、卡组追踪、弹出浮窗、历史、环境卡组、组牌器、收藏与奖励。
- **阻塞原因**：伴侣浮窗工具，不自带可驱动对局的模拟器 agent；无引擎/权重；功能围绕客户端盘面读取与建议。
- **证据**：浅克隆 `.tmp/opensource-v74/EvalAlan-HearthAI`，commit `b1398ddbc5df252a87477eb82da79d9747b0b775`；LICENSE MIT；`hearthai` 模块结构。

### 4.12 Fansky123/Tavern（MIT）— blocked

- **类型**：酒馆手记：炉石酒馆战棋桌面助手，含实时悬浮窗、选牌建议、交手记录、复盘与可自建 AI 教练（WPF + Go）。
- **阻塞原因**：BG 模式；桌面 overlay；浮窗/建议/复盘性质，无可接入 SoloStone 的对局策略进程。
- **证据**：浅克隆 `.tmp/opensource-v74/Fansky123-Tavern`，commit `610cb62f77e90cc202ee87b583829efc5750187f`；LICENSE MIT。

## 5. 权重 / 工具链核查补充

- **随仓带权重的仅 1 个**：4.3 DanielZhuZhang（5 个 PPO `.pt`），但 BG + 简化引擎 + 旧卡池，不能直接上桌。
- **connectable 候选 4.1 / 4.2 均无 NN 权重**：前者靠引擎内策略对比，后者靠启发式/MCTS/规则 agent；适配后可作为规则/搜索类第三方对照，强度需实测。
- **工具链限制**：本机缺 C++/Java/Go 编译器后端与 Docker/WSL 分发；Rust 工具链就绪但子进程阻塞问题待复核。接入对应候选前先按 `docs/v74-env-upgrade.md` 第 3.2 节补齐。

## 6. 对局战绩记录

本轮**未接入任何第三方对手**：

- 第三方真实对局局数、胜率、95% 置信区间、耗时与错误数均为空/未填，未生成逐局 jsonl（不用占位/随机对手冒充第三方战绩）。
- 内部基线（random/greedy/score/mcts）属自对弈/内建策略对照，不计入本批第三方证据。

## 7. 限制与后续建议

1. **优先适配 4.1 SabberStone-Modern**：有预编译 exe、现代 .NET 工程、37.0.0 卡池快照，是本轮最接近可上桌的候选；适配层需处理引擎↔SoloStone 局面/动作映射与规则校准。
2. **4.2 TavernLab-HSsim** 可作为 Python 侧对照：agent 工厂接口清晰，但 Fireplace 规则覆盖与 SoloStone 的差异需抽样核对。
3. **BG 类候选（4.3/4.8/4.10/4.12）** 与构筑对局模式不匹配，即使编译跑通也只记第三方引擎内自对弈，不进 KAMIDAI Elo。
4. **云端 LLM 教练（4.7）与通用聊天（4.9）** 不纳入离线对照；如需 LLM 策略，须走本地可复现权重或明确合规的 API 路径。

## 8. 交付文件

| 文件 | 说明 |
| --- | --- |
| `training/v74/env/opensource-ai-v74.json` | 12 候选元数据：URL/commit/许可/语言/权重/依赖/桥接可行性/状态/阻塞原因/证据 |
| `docs/v74-more-open-source-ai.md` | 本文档 |
| `.tmp/opensource-v74/` | 隔离浅克隆（gitignored）：hs-agent-arena、HearthAI、Tavern |
