"""Zip the contents of a directory using forward-slash entry names (portable for web deploy)."""
import os
import sys
import zipfile

src, out = sys.argv[1], sys.argv[2]
if os.path.exists(out):
    os.remove(out)
count = 0
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk(src):
        dirs.sort()
        for name in sorted(files):
            full = os.path.join(root, name)
            arc = os.path.relpath(full, src).replace(os.sep, '/')
            if arc.startswith('..'):
                continue
            z.write(full, arc)
            count += 1
print('zipped', count, 'files ->', out)
