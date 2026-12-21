"""KAMIDAI v7.8 · 价值头纯回归校准（iter4 价值口径修复配套）。

只训练价值头（冻结策略/编码器），在已落盘的 on-policy 轨迹上做纯价值回归，
报告训练/校验 MSE、分档校准（预测胜率 vs 真实胜率）与 ECE；不产出发布权重。

价值口径：终局回报统一到 [0,1]（胜 1 / 平 0.5 / 负 0 + 场面 shaping），
与我方 sigmoid 价值头、归一化后的 DAgger 专家价值一致。
"""
from __future__ import annotations

import argparse
import glob
import json
import math
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402
import hp_adapter as ha  # noqa: E402
from common import CKPT_DIR, RESULTS_DIR, load_weak_decks  # noqa: E402
from ppo_train_hp import (  # noqa: E402
    encode_episode, load_rl_episodes, _board_diff, _pressure,
)


def episode_return(ep: List[Dict], shape_coef: float, board_coef: float,
                   pressure_coef: float) -> float:
    ex = ep[-1]
    shaping = (shape_coef * ex["_health_diff"] + board_coef * ex["_board_diff"]
               + pressure_coef * ex["_pressure"])
    base = (float(ex["_winner"]) + 1.0) / 2.0
    return float(max(0.0, min(1.0, base + 0.25 * shaping)))


def calibration_bins(pred: np.ndarray, real: np.ndarray, bins: int = 5) -> List[Dict]:
    edges = np.linspace(0, 1, bins + 1)
    out: List[Dict] = []
    for i in range(bins):
        lo, hi = edges[i], edges[i + 1]
        m = (pred >= lo) & (pred < hi) if i < bins - 1 else (pred >= lo) & (pred <= hi)
        if m.sum() == 0:
            continue
        out.append({
            "range": f"[{lo:.1f},{hi:.1f})", "n": int(m.sum()),
            "pred": round(float(pred[m].mean()), 4),
            "real": round(float(real[m].mean()), 4),
        })
    return out


def ece(pred: np.ndarray, real: np.ndarray, bins: int = 10) -> float:
    edges = np.linspace(0, 1, bins + 1)
    n = len(pred)
    e = 0.0
    for i in range(bins):
        lo, hi = edges[i], edges[i + 1]
        m = (pred >= lo) & (pred < hi) if i < bins - 1 else (pred >= lo) & (pred <= hi)
        if m.sum():
            e += (m.sum() / n) * abs(float(pred[m].mean()) - float(real[m].mean()))
    return round(e, 4)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rl-files", nargs="+", required=True)
    ap.add_argument("--init-ckpt", required=True)
    ap.add_argument("--out-tag", default="value-calib")
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--val-frac", type=float, default=0.2)
    ap.add_argument("--shape-coef", type=float, default=0.3)
    ap.add_argument("--board-coef", type=float, default=0.15)
    ap.add_argument("--pressure-coef", type=float, default=0.1)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--seed", type=int, default=20261221)
    a = ap.parse_args()

    import os
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    os.environ.setdefault("MKL_NUM_THREADS", "1")
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    device = torch.device(a.device)
    torch.manual_seed(a.seed)
    rng = np.random.default_rng(a.seed)

    vocab = ha.build_extended_vocab()
    model = V77Net(vocab, len(vocab["classes"])).to(device)
    ck = torch.load(a.init_ckpt, map_location=device, weights_only=False)
    ha.load_compatible(model, ck)

    files: List[str] = []
    for pat in a.rl_files:
        files += sorted(glob.glob(pat))
    episodes = load_rl_episodes(files)
    ep_exs = [encode_episode(ep, vocab) for ep in episodes]
    ep_exs = [ep for ep in ep_exs if ep]
    if not ep_exs:
        raise SystemExit("[calib] 无有效轨迹")

    # 每局终局回报作为该局所有决策的价值标签（ [0,1] 口径）。
    examples: List[Dict] = []
    returns: List[float] = []
    winners: List[float] = []
    for ep in ep_exs:
        r = episode_return(ep, a.shape_coef, a.board_coef, a.pressure_coef)
        win = 1.0 if ep[-1]["_winner"] > 0 else (0.5 if ep[-1]["_winner"] == 0 else 0.0)
        for ex in ep:
            examples.append(ex)
            returns.append(r)
            winners.append(win)

    arr = {k: np.stack([ex[k] for ex in examples], axis=0) for k in SHARD_KEYS}
    ret = np.asarray(returns, dtype=np.float32)
    win = np.asarray(winners, dtype=np.float32)
    N = len(examples)
    idx = rng.permutation(N)
    n_val = max(1, int(N * a.val_frac))
    val_idx, tr_idx = idx[:n_val], idx[n_val:]

    # 冻结除价值头外的参数。
    for p in model.parameters():
        p.requires_grad_(False)
    for p in model.value_head.parameters():
        p.requires_grad_(True)
    opt = torch.optim.AdamW(model.value_head.parameters(), lr=a.lr, weight_decay=1e-4)

    def mse(sel: np.ndarray) -> float:
        model.eval()
        with torch.no_grad():
            b = make_batch(arr, sel, device)
            o = model(b)
            return float(F.mse_loss(o["value"], torch.from_numpy(ret[sel]).to(device)))

    tr_mse0 = mse(tr_idx)
    val_mse0 = mse(val_idx)
    curve: List[Dict] = []
    t0 = time.time()
    for ep in range(a.epochs):
        model.train()
        perm = rng.permutation(tr_idx)
        losses = []
        for s in range(0, len(perm), a.batch):
            sel = perm[s:s + a.batch]
            b = make_batch(arr, sel, device)
            o = model(b)
            loss = F.mse_loss(o["value"], torch.from_numpy(ret[sel]).to(device))
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            losses.append(float(loss.detach()))
        tr_mse = mse(tr_idx)
        val_mse = mse(val_idx)
        curve.append({"epoch": ep + 1, "trainMSE": round(tr_mse, 4),
                      "valMSE": round(val_mse, 4), "loss": round(float(np.mean(losses)), 4)})
        print(f"[calib] EPOCH {ep+1} trainMSE={tr_mse:.4f} valMSE={val_mse:.4f}", flush=True)

    # 校验集校准分档。
    model.eval()
    with torch.no_grad():
        b = make_batch(arr, val_idx, device)
        pred = model(b)["value"].cpu().numpy()
    real = win[val_idx]
    calib = calibration_bins(pred, real)
    result = {
        "tag": a.out_tag, "initCheckpoint": a.init_ckpt, "episodes": len(ep_exs),
        "examples": N, "trainMSE0": round(tr_mse0, 4), "valMSE0": round(val_mse0, 4),
        "trainMSE": curve[-1]["trainMSE"], "valMSE": curve[-1]["valMSE"],
        "ece": ece(pred, real), "calibration": calib,
        "valueMeanBefore": round(float(np.mean(ret)), 4),
        "curve": curve, "wallSeconds": round(time.time() - t0, 1),
        "note": "价值头纯回归；回报 [0,1] 口径，冻结策略/编码器。",
    }
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / f"value-{a.out_tag}.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"out": str(RESULTS_DIR / f"value-{a.out_tag}.json"),
                      "valMSE": result["valMSE"], "ece": result["ece"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
