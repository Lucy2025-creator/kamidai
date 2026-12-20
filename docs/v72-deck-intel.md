# KAMIDAI v7.2 · 卡组后验 / 整局 30 张识别 / 自定义卡组分析（第三轮）

> 负责人：卡组理解力子智能体。范围：后验信念、对手卡组推断、自定义卡组分析、外部卡组库、真实 SoloStone 隐藏信息样本校准与评测。
> 约束：不读取对手真实手牌/牌库内容；truth 仅作训练标签或评测口径，绝不进入推断特征。v7.1 历史产物保留在 `training/v71/deck/`，本轮新结果全部落 `training/v72/deck/`。

## 1. 本轮目标与结论

| v7.1 局限 | v7.2 目标 | 实测结果 | 是否达标 |
|---|---|---|---|
| OOD N=3 Jaccard 0.2270 | ≥0.25 | 旧口径 OOD N=3 predJaccard **0.2834**（+0.0564） | ✅ |
| OOD N=12 Jaccard 0.337（strict 0.228） | ≥0.25 | 旧口径 OOD N=12 predJaccard **0.4841**（strict 0.3227） | ✅ |
| 30 张多重集完全一致 predAccuracy=0 | >0 | 新库口径库内 N=3 **0.3846**、N=5 **0.8775**、N=8 **0.9765**、N=12 **0.9821**；旧口径库内 N=3 **0.1333** | ✅（库内） |
| 库内评测样本仅 30 条 | 扩充并如实评测 | 新库口径库内 n=17,494（**仅来自 8 套固定 solo 模板**，见局限 1）；旧口径库内 n=30；旧口径 OOD n=17,494 | 样本已扩，代表性受限 |

## 2. 交付物清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 真实卡组数据 | `data/decks/solo-decks.json` | 从 SoloStone deck-truth 去重提取的 8 套合法真实牌组（paladin×2 / priest×2 / mage×2 / warrior×2），含 tags.games 对局数等元数据 |
| 旧库签名快照 | `data/decks/original-433-signatures.json` | 建库前 433 套牌组多重集签名，供双口径 holdout 判定 |
| 建库脚本 | `scripts/v72-deck-build-solo.mjs` | truth 关联去重、合法性校验（11 职业/无未知牌/无 token/无幸运币/限副）、落盘与快照 |
| 样本共享 | `scripts/v72-deck-samples.mjs` | obs×truth 按 gameId 关联去重；`matchDeckNew` / `matchDeckOriginal` 双口径匹配；ORIGINAL_ALLOWED 候选池（不含 solo） |
| 训练脚本 | `scripts/v72-deck-train.mjs` | 温度/匹配强度/未命中惩罚网格 + 来源乘子 + 先验/锚定/曲线参数坐标搜索；truth 仅作标签 |
| 评测脚本 | `scripts/v72-deck-eval.mjs` | baseline/new 两套结果；新库·旧口径库内/OOD 分列；完整 30 张预测、严格 ID 口径、gap、耗时、customDeck |
| 对比汇总 | `scripts/v72-deck-compare.mjs` | 合并 `eval-baseline.json` / `eval-new.json`，生成 `eval.json`（5190 强度面板优先读取）与 `eval-table.md` |
| 自检回归 | `scripts/v72-deck-test.mjs` | solo 入库合法性、双口径匹配、候选池不含 solo、30 槽位/去重/无 token/限副、anchored 字段、旧 API 兼容 |
| 模型参数 | `training/v72/deck/model.json` | 版本 `v72-deck`；含 train/val/OOD 指标与全部校准参数 |
| 评测产物 | `training/v72/deck/eval.json`、`eval-table.md`、`eval-baseline.json`、`eval-new.json` | 机器可读汇总 + Markdown 表 + 两份原始结果 |
| 共享源码改动 | `src/v5/belief.js`、`scripts/v65-build-deckdb.mjs` | 旧导出与既有 UI 行为保持兼容；deck-db.js 由构建脚本生成 |

## 3. 卡组库扩充（433 → 441）

### 3.1 来源与合法性

- 解析 `training/v71/solo/deck-truth/deck-truth-*.jsonl`（139→220 个分片）与 `training/v71/solo/deck-obs.jsonl`，按 `gameId` 关联；truth 全部可映射内部 id，**0 未知牌 / 0 幸运币 / 0 token / 0 超限副本**，长度均 30。
- 去重后仅 **8 套唯一牌组**（生成器模板集中）；与 433 库严格多重集匹配数为 0，大量经典基础牌不在旧库内。
- 合法性校验：卡牌必须存在于 `V5_CARDS`；token 剔除；传说 ≤1、其他 ≤2；按多重集去重；保留 source/heroId/archetype/format/year/tags 元数据，不编造牌组数据。
- 重建后 `DECK_DB` = **441 套**：env 41 / pro 15 / historical 132 / starter 11 / external 234 / solo 8；原版 11 职业全覆盖，0 违规。

### 3.2 双口径设计（防止新入库样本被误算成 OOD）

- **新库口径**：命中当前 441 库且非留出 → library；其余 OOD。
- **旧口径（433 库 holdout）**：对 `original-433-signatures.json` 多重集命中 → 旧库内；未命中一律旧口径 OOD。旧口径候选池 `ORIGINAL_ALLOWED` 显式排除 solo 牌组。
- 训练 OOD 拟合同样限制后验池为 `ORIGINAL_ALLOWED`：否则锚到新入库 solo 牌组会造成旧口径 OOD 指标虚高（已验证未限制时 N=5 Jaccard 虚高至 0.773）。

## 4. 模型与推断改动（`belief.js`）

### 4.1 `predictFullDeck()` 完整 30 张预测牌组

- **混合打分**：后验库内模板加权（每张牌后验概率 × 副本数占比）× 同职业牌频/共现先验 × 费用曲线/牌型先验（快攻偏低费带、控制偏高费带）；默认输出完整 30 张最佳预测牌组，不只 likely 阈值集合。
- **高置信锚定**：top deck 后验 ≥ `anchorThreshold`（校准值 0.25）时，直接采用 top 牌组多重集作为预测；同名多版本归并到锚定牌组所用版本 ID。
- **整数分配**：diffuse 时期望副本 = 分数 × 剩余预算，按最大余数分配；单牌遵守传说 1 / 其他 2 限副；同名多版本只占一个槽位；token/幸运币不入池。
- **副本回填修复（本轮根因）**：v7.1 观察保底阶段按牌名占位，锚定阶段遇到同名直接跳过，已观察到的牌只保留观察次数（1），锚定真值副本 2 无法回填，导致多重集不相等。v7.2 锚定时按牌名归并并回填副本数（保底 ID 与锚定版本不一致时替换为锚定 ID），实测锚定正确时 15 种牌 ×2 = 30 与真值完全一致。
- 校准参数：`anchorThreshold / priorFloor / bandBias`（新增）；`priorBlend / priorPower / cooccurBoost / confidenceSharpness`（v7.1 遗留）。`identifyFullDeck` 返回附带 `prediction` 字段。

### 4.2 训练与校准

- 样本：真实 SoloStone `solo=17,384`（obs×truth 按 gameId 关联去重）+ 上一轮固定集 `legacy=3,100`（含 truth 80，无 truth 3,020 仅自监督监控）+ 引擎对局 `engine=36` + 合法变体 `variants=24`；进入评分 `scored=17,500`。
- 划分：库内按 deckId 哈希 70/30；库外按 gameId 哈希 70/30。拟合抽样控量（库内 500/300、库外 500/250），完整样本在评测脚本上跑；CPU 限制 2–4 线程。
- 拟合目标：验证集后验对数似然 + 0.5×OOD 完整预测 Jaccard + 0.3×完全一致率；网格 + 坐标搜索。
- 模型 `v72-deck` 校准参数：temperature 1.0、matchScale 1.1、sourceWeight{env 0.7, pro 0.7, historical 0.45, starter 0.7, external 0.6, solo 1.3}、priorBlend 0.35、priorPower 1.2、cooccurBoost 0.25、confidenceSharpness 1、anchorThreshold 0.25、priorFloor 0.15、bandBias 0.15。
- 训练验证集：库内 n=1,500 Top-1 0.898 / Top-5 1.000；OOD 验证 n=1,250，N=3 Jaccard 0.2757、N=12 Jaccard 0.4738（exact=0，旧口径 OOD 候选池不含真值模板，完全一致不适用）。

## 5. 评测结果（基线 vs 新版）

### 5.1 口径与样本量

- 指标：N=1/3/5/8/12 揭示点 Top-1/Top-5（库内候选池）、后验熵（bits）、整局 30 张：
  - `predRecall / predJaccard`：按**牌名**归并的 card-level 召回 / Jaccard（同名多版本视为同一张）；
  - `strictRecall / strictJaccard`：按内部 ID（canonId）严格匹配；
  - `predAccuracy`：预测 30 张多重集与真值完全一致的比例；
  - `recall / jaccard`：旧口径 top-1 库内候选牌组的 card-level 重合。
- OOD 批次候选池排除留出牌组；deckId 命中在 OOD 不适用。gap（oracle 全知 − belief 后验）、推断价值（belief − random 先验）、耗时中位/p95。
- 机器可读：`training/v72/deck/eval.json`；表格：`training/v72/deck/eval-table.md`；原始结果：`eval-baseline.json`、`eval-new.json`。
- 注：baseline 为 v7.2 默认参数（未校准模型）口径，与 new（加载 model.json）对比；v7.1 旧代码数字保留在 `training/v71/deck/` 供历史对照。

### 5.2 新库口径 · 库内（library，n=17,494，新版）

| 阶段 | Top-1 | Top-5 | predRecall | predJaccard | predAccuracy | strictRecall | strictJaccard |
|---|---|---|---|---|---|---|---|
| N=1 | 0.6287 | 0.9993 | 0.3860 | 0.2494 | 0.0049 | 0.1302 | 0.0739 |
| N=3 | 0.8242 | 0.9997 | 0.6513 | 0.5594 | 0.3846 | 0.5290 | 0.4707 |
| N=5 | 0.9290 | 0.9998 | 0.9416 | 0.9214 | 0.8775 | 0.9290 | 0.9118 |
| N=8 | 0.9881 | 0.9999 | 0.9918 | 0.9876 | 0.9765 | 0.9897 | 0.9859 |
| N=12 | 0.9939 | 0.9999 | 0.9945 | 0.9910 | 0.9821 | 0.9925 | 0.9895 |

### 5.3 新库口径 · 库外（OOD，n=30，候选池排除留出牌组）

| 阶段 | predRecall | predJaccard | predAccuracy | strictRecall | strictJaccard |
|---|---|---|---|---|---|
| N=1 | 0.1177 | 0.0745 | 0 | 0.1143 | 0.0725 |
| N=3 | 0.1646 | 0.1074 | 0 | 0.1613 | 0.1054 |
| N=5 | 0.2042 | 0.1405 | 0 | 0.2009 | 0.1385 |
| N=8 | 0.2136 | 0.1475 | 0 | 0.2102 | 0.1455 |
| N=12 | 0.2320 | 0.1585 | 0 | 0.2286 | 0.1565 |

> 新库 OOD 仅 30 条（legacy/engine 留出 + 变体），样本小、波动大；solo 真实牌组本轮已入库，故不计入新库 OOD。

### 5.4 旧口径 · 库内（原始 433 库非留出候选池，n=30，新版）

| 阶段 | Top-1 | Top-5 | predRecall | predJaccard | predAccuracy | strictRecall | strictJaccard |
|---|---|---|---|---|---|---|---|
| N=1 | 0.3667 | 0.5667 | 0.4195 | 0.3680 | 0 | 0.4178 | 0.3669 |
| N=3 | 0.5333 | 0.8333 | 0.6982 | 0.6586 | 0.1333 | 0.6982 | 0.6586 |
| N=5 | 0.6333 | 0.8667 | 0.7899 | 0.7428 | 0.1333 | 0.7899 | 0.7428 |
| N=8 | 0.7000 | 0.9333 | 0.8794 | 0.8013 | 0.1000 | 0.8781 | 0.7994 |
| N=12 | 0.7000 | 0.9667 | 0.9191 | 0.8207 | 0.0667 | 0.9178 | 0.8188 |

### 5.5 旧口径 · 库外（原始 433 库候选池；未命中旧库的样本一律 OOD，不含新入库 solo；n=17,494）

| 阶段 | predRecall（名） | predJaccard（名） | predAccuracy | strictRecall（ID） | strictJaccard（ID） |
|---|---|---|---|---|---|
| N=1 | 0.3790 | 0.2428 | 0 | 0.1233 | 0.0677 |
| N=3 | 0.4321 | **0.2834** | 0 | 0.2094 | 0.1175 |
| N=5 | 0.5039 | 0.3391 | 0 | 0.3083 | 0.1771 |
| N=8 | 0.5994 | 0.4194 | 0 | 0.4303 | 0.2553 |
| N=12 | 0.6663 | **0.4841** | 0 | 0.5256 | **0.3227** |

**vs v7.1 旧口径 OOD（同口径候选池）**：

| 阶段 | v7.1 predJaccard | v7.2 predJaccard | Δ | v7.1 strictJaccard | v7.2 strictJaccard | Δ |
|---|---|---|---|---|---|---|
| N=3 | 0.2270 | 0.2834 | +0.0564 | 0.0810 | 0.1175 | +0.0365 |
| N=12 | 0.3369 | 0.4841 | +0.1472 | 0.2280 | 0.3227 | +0.0947 |

> 旧口径 OOD 的 predAccuracy=0 属预期：候选池排除 solo 真值模板，锚定不可能命中真值牌组；完全一致率只在库内口径评估。

### 5.6 决策胜率 gap 与推断价值

| 指标 | 基线 | 新版 | Δ(新−基) |
|---|---|---|---|
| oracle − belief gap | 0.2708 | 0.2709 | +0.0001（基本持平） |
| belief − random 推断价值 | −0.0625 | −0.0764 | −0.0139 |

> **诚实结论**：gap 与推断价值基于 36 局引擎对局 × 2 次贪心推演，样本极小、策略为静态贪心，数字波动大，不构成统计显著结论。本轮 gap 未收窄、推断价值略降；方向不稳定，需更大对局样本与更接近实战的策略复核。

### 5.7 耗时

| 口径 | 基线 | 新版 |
|---|---|---|
| 后验推断中位（ms） | 0.0847 | 0.0727 |
| 后验推断 p95（ms） | 0.1581 | 0.1246 |
| 自定义画像中位 / p95（ms） | 0.1004 / 0.2410 | 0.1064 / 0.2978 |

单次后验推断中位亚毫秒级；自检阈值 p95 < 5ms，实测未超限。

### 5.8 自定义卡组分析（customDeck，n=34）

样本构成：库内参考牌组 12 + 构造快攻/控制/缺前期牌组 12（warrior/paladin/priest/mage）+ 合法变体 10。`eval.json` 顶层 `customDeck` 字段供面板展示。

| 指标 | 数值 | 说明 |
|---|---|---|
| 字段完整率 | 1.0000 | heroId/validCount/avgCost/curve/types/roles/archetypeMix/matchedArchetype/synergies/gaps 无缺失 |
| 曲线识别正确率 | 1.0000 | 0–10 费分段计数与独立重算完全一致 |
| 类型识别正确率 | 1.0000 | 随从/法术/武器/场地/英雄（含任务牌）计数一致 |
| 协同自洽率 | 0.8143 | 已声明协同均能被角色计数支持的比例 |
| 缺口自洽率 | 0.8421 | 已声明缺口均能被曲线/角色条件支持的比例 |
| 建议合法率 | 1.0000 | 推荐替换均为同职业/中立、非 token、未超限副 |
| 原型一致性 | 0.4118 | 画像匹配 archetype 与独立启发式判定一致的比例（启发式较粗，见局限 3） |

## 6. 测试与回归

| 测试 | 结果 |
|---|---|
| `scripts/v72-deck-test.mjs`（新增自检） | 18 通过 / 0 失败 |
| `scripts/v71-deck-test.mjs`（既有回归） | 50 通过 / 0 失败 |
| `scripts/v65-build-deckdb.mjs`（CI 建库） | 通过，DECK_DB=441（env 41 / pro 15 / historical 132 / starter 11 / external 234 / solo 8） |
| `scripts/v65-intel-test.mjs` | 33 通过 / 0 失败 |
| `scripts/v67-intel-test.mjs` | 41 通过 / 0 失败 |
| `scripts/v67-custom-deck-test.mjs` | 15 / 15 通过 |
| `scripts/v70-class-pool-test.mjs` | 全部通过（11 职业池与历史评测产物职业合规） |
| `scripts/v5-test.mjs` | 130,987 通过 / 0 失败 |

自检覆盖：solo 入库合法性、双口径匹配一致、ORIGINAL_ALLOWED 不含 solo、旧留出均来自旧 433 库、预测牌组 30 槽位、无 token/幸运币、副本限副、anchored 字段存在、旧 API 导出兼容、后验概率归一、公开观测不读对手手牌、OOD 候选过滤生效、库完整性与耗时上限。

## 7. 局限与未完成项

1. **库内样本代表性受限（最重要）**：新库口径库内 n=17,494 虽多，但全部来自 **8 套固定 solo 模板**（paladin/priest/mage/warrior 各 2），库内 Top-1/Top-5/完全一致率被重复样本抬高，不代表全职业构筑识别能力；旧口径库内仅 30 条。8 套之外的真实天梯牌组本轮未接入，后续需扩充多样化合法来源。
2. **OOD 先验覆盖不足**：先验来自 DB 库内牌频/共现，对生成器独有单卡覆盖不足；严格 ID 口径低于牌名口径（N=12 strictJaccard 0.3227 vs 名口径 0.4841）；旧口径 OOD 完全一致率为 0。后续可加入手牌/牌库剩余曲线、战吼组合、职业对局环境先验等公开信号。
3. **原型一致性代理较粗**：`archetypeConsistency` 用「低费占比→快攻 / 高费占比→控制」的独立启发式比对画像结果，0.41 的低分主要反映启发式与画像规则口径差异，不等同画像识别错误；曲线/类型识别正确率为 1.0。协同/缺口自洽率 0.81/0.84，少量声明依赖的角色信号未被自检规则完全镜像。
4. **gap 结论不稳定**：决策胜率 gap 依赖 36 局小样本贪心推演，本轮未证实后验推断对终局胜率有稳定增益；需更大对局样本与更接近实战的策略复核。
5. **未做事项**：未接入网络职业对局数据；未对 30 张识别做端到端 UI 实测；未改动 `expert-weights.js`、`README.md`、`package.json`、训练台账、monitor 相关、`v71-rl-train.mjs`、`v71-hsbench-*`、`v71-solo-*`、`src/v5/v71-*.js`（其他并行智能体使用中）。

## 8. 复跑命令

```powershell
$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp'
node scripts/v72-deck-build-solo.mjs          # truth 去重校验 → data/decks/solo-decks.json + 433 签名快照
node scripts/v65-build-deckdb.mjs             # 合并 → src/v5/deck-db.js（441 套）
node scripts/v72-deck-train.mjs              # 校准 → training/v72/deck/model.json
node scripts/v72-deck-eval.mjs --mode baseline
node scripts/v72-deck-eval.mjs --mode new
node scripts/v72-deck-compare.mjs            # 汇总 eval.json / eval-table.md
node scripts/v72-deck-test.mjs               # 自检回归
```

## 9. 未触碰的历史产物

- `training/v71/deck/`（model.json、eval.json、eval-table.md、eval-baseline/new.json、backup/）原样保留，未覆盖。
- SoloStone 100M 后台管线（`v71-solo-*`、obs-stream、deck-truth 分片）未停止/重启；本 agent 未对其写入。
