"""KAMIDAI v7.7 · HP 主陪练轨迹训练管线：公共路径与归一化。

合规边界（与 v77/encoding.py 一致）：
  * 只编码 SoloStone 公开观测：己方手牌 + 双方公开场面 + 公开已打出历史；
  * 对手手牌内容 / 牌库身份 / 奥秘 cardId 一律不进入输入；
  * HP 分数 / 价值仅作离线研究软标签，AGPL 第三方源码与权重留在 .tmp/third_party，
    不并入发布代码或权重。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parents[3]
HP_TRAIN_DIR = Path(__file__).resolve().parent
HP_OUT_DIR = ROOT / ".tmp" / "hp-v77-out"
TRAJ_DIR = HP_OUT_DIR / "trajectories"
DATA_DIR = HP_TRAIN_DIR / "data"
CKPT_DIR = HP_TRAIN_DIR / "checkpoints"
RESULTS_DIR = HP_TRAIN_DIR / "results"
WEAK_DECKS_PATH = HP_TRAIN_DIR / "weak-decks.json"
HP_CHECKPOINT = ROOT / ".tmp" / "hp-checkpoints" / "hearthpilot-r12-eotv3-18k.pt"
HP_BRIDGE_SCRIPT = ROOT / "scripts" / "v73-hearthpilot-bridge.py"
# 内置 torch 2.10 推理的隔离 venv（.tmp/gitignored）；系统 python 3.13 无 torch。
PYTHON_BIN = ROOT / ".tmp" / "torch-cuda-venv" / "Scripts" / "python.exe"
HOST_EXE = ROOT / ".tmp" / "hp-v77-host" / "bin" / "Release" / "net10.0" / "HpBridgeHostV77.exe"

# 弱项牌组（v74 B+ 口径 57×400 局胜率低于阈值），ID 与 summary-57x200.json 对齐。
WEAK_DECK_IDS = [
    "ladder_wild_quest-druid",   # 40.75%
    "ladder_wild_quest-warlock",  # 44.00%
    "ext_npc_npc-warrior-egg",    # 50.25%
    "hist_053",                   # 54.00%
    "solo_7",                     # 54.75%
    "starter_demonhunter",       # 54.50%
]

# 对手侧禁止出现的键（公开观测不得枚举手牌/牌库身份；奥秘只给数量）。
FORBIDDEN_OPP_KEYS = ["Hand", "hand", "Deck", "deck", "Secrets", "secrets"]
# 第三方 HP 自对局内部字段（含隐藏信息），轨迹记录里不得夹带。
FORBIDDEN_INTERNAL_KEYS = [
    "OppHandIds", "OppDeckCounts", "opponentHand", "opponentDeck",
    "opponentDeckRemaining", "opponentPlayed", "truth",
]


def load_weak_decks() -> List[Dict[str, Any]]:
    doc = json.loads(WEAK_DECKS_PATH.read_text(encoding="utf-8"))
    decks = doc.get("decks", [])
    by_id = {d["id"]: d for d in decks}
    # 按 WEAK_DECK_IDS 顺序返回，缺失项留空以便审计报错。
    return [by_id[i] for i in WEAK_DECK_IDS if i in by_id]


def _minion_flags(m: Dict[str, Any]) -> Dict[str, Any]:
    """BenchObsMinion -> v77 encoder 旗帜子集。"""
    return {
        "frozen": bool(m.get("Frozen", m.get("frozen", False))),
        "taunt": bool(m.get("Taunt", m.get("taunt", False))),
        "charge": bool(m.get("Charge", m.get("charge", False))),
        "rush": bool(m.get("Rush", m.get("rush", False))),
        "divineShield": bool(m.get("DivineShield", m.get("divineShield", False))),
        "lifesteal": bool(m.get("Lifesteal", m.get("lifesteal", False))),
        "windfury": bool(m.get("Windfury", m.get("windfury", False))),
        "stealth": bool(m.get("Stealth", m.get("stealth", False))),
    }


def _board_arr(board: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for m in board or []:
        out.append({
            "id": m.get("Id", m.get("id", "")),
            "atk": m.get("Atk", m.get("atk", 0)),
            "hp": m.get("Hp", m.get("hp", 0)),
            **_minion_flags(m),
        })
    return out


def _hand_arr(hand: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for c in hand or []:
        out.append({
            "id": c.get("CardId", c.get("cardId", c.get("id", ""))),
            "cost": c.get("Cost", c.get("cost", 0)),
            "type": c.get("Type", c.get("type", "OTHER")),
            "atk": c.get("Atk", c.get("atk", 0)),
            "health": c.get("Health", c.get("health", 0)),
        })
    return out


def _g(side: Dict[str, Any], *keys: str, default: Any = None) -> Any:
    for k in keys:
        if k in side and side[k] is not None:
            return side[k]
    return default


def normalize_obs(raw: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """把宿主 BenchObservation（CamelCase）归一化为 v77 encoder 小写 schema。

    对手侧只保留公开场面 / 已打出 / 张数 / 英雄血量护甲法力；刻意不拷贝 Hand/Deck。
    """
    self_raw = raw.get("Self", raw.get("self", {})) or {}
    opp_raw = raw.get("Opponent", raw.get("opponent", {})) or {}

    self_side: Dict[str, Any] = {
        "heroClass": _g(self_raw, "HeroId", "heroId", "heroClass", default=""),
        "hp": _g(self_raw, "Hp", "hp", default=30),
        "armor": _g(self_raw, "Armor", "armor", default=0),
        "mana": _g(self_raw, "Mana", "mana", default=0),
        "baseMana": _g(self_raw, "BaseMana", "baseMana", default=0),
        "fatigue": _g(self_raw, "Fatigue", "fatigue", default=0),
        "handCount": _g(self_raw, "HandCount", "handCount", default=0),
        "deckCount": _g(self_raw, "DeckCount", "deckCount", default=0),
        "secretCount": _g(self_raw, "SecretCount", "secretCount", default=0),
        "secretsFired": 0,
        "board": _board_arr(_g(self_raw, "Board", "board", default=[]) or []),
        "hand": _hand_arr(_g(self_raw, "Hand", "hand", default=[]) or []),
        "played": list(_g(self_raw, "Played", "played", default=[]) or []),
        "deck": list(_g(self_raw, "Deck", "deck", default=[]) or []),
    }
    opp_side: Dict[str, Any] = {
        "heroClass": _g(opp_raw, "HeroId", "heroId", "heroClass", default=""),
        "hp": _g(opp_raw, "Hp", "hp", default=30),
        "armor": _g(opp_raw, "Armor", "armor", default=0),
        "mana": _g(opp_raw, "Mana", "mana", default=0),
        "handCount": _g(opp_raw, "HandCount", "handCount", default=0),
        "deckCount": _g(opp_raw, "DeckCount", "deckCount", default=0),
        "secretCount": _g(opp_raw, "SecretCount", "secretCount", default=0),
        "board": _board_arr(_g(opp_raw, "Board", "board", default=[]) or []),
        "played": list(_g(opp_raw, "Played", "played", default=[]) or []),
        # 对手手牌/牌库身份：刻意留空，不读取。
        "hand": [],
        "deck": [],
    }
    return {"self": self_side, "opponent": opp_side}


def normalize_legal(actions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for a in actions or []:
        out.append({
            "type": a.get("type", "OTHER"),
            "sourceId": a.get("sourceId") or "",
            "sourceName": a.get("sourceName") or "",
            "targetId": a.get("targetId") or "",
            "targetName": a.get("targetName") or "",
            "chooseOne": a.get("chooseOne"),
        })
    return out


def actor_won(record: Dict[str, Any]) -> Optional[bool]:
    """HP 侧视角胜负：winner 1/2/0；hpSide 标明 HP 是哪一方。"""
    winner = record.get("winner")
    if winner in (0, None):
        return None
    hp_side = record.get("hpSide")
    if hp_side == "player":
        return winner == 1
    if hp_side == "opponent":
        return winner == 2
    # 无 hpSide 时按 playerId 推断（seat1 HP=B=playerId2，seat2 HP=A=playerId1）。
    seat = record.get("seat")
    pid = record.get("playerId")
    if seat == 1:
        return winner == 2
    if seat == 2:
        return winner == 1
    return None


def list_trajectory_files() -> List[Path]:
    if not TRAJ_DIR.exists():
        return []
    return sorted(p for p in TRAJ_DIR.glob("*.jsonl") if not p.name.endswith(".truth.jsonl"))
