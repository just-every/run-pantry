# dump.py DATA OUT: the company's store as text (JSON, xz, base85). Sessions, sign-in links, logs, backup jobs and the used import plan stay out.
import base64, glob, json, lzma, os, shutil, sqlite3, sys, tempfile
data, out = sys.argv[1:3]
LEFT_OUT = {'pt_audit', 'rer_portability_jobs', 'agent_door_audit', 'agent_door_events', 'agent_door_usage', 'agent_door_relay', 'oa_tokens', 'oa_sessions', 'ik_provenance', 'ik_d1_plan_chunks', 'ik_d1_plan_index', 'ik_d1_original_chunks'}
src = [f for f in glob.glob(data + '/store/d1/miniflare-D1DatabaseObject/*.sqlite') if 'metadata' not in f][0]
tmp = tempfile.mkdtemp()
for f in glob.glob(src + '*'): shutil.copy(f, tmp)
db = sqlite3.connect(tmp + '/' + os.path.basename(src))
schema = [list(r) for r in db.execute("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")]
rows = {}
for kind, t, _ in schema:
    if kind != 'table' or t in LEFT_OUT: continue
    cur = db.execute(f'SELECT * FROM "{t}"'); got = cur.fetchall()
    if got: rows[t] = {'columns': [c[0] for c in cur.description], 'rows': [[{'hex': v.hex()} if isinstance(v, bytes) else v for v in r] for r in got]}
files = {}
for f in glob.glob(data + '/store/r2/docs/blobs/*') + glob.glob(data + '/store/r2/miniflare-R2BucketObject/*'):
    files[os.path.relpath(f, data + '/store')] = base64.b64encode(open(f, 'rb').read()).decode()
raw = json.dumps({'file': os.path.basename(src), 'schema': schema, 'rows': rows, 'files': files}).encode()
text = base64.b85encode(lzma.compress(raw, preset=9 | lzma.PRESET_EXTREME)).decode()
open(out, 'w').write(text); print(len(raw), len(text), 'virtual:', [s[1] for s in schema if 'VIRTUAL' in s[2].upper()])
