# V77 L1「离线涨、实战跌」根因诊断（v7.7 / v7.8）

- 日期：2026-12-21
- 权重：`training/v77/weights-v77-full-best.pt`（ep3 best，11,115,620 参数）
- 范围：① 编码/推理一致性审计；② BC 分布漂移量化；③ 原生引擎对打可行性与判据
- 合规：未修改 `training/v75/scaling/`、fast pipeline、monitor、PPO、HP 训练文件；侧车只推理不训练；未 push；未改 README/版本号。

> 旧版 14M/v3 时代的对照报告保留在 `docs/v77-l1-root-cause.md`（对应 `training/v77/l1-root/result-native-14m-full-best.json`）；本文是 V77Net 的独立结论，不复用其对局数字。

---

## 0. 结论（先给数字）

**训练 val（teacher-forced）**

| epoch | n | CE | Top-1 | typeCE | typeTop1 | vLL |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ep1 | 55,458 | 0.3618 | 0.9806 | 0.0174 | 0.9942 | 0.4750 |
| ep2 | 55,458 | 0.3401 | 0.9880 | 0.0104 | 0.9965 | 0.4474 |
| **ep3（best）** | 55,458 | **0.3305** | **0.9909** | **0.0063** | **0.9979** | **0.4123** |

**L1 头对头（JS 引擎，本批跑于 ep2 best 权重）**

- 1104 局：胜 405 / 负 699 / 平 0，**胜率 36.68%**，Wilson 95% **[0.3389, 0.3957]**；
- 配对 bootstrap Δ **−0.2663** **[−0.3225, −0.2083]**；符号检验 p≈0；门禁 **reject**；
- 先手 552 局 41.85%，后手 552 局 31.52%（后手更差）；
- 对照：14M v3 holdout 43.21%，本批低 **6.53pp**（非同局配对，见 §1.3）。

**根因排序（基于本轮可复查数字，不含推测）**

1. **桥接 / 引擎口径差 —— 已证实存在偏差。**
   部署侧（on-policy dump）出现 **7 个未登录词牌**，OOV **0.473%**；训练 holdout OOV **0.0%**。类别通道训练侧 **52.7%** 落到 `OTHER`（`ourClass` 为 archetype/None），部署侧传真实 `heroId`，训练/服务类别分布不一致。JS 桥未传 `secretsFired`（编码器默认 0）；`HERO_POWER/HERO_ATTACK` 的 `sourceId` 训练为缺省(PAD)、桥接填 `HERO` 令牌；武器 `wAtk/wDur` 编码器未接入。
2. **策略泛化差（on-policy 复合误差）—— 主因候选，但本轮未在原生引擎足量复现以分离。**
   teacher-forced val 高 Top-1 不等于自抉择分布下有效；on-policy 368 决策策略熵 **0.199**（低于 val **0.341**），模型在自身状态上更"自信"但无教师校验；on-policy 已打出长度 **8.29**（val **10.57**），牌面发展更弱。
3. **已排除：Python 训练 / 侧车编码转录错位。**
   同一权重 **30/30** argmax 一致，logits 最大差 **0.0**；训练侧词表 OOV 为 0。

---

## 1. 现场数据

### 1.1 训练 val

来源：`training/v77/result-v77-full.json`（trainer 每 epoch 自动写）。val 按 `crc32(gid)%5==0` 整局 holdout，valShards=[0,47,93,140,186,233]。best 分数 = CE + 0.5·vLL = **0.53665**（ep3）。

### 1.2 L1 头对头

来源：`training/v77/l1/result-v77-full-best.json`。对手 `v65-anchor`（`expert.quickPolicyAction`，启发式，非 MCTS/强搜索）；隐藏信息协议，对手手牌仅张数；双向换边。

| 指标 | 值 |
| ---: | ---: |
| 有效对局 | 1104（先手 552 / 后手 552） |
| 胜 / 负 / 平 / 失败 | 405 / 699 / 0 / 0 |
| 胜率 | 0.3668 |
| Wilson 95% | [0.3389, 0.3957] |
| 配对 Δ 95% | −0.2663 [−0.3225, −0.2083] |
| 先手胜率 | 0.4185 |
| 后手胜率 | 0.3152 |
| 决策数 / 平均决策耗时 | 34,148 / 146.84 ms（wall 2519.2 s） |

> 注：本批 L1 跑于 ep2 best（`best.pt` 当时为 ep2）；ep3 best 落盘后**未复跑 L1**。

### 1.3 与 14M v3 holdout 对照（口径限制，必须随结论标注）

来源：`training/v77/comparison-v75.json`。

| 模型 | 参数 | epoch | n | CE | Top-1 | typeCE | typeTop1 | vLL |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| V77Net v7.7 | 11,115,620 | 3 | 55,458 | 0.3305 | 0.9909 | 0.0063 | 0.9979 | 0.4123 |
| V75PlusNet 14M v3 best | 13,745,807 | 5 | 103,804 | 0.3874 | 0.9938 | 0.0399 | 0.9983 | 0.4349 |

- **非同局配对**：V77 val 用 `crc32(gid)%5==0`，V75 v3 val 用 `blake2b(gidh)%5==0`；哈希不同 → holdout 局集合不完全相同，聚合指标仅供量级参考，**不能当作同测试集显著胜负结论**。
- 两边均约 20% 整局 holdout；V75 v3 未记录 deckAcc/bagBCE（对应字段 null）。
- 表面看 V77 CE/typeCE 更低，但 Top-1 略低、vLL 略差。

---

## 2. ① 编码 / 推理一致性审计

### 2.1 方法

- 链路 A（训练编码）：原始 obs 记录 → `encoding.encode_row`（训练/数据集同一入口）。
- 链路 B（侧车重构）：原始 obs → 按 `l1_sidecar.build_item` 规则重构 row → `encode_row`。
- 同 best 权重、CPU 前向，逐条比较：数组级 max abs diff、policy logits max abs diff、argmax 一致率、教师 Top-1 命中率；统计词表未知 cid 率、集合长度、职业/动作类型分布、全局特征均值/方差。
- 脚本：`training/v77/audit_consistency.py`；产物：`training/v77/audit-consistency.json`。

### 2.2 数字（n=600 覆盖，前向 30 条）

| 项目 | 值 |
| ---: | ---: |
| 数组 max abs diff（最大 / 均值） | 478.0 / 3.903 |
| logits max abs diff（最大 / 均值） | **0.0 / 0.0** |
| argmax 一致率 | **30/30** |
| 链路 A 教师 Top-1 | 29/30 |

**数组 diff 定位**：逐键核对，差异仅来自
- 标签字段 `act_idx`（教师下标 vs 侧车 actionIndex=0）、`value`（胜负标签）——**不进入前向输入**；
- 合法动作 >64 时的截断重排：训练把选中动作前置到 slot 0，侧车保持原序；该重排依赖教师下标，属顺序口径差异，pointer 头以动作特征为主，影响有限。

除上述外，状态特征（场面/手牌/已打出/全局/动作类型与指针）两条链路**逐值一致**，故 logits 完全相同。

### 2.3 字段逐项核对

| 项 | 训练 raw | 侧车 / JS 桥 | 结论 |
| --- | --- | --- | --- |
| 特征维度 / 归一化 | global 16 维；集合 SB/FB/SH/SP/FP/ACT 容量 14/14/12/24/24/64 | 同一 `encode_row` 复用 | 一致 |
| 卡牌词表 | `training/v75/net/vocab.json`（只读复用），V=8405 | 同一词表 | 一致；训练侧 OOV 0% |
| 动作指针 | `act_idx` 指向教师动作 | `actionIndex=0`，回传 argmax | >64 动作顺序口径差异（见 2.2） |
| legal 规范化 | 类型大写；source/target 解析 | `actionToObs` 类型 `normType` 大写 | 基本一致 |
| 视角 / side / turn / heroClass | `playerSide`、`turn`、`obs.self.heroClass` | `side`、`turn`、`ourClass/oppClass` | 一致 |
| 对手可见信息 | 场面/已打出/张数/血量/护甲/法力 | 同口径，对手手牌/牌库身份不读取 | 一致（隐藏信息合规） |

### 2.4 发现的不一致（桥接 / 标签口径，非 Python 转录 bug）

1. **类别通道训练/服务分布不一致**：训练侧 `self_class` 52.7% 落 `OTHER`（316/600；`ourClass` 为 `mage-frost`、`paladin-control`、None 等 archetype）；部署侧 JS 传真实 `heroId`（druid/mage/...），经大写映射到真实职业索引。训练阶段该通道大量为 OTHER，服务阶段却是真实类别，存在标签口径错位。
2. **部署侧出现未登录词牌**（on-policy dump，OOV 0.473%）：

   | cid | 次数 |
   | ---: | ---: |
   | DYN_MIRROR_IMAGE | 54 |
   | COIN | 24 |
   | DYN_衍生物 | 7 |
   | CS2_101T | 6 |
   | TSC_937T3 | 6 |
   | TSC_937T | 4 |
   | DYN_鳄鱼 | 2 |

   训练 holdout 同口径 OOV 为 0%。`DYN_*` 为 JS 引擎动态生成/衍生物名，`*T/*T3` 为衍生物 token；`COIN` 特殊令牌在 `idToIdx` 中未单列。
3. **`secretsFired` 未桥接**：JS `buildObs` 不传 `secretsFired`，编码器按缺省 0；训练 raw 携带该字段。
4. **英雄技能/英雄攻击 sourceId**：训练 raw 中 `HERO_POWER` 等动作常缺 `sourceId`（→ PAD=0）；桥接填 `HERO` 令牌（idx=2），动作源指针编码不同。
5. **武器属性未编码**：编码器忽略 `wAtk/wDur`（桥接也未传），武器场面价值在输入中缺失。

### 2.5 本轮改动与未改动

- 新增（additive，不动策略路径）：`scripts/v77-l1-eval.mjs` 增加 `--dump-obs`，把每个网络决策的公开观测落盘 jsonl，供分布漂移分析。
- **未改**：encoder、model、训练脚本；未发现需要修复的 Python 转录 bug。

---

## 3. ② BC 分布漂移量化

### 3.1 teacher-forced holdout val（`bc-shift-val.json`，n=1800）

从 6 个 val 分片按回合桶抽样；回合由 `global[14]·30` 复原；熵为 masked 策略熵。

| 桶 | n | CE | Top-1 | 熵 | OOV% | 手牌均长 | 场面均长 | 已打出均长 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| turn 1–10 | 972 | 0.3596 | 0.9949 | 0.3614 | 0.0 | 4.686 | 1.968 | 4.980 |
| turn 11–20 | 785 | 0.3318 | 0.9822 | 0.3179 | 0.0 | 4.436 | 4.311 | 16.262 |
| turn 21+ | 43 | 0.2852 | 1.0000 | 0.3077 | 0.0 | 1.860 | 3.512 | 33.047 |
| **总体** | **1800** | **0.3457** | **0.9894** | **0.3412** | **0.0** | **4.509** | **3.027** | **10.571** |

### 3.2 on-policy rollout（`bc-shift-onpolicy.json`，n=368，12 局 JS 引擎）

模型在 JS 引擎自抉择产生的状态；**无教师标签，不计算 CE/Top-1**。

| 桶 | n | 熵 | OOV% | 手牌均长 | 场面均长 | 已打出均长 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| turn 1–10 | 224 | 0.2062 | 0.709 | 3.929 | 3.156 | 5.513 |
| turn 11–20 | 126 | 0.1860 | 0.284 | 4.595 | 3.103 | 11.849 |
| turn 21+ | 18 | 0.2021 | 0.0 | 3.722 | 2.056 | 18.000 |
| **总体** | **368** | **0.1991** | **0.473** | **4.147** | **3.084** | **8.293** |

### 3.3 对比与回合累积

| 量 | val（teacher-forced） | on-policy | 解读 |
| ---: | ---: | ---: | ---: |
| 策略熵 | 0.3412 | 0.1991 | on-policy 更"自信"，但无教师校验，可能是过度自信 |
| OOV% | 0.0 | 0.473 | 桥接出现训练未见的动态/衍生物 token |
| 手牌均长 | 4.509 | 4.147 | 接近 |
| 场面均长 | 3.027 | 3.084 | 接近 |
| 已打出均长 | 10.571 | 8.293 | on-policy 牌面发展更弱 |

- **回合累积**：on-policy 熵在各桶 0.186–0.206，未见随回合单调恶化；OOV 随回合下降（0.709 → 0.284 → 0）。晚期样本 n=18，不足以下结论。
- **局限**：on-policy 无教师标签，未算 CE/Top-1；dump 仅 12 局 / 368 决策，样本偏小；特征漂移以 global 16 维 + 集合长度刻画，未做逐卡嵌入距离。

---

## 4. ③ 原生引擎对打（分离桥接口径差 vs 策略泛化差）

### 4.1 目标与判据设计

同一份 V77 best 权重 vs v6.5 锚点，复用 L1 的 69 套 / 8 局 / 双向 / 同种子；在与训练数据同源的 SoloStone 原生引擎（`third_party/SoloStone/sim/HsSim`，`.tmp/hssim-v74/HsSim.exe`）对局，以分离「引擎规则/状态口径差」与「策略泛化差」。

- **若原生引擎 V77 vs 锚点 ≥ 0.55 且 Wilson 下界 > 0.50，而 JS L1 偏低** → 桥接 / 引擎口径差为主。
- **若原生引擎同样 < 0.50** → 策略泛化差为主，需 on-policy / RL 修正。

### 4.2 本轮执行状态：桥接已验证，足量批次**未跑（受并发资源约束）**

**已完成（4 局自测，`result-native-v77-smoke.json`）**

| 指标 | 值 |
| ---: | ---: |
| 对局 / 模型决策 | 4 局 / 116 条模型决策（总 243） |
| 胜 / 负 | 0 / 4（n=4，Wilson 上界 0.4899，不可读） |
| 决策错误 | 0 |
| 类型一致率（模型 vs 复刻贪心） | 115/116 = **99.14%** |
| 平均 / 最大决策耗时 | 994.7 ms / 5506 ms（CPU 侧车） |

- 原生桥接链路可用：V77 侧车经 HsSim oracle stdio 逐决策前向，无失败、无非法动作。
- 驱动脚本：`training/v77/l1-root/native_eval_v77.py`（复用既有 `native_eval.py` 协议，仅把侧车换成 `training/v77/l1_sidecar.py`、默认权重/产物改为 V77、批次文件加 `v77-` 前缀，不覆盖 14m 原生记录）。

**未跑足量批次的原因**

- 本机 CPU 已 100% 占用，存在 **5 个在途 `HsSim.exe`**（受保护的 HP / Reanalysis / 教师并发任务）；GPU 优先让给 10M Reanalysis。此时再拉起 60–600 局原生批次会过度订阅 CPU、扰动在途任务，本轮**未启动**。
- 原生宿主 `.tmp/hp-v77-host`（.NET）对手侧硬编码 HP 桥接；但本次走的是独立的 `HsSim.exe` oracle 协议，不依赖该 .NET 宿主，也未改动其 C# 源码。

### 4.3 现有原生记录（口径不同，仅环境参照）

既有 14M v3 原生批次（`result-native-14m-full-best.json`）：600 局对复刻贪心 **51.42%**，Wilson [0.4734, 0.5531]，类型一致率 95.65%，Brier 0.1661；早期 51.25% / 中期 52.51% / 后期 56.09%。其对手是复刻贪心、检查点是 14M v3，**与 V77 对 v6.5 锚点不可直接相减**；且 greedy-vs-greedy 控制批当时未产出。

### 4.4 解阻与复跑步骤（空闲后执行）

1. 确认在途 HP/Reanalysis/教师进程退出、CPU/GPU 空闲。
2. 运行：
   ```powershell
   & "C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe" `
     training/v77/l1-root/native_eval_v77.py --games 600 --chunk 200 `
     --control-games 200 --device cuda --vram-frac 0.15
   ```
   （侧车也可 `--device cpu`；`--out` 默认 `result-native-v77-full-best.json`。）
3. 与 JS L1 同口径计算胜率 / Wilson / 配对 Δ，按 §4.1 判据下结论；补 greedy-vs-greedy 控制批验证桥接公平性。

---

## 5. 可复现命令与产物路径

| 产物 | 路径 | 生成命令 |
| --- | --- | --- |
| 一致性审计结果 | `training/v77/audit-consistency.json` | `python training/v77/audit_consistency.py` |
| val 分布漂移 | `training/v77/bc-shift-val.json` | `python training/v77/bc_shift.py` |
| on-policy 分布漂移 | `training/v77/bc-shift-onpolicy.json` | `python training/v77/bc_shift_onpolicy.py` |
| on-policy 观测 dump | `training/v77/l1/onpolicy-dump.jsonl` | `node scripts/v77-l1-eval.mjs --dump-obs <path> --decks 6 --games-per-deck 1 --device cpu` |
| 原生 V77 自测 | `training/v77/l1-root/result-native-v77-smoke.json` | `python training/v77/l1-root/native_eval_v77.py --games 4 --control-games 0 --device cpu` |
| 原生 V77 足量结果（待落盘） | `training/v77/l1-root/result-native-v77-full-best.json` | 见 §4.4 |
| L1 全量结果 | `training/v77/l1/result-v77-full-best.json` | `node scripts/v77-l1-eval.mjs` |
| 对照结果 | `training/v77/comparison-v75.json` | `python training/v77/compare_v75.py` |
| 训练 val 曲线 | `training/v77/result-v77-full.json` | trainer 自动写 |

> 复跑环境：系统 CPU torch（`Python312\python.exe`，2.15.0+cpu）用于审计/分布分析；CUDA venv `.tmp/torch-cuda-venv`（2.10.0+cu128）用于训练。审计/漂移脚本 `torch.set_num_threads(2)`，不抢占 GPU。

---

## 6. 未做项与建议

1. **扩大 on-policy 样本**：dump 扩展到全量 1104 局；补 teacher-replay 标签代理，使 on-policy 可算 CE/Top-1，而非仅熵与特征分布。
2. **解阻原生足量批次**：完成 §4.4 后复跑 V77 vs 锚点（含 greedy-vs-greedy 控制批），给出桥接差 / 策略差的定量分离结论。
3. **类别通道对齐**：训练 `ourClass` 改取 `obs.self.heroClass`，或在数据层把 archetype 归一到 13 职业；消除训练/服务类别分布错位。
4. **补齐桥接缺失通道**：`secretsFired` 接入；评估武器 `wAtk/wDur` 是否进入编码器；核对 `DYN_*` / 衍生物 token 的词表覆盖或别名映射。
5. **既有未做项（延续）**：bag 多标签 AP、职业后验校准；牌库/发现候选卡/相邻站位以集合掩码 + 位置嵌入近似；同局配对双特征管线尚未实现。

---

## 7. v7.8 P1 桥接偏差修复闭环（2026-12-21）

### 7.1 范围与合规

针对 §2.4 已证实的 5 项桥接/标签偏差做修复与可复查闭环；未改动 `training/v75/scaling/`、fast pipeline、monitor、PPO、HP 训练文件；侧车只推理不训练；未 push；未改 README/版本号。GPU 仅 ~1.3GB 占用，审计/回放跑 CPU（2 线程），smoke 用 CUDA 小批次。

### 7.2 修复项与 before/after 数字

回放脚本：`training/v77/bridge_replay.py`；产物：`training/v77/bridge-replay.json`（旧映射为补丁前行为 inline 复刻，新映射走 `encoding.py`）。

| 偏差 | 修复 | 训练 raw（n=1200） | 部署回放（n=368） |
| --- | --- | --- | --- |
| ① 类别通道：`ourClass`/archetype/None → 52.7% OTHER，部署传真实 heroId | 编码器优先取 `obs.self.heroClass` / `obs.opponent.heroClass`，回退 game 字段；`_class_idx` 归一 archetype 后缀（`paladin-control`→PALADIN）与小写 heroId；侧车把 `ourClass/oppClass` 注入 `heroClass` | OLD self OTHER **49.42%** / foe **48.00%** → NEW **0.0% / 0.0%**；OOV 0.0% 两侧一致 | OLD/NEW OTHER 均 0.0%（serve 侧 heroId 原本即可映射） |
| ② 部署 OOV 令牌（HERO / CS2_101T / TSC_937T3 / TSC_937 / COIN） | `_lookup`：大小写不敏感（lower 表）、衍生物后缀 `t\d*` 回退基础卡、`COIN/coin`→idx 3、`HERO/HERO_*`→idx 2 | OOV **0.0%**（两侧） | OLD 令牌级 OOV **11.49%**（HERO 1018、dyn_Mirror_Image 54、dyn_衍生物 7、CS2_101T 6、TSC_937T3 6、TSC_937T 4、dyn_鳄鱼 2）→ NEW **0.66%**，残留仅 `DYN_*` 动态名 63 token |
| ③ `secretsFired` 未桥接 | 编码器本就读 `me.secretsFired`；JS `buildObs` 补 `secretsFired`（引擎无该字段→0，与训练 raw 全 0 一致） | 训练 raw `secretsFired` 100% 为 0；回放 idx8=0.0 | 同口径 0 |
| ④ 英雄技能/英雄攻击 sourceId：训练缺省(PAD=0/SIDE_NONE)，桥接填 HERO 令牌 | JS `actionToObs` 把 `heroPower`/英雄 `attack` 的 `sourceId` 置 null（类型头 HERO_POWER/HERO_ATTACK 已区分英雄来源）；编码器缺省→PAD/None 侧别 | 训练 HERO_POWER/HERO_ATTACK 源缺省 2651 条/1200，无 HERO 令牌 | 旧桥接 HERO 源 1018 条；新链路 null |
| ⑤ 武器 `wAtk/wDur` 未编码 | **模型宽度遗留缺口，本轮未扩模**：global 16 维、board feat 10 维均被 `model_v77` 层宽固定，无 spare 槽位；train/serve 当前一致地不编码武器（侧车/编码器忽略 wAtk/wDur，JS 仍传但不读取） | raw 武器在场 14.1%（1,444,467 / 10.23M 行），价值信息未入模型 | 同左 |

### 7.3 单测 / 回放验证

- 单测：`training/v77/tests/test_v77.py` 新增 `test_class_and_token_norm`（archetype 归一、小写 heroId、COIN/HERO 令牌、大小写不敏感衍生物、后缀回退、未知动态名 OOV）；全套 **47 项检查通过**（`python training/v77/tests/test_v77.py`）。
- 侧车冒烟：`weights-v77-full-best.pt`（11,115,620 参数）CPU/CUDA 前向无错误；dump 首条 self_class=6(DRUID) / foe_class=10(DEMONHUNTER)，与 ourClass `druid` / oppClass `demonhunter` 一致。
- L1 小批次（`result-v77-patch-smoke.json`）：4 套牌 × 双向 = **8 局**，胜 4 / 负 4，胜率 **50.00%**，Wilson **[0.2152, 0.7848]**，门禁 hold；489 决策，平均 204.8ms，wall 26.1s。**n=8 仅作链路回归，不可与 1104 局全量 36.68% 直接比较**；子集与全量牌组集合不同。

### 7.4 遗留与下一步

1. **data-v2 分片仍是补丁前编码**：旧编码样本 875,266 行 self OTHER **53.93%** / foe **52.64%**；编码器已修，但需在 CPU 空闲后重建分片（`build_data_v2.py`），再做有意义的续训/微调，类别嵌入才会吃到真实职业分布。
2. **武器通道**：要把 `wAtk/wDur` 入模需扩模型宽度（global +2 或 board feat +2）并全量重训；本轮按「两端一致地不编码」收口。
3. **`DYN_*` 动态名**：JS 引擎运行时生成（Mirror Image 衍生物/鳄鱼等），词表无对应卡；当前归 OOV=1，无新 embedding 槽位。
4. **全量对照待跑**：CPU 100% + 5 个受保护在途 HsSim（HP/Reanalysis/教师）；空闲后复跑 §4.4 原生足量批次与全量 L1（ep3 best 口径），再定量分离桥接差与策略泛化差。

### 7.5 可复现命令

```powershell
# 回放对照（旧/新映射，CPU 2 线程）
& "C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe" training/v77/bridge_replay.py

# 单测
& "C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe" training/v77/tests/test_v77.py

# 小批次 L1 链路回归（CUDA，独立 tag，不覆盖全量结果）
node scripts/v77-l1-eval.mjs --weights training/v77/weights-v77-full-best.pt `
  --tag v77-patch-smoke --decks 4 --games-per-deck 1 --workers 2 --device cuda --vram-frac 0.12
```

产物：`training/v77/bridge-replay.json`、`training/v77/l1/result-v77-patch-smoke.json`、`training/v77/l1/patch-smoke.log`；全量 L1 结果备份 `result-v77-full-best.prePatch.bak`。

### 7.6 修复后桥接的 L1 复测（同 69 套 / 1104 局 / 双向 / 同种子基线）

未停止 100M/fast/PPO/HP RL 进程；侧车走 CUDA（vram-frac 0.12），CPU 不抢占受保护任务。旧结果 `result-v77-full-best.json` 未覆盖，复测写独立 tag 文件。

| 口径 | 有效局 | 胜-负 | 胜率 | Wilson 95% | 配对 Δ 95% | 先手/后手 | 决策数 | 平均决策 | wall |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **修复前**（`result-v77-full-best.json`） | 1104 | 405-699 | **36.68%** | [0.3389, 0.3957] | −0.2663 [−0.3225, −0.2083] | 41.85% / 31.52% | 71,288 | 146.84 ms | 2519.2 s |
| **修复后**（`result-v77-patch-full.json`） | 1104 | 418-686 | **37.86%** | [0.3505, 0.4076] | −0.2428 [−0.2989, −0.1866] | 42.93% / 32.79% | 69,604 | 42.26 ms | 713 s |

- 失败数 **0**（两侧均无非法动作/崩溃）；门禁 **仍 reject**，配对 Δ 仍为负，模型对 v65-anchor 启发式仍处下风。
- 变化：胜率 **+1.18pp**，配对 Δ 收窄 **0.0235**，Wilson 下界 **+0.0116**；两区间高度重叠，**不构成显著反转**。
- **口径与混淆（必须随结论标注）**：
  1. 修复前批次实际跑于 ep2 best 权重（ep3 best 落盘后未复跑）；修复后为 **ep3 best**（CE 0.3305 / Top-1 0.9909 / vLL 0.4123）。+1.18pp 是「桥接修复 + ep3 权重 + CUDA 推理」的合并效应，**不能单独归因于桥接修复**；要分离需用同一权重在旧/新桥接各跑一遍。
  2. 两侧同 69 套、同种子基线、双向换边；但策略动作不同导致对局长度/决策数不同（71,288 vs 69,604）。
  3. 补充子集批次 `result-v77-patch-after.json`（20 套 × 8 = 320 局，140-180 = **43.75%**，Wilson [0.3842, 0.4923]，Δ −0.125），牌组分布偏斜，仅作参考，不与全量直接比较。
- 分职业（修复后全量）：PRIEST 0.7143、WARRIOR 0.5446、HUNTER 0.5000、PALADIN 0.4479、DEMONHUNTER 0.4063、ROGUE 0.3958；偏弱 DRUID 0.1354、WARLOCK 0.1771、SHAMAN 0.2188、MAGE 0.2679、DEATHKNIGHT 0.2917。

### 7.7 复测产物与命令

| 产物 | 路径 |
| --- | --- |
| 修复后全量 1104 局 | `training/v77/l1/result-v77-patch-full.json`（日志 `patch-full.log`） |
| 修复后 320 局子集 | `training/v77/l1/result-v77-patch-after.json`（日志 `patch-after.log`） |
| 修复前全量（未改动） | `training/v77/l1/result-v77-full-best.json`（备份 `result-v77-full-best.prePatch.bak`） |

```powershell
# 修复后全量复测（独立 tag，不覆盖旧结果）
node scripts/v77-l1-eval.mjs --weights training/v77/weights-v77-full-best.pt `
  --tag v77-patch-full --decks 69 --games-per-deck 8 --workers 2 --device cuda --vram-frac 0.12
```
