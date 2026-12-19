# v67 · SoloStone 隐藏信息对局与公开观测导出（信息掩码）

## 1. 背景与目标

在 SoloStone（内嵌 SabberStoneCore 引擎）中实现「我方只看公开信息」的隐藏信息对局：
每个决策点导出一份**公开观测**（obs），隐藏信息（对手手牌、对手牌库内容/牌序、对手奥秘 cardId）
绝不进入 obs；评测真值放在独立的 `truth` 字段，仅供评测、不参与策略或训练。

## 2. 改动文件

仅改动 `third_party/SoloStone/sim/HsSim/`（已 gitignore），其余业务文件未触碰：

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `third_party/SoloStone/sim/HsSim/HiddenObserver.cs` | 新增 | 公开观测 / 真值 DTO 与构造器；按视角掩码生成 obs |
| `third_party/SoloStone/sim/HsSim/HiddenRunner.cs` | 新增 | 隐藏信息批量对局 runner：决策点采样、obs JSONL 导出、统计聚合 |
| `third_party/SoloStone/sim/HsSim/GreedyPolicy.cs` | 修改 | 新增 `ChooseHidden` 掩码策略入口（复用贪心评分，明确不读隐藏信息） |
| `third_party/SoloStone/sim/HsSim/Program.cs` | 修改 | 接入 `hidden` 子命令与参数解析 |

新增交付物：

| 路径 | 说明 |
| --- | --- |
| `scripts/v67-ss-hidden.mjs` | 一键参数化重跑（`--games/--obs-games/--workers/--policy/--suite/--out/--obs-out`），跑完自动做掩码校验 |
| `scripts/v67-ss-hidden-check.mjs` | 掩码泄漏校验脚本（node 断言，独立可跑） |
| `training/v67/ss-hidden-stats.json` | 对局统计：games / decisions / positionSamples / 胜负分布 / 耗时 / 局每秒 |
| `training/v67/ss-hidden-obs.jsonl` | 公开观测逐决策样本（含独立 truth 字段） |

未改动：`src/v5`、`README.md`、`package.json`、`src/v5/update.js`、`.github`、`scripts/v68-soloparity.mjs`、`scripts/v66-rl-train.mjs`。

## 3. 新命令与参数

```
dotnet HsSim.dll hidden [--suite classic] [--decks id1,id2] [--games 2000]
  [--seeds 0..1999] [--policy greedy|random|first] [--workers 4]
  [--out <stats.json>] [--obs-out <obs.jsonl>] [--obs-games 80] [--light]
```

- `--games`：对局总数；`--obs-games`：逐决策导出 obs 的局数（仅前 N 局，控制体积）。
- `--policy`：`greedy`（默认，走掩码分支 `ChooseHidden`）/ `random` / `first`。
- 默认 `batch` / `goldens` / `probe` 等命令行为不变，隐藏模式只在 `hidden` 子命令生效。

## 4. 公开观测（obs）字段表

每行 JSONL：

```json
{
  "gameId": "...", "decisionIndex": 0, "turn": 3, "playerSide": "player",
  "obs": { "self": { ... }, "opponent": { ... } },
  "truth": { "opponentDeck": [...], "opponentPlayed": [...], "opponentHand": [], "opponentDeckRemaining": [] }
}
```

### 4.1 己方（self，公开信息完整）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `heroClass` / `heroName` | string | 职业 / 英雄名 |
| `hp` / `armor` / `mana` / `baseMana` / `fatigue` | int | 血量 / 护甲 / 剩余水晶 / 水晶上限 / 疲劳 |
| `handCount` | int | 手牌张数 |
| `hand` | array | **己方手牌完整列表**：`{id, name, cost, type, atk, health}` |
| `deckCount` | int | 牌库张数 |
| `secretCount` / `secretsFired` | int | 奥秘数量 / 触发计数（己方同样不暴露奥秘 cardId 给策略视角） |
| `board` | array | 场面随从：`{id, name, atk, hp, frozen, taunt, charge, rush, divineShield, lifesteal, windfury, stealth}` |
| `weapon` | object/null | `{atk, durability}` |
| `quests` | array | 任务（场上公开实体）：`{id, name, modern}` |
| `locations` | string[] | 地标 cardId 列表（场面公开可见） |
| `played` | string[] | 本局已打出牌的公开历史（按顺序） |

### 4.2 对手（opponent，掩码后）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `heroClass` / `heroName` | string | 职业 / 英雄名（公开） |
| `hp` / `armor` / `mana` / `baseMana` / `fatigue` | int | 血量 / 护甲 / 水晶 / 疲劳 |
| `handCount` | int | **手牌张数（仅数量）**；不枚举手牌、不输出任何手牌 cardId |
| `deckCount` | int | **牌库张数（仅数量）**；不输出牌库内容 / 牌序 |
| `secretCount` | int | 奥秘数量（**不含 cardId**） |
| `secretsFired` | int | 奥秘触发计数（按奥秘区数量减少估算，不记录 cardId） |
| `board` | array | 场面随从（同上，公开实体） |
| `weapon` | object/null | 武器攻/耐久 |
| `quests` / `locations` | array/string[] | 场上公开的任务 / 地标 |
| `played` | string[] | 已打出牌公开历史（含衍生物若已上场面，cardId 在 `board` 可见） |

**刻意不输出**：对手手牌列表、对手牌库列表与牌序、对手奥秘 cardId、对手牌组构成（这些只在 `truth`）。

### 4.3 评测真值（truth，禁止进入策略 / 训练）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `opponentDeck` | string[30] | 对手起始 30 张牌组列表 |
| `opponentPlayed` | array | 已打出序列：`{turn, id}` |
| `opponentHand` | string[] | 当前手牌（为控制体积，逐行留空；评测需要时可补采） |
| `opponentDeckRemaining` | string[] | 牌库剩余（同上，逐行留空） |

## 5. 掩码如何保证不读隐藏信息

1. **观测构造隔离**：`HiddenObserver.BuildSide` 对对手侧只读取 `HandZone.Count` / `DeckZone.Count` / `SecretZone.Count`，
   不枚举对手手牌、牌库与奥秘实体；`obs.opponent` 上不存在 `hand` / 牌库列表 / 奥秘 cardId 字段。
2. **策略分支隔离**：`greedy` 隐藏模式走 `GreedyPolicy.ChooseHidden`，评分只访问对手英雄血量与场面（公开信息），
   不读取对手手牌 / 牌库内容；现有贪心本就未使用隐藏信息，该入口作为显式掩码分支，便于后续审查与信息集搜索扩展。
3. **真值物理分离**：`truth` 由 `HiddenObserver.BuildTruth` 单独构造，只写给评测；obs 序列化树中不含任何 truth-only 字段。
4. **自动泄漏校验**：`scripts/v67-ss-hidden-check.mjs` 逐行断言：
   - 对手侧无 `hand` 数组 / 牌库列表 / 奥秘 cardId 数组；
   - obs 任意层级不得出现 `opponentDeck/opponentHand/opponentDeckRemaining/secretIds/secrets` 等隐藏键；
   - truth 中对手手牌 cardId 不得出现在公开场面 / 已打出历史；
   - 校验失败退出码为 1。

## 6. 运行结果（本次实测）

### 6.1 构建

- 命令：`dotnet build third_party/SoloStone/sim/HsSim/HsSim.csproj -c Release -o .tmp/hssim/bin/Release/net10.0 --nologo`
- 结果：**0 错误**（2 个既有警告：`Game.Clone` 过时提示、`LocalDecks.ArenaDeck` 未赋值，均为改动前已存在）。

### 6.2 回归（默认模式不回退）

- `batch --games 20 --policy greedy --light`：20 局，**0 失败**，61.4 局/秒。
- `goldens check tests/goldens/classic-source.json`：**320/320 match**，mismatch=0。

### 6.3 隐藏信息对局批次

`node scripts/v67-ss-hidden.mjs --games 2000 --obs-games 80 --workers 4`

| 指标 | 数值 |
| --- | --- |
| 对局数 games | 2000 |
| 决策样本 decisions | 115,764 |
| 局面样本 positionSamples | 33,353 |
| 先手胜 winner1 / 后手胜 winner2 / 平 | 1119 / 881 / 0 |
| 失败 failures | 0 |
| 耗时 wallSeconds | 4.63 |
| 局/秒 gamesPerSecond | 431.965 |
| 导出 obs 局数 obsGames | 80 |
| obs 行数 obsLines | 4,532 |
| obs 文件体积 | 9,881,592 字节（约 9.42 MB，<15MB） |
| 掩码校验 | 4,532 条观测，**0 处泄漏** |

统计口径：决策样本 = 每局 actions 数之和；局面样本 = 每局 turns 数之和（与 v66 batch 口径一致）。

## 7. 局限（如实记录）

- **策略仍是贪心启发式**：`ChooseHidden` 复用现有贪心评分，未实现信息集搜索 / 博弈树 / 对手建模；隐藏信息下的策略胜率质量未做对标。
- **奥秘触发计数为估算**：按奥秘区数量减少计数，未区分触发 / 被反制 / 其他消失；不记录 cardId。
- **已打出历史口径**：来自引擎 `PlayHistory`；由法术直接生成且未上场面的衍生物不在 `played` 序列（场面 `board` 仍可见）。
- **观测未覆盖的字段**：任务进度数值、地标耐久/冷却、尸体/注魂等专属计数，后续可按字段表扩展。
- **truth 体积控制**：逐行只写牌组列表 + 已打出序列；当前手牌 / 牌库剩余未逐行写出，评测需要时可由脚本补采。
- **套件覆盖**：本次主采样为 `classic`；其他套件（modern / core-reprints 等）未在 hidden 模式跑量。
