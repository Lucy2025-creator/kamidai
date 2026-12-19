"""
ocr.py — L3 数字 OCR 后端抽象

接入位：
  - PaddleOCR（首选，P1 阶段安装）
  - Tesseract + pytesseract（备选，需另装引擎）
  - 自训数字小 CNN（兜底/增强，P1 阶段评估）

PoC 阶段未安装任何 OCR 引擎时，`read_number` 返回 `None` 并告警；
状态映射层对 `None` 字段按保守规则处理，不臆造数值。
"""

from __future__ import annotations

import warnings
from dataclasses import dataclass
from typing import Optional

import numpy as np


@dataclass
class NumberResult:
    raw: Optional[str]
    value: Optional[int]
    confidence: float
    backend: str


class DigitReader:
    """数字 OCR 读取器；自动探测可用后端。"""

    def __init__(self, backend: str = "auto"):
        self.backend = self._detect(backend)

    @staticmethod
    def _detect(backend: str) -> str:
        if backend != "auto":
            return backend
        try:
            import pytesseract  # noqa: F401
            return "tesseract"
        except ImportError:
            pass
        try:
            import paddleocr  # noqa: F401
            return "paddleocr"
        except ImportError:
            return "none"

    def read_number(self, roi: np.ndarray) -> NumberResult:
        if self.backend == "none" or roi.size == 0:
            warnings.warn("OCR 后端未安装（pytesseract / paddleocr），数字读取返回 None")
            return NumberResult(raw=None, value=None, confidence=0.0, backend="none")
        if self.backend == "tesseract":
            return self._read_tesseract(roi)
        return self._read_paddle(roi)

    def _read_tesseract(self, roi: np.ndarray) -> NumberResult:
        import pytesseract

        gray = cv2_gray(roi)
        txt = pytesseract.image_to_string(gray, config="--psm 10 -c tessedit_char_whitelist=0123456789").strip()
        return self._parse(txt, "tesseract")

    def _read_paddle(self, roi: np.ndarray) -> NumberResult:
        # P1 阶段接入：PaddleOCR().ocr(roi) 取首条文本与置信度
        warnings.warn("PaddleOCR 接入位尚未实现（P1）")
        return NumberResult(raw=None, value=None, confidence=0.0, backend="paddleocr")

    @staticmethod
    def _parse(txt: str, backend: str) -> NumberResult:
        digits = "".join(ch for ch in txt if ch.isdigit())
        if not digits:
            return NumberResult(raw=txt or None, value=None, confidence=0.0, backend=backend)
        return NumberResult(raw=digits, value=int(digits), confidence=1.0, backend=backend)


def cv2_gray(roi: np.ndarray) -> np.ndarray:
    import cv2

    if roi.ndim == 2:
        return roi
    return cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
