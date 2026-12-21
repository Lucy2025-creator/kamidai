#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v7.8 full-10M Reanalysis 复验（GPU 流式 + 分段子进程）。

口径（与 5000/20k 探针一致，不混口径）：
  - 数据源：training/v75/scaling/data-scale/*.npz（117 分片，10,227,843 examples），
    标注 full-10M，单独 JSON，不与 v77-reanalysis-summary.json(5k) / .20k 混排。
  - 特征重建：修正对手块错位——对手 hp/armor/handCount/deckCount/secretCount 归位
    v76 raw side_features 槽位；对手 mana/baseMana/fatigue、双方 quests/locs 在 npz
    中无来源，置 0（残差限制写入 docs）；动作类型 vocab→TYPE_ORDER 映射向量化。
  - 价值目标：全程锚定终局行动方视角 y（胜1/负0，平局落盘 0），无自举、无教师价值回灌。
  - 划分：按 gameId 取模哈希整局划分 holdout，同一局决策不跨 train/holdout。
  - 正则：价值头 Dropout 0.2、AdamW wd 1e-4、梯度裁剪 5.0，策略/价值头分离。

内存/分段策略：
  - eval 按 --seg/--seg-count 切成独立子进程；每文件 np.load(mmap_mode='r')，
    处理完 del 数组并 gc.collect()，避免跨文件驻留。
  - 分段结果写 debug-seg<seg>.json；merge 仅在 files=117 且 rows≥10,000,000 时
    才写正式 v77-reanalysis-full10m.json，否则写 debug-merge-report.json。
  - probe 结果写 debug-probe.json，正式汇总引用其内容。

用法：
  python v77-reanalysis-full10m.py --mode eval --seg 0 --seg-count 3 --batch 1024
  python v77-reanalysis-full10m.py --mode eval --seg 1 --seg-count 3 --batch 1024
  python v77-reanalysis-full10m.py --mode eval --seg 2 --seg-count 3 --batch 1024
  python v77-reanalysis-full10m.py --mode probe --probe-epochs 3
  python v77-reanalysis-full10m.py --mode merge
"""
import argparse, gc, json, os, sys, time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

try:
    import psutil
    _PROC = psutil.Process(os.getpid())
except Exception:  # pragma: no cover - psutil 缺失时退化为不监控
    psutil = None
    _PROC = None

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from training.v75.net import vocab as V  # noqa: E402

OUT_DIR = ROOT / 'training' / 'v77' / 'reanalysis-validate' / 'full10m'
OUT_DIR.mkdir(parents=True, exist_ok=True)
SCALE_MANIFEST = ROOT / 'training' / 'v75' / 'scaling' / 'data-scale' / 'manifest.json'
V76_DIR = ROOT / 'training' / 'v75' / 'reanalysis-gpu'

# 正式汇总只在全量校验通过后写；其余一切中间产物走 debug-*.json。
FORMAL_NAME = 'v77-reanalysis-full10m.json'
DEBUG_PREFIX = 'debug-'
EXPECTED_FILES = 117
MIN_ROWS = 10_000_000


def rss_mib():
    """当前进程工作集（RSS）MiB；psutil 缺失返回 None。"""
    if _PROC is None:
        return None
    try:
        return round(_PROC.memory_info().rss / 1024 / 1024, 1)
    except Exception:
        return None

STATE_DIM = 32
TYPE_ORDER = [
    'END_TURN', 'HERO_POWER', 'MINION_ATTACK', 'HERO_ATTACK', 'PLAY_CARD',
    'TRADE_CARD', 'PREPARE_CARD', 'ACTIVATE_LOCATION', 'ACTIVATE_OLD_GOD',
    'CONCEDE', 'CHOOSE', 'MULLIGAN', 'DISCOVER', 'REWIND', 'DREDGE',
]
ACT_DIM = len(TYPE_ORDER) + 8
# vocab ACTION_TYPES: END_TURN0 HERO_POWER1 MINION_ATTACK2 HERO_ATTACK3 PLAY_CARD4
# CHOOSE5 TRADE_CARD6 ACTIVATE_OLD_GOD7 OTHER8 -> TYPE_ORDER idx
TYPE_MAP = np.array([0, 1, 2, 3, 4, 10, 5, 8, 14], dtype=np.int64)

V76_WEIGHTS = {
    1: V76_DIR / 'v76-value-fix-weights-round1.json',
    2: V76_DIR / 'v76-value-fix-weights-round2.json',
    3: V76_DIR / 'v76-value-fix-weights-round3.json',
}


def build_state(hero, sb, fb):
    """向量化重建 32 维场面；对手块槽位已修正对齐。"""
    n = hero.shape[0]
    def board(side):
        size = (side[:, :, 1] > 0).sum(1) / 7.0
        atk = side[:, :, 1].sum(1) / 15.0
        hp = side[:, :, 2].sum(1) / 15.0
        taunt = (side[:, :, 4] > 0).sum(1) / 7.0
        divine = (side[:, :, 7] > 0).sum(1) / 7.0
        frozen = (side[:, :, 3] > 0).sum(1) / 7.0
        return size, atk, hp, taunt, divine, frozen
    ss, sa, sh, st, sd, sf = board(sb)
    fs, fa, fh, ft, fd, ff = board(fb)
    S = np.zeros((n, STATE_DIM), np.float32)
    S[:, 0] = hero[:, 0]; S[:, 1] = hero[:, 1]; S[:, 2] = hero[:, 2]
    S[:, 3] = hero[:, 3]; S[:, 4] = hero[:, 4]; S[:, 5] = hero[:, 5]
    S[:, 6] = hero[:, 6]; S[:, 7] = hero[:, 7]
    S[:, 8] = ss; S[:, 9] = sa; S[:, 10] = sh; S[:, 11] = st
    S[:, 12] = sd; S[:, 13] = sf
    # S[:,14]/[15] quests/locs = 0（npz 无来源）
    S[:, 16] = hero[:, 8]; S[:, 17] = hero[:, 9]
    # S[:,18]/[19]/[20] foe mana/baseMana/fatigue = 0（npz 无来源）
    S[:, 21] = hero[:, 10]; S[:, 22] = hero[:, 11]; S[:, 23] = hero[:, 12]
    S[:, 24] = fs; S[:, 25] = fa; S[:, 26] = fh; S[:, 27] = ft
    S[:, 28] = fd; S[:, 29] = ff
    # S[:,30]/[31] foe quests/locs = 0
    return S


def file_batches(z, batch, dev):
    """把一个 npz 切成批次；逐批切片/转 dtype，不在整文件上驻留 int64/float32 副本。

    - mmap 数组按行切片后再 astype；动作 int16 不整文件转 long，逐批上 GPU 再 .long()。
    - 每个批次结束后局部数组随生成器推进自动释放，文件级 del + gc.collect() 在调用方做。
    """
    n = int(z['value'].shape[0])
    type_map_t = torch.tensor(TYPE_MAP, device=dev)
    ar = torch.arange(z['actions'].shape[1], device=dev)
    for k in range(0, n, batch):
        sl = slice(k, min(k + batch, n))
        B = sl.stop - sl.start
        hero_b = z['hero'][sl].astype(np.float32)
        sb_b = z['sb'][sl].astype(np.float32)
        fb_b = z['fb'][sl].astype(np.float32)
        state_b = build_state(hero_b, sb_b, fb_b)
        act_b = z['actions'][sl]                       # int16 切片, 不整文件复制
        act_len_b = z['actLen'][sl].astype(np.int64)
        chosen_b = z['actIdx'][sl].astype(np.int64)
        y_b = z['value'][sl].astype(np.float32)
        gidh_b = z['gidh'][sl]
        states = torch.tensor(state_b, device=dev)
        ys = torch.tensor(y_b, device=dev)
        ch = torch.tensor(chosen_b, device=dev)
        a = torch.tensor(act_b, device=dev).long()
        at = type_map_t[a[:, :, 0].clip(0, 8)]
        onehot = torch.zeros(B, act_b.shape[1], 15, device=dev)
        onehot.scatter_(2, at.unsqueeze(-1), 1.0)
        target_hero = (a[:, :, 2] == V.HERO_ID).float()
        source_minion = ((a[:, :, 1] != V.HERO_ID) & (a[:, :, 1] > V.COIN_ID)).float()
        hp_cost = (a[:, :, 0] == 1).float() * 0.2
        target_hp = torch.tensor(hero_b[:, 8:9], device=dev) * target_hero
        zero = torch.zeros(B, act_b.shape[1], device=dev)
        extras = torch.stack([hp_cost, zero, zero, target_hp, target_hero, source_minion,
                              zero, zero], dim=-1)
        acts = torch.cat([onehot, extras], dim=-1)
        mask = ar.unsqueeze(0) < torch.tensor(act_len_b, device=dev).unsqueeze(1)
        yield states, acts, mask, ch, ys, gidh_b
        del hero_b, sb_b, fb_b, state_b, act_b, act_len_b, chosen_b, y_b, gidh_b


class PolicyValueNet(nn.Module):
    def __init__(self, hidden=128):
        super().__init__()
        self.state_enc = nn.Sequential(nn.Linear(STATE_DIM, hidden), nn.ReLU(),
                                       nn.Linear(hidden, STATE_DIM))
        self.act_enc = nn.Sequential(nn.Linear(ACT_DIM, hidden), nn.ReLU(),
                                     nn.Linear(hidden, STATE_DIM))
        self.act_bias = nn.Linear(STATE_DIM, 1)
        self.value_head = nn.Sequential(nn.Linear(STATE_DIM, hidden // 2), nn.ReLU(),
                                        nn.Dropout(0.2), nn.Linear(hidden // 2, 1))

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


def holdout_mask(gidh, holdout=0.2, seed=20261222):
    """按 gid 整数哈希整局划分：同一局决策同属 train/holdout（向量化取模，确定性）。"""
    g = gidh.astype(np.int64)
    return ((g + seed) % 100) < int(holdout * 100)


def list_files(max_files=None):
    m = json.loads(SCALE_MANIFEST.read_text(encoding='utf-8'))
    files = [x for x in m['files'] if x.get('ok') and x.get('n', 0) > 0]
    if max_files:
        files = files[:max_files]
    return files, m.get('totalExamples')


def eval_segment(seg, seg_count, dev, batch, max_files=None):
    """评估本分片子集；结果写 debug-seg<seg>.json（不碰正式文件）。"""
    files, manifest_total = list_files(max_files)
    files = [f for i, f in enumerate(files) if i % seg_count == seg]
    models = {}
    for r, p in V76_WEIGHTS.items():
        m = PolicyValueNet().to(dev)
        load_weights_json(m, p)
        m.eval()
        models[r] = m
    agg = {r: {'n': 0, 'vll': 0.0, 'top1': 0, 'ce': 0.0} for r in models}
    seen = 0
    t0 = time.time()
    for fi, f in enumerate(files):
        zp = ROOT / 'training' / 'v75' / 'scaling' / 'data-scale' / f['out']
        with np.load(zp, mmap_mode='r') as z:
            for states, acts, mask, chosen, y, _gid in file_batches(z, batch, dev):
                for r, model in models.items():
                    with torch.no_grad():
                        logp, v = model(states, acts, mask)
                    v = v.clamp(1e-4, 1 - 1e-4)
                    vll = -(y * torch.log(v) + (1 - y) * torch.log(1 - v))
                    ce = -logp.gather(1, chosen.unsqueeze(1)).squeeze(1)
                    pred = logp.argmax(-1)
                    a = agg[r]
                    a['n'] += chosen.numel()
                    a['vll'] += float(vll.sum()); a['ce'] += float(ce.sum())
                    a['top1'] += int((pred == chosen).sum())
                seen += chosen.numel()
        gc.collect()
        if fi % 5 == 0 or fi == len(files) - 1:
            dt = time.time() - t0
            rss = rss_mib()
            rss_s = f' RSS={rss}MiB' if rss is not None else ''
            print(f'  [seg {seg}] file {fi+1}/{len(files)} rows={seen} {dt:.1f}s '
                  f'({seen/dt:.0f} rows/s){rss_s}', flush=True)
    out = {}
    for r, a in agg.items():
        n = max(1, a['n'])
        out[r] = {'n': a['n'], 'valueLogloss': a['vll'] / n,
                  'policyTop1': a['top1'] / n, 'policyCE': a['ce'] / n,
                  '_sumVll': a['vll'], '_sumCe': a['ce'], '_top1': a['top1']}
    dt = time.time() - t0
    res = {'seg': seg, 'segCount': seg_count, 'files': len(files), 'rowsEvaluated': seen,
           'manifestTotal': manifest_total, 'device': str(dev), 'batch': batch,
           'elapsedSec': round(dt, 1), 'rowsPerSec': round(seen / max(1, dt), 1),
           'perRound': out}
    (OUT_DIR / f'{DEBUG_PREFIX}seg{seg}.json').write_text(
        json.dumps(res, ensure_ascii=False, indent=2), encoding='utf-8')
    return res


def probe_train(files, dev, batch, epochs, lr, holdout, seed=11):
    model = PolicyValueNet().to(dev)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    rng = np.random.default_rng(seed)
    curve, best, stale = [], None, 0
    for ep in range(epochs):
        model.train()
        order_files = list(rng.permutation(len(files)))
        loss_sum, nb, train_rows = 0.0, 0, 0
        t0 = time.time()
        for fi in order_files:
            f = files[fi]
            zp = ROOT / 'training' / 'v75' / 'scaling' / 'data-scale' / f['out']
            with np.load(zp, mmap_mode='r') as z:
                hm = holdout_mask(z['gidh'], holdout, seed)
                tr = ~hm
                for states, acts, mask, chosen, y, _gid in file_batches(z, batch, dev):
                    trb = torch.tensor(tr[:states.shape[0]], device=dev)
                    if not trb.any():
                        continue
                    states, acts, mask = states[trb], acts[trb], mask[trb]
                    chosen, y = chosen[trb], y[trb]
                    logp, v = model(states, acts, mask)
                    policy_loss = -(logp.gather(1, chosen.unsqueeze(1)).squeeze(1)).mean()
                    v = v.clamp(1e-4, 1 - 1e-4)
                    value_loss = (-(y * torch.log(v) + (1 - y) * torch.log(1 - v))).mean()
                    ent = -(logp.exp() * logp).sum(-1).mean()
                    loss = policy_loss + value_loss - 0.02 * ent
                    opt.zero_grad(); loss.backward()
                    nn.utils.clip_grad_norm_(model.parameters(), 5.0); opt.step()
                    loss_sum += float(loss.item()); nb += 1; train_rows += chosen.numel()
            gc.collect()
        # holdout 评估（流式，逐文件释放）
        model.eval()
        ho = {'n': 0, 'vll': 0.0, 'top1': 0, 'ce': 0.0}
        for f in files:
            zp = ROOT / 'training' / 'v75' / 'scaling' / 'data-scale' / f['out']
            with np.load(zp, mmap_mode='r') as z:
                hm = holdout_mask(z['gidh'], holdout, seed)
                for states, acts, mask, chosen, y, _gid in file_batches(z, batch, dev):
                    hb = torch.tensor(hm[:states.shape[0]], device=dev)
                    if not hb.any():
                        continue
                    states, acts, mask = states[hb], acts[hb], mask[hb]
                    chosen, y = chosen[hb], y[hb]
                    with torch.no_grad():
                        logp, v = model(states, acts, mask)
                    v = v.clamp(1e-4, 1 - 1e-4)
                    vll = -(y * torch.log(v) + (1 - y) * torch.log(1 - v))
                    ce = -logp.gather(1, chosen.unsqueeze(1)).squeeze(1)
                    ho['n'] += chosen.numel()
                    ho['vll'] += float(vll.sum()); ho['ce'] += float(ce.sum())
                    ho['top1'] += int((logp.argmax(-1) == chosen).sum())
            gc.collect()
        n = max(1, ho['n'])
        m = {'epoch': ep + 1, 'trainRows': int(train_rows), 'trainLoss': loss_sum / max(1, nb),
             'holdoutN': ho['n'], 'valueLogloss': ho['vll'] / n,
             'policyTop1': ho['top1'] / n, 'policyCE': ho['ce'] / n,
             'epochSec': round(time.time() - t0, 1)}
        curve.append(m)
        vll = m['valueLogloss']
        if best is None or vll < best['valueLogloss']:
            best, stale = m, 0
        else:
            stale += 1
        print(f'  [probe ep {ep+1}/{epochs}] trainRows={train_rows} trainLoss={m["trainLoss"]:.4f} '
              f'vLL={vll:.4f} top1={m["policyTop1"]:.4f} CE={m["policyCE"]:.4f} '
              f'({m["epochSec"]}s)', flush=True)
        if stale >= 2:
            break
    rising = len(curve) >= 2 and curve[-1]['valueLogloss'] > curve[0]['valueLogloss']
    pt = OUT_DIR / 'probe-weights.pt'
    torch.save(model.state_dict(), pt)
    res = {'config': {'epochs': epochs, 'lr': lr, 'batch': batch, 'wd': 1e-4,
                      'valueDropout': 0.2, 'valueTarget': 'terminal actor-perspective y (win=1/lose=0/draw=0.5); 无自举',
                      'split': 'by-gameId modulo hash'},
           'train': 'streaming by-file', 'curve': curve, 'best': best,
           'systematicRise': rising, 'checkpoint': str(pt.relative_to(ROOT))}
    (OUT_DIR / f'{DEBUG_PREFIX}probe.json').write_text(
        json.dumps(res, ensure_ascii=False, indent=2), encoding='utf-8')
    return res


def merge_segments():
    """合并 debug-seg*.json；仅在全量校验通过时写正式文件，否则写 debug-merge-report.json。"""
    segs = sorted(OUT_DIR.glob(f'{DEBUG_PREFIX}seg*.json'))
    if not segs:
        raise SystemExit('无 debug-seg*.json，先跑 eval 分段')
    parts = [json.loads(p.read_text(encoding='utf-8')) for p in segs]
    n_files = sum(p['files'] for p in parts)
    n_rows = sum(p['rowsEvaluated'] for p in parts)
    _, manifest_total = list_files()
    # 守卫：每段非空、manifestTotal 与 scaling 权威清单一致、文件数/行数达全量阈值。
    checks = [
        all(p['rowsEvaluated'] > 0 for p in parts),
        all(p['manifestTotal'] == manifest_total for p in parts),
        n_files == EXPECTED_FILES,
        n_rows >= MIN_ROWS,
    ]
    ok = all(checks)
    rounds = sorted(parts[0]['perRound'].keys())
    merged = {}
    for r in rounds:
        sv = sum(p['perRound'][r]['_sumVll'] for p in parts)
        sc = sum(p['perRound'][r]['_sumCe'] for p in parts)
        st = sum(p['perRound'][r]['_top1'] for p in parts)
        nn = sum(p['perRound'][r]['n'] for p in parts)
        merged[r] = {'n': nn, 'valueLogloss': sv / nn, 'policyTop1': st / nn,
                     'policyCE': sc / nn}
    probe = None
    pp = OUT_DIR / f'{DEBUG_PREFIX}probe.json'
    if pp.exists():
        probe = json.loads(pp.read_text(encoding='utf-8'))
    summary = {'dataset': 'full-10M', 'source': 'training/v75/scaling/data-scale/*.npz',
               'manifestTotal': manifest_total, 'files': n_files,
               'rowsEvaluated': n_rows, 'device': parts[0]['device'], 'batch': parts[0]['batch'],
               'segments': [p['seg'] for p in parts],
               'featureAlignment': {
                   'foeBlockOrderFixed': True,
                   'missingDims': 'foe mana/baseMana/fatigue, both quests/locs: 置 0（npz 无来源，残差限制）',
                   'note': '对手 hp/armor/handCount/deckCount/secretCount 已归位 v76 side_features 槽位；动作类型映射向量化。'},
               'valueTarget': '终局行动方 y（胜1/负0/平0.5），无自举、无教师价值回灌',
               'regularization': 'value Dropout 0.2, AdamW wd 1e-4, clip 5.0, 策略/价值头分离',
               'split': 'by-gameId 取模哈希整局划分',
               'eval': {'perRound': merged, 'rowsEvaluated': n_rows, 'files': n_files,
                        'note': 'v76 R1/R2/R3 固定权重在修正后重建特征上的全量评估；绝对值受 npz 缺维残差限制，不与 v76 raw 留出直比'},
               'probe': probe, 'mergeOK': ok}
    if ok:
        (OUT_DIR / FORMAL_NAME).write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
        print(f'[merge] OK files={n_files} rows={n_rows} -> formal summary', flush=True)
    else:
        # 短跑/调试：绝不覆盖既有正式文件，只落 debug 报告。
        (OUT_DIR / f'{DEBUG_PREFIX}merge-report.json').write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
        print(f'[merge] SHORT files={n_files} rows={n_rows} -> debug-merge-report.json', flush=True)
    return summary


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mode', choices=['eval', 'probe', 'merge'], default='eval')
    ap.add_argument('--device', choices=['cuda', 'cpu'], default='cuda')
    ap.add_argument('--batch', type=int, default=1024)
    ap.add_argument('--seg', type=int, default=0)
    ap.add_argument('--seg-count', type=int, default=3)
    ap.add_argument('--max-files', type=int, default=None)
    ap.add_argument('--probe-epochs', type=int, default=3)
    ap.add_argument('--lr', type=float, default=3e-3)
    ap.add_argument('--holdout', type=float, default=0.2)
    args = ap.parse_args()

    dev = torch.device(args.device if torch.cuda.is_available() else 'cpu')
    if args.mode == 'eval':
        res = eval_segment(args.seg, args.seg_count, dev, args.batch, args.max_files)
        print(f'[seg {args.seg}] done rows={res["rowsEvaluated"]} {res["elapsedSec"]}s', flush=True)
    elif args.mode == 'probe':
        files, _ = list_files(args.max_files)
        res = probe_train(files, dev, args.batch, args.probe_epochs, args.lr, args.holdout)
        print(f'[probe] done systematicRise={res["systematicRise"]}', flush=True)
    else:
        merge_segments()


if __name__ == '__main__':
    main()
