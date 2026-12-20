"""KAMIDAI v7.7 · HP 教师蒸馏训练（离线研究，0 泄漏）。

数据：training/v77/hp-train/data/shard-*.npz（HP 公开观测 + 合法动作 + HP 软标签）。
损失：
  * 策略硬标签 CE：student logits 对 hpIndex；
  * 教师软目标 KL：student 动作分布对 hpScores-softmax（合法动作掩码内）；
  * 价值 BCE：对真实胜负（HP 侧视角）；辅助 MSE 对齐 HP 估值 hpValue；
  * 对手职业后验 CE + 公开卡牌 bag 多标签 BCE（与 v77 主线一致）。

合规：输入仅公开 obs；对手手牌/牌库/奥秘身份不进入模型；HP 第三方 AGPL 源码/权重
不并入本训练产物。断点续训：--resume 从 latest checkpoint 恢复。
"""
from __future__ import annotations

import argparse
import gc
import json
import sys
import time
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from training.v77.dataset import SHARD_KEYS, make_batch, split_by_gid  # noqa: E402
from training.v77.model_v77 import V77Net, count_params  # noqa: E402
from training.v77.encoding import load_vocab, BAG_CAP  # noqa: E402
from common import CKPT_DIR, DATA_DIR, RESULTS_DIR  # noqa: E402


def load_data() -> Dict[str, np.ndarray]:
    files = sorted(DATA_DIR.glob("*.npz"))
    if not files:
        raise SystemExit(f"[hp-train] 无数据分片于 {DATA_DIR}，请先运行 build_dataset.py")
    merged: Dict[str, List[np.ndarray]] = {k: [] for k in SHARD_KEYS}
    extra: Dict[str, List[np.ndarray]] = {"hp_index": [], "hp_soft": [], "hp_value": [], "deck_id": []}
    for f in files:
        z = np.load(f, allow_pickle=True)
        for k in SHARD_KEYS:
            merged[k].append(z[k])
        for k in extra:
            extra[k].append(z[k])
    out: Dict[str, np.ndarray] = {k: np.concatenate(v, axis=0) for k, v in merged.items()}
    for k, v in extra.items():
        out[k] = np.concatenate(v, axis=0) if k != "deck_id" else np.concatenate(v, axis=0)
    return out


def bag_target(bag_idx: np.ndarray, bag_len: np.ndarray, V: int, device: torch.device) -> torch.Tensor:
    B = bag_idx.shape[0]
    tgt = torch.zeros(B, V, device=device)
    for i in range(B):
        n = int(bag_len[i])
        if n > 0:
            tgt[i, torch.from_numpy(bag_idx[i][:n]).to(device)] = 1.0
    return tgt


@torch.no_grad()
def evaluate(model, arr, idx, device, batch, V) -> Dict[str, float]:
    model.eval()
    ce = top = kl = vl = deck_ok = bag_bce = 0.0
    n = 0
    per_deck: Dict[str, Dict[str, int]] = {}
    for s in range(0, len(idx), batch):
        sel = idx[s:s + batch]
        b = make_batch(arr, sel, device)
        o = model(b)
        logits = o["policyLogits"].float()
        hp_idx = torch.from_numpy(arr["hp_index"][sel]).to(device)
        hp_soft = torch.from_numpy(arr["hp_soft"][sel]).to(device)
        hp_val = torch.from_numpy(arr["hp_value"][sel]).to(device)
        mask = b["actMask"] > 0
        logp = F.log_softmax(logits, -1)
        nll = -logp.gather(1, hp_idx.unsqueeze(1)).squeeze(1).mean()
        pred = logits.masked_fill(~mask, -1e9).argmax(-1)
        t1 = (pred == hp_idx).float().mean()
        # KL(teacher || student)，掩码内归一化。
        teacher = hp_soft * mask.float()
        teacher = teacher / teacher.sum(1, keepdim=True).clamp(min=1e-6)
        kl_div = (teacher * (torch.log(teacher.clamp(min=1e-9)) - logp)).sum(1).mean()
        p = o["value"].float().clamp(1e-6, 1 - 1e-6)
        vll = -(b["value"] * torch.log(p) + (1 - b["value"]) * torch.log(1 - p)).mean()
        dok = (o["deckLogits"].argmax(-1) == b["foe_deck"]).float().mean()
        bt = bag_target(arr["bag_idx"][sel], arr["bag_len"][sel], V, device)
        bb = F.binary_cross_entropy_with_logits(o["bagLogits"].float(), bt).mean()
        B = len(sel)
        ce += float(nll) * B; top += float(t1) * B; kl += float(kl_div) * B
        vl += float(vll) * B; deck_ok += float(dok) * B; bag_bce += float(bb) * B
        decks = arr["deck_id"][sel]
        for d, ok in zip(decks, (pred == hp_idx).cpu().numpy()):
            rec = per_deck.setdefault(str(d), {"rows": 0, "top1": 0})
            rec["rows"] += 1
            rec["top1"] += int(ok)
        n += B
    n = max(1, n)
    return {
        "n": n, "CE": round(ce / n, 4), "top1": round(top / n, 4),
        "KL": round(kl / n, 4), "valueLogloss": round(vl / n, 4),
        "deckAcc": round(deck_ok / n, 4), "bagBCE": round(bag_bce / n, 4),
        "perDeck": {d: {"rows": r["rows"], "top1": round(r["top1"] / r["rows"], 4)} for d, r in per_deck.items()},
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--wd", type=float, default=1e-4)
    ap.add_argument("--dropout", type=float, default=0.1)
    ap.add_argument("--tag", default="v77-hp-smoke")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--patience", type=int, default=2)
    ap.add_argument("--seed", type=int, default=20261221)
    ap.add_argument("--kl-weight", type=float, default=0.5)
    ap.add_argument("--value-weight", type=float, default=0.5)
    ap.add_argument("--hp-value-weight", type=float, default=0.2)
    ap.add_argument("--deck-weight", type=float, default=0.2)
    ap.add_argument("--bag-weight", type=float, default=0.1)
    ap.add_argument("--upsample", type=int, default=1, help="弱项样本重复次数（≥1）")
    ap.add_argument("--grad-clip", type=float, default=1.0)
    ap.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    ap.add_argument("--max-steps", type=int, default=0, help="0=不限；pilot 可设小步数")
    a = ap.parse_args()

    device = torch.device(a.device)
    torch.set_num_threads(4)
    torch.manual_seed(a.seed)

    arr = load_data()
    N = len(arr["gid"])
    if N == 0:
        raise SystemExit("[hp-train] 空数据集")
    vocab = load_vocab()
    V = vocab["V"]
    n_decks = len(vocab["classes"])
    model = V77Net(vocab, n_decks, dropout=a.dropout).to(device)
    npar = count_params(model)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=a.wd)

    CKPT_DIR.mkdir(parents=True, exist_ok=True)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    best_path = CKPT_DIR / f"weights-{a.tag}-best.pt"
    latest_path = CKPT_DIR / f"weights-{a.tag}.pt"

    train_idx, val_idx = split_by_gid(arr["gid"])
    # 弱项上采样：训练集索引重复。
    if a.upsample > 1:
        train_idx = np.concatenate([train_idx] * a.upsample)
    rng = np.random.default_rng(a.seed)

    start_epoch = 1
    curve: List[dict] = []
    best = None
    no_imp = 0
    if a.resume and latest_path.exists():
        ck = torch.load(latest_path, map_location=device, weights_only=False)
        model.load_state_dict(ck["stateDict"])
        if ck.get("opt"):
            opt.load_state_dict(ck["opt"])
        start_epoch = int(ck.get("epoch", 0)) + 1
        curve = ck.get("curve", [])
        best = ck.get("best")
        no_imp = int(ck.get("noImp", 0))

    print(f"[hp-train] N={N} train={len(train_idx)} val={len(val_idx)} params={npar:,} "
          f"epochs={a.epochs} batch={a.batch} lr={a.lr} device={device}", flush=True)

    def write_result(extra=None):
        out = {
            "tag": a.tag, "params": npar, "examples": N,
            "trainExamples": len(train_idx), "valExamples": len(val_idx),
            "epochs": a.epochs, "startEpoch": start_epoch, "batch": a.batch,
            "lr": a.lr, "klWeight": a.kl_weight, "valueWeight": a.value_weight,
            "hpValueWeight": a.hp_value_weight, "deckWeight": a.deck_weight,
            "bagWeight": a.bag_weight, "upsample": a.upsample, "device": a.device,
            "curve": curve, "best": best,
            "note": "HP 教师离线蒸馏；输入仅公开 obs（己方手牌+双方公开场面+合法动作+胜负），不含对手隐藏手牌/牌库/奥秘/truth。HP 第三方 AGPL 源码/权重不并入发布产物。",
        }
        if extra:
            out.update(extra)
        (RESULTS_DIR / f"train-hp-{a.tag}.json").write_text(
            json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")

    write_result()
    t0 = time.time()

    for ep in range(start_epoch, a.epochs + 1):
        perm = rng.permutation(len(train_idx))
        te = time.time()
        step = 0
        lsum = nll_sum = kl_sum = v_sum = 0.0
        n_s = 0
        for s in range(0, len(perm) - a.batch + 1, a.batch):
            sel = train_idx[perm[s:s + a.batch]]
            b = make_batch(arr, sel, device)
            o = model(b)
            logits = o["policyLogits"].float()
            hp_idx = torch.from_numpy(arr["hp_index"][sel]).to(device)
            hp_soft = torch.from_numpy(arr["hp_soft"][sel]).to(device)
            hp_val = torch.from_numpy(arr["hp_value"][sel]).to(device)
            mask = b["actMask"] > 0
            logp = F.log_softmax(logits, -1)
            nll = F.cross_entropy(logits, hp_idx)
            teacher = hp_soft * mask.float()
            teacher = teacher / teacher.sum(1, keepdim=True).clamp(min=1e-6)
            kl_div = (teacher * (torch.log(teacher.clamp(min=1e-9)) - logp)).sum(1).mean()
            vl = F.binary_cross_entropy_with_logits(o["valueLogits"].float(), b["value"])
            # HP 估值对齐：学生胜率概率 vs HP value logit 经 sigmoid。
            hp_v_prob = torch.sigmoid(hp_val)
            v_aux = F.mse_loss(o["value"].float(), hp_v_prob)
            deck_ce = F.cross_entropy(o["deckLogits"].float(), b["foe_deck"])
            bt = bag_target(arr["bag_idx"][sel], arr["bag_len"][sel], V, device)
            bag_bce = F.binary_cross_entropy_with_logits(o["bagLogits"].float(), bt)
            loss = (nll + a.kl_weight * kl_div + a.value_weight * vl
                    + a.hp_value_weight * v_aux + a.deck_weight * deck_ce
                    + a.bag_weight * bag_bce)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), a.grad_clip)
            opt.step()

            lsum += float(loss.detach()); nll_sum += float(nll.detach())
            kl_sum += float(kl_div.detach()); v_sum += float(vl.detach())
            n_s += a.batch; step += 1
            if step % 20 == 0:
                print(f"[hp-train] ep{ep} step{step} loss={lsum / step:.4f} nll={nll_sum / step:.4f} "
                      f"kl={kl_sum / step:.4f} v={v_sum / step:.4f} {n_s / max(1e-3, time.time() - te):.0f} smp/s", flush=True)
            if a.max_steps and step >= a.max_steps:
                break
        sec = time.time() - te
        vm = evaluate(model, arr, val_idx, device, a.batch, V)
        rec = {
            "epoch": ep, "sec": round(sec, 1), "samplesSeen": n_s,
            "trainLoss": round(lsum / max(1, step), 4), "trainNLL": round(nll_sum / max(1, step), 4),
            "trainKL": round(kl_sum / max(1, step), 4), "trainValueLoss": round(v_sum / max(1, step), 4),
            "val": vm,
        }
        score = vm["CE"] + 0.5 * vm["KL"] + 0.5 * vm["valueLogloss"]
        improved = best is None or score < best["score"] - 1e-4
        if improved:
            best = {"epoch": ep, "score": round(score, 5), **vm}
            no_imp = 0
            torch.save({"stateDict": model.state_dict(), "epoch": ep,
                        "meta": {"tag": a.tag, "val": vm}, "decks": vocab["classes"]}, best_path)
        else:
            no_imp += 1
        curve.append(rec)
        print(f"[hp-train] EPOCH {ep} {sec:.1f}s val={vm} bestEp={best['epoch']} noImp={no_imp}", flush=True)
        torch.save({"stateDict": model.state_dict(), "opt": opt.state_dict(), "epoch": ep,
                    "curve": curve, "best": best, "noImp": no_imp, "meta": {"tag": a.tag}}, latest_path)
        write_result({"best": best, "noImp": no_imp, "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S")})
        if no_imp >= a.patience or (a.max_steps and step >= a.max_steps):
            break

    write_result({"best": best, "done": True, "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
                  "totalSec": round(time.time() - t0, 1)})
    print(f"[hp-train] DONE best={best} totalSec={time.time() - t0:.0f}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
