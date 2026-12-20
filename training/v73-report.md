# KAMIDAI v7.3.0 阶段报告

- 生成时间：2026-12-20T12:34:21.446Z
- 版本：v7.3.0（配置待发布；未替换 expert-weights.js）
- 数据口径：所有数字从真实产物读取；缺失字段标 “- / null”，不估算；JS 对局与 SoloStone 真实引擎局分列。

## 1. SoloStone 100M 进度

- 累计 **59,819,000 / 100,000,000**（59.82%），历史 32,000 + 本轮新增 59,787,000。
- v73 发布快照增量（相对 v72 快照 28,035,000）：**31,752,000 局**（计入 v73 账本）；滚动 2,564.9 局/秒，ETA 4.4 h，running=true，failures=0。
- 观测样本（本轮）：决策 3,488,760,244、局面 1,005,469,138、牌组摘要 2,385,064。
- **v73 新管线验收（未切换）**：等价/泄漏/监督/性能验收完成；运行中仍为 v72 greedy/random 3:1 后台，未停止。

| 阶段 | 名称 | random | score | mcts | greedy | hp |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 0 | warmup | 0.1 | 0.36 | 0.27 | 0.27 | 0 |
| 1 | internal-strong-ai | 0 | 0.4 | 0.3 | 0.3 | 0 |
| 2 | external-ramp | 0 | 0.18 | 0.16 | 0.16 | 0.35 |
| 3 | selfplay-challenge | 0 | 0 | 0 | 0 | 0.35 |
- 说明：v73 新管线要求 random 仅极早期 ≤10% 后归零，主力 score/mcts/greedy，后段 HP 主配比；HP phase 2 当前 blocked（无 HP 训练服务适配器），未伪造 HP 训练局。

## 2. 强度榜与方法论修复

- 来源：`training/strength-report.json`（2026-12-20T11:30:32.840Z）；节点 9；锚点 random=1000；轮次 0。

### 2.1 Elo（20 维主榜；legacy-16 单列）

| 节点 | Elo | 95% CI | 对局数 |
| --- | ---: | --- | ---: |
| v6.5（部署） | 1038.8 | [1037.9, 1039.6] | 6,656 |
| v6.6 | 1041.4 | [1040.4, 1042.2] | 6,144 |
| v7.0 | 1040.7 | [1039.8, 1041.5] | 6,144 |
| v7.1-LR | 1038.0 | [1037.0, 1039.0] | 6,144 |
| v7.1-MLP | 1047.2 | [1046.2, 1048.2] | 4,608 |
| random | 1000.0 | [1000.0, 1000.0] | 7,680 |
| greedy | 893.4 | [890.3, 896.4] | 7,680 |
| score | 1019.6 | [1018.2, 1021.0] | 7,168 |
| mcts | 942.9 | [940.5, 945.2] | 7,168 |

### 2.2 legacy-16 单列面板

`v6.4-legacy16` 独立 16 维前向，不补 0 混入 20 维主榜；对 random/greedy/score/mcts 的胜率见 `training/strength-report.md` 与 `docs/v73-strength-report.md`。

### 2.3 硬门槛（greedy/random/mcts ≥99% 且 95%CI 下界 ≥99%，≥2,000 局/对手、大牌组池）

| 对手 | 大牌组池 n | 胜率 | 95% CI | 内部 8 套 n / 胜率 | 达标 |
| --- | ---: | ---: | --- | --- | --- |
| random | 3,871 | 92.03% | [91.14%, 92.84%] | 1,024 / 99.41% | FAIL |
| greedy | 3,871 | 75.77% | [74.39%, 77.09%] | 1,024 / 89.65% | FAIL |
| mcts | 未跑 | 未跑 | - | 1,024 / 82.52% | FAIL |

> 硬门槛全部未达标；详细大牌组池与内部 8 套口径分开统计，不混算。

### 2.4 HearthPilot（外部桥接，非主 Elo）

- 真实桥接对局 **320 局**：315 胜 / 5 负 / 0 平，胜率 **98.44%**，Wilson 95%CI [-, -]；保真度 **B- (公开观测掩码，非满血 HP)**。
- 仅反映公开观测掩码近似桥接口径，**不并入主 Elo、不声称击败满血 HP**；AGPL 源码/权重隔离在 `.tmp`。
- >50 牌组镜像评测（**staged，每套 40 局**）：**2,280 局**（57 套可玩牌组），2,110 胜 / 170 负 / 0 平，整体胜率 **92.54%**，Wilson 95%CI [91.39%, 93.55%]；先手 95.18%、后手 89.91%；HP 决策 75,345 / 回退 0 / 超时 0 / 非法动作 0；分牌组 57/57 套正胜率。**未达标项**：每套仅 40 局，未达 ≥200 局 complete 口径（续跑后台仍在补样）；保真度仍 B-、不计入主 Elo。

### 2.5 轮次 Elo 重锚

- 已实现可追加轮次机制（`scripts/v73-strength-round.mjs`），当前 round 档案：**1 轮**（round-1 为当前基线，无新权重替换，不伪造多轮迭代）；历史轮次见 `training/strength/round-index.json`。

### 2.6 直接头对头与配对检验

- 版本间比较只用直接对局，paired bootstrap（按簇）+ 簇级精确二项符号检验；McNemar b/c 作为换边一致性诊断不作强度结论；v6.5 对 v6.6/v7.0 胜率 CI 跨 50%，不解读为稳定强弱差。详见 `training/strength-report.md`。

## 3. 大牌组池外推（A2）

- 来源：`training/v73/deckpool/summary.json`；从 DECK_DB 441 套筛选 403 可解析，分层抽样 **44 套（11 职业 ×4）**，双向换边隐藏信息，44×44×2=3872 对局位/对手。

| 对手 | 有效局 | 胜/负/平 | 胜率 | 95% CI | 硬门槛 |
| --- | ---: | --- | ---: | --- | --- |
| score | 3,792 | 2212/1580/0 | 58.33% | [56.76%, 59.89%] | FAIL |
| greedy | 3,871 | 2933/938/0 | 75.77% | [74.39%, 77.09%] | FAIL |
| random | 3,871 | 3562/308/1 | 92.03% | [91.14%, 92.84%] | FAIL |

- 关键结果：v6.5 vs score **58.33%**（3792 局，CI [56.76,59.89]）；vs greedy **75.77%**（3871 局，CI [74.39,77.09]）；vs random **92.03%**（3871 局，CI [91.14,92.84]）；mcts **未跑**（算力未覆盖）。分职业/分牌组方差与局限见 `docs/v73-deckpool-eval.md`。

## 4. 85% 卡组识别置信度 → 主动策略切换（M2）

- 现有 `belief.js` 后验只用公开已出牌/场面；不读隐藏信息；置信度为 Top-1 后验，未原生校准，本任务补做 Platt 校准。
- **v1 全量偏好（1000 局/对手/条件）**：未取得显著正向；score Δ +0.25/−0.40/−0.70pp（CI 跨 0，p>0.38）；mcts Δ −1.90pp(p=0.0304)/−1.75pp(p=0.0435)/−0.85pp(p=0.32)（0.80/0.85 小幅显著负向）；greedy Δ −0.90/−1.10/−0.30pp。
- **v2 retention（留牌类偏好，n=300，阈值 0.85）**：mcts Δ +2.67pp CI[0.33,5.00]pp p=0.057；greedy Δ +2.67pp CI[−0.33,5.67]pp p=0.115；score 持平；正向方向但样本不足，需 ≥1000 局复核。
- 校准：原始 ECE 0.0962 → Platt 后 ECE 0.0321（a=0.5382，b=0.961，n=400）。
- 奖励塑形分段验证（400 样本）：正确获胜 +0.191、正确落败 +0.021、误判 −0.241、未触发 −0.025，方向符合设计；20 维条件特征与联合训练增量待 B1 接入。详见 `docs/v73-belief-policy.md`。

## 5. 每 1M 局卡组理解里程碑（M1）

| 里程碑 | 累计局数 | Top-1 | Top-5 | 置信度 | 后验熵 | 关键牌召回 | 曲线匹配 | Combo 召回 | Delta | 状态 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| mega-43 | 47,465,000 | 99.23% | 99.90% | - | 1.439 | 99.61% | 52.69% | 34.41% | 同源 0 | complete |
| mega-44 | 47,465,000 | 99.23% | 99.90% | - | 1.439 | 99.61% | 52.69% | 34.41% | 同源 0 | complete |

- 产物：`training/milestones/mega-43.{md,json}`、`mega-44.{md,json}`、`timeline.json`、`decks.json`（51 套 env/pro）、脚本 `scripts/v73-milestone-report.mjs`（`--milestone/--auto/--watch/--from/--force`，幂等可续）。
- 重要局限：M43/M44 共享 pooled 样本窗口与确定性抽样，delta=0 是口径使然，不表示模型无变化；历史 1–42 不可回溯；env/pro 51 套无真值识别样本，识别只对 8 套内部模板有真值；引擎自对弈仅 102 局，CI 很宽；无人工“为什么强”先验，所有强点由数据驱动（牌张置换/反事实/共现/费用节奏）。详见 `docs/v73-milestones.md`。

## 6. 训练升级（B1：观测回流 / MLP 修复 / 表示升级）

- 训练：v7.3 `v7.3` 累计 **3,600 局**、36,000 样本、决策 111,369、搜索蒸馏 4,685；对手配比：{"greedy":0.2,"score":0.3,"mcts":0.2,"deployed":0.15,"leagueSelf":0.15}。
- 新课程 random 仅早期 ≤10%，之后为 0；主训 score/mcts/greedy/deployed/leagueSelf（见配比）；历史候选未替换部署权重。
- SoloStone 监督回流：读取 13,289 条观测、带动作 976 条、与逐局结果连接 976 条（train 715 / val 261，来自 15 + 5 局）；泄露检查 clean=false（只读公开观测/truth 不进特征）。
- 离线监督曲线（0→12）：compat val valueLogloss 0.7569→0.4999、policyCE 1.7131→1.1543、Top-1 0.2989→0.6935；embedPool val valueLogloss 0.7569→0.5043、Top-1 0.2989→0.6973（小样本 715/261，仅作离线代理）。
- 离线最终：compat val {"valueLogloss":0.4999,"policyCE":1.1543,"top1":0.6935,"n":261}；embedPool val {"valueLogloss":0.5043,"policyCE":1.17,"top1":0.6973,"n":261}。
- MLP 梯度：v7.3 修复后隐藏层梯度非零（vW1 0.042–0.139、pW1 0.184–0.219），v7.2 冻结回归消除；同种子前后向一致性单测 `scripts/v73-repro-test.mjs` 14/14 PASS（见 `docs/v73-training-upgrade.md`）。

### 6.1 独立门禁（`training/v73/train/eval/gate.json` 或 core gate）

| 对手 | 局 | 胜-负-平 | 胜率 | 95% CI | 配对(胜/负/平) | McNemar p |
| --- | ---: | --- | ---: | --- | --- | ---: |
| random | 1,000 | 955-44-1 | 95.55% | [94.09%, 96.66%] | 455/0/45 | - |
| greedy | 1,000 | 647-352-1 | 64.75% | [61.74%, 67.65%] | 154/7/339 | - |
| score | 1,000 | 493-507-0 | 49.30% | [46.21%, 52.40%] | 62/69/369 | - |
| mcts | 1,000 | 799-201-0 | 79.90% | [77.30%, 82.27%] | 301/2/197 | - |
| prev-model(v6.5) | 1,000 | 498-498-4 | 50.00% | [46.91%, 53.09%] | 0/0/500 | - |

- 结论：deployReady=false；未达显著提升，**不替换 v6.5 部署权重**。若 B1 后续 compat 候选有结果，以最新 `training/v73/train/eval/gate.json` / `v73-base-gate.json` 为准。
- 局限：离线监督仅 976 条带动作样本、游戏门禁候选远弱于 v6.5；卡牌嵌入/attention 仅小样本离线验证，未证明游戏强度提升。详见 `docs/v73-training-upgrade.md`。

## 7. 强搜索硬门槛（B4）

```json
{
  "schema": 1,
  "generatedAt": "2026-12-20T11:49:28.250Z",
  "task": "B4 强搜索攻硬门槛（greedy/random/mcts 每对手 ≥2000 局、双向换边、隐藏信息、大牌组池，胜率 ≥99% 且 95%CI 下界 ≥99%）",
  "protocol": "严格隐藏信息：策略/特征只读公开观测 + 己方手牌；不读对手手牌/牌库/英雄牌/奥秘身份/真相。双向换边消除先手偏差；原版 11 职业牌组池；确定性 seed。",
  "gate": {
    "winrate": 0.99,
    "wilsonLower": 0.99,
    "requiredGamesPerOpponent": 2000,
    "gatePassed": false
  },
  "sampleNote": "受强搜索决策成本与价值头精度限制，本轮每对手实跑 300 局（150 对，双向换边），未达 2000 局足额；下表 n 为真实局数，未做扩充或伪造。score 为附带对照，不计入三项硬门槛。",
  "deckPool": {
    "file": "training/v73/search/decks.json",
    "size": 33,
    "seed": 20261220,
    "classCounts": {
      "deathknight": 3,
      "demonhunter": 3,
      "druid": 3,
      "hunter": 3,
      "mage": 3,
      "paladin": 3,
      "priest": 3,
      "rogue": 3,
      "shaman": 3,
      "warlock": 3,
      "warrior": 3
    },
    "note": "从 DECK_DB 分层抽样 11 职业各 3 套，确定性可复现；隐藏信息合规。"
  },
  "config": {
    "ours": "strong",
    "preset": {
      "worlds": 1,
      "width": 6,
      "depth": 2,
      "betaV": 0.6,
      "useRollout": false,
      "useLethal": true,
      "determinize": "expert",
      "budgetMs": 60,
      "maxNodes": 200,
      "rolloutTurns": 10,
      "rolloutSteps": 80
    },
    "mctsBudget": 8,
    "seedBase": 7307301,
    "bootstrapB": 1000,
    "workers": 4
  },
  "baselineV65": [
    {
      "opponent": "random",
      "games": 300,
      "wins": 296,
      "losses": 4,
      "draws": 0,
      "winrate": 0.9867,
      "wilson95": {
        "lower": 0.9662,
        "upper": 0.9948
      },
      "bootstrap95": {
        "mean": 0.9867,
        "lower": 0.9733,
        "upper": 0.9967
      },
      "avgDecisionMs": 0.016,
      "gamesPerSec": 45.2,
      "avgTurns": 14.88,
      "failures": 0,
      "sideBalance": {
        "playerGames": 150,
        "enemyGames": 150
      },
      "byHero": {
        "mage": {
          "n": 28,
          "winrate": 1
        },
        "hunter": {
          "n": 28,
          "winrate": 0.9643
        },
        "paladin": {
          "n": 27,
          "winrate": 1
        },
        "priest": {
          "n": 28,
          "winrate": 1
        },
        "shaman": {
          "n": 27,
          "winrate": 1
        },
        "rogue": {
          "n": 27,
          "winrate": 1
        },
        "warrior": {
          "n": 26,
          "winrate": 0.8846
        },
        "druid": {
          "n": 27,
          "winrate": 1
        },
        "warlock": {
          "n": 26,
          "winrate": 1
        },
        "deathknight": {
          "n": 28,
          "winrate": 1
        },
        "demonhunter": {
          "n": 28,
          "winrate": 1
        }
      },
      "gatePass": false
    },
    {
      "opponent": "greedy",
      "games": 300,
      "wins": 190,
      "losses": 110,
      "draws": 0,
      "winrate": 0.6333,
      "wilson95": {
        "lower": 0.5774,
        "upper": 0.6859
      },
      "bootstrap95": {
        "mean": 0.6333,
        "lower": 0.5967,
        "upper": 0.67
      },
      "avgDecisionMs": 0.009,
      "gamesPerSec": 38.5,
      "avgTurns": 18.63,
      "failures": 0,
      "sideBalance": {
        "playerGames": 150,
        "enemyGames": 150
      },
      "byHero": {
        "mage": {
          "n": 28,
          "winrate": 0.5
        },
        "hunter": {
          "n": 28,
          "winrate": 0.75
        },
        "paladin": {
          "n": 27,
          "winrate": 0.7407
        },
        "priest": {
          "n": 28,
          "winrate": 0.4643
        },
        "shaman": {
          "n": 27,
          "winrate": 0.5556
        },
        "rogue": {
          "n": 27,
          "winrate": 0.7407
        },
        "warrior": {
          "n": 26,
          "winrate": 0.3077
        },
        "druid": {
          "n": 27,
          "winrate": 0.8148
        },
        "warlock": {
          "n": 26,
          "winrate": 0.6923
        },
        "deathknight": {
          "n": 28,
          "winrate": 0.78
```
- 详见 `training/v73/search/` 与 `docs/v73-strong-search.md`；目标 ≥2,000 局/对手、大牌组池，greedy/random/mcts ≥99% 且 CI 下界 ≥99%。

## 8. 更多开源 AI 与公开数据（A4）

- 开源 AI 候选：**21 个全部 blocked、0 场第三方真实对局**（旧 .NET 框架 EOL 还原失败、缺 JDK/C++ 工具链、缺训练权重、需云端 API/真实客户端、Rust 沙箱构建停滞等）；HearthPilot 由 A3 单独桥接（B- 保真度，320 局 98.44%，不入主 Elo）。清单 `training/v73/opensource/inventory.json`。
- 公开数据集：12 条（本地可下载 3、需 Kaggle 登录 5、需申请/未核实 3、合规排除 1）；最有价值：HearthstoneJSON 8,342 卡、HearthSim hs-data XML、AutoTavern TavernBench 960 prompts/960 labels、Kaggle History of Hearthstone 80.67MB、MuG 多模态；未大规模纳入训练。详见 `docs/v73-open-source-ai.md` 与 `training/v73/opensource/data-inventory.json`。

## 9. 真人对战准备文档（B2）

- `docs/v73-human-test-protocol.md`：合规边界（仅本地/好友/练习/离线研究，禁排位/外挂）、三阶段、真人评测协议（分层、32–64 套牌组池、n≈384 样本量、盲法、隐藏信息、Wilson/CI/Elo/McNemar/paired bootstrap、伦理）；`docs/v73-visual-client-plan.md`：只读视觉链路预留（未实现）；`docs/v73-learning-algorithms.md`：论文对照与消融计划（AlphaZero/Gumbel MuZero、IS-MCTS/ReBeL/CFR、RHEA、League/PFSP/PSRO、卡牌嵌入/attention/pointer）。

## 10. 监控面板精选对局池（M3）

- 新增容量 1,000 实时滚动精选池 `/api/showcase`（筛选/分页）、`/api/showcase/:id` 完整回放、`POST /api/showcase/ingest`；旁路 worker `scripts/v73-showcase-worker.mjs`；新增「进步追踪」tab 与 `GET /api/progress`（weights/phase/滚动胜率 CI/Elo/milestones/opponents/100M 进度，SSE 签名变化推送 + 8s 轮询兜底）；保留直播流/100M 指标/历史回放/`/strength`；`monitor-test` **60/60** 通过，CDP 双视口截图 `docs/shots/showcase-*.png`、`docs/shots/progress-*.png`；详见 `docs/live-monitor.md`。

## 11. 牌组库扩充与当前/历史分桶（C1）

- 新增 `src/v5/deck-db-v73.js`（兼容旧导出）与 `scripts/v73-deckdb-expand.mjs`：**452 套**，current **320** / historical **132**；tier：mainstream -、off-meta -、niche -、historical -；11 职业全覆盖。
- 来源与许可：本地 env 天梯报告、pro 赛事牌表、historical 归档原型、starter、external 公开聚合、SoloStone truth、本地开源仓库内嵌卡组代码（Kevzi-DeepMana 无 LICENSE，仅离线研究）；Kaggle / KU Leuven / Dockhorn / Peter Shih / HSReplay 等因登录墙/申请制/私有未纳入。
- 局限：历史公开牌组全量不可得，historical 仍 132 套且 171 套非 30 张用 sizeOk 标注、未臆造补丁号/扩展名；分级部分依据现有 rank/powerTier，solo/开源内嵌默认 off-meta；历史桶仅用于卡牌/卡组理解训练与辨识，不进入 current 强度评测。测试 `scripts/v73-deckdb-test.mjs` 通过。详见 `docs/v73-deckdb-expansion.md`。

## 12. GPU 探测与快速推理侧车（C2）

- GPU：NVIDIA GeForce RTX 5080 Laptop GPU（16303 MiB）；torch.cuda 可用=false；有效模式=cpu → 当前 PyTorch CPU-only wheel（2.15.0+cpu），未启用 CUDA；CPU 优化方案为批处理/并行/ONNX 评估，已记录在 `training/v73/sidecar/gpu.json`。
- 离线旁路侧车 `training/v73/sidecar/sidecar.mjs`：只读公开观测+己方手牌，输出胜率估计（Wilson 代理 CI，价值头 trainedGames=0 局级校准待回测）、对手手牌/牌库各牌概率、卡组后验 Top-K+完整 30 张+熵、候选动作评分 depth=1、斩杀/威胁/节奏；样例 20 条真实公开观测落盘 `sample-output.jsonl`。
- 吞吐：单条 349.3 obs/s、批处理 313.3 obs/s（-10.3%），p95 5–6ms；侧车离线旁路不回灌引擎，不阻塞 SoloStone，因此不影响其 2700+ gps（未切换生产）。0 泄漏静态扫描+动态断言通过，`scripts/v73-sidecar-test.mjs` PASS。详见 `docs/v73-inference-sidecar.md`。

## 13. 推荐与局限

- **替换权重：否**（仍部署 v6.5；B1 基线锚点 candidate-baseline 与 v6.5 等价 50.0%，compat BC 头显著退化 34.2%，embed/pool 头回退锚点；硬门槛未达）。
- 100M 未达成，后台继续；v73 新管线已配置四阶段（热身后 random=0 → 内部强 AI → 外部 ramp → 最后 40M 50% 自对弈 League + 50% 对外挑战）但未切换生产，HP/league/openai 桥接 blocked；HP 满血桥接/理解力公平对比/每套 ≥200 局碾压目标仍未完成。
- SoloStone 100M 尚未达成（发布快照以本报告/训练账本为准），后台 pid 37588 仍为 v72 greedy/random 3:1 管线；v73 新管线四阶段（热身 0–1M random≤10%；1–30M 内部强 AI；30–60M 外部 ramp；60–100M 50% 自对弈 League + 50% 对外挑战）已通过排程/等价/泄漏/监督验收，但未切换生产；HP/league/openai 桥接均 blocked。
- 硬门槛 greedy/random/mcts ≥99% 且 CI 下界 ≥99%（≥2,000 局/对手、大牌组池）三项全部未达标：A2 44 套牌池 v6.5 对 random 92.03%、greedy 75.77%、mcts 未跑（内部 8 套 82.52%）；B4 强搜索仅 300 局/对手，对 random 59.0%、greedy 28.17%、mcts 46.83%，反而弱于同 n v6.5 基线（98.67/63.33/81.33）。
- HearthPilot 桥接为掩码近似保真度 B-（缺失事实层通道置零；未走上游 prepare_policy_rows/EOT 掩码）；320 局 98.44% 与 57 套×40 局 92.54% 仅代表该桥接口径，不入主 Elo、不声称击败满血 HP；每套 40 局未达 ≥200–400 局 complete 口径，且 HP 不暴露后验接口，理解力无法公平计算（未编造数值）。
- 开源 AI：21 个候选全部 blocked、0 场第三方真实对局（旧框架 EOL、缺 JDK/C++ 工具链、缺权重、云端 API/客户端依赖、许可隔离）；未形成除 HP 外的可训练适配对手；12 条公开数据集清单仅完成调研/少量下载，未纳入大规模训练。
- MLP 梯度/监督流水线已修复但游戏强度未超 v6.5：基线锚点候选与 v6.5 完全等价 50.0%，compat BC 头对 v6.5 34.2% 显著退化，embed/pool 头因维度不兼容回退锚点；离线监督仅 976 条 joined（715/261），卡牌嵌入/池化在 261 验证集与 20 维锚点差异噪声内，未证明游戏强度提升；deployReady=false，不替换权重。
- 85% 置信度触发策略 v1 未获显著提升，v2 仅 n=300 边际正向（p>0.05），需 ≥1000 局复核；JS 引擎 ≠ SoloStone 完整规则；牌组池 12 套。
- 里程碑报告 M43/M44 同源 delta=0，历史 1–42 无法重建；env/pro 51 套无真值识别样本；引擎自对弈仅 102 局/版本，胜率 CI 很宽，不等同天梯真人。
- 版本榜：v7.1-MLP 仅完成 v6.5 头对头，未进版本↔版本全矩阵；版本↔版本/legacy 对局 n=512 非 1024；大牌组池 38/441 套因引擎未解析牌张被排除；mcts 大牌组池未跑。
- 牌组库：441→452 套（current 320/historical 132），历史公开牌组全量因登录墙/申请制不可得，非 30 张牌组 171 套仅标注 sizeOk，tier 部分依赖启发式；GPU：RTX 5080 存在但 PyTorch CPU-only wheel，未启用 CUDA；推理侧车为离线旁路、价值头 trainedGames=0 校准未回测、动作评分 depth=1、未切换生产。

## 14. 关键输出文件

- 账本/报告：`training/training-ledger.json`、`training/v73-report.json`、`training/v73-report.md`
- 强度：`training/strength-report.json/.md`、`training/v73/strength/`、`training/strength/round-index.json`
- 大牌组池：`training/v73/deckpool/summary.json`、`docs/v73-deckpool-eval.md`
- HP：`training/v73/hearthpilot/summary-50deck.json`、`docs/v73-hearthpilot-bridge.md`、`docs/v73-hearthpilot-borrowables.md`
- 训练：`training/v73/train/offline-supervision.json`、`eval/v73-{base52,compat52,emb}-gate.json`、`docs/v73-training-upgrade.md`
- 搜索：`training/v73/search/final-summary.json`、`docs/v73-strong-search.md`
- 其他：`training/v73/solo/mix-design.json`、`training/v73/deckdb/summary.json`、`training/v73/sidecar/`、`training/v73/opensource/`、`training/milestones/`
---
本报告由 `scripts/v73-training-report.mjs` 自动生成；详细分项见 `docs/v73-*.md` 与 `training/v73/`。

