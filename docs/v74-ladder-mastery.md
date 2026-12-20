# KAMIDAI v7.4-I2 · 传说前 100 / 登顶级决策水平验收体系与天梯环境牌组库

> 对应产物：`training/v74/ladder/`、`scripts/v74-ladder-meta.mjs`、`scripts/v74-ladder-test.mjs`。
> 本任务**不改 HP 桥接源码**，HP 满血实跑由 B2 负责；本文件与 JSON 只定义离线/模拟标尺、牌组库与训练接入设计。

## 1. 目标与边界

- **目标**：以离线/模拟强对手（满血 HP、开源强 AI、高手牌谱/天梯环境卡组快照）为标尺，建立 L1–L4 分层验收指标；把主流卡组与对策纳入训练采样设计。
- **不做**：自动操作实机排位、外挂、自动点击、进程注入、读取对手隐藏信息、抓取对手隐私。
- **分工**：HP 桥接与实跑归 B2；动作空间归 C；牌组代码归 D；只读助手归 E；策略上线归 G；监控归 H。本任务只新增 `training/v74/ladder/`、`docs/v74-ladder-mastery.md`、`scripts/v74-ladder-*.mjs`。

## 2. 天梯环境牌组库

来源合并：`public/v5/hs/env.json`（vS Data Reaper 天梯/世锦赛牌表）+ `src/v5/deck-db-v73.js`（452 套）+ `training/v73/deckdb/summary.json`。

| 维度 | 分布 |
|---|---|
| 总套数 | 453 |
| 来源 | env 42、pro 15、historical 132、starter 11、external 234、solo 8、opensource-local 11 |
| 职业 | 11 职业全覆盖 |
| archetype | control 75、aggro 64、midrange 281、combo 33 |
| 标准 / 狂野 | standard 300、wild 153 |
| 30 张 / 非 30 张 | sizeOk 281、non30 172（逐套登记于 `meta-summary.non30Ids`） |
| 主流 env 快照 | control 22、aggro 15、midrange 5（combo 信号见各牌组 `comboSignals`） |

每套牌记录：`id / name / nameEn / heroId / archetype / source / sourceDetail / format / era / version / isStandard / tier / bucket / cardCount / uniqueCards / sizeOk / cards / keyCards / winConditions / comboSignals / keywordCoverage / matchupNotes`。

- **30 张校验**：`sizeOk` 按张数标注；非 30 张不进入 L1/L2 验收牌池；historical 桶不入强度评测。不臆造补丁号/扩展名。
- **对策笔记模板**：`matchupNotes` 分 `vsAggro / vsMidrange / vsControl / vsCombo` 四路，含 `keep / replace / playstyle`。内容来自规则推断与 `src/v5/deck-analysis.js` 的制胜条件/Combo/留牌建议，**不编造对局胜率**；笔记内不写百分比胜率。
- **关键卡覆盖**：按卡牌名探测发现/锻造/回溯关键词；外部/历史牌组缺本地中文名映射，能力识别以 deck-analysis 的制胜条件与 Combo 信号为准（见 `meta-summary.keywordCoverageByArchetype`）。

## 3. 分层验收指标（L1–L4）

口径沿用 v7.3 strength 方法学（`docs/strength-methods.md` §2/§3）：严格隐藏信息、双向换边、确定性 seed；deck-pair + seed 为对局簇；局级 Wilson 95% CI，簇级 paired bootstrap B=1000；BT-Elo 同样按簇重采样。

### L1 · 对满血 HP

- **对手池**：满血 HP（B2 补齐事实层后），≥50 套、覆盖 ≥3 archetype、≥8 职业，全部 30 张。
- **聚合**：点估计胜率 ≥75%（目标 78%，区间 75–80%），95% CI 下界 >70%。
- **逐套**：每套 ≥200–400 局且点估计正胜率（>50%）；Wilson 下界 <50% 列为劣势对局单独上报；点估计跌破 40% 记为明显短板。
- **排除**：当前 B- 掩码 HP 的 320 局（0.9844）不计 L1；staged 57 套 2280 局每套不足 ≥200 局 complete 口径，且为掩码近似，不计入。

### L2 · 对天梯主流卡组（按 archetype 分层）

- **牌池**：env / mainstream / current / sizeOk；非 30 张与 historical 排除。
- **分 archetype**：每类 ≥200 局；点估计 ≥55%，Wilson 下界 ≥50%；点估计 <45% 记为被环境压制。
- **整体主流**：点估计 ≥60%，CI 下界 ≥55%。
- **分职业**：输出局数/胜率/CI；任一职业 CI 下界 <45% 标注短板。

### L3 · Elo 榜超过 v6.5 / 强基线

- **模型**：全部直接对局联合拟合 Bradley–Terry；random 锚点 β=0 = 1000 Elo；`Elo = 1000 + 400/ln10 · β`。
- **CI**：以对局簇为单位 bootstrap B=1000，取 2.5%/97.5% 分位；解析 Wald 标准误补充。
- **门槛**：候选 Elo 95% CI 下界 > v6.5 点估计；直接头对头 vs v6.5 paired bootstrap 下界 >50%，簇级符号检验 p<0.05；对 greedy/mcts/score 保持代际单调，无回退。
- **解读**：Elo 为有限对局近似；CI 重叠不代表无差异，CI 不重叠也不构成严格显著性检验。

### L4 · 前 100 / 登顶代理指标（proxy，非实机名次证明）

- **混合强池**：满血 HP + 开源强 AI + League 快照；点估计 ≥65–70%（目标 68%），CI 下界 ≥60%。
- **对主流**：点估计 ≥60%，CI 下界 ≥55%。
- **行为指标**：失误率（违规/非法/明显劣化动作）≤2%（按复盘基线复核）；斩杀线机会转化率；费用/手牌/节奏资源效率；对职业参考局面库决策一致率 ≥70%（职业参考库待接入，先给离线旁证）。
- **代理声明**：没有实机排位对局，**无法直接证明传说前 100/登顶或任何具体段位**；L4 只是代理验收，达标仅代表离线/模拟标尺通过，不代表线上名次。

## 4. 训练接入设计

详见 `training/v74/ladder/training-plan.json`。

### 4.1 对手类别池

| 类别 | 角色 |
|---|---|
| self | 当前候选策略（incumbent），自对弈改进 |
| prior | 历史世代权重（v6.5/v6.6/v7.0/v7.1-LR/v7.1-MLP/v7.3），代际对照防回退 |
| bot | 内置 random/score/greedy/mcts，课程热身；仅旁证，不等同真人 |
| hp | 满血 HP（B2 接入），L1 主标尺；当前 B- 掩码结果不计 |
| opensource | 开源强 AI（解除阻塞后），L4 混合节点 |
| league | League/天梯环境快照，环境适应 holdout 与元对策 |

### 4.2 PFSP / PSRO 采样

- **池保留**：每代新 incumbent 入池并保留历史世代；池内策略不被混合策略稳定碾压。
- **利用**：周期 best-response，以池内最强节点与最新 incumbent 为主要对手补弱点对局。
- **Holdout**：留出一部分主流牌组/快照只评测不进训练对手池，防池内过拟合。
- **元混合**：对手按环境 archetype 频率加权；课程后期逐步提高 hp/opensource/league 占比。
- **对局结构**：确定性 seed；deck-pair + seed 成簇；双向换边，记录先后手拆分。

### 4.3 课程阶段与门槛映射

| 阶段 | 路线 | 权重要点 | 评测门槛 |
|---|---|---|---|
| 0 warmup | R2 离线监督 | bot 1.0 | 离线指标单调改善；对 v6.5 非劣（CI 下界 ≥ -5pp） |
| 1 internal-strong | R3 前瞻搜索 | bot 0.3 / self 0.3 / prior 0.4 | 配对 CI 下界 >50%；延迟达标；方差可量化 |
| 2 external-ramp | R5 联赛 | bot 0.1 / self 0.35 / prior 0.2 / hp 0.35 | L1 聚合、L2 分层、L3 Elo 超 v6.5 |
| 3 selfplay-league | R5 均衡近似 | self 0.5 / prior 0.15 / hp 0.2 / opensource 0.075 / league 0.075 | L4 混合池与主流胜率；行为指标 |

## 5. 当前基线参考（小样本，不达验收）

**既有归档**：`training/v73/search/results/baseline-v65.json`（300 局/对手、33 套内部池、JS 引擎非 SoloStone 规则）：

| 对手 | 胜率 | Wilson 95% |
|---|---:|---|
| random | 0.9867 | [0.9662, 0.9948] |
| greedy | 0.6333 | [0.5774, 0.6859] |
| mcts | 0.8133 | [0.7654, 0.8534] |
| score | 0.5083 | [0.4520, 0.5644] |

**本轮小批**：`training/v74/ladder/baseline-batch.json`（v65 1-ply，28 套 env 30 张牌组，16 局/对手，双向换边）：

| 对手 | 胜率 | Wilson 95% |
|---|---:|---|
| greedy | 0.5000 | [0.2800, 0.7200] |
| random | 0.9375 | [0.7167, 0.9889] |

> 以上均为内置 bot 小样本，CI 偏宽，**仅作基线对照**，不满足 L1–L4 任一门槛，不得作为天梯段位或前 100/登顶证据。HP 当前 B- 掩码口径不并入主 Elo；开源 AI 因工具链/权重/许可阻塞，第三方对局为 0。

## 6. 产物清单

| 路径 | 说明 |
|---|---|
| `training/v74/ladder/meta-decks.json` | 合并牌组库（453 套，含字段/关键卡/制胜条件/对策模板） |
| `training/v74/ladder/meta-summary.json` | 主流 archetype 覆盖、代表牌组、关键卡覆盖、非 30 张登记 |
| `training/v74/ladder/acceptance-criteria.json` | L1–L4 门槛、CI 口径、代理声明、合规边界、当前基线 |
| `training/v74/ladder/training-plan.json` | 对手池、PFSP 采样、课程阶段、门槛映射、开放前置 |
| `training/v74/ladder/baseline-batch.json` | 本轮小批基线（小样本参考，不达验收） |
| `scripts/v74-ladder-meta.mjs` | 生成/校验牌组库与摘要；`--validate`；`--run-batch --games N` 小批基线 |
| `scripts/v74-ladder-test.mjs` | 解析/30 张/职业/archetype/验收 schema/对策模板自检 |

## 7. 已知局限与待补前置

1. 内置 bot 不等同天梯真人；内部牌组池外推到环境需另行评测。
2. 小样本 CI 较宽；显著性结论须结合局数与簇数解读。
3. HP 满血事实层补齐（B2）后才允许并入强度榜；当前掩码结果单列。
4. 开源强 AI 工具链/权重/许可解除阻塞前，L4 混合池不含该节点。
5. League/天梯快照来源待核验；职业参考局面库待接入以支撑 proAgreement 阈值。
6. external/historical 牌组缺本地中文名映射，关键卡能力以 deck-analysis 信号为准。
