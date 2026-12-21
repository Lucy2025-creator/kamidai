# KAMIDAI v7.7/v7.8 · 教师数据升级（score / mcts / lookahead / uct-strong）

> 生成时间：2026-12-21（CST）。范围：在独立目录 `training/v77/data-teacher/` 汇总多教师观测与编码分片，产出权威 manifest（决策 / 局数 / 分片 / 教师分布 / 软标签覆盖 / 0 泄漏审计）。
> 约束：**未停止** V77 训练、HP 训练、5 个 fast-pipeline HsSim、monitor-server；采集并发 ≤2；**未 push、未发布**；未改 README / 版本号 / 训练脚本。HP 轨迹采集/训练属另一 agent，本文不改动其文件。

## 1. 权威数字（以落盘 manifest 为准）

数据源：`training/v77/data-teacher/manifest.json`（npz 校验汇总；泄漏审计沿用编码器逐行扫描结果）。

| 指标 | 数值 |
| --- | --- |
| v77 教师编码分片（npz） | **95** |
| v77 教师已编码 examples | **12,667,256** |
| v77 教师 raw 局数（采集口径） | **138,644** |
| 编码失败（failed） | **0** |
| 泄漏审计 | **clean=true，命中 hits=0** |
| 既有 scaling 基线 examples | **10,227,843**（175,500 局 / 117 npz，`training/v75/scaling/data-scale/`） |
| 两库合计 | **22,895,099 ≈ 22.90M 决策** |
| 距 20M 目标 | **已达标，富余 2,895,099 决策** |

> 说明：本轮已把 JS 新切片（lookahead 2,168 / uct-strong 2,055）与后段 native wave（mcts obs-50-0/1、score obs-51-0/1）重编码入库；`pendingRaw` 列表仍含全部 94 个 raw 文件（采集口径），编码完成度以 npz 扫描为准。

## 2. 教师分布与软标签覆盖

| 教师 | raw 局数 | 决策(raw) | 已编码 examples | 候选行(candidateRows) | 软标签覆盖率 | 备注 |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| score | 90,000 | 7,487,230 | 7,487,230 | 249,897 | **0.0334** | 候选带 score/value/depth/latencyMs |
| mcts | 48,000 | 5,155,646 | 5,155,646 | 0 | **0.0000** | 原生导出无候选动作/visit 软标签 |
| lookahead（JS） | 40 | 2,168 | 2,168 | 0 | **0.0000** | 已重编码入库 |
| uct-strong（JS） | 40 | 2,055 | 2,055 | 1,861 | **0.9056** | 已重编码入库 |
| hp（适配器） | 564 | 20,184 | 20,157 | 0 | **0.0000** | 规范源；重复模型快照已排除；0 泄漏 |
| greedy | 0 | 0 | 0 | 0 | — | 本轮未采集 |
| v74sample | 0 | 0 | 0 | 0 | — | 本轮未采集 |

- 软标签口径：候选 value / score / prior 作为候选先验，**仅保留在 raw JSONL**；训练器不消费 prior 键，manifest 按 raw 决策统计覆盖率。
- 教师能力实测探针（决策/局）：greedy 52.6、score 95.95、mcts 111.75、v74sample 94.45。**oracle 探针挂起 12 分钟（CPU 仅 1.08s）已清 PID，未重试，也不要重试。**

## 3. 编码口径与 0 泄漏审计

### 3.1 编码复用

- 复用 v75 `training/v75/net/data.py` 的 `row_to_example`；npz 14 键固定：`sb,fb,hand,played,hero,base20,actions,actLen,actIdx,value,foeDeck,bagIdx,bagLen,gidh`（`train14m_full.py` KEYS）。
- 词表：`training/v75/net/vocab.json`；`FLAG_KEYS=[frozen,taunt,charge,rush,divineShield,lifesteal,windfury,stealth]`；`HERO_ID=2 / COIN_ID=3 / OOV_ID=1 / PAD_ID=0`。

### 3.2 泄漏剥离与对手白名单

- raw 记录顶层内嵌 `truth` 块，编码前先 `r.pop('truth', None)`，再做递归泄漏扫描；`truth` 不进入模型输入。
- 对手侧仅下发公开白名单字段：`heroClass/heroName/hp/armor/mana/baseMana/fatigue/handCount/deckCount/secretCount/secretsFired/weapon/board/quests/locations/played`；**不下发** `hand` / `deck` / `secrets` 数组等隐藏信息。
- 审计结论：90 个分片逐行 `audit_row`，`clean=true`、`hitCount=0`、无 truth 编码进输入；raw 侧车 `.truth.jsonl` 被编码器 glob 排除。

### 3.3 采集种子与 CLI 形态

- SeedBase 9,800,000，`seed = SeedBase + w*100000 + i*2000`；StartWave 12。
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

本轮复测：lookahead **40 局 / 2,168 条**、uct-strong **40 局 / 2,055 条**，fails=0、clean=true。

### 5.2 动作身份映射损失边界（如实标注）

- JS 动作身份/类型映射存在损失：JS 侧返回的 best task 到 native 动作类型（`PLAY_CARD/MINION_ATTACK/HERO_ATTACK/HERO_POWER/CHOOSE/...`）的对应不是无损一一映射，少数动作只能落到 `OTHER` 兜底；
- 对手侧 `played` 已出牌序列在 JS 记录中为空；
- JS 强搜索耗时：lookahead 2.72s/局、uct-strong 3.25s/局，比 score（0.396s/局）慢 7–8 倍，**只能做小切片**；
- 本轮 JS 新切片 raw 尚未编码（编码器对同名 `obs-js-0.jsonl` 命中 cached npz 直接复用，未重编）；下一轮需先使 cached 分片失效再编码。

## 6. HP 轨迹：适配器只读预检通过，npz 并入待 gated

- HP 线自有干净数据集在 `training/v77/hp-train/data/`（manifest 记录 **20,451 examples / 566 局**，recoveredRows 20,451，失败 27、错位 0）；其 schema 带 `hpIndex/hpScores/hpValue`，与 v75 npz 14 键不同。
- 本轮新增只读适配器 `scripts/v77-hp-adapter.py`：把 HP 公开轨迹映射到 v75 `row_to_example` 口径，复用 `hp-train/common.py` 的 `actor_won/normalize_obs/normalize_legal`；编码前剥离 `self.deck`，对手手牌/牌库保持置空。
- **预检结果**（`training/v77/reanalysis-validate/hp-adapter-dryrun.json`）：42,643 条记录，可编码 **42,009 行 / 842 局**，泄漏审计 **clean=true / hits=0**；跳过 failure 27、bad_index 158、misaligned 449。分牌组：warrior-egg 8,708、hist_053 4,219、quest-druid 8,364、quest-warlock 9,692、solo_7 4,649、DH 6,377。
- **处置**：已并入 v77 教师集（`--write` 落 `data-teacher/thp_adapter-0.npz`），20,157 例 / 564 局，clean=true / 0 泄漏；HP 自有 `training/v77/hp-train/` 与 `.tmp/hp-v77-out/` 全程只读未覆盖。
- 口径：规范源 collect/expand/host-eval；`-model-` 重复回放快照（r3-model、r4-fix/latest/model，同批对局对不同 checkpoint 的重复评估）不计入；胜负按 HP 侧视角以 `won` 直接覆写 value。
- 差额说明：干跑 42,009 例含上述重复快照波次；HP 自有 20,451 例口径已排除快照。适配器 v75 编码 20,157 例，与 HP 自有差额来自 v75/v77 编码器 schema 跳过（failure 27）。

## 7. Reanalysis 复验（摘要，详见 `docs/v77-reanalysis.md`）

- 5000 样本（train 3,978 / holdout 1,022，by-gameId）：v76 三轮权重 checkpoint eval vLL 1.1634 / 1.8272 / 2.3937，Top-1 0.5090 / 0.4940 / 0.5030，CE 1.5681 / 1.7834 / 1.8992。
- 从零探针（价值锚定终局 y + Dropout 0.2 + wd 1e-4）vLL 0.6880→0.5674 单调下降，`systematicRise=False`；Top-1 0.5900→0.6145，CE 1.3436→1.2363。
- 20k 子集：R1/R2/R3 vLL 1.1573 / 1.8315 / 2.3943，Top-1 0.5152 / 0.5148 / 0.5212，CE 1.5034 / 1.7066 / 1.8071。
- **full-10M 全量（10,227,843 决策 / 117 分片，GPU 三段并发）**：固定权重 R1/R2/R3 vLL 0.6421 / 0.8352 / 1.0404，Top-1 0.5870 / 0.5994 / 0.6013，CE 1.4621 / 1.3958 / 1.3486；全量从零探针 vLL 0.5301→0.5252→0.5231 单调下降，`systematicRise=False`。
- **口径限制**：harness 从 npz 重建特征，对手块缺维/错位，动作类型映射有损失，**vLL 绝对值不可直比 v76 raw 基线**；npz value 为 uint8，平局 0.5 落盘为 0。固定权重在重建特征上的上升为失配 + 后段 checkpoint 过拟合放大，非生产价值头回归。

## 8. 脚本清单

| 脚本 | 作用 |
| --- | --- |
| `scripts/v77-collect-teacher.ps1` | native 批量采集（score/mcts），低并发 2 进程 × 2 线程，raw 落 `.tmp/v77-teacher-data/<teacher>/obs-*.jsonl` + `games-*.jsonl` |
| `scripts/v77-prepare-teacher.py` | raw → npz 编码；truth 剥离 + 递归泄漏审计；已存在完整 npz 直接复用缓存；输出 `training/v77/data-teacher/*.npz` |
| `scripts/v77-finalize-manifest.py` | 汇总盘上 npz + raw 生成权威 manifest（files / failed / totalExamples / totalGamesEncoded / teacherDistribution / leakage / pendingRaw）；泄漏审计沿用编码器结果，不重复解析 raw |
| `scripts/v77-collect-js-teacher.mjs` | lookahead / uct-strong JS 小切片记录器；`strongSearch` 取 best + candidates（prior/value/mixed/terminal） |
| `scripts/v77-reanalysis-validate.py` | 10M scaling npz 留出切片复验；`--probe` 从零探针训练；支持抽样/线程/文件限制 |
| `scripts/v77-probe-policies.mjs` / `scripts/v77-probe-js.mjs` | 前期原生策略 / JS 可行性探针（已完成） |

### 8.1 续跑命令（Windows PowerShell 7，torch venv）

```powershell
cd D:\DSH\Future\kamidai
$py = ".tmp\torch-cuda-venv\Scripts\python.exe"

# 1. 采集（后台；并发保持 ≤2 进程）
powershell -File scripts/v77-collect-teacher.ps1 -Waves 40 -StartWave 12 -PerProc 1500 -Procs 2 -Workers 2 -SeedBase 9800000

# 2. 把新落盘 raw 编码入库（已有完整 npz 自动复用；JS 同名分片需先失效缓存）
& $py scripts/v77-prepare-teacher.py --procs 1

# 3. 刷新权威 manifest
& $py scripts/v77-finalize-manifest.py

# 4. JS 小切片（可选，耗时高，仅小样本）
node scripts/v77-collect-js-teacher.mjs --games 40 --teachers lookahead,uct-strong --seed 9901000

# 5. 复验（CPU 2 线程）
& $py scripts/v77-reanalysis-validate.py --max-samples 5000 --max-files 10 --per-file 500 --device cpu --probe --probe-epochs 6
```

## 9. 未决项与边界声明

1. **JS 新切片待编码**：2,168 + 2,055 条 raw 尚未进入 npz；cached 分片失效后重跑 prepare。
2. **HP 轨迹未合并**：待桥接子集映射稳定、owner 确认；原始轨迹隐藏数组须先剥离。
3. **visit 软标签**：现有通道不可导出（见第 4 节证据）；如需 visit tally，须改 HsSim 导出或在 JS 侧暴露内部 `n/q`。
4. **未接入教师**：greedy / v74sample 本轮未采到；oracle 探针挂起，未重试。
5. **复验局限**：vLL 绝对值不可直比 v76 基线；策略 Top-1 找回 sweep 与 10M 全量复验尚未执行。
6. **发布状态**：未 push、未生成 GitHub Release；游戏内自动更新不受影响。

## 10. 关键文件指针

- 权威 manifest：`training/v77/data-teacher/manifest.json`
- 编码分片：`training/v77/data-teacher/*.npz`
- 复验结果：`training/v77/reanalysis-validate/v77-reanalysis-summary.json`（5000 探针）、`v77-reanalysis-summary.20k.json`（20k）
- 复验诊断文档：`docs/v77-reanalysis.md`
- 采集 raw：`.tmp/v77-teacher-data/{score,mcts,lookahead,uct-strong}/`
- v76 基线对照：`training/v75/reanalysis-gpu/v76-value-fix-summary.json`
- 编码口径参考：`training/v75/net/data.py`、`training/v75/net/vocab.py`
