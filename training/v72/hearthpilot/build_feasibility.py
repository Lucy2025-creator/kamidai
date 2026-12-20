"""Build feasibility.json from captured evidence (research-only).

Reads:
  - load_report.json        (checkpoint load / official reconstruct / synthetic forward)
  - rollout-stats.json      (HP self-play rollout aggregates)
Writes:
  - feasibility.json        (this deliverable)

Reproduce:
  python inspect_checkpoints.py
  python rollout_stats.py
  python build_feasibility.py
"""

import json
from pathlib import Path

OUT = Path(__file__).resolve().parent
report = json.loads((OUT / "load_report.json").read_text(encoding="utf-8"))
rollout = json.loads((OUT / "rollout-stats.json").read_text(encoding="utf-8"))

REP_KEYS = [
    "sem_emb", "card_delta.weight", "hist_bos", "plan_tokens", "tok_proj.weight",
    "pol_act.weight", "pol_head2.weight", "value_head.5.weight",
    "priv_critic.3.weight", "delta_adv_head.5.weight",
]


def representative_shapes(shapes: dict) -> dict:
    return {key: shapes[key] for key in REP_KEYS if key in shapes}


weights = []
for ckpt in report["checkpoints"]:
    weights.append({
        "name": ckpt["name"],
        "sizeMB": ckpt["sizeMB"],
        "sha256": ckpt["sha256"],
        "sha256MatchesRelease": ckpt["sha256MatchesRelease"],
        "loadable": bool(ckpt.get("rawLoadWeightsOnly") and ckpt.get("officialReconstruct")),
        "keys": ckpt["stateDictKeys"],
        "paramCount": ckpt["paramCount"],
        "restoredParamCount": ckpt.get("restoredParamCount"),
        "vocabSize": ckpt["vocabSize"],
        "dtypes": ckpt.get("dtypes"),
        "nonFiniteTensors": ckpt.get("nonFiniteTensors"),
        "config": ckpt["config"],
        "looseUnpickleWeightsOnlyFalse": ckpt.get("looseLoadWeightsOnlyFalse"),
        "forwardSmokeOnSyntheticInput": ckpt.get("forwardSmoke"),
        "representativeShapes": representative_shapes(ckpt.get("tensorShapes", {})),
    })

deps_missing = [
    {
        "id": "dotnet-sdk",
        "item": ".NET 10 SDK 10.0.402+",
        "status": "satisfied-via-cached-sdk",
        "evidence": "本机缓存 SDK 位于 .tmp\\dotnet-sdk（dotnet.exe），通过 .tmp\\ss-env.ps1 设置 DOTNET_ROOT/PATH 后 `dotnet --list-sdks` 显示 10.0.402。系统 dotnet 仅有 runtime 10.0.12。构建命令：先 `dotnet restore`，再 `dotnet build --no-restore -p:NuGetAudit=false`；`dotnet build` 隐式 restore 在陈旧 obj 上会报“当文件已存在时，无法创建该文件”，NuGet 漏洞审计缓存访问被拒（NU1900），用 `-p:NuGetAudit=false` 规避。",
    },
    {
        "id": "engine-binary",
        "item": "FasterStone/SabberStone 引擎与 Experiment 宿主",
        "status": "built-locally",
        "evidence": "实验构建产物：exp\\bin\\Release\\net10.0 下 Experiment.dll(3.22MB)/Experiment.exe、HsSim.dll、SabberStoneCore.dll(6.97MB)。产物仅在本地 third_party 研究克隆与 .tmp 中，未复制进 kamidai 发布产物；11 条警告（CS0618 过时 API、CS0649 未赋值字段），0 错误。",
    },
    {
        "id": "state-encoder",
        "item": "把 KAMIDAI 棋盘快照编码成模型输入的纯 Python 适配器",
        "status": "missing",
        "evidence": "模型输入（Dense128、Tokens[Attrs 44 维/CompIds 6]、Events 最多 256）由上游 .NET 宿主 BuildLiveSnapshot 生成；本次真实对局走的就是该上游宿主。克隆内没有可从 KAMIDAI 对局状态构造 encode_state 行的编码器，HP 引擎与 KAMIDAI SoloStone 是两套独立模拟器。",
    },
    {
        "id": "cuda",
        "item": "CUDA / BF16 / CUDA Graph 快速推理路径",
        "status": "unavailable",
        "evidence": "torch.cuda.is_available()=False；BF16 与 CUDA Graph 快路径需要匹配驱动的 CUDA 版 PyTorch。本次在 CPU eager（--device cpu）上完成加载、合成前向与 HP 自对弈对局；torch.set_num_threads(1)，单线程 CPU 推理。",
    },
    {
        "id": "native-validate-extension",
        "item": "可选 C 扩展 autostone_native_validate.c（gcc 编译）",
        "status": "not-built",
        "evidence": "未编译；模块在缺失时返回 NotImplemented 并走 Python 打包/校验回退，非推理必需。",
    },
    {
        "id": "card-text-embeddings",
        "item": "card_text_emb_256.json（26.86 MB 文本向量）",
        "status": "not-downloaded",
        "evidence": "据上游 README，发布检查点已自带嵌入权重，加载不依赖该文件；本次未下载。",
    },
    {
        "id": "python-core-deps",
        "item": "Python 核心推理依赖",
        "status": "satisfied",
        "evidence": "Python 3.12.10 / torch 2.15.0+cpu / numpy 2.5.4 已满足；lightgbm、scikit-learn 仅为历史 rerank 实验可选，推理路径不需要。",
    },
]

# Aggregate rollout evidence (HP self-play only).
batches = []
for b in rollout["batches"]:
    batches.append({
        "file": b["file"],
        "games": b["games"],
        "winner1": b["winner1"],
        "winner2": b["winner2"],
        "avgTurns": b["avgTurns"],
        "avgDecisions": b["avgDecisions"],
        "maxTurns": b["maxTurns"],
        "minTurns": b["minTurns"],
    })

feasibility = {
    "found": True,
    "source": {
        "repo": "AmazingAmbudance/HearthPilot",
        "localClone": "third_party/external-ai/amazingambundance-HearthPilot",
        "releaseTag": "V6",
        "license": "AGPL-3.0-or-later（SabberStone/SoloStone 继承 AGPL-3.0；HearthDb MIT；xoroshiro128+ CC0-1.0）",
        "researchBoundary": "仅本地离线研究；权重与源码不进入 kamidai Web/APK 发布产物，不随 Release 打包。",
    },
    "environment": report["environment"],
    "weights": weights,
    "depsMissing": deps_missing,
    "bridgeStatus": "partial",
    "bridgeDimensions": {
        "hpSelfPlay": "works",
        "kamidaiOpponent": "blocked",
        "explanation": (
            "已验证：加载的 HP 权重可驱动 HP 自家引擎完成真实对局（HP 自对弈）。"
            "未完成：HP 权重尚未与 KAMIDAI SoloStone AI 对接；两套模拟器之间没有桥接适配器，"
            "本次没有运行任何 KAMIDAI-vs-HP 对局，也没有产出 KAMIDAI 对 HP 的胜率。"
        ),
    },
    "smokeEvidence": {
        "advisorLiveSmoke": "advisor-live-smoke 全部通过，退出码 0；覆盖快照导入、计划绑定/换目标、武器载荷、历史回合、体型组合、溢出保护、任务进度、token 别名、组装伤害再入、37.2.0/37.2.2 平衡等用例。",
        "gpuServer": "autostone_gpu_server.py --ckpt0 hearthpilot-r12a-eotv3-mild-18k.pt --device cpu --port 8765，启动后输出 READY 8765 并监听 127.0.0.1:8765。",
        "rolloutBatches": batches,
        "rolloutNote": "全部为 HP-vs-HP 自对弈（opp_model=self）；100 局批次 errors=0，9100 决策，平均 18.29 回合/91 决策；50 局批次 4818 决策。局数统计见 rollout-stats.json，原始 jsonl 在 .tmp\\hp-out（gitignored）。",
    },
    "errorSummary": (
        "三个 V6 检查点在 CPU torch 下均能以 weights_only=True 严格加载，官方 load_checkpoint 可按 config 重建并 strict load_state_dict；"
        "合成占位输入上一次 CPU 前向输出有限。用缓存 .NET 10 SDK 构建实验宿主成功（0 错误），advisor-live-smoke 通过；"
        "Python 推理服务在 127.0.0.1:8765 就绪后，autostone-rollout 完成 2/50/100 局 HP 自对弈，0 错误。"
        "剩余阻塞：缺 KAMIDAI 棋盘→HP 输入的编码器、缺两套模拟器之间的对局桥接；CUDA 不可用；HP 权重未与 KAMIDAI SoloStone 实战对照，未测胜率。"
    ),
    "whatWasVerified": [
        "权重真实存在于 GitHub Release V6；本地研究副本 SHA-256 与上游 SHA256SUMS.txt 一致。",
        "检查点顶层结构：config(dict)、vocab(dict)、state_dict(OrderedDict)、epoch(int)；182 个权重张量，全 float32，无 NaN/Inf。",
        "模型架构：arch_version=3，d_model=256，8 头，3 层 history + 3 层 state 交叉注意力；策略头对宿主枚举的候选动作打分；价值头 3 类 logits；附带 omniscient critic 与 delta advantage head。",
        "实验宿主在本机用缓存 SDK 构建通过；advisor-live-smoke 离线快照/效果用例全部 PASS。",
        "HP 权重驱动 HP 引擎完成真实自对弈：100 局批次 54 胜(座1)/46 胜(座2)，平均 18.29 回合、91 决策，0 错误。",
    ],
    "nextSteps": [
        "若要把 HP 作为 KAMIDAI 陪练：先在两套模拟器之间建桥接——方案 A 由 HP 宿主出决策、回传给 KAMIDAI UI/对局流程；方案 B 把 HP 的状态编码（Dense128/Tokens/Events）移植到 KAMIDAI 快照后再对局。",
        "桥接打通后做配对 rollout：交换先后手、固定牌组、扩大样本（≥数百局），再报告配对胜率；在此之前不得声称 HP 已被战胜或跑平。",
        "CPU 单线程推理较慢；如需大规模对局，补装匹配 CUDA 的 PyTorch 以启用 BF16/CUDA Graph 快路径，或在多 worker 下排队 RPC。",
        "保持 AGPL 边界：检查点与上游源码仅留本地研究缓存（.tmp，已 gitignore），禁止打包进 kamidai Web/Android Release。",
    ],
    "evidencePaths": [
        "training/v72/hearthpilot/inspect_checkpoints.py",
        "training/v72/hearthpilot/inspect-checkpoints.log",
        "training/v72/hearthpilot/load_report.json",
        "training/v72/hearthpilot/build_feasibility.py",
        "training/v72/hearthpilot/rollout_stats.py",
        "training/v72/hearthpilot/rollout-stats.json",
        "training/v72/hearthpilot/build-experiment.log",
        "training/v72/hearthpilot/smoke-advisor-live.log",
        "training/v72/hearthpilot/smoke-gpu-server.log",
        "training/v72/hearthpilot/smoke-autostone-rollout.log",
        "training/v72/hearthpilot/smoke-autostone-rollout-50.log",
        "training/v72/hearthpilot/smoke-autostone-rollout-100.log",
        "third_party/external-ai/amazingambundance-HearthPilot/README.md",
        "third_party/external-ai/amazingambundance-HearthPilot/exp/train_autostone.py",
        "third_party/external-ai/amazingambundance-HearthPilot/exp/autostone_gpu_server.py",
    ],
    "claimsBoundary": (
        "HP 权重已能驱动 HP 引擎自对弈；但未接入为 KAMIDAI 陪练，没有进行 KAMIDAI-vs-HP 对局或胜率评测，"
        "不能声称已战胜（或跑平）HearthPilot。"
    ),
}

(OUT / "feasibility.json").write_text(
    json.dumps(feasibility, ensure_ascii=False, indent=2), encoding="utf-8"
)
print(f"wrote {OUT / 'feasibility.json'}")
