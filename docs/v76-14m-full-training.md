# v7.6 · 14M 全量多 epoch 训练记录（`V75PlusNet`）

> **当前状态**：
> - **v1（tag=`14m-full`，6.03M 决策 / 69 分片）已完成**，早停于 ep3，best=ep1（score 0.6132）；ep3 策略 CE 爆炸属过拟合/过置信。
> - **v2（tag=`14m-full-v2`，10.23M 决策 / 117 分片）在 ep1 step~8000 后发散（trainLoss 0.873@6800 → 0.922@8000 → 4.57@9600 → 39.45@12000 → 112.47@14400），于 ep1 完成前中止**；日志归档 `train-14m-full-v2.diverged.log`，结构化证据 `v2-divergence.json`；无 val/checkpoint。
> - **v3（tag=`14m-full-v3`）已完成全部 6 epoch（总 11,988s，PID 12256 已退出）**：10.23M 决策 / 117 分片，lr 5e-5、wd 0.05、policySmooth 0.1、zLoss 1e-4；**best=ep5（score 0.60485，val CE 0.3874 / Top-1 99.38% / typeCE 0.0399 / typeTop1 99.83% / vLL 0.4349）**；ep6 CE 0.3880 / Top-1 99.40% / vLL 0.4348，composite 未超 ep5。完整 6 轮曲线见 `result-14m-full-v3.json` 与 `docs/v75-training-dashboard.md`。V77 表征训练已于 06:44 自动接续 GPU 启动。
>
> 状态以 `training/v75/scaling/dashboard.json` 与对应 `result-14m-full*.json` 为准；v2 段落保留为历史记录，v3 最终结果见 v7.7 报告 `training/v77-report.md`。
> 约束：本阶段只做离线监督（行为克隆 + 价值回归），未启动第二个 GPU 训练，未停止后台 fast pipeline / 监控 / 桌面助手。v3 前为抑制发散，`train14m_full.py` 增加了可选 `--z-loss`（默认 0，不影响旧结果）。

## 0. v1 前夜中断记录（历史事故，已被 v1 完成覆盖）

- 01:15–01:20 首轮训练跑到 ep1 step 9200/9421 后退出；守护脚本 `scripts/v76-keepalive.ps1` 把 `--resume` 作为无值标志传入，而 trainer 侧 `--resume` 为 `type=int`，argparse 报 `argument --resume: expected one argument`，每次续跑即崩溃。首轮 traceback 被重启重定向覆盖，未留痕。
- 后续 v1 已由主控重新启动并跑完（见第 1 节）；该 keepalive 参数 bug 仅作历史记录，未代为修改脚本。

## 1. v1 训练配置（tag=`14m-full`，已完成）

| 项 | 值 |
| --- | --- |
| 模型 | `V75PlusNet`（14M 级 Transformer 策略-价值网络，`training/v75/scaling/model14m.py`） |
| 可训练参数 | **13,745,807** |
| 训练样本 | ~6,029,594 决策 / ~103,500 局（69 个紧凑分片 `data-scale/*.npz`） |
| 验证划分 | 4 个分片 `[0, 23, 45, 68]`，其中 `gidh%5==0` 整局 holdout（val n=68,726） |
| epochs | 上限 8（早停 patience 2，实际 3 轮停） |
| batch | 512 |
| 优化器 | AdamW，权重衰减 1e-4 |
| 学习率 | 2e-4，逐 epoch 余弦退火（min_lr=0.1×lr）；首 500 步 warmup |
| 早停指标 | `score = CE + 0.5 × valueLogloss`；连续 2 轮无改善停 |
| 辅助损失权重 | value 0.5 / deck 0.2 / bag 0.1 |
| 精度 | bf16 autocast；梯度裁剪 1.0 |
| 教师 | HsSim hidden greedy 全决策公开观测（0 泄漏；对手手牌内容不入特征） |

### v1 每轮指标（holdout n=68,726）

| epoch | samples/s | trainLoss | trainNLL | trainValueLoss | val CE | val Top-1 | val typeCE | val typeTop1 | val valueLL | GPU 均值% | P95% | 显存峰值 MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1（best） | 4,724.8 | 0.8009 | 0.4306 | 0.4391 | **0.3761** | **0.9735** | **0.0247** | **0.9911** | **0.4742** | 58.85 | 76.0 | 4,734.0 |
| 2 | 4,858.5 | 0.6586 | 0.3577 | 0.3582 | 0.3530 | 0.9832 | 0.0195 | 0.9940 | 0.6982 | 59.14 | 75.0 | 5,034.0 |
| 3 | 4,046.4 | 1.8159 | 1.4788 | 0.4037 | 7.1217 | 0.9639 | 2.9674 | 0.9881 | 0.4776 | 55.35 | 72.0 | 4,579.0 |

- **best**：第 1 轮，score=0.6132，val CE 0.3761 / Top-1 0.9735 / typeCE 0.0247 / typeTop1 0.9911 / vLL 0.4742；权重 `weights-14m-full-best.pt`，最新权重 `weights-14m-full.pt`；总耗时 3,223s，noImp=2，`done=true`。

### v1 成效分析

- **ep1 → ep2（策略改善、价值恶化）**：策略 CE 0.3761→0.3530、Top-1 0.9735→0.9832、typeCE 0.0247→0.0195；但价值 vLL 0.4742→0.6982（+0.224），价值头随策略拟合被拖累，与 v7.5 6.87M 观察到的「共享表示稀释价值回归」一致。
- **ep3（策略过拟合/过置信爆炸）**：训练侧 NLL 反弹至 1.4788、trainTypeCE 0.5719；val CE 7.1217、typeCE 2.9674 爆炸；Top-1 仍 0.9639（argmax 方向未崩，但 logits 过置信/错配使交叉熵失真）；vLL 0.4776 回到 ep1 水平。早停 noImp=2 触发。
- **小结**：best 仍是 ep1；v1 在 ep2 后进入过拟合/过置信，价值头未同步改善。策略侧 ep2 的离线 Top-1 提升伴随价值恶化，不能视为整体提升。

## 2. v2 训练配置（tag=`14m-full-v2`，ep1 发散已中止 · 历史记录）

> 02:23 启动；ep1 step~8000 后发散（loss 0.873→0.922→4.57→39.45→112.47，@step 6800/8000/9600/12000/14400），于 ep1 完成前中止，无 val/checkpoint。日志归档 `train-14m-full-v2.diverged.log`，证据 `v2-divergence.json`。随后已 fresh 启动 **v3**（lr 5e-5 / wd 0.05 / policySmooth 0.1 / zLoss 1e-4 / 6 epoch），结果见 `result-14m-full-v3.json`。

| 项 | 值 | 相对 v1 的改动 |
| --- | --- | --- |
| 训练样本 | ~10,227,843 决策 / ~175,500 局（117 分片） | 样本量约 1.7×，局数约 1.7× |
| 验证划分 | 6 个分片 `[0, 23, 46, 70, 93, 116]`，`gidh%5==0` 整局 holdout | val 分片 4→6 |
| epochs | 6 | 上限 8→6 |
| batch | 512 | 不变 |
| 学习率 | 1.5e-4 | 2e-4→1.5e-4（降 lr 抑制过拟合） |
| 权重衰减 | 0.02 | 1e-4→0.02（强正则） |
| dropout | 主干 0.15；价值头 dropout 0.2 | v1 主干 0.1、价值头无独立 dropout |
| 标签平滑 | policy 0.05、value 0.05 | v1 无标签平滑 |
| 辅助权重 | value 0.4 / deck 0.05 / bag 0.02 | 0.5/0.2/0.1 → 0.4/0.05/0.02（辅助头大幅降权） |
| 早停 | patience 2，best=`CE+0.5×vLL` | 不变 |

### v2 每轮指标（已中止 · 发散，无 val/checkpoint）

| epoch | samples/s | trainLoss | trainNLL | trainValueLoss | val CE | val Top-1 | val typeCE | val typeTop1 | val valueLL | GPU 均值% | 显存峰值 MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| — | — | — | — | — | ep1 未完成即发散，未触发 epoch 末评测，无 val 数字 | — | — | — | — | — | — |

发散轨迹（`v2-divergence.json`）：trainLoss step7200 0.8774 → step8000 0.9218 → step8400 1.2223 → step9600 4.5746 → step12000 39.4525 → step14400 112.4663（NLL 112.1682）；last checkpoint 未保存。

## 2B. v3 训练配置（tag=`14m-full-v3`，运行中 · ep1 val 已落盘，尚不计入达标）

> 03:22 fresh 重启（pid 12256，前一进程短暂退出后由侧方重启；日志已重置，从头开始）；ep1 步序见 `dashboard.json` 的 `runs.v3.live`。v3 相对 v2 进一步收紧：lr 5e-5、wd 0.05、policySmooth 0.1、zLoss 1e-4，其余沿用 v2 强正则。

| 项 | 值 | 相对 v2 的改动 |
| --- | --- | --- |
| 训练样本 | ~10,227,843 决策 / ~175,500 局（117 分片） | 不变 |
| 验证划分 | 6 个分片 `[0, 23, 46, 70, 93, 116]`，`gidh%5==0` 整局 holdout | 不变 |
| epochs / batch | 6 / 512 | 不变 |
| 学习率 | **5e-5** | 1.5e-4 → 5e-5（进一步压 lr 防发散） |
| 权重衰减 | **0.05** | 0.02 → 0.05 |
| dropout | 主干 0.15；价值头 dropout 0.2 | 不变 |
| 标签平滑 | policy 0.1、value 0.05；zLoss 1e-4 | policySmooth 0.05→0.1，新增 zLoss 1e-4 |
| 辅助权重 | value 0.4 / deck 0.05 / bag 0.02 | 不变 |
| 早停 | patience 2，best=`CE+0.5×vLL` | 不变 |

### v3 每轮指标（运行中，后续轮次待落盘）

| epoch | samples/s | trainLoss | trainNLL | trainValueLoss | val CE | val Top-1 | val typeCE | val typeTop1 | val valueLL | GPU 均值% | 显存峰值 MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ep1 | — | — | — | — | 0.4260 | 0.9756 | 0.0514 | 0.9925 | 0.4553 | — | — |

## 3. 对照基线（不同 holdout / 口径，仅作量级参照）

| 模型 | 样本 | CE | 动作 Top-1 | typeCE | typeTop1 | valueLL | 备注 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 14M `V75PlusNet`（1M 1epoch，`weights-14m-1m-e1.pt`） | 20,000 val 子集 | 0.4439 | 0.9462 | 0.0557 | 0.9801 | 0.4714 | 1M 训练子集，20k val 子集 |
| **v1 best ep1（`weights-14m-full-best.pt`）** | 68,726 整局 holdout | 0.3761 | 0.9735 | 0.0247 | 0.9911 | 0.4742 | 6.03M 全量，4 分片 holdout |
| 旧 20 维 MLP `baseline20` | 20,000 | — | — | 0.2111 | 0.9086 | 0.5511 | 同 1M 子集训练对照 |
| v7.5 6.87M `V75Net` | 24,192 / 409 局 | 0.7907 | 0.8166 | 0.1711 | 0.9348 | 0.6019 | 不同 holdout，仅量级参照 |

口径提醒：
- v1/v2 的 val 是整局 holdout，14M-1M-e1 的 val 是 20k 随机子集，**两者不是同一划分**，CE/valueLL 不能直接画等号。
- 类型粒度（16 动作槽）与动作粒度（最多 64 个具体合法动作）不可直接比较；上表 CE 为动作粒度，typeCE/typeTop1 为类型粒度。

## 3A. L1 对局门禁结果（候选 vs v6.5 锚点，1104 局/轮）

| 权重 | 局数 | 胜/负 | 胜率 | Wilson 95% CI | 配对 bootstrap Δ (CI95) | 判定 | 归因 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 14m-1m-e1 | 1104 | 473/631 | 42.84% | [0.3995, 0.4578] | -0.1431 [-0.2011, -0.0833] | reject | 胜率 < 0.5（门槛 0.55 / Wilson 下界 0.5） |
| 14m-full-best | 1104 | 477/627 | 43.21% | [0.4031, 0.4615] | -0.1359 [-0.1920, -0.0779] | reject | 胜率 < 0.5；符号检验 477 胜 / 627 负 |

- 两轮均未过门禁：配对 bootstrap 均值差为负且 CI 不含 0，候选相对锚点落后；全量 best 较 1M 首轮仅小幅提升（42.84%→43.21%），未达门槛。
- **L2（多局胜率/搜索门禁）**：未开展，阻塞原因——L1 尚未通过，无候选权重进入 L2 评估。
- **L3（线上梯度）**：未开展，需先通过 L1/L2 门禁。
- 数据源：`training/v75/eval/l1/curve.json`、`l1-summary.json`；后续 `training/v77/l1-root/` 若存在将并入监控。

## 4. GPU 与吞吐证据

- 设备：NVIDIA GeForce RTX 5080 Laptop（16GB）；torch 2.10.0+cu128。
- v1 三轮：吞吐 4,724.8 / 4,858.5 / 4,046.4 samples/s；GPU 均值 58.85 / 59.14 / 55.35%，P95 76 / 75 / 72%，峰值 82%；显存峰值 4.7–5.0GB，余量充足。
- 基准（`bench14m.json`，batch 512）：训练 4,654.7 samples/s、前向 18,540.4 samples/s、峰值分配 2,573.1MB、GPU 均值 90.8% / 峰值 92.0%。
- 对照 v7.5 慢路径 DataLoader（351.3 samples/s、GPU 5.65%），流式分片 + 大 batch 显著提升了 GPU 利用率；v1 稳态 GPU 均值约 55–59%，分片加载间隙仍有波动。

## 5. 局限（如实标注）

1. **仍是离线 L0 + L1 未过**：当前离线数字只反映 greedy 教师行为克隆 + 终局回报价值回归；L1 两轮对局均 reject（见 3A），**L2（搜索/多局胜率门禁）、L3（线上梯度）均未开展**，不能据此宣称在线强度。
2. **教师强度有限**：轨迹来自 greedy 自对弈，未接入 score / v74 强策略蒸馏；模型上限受教师约束。
3. **价值监督噪声**：终局胜负回报稀疏且含 greedy 轨迹偏差；价值头与策略头共享 Transformer 状态表示，策略拟合可能稀释价值回归（v1 ep2 价值恶化、v7.5 6.87M 价值头弱于基线均印证）。
4. **辅助头覆盖窄**：卡组后验只覆盖本数据 24 个 ID；文本为哈希袋 + 属性嵌入，未用预训练语言模型。
5. **样本规模**：v3 为 10.23M 决策 / 17.55 万局；100M 常驻训练（`training/v71/solo/status.json`）累计约 72.19M 局、约 533 g/s，距 1.0 目标（1000w 局级）仍差约一个数量级；本训练未做 on-policy 强化。
6. **未做概率校准**：策略分布直接来自指针头 softmax，价值为 sigmoid 输出，未拟合温度/校准曲线。

## 6. 下一步调参建议（按 v1 暴露的症状）

- **价值头仍偏弱**（vLL 高于基线或逐轮回升）：
  - 价值头独立学习率（1.5×–2× 主干）；v2 已把价值权重降到 0.4，若 vLL 仍差可再评估价值头解耦（独立 value Transformer/MLP 层）。
  - 引入中期局面评估回报（分阶段终局/场面优势），降低终局标签噪声。
- **策略过拟合/过置信**（v1 ep3 CE 爆炸）：v2 已加 dropout 0.15 / 价值头 dropout 0.2 / wd 0.02 / 标签平滑 0.05 / 降 lr；若 v2 仍出现 trainNLL 反弹而 val CE 升，再缩 epoch、提前早停或补更强教师轨迹。
- **辅助头拖累主干**：v2 已将 deck/bag 降到 0.05/0.02；若仍拖累可先冻结辅助头只训策略+价值。
- **吞吐**：若 GPU 利用率长期低于 70%，优先排查分片加载/CPU 预处理，而非再加模型；当前 batch 512 已接近显存与效率甜点区。

## 7. 诊断产物

best 权重落盘后，由 `training/v75/scaling/diagnostics/diagnose.py` 在离线 holdout 上产出（不抢 GPU，默认 CPU + 子采样）：

- `value-bins.json`：预测价值分桶（0.1 区间）、各桶样本数/平均目标/平均预测、Brier、logloss、ECE；
- `type-confusion.json`：动作类型混淆矩阵、逐类型 precision/recall、整体类型准确率；
- `summary.json`：诊断配置、样本量、核心价值/类型指标。

看板与诊断路径：`training/v75/scaling/dashboard.json`、`training/v75/scaling/diagnostics/`；看板文档：`docs/v75-training-dashboard.md` 的 v7.6 区块。

### v1 best 离线诊断结果（20k 子采样，CPU，`weights-14m-full-best.pt`）

| 指标 | 值 | 说明 |
| ---: | ---: | --- |
| 样本量 | 20,000 | v1 holdout 子采样（全量 val 68,726） |
| 价值 Brier | 0.17038 | 二分类 Brier，越低越好 |
| 价值 logloss（子采样） | 0.52008 | 全量 val vLL 0.4742；子采样划分不同，仅作量级参照 |
| 价值 ECE | 0.04796 | 预期校准误差 |
| 类型准确率 | 0.9920 | 16 槽动作类型 |

- **价值校准**：两端偏过置信——0.9–1.0 桶目标 0.9193 / 预测 0.9697，0.8–0.9 桶目标 0.7466 / 预测 0.8507；低分区 0.0–0.1 桶目标 0.0828 / 预测 0.0332。中段（0.4–0.7）预测与目标接近。整体 ECE 0.048，价值头方向可用但概率偏极端，后续可加温度校准。
- **类型混淆**：逐类型 precision/recall 多数 ≥0.97，类型准确率 0.992；未见集中混淆类型。

> 注：子采样 vLL 0.520 与全量 val 0.4742 不可直接画等号；诊断脚本固定读 v1 `result-14m-full.json` 的 val 分片，v2 best 落盘后需指定 `--weight` 重跑。
