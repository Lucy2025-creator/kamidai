# v7.1 B1 · HsBench 模型策略真实桥接 — 阶段状态

生成时间：2026-12-20
阶段：v7.1 / B1（model 策略接入 SoloStone HsBench，不再回退 score）
状态：**已完成并跑通基线**

## 交付物

| 文件 | 说明 |
| --- | --- |
| `scripts/v71-hsbench-model.mjs` | Node 长驻子进程桥接服务：JSONL 协议、公开观测→20 维特征→候选评分→决策明细；权重形态兼容 `{bias,w}` 与 `{vModel:{bias,w}}` |
| `scripts/v71-hsbench-baseline.mjs` | C# HsBench 基线调度：环境注入、三对手矩阵、结果汇总 |
| `third_party/SoloStone/sim/HsBench/ModelBridge.cs` | C# 父进程桥接：子进程生命周期、UTF-8 无 BOM stdio、请求/响应、决策明细聚合统计 |
| `third_party/SoloStone/sim/HsBench/ModelPolicy.cs` | model 策略：桥接异常回退贪心并记录失败，对局不崩溃 |
| `third_party/SoloStone/sim/HsBench/BenchObserver.cs` | 公开观测构造（己方手牌 + 公开场面；对手手牌/牌库仅张数，奥秘仅数量） |
| `training/v71/hsbench/model-baseline.json` | 汇总基线（三对手 + 模型决策聚合 + 样本决策） |
| `training/v71/hsbench/hsbench-model-{score,greedy,mcts}.json` | 原始对局明细（含逐局胜负/回合/决策数/失败标记） |
| `docs/v71-hsbench-model.md` | 协议、合规口径、命令、数字、对照、局限 |

## 冒烟结果

- 2 卡组 × 双向换边 = 8 局；model vs greedy；决策 322 步，桥接失败 0。
- 平均候选宽度 9.08，depth=1，平均决策耗时 1.003 ms；样本决策含候选评分/胜率/原因/权重版本。

## 基线结果（128 局/对手，双向换边，seed start 0，workers 4，Wilson 95% CI）

| 我方 | 对手 | 局数 | 胜 | 负 | 平 | 胜率 | 95% CI | 决策数 | 桥接失败 | 平均宽度 | 平均耗时 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| model | score | 128 | 11 | 117 | 0 | 0.0859 | [0.0487, 0.1473] | 4962 | 0 | 7.412 | 1.001 |
| model | greedy | 128 | 55 | 73 | 0 | 0.4297 | [0.3472, 0.5163] | 5557 | 0 | 7.812 | 1.001 |
| model | mcts | 128 | 28 | 100 | 0 | 0.2188 | [0.1559, 0.2980] | 7327 | 0 | 7.472 | 1.002 |

- 权重：默认 `src/v5/expert-weights.js`（EXPERT_MODEL v6.5，48150 局 / 874478 样本）。
- `--weights` 候选加载已验证两种形态：root `{bias,w}`（v70 候选）与 `{vModel:{bias,w}}`（合成候选），均 0 失败。

## 合规口径

- 仅传行动方己方手牌 + 双方公开场面；对手手牌/牌库仅张数，对手奥秘仅数量，不输出 cardId；不传 truth。
- 牌池仅原版 11 职业；双向换边消除先后手偏差；固定 seed；Wilson 95% CI。
- stdio 显式 UTF-8（无 BOM），Node stdout 非 ASCII 转义 `\uXXXX`；后台运行无 JsonException。

## 结论与局限

- 桥接真实跑通：`--our-policy model` 走 Node 子进程模型评分，不再回退 score；三对手 384 局 0 桥接失败。
- 当前部署权重在 SoloStone 规则下：弱于内部 score 盘面 bot 与 MCTS，约在贪心水平之下（对照 v7.0 JS 模型：greedy 0.54 / score 0.358 / mcts 0.705）。
- 局限：决策深度 1（位置胜率 + 动作启发式，无克隆局面搜索/后验确定化）；价值头在 JS 引擎状态上训练，与 SoloStone 规则存在引擎差；观测为 20 维公开特征，未接入隐藏信息信念采样。
- 后续：主控训练出候选权重后，用 `--weights <path>` 直接复跑本基线；HsSim model 策略接入后用同一 C# 侧对照。

## 未决（本子任务不做）

- 不更新 `third_party/SoloStone-kamidai.patch`（主控最后统一更新）；不 git commit/push。
- 未替换部署 `expert-weights.js`；未做 1000w 局级强化训练（后续阶段）。
