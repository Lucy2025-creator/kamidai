"""v73/v74 HP 批次审计：从 .tmp 原始 JSONL 重算胜率、Wilson CI、HP 决策/失败计数。

输出 training/v74/hp/winrate-audit.json。不重跑对局；源文件缺失的批次不伪造。
"""
from __future__ import annotations

import glob
import json
import math
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def wilson(w: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return 0.0, 0.0
    p = w / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return round(max(0.0, c - h), 4), round(min(1.0, c + h), 4)


def audit_file(path: Path) -> dict:
    recs = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]
    n = len(recs)
    wins = sum(1 for r in recs if r.get("kamidaWon"))
    lo, hi = wilson(wins, n)
    hp_dec = max(int(r.get("hpDecisions") or 0) for r in recs) if recs else 0
    hp_fail = max(int(r.get("hpFailures") or 0) for r in recs) if recs else 0
    total_dec = sum(int(r.get("decisions") or 0) for r in recs)
    by_deck: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for r in recs:
        k = r.get("deckA", "unknown")
        by_deck[k][0] += 1
        by_deck[k][1] += 1 if r.get("kamidaWon") else 0
    decks = []
    for k, (dn, dw) in sorted(by_deck.items()):
        dlo, dhi = wilson(dw, dn)
        decks.append({"deck": k, "games": dn, "wins": dw,
                      "winrate": round(dw / dn, 4) if dn else 0.0,
                      "ciLower": dlo, "ciUpper": dhi})
    return {
        "file": path.name,
        "games": n,
        "wins": wins,
        "winrate": round(wins / n, 4) if n else 0.0,
        "ci95Lower": lo,
        "ci95Upper": hi,
        "totalDecisions": total_dec,
        "hpDecisions": hp_dec,
        "hpDecisionShare": round(hp_dec / total_dec, 4) if total_dec else 0.0,
        "hpFailures": hp_fail,
        "perDeck": decks,
    }


def main() -> None:
    patterns = [
        str(ROOT / ".tmp" / "hp-v73-out" / "games-*.jsonl"),
        str(ROOT / ".tmp" / "hp-v74-out" / "games-*.jsonl"),
    ]
    files = sorted({f for p in patterns for f in glob.glob(p)})
    batches = [audit_file(Path(f)) for f in files]
    out = {"batches": batches, "note": "B-/B+ 桥接口径实验胜率，不代表满血 HP 强度；详见 docs/v74-hp-winrate-analysis.md"}
    dest = ROOT / "training" / "v74" / "hp" / "winrate-audit.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    for b in batches:
        print(b["file"], b["games"], b["winrate"], b["ci95Lower"], b["hpFailures"])
    print("out", dest)


if __name__ == "__main__":
    main()
