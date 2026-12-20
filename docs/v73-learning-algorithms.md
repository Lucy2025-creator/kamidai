# KAMIDAI v7.3 · 训练优化相关算法对照与消融方案（研究规划）

> 版本：v73-learning-algorithms（规划/调研阶段）
> 编写日期：2026-12-20（Asia/Shanghai）
> 措辞约定：本文所有改动均为**计划/待验证**；实现、训练局数与评测数字由后续实现任务负责，本文不声称任何改动已经落地、不产生战绩结论。离线模拟器与内置 bot 的胜率**不等同**天梯真人水平。
> 边界：不复制 AGPL/第三方源码与权重进发布产物；引用以可核验出处为准，未核验条目标注「待复核」。

---

## 0. 本文用途

系统整理与本项目训练优化相关的代表性方法（自对弈 MCTS、不完全信息搜索、CFR 方向、CCG 竞赛思路、联赛训练、表示学习），给出：(a) 论文核心做法与出处；(b) 在 KAMIDAI 当前代码/数据中的对应落点；(c) 可落地的小步改动与消融实验设计；(d) 适配性、风险与不适配点。

### 0.1 当前代码事实（供落点对照，以仓库实际文件为准）

| 模块 | 文件 | 现状摘要 |
| --- | --- | --- |
| 模型结构 | `src/v5/v71-model.js` | 状态侧 20 维公开特征（`STATE_DIM=20`）；动作侧 16 维手工特征（`ACTION_DIM=16`）；隐层 24；价值头 20→24→1（sigmoid，BCE 拟合终局 ±1）；策略头 36→24→动作 logits（softmax 拟合搜索 visit 分布）；兼容头 20 维逻辑回归 `{bias,w}` |
| 搜索 | `src/v5/v71-search.js` | PUCT 选边；默认 depth 2 / width 6 / budget 8 / worlds 1；叶子价值 = 0.5 模型 + 0.5 短 rollout；信念确定化 `determinizeFromBelief`；visit 分布作为策略监督目标 |
| RL 训练 | `scripts/v72-rl-train.mjs` | replay buffer 落盘可续跑；对手池默认 `self .35 / random .15 / greedy .20 / score .20 / mcts .10`；`searchRatio=0.04`；搜索配置 depth 2 / width 6 / worlds 2 / budget 6 / `puctC=1.25`；评测取前 32 套牌组 |
| 离线引擎 | `third_party/SoloStone/sim/HsSim/HiddenRunner.cs`、`HiddenObserver.cs`；HsBench `ModelBridge/ModelPolicy` | 公开观测掩码：对手手牌/牌库只见张数、奥秘只见数量；truth 物理分离，不进策略/训练；双向换边隐藏信息对局 |
| 部署权重 | `src/v5/expert-weights.js`（v6.5） | JS RL 候选未过独立评测门禁，归档于 `training/v72/rl/`；SoloStone 100M 训练进行中（进度以最新账本/报告为准） |

### 0.2 消融统一口径（所有实验遵循）

- **对局规模**：每个候选对每个对手 ≥1000 局，双向换边、隐藏信息协议；种子/牌组/先后手入档可复现。
- **统计检验**：版本间配对对局用 McNemar 检验（discordant 单元少则用精确二项检验）；效应差与 CI 用 paired bootstrap；跨版本强度用 Bradley–Terry 联合拟合（口径见 `docs/strength-methods.md`）。
- **成功标准**：对基线胜率 CI 下界不劣于基线（非劣检验），公开观测泄漏 0 处，0 NaN/异常；不做单值胜率宣传。
- **对照基线**：当前部署 v6.5 权重 + 现有搜索/对手池配置；消融一次只变一个主变量。

---

## 1. 出处核验表

| 编号 | 作者（年份） | 标题 | 可核验链接 | 核验状态 |
| --- | --- | --- | --- | --- |
| A1 | Silver et al. (2017) | Mastering the Game of Go without Human Knowledge | https://www.nature.com/articles/nature24270 | Nature 正式发表 |
| A2 | Silver et al. (2018) | Mastering Chess and Shogi by Self-Play with a General Reinforcement Learning Algorithm | https://arxiv.org/abs/1712.01815 | 已核对标题/作者/摘要 |
| B | Danihelka et al. (2022) | Policy Improvement by Planning with Gumbel（Gumbel MuZero / Gumbel AlphaZero） | ICLR 2022 Spotlight：https://iclr.cc/virtual/2022/spotlight/6419 ；ML Anthology：https://mlanthology.org/iclr/2022/danihelka2022iclr-policy/ | 已核对标题/会议；arXiv 编号未采用，避免误标 |
| C | Cowling, Powley, Whitehouse (2012) | Information Set Monte Carlo Tree Search | IEEE Trans. Computational Intelligence and AI in Games, 4(2):120–143（IEEE Xplore 检索） | 期刊卷页已核对；未附编造 DOI |
| D | Brown, Bakhtin, Lerer, Gong (2020) | Combining Deep Reinforcement Learning and Search for Imperfect-Information Games（ReBeL） | https://arxiv.org/abs/2007.13544 | 已核对标题/作者/摘要（ICML 2020） |
| E | Moravčík et al. (2017) | DeepStack: Expert-Level Artificial Intelligence in No-Limit Poker | https://arxiv.org/abs/1701.01724 | 已核对（Science 357(6356):251–256） |
| F | Brown, Lerer, Gross, Sandholm (2019) | Deep Counterfactual Regret Minimization | https://arxiv.org/abs/1811.00164 | 已核对（ICML 2019） |
| G | Steinberger, Lerer, Brown (2020) | DREAM（样本高效 CFR 方向；标题/编号待复核） | 待复核：本仓库检索未找到可核验 arXiv 条目，引用前需查原报告 | **未核验，结论不引用** |
| H1 | Kowalski, Miernik (2023) | Summarizing Strategy Card Game AI Competition | https://arxiv.org/abs/2305.11814 | 已核对（IEEE CoG 2023；LOCM 五年参赛方法汇总） |
| H2 | Perez, Nicol, Simon 等（RTS 谱系） | Rolling Horizon Evolution（RHEA），后被卡牌竞赛借鉴 | 经 H1 汇总转引；具体论文以 IEEE CIG/CoG 检索为准 | 谱系转引，未编造 arXiv |
| H3 | Hearthstone AI Competition 2020 结果页 | 竞赛公开排行（非本项目战绩） | https://hearthstoneai.github.io/ | 站点公开页 |
| H4 | peter1591/hearthstone-ai | 旧竞赛框架，无冻结模型 | 本地核查见 `docs/v71-hsbench-model-v2.md`、`third_party/external-ai/` | 仓库核查记录 |
| H5 | HearthPilot（AmazingAmbudance） | 神经网络策略/价值；dense128 + tokens + 历史事件 | `docs/v72-hearthpilot.md` §3；AGPL 边界见该文 | 本仓库核查 |
| I1 | Vinyals et al. (2019) | Grandmaster level in StarCraft II using multi-agent reinforcement learning（AlphaStar） | https://www.nature.com/articles/s41586-019-1724-z | Nature 正式发表（575:350–354） |
| I2 | Lanctot et al. (2017) | A Unified Game-Theoretic Approach to Multiagent Reinforcement Learning（PSRO） | https://arxiv.org/abs/1711.00832 | 已核对（NeurIPS 2017） |
| I3 | Double Oracle | best-response 策略集双向扩展框架；PSRO 论文将其概括为 iterated best-response 特例 | 见 I2 论文相关章节 | 框架概念，不附编造出处 |

---

## 2. 方法逐项对照

### 2.A AlphaZero：自对弈 MCTS + 策略/价值网络

**(a) 核心做法与出处**
- 从随机对弈开始，MCTS 搜索产生改进策略；策略网络预测动作先验，价值网络评估局面；PUCT 在搜索中平衡探索与利用。
- 根节点注入 Dirichlet 噪声增加探索；访问计数按温度退火；策略监督目标取搜索 visit 分布，价值目标取自对弈终局 ±1。
- 出处：A1（Nature 2017）、A2（arXiv:1712.01815）。

**(b) KAMIDAI 落点**
- 搜索骨架：`src/v5/v71-search.js`（PUCT、visit 分布、叶子价值）。
- 网络头：`src/v5/v71-model.js`（价值头 BCE、策略头拟合 visit 分布）。
- 训练闭环：`scripts/v72-rl-train.mjs`（buffer、`pi` 目标、对手池）；离线对局由 SoloStone `HiddenRunner.cs` 产出。
- 现状差距：PUCT 已有；根节点 Dirichlet 噪声、温度退火未见实现；搜索预算偏小（depth 2 / width 6 / budget 8）；价值头为终局 ±1 BCE。

**(c) 小步改动与消融**
- **A1 根节点 Dirichlet 探索噪声**：在根动作先验上注入 Dirichlet(α) 噪声，采样比例可调；消融：噪声开/关。每对手 ≥1000 局双向换边，paired bootstrap；成功标准：对 score/greedy 胜率不下降，后期决策方差不升高。
- **A2 visit 目标温度退火**：策略目标由搜索 visit 计数按温度 τ 退火（高温开局鼓励探索、低温残局收敛）；对照当前直接 softmax(pi)。同对手 ≥1000 局，McNemar；成功标准：CI 下界不劣于基线。
- **A3 价值目标消融**：比较纯终局 ±1 与加入阶段回报/特征正则的价值损失；记录价值 logloss、预测校准与胜率；先离线监督预测，再接 RL。

**(d) 适配与风险**
- 适配：动作枚举、自对弈数据管线已具备；PUCT 与 visit 目标可直接借鉴。
- 风险：AlphaZero 假设完美信息；炉石有隐藏手牌/牌库/随机牌序，搜索必须在信念确定化上做（见 2.C），否则估计偏差被放大。自对弈容易过拟合到固定对手池；需要多样化对手与 holdout 验证。

---

### 2.B Gumbel MuZero：少仿真下的策略改进

**(a) 核心做法与出处**
- Gumbel 测试 + 独立采样/非交互 regret：在仿真次数有限时，用 Gumbel 值与 regret 排序区分动作，避免 visit 稀疏导致的策略偏差；策略改进目标来自 Gumbel 规划结果。
- 出处：B（Danihelka et al., ICLR 2022，《Policy Improvement by Planning with Gumbel》）。MuZero 另含可学习世界模型，本项目暂不涉及。

**(b) KAMIDAI 落点**
- 候选选择与 visit 分布：`src/v5/v71-search.js`；策略头：`src/v5/v71-model.js`。
- 现状：宽度 6、budget 8，visit 稀疏；动作选择仍为 PUCT + 先验价值。

**(c) 小步改动与消融**
- **B1 Gumbel 动作选择原型**：在离线评测链路实现 Gumbel 选择变体（top-k 独立采样 + regret 排序），对照现有 PUCT；≥1000 局/对手配对；记录决策耗时、胜率、动作分布熵。
- **B2 仿真预算对照**：Gumbel 选择在 budget=4/6/8 下的表现曲线；判断少预算场景是否比 PUCT 更稳。
- 成功标准：决策耗时可接受、对基线不劣；再决定是否替换搜索选择器。

**(d) 适配与风险**
- 适配：Gumbel 的**选择/ regret 思想**可脱离世界模型单独借鉴；MuZero 的可学习模型部分暂缓。
- 风险：隐藏信息下 Gumbel 估计依赖信念采样；实现复杂度高；若直接照搬 MuZero 全套，本地 JS 推理与训练成本可能不可承受。

---

### 2.C IS-MCTS：信息集上的蒙特卡洛树搜索

**(a) 核心做法与出处**
- 不完全信息博弈中，在信息集（belief state）层面组织 MCTS：用信念采样/确定化生成多世界线，信息集节点聚合访问与回传；rollout 在确定化世界线内执行，价值按信息集层级汇总。
- 出处：C（Cowling, Powley, Whitehouse, 2012, IEEE TCIAIG）。

**(b) KAMIDAI 落点**
- 信念后验：`src/v5/belief.js`；多世界确定化：`src/v5/v71-search.js` 的 `determinizeFromBelief`；公开观测：SoloStone `HiddenObserver.cs`。
- 现状：worlds=1–2 采样，未做信息集层级聚合；backprop 在单世界线内完成。

**(c) 小步改动与消融**
- **C1 多世界确定化消融**：worlds=1/2/4 对照（已有 worlds 开关雏形）；≥1000 局/对手配对；记录信念后验准确率、胜率与耗时。
- **C2 信息集节点聚合原型**：同一信息集内多次访问累加访问计数与价值，对照单世界线 backprop；评估样本效率与计算成本。
- 成功标准：信念指标不恶化、胜率 CI 下界不劣于基线；耗时增长在可接受范围。

**(d) 适配与风险**
- 适配：卡牌游戏天然是信息集博弈；信念确定化是必要环节。
- 风险：信息集规模巨大，全量信息集树计算昂贵；信念错误会导致搜索方向性偏差；不适合直接照搬扑克/桌游的全量 IS-MCTS 实现。

---

### 2.D ReBeL：不完全信息下 RL + 搜索的自对弈闭环

**(a) 核心做法与出处**
- 自对弈强化学习与搜索在训练/测试时结合；在两玩家零和博弈中可收敛到 Nash 近似；骨干结构类似 AlphaZero，搜索在信念/反事实价值上进行。
- 出处：D（Brown et al., ICML 2020，arXiv:2007.13544）。

**(b) KAMIDAI 落点**
- 整体闭环：`scripts/v72-rl-train.mjs` + SoloStone `HiddenRunner.cs` + HsBench `ModelPolicy`；策略/价值头：`v71-model.js`；搜索：`v71-search.js`。
- 现状：自对弈与规则 bot 对手池已有；搜索与 RL 耦合较弱；未做 Nash 可利用性度量；对手池缺少历史版本与可利用者角色。

**(c) 小步改动与消融**
- **D1 对手池分层**：把对手分为 self / 规则 bot / 历史版本 / 定向可利用版本；消融不同对手池构成对泛化的影响；≥1000 局/对手。
- **D2 搜索-策略闭环**：搜索 visit 回传策略头，价值头用自对弈终局；对照当前弱耦合配置；记录策略分布与胜率。
- **D3 可利用性指标**：在受控对手上估计被 exploit 程度，作为联赛训练的辅助信号。

**(d) 适配与风险**
- 适配：零和双人对局结构与 ReBeL 设定接近；搜索+自对弈方向一致。
- 风险：理论保证依赖两玩家零和条件；炉石的随机性、牌池不对称与版本平衡不在该保证范围内；闭环训练需要持续算力与对局留存。

---

### 2.E DeepStack：递归推理、子博弈分解与直觉网络

**(a) 核心做法与出处**
- 递归推理处理信息不对称，分解到相关子博弈求解，直觉网络由自对弈学习；在无限注德州扑克达到专家水平。
- 出处：E（Moravčík et al., Science 2017，arXiv:1701.01724）。

**(b) KAMIDAI 落点**
- 后验推断：`src/v5/belief.js`；两级策略：`src/v5/strategic.js`；短搜索：`src/v5/v71-search.js`。

**(c) 小步改动与消融**
- **E1 残局/斩杀线深搜**：在低手牌、可斩杀、关键场面附近临时提高搜索深度；对照固定深度；≥1000 局/对手，记录斩杀命中率、失误率与耗时。
- **E2 子博弈聚焦原型**：把计算集中到当前相关场面（目标随从/英雄/武器），对照全局面枚举；评估搜索增益。

**(d) 适配与风险**
- 适配：关键局加算深度的思路可落地。
- 风险：DeepStack 依赖大规模离线反事实求解与扑克抽象；本项目算力受限；子博弈求解在隐藏信息下需先做信念修正，直接移植不现实。

---

### 2.F Deep CFR：深度网络近似反事实后悔最小化

**(a) 核心做法与出处**
- 用深度网络近似 CFR 的行为策略与后悔值，省去人工博弈抽象；在大型扑克游戏中取得强表现。
- 出处：F（Brown et al., ICML 2019，arXiv:1811.00164）。

**(b) KAMIDAI 落点**
- 当前无 regret 网络；`v71-model.js` 策略头可作为行为策略落点；`belief.js` 提供信息集后验。

**(c) 小步改动与消融**
- **F1 可行性调研先行**：统计信息集规模、动作空间、分支深度；评估 CFR 遍历成本。
- **F2 小牌组原型（远期）**：若可行，先在少量简单职业/牌组上做 regret 监督原型，再与当前 RL 策略对照；消融 regret 网络有无。
- 成功标准：原型在小样本上可复现、指标不劣；不达标则暂缓。

**(d) 适配与风险**
- 适配：理论上不完全信息博弈可借 CFR 求均衡。
- 风险：炉石信息集与分支极多，CFR 遍历成本高；实现周期长；在本项目算力与 JS 本地推理约束下优先级低。

---

### 2.G DREAM：样本高效 CFR 方向（出处待复核）

**(a) 核心做法与出处**
- 样本高效的深度 regret/优势学习方向，目标是在不完全信息游戏中用更少样本更新策略。**注意**：本仓库检索未找到可核验 arXiv 条目，论文标题、作者归属与编号需在引用前复核（见出处表 G）；在复核完成前，不引用其任何结论或数字。

**(b) KAMIDAI 落点**
- 同 2.F：策略头/后悔估计方向；当前无对应实现。

**(c) 小步改动与消融**
- 先做文献复核与可行性评估；在 CFR 基线（2.F）落地之前，不安排 DREAM 实现。

**(d) 适配与风险**
- 风险：出处未核验前不得写入结论；实现依赖 CFR 训练框架；样本效率宣称需独立复现。

---

### 2.H 卡牌/CCG 竞赛方法：RHEA、动态前瞻与混合策略

**(a) 核心做法与出处**
- **RHEA（Rolling Horizon Evolution）**：在滚动时域内演化/选择动作序列，启发式评估后逐帧重算；起源于 RTS 游戏（Perez, Nicol, Simon 等谱系），后被卡牌竞赛参赛者借鉴（转引见 H1）。
- **LOCM 五年竞赛汇总**：Kowalski & Miernik 2023（H1, arXiv:2305.11814）列出参赛者在规则、搜索、轻量网络上的混合方案。
- **Hearthstone AI Competition 2020**（H3 公开结果页）：竞赛公开排行，**不是本项目战绩**；旧框架 peter1591/hearthstone-ai 无冻结模型（H4，仓库核查记录）。
- **HearthPilot**（H5）：神经网络策略/价值；输入 dense 128 维 + tokens（卡 ID、zone、slot、attrs、CompIds/CompRoles）+ 历史事件；跨模拟器桥接尚未完成（见 `docs/v72-hearthpilot.md`）。

**(b) KAMIDAI 落点**
- 规则 bot：`src/v5/v70-bots.js`；短前瞻：`src/v5/v71-search.js`；启发式：`src/v5/expert.js`；合法动作枚举：`src/v5/engine.js`。

**(c) 小步改动与消融**
- **H1 自适应前瞻预算**：按局面（斩杀线、场面交换、费用曲线）动态调整 depth/width，对照固定预算；≥1000 局/对手；记录胜率、平均决策耗时、超时率。
- **H2 动作序列 rollout**：短 horizon 动作序列演化/选择，对照单步贪心；评估序列规划增益与成本。
- **H3 混合策略对照**：规则启发式、短搜索、模型价值三者加权（当前 0.65·model + 0.35·board 口径），消融权重与候选裁剪宽度。

**(d) 适配与风险**
- 适配：竞赛方法面向本地离线对局，合规边界内可用；启发式+搜索+轻量网络混合与本项目现状接近。
- 风险：演化计算耗时且需固定种子保证可复现；竞赛成绩依赖特定环境与牌池，不能外推为天梯水平；外部 AGPL 权重/代码不进发布产物。

---

### 2.I 联赛训练：AlphaStar 联盟、PSRO 与 Double Oracle

**(a) 核心做法与出处**
- **AlphaStar（I1, Nature 2019）**：PFSP 主联赛 + main exploiter + league exploiter；联盟内按对局历史采样对手，保留多样化历史版本，防止策略过拟合。
- **PSRO（I2, NeurIPS 2017）**：维护策略集，对池内混合策略求最优响应，再用经验博弈论分析算元策略；统一概括 InRL、iterated best-response、Double Oracle、fictitious play。
- **Double Oracle（I3）**：best-response 策略集双向扩展框架；PSRO 论文中作为 iterated best-response 特例。

**(b) KAMIDAI 落点**
- 对手池：`scripts/v72-rl-train.mjs`（self/random/greedy/score/mcts）；候选归档：`training/v72/rl/`；权重版本快照：`src/v5/expert-weights.js` 及 `training/v72/versions/`。
- 现状：对手池以规则 bot 为主；无历史版本角色、无可利用者角色、无元策略选择。

**(c) 小步改动与消融**
- **I1 历史版本对手池**：把已归档权重版本（v6.4/v6.5/v7.x 快照）纳入对手轮换；消融：纯规则 bot vs 历史版本混合；≥1000 局/对手，配对检验。
- **I2 Exploiter 角色原型**：对当前主力策略定向训练可利用版本，用于压力测试；记录被 exploited 程度与应对胜率。
- **I3 PSRO 元策略原型**：对策略池胜率做经验博弈论分析，选 meta 对手；小样本验证元策略选择是否比均匀采样更能暴露弱点。

**(d) 适配与风险**
- 适配：策略集留存与轮换在本项目已有雏形；exploiter/元策略可逐步加入。
- 风险：联赛/PSRO 需要多策略并存与持续对局，策略池膨胀会抬高评估成本；本项目算力受限，不宜一步到位；版本快照必须可复现、口径一致。

---

### 2.J 表示学习：卡牌嵌入、集合编码与指针式动作打分

**(a) 核心做法与出处**
- 用可学习嵌入表示卡牌（ID 或文本/关键词）；场面/手牌作为集合，用 DeepSets/attention 池化编码；动作通过指针式打分（状态嵌入 × 动作嵌入内积）选择，替代手工动作特征。
- 参照方向：HearthPilot 的 token/事件编码（H5）；策略-价值网络的输入表示惯例（A2/B）。

**(b) KAMIDAI 落点**
- 输入侧：`src/v5/v71-model.js`（20 维状态特征、16 维动作特征）；卡数据：`src/v5/hs-full-data.js`；后验：`src/v5/belief.js`；推理：`src/v5/v71-search.js`。

**(c) 小步改动与消融**
- **J1 卡牌嵌入 + 集合池化**：卡 ID 映射低维向量，场面/手牌池化编码；消融：手工 20 维 vs 嵌入池化；先离线监督预测（卡组归属、局面价值），再接 RL；≥1000 局/对手验证。
- **J2 指针动作打分**：动作嵌入与状态嵌入内积打分，替代 16 维手工动作特征；消融对照动作召回与胜率。
- **J3 文本/关键词嵌入**：卡描述与关键词向量化，辅助威胁估计；消融威胁预测准确率与下回合威胁判断。
- 成功标准：离线监督指标提升、对局胜率 CI 下界不劣于基线；嵌入规模适配本地 JS 推理。

**(d) 适配与风险**
- 适配：小模型嵌入可在本地推理；卡牌 ID/文本库已具备。
- 风险：离线样本集中于 8 套固定 Solo 模板，嵌入易过拟合；泛化必须在 holdout 牌组上验证；嵌入维度/隐层过大将拖慢本地决策。

---

## 3. 落地优先级（建议，待实现任务确认）

| 优先级 | 事项 | 对应编号 | 理由 |
| --- | --- | --- | --- |
| P0 | 根节点探索噪声、visit 目标退火；多世界确定化消融；历史版本对手池；自适应前瞻预算 | A1/A2、C1、I1、H1 | 改动小、可在现有搜索/训练闭环内验证，直接影响探索与泛化 |
| P1 | Gumbel 选择原型；搜索-RL 闭环与 exploiter；卡牌嵌入与指针打分 | B1/B2、D1/D2、J1/J2 | 需要额外实现与离线监督数据，收益待消融确认 |
| P2 | 子博弈深搜；CFR/Deep CFR 方向可行性调研；PSRO 元策略 | E1/E2、F1/F2、I2/I3 | 成本高、适配不确定，先做调研与原型，不阻塞 P0/P1 |

### 3.1 实验记录最小字段

每批消融记录：候选版本、基线版本、对手池构成、牌组池、种子区间、先后手、局数、胜/负/平、Wilson CI、配对检验 p 值、bootstrap 差 CI、决策耗时中位/p95、泄漏检查结果、异常计数、结论（非劣/劣化/待补样本）。

### 3.2 明确不做的事

- 不把离线 bot 胜率包装成天梯/真人水平证据。
- 不复制 AGPL/第三方权重或源码进 Web/Android Release。
- 不在出处未核验前引用 DREAM 等结论性数字。
- 不为追求局数而跳过独立评测门禁；候选未过门禁不替换部署权重。

---

## 4. 未决引用与复核清单

| 项 | 状态 | 复核动作 |
| --- | --- | --- |
| G DREAM 论文标题/作者/编号 | 未核验 | 查原报告/作者主页，确认后再写入；当前不引用其结论 |
| B Gumbel MuZero arXiv 编号 | 未采用 | 以 ICLR 2022 论文页为准；如需 arXiv 引用，检索确认后补编号 |
| C IS-MCTS 卷页/DOI | 卷页已核对 | 引用时补 IEEE Xplore 链接，不填编造 DOI |
| H2 RHEA 具体论文 | 谱系转引 | 按 Perez/Nicol/Simon 在 IEEE CIG/CoG 的检索结果补全出处 |
| H3/H4 外部项目状态 | 以本地核查为准 | 接入前重新核查仓库、许可证与冻结模型可用性 |
