// An invented UK studio pays dollar bills by a pound card and only later loads the
// card's statement, at the bank's own rate with its fee. Every expected figure is
// worked out by hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { studio } from './vat-quarter.mjs'

const csv = lines => 'Date,Description,Amount\n' + lines.map(l => l.join(',')).join('\n') + '\n'
const november = { from: '2026-11-01', to: '2026-11-30' }

export async function dollarCardStatements(t) {
  const s = await studio(t, { legalName: 'Kittiwake Studio Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const { h, read, write, refused, acct, bank, contact } = s
  const card = await write('bank_account.record', { name: 'Pound card', institution: 'Synthetic Card', accountId: acct['2100'], numberLast4: '5678', openingDate: '2026-10-31', openingBalance: '0' })
  const exchange = (await write('account.record', { code: '4950', name: 'Exchange differences', type: 'income' })).id
  const source = 'Synthetic published table, November 2026', rate = value => ({ value, source })
  await contact('vendor', 'Cloud Tools Inc')
  const bill = (reference, billDate, amount, value, currency = 'USD') => write('bill.record', { supplier: 'Cloud Tools Inc', reference, billDate, currency, rate: rate(value), lines: [{ description: 'Software', amount, accountId: acct['6200'] }] })
  const load = (account, last4, start, end, opening, closing, lines) => write('statement.import', { bankAccountId: account.id, fileName: `${last4}-${start}.csv`, confirmLast4: last4, start, end, opening, closing, content: csv(lines) })
  const paid = (b, date, amount, foreignAmount, more) => ({ billId: b.id, bankAccountId: card.id, date, reference: 'CARD ' + date, amount, foreignAmount, exchangeAccountId: exchange, ...more })
  const costs = async (span = november) => { const c = await read('costs.inspect', span); return { ...c, all: [...c.proposed, ...c.questions, ...c.notCosts] } }
  const profit = async (span = november) => read('report.inspect', { report: 'profit-and-loss', line: 'net-income', ...span, basis: 'accrual' })
  const ledger = async code => (await h.db.prepare("SELECT COALESCE(SUM(l.debit_cents-l.credit_cents),0) n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id=l.entry_id AND e.status='posted' JOIN pt_accounts a ON a.id=l.account_id WHERE a.code=?").bind(code).first('n'))
  const match = (line, posting) => write('match.record', { bankLineIds: [line], journalLineIds: [posting] })

  // An open dollar bill is no bank payment, so nothing is told as missing for it.
  const first = await bill('CT-1', '2026-11-03', '120', '0.78')
  assert.equal(first.total, 9360)
  // The card's statement arrives first. Its line is at the bank's rate with a fee, so it equals no figure in the books.
  await load(card, '5678', '2026-11-01', '2026-11-15', '0', '-96.25', [['2026-11-04', 'CLOUD TOOLS USD 120.00', '-96.25']])
  let c = await costs()
  assert.deepEqual([c.proposed, c.questions, c.notCosts.map(l => [l.kind, l.evidence?.billId])], [[], [], [['bill', first.id]]])
  assert.match(c.notCosts[0].next, /pantry\.bill\.payment\.record/)
  assert.equal((await refused('costs.record', { costs: [{ bankLineId: c.all[0].bankLineId, accountId: acct['6200'] }] })).code, 'not_a_new_cost')
  // Recorded with what the card took, the fee apart: 93.60 settled, 1.15 lost, 1.50 fee. The line meets that posting.
  const settled = await write('bill.payment.record', paid(first, '2026-11-04', '96.25', '120', { fee: { amount: '1.50', accountId: acct['6400'] } }))
  assert.deepEqual([settled.settled, settled.bank, settled.fee, settled.exchangeGain], [9360, 9625, 150, -115])
  c = await costs()
  assert.deepEqual([c.proposed, c.questions, c.notCosts.map(l => [l.kind, l.amount])], [[], [], [['recorded', 9625]]])
  await match(c.notCosts[0].bankLineId, c.notCosts[0].evidence.journalLineId)
  assert.deepEqual((await costs()).all, [])

  // A second bill is paid by card on the 28th, which the books do not know yet. A dollar sale and a pound sale.
  const second = await bill('CT-2', '2026-11-20', '300', '0.77')
  const customerId = await contact('customer', 'Harbor Books LLC')
  const sale = (issueDate, amount, more) => write('invoice.issue', { customerId, issueDate, lines: [{ description: 'Design', rate: amount, accountId: acct['4000'], taxCode: 'exempt' }], ...more })
  const dollarSale = await sale('2026-11-05', '1000', { currency: 'USD', rate: rate('0.79') })
  const poundSale = await sale('2026-11-09', '1000')
  await write('receipt.record', { invoiceId: poundSale.id, bankAccountId: bank.id, date: '2026-11-10', amount: '1000', reference: 'IN 1' })
  await load(bank, '1234', '2026-11-01', '2026-11-30', '0', '1000', [['2026-11-10', 'HARBOR', '1000.00']])
  const bankStatement = (await read('statement.inspect', { id: (await h.db.prepare('SELECT id FROM pt_statements WHERE bank_account_id=?').bind(bank.id).first('id')) }))
  await match(bankStatement.lines[0].id, bankStatement.postings.find(p => p.amount === 100000).id)

  // Month end. 300.00 USD is 240.00 against 231.00, and 1,000.00 USD is 800.00 against 790.00.
  const revalued = await write('currency.revalue', { month: '2026-11', currency: 'USD', rate: rate('0.80'), exchangeAccountId: exchange })
  assert.deepEqual([revalued.revalued, revalued.exchangeGain], [2, 100])
  // The rest of the card's statement arrives after it. The line is the open bill's, never a new cost.
  await load(card, '5678', '2026-11-16', '2026-11-30', '-96.25', '-332.25', [['2026-11-28', 'CLOUD TOOLS', '-236.00']])
  c = await costs()
  assert.deepEqual([c.proposed, c.questions, c.notCosts.map(l => [l.kind, l.evidence?.billId])], [[], [], [['bill', second.id]]])
  // The revaluation counted the bill as open, so the payment is dated after it, and the November line still meets it.
  const late = await refused('bill.payment.record', paid(second, '2026-11-28', '236', '300'))
  assert.match(late.message + ' ' + (late.next ?? ''), /later date|after/i)
  const after = await write('bill.payment.record', paid(second, '2026-12-01', '236', '300'))
  assert.deepEqual([after.settled, after.bank, after.exchangeGain], [23100, 23600, -500])
  c = await costs()
  assert.deepEqual([c.proposed, c.questions, c.notCosts.map(l => l.kind)], [[], [], ['recorded']])
  await match(c.notCosts[0].bankLineId, c.notCosts[0].evidence.journalLineId)
  // November's card statement cannot be reconciled with that match, because the books left the card in December.
  // The way out: the money leaves the card in November against a waiting account, which December clears.
  const [early, last] = (await h.db.prepare('SELECT id FROM pt_statements WHERE bank_account_id=? ORDER BY start_date').bind(card.id).all()).results
  await write('reconciliation.complete', { statementId: early.id })
  assert.equal((await refused('reconciliation.complete', { statementId: last.id })).code, 'books_conflict')
  await write('match.undo', { id: (await read('statement.inspect', { id: last.id })).lines[0].match_id, reason: 'Match it in November' })
  const waiting = (await write('account.record', { code: '1390', name: 'Card payments recorded later', type: 'asset' })).id
  await write('journal.record', { date: '2026-11-28', memo: 'Paid by card, bill settled 1 December', lines: [{ accountId: waiting, debit: '236' }, { accountId: acct['2100'], credit: '236' }] })
  const lastStatement = await read('statement.inspect', { id: last.id })
  await match(lastStatement.lines[0].id, lastStatement.postings.find(p => p.amount === -23600 && !p.match_id).id)
  await write('journal.record', { date: '2026-12-01', memo: 'Card line of 28 November met', lines: [{ accountId: acct['2100'], debit: '236' }, { accountId: waiting, credit: '236' }] })
  await write('reconciliation.complete', { statementId: last.id })
  assert.deepEqual([await ledger('1390'), await ledger('2100')], [0, -33225])
  // A whole month with foreign items says nothing. 1,790.00 of sales less 93.60, 231.00, 1.50 and 0.15 of exchange.
  const whole = await profit()
  assert.deepEqual([whole.total, whole.ties, whole.notCovered], [146375, true, undefined])
  assert.equal((await read('investigation.inspect', { period: '2026-11', asOf: november.to })).notCovered, undefined)
  assert.equal((await read('close.inspect', { period: '2026-11' })).notCovered, undefined)

  // A payment recorded at the bill's own figure leaves the statement line without a match. Pantry asks, and proposes no cost.
  const december = { from: '2026-12-01', to: '2026-12-10' }
  const third = await bill('CT-3', '2026-12-02', '50', '0.80')
  const guessed = await write('bill.payment.record', paid(third, '2026-12-05', '40', '50'))
  await load(card, '5678', '2026-12-01', '2026-12-10', '-332.25', '-373.45', [['2026-12-05', 'CLOUD TOOLS', '-41.20']])
  c = await costs(december)
  assert.deepEqual([c.proposed, c.all.map(l => l.waitsForOwner)], [[], [true]])
  assert.match(c.all[0].asks ?? c.all[0].why ?? JSON.stringify(c.all[0]), /USD/)
  assert.match(c.all[0].next, /pantry\.payable\.reverse/)
  await write('payable.reverse', { kind: 'payment', id: guessed.id, date: '2026-12-05', reason: 'The card took another figure' })
  await write('bill.payment.record', paid(third, '2026-12-05', '41.20', '50'))
  c = await costs(december)
  const posting = c.notCosts.find(l => l.kind === 'recorded')
  await match(posting.bankLineId, posting.evidence.journalLineId)
  assert.deepEqual((await costs(december)).all, [])
  const decemberCard = await h.db.prepare("SELECT id FROM pt_statements WHERE bank_account_id=? AND start_date='2026-12-01'").bind(card.id).first('id')
  await write('reconciliation.complete', { statementId: decemberCard })

  // A card payout cannot settle a dollar invoice: the line waits, and the money is booked once from its receipt.
  const second$ = await sale('2026-12-03', '100', { currency: 'USD', rate: rate('0.79') })
  const before = await ledger('1000')
  const payout = await write('payout.record', { bankAccountId: bank.id, payout: { id: 'po_1', provider: 'stripe', arrivalDate: '2026-12-08', currency: 'GBP', amount: '77.00' },
    lines: [{ id: 'txn_1', type: 'sale', date: '2026-12-04', gross: '79.00', fee: '2.00', references: [second$.number] }] })
  assert.match(JSON.stringify(payout), /was sold in USD/)
  assert.match((await refused('payout.resolve', { lineId: 'txn_1', invoiceId: second$.id, reason: 'The card payment' })).next, /pantry\.receipt\.record.*foreignAmount.*receiptId/)
  const receipt = await write('receipt.record', { invoiceId: second$.id, bankAccountId: bank.id, date: '2026-12-04', amount: '79', foreignAmount: '100', reference: 'txn_1' })
  assert.deepEqual([receipt.settled, receipt.exchangeGain], [7900, 0])
  await write('payout.resolve', { lineId: 'txn_1', receiptId: receipt.id, reason: 'The same card payment' })
  // Only the first dollar sale, 790.00, is still owed.
  assert.deepEqual([(await ledger('1000')) - before, await ledger('1200')], [7700, 79000])
  // A payout in another currency is refused by name.
  assert.equal((await refused('payout.record', { bankAccountId: bank.id, payout: { id: 'po_2', provider: 'stripe', arrivalDate: '2026-12-09', currency: 'USD', amount: '10.00' },
    lines: [{ id: 'txn_2', type: 'sale', date: '2026-12-08', gross: '10.00', fee: '0' }] })).code, 'other_currency')

  // Pantry emails a dollar invoice in dollars, from the page too, and never chases it: a reminder would name pounds.
  const unsent = await sale('2026-12-06', '10', { currency: 'USD', rate: rate('0.79') })
  await h.command('invoice.send', { id: unsent.id })
  assert.deepEqual(h.mail.map(m => /\$\S+ due/.exec(m.subject)?.[0]), ['$10.00 due'])
  await h.command('sending.save', { revision: (await h.view('invoicing')).sending.revision, remindersOn: true, reminderDays: '1', timeZone: 'UTC' })
  await h.cron(Date.parse('2027-01-20T12:00:00Z'))
  assert.equal((await h.db.prepare("SELECT count(*) AS n FROM pt_deliveries WHERE kind = 'reminder'").first()).n, 0)
  // A receipt says what the customer paid, 4.00 dollars, never the pounds it is worth in the books.
  const part = await write('receipt.record', { invoiceId: unsent.id, bankAccountId: bank.id, date: '2026-12-09', amount: '3.00', foreignAmount: '4', fee: { amount: '0.16', accountId: acct['6400'] }, reference: 'Bank transfer' })
  await h.command('payment.receipt', { paymentId: part.id, invoiceId: unsent.id })
  assert.match(h.mail.at(-1).text, /Amount: \$4\.00\n[^]*Remaining balance: \$6\.00\n/)

  // Two currencies close to parity: an upside-down rate is within one and a half times the true one.
  await bill('CT-E1', '2026-12-07', '100', '0.86', 'EUR')
  const turned = await refused('bill.record', { supplier: 'Cloud Tools Inc', reference: 'CT-E2', billDate: '2026-12-08', currency: 'EUR', rate: rate('1.163'), lines: [{ description: 'Software', amount: '100', accountId: acct['6200'] }] })
  assert.equal(turned.code, 'rate_unlikely')
  assert.match(turned.next, /pantry\.currency\.rate\.record|rate list/)
}
