import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { decision, error } from './mcp-receivables.mjs'

export const name = 'pantry.payables.aging'
export const scope = 'payables-aging:read'
const september = '2026-09-30', october = '2026-10-31'
const labels = ['Current', '1–30 days', '31–60 days', '61–90 days', 'Over 90 days']

export async function lab(t) {
  const installation = await businessInstallation(t, { entry: t.entry })
  const { h, company, pair, adopt, mcp } = installation
  await pair()
  await adopt()
  const grant = await accessToken(company, { scope })
  const call = (args, bearer = grant, requestState) => mcp('tools/call', { name, arguments: args, requestState }, bearer)
  const read = async asOf => {
    const response = await call({ asOf })
    assert.equal(response.status, 200)
    assert.equal(error(response)?.code, undefined)
    const { structuredContent: result, content } = response.value.result
    assert.deepEqual(content, [{ type: 'text', text: JSON.stringify(result) }])
    assert.doesNotMatch(content[0].text, /private|@|vendor|contact|reference|memo|note|bank|journal|pantry:/i)
    assert.equal(result.authorizesPayment, false)
    assert.deepEqual(decision(response).classes.map(c => [c.class, c.facts]), [
      ['standard', { measure: 1 + result.bills.length + result.missingEvidence.postingCount }],
    ])
    return result
  }
  const activity = async () => {
    assert.deepEqual(h.mail, [])
    const { notifications, deliveries, ...books } = await h.db.prepare(`SELECT
      (SELECT count(*) FROM pt_audit) AS actions, (SELECT count(*) FROM pt_journal_entries) AS entries,
      (SELECT count(*) FROM pt_payments) AS payments, (SELECT count(*) FROM pt_allocations) AS allocations,
      (SELECT count(*) FROM pt_notifications) AS notifications, (SELECT count(*) FROM pt_deliveries) AS deliveries`).first()
    assert.deepEqual([notifications, deliveries], [0, 0])
    return books
  }
  assert.equal(error(await call({ asOf: september })).code, 'books_conflict')
  await h.command('entity.save', { legalName: 'Private lab', entityType: 'other', currency: 'CAD',
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  const empty = await read(september)
  assert.deepEqual([empty.missingEvidence.control, empty.controlBalance, empty.unexplained, empty.agrees],
    [true, null, null, false])
  await h.command('notification.preferences', { paymentReceived: false, billApproval: false })
  const { accounts } = await h.command('chart.start', {})
  const account = code => accounts.find(a => a.code === code).id
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'Private supplier', email: 'private@example.test' })
  const bank = await h.command('bank-account.save', { accountId: account('1000'), name: 'Private bank',
    institution: 'Private institution', numberLast4: '7654', openingDate: '2026-01-01', openingBalance: '0' })
  const expense = account('6200')
  const bill = (billDate, dueDate, amount, post = true) => h.command('bill.save', {
    vendorId: vendor.id, reference: 'Private ' + amount, memo: 'Private terms', billDate, dueDate, post,
    lines: [{ description: 'Private work', accountId: expense, amount }],
  })
  const payment = (date, amount, target, applied = amount) => h.command('payment.record', {
    direction: 'paid', date, amount, contactId: vendor.id, bankAccountId: bank.id, reference: 'Private payment',
    allocations: target ? [{ targetId: target.id, amount: applied }] : [],
  })
  return { ...installation, call, grant, read, activity, bill, payment, expense, vendor, bank }
}

async function revalue(h, bill) {
  const rate = (date, usdPerUnit) => h.command('currency.rate', { date, currency: 'EUR', usdPerUnit, source: 'Private lab rate' })
  const initial = await rate(bill.bill_date, '1.10'), closing = await rate(september, '1.12')
  const { documents: [worksheet] } = await h.command('currency.link', {
    kind: 'bill', targetId: bill.id, revision: bill.revision, rateId: initial.id, amount: '100.00', confirm: true,
  })
  const fx = await h.command('account.save', { code: '6900', name: 'Private exchange loss', type: 'expense' })
  const body = { id: worksheet.id, rateId: closing.id, accountId: fx.id }
  const review = await h.command('currency.revaluation-review', body)
  assert.deepEqual([review.loss, review.reversalDate, review.canApprove], [200, '2026-10-01', true])
  await h.command('currency.revaluation-approve', { ...body, revision: review.revision })
}

export async function payableJourney(t) {
  const { h, read, activity, bill, payment, expense, vendor } = await lab(t)
  const empty = await read('2025-12-31')
  assert.deepEqual([empty.predatesBooks, empty.bills, empty.controlBalance, empty.subledger, empty.unexplained, empty.agrees],
    [true, [], 0, 0, 0, false])
  const opening = await read(empty.booksStart)
  assert.deepEqual([opening.predatesBooks, opening.unexplained, opening.agrees], [false, 0, true])
  const first = await bill('2026-09-01', '2026-09-15', '120.37')
  const foreign = await bill('2026-09-01', september, '110.00')
  const voided = await bill('2026-09-03', '2026-09-03', '8.09')
  await bill('2026-09-01', '2026-09-02', '999.99', false)
  const paid = await payment('2026-09-11', '23.18', first, '20.07')
  await h.command('vendor-credit.record', { vendorId: vendor.id, date: '2026-09-12', amount: '14.04',
    reference: 'Private allowance', accountId: expense, allocations: [{ targetId: first.id, amount: '10.01' }] })
  await revalue(h, foreign)

  const check = async asOf => {
    const result = await read(asOf)
    const native = await h.view('reports/payables?to=' + asOf)
    const tb = await h.view('reports/trial-balance?basis=accrual&to=' + asOf)
    assert.equal(tb.balanced, true)
    assert.equal(result.controlBalance, -tb.rows.find(r => r.subtype === 'payable').net)
    assert.equal(result.controlBalance, native.control.balance)
    assert.equal(result.subledger, native.subledger)
    assert.equal(result.agrees, native.agrees)
    assert.equal(result.openTotal, native.itemsTotal)
    assert.equal(result.valuation, native.valuation ?? 0)
    assert.equal(result.unappliedPayments + result.unappliedCredits, native.unapplied)
    assert.deepEqual(result.buckets.map(b => b.open), native.totals)
    assert.deepEqual(result.bills.map(b => [b.billId, b.open]), native.items.map(i => [i.id, i.open]))
    return result
  }
  const partial = { billId: first.id, billDate: '2026-09-01', dueDate: '2026-09-15', daysOverdue: 15,
    bucket: labels[1], total: 12037, appliedPayments: 2007, appliedCredits: 1001, open: 9029 }
  const euro = { billId: foreign.id, billDate: '2026-09-01', dueDate: september, daysOverdue: 0,
    bucket: labels[0], total: 11000, appliedPayments: 0, appliedCredits: 0, open: 11000 }
  const old = await check(september)
  assert.deepEqual(old, {
    asOf: september, basis: 'accrual', unit: 'minor', currency: 'CAD', booksStart: '2026-01-01', predatesBooks: false,
    bills: [{ billId: voided.id, billDate: '2026-09-03', dueDate: '2026-09-03', daysOverdue: 27,
      bucket: labels[1], total: 809, appliedPayments: 0, appliedCredits: 0, open: 809 }, partial, euro],
    buckets: labels.map((bucket, i) => ({ bucket, count: [1, 2, 0, 0, 0][i], open: [11000, 9838, 0, 0, 0][i] })),
    current: 11000, overdue: 9838, unaged: 0, openTotal: 20838, valuation: 200, unappliedPayments: 311,
    unappliedCredits: 403, subledger: 20324, controlBalance: 20324, unexplained: 0, agrees: true,
    missingEvidence: { control: false, postingCount: 0, dueDateCount: 0 }, authorizesPayment: false,
  })
  await h.command('journal.reverse', { id: paid.journal_id, date: '2026-10-02', memo: 'Private reversal' })
  await h.command('journal.reverse', { id: voided.journal_id, date: '2026-10-03', memo: 'Private void' })
  await payment('2026-11-01', '110.00', foreign)
  await h.restart()
  const before = await activity()
  assert.deepEqual(await check(september), old)
  const rolled = await check('2026-10-01')
  assert.deepEqual([rolled.valuation, rolled.openTotal, rolled.subledger], [0, 20838, 20124])
  assert.equal((await check('2026-10-02')).openTotal, 22845)
  assert.deepEqual(await check(october), { ...old, asOf: october,
    bills: [{ ...partial, daysOverdue: 46, bucket: labels[2], appliedPayments: 0, open: 11036 },
      { ...euro, daysOverdue: 31, bucket: labels[2] }],
    buckets: labels.map((bucket, i) => ({ bucket, count: i === 2 ? 2 : 0, open: i === 2 ? 22036 : 0 })),
    current: 0, overdue: 22036, openTotal: 22036, valuation: 0, unappliedPayments: 0, subledger: 21633, controlBalance: 21633,
  })
  assert.deepEqual((await check('2026-11-01')).bills.map(b => b.billId), [first.id])
  for (const [days, band] of [[0, 0], [1, 1], [30, 1], [31, 2], [60, 2], [61, 3], [90, 3], [91, 4]]) {
    const asOf = new Date(Date.UTC(2026, 8, 15 + days)).toISOString().slice(0, 10)
    const row = (await check(asOf)).bills.find(b => b.billId === first.id)
    assert.deepEqual([row.daysOverdue, row.bucket], [days, labels[band]])
  }
  assert.deepEqual(await activity(), before)
}

export async function payableOpening(t) {
  const { h, read, bill, payment, activity } = await lab(t)
  // The move-in path fills a blank due date with the bill date. A staged
  // opening bill already appears in native aging before the posting exists.
  const pkg = { source: 'spreadsheet', cutoverDate: '2026-08-31', files: {
    unpaidBills: { name: 'opening.csv', content: 'number,party,date,due,open,original,account,taxDecision\nPrivate ref,Private supplier,2026-08-12,,17.03,20.00,2000,included' },
    trialBalance: { name: 'balance.csv', content: 'account,debit,credit\n6200,17.03,0\n2000,0,17.03' },
  } }
  const preview = await h.command('move-in.preview', pkg)
  assert.deepEqual(preview.refused, [])
  let imported = await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint })
  for (let n = 0; imported.job.state !== 'completed' && n < 10; n++)
    imported = await h.command('move-in.continue', { jobId: imported.job.id })
  assert.equal(imported.job.state, 'completed')
  const native = await h.view('reports/payables?to=' + september)
  assert.deepEqual([native.itemsTotal, native.items[0].due_date, native.control.balance], [1703, '2026-08-12', 0])
  // The report names the move that waits, and stops once it is signed off.
  const { moveWaiting, ...staged } = await read(september)
  assert.equal(moveWaiting.lastDayInOldBooks, pkg.cutoverDate)
  assert.deepEqual([staged.bills, staged.missingEvidence.postingCount, staged.unexplained, staged.agrees], [[], 1, 0, false])
  const { id, revision } = (await h.view('move-in')).cutovers.find(c => c.status === 'staged')
  await h.command('move-in.accept', { id, revision })
  assert.deepEqual(await read('2026-08-30'), { ...staged, asOf: '2026-08-30' })
  const accepted = await read(pkg.cutoverDate)
  assert.deepEqual(accepted.bills, [{ billId: native.items[0].id, billDate: '2026-08-12', dueDate: null,
    daysOverdue: null, bucket: null, total: 1703, appliedPayments: 0, appliedCredits: 0, open: 1703 }])
  assert.deepEqual(accepted.missingEvidence, { control: false, postingCount: 0, dueDateCount: 1 })
  assert.deepEqual([accepted.current, accepted.overdue, accepted.unaged, accepted.controlBalance,
    accepted.unexplained, accepted.agrees], [0, 0, 1703, 1703, 0, true])

  await bill(september, september, '25.00')
  const later = await bill('2026-10-01', '2026-10-15', '10.00')
  const early = await payment('2026-09-29', '1.23', later)
  const advance = await read(september)
  assert.deepEqual([advance.unappliedPayments, advance.unaged, advance.subledger, advance.controlBalance,
    advance.unexplained, advance.agrees], [123, 1703, 4080, 4080, 0, true])

  // Keep the distinct gap proof alongside the ambiguous opening. Only the
  // synthetic payment record is late. Its posted cash movement stays in September.
  await h.db.prepare('UPDATE pt_payments SET payment_date=? WHERE id=?').bind('2026-10-01', early.id).run()
  const before = await activity()
  const gap = await read(september)
  const report = await h.view('reports/payables?to=' + september)
  assert.deepEqual([report.itemsTotal, report.subledger, report.control.balance, report.agrees], [4203, 4203, 4080, false])
  assert.deepEqual([gap.current, gap.overdue, gap.unaged, gap.unappliedPayments], [2500, 0, 1703, 0])
  assert.deepEqual([gap.subledger, gap.controlBalance, gap.unexplained, gap.agrees], [4203, 4080, -123, false])
  assert.deepEqual(gap.missingEvidence, accepted.missingEvidence)
  assert.equal(gap.bills.some(b => b.billId === later.id), false)
  const next = await read(october)
  assert.deepEqual([next.unexplained, next.unaged, next.overdue, next.agrees], [0, 1703, 3377, true])
  assert.deepEqual(await activity(), before)
}
