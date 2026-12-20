#!/usr/bin/env python3
"""KAMIDAI v7.7 · HP 主陪练管线编排（可续跑，分阶段）。

阶段：
  collect  → 调 scripts/v77-hp-collect.ps1 宿主采集 HP 轨迹（并发 ≤2，不碰 v3/fast/monitor）
  audit    → training/v77/hp-train/audit_leak.py（0 泄漏审计）
  build    → training/v77/hp-train/build_dataset.py（轨迹 → v77 编码 npz，保留 HP 软标签）
  train    → training/v77/hp-train/train_hp.py（HP 教师蒸馏，断点续训）
  eval     → training/v77/hp-train/eval_hp.py（离线标签指标；可选宿主闭环对局）

用法：
  python scripts/v77-hp-pipeline.py --stage all --games 4 --epochs 3 --max-rows 5000
  python scripts/v77-hp-pipeline.py --stage audit,build,train,eval --tag v77-hp-r1
  python scripts/v77-hp-pipeline.py --stage collect --games 8 --concurrency 2

合规：HP 第三方 AGPL 源码/权重仅离线研究，不并入发布代码/权重；输入仅公开 obs。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HP_TRAIN = ROOT / "training" / "v77" / "hp-train"
PY = ROOT / ".tmp" / "torch-cuda-venv" / "Scripts" / "python.exe"
PS1 = ROOT / "scripts" / "v77-hp-collect.ps1"
RESULTS = HP_TRAIN / "results"
STATUS = RESULTS / "pipeline-status.json"


def run(cmd: list[str], tag: str) -> dict:
    print(f"[pipeline] {tag}: {' '.join(str(c) for c in cmd)}", flush=True)
    proc = subprocess.run(cmd, capture_output=True, text=True, cwd=str(ROOT))
    out = (proc.stdout or "").strip().splitlines()
    err = (proc.stderr or "").strip().splitlines()
    record = {
        "tag": tag, "cmd": [str(c) for c in cmd], "returnCode": proc.returncode,
        "stdout": out[-12:], "stderr": err[-12:],
        "at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    print("\n".join(out[-6:]), flush=True)
    if proc.returncode != 0:
        print("\n".join(err[-12:]), flush=True)
    return record


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", default="all",
                    help="all 或逗号分隔: collect,audit,build,train,eval")
    ap.add_argument("--games", type=int, default=4)
    ap.add_argument("--concurrency", type=int, default=1)
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--max-rows", type=int, default=0)
    ap.add_argument("--tag", default="v77-hp-smoke")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--host-games", type=int, default=0)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--games-map", default="", help="id:count,... 覆盖默认每牌组局数")
    ap.add_argument("--prefix", default="expand")
    ap.add_argument("--our-policy", default="node", choices=["node", "v77"])
    ap.add_argument("--v77-weights", default="")
    a = ap.parse_args()

    RESULTS.mkdir(parents=True, exist_ok=True)
    want = set(["collect", "audit", "build", "train", "eval"]) if a.stage == "all" else set(a.stage.split(","))
    status: dict = {"startedAt": time.strftime("%Y-%m-%d %H:%M:%S"), "stages": {}, "config": vars(a)}

    if "collect" in want:
        ps_cmd = ["pwsh", "-NoProfile", "-File", str(PS1),
                  "-GamesPerDeck", str(a.games), "-Concurrency", str(a.concurrency),
                  "-GamesMap", a.games_map, "-Prefix", a.prefix]
        status["stages"]["collect"] = run(ps_cmd, "collect")

    if "audit" in want:
        status["stages"]["audit"] = run([str(PY), str(HP_TRAIN / "audit_leak.py")], "audit")

    if "build" in want:
        cmd = [str(PY), str(HP_TRAIN / "build_dataset.py")]
        if a.max_rows:
            cmd += ["--max-rows", str(a.max_rows)]
        status["stages"]["build"] = run(cmd, "build")

    if "train" in want:
        cmd = [str(PY), str(HP_TRAIN / "train_hp.py"),
               "--epochs", str(a.epochs), "--tag", a.tag, "--device", a.device]
        if a.resume:
            cmd += ["--resume"]
        status["stages"]["train"] = run(cmd, "train")

    if "eval" in want:
        cmd = [str(PY), str(HP_TRAIN / "eval_hp.py"), "--tag", a.tag, "--device", a.device,
               "--our-policy", a.our_policy, "--v77-weights", a.v77_weights]
        if a.host_games:
            cmd += ["--host-games", str(a.host_games)]
        status["stages"]["eval"] = run(cmd, "eval")

    status["finishedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
    STATUS.write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[pipeline] status -> {STATUS}")
    failed = [k for k, v in status["stages"].items() if v["returnCode"] != 0]
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
