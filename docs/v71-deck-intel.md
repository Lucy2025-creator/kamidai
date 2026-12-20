# KAMIDAI v7.1 · 卡组后验 / 整局 30 张识别 / 自定义卡组分析

> 负责人：卡组理解力子智能体。范围：后验信念、对手卡组推断、自定义卡组分析、外部卡组库、隐藏信息样本校准与评测。
> 约束：不读取对手真实手牌/牌库内容；truth 仅作训练标签或评测口径，不进入推断特征。

## 1. 交付物清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 外部卡组数据 | `data/decks/external-decks.json` | 公开开源仓库提取的真实牌组（含 source/heroId/name/archetype/format/year/sourceUrl/origin/tags 元数据） |
| 构建脚本 | `scripts/v71-deck-build-external.mjs` | 解析外部来源、ID 归一、合法限副、去重、落盘 |
| 模型参数 | `training/v71/deck/model.json` | 校准后的温度/来源先验/匹配与未命中权重；含训练/验证指标 |
| 训练脚本 | `scripts/v71-deck-train.mjs` | 分阶段揭示点校准（truth 仅作标签），可增量消费 `training/v71/solo/obs-stream/*.jsonl` |
| 评测脚本 | `scripts/v71-deck-eval.mjs` | 基线/新版两套结果，库内·OOD 分列，含完整 30 张预测、gap、推断价值、耗时、customDeck 画像指标 |
| 样本共享 | `scripts/v71-deck-samples.mjs` | SoloStone obs×truth 按 gameId 关联去重、ID 归一、留出划分、库内/OOD 判定 |
| 对比汇总 | `scripts/v71-deck-compare.mjs` | 合并 `eval-baseline.json` / `eval-new.json`，生成 `eval.json` 与 `eval-table.md` |
| 自检回归 | `scripts/v71-deck-test.mjs` | 归一化、隐藏信息、30 张识别计数/去重、OOD、API 兼容、耗时上限、库完整性 |
| 共享源码改动 | `src/v5/belief.js`、`src/v5/deck-intel.js`、`src/v5/deck-eval.js`、`src/v5/deck-analysis.js`、`scripts/v65-build-deckdb.mjs` | 旧导出与既有 UI 行为保持兼容；改动前备份在 `training/v71/deck/backup/` |

## 2. 外部卡组库扩充

### 2.1 来源与数量（本地已克隆的公开开源仓库，`third_party/external-ai/`，gitignored 不入库）

| 来源 key | 站点/仓库 | 解析 | 入库 | 去重/违规剔除 |
|---|---|---|---|---|
| `npc` | SoloStone `LocalDecks.NpcDecks`（HearthPilot fasterstone npc/decks-v1.json，附 sourceUrl） | 59 | 59 | 0 |
| `casual` | SoloStone 休闲固定列表（casual-decks-v1.json） | 8 | 7 | 1 与库内重复 |
| `arena` | SoloStone 竞技场草稿（arena-decks-v1.json） | 200 | 169 | 31 违反标准限副（传说>1 / 其他>2）被剔除 |
| `deckstring` | hearthstone-decks.net 标准环境 deckstring（standard-decks*.json，本地 `deckcode.js` 解码） | 124 | 0 | 123 与库内/跨来源多重集重复，1 卡池不足 |
| `ladder` | vS Data Reaper 天梯缓存（ladder.json，显式内部牌表） | 42 | 0 | 41 与库内重复，1 卡池不足 |
| `seed` | pro-decks-seed.json（deckstring 解码） | 16 | 1 | 15 与库内重复 |

- 外部库合计 **236 套**；并入 `DECK_DB` 后 **234 套**（2 套与既有 env/pro/historical/starter 多重集重复，被构建脚本去重）。
- 重建后 `DECK_DB` 共 **433 套**（env 41 / pro 15 / historical 132 / starter 11 / external 234），原版 11 职业全覆盖。
- 职业覆盖（外部库）：paladin 14 / shaman 24 / warrior 17 / deathknight 30 / demonhunter 18 / druid 21 / hunter 22 / mage 26 / priest 25 / rogue 15 / warlock 23。

### 2.2 合法与质量规则

- 卡牌必须存在于 `V5_CARDS`；token 牌（`c.token`）一律剔除。
- 标准限副：传说 ≤1，其他 ≤2；超限副本在构建时截断为合法上限。
- 与既有 `DECK_DB` 按多重集（multiset）去重；跨来源同样去重。
- 每套保留 `source`、`sourceUrl`、`site`、`accessed`、`origin`、`tags`、`archetype`、`format`、`year`；不编造牌组数据。
- 未采用/不可用来源说明：
  - HearthPilot `exp/decks/*.txt` 仅含牌名标题、无牌表，未使用。
  - `arhow-SabberStoneCoreAi/Decks.cs` 等为 2017 旧环境英文牌名列表，与本地目录 ID 映射不可靠，未纳入，避免语义近似兜底。
  - 公开 meta 站点（HearthPilot 网页端等）本次未直接联网抓取；所有入库牌组均来自本地已克隆仓库的显式牌表或可解码 deckstring。
  - `third_party/SoloStone/plugin/LocalDecks.cs` 与 npc 数据同源，未重复计入。

### 2.3 构建与重建

```powershell
node scripts/v71-deck-build-external.mjs   # 重建 data/decks/external-decks.json
node scripts/v65-build-deckdb.mjs           # 合并进 src/v5/deck-db.js（现有 env/pro/historical/starter 一并重建）
```

## 3. 模型与推断改动

### 3.1 `belief.js`（后验信念）

- **可校准参数注入**：新增 `setBeliefModel(params)` / `getBeliefModel()`；未注入时回退 v6.7 默认口径。参数包括：softmax 温度、匹配强度、来源先验乘子、稀有度加成、职业牌加成、核心牌加成、未命中惩罚、可发现/随机牌折减、未知牌惩罚。belief.js 保持纯同步、无 DOM/Node fs 依赖。
- **公开观测后验**：仍以职业 + 已公开打出牌为特征；评分口径沿用稀有度/职业牌加成、未命中惩罚、传说牌二次打出近似排除。
- **节奏/回合先验微调**：`opts.ctx = { turn, maxMana }` 下，中后期高费偏重给控制倾向微调、前期低费偏重给快攻倾向微调（仅用公开回合/水晶信息）。
- **候选过滤**：`opts.allowedDeckIds` 支持 OOD 评测时排除留出牌组。
- **整局 30 张识别**：新增 `identifyFullDeck(belief, opts)`，按后验候选牌组加权输出对手剩余牌库逐张概率、期望副本、判明状态：
  - `confirmed`：已公开打出（已判明）；
  - `likely`：后验概率 ≥0.35 的高置信候选；
  - `unknown`：其余未知牌；
  - 附 `summary`（已判明/高置信/未知数量、后验牌组数、期望副本合计）与 `deckPosterior`（前 8 候选及其匹配/缺失）。
- **v7.2 完整 30 张预测牌组**：新增 `predictFullDeck(belief, opts)`，后验质量低 / 库内无匹配时，用「库内牌组后验加权模板混合 × 同职业牌频/共现先验 × 费用曲线/牌型先验」混合打分，按期望副本做整数分配，默认输出完整 30 张最佳预测牌组（不只 likely 阈值集合）；同名多版本只占一个槽位，token/幸运币不入池。混合权重由校准参数 `priorBlend / priorPower / cooccurBoost / confidenceSharpness` 控制。`identifyFullDeck` 返回中附带 `prediction` 字段。
- 旧导出全部保留：`bayesBelief`、`handDistribution`、`nextTurnThreats`、`beliefEntropy`、`determinizeFromBelief`、`classPoolFallback`、`countOf`、`cardMeta`、`extractObserved`、`prepareIndex`、`uniformMix`、`cardFaceDamage`、`cardIsAoe`。

### 3.2 `deck-intel.js`（对手卡组推断）

- 重新导出 `identifyFullDeck`、`setBeliefModel`、`getBeliefModel`；`inferOpponentDeck` 在保留全部旧字段（`heroId/observed/candidates/top/archetype/archetypeMix/unknownMass/summary/keyThreats/topDecks/handDistribution/nextTurnThreats/entropy`）的基础上，新增 `fullDeckIdentification` 字段。
- 推断时把公开回合/水晶作为 `ctx` 传入后验。

### 3.3 `deck-eval.js` / `deck-analysis.js`（自定义卡组分析）

- 新增 `analyzeDeckProfile(heroId, cards, opts)`：曲线分布（0–2 / 3–4 / 5+ / 6+）、类型与角色配比（直伤/AOE/解牌/过牌/回血护甲/嘲讽/召唤/奥秘/法伤/冲锋突袭）、协同组合识别（法伤+直伤、武器+冲锋、召唤+嘲讽、过牌续航）、结构缺口（前期空窗/中期断档/高费过载/缺解牌/缺过牌/缺回血）、警告与匹配 archetype。
- `deepAnalyzeDeck` 输出新增 `profile` 字段；既有 `estimateDeckWinrate`、`analyzeArchetypeRobustness`、`recommendReplacements` 接口与返回结构不变。
- 分析为轻量公开牌表计算，不读取任何隐藏区域；耗时纳入评测。

### 3.4 校准训练（v7.2）

- 样本：真实 SoloStone 隐藏信息样本 `training/v71/solo/deck-obs.jsonl`（公开观测：gameId/heroId/opponentHeroId/opponentPlayed/turns）+ 真值 `training/v71/solo/deck-truth/deck-truth-*.jsonl`（`truthOppDeck`），按 `gameId` 关联去重；truth **仅作训练标签/评测口径，绝不进入推断特征**。另保留上一轮固定集 `training/v67/ss-hidden-obs.jsonl`（80 条含 truth）+ 我方引擎确定性自对弈对局，保证可比。
- 划分：库内样本按 deckId 哈希 70/30 切训练/验证；库外样本按 gameId 哈希 70/30 切 OOD 训练/验证。网格拟合抽样控量（库内 500/300、库外 500/250），完整样本在评测脚本上跑；CPU 限制 2–4 线程。
- 拟合：温度 / 匹配强度 / 未命中惩罚网格 + 来源先验乘子坐标搜索 + v7.2 先验混合参数（`priorBlend / priorPower / cooccurBoost`）坐标搜索；目标为验证集后验对数似然 + 0.5×OOD 完整预测 Jaccard。
- `training/v71/solo/obs-stream/*.jsonl` 中**无 truth** 的样本仅用于公开观测熵监控，不参与命中/召回评分。
- 落盘：`training/v71/deck/model.json`（参数 + train/val/OOD 指标）。当前 `v71-deck-2`：库内验证 Top-1 0.750 / Top-5 0.9125；OOD 验证（N=5/12）recall 0.4157、Jaccard 0.1749。

## 4. 评测结果（基线 vs 新版，v7.2）

### 4.1 口径与样本量

- 评分样本：真实 SoloStone `solo=17384`（obs×truth 按 gameId 关联去重）+ 上一轮固定集 `legacy=3100`（其中含 truth 80，无 truth 3020 仅自监督监控）+ 引擎对局 `engine=36` + 合法变体 `variants=24`；进入评分 `scored=17500`。
- 划分：`library=30`（真实牌组严格多重集匹配 433 库且未被留出）；`ood=17494`（未匹配库内的 SoloStone 对局 + 变体 + 留出引擎对局）；held-out 牌组=62。SoloStone 真值牌组与 DB 严格多重集匹配数为 0，库内批次主要来自引擎/legacy。
- 指标：N=1/3/5/8/12 揭示点 Top-1/Top-5（库内 433 候选池）、后验熵（bits）、整局 30 张：
  - `predRecall / predJaccard`：完整 30 张预测牌组按**牌名**归并的 card-level 召回 / Jaccard（同名多版本视为同一张）；
  - `strictRecall / strictJaccard`：按内部 ID（hsId）严格匹配的同口径指标；
  - `predAccuracy`：预测 30 张多重集与真值完全一致的比例；
  - `recall / jaccard`：旧口径 top-1 库内候选牌组的 card-level 重合。
- OOD 批次候选池排除留出牌组；deckId 命中在 OOD 不适用。gap（oracle 全知 − belief 后验）、推断价值（belief − random 先验）、耗时中位/p95。
- 完整机器可读结果：`training/v71/deck/eval.json`；表格：`training/v71/deck/eval-table.md`；两份原始结果：`eval-baseline.json`、`eval-new.json`。

### 4.2 库内（library，n=30，新版）

| 阶段 | Top-1 | Top-5 | recall | Jaccard | predRecall | predJaccard |
|---|---|---|---|---|---|---|
| N=1 | 0.3000 | 0.7333 | 0.7044 | 0.6206 | 0.5949 | 0.4092 |
| N=3 | 0.6000 | 0.9000 | 0.9101 | 0.8566 | 0.6719 | 0.4628 |
| N=5 | 0.7333 | 0.9333 | 0.9426 | 0.9077 | 0.8165 | 0.5577 |
| N=8 | 0.8000 | 0.9667 | 0.9666 | 0.9445 | 0.8744 | 0.6085 |
| N=12 | 0.8000 | 0.9667 | 0.9666 | 0.9445 | 0.9002 | 0.6303 |

库内后期 deck 命中与 card-level 重合保持高位；完整预测牌组在 N=12 召回 0.90、Jaccard 0.63（受同名多版本与槽位分配限制，低于 top-1 库内候选口径）。

### 4.3 库外（OOD，候选池排除留出牌组，n=17494）

| 阶段 | predRecall（名） | predJaccard（名） | strictRecall（ID） | strictJaccard（ID） | 基线 predJaccard（名） |
|---|---|---|---|---|---|
| N=1 | 0.4788 | 0.2041 | 0.1273 | 0.0470 | 0.1974 |
| N=3 | 0.5243 | 0.2274 | 0.2128 | 0.0810 | 0.2224 |
| N=5 | 0.5863 | 0.2604 | 0.3108 | 0.1224 | 0.2588 |
| N=8 | 0.6624 | 0.3039 | 0.4316 | 0.1786 | 0.3042 |
| N=12 | 0.7163 | 0.3374 | 0.5259 | 0.2280 | 0.3375 |

- 对比第一轮 OOD（严格 ID 口径，N=12 recall 0.145 / Jaccard 0.079）：v7.2 严格 ID N=12 recall **0.526**、Jaccard **0.228**；牌名口径 Jaccard **0.337**。N=5/8/12 牌名 Jaccard 分别 0.260 / 0.304 / 0.337，达到 ≥0.25 的目标区间（N=3 为 0.227，早期信息不足）。
- 基线与新版预测牌组指标接近：校准主要改善后验集中度与 gap，OOD 先验混合模板本身在基线默认参数下已提供主要增益；`predAccuracy`（30 张多重集完全一致）两版均为 0。
- deck-level Top-1/Top-5 在 OOD 不适用（真实牌组不在候选池）。

### 4.4 决策胜率 gap 与推断价值

| 指标 | 基线 | 新版 | Δ(新−基) |
|---|---|---|---|
| oracle − belief gap | 0.2222 | 0.1459 | −0.0763（差距收窄） |
| belief − random 推断价值 | −0.0138 | +0.0277 | +0.0415（由负转正） |

> **诚实结论**：gap 与推断价值基于 36 局引擎对局 × 2 次贪心推演，样本极小、策略为静态贪心，数字波动大，不构成统计显著结论。本次 gap 较基线收窄 0.076，推断价值由 −0.014 抬到 +0.028；方向与预期一致，但仍需更大对局样本复核。

### 4.5 耗时

| 口径 | 基线 | 新版 |
|---|---|---|
| 后验推断中位（ms） | 0.1090 | 0.1091 |
| 后验推断 p95（ms） | 0.2303 | 0.1968 |
| 自定义画像中位 / p95（ms） | 0.2010 / 0.7547 | 0.1905 / 0.5209 |

单次后验推断中位在亚毫秒级；自检阈值 p95 < 5ms，实测未超限。

### 4.6 自定义卡组分析（customDeck，n=34）

样本构成：库内参考牌组 12 + 构造快攻/控制/缺前期牌组 12（warrior/paladin/priest/mage）+ 合法变体 10。`eval.json` 顶层 `customDeck` 字段供面板展示。

| 指标 | 数值 | 说明 |
|---|---|---|
| 字段完整率 | 1.0000 | heroId/validCount/avgCost/curve/types/roles/archetypeMix/matchedArchetype/synergies/gaps 无缺失 |
| 曲线识别正确率 | 1.0000 | 0–10 费分段计数与独立重算完全一致 |
| 类型识别正确率 | 1.0000 | 随从/法术/武器/场地/英雄（含任务牌）计数一致 |
| 协同自洽率 | 0.8143 | 已声明协同均能被角色计数支持的比例 |
| 缺口自洽率 | 0.8421 | 已声明缺口均能被曲线/角色条件支持的比例 |
| 建议合法率 | 1.0000 | 推荐替换均为同职业/中立、非 token、未超限副 |
| 原型一致性 | 0.4118 | 画像匹配 archetype 与独立启发式判定一致的比例（启发式较粗，见局限） |

## 5. 测试与回归

| 测试 | 结果 |
|---|---|
| `scripts/v71-deck-test.mjs`（新增自检） | 50 通过 / 0 失败 |
| `scripts/v70-class-pool-test.mjs` | 全部通过（11 职业池与历史评测产物职业合规） |
| `scripts/v65-intel-test.mjs` | 33 通过 / 0 失败 |
| `scripts/v67-intel-test.mjs` | 41 通过 / 0 失败 |
| `scripts/v67-custom-deck-test.mjs` | 15 / 15 通过 |
| `scripts/v5-test.mjs` | 130987 通过 / 0 失败 |

自检覆盖：后验概率归一、公开观测不读对手手牌（交换手牌内容后后验不变）、30 张识别无重复 cardId、状态合法、confirmed 均来自已出牌、计数一致、OOD 候选过滤生效、外部牌组入库且 11 职业覆盖、无未知牌/token/超限副本、API 导出兼容、推荐替换接口兼容、`inferOpponentDeck` 旧字段保留且新字段存在。

### 对既有测试的必要调整

- `v65-intel-test.mjs`：原断言「候选概率和 ≈1」与 top-K 候选裁剪口径不一致（未进入候选的先验质量并入 `unknownMass`）；改为「候选概率和 + unknownMass ≈1」，与测试内既有注释口径对齐。
- 构建脚本 `v65-build-deckdb.mjs`：在牌组归一阶段加入标准限副截断（传说 ≤1、其他 ≤2）；修复了既有 `pro` 来源中 1 套 3 张普通牌的违规。
- 既有测试未写死卡组数量；重建后库规模为 433 套（env 41 / pro 15 / historical 132 / starter 11 / external 234）。

## 6. 局限与未完成项

1. **库内样本极少**：17384 条 SoloStone 真值牌组与 433 库严格多重集匹配数为 0，库内批次仅 30 条（引擎/legacy）；库内 Top-1/Top-5 数字样本小，波动大。校准先验参数仅作缩放，不代表天梯真实胜率。
2. **OOD 预测口径**：牌名口径把同名多版本计为同一张牌，严格 ID 口径更低（N=12 Jaccard 0.228 vs 名口径 0.337）；30 张多重集完全一致（`predAccuracy`）两版均为 0。先验来自 DB 库内牌频/共现，对 SoloStone 生成器独有单卡覆盖不足；后续可加入手牌/牌库剩余曲线、战吼组合、职业对局环境先验等公开信号。
3. **原型一致性代理较粗**：`archetypeConsistency` 用「低费占比→快攻 / 高费占比→控制」的独立启发式比对画像结果，0.41 的低分主要反映启发式与画像规则口径差异，不等同画像识别错误；曲线/类型识别正确率为 1.0。协同/缺口自洽率 0.81/0.84，少量声明依赖的角色信号未被自检规则完全镜像。
4. **gap 结论不稳定**：决策胜率 gap 依赖 36 局小样本贪心推演，本次方向为收窄，但未证实后验推断对终局胜率有稳定增益；需更大对局样本与更接近实战的策略复核。
5. **外部来源覆盖有限**：本次未联网抓取公开 meta 站点；arena 草稿套牌虽通过限副校验，但未必是竞技构筑；旧英文牌名仓库因映射可靠性未纳入。
6. **未做事项**：未接入网络职业对局数据；未对 30 张识别做端到端 UI 实测；未改动 `expert-weights.js`、`README.md`、`package.json`、训练台账、monitor 相关、`v71-rl-train.mjs`、`v71-hsbench-*`、`v71-solo-*`、`src/v5/v71-*.js`（其他并行智能体使用中）。

## 7. 复跑命令

```powershell
$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'
node scripts/v71-deck-build-external.mjs     # 外部库 → data/decks/external-decks.json
node scripts/v65-build-deckdb.mjs             # 合并 → src/v5/deck-db.js
node scripts/v71-deck-train.mjs              # 校准 → training/v71/deck/model.json
node scripts/v71-deck-eval.mjs --mode baseline
node scripts/v71-deck-eval.mjs --mode new
node scripts/v71-deck-compare.mjs            # 汇总 eval.json / eval-table.md
node scripts/v71-deck-test.mjs               # 自检回归
```

## 8. 备份与回滚

- 改动前共享文件备份：`training/v71/deck/backup/`（`belief.js`、`deck-intel.js`、`deck-eval.js`、`deck-db.js`、`v65-build-deckdb.mjs`）。
- 回滚方式：用备份覆盖对应源码后重跑 `v65-build-deckdb.mjs` 即可；`data/decks/external-decks.json` 与 `training/v71/deck/` 下模型/评测产物可单独删除，不影响既有代码路径。
