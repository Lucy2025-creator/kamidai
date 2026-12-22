# KAMIDAI · SoloStone AI 观战台（V78 最强权重 · 纯旁观）

> 独立分支 `feat/watch-solostone-v78` / 独立 worktree `D:\DSH\Future\kamidai-watch`
> 浏览器打开 **http://127.0.0.1:5192/** 即可直接观看。

## 这是什么

- **真实引擎**：每一局由主仓库已构建的 SoloStone `HsSim.exe hidden --policy oracle --light` 推进。
- **最强权重**：CPU 常驻侧车加载 `training/v77/weights-v78-full-best.pt`（11.1M 参数 V77Net），`--device cpu --threads 2`，不占训练 GPU。
- **纯旁观**：蓝方 / 红方均为同一份 V78 策略头自动决策，0 人工操作、不写 `training/`、不碰 `main` 分支、不碰 5190 监控与训练进程。
- **隐藏信息合规**：观测只来自 SoloStone 公开观测（行动方己方手牌 + 双方公开场面）；对手手牌仅显示张数，不读取对手牌库/奥秘内容。蓝方手牌在红方回合使用上一回合公开手牌灰显缓存（标注「最近公开」）。
- **动作对齐训练口径**：动作规范化为训练时的 `{type, sourceId, targetId}`（英雄目标 `HERO`、去重站位/重复目标、优先敌方英雄），避免把英雄技能/火球打到自己英雄脸上。

## 页面内容

- **棋盘**：红方（上）vs 蓝方（下），英雄血量/护甲/法力/武器、奥秘、手牌数、牌库数、场面随从（攻/血/关键词/卡图）、蓝方公开手牌。
- **AI 决策**：当前动作、所用卡牌图、局面胜率估值（模型 value head）、Top5 候选动作与策略概率、决策耗时、权重文件名。
- **对局实况**：实时动作流（回合 + 蓝/红方 + 动作），自动滚动。
- **观战信息**：比分（蓝胜/红胜/平局）、局号、种子、步数、权重与引擎信息。
- **控制**：暂停/继续（Space）、速度 0.25× / 0.5× / 1× / 2× / 4×、下一局（N，直接跳到下一局）、全屏（F）、局末「立即下一局」。
- **悬浮预览**：鼠标悬浮随从/手牌可看卡图、身材、关键词与效果文本。
- **回放落盘**：每局 JSONL 存到 `.watch-runtime/replays/`；`/api/replays`、`/api/replay/:id` 可查。

## 启停

```powershell
# 启动/重启（优先注册计划任务 KAMIDAI-SoloStone-Watch；权限不足时自动写入当前用户启动文件夹 VBS 并立即后台启动）
powershell -ExecutionPolicy Bypass -File D:\DSH\Future\kamidai-watch\watch\start-watch.ps1 -Restart

# 停止（只清理本观战台 server 与 watch-v78 侧车，不动训练）
powershell -ExecutionPolicy Bypass -File D:\DSH\Future\kamidai-watch\watch\stop-watch.ps1
```

- 端口默认 `5192`，可用环境变量 `KAMIDAI_WATCH_PORT` 或 `-Port` 修改；服务只监听 `127.0.0.1`。
- 登录自启：`start-watch.ps1` 写入 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\KAMIDAI-SoloStone-Watch.vbs`（隐藏启动 `run-watch.ps1`）。`run-watch.ps1` 以 `while(true)` 循环运行 `server.mjs`，退出后 3 秒自动重启；日志追加到 `.watch-runtime/watch.log`。
- 权重/引擎/卡面路径只读主仓库 `D:\DSH\Future\kamidai`（`training/v77/weights-v78-full-best.pt`、`.tmp/hssim/.../HsSim.exe`、`public/v5/`）。
- 依赖：主仓库 `.tmp/torch-cuda-venv` Python 与 `.tmp/dotnet-sdk`、Node.js（PATH 缺失时回退豆包内置 node）。

## 截图

| 桌面实况 1440×900 | 局末结算 1440×900 | 移动端 390×844 |
| --- | --- | --- |
| ![live](../docs/shots/watch-solostone-v78-live-1440x900.png) | ![end](../docs/shots/watch-solostone-v78-endgame-1440x900.png) | ![mobile](../docs/shots/watch-solostone-v78-mobile-390x844.png) |

## HTTP API

| 路径 | 说明 |
| --- | --- |
| `/` | 观战台页面 |
| `/events` | SSE 实时事件流（`init/status/game_start/snapshot/decision/gameend/error`） |
| `/api/status` | 当前阶段、比分、快照、决策、日志 |
| `/api/control?action=toggle\|pause\|resume\|skip` | 暂停/继续/跳过当前局 |
| `/api/control?action=speed&value=0.25..8` | 调速 |
| `/api/weights` | 权重元信息（路径/大小/mtime/参数/CPU 线程） |
| `/api/replays`、`/api/replay/:id` | 回放列表与内容 |
| `/healthz` | 健康检查 |