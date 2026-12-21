# V77 v7.8 闭环重建与再测 L1（v78-v77-retrain）

- 日期：2026-12-21
- 范围：补全武器 `wAtk/wDur` 宽度缺口与 `ACTIVATE_LOCATION` 动作词表缺口；用修复后编码重建全量分片到 `data-v3`（不覆盖 `data-v2`）；在 V77 11.1M 表征上 BC 续训；同口径复测 L1 1104 局。
- 约束遵守：未停止 100M / fast / PPO / HP RL / HsSim / monitor / `server.py:8765` 等受保护进程；未 bump 版本号、未 build、未 push；未改 `training/v75/net`、`expert-weights.js`、`v74-fast-pipeline`。

## 1. 编码 / 模型 / 侧车 / JS 一致性改造

### 1.1 武器宽度缺口（global 16 → 20）

- `training/v77/encoding.py`
  - `GLOBAL_FEATS` 由 16 扩到 20，槽位 16–19 为 `self_wAtk / self_wDur / foe_wAtk / foe_wDur`；`G = len(GLOBAL_FEATS) = 20`。
  - 新增 `_weapon(side)`：同时兼容 raw `weapon={atk, durability}` 与桥接标量 `wAtk/wDur`，缺省归 0。
- `training/v77/model_v77.py`
  - 导入 `G`；`state_cls = nn.Linear(G + 2*32, dim)`（原先硬编码 16），与编码宽度对齐。
- `training/v77/dataset.py`：`synthetic_batch` 的 global 形状改为 `(B, G)`。
- 侧车 `training/v77/l1_sidecar.py`：`build_item` 构造 row 走 `encode_row`，桥接已传 `wAtk/wDur`；训练侧与推理侧编码一致。

### 1.2 `ACTIVATE_LOCATION` 未入动作词表

- `encoding.py`：本地 `ACTION_TYPES` 在 v75 只读词表 9 类后追加 `ACTIVATE_LOCATION`（索引 9）；`load_vocab()` 用本地列表覆盖返回的 `actionTypes`，**不写回** `training/v75/net/vocab.json`。
- `model_v77.py`：`type_emb = nn.Embedding(len(vocab["actionTypes"]) + 2, act_dim)` 按词表长度自动增行，无需手工改维度。
- JS 侧 `scripts/v77-l1-eval.mjs`：引擎 `location` 动作类型由 `CHOOSE` 改为 `ACTIVATE_LOCATION`；`node --check` 通过。

### 1.3 旧 checkpoint 兼容加载

- `model_v77.py` 新增 `load_compatible(model, state_dict)`：形状一致的张量复制；加宽 / 增行层（形状不符）跳过并保留随机初始化；返回 `loaded / skipped / missing` 清单供训练日志核对。
- 本次热启动实测（`--init-ckpt weights-v77-full-best.pt`）：**loaded 112，skipped 2，missing 2**。
  - skipped：`state_cls.weight(shape)`（旧 `(288,80)` → 新 `(288,84)`）、`type_emb.weight(shape)`（旧 `(11,64)` → 新 `(12,64)`）。
  - 被跳过的加宽层随机初始化；其余 112 张量沿用旧权重。
- 新模型参数量 **11,116,836**（旧 11,115,620）。
- 兼容策略结论：宽度 / 词表变化属于结构扩容，旧 checkpoint 不能整包直载；`load_compatible` 热启动可复用未变部分，加宽层需在新数据上重训收敛。本轮即按此策略执行。

### 1.4 单测

- `training/v77/tests/test_v77.py` 新增 v78 宽度 / 地标用例；**52 项检查全部通过**（系统 CPU Python 3.12 直跑）。

## 2. data-v3 全量分片重建

旧 `data-v2` 为补丁前编码（self OTHER 53.93% / foe OTHER 52.64%），不可复用；新分片写入独立目录 `training/v77/data-v3/`，旧 `data-v2` 原样保留未覆盖。

### 2.1 规模（与 data-v2 对齐）

| 项 | data-v2（旧，保留） | data-v3（新） |
|---|---|---|
| 分片数 | 234 | 234 |
| 决策行数 | 10,227,843 | 10,227,843 |
| 局数 | 175,500 | 175,500 |
| global 宽度 | 16 | 20 |

### 2.2 全量审计（`data-v3/audit.json`）

- `globalWidth = 20`；self OTHER **0.0%**、foe OTHER **0.0%**；OOV 令牌 **0**（OOV 0.0%）。
- 武器在场行 **1,444,467**，占 **14.1229%**。
- 被选动作类型分布（仅索引 0–5 有样本）：

| 索引 | 类型 | 行数 |
|---|---|---|
| 0 | END_TURN | 2,770,624 |
| 1 | HERO_POWER | 512,894 |
| 2 | MINION_ATTACK | 2,647,422 |
| 3 | HERO_ATTACK | 412,046 |
| 4 | PLAY_CARD | 3,533,857 |
| 5 | CHOOSE | 351,000 |

- 已知局限：raw 源数据无 location / trade / old-god 动作，索引 6–9 **零样本**；`ACTIVATE_LOCATION` 嵌入行在本轮 BC 中无监督信号，属未训练槽位。

### 2.3 构建过程修复（`build_data_v2.py`）

- 修掉 `_flush` 临时文件名与 `np.savez_compressed` 自动追加 `.npz` 后缀不一致导致的分片落盘失败（临时名改为 `shard-*.npz.tmp.npz`）。
- 构建脚本内联本地 `SHARD_KEYS` 常量，不再间接导入 `dataset`/`torch`，避免与在途进程竞争时模块导入拖到分钟级；worker 启动即编码。
- 编排：3 worker 并行、BelowNormal 优先级；`--out` 输出到 `data-v3`；`--merge` 生成 `manifest.json`。可续跑、分片独立。

## 3. BC 训练（data-v3，热启动旧 best）

### 3.1 配置

- 命令：`train_v77.py --data-dir training/v77/data-v3 --init-ckpt weights-v77-full-best.pt --epochs 2 --batch 512 --lr 2e-4 --wd 1e-4 --dropout 0.1 --tag v78-full --device cuda --val-shards 6 --patience 2 --grad-clip 1.0`
- val 按 `gameId` CRC32 整局 holdout；val 分片 `[0, 47, 93, 140, 186, 233]`，val n = 55,458。
- best 分数 = `CE + 0.5·vLL`。

### 3.2 验证曲线（`result-v78-full.json`）

| epoch | CE | Top1 | vLL | typeCE | typeTop1 | deckAcc | bagBCE | 耗时 | 吞吐 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 0.3440 | 0.9854 | 0.4448 | 0.0127 | 0.9958 | 1.0 | 0.0020 | 3333.6s | 2439 smp/s |
| **2（best）** | **0.3280** | **0.9916** | **0.4181** | **0.0052** | **0.9980** | **1.0** | **0.0018** | 2696.5s | 3015 smp/s |

- 总训练 6069s；best epoch = 2，score 0.53705。
- 对照旧 ep3 best（补丁前编码）：CE .3305 / Top1 .9909 / vLL .4123 / typeCE .0063 / typeTop1 .9979 / deckAcc 1.0 / bagBCE .0018。
  - 新模型 CE、Top1、typeCE、typeTop1 略优；vLL 略高（0.4181 vs 0.4123）；deckAcc / bagBCE 持平。
  - 注意：新旧对照混合了「编码重建 + 加宽层重训 + 额外 epoch」效应，非同权重单变量。

### 3.3 产物权重

- `training/v77/weights-v78-full-best.pt`（53,451,819 B，ep2 best，L1 评测用此）
- `training/v77/weights-v78-full.pt`（142,480,559 B，latest，含优化器状态）
- `training/v77/result-v78-full.json`（训练指标定稿）

## 4. RL 阶段评估：不做假 RL

任务要求 BC 之后尝试「对局结果回报 RL 微调」，前提是使用真实可用的 V77Net 回报数据。本轮对现有可复用轨迹做了核查，结论是**当前不构成可用的真 RL 信号，本轮不生成伪造 RL**。

### 4.1 现有轨迹核查

| 来源 | 规模 / 字段 | 为何不能直接用于 V77Net RL |
|---|---|---|
| `training/v78-ppo/trajectories.jsonl` | 8,338 决策行；字段 `gameId, opponent, side, turn, ourClass, oppClass, obs, actions, actionIndex, value, bridgeError, outcome, done`；`outcome` 为二元 0/1（0: 3963，1: 4375）；对手 `greedy / score / uct-strong` | off-policy 专家 / 贪心决策，不是当前策略 rollout；无逐局 return / GAE、无新策略 old-logp 比率；相对 10.2M 表征样本量小，只能作附加监督或 DAgger 参考，不能冒充策略梯度 / PPO 回报。 |
| `training/v77/loop/trajectory/round-001..012.jsonl` | PPO 风格字段 `episodeId, obsFeatures, actionFeatures, legalMask, action, oldLogp, reward, value, done` | 遗留特征空间（`obsFeatures/actionFeatures` 向量），与 V77Net 的卡牌 ID / 集合编码不兼容；`loop/status.json` 显示 `running=false`（round 12，gate reject 31.87%），未在持续产出新轨迹。 |

### 4.2 真 RL 所需的阻塞项（延后，不在本轮伪造）

1. 需当前策略在 HsSim / 引擎内自对弈 rollout，逐局记录 return / 优势，并用新策略重算 old-logp 比率；现有轨迹均不满足。
2. 遗留 loop 特征空间需先桥接 / 重编码到 V77Net 输入，否则 `oldLogp/reward/value` 无法对齐。
3. 在不停止 100M / HsSim 的前提下，本轮未新增在线 rollout；RL / PPO 第二阶段待 rollout 管线就绪后再启动。

## 5. L1 复测（同口径 1104 局，独立 tag）

### 5.1 口径

- 编排：`scripts/v77-l1-eval.mjs`；权重 `weights-v78-full-best.pt`；tag `v78-full`（**未覆盖** `result-v77-full-best.json` / `result-v77-patch-full.json`）。
- 69 套 × 8 局 / 套 × 双向换边 = **1104 有效局**；对手 `v65-anchor`（`expert.quickPolicyAction` 启发式）；隐藏信息协议，侧车仅推理不训练。
- 评测命令：`node scripts/v77-l1-eval.mjs --weights training/v77/weights-v78-full-best.pt --tag v78-full --decks 69 --games-per-deck 8 --workers 2 --device cuda --vram-frac 0.12`

### 5.2 结果（`l1/result-v78-full.json`）

| 指标 | 数值 |
|---|---|
| 有效局 / 胜 / 负 / 平 / 失败 | 1104 / 418 / 686 / 0 / **0** |
| 胜率 | **37.86%** |
| Wilson 95% | [0.3505, 0.4076]（n=1104, wins=418） |
| 配对 bootstrap 95%（mean Δ） | **−0.2428** [−0.2989, −0.1866]（B=2000） |
| 符号检验 | pos 418 / neg 686 / tie 0，p_two_sided ≈ 0 |
| 先后手拆分 | 先手 239/552 = **43.30%**；后手 179/552 = **32.43%** |
| 决策数 / 均决策耗时 / 最大耗时 | 70,007 决策 / 28.12 ms / 16,246 ms |
| 墙钟 / 并发 | 479.6 s / 2 |
| 门禁 | **reject**（胜率 37.86% < 0.50；目标 0.55，Wilson 下界 > 0.50） |

### 5.3 与历史基线对照

| 批次 | 权重 | 有效局 | 胜-负 | 胜率 | Wilson 95% | 配对 Δ [CI] |
|---|---|---|---|---|---|---|
| `result-v77-full-best` | 旧 ep2 best | 1104 | 405-699 | 36.68% | [0.3389, 0.3957] | −0.2663 [−0.3225, −0.2083] |
| `result-v77-patch-full` | 旧 ep3 best（新桥接） | 1104 | 418-686 | 37.86% | [0.3505, 0.4076] | −0.2428 [−0.2989, −0.1866] |
| **`result-v78-full`** | **新 v78 ep2 best** | 1104 | **418-686** | **37.86%** | [0.3505, 0.4076] | **−0.2428 [−0.2989, −0.1866]** |

- 本轮为全新对局：33/69 套牌的逐套胜负与 `patch-full` 不同（决策数 70,007 vs 69,604、墙钟 479.6s vs 713s、先后手 239/179 vs 237/181 均不同）；总胜负 418/686 与 patch-full 相同属巧合。Wilson / 配对 CI 由相同的 418/686 数值算出，故与 patch-full 数值一致。
- 分职业（新 vs 旧 patch-full，胜率）：

| 职业 | n | 新 score / 胜率 | 旧 score / 胜率 |
|---|---|---|---|
| druid | 96 | 12 / 12.50% | 13 / 13.54% |
| warlock | 96 | 16 / 16.67% | 17 / 17.71% |
| warrior | 112 | 58 / 51.79% | 61 / 54.46% |
| priest | 112 | 81 / 72.32% | 80 / 71.43% |
| mage | 112 | 29 / 25.89% | 30 / 26.79% |
| demonhunter | 96 | 34 / 35.42% | 39 / 40.63% |
| hunter | 96 | 49 / 51.04% | 48 / 50.00% |
| paladin | 96 | 49 / 51.04% | 43 / 44.79% |
| rogue | 96 | 39 / 40.63% | 38 / 39.58% |
| shaman | 96 | 21 / 21.88% | 21 / 21.88% |
| deathknight | 96 | 30 / 31.25% | 28 / 29.17% |

- 结论：在 v65-anchor 启发式对手上，新 v78 权重与旧 ep3 best 总体持平（37.86%），门禁仍 **reject**；后手劣势明显（32.43%），德鲁伊 / 术士 / 萨满 / 法师仍是低分职业。单套 n=16 方差大，部分职业内出现大幅胜负翻转（如牧师两套、盗贼两套对调），不宜据单套下结论。

## 6. 已知局限（随结论标注）

1. `ACTIVATE_LOCATION` 嵌入行在 raw BC 数据中零样本；新模型 `state_cls.weight` / `type_emb.weight` 由旧 checkpoint 跳过、随机初始化，仅经 2 epoch 新数据收敛。
2. 现有轨迹不足以支撑真 RL：`trajectories.jsonl` 8,338 行为 off-policy 二元 outcome；loop 轨迹为遗留特征空间且 `running=false`。本轮未做策略梯度 / PPO 微调，未伪造回报。
3. L1 对手为锚点启发式，未调用 mcts / 强搜索；JS 引擎与 HsSim(SabberStone) 规则实现存在口径差，卡 ID / 特征尽量对齐，残余分布差需在后续真实炉石 / 强对手评测中复核。
4. 对手手牌仅张数；网络未见对手手牌内容（隐藏信息合规）。
5. 加宽层随机初始化 + 仅 2 epoch，val vLL 较旧 ep3 略高；value 头与隐藏信息推断能力仍需在线 rollout 与对外挑战继续打磨。

## 7. 产物路径

- 代码（本轮共享修改权）：
  - `training/v77/encoding.py`、`training/v77/model_v77.py`、`training/v77/dataset.py`、`training/v77/build_data_v2.py`、`training/v77/train_v77.py`、`scripts/v77-l1-eval.mjs`、`training/v77/tests/test_v77.py`
- 数据：`training/v77/data-v3/`（234 片 + `manifest.json` + `audit.json`）；旧 `training/v77/data-v2/` 保留未覆盖。
- 训练产物：`training/v77/weights-v78-full-best.pt`、`weights-v78-full.pt`、`result-v78-full.json`
- L1 结果：`training/v77/l1/result-v78-full.json`；日志 `training/v77/l1/v78-full.log`
- 审计脚本：`training/v77/audit_data_v3.py`
- 本报告：`docs/v78-v77-retrain.md`
