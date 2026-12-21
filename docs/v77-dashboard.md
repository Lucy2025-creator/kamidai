# v7.7 监控看板（5190 · live-policy 聚合）

> 本页描述 5190 面板在 v7.7 阶段新增/聚合的字段、数据源与当前状态。数值以 `/api/live-policy` 实时返回为准；缺失文件一律降级为 `not-available` / `null` / 空数组，不伪造。
> 关联文档：`docs/v77-l1-root-cause.md`、`docs/v77-online-loop.md`、`docs/v77-representation.md`、`docs/v76-14m-full-training.md`。

## 1. 接口字段清单（`/api/live-policy`）

| 字段 | 数据源（容错路径） | 内容 | 当前状态 |
| --- | --- | --- | --- |
| `v76.runs` | `training/v75/scaling/result-14m-full*.json` + 对应 `.log`/`.pid` | v1/v2/v3 三代训练：`status / alive / pid / tag / params / 样本 / epochs / batch / lr / best / noImp / curve[] / live` | v1 completed；v2 aborted-diverged；v3 running |
| `l1.rounds` | `training/v75/eval/l1/curve.json` | 每轮权重、局数、胜负、胜率、Wilson 95% CI、配对 bootstrap Δ 与 CI95、符号检验、gate 判定与归因 | 2 轮，均 reject |
| `l1.levels` | 由 rounds 聚合 | L1 候选 vs v6.5 锚点；**L2 满血 HP 对局门禁**；**L3 理解力 vs HP** | L1 reject；L2 blocked；L3 not-started |
| `training100m` | `training/v71/solo/status.json` | 目标 100M、累计局数、剩余局数、滚动 gps、session gps、ETA、workers/processes、updatedAt | 见下方实时摘要 |
| `hpFidelity` | `training/v77/hp-fidelity/summary.json` | `grade / replayConsistency / fixtures / failures / updatedAt` | 文件未产出 → `available=false`，字段 null |
| `hpTraining` | `training/v77/hp-train/summary.json` | `trajectories / weakDecks[{id,winrate,games,wins}] / latestVsHp` | 文件未产出 → `available=false`，`weakDecks=[]` |
| `openAi` | `training/v77/open-eval/summary.json` | `opponents[{id,wins,games,winrate,wilsonCI,elo}]` | 文件未产出 → `available=false`，`opponents=[]` |
| `gpu` | 既有 `training/v74/env/gpu-accel.json` | 设备/利用率/显存；无采样样本时 `utilizationPct/vramUsedMb=null` | 真实值，未采样不伪造 |

## 2. 门禁语义（L1 / L2 / L3）

- **L1 · 候选 vs v6.5 锚点**：离线/原生对局胜率门禁。当前两轮：
  - `14m-1m-e1`：1104 局 473/631，胜率 42.84%，Wilson [0.3995, 0.4578]，bootstrap Δ −0.1431 [−0.2011, −0.0833]，reject。
  - `14m-full-best`：1104 局 477/627，胜率 43.21%，Wilson [0.4031, 0.4615]，bootstrap Δ −0.1359 [−0.1920, −0.0779]，符号检验 477 胜 / 627 负，reject。
- **L2 · 满血 HP 对局门禁**：未跑。阻塞原因——L1 尚未通过，无候选权重进入 HP 对局评估。
- **L3 · 理解力 vs HP**：未跑。需先通过 L1/L2。

## 3. 100M 常驻训练（`training100m`）

- 目标 `targetGames=100,000,000`；累计局数、滚动 gps、ETA 由 `training/v71/solo/status.json` 实时读取；`running` 取文件 `running` 标志。
- 口径：这是 100M 常驻自对弈训练进度，不等于在线对局强度；L1/L2/L3 门禁结果见第 2 节。

## 4. v7.6 三代训练状态（`v76.runs`）

| 代 | tag | 状态 | 说明 |
| --- | --- | --- | --- |
| v1 | `14m-full` | completed | 早停 ep3，best=ep1（CE 0.3761 / Top-1 0.9735 / typeCE 0.0247 / typeTop1 0.9911 / vLL 0.4742）；ep3 策略 CE 爆炸过拟合 |
| v2 | `14m-full-v2` | aborted-diverged | ep1 未完成即发散（trainLoss 0.8774→4.5746→112.47），无 val/checkpoint；证据 `v2-divergence.json` |
| v3 | `14m-full-v3` | running | 10.23M 决策 / 117 分片；lr 5e-5、wd 0.05、policySmooth 0.1、zLoss 1e-4、dropout 0.15、aux 0.4/0.05/0.02；ep1 进行中，尚无 val |

## 5. 监控实现与校验

- 后端：`scripts/monitor-server.mjs`（`buildHpFidelity / buildHpTraining / buildOpenAi` 容错读取；`buildL1Gates` 补 L2/L3 等级名称）。
- 前端：`monitor/progress.js` `renderL1Gates`（100M 进度、L1 轮次、L2/L3、HP 保真、HP 训练弱项、开源 AI 对手）；`monitor/index.html` `#v76Gates` 区块；`monitor/style.css` 门禁配色。
- 测试：`scripts/monitor-test.mjs`，覆盖三代 run、L1/L2/L3 结构与等级名称、100M 目标/局数/吞吐、hpFidelity/hpTraining/openAi 字段与容错；`node --check` 全过，测试 **96/96** 通过。
- 重启：仅重启 monitor-server 自身；未停 v3/fast pipeline/watchdog，未改训练/评测脚本，未 push。

## 6. 未完成项 / 待补

- `hp-fidelity / hp-train / open-eval` 三份 summary 尚未产出；对应字段在面板显示「未产出（not-available）」。文件落盘后由既有读取路径自动填充，无需改后端。
- L2（满血 HP 对局）、L3（理解力 vs HP）对局尚未开展；阻塞于 L1 未通过。
- 现有 v77 原生对局产物在 `training/v77/l1-root/`（vs 本地复刻 GreedyPolicy，非 v6.5 锚点/HP），口径与 L1 门禁不同，未并入 `openAi` 字段。

> v7.8 阶段看板字段（HP 目标 A、HP 闭环真实胜率、V77 训练 epoch/val、开源 AI ≥1000 局进度、数据 14.65M→20M、100M + fast pipeline）见 [`docs/v78-dashboard.md`](v78-dashboard.md)。
