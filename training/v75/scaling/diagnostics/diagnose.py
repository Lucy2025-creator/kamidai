#!/usr/bin/env python3
"""v7.6 14M best 权重 · 轻量离线诊断（默认 CPU，子采样，不抢训练 GPU）。

产出（training/v75/scaling/diagnostics/）：
  · value-bins.json    预测价值分桶：各桶 n / 平均目标 / 平均预测 / Brier / logloss / ECE
  · type-confusion.json 动作类型混淆矩阵（16 槽）+ 逐类型 precision/recall/支持数 + 整体类型准确率
  · summary.json       诊断配置与核心数字

用法：
  .tmp/torch-cuda-venv/Scripts/python.exe training/v75/scaling/diagnostics/diagnose.py \
      --max-rows 20000 --device cpu
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT))
from training.v75.net import model as M  # noqa: E402
from training.v75.scaling.model14m import V75PlusNet, count_params  # noqa: E402
import training.v75.scaling.train14m_scale as T  # noqa: E402
Compact, DECK_NAMES = T.Compact, T.DECK_NAMES

SC = ROOT / "training" / "v75" / "scaling"
DS = SC / "data-scale"
OUT = SC / "diagnostics"
RESULT = SC / "result-14m-full.json"
WEIGHT_BEST = SC / "weights-14m-full-best.pt"


def load_val_rows(max_rows: int, seed: int = 20261221):
    """从 val 分片抽取 gidh%5==0 的整局 holdout 行，子采样。"""
    res = json.loads(RESULT.read_text(encoding="utf-8")) if RESULT.exists() else {}
    val_shards = res.get("valShards", [0, 10, 19, 29, 39, 49, 58, 68])
    files = sorted(DS.glob("*.npz"))
    keep = [files[i] for i in val_shards if i < len(files)]
    rows = {k: [] for k in ("sb", "fb", "hand", "played", "hero", "base20", "actions",
                            "actLen", "actIdx", "value", "foeDeck", "bagIdx", "bagLen", "gidh")}
    for f in keep:
        z = np.load(f)
        for k in rows:
            rows[k].append(z[k])
    arr = {k: np.concatenate(v, axis=0) for k, v in rows.items()}
    idx = np.where((arr["gidh"] % 5) == 0)[0]
    rng = np.random.default_rng(seed)
    if len(idx) > max_rows:
        idx = rng.choice(idx, size=max_rows, replace=False)
    return arr, np.sort(idx)


def type_logits(logits: torch.Tensor, types: torch.Tensor, mask: torch.Tensor, n_slots: int = 16):
    B = logits.shape[0]
    out = torch.full((B, n_slots), -1e9, device=logits.device)
    for t in range(n_slots):
        m = (types == t) & (mask > 0)
        if m.any():
            out[:, t] = torch.logsumexp(logits.masked_fill(~m, -1e9), dim=-1)
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--weight", default=str(WEIGHT_BEST))
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--max-rows", type=int, default=20000)
    ap.add_argument("--batch", type=int, default=256)
    args = ap.parse_args()

    if not Path(args.weight).exists():
        print(f"[diagnose] best 权重尚未生成：{args.weight}；跳过诊断。")
        return 0

    torch.set_num_threads(4)
    dev = torch.device(args.device)
    T.dev = dev  # Compact.batch 按模块全局 dev 放置张量，CPU 诊断时同步到 CPU
    vocab = M.load_vocab()
    V = vocab["V"]
    model = V75PlusNet(vocab, len(DECK_NAMES)).to(dev)
    ck = torch.load(args.weight, map_location=dev, weights_only=False)
    model.load_state_dict(ck["stateDict"])
    model.eval()
    n_params = count_params(model)

    arr, idx = load_val_rows(args.max_rows)
    data = Compact(arr, idx, V)
    n = len(idx)

    ys, ps, ct_pred, ct_true = [], [], [], []
    t0 = time.time()
    with torch.no_grad():
        for s in range(0, n, args.batch):
            sel = np.arange(s, min(s + args.batch, n))
            b = data.batch(sel)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
                o = model(b)
            p = o["value"].float().clamp(1e-6, 1 - 1e-6)
            tl = type_logits(o["policyLogits"].float(), b["actions"][..., 0], b["actMask"])
            true_t = b["actions"].gather(1, b["actIdx"].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
            ys.append(b["value"].cpu().numpy())
            ps.append(p.cpu().numpy())
            ct_true.append(true_t.cpu().numpy())
            ct_pred.append(tl.argmax(-1).cpu().numpy())

    y = np.concatenate(ys); p = np.concatenate(ps)
    yt = np.concatenate(ct_true); yp = np.concatenate(ct_pred)

    # ---- 价值分桶 ----
    edges = np.linspace(0, 1, 11)
    bins = []
    ece = 0.0
    for i in range(10):
        m = (p >= edges[i]) & (p < edges[i + 1] if i < 9 else p <= edges[i + 1])
        if m.sum() == 0:
            bins.append({"bin": [round(edges[i], 1), round(edges[i + 1], 1)], "n": 0,
                         "meanTarget": None, "meanPred": None})
            continue
        bins.append({"bin": [round(edges[i], 1), round(edges[i + 1], 1)], "n": int(m.sum()),
                     "meanTarget": round(float(y[m].mean()), 4), "meanPred": round(float(p[m].mean()), 4)})
        ece += abs(float(y[m].mean()) - float(p[m].mean())) * m.sum() / n
    brier = float(np.mean((p - y) ** 2))
    vll = float(-(y * np.log(p) + (1 - y) * np.log(1 - p)).mean())
    value_bins = {"n": n, "brier": round(brier, 5), "valueLogloss": round(vll, 5),
                  "ECE": round(float(ece), 5), "bins": bins}

    # ---- 类型混淆矩阵 ----
    n_slots = 16
    conf = np.zeros((n_slots, n_slots), dtype=int)
    for t, pr in zip(yt, yp):
        conf[t, pr] += 1
    per_type = []
    for t in range(n_slots):
        tp = int(conf[t, t]); sup = int(conf[t].sum())
        prec = round(tp / conf[:, t].sum(), 4) if conf[:, t].sum() else None
        rec = round(tp / sup, 4) if sup else None
        per_type.append({"type": t, "support": sup, "precision": prec, "recall": rec})
    type_acc = round(float((yt == yp).mean()), 4)
    confusion = {"n": n, "nSlots": n_slots, "typeAccuracy": type_acc,
                 "perType": per_type, "confusion": conf.tolist()}

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "value-bins.json").write_text(json.dumps(value_bins, ensure_ascii=False, indent=1), encoding="utf-8")
    (OUT / "type-confusion.json").write_text(json.dumps(confusion, ensure_ascii=False, indent=1), encoding="utf-8")
    summary = {"weight": args.weight, "device": args.device, "params": n_params, "n": n,
               "elapsedSec": round(time.time() - t0, 1), "value": {"brier": value_bins["brier"],
               "valueLogloss": value_bins["valueLogloss"], "ECE": value_bins["ECE"]},
               "typeAccuracy": type_acc}
    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[diagnose] n={n} brier={value_bins['brier']} vLL={value_bins['valueLogloss']} "
          f"ECE={value_bins['ECE']} typeAcc={type_acc} -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
