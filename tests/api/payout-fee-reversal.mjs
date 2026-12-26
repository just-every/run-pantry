import assert from 'node:assert/strict'
import { decide, result } from './close-routine.mjs'
import { payoutApprovals } from './payout-activity.mjs'
import { balances, close } from './payout-months.mjs'
import { studio } from './vat-quarter.mjs'

const july = '2026-07-31', reversed = '2026-08-06'
const net = { 1000: 900, 4000: -1000, 6400: 100 }

export async function feeReversal(t, locked = false) {
  const shop = await studio(t, { legalName: 'Synthetic Studio', currency: 'EUR', taxMethod: 'accrual' })
  const { h, ask, read, write, adopt, acct, bank, contact, sell } = shop
  const invoice = await sell(await contact('customer', 'Visitor'), july, ['Admission', '10', 'exempt'])
  const fees = { supplier: await contact('vendor', 'Processor'), accountId: acct['6400'] }
  const payout = { id: 'po_july', provider: 'square', currency: 'EUR', amount: '9', arrivalDate: july }
  const lines = [{ id: 'admission', type: 'sale', date: july, gross: '10', fee: '1', references: [invoice.number] }]
  const statement = await write('statement.import', { bankAccountId: bank.id, fileName: 'july.csv', confirmLast4: '1234',
    start: '2026-07-01', end: july, opening: '0', closing: '9', content: 'Date,Description,Amount\n2026-07-31,Square,9.00\n' })
  const { approve, journal, events } = await payoutApprovals(h, adopt)
  const record = (key, options = { fees }) => ask('payout.record', { bankAccountId: bank.id, payout, lines, ...options, idempotency_key: key })
  const first = await approve(() => record('first'))
  assert.ok(first.bankMatch)
  const fee = first.lines.find(l => l.type === 'fees'), { billId, paymentId } = fee.record
  const bills = async () => (await h.db.prepare(`SELECT b.id, b.reference, b.bill_date, b.status, b.total_cents, b.journal_id, d.id AS document
    FROM pt_bills b LEFT JOIN pt_documents d ON d.linked_kind = 'bill' AND d.linked_id = b.id`).all()).results
  const issued = await bills(), history = await events()
  assert.equal(issued.length, 1)
  assert.ok(issued[0].document)
  const [bill] = issued
  assert.deepEqual([bill.id, bill.reference, bill.bill_date, bill.status, bill.total_cents], [billId, fee.record.bill, july, 'posted', 100])
  const payments = async () => (await h.db.prepare(`SELECT p.id, p.payment_date, p.reversal_id, a.amount_cents
    FROM pt_allocations a JOIN pt_payments p ON a.source_kind = 'payment' AND p.id = a.source_id
    WHERE a.target_kind = 'bill' AND a.target_id = ? ORDER BY p.payment_date`).bind(billId).all()).results
  assert.deepEqual(await balances(h, july), net)
  if (locked) {
    await adopt()
    await close(shop, statement.id)
    await payoutApprovals(h, adopt)
  }

  const undo = await approve(() => ask('payable.reverse', { kind: 'payment', id: paymentId, date: reversed,
    reason: 'Check processor deduction', idempotency_key: 'undo' }))
  const entries = await journal()
  assert.equal(entries.find(e => e.id === fee.record.journalId).reversed_by_id, undo.id)
  assert.equal(entries.find(e => e.id === undo.id).reverses_id, fee.record.journalId)
  await h.restart()
  assert.deepEqual(result(await record('first')), first)
  const review = await decide(h, await record('resume'), 'approve')
  assert.equal(review.state, 'executed')
  assert.equal(review.classes.find(c => c.class === 'commitment').facts.measure, 0)
  assert.match(review.summary.items.join(' '), /reversed on 2026-08-06.*payout\.resolve/)
  assert.doesNotMatch(review.summary.items.join(' '), /Fees billed by|Already recorded/)
  const waiting = result(await record('resume'))
  const aging = asOf => read('payables.aging', { asOf })
  const waits = async period => (await read('close.inspect', { period })).checks.find(c => c.key === 'payouts').waiting ?? []
  const due = await aging(reversed)
  assert.deepEqual(await bills(), issued)
  assert.deepEqual(await balances(h, reversed), { ...net, 2000: -100, 'Square payouts': 100 })
  assert.deepEqual([due.overdue, due.openTotal, due.controlBalance, due.agrees], [100, 100, 100, true])
  assert.deepEqual(due.bills.map(b => b.billId), [billId])
  assert.deepEqual(await waits('2026-07'), [])
  assert.deepEqual(await waits('2026-08'), [{ id: fee.id, date: july, amount: -100 }])
  assert.deepEqual([waiting.state, waiting.existing, waiting.waiting, waiting.waitingAmount], ['booked-with-lines-waiting', true, 1, -100])
  const pending = waiting.lines.find(l => l.id === fee.id)
  assert.deepEqual([pending.status, pending.record, waiting.journalId, waiting.bankMatch], ['waiting', undefined, first.journalId, first.bankMatch])
  assert.deepEqual(pending.reversed, { ...fee.record, reversalId: undo.id, reversedOn: reversed })
  assert.match(pending.reason, /billId.*pantry\.payout\.resolve/)
  assert.deepEqual(await approve(() => record('bare', {})), waiting)
  assert.deepEqual(await approve(() => record('retry')), waiting)
  const original = { id: paymentId, payment_date: july, reversal_id: undo.id, amount_cents: 100 }
  assert.deepEqual(await payments(), [original])
  assert.deepEqual(await events(), history)
  assert.deepEqual(await journal(), entries)

  const resolution = { lineId: fee.id, billId, reason: 'Confirmed deduction' }
  assert.equal((await shop.refused('payout.resolve', { ...resolution, date: '2026-08-05' })).code, 'invalid_record')
  const resolve = () => ask('payout.resolve', { ...resolution, idempotency_key: 'resolve' })
  const done = await approve(resolve)
  const settled = done.lines.find(l => l.id === fee.id)
  assert.deepEqual([done.state, done.waiting, done.journalId, done.bankMatch], ['booked', 0, first.journalId, first.bankMatch])
  assert.equal(settled.record.billId, billId)
  assert.notEqual(settled.record.paymentId, paymentId)
  assert.equal(settled.bookedOn, reversed)
  await h.restart()
  assert.deepEqual(result(await record('first')), first)
  assert.deepEqual(result(await record('resume')), waiting)
  assert.deepEqual(result(await resolve()), done)
  assert.deepEqual(await approve(() => record('again')), { ...done, existing: true })
  assert.deepEqual(await bills(), issued)
  assert.deepEqual(await waits('2026-08'), [])
  assert.deepEqual(await balances(h, july), net)
  assert.deepEqual(await balances(h, reversed), net)
  assert.equal((await aging(july)).openTotal, 0)
  assert.equal((await aging(reversed)).openTotal, 0)
  assert.deepEqual(await payments(), [original, { id: settled.record.paymentId, payment_date: reversed, reversal_id: null, amount_cents: 100 }])
  const final = await journal()
  assert.equal(final.length, entries.length + 1)
  const payment = final.find(e => e.id === settled.record.journalId)
  assert.deepEqual([payment.entry_date, payment.source_id], [reversed, settled.record.paymentId])
  assert.deepEqual(payment.lines.map(l => [l.account_code, l.debit_cents - l.credit_cents]), [['2000', 100], ['1050', -100]])
}

// Two months of identical fees and an unrelated bill with the same reference.
// Reversing one payment leaves the other month alone and the late sale can post.
export async function mixedFees(t) {
  const { h, ask, adopt, acct, bank, contact, buy } = await studio(t, { legalName: 'Synthetic Studio', currency: 'EUR', taxMethod: 'accrual' })
  const customerId = await contact('customer', 'Visitor')
  const fees = { supplier: await contact('vendor', 'Processor'), accountId: acct['6400'] }
  const other = await buy('Processor', 'po_both 2026-07', july, ['Terminal hire', '1'])
  const payout = { id: 'po_both', provider: 'square', currency: 'EUR', amount: '8', arrivalDate: '2026-08-03' }
  const lines = [{ id: 'late', type: 'sale', date: july, gross: '10', fee: '1', references: ['ticket-123'] },
    { id: 'monthly', type: 'fee', date: '2026-08-01', fee: '1' }]
  const { approve, events } = await payoutApprovals(h, adopt)
  const record = key => approve(() => ask('payout.record', { bankAccountId: bank.id, payout, lines, fees, idempotency_key: key }))
  const first = await record('first')
  const [sale, earlier, later] = first.lines
  assert.equal(sale.status, 'waiting')
  assert.equal(earlier.record.bill, 'po_both 2026-07 v2')
  assert.equal(later.record.bill, 'po_both 2026-08')
  assert.equal(new Set([other.id, earlier.record.billId, later.record.billId]).size, 3)
  await approve(() => ask('payable.reverse', { kind: 'payment', id: earlier.record.paymentId, date: reversed,
    reason: 'Review the July fee', idempotency_key: 'undo' }))
  await approve(() => ask('invoice.issue', { customerId, issueDate: july, memo: 'ticket-123', idempotency_key: 'invoice',
    lines: [{ description: 'Admission', rate: '10', taxCode: 'exempt', accountId: acct['4000'] }] }))
  await h.restart()
  const next = await record('resume')
  assert.deepEqual(next.lines.map(l => l.status), ['matched', 'waiting', 'matched'])
  assert.equal(next.lines[1].reversed.billId, earlier.record.billId)
  assert.deepEqual(next.lines[2], later)
  const detail = JSON.parse((await events()).at(-1).detail)
  assert.deepEqual([detail.waiting, detail.waitingAmount], [1, -100])
  assert.deepEqual(await balances(h, reversed), { 1000: 800, 2000: -200, 4000: -1000, 6300: 100, 6400: 200, 'Square payouts': 100 })
}
