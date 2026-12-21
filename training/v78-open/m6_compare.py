#!/usr/bin/env python3
"""M6 · 逐卡黄金对照 diff 合并（SoloStone 快照 × Fireplace 快照）。

输入：
  training/v78-open/m6-solo-snapshot.json
  training/v78-open/m6-fireplace-snapshot.json
输出：
  training/v78-open/m6-golden-diff.json

对照口径：
  * 静态：牌种/费用/攻/血/关键词/亡语旗标/奥秘旗标 逐字段比较。
  * 动态：两端都在最小对局合法打出后，对照可观测结算类别——
    场上随从（按去 hs_ 前缀的实体 id）、武器、奥秘、衍生物数量；
    英雄/对手血与手牌数只作为上下文记录，两端开局基线不同，不做绝对值判错。
  * 战吼/光环/buff/复制/发现：Fireplace 蓝图无独立旗标，只对照可观测结果。
  * diff 分级：
      engine-mismatch —— 同口径下状态/结果类别确实分叉；
      probe-gap       —— Fireplace 蓝图未暴露该标签/机制，无法据此判定引擎不一致。
"""
from __future__ import annotations

import datetime
import json
import pathlib
from typing import Any

ROOT = pathlib.Path(r"D:\DSH\Future\kamidai")
SOLO = ROOT / "training" / "v78-open" / "m6-solo-snapshot.json"
FIRE = ROOT / "training" / "v78-open" / "m6-fireplace-snapshot.json"
OUT = ROOT / "training" / "v78-open" / "m6-golden-diff.json"

KW_MAP = {
    "taunt": "taunt", "charge": "charge", "rush": "rush", "windfury": "windfury",
    "divineShield": "divine_shield", "lifesteal": "lifesteal",
    "poisonous": "poisonous", "stealth": "stealth", "reborn": "reborn", "freeze": "freeze",
}
TYPE_MAP = {3: "hero", 4: "minion", 5: "spell", 6: "enchantment", 7: "weapon",
            10: "token", 11: "location"}
# 蓝图未解析到、属探针缺口的关键词（Fireplace 常以动作代码实现而非 GameTag）
PROBE_GAP_KW = {"stealth", "deathrattle"}


def norm_id(card_id: str | None) -> str | None:
    if card_id is None:
        return None
    return (card_id[3:] if card_id.startswith("hs_") else card_id).lower()


def norm_type(fp_type: Any) -> str | None:
    if fp_type is None:
        return None
    try:
        return TYPE_MAP.get(int(fp_type), f"type-{fp_type}")
    except (TypeError, ValueError):
        return str(fp_type).lower()


def kw_sets(solo_kw: list[str], fp_flags: dict[str, bool]) -> tuple[set[str], set[str]]:
    s = {KW_MAP[k] for k in solo_kw if k in KW_MAP}
    f = {k for k, v in fp_flags.items() if v and k != "secret"}
    return s, f


def compare_card(solo: dict, fp: dict) -> dict[str, Any]:
    result: dict[str, Any] = {
        "id": solo["id"], "hsId": solo.get("hsId"), "name": solo.get("name"),
        "diffs": [], "status": "", "context": {},
    }
    if not fp.get("available"):
        result["status"] = "not-comparable"
        result["diffs"].append({"field": "availability", "kind": "probe-gap",
                                "reason": fp.get("reason", "missing-in-db")})
        return result

    ss = solo["static"]
    bp = fp["blueprint"]
    s_kw, f_kw = kw_sets(ss["kw"], bp["flags"])

    st_fp = norm_type(bp.get("type"))
    if ss["type"] != st_fp:
        result["diffs"].append({"field": "type", "kind": "engine-mismatch",
                                "solo": ss["type"], "fireplace": st_fp})
    if ss["cost"] is not None and bp.get("cost") is not None and ss["cost"] != bp["cost"]:
        result["diffs"].append({"field": "cost", "kind": "engine-mismatch",
                                "solo": ss["cost"], "fireplace": bp["cost"]})
    if ss["type"] == "minion":
        if ss["atk"] is not None and bp.get("atk") is not None and ss["atk"] != bp["atk"]:
            result["diffs"].append({"field": "attack", "kind": "engine-mismatch",
                                    "solo": ss["atk"], "fireplace": bp["atk"]})
        if ss["hp"] is not None and bp.get("health") is not None and ss["hp"] != bp["health"]:
            result["diffs"].append({"field": "health", "kind": "engine-mismatch",
                                    "solo": ss["hp"], "fireplace": bp["health"]})

    kw_missing = sorted(s_kw - f_kw)
    kw_extra = sorted(f_kw - s_kw)
    for k in kw_missing + kw_extra:
        kind = "probe-gap" if k in PROBE_GAP_KW else "engine-mismatch"
        result["diffs"].append({"field": f"keyword:{k}", "kind": kind,
                                "solo": k in s_kw, "fireplace": k in f_kw})

    ss_dr = "deathrattle" in ss["triggers"]
    fp_dr = bool(bp["flags"].get("has_deathrattle"))
    if ss_dr != fp_dr:
        result["diffs"].append({"field": "deathrattle", "kind": "probe-gap",
                                "solo": ss_dr, "fireplace": fp_dr})

    if bool(ss["secret"]) != bool(bp["flags"].get("secret")):
        result["diffs"].append({"field": "secret", "kind": "engine-mismatch",
                                "solo": bool(ss["secret"]), "fireplace": bool(bp["flags"].get("secret"))})

    sd = solo.get("dynamic", {})
    fd = fp.get("dynamic", {})
    if not sd.get("exercised") or not fd.get("exercised"):
        result["status"] = "partial" if not any(d["kind"] == "engine-mismatch" for d in result["diffs"]) else "inconsistent"
        result["diffs"].append({"field": "dynamic", "kind": "probe-gap",
                                "reason": f"solo: {sd.get('reason') or 'not-exercised'}; fireplace: {fd.get('reason') or 'not-exercised'}"})
        return result

    s_board = sorted(norm_id(b["id"]) for b in sd.get("boardAfter", []))
    f_board = sorted(norm_id(b["id"]) for b in fd.get("boardAfter", []))
    if s_board != f_board:
        result["diffs"].append({"field": "boardAfter", "kind": "engine-mismatch",
                                "solo": s_board, "fireplace": f_board})

    s_weap = norm_id(sd.get("weapon"))
    f_weap = norm_id(fd.get("weapon"))
    if s_weap != f_weap:
        result["diffs"].append({"field": "weapon", "kind": "engine-mismatch",
                                "solo": s_weap, "fireplace": f_weap})

    if sorted(norm_id(x) for x in sd.get("secrets", [])) != sorted(norm_id(x) for x in fd.get("secrets", [])):
        result["diffs"].append({"field": "secrets", "kind": "engine-mismatch",
                                "solo": sd.get("secrets"), "fireplace": fd.get("secrets")})

    result["context"] = {
        "heroHp": {"solo": sd.get("heroHp"), "fireplace": fd.get("heroHp")},
        "opponentHp": {"solo": sd.get("opponentHp"), "fireplace": fd.get("opponentHp")},
        "handCount": {"solo": len(sd.get("handAfter", [])), "fireplace": len(fd.get("handAfter", []))},
        "note": "两端开局基线不同，血/手牌数仅作上下文，不参与一致性判错。",
    }
    result["dynamicComparison"] = {"soloBoard": s_board, "fireplaceBoard": f_board}
    has_engine = any(d["kind"] == "engine-mismatch" for d in result["diffs"])
    result["status"] = "inconsistent" if has_engine else ("partial" if result["diffs"] else "consistent")
    return result


def main() -> None:
    solo = json.loads(SOLO.read_text(encoding="utf-8"))
    fire = json.loads(FIRE.read_text(encoding="utf-8"))
    fp_by_id = {c["id"]: c for c in fire["cards"]}

    cards, buckets = [], {"consistent": [], "inconsistent": [], "partial": [], "not-comparable": []}
    engine_mismatch = probe_gap = 0
    for s in solo["cards"]:
        fp = fp_by_id.get(s["id"], {"available": False, "reason": "missing-in-fireplace-db"})
        cmp = compare_card(s, fp)
        cards.append(cmp)
        buckets[cmp["status"]].append(cmp["id"])
        for d in cmp["diffs"]:
            if d["kind"] == "engine-mismatch":
                engine_mismatch += 1
            elif d["kind"] == "probe-gap":
                probe_gap += 1

    both_exercised = 0
    for s in solo["cards"]:
        fp = fp_by_id.get(s["id"])
        if fp and s.get("dynamic", {}).get("exercised") and fp.get("dynamic", {}).get("exercised"):
            both_exercised += 1

    report = {
        "schema": "v78-m6-golden-diff/1",
        "generatedAt": datetime.datetime.now().isoformat(timespec="seconds"),
        "engines": {"soloStone": "src/v5/engine.js", "fireplace": "TavernLab-HSsim fireplace"},
        "summary": {
            "totalCards": len(cards),
            "consistent": len(buckets["consistent"]),
            "inconsistent": len(buckets["inconsistent"]),
            "partial": len(buckets["partial"]),
            "notComparable": len(buckets["not-comparable"]),
            "fireplaceAvailable": fire.get("available"),
            "bothDynamicExercised": both_exercised,
            "engineMismatchFields": engine_mismatch,
            "probeGapFields": probe_gap,
        },
        "buckets": buckets,
        "cards": cards,
        "caveats": [
            "Fireplace 蓝图未暴露战吼/光环/buff/复制/发现独立旗标；这些效果只对照可观测结算结果。",
            "partial 表示静态一致但最小对局未在两端同时打出，不构成结算一致结论。",
            "not-comparable 表示该卡不在 Fireplace 卡库，跨引擎对照无法在同一卡上进行。",
            "probe-gap 字段不代表引擎行为分叉，只代表探针侧拿不到对应标签。",
        ],
    }
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "out": str(OUT), **report["summary"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
