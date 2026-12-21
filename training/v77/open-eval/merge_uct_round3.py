"""v7.8 · uct-strong 独立补跑完成后，并入 summary.json 并重跑 Elo round-3 与课程快照。

幂等：已在 summary 中的 matchup 不重复追加。只读本批归档产物，不训练、不改权重。
前置：training/v77/open-eval/uct-summary.json 已由独立评测进程落盘。
"""
from __future__ import annotations

import json
import io
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
OPEN_DIR = ROOT / "training" / "v77" / "open-eval"
SUMMARY = OPEN_DIR / "summary.json"
UCT = OPEN_DIR / "uct-summary.json"


def main() -> None:
    if not UCT.exists():
        print("uct-summary.json 尚未生成，uct-strong 仍在运行，跳过合并。")
        return 1
    summary = json.loads(io.open(SUMMARY, encoding="utf-8").read())
    uct = json.loads(io.open(UCT, encoding="utf-8").read())

    existing = {f"{m['subject']}::{m['opponent']}" for m in summary["matchups"]}
    added = 0
    for m in uct["matchups"]:
        key = f"{m['subject']}::{m['opponent']}"
        if key in existing:
            continue
        summary["matchups"].append(m)
        added += 1

    # 协议对手列表补全
    for opp in ("uct-strong",):
        if opp not in summary["protocol"]["opponents"]:
            summary["protocol"]["opponents"].append(opp)

    io.open(SUMMARY, "w", encoding="utf-8").write(
        json.dumps(summary, ensure_ascii=False, indent=1)
    )
    print(f"merged matchups={added}; total={len(summary['matchups'])}")

    py = sys.executable
    for script in ("build_elo_round3.py", "build_curriculum_round3.py"):
        subprocess.run([py, str(OPEN_DIR / script)], check=True)
    print("elo + curriculum rebuilt.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
