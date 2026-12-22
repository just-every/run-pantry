import { now, requireThat, uid, type Data } from '../core'
import { all, changed, guard, one, q, type AuditActor, type Sql } from '../db'
import { reverseEarlyDiscounts } from '../early-payment'

/** Reopen only what a refund took back from invoices, using unapplied money first.
 *  The refund's journal is inserted before these statements. `first` names the invoice to reopen before others. */
export async function releaseAllocations(db: D1Database, by: AuditActor, paymentId: string, refund: Data, reason: string, first?: string) {
  const allocations = await all(db, "SELECT * FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND voided_by IS NULL ORDER BY target_id IS ? DESC,created_at DESC,id DESC", paymentId, first ?? null)
  const payment = await one(db, 'SELECT * FROM pt_payments WHERE id=?', paymentId)
  requireThat(payment && !payment.reversal_id, 'Refund source payment was reversed; reconcile this refund', 409)
  const reserved = Number((await one(db, "SELECT COALESCE(SUM(amount_cents),0) AS n FROM pt_customer_refunds WHERE source_kind='payment' AND source_id=? AND id<>? AND status IN ('approved','pending','succeeded')", paymentId, refund.id))?.n ?? 0)
  const used = allocations.reduce((n, a) => n + Number(a.amount_cents), 0)
  let remove = Math.max(0, refund.amount_cents - (payment.amount_cents - reserved - used))
  requireThat(remove <= used, 'Refunds exceed the original receipt; reconcile this payment', 409)
  const removed = new Map<string, number>(), writes: Sql[] = [], day = refund.refund_date
  for (const allocation of allocations) {
    if (!remove) break
    requireThat(allocation.target_kind === 'invoice', 'Customer refund source contains a non-invoice allocation', 409)
    const cents = Math.min(remove, allocation.amount_cents), left = allocation.amount_cents - cents
    if (allocation.early_counted) removed.set(allocation.target_id, (removed.get(allocation.target_id) ?? 0) + cents)
    writes.push(q(`UPDATE pt_allocations SET voided_on=?,voided_by=(SELECT id FROM pt_journal_entries WHERE source_kind='bank' AND source_id=? AND status='posted') WHERE id=? AND voided_by IS NULL`, day, refund.id, allocation.id), changed())
    if (left) writes.push(q(`INSERT INTO pt_allocations(id,source_kind,source_id,target_kind,target_id,amount_cents,allocation_date,created_by,created_at,early_counted) VALUES(?,'payment',?,'invoice',?,?,?,?,?,?)`, uid(), paymentId, allocation.target_id, left, day, by.email, now(), allocation.early_counted))
    remove -= cents
  }
  return [guard('EXISTS(SELECT 1 FROM pt_payments WHERE id=? AND reversal_id IS NULL)', paymentId),
    ...await reverseEarlyDiscounts(db, by, paymentId, day, reason, removed), ...writes]
}
