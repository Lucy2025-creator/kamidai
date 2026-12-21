import json, pathlib, datetime

root = pathlib.Path(r"D:\DSH\Future\kamidai")
p = root / "training" / "v77" / "result-v77.json"
u = json.loads(p.read_text(encoding="utf-8"))

v78 = {
    "updatedAt": "2026-12-21 16:59:57",
    "scope": "v7.8 闭环重建：补武器 wAtk/wDur 宽度缺口 + ACTIVATE_LOCATION 动作词表；data-v3 全量重建；data-v3 上 BC 热启动续训；同口径复测 L1 1104 局",
    "changedFiles": [
        "training/v77/encoding.py",
        "training/v77/model_v77.py",
        "training/v77/dataset.py",
        "training/v77/build_data_v2.py",
        "training/v77/train_v77.py",
        "scripts/v77-l1-eval.mjs",
        "training/v77/tests/test_v77.py",
    ],
    "encoding": {
        "globalDim": 20,
        "globalAdded": ["self_wAtk", "self_wDur", "foe_wAtk", "foe_wDur"],
        "actionTypes": ["END_TURN", "HERO_POWER", "MINION_ATTACK", "HERO_ATTACK", "PLAY_CARD", "CHOOSE", "TRADE_CARD", "ACTIVATE_OLD_GOD", "OTHER", "ACTIVATE_LOCATION"],
        "notes": "v75/net/vocab.json 只读不改；本地扩充 actionTypes，load_vocab 覆盖返回；type_emb 按 len(actionTypes)+2 自动增行。"
    },
    "compatLoad": {
        "initCkpt": "training/v77/weights-v77-full-best.pt",
        "loaded": 112,
        "skipped": 2,
        "missing": 2,
        "skippedKeys": ["state_cls.weight(shape)", "type_emb.weight(shape)"],
        "params": 11116836,
        "oldParams": 11115620,
        "policy": "形状一致张量复制；加宽/增行层跳过并随机初始化，需在新数据上重训收敛。"
    },
    "dataV3": {
        "dir": "training/v77/data-v3",
        "shards": 234,
        "rows": 10227843,
        "games": 175500,
        "globalWidth": 20,
        "selfOtherPct": 0.0,
        "foeOtherPct": 0.0,
        "oovTokenCount": 0,
        "oovPct": 0.0,
        "weaponRows": 1444467,
        "weaponRowsPct": 14.1229,
        "actionTypeDist": {"0": 2770624, "1": 512894, "2": 2647422, "3": 412046, "4": 3533857, "5": 351000},
        "zeroSampleTypes": ["TRADE_CARD", "ACTIVATE_OLD_GOD", "ACTIVATE_LOCATION"],
        "manifest": "training/v77/data-v3/manifest.json",
        "audit": "training/v77/data-v3/audit.json",
        "note": "旧 data-v2（补丁前编码）保留未覆盖；分片可续跑。"
    },
    "bc": {
        "result": "training/v77/result-v78-full.json",
        "weightsBest": "training/v77/weights-v78-full-best.pt",
        "weightsLatest": "training/v77/weights-v78-full.pt",
        "epochs": 2,
        "batch": 512,
        "lr": 0.0002,
        "wd": 0.0001,
        "dropout": 0.1,
        "device": "cuda",
        "valShards": [0, 47, 93, 140, 186, 233],
        "valN": 55458,
        "curve": [
            {"epoch": 1, "CE": 0.344, "top1": 0.9854, "valueLogloss": 0.4448, "typeCE": 0.0127, "typeTop1": 0.9958, "deckAcc": 1.0, "bagBCE": 0.002, "sec": 3333.6, "smpPerSec": 2439.0},
            {"epoch": 2, "CE": 0.328, "top1": 0.9916, "valueLogloss": 0.4181, "typeCE": 0.0052, "typeTop1": 0.998, "deckAcc": 1.0, "bagBCE": 0.0018, "sec": 2696.5, "smpPerSec": 3015.2},
        ],
        "best": {"epoch": 2, "score": 0.53705, "CE": 0.328, "top1": 0.9916, "valueLogloss": 0.4181, "typeCE": 0.0052, "typeTop1": 0.998, "deckAcc": 1.0, "bagBCE": 0.0018},
        "oldEp3BestReference": {"CE": 0.3305, "top1": 0.9909, "valueLogloss": 0.4123, "typeCE": 0.0063, "typeTop1": 0.9979, "deckAcc": 1.0, "bagBCE": 0.0018},
        "totalSec": 6069,
    },
    "rlAssessment": {
        "status": "deferred；本轮不做假 RL",
        "sources": [
            {"path": "training/v78-ppo/trajectories.jsonl", "rows": 8338, "fields": ["gameId", "opponent", "side", "turn", "ourClass", "oppClass", "obs", "actions", "actionIndex", "value", "bridgeError", "outcome", "done"], "outcome": {"0": 3963, "1": 4375}, "opponents": ["greedy", "score", "uct-strong"], "reason": "off-policy 专家/贪心决策；无 return/GAE、无新策略 old-logp 比率；样本量小，只能作附加监督/DAgger 参考，不能冒充策略梯度/PPO 回报。"},
            {"path": "training/v77/loop/trajectory/round-001..012.jsonl", "fields": ["episodeId", "obsFeatures", "actionFeatures", "legalMask", "action", "oldLogp", "reward", "value", "done"], "reason": "遗留特征空间，与 V77Net 卡牌 ID/集合编码不兼容；loop/status.json running=false，未持续产出新轨迹。"},
        ],
        "blockers": [
            "需当前策略在 HsSim/引擎内自对弈 rollout，逐局 return/优势，并用新策略重算 old-logp 比率。",
            "遗留 loop 特征空间需先桥接/重编码到 V77Net 输入，oldLogp/reward/value 才能对齐。",
            "在不停止 100M/HsSim 前提下本轮未新增在线 rollout；RL/PPO 第二阶段待 rollout 管线就绪。",
        ],
    },
    "l1Eval": {
        "result": "training/v77/l1/result-v78-full.json",
        "log": "training/v77/l1/v78-full.log",
        "weights": "training/v77/weights-v78-full-best.pt",
        "tag": "v78-full",
        "scope": "69 套 × 8 局/套 × 双向 = 1104 有效局；对手 v65-anchor 启发式；隐藏信息协议；侧车仅推理",
        "games": {"valid": 1104, "wins": 418, "losses": 686, "draws": 0, "failures": 0, "decisions": 70007, "netFirst": 552, "netSecond": 552},
        "winrate": 0.3786,
        "wilson95": {"winrate": 0.3786, "lower": 0.3505, "upper": 0.4076, "n": 1104, "wins": 418},
        "pairedBootstrap95": {"meanDelta": -0.2428, "ci95": [-0.2989, -0.1866], "n": 1104, "B": 2000},
        "signTest": {"pos": 418, "neg": 686, "tie": 0, "n": 1104, "pTwoSided": 0},
        "sideSplit": {"first": {"n": 552, "score": 239, "winrate": 0.433}, "second": {"n": 552, "score": 179, "winrate": 0.3243}},
        "timing": {"wallSec": 479.6, "concurrency": 2, "decisions": 33553, "avgDecisionMs": 28.12, "maxDecisionMs": 16246},
        "gate": {"passPoint": 0.55, "passLower": 0.5, "decision": "reject", "reason": "胜率 37.86% < 0.50"},
        "baselines": [
            {"result": "training/v77/l1/result-v77-full-best.json", "weights": "旧 ep2 best", "valid": 1104, "wins": 405, "losses": 699, "winrate": 0.3668, "wilson95": {"lower": 0.3389, "upper": 0.3957}, "pairedBootstrap95": {"meanDelta": -0.2663, "ci95": [-0.3225, -0.2083]}},
            {"result": "training/v77/l1/result-v77-patch-full.json", "weights": "旧 ep3 best（新桥接）", "valid": 1104, "wins": 418, "losses": 686, "winrate": 0.3786, "wilson95": {"lower": 0.3505, "upper": 0.4076}, "pairedBootstrap95": {"meanDelta": -0.2428, "ci95": [-0.2989, -0.1866]}},
        ],
        "freshRunNote": "33/69 套牌逐套胜负与 patch-full 不同；决策数/墙钟/先后手均不同，总胜负 418/686 相同属巧合。",
    },
    "knownLimitations": [
        "ACTIVATE_LOCATION 嵌入行在 raw BC 数据中零样本；state_cls.weight/type_emb.weight 由旧 checkpoint 跳过、随机初始化，仅 2 epoch 新数据收敛。",
        "现有轨迹不足以支撑真 RL：trajectories.jsonl 8338 行 off-policy 二元 outcome；loop 轨迹遗留特征空间且 running=false。本轮未做策略梯度/PPO 微调，未伪造回报。",
        "L1 对手为锚点启发式，未调用 mcts/强搜索；JS 引擎与 HsSim(SabberStone) 规则存在口径差，残余分布差需后续真实炉石/强对手评测复核。",
        "对手手牌仅张数；网络未见对手手牌内容（隐藏信息合规）。",
        "加宽层随机初始化 + 仅 2 epoch，val vLL 较旧 ep3 略高；value 头与隐藏信息推断能力仍需在线 rollout 与对外挑战打磨。",
    ],
    "artifacts": {
        "doc": "docs/v78-v77-retrain.md",
        "auditScript": "training/v77/audit_data_v3.py",
        "dataDir": "training/v77/data-v3",
        "weightsBest": "training/v77/weights-v78-full-best.pt",
        "weightsLatest": "training/v77/weights-v78-full.pt",
        "bcResult": "training/v77/result-v78-full.json",
        "l1Result": "training/v77/l1/result-v78-full.json",
    },
}

u["v78Retrain"] = v78
p.write_text(json.dumps(u, ensure_ascii=False, indent=2), encoding="utf-8")
print("umbrella updated; keys=", len(u))
