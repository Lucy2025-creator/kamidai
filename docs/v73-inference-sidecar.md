# KAMIDAI v7.3 · 可选离线推理侧车（v73-sidecar）

## 1. 概述

v7.3 新增一个**独立、可选、离线旁路**的推理侧车：读取 SoloStone 公开观测（+ 己方手牌），逐步产出双方胜率与置信区间、对手手牌/牌库信念分布、卡组识别后验 Top-K 与完整 30 张预测、候选动作评分与关键局面指标。

设计约束（与任务 C2 一致）：

- **不修改 SoloStone C# 核心规则**；侧车是外部 Node 脚本/进程，不回灌引擎决策。
- **失败可回退**：模型加载失败、单条推理异常、超时或非法输入都不会中断侧车，也不影响对局；输出记录里以 `warnings` / `error` 字段如实标注。
- **0 泄漏**：只使用公开信息 + 己方手牌；`truth` / 对手手牌内容 / 对手牌库内容与顺序一律不读取。
- **轻依赖**：侧车为纯 JS 实现，不引入 torch / tensorflow 等重型运行时；价值头以 checkpoint JSON 注入。

### 文件清单

| 文件 | 作用 |
|---|---|
| `training/v73/sidecar/sidecar.mjs` | 侧车主程序：批量 / 流式 JSONL 推理、信念、胜率、动作评分、指标、CLI 开关 |
| `training/v73/sidecar/gpu-probe.mjs` | GPU 探测：nvidia-smi + torch.cuda.is_available()，产出 `gpu.json` |
| `training/v73/sidecar/gpu.json` | 探测结果与 CPU 优化方案（实跑产出） |
| `training/v73/sidecar/sample-output.jsonl` | 真实公开观测样本上的侧车输出样例（20 条，实跑产出） |
| `training/v73/sidecar/benchmark.json` | 吞吐基准：单条 vs 批处理，obs/s 与延迟分位（实跑产出） |
| `scripts/v73-sidecar-test.mjs` | 自检：结构/胜率/信念断言、0 泄漏静态扫描 + 动态断言、毒化拒绝、吞吐基准、样例落盘 |

复用的既有模块（未改动规则）：`src/v5/belief.js`（贝叶斯后验 / 手牌分布 / 全牌组预测 / 熵）、`src/v5/v73-model.js`（20 维公开特征价值头）、`src/v5/cards.js`、`src/v5/ai.js`（单卡评分）。

## 2. 公开信息边界（0 泄漏设计）

### 2.1 允许使用的字段

观测结构 `obs.self` / `obs.opponent` 中，侧车只读取：

- **己方（self）**：血量、护甲、法力、场面明牌、**己方手牌内容**、手牌/牌库张数、疲劳、已公开打出的牌序列、武器、任务/地标；
- **对手（opponent）公开信息**：职业、血量、护甲、当前/上限法力、场面明牌、武器、手牌**张数**、牌库**张数**、奥秘**数量**、已公开打出的牌序列、疲劳。

### 2.2 明确禁止读取的字段

`truth`、`opponentHand`、`opponentDeck`、`opponentDeckRemaining`、`opponentPlayed`、`opponentHandIds`、`foeHand`、`foeDeck`（清单见侧车 `FORBIDDEN_FIELDS`）。对手手牌内容、牌库内容与顺序、对手英雄牌、对手奥秘身份在侧车特征构造中保持为空/未知，只用公开张数与职业先验做信念估计。

### 2.3 双层校验

1. **静态扫描**（`scripts/v73-sidecar-test.mjs`）：正则检查侧车源码，禁止出现 `foe.hand` / `opponent.hand` / `foe.deck` / `opponent.deck` / `.truth` / `.opponentHand` / `.opponentDeck` 等直接读取；并要求保留隐藏字段闸门常量。
2. **动态断言**：对每条侧车输出做全量树形遍历，断言不含任何禁止键名；毒化记录（带 `truth` / `opponentHand`）必须被闸门拒绝，返回 `error: "leakage-field-rejected"`。
3. **真实样本复核**：含 `truth` 的 supervision 观测（如 `.tmp/v73-solo-test/supervision/obs.jsonl`）进入侧车时同样被拒绝，不进入推理。

## 3. 输出 Schema

每条输出为一行 JSON，`schema: "kamidai-v73-sidecar/1"`：

```json
{
  "schema": "kamidai-v73-sidecar/1",
  "gameId": "...",
  "decisionIndex": 47,
  "turn": 15,
  "timestamp": "2026-12-20T11:53:36.968Z",
  "model": {
    "source": "checkpoint-iter-3.json",
    "trainedGames": 0,
    "samples": 0,
    "calibration": { "source": "v73-belief-calibration", "recognition": {}, "platt": {}, "note": "..." },
    "note": "v73 value head（20 维公开特征）；对手胜率 = 1 - 我方胜率"
  },
  "winRate": {
    "self": 0.4975,
    "opponent": 0.5025,
    "ci95": { "self": [0.2972, 0.6986], "opponent": [0.3014, 0.7028] },
    "ciMethod": "Wilson proxy, nEff=20（侧车无对局级样本量；区间为模型不确定性代理，非实测置信区间）"
  },
  "belief": {
    "heroClass": "warrior",
    "observed": ["EX1_603", "..."],
    "entropy": 5.167092,
    "archetypeMix": { "aggro": 0.157, "midrange": 0.485, "control": 0.310, "combo": 0.047 },
    "deckPosteriorTopK": [
      { "deckId": "...", "name": "...", "archetype": "control", "probability": 0.04495, "matched": [] }
    ],
    "handDeckDistribution": [
      { "cardId": "...", "name": "...", "handProb": 0.005283, "deckProb": 0.02113, "expectedCount": 0.5283, "copiesLeft": 2 }
    ],
    "fullDeckPrediction": {
      "slots": 30,
      "summary": { "distinctCards": 281, "totalExpectedCopies": 28.8848, "confirmedCount": 0, "likelyCount": 0, "unknownCount": 281, "posteriorDeckCount": 38 },
      "cards": [ { "cardId": "...", "name": "...", "type": "spell", "cost": 1, "copies": 0.78, "probability": 0.026413, "status": "unknown" } ]
    }
  },
  "actions": {
    "searchDepth": 1,
    "searchMethod": "heuristic-breadth-only（侧车不做深度 rollout / 搜索）",
    "count": 4,
    "scored": [
      { "action": { "type": "MINION_ATTACK", "sourceId": "CS2_200", "sourceName": "Boulderfist Ogre", "targetId": "HERO_08", "targetName": "Jaina Proudmoore" }, "score": 34.05, "reason": "lethal on hero" }
    ],
    "latencyMs": 0
  },
  "metrics": {
    "lethalLine": { "boardAttack": 6, "handFaceDamage": 0, "total": 6 },
    "opponentNextThreat": { "boardAttack": 5, "nextMana": 9, "handCount": 4, "deckCount": 16, "note": "..." },
    "tempo": { "boardDiff": -1, "handDiff": -1, "mana": 5 },
    "fatigue": { "self": 0, "opponent": 0 }
  },
  "safety": { "publicOnly": true, "leakageFieldsSeen": [], "warnings": [] },
  "latencyMs": 31
}
```

字段口径：

- **`winRate.self / opponent`**：v73 价值头在 20 维公开特征上的前向输出；对手胜率 = 1 − 我方胜率。`ci95` 为 Wilson 区间代理（`nEff=20`）。侧车没有对局级样本量，**区间不是实测置信区间**，仅用于表达模型不确定性，口径已写在 `ciMethod`。
- **`belief.deckPosteriorTopK`**：同职业候选卡组归一化后验 Top-K（K 默认 10，`--top-k` 可调）；`entropy` 覆盖全部同职业候选卡组（bits）；`archetypeMix` 为后验聚合的流派混合。
- **`belief.handDeckDistribution`**：后验加权的未打出牌池，按公开手牌张数 / 牌库张数拆出 `handProb` 与 `deckProb`，附期望数量 `expectedCount` 与剩余副本 `copiesLeft`。
- **`belief.fullDeckPrediction`**：完整 30 张预测（`--full-deck-slots` 可调），含每张牌的期望副本、概率与判明状态（`confirmed` / `likely` / `unknown`）。
- **`actions`**：仅当输入含 `legalActions` 时评分；否则整组为 `null`。当前为启发式 breadth-only，`searchDepth=1`，不做深度 rollout；每条候选给出数值分与理由，附该组评分耗时 `latencyMs`。
- **`metrics`**：
  - `lethalLine`：己方场面总攻 + 己方手牌可直伤（按卡牌效果注册表计算；未登记牌记 0），合计为当前回合可压血量；
  - `opponentNextThreat`：对手场面总攻、下回合预计法力（上限 10）、手牌/牌库张数；深一层斩杀与爆发估计需要 rollout，侧车不在此实现，已在 `note` 说明；
  - `tempo`：场面差、手牌差、当前法力；`fatigue`：双方疲劳值。
- **`safety.warnings`**：信念或模型环节的降级原因（如某条观测职业未知、特征构造异常）；`leakageFieldsSeen` 为顶层命中的禁止字段（正常为空）。

## 4. 用法

```bash
# 帮助
node training/v73/sidecar/sidecar.mjs --help

# 批量：读取观测 JSONL，写出推理 JSONL
node training/v73/sidecar/sidecar.mjs --input <obs.jsonl> --output <out.jsonl> [--limit 200]

# 流式：stdin 逐行喂入，逐行输出（保持进程存活）
node training/v73/sidecar/sidecar.mjs --stream < obs.jsonl

# 吞吐基准（单条 vs 批处理），输出 JSON 统计
node training/v73/sidecar/sidecar.mjs --input <obs.jsonl> --bench 200

# 探测 GPU，写 training/v73/sidecar/gpu.json
node training/v73/sidecar/gpu-probe.mjs
```

开关：

| 选项 | 默认 | 说明 |
|---|---|---|
| `--input <file>` | stdin | 观测 JSONL |
| `--output <file>` | stdout | 输出 JSONL |
| `--limit <N>` | 不限 | 最多处理 N 条 |
| `--top-k <K>` | 10 | 后验牌组 / 分布条目数 |
| `--full-deck-slots <N>` | 30 | 完整预测牌组张数 |
| `--batch-size <N>` | 64 | 批处理块大小；`1` = 关闭批处理 |
| `--workers <N>` | 1 | 预留并行度；当前为轻量同步推理 |
| `--timeout-ms <N>` | 250 | 单条软超时（超时记录标 `timedOut`） |
| `--max-line-bytes <N>` | 1 MiB | 单条最大字节，超出回 `line-too-large` |
| `--n-eff <N>` | 20 | Wilson 区间代理样本量 |
| `--model <path>` | 内置 v73 checkpoint | 可选模型 JSON；加载失败回退未训练初始化 |
| `--no-model` | 关 | 跳过模型，纯启发式 |

### 输入容错与保护

- 非法 JSON 行：输出 `{error:"invalid-json", ...}`，继续下一条；
- 超大行：按 `--max-line-bytes` 拒绝；
- 非对象输入：`{error:"invalid-input", ...}`；
- 隐藏字段：`{error:"leakage-field-rejected", leaked:[...]}`；
- 单条推理异常：降级记录，`warnings` 写明原因，不抛出中断。

## 5. 吞吐评估

### 5.1 基准结果（本机，实跑产出 `benchmark.json`）

样本：`.tmp/v73-solo-test/orchestrator/obs-stream/obs-b0000000.jsonl`（81 条公开观测）。

| 模式 | 吞吐 (obs/s) | 平均延迟 (ms) | p50 (ms) | p95 (ms) | 最大 (ms) |
|---|---|---|---|---|---|
| 单条（`batch-size=1`） | 274.87 | 3.638 | 3.000 | 6.000 | 7.000 |
| 批处理（`batch-size=64`） | 279.36 | 3.580 | 3.000 | 7.000 | 11.000 |
| 批处理 / 单条 倍率 | 1.016 | — | — | — | — |

> 注：数值随宿主负载与冷热缓存波动；每次跑测试都会重写 `benchmark.json`，以该文件为准。批处理主要摊还特征构造与序列化/索引准备开销；当前信念索引在进程内缓存，单条与批处理差距较小。

### 5.2 与 SoloStone 对局性能的关系

- 侧车是**离线旁路**：观测经只读文件流/旁路接口进入侧车，推理结果不回灌引擎决策，**不阻塞 SoloStone 主循环**，因此不影响其对局 gps（2700+ 量级保持由引擎自身链路决定）。
- 侧车自身开销可独立伸缩：`--batch-size` 控制批聚合，`--workers` 预留多进程/多线程扩展；CPU 紧张时可降频、降批处理或临时关闭侧车，引擎对局不受影响。
- **生产切换方式（本次不执行、不重启生产进程 pid 37588）**：
  1. 保持 SoloStone 进程与 `training/v71/solo` 目录不变；
  2. 以只读方式旁路订阅其公开 `obs-stream`（JSONL 文件流或现有观测接口），把公开观测喂给侧车；
  3. 侧车输出写入独立监控/训练目录，不覆盖引擎状态；
  4. 回退：停止侧车进程即可，引擎无任何依赖侧车的代码路径。

## 6. GPU 探测与 CPU 方案

### 6.1 探测结果（`gpu.json`）

- **GPU**：NVIDIA GeForce RTX 5080 Laptop GPU，16303 MiB 显存，驱动 621.47，算力 12.0；
- **PyTorch**：`torch 2.15.0+cpu`，`torch.cuda.is_available() = false`（CPU-only wheel）；
- **CPU**：Intel Core Ultra 9 275HX，24 逻辑核；
- **有效模式**：`cpu`（GPU 物理可见，但当前推理栈无 CUDA 可用）。

### 6.2 CPU 优化方案（不强制安装大依赖）

1. **批处理推理**：按 `--batch-size` 聚合观测，摊还特征构造与序列化开销；
2. **并行预留**：`--workers` 预留多进程/多线程扩展；当前 v73 侧车为轻量同步推理，默认 1；
3. **量化 / ONNX Runtime 评估（可选）**：价值头未来可导出 ONNX，用 onnxruntime CPU/GPU 执行，侧车协议与输出 schema 不变；
4. **避免重型 ML 依赖**：侧车当前纯 JS 实现，模型以 checkpoint JSON 注入，不引入 torch/tensorflow 运行时；
5. **离线旁路降级**：CPU 紧张时降频 / 降批处理 / 关闭侧车，不影响 SoloStone 对局 gps。

### 6.3 GPU 升级路径（可选，本次不安装）

本机存在 NVIDIA GPU；如需 GPU 加速价值头训练或批量推理，安装 CUDA 对应版本的 torch（或 onnxruntime-gpu）即可，侧车推理协议与输出 schema 保持不变。

## 7. 局限

- **胜率口径**：价值头基于 20 维公开启发特征；checkpoint 的局级校准仍需训练集回测，当前 `calibration` 引用的是信念卡组识别校准（Top-1 准确率 / ECE），不等同于胜率校准。Wilson 区间为代理区间，不是实测置信区间。
- **动作评分**：当前为 depth=1 启发式 breadth-only，不做多步连招搜索 / rollout；复杂场面的动作排序与引擎内强策略存在差距。
- **威胁估计**：只给出对手场面攻击、下回合法力与公开张数；深一层斩杀、爆发 combo、奥秘/任务节奏估计需要 rollout，侧车未实现。
- **信念先验**：对手卡组候选来自 `deck-db`；库外流派只能落到职业先验扩散，识别熵偏高，完整 30 张预测在低置信时为先验混合结果。
- **直伤计算**：手牌可直伤按卡牌效果注册表计算；未登记或衍生物效果可能记 0。
- **样本规模**：本轮样例来自单局旁路观测流；吞吐与 0 泄漏结论在该样本上成立，大规模稳定性需随训练数据持续回归。

## 8. 接入训练 / 监控

- **训练回路**：侧车输出可作为监督信号来源——信念后验、动作评分、胜率估计回流到 v73 训练样本；侧车只读公开观测，不进入对局隐藏信息协议。
- **监控面板**：旁路订阅 `obs-stream`，消费侧车 JSONL，观察胜率分布、后验熵、卡组识别 Top-K、动作评分离散度与侧车自身延迟（obs/s、p95）。
- **告警口径**：侧车进程退出、`invalid-json` / `line-too-large` 比例上升、单条 `timedOut` 增多、信念熵持续偏高（候选卡组无法收敛）可作为监控指标；这些都不直接影响引擎对局。
- **复跑自检**：`node scripts/v73-sidecar-test.mjs` 会重新跑结构断言、0 泄漏扫描、毒化拒绝、吞吐基准，并刷新 `sample-output.jsonl` 与 `benchmark.json`。

## 9. 验收对照

| 任务要求 | 落地位置 |
|---|---|
| GPU 探测（nvidia-smi / torch.cuda / 型号显存）+ 无 GPU 记录与 CPU 方案 | `training/v73/sidecar/gpu-probe.mjs`、`gpu.json`，本文第 6 节 |
| 独立侧车，流式 JSONL 公开观测；胜率 + CI + 校准口径 | `sidecar.mjs` `analyze()`，本文第 3、4 节 |
| 对手手牌/牌库概率分布 Top 列表 | `belief.handDeckDistribution` |
| 卡组后验 Top-K + 完整 30 张预测 + 熵 | `belief.deckPosteriorTopK` / `fullDeckPrediction` / `entropy` |
| 候选动作评分 / 搜索深度 / 耗时；无 legalActions 标 null | `actions` 字段 |
| 关键局面指标（斩杀线、下回合威胁、节奏），不可得则 null + 说明 | `metrics` 字段 |
| 样例落盘（真实公开观测） | `sample-output.jsonl` |
| 可选独立进程/脚本；不改核心规则；离线失败不影响引擎 | 第 1、5.2 节 |
| `--help` / 批量 / 流式 / 超时 / 非法输入保护 | 第 4 节 |
| 吞吐评估：obs/s、平均延迟、批处理开关前后对比；旁路不阻塞 SoloStone | `benchmark.json`，第 5 节 |
| 0 泄漏：静态扫描 + 动态断言；测试运行通过 | `scripts/v73-sidecar-test.mjs` |
