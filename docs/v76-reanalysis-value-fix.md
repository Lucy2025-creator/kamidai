# KAMIDAI v7.6 · Reanalysis 价值头修复（value logloss 恶化诊断与对比）

> 接续 `docs/v75-data-reanalysis.md`。v75 三轮 reanalysis 的 value logloss 逐轮恶化（0.632 → 0.728 → 0.814）。本文记录诊断结论、修复改动、修复前后逐轮实测对比，以及在线标签采集管线的接入方式。
>
> 口径原则：所有指标均为留出集（holdout 3,361 例）真实评测数字，带 bootstrap 95% CI；未达到的目标如实标注，不以候选域名或空壳样本充数。

## 1. 范围与未触碰目录

本次只新增/修改以下文件（不覆盖 v75 原始产物）：

| 路径 | 职责 |
| --- | --- |
| `scripts/v76-reanalysis-value-fix.py` | 价值修复 reanalysis 训练（三轮、终局锚定、正则、对比落盘） |
| `training/v75/reanalysis-gpu/v76-value-fix-summary.json` | 修复前后对比、三轮指标、诊断、GPU 采样、局限 |
| `training/v75/reanalysis-gpu/v76-value-fix-curve.json` | 逐 epoch 曲线 |
| `training/v75/reanalysis-gpu/v76-value-fix-weights-round{1,2,3}.{pt,json}` | 三轮权重（`.pt` 不入 git，`.json` 为只读数值） |
| `docs/v76-reanalysis-value-fix.md` | 本文档 |

**未触碰**（后台任务 / 其他子智能体在用）：`training/v75/scaling/`、`training/v75/net/`、`.tmp/v74-fast/`、`training/v75/eval/`、`training/v75/loop/`、`training/v75/train/`。后台 14M 全量训练与 fast pipeline（HsSim）本轮**未停止、未重启**。

## 2. 诊断过程

### 2.1 视角与符号核对（排除项）

数据源：`.tmp/v75-data/dataset-v75.jsonl`（16,809 条 / 2,000 局 / 159,165 决策）。

- `winner`（1/2）与 `winnerSide`（player/opponent）一致率 **16,809 / 16,809**，无错配。
- 价值为**行动方视角**（actor-perspective）：行动方胜=1、负=0、平=0.5；与 `training/v75/net/data.py` 的 `value = 1.0 if winner_side == actor_side else 0.0` 口径一致。
- 标签平衡：行动方胜 9,031 / 负 7,389 / 平 389；行动方为 player 9,767、opponent 7,042。

**结论**：视角切反、回报符号取反、标签错位这三类常见错误在本数据集上不成立。

### 2.2 价值自举漂移（主因）

v75 脚本在 R2/R3 把**教师价值**设为 `0.5 × 模型自身预测价值 + 0.5 × 候选叶值`。问题：

1. 模型自己的预测被回灌为监督目标，形成自举闭环：模型预测偏离终局标签 → 教师目标随之偏离 → 价值头继续拟合偏离值 → 逐轮放大，vLL 单调爬升。
2. 候选叶值来自 1-ply 候选价值，盘面很浅、常为 0，混入后进一步引入噪声。
3. 价值头在小样本（16.8k）上同时承担策略正则与价值回归，缺少显式 weight decay 与 dropout 约束。

### 2.3 其他排查项

- **正则/过拟合**：v75 仅在网络结构上无显式 dropout / weight decay；本轮补上 AdamW weight decay `1e-4` 与价值头 Dropout `0.2`。
- **teacher 质量**：策略教师先验来自候选价值 softmax / PUCT 访问计数，价值教师此前混了模型自身预测；修复后价值教师只取终局标签。
- **自举漂移**：见 2.2，是 vLL 三轮单调爬升的直接原因。

## 3. 修复改动

| 项 | v75（修复前） | v76（修复后） |
| --- | --- | --- |
| 价值监督目标 | R2/R3 = 0.5×模型自身价值 + 0.5×叶值 | 全程终局行动方胜负 `y`（胜 1 / 负 0 / 平 0.5），**不混入模型自身预测** |
| PUCT 叶值 | 缺失叶值记 0 | 缺失回退终局 `y`；根价值基线=`y`，无自举；候选叶值只服务策略先验探索 |
| 正则 | 无显式 weight decay / dropout | AdamW weight decay `1e-4`；价值头 Dropout `0.2`；留出集逐 epoch 评测 |
| 评测 | 末轮指标 | 逐 epoch 留出集 Top-1 / CE / vLL / 一致率 + bootstrap 95% CI |

训练配置：rounds=3，holdout=0.2（train 13,448 / holdout 3,361），epochs=10，lr=3e-3，batch=512，hidden=128，seed=20261221；状态 32 维、动作 23 维。

## 4. 修复前后逐轮对比

数字取自 `v75/reanalysis-gpu/summary.json`（before）与 `v76-value-fix-summary.json`（after）；holdout n=3,361。

### 4.1 总表

| 轮次 | 指标 | 修复前 v75 | 修复后 v76 | Δ（after−before） |
| --- | --- | --- | --- | --- |
| R1（1-ply） | Top-1 | 0.5502 | 0.5257 | −0.0245 |
| | CE | 1.9758 | 1.9886 | +0.0128 |
| | **value logloss** | **0.6318** | **0.5295** | **−0.1022** |
| | 一致率 | 0.5458 | 0.5183 | −0.0275 |
| R2（PUCT16/w2） | Top-1 | 0.5117 | 0.4677 | −0.0440 |
| | CE | 1.9105 | 1.9281 | +0.0177 |
| | **value logloss** | **0.7280** | **0.5215** | **−0.2064** |
| | 一致率 | 0.5257 | 0.4659 | −0.0597 |
| R3（PUCT32/w3） | Top-1 | 0.5737 | 0.5528 | −0.0208 |
| | CE | 1.8609 | 1.8787 | +0.0177 |
| | **value logloss** | **0.8144** | **0.5220** | **−0.2924** |
| | 一致率 | 0.5379 | 0.4662 | −0.0717 |

### 4.2 价值曲线（vLL，越低越好）

| 轮次 | v75 修复前 | v76 修复后 |
| --- | --- | --- |
| R1 | 0.6318 | 0.5295 |
| R2 | 0.7280 | 0.5215 |
| R3 | 0.8144 | 0.5220 |

- **修复前**：vLL 三轮单调爬升 +0.183，自举漂移逐轮放大。
- **修复后**：vLL 三轮稳定在 ~0.52（0.5295 / 0.5215 / 0.5220），不再爬升；R3 相对 R1 微降 0.0075。
- vLL 95% CI（v76）：R1 [0.5142, 0.5471]、R2 [0.5051, 0.5396]、R3 [0.5054, 0.5396]，三轮区间重叠，说明价值头已收敛到平稳水平。

### 4.3 判读（诚实口径）

- 价值目标修复后，**价值头恶化趋势被消除**，R3 的 vLL 改善幅度最大（−0.2924），与自举漂移在后续轮次放大的判断一致。
- 策略侧 Top-1 / CE 略有回落（Top-1 下降 0.02–0.04，CE 上升约 0.013–0.018）：移除了模型自身价值对策略先验的回灌后，策略教师不再被自举预测强化；这是去除自举后的预期代价，策略判别力仍受限于轻量动作编码（见第 6 节局限）。
- 策略一致率（预测动作 vs 记录所选动作）同步回落 0.03–0.07，方向与 Top-1 一致。

## 5. GPU 与耗时证据

三轮总墙钟 665.9s（与 14M 训练共享 GPU）。GPU 采样 1,060 次：

| 项 | 值 |
| --- | --- |
| 利用率均值 / 峰值 | 71.27% / 90.0% |
| 显存均值 / 峰值 | 4,946 MiB / 5,611 MiB |

> 说明：采样器读取的是整卡利用率，14M 训练同时驻留 GPU，因此该利用率包含主训练负载，无法拆出本脚本单进程占用；显存峰值 5.61GB / 16.3GB，留有约 10.7GB 余量。

## 6. 局限与待复验

1. 动作编码仍是公开轻量特征，未做卡牌身份嵌入；策略判别力受限，策略 Top-1 回落部分受此影响。
2. PUCT 叶值来自 1-ply 候选价值，未做真实克隆世界线多回合 rollout。
3. 样本规模 16.8k，价值头在小样本上仍可能过拟合；**需在 10M 级 scaling 数据上复验**价值头平稳性。
4. 本轮只重跑了 3 轮；更长课程、更多代际的价值稳定性需后续轮次确认。

## 7. 复现命令

```powershell
# 价值修复 reanalysis（三轮，默认配置）
.tmp/torch-cuda-venv/Scripts/python.exe scripts/v76-reanalysis-value-fix.py --rounds 3 --epochs 10

# 产物
#   training/v75/reanalysis-gpu/v76-value-fix-summary.json
#   training/v75/reanalysis-gpu/v76-value-fix-curve.json
#   training/v75/reanalysis-gpu/v76-value-fix-weights-round{1,2,3}.{pt,json}
```

## 8. 在线产局可选公共观测标签采集（接入说明）

独立脚本 `scripts/v76-online-label-collect.mjs`，**不改动**在跑的 `v75-collect-data.mjs` 与 fast pipeline 进程文件：

- **采集内容（0 泄漏）**：公开状态（`obs.self` / `obs.opponent` 公开场面）+ 合法动作集 `legalActions` + 所选动作 `actionIndex / chosenAction` + 终局胜负 `winner / winnerSide` + 回合 / 牌组。
- **不采集**：对手隐藏手牌、牌库、奥秘身份；原始 `truth` sidecar 读完即删；落盘前经 `auditRecord` 递归扫描禁止键与对手隐藏数组，命中即标记 `clean=false`。
- **纯函数可挂载**：`buildPublicRecord(obs, gameMeta, policy)` 与 `auditRecord(rec, pathPrefix)` 导出为无副作用纯函数，供 fast pipeline 下一轮以可选开关调用。
- **启用方式**：产局进程照常跑 HsSim hidden；下一轮在回合结束后透传 `--obs-out / --games-out` 到临时目录，再以可选 `--label-out` 调用本脚本剥离/审计/追加；不传 `--label-out` 时行为与现状完全一致，不写标签文件。
- **独立验证**：`node scripts/v76-online-label-collect.mjs --games 1000 --procs 4 --workers 4 --label-out .tmp/v76-online-labels/labels.jsonl`，审计结果写 `.tmp/v76-online-labels/label-audit.json`。
