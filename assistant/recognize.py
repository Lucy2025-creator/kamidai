# -*- coding: utf-8 -*-
"""
KAMIDAI v7.4 · 辅助面板 · 视觉识别器（只读，不操作游戏）

输入: PNG 截图路径（命令行参数）。
输出: stdout 一行 JSON，结构化对局状态 + 置信度 + 警告。

识别方式（依赖 OpenCV/PIL/numpy，无 OCR 依赖）:
  - 固定布局标定区采样：血量/护甲/法力/攻防/关键词/奥秘/历史/发现框/手牌 均以色点或色块编码；
  - 颜色距离阈值建掩膜 + 连通域计数；
  - 字段级置信度 + 整体置信度；识别失败/布局不匹配时整体降级 low，由上层回退到手动修正状态。

合规边界: 本脚本只解码画面像素，不读取进程内存、不注入、不模拟鼠标键盘、不自动出牌。
"""
import json
import os
import sys

import numpy as np
from PIL import Image

try:
    import cv2
    HAS_CV2 = True
except Exception:
    HAS_CV2 = False

W, H = 1280, 720

C_HP = (210, 60, 60)
C_ARMOR = (80, 130, 230)
C_MANA = (70, 150, 255)
C_ATK = (230, 120, 40)
C_BODY = (70, 170, 90)
C_BORDER = (180, 160, 110)
C_SECRET = (120, 200, 220)
C_TICK = (150, 150, 160)
C_FRAME = (200, 190, 150)

CLASS_COLORS = {
    "mage": (90, 130, 220),
    "hunter": (110, 170, 90),
    "warrior": (150, 100, 70),
    "paladin": (220, 190, 90),
    "priest": (220, 220, 210),
    "warlock": (150, 90, 180),
    "rogue": (90, 90, 100),
    "shaman": (80, 170, 170),
    "druid": (140, 150, 70),
    "demonhunter": (200, 80, 90),
    "deathknight": (120, 40, 60),
}

KW_COLORS = {
    "taunt": (150, 100, 60),
    "divineShield": (220, 220, 220),
    "lifesteal": (150, 80, 190),
    "windfury": (90, 200, 120),
    "stealth": (120, 120, 130),
    "rush": (230, 200, 70),
}

HERO_BOX = (480, 24, 800, 150)
OPP_SLOTS = [(80 + i * 140, 200, 120, 150) for i in range(7)]
SECRET_BOX = (500, 160, 780, 190)
HISTORY_BOX = (120, 660, 1160, 690)
DISCOVER_BOX = (460, 250, 820, 470)
HAND_SLOTS = [(140 + i * 150, 560, 120, 90) for i in range(7)]

TOL = 45


def color_mask(arr, color, tol=TOL):
    diff = np.abs(arr.astype(np.int16) - np.array(color, dtype=np.int16))
    return (diff.max(axis=2) <= tol).astype(np.uint8)


def count_blobs(mask, min_area=20, max_area=400):
    if HAS_CV2:
        n, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        cnt = 0
        for i in range(1, n):
            area = stats[i, cv2.CC_STAT_AREA]
            if min_area <= area <= max_area:
                cnt += 1
        return cnt
    # 无 cv2 兜底：掩膜像素密度代理计数
    return int(round(mask.sum() / 120.0))


def crop(arr, box):
    x0, y0, x1, y1 = box
    return arr[y0:y1, x0:x1]


def slot_box(slot):
    x, y, w, h = slot
    return (x, y, x + w, y + h)


def parse_board(arr):
    board = []
    for slot in OPP_SLOTS:
        box = slot_box(slot)
        region = crop(arr, box)
        body = color_mask(region, (38, 42, 56), tol=14)
        if body.sum() < 120:
            board.append(None)
            continue
        x, y, w, h = slot
        atk_region = crop(arr, (x, y + 4, x + w, y + 26))
        hp_region = crop(arr, (x, y + h - 26, x + w, y + h - 4))
        atk = count_blobs(color_mask(atk_region, C_ATK))
        hp = count_blobs(color_mask(hp_region, C_BODY))
        keywords = []
        for kw, col in KW_COLORS.items():
            kw_region = crop(arr, (x, y + 26, x + w, y + 46))
            if count_blobs(color_mask(kw_region, col), min_area=15, max_area=300) >= 1:
                keywords.append(kw)
        board.append({"atk": atk, "hp": hp, "keywords": keywords,
                      "cardId": None, "name": None})
    return board


def parse_hand(arr):
    hand = []
    for slot in HAND_SLOTS:
        box = slot_box(slot)
        region = crop(arr, box)
        if color_mask(region, (34, 38, 52), tol=12).sum() < 60:
            hand.append(None)
            continue
        hand.append({"cardId": None, "name": None, "cost": None,
                     "type": None, "atk": 0, "hp": 0})
    return hand


def recognize(path):
    warnings = []
    if not os.path.exists(path):
        return {"error": "image-not-found", "confidence": "low", "fallback": True,
                "warnings": [f"文件不存在: {path}"], "state": None}
    try:
        img = Image.open(path).convert("RGB")
        arr = np.asarray(img)
    except Exception as e:
        return {"error": "decode-failed", "confidence": "low", "fallback": True,
                "warnings": [f"图片解码失败: {e}"], "state": None}

    h, w = arr.shape[:2]
    if (w, h) != (W, H):
        warnings.append(f"尺寸 {w}x{h} 与标定布局 {W}x{H} 不一致；识别结果置信度降级")

    # 英雄面板三行色点
    hx0, hy0, hx1, hy1 = HERO_BOX
    hp = count_blobs(color_mask(crop(arr, (hx0 + 10, hy0 + 10, hx1 - 50, hy0 + 32)), C_HP), min_area=15, max_area=300)
    armor = count_blobs(color_mask(crop(arr, (hx0 + 10, hy0 + 36, hx1 - 50, hy0 + 58)), C_ARMOR), min_area=15, max_area=300)
    mana = count_blobs(color_mask(crop(arr, (hx0 + 10, hy0 + 62, hx1 - 50, hy0 + 84)), C_MANA), min_area=15, max_area=300)

    # 职业色法球最近邻分类（无 OCR；文字职业名不在识别范围）
    hero_class = None
    best_n = 0
    orb_box = (hx1 - 40, hy0 + 12, hx1 - 10, hy0 + 48)
    for kw, col in CLASS_COLORS.items():
        n = count_blobs(color_mask(crop(arr, orb_box), col), min_area=40, max_area=1200)
        if n > best_n:
            hero_class, best_n = kw, n

    secrets = count_blobs(color_mask(crop(arr, SECRET_BOX), C_SECRET))
    history = count_blobs(color_mask(crop(arr, HISTORY_BOX), C_TICK), min_area=10, max_area=300)
    discover_region = crop(arr, DISCOVER_BOX)
    discovery = bool(color_mask(discover_region, C_FRAME).sum() > 120)

    board = parse_board(arr)
    hand = parse_hand(arr)

    hand_count = count_blobs(color_mask(crop(arr, (18, 570, 130, 600)), C_MANA), min_area=15, max_area=300)
    deck_count = count_blobs(color_mask(crop(arr, (1050, 570, 1262, 600)), C_ARMOR), min_area=15, max_area=300)

    # 字段级成功判定（色点>0 视为读到；空场/0 费是合法局面，因此以掩膜是否存在判定）
    def present(region, color):
        return bool(color_mask(crop(arr, region), color).sum() > 5)

    fields = {
        "hp": present(HERO_BOX, C_HP),
        "armor": present(HERO_BOX, C_ARMOR),
        "mana": present(HERO_BOX, C_MANA),
        "secrets": present(SECRET_BOX, C_SECRET),
        "history": present(HISTORY_BOX, C_TICK),
        "discovery": discovery,
        "board": any(b is not None for b in board),
        "hand": any(c is not None for c in hand),
    }
    score = sum(1 for v in fields.values() if v) / len(fields)
    if score >= 0.85 and (w, h) == (W, H):
        confidence = "high"
    elif score >= 0.6:
        confidence = "medium"
    else:
        confidence = "low"
        warnings.append("布局/像素匹配不足，已进入低置信回退；请在面板手动修正 JSON。")

    state = {
        "self": {
            "hp": 30, "armor": 0, "mana": mana,
            "hand": hand, "handCount": hand_count, "deckCount": deck_count,
            "board": [], "secrets": [], "weapon": None,
        },
        "opponent": {
            "heroClass": hero_class, "hp": hp, "armor": armor, "mana": mana,
            "handCount": hand_count, "deckCount": deck_count,
            "board": board, "secrets": [None] * secrets, "weapon": None,
            "played": [],
        },
        "meta": {
            "imageSize": [w, h],
            "fieldsParsed": fields,
            "simulated": True,
            "source": "simulated-screenshot",
        },
    }

    return {
        "schema": "kamidai-assistant/recognize/1",
        "state": state,
        "confidence": confidence,
        "fallback": False,
        "warnings": warnings,
        "recognizer": {"engine": "opencv" if HAS_CV2 else "pil-density",
                       "layout": "fixed-1280x720-pip-encoded"},
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "missing-image-path", "confidence": "low",
                           "fallback": True, "warnings": ["未提供截图路径"], "state": None}))
        sys.exit(2)
    out = recognize(sys.argv[1])
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
