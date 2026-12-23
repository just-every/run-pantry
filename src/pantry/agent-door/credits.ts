// Credit a customer or supplier already holds, set against what they owe or are
// owed. The same commands serve the page. No money moves and nothing posts.
import type { Command } from '../context'
import { cents, date, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { creditShare, type CreditShare } from '../currency/credit-application'
import { bookCurrency, currencyDocument, decimal, settlements } from '../currency/foreign'
import { applyCustomerCredit } from '../customer-credits'
import { invoice } from '../invoices'
import { bill, payableCommands } from '../payables'
import { refunded } from '../refunds/store'
import { vendorCredit, vendorCreditCommands } from '../vendor-credits'
import { sum } from './owner-words'
import { amount, day, id, schema, writeTool, type Dispatch } from './tools'

const applied = "coalesce((SELECT sum(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'credit' AND a.source_id = v.id AND a.voided_by IS NULL), 0)"
/** Credits that came in with the move and still have something left. */
export const movedCredits = (db: D1Database) => all(db, `SELECT * FROM (
  SELECT v.id AS creditId, 'customer' AS kind, c.name AS party, v.number, v.issue_date AS date, v.total_cents - ${applied} AS remaining
    FROM pt_invoices v JOIN pt_contacts c ON c.id = v.customer_id WHERE v.kind = 'credit' AND v.opening = 1 AND v.status = 'issued'
  UNION ALL SELECT v.id, 'supplier', c.name, v.reference, v.credit_date, v.amount_cents - ${applied}
    FROM pt_vendor_credits v JOIN pt_contacts c ON c.id = v.vendor_id JOIN pt_journal_entries e ON e.id = v.journal_id WHERE e.source_kind = 'opening' AND e.reversed_by_id IS NULL)
  WHERE remaining > 0 ORDER BY kind, party, date, creditId`)

/** What to apply in the book currency. A credit and an invoice in the same other currency are applied by that currency's amount. */
async function shareOf(db: D1Database, b: Data): Promise<CreditShare | null> {
  const foreign = b.foreignAmount === undefined ? null : cents(b.foreignAmount, 'Foreign amount')
  const share = b.kind === 'customer' ? await creditShare(db, await invoice(db, b.creditId), await invoice(db, b.targetId), foreign) : null
  requireThat(share || foreign === null, 'foreignAmount is only for a customer credit; give amount instead')
  requireThat(!share || b.amount === undefined, 'Give foreignAmount without amount: the books already hold what the credit is worth')
  return share
}
const bookAmount = (b: Data, share: CreditShare | null) => share ? decimal(share.amount) : b.amount

/** A payment that came in or went out without its invoice or bill, and what of it is still free. Null when the ID is no such payment. */
async function heldPayment(db: D1Database, b: Data) {
  const payment = await one(db, 'SELECT * FROM pt_payments WHERE id = ? AND direction = ? AND reversal_id IS NULL', b.creditId, b.kind === 'customer' ? 'received' : 'paid')
  if (!payment) return null
  requireThat(b.foreignAmount === undefined, 'A payment is applied by amount, in the book currency')
  const used = await one<{ n: number }>(db, "SELECT coalesce(sum(amount_cents), 0) AS n FROM pt_allocations WHERE source_kind = 'payment' AND source_id = ? AND voided_by IS NULL", payment.id)
  return { ...payment, left: payment.amount_cents - used!.n - await refunded(db, 'payment', payment.id) } as Data
}

const apply: Command = { need: 'record', async run(c, b) {
  const payment = await heldPayment(c.db, b)
  if (payment) {
    await payableCommands['payment.allocate'].run(c, { paymentId: payment.id, date: b.date, allocations: [{ targetId: b.targetId, amount: b.amount }] })
    const { left } = (await heldPayment(c.db, b))!
    return { id: payment.id, appliedTo: b.targetId, applied: payment.left - left, remaining: left }
  }
  const share = await shareOf(c.db, b), amount = bookAmount(b, share)
  const body = { creditId: b.creditId, date: b.date, allocations: [{ targetId: b.targetId, amount }] }
  const row: Data = b.kind === 'customer' ? await applyCustomerCredit(c, body, share) : await vendorCreditCommands['vendor-credit.allocate'].run(c, body)
  return { id: b.creditId, appliedTo: b.targetId, applied: cents(amount, 'Amount'), remaining: row.remaining ?? row.unallocated_cents }
} }

export const creditTools = (dispatch: Dispatch) => [
  writeTool(dispatch, {
    name: 'credit.apply', scope: 'credits:apply', clause: 'PAN-06', title: 'Apply a held credit to an invoice or bill',
    description: 'Set credit a customer or supplier already holds, or a payment recorded without its invoice or bill, against one of their open invoices or bills. creditId is the credit’s or the payment’s ID. Moved credits are listed in pantry.move_in.inspect and can be applied after sign-off. A payment not applied is an item of the unapplied stop in pantry.close.inspect. targetId is an invoice for a customer and a bill for a supplier. When a customer credit and the invoice are in the same other currency, give foreignAmount instead of amount. Moves no money. An applied credit cannot be taken back.',
    input: schema({ kind: { enum: ['customer', 'supplier'] }, creditId: id, targetId: id, date: day, amount: { ...amount, description: 'Book currency' },
      foreignAmount: { ...amount, description: 'For a customer credit and an invoice in the same other currency: how much of that currency to apply' } }, ['kind', 'creditId', 'targetId', 'date']),
    financial: true, command: apply, receipt: row => row,
    async repeats(db, b: Data) {
      const day = date(b.date, 'Application date'), foreign = b.foreignAmount === undefined ? null : cents(b.foreignAmount, 'Foreign amount')
      const source = await heldPayment(db, b) ? 'payment' : 'credit'
      const held = foreign === null ? await one(db, `SELECT 1 FROM pt_allocations WHERE source_kind = ? AND source_id = ? AND target_id = ? AND amount_cents = ? AND allocation_date = ? AND voided_by IS NULL`,
        source, b.creditId, b.targetId, cents(b.amount, 'Amount'), day)
        : (await settlements(db, b.targetId)).some(e => e.source_id === b.creditId && e.day === day && e.foreign_cents === foreign)
      requireThat(!held, 'The target already records this credit: same date and amount', 409)
    },
    async inspect(db, b) {
      const customer = b.kind === 'customer', payment = await heldPayment(db, b), book = await bookCurrency(db)
      const words = (target: Data) => (customer ? 'invoice ' : 'bill ') + (target.number ?? target.reference), party = (target: Data) => target.customer_name ?? target.vendor_name
      const after = (target: Data) => [`Open on ${words(target)} before it: ${sum(target.open_cents, book)}`, 'It cannot be taken back', 'This moves no money']
      if (payment) {
        const target = customer ? await invoice(db, b.targetId) : await bill(db, b.targetId)
        // An item in another currency settles with its foreign amount, which only the payment's own tools take.
        requireThat(!await currencyDocument(db, customer ? 'invoice' : 'bill', target.id), 'This item is in another currency. Reverse the payment and record it again against the item', 409)
        return { count: 1, value: cents(b.amount, 'Amount'), source: [payment.id, payment.left, target.revision, target.open_cents],
          description: `Set the payment of ${payment.payment_date} against ${words(target)} on ${b.date}`, party: party(target), sumLabel: 'Applied',
          facts: ['Reference: ' + payment.reference, 'Left of the payment before it: ' + sum(payment.left, book), ...after(target)] }
      }
      const credit = customer ? await invoice(db, b.creditId) : await vendorCredit(db, b.creditId)
      requireThat(!customer || credit.kind === 'credit', 'Customer credit not found', 404)
      const target = customer ? await invoice(db, b.targetId) : await bill(db, b.targetId)
      const applies = cents(bookAmount(b, await shareOf(db, b)), 'Amount')
      return { count: 1, value: applies, source: [credit.revision, credit.unallocated_cents, target.revision, target.open_cents, applies],
        description: `Set credit ${credit.number ?? credit.reference} against ${words(target)} on ${b.date}`, party: party(target), sumLabel: 'Applied',
        facts: [b.foreignAmount && 'In the invoice’s currency: ' + sum(cents(b.foreignAmount, 'Foreign amount'), (await currencyDocument(db, 'invoice', target.id))!.currency), ...after(target)] }
    },
  }),
]
