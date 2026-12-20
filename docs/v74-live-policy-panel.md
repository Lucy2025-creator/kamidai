# v7.4 在线策略分布实时学习面板（policy-live）

> 监控 5190 · 进步追踪 tab 内新区块；API `GET /api/live-policy`；零外部依赖（Canvas 折线 + 原生 fetch / SSE）。
> 配套文档：[live-monitor.md 第 10 节](./live-monitor.md#10-v74-在线策略分布实时学习policy-live接入)。

## 1. 数据来源与 schema

训练进程（`scripts/v74-policy-live*`，属另一智能体）按以下约定落盘到 `training/v74/live-policy/`：

| 文件 | 内容 | 缺失行为 |
| --- | --- | --- |
| `status.json` | `running, totalGames, winrate, gamesPerSec, updateMsAvg, lastEval, curve`（可选 `gpu` 字段、`weightsVersion`） | `status=null`，面板标注暂无数据 / GPU 未采样 |
| `curve.json` | 训练曲线原始结构 | `curve=null` |
| `events.jsonl` | 每行一局事件（schema 见下） | `events=[]`，stats 降级为空局 |
| `ablation.json` | 消融摘要 `summary` + 分项 `cards[{name,winrate,games,delta,note}]` | 不渲染消融卡片 |

事件字段（schema `v7.4-live-policy-1`）：

```
schema, gameId, ts, episode, opponent, winner, reward, shaping,
rollingWinrate100, entropy, policyLoss, valueLoss, evalScore, evalDelta,
weightsVersion, elapsedMs
```

离线再分析读取 `training/v74/reanalysis/run-summary.json`（回退 `rounds.json`）；GPU 采样读取 `training/v74/env/gpu-accel.json`，回退 `status.gpu`。

## 2. API：`GET /api/live-policy[?limit=100]`

### 2.1 响应结构

```json
{
  "schema": { "version": "v7.4-live-policy-1", "eventFields": [], "statusFields": [] },
  "status": { "...": "status.json 原始内容或 null" },
  "curve": { "...": "curve.json 原始内容或 null" },
  "ablation": { "...": "ablation.json 原始内容或 null" },
  "gpu": {
    "enabled": true,
    "device": "NVIDIA RTX 4060 Laptop",
    "utilizationPct": 72,
    "vramUsedMb": 5120,
    "vramTotalMb": 8192,
    "note": "CUDA 在线采样",
    "source": "training/v74/env/gpu-accel.json"
  },
  "reanalysis": {
    "source": "training/v74/reanalysis/run-summary.json",
    "generatedAt": "2026-12-20T13:07:22.615Z",
    "collection": { "games": 50, "decisions": 328, "samples": 300, "train": 240, "holdout": 60 },
    "search": { "totalMs": 1025, "avgMsPerState": 3.42, "visitsPerState": 8, "childrenPerState": 7.3 },
    "rounds": [
      {
        "index": 1, "key": "iter0-BC(behavior-onehot)", "label": "轮次 1 · 行为克隆 (BC)",
        "n": 60, "policyTop1": 0.25, "policyCE": 1.347, "valueLoss": 0.2679, "kl": 1.347, "top1Delta": null
      }
    ],
    "gate": [
      { "opponent": "raVsScore", "games": 24, "candWins": 5, "baseWins": 18, "draws": 1, "winrate": 0.208, "ci95": { "lower": 0.073, "upper": 0.412 } }
    ],
    "roundsTotal": 3,
    "pipeline": { "switchGames": 66153000, "id": "v74-on-policy", "note": "旧 SoloStone 管线在 66,153,000 局切换为 v74-on-policy 在线策略" }
  },
  "events": [ { "schema": "v7.4-live-policy-1", "...": "尾部最近 N 局" } ],
  "stats": {
    "totalGames": 25, "games": 25, "wins": 17, "losses": 8,
    "winrate": 0.68, "ci95": { "lower": 0.476, "upper": 0.836 },
    "rollingWinrate100": 0.75, "gamesPerSec": 3.2, "updateMsAvg": 14.5,
    "entropyAvg": 1.34, "policyLossAvg": 0.64, "valueLossAvg": 0.605,
    "lastEval": 0.64, "evalDelta": 0.01, "evalDeltaBase": 0.25,
    "weightsVersion": "v7.4-live-r1",
    "opponents": { "greedy": 7, "score": 6, "mcts": 6, "random": 6 },
    "recentUps": [ { "episode": 25, "opponent": "random", "reward": 0.65, "evalScore": 0.65, "delta": 0.01 } ],
    "recentDowns": [ { "episode": 3, "opponent": "mcts", "reward": 0.31, "evalScore": 0.43, "delta": -0.01 } ],
    "limit": 100, "eventsCount": 25
  },
  "files": {
    "status": { "path": "...", "mtime": 1700000000000, "size": 120 },
    "curve": { "...": null }, "events": { "...": null }, "ablation": { "...": null },
    "gpu": { "...": null }, "reanalysis": { "...": null }
  },
  "generatedAt": "2026-12-20T13:24:16.475Z"
}
```

### 2.2 口径与规则

- **limit**：默认 100，范围 1–500；返回尾部最近 N 局，`stats.limit` 与 `stats.eventsCount` 回显。
- **胜率 / CI**：`winrate = wins/games`；Wilson 95% CI（z=1.96）；无对局时 `winrate=null`、CI 区间为 `null`。
- **Δ 指标**：`evalDelta` 取末局事件；`evalDeltaBase = 末局 evalScore − 首局 evalScore`；再分析 `top1Delta` 相对上一轮，首轮为 `null`。
- **对手分布**：按事件 `opponent` 计数，缺失归为 `unknown`。
- **最近上升 / 下降**：按相邻局 `evalScore`（缺失回退 `reward`）差值排序，各取前 3。
- **缓存**：2s 内存缓存；文件 mtime/size 签名或 `limit` 变化立即失效。
- **容错**：文件缺失 / JSON 损坏 / jsonl 坏行全部跳过，接口始终 200；不读取、不导出对手手牌 / 牌库 / 奥秘 / 英雄牌 / 任务 / `truth`。
- **环境覆盖**（测试 / 截图）：`KAMIDAI_LIVE_POLICY_DIR`、`KAMIDAI_REANALYSIS_DIR`、`KAMIDAI_GPU_FILE`。

## 3. 前端渲染

- **状态徽标**：`running=true` → 运行中（绿）；`running=false` → 已停止（橙）；无 status → 暂无数据（灰）。不依赖 `running=true`。
- **指标 chips**：总对局 · 吞吐 g/s · 更新耗时 ms · 滚动胜率 · 95% CI · 策略熵 · policy loss · value loss · 评估分 · Δ相对初始 · Δ上一代 · 权重版本；下接对手分布与最近上升 / 回落摘要。
- **折线**：
  - 回报 / 评估分（绿 / 蓝）；
  - 策略熵 / policy loss / value loss（紫 / 橙 / 红）。
- **逐局列表**：最近 30 局；行内 episode、对手、胜负、回报；副行胜率 · 熵 · Δ评估 · PL/VL · 权重版本。
- **消融卡片**：摘要 + 分项（胜率 / 对局 / Δ / 备注）。
- **GPU / 双轨 / 再分析**：GPU 设备 / 利用率 / 显存；在线新局（100M 目标）与离线轮次（3 轮）双进度条；切换点 66,153,000 局 · `v74-on-policy`；再分析三轮表（样本 / 耗时 / CE / Top-1 / 价值 loss / ΔTop-1）；门禁各对手胜率 + CI。
- **刷新**：激活页签 5s 轮询 `/api/live-policy?limit=100`；SSE `type:"live-policy"` 增量刷新；停用清除定时器。
- **移动端**：390 宽纵向堆叠，表格紧凑列，零横向溢出（截图实测 scrollW=390）。

## 4. 测试与截图

- 自测：`node scripts/monitor-test.mjs`，**85 / 85 通过**（含 live-policy 空容错、字段完整、limit、SSE、DOM、隐藏信息泄漏、GPU、再分析三轮 / 门禁 CI / 切换点）。
- 截图：`node scripts/live-policy-shot.mjs`（独立 5191 + 独立 data-dir，不触碰 5190）。

| 视口 | 文件 | 实测 |
| --- | --- | --- |
| 1440×900 | `docs/shots/progress-live-desktop-1440x900.png` | 全区块渲染；scrollW=1440，零溢出 |
| 390×844 | `docs/shots/progress-live-mobile-390x844.png` | 卡片纵向堆叠；scrollW=390，零溢出 |

## 5. 相关文件

- 服务端：`scripts/monitor-server.mjs`（`buildLivePolicy` / `readGpu` / `readReanalysis` / 路由 `/api/live-policy` / SSE `live-policy`）
- 前端：`monitor/index.html`、`monitor/progress.js`、`monitor/style.css`
- 测试：`scripts/monitor-test.mjs`
- 截图：`scripts/live-policy-shot.mjs`
- 测试结果：`training/v74/live-policy/panel-test.json`
