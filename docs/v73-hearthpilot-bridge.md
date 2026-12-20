# v7.3 HearthPilot 跨引擎桥接：真实对局报告（子任务 A3）

> 配套阻塞分析见 [`v73-hearthpilot.md`](v73-hearthpilot.md)。本文件记录**已跑通的跨引擎真实对局**、
> 保真度口径、统计结果与预留的桥接服务接口。
> 合规：AGPL 源码 / 权重 / 实验宿主 / 原始对局 jsonl 全部隔离在 `.tmp/` 与 `third_party/`（git 已忽略），
> `docs/` 与 `training/` 仅含自研代码、配置与聚合结果。

## 1. 结论（先说口径与可比性）

- **已跑通完整对局循环**：起手（mulligan）→ 回合循环（双方合法动作枚举与推进）→ 终局 → 胜负记录，
  共 **320 局** KAMIDAI v6.5 vs HearthPilot（r12 全量 256 局，r12a / v6 各 32 局子集）。
- **路径 A 落地**：独立 `.tmp` 实验宿主复用 SoloStone `SabberStoneCore` 引擎推进对局；
  KAMIDAI 侧走现有 `ModelBridge → Node 子进程`（v6.5 权重）；HP 侧新写 `HpPolicy`，
  经长驻 Python 桥接服务（CPU torch）逐决策前向。
- **保真度等级 B-（公开观测掩码，非满血 HP）**：HP 缺失事实层按 `0 / unknown` 掩码，未走上游
  `prepare_policy_rows` / EOT dead-feature 掩码，事件历史置空。**0.9844 胜率不是「KAMIDAI 击败满血 HP」的结论**，
  只反映本桥接工程口径下、掩码特征近似模型上的对局表现；不得据此写入 strength 榜单或 Elo。

## 2. 对局统计

### 2.1 总体（3 个 checkpoint 合并，320 局）

| 指标 | 值 |
| --- | --- |
| 真实对局局数 | **320** |
| 胜 / 负 / 平 | 315 / 5 / 0 |
| 胜率 | 0.9844 |
| Wilson 95% CI | **[0.9640, 0.9933]** |
| KAMIDAI 先手（seat1） | 159 / 160，CI [0.9655, 0.9989] |
| KAMIDAI 后手（seat2） | 156 / 160，CI [0.9375, 0.9902] |
| 局均回合 | 16.59 |
| 局均决策数 | 54.45 |
| 单决策平均耗时（双方合计口径） | 42.85 ms |
| HP 决策总数 | 7490 |
| HP 桥接失败 / 回退贪心 | 5 |
| 引擎层对局崩溃 / 中止 | 0 |
| HP 加权平均价值 logit | -0.6750 |

### 2.2 分 checkpoint

| checkpoint | 牌池 | 局数 | 胜-负-平 | 胜率 | Wilson 95% CI | 局均回合 | 局均决策 | 决策 ms | HP 决策 | HP 失败 | HP 价值 | 墙钟 s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `hearthpilot-r12-eotv3-18k.pt` | 8 套全量 | 256 | 251-5-0 | 0.9805 | [0.9551, 0.9916] | 16.36 | 52.80 | 31.34 | 5737 | 5 | -0.7677 | 425.3 |
| `hearthpilot-r12a-eotv3-mild-18k.pt` | 4 套子集 | 32 | 32-0-0 | 1.0000 | [0.8928, 1.0000] | 17.84 | 62.22 | 87.65 | 912 | 0 | -0.5184 | 186.8 |
| `hearthpilot-v6-3722-baseline.pt` | 4 套子集 | 32 | 32-0-0 | 1.0000 | [0.8928, 1.0000] | 17.25 | 59.94 | 90.17 | 841 | 0 | -0.2126 | 169.1 |

> 注意：r12a / v6 仅用 4 套牌（mage, warrior, paladin, priest），r12 用 8 套；**三者牌池不一致**，
> HP 价值 logit 的横向对比仅作方向性参考，不构成 checkpoint 强度排名。
> 逐局原始 jsonl（git 忽略，AGPL 隔离）：
> `.tmp/hp-v73-out/games-r12.jsonl`、`games-r12b.jsonl`、`games-r12a.jsonl`、`games-v6.jsonl`；
> 聚合结果：`training/v73/hearthpilot/summary.json`。

### 2.3 50 牌组镜像对局（阶段性样本，staged）

> 完整结构化结果：`training/v73/hearthpilot/summary-50deck.json`；逐局 jsonl：
> `.tmp/hp-v73-out/games-50deck.jsonl`（git 忽略，AGPL 隔离）。

- **牌组口径**：合并 `training/v73/deckpool/decks.json` 与 `data/decks/solo-decks.json`（去重后 50 套清单），
  引擎 Build() 预校验后 **57 套可玩**（43 套 deckpool + 6 套 solo + 8 套内置补足），1 套 33 张牌组
  引擎不兼容已记录到 sidecar；不足 30 张的清单用已核实中立补牌补足到 30（记录在案，见 summary `incompatibleDecks`）。
- **对局方式**：镜像对局（双方同牌组）、双向换边、隐藏信息协议、HP 为当前桥接策略（r12 checkpoint）。
- **样本分级**：每套 40 局（20 局 × 2 换边），属 **staged 阶段性样本**（阈值 20–199 局）；
  **未达 complete 标准**（每套 ≥200 局），CI 偏宽，达标判定以 complete 样本为准。

| 指标 | 值 |
| --- | --- |
| 真实对局局数 | **2280**（57 套 × 40 局） |
| 胜 / 负 / 平 | 2110 / 170 / 0 |
| 胜率 | 0.9254 |
| Wilson 95% CI | **[0.9139, 0.9355]** |
| KAMIDAI 先手 | 1085 / 1140，WR 0.9518，CI [0.9377, 0.9627] |
| KAMIDAI 后手 | 1025 / 1140，WR 0.8991，CI [0.8803, 0.9153] |
| 局均回合 | 17.59 |
| 局均决策数 | 69.86 |
| HP 决策总数 | 75345 |
| HP 桥接失败 / 回退贪心 | 0 |
| 引擎层对局崩溃 / 中止 | 0 |
| HP 加权平均价值 logit | -0.6729 |

**达标判定（staged 口径，仅供阶段性参考）**

- 整体：WR 0.9254 ≥ 0.75 且 CI 下界 0.9139 > 0.70 → **整体通过**；
- 分牌组：57 套全部为正胜率（WR > 0.5），57 套 CI 下界 > 0.5；
- 最弱套牌 `ext_npc_npc-rogue-burn`：27/40，WR 0.68，CI [0.52, 0.80]（正胜率但 CI 下界刚过 0.5）；
- **未达标项**：无任何一套达到 complete 样本量（≥200 局）；本批为阶段性结果。
  后台续跑 `games-50deck-b2.jsonl`（每套补到 ≥200 局）进行中，完成后用 summary 内 `continuation.reaggregateCommand`
  合并两份 jsonl 复算 complete 口径；SoloStone 100M 后台训练未停止。

### 2.4 结果怎么读（诚实标注）

- HP 策略头在**掩码失真输入**上做选择：死亡反击 / 战斗呐喊 / 法术派系 / 组件分组 / 疲劳 / 过载 / 尸体 /
  冻结 / 免疫 / 就绪标记 / 时序历史 / aura / 任务进度 / 己方牌库剩余身份 / 事件流均不可得，对应通道置零。
- 未接入上游 `prepare_policy_rows` 与 EOT dead-feature 掩码（`eot_mask_version=3`），策略分数与 HP 训练 / 服务路径不一致。
- 5 次 HP 失败为桥接异常 / 超时后回退 `GreedyPolicy` 的决策；引擎层无对局中止。
- HP 平均价值 logit 为负，与其对局失利方向一致；但该价值头同样跑在掩码输入上，不能当作满血 HP 的局面判断。

### 2.5 M1 理解指标对照探针

- 参照口径：`training/milestones/mega-44.json`（recognition：top1/top5/confidence/entropy；
  structure：keyCardRecall/curveMatch/comboRecall；winrate：分牌组胜率与 Wilson CI）。
- **HP 后验不可得**：HP checkpoint 经桥接仅回传 policy scores 与 value_logit，不输出牌组身份后验，
  也无信念/结构头。因此 HP 侧**无法计算识别与结构指标**，本轮只做**行为探针**（胜率/回合/决策），
  不编造 HP 识别/结构数值。
- 公平对比的前提：HP 侧暴露后验，或在同口径离线轨迹上重放；在此之前不引用 HP 识别/结构数值。
  结构化记录见 `summary-50deck.json.m1Probe`。

## 3. 桥接架构（路径 A）

```
                ┌──────────────────────────── 独立 .tmp 实验宿主 ───────────────────────────┐
                │  HpBridgeHost.exe（编译本地 harness 源码 + 只读链接 plugin 源码，不改共享树） │
                │                                                                            │
   SoloStone 引擎 │  BenchGame.Play(deckA, deckB, seed, seat, policyA, policyB)             │
   推进对局循环  │   ├─ KAMIDAI 侧: ModelPolicy(ModelBridge) → Node 子进程 v6.5 权重          │
                │   └─ HP 侧: HpPolicy → Python 长驻子进程 v73-hearthpilot-bridge.py        │
                └────────────────────────────────────────────────────────────────────────┘
```

> 宿主装配：`.tmp/hp-v73-host/` 仅引用已编译的 `SabberStoneCore.dll`；`LocalDecks.cs` 等
> plugin 源码以只读 `Link` 方式并入本程序集（与 `.tmp/v73-deckpool` 相同的已验证模式），
> 未改动 `third_party/SoloStone/**` 共享源码。

- 调度复刻 SoloStone `BenchRunner`：牌组对双向换边，seat1 A=KAMIDAI/B=HP，seat2 A=HP/B=KAMIDAI；
  逐局记录 `winner / turns / decisions / decisionMs / failure / hpDecisions / hpFailures / hpAvgValue`。
- KAMIDAI 侧完全复用现有 `ModelBridge`（`scripts/v71-hsbench-model.mjs`，v6.5 权重），未改动其逻辑。
- HP 侧 `HpPolicy` 每步：`BenchObserver.Build(self)` 构造公开观测 + 合法任务列表 → JSONL 发给 Python →
  解析 `index`；超时 15s 或异常回退贪心并计 `hpFailures`。
- 引擎 / 观测 / 策略边界与合规：HP 侧只读公开观测（己方手牌 + 双方公开场面），不枚举对手手牌 / 牌库内容、
  不读对手奥秘 cardId。

## 4. 预留桥接服务接口（供 SoloStone hidden / 训练管线「HP 为主」配比）

### 4.1 已实现：子进程 + JSONL（stdin/stdout，UTF-8 无 BOM，每行一个 JSON）

启动（每个 worker 一个长驻进程）：

```
python scripts/v73-hearthpilot-bridge.py --checkpoint <pt-path> [--checkpoint <pt2> ...] [--device cpu]
# 环境: HP_TORCH_THREADS / OMP_NUM_THREADS / MKL_NUM_THREADS（默认 4）
```

请求（控制）：

```json
{"op": "ping"}
{"op": "reload", "slot": 0, "path": "<pt-path>"}
```

请求（决策）：

```json
{
  "op": "decide", "slot": 0, "turn": 4, "playerId": 1,
  "obs": { "Self": { "...": "BenchObservation 侧" }, "Opponent": { "...": "..." } },
  "legal": [ { "type": "PLAY_CARD", "sourceId": "...", "sourceName": "...",
               "targetId": null, "targetName": null, "chooseOne": null } ]
}
```

响应：

```json
{
  "index": 2, "scores": [0.1, -0.4, 0.9], "value": -0.62,
  "numActions": 3, "model": "hearthpilot-r12-eotv3-18k.pt",
  "errors": [], "maskedChannels": ["...缺失通道清单..."]
}
```

调用方约定：

- `index` 必须裁剪到合法动作范围；越界 / 空响应 / 超时回退本地贪心策略并计失败。
- `maskedChannels` 随响应回传，调用方在记录 / 报告中标注该决策为掩码保真度，不可当作满血 HP 决策。
- 多 checkpoint 用 `slot` 区分；`reload` 可热切换权重。

### 4.2 预留：HTTP / gRPC 封装（当前未实现）

100M 后段若需要跨进程 / 跨机的「HP 为主」对局配比，可在同一 `BridgeService.decide()` 外包一层
HTTP（如 FastAPI `POST /decide`，请求 / 响应与上面 JSONL 同构），或 gRPC 流式决策。
**当前未实现 HTTP 的原因**：训练 / 评估管线为单机子进程本地调用，JSONL 子进程已满足；
HTTP 封装属部署层工作，待配比调度明确跨机需求后再加。封装时须保留：掩码清单回传、超时回退、
checkpoint slot 路由与线程数上限。

### 4.3 接入 hidden / 训练管线时的前置条件

1. 补齐 HP 事实层（见 `v73-hearthpilot.md` Blocker 1），使编码器输入接近 `FairFacts` 原生语义；
2. 接入上游 `prepare_policy_rows` / EOT dead-feature 掩码，对齐 HP 训练 / 服务前向；
3. 在 HP 引擎内复核动作枚举、token 指针、选择分支与位置编码一致性；
4. 闭环后按 100–300 局起步、尽量 ≥1000 局跑分 checkpoint、先后手换边对局，再计入 strength / Elo。

## 5. AGPL 合规隔离

- **源码**：`third_party/external-ai/amazingambundance-HearthPilot/`（AGPL-3.0-or-later），`.gitignore` 已忽略；
  Python 桥接运行时按 `sys.path` 路径引用 `train_autostone.py`，未拷贝其源码到自研目录。
- **权重**：`.tmp/hp-checkpoints/`（3 个 `.pt`），`.gitignore` 已忽略。
- **实验宿主 / 原始对局**：`.tmp/hp-v73-host/`（独立 .NET 宿主源码与产物）、`.tmp/hp-v73-out/`（逐局 jsonl 与日志），
  `.gitignore` 已忽略；未复制到 `docs/` 或 `training/`。
- **自研产物（可入库）**：`scripts/v73-hearthpilot-{encoder,bridge,verify,aggregate,aggregate-decks,deck-manifest}.py`、
  `training/v73/hearthpilot/summary.json`、`training/v73/hearthpilot/summary-50deck.json`、
  `docs/v73-hearthpilot-borrowables.md`、本文件。
- **未触碰**：`third_party/SoloStone/**` 共享 C# 源码；`src/v5/**`、`scripts/v71-hsbench-model.mjs`、
  `monitor/strength.*`、`training/v73/{strength,deckpool,train,opensource}`。
- **未执行**：`git commit / push`；SoloStone 100M 后台训练进程未停止。

## 6. 改动文件清单

新增（自研，可入库）：

- `scripts/v73-hearthpilot-encoder.py`（公开观测 → HP 模型行编码器）
- `scripts/v73-hearthpilot-bridge.py`（长驻 JSONL HP 推理服务）
- `scripts/v73-hearthpilot-verify.py`（加载 / 前向 / E2E 验证）
- `scripts/v73-hearthpilot-aggregate.py`（逐局 jsonl → summary.json，含 Wilson CI）
- `scripts/v73-hearthpilot-aggregate-decks.py`（50 牌组分组统计 / 达标判定 / M1 探针）
- `scripts/v73-hearthpilot-deck-manifest.py`（deckpool + solo 清单合并去重）
- `training/v73/hearthpilot/encoding_report.json`（前向验证证据）
- `training/v73/hearthpilot/summary.json`（320 局批次统计 / 保真度 / 合规）
- `training/v73/hearthpilot/summary-50deck.json`（57 套 staged 对局 / 分牌组 CI / 达标判定 / 验证记录 / M1 探针）
- `docs/v73-hearthpilot-borrowables.md`（HP 设计借鉴点，源码事实 vs 推测）
- `docs/v73-hearthpilot-bridge.md`（本文件）

隔离在 `.tmp/`（git 忽略）：`hp-v73-host/` 独立宿主、`hp-v73-out/` 原始对局与日志、`hp-checkpoints/` 权重。
