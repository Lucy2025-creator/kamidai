# KAMIDAI v6.7 · 任意自定义卡组分析（custom deck analysis）

## 1. 概述

本模块对**任意用户卡组**（卡组代码导入、自建、职业/中立混搭、随机卡、缺牌/多牌、全中立、同名传说超编等边界）输出完整的深度分析：胜率粗评、制胜点、致命缺陷、卡组内 combo 配合、随机性依赖度、推荐替换牌，以及「对手只看公开信息时这套卡会被误判成哪些 archetype」的鲁棒性模拟。

### 改动与新增文件

| 文件 | 说明 |
| --- | --- |
| `src/v5/deck-analysis.js` | 原有分析模块，向后兼容：保留全部旧 API 与旧字段，新增 `combos` / `recommendations` / `archetypeRobustness` / `winrateEstimate` / `normalization` 字段；`analyzeRandomness` 增补 `dependencyScore` / `dependencyNote`。 |
| `src/v5/deck-eval.js` | 新增评估引擎：归一化、公开特征签名、环境对手选择、快速自对弈胜率粗评、archetype 鲁棒性模拟、推荐替换。不被 `engine.js / expert.js / deck-intel.js / deck-db.js / cards.js` 反向依赖。 |
| `scripts/v67-custom-deck-common.mjs` | 共享工具：确定性 PRNG、随机卡组/边界卡组生成。 |
| `scripts/v67-custom-deck-test.mjs` | 自检：≥10 套随机自定义卡组 + 3 套边界 + 1 套环境对照，字段/类型/范围/序列化断言。 |
| `scripts/v67-custom-deck-bench.mjs` | 基准：16 套随机/边界/对照卡组真实跑分析，落盘耗时与结论摘要。 |
| `training/v67/custom-deck-test.json` | 自检结果（通过数、问题、每套摘要）。 |
| `training/v67/custom-deck-bench.json` | 基准结果（每套耗时、胜率、Top archetype、推荐替换、缺陷/告警）。 |

未改动：`README.md`、`package.json`、`src/v5/update.js`、`deck-intel.js`、`expert.js`、`engine.js`、`deck-db.js`、`cards.js`、`scripts/v65-analysis-test.mjs`。

## 2. 输入归一化

- `cards` 支持字符串 id 数组，或 `{ cardId, upgraded }` / `{ id, upgraded }` 对象数组；空数组、`null`、未知 id 均不抛错。
- 归一化结果记入 `normalization`：`requestedCount`（请求张数）、`validCount`（有效张数）、`invalidIds`（无法识别的 id）、`duplicatedLegendary`（同名传说超编）、`warnings`（合法性/张数告警）。
- 非 30 张、同名传说 >1、同名普通 >2、含无法识别 id 都会在 `warnings` 中如实记录；分析仍继续。
- 所有对外返回值保证可 JSON 序列化：数字兜底为有限值，不出现 `NaN` / `undefined`；卡组为空时各字段返回安全兜底结构。

## 3. 胜率估计（小样本粗评）

### 3.1 方法

1. **对手选择**：从 `DECK_DB` 中 `source === 'env'` 的环境牌组里按 archetype（aggro / midrange / control / combo）轮换选取最多 6 套；优先同职业牌组，不足时退回全职业环境池。
2. **对局设置**：每套对手默认 2 局，换边先后手；确定性 seed（由职业 + 卡组 id 列表哈希派生），可复现。
3. **策略**：对局推演使用 `expert.rolloutState` 内置的 `quickPolicyAction` 轻量启发式策略（不做深度搜索），回合/步数有上限（默认 28 回合 / 320 步），单局耗时受控。
4. **结果统计**：胜 1 分、平 0.5 分、负 0 分；`rate = (wins + 0.5·draws) / games`；置信区间用 **Wilson 区间**（z=1.96）给出上下界。
5. **兜底**：引擎对局异常时跳过该局；无可用对手或空卡组时 `games=0、rate=null`，并在 `sampleNote` 说明。

### 3.2 输出口径（`winrateEstimate`）

- `games / wins / draws / losses / rate`：对局数与得分胜率（`rate` 为 `null` 表示未估算）。
- `opponents`：逐局对手 `{ opponentId, opponentName, heroId, archetype, source, result }`，`result ∈ win / draw / loss / error`。
- `confidence`：`{ lo, hi, method }` Wilson 区间；样本为 0 时上下界为 `null`。
- `sampleNote`：固定标注「小样本粗评」，说明样本量与口径。
- `warnings`：归一化合法性告警。

### 3.3 实测耗时（本机 Node v22.23.2）

- 基准 16 套：总耗时约 **1.0 s**，平均 **≈63 ms/套**；单套 12 局快速自对弈。
- 自检 15 套：总耗时约 **1.25 s**（含断言与序列化开销）。

## 4. 制胜点 / 缺陷 / Combo / 随机性依赖 / 推荐替换

### 4.1 制胜点 `winConditions`（沿用并兼容旧口径）

按公开特征识别：直伤爆发、铺场推进、节奏压制、控制后期、法术伤害联动、资源价值、随机上限、武器路线、任务/英雄牌；每条带 `title / type / strength(1~5) / description / evidence / cards`，强度降序最多 5 条。

### 4.2 致命缺陷 `fatalFlaws`（沿用并兼容旧口径）

覆盖前期空窗、中期断档、高费过多、缺解牌/AOE、缺过牌、缺回血护甲、制胜点单一、随机性依赖过高、低质量单卡、构筑合法性；每条带 `title / severity(致命/严重/一般) / description / evidence / advice`，严重度降序最多 6 条。

### 4.3 卡组内 Combo `combos`（新增）

基于卡面效果与关键词识别卡组内明确配合，每条：

- `title / type / strength(1~5) / description / evidence / members`；
- `members` 为组件卡 `{ id, name, cost, role, count }`，标注角色（法伤光环、直伤法术、武器、冲锋/突袭、连击核心、铺垫牌、召唤、嘲讽、直伤来源、combo 组件等）；
- 识别类型：法术伤害联动、武器+冲锋节奏、连击配合、爆发直伤簇、铺场+嘲讽资源 combo、ctx 显式声明 combo、费用曲线峰值。

### 4.4 随机性依赖度 `randomness`（扩展旧结构）

- 旧字段保留：`total / discoverCount / randomCount / variance(低/中/高) / score(0~100) / cards / assessment / gambleOuts`。
- 新增 `dependencyScore`（同 0~100 依赖分）与 `dependencyNote`（按高/中/低给出依赖度说明）。

### 4.5 推荐替换牌 `recommendations`（新增）

- 从同职业 + 中立环境牌池（`poolFor`）中按曲线缺口与缺陷推荐 3~6 张；
- 缺口映射：前期空窗→低费站场/解牌；中期断档→3~4 费中坚；高费过多→平滑低费/价值；缺解牌/AOE→去除/清场；缺过牌→补牌；缺回血→回血/护甲/嘲讽；随机性过高→稳定站场/解牌；
- 每条 `{ id, name, cost, type, role, quality, reason, addresses }`；`addresses` 为对应缺陷标题列表；已满编（传说 1、其他 2）与同名多版本不再重复推荐。

## 5. 隐藏信息 archetype 推断鲁棒性（新增）

### 5.1 方法（仅公开信息）

1. 取卡组公开卡牌列表，按确定性顺序逐步揭示（4 / 8 / 12 / 全部）张牌，构造若干「公开观测序列」。
2. 每个序列调用 `deck-intel.beliefFor(heroId, observed)` 取后验 archetype 分布；`beliefFor` 异常或无结果时，退回由公开特征签名（随从/法术/武器/奥秘/直伤/过牌/嘲讽/冲锋/法伤密度、平均费用、低费/高费占比）映射的先验分布兜底。
3. 跨阶段聚合分布并归一化，输出 Top-K archetype 概率、误判风险（`1 − Top 概率`）与说明。

### 5.2 输出口径（`archetypeRobustness`）

- `stages`：每个揭示阶段 `{ revealed, source, archetypeMix, top }`；`source ∈ beliefFor / feature-fallback`。
- `archetypeMix`：`{ aggro, midrange, control, combo }`，概率和为 1。
- `topArchetypes`：`{ archetype, prob, note }` 降序列表。
- `misjudgmentRisk`：`{ score(0~1), level(高/中/低), explanation }`。
- `featureSignature`：公开特征签名；`caveat`：口径声明（仅公开列表与揭示序列，不读取真实隐藏手牌/牌库/奥秘身份）。

### 5.3 隐私与隐藏信息约束

- 模拟过程**只使用卡组公开卡牌列表**；不读取、不引用对手真实手牌、牌库、奥秘身份、英雄牌等隐藏字段。
- `beliefFor` 本身即按公开信息推断；本模块仅把它当作「对手视角」的推断器做鲁棒性评估，不把后验当成真实卡组事实。

## 6. 实测摘要（`training/v67/custom-deck-bench.json`）

| 卡组 | 张数 | 胜率粗评 | 对局 | Top archetype | 推荐 | 耗时 |
| --- | --- | --- | --- | --- | --- | --- |
| mixed:warrior | 30 | 0.833 | 12 | control | 6 | 105 ms |
| mixed:mage | 30 | 0.917 | 12 | aggro | 6 | 79 ms |
| mixed:priest | 30 | 0.750 | 12 | control | 6 | 53 ms |
| mixed:rogue | 30 | 0.917 | 12 | midrange | 6 | 77 ms |
| mixed:hunter | 30 | 1.000 | 12 | aggro | 6 | 53 ms |
| mixed:druid | 30 | 0.917 | 12 | midrange | 6 | 44 ms |
| mixed:warlock | 30 | 0.750 | 12 | control | 6 | 82 ms |
| mixed:shaman | 30 | 0.833 | 12 | midrange | 6 | 54 ms |
| mixed:paladin | 30 | 0.750 | 12 | aggro | 6 | 68 ms |
| mixed:blade | 30 | 0.667 | 12 | midrange | 6 | 52 ms |
| mixed:onmyo | 30 | 0.750 | 12 | midrange | 6 | 38 ms |
| mixed:shinobi | 30 | 0.833 | 12 | midrange | 6 | 31 ms |
| edge:neutral-only | 30 | 0.792 | 12 | aggro | 6 | 68 ms |
| edge:short-24 | 24 | 1.000 | 12 | midrange | 6 | 70 ms |
| edge:dup-legendary | 30 | 0.833 | 12 | aggro | 6 | 71 ms |
| control:env | 30 | 0.750 | 12 | midrange | 6 | 56 ms |

> 胜率为 12 局快速自对弈粗评，样本量小；高分区间包含策略偏向与样本噪声，**仅作量级参考**，不代表天梯真实强度。完整逐局对手、置信区间与告警见 JSON。

## 7. 局限

1. **小样本**：默认每套对手 2 局、共 12 局，Wilson 区间仍偏宽；对局结果对起手手牌与随机事件敏感。
2. **策略强度有限**：推演使用 `quickPolicyAction` 启发式策略，未接专家搜索/训练模型；两类构筑的真实差距可能被压缩或放大。
3. **环境覆盖**：对手取自 `DECK_DB.env`（当前以炉石职业环境牌组为主），神代原生职业（blade/shrine/oni/onmyo/shinobi）环境牌组少，对照池有限。
4. **combo 识别为规则口径**：基于关键词/效果类型与卡内联动判断，不做跨牌出牌序列搜索；隐蔽联动可能漏判。
5. **推荐牌池质量**：推荐排序用本地简化质量分，未接入线上职业对局数据；最终取舍需结合当前环境。
6. **隐藏信息不可见**：鲁棒性模拟只回答「公开信息下会被怎么误判」，不还原真实对手手牌/牌库。
7. **非法构筑不修正**：超编/缺牌/未知 id 仅记录告警，分析不代为补全；胜率在非法构筑上的参考价值更低。

## 8. 回归与运行

```bash
node scripts/v67-custom-deck-test.mjs    # 自检（≥10 随机 + 边界 + 对照），落盘 training/v67/custom-deck-test.json
node scripts/v67-custom-deck-bench.mjs  # 基准，落盘 training/v67/custom-deck-bench.json
node scripts/v65-analysis-test.mjs       # 旧分析模块回归
node scripts/v5-test.mjs                 # 引擎基础回归
node scripts/v65-fullcard-test.mjs       # 全卡效果回归
```

本次交付：`v67-custom-deck-test` **15/15 通过**；`v65-analysis-test`、`v5-test` 回归通过（见交付回复中的实测记录）。
