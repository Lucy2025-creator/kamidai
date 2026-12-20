# KAMIDAI 实时 AI 对局 / 训练监控面板

状态：v7.0.0 起已合并进 `main`（原独立分支 `feat/live-monitor` 保留历史 commit）
监听端口：`5190`（与主仓库预览 `5178`、CDP `9223` 不冲突）

## 1. 功能概览

- **对局直播区**：实时展示当前 AI 对局——双方英雄 / 血量 / 护甲 / 法力 / 武器 / 地标 / 奥秘数量 / 牌库 / 疲劳 / 回合；场面随从带卡名、攻血、词条与可攻击标识；己方手牌完整可见，对手手牌**只显示张数与牌背**，不携带任何牌名 / 费用 / 描述。
- **AI 决策解释区**：最终动作与卡牌预览；**每步真实候选明细**：候选动作、评分 `score`、胜率 `winrate`、搜索深度 `depth`、候选宽度 `width`、推演数 `rollouts`、耗时 `elapsedMs`（ms）、中文理由 `reason`、权重版本 `weightsVersion`，以及局号 / seed / 牌组 / 行动方；对手卡组推断后验（Top-K、未知质量、流派混合、威胁），仅用公开信息。
- **监控数据区**：数据来源、已跑局数、累计决策样本、迭代 / 世代、决策 / 秒、我方对局胜率（胜/负场）、当前牌组 + seed + 胜负、平均回报、价值 logloss、SoloStone 对局统计、胜率 / 奖励双曲线。
- **历史对局列表**：展示最近对局「牌组 vs 牌组 · seed · 胜负 · 步数 · 结束时间」，点击即切换到单局回放；回放支持滑块 / 上一步 / 下一步 / 自动播放。
- **精选回放（v7.3 默认页）**：首页默认打开「精选回放」池，容量 1,000 的实时滚动精选局；列表卡片含双方英雄 / 牌组 / 回合 / 胜负 / 对手类型 / 精选标签，支持职业 / 对手 / 胜负 / 标签筛选与分页；回放视图提供逐步播放 / 暂停 / 上一步 / 下一步 / 进度条 / 0.5–4× 倍速、完整棋盘、动作日志、对手卡组后验（Top-K / 预测 30 张 / 熵 / 85% 触发）、候选评分（评分 / 胜率 / 深度 / 宽度 / 推演数 / 耗时 / 理由）与我方胜率曲线。「对局直播」作为次级 tab 保留。
- **进步追踪（v7.3.1）**：次级 tab 提供阶段配比、精选池滚动胜率 + 95% CI、轮次 ELO / 强度榜、卡组识别 / 搜索 / 触发分层指标、对手分项、100M 里程碑与进度 / gps / ETA；数据经 `GET /api/progress` 聚合只读训练 / 评测 JSON，缺失降级、来源口径可见，SSE `type=progress` + 8s 轮询兜底。
- **权重与卡面**：顶部实时显示当前权重版本 / 训练日期 / 未见牌组胜率；卡牌带卡名、费用、攻血、类型、关键词、描述；卡面优先 512px HD、回退 128px、缺失返回 SVG 占位；点击卡牌弹出大图与完整描述。
- **隐私掩码（默认开启）**：事件在生产者与服务端两层做字段级掩码；`truth` 整段丢弃；对手手牌 / 牌库 / 奥秘身份永不进入默认事件；完整对手数据只有显式 `godView=true` 才允许出现（调试用途）。

## 2. 启动方式

前置：Node 22；SoloStone 已构建产物在主仓库 `.tmp/hssim`（含 v7.0 `oracle` 桥接），dotnet SDK 在 `.tmp/dotnet-sdk`（可用环境变量覆盖）。

```powershell
# 1) 启动监控服务（静态面板 + SSE + REST + ingest + 卡面托管 + 权重元信息）
node scripts/monitor-server.mjs
# 可选：--port 5190  --data-dir <回放目录>

# 2a) SoloStone 模型策略推流（v7.0 默认 policy=model，持续循环）
node scripts/monitor-solostone.mjs --games 0 --delay 40
# 参数：--port 5190  --games 局数（0=持续）  --delay 每步节流 ms  --suite classic
#       --policy model|greedy|random|first（默认 model）  --seed-base N（默认按启动时间派生，每局 seed+1）

# 2b) 备选：KAMIDAI 引擎 + 最强 AI 自对弈采集
node scripts/monitor-play.mjs --monitor --games 1 --seed 4242 --delay 60 --budget 420

# 3) 浏览器打开
http://127.0.0.1:5190/
```

### 自测（v7.0 扩展）

```powershell
node scripts/monitor-test.mjs
```

覆盖：静态面板、`/api/status`、`/api/weights`、`/ingest` 事件与回放、SSE、卡面托管/占位、**默认事件不含对手手牌 cardId/name、无对手牌库/奥秘身份、无 truth**、`godView=true` 显式开关、404 兜底、**回放元信息含胜负/seed/双方牌组与中文标签**、**模型桥接返回合法动作下标 + 真实候选动作/评分/胜率/深度/宽度/推演数/耗时/理由/权重版本**——共 **29/29** 通过。

## 3. 目录结构

```
monitor/
  index.html        面板页面（单页）
  style.css        暗色主题，响应式（桌面双栏 / 移动端堆叠）
  app.js            棋盘 / 决策 / 后验 / 指标 / 图表 / 历史列表 / 回放 / 弹窗 / SSE
  showcase.js       精选池列表 / 筛选分页 / 回放播放器 / 后验 / 候选 / 胜率曲线
  progress.js       进步追踪视图：拉取 / 渲染 / 8s 轮询 / SSE 增量刷新
scripts/
  monitor-common.mjs     掩码 + 卡牌 id 解析 + SoloStone 观测映射 + 权重元信息（含 readExpertModel）
  monitor-model.mjs      v7.0 模型决策桥接：20 维公开特征 + 合法动作评分 + 候选明细
  monitor-server.mjs     Node 内置 http：SSE / 静态 / REST / ingest / 回放落盘 / 卡面托管 / /api/progress
  monitor-play.mjs       真实 AI 对局采集（strong 策略，掩码对齐）
  monitor-solostone.mjs  v7.0 逐局随机 seed + 模型策略 oracle 桥接 + 事件推送
  monitor-shot.mjs       CDP 截图脚本（1440×900 / 390×844）
  showcase-pool.mjs      精选对局池：容量 1000 / 滚动淘汰 / 索引恢复 / 落盘 / 入库掩码
  v73-showcase-worker.mjs 旁路异步采样 worker（轮换对手生成真实完整对局）
  progress-aggregator.mjs 进步追踪聚合：只读 JSON 汇总 + Wilson 95% CI + 缺失降级
  showcase-shot.mjs      精选回放 CDP 截图脚本
  progress-shot.mjs      进步追踪 CDP 截图脚本（5191 独立 data-dir）
  monitor-test.mjs       自动化自测（60 项）
monitor-data/（或 --data-dir）运行时回放 JSONL（gitignore）
docs/shots/           实测截图
```

## 4. SoloStone 接入（v7.0）

- **修复卡死同局**：旧版每局独立进程未传 `--seeds`，`HiddenRunner` 默认 seed 0 → 永远 `paladin-control vs paladin-control`、恒 73 步。v7.0 每局 `seed = seedBase + gameCounter`，显式 `--seeds k..k`；双方牌组由 `--decks` 白名单（8 套 classic 原版职业 fixture：`mage, mage-frost, warrior, warrior-control, priest, priest-combo, paladin, paladin-control`）按 seed 随机抽取。
- **模型策略桥接**：
  - C# 侧 `third_party/SoloStone/sim/HsSim/HiddenRunner.cs` 新增 `OracleBridge`：每步向 stdout 写一行 `{phase:"decision", gameId, step, turn, side, obs, legal:[{type,sourceId,sourceName,targetId,targetName,chooseOne}]}`，从 stdin 读 `{index, decision}` 并返回合法动作下标；`Program.cs` 支持 `--policy oracle`（`model` 映射为 oracle）。
  - 后台重定向 stdio 时 C# 默认控制台代码页为 GBK，会把 Node 回传的 UTF-8 中文 JSON 错位解码导致 `JsonException`；v7.0 在 `OracleBridge` 静态构造中统一 `Console.InputEncoding/OutputEncoding = UTF8(no BOM)`，Node 侧同时对回传 JSON 做纯 ASCII `\uXXXX` 转义，后台/前台均 0 失败。
  - Node 侧 `monitor-model.mjs`：`obs.self` 恒为当前行动方，按 `stateFeatures` 同口径构造 20 维公开特征（只读公开场面 + 己方手牌；不读对手手牌/牌库/奥秘 cardId/truth），对每个合法动作计算 `score = 0.5×位置胜率×3 + 0.5×动作启发式` 与 `winrate = sigmoid(z + (heuristic−1.5)×0.3)`，输出 `chosen / candidates / winrate / depth=1 / width / rollouts / elapsedMs / reason / weightsVersion`；每次请求重读主仓库 `src/v5/expert-weights.js`。
- **观测映射与掩码**：`obs.self` 按 `side`（`player` / `opponent`→`enemy`）映射到固定左右侧；己方（player）手牌可见；对手手牌/牌库/奥秘身份默认全部掩码；`truth` 不进入任何事件。
- **后验推断**：对手公开已打出的牌映射到本仓库 cardId 后调用 `beliefFor(heroClass, playedIds)`，得到 Top-K、未知质量与流派混合。
- **指标**：上报 `source=solostone`、`policy=model`、`games`（本次进程累计）、`samples`（累计决策样本）、`decisions`（本局步数）、`decisionsPerSec`、`winrate`、`playerWins`、`enemyWins`、`winner`、`gameIndex`、`seed`、`playerDeck`、`enemyDeck`、权重元信息。

## 5. 事件与 REST 接口

`POST /ingest` 请求体为 JSON 事件；服务端补充 `id` / `ts`，字段级掩码后按 `gameId` 归入回放、即写即落盘并通过 SSE 广播。

| `kind` | 用途 | 主要字段 |
| --- | --- | --- |
| `snapshot` | 局面快照 | `gameId`, `source`, `turn`, `snapshot{turn,active,winner,players}` |
| `decision` | 决策明细 | `gameId`, `source`, `acting`, `turn`, `step`, `bestText`, `bestCard`, `candidates[{text,cardId,target,action,score,winrate,heuristic,rollouts,depth,elapsedMs}]`, `winrate`, `depth`, `width`, `rollouts`, `elapsedMs`, `reason`, `weightsVersion`, `gameIndex`, `seed`, `playerDeck`, `enemyDeck`, `playerClass`, `enemyClass` |
| `intel` | 对手卡组后验 | `gameId`, `source`, `intel{candidates,unknownMass,archetypeMix,keyThreats,summary}` |
| `metrics` | 训练 / 对局指标 | `metrics{source,policy,suite,games,decisions,decisionsPerSec,samples,iterations,winrate,playerWins,enemyWins,winner,gameIndex,seed,playerDeck,enemyDeck,weights}` |
| `gameend` | 对局结束 | `gameId`, `source`, `winner`, `decisions`, `elapsedMs`, `gameIndex`, `seed`, `playerDeck`, `enemyDeck` |

`GET /api/replays` 返回回放列表：`{id,label,playerHero,enemyHero,startedAt,endedAt,actions,winner,decisions,seed,gameIndex,playerDeck,enemyDeck}`，`label` 形如 `paladin vs priest-combo · seed 19101 · 我方胜 · 138 步`。

## 6. 实测结果（v7.0）

### 自动化自测

- `node scripts/monitor-test.mjs`：**29 / 29 通过**（旧 23 项 + 回放胜负元信息 2 项 + 模型桥接候选明细 4 项）。

### 连续对局实测（`--games 0 --delay 40`，worktree 主仓库脚本）

- 连续 12 局（`seeds 19098–19109`）：每局 seed 唯一、牌组组合不同（如 `priest-combo vs warrior-control`、`priest-combo vs warrior`、`paladin-control vs paladin-control`、`paladin vs priest-combo`、`warrior vs warrior-control` 等）、步数 **65–193 决策**（累计 **1505 决策样本**），胜负 **6 : 6**，`monitor-ss.err.log` **0 条错误**；每局进程正常退出码 0；每步 `decision` 事件均带真实候选数量、评分、胜率、`depth=1`、`width`、`rollouts`、`elapsedMs`（1–2ms）、`reason` 与 `weightsVersion=v6.5`。
- 每局回放落盘，快照含随从（最多 6 个）与己方手牌（最多 7 张）；对手手牌数量恒为 0（掩码生效）。

### 两档视口截图

| 视口 | 文件 | 实测结论 |
| --- | --- | --- |
| 1440×900 | `docs/shots/monitor-desktop-1440x900.png` | 双栏：棋盘（双方随从 + 己方手牌 + 对手牌背）/ 决策（候选评分表 + 深度/宽度/推演数/耗时/理由）/ 后验 / 指标 / 历史对局列表；无横向溢出。 |
| 390×844 | `docs/shots/monitor-mobile-390x844.png` | 纵向堆叠：棋盘 → 决策 → 指标 → 历史列表；候选表 5 列细分、图表全宽；无横向溢出。 |

```powershell
node scripts/monitor-shot.mjs --width 1440 --height 900 --out docs/shots/monitor-desktop-1440x900.png
node scripts/monitor-shot.mjs --width 390  --height 844 --out docs/shots/monitor-mobile-390x844.png
```

## 7. 局限与后续

- **模型决策桥接为 1 层（depth=1）候选评估**：`monitor-model.mjs` 对每个合法动作做「位置价值网胜率 + 启发式」打分，不含多步搜索 / 信念确定化 / MCTS rollout；`width = 合法动作数`，`rollouts` 等于候选数（每个候选 1 次位置评估）。
- **观测动作目标不完整**：`legal` 已含 `targetId/targetName`，但 `actionHeuristic` 对部分目标匹配仍按 uid/cardId 简化；起手换牌 `CHOOSE` 统一标记为「起手换牌 / 抉择」。
- **卡名 / 卡面覆盖**：SoloStone 经典卡与本仓库卡池按 id 映射；未命中的卡保留原名与占位图，描述为空。
- **英雄名中文化**：SoloStone 上报英雄名仍是原始英文（`Player` / `Seraph, the Arbiter` 等）。
- **权重未升级**：v7.0 训练/对抗评估未达替换门槛，面板显示仍是 v6.5 权重（未见牌组真实胜率 81%）。
- **回放容量**：内存环形缓冲上限 600 事件；单局落盘单文件上限 2000 步，超出 FIFO 裁剪。
- **常驻进程**：本机验证时服务/推流进程通过 `.tmp/monitor-srv.pid` / `.tmp/monitor-ss.pid` 记录；重启前用 Python `os.kill` 或任务管理器结束旧进程（Windows 下对后台重定向进程执行 `Stop-Process` 可能阻塞）。

## 8. v7.3 精选对局池 + 完整回放（M3）

### 8.1 入口与面板

- 首页默认打开「精选回放」池；「对局直播」作为次级 tab 保留，现有 SSE 直播流、100M 进度 / 指标 / 历史回放 / `/strength` 入口均不破坏。
- 列表卡片：双方英雄与职业、牌组名、回合数、步数、胜者、对手类型（`score / mcts / greedy / random`）、精选标签、时间；筛选（职业 / 对手类型 / 胜负 / 标签 / 关键词）+ 分页；SSE `type=showcase` 推送新入池对局。
- 回放视图：逐步播放 / 暂停 / 上一步 / 下一步、进度条拖拽、0.5× / 1× / 2× / 4× 倍速；完整棋盘（双方英雄 / 血甲 / 武器 / 地标 / 奥秘数量 / 法力 / 牌库 / 坟场 / 随从：卡面 + 卡名 + 费用 + 攻血 + 关键词 + 描述，点击看大图）；动作日志；对手卡组后验面板；候选评分面板；我方胜率曲线。

### 8.2 REST API

| 接口 | 说明 |
| --- | --- |
| `GET /api/showcase?hero=&class=&opponent=&result=&tag=&sort=&page=&pageSize=` | 精选池列表。筛选：`hero` 英雄关键词、`class` 职业、`opponent` 对手类型、`result` `player/enemy/draw`、`tag` 精选标签；`sort` `score`（默认）/ `newest` / `turns`；返回 `{total, page, pageSize, items:[meta]}`。 |
| `GET /api/showcase/:id` | 完整回放：`{meta, events:[...]}`，事件序列含逐步快照 / 决策 / 后验 / 终局。 |
| `POST /api/showcase/ingest` | 旁路 / 测试喂入一局：`{meta, events}`；服务端对事件再过一遍字段级掩码，按精选分数入池。返回 `{id, added, evicted, size}`。 |

### 8.3 容量、评分与淘汰规则

- **容量上限 1,000**，实时滚动；服务启动时从磁盘索引恢复（超容量兜底淘汰）。
- 精选分数：`score = 1.0 + Σ 标签权重 + 新鲜度加权`。标签权重：险胜 `close-win` 0.8、翻盘 `comeback` 1.2、长局 `long-game` 0.5、后验 ≥85% `high-confidence` 0.4、高分歧 `high-entropy` 0.3、斩杀线 `lethal` 0.9、奥秘博弈 `secret-game` 0.2、OTK `otk` 1.0；24h 内 +0.2、7 天内 +0.1。
- 淘汰规则：池未满直接入；已满时新局分数 **高于** 池内最低分，则淘汰最低分旧局（同分新局在前）；否则拒绝入池。最新对局只要分数达标即可进池，不设固定停留期。

### 8.4 落盘结构

```
<data-dir>/showcase/
  index.json                 # 池索引（meta 数组，上限 1000）
  replays/<id>.jsonl         # 每局完整回放，一行一事件
```

### 8.5 回放事件 schema

| `kind` | 主要字段 |
| --- | --- |
| `snapshot` | `turn`, `active`, `snapshot.players.{player,enemy}`：英雄名 / 血甲 / 法力 / 武器 / 奥秘数量 / 手牌张数 / 牌库张数 / 疲劳 / 场面随从 / 己方手牌详情；对手手牌只保留张数。 |
| `decision` | `acting`, `bestText`, `bestCard`, `chosen`, `candidates[{action,cardId,name,target,score,winrate,rollout,rollouts,depth,elapsedMs}]`, `winrate`, `depth`, `width`, `rollouts`, `elapsedMs`, `lethal`, `desperation`, `reason`, `weightsVersion`。 |
| `intel` | `topDecks[{deckId,name,archetype,probability}]`, `confidence`, `entropy`, `unknownMass`, `keyThreats`, `fullDeckPrediction[]`（后验推断 30 张）, `posterior[]`, `threshold85`（置信 ≥0.85 触发）, `observed[]`。 |
| `gameend` | `winner`, `turn`, `steps`。 |
| `meta` | 双方英雄 / 职业 / 牌组名、`opponentType`、`winner`、`turns`、`steps`、`tags`、`seed`、`maxConfidence`、`maxEntropy`、`winrateCurve[{turn,acting,winrate}]`、权重元信息。 |

### 8.6 旁路异步采样 worker

```powershell
# 独立进程生成真实完整对局，写入指定 data-dir 的 showcase 池
node scripts/v73-showcase-worker.mjs --games 3 --data-dir .tmp-monitor-data-v71
# 参数：--games N（0=持续循环）  --interval ms（局间间隔，默认 2500）
#       --policy rotate|greedy|score|mcts|random（默认 rotate 轮换）
#       --budget-ms 30  --max-steps 360  --seed-base N
```

- **低负载设计**：并发 1，局间 `interval` 休眠；决策评估用轻量预算（`budgetMs` 默认 30、rollouts 2、候选 6、深度 1）；不读取、不写入训练产物目录，不阻塞 SoloStone 100M 生产。
- **对手类型覆盖**：`score`（盘面评分）、`mcts`、`greedy`（贪心）、`random`（随机）；后续 HearthPilot 桥接可直接扩展策略表。
- **隐藏信息合规**：所有快照走 `maskEngineSnapshot` 掩码；对手手牌 / 牌库 / 奥秘身份 / 英雄牌 / 任务 / `truth` 整段不入库；后验 Top-K 与「预测 30 张」均为公开信息推断，不是对手真实牌表。

### 8.7 测试与截图

- 自动化自测：`node scripts/monitor-test.mjs`，**50 / 50 通过**。新增断言覆盖：列表分页结构、完整回放字段（候选评分 / 胜率 / 深度 / 宽度 / 推演数 / 耗时 / 理由、后验 Top-K / 熵 / 置信 / 预测 30 张 / 85% 触发）、容量上限 1,000、滚动淘汰（低分拒绝入池、高分淘汰最低分旧局）、筛选 / 分页、隐藏信息泄漏（对手手牌 / 牌库 / 奥秘 / 英雄牌 / 任务 / `truth` 不得出现）、404、旧 `/api/status` `/api/replays` `/api/strength` 不破坏。
- 本次验证全部在 **5191 测试端口** + 独立 data-dir `.tmp-monitor-showcase-test`；未重启 5190，未停止 SoloStone 后台。
- 双视口截图（CDP headless Edge）：

| 视口 | 文件 | 实测结论 |
| --- | --- | --- |
| 1440×900 | `docs/shots/showcase-desktop-1440x900.png` | 精选列表：卡片 / 筛选 / 分页 / 容量徽标；无横向溢出。 |
| 1440×900 | `docs/shots/showcase-desktop-replay-1440x900.png` | 回放：棋盘 + 手牌 + 动作日志 + 候选评分表 + 后验 Top-K + 预测 30 张 + 胜率曲线；无横向溢出。 |
| 390×844 | `docs/shots/showcase-mobile-390x844.png` | 移动端列表纵向堆叠；无横向溢出。 |
| 390×844 | `docs/shots/showcase-mobile-replay-390x844.png` | 移动端回放：棋盘 → 决策 → 后验 → 预测牌组 → 胜率曲线纵向堆叠；无横向溢出。 |

```powershell
node scripts/showcase-shot.mjs --width 1440 --height 900 --out docs/shots/showcase-desktop-1440x900.png
node scripts/showcase-shot.mjs --width 1440 --height 900 --out docs/shots/showcase-desktop-replay-1440x900.png --replay 1
node scripts/showcase-shot.mjs --width 390  --height 844 --out docs/shots/showcase-mobile-390x844.png
node scripts/showcase-shot.mjs --width 390  --height 844 --out docs/shots/showcase-mobile-replay-390x844.png --replay 1
```

### 8.8 对 SoloStone 吞吐的影响（实测）

- 基线（worker / CDP 启动前）：`rollingGamesPerSec ≈ 1863`，`sessionGamesPerSec ≈ 1967`，累计 41.77M 局。
- 旁路 3 局 + 4 次 headless Edge 截图后：`rolling ≈ 1358`，`session ≈ 1956`，累计 42.63M 局仍在持续推进。
- 说明：滚动 gps 受短时并发 burst（worker 评估 + CDP 启动）影响波动明显；**session gps 基本持平**。生产形态下 worker 为并发 1、局间 2.5s 休眠，且不跑 CDP，对 100M 生产的占用预期更低；正式挂生产前建议再做一轮长时 gps 对比。

### 8.9 局限与后续

- **快照体积**：逐步快照携带随从 / 手牌完整卡面与描述，单局回放约 0.7–1.0 MB；满池 1,000 局磁盘占用可观，后续可做快照裁剪（只保留面板需要的字段）与历史压缩。
- **候选列表截断**：`width = 合法动作数`，候选展示截断为前 6；`rollouts` 为每候选 1 次位置评估，不含多步 rollout。
- **模型桥接**：决策评分 / 胜率由本地 v6.5 权重 + 启发式桥接给出；HearthPilot / 开源 AI 桥接尚未接入，后验与候选解释随引擎权重升级而增强。
- **生产写入**：本次测试数据在独立 data-dir；生产 data-dir 的精选池由 Organizer / M3 worker 挂载写入，5190 最终由 Organizer 重启并做生产目录验收。

## 9. v7.3.1 进步追踪视图（M3.1）

### 9.1 入口与面板

- 顶栏三 tab：**精选回放**（默认页）/ **进步追踪** / **对局直播**；既有精选池、回放播放器、SSE 直播流与旧接口全部保留不破坏。
- 进步追踪分区：概览卡（权重版本 · 100M 进度条 · 当前阶段 · HP 桥接状态）、阶段配比、精选池滚动胜率 + 95% CI 折线、轮次 ELO / 强度榜、能力指标（卡组识别 / 搜索 / 触发分层）、对手分项记录、100M 里程碑时间线。
- 所有指标均标注**来源与口径**；缺失字段降级为 `null` / 显示「—」，不伪造、不编造 SoloStone 非模型对局的胜率。

### 9.2 REST API：`GET /api/progress`

聚合只读训练 / 评测 JSON，返回结构：

| 块 | 内容 | 来源文件 |
| --- | --- | --- |
| `weights` | 权重版本 / 训练日期 / 未见牌组胜率 | 主仓库权重元信息（`monitor-common.readWeightsMeta`） |
| `phase` | 当前阶段（id/name/untilGames/hpAllowed/opponents）、全阶段配比、`hpBridge` 与 `bridges{hp,league,openai}` 桥接状态 | `training/v73/solo/mix-design.json` |
| `winrate` | 精选池滚动对局数 / 胜 / 负 / 平 / 胜率 / Wilson 95% CI / 近 100 局折线序列；`source` 注明「精选池旁路 JS 引擎对局；非 SoloStone 非模型对局」 | 精选池（showcase pool）真实对局 |
| `elo` | 当前榜节点（id/elo）、节点榜（elo + 区间 + 对局数 + 胜负）、轮次列表、相对上一轮差值 / 基线注记 | `training/strength/round-index.json`、`training/strength-report.json` |
| `belief` | 各对手 Top-1 准确率、胜率 + CI、触发正确 / 错误分层；平均 Top-1、校准 ECE | `training/v73/belief/smoke.json` |
| `search` | 迭代 / 累计局数 / 决策数 / 搜索比 / 平均回报 / 熵 / 深度 / 宽度 / 世界数 / 预算 / PUCT C / 确定化 | `training/v73/train/summary.json` |
| `milestones` | 每 1M 局里程碑：累计局数、Top-1/Top-5/置信度/熵、关键牌召回 / 曲线匹配 / Combo 召回、与上一轮 delta、显著性标注 | `training/milestones/timeline.json` |
| `opponents` | `opponentMix` 配比与 `opponentRecord` 分项（random/greedy/score/mcts/deployed/leagueSelf，含对局 / 胜负 / 胜率 / Wilson CI） | `training/v73/train/summary.json` |
| `progress` | 100M 目标、累计局数、滚动 gps、会话 gps、剩余局数、ETA（秒） | `training/v71/solo/status.json`（回退 `train/summary.cumGames`） |

- **缺失降级**：任一源文件缺失或字段为空，对应块 / 字段为 `null`，聚合不抛错；`rollingGamesPerSec` 等数值允许为 `null`。
- **桥接状态如实标注**：HP / league / openai 桥接未就绪时显示 `status=blocked`、`ready=false`，并注明「未接入前不派发对应对局、不伪造样本」；阶段 2/3 的 HP / 联赛槽位仅在 `ready` 后进入。
- **里程碑显著性**：源 JSON 无显著性字段时标注「同源 / 不显著 / 样本不足」；有 `delta.significance` 则沿用源口径。

### 9.3 推送频率与低负载设计

- 服务端：`progressTimer` 每 **10s** 调用 `refreshProgress()`；聚合签名（累计局数 / 里程碑数 / 当前 ELO / 权重版本 / 胜率对局数 / 胜场）变化才经 SSE 广播 `type:"progress"`，签名不变不重复推送。
- 前端：进步追踪激活时每 **8s** 轮询 `/api/progress` 兜底；SSE `type=progress` 到达且视图激活时直接刷新。轮询间隔与服务端刷新周期分离，SSE 仅做增量提示，不在生产上高频推送。
- 聚合只读既有 JSON，不写训练产物目录，不阻塞 SoloStone 100M 生产。

### 9.4 测试与截图

- 自动化自测：`node scripts/monitor-test.mjs`，**60 / 60 通过**。progress 断言覆盖：顶层聚合块齐全（generatedAt / sources / weights / phase / winrate / elo / belief / search / milestones / opponents / progress）；100M 目标与累计局数；阶段当前名与 HP 桥接状态；ELO 当前节点与上一轮差值 / 基线注记；里程碑含识别 / 结构指标与显著性标注；winrate 来源口径；响应不含对手隐藏手牌 / 牌库 / 奥秘 / 英雄牌 / 任务 / `truth`；滚动 gps 缺失降级为 `null`；旧 `/api/status`、`/api/replays`、`/api/strength` 仍 200。
- 本次验证在 **5191 测试端口** + 独立 data-dir `monitor-data-progress-shot`（截图后清理）；未重启 5190，未停止 SoloStone 后台。
- 双视口截图（CDP headless Edge）：

| 视口 | 文件 | 实测结论 |
| --- | --- | --- |
| 1440×900 | `docs/shots/progress-desktop-1440x900.png` | 概览 / 配比 / 滚动胜率 + 折线 / ELO 榜 / 能力指标 / 对手分项 / 里程碑六分区渲染；无横向溢出。 |
| 390×844 | `docs/shots/progress-mobile-390x844.png` | 各分区纵向堆叠，概览 / 配比 / 胜率 / ELO / 指标 / 分项 / 里程碑全宽；无横向溢出。 |

```powershell
node scripts/progress-shot.mjs --width 1440 --height 900 --out docs/shots/progress-desktop-1440x900.png
node scripts/progress-shot.mjs --width 390  --height 844 --out docs/shots/progress-mobile-390x844.png
```

### 9.5 局限与后续

- **滚动胜率样本来自精选池旁路对局**，样本量与对手结构不等于生产 100M 对局；当前池内对局少时 CI 区间很宽，面板已如实展示区间。
- **轮次对比**：仅一轮（round-1 基线）时 `eloDelta=null`，差值注记为「round-1 基线，无上一轮对比」；多轮归档后自动显示相对上一轮差值与箭头。
- **桥接未接入**：HP / 开源 AI / 联赛自对弈桥接仍为 `blocked`，对应阶段配比与分项结果待桥接交付后由真实评测填充；当前不预填占位数值。
- **里程碑回顾**：历史里程碑报告未保留快照时，上一轮对比注记为「retrospective unavailable」，不回溯推断。