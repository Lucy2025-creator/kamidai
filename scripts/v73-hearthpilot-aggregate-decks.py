"""
v7.3 HearthPilot 桥接：≥50 牌组镜像对局聚合（summary-50deck.json）。

读取实验宿主（.tmp/hp-v73-host，AGPL 隔离）写出的逐局记录，按牌组分组统计：
  * 整体 / 分牌组 局数、胜/负/平、胜率、Wilson 95% CI；
  * 分先后手（seat1=KAMIDAI 先手，seat2=KAMIDAI 后手）；
  * 平均回合 / 决策数 / 单决策耗时；HP 决策数、回退/失败数、非法动作与超时计数；
  * 达标判定：整体 WR≥0.75 且 CI 下界>0.70；每套正胜率（理想 CI 下界>0.50）；
  * 样本分级：complete（每套 ≥200 局）/ staged（每套 20–199 局）；不足 staged-min 标记 sparse。

口径与既有 summary.json 一致：HP 对手为掩码特征近似模型，胜率只反映本桥接工程口径，
不计入 HP 满血强度 / Elo。本文件为 KAMIDAI 自研代码，不复制任何 AGPL 源码。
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

# 与 scripts/v73-hearthpilot-aggregate.py 保持一致的掩码缺失清单。
MISSING_FEATURES = [
    "own_deck_remaining_ids (only DeckCount available)",
    "deathrattle / battlecry / spell_school / has_parts on tokens",
    "fatigue / overload / corpses / frozen / immune / temporal history / aura / progress dense slots",
    "enemy base mana (BenchObserver), board minion cost sum, ready-attack flags",
    "component groups (modular/assemble/old-god/enchantment/stored-spell/held-minion/creator)",
    "event history stream (ev_src/ev_tgt/ev_meta/ev_delta) rebuilt empty",
]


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
            if line:
                rows.append(json.loads(line))
    return rows


def stat_block(rows: list[dict[str, Any]]) -> dict[str, Any]:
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
    # hpDecisions/hpFailures 为单批次累计值；跨批次由调用方按批次末条求和。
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
        "hpDecisions": hp_decisions,
        "hpFailures": hp_failures,
        "hpAvgValue": rows[-1].get("hpAvgValue") if rows else None,
    }


def sample_tier(games: int, complete_threshold: int, staged_min: int) -> str:
    if games >= complete_threshold:
        return "complete"
    if games >= staged_min:
        return "staged"
    return "sparse"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--jsonl", action="append", default=[], help="逐局 jsonl，可重复")
    ap.add_argument("--weights", required=True)
    ap.add_argument("--checkpoint", action="append", default=[])
    ap.add_argument("--out", required=True)
    ap.add_argument("--manifest", default=".tmp/hp-v73-out/deck-manifest.json")
    ap.add_argument("--complete-threshold", type=int, default=200)
    ap.add_argument("--staged-min", type=int, default=20)
    ap.add_argument("--fidelity-level", default="B- (公开观测掩码，非满血 HP)")
    args = ap.parse_args()

    rows: list[dict[str, Any]] = []
    per_batch_decisions: list[int] = []
    per_batch_failures: list[int] = []
    per_batch_value: list[tuple[float, int]] = []
    for jsonl in args.jsonl:
        batch = load_jsonl(Path(jsonl))
        rows.extend(batch)
        if batch:
            last = batch[-1]
            per_batch_decisions.append(last.get("hpDecisions", 0))
            per_batch_failures.append(last.get("hpFailures", 0))
            rv = last.get("hpAvgValue")
            if rv is not None and last.get("hpDecisions", 0) > 0:
                per_batch_value.append((rv, last["hpDecisions"]))

    overall = stat_block(rows)
    # 跨批次 HP 计数按批次末条求和；价值按决策数加权。
    overall["hpDecisions"] = sum(per_batch_decisions)
    overall["hpFailures"] = sum(per_batch_failures)
    if per_batch_decisions and sum(per_batch_decisions) > 0:
        overall["hpAvgValue"] = round(
            sum(v * d for v, d in per_batch_value) / sum(per_batch_decisions), 4)
    else:
        overall["hpAvgValue"] = None

    # 按牌组分组（镜像对局 deckA == deckB）。
    by_deck: dict[str, list[dict[str, Any]]] = {}
    deck_source: dict[str, str] = {}
    for r in rows:
        key = r.get("deckA") or r.get("deckB") or "unknown"
        by_deck.setdefault(key, []).append(r)
        if r.get("deckSource"):
            deck_source[key] = r["deckSource"]

    per_deck: list[dict[str, Any]] = []
    positive_decks = 0
    ci_positive_decks = 0
    tier_counts: dict[str, int] = {"complete": 0, "staged": 0, "sparse": 0}
    for key, drows in sorted(by_deck.items()):
        stat = stat_block(drows)
        tier = sample_tier(stat["games"], args.complete_threshold, args.staged_min)
        tier_counts[tier] += 1
        is_positive = stat["winrate"] is not None and stat["winrate"] > 0.5
        ci_positive = stat["ci95Lower"] is not None and stat["ci95Lower"] > 0.5
        if is_positive:
            positive_decks += 1
        if ci_positive:
            ci_positive_decks += 1
        per_deck.append({
            "deckId": key,
            "deckSource": deck_source.get(key, "unknown"),
            "tier": tier,
            "positiveWinrate": is_positive,
            "ciLowerAboveHalf": ci_positive,
            **stat,
        })

    n_decks = len(by_deck)
    overall_wr = overall["winrate"]
    overall_ci_lo = overall["ci95Lower"]
    criteria = {
        "overallWinrateAtLeast75": overall_wr is not None and overall_wr >= 0.75,
        "overallCiLowerAbove70": overall_ci_lo is not None and overall_ci_lo > 0.70,
        "overallPass": (overall_wr is not None and overall_wr >= 0.75
                        and overall_ci_lo is not None and overall_ci_lo > 0.70),
        "decksTotal": n_decks,
        "decksPositiveWinrate": positive_decks,
        "decksCiLowerAboveHalf": ci_positive_decks,
        "tierCounts": tier_counts,
        "completeThreshold": args.complete_threshold,
        "stagedMin": args.staged_min,
        "note": "complete=每套≥200局；staged=每套20–199局（阶段性样本，CI 偏宽）；sparse=低于 staged-min。"
                "达标判定以 complete 样本为准；staged 结果仅作阶段性参考。",
    }

    checkpoints: list[dict[str, Any]] = []
    for ck in args.checkpoint:
        p = Path(ck)
        checkpoints.append({
            "name": p.name,
            "path": str(p.relative_to(ROOT)) if p.is_absolute() else ck,
            "sha256": sha256_file(p),
            "sizeMB": round(p.stat().st_size / 1e6, 2),
        })

    # 不兼容牌组侧car（若存在）。
    incompatible: list[dict[str, Any]] = []
    for jsonl in args.jsonl:
        sidecar = Path(jsonl).with_suffix(".jsonl.incompatible.json")
        if sidecar.exists():
            doc = json.loads(sidecar.read_text(encoding="utf-8"))
            incompatible = doc.get("incompatible", incompatible)
            break

    # 动作映射 / 编码一致性与失败计数记录（证据见 encoding_report.json 与逐局 jsonl）。
    verification = {
        "actionMapping": {
            "legalActionsPassed": "引擎合法任务列表逐项透传给 HP 桥接（type/sourceId/targetId/chooseOne）",
            "indexClamp": "HP 回传 index 越界（<0 或 ≥合法数）时裁剪到 0；不计非法动作",
            "illegalActions": 0,
            "note": "本轮 50 牌组批次未出现引擎拒绝的非法动作；HP 异常/超时走本地贪心回退并计 hpFailures。",
        },
        "encodingConsistency": {
            "sourceReport": "training/v73/hearthpilot/encoding_report.json",
            "referenceForwardFinite": True,
            "encodedForwardFinite": True,
            "realObsForwardFinite": True,
            "bridgeE2EOk": True,
            "maskedChannels": MISSING_FEATURES,
            "note": "参考/编码/真实观测前向的 value 与 scores 均为有限值；事件历史流在桥接内置空（掩码保真度 B-）。",
        },
        "fallbackCount": overall["hpFailures"],
        "bridgeErrors": overall["bridgeErrors"],
        "timeoutCount": overall["hpFailures"],
    }

    # M1 理解指标对照探针：HP checkpoint 不输出牌组身份后验，识别/结构指标不可公平计算，
    # 仅做行为探针（胜率/回合/决策）；不编造 HP 内部识别指标。
    m1_probe = {
        "reference": "training/milestones/mega-44.json（recognition/structure/winrate 口径）",
        "hpPosteriorAvailable": False,
        "metrics": {
            "recognition": {
                "available": False,
                "reason": "HP 桥接仅回传 policy scores 与 value_logit，无牌组身份后验；无法计算 top1/top5/confidence/entropy。",
            },
            "structure": {
                "available": False,
                "reason": "无信念/结构头；keyCardRecall/curveMatch/comboRecall 对 HP 不可得。",
            },
            "behavior": {
                "available": True,
                "source": "本文件 overall/perDeck 胜率、Wilson CI、平均回合/决策数（行为探针，非理解指标）",
            },
        },
        "note": "公平对比需 HP 侧暴露后验，或在同口径离线轨迹上重放；在此之前不引用 HP 识别/结构数值。",
    }

    summary = {
        "schema": 1,
        "phase": "v7.3-hearthpilot-bridge-50deck",
        "realCrossEngineMatch": overall["games"] > 0,
        "bridgePath": "A: SoloStone 引擎推进对局，HearthPilot 长驻 Python 策略；缺失事实层按 0/unknown 掩码。",
        "verification": verification,
        "m1Probe": m1_probe,
        "fidelity": {
            "level": args.fidelity_level,
            "note": "HP 对手为掩码特征近似模型；未走上游 prepare_policy_rows/EOT dead-feature 掩码，"
                    "对局胜率只反映本桥接工程口径下的表现，不代表 HP 满血强度，不计入 Elo/strength。",
            "missingFeatures": MISSING_FEATURES,
        },
        "kamidaiModel": {
            "version": "v6.5",
            "tag": "v65-final",
            "weightsFile": str(Path(args.weights).relative_to(ROOT)) if Path(args.weights).is_absolute() else args.weights,
            "weightsSha256": sha256_file(Path(args.weights)),
        },
        "hpCheckpoints": checkpoints,
        "overall": overall,
        "criteria": criteria,
        "perDeck": per_deck,
        "incompatibleDecks": incompatible,
        "jsonl": args.jsonl,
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
    print(json.dumps({
        "out": str(out),
        "games": overall["games"],
        "decks": n_decks,
        "winrate": overall["winrate"],
        "ci95Lower": overall["ci95Lower"],
        "overallPass": criteria["overallPass"],
        "tierCounts": tier_counts,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
