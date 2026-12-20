# KAMIDAI v7.7 阶段报告（HP 保真/陪练 + 开源 AI 课程 + V77 表征放量 + 教师数据）

> 时间：2026-12-21 06:50 CST。所有数字来自本轮真实落盘产物；未达标项均如实标注，不把离线模仿指标、专家闭环或空壳候选冒充为最终能力。

## 0. 一句话结论

本轮把训练重心从“堆离线指标”转到 **HP 桥接保真、HP 满血轨迹蒸馏、开源 AI 对抗与课程、V77 表征 GPU 放量**：HP 保真修到 **B 级 86.21% replay**（距 A 差 3.79pp，S 在隐藏信息协议下不可达）；HP 满血轨迹采到 **19,263 决策 / 0 泄漏**，r3 蒸馏全量离线 top1 68.19%，但 **模型闭环尚未跑完**、15,665 条错位样本被剔除；开源 AI 完成 **12 组合 / 2,304 局 / 0 失败** 与 Elo 重锚和 A/B/C 课程；14M v3 **6 epoch 跑完**（best ep5 CE 0.3874 / Top-1 99.38% / vLL 0.4349），**V77 11.1M 模型在全量 10,227,843 决策 / 234 分片上 GPU 开训**；教师数据合计 **14.65M**（缺口 5.35M）；PPO 仍 reject 未回灌；100M 到 **79.07M**。

## 1. HP 桥接保真（B，86.21%）

| 夹具 | 步 | 动作 | replay top1 | score MAE | 排序相关 | 价值偏差 | dense MAE | token MAE |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| smoke | 118 | 597 | 89.83% | 0.55011 | 0.90837 | -0.12000 | 0.03571 | 0.00440 |
| 50 局 | 4,818 | 42,353 | 86.16% | 0.64725 | 0.90925 | -0.13847 | 0.06673 | 0.00768 |
| **聚合** | **4,936** | **42,950** | **86.21%** | **0.64590** | **0.90924** | **-0.13821** | **0.06630** | **0.00763** |

- 0 失败 / 0 fallback；token 集对齐 100%（unmatched oracle/bridge 均 0）；动作字段 type / source ptr / target ptr / source entity / target entity / 4 flags / Position / ChooseOne 命中率 100%。
- 本轮修复：参考侧 sentinel（|v|>100，31 格）不再污染 dense；编码器 v2（1-based 实体身份、zone6/7/8 原子与选择分支、三套属性布局、效果原子 attrs、奥秘只进 dense[83]、PlayHistory 尾部计数 t9/t10）；参考 turn 从 `State.Turn` 读取。
- 残余缺口：非 temporal 未解释 dense 5,074（0–63:1942 / 64–83:127 / 96–127:3005，AutoProgress 历史计数器等）；temporal 84–95 缺口 48,567。
- **为什么不是 A/S**：A 需 ≥90%，差 3.79pp；S 需 ≥95% 且协议完全一致。上游 `MetaLab.cs ComputeTemporalBase` 的 temporal 84–95 中，t0–t4 是对手手牌 age/mulligan 身份、t11 是 deck 推理后验，**在隐藏信息协议下禁止输入且不可重建**；t5–t8 需 host 维护上一回合快照（静态记录没有）；t9/t10 可用公开 PlayHistory 补。结论：**S 级与隐藏信息协议存在内在冲突，不得用私有对手手牌伪造**；旧 74.58%@118 / 66.33%@300 只是 checkpoint argmax 对齐采样 ChosenIdx 的自身确定性，不是桥接保真，仅留作对照。
- 未做：81MB `selfplay-100.jsonl` 与 100–200 局全量重放未跑（当前 0 失败基于 2 夹具干净跑完，未做异常注入统计）；C# 观测器载荷增补因宿主无 .NET SDK **未编译验证**。
- 产物：`training/v77/hp-fidelity/{summary.json,audit-selfplay-smoke.json,audit-selfplay-50.json}`、`training/v74/hp/fidelity_audit_v77.py`、`scripts/v73-hearthpilot-encoder.py`、`docs/v77-hp-fidelity.md`。

## 2. HP 满血轨迹采集与蒸馏训练

- 6 个弱项牌组镜像双向采集（`ladder_wild_quest-druid` 40.75%、`ladder_wild_quest-warlock` 44.00%、`ext_npc_npc-warrior-egg` 50.25%、`hist_053` 54.00%、`solo_7` 54.75%、`starter_demonhunter` 54.50%）：轨迹 **19,263 决策**（其中 HP 有标签 19,236，软标签覆盖 99.86%），**0 泄漏**，HP 桥接失败 27。
- 干净数据集 **3,571 例 / 444 局**；剔除 27 失败 + **15,665 条分数/动作错位**（编码器升级后过滤子集映射未暴露，本侧无法重对齐，需回流桥接修复后回收）——这是本轮最大质量缺口，占采集量约 81%。
- r3 蒸馏（CPU 3 epoch，batch 32，lr 2e-4，train 2,888 / val 683）：val best ep3 **CE 1.1682 / top1 63.25% / KL 0.2069 / vLL 0.4344 / 职业准确率 99.27%**；全量离线（3,571）**CE 1.1126 / top1 68.19% / KL 0.2254**。分牌组全量 top1：solo_7 81.96%、hist_053 80.14%、quest-druid 66.67%、quest-warlock 66.07%、egg-warrior 63.59%、DH 55.71%。
- 与 r2 对照：r2 val（401）CE 0.8230 / top1 77.56% / KL 0.1928，但 r2 是此前 26 局小样本（干净 2,212 例）；r3 纳入 egg/warlock/solo 对齐样本且 val 哈希划分不同，**不同分布，不判严格退化，也不能说提升**。
- 侧车与闭环：已实现 `policy_server.py` 常驻 stdin/stdout JSONL 接入宿主，r2/r3 权重各 1 局 smoke（48/49 决策、0 失败），确认权重可加载；**6 套完整模型闭环对局本轮未跑**。当前 `latestVsHp` 的 24 局（20 胜 4 负 83.33%）受测侧是 **Node 专家策略**，只排 HP 桥接侧故障，不是 r3 权重战绩；每套 n=4，`sampleSufficient=false`，不作压制结论。
- 未达：57 套×400 局、>65.23% B 锚点、≥75–80% 且 CI 下界 >70%、57 套每套正胜率均未开展；AGPL 源码/权重隔离在 `.tmp` 与 `third_party`，未复制进发布树。
- 产物：`training/v77/hp-train/{summary.json,results/*,policy_server.py,train_hp.py,eval_hp.py,make_summary.py}`、`docs/v77-hp-train.md`。

## 3. 其他开源 AI 评测、课程与 Elo 重锚

- `scripts/v77-open-eval.mjs`：隐藏信息协议、双向换边、16 套牌×6 局、每对手 192 局、seedBase 771101、0 失败；共 12 matchups / 2,304 局。**每对手 192 局 < 目标 ≥1000，全部 `sampleSufficient=false`，不作显著压制结论**。

| 对手 | 14m-v3best | v65-anchor | Elo(round2) |
|---|---:|---:|---:|
| random | 83.59% [77.71,88.16] | 82.81% | 1000 |
| greedy | 47.40% [40.45,54.44] | 53.91% | 1275 |
| score | **41.67%** [34.92,48.74] | 50.78% | 1306 |
| mcts | 59.64% [52.57,66.32] | 65.63% | 1189 |
| lookahead | 60.42% [53.36,67.06] | 63.54% | 1194 |
| uct-strong | 49.74% [42.74,56.75] | 54.17% | 1265 |

- Elo：score 1306 > v65-anchor 1297 > greedy 1275 > uct-strong 1265 > 14m-v3best 1261 > lookahead 1194 > mcts 1189 > random 1000（random=1000 锚，K=32）。14m-v3best 对 score 显著弱（后手 32.81%）。
- 分阶段课程 `training/v77/open-eval/curriculum.json`：A 基础 random .25/greedy .50/score .25；B 中期 self .30/greedy .20/score .20/mcts .15/lookahead .125/uct .125（random 0）；C 后期 self .50/external greedy .15/score .20/mcts .20/lookahead .225/uct .225（random 0）。
- 第三方候选：SabberStone-Modern 便携 exe `--help`/headless exit0 但缺 stdin/oracle 桥接；TavernLab-HSsim 缺隔离 venv/规则适配；均 blocked，未接入课程。
- 产物：`training/v77/open-eval/{summary.json,curriculum.json}`、`training/strength/elo-round-2.json`、`training/strength/round-index.json`、`docs/v77-open-ai-eval.md`。

## 4. 14M v3 完成与 V77 表征 GPU 放量

### 14M v3（7 个数值均来自 `result-14m-full-v3.json`，6 epoch 全部完成）

| epoch | val CE | exact Top-1 | type CE | type Top-1 | vLL | 吞吐 smp/s |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 0.4260 | 97.56% | 0.0514 | 99.25% | 0.4553 | 3,976 |
| 2 | 0.4019 | 98.94% | 0.0445 | 99.66% | 0.4466 | 4,595 |
| 3 | 0.3970 | 99.04% | 0.0437 | 99.69% | 0.4437 | 3,777 |
| 4 | 0.3891 | 99.29% | 0.0400 | 99.81% | 0.4416 | 3,859 |
| **5（best）** | **0.3874** | **99.38%** | **0.0399** | **99.83%** | **0.4349** | 4,323 |
| 6 | 0.3880 | 99.40% | 0.0398 | 99.87% | 0.4348 | 4,279 |

- 6 epoch 总耗时 11,988s（约 3h20m），best ep5（composite 0.60485）；ep6 top1/vLL/type 单指标略好但 composite 未超 ep5，按配置保留 ep5。配置未改：10,227,843 决策 / 175,500 局 / 117 分片 / batch 512 / lr 5e-5 / wd 0.05 / dropout 0.15 / z-loss 1e-4 / 6 epoch。**仍只是离线行为克隆指标，L1 对局强度尚未重测**。
- 产物：`training/v75/scaling/{result-14m-full-v3.json,train-14m-full-v3.log,dashboard.json}`、`docs/v76-14m-full-training.md`。

### V77 表征（11,115,620 参数，GPU 已开训）

- 数据构建完成：`training/v77/data-v2` **234 分片 / 10,227,843 决策 / 175,500 局**（3 worker 流式；manifest 仍保留 provisional 标记因由 watcher 生成，但 234 分片已齐）。
- 模型：`V77Net` dim288 / 3 层 Transformer / 8 头 / 动作维 64 / V=8405；16 全局标量、13 职业双嵌入、场面/手牌/已打出集合、动作类型/源卡/目标卡/双侧别/掩码、bag 稀疏；0 泄漏；38 单测。
- watcher 在 v3 退出后 **06:44:03 自动启动** `python -m training.v77.train_v77 --epochs 3 --batch 512 --lr 2e-4 --wd 1e-4 --dropout 0.1 --tag v77-full --device cuda --val-shards 6 --patience 2 --grad-clip 1.0`；PID 30896（wrapper）。06:48 首个日志：**ep1 step200 loss 1.1848 nll 0.7424 v 0.6325 841 smp/s elapsed 122s**；按 ~841 smp/s 推算约 3.4h/epoch，3 epoch 约 10h+，**当前无完整 epoch/val，不能宣称效果**。
- 产物：`training/v77/{model_v77.py,encoding.py,build_data_v2.py,train_v77.py,data-v2/manifest.json,train-v77-full.log}`、`docs/v77-representation.md`。

## 5. 教师数据与 Reanalysis

- 教师分片 finalize：**34 npz / 4,423,063 examples / 57,004 局 / failed=0 / 泄漏审计 clean=true hits=0**。分布：score 36,000 局 raw 2,993,829 examples 2,496,632 软标签 1.0；mcts 21,000 局 raw 2,246,808 examples 1,926,204 软标签 0；lookahead 2 局 101（覆盖 0.8614）；uct-strong 2 局 126（覆盖 0.881）；greedy/v74sample 0。
- visit 软标签不可导出（exe 字符串扫描计数 0；JS 内部 MCTS n/q 未暴露）；native 采集后台 wave 25+ 仍在跑 raw，未来可再编码补充。
- 两库合计 **14,650,906 ≈ 14.65M**（教师 4.42M + scaling 10.23M），距 20M 缺口 **5,349,094 ≈ 5.35M**，未达成。
- Reanalysis 5000 样本（holdout 1000，CPU 2 线程）：R1/R2/R3 vLL 1.1634 / 1.8272 / 2.3937，Top1 0.5090 / 0.4940 / 0.5030，CE 1.5681 / 1.7834 / 1.8992。口径限制：npz 重建特征，vLL 不可直接对 v76 基线（0.5295/0.5215/0.5220），Top-1 找回 sweep 与 10M 全量未跑。
- 产物：`training/v77/data-teacher/manifest.json`、`training/v77/reanalysis-validate/v77-reanalysis-summary.json`、`docs/v77-teacher-data.md`。

## 6. PPO 动作头统一与在线闭环

- `training/v77/train/ppo_train.py` 重构为同构 IsoActorCritic（schema v77-ppo/2，stateFeatures 20 / actionFeatures 16 / HIDDEN 32），导出 JS 可加载权重；`v77-policy-bridge.mjs` + `v77-iso-test.mjs` **12/12**（argmax 12/12，logit max diff 5.73e-8，prob 2.21e-8，value 4.29e-8）。
- pilot round-001：600 局 / 11,317 决策 / 0 失败 / 87.4s / workers2；val CE 1.5276 / Top1 33.13% / valueMSE 0.0399 / clip 0.1224 / approxKL 0.0155；对 greedy 28.33% [23.01,34.34]、score 28.13% [21.85,33.03]、prev-gen 52.29% [45.37,57.91] → **gate reject，acceptedRef=null，未回灌 `src/v5/expert-weights.js`**。
- 弱项：quest-warlock 7.41%、starter-DH 19.35%、solo_7 28.57%、hist_053 36.67%、quest-druid 42.59%、warrior-egg 43.90%。下一步需扩大轮次/样本、弱项过采样，并可接教师蒸馏；HP 对手池接口已预留（`HP_OPPONENT`）。
- 产物：`training/v77/loop/{status.json,curve.json,weak-report.json}`、`training/v77/ablation/ablation.json`、`docs/v77-online-loop.md`。

## 7. 100M 续跑与 5190 看板

- 100M fast pipeline 5 个 HsSim 常驻未停：06:48 **79,071,370 局**（本轮起点约 67.97M 起已推进 11M+），rolling gps 约 559；750–800 gps 受 CPU 满载限制未达。剩余约 20.9M，ETA 约 10h。
- 5190 监控：已停旧 26860 listener，启动更新版 `scripts/monitor-server.mjs`（PID 34496，`.tmp/v76-monitor.pid`）；实测 `/api/live-policy`：
  - `hpFidelity`：grade B / replayConsistency 86.21 / fixtures 2 / failures 0 / steps 4936 / actions 42950 / scoreMAE 0.6459 / rankCorrelation 0.90924 / tokenSetReconciled true / updatedAt 2026-12-21T06:07:48+08:00；
  - `hpTraining`：available true / trajectories 19,263 / 6 个 weakDecks / latestVsHp 标识 hostPolicy=node（专家 sanity，非模型权重）；
  - `openAi`：subject 14m-v3best / 6 个 opponents（含 wins/games/winrate/elo）、Elo 与课程、limitations；
  - `l1.levels` L1 reject / L2 blocked / L3 not-started；`training100m` 79.07M / gps 559。
- `monitor-test` 96/96；`docs/v77-dashboard.md`。

## 8. 测试、构建与发布

- 回归：`v5-test.mjs` **130,987 passed / 0 failed**；`v65-test.mjs` **70/0**；`v75-eval-test.mjs --with-ppo` **42/0**；`v77-iso-test.mjs` **12/0**；`monitor-test.mjs` **96/96**。
- 构建：版本 bump **7.7.0**（`package.json` / `package-lock.json` / `src/v5/update.js`）；`npm run build` 成功（4m36s），`dist/index.html` 3.11kB、CSS 291.03kB、JS 6,519.74kB（gzip 1,114.13kB）。首次构建失败根因是 esbuild 临时目录访问被拒（用户 Temp 权限），改项目内 `.tmp` 为 TEMP 后成功，不是代码错误。
- 双视口 CDP：`v65-cdp-test.mjs` 更新版本断言到 v7.7，重跑 **26 通过 / 0 失败**（1440×900 + 390×844；首次 mobile 出现一次 `reading 'id'` 偶发 JS 异常，重跑 0 异常，记录为偶发竞态待观察）。
- 工作树提交/推送与 CI Release 由收尾步骤执行；不将 `.tmp`、第三方 AGPL 权重、数据 npz、180MB+ 轨迹与运行日志入库（`.gitignore` 已追加 v7.7 规则）。

## 9. 诚实局限与下一步（未达成项）

1. **HP 保真未到 A/S**：B 86.21%；S 与隐藏信息协议冲突；t5–t8 需 host 上一回合快照；非 temporal 5,074 残余待逐槽位清零；100–200 局全量重放与 C# 载荷编译未验证。
2. **HP 训练未达对局目标**：错位 15,665 条剔除导致干净集仅 3,571 例；模型闭环 6 套未跑（仅侧车 smoke）；24 局 83.33% 是专家 sanity 且 n=4/套；远未到 57 套×400 局或 >65.23% 锚点。
3. **开源 AI 样本不足**：每对手 192 局（目标 ≥1000），全部 sampleSufficient=false；14m-v3best 对 score 41.67% 弱；SabberStone/TavernLab 未接入。
4. **V77 训练刚启动**：仅 step200 观测，无 val/epoch；按 841 smp/s 需数小时；训练后需 holdout/L1 评测。
5. **数据 14.65M < 20M**：缺口 5.35M；visit 软标签不可导出；lookahead/uct 仅 2 局；reanalysis 仅 5000 样本且口径受限。
6. **PPO 仍 reject**：仅 1 轮 600 局 pilot，未回灌 JS 权重；弱项过采样/更大轮次未做。
7. **14M v3 未做对局强度验收**：离线 CE 0.3874 / Top-1 99.38% 不等于在线胜率；L1 仍 reject（旧候选），新权重未测。
8. **100M 未完成**：79.07M/100M，gps 559 未达 750–800；v3 结束后已释放 GPU/部分 CPU，需复测 gps。