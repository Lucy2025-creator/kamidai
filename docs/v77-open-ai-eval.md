# KAMIDAI v7.8 · 开源/内建策略对照评测报告（隐藏信息 + 双向换边）

> 评测时间：2026-12-21（Asia/Shanghai）。**round-3 扩样完成：6/6 对手各 1024 局，0 失败。** 受测方：`14m-v3best`（14M v3 最新 best，Python 侧车前向，权重 `training/v75/scaling/weights-14m-full-v3-best.pt`）。
> 合规：v3/100M/HP/monitor 训练与 fast pipeline 未停未改；侧车只推理不训练；未修改 `src/`、`expert-weights.js`、v74-fast-pipeline、`training/v75/scaling`、`training/v75/net`、`third_party/SoloStone`；未 push。
> 下方「round-2」章节为 192 局/对手的小样本基线归档，仅作跨轮参照；当前口径以本批 round-3 为准。

## 0. round-3 扩样结果（v7.8，6/6，完成）

口径：16 套评测牌 × 32 局/牌组 × 双向换边 = **1024 局/对手**；隐藏信息（对手手牌仅张数）；Wilson 95% CI；种子基址 771201；CUDA 侧车 vram-frac 0.15。受测方仅 `14m-v3best`。

| 对手 | 局数 | 胜/负/平 | 胜率 | Wilson 95% CI | 先手 | 后手 | 失败数 | 样本充足 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| random | 1024 | 861 / 162 / 1 | 84.13% | [0.8177, 0.8624] | 85.06% | 83.20% | 0 | true | 显著占优（CI 下界 > 0.5） |
| greedy | 1024 | 466 / 558 / 0 | 45.51% | [0.4248, 0.4857] | 47.07% | 43.95% | 0 | true | 显著偏弱（CI 上界 < 0.5） |
| score | 1024 | 437 / 581 / 6 | 42.97% | [0.3997, 0.4602] | 47.17% | 38.77% | 0 | true | 显著偏弱（CI 上界 < 0.5） |
| mcts | 1024 | 618 / 406 / 0 | 60.35% | [0.5732, 0.6330] | 62.30% | 58.40% | 0 | true | 显著占优（CI 下界 > 0.5） |
| lookahead | 1024 | 506 / 514 / 4 | 49.61% | [0.4655, 0.5267] | 51.17% | 48.05% | 0 | true | 持平（CI 跨 0.5） |
| uct-strong | 1024 | 337 / 685 / 2 | 33.01% | [0.3020, 0.3595] | 34.38% | 31.64% | 0 | true | 显著偏弱（CI 上界 < 0.5） |

**round-3 解读（6/6）**

1. **uct-strong 是最大短板**：33.01%，CI 上界 0.3595 < 0.5，先手/后手均显著落后；该对手为本批 Elo 最高节点（1412），模型对强 UCT 搜索的局面判断与终局处理差距最大。
2. **score / greedy 同为明确短板**：两者 CI 上界均 < 0.5，后手落差最大（score 后手 38.77%、greedy 后手 43.95%）；与 round-2 方向一致，扩样后结论稳健。
3. **mcts 稳定占优**：CI 下界 > 0.5；random 压制成立。
4. **lookahead 本轮持平**：round-2 小样本曾判占优（60.42%，CI [0.5336, 0.6706]），扩样后 49.61%、CI 跨 0.5，round-2 的占优结论属小样本高估，以本批为准。
5. **后手普遍弱于先手**：除 random 外各对位后手胜率均低于先手，方向与 v76 L1、round-2 一致。

### 0.1 Elo 重锚榜（round-3，6/6，random=1000，K=32）

来源：`training/v77/open-eval/summary.json` → `training/strength/elo-round-3.json`。

| 节点 | 类型 | Elo(random=1000) | 参与对局 |
| --- | --- | --- | --- |
| uct-strong | 强搜索 | 1412 | 1024 |
| score | 启发式 | 1338 | 1024 |
| greedy | 启发式 | 1320 | 1024 |
| lookahead | 强搜索 | 1292 | 1024 |
| 14m-v3best | 受测方 | 1289 | 6144 |
| mcts | 搜索 | 1216 | 1024 |
| random | 随机锚 | 1000 | 1024 |

## 1. 结论速览

- 本批共 **12 个 matchup、2304 局、0 失败**；每 matchup 192 局（16 套牌 × 6 局/牌组 × 双向换边），**未达 1000 局/对手**，所有 `sampleSufficient=false`，胜率结论为小样本口径，不做显著压制判定。
- `14m-v3best`：对 **score 显著偏弱 41.67%**（CI 上界 0.4874 < 0.5）；对 greedy / uct-strong 持平（CI 跨 0.5）；对 mcts / lookahead 占优；对 random 83.59%。
- `v65-anchor`：对 greedy / score / uct-strong 均约 50%（持平）；对 mcts / lookahead 占优；对 random 82.81%。
- 两受测方均存在**后手弱于先手**的复现性弱项；14m 后手落差在 score 对位最明显（先手 50.52% → 后手 32.81%）。
- 第三方开源候选 **SabberStone-Modern / TavernLab-HSsim 仍未作为上桌对手**：v7.8 已分别完成 Modern oracle 侧车编译+单局冒烟、Fireplace 观测/动作映射+单局 14M 权重对局；主循环接入与跨引擎规则校准未完成（证据见 §6）。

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

## 6. 第三方开源候选核查（v7.8 桥接进展）

> 下表为 v7.8 实际推进状态；round-3 上桌的 6 个对手仍全部是自研引擎内建策略。桥接产物隔离在 `.tmp/opensource-v77/`，AGPL 不入发布树。

| 候选 | 仓库 | 提交 | 许可 | 状态 | 已验证 | 剩余缺口 |
| --- | --- | --- | --- | --- | --- | --- |
| SabberStone-Modern | github.com/SabOrg228/SabberStone-Modern | `60d3d0ba` | AGPL-3.0 | `oracle-sidecar-compiled-smoke` | 隔离 SDK `.tmp/dotnet-sdk` 10.0.402 编译 C# 侧车 0 错误；stdin/stdout JSONL 单局冒烟：62 决策，`Outcome.Completed=true`，stderr 空；协议：首行 LabOptions，逐决策发公开观测+合法动作，回 `actionId`，终局回报；仓库无随仓 NN 权重 | ① 侧车尚未接入 KAMIDAI 评测/训练主循环；② 与 SoloStone/HsSim 逐张校准触发规则（奥秘/亡语/buff/复制/光环）；③ AGPL 隔离：克隆/编译产物仅留 `.tmp`，不并入 Web/APK 发布树 |
| TavernLab-HSsim | github.com/Hanqi-b/TavernLab-HSsim | `d6ca7dcc` | AGPL-3.0-or-later | `bridge-mapped-one-match` | 映射模块 `tavern_bridge.py`（Fireplace 观测 ↔ SoloStone 侧车 req，含 entity-id→card-id 索引）；对照局 heuristic vs mcts 73 决策、winner seat1；KAMIDAI 局 heuristic vs 14m-v3best(CPU) 58 决策、winner seat0，KAMIDAI 侧 0 桥接错误；侧车前向探针加载 24 牌组并返回 actionIndex/value/top；无 `.pt/.onnx/.h5/.pkl` 训练产物 | ① 奥秘/亡语/buff/复制/光环规则差异尚未逐张校准，跨引擎胜率不可与自研引擎直接相减；② CHOOSE/MULLIGAN 选项编码、played 历史、职业映射仍是表面缺口；③ codex 仅经 transport 接入，heuristic/radical/mcts 为内建策略非第三方权重；④ 环境偏差：hearthstone 9.23.0（仓库 pin 9.21.1），Scholomance.xml 需 CRLF→LF 对齐校验和 |

证据落盘：`training/v77/open-eval/curriculum.json` 的 `blockedCandidates`/`weaknessTilt` 块；课程与读取指南见 `training/v77/open-eval/curriculum-rl.json`、`curriculum-notes.md`；克隆与脚本位于 `.tmp/opensource-v77/`。

### 6.1 v7.8 续：规则校准与课程接入（2026-12-21，详见 `docs/v78-open-ai.md`）

- **规则校准**：三端机制覆盖对照 19 行（SoloStone 静态矩阵 + Fireplace 实测一局 + Modern Lab 冒烟）；抽 13 张关键卡覆盖嘲讽/冲锋/突袭/圣盾/吸血/剧毒/潜行/亡语/武器/奥秘/buff/复制/光环。遗留 7 项不一致（M1–M7），其中 **M6 逐卡结算黄金对照未做**，跨引擎胜率不可与自研基线直接相减。产物：`training/v78-open/rule-calibration.json`、`internal-calibration.json`。
- **课程接入**：`curriculum-rl.json` 已由 `training/v78-open/curriculum_controller.mjs` 接入采样层（阶段权重/弱项过采样）与奖励层（困难胜利加成），BC 轨迹配置已暴露；真实对局入口 `train_v78_curriculum.mjs` 跑通 CPU 侧车冒烟。**未接通层**：受保护 V77 训练主循环尚未调用控制器，无 PPO/权重更新。
- **TavernLab 桥接补全**：`tavern_bridge.py` 补 MULLIGAN/CHOICE 阶段透传、本地 played 历史、HERO_xx→职业映射；实测局 52 决策、0 桥接错误、CHOICE=4/MULLIGAN=2。
- **Modern**：换牌自动全留、无累计 played 投影、KAMIDAI 决策回喂桥接未打通（M1/M2/M7）。

## 7. 局限与未完成项

1. round-3 已完成 6/6，每对手 1024 局（≥1000，`sampleSufficient=true`），0 失败；CI 跨 0.5 的对位只判持平。
2. 对局在自研 JS 引擎内；与 HsSim(SabberStone)/Fireplace 的规则口径差未在本批消除，胜率不可与原生对照直接相减。
3. 对手池为内建启发式/搜索策略；第三方开源权重模型本轮仍未接入。Modern oracle 侧车已编译并跑通单局冒烟，尚未接入主循环；Fireplace 已完成观测/动作映射、阶段/played/职业补全与单局 14M 权重对局；逐卡结算黄金对照未做（M6），详见 `docs/v78-open-ai.md`。
4. 14m v3-best 为在途训练快照；后续若更新 acceptedRef，须按同一口径重跑本批 matchup 并追加到 Elo 榜。
5. 未跑对手-vs-对手全矩阵（heuristic-heuristic 仅经 H2H 间接进入 Elo）；控制批公平性未单独验证。
6. 隐藏信息合规：对手手牌仅张数；侧车未读取 truth 手牌/牌库/奥秘 cardId。

## 8. 产物清单与复现命令

| 路径 | 内容 |
| --- | --- |
| `training/v77/open-eval/summary.json` | round-3 主结果（6/6 对手；局数/胜率/Wilson CI/先后手/失败数/决策数）、Elo 块、课程配比、候选证据、局限 |
| `training/v77/open-eval/uct-summary.json` | uct-strong 独立补跑输出（1024 局，已并入 summary） |
| `training/v77/open-eval/curriculum.json` | 训练管线课程配置：对手池（含 Elo/样本/结论）、A/B/C 阶段配比、纳入规则、阻塞候选、未达标项 |
| `training/v77/open-eval/build_elo_round3.py` / `build_curriculum_round3.py` / `merge_uct_round3.py` | 由 summary 固化 `elo-round-3.json`、生成课程快照；uct 补跑并入与重建（可复跑） |
| `training/strength/elo-round-3.json` | round-3 Elo 归档（6/6；节点/H2H/协议/候选/局限） |
| `training/strength/round-index.json` | 榜索引：current=3，rounds=[1,2,3] |
| `training/v77/open-eval/summary-round2.json` / `curriculum-round2.json` / `elo-round-2.json` | round-2 192 局小样本基线归档（勿覆盖） |
| `scripts/v77-open-eval.mjs` | 评测驱动：隐藏信息、双向换边、侧车前向、增量落盘、断点续跑、Elo 重锚 |
| `.tmp/opensource-v77/` | 第三方候选浅克隆、Modern 便携 exe、TavernLab 隔离 venv 与冒烟脚本（AGPL 隔离区，不入发布树） |
| `docs/v78-open-ai.md` | v7.8 第⑤项：跨引擎规则校准、课程控制器接入、弱项对手曲线（基线 1024/对手 + 64 局接线检查点） |
| `training/v78-open/` | 课程控制器/训练入口/校准合并/曲线合并脚本、`rule-calibration.json`、`internal-calibration.json`、`improvement-curve.json`、consumed-config 与 episode 日志 |
| `training/v77/open-eval/v78-wiring-ckpt.json` | v78 接线检查点原始评测：uct-strong/score/greedy 各 64 局，0 失败，Wilson CI（CPU 侧车，种子 772301） |

复现：

```powershell
$env:TEMP='D:\DSH\Future\kamidai\.tmp\t'; $env:TMP='D:\DSH\Future\kamidai\.tmp\t'
$py='D:\DSH\Future\kamidai\.tmp\torch-cuda-venv\Scripts\python.exe'

# round-3 扩样（16 套牌 × 32 局/牌组 × 双向换边；CUDA 侧车 vram-frac 0.15）
node scripts/v77-open-eval.mjs --out summary.json --subjects 14m-v3best `
  --opponents random,greedy,score,mcts,lookahead,uct-strong --decks 16 --games-per-pair 32 --seed-base 771201

# uct-strong 独立补跑（独立输出文件）
node scripts/v77-open-eval.mjs --out uct-summary.json --subjects 14m-v3best --opponents uct-strong `
  --decks 16 --games-per-pair 32 --seed-base 771201

# 固化 Elo round-3 归档与课程快照
& $py training/v77/open-eval/build_elo_round3.py
& $py training/v77/open-eval/build_curriculum_round3.py

# 自测基线（不得破坏）
node --check scripts/v77-open-eval.mjs
node scripts/v75-eval-test.mjs
```

可选参数：`--subjects v65-anchor,14m-v3best`、`--opponents random,greedy,score,mcts,lookahead,uct-strong`、`--games-per-pair`、`--decks`、`--mcts-playouts`、`--device`、`--vram-frac`、`--seed-base`。
