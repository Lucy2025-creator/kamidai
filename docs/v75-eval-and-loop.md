# KAMIDAI v7.5 评测与自动训练闭环（评测归因 + 闭环看板）

> 范围：在不修改 `src/`、`v74-fast-pipeline.mjs`、`training/v71/solo/`、`training/v74/live-policy/`、`third_party/SoloStone/`、`assistant-desktop/` 的前提下，落地 v7.5 固定评测集、多对手 harness、门禁、League/PFSP + AlphaZero 式骨架、CUDA PPO 微调与自动闭环编排。
> 口径原则：所有胜率/损失/CI 均为**真实对局/真实训练**落盘数字；框架目标（每对手 ≥1500 局、1000w 局级训练）未跑完的部分一律标注 `below-target / 框架口径`，不伪造胜率。

## 1. 交付物与脚本

| 路径 | 职责 |
| --- | --- |
| `scripts/v75-common.mjs` | 牌池装载、固定评测集选择器、策略注册表、对局 harness、Wilson/配对 bootstrap/符号检验、Elo 重锚、原子写 |
| `scripts/v75-az-core.mjs` | Dirichlet 噪声、PUCT 搜索、visit 分布、terminalReward/shapedValue、anchor KL、温度退火、LeaguePool(PFSP)、课程分层 |
| `scripts/v75-eval.mjs` | 评测 CLI + 独立门禁；产物 `training/v75/eval/` |
| `scripts/v75-auto-loop.mjs` | 闭环编排：产局 → 轨迹落盘 → JS 在线更新 + GPU PPO → 固定小集评测 → 门禁 → 回灌判定 → 看板曲线 |
| `scripts/v75-diagnose.mjs` | 胜率归因诊断；产物 `training/v75/eval/diagnostic.json` |
| `scripts/v75-eval-test.mjs` | 单测（当前 40 PASS / 0 FAIL） |
| `training/v75/train/ppo_train.py` | actor-critic PPO：GAE/advantage、ratio clip、anchor KL、value MSE、entropy；train/val 按 episode 划分，输出 val CE/top1/value MSE |
| `training/v75/loop/` | 闭环状态 `status.json`、曲线 `curve.json`、轨迹 `trajectory/round-NNN.jsonl`、检查点 `checkpoints/round-NNN/` |

## 2. 评测集与对手

- 固定评测集：`training/v74/ladder/meta-decks.json` 优先，回退 `src/v5/deck-db.js` 的 `DECK_DB`；弱项点名牌组强制纳入。当前 **69 套、11 职业全覆盖**（`eval-set.json`）。
- 对手注册表：`greedy` / `score` / `mcts` / `lookahead` / `uct-strong` / `v65-anchor` / `prev-gen` / `candidate`。
- 对局口径：双向换边（先手/后手各一局）、隐藏信息（策略只读公开观测 + 己方手牌，不读对手 truth）、固定种子。

## 3. 真实评测结果（已落盘）

### 3.1 主评测（`training/v75/eval/results/`）

| 对手 | 局数 | 胜率 | Wilson 95% CI | 配对 bootstrap Δ（95% CI） | 符号检验 p | 样本状态 |
| --- | --- | --- | --- | --- | --- | --- |
| greedy | 1104 | 50.68%（559/544/1） | [0.4769, 0.5358] | +0.0136 [-0.0444, 0.0734] | 0.6515 | below-target（真实小样本） |
| score | 1104 | 39.09%（430/671/3） | [0.3612, 0.4186] | **-0.2183 [-0.2726, -0.1603]** | ≈0 | below-target（真实小样本） |

复跑核对（同一 CLI、默认种子，score 对手，414 局）：胜率 **38.29%**（158/256），Wilson [0.3361, 0.4293]，配对 Δ -0.2955 [-0.3261, -0.1449]，与 39.09% 同方向、同量级（`eval-summary.json`）。

### 3.2 归因诊断（`diagnostic.json`，固定种子重跑）

| 对局 | 局数 | 胜率 | 说明 |
| --- | --- | --- | --- |
| anchor vs anchor（镜像） | 1380 | **49.57%**（683/695/2） | 先手胜率 54.57%（正常先手优势）；视角/换边无系统性记反 |
| anchor vs score | 2760 | **39.04%**（1074/1679/7） | 与主评测 39.09% 一致；先手胜率 43.62% |

anchor 决策动作类型占比（vs score，102099 次决策）：出牌 39.95%、攻击 31.68%、结束回合 23.02%；其中**全部结束回合均因无合法动作**（`endByLack` = 结束次数），不存在主动空过/冻结策略。

分职业胜率（anchor vs score，诊断口径）：

| 职业 | 局数 | 胜率 | 职业 | 局数 | 胜率 |
| --- | --- | --- | --- | --- | --- |
| warlock | 240 | 14.17% | hunter | 240 | 52.50% |
| druid | 240 | 28.33% | warrior | 280 | 54.46% |
| shaman | 240 | 27.50% | priest | 280 | 56.07% |
| mage | 280 | 29.64% | paladin | 240 | 38.33% |
| rogue | 240 | 38.75% | deathknight | 240 | 42.50% |
| demonhunter | 240 | 43.33% | | | |

## 4. 「39.09% / Δ -21.8pp」归因结论

候选权重来源口径（先明确“我方”到底是什么）：

- 评测 CLI **未传入检查点**时，`candidate/prev-gen` 均回退 **v65-anchor**（`expert.quickPolicyAction`，0-ply 手牌价值启发式）；**不是新训练权重**。
- 上一代锚点：`src/v5/expert-weights.js` 的 `EXPERT_MODEL`（v6.5），本任务未修改。
- 闭环候选快照：`training/v75/loop/checkpoints/round-NNN/candidate.json`（v74-policy schema）；PPO 检查点为 `.pt`，**未接入** `expert-weights.js`。
- 注意：`training/v75/reanalysis-gpu/` 下权重 schema 为 `{weights,metrics,schema,source,version}`，与 v74-policy 的 `{vModel,policyModel,meta}` 不同，`deserialize` 不匹配时会回退锚点，不能直接当作可用新权重。

四条假设排查：

| 假设 | 结论 | 证据 |
| --- | --- | --- |
| H1 视角/换边 bug | **排除** | 镜像 1380 局 49.57%，先后手对称；不存在我方视角记反 |
| H2 动作/特征 bug | **排除** | 出牌+攻击占比 71.6%，结束回合全部因无合法动作；策略在正常行动 |
| H3 真实强度差 | **主因** | `score` bot 克隆每个候选动作做 **1-ply** 盘面评分（`boardScore`：场攻/血量/数量/嘲讽/武器/法力）；anchor 是 **0-ply** 手牌启发式，无场面前瞻。两者存在前瞻深度代差，39% 胜率与该口径差方向一致 |
| H4 过拟合 | **不适用** | 我方路径未经过权重拟合，不存在训练回归/过拟合；差距是基线启发式强度，而非新权重退化 |

补充：greedy 对手同为 anchor 口径，镜像 50.68% 五五开，进一步说明视角/动作链路正常；score 更低的差距来自前瞻深度，而非记录错误。

## 5. 闭环改造（按反馈落地）

1. **固定 24 套小集每轮评测**：`fixedLoopDecks()` 每职业取前 2 套 + 弱项补足，确定性排序，每轮同一子集；全量 57/106 套仅在里程碑由 `v75-eval.mjs` 跑。
2. **闭环禁用重搜索对手**：`mcts / lookahead / uct-strong` 进入闭环产局时回退 `score` 启发式，避免单步搜索把闭环拖到 15 分钟级；`miniEval` 仅用 greedy/score。
3. **门禁通过才更新 acceptedRef**：未过门禁 `acceptedRef` 保持 `null/上一代`；本轮 smoke 门禁 undecided，`acceptedRef=null`（已核对 `status.json`）。门禁脚本不写 `expert-weights.js`。
4. **逐轮基线胜率/CI 曲线**：`curve.json` 每轮记录对 greedy/score 的胜率、Wilson CI 与配对 bootstrap Δ CI；门禁记录候选 vs 上一代胜率、Wilson、配对 CI、符号检验。
5. **PPO 真训练可审核要素**：GAE/advantage、ratio clip（0.2）、anchor KL 惩罚、value MSE、entropy 奖励、批量更新；按 episode 划分 train/val，输出 val policy CE / top1 / value MSE。
6. 样本口径：非冒烟默认每轮 **2000 局**（`--games-per-round` 可调）；距 1000w 局级目标仍为框架口径，未跑完如实标注。

## 6. 训练成效看板（本轮 smoke round 1，真实落盘）

> 闭环 smoke：8 局 / 234 决策 / 0 失败；PPO CUDA 训练 2 epoch。下列数字取自 `loop/curve.json` 第 2 条（新 schema）。

### 6.1 样本量

| 项 | 值 |
| --- | --- |
| 对局数（episodes） | 8 |
| 决策数 | 234 |
| train_n | 148 |
| val_n | 86 |

### 6.2 训练指标（train / val）

| 指标 | 值 |
| --- | --- |
| train policy loss | 0.2709 |
| train value loss | 0.0714 |
| **val policy CE** | 3.0314 |
| **val top1** | 0.0233（21 个合法动作，随机基线约 4.8%） |
| **val value MSE** | 0.0717 |
| approx KL | 1.4738 |
| anchor KL | 1.4795 |
| clipfrac | 0.9312 |
| entropy | 3.0402 |

### 6.3 对固定基线胜率 / CI（候选模型，192 局/对手）

| 对手 | 胜率 | Wilson 95% CI | 配对 Δ（95% CI） |
| --- | --- | --- | --- |
| greedy | 34.38%（66/126） | [0.2802, 0.4134] | -0.3125 [-0.4583, -0.1771] |
| score | 28.91%（55/136/1） | [0.2272, 0.3541] | -0.4219 [-0.5469, -0.2969] |

### 6.4 门禁（候选 vs 上一代，192 局）

| 项 | 值 |
| --- | --- |
| 胜率 | 47.14%（90/101/1） |
| Wilson 95% CI | [0.3995, 0.5393] |
| 配对 Δ（95% CI） | -0.0573 [-0.1927, 0.0781] |
| 符号检验 p | 0.4261 |
| **门禁结论** | **undecided（样本不足 n<200，CI 跨阈值；当前不回灌）** |
| acceptedRef | null（未过门禁，未更新） |

**诚实判读**：本轮 eval 中的候选是随机初始化模型（未训练），192 局小样本下对 greedy/score 胜率偏低属预期；门禁双方同为初始化口径，47.14% 与五五开不可区分。PPO val top1 接近/低于随机、approx KL 1.47、clipfrac 0.93 偏高，是**样本量过小、批量过小**导致的训练不稳，不代表策略已学会；当前不具备回灌条件。

## 7. 已跑通 vs 框架未跑完

**已真实跑通**：

- 69 套固定集、11 职业覆盖；双向换边/隐藏信息/固定种子 harness；Wilson/配对 bootstrap/符号检验/Elo 重锚。
- 真实对局：greedy 1104、score 1104、诊断镜像 1380、诊断 vs score 2760、门禁 414、闭环 smoke 192×2 + 192 门禁。
- PPO CUDA 前向/反向落盘：检查点 `.pt`、train/val 指标、policy/value loss、KL、clipfrac、entropy。
- 闭环一轮完整链路：产局 → 轨迹 → JS 更新 + PPO → 小集评测 → 门禁 → 曲线/状态落盘。

**框架口径 / 未跑完（如实标注）**：

- 每对手 ≥1500 局、1000w 局级强化训练：未达到；当前为小样本真实对局 + 小批量 PPO。
- HsSim（SoloStone）原生隐藏信息基线全量：仅留接口，未跑全量。
- 新权重回灌 `expert-weights.js`：未执行；门禁 pass 后仍需 CI/人工二次确认。

## 8. 短板与下一步

1. **扩样本**：每轮按默认 2000 局产局，门禁样本攒到 ≥200 再判 pass/reject；先补每对手 ≥1500 局基线评测。
2. **弱项职业专项**：warlock（14.2%）、druid（28.3%）、shaman（27.5%）、mage（29.6%）提高课程配比，复盘任务术/任务德/蛋体系节奏。
3. **PPO 稳定性**：增大批量与样本量；价值目标以局结果为主、弱化模型价值自举；压低 approx KL 与 clipfrac；补 top1 随轮次上升曲线。
4. **对手补强**：里程碑接入 `lookahead/uct-strong/mcts` 与 HsSim 原生基线，避免只在 greedy/score 上评估。
5. **权重接入**：候选 schema 统一到 v74-policy；门禁连续达标后再走回灌评审，不直接改写 `expert-weights.js`。

## 9. 复现命令

```powershell
# 固定集评测（指定对手/每牌组局数）
node scripts/v75-eval.mjs --opponents greedy,score --games-per-deck 8

# 独立门禁（两方均回退锚点；传检查点文件做真实候选 vs 上一代）
node scripts/v75-eval.mjs --gate --gate-ours <candidate.json> --gate-prev <prev.json> --games-per-deck 8

# 归因诊断
node scripts/v75-diagnose.mjs --games 20

# 闭环冒烟一轮（小样本证据）
node scripts/v75-auto-loop.mjs --smoke --no-resume --rounds 1

# 闭环正式轮（每轮 2000 局，可调）
node scripts/v75-auto-loop.mjs --rounds 3 --games-per-round 2000

# 单测
node scripts/v75-eval-test.mjs
```
