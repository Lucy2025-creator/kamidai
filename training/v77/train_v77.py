"""KAMIDAI v7.7 · V77Net 训练脚本（流式分片 / 断点续训 / 早停 / val 分项 / 梯度裁剪）。

默认设备 CPU（避免与 v3 / fast pipeline 抢 GPU）；待 v3 结束后可用 --device cuda 放量。

用法（CPU 冒烟）：
  python training/v77/train_v77.py --epochs 1 --batch 64 --max-shards 2 --tag v77-smoke
放量（v3 结束后）：
  python training/v77/train_v77.py --epochs 8 --batch 512 --lr 2e-4 --tag v77-full --device cuda

产物：training/v77/result-<tag>.json / weights-<tag>.pt / weights-<tag>-best.pt / train-<tag>.log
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

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from training.v77.dataset import load_shard, make_batch, type_metrics, split_by_gid
from training.v77.model_v77 import V77Net, count_params, load_compatible

V77_DIR = Path(__file__).resolve().parent
DATA_DIR = V77_DIR / "data-v2"


def _rss_mb() -> float:
    try:
        import psutil
        return round(psutil.Process().memory_info().rss / 1048576, 1)
    except Exception:
        return 0.0


@torch.no_grad()
def evaluate_shard(model, arr, idx, device, batch=256):
    model.eval()
    ce = top = typ = ttop = vll = deck_ok = 0.0
    bag_bce = 0.0
    n = 0
    for s in range(0, len(idx), batch):
        sel = np.arange(s, min(s + batch, len(idx)))
        bi = idx[sel]
        b = make_batch(arr, bi, device)
        o = model(b)
        logits = o["policyLogits"].float()
        nll = -F.log_softmax(logits, -1).gather(1, b["act_idx"].unsqueeze(1)).squeeze(1).mean()
        pred = logits.masked_fill(b["actMask"] == 0, -1e9).argmax(-1)
        t1 = (pred == b["act_idx"]).float().mean()
        p = o["value"].float().clamp(1e-6, 1 - 1e-6)
        vl = -(b["value"] * torch.log(p) + (1 - b["value"]) * torch.log(1 - p)).mean()
        tce, ttop_b = type_metrics(logits, b)
        dok = (o["deckLogits"].argmax(-1) == b["foe_deck"]).float().mean()
        bb = F.binary_cross_entropy_with_logits(o["bagLogits"].float(), b["bag"]).mean()
        B = len(bi)
        ce += float(nll) * B; top += float(t1) * B; typ += tce * B; ttop += ttop_b * B
        vll += float(vl) * B; deck_ok += float(dok) * B; bag_bce += float(bb) * B
        n += B
    n = max(1, n)
    return {"n": n, "CE": round(ce / n, 4), "top1": round(top / n, 4),
            "typeCE": round(typ / n, 4), "typeTop1": round(ttop / n, 4),
            "valueLogloss": round(vll / n, 4), "deckAcc": round(deck_ok / n, 4),
            "bagBCE": round(bag_bce / n, 4)}


def eval_all(model, files: List[Path], val_shards: List[int], device, batch=256):
    tot: Dict[str, float] = {"n": 0}
    agg = ["CE", "top1", "typeCE", "typeTop1", "valueLogloss", "deckAcc", "bagBCE"]
    for si in val_shards:
        arr = load_shard(files[si])
        _, idx = split_by_gid(arr["gid"])
        if len(idx) == 0:
            continue
        r = evaluate_shard(model, arr, idx, device, batch)
        tot["n"] += r["n"]
        for k in agg:
            tot[k] = tot.get(k, 0.0) + r[k] * r["n"]
        del arr
        gc.collect()
        if device.type == "cuda":
            torch.cuda.empty_cache()
    n = max(1, tot["n"])
    return {"n": int(tot["n"]), **{k: round(tot[k] / n, 4) for k in agg}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--batch", type=int, default=256)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--wd", type=float, default=1e-4)
    ap.add_argument("--dropout", type=float, default=0.1)
    ap.add_argument("--tag", default="v77")
    ap.add_argument("--resume", nargs="?", const=1, type=int, default=0)
    ap.add_argument("--patience", type=int, default=2)
    ap.add_argument("--seed", type=int, default=20261221)
    ap.add_argument("--val-shards", type=int, default=4)
    ap.add_argument("--max-shards", type=int, default=0)
    ap.add_argument("--max-files", type=int, default=0)
    ap.add_argument("--grad-clip", type=float, default=1.0)
    ap.add_argument("--label-smooth", type=float, default=0.0)
    ap.add_argument("--value-weight", type=float, default=0.5)
    ap.add_argument("--deck-weight", type=float, default=0.2)
    ap.add_argument("--bag-weight", type=float, default=0.1)
    ap.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    ap.add_argument("--data-dir", default="", help="训练分片目录（默认 data-v2；v7.8 用 data-v3）")
    ap.add_argument("--init-ckpt", default="", help="旧 checkpoint 按形状兼容加载（加宽层跳过）")
    ap.add_argument("--warmup", type=int, default=200)
    ap.add_argument("--log-every", type=int, default=200)
    a = ap.parse_args()
    t0 = time.time()

    device = torch.device(a.device)
    torch.set_num_threads(4)

    data_dir = Path(a.data_dir) if a.data_dir else DATA_DIR
    files = sorted(data_dir.glob("*.npz"))

    def _valid(p: Path) -> bool:
        try:
            z = np.load(p, allow_pickle=True)
            _ = z["gid"]
            return True
        except Exception:
            return False

    # 跳过正在 flush 的半截/损坏分片（provisional 快照下 worker 仍在写），避免启动即崩
    files = [f for f in files if _valid(f)]
    if a.max_shards:
        files = files[:a.max_shards]
    if a.max_files:
        files = files[:a.max_files]
    nf = len(files)
    if nf == 0:
        raise SystemExit(f"[v77] 无数据分片于 {data_dir}，请先运行 build_data_v2.py")

    if a.val_shards >= nf:
        val_shards = list(range(nf))
    else:
        val_shards = sorted(set(int(round(i * (nf - 1) / max(1, a.val_shards - 1))) for i in range(a.val_shards)))
    val_set = set(val_shards)

    from training.v77.encoding import load_vocab
    vocab = load_vocab()
    n_decks = len(vocab["classes"])
    model = V77Net(vocab, n_decks, dropout=a.dropout).to(device)
    npar = count_params(model)
    init_report = None
    if a.init_ckpt and Path(a.init_ckpt).exists():
        ck = torch.load(a.init_ckpt, map_location=device, weights_only=False)
        init_report = load_compatible(model, ck.get("stateDict", ck))
        print(f"[v77] init-ckpt {a.init_ckpt}: loaded {len(init_report['loaded'])} "
              f"skipped {len(init_report['skipped'])} missing {len(init_report['missing'])}", flush=True)
        print(f"[v77] skipped keys: {init_report['skipped'][:12]}", flush=True)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=a.wd)

    res_path = V77_DIR / f"result-{a.tag}.json"
    best_path = V77_DIR / f"weights-{a.tag}-best.pt"
    latest_path = V77_DIR / f"weights-{a.tag}.pt"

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
        print(f"[v77] resumed from epoch {start_epoch - 1}, best={best}", flush=True)

    total_ex = 0
    n_games = set()
    for f in files:
        z = np.load(f, allow_pickle=True)
        total_ex += len(z["value"])
        n_games.update(z["gid"].tolist())
    print(f"[v77] files={nf} totalExamples~{total_ex} games~{len(n_games)} valShards={val_shards} "
          f"params={npar:,} epochs={a.epochs} batch={a.batch} lr={a.lr} device={device} "
          f"initSec={time.time() - t0:.1f}", flush=True)

    aux = {"value": a.value_weight, "deck": a.deck_weight, "bag": a.bag_weight}
    g = torch.Generator(device="cpu")
    g.manual_seed(a.seed)
    min_lr = a.lr * 0.1

    def write_result(extra=None):
        out = {
            "tag": a.tag, "params": npar, "files": nf,
            "totalExamplesApprox": total_ex, "gamesApprox": len(n_games),
            "valShards": val_shards, "epochs": a.epochs, "startEpoch": start_epoch,
            "batch": a.batch, "lr": a.lr, "wd": a.wd, "dropout": a.dropout,
            "valueWeight": a.value_weight, "deckWeight": a.deck_weight, "bagWeight": a.bag_weight,
            "labelSmooth": a.label_smooth, "gradClip": a.grad_clip, "device": a.device,
            "curve": curve, "best": best,
            "note": "v7.7 v2 表征；val 按 gameId 哈希整局 holdout；输入仅公开 obs（己方手牌+双方公开场面+合法动作+胜负），不含对手隐藏手牌/牌库/奥秘/truth。",
        }
        if extra:
            out.update(extra)
        res_path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")

    write_result()

    for ep in range(start_epoch, a.epochs + 1):
        if a.epochs > 1:
            ep_lr = min_lr + 0.5 * (a.lr - min_lr) * (1 + np.cos(np.pi * (ep - 1) / (a.epochs - 1)))
        else:
            ep_lr = a.lr
        order = np.arange(nf)
        rng = np.random.default_rng(a.seed + ep * 101)
        rng.shuffle(order)

        te = time.time()
        step = 0
        lsum = nll_sum = v_sum = 0.0
        n_s = 0
        tce_s = ttop_s = 0.0
        tce_n = 0

        for fi in order:
            arr = load_shard(files[fi])
            train_idx, _ = split_by_gid(arr["gid"])
            if len(train_idx) == 0:
                del arr
                continue
            perm = rng.permutation(len(train_idx))
            for s in range(0, len(perm) - a.batch + 1, a.batch):
                sel = perm[s:s + a.batch]
                bi = train_idx[sel]
                b = make_batch(arr, bi, device)
                step += 1
                if ep == 1 and step <= a.warmup:
                    lr_now = a.lr * (0.1 + 0.9 * step / a.warmup)
                else:
                    lr_now = ep_lr
                for pg in opt.param_groups:
                    pg["lr"] = lr_now

                opt.zero_grad(set_to_none=True)
                o = model(b)
                logp = F.log_softmax(o["policyLogits"].float(), -1)
                chosen_lp = logp.gather(1, b["act_idx"].unsqueeze(1)).squeeze(1)
                nll = -chosen_lp.mean()
                vt = b["value"] * (1.0 - a.label_smooth) + 0.5 * a.label_smooth
                vl = F.binary_cross_entropy_with_logits(o["valueLogits"].float(), vt)
                deck_ce = F.cross_entropy(o["deckLogits"].float(), b["foe_deck"])
                bag_bce = F.binary_cross_entropy_with_logits(o["bagLogits"].float(), b["bag"])
                loss = nll + aux["value"] * vl + aux["deck"] * deck_ce + aux["bag"] * bag_bce
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), a.grad_clip)
                opt.step()

                lsum += float(loss.detach()); nll_sum += float(nll.detach()); v_sum += float(vl.detach())
                n_s += a.batch
                with torch.no_grad():
                    tce_b, ttop_b = type_metrics(o["policyLogits"].float(), b)
                tce_s += tce_b; ttop_s += ttop_b; tce_n += 1
                if step % a.log_every == 0:
                    el = time.time() - te
                    print(f"[v77] ep{ep} step{step} loss={lsum / step:.4f} nll={nll_sum / step:.4f} "
                          f"v={v_sum / step:.4f} {n_s / max(0.001, el):.0f} smp/s elapsed={el:.0f}s", flush=True)
            del arr
            gc.collect()
            if device.type == "cuda":
                torch.cuda.empty_cache()

        sec = time.time() - te
        vm = eval_all(model, files, val_shards, device, batch=a.batch)
        peak = round(torch.cuda.max_memory_allocated() / 1048576, 1) if device.type == "cuda" else 0.0
        rec = {
            "epoch": ep, "epochLr": round(ep_lr, 6), "sec": round(sec, 1),
            "samplesSeen": n_s, "samplesPerSec": round(n_s / max(0.001, sec), 1),
            "trainLoss": round(lsum / max(1, step), 4), "trainNLL": round(nll_sum / max(1, step), 4),
            "trainValueLoss": round(v_sum / max(1, step), 4),
            "trainTypeCE": round(tce_s / max(1, tce_n), 4), "trainTypeTop1": round(ttop_s / max(1, tce_n), 4),
            "val": vm, "peakAllocMB": peak, "rssMB": _rss_mb(),
        }
        score = vm["CE"] + 0.5 * vm["valueLogloss"]
        improved = best is None or score < best["score"] - 1e-4
        if improved:
            best = {"epoch": ep, "score": round(score, 5), **vm}
            no_imp = 0
            torch.save({"stateDict": model.state_dict(), "epoch": ep,
                        "meta": {"tag": a.tag, "val": vm}, "decks": vocab["classes"]}, best_path)
        else:
            no_imp += 1
        curve.append(rec)
        print(f"[v77] EPOCH {ep} {sec:.1f}s {rec['samplesPerSec']:.0f} smp/s "
              f"trainLoss={rec['trainLoss']:.4f} val={vm} bestEp={best['epoch']} noImp={no_imp}", flush=True)

        torch.save({"stateDict": model.state_dict(), "opt": opt.state_dict(), "epoch": ep,
                    "curve": curve, "best": best, "noImp": no_imp, "meta": {"tag": a.tag}}, latest_path)
        write_result({"best": best, "noImp": no_imp, "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
                      "gpuPeakAllocMB": peak, "rssMB": _rss_mb()})
        if no_imp >= a.patience:
            print(f"[v77] early stop at epoch {ep} (no improvement {no_imp} >= {a.patience})", flush=True)
            write_result({"best": best, "noImp": no_imp, "done": True,
                          "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S")})
            break
    else:
        write_result({"best": best, "noImp": no_imp, "done": True,
                      "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S")})
    print(f"[v77] DONE best={best} totalSec={time.time() - t0:.0f}", flush=True)


if __name__ == "__main__":
    main()
