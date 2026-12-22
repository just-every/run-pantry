import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { noticed } from './agent-outcomes.mjs'
import { result } from './close-routine.mjs'
import { decision, lab as invoiceLab } from './mcp-receivables.mjs'
import { act, activity, args, lab, name, parity, scope, seed } from './mcp-cash-projection.mjs'

export async function projectionCloses(t) {
  const installation = await lab(t)
  const { h, call } = installation
  const { issue, vendor, expense, bank } = await seed(h)
  await issue('2027-02-24', '2027-03-07', '50.25')
  const native = () => h.view('cash-planner?asOf=' + args.asOf)
  const first = (await native()).weeks[0]
  assert.deepEqual(first.items.map(i => [i.date, i.amount]), [['2027-03-01', -15025], ['2027-03-07', 5025]])
  assert.equal(first.opening + first.items[0].amount, -5025)
  const even = await parity(installation, 5)
  assert.deepEqual([even.status, even.firstShortfallWeek, even.firstShortfallClosing, even.lowestClosing],
    ['no-negative-close', null, null, 0])
  const whatIf = [{ date: args.asOf, label: 'Private purchase', amount: '-15000.00' }]
  const scenario = await h.view('cash-planner?' + new URLSearchParams({ ...args, whatIf: JSON.stringify(whatIf) }))
  assert.deepEqual([scenario.lowWeeks[0], scenario.weeks[0].closing], [args.asOf, -1500000])
  assert.deepEqual(result(noticed(await call({ ...args, whatIf, threshold: '99999' }), 'whatIf', 'threshold')), even)
  assert.deepEqual((await native()).weeks[0], first)
  for (const [startDate, amount] of [['2027-03-18', '31.26'], ['2027-03-28', '1.00']])
    await h.command('recurring-bill.save', { startDate, endDate: startDate, vendorId: vendor.id, name: 'Private ' + startDate,
      unit: 'month', every: 1, termsDays: 0, lines: expense(amount) })
  const short = await parity(installation, 7)
  assert.deepEqual([short.firstShortfallWeek, short.firstShortfallClosing, short.lowestClosing], ['2027-03-15', -100, -200])

  // Advance the last completed statement using only movements through asOf.
  for (const [start, end, opening, closing, entries] of [
    ['2027-02-01', '2027-02-27', '100', '120', '2027-02-04,Private deposit,20'],
    ['2027-02-28', '2027-03-05', '120', '130', '2027-02-28,Private fee,-22\n2027-03-05,Private deposit,32'],
  ]) await h.command('statement.import', { bankAccountId: bank.id, fileName: start + '.csv', confirmLast4: '7654',
    start, end, opening, closing, content: 'Date,Description,Amount\n' + entries + '\n' })
  const banked = await parity(installation, 7, args.asOf, { openingBasis: 'statement', oldestBalanceDate: '2027-02-27' })
  assert.deepEqual([banked.opening, banked.firstShortfallWeek, banked.firstShortfallClosing], [9800, args.asOf, -200])
}

export async function projectionBills(t) {
  const installation = await lab(t)
  const { h } = installation
  const { bank, vendor, expense } = await seed(h)
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'Private future bill', billDate: '2027-03-02',
    dueDate: '2027-03-13', post: true, evidenceWaived: 'Private evidence', lines: expense('22.00') })
  const advance = await h.command('payment.record', { direction: 'paid', contactId: vendor.id, date: args.asOf, amount: '8.03',
    bankAccountId: bank.id, allocations: [{ targetId: bill.id, amount: '8.03' }] })
  await h.command('journal.reverse', { id: advance.journal_id, date: '2027-03-04', memo: 'Private reversal' })
  const before = await activity(h)
  await h.restart()
  for (const [day, open, unapplied, closing] of [
    ['2027-03-01', 0, 803, -1999], ['2027-03-02', 1397, 0, -3396],
    ['2027-03-03', 1397, 0, -3396], ['2027-03-04', 2200, 0, -4199],
  ]) {
    const report = await h.view('reports/payables?to=' + day)
    assert.deepEqual([report.itemsTotal, report.unapplied, report.control.balance, report.agrees],
      [15025 + open, unapplied, 15025 + open - unapplied, true])
    const planned = await parity(installation, open ? 5 : 4, day)
    assert.deepEqual([planned.status, planned.firstShortfallWeek, planned.closing], ['shortfall', day, closing])
  }
  assert.deepEqual(await activity(h), before)
}

export async function projectionUnsupported(t) {
  const installation = await lab(t)
  const { h, call } = installation
  const { invoice, bill } = await seed(h)
  const original = await parity(installation, 4)
  const before = await activity(h)
  // Reproduce unsupported historic data on this disposable copy only.
  // Keep the amount and posting intact, so arithmetic alone still ties.
  const unknown = async () => {
    const r = await call()
    const { coverage, status, opening, closing, lowestClosing, weeks, firstShortfallWeek, firstShortfallClosing } = result(r)
    assert.deepEqual([coverage.openItemControls, coverage.incompleteInputs, status, opening, closing, lowestClosing, weeks,
      firstShortfallWeek, firstShortfallClosing], ['agree', true, 'unknown', null, null, null, [], null, null])
    assert.deepEqual(decision(r).classes[0].facts, { measure: 4 })
  }
  for (const [table, item] of [['pt_invoices', invoice], ['pt_bills', bill]]) {
    const sql = 'UPDATE ' + table + ' SET journal_id=? WHERE id=?'
    await h.db.prepare(sql).bind(null, item.id).run()
    await unknown()
    await h.db.prepare(sql).bind(item.journal_id, item.id).run()
    assert.deepEqual(result(await call()), original)
  }
  await h.db.prepare("UPDATE pt_bills SET due_date='2027-02-30' WHERE id=?").bind(bill.id).run()
  await unknown()
  assert.deepEqual(await activity(h), before)
}

export async function projectionCutover(t) {
  const { h, company, mcp, issue, receipt } = await invoiceLab(t)
  const grant = await accessToken(company, { act, scope })
  const call = input => mcp('tools/call', { name, arguments: input }, grant)
  const pkg = { source: 'spreadsheet', cutoverDate: '2026-07-01', files: {
    openInvoices: { name: 'opening.csv', content: 'number,party,date,due,open,original,account,taxDecision\n' +
      'Private ref,Private buyer,2026-06-20,2026-07-05,10.00,20.00,1200,included' },
    trialBalance: { name: 'balance.csv', content: 'account,debit,credit\n1200,10.00,0\n4000,0,10.00' },
  } }
  const preview = await h.command('move-in.preview', pkg)
  assert.deepEqual(preview.refused, [])
  let imported = await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint })
  for (let n = 0; imported.job.state !== 'completed' && n < 10; n++)
    imported = await h.command('move-in.continue', { jobId: imported.job.id })
  assert.equal(imported.job.state, 'completed')
  const [opening] = (await h.view('sales')).invoices
  const staged = result(await call({ asOf: pkg.cutoverDate }))
  assert.deepEqual([staged.status, staged.coverage.incompleteInputs, staged.weeks], ['unknown', true, []])
  const { id, revision } = (await h.view('move-in')).cutovers.find(c => c.status === 'staged')
  await h.command('move-in.accept', { id, revision })
  await receipt('2026-06-30', '10.00', opening)
  assert.equal(result(await call({ asOf: '2026-06-30' })).status, 'unknown')
  const accepted = result(await call({ asOf: pkg.cutoverDate }))
  assert.deepEqual([accepted.status, accepted.closing], ['no-negative-close', 0])

  // The opening invoice settles after 11 days, on July 1. Using the raw
  // June 30 instruction would give a 10-day median and the wrong week.
  await receipt('2026-07-07', '2.00', await issue('2026-07-02', '2026-08-01', '2.00'))
  await receipt('2026-07-22', '3.00', await issue('2026-07-03', '2026-08-01', '3.00'))
  const open = await issue('2026-07-25', '2026-08-24', '12.34')
  await h.restart()
  const asOf = '2026-07-29'
  const native = await h.view('cash-planner?asOf=' + asOf)
  const expected = native.expectations.find(i => i.invoiceId === open.id)
  assert.equal(expected.date, '2026-08-05')
  assert.deepEqual(expected.history.map(i => i.days), [19, 5, 11])
  assert.equal(expected.history.find(i => i.id === opening.id).paid, pkg.cutoverDate)
  const signed = await parity({ h, call }, 6, asOf, { oldestBalanceDate: '2026-01-01' })
  assert.deepEqual(signed.weeks.slice(0, 2).map(w => w.closing), [0, 1234])
}
