"""KAMIDAI v6.2 · 下载高清卡面（512x 官方渲染 → 384x WebP）
覆盖：标准环境全部卡牌 + 起始/环境/职业牌表中的卡 + 衍生 token
输出：public/v5/cardart-hd/<id>.webp 与 index.json
"""
import io
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CATALOG = os.path.join(ROOT, 'public', 'v5', 'hs', 'catalog.json')
OUT = os.path.join(ROOT, 'public', 'v5', 'cardart-hd')
PUBLIC_V5 = os.path.join(ROOT, 'public', 'v5')

STANDARD = {'CORE', 'EVENT', 'THE_LOST_CITY', 'EMERALD_DREAM', 'TIME_TRAVEL',
            'ESCAPEFROM_VIOLET_HOLD', 'CATACLYSM', 'BE'}
WIDTH = 384
QUALITY = 82


def load_catalog():
    with open(CATALOG, encoding='utf-8') as f:
        data = json.load(f)
    return data if isinstance(data, list) else data.get('cards', [])


def used_ids():
    ids = set()
    # 起始牌组 / 环境牌组里出现的卡牌
    for name in ('hs-ladder-data.js',):
        pass
    for js in ('src/v5/hs-ladder-data.js',):
        p = os.path.join(ROOT, js)
        if os.path.exists(p):
            txt = open(p, encoding='utf-8').read()
            import re
            for m in re.finditer(r'"(hs_[A-Za-z0-9_]+)"', txt):
                ids.add(m.group(1))
    env = os.path.join(ROOT, 'public', 'v5', 'hs', 'env.json')
    if os.path.exists(env):
        try:
            d = json.load(open(env, encoding='utf-8'))
            for deck in d.get('decks', []):
                for c in deck.get('cards', []) or []:
                    cid = c.get('cardId') if isinstance(c, dict) else c
                    if isinstance(cid, str):
                        ids.add(cid)
                for c in deck.get('sideboard', []) or []:
                    cid = c.get('cardId') if isinstance(c, dict) else c
                    if isinstance(cid, str):
                        ids.add(cid)
        except Exception as e:
            print('env read failed', e)
    return ids


def target_ids(cards, used):
    out = []
    for c in cards:
        cid = c.get('id') or c.get('cardId')
        if not cid:
            continue
        if c.get('set') in STANDARD or c.get('token') or cid in used:
            out.append(cid)
    return sorted(set(out))


def fetch(cid):
    dst = os.path.join(OUT, cid + '.webp')
    if os.path.exists(dst) and os.path.getsize(dst) > 4000:
        return cid, 'skip'
    url = f'https://art.hearthstonejson.com/v1/render/latest/zhCN/512x/{cid}.png'
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=45) as r:
                data = r.read()
            im = Image.open(io.BytesIO(data)).convert('RGB')
            h = round(im.height * WIDTH / im.width)
            im = im.resize((WIDTH, h), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, 'WEBP', quality=QUALITY, method=4)
            if buf.tell() < 3000:
                raise RuntimeError('too small')
            with open(dst, 'wb') as f:
                f.write(buf.getvalue())
            return cid, 'ok'
        except Exception as e:
            if attempt == 2:
                return cid, 'fail:' + str(e)[:50]
            time.sleep(1.5)


def main():
    os.makedirs(OUT, exist_ok=True)
    cards = load_catalog()
    ids = target_ids(cards, used_ids())
    print(f'targets {len(ids)}')
    done = 0
    fails = []
    with ThreadPoolExecutor(max_workers=14) as ex:
        futs = {ex.submit(fetch, cid): cid for cid in ids}
        for fut in as_completed(futs):
            cid, status = fut.result()
            done += 1
            if status.startswith('fail'):
                fails.append((cid, status))
            if done % 100 == 0:
                print(f'{done}/{len(ids)} fails={len(fails)}', flush=True)
    print(f'finished {done}, fails {len(fails)}')
    if fails:
        print(fails[:10])
    index = sorted(os.path.splitext(f)[0] for f in os.listdir(OUT) if f.endswith('.webp'))
    with open(os.path.join(OUT, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump({'count': len(index), 'width': WIDTH, 'ids': index}, f, ensure_ascii=False)
    print('index', len(index))


if __name__ == '__main__':
    main()