"""v7.4 CUDA training/inference benchmark (torch cu128).
Measures forward+backward throughput on CPU vs CUDA and GPU utilization via nvidia-smi.
Truthful: reports only measured numbers for the synthetic MLP workload; not game-strength claims.
"""
import argparse, json, subprocess, threading, time
import torch
import torch.nn as nn


class Net(nn.Module):
    def __init__(self, din=20, dout=16, hidden=256):
        super().__init__()
        self.body = nn.Sequential(nn.Linear(din, hidden), nn.ReLU(), nn.Linear(hidden, hidden), nn.ReLU())
        self.pi = nn.Linear(hidden, dout)
        self.v = nn.Linear(hidden, 1)

    def forward(self, x):
        h = self.body(x)
        return self.pi(h), self.v(h)


def bench_train(device, batch, iters, warmup, use_amp, hidden=256):
    torch.manual_seed(0)
    dev = torch.device(device)
    net = Net(hidden=hidden).to(dev)
    opt = torch.optim.Adam(net.parameters(), lr=3e-4)
    x = torch.randn(batch, 20, device=dev)
    y = torch.randn(batch, 16, device=dev)
    yv = torch.randn(batch, 1, device=dev)
    scaler = torch.amp.GradScaler('cuda', enabled=use_amp)
    def step():
        opt.zero_grad(set_to_none=True)
        with torch.amp.autocast('cuda', dtype=torch.float16, enabled=use_amp):
            p, v = net(x)
            loss = ((p - y) ** 2).mean() + 0.5 * ((v - yv) ** 2).mean()
        scaler.scale(loss).backward()
        scaler.step(opt)
        scaler.update()
    for _ in range(warmup):
        step()
    if dev.type == 'cuda':
        torch.cuda.synchronize()
    t = time.perf_counter()
    for _ in range(iters):
        step()
    if dev.type == 'cuda':
        torch.cuda.synchronize()
    dt = time.perf_counter() - t
    return {'device': str(dev), 'batch': batch, 'iters': iters, 'amp': use_amp,
            'seconds': round(dt, 4), 'samplesPerSec': round(batch * iters / dt, 1),
            'msPerStep': round(dt / iters * 1000, 3)}


def bench_infer(device, batch, iters, warmup):
    torch.manual_seed(0)
    dev = torch.device(device)
    net = Net().to(dev).eval()
    x = torch.randn(batch, 20, device=dev)
    with torch.inference_mode():
        for _ in range(warmup):
            net(x)
        if dev.type == 'cuda':
            torch.cuda.synchronize()
        t = time.perf_counter()
        for _ in range(iters):
            net(x)
        if dev.type == 'cuda':
            torch.cuda.synchronize()
        dt = time.perf_counter() - t
    return {'device': str(dev), 'batch': batch, 'iters': iters, 'seconds': round(dt, 4),
            'samplesPerSec': round(batch * iters / dt, 1), 'msPerStep': round(dt / iters * 1000, 3)}


def sample_gpu(stop, out):
    p = None
    try:
        p = subprocess.Popen(['nvidia-smi', '--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits', '-lms', '100'],
                             stdout=subprocess.PIPE, text=True)
        while not stop.is_set():
            line = p.stdout.readline()
            if not line:
                break
            try:
                u, m = [int(s.strip()) for s in line.split(',')[:2]]
                out.append((u, m))
            except Exception:
                pass
    except Exception:
        pass
    finally:
        if p is not None:
            try:
                p.terminate()
            except Exception:
                pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--batch', type=int, default=1024)
    ap.add_argument('--iters', type=int, default=300)
    ap.add_argument('--warmup', type=int, default=20)
    ap.add_argument('--out', default='training/v74/gpu/cuda-bench-result.json')
    ap.add_argument('--heavy', action='store_true')
    ap.add_argument('--heavy-iters', type=int, default=400)
    a = ap.parse_args()
    res = {'schema': 'kamidai-v74-cuda-bench/1', 'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
           'torch': torch.__version__, 'cudaCompiled': torch.version.cuda, 'cudaAvailable': torch.cuda.is_available()}
    if res['cudaAvailable']:
        res['device'] = torch.cuda.get_device_name(0)
        res['deviceCapability'] = '%d.%d' % torch.cuda.get_device_capability(0)
        res['totalMemoryMiB'] = round(torch.cuda.get_device_properties(0).total_memory / 1048576)
    res['inferCPU'] = bench_infer('cpu', 2048, 300, 20)
    if res['cudaAvailable']:
        res['inferCUDA'] = bench_infer('cuda', 2048, 300, 20)
        res['inferSpeedup'] = round(res['inferCUDA']['samplesPerSec'] / res['inferCPU']['samplesPerSec'], 2)
    # training (fp32 CPU vs fp32/AMP CUDA)
    res['trainCPU'] = bench_train('cpu', a.batch, max(20, a.iters // 5), 3, False)
    if res['cudaAvailable']:
        samples, stop = [], threading.Event()
        th = threading.Thread(target=sample_gpu, args=(stop, samples), daemon=True)
        th.start()
        res['trainCUDA_fp32'] = bench_train('cuda', a.batch, a.iters, a.warmup, False)
        res['trainCUDA_amp16'] = bench_train('cuda', a.batch, a.iters, a.warmup, True)
        torch.cuda.synchronize()
        stop.set(); th.join(timeout=2)
        if samples:
            us = [s[0] for s in samples]; ms = [s[1] for s in samples]
            res['gpuUtil'] = {'samples': len(samples), 'meanPct': round(sum(us) / len(us), 2), 'peakPct': max(us),
                              'memPeakMiB': max(ms)}
        res['trainSpeedup_fp32'] = round(res['trainCUDA_fp32']['samplesPerSec'] / res['trainCPU']['samplesPerSec'], 2)
        res['trainSpeedup_amp16'] = round(res['trainCUDA_amp16']['samplesPerSec'] / res['trainCPU']['samplesPerSec'], 2)
        res['peakMemoryMiB'] = round(torch.cuda.max_memory_allocated() / 1048576, 1)
        # sustained heavy workload (wide MLP, large batch) to measure achievable GPU occupancy
        if a.heavy:
            samples2, stop2 = [], threading.Event()
            th2 = threading.Thread(target=sample_gpu, args=(stop2, samples2), daemon=True)
            th2.start()
            t = time.perf_counter()
            hv = bench_train('cuda', 32768, a.heavy_iters, 20, True, hidden=1024)
            hv['seconds'] = round(time.perf_counter() - t, 3)
            torch.cuda.synchronize()
            stop2.set(); th2.join(timeout=2)
            if samples2:
                us = [s[0] for s in samples2]; ms = [s[1] for s in samples2]
                hv['gpuUtil'] = {'samples': len(samples2), 'meanPct': round(sum(us) / len(us), 2), 'peakPct': max(us),
                                 'memPeakMiB': max(ms)}
            res['heavyTrainCUDA_amp16'] = hv
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(res, f, indent=2)
    print(json.dumps(res))


if __name__ == '__main__':
    main()