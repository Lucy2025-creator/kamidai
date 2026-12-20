"""14M 模型参数量 / 显存 / 前向与训练吞吐实测（RTX 5080 16GB）。"""
from __future__ import annotations
import json, subprocess, sys, threading, time
from pathlib import Path
import numpy as np, torch, torch.nn.functional as F
ROOT = Path(__file__).resolve().parents[3]; sys.path.insert(0, str(ROOT))
from training.v75.net import data as D, model as M
from training.v75.scaling.model14m import V75PlusNet, count_params
dev = torch.device('cuda'); NET = ROOT / 'training/v75/net'; OUT = Path(__file__).resolve().parent

class GpuSampler(threading.Thread):
    def __init__(self, interval=0.2): super().__init__(daemon=True); self.interval = interval; self._stop_evt = threading.Event(); self.samples = []
    def run(self):
        while not self._stop_evt.is_set():
            try:
                o = subprocess.check_output(['nvidia-smi', '--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'], text=True, timeout=2)
                u, m = [float(x.strip()) for x in o.strip().splitlines()[0].split(',')]; self.samples.append((u, m))
            except Exception: pass
            self._stop_evt.wait(self.interval)
    def stop(self): self._stop_evt.set(); self.join(timeout=3)

def main():
    vocab = M.load_vocab(); ex = [json.loads(x) for x in (ROOT / 'training/v75/gpu-perf/data-big/examples.jsonl').read_text(encoding='utf-8').splitlines()[:1100] if x.strip()]
    decks = sorted({e['foeDeck'] for e in ex}); ds = D.V75Dataset(ex, vocab, decks)
    model = V75PlusNet(vocab, len(decks)).to(dev)
    npar = count_params(model); groups = {}
    for n, p in model.named_parameters(): groups[n.split('.')[0]] = groups.get(n.split('.')[0], 0) + p.numel()
    res = {'model': 'V75PlusNet', 'params': npar, 'byGroup': groups, 'device': torch.cuda.get_device_name(0), 'cuda': torch.version.cuda, 'torch': torch.__version__}
    opt = torch.optim.AdamW(model.parameters(), lr=2e-4); aux = {'value': 0.5, 'deck': 0.2, 'bag': 0.1}
    for bs in [128, 256, 512]:
        b = D.collate([ds[i] for i in range(bs)]); b = {k: (v.to(dev) if torch.is_tensor(v) else v) for k, v in b.items()}
        model.train(); torch.cuda.reset_peak_memory_stats(); torch.cuda.synchronize()
        for _ in range(2):
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast('cuda', dtype=torch.bfloat16):
                o = model(b); nll = -F.log_softmax(o['policyLogits'], -1).gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
                loss = nll + aux['value'] * F.binary_cross_entropy_with_logits(o['valueLogits'].float(), b['value']) + aux['deck'] * F.cross_entropy(o['deckLogits'].float(), b['foeDeck']) + aux['bag'] * F.binary_cross_entropy_with_logits(o['bagLogits'].float(), b['bag'])
            loss.backward(); opt.step()
        torch.cuda.synchronize(); peak = torch.cuda.max_memory_allocated() / 1e6
        sm = GpuSampler(); sm.start(); t = time.time(); steps = 8 if bs >= 256 else 12
        for _ in range(steps):
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast('cuda', dtype=torch.bfloat16):
                o = model(b); nll = -F.log_softmax(o['policyLogits'], -1).gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
                loss = nll + aux['value'] * F.binary_cross_entropy_with_logits(o['valueLogits'].float(), b['value']) + aux['deck'] * F.cross_entropy(o['deckLogits'].float(), b['foeDeck']) + aux['bag'] * F.binary_cross_entropy_with_logits(o['bagLogits'].float(), b['bag'])
            loss.backward(); opt.step()
        torch.cuda.synchronize(); sec = time.time() - t; sm.stop()
        utils = [u for u, _ in sm.samples]
        # forward only
        model.eval(); torch.cuda.synchronize(); t = time.time()
        with torch.no_grad(), torch.amp.autocast('cuda', dtype=torch.bfloat16):
            for _ in range(steps): model(b)
        torch.cuda.synchronize(); fsec = time.time() - t
        res[f'batch{bs}'] = {'trainStepSec': round(sec / steps, 4), 'trainSamplesPerSec': round(bs * steps / sec, 1), 'fwdSamplesPerSec': round(bs * steps / fsec, 1), 'peakMemAllocatedMb': round(peak, 1), 'gpuUtilMeanPct': round(float(np.mean(utils)), 1) if utils else None, 'gpuUtilPeakPct': max(utils) if utils else None, 'steps': steps}
        print(f'[bench14m] bs={bs} step={sec/steps:.3f}s train={bs*steps/sec:.0f} smp/s fwd={bs*steps/fsec:.0f} smp/s peak={peak:.0f}MB utilMean={res[f"batch{bs}"]["gpuUtilMeanPct"]}% peakUtil={res[f"batch{bs}"]["gpuUtilPeakPct"]}%', flush=True)
    res['note'] = '14M 模型；bf16 autocast；RTX 5080 Laptop 16GB；含策略/价值/卡组后验/卡牌概率全损失。'
    (OUT / 'bench14m.json').write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
    print('[bench14m] params=', npar, 'groups=', {k: round(v / 1e6, 3) for k, v in groups.items()})

if __name__ == '__main__': main()