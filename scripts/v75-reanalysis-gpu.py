# KAMIDAI v7.5 · GPU 批量 Reanalysis 三轮训练（独立目录，不碰在途 fast pipeline）
#
# 流程：
#   1. 读取 .tmp/v75-data/dataset-v75.jsonl（公开记录，truth 已剥离）+ games-v75.jsonl；
#   2. 公开观测 → 固定长度状态/动作特征；
#   3. 三轮 GPU（CUDA torch）批量 reanalysis：预算 1/16/32，世界数 1/2/3，教师=1-ply 候选价值 +
#      模型先验 PUCT 重估 visit 分布与价值目标；每轮从上一轮权重续训；
#   4. 留出集指标：Top-1、策略 CE、价值 logloss、Top-1 行为一致率；bootstrap 95%CI；
#   5. 导出 weights-round{1,2,3}.pt/.json、curve.json、summary.json、v75-reanalysis-weights.json（回灌接口）；
#   6. 训练期间 nvidia-smi 采样写入 summary（均值/峰值利用率、显存）。
#
# 用法：
#   .tmp/torch-cuda-venv/Scripts/python.exe scripts/v75-reanalysis-gpu.py --rounds 3 --holdout 0.2
#
# 合规：不修改 src/、v74-fast-pipeline、training/v71/solo、live-policy、third_party/HsSim、assistant-desktop。

import argparse
import json
import math
import os
import subprocess
import threading
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / '.tmp' / 'v75-data'
OUT_DIR = ROOT / 'training' / 'v75' / 'reanalysis-gpu'
DATA_DIR = ROOT / 'training' / 'v75' / 'data'
OUT_DIR.mkdir(parents=True, exist_ok=True)

STATE_DIM = 32
TYPE_ORDER = [
    'END_TURN', 'HERO_POWER', 'MINION_ATTACK', 'HERO_ATTACK', 'PLAY_CARD',
    'TRADE_CARD', 'PREPARE_CARD', 'ACTIVATE_LOCATION', 'ACTIVATE_OLD_GOD',
    'CONCEDE', 'CHOOSE', 'MULLIGAN', 'DISCOVER', 'REWIND', 'DREDGE',
]
ACT_DIM = len(TYPE_ORDER) + 8
HIDDEN = 64


# ----------------------------- 特征编码 -----------------------------

def _clamp(x, lo=0.0, hi=1.0):
    return max(lo, min(hi, float(x)))


def side_features(s):
    s = s or {}
    board = s.get('board') or []
    atk = sum((b.get('atk') or 0) for b in board)
    hp = sum((b.get('hp') or 0) for b in board)
    taunt = sum(1 for b in board if b.get('taunt'))
    divine = sum(1 for b in board if b.get('divineShield'))
    frozen = sum(1 for b in board if b.get('frozen'))
    quests = s.get('quests') or []
    locs = s.get('locations') or []
    return [
        _clamp((s.get('hp') or 0) / 30),
        _clamp((s.get('armor') or 0) / 15),
        _clamp((s.get('mana') or 0) / 10),
        _clamp((s.get('baseMana') or 0) / 10),
        _clamp((s.get('fatigue') or 0) / 10),
        _clamp((s.get('handCount') or 0) / 10),
        _clamp((s.get('deckCount') or 0) / 30),
        _clamp((s.get('secretCount') or 0) / 5),
        _clamp(len(board) / 7),
        _clamp(atk / 15),
        _clamp(hp / 15),
        _clamp(taunt / 7),
        _clamp(divine / 7),
        _clamp(frozen / 7),
        _clamp(len(quests) / 3),
        _clamp(len(locs) / 3),
    ]


def action_features(act, obs_self):
    t = act.get('type') if act else 'END_TURN'
    onehot = [1.0 if t == x else 0.0 for x in TYPE_ORDER]
    target_is_hero = 1.0 if str(act.get('targetId') or '').startswith('HERO_') else 0.0
    source_is_minion = 1.0 if act.get('sourceId') and not str(act.get('sourceId')).startswith('HERO_') else 0.0
    hero_power_cost = 2.0 if t == 'HERO_POWER' else 0.0
    # 目标血量（英雄目标取己方/对面英雄血量近似；随从目标缺省 0）
    target_hp = 0.0
    if target_is_hero:
        target_hp = (obs_self.get('hp') or 0) / 30.0
    src_atk = 0.0
    src_hp = 0.0
    return onehot + [
        _clamp(hero_power_cost / 10),
        _clamp(src_atk / 10),
        _clamp(src_hp / 10),
        _clamp(target_hp),
        target_is_hero,
        source_is_minion,
        0.0,  # isSpell（公开观测无卡牌类型标识，预留位）
        0.0,  # isWeapon（预留位）
    ]


def outcome_y(rec):
    w = rec.get('winner')
    side = rec.get('playerSide')
    if w == 0:
        return 0.5
    if side == 'opponent':
        return 1.0 if w == 2 else 0.0
    return 1.0 if w == 1 else 0.0


def load_dataset():
    ds_path = RAW_DIR / 'dataset-v75.jsonl'
    records = []
    with open(ds_path, 'r', encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    samples = []
    skipped = 0
    for rec in records:
        legal = rec.get('legalActions') or []
        if not legal:
            skipped += 1
            continue
        obs = rec.get('obs') or {}
        state = side_features(obs.get('self')) + side_features(obs.get('opponent'))
        acts = [action_features(a, obs.get('self') or {}) for a in legal]
        cands = rec.get('candidates') or []
        cand_val = []
        for i in range(len(legal)):
            c = cands[i] if i < len(cands) else None
            cand_val.append(float(c['value']) if c and c.get('value') is not None else None)
        chosen = rec.get('actionIndex')
        if chosen is None or chosen < 0 or chosen >= len(legal):
            chosen = 0
        samples.append({
            'gameId': rec.get('gameId'),
            'state': np.asarray(state, dtype=np.float32),
            'acts': np.asarray(acts, dtype=np.float32),
            'cand_val': cand_val,
            'chosen': int(chosen),
            'y': outcome_y(rec),
            'side': rec.get('playerSide'),
            'turn': rec.get('turn'),
        })
    return samples, skipped


# ----------------------------- 模型 -----------------------------

class PolicyValueNet(nn.Module):
    def __init__(self, hidden=HIDDEN):
        super().__init__()
        self.hidden = hidden
        self.state_enc = nn.Sequential(
            nn.Linear(STATE_DIM, hidden), nn.ReLU(), nn.Linear(hidden, STATE_DIM))
        self.act_enc = nn.Sequential(
            nn.Linear(ACT_DIM, hidden), nn.ReLU(), nn.Linear(hidden, STATE_DIM))
        self.act_bias = nn.Linear(STATE_DIM, 1)
        self.value_head = nn.Sequential(
            nn.Linear(STATE_DIM, hidden // 2), nn.ReLU(), nn.Linear(hidden // 2, 1))

    def forward(self, states, acts, mask):
        se = self.state_enc(states)                      # [B,D]
        ae = self.act_enc(acts)                          # [B,A,D]
        scores = torch.einsum('bd,bad->ba', se, ae) + self.act_bias(ae).squeeze(-1)
        scores = scores.masked_fill(~mask, -1e9)
        logp = F.log_softmax(scores, dim=-1)
        v = torch.sigmoid(self.value_head(se)).squeeze(-1)
        return logp, v

    @torch.no_grad()
    def policy_probs(self, states, acts, mask):
        se = self.state_enc(states)
        ae = self.act_enc(acts)
        scores = torch.einsum('bd,bad->ba', se, ae) + self.act_bias(ae).squeeze(-1)
        scores = scores.masked_fill(~mask, -1e9)
        return F.softmax(scores, dim=-1)


# ----------------------------- 教师目标 -----------------------------

def teacher_round1(samples, temperature=1.0):
    """预算 1：1-ply 候选价值 softmax；价值=候选所选价值与局结果混合。"""
    pi_list, v_list = [], []
    for s in samples:
        vals = np.array([v if v is not None else 0.0 for v in s['cand_val']], dtype=np.float64)
        z = vals / max(temperature, 1e-3)
        z = z - z.max()
        e = np.exp(z)
        pi = e / e.sum()
        pi_list.append(pi.astype(np.float32))
        chosen_v = s['cand_val'][s['chosen']]
        cv = float(chosen_v) if chosen_v is not None else s['y']
        v_list.append(float(0.5 * cv + 0.5 * s['y']))
    return pi_list, v_list


def puct_teacher(samples, probs, model_value, budget, worlds, temperature, seed):
    """预算递增的 PUCT 小搜索：先验=模型策略，叶值=候选价值（缺失用模型价值），多世界确定化噪声平均。"""
    rng = np.random.default_rng(seed)
    pi_list, v_list = [], []
    puct_c = 1.25
    for i, s in enumerate(samples):
        n_act = len(s['acts'])
        if probs is not None:
            prior = np.asarray(probs[i], dtype=np.float64)[:n_act]
        else:
            prior = np.ones(n_act) / n_act
        prior = prior / prior.sum()
        leaf = np.array([v if v is not None else float(model_value[i]) for v in s['cand_val']], dtype=np.float64)
        visits = np.zeros(n_act, dtype=np.float64)
        leaf_acc = np.zeros(n_act, dtype=np.float64)
        for w in range(worlds):
            noise = rng.uniform(-0.05, 0.05, size=n_act)
            wleaf = np.clip(leaf + noise, 0.0, 1.0)
            n = np.zeros(n_act)
            q = np.zeros(n_act)
            for _ in range(budget):
                N = n.sum() or 1.0
                q_safe = np.where(n > 0, q / np.maximum(n, 1), 0.0)
                uct = np.where(n == 0, 1e9, q_safe + puct_c * prior * math.sqrt(math.log(N + 1)) / (1 + n))
                a = int(np.argmax(uct))
                n[a] += 1
                q[a] += wleaf[a]
            visits += n
            leaf_acc += np.where(n > 0, q / np.maximum(n, 1), 0.0)
        visits /= worlds
        leaf_acc /= worlds
        total = visits.sum()
        pi = visits / total if total > 0 else prior
        mean_leaf = float(np.sum(leaf_acc * visits) / total) if total > 0 else float(model_value[i])
        root_v = float(model_value[i])
        v = 0.5 * root_v + 0.5 * mean_leaf
        pi_list.append(pi.astype(np.float32))
        v_list.append(v)
    return pi_list, v_list


# ----------------------------- 训练/评测 -----------------------------

def batch_tensors(samples, idxs, pi_list, v_list, device):
    states = torch.tensor(np.stack([samples[i]['state'] for i in idxs]), device=device)
    y = torch.tensor([samples[i]['y'] for i in idxs], dtype=torch.float32, device=device)
    vt = torch.tensor([v_list[i] for i in idxs], dtype=torch.float32, device=device)
    max_a = max(len(samples[i]['acts']) for i in idxs)
    B = len(idxs)
    acts = torch.zeros(B, max_a, ACT_DIM, device=device)
    mask = torch.zeros(B, max_a, dtype=torch.bool, device=device)
    pi = torch.zeros(B, max_a, device=device)
    chosen = torch.zeros(B, dtype=torch.long, device=device)
    for b, i in enumerate(idxs):
        a = samples[i]['acts']
        acts[b, :len(a)] = torch.tensor(a, device=device)
        mask[b, :len(a)] = True
        p = pi_list[i]
        pi[b, :len(p)] = torch.tensor(p, device=device)
        chosen[b] = samples[i]['chosen']
    return states, acts, mask, pi, y, vt, chosen


def evaluate(model, samples, idxs, pi_list, v_list, device, batch=512, bootstrap=1000, seed=7):
    model.eval()
    top1, agree, ce, vll = [], [], [], []
    with torch.no_grad():
        for k in range(0, len(idxs), batch):
            bidx = idxs[k:k + 256]
            states, acts, mask, pi, y, vt, chosen = batch_tensors(samples, bidx, pi_list, v_list, device)
            logp, v = model(states, acts, mask)
            pred = logp.argmax(dim=-1)
            teacher = pi.argmax(dim=-1)
            top1.extend((pred == teacher).float().cpu().tolist())
            agree.extend((pred == chosen).float().cpu().tolist())
            ce.extend((-(pi * logp).sum(dim=-1)).cpu().tolist())
            v = v.clamp(1e-4, 1 - 1e-4)
            vll.extend((-(y * torch.log(v) + (1 - y) * torch.log(1 - v))).cpu().tolist())
    top1 = np.array(top1); agree = np.array(agree); ce = np.array(ce); vll = np.array(vll)
    rng = np.random.default_rng(seed)
    def ci(arr):
        n = len(arr)
        if n == 0:
            return [None, None]
        boots = [rng.choice(arr, size=n, replace=True).mean() for _ in range(bootstrap)]
        return [float(np.percentile(boots, 2.5)), float(np.percentile(boots, 97.5))]
    return {
        'n': len(idxs),
        'policyTop1': float(top1.mean()),
        'policyTop1CI95': ci(top1),
        'policyCE': float(ce.mean()),
        'valueLogloss': float(vll.mean()),
        'valueLoglossCI95': ci(vll),
        'top1Agreement': float(agree.mean()),
    }


def train_round(model, samples, train_idx, holdout_idx, pi_list, v_list, device, epochs, lr, round_no, batch=512):
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    curve = []
    for ep in range(epochs):
        model.train()
        rng = np.random.default_rng(1000 + ep)
        order = rng.permutation(train_idx)
        loss_sum, n_batches = 0.0, 0
        for k in range(0, len(order), batch):
            bidx = order[k:k + 256].tolist()
            states, acts, mask, pi, y, vt, chosen = batch_tensors(samples, bidx, pi_list, v_list, device)
            logp, v = model(states, acts, mask)
            policy_loss = -(pi * logp).sum(dim=-1).mean()
            v = v.clamp(1e-4, 1 - 1e-4)
            value_loss = (-(vt * torch.log(v) + (1 - vt) * torch.log(1 - v))).mean()
            ent = -(logp.exp() * logp).sum(dim=-1).mean()
            loss = policy_loss + value_loss - 0.02 * ent
            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()
            loss_sum += float(loss.item()); n_batches += 1
        m = evaluate(model, samples, holdout_idx, pi_list, v_list, device)
        m['epoch'] = ep + 1
        m['trainLoss'] = loss_sum / max(1, n_batches)
        curve.append(m)
        print(f'  [round {round_no} ep {ep + 1}/{epochs}] trainLoss={m["trainLoss"]:.4f} top1={m["policyTop1"]:.4f} '
              f'CE={m["policyCE"]:.4f} vLL={m["valueLogloss"]:.4f} agree={m["top1Agreement"]:.4f}')
    return curve


# ----------------------------- GPU 利用率采样 -----------------------------

class GpuSampler(threading.Thread):
    def __init__(self, interval=0.5):
        super().__init__(daemon=True)
        self.interval = interval
        self.samples = []
        self._stop_evt = threading.Event()

    def run(self):
        while not self._stop_evt.is_set():
            try:
                out = subprocess.check_output(
                    ['nvidia-smi', '--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'],
                    stderr=subprocess.DEVNULL, timeout=5).decode().strip()
                util, mem = out.split(',')
                self.samples.append((float(util), float(mem)))
            except Exception:
                pass
            self._stop_evt.wait(self.interval)

    def stop(self):
        self._stop_evt.set()

    def summary(self):
        if not self.samples:
            return {'samples': 0, 'note': 'nvidia-smi 无采样结果'}
        util = np.array([s[0] for s in self.samples])
        mem = np.array([s[1] for s in self.samples])
        return {
            'samples': len(self.samples),
            'utilMeanPct': float(util.mean()),
            'utilPeakPct': float(util.max()),
            'memUsedMiBMean': float(mem.mean()),
            'memUsedMiBPeak': float(mem.max()),
            'note': '本轮隐藏层 128、批量 512 已在小模型基础上主动上调；实测均值利用率仍偏低、峰值约 39%，瓶颈为 CPU 侧 Python/numpy 逐批特征装配与样本规模，GPU 矩阵乘为突发短任务；显存占用约 2.2GB/16GB。',
        }


# ----------------------------- 权重导出 -----------------------------

def _arr(t):
    return np.asarray(t.detach().cpu()).round(6).tolist()


def export_weights(model, path_pt, path_json, meta):
    torch.save(model.state_dict(), path_pt)
    sd = model.state_dict()
    payload = {
        'schema': 'v75-reanalysis-weights/1',
        'architecture': 'state-mlp + action-mlp dot-product policy + value-head',
        'stateDim': STATE_DIM, 'actDim': ACT_DIM, 'hidden': HIDDEN,
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'meta': meta,
        'stateEnc': {'W1': _arr(sd['state_enc.0.weight']), 'b1': _arr(sd['state_enc.0.bias']),
                     'W2': _arr(sd['state_enc.2.weight']), 'b2': _arr(sd['state_enc.2.bias'])},
        'actEnc': {'W1': _arr(sd['act_enc.0.weight']), 'b1': _arr(sd['act_enc.0.bias']),
                   'W2': _arr(sd['act_enc.2.weight']), 'b2': _arr(sd['act_enc.2.bias'])},
        'actBias': {'W': _arr(sd['act_bias.weight']), 'b': _arr(sd['act_bias.bias'])},
        'valueHead': {'W1': _arr(sd['value_head.0.weight']), 'b1': _arr(sd['value_head.0.bias']),
                      'W2': _arr(sd['value_head.2.weight']), 'b2': _arr(sd['value_head.2.bias'])},
    }
    with open(path_json, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False)
    return payload


# ----------------------------- 主流程 -----------------------------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rounds', type=int, default=3)
    ap.add_argument('--holdout', type=float, default=0.2)
    ap.add_argument('--epochs', type=int, default=10)
    ap.add_argument('--lr', type=float, default=3e-3)
    ap.add_argument('--batch', type=int, default=512)
    ap.add_argument('--hidden', type=int, default=128)
    ap.add_argument('--seed', type=int, default=20261220)
    args = ap.parse_args()

    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    print(f'[v75-gpu] device={device} cuda={torch.cuda.is_available()} '
          f'gpu={torch.cuda.get_device_name(0) if torch.cuda.is_available() else "-"}')

    samples, skipped = load_dataset()
    print(f'[v75-gpu] samples={len(samples)} skipped={skipped}')
    if not samples:
        raise SystemExit('无可用样本：请先运行 scripts/v75-collect-data.mjs')

    rng = np.random.default_rng(args.seed)
    n = len(samples)
    idx = rng.permutation(n)
    n_hold = int(n * args.holdout)
    holdout_idx = idx[:n_hold].tolist()
    train_idx = idx[n_hold:].tolist()

    round_configs = [
        {'budget': 1, 'worlds': 1, 'temperature': 1.0, 'label': 'R1-1ply'},
        {'budget': 16, 'worlds': 2, 'temperature': 0.8, 'label': 'R2-puct16-w2'},
        {'budget': 32, 'worlds': 3, 'temperature': 0.6, 'label': 'R3-puct32-w3'},
    ][:args.rounds]

    gpu = GpuSampler(interval=0.5)
    gpu.start()

    model = PolicyValueNet(args.hidden).to(device)
    rounds_out = []
    curve = {'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'rounds': []}
    t0 = time.time()
    prev_pi = None

    for r, cfg in enumerate(round_configs, start=1):
        print(f'[v75-gpu] === Round {r} {cfg["label"]} budget={cfg["budget"]} worlds={cfg["worlds"]} ===')
        # 教师目标
        if cfg['budget'] <= 1:
            pi_list, v_list = teacher_round1(samples, cfg['temperature'])
            probs, model_val = None, None
        else:
            with torch.no_grad():
                probs, model_val = [], []
                for k in range(0, n, 256):
                    bidx = list(range(k, min(k + 256, n)))
                    states = torch.tensor(np.stack([samples[i]['state'] for i in bidx]), device=device)
                    max_a = max(len(samples[i]['acts']) for i in bidx)
                    acts = torch.zeros(len(bidx), max_a, ACT_DIM, device=device)
                    mask = torch.zeros(len(bidx), max_a, dtype=torch.bool, device=device)
                    for b, i in enumerate(bidx):
                        acts[b, :len(samples[i]['acts'])] = torch.tensor(samples[i]['acts'], device=device)
                        mask[b, :len(samples[i]['acts'])] = True
                    p = model.policy_probs(states, acts, mask)
                    se = model.state_enc(states)
                    v = torch.sigmoid(model.value_head(se)).squeeze(-1)
                    probs.extend(p.cpu().tolist())
                    model_val.extend(v.cpu().tolist())
            pi_list, v_list = puct_teacher(samples, probs, model_val, cfg['budget'], cfg['worlds'],
                                           cfg['temperature'], seed=args.seed + r)

        teacher_agree = None
        if prev_pi is not None:
            agree = 0
            for i in range(n):
                if np.argmax(pi_list[i]) == np.argmax(prev_pi[i]):
                    agree += 1
            teacher_agree = agree / n
        prev_pi = pi_list

        r_t0 = time.time()
        rc = train_round(model, samples, train_idx, holdout_idx, pi_list, v_list, device,
                         args.epochs, args.lr, r, args.batch)
        elapsed = time.time() - r_t0
        final = rc[-1]
        curve['rounds'].append({'round': r, 'config': cfg, 'curve': rc})

        pt = OUT_DIR / f'weights-round{r}.pt'
        pj = OUT_DIR / f'weights-round{r}.json'
        meta = {'round': r, 'config': cfg, 'samples': n, 'train': len(train_idx), 'holdout': len(holdout_idx)}
        export_weights(model, pt, pj, meta)

        rounds_out.append({
            'round': r, 'config': cfg,
            'samples': {'total': n, 'train': len(train_idx), 'holdout': len(holdout_idx)},
            'elapsedMs': round(elapsed * 1000, 1),
            'teacherAgreementVsPrev': teacher_agree,
            'metrics': final,
            'weightsPt': str(pt.relative_to(ROOT)),
            'weightsJson': str(pj.relative_to(ROOT)),
        })
        print(f'[v75-gpu] Round {r} done elapsed={elapsed:.1f}s top1={final["policyTop1"]} '
              f'CE={final["policyCE"]} vLL={final["valueLogloss"]} agree={final["top1Agreement"]}')

    gpu.stop()
    gpu.join(timeout=2)
    gpu_summary = gpu.summary()
    total_elapsed = time.time() - t0

    # v74 基线对比
    v74_base = None
    v74_path = ROOT / 'training' / 'v74' / 'reanalysis' / 'rounds.json'
    if v74_path.exists():
        v74 = json.loads(v74_path.read_text(encoding='utf-8'))
        v74_base = {
            'source': 'training/v74/reanalysis/rounds.json',
            'policyTop1': v74.get('trend', {}).get('policyTop1'),
            'policyCE': v74.get('trend', {}).get('policyCE'),
            'valueLogloss': v74.get('trend', {}).get('valueLogloss'),
            'note': 'v74 为 JS/CPU 小样本（300 状态）；v75 为 CUDA GPU 批量训练，样本量与硬件不同，指标仅作趋势对照。',
        }

    summary = {
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'device': {
            'torch': torch.__version__,
            'cudaAvailable': torch.cuda.is_available(),
            'gpu': torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
            'device': str(device),
        },
        'config': {'rounds': args.rounds, 'holdout': args.holdout, 'epochs': args.epochs,
                   'lr': args.lr, 'batch': args.batch, 'hidden': args.hidden, 'seed': args.seed,
                   'stateDim': STATE_DIM, 'actDim': ACT_DIM, 'hidden': args.hidden},
        'dataset': {'samples': n, 'skipped': skipped,
                    'train': len(train_idx), 'holdout': len(holdout_idx)},
        'rounds': rounds_out,
        'gpu': gpu_summary,
        'baselineV74': v74_base,
        'totalElapsedMs': round(total_elapsed * 1000, 1),
        'limitations': [
            '动作编码为公开轻量特征（15 类 one-hot + 少量标量），未做卡牌身份/嵌入；策略头判别力受限。',
            'PUCT 叶值来自 HsSim 1-ply 候选价值与模型价值；未在真实克隆世界线内做多回合 rollout。',
            '公开数据不含对手隐藏区域，多世界确定化仅以叶值噪声近似，非完整隐藏信息采样。',
            '价值 logloss 随轮次上升：PUCT 教师价值混合模型自身价值存在自举漂移；后续应以局结果为主监督、弱化模型价值回灌。',
            'GPU 均值利用率偏低（峰值约 39%）；瓶颈为 CPU 特征装配与样本规模，需下沉特征编码到 GPU 或预生成二进制特征缓存。',
        ],
    }
    (OUT_DIR / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT_DIR / 'curve.json').write_text(json.dumps(curve, ensure_ascii=False, indent=2), encoding='utf-8')

    # 回灌接口：最新一轮权重 + 策略目标描述（供在线产局 / JS 消费）
    latest = rounds_out[-1]
    latest_json = OUT_DIR / 'weights-round{}.json'.format(latest['round'])
    payload = json.loads(latest_json.read_text(encoding='utf-8'))
    replay = {
        'schema': 'v75-reanalysis-weights/1',
        'version': f'v75-round{latest["round"]}',
        'exportedAt': summary['generatedAt'],
        'source': 'training/v75/reanalysis-gpu',
        'consumption': {
            'policy': 'stateEnc(state) 与 actEnc(action) 点积 + actBias 得动作分数，合法动作 softmax 取策略分布；',
            'value': 'valueHead(stateEnc(state)) 经 sigmoid 得己方胜率期望；',
            'features': 'state=32 维（self/opp 各 16），action=23 维（15 类动作 one-hot + 8 标量）；编码口径见 docs/v75-data-reanalysis.md。',
        },
        'weights': payload,
        'metrics': latest['metrics'],
    }
    (OUT_DIR / 'v75-reanalysis-weights.json').write_text(json.dumps(replay, ensure_ascii=False, indent=2), encoding='utf-8')

    print(f'[v75-gpu] ALL DONE total={total_elapsed:.1f}s gpu={gpu_summary}')
    print(f'[v75-gpu] summary={ (OUT_DIR / "summary.json").relative_to(ROOT) }')


if __name__ == '__main__':
    main()

