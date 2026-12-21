"""KAMIDAI v7.7 · 数据加载与批次张量化。

分片 npz 由 build_data_v2.py 产出；这里只做 numpy→tensor 搬运与批次组装，
不重新引入任何对手隐藏信息。
"""
from __future__ import annotations

import zlib
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch
import torch.nn.functional as F

from training.v77.encoding import BAG_CAP, G

SHARD_KEYS = [
    "global", "self_class", "foe_class",
    "sb_cid", "sb_feat", "sb_mask", "fb_cid", "fb_feat", "fb_mask",
    "h_cid", "h_feat", "h_mask", "sp_cid", "sp_mask", "fp_cid", "fp_mask",
    "act_type", "act_src", "act_tgt", "act_src_side", "act_tgt_side", "act_mask",
    "act_idx", "value", "foe_deck", "bag_idx", "bag_len", "gid",
]

INT_KEYS = {
    "self_class", "foe_class", "sb_cid", "fb_cid", "h_cid", "sp_cid", "fp_cid",
    "act_type", "act_src", "act_tgt", "act_src_side", "act_tgt_side", "act_idx",
    "foe_deck", "bag_idx", "bag_len",
}

_VOCAB_CACHE: Dict[int, Dict] = {}


def _vocab():
    if 1 not in _VOCAB_CACHE:
        from training.v77.encoding import load_vocab
        _VOCAB_CACHE[1] = load_vocab()
    return _VOCAB_CACHE[1]


def load_shard(path: Path) -> Dict[str, np.ndarray]:
    z = np.load(path, allow_pickle=True)
    return {k: z[k] for k in SHARD_KEYS}


def make_batch(arr: Dict[str, np.ndarray], sel: np.ndarray, device: torch.device) -> Dict[str, torch.Tensor]:
    out: Dict[str, torch.Tensor] = {}
    for k in SHARD_KEYS:
        if k == "gid":
            out[k] = arr[k][sel]
            continue
        dtype = torch.int64 if k in INT_KEYS else torch.float32
        out[k] = torch.from_numpy(np.asarray(arr[k][sel])).to(device=device, dtype=dtype)
    # 由稀疏 bag_idx/bag_len 重建多标签向量（与 v75 bagIdx/bagLen 同口径，padding id 0 无害）
    B = out["bag_idx"].shape[0]
    V = _vocab()["V"]
    bag = torch.zeros(B, V, device=device, dtype=torch.float32)
    bag.scatter_(1, out["bag_idx"].clamp(0, V - 1), 1.0)
    out["bag"] = bag
    # 统一动作掩码键名（模型期望 actMask）
    out["actMask"] = out["act_mask"]
    return out


def type_metrics(logits: torch.Tensor, b: Dict[str, torch.Tensor], n_types: int = 16):
    """按动作类型聚合的策略分项指标（typeCE / typeTop1）。"""
    types = b["act_type"]
    valid = b["actMask"] > 0
    B = logits.shape[0]
    tl = []
    for t in range(n_types):
        m = valid & (types == t)
        has = m.any(1)
        z = torch.full((B,), -1e9, device=logits.device)
        if has.any():
            z[has] = torch.logsumexp(logits.masked_fill(~m, -1e9), dim=-1)[has]
        tl.append(z)
    tl = torch.stack(tl, -1)
    ct = types.gather(1, b["act_idx"].unsqueeze(1)).squeeze(1)
    return float(F.cross_entropy(tl, ct)), float((tl.argmax(-1) == ct).float().mean())


def split_by_gid(gid: np.ndarray, val_mod: int = 5, residue: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """按 gameId 哈希固定划分：同局决策不跨 train/val（防泄漏）。"""
    h = np.array([zlib.crc32(str(g).encode("utf-8")) % val_mod for g in gid], dtype=np.int64)
    val_idx = np.where(h == residue)[0]
    train_idx = np.where(h != residue)[0]
    return train_idx, val_idx


def synthetic_batch(vocab: Dict, B: int, device: torch.device, seed: int = 0) -> Dict[str, torch.Tensor]:
    """构造与真实批次同形状的随机批次（仅用于单测/吞吐探针，不代表真实分布）。"""
    rng = np.random.default_rng(seed)
    V = vocab["V"]
    n_cls = len(vocab["classes"])
    n_act = len(vocab["actionTypes"])

    def rand_int(shape, hi):
        return torch.from_numpy(rng.integers(0, hi, size=shape, dtype=np.int64)).to(device)

    def rand_f(shape):
        return torch.from_numpy(rng.random(shape, dtype=np.float32) * 2 - 1).to(device)

    b: Dict[str, torch.Tensor] = {
        "global": rand_f((B, G)),
        "self_class": rand_int((B,), n_cls),
        "foe_class": rand_int((B,), n_cls),
        "sb_cid": rand_int((B, 14), V), "sb_feat": rand_f((B, 14, 10)),
        "sb_mask": torch.from_numpy((rng.random((B, 14)) > 0.3).astype(np.float32)).to(device),
        "fb_cid": rand_int((B, 14), V), "fb_feat": rand_f((B, 14, 10)),
        "fb_mask": torch.from_numpy((rng.random((B, 14)) > 0.3).astype(np.float32)).to(device),
        "h_cid": rand_int((B, 12), V), "h_feat": rand_f((B, 12, 4)),
        "h_mask": torch.from_numpy((rng.random((B, 12)) > 0.4).astype(np.float32)).to(device),
        "sp_cid": rand_int((B, 24), V),
        "sp_mask": torch.from_numpy((rng.random((B, 24)) > 0.5).astype(np.float32)).to(device),
        "fp_cid": rand_int((B, 24), V),
        "fp_mask": torch.from_numpy((rng.random((B, 24)) > 0.5).astype(np.float32)).to(device),
        "act_type": rand_int((B, 64), n_act), "act_src": rand_int((B, 64), V),
        "act_tgt": rand_int((B, 64), V), "act_src_side": rand_int((B, 64), 4),
        "act_tgt_side": rand_int((B, 64), 4),
        "act_mask": torch.from_numpy((rng.random((B, 64)) > 0.5).astype(np.float32)).to(device),
        "act_idx": rand_int((B,), 64),
        "value": torch.from_numpy(rng.integers(0, 2, size=(B,), dtype=np.int64).astype(np.float32)).to(device),
        "foe_deck": rand_int((B,), n_cls),
    }
    n_bag = int(rng.integers(4, 40))
    bag_idx = rand_int((B, BAG_CAP), V)
    bag_len = torch.from_numpy(rng.integers(1, n_bag + 1, size=(B,), dtype=np.int64)).to(device)
    b["bag_idx"] = bag_idx
    b["bag_len"] = bag_len
    bag = torch.zeros(B, V, device=device, dtype=torch.float32)
    bag.scatter_(1, bag_idx.clamp(0, V - 1), 1.0)
    b["bag"] = bag
    b["actMask"] = b["act_mask"]
    return b
