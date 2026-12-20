"""14M V75PlusNet 全量 6.03M 流式训练（逐分片加载，低 RAM；多 epoch + 早停 + GPU 采样 + 断点续训）。
用法: python training/v75/scaling/train14m_full.py --epochs 8 --batch 512 --lr 2e-4 --tag 14m-full
输出: training/v75/scaling/result-<tag>.json / weights-<tag>.pt / weights-<tag>-best.pt / train-<tag>.log
"""
from __future__ import annotations
import argparse, json, sys, time, threading, subprocess, gc
from pathlib import Path
import numpy as np, torch, torch.nn.functional as F
ROOT = Path(__file__).resolve().parents[3]; sys.path.insert(0, str(ROOT))
from training.v75.net import model as M
from training.v75.scaling.model14m import V75PlusNet, count_params
from training.v75.scaling.train14m_scale import Compact, DECK_NAMES, type_metrics, DS, SC

dev = torch.device('cuda')
KEYS = ['sb','fb','hand','played','hero','base20','actions','actLen','actIdx','value','foeDeck','bagIdx','bagLen','gidh']

def load_shard(f):
    z = np.load(f)
    return {k: z[k] for k in KEYS}

def shard_val_rows(arr):
    return np.where((arr['gidh'] % 5) == 0)[0]

@torch.no_grad()
def evaluate_shard(model, arr, idx, V, batch=512):
    model.eval(); ce=top=typ=ttop=vll=0.0; n=0
    data = Compact(arr, idx, V)
    for s in range(0, len(idx), batch):
        sel = np.arange(s, min(s + batch, len(idx))); b = data.batch(sel); B = len(sel)
        with torch.amp.autocast('cuda', dtype=torch.bfloat16):
            o = model(b); logits = o['policyLogits'].float()
            nll = -F.log_softmax(logits, -1).gather(1, b['actIdx'].unsqueeze(1)).squeeze(1).mean()
            pred = logits.masked_fill(b['actMask'] == 0, -1e9).argmax(-1); t1 = (pred == b['actIdx']).float().mean()
            p = o['value'].float().clamp(1e-6, 1 - 1e-6); vl = -(b['value'] * torch.log(p) + (1 - b['value']) * torch.log(1 - p)).mean()
            tce, ttop_b = type_metrics(logits, b)
        ce += float(nll)*B; top += float(t1)*B; typ += tce*B; ttop += ttop_b*B; vll += float(vl)*B; n += B
    return n, ce, top, typ, ttop, vll

class GpuSampler:
    def __init__(self, interval=2.0):
        self.interval = interval; self.samples = []; self._stop = threading.Event(); self.th = threading.Thread(target=self._run, daemon=True)
    def start(self): self.th.start()
    def _run(self):
        while not self._stop.is_set():
            try:
                out = subprocess.run(['nvidia-smi', '--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=5).stdout.strip().splitlines()[0]
                util, mem = [float(x.strip()) for x in out.split(',')[:2]]; self.samples.append((util, mem))
            except Exception: pass
            self._stop.wait(self.interval)
    def stop(self):
        self._stop.set(); self.th.join(timeout=3)
        if not self.samples: return {'n': 0}
        u = sorted(x[0] for x in self.samples); m = sorted(x[1] for x in self.samples); n = len(u)
        return {'n': n, 'utilMean': round(sum(u)/n,2), 'utilP50': round(u[n//2],2), 'utilP95': round(u[min(n-1,int(n*0.95))],2), 'utilMax': round(u[-1],2),
                'vramMeanMB': round(sum(m)/n,1), 'vramMaxMB': round(m[-1],1)}

def eval_all(model, files, val_shards, V):
    tot = [0,0.0,0.0,0.0,0.0,0.0]
    for si in val_shards:
        arr = load_shard(files[si]); idx = shard_val_rows(arr)
        if len(idx) == 0: continue
        r = evaluate_shard(model, arr, idx, V)
        for k in range(6): tot[k] += r[k]
        del arr; gc.collect(); torch.cuda.empty_cache()
    n = max(1, tot[0])
    return {'n': tot[0], 'CE': round(tot[1]/n,4), 'top1': round(tot[2]/n,4), 'typeCE': round(tot[3]/n,4), 'typeTop1': round(tot[4]/n,4), 'valueLogloss': round(tot[5]/n,4)}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--epochs', type=int, default=8); ap.add_argument('--batch', type=int, default=512)
    ap.add_argument('--lr', type=float, default=2e-4); ap.add_argument('--tag', default='14m-full'); ap.add_argument('--resume', nargs='?', const=1, type=int, default=0)
    ap.add_argument('--patience', type=int, default=2); ap.add_argument('--seed', type=int, default=20261221); ap.add_argument('--val-shards', type=int, default=4)
    ap.add_argument('--max-shards', type=int, default=0); ap.add_argument('--log-every', type=int, default=2)
    ap.add_argument('--wd', type=float, default=1e-4); ap.add_argument('--dropout', type=float, default=0.1)
    ap.add_argument('--label-smooth', type=float, default=0.0); ap.add_argument('--value-weight', type=float, default=0.5)
    ap.add_argument('--deck-weight', type=float, default=0.2); ap.add_argument('--bag-weight', type=float, default=0.1)
    ap.add_argument('--max-files', type=int, default=0); ap.add_argument('--policy-smooth', type=float, default=0.0)
    ap.add_argument('--z-loss', type=float, default=0.0)
    a = ap.parse_args(); t0 = time.time()
    files = sorted(DS.glob('*.npz'))
    if a.max_shards: files = files[:a.max_shards]
    if a.max_files: files = files[:a.max_files]
    nf = len(files)
    # 验证分片：均匀抽 val-shards 个分片，使用其中 gidh%5==0 的全部整局 holdout
    if a.val_shards >= nf: val_shards = list(range(nf))
    else: val_shards = sorted(set(int(round(i * (nf - 1) / max(1, a.val_shards - 1))) for i in range(a.val_shards)))
    val_set = set(val_shards)
    vocab = M.load_vocab(); V = vocab['V']; torch.set_num_threads(4)
    model = V75PlusNet(vocab, len(DECK_NAMES), dropout=a.dropout).to(dev); npar = count_params(model)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=a.wd)
    res_path = SC / f'result-{a.tag}.json'; best_path = SC / f'weights-{a.tag}-best.pt'; latest_path = SC / f'weights-{a.tag}.pt'
    start_epoch = 1; curve = []; best = None; no_imp = 0; mid = None
    if a.resume and latest_path.exists():
        ck = torch.load(latest_path, map_location=dev, weights_only=False)
        model.load_state_dict(ck['stateDict']); opt.load_state_dict(ck['opt']) if ck.get('opt') else None
        curve = ck.get('curve', []); best = ck.get('best'); no_imp = int(ck.get('noImp', 0))
        if ck.get('midEpoch'):
            # 中途断点：从同一 epoch 的下一个分片继续（按分片边界保存，避免整 epoch 重跑）
            start_epoch = int(ck.get('epoch', 1)); mid = ck
        else:
            start_epoch = int(ck.get('epoch', 0)) + 1
        print(f'[14m-full] resumed from epoch {start_epoch} shardPos={ck.get("shardPos", 0) if ck.get("midEpoch") else 0}, best={best}', flush=True)
    # 统计全量样本/整局数
    total_ex = 0; n_games = 0
    for f in files:
        z = np.load(f); total_ex += len(z['value']); n_games += len(np.unique(z['gidh']))
    print(f'[14m-full] files={nf} dirs={SC} totalExamples~{total_ex} games~{n_games} valShards={val_shards} params={npar:,} epochs={a.epochs} batch={a.batch} lr={a.lr} initSec={time.time()-t0:.1f}', flush=True)
    aux = {'value': a.value_weight, 'deck': a.deck_weight, 'bag': a.bag_weight}
    g = torch.Generator(device='cpu'); g.manual_seed(a.seed)
    steps_per_epoch = max(1, int(total_ex * 0.8) // a.batch)
    min_lr = a.lr * 0.1
    def write_result(extra=None):
        out = {'tag': a.tag, 'params': npar, 'files': nf, 'totalExamplesApprox': total_ex, 'gamesApprox': n_games, 'valShards': val_shards,
               'epochs': a.epochs, 'startEpoch': start_epoch, 'batch': a.batch, 'lr': a.lr, 'wd': a.wd, 'dropout': a.dropout,
               'valueWeight': a.value_weight, 'deckWeight': a.deck_weight, 'bagWeight': a.bag_weight, 'labelSmooth': a.label_smooth, 'policySmooth': a.policy_smooth, 'zLoss': a.z_loss,
               'curve': curve, 'best': best, 'note': '流式训练；val 为均匀抽取分片的 gidh%5==0 整局 holdout；greedy 教师公开观测 0 泄漏；14M=V75PlusNet（value head dropout 0.2）。'}
        if extra: out.update(extra)
        res_path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    write_result()
    for ep in range(start_epoch, a.epochs + 1):
        # epoch 级余弦（首 500 步 warmup）
        if a.epochs > 1: ep_lr = min_lr + 0.5 * (a.lr - min_lr) * (1 + np.cos(np.pi * (ep - 1) / (a.epochs - 1)))
        else: ep_lr = a.lr
        order = np.arange(nf); rng = np.random.default_rng(a.seed + ep * 101); rng.shuffle(order)
        sampler = GpuSampler(2.0); sampler.start(); te = time.time(); step = 0; lsum = 0.0; nll_sum = 0.0; v_sum = 0.0; n_s = 0
        tce_s = 0.0; ttop_s = 0.0; tce_n = 0; skip_pos = 0
        if mid and int(mid.get('epoch', 0)) == ep:
            skip_pos = int(mid.get('shardPos', 0)); step = int(mid.get('step', 0))
            cum = mid.get('cum', {}) or {}
            lsum = float(cum.get('lsum', 0.0)); nll_sum = float(cum.get('nll_sum', 0.0)); v_sum = float(cum.get('v_sum', 0.0)); n_s = int(cum.get('n_s', 0))
            tce_s = float(cum.get('tce_s', 0.0)); ttop_s = float(cum.get('ttop_s', 0.0)); tce_n = int(cum.get('tce_n', 0))
            mid = None
            print(f'[14m-full] mid-epoch resume ep{ep}: skip {skip_pos}/{nf} shards, step={step}', flush=True)
        for oi, fi in enumerate(order):
            if oi < skip_pos: continue
            arr = load_shard(files[fi]); idx_all = np.where((arr['gidh'] % 5) != 0)[0]
            if len(idx_all) == 0: continue
            # 按行随机打乱：shard 内先按固定随机打乱；epoch 间由 shard 顺序和每批 sel 随机化保证覆盖
            perm = rng.permutation(len(idx_all)); data = Compact(arr, idx_all, V)
            for s in range(0, len(perm) - a.batch + 1, a.batch):
                sel = perm[s:s + a.batch]; b = data.batch(sel)
                step += 1
                # warmup
                if ep == 1 and step <= 500: lr_now = a.lr * (0.1 + 0.9 * step / 500.0)
                else: lr_now = ep_lr
                for pg in opt.param_groups: pg['lr'] = lr_now
                opt.zero_grad(set_to_none=True)
                with torch.amp.autocast('cuda', dtype=torch.bfloat16):
                    o = model(b); logp = F.log_softmax(o['policyLogits'].float(), -1)
                    chosen_lp = logp.gather(1, b['actIdx'].unsqueeze(1)).squeeze(1)
                    if a.policy_smooth > 0:
                        valid = b['actMask'].float(); mean_lp = (logp * valid).sum(-1) / valid.sum(-1).clamp_min(1.0)
                        nll = -((1.0 - a.policy_smooth) * chosen_lp + a.policy_smooth * mean_lp).mean()
                    else:
                        nll = -chosen_lp.mean()
                    vt = b['value'] * (1.0 - a.label_smooth) + 0.5 * a.label_smooth
                    vl = F.binary_cross_entropy_with_logits(o['valueLogits'].float(), vt)
                    zloss = a.z_loss * (torch.logsumexp(o['policyLogits'].float(), dim=-1) ** 2).mean() if a.z_loss > 0 else 0.0
                    loss = nll + aux['value'] * vl + aux['deck'] * F.cross_entropy(o['deckLogits'].float(), b['foeDeck']) + aux['bag'] * F.binary_cross_entropy_with_logits(o['bagLogits'].float(), b['bag']) + zloss
                loss.backward(); torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step()
                lsum += float(loss.detach()); nll_sum += float(nll.detach()); v_sum += float(vl.detach()); n_s += a.batch
                if step % 100 == 0:
                    with torch.no_grad():
                        lg = o['policyLogits'].float(); tce_b, ttop_b = type_metrics(lg, b)
                    tce_s += tce_b; ttop_s += ttop_b; tce_n += 1
                if step % (200 * max(1, a.log_every)) == 0:
                    el = time.time() - te; gpu_now = sampler.samples[-1][0] if sampler.samples else -1
                    print(f'[14m-full] ep{ep} step{step}/{steps_per_epoch} loss={lsum/max(1,step):.4f} nll={nll_sum/max(1,step):.4f} v={v_sum/max(1,step):.4f} {n_s/max(0.001,el):.0f} smp/s gpu={gpu_now:.0f}% elapsed={el:.0f}s', flush=True)
            del arr, data; gc.collect()
            # 分片边界中途断点（每 8 个分片/epoch 末尾），进程异常退出后可 `--resume 1` 从下一个分片继续
            if ((oi + 1) % 8 == 0 or oi == len(order) - 1) and ep >= start_epoch:
                torch.save({'stateDict': model.state_dict(), 'opt': opt.state_dict(), 'epoch': ep, 'midEpoch': True, 'shardPos': oi + 1,
                            'step': step, 'cum': {'lsum': lsum, 'nll_sum': nll_sum, 'v_sum': v_sum, 'n_s': n_s, 'tce_s': tce_s, 'ttop_s': ttop_s, 'tce_n': tce_n},
                            'curve': curve, 'best': best, 'noImp': no_imp, 'meta': {'tag': a.tag}}, latest_path)
                print(f'[14m-full] mid-checkpoint ep{ep} shard {oi+1}/{len(order)} step={step} loss={lsum/max(1,step):.4f}', flush=True)
        sampler.stop(); torch.cuda.synchronize(); sec = time.time() - te
        vm = eval_all(model, files, val_shards, V)
        gpu_stats = sampler.stop()
        rec = {'epoch': ep, 'epochLr': round(ep_lr, 6), 'sec': round(sec,1), 'samplesSeen': n_s, 'samplesPerSec': round(n_s/max(0.001,sec),1),
               'trainLoss': round(lsum/max(1,step),4), 'trainNLL': round(nll_sum/max(1,step),4), 'trainValueLoss': round(v_sum/max(1,step),4),
               'trainTypeCE': round(tce_s/max(1,tce_n),4), 'trainTypeTop1': round(ttop_s/max(1,tce_n),4),
               'val': vm, 'gpu': gpu_stats, 'peakAllocMB': round(torch.cuda.max_memory_allocated()/1048576,1)}
        score = vm['CE'] + 0.5 * vm['valueLogloss']
        improved = best is None or score < best['score'] - 1e-4
        if improved:
            best = {'epoch': ep, 'score': round(score,5), **vm}; no_imp = 0
            torch.save({'stateDict': model.state_dict(), 'epoch': ep, 'meta': {'tag': a.tag, 'val': vm, 'gpu': gpu_stats}, 'decks': DECK_NAMES}, best_path)
        else: no_imp += 1
        policy_best_path = SC / f'weights-{a.tag}-best-policy.pt'
        if not hasattr(main, '_best_ce') or vm['CE'] < main._best_ce - 1e-4:
            main._best_ce = vm['CE']
            torch.save({'stateDict': model.state_dict(), 'epoch': ep, 'meta': {'tag': a.tag, 'val': vm, 'gpu': gpu_stats, 'criterion': 'CE'}, 'decks': DECK_NAMES}, policy_best_path)
        curve.append(rec)
        print(f'[14m-full] EPOCH {ep} {sec:.1f}s {rec["samplesPerSec"]:.0f} smp/s trainLoss={rec["trainLoss"]:.4f} val={vm} bestEp={best["epoch"]} noImp={no_imp} gpu={gpu_stats}', flush=True)
        torch.save({'stateDict': model.state_dict(), 'opt': opt.state_dict(), 'epoch': ep, 'curve': curve, 'best': best, 'noImp': no_imp, 'meta': {'tag': a.tag}}, latest_path)
        write_result({'best': best, 'noImp': no_imp, 'updatedAt': time.strftime('%Y-%m-%d %H:%M:%S'), 'gpuPeakAllocMB': round(torch.cuda.max_memory_allocated()/1048576,1)})
        if no_imp >= a.patience:
            print(f'[14m-full] early stop at epoch {ep} (no improvement {no_imp} >= {a.patience})', flush=True)
            write_result({'best': best, 'noImp': no_imp, 'done': True, 'updatedAt': time.strftime('%Y-%m-%d %H:%M:%S')})
            break
    else:
        write_result({'best': best, 'noImp': no_imp, 'done': True, 'updatedAt': time.strftime('%Y-%m-%d %H:%M:%S')})
    print(f'[14m-full] DONE best={best} totalSec={time.time()-t0:.0f}', flush=True)

if __name__ == '__main__': main()