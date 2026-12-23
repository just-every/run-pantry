// What an item that moved in open is made of. The opening balances hold it as
// one amount, so its income or costs and its tax are kept beside it here. The
// opening entry never changes: only the cash basis reads a split, and only one
// that counts.
import { all } from '../db'
import type { Data } from '../core'

export type ItemKind = 'invoice' | 'bill' | 'vendor-credit'
/** One line of the open amount, in book cents. `taxCode` is a Pantry code, 'none' for no code, or null while nobody has said. */
export type SplitLine = { description: string; accountId: string | null; net: number; tax: number; taxName: string; taxCode: string | null }
export type EarlierReturns = 'when-paid' | 'when-invoiced'
export type Split = { kind: ItemKind; id: string; open: number; lines: SplitLine[]; evidence: string; earlierReturns: EarlierReturns | null; waitsForOwner: boolean; countsFrom: string | null; counts: boolean; recordedBy: string; recordedAt: string; revision: string }

const shape = (r: Data): Split => ({ kind: r.item_kind, id: r.item_id, open: r.open_cents, lines: JSON.parse(r.lines), evidence: r.evidence, earlierReturns: r.earlier_returns, waitsForOwner: r.waits_for_owner === 1, countsFrom: r.counts_from, counts: r.counts === 1, recordedBy: r.recorded_by, recordedAt: r.recorded_at, revision: r.revision })
export const splits = async (db: D1Database) => new Map((await all(db, 'SELECT * FROM pt_opening_splits')).map(r => [`${r.item_kind}:${r.item_id}`, shape(r)]))

/** Every item that moved in open, whichever table holds it. */
export const OPENING_ITEMS = `(SELECT 'invoice' AS kind, i.kind AS document, i.id, i.number, i.customer_id AS contact_id, i.issue_date AS date, i.total_cents AS open, NULL AS journal_id, i.memo FROM pt_invoices i WHERE i.opening = 1 AND i.status = 'issued'
  UNION ALL SELECT 'bill', 'bill', b.id, b.reference, b.vendor_id, b.bill_date, b.total_cents, NULL, b.memo FROM pt_bills b WHERE b.opening = 1 AND b.status <> 'void'
  UNION ALL SELECT 'vendor-credit', 'credit', v.id, v.reference, v.vendor_id, v.credit_date, v.amount_cents, v.journal_id, '' FROM pt_vendor_credits v JOIN pt_journal_entries e ON e.id = v.journal_id AND e.source_kind = 'opening' AND e.reversed_by_id IS NULL)`

/** The items whose split counts, as `kind:id`. An item changed since its split was given no longer does. */
export const counted = async (db: D1Database) => new Set((await all(db, `SELECT s.item_kind || ':' || s.item_id AS item FROM pt_opening_splits s JOIN ${OPENING_ITEMS} o ON o.kind = s.item_kind AND o.id = s.item_id AND o.open = s.open_cents WHERE s.counts = 1`)).map(r => r.item as string))
