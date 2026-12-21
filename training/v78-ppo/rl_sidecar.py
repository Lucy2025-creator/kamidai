"""KAMIDAI v7.8 · V77Net on-policy RL 侧车（常驻 stdin/stdout JSONL）。

与 v77 `encoding.py`/`dataset.py`/`model_v77.py` 只读复用；加载 `weights-v78-full-best.pt`
（新架构：global 20、type_emb 10 槽，strict 加载）。

每条决策返回：被选动作下标、**old-logp**、价值预测、策略熵、top-k，供 PPO/AWR 采集。

协议（输入每行 JSON）：
  { id, turn, side, ourClass, oppClass, self, foe, actions:[{type,sourceId,targetId}],
    sample?:bool, temperature?:number }
响应：
  { id, actionIndex, oldLogp, value, entropy, top:[{actionIndex,type,sourceId,targetId,prob}], error? }

隐藏信息合规：只传己方手牌 + 公开场面；对手侧仅张数/明面场面；不读取 truth。仅推理，不训练、不写权重。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Dict

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402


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


class RLSidecar:
    def __init__(self, weights: Path, device: str, seed: int):
        self.vocab = load_vocab()
        self.dev = torch.device(device)
        ck = torch.load(weights, map_location=self.dev, weights_only=False)
        n_decks = len(ck.get("decks") or [])
        if n_decks <= 1:
            # candidate 快照可能未回写 decks；从 deck_head 权重形状反推职业数，保证 strict 加载
            sd = ck.get("stateDict") or {}
            dh = sd.get("deck_head.weight")
            if dh is not None:
                n_decks = int(dh.shape[0])
        self.model = V77Net(self.vocab, n_decks, dropout=0.0).to(self.dev)
        res = self.model.load_state_dict(ck["stateDict"])
        if res.missing_keys or res.unexpected_keys:
            raise RuntimeError(f"checkpoint 加载不一致 missing={res.missing_keys} unexpected={res.unexpected_keys}")
        self.model.eval()
        self.decks = ck.get("decks") or []
        self.weights = str(weights)
        self.n_decks = n_decks
        self.gen = torch.Generator(device=self.dev)
        self.gen.manual_seed(seed)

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

        out = self.model(batch)
        logits = out["policyLogits"][0].float()
        mask = batch["actMask"][0].bool()
        logits = logits.masked_fill(~mask, -1e9)
        temp = float(req.get("temperature", 1.0) or 1.0)
        if temp != 1.0:
            logits = logits / temp
        logp = F.log_softmax(logits, dim=-1)
        probs = logp.exp()
        ent = -(probs[mask] * logp[mask]).sum()

        sample = bool(req.get("sample", True))
        raw = req.get("actions", [])
        if sample:
            ai = int(torch.multinomial(probs, 1, generator=self.gen).item())
        else:
            ai = int(probs.argmax().item())
        ai = min(ai, len(raw) - 1)
        old_logp = float(logp[ai].item())

        order = torch.argsort(probs, descending=True)
        top = []
        for j in range(min(5, order.numel())):
            k = int(order[j])
            ra = raw[k] if k < len(raw) else {}
            top.append({"actionIndex": k, "type": ra.get("type"), "sourceId": ra.get("sourceId"),
                        "targetId": ra.get("targetId"), "prob": round(float(probs[k]), 4)})
        return {
            "actionIndex": ai,
            "oldLogp": round(old_logp, 6),
            "value": round(float(out["value"][0]), 4),
            "entropy": round(float(ent), 6),
            "top": top,
        }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", required=True)
    ap.add_argument("--device", default="cuda")
    ap.add_argument("--tag", default="")
    ap.add_argument("--vram-frac", type=float, default=0.25)
    ap.add_argument("--seed", type=int, default=771201)
    ap.add_argument("--threads", type=int, default=2)
    args = ap.parse_args()

    torch.set_num_threads(args.threads)
    device = "cuda" if (args.device == "auto" and torch.cuda.is_available()) else (
        "cpu" if args.device == "auto" else args.device)
    if device == "cuda" and args.vram_frac > 0:
        torch.cuda.set_per_process_memory_fraction(args.vram_frac)
    sc = RLSidecar(Path(args.weights), device, args.seed)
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
        except Exception as e:
            try:
                rid = json.loads(line).get("id")
            except Exception:
                rid = None
            res = {"id": rid, "error": f"{type(e).__name__}: {e}"}
        print(json.dumps(res, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
