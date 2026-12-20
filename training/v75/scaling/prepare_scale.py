"""把高速采集的公开观测量化编码成紧凑 numpy 分片（供 14M 模型流式训练，0 泄漏）。
输入: .tmp/v75plus-data/obs-*.jsonl (+同目录 games-*.jsonl) 以及 w*/obs-*.jsonl
输出: training/v75/scaling/data-scale/<tag>.npz，每例约 1.1KB（int16/float16）
不读取 truth sidecar，不读取对手手牌/牌库内容（obs 本身已隐藏）。
用法: .tmp/torch-cuda-venv/Scripts/python.exe training/v75/scaling/prepare_scale.py --procs 8
"""
from __future__ import annotations
import argparse, hashlib, json, sys, time, types
from multiprocessing import Pool
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parents[3]; sys.path.insert(0, str(ROOT))
# 仅用 row_to_example/baseline_features，不需要 torch；避免每个 worker 加载 torch DLL（触发页面文件不足）
if 'torch' not in sys.modules:
    _t = types.ModuleType('torch'); _tu = types.ModuleType('torch.utils'); _tud = types.ModuleType('torch.utils.data')
    _tud.Dataset = object; _tu.data = _tud; _t.utils = _tu
    sys.modules['torch'] = _t; sys.modules['torch.utils'] = _tu; sys.modules['torch.utils.data'] = _tud
from training.v75.net import data as D, vocab as V
OUT = Path(__file__).resolve().parent / 'data-scale'; OUT.mkdir(parents=True, exist_ok=True)
VOCAB = json.loads((ROOT / 'training/v75/net/vocab.json').read_text(encoding='utf-8'))
IDMAP = VOCAB['idToIdx']
def cid(x): return V.lookup(x, IDMAP) if x else 0
DECKS = sorted(json.loads((ROOT / 'training/v75/data/manifest.json').read_text(encoding='utf-8'))['decks'] + ['mage-frost','priest-combo','paladin-control','warrior-control','core-2026-1','core-2026-2','core-2026-3','core-2026-4','core-reprints-1','core-reprints-2'])
DECKMAP = {d: i for i, d in enumerate(sorted(set(DECKS)))}

def encode_chunk(args):
    obs_path, games_path, out_name = args
    out_path = OUT / out_name
    t0 = time.time()
    try:
        gm = {}
        for line in Path(games_path).read_text(encoding='utf-8').splitlines():
            if line.strip():
                r = json.loads(line); gm[r['gameId']] = r
    except Exception:
        return {'file': obs_path, 'ok': False, 'err': 'games file missing'}
    NMAX = 0
    rows = []
    for line in Path(obs_path).read_text(encoding='utf-8').splitlines():
        if not line.strip(): continue
        r = json.loads(line); g = gm.get(r.get('gameId'))
        if not g: continue
        r['winnerSide'] = g.get('winnerSide'); r['ourClass'] = g.get('ourClass'); r['oppClass'] = g.get('oppClass')
        try: e = D.row_to_example(r)
        except Exception: e = None
        if e: rows.append(e)
    n = len(rows)
    if n == 0: return {'file': obs_path, 'ok': True, 'n': 0}
    sb = np.zeros((n, 7, 11), np.float32); fb = np.zeros((n, 7, 11), np.float32); hand = np.zeros((n, 10, 5), np.float32)
    played = np.zeros((n, 8), np.int16); hero = np.zeros((n, 19), np.float32); base20 = np.zeros((n, 20), np.float32)
    actions = np.zeros((n, 64, 3), np.int16); actLen = np.zeros(n, np.uint8); actIdx = np.zeros(n, np.uint8); value = np.zeros(n, np.uint8); foeDeck = np.zeros(n, np.int16)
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
    np.savez(out_path, sb=sb.astype(np.float16), fb=fb.astype(np.float16), hand=hand.astype(np.float16), played=played, hero=hero.astype(np.float16), base20=base20.astype(np.float16),
             actions=actions, actLen=actLen, actIdx=actIdx, value=value, foeDeck=foeDeck, bagIdx=bagIdx, bagLen=bagLen, gidh=gidh)
    return {'file': obs_path, 'out': out_name, 'ok': True, 'n': n, 'games': len({e['gid'] for e in rows}), 'sec': round(time.time()-t0, 1)}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--procs', type=int, default=8); ap.add_argument('--max-files', type=int, default=0); a = ap.parse_args()
    base = ROOT / '.tmp/v75plus-data'
    files = sorted(base.glob('obs-*.jsonl')) + sorted(base.glob('w*/obs-*.jsonl'))
    jobs = []
    for f in files:
        g = f.with_name(f.name.replace('obs-', 'games-'))
        tag = (f.parent.name + '_' if f.parent != base else '') + f.stem
        jobs.append((str(f), str(g), tag + '.npz'))
    if a.max_files: jobs = jobs[:a.max_files]
    print(f'[prepare-scale] files={len(jobs)} procs={a.procs}', flush=True)
    t0 = time.time(); out = []
    with Pool(a.procs) as pool:
        for i, r in enumerate(pool.imap_unordered(encode_chunk, jobs)):
            out.append(r)
            if (i + 1) % 4 == 0 or i + 1 == len(jobs):
                print(f'[{time.strftime("%H:%M:%S")}] {i+1}/{len(jobs)} n={sum(x.get("n",0) for x in out)} elapsed={time.time()-t0:.1f}s', flush=True)
    ok = [x for x in out if x.get('ok') and x.get('n', 0) > 0]
    tot = sum(x['n'] for x in ok); games = sum(x.get('games', 0) for x in ok)
    manifest = {'schema': 'v75-scale-compact/1', 'files': ok, 'failed': [x for x in out if not x.get('ok') or not x.get('n', 0)], 'totalExamples': tot, 'totalGames': games,
                'bytesPerExampleApprox': 1100, 'source': 'HsSim hidden greedy full-decision obs (light), 公开状态+合法动作+所选动作+胜负，truth 未读取', 'elapsedSec': round(time.time()-t0, 1)}
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'[prepare-scale] DONE files={len(ok)} examples={tot} games={games} elapsed={time.time()-t0:.1f}s', flush=True)

if __name__ == '__main__': main()