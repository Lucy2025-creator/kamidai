"""KAMIDAI v7.7 · BC 分布漂移量化（teacher-forced holdout val，按回合分桶）。

从 data-v2 val 分片取 best 权重，按回合桶（1-10 / 11-20 / 21+）统计：
  · CE(teacher NLL)、top1(teacher argmax 命中率)、策略熵
  · 全局特征均值/方差、未知 cid(OOV=1) 计数、手牌/场面/已打出长度
产物：training/v77/bc-shift-val.json
纯 CPU，线程数受限，不抢占 GPU。
"""
from __future__ import annotations

import gc
import json
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from training.v77.dataset import load_shard, make_batch, split_by_gid  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402
from training.v77.encoding import load_vocab  # noqa: E402

V77_DIR = Path(__file__).resolve().parent
DATA_DIR = V77_DIR / "data-v2"
WEIGHTS = V77_DIR / "weights-v77-full-best.pt"
VAL_SHARDS = [0, 47, 93, 140, 186, 233]
MAX_ROWS = 6000
BATCH = 128


def bucket(turn: float) -> str:
    t = int(round(turn))
    if t <= 10:
        return "turn_1_10"
    if t <= 20:
        return "turn_11_20"
    return "turn_21_plus"


def main() -> None:
    torch.set_num_threads(2)
    dev = torch.device("cpu")
    vocab = load_vocab()
    ck = torch.load(WEIGHTS, map_location="cpu", weights_only=False)
    model = V77Net(vocab, len(ck.get("decks") or []), dropout=0.0)
    model.load_state_dict(ck["stateDict"])
    model.eval()
    rng = np.random.default_rng(13)

    def new_acc():
        return {"n": 0, "ce": 0.0, "top1": 0.0, "entropy": 0.0, "oov": 0,
                "entities": 0, "hand_len": [], "board_len": [], "played_len": [],
                "global_sum": None, "global_sq": None}

    acc = {b: new_acc() for b in ("turn_1_10", "turn_11_20", "turn_21_plus")}
    overall = new_acc()
    PER_SHARD = 300

    files = sorted(DATA_DIR.glob("shard-*.npz"))
    acc = {b: new_acc() for b in ("turn_1_10", "turn_11_20", "turn_21_plus")}
    overall = new_acc()

    with torch.no_grad():
        for si in VAL_SHARDS:
            if si >= len(files):
                continue
            arr = load_shard(files[si])
            _, val_idx = split_by_gid(arr["gid"])
            if len(val_idx) == 0:
                del arr; gc.collect(); continue
            if len(val_idx) > PER_SHARD:
                val_idx = rng.choice(val_idx, PER_SHARD, replace=False)
            for s in range(0, len(val_idx), BATCH):
                bi = val_idx[s:s + BATCH]
                b = make_batch(arr, np.array(bi), dev)
                o = model(b)
                logits = o["policyLogits"].float()
                mask = b["actMask"] > 0
                logits_m = logits.masked_fill(~mask, -1e9)
                logp = F.log_softmax(logits_m, -1)
                teacher = b["act_idx"]
                nll = -logp.gather(1, teacher.unsqueeze(1)).squeeze(1)
                pred = logits_m.argmax(-1)
                p = torch.softmax(logits_m, -1)
                ent = -(p * logp).sum(-1)
                turns = (b["global"][:, 14] * 30).numpy()
                oov = ((b["sb_cid"] == 1).sum(1) + (b["fb_cid"] == 1).sum(1) +
                       (b["h_cid"] == 1).sum(1) + (b["sp_cid"] == 1).sum(1) +
                       (b["fp_cid"] == 1).sum(1)).numpy()
                ent_n = (b["sb_mask"].sum(1) + b["fb_mask"].sum(1) + b["h_mask"].sum(1) +
                         b["sp_mask"].sum(1) + b["fp_mask"].sum(1)).numpy()
                hl = b["h_mask"].sum(1).numpy()
                bl = (b["sb_mask"].sum(1) + b["fb_mask"].sum(1)).numpy()
                pl = (b["sp_mask"].sum(1) + b["fp_mask"].sum(1)).numpy()
                gv = b["global"].numpy().astype("float32")
                for j in range(len(bi)):
                    bk = bucket(turns[j])
                    for tgt in (acc[bk], overall):
                        tgt["n"] += 1
                        tgt["ce"] += float(nll[j])
                        tgt["top1"] += int(pred[j] == teacher[j])
                        tgt["entropy"] += float(ent[j])
                        tgt["oov"] += int(oov[j])
                        tgt["entities"] += int(ent_n[j])
                        tgt["hand_len"].append(int(hl[j])); tgt["board_len"].append(int(bl[j]))
                        tgt["played_len"].append(int(pl[j]))
                        if tgt["global_sum"] is None:
                            tgt["global_sum"] = gv[j].copy(); tgt["global_sq"] = (gv[j] ** 2).copy()
                        else:
                            tgt["global_sum"] += gv[j]; tgt["global_sq"] += gv[j] ** 2
            del arr
            gc.collect()

    def finalize(tgt):
        n = max(1, tgt["n"])
        gm = tgt["global_sum"] / n if tgt["global_sum"] is not None else None
        gv = (tgt["global_sq"] / n - gm ** 2) if gm is not None else None
        return {
            "n": tgt["n"],
            "CE": round(tgt["ce"] / n, 4),
            "top1": round(tgt["top1"] / n, 4),
            "entropy": round(tgt["entropy"] / n, 4),
            "oovPct": round(100 * tgt["oov"] / max(1, tgt["entities"]), 3),
            "handLenMean": round(float(np.mean(tgt["hand_len"])), 3) if tgt["hand_len"] else 0,
            "boardLenMean": round(float(np.mean(tgt["board_len"])), 3) if tgt["board_len"] else 0,
            "playedLenMean": round(float(np.mean(tgt["played_len"])), 3) if tgt["played_len"] else 0,
            "globalMean": gm.round(4).tolist() if gm is not None else [],
            "globalVar": gv.round(4).tolist() if gv is not None else [],
        }

    out = {
        "schema": "v77-bc-shift-val/1",
        "weights": str(WEIGHTS),
        "note": "teacher-forced holdout val；turn 由 global[14]*30 复原；熵为 masked 策略熵。",
        "globalFeatureNames": ["self_hp", "self_armor", "self_mana", "self_baseMana",
            "self_fatigue", "self_handCount", "self_deckCount", "self_secretCount",
            "self_secretsFired", "foe_hp", "foe_armor", "foe_handCount", "foe_deckCount",
            "foe_secretCount", "turn", "side"],
        "buckets": {k: finalize(v) for k, v in acc.items()},
        "overall": finalize(overall),
    }
    (V77_DIR / "bc-shift-val.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"val": out["overall"], "buckets": {k: v["n"] for k, v in out["buckets"].items()}},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
