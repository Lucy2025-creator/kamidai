#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
通用两权重同口径评测对比（确定性 argmax，同种子基准）。

读两份 eval JSON（`result-v78-rl-eval-*.json`），逐对手输出胜率 / Wilson /
前后胜率差 + 两比例 Wald 95% CI；附带决策数、失败、桥接错误。可选挂接 rollout /
ppo-summary 快照。口径：前后为两次独立对局（同种子/同牌组切片，不同权重），未逐局配对，
差 CI 为两比例 Wald 近似，仅作量级判读。只读评测 JSON，不写权重。
"""
import argparse
import json
import math
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
D = os.path.join(ROOT, 'training', 'v78-ppo')


def wilson(wins, n, z=1.96):
    if not n:
        return {"winrate": 0, "lower": 0, "upper": 0, "n": 0, "wins": 0}
    p = wins / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(max(0, p * (1 - p) / n) + z * z / (4 * n * n)) / denom
    return {"winrate": round(p, 4), "lower": round(max(0, center - half), 4),
            "upper": round(min(1, center + half), 4), "n": n, "wins": wins}


def load(name):
    with open(os.path.join(D, name), encoding='utf-8') as f:
        return json.load(f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--before", required=True)
    ap.add_argument("--after", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--before-label", default="before")
    ap.add_argument("--after-label", default="after")
    ap.add_argument("--rollout", default=None)
    ap.add_argument("--ppo", default=None)
    args = ap.parse_args()

    before = load(args.before)
    after = load(args.after)

    out = {"schema": "v78-rl-compare/1", "protocol": after.get("protocol", {}),
           "labels": {"before": args.before_label, "after": args.after_label},
           "sourceWeights": before["weights"]["file"], "candidate": after["weights"]["file"],
           "opponents": {},
           "note": "前后两次独立对局，未逐局配对；差 CI 为两比例 Wald 近似。"}

    for opp, b in before["opponents"].items():
        a = after["opponents"][opp]
        nb, na = b["games"], a["games"]
        pb, pa = b["winrate"], a["winrate"]
        delta = round(pa - pb, 4)
        se = math.sqrt(pb * (1 - pb) / nb + pa * (1 - pa) / na)
        lo, hi = round(delta - 1.96 * se, 4), round(delta + 1.96 * se, 4)
        out["opponents"][opp] = {
            "before": {"games": nb, "wins": b["wins"], "losses": b["losses"], "draws": b["draws"],
                       "winrate": pb, "wilson95": b["wilson95"], "decisions": b["decisions"],
                       "failures": b["failures"], "bridgeErrors": b["bridgeErrors"],
                       "pairedBootstrap95": b.get("pairedBootstrap95"), "signTest": b.get("signTest")},
            "after": {"games": na, "wins": a["wins"], "losses": a["losses"], "draws": a["draws"],
                      "winrate": pa, "wilson95": a["wilson95"], "decisions": a["decisions"],
                      "failures": a["failures"], "bridgeErrors": a["bridgeErrors"],
                      "pairedBootstrap95": a.get("pairedBootstrap95"), "signTest": a.get("signTest")},
            "deltaAfterMinusBefore": delta,
            "deltaWald95": [lo, hi],
            "significantAt05": not (lo <= 0 <= hi),
        }

    if args.rollout and os.path.exists(os.path.join(D, args.rollout)):
        ro = load(args.rollout)
        out["rollout"] = {
            "episodes": sum(v["games"] for v in ro["opponents"].values()),
            "decisions": ro["audit"]["checked"],
            "missingLogp": ro["audit"]["missingLogp"],
            "opponentHandLeak": ro["audit"]["opponentHandLeak"],
            "logpCoverage": ro["audit"]["logpCoverage"],
            "perOpponent": {k: {"games": v["games"], "winrate": v["winrate"], "wilson95": v["wilson95"]}
                            for k, v in ro["opponents"].items()},
            "curriculum": ro["curriculum"],
        }
    if args.ppo and os.path.exists(os.path.join(D, args.ppo)):
        pp = load(args.ppo)
        out["ppo"] = {"records": pp["records"], "train": pp["train"], "val": pp["val"],
                      "config": pp["config"], "history": pp["history"]}

    path = os.path.join(D, args.out)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    for opp, v in out["opponents"].items():
        print(f"{opp}: {args.before_label} {v['before']['winrate']} -> {args.after_label} "
              f"{v['after']['winrate']} delta {v['deltaAfterMinusBefore']} "
              f"CI {v['deltaWald95']} sig={v['significantAt05']}")
    print("out:", path)


if __name__ == '__main__':
    main()
