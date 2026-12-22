import { incompleteFacts, noticed, revokedApproval } from './agent-outcomes.mjs'
import { measured, revocable } from './agent-evidence.mjs'
import { withheld } from './agent-wire.mjs'
import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide } from './close-routine.mjs'
import { decision, error } from './mcp-receivables.mjs'
import { act, activity, args, lab, name, scope, seed } from './mcp-cash-projection.mjs'

function refused(r, code) {
  withheld(r, code)
  assert.doesNotMatch(JSON.stringify(r.value), /private|firstShortfallWeek|lowestClosing|openingBasis/i)
}

const usage = h => h.db.prepare('SELECT count(*) AS n FROM agent_door_usage').first('n')

export async function projectionScope(t) {
  const { h, call, mcp, company, grant, adopt } = await lab(t)
  const { bank, invoice } = await seed(h)
  const local = await h.agent()
  const before = await activity(h)
  const discover = async token => (await mcp('tools/list', {}, token)).value.result.tools
  assert.ok((await h.send('/.well-known/oauth-protected-resource/mcp')).value.scopes_supported.includes(scope))
  const tools = await discover(grant)
  assert.deepEqual(tools.map(t => [t.name, t.annotations.readOnlyHint, t._meta['com.runeditrun/scope'],
    t._meta['com.runeditrun/classes'], Object.keys(t.inputSchema.properties)]), [[name, true, scope, ['standard'], ['asOf']]])
  assert.deepEqual((await mcp('resources/templates/list', {}, grant)).value.result.resourceTemplates, [])
  const combined = await accessToken(company, { act, scope: scope + ' cash-flow:read close:packet' })
  assert.deepEqual((await discover(combined)).map(t => t.name).sort(), [
    'pantry.cash_flow.inspect', name, 'pantry.close.packet.inspect', 'pantry.close.packet.record',
  ])
  const other = company.surface.tools.filter(t => t.name !== name)
  const existing = [...new Set([...other.map(t => t.scope), ...company.resourceScopes])].join(' ')
  for (const prior of ['cash-flow:read', 'close:packet', 'receivables-aging:read payables-aging:read', existing]) {
    const token = await accessToken(company, { act, scope: prior })
    assert.equal((await discover(token)).some(t => t.name === name), false)
    const response = await call(args, token)
    assert.equal(response.status, 403)
    refused(response, 'insufficient_scope')
  }
  for (const tool of other) {
    const denied = await mcp('tools/call', { name: tool.name, arguments: {} }, grant)
    assert.equal(denied.status, 403, tool.name)
    refused(denied, 'insufficient_scope')
  }
  for (const uri of ['pantry://invoice/' + invoice.id, 'pantry://bank-line/' + bank.id]) {
    assert.equal((await mcp('resources/read', { uri }, grant)).status, 403)
  }
  for (const credential of [grant, local.token]) {
    const r = await h.send('/api/pantry/cash-planner?asOf=' + args.asOf, undefined,
      { headers: { authorization: 'Bearer ' + credential } })
    assert.equal(r.status, 401)
  }
  assert.equal((await call(args, local.token)).status, 401)
  for (const overrides of [{ sub: 'someone-else' }, { consent: '' }])
    assert.equal((await call(args, await accessToken(company, { act, scope, ...overrides }))).status, 401)
  for (const input of [{}, { asOf: '2027-02-29' }, { asOf: 1 }, { asOf: '2027-03-01T00:00:00Z' }])
    refused(await call(input), 'invalid_arguments')
  assert.equal(await usage(h), 0)

  const small = { id: 'small', class: 'standard', max: 3, do: 'autonomous' }
  const block = { id: 'block', class: '*', do: 'blocked' }
  await adopt({ ...autonomousPolicy(), rules: [block, small] })
  const over = noticed(await call({ ...args, limit: 1, measure: 1, count: 1 }), 'limit', 'measure', 'count')
  refused(over, 'policy_blocked')
  await measured(h, over, 'block', 'blocked', 4, incompleteFacts)
  assert.equal(await usage(h), 0)
  const within = await call({ asOf: '2027-02-21' })
  assert.equal(decision(within).classes[0].facts.measure, 3)
  assert.equal(within.value.result.structuredContent.firstShortfallClosing, -5025)
  await adopt({ ...autonomousPolicy(), rules: [block, { ...small, max: 4 }] })
  const allowed = await call()
  const full = noticed(await mcp('tools/call', { name, arguments: { ...args, threshold: '1000', includePayroll: true,
    whatIf: [{ date: args.asOf, label: 'Private scenario', amount: '900' }], bankAccountId: bank.id, includeRows: true } }),
    'threshold', 'includePayroll', 'whatIf', 'bankAccountId', 'includeRows')
  assert.equal(allowed.value.result.structuredContent.firstShortfallClosing, -5025)
  assert.deepEqual(full.value.result.structuredContent, allowed.value.result.structuredContent)
  assert.equal(await usage(h), 3)
  assert.deepEqual(await activity(h), before)
}

export async function projectionDecisions(t) {
  const { h, call, company, adopt, pair, grant, mcp } = await lab(t)
  const { schedule, bill, bank, invoice } = await seed(h)
  await adopt(approvalPolicy())
  const hold = async () => {
    const r = await call()
    refused(r, 'approval_required')
    await measured(h, r, 'all', 'approval', 4, incompleteFacts)
    assert.ok(r.value.result.requestState)
    return r
  }
  const replay = (r, bearer = grant, input = args) => call(input, bearer, r.value.result.requestState)
  const initial = await hold()
  const waitingAgain = await replay(initial)
  refused(waitingAgain, 'approval_required')
  assert.equal(error(waitingAgain).approval.id, error(initial).approval.id)
  const path = '/agents/api/approvals/' + error(initial).approval.id
  const review = (await h.send(path, undefined, { cookie: h.owner })).value.approval
  assert.deepEqual(review.summary.arguments, args)
  assert.equal(review.summary.nativeTarget.kind, 'cash-projection')
  assert.match(review.summary.nativeTarget.id, /^[0-9a-f]{64}$/)
  for (const value of ['Private', bill.id, invoice.id, bank.id])
    assert.equal(JSON.stringify(review).includes(value), false)
  assert.equal((await h.send(path + '/approve', {}, { headers: { authorization: 'Bearer ' + grant } })).status, 403)
  await schedule('2027-03-17')
  assert.equal((await decide(h, initial, 'approve')).code, 'approval_evidence_changed')
  refused(await replay(initial), 'approval_evidence_changed')
  const sameWeek = await hold()
  const closes = async () => (await h.view('cash-planner?asOf=' + args.asOf)).weeks.map(w => w.closing)
  const earlier = await closes()
  await schedule('2027-03-18')
  assert.deepEqual(await closes(), earlier)
  assert.equal((await decide(h, sameWeek, 'approve')).code, 'approval_evidence_changed')
  const rejected = await hold()
  assert.equal((await decide(h, rejected, 'reject')).state, 'rejected')
  refused(await replay(rejected), 'approval_rejected')
  assert.equal(await usage(h), 0)

  const approved = await hold()
  await h.restart()
  const executed = await decide(h, approved, 'approve')
  assert.equal(executed.state, 'executed')
  const collected = await replay(approved)
  assert.equal(collected.value.result.structuredContent.firstShortfallWeek, '2027-03-15')
  assert.deepEqual(decision(collected).classes[0].facts, { measure: 4 })
  const receipt = r => r.value.result._meta['com.runeditrun/receipt']
  assert.ok(receipt(collected).id)
  assert.equal(receipt(collected).approval_id, executed.id)
  assert.equal(receipt(collected).decision_id, executed.decision_id)
  assert.deepEqual(receipt(await replay(approved)), receipt(collected))
  refused(await replay(approved, await accessToken(company, { scope })), 'invalid_arguments')
  refused(await replay(approved, grant, { asOf: '2027-03-02' }), 'invalid_arguments')
  refused(await replay(approved, await accessToken(company, { act, scope: 'cash-flow:read' })), 'insufficient_scope')
  // A later bearer carries a consent of its own and collects the same approved read.
  assert.deepEqual((await replay(approved, await accessToken(company, { act, scope, consent: 'later' }))).value.result.structuredContent,
    collected.value.result.structuredContent)
  await schedule('2027-03-19')
  assert.deepEqual(await closes(), earlier)
  refused(await replay(approved), 'approval_evidence_changed')
  assert.equal(await usage(h), 1, 'only the approved read consumes usage')

  const token = await revocable({ h, company }, { act, scope })
  const retiring = await call(args, token.grant)
  refused(retiring, 'approval_required')
  await token.retire()
  assert.equal((await call(args, token.grant)).status, 401)
  refused(await replay(retiring), 'approval_authority_lost')
  assert.equal((await decide(h, retiring, 'approve')).code, 'approval_authority_lost')
  const pending = await hold()
  const before = await activity(h)
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: '*', do: 'blocked' }] })
  assert.equal((await decide(h, pending, 'approve')).code, 'policy_blocked')
  refused(await replay(approved), 'policy_blocked')
  await adopt(approvalPolicy())
  const waiting = await hold()
  const revoked = { agents: [], consents: [company.consent] }
  await adopt(autonomousPolicy(), { revoked })
  await h.restart()
  assert.equal((await decide(h, waiting, 'approve', revokedApproval.status)).code, revokedApproval.code)
  for (const r of [await call(), await replay(waiting), await replay(approved), await mcp('tools/list', {}, grant)])
    assert.equal(r.status, 401)
  const renewed = await accessToken(company, { act, scope, consent: 'renewed' })
  const owner = { cookie: h.owner }
  assert.equal((await h.send('/agents/api/pause', { paused: true }, owner)).value.paused.local, true)
  refused(await call(args, renewed), 'agents_paused')
  assert.equal((await h.send('/agents/api/pause', { paused: false }, owner)).value.paused.local, false)
  assert.equal((await call(args, renewed)).value.result.structuredContent.firstShortfallWeek, '2027-03-15')
  assert.equal((await h.send('/agents/api/agents/' + act.sub + '/revoke', {}, owner)).value.revoked, true)
  assert.equal((await call(args, renewed)).status, 401)
  const replacement = await accessToken(company, { act: { ...act, sub: 'replacement' }, scope, consent: 'replacement' })
  assert.equal((await call(args, replacement)).value.result.structuredContent.firstShortfallClosing, -1999)
  await adopt(approvalPolicy(), { revoked })
  assert.equal((await call()).status, 401)
  const stopped = await call(args, replacement)
  refused(stopped, 'approval_required')
  await pair(true)
  await h.restart()
  assert.equal((await decide(h, stopped, 'approve')).code, 'sponsor_unavailable')
  assert.equal((await replay(stopped, replacement)).status, 401)
  assert.equal((await call(args, replacement)).status, 401)
  assert.equal((await mcp('tools/list', {}, replacement)).status, 401)
  assert.deepEqual(await activity(h), before)
}

export async function eraseBuyer(h, { invoice, customer, bank }) {
  const subject = { kind: 'contact', id: customer.id }
  const preview = () => h.command('erasure.preview', subject)
  assert.ok((await preview()).blockers.some(b => b.id === invoice.id && b.reason === 'open balance'))
  // Close the obligation after the report date. Its historic balance survives.
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2027-03-12',
    amount: '30.26', bankAccountId: bank.id, allocations: [{ targetId: invoice.id, amount: '30.26' }] })
  const { blockers, fingerprint } = await preview()
  assert.deepEqual(blockers, [])
  const receipt = await h.command('erasure.execute', { ...subject, fingerprint, confirm: 'ERASE',
    requester: 'Synthetic buyer', channel: 'other', reason: 'Remove obsolete contact details' })
  assert.ok(receipt.id)
  assert.equal(await h.db.prepare('SELECT email FROM pt_contacts WHERE id=?').bind(customer.id).first('email'), '[erased]')
}

export async function projectionErasure(t) {
  const { h, call, grant, adopt } = await lab(t)
  const records = await seed(h)
  const { customer, invoice, bill, bank } = records
  const privateValues = [customer.id, invoice.id, bill.id, bank.id, customer.email, customer.name,
    'Private vendor', 'Private reference', 'Private purchase', 'Private reserve']
  const clean = value => {
    const text = JSON.stringify(value)
    for (const field of privateValues) assert.equal(text.includes(field), false, 'Private source or scenario disclosed')
  }
  const stored = async () => {
    for (const table of ['agent_door_audit', 'agent_door_events', 'agent_door_approvals', 'agent_door_usage'])
      clean((await h.db.prepare('SELECT * FROM ' + table).all()).results)
  }
  const input = { ...args, whatIf: [{ date: args.asOf, label: 'Private purchase', amount: '300' }], invoiceId: invoice.id }
  const original = await call(input)
  clean(original.value)
  const summary = noticed(original, 'whatIf', 'invoiceId').value.result.structuredContent
  assert.equal(summary.closing, -1999)
  await adopt(approvalPolicy())
  const approved = await call(input)
  refused(noticed(approved, 'whatIf', 'invoiceId'), 'approval_required')
  assert.equal((await decide(h, approved, 'approve')).state, 'executed')
  const replay = () => call(args, grant, approved.value.result.requestState)
  assert.deepEqual((await replay()).value.result.structuredContent, summary)
  const pending = await call(input)
  refused(noticed(pending, 'whatIf', 'invoiceId'), 'approval_required')
  await stored()
  await eraseBuyer(h, records)
  await h.restart()
  const before = await activity(h)
  assert.equal((await decide(h, pending, 'approve')).code, 'approval_evidence_changed')
  refused(await replay(), 'approval_evidence_changed')
  const fresh = await call()
  refused(fresh, 'approval_required')
  await measured(h, fresh, 'all', 'approval', 4, incompleteFacts)
  assert.equal((await decide(h, fresh, 'approve')).state, 'executed')
  const after = await call(args, grant, fresh.value.result.requestState)
  clean(after.value)
  assert.deepEqual(after.value.result.structuredContent, summary)
  await stored()
  assert.deepEqual(await activity(h), before)
}
