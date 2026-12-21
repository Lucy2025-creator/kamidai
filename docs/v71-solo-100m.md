# v7.1 · SoloStone 隐藏信息训练 100M 局管线

> 目标：在真实 SoloStone / HsSim / SabberStoneCore 引擎上跑隐藏信息训练对局，累计冲 100,000,000 局；JS 自对弈不计入此口径。本文件记录架构、协议、采样率、性能基准、恢复机制、当前进度与局限。

## 1. 架构

```
scripts/v71-solo-train.mjs（常驻编排器，Node）
  ├─ 进程 1：HsSim.exe hidden --batch 2000 --workers 4
  ├─ 进程 2：HsSim.exe hidden --batch 2000 --workers 4
  └─ 每 wave 等全部进程结束 → 合并统计 → 原子写 state/status/ledger/daily → 下一 wave
```

- **真实对局**：调用已构建的 HsSim.exe `hidden` 子命令（SabberStoneCore 引擎），不经过 JS 引擎。
- **策略分项**：`mix` 模式下 3:1 greedy/random（批次序号 mod 4：0/1/2 greedy，3 random）；分项局数/决策/局面写入 `policyBreakdown`。可 `--policy greedy|random` 固定。
- **确定性 seed**：每批占用连续 seed 区间 `[start, start+batch-1]`；全局 `nextSeed` 单调推进，批次明细记录 seed 范围，续跑不重复计数。
- **观测样本流**：每批抽样 `obs-games` 局，按 `obs-step` 间隔保留决策；`truth` 不进流；分片写 `training/v71/solo/obs-stream/obs-<batchId>.jsonl`。

## 2. 隐藏信息合规口径

| 信息 | 处理 |
| --- | --- |
| 己方手牌 | 完整列出（规则公开信息） |
| 对手手牌 | 仅 `handCount`，不枚举内容 |
| 对手牌库 | 仅 `deckCount`，不输出牌序/内容 |
| 对手奥秘 | 仅 `secretCount`，不读取 cardId |
| 公开历史 | 双方已打出牌序列（`played`），公开可见 |
| truth 整包 | 不进入训练流；观测流校验脚本强制无 `truth/opponentTruth/hidden` 字段 |
| 牌池 | 显式 8 套原版职业套牌；过滤 test-/proof-/pool-/standard-/core-/death-knight- 前缀；不接入自创职业 |

泄漏校验：`node scripts/v71-solo-observe-check.mjs`，扫描 obs-stream 全部分片，对手手牌/牌库/奥秘字段任一出现即退出码 1。

## 3. 产物与账本

目录：`training/v71/solo/`

| 文件 | 内容 |
| --- | --- |
| `state.json` | 累计局数/决策/局面/nextSeed/分项/批次明细/waves（原子写 tmp+rename） |
| `status.json` | 面板口径：running、targetGames、cumGames/totalGames、gamesPerSec、workers/processes、elapsedSec、etaSec、checkpoint、decisionSamples、positionSamples、daily、failures、note |
| `ledger.json` | 权威 SoloStone 单列账本：historicalGames/newGames/totalGames、decisionSamples、positionSamples、daily、checkpoint、policyBreakdown、realEngine 标记 |
| `obs-stream/` | 公开观测 JSONL 分片（已剥离 truth） |
| `worker-<batchId>.json` | 各批次原始统计（对局数/决策/局面/胜负/失败/耗时） |
| `train.log` | 编排器运行日志（每 wave 一行 + 失败批次 stderr） |
| `pids.json` | 编排器 pid 与启动配置 |

**口径区分**：
- 历史基线：v6.7 `training/v67/ss-hidden-stats.json`（2,000 局 / 115,764 决策 / 33,353 局面）+ `ss-hidden-expanded-stats.json`（30,000 局 / 1,748,047 决策 / 503,708 局面），合计 **32,000 局**，单列 `historicalGames`，不计入本轮 `newGames`。
- 本轮新增：从独立计数器起算，写入 `newGames`；`totalGames = historicalGames + newGames`。

## 4. 性能基准（本机 24 核，与 B2 JS RL 10 worker 共享 CPU）

### 本轮生产实测（3 进程 × 4 worker = 12 线程，batch 2000，mix 3:1）

| 指标 | 数值 | 口径 |
| --- | --- | --- |
| 聚合稳态 mix | ≈ 485–490 g/s | 近 10 波滚动 `games/wallSeconds` |
| 单进程 greedy | ≈ 160–170 g/s（4 worker） | 争抢下进程内吞吐 |
| 单进程 random | ≈ 130–150 g/s（4 worker） | random 决策更多（≈81/局） |
| 决策/局面比（greedy） | ≈ 57.9k / 16.7k 每千局 | 决策=actions 之和，局面=turns 之和 |

> 早期在 B2 重负载下测得的保守基准：greedy 4 worker 92.1 g/s、8 worker 127.2 g/s、2×4 合计 175.4 g/s；2×4 在负载较轻阶段滚动可达 600+ g/s。当前以生产滚动速率为准，速率随 B2 训练相位波动。

### ETA 到 100M

| 稳态局/秒 | 预计耗时 | 折合天数 |
| --- | --- | --- |
| 490（当前 3×4 滚动） | 204,082 s | ≈ 2.4 天 |
| 175（早期重负载基准） | 571,429 s | ≈ 6.6 天 |
| 120（保守争抢） | 833,333 s | ≈ 9.6 天 |

> `status.json` 同时给出 `gamesPerSec`（近 10 波滚动，用于 ETA）、`sessionGamesPerSec`（会话均值，受开局启动稀释）与 `rollingGamesPerSec`。

### 并发取舍

- 现配置：3 进程 × 4 worker = 12 线程；相对 2×4（8 线程）有约 8% 提升，内存充裕（空闲约 8 GB）。
- 若 B2 重新吃满核数或内存吃紧，回退 `--processes 2 --workers 4`；2×6 同为 12 线程，争抢下收益不明确，未采用。

## 5. 采样率与磁盘投影

- 观测流：`obs-games=10`（每批 2000 局抽 10 局）、`obs-step=20`（抽样局内每 20 个决策保留 1 条）。
- 单条观测约 1.6 KiB；按 greedy 约 58 决策/局估算：每千局 ≈ 27–30 条留存记录，≈ 0.05 MiB。
- 实测每局约 0.037 KiB，100M 局投影 ≈ 3.7 GiB 观测流（不含原始对局明细）。
- 批次原始统计 `worker-*.json` 为轻量 JSON；旧分片可归档压缩后清理，不影响累计计数。

### 牌组理解摘要（deck-obs / deck-truth）

- 用途：供卡组理解/先验评测，与逐决策观测流分离。
- 公开文件 `training/v71/solo/deck-obs.jsonl`：每局一行，字段 `{gameId, heroId, opponentHeroId, opponentPlayed:[cardId…], turns}`；**不含**对手真值牌库。
- 真值目录 `training/v71/solo/deck-truth/deck-truth-<batchId>.jsonl`：仅评测时读取，每行 `{gameId, truthOppDeck:[30 cardIds]}`；不进入公开观测流。
- 采样率：`--deck-every 25`（默认），即每 25 局抽 1 局 ≈ 4%；可用环境变量 `SS_DECK_EVERY` 调整。
- 校验：`v71-solo-observe-check.mjs` 同时扫描 `deck-obs.jsonl`，出现真值字段（`truthOppDeck/truth/opponentDeck/opponentHand…`）即判泄漏；`deck-truth/` 为真值目录，豁免扫描。
- 体量：单行约 0.13–0.15 KiB；100M 局按 4% 抽样投影 ≈ 0.8–1.0 GiB（truth 单列）。

## 6. 恢复机制（断点续跑）

1. 每批完成后才写 `state.json`；单 wave 在途对局不计数，被杀后从该 wave 起点 seed 重跑（**不重复计数，代价是在途 wave 可能重算**）。
2. 重启默认 `--resume`：读 `state.json`，从 `nextSeed` 继续；`--no-resume` 忽略既有 state 重开计数器。
3. 停止：SIGTERM/SIGINT 完成当前 wave 后写盘退出；`pids.json` 记录编排器 pid。
4. 验证项（小批量 400 局）：计数累加、seed 区间不重叠、分项正确、SIGTERM 后无残留 HsSim 进程、观测流 0 泄漏。

## 7. 复现命令

```powershell
. .\.tmp\ss-env.ps1
# 常驻跑到 100M（默认 3 进程 × 4 worker，batch 2000）
node scripts/v71-solo-train.mjs

# 单 wave 验证
node scripts/v71-solo-train.mjs --once --batch 2000 --processes 3 --workers 4

# 自定义并发/策略
node scripts/v71-solo-train.mjs --processes 3 --workers 4 --policy mix
```

环境变量：`SS_PROCESSES / SS_WORKERS / SS_BATCH / SS_TARGET / SS_OBS_GAMES / SS_OBS_STEP / SS_DECK_EVERY / SS_POLICY`。

## 8. 局限与“谁在训练”

- **驱动策略不是最终模型**：当前对局由 C# greedy/random 策略在引擎内选牌；模型权重（expert-weights）未逐决策驱动 SoloStone。观测样本回流用于牌组先验/校准与后续价值网训练。
- **无后验确定化**：隐藏信息博弈未做 determinization/信念采样；观测为公开 20 维口径。
- **牌池覆盖有限**：当前 8 套牌覆盖 4 个职业；扩展全 11 职业套牌是后续工作。
- **引擎差**：样本产生于 SabberStoneCore 规则引擎，与 JS 引擎结算可能存在差异。
- **B2 共用 CPU**：本管线与 JS RL 训练共享 24 核；起步 8 线程，主控可按占用协调扩缩。

## 9. 当前进度（100M 已收官）

> 收官时间：2026-12-21 08:04:04 UTC（本地 16:04）；权威账本 `training/v71/solo/ledger.json`，里程碑 `training/v78-100m-milestone.json`。

- **总对局**：100,000,000 / 100,000,000（历史基线 32,000 + 本轮新增 99,968,000），`running=false`，`remainingGames=0`，`completedAt=2026-12-21T08:04:04.221Z`。
- **样本累计**：决策 3,990,947,695；局面 1,178,394,273；牌组摘要 2,639,704；账本累计 failures 131。
- **策略分项**：greedy 65,996,900 局 / random 156,100 局 / onpolicy 33,815,000 局。
- **收官管线**：v74-fast-native（C# 原生 HsSim hidden 自对弈，5 进程 × 4 线程，batch 16000，371 波）；生产滚动 608.3 g/s；会话内 27,808,630 局，胜率 0.5365（95% CI 0.5363–0.5366），熵 1.8976，策略损失 1.896。
- **进程退出**：编排 node PID 41784 与 5 个 HsSim 子进程于 08:04:04Z 全部退出；08:05:18Z 复核残留匹配进程 0。受保护常驻训练进程未停。
- **空闲 gps 复测**：`scripts/v71-bench.mjs` 两次 300 局，JS 引擎 190.1 / 189.4 g/s（均值 189.75）；该口径为单线程 node JS 引擎参考基准，不等于 C# 原生生产 gps（608.3）。
- **隐藏信息合规**：协议口径 0 泄漏（HsSim hidden 模式，特征仅公开观测 + 己方手牌，truth/对手隐藏信息不进任何落盘记录）。本轮 fast 管线仅落聚合统计、无逐局观测分片，未产生可扫描记录；后续若落盘观测流，须重跑 §2 的 observe-check 扫描后再记扫描通过。
- 历史基线：32,000 局（v6.7）/ 决策 1,863,811 / 局面 537,061。
- 观测流：每局约 0.037 KiB，100M 局投影 ≈ 3.7 GiB；采样口径 obs-games=10 / obs-step=20。
- 牌组摘要：deck-obs 公开流 + deck-truth 真值单列，≈4% 抽样；计数见 `deckSamples`。
- 实时/最终数字以 `training/v71/solo/status.json`、`ledger.json` 与里程碑 JSON 为准。
