# unpack.py COMPANY HOME: puts back what pack.py packed. Refuses to write over a folder that is there.
import base64, io, lzma, os, sys, tarfile
source, home = sys.argv[1:3]
for name in ('vault', 'studio', 'lab/company', 'lab/data'):
    if os.path.exists(f'{home}/{name}'): sys.exit(f'{home}/{name} is already there')
with tarfile.open(fileobj=io.BytesIO(lzma.decompress(base64.b85decode(open(source, 'rb').read())))) as tar: tar.extractall(home, filter='data')
print('unpacked')
