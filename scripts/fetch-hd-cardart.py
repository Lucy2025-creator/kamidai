"""KAMIDAI v6.4 · 下载高清卡面（512x 官方渲染 → 512x WebP q82）
覆盖：标准环境全部卡牌 + 起始/环境/职业牌表中的卡 + 全部衍生 token
输出：public/v5/cardart-hd/hs_<lower id>.webp 与 index.json

v6.4 关键修复：文件名统一为 `hs_<小写 id>.webp`，与运行时 faceUrlHdOf() 生成
的 URL 完全一致（此前存成原始大小写 `<ID>.webp`，运行时 404 → 全部回退 128px
小图 → 全站卡面发糊）。宽度 384 → 512，HiDPI 屏也保持锐利。
"""
import io
import json
import os
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CATALOG = os.path.join(ROOT, 'public', 'v5', 'hs', 'catalog.json')
OUT = os.path.join(ROOT, 'public', 'v5', 'cardart-hd')
CARDART = os.path.join(ROOT, 'public', 'v5', 'cardart')
PUBLIC_V5 = os.path.join(ROOT, 'public', 'v5')

STANDARD = {'CORE', 'EVENT', 'THE_LOST_CITY', 'EMERALD_DREAM', 'TIME_TRAVEL',
            'ESCAPEFROM_VIOLET_HOLD', 'CATACLYSM', 'BE'}
WIDTH = 512
QUALITY = 82


def load_catalog():
    with open(CATALOG, encoding='utf-8') as f:
        data = json.load(f)
    return data if isinstance(data, list) else data.get('cards', [])


def norm(cid):
    """catalog 原始 id（如 RLK_025）→ V5 规范 id（hs_rlk_025）"""
    c = str(cid).strip()
    if c.lower().startswith('hs_'):
        c = c[3:]
    return 'hs_' + c.lower()


def raw_id_of(v5id):
    """V5 规范 id（hs_rlk_025）→ hearthstonejson 原始 id（RLK_025）。
    catalog 里有权威大小写；找不到（纯 token）时退回全大写。"""
    return v5id[3:].upper()


def used_v5_ids(catalog):
    ids = set()
    # 1) 标准环境全部卡牌
    for c in catalog:
        if c.get('set') in STANDARD:
            ids.add(norm(c.get('id') or c.get('cardId') or ''))
    # 2) 起始牌组 / 天梯环境牌组 / 职业牌表里用到的卡（可能是狂野）
    p = os.path.join(ROOT, 'src', 'v5', 'hs-ladder-data.js')
    if os.path.exists(p):
        txt = open(p, encoding='utf-8').read()
        for m in re.finditer(r'"(hs_[A-Za-z0-9_]+)"', txt):
            ids.add(m.group(1).lower())
    for js in ('public/v5/hs/env.json', 'public/v5/hs/pro-decks.json'):
        fp = os.path.join(ROOT, js)
        if not os.path.exists(fp):
            continue
        try:
            d = json.load(open(fp, encoding='utf-8'))
            decks = d.get('decks', []) if isinstance(d, dict) else (d if isinstance(d, list) else [])
            for deck in decks:
                for key in ('cards', 'sideboard'):
                    for c in (deck.get(key) or []) if isinstance(deck, dict) else []:
                        cid = c.get('cardId') if isinstance(c, dict) else c
                        if isinstance(cid, str) and cid.lower().startswith('hs_'):
                            ids.add(cid.lower())
        except Exception as e:
            print('env read failed', js, e)
    # 3) 全部衍生 token（public/v5/cardart 里存在、但不在 catalog 中的 id）
    cat_ids = {norm(c.get('id') or c.get('cardId') or '') for c in catalog}
    if os.path.isdir(CARDART):
        for f in os.listdir(CARDART):
            if f.endswith('.webp'):
                vid = f[:-5].lower()
                if vid.startswith('hs_') and vid not in cat_ids:
                    ids.add(vid)
    ids.discard('hs_')
    return sorted(ids)


def migrate_old_names():
    """把旧版 `<RAW>.webp` 改名为新规范 `hs_<lower>.webp`（若仍够清晰则保留，否则交给重新下载）。"""
    if not os.path.isdir(OUT):
        return
    for f in os.listdir(OUT):
        if not f.endswith('.webp'):
            continue
        low = f.lower()
        if low.startswith('hs_'):
            new = low
        else:
            new = 'hs_' + low
        if new == f:
            continue
        src = os.path.join(OUT, f)
        dst = os.path.join(OUT, new)
        try:
            if not os.path.exists(dst):
                os.replace(src, dst)
            else:
                os.remove(src)
        except Exception as e:
            print('migrate failed', f, e)


def good_enough(dst):
    try:
        if os.path.getsize(dst) < 6000:
            return False
        with Image.open(dst) as im:
            return im.width >= WIDTH
    except Exception:
        return False


def fetch(v5id, raw_hint=None):
    dst = os.path.join(OUT, v5id + '.webp')
    if good_enough(dst):
        return v5id, 'skip'
    cands = []
    if raw_hint:
        cands.append(raw_hint)
    cands.append(v5id[3:].upper())
    cands = list(dict.fromkeys(cands))
    last = ''
    for raw in cands:
        url = f'https://art.hearthstonejson.com/v1/render/latest/zhCN/512x/{raw}.png'
        for attempt in range(2):
            try:
                with urllib.request.urlopen(url, timeout=45) as r:
                    data = r.read()
                im = Image.open(io.BytesIO(data)).convert('RGB')
                if im.width != WIDTH:
                    h = round(im.height * WIDTH / im.width)
                    im = im.resize((WIDTH, h), Image.LANCZOS)
                buf = io.BytesIO()
                im.save(buf, 'WEBP', quality=QUALITY, method=4)
                if buf.tell() < 3000:
                    raise RuntimeError('too small')
                tmp = dst + '.part'
                with open(tmp, 'wb') as f:
                    f.write(buf.getvalue())
                os.replace(tmp, dst)
                return v5id, 'ok'
            except Exception as e:
                last = str(e)[:60]
                time.sleep(1.2)
    return v5id, 'fail:' + last


def load_all_raw_map():
    """权威 raw id 映射：data/hearthstone/cards.all.zhCN.json（含全部衍生 token，保留原始大小写如 AT_005t）"""
    m = {}
    p = os.path.join(ROOT, 'data', 'hearthstone', 'cards.all.zhCN.json')
    if os.path.exists(p):
        try:
            for c in json.load(open(p, encoding='utf-8')):
                cid = c.get('id')
                if cid:
                    m['hs_' + str(cid).lower()] = str(cid)
        except Exception as e:
            print('all cards read failed', e)
    return m


def main():
    os.makedirs(OUT, exist_ok=True)
    migrate_old_names()
    catalog = load_catalog()
    raw_map = load_all_raw_map()
    for c in catalog:
        raw_map.setdefault(norm(c.get('id') or c.get('cardId') or ''), str(c.get('id') or c.get('cardId') or ''))
    ids = used_v5_ids(catalog)
    print(f'targets {len(ids)}')
    done = 0
    fails = []
    with ThreadPoolExecutor(max_workers=14) as ex:
        futs = {ex.submit(fetch, vid, raw_map.get(vid)): vid for vid in ids}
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
    if fails and '--strict' in sys.argv:
        sys.exit(1)


if __name__ == '__main__':
    main()