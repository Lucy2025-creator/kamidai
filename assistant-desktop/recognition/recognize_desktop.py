# -*- coding: utf-8 -*-
"""
KAMIDAI 桌面助手 · 离线视觉识别器（只读，不操作游戏）

输入: PNG 截图路径（命令行参数）。
输出: stdout 一行 JSON，结构化对局状态 + 字段级置信度 + 警告 + 识别方法标注。

识别方式（无 OCR 依赖，全部本地像素/模板探针）:
  - 固定布局标定区采样：英雄血量/护甲/法力、场面攻防、关键词、奥秘、历史栏、发现框、
    手牌区、手牌/牌库数量，均以色点(pip)/色块/连通域编码；
  - 颜色距离阈值建掩膜 + 连通域计数；职业法球最近邻分类；
  - 数字文字未接 OCR：数值由色点/连通域代理计数，ocrAvailable=false，相关字段降级标注。
  - 任意分辨率：按 1280x720 基准等比缩放标定框。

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

BASE_W, BASE_H = 1280, 720

C_HP = (210, 60, 60)
C_ARMOR = (80, 130, 230)
C_MANA = (70, 150, 255)
C_ATK = (230, 120, 40)
C_BODY = (70, 170, 90)
C_BORDER = (180, 160, 110)
C_SECRET = (120, 200, 220)
C_TICK = (150, 150, 160)
C_FRAME = (200, 190, 150)
C_LOCATION = (190, 150, 220)
C_WEAPON = (200, 170, 110)
C_TITAN = (230, 190, 90)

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

# 基准布局（1280x720）
HERO_BOX = (420, 24, 860, 150)
OPP_SLOTS = [(80 + i * 140, 200, 120, 150) for i in range(7)]
SECRET_BOX = (500, 160, 780, 190)
HISTORY_BOX = (120, 660, 1160, 690)
DISCOVER_BOX = (460, 250, 820, 470)
HAND_SLOTS = [(140 + i * 150, 560, 120, 90) for i in range(7)]
# 探针区域置于顶部两角，避开场面槽位行（y≥200）
LOCATION_BOX = (1100, 24, 1220, 90)
WEAPON_BOX = (60, 24, 180, 90)

TOL = 45


def _scale_box(box, sx, sy):
    x0, y0, x1, y1 = box
    return (int(x0 * sx), int(y0 * sy), int(x1 * sx), int(y1 * sy))


def _scale_slot(slot, sx, sy):
    x, y, w, h = slot
    return (int(x * sx), int(y * sy), int(w * sx), int(h * sy))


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
    return int(round(mask.sum() / 120.0))


def crop(arr, box):
    x0, y0, x1, y1 = box
    return arr[y0:y1, x0:x1]


def slot_box(slot):
    x, y, w, h = slot
    return (x, y, x + w, y + h)


def parse_board(arr, sx, sy):
    board = []
    for slot0 in OPP_SLOTS:
        slot = _scale_slot(slot0, sx, sy)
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


def parse_hand(arr, sx, sy):
    hand = []
    for slot0 in HAND_SLOTS:
        slot = _scale_slot(slot0, sx, sy)
        region = crop(arr, slot_box(slot))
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
    sx, sy = w / BASE_W, h / BASE_H
    if (w, h) != (BASE_W, BASE_H):
        warnings.append(f"尺寸 {w}x{h} 与基准布局 {BASE_W}x{BASE_H} 不一致；已等比缩放标定，置信度降级")

    hx0, hy0, hx1, hy1 = _scale_box(HERO_BOX, sx, sy)
    hp = count_blobs(color_mask(crop(arr, (hx0 + 10, hy0 + 10, hx1 - 50, hy0 + 32)), C_HP), min_area=15, max_area=300)
    armor = count_blobs(color_mask(crop(arr, (hx0 + 10, hy0 + 36, hx1 - 50, hy0 + 58)), C_ARMOR), min_area=15, max_area=300)
    mana = count_blobs(color_mask(crop(arr, (hx0 + 10, hy0 + 62, hx1 - 50, hy0 + 84)), C_MANA), min_area=15, max_area=300)

    hero_class = None
    orb_box = (int(hx1 - 40 * sx), int(hy0 + 12 * sy), int(hx1 - 10 * sx), int(hy0 + 48 * sy))
    orb_px = crop(arr, orb_box).reshape(-1, 3).astype(float)
    bg = np.array([24, 26, 36])
    orb_mask = np.abs(orb_px - bg).max(axis=1) > 30
    if orb_mask.sum() >= 10:
        orb_mean = orb_px[orb_mask].mean(axis=0)
        hero_class = min(CLASS_COLORS, key=lambda k: float(np.linalg.norm(orb_mean - np.array(CLASS_COLORS[k]))))

    secrets = count_blobs(color_mask(crop(arr, _scale_box(SECRET_BOX, sx, sy)), C_SECRET))
    history = count_blobs(color_mask(crop(arr, _scale_box(HISTORY_BOX, sx, sy)), C_TICK), min_area=10, max_area=300)
    discover_region = crop(arr, _scale_box(DISCOVER_BOX, sx, sy))
    discovery = bool(color_mask(discover_region, C_FRAME).sum() > 120)

    board = parse_board(arr, sx, sy)
    hand = parse_hand(arr, sx, sy)

    hand_count = count_blobs(color_mask(crop(arr, (int(18 * sx), int(570 * sy), int(130 * sx), int(600 * sy))), C_MANA), min_area=15, max_area=300)
    deck_count = count_blobs(color_mask(crop(arr, (int(1050 * sx), int(570 * sy), int(1262 * sx), int(600 * sy))), C_ARMOR), min_area=15, max_area=300)

    # 扩展区域探针：地标 / 武器 / 泰坦（存在性，无 OCR）
    location_present = bool(color_mask(crop(arr, _scale_box(LOCATION_BOX, sx, sy)), C_LOCATION).sum() > 60)
    weapon_present = bool(color_mask(crop(arr, _scale_box(WEAPON_BOX, sx, sy)), C_WEAPON).sum() > 60)
    titan_present = bool(color_mask(crop(arr, _scale_box(WEAPON_BOX, sx, sy)), C_TITAN).sum() > 60)

    def present(region, color):
        return bool(color_mask(crop(arr, region), color).sum() > 5)

    fields = {
        "hp": present((hx0 + 10, hy0 + 10, hx1 - 50, hy0 + 32), C_HP),
        "armor": present((hx0 + 10, hy0 + 36, hx1 - 50, hy0 + 58), C_ARMOR),
        "mana": present((hx0 + 10, hy0 + 62, hx1 - 50, hy0 + 84), C_MANA),
        "secrets": present(_scale_box(SECRET_BOX, sx, sy), C_SECRET),
        "history": present(_scale_box(HISTORY_BOX, sx, sy), C_TICK),
        "discovery": discovery,
        "board": any(b is not None for b in board),
        "hand": any(c is not None for c in hand),
    }
    score = sum(1 for v in fields.values() if v) / len(fields)
    if score >= 0.85 and (w, h) == (BASE_W, BASE_H):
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
            "handCount": hand_count, "deckCount": deck_count, "history": history,
            "board": board, "secrets": [None] * secrets, "weapon": None, "played": [],
            "location": location_present, "titan": titan_present, "weaponPresent": weapon_present,
        },
        "meta": {
            "imageSize": [w, h],
            "fieldsParsed": fields,
            "simulated": True,
            "source": "simulated-screenshot",
            "ocrAvailable": False,
            "ocrMethod": "pip-blob-count（未接 OCR；数值为色点/连通域代理）",
            "probes": {"location": location_present, "weapon": weapon_present, "titan": titan_present},
        },
    }

    return {
        "schema": "kamidai-assistant-desktop/recognize/1",
        "state": state,
        "confidence": confidence,
        "fallback": False,
        "warnings": warnings,
        "recognizer": {"engine": "opencv" if HAS_CV2 else "pil-density",
                       "layout": "fixed-1280x720-pip-encoded", "ocr": "none-offline-pixel-probe"},
    }


def score_against_truth(state, truth):
    """字段级对照真值，返回每项是否命中 + 汇总准确率（供测试集评估）。"""
    opp = (state or {}).get("opponent") or {}
    checks = {}
    checks["heroClass"] = {"truth": truth.get("opp_class"), "pred": opp.get("heroClass"),
                           "match": opp.get("heroClass") == truth.get("opp_class")}
    for key, truth_key in [("hp", "opp_hp"), ("armor", "opp_armor"), ("mana", "opp_mana"),
                           ("handCount", "hand_count"), ("deckCount", "deck_count"),
                           ("secrets", "opp_secrets")]:
        truth_v = truth.get(truth_key)
        pred_v = len(opp.get("secrets") or []) if key == "secrets" else opp.get(key)
        checks[key] = {"truth": truth_v, "pred": pred_v, "match": pred_v == truth_v}
    checks["history"] = {"truth": truth.get("history"), "pred": opp.get("history"),
                          "match": opp.get("history") == truth.get("history")}
    checks["discovery"] = {"truth": truth.get("discovery"),
                           "pred": bool((state or {}).get("meta", {}).get("fieldsParsed", {}).get("discovery")),
                           "match": bool((state or {}).get("meta", {}).get("fieldsParsed", {}).get("discovery")) == bool(truth.get("discovery"))}

    truth_board = truth.get("board") or []
    pred_board = opp.get("board") or []
    board_checks = []
    for i, t in enumerate(truth_board):
        p = pred_board[i] if i < len(pred_board) else None
        if t is None:
            board_checks.append({"slot": i, "match": p is None})
            continue
        if p is None:
            board_checks.append({"slot": i, "match": False, "truth": t, "pred": None})
            continue
        kw_match = sorted(p.get("keywords") or []) == sorted(t.get("keywords") or [])
        board_checks.append({"slot": i, "atk": {"truth": t.get("atk"), "pred": p.get("atk"), "match": p.get("atk") == t.get("atk")},
                             "hp": {"truth": t.get("hp"), "pred": p.get("hp"), "match": p.get("hp") == t.get("hp")},
                             "keywords": {"truth": t.get("keywords"), "pred": p.get("keywords"), "match": kw_match},
                             "match": p.get("atk") == t.get("atk") and p.get("hp") == t.get("hp") and kw_match})
    checks["board"] = {"slots": board_checks,
                       "slotMatch": sum(1 for b in board_checks if b["match"]) / max(1, len(board_checks))}

    scalar = [v for k, v in checks.items() if k != "board"]
    scalar_acc = sum(1 for v in scalar if v["match"]) / max(1, len(scalar))
    board_acc = checks["board"]["slotMatch"]
    overall = round((scalar_acc * 0.6 + board_acc * 0.4), 4)
    return {"checks": checks, "scalarAccuracy": round(scalar_acc, 4),
            "boardSlotAccuracy": round(board_acc, 4), "overallAccuracy": overall}


def eval_dir(frames_dir):
    """对合成测试帧逐帧识别并对照真值，输出字段级/总体准确率与延迟。"""
    truth_path = os.path.join(frames_dir, "truth.json")
    with open(truth_path, encoding="utf-8") as f:
        truth = json.load(f)

    results = {}
    overall = []
    scalar = []
    board = []
    latencies = []
    import time
    for name, t in truth.items():
        img = os.path.join(frames_dir, t["image"])
        t0 = time.perf_counter()
        out = recognize(img)
        lat = (time.perf_counter() - t0) * 1000
        sc = score_against_truth(out.get("state"), t)
        results[name] = {
            "image": t["image"], "confidence": out.get("confidence"),
            "fallback": out.get("fallback"), "latencyMs": round(lat, 2),
            "score": sc,
        }
        overall.append(sc["overallAccuracy"])
        scalar.append(sc["scalarAccuracy"])
        board.append(sc["boardSlotAccuracy"])
        latencies.append(lat)

    def avg(xs):
        return round(sum(xs) / max(1, len(xs)), 4)

    aggregate = {
        "frames": len(truth),
        "overallAccuracy": avg(overall),
        "scalarAccuracy": avg(scalar),
        "boardSlotAccuracy": avg(board),
        "latencyMs": {"avg": round(sum(latencies) / max(1, len(latencies)), 2),
                      "max": round(max(latencies), 2) if latencies else 0},
    }
    return {"frames": results, "aggregate": aggregate}


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "missing-image-path", "confidence": "low",
                          "fallback": True, "warnings": ["未提供截图路径"], "state": None}))
        sys.exit(2)
    if sys.argv[1] == "--eval":
        out = eval_dir(sys.argv[2])
        print(json.dumps(out, ensure_ascii=False))
        return
    out = recognize(sys.argv[1])
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
