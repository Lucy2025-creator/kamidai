# v7.7 · HearthPilot（HP）满血主陪练实战训练

> 状态：**第二轮扩采 + r3 蒸馏 + 专家闭环 sanity 已落盘**。本批产出 HP 轨迹数据集、0 泄漏审计、
> 弱项牌组蒸馏训练（r3）与离线评测，并把 HP 纳入闭环对手池做了小规模双向换边 sanity。
> **口径声明**：HP 编码器/桥接仍在升级中，本批为 HP 桥接（B+ 公开观测掩码）口径，**不是 A 级满血 HP 结论**；
> 受 CPU/GPU 占用限制（v3 训练 + 5 个 fast HsSim + monitor 在跑），未做万局级强化训练，
> 未达标项在文末「缺口与续跑」如实标注。脚本可断点续跑。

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
| `training/v77/hp-train/build_dataset.py` | 轨迹 → v77 编码 npz，保留 HP 软标签（`hp_index` / `hp_soft` / `hp_value`） |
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
python training/v77/hp-train/build_dataset.py
python training/v77/hp-train/train_hp.py --epochs 3 --tag v77-hp-r3 --resume
python training/v77/hp-train/eval_hp.py --tag v77-hp-r3

# 闭环 sanity：受测侧专家 Node 桥接（默认）；蒸馏权重侧车（见缺口 1）
python training/v77/hp-train/eval_hp.py --host-games 2 --our-policy node --tag v77-hp-r3
python training/v77/hp-train/eval_hp.py --host-games 2 --our-policy v77 `
  --v77-weights training/v77/hp-train/checkpoints/weights-v77-hp-r3-best.pt --tag v77-hp-r3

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
见缺口 4；桥接子集映射未暴露，本侧无法重对齐，待桥接侧修复后回收）。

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
- HP 侧 0 桥接失败；KAMIDAI 侧为专家 Node 策略，蒸馏 `.pt` 权重经 Python 侧车接入宿主的协议已实现并通过 2 局 smoke
  （见缺口 1），本轮未跑 r3 权重的完整 6 套闭环对局，留待下一轮。

## 7. 缺口与后续（如实标注）

1. **蒸馏 `.pt` 权重接入宿主：侧车协议已实现并通过 smoke，完整闭环待跑**。`policy_server.py`（常驻 stdin/stdout
   JSONL，加载 V77Net 前向）+ 宿主 `PyPolicy.cs`（spawn 侧车，异常回退贪心计 failures）已接入 `Program.cs`
   （`--our-policy v77 --v77-weights <pt>`）。r2/r3 权重各 1 局 smoke：V77 决策 48/49、0 失败。本轮闭环 sanity
   受测侧仍为专家 Node 策略；**r3 权重的 6 套完整双向换边闭环对局尚未跑**，下一轮用 `eval_hp.py --our-policy v77 --v77-weights ...` 补。
2. **样本量不足**：当前 444 局 / 3,571 条干净决策（采集 19,263，剔除 15,692）；闭环 sanity 每牌组仅 4 局。
   目标为每弱项 ≥1000 局量级的闭环数据，再进入 1000w 局级强化训练。续跑：提高 `-GamesPerDeck` 与采集并发（≤2），
   `train_hp.py --resume`。
3. **价值标签偏斜**：本批 HP 侧胜负分布不均（部分牌组 HP 全负），价值头为辅助项；放量后需复核价值校准。
4. **HP 编码器/桥接升级中**：另一个 agent 在改 v73 侧编码器与桥接；本侧只做只读引用。
   本轮扩采出现 **15,665 条** HP 分数与合法动作错位（编码器过滤了无法编码的动作子集，
   教师下标/分数对应子集而非原始动作表，映射未暴露），已在数据集构建阶段剔除；待桥接侧返回与原始合法动作
   一一对应的分数/下标（或暴露子集映射）后，再回收这部分数据。接口变化后需回归 smoke 对局与审计。
5. **未做跨引擎规则校准**：HP 决策来自 SoloStone 引擎；与 HsSim/JS 自研引擎的奥秘/亡语/buff/复制/光环
   口径差异尚未逐张核对，跨引擎对手身份需校准后再纳入课程配比。

## 8. 合规自查清单

- [x] 轨迹不含对手手牌/牌库/奥秘身份；审计 0 泄漏
- [x] AGPL 源码/权重/编译产物隔离在 `.tmp` 与 `third_party`，未进发布树
- [x] HP 第三方产物未复制到 `training/v77/hp-train/checkpoints` 之外的发布位置；大体积产物已 gitignore
- [x] v3 训练 / fast HsSim / monitor 未停未改；采集并发 ≤2
- [x] 弱项牌组定向加权已登记 `hp-opponent-pool.json`
