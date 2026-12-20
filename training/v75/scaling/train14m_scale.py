"""14M 模型流式训练（紧凑分片 → GPU scatter，无 dense bag 预加载）。
用法: python training/v75/scaling/train14m_scale.py --epochs 2 --max-train 500000 --batch 512 --tag demo500k
输出: training/v75/scaling/result-<tag>.json / weights-<tag>.pt
"""
from __future__ import annotations
import argparse, json, sys, time
from pathlib import Path
import numpy as np, torch, torch.nn.functional as F
ROOT = Path(__file__).resolve().parents[3]; sys.path.insert(0, str(ROOT))
from training.v75.net import model as M
from training.v75.scaling.model14m import V75PlusNet, count_params
SC = Path(__file__).resolve().parent; DS = SC / 'data-scale'; dev = torch.device('cuda')
DECK_NAMES = sorted(set(json.loads((ROOT / 'training/v75/data/manifest.json').read_text(encoding='utf-8'))['decks']) |
                     {'mage-frost','priest-combo','paladin-control','warrior-control','core-2026-1','core-2026-2','core-2026-3','core-2026-4','core-reprints-1','core-reprints-2'})

def load_compact(max_files=0):
    files = sorted(DS.glob('*.npz'))
    if max_files: files = files[:max_files]
    keys = ['sb','fb','hand','played','hero','base20','actions','actLen','actIdx','value','foeDeck','bagIdx','bagLen','gidh']
    parts = {k: [] for k in keys}
    for f in files:
        z = np.load(f)
        for k in keys: parts[k].append(z[k])
    arr = {k: np.concatenate(parts[k], axis=0) for k in keys}
    return arr, len(files)

class Compact:
    def __init__(self, arr, idx, V):
        self.a = arr; self.idx = idx; self.V = V
    def batch(self, sel):
        i = self.idx[sel]; a = self.a; B = len(i); d = dev
        sb = torch.from_numpy(a['sb'][i].astype(np.float32)).to(d); fb = torch.from_numpy(a['fb'][i].astype(np.float32)).to(d)
        hand = torch.from_numpy(a['hand'][i].astype(np.float32)).to(d); played = torch.from_numpy(a['played'][i].astype(np.int64)).to(d)
        played = played[:, :8]; hand = hand[:, :10]; sb = sb[:, :7]; fb = fb[:, :7]
        selfBoardMask = (sb[..., 0] > 0).float(); foeBoardMask = (fb[..., 0] > 0).float(); handMask = (hand[..., 0] > 0).float(); playedMask = (played > 0).float()
        hero = torch.from_numpy(a['hero'][i].astype(np.float32)).to(d); base20 = torch.from_numpy(a['base20'][i].astype(np.float32)).to(d)
        actions = torch.from_numpy(a['actions'][i].astype(np.int64)).to(d); actLen = torch.from_numpy(a['actLen'][i].astype(np.int64)).to(d)
        actMask = (torch.arange(64, device=d).unsqueeze(0) < actLen.unsqueeze(1)).float()
        actIdx = torch.from_numpy(a['actIdx'][i].astype(np.int64)).to(d); value = torch.from_numpy(a['value'][i].astype(np.float32)).to(d)
        foeDeck = torch.from_numpy(a['foeDeck'][i].astype(np.int64)).to(d)
        bi = torch.from_numpy(a['bagIdx'][i].astype(np.int64)).to(d); bl = torch.from_numpy(a['bagLen'][i].astype(np.int64)).to(d)
        bag = torch.zeros(B, self.V, device=d, dtype=torch.float32); bag.scatter_(1, bi.clamp(0, self.V - 1), 1.0)
        # mask out padding beyond bagLen to avoid pad token id 0 adding feature 0 (id 0=PAD is in id list? bagIdx uses cid -> >0; pad zeros set feature 0 harmless)
        return {'selfBoard': sb, 'foeBoard': fb, 'hand': hand, 'played': played, 'selfBoardMask': selfBoardMask, 'foeBoardMask': foeBoardMask,
                'handMask': handMask, 'playedMask': playedMask, 'hero': hero, 'base20': base20, 'actions': actions, 'actMask': actMask,
                'actIdx': actIdx, 'value': value, 'foeDeck': foeDeck, 'bag': bag}

def type_metrics(logits, b):
    types = b['actions'][..., 0]; valid = b['actMask'] > 0; B = logits.shape[0]; tl = []
    for t in range(16):
        m = valid & (types == t); has = m.any(1); z = torch.full((B,), -1e9, device=logits.device)
        if has.any(): z[has] = torch.logsumexp(logits.masked_fill(~m, -1e9), dim=-1)[has]
        tl.append(z)
    tl = torch.stack(tl, -1); ct = types.gather(1, b['actIdx'].unsqueeze(1)).squeeze(1)
    return float(F.cross_entropy(tl, ct)), float((tl.argmax(-1) == ct).float().mean())

@torch.no_grad()
def evaluate(model, data, idx, V, max_n, batch=512):
    model.eval(); ce=top=typ=ttop=vll=0.0; n=0; ntype=0
    for s in range(0, min(len(idx), max_n), batch):
        sel = idx[s:s+batch]; b = data.batch(sel); B = len(sel)
        with torch.amp.autocast('cuda', dtype=torch.bfloat16):
            o = model(b); logits = o['policyLogits'].float()
            nll = -F.log_softmax(logits, -1).gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
            pred = logits.masked_fill(b['actMask'] == 0, -1e9).argmax(-1); t1 = (pred == b['actIdx']).float().mean()
            p = o['value'].float().clamp(1e-6, 1 - 1e-6); vl = -(b['value'] * torch.log(p) + (1 - b['value']) * torch.log(1 - p)).mean()
            tce, ttop_b = type_metrics(logits, b)
        ce += float(nll)*B; top += float(t1)*B; typ += tce*B; ttop += ttop_b*B; vll += float(vl)*B; n += B
    return {'n': n, 'CE': round(ce/n,4), 'top1': round(top/n,4), 'typeCE': round(typ/n,4), 'typeTop1': round(ttop/n,4), 'valueLogloss': round(vll/n,4)}

def train_baseline(train_idx, val_idx, arr, max_train, max_val, epochs, batch=512):
    V = 0; base = M.BaselineMLP().to(dev); opt = torch.optim.AdamW(base.parameters(), lr=2e-4, weight_decay=1e-4); n = min(len(train_idx), max_train); g = torch.Generator(device='cpu'); g.manual_seed(7)
    for ep in range(epochs):
        base.train(); perm = torch.randperm(n, generator=g)
        for s in range(0, n - batch + 1, batch):
            i = train_idx[perm[s:s+batch].numpy()]; x = torch.from_numpy(arr['base20'][i].astype(np.float32)).to(dev); v = torch.from_numpy(arr['value'][i].astype(np.float32)).to(dev)
            acts = torch.from_numpy(arr['actions'][i].astype(np.int64)).to(dev); ln = torch.from_numpy(arr['actLen'][i].astype(np.int64)).to(dev); ai = torch.from_numpy(arr['actIdx'][i].astype(np.int64)).to(dev)
            ct = acts.gather(1, ai.view(-1,1,1).expand(-1,1,3)).squeeze(1)[:,0]
            slot_mask = torch.zeros(len(i), 16, device=dev)
            for j in range(16): slot_mask[:, j] = ((acts[..., 0] == j) & (torch.arange(64, device=dev).unsqueeze(0) < ln.unsqueeze(1))).any(1).float()
            o = base({'base20': x, 'actions': acts, 'value': v}); logits = o['policyLogits'].masked_fill(slot_mask == 0, -1e9)
            loss = F.cross_entropy(logits, ct) + 0.5 * F.binary_cross_entropy_with_logits(o['valueLogits'], v); opt.zero_grad(); loss.backward(); opt.step()
    base.eval(); ce=top=vll=0.0; n = min(len(val_idx), max_val); nb = 0
    with torch.no_grad():
        for s in range(0, n, 1024):
            i = val_idx[s:s+1024]; x = torch.from_numpy(arr['base20'][i].astype(np.float32)).to(dev); v = torch.from_numpy(arr['value'][i].astype(np.float32)).to(dev)
            acts = torch.from_numpy(arr['actions'][i].astype(np.int64)).to(dev); ai = torch.from_numpy(arr['actIdx'][i].astype(np.int64)).to(dev); ln = torch.from_numpy(arr['actLen'][i].astype(np.int64)).to(dev); ct = acts.gather(1, ai.view(-1,1,1).expand(-1,1,3)).squeeze(1)[:,0]
            slot_mask = torch.zeros(len(i), 16, device=dev)
            for j in range(16): slot_mask[:, j] = ((acts[..., 0] == j) & (torch.arange(64, device=dev).unsqueeze(0) < ln.unsqueeze(1))).any(1).float()
            o = base({'base20': x, 'actions': acts, 'value': v}); logits = o['policyLogits'].masked_fill(slot_mask == 0, -1e9)
            ce += float(F.cross_entropy(logits, ct)) * len(i); top += float((logits.argmax(-1) == ct).float().mean()) * len(i)
            p = o['value'].clamp(1e-6, 1-1e-6); vll += float((-(v*torch.log(p)+(1-v)*torch.log(1-p))).mean()) * len(i); nb += len(i)
    return {'n': nb, 'typeCE': round(ce/nb,4), 'typeTop1': round(top/nb,4), 'valueLogloss': round(vll/nb,4)}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--epochs', type=int, default=2); ap.add_argument('--max-train', type=int, default=500000); ap.add_argument('--max-val', type=int, default=20000)
    ap.add_argument('--batch', type=int, default=512); ap.add_argument('--lr', type=float, default=2e-4); ap.add_argument('--tag', default='scale'); ap.add_argument('--baseline', type=int, default=1); ap.add_argument('--files', type=int, default=0); a = ap.parse_args()
    t0 = time.time(); arr, nf = load_compact(a.files); N = len(arr['value']); vocab = M.load_vocab(); V = vocab['V']
    val_mask = (arr['gidh'] % 5) == 0; tr_idx = np.where(~val_mask)[0]; va_idx = np.where(val_mask)[0]
    rng = np.random.default_rng(20261220)
    if len(tr_idx) > a.max_train: tr_idx = rng.choice(tr_idx, size=a.max_train, replace=False)
    if len(va_idx) > a.max_val: va_idx = rng.choice(va_idx, size=a.max_val, replace=False)
    tr = Compact(arr, tr_idx, V); va = Compact(arr, va_idx, V)
    model = V75PlusNet(vocab, len(DECK_NAMES)).to(dev); npar = count_params(model)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=1e-4); sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=a.epochs)
    print(f'[14m] files={nf} totalExamples={N} trainPool={len(tr_idx)} valPool={len(va_idx)} params={npar:,} loadSec={time.time()-t0:.1f}', flush=True)
    aux = {'value': 0.5, 'deck': 0.2, 'bag': 0.1}; g = torch.Generator(device='cpu'); g.manual_seed(20261220); curve = []
    for ep in range(1, a.epochs + 1):
        model.train(); perm = torch.randperm(len(tr_idx), generator=g); te = time.time(); steps = 0; lsum = 0.0
        for s in range(0, len(tr_idx) - a.batch + 1, a.batch):
            sel = perm[s:s+a.batch].numpy(); b = tr.batch(sel)
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast('cuda', dtype=torch.bfloat16):
                o = model(b); nll = -F.log_softmax(o['policyLogits'], -1).gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
                loss = nll + aux['value']*F.binary_cross_entropy_with_logits(o['valueLogits'].float(), b['value']) + aux['deck']*F.cross_entropy(o['deckLogits'].float(), b['foeDeck']) + aux['bag']*F.binary_cross_entropy_with_logits(o['bagLogits'].float(), b['bag'])
            loss.backward(); torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step(); lsum += float(loss.detach()); steps += 1
            if steps % 100 == 0: print(f'[14m] ep{ep} step{steps}/{len(tr_idx)//a.batch} loss={lsum/steps:.4f} {steps*a.batch/(time.time()-te):.0f} smp/s', flush=True)
        torch.cuda.synchronize(); sec = time.time() - te; sched.step(); vm = evaluate(model, va, np.arange(len(va_idx)), V, a.max_val)
        rec = {'epoch': ep, 'sec': round(sec,1), 'samplesPerSec': round(steps*a.batch/sec,1), 'trainLoss': round(lsum/max(1,steps),4), 'val': vm}; curve.append(rec)
        print(f'[14m] ep{ep} {sec:.1f}s {rec["samplesPerSec"]:.0f} smp/s loss={rec["trainLoss"]:.4f} val={vm}', flush=True)
    res = {'tag': a.tag, 'params': npar, 'files': nf, 'totalExamples': N, 'trainSubset': len(tr_idx), 'valSubset': len(va_idx), 'epochs': a.epochs, 'batch': a.batch, 'curve': curve,
           'note': '数据为 HsSim hidden greedy 全决策公开观测（greedy 教师行为克隆，0 泄漏）；14M=V75PlusNet 13.74M 参数。'}
    if a.baseline:
        bm = train_baseline(tr_idx, va_idx, arr, min(len(tr_idx), 200000), a.max_val, a.epochs, a.batch); res['baseline20'] = bm
        print('[14m] BASELINE', bm, flush=True)
    (SC / f'result-{a.tag}.json').write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
    torch.save({'stateDict': model.state_dict(), 'decks': DECK_NAMES, 'meta': res}, SC / f'weights-{a.tag}.pt')

if __name__ == '__main__': main()