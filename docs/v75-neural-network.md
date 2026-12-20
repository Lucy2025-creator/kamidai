# v7.5 策略-价值网络（KAMIDAI v75 Policy-Value Network）

> 目标：用可学习的神经网络替换旧 20 维 LR / MLP 策略天花板，实现「卡牌编码 + 场面/手牌/历史集合编码 + 指针式动作打分 + 价值头 + 辅助头」的策略-价值模型；在固定 holdout 上与旧基线同口径对比，记录吞吐、GPU 利用率、曲线与 bootstrap 95%CI。
>
> 约束：全部新文件位于 `training/v75/` 与 `scripts/v75-*`；未修改 `src/`、`scripts/v74-fast-pipeline.mjs`、`training/v71/solo/`、`training/v74/live-policy/`、`third_party/SoloStone/`；未停止任何后台进程。

## 1. 产物清单

| 路径 | 内容 |
| --- | --- |
| `training/v75/net/vocab.py` | 卡牌/属性词表、动作类型、分词与文本哈希袋槽位构建 |
| `training/v75/net/data.py` | 观测→张量化、20 维基线特征、`V75Dataset`、`collate`、按对局固定划分 |
| `training/v75/net/model.py` | `CardEncoder` / `SetEncoder` / `V75Net` / `BaselineMLP` / 参数量统计 |
| `training/v75/net/build_data.py` | 三来源合并 + HsSim 新跑对局 + 泄漏审计 + manifest |
| `training/v75/net/train_fast.py` | 全量预取 GPU 快速训练器：双粒度评测、基线对照、bootstrap CI、复合指标早停 |
| `training/v75/net/train.py` | 旧 DataLoader 慢路径（保留备查，已被 `train_fast.py` 取代） |
| `training/v75/net/ppo.py` | PPO 更新骨架 + `PUCTNode`/`puct_select`/`PUCTSearch` + `GumbelSelector` |
| `training/v75/net/weights/v75.pt` | v75 网络权重（fp16 落盘，约 18.5MB）+ 词表 + 卡组表 + 训练元信息 |
| `training/v75/net/weights/baseline.pt` | 同划分训练的旧 20 维 MLP 基线权重（fp16，约 23KB） |
| `training/v75/net/metrics.json` | 参数量、吞吐、GPU 利用率/显存、逐轮曲线、对比数字与 95%CI |
| `training/v75/net/ablation.json` | 消融/调参实验记录、参数分项、早停轮次、局限 |
| `scripts/v75-net-test.py` | 验收测试：权重加载、前向形状、参数 ≥1M、指标字段、PPO/搜索骨架冒烟 |

## 2. 模型结构

### 2.1 卡牌编码（`CardEncoder`，1,169,952 参数）

每张卡牌由三路表示融合：

- **ID 嵌入**：`Embedding(V, dim=128)`，`V ≈ 8,405`（含 PAD / OOV / HERO / COIN 伪实体）。
- **文本/关键词哈希袋**：从本地卡牌 JSON 的 `name` + `text` 提取英文小写单词与汉字单字，crc32 哈希到 256 个槽位构成 0/1 袋，经 `Linear(256→128)` 投影。
- **属性嵌入**：类型 / 种族 / 稀有度 / 费用(0–10) / 职业 各 16 维嵌入，拼接后 `Linear(5×16→128)`。

三路拼接 `Linear(3×128→128)` 融合，接 `LayerNorm`。

### 2.2 集合编码（`SetEncoder`，DeepSets + 注意力/均值双池化）

四个集合分别编码：己方场面、敌方场面、己方手牌、已打出历史。

- 实体表示：卡牌表示 + 攻击力/生命/费用/类型/旗帜等数值特征（10 维）经实体 MLP。
- 池化：注意力加权池化 + 掩码均值池化拼接，`Linear(2×dim→pool=256)`。
- 张量上限：场面 ≤14、手牌 ≤12、已打出 ≤24、合法动作 ≤64。

### 2.3 状态表示与策略头

- 状态 MLP：英雄 19 维 + 四个集合池（4×256）→ `Linear(1233→512) → ReLU → Linear(512→512)`。
- **指针式动作打分头**：对每个合法动作，用其源/目标卡牌表示 + 动作类型嵌入(32 维)得到动作表示；状态 query 投影到动作维，与动作表示做点积（缩放）+ MLP 打分；非法动作掩码 `-1e9`。
- **价值头**：状态 → `Linear(512→256) → ReLU → Linear(256→1)`，输出 `valueLogits` 与 sigmoid 概率 `value`。
- **辅助头**：
  - 对手卡组后验：`Linear(512→24)` 多分类（本数据出现的 24 个卡组 ID）；
  - 关键牌出现概率：`Linear(512→V)` 多标签二分类（牌袋）。

### 2.4 参数量（精确统计）

| 子模块 | 参数 |
| --- | ---: |
| card（卡牌编码） | 1,169,952 |
| ent（实体 MLP） | 34,304 |
| sb / fb / hb / pb（四个集合编码器） | 65,920 ×4 |
| state（状态 MLP） | 797,184 |
| type_emb（动作类型嵌入） | 320 |
| act（动作表示） | 36,992 |
| state_q（状态 query 投影） | 65,664 |
| score_mlp（打分 MLP） | 49,409 |
| value_head（价值头） | 131,585 |
| deck_head（卡组后验） | 12,312 |
| bag_head（牌袋多标签） | 4,311,765 |
| **合计可训练参数** | **6,873,167**（≥1,000,000） |

## 3. 数据集与泄漏口径

### 3.1 来源与规模

| 来源 | 决策数 |
| --- | ---: |
| `training/v74/reanalysis/dataset-v74.jsonl`（复用） | 6,089 |
| `.tmp/v73-solo-test/supervision/`（obs + games 合并） | 976 |
| HsSim `hidden` 新跑对局（`--policy greedy`） | 17,127 |
| **合计** | **24,192** |

- 固定划分（种子 `20261220`，按对局 `gameId` 分组，同一局不跨 train/val）：**train 19,470（327 局）/ val 4,722（82 局）**。
- 覆盖 24 个卡组 ID；价值标签：`winnerSide == playerSide` 记 1，否则 0。正例 train 10,045 / val 2,534。
- 辅助头目标：对手卡组 = 行动方视角的对手职业/卡组；牌袋 = 己方场面/手牌/已打出 + 敌方场面出现的卡牌集合。

### 3.2 泄漏审计

- 模型输入只含 `obs.self`（含己方手牌）与 `obs.opponent` 的公开场面信息；对手手牌内容从不进入输入（仅张数）。
- 审计结果：`oppHandContentRows = 0`、`rowsWithOppHand = 0`。
- 对局真值（胜负、对手完整牌表）仅作为离线监督标签，不进入模型特征。

## 4. 训练设置

### 4.1 优化与正则

- 优化器：AdamW，`lr=2e-4`，权重衰减 `1e-4`；余弦退火调度（T=epochs）。
- 精度：bf16 autocast；`GradScaler` + 梯度裁剪 `clip_grad_norm_=1.0`。
- Batch：1024；全量数据一次性 collate + H2D 到 GPU，逐 batch 零 CPU 工作。
- 损失：策略 NLL（log-softmax 后 gather）+ 0.5×价值 BCEWithLogits + 0.15×卡组 CE + 0.05×牌袋 BCE。
- 早停：按「类型 CE + 价值 logloss」复合指标选最优轮（非最后一轮）；本次最优为第 4 轮（复合 0.7731）。

### 4.2 吞吐与 GPU 证据

设备：NVIDIA GeForce RTX 5080 Laptop GPU；torch 2.10.0+cu128。

| 指标 | 数值 |
| --- | ---: |
| 预取 H2D 耗时 | 4.91 s |
| 总训练耗时（10 epochs） | 25.95 s |
| 平均吞吐（含预取） | **7,504.0 samples/s** |
| 稳态单 epoch 吞吐 | 20,680 – 24,066 samples/s |
| 末轮 ms/batch | 42.58 ms |
| 总 batch 数 | 190 |
| GPU 利用率均值 / P50 / P95 | 22.54% / 2.0% / 63.3% |
| 显存均值 / 峰值分配 | 3,622.5 MB / 2,518.8 MB |

对照：旧 DataLoader（4 workers）慢路径实测 351.3 samples/s、GPU 均值 5.65%、366.8 ms/batch；快速路径 5,524–7,504 samples/s、约 42.6–49.6 ms/batch（约 **15.7–21.4×**，详见 `training/v75/gpu-perf/result.json` 与 `training/v75/net/metrics.json`）。

### 4.3 逐轮曲线（val）

| epoch | samples/s | ms/batch | 动作 CE | 类型 CE | 类型 top1 | 价值 logloss | 卡组 CE | 牌袋 BCE | 复合 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1,521 | 673.5 | 1.055 | 0.243 | 0.909 | 0.664 | 2.689 | 0.383 | 0.908 |
| 2 | 22,926 | 44.7 | 0.894 | 0.204 | 0.926 | 0.622 | 2.688 | 0.099 | 0.827 |
| 3 | 22,229 | 46.1 | 0.833 | 0.184 | 0.928 | 0.616 | 2.550 | 0.040 | 0.800 |
| 4 | 20,681 | 49.6 | 0.791 | 0.171 | 0.935 | 0.602 | 2.413 | 0.025 | 0.773 |
| 5 | 21,823 | 47.0 | 0.775 | 0.166 | 0.934 | 0.613 | 2.256 | 0.015 | 0.779 |
| 6 | 22,960 | 44.6 | 0.755 | 0.160 | 0.940 | 0.617 | 2.118 | 0.010 | 0.776 |
| 7 | 22,350 | 45.9 | 0.748 | 0.158 | 0.937 | 0.628 | 2.027 | 0.009 | 0.787 |
| 8 | 22,755 | 45.0 | 0.742 | 0.160 | 0.937 | 0.633 | 1.977 | 0.008 | 0.793 |
| 9 | 23,934 | 42.8 | 0.739 | 0.157 | 0.939 | 0.625 | 1.951 | 0.008 | 0.782 |
| 10 | 24,066 | 42.6 | 0.740 | 0.157 | 0.941 | 0.625 | 1.944 | 0.007 | 0.782 |

价值 logloss 第 4 轮见底 0.6019 后缓慢回升（价值头过拟合迹象）；策略指标持续改善。

## 5. 与旧基线的同口径对比

### 5.1 两种粒度（关键公平性说明）

- **动作粒度（v75 独有）**：指针头在最多 64 个具体合法动作（具体随从/手牌/目标）里选择；旧基线没有动作表示，不参与动作粒度对比。
- **动作类型粒度（同口径）**：把 v75 同一类型动作的 logits 做 `logsumexp` 聚合成 9 类动作类型分布，再与旧 20 维 MLP（16 动作槽 → 类型）在同一 holdout 上比较。9 类：`END_TURN / HERO_POWER / MINION_ATTACK / HERO_ATTACK / PLAY_CARD / CHOOSE / TRADE_CARD / ACTIVATE_OLD_GOD / OTHER`。

### 5.2 对比结果（val n=4,722，bootstrap 1000 次 95%CI）

| 模型 / 粒度 | 策略 CE（95%CI） | top1（95%CI） | 价值 logloss（95%CI） |
| --- | ---: | ---: | ---: |
| **v75 · 动作粒度** | 0.7907 [0.7604, 0.8241] | 0.8166 | 0.6019 [0.5910, 0.6140] |
| **v75 · 类型粒度** | 0.1711 [0.1534, 0.1918] | 0.9348 | 0.6019（同上） |
| **旧 20 维 MLP · 类型粒度** | 0.3332 [0.3214, 0.3455] | 0.8962 | 0.5627 [0.5568, 0.5700] |

- Δ 类型 CE（v75 − 基线）= **−0.1621**（越低越好，v75 更优）。
- Δ 价值 logloss（v75 − 基线）= **+0.0393**（越低越好，v75 价值头仍弱于基线）。
- 结论：**策略建模显著优于旧基线**（类型粒度 CE 下降约 48.7%，top1 +3.86pt）；**价值回归是当前短板**，v75 价值头比基线差约 0.039 logloss。

### 5.3 调参实验记录（`ablation.json`）

| 实验 | 配置 | 观察 | 结论 |
| --- | --- | --- | --- |
| exp-value-w1.0 | 价值权重 1.0，8 epochs | 策略 typeCE 0.159，但价值 logloss 第 2 轮见底 0.616 后过拟合回升到 0.64+ | 否决 |
| exp-value-w0.5 | 价值权重 0.5，10 epochs，复合早停 | 价值第 5 轮见底 0.602，早停第 4 轮复合最优；最终 val 价值 0.602 | 采用 |
| exp-ce-path | `F.cross_entropy` 直接作用于掩码后的指针 logits | 掩码槽 `-1e9` 在 bf16 softmax 下数值不稳，第 2–3 轮损失爆炸（→39→272）；改为 log-softmax 手动 gather 的 NLL 后逐轮稳定收敛 | 已修复 |

## 6. 在线 RL / 搜索接口（骨架，未训练）

`training/v75/net/ppo.py` 提供可运行骨架与接口定义，**未进行 on-policy 强化训练**；权重来自行为克隆 + 价值监督。

- `EnvHook`：对局环境回调协议（`reset()` / `step(action) -> obs, reward, done`），接入 HsSim / SoloStone 后即可闭环。
- `Rollout`：一局/一批交互轨迹存根（obs / actions / logprobs / values / rewards / dones）。
- `PPOAgent`：网络前向 + `evaluate_actions`（重算 logprob/价值/熵）+ clipped PPO 更新（ratio 裁剪 0.2、价值系数 0.5、熵系数 0.01、lr 5e-5、梯度裁剪 1.0）。
- `PUCTSearch` / `PUCTNode` / `puct_select`：AlphaZero 式先验-访问量平衡选择；`GumbelSelector`：Gumbel Top-k 选择。先验/价值由 v75 网络给出；展开/回传需环境钩子接入，骨架处仅累计访问量。
- 冒烟验收：`scripts/v75-net-test.py` 已加载权重、前向、PPO `act`、Gumbel 选择、PUCT 建树全部通过。

## 7. 局限与后续

1. **价值头偏弱**：价值监督来自 greedy 自对弈终局回报，标签噪声较大；价值头与策略头共享状态表示，策略学习稀释价值拟合。后续可分离价值主干、引入中期回报/局面评估目标、接入强策略蒸馏。
2. **教师轨迹强度有限**：当前以 greedy 行为克隆为主，未接入 score / v74 强策略轨迹蒸馏；PPO 闭环尚未跑 on-policy 强化训练。
3. **卡组后验覆盖窄**：仅覆盖本数据出现的 24 个卡组 ID；未见卡组退化为 OTHER。
4. **文本嵌入朴素**：哈希袋 + 属性嵌入，未使用预训练语言模型；中文描述语义利用有限。
5. **样本规模**：24,192 决策 / 409 局，与 1.0 训练目标（1000w 局级）差距很大；当前结果仅为离线监督基线，不代表在线强度。
6. **未做概率校准**：未显式拟合温度/校准分布；策略分布直接来自指针头 softmax，价值为 sigmoid 输出。

## 8. 复现命令

```powershell
$env:TEMP='D:\DSH\Future\kamidai\.tmp'; $env:TMP='D:\DSH\Future\kamidai\.tmp'

# 1) 构建数据集（复用离线监督 + HsSim 新跑对局；--games 0 仅复用已有离线数据）
.tmp/torch-cuda-venv/Scripts/python.exe -m training.v75.net.build_data --games 300

# 2) GPU 快速训练 + 基线对照 + 指标/消融导出
.tmp/torch-cuda-venv/Scripts/python.exe -m training.v75.net.train_fast --epochs 10 --batch 1024 --value-weight 0.5

# 3) 验收测试
.tmp/torch-cuda-venv/Scripts/python.exe scripts/v75-net-test.py
```
