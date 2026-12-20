# KAMIDAI v7.4.0 交付报告（2026-12-20）

> 本报告所有数字来自实际运行/落盘 JSON；未达标与阻塞项在末节如实列出，不伪造战绩或强度。

## 1. 在线策略分布 SoloStone RL（G）与 100M 续跑
- **管线切换已实际执行**：旧 `v72-greedy-random-3:1` 编排器（pid 37588）在 `newGames=66,153,000 / totalGames=66,185,000 / nextSeed=66,153,001` 停止（2026-12-20 21:15 CST）；新 `scripts/v74-solo-onpolicy.mjs`（pid 36704，`--resume`）接管，使用真实 SoloStone `HsSim.exe hidden --bridge`，剩余局数由 on-policy 在线策略分布续跑。
- **实时进度（22:55 CST）**：`totalGames=66,199,882 / 100,000,000`，`remaining=33,800,118`，on-policy **14,882 局 / 405,053 决策**，吞吐 **3.89 gps**，failures=0。剩余约 33.8M 局需继续运行（on-policy 单局即时更新比旧管线 2600 gps 慢约 600 倍，属设计取舍）。
- **在线策略分布**（`src/v5/v74-policy.js` + `scripts/v74-{live-core,live-common,policy-live}`）：
  - 合法动作概率分布 softmax + 温度 + Dirichlet(0.15) + 熵正则 0.02，KL 锚定参考策略；终局 ±1 + 逐步塑形（boardHp/cardDiff/tempo 权重 0.3）；
  - 每局即时更新 actor-critic（policy CE + KL + value MSE，replay 16）；单局更新均耗约 9–13ms；
  - 400 局主实验：14,842 决策、3.33 gps，greedy eval 0.10 → 0.1667（+6.67pp，60 局 CI [0.093,0.280]）；但后续 60 局 eval 约 0.0333–0.0833，recent100 胜率约 0.04–0.08（早期曲线上升但**强度仍弱、CI 宽**）；
  - 测试 `scripts/v74-policy-live-test.mjs` **8/8 PASS**（概率和=1、权重更新、KL 锚定、隐藏信息 0 泄漏、事件 schema、训练步 <300ms、端到端 4 局 <30s）。
- **每局事件/曲线/模型**：`training/v74/live-policy/{status.json,curve.json,model.json,events.jsonl(运行时大文件 gitignore),ablation.json,run-summary.json,test.json}`。

## 2. 已打完对局 Reanalysis 双轨（F）
- 旧 100M 管线审计：可关联动作 0 / 局结果 0 / 策略目标 0（旧管线未保存可再分析动作目标）；新 schema `training/v74/reanalysis/dataset-v74.jsonl`（100 局 / 6089 条，0 泄漏，校验 0 问题，17.5MB 不入库）。
- 300 状态（240 train / 60 holdout）三轮（搜索预算 8→12→16、世界线 1→2、rollout 4→5，总计约 12–16s CPU）：
  - Top-1 **0.300 → 0.333 → 0.400**；CE **1.3174 → 1.3096 → 1.3125**；value logloss **0.1678 → 0.1696 → 0.1714**；教师一致率 **0.69 → 0.81**；教师间 KL 1.608 → 0.059。
  - 权重 `training/v74/reanalysis/weights-round{1,2,3}.json`（已验证可 deserialize 前向，32 层策略头）；JS 门禁 vs greedy/score 三轮胜率 0.000（小样本对照，非部署强度）。
- 测试 `scripts/v74-reanalysis-test.mjs` 恢复后全项 PASS。

## 3. GPU 真正加速（B1）
- **CUDA torch 2.10.0+cu128 已安装并验证**：SJTU 镜像分 342 块（8MB/块）下载，逐块校验重组 2,867,409,626 字节（zip 完整 11,756 条目），解压到 `.tmp/torch-cuda-venv`；`torch.cuda.is_available()=True`，`NVIDIA GeForce RTX 5080 Laptop GPU`，sm_120，`torch.version.cuda=12.8`。
- `training/v74/gpu/cuda_bench.py` 实测（`training/v74/gpu/cuda-bench-result.json`）：
  - 推理（batch2048/hidden256）：CPU 1.82M vs CUDA **13.99M obs/s = 7.68×**；
  - 训练（batch1024/hidden256）：CPU 0.232M vs CUDA fp32 **0.437M = 1.88×**；AMP fp16 0.308M = 1.33×；
  - 持续大负载（batch32768/hidden1024 AMP，800 步）：4.50M samples/s，**GPU 利用率均值 82.64% / 峰值 87%**，显存峰值 2178MiB。
- 早先 ONNX Runtime DirectML 路径保留：`.tmp/ort-dml-venv` 前向 0.2225ms / 4493 obs/s vs CPU 3486 obs/s = **1.289×**，DML 利用率均值 4.75%（小 MLP kernel 小）。
- **边界**：在线产线 pid 36704 仍走 Node 纯 JS MLP（3.9 gps，未切 Python CUDA 侧车）；CUDA 当前用于离线/批量推理与训练基准；系统仍未装 CUDA toolkit/nvcc（wheel 自带运行库足够）。

## 4. 强制强对手与 HP 保真（B2）
- 新接入真实强对手：**lookahead** 2-ply minimax（vs greedy 256 局 221–35 = **86.33%**，2.98ms/决策；vs uct 69.53%）；**uct-strong** UCB1+MCTS（vs greedy 256 局 220–36 = **85.94%**，17.41ms/决策；vs lookahead 30.47%），0 失败/非法/超时。
- HP 桥接补公开事实层并走上游 EOT mask：**保真定级 B**（重放一致率 **74.58% @118 步 / 66.33% @300 步**；A 需 90%、S 95%）；57 套镜像 × 400 局 = **22,800 局 complete**：**65.23%**，Wilson 95% CI **[64.61%, 65.84%]**，先手 67.44% / 后手 63.02%，HP 决策占比 49.01%（865,464/1,765,992），fallback/超时/非法/崩溃 0/0/0/0。
- 弱套牌：quest-druid 41%、quest-warlock 44%、warrior-egg 50%、hist_053 54%、solo_7 55%、starter-demonhunter 55%。**未达 75–80%、CI 下界未 >70%**；旧 B- 92.54% 确认为信息受损虚高；A/S 前不宣称战胜满血 HP。

## 5. 全操作覆盖与每操作胜率（C）
- 源码枚举 6 主枚举 51 成员：OptionType 3、ChoiceType 4、ChoiceAction 15、PlayerTaskType 11、DecisionKind 6、TargetingType 12；已映射 33 / 待补 14 / 哨兵 4（归类覆盖率 100%）。
- 35 操作目录：covered 9 / partial 12 / **missing 12** / rule 2。
- 新增 `src/v5/v74-action-space.js` 统一候选 `{id,type,label,score,winrate,depth,latencyMs,legal,reason,taskType}`；`expert.js` 回填；sidecar `scoreAction` 扩 16 任务类型。
- 测试 `scripts/v74-action-coverage.mjs` **6/6 PASS**，v5 内核 130,987 passed / 0 failed。
- missing 12：discover、adapt、kazakus、tracking、glimmerroot、buildabeast、spell-random、put-secret-choice、titan、dredge、old-god、choose-suspended。

## 6. 炉石卡组代码（D）
- `src/v5/deck-code.js` + `scripts/v74_deck_code.py` + `scripts/v74-deckcode-test.mjs` + `src/v5/V5Modes.jsx` BuilderPanel（导入报告/曲线/导出）。
- 测试 **221 passed / 0 failed**：57 套真实代码样本、JS/Python 交叉一致、Sideboard round-trip、6 类错误输入。

## 7. 只读类炉石盒子助手 `assistant/`（E）
- 13 文件独立服务端口 5195：`server.mjs`、`recognize.py`、`lib/{recognize,weights,action-space}.mjs`、`public/{index.html,app.js,style.css}`、`samples/board-{trade,aggro}.png`、`test.mjs`、`shot.mjs`。
- 只读不操作静态扫描 0 命中、隐藏信息 0 泄漏；输出后验 Top-10/30 张、熵、胜率+CI、候选 score/winrate/depth/latencyMs、斩杀/威胁/节奏/手牌概率、权重热切换/版本。
- 测试 **27/27 PASS**；截图 `docs/shots/assistant-{desktop,mobile}.png`。局限：无 OCR、合成样例、搜索深度 1、特殊操作 legal:false。

## 8. 规划/理论评估（A）与传说验收/天梯（I2）
- 文档 `docs/v74-improvement-plan.md`（18 条 P0–P2）、`docs/v74-learning-route-review.md`（R1–R6）、`docs/v74-100m-and-reanalysis.md`、`training/v74/route-review.json`。
- `docs/v74-ladder-mastery.md` + `training/v74/ladder/`：453 套牌（standard 300 / wild 153，11 职业，四路对策模板）、L1–L4 代理验收（L1 要求 >50 套×200–400 局 75–80%、CI 下界>70%；当前 HP L1 实测 65.23% 未过）、PFSP 计划、小基线 28 套×16 局 greedy 0.50/random 0.9375。传说前 100/登顶未实机验证，仅合规只读助手建议。

## 9. 5190 监控面板（H）
- `GET /api/live-policy` 返回 status/curve/ablation/gpu/reanalysis/events[:limit]/stats/files；前端进步追踪区含总对局/吞吐/更新耗时/滚动胜率 CI/熵/loss/评估 Δ/两张 Canvas 曲线/最近 30 局逐局表/消融/GPU/双轨/reanalysis 三轮表。
- 测试 `scripts/monitor-test.mjs` **85/85 PASS**；截图 `docs/shots/progress-live-{desktop-1440x900,mobile-390x844}.png` 零溢出；5190 端点实测 200。

## 10. 全流程验证
- `vite build` 成功（dist 7.4.0）。
- 双视口 CDP `scripts/v65-cdp-test.mjs` **26 通过 / 0 失败**。
- 测试汇总：policy-live 8/8、action-coverage 6/6、monitor 85/85、deckcode 221/0、assistant 27/27、reanalysis PASS、ladder PASS、CDP 26/0。
- 版本：`package.json` / `package-lock.json` / `src/v5/update.js` = **7.4.0**；`README.md` 含 v7.4 表与 GPU 最终实测。

## 11. 未达标 / 阻塞（如实）
1. **100M 未跑完**：66,199,882 / 100,000,000，剩 33,800,118 局；on-policy 3.89 gps 需继续后台运行。
2. **HP 未达 S/A 保真、未达 75–80% 胜率**：B 级重放 74.58%/66.33%；65.23% CI [64.61,65.84]；52 套特化不可核实，卡池版本未审计。
3. **GPU**：CUDA 已真实可用并实测高占用（大负载均值 82.64%），但在线产线仍纯 JS MLP；DML 小模型仅 1.289×/4.75%。
4. **12 个特殊操作 missing**（缺夹具/两步选择桥接）。
5. **助手**：合成样例、无真实客户端 OCR；**传说前 100/登顶**未实机（合规边界，不自动操作排位）。
6. **Reanalysis 教师模型弱**：VS greedy/score 门禁 0%，仅作离线目标迭代证据。