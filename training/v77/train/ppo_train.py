#!/usr/bin/env python3
# KAMIDAI v7.7 · 同构 pointer 头 PPO / actor-critic（PyTorch，CPU；不抢后台 GPU）
#
# 目标：Python 训练出的策略**能直接回灌 JS 引擎实际决策**。为此动作头与 JS v74-policy.js 严格同构：
#   · 状态契约：stateFeatures 20 维；动作契约：actionFeatures 16 维（与 JS 共享，不改特征口径）。
#   · 价值头：head20 线性锚点 + MLP 残差，tanh 隐层，sigmoid 输出 0~1 胜率（对齐 predictValue）。
#   · 策略头：对每个合法动作取 x=concat(f, af)，tanh 隐层，线性打分后 softmax（对齐 forwardPolicy）。
#   · 权重布局与 JS 快照一致（head20/value/policy），训练后导出 JS 可直接 deserialize 的权重 JSON。
#
# 训练要素：GAE（γ/λ）、ratio clip、anchor KL、value MSE、entropy、minibatch、按 episode 分 train/val。
# 不做观测归一化（与 JS 前向保持逐位一致，保证权重可互换）。
#
# 轨迹 JSONL 每行：
#   { episodeId, player, deckId, heroId, obsFeatures[20], actionFeatures:[[16]×K], action,
#     oldLogp, reward, value, done }
#
# 合规：只读 src/ 口径；不改 expert-weights.js；检查点落 training/v77/loop/checkpoints/。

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

STATE_DIM = 20
ACTION_DIM = 16
HIDDEN = 32  # 与 JS HIDDEN 对齐


# ---------------------------------------------------------------- 数据装载

def _feature(rec):
    if isinstance(rec.get("obsFeatures"), list):
        return np.asarray(rec["obsFeatures"], dtype=np.float32)
    return np.zeros(STATE_DIM, dtype=np.float32)


def _afs(rec):
    afs = rec.get("actionFeatures")
    if isinstance(afs, list) and afs and isinstance(afs[0], list):
        return np.asarray(afs, dtype=np.float32)
    # 旧轨迹只有 legalMask；退化出 K 个零动作特征（合法动作数 = mask 长度）。
    mask = rec.get("legalMask") or []
    k = max(1, len(mask))
    return np.zeros((k, ACTION_DIM), dtype=np.float32)


def _load_file(path):
    episodes, current, ep_id = [], [], None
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
                current, ep_id = [], rid
            current.append(rec)
            if rec.get("done"):
                episodes.append(current)
                current, ep_id = [], None
    if current:
        episodes.append(current)
    return episodes


def load_trajectories(path):
    episodes = _load_file(path)
    if not episodes:
        raise ValueError(f"轨迹文件为空或无有效记录: {path}")
    return episodes


def compute_gae(rewards, values, dones, gamma=0.99, lam=0.95):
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
        last = 0.0
        for t in range(end, start - 1, -1):
            nt = 1.0 - dones[t]
            nv = values[t + 1] if t + 1 <= end else 0.0
            delta = rewards[t] + gamma * nv * nt - values[t]
            last = delta + gamma * lam * nt * last
            adv[t] = last
            ret[t] = last + values[t]
    return adv, ret


# ---------------------------------------------------------------- 同构模型

class IsoActorCritic(nn.Module):
    """与 JS v74-policy.js 同构的 pointer/feature 打分头。"""

    def __init__(self, hidden=HIDDEN):
        super().__init__()
        H = hidden
        self.hidden = hidden
        # 价值头：head20 线性锚点 + MLP 残差
        self.head_w = nn.Parameter(torch.zeros(STATE_DIM))
        self.head_b = nn.Parameter(torch.zeros(1))
        self.v_w1 = nn.Parameter(torch.empty(H, STATE_DIM))
        self.v_b1 = nn.Parameter(torch.zeros(H))
        self.v_w2 = nn.Parameter(torch.empty(H))
        self.v_b2 = nn.Parameter(torch.zeros(1))
        # 策略头：x = concat(f, af)，36 维输入
        self.p_w1 = nn.Parameter(torch.empty(H, STATE_DIM + ACTION_DIM))
        self.p_b1 = nn.Parameter(torch.zeros(H))
        self.p_w2 = nn.Parameter(torch.empty(H))
        self.p_b2 = nn.Parameter(torch.zeros(1))
        self._init()

    def _init(self):
        for w in (self.v_w1, self.p_w1):
            nn.init.kaiming_uniform_(w, a=np.sqrt(5))
        s = 1 / np.sqrt(self.hidden)
        nn.init.uniform_(self.v_w2, -s, s)
        nn.init.uniform_(self.p_w2, -s, s)

    def value(self, f):
        # f: [N,20]
        h = torch.tanh(self.v_b1 + F.linear(f, self.v_w1))
        z = self.head_b + F.linear(f, self.head_w) + self.v_b2 + F.linear(h, self.v_w2)
        return torch.sigmoid(z).squeeze(-1)

    def policy(self, f, afs):
        """单条记录打分：f[20], afs[K,16] → logits[K], probs[K]。"""
        x = torch.cat([f.unsqueeze(0).expand(afs.shape[0], -1), afs], dim=1)  # [K,36]
        h = torch.tanh(self.p_b1 + F.linear(x, self.p_w1))
        logits = self.p_b2 + F.linear(h, self.p_w2)
        return logits.reshape(-1)  # 保持 1-D，避免 K=1 时退化为标量

    def policy_batch(self, feats, afs_list):
        """批量打分；返回 logits 列表（每条长度 K）与对应 log-prob 列表。"""
        logits_list, logp_list = [], []
        for f, afs in zip(feats, afs_list):
            logits = self.policy(f, afs)
            logits_list.append(logits)
            logp_list.append(F.log_softmax(logits, dim=-1))
        return logits_list, logp_list

    @torch.no_grad()
    def export_snapshot(self, meta=None):
        return {
            "head20": {"bias": float(self.head_b.item()), "w": self.head_w.tolist()},
            "value": {
                "W1": self.v_w1.tolist(), "b1": self.v_b1.tolist(),
                "W2": self.v_w2.tolist(), "b2": float(self.v_b2.item()),
            },
            "policy": {
                "W1": self.p_w1.tolist(), "b1": self.p_b1.tolist(),
                "W2": self.p_w2.tolist(), "b2": float(self.p_b2.item()),
            },
            "meta": meta or {"featureDim": STATE_DIM, "actionDim": ACTION_DIM, "hidden": self.hidden},
        }

    @torch.no_grad()
    def export_model(self, weights_version, meta=None):
        """导出 JS deserialize 可直接消费的包装结构。"""
        snap = self.export_snapshot(meta)
        return {
            "version": "v7.4",
            "weightsVersion": weights_version,
            "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "vModel": {"bias": snap["head20"]["bias"], "w": snap["head20"]["w"], "baseMix": 0.45},
            "policyModel": {
                "arch": "mlp-2layer", "stateDim": STATE_DIM, "actionDim": ACTION_DIM,
                "hidden": self.hidden, "value": snap["value"], "policy": snap["policy"],
            },
            "meta": snap["meta"],
        }


def distribution_kl_logits(logits_p, logits_ref):
    logp = F.log_softmax(logits_p, dim=-1)
    logref = F.log_softmax(logits_ref, dim=-1)
    p = logp.exp()
    return (p * (logp - logref)).sum(-1).mean()


def pick_device(args):
    return torch.device("cuda" if args.device == "cuda" else "cpu")


def train(args):
    device = pick_device(args)
    print(f"[v77-ppo] device={device} cuda_available={torch.cuda.is_available()}")

    episodes = load_trajectories(args.traj)
    replay_paths = [p for p in (args.replay_traj or "").split(":") if p and os.path.exists(p)]
    replay_episodes = []
    for p in replay_paths:
        replay_episodes.extend(_load_file(p))
    n_dec = sum(len(e) for e in episodes)
    n_replay = sum(len(e) for e in replay_episodes)
    print(f"[v77-ppo] episodes={len(episodes)} decisions={n_dec} replay_episodes={len(replay_episodes)} replay_decisions={n_replay} state_dim={STATE_DIM} action_dim={ACTION_DIM} hidden={args.hidden}")

    # 展开成记录数组；replay 轨迹只做 BC 监督（防遗忘），不参与 PPO 优势更新。
    feats, afs_list, actions, old_logp, rewards, values, dones, replay_flag = [], [], [], [], [], [], [], []
    for is_replay, ep in ((False, e) for e in episodes):
        for r in ep:
            feats.append(_feature(r))
            afs_list.append(_afs(r))
            actions.append(int(r.get("action", 0)))
            old_logp.append(float(r.get("oldLogp", 0.0)))
            rewards.append(float(r.get("reward", 0.0)))
            values.append(float(r.get("value", 0.0)))
            dones.append(1.0 if r.get("done") else 0.0)
            replay_flag.append(0.0)
    for ep in replay_episodes:
        for r in ep:
            feats.append(_feature(r))
            afs_list.append(_afs(r))
            actions.append(int(r.get("action", 0)))
            old_logp.append(float(r.get("oldLogp", 0.0)))
            rewards.append(float(r.get("reward", 0.0)))
            values.append(float(r.get("value", 0.0)))
            dones.append(1.0 if r.get("done") else 0.0)
            replay_flag.append(1.0)
    feats = np.asarray(feats, dtype=np.float32)
    actions = np.asarray(actions, dtype=np.int64)
    old_logp = np.asarray(old_logp, dtype=np.float32)
    rewards = np.asarray(rewards, dtype=np.float32)
    values = np.asarray(values, dtype=np.float32)
    dones = np.asarray(dones, dtype=np.float32)
    replay_flag = np.asarray(replay_flag, dtype=np.float32)

    adv_np, ret_np = compute_gae(rewards, values, dones, args.gamma, args.lam)

    # 按 episode 划分 train/val（防同局泄漏）
    ep_lens = [len(e) for e in episodes]
    ep_rng = np.random.default_rng(args.seed + 1)
    ep_order = ep_rng.permutation(len(episodes))
    n_val_ep = max(1, int(round(len(episodes) * args.val_ratio))) if len(episodes) > 1 else 0
    val_eps = set(ep_order[:n_val_ep].tolist())
    train_idx, val_idx = [], []
    cursor = 0
    for ei, ln in enumerate(ep_lens):
        (val_idx if ei in val_eps else train_idx).extend(range(cursor, cursor + ln))
        cursor += ln
    train_idx = np.asarray(train_idx, dtype=np.int64)
    # replay 轨迹只进训练集（BC 防遗忘），不进验证集。
    replay_start = int(sum(ep_lens))
    if replay_start < len(actions):
        train_idx = np.concatenate([train_idx, np.arange(replay_start, len(actions), dtype=np.int64)])
    val_idx = np.asarray(val_idx, dtype=np.int64) if val_idx else None

    # 优势归一化 + 裁剪（回报不归一，与 JS sigmoid 输出空间一致）
    adv = adv_np.copy()
    adv = (adv - adv[train_idx].mean()) / (adv[train_idx].std() + 1e-8)
    adv = np.clip(adv, -args.adv_clip, args.adv_clip)
    # 价值目标回归到 sigmoid 0~1 空间（与 JS predictValue 一致）；优势仍用未裁剪前的 GAE。
    ret = np.clip(ret_np, 0.0, 1.0)

    feats_t = torch.tensor(feats, dtype=torch.float32, device=device)
    afs_t = [torch.tensor(a, dtype=torch.float32, device=device) for a in afs_list]
    action_t = torch.tensor(actions, dtype=torch.long, device=device)
    oldlp_t = torch.tensor(old_logp, dtype=torch.float32, device=device)
    adv_t = torch.tensor(adv, dtype=torch.float32, device=device)
    ret_t = torch.tensor(ret, dtype=torch.float32, device=device)
    replay_t = torch.tensor(replay_flag, dtype=torch.float32, device=device)
    tr = torch.tensor(train_idx, dtype=torch.long, device=device)
    va = torch.tensor(val_idx, dtype=torch.long, device=device) if val_idx is not None else None

    model = IsoActorCritic(args.hidden).to(device)
    anchor = IsoActorCritic(args.hidden).to(device)
    # 跨轮 warm start：从上一轮检查点续训，避免每轮从随机网初始化（不改前向/架构，不影响 JS 一致性）。
    warm_start = None
    if args.init_ckpt and os.path.exists(args.init_ckpt):
        ck = torch.load(args.init_ckpt, map_location=device, weights_only=False)
        old = ck["state_dict"]
        # 形状一致才拷贝（隐藏层扩容/跳轮不报错；不匹配的参数保留初始化）。
        with torch.no_grad():
            for name, p in model.named_parameters():
                if name in old and old[name].shape == p.shape:
                    p.copy_(old[name])
        anchor.load_state_dict(model.state_dict())
        warm_start = os.path.basename(args.init_ckpt)
        print(f"[v77-ppo] warm-start from {warm_start}")
    anchor.load_state_dict(model.state_dict())
    for p in anchor.parameters():
        p.requires_grad_(False)

    def forward_record(idx):
        logits, logp = model.policy_batch(feats_t[idx], [afs_t[i] for i in idx.tolist()])
        return logits, logp

    @torch.no_grad()
    def evaluate_val():
        if va is None or len(va) == 0:
            return {"val_policy_ce": None, "val_top1": None, "val_value_mse": None, "val_n": 0}
        logits, logp = forward_record(va)
        ce_sum = top1_sum = vmse_sum = 0.0
        vpred = model.value(feats_t[va])
        for li, ai in zip(logits, action_t[va]):
            lp = F.log_softmax(li, dim=-1)
            ce_sum += -lp[ai].item()
            top1_sum += float(li.argmax(-1) == ai)
        vmse_sum = F.mse_loss(vpred, ret_t[va]).item()
        nv = len(va)
        return {"val_policy_ce": ce_sum / nv, "val_top1": top1_sum / nv, "val_value_mse": vmse_sum, "val_n": int(nv)}

    opt = torch.optim.Adam(model.parameters(), lr=args.lr)
    metrics = []
    rng = np.random.default_rng(args.seed)

    for epoch in range(1, args.epochs + 1):
        idx = tr[rng.permutation(len(tr))]
        acc = defaultdict(float)
        nb = 0
        for start in range(0, len(idx), args.batch_size):
            b = idx[start:start + args.batch_size]
            b_list = b.tolist()
            logits, logp = forward_record(b)
            vpred = model.value(feats_t[b])

            pol_loss = torch.zeros((), device=device)
            ent_sum = torch.zeros((), device=device)
            clip_sum = 0.0
            kls = []
            for li, lpi, bi, oi, advi in zip(logits, logp, b_list, oldlp_t[b], adv_t[b]):
                ai = action_t[bi]
                chosen = lpi[ai]
                ratio = torch.exp(chosen - oi)
                surr1 = ratio * advi
                surr2 = torch.clamp(ratio, 1 - args.clip, 1 + args.clip) * advi
                ppo = -torch.min(surr1, surr2)
                bc = -lpi[ai]
                rp = replay_t[bi]  # 1 = replay 轨迹：只做 BC 防遗忘
                if args.policy_mode == "bc":
                    pl = bc
                elif args.policy_mode == "ppo":
                    pl = (1 - rp) * ppo
                else:
                    pl = (1 - rp) * (1 - args.bc_coef) * ppo + args.bc_coef * bc
                pol_loss = pol_loss + pl

                probs = lpi.exp()
                ent_sum = ent_sum - (probs * lpi).sum()
                clip_sum += float((ratio - 1).abs() > args.clip)
                kls.append((oi - chosen).item())
            pol_loss = pol_loss / len(b)

            # anchor KL：逐条与冻结起始网比较
            anchor_logits, _ = anchor.policy_batch(feats_t[b], [afs_t[i] for i in b_list])
            akl = torch.stack([distribution_kl_logits(li, ri) for li, ri in zip(logits, anchor_logits)]).mean()
            ent = ent_sum / len(b)
            value_loss = F.mse_loss(vpred, ret_t[b])
            loss = pol_loss + args.value_coef * value_loss - args.ent_coef * ent + args.kl_coef * akl

            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()

            acc["policy_loss"] += pol_loss.item()
            acc["value_loss"] += value_loss.item()
            acc["entropy"] += ent.item()
            acc["anchor_kl"] += akl.item()
            acc["clipfrac"] += clip_sum / len(b)
            acc["approx_kl"] += float(np.mean(kls))
            nb += 1

        val_metrics = evaluate_val()
        m = {
            "epoch": epoch,
            "policy_loss": acc["policy_loss"] / nb,
            "value_loss": acc["value_loss"] / nb,
            "entropy": acc["entropy"] / nb,
            "approx_kl": acc["approx_kl"] / nb,
            "anchor_kl": acc["anchor_kl"] / nb,
            "clipfrac": acc["clipfrac"] / nb,
            "mean_return": float(ret_t.mean()),
            "train_n": int(len(tr)),
            "val_n": val_metrics["val_n"],
            "val_policy_ce": val_metrics["val_policy_ce"],
            "val_top1": val_metrics["val_top1"],
            "val_value_mse": val_metrics["val_value_mse"],
            "earlyStop": False,
        }
        # anchor KL 上限防漂移：超过阈值即停止后续 epoch，避免策略被推离起始网过远。
        if m["anchor_kl"] > args.kl_cap:
            m["earlyStop"] = True
            metrics.append(m)
            print(f"[v77-ppo] anchor KL {m['anchor_kl']:.4f} > cap {args.kl_cap}，早停本轮。")
            break
        metrics.append(m)
        top1 = f" top1={m['val_top1']:.3f}" if m['val_top1'] is not None else ""
        print(f"[v77-ppo] epoch {epoch}/{args.epochs} pol={m['policy_loss']:.4f} val={m['value_loss']:.4f} "
              f"ent={m['entropy']:.4f} kl={m['approx_kl']:.4f} akl={m['anchor_kl']:.4f} clip={m['clipfrac']:.3f}{top1}")

    # ---- 导出 JS 可回灌权重 ----
    os.makedirs(args.out, exist_ok=True)
    meta = {
        "featureDim": STATE_DIM, "actionDim": ACTION_DIM, "hidden": args.hidden,
        "trainedGames": len(episodes), "samples": n_dec, "decisions": n_dec,
    }
    snap = model.export_snapshot(meta)
    model_cand = model.export_model(f"v77-iso-r{args.round_tag}", meta)
    weights_path = os.path.join(args.out, "policy-weights.json")
    model_path = os.path.join(args.out, "policy-model.json")
    with open(weights_path, "w", encoding="utf-8") as fh:
        json.dump(snap, fh, ensure_ascii=False, indent=2)
    with open(model_path, "w", encoding="utf-8") as fh:
        json.dump(model_cand, fh, ensure_ascii=False, indent=2)

    ckpt = os.path.join(args.out, "ppo-checkpoint.pt")
    torch.save({"state_dict": model.state_dict(), "hidden": args.hidden, "config": vars(args), "metrics": metrics}, ckpt)
    with open(os.path.join(args.out, "ppo-metrics.jsonl"), "w", encoding="utf-8") as fh:
        for m in metrics:
            fh.write(json.dumps(m, ensure_ascii=False) + "\n")

    # ---- 一致性参考输出（供 JS 侧同状态前向比对）----
    if args.ref_out:
        rng_ref = np.random.default_rng(args.seed + 99)
        ref_states = []
        for _ in range(12):
            f = rng_ref.uniform(-1, 1, STATE_DIM).astype(np.float32)
            K = 4
            afs = rng_ref.uniform(0, 1, (K, ACTION_DIM)).astype(np.float32)
            ft = torch.tensor(f, dtype=torch.float32, device=device)
            at = torch.tensor(afs, dtype=torch.float32, device=device)
            logits = model.policy(ft, at)
            probs = F.softmax(logits, dim=-1)
            v = model.value(ft.unsqueeze(0)).item()
            ref_states.append({
                "f": f.tolist(), "afs": afs.tolist(),
                "logits": logits.tolist(), "probs": probs.tolist(),
                "argmax": int(logits.argmax(-1)), "value": v,
            })
        with open(args.ref_out, "w", encoding="utf-8") as fh:
            json.dump({"schema": "v77-iso-ref/1", "states": ref_states}, fh, ensure_ascii=False, indent=2)
        print(f"[v77-ppo] reference forward -> {args.ref_out}")

    summary = {
        "schema": "v77-ppo/2", "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "device": str(device),
        "episodes": len(episodes), "decisions": n_dec, "state_dim": STATE_DIM, "action_dim": ACTION_DIM,
        "hidden": args.hidden, "policy_mode": args.policy_mode, "bc_coef": args.bc_coef,
        "epochs": args.epochs, "warmStart": warm_start,
        "replayEpisodes": len(replay_episodes), "replayDecisions": n_replay,
        "klCap": args.kl_cap, "earlyStop": bool(metrics and metrics[-1].get("earlyStop")),
        "final": metrics[-1] if metrics else None,
        "weightsPath": weights_path, "modelPath": model_path,
        "note": "v77 同构 pointer 头；训练后权重可直接回灌 JS 引擎。大样本 1000w 局级为框架口径，未跑完不伪造胜率。",
    }
    with open(os.path.join(args.out, "ppo-summary.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=2)
    print(f"[v77-ppo] checkpoint -> {ckpt}")
    return summary


def main():
    ap = argparse.ArgumentParser(description="KAMIDAI v7.7 同构 PPO actor-critic")
    ap.add_argument("--traj", required=True)
    ap.add_argument("--out", default="training/v77/loop/checkpoints")
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--batch-size", type=int, default=64)
    ap.add_argument("--lr", type=float, default=1e-4)
    ap.add_argument("--clip", type=float, default=0.2)
    ap.add_argument("--kl-coef", type=float, default=0.02)
    ap.add_argument("--value-coef", type=float, default=0.5)
    ap.add_argument("--ent-coef", type=float, default=0.01)
    ap.add_argument("--bc-coef", type=float, default=0.5)
    ap.add_argument("--policy-mode", default="ppo_bc", choices=["ppo", "bc", "ppo_bc"])
    ap.add_argument("--gamma", type=float, default=0.99)
    ap.add_argument("--lam", type=float, default=0.95)
    ap.add_argument("--adv-clip", type=float, default=3.0)
    ap.add_argument("--val-ratio", type=float, default=0.2)
    ap.add_argument("--seed", type=int, default=7701)
    ap.add_argument("--round-tag", default="001")
    ap.add_argument("--hidden", type=int, default=32, help="策略/价值隐层宽度（与 JS 快照 hidden 一致）")
    ap.add_argument("--init-ckpt", default=None, help="上一轮 ppo-checkpoint.pt，续训 warm start")
    ap.add_argument("--kl-cap", type=float, default=0.05, help="anchor KL 上限，超过即早停本轮")
    ap.add_argument("--replay-traj", default=None, help="冒号分隔的历史轨迹 JSONL，replay 只做 BC 防遗忘")
    ap.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    ap.add_argument("--ref-out", default=None)
    ap.add_argument("--smoke", action="store_true")
    args = ap.parse_args()
    if args.smoke:
        args.epochs = min(args.epochs, 2)
    train(args)


if __name__ == "__main__":
    sys.exit(main())
