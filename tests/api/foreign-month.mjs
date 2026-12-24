// Two invented companies with bills and sales in US dollars, kept by a signed
// bookkeeper with only the tools: a UK studio with VAT that pays by a pound
// card, and an Australian shop with GST whose supplier bill is open over a month
// end. Every expected figure is worked out by hand below, never read from Pantry.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { studio } from './vat-quarter.mjs'

const lastCents = async (db, code, to) => (await db.prepare(`SELECT COALESCE(SUM(l.debit_cents-l.credit_cents),0) n FROM pt_journal_lines l
  JOIN pt_journal_entries e ON e.id=l.entry_id AND e.status='posted' JOIN pt_accounts a ON a.id=l.account_id WHERE a.code=? AND e.entry_date<=?`).bind(code, to).first('n'))
const balances = async (db, to, codes) => Object.fromEntries(await Promise.all(codes.map(async code => [code, await lastCents(db, code, to)])))

/** Import one statement, match each line to the posting of the same amount, reconcile. */
async function reconcile({ read, write }, { bank, last4 = '1234', start, end, opening, closing, lines }) {
  const { id } = await write('statement.import', { bankAccountId: bank.id, fileName: start + '-' + last4 + '.csv', confirmLast4: last4, start, end, opening, closing,
    content: 'Date,Description,Amount\n' + lines.map(l => l.join(',')).join('\n') + '\n' })
  const statement = await read('statement.inspect', { id })
  for (const line of statement.lines) await write('match.record', { bankLineIds: [line.id], journalLineIds: [statement.postings.find(p => p.amount === line.amount_cents).id] })
  await write('reconciliation.complete', { statementId: id })
}
async function close({ read, write }, period, asOf) {
  await write('close.prepare', { period })
  for (const bill of (await read('investigation.inspect', { period, asOf })).bills.filter(b => !b.documented)) await write('bill.no_document', { billId: bill.id, reason: 'Synthetic bill' })
  for (const task of (await read('close.inspect', { period })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked the balances' })
  await write('period.lock', { period })
}
const profit = async (read, from, to, line = 'net-income') => { const r = await read('report.inspect', { report: 'profit-and-loss', line, from, to, basis: 'accrual' }); assert.equal(r.ties, true); return r.figure }

export async function poundStudio(t) {
  const s = await studio(t, { legalName: 'Tidewater Studio Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const { h, read, ask, write, refused, acct, bank, contact } = s
  const card = await write('bank_account.record', { name: 'Pound card', institution: 'Synthetic Card', accountId: acct['2100'], numberLast4: '5678', openingDate: '2026-10-31', openingBalance: '0' })
  const exchange = (await write('account.record', { code: '4950', name: 'Exchange differences', type: 'income' })).id
  const vat = (await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })).id
  const reverse = (await write('tax.code.record', { name: 'VAT reverse charge', country: 'GB', taxName: 'VAT', treatment: 'reverse-charge', rate: '20' })).id
  const source = 'Synthetic published table, November 2026', rate = value => ({ value, source })
  await contact('vendor', 'Cloud Tools Inc')
  const bill = (reference, billDate, amount, more) => ({ supplier: 'Cloud Tools Inc', reference, billDate, currency: 'USD', lines: [{ description: 'Software', amount, accountId: acct['6200'], taxCode: reverse }], ...more })
  const paid = (b, date, more) => ({ billId: b.id, bankAccountId: card.id, date, reference: 'CARD ' + date, ...more })

  // Without a rate the tool says what it needs. It never picks one.
  const missing = await refused('bill.record', bill('CT-1', '2026-11-03', '120'))
  assert.equal(missing.code, 'rate_needed')
  assert.match(missing.next, /source/)
  // USD 120.00 at 0.78 is 93.60. The card took 94.75, so 1.15 is a loss.
  const first = await write('bill.record', bill('CT-1', '2026-11-03', '120', { rate: rate('0.78') }))
  assert.deepEqual([first.status, first.total, first.foreign], ['posted', 9360, { currency: 'USD', total: 12000, rate: '1 USD = 0.78 GBP', rateSource: source }])
  assert.equal((await refused('bill.payment.record', paid(first, '2026-11-04', { amount: '94.75', foreignAmount: '120' }))).code, 'exchange_account_needed')
  assert.equal((await refused('bill.payment.record', paid(first, '2026-11-04', { foreignAmount: '120.01', amount: '94.75', exchangeAccountId: exchange }))).code, 'more_than_open')
  const payment = { ...paid(first, '2026-11-04', { amount: '94.75', foreignAmount: '120', exchangeAccountId: exchange }), idempotency_key: 'card-1' }
  const settled = await read('bill.payment.record', payment)
  assert.deepEqual([settled.settled, settled.bank, settled.fee, settled.exchangeGain, settled.stillOpen], [9360, 9475, 0, -115, { foreign: 0, book: 0 }])
  // The same call again, and the same money under a new key, never pay twice.
  assert.equal((await read('bill.payment.record', payment)).id, settled.id)
  assert.equal((await refused('bill.payment.record', { ...payment, idempotency_key: 'card-1-again' })).code, 'already_recorded')
  // The card's own amount gives the rate: 39.48 for USD 49.99, so nothing is gained or lost.
  const second = await write('bill.record', bill('CT-2', '2026-11-10', '49.99', { bankAmount: '39.48' }))
  assert.equal(second.total, 3948)
  assert.equal((await write('bill.payment.record', paid(second, '2026-11-10', { amount: '39.48', foreignAmount: '49.99' }))).exchangeGain, 0)
  // Recorded at 0.87 by mistake and put right after posting: USD 300.00 at 0.77 is 231.00.
  const wrong = await write('bill.record', bill('CT-3', '2026-11-17', '300', { rate: rate('0.87') }))
  await write('payable.reverse', { kind: 'bill', id: wrong.id, date: '2026-11-17', reason: 'Rate read from the wrong row' })
  const third = await write('bill.record', bill('CT-3-2', '2026-11-17', '300', { rate: rate('0.77') }))
  // The card took 232.80, of which 6.80 is its fee: 226.00 against 231.00 is a gain of 5.00.
  const withFee = await write('bill.payment.record', paid(third, '2026-11-18', { amount: '232.80', foreignAmount: '300', fee: { amount: '6.80', accountId: acct['6400'] } }))
  assert.deepEqual([withFee.settled, withFee.bank, withFee.fee, withFee.exchangeGain], [23100, 23280, 680, 500])

  // USD 2,000.00 and 400.00 VAT at 0.80 is 1,600.00 and 320.00.
  const customerId = await contact('customer', 'Harbor Books LLC')
  const line = r => [{ description: 'Design', rate: r, accountId: acct['4000'], taxCode: vat }]
  const sale = await write('invoice.issue', { customerId, issueDate: '2026-11-05', currency: 'USD', rate: rate('0.80'), lines: line('2000') })
  assert.deepEqual([sale.total, sale.foreign.total], [192000, 240000])
  // The customer reads dollars in the mail, on the page and in the PDF. Only the VAT due here is also said in pounds.
  assert.equal(sale.reminders.state, 'other_currency')
  assert.equal((await write('invoice.send', { invoiceId: sale.id })).accepted, 1)
  const mail = h.mail.at(-1), page = async () => (await fetch(h.origin + new URL(/https?:\S+\/i\/\S+/.exec(mail.text)[0]).pathname)).text()
  assert.match(mail.subject, /\$2,400\.00 due/)
  assert.match(mail.text, /for \$2,400\.00, due/)
  // A draft holds book money. One that asks for dollars is not saved as so many pounds.
  const draft = { customerId, issueDate: '2026-11-05', lines: [{ description: 'Design', qty: '1', rate: '100', accountId: acct['4000'] }] }
  const drafts = async () => (await h.db.prepare("SELECT count(*) AS n FROM pt_invoices WHERE status='draft'").first()).n, saved = await drafts()
  await h.command('invoice.save-draft', { ...draft, currency: 'USD' }, h.owner, 400)
  assert.equal(await drafts(), saved)
  const shown = await page()
  for (const words of ['$2,000.00', '$400.00', 'Current balance: $2,400.00', 'in GBP: £320.00, at 1 USD = 0.8 GBP']) assert.ok(shown.includes(words), words)
  assert.doesNotMatch(shown.replace(/<p[^>]*>[^<]*in GBP[^<]*<\/p>/, ''), /£/)
  // Looked at with a template, it asks for the same dollars.
  const { document: sent } = await h.view(`invoice-documents/${sale.id}/preview`), { document: tried } = await h.view(`invoice-documents/${sale.id}/preview?templateId=standard`)
  assert.deepEqual([tried.currency, tried.lines, tried.totals, tried.notes], [sent.currency, sent.lines, sent.totals, sent.notes])
  // USD 1,000.00 arrived as 790.00 against 800.00. USD 800.00 arrived as 650.00 after a 4.00 fee, against 640.00.
  const received = (date, more) => ({ invoiceId: sale.id, bankAccountId: bank.id, date, reference: 'WIRE ' + date, ...more })
  assert.equal((await refused('receipt.record', received('2026-11-12', { amount: '790' }))).code, 'foreign_amount_needed')
  assert.equal((await write('receipt.record', received('2026-11-12', { amount: '790', foreignAmount: '1000' }))).exchangeGain, -1000)
  const part = await write('receipt.record', received('2026-11-24', { amount: '650', foreignAmount: '800', fee: { amount: '4', accountId: acct['6400'] } }))
  assert.deepEqual([part.settled, part.bank, part.fee, part.exchangeGain, part.stillOpen], [64000, 65000, 400, 1400, { foreign: 60000, book: 48000 }])
  // The list of invoices names the dollars beside the pounds the books hold.
  const listed = (await h.view('sales')).invoices.find(i => i.id === sale.id)
  assert.deepEqual([listed.total_cents, listed.open_cents, listed.foreign], [192000, 48000, { currency: 'USD', total_cents: 240000, open_cents: 60000 }])
  const pdf = async query => Buffer.from(await (await fetch(h.origin + new URL(/https?:\S+\/i\/\S+/.exec(mail.text)[0]).pathname + '/invoice.pdf' + query)).arrayBuffer())
  const copied = (await pdf('')).toString('latin1')
  for (const words of ['(Copy of Invoice ' + sale.number + ')', '($2,400.00)', '(-$1,800.00)', '($600.00)']) assert.ok(copied.includes(words), words)
  assert.deepEqual(await pdf('?issued=1'), Buffer.from(mail.attachments[0].content, 'base64'))
  assert.equal((await refused('receipt.record', received('2026-11-25', { amount: '500', foreignAmount: '600.01' }))).code, 'more_than_open')
  // The last USD 600.00 is credited at the invoice's own rate: 400.00 and 80.00 VAT.
  const credit = await write('credit.issue', { invoiceId: sale.id, date: '2026-11-26', reason: 'One page dropped', lines: line('500') })
  assert.deepEqual([credit.total, credit.foreign.total], [48000, 60000])
  // Between two days: what the customer paid in dollars and what that was in the books before its 4.00 fee. The first payment came before them.
  const { moneyReceived: came } = await read('receivables.aging', { asOf: '2026-11-30', receivedFrom: '2026-11-13' })
  assert.deepEqual([came.currencies, came.receivedTotal, came.givenBackTotal, came.feesKept, came.received.map(r => [r.date, r.amount, r.inBook, r.fee])],
    [[{ currency: 'USD', received: 80000, receivedInBook: 65400, givenBack: 0, givenBackInBook: 0 }], 65400, 0, 400, [['2026-11-24', 80000, 65400, 400]]])
  const settledPage = await page()
  for (const words of ['Current balance: $0.00', '$1,000.00 · Payment received', '$800.00 · Payment received', '$600.00 · Credit ' + credit.number]) assert.ok(settledPage.includes(words), words)

  // Losses 1.15 and 10.00, gains 5.00 and 14.00: 7.85. VAT 320.00 - 80.00 on sales, and
  // the reverse charge 18.72 + 7.90 + 46.20 both due and back.
  const month = await read('currency.inspect', { asOf: '2026-11-30', from: '2026-11-01' })
  assert.deepEqual([month.open, month.realizedGain, month.settlements.reduce((n, e) => n + e.fee, 0)], [[], 785, 1080])
  const owed = await read('tax.inspect', { from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual([owed.taxOnSales, owed.reverseChargeDue, owed.taxOnPurchases, owed.owed, owed.ledger.ties], [24000, 7282, 7282, 24000, true])
  assert.deepEqual(await balances(h.db, '2026-11-30', ['1000', '1200', '2000', '2100', '2200', '4000', '4950', '6200', '6400']),
    { 1000: 144000, 1200: 0, 2000: 0, 2100: -36703, 2200: -24000, 4000: -120000, 4950: -785, 6200: 36408, 6400: 1080 })
  // 1,200.00 - 364.08 - 10.80 + 7.85
  assert.equal(await profit(read, '2026-11-01', '2026-11-30'), 83297)
  await reconcile(s, { bank, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '1440', lines: [['2026-11-12', 'WIRE', '790.00'], ['2026-11-24', 'WIRE', '650.00']] })
  await reconcile(s, { bank: card, last4: '5678', start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '-367.03',
    lines: [['2026-11-04', 'CLOUD TOOLS', '-94.75'], ['2026-11-10', 'CLOUD TOOLS', '-39.48'], ['2026-11-18', 'CLOUD TOOLS', '-232.80']] })
  await close(s, '2026-11', '2026-11-30')
  for (const [tool, args] of [['bill.record', bill('CT-4', '2026-11-28', '10', { rate: rate('0.78') })], ['currency.revalue', { month: '2026-11', currency: 'USD', rate: rate('0.78') }]])
    assert.equal((await refused(tool, args)).code, 'period_locked')
  // USD 120.00 at 0.80 is 96.00, and 90.00 at the month end. What customers owe can still be read, with the 6.00 named.
  await write('invoice.issue', { customerId, issueDate: '2026-12-01', currency: 'USD', rate: rate('0.80'), lines: line('100') })
  await write('currency.revalue', { month: '2026-12', currency: 'USD', rate: rate('0.75') })
  const owing = await read('receivables.aging', { asOf: '2026-12-31' })
  assert.deepEqual([owing.openTotal, owing.valuation, owing.controlBalance, owing.agrees], [9600, -600, 9000, true])
  // The two wires of November, in the dollars the customer paid.
  assert.deepEqual((await read('receivables.aging', { asOf: '2026-11-30', receivedFrom: '2026-11-01' })).moneyReceived.currencies.filter(x => x.received), [{ currency: 'USD', received: 180000, receivedInBook: 144400, givenBack: 0, givenBackInBook: 0 }])
  // A sale of the last day is at the closing rate already. It moves by nothing, and the month does not ask for it again.
  await write('invoice.issue', { customerId, issueDate: '2026-12-31', currency: 'USD', rate: rate('0.75'), lines: line('80') })
  const again = await write('currency.revalue', { month: '2026-12', currency: 'USD', rate: rate('0.75') })
  assert.deepEqual([again.revalued, again.unchanged], [0, 1])
  await write('close.prepare', { period: '2026-12' })
  const { otherCurrencies } = await read('close.inspect', { period: '2026-12' })
  assert.deepEqual([otherCurrencies.open, otherCurrencies.notRevalued, otherCurrencies.next], [2, 0, undefined])
  assert.equal(h.mail.length, 1,'only the invoice that was sent')
  assert.ok((await ask('currency.inspect', { asOf: '2026-11-30' })).value.result)
}

export async function dollarSupplier(t) {
  const s = await studio(t, { legalName: 'Wattle Goods Pty Ltd', currency: 'AUD', taxMethod: 'accrual', timeZone: 'Australia/Sydney', booksStart: '2026-09-30' })
  const { h, read, write, refused, acct, bank, contact } = s
  const exchange = (await write('account.record', { code: '6900', name: 'Exchange differences', type: 'expense' })).id
  const gst = (await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' })).id
  await contact('vendor', 'Mill Supply Inc')
  const customerId = await contact('customer', 'Local Cafe')
  // An owner who lets the agent keep the rate list grants that one tool.
  await write('currency.rate.record', { currency: 'USD', date: '2026-10-20', value: '1.52', source: 'Synthetic closing rate, 20 October' })
  // USD 1,000.00 at 1.52 is 1,520.00. The shop's own sale is 2,000.00 and 200.00 GST.
  const bill = await write('bill.record', { supplier: 'Mill Supply Inc', reference: 'MS-1', billDate: '2026-10-20', currency: 'USD', lines: [{ description: 'Stock', amount: '1000', accountId: acct['6300'] }] })
  assert.equal(bill.total, 152000)
  const sale = await write('invoice.issue', { customerId, issueDate: '2026-10-05', lines: [{ description: 'Goods', rate: '2000', accountId: acct['4000'], taxCode: gst }] })
  await write('receipt.record', { invoiceId: sale.id, bankAccountId: bank.id, date: '2026-10-08', amount: '2200', reference: 'EFT 1' })
  await write('close.prepare', { period: '2026-10' })
  const { otherCurrencies } = await read('close.inspect', { period: '2026-10' })
  assert.deepEqual([otherCurrencies.open, otherCurrencies.notRevalued], [1, 1])
  // At 1.55 the bill is 1,550.00, so 30.00 is a loss in October and comes back on 1 November.
  const closing = { month: '2026-10', currency: 'USD', rate: { value: '1.55', source: 'Synthetic closing rate, 31 October' } }
  const revalued = await write('currency.revalue', { ...closing, exchangeAccountId: exchange })
  assert.deepEqual([revalued.revalued, revalued.exchangeGain, revalued.reversedOn], [1, -3000, '2026-11-01'])
  assert.equal((await write('currency.revalue', closing)).revalued, 0)
  assert.deepEqual(await balances(h.db, '2026-10-31', ['2000', '6900']), { 2000: -155000, 6900: 3000 })
  assert.deepEqual(await balances(h.db, '2026-11-01', ['2000', '6900']), { 2000: -152000, 6900: 0 })
  assert.equal(await profit(read, '2026-10-01', '2026-10-31'), 200000 - 152000 - 3000)
  await reconcile(s, { bank, start: '2026-10-01', end: '2026-10-31', opening: '0', closing: '2200', lines: [['2026-10-08', 'EFT', '2200.00']] })
  await close(s, '2026-10', '2026-10-31')
  // The bank takes 1,541.00 with a fee of 11.00: 1,530.00 against 1,520.00 is a loss of 10.00 over both months.
  const paid = await write('bill.payment.record', { billId: bill.id, bankAccountId: bank.id, date: '2026-11-10', amount: '1541', foreignAmount: '1000', reference: 'TT 1', fee: { amount: '11', accountId: acct['6400'] } })
  assert.deepEqual([paid.settled, paid.exchangeGain, paid.fee], [152000, -1000, 1100])
  assert.deepEqual(await balances(h.db, '2026-11-30', ['1000', '2000', '6400', '6900']), { 1000: 65900, 2000: 0, 6400: 1100, 6900: 1000 })
  assert.equal(await profit(read, '2026-11-01', '2026-11-30'), 3000 - 1000 - 1100)
  // The GST is only the shop's own sale.
  assert.deepEqual([(await read('tax.inspect', { from: '2026-10-01', to: '2026-11-30' })).owed], [20000])
  await reconcile(s, { bank, start: '2026-11-01', end: '2026-11-30', opening: '2200', closing: '659', lines: [['2026-11-10', 'TT', '-1541.00']] })
  await close(s, '2026-11', '2026-11-30')
  assert.equal((await refused('payable.reverse', { kind: 'payment', id: paid.id, date: '2026-11-10', reason: 'Late' })).code, 'period_locked')

  // The owner lets the agent book up to 500.00 alone. A receipt counts at what it settles, however little reached the bank.
  const abroad = await write('invoice.issue', { customerId, issueDate: '2026-12-02', currency: 'USD', rate: { value: '1.5', source: 'Synthetic rate, 2 December' }, lines: [{ description: 'Goods', rate: '1000', accountId: acct['4000'], taxCode: 'exempt' }] })
  await s.adopt({ ...autonomousPolicy(), rules: [{ id: 'all', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }, { id: 'books', class: 'standard', do: 'autonomous' }, { id: 'small', class: 'commitment', max: { currency: 'AUD', amount: 50000 }, do: 'autonomous' }] })
  const received = (amount, foreignAmount, fee) => ({ invoiceId: abroad.id, bankAccountId: bank.id, date: '2026-12-10', amount, foreignAmount, reference: 'TT ' + amount, fee: { amount: fee, accountId: acct['6400'] } })
  assert.equal((await refused('receipt.record', received('1', '1000', '1499'))).code, 'approval_required')
  assert.equal((await write('receipt.record', received('296', '200', '4'))).settled, 30000)
  // No rate so far is the owner's, so even a small dollar bill waits. Once they confirm one, a bill near it counts in the book currency.
  const small = reference => ({ supplier: 'Mill Supply Inc', reference, billDate: '2026-12-03', currency: 'USD', rate: { value: '1.5', source: 'Synthetic rate, 3 December' }, lines: [{ description: 'Stock', amount: '100', accountId: acct['6300'] }] })
  assert.equal((await refused('bill.record', small('MS-2'))).code, 'approval_required')
  await h.command('currency.rate', { currency: 'USD', date: '2026-12-01', usdPerUnit: '1.52', source: 'The owner’s bank' })
  assert.equal((await write('bill.record', small('MS-3'))).total, 15000)
}
