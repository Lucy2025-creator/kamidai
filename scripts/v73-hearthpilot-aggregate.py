"""
v7.3 HearthPilot 跨引擎桥接：逐局 jsonl -> summary.json 聚合。

读取实验宿主（.tmp/hp-v73-host，AGPL 隔离）写出的逐局记录，计算：
  * 局数 / 胜 / 负 / 平 / 胜率 / Wilson 95% CI；
  * 分先后手（seat1=KAMIDAI 先手 A，seat2=KAMIDAI 后手 B）；
  * 平均回合 / 决策数 / 单决策耗时；HP 决策数与失败数；错误/超时计数；
  * 保真度等级与缺失特征清单（来自编码器）。

本文件为 KAMIDAI 自研代码；不复制任何 AGPL 源码，第三方权重/宿主始终留在 .tmp/。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import statistics
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def wilson95(wins: int, n: int) -> tuple[float | None, float | None]:
    if n == 0:
        return None, None
    z = 1.96
    p = wins / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return round(center - half, 6), round(center + half, 6)


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    if not path.exists():
        return rows
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rows.append(json.loads(line))
    return rows


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(rows)
    wins = sum(1 for r in rows if r.get("kamidaWon") is True)
    losses = sum(1 for r in rows if r.get("kamidaWon") is False and r.get("winner") not in (None, 0))
    draws = sum(1 for r in rows if r.get("winner") == 0)
    lo, hi = wilson95(wins, n)

    def side(seat: int) -> dict[str, Any]:
        s = [r for r in rows if r.get("seat") == seat]
        sn = len(s)
        sw = sum(1 for r in s if r.get("kamidaWon") is True)
        slo, shi = wilson95(sw, sn)
        return {
            "games": sn,
            "wins": sw,
            "winrate": round(sw / sn, 4) if sn else None,
            "ci95Lower": slo,
            "ci95Upper": shi,
        }

    avg = lambda key: round(statistics.mean(r[key] for r in rows if key in r), 4) if rows else None

    failures = [r for r in rows if r.get("failure")]
    # hpDecisions/hpFailures 在记录里是累计值，取最后一局作为全量合计。
    hp_decisions = rows[-1].get("hpDecisions", 0) if rows else 0
    hp_failures = rows[-1].get("hpFailures", 0) if rows else 0

    return {
        "games": n,
        "wins": wins,
        "losses": losses,
        "draws": draws,
        "winrate": round((wins + 0.5 * draws) / n, 4) if n else None,
        "ci95Lower": lo,
        "ci95Upper": hi,
        "byFirstSecond": {"kamidaFirst": side(1), "kamidaSecond": side(2)},
        "avgTurns": avg("turns"),
        "avgDecisions": avg("decisions"),
        "avgDecisionMs": avg("decisionMs"),
        "bridgeErrors": len(failures),
        "bridgeErrorSamples": [{"seat": r.get("seat"), "seed": r.get("seed"), "failure": r.get("failure")}
                               for r in failures[:20]],
        "hpDecisions": hp_decisions,
        "hpFailures": hp_failures,
        "hpAvgValue": rows[-1].get("hpAvgValue") if rows else None,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--checkpoint", action="append", default=[])
    ap.add_argument("--jsonl", action="append", default=[])
    ap.add_argument("--weights", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--fidelity-level", default="B- (公开观测掩码，非满血 HP)")
    args = ap.parse_args()

    checkpoints: list[dict[str, Any]] = []
    seen_ck: set[str] = set()
    for name in args.checkpoint:
        if name in seen_ck:
            continue
        seen_ck.add(name)
        p = Path(name)
        checkpoints.append({
            "name": p.name,
            "path": str(p.relative_to(ROOT)) if p.is_absolute() else name,
            "sha256": sha256_file(p),
            "sizeMB": round(p.stat().st_size / 1e6, 2),
        })

    def read_wall(jsonl_path: str) -> float | None:
        p = Path(jsonl_path)
        log = p.parent / (p.stem.replace("games-", "run-", 1) + ".log")
        if not log.exists():
            return None
        last = [ln for ln in log.read_text(encoding="utf-8").splitlines() if ln.strip()]
        if not last:
            return None
        try:
            return json.loads(last[-1]).get("wallSeconds")
        except json.JSONDecodeError:
            return None

    # 按 checkpoint 分组；同一 checkpoint 可对应多个逐局 jsonl（多批次）。
    # HP 决策数 / 失败数在每条记录里是单批次累计值，跨批次必须按各批次末条求和，
    # 平均价值按各批次决策数加权；不能取合并后最后一条记录的累计值。
    groups: dict[str, list[str]] = {}
    for jsonl, ck in zip(args.jsonl, args.checkpoint):
        groups.setdefault(Path(ck).name, []).append(jsonl)

    all_rows: list[dict[str, Any]] = []
    per_checkpoint: list[dict[str, Any]] = []
    for ck_name, jsonls in groups.items():
        rows: list[dict[str, Any]] = []
        run_decisions = 0
        run_failures = 0
        weighted_value_num = 0.0
        wall_total = 0.0
        wall_found = False
        for jsonl in jsonls:
            run_rows = load_jsonl(Path(jsonl))
            rows.extend(run_rows)
            if run_rows:
                last = run_rows[-1]
                rd = last.get("hpDecisions", 0)
                rf = last.get("hpFailures", 0)
                rv = last.get("hpAvgValue")
                run_decisions += rd
                run_failures += rf
                if rv is not None and rd > 0:
                    weighted_value_num += rv * rd
            w = read_wall(jsonl)
            if w is not None:
                wall_total += w
                wall_found = True
        all_rows.extend(rows)
        stat = summarize(rows)
        stat["hpDecisions"] = run_decisions
        stat["hpFailures"] = run_failures
        stat["hpAvgValue"] = round(weighted_value_num / run_decisions, 4) if run_decisions > 0 else None
        stat["wallSeconds"] = round(wall_total, 3) if wall_found else None
        per_checkpoint.append({"checkpoint": ck_name, "jsonl": jsonls, **stat})

    overall = summarize(all_rows)

    hp_dec_total = sum(p["hpDecisions"] for p in per_checkpoint)
    hp_fail_total = sum(p["hpFailures"] for p in per_checkpoint)
    if hp_dec_total > 0:
        weighted_value = sum(
            p["hpAvgValue"] * p["hpDecisions"] for p in per_checkpoint
            if p["hpDecisions"] is not None and p["hpDecisions"] > 0) / hp_dec_total
    else:
        weighted_value = None
    overall["hpDecisions"] = hp_dec_total
    overall["hpFailures"] = hp_fail_total
    overall["hpAvgValue"] = round(weighted_value, 4) if weighted_value is not None else None

    masked = [
        "own_deck_remaining_ids (only DeckCount available)",
        "deathrattle / battlecry / spell_school / has_parts on tokens",
        "fatigue / overload / corpses / frozen / immune / temporal history / aura / progress dense slots",
        "enemy base mana (BenchObserver), board minion cost sum, ready-attack flags",
        "component groups (modular/assemble/old-god/enchantment/stored-spell/held-minion/creator)",
        "event history stream (ev_src/ev_tgt/ev_meta/ev_delta) rebuilt empty",
    ]

    summary = {
        "schema": 1,
        "phase": "v7.3-hearthpilot-bridge",
        "realCrossEngineMatch": overall["games"] > 0,
        "bridgePath": "A: SoloStone 引擎推进对局，HearthPilot 长驻 Python 策略；缺失事实层按 0/unknown 掩码。",
        "fidelity": {
            "level": args.fidelity_level,
            "note": "HP 对手为掩码特征近似模型；未走上游 prepare_policy_rows/EOT dead-feature 掩码，"
                    "对局胜率只反映本桥接工程口径下的表现，不代表 HP 满血强度。",
            "missingFeatures": masked,
        },
        "kamidaiModel": {
            "version": "v6.5",
            "tag": "v65-final",
            "weightsFile": str(Path(args.weights).relative_to(ROOT)) if Path(args.weights).is_absolute() else args.weights,
            "weightsSha256": sha256_file(Path(args.weights)),
        },
        "hpCheckpoints": checkpoints,
        "perCheckpoint": per_checkpoint,
        "overall": overall,
        "agplIsolation": {
            "source": "third_party/external-ai/ (gitignored, AGPL-3.0-or-later), 运行时按路径引用",
            "weights": ".tmp/hp-checkpoints/ (gitignored)",
            "experimentHost": ".tmp/hp-v73-host/ 与 .tmp/hp-v73-out/ (gitignored)；未复制 AGPL 代码到 docs/ 或 training/",
            "note": "training/v73/hearthpilot/ 与 scripts/v73-hearthpilot-* 仅含自研代码、配置与结果。",
        },
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"out": str(out), "games": overall["games"], "winrate": overall["winrate"]},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
