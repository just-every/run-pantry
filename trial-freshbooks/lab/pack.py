# pack.py OUT: the players' folders, the true record, the makers and the mailboxes, as one text file.
import base64, io, lzma, os, sys, tarfile
home = os.path.expanduser('~'); buf = io.BytesIO()
SKIP = ('/guide', '/x.png', '/customers/marcus', '/customers/priya', '/__pycache__', '/work/pdf', '/work/test-args.json', '/work/test-config.json', '/work/preview.json', '/work/stage.json', '/work/inspect.json', '/work/aging.json', '/work/args.json')
with tarfile.open(fileobj=buf, mode='w') as tar:
    for source, name in (('vault', 'vault'), ('studio', 'studio'), ('lab/company', 'lab/company'), ('lab/data/mail', 'lab/data/mail')):
        tar.add(f'{home}/{source}', name, filter=lambda i: None if i.name.endswith(SKIP) or i.name.startswith('lab/data/mail/') and 'larkspur' not in i.name else i)
text = base64.b85encode(lzma.compress(buf.getvalue(), preset=9 | lzma.PRESET_EXTREME))
open(sys.argv[1], 'wb').write(text); print(len(text))
