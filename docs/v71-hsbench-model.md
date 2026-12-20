# v7.1 B1 · HsBench / SoloStone 模型策略真实桥接

> 目标：把 KAMIDAI 模型策略**真正接入** SoloStone HsBench 评测工程，`--our-policy model` 走 Node 子进程做模型评分选择，不再回退 score。本阶段产出桥接实现、三对手 128 局基线、决策明细统计与合规说明。

## 1. 架构与拓扑

```
┌──────────────────────────── HsBench.exe (C#, net10.0) ────────────────────────────┐
│ BenchRunner → BenchGame.Play → ModelPolicy.Choose                                     │
│        │                                                                             │
│        │  JSONL stdin（每行一条请求）                                                   │
│        ▼                                                                             │
│ ModelBridge（长驻 Node 子进程；每 HsBench 进程一个，退出时 Kill）                      │
│        │  · 请求：行动方公开观测 + 合法动作列表（下标对齐 C# 合法动作顺序）              │
│        │  · 响应：{ index, decision:{...} }，C# 校验下标 ∈ [0, 合法动作数) 后执行        │
│        ▼                                                                             │
│ scripts/v71-hsbench-model.mjs                                                        │
│        · 20 维公开特征（obsFeatures，复用 scripts/monitor-model.mjs，未改其导出）       │
│        · 位置胜率 + 动作启发式 → 候选评分排序 → 决策明细                                │
│        · 权重：默认 expert-weights.js；--weights 可加载候选权重（两种形态兼容）          │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

- 子进程生命周期：每个 HsBench.exe 运行启动一个 Node 子进程，全程复用避免每步冷启动；`ModelBridge.Dispose` 关闭管道并 Kill 子进程。
- 并发：`Parallel.ForEach` 多 worker 共享同一桥接，请求/响应在桥接内加锁串行化；Node 侧评分单次约 1 ms。
- 失败兜底：桥接超时（10 s）、空响应、解析异常时，ModelPolicy 回退贪心策略并累计 `failures`，对局不允许因桥接崩溃。

## 2. JSONL 协议

stdio 显式 **UTF-8（无 BOM）**；Node stdout 对非 ASCII 字符做 `\uXXXX` 转义（纯 ASCII 安全），规避 Windows 后台重定向默认 GBK 代码页误解码导致的 `JsonException`（此前 OracleBridge 同问题）。

### 2.1 C# → Node 请求行

```json
{
  "id": 1,
  "gameId": "20-1",
  "step": 0,
  "turn": 20,
  "side": "player",
  "obs": {
    "self": {
      "heroId": "MAGE",
      "hp": 30, "armor": 0, "mana": 4,
      "handCount": 3, "deckCount": 15, "secretCount": 0,
      "weapon": null,
      "board": [{ "id": "hs_ex1_007", "name": "苦痛侍僧", "atk": 3, "hp": 4,
                   "taunt": false, "divineShield": false, "lifesteal": false,
                   "poisonous": false, "windfury": false, "reborn": false, "stealth": false }],
      "locations": [], "quests": [],
      "hand": [{ "cardId": "mage_frost_bolt", "name": "寒冰箭", "cost": 1, "type": "SPELL", "atk": 3, "health": 2 }]
    },
    "opponent": {
      "heroId": "WARRIOR",
      "hp": 12, "armor": 2, "mana": 3,
      "handCount": 4, "deckCount": 18, "secretCount": 1,
      "weapon": { "atk": 3, "durability": 2 },
      "board": [], "locations": [], "quests": [],
      "hand": []
    }
  },
  "legal": [
    { "type": "HERO_ATTACK", "sourceId": null, "sourceName": null,
      "targetId": "hero", "targetName": "Jaina Proudmoore", "chooseOne": null }
  ]
}
```

字段口径：
- `self` = 当前行动方；己方手牌完整列出（公开信息）。
- `opponent`：手牌/牌库**仅张数**（`handCount`/`deckCount`），手牌数组恒为空；奥秘仅 `secretCount`，**不输出 cardId**；任务/地标为公开实体，cardId 可公开。
- `legal` 顺序与 C# `BenchGame.Legal` 一致；Node 原样回传 `index`，C# 校验合法性后取 `legal[index]`。

### 2.2 Node → C# 响应行

```json
{
  "id": 1,
  "index": 1,
  "decision": {
    "chosen": { "index": 1, "action": "HERO_ATTACK", "cardId": null, "name": "英雄攻击",
                "target": "Jaina Proudmoore", "score": 1.8788, "winrate": 0.9074,
                "heuristic": 1.0, "rollouts": 1 },
    "candidates": [ /* 全部合法动作，按 score 降序，字段同上 */ ],
    "score": 1.8788,
    "winrate": 0.9074,
    "depth": 1,
    "width": 9,
    "rollouts": 9,
    "elapsedMs": 1,
    "reason": "已在斩杀线内，优先解对手英雄；模型局面胜率 91%",
    "weightsVersion": "v6.5",
    "weights": { "available": true, "version": "v6.5", "trainedAt": "2026-12-18T18:44:52.207Z",
                 "tag": "v65-final", "generations": 4, "games": 48150, "samples": 874478,
                 "finalLogloss": 0.4806, "unseenWinrate": 0.81 }
  }
}
```

决策明细字段：`chosen`（选中候选）、`candidates`（全部候选评分）、`score`/`winrate`、`depth`（搜索深度，当前 1 层）、`width`（候选数）、`rollouts`（推演条数，当前=候选数）、`elapsedMs`（本步耗时）、`reason`、`weightsVersion`、`weights`（权重元信息）。

## 3. 隐藏信息合规

| 信息 | 处理 |
| --- | --- |
| 己方手牌 | 完整列出（规则公开信息） |
| 对手手牌 | 仅张数，不枚举内容 |
| 对手牌库 | 仅张数，不输出牌序/内容 |
| 对手奥秘 | 仅数量，不读取 cardId |
| 双方公开场面 | 随从攻血/关键词、血量/护甲/法力、武器、任务、地标，照常输出 |
| truth / 隐藏字段 | 不进入请求，策略与训练输入只能读观测 |
| 牌池 | 原版 11 职业；`BenchDecks.Allowed()` 过滤 test-/proof-/pool-/standard-/core-/death-knight- 前缀 |

## 4. 权重加载与 `--weights`

- **默认**：读取 `src/v5/expert-weights.js`（`EXPERT_MODEL {bias,w}` + `EXPERT_META`）；默认路径下每次决策重读文件文本，运行中替换权重立即生效。
- **`--weights <path>`** 支持两种 JSON 形态：
  - 根级 `{ "bias": ..., "w": [...] }`（v70 候选模型即此形态）；
  - 嵌套 `{ "vModel": { "bias": ..., "w": [...] } }`（兼容 `finalVModel`/`model` 键）。
  - `.js` 文件按 `EXPERT_MODEL`/`EXPERT_META` 字面量解析。
- 权重版本写入响应 `decision.weightsVersion`，并在汇总 JSON 的 `model.weightsVersion` 回显。

### 复现命令

环境（构建/运行前先加载）：

```powershell
. .\.tmp\ss-env.ps1
$env:KAMIDAI_NODE = "C:\Users\Admir\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node\node.exe"
$env:KAMIDAI_ROOT = (Get-Location).Path
```

跑三对手基线（8 套牌 × 双向换边 = 128 局/对手）：

```powershell
node scripts/v71-hsbench-baseline.mjs
```

单对手 / 指定候选权重：

```powershell
node scripts/v71-hsbench-baseline.mjs --opponent mcts --weights training/v71/train/candidate.json
# 或直接调 HsBench.exe：
# HsBench.exe bench --our-policy model --opponent greedy --decks mage,warrior `
#   --games 1 --workers 2 --weights <path> --out <json>
```

## 5. 基线结果（2026-12-20）

权重：默认 expert-weights.js（v6.5，48150 局 / 874478 样本）；8 套牌（mage, warrior, priest, mage-frost, warrior-control, priest-combo, paladin, paladin-control）；双向换边；seed start 0；workers 4；Wilson 95% CI。

| 我方 | 对手 | 局数 | 胜 | 负 | 平 | 胜率 | 95% CI | 决策数 | 桥接失败 | 平均宽度 | 平均耗时 ms | 平均回合 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| model | score | 128 | 11 | 117 | 0 | 0.0859 | [0.0487, 0.1473] | 4962 | 0 | 7.412 | 1.001 | 21.80 |
| model | greedy | 128 | 55 | 73 | 0 | 0.4297 | [0.3472, 0.5163] | 5557 | 0 | 7.812 | 1.001 | 21.88 |
| model | mcts | 128 | 28 | 100 | 0 | 0.2188 | [0.1559, 0.2980] | 7327 | 0 | 7.472 | 1.002 | 29.73 |

原始对局：`training/v71/hsbench/hsbench-model-{score,greedy,mcts}.json`；汇总：`training/v71/hsbench/model-baseline.json`。

### 与 v7.0 基线对照

| 对手 | v7.0 JS 模型胜率 [95% CI] | v7.1 C# 桥接模型胜率 [95% CI] |
| --- | --- | --- |
| random | 0.9100 [0.8622, 0.9423] | 未测（v7.1 矩阵为 score/greedy/mcts） |
| greedy | 0.5400 [0.4708, 0.6077] | 0.4297 [0.3472, 0.5163] |
| score | 0.3575 [0.2943, 0.4260] | 0.0859 [0.0487, 0.1473] |
| mcts | 0.7050 [0.6384, 0.7639] | 0.2188 [0.1559, 0.2980] |

v7.0 C# 内部基线（对照强度）：score vs greedy 0.8359 [0.7622, 0.8901]；score vs random 1.0000；greedy vs random 0.8750；mcts vs random 0.9375。

**读法**：桥接本身稳定（384 局 0 桥接失败）；当前部署权重在 SoloStone 规则下显著弱于内部 score 盘面 bot 与 MCTS，略低于贪心。这与 v7.0 结论一致：候选/现有模型未跑出可测棋力提升。

## 6. 决策明细样例

取自冒烟对局（model vs greedy，行动方场面优势、可斩杀对手英雄）：

- 选中：`HERO_ATTACK` → `Jaina Proudmoore`，score 1.8788，winrate 0.9074，heuristic 1.0。
- 候选 9 个（宽度 9）：英雄攻击/随从攻击各目标 + 结束回合，全部带评分与胜率；最优解为打脸斩杀。
- 原因：`已在斩杀线内，优先解对手英雄；模型局面胜率 91%`；权重版本 v6.5。

汇总 JSON 中每场对局保留一份 `model.sampleDecision`（最近一步决策），完整候选列表在原始对局 JSON 的对应决策记录中。

## 7. 局限与后续

1. **搜索深度 1**：当前为「局面位置胜率 + 动作启发式」排序，不克隆局面做多 ply 搜索；MCTS/后验确定化未接入桥接模型侧。
2. **引擎差**：价值头在 JS 引擎状态上训练，评测在 SoloStone 规则引擎；特征口径与结算差异可能拉低胜率。
3. **观测维度**：20 维公开特征，未接入隐藏信息信念采样/对手卡组推断；对手手牌/牌库仅张数。
4. **候选权重评测**：主控训练出候选权重后，直接 `--weights <path>` 复跑本基线即可；兼容 root `{bias,w}` 与 `{vModel:{bias,w}}`。
5. **HsSim 对照**：待 HsSim model 策略接入后，用同一 C# 侧基线复跑对照；本阶段不改 HsSim 已有文件。

## 8. 文件清单

| 路径 | 类型 |
| --- | --- |
| `scripts/v71-hsbench-model.mjs` | Node 桥接服务（新） |
| `scripts/v71-hsbench-baseline.mjs` | 基线调度（新） |
| `third_party/SoloStone/sim/HsBench/ModelBridge.cs` | C# 子进程桥接（新） |
| `third_party/SoloStone/sim/HsBench/ModelPolicy.cs` | model 策略（新） |
| `third_party/SoloStone/sim/HsBench/BenchObserver.cs` | 公开观测构造（新） |
| `training/v71/hsbench/model-baseline.json` | 汇总基线（新） |
| `training/v71/hsbench/hsbench-model-*.json` | 原始对局（新） |
| `training/v71/hsbench/STATUS.md` | 阶段状态（新） |

未改动：`src/v5/expert-weights.js`、`README.md`、`package.json`、`training/training-ledger.json`、`scripts/monitor-model.mjs` 现有导出；未 git commit/push；`third_party/SoloStone` 保持 gitignore，补丁文件由主控最后统一更新。
