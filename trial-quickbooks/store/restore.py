"""restore.py PLAY-FOLDER [STORE-TEXT-FOLDER]: puts the rows back into a store that server.mjs has just made and was stopped again."""
import base64, glob, io, json, lzma, os, shutil, sqlite3, sys, tarfile
play = sys.argv[1]; here = sys.argv[2] if len(sys.argv) > 2 else os.path.dirname(os.path.abspath(__file__))
get = lambda n: lzma.decompress(base64.b85decode(open(os.path.join(here, n)).read().replace('\n', '')))
db = max(glob.glob(play + '/store/d1/*/*.sqlite'), key=os.path.getsize)
c = sqlite3.connect(db); c.execute('PRAGMA foreign_keys=OFF')
triggers = c.execute("SELECT name, sql FROM sqlite_master WHERE type='trigger'").fetchall()
for n, _ in triggers: c.execute(f'DROP TRIGGER "{n}"')
for t, d in json.loads(get('rows.json.xz.b85')).items():
    c.execute(f'DELETE FROM "{t}"')
    names = ','.join(f'"{x}"' for x in d['cols'])
    stored = {r[1] for r in c.execute(f'PRAGMA table_xinfo("{t}")') if r[6] == 0}
    keep = [i for i, x in enumerate(d['cols']) if x in stored]
    names = ','.join('"' + d['cols'][i] + '"' for i in keep)
    c.executemany(f'INSERT INTO "{t}" ({names}) VALUES ({",".join("?" * len(keep))})', [[bytes.fromhex(r[i]['hex']) if isinstance(r[i], dict) else r[i] for i in keep] for r in d['rows']])
for _, sql in triggers: c.execute(sql)
c.commit(); c.close()
shutil.rmtree(play + '/store/r2', ignore_errors=True)
tarfile.open(fileobj=io.BytesIO(get('files.tar.xz.b85'))).extractall(play + '/store')
state = json.load(open(play + '/state.json')); state.update(json.load(open(os.path.join(here, 'state.json')))); state['seq'] += 2; state['revision'] += 1;  # the new signing key needs a newer policy
json.dump(state, open(play + '/state.json', 'w'), indent=1)
print('restored; clock', state['clock'])
