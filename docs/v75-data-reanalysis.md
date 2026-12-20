# v7.5 可学习数据管线与 GPU 批量 Reanalysis

> 独立目录实现，不修改在途 fast pipeline（`scripts/v74-fast-pipeline.mjs`、`training/v74/live-policy/`、`training/v71/solo/`、`third_party/SoloStone/`、`assistant-desktop/`、`src/`），不停止任何后台进程。

## 1. 概览

v7.5 把“可学习数据落盘”与“GPU 批量 reanalysis”拆成两条可复跑链路：

1. **数据落盘增强**：调用 HsSim `hidden` 生成带标签对局，逐局面落盘公开状态 / 合法动作 / 所选动作 / 胜负 / 回合 / 牌组；truth（对手牌库、手牌、剩余牌、奥秘身份）严格分离，0 泄漏审计。
2. **GPU 批量 Reanalysis**：CUDA torch 小网络对历史带标签对局做三轮预算递增（1 / 16 / 32）的策略 visit 分布 + 价值目标重估，批量训练并在留出集评测 Top-1、策略 CE、价值 logloss、Top-1 行为一致率与 bootstrap 95%CI，导出可回灌在线产局 / JS 消费的权重文件。

## 2. 目录与产物

| 路径 | 内容 | 是否入库 |
| --- | --- | --- |
| `scripts/v75-collect-data.mjs` | 对局采集、落盘、0 泄漏审计、stats/schema 生成 | 入库 |
| `scripts/v75-reanalysis-gpu.py` | GPU 三轮 reanalysis 训练、评测、权重/曲线/摘要导出 | 入库 |
| `scripts/v75-data-reanalysis-test.mjs` | 验收测试，结果落 `training/v75/reanalysis-gpu/test-result.json` | 入库 |
| `training/v75/data/schema.json` | 记录 schema 与隐藏信息合规清单 | 入库 |
| `training/v75/data/stats.json` | 局数 / 决策数 / 采样率 / 写盘开销 / 大小 / 泄漏=0 | 入库 |
| `training/v75/data/audit.json` | 0 泄漏审计结果 | 入库 |
| `training/v75/data/sample-records.jsonl` | 前 20 条公开记录小样本 | 入库 |
| `.tmp/v75-data/dataset-v75.jsonl` | 公开原始大文件（gitignore） | 不入库 |
| `.tmp/v75-data/games-v75.jsonl` | 逐局元数据原始文件（gitignore） | 不入库 |
| `training/v75/reanalysis-gpu/weights-round{1,2,3}.pt` | torch 检查点（gitignore） | 不入库 |
| `training/v75/reanalysis-gpu/weights-round{1,2,3}.json` | JS 可读权重（嵌套数组） | 入库 |
| `training/v75/reanalysis-gpu/v75-reanalysis-weights.json` | 回灌接口：最新一轮权重 + 消费说明 + 指标 | 入库 |
| `training/v75/reanalysis-gpu/curve.json` | 逐轮逐 epoch 留出集曲线 | 入库 |
| `training/v75/reanalysis-gpu/summary.json` | 三轮指标、GPU 利用率证据、v74 基线对比、局限 | 入库 |

## 3. 复现命令

```powershell
# 1) 采集 ≥2000 局带标签对局（默认 2000 局 / 4 进程 × 4 线程 / policy=score / 决策级抽样 0.10）
node scripts/v75-collect-data.mjs --games 2000 --procs 4 --workers 4 --obs-games 2000 --decision-ratio 0.10 --seed 750001

# 仅基于已有原始文件重算 stats/audit/sample（不再 spawn HsSim）
node scripts/v75-collect-data.mjs --restats

# 2) GPU 三轮 reanalysis（CUDA torch venv）
.tmp/torch-cuda-venv/Scripts/python.exe scripts/v75-reanalysis-gpu.py --rounds 3 --epochs 10 --holdout 0.2

# 3) 验收测试
node scripts/v75-data-reanalysis-test.mjs
```

## 4. 数据 Schema（`v75-data/1`）

每条公开记录字段：

- 标识：`schema`、`gameId`、`seed`、`decisionIndex`、`turn`、`playerSide`（`player` / `opponent`）
- 牌组：`ourClass`、`oppClass`、`ourDeckId`、`policy`
- 结果：`winner`（1 玩家胜 / 2 敌方胜 / 0 平）、`winnerSide`、`turns`
- 监督信号：`actionIndex`、`chosenAction`、`legalActions`、`candidates`（1-ply 候选 `score/value/depth`，与 `legalActions` 对齐；缺失为 `null`）、`chosenValue`
- 公开观测：`obs.self`（己方公开观测，含己方手牌）、`obs.opponent`（对手公开场面：英雄血量/护甲/法力/场面/数量/公开历史，无手牌/牌库/奥秘身份）

### 隐藏信息合规

- 不导出 `truth` / `opponentDeck` / `opponentHand` / `opponentDeckRemaining` / `opponentPlayed`；
- 对手手牌、牌库、奥秘身份不进入特征与目标；
- HsSim 的 truth sidecar（`games-out.truth.jsonl`）读完即删，不并入公开数据集；
- reanalysis 只在公开观测与克隆世界线内采样；不读真实隐藏信息。

### 抽样口径

- 引擎 `obs-ratio` 是**局级**抽样（`gameIndex % 100 < ratio*100`）；`--obs-games=N` 表示前 N 局全量导出。
- **决策级**抽样由 Node 侧按 `decisionRatio`（默认 0.10）确定性过滤（`decisionIndex % mod < ratio*mod`），统计口径见 `stats.json.collection.samplingRate`。

## 5. 特征与模型

### 状态特征（32 维，self/opponent 各 16 维）

血量/30、护甲/15、当前法力/10、基础法力/10、疲劳/10、手牌数/10、牌库数/30、奥秘数/5、场面随从数/7、场面攻击和/15、场面血量和/15、嘲讽数/7、圣盾数/7、冻结数/7、任务数/3、地标数/3。

### 动作特征（23 维）

动作类型 one-hot（`END_TURN` / `HERO_POWER` / `MINION_ATTACK` / `HERO_ATTACK` / `PLAY_CARD` / `TRADE_CARD` / `PREPARE_CARD` / `ACTIVATE_LOCATION` / `ACTIVATE_OLD_GOD` / `CONCEDE` / `CHOOSE` / `MULLIGAN` / `DISCOVER` / `REWIND` / `DREDGE`，15 维）+ 费用/来源攻击/来源血量/目标血量/目标是否英雄/来源是否随从/`isSpell` 预留/`isWeapon` 预留（8 维）。

### 网络

- 状态编码器：`Linear(32,128) → ReLU → Linear(128,32)`
- 动作编码器：`Linear(23,128) → ReLU → Linear(128,32)`
- 策略分数：`stateEmb · actEmb + actBias`，合法动作 mask 后 softmax
- 价值头：`Linear(32,64) → ReLU → Linear(64,1) → sigmoid`

## 6. 三轮 Reanalysis 教师目标

| 轮次 | 预算 | 世界数 | 温度 | 教师构造 |
| --- | --- | --- | --- | --- |
| R1 | 1 | 1 | 1.0 | 1-ply 候选价值 softmax；价值 = 0.5×候选所选价值 + 0.5×局结果（侧相对） |
| R2 | 16 | 2 | 0.8 | PUCT 小搜索：先验=当前模型策略，叶值=候选价值（缺失用模型价值）；双世界叶值噪声确定化平均 |
| R3 | 32 | 3 | 0.6 | 同上，预算 32、三世界，先验与候选软分布混合 |

每轮从上一轮权重续训；留出集 20%，确定性随机切分。

## 7. 评测指标与置信区间

留出集指标：

- `policyTop1`：模型 argmax 与教师 top1 一致率；
- `policyCE`：模型策略分布对教师软分布的交叉熵；
- `valueLogloss`：价值头对侧相对局结果的二元 logloss；
- `top1Agreement`：模型 argmax 与记录所选动作一致率；
- `policyTop1CI95` / `valueLoglossCI95`：bootstrap 1000 次重采样的 2.5% / 97.5% 分位。

基线对比：读取 `training/v74/reanalysis/rounds.json` 的 trend（Top-1 / CE / vLL）作为趋势对照。注意 v74 为 JS/CPU 300 状态小样本，v75 为 CUDA GPU 批量训练，样本量与硬件不同，指标仅作趋势参考。

## 8. GPU 利用率证据

训练期间后台线程每 0.5s 调用 `nvidia-smi --query-gpu=utilization.gpu,memory.used` 采样，`summary.json.gpu` 记录：

- `utilMeanPct` / `utilPeakPct`：GPU 利用率均值 / 峰值；
- `memUsedMiBMean` / `memUsedMiBPeak`：显存均值 / 峰值；
- 采样条数与瓶颈说明。

本轮配置为隐藏层 128、批量 512（在小模型/小批量基础上主动上调以观察利用率）。若利用率仍偏低，瓶颈通常是 CPU 侧 Python/numpy 特征装配与样本规模，而非 CUDA 算力；进一步提升方向：把特征编码下沉到 GPU 张量、预生成二进制特征缓存、继续扩大批量与模型。

## 9. 回灌接口（在线产局 / JS 消费）

`training/v75/reanalysis-gpu/v75-reanalysis-weights.json`：

- `weights`：状态/动作编码器、动作偏置、价值头权重（嵌套数组，维度与第 5 节一致）；
- `consumption`：消费说明——
  - 策略：`softmax(mask(stateEnc(state) · actEnc(action) + actBias))` 取合法动作分布；
  - 价值：`sigmoid(valueHead(stateEnc(state)))` 得己方胜率期望；
  - 特征口径见第 5 节（state=32 维，action=23 维）；
- `metrics`：最新一轮留出集指标。

JS 侧接入时按 `stateDim=32 / actDim=12` 对齐特征编码，合法动作集作为 mask；权重版本号 `v75-round{3}`。

## 10. 写盘开销与优化实测

实测写盘开销（见 `stats.json.write`）：序列化 JSON 后一次性落盘，`writeMs` 为落盘实测耗时，`avgRecordBytes` 为单条平均字节；当前决策级抽样 0.10 下原始数据集约数十 MB 量级。

可选优化方向（未在本版默认开启）：

1. **二进制特征缓存**：落盘 `.npz`（状态/动作张量 + 索引），JSONL 仅留元数据，降低体积与解析开销；
2. **流式追加 + 批量 flush**：按局增量追加，避免一次性大字符串序列化；
3. **字段裁剪**：`candidates` 仅保留 `value`（去掉 `score/depth`），进一步压缩单条字节；
4. **压缩落盘**：gzip/zstd 原始 JSONL，训练侧解压读取。

## 11. 局限与未完成项

- 动作编码为公开轻量特征（类型 one-hot + 少量标量），未做卡牌身份 / 嵌入，策略头判别力受限；
- PUCT 叶值来自 HsSim 1-ply 候选价值与模型价值，未在真实克隆世界线内做多回合 rollout；
- 公开数据不含对手隐藏区域，多世界确定化仅以叶值噪声近似，非完整隐藏信息采样；
- 小网络 + 小批量下 GPU 利用率可能偏低，需扩大模型 / 批量 / 特征维度才能跑出有意义的利用率；
- 未做真实引擎对局门禁（1000 局对弈胜率）；当前评测为离线留出集指标。
