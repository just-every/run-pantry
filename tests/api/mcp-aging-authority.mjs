import { incompleteFacts, noticed, revokedApproval } from './agent-outcomes.mjs'
import { measured } from './agent-evidence.mjs'
import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide } from './close-routine.mjs'
import { decision, error, lab, name, scope } from './mcp-receivables.mjs'

const args = { asOf: '2026-09-30' }
const refused = (r, code) => {
  assert.equal(error(r)?.code, code)
  assert.equal(r.value.result?.structuredContent, undefined)
}

export async function agingAuthority(t) {
  const { h, company, adopt, pair, grant, mcp, call, issue, receipt, audit } = await lab(t)
  const discover = async bearer => (await mcp('tools/list', {}, bearer)).value.result.tools
  assert.ok((await h.send('/.well-known/oauth-protected-resource/mcp')).value.scopes_supported.includes(scope))
  assert.deepEqual((await discover(grant)).map(tool => [tool.name, tool._meta['com.runeditrun/scope'], tool.annotations.readOnlyHint]),
    [[name, scope, true]])
  assert.deepEqual((await mcp('resources/templates/list', {}, grant)).value.result.resourceTemplates, [])
  const other = company.surface.tools.filter(tool => tool.name !== name)
  const old = [...new Set([...other.map(tool => tool.scope), ...company.resourceScopes])].join(' ')
  for (const existing of ['close:packet', 'invoices:read', 'reports:inspect', 'investigations:read', old]) {
    const bearer = await accessToken(company, { scope: existing })
    assert.equal((await discover(bearer)).some(tool => tool.name === name), false)
    const denial = await call(args, bearer)
    assert.equal(denial.status, 403)
    refused(denial, 'insufficient_scope')
  }
  for (const tool of other) {
    const r = await mcp('tools/call', { name: tool.name, arguments: {} }, grant)
    assert.equal(r.status, 403, tool.name)
    refused(r, 'insufficient_scope')
  }
  const native = await h.send('/api/pantry/reports/receivables?to=' + args.asOf, undefined,
    { headers: { authorization: 'Bearer ' + grant } })
  assert.equal(native.status, 401)
  assert.equal((await call(args, (await h.agent()).token)).status, 401)
  assert.equal((await call(args, await accessToken(company, { scope, sub: 'different-sponsor' }))).status, 401)
  for (const input of [{}, { asOf: '2026-02-29' }, { asOf: '2026-09-30T00:00:00Z' }, { asOf: 0 }])
    refused(await call(input), 'invalid_arguments')

  const first = await issue('2026-09-01', '2026-09-12', '15')
  const second = await issue('2026-09-14', args.asOf, '20')
  const granted = await call(args)
  assert.equal(granted.value.result.structuredContent.openTotal, 3500)
  assert.deepEqual(noticed(await mcp('tools/call', { name, arguments: { ...args, basis: 'cash', measure: 0,
    includeContacts: true, includeJournals: true } }), 'basis', 'measure', 'includeContacts', 'includeJournals').value.result.structuredContent, granted.value.result.structuredContent)
  await adopt({ ...autonomousPolicy(), rules: [...autonomousPolicy().rules,
    { id: 'sensitive', class: 'sensitive', do: 'blocked' }] })
  const combined = await accessToken(company, { scope: scope + ' invoices:read' })
  assert.deepEqual((await call(args, combined)).value.result.structuredContent, granted.value.result.structuredContent)
  refused(await mcp('resources/read', { uri: 'pantry://invoice/' + first.id }, combined), 'policy_blocked')
  const block = { id: 'block', class: 'standard', do: 'blocked' }
  await adopt({ ...autonomousPolicy(), rules: [block, { id: 'small', class: 'standard', max: 2, do: 'autonomous' }] })
  const over = noticed(await call({ ...args, count: 1, measure: 1 }), 'count', 'measure')
  refused(over, 'policy_blocked')
  await measured(h, over, 'block', 'blocked', 3, incompleteFacts)
  const within = await call({ asOf: '2026-09-13' })
  assert.equal(within.value.result.structuredContent.overdue, 1500)
  assert.equal(decision(within).classes[0].facts.measure, 2)

  await adopt(approvalPolicy())
  const hold = async () => {
    const r = await call(args)
    refused(r, 'approval_required')
    assert.ok(r.value.result.requestState)
    return r
  }
  const replay = (held, bearer = grant, input = args) => call(input, bearer, held.value.result.requestState)
  const changed = await hold()
  await receipt('2026-09-29', '0.05', first) // different evidence, same two rows
  assert.equal((await decide(h, changed, 'approve')).code, 'approval_evidence_changed')
  refused(await replay(changed), 'approval_evidence_changed')
  const rejected = await hold()
  assert.equal((await decide(h, rejected, 'reject')).state, 'rejected')
  refused(await replay(rejected), 'approval_rejected')
  const approved = await hold()
  await h.restart()
  assert.equal((await decide(h, approved, 'approve')).state, 'executed')
  const retry = await replay(approved)
  assert.equal(retry.value.result.structuredContent.overdue, 1495)
  refused(await replay(approved, grant, { asOf: '2026-09-29' }), 'invalid_arguments')
  refused(await replay(approved, await accessToken(company, { scope: 'close:packet' })), 'insufficient_scope')
  // A later bearer carries a consent of its own and collects the same approved read.
  assert.deepEqual((await replay(approved, await accessToken(company, { scope, consent: 'later' }))).value.result.structuredContent,
    retry.value.result.structuredContent)
  await receipt(args.asOf, '1', second)
  refused(await replay(approved), 'approval_evidence_changed')
  const waiting = await hold()
  const mark = await audit()
  await adopt({ ...autonomousPolicy(), rules: [block] })
  assert.equal((await decide(h, waiting, 'approve')).code, 'policy_blocked')
  refused(await replay(approved), 'policy_blocked')
  await adopt(autonomousPolicy(), { paused: true })
  refused(await call(args), 'agents_paused')
  await adopt(approvalPolicy())
  const pending = await hold()
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  await h.restart()
  assert.equal((await decide(h, pending, 'approve', revokedApproval.status)).code, revokedApproval.code)
  assert.equal((await replay(pending)).status, 401)
  assert.equal((await replay(approved)).status, 401)
  assert.equal((await call(args)).status, 401)
  assert.equal((await mcp('tools/list', {}, grant)).status, 401)
  const replacement = await accessToken(company, { scope, consent: 'replacement' })
  assert.equal((await call(args, replacement)).value.result.structuredContent.openTotal, 3395)
  await pair(true)
  assert.equal((await mcp('tools/list', {}, replacement)).status, 401)
  assert.equal((await call(args, replacement)).status, 401)
  assert.equal((await replay(approved, replacement)).status, 401)
  assert.equal(await audit(), mark)
  assert.deepEqual(h.mail, [])
}
