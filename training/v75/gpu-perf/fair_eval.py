"""同口径对照：v75（fast_train 权重）vs 旧 20 维 BaselineMLP。
- 精确动作粒度（v75 原生，最多 64 个具体合法动作）
- 动作类型粒度（把同一动作类型的 logits 做 logsumexp 聚合；baseline 原生只到类型槽）
- 价值 logloss（同标签、同划分、同 epoch 数）
"""
from __future__ import annotations
import json, sys, time
from pathlib import Path
import numpy as np
import torch
import torch.nn.functional as F
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from training.v75.net import data as D, model as M, vocab as V
DATA = ROOT / 'training/v75/data'; NET = ROOT / 'training/v75/net'; GP = Path(__file__).resolve().parent
dev = torch.device('cuda')
man = json.loads((DATA / 'manifest.json').read_text(encoding='utf-8'))
examples = [json.loads(x) for x in (DATA / 'examples.jsonl').read_text(encoding='utf-8').splitlines() if x.strip()]
observed = sorted({c for e in examples for c in e['bag']})
vocab = V.build_vocab(observed, NET); decks = man['decks']
tr, va = D.split_by_game(examples, 0.2)  # 与 build_data/train.py 的 manifest 划分完全一致（val 82 局/4722 例）
def coll(rows):
    ds = D.V75Dataset(rows, vocab, decks)
    b = D.collate([ds[i] for i in range(len(rows))])
    return {k: (v.to(dev) if torch.is_tensor(v) else v) for k, v in b.items()}
trb = coll(tr); vab = coll(va)

def type_metrics(logits, b):
    # logits [B,A], actions [B,A,3] (type in slot 0), mask [B,A]
    B, A = logits.shape; n_types = len(V.ACTION_TYPES) if hasattr(V, 'ACTION_TYPES') else int(b['actions'][..., 0].max()) + 1
    n_types = max(n_types, int(b['actions'][..., 0].max()) + 1)
    types = b['actions'][..., 0].long(); valid = b['actMask'] > 0
    tl = []
    for t in range(n_types):
        m = valid & (types == t)
        has = m.any(1)
        z = torch.full((B,), -1e9, device=logits.device)
        if has.any(): z[has] = torch.logsumexp(logits.masked_fill(~m, -1e9), dim=-1)[has]
        tl.append(z)
    tl = torch.stack(tl, -1)
    chosen_t = types.gather(1, b['actIdx'].unsqueeze(1)).squeeze(1)
    ce = F.cross_entropy(tl, chosen_t)
    pred = tl.argmax(-1); top1 = (pred == chosen_t).float().mean()
    return {'typeCE': float(ce), 'typeTop1': float(top1)}

def full_metrics(out, b):
    logp = F.log_softmax(out['policyLogits'].float(), -1)
    ce = -logp.gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
    pred = out['policyLogits'].masked_fill(b['actMask'] == 0, -1e9).argmax(-1)
    top1 = (pred == b['actIdx']).float().mean()
    p = out['value'].float().clamp(1e-6, 1 - 1e-6)
    vll = -(b['value'] * torch.log(p) + (1 - b['value']) * torch.log(1 - p)).mean()
    m = type_metrics(out['policyLogits'].float(), b)
    return {'CE': float(ce), 'top1': float(top1), 'valueLogloss': float(vll), **m}

# ---- v75: 从 fast_train 权重评估 + 可选微调 value-only ----
ck = torch.load(GP / 'weights-fast.pt', map_location=dev, weights_only=False)
model = M.V75Net(vocab, n_decks=len(decks)).to(dev); model.load_state_dict(ck['stateDict']); model.eval()
with torch.no_grad():
    out = model(vab)
    res = {'v75_fast12': full_metrics(out, vab)}

# val 上按 epoch 的诊断：用 vab 反推最佳 value epoch 不可得，改为对 value head 做正则化再微调对比
# 1) 冻结 backbone，只训练 value_head + dropout 正则（避免过拟合小 val 集）
import copy
for cfg in [{'name': 'v75_value_ft_wd', 'epochs': 8, 'lr': 1e-3, 'wd': 0.05}, {'name': 'v75_value_ft_smooth', 'epochs': 8, 'lr': 1e-3, 'wd': 0.01, 'ls': 0.05}]:
    m2 = copy.deepcopy(model); m2.eval()
    for p in m2.parameters(): p.requires_grad_(False)
    for p in m2.value_head.parameters(): p.requires_grad_(True)
    opt = torch.optim.AdamW(m2.value_head.parameters(), lr=cfg['lr'], weight_decay=cfg['wd'])
    n = len(tr); bs = 512; g = torch.Generator(device=dev); g.manual_seed(7)
    opt = torch.optim.AdamW(m2.value_head.parameters(), lr=cfg['lr'], weight_decay=cfg['wd'])
    with torch.no_grad():
        hall = model(trb)['state']
    y = trb['value']
    for ep in range(cfg['epochs']):
        perm = torch.randperm(n, device=dev, generator=g)
        for s in range(0, n - bs + 1, bs):
            bi = perm[s:s + bs]; opt.zero_grad()
            logits = m2.value_head(hall[bi]).squeeze(-1)
            yt = y[bi]
            if cfg.get('ls'): yt = yt * (1 - 2 * cfg['ls']) + cfg['ls']
            loss = F.binary_cross_entropy_with_logits(logits, yt)
            loss.backward(); opt.step()
    with torch.no_grad():
        o2 = dict(out); o2['valueLogits'] = m2.value_head(model(vab)['state']).squeeze(-1); o2['value'] = torch.sigmoid(o2['valueLogits'])
        res[cfg['name']] = full_metrics(o2, vab)

# ---- baseline 20 维 MLP：同数据同划分，GPU 常驻快速训练（12 epochs） ----
base = M.BaselineMLP().to(dev); opt = torch.optim.AdamW(base.parameters(), lr=2e-4, weight_decay=1e-4)
n = len(tr); g = torch.Generator(device=dev); g.manual_seed(20261220)
for ep in range(1, 13):
    base.train(); perm = torch.randperm(n, device=dev, generator=g)
    for s in range(0, n - 128 + 1, 128):
        bi = perm[s:s + 128]; b = {k: (v[bi] if torch.is_tensor(v) and v.shape[0] == n else v) for k, v in trb.items()}
        opt.zero_grad(); o = base(b)
        ct = b['actions'].gather(1, b['actIdx'].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
        loss = F.cross_entropy(o['policyLogits'], ct) + 0.5 * F.binary_cross_entropy_with_logits(o['valueLogits'], b['value'])
        loss.backward(); opt.step()
base.eval()
with torch.no_grad():
    bo = base(vab)
    ct = vab['actions'].gather(1, vab['actIdx'].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
    bce = F.cross_entropy(bo['policyLogits'], ct); btop = (bo['policyLogits'].argmax(-1) == ct).float().mean()
    p = bo['value'].clamp(1e-6, 1 - 1e-6); bvll = -(vab['value'] * torch.log(p) + (1 - vab['value']) * torch.log(1 - p)).mean()
    res['baseline20'] = {'typeCE': float(bce), 'typeTop1': float(btop), 'valueLogloss': float(bvll)}
res['note'] = 'v75 精确动作粒度需在最多 64 个具体合法动作中区分；baseline20 只在 16 个动作类型槽中区分。公平同口径=typeCE/typeTop1。'
res['nTrain'] = n; res['nVal'] = len(va)
(GP / 'fair-eval.json').write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
print(json.dumps(res, ensure_ascii=False, indent=1))