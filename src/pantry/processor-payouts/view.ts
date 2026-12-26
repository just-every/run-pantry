// What the books hold about one payout: each line with the record it settled,
// or what it waits for, and the current state of the bank transfer.
import { requireThat, type Data } from '../core'
import { all, one } from '../db'

const settledBy = `SELECT i.id, i.type, i.event_date, i.amount_cents, i.fee_cents, i.net_cents, i.status, i.reason, i.entry_id, e.entry_date, e.reversed_by_id, undo.entry_date AS reversed_on, i.fee_entry_id,
  p.id AS payment_id, p.direction, r.id AS refund_id, c.id AS credit_id, c.number AS credit_number, COALESCE(inv.id, d.id) AS invoice_id, COALESCE(inv.number, d.number) AS invoice_number, b.id AS bill_id, b.reference AS bill_reference
  FROM pt_stripe_clearing_items i LEFT JOIN pt_journal_entries e ON e.id = i.entry_id
  LEFT JOIN pt_journal_entries undo ON undo.id = e.reversed_by_id
  LEFT JOIN pt_payments p ON p.journal_id = i.entry_id LEFT JOIN pt_allocations a ON a.source_kind = 'payment' AND a.source_id = p.id AND a.voided_by IS NULL
  LEFT JOIN pt_customer_refunds r ON r.journal_id = i.entry_id LEFT JOIN pt_invoices c ON r.source_kind = 'credit' AND c.id = r.source_id
  LEFT JOIN pt_invoices inv ON inv.id = COALESCE(r.invoice_id, CASE a.target_kind WHEN 'invoice' THEN a.target_id END)
  LEFT JOIN pt_invoices d ON i.type IN ('dispute', 'dispute_won') AND d.id = e.source_id LEFT JOIN pt_bills b ON a.target_kind = 'bill' AND b.id = a.target_id`

/** Open records of the same amount. They are a place to look, never a match. */
async function candidates(db: D1Database, line: Data) {
  const amount = Math.abs(line.amount_cents)
  if (line.type !== 'sale' && line.type !== 'refund') return []
  return all(db, `SELECT id, number, kind FROM pt_invoices i WHERE status = 'issued' AND kind = ? AND total_cents = ? AND issue_date BETWEEN date(?, '-45 days') AND date(?, '+7 days')
    AND total_cents > COALESCE((SELECT SUM(amount_cents) FROM pt_allocations WHERE voided_by IS NULL AND ${line.type === 'sale' ? "target_kind = 'invoice' AND target_id" : "source_kind = 'credit' AND source_id"} = i.id), 0) ORDER BY issue_date DESC LIMIT 3`,
  line.type === 'sale' ? 'invoice' : 'credit', amount, line.event_date, line.event_date)
}

export const waits = (l: Data) => l.status === 'held' || !!l.reversed_by_id
/** Lines whose look-alikes are looked up in one answer. */
const LOOKED_UP = 10

/** Keep the previous payment separate from a live match. A fresh record call
 *  cannot decide what should replace a reversed fee settlement. */
function waitingFor(l: Data) {
  if (!l.reversed_by_id) return { reason: l.reason }
  if (l.type !== 'fees') return { reason: 'Its entry was reversed. Record this payout again or settle the line with pantry.payout.resolve.' }
  return {
    reason: l.bill_id
      ? 'The fee payment was reversed. Check the original bill. If it is still open, give its billId to pantry.payout.resolve.'
      : 'The fee entry was reversed. Settle the line with pantry.payout.resolve.',
    reversed: { journalId: l.entry_id, reversalId: l.reversed_by_id, reversedOn: l.reversed_on,
      ...(l.payment_id ? { paymentId: l.payment_id } : {}), ...(l.bill_id ? { billId: l.bill_id, bill: l.bill_reference } : {}) },
  }
}

async function shown(db: D1Database, l: Data, lookUp: boolean) {
  const waiting = waits(l)
  const dispute = l.type === 'dispute' && !waiting ? { dispute: l.status === 'adopted' ? 'closed' : 'open' } : {}
  const possible = lookUp ? await candidates(db, l) : []
  return { id: l.id, type: l.type, date: l.event_date, gross: l.amount_cents, fee: l.fee_cents, net: l.net_cents, status: waiting ? 'waiting' : 'matched', ...dispute,
    ...(waiting ? { ...waitingFor(l), ...(possible.length ? { sameAmount: possible } : {}) } : {
      ...(l.entry_date !== l.event_date ? { bookedOn: l.entry_date } : {}),
      record: { ...(l.invoice_id ? { invoiceId: l.invoice_id, invoice: l.invoice_number } : {}), ...(l.credit_id ? { creditId: l.credit_id, credit: l.credit_number } : {}), ...(l.bill_id ? { billId: l.bill_id, bill: l.bill_reference } : {}),
        ...(l.payment_id ? { paymentId: l.payment_id } : {}), ...(l.refund_id ? { refundId: l.refund_id } : {}), journalId: l.entry_id } }) }
}

/** The payout keeps its original transfer until a replacement posts. A reversal
 *  belongs to the transfer, independently of the lines it carried. */
export async function payoutTransfer(db: D1Database, payoutId: string) {
  const row = await one<{
    arrival_date: string; amount_cents: number; currency: string; fee_cents: number
    entry_id: string | null; match_id: string | null; reversed_by_id: string | null; reversed_on: string | null
  }>(db, `SELECT p.arrival_date, p.amount_cents, p.currency, p.fee_cents, p.entry_id, e.reversed_by_id, undo.entry_date AS reversed_on,
    (SELECT m.match_id FROM pt_match_postings m JOIN pt_journal_lines l ON l.id = m.journal_line_id WHERE l.entry_id = p.entry_id AND m.active = 1 LIMIT 1) AS match_id
    FROM pt_stripe_payouts p LEFT JOIN pt_journal_entries e ON e.id = p.entry_id
    LEFT JOIN pt_journal_entries undo ON undo.id = e.reversed_by_id WHERE p.id = ?`, payoutId)
  if (!row) return null
  const reversed = row.reversed_by_id ? { journalId: row.entry_id, reversalId: row.reversed_by_id, reversedOn: row.reversed_on } : null
  return { ...row, reversed }
}

export async function payoutView(db: D1Database, payoutId: string) {
  const [payout, rows] = await Promise.all([
    payoutTransfer(db, payoutId),
    all(db, `${settledBy} WHERE i.payout_id = ? GROUP BY i.id ORDER BY i.type = 'fees', i.event_date, i.id`, payoutId)])
  requireThat(rows.length || payout, 'Payout not found', 404)
  const first = new Set(rows.filter(waits).slice(0, LOOKED_UP)), lines = await Promise.all(rows.map(l => shown(db, l, first.has(l)))), total = (...types: string[]) => rows.filter(l => types.includes(l.type)).reduce((n, l) => n + l.amount_cents, 0)
  const waiting = lines.filter(l => l.status === 'waiting')
  // A receipt someone dated later is not a lock, so only locked months are named.
  const locked = new Set((await all(db, "SELECT id FROM pt_periods WHERE status = 'locked'")).map(p => p.id as string))
  const late = rows.filter(l => !waits(l) && l.type !== 'fees' && l.entry_date?.slice(0, 7) > l.event_date.slice(0, 7) && locked.has(l.event_date.slice(0, 7))), months = [...new Set(late.map(l => l.event_date.slice(0, 7)))].join(', ')
  return { id: payoutId, unit: 'minor', state: !payout ? 'unfinished' : payout.reversed ? 'transfer-reversed' : waiting.length ? 'booked-with-lines-waiting' : 'booked',
    ...(payout ? { arrivalDate: payout.arrival_date, amount: payout.amount_cents,
      ...(payout.reversed ? {
        reversedTransfer: payout.reversed, bankMatch: null,
        next: 'The bank transfer was reversed. To replace it, call pantry.payout.record with the same payout ID and lines, the correct bank account and arrival date in an open period, and a new idempotency_key. Matched lines stay settled.',
      } : { journalId: payout.entry_id, bankMatch: payout.match_id ?? null }),
      explained: { sales: total('sale'), refunds: total('refund'), disputes: total('dispute', 'dispute_won'), other: total('other'), fees: total('fees') },
      ...(payout.fee_cents + total('fees') ? { feesAlreadyInBooks: -(payout.fee_cents + total('fees')) } : {}) } : {}),
    matched: lines.length - waiting.length, waiting: waiting.length, waitingAmount: rows.filter(waits).reduce((n, l) => n + l.amount_cents, 0),
    ...(late.length ? { bookedAfterTheirMonth: { lines: late.length, months, next: `${late.length === 1 ? 'A line' : `${late.length} lines`} of ${months} went to a later month, because their own is locked.${payout?.reversed ? '' : ' Nothing is left to do.'} Next time record the payouts that arrive in the first days of a month before you lock the one before it: each line then lands on its own day, and the clearing account shows the money on its way.` } } : {}), lines }
}
