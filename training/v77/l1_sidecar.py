"""KAMIDAI v7.7 · L1 评测 V77Net 侧车（常驻加载，stdin/stdout 逐决策前向）。

协议与 v75 `training/v75/l1/net_sidecar.py` 对齐，便于复用 `v76-l1-eval.mjs` 编排：
输入（每行一个 JSON 请求）：
  {
    "id": str, "turn": int, "side": "player"|"enemy",
    "self": {hp,armor,mana,baseMana,fatigue,handCount,deckCount,secretCount,
             wAtk,wDur, board:[{id,atk,hp,frozen,taunt,charge,rush,
             divineShield,lifesteal,windfury,stealth}],
             hand:[{id,cost,type,atk,health}], played:[cid]},
    "foe":  {hp,armor,mana,baseMana,handCount,deckCount,secretCount,wAtk,wDur,board:[...]},
    "actions": [{type, sourceId, targetId}],
    "ourClass": str, "oppClass": str
  }
输出（每行一个 JSON 响应）：
  {"id", "actionIndex", "value", "top": [{"type","sourceId","targetId","prob"}], "error"?}

隐藏信息合规：请求只给对手手牌张数，不传对手手牌内容；本侧车不读取任何 truth。
仅评测推理，不训练、不写权重。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402


def _to_arr(ex: Dict) -> Dict[str, np.ndarray]:
    """把单条编码结果组装成带 batch 维 1 的分片结构（供 make_batch 取 [0]）。"""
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


class Sidecar:
    def __init__(self, weights: Path, device: str):
        self.vocab = load_vocab()
        self.dev = torch.device(device)
        ck = torch.load(weights, map_location=self.dev, weights_only=False)
        n_decks = len(ck.get("decks") or [])
        self.model = V77Net(self.vocab, n_decks, dropout=0.0).to(self.dev)
        self.model.load_state_dict(ck["stateDict"])
        self.model.eval()
        self.decks = ck.get("decks") or []
        self.weights = str(weights)
        self.n_decks = n_decks

    def build_item(self, req: dict) -> Dict:
        me, foe = dict(req["self"]), dict(req["foe"])
        # 与训练编码对齐：职业走 obs.self.heroClass 通道；JS 桥把真实 heroId 放在 ourClass/oppClass。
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
        return _to_arr(ex)

    @torch.no_grad()
    def decide(self, req: dict) -> dict:
        arr = self.build_item(req)
        sel = np.array([0])
        batch = make_batch(arr, sel, self.dev)
        out = self.model(batch)
        logits = out["policyLogits"][0].float()
        mask = batch["actMask"][0].bool()
        logits = logits.masked_fill(~mask, -1e9)
        probs = torch.softmax(logits, dim=-1)
        order = torch.argsort(probs, descending=True)
        top = []
        raw = req.get("actions", [])
        k = min(5, order.numel())
        for j in range(k):
            ai = int(order[j])
            ra = raw[ai] if ai < len(raw) else {}
            top.append({
                "actionIndex": ai,
                "type": ra.get("type"), "sourceId": ra.get("sourceId"),
                "targetId": ra.get("targetId"), "prob": round(float(probs[ai]), 4),
            })
        ai = int(order[0])
        return {
            "actionIndex": ai,
            "value": round(float(out["value"][0]), 4),
            "top": top,
        }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", required=True)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--tag", default="")
    ap.add_argument("--vram-frac", type=float, default=0.0,
                    help="CUDA 单进程显存上限（占总显存比例，0=不限制）；与主训练共用 GPU 时建议 ≤0.25")
    args = ap.parse_args()

    device = "cuda" if (args.device == "auto" and torch.cuda.is_available()) else (
        "cpu" if args.device == "auto" else args.device)
    if device == "cuda" and args.vram_frac > 0:
        torch.cuda.set_per_process_memory_fraction(args.vram_frac)
    sc = Sidecar(Path(args.weights), device)
    print(json.dumps({"ready": True, "weights": sc.weights, "device": device,
                     "nDecks": sc.n_decks, "tag": args.tag}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            res = sc.decide(req)
            res["id"] = req.get("id")
        except Exception as e:  # 侧车不崩，错误回传由编排侧兜底
            try:
                rid = json.loads(line).get("id")
            except Exception:
                rid = None
            res = {"id": rid, "error": f"{type(e).__name__}: {e}"}
        print(json.dumps(res, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
