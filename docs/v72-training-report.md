# KAMIDAI v7.2 训练与评测报告（JS RL 修复 + 续训）

> 生成时间：2026-12-20（Asia/Shanghai）
> 基线：main 已发布 v7.1.0（commit `8bf03d5`）；本报告基于 v7.1 既有工作续做，未 commit/push。
> 结论先行：**候选未通过部署门禁，deploy-ready = false，保留现有部署权重 v6.5（`src/v5/expert-weights.js`），未替换。**

---

## 1. 结论

| 项目 | 结果 |
| --- | --- |
| 续训目标 | ≥1,000,000 局（30–40 分钟预算） |
| 实际新增对局 | **200,000 局**（+v71 600,000 谱系；未跑满目标） |
| 决策样本 / 搜索节点 | 160,000 样本 / 6,999,018 决策 / 280,016 搜索 |
| 独立评测（MLP 策略头，1000 局/对手） | random 45.45% · greedy 5.60% · **score 2.25%** · mcts 22.35% · prev-model 1.85% |
| 对部署 v6.5 头对头 | **18 胜 / 981 负 / 1 平，胜率 1.85%，Wilson 95%CI [0.0118, 0.0289]** |
| 门禁 | 5 项全部 **FAIL**（random/greedy/score/mcts/prev），`replace=false` |
| 是否写 `deploy-ready.json` | **否**（未通过门禁；按规则不生成） |
| 部署动作 | 保留 `src/v5/expert-weights.js`（v6.5），候选仅归档于 `training/v72/rl/` |

一句话：本轮完成了 eval 真实 MLP 前向、buffer 落盘可续跑、多世界信念确定化三项工程修复并通过自检；但续训出来的候选在独立隐藏信息头对头评测下接近随机水平，对部署权重远低于 55% 门槛，**不具备部署条件**。

---

## 2. 环境与约束遵守

- 项目根：`D:\DSH\Future\kamidai`；Node v22.23.2（sandbox_runtime 自带 node.exe）。
- 运行 Node 前设置 `$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'`。
- 训练 worker **上限 8**（24 核未占满）；内存受控，state.json 含缓冲约 11.6MB。
- SoloStone 后台进程（原 pid 7896）**未停止、未重启、未主动查询其状态**；本轮未触碰任何 SoloStone 脚本。
- **未修改**：`README.md`、`package.json`、`training/training-ledger.json`、`scripts/monitor-*`、`monitor/*`、`src/v5/expert-weights.js`、deck 相关文件；**未执行 git commit / push**。
- v71 原文件与结果（`training/v71/`、`docs/v71-training-report.md`、`docs/v71-training-diagnosis.md`）全部保留可追溯。

---

## 3. 四项工程修复与自检

### 3.1 eval 对 policyModel 的真实 MLP 前向（任务 1）

**问题**：旧 `scripts/v71-eval.mjs` 的 `normalizeModel` 把 `candidate.json` 的 `policyModel` 只截 `w[0:20]` 当 20 维 LR 适配器用，**从未调用 MLP**，导致 v71 早期评测的高胜率是口径假象。

**修复**（`scripts/v71-eval.mjs`）：
- 保留 MLP 原始结构到 `policyModelMlp`（`{arch,stateDim,actionDim,hidden,value,policy}`）；旧 LR 结构保留到 `policyModel` 用于兼容。
- `resolvePolicyModel` 优先级：MLP → LR → vModel。
- worker 内 `modelPolicy` 增加 MLP 分支：`forwardPolicy(internal, f, af)` 取 argmax，叠加 0.03 噪声；**仅当 `policyMode==='policyModel'` 且存在 MLP 时走 MLP**（修复了原先只要 MLP 存在就忽略 `--policyMode` 的真 bug）。
- 评测摘要 `model` 块新增 `policyKind / policyModelUsed / mlpArch / mlpParams`，并做参数量一致性自检。

**可复现断言**：`scripts/v72-test-mlp-policy.mjs --model <candidate>`
- 校验维度、参数量（MLP 1442）、0 NaN/Inf；
- 12 个真实局面上 MLP 与 LR 选动作 **12/12 不同**；
- worlds1/4 visit 分布有限且非负；篡改对手手牌 cardId 后 20 维特征不变；确定化只改克隆、不写原始局面。
- 结果：**全部 PASS，退出码 0**（对 v71 与 v72 候选均跑通）。

### 3.2 replay buffer 落盘与 resume（任务 2）

**问题**：`scripts/v71-rl-train.mjs` 的 replay buffer 仅在内存，进程结束即空，`--resume` 无法续跑。

**修复**：新建 `scripts/v72-rl-train.mjs`
- `state.json` 内含 `buffer:{vF,vY,pF,pActs,pPi}`；`--resume` 时恢复；缺缓冲的旧结构**向后兼容**重建空缓冲。
- 缓冲随检查点落盘，目录 `training/v72/rl/`；受控体积（state.json 约 11.6MB）。

**自检（训练一小段 → 停止 → resume）**：
- 首轮 80 局 / 4 workers 落盘：vF=1142、pF=1142，state.json 1.14MB；
- `--resume` 日志打印 `[resume] iter=1 cumGames=80 buffer vF=1142 pF=1142`；
- iter2 连续到 160 局，缓冲增长到 2135，history=2。**通过**；smoke 目录已清理。

### 3.3 真正多世界信念确定化（任务 3）

**修复**（`src/v5/v71-search.js`）：
- 从 expert 的 `determinizeHidden` 切到 `src/v5/belief.js` 的 `determinizeFromBelief`：仅依据公开已打出牌与张数推断后验，**不读取对手真实手牌/牌库/奥秘身份/英雄牌**。
- 多世界：每条世界线各自克隆、分别采样，叶子价值跨世界线平均；`opts.determinize='belief'|'expert'` 可切回。
- 隐藏信息合规自检见 3.1 测试脚本（篡改对手手牌后特征不变）。

**小规模对比（对 score，固定牌组/seed，双向换边，每配置 30 局）**：

| worlds | 对局 | 模型胜 | score 胜 | 平 | 胜率 | 耗时/局 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 30 | 4 | 25 | 1 | 0.150 | 255 ms |
| 2 | 30 | 4 | 25 | 1 | 0.150 | 344 ms |
| 4 | 30 | 4 | 25 | 1 | 0.150 | 567 ms |

- 小样本（CI 很宽），仅观察方向与代价：**未见多世界带来可见胜率增益**；worlds4 耗时翻倍。
- 探针：单线程无搜索 13.1 局/秒；搜索占比 worlds1 ≈5%、worlds2 ≈8%、worlds4 ≈14%；瓶颈是 score/mcts 陪练克隆 rollout，不是 belief 后验。
- **默认采用 worlds=2**（成本/鲁棒折中）；worlds4 不设为默认。

---

## 4. 续训统计（任务 4）

**配置**
- 热启动自 `training/v71/train/candidate.json`。
- 对手池采样：self 0.35 / random 0.15 / greedy 0.20 / score 0.20 / mcts 0.10。
- 搜索：depth 2、width 6、worlds 2、budget 5、puctC 1.25、determinize belief、searchRatio 0.04。
- 训练：valueCap 20000 / policyCap 10000 / recordRatio 0.4 / epochs 8 / batch 512 / lr 0.03 衰减 / l2 1e-4 / epsilon 0.08；timeBudget 2400s。

**逐轮历史**

| iter | 新增局 | 累计局 | avgReturn | vsQuick | vsPrev | vsScore | vsMcts | valueLogloss | policyLoss |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 50,000 | 50,000 | 0.31 | 0.06 | — | 0.12 | 0.25 | 0.68 | 1.85 |
| 2 | 50,000 | 100,000 | 0.31 | 0.06 | 0.50 | 0.12 | 0.28 | 0.66 | 1.77 |
| 3 | 50,000 | 150,000 | 0.31 | 0.16 | 0.50 | 0.06 | 0.25 | 0.64 | 1.91 |
| 4 | 50,000 | 200,000 | 0.31 | 0.06 | 0.50 | 0.12 | 0.19 | 0.62 | 1.83 |

- 整体吞吐 91.12 局/秒；elapsed 2215s 时在 iter4 检查点干净收尾；iter5 批次未在预算内完成检查点，其部分对局未计入 cumGames。
- **vsPrev 四轮恒为 0.50**，与 v70/v71 记录的平台期一致，未见跨代提升。

---

## 5. 独立评测（1000 局/对手，双向换边，隐藏信息）

评测脚本：`scripts/v71-eval.mjs`；产物在 `training/v71/eval/`（非 v72 目录，便于追溯）。

### 5.1 v72 候选 — MLP 策略头（`v72-candidate.json`，`policyModelUsed=true`，MLP 1442 参数）

| 对手 | 胜-负-平 | 胜率 | Wilson 95% CI | 门槛 | 是否过线 |
| --- | --- | --- | --- | --- | --- |
| random | 436-527-37 | 0.4545 | [0.4239, 0.4855] | ≥0.90 | ✗ |
| greedy | 53-941-6 | 0.0560 | [0.0434, 0.0720] | ≥0.60 | ✗ |
| **score** | **21-976-3** | **0.0225** | **[0.0150, 0.0337]** | ≥0.50 | ✗ |
| mcts | 213-766-21 | 0.2235 | [0.1988, 0.2504] | ≥0.65 | ✗ |
| prev-model（部署 v6.5） | 18-981-1 | 0.0185 | [0.0118, 0.0289] | ≥0.55 且 CI 下界 >0.50 | ✗ |

### 5.2 v72 候选 — vModel(LR) 分支（`v72-candidate-vmodel2.json`）

| 对手 | 胜-负-平 | 胜率 |
| --- | --- | --- |
| random | 436-527-37 | 0.4545 |
| greedy | 53-941-6 | 0.0560 |
| score | 21-976-3 | 0.0225 |
| mcts | 213-766-21 | 0.2235 |
| prev-model | 18-981-1 | 0.0185 |

两分支结果几乎相同：在当前弱权重下，MLP 头与 LR 头的动作选择口径未拉开差距。

### 5.3 对照基线（部署权重，同脚本 100 局 smoke，证明评测脚本与陪练正常）

| 对手 | 部署权重胜率 |
| --- | --- |
| random | 0.96 |
| greedy | 0.63 |
| score | 0.52 |
| mcts | 0.755 |

同脚本下部署权重各分项明显强于候选，评测链路与陪练行为正常，候选偏弱不是脚本侧假象。

### 5.4 与 v71（修复后口径）对比

v71 候选在**修复前**的旧 eval（LR 误用）记录为 random 0.956 / greedy 0.585 / score 0.422 / mcts 0.783；切到真实 MLP 前向后，v71 候选重测（`diag-v71-replay.json`）为 random 0.445 / greedy 0.070 / score 0.050 / mcts 0.245。v72 续训后为 0.4545 / 0.056 / 0.0225 / 0.2235：**相对修复后的 v71 基本持平，score 与 mcts 略降，未见真实增益。**

---

## 6. 门禁结论

- 门禁阈值：random ≥0.90、greedy ≥0.60、score ≥0.50、mcts ≥0.65、prev ≥0.55 且 CI 下界 >0.50；每对手 ≥1000 局。
- 5 项检查全部 FAIL，`gate.replace=false`。
- 对部署 v6.5：胜率 1.85%，CI 下界 0.0118 远低于 0.50，**统计上显著弱于部署权重**（方向明确，非波动噪声）。
- **未生成 `training/v72/rl/deploy-ready.json`**（规则：通过门禁才写）。`src/v5/expert-weights.js` 保持 v6.5 原样。

---

## 7. 局限与未决问题（如实记录，未臆测修复）

1. **训练内对手分项与独立评测方向矛盾（根因未定位）**：trainer 内部记录我方胜 greedy 36652/3257、score 38443/1517、mcts 14568/5204（95%+），但独立评测同口径 bot 近零胜率。本报告**以独立评测为准**，训练内记录未被当作增益证据；该计数口径/陪练在 worker 内的行为差异列为待排查项。
2. **MLP 头梯度近零、基本未学动**：权重幅值对比 v71→v72，head20 wNorm 1.686→2.428、bias -0.615→-0.772；MLP 隐藏层 W1 范数两轮几乎不变（value 4.011 / policy 4.043），提示梯度 vanishing，策略头未有效更新；LR 适配器方向未泛化到独立评测。
3. **续训未跑满目标**：实际 200,000 新局（+v71 600k 谱系），未达 1M 局；timeBudget 内 iter5 未完成检查点。
4. **多世界未见增益**：在本候选/小样本上 worlds1/2/4 胜率相同，worlds4 耗时翻倍；默认 worlds2。
5. **候选弱权重下 MLP 与 LR 分支趋同**：是否还有动作选择/特征口径可改进，未深查。
6. **模型容量**：stateDim 20 / actionDim 16 / hidden 24，value 头 20→24→1 sigmoid，policy MLP 1442 参数；20 维手工特征对手牌/场面信息的压缩可能不足以支撑强策略（根因之一，本轮未扩特征/容量）。

---

## 8. 产物清单（绝对路径）

**代码改动 / 新建脚本**
- `D:\DSH\Future\kamidai\scripts\v71-eval.mjs`（改：MLP 真实前向、policyMode 修复、摘要字段与自检）
- `D:\DSH\Future\kamidai\src\v5\v71-search.js`（改：belief 多世界确定化、worlds/determinize 配置）
- `D:\DSH\Future\kamidai\scripts\v72-rl-train.mjs`（新建：buffer 落盘/resume、热启动、8 workers、对手池/搜索配置）
- `D:\DSH\Future\kamidai\scripts\v72-test-mlp-policy.mjs`（新建：MLP/搜索/隐藏信息可复现断言，支持 `--model`）
- `D:\DSH\Future\kamidai\scripts\v72-probe.mjs`（新建：吞吐/搜索占比探针）
- `D:\DSH\Future\kamidai\scripts\v72-worlds-compare.mjs`（新建：worlds1/2/4 对 score 小样本对比）
- `D:\DSH\Future\kamidai\scripts\v72-finalize-summary.mjs`（新建：汇总生成 summary.json）

**训练 / 评测产物**
- `D:\DSH\Future\kamidai\training\v72\rl\state.json`（含 replay buffer、history、opp 记录）
- `D:\DSH\Future\kamidai\training\v72\rl\candidate.json`（v72 候选，可反序列化、0 NaN、MLP 1442 参数）
- `D:\DSH\Future\kamidai\training\v72\rl\checkpoint-iter-1.json` … `checkpoint-iter-4.json`
- `D:\DSH\Future\kamidai\training\v72\rl\summary.json`（汇总：配置/历史/评测/门禁/备注）
- `D:\DSH\Future\kamidai\training\v72\rl\worlds-compare.json`
- `D:\DSH\Future\kamidai\training\v71\eval\v72-candidate.json`（MLP 分支 1000 局评测）
- `D:\DSH\Future\kamidai\training\v71\eval\v72-candidate-vmodel2.json`（vModel 分支 1000 局评测）
- 诊断回放：`diag-v71-replay.json`、`diag-v71-vmodel.json`、`diag-v71-vmodel2.json`、`diag-deployed.json`（保留可追溯）

**文档**
- `D:\DSH\Future\kamidai\docs\v72-training-report.md`（本报告）
- v71 既有报告保留：`docs/v71-training-report.md`、`docs/v71-training-diagnosis.md`

---

## 9. 校验命令与结果

| 命令 | 结果 |
| --- | --- |
| `node --check scripts/v71-eval.mjs` | OK |
| `node --check scripts/v72-rl-train.mjs` | OK |
| `node --check scripts/v72-probe.mjs` | OK |
| `node --check scripts/v72-worlds-compare.mjs` | OK |
| `node --check scripts/v72-finalize-summary.mjs` | OK |
| `node --check scripts/v72-test-mlp-policy.mjs` | OK |
| `node --check src/v5/v71-search.js` | OK |
| `node --check src/v5/v71-model.js` | OK |
| `node scripts/v72-test-mlp-policy.mjs --model training/v72/rl/candidate.json` | 全部 PASS，退出码 0 |

> 说明：所有 Node 命令执行前均设置 `$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'`。
