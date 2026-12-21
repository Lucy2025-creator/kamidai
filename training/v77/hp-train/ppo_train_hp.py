"""KAMIDAI v7.7 · HP 对手闭环 PPO/GAE 训练器（离线研究，0 泄漏）。

数据：v77-rl-traj-1 轨迹 JSONL（宿主 PyPolicy 落盘的我方逐步决策 + 终局胜负/血量差）。
模型：复用 V77Net actor-critic（policyLogits / value），从 r4-best checkpoint warm start。

回报设计：
  * 终局胜负 R = +1 胜 / -1 负 / 0 平；
  * 终局血量差 shaping = healthDiff（clamp[-1,1]），加权并入最后一步回报；
  * GAE(γ, λ) 估优势与回报；价值头回归回报；
  * PPO clipped surrogate + 价值 MSE + 熵正则；
  * BC-KL 锚：在教师回放批次（现有 HP 蒸馏数据集）上保留 CE + KL，防止策略跑偏；
    另加一道到冻结参考模型（warm start 权重）的轻 KL 护栏。

合规：输入仅公开 obs；对手手牌/牌库/奥秘身份不进入编码；HP 第三方 AGPL 源码/权重
不并入本训练产物。GPU 让给 100M / Reanalysis；默认 CPU，可 --device cuda 少量显存。
"""
from __future__ import annotations

import argparse
import glob
import json
import os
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
from training.v77.dataset import SHARD_KEYS, make_batch  # noqa: E402
from training.v77.model_v77 import V77Net, count_params  # noqa: E402
from training.v77.encoding import load_vocab, encode_row, MAX_ACT  # noqa: E402
import hp_adapter as ha  # noqa: E402
from common import CKPT_DIR, DATA_DIR, RESULTS_DIR, normalize_obs, normalize_legal  # noqa: E402


# ---------------------------------------------------------------- 轨迹装载

def load_rl_episodes(files: List[str]) -> List[List[dict]]:
    episodes: List[List[dict]] = []
    cur: List[dict] = []
    gid = None
    for fp in files:
        with open(fp, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                if r.get("failure"):
                    continue
                if r.get("gameId") != gid:
                    if cur:
                        episodes.append(cur)
                    cur, gid = [], r["gameId"]
                cur.append(r)
    if cur:
        episodes.append(cur)
    return episodes


def encode_episode(recs: List[dict], vocab: Dict, deck_whitelist: Optional[set] = None) -> List[Dict]:
    """把一条对局的我方决策记录编码为 encode_row 示例列表（跳过非法/空/白名单外牌组）。"""
    exs: List[Dict] = []
    for r in recs:
        raw_self = (r.get("obs", {}) or {}).get("Self", (r.get("obs", {}) or {}).get("self", {}))
        raw_foe = (r.get("obs", {}) or {}).get("Opponent", (r.get("obs", {}) or {}).get("opponent", {}))
        obs = normalize_obs({"self": raw_self, "opponent": raw_foe})
        legal = normalize_legal(r.get("actions", []) or [])
        our_cls = obs["self"]["heroClass"] or "OTHER"
        opp_cls = obs["opponent"]["heroClass"] or "OTHER"
        deck = str(r.get("deckA", ""))
        if deck_whitelist and deck not in deck_whitelist:
            continue
        row = {
            "obs": obs, "legalActions": legal,
            "actionIndex": int(r.get("actionIndex", -1)),
            "playerSide": r.get("ourSide") or r.get("side", "player"),
            "turn": r.get("turn", 0), "gameId": r.get("gameId", ""),
        }
        game = {
            "winnerSide": "player" if r.get("winner") == 1 else "opponent",
            "ourClass": our_cls, "oppClass": opp_cls,
        }
        ex = encode_row(row, game, vocab)
        if ex is not None:
            ex["_winner"] = 1.0 if r.get("winner") != 0 and r.get("kamidaWon") else (0.0 if r.get("winner") == 0 else -1.0)
            ex["_health_diff"] = float(r.get("healthDiff", 0.0))
            ex["_board_diff"] = _board_diff(obs)
            ex["_pressure"] = _pressure(obs)
            ex["_deck"] = deck
            exs.append(ex)
    return exs


def episodes_to_arr(ep_exs: List[List[Dict]]) -> Dict[str, np.ndarray]:
    examples = [e for ep in ep_exs for e in ep]
    arr: Dict[str, List[np.ndarray]] = {k: [] for k in SHARD_KEYS}
    for ex in examples:
        for k in SHARD_KEYS:
            arr[k].append(ex[k])
    return {k: np.stack(v, axis=0) for k, v in arr.items()}


# ---------------------------------------------------------------- 场面/节奏 shaping

def _board_sum(side: Dict[str, Any]) -> int:
    return sum((int(m.get("atk", 0) or 0) + int(m.get("hp", 0) or 0))
               for m in (side.get("board") or []))


def _board_diff(obs: Dict[str, Dict]) -> float:
    d = (_board_sum(obs["self"]) - _board_sum(obs["opponent"])) / 30.0
    return float(max(-1.0, min(1.0, d)))


def _pressure(obs: Dict[str, Dict]) -> float:
    def atk(s: Dict[str, Any]) -> int:
        return sum(int(m.get("atk", 0) or 0) for m in (s.get("board") or []))
    p = (atk(obs["self"]) - atk(obs["opponent"])) / 10.0
    return float(max(-1.0, min(1.0, p)))


def _softmax_pad(scores: List[float]) -> np.ndarray:
    arr = np.asarray(scores, dtype=np.float32)
    if arr.size == 0:
        return np.zeros(MAX_ACT, dtype=np.float32)
    arr = arr - arr.max()
    e = np.exp(arr)
    e = e / e.sum()
    out = np.zeros(MAX_ACT, dtype=np.float32)
    n = min(MAX_ACT, e.size)
    out[:n] = e[:n]
    return out


def _norm_value(raw: float) -> float:
    """HP 专家价值是原始 value-logit（未挤压）；我方价值头输出 sigmoid ∈[0,1]。
    这里用 sigmoid 把专家价值归一到 [0,1] 与回报/价值头口径对齐。"""
    import math
    x = max(-20.0, min(20.0, float(raw)))
    return 1.0 / (1.0 + math.exp(-x))


def encode_dagger(rec: Dict[str, Any], vocab: Dict) -> Optional[Dict]:
    """DAgger 状态编码：专家动作下标作为标签，附带专家软分布与价值。"""
    raw_self = (rec.get("obs", {}) or {}).get("Self", (rec.get("obs", {}) or {}).get("self", {}))
    raw_foe = (rec.get("obs", {}) or {}).get("Opponent", (rec.get("obs", {}) or {}).get("opponent", {}))
    obs = normalize_obs({"self": raw_self, "opponent": raw_foe})
    legal = normalize_legal(rec.get("legalActions", []) or [])
    our_cls = obs["self"]["heroClass"] or "OTHER"
    opp_cls = obs["opponent"]["heroClass"] or "OTHER"
    win = bool(rec.get("kamidaWon"))
    game = {"winnerSide": "player" if win else "opponent", "ourClass": our_cls, "oppClass": opp_cls}
    row = {
        "gameId": str(rec.get("gameId", "")), "turn": int(rec.get("turn", 0)),
        "playerSide": rec.get("ourSide", "player"),
        "obs": obs, "legalActions": legal, "actionIndex": int(rec.get("expertIndex", 0)),
    }
    ex = encode_row(row, game, vocab)
    if ex is None:
        return None
    ex["hp_soft"] = _softmax_pad(rec.get("expertScores") or [])
    ex["hp_value"] = np.float32(_norm_value(rec.get("expertValue", 0.0)))
    ex["_deck"] = str(rec.get("deckA", ""))
    return ex


# ---------------------------------------------------------------- 教师回放（BC 锚）

def load_teacher_arr() -> Dict[str, np.ndarray]:
    files = sorted(DATA_DIR.glob("*.npz"))
    if not files:
        return {}
    merged: Dict[str, List[np.ndarray]] = {k: [] for k in SHARD_KEYS}
    extra: Dict[str, List[np.ndarray]] = {"hp_index": [], "hp_soft": [], "hp_value": [], "deck_id": []}
    for f in files:
        z = np.load(f, allow_pickle=True)
        for k in SHARD_KEYS:
            merged[k].append(z[k])
        for k in extra:
            extra[k].append(z[k])
    out = {k: np.concatenate(v, axis=0) for k, v in merged.items()}
    for k, v in extra.items():
        out[k] = np.concatenate(v, axis=0)
    return out


def teacher_batch(arr_t: Dict[str, np.ndarray], n: int, device: torch.device, rng: np.random.default_rng):
    N = len(arr_t["gid"])
    sel = rng.integers(0, N, size=min(n, N))
    b = make_batch(arr_t, sel, device)
    # 旧蒸馏分片 global 宽度可能落后于当前编码（G）；右侧零填充对齐模型宽度。
    from training.v77.encoding import G
    g = b["global"]
    if g.shape[1] < G:
        b["global"] = torch.cat(
            [g, torch.zeros(g.shape[0], G - g.shape[1], device=device)], dim=1)
    hp_idx = torch.from_numpy(arr_t["hp_index"][sel]).to(device)
    hp_soft = torch.from_numpy(arr_t["hp_soft"][sel]).to(device)
    return b, hp_idx, hp_soft


# ---------------------------------------------------------------- 主流程

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rl-files", nargs="+", required=True, help="v77-rl-traj-1 JSONL 路径/通配")
    ap.add_argument("--init-ckpt", default=str(CKPT_DIR / "weights-v77-hp-r4-best.pt"))
    ap.add_argument("--out-tag", default="v77-hp-rl-iter1")
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--lr", type=float, default=1e-4)
    ap.add_argument("--gamma", type=float, default=0.99)
    ap.add_argument("--lam", type=float, default=0.95)
    ap.add_argument("--clip", type=float, default=0.2)
    ap.add_argument("--value-coef", type=float, default=0.5)
    ap.add_argument("--ent-coef", type=float, default=0.01)
    ap.add_argument("--bc-coef", type=float, default=0.5)
    ap.add_argument("--kl-ref-coef", type=float, default=0.05)
    ap.add_argument("--shape-coef", type=float, default=0.3)
    ap.add_argument("--board-coef", type=float, default=0.15)
    ap.add_argument("--pressure-coef", type=float, default=0.1)
    ap.add_argument("--bc-batch", type=int, default=32)
    ap.add_argument("--grad-clip", type=float, default=1.0)
    ap.add_argument("--dagger-files", nargs="*", default=[], help="DAgger 标注 JSONL / 通配")
    ap.add_argument("--dagger-coef", type=float, default=0.5, help="on-policy 蒸馏 CE+KL 权重")
    ap.add_argument("--dagger-value-coef", type=float, default=0.3, help="向专家价值回归权重")
    ap.add_argument("--deck-whitelist", default="", help="逗号分隔牌组；空=不过滤 RL 轨迹")
    ap.add_argument("--seed", type=int, default=20261221)
    ap.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    ap.add_argument("--max-steps", type=int, default=0)
    # AWR / 正样本过采样：对获胜对局、领先局、优势>0 的状态提高采样频率。
    ap.add_argument("--win-oversample", type=float, default=2.0,
                    help="获胜对局样本权重倍率；1=关闭")
    ap.add_argument("--lead-oversample", type=float, default=0.5,
                    help="失败局中领先(healthDiff>0)状态的附加权重斜率")
    ap.add_argument("--awr-weight", type=float, default=1.0,
                    help="按 advantage>0 加权的斜率（AWR 风格）；0=关闭")
    ap.add_argument("--pos-cap", type=float, default=3.0, help="单样本权重上限")
    ap.add_argument("--dagger-guide", type=float, default=0.0,
                    help="专家价值引导强度：按 hp_value∈[0,1] 加权专家模仿损失（0=关闭）")
    a = ap.parse_args()

    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    os.environ.setdefault("MKL_NUM_THREADS", "1")
    os.environ.setdefault("OMP_NUM_THREADS", "1")

    device = torch.device(a.device)
    torch.set_num_threads(4)
    torch.manual_seed(a.seed)
    rng = np.random.default_rng(a.seed)

    vocab = ha.build_extended_vocab()
    n_decks = len(vocab["classes"])
    model = V77Net(vocab, n_decks).to(device)
    ck = torch.load(a.init_ckpt, map_location=device, weights_only=False)
    ck_meta = ha.load_compatible(model, ck)
    npar = count_params(model)

    # 冻结参考模型（KL 护栏）：warm start 权重副本。
    import copy
    ref = copy.deepcopy(model)
    ref.eval()
    for p in ref.parameters():
        p.requires_grad_(False)

    # 装载并编码 RL 轨迹。
    files: List[str] = []
    for pat in a.rl_files:
        files += sorted(glob.glob(pat))
    if not files:
        raise SystemExit("[ppo-hp] 无 RL 轨迹文件")
    whitelist = {d.strip() for d in a.deck_whitelist.split(",") if d.strip()}
    episodes = load_rl_episodes(files)
    ep_exs = [encode_episode(ep, vocab, whitelist) for ep in episodes]
    ep_exs = [ep for ep in ep_exs if ep]
    if not ep_exs:
        raise SystemExit("[ppo-hp] 编码后无有效决策")

    # DAgger 标注（on-policy 状态上的专家动作/软分布/价值）。
    dg_exs: List[Dict] = []
    dg_files: List[str] = []
    for pat in a.dagger_files:
        dg_files += sorted(glob.glob(pat))
    for fp in dg_files:
        with open(fp, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                if rec.get("failure"):
                    continue
                if whitelist and str(rec.get("deckA", "")) not in whitelist:
                    continue
                ex = encode_dagger(rec, vocab)
                if ex is not None:
                    dg_exs.append(ex)
    dg_N = len(dg_exs)
    dg_arr: Dict[str, np.ndarray] = {}
    if dg_exs:
        dg_arr = {k: np.stack([ex[k] for ex in dg_exs], axis=0) for k in SHARD_KEYS}
        dg_arr["hp_soft"] = np.stack([ex["hp_soft"] for ex in dg_exs], axis=0)
        dg_arr["hp_value"] = np.asarray([ex["hp_value"] for ex in dg_exs], dtype=np.float32)
    arr = episodes_to_arr(ep_exs)
    N = len(arr["gid"])

    # 每局终局胜负 / 血量差；GAE 回报。
    rewards: List[float] = []
    health: List[float] = []
    ep_id: List[int] = []
    for ei, ep in enumerate(ep_exs):
        T = len(ep)
        for t, ex in enumerate(ep):
            ep_id.append(ei)
            health.append(ex["_health_diff"])
            if t == T - 1:
                shaping = (a.shape_coef * ex["_health_diff"]
                           + a.board_coef * ex["_board_diff"]
                           + a.pressure_coef * ex["_pressure"])
                # 价值头输出 sigmoid ∈[0,1]；终局回报统一到 [0,1] 胜率口径：
                # 胜=1 / 平=0.5 / 负=0，场面/血量/攻势 shaping 以 0.25 权重并入并截断。
                base = (float(ex["_winner"]) + 1.0) / 2.0
                rewards.append(float(max(0.0, min(1.0, base + 0.25 * shaping))))
            else:
                rewards.append(0.0)
    rewards = np.asarray(rewards, dtype=np.float32)
    ep_id = np.asarray(ep_id, dtype=np.int64)
    reward_mean = float(rewards.mean())
    health_mean = float(np.mean(health))

    # 旧策略前向：old logp / value。
    model.eval()
    old_logp = np.zeros(N, dtype=np.float32)
    value = np.zeros(N, dtype=np.float32)
    with torch.no_grad():
        for s in range(0, N, a.batch):
            sel = np.arange(s, min(s + a.batch, N))
            b = make_batch(arr, sel, device)
            o = model(b)
            logp = F.log_softmax(o["policyLogits"], -1)
            act = b["act_idx"]
            old_logp[sel] = logp.gather(1, act.unsqueeze(1)).squeeze(1).cpu().numpy()
            value[sel] = o["value"].cpu().numpy()

    # 逐局 GAE。
    adv = np.zeros(N, dtype=np.float32)
    ret = np.zeros(N, dtype=np.float32)
    for ei in range(len(ep_exs)):
        idx = np.where(ep_id == ei)[0]
        R = rewards[idx]
        V = value[idx]
        dones = np.zeros(len(idx), dtype=np.float32)
        dones[-1] = 1.0
        gae = 0.0
        for t in range(len(idx) - 1, -1, -1):
            next_v = V[t + 1] if t + 1 < len(idx) else 0.0
            delta = R[t] + a.gamma * next_v * (1 - dones[t]) - V[t]
            gae = delta + a.gamma * a.lam * (1 - dones[t]) * gae
            adv[idx[t]] = gae
            ret[idx[t]] = gae + V[t]
    adv_t = torch.from_numpy(adv).to(device)
    ret_t = torch.from_numpy(ret).to(device)
    old_logp_t = torch.from_numpy(old_logp).to(device)
    value_mean = float(value.mean())

    # AWR / 正样本过采样权重：获胜对局 ×win_oversample；失败局领先状态按血量差加权；
    # 优势>0 的状态按 AWR 斜率上调，单样本权重封顶 pos_cap。
    ep_win = np.asarray([1.0 if e[0]["_winner"] > 0 else (0.0 if e[0]["_winner"] == 0 else -1.0)
                         for e in ep_exs], dtype=np.float32)
    sample_w = np.ones(N, dtype=np.float32)
    for i in range(N):
        ei = int(ep_id[i])
        if ep_win[ei] > 0:
            sample_w[i] *= a.win_oversample
        elif health[i] > 0:
            sample_w[i] *= 1.0 + a.lead_oversample * min(1.0, health[i])
        if adv[i] > 0:
            sample_w[i] = min(a.pos_cap, sample_w[i] * (1.0 + a.awr_weight * float(adv[i])))
    sample_w = sample_w / sample_w.sum()
    positive_samples = int((adv > 0).sum())
    winning_episodes = int((ep_win > 0).sum())
    mean_weight = float(np.mean(sample_w * N))

    teacher_arr = load_teacher_arr()
    has_teacher = bool(teacher_arr)

    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=1e-4)

    wins = int((np.asarray([e[0]["_winner"] for e in ep_exs]) > 0).sum())
    losses = int((np.asarray([e[0]["_winner"] for e in ep_exs]) < 0).sum())
    draws = len(ep_exs) - wins - losses
    winrate = (wins + 0.5 * draws) / len(ep_exs)
    print(f"[ppo-hp] episodes={len(ep_exs)} steps={N} wins={wins} losses={losses} draws={draws} "
          f"winrate={winrate:.4f} params={npar:,} teacher={has_teacher}", flush=True)

    curve: List[dict] = []
    step = 0
    t0 = time.time()
    model.train()
    # 分步耗时诊断（PPO 前向 / 教师 BC / DAgger / 反向），每 25 步打印一次。
    tm = {"ppo": 0.0, "teacher": 0.0, "dagger": 0.0, "back": 0.0}
    for ep in range(a.epochs):
        perm = rng.choice(N, size=N, replace=True, p=sample_w)
        ep_loss = ep_p = ep_v = ep_ent = ep_bc = ep_kl = 0.0
        ep_dg_ce = ep_dg_kl = ep_dg_v = 0.0
        for s in range(0, N - a.batch + 1, a.batch):
            sel = perm[s:s + a.batch]
            _t = time.time()
            b = make_batch(arr, sel, device)
            o = model(b)
            logits = o["policyLogits"]
            logp = F.log_softmax(logits, -1)
            act = b["act_idx"]
            new_logp = logp.gather(1, act.unsqueeze(1)).squeeze(1)
            ratio = torch.exp(new_logp - old_logp_t[sel])
            adv_s = adv_t[sel]
            adv_s = (adv_s - adv_s.mean()) / (adv_s.std() + 1e-8)
            s1 = ratio * adv_s
            s2 = torch.clamp(ratio, 1 - a.clip, 1 + a.clip) * adv_s
            p_loss = -torch.min(s1, s2).mean()
            v_loss = F.mse_loss(o["value"], ret_t[sel])
            ent = -(logp.exp() * logp).sum(1).mean()
            tm["ppo"] += time.time() - _t

            bc_loss = torch.zeros((), device=device)
            kl_ref = torch.zeros((), device=device)
            dg_ce = dg_kl = dg_v = torch.zeros((), device=device)
            if has_teacher:
                _t = time.time()
                bt, hp_idx, hp_soft = teacher_batch(teacher_arr, a.bc_batch, device, rng)
                ot = model(bt)
                tlogp = F.log_softmax(ot["policyLogits"], -1)
                bc_ce = F.cross_entropy(ot["policyLogits"], hp_idx)
                mask = bt["actMask"] > 0
                teacher = hp_soft * mask.float()
                teacher = teacher / teacher.sum(1, keepdim=True).clamp(min=1e-6)
                kl_t = (teacher * (torch.log(teacher.clamp(min=1e-9)) - tlogp)).sum(1).mean()
                bc_loss = bc_ce + 0.5 * kl_t
                with torch.no_grad():
                    rt = ref(bt)
                rlogp = F.log_softmax(rt["policyLogits"], -1)
                kl_ref = (tlogp.exp() * (tlogp - rlogp)).sum(1).mean().clamp(min=0.0)
                tm["teacher"] += time.time() - _t

            # DAgger on-policy 蒸馏：专家动作 CE + 软分布 KL + 向专家价值回归。
            if dg_N:
                _t = time.time()
                dsel = rng.integers(0, dg_N, size=min(a.bc_batch, dg_N))
                bd = make_batch(dg_arr, dsel, device)
                od = model(bd)
                dlogp = F.log_softmax(od["policyLogits"], -1)
                dg_nll = F.cross_entropy(od["policyLogits"], bd["act_idx"], reduction="none")
                dmask = bd["actMask"] > 0
                dteacher = torch.from_numpy(dg_arr["hp_soft"][dsel]).to(device) * dmask.float()
                dteacher = dteacher / dteacher.sum(1, keepdim=True).clamp(min=1e-6)
                dg_kl_row = (dteacher * (torch.log(dteacher.clamp(min=1e-9)) - dlogp)).sum(1)
                # 专家价值引导：高价值局面（教师看到胜线）加大专家模仿权重；[0.5,1.5] 封顶。
                if a.dagger_guide > 0:
                    hv = torch.from_numpy(dg_arr["hp_value"][dsel]).to(device)
                    guide = (1.0 + a.dagger_guide * (hv - 0.5)).clamp(0.5, 1.5)
                    dg_ce = (dg_nll * guide).mean()
                    dg_kl = (dg_kl_row * guide).mean()
                else:
                    dg_ce = dg_nll.mean()
                    dg_kl = dg_kl_row.mean()
                dg_v = F.mse_loss(od["value"],
                                  torch.from_numpy(dg_arr["hp_value"][dsel]).to(device))
                tm["dagger"] += time.time() - _t

            loss = (p_loss + a.value_coef * v_loss - a.ent_coef * ent
                    + a.bc_coef * bc_loss + a.kl_ref_coef * kl_ref
                    + a.dagger_coef * (dg_ce + 0.5 * dg_kl)
                    + a.dagger_value_coef * dg_v)
            _t = time.time()
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), a.grad_clip)
            opt.step()
            tm["back"] += time.time() - _t

            ep_loss += float(loss.detach()); ep_p += float(p_loss.detach())
            ep_v += float(v_loss.detach()); ep_ent += float(ent.detach())
            ep_bc += float(bc_loss.detach()); ep_kl += float(kl_ref.detach())
            ep_dg_ce += float(dg_ce.detach()); ep_dg_kl += float(dg_kl.detach()); ep_dg_v += float(dg_v.detach())
            step += 1
            if step % 25 == 0:
                tot = sum(tm.values())
                print(f"[ppo-hp] step={step} ppo={tm['ppo']/step:.3f} teacher={tm['teacher']/step:.3f} "
                      f"dagger={tm['dagger']/step:.3f} back={tm['back']/step:.3f} "
                      f"stepAvg={tot/step:.3f}s", flush=True)
            if a.max_steps and step >= a.max_steps:
                break

        m = max(1, N // a.batch)
        rec = {
            "epoch": ep + 1, "steps": step,
            "policyLoss": round(ep_p / m, 4), "valueLoss": round(ep_v / m, 4),
            "entropy": round(ep_ent / m, 4), "bcLoss": round(ep_bc / m, 4),
            "klRef": round(ep_kl / m, 4),
            "daggerCe": round(ep_dg_ce / m, 4), "daggerKl": round(ep_dg_kl / m, 4),
            "daggerValue": round(ep_dg_v / m, 4),
            "loss": round(ep_loss / m, 4),
        }
        curve.append(rec)
        print(f"[ppo-hp] EPOCH {ep + 1} {rec}", flush=True)
        if a.max_steps and step >= a.max_steps:
            break

    CKPT_DIR.mkdir(parents=True, exist_ok=True)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    best_path = CKPT_DIR / f"weights-{a.out_tag}-best.pt"
    torch.save({
        "stateDict": model.state_dict(), "epoch": a.epochs,
        "meta": {"tag": a.out_tag, "rl": True, "episodes": len(ep_exs), "steps": N,
                 "daggerExamples": dg_N, "winrate": round(winrate, 4)},
        "decks": vocab["classes"],
    }, best_path)

    out = {
        "tag": a.out_tag, "params": npar, "initCheckpoint": a.init_ckpt,
        "episodes": len(ep_exs), "steps": N, "files": files,
        "daggerExamples": dg_N, "daggerFiles": dg_files,
        "daggerCoef": a.dagger_coef, "daggerValueCoef": a.dagger_value_coef,
        "daggerGuide": a.dagger_guide,
        "wins": wins, "losses": losses, "draws": draws, "winrate": round(winrate, 4),
        "positiveSamples": positive_samples, "winningEpisodes": winning_episodes,
        "meanWeight": round(mean_weight, 4),
        "winOversample": a.win_oversample, "leadOversample": a.lead_oversample,
        "awrWeight": a.awr_weight, "posCap": a.pos_cap,
        "rewardMean": round(reward_mean, 4), "healthDiffMean": round(health_mean, 4),
        "valueMean": round(value_mean, 4),
        "gamma": a.gamma, "lam": a.lam, "clip": a.clip, "lr": a.lr,
        "valueCoef": a.value_coef, "entCoef": a.ent_coef, "bcCoef": a.bc_coef,
        "klRefCoef": a.kl_ref_coef, "shapeCoef": a.shape_coef,
        "boardCoef": a.board_coef, "pressureCoef": a.pressure_coef,
        "epochs": a.epochs, "batch": a.batch, "device": a.device,
        "curve": curve, "wallSeconds": round(time.time() - t0, 1),
        "checkpoint": str(best_path),
        "note": "HP 闭环 PPO+DAgger；输入仅公开 obs，不含对手隐藏手牌/牌库/奥秘身份。HP 第三方 AGPL 源码/权重不并入发布产物。",
    }
    (RESULTS_DIR / f"train-{a.out_tag}.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"out": str(best_path), "episodes": len(ep_exs), "winrate": round(winrate, 4)},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
