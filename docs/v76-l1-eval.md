# KAMIDAI v7.6 · L1 头对头评测报告（14M V75PlusNet vs v6.5 锚点）

> 评测时间：2026-12-20（Asia/Shanghai）。口径：固定 69 套牌、隐藏信息、双向换边、固定种子、Wilson 95% CI + 配对 bootstrap 95% CI + 符号检验。
> 合规：未修改 `src/`、`expert-weights.js`、`v74-fast-pipeline`、`training/v75/scaling`、`training/v75/net`；未停止/重启在途训练；未 push。

## 1. 结论（先给判定）

**两轮 L1 均未通过门禁（reject）。** 全量 best（ep1）相对 1m-e1 仅 +0.37pp，CI 整体仍在 50% 以下。

| 权重 | 有效对局 | 胜/负/平/失败 | 胜率 | Wilson 95% CI | 配对 bootstrap Δ | 符号检验 | 门禁 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `weights-14m-1m-e1.pt` | 1104 | 473 / 631 / 0 / 0 | **42.84%** | [0.3995, 0.4578] | -0.1431 [-0.2011, -0.0833] | 正 473 / 负 631，p≈0 | **reject** |
| `weights-14m-full-best.pt`（ep1 best） | 1104 | 477 / 627 / 0 / 0 | **43.21%** | [0.4031, 0.4615] | -0.1359 [-0.1920, -0.0779] | 正 477 / 负 627，p≈0 | **reject** |

门禁阈值：胜率 ≥0.55 且 Wilson 下界 >0.50。两轮胜率均 <0.50，配对 Δ 上界仍为负，样本量已足够（1104 局），**不是小样本噪声**；当前网络在头对头中弱于 v6.5 锚点。

### 1.1 best 权重元信息

- 检查点：`training/v75/scaling/weights-14m-full-best.pt`，meta `tag=14m-full`，24 套牌。
- ep1：val CE 0.3761、动作 Top-1 97.35%、typeCE 0.0247 / typeTop1 99.11%、valueLogloss 0.4742。
- ep2：CE 0.3530 但 valueLogloss 0.6982 恶化；best 暂为 ep1。训练在 ep3 继续，未干预。

## 2. 评测口径与桥接架构

### 2.1 对局口径

- 固定牌组：复用 `training/v75/eval/eval-set.json` 69 套（11 职业全覆盖；≥57 套要求满足）。
- 双向换边：每套牌 g1 网络先手（player）/ 锚点后手（enemy）；g2 锚点先手 / 网络后手（enemy）。每牌组 8 个种子，合计 69×8×2 = 1104 局。
- 隐藏信息：网络侧只收己方手牌 + 公开场面；对手手牌仅张数，不传手牌内容/牌库顺序/奥秘 cardId。
- 种子基址 761101；同 seed 换边成对，供配对 bootstrap。

### 2.2 桥接实现（Python 侧车 + JS 编排）

- 编排：`scripts/v76-l1-eval.mjs`，在 JS 引擎内跑对局；锚点走 `expert.quickPolicyAction`。
- 侧车：`training/v75/l1/net_sidecar.py`，常驻加载 14M `V75PlusNet`，逐决策经 stdin/stdout 收发 JSON：请求含公开观测 + 合法动作列表，响应返回动作索引、价值、top5 动作概率。
- 张量化复用 `training/v75/net/data.py` 的 `row_to_example` / `baseline_features` / `collate` 口径，保证评测输入与训练示例同 schema。
- 并行：牌组级有界并发池；侧车请求按 id 匹配，前向在单进程内串行。子集轮换：`--subset-index / --subset-size / --decks`。

### 2.3 权重来源与选择

- 选择优先级：`weights-14m-full-best.pt`（存在优先）→ `weights-14m-1m-e1.pt`。
- 目录内另有 `weights-debug-best.pt / weights-debug.pt`（meta `tag=debug`，val top1 89.14%），属其他子智能体的调试检查点，**口径不符未采用**。
- **资源纪律**：主训练在途期间，L1 侧车不做长时间高占用 GPU 前向；复跑优先 CPU，或单进程小 batch、显存 ≤3–4GB（`--vram-frac` 限制单进程显存比例），不与训练抢显存。

## 3. 分职业 / 分牌组弱项（best 权重口径）

### 3.1 分职业（网络视角胜率）

| 职业 | 局数 | best 胜率 | 对照 e1 | 评价 |
| --- | --- | --- | --- | --- |
| priest | 112 | 70.54% | 71.43% | 强项 |
| hunter | 96 | 60.42% | 58.33% | 强项 |
| warrior | 112 | 54.46% | 51.79% | 中上 |
| paladin | 96 | 54.17% | 55.21% | 中上 |
| demonhunter | 96 | 44.79% | 50.00% | 持平偏弱 |
| deathknight | 96 | 40.63% | 38.54% | 偏弱 |
| rogue | 96 | 39.58% | 36.46% | 偏弱 |
| shaman | 96 | 31.25% | 28.13% | 弱项 |
| warlock | 96 | 29.17% | 25.00% | 弱项 |
| mage | 112 | 25.89% | 30.36% | 弱项 |
| druid | 96 | 20.83% | 21.88% | 最弱 |

先后手（best）：先手 46.20%（255/552），后手 40.22%（222/552）——**后手偏弱约 6.0pp**，与 e1 一致（46.01% / 39.67%）。

### 3.2 点名弱项牌组（best 视角 0% 或接近 0）

**0% 牌组共 12 套（0/16）：**

| 牌组 | 职业 | 复盘方向 |
| --- | --- | --- |
| ext_npc_npc-warrior-egg | warrior | 蛋体系：破蛋节奏与站场交换弱。 |
| ladder_wild_quest-warlock | warlock | 任务/控制术：任务进度节奏与反手解场判断弱。 |
| ladder_wild_even-warlock-5 | warlock | 偶数术：站场/解场交换弱。 |
| ladder_standard_hex-mug-shaman | shaman | 妖术酒杯萨：节奏/联动判断弱。 |
| ladder_standard_cthun-herald-zee-shaman | shaman | 克苏恩预兆萨：高费过渡弱。 |
| ladder_wild_kingsbane-rogue-8 | rogue | 弑君贼：武器/buff 链条判断弱。 |
| starter_rogue | rogue | 新手贼：基础节奏弱。 |
| ladder_wild_big-priest-12 | priest | 大哥牧：高费曲线过渡弱（与 priest 整体强项分化，属个别牌组问题）。 |
| ext_npc_npc-recipe-infinity-paladin | paladin | 天启骑：任务/召唤时机弱。 |
| ladder_standard_kalec-burn-mage | mage | 卡雷火冲法：爆发/回合规划弱。 |
| ladder_wild_tony-druid | druid | combo 德：斩杀/combo 时机弱。 |
| ladder_standard_ramp-cthun-druid-2 | druid | 跳费克苏恩：高费曲线过渡判断弱。 |

**6.25% 共 6 套（1/16）：** pro_005（蛋死骑）、recipe-burn-mage（Burn Mage）、quest-druid（任务德）、yogg-hybrid-warrior（尤格混合战）、recipe-manastorm-mage（Manastorm Mage）、unholy-death-knight（Unholy DK）。

对照：v75 诊断口径下锚点自身 vs score 也在 quest-warlock / warrior-egg 为 0/40，说明这两套是**规则实现内的共性难题**，非本轮网络独有。两轮稳定弱项集中在 druid / mage / warlock / shaman，以及任务线、蛋体系、控制/高费过渡类牌组。

## 4. 桥接修复记录（可审核）

首轮全量跑出现两个桥接缺陷，已修复并在最终 1104 局前复测：

1. **卡牌命名空间不一致（主因）**：训练词表用大写 HsSim ID（`CS2_088`），JS 引擎用 `hs_` 小写前缀（`hs_cs2_088`）。未归一化时卡牌嵌入几乎全部 OOV，动作指针退化，首跑胜率 1.49%。修复：序列化边界统一 `normId`（去 `hs_` 前缀 + 大写）与 `normType`（类型大写）；英雄目标映射特殊 HERO_ID。归一化后全池 OOV 71/13001 ≈ **0.55%**（多为升级变体 `CATA_190H`、`AV_141T` 与部分 core 复刻）。
2. **侧车示例维度错读**：`build_item` 在 `row_to_example` 之后仍读原始请求的 hand（dict），触发 `KeyError: 0`，所有决策回退空过。修复：转换后改读 `ex["self"]/ex["foe"]` 的紧凑行。
3. 复测动作类型分布（787 决策采样）：出牌 45.1%、随从攻击 18.7%、英雄攻击 6.1%、结束回合 23.5%、英雄技能 5.1%、交易/抉择 1.5%，**0 错误**；决策选择为合法手牌/场面动作，未见冻结或空过。

## 5. 并行化、耗时与卡死排查

| 轮次 | 并发 | 墙钟 | 网络决策 | 平均决策耗时 | 最大单次 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| e1 | 4 | 951.1s（约 15.8 分钟） | 33479 | 112.08ms | 19.46s | 单点离群，疑似侧车排队/GC，非搜索卡死 |
| best | 6 | 1093.9s（约 18.2 分钟） | 32976 | 195.68ms | 19.37s | CUDA 侧车，`--vram-frac 0.22` 限制单进程显存 |

- **未调用 mcts / 强搜索对手**：L1 对手为锚点启发式，不存在 15 分钟搜索卡死路径。
- 两轮各有一次 ~19s 单点离群（非搜索）；其余决策在百毫秒级。
- 提速方向：逐决策 collate/搬张量开销偏高，后续可攒小批量前向、复用张量缓冲；best 轮平均决策耗时高于 e1，需排查侧车排队/GC 与显存限制带来的开销。

## 6. 已知局限（如实标注）

1. **规则实现口径差**：14M 权重训练于 HsSim（SabberStone）hidden greedy 公开观测；本轮对局在 JS 引擎内进行，两者规则/数值实现存在残余分布差，卡 ID 与特征已尽量对齐，但不完全等价。建议后续在 HsSim 原生引擎内用同一权重复跑一组对照。
2. **数据性质**：权重为 greedy 教师行为克隆（val Top-1 97.35% 是动作模仿精度，不等同对局强度）；头对头强度以本报告对局为准。
3. **后手偏弱**：best 后手 40.22% vs 先手 46.20%，开局手牌/节奏编码是否充分需进一步复盘。
4. 对手手牌仅张数；网络未见对手手牌内容（隐藏信息合规）。
5. best 轮 ep2 价值损失恶化（vLL 0.6982），当前 best 为 ep1；后续若训练产出更新 best，按同一口径追加复跑。

## 7. 未过门禁后的下一步改动

1. **更新 best 复跑**：训练再产出 `weights-14m-full-best.pt`（更新版）后，脚本已配置优先加载，按同一 69 套 / 1104 局口径直接重跑，结果追加到 `l1/curve.json`；主训练在途期间复跑走 CPU 或小 batch（显存 ≤3–4GB），不长时间占用 GPU。
2. **弱项职业专项**：druid / mage / warlock / shaman 在课程配比中加权；复盘任务线进度、解场交换、高费过渡三类决策样本。
3. **后手节奏**：检查开局手牌调度与早期回合特征，补先手/后手平衡样本。
4. **消除桥接残余差**：在 HsSim 原生引擎内复跑同权重做对照，量化 JS/SabberStone 口径差对胜率的影响；收敛 OOV 卡牌（升级变体、core 复刻映射）。
5. **侧车提速与离群排查**：小批量攒批前向 + 张量缓冲复用，压低平均决策耗时；定位两轮 ~19s 单点离群来源（GC / 张量重建 / 侧车阻塞）。
6. **训练侧问题线索**：best 相对 e1 头对头仅 +0.37pp，而动作模仿精度已达 97%+，提示泛化/价值判断或规则口径差是主瓶颈；下一轮需结合 HsSim 原生对照区分是训练问题还是桥接口径问题。

## 8. 产物清单

| 路径 | 内容 |
| --- | --- |
| `scripts/v76-l1-eval.mjs` | L1 编排：固定集/换边/并发池/统计/门禁/落盘（支持 `--device` / `--vram-frac` / 并发） |
| `training/v75/l1/net_sidecar.py` | 14M 权重侧车：观测→张量→前向→动作索引 |
| `training/v75/eval/l1/result-14m-1m-e1.json` | e1 权重权威结果（对局/CI/分职业/分牌组/耗时/局限） |
| `training/v75/eval/l1/result-14m-full-best.json` | best 权重权威结果（对局/CI/分职业/分牌组/耗时/局限） |
| `training/v75/eval/l1/l1-summary.json` | 最新结果指针（当前指向 best） |
| `training/v75/eval/l1/curve.json` | 逐轮 L1 曲线（e1 + best 两条权威记录） |
| `training/v75/eval/l1/debug-decisions.jsonl` | 调试决策采样（动作/概率/价值，供复核） |
| `training/v75/eval/l1/run-full-best.log` | best 轮运行日志 |

## 9. 复现命令

```powershell
# 默认：69 套 × 8 局 × 换边 = 1104 局；优先 full-best，缺失回退 1m-e1
node scripts/v76-l1-eval.mjs --games-per-deck 8 --workers 4

# 主训练共用 GPU：限制单进程显存比例（≈0.22 × 16GB），并发 6
node scripts/v76-l1-eval.mjs --games-per-deck 8 --workers 6 --device cuda --vram-frac 0.22

# 纯 CPU（避免 GPU 干扰，耗时较长）
node scripts/v76-l1-eval.mjs --games-per-deck 8 --workers 8 --device cpu

# 子集轮换 / 抽样调试
node scripts/v76-l1-eval.mjs --decks 24 --subset-index 0 --subset-size 24 --games-per-deck 2 --debug
```
