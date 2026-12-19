# KAMIDAI 实时 AI 对局 / 训练监控面板

分支：`feat/live-monitor`
独立 worktree：`D:\DSH\Future\kamidai-monitor`（基于 `origin/main`，未合并 main）
监听端口：`5190`（与主仓库预览 `5178`、CDP `9223` 不冲突）

## 1. 功能概览

- **对局直播区**：炉石式棋盘实时展示当前 AI 对局——双方英雄 / 血量 / 护甲、法力水晶、武器 / 地标 / 奥秘、手牌（己方可见，对手只显示牌背，遵循隐藏信息规则）、场面随从、当前回合；动作逐步更新并写入动作日志。
- **AI 决策解释区**：每一步展示候选动作列表与评估（静态胜率 / 推演胜率 / 综合价值 / 波动）、最终选择与原因、实时胜率；对手卡组推断后验（Top-K 卡组与概率、未知概率质量、关键威胁）。
- **监控数据区**：训练 / 对局实时指标——已跑局数、局/秒吞吐、样本数、当前迭代、胜率曲线（对快速启发式 / 对上一代）、平均回报与价值 logloss 曲线、SoloStone 对局与决策样本、parity 覆盖率；可在「训练流」与「单局回放」间切换。
- **回放**：每局动作序列存为 JSONL（`monitor-data/replays/`，另含内存环形缓冲），面板可加载任意一局，用滑块逐步拖动回放，支持自动播放 / 暂停 / 上一步 / 下一步。
- **上帝视角开关**：默认关闭，仅用于调试；开启后显示对手手牌完整信息。

## 2. 启动方式

前置：Node 22（内置 `fetch` / `WebSocket`，零外部依赖）。

```powershell
# 1) 启动监控服务（静态面板 + SSE + REST + 事件接收）
node scripts/monitor-server.mjs
# 可选参数：--port 5190  --data-dir <回放目录>
# 环境变量：KAMIDAI_MONITOR_PORT / KAMIDAI_MONITOR_DATA_DIR

# 2) 另开终端：用真实引擎 + 最强 AI 实跑对局并推送事件
node scripts/monitor-play.mjs --monitor --games 1 --seed 4242 --delay 60 --budget 100
# 参数：--games 局数  --seed 随机种子  --delay 每步间隔 ms  --budget 单步决策预算 ms
# 不启用监控时直接运行 `node scripts/monitor-play.mjs` 只跑对局并打印摘要（不联网、不影响现有测试与性能）。

# 3) 浏览器打开
http://127.0.0.1:5190/
```

### 自测

```powershell
node scripts/monitor-test.mjs
```

覆盖：静态面板、`/api/status`、`/ingest` 事件接收、回放列表与单局 JSONL、SSE 推送、404 兜底。

## 3. 目录结构

```
monitor/
  index.html        面板页面（单页）
  style.css         炉石风暗色主题，响应式（桌面双栏 / 移动端堆叠）
  app.js            渲染：棋盘 / 决策 / 指标 / 图表 / 回放 / SSE 订阅
scripts/
  monitor-server.mjs  Node 内置 http 服务：SSE / 静态 / REST / ingest / 回放落盘
  monitor-play.mjs    真实 AI 对局采集脚本（可选 --monitor / KAMIDAI_MONITOR=1 推送）
  monitor-shot.mjs    CDP 截图脚本（1440×900 与 390×844 两档视口）
  monitor-test.mjs    自动化自测
monitor-data/         运行时回放 JSONL（已 gitignore，由脚本生成）
docs/shots/           实测截图
```

## 4. 事件格式

`POST /ingest` 请求体为 JSON 事件；服务端补充 `id` / `ts`，按 `gameId` 归入回放并通过 SSE 广播。

| `kind` | 用途 | 主要字段 |
| --- | --- | --- |
| `snapshot` | 局面快照 + 当步决策 + 卡组推断 | `gameId`, `side`, `snapshot`, `decision`, `intel`, `metrics`, `actionText` |
| `decision` | 单独推送决策明细（可选） | `gameId`, `side`, `decision` |
| `intel` | 单独推送对手卡组推断（可选） | `gameId`, `intel` |
| `metrics` | 训练 / 对局指标 | `metrics: { games, samples, iteration, gamesPerSec, activeSide }` |
| `gameend` | 对局结束，落盘回放 | `gameId`, `winner`, `turn`, `steps`, `metrics` |

### `snapshot` 结构（序列化自引擎状态）

```json
{
  "turn": 8, "active": "enemy", "winner": null, "seed": 4242,
  "players": {
    "player": {
      "heroId": "priest", "heroName": "安度因·乌瑞恩",
      "hp": 30, "maxHp": 30, "armor": 0, "mana": 1, "maxMana": 1, "fatigue": 0,
      "hand": [{ "cardId": "...", "name": "...", "cost": 1, "type": "spell", "atk": 0, "hp": 0, "kw": [], "race": null, "text": "..." }],
      "deckCount": 22,
      "board": [{ "uid": 12, "cardId": "...", "name": "...", "cost": 2, "atk": 2, "hp": 3, "kw": [], "race": null }],
      "weapon": null,
      "secrets": [], "location": null, "heroCard": null,
      "stats": { "cardsPlayed": 1 }
    },
    "enemy": { "…同结构…" }
  }
}
```

### `decision` 结构（来自 `analyzeBestMove`，复用 `expertChooseAction` / `strongChooseAction` 的候选与评分）

```json
{
  "best": { "type": "attack", "handIndex": null, "target": { "type": "hero", "side": "enemy" } },
  "bestText": "变形体 攻击 敌方英雄",
  "candidates": [
    { "action": { "type": "attack" }, "text": "变形体 攻击 敌方英雄",
      "stat": 0.55, "rollout": 1.0, "value": 0.77, "stochastic": 0 }
  ],
  "baseProb": 0.5, "winrate": 0.68, "staticWinrate": 0.5,
  "lethal": false, "desperation": false, "alpha": 0.5, "elapsedMs": 116,
  "summary": "按当前胜率最高的动作执行。"
}
```

### `intel` 结构（来自 `inferOpponentDeck` / `beliefFor`）

```json
{
  "heroId": "druid", "observed": ["..."],
  "candidates": [{ "id": "...", "name": "咆哮德", "probability": 0.12 }],
  "top": { "name": "咆哮德", "probability": 0.12 },
  "archetype": "midrange", "archetypeMix": { "…": 0 },
  "confidence": 0.12, "unknownMass": 0.37,
  "summary": "对手卡组推断：咆哮德 12% · 中速野兽德 12%（信息量：中）",
  "keyThreats": [{ "name": "玛洛恩", "cardId": "..." }]
}
```

## 5. REST 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` 或 `/monitor/*` | 静态托管面板 |
| `GET` | `/events` | SSE：连接即推送回放列表、最近快照与最新指标；后续事件实时广播 |
| `GET` | `/api/status` | 读取训练账本（`training/rl/summary.json`、`training/v67-rl-report.json`、`training/solostone/*-summary.json`、`training/card-effect-audit.json`）并合并实时指标 |
| `GET` | `/api/replays` | 回放对局列表（`id`, `label`, `playerHero`, `enemyHero`, `startedAt`, `endedAt`, `actions`, `winner`） |
| `GET` | `/api/replay/:id` | 单局回放：`{ meta, lines: [...] }`，`lines` 为按时间序的事件 JSONL 解析结果 |
| `POST` | `/ingest` | 接收事件（见上表）；`gameend` 时落盘 `monitor-data/replays/<id>.jsonl` |
| `GET` | `/healthz` | 健康检查 |

## 6. 实测结果

### 自动化自测（`scripts/monitor-test.mjs`）

- 通过 **13 / 13**：面板静态资源、`/api/status`、`/ingest` 快照与终局、回放列表 / 单局 JSONL / 胜负、SSE 快照与回放列表、404 兜底。

### 真实 AI 对局采集（`scripts/monitor-play.mjs --monitor`）

- 种子 `4242`：暗言术快攻牧 vs 咆哮德 → **我方胜**（38 步 / 回合 13），事件经 `POST /ingest` 推送，回放落盘可拖动回放。
- 面板读取到训练账本：累计 10,200,000 局 / 5,020,000 样本 / 20 轮；SoloStone 18,000 局、决策样本 1,185,141；parity 覆盖率 86.17%。

### 两档视口截图

| 视口 | 文件 | 实测结论 |
| --- | --- | --- |
| 1440×900（桌面） | `docs/shots/monitor-desktop-1440x900.png` | 双栏布局：棋盘 / 决策 / 指标同屏；3 个场面随从、双方手牌、6 条候选评估、Top-5 后验与威胁、10 项指标瓦片、双胜率 / 奖励曲线、回放滑块 19/39 均正常渲染。 |
| 390×844（移动端） | `docs/shots/monitor-mobile-390x844.png` | 纵向堆叠：棋盘 → 决策 → 指标；手牌与随从自动换行；候选表压缩；图表全宽；回放控制条位于底部，无横向溢出。 |

截图复现：

```powershell
node scripts/monitor-shot.mjs --width 1440 --height 900 --replay-step 18 --out docs/shots/monitor-desktop-1440x900.png
node scripts/monitor-shot.mjs --width 390  --height 844 --replay-step 18 --out docs/shots/monitor-mobile-390x844.png
```

### 回归测试（共享代码未破坏）

| 脚本 | 结果 |
| --- | --- |
| `node scripts/v5-test.mjs` | 130,974 passed / 0 failed |
| `node scripts/v61-test.mjs` | 70 passed / 0 failed |
| `node scripts/v63-hidden-test.mjs` | 11 passed / 0 failed |
| `node scripts/v65-test.mjs` | 69 passed / 0 failed |
| `vite build`（生产构建） | 通过：67 模块转换成功，产物 `dist/index.html` + CSS 291KB + JS 6.26MB（chunk 体积告警为既有现象） |

监控通道默认关闭：现有训练脚本未被改动；`monitor-play.mjs` 仅在 `KAMIDAI_MONITOR=1` 或 `--monitor` 时联网推送，不影响测试与对局性能。`monitor/` 为独立静态目录，不在 Vite 入口依赖图内，由 standalone Node 服务托管。

## 7. 局限与后续

- **SoloStone 实时 JSONL tail**：当前只读取 SoloStone 账本摘要（loop-summary / bench-summary），未对 SoloStone 进程输出做实时 tail 接入；后续可在 `monitor-server.mjs` 增加可选的日志文件跟随。
- **指标历史**：胜率 / 奖励曲线来自训练账本 `history`；实时训练流的逐局增量需要训练脚本按 `/ingest` 上报后才会进入曲线。
- **隐藏信息**：服务端快照保留完整局面（含对手手牌）仅供「上帝视角」调试；面板默认按隐藏信息规则只显示牌背。
- **未改动共享模块**：决策解释复用 `analyzeBestMove`、卡组推断复用 `inferOpponentDeck` / `beliefFor` 的公开接口；未对 `expert.js` / `deck-intel.js` / `engine.js` 做行为变更。
- **回放容量**：内存环形缓冲上限 600 条事件；单局回放落盘单文件上限 2000 步，超出按 FIFO 裁剪。
