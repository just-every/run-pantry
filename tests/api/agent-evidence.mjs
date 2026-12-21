import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { decision, error } from './mcp-receivables.mjs'

export async function owner(h, path, body) {
  const response = await h.send('/agents/api/' + path, body, { cookie: h.owner })
  assert.equal(response.status, 200, path)
  return response.value
}

export async function approval(h, r) {
  return (await owner(h, 'approvals/' + error(r).approval.id)).approval
}

export async function auditRow(h, id) {
  const { rows, differs_from_policy } = await owner(h, 'audit')
  assert.equal(differs_from_policy, 0)
  const row = rows.find(item => item.id === id)
  assert.ok(row)
  return row
}

export async function measured(h, r, rule, action, measure, publicFacts) {
  const { id, classes } = decision(r)
  assert.deepEqual(classes, [{ class: 'standard', rule, do: action, facts: publicFacts }])
  const facts = [{ class: 'standard', facts: { measure } }]
  const row = await auditRow(h, id)
  assert.deepEqual(row.classes, facts)
  assert.equal(row.decision, action)
  if (action === 'approval') {
    const held = await approval(h, r)
    assert.equal(held.decision_id, id)
    assert.deepEqual(held.classes, facts)
    assert.equal(row.approval.id, held.id)
    assert.equal(row.outcome, 'pending')
  } else {
    assert.equal(row.outcome, 'refused')
    assert.equal(row.code, 'policy_blocked')
  }
}

// Local signing authority and loopback audience from businessInstallation.
export async function revocable({ company, h }, options = {}) {
  const { signer, business } = company
  const jti = randomUUID(), exp = seconds() + 300
  const grant = await accessToken(company, { ...options, jti, exp })
  async function retire() {
    const iat = seconds()
    const revocation = await signJws(signer.privateKey, signer.kid, 'rer-agent-access-revocation+jwt', {
      iss: signer.issuer, aud: h.origin, business, installation_id: signer.installationId,
      token_id: jti, token_exp: exp, iat, exp: iat + 60,
    })
    const response = await h.send('/api/rer/agent-access/revoke', { revocation })
    assert.equal(response.status, 200)
    assert.equal(response.value.revoked, true)
  }
  return { grant, retire }
}

export async function relay({ company, h }) {
  const { signer, business } = company
  const iat = seconds()
  const pull = await signJws(signer.privateKey, signer.kid, 'rer-agent-decisions+jwt', {
    v: 1, iss: signer.issuer, aud: h.origin, sub: signer.installationId, business,
    after: 0, limit: 200, jti: randomUUID(), iat, exp: iat + 60,
  })
  const response = await h.send('/api/rer/agent-decisions', { pull })
  assert.equal(response.status, 200)
  assert.doesNotMatch(JSON.stringify(response.value), /businessAuthority|tokenId|measure|openTotal/)
  return response.value.decisions
}
