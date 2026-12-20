# KAMIDAI v7.7 · 在线策略闭环：同构 pointer 头回灌 JS + 小规模 pilot

> 范围：`training/v77/loop/`、`training/v77/train/`、`training/v77/ablation/`、`scripts/v77-auto-loop.mjs`、`scripts/v77-gen-traj.mjs`、`scripts/v77-policy-bridge.mjs`、`scripts/v77-iso-test.mjs`。
> 未改动 `training/v75/scaling/`、`training/v75/eval/`、`training/v75/net/`、`training/v75/reanalysis-gpu/`、`assistant-desktop/`、`src/`、`README.md` 与版本号；未执行 git push。

## 1. 现场与约束

- 后台 **14M v3 GPU 训练**（pid `training/v75/scaling/train-14m-full.pid`）与 **fast pipeline**（`.tmp/v74-fast/pipeline.pid`）全程未停止/重启；本闭环 PPO 走 **CPU**，pilot worker 并发 **≤2**，不抢占显存。
- 上一版 v77 的根本问题：Python 训练网是 **state-only 抽象位置头**（隐藏层直接映射到动作下标），与 JS v74-policy 的 **状态+动作特征 pointer 打分头** 架构/分布失配，权重无法互载；PPO 更新只在小网内自娱，**不能在 JS 引擎里实际决策**。本轮目标就是打通这条回灌路径。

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

**结论**：① 掩码补一是 ratio 爆炸首因（A→B clipfrac 0.988→0.421）；② 观测归一稳定值头；③ 行为策略失配时纯 PPO 信号被裁剪，PPO+BC 混合最稳；④ 低 LR/2 epoch 压低 KL。**残留结构问题**：动作下标是当回合合法列表位置、跨局无语义，state-only 头与 JS pointer 头无法互载——本轮用同构 pointer 头解决。

## 3. 同构 pointer 头与权重互通（本轮实现）

### 3.1 特征契约（Python 与 JS 共享，不改口径）

- 状态特征 `stateFeatures` **20 维**；动作特征 `actionFeatures` **16 维**（与 `src/v5/v74-policy.js` 一致）。
- 隐层 **H=32**（对齐 JS `HIDDEN`）。

### 3.2 Python 同构模型（`training/v77/train/ppo_train.py`）

- **价值头**：head20 线性锚点 + MLP 残差，tanh 隐层，sigmoid 输出 0~1 胜率（对齐 `predictValue`）。
- **策略头**：对每个合法动作取 `x = concat(f, af)`（36 维），tanh 隐层，线性打分后 softmax（对齐 `forwardPolicy`）。
- 训练要素：GAE（γ=0.99, λ=0.95）、ratio clip 0.2、anchor KL（系数 0.02）、value MSE、entropy（0.01）、minibatch 64、2 epoch、lr 1e-4、PPO+BC 混合（bc_coef 0.5）；按 episode 分 train/val。
- 不做观测归一化（与 JS 前向逐位一致，保证权重可互换）。

### 3.3 权重导出与 JS 加载桥（`scripts/v77-policy-bridge.mjs`）

- 训练后导出两份：
  - `policy-weights.json`：JS 快照布局 `{head20, value, policy, meta}`；
  - `policy-model.json`：`deserialize` 包装结构 `{vModel, policyModel:{arch,stateDim,actionDim,hidden,value,policy}, meta}`。
- 桥接 `loadModelFromModelJson / loadModelFromWeights` 直接构造 JS 模型；闭环候选即 **Python 训练权重回灌到 JS 引擎**后实际决策。
- 回退：PPO 失败/权重缺失时回退当前工作模型，保证闭环不中断（`jsTrain.ppoLoaded` 标记是否真的加载了 Python 权重）。

### 3.4 一致性测试（`scripts/v77-iso-test.mjs`）

合成小轨迹 → Python 训练 → 导出权重 → JS 加载；在同一批 12 条固定状态上比对 Python 与 JS 前向。结果：

| 断言 | 结果 |
|---|---|
| PPO 进程退出码 0 | PASS |
| 权重形状（策略 W1 H×36、价值 W1 H×20、head20 20 维） | PASS |
| JS 模型从 Python 权重加载成功 | PASS |
| argmax 全一致 | **12/12** |
| logit 最大差 <1e-3 | **5.73e-8** |
| prob 最大差 <1e-3 | **2.21e-8** |
| value 最大差 <1e-3 | **4.29e-8** |

`node scripts/v77-iso-test.mjs`：**PASS=12 / FAIL=0**。权重桥接往返误差在浮点量级，Python/JS 前向一致。

## 4. Pilot 实测（真实对局，CPU，workers=2）

### 4.1 总览

命令：`node scripts/v77-auto-loop.mjs --rounds 1 --games-per-round 600 --workers 2 --eval-games-per-deck 5 --gate-min-games 240 --duration-sec 3600`

| 轮次 | 对局 | 决策 | 失败 | 墙钟 | PPO train/val | val CE | Top-1 | VMSE | clipfrac | approx KL | anchor KL | entropy | 权重回灌 | 门禁 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 600 | 11317 | 0 | 87.4s | 9029 / 2288 | 1.5276 | 0.3313 | 0.0399 | 0.1224 | 0.0155 | ~1e-10 | 1.5255 | true | **reject** |

### 4.2 对固定基线胜率 + CI（每基线 240 局：24 套 × 5 局 × 2 换边）

| 基线 | 胜率 | Wilson 95% CI | 配对 bootstrap 95% CI（Δ） | 判定 |
|---|---|---|---|---|
| greedy | 0.2833 | [0.2301, 0.3434] | [-0.5500, -0.3167] | 显著负 |
| score | 0.2813 | [0.2185, 0.3303] | [-0.5375, -0.3292] | 显著负 |
| prev-gen | 0.5229 | [0.4537, 0.5791] | [-0.0833, 0.1667] | 不显著 |

门禁口径（主基线 score）：Wilson 下界 ≥0.50 且配对 Δ CI 下界 ≥0 且点估 ≥0.52 才 pass；胜率 <0.5 或配对 CI 上界 <0 判 reject；CI 跨阈值 hold；n 不足 undecided。

### 4.3 门禁结论

- **本轮 reject**：候选对 score/greedy 稳定 28% 左右，Wilson 上界 <0.5，配对 CI 整体为负。
- **`acceptedRef=null`**：未更新 acceptedRef，**未回灌** `src/v5/expert-weights.js`；无候选被当作上代锚点。
- 对 prev-gen 点估 52.3% 但 CI 跨 0（不显著）：回灌后的策略相对冷启动工作快照略有提升，但未达到可击败启发式基线的强度。
- 与上一版对比：回灌链路已打通（权重可在 JS 决策、iso 一致），PPO 训练侧健康（clip 0.122、KL 0.0155、CE 1.528）；对局胜率仍低，主因是 **单轮 600 局自对弈样本不足**，策略强度未被训练出来（见 §6）。

## 5. 弱项牌组 / 职业（pilot 600 局）

### 5.1 点名弱项（产局胜率）

| 牌组 id | 职业 | 对局 | 胜率 |
|---|---|---|---|
| `ladder_wild_quest-warlock` | warlock | 54 | **0.0741** |
| `starter_demonhunter` | demonhunter | 31 | 0.1935 |
| `solo_7` | mage | 35 | 0.2857 |
| `hist_053` | priest | 30 | 0.3667 |
| `ladder_wild_quest-druid` | druid | 54 | 0.4259 |
| `ext_npc_npc-warrior-egg` | warrior | 41 | 0.4390 |

### 5.2 分职业胜率

| 职业 | 对局 | 胜率 | 职业 | 对局 | 胜率 |
|---|---|---|---|---|---|
| hunter | 38 | 0.0263 | paladin | 36 | 0.0833 |
| shaman | 32 | 0.0313 | deathknight | 32 | 0.0938 |
| warlock | 87 | 0.0575 | rogue | 32 | 0.0625 |
| mage | 68 | 0.1912 | demonhunter | 56 | 0.2143 |
| priest | 63 | 0.2381 | druid | 81 | 0.3086 |
| warrior | 75 | 0.3200 | | | |

> 样本量小，仅作弱项定位；quest-warlock、starter-dh、hunter/shaman/warlock/rogue 为后续专项优先目标。弱项配比 35% 已进入产局，未单独过采样训练。

## 6. HP 对手池接口预留

- `scripts/v77-auto-loop.mjs` 内 `HP_OPPONENT = { kind: 'hp', snapshotId: null, snapshot: null }`：HP 轨迹由另一 agent 产出；桥接提供快照后填入 `snapshotId/snapshot`，即以联赛对手身份纳入产局（25% 配比）。
- worker 对 `kind='hp'` 按联赛快照解析，快照缺失回退 score 启发式。**未直接改 HP bridge**。

## 7. 已知局限与下一步

1. **样本规模不足**：单轮 600 局自对弈 vs 启发式，不足以训练出可击败基线的策略；val Top-1 停在 0.33 即反映容量/数据限制。距 1000w 局级强化训练仍是框架口径，本轮未伪造胜率，大样本由后台 14M v3 链路承担。
2. **回灌已通、强度未到**：权重 Python↔JS 可互换（iso 误差 ~1e-8），但闭环小网 + 单轮数据远弱于启发式；需要大规模自对弈累积、教师蒸馏或接入大网权重回灌（`training/v75/net/`，本次禁改）。
3. **下一步建议**：
   - 扩大闭环自对弈轮次/局数（CPU 余量允许时），累积工作策略；
   - 弱项牌组提高配比并做专项小批训练；
   - 评测样本扩到每基线 ≥500–1000 局以缩窄 CI；
   - 在线更新加 prev-gen 防漂移约束（anchor KL 上限触发回滚）；
   - HP 桥接就绪后接入对手池轮换。

## 8. 复现命令

```powershell
# 1) 生成固定消融轨迹（240 局，含 actionFeatures）
node scripts/v77-gen-traj.mjs --n 240

# 2) 消融对照（CPU）
.tmp\torch-cuda-venv\Scripts\python.exe training\v77\ablation\ablate.py

# 3) 同构一致性测试（Python 权重 ↔ JS 前向比对）
node scripts/v77-iso-test.mjs

# 4) 在线闭环 pilot：1 轮 × 600 局，CPU workers 2
node scripts/v77-auto-loop.mjs --rounds 1 --games-per-round 600 --workers 2 --eval-games-per-deck 5 --gate-min-games 240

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
| `scripts/v77-auto-loop.mjs` | 闭环编排：产局 → 轨迹（含 afs）→ CPU 同构 PPO → 权重回灌 JS → 并行评测/轮换 → 门禁 → 曲线/看板 |
| `scripts/v77-policy-bridge.mjs` | Python 导出权重 ↔ JS 模型加载/序列化桥 |
| `scripts/v77-iso-test.mjs` | Python/JS 前向一致性测试 |
| `scripts/v77-gen-traj.mjs` | 固定轨迹生成（记录 state/action 特征） |
| `training/v77/train/ppo_train.py` | 同构 pointer 头 PPO/AC（CPU），导出 JS 可回灌权重 |
| `training/v77/loop/v77-worker.mjs` | 产局/评测 worker（支持 league/hp 对手） |
| `training/v77/loop/status.json` | 轮次/种子/累计对局/acceptedRef/工作快照/门禁 |
| `training/v77/loop/curve.json` | 逐轮学习曲线（PPO 指标 + 三基线胜率/CI + 弱项） |
| `training/v77/loop/weak-report.json` | 弱项牌组/职业 + 分基线 byDeck |
| `training/v77/loop/checkpoints/round-NNN/` | candidate、`policy-weights.json`、`policy-model.json`、`ppo-checkpoint.pt`、metrics/summary |
| `training/v77/ablation/ablation.json` | 消融对照全量结果 |
