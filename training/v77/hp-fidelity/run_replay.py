"""固定重放对账入口（v7.7）。

用法：
    python training/v77/hp-fidelity/run_replay.py
    python training/v77/hp-fidelity/run_replay.py --fixture .tmp/hp-out/selfplay-100.jsonl --limit 200

对每个固定夹具：
  1. 复用 training/v74/hp/fidelity_audit_v77.py 的同局面 apples-to-apples 对账；
  2. 写出 audit-<夹具名>.json；
  3. 最后聚合 summary.json（grade / 字段命中率 / 重放一致率 / 失败数 / 未达 A/S 原因）。

注意：旧口径 74.58%@118 / 66.33%@300 是 checkpoint argmax 对记录采样 ChosenIdx 的
自身确定性，不是桥接编码器保真，summary.json 中仅作历史对照。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
AUDIT = ROOT / "training" / "v74" / "hp" / "fidelity_audit_v77.py"
CHECKPOINT = ROOT / ".tmp" / "hp-checkpoints" / "hearthpilot-r12-eotv3-18k.pt"

DEFAULT_FIXTURES = [
    ".tmp/hp-out/selfplay-smoke.jsonl",
    ".tmp/hp-out/selfplay-50.jsonl",
    ".tmp/hp-out/selfplay-100.jsonl",
]


def _run_audit(fixture: str, limit: int) -> Path:
    name = Path(fixture).stem
    out = HERE / f"audit-{name}.json"
    cmd = [sys.executable, str(AUDIT), "--fixture", str(ROOT / fixture),
           "--checkpoint", str(CHECKPOINT), "--out", str(out)]
    if limit > 0:
        cmd += ["--limit", str(limit)]
    subprocess.run(cmd, check=True, cwd=str(ROOT))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default="", help="只跑单个夹具（默认跑 DEFAULT_FIXTURES）")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    fixtures = [args.fixture] if args.fixture else DEFAULT_FIXTURES
    for fx in fixtures:
        print(f"[replay] {fx}")
        _run_audit(fx, args.limit)

    subprocess.run([sys.executable, str(HERE / "aggregate_summary.py")], check=True, cwd=str(ROOT))
    with open(HERE / "summary.json", encoding="utf-8") as fh:
        summary = json.load(fh)
    print(f"[done] grade={summary['fidelity_grade']} "
          f"replay={summary['aggregate']['replay_top1_agreement_pct']}% "
          f"fixtures={summary['fixture_count']} actions={summary['aggregate']['actions']}")


if __name__ == "__main__":
    main()
