#!/usr/bin/env python3
"""M6 · Fireplace(TavernLab-HSsim) 侧快照：静态蓝图 + 最小对局结算。

输入 training/v78-open/m6-solo-snapshot.json（SoloStone 侧选卡结果）。
输出 training/v78-open/m6-fireplace-snapshot.json：
  每张卡：available、蓝图(name/type/cost/atk/health/flags/text)、
  dynamic{exercised, reason, boardAfter, heroHp, opponentHp, secrets, weapon, handAfter}

口径：
  * DB 未收录的卡标 available=false，不伪造蓝图/结算。
  * 动态对局：随机开局，把目标牌置入我方手牌；在我方回合选择该牌的首个合法
    动作并执行；无法合法打出的标 exercised=false 并给原因。
  * 只读 cards.db 与 controller 观测面，不读取对手隐藏手牌内容。
"""
from __future__ import annotations

import json
import pathlib
import sys
import traceback
from typing import Any

ROOT = pathlib.Path(r"D:\DSH\Future\kamidai")
REPO = ROOT / ".tmp" / "opensource-v77" / "TavernLab-HSsim"
sys.path.insert(0, str(REPO))

from hearthstone.enums import Zone  # noqa: E402
from fireplace import cards  # noqa: E402
from fireplace.controller import GameSession  # noqa: E402
from fireplace.match_factory import build_random_game  # noqa: E402
from fireplace.exceptions import GameOver  # noqa: E402

SOLO = ROOT / "training" / "v78-open" / "m6-solo-snapshot.json"
OUT = ROOT / "training" / "v78-open" / "m6-fireplace-snapshot.json"

FLAG_ATTRS = [
    "taunt", "charge", "rush", "windfury", "divine_shield", "lifesteal",
    "poisonous", "stealth", "has_deathrattle", "secret", "reborn", "freeze",
]


def blueprint(card) -> dict[str, Any]:
    text = getattr(card, "text", None)
    if text is None:
        data = getattr(card, "data", None)
        text = getattr(data, "text", None) if data else None
    return {
        "name": getattr(card, "name", None),
        "type": str(getattr(card, "type", None)),
        "cost": getattr(card, "cost", None),
        "atk": getattr(card, "atk", None),
        "health": getattr(card, "health", None),
        "flags": {a: bool(getattr(card, a, False)) for a in FLAG_ATTRS},
        "text": text,
    }


def board_after(obs: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for c in obs.get("self", {}).get("board", []) or []:
        out.append({
            "id": c.get("card_id"),
            "atk": int(c.get("atk") or 0),
            "hp": int(c.get("health") or 0),
            "kw": [k for k in ("taunt", "charge", "rush", "windfury", "divine_shield",
                               "lifesteal", "poisonous", "stealth", "reborn") if c.get(k)],
        })
    return out


def run_dynamic(hs_id: str, seed: int) -> dict[str, Any]:
    game, p0, p1 = build_random_game(seed=seed, start=False)
    session = GameSession(game, {})
    try:
        session.start()
        # 清空双方换牌选择（全留），解除 controller.choice 对可打出性的阻塞。
        for p in (p0, p1):
            if p.choice is not None:
                try:
                    p.choice.choose()
                except Exception:
                    p.choice = None
        card = p0.card(hs_id, zone=Zone.HAND)
        p0.hand.append(card)
        target_eid = card.entity_id
        # 拉满法力，排除费用门槛对最小结算场景的干扰（与 SoloStone 侧 mana=10 对齐）。
        p0._max_mana = 10
        p0.used_mana = 0
        p0.overload_locked = 0
        p0.temp_mana = 0

        observation = session.observation(p0)
        legal = session.legal_actions(p0)
        target_act = next((a for a in legal if getattr(a, "source_entity_id", None) == target_eid), None)
        if target_act is None:
            return {"exercised": False, "reason": "no-legal-action-for-target"}
        session.execute(p0, target_act)
        observation = session.observation(p0)
        self = observation.get("self", {})
        foe = observation.get("opponent", {})
        return {
            "exercised": True,
            "reason": None,
            "boardAfter": board_after(observation),
            "heroHp": int((self.get("hero") or {}).get("health") or 0),
            "opponentHp": int((foe.get("hero") or {}).get("health") or 0),
            "secrets": [s.get("card_id") for s in self.get("secrets", []) or []],
            "weapon": (self.get("weapon") or {}).get("card_id"),
            "handAfter": [h.get("card_id") for h in self.get("hand", []) or []],
        }
    except GameOver:
        return {"exercised": False, "reason": "game-over-before-play"}
    except Exception as exc:  # noqa: BLE001
        return {"exercised": False, "reason": f"{type(exc).__name__}: {exc}"}
    finally:
        try:
            session.close()
        except Exception:
            pass


def main() -> None:
    cards.db.initialize()
    solo = json.loads(SOLO.read_text(encoding="utf-8"))
    reports: list[dict[str, Any]] = []
    available = exercised = 0

    for i, entry in enumerate(solo["cards"]):
        if not entry.get("found"):
            reports.append({"id": entry["id"], "available": False, "reason": "solo-def-missing"})
            continue
        hs_id = entry.get("hsId")
        card = cards.db.get(hs_id) if hs_id else None
        if card is None:
            reports.append({"id": entry["id"], "hsId": hs_id, "available": False,
                            "reason": "missing-in-fireplace-db"})
            continue
        available += 1
        dyn = run_dynamic(hs_id, seed=771601 + i)
        if dyn["exercised"]:
            exercised += 1
        reports.append({
            "id": entry["id"],
            "hsId": hs_id,
            "available": True,
            "blueprint": blueprint(card),
            "dynamic": dyn,
        })

    summary = {
        "schema": "v78-m6-fireplace-snapshot/1",
        "generatedAt": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "engine": "TavernLab-HSsim fireplace",
        "totalCards": len(reports),
        "available": available,
        "dynamicExercised": exercised,
        "cards": reports,
    }
    OUT.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "out": str(OUT), "cards": len(reports),
                      "available": available, "exercised": exercised}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(1)
