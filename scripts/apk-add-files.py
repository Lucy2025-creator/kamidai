"""Append web assets and classes.dex to an APK built by aapt2 (forward-slash zip names).

Usage: python apk-add-files.py <unsigned.apk> <assets-root> <dex-file-or-dir>
- every file under <assets-root> is added as assets/<relative path> (e.g. assets/www/index.html)
- dex is added at the archive root as classes.dex (and classes2.dex ... if <dex> is a directory)
This avoids aapt2's Windows backslash asset paths and jar-based additions.
"""
import glob
import os
import sys
import zipfile

apk, assets_root, dex = sys.argv[1], sys.argv[2], sys.argv[3]
count = 0
if os.path.isdir(dex):
    dex_files = sorted(glob.glob(os.path.join(dex, 'classes*.dex')))
else:
    dex_files = [dex]
with zipfile.ZipFile(apk, 'a', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk(assets_root):
        dirs.sort()
        for name in sorted(files):
            full = os.path.join(root, name)
            rel = os.path.relpath(full, assets_root).replace(os.sep, '/')
            arc = 'assets/' + rel
            z.write(full, arc)
            count += 1
    for i, df in enumerate(dex_files):
        z.write(df, 'classes.dex' if i == 0 else 'classes%d.dex' % (i + 1))
print('added', count, 'assets +', len(dex_files), 'dex ->', apk)
