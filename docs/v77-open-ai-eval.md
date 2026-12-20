# KAMIDAI v7.7 · 开源/内建策略对照评测报告（隐藏信息 + 双向换边）

> 评测时间：2026-12-21（Asia/Shanghai）。受测方：`v65-anchor`（当前部署锚点，进程内 expert 策略）与 `14m-v3best`（14M v3 最新 best，Python 侧车前向）。
> 合规：v3 训练、fast pipeline、monitor 未停未改；侧车只推理不训练；未修改 `src/`、`expert-weights.js`、v74-fast-pipeline、`training/v75/scaling`、`training/v75/net`、`third_party/SoloStone`；未 push。

## 1. 结论速览

- 本批共 **12 个 matchup、2304 局、0 失败**；每 matchup 192 局（16 套牌 × 6 局/牌组 × 双向换边），**未达 1000 局/对手**，所有 `sampleSufficient=false`，胜率结论为小样本口径，不做显著压制判定。
- `14m-v3best`：对 **score 显著偏弱 41.67%**（CI 上界 0.4874 < 0.5）；对 greedy / uct-strong 持平（CI 跨 0.5）；对 mcts / lookahead 占优；对 random 83.59%。
- `v65-anchor`：对 greedy / score / uct-strong 均约 50%（持平）；对 mcts / lookahead 占优；对 random 82.81%。
- 两受测方均存在**后手弱于先手**的复现性弱项；14m 后手落差在 score 对位最明显（先手 50.52% → 后手 32.81%）。
- 第三方开源候选 **SabberStone-Modern / TavernLab-HSsim 本轮未上桌**：Modern 便携 exe 已在本机跑通；两者都缺与 SoloStone/HsSim 的桥接适配层，状态 `blocked-connector-gap`（证据见 §6）。

## 2. 评测口径

| 项 | 取值 |
| --- | --- |
| 引擎 | 自研 JS 引擎 `src/v5/engine.js`（与 v76 L1 同桥接工程口径） |
| 隐藏信息 | 策略只读公开场面 + 己方手牌；对手手牌仅张数，不传手牌内容/牌库顺序/奥秘 cardId |
| 换边 | 每套牌 g1 受测方先手（player）、g2 受测方后手（enemy），同种子 |
| 种子基址 | 771101；16 套评测牌（`training/v74/ladder/meta-decks.json`） |
| 对手策略 | random / greedy / score / mcts（playouts=16）/ lookahead（strong 预设）/ uct-strong（deep 预设） |
| 侧车 | CUDA，`vram-frac=0.22`；14m 决策均时 43.4–48.8 ms；v65 为进程内策略，不计时 |
| 统计 | 胜率 =（胜 + 0.5×平）/ 有效局；Wilson 95% CI；先后手分列；失败数单列 |
| 侧车权重 | `training/v75/scaling/weights-14m-full-v3-best.pt`；meta val：n=103804、CE 0.397、Top-1 99.04%、typeTop1 99.69%、vLL 0.4437 |

> 口径提示：本批对局在 JS 引擎内进行，规则实现与 HsSim(SabberStone) 存在已知口径差（见 `docs/v77-l1-root-cause.md`）；表内胜率只反映本桥接工程口径。

## 3. 对局结果总表

### 3.1 v65-anchor（当前部署锚点）

| 对手 | 局数 | 胜/负/平 | 胜率 | Wilson 95% CI | 先手 | 后手 | 失败数 | 决策数 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| random | 192 | 159 / 33 / 0 | 82.81% | [0.7685, 0.8749] | 82.29% | 83.33% | 0 | 12,676 |
| greedy | 192 | 103 / 88 / 1 | 53.91% | [0.4685, 0.6081] | 57.81% | 50.00% | 0 | 13,146 |
| score | 192 | 97 / 94 / 1 | 50.78% | [0.4376, 0.5777] | 56.77% | 44.79% | 0 | 12,468 |
| mcts | 192 | 126 / 66 / 0 | 65.63% | [0.5866, 0.7198] | 67.71% | 63.54% | 0 | 13,039 |
| lookahead | 192 | 122 / 70 / 0 | 63.54% | [0.5653, 0.7002] | 67.71% | 59.38% | 0 | 11,526 |
| uct-strong | 192 | 103 / 87 / 2 | 54.17% | [0.4711, 0.6106] | 60.42% | 47.92% | 0 | 11,985 |

### 3.2 14m-v3best（14M v3 最新 best）

| 对手 | 局数 | 胜/负/平 | 胜率 | Wilson 95% CI | 先手 | 后手 | 失败数 | 决策数 | 侧车均时 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| random | 192 | 160 / 31 / 1 | 83.59% | [0.7771, 0.8816] | 85.94% | 81.25% | 0 | 12,440 | 48.77 ms |
| greedy | 192 | 91 / 101 / 0 | 47.40% | [0.4045, 0.5444] | 48.96% | 45.83% | 0 | 12,338 | 45.77 ms |
| score | 192 | 79 / 111 / 2 | **41.67%** | [0.3492, 0.4874] | 50.52% | 32.81% | 0 | 11,803 | 43.40 ms |
| mcts | 192 | 114 / 77 / 1 | 59.64% | [0.5257, 0.6632] | 62.50% | 56.77% | 0 | 13,100 | 45.20 ms |
| lookahead | 192 | 116 / 76 / 0 | 60.42% | [0.5336, 0.6706] | 67.71% | 53.13% | 0 | 10,475 | 48.46 ms |
| uct-strong | 192 | 95 / 96 / 1 | 49.74% | [0.4274, 0.5675] | 53.13% | 46.35% | 0 | 11,133 | 47.17 ms |

### 3.3 解读

1. **score 对位是 14m 的明确短板**：41.67%，CI 上界 0.4874 < 0.5；后手 32.81% 是全表最低分段。score 策略以克隆候选 + 盘面评分为主，反映模型在多候选场面的长期价值判断/交换计算上仍落后于启发式评分。
2. **greedy / uct-strong 持平**：CI 均跨 0.5，小样本下不能判定谁占优。
3. **mcts / lookahead 占优**：CI 下界均 > 0.5，模型对这两类搜索对手有稳定胜面。
4. **后手弱项复现**：除 random 外，各对位后手胜率均低于先手；与 v76 L1、v77 原生对照（先手 61.33% / 后手 41.33%）方向一致，属模型侧节奏/起手调度问题，非引擎噪声。
5. **两受测方对比**：14m 对 mcts/lookahead 的胜面与 v65 接近，对 score 的劣势比 v65 更明显（v65 50.78% 持平，14m 41.67% 偏弱）；当前 14m v3-best 尚未整体超过部署锚点。

## 4. Elo 重锚榜（round-2）

- 方法：本批 H2H 对局迭代 Elo（K=32），**以 random=1000 为锚**平移（对齐 round-1 约定）；样本小，仅作相对强弱参考。
- 来源：`training/v77/open-eval/summary.json` → `training/strength/elo-round-2.json`。

| 节点 | 类型 | Elo(random=1000) | 参与对局 |
| --- | --- | --- | --- |
| score | 启发式 | 1306 | 384 |
| v65-anchor | 受测方 | 1297 | 1152 |
| greedy | 启发式 | 1275 | 384 |
| uct-strong | 强搜索 | 1265 | 384 |
| 14m-v3best | 受测方 | 1261 | 1152 |
| lookahead | 强搜索 | 1194 | 384 |
| mcts | 搜索 | 1189 | 384 |
| random | 随机锚 | 1000 | 384 |

> 跨轮次参照（round-1，`training/strength/elo-round-1.json`，subject 为 v6.5 模型，策略口径与本轮 v65-anchor 不完全相同，仅作参照）：v6.5 vs random 99.41% [0.9873,0.9973]、vs greedy 89.65% [0.8763,0.9136]、vs score 45.02% [0.4195,0.4811]、vs mcts 55.18% [0.5212,0.5822]。round-1 与 round-2 的对手实现/版本可能不同，Elo 数值不做跨轮直接相减。

## 5. 分阶段课程配比

纳入规则：对手须通过**保真验证**（合法动作全集、隐藏信息合规、结算口径一致）并在本评测有对局记录后才进课程；未验证候选不进配比。

| 阶段 | 目标 | 配比 | 排除 | 说明 |
| --- | --- | --- | --- | --- |
| A · 基础期 | 规则/场面基础，建立合法动作与交换直觉 | random 0.25 / greedy 0.50 / score 0.25 | mcts、lookahead、uct-strong | 冷启动不启用强搜索；random 仅作早期兜底 |
| B · 中期 | 引入外部强对手与自对弈，提升局面判断 | selfPlay 0.30 / greedy 0.20 / score 0.20 / mcts 0.15 / lookahead 0.125 / uct-strong 0.125 | random | random=0；自对弈与外部挑战并行，弱项牌组定向加权 |
| C · 后期 | 对外挑战为主，压测稳健性与终局处理 | selfPlay 0.50 / external：greedy 0.15 / score 0.20 / mcts 0.20 / lookahead 0.225 / uct-strong 0.225 | random | **50% 自对弈 + 50% 外部对手，random=0**；外部对手按本批 Elo 与弱项覆盖度加权 |

课程落地：配比写入 `summary.json` 的 `curriculum` 块；训练管线按当前阶段读取对手权重采样，对手策略经 `scripts/v75-common.mjs` 的 `getPolicy` 注册表取用；自对弈两侧均走当前 acceptedRef 策略。

## 6. 第三方开源候选核查（本轮未上桌）

| 候选 | 仓库 | 提交 | 许可 | 状态 | 已验证 | 剩余缺口 |
| --- | --- | --- | --- | --- | --- | --- |
| SabberStone-Modern | github.com/SabOrg228/SabberStone-Modern | `60d3d0ba` | AGPL-3.0 | `blocked-connector-gap` | 浅克隆 1527 文件；Releases v1.0 便携 exe（95.4MB）已下载；本机 `--help` 与 `--headless --seed 42` 跑通、对局退出码 0；仓库无随仓 NN 权重 | ① CLI 无 oracle/stdin 逐决策桥接，需补局面/动作适配层才能喂入 KAMIDAI 模型；② 与 SoloStone/HsSim 逐张校准触发规则（奥秘/亡语/buff/复制/光环）；③ AGPL 隔离：克隆/编译产物仅留 `.tmp`，不并入 Web/APK 发布树 |
| TavernLab-HSsim | github.com/Hanqi-b/TavernLab-HSsim | `d6ca7dcc` | AGPL-3.0-or-later | `blocked-connector-gap` | 浅克隆；`fireplace/` 含 heuristic_agent / mcts_agent / radical_agent / codex_agent / agent_factory / agent_api；无 `.pt/.onnx/.h5/.pkl` 训练产物 | ① 需建隔离 venv 安装 `setup.py` 依赖并跑通自有引擎对局；② Fireplace 局面/动作 ↔ SoloStone 公开观测适配；③ 两套规则覆盖抽样核对，差异未校准前不能作为跨引擎对手 |

证据落盘：`training/v77/open-eval/summary.json` 的 `openSourceCandidates` 块；克隆位于 `.tmp/opensource-v77/`。

## 7. 局限与未完成项

1. 每对手 192 局（< 1000 目标），所有 matchup `sampleSufficient=false`；CI 跨 0.5 的对位只判持平，不判定强弱。
2. 对局在自研 JS 引擎内；与 HsSim(SabberStone) 的规则口径差未在本批消除，胜率不可与原生对照直接相减。
3. 对手池为内建启发式/搜索策略；第三方开源权重模型本轮未接入（§6 缺口）。
4. 14m v3-best 为在途训练快照；后续若更新 acceptedRef，须按同一口径重跑本批 12 个 matchup 并追加到 Elo 榜。
5. 未跑对手-vs-对手全矩阵（heuristic-heuristic 仅经 H2H 间接进入 Elo）；控制批公平性未单独验证。
6. 隐藏信息合规：对手手牌仅张数；侧车未读取 truth 手牌/牌库/奥秘 cardId。

## 8. 产物清单与复现命令

| 路径 | 内容 |
| --- | --- |
| `training/v77/open-eval/summary.json` | 12 matchup 全量结果（局数/胜率/Wilson CI/先后手/失败数/决策数/侧车均时）、Elo 块、课程配比、候选证据、局限 |
| `training/v77/open-eval/curriculum.json` | 训练管线课程配置：对手池（含 Elo/样本/结论）、A/B/C 阶段配比、纳入规则、阻塞候选、未达标项 |
| `training/v77/open-eval/build_elo_round2.py` | 由 summary 固化 `elo-round-2.json` 并回写 summary Elo 块（可复跑） |
| `training/strength/elo-round-2.json` | round-2 Elo 归档（节点/H2H/协议/候选/局限） |
| `training/strength/round-index.json` | 榜索引：current=2，rounds=[1,2] |
| `scripts/v77-open-eval.mjs` | 评测驱动：隐藏信息、双向换边、侧车前向、增量落盘、Elo 重锚 |
| `.tmp/opensource-v77/` | 第三方候选浅克隆与 Modern 便携 exe（AGPL 隔离区，不入发布树） |

复现：

```powershell
$env:TEMP='D:\DSH\Future\kamidai\.tmp\t'; $env:TMP='D:\DSH\Future\kamidai\.tmp\t'
$py='D:\DSH\Future\kamidai\.tmp\torch-cuda-venv\Scripts\python.exe'

# 正式对照（16 套牌 × 6 局/牌组 × 双向换边；CUDA 侧车 vram-frac 0.22）
node scripts/v77-open-eval.mjs --games-per-pair 6 --decks 16

# 固化 Elo round-2 归档
& $py training/v77/open-eval/build_elo_round2.py

# 自测基线（不得破坏）
node --check scripts/v77-open-eval.mjs
node scripts/v75-eval-test.mjs
```

可选参数：`--subjects v65-anchor,14m-v3best`、`--opponents random,greedy,score,mcts,lookahead,uct-strong`、`--games-per-pair`、`--decks`、`--mcts-playouts`、`--device`、`--vram-frac`、`--seed-base`。
