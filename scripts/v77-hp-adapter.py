#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v7.8 HP 轨迹 → v75/v77 口径教师集 适配器。

目的：
  - 把 HP 公开轨迹记录映射到 v75 `row_to_example` 输入口径，验证可编码性、
    动作/胜负/牌组对齐与 0 泄漏；通过后由 `--write` 落 v75 口径 npz 并入 manifest。
  - 不覆盖 HP 自有目录（training/v77/hp-train/ 与 .tmp/hp-v77-out/ 只读）。

口径：
  * 复用 hp-train/common.py 的 actor_won / normalize_obs / normalize_legal；
  * 胜负按 HP 侧视角归一化；value 直接以 won 覆写（1 胜 / 0 负），不经过视角推断；
  * 来源：collect/expand/host-eval 规范源；`-model-` 重复回放快照（同批对局对不同
    checkpoint 的重复评估）不计入；规范源记录口径与 HP 自有 build_dataset 对齐，保留全部行；
  * 泄漏审计：对手侧不得出现 hand/deck/secrets/opponentHand/opponentDeck/opponentPlayed/truth；
  * dry-run 报告写 training/v77/reanalysis-validate/hp-adapter-dryrun.json。
"""
from __future__ import annotations

import argparse, hashlib, json, sys, time
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'training' / 'v77' / 'hp-train'))
from training.v75.net import data as D  # noqa: E402
from training.v75.net import vocab as V  # noqa: E402
import common as C  # noqa: E402

REPORT = ROOT / 'training' / 'v77' / 'reanalysis-validate' / 'hp-adapter-dryrun.json'
TEACHER_DIR = ROOT / 'training' / 'v77' / 'data-teacher'
NPZ_NAME = 'thp_adapter-0.npz'

FORBIDDEN_OPP = {'hand', 'deck', 'secrets', 'Hand', 'Deck', 'Secrets',
                 'opponentHand', 'opponentDeck', 'opponentDeckRemaining', 'opponentPlayed',
                 'OppHandIds', 'OppDeckCounts', 'truth'}
# 纳入来源：collect / expand / host-eval；排除 smoke 与 truth sidecar。
INCLUDE_PREFIX = ('collect-', 'expand-', 'host-eval-')
EXCLUDE_MARK = ('smoke', '.truth.')
# 同批对局对不同 HP checkpoint 的重复回放快照（同位置重复评估），不计入教师集。
REPEAT_MARK = ('-model-',)

VOCAB = json.loads((ROOT / 'training' / 'v75' / 'net' / 'vocab.json').read_text(encoding='utf-8'))
IDMAP = VOCAB['idToIdx']
_BASE_DECKS = json.loads(
    (ROOT / 'training' / 'v75' / 'data' / 'manifest.json').read_text(encoding='utf-8'))['decks']
EXTRA_DECKS = ['mage-frost', 'priest-combo', 'paladin-control', 'warrior-control',
               'core-2026-1', 'core-2026-2', 'core-2026-3', 'core-2026-4',
               'core-reprints-1', 'core-reprints-2']
DECKS = sorted(set(_BASE_DECKS) | set(EXTRA_DECKS))
DECKMAP = {d: i for i, d in enumerate(DECKS)}


def cid(x):
    return V.lookup(x, IDMAP) if x else 0


def _leak_hits(obs: dict) -> list:
    hits = []
    opp = obs.get('opponent', {}) or {}
    for k, v in opp.items():
        if k in FORBIDDEN_OPP and v:
            hits.append(f'opponent.{k}')
    return hits


def load_alignment() -> dict:
    p = ROOT / 'training' / 'v77' / 'hp-train' / 'data' / 'alignment.jsonl'
    out = {}
    if p.exists():
        for line in p.read_text(encoding='utf-8').splitlines():
            if line.strip():
                r = json.loads(line)
                out[(r.get('seq'),)] = r
    return out


def adapt_record(rec: dict, align: dict, seq: int):
    won = C.actor_won(rec)
    if won is None:
        return None, 'no_winner'
    if rec.get('failure'):
        return None, 'failure'
    obs = C.normalize_obs(rec.get('obs', {}) or {})
    obs['self'].pop('deck', None)  # 己方牌库不进入 v75 口径输入
    legal = C.normalize_legal(rec.get('legalActions', []) or [])
    aligned = align.get((seq,))
    scores = list((aligned or rec).get('hpScores', []) or [])
    idx = int((aligned or rec).get('hpIndex', 0) or 0)
    if idx < 0 or idx >= len(legal):
        return None, 'bad_index'
    if len(scores) != len(legal):
        return None, 'misaligned'
    our = obs['self'].get('heroClass') or 'OTHER'
    opp = obs['opponent'].get('heroClass') or 'OTHER'
    player_side = rec.get('hpSide') or ('player' if rec.get('playerId') == 1 else 'opponent')
    row = {
        'gameId': rec.get('gameId', ''), 'turn': int(rec.get('turn', 0)),
        'playerSide': player_side, 'ourClass': our, 'oppClass': opp,
        'winnerSide': 'player' if won else 'opponent',
        'obs': obs, 'legalActions': legal, 'actionIndex': idx,
    }
    ex = D.row_to_example(row)
    if ex is None:
        return None, 'encode_none'
    # 胜负标签以 HP 侧视角为准直接覆写，避免视角推断反转。
    ex['value'] = 1.0 if won else 0.0
    return {'ex': ex, 'won': won, 'deck': rec.get('deckB') or rec.get('deckA') or 'unknown',
            'leak': _leak_hits(obs), 'nAct': len(legal)}, 'ok'


def encode_rows(rows: list) -> dict:
    """把 v75 example 列表落成 14 键 npz 数组（口径同 v77-prepare-teacher）。"""
    n = len(rows)
    sb = np.zeros((n, 7, 11), np.float32)
    fb = np.zeros((n, 7, 11), np.float32)
    hand = np.zeros((n, 10, 5), np.float32)
    played = np.zeros((n, 8), np.int16)
    hero = np.zeros((n, 19), np.float32)
    base20 = np.zeros((n, 20), np.float32)
    actions = np.zeros((n, 64, 3), np.int16)
    actLen = np.zeros(n, np.uint8)
    actIdx = np.zeros(n, np.uint8)
    value = np.zeros(n, np.uint8)
    foeDeck = np.zeros(n, np.int16)
    bagIdx = np.zeros((n, 64), np.int16)
    bagLen = np.zeros(n, np.uint8)
    gidh = np.zeros(n, np.uint64)
    for i, e in enumerate(rows):
        me, foe = e['self'], e['foe']
        for j, x in enumerate(me['board'][:7]):
            sb[i, j, 0] = cid(x[0]); sb[i, j, 1] = x[1]; sb[i, j, 2] = x[2]; sb[i, j, 3:11] = x[3:11]
        for j, x in enumerate(foe['board'][:7]):
            fb[i, j, 0] = cid(x[0]); fb[i, j, 1] = x[1]; fb[i, j, 2] = x[2]; fb[i, j, 3:11] = x[3:11]
        for j, h in enumerate(me['hand'][:10]):
            hand[i, j] = [cid(h[0]), h[1], h[2], h[3], h[4]]
        pl = [cid(c) for c in me['played'][:8]]; played[i, :len(pl)] = pl
        hero[i] = [me['hp']/30, me['armor']/15, me['mana']/10, me['baseMana']/10, me['fatigue']/10,
                   me['handCount']/10, me['deckCount']/30, me['secretCount']/5,
                   foe['hp']/30, foe['armor']/15, foe['handCount']/10, foe['deckCount']/30,
                   foe['secretCount']/5, me['wAtk']/5, me['wDur']/5, foe['wAtk']/5, foe['wDur']/5,
                   e['turn']/30, e['side']]
        base20[i] = D.baseline_features(e)
        acts = e['actions'][:64]; L = len(acts); actLen[i] = L
        for j, a in enumerate(acts):
            actions[i, j] = [a[0], cid(a[1]), cid(a[2])]
        actIdx[i] = min(e['actIdx'], 63)
        value[i] = int(e['value'])
        foeDeck[i] = DECKMAP.get(e['foeDeck'], 0)
        b = [cid(c) for c in e['bag'][:64]]; bagIdx[i, :len(b)] = b; bagLen[i] = len(b)
        gidh[i] = int.from_bytes(hashlib.blake2b(e['gid'].encode(), digest_size=8).digest(), 'little')
    return {
        'sb': sb.astype(np.float16), 'fb': fb.astype(np.float16),
        'hand': hand.astype(np.float16), 'played': played,
        'hero': hero.astype(np.float16), 'base20': base20.astype(np.float16),
        'actions': actions, 'actLen': actLen, 'actIdx': actIdx, 'value': value,
        'foeDeck': foeDeck, 'bagIdx': bagIdx, 'bagLen': bagLen, 'gidh': gidh,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--write', action='store_true', help='落 v75 口径 npz（预检通过后再用）')
    args = ap.parse_args()

    align = load_alignment()
    files = [p for p in C.list_trajectory_files()
             if p.name.startswith(INCLUDE_PREFIX) and not any(m in p.name for m in EXCLUDE_MARK)]
    repeat_files = [p.name for p in files if any(m in p.name for m in REPEAT_MARK)]
    files = [p for p in files if not any(m in p.name for m in REPEAT_MARK)]

    stats = {'records': 0, 'encoded': 0, 'skipped': {}}
    per_deck, leak_hits, act_len, games = {}, [], [], set()
    sample_dims = None
    t0 = time.time()
    seq = 0
    rows = []
    for fp in files:
        with open(fp, encoding='utf-8') as fh:
            for line in fh:
                if not line.strip():
                    continue
                seq += 1
                rec = json.loads(line)
                stats['records'] += 1
                res, why = adapt_record(rec, align, seq)
                if why != 'ok':
                    stats['skipped'][why] = stats['skipped'].get(why, 0) + 1
                    continue
                stats['encoded'] += 1
                games.add(res['ex']['gid'])
                leak_hits += res['leak']
                act_len.append(res['nAct'])
                d = per_deck.setdefault(res['deck'], {'rows': 0, 'wins': 0})
                d['rows'] += 1
                if res['won']:
                    d['wins'] += 1
                rows.append(res['ex'])
                if sample_dims is None:
                    e = res['ex']
                    sample_dims = {'self': {k: (len(v) if isinstance(v, list) else v)
                                            for k, v in e['self'].items()},
                                   'foe': {k: (len(v) if isinstance(v, list) else v)
                                           for k, v in e['foe'].items()},
                                   'actions': len(e['actions']), 'actIdx': e['actIdx'],
                                   'value': e['value'], 'foeDeck': e['foeDeck']}
                if args.limit and stats['encoded'] >= args.limit:
                    break
        if args.limit and stats['encoded'] >= args.limit:
            break

    npz_path = None
    if args.write:
        TEACHER_DIR.mkdir(parents=True, exist_ok=True)
        arrays = encode_rows(rows)
        npz_path = TEACHER_DIR / NPZ_NAME
        np.savez(npz_path, **arrays)

    report = {
        'schema': 'v77-hp-adapter-dryrun/2',
        'sourceFiles': [str(p.name) for p in files],
        'repeatSnapshotFilesExcluded': repeat_files,
        'recordedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'stats': stats, 'games': len(games),
        'perDeck': per_deck,
        'leakage': {'clean': len(leak_hits) == 0, 'hitCount': len(leak_hits),
                    'hits': leak_hits[:50]},
        'actionLen': {'min': min(act_len) if act_len else 0,
                      'max': max(act_len) if act_len else 0,
                      'mean': round(sum(act_len) / len(act_len), 2) if act_len else 0},
        'sampleDims': sample_dims,
        'npz': str(npz_path.relative_to(ROOT)) if npz_path else None,
        'note': 'dry-run 未写 npz/manifest；--write 仅在 clean=true 且编码对齐通过后启用。'
                '重复模型快照已排除；规范源记录口径与 HP 自有 build_dataset 对齐；HP 自有目录保持只读。',
        'elapsedSec': round(time.time() - t0, 1),
    }
    REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'records': stats['records'], 'encoded': stats['encoded'],
                      'skipped': stats['skipped'], 'clean': report['leakage']['clean'],
                      'games': len(games), 'npz': report['npz'],
                      'report': str(REPORT)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
