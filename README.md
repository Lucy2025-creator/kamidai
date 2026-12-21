# 神代牌战 KAMIDAI

> 炉石式卡牌对局 × 杀戮尖塔式远征 —— 执一纸神代契约，召唤百鬼与式神。

**v7.8 · SoloStone 真实隐藏信息 100,000,000 局达成 + V77Net 11.1M 真 RL 两轮（on-policy 6000 局/轮、old-logp 100%、λ-return 价值目标、KL 早停、课程实消费）+ HP 闭环 iter4 17.50%/iter5 12.50% + 开源 AI 6 项修复/M6 逐卡对照/Modern 回喂 + 保真冻结双口径**

## v7.8 · 本次更新（当前版本；达标/未达标分列）

> 完整阶段报告：`training/v78-report.md`；专项文档：`docs/v78-{ppo-v77net,open-ai,dashboard,v77-retrain}.md`、`docs/v77-{hp-train,hp-fidelity}.md`；看板 `http://127.0.0.1:5190/`。**一句话：100M 达成、V77 编码修复并重训、V77Net 真 RL 链路两轮打通、开源规则对照补齐；但 V77 L1 37.86% reject、RL 两轮未显著提升、HP 闭环未爬坡（iter5 回撤）、保真 A/S 协议不可达，均未冒充达标。**

| 模块 | v7.8 实现与真实结果 |
| --- | --- |
| SoloStone 100M 达成 | `training/v71/solo/ledger.json` **totalGames=100,000,000**、running=false、completedAt=2026-12-21T08:04:04.221Z、failures=131；决策 3,990,947,695、局面 1,178,394,273；收官 `v74-fast-native`（C# HsSim hidden，5 proc×4 线程，371 波）会话 27,808,630 局、胜率 .5365、熵 1.8976、weightUpdates 7,391,512；生产 gps **608.3**，空闲 JS 2×300 局均值 189.75 g/s（口径不同）。**泄漏口径如实**：本轮 fast 只落聚合统计、无 obs-stream 逐局分片，0 泄漏为协议口径（HsSim hidden + 公开特征），非逐局扫描结论。里程碑 `training/v78-100m-milestone.json`、`docs/v71-solo-100m.md` §9。**未达**：gps 未到 750–800。 |
| V77 数据 v3 + 重训 + L1 | data-v3：234 片/10,227,843 行/175,500 局，global 20，self/foe OTHER 0.0%，OOV 0，武器在场 14.1229%；11,116,836 参数。BC v78-full 2 epoch：ep1 CE .3440/Top1 .9854/vLL .4448；**best ep2 CE .3280 / Top1 .9916 / typeCE .0052 / typeTop1 .9980 / vLL .4181 / deckAcc 1.0**（val n=55,458，score .53705）。L1 1104 局：**418 胜/686 负=37.86%** [.3505,.4076]，Δ −.2428 [−.2989,−.1866]，失败 0，**reject**；先手 43.30%/后手 32.43%，与修复前 37.86% 持平。离线 Top-1 未转化为头对头强度。`docs/v78-v77-retrain.md`。 |
| V77Net 真 RL（最高优先） | 两轮端到端链路打通：每轮 **6000 episodes / 每对手 1000 局×双向换边 / 隐藏信息 / 固定种子**；R1 179,518 决策、R2 179,820 决策；**old-logp 覆盖率 100%、手牌泄漏 0、失败 0、桥接错误 0**；PPO clip 回灌策略+价值头，candidate 落 `candidate-rl/`、`candidate-rl2/`，**未覆盖**源权重与 `expert-weights.js`。**课程真接通**：`curriculum_controller.mjs`/`curriculum-rl.json` 实消费，阶段 C-后期 uct×1.6/score×1.4/greedy×1.3、奖励加成 uct+.25/score+.15/greedy+.10、BC .3/轨迹上限 .25；R1 bonus 344.10、R2 bonus 287.25 验算一致。**R2 改进**：价值目标对齐 λ-return（`G_t=GAE_t+V_old(s_t)`，clip 0..1，BCE；三模式可配）+ `--kl-stop 0.08` + 梯度裁剪；R2 ep6 触发 KL 早停（approxKL .0826>.08），val top1 .8753→.8659、vLL .3460→.3648、熵 .2946→.4253。**复评如实**：R1 96 局/对手 score 40.63→37.50（Δ−3.13pp）、greedy 44.79→46.88（+2.09pp）、uct 37.50→36.46（−1.04pp），差 CI 全跨 0；R1→R2 300 局/对手（50 套×3×双向）score 32.00→32.00（Δ0）、greedy 43.33→42.00（−1.33pp）、uct 24.00→23.67（−0.33pp），差 CI 全跨 0 → **两轮均未检出显著提升，不宣称变强**；R2 有熵升/KL 逼近早停的偏离风险。`docs/v78-ppo-v77net.md` §8–§9。 |
| HP 闭环（iter4/iter5） | iter4 **42/240=17.50%** [.1322,.2281] 当前最佳；iter5 采集 hist_053 120 局 1 胜 0.83%、DH 120 局 7 胜 5.83%；修复 `dagger_label.py` 的 `legalActions` 回退后 DH 2,000 条、hist 1,200 条（timeouts/bridgeRestarts 0），共载入 7,200 条专家标签。iter5 训练 1600 局/51,227 步（159W/1440L/1D，9.97%），AWR/正样本过采样+教师价值引导 450 步/1 epoch wall 1021.9s；**真闭环 240 局（6 弱项×40，`--no-offline`）30/240=12.50%** [.0890,.1728]，ourFailures/hpFailures=0：druid 15.0%、warlock 30.0%、egg 12.5%、**hist_053 1/40=2.5%**（仅形式破零，Wilson 下界 0.44% 不算有效突破）、solo_7 5.0%、**DH 4/40=10.0%**。较 iter4 **回落 5.00pp**，未形成爬升；目标 17.5→≥30→≥50→>65.23% 未达；短搜索/rollout 价值引导未实现；57×400 未启动。`docs/v77-hp-train.md` §6.9。 |
| HP 保真（冻结边界） | 全通道聚合 **85.01% B**（smoke/50/100 局，100 局 84.82%、50 局 85.24%）；协议可达上限 **73.33%**、条件一致率 **85.26%**，均 <90%；blocked 槽 84–88/95（t0–t4 对手手牌 age/mulligan、t11 deck 后验）在隐藏信息协议下不可重建；t9 余 83、t10 0、temporal 登记 75,427、未解释 dense 2；C# 运行时冒烟 2 局 exit0/hpFailures 0。**A/S 不可达，到此为止，保留边界与证据**。`docs/v77-hp-fidelity.md`。 |
| 开源 AI 规则/M6/主评测 | **6 项 open 不一致 M1–M5、M7 全部 resolved**（keep-all 统一、最近 24 张公开打出牌、选项编码表、手牌类型枚举映射、SoloStone 11,867/Modern 8,303 静态普查、Modern 回喂）。**M6 逐卡黄金对照 34 卡**：consistent **9** / inconsistent **0** / partial **12** / notComparable **13**（Fireplace 卡库缺 9,611 卡；可比字段 engine-mismatch 0；partial/notComparable 不等于等价）。**Modern 回喂** 1 局 49 决策 0 错误 Completed；**TavernLab** 1 局 29 决策 0 错误；均纳入 `run_open_engine_eval.py` 可重复入口（冒烟规模）。**v78-best 基线** 1024 局/对手 0 失败：uct-strong 33.64% [.3081,.3659]、score 37.30% [.3440,.4031]、greedy 44.29% [.4127,.4735]；**训练后点 postTrainingComplete=false/postTrainingGames=0**，未伪造提升。`docs/v78-open-ai.md`。 |
| 看板 / 测试 / 发布 | 5190 已同步 V77 RL 两轮、HP iter1–5（latest iter5 12.50%，best iter4 17.50%）、开源 M6/主评测/v78 基线、gate 状态；`monitor-test.mjs` **218/218**（5190 pid 22512）；回归：v5 kernel **130,987/0**、v65 **70/0**、v75-eval `--with-ppo` **42/0**、v77-iso **12/0**、`test_v77.py` **52 项**。版本 **7.8.0**，构建 Web+APK、双视口 CDP、push 触发 CI 自动 Release（Web zip + Android APK），发布说明按本报告达标/未达标分列。 |
| 诚实局限 | ① V77 L1 37.86% reject；② V77Net 真 RL 两轮均未显著提升，R2 熵升/KL 早停触发；③ HP iter5 回撤至 12.50%，hist 仅形式破零 1/40，未实现 rollout/搜索价值引导；④ 保真 A/S 协议不可达；⑤ M6 仅 9/34 consistent，12 partial/13 not-comparable；Modern/TavernLab 仅冒烟规模；⑥ 开源 1024 局 post 曲线为 0；⑦ 100M gps 608.3 未达 750–800，泄漏为协议口径非逐局扫描；⑧ 未停止常驻 `server.py:8765`；大体积数据/轨迹/权重/AGPL 隔离目录不入库。 |

## v7.7 · 历史版本（HP 保真 B 86.21% + 开源 2,304 局/Elo + 14M v3 6 epoch + V77 开训）

> 完整阶段报告：`training/v77-report.md`；专项文档：`docs/v77-{hp-fidelity,hp-train,open-ai-eval,representation,teacher-data,online-loop,dashboard}.md`；看板 `http://127.0.0.1:5190/`。后台常驻：V77 全量 GPU 训练（`training/v77/train-v77-full.pid` / `train-v77-full.launched`）、100M fast pipeline（`.tmp/v74-fast/pipeline.pid`），HP 采集/评估已收尾，不干扰常驻训练。

| 模块 | v7.7 实现与真实结果 |
| --- | --- |
| HP 桥接保真（`training/v77/hp-fidelity/`） | 修复 sentinel/1-based 实体映射/zone6-8/效果原子 attrs/奥秘 dense[83]/PlayHistory t9-t10 后：2 夹具 4,936 步 / 42,950 动作，**0 失败 / 0 fallback，token 集 100% 对齐，动作字段命中 100%**；replay top1 **86.21%**（smoke 89.83%、50 局 86.16%），score MAE 0.64590、排序相关 0.90924。**等级 B，未到 A（≥90%）/S（≥95%+协议一致）**：S 与隐藏信息协议内在冲突（t0–t4 对手手牌 age/mulligan、t11 deck 后验不可重建，禁私有数据伪造）；t5–t8 需 host 上一回合快照；非 temporal 残余 5,074 格；100–200 局全量重放与 C# 载荷编译未验证。旧 74.58%@118 仅是自身确定性对照。 |
| HP 满血轨迹与蒸馏（`training/v77/hp-train/`） | 6 弱项镜像双向采集 **19,263 决策 / 0 泄漏 / 软标签覆盖 99.86% / 桥接失败 27**；剔除 27 失败 + **15,665 条分数动作错位**（编码器升级后过滤子集映射未暴露）后干净集 **3,571 例 / 444 局**。r3 CPU 3 epoch：val（683）CE 1.1682 / top1 63.25% / KL 0.2069 / vLL 0.4344；全量离线（3,571）CE 1.1126 / top1 68.19%，分牌组 solo_7 81.96%、hist_053 80.14%、quest-druid 66.67%、quest-warlock 66.07%、egg 63.59%、DH 55.71%（r2 为 26 局小样本不同划分，不严格对比）。`policy_server.py` 已接入宿主，r2/r3 各 1 局 smoke 0 失败；**6 套模型完整闭环未跑**；24 局 83.33% 为 Node 专家 sanity（每套 n=4，不作结论）；未达 57 套×400 或 >65.23%/>75–80%；AGPL 隔离 `.tmp`/third_party 未入发布。 |
| 开源 AI 评测/课程/Elo（`training/v77/open-eval/`） | 12 matchups / 2,304 局 / 0 失败（每对手 192 局，全部 sampleSufficient=false）。14m-v3best：random 83.59%、greedy 47.40%、**score 41.67%** [34.92,48.74]、mcts 59.64%、lookahead 60.42%、uct-strong 49.74%；v65-anchor：82.81%/53.91%/50.78%/65.63%/63.54%/54.17%。Elo round-2：score 1306 > v65-anchor 1297 > greedy 1275 > uct 1265 > 14m-v3best 1261 > lookahead 1194 > mcts 1189 > random 1000。课程 A/B/C 已落盘（C：self .50 + external greedy .15/score .20/mcts .20/lookahead .225/uct .225，random 0）；SabberStone-Modern 缺桥接、TavernLab 缺环境，blocked。 |
| 14M v3 全量完成（`training/v75/scaling/`） | 6 epoch 全部跑完（总 11,988s）：ep1 CE 0.4260/Top1 97.56%/vLL 0.4553 → ep2 0.4019/98.94%/0.4466 → ep3 0.3970/99.04%/0.4437 → ep4 0.3891/99.29%/0.4416 → **ep5 best 0.3874/99.38%/typeCE 0.0399/typeTop1 99.83%/vLL 0.4349** → ep6 0.3880/99.40%/0.4348（composite 未超 ep5）。10,227,843 决策/175,500 局/117 分片/val 103,804；吞吐 3,777–4,595 smp/s。仅离线模仿指标，未做在线 L1 验收。 |
| V77 表征 GPU 放量（`training/v77/`） | `V77Net` **11,115,620 参数**（dim288、3 层 Transformer 8 头、动作维 64、V=8405）；数据 234 分片 / **10,227,843 决策 / 175,500 局**（3 worker 流式，0 泄漏，38 单测）。watcher 在 v3 退出后 06:44 自动启动全量 GPU 训练（3 epoch、batch512、lr2e-4、val 6 分片、patience2）；06:48 首个日志 ep1 step200 loss 1.1848/nll 0.7424/v 0.6325/**841 smp/s**，推算约 3.4h/epoch；**尚无完整 epoch/val，不宣称效果**。 |
| 教师数据与 Reanalysis（`scripts/v77-*`） | 教师分片 finalize：**34 npz / 4,423,063 examples / 57,004 局 / failed=0 / clean=true hits=0**（score 36,000 局/2,496,632 例/软标签 1.0；mcts 21,000 局/1,926,204 例/软标签 0；lookahead 2 局/101；uct 2 局/126；greedy 0）。visit 软标签不可导出（exe 字符串扫描 0，JS n/q 未暴露）。加 scaling 合计 **14,650,906 ≈ 14.65M**，距 20M 缺口 **5.35M**。Reanalysis 5000 样本：R1/R2/R3 vLL 1.1634/1.8272/2.3937，Top1 .5090/.4940/.5030，CE 1.5681/1.7834/1.8992；口径受限不可直比 v76 基线，10M 全量/Top-1 找回 sweep 未做。 |
| PPO 同构动作头（`training/v77/loop/`） | `ppo_train.py` 重构 IsoActorCritic（stateFeatures 20/actionFeatures 16/HIDDEN 32，schema v77-ppo/2），Python↔JS 回灌一致：`v77-iso-test` **12/12**（argmax 12/12，logit max diff 5.73e-8，prob 2.21e-8，value 4.29e-8）。pilot round-001 600 局/11,317 决策/0 失败：val CE 1.5276/Top1 33.13%；对 greedy 28.33%、score 28.13%、prev-gen 52.29% → **reject，acceptedRef=null，未回灌 `expert-weights.js`**。弱项 warlock 7.41%、DH 19.35%。需更大轮次/弱项过采样。 |
| 100M/监控/发布 | 100M 到 **79,071,370 局**（gps ~559，剩余 ~20.9M）。5190 已重启为更新版（PID 34496），`/api/live-policy` 实测暴露 hpFidelity(B/86.21/0 失败)、hpTraining(19,263/6 弱项/专家 sanity 标识)、openAi(6 对手/Elo/课程)、l1.levels、training100m(79.07M)；`monitor-test` 96/96。回归：v5-test 130,987/0、v65-test 70/0、v75-eval --with-ppo 42/0、v77-iso 12/0；build 7.7.0 成功（JS 6,519.74kB/gzip 1,114.13kB）；CDP 双视口 26/26。 |
| 诚实局限 | ① HP 保真 B 未到 A/S，S 与隐藏协议冲突，残余 5,074 格；② HP 训练 15,665 错位剔除、干净集仅 3,571 例，模型闭环未跑，24 局是专家 sanity 非权重战绩；③ 开源 AI 每对手仅 192 局，全部样本不足，对 score 41.67%；④ V77 刚开训无 val，约 841 smp/s；⑤ 数据 14.65M 缺口 5.35M；⑥ PPO 仍 reject 未回灌；⑦ 14M v3 无在线 L1 验收；⑧ 100M 未完成，gps 未达 750–800。 |

## v7.6 · 历史版本（14M 全量多 epoch 训练进行中 + 10,227,843 决策/175,500 局扩产达标 + L1 两轮 42.84%/43.21% 未过 + reanalysis 价值修复 + 在线闭环 PPO 1,500 局 + 100M 续跑至 71M+）

> 完整阶段报告：`training/v76-report.md`；看板：`docs/v75-training-dashboard.md`、`docs/v76-14m-full-training.md`；L1：`docs/v76-l1-eval.md`；reanalysis：`docs/v76-reanalysis-value-fix.md`；在线闭环：`docs/v76-online-loop.md`。后台常驻：14M v3 训练（`train-14m-full-v3.pid`）与 fast pipeline（`.tmp/v74-fast/pipeline.pid`），watchdog `scripts/v76-keepalive.ps1` 守护。

| 模块 | v7.6 实现与真实结果 |
| --- | --- |
| 14M v1 全量多 epoch（`tag=14m-full`） | 6.03M 决策/103,500 局/69 分片，13,745,807 参数，batch512，lr2e-4 cosine+warmup，8 epoch 计划+patience2 早停，val 4 分片整局 holdout n=68,726。**ep1：CE 0.3761、精确动作 Top-1 0.9735、typeCE 0.0247、typeTop1 0.9911、vLL 0.4742（best，score 0.6132）**；ep2：CE 0.3530/Top-1 0.9832/typeCE 0.0195/Top1 0.9940 但 **vLL 0.6982（价值过拟合）**；ep3：策略 logits 过置信 **CE 7.1217**/typeCE 2.9674（Top-1 仍 0.9639）、vLL 0.4776 → early stop noImp=2，best 保留 ep1。吞吐 4725/4858/4046 samples/s；GPU 均值 58.9/59.1/55.4%、P95 76/75/72%。已核对 1M×1ep 旧结果（CE 0.4439/Top-1 94.62%/vLL 0.4714）提升。事故：01:15 首轮异常退出（原因未完全定位、日志被旧 watchdog 覆盖）；修复 `--resume 1`/日志保留/done 检查后 01:27 重启完整跑出 ep1–3。 |
| 14M v2 全量续训（`tag=14m-full-v2`，已中止） | **10,227,843 决策 / 175,500 局 / 117 分片**；6 epoch、lr1.5e-4、wd0.02、dropout0.15、value dropout0.2、value/policy label smooth 0.05、辅助权重 value0.4/deck0.05/bag0.02、val 6 分片整局 holdout。02:23 启动，**ep1 在 step~8000 后发散**（train loss 0.873@6800 → 0.922@8000 → 4.57@9600 → 39.45@12000 → **112.47@14400**，nll 112.17）；未完成 ep1 无 val/checkpoint，已中止并归档证据 `training/v75/scaling/v2-divergence.json`、`train-14m-full-v2.diverged.log`。 |
| 14M v3 稳定续训（`tag=14m-full-v3`，运行中） | 中止 v2 后立即重启：**lr 5e-5、wd 0.05、dropout 0.15、value dropout 0.2、policy label smooth 0.1、value label smooth 0.05、新增 z-loss 1e-4（logsumexp² 惩罚抑制 logits 过置信）、辅助权重 value0.4/deck0.05/bag0.02、6 epoch、117 分片 / 10,227,843 决策、val 6 分片**；启动 02:57 左右，step400 train loss 1.3315、nll 0.9576、3,637 smp/s、GPU 78%；**发布时无完整 epoch/val 数字，不宣称达标**；watchdog `v76-keepalive.ps1` 已切换守护 v3。 |
| 10M 数据扩产 + 在线新标签 | 新增 w6–w13 **72,000 局 / 4,198,249 决策 / 48 npz**；合计 **10,227,843 决策 / 175,500 局 / 117 npz / 9.79GB / 0 泄漏**。首轮 12/48 进程 OOM，改 500 局分片/2 线程重试补齐；流式编码 1,265s（3,318 决策/s）。在线标签管线 `scripts/v76-online-label-collect.mjs` 验证 **1,000 局 / 61,318 条 / 0 泄漏**（不改正在跑的 pipeline，供下一轮可选开关挂载）。强教师扩采（score/lookahead/HP/visit）未做，当前仍 greedy 教师。 |
| L1 验收（vs 部署 v6.5 锚点） | 桥接 `scripts/v76-l1-eval.mjs` + `training/v75/l1/net_sidecar.py`；修复卡 ID 大小写归一化（`hs_` 前缀与新 ID 映射；OOV 0.55%）和 `build_item` 读 hand 的 bug。两轮均为 69 套 / 1104 局 / 双向换边 / 隐藏信息 / 0 失败：**weights-14m-1m-e1** 胜率 **42.84%** [0.3995,0.4578]、配对 Δ −0.1431 [−0.2011,−0.0833] → **reject**（先手 46.01%/后手 39.67%；弱职业 druid 21.88%、warlock 25.00%、shaman 28.13%、mage 30.36%；0% 牌组 10 套）；**weights-14m-full-best（ep1）** 477 胜 / 627 负，胜率 **43.21%** [0.4031,0.4615]、配对 Δ **−0.1359 [−0.1920,−0.0779]** → **reject**（先手 46.20%/后手 40.22%；相对 e1 仅 +0.37pp；弱 druid 20.83%、mage 25.89%、warlock 29.17%、shaman 31.25%；0% 牌组 12 套）。动作模仿 Top-1 97%+ 但头对头仅 43%，瓶颈在泛化/价值判断或 JS↔SabberStone 口径差，下一步在 HsSim 原生引擎对照。L2（HP A/S 保真、57 套每套正胜率）、L3（理解力）未开展。 |
| Reanalysis 价值修复 | 根因：价值自举漂移（R2/R3 教师价值混入自身预测）；修复为价值头全程锚定终局行动方胜负（y=胜1/负0/平0.5）+ value dropout0.2 + wd + 修复权重导出索引。三轮 vLL **0.6318→0.7280→0.8144** → **0.5295→0.5215→0.5220** 稳定；代价：Top-1 0.5257/0.4677/0.5528（旧 0.550/0.512/0.574）、CE 1.9886/1.9281/1.8787（旧 1.976/1.911/1.861）略降。`docs/v76-reanalysis-value-fix.md`。 |
| 在线闭环真 PPO/AC | `scripts/v75-auto-loop.mjs` + `training/v75/loop/loop-worker.mjs` + `ppo_train.py`：GAE、ratio clip0.2、anchor KL、value MSE、entropy、minibatch256、episode 划分 train/val。**round-001：1,500 局 / 27,639 决策 / 0 失败**（127.2s，CPU 4 workers，不抢 GPU）；3 epoch 后 val CE **2.7394** / Top-1 **0.3248** / value MSE **0.0275**（逐 epoch 3.610→2.855→2.739、0.053→0.333→0.325）；对固定基线 240 局/基线：greedy 26.25%、**score 28.96% [0.2301,0.3434]（门禁 reject）**、v65-anchor 25.83%、prev-gen 51.25%（不显著）；**acceptedRef=null 未回灌**。测试 `v75-eval-test --with-ppo` 42/0。 |
| 100M 续跑 | fast pipeline（4×4 HsSim，batch16000，duration 86400s）从 67,967,370 推进到 **71,391,370+**（gps ~498，winrate ~0.536，failures 0），剩余约 28.6M 局，ETA ~16h；watchdog 自动重启；16 线程是给训练/评测留 CPU。 |
| 监控/看板/测试 | 5190 进步面板新增 v7.6 · 14M 训练卡片（`/api/live-policy` 注入 `v76`，读 result JSON 实时刷新；`monitor-test` **85/85**）；看板 `dashboard.json` / `docs/v75-training-dashboard.md` / `docs/v76-14m-full-training.md` 同步；全量测试/build/双视口 CDP/CI 见发布记录。 |
| 诚实局限 | ① 14M v2 在 ep1 发散已中止，v3 刚重启无完整 epoch/val（不宣称达标）；v1 仅 ep1 best 可用且 ep3 校准崩溃；② L1 两轮 42.84%/43.21% 均未过，L2/L3 未开展，HP A/S 仍为 B 级；③ 在线 PPO 冷启动对 score 仅 28.96%、approx_kl/clipfrac 偏高；④ 数据仍 greedy 教师；⑤ 100M 完成约 71.4%，剩余 ~28.6M；⑥ 本机无炉石客户端，桌面助手仅合成帧。 |

## v7.5 · 历史版本（14M 策略-价值网络初版 + 6.03M 决策 / 103,500 局 + 6.87M V75Net + PPO 闭环骨架 + 只读桌面助手 exe）

> 完整报告：`training/v75-report.md`；训练成效看板：`docs/v75-training-dashboard.md`；14M/扩产：`docs/v75plus-scaling.md`。

| 模块 | v7.5 实现与真实结果 |
| --- | --- |
| 14M 网络与扩产（`training/v75/scaling/`） | `V75PlusNet` **13,744,042 参数**（卡牌嵌入 352 维 + 4 层 Transformer 33 tokens + 指针动作头 + 价值头 + 卡组后验/牌袋辅助头）。采集 **103,500 局 / 6,029,594 条带标签决策**（greedy 教师、隐藏信息、0 泄漏、按整局划分），量化 69 个 npz/5.77GB。1M 子集×1 epoch（179.5s，**5,570 samples/s**，bench GPU util **90.8%**）：val 精确动作 CE 0.4439 / Top-1 **94.62%**，类型 CE **0.0557** / Top-1 **98.01%**，价值 logloss **0.4714**；同数据 1M baseline20 为 typeCE 0.2111 / Top-1 0.9086 / vLL 0.5511 → **L0 通过**。**L1（vs v6.5）、L2（vs 满血 HP）、L3（理解力）未开展**；100M 只给预算评估（`docs/v75plus-scaling.md` 第 5 节），14M 未达标前不启动。 |
| 6.87M `V75Net`（`training/v75/net/`） | 卡牌 ID/文本/属性嵌入 + DeepSets + 指针动作头 + 价值/卡组/牌袋头；24,192 决策/409 局，10 epoch 25.95s（7,504 samples/s）。val 类型 CE **0.1711** vs baseline20 0.3332（Δ−0.1621，Top-1 0.9348 vs 0.8962）；价值 vLL 0.6019 vs 0.5627（**弱于基线**）；早停第 4 轮。测试 `scripts/v75-net-test.py`。`docs/v75-neural-network.md`。 |
| 评测闭环（`training/v75/eval/`、`loop/`） | `scripts/v75-{common,az-core,eval,auto-loop,diagnose,eval-test}.mjs`：固定 69 套（11 职业）、弱项牌组、配对 bootstrap/Wilson CI；主评测 **1104 局/对手**：vs greedy **50.68%** [0.4769,0.5358] 配对 Δ+0.0136 [−0.0444,0.0734]；vs score **39.09%** [0.3612,0.4186] 配对 Δ−0.2183 [−0.2726,−0.1603]，归因 0-ply 锚点 vs 1-ply score 的代差（非 bug，诊断复跑一致）。PPO 真训练元素（GAE/ratio clip/anchor KL/value MSE）；round-001 仅 **8 局/234 决策** val CE 3.0314/Top-1 0.0233，门禁 47.14% undecided、acceptedRef=null 不回灌。`docs/v75-eval-and-loop.md`。 |
| 数据/GPU reanalysis（`training/v75/reanalysis-gpu/`） | 2000 局/159,165 决策（16,809 落盘、0 泄漏）；三轮 PUCT 自举 Top-1 0.550→0.512→0.574、CE 1.976→1.911→1.861，价值 logloss 0.632→0.728→0.814 **持续恶化**；GPU 利用率均值 7.3%/峰值 39%；权重 schema 与 JS 不兼容。`docs/v75-data-reanalysis.md`。 |
| 只读桌面助手（`assistant-desktop/`） | WinForms .NET 10 单文件自包含 exe（约 116MB，`assistant-desktop/bin/Release/net10.0-windows/win-x64/publish/KamidaiAssistant.exe`）：进程/窗口检测 + PrintWindow/BitBlt 捕获 + 卡组代码解码 + 离线 OpenCV 色点/连通域识别（无 OCR）+ 只读推理面板（胜率 CI/后验 TopK/30 张预测/候选动作）；4 合成帧识别 1.0000、30 张编码回环通过、静态合规扫描通过。**本机无炉石客户端，真实捕获未实机验证**。截图 `docs/shots/assistant-desktop-app-{ui,frame-*}.png`。 |
| fast pipeline 与吞吐 | `scripts/v74-fast-pipeline.mjs` 修复 winrate（改 `(wins1+0.5*draws)/games`）、status 双写、base 防回退、failures 字段；最终跑完 **1,696,000 局 / 604.6 gps**，ledger totalGames 67,967,370。profile：隐藏信息对局引擎 `Process` 64% + create 23% + legal 11%，策略仅 2.2%；本机上限约 750–800 gps，**9,444 gps 不可达**（旧 3.7–4.2k 是 JS oracle 3.84 gps 误读）。`docs/v75-fast-pipeline.md`。 |
| 诚实局限 | ① 14M 仅 1 epoch/1M 子集离线 BC，**L1–L3 对局阶梯全未开展**，不能宣称在线强度；② 6.87M/14M 价值头仍受 greedy 终局回报噪声影响，reanalysis 价值自举漂移；③ PPO/在线闭环只有 8 局冒烟，不算有效训练；④ 桌面助手无真实炉石客户端验收；⑤ 10M+ 数据目标未继续采（现 6.03M），100M 仅预算评估；⑥ 训练数据/权重大文件不入库（本地 `training/v75/scaling/data-scale` 等）。 |

## v7.4 · 历史版本（在线策略分布 SoloStone RL 闭环与 100M 旧管线切换 + GPU/DML 加速 + 三轮 Reanalysis 自举 + HP 57 套×400 局 65.23% + 强对手 + 卡组代码识别 + 只读类炉石盒子助手 + 传说高分段验收）

| 模块 | v7.4 实现与真实结果 |
| --- | --- |
| 规划 / 理论路线 / 100M 可训练性（A） | `docs/v74-improvement-plan.md`（P0/P1/P2 改进清单）、`docs/v74-learning-route-review.md`（定性：20 维线性价值网+1-ply+信念确定化，无策略梯度/搜索改进闭环；对照 AlphaZero/Gumbel MuZero/ReBeL/DeepStack/IS-MCTS/Deep CFR/R2D2/APV-MCTS/KataGo/League/PFSP/PSRO，给 R1 表示→R2 策略价值网→R3 有限前瞻→R4 离线 RL/再分析→R5 在线/League→R6 均衡深搜六阶段与阈值）、`docs/v74-100m-and-reanalysis.md`（旧 100M 59.82% bulk greedy/random off-policy 无动作/胜负对齐、仅 976 joined，堆量不自动提升；给正确 schema/三轮用法/off-policy 修正与消融）。 |
| 在线策略分布实时学习闭环（G，最高优先级） | 新增 `src/v5/v74-policy.js`、`scripts/v74-{live-core,live-common,policy-live,solo-onpolicy}.mjs`：真实 SoloStone/HsSim `hidden --bridge` 逐步 oracle 桥接→公开观测+己方手牌+合法动作→策略网络输出合法动作概率分布（softmax+温度采样+Dirichlet 0.15+熵正则）→回传动作推进；每局终局 ±1 回报+逐步塑形（场面/血量/牌差/节奏）→ 每局即时 actor-critic/REINFORCE 更新（policy CE+KL 锚定+value MSE，replay 16 优先采样，KL=0.0002–0.0012）；对手课程含自对弈/League 快照/greedy/score；每局落盘 `events.jsonl`、`status.json`、`curve.json`、`replay-samples.jsonl`（含 actionIndex/chosenAction/pi/value/winner，0 隐藏信息泄漏）。**400 局主实验**：14,842 决策、3.33 gps、单局更新 9.36ms、评测 0.10→0.1667（+6.67pp，CI [0.093,0.280]）；确定性测试 8/8 PASS。**旧 100M 管线已停**：旧 pid 37588 于 66,153,000/66,185,000 局、nextSeed 66,153,001 停止并备份 `training/v71/solo/ledger.v74-switch.pre.json`；新持久编排器 pid 36704 从 nextSeed 续跑，`--resume` 增量回写 `training/v71/solo/{ledger,status,state}.json`（onpolicy、failures、阶段），当前已累计总对局 **66,195,706+**、on-policy 已跑 **10,706+ 局**、0 失败；吞吐 3.7–3.9 gps（同步逐步桥接+每局更新），仍远未跑完剩余约 33.8M（按此吞吐需长期后台/多 worker 扩容，如实报告），v7.4 不替换 `expert-weights.js`（仍 v6.5）。 |
| 三轮 Reanalysis / 二次三次强化学习（F） | 旧 100M 审计：可关联动作 0、可关联局结果 0、策略分布目标 0；新 schema 导出 100 局/6,089 条 `dataset-v74.jsonl`（0 泄漏/0 越界/0 缺失）。300 状态（240 训练/60 留出）真实 3 轮自举（搜索预算 8→12→16、世界线 1→2、rollout 4→5 回合，总 11.7s CPU）：Top-1 **0.300→0.333→0.400**、策略 CE **1.3174→1.3096→1.3125**、价值 logloss 0.1678→0.1696→0.1714、教师一致率 **0.69→0.81**、教师间 KL **1.608→0.059**；权重 `training/v74/reanalysis/weights-round{1,2,3}.json` 已生成并被在线管线热加载/入 League 池；JS 小门禁三轮均 0%（模型无部署强度，仅证明闭环与离线指标）。 |
| GPU 加速与补齐环境（B1） | RTX 5080 Laptop 16GB（驱动 621.47/sm_120）；**CUDA torch 2.10.0+cu128 已装好并实测 `torch.cuda.is_available()=True`**（SJTU 镜像分块下载 342 块重组 2,867,409,626B 至 `.tmp/torch-cuda-venv`）：推理 **7.68×**（13.99M vs 1.82M obs/s）、训练 fp32 **1.88×**、AMP 1.33×；大负载(hidden1024/batch32768) GPU 利用率均值 **82.64%**/峰值 87%（`training/v74/gpu/cuda-bench-result.json`）；已建隔离 `.tmp/ort-dml-venv` + ONNX Runtime DirectML：**DML 前向 0.2225ms/4493 obs/s vs CPU 0.2868ms/3486 obs/s = 1.289×**，GPU 利用率 3%→均值 4.75%（峰值 5%，小 MLP kernel 小）；显存 1765MiB。产出 `training/v74/gpu/{bench.py,policy_server.py,train_value_policy.py,export_onnx_from_js.py}`、`scripts/v74-gpu-sidecar.mjs`（ONNX DML 攒批侧车，JS 前向一致性 max diff 0.0、mean 2.31ms/p95 1.46ms，失败回退 JS 并记录）与 `docs/v74-gpu-acceleration.md`；现状在线默认纯 JS CPU（跨决策同步桥接无法攒批，`V74_GPU_SIDECAR≠1`），CUDA 反向/AMP 已可离线运行；在线 pid 36704 仍走纯 JS MLP；工具链盘点 .NET10/Rust/CMake/Node 具备，MSVC/MinGW/JDK/Docker/WSL 缺失及补齐命令见 `docs/v74-env-upgrade.md`。**未达「GPU 明显高利用率/全训练切 GPU」，如实报告。** |
| 强对手 + HP 保真与大批量重测（B2） | 新接入 2 个真实可训练强对手：`lookahead` 2-ply minimax（vs greedy 256 局 **86.33%**，2.98ms/决策；vs uct 128 局 69.53%）与 `uct-strong` UCB1+MCTS（vs greedy 256 局 **85.94%**，17.41ms/决策；vs lookahead 30.47%），均 0 失败/非法/超时，配置 `training/v74/opponents/`；4 个 legacy 仓库（adockhorn/arhow/hwulfmeyer/peter1591）记录 blocked 原因。HP 桥接补齐公开事实层并走上游 EOT mask，**保真定级 B**：重放一致率 77.12%（118 步）/71.00%（300 步，<A 90%）；**57 套镜像 × 400 局 = 22,800 局 complete**：KAMIDAI **14,872 胜，65.23%，Wilson [64.61,65.84]**，先手 67.44%/后手 63.02%，HP 决策 865,464/1,765,992（49.01%），fallback/超时/非法/崩溃 0/0/0/0；未达 75–80% 目标，6 套 CI 下界 ≤50%；旧 B- 92.54% 确认为信息受损桥接胜率，A/S 前不宣称战胜满血 HP。分析见 `docs/v74-hp-winrate-analysis.md`、`docs/v74-hp-fidelity-sa.md`、`docs/v74-stronger-opponents.md`。 |
| 全操作覆盖与每操作评分（C） | 从 SabberStoneCore 源码真实枚举 6 主枚举 **51 成员**：已映射 33、missing 14、哨兵 4，归类覆盖率 100%；35 项操作目录 covered 9/partial 12/missing 12/rule 2。新增 `src/v5/v74-action-space.js` 统一候选 `{id,type,label,score,winrate,depth,latencyMs,legal,reason}`，`expert.js` 回填，侧车 `scoreAction` 扩至 **16 任务类型**（含 MULLIGAN/DISCOVER/REWIND/FORGE/TRADE/CHOOSE/HERO_ATTACK/DREDGE 等），SoloStone `HiddenObserver/Policies/Runner` 落盘 `candidates/chosenValue/chosenDepth/chosenLatencyMs`（新 DLL 待重建 patch 后生效）；覆盖测试 6/6（每 legal 候选均带非空胜率/评分/深度/耗时，badLegal=0）；v5 回归 130,987/0。**缺口**：discover/adapt/kazakus/tracking/glimmerroot/buildabeast/spell-random/put-secret-choice/titan/dredge/old-god/choose-suspended 等 12 类仍 missing（titan 缺数据夹具、多步选择未桥接），回放/助手仍展示基础字段。`docs/v74-action-coverage.md`。 |
| 炉石卡组代码识别与 UI（D） | 新增 `src/v5/deck-code.js`（标准 base64 varint deckstring 解码/编码，支持英雄/职业/1-2 张计数/Sideboard/脏输入清洗/合法性/曲线/轻量分析）与 `scripts/v74_deck_code.py`（同口径 CLI）；牌组构筑 UI BuilderPanel 输入代码→解析报告+曲线+导出复制；回归 **221 passed/0 failed**：57 套真实代码（env 42 + pro 15）抽 5 套 + 世锦赛基线，JS↔Python 字段与编码完全一致、Sideboard round-trip、6 类错误输入。`docs/v74-deck-code.md`、`training/v74/deckcode/result.json`。局限：仅 1/2 张编码、未收录 dbfId 入 unknown、标准环境以本地卡表为准。 |
| 类炉石盒子只读辅助软件（E） | 独立子项目 `assistant/`：`node assistant/server.mjs --port 5195`；本地服务+网页面板；**只读不操作**（仅截图/图像识别、不点击/注入/改内存/自动出牌，静态扫描禁操作 API 0 命中）；`assistant/recognize.py` OpenCV 颜色/连通域识别+合成模拟棋盘样例（标注非真实客户端）、低置信回退与手动修正；输出对手后验 Top-K+完整 30 张+熵、胜率+95%CI、候选动作表（score/winrate/depth/latencyMs）、斩杀线/下回合威胁/节奏/手牌概率；权重注册表与热切换并回显版本/训练信息；测试 **27/27**，截图 `docs/shots/assistant-{desktop,mobile}.png`，文档 `docs/v74-hearth-assistant.md`。局限：无 OCR、真实客户端需布局模板标定；动作搜索深度 1；部分特殊操作 legal:false 标原因；演示为合成模拟数据。 |
| 传说高分段验收与天梯牌组库（I2） | `docs/v74-ladder-mastery.md`：L1 满血 HP（>50 套、≥200–400 局、整体 75–80%、CI 下界>70%）、L2 主流 archetype（≥200 局、≥55–60%）、L3 BT-Elo/簇 bootstrap 超 v6.5、L4 混合强池 ≥65–70% 的代理验收（无实机排位无法证明前 100/登顶；不自动操作实机，由用户按只读助手建议手动打）；天梯牌组库 **453 套**（11 职业、standard 300/wild 153、30 张 281 套、non30 172 登记、四路对策模板）、PFSP/PSRO 训练计划 `training/v74/ladder/`；28 套×16 局基线：greedy 0.50、random 0.9375（极小样本仅参考）。 |
| 5190 实时学习面板 + 发布 | `GET /api/live-policy` + 进步追踪新板块：状态/总对局/吞吐/更新耗时/滚动胜率 CI/熵/policy&value loss/评估分 Δ/SVG-canvas 曲线/最近 30 局逐局表/消融卡片/GPU 与双轨进度/Reanalysis 三轮表；`monitor-test` **85/85**、双视口零溢出截图 `docs/shots/progress-live-{desktop-1440x900,mobile-390x844}.png`；5190 已重启 pid 36900；版本 **7.4.0**；诚实局限见 `training/v74-report.md`。 |

## v7.3 · 历史版本（强度榜方法论修复 / 大牌组池外推 / HP 跨引擎桥接 B- 57×40 局 92.54% / 四阶段 100M 课程 / 精选回放+进步追踪 / DECK_DB 452 / GPU 探测侧车 / 强搜索消融）

> v7.3 发布记录：`v7.3.0-build.26`（commit `88c013a`，CI run 50626528978）。

| 模块 | v7.3 实现与真实结果 |
| --- | --- |
| 强度榜方法论修复（A1） | 新增 `scripts/v73-strength-{bench,model,report,round}.mjs`，重写 `scripts/v71-hsbench-model.mjs` 与 SoloStone `HsBench/{Program,ModelBridge,BenchRunner}.cs`（双 bridge / `--weights-opp` / `--policy-mode`，dotnet 0 错 0 警）。完整 41 对矩阵（6 模型×4 bot、bot↔bot、版本↔版本、legacy16 单列），0 失败 0 缺失；逐局/簇落盘 `training/v73/strength/pair-*.json`。**主榜 Elo（20 维 BT MLE，簇 bootstrap B=1000，random=1000 锚定）**：v7.1-MLP **1047.2** [1046.2,1048.2]、v6.6 1041.4、v7.0 1040.7、**v6.5 部署 1038.8**、v7.1-LR 1038.0、score 1019.6、random 1000、mcts 942.9、greedy 893.4。v6.5 直接头对头：v6.6 50.4%(p=0.839)/v7.0 49.4%(p=0.701)/v7.1-LR 52.9%(p=0.115)/v7.1-MLP 46.9%(p=0.0846)；random 99.4%、greedy 89.6%、score 54.4%(p=0.0007)、mcts 82.5%。方法修正：簇键牌组序归一、反向记录 winner 重映射、定向 W/L 与 score 一致；版本强弱以**簇级精确二项符号检验 + paired bootstrap** 为依据，McNemar 仅作换边一致性诊断。**硬门槛全部未达标**（以大牌组池为准）：random 92.03% [91.14,92.84] n=3871、greedy 75.77% [74.39,77.09] n=3871、mcts 大牌池未跑（内部 8 套 82.52% [80.07,84.72]）。轮次重锚机制已实现（`training/strength/elo-round-1.json`，当前 1 轮，无新权重不伪造多轮）。 |
| 大牌组池外推（A2） | `scripts/v73-deckpool-{common,sample,eval,build}.mjs`：DECK_DB 441 套中可解析 403 套，固定 seed `20261220` 分层抽 **44 套（11 职业×4，aggro12/midrange11/control11/combo10）**，双向换边隐藏信息，每对手 3872 局位、Wilson CI。v6.5：**score 58.33% [56.76,59.89] n=3792**、**greedy 75.77% [74.39,77.09] n=3871**、**random 92.03% [91.14,92.84] n=3871**、mcts 未跑；80 失败位剔除(2.07%)；镜像对照 score 55.81%/greedy 82.95%/random 96.59%；牌组方差 std 0.2104，最差 druid quest 5.75%、最好 warrior yogg-control 93.10%。产物 `training/v73/deckpool/`、`docs/v73-deckpool-eval.md`。 |
| HearthPilot 跨引擎桥接（A3） | 新增 `scripts/v73-hearthpilot-{encoder,bridge,verify,aggregate,aggregate-decks,deck-manifest}.py`：SoloStone 推进真实对局，HP V6 权重长驻 Python 策略，SoloStone 观测编码为 HP Dense128/Tokens/Events 并映射回合法动作；AGPL 源码/权重/宿主隔离 `.tmp` 不入发布物。**真实对局**：① 320 局 **315 胜 5 负 (98.44%, Wilson [96.40,99.33])**，先手 159/160、后手 156/160，HP 决策 7490/回退 5/崩溃 0；② **57 套可玩牌组 × 40 局（20 局双向换边）= 2280 局，2110 胜 170 负，92.54% [91.39,93.55]**，先手 95.18%、后手 89.91%，HP 决策 75,345 / 回退 0 / 超时 0 / 引擎崩溃 0 / 非法动作 0，局均 17.59 回合、69.86 决策；**57/57 套正胜率且 CI 下界 >50%**。**达标判定**：整体 ≥75% 且 CI 下界 >70% 通过（staged 口径）；**每套未达 ≥200–400 局 complete 口径**（仅 40 局/套，续跑后台补样中）。**保真度 B-**：缺失事实层通道掩码置零、未走上游 prepare_policy_rows/EOT 掩码，因此**不计入主 Elo、不声称击败满血 HP**；HP 不暴露牌组后验，理解力无法公平计算（未编造 HP 数值）。`docs/v73-hearthpilot-bridge.md`、`docs/v73-hearthpilot-borrowables.md`（HP 可借鉴点源码核实→本项落地→消融/局限）。 |
| 更多开源 AI 与公开数据（A4） | 盘点 21 个开源 AI 候选，**全部 blocked、0 场第三方真实对局**：旧 .NET Core EOL 离线还原/审计失败、缺 JDK/C++ 工具链、无训练权重、需云端 API/真实客户端、Rust 构建停滞、AGPL/许可隔离等；清单 `training/v73/opensource/inventory.json`。12 条公开数据集清单（本地可下 3、需 Kaggle 登录 5、需申请/未核实 3、合规排除 1）：HearthstoneJSON 8342 卡（已下载 3.29MB）、HearthSim hs-data XML、AutoTavern TavernBench 960 prompts、Kaggle History of Hearthstone 80.67MB、MuG；未大规模纳入训练。`docs/v73-open-source-ai.md`。 |
| 训练升级 / MLP 修复 / 表示消融（B1） | 修复 v7.2 MLP 隐藏层梯度近零：`scripts/v73-repro-test.mjs` **14/14 PASS**（vW1 0.042–0.139、pW1 0.184–0.219，价值 logloss 0.796→0.067）；v71-eval 修复 MLP 维度不匹配时退化为均匀随机的问题。SoloStone 观测回流：读取 13,289 条观测、带动作 976 条、与逐局结果 joined **976**（train 715/val 261，15+5 局，公开观测/truth 严格分离 clean）。离线监督曲线（compat）：val valueLogloss **0.8006→0.4999**、policyCE 1.5565→1.1543、top-1 **0.3189→0.6935**；embed/pool 表示（卡牌 ID 哈希嵌入 dim16 + 池化 32 维 + 24 动作描述）：val valueLogloss 0.5043、policyCE 1.1700、top-1 0.6973（261 条小样本，未见可复现离线增益）。**固定 52 套牌组集独立门禁（1000 局/对手，双向换边隐藏信息，配对 bootstrap+McNemar）**：基线锚点与 v6.5 等价 **50.0%**（random 95.55%、greedy 64.75%、score 49.30%、mcts 79.90%）；compat BC 头显著退化（vs v6.5 **34.2%**，p≈0）；embed/pool 头因维度不兼容前向回退锚点。**deployReady=false，不替换 v6.5 部署权重**；`expert-weights.js` 未改。详见 `docs/v73-training-upgrade.md`。 |
| SoloStone 观测/监督/四阶段配比（B3） | SoloStone `HsSim/{HiddenObserver,HiddenRunner,HiddenPolicies,Program}.cs` 补动作记录（actionIndex/chosenAction/legalActions）、逐局结果（games/ 与 truth 分离）、ObsRatio 0.15/ObsStep 20、score/mcts 公开信息策略；`scripts/v73-solo-{persist,validate}.mjs` 三阶段→**四阶段 100M 课程**：0–1M warmup（random 10%，score36/mcts27/greedy27）→ 1–30M internal-strong（random 0，score40/mcts30/greedy30）→ 30–60M external-ramp（HP35/openai15/内部50）→ **60–100M 50% 自对弈 League（我方权重/历史最强 checkpoint 池，隐藏信息确定化）+ 50% 对外挑战（HP35+openai15）**；`SS_HP_BRIDGE/SS_LEAGUE_BRIDGE/SS_OPENAI_BRIDGE=ready` 前桥接 **blocked**，0 派发 0 伪造样本，自动回退内部阶段并记 `fallbackCount`。记账 `phaseGames/switchPoints/hpBlocked/bridges`；排程模拟 50,000 批 **11/11 校验 PASS**；既有 greedy/random 等价 exactMatch、0 泄漏、100 局 6089 条 actionMatch 6089/6089 保持。**生产仍未切流**（pid 37588 旧管线继续，不停止）；新策略小批吞吐较慢（score 3.79/mcts 1.71 gps 测试条件）。`docs/v73-solo-curriculum.md`、`docs/v73-solo-obs-supervision.md`。 |
| 强搜索硬门槛（B4） | `src/v5/v73-search-strong.js`、`scripts/v73-search-{eval,sample,finalize}.mjs`；300 局/对手（150 对双向换边，33 套牌组池，**未达 2000 局足额**）：strong 对 random **59.0%** [53.35,64.42]、greedy **28.17%** [23.38,33.51]、mcts **46.83%** [41.26,52.48]、score 附带 23.67%；同 n v6.5 基线为 random 98.67%、greedy 63.33%、mcts 81.33%、score 50.83%。**强搜索相对基线显著下降**，消融（80 局/项）v65 1-ply 95.0% > strong 72.5% > d1blend 66.25% > d2vmodel 65.0%；根因：20 维 LR 价值头噪声在深/宽搜索 argmax 下放大（赢家诅咒），未接入新价值/策略网络。**gatePassed=false**，`docs/v73-strong-search.md`。 |
| 每 1M 局卡组理解里程碑（M1） | `scripts/v73-milestone-{common,report}.mjs`；`training/milestones/` 产出 M43/M44：累计 **47,465,000** 局（窗口 seed 42,968,001–43,968,000），识别样本 3000：**Top-1 0.9923 / Top-5 0.999 / 置信 0.7753 / 熵 1.4392 bits**；逐揭示点 1→0.01、3→0.675、5→0.9173、8→0.9873、12→0.9923；结构：关键牌召回 0.9961、曲线匹配 0.5269、combo 召回 0.3441；引擎自对弈 102 局/0 失败；数据驱动分析含置换重要性/PMI/反事实替换。**局限**：M43/M44 同源窗口 delta=0、历史 1–42 不可回溯、env/pro 51 套无 truth 样本、引擎样本极小；自动调度 `--milestone/--auto/--watch/--from/--force` 幂等可续。`docs/v73-milestones.md`。 |
| 85% 后验→主动策略切换（M2） | `src/v5/v73-belief-{profile,policy}.js`、`scripts/v73-belief-{common,eval,train}.mjs`；后验仅用公开牌、不读隐藏信息；未校准原始 ECE 0.0962 → Platt(a=0.5382,b=0.9610) **ECE 0.0321**。**v1 全量偏好（1000 局/对手/条件）未获显著正向**：score Δ +0.25/−0.40/−0.70pp（CI 跨 0）；mcts Δ −1.90pp(p=0.0304)/−1.75pp(p=0.0435)/−0.85pp(p=0.32)（0.80/0.85 小幅显著负向）；greedy Δ −0.90/−1.10/−0.30pp。**v2 retention 留牌偏好（n=300，阈值0.85）**：mcts Δ **+2.67pp** CI[0.33,5.00]pp p=0.0574、greedy Δ +2.67pp CI[−0.33,5.67]pp p=0.1153、score 持平；仅边际正向，需 ≥1000 局复核。奖励塑形分段方向符合设计；20 维条件特征未接入训练模型。`docs/v73-belief-policy.md`。 |
| 监控「精选回放 + 进步追踪」（M3） | 容量 1,000 实时滚动精选池 `/api/showcase`（筛选/分页）、`/api/showcase/:id` 完整回放、`POST /api/showcase/ingest`、旁路 worker `scripts/v73-showcase-worker.mjs`；主面板默认「精选回放」并保留「对局直播」；新增「进步追踪」tab + `GET /api/progress`（当前权重/轮次、阶段配比与 HP/league/openai blocked 状态、精选池近 100 局滚动胜率 95%CI、按轮次 Elo 与差值/round-1 基线、Top-1/Top-5/熵/ECE、搜索/决策指标、里程碑卡对比与显著性标注、自对弈/对外分项、100M 进度/gps/ETA），SSE 签名变化才推送 + 8s 轮询兜底，低负载；`monitor-test` **60/60**，CDP 双视口截图 `docs/shots/showcase-*.png`、`progress-*.png`。**局限**：滚动胜率来自精选池旁路 JS 引擎对局，不等于 100M 生产对局；仅 1 轮时 eloDelta=null。生产 5190 已重启加载新路由（pid 35132），已注入 2 局真实精选对局并验证 4 个 API 200。 |
| 牌组库扩充与当前/历史分桶（C1） | 新增 `scripts/v73-deckdb-expand.mjs`、`src/v5/deck-db-v73.js`（兼容旧导出，旧 DECK_DB 441 原样保留）、`scripts/v73-deckdb-test.mjs`。标准化后 **452 套**：**current 320 / historical 132**；tier：mainstream 99 / off-meta 79 / niche 142 / historical 132；11 职业全覆盖（36–47 套/职业）；去重剔除 2、卡组码失败 1、过短 1；卡牌存在性 0 违规；`sizeOk` 30 张 281 套，非 30 张 171 套标注保留（不臆造补丁/扩展）。**历史桶单独打标分桶，仅用于卡牌/卡组理解训练与辨识，不进入 current 对局/强度评测**（测试断言通过）。来源：本地 env/pro/historical/starter/external/solo + 本地开源仓库内嵌卡组（Kevzi-DeepMana，无 LICENSE，仅离线研究）；公开历史牌组全量因 Kaggle 登录墙 / 论文申请制 / HSReplay 私有未纳入，如实列缺口。`training/v73/deckdb/summary.json`、`docs/v73-deckdb-expansion.md`。 |
| GPU 探测 + 快速推理侧车（C2） | 探测：**NVIDIA GeForce RTX 5080 Laptop GPU，16303 MiB，驱动 621.47，算力 12.0**；当前 **PyTorch 2.15.0+cpu，cuda.is_available()=false（CPU-only wheel）→ 有效模式 cpu**；CPU 方案：批处理/并行预留/可选 ONNX 评估，不引入重型依赖。离线旁路侧车 `training/v73/sidecar/sidecar.mjs`（独立进程、不改 SoloStone 规则、失败不影响引擎）：只读公开观测+己方手牌，逐步输出双方胜率（Wilson 代理 CI，价值头 trainedGames=0 校准待回测）、对手手牌/牌库各牌概率、卡组后验 Top-K+完整 30 张+熵、候选动作评分（depth=1）+耗时、斩杀线/下回合威胁/节奏；真实公开观测样例 20 条 `sample-output.jsonl`。吞吐约 **274.9–349.3 obs/s**（单条/批处理无明显加速，最新复测 single 349.32、batch 313.26，p95 5–6ms）；离线旁路不阻塞 SoloStone，不影响其 2700+ gps（未切生产）。0 泄漏静态扫描+动态/毒化拒绝断言通过，`v73-sidecar-test.mjs` PASS。`docs/v73-inference-sidecar.md`。 |
| 真人对战准备文档（B2） | `docs/v73-human-test-protocol.md`（合规仅本地/好友/练习/离线研究，禁排位/外挂；三阶段、32–64 套牌组池、n≈384 样本量说明、盲法、配对检验、伦理、checklist）、`docs/v73-visual-client-plan.md`（只读视觉链路预留未实现）、`docs/v73-learning-algorithms.md`（AlphaZero/Gumbel MuZero/IS-MCTS/ReBeL/CFR/RHEA/League/PFSP/PSRO、卡牌嵌入/attention/pointer 与本项目落点）。 |
| 统一账本 / 报告 / 回归 / 发布 | 新增 `scripts/v73-training-report.mjs` 生成 `training/v73-report.json/.md` 并刷新 `training/training-ledger.json`（perVersion.v73、v73 SoloStone 增量、评测分项、totals；JS 对局与 SoloStone 分列）。重建 `third_party/SoloStone-kamidai.patch`（17 文件，apply --check OK）。版本 **7.3.0**（`package.json`/`package-lock.json`/`src/v5/update.js`）；CI 回归新增 `v73-repro-test.mjs`。修复 `scripts/v72-deck-samples.mjs` 在 `deck-obs.jsonl` 超过 512MB 时 `readFileSync` 崩溃（改读头部 24MB 完整行），`v72-deck-test` 通过。全量回归：v5 130,987/0、v5-fulltest 166/0、v61 70/0、v63 11/0、v65 70/0、v66 关键词 26/12/26/30/17 全过、v65-fullcard exit 0、intel 33/0、analysis/historical 过、residual 27/27、custom 15/15、v67-intel 41/0、strategic 过、ss-hidden 4532 条 0 泄漏、class-pool 过、v71-deck 50/0、v72-deck 过、v72-MLP 过、v73-repro 14/14、v73-deckdb 过、v73-sidecar 过、monitor 60/60。 |
| 诚实局限 | ① **硬目标未达**：greedy/random/mcts ≥99% 全部 FAIL；对 HP 的 57 套仅 40 局/套（未达 200–400 局 complete），且为 B- 掩码近似、不声称击败满血 HP；理解力对比 HP 因 HP 无后验接口未做数值对照，仅行为探针。② **强度未提升**：B1 基线锚点与 v6.5 等价、增强头退化/回退；deployReady=false，**仍部署 v6.5**；强搜索深/宽在 LR 价值头下显著弱于 1-ply。③ SoloStone 100M 未达（报告快照约 59.8M+，以 ledger/status 实时为准），后台仍 v72 旧管线；v73 四阶段课程/自对弈 League/HP 主配比未切流、桥接 blocked。④ 开源 AI 除 HP(B-) 外 0 个可训练适配；公开历史牌组全量受限、历史库 132 套且 171 套非 30 张；⑤ GPU 存在但 torch CPU-only 未启用；推理侧车离线旁路、胜率校准待回测、动作 depth=1、未切生产；⑥ 85% 触发 v1 无显著正向、v2 仅小样本边际正；里程碑 M43/M44 同源 delta=0、历史 1–42 不可回溯；⑦ 滚动胜率来自精选池旁路 JS 引擎，不等同 SoloStone 100M；牌组池/版本矩阵 n 与 mcts 大牌池缺口如上。详见 `training/v73-report.md`、`docs/v73-*.md`。 |

## v7.2 · 历史版本（模型强度总览页 /strength + SoloStone 100M 训练速度 2.04× 并常驻续跑 + 卡组理解力第三轮（DECK_DB 441 / OOD N=3 Jaccard 28.3%）+ JS RL 三处修复（候选未过门禁，仍部署 v6.5）+ HearthPilot 离线桥接可行性）

| 模块 | v7.2 实现 |
| --- | --- |
| 模型强度总览页 `/strength`（一眼看懂现在多强） | 5190 监控新增 `GET /strength`、`GET /api/strength` 与独立页面 `monitor/strength.html/.css/.js`；主面板 `monitor/index.html` 顶栏新增「📊 模型强度总览 / Strength」入口。用 SoloStone/HsBench 真实规则桥接 `--weights training/v72/versions/*.json` 对 5 个版本权重（v6.4/v6.5/v6.6/v7.0/v7.1）× 4 个可接入 bot（random/greedy/score/mcts）各 1024 局双向换边、隐藏信息，20 组合共 20,480 局、0 failures、0 缺失文件。页面包含：当前部署模型 v6.5 与本次评测最高版本 v6.4 双卡片、Elo 排行榜（Bradley–Terry MLE，random=1000 锚定，Hessian/Wald 95% CI）、5×4 胜率矩阵热力图（每格 n=1024）、分项胜率条形图带 CI、版本演进曲线、SoloStone 100M 进度/速度/ETA、卡组理解力摘要（读 `training/v72/deck/eval.json`）、方法与局限；桌面 1440×900 与手机 390×844 零 JS 异常/零横向溢出。**评测结果**：v6.4 **1045.8** [1031.8,1059.7]、v6.6 1042.0、v6.5（部署）1041.6、v7.0 1041.5、v7.1 1040.1、score 1003.7、random 1000、mcts 890.8、greedy 853.0；对部署 v6.5 仅 v6.4 的合并胜率差异显著（合并两比例 z 检验 p=0.00076，仅作指示性），其余版本 p≥0.05 不显著。**口径脚注**：v6.4 为 16 维旧权重、20 维特征下后 4 维补 0；v7.1 仅代表其 vModel 分量，`--weights` 入口不使用 policyModel MLP；Elo 为有限对局近似。产物：`scripts/v72-strength-bench.mjs`、`v72-strength-model.mjs`、`strength-report.mjs`、`strength-shot.mjs`、`training/strength-report.json/.md`、`docs/strength-offline.html`（内嵌数据 0 外链）、`docs/strength-methods.md`、截图 `docs/shots/strength-desktop-1440x900.png` / `strength-mobile-390x844.png`、原始 20 个 json 在 `training/v72/strength/`。 |
| SoloStone 模型策略对 `score` 专项（未获稳健提升，保留默认） | 在 `sim/HsBench/ModelPolicy.cs` 增加默认关闭的 minimax / 增强盘面实验分支（env 可覆盖）；19 组探针：混合比在 seed0 达 57.42% 但换 seed 复核 48.6% 属噪声；2-ply 对手最佳响应 K=3/5/8 为 53.3–55.5% 无增益且决策耗时上升；rollout 2/3 降为 50.0%/46.3%；增强盘面 39.5–44.3% 变差；纯模型 49.2%、纯盘面 51.6%（价值头判别力为瓶颈）。**保留 v7.1 默认配置** width=50 / rollout=1 / 0.65·model+0.35·board、v6.5 权重；最终四项各 1024 局（seed0，workers2）全部 PASS、0 failures：random **99.41%** [98.73,99.73]、greedy **89.65%** [87.63,91.37]、score **54.39%** [51.33,57.42]（裕度最小）、mcts **82.52%** [80.07,84.72]，对 v7.1 Δ=0；平均决策 4.25/5.45/4.88/8.48ms。产物 `training/v72/hsbench/{summary,open-opponents,hsbench-*}.json`、`scripts/v72-hsbench-open-eval.mjs`、`docs/v72-hsbench-model.md`。 |
| SoloStone 100M 训练速度优化与无损切入后台 | **先量化基线**（隔离目录、同机并存条件、3×4 每 wave 重启进程 + Workstation GC）：452.8 局/秒、单局 2.208ms（12,000 局/26.502s）；热点引擎 Process 63.0%、gameCreate 16.1%、legal 10.6%。**优化**：常驻 `serve` 批量协议（`Program.cs`）、未抽样局跳过观测大对象构造（`HiddenRunner.cs`）、可选分区计时（新增 `ProfileTimer.cs`，`SS_PROFILE` 才计时）、Server/Concurrent GC 运行时配置、3×4 保持保守并行：同条件 **922.7 局/秒 / 1.084ms·局⁻¹（≈2.04×）**；暖波 1275.4，切入后近独占滚动 3273.5 局/秒；4×4 实测 1047.7（暖 1735.4）未采用。100M ETA 对照：基线 ≈56.5h → 并存优化 ≈27.7h → 近独占 ≈7.81h。**质量等价验收（同 seed、同 8 套牌、greedy/random 各 400 局共 800 局）**：对局 diff（winner/turns/actions/playedCards/failure）=0、公开观测逐行 diff=0、牌组摘要 diff=0；独立 obs 1,676 条 0 泄漏，obs-stream 324,729 条/304 分片 0 泄漏，采样口径未变。**切入方式**：旧编排器优雅 SIGTERM 停止（切前 7,257,000 局 / nextSeed 7,257,001 / failures=0），新 `scripts/v72-solo-persist.mjs --resume` 接管，累计连续、nextSeed==cumGames+1、failures=0。**发布快照（2026-12-20T09:06Z）**：累计 **28,067,000 / 100,000,000 局（28.07%）**（历史 32,000 + 本轮新增 28,035,000），滚动约 **3,748 局/秒**，ETA 约 **5.3 小时**，3 进程 × 4 worker；100M 仍未达成、后台继续运行（以 `training/v71/solo/status.json` 与 `training/v72-report.md` 实时快照为准）。产物：`scripts/v72-solo-persist.mjs`、`docs/v72-solo-speed.md`、`training/v72/speed/report.json` 及本地证据目录（大目录已 gitignore）。 |
| JS 引擎 RL 三处工程修复 + 续训 20 万局（候选塌陷，不替换权重） | ① 修复 `scripts/v71-eval.mjs` 的 policyModel 前向（旧实现错误截取 `w[0:20]` 当 LR，且 worker 忽略 `--policyMode`）；新增 `scripts/v72-test-mlp-policy.mjs` 验证 12/12 局面 MLP 与 LR 动作不同、0 NaN、隐藏信息合规。② 新 `scripts/v72-rl-train.mjs`：replay buffer 随 `state.json` 落盘并 resume，自检通过。③ `src/v5/v71-search.js` 改用 `determinizeFromBelief` 多世界确定化，默认 worlds=2；worlds 1/2/4 对 score 各 30 局均 0.15，worlds2 耗时 +35%、worlds4 +122%，无增益。**续训**：自 v7.1 候选热启动新增 **200,000 局**（4 轮，2,215s，90.3 局/秒；160,000 样本、6,999,018 决策、280,016 搜索节点），谱系累计 800,000 局、未跑满 1M。**修复后 1000 局/对手独立评测**：random 45.45% [42.39,48.55]、greedy 5.60% [4.34,7.20]、score 2.25% [1.50,3.37]、mcts 22.35% [19.88,25.04]、vs 部署 v6.5 1.85% [1.18,2.89]；5 项门禁全 FAIL，`deployReady=false`，**`expert-weights.js` 保持 v6.5 部署权重不变**。如实说明：MLP 隐藏层梯度近零、策略头基本未学动；训练内对手记录（自报 95%+ 胜 greedy/score/mcts）与独立评测方向矛盾，根因未定位，以独立评测为准；旧 v7.1 自报高分是旧评测 bug 导致的假数字。产物 `docs/v72-training-report.md`、`training/v72/rl/{summary.json,candidate.json,checkpoint-iter-1..4.json,worlds-compare.json}`（state/decisions 大文件 gitignore）。 |
| 卡组理解力第三轮（441 套库 / 根因修复 / OOD N=3 达标） | `scripts/v65-build-deckdb.mjs` 重建 `DECK_DB` **441 套**（env 41 / pro 15 / historical 132 / starter 11 / external 234 / solo 8），11 职业全覆盖、0 违规；新增 `data/decks/solo-decks.json`（8 套固定 Solo 模板）与 `data/decks/original-433-signatures.json`（旧 433 库签名快照，用于可比 holdout）。**根因修复**：`predictFullDeck` 观察保底阶段按牌名占位、锚定阶段遇同名直接跳过，导致已观察牌只保留 1 张、30 张完全一致率恒为 0；改为锚定段按牌名归并回填副本数（版本不一致替换为锚定 ID），实测 15 种牌×2=30 与真值多重集完全一致。**旧 433 holdout OOD 口径（n=17,494，与 v7.1 可比，候选池显式排除 solo 无 truth 泄漏）**：N=3 predJaccard **0.2834**（v7.1 0.2270，+0.0564，≥25% 目标达成）；N=12 predJaccard **0.4841**（v7.1 0.3369，+0.1472）、strictJaccard 0.3227（v7.1 0.2280）、predRecall 0.6663；OOD 30 张完全一致 predAccuracy 仍为 0（真值模板被排除，锚定不可能命中，属预期）。**新库口径**（同一 17,494 条，命中 441 库）：N=3 Top-1 0.8242 / predAccuracy **0.3846**；N=5 predAccuracy 0.8775；N=12 Top-1 0.9939 / predJaccard 0.9910 / predAccuracy **0.9821**；旧库内 n=30 修复后 N=12 predAccuracy 0.0667（v7.1 为 0）。**重要局限**：新库口径 17,494 条样本全部来自 8 套固定 Solo 模板，高位一致率被重复模板抬高，**不能代表全职业构筑识别泛化**；gap 为 36 局小样本（oracle−belief 0.2709、推断价值 −0.0764，不显著）；推断中位 0.0727ms/p95 0.1246ms，画像中位 0.1064ms/p95 0.2978ms；customDeck n=34 字段/曲线/类型/建议合法率 1.0，协同 0.8143、缺口 0.8421、原型一致 0.4118。测试 `v72-deck-test` 18/0、`v71-deck-test` 50/0、`v65-intel-test` 33/0、`v67-intel-test` 41/0、`v67-custom-deck-test` 15/15、`v70-class-pool-test`、`v5-test` 130,987/0。详见 `docs/v72-deck-intel.md`、`training/v72/deck/eval.json`。 |
| HearthPilot 离线权重桥接（部分可行，未接入 KAMIDAI） | 三个 V6 权重（约 52MB，SHA 与上游一致）在本机 CPU torch 2.15.0+cpu 严格加载成功，官方重建/合成前向通过；用缓存 .NET 10 SDK 10.0.402（`.tmp/dotnet-sdk/dotnet.exe`，先 `. .tmp/ss-env.ps1`；`-p:NuGetAudit=false` 规避 NU1900）构建实验宿主 0 错误；`advisor-live-smoke` 全 PASS；HP 自对弈 smoke/50/100 局全部 0 错误（100 局 54/46，平均 18.29 回合、91 决策/局，CPU 单线程约 88.7s/50 局）。**仍未完成**：缺 KAMIDAI/SoloStone 棋盘公开状态 → HP 输入（Dense128/Tokens/Events）编码器与跨模拟器回合桥接，**未跑任何 KAMIDAI-vs-HP 对局**，不进 Elo 榜/胜率矩阵，不能声称战胜或陪练 HearthPilot。AGPL 权重/源码仅留 `.tmp` 研究缓存，不进入发布产物。产物 `training/v72/hearthpilot/{feasibility,load_report,rollout-stats}.json`、`docs/v72-hearthpilot.md`。 |
| 统一账本 / 报告 / 回归 / 构建 / 发布 | 新增 `scripts/v72-training-report.mjs`：刷新 `training/training-ledger.json`（追加 `perVersion.v72`、v72 SoloStone 增量、JS RL 200k、强度/HsBench/JS 评测局数，并重算 totals）并生成 `training/v72-report.json/.md`；原 v7.1 账本/报告保留。`.gitignore` 排除 `training/v72/rl/state.json`、`decisions.jsonl` 与 `training/v72/speed` 大目录，保留报告/摘要/检查点/脚本入库；CI 新增 `v72-deck-test.mjs`、`v72-test-mlp-policy.mjs`。全量回归/构建/CDP/发布结果见本次提交与 `training/v72-report.md`；`package.json` / `src/v5/update.js` 版本 **7.2.0**。 |
| 诚实局限 | ① SoloStone 100M 仍未达成（发布时约 28.07%），后台继续运行；训练局由 greedy/random 驱动，不是最终模型自博弈强度。② v7.2 JS RL 新增 200k（总 800k<1M）且修复后评测塌陷，不替换 v6.5 部署权重；训练内对手分项与独立评测矛盾仍未定位。③ 模型强度总览中 v6.4 名义最高但只是 16 维旧权重补 0 口径、且与 v6.5 差异仅 4.2 Elo（z 检验仅指示性）；v7.1 仅 vModel 分量。④ 卡组新库 441 口径库内样本来自 8 套固定 Solo 模板，泛化代表性有限；旧 433 OOD 30 张完全一致率仍为 0。⑤ HearthPilot 仅离线自对弈冒烟，跨引擎桥接未完成。⑥ SoloStone 速度 ETA 随并发波动（并存保守 922.7 gps 对 100M ≈27.7h；近独占 3273.5 gps ≈7.8h），优化后 R2R/AOT 因离线 NuGet 缺包未启用。详见 `training/v72-report.md`、`docs/v72-*.md`、`training/strength-report.md`。 |

## v7.1 · 历史版本（SoloStone 隐藏信息训练 100M 常驻管线 + SoloStone 真实规则战胜全部开源 AI + 卡组理解力两轮升级（433 套牌组库 / 整局 30 张预测）+ JS RL 算法升级 60 万局 + 5190 监控新面板）

| 模块 | v7.1 实现 |
| --- | --- |
| SoloStone 隐藏信息 100M+ 训练常驻管线（最高优先级） | 新增 `scripts/v71-solo-train.mjs`（常驻编排器：断点续跑 seed 区间 + checkpoint 写盘、每批刷新 `ledger.json/status.json`、SIGTERM 优雅退出）、`scripts/v71-solo-observe-check.mjs`（公开观测泄漏校验）、`docs/v71-solo-100m.md`；真实引擎为 SoloStone/HsSim/SabberStoneCore `hidden`，驱动策略为引擎内 greedy/random（mix 3:1，**是训练数据生产策略，不是最终模型强度**），8 套经典原版职业牌组、双向换边隐藏信息、多进程（当前 3 进程 × 4 worker，`--resume --batch 2000`）。**发布快照（2026-12-20T06:35Z）累计 5,177,000 / 100,000,000 局（5.177%）** = 历史 32,000 + 本轮新增 5,145,000；滚动 **792.8 局/秒**、ETA **33.2 小时**、failures=0、checkpoint nextSeed=5,145,001；本轮新增公开决策样本 **308,368,539**、局面样本 **88,875,288**、牌组摘要 **199,384**（账本累计决策 310,232,350 / 局面 89,412,349），4% 抽样 `deck-obs.jsonl`（公开）+ `deck-truth/`（真值，分离存放）泄漏检查 0 处。与 JS 自对弈**单列账本**（`ledger.soloStoneHidden` / `ledger.jsRlV71`），绝不拿 JS 对局冒充真实引擎局数；**100M 尚未达成、后台继续运行**，动态大文件（obs-stream/deck-obs/deck-truth/state/pids/log）已 gitignore，保留 `ledger.json/status.json` 快照入库。 |
| SoloStone 真实规则开源 AI 评估（≥1000 局/对手，全过线） | 新增 C# `sim/HsBench/{ModelBridge,ModelPolicy,BenchObserver}.cs`（`--our-policy model` 真桥接：对根合法动作 `CloneExact` + `BenchGame.Process` 真推进 → 模型价值（复用 `monitor-model.mjs` 20 维公开特征）与 `BoardEval` 盘面混合 + 短贪心 rollout；异常回退 greedy 并计 failures）与 `scripts/v71-hsbench-model.mjs`、`scripts/v71-hsbench-open-eval.mjs`；修复 3 个 bug（普通动作后仍是我方回合导致模型价值视角反转、`BoardEval.Score` 误用原 game controller、终局/换手视角），并将候选裁剪 `SS_MODEL_WIDTH` 从 6 放宽到 **50**、`SS_MODEL_ROLLOUT=1`、权重 0.65·model + 0.35·board，使用 v6.5 `expert-weights.js`。**8 套牌双向换边隐藏信息、每对手 1024 局、0 failures、4 项全 PASS（胜率 >50% 且 95%CI 下界 >50%）**：`random` **99.41%**（1018-6-0，CI 98.73–99.73%，平均决策 2.05ms）、`greedy` **89.65%**（918-106-0，CI 87.63–91.37%，1.99ms）、`score` **54.39%**（557-467-0，CI 51.33–57.42%，1.99ms，裕度最小）、`mcts` **82.52%**（845-179-0，CI 80.07–84.72%，7.71ms），总计 4,096 局；产物 `training/v71/eval/open-opponents.json`、`hsbench-{random,greedy,score,mcts}.json`、`docs/v71-hsbench-model-v2.md`。外部开源 AI 如实核查：`third_party/external-ai/` 7 个仓库均无法低成本离线桥接（HearthPilot 无随仓库训练权重且依赖独立引擎状态口径；arhow 缺兄弟 SabberStoneCore 无法编译；adockhorn/hwulfmeyer 为旧竞赛框架绑定自有引擎；peter1591 无训练产物；HearthStoneHelm 为读图 Electron 客户端；hearthstoneai-site 为静态页），未伪造接入。 |
| 卡组理解力两轮升级与外部卡组库 | 新增 `data/decks/external-decks.json`（SoloStone NPC 精选/休闲/竞技场草稿 + pro 种子解析 236 套、234 套入库，0 未知牌/token/超限）并入 `scripts/v65-build-deckdb.mjs`：`DECK_DB` **199 → 433 套**（env 41 / pro 15 / historical 132 / starter 11 / external 234），原版 11 职业全覆盖。`src/v5/belief.js` 新增 `predictFullDeck()`（后验库内模板加权混合 × 同职业牌频/共现/费用曲线/牌型先验，按期望副本整数分配，**默认输出完整 30 张**；修复幸运币/token 泄漏与同名多版本占槽），`identifyFullDeck` 附带 `prediction`；`deck-intel.js` 增 `fullDeckIdentification`；`deck-eval.js/deck-analysis.js` 新增 `analyzeDeckProfile`/`deepAnalyzeDeck.profile`（保留旧 API）。校准模型 `training/v71/deck/model.json`（`v71-deck-2`，17,504 样本）；评分样本 17,500（SoloStone 17,384、legacy 3,100 含 truth 80、engine 36、variants 24），留出 62 套、库内 30、库外 OOD 17,494（严格 holdout，无 truth 泄漏）。**库内 n=30（N=12）**：Top-1 **80.00%** / Top-5 **96.67%**，30 张完整预测 recall **90.02%** / Jaccard **63.03%**。**OOD n=17,494**：N=12 完整 30 张牌名 recall **71.60%** / Jaccard **33.69%**（N=5/8 为 25.99%/30.34%，N=3 为 22.70% 未达 25% 目标），严格 ID recall **52.59%** / Jaccard **22.80%**（第一轮旧实现 N=12 为 14.5%/7.9%；30 张多重集完全一致 predAccuracy 为 0）；N=1/3/5/8 牌名 predRecall 47.86%/52.41%/58.59%/66.21%、predJaccard 20.37%/22.70%/25.99%/30.34%。**如实说明**：同口径新旧校准的预测差距很小，OOD 提升主要来自 `predictFullDeck` 先验混合模板方法本身，而非校准增量。gap：oracle−belief **0.2222 → 0.1459**（Δ−0.0763），belief−random 推断价值 **−0.0138 → +0.0277**（Δ+0.0415，36 局贪心小样本，不显著）；推断耗时中位 **0.1091ms** / p95 **0.1968ms**。自定义卡组分析（n=34）：字段完整率/曲线识别/类型识别/建议合法率 **100%**，协同自洽率 81.43%、缺口自洽率 84.21%、原型一致率 41.18%（独立启发式代理较粗），画像耗时中位 0.1905ms / p95 0.5209ms。详见 `docs/v71-deck-intel.md`、`training/v71/deck/eval.json`。 |
| JS 引擎 RL 算法升级（单列，不冒充 SoloStone） | 新增 `scripts/v71-rl-train.mjs`、`src/v5/v71-model.js`、`src/v5/v71-search.js`、`scripts/v71-bench.mjs`、`scripts/v71-finalize-summary.mjs`；价值头 20→24→1（BCE 终局 ±1）、策略头拟合搜索 visit 分布的 softmax、`policyModel` MLP、搜索 depth 2 / width 6 / budget 6 / worlds 1 / PUCT 1.25、`searchRatio=0.02`、对手池 self .45 / random .20 / greedy .25 / score .06 / mcts .04。实际完成 **600,000 / 1,000,000 局**（6 轮 × 100k；因 3300s 预算并让 CPU 给 SoloStone 100M 在 iter6 安全收尾），1,344,000 样本、22,732,782 决策、455,013 条搜索蒸馏。独立官方 1000 局/对手评测候选：`random` 95.60%（CI 94.14–96.71）、`greedy` 58.50%（55.42–61.52）、`score` 42.20%（39.17–45.29）、`mcts` 78.30%（75.64–80.74）；对比部署 v6.5 基线（97.5% / 69.4% / 45.85% / 84.6%）未提升，**门禁 `replace=false`，不替换 `expert-weights.js`**。局限：剩余 400k 局未跑；官方评测脚本仅前向 LR `{bias,w}`，MLP `policyModel` 尚未被独立评测调用；replay buffer 续跑时重建为空；`worlds=1` 无真正多世界确定化；JS 引擎不等同 SoloStone 规则。详见 `docs/v71-training-report.md`、`docs/v71-eval.md`、`training/v71/eval/`。 |
| 5190 监控面板 v7.1 新指标 | `scripts/monitor-server.mjs` 新增 `solostoneV71`（读 solo status/ledger）、`openOpponents`（优先 `open-opponents.json`）、`v71Eval`（baseline/candidate）、`deckEval`；`monitor/index.html`、`app.js`、`style.css` 新增 SoloStone 100M 进度条（累计/目标/百分比/历史/本轮/进程×worker/滚动局每秒/ETA/决策/局面样本/checkpoint nextSeed/failures/更新时间）、开源 AI 分项表（对手/局数/胜负平/胜率/95%CI/PASS-FAIL）、候选评测对照与卡组理解力摘要（库内 Top-1/Top-5、30 张 recall/Jaccard、OOD、truth 样本、库内/库外、自定义画像中位 ms）；兼容 v71 历史训练流字段；`monitor-test` 29/29；面板截图 `docs/shots/monitor-desktop-1440x900.png` / `docs/shots/monitor-mobile-390x844.png` 已刷新为 v7.1。 |
| 统一账本与阶段报告 | 新增 `scripts/v71-training-report.mjs`：从真实产物生成 `training/v71-report.json` / `training/v71-report.md` 并刷新 `training/training-ledger.json`（追加 `perVersion.v71`、重算 totals；`soloStoneHidden` 单列真实引擎 100M 进度、样本、daily、checkpoint、gps/eta；`jsRlV71` 单列 600k JS 对局）。报告如实写明：**expert-weights 不替换（JS 门禁 false；SoloStone 开源对手全过 true）**、**100M 未达成（运行中）**、SoloStone 驱动策略非最终模型、ETA 随负载波动、卡组库内仅 30 条且 SoloStone 真值与 433 库严格多重集匹配为 0、OOD 仍弱于库内等局限。 |
| 回归测试 / 构建 / 发布 | `v5-test` 130,987/0；`v65-intel-test` 33/0；`v67-intel-test` 41/0；`v67-custom-deck-test` 15/15；`v71-deck-test` 50/0；`v70-class-pool-test`、`monitor-test` 29/29、`v65-cdp-test` 26/0（1440×900/390×844 零异常）与既有 `v5-fulltest`/`v61`/`v63`/`v65`/`v66`/`v67` 全套回归；`package.json` / `src/v5/update.js` 版本 **7.1.0**；`vite build` 通过；`third_party/SoloStone-kamidai.patch` 重新生成并入 HsSim 改动 + 全部 `sim/HsBench/`（15 文件）；推送 main 触发 CI 全量测试 + Web zip + Android APK 并发布 **`v7.1.0-build.N`**（latest），游戏内自动更新检测 7.1.0。 |
| 诚实局限 | ① SoloStone 100M 仅约 517.7 万（5.18%），约需 33 小时后台继续跑，当前驱动策略为 greedy/random 数据生产、非自博弈强模型；② JS RL 仅 600k/1M 且候选弱于部署 v6.5，未替换权重；③ 外部 HearthPilot/peter1591 等权重仍未桥接；④ 卡组库内样本仅 30 条，OOD 30 张完全一致为 0、N=3 Jaccard 22.70% 未达目标、OOD 严格 ID 重合低于牌名口径；gap 为小样本代理指标不显著；自定义画像原型一致率 41.18% 偏低；⑤ 100M 实现依赖长期常驻机器与磁盘/时间，若进程被外部终止需按 `docs/v71-solo-100m.md` 的断点续跑命令恢复。详见 `training/v71-report.md`、`docs/v71-*.md`。 |

## v7.0 · 历史版本（实时监控修复与 SoloStone 模型策略推流 + RL 扩容 1418.7 万局 + 训练/评测牌池仅原版 11 职业 + 外部开源炉石 AI 陪练与胜率评测）

| 模块 | v7.0 实现 |
| --- | --- |
| 实时监控面板修复（5190 不再卡同一局） | **根因**：`scripts/monitor-solostone.mjs` 每局独立 `HsSim hidden --games 1` 但未传 `--seeds`，`HiddenRunner` 默认 seed 0，导致每局固定 `paladin-control vs paladin-control`、恒 73 步、恒 player 胜。**修复**：① 每局 `seed = seedBase + gameCounter` 并传 `--seeds k..k`，双方牌组由 `--decks` 白名单（`mage/mage-frost/warrior/warrior-control/priest/priest-combo/paladin/paladin-control`，全部原版职业）内按 seed 抽取；② 默认 `--policy model`：拉起 `HsSim hidden ... --policy oracle`，经 stdin/stdout 逐步桥接（新增 `OracleBridge`：stdout 输出 `{phase:"decision", gameId, step, turn, side, obs, legal:[...]}`，stdin 读 `{index, decision}`），引擎仍由 SoloStone 推进；③ 修复后台重定向 stdio 时 C# 控制台 GBK 解码把 UTF-8 中文 JSON 解坏（`JsonException`）的问题：`OracleBridge` 静态构造设 UTF-8 无 BOM，Node 侧回传纯 ASCII `\uXXXX` JSON；④ 面板展示真实候选明细（动作/评分/胜率/搜索深度/宽度/推演数/耗时 ms/理由/权重版本/局号+seed+牌组），新增「历史对局」列表（牌组 vs 牌组 · seed · 胜负 · 步数，点击回放），己方手牌可见、对手手牌/牌库/奥秘身份始终掩码；`monitor-server.mjs` 回放元信息补齐 winner/seed/decks/decisions；`monitor-test.mjs` 扩至 **29/29**（含真实候选字段、回放胜负元信息、默认事件零泄漏）。**实测**：连续 12 局（seeds `19098–19109`）全部独立 seed/牌组/步数（65–193 步，累计 1505 决策样本），胜负 6:6，**0 策略错误/0 退出失败**；两档截图 `docs/shots/monitor-desktop-1440x900.png` / `monitor-mobile-390x844.png` 已更新；`feat/live-monitor` 已合并进 main 随 v7.0.0 发布 |
| SoloStone 模型策略桥接（`scripts/monitor-model.mjs`） | 每步以 `obs.self` 为行动方视角构造与 `expert.js stateFeatures` 同口径的 20 维公开信息特征（只读公开场面 + 己方手牌，不含对手手牌/牌库/奥秘内容），对全部合法动作按启发式 + 价值网给出真实 `score / winrate / heuristic`，记录真实 `depth=1`、`width=候选数`、`rollouts=候选数`、`elapsedMs`、中文 `reason` 与权重版本；每次请求重读主仓库 `src/v5/expert-weights.js`，运行中替换权重立即生效；仍未替换部署权重（保持 v6.5，未见牌组胜率 81%）。局限：当前为 1 层候选评估，不是多步 MCTS/信念采样搜索 |
| RL 训练扩容与权重评估（如实） | 从 v6.7 RL 状态续跑 `training/v70/rl-expanded/`：iter14、iter15 各 1,020,000 局，本轮新增 **2,040,000 局 / 600,000 价值样本**；两轮 vsQuick 均 **56.0%**、vsPrev **50.0%**、logloss 0.5134→0.5132 / 0.5140→0.5139、1245/1202 局/秒；累计 **14,187,273 局 / 3,750,000 价值样本**（15 轮，总 11,859s）；训练牌池已过滤 5 套自创职业。未见牌组隐藏信息重评（240 对/32 套 holdout）：candidate vs initial **50.00%（95%CI 45.53–54.47%）**、vs fixed **49.79%**、vs v67 **49.79%**、vs quick **54.17%**；**未达替换判据（≥55% 且 CI 下界 >50%）→ 不替换 `src/v5/expert-weights.js`**，v70 权重仅留档。统一账本（`training/training-ledger.json`）：训练 24,496,383 + 消融 900,000 + 评测 12,504 = **累计 25,408,887 局**；决策样本 3,048,952、局面样本 843,453、价值样本 5,424,638。报告 `training/v70-rl-report.md/.json`；**如实结论：本轮扩容仅把局数从 1214.7 万推到 1418.7 万，未见统计显著棋力提升** |
| 训练/评测/牌组库池清除自创职业 | `src/v5/deck-db.js`（DECK_DB）由 204 → **199 套**（env 41 / pro 15 / historical 132 / starter 11，`heroId` 全部属于炉石原版 11 职业：warrior/paladin/priest/deathknight/warlock/demonhunter/mage/shaman/rogue/hunter/druid），删除 `blade/shrine/oni/onmyo/shinobi` 5 套自创 starter；修改 18 个训练/评测/测试脚本与 6 个源文件（`belief.js`、`deck-eval.js`、`deck-analysis.js`、`deck-adapt.js`、`ai.js`、`V5Modes.jsx` 默认主将 blade→mage；UI 玩法仍可手动选自创主将）在牌组库/对手池/合成 heroes 入口统一 `HS_HERO_IDS` 白名单；新增 `scripts/v70-class-pool-test.mjs` **18/18 断言**（已加入 CI）；重建 `deck-db.js` 并重跑 `v67/custom-deck-test` 15/15、`custom-deck-bench` 14 套均纯原版职业；文档 `docs/v70-class-pool.md` |
| 外部开源炉石 AI 陪练池 | 调研并浅克隆 7 个外部仓库到 `third_party/external-ai/`（gitignored，不入库）：ADockhorn/HearthstoneAICompetition（`c73d7a7`，AGPL-3.0，旧 netcoreapp2.1 不可编译）、peter1591/hearthstone-ai（`c868b2a`，无 LICENSE，C++ 无编译器+无冻结模型）、AmazingAmbudance/HearthPilot（`f417243`，AGPL-3.0，Release V6 含 3 个 ~52MB `.pt` 权重但需 PyTorch+FasterStone 未移植）、xingbofeng/HearthStoneHelm（`34f8dfe`，AGPL-3.0，Electron DOM/OCR 非模拟器对手）、arhow/SabberStoneCoreAi（`0e09790`，Score/MCTS/UCT 参考）、hwulfmeyer/HearthstoneAICompetition2018（`502c86b`，AGPL）、HearthstoneAI/HearthstoneAI.github.io（`c1ba7a1`，CC-BY-3.0）；HearthSim/SabberStone API 404。新增独立 C# 工程 `third_party/SoloStone/sim/HsBench/`（0 错 0 警告）：`random/greedy/score`（1-ply 公开盘面评分，对齐 ScoreAgent）/`mcts`（UCT+公开启发式 rollout，24 playout/决策），隐藏信息合规只读公开观测+己方手牌，双向换边、Wilson 95% CI；JS 侧新增 `src/v5/v70-bots.js` 同套策略。清单 `training/v70/external-ai-manifest.json`、文档 `docs/v70-external-ai.md` |
| 对开源对手池胜率（核心验收指标） | **JS 侧**现有候选模型（iter-14，累计 13,167,273 局）对陪练池各 **200 局**、双向换边：`random` **91.00%**（95%CI 86.22–94.23%）、`greedy` **54.00%**（47.08–60.77%）、`score` **35.75%**（29.43–42.60%，下风）、`mcts` **70.50%**（63.84–76.39%）。小规模对抗微调（160 局混合采样，逻辑回归 4 轮）后对四对手 Δ = +0.005 / −0.085 / −0.1375 / −0.005，**无显著提升，不替换权重**（候选 `training/v70/candidate-value-model.json`）。**C# HsBench 基线**（各 128 局双向换边）：score vs greedy **83.59%**、score vs random **100%**、greedy vs random **87.50%**、mcts vs random **93.75%**（`training/v70/external-bench*.json`、`hsbench-*.json`；`--our-policy model` 入口预留，HsSim 模型策略尚未接入，C# 侧暂回退 score） |
| 回归测试 | `v5-test` 130,987 / 0；`v5-fulltest` 166 / 0；`v61-test` 70 / 0；`v63-hidden-test` 11 / 0；`v65-test` 70 / 0；`v65-intel-test` 33 / 0；`v65-analysis-test` 通过；`v65-historical-test` 通过；`v65-fullcard-test` 11,592 全过；`v66-kw-{a,b,c1,c2,c3}-test` 26+12+26+30+17 = 111 / 0；`v66-residual-test` 27 / 0；`v67-custom-deck-test` 15/15；`v67-intel-test` 41 / 0；`v67-strategic-test` 21 / 0；`v70-class-pool-test` **18 / 0**；`monitor-test` **29 / 29**；`v65-cdp-test` **26 / 0**（1440×900 桌面 + 390×844 移动，零 JS 异常）。CI 新增 `v70-class-pool-test.mjs` 步骤 |
| 构建 / 发布 | `package.json` / `src/v5/update.js` 版本 **7.0.0**；`vite build` 通过（`dist/index.html` 3.11 kB、CSS 291.03 kB、JS 6,288.52 kB / gzip 1,084.86 kB）；推送 main 后 CI 构建 Web zip + Android APK 并发布 `v7.0.0-build.N`，游戏内自动更新检测 7.0.0；监控面板 URL `http://127.0.0.1:5190/`（`scripts/monitor-server.mjs` + `scripts/monitor-solostone.mjs --games 0 --delay 40`） |
| 诚实局限 | ① RL 价值网进入平台期（vsPrev 恒 50.0%、未见牌组 vs 部署权重 50.00%、外部 score bot 胜率仅 35.75%），本轮未产生统计显著提升；② 外部 HearthPilot/peter1591 权重与引擎未接入，HsBench 的 model 对手策略仍回退 score；③ JS 陪练 MCTS 为固定预算简化版，无后验确定化/节点共享；④ 监控模型桥接为 1 层候选评分（depth=1），非多步搜索，耗时 1–2ms/步；⑤ 历史 v6.x 训练快照内仍夹带旧自创牌组元数据，新训练链路已全部清理。详见 `training/v70-rl-report.md`、`docs/v70-external-ai.md`、`docs/v70-class-pool.md` |

## v6.7 · 历史版本（SoloStone 隐藏信息训练与公开观测掩码 + 贝叶斯卡组/手牌/威胁推断 + 任意自定义卡组分析 + 全局-局部两级策略消融 + 训练账本与扩容）

| 模块 | v6.7 实现 |
| --- | --- |
| SoloStone 隐藏信息对局与公开观测掩码 | 修改 `third_party/SoloStone/sim/HsSim/`（gitignored）：新增 `HiddenObserver.cs`（公开观测/真值 DTO + 掩码构造）、`HiddenRunner.cs`（`hidden` 批量对局 runner、决策点采样、JSONL 导出）、`GreedyPolicy.ChooseHidden` 掩码策略入口、`Program.cs` 接 `hidden` 子命令（`--suite/--decks/--games/--seeds/--policy/--workers/--out/--obs-out/--obs-games/--light`）。**公开观测只含**：己方手牌完整、己方牌库张数、对手职业/英雄、对手已打出序列（含衍生物）、对手场面随从攻血/关键词、对手手牌**张数**、对手牌库**张数**、对手奥秘**数量**（不含 cardId）、双方水晶/回合/疲劳/武器/地标/任务/血量护甲；`truth`（起始 30 张牌组 + 已打出序列）物理分离仅供评测，**不进策略/训练**。C# 重建 0 错误；默认 `batch --games 20` 0 失败、`goldens check classic-source` 320/320 不回退。`classic` 套件 greedy 4 workers 隐藏模式实跑 **2,000 局 / 115,764 决策样本 / 33,353 局面样本**，先手 1119 / 后手 881 / 平 0 / 失败 0，**4.63 秒 / 431.97 局/秒**；公开观测样本 80 局 **4,532 行 / 9.88 MB**（`training/v67/ss-hidden-obs.jsonl`）；`scripts/v67-ss-hidden-check.mjs` 校验 **4,532 条观测 0 泄漏**；脚本 `scripts/v67-ss-hidden.mjs` 可一键重跑；文档 `docs/v67-hidden-solostone.md` |
| 贝叶斯后验 / 手牌分布 / 下回合威胁 / 确定化 | 新增 `src/v5/belief.js` 并升级 `src/v5/deck-intel.js`（保留全部旧导出与旧候选结构）：每次揭示对手牌即更新候选卡组后验（Top-K + 概率和=1 + 熵），新增 `handDistribution`（按后验加权未打出牌池、手牌/牌库张数约束、传说限 1、槽位概率+期望数量）、`nextTurnThreats`（直伤/AOE/奥秘/场面展开分类概率+期望伤害+口径说明）、`determinizeFromBelief`（按后验采样一致确定化世界，张数不变、不超副本、可复现）；绝对不读对手真实手牌/牌库/奥秘 cardId。自检 `scripts/v67-intel-test.mjs` **41/41**（含 Proxy 毒化/删除隐藏字段验证）；旧 `v65-intel-test` 33/33、`v63-hidden-test` 11/11、`v65-test` 69/69 回归通过；文档 `docs/v67-inference.md` |
| 推断能力评测（Top-1/Top-5/熵/30 张识别/信息价值 gap） | `scripts/v67-intel-eval.mjs` 实跑 120 局 = `ss-hidden-obs.jsonl` 80 局 + 内部 DECK_DB 对局 40 局，每快照 2 局贪心推演（`training/v67/intel-eval.json`、`training/v67/intel-report.md`）。**内部引擎对局（真实牌组来自 DECK_DB，deckId 命中口径）**：揭示 N=1 → Top-1 0.300 / Top-5 0.725 / 熵 3.933 bits / 精确识别 0.300 / Card recall 0.626 / Jaccard 0.566；N=3 → 0.575 / 0.875 / 3.048 / 0.575 / 0.860 / 0.817；N=5 → 0.750 / 0.950 / 2.192 / 0.750 / 0.959 / 0.930；N=8 → 0.800 / 0.975 / 1.652 / 0.800 / 0.970 / 0.949；N=12 → 0.800 / 0.975 / 1.451；全揭示 → 0.800 / 0.975 / 1.316 / 0.800 / 0.970 / 0.949。**库外 jsonl 构筑（经典/非 DECK_DB 牌组）**：无 deckId 命中（Top-1/Top-5=0），全揭示熵 3.892、Card recall 0.105、Jaccard 0.042（如实记录库外识别弱）。**信息价值 gap（80 个中局快照）**：公开后验 belief 胜率 0.650、全知 oracle 上界 0.7813、随机先验 random 0.5875 → gap(oracle−belief)=**0.1313**、推断价值(belief−random)=**0.0625**；为贪心静态策略小样本代理指标，不等同天梯胜率 |
| 任意自定义卡组分析 | 新增 `src/v5/deck-eval.js` 并增强 `src/v5/deck-analysis.js`（保留旧 API）：任意 30 张/自定义/混搭/卡组代码导入输入归一化（字符串或对象，非 30 张/未知 id/超编传说记录 warnings 不崩溃）；新增 `winrateEstimate`（从 `DECK_DB.env` 按 archetype 轮换选 ≤6 套对手、换边 2 局、确定性 seed、`rolloutState` 轻量自对弈、Wilson 区间并明确标注小样本粗评）、`combos`（法伤联动/武器+冲锋/连击/爆发直伤簇/铺场嘲讽/曲线峰值，带证据）、`recommendations`（按曲线缺口与缺陷推荐 3–6 张同职业/中立替换牌+原因）、`archetypeRobustness`（仅用公开卡牌逐步揭示 4/8/12/全 + `beliefFor` 后验，输出被误判为哪些 archetype 及误判风险，全程不读隐藏区域）；`analyzeRandomness` 增 `dependencyScore`(0–100)/`dependencyNote`。`scripts/v67-custom-deck-test.mjs` **15/15 通过**（12 套随机职业混搭 + 全中立/24 张缺牌/重复传说 3 套边界 + 1 套环境对照，约 1.2s）；`scripts/v67-custom-deck-bench.mjs` 16 套实测平均 **≈63–85 ms/套**（胜率粗评 0.667–1.000 等，详见 `training/v67/custom-deck-bench.json`）；文档 `docs/v67-custom-deck.md`；`v65-analysis-test`、`v5-test` 130,987/0、`v65-fullcard-test` 11,592 全过 |
| 整局最优 vs 局部最优两级策略与消融 | 新增 `src/v5/strategic.js`：`twoLevelChooseAction(state, side, opts)` 返回 `{action, score, localScore, globalScore, winrate, candidates:[{action,local,global,winrate,reason}], debug}`；局部层 = 本回合贪心/1 层枚举最佳交换与出牌顺序 + `findLethalLine` 斩杀优先；全局层 = `staticWinProb`/`modelEval` 价值网 + 隐藏信息确定化推演（`determinizeHidden`/后验采样，`depth` 可调）+ 资源节奏 + 下回合威胁；可调 `globalWeight λ / depth / rollouts / candidateLimit / budgetMs`，种子可复现。消融 `scripts/v67-strategic-ablation.mjs`（32 套 holdout 未见牌组，每组 20 对换边 = **40 局**，种子基 810001，`training/v67/global-local-ablation.json`）：baseline 局部-only λ=0 **50.0%**；λ=0.25 **60.0%**；**λ=0.50（最佳）70.0%（±14.2pp）**；λ=0.75 60.0%；λ=1.00 60.0%；λ=0.5,d1,r1 60.0%；λ=0.5,d1,r3 60.0%；对照 `expertChooseAction` 52.5%、`strongChooseAction` 60.0%——中段融合最优，纯局部短视/纯全局牺牲本回合确定性；单局成本 1.04–1.68 局/秒。`scripts/v67-strategic-test.mjs` **21/21 通过**（含斩杀优先、λ 行为差异、隐藏字段 Proxy 毒化、同 seed 复现、中位 28ms/p95 34ms）；文档 `docs/v67-global-local.md`；局限：每组 40 局 CI ±14–15pp，±10pp 差值不可过度解读 |
| 训练扩容（RL 2 轮 + SoloStone 隐藏对局 3 万局） | RL 续跑自 `training/rl-fixed/state.json`（`--resume --games 13260000 --workers 20 --iterations 13`）：iter 12、13 各 **1,020,000 局**，本轮新增 **2,040,000 局 / 600,000 价值样本**，累计 **12,147,273 局 / 3,150,000 价值样本**（13 轮，总 10,183s）；iter12 平均回报 0.7027 / vsQuick 54.5% / vsPrev 50.0% / logloss 0.5142→0.5139 / 940s / 1085 局/秒；iter13 回报 0.7033 / vsQuick 51.0% / vsPrev 50.0% / 0.5146→0.5144 / 949s / 1075 局/秒（`training/v67/rl-expanded/`，state.json 已 gitignore，checkpoint-iter-12/13、summary、card-understanding 入库）。SoloStone 隐藏模式再跑 **30,000 局**（classic greedy 4 workers，`training/v67/ss-hidden-expanded-stats.json`）：决策样本 **1,748,047** / 局面样本 **503,708** / 胜1 16,490・胜2 13,500・平 10 / 失败 0 / **70.952s / 422.82 局/秒**；与子任务 A 2,000 局合计 **32,000 局 / 1,863,811 决策样本 / 537,061 局面样本**。**未见牌组隐藏信息重评**（`training/v67/unseen-hidden-eval.json`，32 套 holdout、240 对双向换边，240 局/对局）：expanded vs fixed **50.62%**（243-237，95% CI 46.15%–55.09%）、vs initial 49.38%、fixed vs initial 49.58%；对 quick：expanded 56.67%（CI 下界 50.40%）、fixed 52.92%、initial 54.17%。判据（≥55% 且 CI 下界 >50%）未达 → **保留原 v6.5 专家权重 `expert-weights.js`，v6.7 expanded 价值网仅作训练产物留档**（`scripts/v67-hidden-eval.mjs` 仅评估不改权重）。 |
| 统一训练账本与 v6.8 阶段报告 | 新增 `training/training-ledger.json`（`scripts/v67-training-report.mjs` 从实际产物汇总，缺失口径置 null）：训练局数 **22,456,223**（RL v6.5 10,200,000 + SoloStone 闭环 28,800 + v6.5 专家自对弈 48,150 + v6.6 修复版 10,107,273 + v6.7 RL 扩容 2,040,000 + SoloStone 隐藏 32,000）、消融实验 **900,000** 单列、评测 **8,792**，**累计 23,365,015 局**；决策样本（SoloStone 口径）**3,048,952**、局面样本 **843,453**、价值样本（JS 训练器口径）**4,824,478**（与 SoloStone 样本分列不混算）。阶段报告 `training/v68-rl-report.md` / `.json`：13 轮 RL 曲线（含 reward/logloss/vsQuick/vsPrev）、SoloStone 隐藏扩容、推断指标（混合+internal 双口径，gap 0.1313 / 推断价值 0.0625）、9 组全局-局部消融、未见牌组重评与不替换权重结论、局限。 |
| 实时监控面板（独立分支 `feat/live-monitor`，未合并 main） | worktree `D:\DSH\Future\kamidai-monitor`，分支 commit `2d10c41` → 第二轮修复 `78b022d` + 截图 `7a79bee`（已 push）：① **直播改为 SoloStone 真实隐藏信息对局**：`scripts/monitor-solostone.mjs` 拉起 HsSim `hidden --suite classic --games 1 --workers 1 --policy greedy --obs-games 1 --obs-out <jsonl> --light`，读公开观测 JSONL 映射后 POST `/ingest`（`--games 0 --delay 60` 持续循环、单 worker 节流），`truth` 整段不进任何事件；② **源头字段级隐藏掩码**（`scripts/monitor-common.mjs` 生产者 + `monitor-server.mjs` 两层）：对手未揭示手牌只留张数、牌库只留张数、奥秘只留数量、对手英雄牌/任务隐藏；完整数据仅在显式 `--god-view` 时发送（默认关），回放落盘同样掩码；③ 面板补齐双方英雄/血甲/武器/地标/奥秘/法力/牌库/坟场/疲劳/回合、随从词条与可否攻击、动作日志、候选评分/耗时/深度/理由、对手后验 Top-K/未知质量/威胁、训练指标曲线、单局回放；④ 权重每次现读主仓库 `src/v5/expert-weights.js`（显示 v6.5 / 未见牌组胜率 81%），`monitor-play.mjs` 切 strong/expertChooseAction 足预算；卡面静态托管 `/v5/cardart-hd/`（HD 512 → 128 → SVG 占位），卡牌详情含费用/攻血/类型/关键词/描述与卡面大图。`scripts/monitor-test.mjs` **23/23**（含默认事件无对手手牌 cardId/name、无对手牌库内容；`--god-view` 才出现）、回归 v5-test 130,987 / v61 70 / v63 11 / v65 69 全 0 失败、两档截图 `docs/shots/monitor-desktop-1440x900.png` / `monitor-mobile-390x844.png`、`docs/live-monitor.md`。局限：SoloStone `hidden` 贪心策略本身不输出模型候选评分/搜索深度（候选区标注「当前策略未输出候选评分」，该明细仅 strong 自对弈源有）；SoloStone 观测未暴露动作目标；SS 库外卡保留原名占位图；部分英雄名未中文化；内存缓冲 600 事件、单局落盘上限 2000 步 |
| 回归测试 | `v5-test` 130,987 / 0；`v5-fulltest` **166 / 0**；`v61-test` 70 / 0；`v63-hidden-test` 11 / 0；`v65-test` 69 / 0；`v65-intel-test` 33 / 0；`v65-analysis-test`、`v65-historical-test` 通过；`v65-fullcard-test` 11,592 全过；`v66-kw-{a,b,c1,c2,c3}` 26+12+26+30+17 = 111 / 0；`v66-residual-test` 27 / 0；v6.7 新增：`v67-custom-deck-test` **15 / 15**、`v67-intel-test` **41 / 41**、`v67-strategic-test` **21 / 21**、`v67-ss-hidden-check` 4,532 条观测 **0 泄漏**；`v65-cdp-test` **26 / 0**（1440×900 桌面 + 390×844 移动 + 牌组构筑 AI 深度分析，零 JS 异常；分析等待放宽至 9s）。CI 新增 4 个 v67 测试步骤 |
| 构建 / 发布 | `package.json` / `src/v5/update.js` 版本 **6.7.0**；`vite build` 通过（dist JS `index-DkGfH17k.js` 6,291,002 B / CSS 291,031 B）；`.gitignore` 排除 `training/v67/rl-expanded/state.json`（74MB）；推送 main 触发 CI 测试+构建并发布 `v6.7.0-build.N`（Web zip + Android APK），游戏内自动更新检测 6.7.0 |

## v6.6 · 历史版本（SoloStone 行为级差分复刻 + 修复版 1010.7 万局 RL 训练 + v6.5 审计残余清零 + 真炉石客户端视觉对接设计）

| 模块 | v6.6 实现 |
| --- | --- |
| SoloStone 行为级差分（唯一权威） | 以 `third_party/SoloStone` 内嵌 SabberStoneCore 为唯一权威，把原来「静态卡定义对照」升级为**真实执行后行为对照**：`scripts/v68-soloparity.mjs` 对全部命中本地卡表、带可执行效果且 SS 有定义的牌**全量不截断**建 1905 个探针场景（卡牌 1686 + 衍生物 219），同一沙箱（P1 法师 / P2 战士，22 血 0 甲 10 费，双方 30 张 4/5 白板牌库，P1 手牌 4 白板+被测牌、P2 手牌 5 白板）分别由 C# `HsSim probe` 与本地 `src/v5/engine.js` 真实结算；血量/护甲/法力/奥秘/武器/场面绝对值比对，手牌/牌库取 after-before 增量；随机牌（文本含随机/50%/几率）单列不计确定性分母；SS 未实现 12 张、SS 沙箱前置不满足 24 张、本地异常 0 张单列 |
| 探针系统性缺陷修复 | 修 `third_party/SoloStone/sim/HsSim/ProbeRunner.cs`：① 英雄职业对齐 P1 法师 / P2 战士；② 移除亡语场景强行塞己方白板；③ 只销毁本场景打出的那张牌（按 playedId 追踪）；④ 目标匹配先按 target id 找 PLAY_CARD 任务、再退回无目标任务，不再误报 noLegalPlay；⑤ 目标解析覆盖 enemyHero/friendlyHero/enemyMinion/friendlyMinion/anyMinion/anyCharacter。重写 `scripts/v68-soloparity.mjs`：本地沙箱与 SS 完全同构（真实 `minionFromInstance` 单位、真实死亡/光环结算、关键词只比 SS 跟踪的 7 种、按场景早于抽牌的快照做增量）；SS 缓存 `training/solostone/v68-probe-cache.json`（hash 校验，`--no-cache` 重跑 C# 全量探针约 7 秒） |
| 行为一致率（诚实基线） | 确定性一致 **1172 / 1387 = 84.5%**（确定性不一致 215，占全部场景 61.5%）；按组：卡牌 **1006/1211 = 83.1%**（1686 场景）、衍生物 **166/176 = 94.3%**（219 场景）、环境+职业牌组用卡 **40/50 = 80.0%**（64 场景）；随机牌 482 个场景中观测一致 251；SS 自身未实现 12、沙箱前置不满足 24、SS 缺失 0、本地异常 0；无效果/白板跳过 507 张。报告：`docs/solostone-parity-behavior.md` / `.json`、`training/v68-solostone-parity.json`、`training/v68-fail-buckets.json`（旧静态版 `docs/solostone-parity.{md,json}` 保留对照） |
| 分桶意图覆盖（5 个覆盖文件 / 162 张） | 新增 `data/ss-effects/README.md` 与 `scripts/ss-port.mjs`：按 SoloStone C# 真实任务改写本地卡定义（支持 `cost/atk/hp/text/type/effects/target/kw/combo/note`），5 个分桶文件 `bucket-{buff,draw,summon,damage,mana}.json` 共 162 张覆盖（buff 25 / draw 29 / summon 27 / damage 33 / mana 49，部分经复核撤回）；每桶未支持项写入 `_needs-{buff,draw,summon,damage,mana}.json`（缺引擎 op/cond 清单） |
| 引擎/编译器系统修复 | `src/v5/engine.js`：法力可超过 10（幸运币/激活等临时法力真实叠加）、`onCardPlayed`/`onPlayMinion` 排除打出随从自身触发（活化狂战士等不再伤自己）；`scripts/hs-compile.mjs`：衍生物不再强制 `cost=0`（保留真实费用）；`scripts/ss-port.mjs` 允许覆盖基础面板；`scripts/ss-extract.mjs`/`ss-diff.mjs` 产出 `data/solostone-effects.json`（3709 张 SS 卡任务/playReqs/文本） |
| 残余不一致（如实记录，未粉饰） | 215 个确定性不一致 + 231 个随机差异的主要族：board:buff 34、handDeck:draw 32、board:summon 27、handDeck:addCard 19、board:destroy 15、board:keyword 12 等；根因多为本地缺对应 op/cond（如 `targetAtkLE 1` 条件导致机械异种蝎/黑骑士/王牌猎人等 destroy 目标筛选不完整、`summonJadeGolem`、`drawAllDeck`、`copyTargetToHand`、revealCompareDraw、各色条件）或 SS 数据滞后（如 AT_011 神圣勇士 SS 仍用旧版「Whenever a character is healed」→ TriggerType.HEAL，本地按现行「过量治疗」onOverheal，保留本地正确关键词语义不迁就旧数据）；DAL_770 欧米茄毁灭者 SS 探针沙箱中 `Conditional(IsManaCrystalFull)` 未触发而本地按真实规则触发，二者均如实注记；机制性缺口见各 `_needs-*.json`，下一阶段按需求清单补 op/cond 后重跑可复算 |
| v6.5 审计残余清零 | `scripts/v65-card-audit.mjs` 重跑 `training/card-effect-audit.json`：`metrics.batch4Residuals` 的 4 张 ownUnlanded（`hs_yog_530` 暮光头领古加尔、`hs_dmf_188t` 腐蚀术、`hs_tlc_251` 蛮鱼挑战者、`hs_gdb_136t` 星系投影）全部落地，ownUnlanded=**0**；新增 `scripts/v66-residual-test.mjs` **27/27 通过**并已加入 CI |
| 修复版 RL 训练（奖励取卡 bug 修复后重跑） | `scripts/v66-rl-train.mjs --resume --out training/rl-fixed` 在 v6.5 修复奖励取卡 bug 后继续训练：**11 轮、累计 10,107,273 局真实完整对局**（第 1/2 轮各 510,000 局，第 3–10 轮各 1,020,000 局，第 11 轮 927,273 局补足 ≥1,000 万）；新增价值样本 **2,550,000** 条（样本池上限 300,000）；耗时 **8,288 秒**（约 138 分钟，含 v6.6 期间 20 worker 并发与其它构建/测试争用；单轮 902–1,428 局/秒），总账本（v6.5 11,176,950 + 修复版 10,107,273）**21,284,223 局**。事件奖励确认生效（第 11 轮：manaEfficiency 11,722,450 次 / Σ336,149.96，curve 8,003,422 次 / Σ80,034.22，gamble 555,132 次 / Σ27,756.6，riskyAhead 751,969 次 / Σ-15,039.38，lethalBonus 129,870，missedLethal -65,618.4）；各轮 vs 快速启发式 47.0%–60.0%、vs 上一代恒 50.0%、价值 logloss 0.5127–0.5172 区间震荡（**未观测到随迭代持续上升**），原始日志 `training/rl-fixed/train.log`、`train-iter11.log`，摘要 `training/rl-fixed/summary.json`，逐卡理解 `training/rl-fixed/card-understanding.json`，逐轮 11 个 `checkpoint-iter-*.json` 均入库（state.json 70MB 可复算，已 gitignore） |
| RL 权重评估与决策（如实） | 独立头对头评估 `.tmp/eval-rl-final.mjs` → `training/rl-fixed/final-eval.json`（32 套未见牌组、同 1 步前瞻策略 0.35、无 cardIntel、240 对 = 480 局）：finalVModel vs 初始 EXPERT_MODEL w[0:20] **49.79%（239-241）≈ 持平**；对快速启发式 initial 52.08% → final 54.17%（各 240 局，样本小）。结论：**不替换** `src/v5/expert-weights.js`（保留 v6.5 专家权重：未见牌组真实胜率 81.0%）；修复版 RL 价值网仅作为训练产物留档，不作为部署权重 |
| 真炉石客户端视觉对接（v6.9 前置，不阻塞 v6.6） | 新增 `docs/v69-live-client-vision.md`（7 层架构、已核实本地卡表/卡面事实、开源参考核实、合规红线：仅本地单人/练习/好友模式，不采用炉石兄弟/Hearthbuddy、P0/P1/P2 路线、ROI/OCR/自训模型清单）与可选 PoC `scripts/live-client/`（Python 状态模型/规则/合成帧自测 + Node 专家 AI 适配器，`python scripts/live-client/test_poc.py` **11/11 通过**，专家 AI 对合成状态返回合法 attack 动作） |
| 回归测试 | `v5-test` **130,987 / 0**；`v5-fulltest` **166 / 0**；`v61-test` 70 / 0；`v63-hidden-test` 11 / 0；`v65-test` 69 / 0；`v65-intel-test` 33 / 0；`v65-analysis-test` 通过；`v65-historical-test` 通过；`v65-fullcard-test` 7,543 + 4,049 = 11,592 全过；`v66-kw-{a,b,c1,c2,c3}-test` 26+12+26+30+17 = **111 / 0**；`v66-residual-test` **27 / 0**；`v65-cdp-test` **26 / 0**（1440×900 桌面 + 390×844 移动，零 JS 异常）；`v68-soloparity` 全量复算一致率 84.5% |
| 构建 / 发布 | `package.json` / `src/v5/update.js` 版本 **6.6.0**；`vite build` 通过（dist JS 6,270.58 kB gzip 1,078.48 kB）；CI 新增 `v66-residual-test` 步骤；推送后由 CI 构建并发布 `v6.6.0-build.N`（Web zip + Android APK） |

## v6.5 · 历史版本（全卡逐张效果复刻 + 11 职业原版规则 + 第 4 批关键词清零 + SoloStone 接入 + 首次 10.2M 局 RL）

| 模块 | v6.5 实现 |
| --- | --- |
| AI 对手卡组推断 | 新增 `src/v5/deck-intel.js`：`inferOpponentDeck` 依据对手公开已打出的牌（`cardsPlayed`）+ 职业 + 卡组库（`DECK_DB` 204 套）给出候选牌组后验概率、archetype 混合、关键威胁牌与中文摘要；`beliefFor`（LRU 缓存）、`determinizeHidden`（信念采样：对手手牌/牌库/奥秘按推断后验替换）、`sampleOpponentPool`、`sampleOpponentSecrets` 全部只读公开信息，隐藏区域改动不影响推断（`v65-intel-test` 33 项断言） |
| AI 代打 = 最强 AI | `STRONG_AI_PROFILE = { rollouts:3, candidates:10, budgetMs:420, maxTurns:30, maxSteps:360, searchDepth:2, searchWidth:12, desperationThreshold:0.3 }`；`strongChooseAction` 与 `expertChooseAction(STRONG_AI_PROFILE)` 完全同一策略；对局内「🤖 AI 面板 → 让 AI 代打」即调用 `strongChooseAction`（代打速度 5 档可调） |
| 卡组深度分析 | `src/v5/deck-analysis.js` + `ai.js`：制胜点（深度推断，如节奏压制/铺场推进/关键 Combo/武器路线/资源价值）、致命缺陷（如缺少 AOE）、发现/随机性评估（方差/依赖度/孤注一掷翻盘点）、留牌指南与关键牌、针对性调牌建议、任意卡组快速自对弈适配（`deck-adapt.js` 的 `adaptToDeck`）全部接入「牌组构筑 · AI 分析」页（CDP 实测字段可见） |
| 历史卡组 150+ | 新增 `scripts/build-historical-decks.mjs` + `public/v5/hs/historical-decks.json`：**132 套历史流派牌组**（11 职业各 12 套，覆盖 Classic/NAXX/GVG/LOE/WOG/Karazhan/MSG/Ungoro/KFT/Kobolds/Witchwood/Boomsday/TGT/Rastakhan/RoU/Uldum/DoD/AoO/SoU/Barrens/Festival/TITANS/Whizbang/Paradise/Great Dark Beyond 等年代与 aggro/midrange/control/combo 四流派）；`v65-build-deckdb.mjs` 重建 `src/v5/deck-db.js`：**204 套**（env 41 / pro 15 / historical 132 / starter 16） |
| 专家 AI 2.0（20 维隐藏信息特征） | `src/v5/expert.js` 的 `stateFeatures` 16→**20 维**（新增斩杀临近度、手牌直伤储量、面对明面场攻生存余量、场面宽度差，全部来自公开信息 + 己方手牌）；新增 `findLethalLine`（本回合确定斩杀线搜索）、`recommendMulligan`（按对手流派留牌）、`cardIsStochastic`/`cardFaceDamage`（随机性/直伤识别）；`expertChooseAction` 增加「孤注一掷」：`staticWinProb < 0.3` 时自动提高 rollout 权重 α≥0.85、推演次数 ≥3、候选 ≥8，并偏向带随机性/发现的高波动翻盘线；顺风局不赌。`scripts/v65-mastery-train.mjs`（4 代 × 9,000 局 = **48,150 局 / 874,478 样本**）→ 权重写入 `src/v5/expert-weights.js`（version v6.5，20 维）：世代门禁 G1 72.0%/核验 75.0%、G2 53.0%/55.0%、G3 57.0%/50.0%、G4 51.0%/51.0%（G4 未达 52% 门槛，如实记录，`allGenerationsDominant=false`）；未知对手牌组（未见牌组）真实胜率 **81.0%（81-19）**、训练池 80.0%、纯随机合成牌组 76.5%、对第 1 代同协议未见牌组 **58.0%** |
| 挑战最强 AI + 卡组分析 UI | `V5Modes.jsx` 新增「挑战最强 AI」模式：指定 AI 环境卡组 / 「AI 自组当前最强卡组」（显示 AI 评估：单卡均分、原型、综合强度分）；对局面板「专家 AI · 实时分析」显示当前胜率、候选动作、对手卡组推断、AI 代打、模型信息（4 代隐藏信息自对弈 · 874,478 样本 · 20 维公开信息评估 · 未见牌组真实胜率 81%） |
| 11 职业去除非原版状态 | 删除 `src/v5/status.js` 与全部自造英雄状态（plating 多层护甲 / ritual 仪式 / str / dex / frail / vuln / weak / poison / regen / thorns）；`cards.js / engine.js / ai.js / expert.js / run.js / UI` 中英雄被动清空、状态改回炉石原版 op（armor / heroAtk / heal / draw / buff / damage / freeze），11 个炉石职业（战士/圣骑士/牧师/死亡骑士/术士/恶魔猎手/法师/萨满/潜行者/猎人/德鲁伊）+ 5 个本作主将均按原版规则；CDP 实测对战界面/深度分析页无任何 plating/ritual/多层护甲 等芯片 |
| 全卡逐张效果复刻（HS_FULL 7543 + HS_TOKENS 4049） | `scripts/hs-compile.mjs` 第二轮全量重写：废除 semanticFallback（`semanticOrigin=0`），编译范围扩展到 **HS_FULL 7,543 + HS_TOKENS 4,049 = 11,592 张**（V5_CARDS 19,673）；新增 imbue / dormant / infuseTick / starshipAccumulate / starshipLaunch / miniaturize / darkGift / corruptCheck / omen / colossal / splashAdjacent / rewind / grantDeathrattle / grantBattlecry / addCorpse / fullHealHero / destroyEnemySecrets / copyEnemySecrets / unlockOverload / giveCoinToEnemy / forceAttackTarget / drawCostSpells / powerCharges / powerBonus 等 op 与 corpsesGE 条件；修复 `splitLabelRespect` 丢弃标签前缀导致「亡语变战吼、奥秘变法术」的回归（HS 数据 deathrattle 966 / secret 123 / battlecry 3511 / spell 4054）；`v65-fullcard-test.mjs`：**可收集 7,543 + 衍生物 4,049 = 11,592 张全部通过**（打出失败 0 / 异常 0 / 无观测效果 0；观测渠道 immediate 7464 / trigger 1474 / event 21） |
| 逐卡审计（真实审计脚本输出） | `scripts/v65-card-audit.mjs` 重跑 `training/card-effect-audit.json`：总卡 11,592（有规则文本 10,502 / 90.6%）；**matched 9,989（86.2%）/ partial 58（0.5%）/ semantic 0 / noFx 1,545（13.3%）/ missing 0**；有可执行效果 withExec 8,959（77.3%，占有文本 85.3%）；可收集分档 matched 6,544 / partial 39 / noFx 960，withExec 6,516/7,543（86.4%）；unknownOps = `[]`；`metrics.examples` 13 张真实执行示例（休眠/注能/腐蚀/锻造/星舰/灌注/巨型/黑暗赠礼/回溯/兆示/法术迸发/过量治疗等） |
| 第 4 批关键词清零（18 个） | 见下表「第 4 批关键词落地表」：`excavate 25`（发掘：发现一张费用降低(1)的牌，可升级多次；op excavate + cond excavateCountGE）、`finale 24`（压轴：本回合已用过其他牌则额外效果；cond otherCardPlayedThisTurn，修复「压轴」误映 manaZero）、`tourist 13`（游客：字段 tourist + 构筑联动）、`fabled 12`（奇闻：字段 fabled + 本体效果）、`quickdraw 19`（快枪：trigger quickdraw + 引擎 `_drawnThisTurn` 闸门）、`overheal 14`（过量治疗：trigger onOverheal + 仅被过量治疗者自身/同侧触发 + healed>0 闸门）、`dormant 167`（休眠：字段 dormant / op dormant / dyn.dormant，自我休眠与使目标休眠 N 回合、唤醒不可攻击/不可被指定）、`reborn 117`（复生：kw/addKw reborn，赋予他牌复生也会 1 血复活一次）、`colossal 31`（巨型：op colossal + 附属肢体生成）、`infuse 83`（注能：字段 infuse{need,fx}，达标后追加升级效果）、`corrupt 76`（腐蚀：字段 corrupt{threshold,fx} + corruptCheck，腐蚀前后效果都生效）、`forge 42`（锻造：字段 forge{cost,alt.fx} + 修复 forgeCard 读取 alt.fx + onForge 触发 + forgedCountGE）、`kindred 30`（延系：cond sameTypePlayed / sameRacePlayed）、`spellburst 55`（法术迸发：trigger spellburst + 施法后触发一次防重复）、`echo 22`（回响：kw / addKw echo + 「手牌全体随从获得回响」）、`manathirst 21`（法力渴求：cond maxManaGE 兜底映射）、`tradeable 64`（可交易：字段 tradeable + trade 动作）、`magnetic 59`（磁力：kw/addKw magnetic + 合体判定修复为板内校验 + 属性合并去重） |
| 第 4 批单测 | 新增 5 个逐词单测脚本（真跑引擎状态断言）：`scripts/v66-kw-a-test.mjs` **26 通过 / 0 失败**（发掘 7 / 压轴 4 / 游客 7 / 奇闻 8）、`v66-kw-b-test.mjs` **12 / 0**（快枪 5 / 过量治疗 6 + 静态核对）、`v66-kw-c1-test.mjs` **26 / 0**（休眠 10 / 复生 8 / 巨型 8）、`v66-kw-c2-test.mjs` **30 / 0**（注能 8 / 腐蚀 8 / 锻造 8 / 延系 6）、`v66-kw-c3-test.mjs` **17 / 0**（法术迸发 4 / 回响 3 / 法力渴求 3 / 可交易 3 / 磁力 4）；合计 **111 条断言全绿**，已加入 CI |
| 第 4 批审计残余（如实、不掩盖） | 审计 `metrics.batch4Residuals` 共 80 条残余：reference 类别名/他牌/衍生物引用 30 张 + reference(noFx) 15 张、complexTrigger 未建模复杂触发 22 张、substring 子串误匹配 6 张（「恢复生命」误含子串「复生」）、**ownUnlanded 真·本牌效果未落地 4 张**：`hs_yog_530` 暮光头领古加尔（随机畸变腐蚀整局）、`hs_dmf_188t` 腐蚀术（批量腐蚀手牌）、`hs_tlc_251` 蛮鱼挑战者（下一个延系效果触发两次）、`hs_gdb_136t` 星系投影（占位正文无 trigger）；逐条样本在 `training/card-effect-audit.json` 的 `metrics.batch4Residuals`。所有 18 个关键词在审计脚本 KEYWORDS 中 `implemented=true`，残余均为类别名/他牌引用/复杂触发，无「引擎未实现」项 |
| SoloStone 真实模拟接入 | 接入开源 **SoloStone**（`third_party/SoloStone`，AGPL-3.0，C#/.NET 10 修改版 SabberStone 引擎 + `sim/HsSim` 无头模拟器；源码约 74MB 不入库，仅提交补丁 `third_party/SoloStone-kamidai.patch` 与文档 `docs/solostone-report.md`、`docs/solostone-patch.md`）；新增 `HsSim batch` 子命令（`sim/HsSim/BatchRunner.cs` + `GreedyPolicy.cs` + `Program.cs` 修改）：进程内多局、预加载、`--light` 去掉逐步指纹与 decision 轨迹、greedy 策略、多线程；补丁后 **360.75 局/秒（8 线程，优化前原路径 46.66 局/秒，7.73×）**，决策样本吞吐 4.39×；**优化后每百万决策样本耗时 48.3 秒（原 211.9 秒）/ 每百万局面样本耗时 167.1 秒（原 732.3 秒）**；goldens check 不回退 |
| SoloStone 训练闭环（3 轮） | 新增 `scripts/v66-solostone-loop.mjs`：每轮 ① KAMIDAI 自对弈训练（调用 `v65-mastery-train.mjs`，`KAMIDAI_WEIGHTS_OUT`/`KAMIDAI_TRAIN_OUT` 写到 `training/solostone/round{k}/`，不覆盖主权重）→ ② SoloStone batch 主采样 6,000 局/轮（classic/modern/core-reprints 均分，greedy，8 线程，`--light`）+ 留出套件 standard-batch-1 评估 600 局/轮（greedy 300 + random 300）→ ③ 样本回流（牌组×牌组胜率先验 Laplace α=1，Brier/logloss 校准写入 `round{k}/feedback.json`）→ ④ 未见牌组重评；3 轮结果：SoloStone 主采样 **18,000 局** + 留出 **1,800 局**（共 19,800 局）+ KAMIDAI 自对弈 9,000 局；SoloStone 决策样本 **1,185,141** / 局面样本 **306,392** + KAMIDAI 样本 162,165；累计样本账本 **3,431,975**（v6.4 基数 1,778,277）；留出 greedy 先手侧胜率 57.3% / 55.0% / 56.7%，random 49.3% / 54.3% / 54.7%；策略层次如实说明：SoloStone 内为 greedy/random 策略逐步决策，KAMIDAI 权重仅作套牌抽样先验与胜率校准，无 JS 权重逐决策驱动 C# 引擎；日志 `training/solostone/loop-master.log` / `loop-round{1,2,3}.log` |
| AI 模拟训练 1.0（第 5 批·强化学习） | 新增 `src/v5/rl-reward.js`（奖励配置 `RL_REWARD_CONFIG` + 势能/事件/终局/斩杀可用性函数）+ `scripts/v66-rl-train.mjs`（`worker_threads` 多线程，自对弈 RL：终局 ±1 + 势能塑形 γΦ(s′)−Φ(s) + 事件奖励 manaEfficiency/lethalBonus/missedLethal/gamble/riskyAhead/curve + 起手质量；1 步前瞻 fitted value iteration（候选 = quickPolicy 建议 + K−1 随机合法动作，比较事件奖励 + γV(s′)，斩杀直接 1e6）；每轮聚合卡牌级统计 → 价值网络 20 维 logistic 拟合（replay 上限 300k）→ 评测 vs 快速启发式 / 上一代 → 写 `training/rl/checkpoint-iter-*.json` 与 `state.json`（`--resume` 可续跑）→ 逐卡理解 `training/v67-card-understanding.json`）。**主训练 20 轮 × 510,000 局 = 10,200,000 局真实完整对局**（> 1,000 万局目标达成），新增 20 维局面价值样本 **800,000** 条（局数≠样本数，分列）；耗时 **140 分钟**、均吞吐 **1,212 局/秒**（16 worker）；对快速启发式（32 套未见牌组、100 局换边）Stage 0 基线 **61.0%** → 训练后 **54.0%**，平均回报 0.2408，价值 logloss 0.5140；总账本（RL 10.2M + SoloStone 闭环 28,800 + v6.5 专家自对弈 48,150 + 消融 900,000）= **11,176,950 局** |
| RL 奖励参数表 | 终局 win +1 / loss −1 / draw 0；势能：heroHp 0.012、armor 0.004、board 0.010、handSize 0.015、deckSize 0.003、opening 0.020（≤3 费 +1、≥6 费 −0.25，最多 ×4）；事件：manaEfficiency 0.04、lethalBonus +0.30、missedLethal −0.40、gamble +0.05（V<0.35 时打随机牌）、riskyAhead −0.02（V>0.65 时乱赌）、curve 0.01；γ=0.97；阈值 behindV 0.35 / aheadV 0.65；探索 ε=0.10、candidateK=3、lookaheadProb=0.10（评测 0.35）、learnerShare=0.30；逐卡理解项 λ=0.15（V 叠加 tanh(Σ卡牌价值分/6)×λ×0.05，己方手牌/场面 +、对手场面 −）。逐项设计理由与消融见 `training/v67-rl-report.md` 与 `training/rl-config.json` |
| 逐卡理解表 | `training/v67-card-understanding.json`：每张牌记录 appear / winInDeck / played / winPlayed / drawn / winDrawn / opening / winKept / playRate / avgTurn / valueScore（=(胜局内打出次数−0.5×打出次数)/√(打出次数+25)），并输出 topValue / worstValue / topPlayed；模型侧以 `cardIntel`（λ=0.15）进入 1 步前瞻的 V(s′) 评估，直接作用于策略 |
| RL 阶段报告 | `training/v67-rl-report.md` + `training/v67-rl-report.json`（由 `scripts/v67-rl-report.mjs` 生成）：阶段总表（阶段｜局数｜样本｜胜率｜奖励｜备注：Stage 0 基线 → Stage 1 自对弈 RL 20 轮 → Stage 2 SoloStone 回流 → Stage 3 全量 10.2M 完成总账）、逐迭代曲线、奖励参数表与设计理由、消融对照（`full` / `terminal_only` / `no_potential` / `no_event` / `no_gamble_lethal` / `no_mana` 各 150k 局）、逐卡理解 Top 价值 / 最坑、耗时吞吐与遗留问题 |
| 回归测试 | `v5-test` **130,974 / 0**；`v5-fulltest` **166 / 0**；`v61-test` 70 / 0；`v63-hidden-test` 11 / 0；`v65-test` **69 / 0**（新增：对手推断/信念采样/20 维特征不偷看/斩杀/孤注一掷/留牌/代打=最强 AI/深度分析）；`v65-intel-test` 33 / 0；`v65-analysis-test` 全通过；`v65-historical-test` 全通过；`v65-fullcard-test` 11,592 全过；`v66-kw-{a,b,c1,c2,c3}-test` 111 / 0；`v65-cdp-test` **26 / 0**（1440×900 桌面 + 390×844 移动零 JS 异常）。修复 v65-test 暴露的 2 处问题：孤注一掷时即使调用方传入更小 rollouts 也至少推演 3 次；隐藏信息决策断言改为只改「决策方对手」的隐藏区域（决策方自己的手牌/牌库对自身可见）。v5-test 的 `VALID_TRIGGERS` 白名单补充 `quickdraw / onOverheal / onForge / forge / onDamaged` |
| 构建 / 部署 | `package.json` / `src/v5/update.js` 版本 **6.5.0**；`vite build` 通过（dist JS 6,259.67 kB gzip 1,072.18 kB / CSS 291.03 kB）；`.github/workflows/hs-ladder-auto.yml` 新增 5 个关键词单测 + 全卡/情报/分析/历史卡组测试步骤，push 触发构建 → CI 自动 Release（`v6.5.0-build.N`）；`.gitignore` 排除 `third_party/SoloStone/`、`training/rl/state.json`、`training/solostone/round*/ss-*.jsonl`，保留 `training/rl/*.log`、`training/solostone/*.log` 入库 |

### 第 4 批关键词落地表（审计脚本 `scripts/v65-card-audit.mjs` 输出，`training/card-effect-audit.json` → `metrics.batch4Residuals`）

| 关键词 | 分组 | 落地信号（engine/compiler） | 单测断言 | mentions → uncovered（旧基线 → 新） | 残余归类 |
| --- | --- | --- | ---: | --- | --- |
| excavate 发掘 | A | op `excavate` + cond `excavateCountGE` | 7 | 25 → 4（旧 25） | reference(noFx) 2 / complexTrigger 2 |
| finale 压轴 | A | cond `otherCardPlayedThisTurn`（压轴误映 manaZero 已修） | 4 | 24 → 0（旧 24） | — |
| tourist 游客 | A | 字段 `tourist` + 本体效果 | 7 | 13 → 0（旧 13） | — |
| fabled 奇闻 | A | 字段 `fabled` + 本体效果 | 8 | 12 → 1（旧 12） | reference 1 |
| quickdraw 快枪 | B | trigger `quickdraw` + `_drawnThisTurn` 闸门 | 5 | 19 → 3（旧 19） | reference 2 / reference(noFx) 1 |
| overheal 过量治疗 | B | trigger `onOverheal` + 同侧/自身过滤 + healed>0 | 6 | 14 → 4（旧 14） | complexTrigger 3 / reference(noFx) 1 |
| dormant 休眠 | C1 | 字段 `dormant` / op `dormant` / dyn.dormant + 回合递减唤醒 | 10 | 167 → 5（旧 68） | 衍生物休眠/条件引用 |
| reborn 复生 | C1 | kw / addKw `reborn`（赋予他牌复生生效、1 血复活一次） | 8 | 117 → 25（旧 31） | 衍生物复生 / 类别名 / 子串误匹配 6 |
| colossal 巨型 | C1 | op/字段 `colossal` + 附属肢体生成（无肢体牌按 dyn 兜底） | 8 | 31 → 5（旧 6） | 类别名引用 3 / 形容词 2 |
| infuse 注能 | C2 | 字段 `infuse{need,fx}` + 引擎 infuseTick | 8 | 83 → 2（旧 29） | 类别名被动 2 |
| corrupt 腐蚀 | C2 | 字段 `corrupt{threshold,fx}` + `corruptCheck` | 8 | 76 → 9（旧 41） | 类别名引用 3 / 复杂动作 6 |
| forge 锻造 | C2 | 字段 `forge{cost,alt.fx}` + `onForge` 触发 + `forgedCountGE` | 8 | 42 → 0（旧 21） | — |
| kindred 延系 | C2 | cond `sameTypePlayed` / `sameRacePlayed` | 6 | 30 → 2（旧 10） | 类别名引用 2 |
| spellburst 法术迸发 | C3 | trigger `spellburst`（施法后一次防重复） | 4 | 55 → 3（旧 12） | 未建模动态 2 / 占位正文 1 |
| echo 回响 | C3 | kw / addKw `echo`（手牌全体随从赋予回响） | 3 | 22 → 1（旧 2） | 他牌描述 1 |
| manathirst 法力渴求 | C3 | cond `maxManaGE` + manathirstFallback | 3 | 21 → 0（旧 7） | — |
| tradeable 可交易 | C3 | 字段 `tradeable` + trade 动作（洗回牌库补抽 1） | 3 | 64 → 3（旧 4） | 类别名 1 / 衍生物引用 2（衍生物已带 tradeable） |
| magnetic 磁力 | C3 | kw / addKw `magnetic` + 合体判定/属性合并修复 | 4 | 59 → 10（旧 11） | 类别名/他牌描述/衍生物引用 |
| **合计** | | | **111** | 残余 80 条（reference 45 / complexTrigger 22 / substring 6 / ownUnlanded 4） | 已全覆盖关键词（starship/omen/rewind/darkGift/prepare/imbue/miniaturize/twinspell）未回退 |

### 第 5 批 RL 阶段总表（简明版，详细版见 `training/v67-rl-report.md`）

| 阶段 | 局数 | 样本 | 胜率 | 奖励（平均回报） | 备注 |
|---|---:|---:|---:|---:|---|
| Stage 0 · 基线评测 | 0 | 0 | 61.0% | — | v6.5 专家权重（20 维）+ 1 步前瞻 P=0.35 vs 快速启发式，100 局换边（61-39-0），未见牌组 32 套 |
| Stage 1 · 自对弈 RL（迭代 1–5） | 2,550,000 | 200,000 | 52.0% | 0.2409 | 累计 2,550,000 局；对上一代 50.0%；价值 logloss 0.5176→0.5134；1122 局/秒；先手加权胜率 54.0% |
| Stage 1 · 自对弈 RL（迭代 6–10） | 2,550,000 | 200,000 | 47.0% | 0.2391 | 累计 5,100,000 局；对上一代 50.0%；价值 logloss 0.5148→0.5141；1248 局/秒；先手加权胜率 54.0% |
| Stage 1 · 自对弈 RL（迭代 11–15） | 2,550,000 | 200,000 | 53.0% | 0.2396 | 累计 7,650,000 局；对上一代 50.0%；价值 logloss 0.5150→0.5126；1341 局/秒；先手加权胜率 54.0% |
| Stage 1 · 自对弈 RL（迭代 16–20） | 2,550,000 | 200,000 | 54.0% | 0.2396 | 累计 10,200,000 局；对上一代 50.0%；价值 logloss 0.5142→0.5140；1192 局/秒；先手加权胜率 54.0% |
| Stage 2 · SoloStone 真实模拟回流 | 28,800 | 1,653,698 | — | — | SoloStone 3 轮闭环：3 轮主采样合计 18,000 局（greedy，8 线程，classic/modern/core-reprints）+ 留出评估 1,800 局（standard-batch-1，greedy+random）；新增 SoloStone 决策样本 1,185,141 / 局面样本 306,392；KAMIDAI 自对弈 9,000 局 / 162,165 样本；回流用于套牌先验与胜率校准（非 JS 权重逐决策驱动 C# 引擎）；详见 docs/solostone-report.md |
| Stage 3 · 全量完成总账 | 10,200,000 | 800,000 | 54.0% | 0.2398 | 主 RL 训练 20 迭代累计 10,200,000 局（> 10,000,000 局目标已达成）；全量账本（含 SoloStone 19,800、v6.5 专家自对弈 48,150、消融 900,000）= 11,176,950 局；总耗时 140 分钟，均吞吐 1212 局/秒 |

**RL 阶段如实结论**：① 10,200,000 局真实完整对局已完成、价值 logloss 0.5176 → 0.5140；但最终对快速启发式 **54.0%**，低于 Stage 0 基线 61.0%，20 轮中「vs 上一代」19 轮为 50.0%（1 轮 51.0%）——在 100 局换边评测（噪声 ±10pp）下**未观测到可测的棋力提升**，不把「局数达标」说成「AI 显著变强」；② 复盘发现训练器奖励代码取卡 bug（引擎出牌动作只带 `handIndex` 不带 `cardId`），`manaEfficiency / curve / gamble / riskyAhead` 四项事件奖励在 10.2M 主训练与 6 组消融中从未触发（`gambleActs` 全 0）；已修复（`cardOfAction` 按 handIndex 取卡），50k 局验证 `gambleActs` 0 → 228,841、平均回报 0.2481 → 0.7030（`training/rl/ablation-full-fixed/summary.json`），**修复版尚未重跑 10.2M 主训练**（下一版重训）；③ 6 组消融（full 对照 + 5 组关闭项）最终 vs 快速启发式全部 55.0%，差异落在噪声内，不可区分。完整数据与局限见 `training/v67-rl-report.md` §3 / §8。

奖励参数表、消融实验对比（5 组）、逐卡理解 Top 价值/最坑列表与遗留问题全部写在 `training/v67-rl-report.md`；原始阶段数据在 `training/v67-rl-report.json`。

## v6.4 · 历史版本（炉石式对战区整体重制 + 全站高清卡面 + 回响/双生法术引擎落地）

| 模块 | v6.4 实现 |
| --- | --- |
| 对战区重做（照炉石做） | 新增 `src/v5/v64-battle.css`（`hb-*` 命名空间）+ `V5Battle.tsx` 的 JSX/辅助组件整体重写：设计画布 `calcViewport()`（宽屏 1280×800 / 竖屏 430×900，按 `min(vw/dw, vh/dh)` 等比缩放并居中），全部元素绝对坐标：棋盘铺满整屏、四角饰件（职业纹章）、对手英雄顶中 + 费用宝石英雄技能圆钮 + 武器/地标槽 + 法力条 + 牌库 + 手牌牌背（外露可数）、中线回合横幅、我方英雄 + 技能 + 武器/地标 + 牌库 + 法力水晶条（含过载）、右下绿色「结束回合」大按钮、底部扇形手牌（随张数自动收拢） |
| 棋盘视差 + 动效 | 指针移动写入 `--px/--py`：`.hb-table-bg` 平移 ±11px/±7px 并放大 1.06、`.hb-table-glow` 光斑、`.hb-motes` 粒子层、四角饰件各自反向视差；随从入场弹入、受伤抖动、死亡金环、回合横幅、出牌 burst、法术 reveal 均走绝对定位动画层 `.hb-floats` / `.hb-burst` / `.hb-reveal` |
| 卡面不再变黑 / 不再糊 | 新组件 `CardVisual` / `FaceImg` / `UnitArt` / `SlotCard`：新卡统一走 `faceUrlHdOf`（`./v5/cardart-hd/hs_<lower>.webp`，512px 整卡渲染）→ 失败回退 `faceUrlOf`（128px）→ 原创卡走 CSS 卡面；随从立绘 `UnitArt` 用卡面裁切，不再出现 `cardArtVar` 无名黑椭圆；`meta.js` 的 `hsFaceBase/faceUrlOf/faceUrlHdOf` 统一小写化卡名，修复「文件存成 `HS_CORE_EX1_001.webp` 而请求 `hs_core_ex1_001.webp` 全部 404」的根因 |
| 高清卡面 2,506 张全量下载 | `scripts/fetch-hd-cardart.py` 改用 `data/hearthstone/cards.all.zhCN.json` 建 `hs_<lower> → 官方原始 ID` 权威映射（衍生物 `AT_005t` 等大小写不再出错）：**finished 2506, fails 0**，全部落盘 `public/v5/cardart-hd/*.webp` + `index.json`（CI 每次重新生成） |
| 悬浮/长按预览不再溢出 | `src/v5/ui/Tips.tsx` 重写 `TipLayer`：`useLayoutEffect` 先按真实尺寸量测再决定上方/下方放置，贴底时自动上翻 + `maxHeight` 可滚动；战斗中悬停手牌/随从显示完整卡面 + 关键词 + 状态说明（`heroTipNode` 英雄职业故事/被动/技能/状态），触屏长按 420ms |
| 拖拽指示线重写 | 拖拽层 `.hb-drag-layer` 独立于缩放画布（fixed + 视口坐标 SVG），二次贝塞尔弧线（弓高 `min(58, dist*0.26)`）+ 粗箭头 `#hb-drag-head`（随指向旋转缩放）+ `outline` 描边发光；目标吸附到 `.hb-lane` / `.hb-hand` / `.hb-unit` 中心并切换绿色 `ok` 态 + 「松手召唤 / 松手施放」提示；ghost 卡牌 `translate3d` 跟随，CDP 实测 `d="M 695.9 758.6 Q 619.7 681.3 603.0 574.0"`、`head rotate(-98.8)`、落点后手牌 4→3 随从 1 |
| AI 速度设置 | `localStorage['kamidai_v64_prefs'] = {foeSpeed, autoSpeed}`，⚙ 设置弹层与 AI 面板代打速度条各 5 档（0.5× / 1× / 2× / 3× / 极速）：`runEnemyTurn` 延迟 `640/sp`、思考 `70~160ms`；`autoPlay` 延迟 `380/asp`、思考 `100~200ms` |
| 引擎规则补全 | `engine.js` 新增「回响」与「双生法术」运行期实现：回响牌每次打出后复制一张回手（可反复使用），双生法术施放后复制一张去掉双生关键词的复制回手，两者都带 `_tempCopy` 并在回合结束时清除（`endTurn` 冒泡 `fade` 事件）；单测验证 大铡蟹（回响）/ 孤注一掷（双生法术）复制生成与回合结束消失。已支持的其它关键词：圣盾/嘲讽/突袭/冲锋/风怒/超级风怒/吸血/剧毒/潜行/复生/扰魔/磁力/可交易/泰坦/休眠/过载/连击/流放/抉择/秘密/任务/地标/英雄牌/法术伤害 |
| 引擎规则审计 | `hs-full-data.js` 全量 8,443 张（含衍生物）：编译器已匹配 11,466 条款中 8,067 条（76.1% 条款覆盖）；`noFx` 1,341 张中 908 张带描述，其中约 465 张（随从 408 / 法术 43 / 武器 14）仍是长尾句式（如「使你的所有随从获得“亡语：…”」类光环、休眠 N 回合、英雄技能改写、残骸/祈求/灌注/兆示等新关键词），已记录在 `data/hearthstone/compile-stats.json` 的 `cardsNoFxList` 与 `topUnmatched`，后续版本按句式批量补齐；引擎已有 66 个 op 覆盖绝大多数对局行为 |
| AI 再训练 | `scripts/v63-hidden-train.mjs 8 56000 120 0.52`（`KAMIDAI_GEN_TAG=v64-train`）：**8 代 + 曲线精修累计 104,650 局 / 1,778,277 条局面样本**（职业牌组对局 54,268 局 → 943,325 样本，投喂 15 套职业选手牌表）；世代门禁：G1 71.7% / G2 56.3% / G3 54.2% 碾压上一代过关，G4 起进入平台期（49.2% / 49.2% / 50.0% / 50.0% / 50.0%，如实记录）；未知对手牌组（隐藏信息协议）评测：训练池 75.0%（90-30）· **未见牌组 80.8%（97-23）** · 纯随机合成牌组 71.7% · 对第 1 代同协议 56.7%（68-52）· 泛化差距 −5.8pp；`finalLogloss 0.4939`、搜索宽度 40 / 深度 2；权重写入 `src/v5/expert-weights.js`（`version: v6.4`）与 `training/expert-train.json` |
| 回归测试 | `v5-test` 112,091 / `v5-fulltest` 166 / `v61-test` 70 / `v63-hidden-test` 11 全部通过（新增回响/双生法术单测） |
| 其它 | 版本号 6.4.0（`package.json` / `src/v5/update.js`）；CDP 1440×900 与 390×844 双视口实测零报错 |

## v6.3 · 历史版本（隐藏信息协议 AI + 信念采样推演 + 152 万样本）

| 模块 | v6.3 实现 |
| --- | --- |
| 隐藏信息协议 | `src/v5/expert.js` 的 `stateFeatures`（16 维）只读「公开信息 + 己方信息」：对手手牌内容、对手牌库内容、对手手牌里的英雄牌、对手奥秘身份一律不可见；未知部分只用公开张数 + 对手职业牌池均值（`classPriorRating`，合法先验）估计。原 v6.1 的第 13~16 维直接读了对手手牌/牌库质量、对手可打出手牌数、对手英雄牌，属于偷看，已全部移除 |
| 信念采样推演 | 新增 `determinizeHidden(state, side, rng)`：推演前把「side 看不到的隐藏区域」替换为先验采样样本——对手手牌按职业牌池采样（幸运币保留，因是否持有是公开信息）、对手牌库按职业牌池采样、对手奥秘按职业奥秘池采样、对手英雄牌清空、己方牌序洗乱。`rolloutState` 每次推演都是一条独立的未知世界线；`expertChooseAction` 所有候选使用共同随机数（同一世界线下比较，降方差） |
| 自检 | `scripts/v63-hidden-test.mjs`（11 项）：构造「公开信息完全一致、对手隐藏信息完全不同」的两份状态，验证 16 维特征差异 = 0；验证 `determinizeHidden` 只改隐藏区域、保持公开张数；验证推演与专家决策耗时（`stateFeatures` 1.5µs/次、克隆+信念采样 27µs/次） |
| 隐藏信息协议训练 | `scripts/v63-hidden-train.mjs`：8 代 × 48,000 自对弈局（实际累计 89,700 局 / **1,524,672 条局面样本**，职业牌组 15 套权重 3.0）→ 由于第 13~16 维语义改变，不再继承旧权重，从默认权重起训；修复了旧训练器「候选宽度按代数排死，上一代补训涨宽后下一代追不上」的设计缺陷（候选从上一代实际宽度 +4 起步） |
| 未知对手卡组评测 | 牌组分池：72 套去重牌组中 60 套为训练池，**12 套留出牌组（哈希 1/5）+ 24 套随机合成牌组（按职业牌池 + 费用曲线采样，从未在训练中出现）= 36 套未见牌组**。`scripts/v63-select-final.mjs` 按未见牌组胜率从 8 代中选最终权重（选中第 5 代）；`scripts/v63-unknown-eval.mjs` 可复现评测（`training/unknown-deck-eval.json`） |
| 真实水平数据 | 360 局换边头对头：**未见牌组（未知对手卡组）对基础启发式 75.8%（273-87）**；留出天梯/职业牌组 75.6%、随机合成牌组 76.1%；训练池牌组 74.4% → 泛化差距 **−1.4 个百分点（无过拟合）**；`EXPERT_META.unknownOpponentEval` 同步写入界面提示 |
| 部署态 AI 修复 | `expertChooseAction` 旧版拿未校准的 `evalState2/9` 当「结束回合」基线，实测 48% 的回合明明能出牌却空过、对启发式仅 25%；v6.3 改为训练模型静态胜率 `staticWinProb`（逻辑回归校准）+ 信念采样推演按同一把尺子比较（结束回合也作为候选评估）→ 空过率 14%、未见牌组实测 **68.8%（16-7-1，24 局）**、每步平均 28ms；`estimateWinrate` 静态项同样换成 `staticWinProb` |
| 世代结果（如实记录） | G1 72.5% / G2 58.8% / G3 53.3% 均碾压上一代过关（独立核验 69.2% / 60.0% / 54.2%）；**G4 起（宽度 16→40）线性评估 + 连招搜索收敛**，门禁 48.3%~50.0%、核验 50.0%~50.8%，继续加世代只积累样本不再涨棋——最终强度以未见牌组真实胜率 75.8% 为准 |
| CI / 发布 | 工作流改为：push 构建使用仓库内 v6.3 权重（不再用旧 v6.1 训练器 2 代覆盖）；定时/手动触发时用 `v63-hidden-train.mjs 2 12000 100 0.52` 重训；新增 `v63-hidden-test.mjs` 步骤；版本 6.3.0 |

## v6.2 · 历史版本（炉石移动端界面 + 全高清卡面 + 官方关键词语义）

| 模块 | v6.2 实现 |
| --- | --- |
| 卡面清晰度 | 新增 `public/v5/cardart-hd/`：1,304 张标准卡 512x 整卡渲染 → 384px WebP（≈34KB/张），手牌、展示、图鉴全部走高清卡面，128px 旧图降为回退；原创卡改为按容器等比缩放绘制，不再出现版面塌陷与文字截断 |
| 对局 HUD | 重写 `v62-battle.css` 网格布局：英雄血量/护甲/武器/奥秘/水晶不再被遮挡，结束回合归位右下，对手手牌数并入英雄信息行，手牌扇形改为向上弧线不再被屏幕裁切 |
| 棋盘 | 重绘木石台面：木纹 + 石板圆角台面 + 自上而下的灯光与暗角，去掉旋转纹章干扰；回合横幅改为中线左端细条 |
| 关键词语义 | 按官方规则重写 `KW_DESC`：发现（三选一入手）、灌注（首次获得职业灌注技能，后续每次升级数值）、回溯（看到结果后可重来一次）、揭示（双方各揭示牌库随从比费用）、锻造/法力渴求/压轴/快枪/注能/微缩/发掘/游客/星舰/奇闻/法术迸发/过量治疗/延系/预备/黑暗之赐/休眠/泰坦，并新增文本关键词识别用于悬浮说明 |
| 卡牌动效 | 召唤弹入、死亡金环、奥秘触发提示、发现三选一结果条、法术爆发、出牌大图展示、伤害/治疗/护甲/增益/状态飘字 |
| 字体 | 全局字体栈换成 HarmonyOS Sans / MiSans / 思源黑体 / Noto Sans SC 优先，数字与标题使用独立数字字体 |
| 敌方 AI | `runEnemyTurn` 增加 try/catch 与 90 步保险丝，专家策略失败自动回退普通搜索，任何卡组都能正常出牌 |
| AI 训练 | 6 代 × 12,000 局自对弈（累计样本 100 万+），世代头对头门禁 + 独立种子核验，权重写入 `src/v5/expert-weights.js` |
| 其它 | 版本号 6.2.0；构建产物 CSS 247KB / JS 4.83MB；`v61-test` 68 / `v5-test` 112,091 全通过 |

## v6.1 · 本次更新（当前版本）

| 模块 | v6.1 实现 |
| --- | --- |
| 炉石官方卡组代码 | `src/v5/deckcode.js`：支持导入/解读/导出 `AAE...` deckstring，兼容 1 张 / 2 张卡表、英雄、格式与备牌段；构筑器可直接粘贴卡组代码导入，也可一键复制导出，未知卡会明确列出 |
| 职业选手数据投喂 | `scripts/fetch-pro-data.mjs` 自动抓取 BeerBrick 赛事战报中的职业选手牌表（2026 世锦赛 16 套真实 deckstring，去重后 15 套存入 `public/v5/hs/pro-decks.json`，网络不可用时回退仓库种子 `data/hearthstone/pro-decks-seed.json`） |
| 世代自训练 AI | `scripts/v61-expert-train.mjs` + `src/v5/expert-weights.js`：16 维局面特征，2 代自对弈累计 13,200 局、232,220 条样本（职业牌组权重提高）；第 1 代对基础启发式 61%（独立核验 69%），第 2 代（搜索宽度 14）对第 1 代（宽度 4）门禁 55%（独立核验 57%），逐代胜率门槛写入 meta；`engine.js` 改用快速深拷贝提速约 5 倍 |
| AI 深度分析 | `ai.js`：`analyzeDeck` 输出新增针对性调牌建议（环境热门可加入、低分可剔除、±1 费替换、更低均费替代卡组及 deckstring）；新增 `buildBestMetaDeck` 由 AI 按环境牌表、单卡评分与熟练度自动组成当前版本最强标准卡组 |
| 特殊卡牌构筑 | 支持 ETC / 下水道之王 3 张备牌、奇利亚斯 8 模块选 2 合成 28 种变体、碧阿崔克丝 40 张复制构筑、雷纳索尔 40 张、阿扎莉娜 / 巴库 / 吉恩 / 拉法姆等规则；死亡骑士符文改为按卡牌逐项取最大值，合计 ≤3 且每色 ≤3 |
| 挑战最强 AI | 对战页新增「挑战最强 AI」：可让 AI 用上面自动组出的版本最强标准卡组，或指定任意环境牌组；AI 使用专家策略搜索，胜利 +25 金币 / 失败 +10 金币 |
| 标准环境与图鉴 | 卡牌预览默认只显示标准环境可用卡（`STANDARD_SETS` 8 个系列），按大版本分类浏览；`public/v5/hs/catalog.json` 收录 7,432 张卡牌数据 |
| 悬浮 / 长按卡面 | 悬浮或长按卡牌、关键词、遗物时显示完整卡面与完整效果文本 |
| 回归与测试 | `scripts/v61-test.mjs` 68 passed / 0 failed；`scripts/v5-test.mjs` 112,091 passed / 0 failed；Vite 生产构建通过；CI 增加职业牌表抓取、世代训练与 v6.1 测试并自动发布新 Release |

## v6.0 · 全卡真实卡面 + 30 张牌组规则 + 专家 AI（历史版本）

- 运行地址（当前会话）：<http://127.0.0.1:5178>
- GitHub 仓库：<https://github.com/Lucy2025-creator/kamidai>（Releases 页 <https://github.com/Lucy2025-creator/kamidai/releases>）
- 发布产物：`release/KAMIDAI-v6.0-android.apk`（61.38 MB，versionCode 12 / 6.0-native，**原生 Canvas UI + Rhino 引擎，不使用 WebView**）与 `release/KAMIDAI-v6.0-web.zip`（59.17 MB），详见 release/README.md

## v6.0 · 重制（当前版本）

| 模块 | v6.0 实现 |
| --- | --- |
| 原生 Android 应用 | `android/src/com/kamidai/game/MainActivity.java` 全部重写为纯 Java `View`/`Canvas` 客户端：首页选将（16 职业头像 + 故事 + 英雄技能）、对局棋盘、手牌、拖拽出牌/拖拽攻击/指向目标、长按卡牌或单位查看详情、牌组一览（战斗中乱序）、AI 胜率条 + 推荐出牌 + 「AI 代打」、敌方 AI 回合逐步演出、结算与再战。对局引擎/专家 AI/卡牌数据通过 **Rhino 1.9.3**（`android/libs/rhino-d8.jar`，已剔除会让 d8 崩溃的 `MethodParameters` 属性）运行 `android/assets/kmr-bundle-es5.js`（`src/v5/native-entry.js` 桥接，`scripts/build-native-bundle.mjs` 打包）。`AndroidManifest`：versionCode 12 / versionName 6.0-native / minSdk 26 / 竖屏；APK 仅含 1 个 `classes.dex`（含 Rhino + 原生 UI），assets 内嵌全部卡面与引擎包 |
| 全卡真实卡面 | `public/v5/cardart/*.webp` 共 **8,346 张**（128×194，实测 8,443 个映射的 98.85%；余下 94 个为服务端 404 的无渲染衍生物/酒馆卡，3 个酒馆卡超时）。Web 端 `CardFace` 与原生端 `faceBmp()` 均直接加载本地卡面，加载不到时才回退绘制 |
| 30 张牌组规则 | `DECK_BASE_SIZE=30`；特殊牌改写规则：雷纳索尔（40 张/40 血）、阿扎莉娜（20 张/40 血/开局复制敌方 20 张）、巴库（仅奇数费→强化英雄技能）、吉恩（仅偶数费→英雄技能 1 费）、拉法姆（40 张规则）；`validateDeck` 校验张数/重复/传说唯一，16 套起始牌组均为 30 张 |
| 专家 AI | `src/v5/expert.js` + 训练权重 `src/v5/expert-weights.js`（`scripts/v6-expert-train.mjs`：790 局自对弈 + 16 起始牌组 + 41 环境牌组，14,110 样本，12 维逻辑回归，logloss 0.6931→0.5075）。对局内提供实时胜率、推荐出牌、AI 代打；环境牌组循环赛排名见 `.tmp/v6-tier.json`。评测口径：**专家 AI 驾驶 T2 牌组 vs 旧 baseline AI 驾驶 T0 牌组：72 局 71 胜 1 负，98.6%**（非同一 AI 强度下的对局，详见 `scripts/v6-tier-eval.mjs`） |
| 引擎修复 | `makeCardInstance` 对 `dyn_*` 动态衍生物做白板兜底；`shuffleEnemyDeck` 对未知卡从单位字段合成入牌库；`ai.js cardRating` / `expert.js handQuality` NaN 兜底 |
| 界面与棋盘 | `src/v5/v6-redesign.css`：真实卡面 3D 倾斜/扫光、木质金边棋盘外框、四角包金、纹章、中线饰件、粒子漂浮、受击/可攻击/目标脉冲、水晶宝石质感、AI 面板与移动端媒体查询；棋盘主题扩至 7 种（4 张实景 + 3 种程序化：冰冠冰川/翡翠梦域/黑石熔炉） |
| 卡牌效果编译 | 编译器当前统计：11,466 个子句匹配 8,067，语义近似兜底 1,231 张（其中 124 张无法用现有引擎表达，已明确标记 `unimpl` 而非伪造效果），其余零效果卡 114 张；`scripts/v5-fulltest.mjs` 全卡池逐张打出 165 项通过、0 报错 |
| 回归与构建 | `node scripts/v5-test.mjs`：**111,499 passed, 0 failed**；`node scripts/v5-fulltest.mjs`：**165 passed, 0 failed**；`npx vite build` 成功；Web zip（8,501 文件）与原生 APK 构建、v2/v3 签名校验通过；CI `scripts/build-android-ci.sh` 已同步为原生构建（Rhino + 原生 bundle） |

## v5.5 · GitHub 自动发布 + 应用内自动更新下载（历史版本）

| 模块 | v5.5 实现 |
| --- | --- |
| 应用内更新检查 | 新增 `src/v5/update.js`：启动后自动 GET `api.github.com/repos/Lucy2025-creator/kamidai/releases/latest`，按 Release 发布时间与构建期注入的 `__BUILD_TS__`（以及主版本号）判断是否有新版本；解析 APK / Web zip 资产。`vite.config.ts` 构建期注入 `__APP_VERSION__` 与 `__BUILD_TS__` |
| 主页更新提示 | `V5Home.tsx` 页脚新增「↻ 检查更新」按钮（检查中 / 已是最新 / 失败重试）；发现新版本时在底部导航上方弹出金色更新胶囊「发现新版本 vX / APK 大小 · 点击下载并安装」（网页端则显示「点击前往 Release 页面下载」），可关闭；每次进入主页自动检查一次 |
| Android 原生下载安装 | `MainActivity.java` 新增 `UpdateBridge`（`window.KamidaiApp.downloadUpdate(url, tag)`）：用系统 `DownloadManager` 下载 APK 到应用外部下载目录，监听 `ACTION_DOWNLOAD_COMPLETE`，完成后通过 `DownloadManager` 的 content URI 拉起系统安装器（授予读权限）；Android 8+ 若无「安装未知应用」权限则跳转系统设置页，返回应用后自动继续安装。Manifest 新增 `REQUEST_INSTALL_PACKAGES`，`versionCode 10 / versionName 5.5-mobile` |
| 每次自动更新都发布 Release | 重写 `.github/workflows/hs-ladder-auto.yml`：每日 20:00 UTC（北京 04:00）+ 推送 main + 手动触发；npm ci → 爬取 Data Reaper → 重算 AI 熟练度 → `v5-test.mjs` 回归 → vite build → `KAMIDAI-web.zip` → 新增 `scripts/build-android-ci.sh`（Linux Android SDK 34 构建并签名 `KAMIDAI-android.apk`，与本地同一签名密钥 `android/kamidai-release.keystore`，可覆盖安装）→ 提交刷新后的天梯数据 → 用 `gh release create` 创建新 Release（tag `v5.5.0-build.<run>`，含 `KAMIDAI-android.apk` + `KAMIDAI-web.zip`，设为 latest） |
| 本地全自动流水线 | `scripts/v5-auto-update.ps1` 升级为 6 步：爬取 → 训练 → 网页 zip → APK → git 推送天梯数据 → 调用新增 `scripts/v5-publish-release.ps1` 发布 Release（从 git credential 取凭据，REST 创建 Release 并上传两个资产，支持 `-DryRun`）；本地/云端任一侧更新都会新增 Release，另一端构建后因发布时间晚于自身构建时间也会提示更新 |
| 版本与构建 | `package.json` 5.5.0；`index.html` 描述、`public/sw.js` 缓存 `kamidai-web-v55-mobile-1`；`scripts/build-web.ps1` / `build-android.ps1` 默认输出 `KAMIDAI-v5.5-web.zip` / `KAMIDAI-v5.5-android.apk`；新增 `package-lock.json`（CI `npm ci` 使用官方 npm registry）；`.gitignore` 排除 `.android-build/`、`release/`、`dist/`、`node_modules/`、`.edge-*/`、`training/data/` 等 |
| 回归与打包 | `node scripts/v5-test.mjs`：**16,481 passed, 0 failed**；APK（`versionCode 10` / `versionName 5.5-mobile`，v2+v3 签名校验通过，165 个 Web 资产内嵌）与 Web zip（165 文件）重新构建 |

## v5.4 · 全量炉石传说移动端 UI 重设计 + 远征模式 + 移动端深度适配（历史版本）

| 模块 | v5.4 实现 |
| --- | --- |
| 炉石风通用外框 | 新增 `src/v5/ui/HsChrome.tsx` 与 `src/v5/v5-hs.css`（约 1200 行，最后加载覆盖旧样式）：深木纹 + 金边顶部栏 `HsTopBar`（段位徽章 / 玩家名 / 金币·奥术之尘·卡包资源胶囊 / 返回圆钮 / 标题副标）、底部五项导航 `HsBottomNav`（主页·对战·远征·收藏·开包，SVG 图标 + 金色激活辉光 + 未读角标） |
| 大厅主页 | `V5Home.tsx` 全量重写为 `.hs-screen.hs-home`：棋盘背景视差 + 徽标标题、主视觉立绘牌匾（有存档时展示远征主将/幕/层/生命）、三枚大按钮（金色「对战模式」、紫色「新的远征」、绿色「继续远征」）、「更多模式」横向卷轴 6 块牌匾（标准狂野 / 竞技场 / 酒馆乱斗 / 收藏与开包 / 牌组构筑 / 实时天梯） |
| 主将选择（远征） | 16 主将头像轮盘（原创主将 / 炉石英雄分隔，方向键/Esc 支持）、视差大立绘 + 角色故事 + 名牌、职业牌匾（定位·被动·状态标签）、英雄技能与起始遗物双小卡、起始固定牌组横滑预览、底部大金按钮「以「X」启程」 |
| 模式中心 | 外壳改为 `hs-modes`：顶部栏 + 金色缎带页签（6 个，横向滑动）+ 木框滚动面板 + 底部导航；对战/乱斗/竞技场英雄选择在手机上改为横向滑卡，收藏网格 3 列、构筑牌组器单列化、开包展示自适应 |
| 对局 HUD（炉石移动端布局） | 顶栏（幕/场景/层数/棋盘 + 牌组·认输胶囊）、对手牌库（左上）、战报按钮（左缘）、对手手牌顶部探出、英雄区带扩大的随从通道与中线横幅、左下药水栏 + 法力水晶托盘（含过载标签）、右下牌库堆、右缘椭圆「结束回合」按钮（可行动时绿色脉冲）、手牌椭圆托盘；删除旧己方侧栏信息 |
| 移动端深度适配 | 三档断点：桌面、**横屏手机（高 ≤560px 或 ≤400px 超矮屏）**、**竖屏手机（宽 ≤760px / ≤640px / ≤360px 超窄屏）**；`viewport-fit=cover` 全 Safe Area 变量（`--hs-st/sb/sl/sr`）用于顶栏/底栏/HUD/浮层；全部按钮 ≥42px 触控目标、`touch-action: manipulation`、透明点击高亮；Android 改为 `fullSensor` 横竖屏自由旋转；`sw.js` 缓存版本升至 `kamidai-web-v54-mobile-1` |
| 远征地图与浮层 | 运行条改为炉石木条（遗物横滑、自动换行、安全区）、地图画布木/金双框 + 羊皮纸做旧、节点连线加粗加深；奖励/营火/事件/商店/结算/牌组模态/开包浮层统一为木框 + 羊皮纸 + 金色按钮风格；竖屏地图可双指横纵平移（画布 `min-width: 560px`） |
| 回归与实测 | `node scripts/v5-test.mjs`：**16,481 passed, 0 failed**；CDP 实测 1680×960 / 1440×900 / 390×844 / 844×390 四档视口的首页、选将、地图、对局、拖拽出牌（触屏指针事件）、战报、牌组模态、放弃确认、模式中心 6 个页签、开包、竞技场/乱斗/天梯面板，console 0 error |

## v5.3 · 实时天梯牌表自动更新 + 炉石 11 位英雄（历史版本）

| 模块 | v5.3 实现 |
| --- | --- |
| 实时天梯牌表 | `scripts/v5-hs-ladder.mjs` 自动抓取 **Vicious Syndicate Data Reaper** 最新标准/狂野周报的每套牌组页并解析真实卡表与 deckstring：当前标准 #364（21 套）+ 狂野 #34（21 套）= **42 套真实天梯牌组**、**575 张引擎译制卡**（260 张带效果 / 117 张带关键词）；共享译制模块 `scripts/hs-translate.mjs`（英雄牌/地标近似法术、随从按 `2×费用+1` 收敛、武器攻击保底 1） |
| 全自动更新 | 本地 `scripts/v5-auto-update.ps1`（爬取 → 训练 → 构建，日志 `data/hearthstone/auto-update.log`）已注册 Windows 计划任务 `KAMIDAI-HSLadder-AutoUpdate` 每日 04:30；云端 `.github/workflows/hs-ladder-auto.yml` 每日 20:00 UTC 自动爬取/训练/测试/构建并提交新牌表；游戏内「炉石实时天梯」面板展示周报编号、外链、更新时间与「↻ 检查最新牌表」手动刷新 |
| 炉石 11 位英雄 | 加尔鲁什（战士）、乌瑟尔（圣骑士）、安度因（牧师）、巫妖王（死亡骑士）、古尔丹（术士）、伊利丹（恶魔猎手）、吉安娜（法师）、萨尔（萨满）、瓦莉拉（潜行者）、雷克萨（猎人）、玛法里奥（德鲁伊）作为可玩主将：炉石原版英雄技能（全副武装/援军/次级治疗术/食尸鬼冲锋/生命分流/恶魔之爪/火焰冲击/图腾召唤/匕首精通/稳固射击/变形）、杀戮尖塔式职业被动、角色故事与难度、专属初始遗物（11 件新遗物 SVG）、取自该职业实时天梯牌表的 18 张起始牌组；新增 11 张英雄肖像 + 33 张职业卡面底图（HearthstoneJSON 原画） |
| 引擎扩展 | `heroAtk`（恶魔之爪/变形的英雄攻击力：可攻击英雄与随从，攻击后消耗、回合开始重置）、`diesAtEnd`（食尸鬼回合结束死亡）、token `token_recruit`/`token_ghoul`/`token_totem`；`CLASSES` 扩展为 16 个可玩主将（5 原创 + 11 炉石），卡池按炉石职业牌 + 炉石中立牌划分；炉石译制卡不进入原版卡包池；旧存档自动补 11 套炉石初始牌组 |
| 选将与界面 | 选将分「原创主将 / 炉石英雄」两组、16 个头像可滚动；移动端详情重排为顶部横幅立绘 + 角色故事 + 可滚动信息区；首页新增「炉石实时天梯」模式入口；实时天梯面板展示 7 项统计、42 套牌组（中英文名、职业、排名、均费、熟练度、牌表/周报外链） |
| AI 熟练度重算 | `scripts/v5-hs-train.mjs --gens 0 --games 48` 基于 42 套天梯牌组 + 16 起始牌组重算：同格式胜率 60.7% / 镜像旧版 66.7% / 对随机 72.6%，平均熟练度 68/100（标准 73 / 狂野 63）；旧 `scripts/v5-hs-import.mjs` 改为薄封装调用实时爬虫 |
| 回归与打包 | `node scripts/v5-test.mjs`：**16,481 passed, 0 failed**（含 11 英雄、起始 18 张、11 初始遗物、天梯数据来源/映射/卡牌注册、heroAtk、食尸鬼、叠甲、稳固射击）；CDP 实测桌面/竖屏手机选将、炉石英雄进入战斗、实时天梯面板与刷新；APK + 网页包均重新构建（`release/KAMIDAI-v5.3-*`） |

## v5.2 · 移动端 HUD / 平衡校准 / 炉石全卡环境 / 性能（历史版本）

| 模块 | v5.2 实现 |
| --- | --- |
| 移动端炉石式 HUD | 新增 `src/v5/v5-mobile.css`：横屏手机（≤560px 高）与竖屏手机分别重排整套对局 HUD——敌方英雄顶部居中、两条随从通道、中线横幅、己方英雄左下/底部居中、手牌扇形贴底、结束回合右下、法力/牌库胶囊、药水栏；标题页/模式中心/构筑/收藏/地图/模态框/提示层全部响应式防遮挡 |
| 触控拖拽重写 | `V5Battle.tsx` 新拖拽内核：Pointer Events + 指针捕获 + rAF DOM 移动幽灵（不触发 React 重渲染）、触屏 7px/鼠标 8px 启动阈值、触屏 88px 目标吸附、随从宽松落点与插入位置、拖回手牌取消、幽灵/箭头实时跟手；长按查看描述松手不再误触选中（`Tips.tsx` 捕获阶段吞掉后续 click） |
| 卡牌平衡校准 | 新增 `scripts/v5-balance.mjs`（炉石白板 `2×费用+1` 基准 + 关键词/效果估值）；`BALANCE_PATCH` 校准约 70 张卡的费用/身材/效果，平均偏差 0.78 → 0.37 费，超模 72 → 16 张（全部仅 -1.0 费）；`KAMIDAI` 内核回归 7930/7930 通过 |
| 炉石全卡与环境数据 | 从 HearthSim / HearthstoneJSON 导入全部 **8342 张可收集卡**（7432 随从/法术/武器，`data/hearthstone/cards.collectible.zhCN.json`）；`scripts/v5-hs-import.mjs` 自动构筑 5 期 × 11 职业共 **55 套标准/狂野环境卡组**（44 标准 + 11 狂野），近似译制 300 张进引擎并做身材平衡收敛（`public/v5/hs/env.json`、`catalog.json` 1671KB） |
| AI 自对抗训练与熟练度 | `scripts/v5-hs-train.mjs` 以 55 套环境卡组 + 5 起始牌组对称自对弈训练并评估全卡组熟练度（同格式 60.9% / 镜像旧版 54.5% / 对随机 90.9%，平均 71/100，Top 卡组 100）；`analyzeDeck` 支持任意数量自定义牌组对阵炉石环境（不足 30 张按比例补足），模式中心新增「炉石数据」页签（统计/环境卡组与熟练度/全卡图鉴/训练说明）与 AI 分析环境对局盒 |
| 性能优化 | 拖拽仅按落点变化重渲染 + rAF 幽灵；视差 `onArenaMove` 改 rAF 节流并在拖拽/触屏时停算；卡牌/图鉴图片 `loading=lazy decoding=async`；收藏/构筑/炉石列表 `content-visibility:auto`；移动端关闭模态 `backdrop-filter`、缩小光晕模糊、粒子 `prefers-reduced-motion` 停动画 |
| 回归与可解率 | `node scripts/v5-test.mjs`：**7930 passed, 0 failed**；`node scripts/v5-solvability.mjs 32 all 0`：**159/160 = 99.4%**（>99%）；CDP 实测桌面鼠标拖拽出牌、移动端横/竖屏触控出牌、武器拖拽攻击（敌方英雄 10→9）、长按提示不误选、炉石数据面板与分析 |

## v5.1 · 黑曜重制（历史版本）

以 **炉石传说**（对局、职业、关键词、开包经济）与 **杀戮尖塔**（爬塔路线、遗物、事件、英雄状态）为唯二参照的完整重制：

| 模块 | v5.1 实现 |
| --- | --- |
| 五职业重制 | 绯月武士 / 白狐巫女 / 鬼王 / 阴阳师 / 疾风忍者，各有炉石式英雄技能、职业被动（= 杀戮尖塔初始状态：力量 / 再生 / 仪式 / 敏捷+多层护甲 / 力量+多层护甲）、独立机制与角色故事；专属 18 张起始牌组由 AI 模拟校准 |
| 关键词与状态 | 沿用炉石 15 个关键词：嘲讽、冲锋、突袭、风怒、圣盾、吸血、剧毒、潜行、法术伤害、复生、战吼、亡语、冻结、连击、过载；英雄/随从共用 10 种杀戮尖塔式状态：力量、敏捷、虚弱、易伤、脆弱、中毒、再生、荆棘、仪式、多层护甲 |
| 卡池与卡面 | 244 张卡（含升级/变体共 479 个版本）；全部重写效果描述、费用宝石（带「费」字）、关键词富文本与立绘（14 套「职业×类型」插画 + 5 主将立绘，`public/v5/`）；卡牌之间强调联动（连击、过载、战吼/亡语/法术伤害、状态施加与消耗） |
| 对局交互（炉石式） | 拖拽手牌到场上召唤、拖拽随从/武器/英雄头像攻击、拖拽英雄技能与药水到目标；同时保留点击操作。全界面悬浮/触摸长按查看技能、效果、卡牌、遗物、状态说明；随时查看牌组（战斗中乱序，可切换分组） |
| 棋盘与动效 | 4 套随机棋盘（樱落道场 / 幽狐竹林 / 熔岩鬼砦 / 星象天守），背景随鼠标/触摸视差移动并有缓慢呼吸缩放、16 个氛围粒子（花瓣/萤火/余烬/星屑）、手牌入场动画、受击高亮与拖拽幽灵/箭头 |
| 全部模式 | 休闲对战、排位天梯（Elo）、竞技场征召、每周规则乱斗、收藏与开包（金币/卡包券，保底与分解）、构筑牌组器 + AI 实时分析（任意张数自定义卡组的胜率/Combo/平均费用/协同评分） |
| 自训练 AI | `src/v5/ai.js` 启发式 + 束搜索；`scripts/v5-train.mjs` 以自对弈爬山训练权重（写入 `src/v5/ai-weights.js`，独立验证 48 局 58.3% vs 初始权重）；`buildAdaptiveDeck` 按玩家牌组强度生成「稍弱且每场不同」的敌人构筑 |
| 爬塔路线（杀戮尖塔式） | 分支地图（战斗 / 精英 / 事件 / 商店 / 营火 / 锻造 / 宝箱 / Boss），16 个事件、25 件遗物（每件独立 SVG 美术）、4 种药水、金币货币、营火回复 35% 或升级、锻造遗物、商店买牌/遗物/药水/删牌 |
| 可解率校准 | `scripts/v5-solvability.mjs` 智能爬塔 solver + 起始牌组/敌人强度自校准；两批各 160 局（32 局/职业 × 2 个种子段）**320/320 = 100%** 通关，种子制可解率 >99% |
| 回归测试 | `node scripts/v5-test.mjs`：**7753 passed, 0 failed**（含 AI 自对弈、900 张地图、14 局自动远征）；AI vs random 40/40 |

## v5.0 · Redesign（历史版本）

| 模块 | v5 实现 |
| --- | --- |
| 彻底移除 WebGL | 整套界面改为 DOM / CSS / SVG，不再使用 Three.js 与 3D 棋子；应用内浏览器 WebGL 崩溃（Error creating WebGL context）不再复现 |
| 路线（杀戮尖塔） | 分支节点地图（战斗 / 精英 / 营火 / 商店 / 事件 / 宝箱 / Boss），逐层向上推进，可走分支、可回看已走路线；营火（回复 / 升级）、商店（买牌 / 删牌 / 药水）、事件、宝箱作为浮层结算 |
| 对局（炉石传说） | 法力水晶逐回合增长、手牌扇形可拖放、随从椭圆头像（攻/血宝珠、嘲讽、圣盾、冻结、剧毒、突袭/冲锋）、武器槽、英雄技能徽章、回合中线横幅、敌方自动回合、胜利横幅与奖励选牌 |
| 美术全部重制 | 14 张职业×类型卡面插画（blade / shrine / oni / onmyo / shinobi / neutral × minion / spell，另有 weapon）+ 对局道场背景，由 seedream 5.5 生成后压缩到 `public/v5/`；卡面按 seed 做裁切/翻转/色相变化 + 纹章水印；5 张主将立绘 `hero_*.jpg` |
| 五主将 | 绯月武士（叠甲/武器/风怒/冲锋）、白狐巫女（圣盾/亡语/回复）、鬼王（生命分流/吸血/战吼）、阴阳师（冻结/直伤/过牌）、疾风忍者（潜行/突袭/剧毒/匕首） |
| 双端产物 | `KAMIDAI-v5.0-android.apk`（versionCode 5 / versionName 5.0-mobile）与 `KAMIDAI-v5.0-web.zip`；构建脚本默认输出名已同步 |

> 以下 v4 及更早章节为历史记录：三排自走棋、3D 战场、293 张旧卡池等已被 v5 取代，仅保留说明演进过程。

![v4 首页：金色主视觉与精简导航](screenshots/r4-01-home.jpg)
![v4 三排站位战斗](screenshots/r4-04-battle.jpg)
![v4 战斗手牌扇形展开：每张牌的名称与描述均可读](screenshots/r4-06-battle-hand.jpg)
![v4 图鉴：按英雄与稀有度区分](screenshots/r4-09-codex.jpg)
![v4 卡牌详情](screenshots/r4-10-card-detail.jpg)
![v4 卡包开包结果](screenshots/r4-11-pack-open.jpg)
![v4 竞技场征召](screenshots/r4-12-arena-draft.jpg)
![v4 复盘：胜率走势曲线与回合切换](screenshots/r4-15-replay.jpg)
![v4 AI 实验室：KamiNet v4 基准](screenshots/r4-17-ailab.jpg)
![v4 移动端横屏 844×390 战斗](screenshots/r4-m2-battle.jpg)
![v4 移动端竖屏首页](screenshots/r4-m1-home.jpg)

**KAMIDAI** 是一款完全可离线运行的 3D 卡牌肉鸽自走棋：5 位角色、293 张卡牌、三排（2 / 1 / 2）站位、3 章 24 层远征、天梯段位、自定义牌组、竞技场征召、逐回合复盘与胜率走势、AI 代打、低肝度卡包祈愿、成就与图鉴收藏，以及一颗由自对弈训练出来的专用对弈大脑 **KamiNet v4**。

**v4（Redesign）** 把卡池从 801 张减量重做为 293 张、棋盘从前后排扩展为三排 2/1/2、KamiNet 在三排与战术指令下重新训练，并用新的设计层统一全部界面（深藏青底 + 金色强调、圆角面板、程序化矢量卡面）；本轮（v4.0）又集中修复了手牌重叠、排标签错位、血条与多处面板溢出、复盘横轴标签裁切等视觉缺陷，并更新了过时文案，重新打包了双端产物。

- 运行地址（当前会话）：<http://127.0.0.1:5178>
- 发布产物：[release/KAMIDAI-v4.0-android.apk](release/KAMIDAI-v4.0-android.apk)（15.71 MB）与 [release/KAMIDAI-v4.0-web.zip](release/KAMIDAI-v4.0-web.zip)（15.54 MB），说明见 [release/README.md](release/README.md)；网页目录版在 [release/web/](release/web/)
- 3D 战场棋子仍使用 **CC0 的 KayKit Adventurers 骨骼动画角色包**改造（调色、隐藏西式道具、加日式配件、卡通描边、裁成 21 段动作）；5 张主将 2D 二次元立绘保留在 `public/art/`；卡面改由 `src/ui/CardArt.tsx` 的**程序化矢量插画引擎**按角色/流派/稀有度/费用实时绘制（不再依赖生成图片）；音乐与 31 个音效来自 CC0 / CC BY 4.0 素材库，保存在 `public/audio/`。完全离线可用（音频带 WebAudio 回退）。
- 数据与技术栈：React 19 + TypeScript + Three.js 0.178 + Vite 7；战斗引擎、AI、训练脚本为纯 JavaScript/Python（PyTorch CPU）。设计层集中在 `src/refresh.css`。

---

## v4 · Redesign（历史版本）

| 模块 | v4 实现 |
| --- | --- |
| 卡池减量重做 | 801 → **293 张**（270 张可收集 + 23 张衍生物/特殊牌；五英雄各 42、中立 48），卡池版本 `v3.5`；去除关键词堆砌、重设费用与流派联动，旧存档卡 id 通过 `CARD_REPLACEMENTS` 自动映射 |
| 三排站位 | 棋盘为前排 2 / 中排 1 / 后排 2 共 5 个站位；近战逐排推进、远程优先后排；单位名称牌、射程与目标高亮、AI 特征与选角规则文案全部同步 |
| 战术指令与 AI v4 | 集火 / 强攻 / 固守 / 换位纳入 KamiNet 策略头动作空间（144 维），AI 对手也会下达指令；用自对弈 606,477 样本重新训练（CPU，26 epoch），验证集策略准确率 **58.87%**、价值准确率 **82.36%**、Brier 0.1228；`training/artifacts/eval_v4.json`（100 场/配对）中神域档对贪心浪人 85.9%、对军师搜索 54%、对 KamiNet·深谋 58%、对手算宗师 49% |
| 卡面重制 | `src/ui/CardArt.tsx` 程序化矢量插画引擎替代生成式卡面：按角色配色、流派符号、稀有度边框、费用宝石组合绘制，统一画风且不增加包体体积 |
| 设计系统（`src/refresh.css`） | 深藏青底 `#0d1017`、面板 `#141923`/`#1a202c`、金色强调 `--gold #ecc688`、Microsoft YaHei、14–16px 圆角；统一顶栏、页面标题、卡片、按钮、弹窗、页签与进度条；首页/选角/地图/战斗/卡包/图鉴/成就/AI 实验室/复盘/天梯/牌组编辑器/竞技场/设置全部换肤 |
| v4.0 收尾修复 | ① 战斗手牌扇形展开按手牌区实际宽度计算间距（桌面 `clamp(84…198)`），4–10 张手牌不再互相遮挡名称与描述；② 三排行标签统一贴左侧独立槽位，中排标签不再压住上一排棋子；③ 单位名称牌血条从 6px 修正为 12px，攻血文字可读；④ 竞技场右侧「当前牌组」摘要允许换行不再溢出；⑤ 卡包保底/概率面板换新设计并去掉楷体；⑥ 复盘胜率曲线横轴标签防重叠且首尾自动对齐；⑦ AI 参谋紧凑模式行高修正，胜率影响文字不再被裁；⑧ 首页/选角/PWA 描述中的「前后排」「801 张」改为「三排站位」「293 张」 |
| 双端产物 | `KAMIDAI-v4.0-android.apk`（versionCode 4 / versionName 4.0-mobile）与 `KAMIDAI-v4.0-web.zip`（见 release/README.md）；构建脚本默认输出名与清单版本号同步 |

> 以下 v2 / v3 章节为历史记录：其中的 801 / 764 张卡池、前后排站位、KamiNet v3 等数字与描述已被 v4 取代，仅保留来说明演进过程。

---

## v2 · 日系二次元美少女重制

| 用户要求 | v2 实现 |
| --- | --- |
| 美术尽量采用免费可用网络素材，尤其卡面 | 5 张主将 2D 立绘 + 19 套流派卡面（15 个角色流派 + 4 个中立流派；覆盖全部 764 张角色/中立可收集卡，14 张诅咒保留程序化暗色插画）本地化到 `public/art/`；生成脚本 `scripts/fetch-anime-art.mjs` 使用免费 Pollinations/FLUX 接口（限额 1 张/45 秒），结果可复现；卡面按卡牌种子做裁切/缩放/轻微色相变化，减少同一流派卡面重复感并配金/紫/彩箔动画 |
| 风格改成日系二次元美少女，重设角色；主将可用纯 2D，3D 棋子要有特色 | 主将改为 2D 二次元立绘：首页大图、选角大卡、英雄选项卡、战斗 HUD 头像、VS 对决入场（左我右敌）；卡面改为 2D 二次元素材；3D 棋子保留 KayKit 骨骼模型与 21 段动作、A/B 日式配色与配件/缩放/光晕，并在战场上配独立名称牌、攻击/生命球、关键词与近战/远程徽记。**3D 棋子本身仍是 KayKit 改造模型（Q 版），尚未替换为二头身二次元 3D 模型**——这是目前最明显的未完成项，见文末限制 |
| 重新设计关卡、爬塔与自走棋机制 | 1.5 的前后排/1 能量起步/路线校验/章节庇护基础上，v2 加入「战术指令」：轮到你时点击己方单位，可下达 集火 / 强攻 / 固守 / 换位（每单位每回合 1 次）；攻击结算、AI 与路线模拟仍使用同一真实规则 |
| 卡牌爽感不足、数据标识度不足 | 卡面换成二次元插画 + 稀有度箔光、传说呼吸光、升级牌金光标题；手牌悬停升起/选中放大、VS 入场、回合横幅、伤害飘字/3D 攻击动作保留；v3 起牌组查看器/编辑器改为卡面网格；卡面与详情保留类型、近战远程、流派、稀有度、攻/血、目标提示、关键词与完整描述 |
| 自走棋机制更加多样，能操纵不同棋子行为 | 每单位每回合一次战术指令：集火（指定优先目标）、强攻（仅近战，攻击 +2）、固守（+2 护盾且本回合不出击）、换位（移动到空位或与友军互换，交换双方消耗指令）；指令在回合结束清除。AI 对手不使用指令（玩家侧福利，见限制） |
| 自训练专用机器人：每一步复盘、实时胜率分析与直接对战 | 战斗左下角「KamiNet 胜率」实时显示（双方视角价值头归一化，右上角「率」开关）；战斗结束仍记录完整逐回合快照，并在 `analysis.js` 新 schema 中保存每个动作后的胜率和棋盘；复盘页新增全对局胜率曲线、回合/动作点击跳转、上一步/下一步、动作级棋盘快照；AI 实验室新增「直接挑战 KamiNet·神域 Lv.5」（休闲模式，不计 MMR、不影响天梯） |
| 中途事件多种游戏类型，含轮盘赌，融合卡牌元素 | 新增 3 个带真实运营效果的小游戏事件，随机进入（共 9 类事件）：**命运轮盘**（8 格幸运转盘，转动消耗灵玉/生命，结果会加/升级/移除牌组卡牌、灵玉、生命、诅咒）；**三牌寻忆**（记牌→翻面洗牌→猜牌，猜中永久升级牌组中的目标牌实例）；**神社神签**（供奉提升签运，吉凶影响升级/加牌/诅咒/灵玉/生命，可花灵玉或生命改运）。全部用实际 `run.deck` 实例、真实诅咒 ID 与节点推进闭环 |
| 整个作战 UI 重绘得更帅气自然 | 暗色二次元玻璃/金边风格：首页改为 2D 立绘展示，英雄头图/选角/战斗 HUD 统一为二次元立绘；VS 入场动画、前后排 3D 战场、三维棋子光环、战术指令面板、卡牌箔光、开局换牌、结算按钮；修复字体为 Microsoft YaHei |
| 音乐和音效使用免费精美素材 | 3 首 CC0 / CC BY 4.0 配乐（非战斗：Hot Springs Town；战斗：EpicBattle_J；Boss：Kengeki）+ 31 个 CC0 音效（Kenney / OGA 各包），Ogg 本地化到 `public/audio/`，约 10 MB；按场景自动切换，音量跟随设置，支持暂停/淡入淡出；缺失或解码失败时自动回退到原 WebAudio 合成音。完整署名见 `public/audio/CREDITS.md` |

> 素材与许可说明：`public/art/` 插画由免费公共生成服务 Pollinations（FLUX）在 2026-12-15 生成后本地保存，脚本与提示词见 `scripts/fetch-anime-art.mjs`；由于生成服务免费额度为 1 张/45 秒，全部 24 张分批完成。若将本作用于商业发行，请自行复核生成服务条款，必要时替换为有明确授权的插画。`public/audio/` 全部有逐文件来源/作者/许可记录（CC0 或 CC BY 4.0）；其中 PeriTune 的两首战争曲要求保留署名。

![三牌寻忆：记牌 → 翻面洗牌 → 猜中即永久升级牌组中的那张牌](screenshots/28-event-guess.jpg)
![神社神签：免费求签 / 供奉提升签运 / 花灵玉或生命改运](screenshots/29-event-omikuji.jpg)

---

## v3 · 重制进行中（第一轮已落地）

> 这轮按最新清单先交付了卡池分析基础设施、卡面形态的牌组/图鉴、竞技场模式、AI 代打逐步高亮与 3D 状态外观；地图种子化、卡池减量重做、AI 使用棋子行为与重新训练、拖拽批量操作等是接下来的阶段，状态在表里逐项标注。

| 最新要求 | 当前状态 |
| --- | --- |
| UI 互相遮挡；查看卡组始终以卡牌形态 | ✅ 牌组查看器/编辑器改为真实卡面网格，卡组/卡池独立滚动；奖励弹窗的稀有度/已升级徽章从卡面角上移到卡面下方，不再压住费用宝石与卡面艺术区；图鉴改为卡面卡片 |
| 图鉴强区分度 | ✅ 英雄色页签与进度、流派筛选、稀有度彩点、费用/关键词筛选、已拥有彩色 + 英雄/稀有度外发光 vs 未收录灰阶+锁定遮罩；详情弹窗含费用/攻血/流派/射程/关键词/升级变化/合成 |
| AI 代打时每步黄色高亮 + 选择率与其他备选选择率 | ✅ `src/game/policy.js` 读取策略头 89 维 logits，在**仅合法动作**上做温度 1 softmax，并展示选中动作与 top4 备选；AI 代打每步先显示约 1 s 的高亮框（手牌/结束回合按钮）与上方标签，再执行动作。注意：Lv.5 实际落子走「策略筛选 + 价值头束搜索」，**选中项不保证是策略头 argmax**，标签显示的是策略头对该合法动作的真实概率 |
| 肉鸽不能自定义卡组；天梯/竞技场/挑战可以自定义；加入炉石竞技场 | ✅ 肉鸽 `HeroSelect` 不再提供自定义牌组/编辑器，`beginCampaign` 忽略 `deckOverride`；天梯、AI 实验室挑战保留自定义牌组并修复了“选预组仍误用自定义牌组”的 bug；新增 **竞技场**（首页/顶部导航）——150 灵玉入场，24 选 1 征召（角色+中立、同名 2/传说 1）或自选牌组（自定义/流派预组）二选一，36 血对战，12 胜封顶 / 3 败出局，按胜场发放灵玉/卡包券/卡牌并计入收藏，不计 MMR；完成后返回竞技场 |
| 用训练好的 AI 分析每张卡牌费用效率与平衡 | ✅ 新增 `scripts/analyze-cards.mjs`（真实引擎 + KamiNet 价值头，8 个固定种子，约 15 秒），产出 `training/artifacts/card_balance.json` 与 `card_balance.md`：764 张基础 + 764 升级版，764×8 次评估 0 失败；主指标净胜率差 `winRateDelta` 已消除“留能量”偏差，并附每能量效率、powerScore、建议费用与 realizedDelta 交叉校验。初步：97 张超模 / 107 张亏模 / 560 张均衡；阴阳师均 +19.1 最高、疾风忍者 +12.4 最低；1 费每能量 +7.37 最高、7 费 +2.87 最低。→ 这份报告用于下一阶段的卡池减量、费用与技能重做 |
| 棋子状态效果直接体现在外观上 | ✅ `Stage3D.ts` 为每个 3D 棋子按实时状态挂载头顶圆形徽章（盾/燃/毒/冻/伤/弱）与对应颜色的脉动光环，状态消失即移除；DOM 名称牌原有的状态/关键词徽章保留 |
| 爬塔种子分支地图、极低概率无解路线 | 🚧 **代码就绪、尚未接入游戏**：新增 `src/game/mapgen.js`（种子确定性生成 15 行挑战 + Boss 行、7 列、6 条分合路线的杀戮尖塔式分支图，节点类型含战斗/精英/奇遇/商店/休憩/Boss，500 个种子结构校验全部通过：节点可达、无死路、Boss 唯一）。接入 `CampaignMap`/`store`/`route` 并实现“极少种子无解”的方式在下一阶段做 |
| 更多棋子种类、不局限于两排、重要性 | ⏳ 下一阶段（需要改引擎棋盘/攻击规则、3D 站位、AI 特征与训练；不能在本轮安全地只改 UI） |
| AI 对手也使用棋子行为；自训练 AI 引入新行为训练 | ⏳ 下一阶段（当前战术指令仍仅玩家可下达；新指令未纳入策略头 89 维动作空间与训练） |
| 拖拽/移动端拖拽棋子行为、批量操作 | ⏳ 下一阶段（本轮只完成 AI 代打高亮与指令点击流程；拖拽批量与移动端手势未做） |
| 每张卡打出/棋子行为过渡动画更自然 | 🚧 部分：已有 3D 攻击/施法动画与 AI 高亮脉冲；卡牌飞出/棋子指令/换位/状态变化的专用过渡动画尚未系统重做（下一阶段） |
| 肉鸽随机事件种类太少；发现机制 | ⏳ 当前 9 类事件（含轮盘/寻忆/神签）；更多事件与「发现」类三选一卡牌/遗物机制尚未做 |
| 减少卡牌数量、去关键词堆砌、重置卡牌联动、重新设计费用/技能 | ⏳ 本轮只交付 AI 平衡分析；卡池减量与重构（会牵动收藏、成就、卡包保底、预组、AI 基准与路线校验）放进下一阶段，结合本轮报告进行 |
| 每位角色不同特色同时保持联动 | 🚧 现有英雄/流派差异与「流派联动」保留；下一阶段卡池重做会按报告中的英雄/流派差异进一步拉大特色 |
| 遗物直观查看、更多物品道具（含药品） | ⏳ 下一阶段 |
| 全玩法实时路线规划 + AI 实时胜率与选择率 | 🚧 战斗内已有胜率 HUD、复盘胜率曲线与 AI 代打选择率；路线/奇遇/商店/奖励等非战斗规划尚未接入 AI 胜率与选择率（下一阶段与种子地图一起做） |
| 换用不同美术素材、音效不突兀 | 🚧 v2 已换 2D 二次元主将/卡面与 CC0/CC-BY 音乐音效；本轮未再替换素材，音效响度平衡仍需听感复核 |

---

## 移动端适配与双端打包（v4.0 交付）

### 双端产物

| 版本 | 产物 | 说明 |
| --- | --- | --- |
| **Android APK** | [release/KAMIDAI-v4.0-android.apk](release/KAMIDAI-v4.0-android.apk)（16,469,367 字节 / 约 15.71 MB，SHA256 `EDEF0E81…D98CB6083`） | 原生 WebView 壳，全部网页资源打进 APK，完全离线运行；版本 `4.0-mobile`（versionCode 4），`minSdk 24` / `targetSdk 34`，横屏锁定 |
| **网页端 / PWA** | [release/KAMIDAI-v4.0-web.zip](release/KAMIDAI-v4.0-web.zip)（16,295,847 字节 / 约 15.54 MB，SHA256 `6F31BE49…48957ABB`）；同一文件的目录版在 [release/web/](release/web/) | Vite 生产包 + PWA 清单 + Service Worker；解压到任意静态站点根目录即可部署，首次打开后可离线运行；当前本地预览 <http://127.0.0.1:5178> |

> v3.0 的旧产物已删除。APK 使用本项目自留的本地发布密钥签名（`v2+v3` 方案验证通过，`.android-build/kamidai-release.keystore`，口令 `kamidai123`，仅供自用/测试；上架应用商店请替换为你自己的私钥）。网页端如需部署在子路径（非 `/`），需调整 Vite base、manifest 与 Service Worker 作用域。v4.0 重新打包说明与完整 SHA256 见 [release/README.md](release/README.md)。

### 移动端适配内容

- **视口与安全区**：`viewport-fit=cover`、禁止双指缩放、`user-scalable=no`；顶部导航、战斗 HUD 左右与底部、页面底部都使用 `env(safe-area-inset-*)` 安全区；`mobile.css` 在 `<=1024px` 宽度或矮视口下接管布局，`mobile-shell.css` 负责横屏提示。
- **手机横屏 844×390 / 915×412 为目标**：顶部 9 个导航入口可横向滑动且标签完整；货币/段位/设置缩小但不丢失。首页改为左英雄 + 右菜单两栏；选角隐藏整屏立绘，牌组摘要优先，「开启远征」按钮滚动时吸底；竞技场大厅与征程双列；图鉴/牌组弹窗改为更小卡面网格、98vw 宽、内部滚动。弹窗统一 `max-height: calc(100dvh - 12px)`，`ui-modal-actions` 换行。
- **战斗专项**：紧凑化敌方主将/回合徽章/工具按钮（只留圆形图标），隐藏战斗日志与悬浮详情；3D 棋盘不变；单位名称牌、状态/关键词、攻血、目标环缩放；左侧胜率 + 我方主将 + 能量条紧凑堆叠；右下结束回合；手牌缩到 108px 宽（高视口 176px，更矮视口 164px），并在 `Battle.tsx` 中按窄屏动态收紧手牌间距（50–64px），避免手牌与 HUD 互相遮挡；战术指令面板改为 4 列紧凑按钮、隐藏说明文字；结算、换牌、AI 高亮标签同步压缩。
- **触控**：手牌/目标/按钮全部沿用 Pointer Events，触屏可直接点牌、点单位、点结束回合；已在 844×390 触控仿真里实际 tap 手牌并触发游戏逻辑（能量不足提示/出牌），CDP 触控仿真通过；拖拽打牌/拖到目标沿用原有 pointer 流程，`touch-action:none` 防止手势与滚动抢占。**注意：竖屏时战斗场景会显示「请横屏游玩」遮罩**（非战斗页面竖屏仍可正常滚动使用）。
- **PWA**：`public/manifest.webmanifest`（背景/主题色、192/512/遮罩图标、横屏、standalone、快捷入口）+ `public/sw.js`（导航 network-first、静态资源 cache-first；核心壳安装缓存）+ `src/main.tsx` 在 http(s) 网页环境注册 Service Worker。**APK 内检测到 UA `KamidaiAndroid` 时不注册 SW**，因为 APK 使用本地资产拦截，避免两套缓存互相干扰。
- **移动端图标/启动图**：`public/icons/` 由二次元主将立绘（`public/art/hero_blade.jpg`）生成 192/512/maskable/180 图标；Android `res/drawable/ic_launcher.png` 复用同一主图标。
- 移动端界面截图：[40-mobile-home.jpg](screenshots/40-mobile-home.jpg)、[41-mobile-select.jpg](screenshots/41-mobile-select.jpg)、[42-mobile-arena.jpg](screenshots/42-mobile-arena.jpg)、[43-mobile-battle.jpg](screenshots/43-mobile-battle.jpg)、[44-mobile-rotate.jpg](screenshots/44-mobile-rotate.jpg)。

### Android APK 实现

- 源码在 [android/](android/)：`AndroidManifest.xml` + `src/com/kamidai/game/MainActivity.java` + 图标/字符串资源；Web 资源由构建脚本从 `dist/` 复制到 `android/assets/www/`，不把临时缓存打进源码。
- `MainActivity` 使用全屏沉浸式 `WebView`，开启 JS/DOM Storage/媒体自动播放/非缩放；**所有 `https://appassets.androidplatform.net/...` 请求由 `shouldInterceptRequest` 从 APK 内 `assets/www/` 读取**（MIME 类型覆盖 html/js/css/json/glb/ogg/png 等；文本返回 UTF-8，二进制 encoding 为 null），因此游戏里所有以 `/art`、`/audio`、`/models`、`/ai`、`/assets` 开头的绝对路径在 APK 内都能离线解析；虚拟站点为 https，localStorage/WebGL 行为稳定。
- 清单：`android:screenOrientation="sensorLandscape"`、`hardwareAccelerated=true`、`usesCleartextTraffic=false`、`INTERNET` 权限仅作 WebView 常规保障、全屏无 ActionBar、`configChanges` 固定横屏不重建；返回键在有历史时 `goBack`、否则退出；屏幕常亮；深色背景防白闪。
- 构建方式：
  ```powershell
  # 首次：安装 Microsoft OpenJDK 17 + Android SDK cmdline-tools + platform 34 + build-tools 34.0.0 到 .android-build/
  powershell -ExecutionPolicy Bypass -File scripts/setup-android-toolchain.ps1
  # 每次打包：自动 vite build + 复制 dist → android/assets/www + aapt2/javac/d8/zipalign/apksigner
  powershell -ExecutionPolicy Bypass -File scripts/build-android.ps1
  ```
  需要 Node.js（构建/打包）与 Python（把 `assets/www` 与 `classes.dex` 以正斜杠路径写入 APK，规避 aapt2 在 Windows 下资产路径反斜杠问题）；首次准备工具链需要联网（约 350 MB）。
- **APK 校验（v4.0）**：`apksigner verify` 通过（v2 + v3）；`aapt dump badging`：`package=com.kamidai.game`、`versionName=4.0-mobile`、`versionCode=4`、`minSdk 24`、`targetSdk 34`、`launchable-activity=.MainActivity`；APK 内 88 个 `assets/www/` 文件、0 个反斜杠条目，`index.html` 引用的 JS 哈希与包内文件一致，`index.html` 与 `manifest.webmanifest` 均已含「293 张卡牌」且无旧「801」文案；classes.dex 存在。
- **未做真机/模拟器安装验证**：当前环境没有可用的 Android 设备/模拟器，APK 只完成了结构、资源、签名、入口与 Web 资源一致性的静态验证；真机首次启动建议确认 WebView 版本（Android System WebView/Chrome 需支持 ES Modules，Android 7+ 更新 WebView 后即可）。若入口白屏，先检查 `assets/www/index.html` 是否存在与 WebView 控制台（可在 `MainActivity` 临时打开 WebView debugging）。

### 网页端部署与 PWA

- 直接使用 [release/web/](release/web/) 或解压 zip 到静态站点根目录（Nginx/对象存储/Netlify/Vercel 均可）；不能直接 `file://` 双击打开（PWA、模块脚本与 SW 要求 http(s)）。部署在域名根路径时无需改任何路径；若部署在 `/game/` 等子路径，需要同时调整 Vite `base`、manifest 的 `start_url/scope/icons`、SW 注册路径与 `sw.js` 的缓存路径。
- Service Worker 注册条件：http(s) 页面且非 Android WebView（`KamidaiAndroid` UA）；首次加载后离线刷新可恢复首页与已加载的静态资源（已用 CDP 离线仿真验证：断网刷新仍渲染首页与全部 9 个导航入口）。PWA 清单指定 `display: standalone` 与 `orientation: landscape`，支持浏览器「添加到主屏幕/安装应用」。
- 本地构建：`powershell -ExecutionPolicy Bypass -File scripts/build-web.ps1`（内部调用 Vite build、复制 `release/web/` 并生成 zip；需 Node.js + Python）；普通构建仍是 `node node_modules/vite/bin/vite.js build`（本工作区 `TEMP/TMP` 需指向 `.tmp`）。

### 最终验证记录

- **v4.0 Redesign（2026-12-17）**：`vite build` 通过；`node scripts/smoke.mjs` 120 局 0 异常（293 张卡牌，玩家胜 49 / 敌方 69 / 平 2）；CDP 驱动 Edge headless 对首页、选角、远征地图、战斗（换牌、手牌、选位、已上阵、AI 代打、结算、战利奖励）、卡包（含开包、保底与概率面板）、图鉴与卡牌详情、成就、AI 实验室、复盘（胜率走势横轴）、天梯准备、牌组编辑器、竞技场征召、设置，以及移动横屏 844×390、竖屏 390×844 全量截图巡检，控制台零错误；本轮修复（手牌扇形间距、排行标签槽位、单位血条、竞技场牌组摘要换行、复盘横轴标签、AI 参谋行高、卡包面板、过时文案）在 1680×960 / 1920×1080 / 1366×768 下复验无重叠溢出。最新截图见 `screenshots/r4-*.jpg`（19 张）。产出：`release/KAMIDAI-v4.0-android.apk`（16,469,367 字节）、`release/KAMIDAI-v4.0-web.zip`（16,295,847 字节）、`release/web/`（88 文件），均通过 Python zip 完整性检查与正斜杠路径检查。
- （v3.0 历史记录，旧产物已删除）移动视口（CDP 设备仿真）：844×390 横屏首页/选角/图鉴/竞技场/天梯准备/牌组查看器/牌组编辑器/地图/战斗无横向溢出、无控制台异常（除浏览器首次自动播放拦截的已知 `NotAllowedError` 提示）；战斗关键 HUD 坐标均在视口内；手牌 4 张 x=254–590、结束回合 x=734–838、玩家 HUD x=5–167，互不重叠；触控 tap 手牌触发「能量不足」逻辑；竖屏 390×844 首页可正常滚动、战斗出现「请横屏游玩」遮罩。
- 浏览器：`vite build` 通过；`scripts/smoke.mjs` 120 局 0 异常；`scripts/final-check.mjs` 全部检查通过（设置页/商店/天梯/牌组查看器/编辑器/竞技场等；浏览器控制台里仅有 headless 自动播放策略触发的 `NotAllowedError` 提示，独立干净浏览器 profile 首页运行无任何异常）；Web Service Worker 注册成功且缓存 `kamidai-web-v3-mobile-1`，离线刷新成功。
- 产出：`release/KAMIDAI-v3.0-android.apk`（16,379,255 字节）、`release/KAMIDAI-v3.0-web.zip`（16,205,496 字节）、`release/web/`（88 文件）；APK 与 web zip 均通过 Python zip 完整性检查（`testzip() == None`）与正斜杠路径检查。

---

## 快速开始

```bash
cd kamidai
pnpm install                 # 或 npm install
pnpm dev                     # 开发模式 http://127.0.0.1:5178
# 或
pnpm build && pnpm preview   # 生产构建预览 http://127.0.0.1:5178
```

> 需要 Node.js ≥ 22。当前工作区已安装依赖并完成构建，`dist/` 是最新的生产包。若 `vite preview` 未在运行，执行 `pnpm preview` 即可。

### 其他脚本

```bash
node scripts/generate-cards.mjs        # 重新生成卡牌数据（当前 cards.js 为 v3.5 精简卡池，全卡池 293 张）
node scripts/smoke.mjs                 # 120 局随机出牌引擎冒烟测试（293 张卡池）
node training/selfplay.mjs --games 12000 --tag v4 --teacher 3 --workers 10
python training/train_kaminet.py --data v4 --version 4 --label "KamiNet v4 · 三排战术" --epochs 26 --h1 320 --h2 224
node training/evaluate.mjs --games 100 --tag v4
node scripts/sync-ai-stats.mjs         # 把训练曲线/对战基准同步进游戏内 AI 实验室
```

---

## 需求对照

| 要求 | 实现 |
| --- | --- |
| 3D 卡牌肉鸽自走棋 | 3D 浮空神社竞技场 + 三排 2/1/2 布阵（每方前排 2 格 + 中排 1 格 + 后排 2 格），出牌 → 结束回合 → AI 出牌 → 双方单位自动开战；三章 24 层远征（每章由 `mapgen.js` 按种子生成分合路线地图），含战斗/精英/奇遇/商店/休憩/首领节点与三选一卡牌、遗物、牌组精简、升级 |
| 杀戮尖塔 + 炉石参考 | 费用/能量、手牌、召唤、战吼、亡语、关键词随从交换、双将生命；肉鸽地图、遗物、事件、三选一补强；卡牌/费用/攻击/生命完整数值体系 |
| 美术三渲二 + 第一眼日式 | Three.js 自定义卡通渐变材质 + 反向外轮廓、月亮/富士山/鸟居/天守阁/樱花树/石灯笼/浮空岛；三位渲染管线（UnrealBloom + ACES）；每张卡牌由统一浮世绘风格矢量工坊按流派/地区/稀有度生成；**5 个带骨骼与 21 段动画的 CC0 角色**（Knight/Rogue/Rogue_Hooded/Mage/Barbarian → 改造为绯月武士/白狐巫女/疾风忍者/阴阳师/鬼王），+ 程序化狐妖/纸式神/狛犬/鬼火小妖；共 15+ 关键词 |
| 出牌特效与打击动画有爽感且不千篇一律 | 每张牌按 `motif` 区分弹道/爆发（樱、狐火、雷、符、毒、手里剑、刀、火、星等）；每个兵种有独立攻击演出（武士居合斩、忍者双闪、鬼王跳劈震地、巫女铃波、阴阳师落雷/符阵、妖狐狐火、纸式神符纸旋风）；包含冲刺/蓄力/冲击顿帧、屏幕震动、伤害飘字、格挡/治疗/护盾/状态反馈、回合横幅、敌方出牌揭示、卡牌拖拽与金色目标环 |
| 机器人不能弱，自训练专用模型非常强 | **KamiNet v4 · 三排战术**：404 维局面特征 → 320 → 224 → 策略头 144 维（含战术指令动作）/ 价值头，共 234,129 参数；由 12,000 局自对弈（3 排棋盘 + 战术指令）产生的 606,477 个决策样本训练，验证集策略准确率 58.87%、价值准确率 82.36%；推理时与束搜索结合。天梯与远征有 5 档 AI，最高档神域使用完整 KamiNet（`eval_v4`：对贪心 85.9%、对军师 54%、对深谋 58%、对手算宗师 49%）。详见下文与游戏内「AI 实验室」 |
| 排位等级分 | Elo（K=38）天梯，初始 1000 分，8 个段位（木牌→青铜→白银→黄金→铂金→钻石→大师→神域），20 位各有预组与 AI 等级的机器人，完整排行榜与赛季显示 |
| 卡牌/属性/关键词/角色丰富 | **293 张卡牌（v4 精简重做，卡池版本 v3.5）**：5 位角色 × 42 张 = 210 + 48 张中立 + 35 张特殊/衍生物/诅咒；**270 张可收集**，23 张衍生物/特殊牌；11 个种族；4 档稀有度；31 件遗物；36 项成就。v4 有意从 801 张减量到 293 张，配合 AI 平衡分析（`training/artifacts/card_balance.*`）去除关键词堆砌、重设费用与流派联动 |
| 随机性强 | 3 章地图分叉、随机奇遇（6 类 13 选项）、夜行商店、卡牌奖励加权、卡包 4 档稀有度（含 5 包史诗 / 20 包传说保底）、随机升级/遗物/精英词条、AI 每局不同预组与牌序 |
| 低肝度抽卡包 | 开局送 10 张卡包券 + 1200 灵玉；每日免费 1 包；单包 120 玉、十连 1080 玉（50 张）；每 5 包必出史诗、20 包必出传说；5 张里第 5 张必稀有以上；重复卡自动分解星屑（8/20/60/250），任意卡牌可用星屑合成（30/80/250/800），无“永远抽不到” |
| 成就系统 | 36 项成就，覆盖战斗、远征、技巧、收藏、排位、趣味，自动结算灵玉与专属称号（并在主界面提供称号切换），带进度条、分类与解锁时间 |
| 出牌手感细腻 | 扇形手牌、悬停升起放大、拖拽残影与指向曲线、目标金环 + “目标”标签、非法目标变暗/抖动提示、快捷键（空格结束回合、Esc 取消）、1×/1.5×/2×/3× 三档战斗速度、角色骨骼待机/挥击/施法/受击动画、二次元 VS 入场、CC0/CC-BY 真实配乐与打击音效（缺失时回退 WebAudio 合成）、成就 Toast |
| 美术统一 + 性能质量上乘 | 角色统一转成卡通材质 + 反向法线描边、重映射成和风配色并加上日式配件；所有 2D/3D/音频同一套色彩与材质系统；卡牌仅渲染当前页；3D 几何/材质复用；裁掉未使用的动画数据后 5 个角色从 18.1MB 减到 6.4MB，并带首屏加载画面；Bloom 管线、像素比随画质档位自适应；桌面上 1680×960 截图流程多次验证无运行时错误 |
| **1.5 重制：能量与平衡** | 每回合能量 = 回合数（首回合 1、每回合 +1、最高 10；遗物可额外 +1）；生成器将费用 ≥2 的非诅咒/非衍生物卡统一 −1 费；重做 18/20/24 张牌组低费曲线；远征初始生命 80、休憩回复 45%、首领战后回复 20% 并在新章给予「章节庇护」（生命至少恢复到 45%）；敌人随章节/节点/援助等级平滑成长 |
| **1.5 重制：前后排站位** | 前排 3 格先接战，后排 2 格受保护；近战必须优先攻击敌方前排（前排清空才打后排），远程优先狙击敌方后排；【守护】单位强制被优先攻击；攻击顺序先手组优先，再按前排→后排、双方交替；单位牌打出时先选空位，棋盘前后排高亮、3D 站位光环与卡片「近战/远程」标识同步；AI 与路线校验都按同一套真实规则模拟 |
| **1.5 重制：换牌/抽牌** | 每场开局可换掉最多 4 张手牌并重新抽取（换掉的牌洗回牌库）；新增 7 张换牌/抽牌卡（心眼·看破、收刀·换牌、铃音·净心、饮血·狂热、观星·推演、烟幕·换影、以物易物）；新增弃牌换抽算子 `cycle` |
| **1.5 重制：卡牌描述与联动** | 描述改为短句分行与目标简写（1个敌军/1个友军/所有友军/最弱敌军…）；「+2/+2」等紧凑数值、登场/亡语/攻击/回合结束触发前缀；关键词与近战/远程标签移到卡面标签区；新增「流派联动」：场上已有同角色同流派友军时，新打出的单位获得 +1/+1（衍生物不参与）；v3 牌组查看/编辑器已改为卡面网格并展示完整效果、流派、关键词、费用曲线 |
| **1.5 重制：自定义牌组与天梯** | 选角界面与天梯准备界面都提供牌组编辑器：本角色 + 中立全部卡池（完整卡池，天梯公平）、20–30 张、同名最多 2 张（传说 1 张），可按流派/类型/费用/搜索筛选、自动补齐、清空、保存；天梯/竞技场/AI 实验室挑战可用自定义牌组（**v3 起肉鸽远征不再允许自定义初始牌组**）；「查看牌组」为带费用曲线、关键词统计的卡面网格 |
| **1.5 重制：复盘与 AI 代打** | 每场对战自动保存最近 10 场逐回合快照（双方前后排 5 格、HP、出牌目标、战斗日志），复盘页可切换回合回看并删除；战斗内「AI 代打」由 KamiNet·神域（Lv.5）自动出牌、结算对手与战斗，可随时关闭，适合学打法与快速验证 |
| **1.5 重制：路线可通关保证** | 进入每章时用真实战斗引擎 + 神域 AI 从当前状态模拟至本章首领的整条路线（保守假设：不拿奖励/事件、只算休憩 45% 回血）；不通过则提升试炼援助等级（敌方生命、牌组规模、质量、等级、首领护盾下调，0–8 级）；地图显示「路线已校验」或援助等级；每章开始还有「章节庇护」保底生命 |
| **1.5 重制：UI 与字体** | 全局字体切换为 Microsoft YaHei（微软雅黑）；深色扁平主题；首页、选角、牌组编辑器、天梯准备、复盘页、胜利结算与战斗 HUD 全部重排；顶部导航、弹窗、按钮、SectionHeader 简化；卡面标签化并保留新换行描述，卡牌可读性明显提升 |

---

## 游戏内容

### 角色（5 位，各 3 个流派，每角色 132 张专属 + 中立共享）

| 角色 | 定位 | 流派 | 初始遗物 |
| --- | --- | --- | --- |
| 绯月武士 | 爆发 · 刀装 · 连击 | 居合 / 剑势 / 刀装 | 月华刀镡（首回合 +1 能量） |
| 白狐巫女 | 护盾 · 狐灵 · 法术 | 祈愿 / 狐灵 / 神乐 | 稻荷御守（开场 5 护盾） |
| 鬼王 | 狂暴 · 铁壁 · 灼烧 | 狂暴 / 铁壁 / 鬼火 | 鬼角酒盏（每回合首张单位牌 -1） |
| 阴阳师 | 法术 · 式神 · 控制 | 雷法 / 式神 / 星咒 | 星纹符（每回合首张法术牌 -1） |
| 疾风忍者 | 剧毒 · 潜行 · 连掷 | 毒刃 / 影袭 / 手里剑 | 影缝卷轴（开场额外抽 1 张） |

### 角色 3D 模型：CC0 骨骼动画素材改造

为提升角色建模质感，本作引入 **KayKit Character Pack: Adventurers 1.0**（作者 Kay Lousberg，**CC0 1.0**，可商用、无需署名；[官方 GitHub](https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0) / [作者主页](https://kaylousberg.com/game-assets/characters-adventurers)），并做了完整日式化改造：

| 原模型（CC0） | 游戏中角色 / 单位 | 改造内容 |
| --- | --- | --- |
| Knight | 绯月武士 · 武士类单位 | 银灰甲→蓝钢漆甲 + 绯红缘，隐藏盾牌/副手剑，重装变体切双手剑，头顶加黄金新月前立与红宝石 |
| Rogue | 白狐巫女 · 巫女类单位 | 绿衣→红白巫女配色，隐藏斗篷与匕首，加白狐耳、三条白粉狐尾、胸前红结 |
| Barbarian | 鬼王 · 鬼族/鬼王单位 | 蓝衣→绯红，棕毛→炭黑，肤色→赤鬼红，隐藏熊帽；加象牙鬼角、白鬃毛，铁灰重武器 |
| Mage | 阴阳师 · 阴阳师/术士单位 | 紫袍→靛蓝/青/金，隐藏巫师尖帽与书；加黑色乌帽子、金环，三张环绕符纸（符/雷/星） |
| Rogue_Hooded | 疾风忍者 · 忍者/刺客单位 | 绿兜帽→深青/夜紫，红额带 + 金属额当，隐藏弩，保留短刀 |

- **统一画风**：角色材质转换为 `MeshToonMaterial`（4 阶卡通渐变），所有蒙皮网格叠加**反向法线描边**（SkinnedMesh 在绑定空间沿法线外扩）；与场景的卡通材质/描边/描边配件保持同一套色域。
- **自定义配色**：`scripts/make-kaykit-palettes.py` 按 HSV 区间重映射原始色块贴图，每套模型输出 A/B 两个配色变体（如蓝钢/青铜甲、红白/深红巫女、深青/夜紫忍者），游戏内按单位种子轮换；A 变体用于主界面展示。
- **动作系统**：每个角色原始 76 段骨骼动画（Idle、1H/2H 攻击、施法、受击、死亡、翻滚、格挡等）；通过 `AnimationMixer` 按兵种类别选择动作——武士用 1H/2H 斜斩，鬼王用重劈，忍者用直刺，巫女/阴阳师用施法；出牌战斗中保留突进、蓄力、命中、回位节奏，施法型单位原地施法。
- **体积优化**：`scripts/prune-kaykit.mjs` 无损裁剪网格、蒙皮与贴图引用，只保留 21 段常用动画，5 个 GLB 合计 **18.1 MB → 6.4 MB**；资源在 `public/models/kaykit/`，许可证见同目录 `LICENSE.txt`。
- **程序化保留**：狐妖、纸式神、狛犬、鬼火小妖等非人形单位仍用 `characters.ts` 的程序化 Q 版建模；若模型加载失败会自动回退到程序化角色，不影响可玩性。

![战斗中的蒙皮攻击动画与描边](screenshots/05-battle-combat.jpg)

### 关键词与状态

- **关键词**：守护、先手、连击、贯穿、剧毒、吸血、反伤 X、不屈、潜行、雷印 X、法强 X、再生 X、狂怒 X、回响、放逐
- **状态**：灼烧、中毒、霜冻、易伤、虚弱
- **站位属性**：单位分近战/远程；近战必须优先攻击前排，远程优先攻击后排；守护强制被优先攻击
- **流派联动**：同角色同流派的友军在场时，再打出的单位获得 +1/+1（衍生物不参与）
- **卡牌类型**：单位（随从）、法术、装备（只能对友方单位使用）、诅咒（部分无法打出）
- **卡牌字段**：费用、攻击、生命、种族、稀有度、流派、近战/远程、关键词、效果 DSL（伤害/治疗/增益/护盾/召唤/抽牌/换牌/能量/上限/弃牌/状态/衍生物入手/摧毁/复活/获得关键词/献祭等）、升级形态

### 卡牌数据生成器

`scripts/generate-cards.mjs` 是卡牌铸造厂：根据 5 个角色 × 3 个流派的名称库、关键词池、登场/亡语/攻击/回合结束配方表与费用/稀有度曲线，确定性地生成卡牌并自动生成中文描述与升级形态（**v4 精简卡池 293 张** 在此全量生成结果上再经 `cards.js` 的 `RETIRED_CARD_IDS` 裁剪与 `CARD_REPLACEMENTS` 旧 id 映射得到；下文「801 张」指筛选前的全量规模）。1.5 版重写了描述生成：触发组用换行分隔（`登场：` / `亡语：` / `攻击：` / `回合结束：`），目标缩写为「1个敌军 / 1个友军 / 所有友军 / 最弱敌军 / 敌方主将」等，增益写成「+2/+2」「+2攻」「+2血」，关键词从长描述中移出改由卡面标签展示；非诅咒/非衍生物且费用 ≥2 的卡统一 −1 费；每个单位写入 `range`（近战/远程），并新增 7 张换牌/抽牌签名卡。数据导出为 `src/game/cards.js`（同时含 `CARD_MAP`、`KEYWORDS` 等元数据），浏览器、Node AI、自对弈脚本共用同一份数据。

### 远征

- 三章：樱落城（鬼将·赤牙）→ 幽狐林（白狐·玉藻）→ 天守阁（天守·无明）
- 每章 8 层：战斗 / 精英 / 奇遇 / 商店 / 休憩 / 首领；部分层有 2 个分支选择
- v2 事件池共 9 类：原 6 类文字选项奇遇 + **命运轮盘**（8 格轮盘，消耗灵玉/生命换取升级、加牌、回血、诅咒、移除诅咒等）、**三牌寻忆**（记牌/洗牌/猜牌，猜中永久升级牌组中的那张牌实例）、**神社神签**（可花灵玉提升签运，吉凶直接影响牌组/灵玉/生命，可花灵玉或生命改运一次）。小游戏真实修改 `run.deck`、`run.hp`、灵玉和诅咒，并与楼层推进原子结算；可用 URL 调试参数 `?event=fate_wheel|fox_card_guess|shrine_omikuji` 在事件节点强制打开对应小游戏
- 6 种普通敌人 + 5 种精英 + 3 个首领；敌人随章节/层数/节点变强，受「试炼援助」等级调节（敌方生命倍率、牌组规模、牌质、升级率、AI 等级、首领开局护盾下调）
- 起始主将生命 **80**；战斗胜利后不自动回满；休憩可恢复 **45%** 最大生命 / 升级 1 张 / 移除 1 张
- 战利品：灵玉、卡牌三选一（跳过 +15 玉）、精英/首领遗物、首领卡包券
- 路线可通关保证：进入每章时运行 `src/game/route.js`，用真实引擎 + KamiNet·神域（Lv.5，玩家侧）沿地图分支推演至首领；模拟保守假设「不拿任何战斗奖励/奇遇、商店无操作，只计算休憩 45% 回血」。若当前援助等级 0 推演不出通关路线，会自动提高援助等级（0–8 级）重试；地图会显示「路线已校验 / 援助 N 级」。推演预算：每层优先考虑休憩/商店/奇遇/普通战斗/精英/首领的分支顺序，每级最多 22 次战斗模拟，总预算 130 次
- 章节庇护：每次进入新章节时，若生命低于 45% 会自动恢复到 45%（首领战后还会先回复 20% 最大生命，再取 45% 下限）
- 生命在整章远征中持续；通关三章结算「远征通关」并解锁成就/称号；生命归零远征失败（失败后地图/进度保留，可返回继续）

### 天梯

- 15 套流派预组（5 角色 × 3 流派，各 24 张，使用完整卡池，确保公平；含升级牌）
- 天梯准备界面支持切换流派预组或**自定义牌组**（牌组编辑器使用本角色 + 中立完整卡池，20–30 张、同名最多 2 张、传说 1 张；可保存/编辑/清空/自动补齐；保存后可直接出战）
- 20 位机器人，段位分 720–2500，AI 等级 1–5（最高段位使用完整 KamiNet + 三步宽束搜索）
- Elo：初始 1000，K=38，胜 +85 灵玉 / 负 +20 灵玉，连胜统计，机器人之间也会随对局动态漂移
- 段位：木牌 0 / 青铜 900 / 白银 1100 / 黄金 1300 / 铂金 1500 / 钻石 1700 / 大师 1900 / 神域 2100

### 复盘、AI 代打与牌组编辑器

- **开局换牌**：战斗开始前展示初始手牌，最多选择 4 张换掉并等量重抽，换掉的牌洗回牌库；选 0 张则直接保留全部；仅开局一次。
- **主动站位**：单位牌选中后，己方 5 个空位显示「前排/后排 · 放置到此」按钮并同步高亮 3D 光环；点位移置（带指向的单位随后再选金色光环目标），再点一次手牌可自动放置；也可直接拖到空位/目标/战场；Esc 或点空白取消。
- **AI 代打**：右上角「智 · AI代打」会让 KamiNet·神域（Lv.5，完整神经网络 + 三步束搜索）接管玩家侧：自动规划本回合并逐张播放，再走对手回合与自动战斗，循环直到战斗结束或手动关闭；开启后玩家手动操作会被禁用，适合学习打法或快速过掉已知对局。
- **复盘**：每场战斗结束（胜/负/认输）写入 `profile.replays`（最近 10 场）；每回合保存双方 5 个站位（三排 2/1/2）单位快照、HP、出牌动作与战斗日志；胜率走势曲线横轴按回合标注并自动避让重叠；结算界面「查看复盘」和在导航栏均可进入。「复盘」可切换回合回看、删除记录。
- **自定义牌组**：`profile.customDecks[heroId]` 保存每角色一套自定义牌组；**v3 起仅天梯、竞技场、AI 实验室神域挑战可用自定义牌组**，肉鸽远征固定从默认初始牌组出发；「查看牌组」展示费用曲线、关键词统计与完整卡面。
- **卡牌查看**：战斗牌库、远征牌组、选角与天梯/竞技场准备都使用卡面网格查看器（v3），卡组编辑器左右两栏也都是完整卡面（带加入/移除按钮）；不再使用小行卡代替卡面。

### 卡包与收藏

- 单包 5 张：第 5 张必为稀有及以上；基础概率 普通 58% / 稀有 30% / 史诗 9.5% / 传说 2.5%
- 开局：1200 灵玉 + 10 卡包券 + 80 星屑；每日免费 1 包；战斗/成就/首领持续供给灵玉与卡包券
- 十连：1080 灵玉 = 10 包 50 张，结果按 5 行 × 10 列网格回顾
- 重复卡：普通 +8 / 稀有 +20 / 史诗 +60 / 传说 +250 星屑；合成价格 30 / 80 / 250 / 800
- 图鉴：可收集 270 张 + 全卡池 293 张（含衍生物/特殊牌），按英雄色页签、稀有度彩点、流派/费用/关键词筛选，已拥有与未收录强区分，含详情弹窗与升级对比
- 对局相关：远征奖励中，已拥有的卡牌更容易以升级形态出现；已拥有卡牌数量计入收藏成就

### 成就（36 项，部分）

初出茅庐、百战不殆、常胜将军、踏破樱落城、走出幽狐林、登顶天守阁、百折不挠、精英猎手、弑神者、初试锋芒、出牌如流、千锤百炼、召唤师、千军万马、破坏之王、破坏神、法术大师、武装到牙齿、诅咒缠身、疗愈之心、收藏家、图鉴达人、万象图鉴、传说猎手、欧皇附体、开包达人、开包狂魔、排位新星、天梯霸主、连胜达人、十连胜、黄金段位、大师之境、神域降临、五刀流、星屑富翁
（达成自动发放灵玉并解锁称号）

---

## KamiNet：自训练专用对弈模型

![AI 实验室](screenshots/r4-17-ailab.jpg)

### 模型与输入（KamiNet v4 · 三排战术）

- **输入**：404 维定长局面特征（全局 16 + 双方场面聚合 26×2 + 双方 5 个站位单位 24×10 + 我方 8 个手牌槽 × 12）；站位已按三排 2/1/2 编码
- **结构**：MLP `404 → 320 → 224`，ReLU，双头输出：策略头 **144 维** = 89 维旧动作（8 手牌槽 × 11 目标槽 + 结束回合）+ 55 维战术指令（固守 5、强攻 5、集火 5×5、换位 5×4）；价值头 1 维（sigmoid 胜率）
- **参数量**：234,129
- **公平性**：特征只读取自己的手牌与双方公开场面；不读取对手手牌身份或牌库顺序
- **推理**：纯 JS 前向传播，单次约 0.1 ms；无任何外部 LLM/API

### 自对弈训练数据

四轮迭代（`training/selfplay.mjs`，数据落盘在 `training/data/`；v1–v3 为 1.0/1.5 规则下的历史数据）：

| 数据 | 对局数 | 决策样本 | 教师 | 说明 |
| --- | --- | --- | --- | --- |
| v1 | 5,000 | 181,945 | 搜索棋手（纯启发式，含 π 混合） | 冷启动 |
| v2 | 6,000 | 231,510 | 搜索棋手 + v1 神经网络 | 引入模型估值 |
| v3 | 14,000 | 514,050 | 搜索棋手（纯启发式，含 π 混合） | 规模化、稳定价值回归 |
| **v4** | **12,000** | **606,477** | 搜索棋手（3 排棋盘 + 战术指令，10 进程，`--teacher 3`） | **三排战术重训**：动作 357,569 / 结束回合 248,908 / 战术指令 77,903 |

- 每条样本记录「局面特征 + 教师落子（策略标签）+ 最终胜负（价值标签）」；策略头做交叉熵（标签平滑），价值头做二元交叉熵；AdamW + OneCycle 学习率 1.2e-3，26 epochs，CPU 训练约 230 秒（`training/train_v4.log`）。
- 训练产物：`training/artifacts/kaminet_4.json`、`history_4.json`、`latest.json`；导出到 `src/game/kaminet.js` 与 `public/ai/kaminet.json`，模型卡片在 `public/ai/model_card.json`（`version: 4`、`label: KamiNet v4 · 三排战术`）。

### 验证指标（KamiNet v4，第 26 轮为最佳）

| 指标 | 数值 |
| --- | --- |
| 验证集价值预测准确率 | **82.36%** |
| 验证集策略命中率（Top-1） | **58.87%** |
| 验证集 Brier 分数 | **0.1228** |
| 验证集总损失 | 1.1971 |
| 训练样本 / 验证样本 | 550,907 / 55,570（按整局分组切分） |

> 策略命中率低于 v3 的 65.73% 不能直接对比：v4 动作空间从 89 扩到 144（新增 55 个战术指令动作）、棋盘扩为三排、卡池 293 张，候选动作多了一个量级；价值准确率则从 76.92% 提升到 82.36%。

### 实战基准（KamiNet v4，3 排规则 + 战术指令开启，100 场/组，固定种子，每组交换先后手与座位；`training/artifacts/eval_v4.json`）

| 排名 | 智能体 | 估计等级分（贪心=1000） | 说明 |
| --- | --- | --- | --- |
| 1 | **KamiNet·神域** | **1289** | KamiNet v4 估值 + 三步宽束搜索（Lv.5） |
| 2 | 手算宗师 | 1288 | 同搜索规模、无神经网络的纯启发式 |
| 3 | 军师搜索 | 1258 | 两步束搜索 + 启发式（无网络） |
| 4 | KamiNet·深谋 | 1232 | KamiNet v4 估值 + 更宽两步搜索（Lv.4） |
| 5 | KamiNet·影舞 | 1179 | KamiNet v4 估值 + 两步搜索（Lv.3） |
| 6 | 贪心浪人 | 1000 | 单步贪心（Lv.2 基准） |

关键对局：

- KamiNet·神域 vs 贪心浪人：**85–14，1 平（85.9%）**
- KamiNet·神域 vs 军师搜索：**54–46（54.0%）**
- KamiNet·神域 vs 手算宗师（同搜索规模、无网络）：**49–51（49.0%）**
- KamiNet·神域 vs KamiNet·深谋：**58–42（58.0%）**
- KamiNet·深谋 vs 军师搜索：**46–54（46.0%）**
- KamiNet·影舞 vs 贪心浪人：**73–26，1 平（73.7%）**
- 手算宗师 vs 军师搜索：**53–47（53.0%）**
- 军师搜索 vs 贪心浪人：**79–20，1 平（79.8%）**

> 说明：这组基准是在 v4 规则（三排 2/1/2 站位、293 张卡池、双方可用战术指令）下、用 v4 权重重新跑的，`tactics` 为 true，评估中的搜索型 AI 与 KamiNet 都会下达指令。神域以 1289 分排第 1，但与无神经网络的手算宗师（1288）基本持平（相互 49–51，在 100 场统计误差内）；对贪心与军师优势明显（85.9% / 54%），对深谋 58%。完整配对数据与评估脚本见 `training/artifacts/eval_v4.json`、`training/evaluate.mjs`。数据只用于真实报告，无手填或夸大。

### 搜索

`src/game/ai.js` 的 `planSearch`：
1. 从当前局面出发，枚举合法出牌与目标；
2. 用 KamiNet 策略头对候选动作排序剪枝；
3. 对每个候选动作模拟打出，并立即模拟本回合结束后的整场战斗结算（含亡语、亡语召唤、状态、能量重抽等），用「本回合结束即结束」后的局面价值评估；
4. 价值 = `alpha × KamiNet 胜率 + (1-alpha) × 启发式胜率`，保留最优序列；必要时选择直接结束回合。

五个 AI 等级：浪人（随机/摆烂）、武士（单步）、军师（两步+网络估值）、影舞（更宽两步+网络）、神域（三步宽束+网络）。

### v2 实时胜率、逐步复盘与直接挑战

- **实时胜率**（`src/game/analysis.js`）：对同一局面分别编码双方视角，做两次 KamiNet v4 价值头前向传播，再归一化为玩家胜率（0–100，约 0.2 ms/次）。终局状态直接返回 0/50/100。镜像开局约 50%，但绝对校准仍不可靠（价值头是 v4 自对弈胜负回归出来的，不是搜索后胜率），只用于看相对变化；HUD 明确标注「仅供参考、看相对变化」。
- **逐步复盘**：`profile.replays` 升级到 schema 2（兼容旧回放）：每回合记录回合末胜率与棋盘，每个动作记录动作后胜率与棋盘快照；复盘页显示全对局胜率曲线（开局/己方动作/敌方动作/回合结算着色）、回合切换、上一步/下一步、跳至回合结束、动作级棋盘与日志。重放仅保存最近 10 场，单场约 9–18 KB。
- **直接挑战**：AI 实验室可任选角色/预组/自定义牌组直接挑战 Lv.5 神域（`mode: 'challenge'`），使用与天梯相同的 36 生命、24 张牌规则，但明确为休闲：不计 MMR、天梯胜负、灵玉，只计入总场次/胜场。战斗后同样可复盘。

---

## 操作说明

- **开局换牌**：战斗开始前弹出换牌面板，点选最多 4 张手牌，再点「确认换牌」；点「保留全部手牌」直接开战。
- **无目标牌**：点击立即打出；或拖到战场。单位牌会先进入选位模式。
- **单位牌**：点击选中后，己方空位出现「前排/后排 · 放置到此」按钮；点一个空位完成召唤。带指向的牌随后再点金色光环目标。再点一次同一张手牌可自动站位。也可把牌直接拖到空位/金色光环目标/战场。
- **指向性牌**：点击选中，再点击带金色光环的目标；或直接拖到目标上。牌面蓝色「需指定…」标签提示是否需要目标。
- **取消选中**：按 `Esc` 或点击空白战场。
- **结束回合**：右下角按钮或 `空格`（能量：首回合 1，每回合 +1，最高 10）。
- **AI 代打**：右上角「智 · AI代打」；开启后自动出牌并推进整场战斗，再点一次关闭（当前小回合结束后接管）。
- **战术指令**：轮到你时点击己方场上单位（不是手牌）打开指令面板，每单位每回合可执行 1 次：集火（进入选目标模式，点击金色光环敌方单位，之后你的单位在合法目标中优先打它）、强攻（近战限用，本回合攻击 +2）、固守（+2 护盾且本回合不出击）、换位（进入选位模式，点击高亮位置；空位移动，有友军则互换，双方都消耗本回合指令）。指令在回合结束清除，单位头顶会显示当前指令徽记。
- **实时胜率**：战斗左下角「KamiNet 胜率」为双方视角价值头归一化后的玩家胜率（非搜索、仅供参考）；右上角「率」可开关。
- **认输**：右上角「认输」（战斗中不可撤销）。
- **速度**：右上角「速」循环 1×/1.5×/2×/3×；设置中亦可调整。
- **牌组**：右上角「牌库」打开卡面网格查看器；天梯/竞技场准备与 AI 实验室可进入牌组编辑器（v3 肉鸽远征不可自定义初始牌组）。
- **单位信息**：悬停任意场上单位查看卡面与关键词说明。
- **复盘**：结算界面点「查看复盘」，或顶部导航「复盘」。
- **神域挑战**：AI 实验室的「直接挑战 KamiNet·神域」为休闲模式（不计 MMR/天梯胜负/灵玉），可直接选角色与牌组同 Lv.5 神域机器人交手。
- **设置**：右上角齿轮，可调音乐/音效音量、画质（流畅/均衡/极致）、战斗速度、提示、重置存档。

---

## 目录结构

```
kamidai/
├─ index.html
├─ package.json / vite.config.ts / tsconfig.json
├─ public/ai/                  # 导出的模型权重（KamiNet v4）、model_card.json、训练曲线、评估报告（可静态访问）
├─ public/models/kaykit/        # CC0 骨骼角色 GLB（已裁剪）、A/B 配色贴图、LICENSE.txt
├─ public/art/                  # v4 仅引用 5 张主将立绘（hero_*.jpg）；其余为 v2 生成式卡面备份，v4 起不再引用
├─ public/audio/                # v2 CC0/CC-BY 音乐（3）与音效（31）+ CREDITS.md
├─ public/manifest.webmanifest  # PWA 清单；public/sw.js 离线缓存；public/icons/ 应用图标
├─ android/                     # Android WebView 壳源码（Manifest、MainActivity、res；assets/www 为构建时生成）
├─ release/                     # 双端交付：KAMIDAI-v4.0-android.apk / KAMIDAI-v4.0-web.zip / web/ / README.md
├─ .android-build/              # 本机打包工具链（JDK17 + Android SDK 34，体积较大，不随源码分发）
├─ src/
│  ├─ main.tsx / App.tsx        # React 入口与页面路由
│  ├─ styles.css / screens.css / battle.css / refresh.css / anime.css / winrate.css / event-games.css / card-ui.css / arena.css / ai-highlight.css / mobile.css / mobile-shell.css
│  ├─ state/store.tsx           # 存档、收藏、卡包、远征/天梯结算、成就、导航
│  ├─ game/
│  │  ├─ cards.js               # 293 张卡牌（v3.5 精简卡池）+ 关键词/元数据
│  │  ├─ content.js             # 角色、遗物、机器人、天梯、成就、事件、卡组抽卡、敌人与试炼援助生成
│  │  ├─ engine.js              # 纯函数式战斗引擎（出牌/效果/自动战斗/死亡/回合）
│  │  ├─ route.js               # 远征路线可通关校验：真实引擎 + 神域 AI 逐层分支推演、试炼援助
│  │  ├─ mapgen.js              # 种子分支地图生成器（15 行 + Boss、6 条分合路线；campaign.js 按章种子调用）
│  │  ├─ policy.js              # AI 代打选择率：策略头 144 维 logits 在合法动作（含指令）上的 softmax 与备选说明
│  │  ├─ analysis.js            # v2 实时胜率：双向 KamiNet 价值头归一化（0–100，~0.2ms）
│  │  ├─ features.js            # 404 维特征编码 + 144 维动作映射（89 旧动作 + 55 战术指令）
│  │  ├─ ai.js                  # 启发式、束搜索、KamiNet 推理与等级
│  │  ├─ kaminet.js             # 训练导出的模型权重（自动生成，约 2.1 MB）
│  │  └─ ai_stats.js            # 训练曲线与基准（自动生成）
│  ├─ screens/                  # Home / HeroSelect / CampaignMap / Battle / Packs / Collection / Ladder / Arena / Achievements / AILab / Replays
│  └─ ui/
│     ├─ Card.tsx / CardArt.tsx # 卡面 UI；v4 起 CardArt 为程序化矢量插画引擎（按角色/流派/稀有度/费用绘制）
│     ├─ artAssets.ts            # 主将立绘 → public/art 映射（卡面映射 cardArtUrl 已不再被引用）
│     ├─ DeckModal.tsx           # 通用卡面网格查看器、卡面牌组编辑器、CardRow 与 DeckSummary
│     ├─ Chrome.tsx             # 顶部导航、弹窗、提示、徽章
│     ├─ Scene3D.tsx            # React ↔ Stage3D 包装
│     ├─ audio.ts               # CC0/CC-BY 音乐音效播放层 + WebAudio 程序化回退
│     └─ stage/
│        ├─ characters.ts       # 程序化式神/妖兽建模 + 回退角色 + 配件材质工具
│        ├─ gltfCharacters.ts   # KayKit 角色加载、配色/裁剪/描边/配件/动画调度
│        └─ Stage3D.ts          # 浮空神社场景、材质/后期、攻击演出、VFX 系统
├─ scripts/
│  ├─ generate-cards.mjs        # 卡牌铸造厂
│  ├─ sync-ai-stats.mjs         # 同步训练/评估数据
│  ├─ fetch-anime-art.mjs       # v2 二次元立绘/卡面生成脚本（Pollinations/FLUX，可断点续跑）
│  ├─ analyze-cards.mjs         # v3 用 KamiNet 价值头评估每张卡的费用效率/平衡，生成 card_balance.json/.md
│  ├─ setup-android-toolchain.ps1 # 下载 Microsoft OpenJDK 17 + Android SDK platform/build-tools 34 到 .android-build/
│  ├─ build-android.ps1         # 打包 APK（vite build → android/assets/www → aapt2/javac/d8/zipalign/apksigner，默认输出 v4.0）
│  ├─ build-web.ps1             # 产出 release/web/ 与 PWA web zip
│  ├─ apk-add-files.py / zip-dir.py # 保证 APK 资源与 web zip 使用正斜杠条目名
│  ├─ fetch-kaykit.mjs          # 从官方仓库获取 CC0 角色 GLB
│  ├─ make-kaykit-palettes.py   # HSV 区间重映射生成 A/B 和风配色
│  ├─ prune-kaykit.mjs          # 裁剪未用动画与缓冲，GLB 18.1MB → 6.4MB
│  ├─ cdp-client.mjs            # 无依赖 CDP 截图/交互测试客户端
│  ├─ final-check.mjs           # 全页面浏览器回归脚本
│  └─ smoke.mjs                 # 引擎随机对局冒烟测试
├─ training/
│  ├─ selfplay.mjs              # 自对弈数据生成
│  ├─ train_kaminet.py          # PyTorch CPU 训练与导出
│  ├─ evaluate.mjs              # 修正座位/换边后的 H2H 基准
│  ├─ tune*.mjs / diag.mjs / debug1.mjs  # 配置搜索与诊断实验脚本
│  ├─ data/                     # v1–v4 自对弈数据与元数据
│  └─ artifacts/                # 训练历史、模型 JSON、评估 JSON、日志
└─ screenshots/                 # r4-*.jpg 为 v4.0 最新截图（19 张）；40–44 号等旧截图保留作历史
```

---

## 核心设计要点

### 战斗引擎

- 纯 ESM，无 DOM 依赖；同一份 `engine.js` 同时服务于浏览器战斗、AI 模拟、自对弈数据生成与评估。
- 状态完全可序列化（`structuredClone` 即可模拟），随机数由状态内 RNG 驱动，保证可复现。每个回合：
  1. 回合开始：能量 = `min(10 + 能量上限加成, 回合数 + 首回合额外)`（第 1 回合 1 点，之后每回合 +1），抽 1 张，重置每回合折扣；
  2. 正在进行的开局换牌（`mulligan`）最多换 4 张；随后玩家出牌阶段（费用、目标、**前排 2 / 中排 1 / 后排 2** 三排站位合法性校验）；单位打出时若已有同角色同流派友军则 +1/+1（流派联动）；随后玩家结束回合；
  3. AI 按等级规划本回合所有出牌并逐张结算（真实动画）；v4 起搜索型 AI 也会下达战术指令；
  4. 自动战斗：先手组 → 常规组，组内按前排→后排、双方交替；攻击目标选择遵循「近战必须打前排（前排清空才可打后排）/ 远程优先打后排 / 守护优先被攻击 / 同列优先」；结算潜行、先手、连击、贯穿、剧毒、吸血、反伤、雷印、狂怒、不屈、亡语、召唤、状态（灼烧/中毒/霜冻/易伤/虚弱）；
  5. 回合结束触发与状态衰减；若未分胜负，进入下一回合。
- 超过 30 种卡牌效果算子（伤害/治疗/增益/护盾/召唤/抽牌/**换牌 cycle**/能量/上限/弃牌/状态/获得关键词/复活/摧毁/献祭/衍生物加入手牌等），支持面向指定目标、全体、随机、最低/最高属性、种族过滤、主将等目标选择器与触发时机（登场/亡语/攻击/回合结束）。
- 装备牌只能对友方单位使用；受伤、护盾先于生命、易伤 +50%、虚弱 -25%、先手击杀不反击、普通攻击被击杀仍反击、贯穿溢出、亡语与召唤占位、10 张手牌/5 格战场上限等均已实现。

### 渲染

- **三渲二**：`MeshToonMaterial` + 自定义 4 阶梯度贴图；程序化角色加反向外壳，KayKit 蒙皮角色用绑定空间法线外扩的 SkinnedMesh 描边；暗部补色、轮廓光；`UnrealBloomPass` 仅对高亮材质生效；ACES 色调映射。
- **舞台**：球面天空 shader、程序化星空/月晕/月坑、多层远山与雪顶富士、四层天守阁、朱红鸟居、浮空石岛、按主题染色的樱花树（InstancedMesh 花瓣 110 片逐帧飘落）、石灯笼（真实点光源闪烁）、绘有「神」纹章与浪潮纹的 1024² 地面贴图、双方 10 个脉动站位光环。
- **角色**：人形单位使用 5 个 KayKit 骨骼角色、A/B 两套日式重映射配色 + 各自配件，由 21 段骨骼动画（Idle、1H/2H 攻击、施法、受击、死亡等）驱动；非人形单位保留 4 个程序化构建器（妖狐/纸式神/狛犬/小鬼），带待机呼吸、狐尾摇动、纸翼与漂浮光球。模型按费用/稀有度缩放，传说单位有光晕环；主界面角色展示与游戏内使用同一模型与配件。
- **攻击演出**：每个兵种有独立的骨架动作与镜头演出（前摇 → 突进/施法 → 命中 → 回位），按目标选中并自动面向目标；攻击距主将时也会冲向主将并触发主将位置特效。卡牌按 motif 选择卡牌弹道与命中爆发（樱吹雪、狐火、落雷、符阵、毒雾、手里剑、居合白刃等）。
- **VFX**：加法混合光晕 sprite、扩散环、粒子爆裂、弧光斩击、程序化闪电、花瓣/符纸/狐火爆发、符纸旋风；统一 Fx 生命周期管理，低画质自动减量。

### 音频（v2：免费 CC0 / CC-BY 素材 + 合成回退）

- 实际文件在 `public/audio/`：3 首配乐（Hot Springs Town，Kistol，CC0；EpicBattle_J 与 Kengeki，PeriTune / Sei Mutsuki，CC BY 4.0）与 31 个 CC0 音效（Kenney Interface/UI/RPG/Impact/Casino、StarNinjas 剑声、rubberduck、JaggedStone、artisticdude、Spring Spring、Fupi、CleytonKauffman、mdkieran 等，均有逐文件记录）。
- `src/ui/audio.ts` 是混合播放层：HTMLAudioElement 循环配乐 + 文件音效；非战斗界面播放 Hot Springs Town，战斗自动切到 EpicBattle_J（角色主题为鬼王时用 Kengeki）；支持淡入淡出、设置音量、首次手势解锁与懒加载预载。
- 任意文件缺失、解码失败或浏览器不支持 Ogg Vorbis 时，会回退到原 WebAudio 程序化合成音；不会抛错或中断游戏。旧 `startMusic/stopMusic/setVolumes/sfx/setMusicTheme` API 保持不变。
- 完整来源、作者、许可与用途见 [`public/audio/CREDITS.md`](public/audio/CREDITS.md)。发行时请保留 PeriTune 的 CC BY 4.0 署名。

### 存档

- `localStorage`：`kamidai_save_v3` 键（JSON，单档，内部 `version: 4`）；旧 v3 存档会保留货币/收藏/成就/天梯/设置，并清空旧规则下不兼容的远征当前局，自动补上 `customDecks` 与 `replays`。
- 保存内容：货币、卡包券、保底计数、卡牌收藏、成就、称号、天梯（段位分、机器人当前分、连胜/胜败）、远征当前局（含路线验证证明 `routeProof` 与援助等级 `ease`）、每角色自定义牌组 `customDecks`、最近 10 场复盘 `replays`、设置、统计。
- 无服务器依赖、无遥测、无网络上传。

---

## 测试与验证记录

- `scripts/smoke.mjs`：120 局随机合法出牌全流程无异常，引擎分出胜负（1.5 新引擎复跑）。
- `training/evaluate.mjs --games 100 --tag v3`：800 场 H2H 基准（6 个智能体，8 个配对，100 场/配对）全部完成，无异常；结果见 `training/artifacts/eval_v3.json` 并已同步进游戏内 AI 实验室。
- 远征路线校验（`src/game/route.js` + Node 测试）：5 位角色 × 3 章，各用 80 生命新局或 36–48 生命的低血/弱牌组测试，全部找到 `verified: true` 的通关路线（援助 0–3 级，单次 0.1–3.5 秒）；推演逻辑忽略奖励与事件，只计休憩 45% 回血。
- 浏览器自动化（CDP，Edge headless，1680×960）：首页、选角与自定义牌组（查看器/编辑器/保存/开启远征）、地图路线徽章、休憩 45%、开局换牌、主动选位与前后排高亮、1 能量起步与递增、AI 代打完整战斗、结算「查看复盘」、复盘页回合切换、天梯自定义牌组准备与开战、卡包/图鉴/成就/AI 实验室等全部实际点击与截图验证，无运行时异常。
- 流派联动引擎直测：两张同角色同流派单位连续打出，第二张收到 `synergy` 事件并 +1/+1；`scripts/final-check.mjs` 复跑通过（字体为 Microsoft YaHei，查看器/编辑器、天梯准备、地图路线校验均通过）。
- 自动完整通关一场普通战斗（含 AI 代打）：奖励三选一、成就「初出茅庐」解锁、灵玉到账、下一层进入事件（奇遇）与选择生效；从结算界面进入复盘页并可切换 4/6/16 回合记录，全部验证。
- 3D 角色接入保留：5 个 KayKit 模型在首页全部切换展示；战斗中使用蒙皮 Idle / 挥击 / 施法动作；无着色器或加载错误；本地预览、禁用缓存冷加载时首屏约 0.6 秒完成模型预载与渲染。
- **v2 验证**：`engine.js` 战术指令 Node 测试通过（集火迫使攻击目标 2、固守 +2 护盾并跳过攻击、强攻/换位、每单位每回合 1 次限制；`smoke.mjs` 120 局 0 异常）；`analysis.js` 双向归一化后镜像开局 50/50、强场 98.6%/1.4%；`training/evaluate.mjs`（引擎指令默认不触发）与新规则基准保持一致；浏览器实际点击验证了开局 VS 入场、2D 主将 HUD、集火/固守指令面板与指令徽章、AI 代打 + 直接挑战神域、胜率 HUD、复盘 v2 胜率曲线/逐步播放、轮盘/三牌寻忆/神签三个小游戏（含调试 URL 触发）、新卡面与英雄立绘渲染；`scripts/final-check.mjs` 通过，无控制台错误。
- **v2 音频**：`src/ui/audio.ts` 重写为本地 HTMLAudio + WebAudio 回退；31 项 Node mock-browser 测试通过（音乐循环/淡入淡出/场景切换、音量、失败回退、31 个音效映射、浏览器不支持 Vorbis 回退）；`public/audio/CREDITS.md` 已逐文件记录。当前环境无法实际“听感”验收，音量/曲目平衡需在有声环境复核。
- **v3 第一轮**：`scripts/arena-test` SSR/逻辑测试 301 项通过（征召 24 选、奖励表、竞技场 3 败/12 胜、退役、迁移、挑战牌组选择）；AI 高亮 Node 测试 100 局 1977 个决策分布全通过（合法 softmax=1、备选/槽位映射/温度/手牌 10 张/无网络回退）；`scripts/analyze-cards.mjs` 764 基础+升级版 × 8 种子 15.6 秒、0 失败、9/9 合理性检查通过；`mapgen.js` 500 个种子 0 结构错误（平均 64.5 节点、16 行、节点类型多样、同种子确定/不同种子不同）；浏览器实操验证新图鉴、卡面牌组查看器/编辑器、肉鸽选角无自定义、竞技场大厅/自选牌组开战/结算标签/返回、AI 代打高亮（卡牌与结束回合选择率标签）、`final-check` 通过、无控制台错误。3D 状态徽章/光环随构建运行；带灼烧的战斗中已看到状态标签与特效，但截图时被开战特效部分遮挡，3D 徽章清晰度仍需下一轮截图复核（已加大图标/光环尺寸）。

### 已知限制与诚实说明

- 自对弈训练与评估均在 CPU 上完成；模型规模较小（KamiNet v4：404 维输入 → 隐藏层 320/224 → 策略头 144 维（含战术指令动作）+ 价值头，共 234,129 个参数），以「可离线放入浏览器并实时配合搜索」为目标。
- 现有 KamiNet v4 权重在 3 排棋盘 + 战术指令规则下自对弈训练（606,477 样本，验证集策略准确率 58.87%、价值准确率 82.36%、Brier 0.1228）。`training/artifacts/eval_v4.json`（每配对 100 场）里神域档对贪心浪人 85.9%、对军师搜索 54%、对 KamiNet·深谋 58%、对手算宗师 49%：能稳胜启发式，但对相当强度的搜索型 AI 只算略优或持平，不能保证对任何玩家策略都有碾压性优势。若规则或卡池再变，可按 `training/selfplay.mjs` → `train_kaminet.py` 重新训练。
- 远征路线校验用参考 AI（神域）在保守条件下模拟「存在一条可通关路线」，不代表玩家实际选择（拿牌、升级、走哪条分支、操作水平）一定能通关；路线推演忽略奖励/事件和商店，只计休憩 45% 回血，预算上限 130 次战斗模拟；极端异常的自定义牌组（如故意堆满诅咒）仍可能落入最高援助兜底，此时界面会如实显示「试炼援助」而不是「路线已校验」。每章开始时若生命低于 45% 会先触发「章节庇护」。
- 自定义牌组可用于天梯、竞技场、AI 实验室神域挑战；**v3 起肉鸽远征只能使用默认初始牌组**（不再用自定义牌组开局），进入远征后仍按奖励/商店逐步成长。牌组编辑器限制 20–30 张、同名最多 2 张（传说 1 张），当前不支持多套命名牌组档案（每角色保存最近一套）。
- 复盘保存最近 10 场、schema 2：每回合快照 + 每个动作后的胜率/棋盘快照 + 胜率曲线/逐步播放；不是完整逐动作录像/回放动画，也不是逐帧战斗重演，在本地存档中，清空存档会一并清除。
- 3D 人形棋子仍是来自 CC0 低模卡通包 KayKit Adventurers 的改造模型（配色/配件/描边/动画、A/B 变体），比例偏 Q 版，**不是日系二次元美少女 3D 模型**；v2 把主将/卡面/UI 切换到了 2D 二次元方向，但“每个 3D 棋子都要有二次元美少女特色”只做到配色、配件、模型类别、名称牌与关键词/攻击/生命/远程标识层面的区分，若要彻底达标需要引入或制作二次元 3D 角色/棋子资产，这是本版最大未完成项。
- **v4 起卡面由 `src/ui/CardArt.tsx` 程序化矢量插画引擎绘制**（按角色配色、流派符号、稀有度边框与费用组合，每张卡独立成图、风格统一、不占额外图片体积）；主将仍是 `public/art/` 中 5 张 2D 二次元立绘（v2 时期由 Pollinations/FLUX 免费生成，商业发行前请复核许可）。`public/art/` 中 v2 生成的流派卡面图仍未删除，但游戏内已不再引用（仅作备份）。
- 战术指令在 v4 已对双方开放：KamiNet v4 策略头的 144 维动作空间包含战术指令动作（训练样本中 77,903 条指令动作），`eval_v4` 基准以 `tactics: true` 运行，游戏内搜索型 AI 对手也会下达指令；只有远征路线校验（`route.js`）仍不启用指令，按保守条件模拟，因此路线预判偏保守。
- 指令引擎逻辑已有 Node 单测（集火优先目标、固守 +2 护盾并跳过攻击、强攻 +2、换位、每单位每回合 1 次）；浏览器实机确认了指令面板、固守下单/徽章、换位目标覆盖层与换位日志。集火「点击敌方目标」的完整浏览器链路在自动化对战中因敌方场上无单位未能单独复现，需人工试玩快速确认（面板与状态高亮已实现）。
- 实时胜率使用 KamiNet v4 价值头双向归一化，不是搜索后胜率，也不是精确概率；开局/镜像局面约 50%，中局数值仍可能有系统性偏差，仅用于观察变化趋势。
- 远征小游戏是纯客户端状态；动画过程中刷新页面可能跳过节点或丢失预付款（与既有事件一致）。调试 URL 参数 `?event=` 会绕过随机事件池，正常游玩不要携带。从事件内“离开”不会消耗资源，但已点下付费/求签后需等结果生效。
- 仅提供本地单机/单人对 AI 模式；无联网多人。
- 桌面端按 ≥1366px 宽精细布局（1920 / 1680 / 1366 复验），移动端已适配横屏 844×390 与竖屏 390×844 的基础使用，但更小尺寸或平板比例未逐一验证。
- **v4.0 是当前交付版本**：三排站位（2/1/2）、卡池减量（293 张，卡池版本 v3.5）、KamiNet v4（含战术指令动作）与视觉 Redesign（`refresh.css` + `CardArt.tsx`）均已落地，旧 v3 清单中「卡池仍是 801 张」「AI 不用指令」「前后排」等缺口已关闭。仍未完成/未验证：APK 真机与模拟器安装运行（仅静态校验）、音频听感平衡、3D 棋子仍是 CC0 Q 版 KayKit 改造模型而非二次元角色、`public/art/` 中旧生成式卡面仅作备份未引用。

---

## 参考

- Slay the Spire 2 卡牌数量公开数据库（Spire Codex，2026-12 查询显示 577–717 张，随版本更新波动）：<https://spire-codex.com/>
- v2 2D 插画生成：Pollinations 免费图像接口（FLUX；2026-12 使用，1 张 / 45 秒额度）<https://pollinations.ai/>；生成提示词与断点续跑脚本见 `scripts/fetch-anime-art.mjs`。
- v2 音频（详见 `public/audio/CREDITS.md`）：Hot Springs Town — Kistol（OpenGameArt，CC0）；EpicBattle_J / Kengeki — PeriTune / Sei Mutsuki（CC BY 4.0）；Kenney 的 Interface / UI / RPG / Impact / Casino 音效包（CC0）；StarNinjas 剑声、rubberduck、JaggedStone、artisticdude、Spring Spring、Fupi、CleytonKauffman、mdkieran 的 OpenGameArt CC0 素材。
- 3D 角色素材：**KayKit Character Pack: Adventurers 1.0**，Kay Lousberg，**CC0 1.0**（<https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0>，官方页 <https://kaylousberg.itch.io/kaykit-adventurers>）；本项目的配色重映射、日式配件、描边与动画裁剪说明见 `public/models/kaykit/LICENSE.txt` 与 README 上文章节。其余场景、卡面、式神/妖兽、特效、音效、代码与数据为本项目原创。
- 玩法灵感来源：Slay the Spire 的肉鸽牌组构筑与地图/遗物/事件；Hearthstone 的费用、战吼与随从交换框架。

---

**KAMIDAI v5.3 · 实时天梯 + 炉石全英雄** · Android APK + 网页端/PWA 双版本 · 16 主将（5 原创 + 11 炉石英雄）· 235 张本作卡牌（含升级/变体）+ 炉石全卡图鉴 8342 张 · 42 套实时爬取的真实标准/狂野天梯牌表（Daily 自动更新）与 575 张译制卡 · 炉石式对局/关键词/开包 · 杀戮尖塔式状态/路线/遗物/事件 · 移动端炉石式 HUD 与触控拖拽 · 自训练 AI 权重与任意卡组环境分析 · 4 套随机视差棋盘 · 99.4% 模拟可解率 · 完全离线。

