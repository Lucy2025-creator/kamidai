"""Aggregate HearthPilot self-play rollout JSONL into a compact stats JSON.

Reads research-only outputs under .tmp/hp-out (gitignored); writes rollout-stats.json
next to this script. These are HP-vs-HP self-play matches, NOT matches against the
KAMIDAI SoloStone AI; no KAMIDAI-vs-HP win rate is produced here.
"""

import json
from pathlib import Path
from statistics import mean

OUT = Path(__file__).resolve().parent
HP_OUT = OUT.parents[2] / ".tmp" / "hp-out"

FILES = ["selfplay-smoke.jsonl", "selfplay-50.jsonl", "selfplay-100.jsonl"]


def summarize(path: Path) -> dict:
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            rows.append(json.loads(line))
    if not rows:
        return {"file": path.name, "games": 0}

    winner = {1: 0, 2: 0}
    for r in rows:
        winner[int(r["Winner"])] += 1
    deck_pairs = {}
    for r in rows:
        key = f"{r['Primary']} vs {r['Opponent']}"
        deck_pairs.setdefault(key, {"games": 0, "winner1": 0, "winner2": 0})
        deck_pairs[key]["games"] += 1
        deck_pairs[key][f"winner{int(r['Winner'])}"] += 1

    def _steps(r):
        return len(r["Steps"]) if isinstance(r["Steps"], list) else int(r["Steps"])

    return {
        "file": path.name,
        "games": len(rows),
        "winner1": winner[1],
        "winner2": winner[2],
        "avgTurns": round(mean(int(r["Turns"]) for r in rows), 2),
        "avgDecisions": round(mean(_steps(r) for r in rows), 2),
        "maxTurns": max(int(r["Turns"]) for r in rows),
        "minTurns": min(int(r["Turns"]) for r in rows),
        "deckPairs": deck_pairs,
    }


def main() -> None:
    reports = []
    for name in FILES:
        p = HP_OUT / name
        if p.exists():
            reports.append(summarize(p))
    total_games = sum(r.get("games", 0) for r in reports)
    stats = {
        "note": "HP self-play only; not KAMIDAI-vs-HP. No KAMIDAI-vs-HP win rate claimed.",
        "gamesTotal": total_games,
        "batches": reports,
    }
    (OUT / "rollout-stats.json").write_text(
        json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
