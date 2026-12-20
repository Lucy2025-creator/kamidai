"""KAMIDAI v7.5 · 数据集构建：复用离线监督 + HsSim 新跑对局，按对局固定划分。

用法：
  python -m training.v75.net.build_data --games 0          # 仅复用已有离线数据
  python -m training.v75.net.build_data --games 300        # 追加 HsSim hidden 新对局

产物（training/v75/data/，gitignore 不入库）：
  examples.jsonl   紧凑示例（含原始 cid 字符串，词表映射在训练时完成）
  manifest.json    划分清单、来源计数、泄漏审计
"""
from __future__ import annotations

import argparse
import json
import subprocess
import time
from pathlib import Path
from typing import Dict, List

from . import data as D

ROOT = Path(__file__).resolve().parents[3]
DATA_DIR = ROOT / "training" / "v75" / "data"
TMP = ROOT / ".tmp"

REANALYSIS = ROOT / "training" / "v74" / "reanalysis" / "dataset-v74.jsonl"
V73_OBS = TMP / "v73-solo-test" / "supervision" / "obs.jsonl"
V73_GAMES = TMP / "v73-solo-test" / "supervision" / "games.jsonl"
HSSIM_EXE = TMP / "hssim-v74" / "HsSim.exe"


def _read_jsonl(p: Path) -> List[dict]:
    if not p.exists():
        return []
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]


def _join_games(obs_rows: List[dict], games: List[dict]) -> List[dict]:
    g = {r["gameId"]: r for r in games}
    out = []
    for r in obs_rows:
        gm = g.get(r["gameId"])
        if not gm:
            continue
        r = dict(r)
        r["winnerSide"] = gm.get("winnerSide")
        r["ourClass"] = gm.get("ourClass")
        r["oppClass"] = gm.get("oppClass")
        out.append(r)
    return out


def run_hssim(games: int, workers: int) -> List[dict]:
    if games <= 0:
        return []
    obs_out = TMP / "v75-fresh-obs.jsonl"
    games_out = TMP / "v75-fresh-games.jsonl"
    cmd = [
        str(HSSIM_EXE), "hidden", "--suite", "classic", "--games", str(games),
        "--workers", str(workers), "--policy", "greedy",
        "--obs-games", str(games), "--obs-out", str(obs_out),
        "--games-out", str(games_out), "--light",
    ]
    t0 = time.time()
    proc = subprocess.run(cmd, capture_output=True, text=True, cwd=str(ROOT),
                          env={"TEMP": str(TMP), "TMP": str(TMP),
                               "PATH": subprocess.os.environ.get("PATH", "")})
    if proc.returncode != 0:
        print("[build_data] HsSim 失败：", proc.stderr[-500:])
        return []
    print(f"[build_data] HsSim 新跑 {games} 局，{time.time()-t0:.1f}s")
    return _join_games(_read_jsonl(obs_out), _read_jsonl(games_out))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--games", type=int, default=0)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--val-ratio", type=float, default=0.2)
    args = ap.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sources: Dict[str, List[dict]] = {}

    rean = _read_jsonl(REANALYSIS)
    sources["v74-reanalysis"] = rean
    sources["v73-supervision"] = _join_games(_read_jsonl(V73_OBS), _read_jsonl(V73_GAMES))
    sources["hssim-fresh"] = run_hssim(args.games, args.workers)

    examples: List[dict] = []
    source_count: Dict[str, int] = {}
    leakage = {"oppHandContentRows": 0, "rowsWithOppHand": 0}
    for name, rows in sources.items():
        kept = 0
        for r in rows:
            ex = D.row_to_example(r)
            if ex is None:
                continue
            examples.append(ex)
            kept += 1
            opp = r.get("obs", {}).get("opponent", {})
            if opp.get("hand"):
                leakage["rowsWithOppHand"] += 1
                leakage["oppHandContentRows"] += 1
        source_count[name] = kept

    decks = sorted({e["foeDeck"] for e in examples})
    train, val = D.split_by_game(examples, args.val_ratio)

    with (DATA_DIR / "examples.jsonl").open("w", encoding="utf-8") as f:
        for e in examples:
            f.write(json.dumps(e, ensure_ascii=False) + "\n")

    manifest = {
        "seed": D.SEED,
        "sourceCount": source_count,
        "totalExamples": len(examples),
        "trainExamples": len(train),
        "valExamples": len(val),
        "trainGames": len({e["gid"] for e in train}),
        "valGames": len({e["gid"] for e in val}),
        "decks": decks,
        "leakageAudit": leakage,
        "valueBalance": {
            "trainPos": sum(e["value"] for e in train),
            "valPos": sum(e["value"] for e in val),
        },
    }
    (DATA_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
