# v7.3 HearthPilot 跨引擎桥接与真实对局（子任务 A3）

> 范围：把 KAMIDAI/SoloStone 的公开状态编码为 HearthPilot（HP）网络输入，搭建跨引擎回合桥接，
> 并真实运行 KAMIDAI v6.5 部署权重 vs HP（CPU torch，3 个 V6 checkpoint）对局；离线研究。
> 合规：AGPL 源码 / 权重 / 实验宿主全部隔离在 `.tmp/` 与 `third_party/`（git 已忽略），
> 未复制任何 AGPL 代码到 `docs/` 或 `training/`。

## 1. 结论（先说能否接入）

> **更新（v7.3 桥接）**：已按「最佳可行保真度 + 如实标注」跑通路径 A 真实对局，共 **320 局**
> KAMIDAI v6.5 vs HP（掩码特征近似，保真度 B-），统计与接口见
> [`v73-hearthpilot-bridge.md`](v73-hearthpilot-bridge.md)。该批次**不计入 strength / Elo**：
> HP 仍跑在掩码失真输入上，不代表满血 HP 强度。以下阻塞分析描述的事实层缺口依然成立。

**满血强度对手尚未接入；在事实层缺口补齐前，对局胜率不计入 Elo 榜。**

- ✅ 已完成：HP 三个 V6 checkpoint 在 CPU torch 严格加载；Python 侧 pack/前向通路用 HP 原生自对局状态验证通过；
  自研「SoloStone 公开观测 → HP 模型行」编码器；长驻 JSONL 桥接服务；独立 `.tmp` 宿主跑通跨引擎完整对局循环。
- ❌ 未完成（满血口径）：HP 原生状态由其 .NET 宿主内部事实层（FairFacts / FairBotState）生成，
  SoloStone 公开观测存在**不可在本离线 subtask 内补齐**的状态缺口；两个引擎均无现成跨引擎策略钩子。
  在缺口补齐前跑出来的 HP 分数是在失真输入上得到的，**不能作为 HP 真实判断，不计胜率、不进 Elo**。

判定状态：**桥接可跑通（B- 保真度），满血接入仍阻塞**，附 blocker、尝试方案与证据见第 4 节。

## 2. 交付物与代码路径

| 用途 | 路径 |
| --- | --- |
| 公开状态编码器（自研，SoloStone 观测 → HP 模型行） | `scripts/v73-hearthpilot-encoder.py` |
| 长驻 HP 推理桥接服务（stdin/stdout JSONL，CPU torch） | `scripts/v73-hearthpilot-bridge.py` |
| 加载 / 参考前向 / 编码前向 / 真实 obs 前向 / 桥接 E2E 验证 | `scripts/v73-hearthpilot-verify.py` |
| 验证证据（报告） | `training/v73/hearthpilot/encoding_report.json` |
| 汇总结论（对局统计 / 合规 / 局限） | `training/v73/hearthpilot/summary.json` |

输入 / 输出协议（bridge）：

- 请求：`{"op":"decide","slot":0,"turn":4,"playerId":1,"obs":<BenchObservation>,"legal":[<LegalTask>]}`
- 响应：`{"index":int,"scores":[float...],"value":float,"numActions":int,"model":str,"errors":[],"maskedChannels":[...]}`

编码器兼容两种 SoloStone 观测 schema：HsBench ModelBridge 的 CamelCase（`Self/Opponent`、`HeroId`、`Hp`…）
与 v71 训练观测流的小写（`self/opponent`、`heroClass`、`hp`、`played`…）。

## 3. 已验证事实（证据来自 `encoding_report.json`）

### 3.1 Checkpoint 加载（CPU，weights_only 官方路径，严格 `load_state_dict`）

| checkpoint | 大小 | 词表 | 参数 | 重建 |
| --- | --- | --- | --- | --- |
| `hearthpilot-r12-eotv3-18k.pt` | 52.19 MB | 11084 | 10,762,637 | ✅ |
| `hearthpilot-r12a-eotv3-mild-18k.pt` | 52.19 MB | 11084 | 10,762,637 | ✅ |
| `hearthpilot-v6-3722-baseline.pt` | 52.17 MB | 11076 | 10,760,589 | ✅ |

配置对齐：`dense_dim=128`、`tok_attr_dim=44`、`max_comp=6`、`event_delta_dim=6`、`arch_version=3`；
前两个 `eot_mask_version=3 / mask_eot_dead_features=true`，第三个 `history_mode=full / eot_mask_version=1`。

### 3.2 前向验证（有限性 + 形状，非真实对局判断）

- **HP 原生状态参考前向**：24 步（取自 `.tmp/hp-out/selfplay-100.jsonl`），经上游 `encode_state` 组装模型行后前向，
  价值 logit 与策略分数全部有限；动作数 1–11、token 数 8–28。
- **编码器合成局面前向**：3 个 checkpoint 各 1 个代表性 SoloStone 局面，前向有限，4 个合法动作、8 个 token。
- **真实 SoloStone 局面前向**：取 v71 obs 流 `obs-b0000000.jsonl` 的一条真实局面（己方 3 随从 / 3 手牌，敌方 3 随从），
  3 个 checkpoint 编码前向全部有限，11 个 token、4 个占位合法动作。
- **桥接 E2E**：起长驻 bridge 子进程，3 个 slot 各回 1 条 `decide` 响应，结构完整、`errors=[]`。

### 3.3 CPU 前向耗时（单决策，24 核机器，未占用 SoloStone 100M 后台）

| 集合 | 决策数 | 均值 ms | 中位数 ms | 最大 ms |
| --- | --- | --- | --- | --- |
| HP 原生参考前向 | 24 | 336.99 | 236.14 | 1183.41 |
| 编码器合成局面 | 3 | 820.59 | 308.48 | 2057.99 |
| 真实 SoloStone 局面 | 3 | 329.52 | 222.44 | 647.18 |

> 说明：CPU 单决策约 0.12–0.65 s（中位数 ~0.22 s）。这是模型前向本身的成本；
> 真实对局还需叠加引擎推进、动作枚举与桥接往返。耗时样本量小，仅作量级参考，不据此外推局均耗时。

## 4. 为何不能作为完整对手接入（blocker / 尝试方案 / 证据）

### Blocker 1：HP 输入事实层在 HP 引擎内部，SoloStone 公开观测补不齐

HP 模型行（`Dense128 / Tokens(44 attrs) / Events(6 delta) / Components`）由上游 .NET 宿主
`AutoStoneWorker.EncodeAutoState` 基于 `FairFacts / FairBotState` 生成，消费的内部事实包括：
随从/手牌的**死亡反击、战斗呐喊、法术派系、冲锋/突袭、组件分组**；双方**疲劳、过载、尸体、冻结、免疫、就绪标记**；
**时序历史、aura、任务/职业进度、C'Thun/雕琢/灌注/尸体召唤**；以及**己方牌库剩余身份**与**历史打出记录**。

SoloStone 的公开观测（`BenchObserver` / v71 obs）只暴露：双方英雄血/甲/法力、场面随从（攻击/血/嘲讽/盾/吸血/剧毒/风怒/复生/潜行）、
己方手牌（费用/类型/攻/血）、武器、手牌/牌库/奥秘张数；v71 流额外带 `played` 历史与 `charge/rush/frozen`。
下表为通道对照（✅ 可映射 / 🟡 部分 / ❌ 掩码）：

| HP 通道 | SoloStone 观测 | 状态 |
| --- | --- | --- |
| 英雄血/甲/法力、场面攻/血/嘲讽/盾/吸血/剧毒/风怒/复生/潜行、武器值、双方手牌/牌库/奥秘张数、职业 one-hot | `Self/Opponent` 对应字段 | ✅ |
| 随从冲锋/突袭、冻结、历史打出 `played` | v71 obs 流有；HsBench `BenchObserver` 裁剪掉 | 🟡 取决于观测来源 |
| 死亡反击 / 战斗呐喊 / 法术派系 / has-parts / 组件分组（modular/assemble/old-god/enchantment/stored-spell/held-minion/creator） | 观测无 | ❌ |
| 疲劳 / 过载 / 尸体 / 免疫 / 就绪标记 / 时序历史 / aura / 任务进度 / 职业进度 | 观测无 | ❌ |
| 己方牌库剩余 cardId 列表 | 仅 `DeckCount`，无身份 | ❌ |
| 事件流（ev_src/ev_tgt/ev_meta(5)/ev_delta(6)） | 公开观测无法重建 | ❌（bridge 阶段置空历史） |

在这些通道置零的状态上前向，HP 策略头看到的是**失真局面**；其分数/选中动作不能代表 HP 真实强弱。
把上述内部事实层从 HP .NET 移植到独立宿主，是一项独立的大工程，不在本离线 subtask 范围内。

### Blocker 2：两个引擎都没有现成的跨引擎策略钩子

- **HP FasterStone 宿主**：`autostone-rollout` 的己方/对手策略只支持 `self / v5 / v6fast / gpu`（HP 自身模型）。
  KAMIDAI v6.5 是 JS 侧 20 维 logistic 回归 vModel + 连招搜索，HP 宿主没有外部 JS/节点策略接入点。
- **SoloStone HsBench**：对手策略由 `BenchRunner.MakePolicy` 内置（`random/greedy/score/mcts/model`）；
  `ModelBridge` 长驻 Node 子进程**只服务己方策略**。要把 HP 作为对手策略，需要新增一个调用 Python HP 桥接的策略类，
  但 `third_party/SoloStone` 共享 C# 源码按约束不得修改；另起独立 .tmp 宿主引用 `HsBench.dll` 复刻对局循环虽可行，
  仍受 Blocker 1 制约（HP 策略跑在失真输入上），产出的对局不具评测效力。

### Blocker 3：动作表示与词表对齐未在真实对局复核

HP 动作以**token 指针 + 组件分组 + 位置/选择**描述；SoloStone 合法动作只给 `sourceId/targetId/chooseOne`。
编码器按 cardId 回查 token 下标，对变形随从、选择分支、地标/神器/old-god 等动作的指针映射尚不完备；
HP checkpoint 词表为 Hearthstone cardId 索引（11084 / 11076），未知 id 落 0。规则版本、动作枚举与 HP 原生是否一致，
需在 HP 引擎内真实对局复核——当前离线环境无法完成。

### 已尝试 / 已排除的方案

1. **HP 宿主内自对局**：v72 已跑 HP gpu vs HP gpu（50/100、100 局 54/46，平均 18.29 回合 / 91 决策）。
   这是 HP 内部对照，**不是** KAMIDAI vs HP，不能用于跨引擎胜率。
2. **SoloStone 引擎推进 + HP 对手策略**：受 Blocker 2 限制，无现成钩子；新增独立宿主受 Blocker 1 限制。
3. **Python 侧按公开观测重写 HP 快照编码器**：原型已完成（第 2 节），但仅覆盖可得通道；缺失通道按 Blocker 1 掩码，
   前向只作连通性/有限性验证。

## 5. 对局统计（诚实记录）

> 桥接批次（B- 保真度）明细见 [`v73-hearthpilot-bridge.md`](v73-hearthpilot-bridge.md) 第 2 节；
> 下表说明其口径与不计入 Elo 的原因。

| 指标 | 值 | 说明 |
| --- | --- | --- |
| 桥接真实对局局数 | **320**（r12 全量 256 + r12a 32 + v6 32） | 完整起手 / 回合 / 终局 / 胜负循环；B- 掩码保真度 |
| 胜 / 负 / 平 | 315 / 5 / 0 | 掩码 HP 代理上的口径，**不代表满血 HP 强弱** |
| 胜率 / 95% CI | 0.9844，CI [0.9640, 0.9933] | 仅工程连通性口径；样本与保真度均不足以排名 |
| 局均回合 / 决策数 | 16.59 / 54.45 | 见 bridge 文档第 2.1 节 |
| 决策错误数 | 引擎层 0；HP 桥接回退贪心 5 | 5 次为超时 / 异常回退贪心，未中止对局 |
| HP 权重版本 | `r12-eotv3-18k` / `r12a-eotv3-mild-18k` / `v6-3722-baseline` | 见 3.1 |
| KAMIDAI 模型版本 | v6.5（`v65-final`，20 维 vModel，`training/v72/versions/v6.5.json`） | 对局一方 |
| 是否计入 Elo 榜 | **否** | HP 输入掩码、未走上游策略预处理；不得声称击败满血 HP |

## 6. AGPL 合规隔离

- **源码**：`third_party/external-ai/amazingambundance-HearthPilot/`（AGPL-3.0-or-later），`.gitignore` 已忽略，不入库、不进发布产物。
- **权重**：`.tmp/hp-checkpoints/`（3 个 `.pt`，约 52 MB 各），`.gitignore` 已忽略。
- **实验宿主 / 原始对局**：`.tmp/hp-out/`（HP 自对局 jsonl），`.gitignore` 已忽略；未复制到 `docs/` 或 `training/`。
- **自研产物**：`training/v73/hearthpilot/`（报告与汇总）与 `scripts/v73-hearthpilot-*.py` 只含自研代码、配置与结果；
  运行时按路径引用第三方 `train_autostone.py`，未拷贝其源码。
- **未触碰**：`third_party/SoloStone` 共享 C# 源码；`src/v5/expert-weights.js`、`scripts/v71-hsbench-model.mjs`、
  `monitor/strength.*`、`training/v73/{strength,deckpool,train,opensource}` 均未修改。
- **未执行**：`git commit / push`；SoloStone 100M 后台（`scripts/v72-solo-persist.mjs`，pid 37588）未停止。

## 7. 后续要满足什么才能真正接入（供 strength / Elo 评估排期）

1. **独立实验宿主**：在 `.tmp/` 新建引用 SoloStone `SabberStoneCore` 的宿主，复刻 `BenchGame.Play` 对局循环，
   新增 HP 策略类经长驻 Python 子进程/JSONL 调 HP 前向；不改动共享 SoloStone C# 源码。
2. **补齐 HP 事实层**：把死亡反击/战斗呐喊/法术派系/冲锋/组件分组/疲劳/过载/尸体/就绪/历史事件等，
   从引擎内部事实暴露到观测；编码器对齐 HP 原生 `FairFacts` 字段语义，并用 HP 自对局快照做逐字段回归比对。
3. **接入上游策略预处理**：复用 `prepare_policy_rows` / EOT dead-feature 掩码（`eot_mask_version=3`），
   保证策略分数与 HP 训练/服务路径一致；当前前向未走该路径，分数不具评测效力。
4. **动作枚举对齐**：在 HP 引擎内复核合法动作集合、token 指针、选择分支与位置编码；建立动作级一致性校验。
5. **达标对局量**：上述闭环后，按 100–300 局起步、尽量 ≥1000 局跑 KAMIDAI v6.5 vs HP（分 checkpoint、先后手换边），
   记录胜负/回合/决策/错误/耗时与 Wilson 95% CI，再写入 strength 报告与 Elo 榜。

## 8. 改动文件清单

新增（自研）：

- `scripts/v73-hearthpilot-encoder.py`
- `scripts/v73-hearthpilot-bridge.py`
- `scripts/v73-hearthpilot-verify.py`
- `training/v73/hearthpilot/encoding_report.json`
- `training/v73/hearthpilot/summary.json`
- `docs/v73-hearthpilot.md`（本文件）

未修改（约束清单）：`src/v5/**`、`scripts/v71-hsbench-model.mjs`、`monitor/strength.*`、
`training/v73/{strength,deckpool,train,opensource}`、`third_party/SoloStone/**`、`third_party/external-ai/**`。
