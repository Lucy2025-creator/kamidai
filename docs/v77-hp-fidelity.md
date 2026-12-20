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

| 夹具 | 步数 | 动作数 | 重放 top1 | 分数 MAE | 排序相关 | 价值偏差 | dense MAE | token attr MAE | token 集对齐 | 分级 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| selfplay-smoke.jsonl | 118 | 597 | 89.83% | 0.55011 | 0.90837 | -0.12000 | 0.03571 | 0.00440 | 100% | B |
| selfplay-50.jsonl | 4818 | 42353 | 86.16% | 0.64725 | 0.90925 | -0.13847 | 0.06673 | 0.00768 | 100% | B |
| **聚合** | 4936 | 42950 | **86.21%** | 0.64590 | 0.90924 | -0.13821 | 0.06630 | 0.00763 | — | **B** |

距 A 级（≥90%）差 **3.79pp**；smoke 单夹具 89.83% 已贴近阈值。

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

| 区域 | smoke 缺口 | 50 局缺口 | 状态 |
|---|---:|---:|---|
| 0–63 FillDense64 | 2 | 1942 | 待逐槽位拆解（场面攻击/血量/ready/武器价值） |
| 64–83 LiveGlobalRules20 | 0 | 127 | 待拆解 |
| 84–95 temporal 事件历史 | 1031 | 48567 | 部分 blocked（见 4.1） |
| 96–127 aura/进度/职业 | 0 | 3005 | AutoProgress 历史计数器，待引擎标签/快照补齐 |

> 参考侧偶发 sentinel/未定义打包值（|v|>100，共 31 格）按缺失通道处理，不计入 MAE 与缺口统计。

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
| t5–t8 | 相对上一回合血量 / 场面攻击差值 | **部分**：需上一回合 snapshot（host 维护 prevOwnHp/OppHp/OwnAtk/OppAtk），静态记录无 |
| t9 / t10 | 最近 2 回合出牌计数（Min(10, plays)/5） | **可**：公开 PlayHistory 尾部计数，已在编码器补齐 |
| t11 | `DeckInference.Posterior` 的 maxPosterior | **不可**：搜索推理后验，属私有过程信息 |

**结论（内在冲突）**：若坚持隐藏信息协议（对手手牌身份/后验不可见），t0–t4 与 t11
不可能完全重建。因此 S 级要求的"动作空间/隐藏信息协议完全一致"在不引入私有对手手牌
数据的前提下 **blocked，不可同时满足**；不得用对手手牌或推理后验伪造这 6 个槽位。
t5–t8 由宿主维护上一回合快照后可补；t9/t10 已用公开出牌序列补。

本通道在训练配置 `history_mode=none`（空历史一致）下对前向的实际影响，需在更大夹具复核。

### 4.2 非时间通道残余缺口（待修，不计为可忽略边界差异）

50 局在 0–63（1942）/ 64–83（127）/ 96–127（3005）仍有 bridge 置零；token 集已对齐
（unmatched 0）。集中在：场面攻击/血量/ready 潜力、武器价值、AutoProgress 历史计数器
（108–113、119–121、124–125 等需引擎历史标签或上一回合快照）。这些槽位在升到 A 前必须
清零或逐条登记；审计报告 `dense_gap_by_region` 给出逐槽归因。

### 4.3 隐藏信息协议（刻意不输入，合规）

对手手牌/牌库身份、对手奥秘 cardId 刻意不输入；己方牌库剩余与对手已打出历史可公开提供。
该边界与上游协议一致，不计为缺陷，但与 4.1 的 S 级协议要求存在上表所示的内在冲突。

## 5. 复现命令

```powershell
$py = "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"
Set-Location "D:\DSH\Future\kamidai"

# 跑全部默认固定夹具并聚合 summary.json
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

1. 拆解 50 局 0–63（1942）/ 64–83（127）/ 96–127（3005）非时间缺口，定位是审计重建
   缩放问题还是编码器漏填；清零或逐条登记。
2. host 维护上一回合快照（prevOwnHp/OppHp/OwnAtk/OppAtk），补 temporal t5–t8；
   t9/t10 已用公开 PlayHistory 尾部计数补齐。
3. C# 观测器/合法动作载荷增补（实体 Id、区/侧别、目标英雄标志、带场面随从打出、Position）
   落到 `.tmp/hp-v73-host` 与 `third_party/SoloStone/sim/HsBench` 两份副本，并用
   `dotnet build` 编译验证（当前环境未安装 .NET SDK，待补编译步骤）。
4. 扩大固定夹具到 100–200 局，验证 0 fallback / 0 失败。

### 6.2 可达上限（边界说明）

- **A（≥90%）**：在补齐上述公开可得项、且历史通道对前向影响有限的前提下，有机会达到；
  当前 smoke 89.83% 已贴近阈值。
- **S（≥95% 且协议完全一致）**：在隐藏信息协议下 **不可达**。t0–t4（对手手牌 age/
  mulligan 身份）与 t11（deck 推理后验）必须输入私有对手手牌/搜索过程信息，与协议冲突；
  这部分不得伪造，S 级在此口径下标记为 blocked。
- 价值偏差（-0.138）来自全知评论家（omniscient critic）与桥接公开观测的固有差异，
  不属编码器置零缺陷；排序相关 0.909 表明候选序已高度一致。
