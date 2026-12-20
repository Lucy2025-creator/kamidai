# v7.3 HearthPilot 可借鉴点梳理（源码事实 vs 推测）

> 目的：基于对 HearthPilot（AGPL-3.0-or-later，隔离在 `third_party/external-ai/`，git 忽略）
> 源码的阅读，逐项列出可借鉴的设计、落到本项目的具体文件/字段/接口、当前实现状态与局限。
>
> **证据等级**（每条均标注）：
> - **【事实】**：在本 checkout 源码中直接读到对应符号 / 字段 / 配置 / 调用，给出路径与文件名证据。
> - **【推测·待验证】**：上游文档或命名暗示、但本 checkout 源码未直接证实；落地前必须二次核实。
>
> 合规：本文不复制 AGPL 源码片段；HP 权重 / 宿主 / 原始对局留在 `.tmp/` 与 `third_party/`。
> 本项目当前对抗口径见 [`v73-hearthpilot-bridge.md`](v73-hearthpilot-bridge.md)，HP 侧为掩码保真度 B-，
> 下列借鉴点不代表「已复现满血 HP 强度」。

## 0. 对照基线：本项目 v6.5 现状（供「落地状态」列参照）

证据：`training/v72/versions/v6.5.json`（meta / v65 / unknownOpponentEval）。

- 策略：20 维逻辑回归 `vModel`（权重 `w`、偏置 `bias`，分组 `hand/loc/quest/secret/heroCard/deck/meta`），
  外挂连招搜索 `searchPolicy = expert.js searchBestAction`，depth 2 / width 28。
- 训练：SoloStone 隐藏信息协议自对弈累积；meta 记录 4 代、48,150 局、874,478 样本；
  对手手牌 / 牌库 / 英雄牌 / 奥秘身份不入特征。
- 已有评估：致命解（lethal）、赌博决策（gamble）、起手留牌（mulligan）、信念识别（belief，
  12 样本 top1 0.333 / top3 0.5）。
- 缺口：无卡牌语义嵌入、无 Transformer 状态编码、无联合价值/策略双头、无事件历史编码、
  推理为单进程 JS 调用、未做死特征掩码与全知裁判对照。

## 1. 借鉴点清单

### 1.1 卡牌文本语义嵌入（card_text_emb_256）

- **【事实】** HP 模型有语义嵌入分支：`sem_dim=256`，`sem_emb`（词表嵌入）+ `sem_proj`（投影），
  前向中 `sem = F.embedding(ids, self.sem_emb)` 后经 `sem_proj` 参与卡片表征。
  证据：`third_party/external-ai/amazingambundance-HearthPilot/exp/train_autostone.py`
  - `AutoConfig.sem_dim / emb_dim`（配置 dataclass）；
  - `sem_emb` / `sem_proj` 定义与 `embed_card` 语义分支；
  - `init_legacy_embeddings` 词表扩容路径。
- **【事实】** 嵌入向量由 OpenAI 兼容嵌入接口离线构建，产物 `card_text_emb_256.json`，
  默认模型 `text-embedding-v4`，并对未知奥秘 / 古神进度 / 尸体池等全局计数器写显式提示词。
  证据：`exp/build_v82_embeddings.py`（`DEFAULT_OUT`、`DEFAULT_BASE_URL`、`DEFAULT_MODEL`、
  `EXPLICIT_PROMPTS`、`COSINE_PAIRS` 校验）。
- **落地到本项目**：
  - 字段层：在 vModel 之外新增卡片语义查表（cardId → 256 维向量），接入状态编码；
  - 文件：`scripts/v73-hearthpilot-encoder.py`（观测编码参照）、新增嵌入资产目录（入库仅向量/词表，不含 AGPL）；
  - 接口：与现有 20 维手工特征拼接，供后续策略/价值头读取。
- **当前状态**：**未实现**。v6.5 仅用分组 one-hot / 计数特征，无文本语义。
- **局限 / 消融**：嵌入依赖外部嵌入服务与卡牌文本覆盖；新词表需重算向量。建议先做消融：
  「手工特征 vs 手工+语义嵌入」在同批自对弈对局上比较胜率与信念识别 top1/top5。

### 1.2 状态编码三段式：Dense128 / Tokens / Events

- **【事实】** HP 状态编码由三段构成，证据：`exp/train_autostone.py`
  - **Dense128**：`dense_features(state)` 取 `state["Dense128"]`（arch v3 `dense_dim=128`），
    前向 `dense = (batch["dense"] - dense_mean) / dense_std` 做标准化；
  - **Tokens**：场面/手牌令牌序列 `tok_ids / tok_zone / tok_slot / tok_attrs`（`tok_attr_dim=44`），
    加 zone / slot 位置嵌入后进入 Transformer `state_blocks`；
  - **Events**：事件历史流 `EVENT_FIELDS = ev_src / ev_tgt / ev_meta(5) / ev_delta(6)`，
    由 `history_blocks` 编码为 memory，供状态块交叉注意力。
  - 编组：`STATE_FIELDS`、`pack_states`、`pad_fields`、`encode_history`。
- **落地到本项目**：
  - 把现有扁平观测拆成「全局稠密向量 + 区域令牌序列 + 事件历史」三层；
  - 文件：观测构造在 SoloStone 侧 `BenchObserver`（宿主 `.tmp/hp-v73-host/`），编码映射在
    `scripts/v73-hearthpilot-encoder.py`；后续训练管线复用同一字段口径；
  - 事件流需在对局推进时落盘 `ev_src/ev_tgt/ev_meta/ev_delta`（当前桥接把事件历史置空，见 bridge 文档 2.3）。
- **当前状态**：**部分实现**。桥接编码器已产出 dense / token 行；事件历史通道掩码置空，
  未接入上游 `prepare_policy_rows` 与历史编码。
- **局限 / 消融**：三段编码显著增加参数量与 CPU 推理开销；在 CPU-only 训练下需控制
  `state_layers / history_layers / max_events`。消融对照：仅 dense vs dense+tokens vs 全量。

### 1.3 策略-价值联合双头（含可选全知裁判）

- **【事实】** HP 同一 backbone 出策略头与价值头：
  - 策略头：`pol_act / pol_head1 / pol_head2`，以状态表征 + 动作信息（`act_info/act_ids/act_flags`）
    对合法动作打分；
  - 价值头：`value_head` 序列（LayerNorm → Dropout → Linear → GELU → Linear → 3 输出），
    三输出为 `value_logit / aux_hp_diff / aux_turns_left`（见 `forward_game_trajectory` 输出解包）；
  - 全知裁判：`use_omniscient_critic` 时挂 `priv_critic`（读取 `priv_hand/priv_deck/priv_counts` 私有字段），
    与公开策略头分离。
  证据：`exp/train_autostone.py`（头定义、`forward_game_trajectory`、`auxiliary_loss`、`delta_aux_loss`）。
- **落地到本项目**：
  - 接口：策略头输出动作分数数组；价值头输出局面胜率（及可选辅助回归目标）；
  - 文件：现有 `vModel` 为纯策略回归，价值信号来自连招搜索胜负；后续可在训练管线加共享 backbone + 双头；
  - 隐藏信息边界：裁判可读私有字段仅作训练对照，策略头不得读对手手牌/牌库（对齐本项目隐藏信息协议）。
- **当前状态**：**未实现**联合双头。v6.5 价值由搜索 rollout 胜负估计，无独立价值头；
  全知裁判对照缺失。
- **局限 / 消融**：双头联合训练需平衡策略熵与价值回归权重；辅助头（血量差/剩余回合）为
  辅助正则，不应替代主胜负标签。消融：纯策略 vs 策略+价值 vs 策略+价值+辅助头。

### 1.4 轨迹数据行为克隆 + 辅助监督

- **【事实】** HP 训练入口 `train_bc`：在录制轨迹（`encode_trajectory`）上做行为克隆，
  策略 BC 损失 + 价值 BCE + 辅助损失（`auxiliary_loss` 平滑 L1：血量差、剩余回合；
  `delta_aux_loss` 事件 delta），余弦退火学习率，训练/验证按 held-out seed 切分。
  证据：`exp/train_autostone.py`（`train_bc`、`bc_policy`、`validate_bc`、`lr_scheduler.CosineAnnealingLR`）。
- **【事实】** 另有 PPO 风格离线脚本 `exp/train_v7_ppo.py`（策略 logits + value 头、minibatch 切分、
  held-out 流），以及元网络 / 时钟头 / 回合树等辅助训练脚本。
- **落地到本项目**：
  - 复用 SoloStone 自对弈轨迹落盘，按 seed 分 train/val；
  - 目标：主标签为对局胜负（价值头）+ 示范动作（策略头）；辅助头预测血量差/剩余回合；
  - 文件：训练管线 `training/v73/train/` 与自对弈持久化脚本（`scripts/v72-solo-persist.mjs`）。
- **当前状态**：**部分实现**。本项目已有自对弈样本累积与代际胜率门禁，但未做轨迹 BC 联合训练、
  未挂辅助回归头。
- **局限 / 消融**：BC 易收敛到示范策略分布；需配合自对弈迭代维持强度。上游 `train_v7_ppo` 是否
  做在线自博弈 league，**【推测·待验证】**：本 checkout 只见离线轨迹加载（`iter_games(dirs, weights)`），
  未读到实时对手池采样闭环，落地前需核实。

### 1.5 推理服务化：长度前缀 TCP + 批组合并 + 热重载

- **【事实】** HP 提供独立推理服务 `exp/autostone_gpu_server.py`：
  - 协议：长度前缀帧（`FRAME_HEADER.pack(len(payload)) + payload`），本地 TCP 127.0.0.1；
  - RPC：`control_rpc(port, op, **fields)`，JSON 载荷首字节标记类型，支持 reload 等控制操作；
  - 批处理：按 `batch_key=(model, vocab_size, cfg, tag406_id, global_strip_ids, eot_strip_ids, opcode)`
    分组入队，worker 线程合并同批前向；
  - 热重载：reload 须保持 slot 词表与协议缓存一致（`Reload must preserve the slot vocabulary and protocol cached by C# clients`）；
  - 客户端：C# `AutoStoneGpuClient.cs` 配套调用。
- **落地到本项目**：
  - 现状：本项目桥接为**子进程 JSONL**（stdin/stdout，UTF-8 无 BOM，每行一 JSON），
    接口见 `scripts/v73-hearthpilot-bridge.py` 与 bridge 文档第 4 节；
  - 可借鉴：把「按 batch_key 合并前向」「权重热重载保词表一致」「控制/决策分离」搬到服务层；
  - 预留：HTTP `POST /decide`（请求/响应与 JSONL 同构）或 gRPC 流式，供 100M 后段「HP 为主」配比。
- **当前状态**：**部分实现**。子进程长驻 + 多 slot + reload 已具备；TCP 帧协议 / 批组合并 /
  HTTP 封装**未实现**（原因：单机本地子进程已满足，跨机需求明确后再加）。
- **局限 / 消融**：服务化引入进程间序列化与调度开销；CPU 场景下批大小需按线程数上限调参。

### 1.6 推理提速：图缓存 / 桶批 / eager 打包 / 原生校验

- **【事实】** `exp/autostone_fast_inference.py` 记录了提速设计：
  - CUDA graph 缓存（`_CACHE / _STABLE_CACHE`，图数量/字节/事件上限）；
  - 桶批：`_BATCH_BUCKETS=(4,16,32,64,128)`、`_WIDTH_BUCKETS=(32,64)`、历史桶 `_HISTORY_BUCKETS`；
  - eager 打包 `pack_eager_batch`：按字段布局一次性拼 batch 张量；
  - 原生校验 `try_pack`（`autostone_native_validate`），不可用时回退 Python 打包。
- **落地到本项目**：
  - CPU-only 不适用 CUDA graph，但**桶批思想**可借鉴：按动作数 / 令牌宽度分桶合并前向，减少小批开销；
  - 打包层与模型层分离，便于替换后端；
  - 文件：推理服务封装层（待建），编码侧复用 `encoder.py` 输出的行结构。
- **当前状态**：**未实现**。当前逐决策前向，无批合并 / 分桶 / 缓存。
- **局限 / 消融**：分桶引入少量padding 计算；需按实测决策耗时（ms）与吞吐权衡桶粒度。

### 1.7 多牌组画像 / 标准卡组池

- **【事实】** HP 客户端支持多牌组 / 多模型画像解析：`client/profiles.py`
  （`list_profiles`、`resolve_profile_config`，全局配置与 active profile 合并，向后兼容扁平 config）。
- **【推测·待验证】** 任务背景提到「52 套标准卡组」；本 checkout 源码**未硬编码 52 套**，
  卡组池更可能来自 facts 数据或外部导入。具体套数、构成与版本归属需在 facts / 客户端配置中二次核实，
  不在本文当作事实引用。
- **落地到本项目**：
  - 牌组库：`training/v73/deckpool/decks.json` + `data/decks/solo-decks.json`（本轮合并 50 套，
    11 职业覆盖，见 `.tmp/hp-v73-out/deck-manifest.json`）；
  - 画像：评估时按牌组分组统计胜率 / CI（本轮 `summary-50deck.json` 口径）；
  - 接口：牌组清单 `{id, hero, cards, source}`，供自对弈抽样与评测复用。
- **当前状态**：**部分实现**。固定牌组清单与分牌组统计已具备；画像级策略/模型切换未做。
- **局限 / 消融**：跨牌组泛化需保留 holdout / 未见牌组评估（对齐 v6.5 `unknownOpponentEval` 口径）。

### 1.8 隐藏信息协议与死特征掩码（EOT dead-feature mask）

- **【事实】** HP 区分公开字段与私有字段：`PRIVATE_FIELDS = priv_hand / priv_deck / priv_counts`，
  仅全知裁判可见；公开策略行不含私有手牌/牌库身份。
- **【事实】** 有死特征 / 终局掩码机制：`mask_eot_dead_features`、`eot_mask_version(1/2/3)`、
  `mask_eot_dead_features_row`、`strip_global_dead_tags_row`、`GLOBAL_DEAD_COUNTER_TAGS_V3`、
  `EOT_DEAD_TURN_TAGS`；对不再变化的全局计数器 / 终局特征做剥离或置零。
  证据：`exp/train_autostone.py`（配置项、行级掩码函数、常量清单）。
- **落地到本项目**：
  - 隐藏信息边界：策略特征禁止对手手牌 / 牌库 / 英雄牌 / 奥秘 cardId（本项目 v6.5 已遵守）；
  - 死特征掩码：对局后期对不再变化的计数器通道做置零/剥离，避免模型记住静态槽位；
  - 文件：编码器 `encoder.py` 掩码通道清单；训练管线特征归一化。
- **当前状态**：**部分实现**。隐藏信息协议已遵守；死特征 / EOT 掩码**未接入**（本轮桥接缺失
  通道清单见 bridge 文档 2.3 与 `summary-50deck.json.fidelity.missingFeatures`）。
- **局限 / 消融**：掩码口径必须与训练一致，否则服务前向与训练分布失配；建议在编码器单测中
  固化「私有字段不进公开行」「死特征被剥离」两类断言。

## 2. 已核实事实 vs 推测·待验证 汇总

| 主题 | 证据等级 | 出处 |
| --- | --- | --- |
| 语义嵌入 256 维（sem_emb/sem_proj） | 【事实】 | `exp/train_autostone.py` |
| 嵌入向量离线由嵌入 API 构建，产物 card_text_emb_256.json | 【事实】 | `exp/build_v82_embeddings.py` |
| Dense128 / Tokens / Events 三段编码与字段名 | 【事实】 | `exp/train_autostone.py`（STATE/EVENT_FIELDS、pack_states） |
| 策略-价值双头 + 可选全知裁判 + 三个价值/辅助输出 | 【事实】 | `exp/train_autostone.py`（头定义、forward_game_trajectory） |
| 轨迹 BC 训练 + 辅助损失 + 余弦退火 + held-out 切分 | 【事实】 | `exp/train_autostone.py`（train_bc） |
| 长度前缀 TCP 推理服务、batch_key 合并、热重载保词表 | 【事实】 | `exp/autostone_gpu_server.py` |
| 图缓存 / 桶批 / eager 打包 / 原生校验 | 【事实】 | `exp/autostone_fast_inference.py` |
| 多牌组画像解析 | 【事实】 | `client/profiles.py` |
| 私有字段与死特征 / EOT 掩码机制 | 【事实】 | `exp/train_autostone.py`（PRIVATE_FIELDS、mask/strip 函数） |
| 「52 套标准卡组」具体数量与构成 | 【推测·待验证】 | 本 checkout 未硬编码，需查 facts / 客户端配置 |
| 在线自博弈 league / 对手池闭环 | 【推测·待验证】 | 只见离线轨迹加载，未见实时对手采样闭环 |
| 各头消融胜率 / 强度排名 | 【不引用】 | 本项目未复现 HP 训练，不编造 HP 内部指标 |

## 3. 与本轮评测的衔接

- 本轮 50 牌组镜像对局结果（整体 / 分牌组胜率、Wilson CI、达标判定、缺失特征、失败计数）见
  `training/v73/hearthpilot/summary-50deck.json`；对局口径与保真度标注见
  `docs/v73-hearthpilot-bridge.md`。
- 上述借鉴点中，**可直接迁移到自研管线的优先级**：
  1. 死特征 / 私有字段掩码固化为编码器断言（低成本、对齐隐藏信息协议）；
  2. 事件历史通道补齐（ev_src/ev_tgt/ev_meta/ev_delta）；
  3. 共享 backbone + 策略/价值双头；
  4. 卡牌语义嵌入（依赖嵌入服务与向量资产）；
  5. 推理批组合并 / 服务化（部署层，待跨机需求明确）。
- 再次声明：HP 侧在本桥接中为掩码保真度 B-，本文梳理的是**设计借鉴**，不构成对 HP 满血强度、
  Elo 或胜率的对比结论。
