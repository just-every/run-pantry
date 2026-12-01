import {queuedEntrypoint} from '@runeditrun/rer/queued-entry';
const queued=await queuedEntrypoint(import.meta.url,'verify:runtime');if(queued!==null)process.exit(queued);
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const socket = createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))
// The installed homepage reads the claim state from D1: run the emitted Worker
// on its own migrated store, never the checkout's local data.
const persist = await mkdtemp(join(tmpdir(), 'foundation-runtime-'))
const origin = `http://127.0.0.1:${port}`
const wrangler = ['node_modules/wrangler/bin/wrangler.js']
const config = 'dist/server/wrangler.json'
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
let worker, branded

async function start(cwd, vars = {}) {
  worker = spawn(process.execPath, [...wrangler, 'dev', '--inspector-port', '0', '--local', '--persist-to', persist,
    '--ip', '127.0.0.1', '--config', config, '--port', String(port),
    ...Object.entries(vars).flatMap(([key, value]) => ['--var', `${key}:${value}`])], {
    cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  worker.stdout.on('data', chunk => { output += chunk })
  worker.stderr.on('data', chunk => { output += chunk })
  let ready = false
  for (let attempt = 0; attempt < 120; attempt++) {
    if (worker.exitCode !== null) throw new Error(output)
    try { ready = (await fetch(`${origin}/health`)).ok } catch {}
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(ready, output)
}

async function stop() {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    worker.kill('SIGTERM')
    await new Promise(resolve => worker.once('exit', resolve))
  }
}

try {
  execFileSync(process.execPath, [...wrangler, 'd1', 'migrations', 'apply', 'foundation', '--local', '--persist-to', persist,
    '--config', config], { stdio: 'pipe', maxBuffer: 8 * 1024 * 1024, env: { ...env, CI: '1' } })
  await start(process.cwd())
  const health = await (await fetch(`${origin}/health`)).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.ok, true)
  assert.deepEqual(Object.keys(health.deployment ?? {}).sort(), ['fingerprint', 'sourceSha', 'versionId'])
  const document = await fetch(origin)
  assert.equal(document.status, 200)
  const branding = JSON.parse(await readFile(new URL('../src/branding.json', import.meta.url)))
  assert.ok((await document.text()).includes(branding.name))
  for (const path of ['/missing', '/health/extra', '/api', '/api/missing']) {
    assert.equal((await fetch(`${origin}${path}`)).status, 404, path)
  }
  console.log('HTTP-001 passed against emitted local Worker: health, the installed homepage, HTTP and document 404s')

  // The branded build runs against the same migrated, unclaimed test store.
  await stop()
  const { brandedCheckout, brandingJourney } = await import('./app/branding-journey.mjs')
  const name = 'Ashgrove Commercial Joinery'
  const token = 'synthetic-branding-bootstrap-token-0123456789'
  branded = await brandedCheckout(name)
  await start(branded, { AUTH_ORIGIN: origin, AUTH_LOCAL: 'true', OWNER_EMAIL: 'owner@example.test',
    SESSION_SECRET: 'synthetic-branding-session-secret-0123456789', SETUP_TOKEN: token, MAIL_PROVIDER: 'none' })
  await brandingJourney(origin, name, token)
} finally {
  await stop()
  if (branded) await rm(branded, { recursive: true, force: true })
  await rm(persist, { recursive: true, force: true })
  // wrangler dev keeps its scratch (.wrangler/tmp) beside the config it runs, which here is the emitted Worker; the artifact producer refuses that folder in dist/server, so leave the build output as rer build wrote it.
  await rm('dist/server/.wrangler', { recursive: true, force: true })
}
