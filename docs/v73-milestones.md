# v7.3 里程碑「天梯常见卡组理解报告」（M1）

> 目标：每完成 1,000,000 局真实 SoloStone 训练，自动产出一份基于 DECK_DB 原版 11 职业环境/比赛卡组的理解报告，量化对局胜率、卡组识别、关键牌/费用曲线/组合识别置信度、操盘得分，并做纯数据驱动的牌张贡献、协同共现、节奏条件胜率、embedding 探针与反事实替换分析，与上一里程碑比较进步。
>
> 本目录只做离线报告生成；不修改 `monitor/strength.*`、`src/v5/expert-weights.js`、`scripts/v71-hsbench-model.mjs`、SoloStone 共享源码及其他子智能体目录；不停止/重启/覆盖后台训练；不 commit/push。

## 1. 数据来源与防泄漏

| 数据源 | 路径 | 用途 | 读取口径 |
|---|---|---|---|
| 公开观测 | `training/v71/solo/deck-obs.jsonl` | 识别后验输入（对手已公开打出的牌） | 只读；后台仍在写，不做回写 |
| 真值牌库 | `training/v71/solo/deck-truth/` | 仅作评测标签（Top-1/Top-5 命中、结构召回） | **不进入识别特征**；库外/变体记为 null |
| 观测批次流 | `training/v71/solo/obs-stream/` | 备用采样 | 只读 |
| 卡组库 | `src/v5/deck-db.js`（441 套，原版 11 职业） | 候选后验与清单 | 只读 import |
| 现成强度结果 | `training/v72/strength/`、`training/v73/strength/`（57 个文件） | 头对头胜率只读聚合 | 只读，不覆盖 |

**防泄漏说明**

- 识别特征仅为公开观测序列；`truthOppDeck` 只在评分阶段用于比对命中。
- 卡组筛选规则只依据来源（env/pro）、职业、deckId 哈希等元数据；**不引用人工攻略、强度排名或“为什么强”的先验标签**。
- 部署权重 `src/v5/expert-weights.js` 仅被 `expert.js` 内部只读引用，本任务未改写。

## 2. 纳入分析的卡组清单

筛选规则（落盘 `training/milestones/decks.json`，跨里程碑固定可复现）：

1. `source ∈ {env, pro}` 且职业属于原版 11 职业；
2. 每套牌卡牌数 ≥ 20；
3. env 优先于 pro；同来源按 deckId 哈希稳定排序；
4. 每职业取前 `perHero`（默认 6）。

当前清单共 **51 套**：deathknight 3、demonhunter 4、druid 6、hunter 2、mage 4、paladin 4、priest 5、rogue 5、shaman 6、warlock 6、warrior 6。

## 3. 指标定义

### 3.1 卡组识别（基于公开观测的 bayesBelief 后验）

- **Top-1 准确率**：后验第一名卡组 = 多重集精确匹配真值牌库的比例。
- **Top-5 准确率**：真值卡组落在后验前 5 的比例。
- **平均置信度**：后验第一名的概率均值。
- **后验熵（bits）**：`beliefEntropy(allDecks)`，熵越低分歧越小。
- **逐揭示点**：在公开观测牌数为 `[1, 3, 5, 8, 12]` 时分别复算上述指标，刻画“打出几张牌后能认出卡组”。
- **口径限制**：公开观测不含对手手牌、牌库、奥秘身份，天然存在歧义；env/pro 卡组在隐藏批次内暂无真值样本，其识别指标为 N/A（见 §6）。

### 3.2 结构识别

- **关键牌召回**：卡组签名（传说/史诗优先，其次稀有，按份数排序）中被后验第一名卡组覆盖的比例。
- **费用曲线匹配**：公开观测 0–10 费直方图与真值牌库直方图的重叠系数（1 − 直方图距离/2）。
- **组合牌召回**：真值牌库内唯一牌对，双方都在公开观测中出现的比例。

### 3.3 对局胜率、操盘得分与节奏条件胜率

- **现成 SoloStone 头对头（职业级）**：聚合 v72/v73 强度结果中的 `matchups`，按“职业/原型标签 × 对手策略（greedy/mcts/random/score/model）”汇总；胜率按 `胜 + 0.5·平` 计，附 Wilson 95% CI。**注意：这些记录是职业级对照，不是具体 env/pro 卡组级对照**，且跨 v6.4–v7.1 各策略版本聚合。
- **JS 引擎自对弈小样本**：使用内置 JS 规则引擎，隐藏信息（双方只操作己方手牌），双向换边；两个控制器：
  - `greedy`：局面估值贪心（场面攻防/血量/护甲加权）；
  - `model`：部署权重静态胜率 `staticWinProb` 对候选动作打分取最优（不做 rollout 搜索，避免抢占后台 CPU；异常回退贪心）。
- **操盘得分**：同一卡组分别由 greedy 与 model 操盘的胜率分桶（`vsGreedy` / `vsModel`）；样本量极小（每桶 2 局），仅作方向性参考，不做伪精确排名。
- **节奏条件胜率**：按平均回合数分桶（快 ≤16、中 17–22、慢 >22），局数加权胜率；引擎侧另记录每套牌平均回合数与整体平均回合。
- 每局上限 44 回合 / 320 步；引擎对局失败计入 `errors` 并重试。

### 3.4 纯数据驱动的“强点”分析（无人工先验）

| 分析 | 方法 | 输出 |
|---|---|---|
| 牌张后验关联（cardLift） | 真值牌库含某牌时，后验分配给这些牌库的平均概率，减去按样本数平均的先验 | 牌、稀有度、覆盖牌库数、后验、先验、lift |
| 置换重要性 | 在抽样子集上打乱某牌在样本间的指示（保留其余观测），重算 Top-1 准确率下降 | 基线 Top-1、每牌支持样本、打乱后准确率、下降幅度 |
| 协同共现 PMI | 真值牌库层面的卡牌共现对，`PMI = log2 P(A,B)/(P(A)P(B))`，附 lift 与支持牌库数 | 共现对 Top |
| Embedding 探针 | 卡牌频次 BoW 归一化向量，留一最近邻；原型标签取 DECK_DB 元数据 archetype | 牌库数、向量维数、原型一致率、最近邻一致率 |
| 反事实替换 | 移除真值卡组关键牌，并在同职业/中立库中随机替换一张不在牌库内的牌，观察原卡组后验概率下降 | 每卡组平均下降、最依赖的牌 Top |

> 以上排序均由样本统计直接算出；小样本下排序不稳定，`lift/PMI` 区分度弱时已在报告数字中如实保留，不做人工解读兜底。

## 4. 已生成里程碑与真实数字

生成时间：2026-12-20（Asia/Shanghai）；后台 `running=true`，`failures=0`。识别评估抽样上限 3000 条带真值样本（等距抽样）。

> 说明：Mega-43 与 Mega-44 在同一进程内连续生成，共享同一份 pooled 真值快照与确定性抽样，因此识别/结构指标完全相同、delta 为 0；这是快照口径决定的，**不代表两段训练之间模型没有变化**。

### Mega-43（totalGames ≈ 47,465,000）

| 指标 | 数值 |
|---|---|
| 样本 | 3000（观测加载 1,891,144；带真值 17,384，全部命中 DECK_DB） |
| Top-1 / Top-5 | 0.9923 / 0.9990 |
| 平均置信度 / 后验熵 | 0.7753 / 1.4392 |
| 关键牌召回 / 曲线匹配 / 组合召回 | 0.9961 / 0.5269 / 0.3441 |
| 引擎自对弈 | 102 局（204 牌局视角），失败 0，耗时 20.7s |
| 现成 SoloStone 聚合 | 57 个结果文件，40 条职业级 matchup |

分职业识别（样本 / Top-1 / Top-5 / 置信度）：

| 职业 | 样本 | Top-1 | Top-5 | 置信度 |
|---|---|---|---|---|
| paladin | 759 | 0.9802 | 0.9987 | 0.7423 |
| warrior | 731 | 0.9918 | 0.9986 | 0.7961 |
| priest | 745 | 0.9987 | 0.9987 | 0.8127 |
| mage | 765 | 0.9987 | 1.0000 | 0.7518 |

### Mega-44（totalGames ≈ 47,465,000）

| 指标 | 数值 |
|---|---|
| 样本 | 3000（观测加载 1,891,144；带真值 17,384，全部命中 DECK_DB） |
| Top-1 / Top-5 | 0.9923 / 0.9990 |
| 平均置信度 / 后验熵 | 0.7753 / 1.4392 |
| 关键牌召回 / 曲线匹配 / 组合召回 | 0.9961 / 0.5269 / 0.3441 |
| 引擎自对弈 | 102 局，失败 0，耗时 18.2s；总体胜率 0.5（204 视角：13 套 0.75、26 套 0.5、11 套 0.25、1 套 0），整体平均回合 18.67 |
| 现成 SoloStone 聚合 | 57 个结果文件，40 条职业级 matchup |

分卡组识别（8 套内部参照 solo_0…7）：

| 卡组 | 样本 | Top-1 | Top-5 | 置信度 |
|---|---|---|---|---|
| solo_0 | 374 | 1.0000 | 1.0000 | 0.8935 |
| solo_1 | 361 | 1.0000 | 1.0000 | 0.9625 |
| solo_2 | 388 | 0.9974 | 1.0000 | 0.6004 |
| solo_3 | 384 | 0.9974 | 0.9974 | 0.7121 |
| solo_4 | 358 | 0.9972 | 0.9972 | 0.6596 |
| solo_5 | 385 | 0.9610 | 0.9974 | 0.6260 |
| solo_6 | 373 | 0.9866 | 1.0000 | 0.9620 |
| solo_7 | 377 | 1.0000 | 1.0000 | 0.9515 |

### 44 相对 43 的 delta

| 指标 | Δ Top-1 | Δ Top-5 | Δ 置信度 | Δ 关键牌召回 | Δ 曲线匹配 | Δ 组合召回 |
|---|---|---|---|---|---|---|
| Mega-44 − Mega-43 | 0 | 0 | 0 | 0 | 0 | 0 |

> 两个里程碑共享同一份 pooled 真值快照，识别类指标差异为 0 属口径使然；只有后续在不同时点分别采集快照后，delta 才反映模型/belief 的演进。

### 节奏条件胜率（现成 SoloStone 职业级聚合）

| 节奏 | 局数 | 胜率 |
|---|---|---|
| 快（≤16 回合） | 15,488 | 0.4963 |
| 中（17–22 回合） | 52,608 | 0.5043 |
| 慢（>22 回合） | 29,184 | 0.4942 |

### 现成 SoloStone 头对头极值（40 条 matchup）

- 最高：priest vs score 0.6875（2688 局）；priest vs model 0.6506（1408 局）；mage vs score 0.6358（2688 局）。
- 最低：paladin-control vs score 0.3376（2688 局）；paladin vs score 0.3687（2688 局）；paladin-control vs model 0.3722（1408 局）。

### 驱动分析摘要（Mega-44）

- Embedding 探针：8 套真值卡组、79 维 BoW，原型一致率 0.25。
- 置换重要性：基线 Top-1 0.99；下降最大为阿莱克丝塔萨（drop 0.0233，支持 40）、破碎残阳祭司（0.0167，支持 67）、王牌猎人（0.0100，支持 31）。
- 共现 PMI：25 对，支持牌库数均为 2，lift 4（样本内区分度有限）。
- 反事实替换：下降最大为 solo_3 秘教暗影祭司（后验 0.8306 → 0.2334，drop 0.5972）、真言术：盾（0.7673 → 0.2151，drop 0.5522）、solo_0 公正之剑（0.9014 → 0.3901，drop 0.5113）。

## 5. 自动调度与脚本用法

脚本：`scripts/v73-milestone-report.mjs`（共享模块 `scripts/v73-milestone-common.mjs`）。

| 命令 | 行为 |
|---|---|
| `node scripts/v73-milestone-report.mjs --milestone 44` | 生成指定里程碑；已 complete 的报告默认跳过（幂等）。 |
| `node scripts/v73-milestone-report.mjs --auto` | 只生成当前 floor 达标里程碑；缺失/partial 才重建。 |
| `node scripts/v73-milestone-report.mjs --watch --interval 600` | 每 600s 轮询一次进度，跨过新的 1M 边界即自动产出报告。 |
| `node scripts/v73-milestone-report.mjs --from 43` | 从 43 到当前 floor 逐个补齐。 |
| `--force` | 忽略已有结果重算。 |
| `--per-hero K` | 每职业纳入卡组数（默认 6）。 |
| `--games-per-matchup G` | 每对手组合引擎对局数（默认 1，双向换边）。 |
| `--max-samples M` | 识别评估抽样上限（默认 3000）。 |
| `--no-engine-games` | 跳过 JS 引擎自对弈，仅用现成聚合与观测统计。 |

**健壮性与可续跑**

- 每个分析子项独立 `try/catch`；失败写入对应 `mega-<N>.json` 的 `errors[]`（含 subtask、message、时间戳），不破坏其余结果；重跑自动重试。
- 已 complete 报告重复运行直接跳过，不重复消耗 CPU/对局。
- 引擎对局顺序执行、单控制器不做 rollout 搜索，避免抢占 SoloStone 后台；单局异常回退贪心并记录。
- 观测文件 1.89M+ 行在进程内缓存；同一进程连续生成多个里程碑时只扫描一次。

## 6. 缺失项、不可重建项与诚实局限

1. **历史里程碑不可回溯**：内部 seed 与对局序号不是可靠单调映射（truth 集中在 seed<5M，尾部仅数百条到 42M+），无法按窗口切片重建各里程碑时点快照。未采集快照的早期里程碑在报告中标注 `retrospective unavailable`；不伪造历史进步。
2. **env/pro 卡组无真值样本**：17,384 条真值经多重集精确匹配只落到 8 套内部参照卡组（职业仅 paladin/priest/mage/warrior）。env/pro 51 套的识别 Top-1/Top-5 暂无真值评分，其胜率只能来自引擎小样本自对弈与现成职业级聚合，**不等同天梯真实胜率**。
3. **引擎样本极小**：每套牌 2 局/控制器，Wilson CI 很宽（如 0.25 胜率对应 0.046–0.699）；高/低分组仅作方向性参考。
4. **现成聚合跨版本混合**：v72/v73 强度结果来自 v6.4–v7.1 不同策略/权重，聚合胜率不能代表当前部署权重。
5. **数据驱动指标区分度有限**：当前真值池仅 8 套牌，共现 PMI 支持=2、cardLift 普遍为弱负值；置换重要性整体下降幅度小（基线 0.99），说明后验在现有观测下已较稳定，特征边际贡献不大。
6. **隐藏信息限制**：后验看不到手牌/牌库/奥秘身份；镜像、变体与库外牌库可能被误判。
7. 引擎自对弈使用内置 JS 规则引擎，与 SoloStone 完整规则/平衡可能存在差异；对局耗时、局数、错误数已逐里程碑记录在 `engineSelfPlay` 与 `errors`。

## 7. `timeline.json` 结构（供 /strength 页集成）

顶层：`{ schema: 1, updatedAt: ISO, milestones: Entry[] }`，`milestones` 按 `milestone` 升序。

### Entry 字段

```json
{
  "milestone": 44,
  "totalGames": 47465000,
  "generatedAt": "2026-12-20T...",
  "status": "complete",
  "window": { "seedLo": 42968001, "seedHi": 43968000 },
  "samples": {
    "pooled": true, "sliced": false,
    "loaded": 1891144, "withTruth": 17384, "matchedDb": 17384,
    "seedRange": [160401, 47432976], "note": "..."
  },
  "recognition": { "samples": 3000, "top1": 0.9923, "top5": 0.999, "confidence": 0.7753, "entropy": 1.4392 },
  "structure": { "samples": 3000, "keyCardRecall": 0.9961, "curveMatch": 0.5269, "comboRecall": 0.3441 },
  "engineGames": { "games": 102, "failures": 0, "wallSec": 18.212, "perDeck": [ { "deckId": "...", "games": 4, "wins": 1, "draws": 0, "winrate": 0.25, "ci95": { "lower": 0.0456, "upper": 0.6994 }, "avgTurns": 20.75, "vsGreedy": { "games": 2, "winrate": 0.5 }, "vsModel": { "games": 2, "winrate": 0 } } ] },
  "existingSoloStoneFiles": 57,
  "pace": {
    "existing": [ { "pace": "fast", "games": 15488, "draws": 0, "winrate": 0.4963 }, { "pace": "medium", "games": 52608, "draws": 5, "winrate": 0.5043 }, { "pace": "slow", "games": 29184, "draws": 3, "winrate": 0.4942 } ],
    "engine": { "avgTurns": 18.6667, "perDeck": [ { "deckId": "...", "avgTurns": 20.75, "winrate": 0.25 } ] }
  },
  "byHero": [ { "heroId": "paladin", "samples": 759, "top1": 0.9802, "top5": 0.9987, "confidence": 0.7423 } ],
  "byDeck": [ { "deckId": "solo_0", "samples": 374, "top1": 1, "top5": 1, "confidence": 0.8935 } ],
  "delta": { "previous": 43, "recognition": { "top1": 0, "top5": 0, "confidence": 0 }, "structure": { "keyCardRecall": 0, "curveMatch": 0, "comboRecall": 0 }, "note": "" },
  "errors": [ { "subtask": "engine-self-play", "message": "...", "at": "ISO" } ]
}
```

- `status = partial` 当且仅当至少一个子项登记了错误；`errors[]` 为空即 `complete`。
- 指标缺失时字段为 `null`（不是 0）；页面渲染需对 `null` 做降级显示。
- 详细分析（cardLift / permutation / cooccurrence / probe / counterfactual / 逐揭示点 / 现成 matchup 全表）见对应 `mega-<N>.json`，timeline 只放摘要与聚合。

## 8. 本次改动文件清单

- `scripts/v73-milestone-common.mjs` — 共享：进度读取、卡组筛选、样本加载、识别后验、曲线/统计工具。
- `scripts/v73-milestone-report.mjs` — 报告生成、落盘、timeline upsert、引擎自对弈、节奏条件胜率、delta 与 Markdown 渲染。
- `training/milestones/` — `mega-43.json/.md`、`mega-44.json/.md`、`decks.json`、`timeline.json`、`README.md`。
- `docs/v73-milestones.md` — 本文件。
- 临时探针：`.tmp/v73-milestones/probe*.mjs`（不进正式产物）。

未改动：`monitor/strength.*`、`src/v5/expert-weights.js`、`scripts/v71-hsbench-model.mjs`、`third_party/SoloStone`、其他子智能体目录与既有文档；未执行 git commit/push；未停止或重启任何 SoloStone 后台进程。
