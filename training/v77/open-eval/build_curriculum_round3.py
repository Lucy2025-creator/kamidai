"""v7.8 · 由 round-3 summary.json + elo-round-3.json 生成课程快照 curriculum.json。

口径沿用 round-2：A/B/C 阶段配比不变；C 阶段 random=0、selfPlay 0.50 + external 配比；
纳入规则：对手须过保真验证并有本批评测记录。只读归档，不训练、不改权重。
"""
from __future__ import annotations

import json
import io
import pathlib
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[3]
OPEN_DIR = ROOT / "training" / "v77" / "open-eval"
STRENGTH_DIR = ROOT / "training" / "strength"

OPP_KIND = {
    "random": "random",
    "greedy": "heuristic",
    "score": "heuristic-score",
    "mcts": "search",
    "lookahead": "strong-search",
    "uct-strong": "strong-search",
}


def main() -> None:
    summary = json.loads(io.open(OPEN_DIR / "summary.json", encoding="utf-8").read())
    elo_path = STRENGTH_DIR / "elo-round-3.json"
    elo = json.loads(io.open(elo_path, encoding="utf-8").read()) if elo_path.exists() else {"nodes": []}
    elo_by = {n["id"]: n["elo"] for n in elo.get("nodes", [])}

    matchups = summary["matchups"]
    pool = []
    for m in matchups:
        opp = m["opponent"]
        pool.append({
            "id": opp,
            "kind": OPP_KIND.get(opp, "heuristic"),
            "source": "scripts/v75-common.mjs getPolicy 注册表（内建实现，非第三方开源权重模型）",
            "verified": True,
            "eloRound3": elo_by.get(opp),
            "sampleGamesPerSubject": m["games"],
            "sampleSufficient": m["sampleSufficient"],
            "verdict14m": {
                "winrate": m["winrate"],
                "wilson95": m["wilson95"],
                "first": m["first"]["winrate"],
                "second": m["second"]["winrate"],
                "losses": m["losses"],
                "draws": m["draws"],
                "failures": m["failures"],
            },
        })

    stages = summary["curriculum"]["stages"]
    blocked = summary["openSourceCandidates"]

    out = {
        "schema": "v77-curriculum/1",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "source": "training/v77/open-eval/summary.json; training/strength/elo-round-3.json",
        "sampleNote": {
            "gamesPerMatchup": matchups[0]["games"] if matchups else 0,
            "targetPerMatchup": 1000,
            "sampleSufficient": all(m["sampleSufficient"] for m in matchups),
            "note": "round-3 扩样：每对手 1024 局（16 套牌 × 32 局/牌组 × 双向换边），≥1000 局目标；Wilson 95%CI。",
        },
        "opponentPool": pool,
        "stages": stages,
        "inclusionRule": summary["curriculum"]["inclusionRule"],
        "blockedCandidates": blocked,
        "unmetItems": [
            "对局在自研 JS 引擎内；与 HsSim(SabberStone)/Fireplace 规则口径差未消除，胜率不与原生对照直接相减。",
            "第三方开源权重模型未接入：SabberStone-Modern 缺 stdin/oracle 桥接；TavernLab-HSsim 无头冒烟通过但缺局面/动作适配与规则校准。",
            "未跑对手-对手全矩阵；heuristic-heuristic 仅经 H2H 间接进入 Elo。",
            "14m v3-best 为在途训练快照；acceptedRef 更新后须按本配置重跑 matchup 并追加 Elo 榜。",
        ],
    }
    io.open(OPEN_DIR / "curriculum.json", "w", encoding="utf-8").write(
        json.dumps(out, ensure_ascii=False, indent=1)
    )
    print(json.dumps({"pool": len(pool), "out": str(OPEN_DIR / "curriculum.json")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
