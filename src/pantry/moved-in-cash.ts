// Invoices and bills moved in open have no lines of their own: their income and
// costs are part of the opening balances on both bases. Their payments are
// therefore money a cash profit does not count, and the report says how much.
import { all } from './db'

type MovedInPayment = { kind: string; id: string; number: string; party: string; date: string; amount: number }

/** Payments in these dates of invoices and bills moved in open, by document and day, a reversal taking its payment back on its own day; null when there are none. */
export async function movedInPayments(db: D1Database, from: string, to: string, kinds = ['invoice', 'bill']) {
  const settled = "FROM pt_allocations a JOIN pt_payments p ON a.source_kind = 'payment' AND p.id = a.source_id"
  const items = (await all<MovedInPayment>(db, `WITH paid AS (
      SELECT a.target_kind AS kind, a.target_id AS id, a.allocation_date AS date, a.amount_cents AS amount ${settled}
      UNION ALL SELECT a.target_kind, a.target_id, r.entry_date, -a.amount_cents ${settled} JOIN pt_journal_entries r ON r.id = p.reversal_id)
    SELECT paid.kind, paid.id, COALESCE(i.number, b.reference) AS number, c.name AS party, paid.date, SUM(paid.amount) AS amount FROM paid
      LEFT JOIN pt_invoices i ON paid.kind = 'invoice' AND i.id = paid.id LEFT JOIN pt_bills b ON paid.kind = 'bill' AND b.id = paid.id
      JOIN pt_contacts c ON c.id = COALESCE(i.customer_id, b.vendor_id)
    WHERE COALESCE(i.opening, b.opening) = 1 AND paid.date BETWEEN ? AND ?
    GROUP BY paid.kind, paid.id, paid.date ORDER BY paid.date, number`, from, to)).filter(x => x.amount !== 0 && kinds.includes(x.kind))
  const total = (kind: string) => items.filter(x => x.kind === kind).reduce((n, x) => n + x.amount, 0)
  return items.length ? { received: total('invoice'), paid: total('bill'), items } : null
}

/** The two totals alone, for a cash profit. */
export async function movedInCash(db: D1Database, from: string, to: string): Promise<{ received: number; paid: number } | null> {
  const moved = await movedInPayments(db, from, to)
  return moved && (moved.received || moved.paid) ? { received: moved.received, paid: moved.paid } : null
}

/** The lines a downloaded profit and loss ends with. */
export const movedInLines = (m?: { received: number; paid: number } | null): [string, number][] => m ? [['Not counted above: received on invoices from before the move', m.received], ['Not counted above: paid on bills from before the move', m.paid]] : []
