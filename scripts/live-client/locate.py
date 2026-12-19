"""
locate.py — L2 定位层骨架

以参考分辨率 1920×1080 为基准登记版面 ROI，运行时按实际窗口等比缩放；
模板匹配用于锚点校验（OpenCV `matchTemplate`，`TM_CCOEFF_NORMED`）。

ROI 数值为参考占位，需在真实客户端练习模式下校准后回填（见设计文档 2.2）。
"""

from __future__ import annotations

from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

BBox = Tuple[int, int, int, int]
REF_W, REF_H = 1920, 1080

# 参考版面 ROI（相对 1920×1080），元素含义见设计文档 2.2 布局表
REFERENCE_ROIS: Dict[str, BBox] = {
    "player_hero":    (80, 380, 260, 560),
    "enemy_hero":     (1660, 160, 1840, 340),
    "player_crystal": (120, 620, 300, 760),
    "enemy_crystal":  (1620, 260, 1800, 400),
    "player_hand":    (360, 880, 1560, 1040),
    "player_board":   (300, 560, 1620, 820),
    "enemy_board":    (300, 200, 1620, 460),
    "player_weapon":  (220, 420, 340, 540),
    "enemy_weapon":   (1580, 180, 1700, 300),
    "player_secret":  (260, 360, 360, 460),
    "enemy_secret":   (1560, 160, 1660, 260),
    "end_turn":       (1780, 500, 1900, 640),
}


class LayoutLocator:
    """版面 ROI 定位器：参考比例缩放 + 模板校验。"""

    def __init__(self, ref_w: int = REF_W, ref_h: int = REF_H):
        self.ref_w, self.ref_h = ref_w, ref_h

    def locate(self, frame: np.ndarray, slots: Optional[List[str]] = None) -> Dict[str, BBox]:
        h, w = frame.shape[:2]
        sx, sy = w / self.ref_w, h / self.ref_h
        keys = slots or list(REFERENCE_ROIS.keys())
        out: Dict[str, BBox] = {}
        for key in keys:
            x1, y1, x2, y2 = REFERENCE_ROIS[key]
            out[key] = (int(x1 * sx), int(y1 * sy), int(x2 * sx), int(y2 * sy))
        return out

    @staticmethod
    def match_template(frame: np.ndarray, templ: np.ndarray,
                       threshold: float = 0.80) -> Optional[Tuple[int, int, float]]:
        """模板匹配锚点；低于阈值返回 None。"""
        if templ.size == 0 or frame.size == 0:
            return None
        th, tw = templ.shape[:2]
        fh, fw = frame.shape[:2]
        if th > fh or tw > fw:
            return None
        res = cv2.matchTemplate(frame, templ, cv2.TM_CCOEFF_NORMED)
        _, score, _, loc = cv2.minMaxLoc(res)
        if score < threshold:
            return None
        return int(loc[0]), int(loc[1]), float(score)

    @staticmethod
    def split_slot(bbox: BBox, count: int, overlap: float = 0.08) -> List[BBox]:
        """把手牌 / 场面宽槽位按数量等分为单张 ROI（带少量重叠）。"""
        if count <= 0:
            return []
        x1, y1, x2, y2 = bbox
        width = x2 - x1
        if count == 1:
            return [bbox]
        step = width / count
        bw = step * (1 + overlap)
        out: List[BBox] = []
        for i in range(count):
            bx1 = int(x1 + i * step - (bw - step) / 2)
            bx2 = int(bx1 + bw)
            out.append((max(x1, bx1), y1, min(x2, bx2), y2))
        return out

    @staticmethod
    def crop(frame: np.ndarray, bbox: BBox) -> np.ndarray:
        x1, y1, x2, y2 = bbox
        return frame[y1:y2, x1:x2].copy()
