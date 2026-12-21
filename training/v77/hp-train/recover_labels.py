"""KAMIDAI v7.8 · 错位 HP 标签回放回收（离线研究，AGPL 隔离在 .tmp/third_party）。

背景：扩采轨迹里 HP 分数/下标长度与原始合法动作表错位（编码器过滤子集，映射未随轨迹落盘）。
本脚本对每条非失败记录**重放** v73 桥接（编码 + 前向），按当前桥接口径把每个合法动作的
策略分数与 argmax 下标重新对齐到 `legalActions`，输出 `data/alignment.jsonl` 供数据集构建使用。

口径：
  * 只重放已落盘的公开观测 + 合法动作；不接触对手隐藏区域；
  * 回放失败/仍错位的行计入 unrecovered，记录原因，不强行对齐；
  * HP 权重/源码不进发布树。
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import sys
import time
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "third_party" / "external-ai" / "amazingambundance-HearthPilot" / "exp"))

HP_TRAIN = ROOT / "training" / "v77" / "hp-train"
TRAJ_DIR = ROOT / ".tmp" / "hp-v77-out" / "trajectories"
DATA_DIR = HP_TRAIN / "data"
RESULTS_DIR = HP_TRAIN / "results"
CHECKPOINT = ROOT / ".tmp" / "hp-checkpoints" / "hearthpilot-r12-eotv3-18k.pt"


def _load_bridge():
    spec = importlib.util.spec_from_file_location("v73_bridge", ROOT / "scripts" / "v73-hearthpilot-bridge.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["v73_bridge"] = mod
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="仅处理前 N 行（调试）")
    ap.add_argument("--device", default="cpu")
    a = ap.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)

    mod = _load_bridge()
    service = mod.BridgeService(device=a.device)
    service.reload(0, str(CHECKPOINT))

    out_rows: List[Dict[str, Any]] = []
    stats: Dict[str, Any] = {
        "trajectories": 0, "failure": 0, "recovered": 0, "unrecovered": 0,
        "reasons": {}, "perDeck": {}, "device": a.device,
    }

    def tally(reason: str, deck: str) -> None:
        stats["reasons"][reason] = stats["reasons"].get(reason, 0) + 1
        d = stats["perDeck"].setdefault(deck, {"recovered": 0, "unrecovered": 0, "failure": 0})
        d["unrecovered"] += 1

    files = sorted(TRAJ_DIR.glob("*.jsonl"))
    seq = 0
    for f in files:
        for line in f.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            seq += 1
            stats["trajectories"] += 1
            if a.limit and stats["trajectories"] > a.limit:
                break
            deck = rec.get("deckA") or rec.get("deckB") or "unknown"
            if rec.get("failure"):
                stats["failure"] += 1
                stats["perDeck"].setdefault(deck, {"recovered": 0, "unrecovered": 0, "failure": 0})["failure"] += 1
                continue

            legal = rec.get("legalActions") or []
            payload = {
                "obs": rec.get("obs", {}),
                "legal": legal,
                "turn": rec.get("turn", 0),
                "playerId": rec.get("playerId", 1),
            }
            try:
                resp = service.decide(payload)
                scores = resp.get("scores") or []
                index = int(resp.get("index", 0))
                if not legal:
                    tally("empty_legal", deck); stats["unrecovered"] += 1; continue
                if len(scores) != len(legal):
                    tally(f"score_len_{len(scores)}_vs_{len(legal)}", deck); stats["unrecovered"] += 1; continue
                if index < 0 or index >= len(legal):
                    tally("index_oob", deck); stats["unrecovered"] += 1; continue
                out_rows.append({
                    "seq": seq,
                    "gameId": rec.get("gameId"), "deckA": rec.get("deckA"), "deckB": rec.get("deckB"),
                    "seat": rec.get("seat"), "turn": rec.get("turn"), "playerId": rec.get("playerId"),
                    "winner": rec.get("winner"), "hpSide": rec.get("hpSide"),
                    "hpIndex": index, "hpScores": scores, "hpValue": resp.get("value", 0.0),
                    "hpModel": resp.get("model", ""),
                })
                stats["recovered"] += 1
                stats["perDeck"].setdefault(deck, {"recovered": 0, "unrecovered": 0, "failure": 0})["recovered"] += 1
            except Exception as exc:  # noqa: BLE001
                tally(f"{type(exc).__name__}: {str(exc)[:80]}", deck)
                stats["unrecovered"] += 1

        if a.limit and stats["trajectories"] >= a.limit:
            break

    align_path = DATA_DIR / "alignment.jsonl"
    with align_path.open("w", encoding="utf-8") as fh:
        for r in out_rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")

    stats["alignmentFile"] = str(align_path)
    stats["alignmentRows"] = len(out_rows)
    (RESULTS_DIR / "recover.json").write_text(
        json.dumps(stats, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(stats, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
