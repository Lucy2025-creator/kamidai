# KAMIDAI v7.8 · Reanalysis 10M 复验与 vLL 逐轮上升诊断

> 生成时间：2026-12-21（CST）。数据源：`training/v75/scaling/data-scale/*.npz`（10,227,843 决策 / 175,500 局 / 117 分片）。
> 约束：未停改 V77 训练、HP 训练、5 个 fast HsSim、monitor；复验默认 CPU 2 线程，不抢在跑 GPU；未 push、未发布。

## 1. 结论速览

- **v76 训练侧不存在新的价值自举漂移**：v76 修复脚本价值目标全程锚定终局行动方胜负 y（胜 1 / 负 0 / 平 0.5），教师价值未混入模型自身预测。
- **harness 里 R1→R3 vLL 上升（1.1634→1.8272→2.3937）主要是特征重建失配 + 后段 checkpoint 更过拟合**，不是生产价值头在真实数据上回归；v76 raw 特征留出集 vLL 三轮基本持平（0.5295 / 0.5215 / 0.5220）。
- **从零探针（价值锚定终局 y + Dropout 0.2 + wd 1e-4 + 整局划分）在 5000 样本上 vLL 逐轮下降**：0.6880→0.5674，`systematicRise=False`，验证锚定口径本身不会带来逐轮恶化。
- 20k 子集复验完成；**10M 全量已在 GPU 跑完**（见第 10 节，10,227,843 决策），未把子集数字冒充 10M 结论。

## 2. 诊断：vLL 逐轮上升的根因

### 2.1 v76 训练侧代码核对（`scripts/v76-reanalysis-value-fix.py`）

- `teacher_round1` / `puct_teacher` 末行均为 `v_list.append(s['y'])`：价值目标 = 终局 y，根价值基线回退终局 y，**无模型自价值回灌**。
- 价值损失：`-(vt*log(v)+(1-vt)*log(1-v))`，`vt` 即终局 y；优化器 AdamW `weight_decay=1e-4`，价值头 `Dropout(0.2)`，梯度裁剪 5.0。
- v75 修复前的漂移（0.632→0.728→0.814）主因是 R2/R3 教师价值 = 0.5×模型自价值 + 0.5×叶值；v76 已移除该回灌。

### 2.2 v77 复验 harness 的特征重建失配

复验脚本从 npz 紧凑张量重建 32 维场面 + 23 维动作特征，与 v76 训练时的 raw 特征存在结构性偏差：

- **对手块顺序不一致**：v76 raw `side_features` 每侧 16 维为 `hp/armor/mana/baseMana/fatigue/handCount/deckCount/secretCount/boardSize/atk/hp/taunt/divine/frozen/quests/locs`；npz 对手侧只暴露 `hp/armor/handCount/deckCount/secretCount`，缺 `mana/baseMana/fatigue`，`quests/locs` 维补 0，重建块把张数维放到了 v76 期望 mana/baseMana/fatigue 的位置。
- **动作类型映射损失**：引擎动作类型按 vocab `ACTION_TYPES` 映射到 `TYPE_ORDER`，未知名归入 `OTHER`；目标/来源身份用卡牌 id 回查。
- **后段 checkpoint 更过拟合**：v76 三轮在同一模型上续训 30 epoch，R3 权重对 raw 特征更自信；在重建失配特征上，过度自信的预测会被 BCE 放大成更高 vLL。这解释了 harness 内 vLL 随轮次上升，而 raw 留出集 vLL 持平。

### 2.3 判定

| 证据 | 指向 |
| --- | --- |
| v76 代码：价值目标终局 y，无自举 | 生产训练无新漂移 |
| v76 raw 留出 vLL 0.5295/0.5215/0.5220 持平 | 真实数据上价值头未恶化 |
| harness 重建特征缺维/错位，R1→R3 vLL 1.16→2.39 | 失配 + 过拟合放大 |
| 从零探针锚定 y，vLL 0.688→0.567 单调下降 | 锚定口径本身稳定 |

## 3. 修复口径（已落到探针训练）

探针模型 `PolicyValueNet`（hidden 128），在 npz 重建特征上从零训练：

- 价值头全程锚定终局行动方胜负 y（胜 1 / 负 0 / 平 0.5），不混入模型预测；
- 价值头 `Dropout(0.2)`，AdamW `weight_decay=1e-4`，梯度裁剪 5.0；
- 策略/价值分离：策略损失 = chosen 动作 NLL，价值损失 = BCE，熵正则 −0.02；
- 按 `gameId` 整局划分 train/holdout，同局决策不跨集；
- 早停：holdout vLL 连续 2 轮不降即停（本轮 6 轮未触发）。

## 4. 5000 样本复验结果（主 summary）

采样 5,000（train 3,978 / holdout 1,022，by-gameId），CPU 2 线程。

### 4.1 v76 三轮权重在重建特征上的评测（checkpoint eval）

| 轮次 | n | vLL | Top-1 | CE |
| ---: | ---: | ---: | ---: | ---: |
| R1 | 1000 | 1.1634 | 0.5090 | 1.5681 |
| R2 | 1000 | 1.8272 | 0.4940 | 1.7834 |
| R3 | 1000 | 2.3937 | 0.5030 | 1.8992 |

### 4.2 从零探针逐 epoch（价值锚定终局 y）

| epoch | trainLoss | vLL | Top-1 | CE |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 2.0875 | 0.6880 | 0.5900 | 1.3436 |
| 2 | 1.9406 | 0.6696 | 0.6027 | 1.2959 |
| 3 | 1.8655 | 0.6276 | 0.6096 | 1.2639 |
| 4 | 1.8050 | 0.5915 | 0.6164 | 1.2483 |
| 5 | 1.7667 | 0.5763 | 0.6233 | 1.2373 |
| 6 | 1.7489 | **0.5674** | 0.6145 | 1.2363 |

`systematicRise=False`；best vLL 0.5674（ep6）。探针 Top-1 0.590→0.615，CE 1.344→1.236，策略与价值同向改善。

## 5. 20k 子集复验（checkpoint eval，吞吐测量）

采样 20,000（holdout 4,000），12 分片 × 2,000，CPU 2 线程：

| 轮次 | n | vLL | Top-1 | CE |
| ---: | ---: | ---: | ---: | ---: |
| R1 | 4000 | 1.1573 | 0.5152 | 1.5034 |
| R2 | 4000 | 1.8315 | 0.5148 | 1.7066 |
| R3 | 4000 | 2.3943 | 0.5212 | 1.8071 |

- 与 5000 样本一致：vLL 随轮次上升（harness 失配），Top-1 稳定在 0.515–0.521；20k 下 R1/R2/R3 CE 均低于 5000 样本，样本量增大后策略评测更稳。
- 结果存 `training/v77/reanalysis-validate/v77-reanalysis-summary.20k.json`；5000 探针主 summary 存 `v77-reanalysis-summary.json`。

## 6. 规模外推与 10M 全量状态

- 20k 在 CPU 2 线程、V77/HP/5×HsSim 同时争抢下约 3–4 分钟；按此吞吐外推（未实测，仅供排期）：
  - **1M 子集 ≈ 3h**（CPU 2 线程，争抢态）；
  - **10M 全量 ≈ 29h**，本轮不跑。
- 瓶颈：特征重建在 Python 内逐候选动作循环，npz 解压后已一次性 `ascontiguousarray` 物化；模型前向很轻。提速方向：把动作特征向量化、或在 GPU 空闲时用 CUDA 跑大子集。
- **当前未跑 10M 全量**；任何对外数字均为 5000 / 20k 子集口径，不得标注为 10M 复验结论。

## 7. 口径限制（必须随结论一起引用）

1. vLL 绝对值**不可直比** v76 raw 基线（0.5295/0.5215/0.5220）：harness 重建特征缺维/错位，动作类型映射有损失。
2. npz `value` 为 uint8（胜 1 / 负 0），平局 0.5 落盘为 0；平局占比小（v76 raw 389/16809 ≈ 2.3%），影响有限但未单独校准。
3. 探针训练集仅数千样本，价值头判别力受限；Top-1 回升不代表生产策略已恢复到 v75 水平。
4. 策略 Top-1 找回 sweep（policy/value 损失权重 λ∈{1.0,1.5,2.0}、标签平滑 0.05）**未执行**；`--sweep` 为预留开关。

## 8. 脚本与产物

| 路径 | 作用 |
| --- | --- |
| `scripts/v77-reanalysis-validate.py` | npz 采样 / 特征重建 / v76 权重评测 / 从零探针训练（`--probe`） |
| `training/v77/reanalysis-validate/v77-reanalysis-summary.json` | 5000 样本主结果（含 probe 曲线与诊断） |
| `training/v77/reanalysis-validate/v77-reanalysis-summary.20k.json` | 20k 子集 checkpoint eval |
| `training/v75/reanalysis-gpu/v76-value-fix-weights-round{1,2,3}.{pt,json}` | v76 三轮权重 |
| `training/v75/reanalysis-gpu/v76-value-fix-summary.json` | v76 raw 留出基线 |

### 8.1 复跑命令

```powershell
cd D:\DSH\Future\kamidai
$py = ".tmp\torch-cuda-venv\Scripts\python.exe"

# 5000 样本 + 从零探针
& $py scripts/v77-reanalysis-validate.py --max-samples 5000 --max-files 10 --per-file 500 --device cpu --probe --probe-epochs 6

# 20k 子集（checkpoint eval，测吞吐）
& $py scripts/v77-reanalysis-validate.py --max-samples 20000 --max-files 12 --per-file 2000 --device cpu

# 1M 子集（GPU 低峰或 CPU 空档再跑；当前未执行）
& $py scripts/v77-reanalysis-validate.py --max-samples 1000000 --max-files 117 --per-file 9000 --device cpu
```

## 9. 未决项

- 策略 Top-1 找回 sweep：GPU 空闲时在 train 切片短训练，比较 Top-1 是否向 v75 基线回升且 vLL 不回到 0.63+。
- 重建特征对齐：补齐对手 mana/baseMana/fatigue、quests/locs 维，消除 harness 侧 vLL 虚高，使 checkpoint eval 可与 v76 基线直比。

## 10. full-10M 全量复验（GPU，2026-12-21，单独口径）

> 口径：`training/v75/scaling/data-scale/*.npz` 全量 **117 分片 / 10,227,843 决策**，与 5k / 20k 子集分文件、不混口径。
> 运行：RTX 5080 Laptop，CUDA venv，batch 1024；3 个独立分段子进程（seg 0/1/2）各跑 39 片，逐文件 mmap 读取、`del` + `gc.collect()` 释放；正式汇总仅在 `files=117 且 rows≥10,000,000` 校验通过后落盘。

### 10.1 v76 三轮固定权重在修正后重建特征上的全量评测

| 轮次 | n | vLL | Top-1 | CE |
| ---: | ---: | ---: | ---: | ---: |
| R1 | 10,227,843 | 0.6421 | 0.5870 | 1.4621 |
| R2 | 10,227,843 | 0.8352 | 0.5994 | 1.3958 |
| R3 | 10,227,843 | 1.0404 | 0.6013 | 1.3486 |

- 修正对手块错位（hp/armor/handCount/deckCount/secretCount 归位 v76 side_features 槽位）后，vLL 绝对值较旧 harness（1.16/1.83/2.39）回落，但 **R1→R3 仍系统性上升**。

### 10.2 全量从零探针（价值锚定终局 y，train 8,173,022 / holdout 20% by-gameId）

| epoch | trainLoss | vLL | Top-1 | CE |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 1.5970 | 0.5301 | 0.6700 | 1.0722 |
| 2 | 1.5774 | 0.5252 | 0.6692 | 1.0684 |
| 3 | 1.5726 | **0.5231** | 0.6706 | 1.0651 |

`systematicRise=False`；vLL 单调下降，best 0.5231。

### 10.3 特征重建误差 vs checkpoint 轮次效应（分离判定）

| 证据 | 口径 | vLL | 指向 |
| --- | --- | --- | --- |
| v76 raw 留出（真实特征） | R1/R2/R3 权重 | 0.5295 / 0.5215 / 0.5220（持平） | 生产价值头在真实数据上未恶化 |
| npz 重建特征·固定权重 | R1/R2/R3 权重 | 0.6421 / 0.8352 / 1.0404（上升） | 重建失配 + 后段 checkpoint 过拟合被 BCE 放大 |
| npz 重建特征·从零探针 | 全量 10.23M | 0.5301 → 0.5231（下降） | 锚定口径本身稳定，训练侧无自举漂移 |

**判定**：固定权重在重建特征上的 R1→R3 上升，是 npz 重建残差（对手 mana/baseMana/fatigue、双方 quests/locs 置 0，动作类型映射损失）与后段 checkpoint 更过拟合叠加的结果；**不是生产价值头回归，也不是价值自举**。

### 10.4 产物与复跑

| 路径 | 作用 |
| --- | --- |
| `training/v77/reanalysis-validate/full10m/v77-reanalysis-full10m.json` | 正式 full-10M 汇总（eval + probe，mergeOK=true） |
| `training/v77/reanalysis-validate/full10m/debug-seg{0,1,2}.json` | 分段原始聚合（含 _sumVll/_sumCe/_top1） |
| `training/v77/reanalysis-validate/full10m/debug-probe.json` | 全量探针曲线与配置 |
| `training/v77/reanalysis-validate/full10m/probe-weights.pt` | 全量探针 checkpoint |
| `scripts/v77-reanalysis-full10m.py` | 分段 eval / probe / merge 脚本 |

```powershell
cd D:\DSH\Future\kamidai
$py = ".tmp\torch-cuda-venv\Scripts\python.exe"
# 三段并发 eval（各 39 片）
& $py scripts/v77-reanalysis-full10m.py --mode eval --seg 0 --seg-count 3 --batch 1024
& $py scripts/v77-reanalysis-full10m.py --mode eval --seg 1 --seg-count 3 --batch 1024
& $py scripts/v77-reanalysis-full10m.py --mode eval --seg 2 --seg-count 3 --batch 1024
# 全量探针 + 合并
& $py scripts/v77-reanalysis-full10m.py --mode probe --batch 1024 --probe-epochs 3
& $py scripts/v77-reanalysis-full10m.py --mode merge
```

### 10.5 残差限制（随结论引用）

1. 对手 mana/baseMana/fatigue、双方 quests/locs 在 npz 中无来源，置 0；固定权重 vLL 绝对值不可直比 v76 raw 基线。
2. 动作类型 vocab→TYPE_ORDER 映射有损失，未知名归入 OTHER；Top-1 绝对值受此影响。
3. 探针为小模型（hidden 128），用于检验价值锚定口径稳定性，不代表生产策略强度。

