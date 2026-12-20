"""v7.5 训练成效实验：GPU 常驻预取 + 大 batch + bf16；支持任意数据目录与 epoch 数。
用法: python training/v75/gpu-perf/train_big.py --data-dir training/v75/gpu-perf/data-big --epochs 12 --tag big12
输出: training/v75/gpu-perf/result-<tag>.json / weights-<tag>.pt
"""
from __future__ import annotations
import argparse, json, sys, time
from pathlib import Path
import numpy as np
import torch
import torch.nn.functional as F
ROOT = Path(__file__).resolve().parents[3]; sys.path.insert(0, str(ROOT))
from training.v75.net import data as D, model as M, vocab as V
NET = ROOT / 'training/v75/net'; GP = Path(__file__).resolve().parent; dev = torch.device('cuda')

def coll(rows, vocab, decks):
    ds = D.V75Dataset(rows, vocab, decks); b = D.collate([ds[i] for i in range(len(rows))])
    return {k: (v.to(dev) if torch.is_tensor(v) else v) for k, v in b.items()}

def type_metrics(logits, b):
    B, A = logits.shape; types = b['actions'][..., 0].long(); valid = b['actMask'] > 0
    n_types = max(16, int(types.max()) + 1); tl = []
    for t in range(n_types):
        m = valid & (types == t); has = m.any(1); z = torch.full((B,), -1e9, device=logits.device)
        if has.any(): z[has] = torch.logsumexp(logits.masked_fill(~m, -1e9), dim=-1)[has]
        tl.append(z)
    tl = torch.stack(tl, -1); ct = types.gather(1, b['actIdx'].unsqueeze(1)).squeeze(1)
    return float(F.cross_entropy(tl, ct)), float((tl.argmax(-1) == ct).float().mean())

def eval_all(m, b):
    with torch.no_grad(), torch.amp.autocast('cuda', dtype=torch.bfloat16):
        o = m(b); logits = o['policyLogits'].float()
        nll = -F.log_softmax(logits, -1).gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
        pred = logits.masked_fill(b['actMask'] == 0, -1e9).argmax(-1); top1 = (pred == b['actIdx']).float().mean()
        p = o['value'].float().clamp(1e-6, 1 - 1e-6); vll = -(b['value'] * torch.log(p) + (1 - b['value']) * torch.log(1 - p)).mean()
        tce, ttop = type_metrics(logits, b)
    return {'ce': float(nll), 'top1': float(top1), 'valueLogloss': float(vll), 'typeCE': tce, 'typeTop1': ttop}

def train_model(data_dir, epochs, tag, lr=2e-4, batch=1024, seed=20261220, value_w=0.5, label_smooth=0.0, patience=0):
    data_dir = Path(data_dir)
    if not data_dir.is_absolute(): data_dir = ROOT / data_dir
    man = json.loads((data_dir / 'manifest.json').read_text(encoding='utf-8'))
    examples = [json.loads(x) for x in (data_dir / 'examples.jsonl').read_text(encoding='utf-8').splitlines() if x.strip()]
    observed = sorted({c for e in examples for c in e['bag']}); vocab = M.load_vocab(); decks = man['decks']  # 复用现网词表，不改写 training/v75/net
    tr, va = D.split_by_game(examples, 0.2)
    t0 = time.time(); trb = coll(tr, vocab, decks); vab = coll(va, vocab, decks); pre = time.time() - t0
    n = len(tr); model = M.V75Net(vocab, n_decks=len(decks)).to(dev); npar = sum(p.numel() for p in model.parameters())
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4); sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    aux = {'value': value_w, 'deck': 0.2, 'bag': 0.1}; g = torch.Generator(device=dev); g.manual_seed(seed); curve = []; best = None; bad = 0
    for ep in range(1, epochs + 1):
        model.train(); perm = torch.randperm(n, device=dev, generator=g); te = time.time(); ls = []
        for s in range(0, n - batch + 1, batch):
            bi = perm[s:s + batch]; b = {k: (v[bi] if torch.is_tensor(v) and v.shape[0] == n else v) for k, v in trb.items()}
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast('cuda', dtype=torch.bfloat16):
                o = model(b)
                y = b['value'] * (1 - 2 * label_smooth) + label_smooth
                nll = -F.log_softmax(o['policyLogits'], -1).gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
                loss = nll + aux['value'] * F.binary_cross_entropy_with_logits(o['valueLogits'].float(), y) + aux['deck'] * F.cross_entropy(o['deckLogits'].float(), b['foeDeck']) + aux['bag'] * F.binary_cross_entropy_with_logits(o['bagLogits'].float(), b['bag'])
            loss.backward(); torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step(); ls.append(float(loss.detach()))
        torch.cuda.synchronize(); sec = time.time() - te; sched.step(); model.eval(); vm = eval_all(model, vab)
        rec = {'epoch': ep, 'sec': round(sec, 2), 'samplesPerSec': round(n / sec, 0), 'trainLoss': round(float(np.mean(ls)), 4), **{k: round(v, 5) for k, v in vm.items()}}
        curve.append(rec); print(f"[{tag}] ep {ep}/{epochs} {sec:.1f}s {rec['samplesPerSec']:.0f} smp/s loss={rec['trainLoss']:.4f} CE={vm['ce']:.4f} top1={vm['top1']:.4f} typeCE={vm['typeCE']:.4f} typeTop1={vm['typeTop1']:.4f} vLL={vm['valueLogloss']:.4f}", flush=True)
        if best is None or vm['ce'] < best['ce']: best = dict(vm); best['epoch'] = ep; bad = 0
        else:
            bad += 1
            if patience and bad >= patience: print(f'[{tag}] early stop at ep {ep}', flush=True); break
    res = {'tag': tag, 'dataDir': str(data_dir), 'nTrain': n, 'nVal': len(va), 'trainGames': len({e['gid'] for e in tr}), 'valGames': len({e['gid'] for e in va}),
           'params': npar, 'epochs': epochs, 'batch': batch, 'lr': lr, 'valueW': value_w, 'labelSmooth': label_smooth, 'preloadSec': round(pre, 2),
           'curve': curve, 'final': curve[-1], 'bestByCE': best}
    (GP / f'result-{tag}.json').write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
    torch.save({'stateDict': model.state_dict(), 'vocab': vocab, 'decks': decks, 'meta': {'tag': tag, 'final': curve[-1]}}, GP / f'weights-{tag}.pt')
    # 同口径基线：旧 20 维 MLP（相同数据/划分/epoch）
    base = M.BaselineMLP().to(dev); bo = torch.optim.AdamW(base.parameters(), lr=2e-4, weight_decay=1e-4); gb = torch.Generator(device=dev); gb.manual_seed(seed)
    for ep in range(epochs):
        base.train(); perm = torch.randperm(n, device=dev, generator=gb)
        for s in range(0, n - 128 + 1, 128):
            bi = perm[s:s + 128]; b = {k: (v[bi] if torch.is_tensor(v) and v.shape[0] == n else v) for k, v in trb.items()}
            bo.zero_grad(); o = base(b)
            ct = b['actions'].gather(1, b['actIdx'].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
            loss = F.cross_entropy(o['policyLogits'], ct) + 0.5 * F.binary_cross_entropy_with_logits(o['valueLogits'], b['value']); loss.backward(); bo.step()
    base.eval()
    with torch.no_grad():
        o = base(vab); ct = vab['actions'].gather(1, vab['actIdx'].view(-1, 1, 1).expand(-1, 1, 3)).squeeze(1)[:, 0]
        p = o['value'].clamp(1e-6, 1 - 1e-6); bres = {'typeCE': float(F.cross_entropy(o['policyLogits'], ct)), 'typeTop1': float((o['policyLogits'].argmax(-1) == ct).float().mean()), 'valueLogloss': float((-(vab['value'] * torch.log(p) + (1 - vab['value']) * torch.log(1 - p))).mean())}
    res['baseline20_sameSplit'] = bres
    (GP / f'result-{tag}.json').write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f"[{tag}] FINAL CE={curve[-1]['ce']:.4f} top1={curve[-1]['top1']:.4f} typeCE={curve[-1]['typeCE']:.4f} typeTop1={curve[-1]['typeTop1']:.4f} vLL={curve[-1]['valueLogloss']:.4f} | BASELINE typeCE={bres['typeCE']:.4f} typeTop1={bres['typeTop1']:.4f} vLL={bres['valueLogloss']:.4f} | bestCE ep={best['epoch']}", flush=True)
    return res

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--data-dir', default='training/v75/gpu-perf/data-big'); ap.add_argument('--epochs', type=int, default=12); ap.add_argument('--tag', default='big12')
    ap.add_argument('--lr', type=float, default=2e-4); ap.add_argument('--batch', type=int, default=1024); ap.add_argument('--value-w', type=float, default=0.5); ap.add_argument('--label-smooth', type=float, default=0.0); ap.add_argument('--patience', type=int, default=0)
    a = ap.parse_args(); train_model(a.data_dir, a.epochs, a.tag, a.lr, a.batch, value_w=a.value_w, label_smooth=a.label_smooth, patience=a.patience)