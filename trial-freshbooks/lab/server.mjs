// The lab: the built Worker on a local store, a moved clock, a mail sink and a
// signed stand-in for the owner's Business. Nothing here is part of Pantry.
import http from 'node:http'
import { readFile, writeFile, mkdir, readdir, appendFile, cp, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { randomUUID, webcrypto } from 'node:crypto'
import { createRequire } from 'node:module'

const HOME = process.env.HOME, REPO = process.env.LAB_REPO ?? HOME + '/run-pantry', DATA = process.env.LAB_DATA ?? HOME + '/lab/data'
const PORT = Number(process.env.LAB_PORT ?? 8787), CONTROL = PORT + 3
const require = createRequire(REPO + '/package.json')
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { unstable_splitSqlQuery } = require('wrangler')
const { accessToken, autonomousPolicy, policyEnvelope, signJws } = await import(REPO + '/src/modules/agent-door/conformance/crypto.mjs')
const surface = JSON.parse(await readFile(REPO + '/agent-surface.json', 'utf8'))

const origin = `http://127.0.0.1:${PORT}`
await mkdir(DATA, { recursive: true }); await mkdir(DATA + '/mail', { recursive: true })
const statePath = DATA + '/state.json'
let state = existsSync(statePath) ? JSON.parse(await readFile(statePath, 'utf8')) : null
const OWNER = process.env.LAB_OWNER ?? 'maren@larkspur.example.com'
if (!state) {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  state = { now: Date.parse(process.env.LAB_START ?? '2026-12-29T14:00:00Z'), priv: await webcrypto.subtle.exportKey('jwk', pair.privateKey), pub: await webcrypto.subtle.exportKey('jwk', pair.publicKey),
    installation: randomUUID(), consent: randomUUID(), seq: 0, revision: 0, today: [], cookie: null, fresh: true }
}
let base = state.now, real = Date.now()
const now = () => base + (Date.now() - real)
const save = async () => { state.now = now(); await writeFile(statePath, JSON.stringify(state)) }
const seconds = () => Math.floor(now() / 1000)

// The entry: the product's own bundle, behind a clock that the lab sets.
const server = DATA + '/server'
await rm(server, { recursive: true, force: true }); await cp(REPO + '/dist/server', server, { recursive: true })
await writeFile(server + '/lab-clock.js', `const N=globalThis.Date;let offset=0;export const set=v=>{offset=Number(v)-N.now()};
globalThis.Date=new Proxy(N,{construct(t,a,n){return Reflect.construct(t,a.length?a:[N.now()+offset],n)},apply(){return new N(N.now()+offset).toString()},get(t,p,r){return p==='now'?()=>N.now()+offset:Reflect.get(t,p,r)}});`)
await writeFile(server + '/lab-entry.js', `import {set} from './lab-clock.js';import worker from './index.js';
export default {...worker,async fetch(request,env,ctx){const at=request.headers.get('x-lab-now');if(at)set(at);const headers=new Headers(request.headers);headers.delete('x-lab-now');return worker.fetch(new Request(request,{headers}),env,ctx)},
async scheduled(c,env,ctx){set(c.scheduledTime);return worker.scheduled(c,env,ctx)}}`)

const MODULES = [server + '/lab-entry.js', ...(await readdir(server, { recursive: true })).filter(f => f.endsWith('.js') && f !== 'lab-entry.js').map(f => join(server, f))].map(path => ({ type: 'ESModule', path }))

const deliver = async (to, message) => {
  const dir = DATA + '/mail/' + to.toLowerCase(); await mkdir(dir, { recursive: true })
  const id = String((await readdir(dir)).length + 1).padStart(3, '0')
  await writeFile(`${dir}/${id}.json`, JSON.stringify({ id, at: new Date(now()).toISOString(), ...message, to }, null, 1))
  return id
}
const bare = a => (/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase()
let sent = 0
const options = convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0, modules: MODULES, modulesRoot: server,
  compatibilityDate: '2026-09-08', compatibilityFlags: ['nodejs_compat'], d1Databases: { DB: 'pantry' }, r2Buckets: { PANTRY_DOCUMENTS: 'docs', PANTRY_BACKUPS: 'backups' }, unsafeTriggerHandlers: true,
  bindings: { AUTH_ORIGIN: origin, AUTH_LOCAL: 'true', OWNER_EMAIL: OWNER, SESSION_SECRET: 'lab-secret-not-production-0123456789abcdef', SETUP_TOKEN: 'setup-'.repeat(6), MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'lab-key', MAIL_FROM: 'Larkspur Lane Design <billing@larkspur.example.com>',
    RER_OWNER_CLAIM_ISSUER: 'https://business.example.com', RER_OWNER_CLAIM_INSTALLATION_ID: state.installation, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ lab: { ...state.pub, key_ops: ['verify'] } }) },
  async outboundService(request) {
    if (request.url !== 'https://api.resend.com/emails') { await appendFile(DATA + '/outbound.log', request.method + ' ' + request.url + '\n'); return new Response('lab: no such service', { status: 502 }) }
    const m = await request.json()
    for (const [kind, list] of [['to', m.to], ['cc', m.cc], ['bcc', m.bcc]]) for (const to of [list ?? []].flat()) await deliver(bare(to), { from: m.from, replyTo: m.reply_to, subject: m.subject, text: m.text, kind, attachments: (m.attachments ?? []).map(a => ({ filename: a.filename, bytes: Buffer.from(a.content, 'base64').length, base64: a.content })) })
    return Response.json({ id: 'lab-' + ++sent + '-' + Date.now() })
  },
})
const mf = new Miniflare({ ...options, resourcePersistencePath: DATA + '/store' })
const worker = await mf.ready
const db = await mf.getD1Database('DB')
if (state.fresh) for (const file of (await readdir(REPO + '/migrations/core')).filter(f => f.endsWith('.sql')).sort()) await db.batch(unstable_splitSqlQuery(await readFile(REPO + '/migrations/core/' + file, 'utf8')).map(sql => db.prepare(sql)))

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.html': 'text/html' }
http.createServer(async (req, res) => {
  const path = new URL(req.url, origin).pathname, file = join(REPO, 'dist/client', path)
  if (req.method === 'GET' && extname(path) && existsSync(file) && (await stat(file)).isFile()) { res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }); return res.end(await readFile(file)) }
  const up = http.request({ host: '127.0.0.1', port: worker.port, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${PORT}`, 'x-lab-now': String(now()) } }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
  up.on('error', e => { res.writeHead(502); res.end(String(e)) }); req.pipe(up)
}).listen(PORT, '127.0.0.1')

const key = await webcrypto.subtle.importKey('jwk', { ...state.priv, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
const signer = { privateKey: key, kid: 'lab', issuer: 'https://business.example.com', installationId: state.installation }
const company = { signer, surface, origin, business: 'larkspur-lane', person: { sub: 'maren', email: OWNER }, agentId: 'bookkeeper-mcp', consent: state.consent, now, get seq() { return state.seq }, get revision() { return state.revision }, resourceScopes: Object.values(surface.resourceGrants).map(g => g.scope) }
const hit = async (path, body, headers = {}) => { const r = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { origin, 'content-type': 'application/json', connection: 'close', ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }); const text = await r.text(); let value; try { value = JSON.parse(text) } catch { value = text } return { status: r.status, value, cookie: r.headers.get('set-cookie')?.split(';')[0] } }
async function adopt(document) {
  const { policy, payload } = await policyEnvelope(company, document)
  const r = await hit('/api/rer/agent-policy', { policy }); if (r.status !== 200) throw new Error('policy ' + JSON.stringify(r))
  state.seq = payload.seq; state.revision = payload.revision; state.policy = document; await save()
}
async function pair() {
  const iat = seconds(), settings = await signJws(key, 'lab', 'rer-business-settings+jwt', { v: 1, iss: signer.issuer, aud: origin, sub: signer.installationId, business: company.business, email: OWNER, owner_id: 'maren', jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: { display_name: 'Larkspur Lane Design' }, logo: null, team: null })
  const r = await hit('/api/rer/business-settings', { settings }); if (r.status !== 200) throw new Error('pair ' + JSON.stringify(r))
}
// The Business renews its signed policy before it runs out, as the real one does.
let policyAt = 0
const keepPolicy = async () => { if (now() - policyAt > 200_000) { policyAt = now(); const revision = state.revision - 1; const { policy, payload } = await policyEnvelope(company, state.policy, { revision: revision + 1 }); const r = await hit('/api/rer/agent-policy', { policy }); if (r.status !== 200) throw new Error('renew ' + JSON.stringify(r)); state.seq = payload.seq; await save() } }
if (state.fresh) {
  const boot = await hit('/auth/bootstrap', { token: 'setup-'.repeat(6), displayName: 'Maren Achterberg' })
  if (boot.status !== 303) throw new Error('boot ' + JSON.stringify(boot))
  state.cookie = boot.cookie; await pair()
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'money', class: 'money', do: 'approval', approver: ['sponsor'], wait: 'P3D' }] })
  policyAt = now(); state.fresh = false; await save()
} else { await adopt(state.policy); policyAt = now() } // a new signature needs a new revision
const pull = async (path, type, claims) => { const iat = seconds(); return hit(path, { pull: await signJws(key, 'lab', type, { v: 1, iss: signer.issuer, aud: origin, sub: signer.installationId, business: company.business, owner: 'maren', jti: randomUUID(), iat, exp: iat + 50, ...claims }) }, { 'rer-native-approval-owner-authority': 'v1', 'rer-native-approval-policy-change': 'v1', 'rer-business-today': 'v1' }) }
async function mcp(method, params) {
  await keepPolicy()
  const token = await accessToken(company, { act: { sub: company.agentId, name: 'Bookkeeper', specialist: surface.specialist } })
  return hit('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' })
}
const log = entry => appendFile(DATA + '/calls.jsonl', JSON.stringify({ at: new Date(now()).toISOString(), ...entry }) + '\n')
const routes = {
  async clock({ to, step = 30, cron = true }) {
    if (!to) return { now: new Date(now()).toISOString() }
    const end = Date.parse(to); let ticks = 0
    if (!(end > now())) throw new Error('The clock only goes forward')
    for (let t = Math.ceil(now() / 1_800_000) * 1_800_000; t <= end; t += step * 60_000) { base = t; real = Date.now(); if (cron) { await (await mf.getWorker()).scheduled({ cron: '*/30 * * * *', scheduledTime: new Date(t) }); ticks++ } }
    base = end; real = Date.now(); await keepPolicy(); await save(); return { now: new Date(now()).toISOString(), ticks }
  },
  async mcp({ method, params }) {
    const started = Date.now(), r = await mcp(method, params), e = r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error'] ?? r.value.error
    if (method !== 'tools/list') await log({ method, name: params.name ?? params.uri, arguments: params.arguments, ms: Date.now() - started, status: r.status, refused: e?.code ?? null, answer: JSON.stringify(r.value.result?.structuredContent ?? e ?? r.value).slice(0, 4000) })
    return r.value
  },
  async reference(request) { state.today.push({ at: now(), request }); await save(); return { need: { id: randomUUID().slice(0, 8), kind: 'approval' }, next: 'Report this need with session.report. The owner finds it on their Today.' } },
  async today() {
    const out = []
    for (const { at, request } of state.today) { const { manager, actor, approval, id, decision, agent } = request; const r = await pull('/api/rer/native-approval-read', 'rer-native-approval-read+jwt', { manager: manager ?? actor ?? agent, approval: approval ?? id, decision }); out.push({ at: new Date(at).toISOString(), id: approval ?? id, state: r.value?.state ?? r.status, ask: r.value?.ask }) }
    return out
  },
  async adopt({ document }) { await adopt(document); return { revision: state.revision } },
  async deliver({ to, ...message }) { return { id: await deliver(to, message) } },
  async cookie() { return { cookie: state.cookie } },
  async session() { // sign the owner in again, with the link in their own mailbox
    const r = await hit('/auth/request', { email: OWNER, returnTo: '/app' }); return r
  },
  async setCookie({ cookie }) { state.cookie = cookie; await save(); return {} },
  async sql({ sql, params = [] }) { return (await db.prepare(sql).bind(...params).all()).results },
  async view({ path }) { return hit('/api/pantry/' + path, undefined, { cookie: state.cookie }) },
  async command({ op, body }) { return hit('/api/pantry/command/' + op, body, { cookie: state.cookie }) },
  async stop() { await save(); setTimeout(async () => { await mf.dispose(); process.exit(0) }, 50); return { stopped: true } },
}
let chain = Promise.resolve()
http.createServer((req, res) => { let raw = ''; req.on('data', c => raw += c); req.on('end', () => { chain = chain.then(async () => {
  try { const name = req.url.slice(1); if (!Object.hasOwn(routes, name)) throw new Error('unknown ' + name); const out = await routes[name](raw ? JSON.parse(raw) : {}); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)) }
  catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e.stack ?? e) })) }
}) }) }).listen(CONTROL, '127.0.0.1')
// The Business renews its policy also while only people work.
setInterval(() => { chain = chain.then(keepPolicy).catch(e => console.log('policy', String(e))) }, 30_000)
// The product's own half-hour schedule also runs while people work, more often than on a real day.
setInterval(() => { chain = chain.then(async () => (await mf.getWorker()).scheduled({ cron: '*/30 * * * *', scheduledTime: new Date(now()) })).catch(e => console.log('cron', String(e))) }, 90_000)
console.log('lab ready ' + origin + ' ' + new Date(now()).toISOString())
