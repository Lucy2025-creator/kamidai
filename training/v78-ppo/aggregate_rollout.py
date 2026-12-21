#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从完整 rollout jsonl 重建 result-v78-rl-rollout-*.json（聚合/审计，不重放对局）。

背景：v78-rl-rollout.mjs 在收尾聚合时 `Math.max(...decMs)` 对 ~18 万元素数组展开导致
栈溢出（已在脚本内改为 reduce 修复），轨迹 jsonl 已完整落盘。本脚本只做离线聚合：
按 episodeId 分组，统计每对手局数/胜负/决策数、old-logp 覆盖与手牌泄漏审计，
课程计数/奖励统计从记录字段重建，并复用已落盘的 consumed-config 快照。

只读 training/v77/*、training/v78-open/*；产物写 training/v78-ppo/*。
"""
import argparse
import json
import math
import os
from collections import Counter, defaultdict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
V78_DIR = os.path.join(ROOT, 'training', 'v78-ppo')
CONSUMED = os.path.join(ROOT, 'training', 'v78-open', 'consumed-config.json')


def wilson(wins, n, z=1.96):
    if not n:
        return {"winrate": 0, "lower": 0, "upper": 0, "n": 0, "wins": 0}
    p = wins / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(max(0, p * (1 - p) / n) + z * z / (4 * n * n)) / denom
    return {
        "winrate": round(p, 4),
        "lower": round(max(0, center - half), 4),
        "upper": round(min(1, center + half), 4),
        "n": n,
        "wins": wins,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", default=os.path.join(V78_DIR, 'rl-trajectories.jsonl'))
    ap.add_argument("--out", default=os.path.join(V78_DIR, 'result-v78-rl-rollout-v78-full-best.json'))
    ap.add_argument("--tag", default="v78-full-best")
    ap.add_argument("--weights-file", default="training/v77/weights-v78-full-best.pt")
    ap.add_argument("--seed-base", type=int, default=781201)
    args = ap.parse_args()

    dump = args.dump
    episodes = defaultdict(list)
    audit = {"checked": 0, "missingLogp": 0, "opponentHandLeak": 0}
    with open(dump, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            episodes[r['episodeId']].append(r)
            audit['checked'] += 1
            if not (r.get('oldLogp') is not None and isinstance(r['oldLogp'], (int, float))
                    and math.isfinite(r['oldLogp'])):
                audit['missingLogp'] += 1
            if r.get('obs', {}).get('opponent', {}).get('hand') is not None:
                audit['opponentHandLeak'] += 1

    by_opp = defaultdict(lambda: {
        "games": 0, "wins": 0, "losses": 0, "draws": 0, "failures": 0,
        "decisions": 0, "bridgeErrors": 0,
    })
    reward_stats = {"wins": 0, "draws": 0, "losses": 0, "bonusTotal": 0.0}
    opponent_counts = Counter()
    for eid, recs in episodes.items():
        r0 = recs[0]
        opp = r0['opponent']
        outcome = r0['outcome']  # 1 win / 0 loss / 0.5 draw
        reward = r0.get('terminalReward')
        bonus = r0.get('bonus', 0) or 0
        st = by_opp[opp]
        st['games'] += 1
        st['decisions'] += len(recs)
        st['bridgeErrors'] += sum(1 for r in recs if r.get('bridgeError'))
        opponent_counts[opp] += 1
        if outcome == 1:
            st['wins'] += 1
            reward_stats['wins'] += 1
        elif outcome == 0.5:
            st['draws'] += 1
            reward_stats['draws'] += 1
        else:
            st['losses'] += 1
            reward_stats['losses'] += 1
        reward_stats['bonusTotal'] += bonus

    opponents = {}
    for opp, st in by_opp.items():
        valid = st['games']
        wr = (st['wins'] + st['draws'] * 0.5) / valid if valid else 0
        opponents[opp] = {
            "games": st['games'], "wins": st['wins'], "losses": st['losses'],
            "draws": st['draws'], "failures": st['failures'],
            "decisions": st['decisions'], "bridgeErrors": st['bridgeErrors'],
            "winrate": round(wr, 4), "wilson95": wilson(st['wins'] + st['draws'] * 0.5, valid),
        }

    consumed = {}
    if os.path.exists(CONSUMED):
        with open(CONSUMED, encoding='utf-8') as f:
            consumed = json.load(f)

    logp_cov = round(1 - audit['missingLogp'] / audit['checked'], 6) if audit['checked'] else 0
    result = {
        "schema": "v78-rl-rollout/1",
        "recoveredFromDump": True,
        "generatedAt": consumed.get('generatedAt') or None,
        "weights": {"file": args.weights_file, "tag": args.tag},
        "protocol": {
            "hiddenInfo": True,
            "sideSwap": "每局 g1 网络执 player / g2 网络执 enemy",
            "seedBase": args.seed_base, "gamesPerOpponent": 1000, "workers": 4, "device": "cuda",
            "sample": True, "temperature": 1.0, "stage": "C-后期",
            "note": "对手手牌仅张数；网络未见对手手牌内容；不读取 truth。胜率为采样(温度1.0)探索口径，确定性 argmax 口径见 result-v78-rl-eval-*。",
        },
        "opponents": opponents,
        "audit": {**audit, "logpCoverage": logp_cov},
        "curriculum": {
            "activeStage": consumed.get('activeStage', 'C-后期'),
            "externalWeights": consumed.get('resolvedExternalWeights', {}),
            "opponentCounts": dict(opponent_counts),
            "rewardStats": {
                "wins": reward_stats['wins'], "draws": reward_stats['draws'],
                "losses": reward_stats['losses'],
                "bonusTotal": round(reward_stats['bonusTotal'], 6),
            },
            "bcConfig": consumed.get('bc', {}),
            "consumedConfig": consumed.get('episodeCount'),
        },
        "timing": {"decisions": audit['checked'], "note": "逐决策耗时未入 dump，avg/max 在崩溃后不可恢复。"},
        "trajectoryDump": os.path.relpath(dump, ROOT).replace('\\', '/'),
    }
    out = args.out
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print(json.dumps({"episodes": len(episodes), "decisions": audit['checked'],
                      "audit": audit, "logpCoverage": logp_cov,
                      "opponents": {k: v["winrate"] for k, v in opponents.items()},
                      "rewardStats": result["curriculum"]["rewardStats"], "out": out},
                     ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
