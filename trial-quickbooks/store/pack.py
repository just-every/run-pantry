"""pack.py PLAY-FOLDER OUT-FOLDER: the rows of the play's store as text (xz, base85). The schema comes from the migrations.
Left out: sign-in sessions and tokens, the signing key of the stand-in Business, the audit trail, the door's memory of earlier calls, and the working copies of the finished import."""
import base64, glob, io, json, lzma, os, sqlite3, sys, tarfile
play, out = sys.argv[1:3]
SKIP = {'oa_sessions', 'oa_tokens', 'agent_door_audit', 'agent_door_usage', 'ik_d1_plan_chunks', 'ik_d1_plan_index', 'ik_d1_entries', 'ik_d1_original_chunks', 'ik_sources', 'ik_provenance', 'agent_door_relay', 'pt_audit', 'agent_door_calls'}
db = max(glob.glob(play + '/store/d1/*/*.sqlite'), key=os.path.getsize)
c = sqlite3.connect('file:' + db + '?mode=ro', uri=True)
rows = {}
for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").fetchall():
    if t in SKIP: continue
    cols = [r[1] for r in c.execute(f'PRAGMA table_info("{t}")')]
    got = [[{'hex': v.hex()} if isinstance(v, bytes) else v for v in r] for r in c.execute(f'SELECT * FROM "{t}"')]
    if t == 'pt_invoice_documents':  # Pantry prints a missing PDF again from its own saved document
        for r in got: r[cols.index('pdf_base64')] = r[cols.index('sha256')] = None
    rows[t] = {'cols': cols, 'rows': got}
def put(name, data):
    text = base64.b85encode(lzma.compress(data, preset=9 | lzma.PRESET_EXTREME)).decode()
    open(os.path.join(out, name), 'w').write('\n'.join(text[i:i + 200] for i in range(0, len(text), 200)) + '\n'); print(name, len(text))
put('rows.json.xz.b85', json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode())
buf = io.BytesIO()
with tarfile.open(fileobj=buf, mode='w') as tar: tar.add(play + '/store/r2', 'r2')
put('files.tar.xz.b85', buf.getvalue())
state = json.load(open(play + '/state.json')); state = {k: v for k, v in state.items() if k not in ('privateJwk', 'publicJwk')}
json.dump(state, open(os.path.join(out, 'state.json'), 'w'), indent=1)
