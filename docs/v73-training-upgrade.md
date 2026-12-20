# KAMIDAI v7.3 · 训练管线 / 梯度修复 / 回流监督与候选验收（B1）

> 范围：训练管线、候选模型、算法消融、独立门禁评测与如实判定。
> 边界：不改 `src/v5/expert-weights.js`；不停止 SoloStone 后台（pid 37588）；不写 B4/M2/M1/A1–A4/B3 专有路径；未 commit/push。
> 强搜索（B4 `src/v5/v73-search-*`）、信念条件化（M2 `src/v5/v73-belief-*`）、里程碑报告（M1 `scripts/v73-milestone-*`）由 Organizer 合并，本目录未重复实现。

## 1. 结论（deployReady）

**deployReady = false。** 候选 `training/v73/train/candidate.json`（weightsVersion `v73-iter-3`）在 2000 局/对手的独立门禁上，对 random / greedy / mcts 三项硬门槛（胜率 ≥99% 且 95%CI 下界 >0.99）全部未过，且**显著弱于 v6.5 部署基线**（vs v6.5 胜率 0.85%，配对 McNemar p≈0）。

| 对手 | 局数 | 胜 | 负 | 平 | 胜率 | 95%CI | 硬门槛 | 配对（胜/负/平） | McNemar p |
|---|---:|---:|---:|---:|---:|---|---|---|---|
| random | 2000 | 271 | 1457 | 272 | 0.2035 | [0.1864, 0.2217] | ≥0.99 / CI下界>0.99 | 1 / 478 / 521 | ≈0 |
| greedy | 2000 | 47 | 1933 | 20 | 0.0285 | [0.0221, 0.0367] | ≥0.99 / CI下界>0.99 | 0 / 933 / 67 | ≈0 |
| score（另算） | 2000 | 4 | 1972 | 24 | 0.0080 | [0.0049, 0.0130] | ≥0.50 | 0 / 972 / 28 | ≈0 |
| mcts | 2000 | 154 | 1758 | 88 | 0.0990 | [0.0867, 0.1129] | ≥0.99 / CI下界>0.99 | 0 / 758 / 242 | ≈0 |
| prev v6.5 | 2000 | 15 | 1981 | 4 | 0.0085 | [0.0053, 0.0136] | ≥0.55 / CI下界>0.50 | 0 / 981 / 19 | ≈0 |

口径说明：
- 上表为**大牌组池**（DECK_DB 过滤后 32 套可解析牌组）、严格隐藏信息、双向换边、确定性 seed；配对统计按 pair 聚合 + 2000 次配对 bootstrap 95%CI + 精确 McNemar 双侧。
- 本轮**未单独跑 8 套内部参照子集**；训练内 h2h（`status.json` 的 vsGreedy/vsScore/vsMcts/vsDeployed）样本仅 16–32 局/对手，只作趋势参考，**不作门禁口径**。两套口径未混用。
- JS 引擎非 SoloStone 真实规则；最终 HsBench 强度由 Organizer 侧复核。

### 1.1 与历史基线对照（独立评测，同引擎口径）

| 对手 | v6.5 部署基线 | v7.2 候选 | v7.3 候选（本次） |
|---|---:|---:|---:|
| random | 0.9750（CI 0.9634–0.9830） | 0.4545（0.4239–0.4855） | 0.2035（0.1864–0.2217） |
| greedy | 0.6940（0.6647–…） | 0.0560（0.0434–0.0720） | 0.0285（0.0221–0.0367） |
| score | 0.4585（0.4278–…） | 0.0225（0.0150–0.0337） | 0.0080（0.0049–0.0130） |
| mcts | 0.8460（0.8223–…） | 0.2235（0.1988–0.2504） | 0.0990（0.0867–0.1129） |
| vs v6.5 | — | 0.0185（0.0118–0.0289） | 0.0085（0.0053–0.0136） |

v7.3 未取得对 v6.5 的真实提升；策略头在 3600 局规模内未习得可用策略。

## 2. v7.2 塌陷根因（已在 `training/v73/train/diagnosis.md` 留证）

1. **隐藏层梯度消失（直接根因）**：v7.2 输出层 W2 以 ±0.05 极小值初始化，隐藏层梯度 `dh ∝ W2`，隐藏层 W1 近冻结；复刻测得 value/policy 隐藏层 W1 梯度范数 ≈0。
2. **自蒸馏零残差**：96% 局面策略目标取模型自身前向概率，残差 `q−pi≈0`，策略梯度近似为零；仅 4% 搜索局面带 visit 信号。
3. **价值头从零塌陷**：MLP 价值分支独立训练，样本小、噪声大，塌到 0.5。
4. **缓冲/正则不足**：缓冲偏小、无梯度裁剪、无熵正则、L2 缺失。
5. **训练内记录与独立评测方向矛盾**：训练内对手胜负记录主要由短局/平局/采样条件决定，不能作为强度依据；一律以 `v71-eval.mjs` 独立评测为准。

## 3. 本轮修复与实现（B1 自有文件）

### 3.1 模型 `src/v5/v73-model.js`
- 隐藏层 He 初始化；输出层 W2 用 `1/√H` 量级随机初始化（不再置零），保证首步隐藏梯度可回传。
- 价值 = 已验证的 v6.5 20 维 LR 主价值（head20 热启动）+ MLP 残差；head20 直接梯度回传。
- 策略头为**指针式动作打分**：局面 20 维特征 × 动作 16 维特征拼接，逐候选前向打分后 softmax；动作特征与 `v71-model.actionVector` 维度/语义一致，评测 MLP 路径可直接加载。
- 全局范数裁剪；价值/策略分学习率；策略熵正则；L2 防过拟合。

### 3.2 训练管线 `scripts/v73-rl-train.mjs`
- 主线程自对弈（已验证引擎对局正确；早期 Worker 线程的 `steps` 共享耗尽导致短局平局问题已弃用）。
- 监督热身（前 2 迭代）：克隆部署强策略动作为 BC 目标；之后 AZ 式搜索 visit 分布软标签（w=1.0）；未搜索局面用模型先验、低权重 w=0.3。
- 对手课程 / 联赛：random 仅热身 ≤10%，之后移除；主力 greedy/score/mcts + 部署锚点 + 历史 checkpoint 池（PFSP/league）。
- 回放缓冲 60k 价值 / 30k 策略，近期优先；阶段 checkpoint、可续跑、进度落盘（`status.json` / `stream.json` / `state.json` / `progress.json`）。

### 3.3 最小复现单测 `scripts/v73-repro-test.mjs`
锁死两类回归：隐藏层梯度非零、head20 权重被更新、小批次反复训练价值损失下降、策略头在尖峰目标上拉开概率、前向确定性、概率和为 1。

实测结果（`node scripts/v73-repro-test.mjs`，退出码 0）：**14/14 PASS**。
首轮梯度范数：`vW1=0.0780, vW2=0.1546, pW1=0.3349, pW2=0.4141, gNorm=13.74`；8 条样本反复 30 步后价值损失 `0.7962 → 0.0670`，全 1 局价值预测 >0.7。

### 3.4 训练曲线（迭代 1→3）

| 迭代 | 累计局 | 决策 | 搜索蒸馏 | 价值 logloss | 策略 loss | 熵 | vW1 | pW1 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1200 | 43807 | 0 | 0.5374 | 1.3642 | 1.343 | 0.1026 | 0.2191 |
| 2 | 2400 | 44309 | 0 | 0.5050 | 1.3577 | 1.3336 | 0.0424 | 0.2180 |
| 3 | 3600 | 23253 | 4685 | 0.5168 | 1.2010 | 1.5934 | 0.1391 | 0.1842 |

- 价值 logloss 在 0.50–0.54 区间，未持续下降到有区分度的水平；策略 loss 从 1.364 降到 1.201。
- 隐藏层梯度全程非零（vW1 0.042–0.139，pW1 0.184–0.219），**v7.2 式冻结回归已消除**；但梯度非零 ≠ 策略变强，样本量/表示/搜索仍不足。
- 训练内 h2h 趋势：vsGreedy 3.1%、vsMcts 9.4%→18.8%、vsDeployed 0%→6.3%（小样本，非门禁）。

## 4. SoloStone 公开观测回流与离线监督

### 4.1 实际消费样本（`training/v73/train/solo-feedback.json`）

| 项 | 值 |
|---|---:|
| 分片数 | 304 |
| 公开观测记录 | 12300 |
| 参与特征统计 | 12300 |
| 不同对局 | 3020 |
| 泄露检查 | clean（无 truth；对手侧仅张数/明面场面，无手牌/牌库/奥秘 cardId） |

### 4.2 新旧 schema 兼容与监督对齐（`scripts/v73-solo-supervise.mjs`）

读取并对齐两条流：
- `obs-stream/*.jsonl`（新 schema：`actionIndex` / `chosenAction` / `legalActions` / `obs` / `playerSide` / `gameId`）；
- `games/*.jsonl`（逐局轻量结果：`winner` / `winnerSide` / `turns` / `ourClass` / `oppClass` / `ourDeckId` / `policy`）；
- truth 分区（`games-truth/`、`deck-truth/`）只做对齐，**不进特征与监督输入**。

当前实测（`training/v73/train/solo-supervision.json`）：

| 项 | 值 |
|---|---:|
| 观测记录 | 12298 |
| 逐局结果行 | 0 |
| 按 gameId 对齐 | 0 |
| 带动作记录 | 0 |
| 监督就绪（动作+结果齐备） | **0** |
| 训练/验证划分 | 0 / 0（gameId 哈希 80/20，可复现） |

**如实说明**：当前持久化的 SoloStone 样本是公开观测描述子，未带所选动作与逐局胜负（B3 新 schema 测试目录已验收 6089 条 actionMatch 6089/6089，但生产切流尚未把 jsonl 落盘到训练目录）。因此本轮**无法从 SoloStone 派生策略 visit 软标签或价值胜负标签**；价值/策略监督标签来自 JS 引擎自对弈。读取器已按新 schema 留好钩子，B3 落盘后自动按 gameId 对齐并做 80/20 划分。

### 4.3 离线表示预训练的缺口（未完成项）
20 维 `stateFeatures` 依赖场面关键词、己方手牌 cardId、武器/奥秘/任务等完整公开局面；持久化观测描述子无法精确复算这些维度。待 B3 落盘含完整公开局面的观测后，可在 v73 模型上做：
1. 离线价值监督（state→outcome）；
2. 策略/BC 监督（state→chosen action / visit）；
3. 离线预训练供后续 RL 微调。

## 5. 表示升级：已做 / 未做

### 5.1 已做
- 价值头：20 维 LR 主价值 + MLP 残差（避免纯 MLP 价值塌陷）。
- 策略头：指针式逐候选动作打分（状态特征 × 动作特征）。
- 正则与裁剪：全局范数裁剪、分 LR、熵正则、L2。

### 5.2 未做（留后续，本轮如实标注）
- **卡牌 ID embedding**：尚未为 cardId 建嵌入表，未参考 HearthPilot `card_text_emb_256` 做卡牌文本/关键词/属性嵌入。
- **场面随从序列 / 手牌 / 动作 attention 或集合编码**：尚未实现；当前仍是 20 维标量特征 + 动作特征拼接。
- **结构稳化**：未上 LayerNorm / 残差块；若后续仍不收敛，按预案优先改为「线性 + 交互特征」再 MLP，或引入 LayerNorm/残差。

> 表示升级每一步都需要：固定评测集 + ≥1000 局/对手配对统计（版本↔版本、bot↔bot、大牌组池、双向换边、隐藏信息）；仅统计显著才允许替换 `expert-weights.js`。本轮候选未达到该标准。

## 6. 课程 / 对手配比表

| 阶段 | random | greedy | score | mcts | deployed | leagueSelf |
|---|---:|---:|---:|---:|---:|---:|
| 热身（iter 1，teacherPhase） | 0.10 | 0.25 | 0.25 | 0.20 | 0.20 | — |
| 主训（iter ≥2，teacherPhase 截止 iter 2） | 0.00 | 0.20 | 0.30 | 0.20 | 0.15 | 0.15 |

- 搜索采样比 `searchRatio=0.20`；搜索配置 depth=2, width=6, worlds=2, budget=6, puctC=1.25, determinize=belief。
- 训练超参：epochs=10, batch=512, lrV=0.02, lrP=0.02, entropyBeta=0.02, epsilon=0.08, recordRatio=0.6, 价值缓冲 60k / 策略缓冲 30k。
- 总训练：3600 局 / 36000 样本 / 111369 决策 / 1552s。

## 7. 差距与下一步

### 7.1 距硬门槛还差多少
- random：0.2035 → 需 ≥0.99（CI 下界 >0.99），差约 0.787；
- greedy：0.0285 → 需 ≥0.99，差约 0.962；
- mcts：0.0990 → 需 ≥0.99，差约 0.891；
- vs v6.5：0.0085 → 需 ≥0.55，差约 0.542。

### 7.2 主要瓶颈（按判断排序）
1. **策略头样本量不足**：3600 局 / 23k–44k 决策，远不足以把 20 维 + 16 维特征映射成可用策略；热身 BC 只克隆教师动作，未形成独立决策能力。
2. **表示受限**：无卡牌嵌入/序列编码，特征以标量差值为主，难以区分同质随从/手牌质量。
3. **搜索信号弱**：仅 4685 条搜索蒸馏样本；强搜索由 B4 模块提供，Organizer 合并后可补足 mcts/greedy/random 压制。
4. **价值区分度低**：logloss 停滞在 0.50–0.54，价值头尚未对局面胜负给出有区分度的预测。

### 7.3 建议后续（不越界）
- 等 B3 新 schema 观测落盘后跑离线价值/策略预训练，再进 RL 微调；扩局数到十万级以上，保留 checkpoint 联赛池。
- 接入 B4 强搜索模块做动作先验/rollout，再评估三项硬门槛。
- 表示升级路线：卡牌 ID 嵌入 → 手牌/场面集合编码 → 动作 attention 指针；每步固定评测集 + 配对显著性检验。
- belief 后验条件化策略由 M2 提供；本管线在候选 schema 中已预留 `opponentMix`/`search` 字段供合并。

## 8. 产物清单（B1 自有，可复现）

| 文件 | 作用 |
|---|---|
| `src/v5/v73-model.js` | v7.3 模型：He 初始化 / LR+MLP 残差 / 指针动作打分 / 训练步 |
| `scripts/v73-rl-train.mjs` | 主线程自对弈训练管线、课程/联赛、回放缓冲、checkpoint 落盘 |
| `scripts/v73-eval-gate.mjs` | 独立门禁评测：2000 局/对手、双向换边、隐藏信息、Wilson CI + 配对 bootstrap + McNemar |
| `scripts/v73-solo-feedback.mjs` | SoloStone 公开观测消费统计、泄露检查、新旧 schema 探测 |
| `scripts/v73-solo-supervise.mjs` | 观测↔对局结果对齐、监督就绪计数、80/20 划分钩子 |
| `scripts/v73-repro-test.mjs` | 梯度非零 / 前后向一致性 / 小批次收敛最小复现单测（14/14 PASS） |
| `training/v73/train/candidate.json` | 最终候选（iter-3，未过门禁，deployReady=false） |
| `training/v73/train/checkpoint-iter-{1,2,3}.json` | 阶段 checkpoint，可续跑/回放 |
| `training/v73/train/summary.json` / `status.json` / `stream.json` / `state.json` | 训练汇总、曲线、缓冲、可续跑状态 |
| `training/v73/train/eval/gate.json` | 门禁结果（胜率/CI/配对统计/deployReady 判定） |
| `training/v73/train/solo-feedback.json` / `solo-supervision.json` | 回流消费量与监督对齐报告 |
| `training/v73/train/diagnosis.md` | v7.2 塌陷根因与实测证据 |

## 9. 约束遵守记录

- 未修改 `src/v5/expert-weights.js`；未替换任何部署权重。
- 未停止/重启/覆盖 SoloStone 旧 `training/v71/solo/{state,ledger,status}.json`；pid 37588 保持运行。
- 未写 B4（`v73-search-*` / `training/v73/search/`）、M2（`v73-belief-*` / `training/v73/belief/`）、M1（`v73-milestone-*` / `training/milestones/`）、A1/A2/A3/A4/B3 专有路径。
- 未执行 commit/push；训练产物与诊断证据均保留在 `training/v73/train/`。

---

## 10. 第二轮针对性修复（锚点等价 + 离线监督消费 + 表示消融，2026-12-20）

> 范围：以 v6.5 部署权重为锚点做残差/增量微调；真实消费 B3 SoloStone 新监督样本；落地卡牌 ID 哈希嵌入 + 集合池化并做消融；固定 52 套牌组集独立门禁 + 配对统计。
> 边界同前：不改 `src/v5/expert-weights.js`；不停止 SoloStone 旧后台（pid 37588）；不写 B4/M2/M1/B3 专有路径；未 commit/push。

### 10.1 本轮结论（deployReady = false，如实判定）

**未取得对 v6.5 的统计显著提升；不替换部署权重。** 交付一个「锚点等价、未退化」的基线候选 `candidate-baseline.json`；两个离线训练的增强头（compat BC 头、embed/pool 头）在固定 52 套牌组集上**均未优于锚点**，其中 compat BC 头在桌上**显著退化**（vs v6.5 胜率 34.2%，McNemar p≈0），embed/pool 头因维度与评测 harness 不兼容而前向回退到锚点（桌上数字=基线）。

### 10.2 固定评测集（52 套 / 11 职业）

- 来源：`training/v73/deckpool/decks.json` 44 套 + `data/decks/solo-decks.json` 8 套；按 deckId 回 `DECK_DB` 取 `cards`（`hs_` id 口径），落盘 `training/v73/train/fixed-decks.json`（52 套，11 职业）。
- 口径：严格隐藏信息、双向换边、确定性 seed；每对手 1000 局；配对按 pair 聚合 + 2000 次配对 bootstrap 95%CI + 精确 McNemar 双侧。
- 接入：`scripts/v71-eval.mjs --decks <file>`；`scripts/v73-eval-gate.mjs --decks ...`（默认 `fixed-decks.json`）。

### 10.3 离线监督实际消费（`training/v73/train/offline-supervision.json`）

| 项 | 值 |
|---|---:|
| 观测记录（旧 v71 流 + 测试目录） | 13289 |
| 逐局结果行 | 20 |
| 带 `actionIndex/legalActions` 记录 | 976 |
| 按 gameId 对齐并带结果（joined） | **976** |
| 训练 / 验证（gameId 哈希 80/20） | 715 / 261（15 局 / 5 局） |
| 去重卡牌 ID | 40 |
| 泄露检查 | clean：特征不读 truth / games-truth / deck-truth；测试转储内 `truth` 字段已排除 |

> 口径限制：B3 生产切流尚未发生（`training/v73/solo/obs-stream` 0 分片、`games/` 未建）；976 条全部来自 `.tmp/v73-solo-test/supervision/` 测试目录。旧 `deck-obs.jsonl` / 无动作公开观测流仍被读取做分布统计，兼容保留。样本量低于「几千条」目标，桌上结论以基线锚点为准，离线指标仅作趋势参考。

### 10.4 表示升级与离线消融（固定验证集 261 条）

实现位置：`scripts/v73-solo-pretrain.mjs`。
- **J1 卡牌 ID 哈希嵌入**（借鉴 H5/H1：HearthPilot 以卡 ID token 嵌入 `sem_emb 11085×256`；本版 dim=16 可学习/哈希嵌入）。
- **集合池化**：手牌嵌入均值 + 场面嵌入均值聚合为 32 维池（DeepSets 式均值池化，见 learning-algorithms §2.J）。
- 价值头：head20（v6.5 锚点）+ MLP 残差；策略头：BC 分类到 `legalActions`。

| 口径 | 价值 logloss（val） | 策略 CE（val） | 动作 top-1（val） | 桌上是否可跑 |
|---|---:|---:|---:|---|
| 20 维 LR 锚点（v6.5，无 MLP） | — | — | — | 是（LR 1-ply） |
| compat：20 状态 + 16 动作向量（harness 同 schema） | 0.4999 | 1.1543 | 0.6935 | 是（MLP 前向） |
| embed/pool：20 + 32 嵌入池 + 24 动作描述 | 0.5043 | 1.1700 | 0.6973 | 否（维度不兼容，回退锚点） |

- 训练侧：compat train top1 74.55% / CE 1.023；embed/pool train top1 76.64% / CE 0.948；验证集 top1 69.35%→69.73%，两口径差距在 261 条验证集噪声范围内，**未观察到嵌入/池化带来的可复现离线增益**。
- 价值 logloss 从初始 0.757 降到 ≈0.50，残差分支有拟合，但区分度不足。

### 10.5 固定 52 套牌组集独立门禁（1000 局/对手）

| 候选 | 对手 | 胜率 | 95%CI | 配对胜/负/平 | McNemar p |
|---|---|---:|---|---|---|
| **baseline（锚点等价）** | random | 0.9555 | [0.9409, 0.9666] | 455 / 0 / 45 | ≈0 |
| | greedy | 0.6475 | [0.6174, 0.6765] | 154 / 7 / 339 | ≈0 |
| | score | 0.4930 | [0.4621, 0.5240] | 62 / 69 / 369 | 0.600 |
| | mcts | 0.7990 | [0.7730, 0.8227] | 301 / 2 / 197 | ≈0 |
| | **vs v6.5** | **0.5000** | [0.4691, 0.5309] | 0 / 0 / 500 | 1.000 |
| **compat（BC 头）** | random | 0.9280 | [0.9103, 0.9424] | 428 / 0 / 72 | ≈0 |
| | greedy | 0.4890 | [0.4581, 0.5200] | 39 / 50 / 411 | 0.289 |
| | score | 0.3370 | [0.3084, 0.3669] | 15 / 178 / 307 | ≈0 |
| | mcts | 0.6980 | [0.6688, 0.7257] | 202 / 5 / 293 | ≈0 |
| | **vs v6.5** | **0.3420** | [0.3133, 0.3720] | 8 / 166 / 326 | ≈0 |
| embed/pool | 桌上回退锚点 | 数字同 baseline | — | — | — |

对照（旧候选，32 套口径，见 §1）：第一轮 v73 MLP 候选 random 0.2035 / greedy 0.0285 / score 0.0080 / mcts 0.0990 / vs v6.5 0.0085。**基线锚点候选相对旧候选在所有对手上大幅改善**（random +75pt、greedy +62pt、score +48.5pt、mcts +70pt），且 vs v6.5 由 0.85% 回到 50.0%（等价、未退化）。

### 10.6 诊断：为什么 BC 头在桌上退化

1. **样本量小 + 域/特征失配**：976 条 SoloStone 决策，动作由伪状态重建的 16 维向量描述，与 JS 引擎真实 `actionVector`（手牌下标、实例关键词、费用回算）分布不一致；BC 学到的是伪特征上的相关性，迁移到引擎局面即失配。
2. **BC 替代了锚点的价值 1-ply 选择**：锚点靠 head20 价值对候选做短前瞻择优；compat 头改为策略 argmax 直接选动作，丢掉了价值前瞻，小样本下策略先验不足以补偿。
3. **离线 top1 高 ≠ 桌上强度**：69% top1 是对「SoloStone greedy 决策」的模仿，不是对胜负的优化；验证集同分布，桌上跨分布即退化。
4. **修复的 harness 问题**：旧 `v71-eval` 在 MLP 维度不匹配/前向异常时退化为**均匀随机**（旧候选 20%/2.85% 的直接来源之一）；本轮改为：维度不匹配 → 跳过 MLP 回退 head20；前向异常 → 回退 LR 1-ply；selfChecks 对非兼容维度不再抛错。

### 10.7 借鉴点 → 实现位置 → 消融结果（按 learning-algorithms 引用格式）

| 借鉴方向（出处） | 实现位置 | 消融结果 |
|---|---|---|
| J1 卡牌 ID 嵌入 + 集合池化（§2.J；H5 HearthPilot token/事件编码） | `v73-solo-pretrain.mjs` 嵌入表 `embed()`、`poolEncode()`；候选 `candidate.json` | 离线 val top1 69.73% vs compat 69.35%（噪声内）；桌上因维度不兼容回退锚点，未观察到增益 |
| 指针/动作打分（J2；A2/B 策略-价值网络） | compat 头逐候选前向打分 + softmax；`candidate-compat.json` | 离线 val top1 69.35%；桌上 vs v6.5 34.2% 显著退化，未通过非劣检验 |
| 锚点热启动 + 残差（A1/A2 价值头惯例；本项目 head20 已验证） | `head20` 冻结为锚点，MLP 只学残差；`candidate-baseline.json` | vs v6.5 50.0%（p=1，等价未退化）；相对旧候选大幅改善 |
| HP 卡牌文本嵌入 `card_text_emb_256`（H5，未下载） | **未接入**：HP 检查点自带 `sem_emb 11085×256`，文本向量文件未取；HP 与 KAMIDAI 是两套独立模拟器，无状态编码桥（`docs/v72-hearthpilot.md` §缺口 3/6） | **无法公平比较**：未做 HP 对照对局，不引用 HP 任何胜率数字 |

### 10.8 下一步（不越界，待数据/搜索）

- 等 B3 生产切流落盘 `obs-stream/` + `games/` 后重跑 `v73-solo-pretrain.mjs`（脚本已兼容两路新旧 schema），把监督样本扩到几千~几万条再评估。
- 增强头先做**残差/加权混合**而非替代锚点：策略先验只在锚点价值分歧小的候选间微调；价值残差与锚点加权融合，避免整头替换导致退化。
- 表示路线：卡 ID 嵌入 → 手牌/场面集合编码 → 动作指针；每步固定 52 套集 + 配对显著性，非劣才允许进入候选。
- 强搜索先验（B4）、信念条件化（M2）、联赛对手池（I1）由对应子任务合并，本管线在候选 schema 预留 `search`/`opponentMix`。

### 10.9 本轮产物（B1 自有）

| 文件 | 作用 |
|---|---|
| `training/v73/train/candidate-baseline.json` | 锚点等价候选（head20 直挂，无 MLP）；门禁 vs v6.5 50.0%，未退化 |
| `training/v73/train/candidate-compat.json` | 20+16 harness 兼容 BC 头（离线训练，桌上退化，未过门禁） |
| `training/v73/train/candidate.json` | 嵌入/池化增强候选（离线消融；维度不兼容，桌上回退锚点） |
| `training/v73/train/fixed-decks.json` | 固定 52 套评测集（44 deckpool + 8 solo，11 职业） |
| `training/v73/train/offline-supervision.json` | 消费量、80/20 划分、双口径离线曲线、消融对照 |
| `training/v73/train/solo-supervision.json` | 观测↔对局对齐计数（ready=976，trainGames 16 / valGames 4） |
| `training/v73/train/eval/v73-base52-gate.json` | 锚点候选 52 套门禁（胜率/CI/配对/McNemar） |
| `training/v73/train/eval/v73-compat52-gate.json` | compat 头 52 套门禁（显著退化，deployReady=false） |
| `training/v73/train/eval/v73-base-gate.json` / `v73-compat-gate.json` / `v73-emb-gate.json` | 32 套旧口径门禁（隔离 tag，不与 52 套混用） |
| `scripts/v73-solo-pretrain.mjs` | 离线监督预训练：双表示分支、80/20、离线指标、三候选落盘 |
| `scripts/v73-solo-supervise.mjs` | 兼容测试目录 + 生产两路；truth 分区排除；对齐计数 |
| `scripts/v71-eval.mjs` | 新增 `--decks`；MLP 维度不匹配/前向异常回退锚点；selfChecks 非兼容维度不抛错 |
| `scripts/v73-eval-gate.mjs` | `--tag` 隔离缓存；`--decks` 透传；报告记录牌组集 |
