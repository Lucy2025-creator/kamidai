# KAMIDAI · SoloStone AI 观战台（V78 最强权重 · 纯旁观）

> 独立分支 `feat/watch-solostone-v78` / 独立 worktree `D:\DSH\Future\kamidai-watch`
> 浏览器打开 **http://127.0.0.1:5192/** 即可直接观看。

## 这是什么

- **真实引擎**：每一局由主仓库已构建的 SoloStone `HsSim.exe hidden --policy oracle --light` 推进。
- **最强权重**：CPU 常驻侧车加载 `training/v77/weights-v78-full-best.pt`（11.1M 参数 V77Net），`--device cpu --threads 2`，不占训练 GPU。
- **纯旁观**：蓝方 / 红方均为同一份 V78 策略头自动决策，0 人工操作、不写 `training/`、不碰 `main` 分支、不碰 5190 监控与训练进程。
- **全屏客户端化**：全屏木金外框 + 庭院棋盘 + 上下英雄框 + 扇形手牌 + 右侧结束回合按钮，纯观看，不操作真实炉石客户端。
- **隐藏信息合规**：观测只来自 SoloStone 公开观测（行动方己方手牌 + 双方公开场面）；对手手牌仅显示张数，不读取对手牌库/奥秘内容。蓝方手牌在红方回合使用上一回合公开手牌灰显缓存（标注「最近公开」）。
- **动作对齐训练口径**：动作规范化为训练时的 `{type, sourceId, targetId}`（英雄目标 `HERO`、去重站位/重复目标、优先敌方英雄），避免把英雄技能/火球打到自己英雄脸上。

## 页面内容（炉石客户端式全屏棋盘）

- **棋盘**：上方红方 / 下方蓝方，英雄头像/血量/护甲/武器/英雄技能、双方手牌扇形（红方只显示牌背）、牌库、奥秘、法力水晶、历史条与右侧「结束回合」圆钮。
- **炉石节奏**：默认 `1×` 为正常炉石节奏——普通操作 1500ms、出牌/攻击 1800ms、英雄技能 1650ms、结束回合 1200ms、局间 5.2s；起手调度不暴露到 UI 也不限速。可选 `1× / 1.5× / 2× / 4×`，`Space` 暂停/继续、`N` 下一局、`F` 全屏。
- **卡牌视觉**：手牌/战场/放大出牌使用本地卡面（整卡扫描图裁切插画区）+ 炉石式卡框（费用蓝水晶、金色名条、描述框、攻/血徽章）；出牌放大、法术蓝光、攻击冲撞、伤害/治疗/护甲/阵亡飘字、回合横幅、结束回合按压动效。
- **AI 决策**：左上角轻量 ticker 实时显示当前行动方、动作与价值头胜率；鼠标悬浮 ticker 可看 Top3 候选动作/概率、思考耗时与权重文件名（不再占用右侧看板栏）。
- **悬浮预览**：鼠标悬浮手牌会像炉石一样上浮放大；悬浮随从/历史条可看卡牌详情（卡图、费用、身材、关键词、效果）。
- **局末结算**：显示蓝/红方获胜、双方牌组、总步数、比分、回合、种子；5.2s 后自动下一局，也可点「立即下一局」。
- **完整回放落盘**：每局 JSONL 存到 `.watch-runtime/replays/`；`/api/replays`、`/api/replay/:id` 可查。

## 截图

| 桌面实况 1440×900 | 悬浮放大 1440×900 | 局末结算 1440×900 | 移动端 390×844 |
| --- | --- | --- | --- |
| ![live](../docs/shots/watch-solostone-v78-live-1440x900.png) | ![hover](../docs/shots/watch-solostone-v78-hover-1440x900.png) | ![end](../docs/shots/watch-solostone-v78-endgame-1440x900.png) | ![mobile](../docs/shots/watch-solostone-v78-mobile-390x844.png) |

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