"""KAMIDAI v7.5 · CUDA 真训练：行为克隆预训练 + 价值监督 + 辅助头，holdout 对照基线。

用法：
  python -m training.v75.net.train --epochs 12 --batch-size 256

产物（training/v75/net/）：
  weights/v75.pt           策略-价值网络权重（含词表/卡组表/配置）
  weights/baseline.pt       旧 20 维 LR/MLP 基线权重
  metrics.json             训练曲线、吞吐、GPU 利用率/显存、对照数字与 bootstrap 95%CI
  ablation.json            结构/消融记录
"""
from __future__ import annotations

import argparse
import json
import subprocess
import threading
import time
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import DataLoader

from . import data as D
from . import vocab as V
from .model import BaselineMLP, V75Net, count_parameters, load_vocab

MAX_ACT = D.MAX_ACT

NET_DIR = Path(__file__).resolve().parent
DATA_DIR = NET_DIR.parent / "data"
WEIGHT_DIR = NET_DIR / "weights"


# --------------------------------------------------------------------------- #
# GPU 采样
# --------------------------------------------------------------------------- #
class GpuSampler(threading.Thread):
    def __init__(self):
        super().__init__(daemon=True)
        self.util: List[float] = []
        self.mem_mb: List[float] = []
        self._stop = threading.Event()

    def run(self):
        while not self._stop.is_set():
            try:
                out = subprocess.check_output(
                    ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used",
                     "--format=csv,noheader,nounits"], text=True, timeout=2)
                u, m = out.strip().split(",")
                self.util.append(float(u)); self.mem_mb.append(float(m))
            except Exception:
                pass
            time.sleep(0.5)

    def stop(self):
        self._stop.set()


# --------------------------------------------------------------------------- #
# 损失 / 评测
# --------------------------------------------------------------------------- #
def policy_loss(logits: torch.Tensor, act_idx: torch.Tensor) -> torch.Tensor:
    logp = F.log_softmax(logits, dim=-1)
    return F.nll_loss(logp, act_idx)


def v75_losses(out: Dict, batch: Dict, aux: Dict[str, float]) -> Dict[str, torch.Tensor]:
    pl = policy_loss(out["policyLogits"], batch["actIdx"])
    vl = F.binary_cross_entropy_with_logits(out["valueLogits"], batch["value"])
    dl = F.cross_entropy(out["deckLogits"], batch["foeDeck"])
    bl = F.binary_cross_entropy_with_logits(out["bagLogits"], batch["bag"])
    total = aux["policy"] * pl + aux["value"] * vl + aux["deck"] * dl + aux["bag"] * bl
    return {"total": total, "policy": pl, "value": vl, "deck": dl, "bag": bl}


def _eval_v75(model: V75Net, loader: DataLoader, device: torch.device) -> Dict:
    model.eval()
    ce, top1, vl, dl, bl, n = [], [], [], [], [], 0
    with torch.no_grad():
        for batch in loader:
            batch = {k: (v.to(device) if torch.is_tensor(v) else v) for k, v in batch.items()}
            out = model(batch)
            logp = F.log_softmax(out["policyLogits"], dim=-1)
            nll = -logp.gather(1, batch["actIdx"].unsqueeze(1)).squeeze(1)
            ce.extend(nll.cpu().numpy().tolist())
            pred = out["policyLogits"].argmax(1)
            top1.extend((pred == batch["actIdx"]).cpu().numpy().tolist())
            vbe = -(batch["value"] * torch.log(out["value"].clamp(1e-6))
                    + (1 - batch["value"]) * torch.log((1 - out["value"]).clamp(1e-6)))
            vl.extend(vbe.cpu().numpy().tolist())
            dl.extend(F.cross_entropy(out["deckLogits"], batch["foeDeck"], reduction="none")
                      .cpu().numpy().tolist())
            bl.extend(F.binary_cross_entropy_with_logits(out["bagLogits"], batch["bag"],
                        reduction="none").mean(1).cpu().numpy().tolist())
            n += batch["B"]
    return {"n": n, "policyCE": float(np.mean(ce)), "top1": float(np.mean(top1)),
            "valueLogloss": float(np.mean(vl)), "deckCE": float(np.mean(dl)),
            "bagBCE": float(np.mean(bl)), "_ce": np.array(ce), "_vl": np.array(vl)}


def _eval_v75_type(model: V75Net, loader: DataLoader, device: torch.device) -> Dict:
    """类型粒度评测：把动作指针 logits 按动作类型 logsumexp 聚合，与基线同口径。"""
    model.eval()
    n_types = len(V.ACTION_TYPES)
    ce, top1, n = [], [], 0
    with torch.no_grad():
        for batch in loader:
            batch = {k: (v.to(device) if torch.is_tensor(v) else v) for k, v in batch.items()}
            out = model(batch)
            logits = out["policyLogits"]
            types = batch["actions"][..., 0]
            B, A = types.shape
            type_logits = torch.full((B, n_types), -1e9, device=device)
            for t in range(n_types):
                m = (types == t) & (batch["actMask"] > 0)
                if m.any():
                    type_logits[:, t] = torch.logsumexp(
                        logits.masked_fill(~m, -1e9), dim=1)
            chosen_type = types.gather(1, batch["actIdx"].unsqueeze(1)).squeeze(1)
            logp = F.log_softmax(type_logits, dim=-1)
            nll = -logp.gather(1, chosen_type.unsqueeze(1)).squeeze(1)
            ce.extend(nll.cpu().numpy().tolist())
            top1.extend((type_logits.argmax(1) == chosen_type).cpu().numpy().tolist())
            n += batch["B"]
    return {"n": n, "policyCE": float(np.mean(ce)), "top1": float(np.mean(top1)),
            "_ce": np.array(ce)}


def _eval_baseline(model: BaselineMLP, loader: DataLoader, device: torch.device) -> Dict:
    model.eval()
    ce, top1, vl, n = [], [], [], 0
    with torch.no_grad():
        for batch in loader:
            batch = {k: (v.to(device) if torch.is_tensor(v) else v) for k, v in batch.items()}
            out = model(batch)
            chosen_type = batch["actions"].gather(
                1, batch["actIdx"].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
            logp = F.log_softmax(out["policyLogits"], dim=-1)
            nll = -logp.gather(1, chosen_type.unsqueeze(1)).squeeze(1)
            ce.extend(nll.cpu().numpy().tolist())
            top1.extend((out["policyLogits"].argmax(1) == chosen_type).cpu().numpy().tolist())
            vbe = -(batch["value"] * torch.log(out["value"].clamp(1e-6))
                    + (1 - batch["value"]) * torch.log((1 - out["value"]).clamp(1e-6)))
            vl.extend(vbe.cpu().numpy().tolist())
            n += batch["B"]
    return {"n": n, "policyCE": float(np.mean(ce)), "top1": float(np.mean(top1)),
            "valueLogloss": float(np.mean(vl)), "_ce": np.array(ce), "_vl": np.array(vl)}


def bootstrap_ci(a: np.ndarray, n_boot: int = 1000, seed: int = 20261220) -> Tuple[float, float, float]:
    rng = np.random.default_rng(seed)
    means = [rng.choice(a, size=len(a), replace=True).mean() for _ in range(n_boot)]
    return float(np.mean(a)), float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def fit_temperature(logits: np.ndarray, targets: np.ndarray, device: torch.device) -> float:
    t = torch.tensor(1.0, device=device, requires_grad=True)
    opt = torch.optim.LBFGS([t], lr=0.1, max_iter=50)
    x = torch.from_numpy(logits).to(device)
    y = torch.from_numpy(targets).to(device)

    def closure():
        opt.zero_grad()
        loss = F.cross_entropy(x / t.clamp(min=0.05), y)
        loss.backward()
        return loss
    opt.step(closure)
    return float(t.clamp(min=0.05).item())


# --------------------------------------------------------------------------- #
# 主流程
# --------------------------------------------------------------------------- #
def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--batch-size", type=int, default=256)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--device", default="auto")
    args = ap.parse_args()

    device = torch.device("cuda" if (args.device == "auto" and torch.cuda.is_available())
                          else args.device)
    if device.type == "cuda":
        torch.cuda.reset_peak_memory_stats()

    # 数据 + 词表
    manifest = json.loads((DATA_DIR / "manifest.json").read_text(encoding="utf-8"))
    examples = [json.loads(x) for x in (DATA_DIR / "examples.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
    observed = sorted({c for e in examples for c in e["bag"]})
    vocab = V.build_vocab(observed, NET_DIR)
    decks = manifest["decks"]

    train_ex, val_ex = D.split_by_game(examples, 1 - manifest["trainExamples"] / manifest["totalExamples"])
    train_ds = D.V75Dataset(train_ex, vocab, decks)
    val_ds = D.V75Dataset(val_ex, vocab, decks)
    train_loader = DataLoader(train_ds, batch_size=args.batch_size, shuffle=True,
                              collate_fn=D.collate, num_workers=args.workers, drop_last=True)
    val_loader = DataLoader(val_ds, batch_size=args.batch_size, shuffle=False,
                            collate_fn=D.collate, num_workers=args.workers)

    model = V75Net(vocab, n_decks=len(decks)).to(device)
    n_params = count_parameters(model)
    print(f"[v75] 参数总数 = {n_params:,}  设备 = {device}")

    aux = {"policy": 1.0, "value": 0.5, "deck": 0.2, "bag": 0.1}
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda")

    gpu = GpuSampler(); gpu.start()
    curve: List[Dict] = []
    throughput: Dict[str, float] = {}

    for epoch in range(1, args.epochs + 1):
        model.train()
        t0 = time.time()
        losses = {"policy": 0.0, "value": 0.0, "deck": 0.0, "bag": 0.0}
        batches = 0
        for batch in train_loader:
            batch = {k: (v.to(device) if torch.is_tensor(v) else v) for k, v in batch.items()}
            opt.zero_grad()
            with torch.amp.autocast("cuda", enabled=device.type == "cuda"):
                out = model(batch)
                ls = v75_losses(out, batch, aux)
            scaler.scale(ls["total"]).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(opt); scaler.update()
            for k in losses:
                losses[k] += float(ls[k].detach())
            batches += 1
        sched.step()
        epoch_sec = time.time() - t0
        throughput = {"epochSec": epoch_sec, "batches": batches,
                      "samplesPerSec": len(train_ds) / epoch_sec,
                      "msPerBatch": epoch_sec / batches * 1000}

        val = _eval_v75(model, val_loader, device)
        rec = {"epoch": epoch, "trainLoss": {k: round(v / batches, 5) for k, v in losses.items()},
               "val": {k: round(v, 5) for k, v in val.items() if not k.startswith("_")},
               "throughput": {k: round(v, 3) for k, v in throughput.items()}}
        curve.append(rec)
        print(f"[v75] epoch {epoch}/{args.epochs}  val CE={val['policyCE']:.4f} "
              f"top1={val['top1']:.4f} vLogloss={val['valueLogloss']:.4f} "
              f"({throughput['samplesPerSec']:.1f} samples/s)")

    gpu.stop()

    # ---- 基线（同数据同划分） ----
    baseline = BaselineMLP().to(device)
    bopt = torch.optim.AdamW(baseline.parameters(), lr=args.lr, weight_decay=1e-4)
    for epoch in range(1, args.epochs + 1):
        baseline.train()
        for batch in train_loader:
            batch = {k: (v.to(device) if torch.is_tensor(v) else v) for k, v in batch.items()}
            bopt.zero_grad()
            out = baseline(batch)
            chosen_type = batch["actions"].gather(
                1, batch["actIdx"].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
            pl = F.cross_entropy(out["policyLogits"], chosen_type)
            vl = F.binary_cross_entropy_with_logits(out["valueLogits"], batch["value"])
            (pl + 0.5 * vl).backward()
            bopt.step()
    base_val = _eval_baseline(baseline, val_loader, device)

    # ---- 温度校准（v75 策略头，val 上拟合，不回写权重） ----
    model.eval()
    v75_logits, v75_targets = [], []
    with torch.no_grad():
        for batch in val_loader:
            batch = {k: (v.to(device) if torch.is_tensor(v) else v) for k, v in batch.items()}
            out = model(batch)
            A = out["policyLogits"].shape[1]
            pad = torch.full((out["policyLogits"].shape[0], MAX_ACT - A), -1e9, device=device)
            v75_logits.append(torch.cat([out["policyLogits"], pad], dim=1).cpu().numpy())
            v75_targets.append(batch["actIdx"].cpu().numpy())
    v75_logits = np.concatenate(v75_logits); v75_targets = np.concatenate(v75_targets)
    temp = fit_temperature(v75_logits, v75_targets, device)
    cal_ce = float(F.cross_entropy(
        torch.from_numpy(v75_logits / temp).to(device),
        torch.from_numpy(v75_targets).to(device)).item())

    # ---- bootstrap 95%CI（动作粒度 / 类型粒度分开报告） ----
    def ci_ce(ev: Dict) -> Dict:
        m, lo, hi = bootstrap_ci(ev["_ce"])
        return {"mean": m, "ci95": [lo, hi]}

    def ci_vl(ev: Dict) -> Dict:
        m, lo, hi = bootstrap_ci(ev["_vl"])
        return {"mean": m, "ci95": [lo, hi]}

    v75_act = _eval_v75(model, val_loader, device)
    v75_type = _eval_v75_type(model, val_loader, device)
    base_type = base_val

    comparison = {
        "granularity": {
            "action": "指针头对每个合法动作打分（具体随从/手牌/目标）；基线无动作表示，不参与动作粒度对比。",
            "type": "动作类型粒度（9 类：出牌/攻击/技能/结束回合等），v75 与旧基线同口径对比。",
        },
        "v75_action": {
            "policyCE": ci_ce(v75_act), "top1": v75_act["top1"],
            "valueLogloss": ci_vl(v75_act), "n": v75_act["n"],
        },
        "v75_type": {"policyCE": ci_ce(v75_type), "top1": v75_type["top1"], "n": v75_type["n"]},
        "baseline20_type": {
            "policyCE": ci_ce(base_type), "top1": base_type["top1"],
            "valueLogloss": ci_vl(base_type), "n": base_type["n"],
        },
        "deltaTypeCE_v75_minus_base": float(np.mean(v75_type["_ce"] - base_type["_ce"])),
        "deltaValueLogloss_v75_minus_base": float(np.mean(v75_act["_vl"] - base_type["_vl"])),
        "note": "负值表示 v75 更优；CE/valueLogloss 越低越好，top1 越高越好。",
    }

    gpu_util = float(np.mean(gpu.util)) if gpu.util else None
    gpu_mem = float(np.mean(gpu.mem_mb)) if gpu.mem_mb else None
    peak_mem = torch.cuda.max_memory_allocated() / 1024 ** 2 if device.type == "cuda" else None

    # ---- 落盘 ----
    WEIGHT_DIR.mkdir(parents=True, exist_ok=True)
    torch.save({"state_dict": model.state_dict(), "vocab": vocab, "decks": decks,
                "config": {"dim": 128, "pool": 256, "hidden": 512},
                "paramCount": n_params}, WEIGHT_DIR / "v75.pt")
    torch.save({"state_dict": baseline.state_dict()}, WEIGHT_DIR / "baseline.pt")

    metrics = {
        "model": "KAMIDAI v7.5 policy-value network",
        "device": str(device),
        "cudaAvailable": torch.cuda.is_available(),
        "gpu": {"name": torch.cuda.get_device_name(0) if device.type == "cuda" else None,
                "utilizationPctMean": gpu_util, "memUsedMbMean": gpu_mem,
                "peakAllocMb": peak_mem},
        "parameters": {"total": n_params,
                       "byGroup": {k: count_parameters(m) for k, m in model.named_children()}},
        "dataset": manifest,
        "throughput": throughput,
        "curve": curve,
        "comparison": comparison,
        "calibration": {"policyTemperature": temp, "policyCEAfterTemp": cal_ce,
                        "policyCEBeforeTemp": v75_act["policyCE"]},
    }
    (NET_DIR / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=1),
                                          encoding="utf-8")

    ablation = {
        "questions": [
            {"id": "full-vs-baseline", "question": "v75 全量网络相对旧 20 维 LR/MLP 的 holdout 提升（类型粒度同口径）",
             "v75_type": comparison["v75_type"], "baseline20_type": comparison["baseline20_type"],
             "v75_action": comparison["v75_action"]},
            {"id": "aux-heads", "question": "辅助头（对手卡组后验 / 关键牌出现概率）训练期表现",
             "valDeckCE": curve[-1]["val"].get("deckCE"),
             "valBagBCE": curve[-1]["val"].get("bagBCE")},
            {"id": "param-breakdown", "question": "各子模块参数量",
             "byGroup": metrics["parameters"]["byGroup"]},
        ],
        "limitations": [
            "教师轨迹以 greedy 行为克隆为主，未接入 score/v74 强策略蒸馏；在线 RL/PPO 仅为骨架。",
            "卡组后验仅覆盖本数据出现的 24 个卡组 ID；未见过卡组退化为 OTHER。",
            "文本嵌入为哈希袋 + 属性嵌入，未使用预训练语言模型；卡牌中文描述语义利用有限。",
        ],
    }
    (NET_DIR / "ablation.json").write_text(json.dumps(ablation, ensure_ascii=False, indent=1),
                                           encoding="utf-8")
    print(f"[v75] 完成。参数 {n_params:,}  metrics -> {NET_DIR / 'metrics.json'}")


if __name__ == "__main__":
    main()
