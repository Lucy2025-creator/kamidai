# -*- coding: utf-8 -*-
"""Download Hearthstone card renders (zhCN 128x) and pack them locally as WebP.
Usage: python scripts/fetch-cardart.py [limit]
"""
import io, json, os, sys, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor, as_completed
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIST = os.path.join(ROOT, '.tmp', 'cardart-list.json')
OUT = os.path.join(ROOT, 'public', 'v5', 'cardart')
MISS = os.path.join(ROOT, '.tmp', 'cardart-missing.json')
PROXY = 'http://127.0.0.1:7897'
opener = urllib.request.build_opener(urllib.request.ProxyHandler({'http': PROXY, 'https': PROXY}))
opener.addheaders = [('User-Agent', 'Mozilla/5.0 (KAMIDAI cardart packer)')]

os.makedirs(OUT, exist_ok=True)
items = json.load(open(LIST, encoding='utf-8'))
if len(sys.argv) > 1 and sys.argv[1] == '--sample':
    items = dict(list(items.items())[:24])
    os.makedirs(os.path.join(ROOT, '.tmp', 'cardart-sample'), exist_ok=True)


def fetch_one(pair):
    cid, hs_id = pair
    out = os.path.join(OUT, cid + '.webp')
    if os.path.exists(out) and os.path.getsize(out) > 500:
        return (cid, 'skip', os.path.getsize(out))
    last = ''
    for attempt in range(3):
        try:
            raw = None
            for sz in ('128x', '256x', '512x'):
                u = 'https://art.hearthstonejson.com/v1/render/latest/zhCN/%s/%s.png' % (sz, hs_id)
                try:
                    with opener.open(u, timeout=25) as r:
                        raw = r.read()
                    break
                except urllib.error.HTTPError as e:
                    if e.code != 404:
                        raise
            if raw is None:
                return (cid, '404', 0)
            im = Image.open(io.BytesIO(raw)).convert('RGB')
            w = 128
            h = int(round(im.height * w / im.width))
            if im.size != (w, h):
                im = im.resize((w, h), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, 'WEBP', quality=62, method=4)
            with open(out, 'wb') as f:
                f.write(buf.getvalue())
            return (cid, 'ok', len(buf.getvalue()))
        except Exception as e:
            last = type(e).__name__
        time.sleep(0.5 * (attempt + 1))
    return (cid, 'err:' + last, 0)


def main():
    if '--sample' in sys.argv:
        global OUT
        OUT = os.path.join(ROOT, '.tmp', 'cardart-sample')
    t0 = time.time()
    ok = skip = miss = err = total_bytes = 0
    missing = []
    errs = []
    with ThreadPoolExecutor(max_workers=int(os.environ.get('ART_WORKERS', '18'))) as ex:
        futs = [ex.submit(fetch_one, kv) for kv in items.items()]
        for i, fut in enumerate(as_completed(futs)):
            cid, st, sz = fut.result()
            if st == 'ok':
                ok += 1; total_bytes += sz
            elif st == 'skip':
                skip += 1
            elif st == '404':
                miss += 1; missing.append(cid)
            else:
                err += 1; errs.append((cid, st))
            if (i + 1) % 500 == 0:
                el = time.time() - t0
                print('progress %d/%d ok=%d skip=%d 404=%d err=%d %.1f MB %.1fs' % (i + 1, len(items), ok, skip, miss, err, total_bytes / 1048576, el), flush=True)
    print('DONE ok=%d skip=%d missing=%d err=%d bytes=%.1fMB time=%.1fs' % (ok, skip, miss, err, total_bytes / 1048576, time.time() - t0))
    if errs:
        print('errors sample:', errs[:10])
    if not ('--sample' in sys.argv):
        json.dump({'missing': sorted(missing), 'errors': errs}, open(MISS, 'w', encoding='utf-8'), ensure_ascii=False)


if __name__ == '__main__':
    main()