import { incompleteFacts } from './agent-outcomes.mjs'
import { measured } from './agent-evidence.mjs'
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, result } from './close-routine.mjs'
import { lab as billLab, scope as billScope } from './mcp-payables.mjs'
import { decision, error, lab as invoiceLab, scope as invoiceScope, unnamed } from './mcp-receivables.mjs'

const june = '2026-06-30'
const args = { asOf: june }

function refused(response, code) {
  assert.equal(error(response)?.code, code)
  assert.equal(response.value.result?.structuredContent, undefined)
  assert.doesNotMatch(JSON.stringify(response.value), /invoiceId|billId|openTotal|controlBalance|subledger/)
}

function heldReads({ h, call, grant }) {
  const hold = async (bearer = grant) => {
    const r = await call({ ...args, count: 1, measure: 1 }, bearer)
    refused(r, 'approval_required')
    await measured(h, r, 'all', 'approval', 3, incompleteFacts)
    assert.ok(r.value.result.requestState)
    return r
  }
  const retry = (held, bearer = grant) => call(args, bearer, held.value.result.requestState)
  return { hold, retry }
}

async function independentReads({ h, company, call, mcp, grant }, netIncome) {
  const close = { name: 'pantry.close.inspect', arguments: { period: '2026-06' } }
  const trace = { name: 'pantry.report.inspect', arguments: {
    report: 'profit-and-loss', line: 'net-income', basis: 'accrual', from: '2026-06-01', to: june,
  } }
  const inspect = async (params, scope) => {
    refused(await mcp('tools/call', params, grant), 'insufficient_scope')
    const other = await accessToken(company, { scope })
    refused(await call(args, other), 'insufficient_scope')
    return result(await mcp('tools/call', params, other))
  }
  const native = await h.view('close/2026-06')
  const signed = await inspect(close, 'close:read')
  for (const { checks } of [native, signed])
    assert.equal(checks.find(c => c.key === 'subledgers').ok, false)
  const report = await inspect(trace, 'reports:inspect')
  assert.deepEqual([report.figure, report.total, report.ties], [netIncome, netIncome, true])
}

export async function agingControls(t, report) {
  const receivable = report === 'receivables'
  const lab = await (receivable ? invoiceLab : billLab)(t)
  const { h, call, read, adopt, company } = lab
  const post = receivable ? lab.issue : lab.bill
  const apply = receivable ? lab.receipt : lab.payment
  const activity = receivable ? lab.audit : lab.activity
  const owner = () => h.view('reports/' + report + '?to=' + june)

  await post('2026-06-01', june, '61.25')
  const tie = await read(june)
  assert.deepEqual([tie.currency, tie.current, tie.subledger, tie.controlBalance, tie.unexplained, tie.agrees],
    ['CAD', 6125, 6125, 6125, 0, true])
  const small = await post('2026-06-02', '2026-06-15', '2.87')
  const future = await post('2026-07-01', '2026-07-31', '10.00')
  const early = await apply('2026-06-29', '2.87', future)
  const advance = await read(june)
  assert.deepEqual([advance.openTotal, advance.unappliedPayments, advance.subledger, advance.controlBalance,
    advance.unexplained, advance.agrees], [6412, 287, 6125, 6125, 0, true])

  // A real discrepancy needs independent damage now. In this disposable
  // store only, delay the payment record without moving its June posting.
  // Both exist in July. No journal line or allocation is edited.
  await h.db.prepare('UPDATE pt_payments SET payment_date=? WHERE id=?').bind('2026-07-01', early.id).run()
  const before = await activity()
  const native = await owner()
  const gap = await read(june)
  assert.deepEqual([native.itemsTotal, native.subledger, native.control.balance, native.agrees], [6412, 6412, 6125, false])
  assert.deepEqual([gap.current, gap.overdue, gap.subledger, gap.controlBalance, gap.unexplained, gap.agrees],
    [6125, 287, 6412, 6125, -287, false])
  assert.deepEqual(gap.missingEvidence, { control: false, postingCount: 0, dueDateCount: 0 })
  const july = await read('2026-07-01')
  assert.deepEqual([july.subledger, july.controlBalance, july.unexplained, july.agrees], [7125, 7125, 0, true])

  // Two visible rows and one visible plus one withheld cost the same.
  const policy = approvalPolicy()
  await adopt({ ...policy, rules: [...policy.rules, { id: 'small', class: 'standard', max: 2, do: 'autonomous' }] })
  const within = await call({ asOf: '2026-06-01' })
  assert.equal(result(within).agrees, true)
  assert.deepEqual(decision(within).classes, [{ class: 'standard', rule: 'small', do: 'autonomous', facts: { measure: 2 } }])
  const { hold, retry } = heldReads(lab)
  const approved = await hold()
  assert.equal((await decide(h, approved, 'approve')).state, 'executed')
  assert.deepEqual(unnamed(result(await retry(approved))), gap)
  const pending = await hold()

  // Simulate a lost document link only in this disposable store. All ledger
  // entries, amounts and allocations stay intact, including the June gap.
  await h.db.prepare(receivable ? 'UPDATE pt_invoices SET journal_id=NULL WHERE id=?'
    : 'UPDATE pt_bills SET journal_id=NULL WHERE id=?').bind(small.id).run()
  assert.deepEqual(await owner(), native)
  const trial = await h.view('reports/trial-balance?basis=accrual&to=' + june)
  assert.equal(trial.balanced, true)
  const control = trial.rows.find(row => row.subtype === (receivable ? 'receivable' : 'payable'))
  assert.equal(receivable ? control.net : -control.net, native.control.balance)
  assert.equal((await decide(h, pending, 'approve')).code, 'approval_evidence_changed')
  refused(await retry(pending), 'approval_evidence_changed')
  refused(await retry(approved), 'approval_evidence_changed')

  const fresh = await hold()
  assert.equal((await decide(h, fresh, 'approve')).state, 'executed')
  await h.restart()
  const masked = unnamed(result(await retry(fresh)))
  assert.deepEqual(masked, { ...tie, agrees: false, missingEvidence: { control: false, postingCount: 1, dueDateCount: 0 } })

  const session = { cookie: h.owner }
  assert.equal((await h.send('/agents/api/pause', { paused: true }, session)).value.paused.local, true)
  refused(await retry(fresh), 'agents_paused')
  assert.equal((await h.send('/agents/api/pause', { paused: false }, session)).value.paused.local, false)
  await adopt()
  assert.deepEqual(await read(june), masked)
  // On July 1 the native control ties, but the signed read still lacks a posting.
  const next = await read('2026-07-01')
  const nextOwner = await h.view('reports/' + report + '?to=2026-07-01')
  assert.deepEqual([nextOwner.subledger, nextOwner.control.balance, nextOwner.agrees], [7125, 7125, true])
  assert.deepEqual([next.subledger, next.controlBalance, next.unexplained, next.agrees, next.missingEvidence.postingCount],
    [6838, 7125, 287, false, 1])
  await independentReads(lab, receivable ? 6412 : -6412)

  await adopt(policy, { revoked: { agents: [], consents: [company.consent] } })
  assert.equal((await retry(fresh)).status, 401)
  assert.equal((await call(args)).status, 401)
  const renewed = await accessToken(company, { scope: receivable ? invoiceScope : billScope, consent: 'renewed' })
  const last = await hold(renewed)
  assert.equal((await decide(h, last, 'approve')).state, 'executed')
  assert.deepEqual(unnamed(result(await retry(last, renewed))), masked)
  await lab.pair(true)
  await h.restart()
  assert.equal((await retry(last, renewed)).status, 401)
  assert.equal((await call(args, renewed)).status, 401)
  assert.deepEqual(await owner(), native)
  assert.deepEqual(await activity(), before)
  assert.deepEqual(h.mail, [])
}
