#!/usr/bin/env python3
# KAMIDAI v7.7 · 诊断消融对照（同一固定轨迹上跑多组配置，CPU）
#
# 目的：定位 v76 在线闭环 PPO 更新后策略变弱的根因。所有组共用同一份 fixed.jsonl、同一 train/val 切分，
# 只改下列变量：掩码补零方向、观测归一化、优势裁剪、回报归一化、学习率/epoch、PPO ratio vs BC 混合、KL/clip。
#
# 输出：training/v77/ablation/ablation.json（各组最终指标 + 每轮曲线），不抢 GPU（强制 CPU）。
import argparse
import json
import os
import sys
import time
from collections import defaultdict

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "v75", "train"))

# ---------------------------------------------------------------- 数据装载（可控掩码）


def _feature(rec):
    if isinstance(rec.get("obsFeatures"), list):
        return np.asarray(rec["obsFeatures"], dtype=np.float32)
    return np.zeros(20, dtype=np.float32)


def load(path, action_dim, mask_pad):
    episodes, cur, ep_id = [], [], None
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            rid = rec.get("episodeId")
            if rid is not None and rid != ep_id:
                if cur:
                    episodes.append(cur)
                cur, ep_id = [], rid
            cur.append(rec)
            if rec.get("done"):
                episodes.append(cur)
                cur, ep_id = [], None
    if cur:
        episodes.append(cur)

    feats, masks, acts, oldlp, rew, val, done = [], [], [], [], [], [], []
    pad_val = 1.0 if mask_pad == "ones" else 0.0
    for ep in episodes:
        for r in ep:
            feats.append(_feature(r))
            m = np.asarray(r.get("legalMask") or [], dtype=np.float32)
            if m.size < action_dim:
                m = np.concatenate([m, np.full(action_dim - m.size, pad_val, dtype=np.float32)])
            masks.append(m[:action_dim])
            acts.append(int(r.get("action", 0)))
            oldlp.append(float(r.get("oldLogp", 0.0)))
            rew.append(float(r.get("reward", 0.0)))
            val.append(float(r.get("value", 0.0)))
            done.append(1.0 if r.get("done") else 0.0)
    return episodes, (np.asarray(feats), np.asarray(masks), np.asarray(acts),
                      np.asarray(oldlp), np.asarray(rew), np.asarray(val), np.asarray(done))


def compute_gae(rew, val, done, gamma=0.99, lam=0.95):
    adv = np.zeros(len(rew), dtype=np.float32)
    ret = np.zeros(len(rew), dtype=np.float32)
    bounds = [0]
    for i, d in enumerate(done):
        if d > 0 and i + 1 < len(rew):
            bounds.append(i + 1)
    for start in bounds:
        end = start
        while end < len(rew) and done[end] == 0:
            end += 1
        last = 0.0
        for t in range(end, start - 1, -1):
            nt = 1.0 - done[t]
            nv = val[t + 1] if t + 1 <= end else 0.0
            delta = rew[t] + gamma * nv * nt - val[t]
            last = delta + gamma * lam * nt * last
            adv[t] = last
            ret[t] = last + val[t]
    return adv, ret


class ActorCritic(nn.Module):
    def __init__(self, feat_dim, action_dim, hidden=64):
        super().__init__()
        self.body = nn.Sequential(nn.Linear(feat_dim, hidden), nn.ReLU(), nn.Linear(hidden, hidden), nn.ReLU())
        self.policy_head = nn.Linear(hidden, action_dim)
        self.value_head = nn.Linear(hidden, 1)

    def forward(self, feat, mask):
        h = self.body(feat)
        logits = self.policy_head(h)
        logits = logits.masked_fill(mask < 0.5, -1e9)
        return logits, self.value_head(h).squeeze(-1)

    def log_prob(self, logits, action):
        return F.log_softmax(logits, dim=-1).gather(1, action.unsqueeze(-1)).squeeze(-1)


def split_idx(episodes, val_ratio, seed):
    rng = np.random.default_rng(seed + 1)
    order = rng.permutation(len(episodes))
    n_val = max(1, int(round(len(episodes) * val_ratio))) if len(episodes) > 1 else 0
    val_eps = set(order[:n_val].tolist())
    tr, va, cursor = [], [], 0
    for ei, ep in enumerate(episodes):
        (va if ei in val_eps else tr).extend(range(cursor, cursor + len(ep)))
        cursor += len(ep)
    return np.asarray(tr), np.asarray(va)


def run(cfg, feats, masks, acts, oldlp, rew, val, done, train_idx, val_idx, device, action_dim):
    # 观测归一化（只从 train 统计）
    if cfg["obs_norm"]:
        mu = feats[train_idx].mean(0)
        sd = feats[train_idx].std(0) + 1e-6
        feats_t = (feats - mu) / sd
    else:
        feats_t = feats.copy()

    adv_np, ret_np = compute_gae(rew, val, done, cfg["gamma"], cfg["lam"])
    adv = adv_np.copy()
    # 优势全局归一化 + 裁剪
    adv = (adv - adv[train_idx].mean()) / (adv[train_idx].std() + 1e-8)
    adv = np.clip(adv, -cfg["adv_clip"], cfg["adv_clip"])
    ret = ret_np.copy()
    if cfg["return_norm"]:
        rmu, rsd = ret[train_idx].mean(), ret[train_idx].std() + 1e-6
        ret_n = (ret - rmu) / rsd
    else:
        rmu, rsd, ret_n = 0.0, 1.0, ret

    X = torch.tensor(feats_t, dtype=torch.float32, device=device)
    M = torch.tensor(masks, dtype=torch.float32, device=device)
    A = torch.tensor(acts, dtype=torch.long, device=device)
    OL = torch.tensor(oldlp, dtype=torch.float32, device=device)
    ADV = torch.tensor(adv, dtype=torch.float32, device=device)
    R = torch.tensor(ret_n, dtype=torch.float32, device=device)
    tr = torch.tensor(train_idx, dtype=torch.long, device=device)
    va = torch.tensor(val_idx, dtype=torch.long, device=device) if len(val_idx) else None

    feat_dim = X.shape[1]
    model = ActorCritic(feat_dim, action_dim, cfg["hidden"]).to(device)
    anchor = ActorCritic(feat_dim, action_dim, cfg["hidden"]).to(device)
    anchor.load_state_dict(model.state_dict())
    for p in anchor.parameters():
        p.requires_grad_(False)
    opt = torch.optim.Adam(model.parameters(), lr=cfg["lr"])

    @torch.no_grad()
    def evaluate():
        if va is None or len(va) == 0:
            return {}
        logits, vpred = model(X[va], M[va])
        logp = F.log_softmax(logits, dim=-1)
        ce = F.nll_loss(logp, A[va])
        top1 = (logits.argmax(-1) == A[va]).float().mean()
        vmse = F.mse_loss(vpred, R[va])
        return {"val_policy_ce": float(ce), "val_top1": float(top1), "val_value_mse": float(vmse), "val_n": int(len(va))}

    init_metrics = evaluate()
    history = []
    rng = np.random.default_rng(cfg["seed"])
    for epoch in range(1, cfg["epochs"] + 1):
        idx = tr[rng.permutation(len(tr))]
        acc = defaultdict(float)
        nb = 0
        for s in range(0, len(idx), cfg["batch_size"]):
            b = idx[s:s + cfg["batch_size"]]
            logits, vpred = model(X[b], M[b])
            logp = model.log_prob(logits, A[b])
            ratio = torch.exp(logp - OL[b])

            if cfg["policy_mode"] == "bc":
                policy_loss = F.nll_loss(F.log_softmax(logits, dim=-1), A[b])
            else:
                surr1 = ratio * ADV[b]
                surr2 = torch.clamp(ratio, 1 - cfg["clip"], 1 + cfg["clip"]) * ADV[b]
                ppo = -torch.min(surr1, surr2).mean()
                bc = F.nll_loss(F.log_softmax(logits, dim=-1), A[b])
                policy_loss = ppo if cfg["policy_mode"] == "ppo" else (1 - cfg["bc_coef"]) * ppo + cfg["bc_coef"] * bc

            value_loss = F.mse_loss(vpred, R[b])
            entropy = -(F.log_softmax(logits, dim=-1) * F.softmax(logits, dim=-1)).sum(-1).mean()
            with torch.no_grad():
                anchor_logits, _ = anchor(X[b], M[b])
            akl = (F.log_softmax(logits, -1) * (F.log_softmax(logits, -1) - F.log_softmax(anchor_logits, -1))).sum(-1).mean()
            loss = policy_loss + cfg["value_coef"] * value_loss - cfg["ent_coef"] * entropy + cfg["kl_coef"] * akl

            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()

            with torch.no_grad():
                approx_kl = (OL[b] - logp).mean()
                clipfrac = ((ratio - 1).abs() > cfg["clip"]).float().mean()
            acc["policy_loss"] += policy_loss.item()
            acc["value_loss"] += value_loss.item()
            acc["entropy"] += entropy.item()
            acc["approx_kl"] += approx_kl.item()
            acc["anchor_kl"] += akl.item()
            acc["clipfrac"] += clipfrac.item()
            nb += 1
        m = {k: v / nb for k, v in acc.items()}
        m["epoch"] = epoch
        m.update(evaluate())
        history.append(m)

    final = history[-1] if history else {}
    return {"config": cfg, "init": init_metrics, "history": history, "final": final,
            "ret_mean": float(rmu), "ret_std": float(rsd)}


BASE = dict(
    mask_pad="ones", obs_norm=False, adv_clip=3.0, return_norm=False,
    lr=3e-4, epochs=3, clip=0.2, kl_coef=0.05, value_coef=0.5, ent_coef=0.01,
    bc_coef=0.0, policy_mode="ppo", gamma=0.99, lam=0.95, hidden=64, batch_size=256, seed=7701,
)

GROUPS = {
    "A_v76_baseline": {},
    "B_mask_pad_zeros": {"mask_pad": "zeros"},
    "C_mask_zero_obs_norm": {"mask_pad": "zeros", "obs_norm": True},
    "D_adv_ret_norm": {"mask_pad": "zeros", "obs_norm": True, "return_norm": True, "lr": 1e-4, "epochs": 2},
    "E_bc_only": {"mask_pad": "zeros", "obs_norm": True, "policy_mode": "bc", "lr": 1e-3, "epochs": 3},
    "F_v77_candidate": {"mask_pad": "zeros", "obs_norm": True, "return_norm": True, "lr": 1e-4, "epochs": 2,
                        "policy_mode": "ppo_bc", "bc_coef": 0.5, "kl_coef": 0.02, "adv_clip=3": 3.0},
}

# 修正 key 里夹带的 =3 占位（兼容写法）
def clean(g):
    out = dict(BASE)
    for k, v in g.items():
        if "=" in k and v == 3.0:
            k = k.split("=")[0]
        out[k] = v
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--traj", default=os.path.join(ROOT, "training", "v77", "ablation", "fixed.jsonl"))
    ap.add_argument("--out", default=os.path.join(ROOT, "training", "v77", "ablation", "ablation.json"))
    ap.add_argument("--val-ratio", type=float, default=0.2)
    args = ap.parse_args()

    device = torch.device("cpu")  # 强制 CPU，不抢后台 GPU
    # 先确定 action_dim
    episodes, (feats, masks, acts, oldlp, rew, val, done) = load(args.traj, 1, "zeros")
    action_dim = max(16, int(acts.max()) + 1)
    train_idx, val_idx = split_idx(episodes, args.val_ratio, 7701)
    print(f"[ablate] episodes={len(episodes)} decisions={len(acts)} action_dim={action_dim} "
          f"train={len(train_idx)} val={len(val_idx)}")

    results = {}
    for name, overrides in GROUPS.items():
        cfg = clean(overrides)
        _, (feats, masks, acts, oldlp, rew, val, done) = load(args.traj, action_dim, cfg["mask_pad"])
        t0 = time.time()
        res = run(cfg, feats, masks, acts, oldlp, rew, val, done, train_idx, val_idx, device, action_dim)
        res["wall_sec"] = round(time.time() - t0, 2)
        results[name] = res
        f = res["final"]
        print(f"[ablate] {name}: CE={f.get('val_policy_ce')} top1={f.get('val_top1')} "
              f"vmse={f.get('val_value_mse')} clip={f.get('clipfrac')} kl={f.get('approx_kl')} ent={f.get('entropy')} "
              f"({res['wall_sec']}s)")

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump({"schema": "v77-ablation/1", "traj": args.traj, "action_dim": action_dim,
                   "train_n": int(len(train_idx)), "val_n": int(len(val_idx)), "results": results},
                  fh, ensure_ascii=False, indent=2)
    print(f"[ablate] -> {args.out}")


if __name__ == "__main__":
    main()
