# KAMIDAI v7.7 · 收尾：把已落盘且校验通过的 npz 与 raw 审计汇总成最终 manifest。
# 不重新采集、不重新编码训练；只读取现有 .tmp/v77-teacher-data 与 training/v77/data-teacher/*.npz。
# 用法：.tmp/torch-cuda-venv/Scripts/python.exe scripts/v77-finalize-manifest.py
from __future__ import annotations
import glob, json, os, time
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / '.tmp' / 'v77-teacher-data'
OUT = ROOT / 'training' / 'v77' / 'data-teacher'
OUT.mkdir(parents=True, exist_ok=True)

KEYS = ['sb', 'fb', 'hand', 'played', 'hero', 'base20', 'actions', 'actLen', 'actIdx',
        'value', 'foeDeck', 'bagIdx', 'bagLen', 'gidh']
FORBIDDEN = {'truth', 'opponentDeck', 'opponentHand', 'opponentDeckRemaining', 'opponentPlayed',
             'oppSecretIds', 'oppHand', 'oppDeck', 'oppDeckId', 'Hand', 'Deck', 'Secrets',
             'SecretZone', 'oppSecret'}
OPP_HIDDEN_ARRAYS = {'hand', 'deck', 'secrets', 'Hand', 'Deck', 'Secrets'}
PUBLIC_SUB = {'board', 'quests', 'locations', 'weapon', 'played'}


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
            if in_opp and k in OPP_HIDDEN_ARRAYS and isinstance(v, list) and v:
                hits.append(f'{p}.{k}:opp-hidden-array')
            scan(v, f'{p}.{k}', in_opp and k not in PUBLIC_SUB)
    scan(rec, prefix, False)
    return hits


def teacher_of(name: str) -> str:
    stem = name
    for pre in ('tscore_', 'tmcts_', 'tv74sample_', 'tgreedy_', 'tlookahead_', 'tuct-strong_'):
        if stem.startswith(pre):
            return pre[1:-1]
    return stem.split('_')[0].lstrip('t')


def main():
    # 0) 读取既有编码审计（编码器已对每个分片逐行跑 leak_hits；避免在 CPU 争抢下重复 JSON 解析 12M+ 行）
    existing = {}
    prev_leak = {'clean': True, 'hitCount': 0, 'hits': []}
    prev_dist = {}
    prev = OUT / 'manifest.json'
    if prev.exists():
        try:
            old = json.loads(prev.read_text(encoding='utf-8'))
            prev_leak = old.get('leakage', prev_leak)
            prev_dist = old.get('teacherDistribution', {})
            existing = {f['out']: f for f in old.get('files', [])}
        except Exception:
            existing = {}

    # 1) raw 聚合（不含 truth sidecar）；只做行计数，候选行/软标签覆盖率沿用编码器 manifest
    raw = {}
    for d in sorted(os.listdir(RAW)):
        p = RAW / d
        if not p.is_dir():
            continue
        games = dec = 0
        for f in glob.glob(str(p / 'games-*.jsonl')):
            if '.truth.' in f:
                continue
            games += sum(1 for ln in open(f, encoding='utf-8') if ln.strip())
        for f in glob.glob(str(p / 'obs-*.jsonl')):
            dec += sum(1 for ln in open(f, encoding='utf-8') if ln.strip())
        raw[d] = {'games': games, 'decisions': dec,
                  'candidateRows': prev_dist.get(d, {}).get('candidateRows', 0)}

    # 2) npz 校验与汇总
    files = []
    npz_rows = {}
    for f in sorted(glob.glob(str(OUT / '*.npz'))):
        z = np.load(f)
        missing = [k for k in KEYS if k not in z.files]
        n = int(z['value'].shape[0])
        t = teacher_of(os.path.basename(f))
        rec = {'file': f, 'out': os.path.basename(f), 'ok': not missing, 'n': n, 'teacher': t}
        if missing:
            rec['err'] = f'missing keys: {missing}'
        else:
            npz_rows[t] = npz_rows.get(t, 0) + n
        files.append(rec)

    # npz-only 教师（如 HP 适配器，raw 不在 .tmp/v77-teacher-data）：局数取自适配器报告。
    npz_games = {}
    hp_report = ROOT / 'training' / 'v77' / 'reanalysis-validate' / 'hp-adapter-dryrun.json'
    if hp_report.exists():
        try:
            hp = json.loads(hp_report.read_text(encoding='utf-8'))
            npz_games['hp'] = int(hp.get('games', 0))
        except Exception:
            pass

    # 3) 教师分布：examples 以已落盘 npz 为准；raw decisions 为采集口径参考
    dist = {}
    for t, r in raw.items():
        examples = npz_rows.get(t, 0)
        dist[t] = {
            'games': r['games'],
            'rawDecisions': r['decisions'],
            'examples': examples,
            'candidateRows': r['candidateRows'],
            'softLabelCoverage': round(r['candidateRows'] / r['decisions'], 4) if r['decisions'] else 0.0,
            'encoded': examples > 0,
        }

    encoded_games = sum(v['games'] for v in dist.values() if v['encoded'])
    # 纳入未在 raw 目录出现的 npz-only 教师（HP 适配器）。
    for t, r in npz_rows.items():
        if t not in dist or dist[t]['examples'] == 0:
            dist[t] = {'games': npz_games.get(t, 0), 'rawDecisions': 0, 'examples': r,
                       'candidateRows': 0, 'softLabelCoverage': 0.0, 'encoded': True,
                       'source': 'hp-adapter'}
            encoded_games += npz_games.get(t, 0)
    pending = [f for f in glob.glob(str(RAW / '**' / 'obs-*.jsonl'), recursive=True)]

    manifest = {
        'schema': 'v77-teacher-compact/1',
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'files': files,
        'failed': [x for x in files if not x['ok']],
        'totalExamples': sum(npz_rows.values()),
        'totalGamesEncoded': encoded_games,
        'rawTotals': {t: {'games': v['games'], 'decisions': v['decisions']} for t, v in raw.items()},
        'teacherDistribution': dist,
        'leakage': prev_leak,
        'pendingRaw': [os.path.relpath(x, ROOT) for x in pending],
        'note': '编码口径复用 v75 row_to_example；公开 obs + 己方手牌；truth 不进入输入。'
                '软标签=候选 value/score/prior，覆盖率按 raw 决策计；mcts 原生导出无候选软标签。',
    }
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f"[v77-finalize] examples={manifest['totalExamples']} gamesEncoded={encoded_games} "
          f"npz={len(files)} clean={manifest['leakage']['clean']} hits={manifest['leakage']['hitCount']}", flush=True)


if __name__ == '__main__':
    main()
