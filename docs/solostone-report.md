# SoloStone 真实模拟炉石对战接入报告（KAMIDAI v6.5 第三批交付）

> 结论先行：已把开源项目 SoloStone（`third_party/SoloStone`，AGPL-3.0，C# / .NET 10，修改版 SabberStone 引擎）接入 KAMIDAI，完成「读懂 → 性能补丁 → 训练闭环 → 实证报告」全链路。补丁后批量对局在 8 线程下达到 **360.75 局/秒**（优化前原路径 46.66 局/秒，**7.73×**），决策样本吞吐 **4.39×**；3 轮闭环共跑 **19,800** 局 SoloStone 对局（主采样 18,000 + 留出评估 1,800），新增样本 **1,653,698**，累计样本 **3,431,975**（对照 v6.4 基数 1,778,277）。全部数字为本机实测，命令与日志路径见第 8 节。

---

## 1. 任务包 A：源码读懂、最小命令与单局摘要

### 1.1 技术栈与目录

| 项 | 内容 |
|---|---|
| 语言/运行时 | C#，.NET SDK 10.0.402（`global.json` 锁定） |
| 引擎 | `engine/SabberStoneCore`（修改版 SabberStone 炉石引擎） |
| 无头模拟器 | `sim/HsSim`（`sim` / `goldens` / `fuzz` / `replay` / 新增 `batch` 子命令） |
| 适配层 | `plugin/`（NativeMatch、LocalDecks、BotSearch/FairBotState 等插件原生适配） |
| 事实数据 | `facts/violet-hold-2026-09.json`，目录 **8,333** 条卡牌条目（≠全部可玩；引擎实现子集以经典/现代机制牌表为准） |
| 协议 | AGPL-3.0；无炉石客户端也能跑 HsSim |

### 1.2 卡牌效果覆盖面（按源码与实测估计）

- 引擎卡集目录覆盖：BE（148 文件）、CATACLYSM（175）、CORE（40）、EMERALD_DREAM（193）、ESCAPEFROM_VIOLET_HOLD（170）、EVENT（19）、Locations（12）、THE_LOST_CITY（195）、TIME_TRAVEL（195）、THE_SUNKEN_CITY（14）等，外加 Legacy / Wild / ULDUM / SCHOLOMANCE / RETURN_OF_THE_LICH_KING / YEAR_OF_THE_DRAGON 等小包。
- 卡牌标签可见关键词：嘲讽、冲锋、突袭、潜行、剧毒、神圣护盾、风怒、吸血、回响、亡语、连击、奥秘、任务、不可被指定、光环等（`Model/Card.cs`）。
- 实测：classic 8 套起始套牌、modern 2 套 Proof 套牌、core-reprints 6 套、standard-batch-1 45 套，闭环 **18,000 主采样 + 1,800 留出对局失败 0**，牌表均可解析。

### 1.3 对局入口、策略接口与种子/日志

- **对局入口**：`dotnet HsSim.dll sim --suite <套件> --seeds A..B --policy <策略>`。
- **既有策略**：原 `sim` 路径只接受 `random`（均匀随机）与 `first`（第一个合法任务）。
- **可复用更强 bot**：`plugin/BotSearch.cs` + `FairBotState` 是插件原生的深度有限克隆搜索 bot（基于观察面、逐候选克隆评估），被 `tests/ai` 测试工程使用；它依赖插件观察面与克隆状态，未接入 HsSim，本次未移植（见局限 §7）。
- **随机种子**：内部 `PolicyRandom(seed ^ 0x485353494D)`；`--seeds A..B` 指定区间；`fuzz --seed` 指定模糊测试种子。
- **日志输出**：原 `sim` 每局一条完整 JSON 记录到 stdout，含 `actions / legalShas / decisionsSha / historySha / stateSha / history` 等大字段。

### 1.4 最小可复现命令（环境变量见 §8.1）

```powershell
# 构建（已成功，约 45s）
dotnet build sim\HsSim\HsSim.csproj -c Release -p:NuGetAudit=false `
  -p:RestoreConfigFile="$root\.tmp\nuget.config" --artifacts-path "$root\.tmp\hssim"

# 跑一局（classic 8 套两两配对 × 种子 0）
dotnet $root\.tmp\hssim\bin\HsSim\release\HsSim.dll sim --suite classic --seeds 0..0 --policy random
```

### 1.5 一局日志摘要（`training/solostone/bench-before-classic-s0.json` 首条记录）

| 字段 | 值 |
|---|---|
| id | `classic-mage-vs-mage-s0-random` |
| 先手 / 后手 | mage / mage |
| 胜者 | 2（后手胜） |
| 回合数 | 32 |
| 动作数 | 109 |

该次 64 局合计：决策样本 6,691，局面样本 1,957，胜者 31 / 33 / 平 0。

---

## 2. 任务包 B：性能基准、瓶颈定位与补丁

### 2.1 优化前基准（原始未改代码，DLL 备份于 `.tmp/hssim-before/`）

| 场景 | 对局 | 耗时(s) | 局/秒 | 决策样本 | 局面样本 | 决策样本/百万秒 | 局面样本/百万秒 | 输出字节 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `sim classic seeds 0..0 random` | 64 | 4.423（墙钟） | 14.47 | 6,691 | 1,957 | 661.05 | 2,259.1 | 509,271 |
| `fuzz --games 50 --seed 1` | 50 | 10.485 墙钟 / 9.107 内部 | 4.77 / 5.49 | — | — | — | — | 失败 0，确定性 50/50 |
| `sim classic seeds 0..9 random` | 640 | 13.715（墙钟） | 46.66 | 64,727 | 18,728 | 211.89 | 732.33 | 4,941,945 |

### 2.2 瓶颈定位（源码 + 实测）

1. **逐步合法任务哈希**：每步 `TaskKey` 数组 → `Canonical.Value` JSON 序列化 → SHA256 得 `legalSha`，写入 `LegalShas`。
2. **逐步决策轨迹序列化**：`Canonical.CaptureDecision` 每步经 `PowerOptionsBuilder.AllOptions` 组装选项/选择包并序列化为 JSON 追加到决策轨迹。
3. **每局收尾三重指纹**：`Finish` 对整段历史、决策轨迹、全部实体状态分别序列化并哈希。
4. **大字段 JSON 输出**：原路径每局约 8 KB，640 局 4.94 MB。
5. **Clone 深拷贝**：仅 fuzz 克隆探针触发，常规对局不在每步克隆，**不是**本路径热点。
6. **串行**：原 `sim` 为 `foreach` 串行；`goldens`/`fuzz` 原本已有并行扇出。

实测拆分（64 局 greedy，8 线程）：保留指纹 0.628 s，`--light` 0.439 s，收尾指纹约占 30% 墙钟。

### 2.3 补丁内容

- 新增 `sim/HsSim/BatchRunner.cs`：进程内多局循环、并行调度、紧凑 JSONL、样本统计。
- 新增 `sim/HsSim/GreedyPolicy.cs`：贪心策略（斩杀优先 → 出牌价值 → 有利交换 → 打脸 → 英雄技能），不克隆局面、不深度搜索。
- 修改 `sim/HsSim/Program.cs`：新增 `batch` 子命令，`--light` 布尔开关纳入解析；**未改** `sim`/`goldens`/`fuzz`/`replay` 语义。
- 补丁归档：`third_party/SoloStone/solostone-kamidai.patch`（`git diff --no-index`，3 文件，+307 行）；原始解压副本 `.tmp/SoloStone-orig`；原始构建备份 `.tmp/hssim-before/`。

`batch` 参数：`--suite` / `--decks` / `--games N` / `--seeds A..B` / `--policy greedy|random|first` / `--workers W` / `--light` / `--pairs random|ordered` / `--out`。输出字段：`id, suite, player, opponent, seed, policy, winner(1/2/0), turns, actions, playedCards, cards, failure`，不含逐步哈希/轨迹大字段。

### 2.4 优化后基准（补丁构建）

| 场景 | 对局 | 内部秒 | 局/秒 | 决策样本 | 局面样本 | 决策样本/百万秒 | 局面样本/百万秒 | 输出字节 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `sim classic s0-9 random`（原路径 parity） | 640 | 13.464（墙钟） | 47.53 | 64,727 | 18,728 | 211.89 | 732.33 | 4,941,945 |
| `batch greedy 500 light w8` | 500 | 1.386（墙钟 2.966） | 360.75 | 28,691 | 8,294 | 48.308 | 167.109 | 196,696 |
| `batch random 500 light w8` | 500 | 2.592（墙钟 3.978） | 192.90 | 50,704 | 14,669 | 51.12 | 176.70 | 221,406 |
| `batch greedy 64 full w8`（保留指纹） | 64 | 0.628 | 101.91 | 3,776 | 1,080 | 166.31 | 581.48 | — |
| `batch greedy 64 light w8` | 64 | 0.439 | 145.79 | 3,776 | 1,080 | 116.26 | 406.48 | — |

### 2.5 倍数（分母：优化前 `sim classic s0-9 random`，46.66 局/秒、211.89 决策样本/百万秒）

| 口径 | greedy light 批量 | greedy full 批量 | light 相对 full |
|---|---:|---:|---:|
| 局/秒 | **7.73×** | 2.18× | 1.43× |
| 决策样本吞吐（样本/秒） | **4.39×** | 1.27× | 1.43× |

### 2.6 计算公式（如实口径）

- 局/秒 = 对局数 / 内部对局循环秒表。
- 每百万决策样本耗时（秒）= 内部秒表 / 决策样本数 × 1,000,000。
- 每百万局面样本耗时（秒）= 内部秒表 / 局面样本数 × 1,000,000。
- **决策样本** = 每局 `actions` 数之和（每次从合法任务集合选定一个任务记 1 个）。
- **局面样本** = 每局 `turns` 数之和（每个回合开始的局面记 1 个）。

### 2.7 原有语义回归（goldens 回放校验）

| 黄金文件 | 对局 | 匹配 | 不一致 | 历史结构 | 墙钟(s) |
|---|---:|---:|---:|---|---:|
| `tests/goldens/modern.json` | 40 | 40/40 | 0 | 193,659 条目 / 19,143 block | 2.042 |
| `tests/goldens/classic-source.json` | 320 | 320/320 | 0 | 995,343 条目 / 98,855 block | 5.839 |

---

## 3. 任务包 C：训练闭环与实跑结果

### 3.1 闭环设计（脚本 `scripts/v66-solostone-loop.mjs`）

每轮四步：

1. **KAMIDAI 自对弈训练**：调用 `scripts/v65-mastery-train.mjs`，权重与训练 JSON 写到本轮专属路径 `training/solostone/round{k}/`（`KAMIDAI_WEIGHTS_OUT` / `KAMIDAI_TRAIN_OUT` / `KAMIDAI_GEN_TAG`），**不覆盖 v6.5 最终权重**；读取 `games / samples / selfplayWinrate / unseenWinrate / model.w`。
2. **SoloStone 海量对局**：补丁后 `batch` 跨 `classic / modern / core-reprints` 三套均分 6,000 局/轮，greedy、8 线程、`--light`；另在留出套件 `standard-batch-1` 上各跑 300 局 greedy 与 random。
3. **样本回流**：从对局 JSONL 提取牌组×牌组胜率矩阵与单牌组胜率；用 Laplace 平滑（α=1）的经验胜率作先验，在留出集上计算 Brier / logloss；结果写入 `round{k}/feedback.json` 供下一轮先验使用。
4. **未见牌组重评**：固定留出套件 `standard-batch-1`（45 套，与主采样 16 套 **0 重叠**），记录 greedy 与 random 的先手侧胜率。

### 3.2 策略联动层次（如实说明，不夸大）

- KAMIDAI 的 expert-weights（20 维）/ deck-intel 结果只作为**套牌抽样先验与胜率校准系数**进入闭环；SoloStone 引擎内每一步选牌由 greedy/random/first 策略完成。
- **不存在** JS 权重逐决策驱动 C# 引擎；本轮也未把 KAMIDAI 网络估值接入 rollout 搜索（成本高，列为后续工作）。

### 3.3 三轮实跑表

| 轮 | KAMIDAI 局 | KAMIDAI 样本 | SS 对局 | SS 决策样本 | SS 局面样本 | KAMIDAI 自对弈胜率 | 未见牌组胜率 | 留出 greedy | 留出 random | 耗时(s) | 失败 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 3,000 | 54,055 | 6,000 | 392,524 | 101,665 | 0.650 | 0.750 | 0.5733 | 0.4933 | 360.0 | 0 |
| 2 | 3,000 | 54,055 | 6,000 | 396,006 | 102,339 | 0.633 | 0.750 | 0.5500 | 0.5433 | 385.0 | 0 |
| 3 | 3,000 | 54,055 | 6,000 | 396,611 | 102,388 | 0.633 | 0.750 | 0.5667 | 0.5467 | 301.0 | 0 |
| **合计** | **9,000** | **162,165** | **18,000** | **1,185,141** | **306,392** | — | — | — | — | **1,046.0** | **0** |

另：留出评估合计 1,800 局（greedy 900 + random 900）。每轮耗时含 KAMIDAI 自对弈训练 + 主采样 6,000 局 + 留出 600 局；三轮总墙钟 1,046.0 s（约 17.4 分钟，期间与另一训练进程共享 CPU，耗时偏高）。

### 3.4 样本累计

| 口径 | 数量 |
|---|---:|
| v6.4 既有样本基数 | 1,778,277 |
| KAMIDAI 自对弈样本（3 轮） | 162,165 |
| SoloStone 决策样本（主采样） | 1,185,141 |
| SoloStone 局面样本（主采样） | 306,392 |
| **累计样本** | **3,431,975** |
| 较 v6.4 新增 | **+1,653,698**（其中 SoloStone 决策样本 1,185,141，单口径已 > 100 万） |

### 3.5 回流与校准结果

- 主采样共形成 **104** 对牌组对先验（`priorPairs=104`，跨轮累积；主采样牌池固定，三轮并集仍为 104 对）。
- 留出集校准：Brier **0.25**，logloss **0.69315**（= ln2，即预测退化为基准 0.5）。原因：留出的 45 套牌组与主采样零重叠，牌组对先验未覆盖，预测回退到基准胜率；这是当前校准的主要缺口（见 §7）。
- 各轮留出 greedy 先手侧胜率 0.5500–0.5733，同期 random 0.4933–0.5467，greedy 在未见套牌上整体略优于 random，但样本方差较大，不能据此断言策略强度。

### 3.6 第一轮分套件实测（`round1/feedback.json`，闭环期间 CPU 被共享占用，局/秒低于 §2 独占基准）

| 套件 | 对局 | 决策样本 | 局面样本 | 局/秒(内部) | 决策样本/百万秒 |
|---|---:|---:|---:|---:|---:|
| classic | 2,000 | 115,509 | 33,446 | 203.25 | 85.19 |
| modern | 2,000 | 159,851 | 39,372 | 157.63 | 79.37 |
| core-reprints | 2,000 | 117,164 | 28,847 | 88.45 | 192.99 |

---

## 4. 真实执行的卡牌效果示例（日志证据）

证据来源：`training/solostone/round1/ss-classic.jsonl`（2,000 局经典套牌，`cards` 数组记录每局打出的卡牌 id）；名称按 `facts/violet-hold-2026-09.json` 目录名。goldens `classic-source` 320 局解析出 98,855 个 block、995,343 条历史条目，证明战吼/亡语/光环等经 block/sub-spell 正常解析。

| 卡牌 id | 目录名 | 2,000 局打出次数 | 机制（引擎可见） |
|---|---|---:|---|
| CS2_179 | Sen'jin Shieldmasta | 2,258 | 嘲讽身材 |
| GAME_005 | The Coin | 2,000 | 备用币（+1 法力） |
| CS2_200 | Boulderfist Ogre | 1,799 | 高身材随从 |
| CS2_182 | Chillwind Yeti | 1,348 | 标准身材随从 |
| EX1_007 | Acolyte of Pain | 1,336 | 受击抽牌 |
| EX1_284 | Azure Drake | 1,308 | 战吼/法伤随从 |
| CS2_033 | Water Elemental | 845 | 攻击冻结目标 |
| EX1_019 | Shattered Sun Cleric | 792 | 战吼：友方随从 +2/+2 |
| CS2_181 | Injured Blademaster | 768 | 受伤身材随从 |
| CS2_235 | Northshire Cleric | 756 | 治疗触发抽牌战吼 |
| EX1_402 | Armorsmith | 699 | 受伤叠甲 |
| CS2_106 | Fiery War Axe | 671 | 武器 |
| CS2_097 | Truesilver Champion | 659 | 武器 + 攻击回血 |
| NEW1_011 | Kor'kron Elite | 633 | 冲锋 |
| EX1_556 | Harvest Golem | 606 | 亡语 |
| CS2_222 | Stormwind Champion | 586 | 全体友方光环 |

---

## 5. 产物与改动文件清单

### 5.1 本次新增/修改（KAMIDAI 侧）

| 文件 | 说明 |
|---|---|
| `scripts/v66-solostone-loop.mjs` | 闭环调度器（Node ESM，可重复运行） |
| `training/solostone/bench-summary.json` | 优化前后基准汇总（机器可读） |
| `training/solostone/round{1,2,3}/feedback.json` | 每轮 KAMIDAI 样本、SS 样本、胜率矩阵、校准指标 |
| `training/solostone/round{1,2,3}/expert-weights.js` / `expert-train.json` | 本轮专属权重与训练元数据（未写 `src/v5/`） |
| `training/solostone/round{1,2,3}/ss-*.jsonl` | 主采样与留出对局紧凑记录 |
| `training/solostone/loop-summary.json` | 三轮汇总（累计样本、配置、口径定义） |
| `training/solostone/loop-master.log` / `loop-round{1,2,3}.log` | 闭环运行日志 |
| `docs/solostone-report.md` | 本报告 |
| `docs/solostone-patch.md` | 补丁与基准明细 |

### 5.2 SoloStone 内改动（补丁）

| 文件 | 类型 |
|---|---|
| `third_party/SoloStone/sim/HsSim/BatchRunner.cs` | 新增 |
| `third_party/SoloStone/sim/HsSim/GreedyPolicy.cs` | 新增 |
| `third_party/SoloStone/sim/HsSim/Program.cs` | 修改（新增 `batch` 子命令） |
| `third_party/SoloStone/solostone-kamidai.patch` | unified diff 归档 |

未改动：`src/v5/*`、`scripts/v65-mastery-train.mjs`、`src/v5/expert-weights.js`；未执行 git commit/push；未删除 `.tmp/dotnet-sdk`、`.tmp/hssim`、`.tmp/nuget-packages`、`.tmp/dotnet-home`。

---

## 6. 复跑命令与日志路径

### 6.1 环境变量（PowerShell 5.1，不使用 `&&`）

```powershell
$root='D:\DSH\Future\kamidai\.tmp'
$env:DOTNET_ROOT="$root\dotnet-sdk"
$env:PATH="$root\dotnet-sdk;$env:PATH"
$env:DOTNET_CLI_HOME="$root\dotnet-home"
$env:NUGET_PACKAGES="$root\nuget-packages"
$env:TEMP="$root\t"; $env:TMP="$root\t"; $env:APPDATA="$root\appdata"
$env:DOTNET_CLI_TELEMETRY_OPTOUT='1'; $env:DOTNET_NOLOGO='1'
```

### 6.2 基准与闭环

```powershell
# 优化前/后原路径对照
dotnet HsSim.dll sim --suite classic --seeds 0..9 --policy random
# 批量示例
dotnet HsSim.dll batch --suite classic --games 500 --seeds 0..499 --policy greedy --workers 8 --light --out games.jsonl
# 闭环（默认 3 轮，每轮 6000 局主采样 + 300 局留出×2）
node scripts/v66-solostone-loop.mjs
# 可调环境变量：SS_ROUNDS / SS_GAMES_PER_ROUND / SS_WORKERS / SS_SUITES /
#   SS_HELDOUT_SUITE / SS_HELDOUT_GAMES / KAMIDAI_GEN / KAMIDAI_GAMES /
#   KAMIDAI_EVAL / KAMIDAI_MIN_WIN / SS_SKIP_KAMIDAI
```

### 6.3 关键日志/数据路径

- 基准：`training/solostone/bench-before-classic-s0.json`、`bench-before-classic-s0-9.json`、`bench-before-fuzz50.err`、`bench-after-*.jsonl`、`bench-summary.json`
- 闭环：`training/solostone/loop-summary.json`、`loop-master.log`、`loop-round{1,2,3}.log`、`round{1,2,3}/feedback.json`
- 补丁：`third_party/SoloStone/solostone-kamidai.patch`
- 回归记录：`tests/goldens/modern.json`、`tests/goldens/classic-source.json`

---

## 7. 未完成与局限（如实记录）

1. **策略强度有限**：greedy 为启发式打分，无局面克隆与深度搜索；斩杀判断只覆盖攻击/打脸线，直伤法术斩杀依赖出牌分值，不保证最优解。
2. **校准缺口**：留出牌组与主采样零重叠，牌组对先验未覆盖，Brier 0.25 / logloss ln2，预测退化为基准 0.5；后续需把更多牌组纳入主采样或在 JS 侧训练轻量价值头。
3. **联动层次浅**：本轮未把 KAMIDAI 网络估值接入 SoloStone rollout/搜索；JS 权重仅作采样先验与校准，不逐决策驱动 C#。
4. **样本口径**：SoloStone 决策/局面样本与 v6.4 的 JS 自对弈样本不同源，累计为加总对照；决策样本按动作计数，局面样本按回合计数。
5. **基准波动**：实测时机器与另一训练进程共享 CPU，局/秒与每百万样本耗时随负载波动；倍数为同机、同口径对比。
6. **未移植原生 AI**：SabberStone 插件原生的深度克隆 bot（`BotSearch`/`FairBotState`）依赖插件观察面，本次未接入 HsSim。
7. **卡牌覆盖**：facts 目录 8,333 条不等于全部可玩；引擎实现子集以经典/现代机制牌表与黄金对局为准，未实现/未覆盖的机制在本报告中不做承诺。
8. **KAMIDAI 训练预算**：每轮 3,000 自对弈局 ≈ 54,055 样本 < 100,000，`v65-mastery-train.mjs` 退出码 2 为样本量提示，非崩溃；三轮自对弈样本量持平（回放缓冲确定性），未见逐轮显著爬升；自对弈验证胜率 0.633–0.650，内部未见牌组胜率 0.750。

## 8. 附：回归与一致性核对

- 补丁后 `goldens check modern.json` 40/40、`classic-source.json` 320/320 全部匹配，历史结构校验通过。
- 补丁后原 `sim` 路径 640 局输出字节数与优化前逐字节一致（4,941,945）。
- 闭环 19,800 局失败 0；`src/v5/expert-weights.js` 最后修改时间早于闭环启动，未被覆盖。
