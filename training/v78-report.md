# KAMIDAI v7.8 阶段报告（100M 达成 + V77Net 真 RL + HP 闭环 + 开源规则/逐卡对照）

> 时间：2026-12-21 23:35 CST。所有数字来自本轮真实落盘产物；达标项与未达标项分列，不把离线模仿指标、专家 sanity、小样本或非显著变化写成能力提升。

## 0. 一句话结论

**SoloStone 真实隐藏信息 1 亿局达成**（100,000,000 局，2026-12-21T08:04:04.221Z，failures 131，决策 3,990,947,695，局面 1,178,394,273）；V77 编码修复并重训到 **11,116,836 参数**（val Top-1 99.16%、CE 0.3280），但 **L1 对 v65-anchor 仍只有 37.86%（418/1104，reject）**；**V77Net 真 RL 两轮打通**（6000 episodes/轮、每对手 1000 局×双向、old-logp 100%、leak 0；第二轮价值目标对齐 λ-return + KL 早停；课程 `curriculum-rl.json` 真正消费），但 300 局/对手同口径复评 **两轮均未检出显著提升**（R2 vs R1：score 0.00pp、greedy −1.33pp、uct −0.33pp，差 CI 全跨 0）；**HP 真闭环 iter4 17.50% → iter5 12.50%**（回落 5.00pp，hist_053 仅形式破零 1/40，DH 4/40=10.0%，均未达 30%/50%/65.23%）；HP 保真冻结在 **全通道 B 85.01%、协议可达上限 73.33%、条件一致率 85.26%**，A/S 在隐藏信息协议下不可达；开源 AI 6 项不一致已修、M6 逐卡对照 34 张（9 consistent / 0 inconsistent / 12 partial / 13 not-comparable）、Modern 回喂 1 局 49 决策 0 错误、TavernLab/Modern 进主评测入口，v78-best 1024 局/对手基线落盘、训练后点为 0（未伪造）。

## 1. 门禁总表（达标 / 未达标）

### 达标或已落盘（按事实口径）
| 项 | 结果 | 证据 |
|---|---|---|
| SoloStone 真实隐藏信息 1 亿局 | **100,000,000 / 100,000,000**，running=false，completedAt 2026-12-21T08:04:04.221Z，failures 131；收官 v74-fast-native（C# HsSim hidden，5 proc×4 线程，371 波）会话 27,808,630 局，胜率 0.5365，熵 1.8976，weightUpdates 7,391,512；生产 gps 608.3；空闲 JS 2×300 局均值 189.75 g/s | `training/v78-100m-milestone.json`、`training/v71/solo/{ledger.json,status.json}`、`training/v74/live-policy/fast/{summary.json,curve-fast.json,weights.json}`、`docs/v71-solo-100m.md` §9 |
| 100M 隐藏信息口径 | 本轮 fast 只落聚合统计、无 obs-stream 逐局分片；0 泄漏为**协议口径**（HsSim hidden + 公开特征），非逐局扫描结论，扫描器状态 `noRecordsToScan` | `training/v78-100m-milestone.json` |
| V77 数据 v3 重建 | 234 片 / 10,227,843 行 / 175,500 局；global 20；审计 self OTHER 0.0%、foe OTHER 0.0%、OOV 0；武器在场 14.1229%；`ACTIVATE_LOCATION`/TRADE/OLD_GOD 零样本 | `training/v77/data-v3/`、`docs/v78-v77-retrain.md` |
| V77 v78-full 训练 | 2 epoch：ep1 CE .3440/Top1 .9854/typeCE .0127/vLL .4448；**best ep2 CE .3280 / Top1 .9916 / typeCE .0052 / typeTop1 .9980 / vLL .4181 / deckAcc 1.0 / bagBCE .0018**（val n=55,458，score .53705）；11,116,836 参数 | `training/v77/result-v78-full.json`、`docs/v78-v77-retrain.md` |
| V77Net 真 RL 链路 | 2 轮均完成：on-policy rollout 每轮 6000 episodes（每对手 1000 局×双向换边、隐藏信息、固定种子）、old-logp 100% 覆盖、手牌泄漏 0、失败 0；PPO clip 回灌；candidate 落新目录不覆盖源权重/`expert-weights.js`；课程 `curriculum-rl.json` 实际消费并落盘（R1 bonus 344.10；R2 bonus 287.25，验算一致） | `training/v78-ppo/result-v78-rl-*.json`、`candidate-rl/`、`candidate-rl2/`、`docs/v78-ppo-v77net.md` §8–§9 |
| 开源 6 项不一致修复 | M1/M2/M3/M4/M5/M7 全部 resolved（keep-all 统一、最近 24 张公开打出牌、选项编码表、手牌类型枚举映射、SoloStone 11,867/Modern 8,303 静态普查、Modern 回喂） | `docs/v78-open-ai.md` §6、`training/v78-open/{tavern-kamidai-report.json,open-engines-report.json,m5-census.json}` |
| M6 逐卡黄金对照（34 卡） | consistent 9、inconsistent 0、partial 12、notComparable 13；两端同时动态打出 11 卡；可比字段 engine-mismatch 0；partial/notComparable 不等于等价 | `training/v78-open/m6-golden-diff.json`、`docs/v78-open-ai.md` |
| Modern 回喂 | 1 局 49 决策、0 错误、Completed=true | `training/v78-open/open-engines-report.json`、`docs/v78-open-ai.md` |
| TavernLab / Modern 纳入主评测入口 | `run_open_engine_eval.py` 可重复入口：TavernLab 1 局 29 决策 0 错误；Modern 1 局 49 决策 0 错误（仅接线/冒烟规模） | 同上 |
| v78-best 主评测基线 | 1024 局/对手、0 失败：uct-strong 33.64% [.3081,.3659]、score 37.30% [.3440,.4031]、greedy 44.29% [.4127,.4735] | `training/v77/open-eval/v78-baseline.json`、`docs/v78-open-ai.md` |
| 看板 / 测试 | 5190 已同步 V77 RL 两轮、HP iter1–5、开源对照、gate 状态（最终 pid **22512**）；`monitor-test.mjs` **218/218** 全过；v5 kernel 130,987/0、v65 70/0、v75-eval --with-ppo 42/0、v77-iso 12/0、test_v77.py 52 项通过 | `docs/v78-dashboard.md`、§7 |

### 未达标 / 边界（不虚报）
| 项 | 现状 | 缺口 / 说明 |
|---|---|---|
| V77 L1 实战门禁 | **37.86%**（418 胜/686 负/1104 局，Wilson [.3505,.4076]，配对 Δ −.2428 [−.2989,−.1866]，reject；先手 43.30%/后手 32.43%）；与修复前 37.86% 持平 | 离线 Top-1 99.16% 未转化为头对头强度；未到 ≥50% 门禁 |
| V77Net 真 RL 强度 | R1 96 局：score 40.63→37.50、greedy 44.79→46.88、uct 37.50→36.46，差 CI 全跨 0；300 局/对手 R1 vs R2：score 32.00→32.00、greedy 43.33→42.00、uct 24.00→23.67，差 CI 全跨 0 | **未检出显著提升**；R2 训练熵 .2946→.4253、KL 早停 ep6 触发（approxKL .0826>.08）、val top1 .8753→.8659，提示多 epoch 更新偏离旧策略；旧 96 局与 300 局口径不可混比 |
| HP 真闭环爬坡 | iter4 **42/240=17.50%** [.1322,.2281] 为当前最佳；iter5 **30/240=12.50%** [.0890,.1728]，回落 5.00pp；目标 17.5→≥30→≥50→>65.23% 未达 | iter5 hist_053 1/40=2.5% [.0044,.1288] 仅形式破零（Wilson 下界 0.44%），DH 4/40=10.0% [.0396,.2305]，其余四套回落；AWR/正样本过采样/教师价值引导本轮净增益为负；**短搜索/rollout 价值引导未实现**（离线无可用模拟器）；57×400 放量未启动 |
| HP 保真 A/S | 全通道 B **85.01%**（smoke/50/100 局，100 局 84.82%、50 局 85.24%）；协议可达上限 **73.33%**、条件一致率 **85.26%**，均 <90% | 隐藏信息协议 blocked 槽 84–88（t0–t4 对手手牌 age/mulligan）与 95（t11 deck 后验）不可重建；A/S 不可达，冻结边界声明与证据，不再硬追 |
| 开源逐卡等价 | M6 34 卡中仅 9 consistent；12 partial（静态一致但一端未合法打出，不下结算结论）；13 not-comparable（Fireplace 卡库缺失） | 不等于逐卡全量等价；partial/not-comparable 需后续两端同时合法打出与补齐卡库 |
| 开源训练后曲线 | `postTrainingComplete=false`、`postTrainingGames=0` | 尚无 candidate 的 1024 局/对手同口径 post 点；未伪造提升（R1/R2 candidate 的 300 局数据不能冒充 1024 局基线后点） |
| 100M gps 硬指标 | 生产 608.3 gps，空闲 JS 实测 189.75 g/s（口径不同） | 未达 750–800 目标；本轮 fast 无逐局 obs-stream，泄漏为协议口径 |
| 发布 | 本报告写作时版本已 bump 7.8.0，构建/CDP/push/CI 结果见 §7 与 Release | 全量回归通过后再推 CI Release `v7.8.0` |

## 2. SoloStone 100M 达成

- 账本：`training/v71/solo/ledger.json` totalGames=100,000,000，running=false，completedAt=2026-12-21T08:04:04.221Z，failures=131；决策 3,990,947,695、局面 1,178,394,273；分项 greedy 65,996,900 / random 156,100 / onpolicy 33,815,000。
- 收官会话：`v74-fast-native`（C# HsSim hidden，5×4，371 波），会话 27,808,630 局，胜率 0.5365，熵 1.8976，weightUpdates 7,391,512；orchestrator（node PID 41784）与 5 个 HsSim 于 08:04:04Z 退出，残留 0；受保护 `server.py:8765` 保持运行。
- 吞吐：生产滚动 gps 608.3；空闲 JS 引擎 2×300 局基准 190.1/189.4 g/s，均值 189.75（口径不同，不可直比）。
- 泄漏口径：本轮 fast 只落聚合统计、无 obs-stream 逐局分片，**0 泄漏为协议口径（HsSim hidden + 公开特征）**，非逐局扫描结论；若后续落盘逐局观测流须重跑 `scripts/v71-solo-observe-check.mjs`。
- 产物：`training/v78-100m-milestone.json`、`training/v71/solo/{ledger,status,state}.json`、`training/v74/live-policy/fast/{summary,curve-fast,weights}.json`、`docs/v71-solo-100m.md` §9、`docs/v74-100m-and-reanalysis.md`。

## 3. V77 数据重建、重训与 L1

- 旧 data-v2 为旧补丁前编码（self OTHER 53.93%）；修复编码后重建 `training/v77/data-v3/`：234 片 / 10,227,843 行 / 175,500 局；global 宽度 20；审计 self OTHER 0.0%、foe OTHER 0.0%、OOV 0；武器在场 1,444,467 行=14.1229%；`ACTIVATE_LOCATION`/TRADE/OLD_GOD 零样本。
- 模型热启动旧 best：loaded 112/skipped 2/missing 2（跳过 `state_cls.weight`、`type_emb.weight` 加宽层，随机初始化），参数 **11,116,836**（旧 11,115,620）。
- BC v78-full 2 epoch 共 6069s，best ep2：CE .3280 / Top1 .9916 / typeCE .0052 / typeTop1 .9980 / vLL .4181 / deckAcc 1.0 / bagBCE .0018（val n=55,458，score .53705）；ep1 CE .3440/Top1 .9854/typeCE .0127/typeTop1 .9958/vLL .4448。
- L1 新 tag `v78-full`：1104 局（69 套双向）、**418 胜/686 负=37.86%**，Wilson [.3505,.4076]，Δ −.2428 [−.2989,−.1866]，失败 0，reject；先手 43.30%/后手 32.43%，70,007 决策，28.12ms/决策。与旧 ep3 37.86% 持平；未过 ≥50% 门禁。
- 产物：`training/v77/{weights-v78-full-best.pt,weights-v78-full.pt,result-v78-full.json,l1/result-v78-full.json}`、`docs/v78-v77-retrain.md`、`tests/test_v77.py` 52 项全过。

## 4. V77Net 真 RL（最高优先）

### 4.1 第一轮（R1）
- 起点 `weights-v78-full-best.pt`；得分/贪心/uct-strong 各 1000 局×双向（总 6000 episodes / 179,518 决策），种子 781201，4 workers，CUDA 侧车。
- 审计：179,518 决策，`opponent.hand` 泄漏 0、old-logp 缺失 0；old-logp 均值 −0.183、熵 0.183、价值 0.413。
- 采样（温度 1.0）胜率：score 32.07% [.3007,.3415]、greedy 42.13% [.3998,.4430]、uct-strong 32.75% [.3073,.3484]（探索口径，非 argmax）。
- 课程接通：阶段 C-后期；过采样 uct×1.6/score×1.4/greedy×1.3；奖励 胜+1/平0/负−1，难度加成 uct+.25/score+.15/greedy+.10（仅胜利）；BC bcWeight .3、maxTraj .25；6000 episodes，rewardStats wins 2138/draws 2/losses 3860/bonusTotal 344.10（验算一致）。
- PPO：γ=.99 λ=.95 clip=.2 lr=3e-5 epochs=4 batch=128 ent=.01 value=.5 bc=.3；train 142,135/val 37,383，编码跳过 0；val top1 .8968→.8941，val vLL .4041→.4014，approxKL .0248→.0401，熵 .205→.253。
- 96 局/对手 argmax 前后（种子 782201）：score 40.63→37.50（Δ−3.13pp，CI[−16.93,10.67]）；greedy 44.79→46.88（+2.09pp，[−12.00,16.18]）；uct 37.50→36.46（−1.04pp，[−14.70,12.62]）；全跨 0，0 失败/0 桥接错误/0 泄漏。

### 4.2 第二轮（R2，价值目标对齐 λ-return + KL 早停）
- `ppo_v77net.py`：λ-return 标签 `G_t = GAE_t + V_old(s_t)`，`clip(G_t,0,1)`，价值头 BCE；`--value-target` 支持 lambda_return/mixed/outcome；`--kl-stop 0.08`、`--max-grad-norm 1.0`。口径提醒：标签切换后 vLL 不可与 R1 outcome 标签横比。
- 起点 `candidate-rl/candidate.pt`；种子 781202；6000 episodes（每对手 2000 记录×双向）/179,820 决策；0 泄漏、old-logp 100%、0 失败、0 桥接错误。
- 采样口径：score 30.10% [.2813,.3215]、greedy 40.85% [.3872,.4302]、uct-strong 23.05% [.2126,.2495]；课程 consumed 6000，wins 1880/draws 0/losses 4120/bonus 287.25（=602×.15+817×.10+461×.25）。
- PPO：γ=.99 λ=.95 clip=.2 lr=3e-5 epochs=6 batch=128 ent=.01 value=.5 bc=.3；train 144,172/val 35,648；KL 早停 ep6 触发（approxKL .0826>.08）；val top1 .8753→.8659，val vLL .3460→.3648（ep2 见底 .3453 后回升），熵 .2946→.4253。candidate strict 加载 13 职业、0 missing/unexpected、11,116,836 参数。

### 4.3 300 局/对手同口径复评（argmax，50 套×3×双向，种子 782201）
| 对手 | R1 | R2 | 差(R2−R1) | 差 Wald 95% CI | 显著 |
|---|---:|---:|---:|---|---|
| score | 32.00% [.2698,.3748] | 32.00% [.2698,.3748] | 0.00pp | [−7.47, 7.47]pp | 否 |
| greedy | 43.33% [.3785,.4899] | 42.00% [.3655,.4765] | −1.33pp | [−9.24, 6.58]pp | 否 |
| uct-strong | 24.00% [.1952,.2914] | 23.67% [.1921,.2879] | −0.33pp | [−7.15, 6.49]pp | 否 |

- 两轮各 300 局，0 失败/0 桥接错误/0 泄漏；决策 R1 53,244 / R2 53,332。**结论：两轮均未检出显著胜率变化，不宣称变强**。旧 96 局基线与 300 局口径分开存档，未混比。
- 风险：R2 训练熵上升偏快、KL 逼近早停线、val top1 下行/vLL 后期回升，提示单轮多 epoch 更新偏离旧策略，BC 0.3 抑制不足。
- 未覆盖源权重（mtime 16:46）、`expert-weights.js` 未碰；产物 `training/v78-ppo/{ppo_v77net.py,aggregate_rollout.py,compare_evals.py,rl-trajectories*.jsonl,candidate-rl/,candidate-rl2/,result-v78-rl-*.json}`，文档 `docs/v78-ppo-v77net.md` §8–§9。

## 5. HP 闭环与 HP 保真

### 5.1 HP 真闭环（6 弱项×40=240 局/轮，`--no-offline`）
| 牌组 | iter4 | iter5 | iter5 Wilson 95 |
|---|---:|---:|---|
| quest-druid | 8/40=20.0% | 6/40=15.0% | [.0706,.2907] |
| quest-warlock | 19/40=47.5% | 12/40=30.0% | [.1807,.4543] |
| egg-warrior | 6/40=15.0% | 5/40=12.5% | [.0546,.2611] |
| hist_053 | 0/40=0.0% | 1/40=2.5% | [.0044,.1288] |
| solo_7 | 6/40=15.0% | 2/40=5.0% | [.0138,.1650] |
| starter-DH | 3/40=7.5% | 4/40=10.0% | [.0396,.2305] |
| **合计** | **42/240=17.50%** [.1322,.2281] | **30/240=12.50%** [.0890,.1728] | — |

- iter5 采集：iter4 权重下 hist_053 120 局 1 胜（0.83%，[.0015,.0457]）、DH 120 局 7 胜（5.83%，[.0285,.1155]），0 失败；DAgger 修复 `dagger_label.py` 对 `legalActions` 回退后，DH 2,000 条、hist 1,200 条，timeouts/bridgeRestarts 0；连同 iter4 共载入 7,200 条专家标签。
- iter5 训练：1600 局/51,227 步，159 胜 1440 负 1 平（on-policy winrate 9.97%），AWR/正样本过采样（胜局×2.0、领先 +0.5、advantage>0×1.0、封顶 3.0）+ 教师价值引导 `--dagger-guide 0.5`；450 步/1 epoch，wall 1021.9s，valueLoss .0093、entropy .329、daggerValue .0235、positiveSamples 18,471。
- 判定：**iter5 点估回落 5.00pp，未形成显著爬升，反而可观测回撤**；hist_053 仅形式破零（Wilson 下界 0.44% 仍在零胜区），DH +2.5pp 但仍在噪声低段；最佳仍为 iter4 17.50%。距 ≥30%/≥50%/65.23% 均未达。短搜索/rollout 价值引导未实现；57×400 未启动。
- 产物：`training/v77/hp-train/{checkpoints/weights-iter5-best.pt,results/train-iter5.json,results/eval-hp-v77-hp-rl-iter5.json,data/dagger-iter5*.jsonl,summary.json}`、`docs/v77-hp-train.md` §6.9。

### 5.2 HP 保真（冻结边界）
- 全通道聚合 **85.01% B**（smoke/50/100 局；100 局 84.82%、50 局 85.24%）；t5–t8 回合边界快照补、slot105 清、t10 槽 94 缺口 128→0、t9 槽 93 余 83、temporal 登记 75,427、未解释 dense 置零 2（50 局 slot 30）。
- 协议 blocked 槽 84–88（t0–t4 对手手牌 age/mulligan）与 95（t11 deck 后验）；排除后 conservative 可达天花板 73.33%、条件一致率 85.26%，两者均 <90%：**A/S 在隐藏信息协议下不可达**，保留边界声明与证据，不再耗时间硬追。
- C# 运行时冒烟保留：`host-runtime-smoke-v78.json`（2 局 solo_7 exit0、hpDecisions 35/66、hpFailures 0）。
- 产物：`training/v77/hp-fidelity/{summary.json,...}`、`docs/v77-hp-fidelity.md`。

## 6. 开源 AI 规则校准、M6 逐卡对照、Modern 回喂与主评测

- 6 项 open 不一致：M1–M5、M7 全部 resolved（详见 `docs/v78-open-ai.md` §6 与 `training/v78-open/rule-calibration.json`）；M6 逐卡黄金对照未做 → 本轮补齐 34 卡。
- M6（`training/v78-open/m6-golden-diff.json`）：34 卡；consistent 9（GIL_530、ULD_413、CS2_146、UNG_029、SCH_514、ICC_089、LOOT_507、BOT_548、BOT_020）；inconsistent 0；partial 12；notComparable 13（Fireplace 9,611 卡库缺失）；fireplaceAvailable 21；bothDynamicExercised 11；engineMismatchFields 0；probeGapFields 26。**partial/notComparable 不等于等价**。
- 主评测入口 `training/v78-open/run_open_engine_eval.py`：TavernLab 1 局 29 决策 0 错误（seat0 胜）；SabberStone-Modern 1 局 49 决策 0 错误（Completed，WinnerPlayerId=2）。仅接线/冒烟规模，不等于大规模强度结论。
- v78-best 基线（`training/v77/open-eval/v78-baseline.json`）：16 套牌×32 局/牌组×双向=1024 局/对手，种子 771101，CUDA 侧车 vram-frac .22，隐藏信息，Wilson 95%，0 失败：
  - uct-strong 33.64% [.3081,.3659]（62,306 决策，18.44ms/决策，先手 37.40%/后手 29.88%）
  - score 37.30% [.3440,.4031]（61,696 决策，22.18ms，先手 41.11%/后手 33.50%）
  - greedy 44.29% [.4127,.4735]（64,335 决策，19.48ms，先手 46.97%/后手 41.60%）
- **训练后点未产生**：`postTrainingComplete=false`、`postTrainingGames=0`；不伪造提升。协议差异：round-3 受测侧 14m-v3best/CUDA 与本轮 v78-best 不可直减。
- 课程控制器接口未改，可被 V77 RL import（V77 RL 已实际消费 `curriculum-rl.json`，见 §4）。
- 产物：`training/v78-open/{rule-calibration.json,m5-census.json,m6-golden-diff.json,open-engines-report.json,tavern-kamidai-report.json,run_open_engine_eval.py,update_calibration.py,curve-checkpoints/improvement-curve.json}`、`docs/v78-open-ai.md`。

## 7. 看板、回归与发布

- 看板 5190：`/api/live-policy` 暴露 training100m、hpFidelity、hpTraining（iter1–5，latest iter5 12.50%，best iter4 17.50%）、v78Training/L1、v78Retrain、V77Net RL（R1/R2、300 局对比、非显著、KL 早停触发）、openAi（M6/主评测/v78 基线/postTrainingComplete=false）、loop（r12 reject）；`scripts/monitor-test.mjs` **218/218 通过**（自测端口 5191）；5190 重启为 pid **22512**，`/healthz` ok:true、err 日志 0 字节；受保护 `server.py:8765` 未触碰。
- 回归（本轮已核）：v5 kernel **130,987 passed / 0 failed**；v65 tests **70/0**；v75-eval-test `--with-ppo` **42/0**；v77-iso **12/0**；`training/v77/tests/test_v77.py` **52 项通过**；`monitor-test.mjs` **218/218**。
- 发布：版本由 7.7.0 bump 到 **7.8.0**（`package.json`、`package-lock.json`、`src/v5/update.js`）；README 顶部已换 v7.8 段；`build-web.ps1` + `build-android.ps1`（APK 本地开发签名）；双视口 CDP；git push → CI `.github/workflows/hs-ladder-auto.yml` 自动 Release（Web zip + Android APK）。最终 CI run / Release tag 以发布记录与 GitHub 为准；发布说明按本报告达标/未达标分列。
- 未入库（按既有 `.gitignore` 口径）：大型数据/轨迹/权重/缓存与 AGPL 隔离目录；不把第三方 AGPL 源码/权重放进发布树；不停止常驻 `server.py:8765`。

## 8. 诚实局限与下一步

1. **实战强度仍是最大缺口**：V77 L1 37.86% reject；V77Net RL 两轮均未显著提升；HP 闭环 iter5 回撤至 12.50%。离线 BC 高 Top-1 未转化为对局胜率。
2. **V77 RL 需更多轮且收紧更新**：R2 已出现熵升/KL 逼近早停；下一步应缩短单轮 epoch、降低 lr 或提高 BC 锚、复核 λ-return 基线偏差、引入自对弈比例与课程校准；评测至少 1024 局/对手并做逐局配对分析。
3. **HP 闭环**：AWR/正样本过采样在本规模净增益为负；需补 hist/DH 胜局、更稳优势估计、真正 rollout/search 价值引导（需本地模拟器）；57×400 未启动。
4. **开源**：M6 仅 9/34 consistent，12 partial、13 not-comparable；Modern/TavernLab 仅冒烟规模；缺 1024 局 post 曲线；M6 partial 需两端同时合法打出。
5. **100M**：gps 608.3 < 750–800；本轮 fast 无 obs-stream，泄漏为协议口径非逐局扫描。
6. **保真**：A/S 在隐藏信息协议下不可达，已冻结边界声明。