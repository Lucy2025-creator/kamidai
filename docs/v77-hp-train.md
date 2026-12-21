# v7.8 · HearthPilot（HP）满血主陪练实战训练

> 状态：**v7.8 错位标签回放回收 + r4 重蒸馏 + 真模型闭环 pilot 已落盘**。本批回放 HP 桥接重对齐
> 回收 20,451 条错位标签（0 不可救 / 27 失败行剔除），在干净集上蒸馏 r4，并把 r3/r4-best/r4-latest
> 三个蒸馏权重经 Python 侧车接入宿主跑 6 弱项双向换边真模型闭环 pilot。
> **口径声明**：HP 编码器/桥接仍在升级中，本批为 HP 桥接（B+ 公开观测掩码）口径，**不是 A 级满血 HP 结论**；
> 闭环战绩与专家 Node 策略 sanity 严格分开记录。当前真模型远未达到 65.23% B 锚点，**未扩 57×400**，
> 未达标项与瓶颈在文末「缺口与后续」如实标注。脚本可断点续跑。

## 1. 目标

- 把 HP（`hearthpilot-r12-eotv3-18k.pt`）作为满血主陪练纳入课程与在线闭环对手池；
- 采集 HP 真实决策轨迹：SoloStone 公开观测 + 合法动作 + HP 选中下标 / 分数 / 局面价值（软标签）；
- 优先补弱项牌组（v74 B+ 口径 57×400=22,800 局，整体 65.23%）：

| 牌组 ID | 基线胜率 | 基线局数 |
|---|---:|---:|
| `ladder_wild_quest-druid` | 40.75% | 400 |
| `ladder_wild_quest-warlock` | 44.00% | 400 |
| `ext_npc_npc-warrior-egg` | 50.25% | 400 |
| `hist_053` | 54.00% | 400 |
| `solo_7` | 54.75% | 400 |
| `starter_demonhunter` | 54.50% | 400 |

## 2. 合规与隔离（硬性边界）

- **隐藏信息 / 0 泄漏**：输入仅公开观测（己方手牌 + 双方公开场面 + 公开已打出历史 + 合法动作 + 胜负）；
  对手手牌内容、牌库身份、奥秘 cardId 一律不输出。逐条审计见
  `training/v77/hp-train/results/audit-leak.json`。
- **AGPL 隔离**：HP 第三方源码（`third_party/external-ai/amazingambundance-HearthPilot`）与权重
  （`.tmp/hp-checkpoints/`）仅离线研究，**不并入 Web/APK 发布代码、权重或安装包**；
  本侧大体积产物（`data/`、`checkpoints/`）已在 `.gitignore` 排除。
- **不干扰在跑任务**：未停改 v3 训练、5 个 fast HsSim、monitor；采集并发 ≤2，单桥接线程上限 2，
  CPU 优先避让。
- **只读引用另一个 agent 正在升级的文件**：`scripts/v73-hearthpilot-encoder.py`、
  `scripts/v73-hearthpilot-bridge.py`、`.tmp/hp-v73-host/` 均未改动；本侧自建宿主与记录器在
  `.tmp/hp-v77-host/`。

## 3. 目录与产物

| 路径 | 作用 |
|---|---|
| `.tmp/hp-v77-host/` | v77 独立离线宿主（C# 源码 + 编译产物 `HpBridgeHostV77.exe`）；`HpRecorderPolicy.cs` 逐决策落盘 |
| `.tmp/hp-v77-out/trajectories/` | HP 轨迹 jsonl（公开观测 + 合法动作 + HP 选中/分数/价值） |
| `training/v77/hp-train/weak-decks.json` | 6 个弱项牌组定义（从 v73 清单提取） |
| `training/v77/hp-train/common.py` | 路径、观测归一化、泄漏字段清单、胜负视角归一化 |
| `training/v77/hp-train/audit_leak.py` | 0 泄漏审计（对手隐藏字段 / 内部字段 / 标签一致性） |
| `training/v77/hp-train/build_dataset.py` | 轨迹 → v77 编码 npz，按 `seq` 关联 `alignment.jsonl` 回放对齐标签，保留 HP 软标签（`hp_index` / `hp_soft` / `hp_value`） |
| `training/v77/hp-train/recover_labels.py` | 回放 HP 桥接（离线加载 HP checkpoint）对每条成功轨迹重算策略分数/下标/价值，输出 `data/alignment.jsonl` |
| `training/v77/hp-train/policy_server.py` | V77 蒸馏权重最小 Python 侧车（stdin/stdout JSONL），供宿主 `--our-policy v77` 调用 |
| `training/v77/hp-train/train_hp.py` | HP 教师蒸馏训练（硬标签 CE + 软目标 KL + 价值 BCE/辅助 MSE + 职业/bag 辅助头） |
| `training/v77/hp-train/eval_hp.py` | 离线标签评测（CE/top1/KL/价值对数损失，按牌组分组）；可选宿主闭环对局 |
| `training/v77/hp-train/hp-opponent-pool.json` | HP 纳入课程/对手池的登记记录（阶段配比、弱项聚焦、合规声明） |
| `scripts/v77-hp-collect.ps1` | 宿主采集器（可续跑、并发 ≤2、按牌组汇总） |
| `scripts/v77-hp-pipeline.py` | 分阶段编排：collect → audit → build → train → eval，状态落盘 |

## 4. 轨迹记录 schema（`v77-hp-traj-1`）

```jsonc
{
  "schema": "v77-hp-traj-1",
  "gameId": "solo_7-0-s1",
  "deckA": "solo_7", "deckB": "solo_7",
  "seed": 0, "seat": 1, "hpSide": "opponent",
  "turn": 3, "playerId": 2,
  "obs": { "self": { /* 己方手牌+场面+已打出 */ },
           "opponent": { /* 仅公开场面+张数；hand/deck 为空 */ } },
  "legalActions": [ { "type": "PLAY_CARD", "sourceId": "...", "sourceName": "...",
                      "targetId": "...", "targetName": "...", "chooseOne": null } ],
  "hpIndex": 1,
  "hpScores": [-3.415, -2.552],      // HP 各合法动作分数（原始 logit）
  "hpValue": 0.319761,               // HP 局面价值 logit
  "hpModel": "hearthpilot-r12-eotv3-18k.pt",
  "maskedChannels": [],
  "winner": 1,
  "failure": null
}
```

- 软目标分布 = `softmax(hpScores)`，合法动作掩码内归一化；`hpIndex` 为硬标签。
- 胜负按 HP 侧视角归一化（`actor_won`）；同局决策不跨 train/val（按 `gameId` 哈希划分）。

## 5. 复现 / 续跑命令

```powershell
# 1) 采集（每弱项镜像双换边；并发 ≤2、BelowNormal；已存在轨迹自动跳过续跑）
pwsh scripts/v77-hp-collect.ps1 -GamesPerDeck 40 -Concurrency 2 -Prefix expand

# 2) 一键管线（审计 → 建数据集 → 蒸馏训练 → 评测）
python scripts/v77-hp-pipeline.py --stage all --games 40 --epochs 3 --tag v77-hp-r3

# 分步执行
python training/v77/hp-train/audit_leak.py
python training/v77/hp-train/recover_labels.py          # 回放桥接重对齐错位标签 → data/alignment.jsonl
python training/v77/hp-train/build_dataset.py
python training/v77/hp-train/train_hp.py --epochs 3 --tag v77-hp-r4 --device cpu
python training/v77/hp-train/eval_hp.py --checkpoint checkpoints/weights-v77-hp-r4-best.pt --split all --tag v77-hp-r4

# 闭环：专家 Node 策略 sanity（expertSanity，不冒充模型战绩）；蒸馏权重侧车真模型闭环（modelClosedLoop）
python training/v77/hp-train/eval_hp.py --host-games 2 --our-policy node --tag v77-hp-r3
python training/v77/hp-train/eval_hp.py --host-games 10 --our-policy v77 `
  --v77-weights training/v77/hp-train/checkpoints/weights-v77-hp-r4-best.pt `
  --tag v77-hp-r4-model
python training/v77/hp-train/eval_hp.py --host-games 10 --our-policy v77 `
  --v77-weights training/v77/hp-train/checkpoints/weights-v77-hp-r4.pt `
  --tag v77-hp-r4-latest-model

# 看板 summary 装配（只读 results/ 产物，落盘 summary.json）
python training/v77/hp-train/make_summary.py
```

- 训练断点续跑：checkpoint 在每个 epoch 后落盘；`--resume` 从 latest 恢复（含优化器状态、曲线、best）。
- Python 解释器：`.tmp/torch-cuda-venv/Scripts/python.exe`（torch 2.10.0+cu128；系统 Python 3.13 无 torch）。
- 宿主构建：便携 .NET SDK 在 `.tmp/dotnet-sdk/`；环境变量 `DOTNET_ROOT/DOTNET_CLI_HOME/HOME/TEMP/TMP`
  均重定向到 `.tmp`（采集器脚本已内置）。

## 6. Pilot 结果（本批实测，样本小，不做显著压制结论）

### 6.1 采集与审计

- 轨迹：6 弱项牌组共 **26 局**、**2,327 条决策**；0 泄漏审计 `leakRows=0, issueCount=0`
  （见 `results/audit-leak.json`）。
- 剔除：2 条桥接超时失败、113 条 HP 分数与合法动作错位（DH 编码器过滤子集，见缺口 4）；
  进入训练集 **2,212 条** / 26 局，软标签覆盖率 100%。
- 宿主闭环 sanity：24 局（默认专家策略 vs HP），HP 决策 0 失败，HP 已进入闭环对手池。

### 6.2 蒸馏训练（r2，CPU，3 epoch，batch 32，lr 2e-4，干净集 2,212 条）

val 按 `gameId` 哈希划分（401 条）：

| epoch | CE | top1 vs HP | KL | 价值对数损失 | 职业准确率 |
|---:|---:|---:|---:|---:|---:|
| 1 | 1.0621 | 68.33% | 0.3292 | 0.0254 | 98.00% |
| 2 | 0.8549 | 77.31% | 0.2389 | 0.0016 | 100.0% |
| 3 | 0.8230 | 77.56% | 0.1928 | 0.0005 | 96.51% |

全量（train+val，2,212 条）离线评测 r2 best：**CE 0.8000，top1 82.46%，KL 0.2840，价值对数损失 0.0759**。
按牌组 top1：

| 牌组 | 条数 | top1 vs HP |
|---|---:|---:|
| `ladder_wild_quest-druid` | 373 | 89.28% |
| `ladder_wild_quest-warlock` | 441 | 87.76% |
| `solo_7` | 389 | 87.66% |
| `hist_053` | 246 | 79.67% |
| `starter_demonhunter` | 205 | 77.56% |
| `ext_npc_npc-warrior-egg` | 558 | 73.12% |

- 早期 smoke（93 条 / 2 局）：top1 54.24% → 67.80%（2 epoch），CE 1.933 → 1.449，仅作管线连通性验证。
- 说明：当前样本量远未达到 1000 局/牌组的统计充分性，数值只反映本桥接工程口径与 pilot 拟合度。

### 6.3 第二轮扩采 / r3 蒸馏 / 闭环（2026-12-21）

**采集与审计**：6 弱项镜像双换边，轨迹 **19,263 条决策**（扩采 16,829 + pilot 2,434 含历史）；
0 泄漏审计 `leakRows=0, issueCount=0`，HP 有标签决策 19,236，软标签覆盖率 0.9986，桥接失败 27 条。
进入干净数据集 **3,571 条 / 444 局**；剔除：27 失败行 + **15,665 条 HP 分数与合法动作错位**（编码器过滤子集，
当时桥接子集映射未暴露；这 15,665 条已在 v7.8（见 6.4）经回放桥接全部重对齐回收，不再是缺口）。

**r3 蒸馏训练（CPU，3 epoch，batch 32，lr 2e-4，干净集 3,571；train 2,888 / val 683）**：

| 口径 | CE | top1 vs HP | KL | 价值对数损失 | 职业准确率 |
|---|---:|---:|---:|---:|---:|
| val（best ep3, 683 条） | 1.1682 | 63.25% | 0.2069 | 0.4344 | 99.27% |
| 全量离线（3,571 条） | 1.1126 | 68.19% | 0.2254 | 0.2129 | — |

r3 全量分牌组 top1：

| 牌组 | 条数 | top1 vs HP |
|---|---:|---:|
| `solo_7` | 582 | 81.96% |
| `hist_053` | 287 | 80.14% |
| `ladder_wild_quest-druid` | 720 | 66.67% |
| `ladder_wild_quest-warlock` | 837 | 66.07% |
| `ext_npc_npc-warrior-egg` | 725 | 63.59% |
| `starter_demonhunter` | 420 | 55.71% |

**与 r2 对比（注意：两批干净子集不同，非严格同分布对照）**：r2 val（401 条）CE 0.8230 / top1 77.56% / KL 0.1928；
r3 val（683 条）CE 1.1682 / top1 63.25% / KL 0.2069。r3 纳入了 r2 下偏弱的 egg/warlock/solo 对齐样本，
且 val 划分随 gameId 哈希变化，聚合 top1 回落属分布与划分差异，**不代表模型退化**；egg/warlock/DH 仍是弱项，需继续补样。

**闭环 sanity（受测侧为现有专家 Node 桥接策略，vs HP；6 弱项 × 2 局镜像双向换边 = 24 局）**：

| 牌组 | 局 | 胜 | 负 | 平 | 胜率 | Wilson 95% | 决策 | HP 失败 |
|---|---:|---:|---:|---:|---:|---|---:|---:|
| `ladder_wild_quest-druid` | 4 | 4 | 0 | 0 | 1.000 | [0.5101, 1.000] | 393 | 0 |
| `hist_053` | 4 | 4 | 0 | 0 | 1.000 | [0.5101, 1.000] | 291 | 0 |
| `solo_7` | 4 | 4 | 0 | 0 | 1.000 | [0.5101, 1.000] | 292 | 0 |
| `ext_npc_npc-warrior-egg` | 4 | 3 | 1 | 0 | 0.750 | [0.3006, 0.9544] | 475 | 0 |
| `starter_demonhunter` | 4 | 3 | 1 | 0 | 0.750 | [0.3006, 0.9544] | 384 | 0 |
| `ladder_wild_quest-warlock` | 4 | 2 | 2 | 0 | 0.500 | [0.1500, 0.8500] | 447 | 0 |
| **合计** | **24** | **20** | **4** | **0** | **0.8333** | — | **2,282** | **0** |

- 每牌组仅 4 局，`sampleSufficient=false`，Wilson 区间很宽，**不作显著压制结论**；warlock 是当前最弱闭环对局。
- HP 侧 0 桥接失败；KAMIDAI 侧为专家 Node 策略。**此表属 `expertSanity`**，不是蒸馏模型战绩；蒸馏 `.pt` 权重的
  真模型闭环见 6.4。

### 6.4 v7.8 · 错位标签回收 / r4 重蒸馏 / 真模型闭环（2026-12-21）

**标签回收（回放桥接重对齐）**

- 根因：早期按 `(gameId, seat, turn, playerId)` 关联轨迹↔标签，同回合多决策键碰撞；落盘分数是编码器
  过滤子集长度，与原始合法动作表错位，首轮 `build_dataset` 剔除 15,665 条 misaligned。
- 回收：`recover_labels.py` 实例化 `BridgeService`（离线加载 HP checkpoint），对每条成功轨迹重放编码+前向，
  按当前桥接口径把每个合法动作的分数 / argmax 下标 / 价值对齐到 `legalActions`，每条带全局 `seq` 序号写入
  `data/alignment.jsonl`；`build_dataset.py` 按 `seq` 关联（命中用回放标签，未命中才回落原始并保留错位丢弃）。
- 结果：轨迹 20,478 条；**recovered 20,451 / failure 27 / unrecovered 0**，无不可救原因。重建数据集
  **20,451 例 / 566 局**，misaligned 0 / encode_none 0 / bad_index 0。

**r4 蒸馏（CPU，3 epoch，batch 64，lr 2e-4；train 16,994 / val 3,457，params 11,115,620）**

val（3,457 条）逐 epoch：

| epoch | CE | top1 | KL | 价值对数损失 | 职业准确率 |
|---:|---:|---:|---:|---:|---:|
| 1 | 0.8618 | 79.46% | 0.1995 | 0.3146 | 100.0% |
| 2 | 0.8207 | 81.49% | 0.2207 | 0.4317 | 100.0% |
| 3 | 0.7823 | 82.53% | 0.2485 | 0.5579 | 100.0% |

best 选择口径 = `CE + 0.5·KL + 0.5·vLL`（ep1，score 1.11885）；ep3 的 CE/top1 更好但价值头变差。

全量离线（20,451 条）：

| 权重 | CE | top1 | KL | vLL | 分牌组 top1（egg/hist/druid/warlock/solo/DH） |
|---|---:|---:|---:|---:|---|
| r4-best(ep1) | 0.8690 | 81.49% | 0.2221 | 0.2389 | 74.82 / 86.18 / 80.82 / 84.19 / 88.20 / 81.61 |
| r4-latest(ep3) | 0.7688 | 86.32% | 0.2622 | 0.1853 | 81.97 / 88.95 / 85.51 / 88.22 / 91.11 / 86.63 |
| 对照 r3（回收后 20,451） | 1.2424 | 70.90% | 0.1426 | 0.3367 | 70.11 / 77.31 / 64.06 / 74.85 / 84.17 / 59.25 |

**真模型闭环 pilot（受测侧 = 蒸馏 `.pt` 经 Python 侧车；6 弱项 × 20 局镜像双向换边 = 120 局/权重；HP 侧离线桥接）**

r3 模型权重（r3-best）：

| 牌组 | 局 | 胜 | 胜率 | Wilson 95% | ourDecisions | ourFailures | hpDecisions | hpFailures |
|---|---:|---:|---:|---|---:|---:|---:|---:|
| quest-druid | 20 | 1 | 0.050 | [0.0089, 0.2361] | 654 | 0 | 1,072 | 0 |
| quest-warlock | 20 | 7 | 0.350 | [0.1812, 0.5671] | 788 | 0 | 1,204 | 0 |
| egg-warrior | 20 | 3 | 0.150 | [0.0524, 0.3604] | 861 | 0 | 1,282 | 0 |
| hist_053 | 20 | 0 | 0.000 | [0.0000, 0.1611] | 387 | 0 | 795 | 0 |
| solo_7 | 20 | 3 | 0.150 | [0.0524, 0.3604] | 541 | 0 | 862 | 0 |
| starter-DH | 20 | 4 | 0.200 | [0.0807, 0.4160] | 944 | 0 | 1,449 | 0 |
| **合计** | **120** | **18** | **0.1500** | — | **4,175** | **0** | **6,664** | **0** |

r4-best(ep1)：

| 牌组 | 局 | 胜 | 胜率 | Wilson 95% | ourDecisions | ourFailures | hpDecisions | hpFailures |
|---|---:|---:|---:|---|---:|---:|---:|---:|
| quest-druid | 20 | 0 | 0.000 | [0.0000, 0.1611] | 663 | 0 | 1,040 | 0 |
| quest-warlock | 20 | 8 | 0.400 | [0.2188, 0.6134] | 796 | 0 | 1,238 | 0 |
| egg-warrior | 20 | 2 | 0.100 | [0.0279, 0.3010] | 928 | 0 | 1,340 | 0 |
| hist_053 | 20 | 0 | 0.000 | [0.0000, 0.1611] | 426 | 0 | 847 | 0 |
| solo_7 | 20 | 3 | 0.150 | [0.0524, 0.3604] | 596 | 0 | 945 | 0 |
| starter-DH | 20 | 3 | 0.150 | [0.0524, 0.3604] | 715 | 0 | 1,269 | 0 |
| **合计** | **120** | **16** | **0.1333** | — | **4,124** | **0** | **6,679** | **0** |

r4-latest(ep3)：

| 牌组 | 局 | 胜 | 胜率 | Wilson 95% | ourDecisions | ourFailures | hpDecisions | hpFailures |
|---|---:|---:|---:|---|---:|---:|---:|---:|
| quest-druid | 20 | 1 | 0.050 | [0.0089, 0.2361] | 744 | 0 | 1,114 | 0 |
| quest-warlock | 20 | 9 | 0.450 | [0.2582, 0.6579] | 895 | 0 | 1,278 | 0 |
| egg-warrior | 20 | 3 | 0.150 | [0.0524, 0.3604] | 954 | 0 | 1,440 | 0 |
| hist_053 | 20 | 0 | 0.000 | [0.0000, 0.1611] | 405 | 0 | 876 | 0 |
| solo_7 | 20 | 0 | 0.000 | [0.0000, 0.1611] | 490 | 0 | 830 | 0 |
| starter-DH | 20 | 0 | 0.000 | [0.0000, 0.1611] | 712 | 0 | 1,190 | 0 |
| **合计** | **120** | **13** | **0.1083** | — | **4,200** | **0** | **6,728** | **0** |

要点（如实记录）：

- 三个权重侧车全部 `ourFailures=0`、HP 侧 `hpFailures=0`、`ourLastError=null`，侧车链路连通；受测侧决策约占总决策
  38%–39%。
- **离线 top1 81%–86% 与闭环胜率脱钩**：r4-latest 离线 top1 最高（86.32%），闭环胜率反而最低（10.83%）。
  纯标签模仿在自回归对局中不转化为实战强度。
- 闭环整体 10.83%–15.00%，**远低于 65.23% B 锚点**；每牌组 20 局、`sampleSufficient=false`，Wilson 区间宽，
  不作显著结论；warlock 是唯一接近对半的牌组，hist/solo/DH 在 ep3 权重下 0 胜。
- 因此**未启动 ≥57 套 × 400 局扩测**（避免空烧 CPU/GPU，V77/100M/monitor 在跑）。

### 6.5 v7.8 下半场 · 特征/动作空间对齐诊断 + 侧车归一化修复（2026-12-21）

**第一步：逐决策对比「模型选中动作 vs HP 合法动作/标签」**（`diagnose_alignment.py`，回放 6,679 条 HP 观测；`probe_skew.py` 逐键对比数据集路径 vs 侧车路径编码）。

**定位并修复的真 bug（train/serve 错配）**

- 宿主 `BenchObserver.Build(self)` 产出 `{Self, Opponent}` 侧别字典；`HpRecorderPolicy` 整包落盘到 `obs`；`PyPolicy.cs` 把 `obs.Self`/`obs.Opponent` 分别作为 `self`/`opponent` 发给侧车。
- 原 `policy_server.decide()` 直接对请求里的 `self`（侧别字典）调用 `normalize_obs()`，而 `normalize_obs` 期望 `{self, opponent}` 包装字典；传侧别字典时内部 `self_raw = {}`，导致**己方手牌、己方场面、己方已打出历史被当成空侧清空**，只剩全局计数与对手公开场面。
- 训练数据集路径（`build_dataset`）传的是 `rec.obs` 包装，编码正确，所以离线 top1 偏高；线上侧车路径吃的是被清空的己方观测，是闭环偏弱的主因之一。
- 修复：`policy_server.py` 的 `decide()` 先包一层 `raw={"self":..., "opponent":...}` 再 `normalize_obs(raw)`。修复后 `probe_skew.py` 对 50 条 host 轨迹逐键对比：**diff keys = {}**（global / 场面 / 手牌 / 已打出 / 动作类型 / 源目标侧别全部一致）。

**修复后复测（post-fix，r4-best ep1，6 弱项 × 20 局镜像双向 = 120 局；`ourFailures=0`、`hpFailures=0`、`ourLastError=null`）**

| 牌组 | 局 | 胜 | 胜率 | Wilson 95% | ourDecisions | hpDecisions |
|---|---:|---:|---:|---|---:|---:|
| quest-druid | 20 | 0 | 0.000 | [0.0000, 0.1611] | 668 | 1,067 |
| quest-warlock | 20 | 7 | 0.350 | [0.1812, 0.5671] | 740 | 1,160 |
| egg-warrior | 20 | 4 | 0.200 | [0.0807, 0.4160] | 966 | 1,446 |
| hist_053 | 20 | 0 | 0.000 | [0.0000, 0.1611] | 407 | 837 |
| solo_7 | 20 | 2 | 0.100 | [0.0279, 0.3010] | 597 | 921 |
| starter-DH | 20 | 4 | 0.200 | [0.0807, 0.4160] | 768 | 1,264 |
| **合计** | **120** | **17** | **0.1417** | — | **4,146** | **6,695** |

对照修复前 r4-best 16/120=0.1333、r3-best 18/120=0.1500、r4-latest 13/120=0.1083。修复后 17 胜与修复前同处噪声区间，**未见显著抬升**；离线 val top1 79.46% 与闭环 14.17% 仍然脱钩。

**诊断结论（判定）**

- **编码错配主因已修复**：wrapper bug 修复后两路编码 0 逐键 diff；类型一致时 source/target 大多匹配（见下），不再是纯解码错误。
- **剩余主要是 BC / 策略上限**：离线回放 6,679 条整体 top1 74.86%；按动作类型：CHOOSE 95.56%、END_TURN 90.05%、HERO_ATTACK 84.33%、HERO_POWER 82.57%、MINION_ATTACK 66.53%、PLAY_CARD 68.14%、ACTIVATE_LOCATION 15.38%；按牌组：warlock 88.85%、druid 82.60%、solo 75.34%、DH 68.16%、hist 67.41%、egg 66.64%。错配样本常见模式是模型偏保守、选 END_TURN/HERO_POWER 而非 PLAY_CARD；单步行为克隆在自回归长局中不转化为实战强度。

**残余动作空间 / 编码缺口（本轮未改，已登记）**

1. `ACTIVATE_LOCATION` 不在 v75 `vocab.json` 的 actionTypes 词表，被编码成 OTHER。host 轨迹里 11,392 个动作槽位属此类型；r4-best 样本中 HP 选中 65 个，top1 仅 15.38%、target 匹配率 20%。v73 桥接编码器把它映射成类型码 8（`scripts/v73-hearthpilot-encoder.py:65`），本侧词表缺这一类。是否扩词表并重训类型头（会改变 type_emb 维度、旧 checkpoint 类型头需适配）待拍板。
2. OOV 卡牌 id：MINION_ATTACK 源 265 个 OOV、目标 30 个 OOV；PLAY_CARD 目标 104 个 OOV；embedding 回落 OOV=1。
3. 价值头偏斜：ep3 vLL 0.5579；价值目标需单独加权或清理偏斜标签，再进 RL。

### 6.6 v7.8 · HP 闭环 PPO/GAE 回路（recorder + 训练器 + 第一轮迭代，2026-12-21）

**回路落地**

- **我方侧 recorder**：`PyPolicy.cs` 逐步累积公开 obs / 合法动作 / 选中 `actionIndex` / 动作类型 / 局面价值；`Program.cs` 写独立 RL 轨迹 JSONL（schema `v77-rl-traj-1`），终局带 `winner` / `kamidaWon` / `turns` / 双方血量护甲 / `healthDiff`。观测仍在 `BenchObserver` 掩码：对手手牌/牌库恒空、奥秘只给数量，0 泄漏。
- **训练器** `ppo_train_hp.py`：复用 V77Net actor-critic，从 `weights-v77-hp-r4-best.pt` warm start；终局回报 ±1 + 血量差 shaping（`shape-coef`），GAE(γ/λ)，PPO clipped surrogate + 价值 MSE + 熵正则；BC-KL 锚到教师回放批次，另加一道到冻结参考模型的轻 KL 护栏。
- **冒烟**：1 镜像对（2 局）98 条记录，ourFailures=0、hpFailures=0，对手侧手牌/牌库为空；训练器 5 步跑通并落 checkpoint。

**iter1 闭环验收（6 弱项 × 20 局镜像 = 120 局；ourFailures=0 / hpFailures=0）**

采集 60 局（1,975 条我方决策）作为 on-policy 数据；2 epoch PPO，离线 val top1 80.76%。

| 牌组 | 局 | 胜 | 胜率 | ourDecisions |
|---|---:|---:|---:|---:|
| quest-druid | 20 | 0 | 0.000 | 722 |
| quest-warlock | 20 | 9 | 0.450 | 743 |
| egg-warrior | 20 | 0 | 0.000 | 811 |
| hist_053 | 20 | 1 | 0.050 | 479 |
| solo_7 | 20 | 2 | 0.100 | 487 |
| starter-DH | 20 | 5 | 0.250 | 892 |
| **合计** | **120** | **17** | **0.1417** | **3,735** |

训练曲线（ep1 → ep2）：policyLoss 0.0175 → -0.029；valueLoss 0.3540 → 0.3516；entropy 1.2382 → 1.2511；bcLoss 0.9869 → 0.9957；klRef 0.0295 → 0.0334。

**如实结论（iter1）**：RL 回路端到端跑通、侧车 0 失败；但第一轮 60 局 on-policy 数据下，整体闭环胜率 17/120=14.17%，与 post-fix r4-best 持平，**未站上 65.23% B 锚点**。分牌组有噪声起伏（warlock 9、DH 5、hist 1 略升；egg 回落 0），样本 20 局/套、`sampleSufficient=false`，不作显著结论。

**iter2 调参迭代（合并 iter1+iter2 采集 118 局 / 3,913 步；lr 2e-4、ent-coef 0.03、bc-coef 0.25、kl-ref-coef 0.02、shape-coef 0.3、3 epoch）**

数据分布（on-policy 自采）：11 胜 / 107 负 / 0 平，winrate 9.32%；rewardMean -0.0305；healthDiffMean -0.5928（多数局场面/血量落后）；价值头 valueMean 0.0845。

训练曲线（ep1 → ep2 → ep3）：

| epoch | policyLoss | valueLoss | entropy | bcLoss | klRef |
|---:|---:|---:|---:|---:|---:|
| 1 | 0.1274 | 0.3571 | 1.2737 | 1.0951 | 0.0921 |
| 2 | 0.0294 | 0.3525 | 1.2830 | 1.0490 | 0.0750 |
| 3 | -0.0013 | 0.3520 | 1.2949 | 1.0424 | 0.0593 |

**iter2 闭环验收（120 局；ourFailures=0 / hpFailures=0；离线 val top1 80.16%）**

| 牌组 | 局 | 胜 | 胜率 | ourDecisions |
|---|---:|---:|---:|---:|
| quest-druid | 20 | 3 | 0.150 | 780 |
| quest-warlock | 20 | 7 | 0.350 | 819 |
| egg-warrior | 20 | 0 | 0.000 | 853 |
| hist_053 | 20 | 0 | 0.000 | 421 |
| solo_7 | 20 | 4 | 0.200 | 586 |
| starter-DH | 20 | 2 | 0.100 | 817 |
| **合计** | **120** | **16** | **0.1333** | **3,876** |

**两轮 RL 对比与诊断（如实，未吹）**

| 权重 | 闭环胜率 | 离线 top1 | 备注 |
|---|---:|---:|---|
| post-fix r4-best | 17/120 = 0.1417 | 79.46% | BC 基线 |
| RL iter1 | 17/120 = 0.1417 | 80.76% | 60 局 on-policy，2 epoch，bc 0.5 |
| RL iter2 | 16/120 = 0.1333 | 80.16% | 118 局，3 epoch，降 BC 锚/提熵 |

- **iter2 未超过基线**：16/120=13.33%，略低于 14.17%（20 局/套噪声区间内），向 65.23% 锚点无可见收敛；离线 top1 仍 80% 上下，BC 模仿与实战继续脱钩。
- **诊断数字**：价值 loss 三轮基本走平（0.357→0.352），价值头 valueMean 0.085 低于真实胜率 ~0.14，回报估计偏不准；熵缓升（1.274→1.295）说明探索略放开但未转化为有效策略；klRef 0.092→0.059，策略相对参考模型漂移有限；bcLoss 1.095→1.042。
- **瓶颈归因**：① on-policy 数据几乎全败（9.32% 胜、healthDiff -0.59），优势信号以负向为主，PPO 主要在"避劣"而非"学赢"；② 价值头弱 → GAE 优势噪声大；③ 118 局 / 3,913 步对卡牌策略域远远不足，BC 锚 + KL 护栏把策略压在 r4 附近；④ 自采败局轨迹里没有新的获胜策略可模仿，需要更强对手对局 / 自我对弈 / 搜索采样才能产生正优势样本。
- **资源口径**：当前后台另有 100M 训练、Reanalysis、fidelity audit、PPO round-011、l1 sidecar 等在跑；CPU 避让下一轮 60 局采集约 15–20 min、3 epoch 训练约 45 min、120 局验收约 15–20 min（iter2 训练 wallSeconds 2731s）。未启动 57×400 放量。
- **遗留工程问题**：iter2 采集末段 DH 宿主与侧车出现一次空闲死锁（CPU 0、无报错），已终止该进程；该牌组训练数据为 18 局。死锁根因待查（疑似侧车 stdin/stdout 管道挂起或挂起决策未被回答），不影响已落盘记录。

### 6.7 v7.8 · 适配层 + DAgger 蒸馏 + iter3 闭环（2026-12-21）

**本轮新增工程（全部限定在 `training/v77/hp-train/`，未改共享 `encoding.py`/`model_v77.py`）**

- **本地类型扩容与兼容加载** `hp_adapter.py`：深拷贝 v75 词表，把缺失的 `ACTIVATE_LOCATION` 补进 `actionTypes`（`OTHER` 固定末尾）；`load_compatible()` 对嵌入行数扩容、线性层输入维变化按重叠部分复制、新增行保留初始化。`test_hp_adapter.py` 单测通过：ACTIVATE_LOCATION 落独立类型、旧 checkpoint 类型嵌入前 `old_n` 行逐行保留。
- **DAgger 标注管线** `dagger_label.py`：长驻拉起 v73 HP 桥接子进程，对我方策略在真对局落盘的公开状态取 HP 专家动作下标 / 软分布 / 价值，落 `v77-dagger-1` JSONL；训练器在 on-policy 状态上做专家 CE + 软分布 KL + 向专家价值回归。
- **训练器扩展** `ppo_train_hp.py`：接 DAgger 批次与损失；奖励在终局 ±1 + 血量差上增加场面差（`board_coef`）与场面攻势（`pressure_coef`）shaping；支持牌组白名单；教师分片 `global` 宽度落后时右侧零填充对齐模型 `G=20`。
- 评测侧车/离线加载同样走 `load_compatible`；`eval_hp.py` 新增 `--no-offline`（纯采集/闭环，跳过教师分片离线 top1）。

**iter3 训练（warm start iter2-best；聚焦 quest-druid / hist_053）**

- 数据：137 局 / 3,923 步，5 胜 132 负，winrate 3.65%；DAgger 标注 400 条；rewardMean -0.045，healthDiffMean -0.6402，valueMean 0.0089；wallSeconds 2669.5。
- 曲线（ep1 → ep2）：

| epoch | policyLoss | valueLoss | entropy | bcLoss | klRef | daggerCe | daggerKl | daggerValue |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 0.0231 | 0.5437 | 1.2381 | 1.0399 | 0.0410 | 0.8399 | 0.1895 | 5.4282 |
| 2 | 0.0081 | 0.5435 | 1.2255 | 1.0129 | 0.0481 | 0.7796 | 0.1992 | 5.2971 |

**iter3 真闭环验收（6 弱项；ourFailures=0 / hpFailures=0）**

| 牌组 | r4-fix 基线 | iter3 |
|---|---:|---:|
| quest-druid | 0/20 = 0.000 | 2/40 = 0.050 |
| quest-warlock | 7/20 = 0.350 | 15/40 = 0.388（1 平） |
| egg-warrior | 4/20 = 0.200 | 6/40 = 0.150 |
| hist_053 | 0/20 = 0.000 | 0/40 = 0.000 |
| solo_7 | 2/20 = 0.100 | 4/40 = 0.100 |
| starter-DH | 4/20 = 0.200 | 6/40 = 0.150 |
| **合计** | **17/120 = 0.1417** | **33.5/240 = 0.1396** |

**Wilson 95% 区间与对比（如实，未达标）**

| 权重 | 局 | 胜率 | Wilson 下界 | Wilson 上界 |
|---|---:|---:|---:|---:|
| r4-fix 基线 | 120 | 0.1417 | 0.0904 | 0.2152 |
| RL iter1 | 120 | 0.1417 | 0.0904 | 0.2152 |
| RL iter2 | 120 | 0.1333 | 0.0838 | 0.2056 |
| RL iter3 | 240 | 0.1396 | 0.1014 | 0.1891 |

- **结论**：iter3 点估 13.96%，与基线 14.17% 区间高度重叠，统计上不可区分；**未向 65.23% B 锚点爬升**。warlock 小幅上行，egg/DH 小幅上行但仍在噪声内；hist_053 两轮 0/40，druid 近 0。样本 20–40 局/套，`sampleSufficient=false`。
- **诊断数字**：价值 loss 0.5435 走平（高于 iter2 的 0.352），价值头 valueMean 0.0089 低于真实胜率 ~0.14；DAgger 价值回归 MSE 仍 ~5.3（HP 专家价值尺度与我方 ±1 回报不一致，尚未做尺度对齐/校准）；daggerCe 0.78、daggerKl 0.20，on-policy 状态上专家动作仍有分歧；熵 1.23 未明显收敛。
- **归因**：① on-policy 轨迹集中在两个最差牌组、几乎全败（3.65% 胜、healthDiff -0.64），正优势样本稀缺；② 价值头未校准，GAE 优势噪声大；③ DAgger 专家价值尺度错位，价值回归反而抬高 valueLoss；④ 现有 BC 锚 + KL 护栏仍把策略压在 r4 附近。
- **资源口径**：iter3 训练 wallSeconds 2669.5（CPU 避让、系统 Python 3.12 + torch 2.15 CPU）；闭环 240 局（镜像 2 席位 × 20/套）。本轮未达“每轮 ≥2,000 局”扩量目标；聚焦采集在 CPU 竞争下出现与 iter2 DH 同类的慢/挂起迹象，部分新采集轨迹为部分盘。**57×400 放量仍未启动**（前置条件：单轮闭环稳定提升，当前未满足）。

### 6.8 v7.8 · 价值口径对齐 + 扩量 + 降 BC/KL 激进更新 + iter4 闭环（2026-12-21）

**本轮修复（全部限定 `training/v77/hp-train/`，未改共享 `encoding.py`/`model_v77.py`）**

- **价值尺度对齐**：`ppo_train_hp.py` 新增 `_norm_value(raw)`（sigmoid，截断 [-20,20]），把 HP 专家原始 value-logit 归一到 [0,1]，与我方 sigmoid 价值头、[0,1] 回报口径对齐；终局回报改为 胜 1 / 平 0.5 / 负 0，场面/血量/攻势 shaping 以 0.25 权重并入并截断 [0,1]。旧尺度错位曾导致 daggerValue MSE ~5.3 抬高 valueLoss。
- **纯价值回归校准** `calibrate_value.py`：冻结策略/编码器，只训练价值头，回报 [0,1]；报告 train/val MSE、分档校准、ECE。
- **DAgger 超时/重试加固** `dagger_label.py`：后台线程读桥接 stdout 入队列，主线程 30s 超时等待；超时/挂起自动重启桥接并重试一次，二次失败才跳过；汇总 `timeouts` / `bridgeRestarts`。

**价值头校准数字（quest-druid + hist_053，240 局 / 6,598 例，2 epoch，CPU）**

| 指标 | 校准前 | 校准后 |
|---|---:|---:|
| train MSE | 0.0528 | 0.0472 |
| val MSE | 0.0524 | **0.0517** |
| ECE | — | **0.0458** |

- 校准分档：`[0.0,0.2)` n=1290，pred 0.0072 / real 0.0512；高档位样本极少（17/5/3/4），低段轻微欠估；valueMeanBefore 0.0572。val MSE 0.0517 < 0.35 目标，价值口径错位已消除。注：校准脚本只出指标、未持久化权重，价值头由 PPO 训练从头再训。

**on-policy 扩量与 DAgger 标注**

- 聚焦 quest-druid / hist_053 扩采：druid 360 条记录、hist 360 条记录，聚焦合计 **720 条**（镜像两席位；对应对局数为记录数 /2）；全量 RL 35,401 条记录 / 1,120 局。闭环采集 ourFailures=0 / hpFailures=0，无挂起。
- DAgger：`dagger-iter4.jsonl` 2,000 条（skipped 0，31.1s）；`dagger-iter4b.jsonl` 2,000 条（skipped 0，**timeouts 0 / bridgeRestarts 0**，10.6s）。合计 4,000 条，训练器编码后载入 2,511 条。

**iter4 训练（warm start iter3-best；白名单 druid/hist；max-steps 300/epoch）**

- 超参：lr 2e-4，ent-coef 0.03，**bc-coef 0.15**（iter3 0.25 量级）、**kl-ref-coef 0.01**（iter3 0.02 量级），dagger-coef 0.3、**dagger-value-coef 0.1**（归一目标后下调），shape/board/pressure 0.3/0.15/0.1。
- 数据：720 局 / 20,340 步，38 胜 682 负，winrate 0.0528；rewardMean 0.0019，healthDiffMean -0.5996，valueMean 0.0234；wallSeconds 542.8。受 max-steps 闸门，实际完成 1 个 epoch。
- 曲线（ep1）：

| epoch | policyLoss | valueLoss | entropy | bcLoss | klRef | daggerCe | daggerKl | daggerValue | loss |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 0.0284 | **0.0089** | 0.5342 | 0.4701 | 0.0282 | 0.4227 | 0.2008 | **0.0768** | 0.2523 |

- valueLoss 0.0089（< 0.35 目标），daggerValue 0.0768（iter3 5.30）；价值回归已对齐。熵由 iter3 1.24 降到 0.53，需在闭环中观察是否过度锐化/过拟合。

**iter4 真闭环验收（6 弱项；ourFailures=0 / hpFailures=0；镜像 40 记录/套）**

| 牌组 | iter3 | iter4 | Wilson 95（iter4） |
|---|---:|---:|---:|
| quest-druid | 2/40 = 0.050 | **8/40 = 0.200** | [0.105, 0.348] |
| quest-warlock | 15/40 = 0.388 | **19/40 = 0.475** | [0.329, 0.625] |
| egg-warrior | 6/40 = 0.150 | 6/40 = 0.150 | [0.071, 0.291] |
| hist_053 | 0/40 = 0.000 | 0/40 = 0.000 | [0.000, 0.088] |
| solo_7 | 4/40 = 0.100 | 6/40 = 0.150 | [0.071, 0.291] |
| starter-DH | 6/40 = 0.150 | 3/40 = 0.075 | [0.026, 0.199] |
| **合计** | **33.5/240 = 0.1396** | **42/240 = 0.1750** | [0.1322, 0.2281] |

**Wilson 95% 区间与对比（如实）**

| 权重 | 局（记录） | 胜率 | Wilson 下界 | Wilson 上界 |
|---|---:|---:|---:|---:|
| r4-fix 基线 | 120 | 0.1417 | 0.0904 | 0.2152 |
| RL iter1 | 120 | 0.1417 | 0.0904 | 0.2152 |
| RL iter2 | 120 | 0.1333 | 0.0838 | 0.2056 |
| RL iter3 | 240 | 0.1396 | 0.1014 | 0.1891 |
| **RL iter4** | **240** | **0.1750** | **0.1322** | **0.2281** |

- **结论**：iter4 点估 17.50%，较 iter3 13.96% +3.54pp、较基线 14.17% +3.33pp；warlock 47.5%、druid 20.0% 为主要上行来源，solo 小幅上行。但 95% CI 仍与基线/iter3 重叠（下界 13.22% 高于 iter3 下界 10.14%，上界 22.81% 仍越界），**属可观测的上行信号，尚未构成统计显著的稳定爬升**，距 65.23% B 锚点仍远。
- **遗留短板**：hist_053 三轮 0/40，DH 7.5%、egg/solo 15% 仍在噪声低段；on-policy 正优势样本稀疏（38 胜/720 局），PPO 优势估计噪声大；本轮仅 1 个 epoch、聚焦两套，其余四套行为主要靠 warm-start 与 DAgger 软标签维持。
- **资源口径**：iter4 训练 wallSeconds 542.8（CPU 避让）；闭环 240 记录（镜像两席位 × 20 对局/套）。**57×400 放量仍未启动**（前置条件：单轮闭环显著提升且 CI 下界脱离基线，当前未满足）。100M / HsSim / V77 训练未停未改。


### 6.9 v7.8 · hist/DH 定向 DAgger + AWR/正样本过采样 + 教师价值引导 + iter5 闭环（2026-12-21）

**本轮目标**：对三轮 0/40 的 `hist_053` 与 7.5% 的 `starter_demonhunter` 定向破零；DAgger 各扩样 ≥1,000 条，启用正样本/AWR 过采样与教师价值引导；每轮 240 局真闭环（6 弱项 ×40 记录），分套报 Wilson，禁止离线 top1 冒充闭环。改动全部限定 `training/v77/hp-train/`，未改共享 `encoding.py`/`model_v77.py`，加载走 `hp_adapter` 兼容层。

**定向扩样与 DAgger 标注（on-policy 状态，公开观测，0 泄漏）**

- 新采集：hist_053 镜像 120 记录（1 胜 /119 负，ourFailures/hpFailures 0）；starter_DH 镜像 120 记录（7 胜 /113 负，ourFailures/hpFailures 0）。全量 RL 轨迹盘点 1,600 局 /51,227 步：hist 520、druid 400、DH 258、egg 140、warlock 142、solo 140。
- DAgger 标注修复：`dagger_label.py` 原先只取 `actions` 字段，新轨迹我方侧记录用 `actions`、HP 侧记录用 `legalActions`；HP 侧无我方决策被误判为超时并反复重启桥接。已加 `legalActions` 回退字段，非我方记录直接跳过（不重启桥接）。
- 标注产物：`dagger-iter5.jsonl`（DH）2,000 条，12.1s，timeouts 0 / bridgeRestarts 0；`dagger-iter5-hist.jsonl`（hist）1,200 条，8.5s，timeouts 0 / bridgeRestarts 0。连同 iter4 两份 4,000 条，训练器编码后载入 **7,200 条**专家标签（动作下标 / 软分布 / 教师价值）。

**iter5 训练（warm start weights-iter4-best；全 6 弱项 RL 轨迹；1 epoch，max-steps 450，CPU 避让）**

- AWR / 正样本过采样：获胜对局 ×2.0；失败局领先（healthDiff>0）按血量差 +0.5 斜率；advantage>0 按 AWR 斜率 ×1.0 上调，单样本权重封顶 3.0。加权有放回采样替代原置换。
- 教师价值引导（`--dagger-guide 0.5`）：DAgger 专家模仿损失按教师价值 `hp_value∈[0,1]` 加权，`guide=(1+0.5·(hv-0.5))` 截断 [0.5,1.5]，高教师价值局面加大专家动作 CE/KL 权重。
- 数据：1,600 局 /51,227 步，159 胜 1,440 负 1 平，on-policy winrate 0.0997；rewardMean 0.0031，healthDiffMean -0.5195，valueMean 0.1000；positiveSamples（advantage>0）18,471，winningEpisodes 159；wallSeconds 1,021.9。
- 曲线（ep1，450 步）：

| epoch | policyLoss | valueLoss | entropy | bcLoss | klRef | daggerCe | daggerKl | daggerValue | loss |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 0.0102 | **0.0093** | 0.3290 | 0.2902 | 0.0103 | 0.2317 | 0.1060 | **0.0235** | 0.1364 |

- 分步耗时（CPU 4 线程、避让 100M/server）：PPO 前向 0.364s、教师 BC 0.509s、DAgger 0.361s、反向 1.036s，均值 2.27s/步。价值口径延续 iter4 [0,1]；valueLoss 0.0093、daggerValue 0.0235 仍在低位。

**iter5 真闭环验收（6 弱项 ×40 记录；ourFailures=0 / hpFailures=0；returnCode 0；`--no-offline`，未出离线 top1）**

| 牌组 | iter4 | iter5 | Wilson 95（iter5） |
|---|---:|---:|---:|
| quest-druid | 8/40 = 0.200 | 6/40 = 0.150 | [0.0706, 0.2907] |
| quest-warlock | 19/40 = 0.475 | 12/40 = 0.300 | [0.1807, 0.4543] |
| egg-warrior | 6/40 = 0.150 | 5/40 = 0.125 | [0.0546, 0.2611] |
| hist_053 | 0/40 = 0.000 | **1/40 = 0.025** | [0.0044, 0.1288] |
| solo_7 | 6/40 = 0.150 | 2/40 = 0.050 | [0.0138, 0.1650] |
| starter-DH | 3/40 = 0.075 | 4/40 = 0.100 | [0.0396, 0.2305] |
| **合计** | **42/240 = 0.1750** | **30/240 = 0.1250** | **[0.0890, 0.1728]** |

**Wilson 95% 区间与对比（如实）**

| 权重 | 记录 | 胜率 | Wilson 下界 | Wilson 上界 |
|---|---:|---:|---:|---:|
| RL iter3 | 240 | 0.1396 | 0.1014 | 0.1891 |
| RL iter4 | 240 | 0.1750 | 0.1322 | 0.2281 |
| **RL iter5** | **240** | **0.1250** | **0.0890** | **0.1728** |

- **判定**：iter5 点估 12.50%，较 iter4 17.50% **回落 5.00pp**，Wilson 下界 8.90%（iter4 13.22%），CI 仍相互重叠但位置下移，**未形成显著爬升，反而出现可观测回撤**。距 65.23% B 锚点仍远。
- **破零情况**：hist_053 取得首胜 1/40（三轮 0/40 后首次非零），但 Wilson 下界 0.44%、上界 12.88%，统计上仍处零胜区间，**只算形式破零，未构成有效突破**；DH 4/40=10.0%（iter4 7.5%），点估 +2.5pp，CI 重叠，仍在噪声低段。其余四套（druid/warlock/egg/solo）本轮均回落。
- **方法 / 成本 / 提升（如实记录）**：本轮“教师价值 ranking”信号 = HP 桥接单次前向的 expertValue + 软分布 KL 按价值加权；**短搜索 / 自我对弈 rollout 估值本轮未实现**（离线无可用模拟器，未接自对弈 MCTS/rollout），不能表述为完整搜索引导。成本：训练 1,021.9s（CPU 4 线程避让），DAgger 标注合计约 20.6s，闭环 240 记录。提升：闭环点估未升反降，hist 仅形式破零 1 局。
- **初步归因（待下一轮验证，不夸大）**：① on-policy 胜局仅 159/1,600，优势估计噪声大，AWR 在稀疏胜局上加权易放大噪声；② 450 步 /1 epoch 调整有限，且新采集的 hist/DH 轨迹本身胜率极低，模仿的我方状态分布仍以败局为主；③ 教师价值引导向高教师价值局面加权，可能与低质量 on-policy 状态冲突。正样本过采样/价值引导的净增益本轮为负，需下一轮在更小学习率、更稳优势估计与更多胜局样本下复测。
- **资源口径**：57×400 放量仍未启动（前置条件：单轮闭环显著提升且 CI 下界脱离基线，当前未满足）。100M 训练 server.py、rl_sidecar 未停未改；本轮未 bump/build/push。



1. **诊断结论：编码错配主因已修，剩余为 BC / 策略上限（当前首要瓶颈）**。`policy_server.py` + 宿主 `PyPolicy.cs`
   已接入 `Program.cs`（`--our-policy v77 --v77-weights <pt>`）；侧车归一化 wrapper bug 修复后两路编码 0 逐键 diff，
   post-fix 120 局 17/120=14.17%（ourFailures/hpFailures 均 0），与修复前 13.33%–15.00% 同处噪声区间，离线 top1
   与实战仍脱钩。判定：**不再是解码/编码错配，需从行为克隆转向对局回报强化**。

   **RL 改造设计（warm start r4/HP 轨迹，待落码）**

   - **复用骨干**：V77Net 已有 `policyLogits` / `value(Logits)` / `deckLogits` / `bagLogits` 头，直接作 actor-critic；
     从 `weights-v77-hp-r4-best.pt`（ep1 composite）warm start，避免从零探索。
   - **回报 shaping**：终局 R = {+1 胜, -1 负, 0 平}；过程 shaping 用双方血量差、场面随从数/攻击力差、节奏（费用利用率）
     做温和折扣加成，避免终局稀疏信用分配；价值头回归局内回报，不再只对齐 HP 估值。
   - **算法混合**：PPO（ratio clip、GAE γ/λ、价值 MSE、熵正则、minibatch、KL 护栏）为主；叠加 on-policy 自对弈 +
     对外挑战 HP；保留 BC 教师 KL 锚项（`bc-coef`），防止策略漂移偏离合法/合理动作。现有 `training/v77/train/ppo_train.py`
     是 20/16 维 JS 模型，不复用其骨干，只借鉴 GAE/clip/anchor KL 实现。
   - **数据回路**：需在宿主侧记录我方模型逐步决策（obs + 选中动作 + oldLogp + 终局胜负/血量差），落为 RL 轨迹 JSONL；
     现 `HpRecorderPolicy` 主要落 HP 侧决策，我方侧决策经侧车但未持久化观测，这是 RL 落码前要补的第一块。
   - **优先级与闸门**：先打 6 弱项（druid/warlock/egg/hist_053/solo_7/DH）× 20 局双向 = 120 局闭环，先回到
     65.23% B 锚点；过闸后再扩 ≥57 套 × 400 局，报每套胜率与 Wilson CI 下界（目标整体 >75–80%、CI 下界 >70%、
     每套正胜率）。样本不足一律 `sampleSufficient=false`，不虚报。
   - **资源约束**：GPU 让给 100M / 10M Reanalysis；RL 先 CPU / 小显存，不停 v3 训练、fast HsSim、monitor。
2. **样本量与闭环规模仍不足**：数据集 20,451 例 / 566 局；闭环 pilot 每牌组 20 局，`sampleSufficient=false`。
   在动作空间对齐与对局优化方案落地前，**不扩 57×400**；待单套权重闭环 pilot 胜率站上锚点并显著改善后，再按
   ≥57 套 × 400 局放量，先稳过 65.23% B 锚点，再冲 ≥75–80% 且 CI 下界 >70%。
3. **价值标签偏斜**：本批 HP 侧胜负分布不均（部分牌组 HP 全负），价值头为辅助项；放量后需复核价值校准，
   ep3 价值头变差（vLL 0.5579）也提示价值目标需单独加权或清理偏斜标签。
4. **HP 编码器/桥接升级中**：另一个 agent 在改 v73 侧编码器与桥接；本侧只做只读引用。v7.8 已通过回放桥接把
   15,665 条错位标签重对齐回收（20,451 全部命中），不再依赖桥接侧暴露子集映射；接口变化后需回归 smoke 对局与审计。
5. **未做跨引擎规则校准**：HP 决策来自 SoloStone 引擎；与 HsSim/JS 自研引擎的奥秘/亡语/buff/复制/光环
   口径差异尚未逐张核对，跨引擎对手身份需校准后再纳入课程配比。

## 8. 合规自查清单

- [x] 轨迹不含对手手牌/牌库/奥秘身份；审计 0 泄漏
- [x] AGPL 源码/权重/编译产物隔离在 `.tmp` 与 `third_party`，未进发布树
- [x] HP 第三方产物未复制到 `training/v77/hp-train/checkpoints` 之外的发布位置；大体积产物已 gitignore
- [x] v3 训练 / fast HsSim / monitor 未停未改；采集并发 ≤2
- [x] 弱项牌组定向加权已登记 `hp-opponent-pool.json`
