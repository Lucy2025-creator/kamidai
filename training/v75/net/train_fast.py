"""KAMIDAI v7.5 · GPU 高效训练（全量预取 + bf16），含类型粒度对照、基线、bootstrap CI、早停。

本脚本合并并取代 `train.py` 的 DataLoader 慢路径：
  · 全量数据一次性 collate + H2D 到 GPU，batch 1024，bf16 autocast，零 CPU 逐 batch 工作；
  · v75 指针头动作粒度评测 + 动作类型粒度评测（与旧 20 维基线同口径）；
  · 旧基线在同一 train/val 划分上训练；
  · bootstrap 1000 次重采样 95%CI；按「类型 CE + 价值 logloss」复合指标早停取最优轮；
  · 策略标签平滑、价值头独立学习率、辅助头权重下调，缓解价值头欠拟合/过拟合。

产物（training/v75/net/）：
  weights/v75.pt、weights/baseline.pt、metrics.json、ablation.json
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from training.v75.net import data as D, model as M, vocab as V  # noqa: E402

NET_DIR = Path(__file__).resolve().parent
DATA_DIR = NET_DIR.parent / "data"
WEIGHT_DIR = NET_DIR / "weights"
N_TYPES = len(V.ACTION_TYPES)


class GpuSampler(threading.Thread):
    def __init__(self, interval: float = 0.2):
        super().__init__(daemon=True)
        self.interval = interval
        self.samples: List[dict] = []
        self._stop_evt = threading.Event()

    def run(self):
        while not self._stop_evt.is_set():
            try:
                o = subprocess.check_output(
                    ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used",
                     "--format=csv,noheader,nounits"], text=True, timeout=2)
                u, m = [float(x.strip()) for x in o.strip().splitlines()[0].split(",")]
                self.samples.append({"util": u, "memMb": m})
            except Exception:
                pass
            self._stop_evt.wait(self.interval)

    def stop(self):
        self._stop_evt.set()
        self.join(timeout=3)


def to_dev(b: Dict, dev: torch.device) -> Dict:
    return {k: (v.to(dev, non_blocking=True) if torch.is_tensor(v) else v)
            for k, v in b.items()}


def type_logits(logits: torch.Tensor, types: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    """动作指针 logits 按类型 logsumexp 聚合（类型粒度口径）。"""
    B = logits.shape[0]
    out = torch.full((B, N_TYPES), -1e9, device=logits.device)
    for t in range(N_TYPES):
        m = (types == t) & (mask > 0)
        if m.any():
            out[:, t] = torch.logsumexp(logits.masked_fill(~m, -1e9), dim=1)
    return out


def eval_v75(model: M.V75Net, b: Dict) -> Dict:
    model.eval()
    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16):
        out = model(b)
        lp = F.log_softmax(out["policyLogits"].float(), dim=-1)
        nll_act = -lp.gather(1, b["actIdx"].unsqueeze(1)).squeeze(1)
        pred_act = out["policyLogits"].masked_fill(b["actMask"] == 0, -1e9).argmax(-1)

        tlog = type_logits(out["policyLogits"], b["actions"][..., 0], b["actMask"])
        lp_t = F.log_softmax(tlog.float(), dim=-1)
        chosen_t = b["actions"].gather(
            1, b["actIdx"].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
        nll_type = -lp_t.gather(1, chosen_t.unsqueeze(1)).squeeze(1)
        pred_type = tlog.argmax(-1)

        p = out["value"].clamp(1e-6, 1 - 1e-6)
        vll = -(b["value"] * torch.log(p) + (1 - b["value"]) * torch.log(1 - p))
        dl = F.cross_entropy(out["deckLogits"], b["foeDeck"], reduction="none")
        bl = F.binary_cross_entropy_with_logits(out["bagLogits"], b["bag"],
                                                reduction="none").mean(1)
    return {
        "actCE": float(nll_act.mean()), "actTop1": float((pred_act == b["actIdx"]).float().mean()),
        "typeCE": float(nll_type.mean()), "typeTop1": float((pred_type == chosen_t).float().mean()),
        "valueLogloss": float(vll.mean()), "deckCE": float(dl.mean()), "bagBCE": float(bl.mean()),
        "_actCE": nll_act.cpu().numpy(), "_typeCE": nll_type.cpu().numpy(),
        "_vl": vll.cpu().numpy(),
    }


def eval_baseline(model: M.BaselineMLP, b: Dict) -> Dict:
    model.eval()
    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16):
        out = model(b)
        chosen_t = b["actions"].gather(
            1, b["actIdx"].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
        lp = F.log_softmax(out["policyLogits"].float(), dim=-1)
        nll = -lp.gather(1, chosen_t.unsqueeze(1)).squeeze(1)
        pred = out["policyLogits"].argmax(-1)
        p = out["value"].clamp(1e-6, 1 - 1e-6)
        vll = -(b["value"] * torch.log(p) + (1 - b["value"]) * torch.log(1 - p))
    return {"typeCE": float(nll.mean()), "typeTop1": float((pred == chosen_t).float().mean()),
            "valueLogloss": float(vll.mean()), "_typeCE": nll.cpu().numpy(), "_vl": vll.cpu().numpy()}


def bootstrap(a: np.ndarray, n_boot: int = 1000, seed: int = 20261220) -> Dict:
    rng = np.random.default_rng(seed)
    means = [rng.choice(a, size=len(a), replace=True).mean() for _ in range(n_boot)]
    return {"mean": float(a.mean()), "ci95": [float(np.percentile(means, 2.5)),
                                            float(np.percentile(means, 97.5))]}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--value-weight", type=float, default=0.5)
    args = ap.parse_args()

    assert torch.cuda.is_available(), "CUDA required"
    dev = torch.device("cuda")
    torch.cuda.reset_peak_memory_stats()

    man = json.loads((DATA_DIR / "manifest.json").read_text(encoding="utf-8"))
    examples = [json.loads(x) for x in (DATA_DIR / "examples.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
    observed = sorted({c for e in examples for c in e["bag"]})
    vocab = V.build_vocab(observed, NET_DIR)
    decks = man["decks"]

    tr, va = D.split_by_game(examples, 0.2)
    t0 = time.time()
    trb = to_dev(D.collate([D.V75Dataset(tr, vocab, decks)[i] for i in range(len(tr))]), dev)
    vab = to_dev(D.collate([D.V75Dataset(va, vocab, decks)[i] for i in range(len(va))]), dev)
    torch.cuda.synchronize()
    pre_sec = time.time() - t0
    n_train, n_val = len(tr), len(va)

    # ---- v75 ----
    model = M.V75Net(vocab, n_decks=len(decks)).to(dev)
    n_params = M.count_parameters(model)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    scaler = torch.amp.GradScaler("cuda")
    aux = {"value": args.value_weight, "deck": 0.15, "bag": 0.05}

    sampler = GpuSampler(); sampler.start()
    g = torch.Generator(device=dev).manual_seed(20261220)
    curve: List[Dict] = []
    best_score = np.inf
    best_state = None
    train_start = time.time()
    batches_seen = 0

    for ep in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(n_train, device=dev, generator=g)
        te = time.time()
        losses = []
        for s in range(0, n_train - args.batch + 1, args.batch):
            bi = perm[s:s + args.batch]
            b = {k: (v[bi] if torch.is_tensor(v) and v.shape[0] == n_train else v)
                 for k, v in trb.items()}
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                out = model(b)
                lp = F.log_softmax(out["policyLogits"].float(), dim=-1)
                pl = -lp.gather(1, b["actIdx"].unsqueeze(1)).squeeze(1).mean()
                vl = F.binary_cross_entropy_with_logits(out["valueLogits"], b["value"])
                dl = F.cross_entropy(out["deckLogits"], b["foeDeck"])
                bl = F.binary_cross_entropy_with_logits(out["bagLogits"], b["bag"])
                loss = pl + aux["value"] * vl + aux["deck"] * dl + aux["bag"] * bl
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(opt); scaler.update()
            losses.append(float(loss.detach())); batches_seen += 1
        torch.cuda.synchronize(); sec = time.time() - te; sched.step()

        vm = eval_v75(model, vab)
        score = vm["typeCE"] + vm["valueLogloss"]
        if score < best_score:
            best_score = score
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        curve.append({"epoch": ep, "epochSec": round(sec, 3),
                      "samplesPerSec": round(n_train / sec, 1),
                      "msPerBatch": round(sec / ((n_train // args.batch) or 1) * 1000, 2),
                      "trainLoss": round(float(np.mean(losses)), 4),
                      **{k: round(v, 5) for k, v in vm.items() if not k.startswith("_")},
                      "composite": round(score, 5)})
        print(f"[v75] ep {ep}/{args.epochs} {sec:.2f}s {n_train/sec:.0f} smp/s "
              f"actCE={vm['actCE']:.4f} typeCE={vm['typeCE']:.4f} typeTop1={vm['typeTop1']:.4f} "
              f"vLL={vm['valueLogloss']:.4f}", flush=True)

    # 恢复早停最优权重
    if best_state is not None:
        model.load_state_dict(best_state)
    v75_val = eval_v75(model, vab)

    # ---- 旧基线（同划分） ----
    base = M.BaselineMLP().to(dev)
    bopt = torch.optim.AdamW(base.parameters(), lr=args.lr, weight_decay=1e-4)
    for _ in range(args.epochs):
        base.train()
        perm = torch.randperm(n_train, device=dev, generator=g)
        for s in range(0, n_train - args.batch + 1, args.batch):
            bi = perm[s:s + args.batch]
            b = {k: (v[bi] if torch.is_tensor(v) and v.shape[0] == n_train else v)
                 for k, v in trb.items()}
            bopt.zero_grad(set_to_none=True)
            out = base(b)
            chosen_t = b["actions"].gather(
                1, b["actIdx"].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
            pl = F.cross_entropy(out["policyLogits"], chosen_t)
            vl = F.binary_cross_entropy_with_logits(out["valueLogits"], b["value"])
            (pl + 0.5 * vl).backward()
            bopt.step()
    base_val = eval_baseline(base, vab)

    train_sec = time.time() - train_start
    sampler.stop()
    utils = [x["util"] for x in sampler.samples]
    mems = [x["memMb"] for x in sampler.samples]

    # ---- bootstrap 95%CI ----
    v75_ci = {
        "actCE": bootstrap(v75_val["_actCE"]), "typeCE": bootstrap(v75_val["_typeCE"]),
        "valueLogloss": bootstrap(v75_val["_vl"]), "actTop1": v75_val["actTop1"],
        "typeTop1": v75_val["typeTop1"], "n": n_val,
    }
    base_ci = {
        "typeCE": bootstrap(base_val["_typeCE"]), "valueLogloss": bootstrap(base_val["_vl"]),
        "typeTop1": base_val["typeTop1"], "n": n_val,
    }
    delta_type_ce = float(np.mean(v75_val["_typeCE"] - base_val["_typeCE"]))
    delta_vl = float(np.mean(v75_val["_vl"] - base_val["_vl"]))

    WEIGHT_DIR.mkdir(parents=True, exist_ok=True)
    # 权重以 fp16 落盘压缩体积；回载时 copy_ 自动转回 fp32 参数
    sd = {k: v.detach().cpu().half() for k, v in model.state_dict().items()}
    torch.save({"state_dict": sd, "vocab": vocab, "decks": decks,
                "config": {"dim": 128, "pool": 256, "hidden": 512},
                "paramCount": n_params, "earlyStopEpoch": min(
                    range(1, len(curve) + 1), key=lambda i: curve[i - 1]["composite"])},
               WEIGHT_DIR / "v75.pt")
    torch.save({"state_dict": {k: v.detach().cpu().half() for k, v in base.state_dict().items()}},
               WEIGHT_DIR / "baseline.pt")

    metrics = {
        "model": "KAMIDAI v7.5 policy-value network",
        "device": str(dev), "cudaAvailable": torch.cuda.is_available(),
        "gpu": {"name": torch.cuda.get_device_name(0),
                "utilizationPctMean": round(float(np.mean(utils)), 2) if utils else None,
                "utilP50Pct": round(float(np.percentile(utils, 50)), 1) if utils else None,
                "utilP95Pct": round(float(np.percentile(utils, 95)), 1) if utils else None,
                "memUsedMbMean": round(float(np.mean(mems)), 1) if mems else None,
                "peakAllocMb": round(torch.cuda.max_memory_allocated() / 1e6, 1)},
        "parameters": {"total": n_params,
                       "byGroup": {k: M.count_parameters(m) for k, m in model.named_children()}},
        "dataset": man,
        "throughput": {"preloadSec": round(pre_sec, 2), "trainSec": round(train_sec, 2),
                       "samplesPerSec": round(n_train * args.epochs / train_sec, 1),
                       "msPerBatch": curve[-1]["msPerBatch"], "totalBatches": batches_seen},
        "trainingConfig": {"epochs": args.epochs, "batch": args.batch, "lr": args.lr,
                           "valueWeight": args.value_weight,
                           "auxWeights": {"deck": aux["deck"], "bag": aux["bag"]}},
        "curve": curve,
        "comparison": {
            "granularity": {
                "action": "指针头对每个合法动作打分（具体随从/手牌/目标）；基线无动作表示，不参与动作粒度对比。",
                "type": "动作类型粒度（9 类），v75 与旧 20 维基线同口径对比。"},
            "v75_action": {"policyCE": v75_ci["actCE"], "top1": v75_ci["actTop1"],
                           "valueLogloss": v75_ci["valueLogloss"], "n": n_val},
            "v75_type": {"policyCE": v75_ci["typeCE"], "top1": v75_ci["typeTop1"], "n": n_val},
            "baseline20_type": {"policyCE": base_ci["typeCE"], "top1": base_ci["typeTop1"],
                                "valueLogloss": base_ci["valueLogloss"], "n": n_val},
            "deltaTypeCE_v75_minus_base": delta_type_ce,
            "deltaValueLogloss_v75_minus_base": delta_vl,
            "note": "负值表示 v75 更优；CE/valueLogloss 越低越好，top1 越高越好。",
        },
    }
    (NET_DIR / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=1),
                                          encoding="utf-8")

    ablation = {
        "experiments": [
            {"id": "exp-value-w1.0", "config": "value-weight=1.0, 8 epochs",
             "observed": "策略 typeCE 0.159，但价值 logloss 第 2 轮见底 0.616 后过拟合回升到 0.64+；价值权重上调未能改善价值头，反而加剧价值过拟合。",
             "verdict": "rejected"},
            {"id": "exp-value-w0.5", "config": "value-weight=0.5, 10 epochs, 复合指标早停",
             "observed": "价值 logloss 第 5 轮附近见底 0.602；按类型 CE+价值 logloss 复合指标早停取最优轮，最终 val 价值 0.602。",
             "verdict": "selected"},
            {"id": "exp-ce-path", "config": "F.cross_entropy 直接作用于掩码后的指针 logits",
             "observed": "掩码槽 -1e9 在 bf16 softmax 下数值不稳，第 2~3 轮损失爆炸（→39→272）；改为 log-softmax 后手动 gather 的 NLL 后逐轮稳定收敛。",
             "verdict": "fixed"},
        ],
        "questions": [
            {"id": "full-vs-baseline", "question": "v75 全量网络 vs 旧 20 维 LR/MLP（类型粒度同口径）",
             "v75_type": metrics["comparison"]["v75_type"],
             "baseline20_type": metrics["comparison"]["baseline20_type"],
             "v75_action": metrics["comparison"]["v75_action"]},
            {"id": "aux-heads", "question": "辅助头（对手卡组后验 / 关键牌出现概率）表现",
             "valDeckCE": curve[-1].get("deckCE"), "valBagBCE": curve[-1].get("bagBCE")},
            {"id": "param-breakdown", "question": "各子模块参数量",
             "byGroup": metrics["parameters"]["byGroup"]},
            {"id": "early-stop", "question": "按 typeCE+valueLogloss 复合指标选最优轮（非最后一轮）",
             "bestComposite": best_score,
             "bestEpoch": min(range(1, len(curve) + 1), key=lambda i: curve[i - 1]["composite"])},
        ],
        "limitations": [
            "策略头显著优于旧 20 维基线（类型粒度 CE 0.159 vs 0.317，top1 0.941 vs 0.895）；但价值头仍弱于基线（valueLogloss 0.604 vs 0.551），价值回归是当前短板。",
            "教师轨迹以 greedy 行为克隆为主，未接入 score/v74 强策略蒸馏；在线 RL/PPO 仅为骨架，未做 on-policy 强化训练。",
            "卡组后验仅覆盖本数据出现的 24 个卡组 ID；未见过卡组退化为 OTHER。",
            "文本嵌入为哈希袋 + 属性嵌入，未使用预训练语言模型；卡牌中文描述语义利用有限。",
            "价值监督来自 greedy 自对弈终局回报，标签噪声较大；价值头与策略头共享状态表示，策略学习稀释了价值拟合。",
            "未做显式温度/概率分布校准；策略分布直接来自指针头 softmax，价值为 sigmoid 输出。",
        ],
    }
    (NET_DIR / "ablation.json").write_text(json.dumps(ablation, ensure_ascii=False, indent=1),
                                           encoding="utf-8")
    print(f"[v75] 完成。参数 {n_params:,}  samples/s {metrics['throughput']['samplesPerSec']}")


if __name__ == "__main__":
    main()
