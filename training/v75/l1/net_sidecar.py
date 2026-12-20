"""KAMIDAI v7.6 · L1 评测 14M 权重侧车（常驻加载，stdin/stdout 逐决策前向）。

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

隐藏信息合规：请求里对手手牌只给 handCount，不传对手手牌内容；本侧车不读取任何 truth。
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

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from training.v75.net import data as D  # noqa: E402
from training.v75.net import model as M  # noqa: E402
from training.v75.net import vocab as V  # noqa: E402
from training.v75.scaling.model14m import V75PlusNet  # noqa: E402


FLAGS = V.FLAG_KEYS


def _flags(b: dict) -> List[int]:
    return [int(bool(b.get(k, False))) for k in FLAGS]


class Sidecar:
    def __init__(self, weights: Path, device: str):
        self.vocab = M.load_vocab()
        self.dev = torch.device(device)
        ck = torch.load(weights, map_location=self.dev, weights_only=False)
        n_decks = len(ck.get("decks") or [])
        self.model = V75PlusNet(self.vocab, n_decks).to(self.dev)
        self.model.load_state_dict(ck["stateDict"])
        self.model.eval()
        self.decks = ck.get("decks") or []
        self.weights = str(weights)
        self.deck_to_idx = {d: i for i, d in enumerate(self.decks)}

    def _cid(self, cid):
        if cid == "HERO":
            return V.HERO_ID
        return V.lookup(cid, self.vocab["idToIdx"])

    def build_item(self, req: dict) -> Dict:
        me, foe = req["self"], req["foe"]
        # 复用 data.py 的观测→示例口径（value/foeDeck 在推理时不参与动作打分）
        row = {
            "gameId": req.get("id", ""),
            "turn": int(req.get("turn", 0)),
            "playerSide": req.get("side", "player"),
            "ourClass": req.get("ourClass", ""),
            "oppClass": req.get("oppClass", ""),
            "winnerSide": None,
            "obs": {"self": me, "opponent": foe},
            "legalActions": req.get("actions", []),
            "actionIndex": 0,
        }
        ex = D.row_to_example(row)
        if ex is None:
            raise ValueError("row_to_example 返回空（无合法动作）")
        me, foe = ex["self"], ex["foe"]

        def ent(b):
            return [[self._cid(x[0]), x[1], x[2], *x[3:]] for x in b]

        hand = [[self._cid(h[0]), h[1], h[2], h[3], h[4]] for h in me["hand"]]
        played = [self._cid(c) for c in me["played"]]
        actions = [[a[0], self._cid(a[1]), self._cid(a[2])] for a in ex["actions"]]

        hero = np.array([
            me["hp"] / 30, me["armor"] / 15, me["mana"] / 10, me["baseMana"] / 10,
            me["fatigue"] / 10, me["handCount"] / 10, me["deckCount"] / 30,
            me["secretCount"] / 5, foe["hp"] / 30, foe["armor"] / 15,
            foe["handCount"] / 10, foe["deckCount"] / 30, foe["secretCount"] / 5,
            me["wAtk"] / 5, me["wDur"] / 5, foe["wAtk"] / 5, foe["wDur"] / 5,
            ex["turn"] / 30, ex["side"],
        ], dtype=np.float32)

        return {
            "selfBoard": ent(me["board"]), "foeBoard": ent(foe["board"]),
            "hand": hand, "played": played, "actions": actions,
            "hero": hero, "actIdx": ex["actIdx"], "value": ex["value"],
            "foeDeck": self.deck_to_idx.get(ex["foeDeck"], 0),
            "bag": np.zeros(self.vocab["V"], dtype=np.float32),
            "base20": D.baseline_features(ex), "gid": ex["gid"],
            "_raw_actions": req.get("actions", []),
        }

    @torch.no_grad()
    def decide(self, req: dict) -> dict:
        item = self.build_item(req)
        raw_actions = item.pop("_raw_actions")
        batch = D.collate([item])
        batch = {k: (v.to(self.dev) if torch.is_tensor(v) else v) for k, v in batch.items()}
        out = self.model(batch)
        logits = out["policyLogits"][0]
        mask = batch["actMask"][0].bool()
        logits = logits.masked_fill(~mask, -1e9)
        probs = torch.softmax(logits, dim=-1)
        order = torch.argsort(probs, descending=True)
        k = min(5, order.numel())
        top = []
        for j in range(k):
            ai = int(order[j])
            ra = raw_actions[ai] if ai < len(raw_actions) else {}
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
                     "nDecks": len(sc.decks), "tag": args.tag}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            res = sc.decide(req)
            res["id"] = req.get("id")
        except Exception as e:  # 侧车不崩，错误回传由编排侧兜底
            res = {"id": (json.loads(line).get("id") if line else None),
                   "error": f"{type(e).__name__}: {e}"}
        print(json.dumps(res, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
