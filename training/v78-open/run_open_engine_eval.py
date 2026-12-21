#!/usr/bin/env python3
"""主评测入口 · 开源引擎（TavernLab / Modern）可重复对局编排。

对每个开源引擎跑 N 场完整对局（默认 1，可 --games 扩量），受测侧为
V77Net 当前权重（v78-best，经 l1_sidecar.py 只推理不训练），对手为引擎内建
策略（TavernLab=RandomAgent；Modern=Lab random policy，由 host 驱动决策）。

输出：``training/v78-open/open-engines-report.json``
用法::
    python training/v78-open/run_open_engine_eval.py --games 1 --device cpu
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import subprocess
import sys
import time

ROOT = pathlib.Path(r"D:\DSH\Future\kamidai")
TMP = ROOT / ".tmp" / "t"
TMP.mkdir(parents=True, exist_ok=True)
PY = os.environ.get("KAMIDAI_PYTHON", r"C:\Users\Admir\AppData\Local\Programs\Python\Python312\python.exe")

TAVERN_HOST = ROOT / ".tmp" / "opensource-v77" / "tavern_kamidai_host.py"
MODERN_HOST = ROOT / ".tmp" / "opensource-v77" / "modern_kamidai_host.py"
TAVERN_REPORT = ROOT / "training" / "v78-open" / "tavern-kamidai-report.json"
MODERN_REPORT = ROOT / ".tmp" / "opensource-v77" / "modern-kamidai-report.json"
OUT = ROOT / "training" / "v78-open" / "open-engines-report.json"


def run_host(host: pathlib.Path, report: pathlib.Path, games: int, device: str) -> dict:
    env = os.environ.copy()
    env["TEMP"] = str(TMP)
    env["TMP"] = str(TMP)
    env["KAMIDAI_PYTHON"] = PY
    proc = subprocess.run(
        [PY, str(host), "--games", str(games), "--device", device, "--out", str(report)],
        stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", env=env, timeout=600,
    )
    if report.exists():
        data = json.loads(report.read_text(encoding="utf-8"))
    else:
        data = {"gamesReport": [], "error": (proc.stderr or proc.stdout)[-400:]}
    data["hostReturnCode"] = proc.returncode
    return data


def summarize(name: str, data: dict) -> dict:
    games = data.get("gamesReport") or []
    completed = [g for g in games if g.get("outcome", {}).get("Completed")]
    winners = [g.get("outcome", {}).get("WinnerPlayerId") for g in completed]
    return {
        "engine": name,
        "games": len(games),
        "completed": len(completed),
        "totalDecisions": sum(g.get("decisions", 0) for g in games),
        "totalErrors": sum(len(g.get("agentErrors") or g.get("errors") or []) for g in games),
        "winners": winners,
        "device": data.get("device"),
        "weights": data.get("weights"),
        "weightsTag": data.get("weightsTag"),
        "hostReturnCode": data.get("hostReturnCode"),
        "gamesReport": games,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--games", type=int, default=1)
    ap.add_argument("--device", default="cpu")
    args = ap.parse_args()

    t0 = time.time()
    tavern = run_host(TAVERN_HOST, TAVERN_REPORT, args.games, args.device)
    modern = run_host(MODERN_HOST, MODERN_REPORT, args.games, args.device)

    report = {
        "schema": "v78-open-engines-eval/1",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "protocol": {
            "subject": "V77Net v78-best（l1_sidecar.py，只推理不训练）",
            "hiddenInfo": "对手仅手牌张数；不传手牌内容/牌库顺序/奥秘 cardId",
            "gamesPerEngine": args.games,
            "device": args.device,
        },
        "engines": [summarize("TavernLab-HSsim", tavern), summarize("SabberStone-Modern", modern)],
        "wallSec": round(time.time() - t0, 1),
        "note": "各引擎至少 1 场完整对局；--games 可扩量。AgPL 克隆/编译产物仅留 .tmp，不进发布树。",
    }
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "out": str(OUT),
                      "engines": [(e["engine"], e["games"], e["completed"], e["totalDecisions"], e["totalErrors"]) for e in report["engines"]]},
                     ensure_ascii=False, indent=2))
    return 0 if all(e["completed"] == e["games"] and e["totalErrors"] == 0 for e in report["engines"]) else 1


if __name__ == "__main__":
    raise SystemExit(main())
