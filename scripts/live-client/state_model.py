"""
state_model.py — L4 状态映射层（Python 侧）

把视觉识别结果组装成与 `src/v5/engine.js#createBattle` 同构的纯 JSON 对局状态。
隐藏信息按 expert.js 协议处理：对手手牌内容 / 牌库内容 / 英雄牌 / 奥秘身份不可见，
只保留公开张数与职业先验。

输出字段口径与 engine.js 中 `state.players[side]` 对齐；缺失字段写 `None`，
由决策层按保守规则处理。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional

from rules import normalize_keywords


@dataclass
class VisionHandCard:
    cardId: str
    cost: Optional[int]
    upgraded: bool = False


@dataclass
class VisionMinion:
    cardId: str
    atk: Optional[int]
    hp: Optional[int]
    kw: List[str] = field(default_factory=list)
    uid: int = 0


@dataclass
class VisionPlayer:
    heroId: str
    hp: Optional[int]
    armor: int = 0
    mana: int = 0
    maxMana: int = 0
    hand: List[VisionHandCard] = field(default_factory=list)
    board: List[VisionMinion] = field(default_factory=list)
    weapon: Optional[Dict] = None
    secrets: List[Dict] = field(default_factory=list)
    deckCount: int = 0
    quest: Optional[Dict] = None
    location: Optional[Dict] = None
    heroPowerUsed: bool = False
    attacksThisTurn: int = 0


@dataclass
class VisionState:
    active: str = "player"
    turn: int = 0
    players: Dict[str, VisionPlayer] = field(default_factory=dict)
    meta: Dict[str, object] = field(default_factory=dict)


def to_engine_state(vs: VisionState) -> Dict:
    """转换为引擎同构纯 JSON 状态（不携带引擎内部随机数/RNG 实例）。"""
    players: Dict[str, Dict] = {}
    uid = 1
    for side in ("player", "enemy"):
        p = vs.players.get(side)
        if not p:
            continue
        hand = [{"cardId": c.cardId, "upgraded": c.upgraded} for c in p.hand]
        board = []
        for m in p.board:
            board.append({
                "uid": m.uid or uid,
                "cardId": m.cardId,
                "atk": m.atk,
                "hp": m.hp,
                "kw": normalize_keywords(m.kw),
            })
            uid += 1
        # 对手牌库不可见内容：占位条目，张数可见即可（expert 隐藏信息协议）
        deck = [{"cardId": "__unknown__"} for _ in range(p.deckCount)]
        players[side] = {
            "side": side,
            "heroId": p.heroId,
            "heroName": p.heroId,
            "hp": p.hp,
            "maxHp": p.hp,
            "armor": p.armor,
            "mana": p.mana,
            "maxMana": p.maxMana,
            "maxManaCap": 10,
            "deck": deck,
            "hand": hand,
            "board": board,
            "weapon": p.weapon,
            "secrets": p.secrets,
            "quest": p.quest,
            "location": p.location,
            "heroPowerUsed": p.heroPowerUsed,
            "heroPower": {"cost": 2, "used": p.heroPowerUsed},
            "attacksThisTurn": p.attacksThisTurn,
            "heroAtk": 0,
            "overload": 0,
            "locked": 0,
            "cardsPlayedThisTurn": 0,
            "extraMana": 0,
            "powerCharges": 1,
            "cardsPlayed": [],
            "graveyard": [],
        }
    return {
        "v": 6,
        "seed": 20261219,
        "rng": 20261219,
        "turn": vs.turn,
        "active": vs.active,
        "winner": None,
        "uid": uid,
        "events": [],
        "players": players,
        "meta": vs.meta,
    }
