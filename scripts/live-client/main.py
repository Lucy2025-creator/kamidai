"""
main.py — v69 live-client 流水线入口（PoC 骨架）

流程：采集 → 定位 ROI → 卡面哈希识别 → 数字 OCR（未接入时返回 None）
     → 状态 JSON →（可选）决策干跑

用法示例：
  # 离线帧识别（不连游戏）
  python main.py --frame path/to/frame.png --out output/

  # 实时抓屏识别（需桌面会话；mss 未安装时走 Pillow ImageGrab 兜底）
  python main.py --out output/

  # 识别后调 Node 适配器干跑决策，落盘动作 JSON
  python main.py --frame frame.png --out output/ --plan

合规：仅本地单人 / 练习 / 好友模式；禁止排位天梯等在线对战（见设计文档第 7 节）。
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))

from capture import Capture
from locate import LayoutLocator
from carddb import CardArtDB
from ocr import DigitReader
from state_model import VisionState, VisionPlayer, VisionHandCard, VisionMinion, to_engine_state

ART_DIR = REPO / "public" / "v5" / "cardart-hd"
INDEX_JSON = ART_DIR / "index.json"
NODE_FALLBACK = r"C:\Users\Admir\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node\node.exe"


def resolve_node() -> str:
    env = os.environ.get("KAMIDAI_NODE")
    if env and Path(env).exists():
        return env
    # 优先 PATH 上的 node
    from shutil import which
    return which("node") or NODE_FALLBACK


def build_vision_state(frame: np.ndarray, db: CardArtDB, hand_count: int,
                        board_count: int, limit: int | None) -> VisionState:
    locator = LayoutLocator()
    slots = locator.locate(frame)

    reader = DigitReader()
    hand_boxes = locator.split_slot(slots["player_hand"], hand_count)
    board_boxes = locator.split_slot(slots["player_board"], board_count)

    hand: list[VisionHandCard] = []
    for box in hand_boxes:
        crop = locator.crop(frame, box)
        match = db.identify_frame(crop, max_candidates=limit)
        cost = reader.read_number(crop).value
        hand.append(VisionHandCard(cardId=match.cardId, cost=cost))

    board: list[VisionMinion] = []
    for idx, box in enumerate(board_boxes):
        crop = locator.crop(frame, box)
        match = db.identify_frame(crop, max_candidates=limit)
        # 攻/血 OCR 在 PoC 未接入；占位 None，由状态层保守处理
        board.append(VisionMinion(cardId=match.cardId, atk=None, hp=None, uid=idx + 1))

    player = VisionPlayer(
        heroId="unknown", hp=None, mana=0, maxMana=0,
        hand=hand, board=board, deckCount=0,
    )
    enemy = VisionPlayer(heroId="unknown", hp=None, hand=[], board=[], deckCount=0)
    return VisionState(active="player", turn=0, players={"player": player, "enemy": enemy},
                       meta={"locator": "reference-1920x1080", "ocr": reader.backend})


def plan_action(state_path: Path) -> dict:
    node = resolve_node()
    proc = subprocess.run(
        [node, str(HERE / "adapter.mjs"), str(state_path)],
        capture_output=True, text=True, check=True,
    )
    return json.loads(proc.stdout)


def main() -> int:
    ap = argparse.ArgumentParser(description="v69 live-client vision PoC pipeline")
    ap.add_argument("--frame", help="离线帧图片路径；省略则实时抓屏")
    ap.add_argument("--out", default=str(HERE / "output"), help="输出目录")
    ap.add_argument("--plan", action="store_true", help="干跑决策并落盘动作 JSON")
    ap.add_argument("--hand", type=int, default=0, help="手牌数量（离线帧布局）")
    ap.add_argument("--board", type=int, default=0, help="己方场面随从数量")
    ap.add_argument("--limit", type=int, default=None, help="卡库参与比对的条数上限（自测提速）")
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.frame:
        import cv2
        frame = cv2.imread(args.frame)
        if frame is None:
            print(f"[error] 无法读取帧: {args.frame}", file=sys.stderr)
            return 1
    else:
        frame = Capture().grab()

    db = CardArtDB(str(ART_DIR), str(INDEX_JSON))
    vs = build_vision_state(frame, db, args.hand, args.board, args.limit)
    state = to_engine_state(vs)

    state_path = out_dir / "state.json"
    state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[ok] 状态 JSON: {state_path}")

    if args.plan:
        action = plan_action(state_path)
        action_path = out_dir / "action.json"
        action_path.write_text(json.dumps(action, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[ok] 动作 JSON: {action_path}  -> {json.dumps(action, ensure_ascii=False)}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
