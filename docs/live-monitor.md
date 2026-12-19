# KAMIDAI 实时 AI 对局 / 训练监控面板

分支：`feat/live-monitor`
独立 worktree：`D:\DSH\Future\kamidai-monitor`（基于 `origin/main`，未合并 main）
监听端口：`5190`（与主仓库预览 `5178`、CDP `9223` 不冲突）

## 1. 功能概览

- **对局直播区**：实时展示当前 AI 对局——双方英雄 / 血量 / 护甲 / 法力（含过载位）/ 武器 / 地标 / 奥秘数量 / 牌库 / 坟场 / 疲劳 / 回合；场面随从带卡名、攻/血、状态词条（嘲讽 / 圣盾 / 突袭 / 冲锋 / 潜行 / 冻结 / 风怒 / 吸血）与可否攻击标识；己方手牌完整可见，对手手牌**只显示张数与牌背**，不携带任何牌名 / 费用 / 描述。
- **AI 决策解释区**：最终动作与卡牌预览；候选动作列表（静态胜率 / 推演胜率 / 综合价值 / 波动 / 推演深度与耗时 / 最终理由）；对手卡组推断后验（Top-K 卡组概率条、未知概率质量、流派混合、关键威胁），仅使用公开信息。
- **监控数据区**：数据来源、已跑局数、决策样本、迭代 / 世代、局 / 秒吞吐、胜率（对启发式 / 对上一代）、平均回报、价值 logloss、SoloStone 对局与决策样本、parity 覆盖率；胜率 / 奖励双曲线；可在「训练流」与「单局回放」间切换。
- **回放**：每局动作序列存为 JSONL（`monitor-data/replays/`，另含内存环形缓冲），面板可加载任意一局，滑块逐步拖动，支持自动播放 / 暂停 / 上一步 / 下一步。
- **权重与卡面**：面板顶部实时显示当前权重版本 / 训练日期 / 未知牌组胜率；卡牌带卡名、费用、攻血、类型、关键词、描述文本；卡面优先 512px HD（`cardart-hd`），回退 128px（`cardart`），缺失时为 CSS/SVG 占位图；悬浮 / 点击卡牌弹出大图与完整描述。
- **隐私掩码（默认开启）**：事件在生产者与服务端两层做字段级掩码；`truth` 整段丢弃。完整对手数据只有显式 `godView=true` 才允许出现（调试用途），SoloStone 源同样适用。

## 2. 启动方式

前置：Node 22（内置 `fetch` / `WebSocket`，零外部依赖）；SoloStone 已构建产物在主仓库 `.tmp/hssim`，dotnet SDK 在 `.tmp/dotnet-sdk`（路径可用环境变量覆盖）。

```powershell
# 1) 启动监控服务（静态面板 + SSE + REST + 事件接收 + 卡面托管 + 权重元信息）
node scripts/monitor-server.mjs
# 可选参数：--port 5190  --data-dir <回放目录>

# 2a) 另开终端：接入 SoloStone 真实训练对局（推荐）
node scripts/monitor-solostone.mjs --games 0 --delay 60
# 参数：--games 局数（0 = 持续循环） --delay 每步节流 ms  --suite classic  --policy greedy
# 环境变量覆盖：KAMIDAI_HSSIM_EXE / KAMIDAI_DOTNET / KAMIDAI_MAIN_ROOT / KAMIDAI_MONITOR_PORT

# 2b) 备选：真实引擎 + 最强 AI（strong/expertChooseAction）自对弈采集
node scripts/monitor-play.mjs --monitor --games 1 --seed 4242 --delay 60 --budget 420

# 3) 浏览器打开
http://127.0.0.1:5190/
```

常驻进程 pid 写入 worktree 根目录：`.monitor.pid`（服务）、`.monitor-ss.pid`（SoloStone 推流）。

### 自测

```powershell
node scripts/monitor-test.mjs
```

覆盖：静态面板、`/api/status`、`/api/weights`、`/ingest` 事件、回放列表与单局 JSONL、SSE 推送、卡面托管与占位图、**默认事件不含对手手牌 cardId/name/牌库内容/奥秘身份/真相**、`godView=true` 才保留完整手牌、404 兜底。

## 3. 目录结构

```
monitor/
  index.html        面板页面（单页）
  style.css         暗色炉石风主题，响应式（桌面双栏 / 移动端堆叠）
  app.js            渲染：棋盘 / 决策 / 后验 / 指标 / 图表 / 回放 / 弹窗 / SSE 订阅
scripts/
  monitor-common.mjs     掩码 + 卡牌 id 解析 + SoloStone 观测映射 + 权重元信息
  monitor-server.mjs     Node 内置 http 服务：SSE / 静态 / REST / ingest / 回放落盘 / 卡面托管
  monitor-play.mjs       真实 AI 对局采集（strong 策略，掩码对齐）
  monitor-solostone.mjs  拉起 HsSim hidden 对局，读 obs JSONL，映射后 POST /ingest
  monitor-shot.mjs       CDP 截图脚本（1440×900 与 390×844 两档视口）
  monitor-test.mjs       自动化自测（含掩码断言）
monitor-data/         运行时回放 JSONL（已 gitignore，由脚本生成）
docs/shots/           实测截图
```

## 4. SoloStone 接入方式

- **进程**：适配器按局拉起已构建的 `HsSim.exe`（或 `dotnet HsSim.dll`），子命令 `hidden`，参数 `--suite classic --games 1 --workers 1 --policy greedy --obs-games 1 --obs-out <jsonl> --light`；环境注入 `DOTNET_ROOT` / `PATH` / `NUGET_PACKAGES` / `TEMP` 等，cwd 为主仓库 `third_party/SoloStone`。
- **观测映射**：`obs.self` 为当前行动方，按 `playerSide` 映射到面板固定左右侧；公开观测（双方英雄/血甲/法力/武器/地标/奥秘数量/场面/手牌张数/牌库张数/疲劳/回合）转成快照；`truth.opponentDeck` / `truth.opponentHand` / `truth.opponentPlayed` 整段不进入任何事件。
- **卡牌 id 映射**：SoloStone id（如 `CS2_200`、`EX1_619`）规范化后匹配本仓库 cardId（`hs_cs2_200` 等）；命中后统一取本仓库卡名 / 描述 / 卡面，攻血仍取对局实时值。
- **动作识别**：通过相邻观测 `played` 列表差分得到本步打出的牌；目标信息 SoloStone 观测未暴露，记为「目标未知」。
- **后验推断**：对手已公开打出的牌映射为本仓库 id 后，调用 `beliefFor(heroId, playedIds)` 得到 Top-K 卡组概率、未知质量与流派混合；不读取对手真实牌库。
- **指标**：上报来源 `solostone`、策略、套牌、局数、决策数、决策/秒、样本数、迭代、胜负场、奖励 / 损失（SoloStone 贪心策略下为 null）、当前权重元信息。

## 5. 事件与 REST 接口

`POST /ingest` 请求体为 JSON 事件；服务端补充 `id` / `ts`，做字段级掩码，按 `gameId` 归入回放并通过 SSE 广播；事件即写即落盘（持久化文件始终只含掩码后的公开事件）。

| `kind` | 用途 | 主要字段 |
| --- | --- | --- |
| `snapshot` | 局面快照 | `gameId`, `source`, `snapshot{turn,active,winner,players}` |
| `decision` | 决策明细 | `gameId`, `source`, `acting`, `bestText`, `bestCard`, `candidates[]`, `depth`, `elapsedMs`, `winrate`, `lethal`, `desperation`, `reason`, `note` |
| `intel` | 对手卡组后验 | `gameId`, `source`, `intel{candidates,unknownMass,archetypeMix,keyThreats,summary}` |
| `metrics` | 训练 / 对局指标 | `metrics{source,policy,suite,games,decisions,decisionsPerSec,samples,iterations,winrate,reward,loss,weights}` |
| `gameend` | 对局结束 | `gameId`, `source`, `winner`, `turn`, `steps`, `metrics` |

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` 或 `/monitor/*` | 静态托管面板 |
| `GET` | `/events` | SSE：连接即推送回放列表、最近快照与最新指标；后续事件实时广播 |
| `GET` | `/api/status` | 训练账本 + 实时指标 + 权重元信息合并 |
| `GET` | `/api/weights` | 当前专家权重元信息（version / trainedAt / unseenWinrate / generations / games / samples / finalLogloss） |
| `GET` | `/api/replays` | 回放对局列表 |
| `GET` | `/api/replay/:id` | 单局回放 `{ meta, lines: [...] }` |
| `GET` | `/v5/cardart-hd/<cardId>.webp` | 512px 卡面（缺失回退 128px，再缺失返回 SVG 占位图） |
| `GET` | `/v5/cardart/<cardId>.webp` | 128px 卡面回退 |
| `POST` | `/ingest` | 接收事件（掩码后入库 / 广播） |
| `GET` | `/healthz` | 健康检查 |

### 公开快照结构（对手侧已掩码）

```json
{
  "turn": 18, "active": "player", "winner": null, "source": "solostone",
  "players": {
    "player": {
      "heroId": "paladin", "heroName": "Player",
      "hp": 29, "maxHp": 30, "armor": 0, "mana": 3, "maxMana": 3, "fatigue": 0,
      "handCount": 5, "deckCount": 24, "secretCount": 0, "secretsFired": 0,
      "weapon": null, "locations": [], "hand": [],
      "board": [{ "cardId": "hs_cs2_101t", "name": "白银之手新兵", "cost": 1, "atk": 1, "hp": 1, "kw": [], "text": "", "art": "/v5/cardart-hd/hs_cs2_101t.webp" }]
    },
    "enemy": { "…同结构，手牌只留 handCount、牌库只留 deckCount、奥秘只留 secretCount…" }
  }
}
```

## 6. 实测结果

### 自动化自测（`scripts/monitor-test.mjs`）

- 通过 **23 / 23**：面板静态资源、`/api/status`、`/api/weights`、`/ingest` 快照与终局、回放列表 / 单局 JSONL / 胜负、SSE 快照与回放列表、卡面 HD 回退与 SVG 占位、**默认掩码无对手手牌 / 牌库 / 奥秘身份 / 真相泄漏**、`godView=true` 显式开关生效、404 兜底。

### SoloStone 真实对局推流

- `monitor-solostone.mjs --games 0 --delay 60`：持续拉起 HsSim `hidden` 对局，单 worker、按 60ms 节流；实测每局 73 决策 / 约 9–10s，事件经 `POST /ingest` 推送，SSE 实时可见，回放落盘可拖动。
- 面板来源徽标显示「来源：SoloStone 对局」，权重条显示 `v6.5 · 2026-12-18 · 未知牌组胜率 81%`。

### 两档视口截图

| 视口 | 文件 | 实测结论 |
| --- | --- | --- |
| 1440×900（桌面） | `docs/shots/monitor-desktop-1440x900.png` | 双栏：棋盘 / 决策 / 后验 / 指标同屏；场面随从卡面 + 中文卡名 + 词条；对手手牌仅牌背；Top-5 后验概率条 + 未知质量 + 流派混合；10 项指标瓦片与双曲线正常渲染。 |
| 390×844（移动端） | `docs/shots/monitor-mobile-390x844.png` | 纵向堆叠：棋盘 → 决策 → 后验 → 指标；手牌 / 随从自动换行；候选表压缩；图表全宽；无横向溢出。 |

截图复现：

```powershell
node scripts/monitor-shot.mjs --width 1440 --height 900 --out docs/shots/monitor-desktop-1440x900.png
node scripts/monitor-shot.mjs --width 390  --height 844 --out docs/shots/monitor-mobile-390x844.png
```

### 回归测试（共享代码未破坏）

| 脚本 | 结果 |
| --- | --- |
| `node scripts/v5-test.mjs` | 130,987 passed / 0 failed |
| `node scripts/v61-test.mjs` | 70 passed / 0 failed |
| `node scripts/v63-hidden-test.mjs` | 11 passed / 0 failed |
| `node scripts/v65-test.mjs` | 69 passed / 0 failed |

## 7. 局限与后续

- **SoloStone 策略无模型评分**：当前 `hidden` 跑的是内置贪心策略，不输出模型候选 / 胜率 / 搜索深度；候选区标注「当前策略未输出候选评分」。候选评分 / 推演深度 / 耗时明细来自 `monitor-play.mjs` 的 strong/expertChooseAction 链路。
- **动作目标不可见**：SoloStone 观测未暴露攻击 / 法术目标，日志只给到本步打出的牌，目标记为未知；需要改 C# 观测器补 `task.source/target` 才能在面板还原完整动作链。
- **卡名 / 卡面覆盖**：SoloStone 经典卡与本仓库卡池按 id 映射；未命中的卡保留原名与占位图，描述为空；部分 HD 卡面缺失时回退 128px。
- **英雄名中文化**：SoloStone 上报的英雄名 / 职业为原始值（如 `Player`、`Seraph, the Arbiter`），尚未全部映射为本仓库中文名。
- **后验覆盖**：卡组推断基于本仓库牌组库；SoloStone 职业名与我方 heroId 做了小写归一，未收录的流派会落入未知质量。
- **指标来源**：胜率 / 奖励 / 损失曲线主要来自训练账本 `history`；SoloStone 贪心对局不上报 reward/loss（为 null）。权重元信息每次请求 `/api/weights` 现读主仓库文件，未做 mtime 轮询热重载。
- **回放容量**：内存环形缓冲上限 600 条事件；单局回放落盘单文件上限 2000 步，超出按 FIFO 裁剪。
- **未改动共享模块**：决策解释复用 `analyzeBestMove`、卡组推断复用 `inferOpponentDeck` / `beliefFor` 的公开接口；未对 `expert.js` / `deck-intel.js` / `engine.js` 做行为变更。
