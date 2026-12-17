"""Append web assets and classes.dex to an APK built by aapt2 (forward-slash zip names).

Usage: python apk-add-files.py <unsigned.apk> <assets-root> <classes.dex>
- every file under <assets-root> is added as assets/<relative path> (e.g. assets/www/index.html)
- the dex file is added at the archive root as classes.dex
This avoids aapt2's Windows backslash asset paths and jar-based additions.
"""
import os
import sys
import zipfile

apk, assets_root, dex = sys.argv[1], sys.argv[2], sys.argv[3]
count = 0
with zipfile.ZipFile(apk, 'a', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk(assets_root):
        dirs.sort()
        for name in sorted(files):
            full = os.path.join(root, name)
            rel = os.path.relpath(full, assets_root).replace(os.sep, '/')
            arc = 'assets/' + rel
            z.write(full, arc)
            count += 1
    z.write(dex, 'classes.dex')
print('added', count, 'assets + classes.dex ->', apk)
