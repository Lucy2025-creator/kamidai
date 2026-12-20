# v7.6 scaling 追加编码：只处理新 wave（w6+）原始观测，生成新 npz 并合并进现有 manifest。
# 不修改 training/v75/scaling/prepare_scale.py；不重新编码已有 69 个 npz（避免与 14M 训练抢 CPU）。
# 用法：.tmp/torch-cuda-venv/Scripts/python.exe scripts/v76-prepare-scale-append.py --start-wave 6 --procs 6
from __future__ import annotations
import os
os.environ.setdefault('OMP_NUM_THREADS', '1')
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
os.environ.setdefault('MKL_NUM_THREADS', '1')
import argparse, hashlib, json, sys, time, types
from multiprocessing import Pool
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# 与 prepare_scale 相同：不加载 torch DLL，仅用 data/vocab 纯编码逻辑
if 'torch' not in sys.modules:
    _t = types.ModuleType('torch'); _tu = types.ModuleType('torch.utils'); _tud = types.ModuleType('torch.utils.data')
    _tud.Dataset = object; _tu.data = _tud; _t.utils = _tu
    sys.modules['torch'] = _t; sys.modules['torch.utils'] = _tu; sys.modules['torch.utils.data'] = _tud
from training.v75.net import data as D, vocab as V

OUT = ROOT / 'training' / 'v75' / 'scaling' / 'data-scale'
OUT.mkdir(parents=True, exist_ok=True)
VOCAB = json.loads((ROOT / 'training' / 'v75' / 'net' / 'vocab.json').read_text(encoding='utf-8'))
IDMAP = VOCAB['idToIdx']
DECKS = sorted(json.loads((ROOT / 'training' / 'v75' / 'data' / 'manifest.json').read_text(encoding='utf-8'))['decks']
                + ['mage-frost', 'priest-combo', 'paladin-control', 'warrior-control', 'core-2026-1', 'core-2026-2',
                   'core-2026-3', 'core-2026-4', 'core-reprints-1', 'core-reprints-2'])
DECKMAP = {d: i for i, d in enumerate(sorted(set(DECKS)))}


def cid(x): return V.lookup(x, IDMAP) if x else 0


def _iter_lines(p):
    with open(p, 'r', encoding='utf-8') as fh:
        for line in fh:
            if line.strip():
                yield line


def encode_chunk(args):
    obs_path, games_path, out_name = args
    out_path = OUT / out_name
    t0 = time.time()
    try:
        gm = {}
        for line in _iter_lines(games_path):
            r = json.loads(line); gm[r['gameId']] = r
    except Exception:
        return {'file': obs_path, 'ok': False, 'err': 'games file missing'}
    rows = []
    for line in _iter_lines(obs_path):
        r = json.loads(line); g = gm.get(r.get('gameId'))
        if not g: continue
        r['winnerSide'] = g.get('winnerSide'); r['ourClass'] = g.get('ourClass'); r['oppClass'] = g.get('oppClass')
        try: e = D.row_to_example(r)
        except Exception: e = None
        if e: rows.append(e)
    n = len(rows)
    if n == 0: return {'file': obs_path, 'ok': True, 'n': 0, 'games': 0}
    sb = np.zeros((n, 7, 11), np.float32); fb = np.zeros((n, 7, 11), np.float32); hand = np.zeros((n, 10, 5), np.float32)
    played = np.zeros((n, 8), np.int16); hero = np.zeros((n, 19), np.float32); base20 = np.zeros((n, 20), np.float32)
    actions = np.zeros((n, 64, 3), np.int16); actLen = np.zeros(n, np.uint8); actIdx = np.zeros(n, np.uint8)
    value = np.zeros(n, np.uint8); foeDeck = np.zeros(n, np.int16)
    bagIdx = np.zeros((n, 64), np.int16); bagLen = np.zeros(n, np.uint8); gidh = np.zeros(n, np.uint64)
    for i, e in enumerate(rows):
        me, foe = e['self'], e['foe']
        for j, x in enumerate(me['board'][:7]):
            sb[i, j, 0] = cid(x[0]); sb[i, j, 1] = x[1]; sb[i, j, 2] = x[2]; sb[i, j, 3:11] = x[3:11]
        for j, x in enumerate(foe['board'][:7]):
            fb[i, j, 0] = cid(x[0]); fb[i, j, 1] = x[1]; fb[i, j, 2] = x[2]; fb[i, j, 3:11] = x[3:11]
        for j, h in enumerate(me['hand'][:10]):
            hand[i, j] = [cid(h[0]), h[1], h[2], h[3], h[4]]
        pl = [cid(c) for c in me['played'][:8]]; played[i, :len(pl)] = pl
        hero[i] = [me['hp']/30, me['armor']/15, me['mana']/10, me['baseMana']/10, me['fatigue']/10, me['handCount']/10, me['deckCount']/30,
                   me['secretCount']/5, foe['hp']/30, foe['armor']/15, foe['handCount']/10, foe['deckCount']/30, foe['secretCount']/5,
                   me['wAtk']/5, me['wDur']/5, foe['wAtk']/5, foe['wDur']/5, e['turn']/30, e['side']]
        base20[i] = D.baseline_features(e)
        acts = e['actions'][:64]; L = len(acts); actLen[i] = L
        for j, a in enumerate(acts): actions[i, j] = [a[0], cid(a[1]), cid(a[2])]
        actIdx[i] = min(e['actIdx'], 63); value[i] = int(e['value']); foeDeck[i] = DECKMAP.get(e['foeDeck'], 0)
        b = [cid(c) for c in e['bag'][:64]]; bagIdx[i, :len(b)] = b; bagLen[i] = len(b)
        gidh[i] = int.from_bytes(hashlib.blake2b(e['gid'].encode(), digest_size=8).digest(), 'little')
    np.savez(out_path, sb=sb.astype(np.float16), fb=fb.astype(np.float16), hand=hand.astype(np.float16), played=played,
             hero=hero.astype(np.float16), base20=base20.astype(np.float16), actions=actions, actLen=actLen, actIdx=actIdx,
             value=value, foeDeck=foeDeck, bagIdx=bagIdx, bagLen=bagLen, gidh=gidh)
    return {'file': obs_path, 'out': out_name, 'ok': True, 'n': n, 'games': len({e['gid'] for e in rows}),
            'sec': round(time.time() - t0, 1)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--start-wave', type=int, default=6)
    ap.add_argument('--procs', type=int, default=1)
    args = ap.parse_args()
    base = ROOT / '.tmp' / 'v75plus-data'
    new_files = []
    for f in sorted(base.glob('w*/obs-*.jsonl')):
        wave = int(f.parent.name[1:])
        if wave >= args.start_wave:
            g = f.with_name(f.name.replace('obs-', 'games-'))
            tag = f'w{wave}_{f.stem}.npz'
            new_files.append((str(f), str(g), tag))
    print(f'[prepare-append] new files={len(new_files)} procs={args.procs}', flush=True)
    if not new_files:
        print('[prepare-append] 无新 wave 文件', flush=True); return

    # 合并现有 manifest
    manifest_path = OUT / 'manifest.json'
    existing = {'files': [], 'failed': []}
    if manifest_path.exists():
        existing = json.loads(manifest_path.read_text(encoding='utf-8'))
    existing_files = {x['out'] for x in existing.get('files', []) if x.get('out')}

    t0 = time.time(); out = []
    with Pool(args.procs) as pool:
        for i, r in enumerate(pool.imap_unordered(encode_chunk, new_files)):
            out.append(r)
            if (i + 1) % 4 == 0 or i + 1 == len(new_files):
                print(f'[{time.strftime("%H:%M:%S")}] {i+1}/{len(new_files)} n={sum(x.get("n",0) for x in out)} elapsed={time.time()-t0:.1f}s', flush=True)

    ok = [x for x in out if x.get('ok') and x.get('n', 0) > 0]
    failed = [x for x in out if not x.get('ok') or not x.get('n', 0)]
    # 去重合并：同 out 名以新结果为准
    merged = {x['out']: x for x in existing.get('files', []) if x.get('out')}
    for x in ok: merged[x['out']] = x
    files = list(merged.values())
    tot = sum(x['n'] for x in files); games = sum(x.get('games', 0) for x in files)
    manifest = {'schema': 'v75-scale-compact/1', 'files': files,
                'failed': existing.get('failed', []) + failed,
                'totalExamples': tot, 'totalGames': games,
                'bytesPerExampleApprox': 1100,
                'source': 'HsSim hidden greedy full-decision obs (light), 公开状态+合法动作+所选动作+胜负，truth 未读取',
                'appendWaveFrom': args.start_wave, 'elapsedSec': round(time.time() - t0, 1)}
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'[prepare-append] DONE files={len(files)} examples={tot} games={games} newOk={len(ok)} failed={len(failed)} elapsed={time.time()-t0:.1f}s', flush=True)


if __name__ == '__main__':
    main()
