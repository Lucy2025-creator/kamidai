# v7.8 监控看板（5190 · live-policy 聚合）

> 本页描述 5190 面板 v7.8 阶段聚合的字段、数据源与当前状态。数值以 `/api/live-policy` 实时返回为准；缺失文件一律降级为 `not-available` / `null` / 空数组，不伪造。
> 关联文档：`docs/v77-dashboard.md`、`docs/v76-14m-full-training.md`、`docs/v77-l1-root-cause.md`、`docs/v77-online-loop.md`。

## 1. 接口字段清单（`/api/live-policy`）

| 字段 | 数据源（容错路径） | 内容 | 当前状态（实测快照） |
| --- | --- | --- | --- |
| `dataset` | `training/v77/data-v2/manifest.json` + `data-teacher/manifest.json` | `targetExamples=20,000,000`；`currentExamples / scalingExamples / teacherExamples / teacherGames / teacherFiles / gapExamples / progressPct` | 22,895,099 / 20,000,000（114.48%，缺口 0）；缩放 10,227,843；教师 12,667,256（138,644 局 / 95 npz） |
| `v77Training` | `training/v77/result-v77-full.json` + `train-v77-full.log`/`.pid` | `status / alive / pid / tag / params / files / 样本 / 局数 / epochs / batch / lr / curve / best / live` | **completed**；3 epoch 全部落盘，best **ep3**（CE 0.3305 / Top-1 99.09% / vLL 0.4123） |
| `v78Training` / `v78Retrain` | `training/v77/result-v78-full.json` + `l1/result-v78-full.json` + `data-v3/audit.json`/`manifest.json` | `status / running / final / live{epoch,targetEpoch} / epochs / files / examples / games / curve / best / l1{games,winrate,wilson95,pairedBootstrap95,gate,sideSplit,timing} / dataAudit{shards,rows,games,globalWidth,selfOtherPct,foeOtherPct,oovTokenCount,weaponRowsPct,activateLocationAction,leakageAudit} / rlStage / comparison` | **completed / 最终**；best **ep2**（CE 0.3280 / Top-1 99.16% / typeCE 0.0052 / typeTop1 99.80% / vLL 0.4181 / score 0.53705）；11,116,836 参数；v78 L1 **418/686 = 37.86% reject**，与旧 ep3 37.86% 持平、未提升；data-v3 234 片 / 10,227,843 行 / 175,500 局；**RL 阶段未做**（off-policy 轨迹缺 old-logp/GAE） |
| `hpFidelity` | `training/v77/hp-fidelity/summary.json` + `host-runtime-smoke-v78.json` | `targetGrade='A' / meetsTarget / grade / replayConsistency / fixtures / failures / steps / actions / reachableCeilingPct / cleanConditionalAgreePct / blockedSlots / denseGap / calibers / oldCaliberReference / hostRuntimeSmoke / blockers` | grade **B**，全通道一致率 **85.01%**；协议合规可达天花板 **73.33%**（条件一致率 85.26%）；两口径均 <90%，**A 不可达**；blocked 槽 [84,85,86,87,88,95]；dense 未解释置零 2；14,036 步 / 116,212 动作；C# 运行时冒烟 2 局 exit0、HP 失败 0（小样本）；旧口径参考与保真分离保留 |
| `hpTraining` | `training/v77/hp-train/summary.json` + `results/eval-hp-v77-hp-rl-iter*.json`（动态扫描）+ `results/value-iter4.json` + `results/eval-hp-iter5-collect-*.json` | `trajectories / weakDecks[] / latestVsHp / bestClosedLoop / closedLoopSeries[] / rlIterations[] / latestRl / rlIter1Collect / iter5{collect,train,closedLoopEvalLanded,note} / offline / valueCalibration / fidelity / closedLoopQualified / caution` | **latest=RL iter5**：30/240 = **12.50%**，Wilson [0.0890, 0.1728]（我方决策 8,145、失败 0）；**best/部署建议=RL iter4** 42/240 = **17.50%**（历史最高权重，独立保留）；序列 r3 15.00% / r4-best(修复前) 13.33% / r4-latest 10.83% / r4-best(修复后) 14.17% / RL iter1 14.17% / iter2 13.33% / iter3 13.96% / iter4 17.50% / iter5 12.50%（9 条）；iter5 训练 1600 局 / 51,227 步 / 159 胜 1440 负 1 平 9.97%（1 epoch，bc .15 / kl .01）；采集 hist_053 1/120=0.83% [0.0015,0.0457]、DH 7/120=5.83% [0.0285,0.1155]；价值校准 val MSE 0.0524→0.0517、ECE 0.0458；iter5 较 iter4 回落 5.00pp，CI 与基线/前序迭代重叠、非显著，未到 65.23；`closedLoopQualified=false` |
| `openAi` | `training/v77/open-eval/summary.json`（缺失回退 `summary-round*.json`） | `subject / opponents[{id,wins,games,winrate,wilsonCI{lower,upper},elo,sampleSufficient,status}] / targetGamesPerOpponent / totalGames / totalWins / progressPct / meetsTarget / pending` | 受测方 14m-v3best；6 对手 6,144 局 3,225 胜；目标 1024/对手，**6/6 完成，meetsTarget=true**，pending 空 |
| `v77net` | `training/v78-ppo/result-v77-full-best.json` + `finetune-check.json` + `result-v78-rl-compare-r1-r2-300.json`（bundles R2 rollout/curriculum/ppo；回退 `result-v78-rl-before-after.json` round1）+ `result-v78-rl-eval-r1-300.json` / `result-v78-rl-eval-r2-300.json` + `candidate-rl2/ppo-summary.json` | 旧基线 `weights / opponents[{id,wins,games,winrate,wilsonCI,pairedBootstrap95,signTest,failures,bridgeErrors}] / audit{decisions,checked,handLeakCount} / trajectoryDump / trajectorySizeMB / finetuneCheck / protocol / limitations / note`；真 RL `rl{rlIteration,significant,qualified,rollout{episodes,decisions,missingLogp,handLeakCount,opponents[]},curriculum{activeStage,externalWeights,opponentCounts,rewardStats,bcConfig,consumedConfig},ppo{records,train,val,config,history[]},beforeAfter{protocol,labels,opponents[]},risk{entropyFirst,entropyLast,approxKLLast,klStop,klEarlyStopTriggered,note},round1{protocol,opponents[],rollout,ppo,note},evalR1,evalR2,note}` | **旧 96 局基线**（与 RL 轮次分列、不混写）：score 40/96=41.67%、greedy 41/96=42.71%、uct-strong 50/96=52.08%，0 失败/0 桥接错误；审计 8,338 决策、手牌泄漏 0；轨迹 16.2MB；微调验证 val CE .2429 / Top-1 .9424，**未写回权重**。**真 RL round2**：`rlIteration=2`、`significant=false`、`qualified=false`；rollout 6000 episodes / 179,820 决策 / old-logp 缺失 0 / 手牌泄漏 0；采样口径 score 30.10% [.2813,.3215]、greedy 40.85% [.3872,.4302]、uct-strong 23.05% [.2126,.2495]；课程实消费 6000，奖励 胜 1880 / 平 0 / 负 4120 / bonus 287.25；PPO records 179,820 / train 144,172 / val 35,648 / 6 epochs，价值目标 λ-return（G_t=GAE_t+V_old(s_t)，clip 0..1，BCE）、KL 早停 0.08；末轮 Top-1 .8659 / vLL .3648 / KL .0826 / 熵 .4253；300 局/对手 argmax（50 套×3×双向，种子 782201）r1→r2：score 32.00%→32.00% Δ0 CI [−7.47,7.47]pp、greedy 43.33%→42.00% Δ−1.33pp [−9.24,6.58]、uct-strong 24.00%→23.67% Δ−0.33pp [−7.15,6.49]，三对手 CI 全跨 0、0 失败/0 桥接错误/0 泄漏；偏离风险：熵 .2946→.4253、KL .0826≥早停 .08（ep6 触发）。**round1 96 局历史保留**（v78-best→r1），与 R2 300 局口径分列、不混比；备注"真 RL 链路两轮打通（GAE/λ-return 价值目标、KL 早停、课程实消费），但两轮均未检出显著提升，且 R2 有熵升/KL 逼近早停的偏离风险" |
| `openSource` | `training/v78-open/rule-calibration.json` + `m6-golden-diff.json` + `open-engines-report.json` + `curve-checkpoints/improvement-curve.json` + `consumed-config.json` | `calibration{mechanicsRows,sampledKeyCards,resolvedMismatches,openMismatches,blockedMismatches,partialPass,m6ComparedCards,mismatches[],m6Buckets{consistent,inconsistent,partial,notComparable},engineSmoke[],tavernLab} / improvementCurve{subject,status{postTrainingComplete,postTrainingGames,v78BaselineGames,note},points[]{baseline,checkpoint,v78Baseline},note} / curriculum{activeStage,stageGoal,episodes,rewardStats,resolvedExternalWeights,overSamplingMultiplier,resultReward,bc,excluded,integrationLayer,...}` | M1/M2/M3/M4/M5/M7 已 resolved，open/blocked 不一致均 **0**；M6 逐卡对照 34 卡：consistent **9** / inconsistent **0** / partial **12** / notComparable **13**（partial/notComparable ≠ 等价，须注明）；主评测 TavernLab 1 局 29 决策 0 错误、Modern 1 局 49 决策 0 错误；改进曲线旧基线 1024 vs 接线检查点 64（小样本、权重未更新）+ v78-best 基线 1024：uct-strong 33.64% [.3081,.3659]、score 37.30% [.3440,.4031]、greedy 44.29% [.4127,.4735]，0 失败；`postTrainingComplete=false`、`postTrainingGames=0`（不伪造）；课程 6000 episodes、阶段 C-后期、奖励 uct+.25/score+.15/greedy+.10、bcWeight .3/maxTraj .25，采样/奖励/BC 接通但**未接进 V77 梯度步（notWired）** |
| `training100m` | `training/v71/solo/ledger.json` + `training/v78-100m-milestone.json`，回退 `status.json` | 100M 目标/累计/剩余/gps/ETA/`fastPolicy{games,winrate,ci95,gps,procs,threads}`/`milestone{reached,hiddenInformation,leakageCount,leakageBasis,leakCheckStatus,gpsIdleRetest,processExit,constraintsHonored}` | **100,000,000 达成**，running=false，completedAt 2026-12-21T08:04:04.221Z；失败 131；决策 3,990,947,695、局面 1,178,394,273；生产滚动 608.3 gps；协议口径 **0 泄漏**（HsSim hidden + 公开特征；本轮 fast 仅聚合统计、无 obs-stream 逐局扫描）；空闲 JS 基准均值 189.75 g/s（2×300 局，口径不同不可直比）；orchestrator+5 HsSim 全部退出、残留 0；noBump/noBuild/noPush |
| `loop` | `training/v77/loop/status.json` | `running / round / phase / acceptedRef / gate{decision,winrate,ci95,atRound} / base{games,decisions,failures} / lastCheckpoint` | 当前 round-12（phase eval），`acceptedRef=null`；门禁 reject，胜率 0.3187，Δ CI [−0.4708, −0.2417]；累计 34,600 局 / 618,835 决策 / 0 失败 |
| `v76.runs` | v75 scaling result+log | v1/v2/v3 三代训练曲线与 live | v1 completed；v2 aborted-diverged；v3 running（best ep5 CE 0.3874/Top-1 99.38%/vLL 0.4349） |
| `l1.levels` | v75 eval/l1/curve.json | L1 候选 vs v6.5；L2 满血 HP；L3 理解力 vs HP | L1 reject；L2 blocked；L3 not-started |
| `v77L1` | `training/v77/l1/result-v77-patch-full.json`（latest）+ `result-v77-full-best.json`（before）+ `result-v77-patch-after.json`（subset）+ `result-v77-patch-smoke.json`（smoke） | 权重 tag、对局胜/负/局、胜率、Wilson 95% CI、配对 bootstrap Δ、符号检验、gate；`before` 保留修复前全量对照；`subset` 为 20 套 320 局参考批次；`smoke` n=8 链路回归，均不计为最新全量 | **reject**：latest 418/686，**37.86%**，Wilson [0.3505, 0.4076]，Δ −0.2428 [−0.2989, −0.1866]；before 405/699，36.68%（对照保留）；子集 140/320=43.75%（偏斜/混淆，仅参考）；smoke 4/8=50%（hold，非全量） |

## 2. 关键口径（防把 sanity 当战绩）

- **HP 闭环归属**：`latestVsHp.kind=modelClosedLoop`、`ourDecisions=8,145>0`，为本模型真实闭环；`expertSanity=false`。基础 r3 / r4-best(修复前) / r4-latest / r4-best(修复后) 与 RL iter1–5 均由我方权重出决策（`closedLoopSeries` 逐条标注 `modelClosedLoop`）。
- **达标判定**：闭环胜率须达到 **65.23% 锚点**才算 `closedLoopQualified`；latest RL iter5 12.50% 远低于锚点 → **`closedLoopQualified=false`**。240 局样本、CI 与基线/前序迭代重叠，非统计显著稳定爬升；iter5 较 best（iter4 17.50%）回撤 5.00pp，部署建议沿用 best 权重。离线 Top-1 不代表实战；早期专家 Node sanity 另列，不计为模型战绩。RL iter1 采集基线（3/60=5.00%）为 baselineCollect，非模型闭环战绩。
- **保真双口径（禁止混用）**：全通道 85.01%（含协议 blocked 槽）；协议合规可达天花板 73.33%（条件一致率 85.26%，排除 blocked 槽）。两口径门槛均为 90%，**A 不可达**；S 级与隐藏信息协议内在冲突不可达。旧口径 74.58%/66.33% 为非桥接口径，分离保留。
- **V77Net 接管 ≠ 旧 16 维 loop**：侧车只读推理，未改写任何 V77 权重；三条 Wilson CI 均跨 0.5，不构成显著领先；JS 引擎与 HsSim hidden 存在规则口径差，残余分布差需在报告标注。
- **开源 AI 改进曲线**：基线 1024 局/对手；接线检查点仅 64 局/对手且权重未更新，`postTrainingComplete=false`，不构成训练提升证据；课程控制器尚未接进受保护 V77 训练主循环的梯度步。
- **开源 AI 样本**：每对手 1024 局，`sampleSufficient=true`；对 score 42.97%、uct-strong 33.01%，不做显著压制结论。
- **V77 全量训练**：离线 val 仅代表 L0 行为克隆水平；L1 已评测未过，L2/L3 未开展。v78 已完成训练、L1 reject（与旧 ep3 持平未提升）；RL 阶段未做（轨迹缺 old-logp/GAE）。

## 3. V77 全量训练实时进度（`v77Training`）

- 配置：11,115,620 参数 · 234 文件 · 10,227,843 例 / 175,500 局 · 3 epochs · batch 512 · lr 2e-4。
- 已落盘 val（3/3，best ep3）：

| epoch | val CE | val Top-1 | type CE/Top1 | val vLL |
| ---: | ---: | ---: | ---: | ---: |
| ep1 | 0.3618 | 98.06% | 0.0174 / 99.42% | 0.4750 |
| ep2 | 0.3401 | 98.80% | 0.0104 / 99.65% | 0.4474 |
| ep3（best） | 0.3305 | 99.09% | 0.0063 / 99.79% | 0.4123 |

- 状态：`completed`，总耗时 12,523s；输入仅公开观测（己方手牌 + 双方公开场面 + 合法动作 + 胜负），不含对手隐藏手牌/牌库/奥秘/truth。

### V77 v78 训练（`v78Training` / `v78Retrain` · 最终 completed）

- 配置：11,116,836 参数 · 234 片 · 10,227,843 行 / 175,500 局 · 2 epochs · batch 512 · lr 2e-4；data-v3 已用修复编码重建；global 20 维，self/foe OTHER 0%，OOV 0，武器在场 14.12%，ACTIVATE_LOCATION 零样本。
- 已落盘 val（2/2，best ep2）：

| epoch | val CE | val Top-1 | type CE/Top1 | val vLL |
| ---: | ---: | ---: | ---: | ---: |
| ep1 | 0.3440 | 98.54% | 0.0127 / 99.58% | 0.4448 |
| ep2（best） | 0.3280 | 99.16% | 0.0052 / 99.80% | 0.4181 |

- best ep2：score **0.53705**（val n 55,458，按 gameId 哈希整局 holdout，输入仅公开 obs）。
- **RL 阶段未做**：off-policy 轨迹缺 old-logp / GAE，无法直接接 PPO/策略梯度；待轨迹补齐后再训，已如实标注。

### V78 L1 门禁（v78-full-best vs v6.5 锚点）

| 口径 | 对局 | 胜/负 | 胜率 | Wilson 95% CI | 配对 bootstrap Δ | 判定 |
| ---: | ---: | ---: | ---: | --- | --- | --- |
| **v78 L1**（ep2 best） | 1104 | 418/686 | **37.86%** | [0.3505, 0.4076] | −0.2428 [−0.2989, −0.1866] | **reject** |

- 失败 0；先手 43.30%（239/552）/ 后手 32.43%（179/552）；决策 70,007，平均决策 28.12ms。
- **对照旧 ep3**：v78 L1 37.86% 与旧 ep3 37.86% **持平、delta 0**；未提升，不是回归，也不代表桥接修复有效。旧 37.86% / 36.68% 对照保留于 `v77L1` 区块，不与 v78 混用。

### V77 L1 门禁（修复后桥接 + ep3 全量 vs v6.5 锚点）

| 口径 | 对局 | 胜/负 | 胜率 | Wilson 95% CI | 配对 bootstrap Δ | 判定 |
| ---: | ---: | ---: | ---: | --- | --- | --- |
| **latest**（修复后 ep3 全量） | 1104 | 418/686 | **37.86%** | [0.3505, 0.4076] | −0.2428 [−0.2989, −0.1866] | **reject** |
| **before**（修复前全量，对照保留） | 1104 | 405/699 | 36.68% | [0.3389, 0.3957] | −0.2663 [−0.3225, −0.2083] | **reject** |
| 子集（20 套 × 8 = 320，参考） | 320 | 140/180 | 43.75% | [0.3842, 0.4923] | −0.125 [−0.2313, −0.0187] | reject·偏斜混淆 |

- latest 失败 0；先手 42.93% / 后手 32.79%；平均决策 42.26ms。before 先手 41.85% / 后手 31.52%；平均决策 146.84ms。
- **口径与混淆（必须随结论标注）**：before 批次实际跑于 ep2 best 权重，latest 为 ep3 best；+1.18pp 是「桥接修复 + ep3 权重 + CUDA 推理」合并效应，不能单独归因桥接。子集批次牌组分布偏斜，旧 ep2 vs 新 ep3 混淆，不与全量直接比较；修复前同子集 90/320=28.125% 未落盘 JSON，看板 before 侧留空。
- 对照：14M v3 best 为 43.21%（Wilson [0.4031, 0.4615]），同为 reject。n=8 链路回归 smoke 4/8=50%（hold），不是最新全量结果。

## 4. HP 训练闭环与离线（`hpTraining`）

### 模型闭环序列（我方权重出决策，未达 65.23% 锚点）

| 闭环版本 | 胜/局 | 胜率 | Wilson CI | 我方决策 | 归属 |
| --- | ---: | ---: | --- | ---: | --- |
| r3 | 18/120 | 15.00% | [0.0970, 0.2247] | 4,175 | 模型闭环 |
| r4-best(修复前) | 16/120 | 13.33% | [0.0838, 0.2056] | 4,124 | 模型闭环·未达标 |
| r4-latest | 13/120 | 10.83% | [0.0644, 0.1766] | 4,200 | 模型闭环 |
| r4-best(修复后) | 17/120 | 14.17% | [0.0904, 0.2152] | 4,146 | 模型闭环·未达标 |
| RL iter1 | 17/120 | 14.17% | [0.0904, 0.2152] | 4,134 | 模型闭环·未达标 |
| RL iter2 | 16/120 | 13.33% | [0.0838, 0.2056] | 4,276 | 模型闭环·未达标 |
| RL iter3 | 33/240 | 13.96% | 分牌组 Wilson 见 summary | 8,217 | 模型闭环·未达标 |
| RL iter4（best / 部署建议） | 42/240 | 17.50% | [0.1322, 0.2281] | 8,526 | 模型闭环·未达标 |
| RL iter5（latest） | 30/240 | 12.50% | [0.0890, 0.1728] | 8,145 | 模型闭环·回撤·未达标 |

- **RL iter5 闭环分套**（6 弱项 × 40 = 240 局，我方失败 0 / HP 失败 0）：quest-druid 15.0%（6/40）[.0706,.2907]、quest-warlock 30.0%（12/40）[.1807,.4543]、egg 12.5%（5/40）[.0546,.2611]、hist_053 2.5%（1/40）[.0044,.1288]（形式破零但 Wilson 下界 0.44%，不算有效突破）、solo_7 5.0%（2/40）[.0138,.1650]、DH 10.0%（4/40）[.0396,.2305]。
- **RL iter5 训练**：1600 局 / 51,227 步 / 159 胜 1440 负 1 平（9.97%）；1 epoch，bc 0.15 / kl 0.01；末轮 valueLoss 0.0093、daggerValue 0.0235；DAgger 7,200 条（磁盘 7,200）；AWR 正样本过采样 + 教师价值引导。
- **RL iter4 训练（best 保留对照）**：720 局 / 20,340 步 / 38 胜 682 负（5.28%）；DAgger 载入 2,511（磁盘 4,000 条）；bc 0.15 / kl 0.01；末轮 valueLoss 0.0089、daggerValue 0.0768（价值尺度错位已修）；纯价值校准 val MSE 0.0524→0.0517、ECE 0.0458（6,598 例，冻结策略/编码器）。
- **显著性口径**：iter5 较 iter4 17.50% 回落 5.00pp；Wilson CI 与基线/前序迭代重叠，非统计显著稳定爬升；距 65.23% 锚点仍远。latest 为最新迭代，best/部署建议沿用历史最高 iter4 权重。
- **RL iter1 采集基线（baseline collect）**：3/60=5.00%，我方失败 0；非模型闭环战绩，不写成相对提升。
- **HP iter5 采集（非闭环战绩）**：hist_053 1/120=0.83% [0.0015, 0.0457]、starter_demonhunter 7/120=5.83% [0.0285, 0.1155]，我方失败 0；闭环 240 局已落盘，采集局不计为模型战绩。
- 离线：r4 best Top-1 79.46%（ep1）；全量离线 Top-1 81.49%、CE 0.8690、vLL 0.2389、n 20,451。离线指标不代表实战闭环。
- 弱项牌组离线 Top-1：quest-druid 80.82%、quest-warlock 84.19%、egg 74.82%、hist_053 86.18%、solo_7 88.20%、DH 81.61%。
- caution（现行文案）：模型闭环胜率 12.50%（240 局），CI 与基线/前序迭代重叠，非统计显著稳定爬升；较历史最高 best 17.50% 回撤 5.00pp，部署建议沿用 best 权重；距 65.23% 锚点仍远，当前闭环不计达标。离线 Top-1 不代表实战，专家 Node sanity 另列。

### HP 保真双口径（`hpFidelity`）

| 口径 | 一致率 | 门槛 A | 说明 |
| --- | ---: | ---: | --- |
| 全通道 full_channel | 85.01% | 90% | 含协议 blocked 槽 t0–t4(84–88)、t11(95)；隐藏信息协议下不可补齐，全通道 A 在协议前提下不可达 |
| 协议合规可达 reachable_channel | 73.33% | 90% | 条件一致率 85.26%；排除 blocked 槽后的可达 dense 通道 + 已 100% 对齐的 token/动作通道；天花板 = 可达通道已对齐步中 top1 一致数 / 全部决策步 |

- blocked 槽：[84, 85, 86, 87, 88, 95]；dense 未解释置零 2（50 局 slot 30 ready 潜力边界槽）；注册时间槽 75,427；token 集 100% 对齐。
- 100 局重放一致率 84.85→84.82；t10 缺口 128→0，t9 余 83；S 级 blocked。旧口径 74.58%/66.33% 非桥接口径，分离保留。

### V77 PPO 在线闭环（`loop`）

- 当前 round-12（phase eval），`acceptedRef=null`（候选未回灌）；门禁 reject，胜率 0.3187，Δ CI [−0.4708, −0.2417]。
- 累计基线 34,600 局 / 618,835 决策 / 0 失败；旧 16 维 loop r9–12 全 reject、acceptedRef=null，与新 V77Net 接管结果分列，不混用。

## 5. V77Net 接管对局（`v77net` · Python 侧车只读推理）

| 对手 | 胜/局 | 胜率 | Wilson 95% CI | 配对 Δ CI | 失败/桥接错误 |
| --- | ---: | ---: | --- | --- | ---: |
| score | 40/96 | 41.67% | [0.3231, 0.5166] | −0.1667 [−0.3750, 0.0208] | 0 / 0 |
| greedy | 41/96 | 42.71% | [0.3328, 0.5270] | −0.1458 [−0.3542, 0.0625] | 0 / 0 |
| uct-strong | 50/96 | 52.08% | [0.4220, 0.6180] | +0.0417 [−0.1458, 0.2292] | 0 / 0 |

- 审计：8,338 决策 / 8,338 已核，对手手牌泄漏 0；轨迹 `training/v78-ppo/trajectories.jsonl`（16.2MB）；侧车 `training/v78-ppo/v77_sidecar.py`（只读复用 v77 模型/编码）。
- 轨迹回报微调验证（`finetune-check.json`）：records 8,338 / train 6,534 / val 1,804；val CE **0.2429** / Top-1 **0.9424** / vLL **0.1681**；`weightsWritten=false`，未写回权重；一致性注记：掩码 argmax 与记录动作一致率，接近 1 表示编码→合法动作对齐闭环成立。
- 限制：V77 权重训练于 HsSim hidden greedy 观测，本评测在 JS 引擎内对局，规则实现存在口径差；侧车只推理不训练，本轮未改写任何 V77 权重。

### 真 RL 第二轮（`v77net.rl` · round2；r1→r2 300 局前后复评）

- 判定：`rlIteration=2`、`significant=false`、`qualified=false`；备注"真 RL 链路两轮打通（GAE/λ-return 价值目标、KL 早停、课程实消费），但两轮均未检出显著提升，且 R2 有熵升/KL 逼近早停的偏离风险"。与旧 96 局基线（41.67/42.71/52.08）分列，不混写。
- 采样探索（6000 episodes，三对手各 2000 局双向；hiddenInfo=true；seedBase 781202；sample=true，温度 1.0；阶段 C-后期）：

| 对手 | 采样局 | 胜率 | Wilson 95% CI |
| --- | ---: | ---: | --- |
| score | 2000 | 30.10% | [0.2813, 0.3215] |
| greedy | 2000 | 40.85% | [0.3872, 0.4302] |
| uct-strong | 2000 | 23.05% | [0.2126, 0.2495] |

- 审计：决策 179,820；old-logp 缺失 0；对手手牌泄漏 0；logpCoverage 1.0。
- 课程：外部权重 greedy .079908 / score .114761 / mcts .065557 / lookahead .092209 / uct-strong .147565；奖励 1880 胜 / 0 平 / 4120 负，bonusTotal 287.25；BC 对手 uct-strong/score/greedy，bcWeight .3、maxTrajectoryRatio .25；consumedConfig 6000。
- PPO 回灌：records 179,820 / train 144,172 / val 35,648；配置 γ .99、λ .95、clip .2、lr 3e-5、epochs 6、batch 128、entCoef .01、valueCoef .5、bcCoef .3、价值目标 λ-return（G_t=GAE_t+V_old(s_t)，标签 clip 0..1，价值头 BCE；三模式可配）、KL 早停 0.08、maxGradNorm 1.0；末轮 Top-1 .8659、valueLogloss .3648、approxKL .0826、熵 .4253。
- 偏离风险：熵 .2946→.4253（持续上升），KL .0826 已 ≥ 早停阈值 .08（ep6 触发），存在策略偏离风险；val Top-1 .8753→.8659、vLL .3460→.3648（ep2 见底 .3453 后回升）。
- 前后同口径复评（300 局/对手、50 套×3×双向、种子 782201、argmax；前后两次独立对局、未逐局配对，差 CI 为两比例 Wald 近似 n=300/臂；before=r1、after=r2）：

| 对手 | 前 r1 | 后 r2 | Δ（后−前） | Wald 95% CI | 显著 |
| --- | ---: | ---: | ---: | --- | --- |
| score | 96/300 = 32.00% | 96/300 = 32.00% | 0.00pp | [−7.47, 7.47] | 否 |
| greedy | 130/300 = 43.33% | 126/300 = 42.00% | −1.33pp | [−9.24, 6.58] | 否 |
| uct-strong | 72/300 = 24.00% | 71/300 = 23.67% | −0.33pp | [−7.15, 6.49] | 否 |

- 三对手 0 失败 / 0 桥接错误 / 0 泄漏；全部 CI 跨 0，**未显著提升**。独立 evalR1/evalR2 300 局块同口径落盘可读。

#### round1 历史 96 局（v78-best→r1，保留对照，不与 R2 300 局混比）

- 采样：6000 episodes / 179,518 决策 / old-logp 缺失 0 / 泄漏 0；score 32.07% [.3007,.3415]、greedy 42.13% [.3998,.4430]、uct-strong 32.75% [.3073,.3484]；奖励 2138 胜 / 2 平 / 3860 负，bonus 344.10。
- PPO：records 179,518 / train 142,135 / val 37,383 / 4 epochs；末轮 Top-1 .8941、vLL .4014、approxKL .0401、熵 .2532。
- 96 局前后复评：

| 对手 | 前 v78-best | 后 r1 | Δ（后−前） | Wald 95% CI | 显著 |
| --- | ---: | ---: | ---: | --- | --- |
| score | 39/57 = 40.63% | 36/60 = 37.50% | −3.13pp | [−16.93, 10.67] | 否 |
| greedy | 43/53 = 44.79% | 45/51 = 46.88% | +2.09pp | [−12.00, 16.18] | 否 |
| uct-strong | 36/60 = 37.50% | 35/61 = 36.46% | −1.04pp | [−14.70, 12.62] | 否 |

## 6. 开源 AI 校准 / 改进曲线 / 课程控制器（`openSource`）

### 规则校准（`rule-calibration.json`）

- 机制行 19、抽样关键卡 13；resolved 6、open 不一致 0、blocked 0、partialPass 1、M6 对照 34 卡。已解决项：M1 mulligan keep-all 统一；M2 played 历史投影（仅我方公开打出牌、最近 24 张）；M3 CHOICE 选项编码；M4 Fireplace 手牌类型映射；M5 SoloStone 11,867 / Modern 8,303 静态普查；M7 Modern oracle 回喂（1 局 49 决策 0 错误 Completed）。
- M6 逐卡对照（`m6-golden-diff.json`）：consistent **9** / inconsistent **0** / partial **12** / notComparable **13**；partial 与 notComparable **不等于等价**，不得写成一致。
- 主评测（`open-engines-report.json`）：TavernLab-HSsim 1 局 / 1 completed / 29 决策 / 0 错误 / rc 0；SabberStone-Modern 1 局 / 1 completed / 49 决策 / 0 错误 / rc 0。

### 改进曲线（`improvement-curve.json` · 不构成提升证据）

| 对手 | 旧基线 1024 局 | 接线检查点 64 局 | v78-best 基线 1024 局 | 备注 |
| --- | ---: | ---: | ---: | --- |
| uct-strong | 337/1024 = 33.01% [0.3020, 0.3595] | 30/64 = 46.88% [0.3518, 0.5893] | 344/1024 = 33.64% [0.3081, 0.3659] | 小样本检查点，权重未更新 |
| score | 437/1024 = 42.97% [0.3997, 0.4602] | 24/64 = 37.50% [0.2667, 0.4975] | 379/1024 = 37.30% [0.3440, 0.4031] | 小样本检查点，权重未更新 |
| greedy | 466/1024 = 45.51% [0.4248, 0.4857] | 23/64 = 35.94% [0.2529, 0.4818] | 453/1024 = 44.29% [0.4127, 0.4735] | 小样本检查点，权重未更新 |

- `postTrainingComplete=false`、`postTrainingGames=0`（不伪造提升）：检查点由既有 v77 评测 harness 在 v78 接线路径下驱动真实 SoloStone 对局；受保护 V77 训练主循环尚未调用课程控制器，无 PPO/权重更新，胜率与基线的差不构成提升证据。v78-best 基线为本轮当前权重（seedBase 771101，CUDA）；旧基线 round-3 受测侧为 14m-v3best/CUDA，协议不同不可直接相减。

### 课程控制器（`consumed-config.json`）

- 阶段 C-后期（对外挑战为主，压测稳健性与终局处理）；6000 episodes（score/greedy/uct-strong 各 2000）；奖励 2138 胜 / 2 平 / 3860 负，bonusTotal 344.10；过采样倍数 uct-strong ×1.6 / score ×1.4 / greedy ×1.3；困难胜利加成 uct+.25 / score+.15 / greedy+.10；外部对手权重 greedy .079908 / score .114761 / mcts .065557 / lookahead .092209 / uct-strong .147565；自对弈权重 .5；排除 random；BC 对手 uct-strong/score/greedy，bcWeight .3、maxTrajectoryRatio .25。
- 接通采样/奖励/BC 配置，但 `notWired`：受保护 V77 训练主循环尚未直接调用本控制器，真实 PPO/更新仍在原训练进程内。

## 7. 开源 AI 分项（14m-v3best，Wilson 95% CI / Elo，1024 局/对手）

| 对手 | 胜/局 | 胜率 | Wilson CI | Elo |
| --- | ---: | ---: | --- | ---: |
| random | 861/1024 | 84.13% | [0.8177, 0.8624] | 1000 |
| greedy | 466/1024 | 45.51% | [0.4248, 0.4857] | 1320 |
| score | 437/1024 | 42.97% | [0.3997, 0.4602] | 1338 |
| mcts | 618/1024 | 60.35% | [0.5732, 0.6330] | 1216 |
| lookahead | 506/1024 | 49.61% | [0.4655, 0.5267] | 1292 |
| uct-strong | 337/1024 | 33.01% | [0.3020, 0.3595] | 1412 |

## 8. 监控实现与校验

- 后端：`scripts/monitor-server.mjs` `buildV77Training / buildV78Training / buildDataset / buildLoop`，扩展 `buildHpFidelity / buildHpTraining / buildOpenAi / buildTraining100M / buildV77L1 / buildV77Net / buildOpenSource`；open-eval 容错回退最新 `summary-round*.json`；HP 闭环按 `kind` 区分 modelClosedLoop / expertSanity，达标门槛 65.23%。
- 前端：`monitor/progress.js` `renderV78`（数据规模、V77 训练、v78 最终训练 + v78 L1 门禁 + data-v3 审计 + RL 未做标注、V77 L1 门禁+smoke、HP 保真双口径+运行时冒烟、HP 闭环序列+RL 迭代+采集基线、PPO loop、开源 AI 对战、V77Net 接管、开源校准/曲线/课程、100M 达成+协议口径）；`monitor/index.html` `#v78Card/#v78Summary`；空数据分支已覆盖。
- 测试：`scripts/monitor-test.mjs`，`node --check` 全过，**218/218** 通过（含 100M 台账/里程碑 0 泄漏/空闲基准/残留 0、保真双口径与 blocked 槽、HP RL iter1–5 序列 9 条、iter5 30/240 12.50% 与 Wilson [0.0890,0.1728]、分套 6 牌组、iter5 训练 1600 局/51,227 步/9.97%、bestClosedLoop 独立保留 iter4 42/240 17.50%、iter5 采集 hist 0.83%/DH 5.83%、价值校准 MSE 0.0524→0.0517/ECE 0.0458、回撤 5.00pp 标注、V77Net 旧基线三对手 96 局 CI/审计/微调验证/未写回、真 RL round2 6000 episodes/179,820 决策/0 泄漏、采样 score 30.10%/greedy 40.85%/uct 23.05%、课程 1880/0/4120 bonus 287.25、PPO 179,820/144,172/35,648/6 epochs/λ-return/KL 早停 .08、末轮 Top1 .8659/vLL .3648/KL .0826/熵 .4253、300 局 r1→r2 三对手 Δ 与 Wald CI 全跨 0 不显著、偏离风险熵升/KL 触发早停、round1 96 局历史块保留（179,518/142,135/37,383/4 epochs）、evalR1/evalR2 独立 300 局块、开源校准 resolved 6/open 0/blocked 0、M6 9/0/12/13、主评测 29/49 决策 0 错误、v78-best 基线 1024 三对手胜率与 Wilson、postTrainingComplete=false/postTrainingGames=0、课程 6000 episodes/notWired、v78 ep2 best 指标与 v78 L1 37.86% reject/持平对照、data-v3 维度/OTHER/OOV/武器在场/ACTIVATE_LOCATION 零样本、RL 未做标注、闭环归属标记、65.23% 门槛、iter1 采集基线非战绩、HP 运行时冒烟、loop 与 status.json 一致、教师集 12,667,256 例 / 138,644 局 / 95 npz、合计 22,895,099、旧 L1 latest 37.86% reject、before 36.68% 对照、子集 43.75% 参考、smoke 4/8 非全量、uct 1412 并入、pending 为空、Wilson CI 归一、DOM v7.8 卡）。
- 重启：仅重启 monitor-server 自身（pid 22512，旧 pid 37948 已退出）；未停 server.py:8765 等常驻进程，未改训练/评测脚本，未 bump 版本号，未 build，未 push。

## 9. 发布准备状态（待最终数字确认后执行）

- 待办（本轮未执行）：bump 7.8.0；写 README v7.8 节与 `training/v78-report.md`；跑全量测试 → `build-web.ps1` / `build-android.ps1`（先设 `$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'`，否则 esbuild Access denied）；双视口 CDP 校验（注意重跑偶发竞态）；commit/push → CI Release。
- **未经主控确认最终数字前不 push、不发布。**
- 阻塞/待补：
  - HP 保真未达 A；全通道 85.01% / 可达天花板 73.33% 均 <90%，S 级受隐藏信息协议限制不可达。
  - HP 模型闭环 latest 12.50%（RL iter5，30/240，较 best iter4 17.50% 回撤 5.00pp）未达 65.23% 锚点；240 局、Wilson CI 与基线/前序迭代重叠，非显著，需更多对局与弱项过采样。PPO loop round-12 reject（0.3187），候选未回灌。
  - 第三方候选（SabberStone-Modern / TavernLab-HSsim）未上桌，AGPL 隔离在 `.tmp` 与 `third_party`。
  - V77 离线 val 不等于在线强度；L1 已 reject，待弱项过采样与后续轮次。v78 训练已完成、L1 37.86% 与旧 ep3 持平未提升；RL 待轨迹补齐 old-logp/GAE 后再训。
  - L2/L3 门禁未开展。
