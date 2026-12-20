"""v74 强对手注册表生成脚本。

从 .tmp 的 smoke 实测 JSON 重建 opponents 注册表与各对手条目；
blocked-ports.json 登记老仓库阻塞原因与源码不可得算法（独立实现，未移植第三方代码）。
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OPP = ROOT / "training" / "v74" / "opponents"
OPP.mkdir(parents=True, exist_ok=True)


def load(name: str) -> dict:
    return json.loads((ROOT / ".tmp" / name).read_text(encoding="utf-8"))


def main() -> None:
    uct_greedy = load("v74-smoke-uct-greedy.json")
    la_greedy = load("v74-smoke-lookahead-greedy.json")
    uct_la = load("v74-smoke-uct-lookahead.json")

    uct_entry = {
        "id": "uct-strong",
        "kind": "mcts",
        "implementation": "自研公开算法（UCB1 + 两层 MCTS + 贪心 rollout + 终局判定）",
        "params": {"playouts": 32, "depth": 10, "c": 1.414},
        "smoke": [
            {"vs": "greedy", **{k: uct_greedy[k] for k in
             ("games", "wins", "losses", "winrate", "ci95Lower", "ci95Upper",
              "avgTurns", "avgDecisionMs", "failures", "wallSeconds")}},
            {"vs": "lookahead", **{k: uct_la[k] for k in
             ("games", "wins", "losses", "winrate", "ci95Lower", "ci95Upper",
              "avgTurns", "avgDecisionMs", "failures", "wallSeconds")}},
        ],
    }
    la_entry = {
        "id": "lookahead",
        "kind": "minimax",
        "implementation": "自研公开算法（2-ply minimax + 对手贪心最优回复 + 斩杀直选）",
        "params": {"ply": 2},
        "smoke": [
            {"vs": "greedy", **{k: la_greedy[k] for k in
             ("games", "wins", "losses", "winrate", "ci95Lower", "ci95Upper",
              "avgTurns", "avgDecisionMs", "failures", "wallSeconds")}},
        ],
    }

    registry = {
        "schema": 1,
        "entries": [
            {"id": "random", "kind": "baseline", "note": "随机合法动作基线"},
            {"id": "greedy", "kind": "baseline", "note": "贪心场面价值基线"},
            {"id": "score", "kind": "baseline", "note": "启发式打分基线"},
            {"id": "mcts", "kind": "mcts", "note": "内置 MCTS 基线"},
            {"id": "uct-strong", "kind": "mcts"},
            {"id": "lookahead", "kind": "minimax"},
        ],
    }

    blocked = {
        "schema": 1,
        "blockedRepositories": [
            {"repo": "adockhorn/HearthstoneAICompetition", "commit": "c73d7a732279f78e1c22ce87fd1ec7e79c2f1c41",
             "date": "2020-06-29", "reason": "legacy .NET Framework + 2020 老 core 分叉，无 .NET 10 target"},
            {"repo": "arhow/SabberStoneCoreAi", "commit": "0e0979086a90451840e4e196970064ecdf2854b9",
             "date": "2019-09-06", "reason": "老 SabberStone API 耦合"},
            {"repo": "hwulfmeyer/HearthstoneAICompetition2018", "commit": "502c86b226b41079325a1a73c134ef552107340a",
             "date": "2018-06-28", "reason": "2018 legacy 工程，卡池/规则版本差距大"},
            {"repo": "peter1591/hearthstone-ai", "commit": "c868b2a532c23ec4ff77b4f88f2ae37208416e8a",
             "date": "2018-03-02", "reason": "C# agents 绑定自研 C++ 引擎（tiny-dnn）"},
        ],
        "unavailableAlgorithms": [
            {"name": "SebastianMiller Dynamic Lookahead", "reason": "公开参考源码不可得"},
            {"name": "BotPredatorMCTS", "reason": "公开参考源码不可得"},
            {"name": "UCTHunter (peter1591 同名 C# 类)", "reason": "公开参考源码不可得"},
        ],
        "note": "uct-strong / lookahead 为本仓库独立实现的公开算法，未移植上述仓库代码。",
    }

    (OPP / "registry.json").write_text(json.dumps(registry, ensure_ascii=False, indent=2), encoding="utf-8")
    (OPP / "uct-strong.json").write_text(json.dumps(uct_entry, ensure_ascii=False, indent=2), encoding="utf-8")
    (OPP / "lookahead.json").write_text(json.dumps(la_entry, ensure_ascii=False, indent=2), encoding="utf-8")
    (OPP / "blocked-ports.json").write_text(json.dumps(blocked, ensure_ascii=False, indent=2), encoding="utf-8")
    print("registry", [e["id"] for e in registry["entries"]])


if __name__ == "__main__":
    main()
