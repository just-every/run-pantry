import { revokedApproval } from './agent-outcomes.mjs'
import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { books } from './harness.mjs'

const period = '2026-05'
const kinds = ['estimates', 'materiality', 'reclassification', 'reopening']
const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
function result(r) {
  assert.equal(r.status, 200)
  assert.equal(error(r)?.code, undefined)
  return r.value.result.structuredContent
}

async function month(t, { period = '2026-05', currency, amount = '25', supported = true, deposits = false } = {}) {
  const installation = await businessInstallation(t, { entry: t.entry })
  const { h, pair, adopt, mcp } = installation
  await pair()
  await adopt()
  const { acct, state } = await books(h)
  if (currency) await h.command('entity.save', { revision: state.settings.entity.revision,
    legalName: 'Synthetic close book', entityType: 'other', currency,
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  const bank = deposits && await h.command('bank-account.save', { name: 'Synthetic checking', institution: 'Synthetic bank',
    accountId: acct['1000'], numberLast4: '1234', openingDate: '2026-03-31', openingBalance: '0' })
  const agent = await h.agent('Synthetic packet preparer')
  async function post(date, value, attach = true) {
    const doc = !deposits && attach && await h.command('document.upload', { name: 'rent-' + date + '.txt', mediaType: 'text/plain',
      base64: Buffer.from(`Synthetic rent on ${date}: ${value}`).toString('base64') })
    const draft = await h.command('journal.save-draft', { date, memo: deposits ? 'Synthetic sale' : 'Synthetic rent', ...(doc && { documentId: doc.id }),
      lines: [{ accountId: acct[deposits ? '1000' : '6100'], debit: value }, { accountId: acct[deposits ? '4000' : '3000'], credit: value }] })
    return h.command('journal.post', { id: draft.id, revision: draft.revision })
  }
  const previous = new Date(period + '-10T00:00:00Z')
  previous.setUTCMonth(previous.getUTCMonth() - 1)
  const prior = await post(previous.toISOString().slice(0, 10), '25'), current = await post(period + '-10', amount, supported)
  let statementId, proof
  if (deposits) {
    for (const [month, end, opening, closing] of [['04', '30', '0', '25'], ['05', '31', '25', '50']]) {
      const date = `2026-${month}-10`
      const { statement } = await h.command('statement.import', { bankAccountId: bank.id, fileName: month + '.csv',
        content: `Date,Description,Amount\n${date},Synthetic sale,25.00\n`, opening, closing, confirmLast4: '1234',
        start: `2026-${month}-01`, end: `2026-${month}-${end}` })
      statementId = statement.id
      const r = await h.view('reconciliation/' + statementId)
      await h.command('match.approve', { bankLineIds: [r.lines[0].id], journalLineIds: [r.postings.find(p => p.entry_date === date).id] })
      const completed = await h.command('reconciliation.complete', { statementId })
      assert.equal(completed.difference, 0)
      proof = completed.completed.id
    }
  }
  const prepare = () => agent.call('month-close', { period })
  const report = await prepare()
  const approve = p => h.command('proposal.decide', { id: p.id, revision: p.revision })
  const close = () => h.view('close/' + period)
  const call = (name, args, bearer) => mcp('tools/call', { name: 'pantry.' + name, arguments: args }, bearer)
  const inspect = async bearer => result(await call('close.inspect', { period }, bearer))
  const record = ({ idempotency_key, ...check }, bearer) => call('close.routine', { check, idempotency_key }, bearer)
  const audit = async () => (await h.view('activity')).audit.filter(e => e.action === 'close.routine-recorded')
  return { ...installation, agent, prior, current, statementId, proof, report, approve, post, prepare, close, call, inspect, record, audit }
}

const check = (task, note) => ({
  period, id: task.id, revision: task.revision, evidence: task.routine.evidence,
  entryId: task.routine.entries[0], note, idempotency_key: 'routine-' + task.judgment_kind,
})

async function clean(t) {
  const { h, agent, company, mcp, report, prepare, approve, prior, current, close, inspect, call, record, audit } = await month(t)
  const { packet } = report
  assert.equal((await prepare()).packet.id, packet.id)
  assert.deepEqual(report.variances, [])
  assert.deepEqual((await close()).tasks, [])
  await agent.call('proposals', { kind: packet.kind, summary: 'Copied packet', payload: packet.payload }, 400)
  await approve(packet)
  const initial = await inspect()
  assert.equal(initial.ready, false)
  assert.ok(initial.checks.every(c => c.ok))
  assert.deepEqual(initial.tasks.map(task => task.judgment_kind), kinds)
  for (const task of initial.tasks) {
    assert.equal(task.status, 'open')
    assert.deepEqual(task.routine.entries, [current.id])
    assert.deepEqual(task.routine.priorEntries, [prior.id])
  }
  for (const id of [prior.id, current.id]) {
    const journal = await mcp('resources/read', { uri: 'pantry://journal/' + id })
    const { record: entry } = JSON.parse(journal.value.result.contents[0].text)
    assert.deepEqual(entry.lines.map(l => [l.debit_cents, l.credit_cents]), [[2500, 0], [0, 2500]])
  }
  const [estimates, materiality, coding, reopening] = initial.tasks
  const first = check(estimates, 'Checked the posted rent and the empty recognition schedule list.')
  const legacy = await accessToken(company, { scope: 'close:read close:task journals:read' })
  const noJournals = await accessToken(company, { scope: 'close:read close:task close:routine' })
  const stops = (await inspect(noJournals)).stops
  assert.deepEqual(stops.map(s => [s.check, s.who, s.items.length]), [['judgments', 'owner or accountant', 4]])
  for (const token of [legacy, noJournals]) assert.ok((await inspect(token)).tasks.every(task => !task.routine))
  assert.equal((await record(first, legacy)).status, 403)
  assert.equal(error(await record(first, noJournals)).code, 'native_denied')
  assert.equal(error(await call('close.task', { id: estimates.id, revision: estimates.revision,
    note: first.note, done: true, idempotency_key: 'old-task' })).code, 'native_denied')
  assert.equal(error(await call('close.routine', { check: [first, first], idempotency_key: 'bulk' })).code, 'invalid_arguments')
  assert.equal(error(await record({ ...first, evidence: undefined, idempotency_key: 'missing' })).code, 'invalid_arguments')
  assert.equal(error(await record({ ...first, done: true, idempotency_key: 'extra' })).code, 'invalid_arguments')
  assert.equal(error(await record({ ...first, evidence: coding.routine.evidence, idempotency_key: 'wrong-check' })).code, 'books_conflict')
  assert.equal(error(await record({ ...first, entryId: prior.id, idempotency_key: 'wrong-month' })).code, 'books_conflict')
  assert.equal(error(await record({ ...first, note: ' ', idempotency_key: 'empty' })).code, 'invalid_record')
  assert.equal((await audit()).length, 0)
  const receipt = result(await record(first))
  assert.deepEqual([receipt.id, receipt.status], [estimates.id, 'done'])
  assert.equal((await close()).tasks.filter(t => t.status === 'done').length, 1)
  assert.equal(error(await record({ ...first, note: 'Different conclusion' })).code, 'idempotency_conflict')
  assert.equal(error(await record({ ...first, idempotency_key: 'stale' })).code, 'books_conflict')
  await h.restart()
  assert.deepEqual(result(await record(first)), receipt)
  assert.equal(error(await record(first, noJournals)).code, 'native_denied')
  assert.equal((await audit()).length, 1)
  result(await record(check(materiality, 'Compared both months of posted rent at 25.00.')))
  result(await record(check(coding, 'Compared the debit and equity credit on both rent entries.')))
  await h.command('period.lock', { period }, undefined, 409)
  const last = check(reopening, 'Confirmed the month is open and no one requested reopening.')
  result(await record(last))
  await h.restart()
  const ready = await close()
  assert.deepEqual([ready.status, ready.ready, ready.requests.length], ['open', true, 0])
  assert.ok(ready.tasks.every(task => task.done_by === 'agent:' + company.agentId && task.note.includes(current.id) && task.done_at))
  const events = await audit()
  assert.deepEqual(events.map(e => e.subject_id).sort(), ready.tasks.map(t => t.id).sort())
  for (const e of events) {
    const d = JSON.parse(e.detail)
    assert.equal(e.actor_kind, 'agent')
    assert.equal(e.actor_email, 'agent:' + company.agentId)
    assert.ok(d.business.operation && d.business.sponsor && d.business.policySequence === company.seq)
    assert.deepEqual(d.business.approvers, [])
    assert.equal(d.proposal, packet.id)
    assert.equal(d.entryId, current.id)
    assert.equal(d.evidence, initial.tasks.find(t => t.id === e.subject_id).routine.evidence)
  }
  const approvals = (await h.view('activity')).approvals
  assert.deepEqual(approvals.map(a => [a.subject_kind, a.subject_id, a.actor_email]).sort(), [
    ['journal', prior.id, 'owner@example.test'], ['journal', current.id, 'owner@example.test'],
    ['proposal', packet.id, 'owner@example.test'],
  ].sort())
  const narrow = await accessToken(company, { scope: 'close:read close:task close:routine journals:read' })
  assert.equal((await call('period.lock', { period, idempotency_key: 'no-lock' }, narrow)).status, 403)
  assert.equal((await h.command('period.lock', { period })).status, 'locked')
  assert.equal(error(await record({ ...last, idempotency_key: 'locked' })).code, 'period_locked')
  const request = await h.command('period.request-reopen', { period, reason: 'Investigate changed support' })
  assert.equal(request.requests[0].status, 'pending')
  assert.equal((await h.send('/api/pantry/command/period.decide-reopen', { id: request.requests[0].id, decision: 'approve' },
    { headers: { authorization: 'Bearer ' + agent.token } })).status, 401)
  const reopened = await h.command('period.decide-reopen', { id: request.requests[0].id, decision: 'approve' })
  assert.equal(reopened.ready, false)
  assert.ok(reopened.checks.some(c => c.key === 'routine-evidence' && !c.ok))
  await h.command('period.lock', { period }, undefined, 409)
  assert.deepEqual(h.mail, [])
}

async function missing(t) {
  const { h, report, approve, current, inspect, record, audit } = await month(t, { supported: false })
  assert.equal(Object.hasOwn(report.packet.payload.monthClose, 'routine'), false)
  await h.command('proposal.decide', { id: report.packet.id, revision: report.packet.revision, delegatePacket: true }, undefined, 409)
  assert.deepEqual((await inspect()).tasks, [])
  await approve(report.packet)
  const state = await inspect()
  assert.ok(state.checks.every(c => c.ok), 'the balanced unsupported journal passes the ordinary mechanical checks')
  assert.equal(state.tasks.length, 4)
  assert.ok(state.tasks.every(t => t.status === 'open' && !t.routine))
  const task = state.tasks.find(t => t.judgment_kind === 'reopening')
  const forged = { period, id: task.id, revision: task.revision, entryId: current.id, evidence: 'unsupported',
    note: 'A note alone cannot prove this check', idempotency_key: 'unsupported' }
  assert.equal(error(await record(forged)).code, 'native_denied')
  assert.equal((await audit()).length, 0)
  await h.command('period.lock', { period }, undefined, 409)
}

async function variance(t) {
  const { h, report, approve, agent, close, inspect, record, audit } = await month(t, { amount: '26' })
  assert.deepEqual(report.variances.map(v => v.changeCents), [100])
  await approve(report.packet)
  assert.ok((await inspect()).tasks.every(task => !task.routine), 'pending variance proposal still blocks')
  await approve(await agent.call('proposals/' + report.variances[0].proposalId))
  const [estimates, materiality, coding, reopening] = (await inspect()).tasks
  assert.equal(materiality.routine, undefined)
  assert.equal(coding.routine, undefined)
  const clear = check(reopening, 'Verified the request list is empty.')
  for (const task of [materiality, coding]) {
    assert.equal(error(await record({ ...clear, id: task.id, revision: task.revision, idempotency_key: task.id })).code, 'native_denied')
  }
  result(await record(clear))
  result(await record(check(estimates, 'No estimates on the schedule list.')))
  await h.command('period.lock', { period }, undefined, 409)
  assert.deepEqual((await close()).tasks.filter(t => t.status === 'open').map(t => t.judgment_kind), ['materiality', 'reclassification'])
  await h.command('close.task', { id: materiality.id, revision: materiality.revision, note: 'Reviewed the 1.00 change against the new rent.' })
  await h.command('close.task', { id: coding.id, revision: coding.revision, note: 'The new invoice supports the rent account.' })
  assert.equal((await close()).ready, true)
  assert.equal((await audit()).length, 2)
}

async function decide(h, pending, action, status = 200) {
  assert.equal(error(pending)?.code, 'approval_required')
  const path = '/agents/api/approvals/' + error(pending).approval.id
  const session = { cookie: h.owner }
  const { revision, summary_sha256 } = (await h.send(path, undefined, session)).value.approval
  const r = await h.send(path + '/' + action, { revision, summary_sha256 }, session)
  assert.equal(r.status, status)
  return status === 200 ? r.value.approval : r.value
}

const approvalPolicy = () => ({ ...heldPolicy(), rules: [heldPolicy().rules[0]] })

export { month, approvalPolicy, decide, error, result }

async function elected(t) {
  const { h, company, adopt, pair, report, approve, inspect, close, record, audit } = await month(t)
  await approve(report.packet)
  const [estimates, materiality, coding, reopening] = (await inspect()).tasks
  const args = check(estimates, 'Verified there are no estimates on file.')
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] })
  assert.equal(error(await record({ ...args, idempotency_key: 'deny' })).code, 'policy_blocked')
  await adopt(approvalPolicy())
  const rejected = { ...args, idempotency_key: 'reject' }
  assert.equal((await decide(h, await record(rejected), 'reject')).state, 'rejected')
  assert.equal(error(await record(rejected)).code, 'approval_rejected')
  const pending = await record(args)
  assert.equal((await audit()).length, 0)
  await h.restart()
  assert.equal((await decide(h, pending, 'approve')).state, 'executed')
  result(await record(args))
  const [event] = await audit()
  const { business } = JSON.parse(event.detail)
  assert.deepEqual(business.approvers, [business.sponsor])
  assert.equal(event.actor_email, 'agent:' + company.agentId)
  await adopt(heldPolicy())
  const reviewed = await record(check(materiality, 'Verified both rent totals are 25.00.'))
  assert.ok(reviewed.value.result._meta['com.runeditrun/review'])
  assert.equal(result(reviewed).status, 'done')
  await h.command('close.task-save', { id: coding.id, revision: coding.revision, title: coding.title })
  const edited = (await close()).tasks.find(t => t.id === coding.id)
  assert.equal(edited.routine, undefined)
  assert.equal(error(await record({ ...check(coding, 'Compare coding.'), revision: edited.revision })).code, 'native_denied')
  const remaining = check(reopening, 'No reopening requested.')
  await adopt(autonomousPolicy(), { paused: true })
  assert.equal(error(await record(remaining)).code, 'agents_paused')
  await adopt(approvalPolicy())
  const waiting = await record({ ...remaining, idempotency_key: 'waiting' })
  assert.equal(error(waiting).code, 'approval_required')
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  await h.restart()
  assert.equal((await decide(h, waiting, 'approve', revokedApproval.status)).code, revokedApproval.code)
  assert.equal((await record(remaining)).status, 401)
  assert.equal((await record(args)).status, 401)
  const renewed = await accessToken(company, { consent: 'new-close-consent' })
  assert.equal((await inspect(renewed)).ready, false)
  await pair(true)
  assert.equal((await record(remaining, renewed)).status, 401)
  assert.equal((await audit()).length, 2)
  assert.deepEqual((await close()).tasks.filter(t => t.status === 'open').map(t => t.id), [edited.id, reopening.id])
}

async function changed(t) {
  const { h, report, approve, inspect, close, record, audit, post, adopt } = await month(t)
  await approve(report.packet)
  const [estimates, materiality, coding, reopening] = (await inspect()).tasks
  const first = check(estimates, 'Verified no recognition schedules.')
  result(await record(first))
  await adopt(approvalPolicy())
  const held = await record(check(coding, 'Compared the matching expense splits.'))
  assert.equal(error(held).code, 'approval_required')
  // Add supported postings to both months. Even the same new totals and
  // unchanged task revisions cannot attest to the earlier set of entries.
  await post('2026-04-18', '4')
  await post('2026-05-18', '4')
  await h.restart()
  assert.equal((await decide(h, held, 'approve')).state, 'refused')
  await adopt()
  assert.equal(error(await record(check(reopening, 'No requests on the old packet.'))).code, 'native_denied')
  assert.equal((await audit()).length, 1)
  for (const task of [materiality, coding, reopening]) {
    await h.command('close.task', { id: task.id, revision: task.revision, note: 'Owner reviewed the new posted rent and close history.' })
  }
  const state = await close()
  assert.ok(state.tasks.every(t => t.status === 'done'))
  assert.deepEqual(state.checks.filter(c => !c.ok).map(c => c.key), ['routine-evidence'])
  assert.equal(state.ready, false)
  await h.command('period.lock', { period }, undefined, 409)
  const stale = state.tasks.find(t => t.id === estimates.id)
  await h.command('close.task', { id: stale.id, revision: stale.revision, done: false })
  const fresh = (await inspect()).tasks.find(t => t.id === stale.id)
  assert.equal(fresh.routine, undefined)
  assert.equal(error(await record({ ...first, revision: fresh.revision, idempotency_key: 'human-reopened' })).code, 'native_denied')
  await h.command('close.task', { id: fresh.id, revision: fresh.revision, note: 'Owner verified schedules after the extra rent posting.' })
  assert.equal((await close()).ready, true)
  assert.equal((await h.command('period.lock', { period })).status, 'locked')
}

async function estimate(t) {
  const { h, prepare, approve, inspect, record, audit } = await month(t)
  const costs = await h.command('account.save', { code: '2310', name: 'Synthetic accrued costs', type: 'liability' })
  const rent = (await h.view('state')).accounts.find(a => a.code === '6100')
  const schedule = await h.command('recognition.save', { kind: 'accrual', name: 'Synthetic rent adjustment',
    startDate: '2026-06-30', months: 1, amount: '10.00', balanceAccountId: costs.id, recognitionAccountId: rent.id })
  const fresh = await prepare()
  const review = fresh.judgments.find(j => j.kind === 'estimates')
  assert.deepEqual(review.evidence.schedules.map(s => [s.id, s.revision, s.amountCents]), [[schedule.id, schedule.revision, 1000]])
  await approve(fresh.packet)
  const state = await inspect()
  assert.ok(state.checks.every(c => c.ok))
  const [estimates, materiality] = state.tasks
  assert.equal(estimates.judgment_kind, 'estimates')
  assert.equal(estimates.routine, undefined)
  const comparison = check(materiality, 'Compared both months of rent.')
  result(await record(comparison))
  assert.equal(error(await record({ ...comparison, id: estimates.id, revision: estimates.revision, idempotency_key: 'estimate' })).code, 'native_denied')
  assert.equal((await audit()).length, 1)
  const retained = (await h.view('recognition?to=2026-05-31')).schedules.find(s => s.id === schedule.id)
  assert.deepEqual([retained.status, retained.revision, retained.amount_cents], ['awaiting-approval', schedule.revision, 1000])
  await h.command('period.lock', { period }, undefined, 409)
}

async function stalePacket(t) {
  const { h, report, post, close, prepare, approve } = await month(t)
  const { packet } = report
  await post('2026-04-18', '4')
  await post('2026-05-18', '4')
  await h.command('proposal.decide', { id: packet.id, revision: packet.revision }, undefined, 409)
  assert.deepEqual((await close()).tasks, [])
  const fresh = await prepare()
  assert.notEqual(fresh.packet.id, packet.id)
  await approve(fresh.packet)
  assert.equal((await close()).tasks.filter(t => t.status === 'open' && t.routine).length, 4)
}

async function disputed(t) {
  const { h, statementId, proof, report, approve, inspect, record, audit } = await month(t, { deposits: true })
  assert.deepEqual(report.reconciliations.map(s => s.status), ['done', 'done'])
  await approve(report.packet)
  const { tasks } = await inspect()
  assert.deepEqual(tasks.map(t => t.judgment_kind), kinds)
  result(await record(check(tasks[1], 'Compared the two cleared 25.00 deposits.')))
  const second = check(tasks[2], 'Verified the same income and checking accounts.')
  await h.command('reconciliation.undo', { statementId, reconciliationIds: [proof], reason: 'Disputed May match' })
  const open = await inspect()
  assert.deepEqual(open.checks.filter(c => !c.ok).map(c => c.key), ['bank', 'routine-evidence'])
  assert.equal(error(await record(second)).code, 'native_denied')
  const corrected = await h.command('reconciliation.complete', { statementId })
  assert.notEqual(corrected.completed.id, proof)
  assert.deepEqual((await inspect()).checks.filter(c => !c.ok).map(c => c.key), ['routine-evidence'])
  assert.equal((await audit()).length, 1)
  await h.command('period.lock', { period }, undefined, 409)
}

async function proposalPeriods(t) {
  const period = '2026-11'
  const { h, agent, current, report, approve, inspect, close, record, audit, adopt, call } = await month(t, { period })
  const note = month => agent.call('proposals', { kind: 'variance-note', summary: 'Compare rent',
    payload: { period: month, citations: [current.id], body: 'Synthetic comparison with November rent.' } })
  const december = await note('2026-12')
  await approve(report.packet)
  const blockers = async () => (await close()).checks.find(c => c.key === 'proposals').items.map(i => i.id)
  assert.deepEqual(await blockers(), [])
  assert.deepEqual((await h.view('close/2026-12')).checks.find(c => c.key === 'proposals').items.map(i => i.id), [december.id])
  const initial = await inspect()
  assert.ok(initial.checks.every(c => c.ok))
  assert.deepEqual(initial.tasks.map(t => t.judgment_kind), kinds)
  const finding = task => ({ ...check(task, task.routine.fact), period })
  await adopt(approvalPolicy())
  const held = await record(finding(initial.tasks[0]))
  assert.equal(error(held).code, 'approval_required')
  const november = await note(period)
  await h.restart()
  assert.deepEqual(await blockers(), [november.id])
  assert.ok((await close()).tasks.every(t => !t.routine))
  assert.equal((await decide(h, held, 'approve')).state, 'refused')
  assert.equal((await audit()).length, 0)
  await adopt()
  assert.ok((await inspect()).tasks.every(t => !t.routine))
  await approve(november)
  for (const task of (await inspect()).tasks) {
    result(await record({ ...finding(task), idempotency_key: 'fresh-' + task.id }))
  }
  await h.restart()
  assert.equal((await inspect()).ready, true)
  assert.equal((await audit()).length, 4)
  await adopt(approvalPolicy())
  const heldLock = await call('period.lock', { period, idempotency_key: 'lock-before-note' })
  assert.equal(error(heldLock).code, 'approval_required')
  const late = await note(period)
  await h.restart()
  assert.equal((await decide(h, heldLock, 'approve')).state, 'refused')
  assert.equal((await close()).status, 'open')
  await h.command('period.lock', { period }, undefined, 409)
  await h.command('proposal.decide', { id: late.id, revision: late.revision, decision: 'reject' })
  const unknown = await note('2026-13')
  assert.deepEqual(await blockers(), [unknown.id])
  await h.command('period.lock', { period }, undefined, 409)
  await h.command('proposal.decide', { id: unknown.id, revision: unknown.revision, decision: 'reject' })
  assert.equal((await close()).ready, true)
  assert.equal((await h.command('period.lock', { period })).status, 'locked')
  await h.restart()
  assert.equal((await close()).status, 'locked')
  assert.equal((await agent.call('proposals/' + december.id)).status, 'proposed')
  await h.command('close.tasks', { period, title: 'Late task' }, undefined, 409)
}

async function crossMonthEffects(t) {
  const { h } = await businessInstallation(t, { entry: t.entry })
  const { acct } = await books(h)
  const agent = await h.agent('Synthetic settlement reviewer')
  const bank = await h.command('bank-account.save', { name: 'Synthetic checking', institution: 'Synthetic bank',
    accountId: acct['1000'], numberLast4: '1234', openingDate: '2026-10-31', openingBalance: '0' })
  const lines = [{ accountId: acct['1000'], debit: '25' }, { accountId: acct['4000'], credit: '25' }]
  const draft = await h.command('journal.save-draft', { date: '2026-11-30', memo: 'Synthetic sale', lines })
  await h.command('journal.post', { id: draft.id, revision: draft.revision })
  const { statement } = await h.command('statement.import', { bankAccountId: bank.id, fileName: 'December.csv',
    content: 'Date,Description,Amount\n2026-12-02,Synthetic deposit,25.00\n', opening: '0', closing: '25',
    confirmLast4: '1234', start: '2026-12-01', end: '2026-12-31' })
  const r = await h.view('reconciliation/' + statement.id)
  const match = await agent.call('proposals', { kind: 'match', summary: 'December deposit',
    payload: { period: '2026-12', bankLineIds: [r.lines[0].id], journalLineIds: [r.postings.find(p => p.entry_date === '2026-11-30').id] } })
  const blockers = async month => (await h.view('close/2026-' + month)).checks.find(c => c.key === 'proposals').items.map(i => i.id)
  assert.deepEqual(await blockers('10'), [])
  assert.deepEqual(await blockers('11'), [match.id])
  assert.deepEqual(await blockers('12'), [match.id])
  await h.command('proposal.decide', { id: match.id, revision: match.revision, decision: 'reject' })
  assert.deepEqual(await blockers('11'), [])

  const doc = await h.command('document.upload', { name: 'sale.txt', mediaType: 'text/plain',
    base64: Buffer.from('Synthetic sale').toString('base64') })
  const supported = await h.command('journal.save-draft', { date: '2026-11-21', memo: 'Supported sale', documentId: doc.id, lines })
  const action = await agent.call('proposals', { kind: 'journal', summary: 'December posting',
    payload: { action: 'post-draft', id: supported.id, revision: supported.revision, date: '2026-12-01' } })
  assert.deepEqual(await blockers('10'), [])
  assert.deepEqual(await blockers('11'), [action.id], 'native draft date controls posting')
  await h.command('proposal.decide', { id: action.id, revision: action.revision, decision: 'reject' })

  const journal = await agent.call('proposals', { kind: 'journal', summary: 'December review',
    payload: { period: '2026-12', date: '2026-10-31', documentId: doc.id, passages: ['Synthetic sale'], memo: 'Sale', lines } })
  assert.deepEqual(await blockers('09'), [])
  assert.deepEqual(await blockers('10'), [journal.id])
  assert.deepEqual(await blockers('11'), [journal.id], 'earlier posting changes balances carried into November')
  await h.command('proposal.decide', { id: journal.id, revision: journal.revision, decision: 'reject' })

  const customer = await h.command('contact.save', { kind: 'customer', name: 'Synthetic Studio', termsDays: 30 })
  const sale = { customerId: customer.id, lines: [{ description: 'Design', quantity: '1', rate: '25', accountId: acct['4000'], taxCode: 'exempt' }] }
  const original = await h.command('invoice.save-draft', { ...sale, issueDate: '2026-11-10' })
  await h.command('invoice.approve', { id: original.id, revision: original.revision })
  await h.command('invoice.issue', { id: original.id })
  const credit = await h.command('invoice.save-draft', { ...sale, issueDate: '2026-12-10', kind: 'credit', creditFor: original.id })
  const approved = await h.command('invoice.approve', { id: credit.id, revision: credit.revision })
  const payment = await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-12-11',
    amount: '25', bankAccountId: bank.id, reference: 'December deposit', allocations: [] })
  for (const payload of [
    { action: 'issue-invoice', id: approved.id, revision: approved.revision },
    { action: 'allocate-payment', id: payment.id, allocations: [{ targetId: original.id, amount: '25' }] },
  ]) {
    const pending = await agent.call('proposals', { kind: 'journal', summary: 'December settlement', payload })
    assert.deepEqual(await blockers('10'), [])
    assert.deepEqual(await blockers('11'), [pending.id], 'November receivable is affected')
    await h.command('proposal.decide', { id: pending.id, revision: pending.revision, decision: 'reject' })
  }

  const future = await agent.call('proposals', { kind: 'journal', summary: 'December sale', payload: { ...journal.payload, date: '2026-12-03' } })
  assert.deepEqual(await blockers('11'), [])
  for (const refs of [[], future.refs.slice(1), [...future.refs, { kind: 'document', id: 'missing' }],
    future.refs.map(r => r.revision ? { ...r, revision: 'stale' } : r)]) {
    await h.db.prepare('UPDATE pt_proposals SET refs = ? WHERE id = ?').bind(JSON.stringify(refs), future.id).run()
    assert.deepEqual(await blockers('11'), [future.id])
  }
  await h.db.prepare('UPDATE pt_proposals SET refs = ? WHERE id = ?').bind(JSON.stringify(future.refs), future.id).run()
  // Simulate retained data that the current filing door cannot produce.
  for (const payload of ['{', 'null', '{"action":"unknown","date":"2026-12-01"}']) {
    await h.db.prepare('UPDATE pt_proposals SET payload = ? WHERE id = ?').bind(payload, future.id).run()
    assert.deepEqual(await blockers('09'), [future.id])
  }
}

export const routineJourneys = [
  ['PAN-13 cross-month effects and unclassified proposals block close', crossMonthEffects],
  ['PAN-13 December variance leaves November routine checks and lock available', proposalPeriods],
  ['AGENT-005 a schedule retains human estimate review even with a clean tie', estimate],
  ['AGENT-005 changed sources require fresh packet approval even when totals still agree', stalePacket],
  ['AGENT-005 undoing and replacing a reconciliation invalidates its routine evidence', disputed],
  ['AGENT-005 missing source documents cannot be replaced by a note', missing],
  ['AGENT-005 materiality and coding changes need a decision even after variance approval', variance],
  ['AGENT-005 sponsor approval, review, refusal, withdrawal and Stop govern each check', elected],
  ['AGENT-005 changed books invalidate held and recorded evidence before lock', changed],
  ['AGENT-005 documented routine checks require separate grants and survive replay and restart through lock', clean],
]
