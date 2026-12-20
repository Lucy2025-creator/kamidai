# KAMIDAI v7.7 · 14M 输入/动作表征升级（v2 状态/动作编码）

> 生成时间：2026-12-21（CST）。范围：在独立目录 `training/v77/` 实现新的状态/动作编码与 `V77Net` 模型、数据集构建、训练脚本、单测与吞吐探针。
> 约束：**未改动** `training/v75/scaling/{model14m.py,train14m_full.py,data-scale,result-14m-full-v3.json}`；**未停止** v3 / fast pipeline / 监控；v3 训练期间**未并发启动重型 GPU 训练**，仅做 CPU 冒烟与小批量验证。本目录与并行的 `training/v77/{ablation,l1-root,loop,train}` 互不写对方文件。

## 1. 背景：v1 编码的局限

现有 v75 动作编码仅 15 类 one-hot + 少量标量，缺少：

- 卡牌身份嵌入（手牌 / 双方场面 / 牌库 / 发现 / 候选动作卡）；
- 动作源卡 / 目标卡的身份与侧别（手牌、己方场面、对手场面、英雄）；
- 集合级的手牌 / 场面 / 牌库历史表示，以及位置 / 相邻关系；
- 双方职业、回合、英雄血量/护甲/法力/疲劳/资源等全局上下文的结构化嵌入。

v7.7 的目标是在保留 v75 策略/价值/辅助头的前提下，补齐卡牌 ID 与动作目标/位置表征，并把集合编码从单层池化升级为 **三路 DeepSets + Transformer**。

## 2. 信息边界与 0 泄漏原则

### 2.1 允许进入模型输入的公开观测

| 来源 | 字段 |
| --- | --- |
| `obs.self` | 英雄职业、血量、护甲、当前法力、基础法力、疲劳、手牌数、牌库数、奥秘数、已打出次数；己方场面随从（id/攻/血/冻结/嘲讽/冲锋/突袭/圣盾/吸血/风怒/潜行）；己方手牌（id/费/类型/攻/血）；己方已打出历史 id |
| `obs.opponent`（公开） | 英雄职业、血量、护甲、法力；对手公开场面随从（id/攻/血/旗帜）；对手公开已打出历史 id；手牌数、牌库数、奥秘数 |
| 监督标签 | 胜负（actor 视角）、对手职业类别（后验头目标，**不含完整牌表**） |

### 2.2 禁止进入模型输入（truth，仅离线监督标签，编码路径不读取）

- `truth.opponentDeck` / `opponentHand` / `opponentDeckRemaining` / `opponentPlayed`；
- `obs.opponent.hand`（公开观测中本就不存在；若出现审计报错）；
- 对手隐藏牌库、隐藏手牌、未触发奥秘的具体内容。

### 2.3 审计结论

- 原始覆盖（`.tmp/v75plus-data` 递归扫描）：**117** 个 obs / **117** 个 games，聚合 **175,500** 局、**10,227,843** 决策，与 `training/v75/scaling/data-scale`（117 npz / 10.23M 决策）完全对齐，因此未启用 scaling npz 转换器；
- 构建器逐行调用 `audit_row`：`opponent.hand` 出现行数、禁止字段问题、`truthEncoded` 均记录进 `data-v2/manifest.json` 的 `leakageAudit`；
- 单测 `tests/test_v77.py` 校验：手牌 / 双方场面 / 双方已打出编码 cid 全部来自公开 `obs`，不引用 truth 牌表；train/val 按 `gameId` 经 CRC32 哈希整局不相交（弃用进程盐随机的 Python `hash()`）。

## 3. v2 状态编码（`training/v77/encoding.py`）

### 3.1 全局标量 `global`（16 维，归一化到 ±3）

| 段 | 维度 | 内容 |
| --- | ---: | --- |
| 己方 | 9 | hp/30, 护甲/15, 当前法力/10, 基础法力/10, 疲劳/10, 手牌数/10, 牌库数/30, 奥秘数/5, 已打出次数/5 |
| 对手公开 | 5 | hp/30, 护甲/15, 手牌数/10, 牌库数/30, 奥秘数/5 |
| 上下文 | 2 | 回合/30, 视角（player=0 / opponent=1） |

类别嵌入：`self_class`、`foe_class`（13 职业，各自独立 `Embedding(13, 32)`）。

### 3.2 集合编码（卡牌 ID 嵌入 + 实体标量）

| 集合 | 容量 | 实体内容（cid 之外的特征） | 掩码 |
| --- | ---: | --- | --- |
| 己方场面 `sb` | 14 | 攻/10, 血/10, 8 旗帜（冻结/嘲讽/冲锋/突袭/圣盾/吸血/风怒/潜行） | `sb_mask` |
| 对手场面 `fb` | 14 | 攻/10, 血/10, 8 旗帜 | `fb_mask` |
| 己方手牌 `h` | 12 | 费/10, 是否随从, 攻/10, 血/10 | `h_mask` |
| 己方已打出 `sp` | 24 | 仅 cid 序列 | `sp_mask` |
| 对手公开已打出 `fp` | 24 | 仅 cid 序列 | `fp_mask` |

- 卡牌词表复用 v75 只读快照 `training/v75/net/vocab.json`（`V=8405`，PAD=0, OOV=1, HERO=2, COIN=3）；
- 牌库 / 手牌只给张数与可见手牌，**不编码对手隐藏牌库列表**；
- `bag` 多标签以**稀疏索引**存储：`bag_idx`（≤`BAG_CAP=64` 个公开可见卡牌 cid，padding=0）+ `bag_len`；批次内由 `bag_idx/bag_len` 经 `scatter_` 重建 `[B,V]` 多标签向量。不写 dense `[V]` 大向量，避免 10M 行占用过大内存/磁盘（与 v75 `bagIdx/bagLen` 同口径）。

### 3.3 v2 动作编码（候选动作 ≤ 64）

每个合法动作编码为：

| 字段 | 含义 | 取值 |
| --- | --- | --- |
| `act_type` | 动作类型 ID | END_TURN / HERO_POWER / MINION_ATTACK / HERO_ATTACK / PLAY_CARD / CHOOSE / TRADE_CARD / ACTIVATE_OLD_GOD / OTHER |
| `act_src` | 源卡 cid | 手牌/场面/英雄/无 |
| `act_tgt` | 目标卡 cid | 己方场面/对手场面/英雄/无 |
| `act_src_side` | 源侧别嵌入 | 0 无, 1 手牌, 2 场面, 3 英雄 |
| `act_tgt_side` | 目标侧别嵌入 | 0 无, 1 己方场面, 2 对手场面, 3 英雄 |
| `act_mask` | 合法动作掩码 | 0/1 |

被选动作保存在 `act_idx`；动作超限时优先保留被选动作再截断到 64。

## 4. 模型结构 `V77Net`（`training/v77/model_v77.py`）

### 4.1 卡牌编码器 `CardEncoderV2`

- ID 嵌入 `Embedding(V, dim, padding_idx=0)`；
- 文本袋投影 `Linear(textSlots, dim)`（复用 `cards.npz` 哈希袋）；
- 属性嵌入：类型 / 种族 / 稀有度 / 费用 / 职业，各 16 维，融合 `Linear(5*16, dim)`；
- 三路融合 `Linear(3*dim, dim)` + LayerNorm。

### 4.2 集合编码与更强池化

- 实体 MLP：卡牌表示 + 实体标量 → `Linear(dim+F, dim) → GELU → Linear(dim, dim)`（场面 F=10，手牌 F=4）；
- 每个集合使用 **三路池化** `SetPool`：注意力池化 + 均值池化 + 最大池化，拼接后 `Linear(3*dim, dim)`；空集合最大池化置零，避免 `-1e9` 经线性层放大；
- 全部实体 + 状态 token 进入 **3 层 TransformerEncoder**（pre-LN, GELU, batch_first），最终 LayerNorm；CLS token 与五路池化拼接后由 `state_fuse` 融合为状态表示。

### 4.3 输出头（保留 v75 策略/价值/辅助头）

- **策略头**：类型嵌入 + 源/目标卡牌表示 + 源/目标侧别嵌入 → 动作表示；状态 query 双线性点积 `/√D` + score MLP；非法动作 `-1e9` 掩码；
- **价值头**：`Linear(dim,256) → GELU → Linear(256,1)`，带 0.2 dropout；
- **对手职业后验头**：`Linear(dim, n_classes)`（13 类）；
- **公开卡牌 bag 头**：`Linear(dim, V)` 多标签二分类。

### 4.4 参数量（CPU 探针，dim=288）

| 项 | 数值 |
| --- | ---: |
| 可训练参数 | **11,115,620** |
| 状态维度 | 288 |
| Transformer 层数 / 头数 | 3 / 8 |
| 动作表示维度 | 64 |

> 参数量随 `--dim` 可调；默认 288 落在 14M 量级以下，预留了加深/加宽空间。

## 5. 数据集构建（`training/v77/build_data_v2.py`）

- 输入：`.tmp/v75plus-data/**/obs-N.jsonl`（公开观测 + 合法动作 + 胜负）、`**/games-N.jsonl`（gameId → 胜负/职业），递归扫描根目录与 `w1…w13` 波次子目录；
- 输出：`training/v77/data-v2/shard-*.npz` + `manifest.json`（每片记录来源 obs 文件、行数、局数；编码维度、容量、词表、泄漏审计）；
- **并行流式、内存有界**：按文件分片启动 N 个独立 python worker（默认 3，规避 Windows multiprocessing spawn 不稳定），各自流式读文件，缓冲区达到 `--rows-per-shard`（默认 50,000）即落盘一个互不重叠的分片并释放；协调器等待全部 worker 结束后 `--merge` 汇总最终 manifest；
- **断点可续**：worker 落 `manifest-w{id}.json`，汇总进 `manifest.json` 记录已完成来源；中断重跑自动跳过已完成 obs（`--no-resume` 可强制全新构建）；
- **紧凑 dtype**：cid/类别 int16、`act_idx/bag_len/value` uint8、特征/掩码/global float16；bag 走稀疏 `bag_idx/bag_len`，不写 dense `[V]`；
- 划分：训练/验证按 `gameId` 经 CRC32 哈希整局 holdout，同局决策不跨划分；`dataset.py` 读取全部分片并按局哈希拆分。

## 6. 端到端验证结果（CPU 冒烟，未放量训练）

### 6.1 探针（`result-v77-probe.json`）

| 项 | 数值 |
| --- | ---: |
| 设备 | CPU（`torch 2.15.0+cpu`，4 线程） |
| 批大小 / 迭代 | 64 / 15（warmup 3） |
| 参数量 | 11,115,620 |
| 单批耗时 | 3.04 s |
| 吞吐 | **21.0 samples/s**（CPU，受后台负载影响；冒烟训练实测 16.7–22.0 smp/s） |
| 输出形状 | 策略 `[B,64]`、价值 `[B]`、职业 `[B,13]`、bag `[B,8405]`、状态 `[B,288]` |

### 6.2 冒烟训练曲线（`result-v77-smoke.json`，800 决策 / 16 局，2 epoch，CPU）

| epoch | trainLoss | trainNLL | trainTypeCE | val n | val CE | val Top-1 | val typeCE | val typeTop-1 | val vLL | deckAcc | bagBCE |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 2.4133 | 1.5018 | 0.4324 | 201 | 1.3882 | 0.5771 | 0.3280 | 0.8955 | 0.6937 | 0.4030 | 0.6915 |
| 2 | 2.1410 | 1.2636 | 0.2980 | 201 | 1.2797 | 0.6169 | 0.2489 | 0.9453 | 0.6911 | 0.4030 | 0.6858 |

- 两轮 epoch 内策略 CE / Top-1 / typeCE / typeTop-1 / bagBCE 均下降，价值 vLL 接近二分类基线 0.693；
- deckAcc 受小样本与 13 类限制，放量后再评估；
- 本结果**仅为端到端冒烟**，不代表对局强度；未在 v3 训练期间抢占 GPU 做放量。

## 7. 复现命令

### 7.1 CPU 冒烟（当前已执行，安全不抢 GPU）

```powershell
cd D:\DSH\Future\kamidai
# 1) 构建 v2 小批量数据集（单 worker 取前 2 个 obs 文件，每文件限 400 行；之后 --merge）
python training/v77/build_data_v2.py --worker-id 0 --workers 1 --shards 2 --max-rows 400 --rows-per-shard 100
python training/v77/build_data_v2.py --merge
# 2) CPU 冒烟训练（断点续训 / 早停 / val 分项 / 梯度裁剪内置）
python -m training.v77.train_v77 --epochs 2 --batch 64 --max-shards 2 --val-shards 2 --tag v77-smoke --device cpu
# 3) 单测
python training\v77\tests\test_v77.py
# 4) 吞吐/参数量探针
python -m training.v77.probe_v77 --batch 64 --iters 15
```

### 7.2 v3 结束后放量（watcher 自动接续，provisional 不等待全量）

自动接续由 `scripts/v77-rep-auto-after-v3.ps1` 完成。它每 60s 轮询，**三者同时满足**才启动一次 V77 GPU 放量（**不等全量构建结束**）：

1. v3 trainer 进程（命令行含 `train14m_full.py`）已退出；
2. v3 训练完成：`result-14m-full-v3.json` 标记 `done=true`，或日志出现 `EPOCH 6`；
3. **provisional 就绪**：当前已落盘、可正常 `np.load` 的完整分片满足 `--min-rows 1,500,000` 决策 且 `--min-shards 30`；worker 正在 flush 的半截 `.npz`（`BadZipFile`）自动跳过，下一轮再计入。

达到门槛时，watcher 用 `build_data_v2.py --provisional` 基于当前快照生成 `partial:true / provisional:true` 的 manifest，**立刻启动 GPU 训练**；builder 继续在后台补剩余分片，完成后由协调器 `--merge` 覆盖为全量 manifest，后续可 `--resume 1` 在全量上续训。`--val-shards` 取 `min(6, 实际分片数)`；分片数 < 6 时全部进 val，`train_v77.py` 不会因 `val-shards 6 > 实际分片`崩溃（代码：`if val_shards >= nf: 全部分片进 val`）。

启动时若已有 `weights-v77-full.pt` 则带 `--resume 1` 断点续训；启动后写入 `train-v77-full.pid / train-v77-full.log / train-v77-full.err` 与启动标记 `train-v77-full.launched`，**只启动一次、不抢跑**。

```powershell
cd D:\DSH\Future\kamidai
# 后台启动 watcher（本轮已重启，PID 见 training/v77/watcher-v77-auto.pid）
powershell -File scripts/v77-rep-auto-after-v3.ps1

# 全量构建 v2 数据集（后台低优先级 3 worker，见 scripts/v77-rep-build-data.ps1）
powershell -File scripts/v77-rep-build-data.ps1

# watcher 触发的 GPU 放量训练命令（等价手工执行；val-shards=min(6,nf)）
python -m training.v77.train_v77 --epochs 3 --batch 512 --lr 2e-4 --wd 1e-4 --dropout 0.1 `
  --tag v77-full --device cuda --val-shards 6 --patience 2 --grad-clip 1.0
# 断点续训（中断后重跑同一命令，加 --resume 1）
python -m training.v77.train_v77 --tag v77-full --device cuda --resume 1
```

> watcher 使用 CUDA venv（`.tmp/torch-cuda-venv/Scripts/python.exe`，torch 2.10.0+cu128）跑 `--device cuda`；CPU 冒烟用系统 Python（torch 2.15.0+cpu）。

放量配置（可在命令行覆盖）：

| 超参 | 默认值 | 说明 |
| --- | ---: | --- |
| `--lr` | 2e-4 | AdamW，epoch 余弦 + 前 warmup 步线性升温 |
| `--wd` | 1e-4 | 权重衰减 |
| `--dropout` | 0.1 | 编码器 dropout；价值头固定 0.2 |
| `--grad-clip` | 1.0 | 全局梯度范数裁剪 |
| `--value-weight` / `--deck-weight` / `--bag-weight` | 0.5 / 0.2 / 0.1 | 辅助损失权重 |
| `--patience` | 2 | 早停：val `CE + 0.5·vLL` 连续不改善轮数 |
| `--label-smooth` | 0.0 | 价值标签平滑 |

## 8. 产物路径清单

| 类别 | 路径 |
| --- | --- |
| 编码定义 | `training/v77/encoding.py` |
| 数据集构建 | `training/v77/build_data_v2.py` |
| 模型 | `training/v77/model_v77.py`（`V77Net` / `CardEncoderV2` / `count_params`） |
| 数据加载/批次/指标 | `training/v77/dataset.py` |
| 训练脚本 | `training/v77/train_v77.py` |
| 吞吐探针 | `training/v77/probe_v77.py` |
| 单测 | `training/v77/tests/test_v77.py` |
| v2 数据集 | `training/v77/data-v2/shard-*.npz`、`manifest.json` |
| 全量构建脚本/日志/PID | `scripts/v77-rep-build-data.ps1`、`training/v77/build-data-v2.log/.err`、`build-data-v2.pid` |
| 自动接续 watcher | `scripts/v77-rep-auto-after-v3.ps1`、`training/v77/watcher-v77-auto.log/.err`、`watcher-v77-auto.pid` |
| 放量训练产物 | `training/v77/train-v77-full.log/.err`、`train-v77-full.pid`、`weights-v77-full.pt`、`result-v77-full.json` |
| 探针结果 | `training/v77/result-v77-probe.json` |
| 冒烟结果/权重 | `training/v77/result-v77-smoke.json`、`weights-v77-smoke.pt`、`weights-v77-smoke-best.pt` |
| 本文档 | `docs/v77-representation.md` |

## 9. 未做 / 后续

- **全量 data-v2 构建完成（06:04）**：117 obs / 175,500 局 / 10,227,843 决策，234 个分片落盘完成；`manifest.json` 仍保留 `partial:true / provisional:true`（由 watcher 在构建中生成并覆盖写入），实际 234 分片已齐，训练日志确认 `files=234 totalExamples~10227843 games~175500`。
- **GPU 放量训练已于 06:44 自动启动**：watcher 在 v3 结束（`v3Done=true`）后启动 `--epochs 3 --batch 512 --lr 2e-4 --wd 1e-4 --dropout 0.1 --tag v77-full --device cuda --val-shards 6 --patience 2 --grad-clip 1.0`，PID 30896（wrapper），启动标记 `train-v77-full.launched`；06:48 首个日志：`ep1 step200 loss=1.1848 nll=0.7424 v=0.6325 841 smp/s elapsed=122s`，推算约 3.4h/epoch。**尚无完整 epoch/val，不宣称效果**；中断可 `--resume 1`。
- 牌库 / 发现候选卡 / 相邻站位关系目前以集合掩码与位置嵌入近似，后续可补相邻随从对特征与发现候选卡序列。
- 放量后需补：与 v75 `V75PlusNet` 同数据同划分的 holdout 对照、胜率/L1 复跑、bag 多标签 AP 与职业后验校准。
- v7.7 已把本文档对应产物纳入版本 7.7.0 发布（README / `training/v77-report.md`）；权重/数据大文件不入库，仅保留脚本、摘要与日志指针。
