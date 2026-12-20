# KAMIDAI v7.3 · 强搜索（B4）方法、消融与门槛报告

> 子任务 B4：针对 greedy / random / mcts 每对手 ≥2,000 局、双向换边、隐藏信息、大牌组池（≥32 套 DECK_DB），
> 实测胜率 ≥99% 且 95%CI 下界 ≥99%。本文如实记录实测数字、CI、耗时、消融与未达标差距。
> **门槛结论：`gatePassed = false`**（三项均未达 99%，样本量亦未达 2,000 局足额）。

## 1. 交付物与接口

| 类型 | 路径 | 说明 |
| --- | --- | --- |
| 强搜索模块 | `src/v5/v73-search-strong.js` | 导出 `chooseStrongAction(state, side, opts)`、`strongSearch(state, side, opts)`、`loadDeployedModel()`、`STRONG_PRESETS` |
| 评测脚本 | `scripts/v73-search-eval.mjs` | 可复现门槛评测；支持 `--ours v65|strong|deep|belief|rollout`、`--games`、`--opponents`、`--workers`、`--out` |
| 牌组抽样 | `scripts/v73-search-sample.mjs` | 从 DECK_DB 分层抽样、确定性 seed，落盘 `decks.json` |
| 汇总脚本 | `scripts/v73-search-finalize.mjs` | 读取基线/强搜索/消融结果，生成 `final-summary.json` |
| 结果 | `training/v73/search/results/baseline-v65.json`、`final-strong.json` | 逐对手 n/W/L/D、Wilson、paired bootstrap、耗时、分职业 |
| 消融 | `training/v73/search/ablation/ablation-random.json` | 组件方向性消融 |
| 汇总 | `training/v73/search/final-summary.json` | 本报告机读版（含门槛判定、原因、局限、后续） |

### 对外 API（可被 JS eval / 游戏端接入）

```js
import { chooseStrongAction, strongSearch, STRONG_PRESETS } from './v5/v73-search-strong.js';

// 直接取动作（{ type:'end' } 兜底）
const action = chooseStrongAction(state, 'player', { ...STRONG_PRESETS.strong });

// 完整明细：best / candidates(动作·先验·叶子价值·混合分) / value / nodes / elapsedMs / cfg
const r = strongSearch(state, 'player', STRONG_PRESETS.strong);
```

依赖（全部只读引用，未修改）：`engine.js`、`expert.js`、`belief.js`、`v71-model.js`、`v70-bots.js`、`expert-weights.js`（v6.5 部署权重）。

## 2. 评测协议

- **隐藏信息**：策略/特征只读公开观测 + 己方手牌；不读取对手手牌/牌库/英雄牌/奥秘 cardId/真相。多世界确定化只在克隆世界线内采样替换隐藏区域。
- **双向换边**：每对牌组打两局，我方先后手各一次；同 seed 配对，消除先手偏差。
- **牌组池**：33 套（11 职业各 3 套），由 `v73-search-sample.mjs` 以 seed `20261220` 从 DECK_DB 分层抽样，可复现。
- **对手**：`random`（均匀随机）、`greedy`（quickPolicyAction 启发式）、`mcts`（UCT + 信念 rollout，预算 8 playout）、`score`（1-ply 公开场面评分，附带对照）。
- **统计**：胜率（平局记 0.5 胜）、Wilson 95%CI（以局为单位）、按 pair 簇 paired bootstrap 95%CI（B=1000）、失败/超时数、局均决策耗时、分职业拆分。
- **样本说明**：受强搜索决策成本与价值头精度限制，本轮每对手实跑 **300 局（150 对）**，未达 2,000 局足额；下表 n 为真实局数，未做扩充或伪造。

## 3. 门槛实测结果（300 局/对手，4 workers，seed 7307301）

### 3.1 v6.5 部署基线（1-ply 模型价值，≤4 候选）

| 对手 | n | W | L | D | 胜率 | Wilson 95%CI | bootstrap 95%CI | ms/决策 | 局/秒 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| random | 300 | 296 | 4 | 0 | 0.9867 | [0.9662, 0.9948] | [0.9733, 0.9967] | 0.016 | 45.2 |
| greedy | 300 | 190 | 110 | 0 | 0.6333 | [0.5774, 0.6859] | [0.5967, 0.6700] | 0.009 | 38.5 |
| mcts | 300 | 244 | 56 | 0 | 0.8133 | [0.7654, 0.8534] | [0.7700, 0.8500] | 0.171 | 4.4 |
| score（附带） | 300 | 152 | 147 | 1 | 0.5083 | [0.4520, 0.5644] | [0.4633, 0.5517] | 0.025 | 20.5 |

### 3.2 最佳强搜索候选（`STRONG_PRESETS.strong`：模型+场面混合 β=0.6，2-ply 对手回应，宽 6，不开 rollout，斩杀搜索开启）

| 对手 | n | W | L | D | 胜率 | Wilson 95%CI | bootstrap 95%CI | ms/决策 | 局/秒 | 门槛 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| random | 300 | 176 | 122 | 2 | 0.5900 | [0.5335, 0.6442] | [0.5333, 0.6483] | 0.230 | 4.3 | **FAIL** |
| greedy | 300 | 84 | 215 | 1 | 0.2817 | [0.2338, 0.3351] | [0.2350, 0.3250] | 0.208 | 5.7 | **FAIL** |
| mcts | 300 | 140 | 159 | 1 | 0.4683 | [0.4126, 0.5248] | [0.4200, 0.5167] | 0.436 | 2.3 | **FAIL** |
| score（附带） | 300 | 68 | 226 | 6 | 0.2367 | [0.1921, 0.2879] | [0.1983, 0.2767] | 0.255 | 5.0 | FAIL |

### 3.3 基线 → 强搜索差值（胜率百分点）

| 对手 | 基线 | 强搜索 | Δ |
| --- | --- | --- | --- |
| random | 0.9867 | 0.5900 | −39.7 |
| greedy | 0.6333 | 0.2817 | −35.2 |
| mcts | 0.8133 | 0.4683 | −34.5 |
| score | 0.5083 | 0.2367 | −27.2 |

**结论：强搜索相对 v6.5 基线不升反降，三项硬门槛均未通过；距 99% 胜率与 99% CI 下界差距显著。**

## 4. 消融（vs random，80 局/项，40 对，单进程小样本，方向性判断）

| 配置 | 说明 | W | L | 胜率 | ms/决策 |
| --- | --- | --- | --- | --- | --- |
| v65 | 1-ply 模型价值，≤4 候选，无前瞻/无 rollout | 76 | 4 | 0.9500 | 0.00 |
| strong | 模型+场面混合 β=0.6，2-ply 对手回应，宽 6 | 58 | 22 | 0.7250 | 17.82 |
| d1blend | 1-ply 模型+场面混合 β=0.6，不开对手回应 | 53 | 27 | 0.6625 | 9.37 |
| d2vmodel | 2-ply 对手回应，纯模型价值 β=1.0 | 52 | 28 | 0.6500 | 10.70 |

附带对照（生产策略 `expert.strongChooseAction`，120 局小样本）：random 118W/2L = 98.33%；greedy 84W/36L = 70.0%；mcts/score 因耗时中断未取满。

**消融发现**

1. 在部署 v6.5 20 维 LR 价值头上，加宽候选、2-ply 对手回应、模型/场面混合都相对 v65 1-ply 基线明显掉分（95.0% → 65.0%~72.5%）且更慢。
2. 推测主因：价值头盘面/交换/节奏估计噪声较大，更多候选与更深前瞻会放大估计误差（赢家诅咒）；2-ply 对手最佳回应系统性压低我方叶子估值，导致偏被动、不敢换牌/打脸。
3. 随机 rollout（quickPolicyAction 双方推演）在早期调试中方向为负面；正式消融未将其作为正贡献配置。
4. 斩杀线搜索（`findLethalLine`）为纯增量能力并保留在所有配置中；受小样本限制未能单独隔离其贡献。

## 5. 方法细节（模块内部）

- **斩杀优先**：有界 DFS 本回合确定斩杀线（maxDepth 4 / branch 10 / maxNodes 180）；命中即执行首步。
- **候选生成**：枚举合法动作；启发式 `quickPolicyAction` 主候选强制纳入；其余按 `cheapActionScore` 先验排序取 top-width；结束回合作为基线候选。
- **叶子价值**：`vLeaf = β·vModel + (1−β)·vBoard`；`vModel` 为部署 LR 静态胜率（可选 MLP 价值头），`vBoard` 为公开场面 `boardScore` 经 tanh 压缩到 0~1。可选短 rollout（默认关闭）。
- **多世界确定化**：`worlds` 条独立信念世界线评估并平均；隐藏区域只在克隆世界线内采样（`determinizeHidden`，可选 `determinizeFromBelief`）。
- **2-ply 对手回应**：深度=2 时，先按公开启发式取对手最佳回应，再评叶子。
- **预算控制**：节点上限 `maxNodes` 与时间上限 `budgetMs` 双重截断；评估异常记入 `errors` 并跳过，绝不偷看真实隐藏信息。

预设（`STRONG_PRESETS`）：`v65`（基线对照）、`strong`（默认）、`deep`（更宽/更多世界线）、`belief`（信念后验确定化）、`rollout`（开启短 rollout，消融对照）。

## 6. 未达标原因

1. **价值头能力不足**：仅 20 维逻辑回归，场面交换、节奏、斩杀线附近的估计噪声大，不足以支撑宽候选/深前瞻的 argmax。
2. **引擎差异**：JS 引擎为简化规则实现，非 SoloStone 完整规则；bot 强度与真实天梯不可直接类比。
3. **缺少新训练模型**：`expert-weights.js` 只读，其他子智能体的价值/策略网络产物不在本任务范围；无对手建模与后验信念加权采样。
4. **预算与时间**：强搜索 0.21–0.44 ms/决策；mcts 对手预算 8 playout；在 SoloStone 后台占用 CPU 的情况下，2,000 局/对手足额评测时间不足。

## 7. 局限

- 样本量 300 局/对手，低于 2,000 局门槛；CI 较宽，结论为方向性判断。
- 所有数字来自自研 JS 引擎 harness，与 SoloStone/HsBench 真实规则环境存在引擎差异，不能外推为真实对战胜率。
- 消融为单进程小样本（80 局/项）；生产策略 expert 的 mcts/score 对照未取满。
- 未接入网络/职业对局数据，未实现后验分布加权多世界采样。

## 8. 后续方向

1. 先在隐藏信息协议下训练充分的价值/策略网络（降低盘面估值噪声），再叠加宽候选/深前瞻/多世界搜索；当前 LR 价值头不适合直接做深搜索 argmax。
2. 对手建模：按对手职业 + 已打牌推断牌组后验，加权采样隐藏区域，替代均匀信念先验。
3. 在 SoloStone/HsBench 完整规则环境内复核门槛；JS 引擎结果仅作开发期方向参考。
4. 价值头改进后再跑足额评测（≥2,000 局/对手）；本脚本与配置可直接复现。

## 9. 复现命令

```powershell
# 牌组池（已落盘，可重复生成）
node scripts/v73-search-sample.mjs --seed 20261220 --per-class 3

# v6.5 基线（300 局/对手）
node scripts/v73-search-eval.mjs --ours v65 --games 300 --workers 4 --opponents random,greedy,mcts,score --out baseline-v65

# 强搜索候选（300 局/对手）
node scripts/v73-search-eval.mjs --ours strong --games 300 --workers 4 --opponents random,greedy,mcts,score --out final-strong

# 汇总生成 final-summary.json
node scripts/v73-search-finalize.mjs
```

## 10. 改动清单（边界合规）

- 新增：`src/v5/v73-search-strong.js`、`scripts/v73-search-eval.mjs`、`scripts/v73-search-sample.mjs`、`scripts/v73-search-finalize.mjs`、`training/v73/search/**`、`docs/v73-strong-search.md`。
- **未修改**：`src/v5/expert-weights.js`、`src/v5/expert.js`、`src/v5/engine.js`、`src/v5/v70-bots.js`、`src/v5/v71-model.js`、`src/v5/belief.js` 等共享源码；未改动其他子智能体目录（`training/v73/{strength,deckpool,train,hearthpilot,opensource,solo,belief}`）。
- 未停止/重启/覆盖 SoloStone 后台进程（pid 37588 全程保留）；未执行 git commit/push。
