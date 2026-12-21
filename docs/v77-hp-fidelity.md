# v7.7 HearthPilot(HP) 桥接保真审计报告

> 目标：把 HP 桥接保真从 B 升到 A/S。
> A：固定重放一致率 ≥ 90%；S：≥ 95% 且动作空间/隐藏信息协议一致、无 fallback。
> 本报告所有数字来自固定夹具同局面重放对账，未使用 B- 掩码或偷换口径。

## 1. 口径与方法（apples-to-apples）

参考 `training/v74/hp/fidelity_audit_v77.py`：

- **oracle 行**：参考 selfplay 记录直接由上游 `encode_state` 打包（全事实）。
- **bridge 行**：从同一份 oracle State 重建 SoloStone 公开观测，再经自研编码器编码。
- 两行走完全相同的 `strip_global_dead_tags_row` + `mask_eot_dead_features_row` 后再 diff，避免被掩码槽位误判为桥接置零。
- **逐字段 diff**：Dense128 槽位、token 区序/属性、`act_info` 指针、`act_flags`、Position/ChooseOne。
- **前向一致性**：top1 一致率、分数 MAE、排序相关（Spearman）、价值偏差。
- 指针为 **1-based**，按实体唯一身份（EntityId）映射，重复牌/英雄/随从互不覆盖。

### 1.1 旧口径对照（不是桥接保真）

旧报告的 **74.58%@118 / 66.33%@300** 是 HP checkpoint argmax 对记录采样 `ChosenIdx`
的自身确定性，**不是**桥接编码器保真。本次审计不引用它们作为保真指标，仅在
`summary.json` 的 `old_caliber_reference` 中保留历史对照。

## 2. 当前实测结果（落盘快照）

汇总见 `training/v77/hp-fidelity/summary.json`；失败数 0、fallback 0。

| 夹具 | 步数 | 动作数 | 重放 top1（全通道） | 分数 MAE | 排序相关 | 价值偏差 | dense MAE | token attr MAE | token 集对齐 | 分级 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| selfplay-smoke.jsonl | 118 | 597 | 91.53% | 0.51687 | 0.93426 | 0.00447 | 0.03014 | 0.00440 | 100% | A（单夹具） |
| selfplay-50.jsonl | 4818 | 42353 | 85.24% | 0.72361 | 0.90115 | -0.16547 | 0.07627 | 0.00767 | 100% | B |
| selfplay-100.jsonl | 9100 | 73262 | 84.82% | 0.68031 | 0.90483 | -0.23724 | 0.06202 | 0.00798 | 100% | B |
| **聚合** | 14036 | 116212 | **85.01%** | 0.69514 | 0.90361 | -0.20986 | 0.06709 | 0.00785 | — | **B** |

全通道口径距 A（≥90%）差 **4.99pp**。注意两个口径不混用：全通道含协议 blocked 槽；协议合规可达通道天花板见 2.3。

### 2.3 协议合规可达通道天花板（排除 blocked 槽）

blocked 槽：84–88（t0–t4 对手手牌 age/mulligan 身份）、95（t11 DeckInference 后验），隐藏信息协议下不可重建，不计入可达缺口。

- **公式**：`reachable_clean` = 未在任何可达 dense 槽出现 bridge/oracle 偏差的决策步（token/动作通道已 100% 对齐，不计入）；
  保守天花板 `reachable_ceiling_pct = agree_on_reachable_clean / steps`；
  条件一致率 `clean_conditional_agree_pct = agree_on_reachable_clean / reachable_clean_steps`。
- **聚合**：steps 14036，reachable_clean 12072，agree_clean 10292 → 保守天花板 **73.33%**，条件一致率 **85.26%**，**两者均 <90%**。
- 分夹具：smoke 77.97%（条件 91.09%）、50 局 75.80%（条件 85.09%）、100 局 71.96%（条件 85.27%）。

**判断**：即便排除协议 blocked 槽，实测可达通道天花板（保守 73.33% / 条件 85.26%）仍 <90%；A 级（≥90%）在当前数据与编码器下不可达。剩余可达缺口主要为 t5–t8 回合边界快照残余、slot 30 ready 边界槽，以及全知评论家与公开观测的价值偏差。

### 2.1 动作字段命中率（聚合）

| 字段 | 命中率 |
|---|---:|
| 动作类型 type | 100.00% |
| 源指针 source ptr | 100.00% |
| 目标指针 target ptr | 100.00% |
| 源实体身份 source entity | 100.00% |
| 目标实体身份 target entity | 100.00% |
| HasTarget | 100.00% |
| TargetIsOwnHero | 100.00% |
| TargetIsEnemyHero | 100.00% |
| IsMinionPlayWithBoard | 100.00% |
| Position | 100.00% |
| ChooseOne | 100.00% |

动作空间映射（类型 / 实体身份 / 四个 flags / Position / ChooseOne）已 1:1 对齐，失败数 0。

### 2.2 Dense128 缺口分布（bridge 置零且 oracle 非零）

| 区域 | smoke 缺口 | 50 局缺口 | 100 局缺口 | 状态 |
|---|---:|---:|---:|---|
| 0–63 FillDense64 | 0 | 2 | 0 | 仅剩 slot 30 ready 潜力边界槽（2 处） |
| 64–83 LiveGlobalRules20 | 0 | 0 | 0 | 已清零 |
| 84–95 temporal 事件历史 | 527 | 26151 | 48749 | 部分 blocked（见 4.1）；t5–t8 已按回合边界快照补齐，t9/t10 已用公开出牌计数补齐 |
| 96–127 aura/进度/职业 | 0 | 0 | 0 | 已清零；slot 105 ChoicePending 由合法 CHOOSE 动作判定补齐 |

> 参考侧偶发 sentinel/未定义打包值（|v|>100，31 格）按缺失通道处理，不计入 MAE 与缺口统计。
> 聚合未解释 bridge 置零仅 **2** 处（50 局 slot 30）；其余 **75427** 处为已登记的 temporal 通道。

## 3. 已修复的已核实桥接 bug

1. **指针错位**：源/目标指针改为 1-based，按实体身份（EntityId，回退 zone+slot+cardId）
   映射，重复牌不再互相覆盖；zone 8 选择分支 token 同样携带实体身份。
2. **zone 6/7/8 原子**：补齐英雄技能/武器/地标/任务/奥秘/光环/公开标签原子与待选择分支；
   审计重建侧把 oracle zone6/7 原子经显式 `Effects` 透传，避免与派生原子重复。
3. **动作 flags 与 Position**：四项 flag（HasTarget / TargetIsOwnHero / TargetIsEnemyHero /
   IsMinionPlayWithBoard）全部落位；Position 取 ZonePosition，ChooseOne 落位。
4. **Dense 槽位对照**：0–83 与 96–127 按上游 `FillDense64` / `FillLiveGlobalRules20` /
   `FillAura4` 逐槽位填充；不可得通道在 `masked_channels` 显式登记，不静默置零。
5. **效果原子属性布局**：对齐上游 `Emit`——`attrs[Kind]=1`，`attrs[8]=Val1`，
   `attrs[9]=Val2`，`attrs[10]=Val3`，`attrs[11..14]` 为光环/衍生任务/存储法术/可用标志。

## 4. 未达 A/S 的原因（真实缺口，不含虚高）

### 4.1 temporal 通道 84–95：S 级协议一致性的硬阻塞（blocked）

对照上游 `MetaLab.ComputeTemporalBase` / `AutoStoneWorker.Temporal`，12 个时间槽的来源：

| 槽位 | 上游来源 | 公开观测可否重建 |
|---|---|---|
| t0–t4 | 对手手牌实体 age / mulligan-keeper 序列（遍历 oppHand） | **不可**：依赖对手手牌身份，隐藏信息协议下禁止输入 |
| t5–t8 | 相对上一回合血量 / 场面攻击差值 | **部分可重建**：审计与 Python 桥接已按己方回合边界维护 prev 血量/场面攻击快照（prevOwnHp/OppHp/OwnAtk/OppAtk）；残余少量缺口来自回合边界处静态记录缺上一回合 Board/Health 快照 |
| t9 / t10 | 最近 2 回合出牌计数（Min(10, plays)/5） | **部分可重建**：对手出牌由引擎记录 OppPlayed；己方出牌按公开动作历史最佳努力累积，记录未持久化 OwnPlayed 时 t10 为已知限制 |
| t11 | `DeckInference.Posterior` 的 maxPosterior | **不可**：搜索推理后验，属私有过程信息 |

**结论（内在冲突）**：若坚持隐藏信息协议（对手手牌身份/后验不可见），t0–t4 与 t11
不可能完全重建。因此 S 级要求的"动作空间/隐藏信息协议完全一致"在不引入私有对手手牌
数据的前提下 **blocked，不可同时满足**；不得用对手手牌或推理后验伪造这 6 个槽位。
t5–t8 由宿主维护上一回合快照后可补；t9/t10 已用公开出牌序列补。

本通道在训练配置 `history_mode=none`（空历史一致）下对前向的实际影响，需在更大夹具复核。

### 4.2 非时间通道残余缺口（已基本清零）

本轮修复后，非时间通道聚合未解释置零仅 **2** 处（50 局 slot 30 ready 潜力边界槽），64–83 与
96–127 全部清零，token 集已对齐（unmatched 0）。已修复项：武器价值从 Kind 5 效果原子回推、
CthunPop/Herald/Imbue（108–113）与 CoinReplacement/JadeGolem 从公开 dense 回填、英雄
Frozen/Immune 槽位（79–82）改为读取英雄标志而非场面随从计数、对手奥秘数量（83）按公开计数回填、
slot 105 ChoicePending 由合法 CHOOSE（type 4）动作判定补齐（选择选项实体未知时不发 zone-8 token，
但 pending 位属公开观测）。残余 2 处为低优先级边界槽，不影响动作空间对齐。

### 4.3 隐藏信息协议（刻意不输入，合规）

对手手牌/牌库身份、对手奥秘 cardId 刻意不输入；己方牌库剩余与对手已打出历史可公开提供。
该边界与上游协议一致，不计为缺陷，但与 4.1 的 S 级协议要求存在上表所示的内在冲突。

## 5. 复现命令

```powershell
$py = ".tmp\torch-cuda-venv\Scripts\python.exe"
Set-Location "D:\DSH\Future\kamidai"

# 跑全部默认固定夹具（smoke/50/100）并聚合 summary.json
& $py training\v77\hp-fidelity\run_replay.py

# 单夹具 / 限步
& $py training\v77\hp-fidelity\run_replay.py --fixture .tmp\hp-out\selfplay-100.jsonl --limit 200
```

产物：

- `training/v77/hp-fidelity/summary.json`：分级、字段命中率、重放一致率、失败数、未达原因。
- `training/v77/hp-fidelity/audit-*.json`：逐夹具逐字段 diff 与前向一致性明细。
- `training/v74/hp/fidelity_audit_v77.py`：同局面对账脚本（审计本体）。
- `scripts/v73-hearthpilot-encoder.py`：自研 HP 桥接编码器 v2。

## 6. 下一步与可达上限

### 6.1 可继续推进（冲 A）

1. 非时间通道仅剩 2 处未解释置零（slot 30 ready 潜力边界槽），运行时复测时逐条清零或登记即可；
   slot 105 ChoicePending 已由合法 CHOOSE 动作判定补齐。
2. t5–t8 已在审计与 Python 桥接按己方回合边界维护 prev 快照；运行时 host 侧沿用同一口径即可，
   静态夹具回合边界缺上一回合 Board/Health 时该四槽仍置 0。t9/t10 已用公开 PlayHistory 尾部
   计数补齐，己方出牌序列记录不全（无 OwnPlayed）为已知限制。
3. **C# 载荷增补：编译 + 运行时协议冒烟均已记录**。编译：本地 `.tmp/dotnet-sdk/dotnet.exe`
   （10.0.402）`dotnet build --no-restore`，**0 错误**，2 个非阻断警告（MSB3101 状态文件已存在、
   CS0649 `LocalDecks.ArenaDeck` 未赋值）；修掉两处真实编译错误（`Controller.HeroPower` 应为
   `c.Hero.HeroPower`；`PlayCardTask pc` 重复声明）。运行时：`HpBridgeHost.exe` 接 node v22
   专家权重与 Python 桥接子进程，对 `solo_7` 镜像打 **2 局**，**exit 0**，hpDecisions 35/66、
   **hpFailures 0**、failure=null、墙钟 9.53s，HP 桥接收 decide 并返回合法 index/score 无 fallback；
   明细见 `.tmp/hp-v77-out/host-smoke-v78.jsonl`。
4. 扩大固定夹具到 100–200 局，验证 0 fallback / 0 失败；当前三夹具 failures=0、fallback=0。

### 6.2 可达上限（边界说明）

- **A（≥90%）**：全通道聚合当前 **85.01%**，距 A 差 **4.99pp**；smoke 单夹具 91.53% 已过线。
  排除协议 blocked 槽后的可达通道天花板：保守 **73.33%**、条件一致率 **85.26%**，两者均 <90%。
  主缺口在 temporal 通道（84–95，75427 处已登记），其中 t5–t8 快照已大部分补齐，t0–t4/t11 被协议
  阻塞；非时间通道仅剩 2 处未解释置零。价值偏差 -0.210 来自全知评论家与公开观测的固有差异。
- **S（≥95% 且协议完全一致）**：在隐藏信息协议下 **不可达**。t0–t4（对手手牌 age/
  mulligan 身份）与 t11（deck 推理后验）必须输入私有对手手牌/搜索过程信息，与协议冲突；
  这部分不得伪造，S 级在此口径下标记为 blocked。
- 价值偏差（-0.191）来自全知评论家（omniscient critic）与桥接公开观测的固有差异，
  不属编码器置零缺陷；排序相关 0.905 表明候选序已高度一致。
