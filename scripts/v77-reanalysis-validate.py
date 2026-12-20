# KAMIDAI v7.7 · Reanalysis 价值修复复验（第二优先；不改动在跑的 v3 / fast pipeline / 训练脚本 / v75 net）
#
# 目的：在 10M 级 scaling 数据留出切片上复验 v76 价值修复（基线 vLL 0.5295 / 0.5215 / 0.5220），
#       并记录策略 Top-1 相对 v75 基线（0.5502 / 0.5117 / 0.5737）的代价。
#
# 口径：
#   - 数据源：training/v75/scaling/data-scale/*.npz（14 键紧凑张量，编码口径同 v75 prepare_scale）。
#   - 特征重建：npz hero / sb / fb / hand / actions 重建 v76 小模型所需的 32 维场面 + 23 维动作特征；
#     动作类型按 vocab ACTION_TYPES 映射到 v76 TYPE_ORDER，未知名归入 OTHER。
#   - 价值标签：npz value（行动方视角 胜=1 / 负=0），与 v76 终局锚定一致；不读 truth。
#   - 评估：加载 v76 三轮保存权重（stateEnc/actEnc/actBias/valueHead），在固定种子留出切片上算
#     policy Top-1（argmax 对 chosen）、policy CE、value logloss；bootstrap 95%CI。
#
# 说明（GPU 与 v3 冲突时）：
#   - 默认 device=cpu，--device cuda 仅在 GPU 空闲时使用；v3 训练 / fast pipeline 不受本脚本影响。
#   - 策略 Top-1 代价找回（policy/value 损失权重 λ、策略标签平滑）的短训练 sweep 入口见 --sweep；
#     不在 v3 占卡时自动运行，结果以本次留出切片实测为准，不得用 16.8k 小样本数字冒充 10M 复验。
#
# 用法：
#   .tmp/torch-cuda-venv/Scripts/python.exe scripts/v77-reanalysis-validate.py --max-samples 20000
#
# 产物：training/v77/reanalysis-validate/v77-reanalysis-summary.json

from __future__ import annotations
import argparse, json, sys, time, types
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import torch
import torch.nn as nn
import torch.nn.functional as F

torch.set_num_threads(2)
torch.set_num_interop_threads(1)

from training.v75.net import vocab as V

OUT_DIR = ROOT / 'training' / 'v77' / 'reanalysis-validate'
OUT_DIR.mkdir(parents=True, exist_ok=True)
SCALE_MANIFEST = ROOT / 'training' / 'v75' / 'scaling' / 'data-scale' / 'manifest.json'

STATE_DIM = 32
TYPE_ORDER = [
    'END_TURN', 'HERO_POWER', 'MINION_ATTACK', 'HERO_ATTACK', 'PLAY_CARD',
    'TRADE_CARD', 'PREPARE_CARD', 'ACTIVATE_LOCATION', 'ACTIVATE_OLD_GOD',
    'CONCEDE', 'CHOOSE', 'MULLIGAN', 'DISCOVER', 'REWIND', 'DREDGE',
]
ACT_DIM = len(TYPE_ORDER) + 8
TYPE_TO_IDX = {t: i for i, t in enumerate(TYPE_ORDER)}
OTHER_ACT_IDX = TYPE_TO_IDX['DREDGE']

# v76 基线（修复后，holdout n=3361），供对比，不参与训练。
V76_BASELINE = [
    {'round': 1, 'policyTop1': 0.5257, 'policyCE': 1.9886, 'valueLogloss': 0.5295, 'top1Agreement': 0.5183},
    {'round': 2, 'policyTop1': 0.4677, 'policyCE': 1.9281, 'valueLogloss': 0.5215, 'top1Agreement': 0.4659},
    {'round': 3, 'policyTop1': 0.5528, 'policyCE': 1.8787, 'valueLogloss': 0.5220, 'top1Agreement': 0.4662},
]
V75_BASELINE = [
    {'round': 1, 'policyTop1': 0.5502, 'valueLogloss': 0.6318},
    {'round': 2, 'policyTop1': 0.5117, 'valueLogloss': 0.7280},
    {'round': 3, 'policyTop1': 0.5737, 'valueLogloss': 0.8144},
]


def _clamp(x, lo=0.0, hi=1.0):
    return max(lo, min(hi, float(x)))


def act_type_idx(vocab_type_idx: int) -> int:
    name = V.ACTION_TYPES[vocab_type_idx] if 0 <= vocab_type_idx < len(V.ACTION_TYPES) else 'OTHER'
    return TYPE_TO_IDX.get(name, OTHER_ACT_IDX)


def side_features_from_npz(hero: np.ndarray, sb: np.ndarray, fb: np.ndarray):
    """hero 19 维 + sb/fb 7×11 重建 v76 side_features 32 维。"""
    def board_feat(side):
        atk = float(side[:, 1].sum()); hp = float(side[:, 2].sum())
        taunt = int(side[:, 2].__len__() and bool(side[side[:, 1] > 0, 3].sum())) if False else 0
        # 旗帜位：f0 frozen, f1 taunt, f4 divineShield
        taunt = int(np.count_nonzero(side[:, 4] > 0))
        divine = int(np.count_nonzero(side[:, 7] > 0))
        frozen = int(np.count_nonzero(side[:, 3] > 0))
        return atk, hp, taunt, divine, frozen
    s_atk, s_hp, s_taunt, s_div, s_frz = board_feat(sb)
    f_atk, f_hp, f_taunt, f_div, f_frz = board_feat(fb)
    return [
        _clamp(hero[0]), _clamp(hero[1]), _clamp(hero[2]), _clamp(hero[3]),
        _clamp(hero[4]), _clamp(hero[5]), _clamp(hero[6]), _clamp(hero[7]),
        _clamp(len(np.nonzero(sb[:, 1])) / 7), _clamp(s_atk / 15), _clamp(s_hp / 15),
        _clamp(s_taunt / 7), _clamp(s_div / 7), _clamp(s_frz / 7),
        _clamp(0.0 / 3), _clamp(0.0 / 3),
        _clamp(hero[8]), _clamp(hero[9]), _clamp(hero[10]), _clamp(hero[11]),
        _clamp(hero[12]), _clamp(len(np.nonzero(fb[:, 1])) / 7), _clamp(f_atk / 15), _clamp(f_hp / 15),
        _clamp(f_taunt / 7), _clamp(f_div / 7), _clamp(f_frz / 7),
        _clamp(0.0 / 3), _clamp(0.0 / 3),
        _clamp(hero[17]), _clamp(hero[18]), _clamp(0.0),
    ]


def action_features_from_npz(act: np.ndarray, hero: np.ndarray) -> list:
    t_idx = act_type_idx(int(act[0]))
    onehot = [1.0 if t_idx == i else 0.0 for i in range(len(TYPE_ORDER))]
    target_is_hero = 1.0 if int(act[2]) == V.HERO_ID else 0.0
    source_is_minion = 1.0 if int(act[1]) != V.HERO_ID and int(act[1]) > V.COIN_ID else 0.0
    hero_power_cost = 2.0 if TYPE_ORDER[t_idx] == 'HERO_POWER' else 0.0
    target_hp = hero[8] if target_is_hero else 0.0
    return onehot + [
        _clamp(hero_power_cost / 10), 0.0, 0.0, _clamp(target_hp),
        target_is_hero, source_is_minion, 0.0, 0.0,
    ]


class PolicyValueNet(nn.Module):
    def __init__(self, hidden=128):
        super().__init__()
        self.state_enc = nn.Sequential(nn.Linear(STATE_DIM, hidden), nn.ReLU(), nn.Linear(hidden, STATE_DIM))
        self.act_enc = nn.Sequential(nn.Linear(ACT_DIM, hidden), nn.ReLU(), nn.Linear(hidden, STATE_DIM))
        self.act_bias = nn.Linear(STATE_DIM, 1)
        self.value_head = nn.Sequential(nn.Linear(STATE_DIM, hidden // 2), nn.ReLU(), nn.Dropout(0.2), nn.Linear(hidden // 2, 1))

    def forward(self, states, acts, mask):
        se = self.state_enc(states); ae = self.act_enc(acts)
        scores = torch.einsum('bd,bad->ba', se, ae) + self.act_bias(ae).squeeze(-1)
        scores = scores.masked_fill(~mask, -1e9)
        logp = F.log_softmax(scores, dim=-1)
        v = torch.sigmoid(self.value_head(se)).squeeze(-1)
        return logp, v


def load_weights_json(model: PolicyValueNet, pj: Path):
    p = json.loads(pj.read_text(encoding='utf-8'))
    sd = model.state_dict()
    pairs = {
        'state_enc.0.weight': p['stateEnc']['W1'], 'state_enc.0.bias': p['stateEnc']['b1'],
        'state_enc.2.weight': p['stateEnc']['W2'], 'state_enc.2.bias': p['stateEnc']['b2'],
        'act_enc.0.weight': p['actEnc']['W1'], 'act_enc.0.bias': p['actEnc']['b1'],
        'act_enc.2.weight': p['actEnc']['W2'], 'act_enc.2.bias': p['actEnc']['b2'],
        'act_bias.weight': p['actBias']['W'], 'act_bias.bias': p['actBias']['b'],
        'value_head.0.weight': p['valueHead']['W1'], 'value_head.0.bias': p['valueHead']['b1'],
        'value_head.3.weight': p['valueHead']['W2'], 'value_head.3.bias': p['valueHead']['b2'],
    }
    for k, arr in pairs.items():
        sd[k] = torch.tensor(np.asarray(arr), dtype=sd[k].dtype)
    model.load_state_dict(sd)


def iter_npz_samples(max_samples: int, max_files: int = 12, per_file: int = 600, seed: int = 20261222):
    m = json.loads(SCALE_MANIFEST.read_text(encoding='utf-8'))
    files = [x for x in m['files'] if x.get('ok') and x.get('n', 0) > 0]
    total = sum(x['n'] for x in files)
    rng = np.random.default_rng(seed)
    files = [files[i] for i in rng.permutation(len(files))[:max_files]]
    samples = []
    for f in files:
        if len(samples) >= max_samples:
            break
        zp = ROOT / 'training' / 'v75' / 'scaling' / 'data-scale' / f['out']
        zl = np.load(zp)
        # npz 解压后数组非连续，逐行索引会重复拷贝；每文件一次性物化为连续数组。
        z = {k: np.ascontiguousarray(zl[k]) for k in zl.files}
        n = int(z['value'].shape[0])
        k = min(per_file, n, max_samples - len(samples))
        pick = rng.choice(n, size=k, replace=False)
        for i in pick:
            hero = z['hero'][i].astype(np.float32)
            sb = z['sb'][i].astype(np.float32); fb = z['fb'][i].astype(np.float32)
            n_act = int(z['actLen'][i])
            acts = [action_features_from_npz(z['actions'][i, j].astype(np.float32), hero) for j in range(n_act)]
            samples.append({
                'state': np.asarray(side_features_from_npz(hero, sb, fb), np.float32),
                'acts': np.asarray(acts, np.float32),
                'chosen': int(z['actIdx'][i]), 'y': float(z['value'][i]),
                'gid': str(z['gidh'][i]),
            })
    return samples, total


def evaluate(model, samples, idxs, device, batch=512, bootstrap=1000, seed=7):
    model.eval(); top1, agree, ce, vll = [], [], [], []
    with torch.no_grad():
        for k in range(0, len(idxs), batch):
            bidx = idxs[k:k + batch]
            states = torch.tensor(np.stack([samples[i]['state'] for i in bidx]), device=device)
            y = torch.tensor([samples[i]['y'] for i in bidx], dtype=torch.float32, device=device)
            ma = max(len(samples[i]['acts']) for i in bidx)
            B = len(bidx)
            acts = torch.zeros(B, ma, ACT_DIM, device=device)
            mask = torch.zeros(B, ma, dtype=torch.bool, device=device)
            chosen = torch.zeros(B, dtype=torch.long, device=device)
            for b, i in enumerate(bidx):
                a = samples[i]['acts']; acts[b, :len(a)] = torch.tensor(a, device=device); mask[b, :len(a)] = True
                chosen[b] = samples[i]['chosen']
            logp, v = model(states, acts, mask)
            pred = logp.argmax(-1)
            top1.extend((pred == chosen).float().cpu().tolist())
            agree.extend((pred == chosen).float().cpu().tolist())
            ce.extend((-logp.gather(1, chosen.unsqueeze(1)).squeeze(1)).cpu().tolist())
            v = v.clamp(1e-4, 1 - 1e-4)
            vll.extend((-(y * torch.log(v) + (1 - y) * torch.log(1 - v))).cpu().tolist())
    top1, agree, ce, vll = map(np.array, (top1, agree, ce, vll))
    rng = np.random.default_rng(seed)
    def ci(arr):
        if len(arr) == 0: return [None, None]
        boots = [rng.choice(arr, size=len(arr), replace=True).mean() for _ in range(bootstrap)]
        return [float(np.percentile(boots, 2.5)), float(np.percentile(boots, 97.5))]
    return {'n': len(idxs), 'policyTop1': float(top1.mean()), 'policyTop1CI95': ci(top1),
            'policyCE': float(ce.mean()), 'valueLogloss': float(vll.mean()),
            'valueLoglossCI95': ci(vll), 'top1Agreement': float(agree.mean())}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--max-samples', type=int, default=5000)
    ap.add_argument('--max-files', type=int, default=12)
    ap.add_argument('--per-file', type=int, default=600)
    ap.add_argument('--holdout', type=float, default=0.2)
    ap.add_argument('--device', choices=['cpu', 'cuda'], default='cpu')
    ap.add_argument('--sweep', action='store_true', help='预留策略权重 λ 短训练 sweep（GPU 空闲时手动启用）')
    args = ap.parse_args()

    device = torch.device(args.device if torch.cuda.is_available() else 'cpu')
    print(f'[v77-validate] device={device} threads=2', flush=True)

    samples, total = iter_npz_samples(args.max_samples, args.max_files, args.per_file)
    print(f'[v77-validate] sampled={len(samples)} scaleTotal={total}', flush=True)
    if len(samples) < 100:
        raise SystemExit('留出切片样本不足')

    rng = np.random.default_rng(20261222)
    idx = rng.permutation(len(samples)); n_hold = int(len(samples) * args.holdout)
    holdout_idx, train_idx = idx[:n_hold].tolist(), idx[n_hold:].tolist()

    rounds_dir = ROOT / 'training' / 'v75' / 'reanalysis-gpu'
    results = []
    for r in (1, 2, 3):
        pj = rounds_dir / f'v76-value-fix-weights-round{r}.json'
        if not pj.exists():
            print(f'[v77-validate] 缺权重 {pj}，跳过', flush=True); continue
        model = PolicyValueNet().to(device)
        load_weights_json(model, pj)
        m = evaluate(model, samples, holdout_idx, device)
        base = V76_BASELINE[r - 1]; v75 = V75_BASELINE[r - 1]
        results.append({
            'round': r, 'metrics': m,
            'v76Baseline': base, 'v75Baseline': v75,
            'deltaValueLoglossVsV76': round(m['valueLogloss'] - base['valueLogloss'], 4),
            'deltaTop1VsV75': round(m['policyTop1'] - v75['policyTop1'], 4),
        })
        print(f'[v77-validate] R{r} vLL={m["valueLogloss"]:.4f} top1={m["policyTop1"]:.4f} CE={m["policyCE"]:.4f}', flush=True)

    summary = {
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'dataset': {'scaleTotal': total, 'sampled': len(samples), 'holdout': len(holdout_idx),
                    'train': len(train_idx), 'source': str(SCALE_MANIFEST.relative_to(ROOT)),
                    'note': 'npz 紧凑张量重建 v76 小模型特征；动作类型映射存在损失，Top-1 绝对值需结合该限制解读'},
        'rounds': results,
        'baseline': {'v76': V76_BASELINE, 'v75': V75_BASELINE},
        'sweep': {'enabled': args.sweep,
                   'plan': 'GPU 空闲时在 train_idx 上短训练：policy/value 损失权重 λ∈{1.0,1.5,2.0}，策略标签平滑 0.05，'
                           '固定价值目标终局 y；比较 Top-1 是否向 v75 基线回升且 vLL 不回到 0.63+。本脚本未自动执行该训练。'},
    }
    (OUT_DIR / 'v77-reanalysis-summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'[v77-validate] DONE -> {OUT_DIR / "v77-reanalysis-summary.json"}', flush=True)


if __name__ == '__main__':
    main()
