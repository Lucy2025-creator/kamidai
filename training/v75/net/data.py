"""KAMIDAI v7.5 · 数据集：观测→张量化、固定划分、旧 20 维基线特征。

数据来源（公开观测 + 己方手牌；truth 仅用于离线监督标签，不进入模型输入）：
  · training/v74/reanalysis/dataset-v74.jsonl（复用）
  · .tmp/hssim-v74/HsSim.exe hidden 新跑对局（obs/games JSONL，build_data.py 合并）

泄漏原则：模型输入只包含 obs.self（含己方手牌）与 obs.opponent 的公开场面信息；
对手手牌内容不可见，仅张数；对局真值（胜负、对手完整牌表）只作为监督标签。
"""
from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch

from . import vocab as V

ROOT = Path(__file__).resolve().parents[3]
DATA_DIR = ROOT / "training" / "v75" / "data"

MAX_BOARD = 14
MAX_HAND = 12
MAX_PLAYED = 24
MAX_ACT = 64

SEED = 20261220


# --------------------------------------------------------------------------- #
# 原始行 → 紧凑示例（保留原始 cid 字符串，词表映射在 Dataset 内完成）
# --------------------------------------------------------------------------- #
def _flags(b: dict) -> List[int]:
    return [int(bool(b.get(k, False))) for k in V.FLAG_KEYS]


def _entity(cid: str | None, atk: float, hp: float, flags: List[int]) -> List:
    return [cid if cid else "", float(atk or 0), float(hp or 0), *flags]


def _weapon(side: dict) -> Tuple[float, float]:
    w = side.get("weapon") or {}
    return float(w.get("atk", 0) or 0), float(w.get("durability", 0) or 0)


def row_to_example(row: dict) -> dict | None:
    obs = row.get("obs")
    if not obs or "self" not in obs:
        return None
    me, foe = obs["self"], obs["opponent"]
    actions = []
    for a in row.get("legalActions", []):
        actions.append([
            V.ACTION_TYPE_IDX.get(a.get("type"), V.ACTION_TYPE_IDX["OTHER"]),
            a.get("sourceId") or a.get("targetId") if a.get("sourceId") else None,
            a.get("targetId"),
        ])
    act_idx = int(row.get("actionIndex", 0))
    if not actions or act_idx >= len(actions):
        return None
    # 截断合法动作到 MAX_ACT；保证被选动作留在列表内
    if len(actions) > MAX_ACT:
        chosen = actions[act_idx]
        keep = [a for i, a in enumerate(actions) if i != act_idx][: MAX_ACT - 1]
        actions = [chosen, *keep]
        act_idx = 0

    winner_side = row.get("winnerSide")
    actor_side = row.get("playerSide", "player")
    value = 1.0 if winner_side == actor_side else 0.0
    # 演员视角的对手卡组（辅助后验头的监督目标）
    foe_deck = row["oppClass"] if actor_side == "player" else row["ourClass"]

    def board(side: dict) -> List[List]:
        return [_entity(b.get("id"), b.get("atk"), b.get("hp"), _flags(b))
                for b in side.get("board", [])]

    def hand(side: dict) -> List[List]:
        return [[h.get("id", ""), float(h.get("cost", 0) or 0),
                 V.TYPE_IDX.get(h.get("type"), V.TYPE_IDX["OTHER"]),
                 float(h.get("atk", 0) or 0), float(h.get("health", 0) or 0)]
                for h in side.get("hand", [])]

    w_a, w_d = _weapon(me)
    fw_a, fw_d = _weapon(foe)
    bag: List[str] = []
    for b in me.get("board", []):
        bag.append(b["id"])
    for h in me.get("hand", []):
        bag.append(h["id"])
    bag.extend(me.get("played", []))
    for b in foe.get("board", []):
        bag.append(b["id"])

    return {
        "gid": row.get("gameId", ""),
        "side": 0 if actor_side == "player" else 1,
        "turn": int(row.get("turn", 0)),
        "self": {
            "hp": float(me.get("hp", 30)), "armor": float(me.get("armor", 0)),
            "mana": float(me.get("mana", 0)), "baseMana": float(me.get("baseMana", 0)),
            "fatigue": float(me.get("fatigue", 0)), "handCount": float(me.get("handCount", 0)),
            "deckCount": float(me.get("deckCount", 0)), "secretCount": float(me.get("secretCount", 0)),
            "wAtk": w_a, "wDur": w_d,
            "board": board(me), "hand": hand(me), "played": list(me.get("played", [])),
        },
        "foe": {
            "hp": float(foe.get("hp", 30)), "armor": float(foe.get("armor", 0)),
            "mana": float(foe.get("mana", 0)), "baseMana": float(foe.get("baseMana", 0)),
            "handCount": float(foe.get("handCount", 0)), "deckCount": float(foe.get("deckCount", 0)),
            "secretCount": float(foe.get("secretCount", 0)),
            "wAtk": fw_a, "wDur": fw_d, "board": board(foe),
        },
        "actions": actions, "actIdx": act_idx, "value": value,
        "foeDeck": foe_deck or "unknown", "bag": bag,
    }


# --------------------------------------------------------------------------- #
# 旧 20 维手工特征（复刻 src/v5/expert.js stateFeatures 语义；卡牌评分缺表时用中性先验 3.2）
# --------------------------------------------------------------------------- #
def baseline_features(ex: dict) -> np.ndarray:
    me, foe = ex["self"], ex["foe"]

    def board_val(b):
        return sum(a * 2 + h * 1.7 + (fl[1] * 0.8) + (fl[4] * 1.2) for _, a, h, *fl in b)

    def board_atk(b):
        return sum(a for _, a, *_ in b)

    mb, fb = board_val(me["board"]), board_val(foe["board"])
    matk, fatk = board_atk(me["board"]), board_atk(foe["board"])
    mh = max(0, me["hp"]) + me["armor"]
    fh = max(0, foe["hp"]) + foe["armor"]
    hq = len(me["hand"]) * 3.2 - foe["handCount"] * 3.2
    wv = me["wAtk"] * me["wDur"] - foe["wAtk"] * foe["wDur"]
    deck_score = min(1, me["deckCount"] / 20) - min(1, foe["deckCount"] / 20)
    extras = (me["secretCount"] - foe["secretCount"]) * 1.0
    low_hp = (me["hp"] <= 12 and -(12 - me["hp"]) * 0.12) - (foe["hp"] <= 12 and -(12 - foe["hp"]) * 0.12)
    active_edge = 0.35
    mana_edge = me["mana"] * 0.11
    def kw(b):
        q = 0.0
        for ent_ in b:
            fl = ent_[3:11]
            q += fl[1] * 0.7 + fl[4] * 1.1 + fl[5] * 0.9 + fl[6] * 1.2 + fl[7] * 0.5
        return q
    kw_edge = kw(me["board"]) - kw(foe["board"])
    playable = sum(1 for h in me["hand"] if h[1] <= me["mana"])
    foe_playable = min(int(foe["handCount"]), 1 + int(foe["mana"] // 3))
    reach = matk
    lethal = 3 if reach >= fh else np.clip((reach - fh) / 12, -2.5, 0)
    threat = np.clip((mh - fatk) / 10, -3, 3)
    width = np.clip((len(me["board"]) - len(foe["board"])) / 5, -1, 1)

    def c(x, lo, hi):
        return float(np.clip(x, lo, hi))

    return np.array([
        c((mb - fb) / 12, -3, 3), c((mh - fh) / 15, -3, 3),
        c((len(me["hand"]) - foe["handCount"]) / 5, -2, 2), c(hq / 15, -3, 3),
        c(mana_edge, -1.5, 1.5), c(wv / 8, -2, 2), c(deck_score, -1, 1),
        c(extras / 6, -2, 2), c((matk - fatk) / 12, -2, 2), c(low_hp, -2, 2),
        c(active_edge, -1, 1), 0.0, 0.0, 0.0, c(kw_edge / 8, -2, 2),
        c((playable - foe_playable) / 3, -1.5, 1.5), c(lethal, -2.5, 3),
        0.0, c(threat, -3, 3), c(width, -1, 1),
    ], dtype=np.float32)


# --------------------------------------------------------------------------- #
# Dataset
# --------------------------------------------------------------------------- #
class V75Dataset(torch.utils.data.Dataset):
    def __init__(self, examples: List[dict], vocab: Dict, decks: List[str]):
        self.ex = examples
        self.vocab = vocab
        self.id_to_idx = vocab["idToIdx"]
        self.deck_to_idx = {d: i for i, d in enumerate(decks)}
        self.V = vocab["V"]

    def __len__(self):
        return len(self.ex)

    def _cid(self, cid):
        return V.lookup(cid, self.id_to_idx)

    def __getitem__(self, i: int) -> Dict:
        ex = self.ex[i]
        me, foe = ex["self"], ex["foe"]

        def ent(b):
            return [[self._cid(x[0]), x[1], x[2], *x[3:]] for x in b]

        hand = [[self._cid(h[0]), h[1], h[2], h[3], h[4]] for h in me["hand"]]
        played = [self._cid(c) for c in me["played"]]
        actions = [[a[0], self._cid(a[1]), self._cid(a[2])] for a in ex["actions"]]
        bag = np.zeros(self.V, dtype=np.float32)
        for c in ex["bag"]:
            bag[self._cid(c)] = 1.0

        hero = np.array([
            me["hp"] / 30, me["armor"] / 15, me["mana"] / 10, me["baseMana"] / 10,
            me["fatigue"] / 10, me["handCount"] / 10, me["deckCount"] / 30,
            me["secretCount"] / 5, foe["hp"] / 30, foe["armor"] / 15,
            foe["handCount"] / 10, foe["deckCount"] / 30, foe["secretCount"] / 5,
            me["wAtk"] / 5, me["wDur"] / 5, foe["wAtk"] / 5, foe["wDur"] / 5,
            ex["turn"] / 30, ex["side"],
        ], dtype=np.float32)

        return {
            "selfBoard": ent(me["board"]), "foeBoard": ent(foe["board"]),
            "hand": hand, "played": played, "actions": actions,
            "hero": hero, "actIdx": ex["actIdx"], "value": ex["value"],
            "foeDeck": self.deck_to_idx.get(ex["foeDeck"], 0),
            "bag": bag, "base20": baseline_features(ex), "gid": ex["gid"],
        }


def _pad_seq(seq: List[list], cap: int, width: int, pad=0.0):
    out = np.full((cap, width), pad, dtype=np.float32)
    for i, row in enumerate(seq[:cap]):
        out[i, : len(row)] = row
    mask = np.zeros(cap, dtype=np.float32)
    mask[: min(len(seq), cap)] = 1.0
    return out, mask


def collate(batch: List[Dict]) -> Dict:
    B = len(batch)
    def stack(key):
        return [b[key] for b in batch]

    out: Dict = {"B": B}
    # 集合类张量
    for set_key, cap in (("selfBoard", MAX_BOARD), ("foeBoard", MAX_BOARD),
                         ("hand", MAX_HAND)):
        arrs, masks = [], []
        for b in batch:
            w = 11 if set_key != "hand" else 5
            a, m = _pad_seq(b[set_key], cap, w)
            arrs.append(a); masks.append(m)
        out[set_key] = torch.from_numpy(np.stack(arrs))
        out[set_key + "Mask"] = torch.from_numpy(np.stack(masks))

    played = np.full((B, MAX_PLAYED), 0, dtype=np.int64)
    pmask = np.zeros((B, MAX_PLAYED), dtype=np.float32)
    for i, b in enumerate(batch):
        p = b["played"][:MAX_PLAYED]
        played[i, :len(p)] = p
        pmask[i, :len(p)] = 1.0
    out["played"], out["playedMask"] = torch.from_numpy(played), torch.from_numpy(pmask)

    # 动作（变长，batch 内统一到最大合法动作数，上限 MAX_ACT）
    act_cap = min(MAX_ACT, max(len(b["actions"]) for b in batch))
    acts = np.zeros((B, act_cap, 3), dtype=np.int64)
    amask = np.zeros((B, act_cap), dtype=np.float32)
    for i, b in enumerate(batch):
        for j, a in enumerate(b["actions"][:act_cap]):
            acts[i, j] = a
        amask[i, : min(len(b["actions"]), act_cap)] = 1.0
    out["actions"] = torch.from_numpy(acts)
    out["actMask"] = torch.from_numpy(amask)
    out["actIdx"] = torch.tensor([b["actIdx"] for b in batch], dtype=torch.int64)

    out["hero"] = torch.from_numpy(np.stack([b["hero"] for b in batch]))
    out["value"] = torch.tensor([b["value"] for b in batch], dtype=torch.float32)
    out["foeDeck"] = torch.tensor([b["foeDeck"] for b in batch], dtype=torch.int64)
    out["bag"] = torch.from_numpy(np.stack([b["bag"] for b in batch]))
    out["base20"] = torch.from_numpy(np.stack([b["base20"] for b in batch]))
    out["gid"] = [b["gid"] for b in batch]
    return out


def split_by_game(examples: List[dict], val_ratio: float = 0.2
                  ) -> Tuple[List[dict], List[dict]]:
    """按对局 gameId 固定划分，避免同一局的决策同时进 train/val（防泄漏）。"""
    games = sorted({e["gid"] for e in examples})
    rng = random.Random(SEED)
    rng.shuffle(games)
    n_val = max(1, int(round(len(games) * val_ratio)))
    val_games = set(games[:n_val])
    train = [e for e in examples if e["gid"] not in val_games]
    val = [e for e in examples if e["gid"] in val_games]
    return train, val
