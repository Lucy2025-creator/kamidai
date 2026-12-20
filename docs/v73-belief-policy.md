# KAMIDAI v7.3 · 信念驱动的主动策略切换（v73-belief-policy）

> 子任务 M2：当对手卡组后验 Top-1 置信度 ≥ 阈值（0.80 / 0.85 / 0.90 消融）时，基于 DECK_DB
> 牌表数据画像触发反制策略/搜索先验；实现奖励塑形（正确识别+针对获胜正奖励、误判惩罚/校准）；
> 真实规则下做触发 vs 不触发、阈值、识别正确/错误分层胜率消融，报告 CI 与配对检验。

## 1. 背景与目标

- 复用并诊断现有后验能力：`src/v5/belief.js`、`src/v5/deck-intel.js`、`src/v5/deck-adapt.js`、
  `src/v5/deck-analysis.js`、`src/v5/deck-eval.js`、卡组库 `src/v5/deck-db.js`（441 套，11 职业）。
- 新增独立模块（不改公共文件、不改其他子智能体目录）：
  - `src/v5/v73-belief-profile.js`：牌表数据画像与反制偏好；
  - `src/v5/v73-belief-policy.js`：信念特征、触发判定、动作偏置、奖励塑形；
  - `scripts/v73-belief-common.mjs`：牌组池 / 统计 / 校准共享工具；
  - `scripts/v73-belief-eval.mjs`：消融评测；
  - `scripts/v73-belief-train.mjs`：奖励塑形接入、离线验证与校准探针。
- 产物目录：`training/v73/belief/`（消融明细、训练验证、校准参数）。

## 2. 现有后验诊断（核验结论）

### 2.1 后验口径

- `bayesBelief(heroId, playedIds, { topK, ctx })`（belief.js）返回 `allDecks: [{ deckId, name,
  heroId, archetype, probability, matched, missing, cards, count, unique }]`，按概率降序。
- **置信度定义**：Top-1 后验概率 `allDecks[0].probability`；`inferOpponentDeck` 暴露的
  `confidence` 即该值。附带 `top2`、`margin = top1 − top2`、后验熵 `entropy`（bits）、
  `archetypeMix`（aggro/midrange/control/combo）。
- 评分口径：稀有度加成 / 职业牌加成 / 未命中惩罚 / 传说牌重复排除 / key card 加权，再经
  `exp(score / temperature)` 归一为 softmax 概率；`temperature` 默认 1.0，可由
  `setBeliefModel` 注入（训练产物 `training/v71/deck/model.json`，运行时默认未注入）。

### 2.2 更新时机与信息来源

- 每次决策可按需重算；`extractObserved(foe)` 只读取**公开信息**：
  `cardsPlayed / cardsPlayedThisGame`（已公开打出的牌）、场上明牌（非 token）、武器、地标、任务。
- **隐藏信息合规（已核验）**：不读取 `foe.hand / foe.deck / foe.secrets[i].cardId / foe.heroCard`
  的内容；`handDistribution / nextTurnThreats / identifyFullDeck` 都是在后验候选牌组上做牌槽位
  概率聚合，不引用真相手牌/牌库。`determinizeFromBelief` 只在克隆世界线内重抽隐藏区域。
- 局限：后验质量取决于已出牌数量；开局 0–2 张牌时分布弥散（置信度接近 1/候选数）。

### 2.3 校准现状（未校准）

- 现有概率是启发式打分的 softmax 相对集中度，**未对真实识别率做过校准**；仓库内无 Platt /
  温度缩放拟合产物。本任务在离线样本上补做校准探针（见 §7）：报告原始 ECE 与 Platt 缩放后 ECE。
- 另有 `unknownMass` 为启发式兜底质量，不参与 Top-1 置信度。

## 3. 模块设计与接口

### 3.1 牌表画像（`v73-belief-profile.js`）

仅由 DECK_DB 卡牌列表统计可复核的牌表特征（复用 deck-eval 的 `normalizeCards / featureSignature`，
只读导入）：

- 费用曲线 `curve[0..10]`、`avgCost`、`cheapShare(≤2 费)`、`highShare(≥6 费)`；
- 类型份额：随从 / 法术 / 武器 / 地标；
- 类别计数与每牌归一：直伤 `burn`、AOE `aoe`、单体解场 `removal`、回复/护甲 `healArmor`、
  嘲讽 `taunt`、召唤 `summon`、奥秘 `secret`、法术伤害、冲锋/突袭、武器攻击；
- 全库均值/标准差作为数据驱动阈值（不手写“多少算高”）。

**反制偏好**（`counterPreferences(profile, archetypeMix)`，各分量 ∈ [-1,1]）：

| 分量 | 触发依据（牌表数据偏离全库均值） | 策略含义 |
|---|---|---|
| `keepTaunt` / `keepHeal` | 对手直伤 per-card 偏高 | 倾向留嘲讽 / 回复 |
| `keepRemoval` / `preserveAoe` | 对手快攻份额高 / 铺场倾向 | 倾向留单体解 / AOE |
| `tradeFirst` | 对手快攻 或 对手 AOE 偏高 | 优先交换随从，不贪脸 |
| `avoidOvercommit` | 对手 AOE 偏高 | 避免场面铺得过开 |
| `goFace` | 对手控制倾向（高费份额高），对快攻为负 | 抢血压线 / 反之求稳 |
| `aroundSecret` | 对手带奥秘 | 出牌保守、防奥秘结算 |

> 偏好方向只由牌表统计量推出，不写死“某卡组强/弱”的先验标签。

### 3.2 信念策略层（`v73-belief-policy.js`）

- `beliefInfoFromState(state, side)`：汇总后验 Top-K、置信度、margin、熵、archetype 混合、
  后验加权混合画像、反制偏好。
- `computeBeliefFeatures(state, side)`：20 维条件特征向量（置信度 / Top-2 / margin / 熵归一 /
  archetype 4 维 / 混合画像 12 维），可拼接到模型状态特征作为策略条件输入。
- `shouldTriggerCounter(info, threshold)`：阈值判定（阈值 ≥1 为 baseline，永不触发）。
- `classifyAction`：识别出牌（嘲讽/回复/直伤/AOE/解场/随从）、攻击脸、攻击交换等动作类别。
- `beliefActionBias / selectCounterAction`：在基础 1-ply 打分上叠加画像偏置，选调整后最优动作。
- 奖励塑形（见 §5）。

### 3.3 条件特征向量（20 维）

`confidence, top2Prob, margin, entropyNorm, mixAggro, mixMidrange, mixControl, mixCombo,
cheapShare, highShare, typeMinion, typeSpell, typeWeapon, typeLocation,
pcBurn, pcAoe, pcRemoval, pcHeal, pcTaunt, pcSecret`。

## 4. 触发策略与反制动作

- **触发条件**：`confidence ≥ threshold`（0.80 / 0.85 / 0.90 消融；baseline 阈值 1.0 永不触发）。
- **触发后行为**：
  1. 枚举合法动作，对每个克隆局面取基础价值分（v6.5 部署权重 1-ply，口径同 v71-eval）；
  2. 按反制偏好叠加动作偏置：留嘲讽/回复/解场/AOE、优先交换、避免铺场、抢脸/防奥秘；
  3. 选调整后分数最高动作；未触发时完全走基础策略。
- **搜索先验接入点**：偏置可作为动作先验 `P(a)` 进入 PUCT（`v71-search.js` 口径）；本任务在
  1-ply 候选打分上实现，接口 `selectCounterAction` 可被搜索层直接复用。
- **两种偏好模式**：`preferenceMode='full'`（v1，含抢脸/交换/铺场/奥秘动作偏置）；
  `'retention'`（v2，仅留牌类偏好，关闭动作类偏置；消融见 §7.3）。

## 5. 奖励塑形定义与 RL 接入

### 5.1 配置（`BELIEF_REWARD_CONFIG`，参数可调）

| 项 | 默认 | 含义 |
|---|---|---|
| `terminal.win/loss/draw` | +1 / −1 / 0 | 主奖励仍是终局胜负 |
| `identifyCorrectWin` | +0.30 | 触发且识别正确并获胜：额外正奖励 |
| `identifyCorrect` | +0.05 | 触发且识别正确（未获胜）：小幅正奖励，鼓励校准识别 |
| `misidentify` | −0.15 | 触发但识别错误：惩罚 |
| `falseTrigger` | −0.06 | 触发但置信边际很薄（margin<0.1）：低置信误触发惩罚 |
| `calibration` | 0.10 | 校准项权重，Brier 平方误差 `(p−y)²` 惩罚 |
| `gamma` | 0.97 | 势能折扣（预留） |

### 5.2 接口（供 B1 训练管线）

- `makeBeliefSample(state, side, info, { threshold })`：采集决策点样本（特征 / 置信度 / 触发状态 /
  偏好），终局再回填 `correct / won / reward`。
- `beliefTerminalShaping({ triggered, correct, won, confidence, margin, draw }, cfg)`：
  返回 `{ total, terminal, shaping, breakdown }`。
- **并入 RL 的方式**：价值目标在终局 ±1 之上叠加 belief shaping；策略目标不变；20 维信念特征可
  拼接到状态特征。在线 RL 中 `correct` 需终局对照牌组回填；`beliefBrier / beliefLogLoss` 供校准损失。

### 5.3 离线验证（`training/v73/belief/train-validation.json`）

greedy 快速自对弈 200 局（400 条双方样本，阈值 0.85），终局回填 truth 后分段塑形奖励：

| 分段 | n | 平均 shaping | 平均总奖励 | 胜率 |
|---|---|---|---|---|
| 识别正确且获胜 | 177 | +0.1909 | +1.1909 | 1.000 |
| 识别正确但落败 | 168 | +0.0214 | −0.9786 | 0.000 |
| 触发但识别错误 | 8 | −0.2406 | +0.0094 | 0.625 |
| 未触发 | 171 | −0.0245 | −0.1122 | 0.456 |

方向符合设计：正确获胜给最高正奖励，误判给负惩罚，未触发仅有小幅校准项。误判样本 n 小
（触发阈值下识别错误本就稀少），数值需更大样本复核。

## 6. 消融实验设计

- **牌组池**：固定 12 套（11 职业各 1 套 env/pro 优先 + 1 套补充），清单见
  `training/v73/belief/pool.json`；双方均从该池抽取。
- **对手**：`score`（盘面评分 1-ply）、`mcts`（UCT 预算 8）、`greedy`（启发式贪心）。
- **条件**：baseline（阈值 1.0，不触发）、阈值 0.80 / 0.85 / 0.90。
- **配对与换边**：每对同 seed 两局，互换先后手/位置；按 pair 聚合做配对比较。
- **统计**：
  - 胜率 + Wilson 95% CI（平局计半分）；
  - 配对 bootstrap 10k 次重采样：treatment − baseline 均值差 95% CI；
  - 符号翻转（sign-flip）配对检验 p 值；
  - 分层胜率：触发且正确 / 触发且错误 / 未触发，各层 n 与 Wilson CI。
- **隐藏信息协议**：策略与特征只读公开观测 + 己方手牌；不读对手手牌/牌库/奥秘身份。
- **规则差异说明**：JS 引擎非 SoloStone 真实规则；结论限于本引擎口径，SoloStone/HsBench 复测
  由强度子任务接入。

## 7. 消融结果

> 主消融 `training/v73/belief/belief-ablation.json`：每条件每对手 1000 局（500 对，双向换边），
> 固定牌组池 12 套（见 `pool.json`）；CI 为 Wilson 95%，配对比较为 10k 次配对 bootstrap +
> 符号翻转 p 值。基线 = 阈值 1.0（信念反制永不触发），基础策略为 v6.5 部署权重 1-ply。

### 7.1 总体胜率与配对比较（v1 · 全量偏好偏置，biasWeight=0.15）

| 对手 | 阈值 | 基线胜率 | 触发胜率 | Δ | bootstrap 95% CI | signFlip p |
|---|---|---|---|---|---|---|
| score | 0.80 | 0.5115 [0.4805, 0.5424] | 0.5140 [0.4830, 0.5449] | +0.0025 | [−0.0145, 0.0190] | 0.7685 |
| score | 0.85 | 0.5115 | 0.5075 [0.4765, 0.5384] | −0.0040 | [−0.0200, 0.0120] | 0.6232 |
| score | 0.90 | 0.5115 | 0.5045 [0.4736, 0.5354] | −0.0070 | [−0.0230, 0.0090] | 0.3882 |
| mcts | 0.80 | 0.8290 [0.8044, 0.8511] | 0.8100 [0.7845, 0.8331] | −0.0190 | [−0.0370, −0.0015] | 0.0304 |
| mcts | 0.85 | 0.8290 | 0.8115 [0.7861, 0.8345] | −0.0175 | [−0.0350, −0.0005] | 0.0435 |
| mcts | 0.90 | 0.8290 | 0.8205 [0.7955, 0.8430] | −0.0085 | [−0.0250, 0.0080] | 0.3208 |
| greedy | 0.80 | 0.6410 [0.6108, 0.6701] | 0.6320 [0.6017, 0.6613] | −0.0090 | [−0.0280, 0.0090] | 0.3318 |
| greedy | 0.85 | 0.6410 | 0.6300 [0.5996, 0.6594] | −0.0110 | [−0.0300, 0.0070] | 0.2286 |
| greedy | 0.90 | 0.6410 | 0.6380 [0.6077, 0.6672] | −0.0030 | [−0.0200, 0.0140] | 0.7177 |

**结论（v1）**：全量偏好偏置在本引擎口径下**未取得显著正向收益**；score/greedy 各阈值差值
均在噪声区间内（CI 跨 0，p>0.2）；mcts 在 0.80/0.85 出现小幅但配对显著的负向（p≈0.03/0.04，
CI 上界仍贴近 0）。阈值越高触发越少，负向幅度越小，符合“偏置干扰随触发频率下降”的预期。

### 7.2 分层胜率（v1，触发且正确 / 触发且错误 / 未触发）

| 对手 | 阈值 | 触发·正确 n / 胜率 | 触发·错误 n / 胜率 | 未触发 n / 胜率 |
|---|---|---|---|---|
| score | 0.80 | 493 / 0.5355 | 51 / 0.4902 | 456 / 0.4934 |
| score | 0.85 | 446 / 0.5303 | 39 / 0.5128 | 515 / 0.4874 |
| score | 0.90 | 389 / 0.5141 | 30 / 0.6167 | 581 / 0.4923 |
| mcts | 0.80 | 703 / 0.7866 | 35 / 0.7429 | 262 / 0.8817 |
| mcts | 0.85 | 664 / 0.7854 | 30 / 0.7000 | 306 / 0.8791 |
| mcts | 0.90 | 616 / 0.7963 | 18 / 0.8333 | 366 / 0.8607 |
| greedy | 0.80 | 621 / 0.6393 | 39 / 0.6410 | 340 / 0.6176 |
| greedy | 0.85 | 590 / 0.6390 | 34 / 0.6765 | 376 / 0.6117 |
| greedy | 0.90 | 544 / 0.6360 | 24 / 0.6250 | 432 / 0.6412 |

注意分层存在**选择偏差**：触发与否取决于已出牌数量与对局时长，触发局通常是更长、更后期的
对局，不能把“触发局胜率低”直接归因为偏置有害。mcts 未触发局胜率偏高（0.86–0.88）部分反映
快速结束的优势局。

### 7.3 策略迭代 v2 · 仅保留留牌类偏好（retention 模式，n=300/对手，阈值 0.85）

v1 复盘：负向主要可能来自抢脸（goFace）、优先交换（tradeFirst）、避免铺场（avoidOvercommit）、
防奥秘（aroundSecret）这几类动作层面的硬偏置——它们在 1-ply 价值打分上与基础策略冲突。
v2 迭代：`preferenceMode='retention'`，只保留留牌类偏好（嘲讽/回复/解场/AOE 倾向），关闭上述
动作类偏置。结果见 `belief-ablation-v2.json`：

| 对手 | 基线胜率 | v2 触发胜率 | Δ | bootstrap 95% CI | signFlip p |
|---|---|---|---|---|---|
| score | 0.5117 [0.4553, 0.5677] | 0.5117 [0.4553, 0.5677] | 0.0000 | [−0.0200, 0.0200] | 1.000 |
| mcts | 0.8633 [0.8198, 0.8976] | 0.8900 [0.8495, 0.9206] | +0.0267 | [0.0033, 0.0500] | 0.0574 |
| greedy | 0.6500 [0.5944, 0.7018] | 0.6767 [0.6218, 0.7271] | +0.0267 | [−0.0033, 0.0567] | 0.1153 |

v2 分层：score 正确 130/0.5346、错误 15/0.3333、未触发 155/0.5097；mcts 正确 195/0.8718、
错误 8/1.000、未触发 97/0.9175；greedy 正确 169/0.7160、错误 13/0.6923、未触发 118/0.6186。

**迭代结论**：去掉动作类硬偏置后，mcts/greedy 由 v1 的小幅负向转为小幅正向；mcts 的 bootstrap
CI 下界 >0（p=0.0574，边际显著），greedy 方向为正但 CI 跨 0。受 n=300 与基线样本波动限制，
尚不能宣称显著提升；留牌类偏好是更安全的接入方向，动作类偏置不宜在 1-ply 打分上直接叠加。

### 7.4 识别准确率与校准

主消融 Top-1 识别准确率：score ≈ 0.845，mcts ≈ 0.916–0.918，greedy ≈ 0.868。
mcts 对局更长、已出牌更多，后验更集中，准确率最高。

离线校准探针（400 条 greedy 自对弈样本，`calibration.json`）：原始 ECE 0.0962；Platt 缩放
`p'=sigmoid(a·logit(p)+b)` 拟合 a=0.5382、b=0.9610，校准后 ECE 0.0321。

| 置信度区间 | n | 平均置信度 | 实际准确率 |
|---|---|---|---|
| 0.00–0.50 | 63 | 0.3090 | 0.6508 |
| 0.50–0.60 | 21 | 0.5464 | 0.8095 |
| 0.60–0.70 | 49 | 0.6426 | 0.7551 |
| 0.70–0.80 | 28 | 0.7419 | 0.7143 |
| 0.80–0.90 | 30 | 0.8599 | 0.9333 |
| 0.90–1.00 | 209 | 0.9805 | 0.9665 |

低置信区间偏保守（置信 0.31 对应准确率 0.65），高置信区间略偏自信；整体概率未校准，
在线部署前应随训练更新 Platt/温度参数。

## 8. 局限

- **牌组池规模**：固定 12 套（11 职业各 1 + 1 补充），每职业样本少；库内 441 套的泛化未充分检验。
- **引擎口径**：JS 引擎规则 ≠ SoloStone/HsBench 完整规则；斩杀/奥秘/随机结算可能有差异，结论限于
  本引擎口径，SoloStone/HsBench 复测由强度子任务接入。
- **后验校准**：默认参数未做过真实识别率校准；本任务离线 Platt 拟合仅作探针（ECE 0.096→0.032），
  在线部署需随训练更新参数。
- **策略偏置幅度**：`biasWeight=0.15` 为 1-ply 价值量纲下的默认值，未做网格调参；v1 全量偏好
  中动作类偏置（抢脸/交换/铺场/奥秘）在本引擎上净负向，v2 仅留牌类偏置为中性至边际正向。
  20 维条件特征尚未接入训练模型（B1 管线接入后可再评估其增量）。
- **样本量**：主消融 1000 局/对手/条件（达标）；v2 迭代臂 300 局/对手（边际显著结论需更大样本复核）。
- **分层选择偏差**：触发局与未触发局在对局时长/局面阶段上不可比，分层胜率不能直接归因于偏置。
- **起手留牌**：引擎无 mulligan 阶段，留牌偏好只体现在中盘动作选择，未覆盖起手换牌。

## 9. B1 集成接口速查

```js
import {
  beliefInfoFromState, computeBeliefFeatures, shouldTriggerCounter,
  selectCounterAction, makeBeliefSample, beliefTerminalShaping,
  BELIEF_REWARD_CONFIG, BELIEF_FEATURE_DIM,
} from './src/v5/v73-belief-policy.js';

// 决策点
const { features, info } = computeBeliefFeatures(state, side);
const trig = shouldTriggerCounter(info, 0.85);
if (trig.triggered) {
  const cands = acts.map((action) => ({ action, baseScore: baseValue(state, side, action) }));
  const { best } = selectCounterAction(state, side, cands, info, { biasWeight: 0.15 });
}
// 终局回填
const shaping = beliefTerminalShaping({ triggered, correct, won, confidence, margin, draw });
```

- 训练样本缓冲建议：价值样本 `(f ⊕ beliefFeatures, y = terminal + shaping)`；策略目标不变。
- 校准参数落盘：`training/v73/belief/calibration.json`（Platt a/b 与 ECE）。
