# training/milestones/ — v7.3 天梯常见卡组理解里程碑产物

每完成 1,000,000 局真实 SoloStone 训练，由 `scripts/v73-milestone-report.mjs` 生成一份里程碑报告，并汇总到 `timeline.json` 供 `/strength` 页时间线渲染。

## 文件清单

| 文件 | 说明 |
|---|---|
| `mega-<N>.json` | 里程碑 N 的完整结构化报告（指标、样本、驱动分析、对局、delta、errors）。 |
| `mega-<N>.md` | 同报告的人类可读版。 |
| `decks.json` | 本次纳入分析的天梯常见卡组固定清单（筛选规则落盘，跨里程碑可比）。 |
| `timeline.json` | 所有里程碑摘要数组：N、累计局数、生成时间、聚合识别/结构指标、分职业/分卡组摘要、引擎对局、相对上一里程碑 delta、status/errors。 |

## 里程碑口径

- 里程碑 N：累计局数 `totalGames ∈ ((N-1)·1M, N·1M]`；`totalGames = historicalGames(32000) + session cumGames`。
- 进度读取顺序：`training/v71/solo/status.json` → `ledger.json` → `state.json`。
- 识别评估只使用公开观测（对手已公开打出的牌）；`truthOppDeck` 仅作评分标签，不进入特征，不引入人工“强度/攻略”先验。

## 已知数据约束（详见 docs/v73-milestones.md）

- 内部 seed 与对局序号不是可靠单调映射，真值样本为 **pooled 快照**；未在里程碑时点采集快照的早期里程碑无法回溯，报告中标注 `retrospective unavailable`。
- 环境/pro 卡组在 SoloStone 隐藏批次内暂无直接真值样本；其识别指标 N/A，胜率来自 JS 引擎小样本自对弈（带 Wilson 95% CI）与现成强度结果只读聚合。
