# -*- coding: utf-8 -*-
"""
KAMIDAI v7.4 · 辅助面板 · 模拟对局截图生成器（只读演示用）

重要声明：本脚本生成的是**合成模拟棋盘截图**，用于端到端演示视觉识别 / 推理链路，
不冒充真实《炉石传说》客户端截图。真实客户端画面需按固定布局标定模板后再识别。

用法:
  python assistant/gen_sample.py --scenario trade --out assistant/samples/board-trade.png
  python assistant/gen_sample.py --scenario aggro --out assistant/samples/board-aggro.png

布局约定（与 recognize.py 保持一致；1280x720）:
  对手英雄面板: 顶部居中, 血量/护甲/法力以色点(pip)数量编码
  对手场面: 7 个随从槽位; 攻防以色点编码; 关键词以颜色标记点编码
  奥秘: 英雄旁法球行
  历史栏: 底部横条, 刻度数 = 历史事件条数
  发现框: 居中虚线矩形
  我方手牌: 底部一行牌块; 手牌数 / 牌库数以角标点编码
"""
import argparse
import json
import os
import sys

from PIL import Image, ImageDraw

W, H = 1280, 720

# 颜色标定（recognize.py 按距离阈值匹配）
C_HP = (210, 60, 60)        # 血量点 红
C_ARMOR = (80, 130, 230)    # 护甲点 蓝
C_MANA = (70, 150, 255)     # 法力点 青蓝
C_ATK = (230, 120, 40)      # 攻击力点 橙
C_BODY = (70, 170, 90)      # 生命值点 绿
C_BORDER = (180, 160, 110)  # 牌框
C_SECRET = (120, 200, 220)  # 奥秘法球
C_TICK = (150, 150, 160)    # 历史刻度
C_FRAME = (200, 190, 150)   # 发现框

# 职业色（英雄面板旁法球；recognize.py 按最近邻颜色分类）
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

# 关键词标记色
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


def pip_row(draw, x, y, n, color, r=6, gap=12):
    for i in range(n):
        cx = x + i * gap
        draw.ellipse((cx - r, y - r, cx + r, y + r), fill=color, outline=(20, 20, 20))


def draw_minion(draw, box, atk, hp, keywords, label):
    x, y, w, h = box
    draw.rectangle((x, y, x + w, y + h), outline=C_BORDER, width=3, fill=(38, 42, 56))
    # 攻击力点（左上）
    for i in range(atk):
        cx = x + 10 + i * 15
        draw.ellipse((cx - 6, y + 8, cx + 6, y + 20), fill=C_ATK, outline=(20, 20, 20))
    # 生命值点（右下）
    for i in range(hp):
        cx = x + w - 10 - i * 15
        draw.ellipse((cx - 6, y + h - 20, cx + 6, y + h - 8), fill=C_BODY, outline=(20, 20, 20))
    # 关键词标记点（顶边一排）
    for i, kw in enumerate(keywords):
        col = KW_COLORS.get(kw, (200, 200, 200))
        cx = x + 14 + i * 18
        draw.ellipse((cx - 6, y + 28, cx + 6, y + 40), fill=col, outline=(20, 20, 20))
    draw.text((x + 8, y + h - 16), label, fill=(220, 220, 220))


def build(scenario):
    img = Image.new("RGB", (W, H), (24, 26, 36))
    d = ImageDraw.Draw(img)

    # 顶部横幅：模拟截图水印
    d.text((24, 12), "SIMULATED BOARD · 合成模拟对局截图（非真实客户端）", fill=(180, 160, 120))

    # 对手英雄面板
    hx0, hy0, hx1, hy1 = HERO_BOX
    d.rectangle(HERO_BOX, outline=C_BORDER, width=2, fill=(40, 44, 60))
    pip_row(d, hx0 + 14, hy0 + 20, scenario["opp_hp"], C_HP, r=7, gap=13)
    pip_row(d, hx0 + 14, hy0 + 46, scenario["opp_armor"], C_ARMOR, r=7, gap=13)
    pip_row(d, hx0 + 14, hy0 + 72, scenario["opp_mana"], C_MANA, r=7, gap=13)
    d.text((hx0 + 14, hy0 + 100), scenario["opp_hero"], fill=(220, 220, 220))
    hero_col = CLASS_COLORS.get(scenario["opp_class"], (200, 200, 200))
    d.ellipse((hx1 - 40, hy0 + 12, hx1 - 10, hy0 + 48), fill=hero_col, outline=(20, 20, 20))

    # 奥秘法球
    for i in range(scenario["opp_secrets"]):
        cx = SECRET_BOX[0] + 20 + i * 34
        d.ellipse((cx - 10, SECRET_BOX[1] + 4, cx + 10, SECRET_BOX[3] - 4),
                  fill=C_SECRET, outline=(20, 20, 20))

    # 对手场面
    for slot, m in zip(OPP_SLOTS, scenario["opp_board"]):
        if m is None:
            continue
        draw_minion(d, slot, m["atk"], m["hp"], m.get("keywords", []), m["label"])

    # 历史栏刻度
    tick_x = HISTORY_BOX[0]
    for i in range(scenario["history"]):
        d.rectangle((tick_x + i * 18, HISTORY_BOX[1] + 6, tick_x + i * 18 + 8, HISTORY_BOX[3] - 6),
                    fill=C_TICK)

    # 发现框（虚线用分段矩形模拟）
    if scenario.get("discovery"):
        x0, y0, x1, y1 = DISCOVER_BOX
        dash = 14
        for x in range(x0, x1, dash * 2):
            d.rectangle((x, y0, min(x + dash, x1), y0 + 4), fill=C_FRAME)
            d.rectangle((x, y1 - 4, min(x + dash, x1), y1), fill=C_FRAME)
        for y in range(y0, y1, dash * 2):
            d.rectangle((x0, y, x0 + 4, min(y + dash, y1)), fill=C_FRAME)
            d.rectangle((x1 - 4, y, x1, min(y + dash, y1)), fill=C_FRAME)
        d.text((x0 + 30, y0 + 90), "DISCOVER 发现", fill=C_FRAME)

    # 我方手牌
    for slot, c in zip(HAND_SLOTS, scenario["hand"]):
        if c is None:
            continue
        x, y, w, h = slot
        d.rectangle((x, y, x + w, y + h), outline=C_BORDER, width=2, fill=(34, 38, 52))
        d.text((x + 10, y + 10), c["label"], fill=(220, 220, 220))
        d.text((x + 10, y + 44), f"{c['cost']}费", fill=C_MANA)

    # 手牌数 / 牌库数角标点
    pip_row(d, 24, 580, scenario["hand_count"], C_MANA, r=6, gap=13)
    pip_row(d, 1060, 580, scenario["deck_count"], C_ARMOR, r=6, gap=12)

    return img


SCENARIOS = {
    "trade": {
        "opp_hero": "Mage",
        "opp_class": "mage",
        "opp_hp": 18, "opp_armor": 4, "opp_mana": 7,
        "opp_secrets": 1,
        "opp_board": [
            {"atk": 4, "hp": 5, "keywords": ["taunt"], "label": "Taunt"},
            {"atk": 2, "hp": 2, "keywords": ["divineShield"], "label": "DS"},
            None, None, None, None, None,
        ],
        "history": 9,
        "discovery": False,
        "hand": [
            {"label": "Fireball", "cost": 4},
            {"label": "Frostbolt", "cost": 2},
            {"label": "Minion-A", "cost": 3},
            None, None, None, None,
        ],
        "hand_count": 3, "deck_count": 16,
    },
    "aggro": {
        "opp_hero": "Hunter",
        "opp_class": "hunter",
        "opp_hp": 10, "opp_armor": 0, "opp_mana": 5,
        "opp_secrets": 0,
        "opp_board": [
            {"atk": 3, "hp": 2, "keywords": ["rush"], "label": "Rush"},
            {"atk": 2, "hp": 1, "keywords": ["windfury"], "label": "WF"},
            {"atk": 1, "hp": 3, "keywords": ["stealth"], "label": "Stealth"},
            None, None, None, None,
        ],
        "history": 12,
        "discovery": True,
        "hand": [
            {"label": "Lethal", "cost": 5},
            {"label": "Minion-B", "cost": 4},
            {"label": "Spell-C", "cost": 1},
            None, None, None, None,
        ],
        "hand_count": 3, "deck_count": 12,
    },
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", choices=list(SCENARIOS), default="trade")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    img = build(SCENARIOS[args.scenario])
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    img.save(args.out, "PNG")
    meta = {"scenario": args.scenario, "image": args.out, "simulated": True,
            "note": "合成模拟棋盘截图，仅用于本地练习/复盘演示，非真实客户端画面。"}
    print(json.dumps(meta, ensure_ascii=False))


if __name__ == "__main__":
    main()
