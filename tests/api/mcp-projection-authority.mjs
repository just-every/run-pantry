import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide } from './close-routine.mjs'
import { decision, error } from './mcp-receivables.mjs'
import { activity, args, lab, name, scope, seed } from './mcp-cash-projection.mjs'

function refused(r, code) {
  assert.equal(error(r)?.code, code)
  assert.equal(r.value.result?.structuredContent, undefined)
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
  const other = company.surface.tools.filter(t => t.name !== name)
  const existing = [...new Set([...other.map(t => t.scope), ...company.resourceScopes])].join(' ')
  for (const prior of ['cash-flow:read', 'close:packet', 'receivables-aging:read payables-aging:read', existing]) {
    const token = await accessToken(company, { scope: prior })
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
    assert.equal((await call(args, await accessToken(company, { scope, ...overrides }))).status, 401)
  for (const input of [{}, { asOf: '2027-02-29' }, { asOf: 1 }, { asOf: '2027-03-01T00:00:00Z' }])
    refused(await call(input), 'invalid_arguments')
  assert.equal(await usage(h), 0)

  const small = { id: 'small', class: 'standard', max: 3, do: 'autonomous' }
  const block = { id: 'block', class: '*', do: 'blocked' }
  await adopt({ ...autonomousPolicy(), rules: [block, small] })
  const over = await call({ ...args, limit: 1, measure: 1, count: 1 })
  refused(over, 'policy_blocked')
  assert.equal(decision(over).classes[0].facts.measure, 4)
  assert.equal(await usage(h), 0)
  const within = await call({ asOf: '2027-02-21' })
  assert.equal(decision(within).classes[0].facts.measure, 3)
  assert.equal(within.value.result.structuredContent.firstShortfallClosing, -5025)
  await adopt({ ...autonomousPolicy(), rules: [block, { ...small, max: 4 }] })
  const allowed = await call()
  const full = await mcp('tools/call', { name, arguments: { ...args, threshold: '1000', includePayroll: true,
    whatIf: [{ date: args.asOf, label: 'Private scenario', amount: '900' }], bankAccountId: bank.id, includeRows: true } })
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
    assert.equal(decision(r).classes[0].facts.measure, 4)
    assert.ok(r.value.result.requestState)
    return r
  }
  const replay = (r, bearer = grant, input = args) => call(input, bearer, r.value.result.requestState)
  const initial = await hold()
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
  assert.equal((await decide(h, approved, 'approve')).state, 'executed')
  assert.equal((await replay(approved)).value.result.structuredContent.firstShortfallWeek, '2027-03-15')
  refused(await replay(approved, grant, { asOf: '2027-03-02' }), 'invalid_arguments')
  refused(await replay(approved, await accessToken(company, { scope: 'cash-flow:read' })), 'insufficient_scope')
  refused(await replay(approved, await accessToken(company, { scope, consent: 'other' })), 'approval_evidence_changed')
  await schedule('2027-03-19')
  assert.deepEqual(await closes(), earlier)
  refused(await replay(approved), 'approval_evidence_changed')
  assert.equal(await usage(h), 1, 'only the approved read consumes usage')

  const pending = await hold()
  const before = await activity(h)
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: '*', do: 'blocked' }] })
  assert.equal((await decide(h, pending, 'approve')).code, 'approval_evidence_changed')
  refused(await replay(approved), 'policy_blocked')
  await adopt(approvalPolicy())
  const waiting = await hold()
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  await h.restart()
  assert.equal((await decide(h, waiting, 'approve', 409)).code, 'approval_expired')
  for (const r of [await call(), await replay(waiting), await replay(approved), await mcp('tools/list', {}, grant)])
    assert.equal(r.status, 401)
  const renewed = await accessToken(company, { scope, consent: 'renewed' })
  const owner = { cookie: h.owner }
  assert.equal((await h.send('/agents/api/pause', { paused: true }, owner)).value.paused.local, true)
  refused(await call(args, renewed), 'agents_paused')
  assert.equal((await h.send('/agents/api/pause', { paused: false }, owner)).value.paused.local, false)
  assert.equal((await call(args, renewed)).value.result.structuredContent.firstShortfallWeek, '2027-03-15')
  assert.equal((await h.send('/agents/api/agents/' + company.agentId + '/revoke', {}, owner)).value.revoked, true)
  assert.equal((await call(args, renewed)).status, 401)
  const replacement = await accessToken({ ...company, agentId: 'replacement' }, { scope, consent: 'replacement' })
  assert.equal((await call(args, replacement)).value.result.structuredContent.firstShortfallClosing, -1999)
  await pair(true)
  await h.restart()
  assert.equal((await call(args, replacement)).status, 401)
  assert.equal((await mcp('tools/list', {}, replacement)).status, 401)
  assert.deepEqual(await activity(h), before)
}
