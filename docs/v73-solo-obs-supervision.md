# KAMIDAI v7.3 · SoloStone 观测监督信号与落盘 Schema（B3 补充）

> 范围：HsSim `hidden` 模式观测记录补齐所选动作/合法候选映射；逐局胜负/回合/职业/牌组 id 轻量落盘；抽样率参数化提升；truth 分区与公开流隔离。
> 配套编排器：`scripts/v73-solo-persist.mjs`；验收：`scripts/v73-solo-validate.mjs`（`training/v73/solo/supervision.json`）。
> 边界：本目录只改 HsSim/HiddenRunner/HiddenObserver + 观测落盘/编排器脚本；`training/v73/train/`、`scripts/v73-rl-*`、`src/v5/v73-model*` 由 B1 消费，不在本任务写入。

## 1. 目录与文件流

训练目录（默认 `training/v73/solo/`）：

| 路径 | 流 | 内容 | 真值 |
|---|---|---|---|
| `obs-stream/obs-<batchId>.jsonl` | 公开训练流 | 逐决策观测 + 所选动作/合法候选（监督信号） | 不含 truth；`truth` 字段在编排器落盘前删除 |
| `games/games-<batchId>.jsonl` | 公开训练流 | 逐局轻量结果行（胜负/回合/职业/己方牌组/观测计数） | 不含 `oppDeckId` |
| `games-truth/games-truth-<batchId>.jsonl` | truth 分区 | 逐局 `gameId ↔ oppDeckId` | 仅评测/牌组对齐用，不进模型特征 |
| `deck-obs.jsonl` | 公开训练流 | 牌组理解公开摘要（已剥 `truthOppDeck`） | 不含对手牌组 |
| `deck-truth/deck-truth-<batchId>.jsonl` | truth 分区 | 对手起始牌组 cardId 列表 + 已打出序列 | 不进训练流 |
| `worker-<batchId>.json` | 汇总 | 批次级聚合（games/decisions/positions/failures/gps） | — |

truth 与公开流在引擎侧即分离：策略与训练输入只读公开观测；`truth` 字段仅供评测，编排器 `sanitizeObs` 落盘前 `delete rec.truth`。

## 2. 逐决策观测记录（`obs-stream/*.jsonl`）

每行一条 JSON，字段：

| 字段 | 类型 | 公开/truth | 说明 |
|---|---|---|---|
| `gameId` | string | 公开 | 对局 id（suite-<ourDeck>-vs-<oppDeck>-s<seed>-<policy>-hidden） |
| `decisionIndex` | int | 公开 | 本局内决策序号（从 0 起） |
| `turn` | int | 公开 | 引擎回合数 |
| `playerSide` | string | 公开 | `player` / `opponent`（当前行动方视角） |
| `actionIndex` | int | 公开 | 所选动作在 `legalActions` 中的下标（BC 监督目标） |
| `chosenAction` | object | 公开 | 实际执行动作描述（结构见下） |
| `legalActions` | object[] | 公开 | 当步全部合法候选动作，顺序与 `actionIndex` 对应 |
| `obs` | object | 公开 | 公开盘面观测（双方场面/血量/水晶/数量/己方手牌/公开历史） |
| `truth` | object | truth | 对手牌组/已打出/手牌/牌库剩余；编排器落盘前删除，不进公开流 |
| `decision` | object/null | 公开 | oracle/model 桥接回传的决策明细；内部策略为 null |

### 2.1 动作描述（`chosenAction` / `legalActions[]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | string | 任务类型（`MINION_ATTACK` / `PLAY_CARD` / `END_TURN` / `HERO_POWER` / …） |
| `sourceId` | string/null | 行动源卡牌 cardId（来自己方手牌/场上公开实体） |
| `sourceName` | string/null | 源卡牌名 |
| `targetId` | string/null | 目标实体 cardId / 英雄 id（公开目标） |
| `targetName` | string/null | 目标名 |
| `chooseOne` | string/null | 三选一选项序号（字符串化）；无则 null |

合规：动作 cardId 只可能来自己方手牌或场上公开实体；构造过程不读取对手手牌/牌库/奥秘 cardId。`chosenAction` 必须深等于 `legalActions[actionIndex]`（验收 `supervision.json` 逐行复核）。

### 2.2 观测抽样

- `obsRatio`（环境 `SS_OBS_RATIO`，默认 `0.15`）：局级抽样比例，确定性百分位 `index % 100 < ratio*100`；前 `obsGamesCap` 局全量导出。
- `obsStep`（环境 `SS_OBS_STEP`，默认 `20`）：决策步长，编排器落盘时 `decisionIndex % obsStep !== 0` 丢弃。
- 逐局结果行（`games/`）**全量落盘**，不受 obsRatio/obsStep 影响；轻量行体积小，用于胜率/回合/职业对照与后续对齐。
- 落盘为批次级缓冲：引擎进程内收集到批次结束后一次性写分片（避免逐动作 syscall 阻塞对局）；truth companion 同批派生。

## 3. 逐局结果行（`games/*.jsonl`，公开流）

| 字段 | 类型 | 公开/truth | 说明 |
|---|---|---|---|
| `gameId` | string | 公开 | 与观测记录同源 |
| `seed` | int | 公开 | 对局种子 |
| `winner` | int | 公开 | `1` 我方胜 / `2` 对手胜 / `0` 平局 |
| `winnerSide` | string | 公开 | `player` / `opponent` / `draw` |
| `turns` | int | 公开 | 回合数 |
| `actions` | int | 公开 | 本局决策动作总数 |
| `ourClass` | string | 公开 | 己方牌组 id（兼职业标签） |
| `oppClass` | string | 公开 | 对手牌组 id（职业标签，不含卡表） |
| `ourDeckId` | string | 公开 | 己方牌组 id |
| `policy` | string | 公开 | 驱动策略（greedy/random/score/mcts/hp…） |
| `obsCount` | int | 公开 | 本局写出的决策观测条数（受 obsStep 抽样前计数） |
| `obsStep` | int | 公开 | 本局使用的决策步长 |
| `failure` | string/null | 公开 | 失败原因（仅异常局出现） |

truth companion（`games-truth/*.jsonl`）每行：

| 字段 | 说明 |
|---|---|
| `gameId` | 对局 id |
| `oppDeckId` | 对手牌组 id（真值；公开流不含此字段） |

## 4. 消费者对接要点（B1）

- **策略/BC 监督**：以 `legalActions` 为候选集合，`actionIndex` 为监督标签；`chosenAction` 用于校验标签与动作一致。模型输入取 `obs`（公开盘面 + 己方手牌），不得读取 `truth` 或 `games-truth/`、`deck-truth/`。
- **对局级标签**：`winner` / `winnerSide` / `turns` / `ourClass` / `oppClass` 可直接用于胜率评估、职业对齐与结果加权。
- **抽样口径**：`obsCount / actions` 为本局观测覆盖率；`obsRatio` 为局级比例，`obsStep` 为决策级步长，二者独立。
- **兼容**：旧版观测记录无 `chosenAction/legalActions/actionIndex` 字段，解析时按缺省处理；旧 `deck-obs.jsonl` / truth 单列口径不变。

## 5. 验收口径（`training/v73/solo/`）

- `supervision.json`：监督字段完整性、`actionIndex ↔ chosenAction` 一致性、公开流无 `oppDeckId`、truth 行数与局数一致、局字段齐全。
- `leakage-check.json`：四策略观测扫描 0 违规（对手手牌/牌库/奥秘 cardId 不出现）。
- `validation.json`：`acceptance.supervisionPass`、`leakagePass`、`equivalencePass`、`newPolicyZeroFailures`、`legacyUntouched`、`hpBlockedNoDispatch`。
- 性能：greedy/random/score/mcts 局/秒与决策密度见 `validation.json → performance`；新管线 gps 在 worker=2 小批实测，生产 worker 上调后复测。

## 6. 未接入与局限

- 外部/自对弈桥接 blocked：`hp`（HearthPilot）、`league`（checkpoint 池自对弈）、`openai`（其他开源 AI）对局均 0 派发；phase 2/3 目标配比保留，待对应适配器交付并置 ready 后启用。
- `score` 为单层前瞻，`mcts` 为轻量 UCT（Playouts=8 / Depth=6）；估值为公开信息启发式，非完整隐藏信息博弈求解。
- 牌组池引擎快照可解析 8 职业；Shaman/Hunter/Demon Hunter 待引擎补可解析夹具后纳入；DECK_DB 11 职业候选池见 `mix-design.json → deckDbPool`。
