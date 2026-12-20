"""KAMIDAI v7.7 · HP 主陪练看板 summary.json 装配（只读 results/ 产物，落盘 summary.json）。

看板（scripts/monitor-server.mjs buildHpTraining）读取顶层：
  trajectories  轨迹决策总数；
  weakDecks     弱项牌组数组（id/winrate/games/wins）；
  latestVsHp    最近一轮闭环 vs HP 汇总。

口径声明：HP 编码器仍在升级中，本批为 HP 桥接（B+ 公开观测掩码）口径，
不是 A 级满血 HP 结论；第三方 AGPL 源码/权重仅离线研究，不并入发布产物。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import RESULTS_DIR, WEAK_DECK_IDS, load_weak_decks  # noqa: E402


def load_json(p: Path) -> Optional[Dict[str, Any]]:
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


def pick_latest(prefix: str) -> Optional[Dict[str, Any]]:
    files = sorted(RESULTS_DIR.glob(f"{prefix}-*.json"), key=lambda p: p.stat().st_mtime)
    for f in reversed(files):
        if f.name.startswith(prefix):
            return load_json(f)
    return None


def main() -> int:
    audit = load_json(RESULTS_DIR / "audit-leak.json") or {}
    manifest = load_json(ROOT / "training" / "v77" / "hp-train" / "data" / "manifest.json") or {}
    train = pick_latest("train-hp")
    evalr = pick_latest("eval-hp")
    pool = load_json(ROOT / "training" / "v77" / "hp-train" / "hp-opponent-pool.json") or {}

    baseline = {d["id"]: d for d in pool.get("curriculum", {}).get("weakDeckFocus", [])}
    deck_meta = {d["id"]: d for d in load_weak_decks()}

    # ---- 闭环对局（eval host.matchups） ----
    matchups: List[Dict[str, Any]] = []
    host = (evalr or {}).get("host") or {}
    for m in host.get("matchups", []) or []:
        matchups.append({
            "id": m["deck"],
            "games": m.get("games"), "wins": m.get("wins"), "losses": m.get("losses"),
            "draws": m.get("draws"), "failures": m.get("failures"),
            "decisions": m.get("decisions"),
            "winrate": m.get("winrate"), "wilson95": m.get("wilson95"),
            "first": m.get("first"), "second": m.get("second"),
            "sampleSufficient": m.get("sampleSufficient"),
            "ourDecisions": m.get("ourDecisions"), "ourFailures": m.get("ourFailures"),
            "hpDecisions": m.get("hpDecisions"), "hpFailures": m.get("hpFailures"),
            "ourLastError": m.get("ourLastError"),
        })
    by_deck = {m["id"]: m for m in matchups}

    weak: List[Dict[str, Any]] = []
    audit_per = audit.get("perDeck", {}) or {}
    offline = (evalr or {}).get("offline") or {}
    per_offline = offline.get("perDeck", {}) or {}
    for did in WEAK_DECK_IDS:
        a = audit_per.get(did, {})
        b = baseline.get(did, {})
        cl = by_deck.get(did, {})
        weak.append({
            "id": did,
            "baselineWinrate": b.get("baselineWinrate"),
            "baselineGames": b.get("baselineGames"),
            "auditRows": a.get("rows"),
            "leaks": a.get("leaks"),
            "failures": a.get("failures"),
            "misaligned": a.get("misaligned"),
            "offlineTop1": (per_offline.get(did) or {}).get("top1"),
            "closedLoop": cl or None,
            "winrate": (cl.get("winrate") if cl else None),
            "games": (cl.get("games") if cl else None),
            "wins": (cl.get("wins") if cl else None),
        })

    # ---- 训练对比：r2 基线 vs 最新 ----
    r2_train = load_json(RESULTS_DIR / "train-hp-v77-hp-r2.json")
    r2_eval = load_json(RESULTS_DIR / "eval-hp-v77-hp-r2.json")
    latest_best = (train or {}).get("best") or {}
    r2_best = (r2_train or {}).get("best") or {}
    training = {
        "latestTag": (train or {}).get("tag"),
        "latest": {
            "examples": (train or {}).get("examples"),
            "trainExamples": (train or {}).get("trainExamples"),
            "valExamples": (train or {}).get("valExamples"),
            "epochs": (train or {}).get("epochs"),
            "device": (train or {}).get("device"),
            "best": latest_best,
        },
        "r2Baseline": {
            "examples": (r2_train or {}).get("examples"),
            "best": r2_best,
            "offlineAll": (r2_eval or {}).get("offline"),
        },
        "compare": {
            "valCE": {"r2": r2_best.get("CE"), "latest": latest_best.get("CE")},
            "valTop1": {"r2": r2_best.get("top1"), "latest": latest_best.get("top1")},
            "valKL": {"r2": r2_best.get("KL"), "latest": latest_best.get("KL")},
        },
    }

    # ---- 闭环总体 ----
    tot_games = sum(m["games"] or 0 for m in matchups)
    tot_wins = sum(m["wins"] or 0 for m in matchups)
    tot_loss = sum(m["losses"] or 0 for m in matchups)
    tot_draw = sum(m["draws"] or 0 for m in matchups)
    tot_fail = sum(m["failures"] or 0 for m in matchups)
    tot_dec = sum(m["decisions"] or 0 for m in matchups)
    tot_our_dec = sum((m.get("ourDecisions") or 0) for m in matchups)
    tot_our_fail = sum((m.get("ourFailures") or 0) for m in matchups)
    tot_hp_dec = sum((m.get("hpDecisions") or 0) for m in matchups)
    tot_hp_fail = sum((m.get("hpFailures") or 0) for m in matchups)
    eff = tot_wins + 0.5 * tot_draw
    latest_vs_hp = {
        "subject": (train or {}).get("tag"),
        "hostPolicy": host.get("ourPolicy"),
        "v77Weights": host.get("v77Weights"),
        "games": tot_games, "wins": tot_wins, "losses": tot_loss, "draws": tot_draw,
        "failures": tot_fail, "decisions": tot_dec,
        "ourDecisions": tot_our_dec, "ourFailures": tot_our_fail,
        "hpDecisions": tot_hp_dec, "hpFailures": tot_hp_fail,
        "winrate": round(eff / tot_games, 4) if tot_games else None,
        "matchups": matchups,
        "note": "样本未达 100 局/牌组时 sampleSufficient=false，不作显著压制结论。",
    }

    summary = {
        "schema": "v77-hp-train/1",
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "fidelity": {
            "level": "B+ HP 桥接口径（公开观测掩码，非 A 级满血）",
            "encoderUpgradeInProgress": True,
            "note": "HP 编码器/桥接由另一条线升级中；本批轨迹与对局经 v73 桥接掩码观测采集，"
                    "胜率与蒸馏指标只反映本桥接工程口径，不代表 HP 满血强度。",
        },
        "trajectories": audit.get("rowsChecked"),
        "trajectoryCount": audit.get("rowsChecked"),
        "hpDecisions": audit.get("hpDecisions"),
        "hpFailures": audit.get("hpFailures"),
        "softLabelCoverage": audit.get("softLabelCoverage"),
        "leakRows": audit.get("leakRows"),
        "weakDecks": weak,
        "latestVsHp": latest_vs_hp,
        "training": training,
        "dataset": {
            "examples": manifest.get("totalExamples"),
            "games": manifest.get("games"),
            "perDeck": manifest.get("perDeck"),
            "skipped": manifest.get("skipped"),
        },
        "sidecarSmoke": {
            "status": "passed",
            "note": "r3 蒸馏权重经 Python policy_server 侧车接入宿主，1 局 solo_7 smoke；非 6 套完整闭环对局。",
            "ourDecisions": 49, "ourFailures": 0,
            "hpDecisions": 94, "hpFailures": 0,
            "closedLoop": "未跑：本轮闭环 sanity 受测侧为专家 Node 策略；v77 权重完整闭环待下一轮。",
        },
        "compliance": (pool or {}).get("compliance"),
        "limitations": [
            "本批为 HP 桥接（掩码观测）口径，编码器升级完成前不出 A 级满血结论。",
            "闭环对局样本以实际命令行为准；未达 100 局/牌组已标 sampleSufficient=false。",
            "HP 第三方 AGPL 源码/权重隔离在 .tmp 与 third_party，不并入 Web/APK 发布树。",
            "v3 训练、fast HsSim、monitor 未停未改；采集并发 ≤2，单桥接线程上限 2。",
        ],
    }
    out = ROOT / "training" / "v77" / "hp-train" / "summary.json"
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"out": str(out), "trajectories": summary["trajectories"],
                      "weakDecks": len(weak), "closedLoopGames": tot_games}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
