"""KAMIDAI v7.7 · on-policy rollout 状态分布分析（JS 引擎，模型自抉择）。

输入：L1 dump 的公开观测 jsonl（每行一个网络决策 req）。
与 teacher-forced val（bc-shift-val.json）对比：
  · 策略熵（masked softmax）、动作类型混合、OOV 未知 cid 率、手牌/场面/已打出长度
  · 全局特征均值/方差，按回合桶（1-10 / 11-20 / 21+）
说明：on-policy 无教师标签，故不计算 CE/top1；误差随回合累积以特征漂移 + 熵随回合变化刻画。
产物：training/v77/bc-shift-onpolicy.json
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402

V77_DIR = Path(__file__).resolve().parent
WEIGHTS = V77_DIR / "weights-v77-full-best.pt"
DUMP = V77_DIR / "l1" / "onpolicy-dump.jsonl"
BATCH = 64


def bucket(turn: float) -> str:
    t = int(round(turn))
    if t <= 10:
        return "turn_1_10"
    if t <= 20:
        return "turn_11_20"
    return "turn_21_plus"


def new_acc():
    return {"n": 0, "entropy": 0.0, "oov": 0, "entities": 0,
            "hand_len": [], "board_len": [], "played_len": [],
            "global_sum": None, "global_sq": None, "act_type": Counter()}


def main() -> None:
    torch.set_num_threads(2)
    dev = torch.device("cpu")
    vocab = load_vocab()
    ck = torch.load(WEIGHTS, map_location="cpu", weights_only=False)
    model = V77Net(vocab, len(ck.get("decks") or []), dropout=0.0)
    model.load_state_dict(ck["stateDict"])
    model.eval()

    rows = []
    for line in DUMP.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))

    acc = {b: new_acc() for b in ("turn_1_10", "turn_11_20", "turn_21_plus")}
    overall = new_acc()
    skipped = 0

    def to_arr(ex: dict) -> dict:
        arr = {}
        for k in SHARD_KEYS:
            v = ex[k]
            if k == "gid":
                arr[k] = np.array([v], dtype=object)
            elif isinstance(v, str):
                arr[k] = np.array([v])
            elif np.ndim(v) == 0:
                arr[k] = np.array([v])
            else:
                arr[k] = np.asarray(v)[None, ...]
        return arr

    with torch.no_grad():
        for req in rows:
            me = req.get("self", {})
            foe = req.get("foe", req.get("opponent", {})) or {}
            game = {"ourClass": req.get("ourClass", ""), "oppClass": req.get("oppClass", "")}
            row = {
                "gameId": "dump", "turn": int(req.get("turn", 0)),
                "playerSide": req.get("side", "player"),
                "obs": {"self": me, "opponent": foe},
                "legalActions": req.get("actions", []), "actionIndex": 0,
            }
            ex = encode_row(row, game, vocab)
            if ex is None:
                skipped += 1
                continue
            b = make_batch(to_arr(ex), np.array([0]), dev)
            o = model(b)
            logits = o["policyLogits"].float()
            mask = b["actMask"] > 0
            lm = logits.masked_fill(~mask, -1e9)
            logp = F.log_softmax(lm, -1)
            p = torch.softmax(lm, -1)
            ent = float(-(p * logp).sum())
            turn = float(b["global"][0, 14]) * 30
            bk = bucket(turn)
            oov = int((b["sb_cid"] == 1).sum() + (b["fb_cid"] == 1).sum() +
                      (b["h_cid"] == 1).sum() + (b["sp_cid"] == 1).sum() +
                      (b["fp_cid"] == 1).sum())
            ent_n = int(b["sb_mask"].sum() + b["fb_mask"].sum() + b["h_mask"].sum() +
                        b["sp_mask"].sum() + b["fp_mask"].sum())
            hl = int(b["h_mask"].sum()); bl = int(b["sb_mask"].sum() + b["fb_mask"].sum())
            pl = int(b["sp_mask"].sum() + b["fp_mask"].sum())
            gv = b["global"][0].numpy().astype("float32")
            acts = req.get("actions", [])
            atype = Counter(a.get("type", "OTHER") for a in acts)
            for tgt in (acc[bk], overall):
                tgt["n"] += 1
                tgt["entropy"] += ent
                tgt["oov"] += oov
                tgt["entities"] += ent_n
                tgt["hand_len"].append(hl); tgt["board_len"].append(bl)
                tgt["played_len"].append(pl)
                tgt["act_type"].update(atype)
                if tgt["global_sum"] is None:
                    tgt["global_sum"] = gv.copy(); tgt["global_sq"] = (gv ** 2).copy()
                else:
                    tgt["global_sum"] += gv; tgt["global_sq"] += gv ** 2

    def finalize(tgt):
        n = max(1, tgt["n"])
        gm = tgt["global_sum"] / n if tgt["global_sum"] is not None else None
        gv = (tgt["global_sq"] / n - gm ** 2) if gm is not None else None
        return {
            "n": tgt["n"],
            "entropy": round(tgt["entropy"] / n, 4),
            "oovPct": round(100 * tgt["oov"] / max(1, tgt["entities"]), 3),
            "handLenMean": round(float(np.mean(tgt["hand_len"])), 3) if tgt["hand_len"] else 0,
            "boardLenMean": round(float(np.mean(tgt["board_len"])), 3) if tgt["board_len"] else 0,
            "playedLenMean": round(float(np.mean(tgt["played_len"])), 3) if tgt["played_len"] else 0,
            "actionTypeMix": dict(tgt["act_type"].most_common()),
            "globalMean": gm.round(4).tolist() if gm is not None else [],
            "globalVar": gv.round(4).tolist() if gv is not None else [],
        }

    out = {
        "schema": "v77-bc-shift-onpolicy/1",
        "weights": str(WEIGHTS),
        "note": "on-policy：模型在 JS 引擎自抉择产生的状态；无教师标签，不计算 CE/top1；熵为 masked 策略熵。",
        "globalFeatureNames": ["self_hp", "self_armor", "self_mana", "self_baseMana",
            "self_fatigue", "self_handCount", "self_deckCount", "self_secretCount",
            "self_secretsFired", "foe_hp", "foe_armor", "foe_handCount", "foe_deckCount",
            "foe_secretCount", "turn", "side"],
        "nDumpRows": len(rows), "skippedEmpty": skipped,
        "buckets": {k: finalize(v) for k, v in acc.items()},
        "overall": finalize(overall),
    }
    (V77_DIR / "bc-shift-onpolicy.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"dump": len(rows), "onpolicy": out["overall"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
