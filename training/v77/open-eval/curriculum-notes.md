# v7.8 开源 AI 薄弱对手接入 / 课程 / 桥接说明

> 口径：round-3 扩样（14m-v3best 对 6 个内建对手各 1024 局，Wilson 95%CI，0 失败）为本轮课程倾斜依据。
> 约束：不长时间占 GPU（10M Reanalysis 优先）；不 kill 100M / fast / reanalysis 及其他智能体进程；AGPL 产物只留 `.tmp`，不并入 Web/APK 发布树；未跑通项如实标注。

## 1. 产物路径

| 产物 | 路径 | 说明 |
| --- | --- | --- |
| 课程快照（含弱项倾斜块） | `training/v77/open-eval/curriculum.json` | 对手池 + A/B/C 配比 + `weaknessTilt` + 候选桥接状态 |
| RL/PPO 可读课程文件 | `training/v77/open-eval/curriculum-rl.json` | 机器可读：阶段权重、过采样倍数、模仿轨迹、奖励配比、读取指南 |
| 本说明 | `training/v77/open-eval/curriculum-notes.md` | 口径、证据、缺口、复现命令 |
| Modern 侧车工程（隔离） | `.tmp/opensource-v77/modern-oracle/` | C# .NET 8，`Program.cs` / `ModernOracle.csproj` |
| Modern 冒烟驱动（隔离） | `.tmp/opensource-v77/modern_oracle_smoke.py` | stdin/stdout JSONL 单局验证 |
| Modern 对局报告（隔离） | `.tmp/opensource-v77/modern-oracle/smoke-report.json` | 62 决策，Completed=true |
| Fireplace 桥接模块（隔离） | `.tmp/opensource-v77/tavern_bridge.py` | Fireplace 观测 ↔ SoloStone 侧车 req |
| Fireplace 无头驱动（隔离） | `.tmp/opensource-v77/tavern_headless.py` | heuristic/radical/mcts/kamidai 策略位 |
| Fireplace 对照局（隔离） | `.tmp/opensource-v77/tavern-matchup-h-mcts.json` | heuristic vs mcts，73 决策 |
| Fireplace KAMIDAI 局（隔离） | `.tmp/opensource-v77/tavern-matchup-heuristic-kamidai.json` | heuristic vs 14M(CPU)，58 决策，0 桥接错误 |
| 侧车前向探针（隔离） | `.tmp/opensource-v77/kamidai_sidecar_probe.py` / `kamidai-probe.json` | 14M 权重 CPU 加载并前向 |

## 2. 弱项认定（round-3 实测）

| 对手 | 14M 胜率 | Elo round-3 | 分层 |
| --- | ---: | ---: | --- |
| uct-strong | 0.3301 | 1412 | hard（最大短板） |
| score | 0.4297 | 1338 | mid |
| greedy | 0.4551 | 1320 | mid |
| lookahead | 0.4961 | 1292 | parity（持平） |
| mcts | 0.6035 | 1216 | strong-for-us |
| random | 0.8413 | 1000 | strong-for-us |

## 3. 弱项倾斜口径（叠加在基线配比之上，不替换基线）

- **过采样倍数**：`uct-strong ×1.6`、`score ×1.4`、`greedy ×1.3`、`lookahead ×1.0`、`mcts ×0.8`、`random ×0.5`。
- **模仿轨迹**：对手 `[uct-strong, score, greedy]`；记录 `turn/phase/self/foe/legalActions/chosenActionId/opponentId/result`；BC 权重 `0.3`，单批轨迹占比上限 `0.25`；只含公开观测，对手手牌/牌库仅记张数。
- **结果奖励**：基础 `win 1.0 / draw 0.0 / loss -1.0`；胜利难度加成 `uct-strong +0.25 / score +0.15 / greedy +0.10`，加成只作用于胜利，不放大失败惩罚；后手不额外加权。
- **C 阶段调整后外部配比**（基线外部权重 × 倍数后归一化）：greedy 0.1598、score 0.2295、mcts 0.1311、lookahead 0.1844、uct-strong 0.2951；selfPlay 维持 0.50，random=0。

### RL/PPO 如何读取

1. 按当前阶段取 `selfPlay` 比例抽自对弈；否则按 `external`（C 阶段用 `tiltAdjustedExternal`）权重抽对手，权重阶段内归一化。
2. 离线/BC 分支按 `imitationTrajectory.recordFields` 读轨迹，`bcWeight` 进总损失，`maxTrajectoryRatio` 限批。
3. 回合结束按 `resultReward` 结算：基础胜负分 + 难度加成（仅胜利）。
4. 隐藏信息合规：进入策略/价值网络的状态必须来自公开观测，禁止对手手牌内容/牌库内容/隐藏选牌。

## 4. SabberStone-Modern 侧车（AGPL 隔离）

- **决策面**：`research/Console/Lab/GameEnvironment.cs` 提供 `Reset(LabOptions)` → `Observe()`（`BotDecision`：Index/Seat/Observation/Friendly/Opponent/Secrets/Choices/Legal，`Legal` 为 `TrajectoryAction[]` 带 ActionId/Type）→ `Choose(actionId)` → `Step(BotAction)`（`StepResult{TurnEnded, Outcome}`，`Outcome` 为 null 即未完）。
- **协议**：首行 stdin 为 `LabOptions` JSON（A seat1 / B seat2，`Games=1`）；每轮 stdout 发 `decision`（公开观测 + 合法动作），stdin 回 `{"actionId": "..."}`；`Step` 后发 `step`，终局发 `outcome`。
- **编译证据**：本机无系统 .NET SDK，使用隔离 `.tmp/dotnet-sdk` 10.0.402；`global.json` 钉 9.0.308，隔离副本改 10.0.402；NuGet 包缓存 / APPDATA / LOCALAPPDATA 重定向到 `.tmp`；5 个 pinned HS 数据文件 sha256 全部对齐；Core 两处 `Shuffle` 在 Roslyn 10 下做 `IList<Card>` 显式转型修复。编译 0 错误。
- **冒烟结果**：`modern_oracle_smoke.py` 跑完一局完整对局，62 个决策，`Outcome.Completed=true`，`WinnerPlayerId=2`，stderr 为空。
- **未完成**：侧车尚未接入 KAMIDAI 评测/训练主循环；Modern 无随仓 NN 权重，只能作为引擎宿主/对手环境；跨引擎规则（奥秘/亡语/buff/复制/光环）未逐张校准。

## 5. TavernLab-HSsim 桥接（AGPL 隔离）

- **映射**：`tavern_bridge.py` 把 Fireplace 观测投影到 SoloStone 侧车 req（`self/foe`：hp/armor/mana/baseMana/fatigue/handCount/deckCount/secretCount/wAtk/wDur/board/hand/played），动作 `PLAY_CARD/ATTACK/USE_HERO_POWER/END_TURN/CHOOSE/MULLIGAN` 转 SoloStone 表面；`entity-id → card-id` 索引从可见手牌/场面重建。
- **对局记录**：
  - 对照局 heuristic(seat0) vs mcts(seat1)：73 决策，`ended=true`，winner seat1。
  - KAMIDAI 局 heuristic(seat0) vs 14m-v3best(seat1, **CPU**，不占 GPU)：58 决策，`ended=true`，winner seat0，KAMIDAI 侧 **0 桥接错误**。
  - 前向探针：14M 权重 CPU 加载（24 牌组），前向返回 `actionIndex/value/top`（探针局 value 0.4891，END_TURN prob 0.9299）。

### 规则/表面差异（待校准）

- **阶段**：Fireplace 有 `MULLIGAN / MAIN / CHOICE`；SoloStone 侧车表面未编码选牌/换牌。
- **隐藏信息**：对手只给 `hand_count` / `secrets_count`，不给手牌内容；与侧车合规口径一致。
- **动作缺口**：`CHOOSE`（发现/三选一）、`MULLIGAN`、位置（`position`）在 SoloStone 动作三元组中无对应字段；`played` 近期打出历史 Fireplace 自投影未暴露，当前置空。
- **职业映射**：`ourClass/oppClass` 尚未由 Fireplace 英雄 `card_id`（HERO_xx）映射，当前留空。
- **规则覆盖**：奥秘 / 亡语 / buff / 复制 / 光环的逐张一致性未抽样核对；跨引擎胜率不能与自研 JS 引擎直接相减。

## 6. 复现命令

```powershell
# Modern 侧车编译（隔离 SDK，缓存重定向到 .tmp）
$env:DOTNET_ROLL_FORWARD='LatestMajor'; $env:TEMP='D:\DSH\Future\kamidai\.tmp\t'
& 'D:\DSH\Future\kamidai\.tmp\dotnet-sdk\dotnet.exe' build `
  D:\DSH\Future\kamidai\.tmp\opensource-v77\modern-oracle\ModernOracle.csproj -c Release --no-restore

# Modern 单局冒烟
py -3.12 D:\DSH\Future\kamidai\.tmp\opensource-v77\modern_oracle_smoke.py

# Fireplace 对照局 / KAMIDAI 局（隔离 venv）
$py='D:\DSH\Future\kamidai\.tmp\opensource-v77\tavern-venv\Scripts\python.exe'
& $py D:\DSH\Future\kamidai\.tmp\opensource-v77\tavern_headless.py --a heuristic --b mcts --seed 771201 --out tavern-matchup-h-mcts.json
& $py D:\DSH\Future\kamidai\.tmp\opensource-v77\tavern_headless.py --a heuristic --b kamidai --seed 771201 --out tavern-matchup-heuristic-kamidai.json

# 侧车前向探针（CPU）
& 'C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe' D:\DSH\Future\kamidai\.tmp\opensource-v77\kamidai_sidecar_probe.py
```

## 7. 明确未做 / 不做

- 未在 GPU 上跑桥接对局；KAMIDAI 侧车走 CPU。
- 未 kill 或调整 100M / fast / reanalysis / monitor 等在跑训练进程。
- 未把任何 AGPL 克隆、编译产物、脚本放入 Web/APK 发布树；它们仅存在于 `.tmp/opensource-v77/`。
- 未接入第三方开源 NN 权重：Modern 与 Fireplace 仓库均无随仓权重；当前 KAMIDAI 对手位为内建策略或本模型权重。
- `build_curriculum_round3.py` 由 summary/elo 重建 round-3 基线对手池与阶段配比；v7.8 的 `weaknessTilt` 倾斜块与候选桥接状态是手工叠加在 `curriculum.json` 上的，重跑该脚本不会自动复制倾斜块，需以 `curriculum-rl.json` 为准。
