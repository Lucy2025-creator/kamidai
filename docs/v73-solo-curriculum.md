# KAMIDAI v7.3 · SoloStone 隐藏信息训练课程配比说明（B3）

> 范围：HsSim `hidden` 模式新增 `score` / `mcts` 公开信息策略；v73 编排器课程配比与牌组池；独立目录验收；安全切换方案。
> 运行基线（未受干扰）：pid 37588，`scripts/v72-solo-persist.mjs --resume --processes 3 --workers 4 --batch 2000`，二进制 `.tmp/hssim-opt`，目录 `training/v71/solo/`。
> 验收产物：`training/v73/solo/{validation,equivalence,leakage-check,mix-design,change-manifest}.json`。

## 1. 课程配比（新旧对比）

### 1.1 v72（当前运行中）

批次级调度：`batchIndex % 4 === 3 → random`，其余 `greedy`。

| 策略 | 批次占比 | 说明 |
|---|---:|---|
| greedy | 75% | 启发式打分，不克隆局面、不搜索 |
| random | 25% | 确定性 PRNG 选合法动作 |
| score | 0% | — |
| mcts | 0% | — |

### 1.2 v73 阶段课程（本交付，未执行切流，100M 目标）

配比与切换点集中在编排器 `PHASES` 数据结构（账本 `mix.phases` / `mix-design.json` 可复核）：

| phase | 名称 | 局数窗口 | random | score | mcts | greedy | hp | openai | league |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| 0 | `warmup` | 0 – 1M | 10.0% | 36.0% | 27.0% | 27.0% | 0 | 0 | 0 |
| 1 | `internal-strong-ai` | 1M – 30M | 0.0% | 40.0% | 30.0% | 30.0% | 0 | 0 | 0 |
| 2 | `external-ramp` | 30M – 60M | 0.0% | 18.0% | 16.0% | 16.0% | 35.0% | 15.0% | 0 |
| 3 | `selfplay-challenge` | 60M – 100M | 0.0% | 0.0% | 0.0% | 0.0% | 35.0% | 15.0% | 50.0% |

- **phase 0 warmup**：极早期热身，random ≤10%；热身结束 random=0，此后不再出现。
- **phase 1 内部强 AI**：主力 score/mcts/greedy（40/30/30）；自对弈/league 由 JS 侧编排对接，HsSim hidden 批次策略名不含 league。
- **phase 2 external-ramp**：内部 AI 保留对照，逐步引入外部开源 AI（HP 优先，`openai` 为其他已适配开源 AI 备选）；random 始终为 0。
- **phase 3 selfplay-challenge**：**50% 自对弈**（我方权重/历史最强 checkpoint 池 League，隐藏信息确定化 + 自对弈样本回流训练）+ **50% 对外挑战**（HearthPilot 为主，其他已适配开源 AI 为辅）。
- 切换点局数：热身 `SS_WARMUP_GAMES=1M`；外部引入 `SS_RAMP_GAMES=30M`；自对弈/挑战 `SS_CHALLENGE_GAMES=60M`；目标 `SS_TARGET=100M`。
- 单策略验收：`--policy greedy|random|score|mcts` 直接固定策略（探针/回归用）。

调度为确定性批次级分配（整数乘除哈希打散权重档），同 `batchIndex` 多次计算结果一致，不依赖运行时随机；seed 区间仍按 `nextSeed` 顺序分配，可断点续跑。

### 1.3 桥接状态（hp / league / openai 显式 blocked，未伪造对局）

三类外部/自对弈对手在适配器未交付前一律 **blocked**：配比槽位保留，但不派发该类对局、不伪造样本；blocked 阶段若无可派发对手，自动回退 phase 1 内部阶段，`ledger.phase.fallbackCount` 记录回退次数。

| 桥接 | 含义 | 接口 | 当前状态 |
|---|---|---|---|
| `hp` | HearthPilot 对外挑战 | JSONL / 子进程策略（A3 待交付） | blocked |
| `league` | 我方权重/历史最强 checkpoint 池自对弈（确定化 + 样本回流） | JS 侧 checkpoint 池对接（B1 训练侧，待交付） | blocked |
| `openai` | 其他已适配开源 AI 策略 | 策略适配器（待交付） | blocked |

- 验收口径：`mix-design.json → simulation` 记录 `hpDispatched/leagueDispatched/openaiDispatched=0`、`hpBlocked=true`；`validation.json` 验收项 `hpBlockedNoDispatch` 复核该约束。
- 接入步骤（对应适配器交付后）：挂载适配器到 `cfg.bridges.<key>.adapter`，置 `SS_HP_BRIDGE / SS_LEAGUE_BRIDGE / SS_OPENAI_BRIDGE=ready` 后编排器才进入对应阶段；在此之前任何报告不得声称已切 HP / 已跑 league 自对弈。

### 1.4 mix 调度模拟（50,000 批 / 100M 局，见 `mix-design.json`）

全量排程模拟（blocked 期间外部/league 对局 0 派发，回退内部阶段）：

| 阶段窗口 | greedy | random | score | mcts | hp | openai | league |
|---|---:|---:|---:|---:|---:|---:|---:|
| phase 0 热身（0–1M，500 批） | 27.2% | 9.6% | 36.6% | 26.6% | 0 | 0 | 0 |
| phase 1 内部（1M–30M，14,500 批） | 30.0% | 0.0% | 40.0% | 30.0% | 0 | 0 | 0 |
| phase 2 外部引入（30M–60M，15,000 批）* | 32.0% | 0.0% | 36.0% | 32.0% | 0 | 0 | 0 |
| phase 3 自对弈+挑战（60M–100M，20,000 批）* | 0.0% | 0.0% | 0.0% | 0.0% | 0 | 0 | 0 |

\* phase 2/3 窗口在桥接 blocked 期间回退 phase 1；表内为回退后的内部派发比例，目标配比（hp 0.35 / openai 0.15 / league 0.50）保留在 `phases[*].opponents`，适配器 ready 后按权重派发。

## 2. 策略实现与隐藏信息合规

### 2.1 策略清单（`third_party/SoloStone/sim/HsSim/HiddenPolicies.cs`，新增）

| 策略 | 实现 | 预算 |
|---|---|---|
| `greedy` | 既有启发式打分（斩杀优先 → 出牌价值 → 有利交换 → 打脸 → 技能），未改动 | 无克隆/搜索 |
| `random` | 既有 SplitMix64 PRNG 选合法动作，未改动 | — |
| `score` | 1-ply：每个合法动作克隆局面，`Simulation.Process` 推进后按公开信息盘面评分选最优 | 每动作 1 次克隆 |
| `mcts` | 轻量 UCT：根节点合法动作 → 每 playout 克隆 + 贪心 rollout → 公开信息启发式归一化回传；选平均 Q 最高动作 | Playouts=8，Depth=6，UCB1 系数 1.414 |

### 2.2 公开信息访问边界（与 `HiddenObserver` 同一口径）

策略代码只读取：

- 双方场面随从（攻击/生命/嘲讽/冲锋/突袭/圣盾/吸血/风怒/潜行等公开标签）；
- 双方英雄血量、护甲、武器（攻击力/耐久）、当前法力、疲劳；
- 双方手牌**张数**、牌库**张数**、奥秘**数量**与触发计数；
- 己方手牌完整列表；双方已打出牌公开历史。

**禁止访问**（代码审查 + 泄漏扫描双重确认）：对手手牌 cardId、对手牌库 cardId/牌序、对手奥秘 cardId。克隆体（`CloneExact`）是引擎前向模拟所需的机械拷贝，其携带的对手隐藏区域不被策略代码读取。

### 2.3 接入点（改动）

- `HiddenRunner.cs`：决策 `switch` 新增 `score` / `mcts` 分支；`greedy`/`random`/`first` 分支原样保留。
- `Program.cs`：CLI `hidden` 与 `serve` 批量协议的策略白名单加入 `score` / `mcts`；`batch`/`sim`/`goldens`/`fuzz`/`replay` 路径未改动。

### 2.4 监督信号与逐局结果（详见 `docs/v73-solo-obs-supervision.md`）

- 每条决策记录补 `actionIndex` / `chosenAction` / `legalActions`：候选动作与所选动作一一对应，供 BC/策略监督；动作 cardId 只来自己方手牌或公开实体。
- 逐局轻量结果行 `games/games-<batchId>.jsonl`：`gameId/seed/winner/winnerSide/turns/actions/ourClass/oppClass/ourDeckId/policy/obsCount/obsStep`；对手牌组 id 仅落 truth companion `games-truth/`，公开流不含 `oppDeckId`。
- 抽样：`obsRatio`（默认 0.15，局级）+ `obsStep`（默认 20，决策步长）；逐局结果行全量落盘。批次级缓冲落盘，不阻塞对局。
- 验收：100 局 / 6,089 条观测，`actionMatch 6089/6089`，公开流无 `oppDeckId`，truth 100 行与局数对齐（`supervision.json`，`supervisionPass=true`）。

## 3. 牌组池与职业覆盖

### 3.1 默认牌组（24 套，均在独立探针中 failures=0）

| 职业 | 牌组 id | 来源 |
|---|---|---|
| Mage | `mage`, `mage-frost`, `proof-mage`, `pool-pilot-mage-v1` | LocalDecks.All / 引擎夹具 |
| Warrior | `warrior`, `warrior-control`, `proof-warrior`, `standard-batch-1-1` | LocalDecks.All / 引擎夹具 |
| Priest | `priest`, `priest-combo` | LocalDecks.All |
| Paladin | `paladin`, `paladin-control`, `pool-pilot-paladin-v1` | LocalDecks.All / 引擎夹具 |
| Rogue | `core-2026-1`, `core-2026-2`, `core-2026-3`, `core-2026-4`, `core-reprints-1`, `core-reprints-2` | 引擎夹具 |
| Druid | `standard-spike1-druid` | 引擎夹具 |
| Warlock | `standard-batch-1-2` | 引擎夹具（跨职业压力语料） |
| Death Knight | `death-knight-v1-rainbow`, `death-knight-v1-frost`, `death-knight-v1-unholy` | 引擎夹具 |

### 3.2 职业覆盖与缺口

- 当前 HsSim 快照可解析并跑通：**Warrior、Rogue、Paladin、Druid、Warlock、Mage、Priest、Death Knight（8 职业）**。
- **未入池**：Shaman、Hunter、Demon Hunter。对应 `test-standard-batch-2-*` 夹具在本快照无法解析（探针 failures=2/局，0 决策），不强行纳入；待引擎补充职业牌组后再加入。
- 注：`core-2026` / `core-reprints` / `standard-batch-1` 为引擎自带跨职业压力夹具，并非职业 meta 牌表；其英雄职业以 `Simulation.Deck` 分支为准（见 `mix-design.json` 的 `heroClass` 标注）。

### 3.3 DECK_DB 候选池（11 职业经典可用牌组，JS 引擎侧）

- 来源：`src/v5/deck-db.js` 的 `env`（天梯环境 41 套）+ `pro`（职业赛事 15 套），共 **56 套，覆盖全部 11 职业**（druid/shaman/rogue/warrior/demonhunter/warlock/mage/priest/deathknight/paladin/hunter）；逐套清单见 `mix-design.json → deckDbPool.byClass`。
- **当前不进 HsSim hidden 批次**：DECK_DB 为 JS 引擎牌组（`hs_` 前缀卡表），HsSim hidden 路径按 `LocalDeck`/引擎夹具解析，不能直接加载 `hs_` 卡表；标记 `engineReady=false`。
- 纳入真实批次的前置条件：引擎侧补可解析职业牌组（或提供卡表导入/桥接适配器）；在此之前该池仅作 JS 引擎自对弈/评测候选，不写入 hidden 训练流。
- 隐藏信息边界不变：候选池只参与牌组侧公开展示；对手手牌/牌库/奥秘 cardId 仍不进入观测与训练流，truth 单列 `deck-truth/`。

## 4. 验收结果（独立目录 `.tmp/v73-solo-test/`，独立二进制 `.tmp/hssim-v73/`）

环境：Windows，.NET SDK 10.0.402，验收 worker=2，与运行中管线同机共享 CPU；样本口径：决策=actions 之和，局面=turns 之和。

### 4.1 等价性（v72 `.tmp/hssim-opt` vs v73 `.tmp/hssim-v73`，同 seed 0..199）

| 策略 | 局数 | 逐局结果 | 决策 | 局面 | 胜方 1/2 | failures |
|---|---:|---|---:|---:|---|---:|
| greedy | 200 | **exactMatch（0 不一致）** | 12,122 | 3,116 | 118 / 82 | 0 |
| random | 200 | **exactMatch（0 不一致）** | 20,841 | 5,414 | 104 / 96 | 0 |

- 记录文件逐字节哈希一致（greedy/random 两组）。
- 结论：`greedy`/`random` 行为相对 v72 未发生统计或顺序变化；新增 `score`/`mcts` 不影响既有分支。

### 4.2 泄漏检查（观测记录扫描，对手侧字段白名单）

| 策略 | 扫描记录数 | 对手手牌卡牌 | 对手牌库列表 | 对手奥秘 id | 未白名单字段 | 违规 |
|---|---:|---:|---:|---:|---:|---:|
| greedy | 12,122 | 0 | 0 | 0 | 0 | 0 |
| random | 20,841 | 0 | 0 | 0 | 0 | 0 |
| score | 15,680 | 0 | 0 | 0 | 0 | 0 |
| mcts | 20,940 | 0 | 0 | 0 | 0 | 0 |

合计 **69,583** 条观测记录，**0 泄漏**。对手侧仅出现 `heroClass/heroName/hp/armor/mana/baseMana/fatigue/handCount/deckCount/secretCount/secretsFired/weapon/board/quests/locations/played` 公开字段。

### 4.3 性能（200 局，worker=2，24 套牌组池，共享机器）

| 策略 | 局/秒 | 决策/局 | 局面/局 | failures | 备注 |
|---|---:|---:|---:|---:|---|
| greedy | 19.393 | 60.61 | 15.58 | 0 | 基线 |
| random | 13.203 | 104.20 | 27.07 | 0 | 局长最长 |
| score | 3.791 | 78.40 | 20.30 | 0 | 每动作 1 次克隆 |
| mcts | 1.711 | 104.70 | 46.30 | 0 | 8 playout × 6 步 rollout |

> 吞吐为共享机器、worker=2 小批实测，随机器负载波动（同批 gps 区间见 `validation.json → performance`）；决策/局面密度跨批次稳定。

**生产提示**：`mcts` 单局成本最高。若 100M 目标吞吐不达标，优先手段：下调 `SS_W_MCTS`（如 0.30→0.15–0.20）、降低 `HiddenMctsPolicy.Playouts/Depth`，或在 worker 数上调后复测；`score` 成本中等，可保持 0.40 权重。所有权重均可经环境变量覆盖，无需改代码。

### 4.4 旧管线未受干扰复查

| 时点 | running | cumGames | failures | gps |
|---|---|---:|---:|---:|
| 验收前 | true | 41,853,000 | 0 | 1628.7 |
| 验收后 | true | 42,201,000 | 0 | 1477.0 |

- 未停止/重启 pid 37588 及其 3 个 HsSim 子进程；未写 `training/v71/solo/state.json|ledger.json|status.json`；未覆盖 `.tmp/hssim-opt`。
- 验收使用独立 `SS_SOLO_DIR=.tmp/v73-solo-test/`、独立二进制 `.tmp/hssim-v73/`、独立 seed 区间（0 起小批）。

## 5. 安全切换方案（本次不执行，供 Organizer 决策）

原则：不丢累计局数、不重做 seed、不破坏当前 `state.json`。

1. **记录当前 checkpoint**（切流前只读）：读取 `training/v71/solo/state.json`，记录 `cumGames / nextSeed / batches.length / lastBatchId`；当前快照约为 `cumGames=39,081,000, nextSeed=39,081,001`（以切流瞬间实时值为准）。
2. **优雅停止旧编排器**：向 pid 37588 发 `SIGTERM`（编排器 `stopHandlers` 置 `stopping`，跑完当前 wave 后落盘 `state.json/status.json/ledger.json`，向子槽位发 `quit` 并退出）。**不要直接 kill -9**，避免最后一批 state 未落盘。确认 3 个 HsSim 子进程退出后再进入下一步。
3. **新编排器续跑**：用 v73 编排器指向同一 state 目录续跑，例如：
   ```powershell
   $env:SS_SOLO_DIR='D:\DSH\Future\kamidai\training\v71\solo'
   node scripts/v73-solo-persist.mjs --resume --processes 3 --workers 4 --batch 2000
   ```
   - `--resume` 读取既有 `state.json`，沿用 `nextSeed` 继续分配，不重置 seed、不清零累计；
   - 新 state 写入 `mixVersion=v73-1`、`mix`（热身/权重/牌组）、`switchPoint`；旧 `greedy/random` 分项保留，新增 `score/mcts` 分项；
   - 若希望 v73 先跑独立目录对照，可设 `SS_SOLO_DIR=training/v73/solo`，稳定后再按第 6 步合并口径。
4. **切换点写入 ledger**：在新 ledger 的 `switchPoint` 记录 `from=v72-solo-persist`、`legacyDir`、`switchedAt`（ISO 时间）、切换时 `checkpoint`（nextSeed/lastBatchId/completedBatches）、旧管线 `policyBreakdown` 快照。
5. **patch 更新**：把本次 C#/JS 改动并入 `third_party/SoloStone-kamidai.patch`（重建命令见 §7）；新脚本 `scripts/v73-solo-*.mjs` 随仓库一并提交。
6. **口径合并（独立目录情形）**：若 v73 跑在 `training/v73/solo`，合并时按 `historicalGames + newGames` 口径累加；`policyBreakdown` 按键名相加（`greedy/random/score/mcts`），seed 区间取两目录 `nextSeed` 互不重叠的记录；obs/deck 分片路径在合并报告中分别列示。truth 单列目录不参与训练流。

回退：停止 v73 编排器后，用 v72 命令（`scripts/v72-solo-persist.mjs --resume`）指向同一目录即可回到旧配比；v73 新增的 state 字段向后兼容读取，不影响 v72 编排器解析。

## 6. 账本口径与兼容性

- state schema：`1 → 2 → 3`；新增 `mixVersion / mix / switchPoint / phase / bridges`；`mix.phases` 为四阶段配比结构；`policyBreakdown` 新增 `score / mcts / hp / openai / league` 键，缺省补零。
- 记账字段：`phaseGames`（逐阶段累计局数，键为阶段 id）、`switchPoints`（阶段切换点 `id/name/atGames/switchedAt/reason`）、`hpBlocked`（HP 桥接 blocked 布尔）；均落 `ledger.json`，可与 `mix-design.json → schedule` 复核。
- 历史基线 `HISTORICAL`（v6.7，32,000 局）口径不变；`decisionSamples / positionSamples / deckSamples` 计算公式与 v71/v72 一致。
- obs 流：仍删除 `truth` 字段后按 `obsStep` 抽样；deck-obs 剥离 `truthOppDeck`，真值单列 `deck-truth/`。训练消费者解析格式不变。
- 兼容说明：v72 旧账本没有 `score/mcts` 分项，合并时按 0 处理；v73 读取旧 state 会补齐空分项。

## 7. 改动文件清单与 patch 重建

### 7.1 C#（`third_party/SoloStone/sim/HsSim/`）

| 文件 | 类型 | 说明 |
|---|---|---|
| `HiddenPolicies.cs` | 新增 | `HiddenBoardEval` / `HiddenScorePolicy` / `HiddenMctsPolicy`（公开信息评分、1-ply、轻量 MCTS） |
| `HiddenRunner.cs` | 修改 | 决策 switch 接入 `score`/`mcts`；合规文案更新 |
| `Program.cs` | 修改 | CLI `hidden` 与 `serve` 协议策略白名单加入 `score`/`mcts` |

### 7.2 JavaScript（`scripts/`）

| 文件 | 类型 | 说明 |
|---|---|---|
| `v73-solo-persist.mjs` | 新增 | v73 常驻编排器（课程配比、牌组池、账本/切换点、续跑） |
| `v73-solo-validate.mjs` | 新增 | 等价/泄漏/性能/mix/旧管线复查 harness |

### 7.3 patch 重建

- 基线副本：`.tmp/SoloStone-orig`（历史快照另见 `.tmp/sspatch/a`、`.tmp/sspatch/b`）；当前源码：`third_party/SoloStone`。
- 重建命令：
  ```powershell
  git diff --no-index -p .tmp/SoloStone-orig third_party/SoloStone > third_party/SoloStone-kamidai.patch
  ```
- 结构化清单：`training/v73/solo/change-manifest.json`（含每个 hunk 摘要、合规边界、未触碰清单）。
- 许可：仅使用 SoloStone/HsSim 既有 OSS 与本次自写策略；未引入 AGPL 第三方代码。

## 8. 局限与后续

- `score` 为单层前瞻，不做多步搜索；斩杀判断只覆盖攻击/打脸线，直伤法术斩杀依赖出牌分值。
- `mcts` 未做后验确定化（determinization）与跨局面节点共享；估值为公开信息启发式，非完整隐藏信息博弈求解；预算偏轻量以保护 gps。
- 牌组池中引擎夹具为压力语料，职业覆盖受引擎快照限制；Shaman/Hunter/Demon Hunter 待引擎补牌组后纳入。
- 性能数字为共享机器、worker=2 小批实测；生产 worker=3/4 下的 gps 需在切流后复测，据此再调 `mcts` 权重与预算。
- 本次未改动模型权重、专家权重、评测脚本与其他子智能体目录；未执行 git commit/push。
