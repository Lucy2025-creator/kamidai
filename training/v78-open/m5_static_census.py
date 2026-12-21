#!/usr/bin/env python3
"""M5 · 卡级静态普查：Modern(SabberStone) CardDefs.xml  vs  SoloStone 内部卡库。

口径说明（诚实标注，避免把引擎支持度差异当成规则差异）：
  * SoloStone 侧计数来自 ``training/v78-open/internal-calibration.json``（自研
    JS 引擎卡库，关键词/触发/效果均由本地卡定义推导）。
  * Modern 侧计数来自隔离克隆 ``.tmp/opensource-v77/SabberStone-Modern/
    .hearthstone-data/CardDefs.xml`` 的静态 GameTag 与 CARDTYPE；战吼/光环/
    buff/复制/发现/可交易这类效果不在 HS 静态 Tag 里，XML 侧无法逐卡枚举，
    对应行标 ``not-static-tag``，不与 SoloStone 效果计数直接做差。
  * 两端卡池版本/年代不同，绝对数量差异不代表结算不一致；普查只回答“静态
    标签在各引擎卡库中的覆盖面”。

输出：``training/v78-open/m5-census.json``
用法::
    python training/v78-open/m5_static_census.py
"""
from __future__ import annotations

import json
import pathlib
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
MODERN_XML = ROOT / ".tmp" / "opensource-v77" / "SabberStone-Modern" / ".hearthstone-data" / "CardDefs.xml"
SOLO_JSON = ROOT / "training" / "v78-open" / "internal-calibration.json"
OUT = ROOT / "training" / "v78-open" / "m5-census.json"

# SoloStone 机制键 → Modern XML 静态 Tag 名（None 表示该效果无静态 Tag 可枚举）。
MECHANIC_TAGS: dict[str, str | None] = {
    "taunt": "TAUNT",
    "charge": "CHARGE",
    "rush": "RUSH",
    "windfury": "WINDFURY",
    "divineShield": "DIVINE_SHIELD",
    "lifesteal": "LIFESTEAL",
    "poisonous": "POISONOUS",
    "stealth": "STEALTH",
    "deathrattle": "DEATHRATTLE",
    "secret": "SECRET",
    "reborn": "REBORN",
    "freeze": "FREEZE",
    "battlecry": None,
    "aura": None,
    "buff": None,
    "copy": None,
    "tradeable": None,
    "discover": None,
}

# CARDTYPE 枚举值 → 牌种标签（按本 CardDefs.xml 实测：3=HERO, 4=MINION,
# 5=SPELL, 6=ENCHANTMENT, 7=WEAPON, 10=TOKEN, 11=LOCATION, 12/22=BG UI）。
CARD_TYPE_MAP = {
    3: "hero", 4: "minion", 5: "spell", 6: "enchantment",
    7: "weapon", 10: "token", 11: "location", 12: "bg-ui", 22: "bg-ui",
}


def parse_modern() -> dict:
    total = 0
    by_type: dict[str, int] = {}
    by_tag: dict[str, int] = {k: 0 for k in MECHANIC_TAGS}
    if not MODERN_XML.exists():
        return {"available": False, "source": str(MODERN_XML), "totalCards": 0, "byType": {}, "byMechanic": {}}

    for event, entity in ET.iterparse(str(MODERN_XML), events=("end",)):
        if not entity.tag.endswith("Entity"):
            continue
        card_type: int | None = None
        tags: set[str] = set()
        for tag in entity.findall("Tag"):
            name = tag.get("name") or ""
            if name == "CARDTYPE":
                try:
                    card_type = int(tag.get("value"))
                except (TypeError, ValueError):
                    card_type = None
            elif name in MECHANIC_TAGS.values():
                tags.add(name)
        if card_type is not None:
            total += 1
            by_type[CARD_TYPE_MAP.get(card_type, f"type-{card_type}")] = (
                by_type.get(CARD_TYPE_MAP.get(card_type, f"type-{card_type}"), 0) + 1
            )
        for key, tag_name in MECHANIC_TAGS.items():
            if tag_name is not None and tag_name in tags:
                by_tag[key] += 1
        entity.clear()

    return {
        "available": True,
        "source": str(MODERN_XML),
        "totalCards": total,
        "byType": by_type,
        "byMechanic": by_tag,
    }


def load_solo() -> dict:
    if not SOLO_JSON.exists():
        return {"available": False, "static": {}}
    data = json.loads(SOLO_JSON.read_text(encoding="utf-8"))
    static = data.get("static", {})
    return {
        "available": True,
        "source": str(SOLO_JSON),
        "totalCards": static.get("totalCards", 0),
        "byType": static.get("byType", {}),
        "byMechanic": static.get("mechanics", {}),
        "byKeyword": static.get("byKeyword", {}),
    }


def main() -> None:
    modern = parse_modern()
    solo = load_solo()

    mechanic_rows = []
    for key, tag_name in MECHANIC_TAGS.items():
        solo_n = solo.get("byMechanic", {}).get(key)
        modern_n = modern.get("byMechanic", {}).get(key)
        if tag_name is None:
            note = "该效果不在 HS 静态 Tag 内，Modern 侧无法逐卡枚举；计数差不构成规则不一致证据。"
            status = "not-static-tag"
            delta = None
        else:
            note = "静态标签覆盖面对照；两端卡池版本不同，数量差不等于结算差。"
            status = "tag-compared"
            delta = None if (solo_n is None or modern_n is None) else modern_n - solo_n
        mechanic_rows.append({
            "mechanic": key,
            "modernTag": tag_name,
            "soloStone": solo_n,
            "modern": modern_n,
            "deltaModernMinusSolo": delta,
            "status": status,
            "note": note,
        })

    type_rows = []
    for t in sorted(set(solo.get("byType", {})) | set(modern.get("byType", {}))):
        type_rows.append({
            "type": t,
            "soloStone": solo.get("byType", {}).get(t),
            "modern": modern.get("byType", {}).get(t),
        })

    report = {
        "schema": "v78-m5-static-census/1",
        "generatedAt": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "engines": {
            "soloStone": {"totalCards": solo.get("totalCards", 0), "source": solo.get("source")},
            "modern": {"totalCards": modern.get("totalCards", 0), "source": modern.get("source")},
        },
        "byType": type_rows,
        "byMechanic": mechanic_rows,
        "caveats": [
            "SoloStone 机制计数由本地卡定义的关键词/触发/效果推导；Modern 由 CardDefs.xml 静态 Tag 推导。",
            "战吼/光环/buff/复制/发现/可交易无静态 Tag，Modern 侧未枚举，相关行不做差值结论。",
            "两端卡池年代/版本不同，普查只反映静态覆盖面，不替代 M6 逐卡结算对照。",
        ],
    }
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "ok": True,
        "out": str(OUT),
        "soloTotal": solo.get("totalCards", 0),
        "modernTotal": modern.get("totalCards", 0),
        "mechanics": len(mechanic_rows),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
