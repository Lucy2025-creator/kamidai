"""KAMIDAI v7.7 · 模型/吞吐探针（CPU 默认；不抢占 v3 GPU）。

输出参数量、张量形状、前向/反向耗时、吞吐、显存/内存峰值到 result-v77-probe.json。
用法：
  python training/v77/probe_v77.py --batch 64 --iters 20
  python training/v77/probe_v77.py --device cuda   # 仅在 v3 结束后使用
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from training.v77.dataset import synthetic_batch
from training.v77.encoding import load_vocab
from training.v77.model_v77 import V77Net, count_params

V77_DIR = Path(__file__).resolve().parent


def _rss_mb() -> float:
    try:
        import psutil
        return round(psutil.Process().memory_info().rss / 1048576, 1)
    except Exception:
        return 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=64)
    ap.add_argument("--iters", type=int, default=20)
    ap.add_argument("--warmup", type=int, default=3)
    ap.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    ap.add_argument("--dim", type=int, default=288)
    a = ap.parse_args()

    device = torch.device(a.device)
    torch.set_num_threads(4)
    vocab = load_vocab()
    model = V77Net(vocab, len(vocab["classes"]), dim=a.dim).to(device)
    npar = count_params(model)

    b = synthetic_batch(vocab, a.batch, device, seed=1)

    # 形状检查
    o = model(b)
    shapes = {k: list(v.shape) for k, v in o.items() if torch.is_tensor(v)}

    # warmup
    for _ in range(a.warmup):
        opt = torch.optim.AdamW(model.parameters(), lr=2e-4)
        opt.zero_grad(set_to_none=True)
        o = model(b)
        loss = o["policyLogits"].mean() + o["valueLogits"].mean()
        loss.backward()
        opt.step()

    if device.type == "cuda":
        torch.cuda.synchronize()
    t0 = time.time()
    for _ in range(a.iters):
        opt.zero_grad(set_to_none=True)
        o = model(b)
        loss = o["policyLogits"].mean() + o["valueLogits"].mean()
        loss.backward()
        opt.step()
    if device.type == "cuda":
        torch.cuda.synchronize()
    sec = time.time() - t0

    peak = round(torch.cuda.max_memory_allocated() / 1048576, 1) if device.type == "cuda" else 0.0
    res = {
        "tag": "v77-probe",
        "device": a.device,
        "dim": a.dim,
        "params": npar,
        "batch": a.batch,
        "iters": a.iters,
        "secPerBatch": round(sec / a.iters, 4),
        "samplesPerSec": round(a.batch * a.iters / sec, 1),
        "peakAllocMB": peak,
        "rssMB": _rss_mb(),
        "outputShapes": shapes,
        "vocabV": vocab["V"],
        "classes": vocab["classes"],
        "actionTypes": vocab["actionTypes"],
    }
    out = V77_DIR / "result-v77-probe.json"
    out.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(res, ensure_ascii=False, indent=1), flush=True)


if __name__ == "__main__":
    main()
