// A billing tool's month in the books: a made-up British studio with VAT. The
// calls are the public ones in docs/sales-ledger.md. The expected figures are
// worked out by hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'

const vat = (net, amount, rate = '20', treatment = 'standard') => ({ description: treatment + ' work', net, tax: { amount, country: 'GB', name: 'VAT', treatment, rate } })

export async function salesLedgerJourney(t) {
  const h = await harness({ clock: '2026-12-05T12:00:00Z' }); t.after(h.close)
  await h.command('entity.save', { legalName: 'Tidewell Studio Ltd', entityType: 'other', currency: 'GBP', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-10-01' })
  await h.command('chart.start', {})
  const acct = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  const bank = await h.command('bank-account.save', { name: 'Current account', institution: 'Synthetic Bank', accountId: acct['1000'], numberLast4: '1234', openingDate: '2026-10-01', openingBalance: '0' })
  const code = (name, treatment, rate) => h.command('tax-code.save', { name, country: 'GB', taxName: 'VAT', treatment, ...(rate ? { rate } : {}), accountId: acct['2200'] })
  await code('VAT 20%', 'standard', '20'); await code('VAT zero', 'zero')
  const credential = await h.command('integration.create', { name: 'Billing', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const call = async (path, body, status = 200) => {
    const r = await h.send('/api/pantry/integration/v1/sales-ledger' + path, body, { headers: { authorization: `Bearer ${credential.token}` } })
    assert.equal(r.status, status, JSON.stringify(r.value))
    return r.value
  }
  const accounts = { income: acct['4000'], bank: bank.id, badDebts: acct['6500'] }
  const tool = body => ({ shape: 'sales-ledger/1', source: 'till', ...body })
  const send = async (entries, more = {}, status = 200) => (await call('', tool({ startedBy: 'agent', accounts, entries, ...more }), status)).results
  const entry = (id, kind, date, more, customer = 'c1') => ({ id, kind, date, currency: 'GBP', customer: { id: customer, name: customer === 'c1' ? 'Marlow Books' : 'Fern Cafe' }, ...more })
  const bill = (id, number, date, lines, customer) => entry(id, 'invoice', date, { number, due: date, total: lines.reduce((n, l) => n + l.net + l.tax.amount, 0), lines }, customer)

  const start = await call('')
  assert.deepEqual([start.currency, start.booksStart, start.closedMonths, start.taxCodes.length], ['GBP', '2026-10-01', [], 2])

  // 1,000.00 + 200.00, then 333.33 + 66.66 where 20% is 66.67, then 80.00 zero-rated.
  const month = [
    bill('i1', 'T-1', '2026-11-02', [vat(100000, 20000)]),
    bill('i2', 'T-2', '2026-11-05', [vat(33333, 6666), vat(8000, 0, '0', 'zero')], 'c2'),
    // 1,250.00 received for 1,200.00, so 50.00 stays on account and pays part of the next bill.
    entry('p1', 'payment', '2026-11-10', { amount: 125000, reference: 'p1', applied: [{ invoice: 'i1', amount: 120000 }] }),
    bill('i3', 'T-3', '2026-11-12', [vat(10000, 2000)]),
    entry('a1', 'application', '2026-11-12', { of: 'p1', applied: [{ invoice: 'i3', amount: 5000 }] }),
    entry('k1', 'credit', '2026-11-15', { number: 'T-C1', invoice: 'i1', total: 12000, lines: [vat(10000, 2000)], reason: 'One page dropped' }),
    entry('r1', 'refund', '2026-11-16', { of: 'k1', amount: 12000, reason: 'Paid back by transfer' }),
    entry('p2', 'payment', '2026-11-18', { amount: 47999, reference: 'p2', applied: [{ invoice: 'i2', amount: 47999 }] }, 'c2'),
    // The bank takes the second payment back. That bill is owed again.
    entry('r2', 'refund', '2026-11-20', { of: 'p2', amount: 47999, reason: 'Payment returned by the bank', invoice: 'i2' }, 'c2'),
    entry('b1', 'bad_debt', '2026-11-25', { invoice: 'i3', amount: 7000, reason: 'Customer closed' }),
  ]
  const [first, twin] = await Promise.all([send(month), send(month)])
  const settled = await send(month)
  assert.ok([...first, ...twin].every(r => ['recorded', 'already'].includes(r.status) || r.code === 'waits_for' || r.code === 'books_changed'), JSON.stringify([first, twin]))
  assert.deepEqual((await send(month)).map(r => r.status), month.map(() => 'already'), JSON.stringify(settled))
  const count = async table => (await h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n
  assert.deepEqual([await count('pt_invoices'), await count('pt_payments'), await count('pt_customer_refunds'), await count('pt_contacts')], [5, 2, 2, 2])

  // By hand: Marlow owes 1200 - 1250 + 120 - 120 + 120 - 70 = 0. Fern owes 479.99 again.
  // VAT 200.00 + 66.66 + 20.00 - 20.00. Sales 1000 + 413.33 + 100 - 100. Money 1250 - 120 + 479.99 - 479.99.
  const november = { from: '2026-11-01', to: '2026-11-30', figures: { customersOwe: 47999, customersOweBefore: 0 } }
  const check = await call('/check', tool({ ...november, entries: month }))
  assert.deepEqual([check.agrees, check.differences, check.elsewhere], [true, [], []], JSON.stringify(check))
  assert.deepEqual(Object.values(check.figures).map(f => [f.pantry, f.difference]), [[47999, 0], [26666, 0], [141333, 0], [113000, 0]])
  assert.equal((await h.view('tax-owed?from=2026-11-01&to=2026-11-30')).owed, 26666)
  const open = Object.fromEntries((await h.view('sales')).invoices.map(i => [i.number, i.open_cents]))
  assert.deepEqual([open['T-1'], open['T-2'], open['T-3'], open['T-C1']], [0, 47999, 0, 0])

  // What does not fit is refused by name, and the entries after it still run.
  const odd = [
    { ...bill('i4', 'T-4', '2026-12-01', [vat(10000, 2000)]), currency: 'EUR' },
    bill('i5', 'T-5', '2026-12-01', [vat(10000, 500, '5', 'reduced')]),
    bill('i6', 'T-6', '2026-12-01', [vat(10000, 1900)]),
    entry('p9', 'payment', '2026-12-01', { amount: 100, reference: 'p9', applied: [{ invoice: 'nobody', amount: 100 }] }),
    bill('i7', 'T-1', '2026-12-01', [vat(10000, 2000)]),
    { ...month[0], total: 60000, lines: [vat(50000, 10000)] },
    entry('o1', 'other', '2026-12-01', { amount: -500, reason: 'Rounding agreed by hand' }),
    bill('i8', 'T-8', '2026-12-02', [vat(20000, 4000)]),
    entry('b2', 'bad_debt', '2026-12-03', { invoice: 'i8', amount: 24000, reason: 'Gone' }),
  ]
  assert.deepEqual((await send(odd)).map(r => r.code ?? r.status), ['other_currency', 'tax_code_missing', 'tax_differs', 'waits_for', 'number_taken', 'changed', 'not_supported', 'recorded', 'waiting'])

  // November closes. A late bill leaves it alone and is shown in both months.
  await h.db.prepare("INSERT INTO pt_periods (id,start_date,end_date,status,revision) VALUES ('2026-11','2026-11-01','2026-11-30','locked','locked')").run()
  const late = bill('i9', 'T-9', '2026-11-28', [vat(5000, 1000)])
  assert.equal((await send([late]))[0].code, 'month_closed')
  assert.deepEqual(await send([late], { recordLateOn: '2026-12-04' }), [{ id: 'i9', status: 'recorded', recordedOn: '2026-12-04' }])
  const after = await call('/check', tool({ ...november, figures: { customersOwe: 53999, customersOweBefore: 0 }, entries: [...month, late] }))
  assert.deepEqual([after.agrees, after.differences.map(d => [d.id, d.problem]), after.figures.taxOnSales.pantry], [false, [['i9', 'late']], 26666])

  // A payment only Pantry knows, and an entry the tool dropped, are both named.
  const contact = await h.db.prepare("SELECT id FROM pt_contacts WHERE name='Fern Cafe'").first()
  await h.command('payment.record', { direction: 'received', contactId: contact.id, date: '2026-12-04', amount: '10.00', bankAccountId: bank.id, reference: 'By hand' })
  const both = await call('/check', tool({ from: '2026-12-01', to: '2026-12-31', figures: { customersOwe: 77999, customersOweBefore: 0 }, entries: [...month.slice(1), late, odd[7], odd[8], odd[0]] }))
  assert.deepEqual(new Set(both.differences.map(d => `${d.id} ${d.problem}`)), new Set(['i9 late', 'b2 waiting', 'i4 other_currency', 'i1 only_in_pantry', 'null figures_differ']))
  assert.deepEqual(both.elsewhere.map(e => [e.date, e.customersOwe, e.money]), [['2026-12-04', -1000, 1000]])

  // Pause holds for an agent's work. Revoking the credential ends all of it.
  await h.db.prepare("INSERT INTO bs_settings(singleton,stopped) VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET stopped=1").run()
  await call('', tool({ startedBy: 'agent', accounts, entries: [bill('i10', 'T-10', '2026-12-04', [vat(100, 20)])] }), 409)
  await h.db.prepare("UPDATE bs_settings SET stopped=0 WHERE singleton=1").run()
  await h.command('integration.revoke', { id: credential.id })
  await call('/check', tool({ entries: month }), 401)
}
