"""KAMIDAI v7.8 · V77Net 真 RL：PPO/AWR 训练（on-policy rollout 回灌）。

输入：`scripts/v78-rl-rollout.mjs` 落盘的 on-policy 轨迹 jsonl（obs / legalActions /
selected actionIndex / oldLogp / value / entropy / terminalReward / outcome / episodeId）。

流程：
  1. 按 episodeId 分组保序；`encode_row` 重编码为定长张量（只读复用 v77 编码/批次/模型）。
  2. 逐回合 GAE（γ/λ 可配），价值目标 = 回报；优势归一化。
  3. PPO clip 更新策略头 + 价值头；叠加可选 BC（课程 bcWeight）模仿被选动作；熵正则。
  4. candidate 存到新目录，**不覆盖** `weights-v78-full-best.pt` / expert-weights.js。

不修改 training/v77 共享文件；不 bump/build/push。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from training.v77.encoding import encode_row, load_vocab  # noqa: E402
from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402


def load_records(path: Path) -> List[dict]:
    recs: List[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            recs.append(json.loads(line))
    return recs


def encode_records(recs: List[dict], vocab: Dict) -> Tuple[Dict[str, np.ndarray], List[dict]]:
    """重编码；返回按记录对齐的数组与有效元信息（含 episodeId / oldLogp / value / reward）。"""
    cols: Dict[str, List] = {k: [] for k in SHARD_KEYS}
    meta: List[dict] = []
    skipped = 0
    for r in recs:
        obs = r.get("obs") or {}
        me = obs.get("self") or {}
        foe = obs.get("opponent") or {}
        outcome = float(r.get("outcome", 0.5))
        winner_side = r.get("side") if outcome == 1 else None
        row = {
            "gameId": str(r.get("episodeId", "")),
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
            skipped += 1
            continue
        ex["value"] = np.float32(outcome)
        for k in SHARD_KEYS:
            cols[k].append(ex[k])
        meta.append({
            "episodeId": r.get("episodeId", ""),
            "oldLogp": float(r.get("oldLogp", 0.0) or 0.0),
            "valuePred": float(r.get("value", 0.5) or 0.5),
            "terminalReward": float(r.get("terminalReward", outcome)),
            "outcome": outcome,
            "opponent": r.get("opponent", ""),
        })
    arr = {k: np.asarray(v) for k, v in cols.items()}
    arr["_skipped"] = skipped
    return arr, meta


def compute_gae(meta: List[dict], gamma: float, lam: float) -> Tuple[np.ndarray, np.ndarray]:
    """按 episode 分组算 GAE 与回报目标。返回 advantage[R]、return_target[R]。"""
    adv = np.zeros(len(meta), dtype=np.float32)
    ret = np.zeros(len(meta), dtype=np.float32)
    order: Dict[str, List[int]] = {}
    for i, m in enumerate(meta):
        order.setdefault(m["episodeId"], []).append(i)
    for _, idx in order.items():
        T = len(idx)
        values = np.array([meta[i]["valuePred"] for i in idx], dtype=np.float32)
        rewards = np.zeros(T, dtype=np.float32)
        rewards[-1] = meta[idx[-1]]["terminalReward"]
        gae = 0.0
        for t in reversed(range(T)):
            v_next = values[t + 1] if t + 1 < T else 0.0
            delta = rewards[t] + gamma * v_next - values[t]
            gae = delta + gamma * lam * gae
            adv[idx[t]] = gae
            ret[idx[t]] = gae + values[t]
    return adv, ret


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rollout", default=str(ROOT / "training" / "v78-ppo" / "rl-trajectories.jsonl"))
    ap.add_argument("--weights", default=str(ROOT / "training" / "v77" / "weights-v78-full-best.pt"))
    ap.add_argument("--out-dir", default=str(ROOT / "training" / "v78-ppo" / "candidate-rl"))
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--batch", type=int, default=128)
    ap.add_argument("--lr", type=float, default=3e-5)
    ap.add_argument("--gamma", type=float, default=0.99)
    ap.add_argument("--lam", type=float, default=0.95)
    ap.add_argument("--clip", type=float, default=0.2)
    ap.add_argument("--ent-coef", type=float, default=0.01)
    ap.add_argument("--value-coef", type=float, default=0.5)
    ap.add_argument("--bc-coef", type=float, default=0.3)
    ap.add_argument("--val-mod", type=int, default=5)
    ap.add_argument("--value-target", choices=["lambda_return", "mixed", "outcome"],
                    default="lambda_return",
                    help="价值目标：lambda_return=λ-return(clip[0,1])；mixed=α·λ-return+(1-α)·终局；outcome=仅终局0/1")
    ap.add_argument("--value-mix", type=float, default=1.0,
                    help="mixed 模式下 λ-return 权重 α（0~1）")
    ap.add_argument("--kl-stop", type=float, default=0.08, help="epoch 平均 approxKL 上限，超过则早停（0 关闭）")
    ap.add_argument("--max-grad-norm", type=float, default=1.0)
    ap.add_argument("--device", default="cuda")
    ap.add_argument("--seed", type=int, default=771201)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device(args.device if (args.device != "cuda" or torch.cuda.is_available()) else "cpu")

    recs = load_records(Path(args.rollout))
    if len(recs) < 32:
        raise SystemExit(f"记录数不足（{len(recs)} < 32），无法做 RL 更新")

    vocab = load_vocab()
    arr, meta = encode_records(recs, vocab)
    n = len(meta)
    print(f"[v78-ppo] 有效记录 {n}（编码跳过 {arr['_skipped']}），回合 {len({m['episodeId'] for m in meta})}")

    adv, ret = compute_gae(meta, args.gamma, args.lam)
    # 价值目标对齐 λ-return（TD(λ) 回报 = GAE + V_old）；按模式生成标签，clip 到 [0,1] 供价值头 BCE。
    ret_clip = np.clip(ret, 0.0, 1.0)
    outcome_arr = np.array([m["outcome"] for m in meta], dtype=np.float32)
    if args.value_target == "lambda_return":
        value_target = ret_clip
    elif args.value_target == "mixed":
        a = min(1.0, max(0.0, args.value_mix))
        value_target = a * ret_clip + (1 - a) * outcome_arr
    else:
        value_target = outcome_arr
    arr["value"] = value_target.astype(np.float32)
    # 按 episode 哈希切 val，防同局泄漏
    import zlib
    gid_hash = np.array([zlib.crc32(m["episodeId"].encode()) % args.val_mod for m in meta])
    tr_idx = np.where(gid_hash != 0)[0]
    va_idx = np.where(gid_hash == 0)[0]

    ck = torch.load(args.weights, map_location=device, weights_only=False)
    model = V77Net(vocab, len(ck.get("decks") or []), dropout=0.1).to(device)
    res = model.load_state_dict(ck["stateDict"])
    if res.missing_keys or res.unexpected_keys:
        raise RuntimeError(f"权重加载不一致 {res.missing_keys} / {res.unexpected_keys}")
    model.train()

    opt = torch.optim.Adam(model.parameters(), lr=args.lr, weight_decay=1e-4)

    adv_t = torch.from_numpy(adv).to(device)
    ret_t = torch.from_numpy(ret).to(device)
    adv_std = float(adv_t[tr_idx].std()) + 1e-6
    adv_norm = adv_t / adv_std

    def metrics_on(sel: np.ndarray) -> Dict[str, float]:
        if len(sel) == 0:
            return {"n": 0}
        model.eval()
        ce = vll = top1 = cons = 0.0
        with torch.no_grad():
            for s in range(0, len(sel), 256):
                b = make_batch(arr, sel[s:s + 256], device)
                out = model(b)
                logits = out["policyLogits"].float().masked_fill(~b["actMask"].bool(), -1e9)
                ce += float(F.cross_entropy(logits, b["act_idx"]) * len(b["act_idx"]))
                top1 += float((logits.argmax(-1) == b["act_idx"]).float().sum())
                p = out["value"].float().clamp(1e-6, 1 - 1e-6)
                vll += float(F.binary_cross_entropy(p, b["value"], reduction="sum"))
        model.train()
        N = len(sel)
        return {"n": N, "CE": round(ce / N, 4), "top1": round(top1 / N, 4), "valueLogloss": round(vll / N, 4)}

    history: List[dict] = []
    t0 = time.time()
    for ep in range(1, args.epochs + 1):
        perm = np.random.permutation(tr_idx)
        losses, nll_sum, val_sum, ent_sum, kl_sum = [], [], [], [], []
        for s in range(0, len(perm), args.batch):
            sel = perm[s:s + args.batch]
            b = make_batch(arr, sel, device)
            out = model(b)
            logits = out["policyLogits"].float()
            mask = b["actMask"].bool()
            logits = logits.masked_fill(~mask, -1e9)
            logp = F.log_softmax(logits, dim=-1)
            ai = b["act_idx"]
            new_logp = logp.gather(1, ai.unsqueeze(1)).squeeze(1)
            old_logp = torch.tensor([meta[i]["oldLogp"] for i in sel], device=device)
            ratio = torch.exp(new_logp - old_logp)
            adv_b = adv_norm[sel]
            clipped = torch.clamp(ratio, 1 - args.clip, 1 + args.clip)
            ppo = -torch.min(ratio * adv_b, clipped * adv_b).mean()

            p = out["value"].float().clamp(1e-6, 1 - 1e-6)
            vloss = F.binary_cross_entropy(p, b["value"])

            probs = logp.exp()
            ent = -(probs[mask] * logp[mask]).sum() / mask.shape[0]
            bc = F.cross_entropy(logits, ai)

            loss = ppo + args.value_coef * vloss - args.ent_coef * ent + args.bc_coef * bc
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), args.max_grad_norm)
            opt.step()

            losses.append(float(loss.detach()))
            nll_sum.append(float(ppo.detach())); val_sum.append(float(vloss.detach()))
            ent_sum.append(float(ent.detach()))
            kl = (old_logp - new_logp).mean()
            kl_sum.append(float(kl.detach()))

        vm = metrics_on(va_idx)
        mean_kl = float(np.mean(kl_sum))
        history.append({
            "epoch": ep,
            "trainLoss": round(float(np.mean(losses)), 4),
            "ppo": round(float(np.mean(nll_sum)), 4),
            "value": round(float(np.mean(val_sum)), 4),
            "entropy": round(float(np.mean(ent_sum)), 4),
            "approxKL": round(mean_kl, 4),
            "val": vm,
        })
        print(f"[v78-ppo] ep{ep} loss={history[-1]['trainLoss']} ppo={history[-1]['ppo']} "
              f"value={history[-1]['value']} ent={history[-1]['entropy']} KL={history[-1]['approxKL']} val={vm}")
        if args.kl_stop > 0 and mean_kl > args.kl_stop:
            print(f"[v78-ppo] KL 早停：{mean_kl:.4f} > {args.kl_stop}（ep{ep} 后停止）")
            break

    # 保存 candidate（不覆盖源权重）
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    cand = out_dir / "candidate.pt"
    torch.save({"stateDict": model.state_dict(), "decks": ck.get("decks") or [],
                "sourceWeights": args.weights,
                "rollout": args.rollout, "epoch": args.epochs, "meta": {
                    "records": n, "train": len(tr_idx), "val": len(va_idx),
                    "gamma": args.gamma, "lam": args.lam, "clip": args.clip,
                    "lr": args.lr, "bcCoef": args.bc_coef, "entCoef": args.ent_coef,
                    "valueTarget": args.value_target, "valueMix": args.value_mix,
                    "klStop": args.kl_stop, "earlyStopped": len(history) < args.epochs,
                    "history": history, "wallSec": round(time.time() - t0, 1)}},
                cand)

    summary = {
        "schema": "v78-rl-ppo/1", "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "sourceWeights": args.weights, "candidate": str(cand),
        "records": n, "train": len(tr_idx), "val": len(va_idx),
        "config": {"gamma": args.gamma, "lam": args.lam, "clip": args.clip, "lr": args.lr,
                   "epochs": args.epochs, "batch": args.batch, "entCoef": args.ent_coef,
                   "valueCoef": args.value_coef, "bcCoef": args.bc_coef,
                   "valueTarget": args.value_target, "valueMix": args.value_mix,
                   "klStop": args.kl_stop, "maxGradNorm": args.max_grad_norm},
        "valueTargetFormula": {
            "lambda_return": "G_t = GAE_t + V_old(s_t)；标签 = clip(G_t, 0, 1)，价值头 BCE",
            "mixed": "标签 = α·clip(G_t,0,1) + (1-α)·终局 outcome；α=valueMix",
            "outcome": "标签 = 终局 outcome（0/0.5/1），未用回报",
        }[args.value_target],
        "history": history,
        "note": "PPO on-policy 回灌；价值目标按 λ-return 对齐；BC 项为课程 bcWeight 模仿被选动作；未覆盖源权重。",
    }
    (out_dir / "ppo-summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[v78-ppo] candidate 保存：{cand}")


if __name__ == "__main__":
    main()
