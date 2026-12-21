"""KAMIDAI v7.8 · 在线轨迹 → V77Net 微调可行性验证（不落盘覆盖既有权重）。

输入：v78 在线对局落盘的 trajectories.jsonl（每条含公开 obs、合法动作、选中动作下标、
value、outcome 胜负）。本脚本只读复用 v77 编码/模型/批次工具，重编码后喂给 V77Net：
  · 策略头：合法动作掩码上的交叉熵（选中动作作教师）
  · 价值头：对局结果回报（actor 视角 0/1，平局 0.5）的 BCE
  · 一致性：前向掩码 argmax 与记录动作的一致率（验证 JS 局面→token→合法动作对齐闭环）

判定：至少跑一轮（epoch）前向+反向，报告 train/val CE / top1 / value logloss / 一致性；
若记录数不足或 schema 不匹配，明确写出缺失项。不修改 v77 共享文件，不覆盖任何 checkpoint。
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import SHARD_KEYS, make_batch, split_by_gid  # noqa: E402

# 目录名 v78-ppo 含连字符，不能作为 Python 包名；按文件路径加载本侧车模块。
_spec = importlib.util.spec_from_file_location(
    "v77_sidecar", Path(__file__).resolve().parent / "v77_sidecar.py")
_v77_sidecar = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_v77_sidecar)
V77Sidecar = _v77_sidecar.V77Sidecar
HEAD_ACTION_TYPES = _v77_sidecar.HEAD_ACTION_TYPES
HEAD_GLOBAL_DIM = _v77_sidecar.HEAD_GLOBAL_DIM

V78_DIR = Path(__file__).resolve().parent


def load_trajectories(path: Path) -> List[dict]:
    recs: List[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            recs.append(json.loads(line))
    return recs


def encode_records(recs: List[dict], vocab: Dict) -> Tuple[Dict[str, np.ndarray], List[int]]:
    """重编码每条记录为定长数组；返回 arr（按 SHARD_KEYS）与对应原始记录下标。"""
    cols: Dict[str, List] = {k: [] for k in SHARD_KEYS}
    keep: List[int] = []
    for i, r in enumerate(recs):
        obs = r.get("obs") or {}
        me = obs.get("self") or {}
        foe = obs.get("opponent") or {}
        outcome = float(r.get("outcome", 0.5))
        # actor 视角胜负：outcome=1 胜 / 0 负 / 0.5 平
        winner_side = r.get("side") if outcome == 1 else None
        row = {
            "gameId": str(r.get("gameId", "")),
            "turn": int(r.get("turn", 0)),
            "playerSide": r.get("side", "player"),
            "ourClass": r.get("ourClass", ""),
            "oppClass": r.get("oppClass", ""),
            "winnerSide": winner_side,
            "obs": {"self": me, "opponent": foe},
            "legalActions": r.get("actions", []),
            "actionIndex": int(r.get("actionIndex", -1)),
        }
        game = {"winnerSide": winner_side, "ourClass": row["ourClass"], "oppClass": row["oppClass"]}
        ex = encode_row(row, game, vocab)
        if ex is None:
            continue
        # 价值标签：平局 0.5；否则按 actor 胜负
        ex["value"] = np.float32(outcome)
        for k in SHARD_KEYS:
            cols[k].append(ex[k])
        keep.append(i)
    arr = {k: np.asarray(v) for k, v in cols.items()}
    return arr, keep


def evaluate(model, arr, sel, device, vocab, head_global_dim: int) -> Dict[str, float]:
    model.eval()
    B = sel.shape[0]
    if B == 0:
        return {"n": 0, "CE": float("nan"), "top1": float("nan"), "valueLogloss": float("nan"), "consistency": float("nan")}
    batch = make_batch(arr, sel, device)
    batch["global"] = batch["global"][:, :head_global_dim]
    with torch.no_grad():
        out = model(batch)
    logits = out["policyLogits"].float()
    mask = batch["actMask"].bool()
    logits = logits.masked_fill(~mask, -1e9)
    nll = F.cross_entropy(logits, batch["act_idx"])
    top1 = (logits.argmax(-1) == batch["act_idx"]).float().mean()
    p = out["value"].float().clamp(1e-6, 1 - 1e-6)
    vll = -(batch["value"] * torch.log(p) + (1 - batch["value"]) * torch.log(1 - p)).mean()
    cons = (logits.argmax(-1) == batch["act_idx"]).float().mean()
    return {"n": int(B), "CE": round(float(nll), 4), "top1": round(float(top1), 4),
            "valueLogloss": round(float(vll), 4), "consistency": round(float(cons), 4)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--traj", default=str(V78_DIR / "trajectories.jsonl"))
    ap.add_argument("--weights", default=str(ROOT / "training" / "v77" / "weights-v77-full-best.pt"))
    ap.add_argument("--epochs", type=int, default=1)
    ap.add_argument("--batch", type=int, default=64)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--tag", default="v78-fin-check")
    args = ap.parse_args()

    recs = load_trajectories(Path(args.traj))
    if len(recs) < 8:
        summary = {"ok": False, "reason": f"记录数不足（{len(recs)} < 8），无法做一轮微调",
                   "records": len(recs), "traj": args.traj}
        (V78_DIR / "finetune-check.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(summary, ensure_ascii=False))
        return

    side = V77Sidecar(Path(args.weights), args.device)
    model = side.model
    vocab = side.vocab

    arr, keep = encode_records(recs, vocab)
    n = len(keep)
    gid = arr["gid"]
    tr, va = split_by_gid(gid, val_mod=5, residue=0)
    val_is_train = len(va) == 0
    if val_is_train:
        va = tr
    print(f"[v78-fin] 有效记录 {n}（train {len(tr)} / val {len(va)}{'，val 回退 train' if val_is_train else ''}）")

    opt = torch.optim.Adam(model.parameters(), lr=args.lr, weight_decay=1e-4)
    device = side.dev
    hist = []
    for ep in range(1, args.epochs + 1):
        model.train()
        rng = np.random.default_rng(20261221 + ep)
        perm = rng.permutation(tr)
        losses = []
        for s in range(0, len(perm), args.batch):
            sel = perm[s:s + args.batch]
            batch = make_batch(arr, sel, device)
            batch["global"] = batch["global"][:, :HEAD_GLOBAL_DIM]
            out = model(batch)
            logits = out["policyLogits"].float()
            logits = logits.masked_fill(~batch["actMask"].bool(), -1e9)
            nll = F.cross_entropy(logits, batch["act_idx"])
            p = out["value"].float().clamp(1e-6, 1 - 1e-6)
            vll = -(batch["value"] * torch.log(p) + (1 - batch["value"]) * torch.log(1 - p)).mean()
            loss = nll + 0.5 * vll
            opt.zero_grad()
            loss.backward()
            opt.step()
            losses.append(float(loss.detach()))
        vm = evaluate(model, arr, va, device, vocab, HEAD_GLOBAL_DIM)
        tm = evaluate(model, arr, tr, device, vocab, HEAD_GLOBAL_DIM)
        hist.append({"epoch": ep, "trainLoss": round(float(np.mean(losses)), 4), "train": tm, "val": vm})
        print(f"[v78-fin] ep{ep} trainLoss={hist[-1]['trainLoss']} val={vm}")

    val_metrics = hist[-1]["val"]
    summary = {
        "ok": True,
        "schema": "v78-trajectory/1",
        "weights": args.weights,
        "records": n, "train": len(tr), "val": len(va),
        "epochs": args.epochs, "lr": args.lr, "device": str(device),
        "headGlobalDim": HEAD_GLOBAL_DIM,
        "compat": {"skipped": side.skipped, "missing": side.missing},
        "trainHistory": hist,
        "finalVal": val_metrics,
        "consistencyNote": "val 上掩码 argmax 与记录动作一致率；接近 1 表示 JS 局面→编码→合法动作对齐闭环成立。",
        "weightsWritten": False,
        "missing": [],
    }
    (V78_DIR / "finetune-check.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[v78-fin] 摘要：{V78_DIR / 'finetune-check.json'}")
    if val_metrics["consistency"] < 0.9:
        print("[v78-fin] 提示：一致性偏低，需复核动作下标/类型编码对齐。")


if __name__ == "__main__":
    main()
