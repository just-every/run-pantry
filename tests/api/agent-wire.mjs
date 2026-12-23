// Additional assertions for the paired door only. Never infer the expected
// privacy boundary from the answer under test.
import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { listEvents } from '../../src/modules/agent-door/events.ts'
import { operatorAuthPeople } from '../../src/modules/agent-door/operator-people.ts'
import { approvalPolicy, decide, result } from './close-routine.mjs'
import { decision, error, lab, scope } from './mcp-receivables.mjs'
import { auditRow, measured, relay, revocable } from './agent-evidence.mjs'

// The owner's Business needs the classes of a waiting request, so the agent that
// carries them sees how many records its read would open. Nothing else is told.
function besidesClasses(value) {
  const copy = structuredClone(value), meta = copy.result?._meta?.['com.runeditrun/error']
  const said = copy.result?.content?.[0], text = said && JSON.parse(said.text)
  for (const held of [meta, text]) if (held?.business_request) {
    const { classes } = held.business_request.arguments
    for (const item of classes) assert.deepEqual(item, { class: item.class, facts: { measure: item.facts.measure } })
    assert.ok(classes.every(item => ['standard', 'sensitive'].includes(item.class) && Number.isSafeInteger(item.facts.measure)))
    delete held.business_request.arguments.classes
  }
  if (said) said.text = text
  return JSON.stringify(copy)
}

export function withheld(r, code) {
  assert.equal(error(r)?.code, code)
  assert.equal(r.value.result?.structuredContent, undefined)
  assert.doesNotMatch(besidesClasses(r.value), /"measure"|openTotal|invoiceId|billId|subledger|businessAuthority|tokenId|com.runeditrun\/receipt/)
  for (const item of r.value.result?._meta?.['com.runeditrun/decision']?.classes ?? []) assert.deepEqual(item.facts, {})
}

// Pantry deliberately omits events. Check both the production refusal and
// the shared projection over this same installation's retained rows.
export async function approvalEvents({ h, mcp }, id) {
  const denied = await mcp('tools/call', { name: 'pantry.events.list', arguments: {} })
  withheld(denied, 'capability_not_declared')
  const saved = JSON.parse(await h.db.prepare('SELECT saved FROM agent_door_approvals WHERE id=?').bind(id).first('saved'))
  const events = await h.db.prepare('SELECT event FROM agent_door_events WHERE uri=? ORDER BY sequence')
    .bind(h.origin + '/agents/approvals/' + id).all()
  const raw = events.results.map(row => JSON.parse(row.event))
  assert.deepEqual(raw.map(e => e.type), ['approval.pending', 'approval.decided'])
  for (const e of raw) assert.deepEqual(e.classes, saved.classes)
  const people = operatorAuthPeople({ db: h.db })
  const person = await people.person(saved.principal.person.id)
  assert.ok(person?.active)
  const view = await listEvents({ options: { db: h.db, origin: h.origin, people } }, { ...saved.principal, person }, undefined, 200)
  for (const e of raw) {
    const shown = view.events.find(item => item.id === e.id)
    assert.deepEqual(shown, { ...e, classes: e.classes.map(item => ({ class: item.class })) })
  }
}

export async function agingWire(t) {
  const installation = await lab(t)
  const { h, call, company, issue, adopt, read, audit } = installation
  await issue('2026-09-01', '2026-09-12', '15')
  await issue('2026-09-14', '2026-09-30', '20')
  const native = await h.view('reports/receivables?to=2026-09-30')
  const before = await audit()
  const small = { asOf: '2026-09-13' }, large = { asOf: '2026-09-30' }
  const expected = await read(large.asOf)
  assert.equal(expected.openTotal, native.itemsTotal)
  assert.equal(expected.openTotal, 3500)
  const blocked = { ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] }
  await adopt(blocked)
  const withoutId = r => { const { id, ...answer } = decision(r); assert.ok(id); return answer }
  const denied = []
  for (const [args, count] of [[small, 2], [large, 3]]) {
    const r = await call(args)
    withheld(r, 'policy_blocked')
    await measured(h, r, 'deny', 'blocked', count, {})
    denied.push(withoutId(r))
  }
  assert.deepEqual(denied[0], denied[1])
  await adopt(approvalPolicy())
  const { grant, retire } = await revocable(installation, { scope })
  const renewed = await accessToken(company, { scope })
  const retry = (r, args) => call(args, renewed, r.value.result.requestState)
  const holds = []
  for (const [args, count] of [[small, 2], [large, 3]]) {
    const r = await call(args, grant)
    withheld(r, 'approval_required')
    await measured(h, r, 'all', 'approval', count, {})
    const again = await retry(r, args)
    withheld(again, 'approval_required')
    assert.equal(error(again).approval.id, error(r).approval.id)
    assert.deepEqual(withoutId(again), withoutId(r))
    holds.push(r)
  }
  const [first, second] = holds
  assert.deepEqual(withoutId(first), withoutId(second))
  assert.equal((await decide(h, first, 'reject')).state, 'rejected')
  withheld(await retry(first, small), 'approval_rejected')
  const approved = await decide(h, second, 'approve')
  assert.equal(approved.state, 'executed')
  await h.restart()
  const response = await retry(second, large)
  assert.deepEqual(result(response), expected)
  assert.deepEqual(decision(response).classes[0].facts, { measure: 3 })
  const receipt = response.value.result._meta['com.runeditrun/receipt']
  const original = JSON.parse(await h.db.prepare('SELECT result FROM agent_door_approvals WHERE id=?').bind(approved.id).first('result')).receipt
  assert.ok(original.id)
  assert.equal(receipt.id, original.id)
  assert.equal(receipt.decision_id, approved.decision_id)
  assert.equal(receipt.approval_id, approved.id)
  assert.deepEqual((await retry(second, large)).value.result._meta['com.runeditrun/receipt'], receipt)
  const row = await auditRow(h, approved.decision_id)
  assert.equal(row.outcome, 'pending')
  assert.deepEqual(row.classes, approved.classes)
  const execution = (await relay(installation)).find(item => item.execution_of === approved.decision_id)
  assert.equal(execution.outcome, 'done')
  const usage = () => h.db.prepare('SELECT classes FROM agent_door_usage WHERE decision_id=?').bind(execution.id).first('classes')
  assert.deepEqual(JSON.parse(await usage()), approved.classes)
  await approvalEvents(installation, error(first).approval.id)
  await approvalEvents(installation, approved.id)
  await retire()
  assert.equal((await call(large, grant)).status, 401)
  withheld(await retry(second, large), 'approval_authority_lost')
  assert.deepEqual(JSON.parse(await usage()), approved.classes)
  assert.deepEqual(await h.view('reports/receivables?to=2026-09-30'), native)
  assert.equal(await audit(), before)
  assert.deepEqual(h.mail, [])
}
