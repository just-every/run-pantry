import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { harness } from './harness.mjs'

export async function businessInstallation(t, {
  ownerEmail = 'owner@example.test', ownerId = 'business-owner', business = 'test-business',
  agentId = 'bookkeeper-mcp', beforeOwnerClaim, entry, throughMigration, bindings, outbound,
} = {}) {
  const { privateKey, publicKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { privateKey, kid: 'test', issuer: 'https://business.example.test', installationId: randomUUID() }
  const h = await harness({ beforeOwnerClaim, entry, throughMigration, outbound, bindings: {
    ...bindings,
    OWNER_EMAIL: ownerEmail,
    RER_OWNER_CLAIM_ISSUER: signer.issuer,
    RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [signer.kid]: await webcrypto.subtle.exportKey('jwk', publicKey) }),
  } })
  t.after(h.close)
  const company = {
    signer, surface, origin: h.origin, business, person: { sub: ownerId, email: ownerEmail },
    agentId, consent: randomUUID(), seq: 0, revision: 0,
    resourceScopes: ['journals:read', 'statements:read', 'invoices:read', 'payments:read', 'bank-lines:read', 'reconciliations:read', 'periods:read', 'refunds:read', 'fees:read', 'bills:read'],
  }
  async function pair(detached = false) {
    const iat = seconds()
    const settings = await signJws(privateKey, signer.kid, 'rer-business-settings+jwt', {
      v: 1, iss: signer.issuer, aud: h.origin, sub: signer.installationId, business,
      email: ownerEmail, owner_id: ownerId, jti: randomUUID(), iat, exp: iat + 300,
      ...(detached ? { rev: 2, detached: true, values: {} } : { rev: 1, values: { display_name: 'Juniper Lane Design' } }), logo: null, team: null,
    })
    assert.equal((await h.send('/api/rer/business-settings', { settings })).status, 200)
  }
  async function adopt(document = autonomousPolicy(), options) {
    const { policy, payload } = await policyEnvelope(company, document, options)
    assert.equal((await h.send('/api/rer/agent-policy', { policy })).status, 200)
    company.seq = payload.seq
    company.revision = payload.revision
  }
  const credential = await accessToken(company)
  const mcp = (method, params, bearer = credential) => h.send('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { headers: {
    authorization: `Bearer ${bearer}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25',
  } })
  return { h, company, pair, adopt, mcp }
}
