# KAMIDAI v7.7 · L1 根因定位报告（14M best 权重：JS 链路 vs HsSim 原生引擎对照）

> 评测时间：2026-12-21（Asia/Shanghai）。口径：隐藏信息、双向换边、固定种子基址 761101、Wilson 95% CI + 配对 bootstrap 95% CI（B=2000）。
> 合规：未停止/改动在途 v3 训练与 fast pipeline；未修改 `src/`、`expert-weights.js`、`v74-fast-pipeline`、`training/v75/scaling`、`training/v75/net`、`third_party/SoloStone`；未 push；未改 README/版本号。离线 val 指标仅作旁证，不替代 L1 对局结论。

## 1. 结论速览（先给判定）

**JS 链路 43.21% 的落后，不能单独归因于模型泛化；同一份权重在原生 HsSim(SabberStone) 引擎内对复刻贪心为 51.42%（CI 跨 0.5，持平偏上）。两环境差值提示存在可观的「JS 引擎 ↔ SabberStone 规则/桥接口径差」，但对手强度与牌池不同、控制批未跑成，尚不能把缺口全部记到桥接账上。**

| 环境 | 对手 | 有效对局 | 胜/负/平 | 胜率 | Wilson 95% CI | 配对 bootstrap Δ |
| --- | --- | --- | --- | --- | --- | --- |
| JS 引擎（v76 L1，best） | v6.5 锚点专家 | 1104 | 477 / 627 / 0 | **43.21%** | [0.4031, 0.4615] | -0.1359 [-0.1920, -0.0779] |
| JS 引擎（v76 L1，1m-e1） | v6.5 锚点专家 | 1104 | 473 / 631 / 0 | 42.84% | [0.3995, 0.4578] | -0.1431 [-0.2011, -0.0833] |
| **原生 HsSim（本批）** | 本地复刻贪心 | 600 | 308 / 291 / 1 | **51.42%** | [0.4734, 0.5531] | 均值 0.5142 [0.4733, 0.5542] |

- 原生 600 局未达 1000 目标；CI 下界 0.4734 < 0.5、上界 0.5531 > 0.5，**属持平/略优区间，不是显著压制**。
- 锚点对照（v75 诊断口径，供参照）：模型 vs greedy 50.68% [0.4769, 0.5358]；模型 vs score 39.09% [0.3612, 0.4186]，Δ -0.2183。
- **复现性弱信号（两环境一致）**：后手显著弱于先手；弱项职业/牌组集中；攻击与出牌时机存在固定混淆；价值头在训练 ep2 已恶化（vLL 0.6982），best 暂为 ep1。

## 2. 任务与评测口径

### 2.1 待区分的两个根因假设

- **假设 A · 训练泛化/价值判断不足**：行为克隆 Top-1 已 97.35%，但头对局强度弱；策略泛化、价值校准、节奏判断存在缺陷。
- **假设 B · JS 引擎 ↔ SabberStone 原生桥接口径差**：自研 JS 引擎规则实现、卡 ID/特征映射、结算口径与训练数据来源引擎（HsSim hidden greedy）不一致，导致模型在 JS 侧被系统性低估。

### 2.2 原生对照实现（可行链路已验证）

- 引擎：第三方 .NET C# `SabberStoneCore` 模拟器，位于 `third_party/SoloStone/sim/HsSim/`（`HsSim.exe serve` 常驻）。
- 桥接：复用引擎内置 `oracle` 策略——每步把公开观测 + 合法动作写成一行 JSON 到 stdout，阻塞从 stdin 读回 `{index, decision}`；引擎仍由 SoloStone 推进，**未改 C# 源码**。
- 侧车：进程内实例化 `training/v75/l1/net_sidecar.py` 的 `Sidecar`，加载 `weights-14m-full-best.pt`；观测经 `build_req` 翻译成侧车 schema（self/foe/actions/turn/side/ourClass/oppClass），动作类型按 `training/v75/net/vocab.py` 词表映射。
- 基线：另一侧由本地贪心决策，评分逐字复刻 `GreedyPolicy.cs`（斩杀 → 出牌价值 → 有利交换 → 打脸 → 英雄技能），仅用公开观测。
- 换边：局序号偶数模型走 player、奇数模型走 opponent；逐局胜负从 `gamesOut` JSONL 聚合。
- 驱动与汇总：`training/v77/l1-root/native_eval.py`（分批落盘 + 增量刷盘）、`build_native_result.py`（固化结果 JSON）、`probe_oracle.py`（协议探测）。

### 2.3 权重元信息

- 检查点：`training/v75/scaling/weights-14m-full-best.pt`（63,963,192B，meta `tag=14m-full`，24 套牌）。
- ep1：val CE 0.3761、动作 Top-1 97.35%、typeCE 0.0247 / typeTop1 99.11%、vLL 0.4742；ep2 CE 0.3530 但 vLL 0.6982 恶化，best 暂为 ep1。
- 模型：`V75PlusNet`（13.75M 参数，dim 352、4 层 Transformer、8 头）；词表 `training/v75/net/vocab.json`（V=8405）。

## 3. 原生引擎对照结果（600 局，模型 vs 复刻贪心）

### 3.1 总体与先后手

| 口径 | 局数 | 胜场 | 胜率 |
| --- | --- | --- | --- |
| 全部 | 600 | 308（负 291 / 平 1） | **51.42%**（按全部局 51.33%） |
| 模型先手（player） | 300 | 184 | 61.33% |
| 模型后手（opponent） | 300 | 124 | 41.33% |

- 先手 → 后手落差 **20.0pp**；后手偏弱在 JS 链路同样存在（JS 先手 46.20% / 后手 40.22%，落差 6.0pp）。后手节奏/起手调度是两环境复现的模型侧弱项。

### 3.2 分职业（原生 classic 牌池仅含 4 职业）

| 职业 | 局数 | 胜场 | 胜率 |
| --- | --- | --- | --- |
| warrior | 130 | 83 | 63.85% |
| priest | 155 | 89 | 57.42% |
| mage | 155 | 78 | 50.32% |
| paladin | 160 | 58 | 36.25% |

### 3.3 分牌组（原生短名牌组）

| 牌组 | 职业 | 局数 | 胜场 | 胜率 |
| --- | --- | --- | --- | --- |
| warrior | warrior | 60 | 44 | 73.33% |
| priest | priest | 89 | 61 | 68.54% |
| mage | mage | 63 | 37 | 58.73% |
| warrior-control | warrior | 70 | 39 | 55.71% |
| mage-frost | mage | 92 | 41 | 44.57% |
| priest-combo | priest | 66 | 28 | 42.42% |
| paladin | paladin | 81 | 33 | 40.74% |
| paladin-control | paladin | 79 | 25 | 31.65% |

### 3.4 动作类型分布与策略一致性（模型侧 17,185 条决策）

| 动作类型 | 条数 |
| --- | --- |
| PLAY_CARD | 5,677 |
| MINION_ATTACK | 4,942 |
| END_TURN | 4,555 |
| HERO_POWER | 754 |
| HERO_ATTACK | 657 |
| CHOOSE | 600 |

- 模型与贪心的动作类型一致率 **95.65%**（16,438 / 17,185）；未见随机选招、非法动作或整体空过退化。
- Top 类型混淆对（贪心类型 → 模型类型，条数）：

| 贪心 → 模型 | 条数 |
| --- | --- |
| HERO_ATTACK → MINION_ATTACK | 254 |
| MINION_ATTACK → PLAY_CARD | 178 |
| PLAY_CARD → MINION_ATTACK | 151 |
| HERO_ATTACK → PLAY_CARD | 114 |
| MINION_ATTACK → HERO_POWER | 17 |
| MINION_ATTACK → HERO_ATTACK | 12 |
| HERO_ATTACK → HERO_POWER | 11 |
| PLAY_CARD → HERO_ATTACK | 8 |

- 混淆集中在「该打脸还是解场 / 该站场还是攻击」的交换时机判断，而非卡牌识别错误。

### 3.5 回合阶段分段

| 阶段 | 决策数 | 对应对局胜率 |
| --- | --- | --- |
| 早期（1–4 回合） | 3,313 | 51.25% |
| 中期（5–8 回合） | 3,859 | 52.51% |
| 后期（9+ 回合） | 10,013 | 56.09% |

后期决策占比偏高且胜率略高；早期节奏（站场/交换/留牌）未体现优势。

### 3.6 价值校准（模型头 value vs 实际对局结果）

| 价值区间 | 决策数 | 实证胜率 |
| --- | --- | --- |
| [0, 0.25) | 4,487 | 0.1643 |
| [0.25, 0.5) | 2,967 | 0.3987 |
| [0.5, 0.75) | 3,497 | 0.5785 |
| [0.75, 1] | 6,234 | 0.8658 |

- 校准曲线单调（0.16 → 0.40 → 0.58 → 0.87），Brier **0.1661**（n=17,185）；原生环境下价值头方向基本可靠，低价值段略偏悲观。
- 对照：训练记录 ep2 价值损失恶化（vLL 0.4742 → 0.6982），共享表示稀释价值回归是已知风险；当前 best 仍为 ep1。

## 4. JS 链路既有结果归因（1104 局 + 787 条调试采样）

### 4.1 分职业（best 视角，JS 69 套牌池）

| 职业 | 局数 | best 胜率 | 评价 |
| --- | --- | --- | --- |
| priest | 112 | 70.54% | 强项 |
| hunter | 96 | 60.42% | 强项 |
| warrior | 112 | 54.46% | 中上 |
| paladin | 96 | 54.17% | 中上 |
| demonhunter | 96 | 44.79% | 持平偏弱 |
| deathknight | 96 | 40.63% | 偏弱 |
| rogue | 96 | 39.58% | 偏弱 |
| shaman | 96 | 31.25% | 弱项 |
| warlock | 96 | 29.17% | 弱项 |
| mage | 112 | 25.89% | 弱项 |
| druid | 96 | 20.83% | 最弱 |

- 0% 牌组 12 套（0/16）：warrior-egg、quest-warlock、even-warlock-5、hex-mug-shaman、cthun-herald-zee-shaman、kingsbane-rogue、starter-rogue、big-priest-12、infinity-paladin、kalec-burn-mage、tony-druid、ramp-cthun-druid-2；≤12.5% 共 24 套。
- 弱项集中在高费过渡、任务线、蛋体系、combo/控制卡组。

### 4.2 调试决策采样（787 条，JS 侧）

- 动作分布：PLAY_CARD 355、END_TURN 185、MINION_ATTACK 147、HERO_ATTACK 48、HERO_POWER 40、CHOOSE 11、TRADE_CARD 1。
- 价值：均值 0.463、中位 0.46；288/787 决策价值 <0.3。top-1 概率均值 0.88、中位 0.9998（高置信、双峰）。
- END_TURN 185 条，平均手牌 3.95、场面 1.46；其中 185 条 `nActs=1`（仅结束回合可选），非主动空过。
- 采样不含逐决策对局胜负，价值校准未能在该文件内闭合；校准结论以原生对照批次 diags 为准。

## 5. 根因判定（证据分级）

### 5.1 有证据支持的结论

1. **模型在训练数据来源引擎（HsSim 原生）内并非全面失能**：对复刻贪心 51.42%，策略类型 95.65% 与贪心一致，价值校准单调。离线高 Top-1 没有完全背离对局表现。
2. **JS 链路存在可观的规则/桥接口径差嫌疑**：同权重在 JS 对锚点 43.21%，在原生对贪心 51.42%。训练样本本就来自 HsSim hidden greedy，原生环境才是分布内环境；JS 侧的规则实现、卡 ID 归一化、特征映射残余差会系统性拉低模型表现。
3. **模型侧确有复现性弱项，不能推给引擎**：
   - 后手弱（两环境一致，原生落差 20.0pp）；
   - 攻击/出牌时机固定混淆（打脸 vs 解场、站场 vs 交换）；
   - 弱项职业/牌组集中（JS druid/mage/warlock/shaman；原生 paladin-control/priest-combo/mage-frost）；
   - 价值头随训练轮次恶化的风险已被训练记录证实（ep2 vLL 0.6982）。

### 5.2 尚未闭合、不能下结论的部分

1. **对手强度混淆**：原生基线是复刻贪心，JS 对手是 v6.5 锚点专家；二者强度不同，51.42% 与 43.21% 的差值里混有「对手强弱」与「引擎口径」两项，无法直接相减归因。
2. **控制批未跑成**：greedy-vs-greedy 公平性对照本轮未完成，桥接侧是否存在系统性偏差未被直接验证。
3. **牌池/职业不同**：原生 classic 池仅 4 职业，JS 为 69 套 11 职业；弱项画像只能部分互证。
4. **样本量**：原生 600 局，CI 跨 0.5；需要补足到 ≥1000 局并补控制批后，才能把「桥接差」与「模型弱」的量级分开。

### 5.3 倾向判断（供下一轮排期参考，非定论）

- JS-L1 的 43.21% 大概率是 **「锚点专家强度 + JS/原生规则口径差 + 模型自身后手/交换时机弱项」三者叠加**；其中纯模型容量/卡牌识别问题证据较弱，规则口径差与对手强度的占比需要原生补测拆分。
- 不支持「模型已达标」：原生 CI 跨 0.5，JS 两轮均 reject，后手与弱项职业未改善。

## 6. 失败模式清单

| # | 失败模式 | 证据 | 归属 |
| --- | --- | --- | --- |
| F1 | 后手节奏/起手调度弱 | 原生先手 61.33% / 后手 41.33%；JS 先手 46.20% / 后手 40.22% | 模型侧 |
| F2 | 打脸 vs 解场、站场 vs 交换时机混淆 | 原生 top 混淆对合计 717 条（攻击/出牌互转为主） | 模型侧 |
| F3 | 弱项职业/牌组集中 | JS druid 20.83%、mage 25.89%、warlock 29.17%、shaman 31.25%；原生 paladin-control 31.65%、priest-combo 42.42% | 模型侧 + 数据覆盖 |
| F4 | 高费过渡 / 任务线 / 蛋体系 / combo 判断弱 | JS 0% 牌组 12 套，集中于上述体系 | 模型侧 + 数据覆盖 |
| F5 | 价值头随训练恶化、低价值段偏悲观 | ep2 vLL 0.6982；原生 [0,.25) 实证 0.164、[.25,.5) 实证 0.399 | 训练侧 |
| F6 | JS↔原生规则/特征残余口径差 | 同权重两环境胜率差；已修 `hs_` 前缀 OOV 与侧车维度错读；残余 OOV ≈0.55%（升级变体/core 复刻） | 桥接/引擎侧 |
| F7 | 早期站场优势不足 | 原生早期 51.25% < 后期 56.09% | 模型侧 |

## 7. 优先级建议

### 7.1 表征 / 桥接修复（P1，先消除测量偏差）

1. **对齐 JS 引擎与 SabberStone 规则口径**：抽牌/疲劳/奥秘触发/随从攻击结算/buff 与复制/光环数值；逐规则比对两引擎同一局面的合法动作与结算结果。
2. **收敛残余 OOV 卡牌**：升级变体（`CATA_190H`、`AV_141T` 等）与 core 复刻映射补全；建立卡 ID 归一化回归表，评测前统计 OOV 比例。
3. **原生引擎内补公平性对照**：先跑 greedy-vs-greedy（应 ≈50%）验证桥接无系统性偏差；再争取把 v6.5 锚点策略移植到原生侧，得到「同引擎、不同对手」的可比对局，拆分对手强度与引擎口径贡献。
4. **观测 schema 双向核对**：手牌/场面/武器/任务/地标/奥秘计数与训练 `data.row_to_example` 字段逐项对齐，确认无漏字段或类型错读。

### 7.2 训练改进（P2）

1. **后手/起手调度加权**：补先后手平衡样本，复盘开局留牌与早期回合站场决策；对手牌调度策略单独监督。
2. **弱项课程配比**：druid / mage / warlock / shaman（JS）与 paladin-control / priest-combo / mage-frost（原生）在课程采样中加权；任务线、蛋体系、高费过渡、combo 决策样本定向补充。
3. **价值头正则**：降低共享表示对价值回归的稀释，独立价值正则/瓶颈约束，抑制 ep2 式 vLL 恶化；价值校准（分箱实证 vs 预测）纳入训练监控。
4. **交换时机样本复核**：针对 F2 混淆对，抽取「可打脸/可解场/可站场」多候选局面，复核教师贪心选择并补难例。
5. **样本规模**：按既定路线继续扩样至 1000w+ 局；每代须碾压上代，T2 对 T0 达到 80% 胜率目标。

### 7.3 评测链路（P3）

1. 原生对照补足 ≥1000 局并落盘配对 CI；控制批（greedy-vs-greedy）纳入默认流程。
2. 侧车攒小批量前向 + 张量缓冲复用，压低逐决策 collate/搬张量开销；定位两轮 ~19s 单点离群（GC / 张量重建 / 阻塞）。
3. 训练后续产出更新 `weights-14m-full-best.pt` 时，按同一 69 套 / 1104 局 JS 口径与原生口径双重复跑，结果追加到 `l1/curve.json`。

## 8. 局限与未完成项

1. 原生对照 **600 局**（目标 ≥1000）；c3 批次 10,522 条决策因进程中断无对局结果，已排除出胜率聚合。
2. 对手为本地复刻贪心，非 v6.5 锚点专家；两套牌池/职业不同，胜率不可直接相减。
3. **greedy-vs-greedy 控制批未跑成**，桥接公平性未直接验证。
4. 隐藏信息合规：对手手牌仅张数，不传手牌内容/牌库顺序/奥秘 cardId。
5. 离线 val（Top-1 97.35%、typeTop1 99.11%）仅旁证策略模仿精度，不替代 L1 对局强度结论。
6. v3 训练（`14m-full-v3`）在途未干预；fast pipeline 未停。

## 9. 产物清单

| 路径 | 内容 |
| --- | --- |
| `training/v77/l1-root/result-native-14m-full-best.json` | 原生 600 局结构化结果：胜率/Wilson/bootstrap/先后手/职业/牌组/类型分布/一致性/混淆/回合带/校准/局限 |
| `training/v77/l1-root/attribution-js.json` | JS 链路归因：两轮 L1 指标、职业对比、弱项牌组、debug 采样统计 |
| `training/v77/l1-root/native_eval.py` | 原生对照驱动：oracle 桥接、观测翻译、贪心基线、分批落盘/增量刷盘、聚合统计 |
| `training/v77/l1-root/build_native_result.py` | 汇总已落盘批次、固化最终结果 JSON（可复跑） |
| `training/v77/l1-root/probe_oracle.py` | oracle 协议探测（2 局 138 决策 0 失败） |
| `training/v77/l1-root/native-games-out-c{0,1,2}.jsonl` | 原生逐局结果（公开流）；`.truth.jsonl` 为对手牌组 companion |
| `training/v77/l1-root/native-diag-model-c{0,1,2}.jsonl` | 模型侧逐决策诊断（类型/来源/目标/价值/概率/贪心类型/是否分歧） |
| `training/v75/eval/l1/result-14m-full-best.json` | JS 链路 best 权威结果（1104 局） |
| `training/v75/eval/l1/result-14m-1m-e1.json` | JS 链路 e1 权威结果（1104 局） |

## 10. 复现命令

```powershell
$env:TEMP='D:\DSH\Future\kamidai\.tmp\t'; $env:TMP='D:\DSH\Future\kamidai\.tmp\t'
$py='D:\DSH\Future\kamidai\.tmp\torch-cuda-venv\Scripts\python.exe'

# 原生对照（分批落盘；CUDA 侧车 --vram-frac 0.22，显存占用受限）
& $py training/v77/l1-root/native_eval.py --games 1000 --chunk 200 `
  --control-games 200 --device cuda --vram-frac 0.22

# 汇总已落盘批次并固化结果 JSON
& $py training/v77/l1-root/build_native_result.py

# 自测
node --check scripts/v76-l1-eval.mjs
node scripts/v75-eval-test.mjs
```
