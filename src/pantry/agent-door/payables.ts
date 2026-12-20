import { all } from '../db'
import { agingBalances } from './aging-balances'

// Native aging selects bills still open on the requested date, including
// later voids. Check the original posting even if today's status is void.
// Imported bills share the cutover posting and can be staged before sign-off.
async function postedBills(db: D1Database, asOf: string) {
  const rows = await all<{ id: string; opening: number }>(db, `
    SELECT b.id, b.opening FROM pt_bills b
    WHERE b.bill_date<=?1 AND (
      (b.opening=0 AND EXISTS (
        SELECT 1 FROM pt_journal_entries j WHERE j.id=b.journal_id AND j.status='posted'
          AND j.source_kind='bill' AND j.source_id=b.id AND j.entry_date=b.bill_date))
      OR (b.opening=1 AND EXISTS (
        SELECT 1 FROM pt_cutovers c JOIN pt_journal_entries j ON j.id=c.opening_entry_id
        WHERE c.status='accepted' AND j.status='posted' AND j.source_kind='opening' AND j.source_id=c.id
          AND j.entry_date=c.cutover_date AND b.bill_date<=c.cutover_date AND c.cutover_date<=?1)))`, asOf)
  return new Map(rows.map(row => [row.id, row]))
}

export async function payables(db: D1Database, asOf: string) {
  const { header, items, valuation, totals } = await agingBalances(db, 'payable', asOf, postedBills)
  const bills = items.map(({ id, docDate, ...balance }) => ({ billId: id, billDate: docDate, ...balance }))
  return { ...header, bills, valuation, ...totals, authorizesPayment: false }
}
