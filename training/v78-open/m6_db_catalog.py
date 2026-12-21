#!/usr/bin/env python3
"""M6 · Fireplace 卡库目录转储（供 SoloStone 侧取交集选代表卡）。

输出 training/v78-open/m6-db-catalog.json：
  {hsId: {name, type, cost, atk, health, flags:{...}, text}}
只读 cards.db，不启动对局。
"""
from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(r"D:\DSH\Future\kamidai")
REPO = ROOT / ".tmp" / "opensource-v77" / "TavernLab-HSsim"
sys.path.insert(0, str(REPO))

from fireplace import cards  # noqa: E402

FLAG_ATTRS = [
    "taunt", "charge", "rush", "windfury", "divine_shield", "lifesteal",
    "poisonous", "stealth", "has_deathrattle", "secret", "reborn", "freeze",
]

TYPE_NAMES = {3: "HERO", 4: "MINION", 5: "SPELL", 6: "ENCHANTMENT", 7: "WEAPON",
              10: "TOKEN", 11: "LOCATION"}


def main() -> None:
    cards.db.initialize()
    catalog: dict[str, dict] = {}
    for cid, card in cards.db.items():
        try:
            flags = {a: bool(getattr(card, a, False)) for a in FLAG_ATTRS}
            text = getattr(card, "text", None)
            if text is None:
                data = getattr(card, "data", None)
                text = getattr(data, "text", None) if data else None
            catalog[cid] = {
                "name": getattr(card, "name", None),
                "type": TYPE_NAMES.get(int(getattr(card, "type", 0)), f"type-{getattr(card, 'type', None)}"),
                "cost": getattr(card, "cost", None),
                "atk": getattr(card, "atk", None),
                "health": getattr(card, "health", None),
                "flags": flags,
                "text": text,
            }
        except Exception:
            continue
    out = ROOT / "training" / "v78-open" / "m6-db-catalog.json"
    out.write_text(json.dumps(catalog, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"ok": True, "out": str(out), "cards": len(catalog)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
