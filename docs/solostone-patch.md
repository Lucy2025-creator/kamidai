# SoloStone 性能补丁说明（KAMIDAI v6.5 第三批交付）

> 对象：`third_party/SoloStone`（开源 AGPL-3.0，引擎为修改版 SabberStone，C# / .NET 10）。
> 补丁形式：源码内直接改动 + 统一 diff 归档 `third_party/SoloStone/solostone-kamidai.patch`；原始解压副本保留在 `.tmp/SoloStone-orig` 便于回退与重新生成 diff。
> 所有数字为本机实测，可复跑命令见文末与 `training/solostone/bench-summary.json`。

## 1. 改动文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `sim/HsSim/BatchRunner.cs` | 新增 | 进程内多局批量对局循环、紧凑 JSONL 记录、并行调度、样本统计 |
| `sim/HsSim/GreedyPolicy.cs` | 新增 | 贪心策略：斩杀优先 → 出牌/场面价值 → 有利交换 → 打脸 → 英雄技能；不克隆局面、不做深度搜索 |
| `sim/HsSim/Program.cs` | 修改 | 新增 `batch` 子命令；`--light` 作为布尔开关纳入既有 Options 解析；**未改动** `sim` / `goldens` / `fuzz` / `replay` 原有记录与校验语义 |
| `sim/HsSim/HsSim.csproj` | 未改 | 新文件位于 HsSim 目录内，走 SDK 默认编译项，无需显式 Compile 引用 |

补丁 diff：`third_party/SoloStone/solostone-kamidai.patch`（`git diff --no-index` 生成，3 个文件，+307 行）。

## 2. 新增 `batch` 子命令

```text
dotnet HsSim.dll batch --suite classic --games 500 --seeds 0..499 \
  --policy greedy --workers 8 --light --out games.jsonl
```

| 参数 | 默认 | 说明 |
|---|---|---|
| `--suite` | `classic` | 内置套件：`classic` / `modern` / `core-reprints` / `core-2026` / `standard-spike1` / `standard-batch-1` / `death-knight-v1` / `offline-standard-pools-v1`（受源码引擎开关约束） |
| `--decks` | 空 | 逗号分隔的自定义套牌 id 列表，覆盖 suite 内默认牌表 |
| `--games N` | `64` | 随机配对模式下的对局数 |
| `--seeds A..B` | `0..0` | 种子区间；随机配对时实际种子 = 起点 + 局序号 |
| `--policy` | `greedy` | `greedy` / `random` / `first`（原 `sim` 路径仍只接受 `random` / `first`） |
| `--workers W` | `4` | `Parallel.ForEach` 最大并行度 |
| `--light` | 关 | 关闭逐局哈希/深校验：不记录 `legalShas`/决策轨迹，`Finish` 不再计算历史/决策/状态指纹 |
| `--pairs` | `random` | `random` 随机配对；`ordered` 全部两两配对 × 种子区间 |
| `--out` | 空 | 紧凑 JSONL 输出路径；不传则逐局写到 stdout |

每条输出记录字段：`id, suite, player, opponent, seed, policy, winner(1/2/0), turns, actions, playedCards, cards(最多 24 个卡牌 id), failure`。**不含** `legalShas`、`decisionsSha`、`historySha`、`stateSha` 等大字段。

## 3. 瓶颈定位（基于源码与实测）

原始 `sim` 路径为**单进程串行** `foreach`，每局与每步的主要开销：

1. **逐步合法任务哈希**（`Simulation.Run`）：每步构造 `TaskKey` 数组 → `Canonical.Value` JSON 序列化 → SHA256 得 `legalSha`，并写入 `record.LegalShas`。
2. **逐步决策轨迹序列化**（`Canonical.CaptureDecision`）：每步经 `PowerOptionsBuilder.AllOptions` 组装选项/选择包，再把 options/choices 序列化成 JSON 追加到 `DecisionTrace`。
3. **每局收尾三重指纹**（`Simulation.Finish`）：`History`（整段 PowerHistory + 决策轨迹 JSON）、`DecisionsSha`（决策轨迹 JSON）、`StateSha`（全部实体规范化 JSON）分别序列化并哈希。
4. **大字段 JSON 输出**：原 `sim` 每局写出一条含上述全部字段的完整 JSON（实测 classic 单局约 8 KB，640 局 4.94 MB）。
5. **Clone 深拷贝**：仅在 fuzz 克隆探针（`ClonePoints`）触发；常规 `sim`/批量对局**不在每步克隆**，不是本路径热点。
6. **引擎/卡牌数据**：注册表与卡池为惰性全局加载，批量循环内不重复初始化；本补丁保留这一行为。

实测拆分（64 局 greedy，8 线程）：开启 `Finish` 指纹 0.628 s，`--light` 0.439 s，即收尾指纹约占 30% 墙钟；逐步 `legalSha`/决策轨迹序列化在 `--light` 下一并跳过。

## 4. 优化手段

- **进程内多局循环**：引擎/卡池只初始化一次，局与局之间不再重建进程；批量样本在同一进程内跑完。
- **可配置并行**：`Parallel.ForEach` + `--workers`，替代原 `sim` 的串行 `foreach`（`goldens`/`fuzz` 原本已有并行扇出，本次未改）。
- **紧凑记录**：输出一行 JSON，去掉逐步哈希与轨迹大字段；`--light` 进一步关闭收尾指纹与深校验。
- **贪心策略**：在不克隆局面的前提下按任务类型打分——
  - 斩杀线内打脸任务给极高优先分；
  - 出牌按费用/身材价值打分；
  - 交换按敌方血量+攻击、己方存活、嘲讽加权；
  - 英雄技能/场地/交易次之，结束回合最低。
- **保守改动**：未改动引擎规则、未改动 `goldens record/check` 行为；策略打分异常时回退第一个合法任务并在记录中标注，不拖垮整局。

## 5. 优化前后基准对比

环境：Windows，.NET SDK 10.0.402，8 线程；“内部秒”为批量对局循环内部秒表（不含进程启动/JIT），“墙钟”含进程启动。样本口径：**决策样本** = 每局 `actions` 数之和；**局面样本** = 每局 `turns` 数之和。

### 5.1 优化前（原始未改代码，DLL 备份于 `.tmp/hssim-before/`）

| 场景 | 对局 | 耗时(s) | 局/秒 | 单局平均(ms) | 决策样本 | 局面样本 | 决策样本/百万秒 | 局面样本/百万秒 | 输出字节 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `sim classic seeds 0..0 random` | 64 | 4.423（墙钟） | 14.47 | 69.11 | 6,691 | 1,957 | 661.05 | 2,259.1 | 509,271 |
| `fuzz --games 50 --seed 1` | 50 | 10.485 墙钟 / 9.107 内部 | 4.77 / 5.49 | 209.70 | — | — | — | — | 失败 0，确定性 50/50 |
| `sim classic seeds 0..9 random` | 640 | 13.715（墙钟） | 46.66 | 21.43 | 64,727 | 18,728 | 211.89 | 732.33 | 4,941,945 |

### 5.2 优化后（补丁构建，DLL 于 `.tmp/hssim/bin/HsSim/release/`）

| 场景 | 对局 | 内部秒 | 局/秒 | 单局平均(ms) | 决策样本 | 局面样本 | 决策样本/百万秒 | 局面样本/百万秒 | 输出字节 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `sim classic seeds 0..9 random`（原路径未改，parity） | 640 | 13.464（墙钟） | 47.53 | 21.04 | 64,727* | 18,728* | 211.89* | 732.33* | 4,941,945 |
| `batch greedy 500 light w8` | 500 | 1.386（墙钟 2.966） | 360.75 | 2.77 | 28,691 | 8,294 | 48.308 | 167.109 | 196,696 |
| `batch random 500 light w8` | 500 | 2.592（墙钟 3.978） | 192.90 | 5.18 | 50,704 | 14,669 | 51.12 | 176.70 | 221,406 |
| `batch greedy 64 full w8`（保留指纹） | 64 | 0.628 | 101.91 | 9.81 | 3,776 | 1,080 | 166.31 | 581.48 | — |
| `batch greedy 64 light w8` | 64 | 0.439 | 145.79 | 6.86 | 3,776 | 1,080 | 116.26 | 406.48 | — |

\* 原路径记录与优化前逐字节一致，样本数沿用优化前实测。

### 5.3 倍数（分母：优化前 `sim classic s0-9 random`，46.66 局/秒、211.89 决策样本/百万秒）

| 口径 | greedy light 批量 | greedy full 批量 | light 相对 full |
|---|---:|---:|---:|
| 局/秒 | 7.73× | 2.18× | 1.43× |
| 决策样本吞吐（样本/秒） | 4.39× | 1.27× | 1.43× |

说明：greedy 对局平均 16.6 回合 / 57.4 动作，random 平均 29.3 回合 / 101.4 动作；策略不同会改变局长与样本密度，上表“决策样本吞吐”按内部秒表归一化。

## 6. 计算公式（如实口径）

- 局/秒 = 对局数 / 内部对局循环秒表。
- 每百万决策样本耗时（秒）= 内部秒表 / 决策样本数 × 1,000,000。
- 每百万局面样本耗时（秒）= 内部秒表 / 局面样本数 × 1,000,000。
- 决策样本 = 每局 actions 数之和（每次从合法任务集合选定一个任务记 1 个）。
- 局面样本 = 每局 turns 数之和（每个回合开始的局面记 1 个）。

## 7. 原有语义回归（goldens）

补丁后在同一构建上跑黄金对局回放校验，结果与引擎记录一致：

| 黄金文件 | 对局 | 匹配 | 不一致 | 历史结构校验 | 墙钟(s) |
|---|---:|---:|---:|---|---:|
| `tests/goldens/modern.json` | 40 | 40/40 | 0 | games=40, entries=193,659, blocks=19,143 | 2.042 |
| `tests/goldens/classic-source.json` | 320 | 320/320 | 0 | games=320, entries=995,343, blocks=98,855 | 5.839 |

`goldens record/check/rerecord`、`fuzz`、`replay` 代码路径未改动；`batch` 为独立新增路径。

## 8. 回退方法

1. 原始源码副本：`.tmp/SoloStone-orig`（由 `.tmp/SoloStone.tar.gz` 解压）。
2. 原始构建产物备份：`.tmp/hssim-before/`（补丁前 `HsSim.dll` / `SabberStoneCore.dll` 及运行时文件）。
3. 回退：删除 `third_party/SoloStone/sim/HsSim/BatchRunner.cs`、`GreedyPolicy.cs`，按 `.tmp/SoloStone-orig/sim/HsSim/Program.cs` 还原 `Program.cs`，用备份 DLL 或重新构建即可。
4. 重新生成 diff：`git diff --no-index -p .tmp/SoloStone-orig third_party/SoloStone > third_party/SoloStone/solostone-kamidai.patch`。

## 9. 已知局限

- 贪心策略为启发式打分，未做局面克隆与深度搜索；斩杀判断只覆盖攻击/打脸线，直伤法术斩杀依赖出牌分值，不保证最优解。
- `batch` 的紧凑记录不保存逐步合法任务哈希，不能直接用于黄金回放校验；需要校验时仍走 `sim`/`goldens` 路径。
- 并行局各自创建独立 `Game` 对象；引擎不支持同一 `Game` 上多局并发。
- 基准在本机 CPU 上测得，局/秒与每百万样本耗时随硬件、负载波动；对比均在同一机器、同一构建口径下完成。
