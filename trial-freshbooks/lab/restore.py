# restore.py DUMP DATA: writes the store of a dump into a new lab folder.
import base64, json, lzma, os, sqlite3, sys
dump, data = sys.argv[1:3]
d = json.loads(lzma.decompress(base64.b85decode(open(dump).read())))
store = data + '/store'; os.makedirs(store + '/d1/miniflare-D1DatabaseObject'); path = f"{store}/d1/miniflare-D1DatabaseObject/{d['file']}"
db = sqlite3.connect(path)
for kind, _, sql in d['schema']:
    if kind == 'table': db.execute(sql)
for t, v in d['rows'].items():
    db.executemany(f'INSERT INTO "{t}" ({",".join(chr(34) + c + chr(34) for c in v["columns"])}) VALUES ({",".join("?" * len(v["columns"]))})',
        [[bytes.fromhex(x['hex']) if isinstance(x, dict) else x for x in r] for r in v['rows']])
for order in ('index', 'view', 'trigger'):
    for kind, _, sql in d['schema']:
        if kind == order: db.execute(sql)
db.commit(); db.close()
for name, body in d['files'].items():
    f = f'{store}/{name}'; os.makedirs(os.path.dirname(f), exist_ok=True); open(f, 'wb').write(base64.b64decode(body))
print('restored', len(d['rows']), 'tables')
