import { allocationPeriods } from '../allocation-dates'
import { all } from '../db'
import { heldDeposits } from '../customer-deposits/held'
import { agingBalances } from './aging-balances'

// Issued opening items exist before sign-off. Only an accepted, posted opening
// supports them, and only from its book date. Regular invoices post individually.
export async function postedInvoices(db: D1Database, asOf: string) {
  const rows = await all<{ id: string; opening: number; journal_id: string | null; erased_at: string | null }>(db, `
    SELECT i.id, i.opening, i.journal_id, party.erased_at FROM pt_invoices i
    JOIN pt_contacts party ON party.id=i.customer_id
    WHERE i.kind='invoice' AND i.status='issued' AND i.issue_date<=?1
      AND (i.void_date IS NULL OR i.void_date>?1) AND (
        (i.opening=0 AND EXISTS (
          SELECT 1 FROM pt_journal_entries j WHERE j.id=i.journal_id AND j.status='posted'
            AND j.source_kind='invoice' AND j.source_id=i.id AND j.entry_date=i.issue_date))
        OR (i.opening=1 AND EXISTS (
          SELECT 1 FROM pt_cutovers c JOIN pt_journal_entries j ON j.id=c.opening_entry_id
          WHERE c.status='accepted' AND j.status='posted' AND j.entry_date=c.cutover_date
            AND i.issue_date<=c.cutover_date AND c.cutover_date<=?1
            AND j.source_kind='opening' AND j.source_id=c.id)))`, asOf)
  return new Map(rows.map(row => [row.id, row]))
}

/** Money received by asOf and put against an open invoice only after it. The customer had paid, so nobody should chase it. */
async function appliedLater(db: D1Database, asOf: string, invoiceIds: string[]) {
  const invoices = await all<{ invoiceId: string; amount: number }>(db, `SELECT a.target_id AS invoiceId, sum(a.amount_cents) AS amount
    FROM (${allocationPeriods('invoice')}) a JOIN pt_payments p ON a.source_kind='payment' AND p.id=a.source_id
    WHERE a.supported AND a.ends='infinity' AND a.starts>?1 AND p.payment_date<=?1
      AND a.target_id IN (SELECT value FROM json_each(?2)) GROUP BY a.target_id ORDER BY a.target_id`, asOf, JSON.stringify(invoiceIds))
  return invoices.length ? { paidAndAppliedLater: { invoices,
    next: 'These amounts are inside open, but the money had arrived by asOf. It was put against the invoices after that day. Take them off before you say who owed what, and do not chase them.' } } : {}
}

export async function receivables(db: D1Database, asOf: string) {
  const { header, items, valuation, totals } = await agingBalances(db, 'receivable', asOf, postedInvoices)
  // Preserve field order for the evidence digests of existing approvals.
  const invoices = items.map(({ id, docDate, ...balance }) => ({ invoiceId: id, issueDate: docDate, ...balance }))
  const depositsHeld = await heldDeposits(db, asOf)
  return { ...header, invoices, ...totals, ...(valuation ? { valuation } : {}), ...await appliedLater(db, asOf, invoices.map(i => i.invoiceId)), ...(depositsHeld.length ? { depositsHeld } : {}) }
}
