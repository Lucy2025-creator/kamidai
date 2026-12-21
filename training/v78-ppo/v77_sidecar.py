"""KAMIDAI v7.8 · V77Net(11.1M) 侧车（只读复用 v77 模型/编码，兼容既有 checkpoint 架构）。

背景：既有 v77 checkpoint（weights-v77-full-best.pt / hp-rl-iter2-best.pt 等）按 HEAD 架构
训练：全局 16 维、动作类型 9 个、职业 13、卡牌词表 V=8405。工作区 model_v77.py/encoding.py
由另一重建 agent 正在加宽（全局 20 维、动作类型 10），strict 加载会在 state_cls / type_emb
尺寸不符。本侧车**不改动任何共享文件**：实例化模型后把这两层重建到 checkpoint 尺寸，按形状
兼容复制权重；前向前把全局标量切片回 16 维，使 checkpoint 按其训练口径推理。

协议（与 v77 l1_sidecar 对齐）：
  输入每行 JSON：
    { id, turn, side, ourClass, oppClass,
      self: {公开观测}, foe: {对手公开观测(仅张数/明面场面)},
      actions: [{type, sourceId, targetId}] }
  输出每行 JSON：
    { id, actionIndex, value, top: [{actionIndex,type,sourceId,targetId,prob}], error? }

隐藏信息合规：只传己方手牌 + 公开场面；对手侧不传手牌内容；不读取 truth。仅推理，不训练、不写权重。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch
import torch.nn as nn

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net, load_compatible  # noqa: E402

# HEAD 训练口径：动作类型 9 个（工作区编码在末尾追加了 ACTIVATE_LOCATION，checkpoint 无该槽）。
HEAD_ACTION_TYPES = [
    "END_TURN", "HERO_POWER", "MINION_ATTACK", "HERO_ATTACK",
    "PLAY_CARD", "CHOOSE", "TRADE_CARD", "ACTIVATE_OLD_GOD", "OTHER",
]
HEAD_GLOBAL_DIM = 16  # HEAD 全局标量维数（工作区已扩到 20）


def _to_arr(ex: Dict) -> Dict[str, np.ndarray]:
    arr: Dict[str, np.ndarray] = {}
    for k in SHARD_KEYS:
        v = ex[k]
        if isinstance(v, str):
            arr[k] = np.array([v])
        elif np.ndim(v) == 0:
            arr[k] = np.array([v])
        else:
            arr[k] = np.asarray(v)[None, ...]
    return arr


class V77Sidecar:
    def __init__(self, weights: Path, device: str):
        self.vocab = load_vocab()
        # 兼容 checkpoint：动作类型回退到 HEAD 9 槽，避免 type_emb 多出一行。
        self.vocab["actionTypes"] = list(HEAD_ACTION_TYPES)
        self.dev = torch.device(device)

        ck = torch.load(weights, map_location=self.dev, weights_only=False)
        n_decks = len(ck.get("decks") or [])
        self.model = V77Net(self.vocab, n_decks, dropout=0.0).to(self.dev)

        # 把 state_cls 重建到 checkpoint 输入宽（HEAD_GLOBAL_DIM + 2*32），再复制权重。
        old = self.model.state_cls
        self.model.state_cls = nn.Linear(HEAD_GLOBAL_DIM + 2 * 32, old.out_features).to(self.dev)

        rep = load_compatible(self.model, ck["stateDict"])
        self.loaded = rep["loaded"]
        self.skipped = rep["skipped"]
        self.missing = rep["missing"]
        if rep["missing"]:
            raise RuntimeError(f"checkpoint 缺权重: {rep['missing'][:8]}")

        self.model.eval()
        self.decks = ck.get("decks") or []
        self.weights = str(weights)
        self.n_decks = n_decks

    @torch.no_grad()
    def decide(self, req: dict) -> dict:
        me = dict(req.get("self") or {})
        foe = dict(req.get("foe") or req.get("opponent") or {})
        me["heroClass"] = req.get("ourClass") or me.get("heroClass") or ""
        foe["heroClass"] = req.get("oppClass") or foe.get("heroClass") or ""
        game = {"ourClass": req.get("ourClass", ""), "oppClass": req.get("oppClass", "")}
        row = {
            "gameId": str(req.get("id", "")),
            "turn": int(req.get("turn", 0)),
            "playerSide": req.get("side", "player"),
            "ourClass": game["ourClass"],
            "oppClass": game["oppClass"],
            "winnerSide": None,
            "obs": {"self": me, "opponent": foe},
            "legalActions": req.get("actions", []),
            "actionIndex": 0,
        }
        ex = encode_row(row, game, self.vocab)
        if ex is None:
            raise ValueError("encode_row 返回空（无合法动作 / 动作越界）")
        arr = _to_arr(ex)
        batch = make_batch(arr, np.array([0]), self.dev)
        # 兼容 checkpoint：全局标量切片回 HEAD 16 维（工作区多出的武器攻/耐尾段丢弃）。
        batch["global"] = batch["global"][:, :HEAD_GLOBAL_DIM]

        out = self.model(batch)
        logits = out["policyLogits"][0].float()
        mask = batch["actMask"][0].bool()
        logits = logits.masked_fill(~mask, -1e9)
        probs = torch.softmax(logits, dim=-1)
        order = torch.argsort(probs, descending=True)
        top = []
        raw = req.get("actions", [])
        for j in range(min(5, order.numel())):
            ai = int(order[j])
            ra = raw[ai] if ai < len(raw) else {}
            top.append({
                "actionIndex": ai,
                "type": ra.get("type"), "sourceId": ra.get("sourceId"),
                "targetId": ra.get("targetId"), "prob": round(float(probs[ai]), 4),
            })
        ai = int(order[0])
        return {"actionIndex": ai, "value": round(float(out["value"][0]), 4), "top": top}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", required=True)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--tag", default="")
    ap.add_argument("--vram-frac", type=float, default=0.0)
    ap.add_argument("--threads", type=int, default=2)
    args = ap.parse_args()

    torch.set_num_threads(args.threads)
    device = "cuda" if (args.device == "auto" and torch.cuda.is_available()) else (
        "cpu" if args.device == "auto" else args.device)
    if device == "cuda" and args.vram_frac > 0:
        torch.cuda.set_per_process_memory_fraction(args.vram_frac)
    sc = V77Sidecar(Path(args.weights), device)
    print(json.dumps({"ready": True, "weights": sc.weights, "device": device,
                      "nDecks": sc.n_decks, "tag": args.tag,
                      "skipped": sc.skipped, "missing": sc.missing}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            res = sc.decide(req)
            res["id"] = req.get("id")
        except Exception as e:
            try:
                rid = json.loads(line).get("id")
            except Exception:
                rid = None
            res = {"id": rid, "error": f"{type(e).__name__}: {e}"}
        print(json.dumps(res, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
