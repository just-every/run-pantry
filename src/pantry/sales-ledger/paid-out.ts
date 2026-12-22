// A card payout, or Pantry's own Stripe connection, can book a receipt or refund before the selling tool sends it.
// The tool's entry then stands for that record, and the money is booked once.
import type { Data } from '../core'
import { one } from '../db'
import type { Of } from './shape'

// Both ways Pantry holds processor money: a recorded payout's lines, and its own Stripe connection's items.
const TYPES = { sale: "'sale','charge','payment'", refund: "'refund','payment_refund'" }
const booked = (type: keyof typeof TYPES, record: string) => `JOIN pt_stripe_clearing_items i ON i.entry_id = ${record}.journal_id AND i.type IN (${TYPES[type]})`
const free = (record: string) => `NOT EXISTS (SELECT 1 FROM pt_audit WHERE action = 'sales-ledger.record' AND json_extract(detail, '$.recordId') = ${record}.id)`
/** A tool and a processor can date one payment a few days apart. */
const near = (day: string) => `julianday(i.event_date) BETWEEN julianday(${day}) - 5 AND julianday(${day}) + 5`

/** The receipt booked for the same processor ID, or, by a payout, for the same amount of the one invoice this entry pays.
 *  A part-paid invoice can take the same amount twice, so Pantry's own connection is matched by ID alone. */
export const payoutReceipt = (db: D1Database, contactId: string, e: Of<'payment'>, invoiceId: string | null) => one<Data & { id: string; day: string }>(db, `SELECT p.id, p.payment_date AS day FROM pt_payments p ${booked('sale', 'p')}
  WHERE p.direction = 'received' AND p.reversal_id IS NULL AND p.contact_id = ?1 AND p.amount_cents = ?2 AND ${free('p')}
    AND (i.payment_intent = ?3 OR i.id = ?3 OR (i.account_id LIKE 'payouts:%' AND ${near('?4')} AND EXISTS (SELECT 1 FROM pt_invoices v WHERE v.id = ?5
      AND (p.memo LIKE '% for ' || v.number OR EXISTS (SELECT 1 FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.target_id = v.id AND a.voided_by IS NULL)))))
  ORDER BY i.payment_intent = ?3 DESC, abs(julianday(i.event_date) - julianday(?4)), p.id LIMIT 1`, contactId, e.amount, e.reference, e.date, invoiceId)

/** The refund a payout or Pantry's own Stripe connection booked from the same credit or payment. One sale's refund can
 *  stand against its credit in one place and its payment in the other, so `invoiceIds` also finds it there. */
export const bookedRefund = (db: D1Database, kind: 'payment' | 'credit', sourceId: string, invoiceIds: string[], e: Of<'refund'>) => one<Data & { id: string; day: string; source_id: string; status: string }>(db, `SELECT r.id, r.refund_date AS day, r.source_id, r.status
  FROM pt_customer_refunds r LEFT ${booked('refund', 'r')} LEFT JOIN pt_journal_entries j ON j.id = r.journal_id
  WHERE (r.status = 'succeeded' AND j.reversed_by_id IS NULL OR r.method = 'stripe' AND r.status IN ('approved', 'pending')) AND (i.id IS NOT NULL OR r.method = 'stripe') AND r.amount_cents = ?2 AND ${free('r')}
    AND (r.source_id = ?1 OR ?5 = 'payment' AND r.source_kind = 'credit' AND r.source_id IN (SELECT id FROM pt_invoices WHERE kind = 'credit' AND credit_for IN (SELECT value FROM json_each(?4)))
      OR ?5 = 'credit' AND r.method = 'stripe' AND r.source_kind = 'payment' AND r.invoice_id IN (SELECT value FROM json_each(?4)))
  ORDER BY r.source_id = ?1 DESC, abs(julianday(COALESCE(i.event_date, r.refund_date)) - julianday(?3)), r.id LIMIT 1`, sourceId, e.amount, e.date, JSON.stringify(invoiceIds), kind)
