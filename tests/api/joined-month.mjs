// One invented November of a British design studio: customers billed by Nectar pay
// by transfer and by card, Stripe pays out net of fees and a refund, a dollar bill
// is paid by card and hosting and adverts come out of the bank. Every figure is
// worked out by hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { balances } from './payout-months.mjs'
import { studio } from './vat-quarter.mjs'

const month = { from: '2026-11-01', to: '2026-11-30' }
const at = date => Date.parse(date + 'T10:00:00Z') / 1000
const csv = lines => 'Date,Description,Amount\n' + lines.map(l => l.join(',')).join('\n') + '\n'
const heron = { customer: { id: 'c1', name: 'Heron House' } }
const entry = (id, kind, date, more) => ({ id, kind, date, currency: 'GBP', ...heron, ...more })
const bill = (id, number, date, net) => entry(id, 'invoice', date, { number, due: date, total: net * 1.2, lines: [{ description: 'Design', net, tax: { amount: net / 5, country: 'GB', name: 'VAT', treatment: 'standard', rate: '20' } }] })
const paid = (id, date, amount, reference, invoice) => entry(id, 'payment', date, { amount, reference, applied: [{ invoice, amount }] })
const moved = (id, type, date, amount, fee, intent) => ({ id: 'txn_' + id, object: 'balance_transaction', type: type === 'charge' ? 'charge' : 'refund', reporting_category: type, created: at(date), currency: 'gbp', amount, fee, net: amount - fee, description: null,
  fee_details: fee ? [{ type: 'stripe_fee', amount: fee, currency: 'gbp' }] : [],
  source: type === 'charge' ? { id: 'ch_' + id, object: 'charge', currency: 'gbp', payment_intent: intent, metadata: {} } : { id: 're_' + id, object: 'refund', charge: 'ch_' + id, payment_intent: intent } })

/** Somebody typed the receipt in and matched it to a line that does not name it, and the billing tool sends the same
 *  money afterwards. Pantry asks and books nothing, in pounds and in dollars. A second payment the bank shows is booked. */
export async function typedThenSent(t) {
  const s = await studio(t, { legalName: 'Curlew Design Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const { h, read, write, acct, bank } = s
  await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })
  const exchange = (await write('account.record', { code: '4950', name: 'Exchange differences', type: 'income' })).id
  const credential = await h.command('integration.create', { name: 'Billing', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const send = async (...entries) => (await h.send('/api/pantry/integration/v1/sales-ledger', { shape: 'sales-ledger/1', source: 'nectar', startedBy: 'agent', accounts: { income: acct['4000'], exchange }, entries }, { headers: { authorization: `Bearer ${credential.token}` } })).value.results
  const codes = async (...entries) => (await send(...entries)).map(r => r.code ?? r.status)
  const dollars = { currency: 'USD', customer: { id: 'c9', name: 'Harbor Books' } }
  const abroad = { ...entry('u1', 'invoice', '2026-11-02', { ...dollars, number: 'U-1', due: '2026-11-30', total: 100000, lines: [{ description: 'Design', net: 100000, tax: null }] }), books: { rate: '0.79', source: 'Synthetic published table' } }
  assert.deepEqual(await codes(bill('n1', 'N-1', '2026-11-02', 20000), abroad), ['recorded', 'recorded'])
  const native = async number => (await h.db.prepare('SELECT id FROM pt_invoices WHERE number = ?').bind(number).first('id'))
  const typed = await write('receipt.record', { invoiceId: await native('N-1'), bankAccountId: bank.id, date: '2026-11-05', amount: '120', reference: 'transfer' })
  const part = await write('receipt.record', { invoiceId: await native('U-1'), bankAccountId: bank.id, date: '2026-11-06', amount: '395', foreignAmount: '500', reference: 'wire' })
  const rows = [['2026-11-05', 'FP 88213 R KEMP', '120.00'], ['2026-11-06', 'INCOMING WIRE 5512', '395.00']]
  const { id: statementId } = await write('statement.import', { bankAccountId: bank.id, fileName: 'early.csv', confirmLast4: '1234', start: month.from, end: '2026-11-07', opening: '0', closing: '515.00', content: csv(rows) })
  const byHand = async amount => {
    const seen = await read('statement.inspect', { id: statementId })
    const line = seen.lines.find(l => !l.match_id && l.amount_cents === amount)
    return write('match.record', { bankLineIds: [line.id], journalLineIds: [seen.postings.find(p => p.amount === amount && !p.match_id).id] })
  }
  const matches = [await byHand(12000), await byHand(39500)]

  const received = async () => h.db.prepare("SELECT count(*) n, sum(amount_cents) total FROM pt_payments WHERE direction='received' AND reversal_id IS NULL").first()
  const held = await received()
  const sent = paid('p1', '2026-11-05', 12000, 'HERON HOUSE N-1', 'n1')
  const wired = { ...entry('p2', 'payment', '2026-11-06', { ...dollars, amount: 50000, reference: 'HARBOR U-1', applied: [{ invoice: 'u1', amount: 50000 }] }), books: { amount: 39500 } }
  const [pounds, usd] = await send(sent, wired)
  assert.deepEqual([pounds.code, usd.code, await received()], ['maybe_recorded', 'maybe_recorded', held])
  assert.ok(pounds.next.includes(typed.id) && usd.next.includes(part.id), pounds.next + ' ' + usd.next)

  // The way out when it is the same money: take the typed receipt back and send again.
  await write('match.undo', { id: matches[0].id, reason: 'The billing tool holds this payment' })
  await write('receipt.reverse', { paymentId: typed.id, date: '2026-11-05', reason: 'The billing tool holds this payment' })
  assert.deepEqual(await codes(sent), ['recorded'])
  await byHand(12000)

  // The way out when it is a second payment: the bank shows it, and it is booked beside the typed one.
  await write('statement.import', { bankAccountId: bank.id, fileName: 'late.csv', confirmLast4: '1234', start: '2026-11-08', end: month.to, opening: '515.00', closing: '910.00', content: csv([['2026-11-08', 'INCOMING WIRE 5590', '395.00']]) })
  assert.deepEqual(await codes(wired), ['recorded'])
  const books = await balances(h, month.to)
  // 1,200.00 and 240.00 of pounds billed and 790.00 of dollars. One pound invoice and both halves of the dollar one are paid.
  assert.deepEqual([books['1000'], books['1200']], [91000, 12000])
}

export async function joinedMonth(t) {
  const s = await studio(t, { legalName: 'Curlew Design Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const { h, read, write, refused, acct, bank, contact } = s
  await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })
  const card = await write('bank_account.record', { name: 'Pound card', institution: 'Synthetic Card', accountId: acct['2100'], numberLast4: '5678', openingDate: '2026-10-31', openingBalance: '0' })
  const exchange = (await write('account.record', { code: '4950', name: 'Exchange differences', type: 'income' })).id
  await contact('vendor', 'Stripe'); await contact('vendor', 'Cloud Tools')
  const credential = await h.command('integration.create', { name: 'Billing', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const ledger = async (path, body) => (await h.send('/api/pantry/integration/v1/sales-ledger' + path, { shape: 'sales-ledger/1', source: 'nectar', ...body }, { headers: { authorization: `Bearer ${credential.token}` } })).value
  const send = async (...entries) => (await ledger('', { startedBy: 'agent', accounts: { income: acct['4000'] }, entries })).results.map(r => r.code ?? r.status)

  // Nectar read the bank file first and sent what it knows: three invoices paid by transfer, two by card, one card refund and one by transfer.
  const sent = [bill('n1', 'N-1', '2026-11-02', 10000), bill('n2', 'N-2', '2026-11-02', 30000), bill('n3', 'N-3', '2026-11-03', 50000), bill('n4', 'N-4', '2026-11-03', 20000), bill('n5', 'N-5', '2026-11-04', 8000),
    paid('p1', '2026-11-05', 12000, 'HERON HOUSE N-1', 'n1'), paid('p4', '2026-11-06', 24000, 'pi_JoinedCard04', 'n4'), paid('p5', '2026-11-10', 9600, 'pi_JoinedCard05', 'n5'),
    paid('p2', '2026-11-12', 36000, 'HERON HOUSE N-2', 'n2'), paid('p3', '2026-11-13', 60000, 'HERON HOUSE N-3', 'n3'),
    entry('k5', 'credit', '2026-11-11', { number: 'N-C5', invoice: 'n5', total: 2400, reason: 'One page dropped', lines: [{ description: 'Design', net: 2000, tax: { amount: 400, country: 'GB', name: 'VAT', treatment: 'standard', rate: '20' } }] }),
    entry('r5', 'refund', '2026-11-11', { of: 'k5', amount: 2400, reason: 'One page dropped' }),
    entry('r3', 'refund', '2026-11-20', { of: 'p3', invoice: 'n3', amount: 6000, reason: 'Returned in part' }),
    entry('k3', 'credit', '2026-11-20', { number: 'N-C3', invoice: 'n3', total: 6000, reason: 'Returned in part', lines: [{ description: 'Design', net: 5000, tax: { amount: 1000, country: 'GB', name: 'VAT', treatment: 'standard', rate: '20' } }] })]
  assert.deepEqual(await send(...sent), sent.map(() => 'recorded'))

  // 240.00 less 4.80 and 96.00 less 1.92, less the 24.00 refunded, is 305.28.
  const payout = { bankAccountId: bank.id, fees: { supplier: 'stripe', accountId: acct['6400'] }, stripe: { payout: { id: 'po_joined', object: 'payout', amount: 30528, currency: 'gbp', arrival_date: at('2026-11-16'), status: 'paid', livemode: true },
    transactions: [moved('c4', 'charge', '2026-11-06', 24000, 480, 'pi_JoinedCard04'), moved('c5', 'charge', '2026-11-10', 9600, 192, 'pi_JoinedCard05'), moved('c5r', 'refund', '2026-11-11', -2400, 0, 'pi_JoinedCard05')] } }
  assert.equal((await write('payout.record', payout)).state, 'booked')

  // Two dollar bills: one paid by card this month, one still open at month end. 93.60 and 156.00 at 0.78.
  const source = 'Synthetic published table, November 2026', rate = value => ({ value, source })
  const dollars = (reference, billDate, amount) => write('bill.record', { supplier: 'Cloud Tools', reference, billDate, currency: 'USD', rate: rate('0.78'), lines: [{ description: 'Software', amount, accountId: acct['6200'] }], source: { fileName: reference + '.txt', mediaType: 'text/plain', base64: btoa(reference + ' USD ' + amount) } })
  const first = await dollars('CT-1', '2026-11-03', '120'), open = await dollars('CT-2', '2026-11-25', '200')

  const rows = [['2026-11-05', 'HERON HOUSE N-1', '120.00'], ['2026-11-09', 'HOSTING COMPANY', '-36.00'], ['2026-11-12', 'HERON HOUSE N-2', '360.00'], ['2026-11-13', 'HERON HOUSE N-3', '600.00'],
    ['2026-11-16', 'STRIPE PAYOUT', '305.28'], ['2026-11-18', 'GOOGLE ADS', '-150.00'], ['2026-11-20', 'HERON HOUSE REFUND', '-60.00'], ['2026-11-24', 'CARD PAYMENT THANK YOU', '-96.25']]
  // 120 - 36 + 360 + 600 + 305.28 - 150 - 60 - 96.25 = 1043.03
  const statement = (account, last4, name, opening, closing, lines) => ({ bankAccountId: account.id, fileName: name, confirmLast4: last4, start: month.from, end: month.to, opening, closing, content: csv(lines) })
  const bankFile = statement(bank, '1234', 'bank.csv', '0', '1043.03', rows)
  const cardFile = statement(card, '5678', 'card.csv', '0', '0', [['2026-11-04', 'CLOUD TOOLS USD 120.00', '-96.25'], ['2026-11-24', 'PAYMENT RECEIVED THANK YOU', '96.25']])
  const imported = await write('statement.import', bankFile), cardImported = await write('statement.import', cardFile)
  assert.match(imported.next, /pantry\.match\.record/)
  assert.match(imported.moneyOutNotInBooks.next, /^First call pantry\.match\.record/)

  // Before anything is matched: the payout, the transfers and the refund Nectar sent are not proposed as costs.
  const costs = async () => { const c = await read('costs.inspect', month); return { ...c, all: [...c.proposed, ...c.questions, ...c.notCosts] } }
  const before = await costs(), kind = (c, says) => c.all.find(l => l.bankSays === says)?.kind ?? (c.proposed.some(l => l.bankSays === says) ? 'proposed' : 'question')
  assert.deepEqual(before.proposed.map(l => l.bankSays).filter(x => !['HOSTING COMPANY', 'GOOGLE ADS'].includes(x)), [])
  assert.equal(kind(before, 'HERON HOUSE REFUND'), 'recorded')
  assert.equal(before.all.find(l => l.bankSays.startsWith('CLOUD TOOLS')).evidence.billId, first.id)

  // One call each. The open dollar bill is not settled by it: nothing recorded says what the bank took.
  const one = await write('match.record', { statementId: imported.id }), two = await write('match.record', { statementId: cardImported.id })
  assert.deepEqual(one.matched.map(m => [m.date, m.amount]), [['2026-11-05', 12000], ['2026-11-12', 36000], ['2026-11-13', 60000], ['2026-11-16', 30528]])
  assert.equal(two.matched.length, 0)
  assert.equal(await h.db.prepare("SELECT count(*) n FROM pt_payments WHERE direction='paid' AND reversal_id IS NULL").first('n'), 1, 'only the payout’s fee is paid')
  const refundLine = one.waiting.find(w => w.amount === -6000)
  assert.equal(refundLine.candidates?.length, 1, 'the refund the books hold is offered: ' + JSON.stringify(refundLine))
  assert.match(refundLine.why, /already hold/)
  const foreignLine = two.waiting.find(w => w.amount === -9625)
  assert.match(foreignLine.why, /USD/)
  await write('match.record', { bankLineIds: [refundLine.bankLineId], journalLineIds: [refundLine.candidates[0].journalLineId] })

  // The dollar bill is recorded with what the card took, the fee apart. A card purchase is matched after a look,
  // so the next call offers that one payment and says why, and it is matched by its ID.
  const settled = await write('bill.payment.record', { billId: first.id, bankAccountId: card.id, date: '2026-11-04', reference: 'CARD 1104', amount: '96.25', foreignAmount: '120', exchangeAccountId: exchange, fee: { amount: '1.50', accountId: acct['6400'] } })
  assert.deepEqual([settled.settled, settled.bank, settled.fee, settled.exchangeGain], [9360, 9625, 150, -115])
  const offered = (await write('match.record', { statementId: cardImported.id })).waiting.find(w => w.amount === -9625)
  assert.deepEqual([offered.candidates.length, /by card/.test(offered.why)], [1, true])
  await write('match.record', { bankLineIds: [offered.bankLineId], journalLineIds: [offered.candidates[0].journalLineId] })

  // The card is paid off from the bank: one transfer, matched on both sides.
  await write('journal.record', { date: '2026-11-24', memo: 'Card paid from the current account', lines: [{ accountId: acct['2100'], debit: '96.25' }, { accountId: acct['1000'], credit: '96.25' }] })
  for (const id of [imported.id, cardImported.id]) {
    const seen = await read('statement.inspect', { id })
    for (const line of seen.lines.filter(l => !l.match_id && Math.abs(l.amount_cents) === 9625))
      await write('match.record', { bankLineIds: [line.id], journalLineIds: [seen.postings.find(p => p.amount === line.amount_cents && !p.match_id).id] })
  }

  // Hosting and adverts are the only costs left.
  const left = await costs()
  assert.deepEqual([left.all.length, left.all.map(l => l.amount).sort((a, b) => a - b)], [2, [3600, 15000]])
  await write('costs.record', { costs: left.all.map(l => ({ bankLineId: l.bankLineId, accountId: acct[l.amount === 15000 ? '6000' : '6200'] })) })
  assert.deepEqual((await costs()).all, [])

  // Month end. 200.00 USD was 156.00 and is 160.00.
  const revalued = await write('currency.revalue', { month: '2026-11', currency: 'USD', rate: rate('0.80'), exchangeAccountId: exchange })
  assert.deepEqual([revalued.revalued, revalued.exchangeGain], [1, -400])
  // Billed 1416.00 less 24.00 and 60.00 of credits: 1110.00 of sales and 222.00 of VAT. Nobody owes anything.
  const books = await balances(h, month.to)
  assert.deepEqual([books['1000'], books['1200'], books['4000'], books['2200']], [104303, undefined, -111000, -22200])
  const profit = () => read('report.inspect', { report: 'profit-and-loss', line: 'net-income', ...month, basis: 'accrual' })
  const whole = await profit()
  // 1110.00 less 93.60, 156.00, 36.00, 150.00, 6.72 of card fees, 1.50 bank fee, 1.15 and 4.00 of exchange.
  assert.deepEqual([whole.total, whole.ties, whole.notCovered], [66103, true, undefined])
  assert.equal((await read('close.inspect', { period: '2026-11' })).notCovered, undefined)

  // The same files again, an overlapping one, the same sends and payout, after the revaluation and again after the lock.
  const state = async () => [await balances(h, '2026-12-31'), await h.db.prepare('SELECT count(*) n FROM pt_journal_entries').first('n'), await h.db.prepare('SELECT count(*) n FROM pt_match_bank_lines WHERE active = 1').first('n'), await h.db.prepare('SELECT count(*) n FROM pt_bank_lines').first('n')]
  const settledState = await state()
  const again = async label => {
    for (const file of [bankFile, cardFile]) assert.equal((await write('statement.import', file)).duplicate, true, label)
    for (const id of [imported.id, cardImported.id]) assert.deepEqual((await write('match.record', { statementId: id })).matched, [], label)
    assert.deepEqual((await send(...sent)).filter(x => x !== 'already'), [], label)
    assert.equal((await write('payout.record', payout)).existing, true, label)
    assert.deepEqual(await state(), settledState, label)
    assert.equal((await profit()).notCovered, undefined, label)
  }
  await again('after the revaluation')
  const overlap = { ...bankFile, fileName: 'overlap.csv', start: '2026-11-13', opening: '444.00', content: csv(rows.slice(3)) }
  const second = await write('statement.import', overlap)
  assert.deepEqual([second.duplicate, second.added], [false, 0])
  assert.deepEqual([(await write('match.record', { statementId: second.id })).matched, await state()], [[], settledState])

  for (const id of [imported.id, cardImported.id]) await write('reconciliation.complete', { statementId: id })
  await write('close.prepare', { period: '2026-11' })
  for (const task of (await read('close.inspect', { period: '2026-11' })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked the balances' })
  await write('period.lock', { period: '2026-11' })
  const locked = await state()
  await again('after the lock')
  assert.equal((await refused('statement.import', { ...bankFile, fileName: 'late.csv', content: csv([...rows, ['2026-11-30', 'LATE CHARGE', '-1.00']]), closing: '1042.03' })).code, 'period_locked')
  assert.deepEqual(await state(), locked)
  assert.ok(open.id)
}
