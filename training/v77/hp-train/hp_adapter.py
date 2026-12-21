"""KAMIDAI v7.8 · HP 闭环本地适配层（只读共享编码/模型，不改动 v77/encoding.py、v77/model_v77.py）。

职责：
  * 在 hp-train 内本地扩展动作类型词表：把 v75 vocab 缺失的 ``ACTIVATE_LOCATION``
    补进 ``actionTypes``，避免该类型落 ``OTHER``；
  * 兼容旧 checkpoint 的扩容加载：嵌入（动作类型嵌入等）尺寸不一致时按行复制旧行、
    新增行保留模型初始化；
  * 动作类型覆盖率 / OOV 审计，供单测与结果报告使用。

合规边界与 v77/encoding.py 一致：只编码公开观测；对手手牌/牌库身份/奥秘 cardId
不进入输入。HP 第三方 AGPL 源码与权重留在 .tmp/third_party，不并入发布产物。
"""
from __future__ import annotations

import copy
from pathlib import Path
from typing import Any, Dict, List, Tuple

import torch

from training.v77.encoding import load_vocab

# v75 vocab 未收录、宿主 SoloStone 决策流确实出现的动作类型。
EXTRA_ACTION_TYPES: List[str] = ["ACTIVATE_LOCATION"]

# 类型名归一化别名：上游/宿主偶发的大小写或拼写变体 -> 标准名。
_TYPE_ALIASES: Dict[str, str] = {
    "activate_location": "ACTIVATE_LOCATION",
    "activateoldgod": "ACTIVATE_OLD_GOD",
}


def canonical_type(raw: Any) -> str:
    """把原始动作类型名归一到 vocab 标准名；未知原样返回（由 encode_row 落 OTHER）。"""
    if raw is None:
        return "OTHER"
    s = str(raw).strip()
    if s in _TYPE_ALIASES:
        return _TYPE_ALIASES[s]
    return s


def build_extended_vocab() -> Dict[str, Any]:
    """深拷贝 v75 只读词表，追加额外动作类型；``OTHER`` 固定排在末尾。"""
    vocab = copy.deepcopy(load_vocab())
    types: List[str] = list(vocab.get("actionTypes", []))
    for t in EXTRA_ACTION_TYPES:
        if t not in types:
            types.append(t)
    if "OTHER" in types:
        types.remove("OTHER")
        types.append("OTHER")
    vocab["actionTypes"] = types
    return vocab


def type_index(vocab: Dict[str, Any]) -> Dict[str, int]:
    return {t: i for i, t in enumerate(vocab["actionTypes"])}


def load_compatible(model: torch.nn.Module, ckpt: Dict[str, Any]) -> Dict[str, Any]:
    """把旧 checkpoint 加载到（可能扩容/维度变化的）模型；尺寸不一致时按重叠部分复制。

    尺寸规则：
      * 形状完全一致 -> 直接拷贝；
      * 嵌入（首维行数）扩容 -> 复制可重叠旧行，新增行保留模型初始化；
      * 线性层输入维（第 2 维）变化、输出维一致 -> 复制可重叠列，新列保留初始化；
      * 旧 checkpoint 缺失的键 -> 保留模型初始化。
    返回 ckpt 元数据（epoch/meta/decks）。
    """
    sd = ckpt.get("stateDict", ckpt)
    model_sd = model.state_dict()
    loaded, expanded, missing = 0, [], []
    for k, v in model_sd.items():
        if k not in sd:
            missing.append(k)
            continue
        old = sd[k]
        if old.shape == v.shape:
            model_sd[k] = old
            loaded += 1
        elif old.ndim == 2 and old.shape[0] == v.shape[0] and old.shape[1] != v.shape[1]:
            # 线性层输入维变化：复制重叠列，新列不覆盖初始化。
            new = v.clone()
            n = min(old.shape[1], v.shape[1])
            new[:, :n] = old[:, :n]
            model_sd[k] = new
            expanded.append(k)
            loaded += 1
        elif old.ndim == v.ndim and old.shape[1:] == v.shape[1:]:
            # 嵌入行数扩容：复制旧行，新行不覆盖初始化。
            n_old = min(old.shape[0], v.shape[0])
            new = v.clone()
            new[:n_old] = old[:n_old]
            model_sd[k] = new
            expanded.append(k)
            loaded += 1
        else:
            missing.append(k)
    model.load_state_dict(model_sd)
    meta = {
        "loadedTensors": loaded,
        "expandedTensors": expanded,
        "missingTensors": missing,
    }
    return ckpt.get("meta", {}) or meta


def audit_actions(actions: List[Dict[str, Any]], vocab: Dict[str, Any]) -> Dict[str, Any]:
    """统计动作类型落点：多少进了各自类型、多少落 OTHER；返回 OOV 类型集合。"""
    idx = type_index(vocab)
    other_idx = idx.get("OTHER", len(idx) - 1)
    per_type: Dict[str, int] = {}
    other_types: Dict[str, int] = {}
    for a in actions or []:
        t = canonical_type(a.get("type"))
        ti = idx.get(t, other_idx)
        if ti == other_idx:
            other_types[t] = other_types.get(t, 0) + 1
        else:
            per_type[t] = per_type.get(t, 0) + 1
    return {
        "n": len(actions or []),
        "byType": per_type,
        "otherCount": sum(other_types.values()),
        "otherTypes": other_types,
        "otherFraction": round(sum(other_types.values()) / max(1, len(actions or [])), 4),
    }


def audit_oov(examples: List[Dict[str, Any]]) -> Dict[str, Any]:
    """统计编码示例里回落 OOV（cid=1）的卡牌槽位数量与比例。

    注意：本适配层不扩容卡牌 id 词表（V 与 cards.npz 缓冲区固定）；新增卡 id 的
    真正扩容需改 V/embedding/bag_head 与快照，列入后续项。这里只做可观测审计。
    """
    oov_slots = 0
    total_slots = 0
    for ex in examples:
        for key in ("sb_cid", "fb_cid", "h_cid", "sp_cid", "fp_cid", "act_src", "act_tgt"):
            arr = ex.get(key)
            if arr is None:
                continue
            for c in arr:
                total_slots += 1
                if int(c) == 1:
                    oov_slots += 1
    return {
        "oovSlots": oov_slots,
        "totalSlots": total_slots,
        "oovFraction": round(oov_slots / max(1, total_slots), 4),
        "note": "卡牌 id 词表未扩容；新增 cid 回落 OOV=1。扩容需同步 V/embedding/bag_head 与 cards.npz 快照。",
    }
