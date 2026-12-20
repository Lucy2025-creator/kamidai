# KAMIDAI 模型强度评测 · 方法学与局限（Strength Methods）

## 1. 评测口径

- **引擎**：SoloStone / HsSim / SabberStoneCore，经 HsBench 隐藏信息模式推进对局（`third_party/SoloStone/sim/HsBench`）。
- **牌池**：8 套原版职业牌组（mage, warrior, priest, mage-frost, warrior-control, priest-combo, paladin, paladin-control），与既有 v6.5 评测保持同一牌池。
- **对局结构**：模型版本 vs 内置 bot；同 seed 双向换边（`--pairs`），消除先后手偏差；观测只含己方手牌与双方公开场面，对手手牌/牌库仅张数，不枚举内容、不读取对手奥秘 cardId，不传 truth。
- **局数**：每版本 × 每对手 ≥ 1024 局（8 牌组 × 8 牌组 × 8 局 × 2 换边）。局数与胜负全部来自 HsBench 原始输出文件，不降采样、不伪造。
- **可复现 seed 偏移**（记录于报告 JSON `strength.seedStart`）：

  | 版本 | seed-start | 权重文件 | 维度 | 来源 |
  |---|---:|---|---:|---|
  | v6.4 | 10000 | training/v72/versions/v6.4.json | 16 | git:7cbcefc:src/v5/expert-weights.js |
  | v6.5（部署） | 0 | training/v71/eval 复用 | 20 | src/v5/expert-weights.js (deployed) |
  | v6.6 | 20000 | training/v72/versions/v6.6.json | 20 | training/rl-fixed/checkpoint-iter-11.json |
  | v7.0 | 30000 | training/v72/versions/v7.0.json | 20 | training/v70/rl-expanded/checkpoint-iter-15.json |
  | v7.1 | 40000 | training/v72/versions/v7.1.json | 20 | training/v71/train/candidate.json |

- **模型桥接**：C# HsBench 为父进程，长驻 Node 子进程 `scripts/v71-hsbench-model.mjs`；每步回传合法动作下标与决策明细。`--weights` 仅读取 `vModel {bias,w}`；**v7.1 的 `policyModel` MLP 不被本评测入口使用**，报告中的 v7.1 仅代表其 vModel 逻辑回归分量。

## 2. Bradley-Terry 强度模型

设节点 $i$ 的强度为 $p_i = e^{\beta_i}$，节点 $i$ 对节点 $j$ 的期望胜率为

$$
P(i \text{ 胜 } j) = \frac{p_i}{p_i + p_j} = \frac{1}{1 + e^{-(\beta_i - \beta_j)}}.
$$

每条记录为 $n_{ij}$ 局、得分 $s_{ij} = \text{胜} + 0.5 \times \text{平}$（胜=1、负=0、平=0.5）。对数似然

$$
\ell(\beta) = \sum_{i,j}\left[s_{ij}\log p_i + (n_{ij}-s_{ij})\log p_j\right].
$$

- **MLE**：用 MM（Bradley-Terry 乘子迭代）求解，收敛阈值 $10^{-10}$，最多 200 轮。
- **锚点**：`random` 节点 $\beta=0$，对应 **1000 Elo**；其余节点按

$$
\mathrm{Elo}_i = 1000 + \frac{400}{\ln 10}\,\beta_i
$$

换算。锚点选择只改变整体平移，不改变节点间相对差距。

## 3. 置信区间（Hessian / Wald）

对数强度的观测 Fisher 信息矩阵：对每条边 $(i,j)$，贡献权重

$$
w_{ij} = n_{ij}\,\frac{p_i p_j}{(p_i+p_j)^2},
$$

$$
H_{ii} = \sum_{j} w_{ij},\quad H_{ij} = -w_{ij}.
$$

去掉锚点行列后求逆，得 $\operatorname{Var}(\beta_i) = [H^{-1}]_{ii}$，标准误 $se(\beta_i)=\sqrt{\operatorname{Var}(\beta_i)}$。95% Wald 区间：

$$
\beta_i \pm 1.96\,se(\beta_i),
\qquad
\mathrm{Elo}_{i}^{\pm} = 1000 + \frac{400}{\ln 10}(\beta_i \pm 1.96\,se(\beta_i)).
$$

- 单对局胜率区间使用 **Wilson 95% 区间**（HsBench 原始输出同口径，脚本内复算用于自检）。
- 零对局节点不可识别，不参与拟合，Elo 标记为「暂无对局数据」。

## 4. 版本间显著性

- 对每个候选版本与部署版 v6.5，在**同一组 4 个内置 bot** 上合并对局，做两比例 $z$ 检验（双侧，$\alpha=0.05$）：

$$
z = \frac{\hat p_A - \hat p_B}{\sqrt{\hat p(1-\hat p)(1/n_A+1/n_B)}},\quad
\hat p = \frac{x_A+x_B}{n_A+n_B}.
$$

- 该检验仅作**显著性指示**：两侧面对的是同一组对手，对局结果相关，且没有版本 vs 版本的独立头对头对局；$p<0.05$ 不能直接等同于「版本 A 真实强于版本 B」。
- 报告同时给出每版本对 4 bot 的平均胜率及其 Wilson 区间、分项胜率与 CI。

## 5. 局限（必须随结论一并阅读）

1. **有限对局近似**：Elo/强度是有限对局下的 BT 估计，样本量不同导致 CI 宽度不同；不能把排行榜当成精确排名。
2. **共同对手偏差**：当前只有「版本 vs 内置 bot」的记录，缺少版本 vs 版本、bot vs bot 对局；版本间强弱由对同一组 bot 的表现间接推断。
3. **特征维度口径不一致**：v6.4 为 16 维旧权重，在当前 20 维特征下缺失权重按现有 `positionLogit` 行为**补 0**，并非原生 20 维口径；与 20 维版本的对比需谨慎。
4. **v7.1 MLP 未参与**：本报告 v7.1 仅代表 vModel 逻辑回归；policyModel MLP 的强度需另行接入评测。
5. **内置 bot ≠ 天梯玩家**：random/greedy/score/mcts 强度不等同真实玩家水平；牌组池为 8 套原版职业，外推到其他牌组/环境需另行评测。
6. **显著性检验相关**：两比例 $z$ 基于相同对手、对局相关，不替代独立头对头对局。

## 5.1 外部 AI 接入说明

- **HearthPilot**：离线权重可加载，HP 自对弈 100 局 0 错误；但缺少 KAMIDAI 状态编码与跨模拟器桥接，**未进行 KAMIDAI-vs-HP 对局评估**，因此不进入 Elo 榜与胜率矩阵，也不表述为“战胜”。详见 `docs/v72-hearthpilot.md`。
- 内置 bot（random/greedy/score/mcts）为 HsBench 自带策略，是本报告唯一的对照节点。

## 6. 复现方式

```powershell
# 1) 跑单组合（≥1024 局，双向换边，隐藏信息）
. .\.tmp\ss-env.ps1
$env:TEMP=$env:TMP='D:\DSH\Future\kamidai\.tmp\t'
node scripts\v72-strength-bench.mjs --version v6.6 --opponent random --games 8 --workers 2

# 2) 全矩阵（默认复用部署版 v6.5 已有结果）
node scripts\v72-strength-bench.mjs --all --games 8 --workers 2 --concurrency 2

# 3) 刷新报告 / JSON / 离线 HTML
node scripts\strength-report.mjs
```

- 拟合与汇总脚本：`scripts/v72-strength-model.mjs`（可被监控 API 与报告生成器复用）。
- 原始对局：`training/v72/strength/solo-<version>-<opponent>.json`；部署版复用 `training/v71/eval/hsbench-*.json`。
- 报告产物：`training/strength-report.json`、`training/strength-report.md`、`docs/strength-offline.html`。
