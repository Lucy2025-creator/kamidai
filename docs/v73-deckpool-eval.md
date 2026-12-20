# KAMIDAI v7.3 · A4 大牌组池外推评测报告（v6.5 vs 内置策略）

> 生成时间：2026-12-20（Asia/Shanghai）
> 评测对象：当前部署 AI v6.5（`src/v5/expert-weights.js`，本批未传 `--weights`）
> 引擎：SoloStone / SabberStoneCore（HsBench 隔离临时分支 `HsBenchDeckPool`，third_party 共享 harness 未改动）
> 约束：未修改 `src/v5/expert-weights.js`；未停止/重启 SoloStone 100M 后台；未触碰 A1 strength 产物与其他子任务目录；未执行 git commit/push。

---

## 1. 结论先行

### 1.1 大牌组池整体胜率（v6.5 我方 · 严格隐藏信息 · 双向换边）

| 对手 | 有效对局 | 胜 | 负 | 平 | 胜率 | Wilson 95% CI | 失败对局 | 门槛判定 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **score**（主外推基准） | 3792 | 2212 | 1580 | 0 | **58.33%** | [56.76%, 59.89%] | 80 | 主基准，不设 99% 门槛 |
| greedy | 3871 | 2933 | 938 | 0 | **75.77%** | [74.39%, 77.09%] | 1 | **FAIL**（胜率与 CI 下界均 < 99%） |
| random | 3871 | 3562 | 308 | 1 | **92.03%** | [91.14%, 92.84%] | 1 | **FAIL**（胜率与 CI 下界均 < 99%） |
| mcts | — | — | — | — | 未跑 | — | — | **未跑**（本轮算力未覆盖，见 §8） |

- 硬门槛（新口径）：对 greedy / random / mcts 每对手 ≥2000 局、胜率 ≥99% 且 95%CI 下界 ≥99%。本轮 greedy/random 有效局均 ≥3871（样本量条件满足），但胜率与 CI 下界均未达 99%，**两门均 FAIL**；mcts 未跑。
- 主外推结论：v6.5 在 44 套社区牌组池上对强内置 score 为 **58.33%**（CI 下界 56.76%），属于“小幅领先 score”水平；对 greedy 75.77%、对 random 92.03%。牌组间方差较大（见 §5），外推到未抽样牌组需保守。

### 1.2 一句话

v6.5 在大牌组池上对 score 略占优（58.3%），但距离“碾压内置弱策略”的 99% 硬门槛尚有明显差距：对 greedy 仅 75.8%、对 random 92.0%；mcts 本轮未测。

---

## 2. 环境与约束遵守

- 项目根：`D:\DSH\Future\kamidai`；Node v22.23.2（sandbox_runtime 自带 `node.exe`）；.NET 10 SDK（`.tmp/dotnet-sdk`）。
- 运行 Node / dotnet 前设置 `TEMP/TMP` 指向 `.tmp/t`；未占用系统临时目录。
- **未修改**：`src/v5/expert-weights.js`；A1 专有文件（`scripts/v71-hsbench-model.mjs`、`monitor/strength.*`、`training/v73/strength/`）；其他子任务目录（`training/v73/train|hearthpilot|opensource/`）。
- SoloStone 后台进程（pid 37588）全程未停止、未重启。
- 仅新增/写入：`scripts/v73-deckpool-*.mjs`、`training/v73/deckpool/`、`docs/v73-deckpool-eval.md`，以及自有临时目录 `.tmp/v73-deckpool/`。
- 未执行 `git commit` / `git push`。

### 2.1 评测模型元信息（桥接回传）

| 项 | 值 |
| --- | --- |
| 权重版本 | v6.5（tag `v65-final`，trainedAt 2026-12-18T18:44:52Z） |
| 训练规模 | 48150 局 / 874478 样本 / 20 维特征 / 4 代自对弈 |
| 决策宽度 / 深度（score 局） | 平均 9.34 候选 / 深度 1 |
| 桥接决策耗时 | 平均 1.231 ms/批 |
| 桥接侧决策回退 | 429 次（score）/ 417 次（greedy）/ 328 次（random），回退到贪心，不计为对局失败 |

---

## 3. 牌组池抽样方法（可复现）

### 3.1 来源与 eligibility

- 源库：`src/v5/deck-db.js` 的 `DECK_DB`，共 **441 套**，11 职业（经典 9 + 恶魔猎手 + 死亡骑士）。
- 引擎卡池：`third_party/SoloStone/facts/violet-hold-2026-09.json`（`cards ∪ overlay.cards`）。牌张 id 归一化：去 `hs_` 前缀、大写；`CORE_` 前缀二次回退匹配。
- 纳入条件：职业在支持表内；牌组 ≥20 张；**全部牌张可被引擎卡池解析**。
- 结果：**403 套合格**，**38 套排除**（均为含未解析牌张；无职业不支持/牌组过小的排除项）。

| 职业 | 合格池 | 抽样 |
| --- | ---: | ---: |
| warrior | 34 | 4 |
| shaman | 35 | 4 |
| rogue | 28 | 4 |
| paladin | 32 | 4 |
| hunter | 35 | 4 |
| druid | 39 | 4 |
| warlock | 36 | 4 |
| mage | 45 | 4 |
| priest | 45 | 4 |
| demonhunter | 33 | 4 |
| deathknight | 41 | 4 |
| **合计** | **403** | **44** |

### 3.2 抽样算法（确定性、固定 seed）

- seed：`20261220`；PRNG：mulberry32。
- 每职业内 Fisher–Yates 洗牌后，按 `aggro → midrange → control → combo` 轮询抽取，保证 archetype 覆盖；每职业 4 套，共 **44 套**。
- 抽样结果：aggro 12 / midrange 11 / control 11 / combo 10。
- 产物：`training/v73/deckpool/decks.json`（含每套原始 id、归一化引擎 id、解析状态、排除清单与未解析牌张）。

> 复现：`node scripts/v73-deckpool-sample.mjs`（可选 `--per-class 4 --seed 20261220`）。

---

## 4. 评测协议

- **隐藏信息**：策略与特征只读公开场面 + 己方手牌；对手手牌/牌库仅取张数、奥秘仅取数量，不读牌张身份（与 v72 strength 同一引擎口径）。
- **配对与换边**：44 套池内有序对 `(A,B)` 全配对；每个有序对打 1 局，同 seed 双向换边各一局（seat 1 / seat 2），消除先后手偏差；`A=B` 的镜像对局单独标记统计。
- **对局规模**：每对手 44×44×2 = **3872** 个对局位；失败对局单列，不计入胜率（不记负/平）。
- **置信区间**：Wilson 95% CI；平局按半分计入 score。
- **对手策略**：
  - `score`：公开盘面评分（SabberStoneCoreAi ScoreAgent 口径，场面攻击/血量/数量/嘲讽/英雄血甲/手牌/武器/法力加权）。
  - `greedy`：公开信息贪心，不克隆局面、不深度搜索。
  - `random`：合法动作均匀随机。
  - `mcts`：本轮未跑。
- **可复现 seed**：score/greedy `seed-start=0`；random `seed-start=100000`。

---

## 5. 分职业结果（v6.5 我方胜率）

### 5.1 主基准：vs score

| 职业 | 有效局 | 胜率 | 95% CI |
| --- | ---: | ---: | --- |
| deathknight | 345 | 76.23% | [71.47%, 80.42%] |
| hunter | 346 | 68.79% | [63.72%, 73.44%] |
| paladin | 343 | 66.76% | [61.62%, 71.54%] |
| priest | 345 | 64.35% | [59.16%, 69.22%] |
| mage | 347 | 61.67% | [56.45%, 66.63%] |
| warrior | 345 | 59.13% | [53.87%, 64.19%] |
| demonhunter | 344 | 54.94% | [49.66%, 60.12%] |
| rogue | 344 | 51.74% | [46.47%, 56.98%] |
| shaman | 344 | 51.74% | [46.47%, 56.98%] |
| warlock | 345 | 44.35% | [39.20%, 49.62%] |
| druid | 344 | 41.86% | [36.77%, 47.14%] |

### 5.2 对照：vs greedy / vs random（分职业）

| 职业 | vs greedy 胜率 | 95% CI | vs random 胜率 | 95% CI |
| --- | ---: | --- | ---: | --- |
| deathknight | 86.93% | [83.01%, 90.06%] | 98.30% | [96.33%, 99.22%] |
| hunter | 84.09% | [79.90%, 87.54%] | 97.73% | [95.58%, 98.84%] |
| paladin | 80.97% | [76.54%, 84.72%] | 96.87% | [94.48%, 98.24%] |
| priest | 83.81% | [79.60%, 87.29%] | 95.17% | [92.40%, 96.96%] |
| warrior | 78.41% | [73.82%, 82.39%] | 94.89% | [92.06%, 96.74%] |
| rogue | 77.56% | [72.91%, 81.60%] | 91.19% | [87.77%, 93.73%] |
| shaman | 73.58% | [68.74%, 77.91%] | 91.48% | [88.09%, 93.97%] |
| mage | 72.08% | [67.17%, 76.51%] | 88.49% | [84.74%, 91.42%] |
| demonhunter | 68.18% | [63.14%, 72.83%] | 89.20% | [85.53%, 92.03%] |
| warlock | 63.92% | [58.78%, 68.76%] | 82.67% | [78.37%, 86.27%] |
| druid | 63.92% | [58.78%, 68.76%] | 86.36% | [82.38%, 89.56%] |

> 职业强弱排序在三个对手间大体一致：DK / 猎 / 骑 / 牧偏强，术 / 德偏弱；但分职业 CI 多在 ±5–7pp，单职业排名不宜过度解读。

---

## 6. 分牌组结果与牌组间方差（vs score）

### 6.1 分布统计（44 套，每套约 84–88 局）

| 统计量 | 值 |
| --- | ---: |
| 均值 | 0.583 |
| 标准差 | 0.2104 |
| 最小值 | 0.0575 |
| Q1 | 0.4483 |
| 中位数 | 0.5632 |
| Q3 | 0.7791 |
| 最大值 | 0.9310 |
| 胜率 >50% 的牌组 | 27 / 44 |
| CI 下界 >50% 的牌组 | 19 / 44 |

### 6.2 最差 / 最佳 5 套（vs score）

**最差**

| 职业 | 牌组 | 局数 | 胜率 | 95% CI |
| --- | --- | ---: | ---: | --- |
| druid | ladder_wild_quest-druid | 87 | 5.75% | [2.48%, 12.76%] |
| demonhunter | starter_demonhunter | 86 | 12.79% | [7.29%, 21.47%] |
| warlock | ladder_wild_quest-warlock | 84 | 13.10% | [7.47%, 21.95%] |
| mage | ladder_wild_quest-mage-7 | 86 | 32.56% | [23.59%, 43.02%] |
| rogue | hist_066 | 86 | 37.21% | [27.75%, 47.77%] |

**最佳**

| 职业 | 牌组 | 局数 | 胜率 | 95% CI |
| --- | --- | ---: | ---: | --- |
| mage | ext_npc_npc-elemental-mage | 88 | 84.09% | [75.05%, 90.28%] |
| deathknight | ext_npc_npc-death-knight-aggro | 86 | 86.05% | [77.18%, 91.83%] |
| deathknight | ladder_standard_ghuun-blood-death-knight | 86 | 89.53% | [81.29%, 94.40%] |
| demonhunter | ext_npc_npc-void-soul-demon-hunter | 85 | 90.59% | [82.51%, 95.15%] |
| warrior | ladder_standard_yogg-control-warrior-3 | 87 | 93.10% | [85.76%, 96.80%] |

> 分牌组明细见 `training/v73/deckpool/per-deck-score.jsonl`（greedy/random 同名文件）。

### 6.3 镜像对照（同牌组双方）

| 对手 | 镜像局数 | 胜/负 | 胜率 | 95% CI |
| --- | ---: | ---: | ---: | --- |
| score | 86 | 48 / 38 | 55.81% | [45.29%, 65.84%] |
| greedy | 88 | 73 / 15 | 82.95% | [73.76%, 89.39%] |
| random | 88 | 85 / 3 | 96.59% | [90.45%, 98.83%] |

镜像对局双方使用同一套牌组，差距来自策略与先后手/随机性；score 镜像 55.8% 与整体 58.3% 接近，未见明显牌组侧偏置。

---

## 7. 失败对局说明

| 对手 | 对局位 | 失败对局 | 失败率 | 主要异常 |
| --- | ---: | ---: | ---: | --- |
| score | 3872 | 80 | 2.07% | `InvalidOperationException`（采样 49）、`ZoneException`（采样 1）；样本上限 50，完整清单见 `raw/model-score.json` matchups |
| greedy | 3872 | 1 | 0.03% | `ZoneException` |
| random | 3872 | 1 | 0.03% | `ZoneException` |

- score 失败集中在少数牌组（采样内 `ladder_standard_hex-mug-shaman` 15 次、`ext_npc_npc-recipe-infinity-paladin` 3 次、`ext_npc_npc-void-soul-demon-hunter` 2 次，其余各 1 次）。
- 失败对局已从胜率统计中剔除，**未记为负或平**；失败原因多为引擎对个别新版牌张效果/区域状态覆盖不全，属引擎覆盖局限，不代表牌组强度。
- 桥接侧决策回退（429/417/328）是我方单次动作评分失败后回退贪心，与对局失败是两回事，已在 `summary.json` 的 `model` 块单列。

---

## 8. 外推局限与未覆盖项

1. **牌组库性质**：DECK_DB 是社区/历史/天梯汇总牌组库，不等于天梯真人对局环境；8 套 solo 模板仅内部参照，不代表外推上限。
2. **引擎卡池覆盖**：facts 元 `violet-hold-2026-09` 对部分新版牌张覆盖不全；含未解析牌张的 38 套已排除，未计入胜率。
3. **样本量与 CI**：每牌组仅约 84–88 局，单牌组 CI 较宽；跨牌组方差为池内方差，不外推到未抽样牌组。
4. **内置对手水平**：score/greedy/random/mcts 为启发式/搜索策略，并非真人水平；胜率相对强弱只在本引擎口径内可比。
5. **mcts 未跑**：本轮三个对手中 greedy/random 各耗时约 24–29 分钟（8 worker），mcts 单局搜索成本更高，未纳入本轮；门槛判定中 mcts 记为“未跑”，B4 可直接复用本批脚本补测（见 §9）。
6. **隐藏信息口径**：评测在引擎公开观测下进行；对手卡组推断后验采样仅用于我方 rollout，不构成对隐藏信息的读取。

---

## 9. 复用 CLI（供 B1/B4 候选权重硬门槛评测）

```powershell
# 1) 抽样（确定性 seed，产物 training/v73/deckpool/decks.json）
node scripts/v73-deckpool-sample.mjs

# 2) 构建隔离 fork（仅当 .tmp/v73-deckpool/HsBench 被清理后需要）
node scripts/v73-deckpool-build.mjs

# 3) 跑评测（默认 v6.5 部署权重；对手任选 score,greedy,random,mcts）
node scripts/v73-deckpool-eval.mjs --opponents score,greedy,random,mcts --games 1 --workers 8

# 4) 仅基于 raw/*.json 重建汇总（不重复对局）
node scripts/v73-deckpool-eval.mjs --aggregate

# 5) 候选权重硬门槛评测（把 --weights 指向候选 json；脚本透传给 fork 桥接）
node scripts/v73-deckpool-eval.mjs --opponents score,greedy,random,mcts --weights path/to/candidate.json
```

参数：`--per-class`（抽样每职业套数，默认 4）、`--seed`（抽样 seed，默认 20261220）、`--games`（每有序对局局数，默认 1）、`--workers`（默认 8）、`--seed-base`（对局 seed 基准）、`--weights`/`--model`（候选权重路径，缺省走 v6.5 默认权重）。

门槛口径已固化在 `summary.json → config.gate`：`minGames=2000, minWinrate=0.99, minCiLower=0.99, gated=[greedy,random,mcts]`；每个对手的 `gate` 块给出 `gamesPassed / wrPassed / ciLowerPassed / pass`。

---

## 10. 交付文件清单

| 文件 | 说明 |
| --- | --- |
| `scripts/v73-deckpool-common.mjs` | 共享工具：路径、职业表、PRNG、卡池解析、Wilson CI、胜率统计 |
| `scripts/v73-deckpool-sample.mjs` | 分层 + archetype 均衡抽样，落盘 `decks.json` |
| `scripts/v73-deckpool-eval.mjs` | fork 对局调度、聚合统计、门槛判定、`--aggregate` 重建 |
| `scripts/v73-deckpool-build.mjs` | 隔离 fork HsBench 构建封装 |
| `training/v73/deckpool/decks.json` | 44 套抽样牌组（含原始/引擎 id、解析状态、排除清单） |
| `training/v73/deckpool/summary.json` | 整体/分职业/分牌组胜率、CI、方差、镜像、失败、门槛判定 |
| `training/v73/deckpool/raw/model-{score,greedy,random}.json` | fork HsBench 原始输出（含全部 matchups） |
| `training/v73/deckpool/per-deck-{score,greedy,random}.jsonl` | 每牌组胜率 + CI + 对手分布 |
| `training/v73/deckpool/per-class-{score,greedy,random}.jsonl` | 每职业胜率 + CI |
| `training/v73/deckpool/logs/model-*.log` | 各对手 fork 运行日志 |
| `docs/v73-deckpool-eval.md` | 本报告 |

### 附录：隔离 fork 说明

- fork 源码与构建产物位于自有临时目录 `.tmp/v73-deckpool/HsBench/`（`HsBenchDeckPool.exe`），**third_party/SoloStone 共享 harness 未改动**。
- 相对上游 HsBench 的最小增量：
  1. 新增 `DeckFileLoader.cs`：从 JSON 读取 `{decks:[{id,hero,cards}]}` 自定义牌组；
  2. `Program.cs` 解析 `--deck-file`；`BenchRunner.cs` 在指定牌组文件时用其替代 `BenchDecks.Allowed()`；
  3. fork `csproj` 引用已编译的 `SabberStoneCore.dll`，只读链接 `plugin/`、`research/` 源码，不重建引擎。
- 若 `.tmp` 被清理：从 `third_party/SoloStone/sim/HsBench` 拷贝上述源码，重新应用增量（1）（2），再跑 `scripts/v73-deckpool-build.mjs`。
