# v7.4 强对手接入报告（SoloStone / HsBench 对手池）

> 范围：在 `third_party/SoloStone/sim/HsBench/` 接入可训练强对手并跑真实 smoke 对局；
> 往届比赛 bot 老工程盘点与 blocked 原因逐条记录。AGPL 第三方源码/权重仍只在
> `.tmp/` 与 gitignored `third_party/external-ai/`，不进入发布产物。

## 1. 本轮接入的新对手（≥2 个，均可入训练对手池）

| 对手名 | 来源 + commit | 环境补齐方式 | 适配方式 | 实测局数 | 结果 | 能否训练 | blocked 原因 |
|---|---|---|---|---|---|---|---|
| `uct-strong` | 独立实现（公开 UCB1 + MCTS 两层展开 + 贪心 rollout + 终局判定），非移植；commit `local` | .NET 10 SoloStone SabberStoneCore，HsBench 直接编译 | `BenchPolicies.cs::UctStrongPolicy`；注册于 `BenchRunner.MakePolicy`；参数 playouts=32、depth=10、UCB1 c=1.414 | vs greedy **256**（双向换边）；vs lookahead **128**（双向换边） | vs greedy 220W-36L，胜率 **85.94%**，均 20.61 回合，17.41 ms/决策；vs lookahead 39W-89L（30.47%），26.27 回合，17.24 ms/决策；**0 失败 / 0 非法 / 0 超时** | 是（HsBench 调度，无独立权重） | 无；弱点：节点不复用跨局面，估值为公开信息启发式，未做隐藏信息求解 |
| `lookahead` | 独立实现（公开 2-ply minimax + 对手贪心最优回复 + 叶子盘面评分 + 斩杀直选），非移植；commit `local` | .NET 10 SoloStone SabberStoneCore，HsBench 直接编译 | `BenchPolicies.cs::LookaheadPolicy`；注册于 `BenchRunner.MakePolicy`；深度 2、对手回复 greedy | vs greedy **256**（双向换边）；vs uct-strong **128**（双向换边） | vs greedy 221W-35L，胜率 **86.33%**，均 18.1 回合，2.98 ms/决策；vs uct-strong 89W-39L（**69.53%**）；**0 失败 / 0 非法 / 0 超时** | 是（HsBench 调度，无独立权重） | 无；弱点：对手回复固定贪心，深度仅 2，无剪枝/无后验确定化 |

### 1.1 对局原始产物

- `.tmp/v74-smoke-uct-greedy.json`（uct-strong vs greedy）
- `.tmp/v74-smoke-lookahead-greedy.json`（lookahead vs greedy）
- `.tmp/v74-smoke-uct-lookahead.json`（双向换边）
- 对手池清单：`training/v74/opponents/registry.json`
- 单对手配置：`training/v74/opponents/uct-strong.json`、`lookahead.json`、`blocked-ports.json`
- 注册表生成脚本：`training/v74/opponents/register.py`

### 1.2 合规与口径

- 只读取公开观测 + 己方手牌；rollout/前瞻双方均用公开信息启发式。
- 不枚举对手手牌、牌库内容、对手奥秘 cardId；不做后验确定化。
- 失败计数：本轮所有 smoke `failures=0`、`illegalActions=0`、`timeouts=0`；决策耗时为 HsBench 内测量。
- 排序结论（本轮样本）：`lookahead` > `uct-strong`（互战胜率 69.53%）；两者对 greedy 都在 86% 左右。样本量有限，不作为 T0/T2 评级依据。

## 2. 往届比赛 bot / 老工程盘点（未接入，blocked 原因逐条）

| 仓库 | commit | 技术栈 | 环境/适配缺口 | smoke 局数 | 结果 | 能否训练 | blocked 原因 |
|---|---|---|---|---|---|---|---|
| `adockhorn-HearthstoneAICompetition` | `c73d7a732279f78e1c22ce87fd1ec7e79c2f1c41` | legacy SabberStoneCore 分叉 + .NET Framework 工程（`.sln`/`packages.config`） | 2020 老 core 分叉，与 SoloStone .NET 10 API 不兼容；无 .NET 10 target | 0 | blocked | 否 | 老 core 分叉 + Framework，HsBench 无法直接加载；移植需先写引擎适配层，本轮时间盒内未做 |
| `arhow-SabberStoneCoreAi` | `0e0979086a90451840e4e196970064ecdf2854b9` | C# Agent/Nodes/Score/POGame，配套老 SabberStone 版本 | 策略节点/评分器耦合老 core 接口；无 .NET 10 工程 | 0 | blocked | 否 | 老版本实体/任务 API 与 SoloStone 不一致，需适配层 |
| `hwulfmeyer-HearthstoneAICompetition2018` | `502c86b226b41079325a1a73c134ef552107340a` | 2018 竞赛 SabberStoneCoreAi/Kettle 客户端，legacy 工程 | 老 core 分叉 + 客户端协议依赖；卡池/规则版本差距大 | 0 | blocked | 否 | 2018 legacy 工程，API 与卡池均不匹配；无 .NET 10 target |
| `peter1591-hearthstone-ai` | `c868b2a532c23ec4ff77b4f88f2ae37208416e8a` | C# agents（MCTSAgent/UCTHunter/FaceHunter）+ C++ 自研引擎（tiny-dnn） | AI 接口绑定其 C++ 引擎，不是 SoloStone 实体模型；C++ 引擎为 2018 版卡池 | 0 | blocked | 否 | 引擎绑定不兼容；策略思路已由 `uct-strong` 独立实现覆盖 |

### 2.1 源码不可得的公开算法参考

| 名称 | 状态 | 训练可用性 | blocked 原因 |
|---|---|---|---|
| SebastianMiller Dynamic Lookahead | 本地未取得原仓库源码；`lookahead` 为基于公开 2-ply minimax 思路的独立实现，**非原仓库复刻** | 是 | 原仓库源码不可得，无法逐行保真移植 |
| BotPredatorMCTS | 源码未取得；MCTS 思路由 `uct-strong` 独立实现 | 是 | 原仓库源码不可得 |
| UCTHunter（peter1591 同名 C# 类） | 存在于该仓库但绑定其引擎；未直接接入；UCT 口径由 `uct-strong` 覆盖 | 否 | 引擎绑定不兼容 |

### 2.2 内置基线（HsBench 既有）

`random`（均匀随机）、`greedy`（单次贪心盘面评分）、`score`（加权盘面评分）、`mcts`（浅层 MCTS）。
本轮未重跑这些基线；对比口径见各 smoke JSON 的对手字段。

## 3. 后续接入建议

1. 若要移植老 bot：先写 SoloStone ↔ 老 core 的实体/任务适配层（卡牌、场面、任务、奥秘、战吼/死亡反击触发），再单测 40 局零非法/零超时，最后进对手池。
2. 训练对手池可按强度分层：`random/greedy` → `score/mcts` → `lookahead/uct-strong`；新强对手需在 ≥200 局双向换边样本上给出 Wilson CI 后再定 T 级。
3. 强对手目前无独立权重；需要可训练强对手时，可把 `lookahead` 作为 rollout 策略、`uct-strong` 作为采样对手接入自对弈循环。

## 4. HP（HearthPilot 桥接）对手状态

> 口径：HP 侧为本地 checkpoint 经桥接接入，编码器定级 **B（未达 A/S）**；下列数字均为桥接实验结果，不代表满血 HP 强度。

| 项 | 状态 / 数值 |
|---|---|
| checkpoint | `hearthpilot-r12-eotv3-18k.pt`（主用；另存 r12a-mild、v6-baseline，AGPL 隔离在 `.tmp/hp-checkpoints/`） |
| 编码器保真 | 参考行重放一致率 74.58%（118 步）/ 66.33%（300 步）；我方编码器与参考行夹具逐字段 diff 未实现；详见 `docs/v74-hp-fidelity-sa.md` |
| B+ 口径大批次 | 57 套镜像 / 22,800 局，KAMIDAI 65.23%（CI [64.61%, 65.84%]）；先手 67.44% / 后手 63.02%；HP 决策占比 49.01%；fallback/超时/非法/崩溃 0 |
| 达标情况 | 未达整体 ≥75–80%、CI 下界 >70%；6 套 CI 下界 ≤50%；套牌胜率区间 40.75%–85.75% |
| 旧 B- 批次 | 92.54%（2280 局）为置零编码器口径，信息受损抬高胜率，不能作为 HP 强度结论；详见 `docs/v74-hp-winrate-analysis.md` |
| 证据 JSON | `training/v74/hp/summary-57x200.json`、`fidelity-sa.json`、`fidelity-sa-300.json`、`winrate-audit.json` |
