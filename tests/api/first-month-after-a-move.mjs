// A signed bookkeeper takes over a company it has never seen: it moves the old
// books in, keeps the first month and locks it. Card money comes in on the last
// evening, when the company's day and the UTC day differ. The billing tool sends
// money for invoices the opening balances hold, twice. A bill and a sale in euros
// stay open over the month end. A person acts where a comment says so. Every
// expected day and figure is worked out by hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { door } from './move-in-guards.mjs'
import { altered, everything } from './move-in-compare.mjs'
import { on, paymentLinkStripe } from './payment-link-stripe.mjs'

const start = Date.parse(on(1) + 'T00:00:00Z')
const lastDay = new Date(start - 86400000).toISOString().slice(0, 10), kept = lastDay.slice(0, 7), d = n => kept + '-' + String(n).padStart(2, '0')
const oldEnd = new Date(Date.parse(d(1) + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10), o = n => oldEnd.slice(0, 8) + String(n).padStart(2, '0')
const us = day => day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4)
const long = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

// Stripe's instants. New York is still on the last day of the month. Auckland is already on the first of the next.
const companies = {
  'America/New_York': { hour: n => `${on(1)}T0${n}:30:00Z`, day: lastDay },
  'Pacific/Auckland': { hour: n => `${lastDay}T2${n}:30:00Z`, day: on(1) },
}

// The old books' last month: 900.00 of counter sales, 40.00 of hosting, invoice 1049 of 360.00 with
// 120.00 paid, and invoice 1051 of 540.00. The bank holds 980.00 and customers owe 780.00.
const head = (report, asOf = '') => `Lantern Evening Courses LLC\n${report}\n${asOf}\n\n`, end = `"As of ${long(oldEnd)}"`
const oldBooks = {
  source: 'quickbooks-online', stop: [], banks: [{ account: 'Checking', institution: 'Synthetic Bank', last4: '2207', statementBalance: '980.00' }],
  files: {
    accounts: head('Account List') + `Full name,Type,Detail type,Description
Checking,Bank,Checking,
Accounts Receivable (A/R),Accounts receivable (A/R),Accounts Receivable (A/R),
Accounts Payable (A/P),Accounts payable (A/P),Accounts Payable (A/P),
Retained Earnings,Equity,Retained Earnings,
Course Income,Income,Service/Fee Income,
Exchange Differences,Income,Service/Fee Income,
Software,Expenses,Office/General Administrative Expenses,
`,
    customers: head('Customer Contact List') + 'Customer full name,Phone numbers,Email\nAda Quill,,ada@example.test\nBram Vale,,bram@example.test\n',
    vendors: head('Vendor Contact List') + 'Vendor,Phone numbers,Email\nCloud Loom GmbH,,\n',
    trialBalance: head('Trial Balance', end) + ',Debit,Credit\nChecking,980.00,\nAccounts Receivable (A/R),780.00,\nSoftware,40.00,\nCourse Income,,"1,800.00"\nTOTAL,"$1,800.00","$1,800.00"\n',
    openInvoices: head('Open Invoices', end) + `,Date,Transaction type,Num,Terms,Due date,Amount,Open balance
Ada Quill
,${us(o(15))},Invoice,1049,Net 30,${us(d(15))},360.00,240.00
Total for Ada Quill,,,,,,$360.00,$240.00
Bram Vale
,${us(o(26))},Invoice,1051,Net 30,${us(d(26))},540.00,540.00
Total for Bram Vale,,,,,,$540.00,$540.00
TOTAL,,,,,,$900.00,$780.00
`,
    unpaidBills: head('Unpaid Bills', end) + ',Date,Transaction type,Num,Due date,Past due,Amount,Open balance\nTOTAL,,,,,$0.00,$0.00\n',
    generalLedger: head('General Ledger', `"${long(o(1))} - ${long(oldEnd)}"`) + `,Date,Transaction Type,Num,Name,Memo/Description,Split,Amount,Balance
Checking
,${us(o(5))},Deposit,,,Counter sales,Course Income,900.00,900.00
,${us(o(12))},Expense,,Cloud Loom GmbH,HOSTING,Software,-40.00,860.00
,${us(o(25))},Payment,77,Ada Quill,,Accounts Receivable (A/R),120.00,980.00
Total for Checking,,,,,,,$980.00,
Accounts Receivable (A/R)
,${us(o(15))},Invoice,1049,Ada Quill,,Course Income,360.00,360.00
,${us(o(25))},Payment,77,Ada Quill,,Checking,-120.00,240.00
,${us(o(26))},Invoice,1051,Bram Vale,,Course Income,540.00,780.00
Total for Accounts Receivable (A/R),,,,,,,$780.00,
Course Income
,${us(o(5))},Deposit,,,Counter sales,Checking,900.00,900.00
,${us(o(15))},Invoice,1049,Ada Quill,,Accounts Receivable (A/R),360.00,"1,260.00"
,${us(o(26))},Invoice,1051,Bram Vale,,Accounts Receivable (A/R),540.00,"1,800.00"
Total for Course Income,,,,,,,"$1,800.00",
Software
,${us(o(12))},Expense,,Cloud Loom GmbH,HOSTING,Checking,40.00,40.00
Total for Software,,,,,,,$40.00,
`,
  },
}

export async function firstMonthAfterAMove(t, timeZone) {
  const { hour, day } = companies[timeZone], behind = day === lastDay
  const stripe = paymentLinkStripe(({ charge, payOut }) => () => {
    // The old books hold this sale and its payout among their counter sales.
    charge('before_the_move', o(3) + 'T17:00:00Z', 8000)
    payOut(o(5) + 'T17:00:00Z', o(4) + 'T17:00:00Z')
    charge('evening', hour(1), 10000)
    charge('invoice_1051', hour(2), 54000)
    payOut(4, 3).arrival_date = Date.parse(on(4) + 'T00:00:00Z') / 1000
  })
  const { h, read, write, refused, untilDone } = await door(t, { outbound: stripe.outbound, timeZone, booksStart: o(1) })
  const { command, view } = h

  // The staged move shows the owner the old month beside Pantry's, and writes nothing.
  const preview = await read('move_in.preview', oldBooks)
  assert.equal(preview.ready, true, JSON.stringify([preview.problem, preview.checks.filter(c => !c.ok), preview.refused]))
  await untilDone('move_in.continue', 'completed', (await write('move_in.stage', { ...oldBooks, fingerprint: preview.fingerprint })).id)
  const staged = await everything(h.db), compared = await read('move_in.compare')
  assert.deepEqual([compared.period, compared.cases], [{ from: o(1), to: oldEnd }, 3])
  assert.deepEqual(compared.measures.slice(1, 4).map(m => [m.old, m.new]), [['$980.00', '$980.00'], ['$780.00', '$780.00'], ['$0.00', '$0.00']])
  assert.deepEqual(altered(staged, await everything(h.db)).filter(name => !name.startsWith('agent_door_')), [])
  // The owner signs the opening balances, connects Stripe and gives the billing tool its credential.
  const cut = (await view('move-in')).cutovers[0]
  await command('move-in.accept', { id: cut.id, revision: cut.revision })
  const { accounts, banks } = await read('books.inspect'), acct = Object.fromEntries(accounts.map(a => [a.name, a.id])), bank = banks.find(b => b.name === 'Checking')
  await command('stripe.connect', { secretKey: 'synthetic-pantry-2828' })
  const credential = await command('integration.create', { name: 'Billing', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const call = async (path, body) => (await h.send('/api/pantry/integration/v1/sales-ledger' + path, { shape: 'sales-ledger/1', source: 'nectar', ...body }, { headers: { authorization: `Bearer ${credential.token}` } })).value
  const send = async (...entries) => (await call('', { startedBy: 'agent', accounts: { income: acct['Course Income'], bank: bank.id, exchange: acct['Exchange Differences'] }, entries })).results.map(r => r.code ?? r.status)
  const entry = (id, kind, date, name, more) => ({ id, kind, date, currency: 'USD', customer: { id: name, name }, ...more })
  const bill = (number, date, name, cents, more) => entry(number, 'invoice', date, name, { number, due: d(28), total: cents, lines: [{ description: 'Course', net: cents, tax: null }], ...more })
  const paid = (id, date, name, amount, reference, invoice, more) => entry(id, 'payment', date, name, { amount, reference, applied: invoice ? [{ invoice, amount }] : [], ...more })

  // The month. The billing tool sends the old invoices first, then what it billed and received.
  const old = [bill('1049', o(15), 'Ada Quill', 36000), bill('1051', o(26), 'Bram Vale', 54000)]
  const counted = paid('p0', o(25), 'Ada Quill', 12000, 'ADA QUILL 77', '1049')
  const month = [paid('p1', d(10), 'Ada Quill', 24000, 'ACH ADA QUILL', '1049'), bill('N-1', d(12), 'Ada Quill', 15000),
    bill('N-2', d(15), 'Anna Weiss', 20000, { currency: 'EUR', books: { rate: '1.10', source: 'Synthetic published table' } }), paid('p2', d(28), 'Ada Quill', 6000, 'ACH ADA QUILL 2', null)]
  // Bram Vale pays the old invoice by card on the last evening. The tool dates it in the company's own day. In
  // Auckland Stripe tells Pantry first, so it stands as a card sale until the tool says which invoice it paid.
  const card = paid('p3', day, 'Bram Vale', 54000, 'pi_invoice_1051', '1051'), applied = entry('a1', 'application', on(2), 'Ada Quill', { of: 'p2', applied: [{ invoice: 'N-1', amount: 6000 }] })
  const sent = behind ? [card, applied] : [applied], last = behind ? [] : [card]
  assert.deepEqual(await send(...old, counted, ...month, ...sent), ['already', 'already', 'before_books', ...Array(4 + sent.length).fill('recorded')])
  // Pantry's own invoice is paid on its card page that evening, and a payment link sells a course.
  const ada = (await view('sales')).customers?.find(c => c.name === 'Ada Quill')?.id ?? (await write('contact.record', { kind: 'customer', name: 'Ada Quill' })).id
  const invoice = await write('invoice.issue', { customerId: ada, issueDate: d(20), dueDate: on(20), lines: [{ description: 'Evening course', rate: '400', accountId: acct['Course Income'], taxCode: 'exempt' }] })
  await command('invoice.send', { id: invoice.id })
  const token = (await view('sales')).invoices.find(i => i.id === invoice.id).link_token
  const page = await h.send('/i/' + token + '/pay', undefined, { raw: 'method=card', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  const session = page.headers.get('location').split('/').at(-1)
  stripe.release(session, invoice.id, hour(0))
  await h.send('/i/' + token + '?checkout=' + session)
  const stripeAgain = async () => {
    await h.db.prepare('UPDATE pt_stripe SET payouts_synced_at=NULL').run()
    await h.cron()
    await command('stripe.events-compare', {})
  }
  await stripeAgain()
  // What waits starts with the evening's sales, not with the old books' own. The owner has card money booked from the
  // first day after the old books, and no earlier.
  const waiting = await read('card_sales.inspect')
  assert.deepEqual([waiting.since, waiting.items.map(i => i.id).sort()], [day, ['txn_evening', ...(behind ? [] : ['txn_invoice_1051'])]])
  const booking = { bankAccountId: bank.id, salesAccountId: acct['Course Income'] }
  assert.match(JSON.stringify(await command('stripe.payouts', { ...booking, from: oldEnd }, h.owner, 409)), /opening balances already count/)
  await command('stripe.payouts', { ...booking, from: d(1) })
  await stripeAgain()
  if (!behind) assert.deepEqual(await send(...last), ['recorded'])
  // EUR 100.00 at 1.10 is 110.00. At the month end 1.15 makes it 115.00, and the EUR 200.00 sale 230.00.
  await write('bill.record', { supplier: 'Cloud Loom GmbH', reference: 'CL-9', billDate: d(20), currency: 'EUR', rate: { value: '1.10', source: 'Synthetic published table' }, lines: [{ description: 'Hosting', amount: '100', accountId: acct.Software }] })
  const revalue = { month: kept, currency: 'EUR', rate: { value: '1.15', source: 'Synthetic closing table' }, exchangeAccountId: acct['Exchange Differences'] }
  assert.deepEqual([(await write('currency.revalue', revalue)).exchangeGain, (await write('currency.revalue', revalue)).revalued], [500, 0])

  // 400.00 less 11.90, 100.00 less 3.20 and 540.00 less 15.96 is a payout of 1,008.94.
  const balances = async asOf => Object.fromEntries((await view('reports/trial-balance?to=' + asOf)).rows.filter(r => r.net).map(r => [r.name, r.net]))
  const cardMoney = { 'Stripe balance': 100894, 'Stripe fees': 3106 }
  // Customers owe 90.00 of N-1 after what is held for Ada Quill, 230.00 in euros, and in Auckland still the 540.00 and 400.00.
  const monthEnd = { Checking: 128000, ...(behind ? cardMoney : {}), 'Accounts Receivable (A/R)': behind ? 32000 : 126000, 'Accounts Payable (A/P)': -11500, 'Course Income': behind ? -267000 : -257000, 'Exchange Differences': -500, Software: 15000 }
  const after = { Checking: 228894, 'Stripe fees': 3106, 'Accounts Receivable (A/R)': 31000, 'Accounts Payable (A/P)': -11000, 'Course Income': -267000, Software: 15000 }
  const owing = async () => {
    const [r, p] = [await read('receivables.aging', { asOf: lastDay }), await read('payables.aging', { asOf: lastDay })]
    return [r.agrees, r.openTotal, r.paidAndAppliedLater.invoices.map(i => i.amount), r.valuation, r.controlBalance, p.agrees, p.controlBalance]
  }
  // The tool's own figures: 780.00 before, less 240.00 and 60.00, 150.00 more, and in New York less the 540.00.
  const agrees = async () => {
    const checked = await call('/check', { from: d(1), to: lastDay, entries: [...month, card, applied], figures: { customersOwe: behind ? 9000 : 63000, customersOweBefore: 78000 } })
    return [checked.agrees, checked.differences]
  }
  const state = async () => [await balances(lastDay), await balances(on(28)), await owing(), await h.db.prepare('SELECT count(*) n FROM pt_journal_entries').first('n')]
  const settled = await state()
  assert.deepEqual(settled[0], monthEnd)
  assert.deepEqual(settled[1], after)
  // 60.00 of what was open on the last day had already arrived. It was put against N-1 two days later.
  assert.deepEqual(settled[2], [true, behind ? 37000 : 131000, [6000], 1000, behind ? 32000 : 126000, true, 11500])

  const again = async label => {
    assert.deepEqual([...new Set(await send(...old, ...month, card, applied))], ['already'], label)
    assert.deepEqual(await send(counted), ['before_books'], label)
    await stripeAgain()
    assert.deepEqual((await read('card_sales.inspect')).items, [], label)
    assert.deepEqual(await agrees(), [true, []], label)
    assert.deepEqual((await read('move_in.compare')).measures, compared.measures, label)
    assert.deepEqual(await state(), settled, label)
  }
  await again('sent again')
  // The previous release, put back for a while, reads these evenings in UTC and marks what it finds booked on another day.
  await h.db.prepare("UPDATE pt_stripe_clearing_items SET reason='Provider item changed after observation; review its posting.' WHERE entry_id IS NOT NULL").run()
  assert.equal((await view('stripe/clearing')).ok, false)
  await again('after the previous release')
  assert.equal((await view('stripe/clearing')).ok, true)

  // The bank's statement, then the close and the lock with the tools alone.
  const file = { bankAccountId: bank.id, fileName: 'first-month.csv', confirmLast4: '2207', start: d(1), end: lastDay, opening: '980.00', closing: '1280.00', content: `Date,Description,Amount\n${d(10)},ACH ADA QUILL,240.00\n${d(28)},ACH ADA QUILL 2,60.00\n` }
  const { id: statementId } = await write('statement.import', file)
  await write('match.record', { statementId })
  await write('reconciliation.complete', { statementId })
  await write('close.prepare', { period: kept })
  for (const b of (await read('investigation.inspect', { period: kept, asOf: lastDay })).bills.filter(b => !b.documented)) await write('bill.no_document', { billId: b.id, reason: 'Synthetic bill' })
  for (const task of (await read('close.inspect', { period: kept })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked the balances' })
  await write('period.lock', { period: kept })
  await again('after the lock')
  assert.equal((await write('statement.import', file)).duplicate, true)
  assert.equal((await refused('currency.revalue', { ...revalue, rate: { value: '1.16', source: 'Synthetic closing table' } })).code, 'period_locked')
  assert.deepEqual(await send(paid('p9', lastDay, 'Ada Quill', 1000, 'ACH LATE', null)), ['month_closed'])
  assert.deepEqual(await state(), settled)

  // The month of the opening balances is still open under the locked one: it is named, and the same tools lock it.
  const { openBefore } = await read('close.inspect', { period: kept }), [first] = openBefore.months
  assert.deepEqual(openBefore.months, (await view(`close/${kept}`)).openBefore)
  assert.ok(first < kept)
  await write('close.prepare', { period: first })
  for (const task of (await read('close.inspect', { period: first })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Agrees to the signed opening balances' })
  await write('period.lock', { period: first })
  assert.equal((await read('close.inspect', { period: kept })).openBefore, undefined)
  assert.deepEqual(await state(), settled)

  // A day before the books start counts in the first month, so its lock covers it too, and nothing moves.
  const { results: spare } = await h.db.prepare("SELECT id FROM pt_accounts WHERE type = 'expense' AND active = 1 ORDER BY code LIMIT 2").all()
  const early = { date: `${Number(first.slice(0, 4)) - 1}-06-15`, memo: 'Put to an old date', lines: [{ accountId: spare[0].id, debit: '1' }, { accountId: spare[1].id, credit: '1' }] }
  assert.equal((await refused('journal.record', early)).code, 'period_locked')
  assert.deepEqual(await state(), settled)
  // While the first month is open an entry may still go there. The answer says what it does, and both closes name it.
  await command('period.request-reopen', { period: first, reason: 'Correct the opening balances' })
  await command('period.decide-reopen', { id: (await view('close/' + first)).requests[0].id, decision: 'approve' })
  const put = await write('journal.record', early)
  assert.match(put.beforeBooksStart, /opening balances.*the locked month.*pantry\.journal\.reverse/)
  for (const [period, afterLock] of [[first, undefined], [kept, true]]) assert.deepEqual((await read('close.inspect', { period })).beforeStart.entries.map(e => [e.id, e.postedAfterLock]), [[put.id, afterLock]])
  // Taken out on its own date it moves nothing any more, and neither close names the pair.
  await write('journal.reverse', { id: put.id, date: early.date, memo: 'Belongs to a later day' })
  for (const period of [first, kept]) assert.equal((await read('close.inspect', { period })).beforeStart, undefined)
  assert.deepEqual((await state()).slice(0, 3), settled.slice(0, 3))
  // Sales tax counted on such a day keeps its state too, once the first month is locked again.
  const owed = await command('account.save', { code: '2291', name: 'Old sales tax', type: 'liability', subtype: 'tax' })
  const tax = await command('tax-code.save', { name: 'Old sales tax', state: 'NY', rate: '10', accountId: owed.id })
  const taxed = await write('journal.record', { ...early, memo: 'An old sale', lines: [{ accountId: spare[0].id, debit: '11' }, { accountId: spare[1].id, credit: '10' }, { accountId: tax.account_id, credit: '1', taxCode: tax.id, taxSide: 'sales', taxNet: '10' }] })
  await write('journal.reverse', { id: taxed.id, date: early.date, memo: 'Belongs to a later day' })
  await write('close.prepare', { period: first })
  for (const task of (await read('close.inspect', { period: first })).tasks.filter(x => !x.done)) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Agrees to the signed opening balances' })
  await write('period.lock', { period: first })
  await command('tax-code.save', { id: tax.id, revision: tax.revision, name: tax.name, state: 'NJ' }, h.owner, 409)
}
