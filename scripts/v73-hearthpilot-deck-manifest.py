"""
v7.3 HP 桥接：合并牌组清单（deckpool 44 + solo-decks 8），归一化卡牌与职业，去重。

输出（大文件，AGPL/数据隔离在 .tmp）：
  .tmp/hp-v73-out/deck-manifest.json
  { "decks": [ { "id", "hero", "cards": [engineId...], "source" } ],
    "droppedDuplicates": [...], "byClass": {...} }

口径：
  * deck-file.json 的 cards 已是引擎 engineId（大写）。
  * solo-decks.json 的 cards 为 hs_ 前缀原始 id：去前缀后大写映射到 engineId。
  * 去重键：(hero, 排序后卡牌元组)；同牌组不同 id 视为重复。
  * 引擎能否解析卡牌由宿主 Build() 预校验；本脚本只做清单合并与归一化，不访问引擎。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DECKPOOL_FILE = ROOT / ".tmp" / "v73-deckpool" / "deck-file.json"
SOLO_FILE = ROOT / "data" / "decks" / "solo-decks.json"
OUT_FILE = ROOT / ".tmp" / "hp-v73-out" / "deck-manifest.json"

HERO_BY_CLASS = {
    "warrior": "HERO_01",
    "shaman": "HERO_02",
    "rogue": "HERO_03",
    "paladin": "HERO_04",
    "hunter": "HERO_05",
    "druid": "HERO_06",
    "warlock": "HERO_07",
    "mage": "HERO_08",
    "priest": "HERO_09",
    "demonhunter": "HERO_10",
    "deathknight": "HERO_11",
}


def normalize_card(card: str) -> str:
    c = card.strip()
    if c.lower().startswith("hs_"):
        c = c[3:]
    return c.upper()


def load_deckpool() -> list[dict[str, Any]]:
    if not DECKPOOL_FILE.exists():
        return []
    doc = json.loads(DECKPOOL_FILE.read_text(encoding="utf-8"))
    decks: list[dict[str, Any]] = []
    for d in doc.get("decks", []):
        cards = [normalize_card(c) for c in d.get("cards", []) if c]
        if not cards:
            continue
        decks.append({
            "id": d["id"],
            "hero": d["hero"],
            "cards": cards,
            "source": "deckpool",
        })
    return decks


def load_solo() -> list[dict[str, Any]]:
    if not SOLO_FILE.exists():
        return []
    doc = json.loads(SOLO_FILE.read_text(encoding="utf-8"))
    decks: list[dict[str, Any]] = []
    for d in doc.get("decks", []):
        hero = HERO_BY_CLASS.get(str(d.get("heroId", "")).lower())
        if hero is None:
            continue
        cards = [normalize_card(c) for c in d.get("cards", []) if c]
        if not cards:
            continue
        decks.append({
            "id": d["id"],
            "hero": hero,
            "cards": cards,
            "source": "solo",
        })
    return decks


def main() -> int:
    merged: list[dict[str, Any]] = []
    seen: dict[tuple[str, tuple[str, ...]], str] = {}
    dropped: list[dict[str, str]] = []

    for deck in load_deckpool() + load_solo():
        key = (deck["hero"], tuple(sorted(deck["cards"])))
        if key in seen:
            dropped.append({"id": deck["id"], "duplicateOf": seen[key], "source": deck["source"]})
            continue
        seen[key] = deck["id"]
        merged.append(deck)

    by_class: dict[str, int] = {}
    for deck in merged:
        by_class[deck["hero"]] = by_class.get(deck["hero"], 0) + 1

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    manifest = {
        "schema": 1,
        "total": len(merged),
        "byClass": by_class,
        "droppedDuplicates": dropped,
        "decks": merged,
    }
    OUT_FILE.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({
        "out": str(OUT_FILE.relative_to(ROOT)),
        "decks": len(merged),
        "byClass": by_class,
        "droppedDuplicates": len(dropped),
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
