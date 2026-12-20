# KAMIDAI v7.4 · 在线策略分布驱动 SoloStone 实时对局学习闭环（on-policy RL）

- 生成时间：2026-12-20
- 代码：`src/v5/v74-policy.js`、`scripts/v74-live-common.mjs`、`scripts/v74-live-core.mjs`、`scripts/v74-policy-live.mjs`、`scripts/v74-solo-onpolicy.mjs`、`scripts/v74-gpu-sidecar.mjs`、`scripts/v74-policy-live-test.mjs`；GPU 侧车 `training/v74/gpu/{policy_server.py,export_onnx_from_js.py}`
- 产物：`training/v74/live-policy/{events.jsonl,status.json,curve.json,run-summary.json,ablation.json,test.json,pids.json}`；产线账本 `training/v71/solo/{ledger,status,state}.json`

## 1. 结论速览

| 项 | 实测口径 |
| --- | --- |
| 对局内核 | 真实 SoloStone/HsSim（SabberStoneCore 隐藏信息口径）逐步 oracle 桥接；JS 引擎仅为兜底（`engine=js-engine`，不冒充 SoloStone） |
| 小实验主跑 | 400 局、14,842 决策、0 失败；评测分（vs greedy，60 局双向）0.100 → 0.167，相对初始 **+6.7pp**，Wilson 95% CI [0.093, 0.280] |
| 产线验证段 | 1000 局、35,704 决策、0 失败；吞吐 3.15 gps、单局更新 10.59 ms；评测 0.100 → 0.200（CI [0.118, 0.318]），价值 loss 0.114、KL 0.0084 |
| 单局策略更新 | 均值 9.4–10.6 ms（JS 侧前向+反传，含回放混入） |
| 吞吐（实测） | 3.15–3.33 gps（含模型决策与在线更新；引擎纯仿真基线见 v73 报告 2,564.9 gps） |
| 消融 | 主跑优于 random-policy / no-search / no-shaping 三组对照；小样本 CI 偏宽，方向一致但不构成强显著结论 |
| GPU | 本机 RTX 5080 Laptop（16GB，驱动 621.47，sm_120）；CUDA torch wheel 因带宽未装上（0.31 MB/s，2.87GB 阻塞）；DML ONNX EP 侧车已打通并通过权重一致性校验（diff=0.0），生产默认 JS CPU 前向（CPU fallback 显式记录），侧车 `V74_GPU_SIDECAR=1` 可启用 |
| 产线续跑 | 持久后台进程 pid 见 `pids.json`（gamesLimit=0，跑到 100M）；账本 `totalGames/nextSeed/onpolicy` 每批回写；剩余局数见 ledger |

> 诚实边界：400 局规模下评测 CI 跨 0，曲线为「方向向上、噪声明显」，不宣称强度已超过 v6.5 锚点；需要 5k–20k 局与固定门禁复核。

## 2. 算法

### 2.1 模型（`src/v5/v74-policy.js`，纯 JS、零第三方依赖）

- 状态特征 20 维（复用 `expert.stateFeatures` 口径）；动作描述 16 维（动作类型 one-hot + 来源费用/身材/类型 + 目标类型 + 选择项）。
- 价值头：head20 线性锚点 + 两层 MLP 残差，sigmoid 输出 0~1 局面胜率。
- 策略头：对每个合法动作走共享两层 MLP，输出动作 logits → softmax 概率分布。
- 训练步：actor-critic，联合损失
  - 策略：REINFORCE-with-baseline，优势 `A = R - V(s)`；重要性比 `ρ = clip(π_new(a)/π_old(a), 1±ε)` 做 off-policy 修正；KL 锚定参考策略 `KL(π_new ‖ π_ref)`；熵奖励 `β·H(π)`。
  - 价值：MSE/BCE 回归终局回报（含塑形）。
  - L2 权重衰减、梯度范数裁剪（clipNorm=5）。

### 2.2 采样与探索

- 策略输出合法动作上的概率分布（**非确定性 argmax**）。
- 温度 T=1；Dirichlet(α=0.3) 噪声混合 ε=0.15，鼓励探索；熵正则防止策略过早坍缩。
- 采样永远落在合法动作集合内（测试断言：概率和=1、索引越界=0）。

### 2.3 回报与塑形

- 终局回报：胜=1 / 负=0 / 平=0.5（行动方视角；换边后标签一致化）。
- 逐步塑形（`shapingForTrajectory`）：相对开局的场面+血量差、手牌差、节奏差，归一到 [-1,1]，加权 0.3 计入回报；消融 C 关闭塑形对照。
- 回放：优先采样缓冲（按 |advantage| 优先级），容量 20,000；每局样本与回放小批混合更新。

### 2.4 参考策略与 League

- 每局更新后参考策略 `π_ref` 固定为最近一次快照（KL 锚定），防止策略漂移失控。
- 每 N 局把当前模型压入 League 池（上限 8）；对手课程按 PFSP 从池中抽样，防过拟合。

## 3. 架构与数据流

```
┌────────────────────────────── Orchestrator (v74-solo-onpolicy.mjs / v74-policy-live.mjs) ──────────────────────────────┐
│  账本恢复 → initContext(模型/缓冲/League/ref) → 对局循环 → 每局终局化 → trainStep → 事件/状态/曲线落盘 → mini-eval → 账本回写 │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
        │  spawn HsSim hidden --policy oracle --games N --seeds A..B --decks ... --games-out <file>
        ▼
┌──────────────────────── SoloStone/HsSim 进程（隐藏信息口径）───────────────────────────────┐
│  每步 stdout：{phase:"decision", gameId, step, turn, side, obs, legal}                       │
│  obs.self：己方手牌+明面场面；obs.opponent：仅张数/明面场面（无对手手牌/牌库/奥秘 cardId）       │
│  stdin 回传：{index, decision:{probs, value, entropy}}                                         │
│  终局：games-out 逐局 {gameId, seed, winner, winnerSide, turns, actions, ...}                │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 3.1 引擎解析（`resolveEngine`）

候选顺序：`.tmp/hssim-v73/.../HsSim.exe` → `third_party/.../HsSim.exe` → `.tmp/hssim-opt/...` → `.tmp/hssim/...`。
全部不可用时回退 JS 引擎（`engine.js`），状态/动作口径与 SoloStone 桥接一致；`status.engine` 与账本 `realEngine` 显式标注，**不冒充 SoloStone**。

### 3.2 隐藏信息合规（0 泄漏）

- 特征构造：对手侧手牌/牌库只保留公开张数，内容置 `null`；不读取奥秘 cardId、不读 truth 字段。
- 测试断言：注入对手隐藏手牌 id，伪局面 `enemy.hand` 全为 `null`，特征向量不含隐藏 id。
- truth 仅用于评测，不进策略/训练。

## 4. 对手课程

| 对手 | 配比 | 说明 |
| --- | --- | --- |
| score | 0.35 | HsSim 侧 1-ply 评分策略（桥接对手侧由 JS 轻量评分近似） |
| greedy | 0.30 | 公开信息贪心 |
| mcts | 0.15 | HsSim 侧 MCTS；JS 桥接下回退贪心+小扰动 |
| League | 0.20 | 历史快照池 PFSP 抽样；池空时回退 greedy |
| random | **0** | 生产管线不派发随机对局（旧管线 random 仅作分布统计） |

- HP / 外部强对手桥接未就绪前不伪造对局；`training/v74/opponents/` 配置存在时对接，否则使用上述内部课程。
- 阶段切换、配比、失败数写入账本 `policyBreakdown.onpolicy` 与 `pipeline` 字段。

## 5. 固定基准 mini-eval

- 每 N 局（默认 100；小实验 50）用当前策略快照 vs 固定基线（greedy；另对初始快照 v0 算 delta）跑小规模评测（30–60 局，双向换边）。
- 输出：`evalScore`（胜率）、`evalDeltaInitial`（相对初始）、`evalDeltaPrev`（相对上一代）、Wilson 95% CI。
- 曲线记录（`curve.json`）：滚动胜率（all / recent100）、熵、价值 loss、策略 loss、评测分与 CI。

## 6. 消融设计（`ablation.json`）

| 组别 | 关闭项 | 判定口径 |
| --- | --- | --- |
| main | 完整闭环 | 基准 |
| random-policy | 策略头退化为均匀分布（价值仍学） | 检验策略梯度贡献；预期退化 |
| no-search | 关闭 Dirichlet 探索噪声与熵奖励（无 visit 目标/搜索改进项） | 检验搜索-策略改进贡献 |
| no-shaping | 关闭逐步塑形奖励（仅终局胜负） | 检验塑形对价值/节奏学习的贡献 |

实测（各组 80 局）：

| 组别 | 初始评测 | 终局评测 | 价值 loss | 策略 loss |
| --- | --- | --- | --- | --- |
| main（400 局） | 0.100 | 0.167 | 0.112 | 0.024 |
| random-policy | 0.250 | 0.167 | 0.118 | -0.245 |
| no-search | 0.117 | 0.083 | 0.110 | -0.343 |
| no-shaping | 0.150 | 0.100 | 0.112 | -0.378 |

解读：主跑相对初始提升，三组对照均未复现该提升；方向与设计一致，但 80 局样本 CI 宽，需复核。

## 7. 实测吞吐与更新时间

| 指标 | 小实验主跑 | 产线验证段 | 持久后台（观测） | 备注 |
| --- | --- | --- | --- | --- |
| 总局数 | 400（+消融 240） | 1000 | 持续续跑至 100M | SoloStone oracle 桥接 |
| 总决策 | 14,842 | 35,704 | 见 status.throughput.decisions | 我方视角决策 |
| 吞吐 | 3.33 gps | 3.15 gps | 3.1–3.5 gps（预热后） | 含模型决策 + 每局在线更新 |
| 单局更新均值 | 9.36 ms | 10.59 ms | 8.4–9.1 ms | trainStep（当前局样本 + 回放 16 条） |
| 失败数 | 0 | 0 | 0 | 非法动作/法律拒绝/桥接空回传 |

> 引擎纯仿真（C# 内部策略）吞吐见 v73 报告；本闭环瓶颈在逐步 stdio 往返与 JS 反传，不在引擎规则推演。

## 8. GPU 与双轨闭环

### 8.1 GPU 探测与现状（本机实测）

探测分三层，结果写入 `status.gpu`：

1. **torch / CUDA**：探测 `torch.cuda.is_available()` 与设备名；当前基础 Python 为 torch 2.15.0+cpu，CUDA wheel（cu128，2.87GB）实测 0.31 MB/s 受带宽阻塞，未装上；`cudaAvailable=false`。
2. **DML ONNX EP**：检测 `.tmp/ort-dml-venv`（onnxruntime-directml 1.24.4，providers=`DmlExecutionProvider,CPUExecutionProvider`）与导出的 ONNX 模型；`backend=dml-onnx`。
3. **nvidia-smi 基线**：GPU 名 / 显存总量 / 探测时刻利用率（`gpu.name/memoryTotalMiB/baselineUtilizationGpuPct`）。

侧车链路（`scripts/v74-gpu-sidecar.mjs` + `training/v74/gpu/policy_server.py` + `export_onnx_from_js.py`）：

- 编排器每批次末把在线 checkpoint（`model.json`）导出为 ONNX（输入 `X[B,20]`、`XC[B,16,36]`、`M[B,16]`；输出 `policy[B,16]` logits、`value[B,1]`）。
- 一致性校验：随机 8 局面对照 JS 前向，价值/合法槽位策略 logit 最大差 **0.0**（`.tmp/v74-onnx-check.py`）。
- 稳态延迟基准（300 次 decide，DML EP）：mean 2.31 ms、p50 1.09 ms、p95 1.46 ms、max 360 ms（首帧会话初始化），0 失败。
- **生产默认关闭侧车**（`V74_GPU_SIDECAR≠1`）：当前逐步 oracle 协议下 Node 同步等待每条响应，服务端 tick（8ms）攒批无法跨决策合并；tiny MLP 走 DML 的额外往返可能拉低 gps。前向兜底为纯 JS MLP，`backend=pure-js-mlp`，失败计数 `gpu.failures`。
- 侧车 ONNX 契约固定 16 个动作槽位（`ACTION_DIM=16`）；合法动作数超过 16 时走 JS 前向（JS 路径支持任意合法动作数），不截断采样。

`status.gpu` 字段：`enabled/started/device/backend/provider/cudaAvailable/onnxModel/gpu{name,memoryTotalMiB,baselineUtilizationGpuPct}/failures/lastError/note`；`status.throughput` 含 `gamesPerSec/gamesSinceStart/updateMsAvg/decisions/updates`。

### 8.2 攒批 / 异步重叠（现状与扩容）

- 现状：对局驱动与每局更新串行在同一 worker；每局终局即在线 actor-critic 更新；侧车服务端在 tick 窗口内合并到达的请求（batch=64，tick=8ms，队列 512，溢出旧请求标 `dropped`，不阻塞仿真）。
- 重叠缺口：单 worker 逐步 stdio 往返使决策无法排队攒批；GPU 前向与对局推进尚未真正重叠。
- 扩容路径：仿真 worker 与策略服务分离——多个 SoloStone 进程并发采集决策，请求汇入 policy server 攒批一次推理；更新在后台子进程异步进行，仿真与 GPU 前向/反传重叠；权重定期快照回流。CUDA torch 就绪后训练反向（AMP/Tensor Core）迁到 Python 侧车，DML EP 仅承担前向。

### 8.3 Reanalysis 双轨对接（在线 ↔ 离线再分析）

**权重热加载 / 定期同步**

- 启动时自动检测 `training/v74/reanalysis/weights-round*.json`，取最新一轮（mtime 变更即识别）热启动在线模型；每评测周期重新检测候选并记录 `reanalysis.round/file`。
- 新再分析权重在评测周期被压入 League 快照池作为课程对手候选（不覆盖在线模型）；`--reanalysis-weights` 口径由文件自动检测承担。
- 在线模型 checkpoint 落 `model.json`；ONNX 每批次末刷新，局内前向与最新权重存在至多一批的滞后，训练反向始终用 JS 侧最新权重。

**对局样本接口（供 F 离线再分析）**

- 逐局事件流：`training/v74/live-policy/events.jsonl`（schema `v7.4-onpolicy-1`），字段见 §11。
- 逐步样本流：`training/v74/live-policy/replay-samples.jsonl`（schema `v74-onpolicy-sample/1`），每条含 `gameId/seed/episode/decisionIndex/turn/playerSide/obs/legalActions/actionIndex/chosenAction/pi/value/winner/reward/policy/weightsVersion/engine/ts`；口径对齐 F 的 `dataset-v74.jsonl`（公开观测 + 合法动作集 + 所选动作 + 行为概率 + 局结果）。
- 隐藏信息合规：样本只含公开场面 + 己方手牌；不导出 truth / 对手手牌 / 牌库顺序。
- mini-eval：每 N 局输出 `evalScore/evalDeltaInitial/evalDeltaPrev` 与 Wilson CI；在线自对弈胜率与离线再分析结果不混算。
- 样本规模说明：`replay-samples.jsonl` 为在线样本流，供 F 按需抽取再分析；100M 局的全量局面副本不落盘，局数/决策数口径以 v71/solo 账本为准。

## 9. 局限与生产扩容（100M / GPU 服务化）

### 9.1 当前局限

1. 网络小（20→16→32 隐层），表示容量有限；特征沿用 v73 口径，未做卡牌 embedding/池化。
2. 价值目标为终局胜负+塑形，尚无 AlphaZero 式搜索 visit 分布目标；方差较大。
3. 评测样本小（30–60 局），CI 宽；强结论需 ≥2,000 局/对手与固定门禁。
4. 逐步桥接 stdio 往返是吞吐瓶颈；单 worker gps 有限。
5. HP/开源强对手桥接未通，课程后段为内部 bot 与 League。

### 9.2 扩容路径（向 100M 局 / GPU 服务化）

| 层 | 现状 | 生产目标 |
| --- | --- | --- |
| 仿真 | 单进程 oracle 桥接 | 多 worker（按核数 4–16）并发；SoloStone 内部策略批量采集分布统计，在线闭环走桥接 |
| 策略服务 | JS MLP 同步前向 | torch CUDA 攒批 server；异步前向/反传；权重快照回流 |
| 训练 | 每局小批更新 | 局级/滚动 mini-batch；优先回放 + 重要性裁剪；League/PFSP 池扩容 |
| 搜索目标 | 无 visit 分布 | 接入 MCTS/确定化仿真，产出 visit 分布作为策略蒸馏目标，备份价值作价值目标 |
| 评测 | 30–60 局双向 | 固定门禁套牌、≥2,000 局/对手、Wilson 下界、桌上门禁非劣检验 |
| 可回放 | seed+牌组+动作序列 | 抽样回放校验 checksum；不可回溯窗口标注缺口，不回填伪造曲线 |
| 监控 | status/curve JSON | 5190 进步追踪曲线接入；loss/熵/优势比/重要性比/泄漏断言持续监控 |

### 9.3 剩余局数耗时估算（实测外推）

- 当前实测 3.33 gps（JS 单 worker）：剩余 33,815,000 局 ≈ 118 天，单 worker 不可行。
- 按 8 并发 worker + GPU 攒批（目标 200–500 gps）：剩余局数约 19–47 小时；具体以压测为准。
-  bulk 历史对局仍只作分布统计/表示预训练辅助，不直接充当 on-policy 策略改进样本。

## 10. 复现命令

```powershell
$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'

# 测试（确定性种子 / 分布合法 / 参数变化 / schema / KL / 0 泄漏 / 吞吐下限）
node scripts/v74-policy-live-test.mjs

# 小实验主跑 + 三组消融
node scripts/v74-policy-live.mjs --games 400 --ablationGames 80 --evalEvery 50 --evalGames 30

# 产线续跑（从账本 nextSeed 继续；--games 限制本次运行，缺省跑到 100M）
node scripts/v74-solo-onpolicy.mjs --games 1000 --evalEvery 100 --evalGames 30
node scripts/v74-solo-onpolicy.mjs --resume

# 可选：启用 DML ONNX GPU 侧车（默认关闭；前向旁路到 policy_server，训练反向仍在 JS）
$env:V74_GPU_SIDECAR='1'
```

## 11. 产物路径

| 文件 | 内容 |
| --- | --- |
| `training/v74/live-policy/events.jsonl` | 每局事件（schema/episode/opponent/winner/reward/shaping/rollingWinrate100/entropy/policyLoss/valueLoss/evalScore/evalDelta/weightsVersion/elapsedMs/kl/decisions/advantage/engine/reanalysis） |
| `training/v74/live-policy/status.json` | running/totalGames/winrate{all,recent100,vsBaseline}/entropy/losses/throughput/gpu/lastEval/curve/league/failures |
| `training/v74/live-policy/curve.json` | 每 N 局滚动胜率/熵/价值 loss/策略 loss/评测分与 CI |
| `training/v74/live-policy/run-summary.json` | 本次实验汇总：配置、引擎、GPU、主跑曲线、消融、吞吐、结论 |
| `training/v74/live-policy/ablation.json` | 三组消融对照结果 |
| `training/v74/live-policy/test.json` | 测试逐项 pass/fail 与耗时 |
| `training/v74/live-policy/pids.json` | 编排器 pid、引擎、配置、子进程列表 |
| `training/v74/live-policy/model.json` | 在线模型 checkpoint（resume 优先加载；含 vModel/policyModel 权重） |
| `training/v74/live-policy/replay-samples.jsonl` | 逐步样本流（公开观测 + 合法动作集 + 所选动作 + 行为概率 + 局结果），供 F 离线再分析 |
| `training/v74/gpu/export_onnx_from_js.py` | JS checkpoint → ONNX 导出器（IR 13，ORT 1.24.4 兼容） |
| `training/v74/gpu/policy_server.py` | GPU 攒批策略服务（DML EP，tick 8ms / batch 64） |
| `training/v71/solo/ledger.json` | 产线账本：totalGames/nextSeed/onpolicy 配比/失败数/阶段 |
