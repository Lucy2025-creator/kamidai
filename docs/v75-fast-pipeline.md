# v7.5 高速异步产局管线（C# 原生策略分布采样 + 多进程波浪平均 + 结构化监控）

## 架构
- **引擎**：`.tmp/hssim-v74/HsSim.exe`（SoloStone/HsSim 源码：`third_party/SoloStone/sim/HsSim`），新增 `HiddenV74Policy.cs`（C# 原生 18 维线性 softmax 策略）。
- **采样**：`hidden --policy v74sample --workers 4`，逐决策按 softmax 概率分布采样（温度/熵正则/KL 锚定），不再逐决策走 Node 桥接。
- **隐藏信息 0 泄漏**：策略仅读取己方手牌/牌库计数、双方场面、英雄血量、费用、回合等公开量；不读对手手牌、牌库、奥秘（`scripts/v75-fast-test.mjs` 静态扫描断言）。
- **在线学习**：每局结束用 REINFORCE（baseline 0.5）+ 熵 + KL，`_lr * grad` 更新；权重 copy-on-write + lock（Hogwild 异步）。
- **多进程**：`scripts/v74-fast-pipeline.mjs` 每波并行 5 进程×4 worker×16,000 局 = 80,000 局；每波结束平均各 worker 权重写回 `training/v74/live-policy/fast/weights.json`，下波读入。
- **落盘**：ledger `training/v71/solo/ledger.json`、status `training/v71/solo/status.json`（5190 监控读）、`training/v74/live-policy/status.json`、`fast/{weights,curve-fast,summary}.json`、`fast/` 曲线。
- **修复**：winrate 改为 `(wins1 + 0.5*draws)/games`（P1 口径，自对弈应约为 0.5）；`weights.updates` 之前取 max 而非总和（旧版）；status 之前写到 live-policy 而非 v71/solo；base 取 `max(status, ledger)` 防止回退重复计数。

## 2026-12-20 实测（RTX 5080 Laptop / Ultra 9 275HX / 24 逻辑核）
| 方案 | 吞吐 |
|---|---|
| 旧 JS oracle 逐步桥接 | 3.8–3.9 gps |
| v74sample 单进程 4 线程 | ~120–150 gps |
| 5 进程×4 线程（第一版） | 64,000 局 / 107s = 599 gps（1 worker 失败） |
| 5 进程×4 线程（重启后修复版第一波） | **80,000 局 / 105.7s = 757 gps** |
| 理论目标（1 小时跑完 33.8M） | 9,444 gps |

**结论**：隐藏信息模式下 757 gps 是本机当前实测上限量级（受长对局逐决策合法动作枚举 CPU 限制），9,444 gps 未达成；1 小时可完成约 2.0–2.7M 局，剩余 33.8M 仍需十余小时。如实记录，不虚报。GPU 侧训练/再分析见 `docs/v75-data-reanalysis.md` 与 `docs/v75-neural-network.md`。