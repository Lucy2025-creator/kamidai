# KAMIDAI 实时 AI 对局 / 训练监控面板

状态：v7.0.0 起已合并进 `main`（原独立分支 `feat/live-monitor` 保留历史 commit）
监听端口：`5190`（与主仓库预览 `5178`、CDP `9223` 不冲突）

## 1. 功能概览

- **对局直播区**：实时展示当前 AI 对局——双方英雄 / 血量 / 护甲 / 法力 / 武器 / 地标 / 奥秘数量 / 牌库 / 疲劳 / 回合；场面随从带卡名、攻血、词条与可攻击标识；己方手牌完整可见，对手手牌**只显示张数与牌背**，不携带任何牌名 / 费用 / 描述。
- **AI 决策解释区**：最终动作与卡牌预览；**每步真实候选明细**：候选动作、评分 `score`、胜率 `winrate`、搜索深度 `depth`、候选宽度 `width`、推演数 `rollouts`、耗时 `elapsedMs`（ms）、中文理由 `reason`、权重版本 `weightsVersion`，以及局号 / seed / 牌组 / 行动方；对手卡组推断后验（Top-K、未知质量、流派混合、威胁），仅用公开信息。
- **监控数据区**：数据来源、已跑局数、累计决策样本、迭代 / 世代、决策 / 秒、我方对局胜率（胜/负场）、当前牌组 + seed + 胜负、平均回报、价值 logloss、SoloStone 对局统计、胜率 / 奖励双曲线。
- **历史对局列表**：展示最近对局「牌组 vs 牌组 · seed · 胜负 · 步数 · 结束时间」，点击即切换到单局回放；回放支持滑块 / 上一步 / 下一步 / 自动播放。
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
  style.css         暗色主题，响应式（桌面双栏 / 移动端堆叠）
  app.js            棋盘 / 决策 / 后验 / 指标 / 图表 / 历史列表 / 回放 / 弹窗 / SSE
scripts/
  monitor-common.mjs     掩码 + 卡牌 id 解析 + SoloStone 观测映射 + 权重元信息（含 readExpertModel）
  monitor-model.mjs      v7.0 模型决策桥接：20 维公开特征 + 合法动作评分 + 候选明细
  monitor-server.mjs     Node 内置 http：SSE / 静态 / REST / ingest / 回放落盘 / 卡面托管
  monitor-play.mjs       真实 AI 对局采集（strong 策略，掩码对齐）
  monitor-solostone.mjs  v7.0 逐局随机 seed + 模型策略 oracle 桥接 + 事件推送
  monitor-shot.mjs       CDP 截图脚本（1440×900 / 390×844）
  monitor-test.mjs       自动化自测（29 项）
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