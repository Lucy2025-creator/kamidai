"""构建扩展训练集：现有 v75 examples（409 局）+ 已落盘 score-teacher v75 数据（2000 局）。
不覆盖 training/v75/data 或 training/v75/net 任何文件；词表复用 training/v75/net/vocab.json。
"""
from __future__ import annotations
import json, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[3]; sys.path.insert(0, str(ROOT))
from training.v75.net import data as D, vocab as V
SRC = ROOT / 'training/v75/data'; RAW = ROOT / '.tmp/v75-data/dataset-v75.jsonl'; OUT = Path(__file__).resolve().parent / 'data-big'
OUT.mkdir(parents=True, exist_ok=True)
old = [json.loads(x) for x in (SRC / 'examples.jsonl').read_text(encoding='utf-8').splitlines() if x.strip()]
rows = [json.loads(x) for x in RAW.read_text(encoding='utf-8').splitlines() if x.strip()]
new = []
for r in rows:
    try:
        e = D.row_to_example(r)
        if e: e['_src'] = 'v75-score-collect'; new.append(e)
    except Exception:
        pass
for e in old: e.setdefault('_src', 'v75-old')
seen = {e['gid'] for e in old}
new = [e for e in new if e['gid'] not in seen]
allx = old + new
v = V.load_vocab() if hasattr(V, 'load_vocab') else json.loads((ROOT / 'training/v75/net/vocab.json').read_text(encoding='utf-8'))
ids = set(v['idToIdx'].keys()); missing = set()
for e in allx:
    for cid, *_ in e['self']['board'] + e['foe']['board']: 
        if cid and cid not in ids: missing.add(cid)
    for h in e['self']['hand']:
        if h[0] and h[0] not in ids: missing.add(h[0])
    for cid in list(e['self']['played']) + list(e['bag']):
        if cid and cid not in ids: missing.add(cid)
    for a in e['actions']:
        for cid in a[1:]:
            if cid and cid not in ids: missing.add(cid)
tr, va = D.split_by_game(allx, 0.2)
decks = sorted({e['foeDeck'] for e in allx})
with (OUT / 'examples.jsonl').open('w', encoding='utf-8') as f:
    for e in allx: f.write(json.dumps(e, ensure_ascii=False) + '\n')
man = {'totalExamples': len(allx), 'trainExamples': len(tr), 'valExamples': len(va), 'trainGames': len({e['gid'] for e in tr}), 'valGames': len({e['gid'] for e in va}),
       'sourceCount': {'old': len(old), 'v75-score-collect': len(new)}, 'decks': decks, 'missingCardIds': len(missing), 'missingSample': sorted(missing)[:10],
       'note': '旧集(24,192例/409局，greedy+reanalysis+v73) + score-teacher 采集集(16,809例/2000局，10.56%决策抽样)；按 gameId 20% 固定划分，无同局跨集。'}
(OUT / 'manifest.json').write_text(json.dumps(man, ensure_ascii=False, indent=1), encoding='utf-8')
print(json.dumps(man, ensure_ascii=False))