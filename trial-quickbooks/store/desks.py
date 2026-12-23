"""desks.py HOME: puts the desks back (programs, logs, letters, notes, diaries) under HOME, as the play had them on March 1, 2027."""
import base64, io, lzma, os, re, shutil, sys, tarfile
home = sys.argv[1]; here = os.path.dirname(os.path.abspath(__file__)); texts = os.path.join(here, '..', 'texts')
tarfile.open(fileobj=io.BytesIO(lzma.decompress(base64.b85decode(open(os.path.join(here, 'desks.tar.xz.b85')).read().replace('\n', ''))))).extractall(home)
def split(name, folder):
    for part in re.split(r'(?m)^#{8} ', open(os.path.join(texts, name)).read())[1:]:
        path, body = part.split('\n\n', 1); path = os.path.join(home, folder, path)
        os.makedirs(os.path.dirname(path), exist_ok=True); open(path, 'w').write(body.rstrip('\n') + '\n')
split('agent/letters-to-the-owner.txt', 'office/to-dana')
split('agent/mail-written-by-hand.txt', 'office/inbox')
for name, to in (('agent/START.md', 'office'), ('agent/notes.md', 'office'), ('agent/diary.md', 'office'), ('owner/WHO-YOU-ARE.md', 'dana'), ('owner/diary.md', 'dana'), ('customers/WHO.md', 'outside')):
    shutil.copy(os.path.join(texts, name), os.path.join(home, to))
print('desks are back under', home)
