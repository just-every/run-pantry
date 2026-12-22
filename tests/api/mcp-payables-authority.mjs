import { incompleteFacts, noticed, revokedApproval } from './agent-outcomes.mjs'
import { measured } from './agent-evidence.mjs'
import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide } from './close-routine.mjs'
import { decision, error, name as receivables, scope as invoiceScope } from './mcp-receivables.mjs'
import { lab, name, scope } from './mcp-payables.mjs'

const args = { asOf: '2026-09-30' }
function refused(response, code) {
  assert.equal(error(response)?.code, code)
  assert.equal(response.value.result?.structuredContent, undefined)
  assert.doesNotMatch(JSON.stringify(response.value), /Private|billId|openTotal|controlBalance/)
}

export async function payableScope(t) {
  const { h, mcp, company, grant, call, bill, activity, adopt } = await lab(t)
  const discover = async bearer => (await mcp('tools/list', {}, bearer)).value.result.tools
  assert.ok((await h.send('/.well-known/oauth-protected-resource/mcp')).value.scopes_supported.includes(scope))
  assert.deepEqual((await discover(grant)).map(tool => [tool.name, tool._meta['com.runeditrun/scope'], tool.annotations.readOnlyHint]),
    [[name, scope, true]])
  assert.deepEqual((await mcp('resources/templates/list', {}, grant)).value.result.resourceTemplates, [])
  const other = company.surface.tools.filter(tool => tool.name !== name)
  const existing = [...new Set([...other.map(tool => tool.scope), ...company.resourceScopes])].join(' ')
  for (const prior of [invoiceScope, existing]) {
    const bearer = await accessToken(company, { scope: prior })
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
  const native = await h.send('/api/pantry/reports/payables?to=' + args.asOf, undefined,
    { headers: { authorization: 'Bearer ' + grant } })
  assert.equal(native.status, 401)
  assert.equal((await call(args, (await h.agent()).token)).status, 401)
  assert.equal((await call(args, await accessToken(company, { scope, sub: 'different-owner' }))).status, 401)
  assert.equal((await call(args, await accessToken(company, { scope, consent: '' }))).status, 401)
  for (const input of [{}, { asOf: '2026-02-29' }, { asOf: '2026-09-30T00:00:00Z' }, { asOf: 0 }])
    refused(await call(input), 'invalid_arguments')

  const first = await bill('2026-09-01', '2026-09-12', '15.07')
  await bill('2026-09-14', args.asOf, '20.10')
  const before = await activity()
  const foreign = await lab(t)
  assert.equal((await foreign.read(args.asOf)).openTotal, 0)
  assert.equal((await foreign.call(args, grant)).status, 401)
  assert.equal((await call(args, foreign.grant)).status, 401)
  const granted = await call(args)
  assert.equal(granted.value.result.structuredContent.openTotal, 3517)
  const full = noticed(await mcp('tools/call', { name, arguments: { ...args, basis: 'cash', includeVendors: true,
    includeBank: true, includeJournals: true, pay: true } }), 'basis', 'includeVendors', 'includeBank', 'includeJournals', 'pay')
  assert.deepEqual(full.value.result.structuredContent, granted.value.result.structuredContent)
  for (const uri of ['pantry://journal/' + first.journal_id, 'pantry://invoice/' + first.id])
    assert.equal((await mcp('resources/read', { uri }, grant)).status, 403)
  const ar = await mcp('tools/call', { name: receivables, arguments: args }, await accessToken(company, { scope: invoiceScope }))
  assert.deepEqual(ar.value.result.structuredContent.invoices, [])
  assert.equal(ar.value.result.structuredContent.openTotal, 0)
  const block = { id: 'block', class: 'standard', do: 'blocked' }
  await adopt({ ...autonomousPolicy(), rules: [block, { id: 'small', class: 'standard', max: 2, do: 'autonomous' }] })
  const over = noticed(await call({ ...args, count: 1, measure: 1, limit: 1 }), 'count', 'measure', 'limit')
  refused(over, 'policy_blocked')
  await measured(h, over, 'block', 'blocked', 3, incompleteFacts)
  const within = await call({ asOf: '2026-09-13' })
  assert.equal(within.value.result.structuredContent.overdue, 1507)
  assert.equal(decision(within).classes[0].facts.measure, 2)
  assert.deepEqual(await activity(), before)
}

export async function payableDecisions(t) {
  const { h, company, adopt, pair, grant, mcp, call, bill, payment, activity } = await lab(t)
  const target = await bill('2026-09-01', '2026-09-10', '45.81')
  const advance = await payment('2026-09-29', '0.05')
  await adopt(approvalPolicy())
  const hold = async () => {
    const r = await call(args)
    refused(r, 'approval_required')
    assert.ok(r.value.result.requestState)
    await measured(h, r, 'all', 'approval', 2, incompleteFacts)
    return r
  }
  const replay = (held, bearer = grant, input = args) => call(input, bearer, held.value.result.requestState)
  // Applying the advance changes the bill breakdown but neither the
  // number of open items nor the amount in the payable control.
  const balances = async () => {
    const r = await h.view('reports/payables?to=' + args.asOf)
    return [r.items.length, r.itemsTotal, r.unapplied, r.subledger, r.control.balance]
  }
  const changed = await hold()
  assert.deepEqual(await balances(), [1, 4581, 5, 4576, 4576])
  await h.command('payment.allocate', { paymentId: advance.id, date: args.asOf,
    allocations: [{ targetId: target.id, amount: '0.05' }] })
  assert.deepEqual(await balances(), [1, 4576, 0, 4576, 4576])
  assert.equal((await decide(h, changed, 'approve')).code, 'approval_evidence_changed')
  refused(await replay(changed), 'approval_evidence_changed')
  const rejected = await hold()
  assert.equal((await decide(h, rejected, 'reject')).state, 'rejected')
  refused(await replay(rejected), 'approval_rejected')
  const approved = await hold()
  const path = '/agents/api/approvals/' + error(approved).approval.id
  assert.equal((await h.send(path + '/approve', {}, { headers: { authorization: 'Bearer ' + grant } })).status, 403)
  await h.restart()
  assert.equal((await decide(h, approved, 'approve')).state, 'executed')
  assert.equal((await replay(approved)).value.result.structuredContent.overdue, 4576)
  refused(await replay(approved, grant, { asOf: '2026-09-29' }), 'invalid_arguments')
  refused(await replay(approved, await accessToken(company, { scope: invoiceScope })), 'insufficient_scope')
  // A later bearer carries a consent of its own and collects the same approved read.
  assert.deepEqual((await replay(approved, await accessToken(company, { scope, consent: 'later' }))).value.result.structuredContent,
    (await replay(approved)).value.result.structuredContent)
  const second = await accessToken({ ...company, agentId: 'another-manager' }, { scope })
  refused(await replay(approved, second), 'invalid_arguments')
  refused(await mcp('tools/call', { name: receivables, arguments: args, requestState: approved.value.result.requestState }),
    'invalid_arguments')
  await payment(args.asOf, '1.00', target)
  refused(await replay(approved), 'approval_evidence_changed')

  const pending = await hold()
  const before = await activity()
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: 'standard', do: 'blocked' }] })
  assert.equal((await decide(h, pending, 'approve')).code, 'policy_blocked')
  refused(await replay(approved), 'policy_blocked')
  await adopt(autonomousPolicy(), { paused: true })
  refused(await call(args), 'agents_paused')
  await adopt(approvalPolicy())
  const waiting = await hold()
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  await h.restart()
  assert.equal((await decide(h, waiting, 'approve', revokedApproval.status)).code, revokedApproval.code)
  for (const r of [await replay(waiting), await replay(approved), await call(args), await mcp('tools/list', {}, grant)])
    assert.equal(r.status, 401)
  const renewed = await accessToken(company, { scope, consent: 'renewed' })
  assert.equal((await call(args, renewed)).value.result.structuredContent.openTotal, 4476)
  const owner = { cookie: h.owner }
  const pause = await h.send('/agents/api/pause', { paused: true }, owner)
  assert.equal(pause.value.paused.local, true)
  await h.restart()
  refused(await call(args, renewed), 'agents_paused')
  assert.equal((await h.send('/agents/api/pause', { paused: false }, owner)).value.paused.local, false)
  assert.equal((await h.send('/agents/api/agents/' + company.agentId + '/revoke', {}, owner)).value.revoked, true)
  assert.equal((await call(args, renewed)).status, 401)
  const replacement = await accessToken({ ...company, agentId: 'another-manager' }, { scope, consent: 'replacement' })
  assert.equal((await call(args, replacement)).value.result.structuredContent.openTotal, 4476)
  await pair(true)
  await h.restart()
  assert.equal((await mcp('tools/list', {}, replacement)).status, 401)
  assert.equal((await call(args, replacement)).status, 401)
  assert.equal((await replay(approved, replacement)).status, 401)
  assert.deepEqual(await activity(), before)
}
