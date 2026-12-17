#!/usr/bin/env python
"""KamiNet trainer: self-play policy + value MLP for KAMIDAI.

Usage:
  python training/train_kaminet.py --data selfplay_v1,selfplay_v2 --version 2 --epochs 18
"""
import argparse, gzip, json, math, os, random, sys, time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn

ROOT = Path(__file__).resolve().parent
ART = ROOT / "artifacts"
ART.mkdir(parents=True, exist_ok=True)
DATA_DIR = ROOT / "data"

INPUT = 404
# KamiNet v4: 8 hand slots x 11 targets (0..87) + end turn (88) + 55 tactical order actions (89..143).
POLICY = 144
END = 88
ORDER_ACTION_BASE = 89

def load_data(tags):
    feats, labels, values, groups = [], [], [], []
    for tag in tags:
        path = DATA_DIR / f"selfplay_{tag}.jsonl.gz"
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            for line in fh:
                if not line.strip(): continue
                d = json.loads(line)
                feats.append(d["f"]); labels.append(d["a"]); values.append(d["v"]); groups.append(d.get("g", 0) + (abs(hash(tag)) % 1000) * 1000000)
    X = np.asarray(feats, dtype=np.float32)
    y = np.asarray(labels, dtype=np.int64)
    if X.ndim != 2 or X.shape[1] != INPUT:
        raise SystemExit(f"feature dim mismatch: data has {X.shape[1] if X.ndim == 2 else X.shape}, expected {INPUT}. Old (v1-v3) datasets are not compatible with the 144-action head.")
    if y.size and (y.min() < 0 or y.max() >= POLICY):
        raise SystemExit(f"action label out of range [0,{POLICY}): min={y.min()} max={y.max()}. Old 89-action datasets need to be regenerated with --tactics.")
    v = np.asarray(values, dtype=np.float32)
    g = np.asarray(groups, dtype=np.int64)
    return X, y, v, g

class KamiNetTorch(nn.Module):
    def __init__(self, h1=256, h2=192, dropout=0.04):
        super().__init__()
        self.fc1 = nn.Linear(INPUT, h1)
        self.fc2 = nn.Linear(h1, h2)
        self.policy = nn.Linear(h2, POLICY)
        self.value = nn.Linear(h2, 1)
        self.drop = nn.Dropout(dropout)
    def forward(self, x):
        z = torch.relu(self.fc1(x))
        z = self.drop(z)
        z = torch.relu(self.fc2(z))
        z = self.drop(z)
        return self.policy(z), self.value(z).squeeze(-1)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="comma separated selfplay tags")
    ap.add_argument("--version", default="2")
    ap.add_argument("--label", default="")
    ap.add_argument("--epochs", type=int, default=18)
    ap.add_argument("--batch", type=int, default=512)
    ap.add_argument("--lr", type=float, default=1.2e-3)
    ap.add_argument("--h1", type=int, default=256)
    ap.add_argument("--h2", type=int, default=192)
    ap.add_argument("--seed", type=int, default=20261215)
    ap.add_argument("--value-weight", type=float, default=1.0)
    ap.add_argument("--threads", type=int, default=8)
    args = ap.parse_args()
    torch.set_num_threads(args.threads)
    random.seed(args.seed); np.random.seed(args.seed); torch.manual_seed(args.seed)

    tags = [t.strip() for t in args.data.split(",") if t.strip()]
    X, y, v, g = load_data(tags)
    n = len(y)
    print(f"loaded {n} samples from {tags}, feature {X.shape[1]}, actions {int((y != END).sum())}, end {int((y == END).sum())}, tactical {int((y >= ORDER_ACTION_BASE).sum())}", flush=True)
    # split by game group: every 11th group is validation
    uniq = np.unique(g)
    val_groups = set(uniq[::11].tolist())
    val_mask = np.array([int(x) in val_groups for x in g])
    tr_mask = ~val_mask
    Xtr, ytr, vtr = torch.from_numpy(X[tr_mask]), torch.from_numpy(y[tr_mask]), torch.from_numpy(v[tr_mask])
    Xva, yva, vva = torch.from_numpy(X[val_mask]), torch.from_numpy(y[val_mask]), torch.from_numpy(v[val_mask])
    print(f"train {len(ytr)} val {len(yva)} (grouped by game)", flush=True)

    model = KamiNetTorch(args.h1, args.h2)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    total_steps = args.epochs * math.ceil(len(ytr) / args.batch)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.lr, total_steps=total_steps, pct_start=0.18)
    hist = []
    best = None
    t0 = time.time()
    for ep in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(len(ytr))
        run_loss = 0.0; run_pol = 0.0; run_val = 0.0; nb = 0
        for i in range(0, len(ytr), args.batch):
            idx = perm[i:i + args.batch]
            xb, yb, vb = Xtr[idx], ytr[idx], vtr[idx]
            logits, val = model(xb)
            loss_p = nn.functional.cross_entropy(logits, yb, label_smoothing=0.015)
            loss_v = nn.functional.binary_cross_entropy_with_logits(val, vb)
            loss = loss_p + args.value_weight * loss_v
            opt.zero_grad(); loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step(); sched.step()
            run_loss += float(loss); run_pol += float(loss_p); run_val += float(loss_v); nb += 1
        model.eval()
        with torch.no_grad():
            vlogits, vpred = [], []
            vloss = 0.0; correct = 0; vcorrect = 0; vbrier = 0.0; cnt = 0
            for i in range(0, len(yva), 2048):
                xb, yb, vb = Xva[i:i+2048], yva[i:i+2048], vva[i:i+2048]
                logits, val = model(xb)
                vloss += float(nn.functional.cross_entropy(logits, yb)) * len(yb)
                correct += int((logits.argmax(-1) == yb).sum())
                p = torch.sigmoid(val)
                vbrier += float(((p - vb) ** 2).sum())
                vcorrect += int(((p >= 0.5) == (vb >= 0.5)).sum())
                cnt += len(yb)
            val_loss = vloss / max(1, cnt); val_acc = correct / max(1, cnt); val_brier = vbrier / max(1, cnt); v_acc = vcorrect / max(1, cnt)
        rec = {"epoch": ep, "train_loss": round(run_loss / nb, 4), "train_policy_loss": round(run_pol / nb, 4), "train_value_loss": round(run_val / nb, 4), "val_loss": round(val_loss, 4), "val_policy_acc": round(val_acc, 4), "val_value_acc": round(v_acc, 4), "val_brier": round(val_brier, 4), "seconds": round(time.time() - t0, 1)}
        hist.append(rec)
        print(f"ep {ep:2d} train_loss {rec['train_loss']:.4f} | val_loss {val_loss:.4f} policy_acc {val_acc:.3f} value_acc {v_acc:.3f} brier {val_brier:.4f} ({rec['seconds']}s)", flush=True)
        score = val_loss + 0.35 * val_acc - 0.5 * (1 - val_brier)
        if best is None or score < best["score"]:
            best = {"score": score, "epoch": ep, "val_loss": val_loss, "policy_acc": val_acc, "value_acc": v_acc, "brier": val_brier, "state": {k: v.detach().clone() for k, v in model.state_dict().items()}}
    # restore best
    model.load_state_dict(best["state"])
    sd = model.state_dict()
    arch = {"input": INPUT, "h1": args.h1, "h2": args.h2, "policy": POLICY}
    def flat(t, nd=6):
        arr = t.detach().cpu().numpy().reshape(-1)
        return [round(float(x), nd) for x in arr]
    payload = {
        "arch_flat": arch,
        "fc1_w": flat(sd["fc1.weight"]), "fc1_b": flat(sd["fc1.bias"]),
        "fc2_w": flat(sd["fc2.weight"]), "fc2_b": flat(sd["fc2.bias"]),
        "policy_w": flat(sd["policy.weight"]), "policy_b": flat(sd["policy.bias"]),
        "value_w": flat(sd["value.weight"]), "value_b": round(float(sd["value.bias"].item()), 6),
        "metrics": {
            "val_loss": round(float(best["val_loss"]), 4), "val_policy_acc": round(float(best["policy_acc"]), 4),
            "val_value_acc": round(float(best["value_acc"]), 4), "val_brier": round(float(best["brier"]), 4),
            "best_epoch": int(best["epoch"]), "samples": int(n), "train_samples": int(len(ytr)), "val_samples": int(len(yva)),
            "actions": int((y != END).sum()),
            "tactical_actions": int((y >= ORDER_ACTION_BASE).sum()),
        },
        "training": {
            "version": args.version, "label": args.label or ("KamiNet v" + args.version), "trained_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "data_sources": tags, "epochs": args.epochs, "hidden": [args.h1, args.h2], "batch": args.batch,
            "lr": args.lr, "seed": args.seed, "value_weight": args.value_weight,
            "params": int(sum(p.numel() for p in model.parameters())), "seconds": round(time.time() - t0, 1),
            "teacher": "search bot + self-play (3-row board + tactical orders)",
            "method": "self-play imitation + outcome value regression",
            "input": INPUT, "policy": POLICY, "tactics": True,
        },
    }
    (ART / f"kaminet_{args.version}.json").write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    (ART / f"history_{args.version}.json").write_text(json.dumps(hist, indent=2), encoding="utf-8")
    (ART / "latest.json").write_text(json.dumps({"version": args.version, "label": payload["training"]["label"], "metrics": payload["metrics"], "training": payload["training"]}, indent=2), encoding="utf-8")
    # export to runtime
    js = "// AUTO-GENERATED by training/train_kaminet.py — KamiNet " + str(args.version) + "\n// " + json.dumps({k: payload[k] for k in ("training", "metrics")}, ensure_ascii=False) + "\nexport default " + json.dumps(payload, separators=(",", ":")) + ";\n"
    (ROOT.parent / "src" / "game" / "kaminet.js").write_text(js, encoding="utf-8")
    pub = ROOT.parent / "public" / "ai"
    pub.mkdir(parents=True, exist_ok=True)
    (pub / "kaminet.json").write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    (pub / "history.json").write_text(json.dumps(hist, indent=2), encoding="utf-8")
    print("EXPORTED", args.version, payload["metrics"], "best_epoch", best["epoch"], flush=True)

if __name__ == "__main__":
    main()
