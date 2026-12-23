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
  // Fern Cafe is 10.00 ahead while others owe. What customers owe shows both sums, not only what is left between them.
  const { pantry, openBills, heldForCustomers, note } = both.figures.customersOwe
  assert.deepEqual([openBills - heldForCustomers, heldForCustomers, note.includes('10.00')], [pantry, 1000, true], JSON.stringify(both.figures))

  // Dollar work brings its rate and where it comes from. The same studio, another tool.
  // D-1: USD 2,400.00 at 0.80 is 1,920.00. USD 1,000.00 arrives as 790.00 (800.00 of the bill, a loss of 10.00),
  // USD 800.00 as 650.00 after a 4.00 fee (640.00 of it, a gain of 14.00). USD 100.00 of that is sent back
  // for 81.00: 80.00 is owed again and 1.00 is a loss. USD 600.00 is credited at 0.80, and USD 100.00 given up: 80.00.
  const dollars = (id, kind, date, more) => ({ ...entry(id, kind, date, more, 'c3'), currency: 'USD', customer: { id: 'c3', name: 'Harbor Books' } })
  const from = 'Synthetic published table, December 2026', d1 = dollars('d1', 'invoice', '2026-12-01', { number: 'D-1', due: '2026-12-31', total: 240000, lines: [vat(200000, 40000)] })
  const december = [
    { ...d1, books: { rate: '0.80', source: from } },
    dollars('dp1', 'payment', '2026-12-02', { amount: 100000, reference: 'dp1', applied: [{ invoice: 'd1', amount: 100000 }], books: { amount: 79000 } }),
    dollars('dp2', 'payment', '2026-12-03', { amount: 80000, reference: 'dp2', applied: [{ invoice: 'd1', amount: 80000 }], books: { amount: 65000, fee: 400 } }),
    dollars('dr1', 'refund', '2026-12-03', { of: 'dp2', amount: 10000, reason: 'Sent too much', invoice: 'd1', books: { rate: '0.81', source: from } }),
    dollars('dk1', 'credit', '2026-12-04', { number: 'D-C1', invoice: 'd1', total: 60000, lines: [vat(50000, 10000)], reason: 'One page dropped' }),
    dollars('db1', 'bad_debt', '2026-12-04', { invoice: 'd1', amount: 10000, reason: 'Not worth chasing' }),
  ]
  const abroad = body => call('', { ...tool({ startedBy: 'agent', accounts: { ...accounts, fees: acct['6400'] }, ...body }), source: 'dollar-till' })
  assert.deepEqual((await abroad({ entries: [d1, { ...d1, books: { rate: '0.80' } }] })).results.map(r => r.code), ['other_currency', 'invalid_entry'])
  assert.equal((await abroad({ entries: december.slice(0, 2) })).results[1].code, 'choose_account')
  const exchange = await h.command('account.save', { code: '4950', name: 'Exchange differences', type: 'income' })
  const sendDollars = async entries => (await abroad({ entries, accounts: { ...accounts, fees: acct['6400'], exchange: exchange.id } })).results
  assert.deepEqual((await sendDollars(december)).map(r => r.code ?? r.status), ['already', ...december.slice(1).map(() => 'recorded')])
  assert.deepEqual((await sendDollars(december)).map(r => r.status), december.map(() => 'already'))
  const over = dollars('dp3', 'payment', '2026-12-04', { amount: 100, reference: 'dp3', applied: [{ invoice: 'd1', amount: 100 }], books: { amount: 80 } })
  assert.deepEqual((await sendDollars([{ ...december[1], books: { amount: 79100 } }, over])).map(r => r.code), ['changed', 'not_open'])
  const dollarCheck = await call('/check', { ...tool({ from: '2026-12-01', to: '2026-12-31', entries: december, figures: { customersOwe: 0, customersOweBefore: 0, currencies: [{ currency: 'USD', customersOwe: 0, customersOweBefore: 0 }] } }), source: 'dollar-till' })
  assert.deepEqual([dollarCheck.agrees, dollarCheck.differences], [true, []], JSON.stringify(dollarCheck))
  assert.deepEqual(dollarCheck.currencies, [{ currency: 'USD', customersOwe: { tool: 0, pantry: 0, difference: 0 },
    inBooks: { currency: 'GBP', billed: { tool: 192000, pantry: 192000, difference: 0 }, money: { tool: 135900, pantry: 135900, difference: 0 }, customersOwe: 0, fees: 400, exchangeGain: 300 } }])
  assert.ok(!dollarCheck.elsewhere.some(e => /D-|dp/.test(e.record)))
  const ledger = async id => (await h.db.prepare("SELECT COALESCE(SUM(l.credit_cents-l.debit_cents),0) n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id=l.entry_id WHERE e.status='posted' AND l.account_id=?").bind(id).first()).n
  assert.deepEqual([await ledger(exchange.id), await ledger(acct['6400'])], [300, -400])
  // Before the credit and the bad debt USD 700.00 was open, which the books hold as 560.00.
  const part = await call('/check', { ...tool({ from: '2026-12-01', to: '2026-12-03', entries: december.slice(0, 4), figures: { customersOwe: 0, customersOweBefore: 0 } }), source: 'dollar-till' })
  assert.deepEqual([part.agrees, part.currencies[0].customersOwe.pantry, part.currencies[0].inBooks.customersOwe], [true, 70000, 56000], JSON.stringify(part))

  // The owner's limit is 100.00 for each invoice, also when a bad debt comes in parts, one after another or at once.
  const lost = (id, invoice, amount) => entry(id, 'bad_debt', '2026-12-04', { invoice, amount, reason: 'Gone' })
  assert.deepEqual((await send([bill('i11', 'T-11', '2026-12-04', [vat(50000, 10000)]), bill('i12', 'T-12', '2026-12-04', [vat(50000, 10000)]), lost('b11', 'i11', 6000), lost('b12', 'i11', 4000), lost('b13', 'i11', 1), lost('b14', 'i11', 50000)])).map(r => r.code ?? r.status),
    ['recorded', 'recorded', 'recorded', 'recorded', 'not_supported', 'waiting'])
  await Promise.all(['b15', 'b16', 'b17'].map(id => send([lost(id, 'i12', 10000)])))
  assert.equal((await h.view('sales')).invoices.find(i => i.number === 'T-12').open_cents, 50000)

  // A day no calendar has is named, and the entry after it still runs.
  assert.deepEqual((await send([bill('i13', 'T-13', '2026-99-99', [vat(5000, 1000)]), bill('i14', 'T-14', '2026-12-04', [vat(5000, 1000)])])).map(r => [r.id, r.code ?? r.status]), [['i13', 'invalid_entry'], ['i14', 'recorded']])

  // Pause holds for an agent's work. Revoking the credential ends all of it.
  await h.db.prepare("INSERT INTO bs_settings(singleton,stopped) VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET stopped=1").run()
  await call('', tool({ startedBy: 'agent', accounts, entries: [bill('i10', 'T-10', '2026-12-04', [vat(100, 20)])] }), 409)
  await h.db.prepare("UPDATE bs_settings SET stopped=0 WHERE singleton=1").run()
  await h.command('integration.revoke', { id: credential.id })
  await call('/check', tool({ entries: month }), 401)
}

/** The first month after a move: 240.00 was still open of a September bill of 360.00 when the books started. The tool's
 *  bill stands for the opening one, so money that comes later settles it. A bill with other facts is a question. */
export async function openingInvoicePaid(t) {
  const h = await harness({ clock: '2026-12-05T12:00:00Z' }); t.after(h.close)
  // The books cover September for its bank lines. The old books' last day is 1 October.
  await h.command('entity.save', { legalName: 'Tidewell Studio Ltd', entityType: 'other', currency: 'GBP', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-09-01' })
  await h.command('chart.start', {})
  const acct = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  const bank = await h.command('bank-account.save', { name: 'Current account', institution: 'Synthetic Bank', accountId: acct['1000'], numberLast4: '1234', openingDate: '2026-10-01', openingBalance: '0' })
  // Each side has its own address. The bill's number, date and name still say whose it is.
  await h.command('contact.save', { kind: 'customer', name: 'Old Mill', email: 'office@oldmill.example' })
  const move = { source: 'spreadsheet', cutoverDate: '2026-10-01', files: {
    // Of EUR 1,200.00 billed in September EUR 1,000.00 is still open. At 0.86 the old books hold it as 860.00.
    openInvoices: { name: 'open.csv', content: 'number,party,date,due,open,original,account,taxDecision,currency,foreignOpen,rate,rateSource\nM-1,Old Mill,2026-09-15,2026-10-15,240.00,360.00,1200,included,,,,\nM-2,Old Mill,2026-09-20,2026-10-20,860.00,1032.00,1200,included,EUR,1000.00,0.86,Month-end table of the old books' },
    trialBalance: { name: 'balance.csv', content: 'account,debit,credit\n1200,1100.00,0\n4000,0,1100.00' } } }
  const credential = await h.command('integration.create', { name: 'Billing', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const call = async (path, body) => (await h.send('/api/pantry/integration/v1/sales-ledger' + path, { shape: 'sales-ledger/1', source: 'till', ...body }, { headers: { authorization: `Bearer ${credential.token}` } })).value
  const send = async entries => (await call('', { startedBy: 'agent', accounts: { income: acct['4000'], bank: bank.id }, entries })).results
  const entry = (id, kind, date, more) => ({ id, kind, date, currency: 'GBP', customer: { id: 'm1', name: 'Old Mill', email: 'accounts@oldmill.example' }, ...more })
  const bill = entry('b1', 'invoice', '2026-09-15', { number: 'M-1', due: '2026-10-15', total: 36000, lines: [vat(30000, 6000)] })
  const later = [entry('p1', 'payment', '2026-11-04', { amount: 24000, reference: 'OLD MILL', applied: [] }), entry('a1', 'application', '2026-12-05', { of: 'p1', applied: [{ invoice: 'b1', amount: 24000 }] })]

  let moved = await h.command('move-in.commit', { ...move, fingerprint: (await h.command('move-in.preview', move)).fingerprint })
  while (moved.job.state !== 'completed') moved = await h.command('move-in.continue', { jobId: moved.job.id })
  assert.equal((await send([bill]))[0].code, 'before_books', 'nothing stands for an opening nobody has signed off')
  const { id, revision } = (await h.view('move-in')).cutovers.find(c => c.status === 'staged')
  await h.command('move-in.accept', { id, revision })

  assert.deepEqual((await send([{ ...bill, date: '2026-09-16' }, { ...bill, customer: { id: 'm2', name: 'New Mill' } }, { ...bill, id: 'b9', number: 'M-9' }])).map(r => r.code), ['number_taken', 'number_taken', 'before_books'])
  // The same number billed in dollars is not the opening pounds.
  assert.equal((await send([{ ...bill, id: 'usd', currency: 'USD', books: { rate: '0.79', source: 'HMRC monthly rate, September 2026' } }]))[0].code, 'other_currency')
  // The opening balance is what the 120.00 of September left open, so that money is not booked again.
  const counted = entry('p0', 'payment', '2026-09-20', { amount: 12000, reference: 'OLD MILL 1', applied: [{ invoice: 'b1', amount: 12000 }] })
  const answers = await send([bill, counted, ...later])
  assert.deepEqual(answers.map(r => r.code ?? r.status), ['already', 'before_books', 'recorded', 'recorded'])
  assert.match(answers[1].next, /settled by then, nothing is missing.*still owed on it, tell the accountant/)
  assert.deepEqual((await send([bill, ...later])).map(r => r.status), ['already', 'already', 'already'])
  assert.equal((await h.send('/api/pantry/integration/v1/sales-ledger', undefined, { headers: { authorization: `Bearer ${credential.token}` } })).value.booksStart, '2026-10-02')
  // The opening invoice in euros is settled by euros. The bank paid in 870.00, which is 10.00 more than the books hold it at.
  const exchange = await h.command('account.save', { code: '7950', name: 'Exchange gains and losses', type: 'income', subtype: 'other' })
  const inEuros = async entries => (await call('', { startedBy: 'agent', accounts: { income: acct['4000'], bank: bank.id, exchange: exchange.id }, entries })).results
  const euros = entry('b2', 'invoice', '2026-09-20', { currency: 'EUR', number: 'M-2', due: '2026-10-20', total: 120000, lines: [vat(100000, 20000)], books: { rate: '0.86', source: 'Month-end table' } })
  const paid = entry('p2', 'payment', '2026-11-20', { currency: 'EUR', amount: 100000, reference: 'OLD MILL 2', applied: [{ invoice: 'b2', amount: 100000 }], books: { amount: 87000 } })
  const pounds = { ...euros, id: 'b3', currency: 'GBP', books: undefined }
  assert.deepEqual((await inEuros([pounds])).map(r => [r.code, /in EUR, and this entry is in GBP/.test(r.message)]), [['other_currency', true]])
  assert.deepEqual((await inEuros([{ ...euros, total: 96000, lines: [vat(80000, 16000)] }])).map(r => r.code), ['number_taken'], 'less than what is still open')
  assert.deepEqual((await inEuros([euros, paid])).map(r => r.code ?? r.status), ['already', 'recorded'])
  assert.deepEqual((await h.view('sales')).invoices.map(i => [i.number, i.open_cents]).sort(), [['M-1', 0], ['M-2', 0]])
  assert.equal((await h.db.prepare("SELECT SUM(l.credit_cents-l.debit_cents) AS n FROM pt_journal_lines l WHERE l.account_id=?").bind(exchange.id).first()).n, 1000)
  const check = await call('/check', { from: '2026-11-01', to: '2026-12-31', entries: [...later, paid], figures: { customersOwe: 0, customersOweBefore: 24000, currencies: [{ currency: 'EUR', customersOwe: 0, customersOweBefore: 100000 }] } })
  assert.deepEqual([check.agrees, check.differences], [true, []], JSON.stringify(check))
}
