# -*- coding: utf-8 -*-
"""
KAMIDAI 桌面助手 · 合成测试帧生成器（离线演示/回归测试用）

重要声明: 本脚本生成的是**合成模拟棋盘截图**，用于端到端演示视觉识别/推理链路，
不冒充真实《炉石传说》客户端截图；真实客户端画面需按固定布局标定模板后再识别。

用法:
  python recognition/synth_frames.py --out tests/frames
生成: 每个场景一张 PNG + 同目录 truth.json（字段级真值，供准确率评估）。
"""
import argparse
import json
import os

from PIL import Image, ImageDraw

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
C_LOCATION = (190, 150, 220)
C_WEAPON = (200, 170, 110)

CLASS_COLORS = {
    "mage": (90, 130, 220), "hunter": (110, 170, 90), "warrior": (150, 100, 70),
    "paladin": (220, 190, 90), "priest": (220, 220, 210), "warlock": (150, 90, 180),
    "rogue": (90, 90, 100), "shaman": (80, 170, 170), "druid": (140, 150, 70),
    "demonhunter": (200, 80, 90), "deathknight": (120, 40, 60),
}
KW_COLORS = {
    "taunt": (150, 100, 60), "divineShield": (220, 220, 220), "lifesteal": (150, 80, 190),
    "windfury": (90, 200, 120), "stealth": (120, 120, 130), "rush": (230, 200, 70),
}

HERO_BOX = (420, 24, 860, 150)
OPP_SLOTS = [(80 + i * 140, 200, 120, 150) for i in range(7)]
SECRET_BOX = (500, 160, 780, 190)
HISTORY_BOX = (120, 660, 1160, 690)
DISCOVER_BOX = (460, 250, 820, 470)
HAND_SLOTS = [(140 + i * 150, 560, 120, 90) for i in range(7)]
LOCATION_BOX = (1100, 24, 1220, 90)
WEAPON_BOX = (60, 24, 180, 90)

SCENARIOS = {
    "trade": {
        "opp_hero": "Mage", "opp_class": "mage",
        "opp_hp": 18, "opp_armor": 4, "opp_mana": 7, "opp_secrets": 1,
        "opp_board": [
            {"atk": 4, "hp": 5, "keywords": ["taunt"]},
            {"atk": 2, "hp": 2, "keywords": ["divineShield"]},
            None, None, None, None, None,
        ],
        "history": 9, "discovery": False,
        "hand": ["Fireball", "Frostbolt", "Minion-A", None, None, None, None],
        "hand_count": 3, "deck_count": 16, "location": False, "weapon": False,
    },
    "aggro": {
        "opp_hero": "Hunter", "opp_class": "hunter",
        "opp_hp": 10, "opp_armor": 0, "opp_mana": 5, "opp_secrets": 0,
        "opp_board": [
            {"atk": 3, "hp": 2, "keywords": ["rush"]},
            {"atk": 2, "hp": 1, "keywords": ["windfury"]},
            {"atk": 1, "hp": 3, "keywords": ["stealth"]},
            None, None, None, None,
        ],
        "history": 12, "discovery": True,
        "hand": ["Lethal", "Minion-B", "Spell-C", None, None, None, None],
        "hand_count": 3, "deck_count": 12, "location": False, "weapon": False,
    },
    "control": {
        "opp_hero": "Priest", "opp_class": "priest",
        "opp_hp": 22, "opp_armor": 6, "opp_mana": 8, "opp_secrets": 2,
        "opp_board": [
            {"atk": 3, "hp": 7, "keywords": ["taunt", "divineShield"]},
            {"atk": 4, "hp": 4, "keywords": ["lifesteal"]},
            None, None, None, None, None,
        ],
        "history": 15, "discovery": False,
        "hand": ["Heal", "Blast", "Drake", "Sword", None, None, None],
        "hand_count": 4, "deck_count": 9, "location": True, "weapon": True,
    },
    "midrange": {
        "opp_hero": "Druid", "opp_class": "druid",
        "opp_hp": 16, "opp_armor": 2, "opp_mana": 6, "opp_secrets": 1,
        "opp_board": [
            {"atk": 5, "hp": 4, "keywords": ["rush"]},
            {"atk": 3, "hp": 3, "keywords": ["windfury"]},
            None, None, None, None, None,
        ],
        "history": 10, "discovery": True,
        "hand": ["Beast", "Spell-D", "Grove", None, None, None, None],
        "hand_count": 3, "deck_count": 14, "location": False, "weapon": False,
    },
}


def pip_row(draw, x, y, n, color, r=6, gap=12):
    for i in range(n):
        cx = x + i * gap
        draw.ellipse((cx - r, y - r, cx + r, y + r), fill=color, outline=(20, 20, 20))


def draw_minion(draw, box, m, label):
    x, y, w, h = box
    draw.rectangle((x, y, x + w, y + h), outline=C_BORDER, width=3, fill=(38, 42, 56))
    for i in range(m["atk"]):
        cx = x + 10 + i * 15
        draw.ellipse((cx - 6, y + 8, cx + 6, y + 20), fill=C_ATK, outline=(20, 20, 20))
    for i in range(m["hp"]):
        cx = x + w - 10 - i * 15
        draw.ellipse((cx - 6, y + h - 20, cx + 6, y + h - 8), fill=C_BODY, outline=(20, 20, 20))
    for i, kw in enumerate(m.get("keywords", [])):
        col = KW_COLORS.get(kw, (200, 200, 200))
        cx = x + 14 + i * 18
        draw.ellipse((cx - 6, y + 28, cx + 6, y + 40), fill=col, outline=(20, 20, 20))
    draw.text((x + 8, y + h - 16), label, fill=(220, 220, 220))


def build(sc):
    img = Image.new("RGB", (W, H), (24, 26, 36))
    d = ImageDraw.Draw(img)
    d.text((24, 12), "SIMULATED BOARD · 合成模拟对局截图（非真实客户端）", fill=(180, 160, 120))

    hx0, hy0, hx1, hy1 = HERO_BOX
    d.rectangle(HERO_BOX, outline=C_BORDER, width=2, fill=(40, 44, 60))
    pip_row(d, hx0 + 14, hy0 + 20, sc["opp_hp"], C_HP, r=7, gap=13)
    pip_row(d, hx0 + 14, hy0 + 46, sc["opp_armor"], C_ARMOR, r=7, gap=13)
    pip_row(d, hx0 + 14, hy0 + 72, sc["opp_mana"], C_MANA, r=7, gap=13)
    d.text((hx0 + 14, hy0 + 100), sc["opp_hero"], fill=(220, 220, 220))
    hero_col = CLASS_COLORS.get(sc["opp_class"], (200, 200, 200))
    d.ellipse((hx1 - 40, hy0 + 12, hx1 - 10, hy0 + 48), fill=hero_col, outline=(20, 20, 20))

    for i in range(sc["opp_secrets"]):
        cx = SECRET_BOX[0] + 20 + i * 34
        d.ellipse((cx - 10, SECRET_BOX[1] + 4, cx + 10, SECRET_BOX[3] - 4),
                  fill=C_SECRET, outline=(20, 20, 20))

    for slot, m in zip(OPP_SLOTS, sc["opp_board"]):
        if m is None:
            continue
        draw_minion(d, slot, m, m.get("keywords", [""])[0])

    tick_x = HISTORY_BOX[0]
    for i in range(sc["history"]):
        d.rectangle((tick_x + i * 18, HISTORY_BOX[1] + 6, tick_x + i * 18 + 8, HISTORY_BOX[3] - 6),
                    fill=C_TICK)

    if sc.get("discovery"):
        x0, y0, x1, y1 = DISCOVER_BOX
        dash = 14
        for x in range(x0, x1, dash * 2):
            d.rectangle((x, y0, min(x + dash, x1), y0 + 4), fill=C_FRAME)
            d.rectangle((x, y1 - 4, min(x + dash, x1), y1), fill=C_FRAME)
        for y in range(y0, y1, dash * 2):
            d.rectangle((x0, y, x0 + 4, min(y + dash, y1)), fill=C_FRAME)
            d.rectangle((x1 - 4, y, x1, min(y + dash, y1)), fill=C_FRAME)
        d.text((x0 + 30, y0 + 90), "DISCOVER 发现", fill=C_FRAME)

    if sc.get("location"):
        d.rectangle(LOCATION_BOX, outline=C_LOCATION, width=2, fill=(50, 40, 64))
        d.text((LOCATION_BOX[0] + 10, LOCATION_BOX[1] + 22), "地标", fill=C_LOCATION)
    if sc.get("weapon"):
        d.rectangle(WEAPON_BOX, outline=C_WEAPON, width=2, fill=(54, 46, 32))
        d.text((WEAPON_BOX[0] + 10, WEAPON_BOX[1] + 22), "武器", fill=C_WEAPON)

    for slot, c in zip(HAND_SLOTS, sc["hand"]):
        if c is None:
            continue
        x, y, w, h = slot
        d.rectangle((x, y, x + w, y + h), outline=C_BORDER, width=2, fill=(34, 38, 52))
        d.text((x + 10, y + 10), c, fill=(220, 220, 220))

    pip_row(d, 24, 580, sc["hand_count"], C_MANA, r=6, gap=13)
    pip_row(d, 1060, 580, sc["deck_count"], C_ARMOR, r=6, gap=12)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    truth = {}
    for name, sc in SCENARIOS.items():
        img = build(sc)
        path = os.path.join(args.out, f"{name}.png")
        img.save(path, "PNG")
        truth[name] = {
            "image": os.path.relpath(path, args.out),
            "simulated": True,
            "note": "合成模拟棋盘截图，仅用于本地练习/复盘演示，非真实客户端画面。",
            "opp_class": sc["opp_class"], "opp_hp": sc["opp_hp"], "opp_armor": sc["opp_armor"],
            "opp_mana": sc["opp_mana"], "opp_secrets": sc["opp_secrets"],
            "history": sc["history"], "discovery": sc["discovery"],
            "hand_count": sc["hand_count"], "deck_count": sc["deck_count"],
            "board": [None if m is None else {"atk": m["atk"], "hp": m["hp"], "keywords": m.get("keywords", [])}
                      for m in sc["opp_board"]],
            "location": sc["location"], "weapon": sc["weapon"],
        }
    with open(os.path.join(args.out, "truth.json"), "w", encoding="utf-8") as f:
        json.dump(truth, f, ensure_ascii=False, indent=2)
    print(json.dumps({"frames": list(truth.keys()), "dir": args.out, "simulated": True}, ensure_ascii=False))


if __name__ == "__main__":
    main()
