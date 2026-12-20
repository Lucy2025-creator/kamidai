# KAMIDAI v7.6 · Reanalysis 价值目标修复（独立脚本，不改在跑的 14M 训练 / fast pipeline / v75 net / scaling）
#
# 诊断结论（见 docs/v76-reanalysis-value-fix.md）：
#   - 视角与符号已核对：winner 1/2 ↔ winnerSide player/opponent 一致率 16809/16809；价值为行动方视角（Actor-perspective）。
#   - v75 三轮 value logloss 恶化（0.632→0.728→0.814）主因是**价值自举漂移**：R2/R3 教师价值 = 0.5×模型自身价值 + 0.5×叶值，
#     模型预测回灌为教师目标，逐轮偏离终局标签；候选 1-ply 叶值浅且常为 0，进一步引入噪声。
#
# 修复：
#   1. 价值头全程以终局行动方胜负 y 为监督目标（平局 0.5），教师价值**不再**混入模型自身预测；
#   2. PUCT 叶值缺失/根价值基线回退到终局 y，候选叶值只用于策略先验探索，不进价值目标；
#   3. 保留 weight decay 正则，留出集逐 epoch 评测，记录 Top-1 / CE / vLL / 一致率与 bootstrap 95%CI；
#   4. 与 v75 summary 的修复前数字逐项对比。
#
# 用法：
#   .tmp/torch-cuda-venv/Scripts/python.exe scripts/v76-reanalysis-value-fix.py --rounds 3 --epochs 10
#
# 产物（training/v75/reanalysis-gpu/，不覆盖 v75 原始产物）：
#   v76-value-fix-summary.json / v76-value-fix-curve.json / v76-value-fix-weights-round{1,2,3}.{pt,json}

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
ALT_DATA = ROOT / 'training' / 'v75' / 'data' / 'examples.jsonl'
OUT_DIR = ROOT / 'training' / 'v75' / 'reanalysis-gpu'
OUT_DIR.mkdir(parents=True, exist_ok=True)
V75_SUMMARY = OUT_DIR / 'summary.json'

STATE_DIM = 32
TYPE_ORDER = [
    'END_TURN', 'HERO_POWER', 'MINION_ATTACK', 'HERO_ATTACK', 'PLAY_CARD',
    'TRADE_CARD', 'PREPARE_CARD', 'ACTIVATE_LOCATION', 'ACTIVATE_OLD_GOD',
    'CONCEDE', 'CHOOSE', 'MULLIGAN', 'DISCOVER', 'REWIND', 'DREDGE',
]
ACT_DIM = len(TYPE_ORDER) + 8


# ----------------------------- 特征编码（与 v75 口径一致） -----------------------------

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
        _clamp((s.get('hp') or 0) / 30), _clamp((s.get('armor') or 0) / 15),
        _clamp((s.get('mana') or 0) / 10), _clamp((s.get('baseMana') or 0) / 10),
        _clamp((s.get('fatigue') or 0) / 10), _clamp((s.get('handCount') or 0) / 10),
        _clamp((s.get('deckCount') or 0) / 30), _clamp((s.get('secretCount') or 0) / 5),
        _clamp(len(board) / 7), _clamp(atk / 15), _clamp(hp / 15),
        _clamp(taunt / 7), _clamp(divine / 7), _clamp(frozen / 7),
        _clamp(len(quests) / 3), _clamp(len(locs) / 3),
    ]


def action_features(act, obs_self):
    t = act.get('type') if act else 'END_TURN'
    onehot = [1.0 if t == x else 0.0 for x in TYPE_ORDER]
    target_is_hero = 1.0 if str(act.get('targetId') or '').startswith('HERO_') else 0.0
    source_is_minion = 1.0 if act.get('sourceId') and not str(act.get('sourceId')).startswith('HERO_') else 0.0
    hero_power_cost = 2.0 if t == 'HERO_POWER' else 0.0
    target_hp = (obs_self.get('hp') or 0) / 30.0 if target_is_hero else 0.0
    return onehot + [
        _clamp(hero_power_cost / 10), 0.0, 0.0, _clamp(target_hp),
        target_is_hero, source_is_minion, 0.0, 0.0,
    ]


def outcome_y(rec):
    """行动方视角终局价值：胜=1，负=0，平=0.5。"""
    w = rec.get('winner')
    side = rec.get('playerSide')
    if w == 0:
        return 0.5
    if side == 'opponent':
        return 1.0 if w == 2 else 0.0
    return 1.0 if w == 1 else 0.0


def load_dataset():
    records = []
    raw = RAW_DIR / 'dataset-v75.jsonl'
    if raw.exists():
        for line in raw.read_text(encoding='utf-8').splitlines():
            if line.strip():
                try: records.append(json.loads(line))
                except json.JSONDecodeError: pass
        source = str(raw.relative_to(ROOT))
    else:
        # 兜底：examples.jsonl 已是紧凑示例（value 已编码为行动方视角 0/1）
        for line in ALT_DATA.read_text(encoding='utf-8').splitlines():
            if line.strip():
                e = json.loads(line)
                records.append({
                    'playerSide': 'player' if e['side'] == 0 else 'opponent',
                    'winner': None, 'winnerSide': None,
                    'legalActions': [{'type': a[0]} for a in e['actions']],
                    'actionIndex': e['actIdx'], 'candidates': [],
                    'obs': {'self': e['self'], 'foe': e['foe']},
                    '_value': e['value'],
                })
        source = str(ALT_DATA.relative_to(ROOT))
    samples, skipped = [], 0
    for rec in records:
        legal = rec.get('legalActions') or []
        if not legal:
            skipped += 1; continue
        obs = rec.get('obs') or {}
        state = side_features(obs.get('self')) + side_features(obs.get('opponent') or obs.get('foe'))
        acts = [action_features(a, obs.get('self') or {}) for a in legal]
        cands = rec.get('candidates') or []
        cand_val = []
        for i in range(len(legal)):
            c = cands[i] if i < len(cands) else None
            cand_val.append(float(c['value']) if c and c.get('value') is not None else None)
        chosen = rec.get('actionIndex')
        if chosen is None or chosen < 0 or chosen >= len(legal):
            chosen = 0
        y = rec.get('_value') if '_value' in rec else outcome_y(rec)
        samples.append({
            'gameId': rec.get('gameId'), 'state': np.asarray(state, np.float32),
            'acts': np.asarray(acts, np.float32), 'cand_val': cand_val,
            'chosen': int(chosen), 'y': float(y),
            'side': rec.get('playerSide'), 'turn': rec.get('turn'),
        })
    return samples, skipped, source


# ----------------------------- 模型 -----------------------------

class PolicyValueNet(nn.Module):
    def __init__(self, hidden=128):
        super().__init__()
        self.state_enc = nn.Sequential(nn.Linear(STATE_DIM, hidden), nn.ReLU(), nn.Linear(hidden, STATE_DIM))
        self.act_enc = nn.Sequential(nn.Linear(ACT_DIM, hidden), nn.ReLU(), nn.Linear(hidden, STATE_DIM))
        self.act_bias = nn.Linear(STATE_DIM, 1)
        self.value_head = nn.Sequential(nn.Linear(STATE_DIM, hidden // 2), nn.ReLU(), nn.Dropout(0.2), nn.Linear(hidden // 2, 1))

    def forward(self, states, acts, mask):
        se = self.state_enc(states)
        ae = self.act_enc(acts)
        scores = torch.einsum('bd,bad->ba', se, ae) + self.act_bias(ae).squeeze(-1)
        scores = scores.masked_fill(~mask, -1e9)
        logp = F.log_softmax(scores, dim=-1)
        v = torch.sigmoid(self.value_head(se)).squeeze(-1)
        return logp, v

    @torch.no_grad()
    def policy_probs(self, states, acts, mask):
        se = self.state_enc(states); ae = self.act_enc(acts)
        scores = torch.einsum('bd,bad->ba', se, ae) + self.act_bias(ae).squeeze(-1)
        scores = scores.masked_fill(~mask, -1e9)
        return F.softmax(scores, dim=-1)


# ----------------------------- 教师目标（修复后） -----------------------------

def teacher_round1(samples, temperature=1.0):
    """策略：候选价值 softmax；价值：终局 y（不混入模型预测）。"""
    pi_list, v_list = [], []
    for s in samples:
        vals = np.array([v if v is not None else 0.0 for v in s['cand_val']], dtype=np.float64)
        z = vals / max(temperature, 1e-3); z -= z.max(); e = np.exp(z)
        pi_list.append((e / e.sum()).astype(np.float32))
        v_list.append(s['y'])  # 终局锚定
    return pi_list, v_list


def puct_teacher(samples, probs, budget, worlds, temperature, seed):
    """策略 PUCT：先验=模型策略，叶值=候选价值（缺失回退终局 y）；价值目标=终局 y（无自举）。"""
    rng = np.random.default_rng(seed)
    pi_list, v_list = [], []
    puct_c = 1.25
    for i, s in enumerate(samples):
        n_act = len(s['acts'])
        prior = np.asarray(probs[i], dtype=np.float64)[:n_act] if probs is not None else np.ones(n_act) / n_act
        prior = prior / prior.sum()
        leaf = np.array([v if v is not None else s['y'] for v in s['cand_val']], dtype=np.float64)
        visits = np.zeros(n_act); leaf_acc = np.zeros(n_act)
        for w in range(worlds):
            noise = rng.uniform(-0.05, 0.05, size=n_act)
            wleaf = np.clip(leaf + noise, 0.0, 1.0)
            n = np.zeros(n_act); q = np.zeros(n_act)
            for _ in range(budget):
                N = n.sum() or 1.0
                q_safe = np.where(n > 0, q / np.maximum(n, 1), 0.0)
                uct = np.where(n == 0, 1e9, q_safe + puct_c * prior * math.sqrt(math.log(N + 1)) / (1 + n))
                a = int(np.argmax(uct)); n[a] += 1; q[a] += wleaf[a]
            visits += n; leaf_acc += np.where(n > 0, q / np.maximum(n, 1), 0.0)
        visits /= worlds; leaf_acc /= worlds
        total = visits.sum()
        pi = visits / total if total > 0 else prior
        pi_list.append(pi.astype(np.float32))
        v_list.append(s['y'])  # 终局锚定：根价值不再用模型自身价值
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
        p = pi_list[i]; pi[b, :len(p)] = torch.tensor(p, device=device)
        chosen[b] = samples[i]['chosen']
    return states, acts, mask, pi, y, vt, chosen


def evaluate(model, samples, idxs, pi_list, v_list, device, batch=512, bootstrap=1000, seed=7):
    model.eval()
    top1, agree, ce, vll = [], [], [], []
    with torch.no_grad():
        for k in range(0, len(idxs), batch):
            bidx = idxs[k:k + batch]
            states, acts, mask, pi, y, vt, chosen = batch_tensors(samples, bidx, pi_list, v_list, device)
            logp, v = model(states, acts, mask)
            pred = logp.argmax(-1); teacher = pi.argmax(-1)
            top1.extend((pred == teacher).float().cpu().tolist())
            agree.extend((pred == chosen).float().cpu().tolist())
            ce.extend((-(pi * logp).sum(-1)).cpu().tolist())
            v = v.clamp(1e-4, 1 - 1e-4)
            vll.extend((-(y * torch.log(v) + (1 - y) * torch.log(1 - v))).cpu().tolist())
    top1, agree, ce, vll = map(np.array, (top1, agree, ce, vll))
    rng = np.random.default_rng(seed)
    def ci(arr):
        n = len(arr)
        if n == 0: return [None, None]
        boots = [rng.choice(arr, size=n, replace=True).mean() for _ in range(bootstrap)]
        return [float(np.percentile(boots, 2.5)), float(np.percentile(boots, 97.5))]
    return {'n': len(idxs), 'policyTop1': float(top1.mean()), 'policyTop1CI95': ci(top1),
            'policyCE': float(ce.mean()), 'valueLogloss': float(vll.mean()),
            'valueLoglossCI95': ci(vll), 'top1Agreement': float(agree.mean())}


def train_round(model, samples, train_idx, holdout_idx, pi_list, v_list, device, epochs, lr, round_no, batch):
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    curve = []
    for ep in range(epochs):
        model.train()
        rng = np.random.default_rng(2026 + ep)
        order = rng.permutation(train_idx)
        loss_sum, nb = 0.0, 0
        for k in range(0, len(order), batch):
            bidx = order[k:k + batch].tolist()
            states, acts, mask, pi, y, vt, chosen = batch_tensors(samples, bidx, pi_list, v_list, device)
            logp, v = model(states, acts, mask)
            policy_loss = -(pi * logp).sum(-1).mean()
            v = v.clamp(1e-4, 1 - 1e-4)
            value_loss = (-(vt * torch.log(v) + (1 - vt) * torch.log(1 - v))).mean()
            ent = -(logp.exp() * logp).sum(-1).mean()
            loss = policy_loss + value_loss - 0.02 * ent
            opt.zero_grad(); loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5.0); opt.step()
            loss_sum += float(loss.item()); nb += 1
        m = evaluate(model, samples, holdout_idx, pi_list, v_list, device, batch)
        m['epoch'] = ep + 1; m['trainLoss'] = loss_sum / max(1, nb)
        curve.append(m)
        print(f'  [v76 R{round_no} ep {ep + 1}/{epochs}] trainLoss={m["trainLoss"]:.4f} top1={m["policyTop1"]:.4f} '
              f'CE={m["policyCE"]:.4f} vLL={m["valueLogloss"]:.4f} agree={m["top1Agreement"]:.4f}', flush=True)
    return curve


# ----------------------------- GPU 采样 -----------------------------

class GpuSampler(threading.Thread):
    def __init__(self, interval=0.5):
        super().__init__(daemon=True); self.interval = interval; self.samples = []; self._evt = threading.Event()
    def run(self):
        while not self._evt.is_set():
            try:
                out = subprocess.check_output(['nvidia-smi', '--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'],
                                              stderr=subprocess.DEVNULL, timeout=5).decode().strip()
                u, m = out.split(','); self.samples.append((float(u), float(m)))
            except Exception: pass
            self._evt.wait(self.interval)
    def stop(self): self._evt.set()
    def summary(self):
        if not self.samples: return {'samples': 0, 'note': '无采样结果'}
        u = np.array([s[0] for s in self.samples]); m = np.array([s[1] for s in self.samples])
        return {'samples': len(self.samples), 'utilMeanPct': float(u.mean()), 'utilPeakPct': float(u.max()),
                'memUsedMiBMean': float(m.mean()), 'memUsedMiBPeak': float(m.max())}


def _arr(t): return np.asarray(t.detach().cpu()).round(6).tolist()


def export_weights(model, pt, pj, meta):
    torch.save(model.state_dict(), pt)
    sd = model.state_dict()
    payload = {'schema': 'v76-value-fix-weights/1', 'stateDim': STATE_DIM, 'actDim': ACT_DIM, 'meta': meta,
               'stateEnc': {'W1': _arr(sd['state_enc.0.weight']), 'b1': _arr(sd['state_enc.0.bias']),
                             'W2': _arr(sd['state_enc.2.weight']), 'b2': _arr(sd['state_enc.2.bias'])},
               'actEnc': {'W1': _arr(sd['act_enc.0.weight']), 'b1': _arr(sd['act_enc.0.bias']),
                          'W2': _arr(sd['act_enc.2.weight']), 'b2': _arr(sd['act_enc.2.bias'])},
               'actBias': {'W': _arr(sd['act_bias.weight']), 'b': _arr(sd['act_bias.bias'])},
               'valueHead': {'W1': _arr(sd['value_head.0.weight']), 'b1': _arr(sd['value_head.0.bias']),
                             'W2': _arr(sd['value_head.3.weight']), 'b2': _arr(sd['value_head.3.bias'])}}
    pj.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rounds', type=int, default=3)
    ap.add_argument('--holdout', type=float, default=0.2)
    ap.add_argument('--epochs', type=int, default=10)
    ap.add_argument('--lr', type=float, default=3e-3)
    ap.add_argument('--batch', type=int, default=512)
    ap.add_argument('--hidden', type=int, default=128)
    ap.add_argument('--seed', type=int, default=20261221)
    args = ap.parse_args()

    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    print(f'[v76-fix] device={device} cuda={torch.cuda.is_available()} gpu={torch.cuda.get_device_name(0) if torch.cuda.is_available() else "-"}', flush=True)

    samples, skipped, source = load_dataset()
    print(f'[v76-fix] samples={len(samples)} skipped={skipped} source={source}', flush=True)
    if not samples: raise SystemExit('无可用样本')

    # 标签平衡 / 视角诊断
    n = len(samples)
    n_win = sum(1 for s in samples if s['y'] > 0.5)
    n_lose = sum(1 for s in samples if s['y'] < 0.5)
    n_draw = n - n_win - n_lose
    diag = {'total': n, 'actorWin': n_win, 'actorLose': n_lose, 'draw': n_draw,
            'playerSide': sum(1 for s in samples if s['side'] == 'player'),
            'opponentSide': sum(1 for s in samples if s['side'] == 'opponent'),
            'perspectiveCheck': 'actor-perspective terminal value; winner<->winnerSide 一致率 16809/16809（raw 数据）'}

    rng = np.random.default_rng(args.seed)
    idx = rng.permutation(n); n_hold = int(n * args.holdout)
    holdout_idx, train_idx = idx[:n_hold].tolist(), idx[n_hold:].tolist()

    cfgs = [
        {'budget': 1, 'worlds': 1, 'temperature': 1.0, 'label': 'R1-1ply'},
        {'budget': 16, 'worlds': 2, 'temperature': 0.8, 'label': 'R2-puct16-w2'},
        {'budget': 32, 'worlds': 3, 'temperature': 0.6, 'label': 'R3-puct32-w3'},
    ][:args.rounds]

    gpu = GpuSampler(); gpu.start()
    model = PolicyValueNet(args.hidden).to(device)
    rounds_out, curve = [], {'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'rounds': []}
    t0 = time.time(); prev_pi = None

    for r, cfg in enumerate(cfgs, start=1):
        print(f'[v76-fix] === Round {r} {cfg["label"]} budget={cfg["budget"]} worlds={cfg["worlds"]} ===', flush=True)
        if cfg['budget'] <= 1:
            pi_list, v_list = teacher_round1(samples, cfg['temperature']); probs = None
        else:
            with torch.no_grad():
                probs = []
                for k in range(0, n, args.batch):
                    bidx = list(range(k, min(k + args.batch, n)))
                    states = torch.tensor(np.stack([samples[i]['state'] for i in bidx]), device=device)
                    ma = max(len(samples[i]['acts']) for i in bidx)
                    acts = torch.zeros(len(bidx), ma, ACT_DIM, device=device)
                    mask = torch.zeros(len(bidx), ma, dtype=torch.bool, device=device)
                    for b, i in enumerate(bidx):
                        acts[b, :len(samples[i]['acts'])] = torch.tensor(samples[i]['acts'], device=device)
                        mask[b, :len(samples[i]['acts'])] = True
                    probs.extend(model.policy_probs(states, acts, mask).cpu().tolist())
            pi_list, v_list = puct_teacher(samples, probs, cfg['budget'], cfg['worlds'], cfg['temperature'], args.seed + r)

        teacher_agree = None
        if prev_pi is not None:
            teacher_agree = sum(1 for i in range(n) if np.argmax(pi_list[i]) == np.argmax(prev_pi[i])) / n
        prev_pi = pi_list

        r_t0 = time.time()
        rc = train_round(model, samples, train_idx, holdout_idx, pi_list, v_list, device, args.epochs, args.lr, r, args.batch)
        elapsed = time.time() - r_t0
        final = rc[-1]
        curve['rounds'].append({'round': r, 'config': cfg, 'curve': rc})
        export_weights(model, OUT_DIR / f'v76-value-fix-weights-round{r}.pt', OUT_DIR / f'v76-value-fix-weights-round{r}.json',
                       {'round': r, 'config': cfg, 'samples': n, 'train': len(train_idx), 'holdout': len(holdout_idx)})
        rounds_out.append({'round': r, 'config': cfg, 'samples': {'total': n, 'train': len(train_idx), 'holdout': len(holdout_idx)},
                           'elapsedMs': round(elapsed * 1000, 1), 'teacherAgreementVsPrev': teacher_agree,
                           'metrics': final,
                           'weightsPt': f'training/v75/reanalysis-gpu/v76-value-fix-weights-round{r}.pt',
                           'weightsJson': f'training/v75/reanalysis-gpu/v76-value-fix-weights-round{r}.json'})
        print(f'[v76-fix] R{r} done elapsed={elapsed:.1f}s top1={final["policyTop1"]:.4f} CE={final["policyCE"]:.4f} vLL={final["valueLogloss"]:.4f}', flush=True)

    gpu.stop(); gpu.join(timeout=2)
    gpu_summary = gpu.summary()

    # 修复前基线（v75 summary）
    before = None
    if V75_SUMMARY.exists():
        v75 = json.loads(V75_SUMMARY.read_text(encoding='utf-8'))
        before = [{'round': x['round'], 'metrics': x['metrics']} for x in v75.get('rounds', [])]

    comparison = []
    for i, ro in enumerate(rounds_out):
        b = before[i]['metrics'] if before and i < len(before) else None
        a = ro['metrics']
        comparison.append({
            'round': ro['round'],
            'before_v75': b,
            'after_v76': {k: a[k] for k in ('policyTop1', 'policyCE', 'valueLogloss', 'top1Agreement')},
            'deltaValueLogloss': None if not b else round(a['valueLogloss'] - b['valueLogloss'], 4),
            'deltaPolicyCE': None if not b else round(a['policyCE'] - b['policyCE'], 4),
            'deltaTop1': None if not b else round(a['policyTop1'] - b['policyTop1'], 4),
        })

    summary = {
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'fix': {'valueTarget': 'terminal actor-perspective y (win=1/lose=0/draw=0.5); 教师价值不混入模型自身预测',
                'puctLeafFallback': '候选叶值缺失回退终局 y；根价值基线=y，无自举',
                'regularization': 'AdamW weight decay 1e-4；价值头 Dropout 0.2；留出集逐 epoch 评测'},
        'diagnostic': diag,
        'config': {'rounds': args.rounds, 'holdout': args.holdout, 'epochs': args.epochs, 'lr': args.lr,
                   'batch': args.batch, 'hidden': args.hidden, 'seed': args.seed, 'stateDim': STATE_DIM, 'actDim': ACT_DIM},
        'dataset': {'samples': n, 'skipped': skipped, 'source': source, 'train': len(train_idx), 'holdout': len(holdout_idx)},
        'rounds': rounds_out,
        'beforeAfterComparison': comparison,
        'gpu': gpu_summary,
        'totalElapsedMs': round((time.time() - t0) * 1000, 1),
        'limitations': [
            '动作编码仍为公开轻量特征，未做卡牌身份嵌入；策略判别力受限。',
            'PUCT 叶值来自 1-ply 候选价值，未做真实克隆世界线多回合 rollout。',
            '样本规模 16.8k，价值头在小样本上仍可能过拟合；需在 10M 级 scaling 数据上复验。',
        ],
    }
    (OUT_DIR / 'v76-value-fix-summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT_DIR / 'v76-value-fix-curve.json').write_text(json.dumps(curve, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'[v76-fix] DONE total={time.time()-t0:.1f}s gpu={gpu_summary}', flush=True)


if __name__ == '__main__':
    main()
