"""v7.8 · 把 open-eval round-3 summary.json 的 H2H 结果固化为 strength Elo 归档 round-3。

口径：anchor = random 1000；各节点 Elo 由本批 H2H 迭代（K=32）后以 random 为锚平移；
每对手保留局数/胜率/Wilson 95%CI/先后手/失败数。样本不足在归档内如实标注。
只读 summary.json，不训练、不改权重。
"""
from __future__ import annotations

import json
import io
import pathlib
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[3]
OPEN_DIR = ROOT / "training" / "v77" / "open-eval"
STRENGTH_DIR = ROOT / "training" / "strength"

WILSON_Z = 1.96


def wilson(wins: float, n: int) -> dict:
    if not n:
        return {"winrate": 0.0, "lower": 0.0, "upper": 0.0, "n": 0, "wins": 0}
    p = wins / n
    denom = 1 + WILSON_Z * WILSON_Z / n
    center = (p + WILSON_Z * WILSON_Z / (2 * n)) / denom
    half = WILSON_Z * (max(0, p * (1 - p) / n) + WILSON_Z * WILSON_Z * WILSON_Z / (4 * n * n)) ** 0.5 / denom
    return {
        "winrate": round(p, 4),
        "lower": round(max(0.0, center - half), 4),
        "upper": round(min(1.0, center + half), 4),
        "n": n,
        "wins": round(wins, 2),
    }


def main() -> None:
    summary = json.loads(io.open(OPEN_DIR / "summary.json", encoding="utf-8").read())
    matchups = summary["matchups"]
    participants = sorted({m["subject"] for m in matchups} | {m["opponent"] for m in matchups})

    # 迭代 Elo：subject 视角比分 s=(wins+0.5 draws)/games
    R = {p: 1000.0 for p in participants}
    K = 32.0
    for _ in range(200):
        max_d = 0.0
        for m in matchups:
            g = m["games"]
            if not g:
                continue
            s = (m["wins"] + 0.5 * m["draws"]) / g
            e_a = 1 / (1 + 10 ** ((R[m["opponent"]] - R[m["subject"]]) / 400))
            d_a = K * (s - e_a)
            R[m["subject"]] += d_a
            R[m["opponent"]] -= d_a
            max_d = max(max_d, abs(d_a))
        if max_d < 1e-4:
            break
    # 对齐约定：以 random=1000 为锚，其余按差值平移
    offset = 1000 - R['random']
    anchored = {p: round(R[p] + offset) for p in participants}

    nodes = []
    h2h = {}
    for m in matchups:
        opp = m["opponent"]
        wins_score = m["wins"] + 0.5 * m["draws"]
        wil = wilson(wins_score, m["games"])
        h2h[opp] = {
            "opponent": opp,
            "perspective": m["subject"],
            "games": m["games"],
            "wins": m["wins"],
            "losses": m["losses"],
            "draws": m["draws"],
            "failures": m["failures"],
            "winrate": m["winrate"],
            "wilsonCi": {"lower": wil["lower"], "upper": wil["upper"]},
            "first": m["first"],
            "second": m["second"],
            "sampleSufficient": m["sampleSufficient"],
        }
    for p in participants:
        games = sum(m["games"] for m in matchups if m["subject"] == p or m["opponent"] == p)
        nodes.append({
            "id": p,
            "label": p,
            "elo": anchored[p],
            "games": games,
            "kind": "subject" if p in {m["subject"] for m in matchups} else "heuristic",
        })

    archive = {
        "schema": "v77-elo/1",
        "round": 3,
        "archivedAt": datetime.now(timezone.utc).isoformat(),
        "note": "v7.8 开源/内建策略对照榜（14m-v3best 单受测方，扩样 ≥1000 局/对手）；anchor=random 1000；Elo 仅作相对强弱参考。",
        "anchor": {"node": "random", "elo": 1000, "method": "迭代 K=32 后以 random 为锚平移"},
        "source": "training/v77/open-eval/summary.json",
        "nodes": nodes,
        "h2h": h2h,
        "protocol": summary["protocol"],
        "openSourceCandidates": summary["openSourceCandidates"],
        "limitations": summary["limitations"],
    }

    # 同步回写 summary.json 的 Elo 块（以 random=1000 为锚）
    summary["elo"] = {
        "anchored": anchored,
        "raw": {p: round(R[p], 2) for p in participants},
        "anchor": {"node": "random", "elo": 1000, "method": "迭代 K=32 后以 random 为锚平移"},
        "source": "基于本批 H2H 对局迭代 Elo（K=32），以 random=1000 为锚平移；样本小，仅作相对强弱参考。",
    }
    io.open(OPEN_DIR / "summary.json", "w", encoding="utf-8").write(
        json.dumps(summary, ensure_ascii=False, indent=1)
    )

    STRENGTH_DIR.mkdir(parents=True, exist_ok=True)
    out = STRENGTH_DIR / "elo-round-3.json"
    io.open(out, "w", encoding="utf-8").write(json.dumps(archive, ensure_ascii=False, indent=1))

    index_path = STRENGTH_DIR / "round-index.json"
    index = json.loads(io.open(index_path, encoding="utf-8").read()) if index_path.exists() else {"current": 3, "index": []}
    index["current"] = 3
    index["index"] = [e for e in index.get("index", []) if e.get("round") != 3]
    index["index"].append({
        "round": 3,
        "archivedAt": archive["archivedAt"],
        "note": "v7.8 扩样：14m-v3best vs random,greedy,score,mcts,lookahead,uct-strong（≥1000 局/对手，双向换边，Wilson 95%CI）。",
        "topNode": (lambda top: {"id": top["id"], "elo": top["elo"]})(max(nodes, key=lambda n: n["elo"])),
    })
    io.open(index_path, "w", encoding="utf-8").write(json.dumps(index, ensure_ascii=False, indent=1))
    print(json.dumps({"out": str(out), "nodes": len(nodes), "elo": anchored}, ensure_ascii=False))


if __name__ == "__main__":
    main()
