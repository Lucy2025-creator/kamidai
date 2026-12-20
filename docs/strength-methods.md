# KAMIDAI v73 强度评测 · 方法学与局限（Strength Methods）

> 本文件对应 v73 强度体系（`training/v73/strength/`、`scripts/v73-strength-*.mjs`），取代 v7.2 报告中以共同对手两比例 z 检验作为版本比较主依据的做法。所有结论以 HsBench 原始逐局记录为准，未跑/失败的 pair 标记 N/A，不伪造。

## 1. 评测口径

- **引擎**：SoloStone / HsSim / SabberStoneCore，经 HsBench 隐藏信息模式推进对局（`third_party/SoloStone/sim/HsBench`）。
- **牌池**：8 套原版职业牌组（mage, warrior, priest, mage-frost, warrior-control, priest-combo, paladin, paladin-control），与既有 v6.5 评测同一牌池。**该牌池为内部参照**，外推到其他牌组/环境需另行评测（见 A2 大牌组池）。
- **对局结构**：版本↔bot、bot↔bot、版本↔版本三类直接对局；同 seed 双向换边（`--pairs`），消除先后手偏差。观测只含己方手牌与双方公开场面，对手手牌/牌库仅给张数，不枚举内容、不读取对手奥秘 cardId，不传 truth。
- **局数**：目标每对 ≥ 1024 局（8 牌组 × 8 牌组 × 8 局 × 2 换边）。受算力限制若某对不足，报告如实标注局数与完成度，不以注册数/候选域名冒充可读对局。
- **可复现 seed**：记录于每条结果的 `seedStart`；同一 deck 对 + seed 构成一个对局簇（簇内两局为换边对局）。

### 1.1 节点与量纲口径

| 节点 | 权重 | 策略模式 | 量纲 | 说明 |
|---|---|---|---:|---|
| v6.5（部署） | training/v72/versions/v6.5.json | vModel | 20 | 线上部署 LR 模型 |
| v6.6 | training/v72/versions/v6.6.json | vModel | 20 | 20 维 LR |
| v7.0 | training/v72/versions/v7.0.json | vModel | 20 | 20 维 LR |
| v7.1-LR | training/v72/versions/v7.1.json | vModel | 20 | **仅 vModel 逻辑回归分量**，未使用 policyModel MLP |
| v7.1-MLP | training/v72/versions/v7.1.json | mlp | 20 | **policyModel MLP 价值头（20→24→1）真正前向**参与评分，与 v7.1-LR 对照 |
| v6.4-legacy16 | training/v72/versions/v6.4.json | legacy16 | 16 | 旧 16 维权重按原生 16 维特征前向；**单列面板，不补 0 混入 20 维主榜** |
| random / greedy / score / mcts | C# 内置策略 | — | — | 内置参照 bot，**不等同天梯真人** |

- **legacy-16 处理**：v6.4 来自 git `7cbcefc:src/v5/expert-weights.js`，原生为 16 维特征。本评测实现独立的 16 维前向（`legacy16Features`），不与 20 维模型进入同一 Bradley–Terry 联合拟合；其与 20 维模型的量级差异不可直接解读为强度差。SoloStone 观测不暴露己方牌表/overload，对应两项保持中性 0（与 20 维抽取器一致），此限制在报告中标注。
- **MLP 接入**：`scripts/v71-hsbench-model.mjs` 解析 `policyModel {arch, value, policy}`；`--policy-mode mlp` 时 `evaluateBatch` 与决策评分改用 MLP 价值头前向（与 `src/v5/v71-model.js` `predictValue` 同口径：20→24 tanh 隐层 → 1 输出 sigmoid）。v7.1 同时报告 LR-only 与 LR+MLP 两个节点，旧 v7.1 数字按新口径重跑/重标注。

## 2. Bradley–Terry 强度模型（联合拟合全部直接对局）

设节点 $i$ 的强度为 $p_i=e^{\beta_i}$，$i$ 对 $j$ 的期望胜率

$$
P(i\text{ 胜 }j)=\frac{p_i}{p_i+p_j}=\frac{1}{1+e^{-(\beta_i-\beta_j)}}.
$$

每条记录为 $n_{ij}$ 局、得分 $s_{ij}=\text{胜}+0.5\times\text{平}$（胜=1、负=0、平=0.5）。对数似然

$$
\ell(\beta)=\sum_{i,j}\left[s_{ij}\log p_i+(n_{ij}-s_{ij})\log p_j\right].
$$

- **MLE**：MM（Bradley–Terry 乘子迭代）求解，收敛阈值 $10^{-11}$，最多 300 轮；所有直接对局（版本↔bot、bot↔bot、版本↔版本）一起拟合。
- **锚点**：`random` 节点 $\beta=0$，对应 **1000 Elo**；

$$
\mathrm{Elo}_i=1000+\frac{400}{\ln 10}\beta_i.
$$

- **解析标准误**：由观测 Fisher 信息矩阵求逆得到 Wald 标准误（作为 CI 的解析补充）。
- **95% 置信区间（cluster bootstrap）**：以对局簇（同 deck 对 + seed）为重抽样单位，在每条 pair 内有放回抽回同数目的簇，重算胜场并重新拟合 BT；重复 $B=1000$ 次，取 Elo 的 2.5%/97.5% 分位作为 95% CI。**簇内两局相关（换边），以簇为单位去相关；簇间由独立 seed 生成，视为独立。**
- **排名解读**：Elo 为有限对局下的近似估计，样本量不同则 CI 宽度不同；CI 重叠不代表无差异，CI 不重叠也不构成严格显著性检验。不把近似排名当精确排名。

## 3. 版本间比较：直接头对头 + paired bootstrap + 簇级符号检验（McNemar 仅核对换边一致性）

版本↔版本只采用**直接头对头对局**（版本↔版本 pair 的逐局记录），不再以基于共同对手的两比例 z 检验作主依据。

- **配对单位**：同一 deck 对 + seed 的两局（换边）为一对；簇键对牌组序做归一化（排序），避免换边局 deckA/deckB 对调后被拆到不同簇。A 视角每簇得分 $=(g_1+g_2)/2\in\{0,0.5,1\}$。记录方向与视角相反时，winner 1↔2 先归一到视角节点。
- **胜率与 Wilson CI**：$s/n$，给出 Wilson 95% 区间。
- **paired bootstrap**：按簇有放回重抽样（$B=1000$），重算 A 视角平均得分，取 2.5%/97.5% 分位作为配对 bootstrap 95% CI。
- **强度显著性（簇级符号检验）**：按簇多数票——$w$ = 视角方多数胜的簇数，$l$ = 对手多数胜的簇数，平簇（$q=0.5$）剔除；双侧精确二项检验 $H_0:p=0.5$，$p=\min(1,2\Pr(X\le\min(w,l)))$。该 $p$ 与胜率/CI 口径一致，作为强弱结论依据。
- **McNemar（换边一致性核对，非强度）**：$b$ = 视角方胜第一局负第二局；$c$ = 视角方负第一局胜第二局。连续性修正统计量

$$
\chi^2=\frac{(|b-c|-1)^2}{b+c},\quad p=P(\chi^2_1>\chi^2).
$$

$b+c=0$（无不一致对局）时 $p=1$。McNemar $p$ 只反映换边/先后手是否对称，**不作为强弱显著性**；报告样本量（对局数、簇数）、胜率、bootstrap CI、簇多数胜/负/平、强度符号检验 $p$、$b/c$、McNemar $p$。
- **独立性说明**：簇内两局相关（换边），bootstrap 以簇去相关；各簇由独立 seed 生成，簇间视为独立。牌池仅限内部参照，不等同天梯真人对局。

## 3b. 硬门槛（greedy / random / mcts）

- **目标**：对每对手 ≥ 2,000 局、双向换边、隐藏信息、**大牌组池**、胜率 ≥ 99% 且 95% CI 下界 ≥ 99%。
- **当前结果（大牌组池 A2，44 套 DECK_DB 分层抽样 11 职业×4）**：random 3871 局、胜率 92.03%、CI [91.14%, 92.84%]；greedy 3871 局、胜率 75.77%、CI [74.39%, 77.09%]；**mcts 未跑**（无 A2 结果，门槛不成立）。三项均**未达标**，如实标记。
- **内部 8 套旁证（口径分开，不混算）**：v6.5 在内部 8 套、n=1024 下 random 99.4%、greedy 89.6%、mcts 82.5%；该口径不满足大牌组池要求，仅作旁证。score 另行继续。
- **牌池口径隔离**：大牌组池门槛由 A2/B4 评测结果提供；内部 8 套与 44 套分层抽样为两套独立口径，结果不混算。

## 3c. 外部对手：HearthPilot（保真度 B-，不并入主 Elo）

- 已跑通 **320 局**跨引擎真实对局（v6.5 315 胜 / 5 负 / 0 平，胜率 0.9844，Wilson 95% CI [0.9640, 0.9933]；先手 159/160、后手 156/160；局均 16.59 回合；HP 决策 7490 次、回退贪心 5 次、引擎崩溃 0）。
- **保真度 B-（公开观测掩码，非满血 HP）**：HP 缺失事实层按 0/unknown 掩码，未走上游 prepare_policy_rows / EOT dead-feature 掩码，事件历史置空。0.9844 只反映本桥接工程口径下、掩码特征近似模型上的对局表现，**不是「KAMIDAI 击败满血 HP」**。
- **合规隔离**：该对局不并入主 Elo 联合拟合，不进入强度榜；后续独立宿主补齐事实层后才可接入。证据：`training/v73/hearthpilot/summary.json`、`docs/v73-hearthpilot-bridge.md`。

## 3d. 每 1M 局卡组理解里程碑（timeline）

- 读 `training/milestones/timeline.json`，逐里程碑返回累计局数、recognition（Top-1 / Top-5 / 置信度 / 熵）、structure（关键牌召回 / 曲线匹配 / Combo 召回）、byHero/byDeck 摘要、与上一里程碑的 delta，以及 `mega-<N>.json/.md` 报告路径；数据缺失时页面与 API 优雅占位。不修改 `training/milestones/**` 与 `scripts/v73-milestone-*`。

## 3e. 轮次 Elo 版本化（循环式重锚）

- 每轮新权重产生后，以上一轮冠军权重为新基准线（锚定 1000，可配置），跑完整直接对局矩阵（新权重 vs 上一版权重、历史世代权重、所有 bot、HearthPilot（若有真实对局）），重新拟合 BT Elo + 95% CI。
- 记录“相对上一代”的 Elo 变化与直接头对头胜率/CI/p；排行榜按轮次存档 `training/strength/elo-round-<N>.json`，索引 `training/strength/round-index.json`。
- 追加新候选：`node scripts/v73-strength-round.mjs --candidate <weights.json> --round <N> [--mode vModel|mlp|legacy16] [--label ...]`。
- **诚实约束**：没有新权重时只归档当前/上一轮基线，不伪造多轮迭代；当前仅 round-1（v7.3 当前榜），v7.2 已发布基线数值保留在 `training/v72/strength/` 供对照。

## 4. 产物与入口

- 原始逐局/逐簇记录：`training/v73/strength/pair-<A>__<B>.json`（含 matchups：deckA/deckB/seed/seat/winner/turns/decisions）。
- 拟合与装配：`scripts/v73-strength-model.mjs`（BT MLE、cluster bootstrap、paired bootstrap、簇级符号检验、McNemar 换边核对、hardGates、milestones、assembleStrength）。
- 报告生成：`scripts/v73-strength-report.mjs` → `training/strength-report.json/.md`、`docs/v73-strength-report.md`、`docs/strength-offline.html`。
- 在线页面：`/strength`（`monitor/strength.html`、`monitor/strength.js`、`monitor/strength.css`），接口 `GET /api/strength`（`scripts/monitor-server.mjs`）。

## 5. 已知局限

1. 内置 bot 强度不等同天梯真实玩家；卡组池为 8 套原版职业，外推需 A2 大牌组池评测。
2. 小样本 pair 的 CI 较宽；显著性结论需结合局数与簇数解读。
3. **HearthPilot（A3）320 局，保真度 B-，不计 Elo**：跨引擎编码器与前向验证已完成（真实 SoloStone obs 前向 3/3，CPU 单决策中位 ~222ms），并跑通 320 局真实对局（v6.5 315 胜/5 负/0 平，胜率 0.9844，CI [0.9640, 0.9933]）。但 HP 事实层按公开观测掩码置零（死亡反击/战吼派系/冲锋/组件分组/疲劳/过载/尸体/冻结/免疫/历史事件/己方牌库身份等），不是满血 HP；该对局不并入主 Elo 联合拟合、不进入强度榜，不声称击败满血 HP；后续独立宿主补齐事实层后才可接入。证据：`training/v73/hearthpilot/summary.json`、`docs/v73-hearthpilot-bridge.md`。
4. legacy-16 因观测限制，牌表质量/过载两项特征保持中性 0；与 20 维模型不混排。
5. MLP 节点当前在 HsBench 1-ply 克隆搜索中以 MLP 价值头评分；策略头（policy head）的动作选择路径在 Node 引擎评测（`scripts/v71-eval.mjs`）中使用，HsBench 侧以价值头为准。
