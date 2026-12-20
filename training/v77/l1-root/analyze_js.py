"""v7.7 错误归因（JS 引擎 L1 既有结果 + debug 决策采样）。

只读数据源：
  · training/v75/eval/l1/result-14m-1m-e1.json
  · training/v75/eval/l1/result-14m-full-best.json
  · training/v75/eval/l1/debug-decisions.jsonl（787 条小样本调试决策）

产出：training/v77/l1-root/attribution-js.json（结构化归因）。
不训练、不写权重、不改既有链路。
"""
from __future__ import annotations

import json
import statistics
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
L1 = ROOT / "training" / "v75" / "eval" / "l1"
OUT = ROOT / "training" / "v77" / "l1-root" / "attribution-js.json"


def load(p: Path) -> dict:
    return json.loads(p.read_text(encoding="utf-8"))


def hero_consistency(e1: dict, best: dict) -> list:
    rows = []
    for hero, b in best["byHero"].items():
        e = e1["byHero"].get(hero, {"n": 0, "score": 0, "winrate": 0.0})
        rows.append({
            "hero": hero, "n": b["n"],
            "bestWinrate": b["winrate"], "e1Winrate": e["winrate"],
            "delta": round(b["winrate"] - e["winrate"], 4),
            "weak": b["winrate"] < 0.4,
        })
    rows.sort(key=lambda r: r["bestWinrate"])
    return rows


def weakest_decks(best: dict, threshold: float = 0.125) -> list:
    return [d for d in best["byDeck"] if d["winrate"] <= threshold]


def analyze_debug(path: Path) -> dict:
    entries = json.loads(path.read_text(encoding="utf-8"))
    types = Counter(e["resp"]["top"][0]["type"] for e in entries)
    vals = [e["resp"]["value"] for e in entries]
    probs = [e["resp"]["top"][0]["prob"] for e in entries]
    n_acts = Counter(e["nActs"] for e in entries)
    et = [e for e in entries if e["resp"]["top"][0]["type"] == "END_TURN"]
    single = [e for e in entries if e["nActs"] == 1]
    # 低置信（top1 概率 < 0.5）
    low_conf = [e for e in entries if e["resp"]["top"][0]["prob"] < 0.5]
    # 价值偏低但仍出牌（疑似悲观判断）
    low_val_play = [e for e in entries if e["resp"]["value"] < 0.3
                    and e["resp"]["top"][0]["type"] == "PLAY_CARD"]
    return {
        "n": len(entries),
        "typeDistribution": dict(types),
        "typeShare": {k: round(v / len(entries), 4) for k, v in types.items()},
        "value": {"mean": round(statistics.mean(vals), 4),
                  "median": statistics.median(vals), "min": min(vals), "max": max(vals),
                  "below0.3": sum(1 for v in vals if v < 0.3)},
        "top1Prob": {"mean": round(statistics.mean(probs), 4),
                     "median": statistics.median(probs),
                     "below0.5": len(low_conf)},
        "nActs": dict(sorted(n_acts.items())),
        "endTurn": {"count": len(et), "share": round(len(et) / len(entries), 4),
                    "handAvg": round(statistics.mean(len(e["hand"]) for e in et), 2),
                    "boardAvg": round(statistics.mean(len(e["board"]) for e in et), 2)},
        "singleAction": {"count": len(single),
                         "share": round(len(single) / len(entries), 4)},
        "lowValuePlay": len(low_val_play),
        "note": "debug 采样不含逐决策对局胜负，价值校准无法在该文件内闭合；"
                "原生对照批次的 diags 按局回填结果后再算校准/Brier。",
    }


def main() -> None:
    e1 = load(L1 / "result-14m-1m-e1.json")
    best = load(L1 / "result-14m-full-best.json")
    debug = analyze_debug(L1 / "debug-decisions.jsonl")

    hero_rows = hero_consistency(e1, best)
    weak = weakest_decks(best)

    summary = {
        "schema": "v77-js-attribution/1",
        "jsEngine": "自研 JS 引擎 src/v5/engine.js（非 SabberStone 原生）",
        "results": {
            "1m-e1": {"winrate": e1["winrate"], "wilson": e1["wilson95"],
                      "pairedDelta": e1["pairedBootstrap95"],
                      "games": e1["games"]},
            "full-best": {"winrate": best["winrate"], "wilson": best["wilson95"],
                          "pairedDelta": best["pairedBootstrap95"],
                          "games": best["games"],
                          "sideSplit": best["sideSplit"]},
        },
        "heroComparison": hero_rows,
        "weakDecks": weak,
        "weakDeckCount": {"zeroPct": sum(1 for d in best["byDeck"] if d["winrate"] == 0),
                          "le125": len(weak)},
        "debug": debug,
        "preliminaryFindings": [
            "两轮头对头胜率 42.84% / 43.21%，配对 Δ 上界仍为负，1104 局样本下不是噪声；"
            "动作模仿 Top-1 已 97.35% 但对局强度不足，指向策略/价值泛化或规则口径差。",
            "职业分化大：priest/hunter/warrior/paladin ≥54%，druid/mage/warlock/shaman ≤31%；"
            "弱项集中在高费过渡、任务线、蛋体系与 combo 卡组。",
            "后手比先手弱约 6pp（46.20% vs 40.22%），开局手牌/节奏编码可能不充分。",
            "debug 采样 top1 概率中位 0.9998（高置信、双峰），价值均值 0.463；"
            "288/787 决策价值 <0.3，悲观判断与实际走势的偏差需在原生对照中闭合。",
            "JS 引擎与 SabberStone 规则实现存在残余口径差；需原生引擎同权重对照量化该差值。",
        ],
    }
    OUT.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"out": str(OUT), "bestWinrate": best["winrate"],
                      "weakDecks": len(weak)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
