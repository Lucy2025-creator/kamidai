"""
carddb.py — L3 卡面识别（感知哈希检索，PoC 实现）

图库：`public/v5/cardart-hd/`（2506 张 512px 高清卡面，index.json 登记 ids）。
算法：对每张参考卡面提 dHash（渐变哈希）+ aHash（平均哈希），各 16×16=256 bit；
待识别卡面同样提哈希，取两路汉明距离之和（0–512）最小者为候选，输出距离作置信度。

演进路线（见设计文档 2.3.2）：CNN embedding 向量检索作为增强，哈希兜底。
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Dict, List, Optional

import numpy as np
from PIL import Image

HASH_SIZE = 16


def _dhash(img: Image.Image, size: int = HASH_SIZE) -> np.ndarray:
    g = img.convert("L").resize((size + 1, size))
    a = np.asarray(g, dtype=np.int16)
    return (a[:, 1:] > a[:, :-1]).flatten()


def _ahash(img: Image.Image, size: int = HASH_SIZE) -> np.ndarray:
    g = img.convert("L").resize((size, size))
    a = np.asarray(g, dtype=np.int16)
    return (a > a.mean()).flatten()


@dataclass
class CardMatch:
    cardId: str
    distance: int          # 两路汉明距离之和，越小越像
    topK: List[Dict[str, object]]


class CardArtDB:
    """本地高清卡面哈希索引与识别。"""

    def __init__(self, art_dir: str, index_json: str):
        self.art_dir = art_dir
        with open(index_json, encoding="utf-8") as f:
            index = json.load(f)
        self.ids: List[str] = index["ids"]
        self._cache: Dict[str, Dict[str, np.ndarray]] = {}

    def _load(self, cid: str) -> Dict[str, np.ndarray]:
        if cid in self._cache:
            return self._cache[cid]
        img = Image.open(os.path.join(self.art_dir, f"{cid}.webp")).convert("RGB")
        h = {"dhash": _dhash(img), "ahash": _ahash(img)}
        self._cache[cid] = h
        return h

    @staticmethod
    def _query_hashes(image: Image.Image) -> Dict[str, np.ndarray]:
        return {"dhash": _dhash(image), "ahash": _ahash(image)}

    @staticmethod
    def _distance(q: Dict[str, np.ndarray], h: Dict[str, np.ndarray]) -> int:
        return int(np.count_nonzero(q["dhash"] != h["dhash"])) + \
               int(np.count_nonzero(q["ahash"] != h["ahash"]))

    def identify(self, image: Image.Image, top_k: int = 3,
                 max_candidates: Optional[int] = None) -> CardMatch:
        """返回最匹配的卡 ID 与距离；max_candidates 限制参与比对的图库数量（自测提速用）。"""
        q = self._query_hashes(image)
        ids = self.ids[:max_candidates] if max_candidates else self.ids
        scored: List[tuple[int, str]] = []
        for cid in ids:
            d = self._distance(q, self._load(cid))
            scored.append((d, cid))
        scored.sort(key=lambda x: x[0])
        best_d, best_id = scored[0]
        top = [{"cardId": cid, "distance": d} for d, cid in scored[:top_k]]
        return CardMatch(cardId=best_id, distance=best_d, topK=top)

    def identify_frame(self, crop: np.ndarray, top_k: int = 3,
                       max_candidates: Optional[int] = None) -> CardMatch:
        """从 OpenCV BGR 裁剪图识别。"""
        img = Image.fromarray(crop[:, :, ::-1])
        return self.identify(img, top_k=top_k, max_candidates=max_candidates)
