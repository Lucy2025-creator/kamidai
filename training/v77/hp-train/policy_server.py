"""KAMIDAI v7.7 · V77 权重最小 policy server（常驻 stdin/stdout JSONL，供宿主闭环调用）。

请求（每行一条）：
  { "id": str, "turn": int, "side": "player"|"opponent",
    "self": { ...公开观测... }, "opponent": { ...公开观测... },
    "actions": [ {type, sourceId, targetId, ...} ],
    "ourClass": str, "oppClass": str }

响应（每行一条）：
  { "id", "actionIndex", "value", "top": [ {actionIndex, type, sourceId, targetId, prob} ], "error"? }

合规：只读公开观测；不读取对手手牌/牌库/奥秘身份；不读取 truth。仅推理，不训练、不写权重。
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
sys.path.insert(0, str(Path(__file__).resolve().parent))
from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import make_batch  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402
import hp_adapter as ha  # noqa: E402
from common import normalize_legal, normalize_obs  # noqa: E402


class PolicyServer:
    def __init__(self, weights: Path, device: str):
        self.vocab = ha.build_extended_vocab()
        self.dev = torch.device(device)
        ck = torch.load(weights, map_location=self.dev, weights_only=False)
        n_decks = len(ck.get("decks") or self.vocab["classes"])
        self.model = V77Net(self.vocab, n_decks).to(self.dev)
        ha.load_compatible(self.model, ck)
        self.model.eval()
        self.decks = ck.get("decks") or list(self.vocab["classes"])
        self.weights = str(weights)

    def decide(self, req: Dict[str, object]) -> Dict[str, object]:
        # normalize_obs 期望 {self, opponent} 包装；宿主把侧别字典分别放在 self/opponent，
        # 这里先包一层再归一化，避免己方手牌/场面/已打出被当成空侧清空（train/serve 对齐修复）。
        raw = {"self": req.get("self", {}) or {},
               "opponent": req.get("opponent", req.get("foe", {})) or {}}
        obs = normalize_obs(raw)
        legal = normalize_legal(req.get("actions", []) or [])
        our_cls = req.get("ourClass") or obs["self"]["heroClass"] or "OTHER"
        opp_cls = req.get("oppClass") or obs["opponent"]["heroClass"] or "OTHER"
        row = {
            "gameId": str(req.get("id", "")),
            "turn": int(req.get("turn", 0)),
            "playerSide": req.get("side", "player"),
            "obs": obs,
            "legalActions": legal,
            "actionIndex": 0,
        }
        game = {"winnerSide": None, "ourClass": our_cls, "oppClass": opp_cls}
        ex = encode_row(row, game, self.vocab)
        if ex is None:
            raise ValueError("encode_row 返回空（无合法动作）")

        arr: Dict[str, np.ndarray] = {}
        for k, v in ex.items():
            if k == "gid":
                arr[k] = np.array([v], dtype=object)
            elif isinstance(v, np.ndarray):
                arr[k] = np.stack([v], axis=0)
            else:
                arr[k] = np.asarray([v])
        batch = make_batch(arr, np.array([0]), self.dev)
        with torch.no_grad():
            out = self.model(batch)
        logits = out["policyLogits"][0].float()
        mask = batch["actMask"][0].bool()
        logits = logits.masked_fill(~mask, -1e9)
        probs = torch.softmax(logits, dim=-1)
        order = torch.argsort(probs, descending=True)
        k = min(5, order.numel())
        top = []
        for j in range(k):
            ai = int(order[j])
            ra = legal[ai] if ai < len(legal) else {}
            top.append({
                "actionIndex": ai,
                "type": ra.get("type"),
                "sourceId": ra.get("sourceId"),
                "targetId": ra.get("targetId"),
                "prob": round(float(probs[ai]), 4),
            })
        ai = int(order[0])
        return {
            "actionIndex": ai,
            "value": round(float(out["value"][0]), 4),
            "top": top,
        }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", required=True)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--tag", default="")
    a = ap.parse_args()

    torch.set_num_threads(2)
    server = PolicyServer(Path(a.weights), a.device)
    print(json.dumps({"ready": True, "weights": server.weights, "device": str(server.dev),
                      "nDecks": len(server.decks), "tag": a.tag}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            res = server.decide(req)
            res["id"] = req.get("id")
        except Exception as e:
            try:
                rid = json.loads(line).get("id")
            except Exception:
                rid = None
            res = {"id": rid, "error": f"{type(e).__name__}: {e}"}
        print(json.dumps(res, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
