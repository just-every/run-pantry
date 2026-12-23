// Invoices and bills moved in open have no lines of their own: their income and
// costs are part of the opening balances on both bases. Their payments are
// therefore money a cash profit does not count, and the report says how much.
import { all } from './db'

/** Payments in these dates of invoices and bills moved in open, less those reversed in them; null when there are none. */
export async function movedInCash(db: D1Database, from: string, to: string): Promise<{ received: number; paid: number } | null> {
  const rows = await all<{ kind: string; amount: number }>(db, `WITH moved AS (
      SELECT a.target_kind AS kind, a.amount_cents, a.allocation_date AS day, r.entry_date AS back
      FROM pt_allocations a JOIN pt_payments p ON a.source_kind = 'payment' AND p.id = a.source_id
      LEFT JOIN pt_journal_entries r ON r.id = p.reversal_id
      WHERE (a.target_kind = 'invoice' AND EXISTS (SELECT 1 FROM pt_invoices i WHERE i.id = a.target_id AND i.opening = 1))
        OR (a.target_kind = 'bill' AND EXISTS (SELECT 1 FROM pt_bills b WHERE b.id = a.target_id AND b.opening = 1))
    ) SELECT kind, SUM(CASE WHEN day BETWEEN ? AND ? THEN amount_cents ELSE 0 END - CASE WHEN back BETWEEN ? AND ? THEN amount_cents ELSE 0 END) AS amount
    FROM moved GROUP BY kind`, from, to, from, to)
  const of = (kind: string) => rows.find(r => r.kind === kind)?.amount ?? 0
  const received = of('invoice'), paid = of('bill')
  return received || paid ? { received, paid } : null
}

/** The lines a downloaded profit and loss ends with. */
export const movedInLines = (m?: { received: number; paid: number } | null): [string, number][] => m ? [['Not counted above: received on invoices from before the move', m.received], ['Not counted above: paid on bills from before the move', m.paid]] : []
