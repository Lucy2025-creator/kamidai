"""
test_poc.py — v69 live-client PoC 模块自测

不依赖真实游戏客户端：
  1. 从本地 2506 张 HD 卡面取 3 张，合成一张 1920×1080 棋盘帧；
  2. 定位 ROI → 裁剪 → 卡面哈希识别，校验是否还原出源卡 ID；
  3. 组装 VisionState → 转引擎同构 JSON，校验关键字段；
  4. 调 Node 适配器（expertChooseAction）干跑决策，校验动作类型合法；
  5. 落盘自测状态 / 动作 JSON 与统计结果。

运行：
  python test_poc.py
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))

from locate import LayoutLocator
from carddb import CardArtDB
from state_model import (
    VisionState, VisionPlayer, VisionHandCard, VisionMinion, to_engine_state,
)

ART_DIR = REPO / "public" / "v5" / "cardart-hd"
INDEX_JSON = ART_DIR / "index.json"
OUT_DIR = HERE / "output"
NODE_FALLBACK = r"C:\Users\Admir\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node\node.exe"

VALID_ACTIONS = {"play", "trade", "forge", "heroPower", "location", "attack", "end"}


def resolve_node() -> str:
    env = os.environ.get("KAMIDAI_NODE")
    if env and Path(env).exists():
        return env
    from shutil import which
    return which("node") or NODE_FALLBACK


def make_synthetic_frame(hand_src: Image.Image, board_src: list[Image.Image]) -> np.ndarray:
    frame = np.full((1080, 1920, 3), 38, dtype=np.uint8)  # 深灰底
    locator = LayoutLocator()
    slots = locator.locate(frame)

    hand_boxes = locator.split_slot(slots["player_hand"], 1)
    board_boxes = locator.split_slot(slots["player_board"], len(board_src))

    def paste(img: Image.Image, box) -> None:
        x1, y1, x2, y2 = box
        resized = img.convert("RGB").resize((x2 - x1, y2 - y1))
        frame[y1:y2, x1:x2] = np.asarray(resized)[:, :, ::-1]

    paste(hand_src, hand_boxes[0])
    for img, box in zip(board_src, board_boxes):
        paste(img, box)
    return frame


def main() -> int:
    results: dict = {"checks": [], "passed": 0, "failed": 0}

    def check(name: str, ok: bool, detail: str = "") -> None:
        results["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
        if ok:
            results["passed"] += 1
        else:
            results["failed"] += 1

    # 1) 图库可用性
    check("art-dir-exists", ART_DIR.is_dir() and INDEX_JSON.is_file())
    db = CardArtDB(str(ART_DIR), str(INDEX_JSON))
    check("card-index-count", len(db.ids) >= 2500, f"ids={len(db.ids)}")

    # 2) 合成帧 + 识别
    src_ids = db.ids[:3]
    src_imgs = [Image.open(ART_DIR / f"{cid}.webp").convert("RGB") for cid in src_ids]
    frame = make_synthetic_frame(src_imgs[0], [src_imgs[1], src_imgs[2]])

    locator = LayoutLocator()
    slots = locator.locate(frame)
    hand_boxes = locator.split_slot(slots["player_hand"], 1)
    board_boxes = locator.split_slot(slots["player_board"], 2)

    hand_crop = locator.crop(frame, hand_boxes[0])
    board_crops = [locator.crop(frame, b) for b in board_boxes]

    hand_match = db.identify_frame(hand_crop)
    board_matches = [db.identify_frame(c) for c in board_crops]

    check("hand-card-identified", hand_match.cardId == src_ids[0],
          f"got={hand_match.cardId} expect={src_ids[0]} dist={hand_match.distance}")
    for i, (m, expect) in enumerate(zip(board_matches, src_ids[1:])):
        check(f"board-card-{i}-identified", m.cardId == expect,
              f"got={m.cardId} expect={expect} dist={m.distance}")

    # 3) 状态映射
    vs = VisionState(
        active="player", turn=1,
        players={
            "player": VisionPlayer(
                heroId="blade", hp=30, armor=0, mana=3, maxMana=3,
                hand=[VisionHandCard(cardId=src_ids[0], cost=3)],
                board=[
                    VisionMinion(cardId=src_ids[1], atk=3, hp=4, kw=["taunt"], uid=1),
                    VisionMinion(cardId=src_ids[2], atk=2, hp=3, kw=[], uid=2),
                ],
                deckCount=23,
            ),
            "enemy": VisionPlayer(
                heroId="shrine", hp=28, armor=0, mana=2, maxMana=2,
                hand=[],
                board=[VisionMinion(cardId=src_ids[0], atk=2, hp=2, kw=[], uid=1)],
                deckCount=26,
            ),
        },
        meta={"poc": True},
    )
    state = to_engine_state(vs)
    p = state["players"]["player"]
    check("state-hand-mapped", len(p["hand"]) == 1 and p["hand"][0]["cardId"] == src_ids[0])
    check("state-board-mapped", len(p["board"]) == 2 and p["board"][0]["atk"] == 3)
    check("state-hero-hp", p["hp"] == 30 and state["players"]["enemy"]["hp"] == 28)
    check("state-deck-count", len(p["deck"]) == 23 and len(state["players"]["enemy"]["deck"]) == 26)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    state_path = OUT_DIR / "self-test-state.json"
    state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")

    # 4) Node 适配器干跑决策
    node = resolve_node()
    check("node-resolved", Path(node).exists(), node)
    action: dict = {}
    try:
        proc = subprocess.run(
            [node, str(HERE / "adapter.mjs"), str(state_path)],
            capture_output=True, text=True, check=True,
        )
        action = json.loads(proc.stdout)
        check("adapter-action-type", action.get("type") in VALID_ACTIONS,
              f"action={json.dumps(action, ensure_ascii=False)}")
    except Exception as exc:  # noqa: BLE001
        check("adapter-action-type", False, f"exception={exc!r}")

    action_path = OUT_DIR / "self-test-action.json"
    action_path.write_text(json.dumps(action, ensure_ascii=False, indent=2), encoding="utf-8")

    # 5) 汇总
    results["action"] = action
    results["statePath"] = str(state_path)
    results["actionPath"] = str(action_path)
    summary_path = OUT_DIR / "self-test-results.json"
    summary_path.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=== v69 live-client PoC 自测结果 ===")
    for c in results["checks"]:
        mark = "PASS" if c["ok"] else "FAIL"
        print(f"[{mark}] {c['name']}  {c['detail']}")
    print(f"\n通过 {results['passed']} / {results['passed'] + results['failed']}")
    print(f"状态 JSON: {state_path}")
    print(f"动作 JSON: {action_path}")
    print(f"汇总: {summary_path}")

    return 0 if results["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
