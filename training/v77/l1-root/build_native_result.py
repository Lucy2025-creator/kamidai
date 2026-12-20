"""v7.7 · 汇总已落盘的原生 HsSim 对照批次，固化 result-native-14m-full-best.json。

读取 training/v77/l1-root/native-games-out-c{k}.jsonl 与 native-diag-model-c{k}.jsonl，
复用 native_eval.aggregate 口径；未完成批次（无 games-out）自动排除。
只读汇总：不训练、不写权重、不改既有链路。
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
L1 = ROOT / "training" / "v75" / "eval" / "l1"
OUT_DIR = ROOT / "training" / "v77" / "l1-root"

spec = importlib.util.spec_from_file_location("native_eval", OUT_DIR / "native_eval.py")
N = importlib.util.module_from_spec(spec)
spec.loader.exec_module(N)


def load_jsonl(path: Path) -> list:
    if not path.exists():
        return []
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]


def main() -> None:
    games: list = []
    diags: list = []
    chunks: list = []
    k = 0
    while True:
        g = OUT_DIR / f"native-games-out-c{k}.jsonl"
        d = OUT_DIR / f"native-diag-model-c{k}.jsonl"
        if not g.exists():
            break
        gs = load_jsonl(g)
        ds = load_jsonl(d)
        if gs:  # 仅有对局结果的批次纳入胜率聚合
            games.extend(gs)
            diags.extend(ds)
            chunks.append({"chunk": k, "games": len(gs), "decisions": len(ds)})
        else:
            chunks.append({"chunk": k, "games": 0, "decisions": len(ds),
                            "note": "批次中断，无对局结果，已排除出胜率聚合"})
        k += 1

    seed_base = 761101
    agg = N.aggregate(games, seed_base, diags, True)

    e1 = json.loads((L1 / "result-14m-1m-e1.json").read_text(encoding="utf-8"))
    best = json.loads((L1 / "result-14m-full-best.json").read_text(encoding="utf-8"))

    summary = {
        "schema": "v77-native-result/1",
        "weights": {"file": str(ROOT / "training" / "v75" / "scaling" /
                                "weights-14m-full-best.pt"), "tag": "14m-full-best (ep1)"},
        "protocol": {
            "engine": "HsSim / SabberStoneCore native (third_party/SoloStone/sim/HsSim)",
            "hiddenInfo": True,
            "sideSwap": "偶数局模型 player / 奇数局模型 opponent",
            "seedBase": seed_base,
            "baseline": "本地复刻 GreedyPolicy（公开观测启发式，非 v6.5 锚点）",
            "bridge": "oracle stdio 逐决策，引擎 workers=1",
            "completedChunks": chunks,
        },
        "modelVsGreedy": agg,
        "jsComparison": {
            "note": "JS 引擎对手为 v6.5 锚点专家；原生对手为复刻贪心，对手强度与牌池不同，胜率不可直接相减。",
            "jsL1Best": {"winrate": best["winrate"], "wilson95": best["wilson95"],
                         "pairedBootstrap95": best["pairedBootstrap95"],
                         "games": best["games"]},
            "jsL1e1": {"winrate": e1["winrate"], "wilson95": e1["wilson95"],
                       "pairedBootstrap95": e1["pairedBootstrap95"]},
        },
        "controlGreedyVsGreedy": {
            "status": "not-run",
            "note": "本轮未跑成 greedy-vs-greedy 公平性对照；桥接公平性未直接验证。",
        },
        "limitations": [
            "原生对照 600 局（未达 1000 目标）；CI 跨 0.5，属持平/略优区间，不是显著压制。",
            "对手为本地复刻贪心，非 JS 链路的 v6.5 锚点专家；两套牌池/职业不同。",
            "未跑成 greedy-vs-greedy 控制批；不能排除桥接侧系统性偏差。",
            "隐藏信息合规：对手手牌仅张数，不传手牌内容/牌库顺序/奥秘 cardId。",
            "离线 val 指标（Top-1 97.35%）不替代 L1 对局结论。",
        ],
    }

    out = OUT_DIR / "result-native-14m-full-best.json"
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"out": str(out), "games": agg["games"]["valid"],
                      "winrate": agg["winrate"], "wilson": agg["wilson95"]},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
