import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'

export const name = 'pantry.receivables.aging'
export const scope = 'receivables-aging:read'
export const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
export const decision = r => r.value.result._meta['com.runeditrun/decision']
/** The report without the two names each open invoice carries. */
export const unnamed = report => report.invoices ? { ...report, invoices: report.invoices.map(({ number, customer, ...row }) => row) } : report
const september = '2026-09-30', october = '2026-10-31'
const labels = ['Current', '1–30 days', '31–60 days', '61–90 days', 'Over 90 days']

export async function lab(t) {
  const installation = await businessInstallation(t, { entry: t.entry })
  const { company, pair, adopt, h, mcp } = installation
  await pair()
  await adopt()
  const grant = await accessToken(company, { scope })
  const call = (args, bearer = grant, requestState) => mcp('tools/call', { name, arguments: args, requestState }, bearer)
  const read = async asOf => {
    const r = await call({ asOf })
    assert.equal(r.status, 200)
    assert.equal(error(r)?.code, undefined)
    const { structuredContent: answer, content } = r.value.result
    assert.deepEqual(content, [{ type: 'text', text: JSON.stringify(answer) }])
    // Each open invoice carries its own number and its customer's name. Everything else stays masked.
    const result = unnamed(answer)
    for (const { invoiceId, number, customer } of answer.invoices)
      assert.deepEqual({ number, name: customer }, { ...await h.db.prepare('SELECT i.number, c.name FROM pt_invoices i JOIN pt_contacts c ON c.id=i.customer_id WHERE i.id=?').bind(invoiceId).first() })
    assert.doesNotMatch(JSON.stringify(result), /private|@|INV-|customer|contact|journal|memo|reference|pantry:\/\//i)
    assert.deepEqual(decision(r).classes.map(c => [c.class, c.facts]), [
      ['standard', { measure: 1 + result.invoices.length + result.missingEvidence.postingCount }],
    ])
    return result
  }
  const audit = () => h.db.prepare('SELECT count(*) FROM pt_audit').first('count(*)')
  assert.equal(error(await call({ asOf: september })).code, 'books_conflict')
  await h.command('entity.save', { legalName: 'Private Lab', entityType: 'other', currency: 'CAD',
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  const noChart = await read(september)
  assert.equal(noChart.missingEvidence.control, true)
  assert.deepEqual([noChart.controlBalance, noChart.unexplained, noChart.agrees], [null, null, false])
  const { accounts } = await h.command('chart.start', {})
  const acct = code => accounts.find(a => a.code === code).id
  await h.command('notification.preferences', { paymentReceived: false, billApproval: false })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Private buyer', email: 'buyer@example.test' })
  const bank = await h.command('bank-account.save', { name: 'Private bank', accountId: acct('1000'),
    institution: 'Lab', numberLast4: '1234', openingDate: '2026-01-01', openingBalance: '0' })
  const draft = (issueDate, dueDate, rate, creditFor) => h.command('invoice.save-draft', {
    customerId: customer.id, issueDate, dueDate, memo: 'Private terms', ...(creditFor && { kind: 'credit', creditFor }),
    lines: [{ description: 'Private services', quantity: '1', rate, accountId: acct('4000'), taxCode: 'exempt' }],
  })
  const issue = async (...args) => {
    const { id, revision } = await draft(...args)
    await h.command('invoice.approve', { id, revision })
    return h.command('invoice.issue', { id })
  }
  const receipt = (date, amount, invoice) => h.command('payment.record', {
    direction: 'received', date, amount, contactId: customer.id, bankAccountId: bank.id,
    reference: 'Private receipt', allocations: invoice ? [{ targetId: invoice.id, amount }] : [],
  })
  return { ...installation, grant, read, call, audit, bank, draft, issue, receipt }
}

export async function agingJourney(t) {
  const { h, mcp, company, grant, read, audit, issue, receipt, bank, draft } = await lab(t)
  const empty = await read('2025-12-31')
  assert.deepEqual([empty.predatesBooks, empty.invoices, empty.controlBalance, empty.subledger, empty.unexplained, empty.agrees],
    [true, [], 0, 0, 0, false])
  const opening = await read(empty.booksStart)
  assert.deepEqual([opening.predatesBooks, opening.unexplained, opening.agrees], [false, 0, true])
  const first = await issue('2026-09-01', '2026-09-15', '120.37')
  await receipt('2026-09-10', '20.07', first)
  const second = await issue('2026-09-12', september, '50.12')
  await draft('2026-09-01', '2026-09-02', '999')
  const voided = await issue('2026-09-11', '2026-09-11', '8')
  await h.command('invoice.void', { id: voided.id, revision: voided.revision, date: '2026-09-14', reason: 'Private cancellation' })
  const check = async asOf => {
    const result = await read(asOf)
    const native = await h.view('reports/receivables?to=' + asOf)
    const tb = await h.view('reports/trial-balance?basis=accrual&to=' + asOf)
    assert.equal(tb.balanced, true)
    assert.equal(result.controlBalance, tb.rows.find(row => row.subtype === 'receivable').net)
    assert.equal(result.controlBalance, native.control.balance)
    assert.equal(result.subledger, native.subledger)
    assert.equal(result.agrees, native.agrees)
    assert.equal(result.openTotal, native.itemsTotal)
    assert.equal(result.unappliedPayments + result.unappliedCredits, native.unapplied)
    assert.deepEqual(result.buckets.map(b => b.open), native.totals)
    assert.deepEqual(result.invoices.map(i => [i.invoiceId, i.open]), native.items.map(i => [i.id, i.open]))
    return result
  }
  const old = await check(september)
  const partial = { invoiceId: first.id, issueDate: '2026-09-01', dueDate: '2026-09-15', daysOverdue: 15,
    bucket: labels[1], total: 12037, appliedPayments: 2007, appliedCredits: 0, open: 10030 }
  const buckets = totals => labels.map((bucket, i) => ({ bucket, count: totals[i] ? 1 : 0, open: totals[i] }))
  assert.deepEqual(old, {
    asOf: september, currency: 'CAD', unit: 'minor', basis: 'accrual', booksStart: '2026-01-01', predatesBooks: false,
    invoices: [partial, { invoiceId: second.id, issueDate: '2026-09-12', dueDate: september, daysOverdue: 0,
      bucket: labels[0], total: 5012, appliedPayments: 0, appliedCredits: 0, open: 5012 }],
    buckets: buckets([5012, 10030, 0, 0, 0]), current: 5012, overdue: 10030, unaged: 0, openTotal: 15042,
    unappliedPayments: 0, unappliedCredits: 0, subledger: 15042, controlBalance: 15042, unexplained: 0,
    agrees: true, missingEvidence: { control: false, postingCount: 0, dueDateCount: 0 },
    // Neither invoice was ever sent, so neither gets a reminder.
    reminders: { on: true, notSent: [first.id, second.id], ended: [], stopped: [], soon: [], next: 'Pantry sends no reminders for the invoices in notSent. Email each with pantry.invoice.send. For one already handed over another way, record the day with pantry.invoice.delivered.' },
  })
  const later = await receipt('2026-10-02', '100.30', first)
  await h.command('journal.reverse', { id: later.journal_id, date: '2026-10-04', memo: 'Private reversal' })
  await issue('2026-10-05', '2026-10-05', '10.01', first.id)
  await receipt('2026-10-06', '50.12', second)
  const credit = await issue('2026-10-07', '2026-10-07', '4.03', second.id)
  const advance = await receipt('2026-10-08', '3.11')
  const third = await issue('2026-10-10', '2026-11-01', '30.25')
  const before = await audit()
  assert.deepEqual((await check('2026-10-02')).invoices.map(i => i.invoiceId), [second.id])
  assert.equal((await check('2026-10-04')).invoices[0].open, 10030)
  const next = await check(october)
  assert.deepEqual(next, { ...old, asOf: october,
    invoices: [{ ...partial, daysOverdue: 46, bucket: labels[2], appliedCredits: 1001, open: 9029 },
      { invoiceId: third.id, issueDate: '2026-10-10', dueDate: '2026-11-01', daysOverdue: 0,
        bucket: labels[0], total: 3025, appliedPayments: 0, appliedCredits: 0, open: 3025 }],
    buckets: buckets([3025, 0, 9029, 0, 0]), current: 3025, overdue: 9029, openTotal: 12054,
    unappliedPayments: 311, unappliedCredits: 403, subledger: 11340, controlBalance: 11340,
    reminders: { ...old.reminders, notSent: [first.id, third.id] },
  })
  for (const [days, bucket] of [[0, 0], [1, 1], [30, 1], [31, 2], [60, 2], [61, 3], [90, 3], [91, 4]]) {
    const asOf = new Date(Date.UTC(2026, 8, 15 + days)).toISOString().slice(0, 10)
    const row = (await read(asOf)).invoices.find(i => i.invoiceId === first.id)
    assert.deepEqual([row.daysOverdue, row.bucket], [days, labels[bucket]])
  }
  const uri = 'pantry://invoice/' + next.invoices[0].invoiceId
  assert.equal((await mcp('resources/read', { uri }, grant)).status, 403)
  const verify = await accessToken(company, { scope: 'invoices:read' })
  const proof = await mcp('resources/read', { uri }, verify)
  assert.equal(decision(proof).classes[0].class, 'sensitive')
  const { record, links } = JSON.parse(proof.value.result.contents[0].text)
  assert.deepEqual([record.id, record.due_date, record.total_cents, record.open_cents, links],
    [first.id, partial.dueDate, partial.total, 9029, []])
  assert.equal(await audit(), before)

  // A recorded return reduces only its own source, from its book date.
  for (const [sourceKind, sourceId, amount] of [['credit', credit.id, '1.02'], ['payment', advance.id, '0.11']]) {
    const { id, revision } = await h.command('customer-refund.prepare', { sourceKind, sourceId, amount,
      date: '2026-11-01', bankAccountId: bank.id, method: 'recorded', reason: 'Private return' })
    await h.command('customer-refund.approve', { id, revision })
    await h.command('customer-refund.post', { id })
  }
  await h.restart()
  assert.deepEqual(await check(september), old)
  assert.deepEqual(await check(october), next)
  const returned = await check('2026-11-01')
  assert.deepEqual([returned.unappliedPayments, returned.unappliedCredits, returned.controlBalance], [300, 301, 11453])
  assert.deepEqual(h.mail, [])
  const activity = await h.db.prepare(`SELECT (SELECT count(*) FROM pt_collection_cases) AS cases,
    (SELECT count(*) FROM pt_collection_sends) AS sends, (SELECT count(*) FROM pt_deliveries) AS deliveries,
    (SELECT count(*) FROM pt_notifications) AS notifications`).first()
  assert.deepEqual(activity, { cases: 0, sends: 0, deliveries: 0, notifications: 0 })
}

export async function agingGaps(t) {
  const { h, read, issue, receipt, audit } = await lab(t)
  const sameDay = await issue(september, september, '25')
  const legacy = await issue('2026-09-02', '2026-09-20', '17.03')
  const future = await issue('2026-10-01', '2026-10-15', '10')
  const early = await receipt('2026-09-29', '1.23', future)
  const advance = await read(september)
  assert.deepEqual([advance.unappliedPayments, advance.subledger, advance.controlBalance,
    advance.unexplained, advance.agrees], [123, 4080, 4080, 0, true])

  // Only this disposable store has a late receipt record against a real
  // September posting. The gap remains independent of missing due dates.
  await h.db.prepare('UPDATE pt_payments SET payment_date=? WHERE id=?').bind('2026-10-01', early.id).run()
  const native = await h.view('reports/receivables?to=' + september)
  const gap = await read(september)
  assert.deepEqual([native.agrees, native.subledger, native.control.balance], [false, 4203, 4080])
  assert.deepEqual([gap.agrees, gap.subledger, gap.controlBalance, gap.unexplained], [false, 4203, 4080, -123])
  assert.deepEqual([gap.current, gap.overdue, gap.unaged], [2500, 1703, 0])
  assert.equal(gap.invoices.some(i => i.invoiceId === future.id), false)
  assert.equal((await read(october)).unexplained, 0)

  // Only this disposable store has incomplete evidence. Native drafting
  // requires a real date. Leave all postings and amounts intact.
  await h.db.prepare("UPDATE pt_invoices SET due_date='' WHERE id=?").bind(legacy.id).run()
  const undated = await read(september)
  const row = undated.invoices.find(i => i.invoiceId === legacy.id)
  assert.deepEqual([row.dueDate, row.daysOverdue, row.bucket, row.open], [null, null, null, 1703])
  assert.deepEqual([undated.current, undated.overdue, undated.unaged, undated.missingEvidence.dueDateCount],
    [2500, 0, 1703, 1])
  assert.deepEqual([undated.subledger, undated.unexplained], [4203, -123])
  const tied = await read(october)
  assert.deepEqual([tied.unaged, tied.missingEvidence.dueDateCount, tied.subledger, tied.controlBalance, tied.unexplained, tied.agrees],
    [1703, 1, 5080, 5080, 0, true])
  await h.db.prepare('UPDATE pt_invoices SET journal_id=NULL WHERE id=?').bind(sameDay.id).run()
  const before = await audit()
  const unsupported = await read(september)
  assert.deepEqual(unsupported.invoices, [row])
  assert.deepEqual(unsupported.missingEvidence, { control: false, dueDateCount: 1, postingCount: 1 })
  assert.deepEqual([unsupported.controlBalance, unsupported.unexplained, unsupported.agrees], [4080, 2377, false])
  assert.equal(await audit(), before)
  assert.deepEqual(h.mail, [])
}
