// The built Pantry Worker on a store that stays, with its schedule running on a clock that is moved.
//   node server.mjs CHECKOUT STORE [PORT]      (control on PORT+1)
// Faked here, and only here: the mail service's HTTP edge, and the company's Business (its signed settings, policy and
// agent credential, as tests/api/business-installation.mjs signs them). Everything else is the product as built.
import { createServer, request as httpRequest } from 'node:http'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { randomUUID, webcrypto } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const checkout = resolve(process.argv[2]), home = resolve(process.argv[3]), port = Number(process.argv[4] ?? 8790)
process.chdir(checkout)
const need = createRequire(join(checkout, 'package.json')), load = name => import(pathToFileURL(need.resolve(name)).href)
const [{ Miniflare, convertV4MiniflareOptions }, wrangler, { build }] = await Promise.all([load('miniflare'), load('wrangler'), load('esbuild')])
const { accessToken, policyEnvelope, renewalEnvelope, seconds, signJws, CATALOGUE } = await import(pathToFileURL(join(checkout, 'src/modules/agent-door/conformance/crypto.mjs')).href)
const surface = JSON.parse(readFileSync(join(checkout, 'agent-surface.json'), 'utf8'))
const origin = `http://127.0.0.1:${port}`, storeDir = join(home, 'store'), stateFile = join(home, 'state.json')
mkdirSync(storeDir, { recursive: true })
const log = (file, row) => appendFileSync(join(home, file), JSON.stringify(row) + '\n')

// ---- what is kept between runs
const TOKEN = 'setup-'.repeat(6), OWNER = 'dana@brackettlowe.example.com'
let state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 1))
if (!state) {
  const { privateKey, publicKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  state = { clock: '2027-02-01T14:00:00.000Z', migrated: [], installation: randomUUID(), consent: randomUUID(), seq: 0, revision: 0,
    privateJwk: await webcrypto.subtle.exportKey('jwk', privateKey), publicJwk: await webcrypto.subtle.exportKey('jwk', publicKey) }
  save()
}
const privateKey = await webcrypto.subtle.importKey('jwk', state.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])

// ---- the clock: runs on from the moment it was last set
let base = Date.parse(state.clock), setAt = Date.now()
const simNow = () => base + (Date.now() - setAt)
const setClock = ms => { base = ms; setAt = Date.now(); state.clock = new Date(ms).toISOString(); save() }

// ---- the Worker as `vite build` wrote it, inside the test clock
let mf, workerPort, mailFails = false
async function start() {
  const options = wrangler.unstable_getMiniflareWorkerOptions('dist/server/wrangler.json')
  const contents = `import worker from ${JSON.stringify(options.main)}; import { fixtureTime, fixtureScheduled } from './tests/clock.ts'; export default {...worker, fetch(request, env, ctx) { return fixtureTime(request, request => worker.fetch(request, env, ctx)) }, scheduled(controller,env,ctx) { return fixtureScheduled(controller.scheduledTime,()=>worker.scheduled(controller,env,ctx)) }};`
  const bundle = await build({ stdin: { contents, resolveDir: checkout, sourcefile: 'clock-worker.ts' }, bundle: true, write: false, format: 'esm', platform: 'neutral', conditions: ['workerd', 'worker', 'browser'], external: ['node:*', 'cloudflare:*'], target: 'es2023', logLevel: 'error' })
  mf = new Miniflare({ ...convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: options.workerOptions.compatibilityDate, compatibilityFlags: options.workerOptions.compatibilityFlags,
    d1Databases: { DB: 'pantry' }, r2Buckets: { PANTRY_DOCUMENTS: 'pantry-documents' }, assets: { ...options.workerOptions.assets, binding: 'ASSETS' },
    bindings: { AUTH_ORIGIN: origin, AUTH_LOCAL: 'true', OWNER_EMAIL: OWNER, SESSION_SECRET: 'invented-session-secret-0123456789abcdef', SETUP_TOKEN: TOKEN,
      MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'invented-mail-key', MAIL_FROM: 'Brackett & Lowe Shopfitters <books@brackettlowe.example.com>',
      RER_OWNER_CLAIM_ISSUER: 'https://business.example.com', RER_OWNER_CLAIM_INSTALLATION_ID: state.installation, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ play: state.publicJwk }) },
    async outboundService(request) {
      const url = new URL(request.url)
      if (url.href === 'https://api.resend.com/emails') {
        const message = await request.json()
        if (mailFails) return Response.json({ message: 'down' }, { status: 500 })
        const id = randomUUID(); log('mail.jsonl', { at: new Date(tick ?? simNow()).toISOString(), id, ...message })
        return Response.json({ id })
      }
      log('outbound.jsonl', { at: new Date(simNow()).toISOString(), url: url.href }); return new Response('No such service here', { status: 502 })
    },
  }), resourcePersistencePath: storeDir })
  workerPort = Number((await mf.ready).port)
  const db = await mf.getD1Database('DB')
  for (const file of readdirSync('migrations/core').filter(f => f.endsWith('.sql')).sort()) if (!state.migrated.includes(file)) {
    await db.batch(wrangler.unstable_splitSqlQuery(readFileSync('migrations/core/' + file, 'utf8')).map(sql => db.prepare(sql)))
    state.migrated.push(file)
  }
  save()
}
let tick
await start()

// ---- the stand-in for the company's Business
const POLICY = { schema: 'rer-agent-policy/1', catalogue: CATALOGUE, spend: { none: true }, rules: [
  { id: 'all', class: '*', do: 'autonomous' },
  { id: 'money', class: 'money', do: 'approval', approver: ['sponsor'], wait: 'P3D' }] }
const company = { signer: { privateKey, kid: 'play', issuer: 'https://business.example.com', installationId: state.installation }, surface, origin, business: 'brackett-lowe',
  person: { sub: 'business-owner', email: OWNER }, agentId: 'bookkeeper', consent: state.consent, now: simNow, get seq() { return state.seq }, get revision() { return state.revision },
  resourceScopes: surface.resourceGrants ? Object.values(surface.resourceGrants).map(g => g.scope ?? g) : [] }
company.resourceScopes = ['journals:read', 'statements:read', 'invoices:read', 'payments:read', 'bank-lines:read', 'reconciliations:read', 'periods:read', 'refunds:read', 'fees:read']
const direct = (path, body, headers = {}) => fetch(`http://127.0.0.1:${workerPort}${path}`, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
  headers: { host: new URL(origin).host, origin, 'content-type': 'application/json', 'x-synthetic-pantry-clock': new Date(simNow()).toISOString(), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
// Node's fetch will not send another Host, so signed calls go through the front address.
const front = (path, body, headers = {}) => fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
let policy, renewed = 0
async function fresh() {
  if (!state.paired || Math.abs(simNow() - renewed) < 120000) return
  const at = simNow(); renewed = at
  let sent
  if (!policy) { const made = await policyEnvelope(company, POLICY, state.adopted ? { seq: state.seq, revision: state.revision } : {}); policy = made.payload; sent = made.policy; state.adopted = true; state.seq = policy.seq; state.revision = policy.revision; save() }
  else sent = (await renewalEnvelope(company, policy)).policy
  const r = await front('/api/rer/agent-policy', { policy: sent })
  if (r.status !== 200) { log('faults.jsonl', { at: new Date(at).toISOString(), policy: r.status, body: await r.text() }); policy = undefined; renewed = 0 }
}
async function pair() {
  const iat = seconds(simNow())
  const settings = await signJws(privateKey, 'play', 'rer-business-settings+jwt', { v: 1, iss: company.signer.issuer, aud: origin, sub: state.installation, business: company.business, email: OWNER, owner_id: 'business-owner',
    jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: { display_name: 'Brackett & Lowe Shopfitters' }, logo: null, team: null })
  const r = await front('/api/rer/business-settings', { settings })
  if (r.status !== 200) throw new Error('pairing: ' + await r.text())
  state.paired = true; save(); await fresh()
}

// ---- the front door everybody uses: the clock is put on each request here
createServer(async (req, res) => {
  if (/^\/(agents|mcp|app\/agents|api\/pantry)/.test(req.url)) await fresh()
  const headers = { ...req.headers, 'x-synthetic-pantry-clock': new Date(simNow()).toISOString() }
  const up = httpRequest({ host: '127.0.0.1', port: workerPort, path: req.url, method: req.method, headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
  up.on('error', error => { res.writeHead(502); res.end(String(error)) }); req.pipe(up)
}).listen(port, '127.0.0.1')

// ---- control: for the one who runs the play, and behind the small command line programs
const HALF = 30 * 60000
async function advance(to) {
  const from = simNow(); let ran = 0
  if (to < from) throw new Error('The clock only goes forward')
  const worker = await mf.getWorker()
  for (let at = Math.floor(from / HALF) * HALF + HALF; at <= to; at += HALF) {
    tick = at; setClock(at)
    await worker.scheduled({ cron: '*/30 * * * *', scheduledTime: at }); ran++
    if (at % (24 * 3600000) < HALF) await worker.scheduled({ cron: '* * * * *', scheduledTime: at })
  }
  tick = undefined; setClock(to); return { now: new Date(to).toISOString(), scheduleRuns: ran }
}
const read = async req => { const parts = []; for await (const p of req) parts.push(p); return parts.length ? JSON.parse(Buffer.concat(parts)) : {} }
const routes = {
  'GET /now': () => ({ now: new Date(simNow()).toISOString() }),
  'POST /advance': b => advance(Date.parse(b.to)),
  'POST /claim': async () => {
    const r = await front('/auth/bootstrap', { token: TOKEN, displayName: 'Dana Brackett' })
    return { status: r.status, cookie: r.headers.get('set-cookie') }
  },
  'POST /pair': async () => { await pair(); return { paired: true } },
  'POST /door': async b => {
    const started = Date.now(); await fresh()
    const r = await front('/mcp', { jsonrpc: '2.0', id: 1, method: b.method, params: b.params }, { authorization: `Bearer ${await accessToken(company)}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' })
    const text = await r.text(); let value; try { value = JSON.parse(text) } catch { value = { http: r.status, text } }
    const failed = value.error?.data?.code ?? value.error?.message ?? value.result?._meta?.['com.runeditrun/error']?.code ?? (value.result?.isError ? 'error' : null)
    log('door.jsonl', { at: new Date(simNow()).toISOString(), by: b.by, method: b.method, tool: b.params?.name ?? b.params?.uri, args: JSON.stringify(b.params?.arguments ?? {}).slice(0, 3000), refused: failed, ms: Date.now() - started, bytes: text.length })
    return value
  },
  'POST /business': async b => { log('business.jsonl', { at: new Date(simNow()).toISOString(), ...b }); return { ok: true } },
  'POST /sql': async b => (await (await mf.getD1Database('DB')).prepare(b.sql).bind(...(b.params ?? [])).all()).results,
  'POST /mailfails': b => { mailFails = !!b.on; return { mailFails } },
  'POST /snapshot': async b => { await mf.dispose(); state.clock = new Date(simNow()).toISOString(); save(); const to = join(home, 'snapshots', b.name); rmSync(to, { recursive: true, force: true }); mkdirSync(to, { recursive: true })
    for (const f of readdirSync(home)) if (f !== 'snapshots') cpSync(join(home, f), join(to, f), { recursive: true }); await start(); return { saved: to } },
  'POST /stop': async () => { await mf.dispose(); state.clock = new Date(simNow()).toISOString(); save(); setTimeout(() => process.exit(0), 100); return { stopped: true } },
}
createServer(async (req, res) => {
  const run = routes[`${req.method} ${req.url}`]
  try { if (!run) throw new Error('No such call'); const value = await run(req.method === 'POST' ? await read(req) : {}); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: String(error?.stack ?? error) })) }
}).listen(port + 1, '127.0.0.1', () => console.log('ready', origin))
