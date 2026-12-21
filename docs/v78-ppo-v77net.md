# v7.8 第⑥项 · PPO 换道：V77Net(11.1M) 接管 SoloStone 在线对局

> 状态：**已接入并跑完整对局**。停止在 16 维同构小网闭环空转，改为让现有 V77Net 权重经常驻侧车
> 服务上桌打完整局；在线轨迹落盘为可训练格式，并完成一轮「对局结果回报」微调可行性验证。
> 本轮**未改写任何 V77 权重**，未碰 `expert-weights.js`，未 bump/push，未停 100M/fast/v3 GPU 训练。

## 1. 背景与换道原因

- 上一阶段 16 维同构小网 PPO r9–r12 全 reject（score 胜率 0.3104 / 0.3208 / 0.3271 / 0.3187，
  配对 CI 全负），`acceptedRef=null`。
- V77Net（11.1M card-token Transformer，8405 词表，64 槽动作头）权重**无法直载**小网：
  层名/形状/动作空间均无匹配；跨架构蒸馏缺「JS 局面→V77 token 编码」「64 槽动作→合法动作对齐」两层映射。
- 本次选择**最短可行路径**：复用 v77 既有编码/模型/批次工具（只读），由常驻 Python 侧车完成 token 编码与
  前向，JS 宿主只负责公开观测组装、合法动作枚举、`applyAction` 与完整对局推进。编码层留在 Python，
  因此**不需要另写 JS→token 编码器**。

## 2. 接入方式

### 2.1 链路

```
JS 宿主 (scripts/v78-v77net-eval.mjs)
  ├─ createBattle / enumerateActions / applyAction（src/v5/engine.js，完整对局）
  ├─ 逐决策组装公开观测 self/foe（foe 仅张数 + 明面场面，无手牌内容）
  ├─ stdin JSONL → v77_sidecar.py（常驻子进程，CPU，torch 2 线程）
  │     ├─ 复用 training/v77/encoding.py encode_row / load_vocab（只读）
  │     ├─ 复用 training/v77/dataset.py make_batch（只读）
  │     └─ V77Net 前向 → 掩码 argmax → actionIndex / value / top-k
  └─ 宿主按 actionIndex 取合法动作 applyAction，打完一整局；轨迹逐条落盘 jsonl
```

### 2.2 架构兼容层（关键，不改共享文件）

既有 checkpoint（`weights-v77-full-best.pt`，epoch 3，13 职业，V=8405）按 **HEAD 架构**训练：
全局 16 维、动作类型 9 槽。工作区 `model_v77.py`/`encoding.py` 正由另一重建 agent 加宽到
全局 20 维、动作类型 10 槽，strict 加载会在 `state_cls`（80→84 输入）与 `type_emb`（11→12 行）
尺寸不符。

`training/v78-ppo/v77_sidecar.py` 在**不改动共享文件**的前提下做兼容：
1. 词表 `actionTypes` 回退到 HEAD 9 槽，使 `type_emb` 行数匹配；
2. 实例化模型后把 `state_cls` 重建到 checkpoint 输入宽（16 + 2×32），按形状复制权重；
3. 前向前把全局标量切片回 16 维（工作区新增的武器攻/耐尾段丢弃）；
4. 用 `load_compatible` 核对：**skipped=[]、missing=[]**，其余层全部形状一致复制。

### 2.3 产物清单（仅新文件）

| 文件 | 作用 |
| --- | --- |
| `scripts/v78-v77net-eval.mjs` | 侧车 harness：完整对局、双向换边、Wilson + 配对 bootstrap CI + 符号检验、轨迹落盘、失败/桥接错误/耗时统计、隐藏信息审计 |
| `training/v78-ppo/v77_sidecar.py` | 常驻 V77Net 侧车（兼容层 + 协议），只读复用 v77 编码/模型/批次 |
| `training/v78-ppo/finetune_check.py` | 读落盘 jsonl → `encode_row` 重编码 → 加载 V77Net → 一轮策略 CE + 价值 BCE 可行性验证 + 一致性核对 |
| `training/v78-ppo/trajectories.jsonl` | 在线轨迹（公开 obs、合法动作、选中动作下标、侧车 value、对局结果） |
| `training/v78-ppo/result-v77-full-best.json` | 对局评测结果（胜率/CI/符号检验/耗时/审计） |
| `training/v78-ppo/finetune-check.json` | 微调可行性指标（train/val CE/top1/value logloss/一致性） |
| `training/v78-ppo/summary.json` | 最新结果索引 |
| `docs/v78-ppo-v77net.md` | 本报告 |

## 3. 真实对局评测

- 权重：`training/v77/weights-v77-full-best.pt`（CPU，2 线程；未改权重）。
- 牌组：评测池前 16 套，每套 3 局，**双向换边**（g1 网络执 player、g2 网络执 enemy）；
  种子基准 781101，2 并发。
- 对手：`score` / `greedy` / `uct-strong`（deep preset，2 worlds / width 8 / depth 2 / budgetMs 90）。
- 每对手 **96 局**（落在 100–300 局区间内）；完整对局，非单步 sanity。

| 对手 | 局数 | 胜 | 负 | 平 | 失败 | 桥接错误 | 胜率 | Wilson 95% | 配对 bootstrap 95%（均值差, CI） | 符号检验 p |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |
| score | 96 | 40 | 56 | 0 | 0 | 0 | 0.4167 | [0.3231, 0.5166] | -0.1667, [-0.375, 0.0208] | 0.1025 |
| greedy | 96 | 41 | 55 | 0 | 0 | 0 | 0.4271 | [0.3328, 0.5270] | -0.1458, [-0.3542, 0.0625] | 0.1530 |
| uct-strong | 96 | 50 | 46 | 0 | 0 | 0 | 0.5208 | [0.4220, 0.6180] | +0.0417, [-0.1458, 0.2292] | 0.6831 |

### 3.1 判读（如实报告）

- **score / greedy 点估低于 0.5**，但 Wilson 区间与配对 CI 均**跨过 0.5 / 0**，样本量下既不能判定
  显著胜、也不能判定显著负；符号检验 p 不显著。
- **uct-strong 点估 0.5208**，Wilson 下界 0.422、配对 CI 跨 0，同样**不构成显著优势**。
- 与 open-eval 1024 局基线（subject 14m-v3best：greedy 0.4551 / score 0.4297 / uct-strong 0.3301）
  口径不同、样本量不同，仅作量级参照：V77Net 对 score/greedy 与基线接近，对 uct-strong 高于该基线。
- 每对手引擎动作数（含对手决策）5263 / 5686 / 5297；网络决策（落盘轨迹）合计 **8338**。
- 墙钟 2012.2s（约 33.5 min）；侧车平均决策 470.25ms、最大 3822ms（含 JS 枚举、对手搜索与 CPU
  线程调度；纯前向微基准 23ms/决策 @2 线程）。0 失败、0 桥接错误。

## 4. 训练信号落盘与微调可行性

### 4.1 落盘格式（`trajectories.jsonl`，8338 条，16.23MB）

每条记录字段（与 `encode_row` 入参对齐）：

```json
{
  "gameId": "score-781101-player", "opponent": "score", "side": "player",
  "turn": 1, "ourClass": "druid", "oppClass": "druid",
  "obs": { "self": { ...己方手牌/场面/已打出... },
           "opponent": { ...对手公开场面/张数... } },
  "actions": [{ "type": "PLAY_CARD", "sourceId": "...", "targetId": null }],
  "actionIndex": 0, "value": 0.7155, "bridgeError": null, "outcome": 1
}
```

- `outcome`：actor 视角 1 胜 / 0 负 / 0.5 平（本轮无平局：4375 胜 / 3963 负，按决策计）。
- 可由 Python 侧重新 `encode_row` 喂给 V77Net，无需依赖 JS 端 token 化。

### 4.2 一轮「对局结果回报」微调验证（CPU，lr 2e-4，batch 64，1 epoch）

| 集合 | 样本 | 策略 CE | top1 | 价值 logloss | 一致性 |
| --- | ---: | ---: | ---: | ---: | ---: |
| train | 6534 | 0.2061 | 0.9519 | 0.1928 | 0.9519 |
| val | 1804 | 0.2429 | 0.9424 | 0.1681 | 0.9424 |

- 策略 CE（合法动作掩码上的交叉熵）+ 价值 BCE（对局结果回报）**前向/反向链路打通**，梯度可回灌 V77Net。
- **一致性 0.9424**：val 上模型掩码 argmax 与记录动作一致率 94.24%，说明 JS 局面→编码→合法动作对齐
  闭环成立；约 5.8% 偏差来自动作截断到 64 槽、类型 OOV、额外动作槽位等。
- 兼容加载 skipped=[]、missing=[]；**未写回权重**（`weightsWritten:false`）。

## 5. 隐藏信息合规（0 泄漏）

- 独立审计：8338 条记录，`opponent.hand` 出现 **0** 次；`truth` 字段 **0** 条；schema 缺失 **0** 条。
- 对手侧仅含：`heroClass/hp/armor/mana/baseMana/handCount/deckCount/secretCount/secretsFired/
  wAtk/wDur/board`，无手牌内容、无牌库、无奥秘身份。
- 侧车不读取任何 truth；训练编码路径 `encoding.audit_row` 的禁用字段不进入张量。

## 6. 结论与下一步训练路径

**结论**：V77Net 已能经侧车服务接管 SoloStone 在线完整对局，链路合规、可回灌；当前 best 权重对
score/greedy 接近五成、对 uct-strong 略优，但在 96 局样本下**均未达到显著领先**，不能用小网结果冒充。

**下一步（按优先级）**：

1. **扩样到 ≥1024/对手**：当前 96 局 CI 偏宽；CPU 2 线程下先补 score/greedy 到 300+，再视 GPU 余量
   扩到 1024。侧车已支持 `--decks/--games-per-deck/--opponents/--workers`。
2. **对齐 v77 重建架构**：等另一 agent 完成 `model_v77.py`/`encoding.py` 加宽后，用新架构重训或
   warm-start 现有 best，消除 16→20 维全局、9→10 动作类型的兼容切片；届时去掉兼容层。
3. **在线 RL 回灌**：以落盘轨迹为初始示范池，跑策略 CE + 价值回报的 BC/微调，再叠 PPO/自对弈；
   价值头用完整对局结果（可加入中期局面/胜负差塑形），按 gid 防同局泄漏划分。
4. **弱项牌组针对性**：本轮 score/greedy 下 quest-warlock / egg-warrior / tony-druid / pro_002 / pro_006
   胜率为 0，hunter 多套与 starter-demonhunter 表现较好；课程优先补齐颓势职业与体系。
5. **口径校验**：V77 权重训练于 HsSim hidden greedy 观测，JS 引擎规则/卡效存在残余口径差；
   上线前需抽卡核对关键衍生物/战吼/奥秘编码，降低分布偏移。

## 7. 约束遵守记录

- 仅新建 `training/v78-ppo/`、`scripts/v78-*`、本报告；未修改 `training/v77/model_v77.py`、`encoding.py`、
  `train_v77.py`、`tests`、`dataset.py`（只读复用）。
- 未触碰 `expert-weights.js`；未 bump 版本、未 git push；未停止 100M/fast/v3 GPU 训练与 monitor 5190。
- 侧车推理走 CPU（torch 2 线程），未抢占 GPU。

---

## 8. 真 RL：on-policy rollout + PPO + 课程接通 + 前后复评（v7.8 第①项）

> 停止堆 BC。本轮用当前 V77Net（`weights-v78-full-best.pt`，新架构 strict 可加载，
> 13 职业，V=8405，11,116,836 参数）在 SoloStone 完整对局上做 **on-policy 采集**，
> 落盘 old-logp / value / entropy / 回报，再跑 **PPO clip** 更新策略头 + 价值头，
> candidate 写入新目录，**未覆盖**源权重与 `expert-weights.js`；未 bump/build/push。

### 8.1 on-policy rollout 规模与合规

- 编排：`scripts/v78-rl-rollout.mjs`；常驻侧车 `training/v78-ppo/rl_sidecar.py`（CUDA，
  vram-frac 0.25）；只读复用 v77 `encoding.py / dataset.py / model_v77.py`。
- 对手：`score` / `greedy` / `uct-strong`，**每对手 1000 局 × 双向换边**（g1 执 player、
  g2 执 enemy），种子基准 781201，4 workers。
- 轨迹：`training/v78-ppo/rl-trajectories.jsonl`，**6000 episodes / 179,518 条决策**。
- 审计（`result-v78-rl-rollout-v78-full-best.json`）：
  - `opponent.hand` 手牌泄漏 **0**；`truth` **0**；
  - old-logp 缺失 **0**，覆盖率 **100%**；
  - 失败 **0**、桥接错误 **0**；old-logp 均值 −0.183、熵均值 0.183、价值均值 0.413。
- 每条决策落盘：obs 原始字段（self/opponent 公开场面）、legalActions、selected actionIndex、
  old-logp、value、entropy、shaping（场面领先，仅记录）、terminalReward/base/bonus/result、
  episodeId/seed/side/outcome。

**采样口径胜率（温度 1.0 探索，非 argmax；确定性复评见 8.4）**：

| 对手 | episodes | 胜 | 负 | 平 | 采样胜率 | Wilson 95% |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| score | 2000 | 641 | 1358 | 1 | 0.3207 | [0.3007, 0.3415] |
| greedy | 2000 | 842 | 1157 | 1 | 0.4213 | [0.3998, 0.4430] |
| uct-strong | 2000 | 655 | 1345 | 0 | 0.3275 | [0.3073, 0.3484] |

> 采样探索口径下点估偏低属正常（温度 1.0 会打出次优动作）；强弱判读以 8.4 确定性 argmax 为准。

### 8.2 课程接通（真实接入，非冒烟）

复用 `training/v78-open/curriculum_controller.mjs`（`loadCurriculum` / `CurriculumController`）
与 `training/v77/open-eval/curriculum-rl.json`，阶段 **C-后期**：

- **对手过采样倍数**：uct-strong ×1.6 / score ×1.4 / greedy ×1.3。
- **结果奖励**：胜 +1.0 / 平 0 / 负 −1.0；困难对手胜利追加难度加成（只作用于胜利，不放大惩罚）：
  uct-strong +0.25 / score +0.15 / greedy +0.10。
- **BC 模仿配置**：bcWeight 0.3、maxTrajectoryRatio 0.25；轨迹仅含公开观测。
- 落盘快照 `training/v78-open/consumed-config.json`：episodeCount **6000**，
  opponentCounts {score:2000, greedy:2000, uct-strong:2000}，
  rewardStats {wins:2138, draws:2, losses:3860, bonusTotal:344.10}
  （641×.15 + 842×.10 + 655×.25 = 344.10，与加成表一致）。
- 每批对手/奖励统计进入 `episode-log.jsonl`；`result-v78-rl-rollout-*.json` 的 `curriculum` 段
  记录 externalWeights / opponentCounts / rewardStats / bcConfig。

### 8.3 PPO 训练（`training/v78-ppo/ppo_v77net.py`）

- 超参：γ=0.99、λ=0.95、clip=0.2、lr=3e-5、epochs=4、batch=128、ent_coef=0.01、
  value_coef=0.5、bc_coef=0.3；Adam weight decay 1e-4、grad clip 1.0。
- 按 episodeId 分组 GAE；价值头继续回归终局胜负标签（源权重口径），GAE 仅用于优势；
  按 episodeId crc32 哈希切 train/val，防同局泄漏：**train 142,135 / val 37,383**。
- 编码跳过 0；candidate 存 `training/v78-ppo/candidate-rl/candidate.pt`（附 `decks`/sourceWeights/
  rollout/history），`ppo-summary.json` 记录完整配置与逐轮指标。

| epoch | trainLoss | ppo | value | entropy | approxKL | val CE | val top1 | val valueLogloss |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.8822 | 0.6153 | 0.4138 | 0.2050 | 0.0248 | 0.2082 | 0.8968 | 0.4041 |
| 2 | 0.8569 | 0.6112 | 0.3678 | 0.2252 | 0.0317 | 0.2107 | 0.8969 | 0.3932 |
| 3 | 0.8380 | 0.6034 | 0.3439 | 0.2384 | 0.0348 | 0.2172 | 0.8949 | 0.4008 |
| 4 | 0.8242 | 0.5988 | 0.3227 | 0.2532 | 0.0401 | 0.2235 | 0.8941 | 0.4014 |

- 训练价值损失单调下降；val valueLogloss 基本持平（0.4041→0.4014），val 策略 top1 略降
  （0.8968→0.8941），approxKL 0.025→0.040，clip 约束未被破坏；熵随探索上升。
- 注：单轮 on-policy 数据、4 epoch 内策略已开始偏离旧示范，BC 项（0.3）用于抑制漂移。

### 8.4 前后同口径复评（确定性 argmax，96 局/对手，种子基准 782201）

- 评测 harness：`scripts/v78-rl-eval.mjs`；同一 16 套牌组 × 每套 3 局 × 双向换边；
  确定性 argmax（`sample:false`）；Wilson 95% + 配对 bootstrap 95% + 符号检验。
- 基线：源 `weights-v78-full-best.pt`（`result-v78-rl-eval-before-v78-best.json`）；
  候选：`candidate-rl/candidate.pt`（`result-v78-rl-eval-candidate-rl.json`）；
  对比汇总：`result-v78-rl-before-after.json`（两比例 Wald 95% CI）。

| 对手 | 前 胜率 [Wilson] | 后 胜率 [Wilson] | 前后差 (后−前) | 差 Wald 95% CI | 显著? |
| --- | --- | ---: | --- | --- |
| score | 0.4063 [0.3135, 0.5063] | 0.3750 [0.2847, 0.4749] | −0.0313 | [−0.1693, 0.1067] | 否 |
| greedy | 0.4479 [0.3524, 0.5475] | 0.4688 [0.3721, 0.5678] | +0.0209 | [−0.1200, 0.1618] | 否 |
| uct-strong | 0.3750 [0.2847, 0.4749] | 0.3646 [0.2752, 0.4643] | −0.0104 | [−0.1470, 0.1262] | 否 |

- 前后各 96 局，**0 失败 / 0 桥接错误 / 0 手牌泄漏**；前后决策数 8394 / 8399。
- 点估混合（greedy +2.09pp，score −3.13pp，uct −1.04pp），所有差 CI 跨 0，
  **未检出统计显著的提升或退化**；各对手 Wilson 区间仍跨 0.5，样本量下不能判定显著领先。
- 与上一轮 96 局旧口径（score 0.4167 / greedy 0.4271 / uct 0.5208）存在种子/牌组切片差异，
  仅作量级参照；本轮前后为同 harness、同种子基准直比。

### 8.5 诚实结论与下一步

- **结论**：真 RL 链路已端到端打通——on-policy 采集 179,518 决策、old-logp 100% 覆盖、
  0 泄漏；PPO clip + 价值回归 + BC 抑制回灌 V77Net；课程过采样/奖励/BC 权重真实接入并落盘。
  但**单轮 on-policy PPO 在 96 局/对手口径下未带来可检出的胜率变化**，指标混合，不能宣称变强。
- 残余口径差：V77 权重训练于 HsSim hidden greedy 观测，JS 引擎规则/卡效存在分布偏移；
  动作截断到 64 槽时 `encode_row` 重置 act_idx=0，old-logp 与重编码新 logp 有轻微偏差。
- 下一步（按优先级）：
  1. **多轮 on-policy 迭代**：每轮用最新 candidate 重新 rollout 再 PPO，KL 上限早停，
     避免单轮数据上过拟合；
  2. **扩样**：评测补到 ≥300/对手（时间允许 ≥1024），收窄 Wilson 与差 CI；
  3. **价值回报对齐**：价值头改用 GAE 回报目标（当前仍终局胜负标签），叠加中期场面/血量塑形；
  4. **课程校准**：根据弱项对局反馈复核过采样倍数与难度加成；接入自对弈比例（阶段 C-后期 0.5）；
  5. 抽卡核对关键衍生物/战吼/奥秘编码，降低引擎分布偏移。

### 8.6 本轮新增/改动文件（仅 v78 范围）

| 文件 | 作用 |
| --- | --- |
| `scripts/v78-rl-rollout.mjs` | on-policy rollout 编排、课程奖励塑形、old-logp 断言、0 泄漏审计 |
| `scripts/v78-rl-eval.mjs` | 确定性 argmax 复评，Wilson + 配对 bootstrap + 符号检验 |
| `training/v78-ppo/rl_sidecar.py` | 常驻 RL 侧车（采样/argmax，返回 old-logp/value/entropy/top） |
| `training/v78-ppo/ppo_v77net.py` | GAE + PPO clip + 价值 BCE + 熵正则 + BC，candidate 落新目录 |
| `training/v78-ppo/aggregate_rollout.py` | 从完整 jsonl 重建 rollout 结果 JSON（崩溃后离线聚合） |
| `training/v78-ppo/compare_before_after.py` | 前后同口径对比与两比例 Wald CI |
| `training/v78-ppo/rl-trajectories.jsonl` | on-policy 轨迹（6000 episodes / 179,518 决策） |
| `training/v78-ppo/candidate-rl/` | `candidate.pt` + `ppo-summary.json`（未覆盖源权重） |
| `training/v78-ppo/result-v78-rl-rollout-*.json` / `result-v78-rl-eval-*.json` / `result-v78-rl-before-after.json` | 采集/复评/对比结果 |

> 过程中修复两处 harness 缺陷：rollout/eval 收尾 `Math.max(...大数组)` 栈溢出（改为 reduce）；
> eval 结果对象引用循环内 `N` 导致 ReferenceError（改为 `decks.length`）。修复均在 v78 新文件内。

---

## 9. 第二轮真 RL：价值目标对齐 λ-return + 续跑 rollout + 300 局复评（v7.8 第①项·R2）

> 本轮只做第二轮：价值目标从「终局 0/1」对齐到 λ-return；从 R1 candidate 续跑一轮 on-policy
> rollout；PPO 落 `candidate-rl2/`；300 局/对手 argmax 复评。未覆盖源权重，未碰 `expert-weights.js`，
> 未 bump/build/push，未停后台 HP 训练与 monitor 5190；`training/v77/` 共享编码/模型/tests 只读复用。

### 9.1 价值目标对齐 λ-return（不再只用终局 0/1）

R1 价值头标签是终局 outcome（0/0.5/1），GAE 只用于优势。本轮在 `ppo_v77net.py` 把价值目标改为
**TD(λ) 回报（λ-return）**：

- 公式：回合内回报 `G_t = GAE_t + V_old(s_t)`；价值标签 `y_t = clip(G_t, 0, 1)`，价值头 BCE 回归。
- 可选模式（`--value-target`）：`lambda_return`（纯 λ-return，本轮默认）/ `mixed`
  （`α·clip(G_t,0,1)+(1-α)·outcome`，α=`--value-mix`）/ `outcome`（旧终局标签，仅留作对照）。
- 配置与公式写入 `candidate-rl2/ppo-summary.json`（`valueTarget` / `valueMix` / `valueTargetFormula`）。
- **口径注意**：换标签后 valueLogloss 与 R1 的 outcome 标签 vLL **不可直接横比**（监督分布变了）；
  本轮 vLL 趋势只在同一 λ-return 标签口径内解读。

### 9.2 第二轮 on-policy rollout（种子 781202）

- 续跑起点：`candidate-rl/candidate.pt`（R1 RL 策略）；对手 score/greedy/uct-strong，
  每对手 **1000 局 × 双向换边**，4 workers，CUDA 侧车，固定新种子基准 781202。
- 轨迹：`rl-trajectories-r2.jsonl`，**6000 episodes / 179,820 决策**；
  审计：old-logp 缺失 **0**（覆盖 **100%**）、`opponent.hand` 泄漏 **0**、失败 **0**、桥接错误 **0**。
- 课程仍由 `curriculum_controller.mjs` + `curriculum-rl.json` 实际消费（C-后期）：过采样
  uct×1.6/score×1.4/greedy×1.3；奖励 胜+1/平0/负−1，胜利加成 uct+.25/score+.15/greedy+.10；
  BC bcWeight .3 / maxTraj .25。`consumed-config.json` 落盘：episodeCount 6000，
  opponentCounts {score:2000, greedy:2000, uct-strong:2000}，
  rewardStats {wins:1880, draws:0, losses:4120, bonusTotal:287.25}
  （602×.15 + 817×.10 + 461×.25 = 287.25，与加成表一致）。

**采样（温度 1.0）探索口径胜率**（非 argmax，确定性复评见 9.4）：

| 对手 | episodes | 胜 | 负 | 采样胜率 | Wilson 95% |
| --- | ---: | ---: | ---: | ---: | --- |
| score | 2000 | 602 | 1398 | 0.3010 | [0.2813, 0.3215] |
| greedy | 2000 | 817 | 1183 | 0.4085 | [0.3872, 0.4302] |
| uct-strong | 2000 | 461 | 1539 | 0.2305 | [0.2126, 0.2495] |

### 9.3 PPO 第二轮训练（`candidate-rl2/`）

- 超参：γ=0.99、λ=0.95、clip=0.2、lr=3e-5、epochs=6、batch=128、ent_coef=0.01、
  value_coef=0.5、bc_coef=0.3；**价值目标 λ-return**；KL 早停上限 0.08、梯度裁剪 1.0。
- 按 episodeId crc32 哈希切分：train 144,172 / val 35,648；编码跳过 0。
- KL 早停在 **ep6 触发**（mean approxKL 0.0826 > 0.08）后停止。

| epoch | trainLoss | ppo | value | entropy | approxKL | val CE | val top1 | val valueLogloss |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1.0305 | 0.7793 | 0.3442 | 0.2946 | 0.0177 | 0.2857 | 0.8753 | 0.3460 |
| 2 | 1.0170 | 0.7680 | 0.3298 | 0.3349 | 0.0356 | 0.2913 | 0.8715 | 0.3453 |
| 3 | 1.0045 | 0.7569 | 0.3200 | 0.3549 | 0.0479 | 0.3122 | 0.8691 | 0.3489 |
| 4 | 0.9936 | 0.7452 | 0.3110 | 0.3922 | 0.0671 | 0.3312 | 0.8660 | 0.3566 |
| 5 | 0.9829 | 0.7368 | 0.3011 | 0.4117 | 0.0764 | 0.3242 | 0.8661 | 0.3542 |
| 6 | 0.9739 | 0.7311 | 0.2911 | 0.4253 | 0.0826 | 0.3308 | 0.8659 | 0.3648 |

- 训练价值损失单调下降；val valueLogloss 在 ep2 见底 0.3453 后小幅回升到 0.3648；
  val 策略 top1 0.8753→0.8659、CE 上行；熵 0.2946→0.4253 上升较快，KL 逼近并越过早停线。
- candidate 落 `candidate-rl2/candidate.pt`（附 decks/sourceWeights/rollout/history/valueTarget 元信息），
  strict 加载 13 职业、0 missing/unexpected、11,116,836 参数；**未覆盖** R1 candidate 与源权重。

### 9.4 300 局/对手同口径复评（确定性 argmax，种子基准 782201）

- 协议：50 套牌组 × 每套 3 局 × 双向换边 = **300 局/对手**；argmax（`sample:false`）；
  对比 R1 candidate（`r1-300`）与 R2 candidate（`r2-300`）。结果：
  `result-v78-rl-eval-r1-300.json`、`result-v78-rl-eval-r2-300.json`、
  `result-v78-rl-compare-r1-r2-300.json`（两比例 Wald 95% CI）。

| 对手 | R1 胜率 [Wilson] | R2 胜率 [Wilson] | 前后差 (R2−R1) | 差 Wald 95% CI | 显著? |
| --- | --- | ---: | --- | --- |
| score | 0.3200 [0.2698, 0.3748] | 0.3200 [0.2698, 0.3748] | 0.0000 | [−0.0747, 0.0747] | 否 |
| greedy | 0.4333 [0.3785, 0.4899] | 0.4200 [0.3655, 0.4765] | −0.0133 | [−0.0924, 0.0658] | 否 |
| uct-strong | 0.2400 [0.1952, 0.2914] | 0.2367 [0.1921, 0.2879] | −0.0033 | [−0.0715, 0.0649] | 否 |

- 两轮各 300 局，**0 失败 / 0 桥接错误 / 0 手牌泄漏**；决策数 R1 53,244 / R2 53,332。
- 跨权重差 CI 全部跨 0，**未检出 R2 相对 R1 的显著提升或退化**。
- 单 run 内配对 bootstrap/符号检验：R1、R2 对三对手点估均低于 0.5，score/uct 符号检验 p≈0、
  greedy p≈0.006（即当前策略仍明显输给这些对手）；该结论是「对对手强弱」，不代表两轮权重间差异。

### 9.5 与 96 局旧基线分列（口径不混用）

- **96 局口径**（源 v78-full-best vs R1 candidate，种子 782201，16 套×3）见
  `result-v78-rl-eval-before-v78-best.json` / `result-v78-rl-eval-candidate-rl.json` /
  `result-v78-rl-before-after.json`；该口径样本小、CI 宽，仅作首轮对照。
- **300 局口径**（R1 vs R2）见 9.4，两套数字**不合并、不互相替代**。

### 9.6 诚实结论与下一步

- **结论**：第二轮链路再次端到端打通——λ-return 价值目标接通、6000 episodes on-policy 采集、
  PPO + KL 早停回灌、300 局复评；合规审计 0 泄漏、old-logp 100% 覆盖。但 **R2 相对 R1 在 300 局
  口径下未带来可检出的胜率变化**（点估 0.000 / −0.0133 / −0.0033，差 CI 全跨 0），不能宣称变强。
- 观察到的风险信号：R2 训练中熵上升偏快、KL 6 轮内逼近早停上限，val top1 下行、val vLL 后期回升，
  提示单轮 on-policy 数据上多 epoch 更新已开始偏离旧策略/示范，BC 0.3 不足以完全抑制漂移。
- 残余口径差：V77 权重训练于 HsSim hidden greedy 观测，JS 引擎规则/卡效存在分布偏移；
  动作截断 64 槽时 old-logp 与重编码新 logp 有轻微偏差；价值标签切换后 vLL 需同口径解读。
- 下一步（按优先级）：
  1. **更多轮 on-policy 迭代 + 更紧 KL/熵约束**：每轮新采数据再更新，缩短单轮 epoch，控制策略漂移；
  2. **价值回报对齐复核**：检查 λ-return 基线 V_old 偏差，必要时用混合标签或价值头独立拟合；
  3. **扩样评测**：向 1024 局/对手扩，收窄 Wilson 与差 CI；
  4. **课程/奖励校准**：复核弱项过采样与难度加成；引入阶段 C-后期的自对弈比例（0.5）；
  5. 抽卡核对衍生物/战吼/奥秘编码，降低引擎分布偏移。

### 9.7 本轮新增/改动文件（仅 v78 范围）

| 文件 | 作用 |
| --- | --- |
| `training/v78-ppo/ppo_v77net.py` | 价值目标 λ-return 对齐（`--value-target/--value-mix`）、KL 早停、梯度裁剪参数化 |
| `training/v78-ppo/aggregate_rollout.py` | 聚合脚本泛化为 CLI（`--dump/--out/--tag/--seed-base/--weights-file`） |
| `training/v78-ppo/compare_evals.py` | 通用两权重评测对比与两比例 Wald CI |
| `training/v78-ppo/rl-trajectories-r2.jsonl` | 第二轮 on-policy 轨迹（6000 episodes / 179,820 决策） |
| `training/v78-ppo/candidate-rl2/` | `candidate.pt` + `ppo-summary.json`（λ-return 目标、KL 早停记录） |
| `training/v78-ppo/result-v78-rl-rollout-r2.json` | 第二轮采集/审计/课程统计 |
| `training/v78-ppo/result-v78-rl-eval-r1-300.json` / `result-v78-rl-eval-r2-300.json` | 300 局复评 |
| `training/v78-ppo/result-v78-rl-compare-r1-r2-300.json` | R1→R2 对比与差 CI |
