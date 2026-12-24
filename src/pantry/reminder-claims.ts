import { uid } from './core'
import { q, type Sql } from './db'

// A reminder is one invoice-wide batch, with its original billing recipients.
// A later contact or schedule edit cannot open another batch that day.
const OWED = `i.total_cents > COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a LEFT JOIN pt_payments p ON p.id=a.source_id AND a.source_kind='payment' WHERE a.target_kind='invoice' AND a.target_id=i.id AND (a.source_kind='credit' OR p.reversal_id IS NULL) AND a.voided_on IS NULL),0)`
/** Payments alone settled this invoice, issued here, or what the customer had left with the company before a move. A credit issued here or a write-off on it is not a payment. */
export const PAID_AHEAD = `i.opening=0 AND NOT EXISTS (SELECT 1 FROM pt_allocations a WHERE a.target_kind='invoice' AND a.target_id=i.id AND a.source_kind='credit' AND a.voided_on IS NULL AND NOT EXISTS (SELECT 1 FROM pt_invoices c WHERE c.id=a.source_id AND c.opening=1))`
/** And nobody sent it yet. The mails to its other contacts were claimed before the first one counted as sent. */
const UNSENT = `${PAID_AHEAD} AND (i.sent_at IS NULL OR EXISTS (SELECT 1 FROM pt_deliveries d WHERE d.invoice_id=i.id AND d.kind='invoice' AND d.status='sending' AND d.at<=i.sent_at))`
export const pursued = (more = '', id = '?', due = OWED) => `EXISTS (SELECT 1 FROM pt_invoices i WHERE i.id=${id} AND i.kind='invoice' AND i.status='issued' AND i.void_date IS NULL
 AND ${due}
 AND NOT EXISTS (SELECT 1 FROM pt_stripe_payments sp WHERE sp.invoice_id=i.id AND (sp.status='processing' OR sp.disputed_cents>0))
 AND NOT EXISTS (SELECT 1 FROM pt_collection_cases cc WHERE cc.invoice_id=i.id AND cc.status IN ('disputed','stopped'))${more})`
/** Still owed, and nobody is paying it, disputing it or has asked to leave it alone. */
export const stillOwed = pursued()
/** A customer who paid ahead still gets the invoice, once. */
export const stillToSend = pursued('', '?', `(${OWED} OR ${UNSENT})`)
/** A reminder names the book amount, so none goes out for a sale in another currency. */
export const reminderEligible = pursued(" AND NOT EXISTS (SELECT 1 FROM pt_currency_documents d WHERE d.kind='invoice' AND d.target_id=i.id)")

export type ReminderBatch = { id: string; day: string }
export function reminderBatchClaim(invoiceId: string, batch: ReminderBatch): Sql {
  return q(`INSERT INTO pt_reminder_batches(invoice_id,day,id) SELECT ?,?,? WHERE ${reminderEligible}`, invoiceId, batch.day, batch.id, invoiceId)
}
export async function claimReminderBatch(db: D1Database, invoiceId: string, day: string) {
  const batch = { id: uid(), day }, base = reminderBatchClaim(invoiceId, batch)
  const claim = q(base.sql + ' AND EXISTS(SELECT 1 FROM pt_invoices WHERE id=? AND sent_at IS NOT NULL AND reminders_paused=0)', ...base.params, invoiceId)
  try {
    const result = await db.prepare(claim.sql).bind(...claim.params).run()
    return result.meta.changes === 1 ? batch : null
  } catch (error) {
    if (/UNIQUE/.test(String((error as Error).message))) return null
    throw error
  }
}
