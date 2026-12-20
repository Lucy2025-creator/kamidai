# v7.4-F · 100M 可训练性审计 + Reanalysis / 二次强化学习管线

> 时间：2026-12-20 ｜ 范围：旧 `training/v71/solo` 数据审计、v74 训练样本 schema 落盘、KataGo/AlphaZero 式 reanalysis 小样本端到端实验、off-policy 修正与扩容方案。
> 所有数字来自本机实跑（脚本与 JSON 产物在 `training/v74/reanalysis/`），未伪造；小样本对弈门禁为 JS 引擎相对对照，不替代 1000 局 SoloStone 复核。

## 1. 结论摘要

- **旧 100M 数据不可直接作为强策略 RL 数据**：它由 v72 greedy/random 硬编码驱动，schema 缺所选动作、合法动作集、逐局胜负关联与策略/价值分布目标；可关联动作的记录为 **0**，可关联结果的记录为 **0**，可关联策略分布目标的记录为 **0**。
- **新 schema 已在现有 100 局 / 6089 条监督样本上落盘并通过校验**：字段完整、动作下标合法、所选动作与合法动作集一致、**0 隐藏信息泄漏**（`training/v74/reanalysis/dataset-v74.jsonl`、`dataset-audit.json`）。
- **reanalysis 管线已端到端跑通**：300 个采样状态、搜索 1.03 s（平均 3.42 ms/状态，预算 8 次 playout），完成 BC → reanalysis 软目标蒸馏 → 续训两轮；留出集 60 条。真实指标见 §5。
- **当前为管线冒烟验证**：小模型 + 小样本，对启发式门禁未胜出；产物证明链路与指标闭环可用，策略强度需在大规模采集 + 训练后再评估。

## 2. 旧 100M 数据审计（只读，未整读 650MB）

### 2.1 官方口径（`training/v71/solo/ledger.json`、`status.json`）

> 审计时点 SoloStone 采集 worker 仍在写入，对局/决策数持续增长；精确值以 `training/v74/reanalysis/dataset-audit.json` 的 `oldDataAudit.ledger` 为准。审计时点量级：

| 指标 | 量级（审计快照） |
|---|---|
| 已记录对局 | 约 6.5×10⁷（目标 100,000,000） |
| 决策样本 | 约 3.8×10⁹ |
| 局面样本 | 约 1.1×10⁹ |
| greedy 驱动 | 占 99.76% 对局 / 决策；random 仅 156,100 局 / 16.14M 决策 |
| `deck-obs.jsonl` | 约 660 MB、2.6×10⁶ 行（持续追加） |
| `obs-stream/` | 304 个抽样局面文件 |

### 2.2 字段级检查（抽样头部 + 周期性记录）

- `deck-obs.jsonl` 每条仅有：`gameId, heroId, opponentHeroId, opponentPlayed, turns`。
  - 无动作链接字段（`actionIndex / chosenAction / legalActions`）；
  - 无结果链接字段（`winner / winnerSide / result / reward`）；
  - 无策略/价值目标字段（`pi / visits / probs / value / qValue`）。
  - `gameId` 驱动标签抽样：greedy 319、random 81。
- `obs-stream/*.jsonl` 每条仅有：`gameId, decisionIndex, turn, playerSide, obs`，同样**没有**所选动作、合法动作集与胜负结果。

### 2.3 可关联量化

| 关联类型 | 可关联记录数 | 比例 | 原因 |
|---|---:|---:|---|
| 动作选择（state → 选了哪个动作） | 0 | 0 | 无 `actionIndex/chosenAction/legalActions` |
| 局结果（state → 胜负/回报） | 0 | 0 | 无 `winner/winnerSide`；结果无法回填到具体局面/动作 |
| 策略分布 / 价值目标 | 0 | 0 | 无 `visits/pi/probs/value`；驱动策略为硬编码 greedy/random |
| 逐局面公开观测 | 仅抽样（`obs-stream` 304 文件） | — | 非全量，且无动作/结果关联，无法组成 `(state, action, return)` 监督对 |

### 2.4 不可用原因与可复用边界

不可用作强策略 RL/模仿学习数据的根因：

1. **行为策略弱且非探索覆盖**：greedy 占 99.76% 对局，random 仅作边角采样；行为分布本身不代表强策略，不能作为蒸馏目标。
2. **缺动作监督**：策略头无法学习“在该局面选什么”。
3. **缺结果回填**：价值头无法从局面学到期望回报；`deck-obs` 只有回合数与对手已出牌。
4. **缺软标签目标**：没有搜索 visit 分布 / 策略先验 / 局面价值，不满足 AZ/KataGo 式策略改进蒸馏。
5. **观测抽样且不闭环**：`obs-stream` 是抽样快照，不能重放成轨迹。

**可复用边界**：仅用于公开场面统计（职业分布、已出牌序列、对局长度曲线）与泄漏/反作弊基线；**不得**直接喂入强策略 RL 或模仿学习管线。迁移方式：按 §3 schema 重新采集，reanalysis 阶段用强策略/搜索重估目标。

## 3. 新训练样本 schema（v74-reanalysis/1）

产物：`training/v74/reanalysis/dataset-v74.jsonl`（100 局 / 6089 条），`dataset-audit.json` 含字段表与校验结果。

| 字段 | 含义 |
|---|---|
| `schema` | `v74-reanalysis/1` |
| `gameId / seed / decisionIndex / turn / playerSide` | 对局与局面定位 |
| `ourClass / oppClass / deckId` | 己方职业/牌组类、对手职业/牌组类、己方牌组 ID |
| `winner / winnerSide / turns` | 局结果（1 玩家胜 / 2 敌方胜）、胜方视角、回合数 |
| `behaviorPolicy` | 行为策略驱动标签（greedy/random/…） |
| `actionIndex` | 所选动作在 `legalActions` 中的下标 |
| `chosenAction` | 所选动作（类型 + 源/目标引用） |
| `legalActions` | 公开局面可枚举的合法动作集 |
| `obs.self` | 己方公开观测：场面 + 己方手牌（手牌对己方可见） |
| `obs.opponent` | 对手公开场面；手牌/牌库仅为张数，无身份 |
| `targets.behavior` | 行为策略目标：one-hot `pi` + 局结果价值（0 / 0.5 / 1） |
| `targets.reanalysis` | 强策略/搜索重估目标：软分布 `pi` + `visits` + 重估价值 + 耗时；未重分析为 `null` |

### 3.1 隐藏信息合规

- 不导出 `truth / opponentDeck / opponentHand / opponentDeckRemaining`；
- 对手手牌、牌库、奥秘身份不进入特征与目标；
- reanalysis 搜索只在克隆世界线内采样对手隐藏区域，不读取真实隐藏信息；
- 校验器对导出文本做禁用键扫描：**0 命中**。

### 3.2 完整性校验结果（6089 条）

- 缺失对局链接：0；动作下标越界：0；所选动作不一致：0；必填字段缺失：0；
- 每局记录数与 `games.actions` 一致；泄漏命中：0。

## 4. Reanalysis 管线设计（KataGo / AlphaZero 式自举）

脚本：`scripts/v74-reanalysis-run.mjs`；复用 `src/v5/v73-model.js`（20 维状态特征 + 16 维动作特征 MLP）、引擎 `createBattle/applyAction/enumerateActions/cloneState`、expert LR 价值头与短 rollout。

1. **轨迹采集**：引擎内生成对局，记录玩家决策局面（行为策略 = v6.5 expert greedy）。
2. **状态重分析（教师）**：对每个采样状态做小预算 PUCT 搜索：
   - 枚举合法动作；均匀先验（扩容时可接入策略头先验）；
   - 每条 playout 克隆局面 → 执行动作 → 叶子价值 = 0.5·LR 局面胜率 + 0.5·短 rollout 胜率（maxTurns 4、maxSteps 24，共同随机数）；
   - 预算内累积访问次数，visit 分布 `pi_ra` 作为策略改进软目标；重估价值 `v_ra` = 0.5·根 LR 价值 + 0.5·visit 加权叶子均值。
3. **离线蒸馏**：
   - iter0（BC）：行为 one-hot 目标 + 局结果价值；
   - iter1（reanalysis）：搜索软分布 `pi_ra` + 重估价值 `v_ra`；
   - iter2（续训）：同模型再训一轮。
4. **离线评测**：留出集 top-1（argmax 命中教师）、策略 CE、价值 logloss、KL(behavior→model)；另跑 JS 引擎小样本对弈对照。

> 说明：归档的 6089 条快照不含可重放引擎状态，本次 reanalysis 目标在**新生成的活局面**上产生；归档数据集用于 schema 校验与行为基线对照。

## 5. 本次小样本实验真实结果

### 5.1 配置与耗时

| 项 | 值 |
|---|---|
| 采样状态 | 300（训练 240 / 留出 60） |
| 生成对局 | 9（328 次决策，采集到 300 状态即停止） |
| 搜索预算 | 8 playout/状态，宽度 8 |
| 搜索总耗时 | 1,025 ms，平均 **3.42 ms/状态**，平均合法动作 7.3 |
| 教师/行为一致性 | top-1 一致 61.33%；KL(behavior‖ra) 3.1116 |

### 5.2 留出集指标（60 条）

| 检查点 | policy Top-1 | 策略 CE | 价值 logloss | KL(behavior→model) |
|---|---:|---:|---:|---:|
| iter0 · BC（行为 one-hot） | 0.2500 | 1.3470 | 0.2679 | 1.3470 |
| iter1 · reanalysis（软目标） | 0.2333 | **1.3207** | **0.2668** | 1.3471 |
| iter2 · reanalysis 续训 | 0.2333 | 1.3207 | 0.2677 | 1.3472 |

曲线：`training/v74/reanalysis/curve.json`（BC / reanalysis 逐 epoch）；消融：`ablation.json`；汇总：`run-summary.json`。

### 5.3 解读（如实）

- 软目标蒸馏的策略 CE 低于 one-hot BC（1.3207 vs 1.3470），价值 logloss 略优（0.2668 vs 0.2679）；reanalysis 目标比行为 one-hot 更平滑、更易拟合。
- Top-1 命中偏低：合法动作多、模型小、样本少；续训一轮后指标持平（容量/数据受限进入平台）。
- 小样本对弈对照（JS 引擎，12 对/24 局）：RA 模型对 greedy 0/24、对 score 1 平/23 负；BC 对 greedy 0/24。**当前模型不具备部署强度**，门禁仅作管线连通性对照。
- 教师与行为策略有 38.67% 的 top-1 分歧、KL 3.11，说明搜索教师携带了行为策略之外的改进信号；蒸馏能否转化为强度提升，取决于大规模采集与训练。

### 5.4 三轮迭代闭环（round1 → round2 → round3）

脚本：`scripts/v74-reanalysis-rounds.mjs`。闭环：采样固定公开状态池 → 当前最强策略/搜索重评（预算逐轮提升、多世界线、加长 rollout）→ 训练新网络（首轮 expert 头初始化，后续继承上一代权重）→ 固定留出集 + 小样本对弈门禁 → 用新策略重评同一状态池进入下一轮。

实测：300 状态（240 训练 / 60 留出），9 局 328 决策，三轮共 **11.7 s**，设备 **CPU**。

| 轮次 | 搜索预算/世界线/rollout | 搜索耗时 | Top-1 | 策略 CE | 价值 logloss | KL(behavior→model) | 教师与上轮一致 | KL(教师 上轮→本轮) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| round1 | 8 / 1 / 4 回合 | 821 ms | 0.3000 | 1.3174 | **0.1678** | 1.3437 | — | — |
| round2 | 12 / 2 / 5 回合 | 1,252 ms | 0.3333 | **1.3096** | 0.1696 | 1.3438 | 0.6900 | 1.6084 |
| round3 | 16 / 2 / 5 回合 | 1,510 ms | **0.4000** | 1.3125 | 0.1714 | 1.3439 | 0.8100 | 0.0592 |

固定小样本对弈门禁（JS 引擎，10 对/20 局 vs greedy，6 对/12 局 vs score，Wilson 95% CI）：

| 轮次 | vs greedy 胜率 | Wilson CI | vs score 胜率 |
|---|---:|---|---:|
| round1 | 0.000 | [0.000, 0.161] | 0.000 |
| round2 | 0.000 | [0.000, 0.161] | 0.000 |
| round3 | 0.000 | [0.000, 0.161] | 0.000 |

**解读（如实）**：
- 策略侧 Top-1 逐轮上升（0.300 → 0.333 → 0.400），CE 在 round2 见低后持平；教师分布逐轮收敛（一致率 0.69 → 0.81，教师间 KL 1.61 → 0.059），说明闭环在稳定改进而非发散。
- 价值 logloss 逐轮轻微上升（0.1678 → 0.1714）：重估价值目标随教师漂移、样本量小，价值头尚未跟上；下一轮需加大价值样本与价值学习率对照。
- 对启发式门禁三轮均未胜：模型容量/数据受限，当前仅证明管线闭环与指标闭环可用，**不具备部署强度**；CI 下界为 0，样本量不足以判断真实差距。

### 5.5 GPU 接入状态（自动探测，可切换）

- 硬件：NVIDIA GeForce RTX 5080 Laptop GPU，16 GiB 显存，驱动 621.47。
- 探测结果（`rounds.json → gpu`）：`device=cpu`，`cudaAvailable=false`。
  - 系统 Python 3.12：torch 2.15.0+cpu（无 CUDA）；
  - `.tmp/torch-cuda-venv`：torch 尚未安装（B1 安装中）。
- **Blocker**：CUDA 版 torch wheel 未就绪；当前训练/价值批推理走 JS/CPU 路径。CPU 价值头基准：0.001 ms/状态（300 状态 × 5 轮）。torch 就绪后脚本自动探测 `torch.cuda.is_available()`，切 GPU 批量推理/AMP 训练，网络结构与权重格式不变；届时补测 CPU vs GPU 耗时对照。
- 在线管线加载权重（供 G/F 使用）：
  - `training/v74/reanalysis/weights-round1.json`
  - `training/v74/reanalysis/weights-round2.json`
  - `training/v74/reanalysis/weights-round3.json`（最新）
  - 加载方式：`src/v5/v73-model.js` 的 `deserialize(cand)`；格式与 v73 候选权重一致（`vModel` + `policyModel`）。

### 5.6 增量合并接口（G 产出 live-policy 数据后）

- 现有归档：`dataset-v74.jsonl` 6089 条（schema 校验通过）；在线事件路径 `training/v74/live-policy/events.jsonl`（当前 0 条）。
- 每条事件需含：公开观测、合法动作集、所选动作/下标、局结果（winner/winnerSide/turns）、行为概率 π_b；读取后按 v74 schema 并入状态池，重跑 `v74-reanalysis-rounds.mjs` 即可增量训练，无需改动脚本。

## 6. Off-policy 修正 / 行为约束 / 去偏

### 6.1 行为策略匹配与重要性修正

- 采集时记录行为动作与行为概率 π_b(a|s)（启发式策略可记录动作得分/先验；模型行为记录输出概率）。
- off-policy 比率 ρ = π_target(a|s) / π_b(a|s)；采用**截断重要性加权** w = min(ρ, c)（c 常取 1～2），避免罕见行为动作的高方差权重；价值估计用截断 IS 或 per-decision 重要性采样。
- 行为概率过零的动作不纳入目标；缺失行为概率时退化为行为克隆 + 软目标混合，不做高方差 IS。

### 6.2 KL / 信任域约束

- 更新策略与旧策略（或行为策略）保持信任域：KL(π_θ ‖ π_old) ≤ δ；实现可走 PPO 式裁剪代理目标，或在损失中加 KL 惩罚项。
- 报告 `KL(behavior→model)` 作为诊断指标（本次实验各检查点 ≈ 1.347，未发散）。
- 迭代自举时每代保留上一代快照，对照评测防止策略回退。

### 6.3 去偏与合规

- **不用行为 one-hot 冒充专家标签**：greedy/hard-coded 行为分布仅作基线，强信号来自搜索软目标。
- **只用公开观测**：特征不含对手手牌/牌库/奥秘身份；目标不引用 truth；对手隐藏区域仅在克隆世界线内被采样替换。
- **价值目标自举**：以局结果/自举回报为监督，不读取牌库真值；长局可用折扣回报与叶子价值备份。
- **按局划分数据集**：训练/留出按整局切分，避免同局决策泄漏到留出集。
- **探索偏差校正**：行为策略缺探索覆盖时，reanalysis 教师补动作分布；后续自对弈阶段保留 ε 探索与联盟对手池。

## 7. 千万级扩容方案与资源估计

### 7.1 阶段划分

1. **Schema 大规模采集**：按 v74 schema 重放/新采轨迹，逐局面落盘公开观测 + 合法动作 + 所选动作 + 行为概率 + 局结果。
2. **批量 reanalysis**：策略/价值网络推理批量化（GPU），rollout 走 CPU 池；按预算档位 sweep；世界线确定化并行。
3. **蒸馏 + 迭代自举**：代际快照、联盟池、PFSP 采样、信任域约束。

### 7.2 资源估计（基于本机实测外推）

实测基线：**3.42 ms/状态**（预算 8、1-ply + 4 回合短 rollout、单进程 JS）。

| 状态量 | 单进程串行 CPU·时 | 64 worker 墙钟 | 256 worker 墙钟 |
|---|---:|---:|---:|
| 1,000,000 | ≈ 950 h | ≈ 14.9 h | ≈ 3.7 h |
| 10,000,000 | ≈ 9,500 h | ≈ 148 h | ≈ 37 h |

- 成本驱动项是 rollout 次数；预算翻倍 / 世界线翻倍 / rollout 回合加长，按近似线性叠加。
- 网络推理批量化后，瓶颈转移到 CPU rollout 池；可按“GPU 推理 + CPU rollout 队列”扩水平行度。
- 存储：单条样本含公开场面与动作集（不含 truth），归档 JSONL 可压缩；10M 状态需按实测单条字节数 × 10M 预估并启用列存/特征二值化。
- 预算档位对照（扩容必做）：budget ∈ {4, 8, 16, 32}，记录教师 top-1、visit 熵与蒸馏后指标，选性价比档位。

### 7.3 扩容验收口径

- 数据：动作/结果/策略目标关联率 100%；泄漏扫描 0 命中。
- 离线：蒸馏后策略 CE、价值 logloss 相对 BC 基线持续下降；代际对照胜率不回退。
- 在线：JS 引擎 → SoloStone 隐藏信息 1000 局门禁双向换边，CI 下界达标后方可部署。

## 8. 局限与后续

- 本次为小样本冒烟：300 状态、单引擎、小 MLP；未做 1000 局在线门禁。
- round1 教师先验为均匀先验；round2/3 已接入上一代策略头先验，后续可继续用 expert 打分校准先验。
- 归档快照不可重放；大规模采集需在采集链路直接产出引擎状态可重放记录或完整轨迹。
- 后续：批量 reanalysis 基础设施、代际联盟训练、SoloStone 真实规则门禁复核、CUDA torch 就绪后的 GPU 批量训练对照。

## 9. 产物清单

| 路径 | 内容 |
|---|---|
| `scripts/v74-reanalysis-audit.mjs` | 旧 100M 审计 + 新 schema 落盘/校验 |
| `scripts/v74-reanalysis-run.mjs` | round1 采集、搜索重估、离线蒸馏与小样本门禁 |
| `scripts/v74-reanalysis-rounds.mjs` | round1→2→3 迭代闭环：重评 → 新网络 → 固定评测 → 再重评；GPU 自动探测 |
| `scripts/v74-reanalysis-test.mjs` | 自检（schema 完整性、0 泄漏、指标有限性、三轮权重/门禁齐全） |
| `training/v74/reanalysis/dataset-audit.json` | 旧数据审计结论 + 新 schema 校验报告 |
| `training/v74/reanalysis/dataset-v74.jsonl` | 新 schema 公开观测样本（100 局 / 6089 条） |
| `training/v74/reanalysis/run-summary.json` | round1 样本量、搜索耗时、检查点指标、门禁汇总 |
| `training/v74/reanalysis/rounds.json` | 三轮闭环汇总：样本/耗时/指标/教师一致性/门禁 CI/GPU 探测/CPU 基准 |
| `training/v74/reanalysis/curve.json` | 三轮逐 epoch 训练/评测曲线 |
| `training/v74/reanalysis/ablation.json` | 轮次推进 / GPU-CPU / 搜索预算消融 |
| `training/v74/reanalysis/weights-round{1,2,3}.json` | 可供 G/F 在线管线加载的权重（round3 为最新） |

复跑：

```powershell
$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'
node scripts/v74-reanalysis-audit.mjs
node scripts/v74-reanalysis-run.mjs --states 300 --games 50 --gatePairs 12 --budget 8
node scripts/v74-reanalysis-rounds.mjs --states 300 --games 60 --rounds 3 --gatePairs 10 --epochs 12
node scripts/v74-reanalysis-test.mjs
```
