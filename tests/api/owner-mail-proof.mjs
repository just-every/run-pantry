// Exercise the production auth dispatcher on a hosted origin without sending mail.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { build } from 'esbuild'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

export async function ownerMailCapability() {
  const origin = 'https://pantry.example.test'
  const bundle = await build({ entryPoints: ['tests/api/worker.ts'], bundle: true, write: false, format: 'esm',
    platform: 'neutral', conditions: ['workerd', 'worker', 'browser'], external: ['node:*', 'cloudflare:*'], target: 'es2023' })
  for (const [provider, availability] of [['rer', 'available'], ['none', 'none'], ['', 'unverifiable']]) {
    const mf = new Miniflare(convertV4MiniflareOptions({ cf: false, host: '127.0.0.1', port: 0, modules: true,
      script: bundle.outputFiles[0].text, compatibilityDate: '2026-09-08', compatibilityFlags: ['nodejs_compat'],
      d1Databases: { DB: 'pantry' }, bindings: {
        AUTH_ORIGIN: origin, OWNER_EMAIL: 'owner@example.test', SESSION_SECRET: randomBytes(32).toString('hex'),
        RER_DEPLOY_FINGERPRINT: 'synthetic-build', RER_VERSION: { id: 'synthetic-version' },
        MAIL_PROVIDER: provider, MAIL_FROM: 'sender@example.test', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send',
      }, outboundService: () => { throw new Error('Discovery must not send mail') },
    }))
    try {
      const response = await mf.dispatchFetch(origin + '/auth/rer-mail-proof', {
        method: 'HEAD', headers: { 'rer-mail-proof': 'rer-mail-proof/1' },
      })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('rer-mail-proof'), 'rer-mail-proof/1')
      assert.equal(response.headers.get('rer-mail-proof-availability'), availability)
    } finally { await mf.dispose() }
  }
}
