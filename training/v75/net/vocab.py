"""KAMIDAI v7.5 · 卡牌/属性词表与公开信息常量。

本模块只做「离线可复算」的词表构建：从本地卡牌 JSON 读取 name/text/type/race/
rarity/cost/cardClass，哈希成固定槽位的文本袋（bag-of-hashes），不依赖任何 src/ 运行时。
词表快照写入 training/v75/net/vocab.json 与 cards.npz，供模型前向查表。
"""
from __future__ import annotations

import json
import re
import zlib
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
CARDS_JSON = ROOT / "data" / "hearthstone" / "cards.all.zhCN.json"

# 场面随从旗帜（与 obs.board 字段一一对应；顺序写入张量，禁止改动）
FLAG_KEYS: List[str] = [
    "frozen", "taunt", "charge", "rush",
    "divineShield", "lifesteal", "windfury", "stealth",
]

ACTION_TYPES: List[str] = [
    "END_TURN", "HERO_POWER", "MINION_ATTACK", "HERO_ATTACK",
    "PLAY_CARD", "CHOOSE", "TRADE_CARD", "ACTIVATE_OLD_GOD", "OTHER",
]
ACTION_TYPE_IDX = {t: i for i, t in enumerate(ACTION_TYPES)}

# 伪实体索引（0=PAD, 1=OOV, 2=HERO, 3=COIN/OTHER）
PAD_ID, OOV_ID, HERO_ID, COIN_ID = 0, 1, 2, 3
SPECIAL_IDS = {"HERO": HERO_ID, "COIN": COIN_ID, "": OOV_ID}

TYPES = ["MINION", "SPELL", "WEAPON", "HERO", "LOCATION", "HERO_POWER", "OTHER"]
RARITIES = ["FREE", "COMMON", "RARE", "EPIC", "LEGENDARY", "OTHER"]
CLASSES = [
    "NEUTRAL", "MAGE", "PALADIN", "PRIEST", "ROGUE", "WARRIOR", "DRUID",
    "HUNTER", "SHAMAN", "WARLOCK", "DEMONHUNTER", "DEATHKNIGHT", "OTHER",
]
RACES = [
    "NEUTRAL", "BEAST", "DEMON", "DRAGON", "ELEMENTAL", "MECHANICAL", "MURLOC",
    "NAGA", "OGRE", "PIRATE", "TOTEM", "TREANT", "UNDEAD", "ORC", "HUMAN",
    "DWARF", "GNOME", "GOBLIN", "ELF", "TAUREN", "TROLL", "WORGEN", "VULPERA",
    "GNOLL", "FURBOLG", "CENTAUR", "GOBLIN", "QUILBOAR", "PANDREN", "OLDGOD",
    "CELESTIAL", "ABERRATION", "DRAENEI", "BLOODELF", "NIGHTELF", "GROWN",
    "GOLEM", "LOCK", "EGG", "PET", "OTHER",
]
RACE_IDX = {r: i for i, r in enumerate(RACES)}
CLASS_IDX = {c: i for i, c in enumerate(CLASSES)}
TYPE_IDX = {t: i for i, t in enumerate(TYPES)}
RARITY_IDX = {r: i for i, r in enumerate(RARITIES)}

TEXT_SLOTS = 256  # 文本/关键词哈希袋槽位数


def _tokens(text: str) -> List[str]:
    """中英混合分词：英文小写单词 + 汉字单字；标点/数字丢弃。"""
    if not text:
        return []
    out: List[str] = []
    for w in re.findall(r"[A-Za-z]+", text.lower()):
        out.append(w)
    for ch in re.findall(r"[一-鿿]", text):
        out.append(ch)
    return out


def _slot(token: str) -> int:
    return zlib.crc32(token.encode("utf-8")) % TEXT_SLOTS


def _race(card: dict) -> str:
    r = card.get("race") or card.get("races")
    if isinstance(r, list):
        r = r[0] if r else None
    return r or "NEUTRAL"


def build_vocab(observed_ids: List[str], dump_dir: Path) -> Dict:
    """构建词表：保留 observed_ids + 全量可收集牌；写出 vocab.json / cards.npz。"""
    raw = json.loads(CARDS_JSON.read_text(encoding="utf-8"))
    by_id: Dict[str, dict] = {c["id"]: c for c in raw if c.get("id")}

    keep: List[str] = []
    keep_set = set()
    for cid in observed_ids:
        if cid and cid not in keep_set:
            keep.append(cid)
            keep_set.add(cid)
    for c in raw:
        if c.get("collectible") and c["id"] not in keep_set:
            keep.append(c["id"])
            keep_set.add(c["id"])

    id_to_idx: Dict[str, int] = {}
    for i, cid in enumerate(keep):
        id_to_idx[cid] = len(SPECIAL_IDS) + i

    V = len(SPECIAL_IDS) + len(keep)
    type_idx = np.zeros(V, dtype=np.int64)
    race_idx = np.zeros(V, dtype=np.int64)
    rarity_idx = np.zeros(V, dtype=np.int64)
    cost_idx = np.zeros(V, dtype=np.int64)
    class_idx = np.zeros(V, dtype=np.int64)
    bag = np.zeros((V, TEXT_SLOTS), dtype=np.float32)
    names: List[str] = ["PAD", "OOV", "HERO", "COIN"]

    for i, cid in enumerate(keep):
        vi = id_to_idx[cid]
        c = by_id.get(cid, {})
        names.append(c.get("name", cid))
        type_idx[vi] = TYPE_IDX.get(c.get("type"), TYPE_IDX["OTHER"])
        race_idx[vi] = RACE_IDX.get(_race(c), RACE_IDX["OTHER"])
        rarity_idx[vi] = RARITY_IDX.get(c.get("rarity"), RARITY_IDX["OTHER"])
        cost = c.get("cost")
        cost_idx[vi] = int(np.clip(cost if isinstance(cost, (int, float)) else 0, 0, 10))
        class_idx[vi] = CLASS_IDX.get(c.get("cardClass"), CLASS_IDX["OTHER"])
        for tok in _tokens((c.get("name") or "") + " " + (c.get("text") or "")):
            bag[vi, _slot(tok)] = 1.0

    dump_dir.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        dump_dir / "cards.npz",
        type_idx=type_idx, race_idx=race_idx, rarity_idx=rarity_idx,
        cost_idx=cost_idx, class_idx=class_idx, bag=bag,
    )
    vocab = {
        "pad": PAD_ID, "oov": OOV_ID, "hero": HERO_ID, "coin": COIN_ID,
        "idToIdx": id_to_idx, "names": names, "V": V,
        "textSlots": TEXT_SLOTS,
        "actionTypes": ACTION_TYPES, "flags": FLAG_KEYS,
        "types": TYPES, "rarities": RARITIES, "classes": CLASSES, "races": RACES,
        "cardJson": str(CARDS_JSON.relative_to(ROOT)),
    }
    (dump_dir / "vocab.json").write_text(
        json.dumps(vocab, ensure_ascii=False), encoding="utf-8"
    )
    return vocab


def lookup(cid: str | None, id_to_idx: Dict[str, int]) -> int:
    if cid is None or cid == "":
        return PAD_ID
    if cid.startswith("HERO_"):
        return HERO_ID
    if cid == "coin":
        return COIN_ID
    return id_to_idx.get(cid, OOV_ID)
