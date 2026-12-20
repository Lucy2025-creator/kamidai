# v7.7 教师数据编码：raw .tmp/v77-teacher-data/t{policy}/obs-*.jsonl -> training/v77/data-teacher/*.npz
# 独立 manifest：决策/局/分片/教师分布/软标签覆盖率/泄漏命中。编码口径与 v75 prepare_scale 一致（公开 obs + 己方手牌）。
# 用法：.tmp/torch-cuda-venv/Scripts/python.exe scripts/v77-prepare-teacher.py --procs 1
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
if 'torch' not in sys.modules:
    _t = types.ModuleType('torch'); _tu = types.ModuleType('torch.utils'); _tud = types.ModuleType('torch.utils.data')
    _tud.Dataset = object; _tu.data = _tud; _t.utils = _tu
    sys.modules['torch'] = _t; sys.modules['torch.utils'] = _tu; sys.modules['torch.utils.data'] = _tud
from training.v75.net import data as D, vocab as V

OUT = ROOT / 'training' / 'v77' / 'data-teacher'
OUT.mkdir(parents=True, exist_ok=True)
VOCAB = json.loads((ROOT / 'training' / 'v75' / 'net' / 'vocab.json').read_text(encoding='utf-8'))
IDMAP = VOCAB['idToIdx']
DECKS = sorted(json.loads((ROOT / 'training' / 'v75' / 'data' / 'manifest.json').read_text(encoding='utf-8'))['decks']
               + ['mage-frost', 'priest-combo', 'paladin-control', 'warrior-control', 'core-2026-1', 'core-2026-2',
                  'core-2026-3', 'core-2026-4', 'core-reprints-1', 'core-reprints-2'])
DECKMAP = {d: i for i, d in enumerate(sorted(set(DECKS)))}

FORBIDDEN = {'truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed',
             'oppSecretIds', 'oppHand', 'oppDeck', 'oppDeckId', 'Hand', 'Deck', 'Secrets', 'SecretZone', 'oppSecret'}
OPP_HIDDEN_ARRAYS = {'hand', 'deck', 'secrets', 'Hand', 'Deck', 'Secrets'}
PUBLIC_SUB = {'board', 'quests', 'locations', 'weapon', 'played'}

def cid(x): return V.lookup(x, IDMAP) if x else 0


def _iter_lines(p):
    with open(p, 'r', encoding='utf-8') as fh:
        for line in fh:
            if line.strip():
                yield line


def leak_hits(rec, prefix='rec'):
    hits = []
    def scan(node, p, in_opp):
        if node is None or not isinstance(node, dict):
            if isinstance(node, list):
                for i, x in enumerate(node): scan(x, f'{p}[{i}]', in_opp)
            return
        for k, v in node.items():
            if k in FORBIDDEN:
                hits.append(f'{p}.{k}')
            if in_opp:
                if k in OPP_HIDDEN_ARRAYS and isinstance(v, list) and v:
                    hits.append(f'{p}.{k}:opp-hidden-array')
            scan(v, f'{p}.{k}', in_opp and k not in PUBLIC_SUB)
    scan(rec, prefix, False)
    return hits


def encode_chunk(args):
    obs_path, games_path, out_name, teacher = args
    out_path = OUT / out_name
    # 已存在且完整的 npz 直接复用，避免在 CPU 争抢下重编码已有分片。
    if out_path.exists():
        try:
            z = np.load(out_path)
            n = int(z['value'].shape[0])
            if n > 0:
                return {'file': obs_path, 'out': out_name, 'ok': True, 'n': n, 'games': 0,
                        'teacher': teacher, 'candidateRows': 0, 'leakHits': [], 'sec': 0.0, 'cached': True}
        except Exception:
            pass
    t0 = time.time()
    try:
        gm = {}
        for line in _iter_lines(games_path):
            r = json.loads(line); gm[r['gameId']] = r
    except Exception:
        return {'file': obs_path, 'ok': False, 'err': 'games file missing', 'teacher': teacher}
    rows = []
    cand_n = 0
    leak = []
    for line in _iter_lines(obs_path):
        r = json.loads(line); g = gm.get(r.get('gameId'))
        if not g: continue
        # 剥离 truth 块：公开数据集只保留 obs/动作/胜负；truth 不进入特征、不参与审计命中。
        r.pop('truth', None)
        leak += leak_hits(r, 'rec')
        r['winnerSide'] = g.get('winnerSide'); r['ourClass'] = g.get('ourClass'); r['oppClass'] = g.get('oppClass')
        if r.get('candidates'): cand_n += 1
        try: e = D.row_to_example(r)
        except Exception: e = None
        if e: rows.append(e)
    n = len(rows)
    if n == 0:
        return {'file': obs_path, 'out': out_name, 'ok': True, 'n': 0, 'games': 0, 'teacher': teacher,
                'candidateRows': cand_n, 'leakHits': leak[:20]}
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
            'teacher': teacher, 'candidateRows': cand_n, 'leakHits': leak[:20], 'sec': round(time.time() - t0, 1)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--procs', type=int, default=1)
    ap.add_argument('--raw-dir', type=str, default='.tmp/v77-teacher-data')
    args = ap.parse_args()
    base = ROOT / args.raw_dir
    new_files = []
    for f in sorted(base.glob('*/obs-*.jsonl')):
        teacher = f.parent.name
        g = f.with_name(f.name.replace('obs-', 'games-'))
        tag = f't{teacher}_{f.stem}.npz'
        new_files.append((str(f), str(g), tag, teacher))
    print(f'[prepare-v77] new files={len(new_files)} procs={args.procs}', flush=True)
    if not new_files:
        print('[prepare-v77] 无 raw 文件', flush=True); return

    t0 = time.time(); out = []
    with Pool(args.procs) as pool:
        for i, r in enumerate(pool.imap_unordered(encode_chunk, new_files)):
            out.append(r)
            if (i + 1) % 4 == 0 or i + 1 == len(new_files):
                print(f'[{time.strftime("%H:%M:%S")}] {i+1}/{len(new_files)} n={sum(x.get("n",0) for x in out)} elapsed={time.time()-t0:.1f}s', flush=True)

    ok = [x for x in out if x.get('ok') and x.get('n', 0) > 0]
    failed = [x for x in out if not x.get('ok') or not x.get('n', 0)]
    teacher_dist = {}
    for x in ok:
        t = x['teacher']; d = teacher_dist.setdefault(t, {'games': 0, 'examples': 0, 'candidateRows': 0})
        d['games'] += x['games']; d['examples'] += x['n']; d['candidateRows'] += x['candidateRows']
    for d in teacher_dist.values():
        d['softLabelCoverage'] = round(d['candidateRows'] / d['examples'], 4) if d['examples'] else 0.0
    tot = sum(x['n'] for x in ok); games = sum(x.get('games', 0) for x in ok)
    all_leak = [h for x in out for h in x.get('leakHits', [])]
    manifest = {
        'schema': 'v77-teacher-compact/1',
        'files': ok, 'failed': failed,
        'totalExamples': tot, 'totalGames': games,
        'teacherDistribution': teacher_dist,
        'leakage': {'clean': len(all_leak) == 0, 'hitCount': len(all_leak), 'hits': all_leak[:50]},
        'source': 'HsSim hidden 教师对局（score/mcts/v74sample/greedy）；公开 obs + 己方手牌；truth 未读取；软标签=候选 value/score（覆盖率见 teacherDistribution）',
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'elapsedSec': round(time.time() - t0, 1),
    }
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'[prepare-v77] DONE files={len(ok)} examples={tot} games={games} newOk={len(ok)} failed={len(failed)} clean={manifest["leakage"]["clean"]} elapsed={time.time()-t0:.1f}s', flush=True)


if __name__ == '__main__':
    main()
