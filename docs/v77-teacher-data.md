# KAMIDAI v7.7 · 教师数据升级（score / mcts / lookahead / uct-strong）

> 生成时间：2026-12-21（CST）。范围：在独立目录 `training/v77/data-teacher/` 汇总多教师观测与编码分片，产出权威 manifest（决策 / 局数 / 分片 / 教师分布 / 软标签覆盖 / 0 泄漏审计），并对 10M scaling 数据做小样本复验。
> 约束：**未停止** v3 trainer、5 个 fast-pipeline HsSim、monitor-server、l1 net_sidecar，以及另一 agent 的 HP 轨迹/训练管线；采集并发 ≤2 进程；**未 push、未发布**；未改 README / 版本号 / 训练脚本。HP 轨迹采集与管线脚本（`v77-hp-*`、`training/v77/hp-train/`）属另一 agent，本文不涉及、未改动。

## 1. 权威数字（以落盘 manifest 为准）

数据源：`training/v77/data-teacher/manifest.json`（finalize 脚本从盘上 npz + raw 聚合，已重跑 truth 剥离与递归泄漏扫描）。

| 指标 | 数值 |
| --- | --- |
| v77 教师编码分片（npz） | **34** |
| v77 教师已编码 examples | **4,423,063** |
| v77 教师已编码局数 | **57,004** |
| 编码失败（failed） | **0** |
| 泄漏审计 | **clean=true，命中 hits=0** |
| 既有 scaling 基线 examples | **10,227,843**（175,500 局 / 117 npz，`training/v75/scaling/data-scale/`） |
| 两库合计 | **14,650,906 ≈ 14.65M 决策** |
| 距 20M 目标缺口 | **5,349,094 ≈ 5.35M 决策（未达成）** |

> 说明：native 采集在后台持续进行，`pendingRaw` 列表当前有 **44** 个 raw obs 文件尚未编码；下一轮 `prepare` + `finalize` 会把其中已落盘的新 wave 纳入 manifest，决策/局数以重跑后回读的 manifest 为准，不沿用本文快照。

## 2. 教师分布与软标签覆盖

| 教师 | 局数(raw) | 决策(raw) | 已编码 examples | 候选行(candidateRows) | 软标签覆盖率 | 备注 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| score | 36,000 | 2,993,829 | 2,496,632 | 2,993,829 | **1.0000** | 候选带 score/value/depth/latencyMs，候选软标签完整 |
| mcts | 21,000 | 2,246,808 | 1,926,204 | 0 | **0.0000** | 原生导出无候选候选动作/visit 软标签 |
| lookahead（JS） | 2 | 101 | 101 | 87 | **0.8614** | JS 强搜索小切片，部分决策无候选记录 |
| uct-strong（JS） | 2 | 126 | 126 | 111 | **0.8810** | JS 强搜索小切片，部分决策无候选记录 |
| greedy | 0 | 0 | 0 | 0 | — | 本轮未采集 |
| v74sample | 0 | 0 | 0 | 0 | — | 本轮未采集 |

- 软标签口径：候选 value / score / prior 作为候选先验，**仅保留在 raw JSONL**；训练器不消费 prior 键，manifest 按 raw 决策统计覆盖率。
- 教师能力实测探针（决策/局）：greedy 52.6、score 95.95、mcts 111.75、v74sample 94.45。**oracle 探针挂起 12 分钟（CPU 仅 1.08s）已清 PID，未重试，也不要重试。**

## 3. 编码口径与 0 泄漏审计

### 3.1 编码复用

- 复用 v75 `training/v75/net/data.py` 的 `row_to_example`；npz 14 键固定：`sb,fb,hand,played,hero,base20,actions,actLen,actIdx,value,foeDeck,bagIdx,bagLen,gidh`（`train14m_full.py` KEYS）。
- 词表：`training/v75/net/vocab.json`（idToIdx / V / FLAG_KEYS）；`FLAG_KEYS=[frozen,taunt,charge,rush,divineShield,lifesteal,windfury,stealth]`；`HERO_ID=2 / COIN_ID=3 / OOV_ID=1 / PAD_ID=0`。

### 3.2 泄漏剥离与对手白名单

- raw 记录顶层内嵌 `truth` 块，编码前先 `r.pop('truth', None)`，再做递归泄漏扫描；`truth` 不进入模型输入。
- 对手侧仅下发公开白名单字段：`heroClass/heroName/hp/armor/mana/baseMana/fatigue/handCount/deckCount/secretCount/secretsFired/weapon/board/quests/locations/played`；**不下发** `hand` / `deck` / `secrets` 数组等隐藏信息。
- 审计结论：34 个分片逐行 `audit_row`，`clean=true`、`hitCount=0`、无 truth 编码进输入；raw 侧车 `.truth.jsonl` 被编码器 glob 排除。

### 3.3 采集种子与 CLI 形态

- SeedBase 9,800,000，`seed = SeedBase + w*100000 + i*2000`，StartWave 12。
- native CLI：`hidden --suite classic --policy <pol> --games N --seeds seed..seed+N-1 --workers W --obs-games N --obs-out <file> --games-out <file> --light`；轮转表 `score,score,mcts`。

## 4. visit 软标签：不可从现有通道导出（附证据）

目标：从搜索结果导出候选动作 visit 计数作为软标签。**结论：不可行。**

- **原生 exe 字符串扫描**：`visit / Visits / children / prior / Prior / Puct / playout / Playout / score / candidate` 在导出记录中的计数均为 **0**；仅 `uct` 出现 20 处且为内部代码，不是导出 JSON 字段。导出记录里不存在 visit 字段。
- **JS MCTS**（`src/v5/v70-bots.js` `mctsBotAction`）：内部 `children[n].n/q` 维护 visit 计数，但返回值只给 best.task，visit tally 未暴露。
- **JS 强搜索**（`src/v5/v73-search-strong.js` `strongSearch`）：candidates 带 `prior/value/mixed/terminal`，无 visit 计数。
- 因此 native mcts 与 JS 两侧都拿不到 visit 软标签；当前软标签先验只保留 raw JSONL，manifest 仅报覆盖率。

## 5. JS 教师记录器：修复内容与边界

### 5.1 已修复的问题

首版 `scripts/v77-collect-js-teacher.mjs` 的四个缺陷均已修复：

1. `flush=true` 为非法 JS（ReferenceError）——移除；
2. `main()` 非 async，`.catch` 报 undefined——改为 async；
3. 记录 gameId 带决策后缀，与 games 记录 join 不上导致全部被跳过（failed=2）——gameId 统一为局 id；
4. 对手侧误带 hand/played 数组造成泄漏——对手侧 `sidePublic` 不下发 hand/played。

修复后 direct 测试：lookahead **101/101**、uct-strong **126/126** 全部编码成功。

### 5.2 动作身份映射损失边界（如实标注）

- JS 动作身份/类型映射存在损失：JS 侧返回的 best task 到 native 动作类型（`PLAY_CARD/MINION_ATTACK/HERO_ATTACK/HERO_POWER/CHOOSE/...`）的对应不是无损一一映射，少数动作只能落到 `OTHER` 兜底；
- 对手侧 `played` 已出牌序列在 JS 记录中为空；
- JS 强搜索耗时：lookahead 2.72s/局、uct-strong 3.25s/局，比 score（0.396s/局）慢 7–8 倍，**只能做小切片**，本轮各采 2 局；
- 首轮 failed=2 / 未编码问题已消除，但上述映射损失在使用 JS 标签训练前需被知悉。

## 6. Reanalysis 复验（10M scaling 留出切片，小样本）

脚本：`scripts/v77-reanalysis-validate.py`。已修复 npz 解压后数组非连续导致的逐行重复拷贝卡死（一次性 `np.ascontiguousarray` 物化，行索引降到 ~0ms；`torch.set_num_threads(2)`；`--max-files/--per-file/--max-samples` 限制抽样）。

- 抽样：**5,000** 样本（train 4,000 / holdout 1,000），10 个文件，CPU 2 线程；结果存 `training/v77/reanalysis-validate/v77-reanalysis-summary.json`。

| 轮次 | value Logloss | policy Top-1 | policy CE |
| ---: | ---: | ---: | ---: |
| R1 | 1.1634 | 0.5090 | 1.5681 |
| R2 | 1.8272 | 0.4940 | 1.7834 |
| R3 | 2.3937 | 0.5030 | 1.8992 |

### 6.1 口径限制（重要，不可越界对比）

- v76 小模型训练于 raw 侧特征；本脚本从 npz 紧凑张量重建 32 维场面 + 23 维动作特征，**动作类型映射存在损失**，因此 **value Logloss 绝对值不可与 v76 基线 0.5295 / 0.5215 / 0.5220 直接对比**；Top-1 仅作同 harness 参考。
- v76 基线（三轮 holdout n=3361）：vLL 0.5295 / 0.5215 / 0.5220，Top1 0.5257 / 0.4677 / 0.5528，CE 1.9886 / 1.9281 / 1.8787；v75 修复前 Top1 0.5502 / 0.5117 / 0.5737、vLL 0.6318 / 0.7280 / 0.8144。
- **策略 Top-1 找回 sweep 未执行**：summary 中仅留 plan——GPU 空闲时在 train 切片上短训练，policy/value 损失权重 λ∈{1.0,1.5,2.0}、策略标签平滑 0.05、固定价值目标终局 y，比较 Top-1 是否向 v75 基线回升且 vLL 不回到 0.63+。`--sweep` 为预留开关，当前未实现训练循环。10M 全量复验未跑。

## 7. 脚本清单

| 脚本 | 作用 |
| --- | --- |
| `scripts/v77-collect-teacher.ps1` | native 批量采集（score/mcts），低并发 2 进程 × 2 线程，raw 落 `.tmp/v77-teacher-data/<teacher>/obs-*.jsonl` + `games-*.jsonl` |
| `scripts/v77-prepare-teacher.py` | raw → npz 编码；truth 剥离 + 递归泄漏审计；已存在完整 npz 直接复用缓存；输出 `training/v77/data-teacher/*.npz` |
| `scripts/v77-finalize-manifest.py` | 汇总盘上 npz + raw 生成权威 manifest（files / failed / totalExamples / totalGamesEncoded / teacherDistribution / leakage / pendingRaw） |
| `scripts/v77-collect-js-teacher.mjs` | lookahead / uct-strong JS 小切片记录器；`strongSearch` 取 best + candidates（prior/value/mixed/terminal） |
| `scripts/v77-reanalysis-validate.py` | 10M scaling npz 留出切片复验；支持抽样/线程/文件限制；`--sweep` 预留未启用 |
| `scripts/v77-probe-policies.mjs` / `scripts/v77-probe-js.mjs` | 前期原生策略 / JS 可行性探针（已完成） |

### 7.1 续跑命令（Windows PowerShell 7，torch venv）

```powershell
cd D:\DSH\Future\kamidai
$py = ".tmp\torch-cuda-venv\Scripts\python.exe"

# 1. 采集（后台；并发保持 ≤2 进程）
powershell -File scripts/v77-collect-teacher.ps1 -Waves 40 -StartWave 12 -PerProc 1500 -Procs 2 -Workers 2 -SeedBase 9800000

# 2. 把新落盘 raw 编码入库（已有完整 npz 自动复用，不重编）
& $py scripts/v77-prepare-teacher.py --procs 1

# 3. 刷新权威 manifest（重跑 truth 剥离 + 泄漏扫描；raw 量大时较慢）
& $py scripts/v77-finalize-manifest.py

# 4. JS 小切片（可选，耗时高，仅小样本）
node scripts/v77-collect-js-teacher.mjs --games N --teachers lookahead,uct-strong --seed 9900000

# 5. 复验小样本（CPU 2 线程）
& $py scripts/v77-reanalysis-validate.py --max-samples 5000 --max-files 10 --per-file 500 --device cpu
```

## 8. 未决项与边界声明

1. **20M 未达成**：合计 14.65M，缺口 5.35M；pending raw 待下一轮编码，最终决策/局数以重跑后 manifest 为准。
2. **HP 轨迹**：高保真 HP 轨迹采集/训练由另一 agent 负责，本目录未接入、未改动其文件。
3. **visit 软标签**：现有通道不可导出（见第 4 节证据）；如需 visit tally，须先改 HsSim 导出或在 JS 侧暴露内部 `n/q`。
4. **未接入教师**：greedy / v74sample 本轮未采到；oracle 探针挂起，未重试。
5. **JS 标签损失**：动作身份映射非无损、对手 played 序列为空，使用前需知悉（见第 5.2 节）。
6. **复验局限**：vLL 绝对值不可直接对 v76 基线；策略 Top-1 找回 sweep 与 10M 全量复验尚未执行。
7. **发布状态**：未 push、未生成 GitHub Release；游戏内自动更新不受影响。

## 9. 关键文件指针

- 权威 manifest：`training/v77/data-teacher/manifest.json`
- 编码分片：`training/v77/data-teacher/*.npz`
- 复验结果：`training/v77/reanalysis-validate/v77-reanalysis-summary.json`
- 采集 raw：`.tmp/v77-teacher-data/{score,mcts,lookahead,uct-strong}/`
- v76 基线对照：`training/v75/reanalysis-gpu/v76-value-fix-summary.json`
- 编码口径参考：`training/v75/net/data.py`、`training/v75/net/vocab.py`
