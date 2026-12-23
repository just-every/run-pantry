// A card payout, or Pantry's own Stripe connection, can book a receipt or refund before the selling tool sends it.
// The tool's entry then stands for that record, and the money is booked once.
import type { Data } from '../core'
import { all, one } from '../db'
import { idsIn } from '../processor-payouts/held'
import { namesMoney } from '../recorded-payments'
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
  ORDER BY i.payment_intent = ?3 DESC, abs(julianday(i.event_date) - julianday(?4)), p.id LIMIT 1`, contactId, e.amount, idsIn(e.reference).at(-1), e.date, invoiceId)

/** A receipt of this customer that somebody entered here while the tool did not send it: the one on the bank line this entry
 *  names is the same money. Any other may be, so it is asked about and never booked beside it. A receipt a bank line has
 *  confirmed stands beside this one only when the bank shows a second line for it. `bank` is what the bank took, when the
 *  entry says so. `held` are the receipts for the same amounts of another currency, which are compared in that currency. */
export async function enteredReceipt(db: D1Database, contactId: string, e: Of<'payment'>, bank: number | null, held: string[] | null = null): Promise<{ same?: Data; perhaps?: Data; matched?: boolean }> {
  const rows = await all(db, `SELECT p.id, p.payment_date AS day, l.id AS line, l.posted_date, l.description || ' ' || l.reference AS words FROM pt_payments p
    LEFT JOIN pt_journal_lines j ON j.entry_id = p.journal_id LEFT JOIN pt_match_postings m ON m.journal_line_id = j.id AND m.active = 1
    LEFT JOIN pt_match_bank_lines b ON b.match_id = m.match_id AND b.active = 1 LEFT JOIN pt_bank_lines l ON l.id = b.bank_line_id
    WHERE p.direction = 'received' AND p.reversal_id IS NULL AND p.customer_deposit_id IS NULL AND p.contact_id = ?1
      AND (?4 IS NULL AND p.amount_cents = ?2 OR p.id IN (SELECT value FROM json_each(?4))) AND ${free('p')}
      AND p.reference NOT GLOB 'pi_*' AND NOT EXISTS (SELECT 1 FROM pt_stripe_payments s WHERE s.payment_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM pt_stripe_clearing_items i WHERE i.entry_id = p.journal_id) AND julianday(p.payment_date) BETWEEN julianday(?3) - 5 AND julianday(?3) + 5
    ORDER BY abs(julianday(p.payment_date) - julianday(?3)), p.id`, contactId, e.amount, e.date, held && JSON.stringify(held))
  const same = rows.find(r => r.line && r.posted_date === e.date && namesMoney(e.reference, r.words)), confirmed = new Set(rows.filter(r => r.line).map(r => r.id))
  if (same) return { same }
  // A card payment's ID is on no typed receipt, and its payout finds it.
  if (idsIn(e.reference).some(id => /^pi_\w+$/.test(id))) return {}
  const unconfirmed = rows.find(r => !confirmed.has(r.id))
  if (unconfirmed || !rows.length) return { perhaps: unconfirmed }
  const second = bank !== null && await one(db, `SELECT l.id FROM pt_bank_lines l JOIN pt_bank_accounts b ON b.id = l.bank_account_id JOIN pt_accounts a ON a.id = b.account_id
    WHERE a.type = 'asset' AND l.amount_cents = ?1 AND julianday(l.posted_date) BETWEEN julianday(?2) - 5 AND julianday(?2) + 5
      AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1) LIMIT 1`, bank, e.date)
  return second ? {} : { perhaps: rows[0], matched: true }
}

/** The refund a payout or Pantry's own Stripe connection booked from the same credit or payment. One sale's refund can
 *  stand against its credit in one place and its payment in the other, so `invoiceIds` also finds it there. */
export const bookedRefund = (db: D1Database, kind: 'payment' | 'credit', sourceId: string, invoiceIds: string[], e: Of<'refund'>) => one<Data & { id: string; day: string; source_id: string; status: string }>(db, `SELECT r.id, r.refund_date AS day, r.source_id, r.status
  FROM pt_customer_refunds r LEFT ${booked('refund', 'r')} LEFT JOIN pt_journal_entries j ON j.id = r.journal_id
  WHERE (r.status = 'succeeded' AND j.reversed_by_id IS NULL OR r.method = 'stripe' AND r.status IN ('approved', 'pending')) AND (i.id IS NOT NULL OR r.method = 'stripe') AND r.amount_cents = ?2 AND ${free('r')}
    AND (r.source_id = ?1 OR ?5 = 'payment' AND r.source_kind = 'credit' AND r.source_id IN (SELECT id FROM pt_invoices WHERE kind = 'credit' AND credit_for IN (SELECT value FROM json_each(?4)))
      OR ?5 = 'credit' AND r.method = 'stripe' AND r.source_kind = 'payment' AND r.invoice_id IN (SELECT value FROM json_each(?4)))
  ORDER BY r.source_id = ?1 DESC, abs(julianday(COALESCE(i.event_date, r.refund_date)) - julianday(?3)), r.id LIMIT 1`, sourceId, e.amount, e.date, JSON.stringify(invoiceIds), kind)
