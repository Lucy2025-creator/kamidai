"""v7.5 GPU 高效训练：把全量数据一次性预取到 GPU（消除 DataLoader/逐 batch H2D），
用大 batch + bf16 autocast 做纯 GPU 训练；同时以 0.2s 间隔真实采样 nvidia-smi 利用率曲线。
对照：原 `training/v75/net/train.py` 的 DataLoader(4 workers) 在 Windows 上 351 samples/s、GPU 5.6%。
用法: .tmp/torch-cuda-venv/Scripts/python.exe training/v75/gpu-perf/fast_train.py --epochs 12 --batch 1024
"""
from __future__ import annotations
import argparse, json, subprocess, sys, threading, time
from pathlib import Path
import numpy as np
import torch
import torch.nn.functional as F
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from training.v75.net import data as D, model as M, vocab as V

DATA = ROOT / 'training/v75/data'
NET = ROOT / 'training/v75/net'
OUT = Path(__file__).resolve().parent

class GpuSampler(threading.Thread):
    def __init__(self, interval=0.2):
        super().__init__(daemon=True); self.interval = interval; self._stop_evt = threading.Event(); self.samples = []
    def run(self):
        while not self._stop_evt.is_set():
            try:
                o = subprocess.check_output(['nvidia-smi', '--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'], text=True, timeout=2)
                u, m = [float(x.strip()) for x in o.strip().splitlines()[0].split(',')]
                self.samples.append({'t': time.time(), 'util': u, 'memMb': m})
            except Exception:
                pass
            self._stop_evt.wait(self.interval)
    def stop(self):
        self._stop_evt.set(); self.join(timeout=3)

def to_dev(b, dev):
    return {k: (v.to(dev, non_blocking=True) if torch.is_tensor(v) else v) for k, v in b.items()}

def batch_loss(m, b, aux):
    out = m(b)
    logits = out['policyLogits']; idx = b['actIdx']
    nll = -F.log_softmax(logits, dim=-1).gather(1, idx.unsqueeze(1)).squeeze(1).mean()
    vl = F.binary_cross_entropy_with_logits(out['valueLogits'], b['value'])
    dl = F.cross_entropy(out['deckLogits'], b['foeDeck'])
    bl = F.binary_cross_entropy_with_logits(out['bagLogits'], b['bag'])
    return nll + aux['value'] * vl + aux['deck'] * dl + aux['bag'] * bl, nll.detach(), vl.detach(), dl.detach(), bl.detach()

def eval_metrics(m, b):
    with torch.no_grad(), torch.amp.autocast('cuda', dtype=torch.bfloat16):
        out = m(b)
        logp = F.log_softmax(out['policyLogits'].float(), dim=-1)
        nll = -logp.gather(1, b['actIdx'].unsqueeze(1)).squeeze(1)
        pred = out['policyLogits'].masked_fill(b['actMask'] == 0, -1e9).argmax(-1)
        p = out['value'].clamp(1e-6, 1 - 1e-6)
        vll = -(b['value'] * torch.log(p) + (1 - b['value']) * torch.log(1 - p))
        return {'policyCE': float(nll.mean()), 'top1': float((pred == b['actIdx']).float().mean()), 'valueLogloss': float(vll.mean())}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--epochs', type=int, default=12); ap.add_argument('--batch', type=int, default=1024); ap.add_argument('--lr', type=float, default=2e-4)
    args = ap.parse_args()
    assert torch.cuda.is_available(), 'CUDA required'
    dev = torch.device('cuda')
    man = json.loads((DATA / 'manifest.json').read_text(encoding='utf-8'))
    examples = [json.loads(x) for x in (DATA / 'examples.jsonl').read_text(encoding='utf-8').splitlines() if x.strip()]
    observed = sorted({c for e in examples for c in e['bag']})
    vocab = V.build_vocab(observed, NET); decks = man['decks']
    tr, va = D.split_by_game(examples, 1 - man['trainExamples'] / man['totalExamples'])
    t0 = time.time(); pre_sec = time.time()
    # 一次性 collate + H2D（异步+页锁内存）
    trb = to_dev(D.collate([D.V75Dataset(tr, vocab, decks)[i] for i in range(len(tr))]), dev)
    vab = to_dev(D.collate([D.V75Dataset(va, vocab, decks)[i] for i in range(len(va))]), dev)
    torch.cuda.synchronize(); pre_sec = time.time() - t0
    n_train = len(tr); n_val = len(va)
    model = M.V75Net(vocab, n_decks=len(decks)).to(dev)
    n_params = sum(p.numel() for p in model.parameters())
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    scaler = torch.amp.GradScaler('cuda')
    aux = {'value': 0.5, 'deck': 0.2, 'bag': 0.1}
    sampler = GpuSampler(); sampler.start()
    train_start = time.time(); curve = []; total_steps = 0
    g = torch.Generator(device=dev); g.manual_seed(20261220)
    for ep in range(1, args.epochs + 1):
        model.train(); perm = torch.randperm(n_train, device=dev, generator=g); te = time.time(); losses = []
        for s in range(0, n_train - args.batch + 1, args.batch):
            bi = perm[s:s + args.batch]
            b = {k: (v[bi] if torch.is_tensor(v) and v.shape[0] == n_train else v) for k, v in trb.items()}
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast('cuda', dtype=torch.bfloat16):
                loss, *_ = batch_loss(model, b, aux)
            scaler.scale(loss).backward(); scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); scaler.step(opt); scaler.update()
            losses.append(float(loss.detach())); total_steps += 1
        torch.cuda.synchronize(); sec = time.time() - te; sched.step()
        model.eval(); vm = eval_metrics(model, vab)
        rec = {'epoch': ep, 'epochSec': round(sec, 3), 'samplesPerSec': round(n_train / sec, 1), 'trainLoss': round(float(np.mean(losses)), 4), **{k: round(v, 5) for k, v in vm.items()}}
        curve.append(rec); print(f"[fast-gpu] ep {ep}/{args.epochs} {sec:.2f}s {rec['samplesPerSec']:.0f} smp/s loss={rec['trainLoss']:.4f} valCE={vm['policyCE']:.4f} top1={vm['top1']:.4f} vLL={vm['valueLogloss']:.4f}", flush=True)
    train_sec = time.time() - train_start; sampler.stop()
    utils = [x['util'] for x in sampler.samples]; mems = [x['memMb'] for x in sampler.samples]
    res = {'schema': 'v75-gpu-perf/1', 'device': torch.cuda.get_device_name(0), 'torch': torch.__version__, 'cuda': torch.version.cuda,
           'model': 'V75Net', 'parameters': n_params, 'epochs': args.epochs, 'batch': args.batch, 'trainExamples': n_train, 'valExamples': n_val,
           'pipeline': 'prefetch-all-to-GPU (one-shot pinned H2D) + bf16 autocast + zero CPU work per batch',
           'preloadSec': round(pre_sec, 2), 'trainSec': round(train_sec, 2), 'totalSteps': total_steps,
           'samplesPerSec': round(n_train * args.epochs / train_sec, 1),
           'gpu': {'samples': len(utils), 'utilMeanPct': round(float(np.mean(utils)), 2) if utils else None, 'utilP50Pct': round(float(np.percentile(utils, 50)), 1) if utils else None,
                   'utilP95Pct': round(float(np.percentile(utils, 95)), 1) if utils else None, 'utilPeakPct': max(utils) if utils else None,
                   'memMeanMb': round(float(np.mean(mems)), 1) if mems else None, 'memPeakMb': round(torch.cuda.max_memory_allocated() / 1e6, 1)},
           'baselineBefore': {'samplesPerSec': 351.3, 'epochSec': 55.75, 'gpuUtilMeanPct': 5.65, 'msPerBatch': 366.8, 'note': 'training/v75/net/metrics.json 原始 DataLoader 结果'},
           'curve': curve, 'utilCurve': [{'t': round(x['t'] - train_start, 2), 'util': x['util'], 'memMb': x['memMb']} for x in sampler.samples],
           'final': curve[-1]}
    (OUT / 'result.json').write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
    torch.save({'stateDict': model.state_dict(), 'vocab': vocab, 'decks': decks, 'meta': {k: res[k] for k in ('parameters', 'final', 'gpu', 'samplesPerSec')}}, OUT / 'weights-fast.pt')
    print('[fast-gpu] DONE', json.dumps({k: res[k] for k in ('samplesPerSec', 'trainSec', 'gpu', 'final')}, ensure_ascii=False))

if __name__ == '__main__':
    main()
