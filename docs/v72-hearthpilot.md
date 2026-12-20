# v72 · HearthPilot 离线权重桥接可行性核查

> 结论先行：**部分可行（partial）**。
>
> - **HP 自对弈链路：已打通（works）**。三个 V6 检查点在本机 CPU torch 下严格加载、官方重建、合成前向通过；用缓存 .NET 10 SDK 构建出实验宿主，`advisor-live-smoke` 全部 PASS；Python 推理服务在 `127.0.0.1:8765` 就绪后，`autostone-rollout` 完成 **2 / 50 / 100 局 HP 自对弈，0 错误**。
> - **HP 作为 KAMIDAI 陪练：仍阻塞（blocked）**。HP 引擎与 KAMIDAI SoloStone 是两套独立模拟器，缺棋盘快照→HP 输入的编码器、缺跨模拟器对局桥接；**本次没有运行任何 KAMIDAI-vs-HP 对局，没有产出 KAMIDAI 对 HP 的胜率，不能声称已战胜（或跑平）HearthPilot。**

## 1. 许可证与研究边界

- 上游仓库：`AmazingAmbudance/HearthPilot`，本地克隆：`third_party/external-ai/amazingambundance-HearthPilot`（该目录已被 `.gitignore` 排除，不入库）。
- 许可证：**AGPL-3.0-or-later**；继承 SabberStone / SoloStone 的 AGPL-3.0、HearthDb 的 MIT、xoroshiro128+ 的 CC0-1.0（见上游 `LICENSE`、`NOTICE`、`fasterstone/LICENSES/`）。
- 边界约束（本次遵守）：权重与上游源码**不复制进 kamidai Web/APK 发布产物，不随 GitHub Release 打包**；下载的检查点与对局原始 jsonl 仅存于本地研究缓存 `D:\DSH\Future\kamidai\.tmp\`（`.tmp/` 已 gitignore）。本目录只保留脚本、日志与证据报告。
- 未执行上游代码的联网行为；检查点以 `weights_only=True` 严格反序列化加载（与上游 `load_checkpoint` 一致），另做了一次 `weights_only=False` 结构探针，仅读取 `type()` 与张量形状，未调用任意对象方法。

## 2. 本机环境实测

| 项 | 实测值 | 说明 |
| --- | --- | --- |
| Python | 3.12.10 | 上游要求 3.10+，满足 |
| PyTorch | 2.15.0+cpu | 上游要求 torch>=2.3，满足 |
| NumPy | 2.5.4 | 满足 |
| CUDA | 不可用（`torch.cuda.is_available()=False`） | BF16 / CUDA Graph 快路径无法运行；本次走 CPU eager（`--device cpu`），torch 单线程 |
| .NET 运行时 | 10.0.12（系统 dotnet） | 仅运行时，无 SDK |
| .NET SDK | **已满足**：缓存 SDK 10.0.402，位于 `.tmp\dotnet-sdk`，经 `.tmp\ss-env.ps1` 设置 `DOTNET_ROOT/PATH` 后可用 | 系统 dotnet 目录下 `--list-sdks` 为空；构建必须先加载该 env 脚本 |
| Node.js | 存在（沙箱运行时） | 协议冒烟测试可选；本次未走 node 协议冒烟 |

可选依赖：`lightgbm`、`scikit-learn` 仅用于上游历史 rerank 实验，**推理路径不需要**；可选 C 扩展 `autostone_native_validate.c` 未编译，存在 Python 回退，非推理必需。

## 3. 上游架构与模型事实（源码核查）

架构（上游 README `exp/`、`fasterstone/`）：

- **.NET 10 模拟器**（SabberStoneCore + HsSim，本地名 FasterStone）：枚举合法动作、采样不可见信息、在模拟器中推演候选路线；通过带帧 TCP 向 Python 推理服务请求策略/估值。
- **Python 推理服务**（PyTorch）：`exp/autostone_gpu_server.py`，按槽位加载检查点，对宿主打包好的状态行做策略打分与价值评估。
- **训练**：ExIt 专家迭代，轨迹分片 → 训练器（`exp/train_autostone.py`，AutoStoneNet 实体 + 历史 Transformer，`eot_mask_version=3`）→ 检查点 → 推理服务。

模型结构（`train_autostone.py`，`AutoConfig` / `AutoStoneNet`）：

- `arch_version=3`，`d_model=256`，`n_heads=8`，`ffn_dim=1024`；3 层 history Transformer + 3 层 state 交叉注意力；`n_plan_tokens=2`。
- 输入：`dense` 128 维向量；tokens（卡牌词表 ID、zone、slot、attrs 44 维、CompIds/CompRoles 各 6）；候选动作（`act_info` 指针、`act_ids`、`act_flags`）；历史事件最多 256（`ev_src/ev_tgt/ev_meta/ev_delta`）。
- 输出：策略头对**宿主枚举的候选动作**打分（非固定离散动作空间）；价值头 3 类 logits；附带 omniscient critic 与 delta advantage head（delta_arch=2）；无 clock head。
- 检查点文件结构：`config(dict)`、`vocab(dict)`、`state_dict(OrderedDict)`、`epoch(int)`；权重全 `torch.float32`。

## 4. 权重加载证据

三个检查点均从 GitHub Release V6 下载，SHA-256 与上游 `SHA256SUMS.txt` 逐一核对一致。

| 检查点 | 大小 | SHA-256（前 16 位） | 可加载 | 权重张量 | 词表 | 配置要点 |
| --- | --- | --- | --- | --- | --- | --- |
| `hearthpilot-r12-eotv3-18k.pt` | 52.19 MB | `fcae5f18b7381193c` | ✅ 严格加载 + 官方重建 + 合成前向通过 | 182 / 13,600,653 参数（state_dict）；重建参数 10,762,637；无 NaN/Inf | 11,084 | history_mode=none，eot_mask_version=3，mask_eot_dead_features=true，use_delta_head=true，delta_arch=2，epoch=3 |
| `hearthpilot-r12a-eotv3-mild-18k.pt` | 52.19 MB | `8409979e1b591e2bf9` | ✅ 同上 | 182 / 13,600,653；重建 10,762,637；无 NaN/Inf | 11,084 | 同上，epoch=3；本次真实对局使用此权重 |
| `hearthpilot-v6-3722-baseline.pt` | 52.17 MB | `35bcf09e9d8e83cb1` | ✅ 同上 | 182 / 13,596,557；重建 10,760,589；无 NaN/Inf | 11,076 | history_mode=full（默认），eot_mask_version=1，epoch=4 |

说明：`paramCount`（state_dict 统计）与 `restoredParamCount`（`model.parameters()` 统计）的差值来自 `sem_emb`、`dense_mean/std` 等**缓冲区**（不计入 parameters），并非缺权重。

代表性张量形状（r12a）：

- `sem_emb` 11085×256；`card_delta.weight` 11085×256；`hist_bos` 1×1×256；`plan_tokens` 1×2×256
- `pol_act.weight` 256×530；`pol_head2.weight` 1×256；`value_head.5.weight` 3×192；`priv_critic.3.weight` 1×192；`delta_adv_head.5.weight` 1×192

**合成前向结果**（输入为零/占位张量，**不是真实局面**，输出不得解读为策略或价值判断）：

- 输出键：`value_logit`、`aux_hp_diff`、`aux_turns_left`、`policy_logits`
- `policy_logits` 形状 1×1；`value_logit` 形状 1；policy/value 输出均为有限值。
- 三个检查点的合成价值样本（仅作数值合理性参考）：r12 `1.4287`、r12a `1.4017`、v6 baseline `1.4763`。

未下载：`card_text_emb_256.json`（26.86 MB）。据上游 README，发布检查点已自带嵌入权重，加载不依赖该文件。

## 5. 第二轮：引擎构建 + 真实 HP 自对弈证据

### 5.1 构建实验宿主

```powershell
. .\.tmp\ss-env.ps1   # 设置 DOTNET_ROOT/PATH 指向 .tmp\dotnet-sdk（10.0.402）
dotnet restore third_party\external-ai\amazingambundance-HearthPilot\exp\Experiment.csproj -p:NuGetAudit=false
dotnet build  third_party\external-ai\amazingambundance-HearthPilot\exp\Experiment.csproj `
  -c Release --no-restore -p:NuGetAudit=false
```

- 结果：**0 错误，11 条警告**（CS0618 过时 API、CS0649 未赋值字段）。
- 产物（`exp\bin\Release\net10.0`）：`Experiment.dll` 3.22 MB / `Experiment.exe`、`HsSim.dll`、`SabberStoneCore.dll` 6.97 MB。
- 实测坑点（已记录在 `build-experiment.log`）：
  - NuGet 漏洞审计缓存访问被拒（NU1900，`C:\Users\Admir\AppData\Local\NuGet\v3-cache\...$ps_api.nuget.org_v3_index.json` denied），用 `-p:NuGetAudit=false` 规避。
  - `dotnet build` 隐式 restore 在陈旧 `obj` 上会报“当文件已存在时，无法创建该文件”；先单独 `dotnet restore`，再 `dotnet build --no-restore` 可通过。
  - 系统 dotnet 只有 runtime；不加载 `ss-env.ps1` 时 `--list-sdks` 为空，构建会报 “No .NET SDKs were found.”

### 5.2 离线快照/效果冒烟（`advisor-live-smoke`）

```powershell
& "third_party\external-ai\amazingambundance-HearthPilot\exp\bin\Release\net10.0\Experiment.exe" advisor-live-smoke
```

- 退出码 **0**；覆盖：快照导入与计划绑定/换目标、武器载荷与回复隐私、历史回合与卡牌效果、英雄攻击恢复、体型组合（Wickerfang/Cho'gall）、召唤抑制/光环/区域触发、手牌重放、溢出保护、任务进度与克隆奖励、token 别名与未支持卡牌告警、组装伤害再入、37.2.0/37.2.2 平衡与标准事件、克苏恩/Amirdrassil/Merithra 进度等用例。
- 该命令不调用 Python 模型，只验证编译后的引擎与快照管线。

### 5.3 推理服务 + HP 自对弈 rollout

启动 CPU 推理服务（加载 r12a mild 检查点）：

```powershell
python third_party\external-ai\amazingambundance-HearthPilot\exp\autostone_gpu_server.py `
  --ckpt0 .tmp\hp-checkpoints\hearthpilot-r12a-eotv3-mild-18k.pt --device cpu --port 8765
# 启动后输出 READY 8765，监听 127.0.0.1:8765
```

自对弈命令（`opp_model=self`，HP 权重 vs HP 权重，**不是** vs KAMIDAI）：

```powershell
& "third_party\external-ai\amazingambundance-HearthPilot\exp\bin\Release\net10.0\Experiment.exe" `
  autostone-rollout "model=gpu:127.0.0.1:8765/0" "opp_model=self" `
  "decks=<HP克隆>\exp\standard-decks-v3722.json" `
  "first=6900400" "seeds=50" "workers=1" "group_k=1" "rollout_k=1" `
  "search_mode=gumbel" "out=.tmp\hp-out\selfplay-100.jsonl"
```

| 批次 | 局数 | 座1胜 / 座2胜 | 平均回合 | 平均决策 | 回合区间 | 错误 |
| --- | --- | --- | --- | --- | --- | --- |
| smoke（seeds=1） | 2 | 0 / 2 | 14.00 | 59 | 12–16 | 0 |
| 50 局（seeds=25） | 50 | 29 / 21 | 19.58 | 96.36 | 11–35 | 0 |
| 100 局（seeds=50） | 100 | 54 / 46 | 18.29 | 91.00 | 9–35 | 0 |

- 100 局批次：4818→9100 决策口径（批次汇总行），平均 18.29 回合 / 91 决策；50 局批次 4818 决策；CPU 单线程下 50 局约 88.7 s（≈1.77 s/局，当时 SoloStone 100M 训练仍在后台运行）。
- 每局记录含双方牌组、胜者、回合、逐步状态（Dense128/Tokens/Events）、候选动作与选中序号、旧日志概率/价值概率；原始 jsonl 在 `.tmp\hp-out\`（gitignored）。
- **口径声明**：以上全部为 HP 自对弈结果，**不代表** HP 对 KAMIDAI SoloStone 的水平；样本内座次胜负接近（54:46），不能作为对战胜率结论。

## 6. 剩余阻塞点与缺失依赖

| # | 阻塞项 | 状态 | 证据 / 影响 |
| --- | --- | --- | --- |
| 1 | .NET 10 SDK | 已满足（缓存 10.0.402） | 见 5.1；必须先加载 `.tmp\ss-env.ps1`，系统 dotnet 无 SDK。 |
| 2 | 预编译引擎宿主 | 已本地构建 | 产物在 `exp\bin\Release\net10.0`，未复制进发布产物；合法动作枚举与规则由该 .NET 宿主提供，Python 侧无规则引擎。 |
| 3 | 棋盘快照 → 模型输入的 Python 编码器 | **缺失** | 模型输入 schema（Dense128、Tokens[Attrs 44/CompIds 6]、Events）由上游 .NET 宿主 `BuildLiveSnapshot` 生成；克隆内没有可把 KAMIDAI 对局状态构造为 `encode_state` 行的适配器。HP 引擎与 KAMIDAI SoloStone 是两套独立模拟器。 |
| 4 | CUDA / BF16 / CUDA Graph | 不可用 | 本机无 GPU；BF16 与 CUDA Graph 快路径需要匹配驱动的 CUDA 版 PyTorch，仅 CPU eager 可走；大规模对局需补 GPU 环境或多 worker 排队 RPC。 |
| 5 | 可选 C 扩展 `autostone_native_validate.c` | 未编译 | 需 gcc；缺失时回退 Python 打包/校验，非推理必需。 |
| 6 | 卡牌文本向量 `card_text_emb_256.json` | 未下载 | 检查点自带嵌入权重，加载不依赖；后续如需扩展词表再取。 |

## 7. 可复现命令（Windows PowerShell 7）

```powershell
# 研究缓存目录（.tmp/ 已 gitignore，不进入发布产物）
. .\.tmp\ss-env.ps1
$env:HP_CHECKPOINT_DIR='D:\DSH\Future\kamidai\.tmp\hp-checkpoints'
$py="C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe"

# 1) 结构加载 / 官方重建 / 合成前向核查
& $py training\v72\hearthpilot\inspect_checkpoints.py

# 2) 汇总自对弈 jsonl（原始 jsonl 在 .tmp\hp-out）
& $py training\v72\hearthpilot\rollout_stats.py

# 3) 生成 / 刷新 feasibility.json（读取 load_report.json 与 rollout-stats.json，数值不手工转录）
& $py training\v72\hearthpilot\build_feasibility.py

# 4) 构建实验宿主（先 restore，再 --no-restore 构建）
dotnet restore third_party\external-ai\amazingambundance-HearthPilot\exp\Experiment.csproj -p:NuGetAudit=false
dotnet build  third_party\external-ai\amazingambundance-HearthPilot\exp\Experiment.csproj `
  -c Release --no-restore -p:NuGetAudit=false

# 5) 离线快照冒烟
& "third_party\external-ai\amazingambundance-HearthPilot\exp\bin\Release\net10.0\Experiment.exe" advisor-live-smoke

# 6) 起 CPU 推理服务后跑 HP 自对弈（命令见 5.3）
```

## 8. 下一步工作（按顺序）

1. **跨模拟器桥接**（核心缺口）：方案 A — 由 HP 宿主出决策、回传给 KAMIDAI UI/对局流程；方案 B — 把 HP 状态编码（Dense128/Tokens/Events）移植到 KAMIDAI 快照后再对局。两条路都需要先解决牌组/卡牌标识与隐藏信息协议的对齐。
2. 桥接打通后做配对 rollout：交换先后手、固定牌组、扩大样本（≥数百局），再报告配对胜率；在此之前**不得**声称 HP 已被战胜或跑平。
3. 大规模对局性能：补装匹配 CUDA 的 PyTorch 以启用 BF16/CUDA Graph 快路径；或在多 worker 下排队 RPC，避免单线程 CPU 成为瓶颈。
4. 保持 AGPL 边界：检查点与上游源码仅留本地研究缓存（`.tmp`，已 gitignore），禁止打包进 kamidai Web/Android Release。

## 9. 证据路径

- 脚本：`training/v72/hearthpilot/inspect_checkpoints.py`、`training/v72/hearthpilot/build_feasibility.py`、`training/v72/hearthpilot/rollout_stats.py`
- 加载证据：`training/v72/hearthpilot/inspect-checkpoints.log`、`training/v72/hearthpilot/load_report.json`
- 对局统计：`training/v72/hearthpilot/rollout-stats.json`
- 构建/运行日志：`training/v72/hearthpilot/build-experiment.log`、`training/v72/hearthpilot/smoke-advisor-live.log`、`training/v72/hearthpilot/smoke-gpu-server.log`、`training/v72/hearthpilot/smoke-autostone-rollout.log`、`training/v72/hearthpilot/smoke-autostone-rollout-50.log`、`training/v72/hearthpilot/smoke-autostone-rollout-100.log`
- 可行性摘要：`training/v72/hearthpilot/feasibility.json`
- 上游源码：`third_party/external-ai/amazingambundance-HearthPilot/README.md`、`exp/train_autostone.py`、`exp/autostone_gpu_server.py`

> 上游 README 中记载的对局胜率（v5/GoldenPilot、v6/v5、当前版本/v6-3722 等）均为**作者侧评测结果**，本仓库未复现；本文不将其作为 KAMIDAI 的能力结论。
