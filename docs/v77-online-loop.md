# KAMIDAI v7.7/v7.8 · 在线策略闭环：同构 pointer 头回灌 + 弱项过采样 + warm start/replay BC/KL 上限

> 范围：`training/v77/loop/`、`training/v77/train/`、`training/v77/ablation/`、`scripts/v77-auto-loop.mjs`、`scripts/v77-gen-traj.mjs`、`scripts/v77-policy-bridge.mjs`、`scripts/v77-iso-test.mjs`。
> 未改动 `training/v75/scaling/`、`training/v75/eval/`、`training/v75/net/`、`training/v75/reanalysis-gpu/`、`assistant-desktop/`、`src/`、`README.md` 与版本号；未执行 git push；未改写 `src/v5/expert-weights.js`。

## 1. 现场与约束

- 后台 **14M v3 GPU 训练**（pid `training/v75/scaling/train-14m-full.pid`）与 **fast pipeline**（`.tmp/v74-fast/pipeline.pid`）全程未停止/重启；本闭环 PPO 走 **CPU**，worker 并发 **≤2**，不抢占显存。
- 上一版根因：Python state-only 抽象位置头与 JS v74-policy 的状态+动作特征 pointer 打分头架构/分布失配，权重无法互载；PPO 更新只在小网内自娱，**不能在 JS 引擎里实际决策**。本轮在同构头基础上扩轮次、弱项过采样、跨轮 warm start、replay BC 防遗忘与 anchor KL 上限防漂移。

## 2. 诊断与消融（历史结论，指导本轮修复）

固定轨迹 240 局 / 6694 决策（`training/v77/ablation/fixed.jsonl`），消融脚本 `training/v77/ablation/ablate.py`，结果 `ablation.json`：

| 组 | 配置要点 | val CE | Top-1 | VMSE | clipfrac | approx KL | entropy |
|---|---|---|---|---|---|---|---|
| A v76 基线 | 掩码补 1、无归一、lr3e-4、3ep、纯 PPO | 3.5689 | 0.0308 | 0.0137 | 0.988 | 1.9120 | 3.5824 |
| B 掩码补零 | 仅补位改 0 | 1.6681 | 0.3076 | 0.9067 | 0.421 | 0.0331 | 1.6213 |
| C 掩码补零 + 观测归一 | train mean/std | 1.6540 | 0.3141 | 0.0510 | 0.326 | 0.0308 | 1.6259 |
| D 优势/回报归一 + 低 LR | adv∈[-3,3]、lr1e-4、2ep | 1.6363 | 0.3084 | 0.7092 | 0.160 | 0.0110 | 1.6415 |
| E 纯 BC | 无 ratio | 1.8750 | 0.3157 | 0.0942 | 0.665 | 0.1864 | 1.5141 |
| F PPO+BC 混合 | 补零/归一/混合 bc0.5 | **1.6311** | 0.2914 | 0.8520 | **0.086** | **0.0105** | 1.6443 |

**结论**：① 掩码补一是 ratio 爆炸首因（A→B clipfrac 0.988→0.421）；② 观测归一稳定值头；③ 行为策略失配时纯 PPO 信号被裁剪，PPO+BC 混合最稳；④ 低 LR/2 epoch 压低 KL。

## 3. 同构头、互通与本轮增强

### 3.1 特征契约（Python 与 JS 共享，不改口径）

- 状态特征 `stateFeatures` **20 维**；动作特征 `actionFeatures` **16 维**；隐层 **HIDDEN=32**（对齐 `src/v5/v74-policy.js`）。
- 价值头：head20 线性锚点 + MLP 残差，tanh 隐层，sigmoid 输出 0~1 胜率；策略头：对每个合法动作 `x=concat(f,af)` 打分后 softmax。前向逐位一致，保证权重可互换。

### 3.2 跨轮 warm start

- `ppo_train.py` 新增 `--init-ckpt`：加载历史 `ppo-checkpoint.pt` 的 state_dict 作为模型与锚点初始值（**不改前向/架构**，不影响 JS 一致性）。
- 闭环取此前**最近一个存在**的检查点续训（容忍中断/跳轮；首轮无历史则随机初始化）；summary 记录 `warmStart`。

### 3.3 replay BC 防遗忘（本轮新增）

- `--replay-traj`：冒号分隔的历史轨迹 JSONL。replay 记录**只做 BC 监督**（PPO 优势项置零），不参与优势更新，防止跨轮遗忘。
- 闭环自动收集此前各轮轨迹作为 replay；summary 记录 `replayDecisions`。
- BC 系数提高到 **0.6**（`ppo_bc` 模式）。

### 3.4 anchor KL 上限 / 早停（本轮新增）

- `--kl-cap 0.05`：某轮 anchor KL 超过阈值即停止后续 epoch，避免策略被推离起始网过远；summary 记录 `earlyStop`。
- 训练要素：GAE（γ=0.99, λ=0.95）、ratio clip 0.2、anchor KL 系数 0.02、value MSE、entropy 0.01、minibatch 64、2 epoch、lr 1e-4；按 episode 分 train/val；不做观测归一化。

### 3.5 弱项自适应过采样

- `WEAK_FRAC=0.5`：模型侧（deckA）优先点名牌组；deckB 半场 50% 弱项镜像、否则轮换普通牌组。
- 配比按上一轮实测胜率自适应：`weight=(1-wr)²+0.05` 后归一，胜率越低权重越大；缺观测保留基准权重。隐藏信息协议不变：worker 只读公开观测 + 己方手牌，不读取对手 truth。

### 3.6 一致性测试（`scripts/v77-iso-test.mjs`）

合成小轨迹 → Python 训练 → 导出权重 → JS 加载；12 条固定状态前向比对。最终结果：**PASS=12 / FAIL=0**，argmax 12/12，logit 最大差 4.51e-8，prob 2.54e-8，value 2.83e-8（浮点量级，权重往返无损）。

## 4. 实测结果（真实对局，CPU，workers=2）

### 4.1 总览

| 轮次 | 对局 | 决策 | 失败 | 墙钟 | warm start | replay 决策 | val CE | Top-1 | VMSE | clip | KL | entropy | 门禁 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 600 | 11317 | 0 | 87.4s | 否 | 0 | 1.528 | 0.331 | 0.040 | 0.122 | 0.016 | 1.525 | **reject** |
| 2 | 2000 | 31512 | 0 | 175.6s | ckpt | 0 | 1.488 | 0.351 | 0.027 | 0.122 | 0.015 | 1.468 | **reject** |
| 3 | 2000 | 35574 | 0 | 204.0s | ckpt | 0 | 1.539 | 0.336 | 0.032 | 0.129 | 0.014 | 1.519 | **reject** |
| 4 | 2000 | 34259 | 0 | 132.8s | ckpt | 0 | 1.480 | 0.340 | 0.035 | 0.127 | 0.015 | 1.499 | **reject** |
| 5 | 4000 | 63813 | 0 | 556.0s | ckpt | 112662 | 1.490 | 0.346 | 0.029 | 0.124 | 0.014 | 1.490 | **reject** |
| 6 | — | — | — | — | 中断跳轮，无轨迹/检查点 | — | — | — | — | — | — | — | — |
| 7 | 4000 | 65414 | 0 | 689.3s | 否（r6 缺 ckpt 断链） | 176475 | 1.465 | 0.349 | 0.026 | 0.124 | 0.014 | 1.489 | **reject** |
| 8 | 4000 | 69856 | 0 | 792.2s | ckpt(r7) | 241889 | 1.530 | 0.334 | 0.029 | 0.124 | 0.014 | 1.499 | **reject** |

累计：**18,600 局 / 311,745 决策 / 0 失败**。`--kl-cap 0.05` 全程未触发（各轮 anchor KL ≈ 0，earlyStop=false）。r6 为后台执行阶段中断后 resume 跳过的空轮，无产物。

### 4.2 对固定基线胜率 + CI（每基线 240 局：24 套 × 5 局 × 2 换边）

| 轮次 | 基线 | 胜率 | Wilson 95% CI | 配对 bootstrap 95% CI（Δ） | 判定 |
|---|---|---|---|---|---|
| 1 | greedy | 0.2833 | [0.2301, 0.3434] | [-0.5500, -0.3167] | 显著负 |
| 1 | score | 0.2813 | [0.2185, 0.3303] | [-0.5375, -0.3292] | 显著负 |
| 1 | prev | 0.5229 | [0.4537, 0.5791] | [-0.0833, 0.1667] | 不显著 |
| 2 | greedy | 0.3333 | [0.2728, 0.3909] | [-0.4500, -0.2167] | 显著负 |
| 2 | score | 0.2708 | [0.2185, 0.3303] | [-0.5667, -0.3417] | 显著负 |
| 2 | prev | 0.5479 | [0.4826, 0.6076] | [-0.0250, 0.2125] | 不显著 |
| 3 | greedy | 0.3250 | [0.2689, 0.3866] | [-0.4750, -0.2167] | 显著负 |
| 3 | score | 0.2250 | [0.1767, 0.2819] | [-0.6583, -0.4500] | 显著负 |
| 3 | prev | 0.4083 | [0.3481, 0.4715] | [-0.3083, -0.0500] | **显著负** |
| 4 | greedy | 0.3417 | [0.2846, 0.4037] | [-0.4333, -0.2000] | 显著负 |
| 4 | score | 0.2104 | [0.1617, 0.2641] | [-0.6750, -0.4708] | 显著负 |
| 4 | prev | 0.5042 | [0.4413, 0.5669] | [-0.1167, 0.1417] | 不显著 |
| 5 | greedy | **0.4000** | [0.3401, 0.4631] | [-0.3250, -0.0833] | 显著负 |
| 5 | score | 0.2854 | [0.2301, 0.3434] | [-0.5417, -0.3083] | 显著负 |
| 5 | prev | 0.5687 | [0.4951, 0.6198] | [0.0167, 0.2625] | **显著正** |
| 7 | greedy | 0.2708 | [0.2185, 0.3303] | [-0.5750, -0.3500] | 显著负 |
| 7 | score | 0.1875 | [0.1432, 0.2417] | [-0.7167, -0.5167] | 显著负 |
| 7 | prev | 0.5375 | [0.4743, 0.5995] | [-0.0500, 0.2083] | 不显著 |
| 8 | greedy | 0.3125 | [0.2572, 0.3737] | [-0.4917, -0.2500] | 显著负 |
| 8 | score | 0.2813 | [0.2262, 0.3391] | [-0.5458, -0.3167] | 显著负 |
| 8 | prev | 0.5167 | [0.4537, 0.5791] | [-0.0917, 0.1667] | 不显著 |

门禁口径（主基线 score）：Wilson 下界 ≥0.50 且配对 Δ CI 下界 ≥0 且点估 ≥0.52 才 pass；胜率 <0.5 或配对 CI 上界 <0 判 reject；CI 跨阈值 hold；n 不足 undecided。

### 4.3 门禁结论

- **全部 reject**：候选对 score 稳定在 18.8%–28.5%，Wilson 上界均 <0.5，配对 CI 整体为负；对 greedy 27%–40%，仍显著负。
- **`acceptedRef=null`**：未更新 acceptedRef，**未回灌** `src/v5/expert-weights.js`；无候选被当作上代锚点。
- 训练侧：r5 对 greedy 升到 40.0%、对 prev-gen 显著占优（配对 CI 下界 0.017），是本轮最好一轮；但主基线 score 未过线。r7 因 r6 检查点断链退化为随机初始化，score 掉到 18.75%；r8 接回 r7 续训后 score 回升到 28.13%。
- 回灌链路已端到端打通（Python 权重 → JS 模型 → 引擎决策，iso 误差 ~1e-8），但闭环小网 + 1.86 万局自对弈仍不足以击败启发式基线；训练侧 CE/Top-1/VMSE 稳定，对局胜率未同步越过门禁。

## 5. 弱项牌组 / 职业（r5–r8 累计产局）

### 5.1 点名牌组

| 牌组 id | 职业 | 对局 | 胜率 |
|---|---|---|---|
| `ladder_wild_quest-warlock` | warlock | 510 | 0.3569 |
| `solo_7` | mage | 414 | 0.4082 |
| `hist_053` | priest | 311 | 0.4084 |
| `starter_demonhunter` | demonhunter | 314 | 0.3694 |
| `ladder_wild_quest-druid` | druid | 283 | 0.4452 |
| `ext_npc_npc-warrior-egg` | warrior | 355 | 0.5014 |

> 产局胜率为模型侧（deckA）视角；过采样后样本量显著增大，与评测基线不可直接横比。

### 5.2 分职业胜率

| 职业 | 对局 | 胜率 | 职业 | 对局 | 胜率 |
|---|---|---|---|---|---|
| hunter | 163 | 0.0613 | priest | 494 | 0.2996 |
| paladin | 179 | 0.0838 | demonhunter | 450 | 0.3156 |
| shaman | 164 | 0.0915 | mage | 590 | 0.3186 |
| deathknight | 181 | 0.1105 | warlock | 658 | 0.3024 |
| rogue | 177 | 0.2655 | warrior | 530 | 0.3755 |
| druid | 414 | 0.3792 | | | |

> 样本量有限，仅作弱项定位；hunter / paladin / shaman / DK 为后续专项优先目标。

## 6. HP 对手池接口预留

- `HP_OPPONENT = { kind: 'hp', snapshotId: null }`：HP 轨迹由另一 agent 产出；桥接提供快照后填入 `snapshotId/snapshot` 即纳入联赛对手（25% 配比）。worker 对 `kind='hp'` 按联赛快照解析，缺失回退 score 启发式。**未直接改 HP bridge**。

## 7. 已知局限与下一步

1. **样本规模不足**：累计 1.86 万局自对弈 vs 启发式，距 1000w 局级强化训练仍是框架口径；本轮未伪造胜率，大样本由后台 14M v3 链路承担。
2. **回灌已通、强度未到**：权重 Python↔JS 可互换（iso ~1e-8），但闭环小网 + 万局数据远弱于启发式；需要大规模自对弈累积、教师蒸馏或接入大网权重回灌（`training/v75/net/`，本次禁改）。
3. **续训链脆弱**：跳轮/中断会打断 warm start 检查点链（r7 即因此退化为随机初始化）；闭环已改为取最近存在的检查点续训，后续可在状态层显式记录锚点快照以进一步加固。
4. **KL 上限未触发**：anchor KL 全程 ≈0，说明策略更新幅度很小；当前瓶颈不是漂移过度，而是小网容量/样本量/教师信号不足。
5. **下一步建议**：
   - 扩大自对弈轮次/局数（CPU 余量允许时），累积工作策略；
   - hunter/paladin/shaman/DK 专项过采样并小批训练；
   - 评测样本扩到每基线 ≥500–1000 局以缩窄 CI；
   - 接入大网/教师蒸馏 warm start（不破坏 iso 契约）；
   - HP 桥接就绪后纳入对手池轮换。

## 8. 复现命令

```powershell
# 1) 生成固定消融轨迹（240 局，含 actionFeatures）
node scripts/v77-gen-traj.mjs --n 240

# 2) 消融对照（CPU）
.tmp\torch-cuda-venv\Scripts\python.exe training\v77\ablation\ablate.py

# 3) 同构一致性测试（Python 权重 ↔ JS 前向比对）
node scripts/v77-iso-test.mjs

# 4) 在线闭环：3 轮 × 4000 局，CPU workers 2，warm start + replay BC + KL 上限
node scripts/v77-auto-loop.mjs --rounds 3 --games-per-round 4000 --workers 2 --eval-games-per-deck 5 --gate-min-games 240 --duration-sec 2700

# 5) 回归测试（必须全绿）
node scripts/v75-eval-test.mjs --with-ppo
```

## 9. 测试收口

- `node scripts/v75-eval-test.mjs --with-ppo`：**PASS=42 / FAIL=0**（评测集选择、统计 CI、harness 确定性、AZ 骨架、门禁合成、PPO 冒烟均通过）。
- `node scripts/v77-iso-test.mjs`：**PASS=12 / FAIL=0**（权重形状、JS 加载、argmax/logit/prob/value 一致性）。
- 未改动 v75 闭环脚本与 v75 PPO 训练器；v77 产物与 v75 历史曲线/状态分离，未覆盖 `training/v75/loop/` 既有结果。

## 10. 产物清单

| 路径 | 作用 |
|---|---|
| `scripts/v77-auto-loop.mjs` | 闭环编排：产局（弱项过采样）→ 轨迹 → CPU 同构 PPO（warm start/replay BC/KL 上限）→ 权重回灌 JS → 并行评测/轮换 → 门禁 → 曲线/看板 |
| `scripts/v77-policy-bridge.mjs` | Python 导出权重 ↔ JS 模型加载/序列化桥 |
| `scripts/v77-iso-test.mjs` | Python/JS 前向一致性测试 |
| `scripts/v77-gen-traj.mjs` | 固定轨迹生成（记录 state/action 特征） |
| `training/v77/train/ppo_train.py` | 同构 pointer 头 PPO/AC（CPU），`--init-ckpt` 续训、`--replay-traj` BC、`--kl-cap` 早停，导出 JS 可回灌权重 |
| `training/v77/loop/v77-worker.mjs` | 产局/评测 worker（支持 league/hp 对手） |
| `training/v77/loop/status.json` | 轮次/种子/累计对局/acceptedRef/工作快照/门禁 |
| `training/v77/loop/curve.json` | 逐轮学习曲线（PPO 指标 + 三基线胜率/CI + 弱项） |
| `training/v77/loop/weak-report.json` | 弱项牌组/职业 + 分基线 byDeck |
| `training/v77/loop/checkpoints/round-NNN/` | candidate、`policy-weights.json`、`policy-model.json`、`ppo-checkpoint.pt`、metrics/summary |
| `training/v77/ablation/ablation.json` | 消融对照全量结果 |

## 11. v7.8 阶段：实战 RL + 大网 warm start 可行性 + 短板对手倾斜（本轮）

### 11.1 现场与约束

- 后台 14M v3 GPU 训练、10M Reanalysis、fast pipeline 全程未停止/抢占；本闭环 PPO 强制 **CPU**，worker **≤2**；`nvidia-smi` 复核显存空闲后才启动。
- 门禁口径不变：主基线 score，需 Wilson 下界 ≥0.50 且配对 Δ CI 下界 ≥0 且点估 ≥0.52；胜率 <0.5 或配对 CI 上界 <0 判 reject；样本 <240 undecided。**只有 pass 才更新 acceptedRef 并回灌 `src/v5/expert-weights.js`**；本轮未回灌。

### 11.2 本轮落地改动（保留 iso 12/12 与回灌契约）

- **容量上调**：同构网隐层 `HIDDEN 32 → 128`（`--hidden`），状态/动作契约仍为 20/16；Python 与 JS 快照 hidden 一致，权重可互换。
- **势能奖励塑形**：worker 记录每步势能 Φ，轨迹奖励 `r_t = γΦ(s_{t+1}) − Φ(s_t)`（γ=0.97，potential-based，不改最优策略不动点），终局叠加胜负；价值回归目标裁剪到 [0,1]。
- **对手倾斜**：产局对手按权重 `uct-strong 0.30 / score 0.30 / greedy 0.25 / mcts 0.075 / lookahead 0.075` 抽取，向短板开源对手加权；评测新增 `uct-strong` 基线（与 greedy/score/prev 各 240 局，Wilson 95% + 配对 bootstrap 95%）。
- **弱职业过采样**：WEAK_FRAC=0.5 下模型侧 50% 点名牌组、50% 弱职业牌组（hunter/paladin/shaman/deathknight）。
- **replay BC 加固**：replay 只取最近 2 轮（防历史回放累积压垮 CPU）；`--init-ckpt` 续训按形状一致才拷贝（扩容/跳轮不报错）；anchor KL 上限 0.05 早停保留。
- **可观测性**：PPO 子进程 `-u` 无缓冲，失败时 `code/stderrTail/stdoutTail` 落曲线，不再静默 skipped。

### 11.3 教师 warm start / 蒸馏可行性结论（已核验，未伪造）

- **直接加载 V77Net 权重不可行**：`weights-v77-full-best.pt` 为 11.1M card-token Transformer（8405 词表嵌入、64 槽动作头、deck/bag 头），与同构网（20/16 特征、H128 pointer 打分头）层名/形状/动作空间**无任何匹配**，`state_dict` 无法加载。
- **蒸馏缺两层映射**：① JS 引擎局面 → V77Net token 编码；② 教师 64 槽动作 → 学生合法动作列表对齐。当前均不存在；data-v2 目标是 `act_idx`（64 槽），与本闭环 16 维 actionFeatures 下标不是同一空间。
- 本轮未做跨架构蒸馏；未破坏 iso 12/12；未触碰 v3/100M 链路。若后续要接教师，需先补齐上述两层映射并用同构一致性测试验证权重往返。

### 11.4 实测结果（CPU，workers=2；每基线 240 局）

| 轮 | 局 | 决策 | PPO | greedy wr [Wilson] | score wr [Wilson] | uct wr [Wilson] | prev wr [Wilson] | 门禁 |
|---|---|---|---|---|---|---|---|---|
| 9 | 4000 | 79,581 | skipped（replay 过载超时，回退工作模型） | 0.3625 [0.304,0.425] | 0.3104 [0.253,0.369] | 0.3375 [0.281,0.400] | 0.4750 [0.413,0.538] | reject |
| 10 | 4000 | 75,390 | trained | 0.3792 [0.320,0.442] | 0.3208 [0.265,0.382] | 0.3604 [0.300,0.421] | 0.5167 [0.454,0.579] | reject |
| 11 | 4000 | 75,917 | trained | 0.4333 [0.372,0.497] | 0.3271 [0.261,0.378] | 0.3292 [0.273,0.391] | 0.5667 [0.503,0.628] | reject |
| 12 | 4000 | 76,202 | trained | 0.3292 [0.273,0.391] | 0.3187 [0.261,0.378] | 0.3146 [0.257,0.374] | 0.4667 [0.405,0.530] | reject |

- 配对 CI（score 主基线）：r9 [-0.492,-0.254]、r10 [-0.475,-0.242]、r11 [-0.454,-0.225]、r12 [-0.471,-0.242]，全部上界 <0 → **均未击败 score**。
- 训练侧：value MSE 0.035→0.029→0.025 逐轮下降；val Top-1 稳定在 0.32–0.33；anchor KL ≈0（未漂移）；clipfrac ≈0.13；replay 决策 149k–155k。
- 相对上一工作模型（prev）：r11 配对 CI [0.008,0.250] 为正，候选在缓慢自我改进；但对 score/uct-strong 仍显著落后，未达门禁。
- 对照 open-eval 基线（14m-v3best）：greedy 0.4551 / score 0.4297 / uct-strong 0.3301；本轮闭环小网胜率与之仍有差距。

### 11.5 收口判定

- **门禁未通过**：`acceptedRef=null`，`checkpoints/accepted/` 为空；`src/v5/expert-weights.js` 未改写（mtime 12/19，3858B）；未执行回灌、未跑 v5 权重回归（无新权重可回灌）。
- 回归全绿：`v77-iso-test` **PASS=12 / FAIL=0**；`v75-eval-test --with-ppo` **PASS=42 / FAIL=0**。
- 累计：34,600 局 / 618,835 决策 / 0 失败。
- 完整机器可读结果：`training/v77/loop/v78-stage-result.json`。

### 11.6 遗留问题与下一步

1. 闭环小网 + 万局级样本对启发式仍处下风；瓶颈是容量/样本/教师信号，不是漂移（anchor KL ≈0）。
2. V77Net 蒸馏需先补 token 编码与动作对齐两层映射，再做同构一致性验证；本轮未具备条件。
3. 后续可：继续扩自对弈轮次累积工作策略；评测样本扩到每基线 500–1000 局缩窄 CI；HP 桥接就绪后纳入对手池；在不破坏 iso 前提下评估更大隐层/更优价值目标。
