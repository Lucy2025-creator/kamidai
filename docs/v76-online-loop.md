# KAMIDAI v7.6 · 在线策略闭环（规模化产局 + 真实 PPO 更新 + 门禁评测）

> 接续 `docs/v75-eval-and-loop.md`。v75 round-001 仅 8 局 / 234 决策冒烟，val CE 3.0314、Top-1 0.0233，门禁 undecided、`acceptedRef=null`，不算有效训练。v7.6 在不改动 `src/`、`expert-weights.js` 的前提下，把闭环扩成**每轮千局级真实产局 + 真实 PPO/AC 更新 + 固定基线门禁（Wilson/配对 CI）+ 并行轮换评测**。
>
> 口径原则：所有胜率 / 损失 / CI 均为**真实对局 / 真实训练**落盘数字；框架目标（每对手 ≥1500 局、1000w 局级强化）未跑完的部分一律标注 `below-target / 框架口径`，不伪造胜率。

## 1. 范围与未触碰目录

本次只改/新增以下文件：

| 路径 | 职责 |
| --- | --- |
| `scripts/v75-auto-loop.mjs` | 闭环编排：分批产局（CPU 线程池）→ 轨迹落盘 → JS 在线 AC + PPO → 并行评测 → 门禁 → 曲线/状态/弱项报告落盘 |
| `training/v75/loop/loop-worker.mjs` | worker_threads 持久化工作线程：产局轨迹记录、候选 vs 基线双向换边评测 |
| `training/v75/train/ppo_train.py` | actor-critic PPO：GAE、ratio clip、anchor KL（分布 KL）、value MSE、entropy、minibatch、train/val 按 episode 划分 |
| `training/v75/loop/` | `status.json`、`curve.json`、`weak-report.json`、轨迹 `trajectory/`、检查点 `checkpoints/`、历史备份 `backup-*` |
| `docs/v76-online-loop.md` | 本文档 |

**未触碰**（其他子智能体 / 后台任务在用）：`training/v75/scaling/`、`training/v75/eval/`、`training/v75/net/`、`training/v75/reanalysis-gpu/`、`assistant-desktop/`、`src/`。后台 14M 全量训练（GPU）与 fast pipeline（HsSim）本轮**未停止、未重启**；本闭环 PPO 默认走 CPU，不抢占显存。

## 2. 闭环阶段（每轮）

1. **分批产局**：固定 24 套小集（每职业前 2 套 + 弱项补足，确定性排序，每轮同一子集）；35% 对局按弱项配比抽牌组，其余轮转全量池。课程对手经 League/PFSP 抽样；`mcts / lookahead / uct-strong` 等重搜索对手在闭环内回退 `score` 启发式，避免单步搜索拖到 15 分钟级。
2. **轨迹落盘**：每条决策记录 `obsFeatures / legalMask / action / oldLogp / reward（终局=局结果）/ value / done`，按 episodeId 分组落 `trajectory/round-NNN.jsonl`。
3. **训练**：
   - JS 在线 actor-critic（对齐 v74 `trainStep`）：REINFORCE + 价值基线、KL 锚定上一代、熵正则、重要性比裁剪、梯度范数裁剪。
   - Python PPO（CPU）：见第 3 节。
4. **并行评测 + 子集轮换**：候选 vs `greedy / score / v65-anchor / prev-gen`，双向换边、隐藏信息、固定种子；牌组配对按轮次旋转（`roundRot`），评测任务经线程池并发，单局受引擎回合/步数上限约束，不会长时间卡死。
5. **门禁判定**：仅 `pass` 才把候选快照写入 `accepted/` 并更新 `acceptedRef`；`reject / hold / undecided` 一律保留上一代，如实记录。
6. **看板落盘**：`curve.json` 逐轮记录样本量、train/val 指标、各基线胜率 + Wilson + 配对 CI、门禁结论、弱项明细；`weak-report.json` 汇总弱项牌组 / 分职业胜率。

## 3. PPO / AC 真更新要素

`training/v75/train/ppo_train.py` 实现并落盘以下要素（非骨架兜底）：

- **GAE**：按 episode 边界回传，`gamma=0.99 / lambda=0.95`，价值自举到终局回报；优势在批内归一化。
- **ratio clip**：PPO clipped surrogate，`clip=0.2`，`min(surr1, surr2)`。
- **anchor KL**：锚定**冻结的本轮起始策略**（anchor 不参与反传），按合法动作分布算 `KL(π‖π_anchor)`，KL 惩罚系数 `kl_coef=0.05`。
- **value MSE**：值头回归 GAE 回报，`value_coef=0.5`。
- **entropy 奖励**：`ent_coef=0.01`，鼓励探索。
- **minibatch**：训练集按 `batch-size=256` 洗牌分小批，多 epoch 更新（本轮 3 epoch）。
- **train/val 划分**：按 episode 切分（防同一局决策跨集合泄漏），`val-ratio=0.2`；输出 val policy CE / Top-1 / value MSE。
- **监控指标**：`approx_kl`（对采集行为策略的近似 KL）、`anchor_kl`、`clipfrac`、entropy、policy/value loss、mean_return、mean_value。
- **设备**：`auto / cpu` 一律走 CPU（后台另有 14M GPU 训练，不抢显存）；仅显式 `--device cuda` 才用 GPU。

> 已知口径限制：Python PPO 网络与部署 JS 模型架构不同，权重无法直接互载；anchor 锚定的是本轮起始 Python 网络，而非上一代 JS 快照。`oldLogp` 来自 JS 行为策略，因此 `approx_kl / clipfrac` 偏高属**双轨架构固有现象**，已在指标中如实保留，不作为策略已学会的证据。

## 4. 门禁规则

门禁主判定基线为 `score`（1-ply 盘面评分启发式）；`greedy / v65-anchor` 作参考，`prev-gen` 作改进对照。样本量 `n = 牌组数 × 每牌组局数 × 2（换边）`，本轮 24 × 5 × 2 = **240 局 / 基线**，达到门禁下限 `gate-min-games=240`。

| 判定 | 条件（同时满足才 pass） |
| --- | --- |
| `pass` | n ≥ 240 **且** Wilson 下界 ≥ 0.50 **且** 配对 Δ CI 下界 ≥ 0 **且** 点估胜率 ≥ 0.52 |
| `reject` | 点估胜率 < 0.50，或配对 Δ CI 上界 < 0 |
| `hold` | 未达 pass 下界但点估略占优（CI 跨阈值） |
| `undecided` | n < 门禁下限 |

- 通过后闭环只落候选快照到 `accepted/latest-rN.json`，**不直接改写** `expert-weights.js`；回灌仍需 CI / 人工二次确认。
- 未过门禁：`acceptedRef` 保持上一代（冷启动为 `null`），候选不回灌。

## 5. 本轮真实结果（round 1，1500 局）

> 复现命令见第 8 节；下列数字取自 `training/v75/loop/checkpoints/round-001/ppo-summary.json`、`curve.json`、`weak-report.json`。

### 5.1 样本量与吞吐

| 项 | 值 |
| --- | --- |
| 对局数（episodes） | 1500 |
| 决策数 | 27639 |
| 失败对局 | 0 |
| 本轮墙钟 | 127.2 s（4 workers，CPU） |
| train_n / val_n | 22334 / 5305 |
| feat_dim / action_dim | 20 / 57 |

### 5.2 PPO / AC 指标（final epoch 3，CPU）

| 指标 | 值 |
| --- | --- |
| train policy loss | 0.1198 |
| train value loss | 0.0267 |
| **val policy CE** | 2.7394 |
| **val Top-1** | 0.3248 |
| **val value MSE** | 0.0275 |
| approx KL | 1.2651 |
| anchor KL | 0.5459 |
| clipfrac | 0.9454 |
| entropy | 3.4829 |
| mean_return / mean_value | 0.2810 / 0.2910 |

逐 epoch val 曲线（CE ↓ / Top-1 ↑ / value MSE ↓）：

| epoch | val CE | val Top-1 | val value MSE | approx KL | anchor KL | clipfrac | entropy |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 3.6102 | 0.0526 | 0.0341 | 2.3510 | 0.0081 | 0.9979 | 4.0245 |
| 2 | 2.8549 | 0.3329 | 0.0292 | 1.6649 | 0.2043 | 0.9756 | 3.8194 |
| 3 | 2.7394 | 0.3248 | 0.0275 | 1.2651 | 0.5459 | 0.9454 | 3.4829 |

### 5.3 对固定基线胜率 / CI（候选模型，240 局 / 基线）

| 对手 | 局数 | 胜率 | Wilson 95% CI | 配对 bootstrap Δ（95% CI） | 符号检验 p |
| --- | --- | --- | --- | --- | --- |
| greedy | 240 | 26.25%（63/177） | [0.2109, 0.3216] | -0.4750 [-0.5833, -0.3500] | ≈0 |
| score（门禁主基线） | 240 | 28.96%（68/169/3） | [0.2301, 0.3434] | -0.4208 [-0.5375, -0.3000] | ≈0 |
| v65-anchor | 240 | 25.83% | [0.2071, 0.3172] | -0.5833 [-0.5833, -0.3750] | ≈0 |
| prev-gen（改进对照） | 240 | 51.25% | [0.4496, 0.5750] | -0.1000 [-0.1000, 0.1500] | 0.6985（不显著） |

### 5.4 门禁结论

| 项 | 值 |
| --- | --- |
| 门禁决策 | **reject**（score 基线点估 0.2896 < 0.50，配对 CI 上界 < 0） |
| acceptedRef | **null（未更新）**；候选未回灌 `expert-weights.js` |
| vs prev-gen | 51.25%，CI [-0.10, 0.15]，与上一代不可区分（冷启动同口径，符合预期） |

**诚实判读**：本轮为冷启动随机初始化网络，千局级产局 + 3 epoch PPO 后 val Top-1 0.3248、value MSE 0.0275，价值头已学到弱相关；但对 `score / greedy / v65-anchor` 胜率仍显著低于 50%，门禁 **reject**，不回灌。`approx_kl 1.27 / clipfrac 0.95` 偏高主要来自 JS 行为策略与 Python 网络的双轨架构差（见第 3 节限制），不代表策略已学会。

### 5.5 弱项牌组 / 分职业（本轮产局口径）

弱项点名牌组（产局样本）：

| 牌组 | 职业 | 体系 | 局数 | 胜率 |
| --- | --- | --- | --- | --- |
| ladder_wild_quest-warlock | warlock | quest 任务术 | 138 | 0.08 |
| ext_npc_npc-warrior-egg | warrior | combo 蛋体系 | 106 | 0.40 |
| ladder_wild_quest-druid | druid | quest 任务德 | 143 | 0.45 |
| solo_7 | mage | solo 中速 | 78 | 0.26 |
| hist_053 | priest | 历史归档 | 76 | 0.33 |
| starter_demonhunter | demonhunter | 起始线 | 96 | 0.32 |

分职业胜率（产局）：warlock 0.06（213）、hunter 0.03（77）、rogue 0.05（83）、shaman 0.06（86）偏弱；druid 0.33（207）、warrior 0.29（190）、demonhunter 0.28（161）相对靠前。完整分牌组明细见 `weak-report.json` 的 `evalByBaseline` / `weakDecks`。

## 6. 评测并行化与防卡死

- **并发**：产局与评测共用 `WORKERS`（默认 4，上限 4）持久化 worker；分波出让事件循环，波间检查 `--duration-sec` 上限。
- **子集轮换**：每轮牌组配对按 `roundRot = round % 24` 旋转，避免固定配对偏差；评测种子按基线/牌组/局数确定性生成，可复现。
- **禁用重搜索**：闭环产局/评测不调用 `mcts / lookahead / uct-strong`；这些强搜索基线仅在里程碑由 `v75-eval.mjs` 跑。
- **超时保护**：单局受引擎 `turn ≤ 44 / steps < 620 / outer < 95` 上限约束；PPO 子进程 900s 看门狗；线程池任务异常回退平局记录，不中断整轮。

## 7. 已跑通 vs 框架未跑完

**已真实跑通**：

- 千局级单轮产局（1500 局 / 27639 决策 / 0 失败），4 worker CPU 并发，分波 + 截止时间约束。
- PPO 真更新链路：GAE、ratio clip、anchor 分布 KL、value MSE、entropy、minibatch、train/val 按 episode 划分；检查点 `.pt`、`metrics.jsonl`、`summary.json` 落盘。
- 固定小集并行评测：greedy/score/v65-anchor/prev-gen 双向换边，Wilson + 配对 bootstrap + 符号检验，分牌组明细落盘。
- 门禁闭环：未过门禁 `acceptedRef` 保持 null，候选不回灌；逐轮曲线与弱项报告落盘。
- 单测 `scripts/v75-eval-test.mjs --with-ppo`：**42 PASS / 0 FAIL**。

**框架口径 / 未跑完（如实标注）**：

- 每对手 ≥1500 局、1000w 局级强化训练：未达到；当前为千局级单轮真实对局 + 小批量 PPO。
- 多轮连续学习曲线：本轮仅 round 1；门禁未 pass 前候选不回灌，后续轮次需在更大样本 / 更长训练下复测。
- HsSim（SoloStone）原生隐藏信息基线全量：仅留接口，未跑全量。
- 新权重回灌 `expert-weights.js`：未执行；门禁连续达标后仍需 CI / 人工二次确认。

## 8. 复现命令

```powershell
# 单测（含 PPO 冒烟）
node scripts/v75-eval-test.mjs --with-ppo

# 闭环正式轮（默认 1500 局/轮，4 workers，3 epoch，5 局/牌组，门禁 240 局，CPU）
node scripts/v75-auto-loop.mjs --rounds 1 --games-per-round 1500 --workers 4 `
  --train-epochs 3 --eval-games-per-deck 5 --gate-min-games 240 --device cpu

# 可调参数
#   --games-per-round 1000..3000   每轮产局数（时间允许再扩万局级）
#   --workers 4                    并发 worker（上限 4，避免与后台训练抢 CPU）
#   --train-epochs 3               PPO epoch 数
#   --eval-games-per-deck 5        每牌组双向局数（24 套 → 240 局/基线）
#   --gate-min-games 240           门禁样本下限
#   --duration-sec 2400            本轮墙钟上限
#   --no-resume                    忽略历史 status 从头开始

# 独立固定集评测 / 门禁（里程碑全量，不经闭环）
node scripts/v75-eval.mjs --opponents greedy,score --games-per-deck 8
node scripts/v75-eval.mjs --gate --gate-ours <candidate.json> --gate-prev <prev.json> --games-per-deck 8
```

## 9. 产物索引

- 状态：`training/v75/loop/status.json`
- 学习曲线：`training/v75/loop/curve.json`（schema `v76-loop-curve/1`）
- 弱项报告：`training/v75/loop/weak-report.json`
- 轨迹：`training/v75/loop/trajectory/round-001.jsonl`
- 检查点：`training/v75/loop/checkpoints/round-001/`（`candidate.json`、`ppo-checkpoint.pt`、`ppo-metrics.jsonl`、`ppo-summary.json`）
- 历史备份：`training/v75/loop/backup-v75-round001/`、`backup-v76-smoke/`、`backup-v76-ramp200/`
