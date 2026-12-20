#!/usr/bin/env python3
# KAMIDAI v7.6 · 在线 PPO / actor-critic 批量微调（PyTorch，可 CPU / CUDA）
#
# 输入轨迹 JSONL（由 v76 auto-loop 产局落盘），每行一条决策记录：
#   {
#     "episodeId": "ep-0001", "player": "player", "deckId": "ladder_...",
#     "obsFeatures": [f0..f19],          # 状态特征（维度自适应；缺省 20）
#     "legalMask":   [1,1,0,...],        # 合法动作掩码（维度自适应；缺省 16）
#     "action": 3, "oldLogp": -0.42,
#     "reward": 0.0, "value": 0.5, "done": false
#   }
#
# 实现要素（真更新，非骨架兜底）：
#   · GAE（gamma / lambda 可调），按 episode 边界回传，价值自举到终局回报
#   · PPO clipped surrogate（clip_ratio=0.2），minibatch SGD，多 epoch
#   · KL 锚定：对冻结的本轮起始策略（anchor）算分布 KL 惩罚
#   · 值头 MSE、熵正则、近似 KL、clip 比例监控
#   · 按 episode 划分 train/val（防同局决策跨集合泄漏），输出 val policy CE / top1 / value MSE
#
# 合规：只读 src/ 产物口径；不修改 expert-weights.js；检查点落 training/v75/loop/checkpoints/。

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


# ---------------------------------------------------------------- 数据装载

def _feature(rec):
    if isinstance(rec.get("obsFeatures"), list):
        return np.asarray(rec["obsFeatures"], dtype=np.float32)
    obs = rec.get("obs") or {}
    if isinstance(obs.get("f"), list):
        return np.asarray(obs["f"], dtype=np.float32)
    if isinstance(obs.get("features"), list):
        return np.asarray(obs["features"], dtype=np.float32)
    return np.zeros(20, dtype=np.float32)


def _mask(rec, action_dim):
    mask = rec.get("legalMask") or rec.get("legal")
    if isinstance(mask, list):
        m = np.asarray(mask, dtype=np.float32)
        if m.size < action_dim:
            m = np.concatenate([m, np.ones(action_dim - m.size, dtype=np.float32)])
        return m[:action_dim]
    return np.ones(action_dim, dtype=np.float32)


def load_trajectories(path):
    """按 episodeId 分组；无 episodeId 时按 done 边界切分。"""
    episodes = []
    current = []
    ep_id = None
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            rid = rec.get("episodeId")
            if rid is not None and rid != ep_id:
                if current:
                    episodes.append(current)
                current = []
                ep_id = rid
            current.append(rec)
            if rec.get("done"):
                episodes.append(current)
                current = []
                ep_id = None
    if current:
        episodes.append(current)

    if not episodes:
        raise ValueError(f"轨迹文件为空或无有效记录: {path}")

    feat_dim = max(_feature(r).size for ep in episodes for r in ep)
    # 动作维自适应：批内最大动作下标 +1（引擎一回合可给出 >16 个合法动作）。
    action_dim = max(16, max(int(r.get("action", 0)) + 1 for ep in episodes for r in ep))
    return episodes, feat_dim, action_dim


def build_tensors(episodes, feat_dim, action_dim, device):
    feats, masks, actions, old_logp, rewards, values, dones = [], [], [], [], [], [], []
    for ep in episodes:
        for r in ep:
            feats.append(_feature(r))
            masks.append(_mask(r, action_dim))
            actions.append(int(r.get("action", 0)))
            old_logp.append(float(r.get("oldLogp", 0.0)))
            rewards.append(float(r.get("reward", 0.0)))
            values.append(float(r.get("value", 0.0)))
            dones.append(1.0 if r.get("done") else 0.0)
    return (
        torch.tensor(np.asarray(feats), dtype=torch.float32, device=device),
        torch.tensor(np.asarray(masks), dtype=torch.float32, device=device),
        torch.tensor(np.asarray(actions), dtype=torch.long, device=device),
        torch.tensor(np.asarray(old_logp), dtype=torch.float32, device=device),
        torch.tensor(np.asarray(rewards), dtype=torch.float32, device=device),
        torch.tensor(np.asarray(values), dtype=torch.float32, device=device),
        torch.tensor(np.asarray(dones), dtype=torch.float32, device=device),
    )


def compute_gae(rewards, values, dones, gamma=0.99, lam=0.95):
    """逐 episode 计算 GAE 优势与回报；返回与记录对齐的 numpy 数组。"""
    adv = np.zeros(len(rewards), dtype=np.float32)
    ret = np.zeros(len(rewards), dtype=np.float32)
    bounds = [0]
    for i, d in enumerate(dones):
        if d > 0 and i + 1 < len(rewards):
            bounds.append(i + 1)
    for start in bounds:
        end = start
        while end < len(rewards) and dones[end] == 0:
            end += 1
        last_gae = 0.0
        for t in range(end, start - 1, -1):
            next_nonterminal = 1.0 - dones[t]
            next_value = values[t + 1] if t + 1 <= end else 0.0
            delta = rewards[t] + gamma * next_value * next_nonterminal - values[t]
            last_gae = delta + gamma * lam * next_nonterminal * last_gae
            adv[t] = last_gae
            ret[t] = last_gae + values[t]
    return adv, ret


# ---------------------------------------------------------------- 模型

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
        value = self.value_head(h).squeeze(-1)
        return logits, value

    def log_prob(self, logits, action):
        return F.log_softmax(logits, dim=-1).gather(1, action.unsqueeze(-1)).squeeze(-1)


def distribution_kl(logits_p, logits_ref):
    """KL(pi_p || pi_ref)，按合法动作分布逐样本取均值。"""
    logp = F.log_softmax(logits_p, dim=-1)
    logref = F.log_softmax(logits_ref, dim=-1)
    p = logp.exp()
    return (p * (logp - logref)).sum(-1).mean()


# ---------------------------------------------------------------- 训练循环

def pick_device(args):
    """auto/CPU 一律走 CPU：后台另有 14M GPU 训练，本闭环不抢占显存；显式 --device cuda 才用 GPU。"""
    if args.device == "cuda":
        return torch.device("cuda")
    return torch.device("cpu")


def train(args):
    device = pick_device(args)
    print(f"[ppo] device={device} cuda_available={torch.cuda.is_available()}")

    episodes, feat_dim, action_dim = load_trajectories(args.traj)
    print(f"[ppo] episodes={len(episodes)} decisions={sum(len(e) for e in episodes)} feat_dim={feat_dim} action_dim={action_dim}")

    feat, mask, action, old_logp, reward, value, done = build_tensors(episodes, feat_dim, action_dim, device)
    adv_np, ret_np = compute_gae(reward.cpu().numpy(), value.cpu().numpy(), done.cpu().numpy(), args.gamma, args.lam)
    adv = torch.tensor(adv_np, dtype=torch.float32, device=device)
    ret = torch.tensor(ret_np, dtype=torch.float32, device=device)
    adv = (adv - adv.mean()) / (adv.std() + 1e-8)

    # 按 episode 划分 train/val（防止同一局的决策跨集合泄漏）。
    ep_lens = [len(ep) for ep in episodes]
    ep_rng = np.random.default_rng(args.seed + 1)
    ep_order = ep_rng.permutation(len(episodes))
    n_val_ep = max(1, int(round(len(episodes) * args.val_ratio))) if len(episodes) > 1 else 0
    val_eps = set(ep_order[:n_val_ep].tolist())
    train_idx, val_idx = [], []
    cursor = 0
    for ei, ln in enumerate(ep_lens):
        (val_idx if ei in val_eps else train_idx).extend(range(cursor, cursor + ln))
        cursor += ln
    train_idx = torch.tensor(train_idx, dtype=torch.long, device=device)
    val_idx = torch.tensor(val_idx, dtype=torch.long, device=device) if val_idx else None

    model = ActorCritic(feat_dim, action_dim, args.hidden).to(device)
    # anchor：冻结的本轮起始策略（KL 锚定基准），不参与反传。
    anchor = ActorCritic(feat_dim, action_dim, args.hidden).to(device)
    anchor.load_state_dict(model.state_dict())
    for p in anchor.parameters():
        p.requires_grad_(False)

    @torch.no_grad()
    def evaluate_val():
        if val_idx is None or len(val_idx) == 0:
            return {"val_policy_ce": None, "val_top1": None, "val_value_mse": None, "val_n": 0}
        logits, vpred = model(feat[val_idx], mask[val_idx])
        logp = F.log_softmax(logits, dim=-1)
        ce = F.nll_loss(logp, action[val_idx])
        top1 = (logits.argmax(-1) == action[val_idx]).float().mean()
        vmse = F.mse_loss(vpred, ret[val_idx])
        return {"val_policy_ce": float(ce), "val_top1": float(top1), "val_value_mse": float(vmse), "val_n": int(len(val_idx))}

    opt = torch.optim.Adam(model.parameters(), lr=args.lr)
    n = feat.shape[0]
    metrics = []
    rng = np.random.default_rng(args.seed)

    for epoch in range(1, args.epochs + 1):
        idx = train_idx[rng.permutation(len(train_idx))]
        ep_loss = ep_pol = ep_val = ep_ent = ep_kl = ep_anchor_kl = ep_clipfrac = 0.0
        nb = 0
        for start in range(0, len(idx), args.batch_size):
            b = idx[start:start + args.batch_size]
            logits, vpred = model(feat[b], mask[b])
            logp = model.log_prob(logits, action[b])
            ratio = torch.exp(logp - old_logp[b])
            surr1 = ratio * adv[b]
            surr2 = torch.clamp(ratio, 1 - args.clip, 1 + args.clip) * adv[b]
            policy_loss = -torch.min(surr1, surr2).mean()
            value_loss = F.mse_loss(vpred, ret[b])
            entropy = -(F.log_softmax(logits, dim=-1) * F.softmax(logits, dim=-1)).sum(-1).mean()

            with torch.no_grad():
                anchor_logits, _ = anchor(feat[b], mask[b])
            anchor_kl = distribution_kl(logits, anchor_logits)

            loss = policy_loss + args.value_coef * value_loss - args.ent_coef * entropy + args.kl_coef * anchor_kl

            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()

            with torch.no_grad():
                approx_kl = (old_logp[b] - logp).mean()
                clipfrac = ((ratio - 1).abs() > args.clip).float().mean()
            ep_loss += loss.item(); ep_pol += policy_loss.item(); ep_val += value_loss.item()
            ep_ent += entropy.item(); ep_kl += approx_kl.item(); ep_anchor_kl += anchor_kl.item()
            ep_clipfrac += clipfrac.item(); nb += 1

        val_metrics = evaluate_val()
        m = {
            "epoch": epoch, "loss": ep_loss / nb, "policy_loss": ep_pol / nb, "value_loss": ep_val / nb,
            "entropy": ep_ent / nb, "approx_kl": ep_kl / nb, "anchor_kl": ep_anchor_kl / nb,
            "clipfrac": ep_clipfrac / nb, "mean_return": float(ret.mean()), "mean_value": float(vpred.detach().mean()) if n else 0.0,
            "train_n": int(len(train_idx)), "val_n": val_metrics["val_n"],
            "val_policy_ce": val_metrics["val_policy_ce"], "val_top1": val_metrics["val_top1"], "val_value_mse": val_metrics["val_value_mse"],
        }
        metrics.append(m)
        top1 = f" top1={m['val_top1']:.3f}" if m['val_top1'] is not None else ""
        print(f"[ppo] epoch {epoch}/{args.epochs} pol={m['policy_loss']:.4f} val={m['value_loss']:.4f} ent={m['entropy']:.4f} kl={m['approx_kl']:.4f} akl={m['anchor_kl']:.4f} clip={m['clipfrac']:.3f}{top1}")

    os.makedirs(args.out, exist_ok=True)
    ckpt = os.path.join(args.out, "ppo-checkpoint.pt")
    torch.save({
        "state_dict": model.state_dict(), "feat_dim": feat_dim, "action_dim": action_dim, "hidden": args.hidden,
        "config": vars(args), "metrics": metrics,
    }, ckpt)
    with open(os.path.join(args.out, "ppo-metrics.jsonl"), "w", encoding="utf-8") as fh:
        for m in metrics:
            fh.write(json.dumps(m, ensure_ascii=False) + "\n")
    summary = {
        "schema": "v76-ppo/1", "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "device": str(device),
        "episodes": len(episodes), "decisions": n, "feat_dim": feat_dim, "action_dim": action_dim,
        "epochs": args.epochs, "final": metrics[-1] if metrics else None,
        "note": "PPO 真更新结果；大样本目标（1000w 局级）为框架口径，未跑完不在此伪造胜率。",
    }
    with open(os.path.join(args.out, "ppo-summary.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=2)
    print(f"[ppo] checkpoint -> {ckpt}")
    return summary


def main():
    ap = argparse.ArgumentParser(description="KAMIDAI v7.6 PPO actor-critic 批量微调")
    ap.add_argument("--traj", required=True, help="轨迹 JSONL 路径")
    ap.add_argument("--out", default="training/v75/loop/checkpoints", help="检查点输出目录")
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--batch-size", type=int, default=256)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--clip", type=float, default=0.2)
    ap.add_argument("--kl-coef", type=float, default=0.05)
    ap.add_argument("--value-coef", type=float, default=0.5)
    ap.add_argument("--ent-coef", type=float, default=0.01)
    ap.add_argument("--gamma", type=float, default=0.99)
    ap.add_argument("--lam", type=float, default=0.95)
    ap.add_argument("--hidden", type=int, default=64)
    ap.add_argument("--val-ratio", type=float, default=0.2)
    ap.add_argument("--seed", type=int, default=7501)
    ap.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    ap.add_argument("--smoke", action="store_true", help="小样本冒烟：2 epoch，落盘 metrics")
    args = ap.parse_args()
    if args.smoke:
        args.epochs = min(args.epochs, 2)
    train(args)


if __name__ == "__main__":
    sys.exit(main())
