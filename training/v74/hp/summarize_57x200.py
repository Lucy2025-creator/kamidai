"""汇总 57 套镜像 × 200 局 HP 批量评测（shard-*.jsonl）。

输出 training/v74/hp/summary-57x200.json：
- 整体胜率 + Wilson 95% CI；先手/后手拆分；
- 每套局数/胜率/Wilson CI，标注未达标套牌（胜率 ≤50% 或 CI 下界 ≤50%）；
- HP 决策数、fallback/失败计数与比例；失败类别未在 host 侧拆分，如实标注。
不伪造：样本不足/仍在后台运行时 state 标 running 并给出已跑局数。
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


def main() -> None:
    files = sorted(glob.glob(str(ROOT / ".tmp" / "hp-v74-out" / "shard-*.jsonl")))
    files = [f for f in files if "probe" not in f]
    recs = []
    for f in files:
        for line in Path(f).read_text(encoding="utf-8").splitlines():
            if line.strip():
                recs.append(json.loads(line))

    n = len(recs)
    wins = sum(1 for r in recs if r.get("kamidaWon"))
    lo, hi = wilson(wins, n)
    decisions = sum(int(r.get("decisions") or 0) for r in recs)
    # hpDecisions/hpFailures 是 host 内累计计数器，逐条记录携带运行值；取每文件最大值再跨文件相加。
    hp_decisions = 0
    hp_failures = 0
    for f in files:
        fr = [json.loads(l) for l in Path(f).read_text(encoding="utf-8").splitlines() if l.strip()]
        if fr:
            hp_decisions += max(int(r.get("hpDecisions") or 0) for r in fr)
            hp_failures += max(int(r.get("hpFailures") or 0) for r in fr)
    record_failures = sum(1 for r in recs if r.get("failure"))

    by_deck: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    by_seat: dict[int, list[int]] = defaultdict(lambda: [0, 0])
    for r in recs:
        k = r.get("deckA", "unknown")
        by_deck[k][0] += 1
        by_deck[k][1] += 1 if r.get("kamidaWon") else 0
        by_seat[int(r.get("seat") or 0)][0] += 1
        by_seat[int(r.get("seat") or 0)][1] += 1 if r.get("kamidaWon") else 0

    per_deck = []
    weak = []
    for k, (dn, dw) in sorted(by_deck.items()):
        dlo, dhi = wilson(dw, dn)
        wr = round(dw / dn, 4) if dn else 0.0
        entry = {"deck": k, "games": dn, "kamidaWon": dw, "winrate": wr,
                 "ciLower": dlo, "ciUpper": dhi}
        per_deck.append(entry)
        if wr <= 0.5 or dlo <= 0.5:
            weak.append(entry)

    seat_rows = {}
    for s, (sn, sw) in sorted(by_seat.items()):
        slo, shi = wilson(sw, sn)
        seat_rows[str(s)] = {"games": sn, "kamidaWon": sw, "winrate": round(sw / sn, 4) if sn else 0.0,
                             "ciLower": slo, "ciUpper": shi}

    target = {"decks": 57, "gamesPerDeck": 200, "sidesPerDeck": 2,
              "totalGames": 22800,
              "overallWinrateTarget": 0.75, "ciLowerTarget": 0.70,
              "perDeckWinrateTarget": 0.50}
    expected = target["totalGames"]
    state = "complete" if n >= expected and len(by_deck) >= target["decks"] else "running"

    out = {
        "state": state,
        "fidelityLevel": "B (encoder facts filled beyond B-, but replay below A threshold; see docs/v74-hp-fidelity-sa.md)",
        "target": target,
        "progress": {"gamesDone": n, "gamesExpected": expected, "decksDone": len(by_deck)},
        "overall": {"games": n, "kamidaWon": wins, "winrate": round(wins / n, 4) if n else 0.0,
                    "ci95Lower": lo, "ci95Upper": hi},
        "bySeat": seat_rows,
        "decisionSources": {
            "totalDecisions": decisions,
            "hpDecisions": hp_decisions,
            "hpDecisionShare": round(hp_decisions / decisions, 4) if decisions else 0.0,
            "hpFailures": hp_failures,
            "fallbackRatio": round(hp_failures / hp_decisions, 6) if hp_decisions else 0.0,
            "recordFailures": record_failures,
            "note": "host 侧仅一个合并 failure 计数器；超时/非法/崩溃未分类记录。非法动作会被钳制到 index 0，不计入 failure。",
        },
        "perDeck": per_deck,
        "weakDecks": weak,
        "batchFiles": [Path(f).name for f in files],
    }
    dest = ROOT / "training" / "v74" / "hp" / "summary-57x200.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"state": state, "games": n, "winrate": out["overall"]["winrate"],
                      "ci": [lo, hi], "decks": len(by_deck), "weak": len(weak), "out": str(dest)},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
