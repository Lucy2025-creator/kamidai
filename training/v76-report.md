# KAMIDAI v7.6 阶段报告（训练持续中）

> 时间：2026-12-21 02:50 CST。版本：7.6.0。范围：14M 全量多 epoch 训练、10M 数据扩产、L1 验收、reanalysis 价值修复、在线闭环真 PPO、100M 续跑、监控看板。
> 后台常驻：14M v2 训练（10,227,843 决策 / 175,500 局 / 117 分片，6 epoch）、fast pipeline（4×4 HsSim，100M 剩余局续跑，watchdog 守护）。本报告不把未完成写成达标。

## 0. 一句话结论

- **14M 全量 v1** 在 6.03M 决策上跑完 3 epoch 并早停：**ep1 val CE 0.3761 / 精确动作 Top-1 97.35% / typeCE 0.0247 / typeTop1 99.11% / vLL 0.4742**（best）；ep2 CE 0.3530 但 vLL 0.6982 过拟合；ep3 策略 logits 过置信导致 CE 爆炸 7.12，早停保留 ep1。**v2**（10.23M 决策 + 标签平滑 + dropout + wd）在 **ep1 step~8000 后同样发散**（train loss 0.873@6800 → 0.922@8000 → 4.57@9600 → 39.45@12000 → **112.47@14400**，nll 112.17），未完成 ep1 无 val/checkpoint，已中止并归档 `v2-divergence.json`；**立即启动 v3**（lr 5e-5、wd 0.05、policySmooth 0.1、新增 z-loss 1e-4，02:57 左右启动，step400 trainLoss 1.3315/nll 0.9576/3,637 smp/s/GPU 78%），目前 ep1 进行中，**无完整 epoch/val，不宣称达标**。
- **数据扩产 10M+ 达标**：**10,227,843 决策 / 175,500 局 / 117 个 npz（9.79GB）/ 0 泄漏**；在线产局新标签管线 1,000 局 / 61,318 记录 / 0 泄漏验证通过。
- **L1 两轮均未过**：1m-e1 权重对 v6.5 锚点 69 套 / 1104 局 / 换边：胜率 **42.84%**，Wilson **[0.3995, 0.4578]**，配对 Δ **−0.1431**，reject；**14M full-best（ep1）完整复跑 477 胜 / 627 负，胜率 43.21% [0.4031,0.4615]，配对 Δ −0.1359 [−0.1920,−0.0779]**，reject（仅 +0.37pp）。
- **reanalysis 价值修复成功**：三轮 vLL **0.6318→0.7280→0.8144** 恶化 → 修复后 **0.5295→0.5215→0.5220** 稳定；策略 Top-1 由 0.550/0.512/0.574 变为 0.5257/0.4677/0.5528（略降，如实记录）。
- **在线闭环真训练跑起来了**：round-001 由 8 局冒烟升级为 **1,500 局 / 27,639 决策 / 0 失败**，PPO 3 epoch 后 val CE 2.7394 / Top-1 0.3248 / value MSE 0.0275；对 score 28.96% [0.2301,0.3434] 门禁 reject、acceptedRef=null。
- **100M 续跑中**：totalGames 从 67,967,370 推进到 **71,391,370+**（gps ~498，wave 56），4 HsSim 常驻，watchdog 守护；约剩 28.6M 局，按 ~498 gps 约 16h。
- **L1 未过，L2/L3 未开展**；HP A/S 保真仍为 v7.4 遗留（B 级 65.23%）；弱项牌组已定位（见 §4）。

## 1. 14M V75PlusNet 全量训练

### 1.1 v1（tag=14m-full，6.03M 决策 / 69 分片 / 103,500 局）

配置：13,745,807 参数；8 epoch 计划、batch 512、lr 2e-4（epoch 余弦 + 前 500 步 warmup）、AdamW wd 1e-4、bf16；辅助权重 value 0.5 / deck 0.2 / bag 0.1；早停 patience 2；best = CE + 0.5×vLL；val 为 4 分片 [0,23,45,68] 的 `gidh%5==0` 整局 holdout（n=68,726）；训练集来自 69 个 npz。

| epoch | 训练秒 | 吞吐 samples/s | trainLoss | val CE | val Top-1 | val typeCE | val typeTop-1 | val vLL | GPU 均值/P95 | VRAM 峰值 | 结果 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 1015.9 | 4724.8 | 0.8009 | **0.3761** | 0.9735 | **0.0247** | **0.9911** | **0.4742** | 58.9% / 76% | 4734 MB | **best**（score 0.6132） |
| 2 | 988.0 | 4858.5 | 0.6586 | **0.3530** | **0.9832** | **0.0195** | **0.9940** | 0.6982 | 59.1% / 75% | 5034 MB | 策略更好但价值过拟合 |
| 3 | 1186.2 | 4046.0 | 1.8159 | 7.1217 | 0.9639 | 2.9674 | 0.9881 | 0.4776 | 55.4% / 72% | 4579 MB | 策略 logits 过置信 CE 爆炸，早停 |

- 结论：v1 相对 1M×1 epoch 的 CE 0.4439 / Top-1 94.62% / vLL 0.4714，**全量数据 ep1 已提升到 CE 0.3761 / Top-1 97.35%**；ep2 策略继续提升但价值头过拟合，ep3 策略校准崩溃。**不能用 v1 ep3/单纯堆 epoch 当成果**。
- 事故与恢复：01:15 首轮训练（旧 pid）在 epoch1 结束附近异常退出，stderr 被 watchdog 重启重定向覆盖，根因未完全定位（当时有 L1 GPU 侧车并发、CPU/内存争抢）；修复 watchdog（`--resume 1`、保留 prev 日志、done 检查）后 01:27 重启，完整跑出 ep1–3；已加 value dropout/gc/val_shards 缩减等防护。
- 权重：`weights-14m-full-best.pt`（ep1，L1 复跑目标）；`weights-14m-full.pt`（ep3 latest，不推荐）。

### 1.2 v2（tag=14m-full-v2，10,227,843 决策 / 117 分片 / 175,500 局，ep1 发散已中止）

- 配置：6 epoch、batch 512、lr 1.5e-4、wd 0.02、dropout 0.15、value dropout 0.2、value label smooth 0.05、policy label smooth 0.05、辅助权重 value 0.4 / deck 0.05 / bag 0.02、val 6 分片 [0,23,46,70,93,116] 整局 holdout、早停 patience 2、best = CE + 0.5×vLL（另存 best-policy 按 CE）。
- 启动：2026-12-21 02:23 CST；**ep1 进行到 step~8000 后开始发散**：step 7200 trainLoss 0.8774 / nll 0.6321 → 8000 0.9218/0.6759 → 8400 1.2223/0.9742 → 9600 4.5746/4.3164 → 12000 39.4525/39.1716 → 14400 **112.4663 / nll 112.1682**（value loss 仍 ~0.57）。未完成 ep1，故无 val 数字、无 checkpoint/best。
- 处置：**02:5x 中止 v2**（watchdog 与 trainer 进程停止），原始日志归档 `training/v75/scaling/train-14m-full-v2.diverged.log`，结构化证据 `training/v75/scaling/v2-divergence.json`。判断：仅靠降 lr + 标签平滑不足以抑制 logits/策略过置信，需显式 logits 正则。
- 相对 v1 的改动理由：v1 证明 6M 数据下策略/价值均会过拟合且 logits 过置信 → v2 用 10.23M 数据 + 双重标签平滑 + dropout/weight decay + 降低易记忆的 bag/deck 辅助头权重；但 v2 仍发散，说明还需更低 lr 与 logsumexp 惩罚。

### 1.3 v3（tag=14m-full-v3，10,227,843 决策 / 117 分片 / 175,500 局，运行中）

- 触发：v2 发散后**立即重启**（不停止训练队列），起点为 fresh init（非从发散权重续训，避免继承发散状态）。
- 配置：6 epoch、batch 512、**lr 5e-5**、**wd 0.05**、dropout 0.15、value dropout 0.2、value label smooth 0.05、**policy label smooth 0.1**、**新增 z-loss 1e-4**（`logsumexp(policyLogits)²` 均值惩罚，抑制 logits 幅度，不改 model state_dict）、辅助权重 value 0.4/deck 0.05/bag 0.02、val 6 分片整局 holdout、patience 2、best=CE+0.5×vLL。
- 启动：2026-12-21 02:57 CST 左右；pid 文件 `training/v75/scaling/train-14m-full-v3.pid`（launcher 39976 / worker 37608）；日志 `train-14m-full-v3.log`；结果 `result-14m-full-v3.json`；watchdog `scripts/v76-keepalive.ps1` 已切换为 v3（pid 41032），fast pipeline 未受影响。
- 首批观测：step 400/15981 trainLoss 1.3315 / nll 0.9576 / v 0.6252 / 3,637 smp/s / GPU 78%（elapsed 56s）。**发布时无完整 epoch/val，不宣称达标**；需持续监控是否再现 loss 上扬。

## 2. 数据扩产与在线标签采集

| 项 | v7.5 | v7.6 新增（w6–w13） | 合计 |
| --- | ---: | ---: | ---: |
| 带标签决策 | 6,029,594 | 4,198,249 | **10,227,843** |
| 对局 | 103,500 | 72,000 | **175,500** |
| npz 分片 | 69 | 48 | **117**（failed=0） |

- 教师：HsSim hidden greedy；公开观测 + 己方手牌 + 合法动作 + 所选动作 + 胜负；`obs.opponent` 无手牌/牌库/奥秘数组，truth 不进入输入，按整局划分，0 泄漏。
- 吞吐/故障：主采 72,000 局 202.8s + 两轮重试约 180s；首轮 48 进程 12 个 OOM（改 500 局分片、2 线程、单进程重试补齐）；编码 1,265.3s（≈3,318 决策/s，流式逐行避免 MemoryError）。
- 存储：`training/v75/scaling/data-scale` 9.79GB（gitignore）；原始 `.tmp/v75plus-data` 30.16GB（gitignore）；D 盘剩余 208.7GB。
- 在线产局新标签管线：`scripts/v76-online-label-collect.mjs`（独立脚本 + 导出纯函数 `buildPublicRecord`/`auditRecord`，不改正在跑的 fast pipeline；不传 `--label-out` 行为不变）。验证 **1,000 局 / 61,318 条 / 19s / clean=true、泄漏命中 0**；后续可挂到 fast pipeline 的 `--label-out` 可选开关（下一轮启用）。
- 未完成：10M 新分片尚未被当前 v2 训练消费（v2 启动时已包含 117 分片：是，files=117 全量）；更强教师（score/lookahead/uct-strong/HP 轨迹/搜索 visit 分布）尚未扩采，当前仍为 greedy 教师。

## 3. Reanalysis 价值修复（v76）

- 根因：视角/符号正确（`winner↔winnerSide` 16,809/16,809）；vLL 恶化来自**价值自举漂移**——R2/R3 教师价值混入模型自身预测（0.5×model+0.5×叶值）并回灌，1-ply 浅叶值常为 0 引入噪声。
- 修复：价值头全程锚定终局行动方胜负 y（胜 1/负 0/平 0.5），教师价值不再混入自身预测；PUCT 叶值缺失回退终局 y；AdamW wd 1e-4 + value dropout 0.2；留出集逐 epoch + bootstrap 95%CI；修复权重导出索引（Dropout 占位）。
- 结果（holdout n=3,361）：

| 轮次 | v75 旧：Top-1 / CE / vLL / 一致率 | v76 新：Top-1 / CE / vLL / 一致率 | ΔvLL |
| --- | --- | --- | ---: |
| R1 | 0.5502 / 1.9758 / 0.6318 / 0.5458 | 0.5257 / 1.9886 / **0.5295** / 0.5183 | −0.1022 |
| R2 | 0.5117 / 1.9105 / 0.7280 / 0.5257 | 0.4677 / 1.9281 / **0.5215** / 0.4659 | −0.2064 |
| R3 | 0.5737 / 1.8609 / 0.8144 / 0.5379 | 0.5528 / 1.8787 / **0.5220** / 0.4662 | −0.2924 |

- 代价：策略 Top-1 降 0.02–0.04、CE 升约 0.013–0.018（去掉自举强化的预期回落；轻量动作编码限制）。
- GPU 采样（整卡口径，含主训练）：利用率均值 71.3% / 峰值 90%，显存均值 4,946 / 峰值 5,611 MiB，665.9s。
- 产物：`training/v75/reanalysis-gpu/v76-value-fix-*`、`scripts/v76-reanalysis-value-fix.py`、`docs/v76-reanalysis-value-fix.md`。

## 4. 验收阶梯

### L1（vs 部署 v6.5 锚点，隐藏信息，双向换边）

- 口径：69 套（11 职业全覆蓋，≥57）、1104 局、每套 g1 网络先手 / g2 网络后手、种子 761101、sidecar 14M `V75PlusNet` 逐决策前向（tokenizer 修正 ID 大小写归一化，OOV 0.55%；修复 `build_item` hand 读取 bug）。
- **首轮权重 weights-14m-1m-e1.pt**：473 胜 / 631 负 / 0 平 / 0 失败；胜率 **42.84%**，Wilson **[0.3995, 0.4578]**，配对 Δ **−0.1431 [−0.2011, −0.0833]**，符号检验 p≈0 → **reject**。先手 46.01%、后手 39.67%（后手偏弱 6.3pp）；决策 70,450（网络侧 33,479），墙钟 951.1s，网络决策均值 112.08ms（最大 19.46s 离群，非搜索卡死）。
- 强职业：priest 71.43%、hunter 58.33%、paladin 55.21%；弱职业：druid 21.88%、warlock 25.00%、shaman 28.13%、mage 30.36%。0% 牌组 10 套（warrior-egg、quest-warlock、ramp-cthun-druid-2、tony-druid、infinity-paladin、big-priest-12、kingsbane-rogue-8、starter-rogue、cthun-herald-zee-shaman、yogg-rafaam-warlock-2）。
- **14M full-best（ep1）完整复跑**：477 胜 / 627 负 / 0 平 / 0 失败，胜率 **43.21%**，Wilson **[0.4031, 0.4615]**，配对 Δ **−0.1359 [−0.1920, −0.0779]**，符号检验 p≈0 → **reject**。先手 46.20%、后手 40.22%；弱职业 druid 20.83%、mage 25.89%、warlock 29.17%、shaman 31.25%；0% 牌组 12 套（warrior-egg、quest-warlock、even-warlock-5、hex-mug-shaman、cthun-herald-zee-shaman、kingsbane-rogue-8、starter-rogue、big-priest-12、infinity-paladin、kalec-burn-mage、tony-druid、ramp-cthun-druid-2）；6.25% 6 套。并发 6、CUDA 侧车 `--vram-frac 0.22`，墙钟 1,093.9s（约 18.2min），网络决策 32,976，平均 195.68ms，最大单次 19.37s 离群（未调用 mcts，无 15 分钟搜索卡死路径）。相对 1m-e1 仅 +0.37pp，仍 reject；状态 `result-14m-full-best.json` / `docs/v76-l1-eval.md` 已更新。
- 归因线索：动作模仿 Top-1 97%+ 但头对头仅 43%，瓶颈疑似在泛化/价值判断，或 JS 引擎与 SabberStone（HsSim）规则口径残余差异；下一步在 HsSim 原生引擎用同权重对照，以区分训练问题与桥接口径问题。
- L2（满血 HP A/S 保真 + 57 套每套正胜率）与 L3（理解力超 HP）：**未开展**；L1 未过不进入。

## 5. 在线闭环（PPO/AC）— 不再是 8 局冒烟

- round-001：**1,500 局 / 27,639 决策 / 0 失败**，127.2s（CPU 4 workers，不抢主训练 GPU）；固定 24 套小集（35% 弱项配比）；worker_threads 持久化、分波、deadline 控制。
- PPO 真更新：GAE(γ0.99/λ0.95)、ratio clip 0.2、anchor KL（冻结本轮起始网）、value MSE、entropy、minibatch 256；按 episode 划分 train 22,334 / val 5,305；3 epoch。
- 指标：final epoch train policy 0.1198 / value 0.0267；**val policy CE 2.7394 → Top-1 0.3248 → value MSE 0.0275**；逐 epoch CE 3.610→2.855→2.739、Top-1 0.053→0.333→0.325、MSE 0.0341→0.0292→0.0275；approx KL 1.2651、clipfrac 0.9454（偏高，来自双轨行为 logp 差异，不作为学会证据）。
- 对固定基线（240 局/基线、换边）：greedy 26.25% [0.2109,0.3216]、**score 28.96% [0.2301,0.3434]（门禁主基线）**、v65-anchor 25.83% [0.2071,0.3172]、prev-gen 51.25%（CI 跨 0，不显著）。**门禁 reject，acceptedRef 保持 null，未回灌 expert-weights.js**。
- 弱项（产局口径）：任务术 138 局/0.08、战士蛋 106/0.40、任务德 143/0.45、solo_7 78/0.26、hist_053 76/0.33；最弱职业 hunter 0.03、rogue 0.05、shaman 0.06、warlock 0.06（详见 `training/v75/loop/weak-report.json`）。
- 测试：`node scripts/v75-eval-test.mjs --with-ppo` **42 PASS / 0 FAIL**；文档 `docs/v76-online-loop.md`。

## 6. 100M 续跑与 fast pipeline

- 2026-12-21 02:2x：totalGames 从 67,967,370 → **70,543,370+**（session 约 2.58M 局），当前 gps 约 490–500（4 procs × 4 threads，batch 16000，duration 86400s，pid `.tmp/v74-fast/pipeline.pid`，日志 `.tmp/v74-fast/run-v76.out.log`）。
- 自对弈统计：winrate ~0.536，熵 ~1.898，policy loss ~1.897，failures 0；ledger/status 实时更新。
- 剩余约 29.5M 局，按 ~500 gps 估算约 16–17 小时；watchdog 守护自动重启。
- 吞吐下降说明：由 604 gps（5×4=20 线程）降到 ~500 gps（4×4=16 线程）是为给 14M 训练与评测留 CPU；仍远低于目标 9,444 gps（机器物理上限 ~750–800 gps）。

## 7. 监控/看板/测试状态

- monitor 5190 进步追踪新增 **v7.6 · 14M 全量训练成效**卡片（`/api/live-policy` 注入 `v76`，同时读取 result-14m-full.json 与 result-14m-full-v2.json，`runs.v1/v2` 分代展示、v2 无完整 epoch 时明示“不伪造”；已重启 5190 进程并验证 topTag=14m-full-v2、v1ep=3）；`node scripts/monitor-test.mjs` **85/85** 通过。
- 看板：`training/v75/scaling/dashboard.json`、`docs/v75-training-dashboard.md`、`docs/v76-14m-full-training.md` 由看板任务持续同步（v1 历史行 + v2 进行中）。
- 新增/更新测试：`scripts/v75-eval-test.mjs --with-ppo`（42/0）、`monitor-test`（85/85）；发布前再跑全量回归、vite build、双视口 CDP。

## 8. 诚实局限与下一步

1. **14M 训练稳定性问题未解决**：v1 在 ep3 校准崩溃；v2 更早在 ep1 step~8000 发散（nll 112）已中止；v3 已降至 lr 5e-5 + wd 0.05 + z-loss 1e-4 重启，**尚无完整 epoch/val**，不能宣称多 epoch 收敛或达标。
2. **L1 未过**：1m-e1 42.84%、14M full-best 43.21%（CI 下界 0.4031 < 0.50）；L2/L3 未开展；HP A/S 保真仍为 B 级。
3. 训练与 JS 评测引擎存在规则/卡 ID 分布差（OOV 0.55%）；L1 后手偏弱 6.3pp。
4. 在线闭环对 score 仅 28.96%，冷启动 PPO 3 epoch 远未学会；approx_kl/clipfrac 偏高。
5. 数据仍为 greedy 教师；强教师（score/lookahead/uct-strong/HP 轨迹/搜索 visit）未接入扩采。
6. reanalysis 修复后策略指标略降，需在 10M scaling 上复验价值稳定性。
7. 下一步：等 v2 每轮结果（早停/过拟合监控）→ 用 v2 best-policy/full-best 重跑 L1 → 若仍 <55%，做弱项职业配比、后手特征、JS/HsSim 规则对齐与强教师数据；过 L1 后攻 HP A/S 保真与 L2/L3。