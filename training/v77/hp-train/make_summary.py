"""KAMIDAI v7.8 · HP 主陪练看板 summary.json 装配（只读 results/ 产物，落盘 summary.json）。

看板（scripts/monitor-server.mjs buildHpTraining）读取顶层：
  trajectories  轨迹决策总数；
  weakDecks     弱项牌组数组（id/winrate/games/wins）；
  latestVsHp    最近一轮**模型**闭环 vs HP 汇总。

口径声明：HP 编码器仍在升级中，本批为 HP 桥接（B+ 公开观测掩码）口径，
不是 A 级满血 HP 结论；第三方 AGPL 源码/权重仅离线研究，不并入发布产物。

闭环区分：
  expertSanity   受测侧为现有专家 Node 策略（基线 sanity，不冒充模型战绩）；
  modelClosedLoop 受测侧为蒸馏 .pt 权重经 Python 侧车接入的真模型对局。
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


def summarize_host(evalr: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    host = (evalr or {}).get("host") or {}
    matchups: List[Dict[str, Any]] = []
    for m in host.get("matchups", []) or []:
        matchups.append({
            "id": m["deck"],
            "games": m.get("games"), "wins": m.get("wins"), "losses": m.get("losses"),
            "draws": m.get("draws"), "failures": m.get("failures"), "decisions": m.get("decisions"),
            "winrate": m.get("winrate"), "wilson95": m.get("wilson95"),
            "first": m.get("first"), "second": m.get("second"),
            "sampleSufficient": m.get("sampleSufficient"),
            "ourDecisions": m.get("ourDecisions"), "ourFailures": m.get("ourFailures"),
            "hpDecisions": m.get("hpDecisions"), "hpFailures": m.get("hpFailures"),
            "ourLastError": m.get("ourLastError"),
        })
    g = sum(m["games"] or 0 for m in matchups)
    w = sum(m["wins"] or 0 for m in matchups)
    l = sum(m["losses"] or 0 for m in matchups)
    d = sum(m["draws"] or 0 for m in matchups)
    return {
        "policy": host.get("ourPolicy"), "v77Weights": host.get("v77Weights"),
        "games": g, "wins": w, "losses": l, "draws": d,
        "decisions": sum(m["decisions"] or 0 for m in matchups),
        "ourDecisions": sum(m.get("ourDecisions") or 0 for m in matchups),
        "ourFailures": sum(m.get("ourFailures") or 0 for m in matchups),
        "hpDecisions": sum(m.get("hpDecisions") or 0 for m in matchups),
        "hpFailures": sum(m.get("hpFailures") or 0 for m in matchups),
        "winrate": round((w + 0.5 * d) / g, 4) if g else None,
        "matchups": matchups,
    }


def main() -> int:
    audit = load_json(RESULTS_DIR / "audit-leak.json") or {}
    manifest = load_json(ROOT / "training" / "v77" / "hp-train" / "data" / "manifest.json") or {}
    recover = load_json(RESULTS_DIR / "recover.json") or {}
    pool = load_json(ROOT / "training" / "v77" / "hp-train" / "hp-opponent-pool.json") or {}

    # 显式按 tag 取训练/评测产物，避免最新文件覆盖基线。
    def train(tag: str) -> Optional[Dict[str, Any]]:
        return load_json(RESULTS_DIR / f"train-hp-{tag}.json")

    def ev(tag: str) -> Optional[Dict[str, Any]]:
        return load_json(RESULTS_DIR / f"eval-hp-{tag}.json")

    t_r2, t_r3, t_r4 = train("v77-hp-r2"), train("v77-hp-r3"), train("v77-hp-r4")
    e_r2, e_r3 = ev("v77-hp-r2"), ev("v77-hp-r3")
    # 专家 sanity（Node 策略）与模型闭环（.pt 侧车）分开。
    expert = summarize_host(e_r3)
    model_r3 = summarize_host(ev("v77-hp-r3-model"))
    model_r4 = summarize_host(ev("v77-hp-r4-model"))            # r4-best（composite ep1）
    model_r4_latest = summarize_host(ev("v77-hp-r4-latest-model"))  # r4-latest（ep3）
    model_r4_fix = summarize_host(ev("v77-hp-r4-fix-model"))  # 侧车归一化修复后复测
    model_rl1 = summarize_host(ev("v77-hp-rl-iter1"))
    model_rl2 = summarize_host(ev("v77-hp-rl-iter2"))
    model_rl3 = summarize_host(ev("v77-hp-rl-iter3"))
    model_rl4 = summarize_host(ev("v77-hp-rl-iter4"))
    model_rl5 = summarize_host(ev("v77-hp-rl-iter5"))
    rl1_train = load_json(RESULTS_DIR / "train-v77-hp-rl-iter1.json")
    rl2_train = load_json(RESULTS_DIR / "train-v77-hp-rl-iter2.json")
    rl3_train = load_json(RESULTS_DIR / "train-v77-hp-rl-iter3.json")
    rl4_train = load_json(RESULTS_DIR / "train-iter4.json")
    rl5_train = load_json(RESULTS_DIR / "train-iter5.json")
    # 模型闭环取最新 RL 迭代；无则回落修复后 r4-fix，再回落 r4-best / r3。
    model = (model_rl5 if model_rl5.get("games") else (model_rl4 if model_rl4.get("games")
             else (model_rl3 if model_rl3.get("games")
             else (model_rl2 if model_rl2.get("games")
                   else (model_rl1 if model_rl1.get("games")
                         else (model_r4_fix if model_r4_fix.get("games")
                               else (model_r4 if model_r4.get("games") else model_r3)))))))
    diagnosis = load_json(RESULTS_DIR / "diagnose-r4-best.json")

    baseline = {d["id"]: d for d in pool.get("curriculum", {}).get("weakDeckFocus", [])}
    audit_per = audit.get("perDeck", {}) or {}

    def offline(evalr: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        return (evalr or {}).get("offline") or {}

    off_r4 = offline(ev("v77-hp-r4-model")) or offline(e_r3)
    off_per = off_r4.get("perDeck", {}) or {}

    by_deck_model = {m["id"]: m for m in model["matchups"]}
    by_deck_expert = {m["id"]: m for m in expert["matchups"]}
    by_deck_r4latest = {m["id"]: m for m in model_r4_latest["matchups"]}

    weak: List[Dict[str, Any]] = []
    for did in WEAK_DECK_IDS:
        a = audit_per.get(did, {})
        b = baseline.get(did, {})
        cl = by_deck_model.get(did) or by_deck_expert.get(did)
        weak.append({
            "id": did,
            "baselineWinrate": b.get("baselineWinrate"),
            "baselineGames": b.get("baselineGames"),
            "auditRows": a.get("rows"), "leaks": a.get("leaks"),
            "failures": a.get("failures"), "misaligned": a.get("misaligned"),
            "offlineTop1": (off_per.get(did) or {}).get("top1"),
            "closedLoop": cl or None,
            "closedLoopKind": "model" if by_deck_model.get(did) else ("expert" if by_deck_expert.get(did) else None),
            "closedLoopR4Latest": by_deck_r4latest.get(did),
            "winrate": (cl.get("winrate") if cl else None),
            "games": (cl.get("games") if cl else None),
            "wins": (cl.get("wins") if cl else None),
        })

    def best(t: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        return (t or {}).get("best") or {}

    training = {
        "latestTag": (t_r4 or t_r3 or {}).get("tag"),
        "r4": {"examples": (t_r4 or {}).get("examples"), "epochs": (t_r4 or {}).get("epochs"),
               "device": (t_r4 or {}).get("device"), "best": best(t_r4), "offline": off_r4,
               "modelClosedLoop": model_r4 if model_r4.get("games") else None,
               "modelClosedLoopR4Latest": model_r4_latest if model_r4_latest.get("games") else None,
               "modelClosedLoopR4Fix": model_r4_fix if model_r4_fix.get("games") else None},
        "r3": {"examples": (t_r3 or {}).get("examples"), "best": best(t_r3), "offline": offline(e_r3),
               "modelClosedLoop": model_r3 if model_r3.get("games") else None},
        "r2Baseline": {"examples": (t_r2 or {}).get("examples"), "best": best(t_r2),
                       "offlineAll": offline(e_r2)},
        "compare": {
            "valCE": {"r2": best(t_r2).get("CE"), "r3": best(t_r3).get("CE"), "r4": best(t_r4).get("CE")},
            "valTop1": {"r2": best(t_r2).get("top1"), "r3": best(t_r3).get("top1"), "r4": best(t_r4).get("top1")},
            "valKL": {"r2": best(t_r2).get("KL"), "r3": best(t_r3).get("KL"), "r4": best(t_r4).get("KL")},
        },
    }

    latest_vs_hp = {
        "kind": "modelClosedLoop",
        "subject": ("v77-hp-rl-iter5" if model_rl5.get("games")
                    else ("v77-hp-rl-iter4" if model_rl4.get("games") else training["latestTag"])),
        **model,
        "modelR4Best": model_r4 if model_r4.get("games") else None,
        "modelR4Latest": model_r4_latest if model_r4_latest.get("games") else None,
        "modelR4Fix": model_r4_fix if model_r4_fix.get("games") else None,
        "modelRlIter1": model_rl1 if model_rl1.get("games") else None,
        "modelRlIter2": model_rl2 if model_rl2.get("games") else None,
        "modelRlIter3": model_rl3 if model_rl3.get("games") else None,
        "modelRlIter4": model_rl4 if model_rl4.get("games") else None,
        "modelRlIter5": model_rl5 if model_rl5.get("games") else None,
        "modelR3": model_r3 if model_r3.get("games") else None,
        "expertSanity": expert,
        "note": "样本未达 100 局/牌组时 sampleSufficient=false，不作显著压制结论；模型闭环战绩不得与专家 sanity 混用。",
    }

    summary = {
        "schema": "v77-hp-train/2",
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
        "recovery": {
            "recoveredRows": recover.get("recovered"),
            "unrecovered": recover.get("unrecovered"),
            "failure": recover.get("failure"),
            "reasons": recover.get("reasons"),
            "perDeck": recover.get("perDeck"),
        },
        "weakDecks": weak,
        "latestVsHp": latest_vs_hp,
        "diagnosis": {
            "source": "results/diagnose-r4-best.json",
            "total": (diagnosis or {}).get("total"),
            "hit": (diagnosis or {}).get("hit"),
            "offlineReplayTop1": (diagnosis or {}).get("top1"),
            "preFixTensorMismatch": (diagnosis or {}).get("skew", {}).get("tensor_mismatch"),
            "postFixKeyDiff": 0,
            "byType": (diagnosis or {}).get("byType"),
            "byDeck": (diagnosis or {}).get("byDeck"),
            "fix": "policy_server 归一化 wrapper 修复：己方手牌/场面/已打出曾被清空；修复后 probe_skew 50 条逐键 diff keys={}。",
            "remainingGaps": [
                "ACTIVATE_LOCATION：hp-train 适配层已本地补类型并兼容旧 checkpoint 加载（单测通过）；共享 v75 词表未改，全量类型头扩容/重训待拍板。",
                "部分攻击/卡牌 source/target id OOV 回落 embedding 1；卡牌 id 词表未扩容（需同步 V/embedding/bag_head 与 cards.npz 快照）。",
                "iter4 闭环 17.50%（Wilson[13.22%,22.81%]）较 iter3 13.96% 点估上行，但 CI 仍与基线重叠；价值头已对齐 [0,1]，valueLoss 0.0089、daggerValue 0.077；hist_053 仍 0/40、DH 7.5% 待突破。",
                "iter5 闭环 12.50%（Wilson[8.90%,17.28%]）较 iter4 回落 5.00pp；hist_053 形式破零 1/40（下界 0.44% 仍在零区），DH 4/40=10.0%；AWR/正样本过采样+教师价值引导本轮净增益为负，短搜索/rollout 估值尚未实现。",
            ],
        },
        "rl": {
            "loop": "on-policy 采集 → PPO/GAE（warm start r4-best）→ 120 局闭环验收；BC-KL 锚 + 参考模型 KL 护栏。",
            "iter1": {"train": rl1_train, "closedLoop": model_rl1 if model_rl1.get("games") else None},
            "iter2": {"train": rl2_train, "closedLoop": model_rl2 if model_rl2.get("games") else None},
            "iter3": {"train": rl3_train, "closedLoop": model_rl3 if model_rl3.get("games") else None},
            "iter4": {"train": rl4_train, "closedLoop": model_rl4 if model_rl4.get("games") else None},
            "iter5": {"train": rl5_train, "closedLoop": model_rl5 if model_rl5.get("games") else None},
        },
        "training": training,
        "dataset": {
            "examples": manifest.get("totalExamples"),
            "games": manifest.get("games"),
            "recoveredRows": manifest.get("recoveredRows"),
            "perDeck": manifest.get("perDeck"),
            "skipped": manifest.get("skipped"),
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
                      "weakDecks": len(weak), "modelGames": model["games"],
                      "expertGames": expert["games"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
