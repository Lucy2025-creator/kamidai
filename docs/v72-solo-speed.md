# v72 SoloStone 隐藏信息训练速度优化报告

> 结论先行：在**不改变对局行为与采样口径**的前提下，把 HsSim 从「每 wave 重新拉起进程」改为「`serve` 常驻进程跨批复用 CardDB/卡组/序列化器」，并启用 Server GC + Concurrent GC + Tiered PGO。隔离对照下 3×4 吞吐从 **452.8 gps / 2.208 ms·局⁻¹** 提升到 **922.7 gps / 1.084 ms·局⁻¹**（≈2.04×；暖波次 1275 gps）；cutover 后近独占观测 **2861 gps**。等价验收 800 局（greedy/random 各 400）**逐局/逐行 diff = 0**，独立观测 **0 泄漏**。100M 后台任务已由优化版接管，累计局数从 7,257,000 连续续跑，`failures=0`。

## 1. 基线配置与实测

环境：Windows，Intel Ultra 9 275HX（24 逻辑处理器），可用内存约 8–10GB，.NET SDK 10.0.402，net10.0 框架依赖；测试期间有 python / qemu / node RL / HsBench 评测等子任务并存。

| 项 | 基线值 |
| --- | --- |
| 编排 | 3 进程 × 4 worker，batch 2000，mix 3:1 greedy/random，8 套牌，hidden 模式 |
| 进程模型 | 每 wave 重新拉起 HsSim.exe，进程退出后下一批重启 |
| GC | Workstation GC（默认） |
| 隔离对照吞吐 | **452.8 gps**（12,000 局 / 26.502s） |
| 单局墙钟 | **2.208 ms·局⁻¹**，平均 wave 13.251s |
| 生产滚动速率 | 682.4 gps（旧编排器 status.json） |
| 冷启动探针 | 单局进程墙钟 2.813 / 2.966 / 2.931s（含进程拉起、Cards 静态初始化、冷 JIT） |

证据：`training/v72/speed/baseline/bench-result.json`、`training/v72/speed/baseline/startup-probe.json`、`training/v72/speed/baseline/exe-frozen/`（冻结的旧二进制）。

### 热点分解（SS_PROFILE 分区计时，18,000 局 / 1,228,235 决策，多线程累计）

| 分区 | 累计 ms | ms·局⁻¹ | 占比 | 说明 |
| --- | ---: | ---: | ---: | --- |
| process | 139,113.4 | 7.728 | 63.0% | 引擎任务推进 / 结算（SabberStoneCore Process） |
| gameCreate | 35,524.2 | 1.974 | 16.1% | Game 构造、洗牌、卡组实体生成 |
| legal | 23,354.8 | 1.297 | 10.6% | 合法动作生成 |
| decide | 1,232.8 | 0.069 | 0.56% | greedy/random 策略评分 |
| obsJson | 402.3 | 0.022 | 0.18% | 抽样局公开观测 JSON 序列化 |
| specBuild | 3.8 | ≈0.0002 | <0.01% | 批次套牌 / seed 规格构造 |

热点集中在引擎内部（process/gameCreate/legal），本次未做语义改写；编排器复用、分配消减、GC 为主要收益杠杆。

## 2. 不降质量的优化项与收益

### 2.1 持久 worker 复用（主收益）
- 新增 `serve` 子命令：HsSim 单进程内跨批处理；CardDB、卡组列表、JsonSerializer 每进程只初始化一次。
- 编排器经 stdin/stdout 逐批喂任务，批次边界、seed 区间、断点续跑口径与 v71 完全一致。
- 消除了每批进程拉起 + Cards 重复加载 + 冷 JIT 重复成本；常驻后冷启动只发生一次。

### 2.2 减少重复分配 / 热路径开销
- 未抽样局不再构造公开观测 / truth 大对象（greedy/random 决策不读 obs）；抽样局观测构造与序列化口径逐字段保持不变。
- 复用随机数与集合；热路径调试/统计开销关闭（`SS_PROFILE` 默认零开销）。
- 观测 / 牌组 / 统计文件按批落盘；抽样比例未改。

### 2.3 .NET 运行配置
- `System.GC.Server=true`、`System.GC.Concurrent=true`（部署于 `.tmp/hssim-opt/.../HsSim.runtimeconfig.json`；Workstation 变体存 `speed/HsSim.runtimeconfig.workstation.json`）。
- 编排器环境注入 `DOTNET_TieredPGO=1`。
- **ReadyToRun / AOT**：本机离线 NuGet 无法下载 crossgen2 / RID runtime 包（缓存访问被拒绝 + 网络受限），R2R 发布失败；按要求回退到运行时配置并实测，未做长时间 AOT 尝试。

### 2.4 并行度实测（同机并存条件）

| 配置 | 总 gps | 单局 ms | 暖波次 gps | 备注 |
| --- | ---: | ---: | ---: | --- |
| 3×4 Workstation GC（serve） | 685.7 | 1.458 | 896.9 | |
| 3×4 **Server GC**（serve） | **922.7** | **1.084** | **1275.4** | cutover 采用 |
| 2×4 Server GC | 716.9 | 1.395 | 1074.0 | |
| 4×4 Server GC | 1047.7 | 0.955 | 1735.4 | 16 线程，会挤占其它子任务 |

- 内存：Server GC 下每个常驻 HsSim 约 **294–369MB**，3 进程合计约 1.0–1.1GB。
- 选择 **3×4**：与生产原 footprint（12 线程）一致，给并存子任务留头；4×4 吞吐更高，若后续机器可让出更多核可再切。

证据目录：`training/v72/speed/serve-3x4/`、`serve-3x4-server/`、`serve-2x4-server/`、`serve-4x4-server/`、`sample-*.csv`。

## 3. 质量等价验收

方法：同一组固定 seed、同一 8 套牌，greedy / random 分别在基线与优化版独立完整对局；逐局对比 `winner / turns / actions / playedCards / failure`，逐行按 `gameId + decisionIndex` 对比公开观测与牌组摘要 JSON。

| 策略 | 局数 | 对局 diff | 观测 diff | 牌组摘要 diff | 失败 |
| --- | ---: | ---: | ---: | ---: | ---: |
| greedy | 400 | 0 | 0 | 0 | 0 |
| random | 400 | 0 | 0 | 0 | 0 |
| **合计** | **800** | **0** | **0** | **0** | **0** |

- 泄漏检查：独立 obs 剥离 truth 后 **1676 条，0 泄漏**（`scripts/v71-solo-observe-check.mjs`；本地复现 `speed/leak-check-local.mjs`）。正式 `deck-obs.jsonl` 同时通过 0 泄漏扫描。
- 采样口径未变：公开观测抽样、truth 不进公开流、4% 牌组摘要口径均保持；本次未改变任何采样率。

证据：`training/v72/speed/equiv/equiv-report.json`、`training/v72/speed/equiv/obs-check/`。

## 4. 100M 后台任务 cutover

### 4.1 切前快照（旧编排器 pid 7896）
- `cumGames=7,257,000`，`nextSeed=7,257,001`，`failures=0`，300 批次。
- 备份：`training/v72/speed/pre-cutover/`、`training/v72/speed/backup/v71-solo-train.mjs`。

### 4.2 优雅停止与重启
- 对旧编排器 **SIGTERM** 优雅停止，等待当前 wave / 子进程退出并写完 state；**未使用 kill -9**。
- 启动优化版：`node scripts/v72-solo-persist.mjs --resume --processes 3 --workers 4 --batch 2000`。
- 新编排器 **pid 37588**；常驻子进程 **2620 / 5244 / 28404**；日志 `.tmp/solo-v72.out.log` / `.tmp/solo-v72.err.log`。

### 4.3 连续性核对
- 累计局数从 7,257,000 继续增长；`nextSeed` 连续不重不漏；`failures` 保持 0。
- 批次 seed 区间 `[startSeed, startSeed+batch-1]` 与 v71 编排器一致；state/ledger/status/pids 格式兼容。

### 4.4 切后观测快照（最新）
| 项 | 值 |
| --- | --- |
| cumGames | 7,911,000（total 7,943,000，含历史 32,000） |
| nextSeed | 7,911,001 |
| 滚动速率 | 3273.5 gps |
| ETA | 28,132s ≈ **7.81h** |
| failures | 0 |

## 5. ETA 重算（目标 100,000,000）

| 口径 | gps | 剩余局数 | ETA |
| --- | ---: | ---: | ---: |
| 基线 452.8 | 452.8 | 92,089,000 | ≈203,377s ≈ 56.5h |
| 并存对照优化版 922.7 | 922.7 | 92,089,000 | ≈99,804s ≈ 27.7h |
| 切后近独占观测 3273.5 | 3273.5 | 92,089,000 | ≈28,132s ≈ 7.81h |

> 近独占观测速率偏高；与其它子任务并存时，以 **922.7 gps** 为保守规划口径。

## 6. 改动文件清单

**C#（`third_party/SoloStone/sim/HsSim/`）**
- `ProfileTimer.cs`（新增：`SS_PROFILE` 分区计时，默认零开销）
- `HiddenRunner.cs`（热路径跳过未抽样局观测构造；分区计时；`RecordsOut` 验收导出）
- `Program.cs`（新增 `serve` 常驻批量协议；`records-out`；profile 汇总）
- `.tmp/hssim-opt/.../HsSim.runtimeconfig.json`（Server GC + Concurrent GC）

**Node**
- `scripts/v72-solo-persist.mjs`（新增：常驻 worker 编排器，兼容 `--resume` 断点续跑）

**产物**
- `training/v72/speed/`（基准 / 等价 / serve 结果、对比与采样脚本、备份、切前快照、`report.json`）

**未改动**：monitor 前端、expert-weights.js、README、package.json、训练账本生成器、deck、RL、HsBench 目录；未 commit / push。

## 7. 剩余瓶颈与局限

- 引擎内部 `process`（约 63%）/ `gameCreate`（约 16%）/ `legal`（约 11%）是主要耗时；本轮未做语义改写以避免行为差异。
- 基准与优化对照期间存在并发负载，绝对 gps 有抖动；报告同时给出并存对照与切后观测值。
- 分区计时仅在 `SS_PROFILE=1` 时累计，生产运行默认关闭。
- 等价验收覆盖 greedy/random 各 400 局；oracle/model 桥接路径不在训练 mix 内，未纳入本轮对照。
- R2R/AOT 在本机离线 NuGet 条件下不可用；后续若恢复 SDK 包，可再验证 ReadyToRun 对常驻进程冷启动的边际收益。
