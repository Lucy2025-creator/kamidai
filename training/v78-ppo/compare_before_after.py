#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
对比 RL 前后同口径评测（96 局/对手，确定性 argmax，同种子基准 782201）。

读 `result-v78-rl-eval-before-v78-best.json`（源 v78-full-best）与
`result-v78-rl-eval-candidate-rl.json`（PPO candidate），逐对手输出胜率 / Wilson /
前后胜率差 + 两比例 Wald 95% CI；统计决策数、失败、桥接错误、手牌泄漏。

口径限制：前后为两次独立对局（同种子/同牌组切片，不同权重），未做逐局配对；
跨 run 差用两比例近似 CI，样本 96/臂，仅作量级判读。只读评测 JSON，不写权重。
"""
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
    before = load('result-v78-rl-eval-before-v78-best.json')
    after = load('result-v78-rl-eval-candidate-rl.json')
    rollout = load('result-v78-rl-rollout-v78-full-best.json')
    ppo = load('candidate-rl/ppo-summary.json')

    out = {"schema": "v78-rl-before-after/1", "protocol": after["protocol"],
           "sourceWeights": before["weights"]["file"], "candidate": after["weights"]["file"],
           "opponents": {}, "rollout": {"episodes": rollout["audit"]["checked"] and None},
           "note": "前后两次独立对局，未逐局配对；差 CI 为两比例 Wald 近似，n=96/臂。"}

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
                       "pairedBootstrap95": b["pairedBootstrap95"], "signTest": b["signTest"]},
            "after": {"games": na, "wins": a["wins"], "losses": a["losses"], "draws": a["draws"],
                      "winrate": pa, "wilson95": a["wilson95"], "decisions": a["decisions"],
                      "failures": a["failures"], "bridgeErrors": a["bridgeErrors"],
                      "pairedBootstrap95": a["pairedBootstrap95"], "signTest": a["signTest"]},
            "deltaAfterMinusBefore": delta,
            "deltaWald95": [lo, hi],
            "significantAt05": not (lo <= 0 <= hi),
        }

    out["rollout"] = {
        "episodes": sum(v["games"] for v in rollout["opponents"].values()),
        "decisions": rollout["audit"]["checked"],
        "missingLogp": rollout["audit"]["missingLogp"],
        "opponentHandLeak": rollout["audit"]["opponentHandLeak"],
        "logpCoverage": rollout["audit"]["logpCoverage"],
        "perOpponent": {k: {"games": v["games"], "winrate": v["winrate"], "wilson95": v["wilson95"]}
                        for k, v in rollout["opponents"].items()},
        "curriculum": rollout["curriculum"],
    }
    out["ppo"] = {"records": ppo["records"], "train": ppo["train"], "val": ppo["val"],
                  "config": ppo["config"], "history": ppo["history"]}

    path = os.path.join(D, 'result-v78-rl-before-after.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    for opp, v in out["opponents"].items():
        print(f"{opp}: before {v['before']['winrate']} after {v['after']['winrate']} "
              f"delta {v['deltaAfterMinusBefore']} CI {v['deltaWald95']} sig={v['significantAt05']}")
    print("out:", path)


if __name__ == '__main__':
    main()
