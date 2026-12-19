"""
capture.py — L1 采集层骨架

屏幕截图通道：
  1. mss（首选，若已安装）
  2. Pillow ImageGrab（系统 GDI 兜底，零第三方依赖）
  3. DXGI Desktop Duplication 留作低延迟演进位（未实现）

设计纪律：只读取屏幕像素，不注入进程、不读写游戏内存、不 Hook 协议。
"""

from __future__ import annotations

import os
from typing import Optional, Tuple

import numpy as np


class Capture:
    """统一抓帧接口，输出 BGR `numpy.ndarray`。"""

    def __init__(self, monitor: Optional[int] = None):
        self.monitor = monitor
        self.backend = self._detect_backend()

    @staticmethod
    def _detect_backend() -> str:
        try:
            import mss  # noqa: F401
            return "mss"
        except ImportError:
            return "pillow"

    def grab(self, bbox: Optional[Tuple[int, int, int, int]] = None) -> np.ndarray:
        """抓取整屏或指定区域 (x1, y1, x2, y2)。返回 BGR 图像数组。"""
        if self.backend == "mss":
            return self._grab_mss(bbox)
        return self._grab_pillow(bbox)

    def _grab_mss(self, bbox: Optional[Tuple[int, int, int, int]]) -> np.ndarray:
        import mss

        with mss.mss() as sct:
            if bbox is None:
                mon = sct.monitors[self.monitor or 1]
                region = {"left": mon["left"], "top": mon["top"],
                          "width": mon["width"], "height": mon["height"]}
            else:
                x1, y1, x2, y2 = bbox
                region = {"left": x1, "top": y1, "width": x2 - x1, "height": y2 - y1}
            shot = sct.grab(region)
            # mss 返回 BGRA，取前 3 通道并整理为连续数组
            frame = np.asarray(shot)[:, :, :3]
            return np.ascontiguousarray(frame[:, :, ::-1])  # noqa: PLE0303

    def _grab_pillow(self, bbox: Optional[Tuple[int, int, int, int]]) -> np.ndarray:
        from PIL import ImageGrab

        img = ImageGrab.grab(bbox=bbox)
        arr = np.asarray(img.convert("RGB"))
        return np.ascontiguousarray(arr[:, :, ::-1])  # noqa: PLE0303

    def find_window(self, title_keyword: str) -> Optional[int]:
        """按标题关键词定位客户端窗口句柄（骨架预留，P1 接 pywin32）。"""
        raise NotImplementedError("窗口句柄定位在 P1 阶段接入 pywin32")

    @staticmethod
    def save_frame(frame: np.ndarray, path: str) -> None:
        import cv2

        os.makedirs(os.path.dirname(path), exist_ok=True)
        cv2.imwrite(path, frame)
