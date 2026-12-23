// What makes an open item open as of a date: the allocations counted against
// each invoice or bill, and the money received, paid or credited but not yet
// applied. Ageing sums these rows; its drill-through lists them.
import { all } from './db'
import { allocationPeriods, cutover } from './allocation-dates'
import type { Data } from './core'

type Kind = 'receivable' | 'payable'
const live = (p = 'p') => `(${p}.reversal_id IS NULL OR EXISTS (SELECT 1 FROM pt_journal_entries r WHERE r.id = ${p}.reversal_id AND r.entry_date > ?))`

export function bookDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

// Imported blanks can carry the document date as a placeholder. Native
// same-day terms are known. Neither a bad date nor an overapplication ages.
export function ageingDueDate(item: Data, opening: number) {
  return bookDay(item.doc_date) && bookDay(item.due_date) && item.due_date >= item.doc_date
    && !(opening && item.due_date === item.doc_date) ? item.due_date : null
}

/** Documents that came with a move. The opening entry holds them as one amount
 * with no contact, so a balance per contact has to add them itself. */
export const movedInDocuments = (db: D1Database, kind: Kind, asOf: string) => all(db, kind === 'receivable'
  ? `SELECT i.id, i.number AS ref, i.issue_date AS doc_date, i.due_date, c.id AS contact_id, c.name AS contact, CASE i.kind WHEN 'credit' THEN -i.total_cents ELSE i.total_cents END AS open
    FROM pt_invoices i JOIN pt_contacts c ON c.id = i.customer_id WHERE i.opening = 1 AND i.status = 'issued' AND ${cutover} <= ? ORDER BY i.issue_date, i.number, i.id`
  : `SELECT b.id, b.reference AS ref, b.bill_date AS doc_date, b.due_date, c.id AS contact_id, c.name AS contact, b.total_cents AS open
    FROM pt_bills b JOIN pt_contacts c ON c.id = b.vendor_id WHERE b.opening = 1 AND b.status <> 'void' AND ${cutover} <= ? ORDER BY b.bill_date, b.reference, b.id`, asOf)

/** Keep a later-voided bill open on historical dates before its reversal. */
export const billOpenAt = `(b.status = 'posted' OR (b.opening = 1 AND b.status <> 'void') OR
  (b.status = 'void' AND EXISTS (SELECT 1 FROM pt_journal_entries j
    JOIN pt_journal_entries r ON r.id = j.reversed_by_id WHERE j.id = b.journal_id AND r.entry_date > ?)))`

/** Use one set of applications for both sides of the reconciliation. A
 * missing or inconsistent link is different from a known future target. */
export async function applicationsAt(db: D1Database, kind: Kind, asOf: string) {
  const periods = allocationPeriods(kind === 'receivable' ? 'invoice' : 'bill')
  const rows = await all(db, `SELECT * FROM (${periods} AND a.allocation_date<=?)
    WHERE ends>? ORDER BY allocation_date, created_at, id`, asOf, asOf)
  let unsupported = 0
  const applied = rows.filter(row => {
    if (!row.supported || !row.starts || (row.target_void && row.target_void <= asOf)) {
      unsupported++
      return false
    }
    return row.starts <= asOf
  })
  return { applied, unsupported }
}

export const appliedAsOf = async (db: D1Database, kind: Kind, asOf: string) =>
  (await applicationsAt(db, kind, asOf)).applied.map(a => ({
    id: a.id, source_kind: a.source_kind, source_id: a.source_id, target_id: a.target_id,
    amount_cents: a.amount_cents, allocation_date: a.allocation_date,
  }))

/** Revaluations adjust the control balance for the closing date; open items keep their settlement balances. */
export const valuationsAt = (db: D1Database, kind: Kind, asOf: string) => all<{
  id: string; journal_id: string; amount: number; kind: 'invoice' | 'bill'; reference: string; class_name: string; location_name: string; project_name: string
}>(db, `SELECT x.id, x.journal_id, ${kind === 'payable' ? 'l.credit_cents - l.debit_cents' : 'l.debit_cents - l.credit_cents'} AS amount, d.kind, COALESCE(b.reference, i.number) AS reference, l.class_name, l.location_name, l.project_name
  FROM pt_currency_bill_revaluations x JOIN pt_currency_documents d ON d.id = x.document_id
  LEFT JOIN pt_bills b ON d.kind = 'bill' AND b.id = d.target_id LEFT JOIN pt_invoices i ON d.kind = 'invoice' AND i.id = d.target_id
  JOIN pt_journal_lines l ON l.entry_id = x.journal_id AND l.line_no = 1
  WHERE x.as_of = ? AND d.kind = ? ORDER BY reference, x.id`, asOf, kind === 'payable' ? 'bill' : 'invoice')

/** Signed rows whose sum is the unapplied money: payments and credits in, their applications out. */
export async function unappliedRows(db: D1Database, kind: Kind, asOf: string, applications: Data[]): Promise<Data[]> {
  const direction = kind === 'receivable' ? 'received' : 'paid'
  const payments = (await all(db, `SELECT p.id, p.payment_date AS date, p.amount_cents, p.reference FROM pt_payments p WHERE p.direction = ? AND p.payment_date <= ? AND ${live()} ORDER BY p.payment_date, p.id`, direction, asOf, asOf))
    .map(p => ({ part: 'payment', id: p.id, date: p.date, amount: p.amount_cents, record: { kind: 'payment', id: p.id }, note: p.reference }))
  const applied = applications.map(a => ({
    part: a.source_kind === 'payment' ? 'payment-applied' : 'credit-applied',
    id: a.id, date: a.starts, amount: -a.amount_cents, target: a.target_id, sourceId: a.source_id,
    record: a.source_kind === 'payment' ? { kind: 'payment', id: a.source_id }
      : kind === 'receivable' ? { kind: 'invoice', id: a.source_id } : { kind: 'entry', id: a.credit_journal },
  }))
  const credits = kind === 'receivable'
    ? (await all(db, `SELECT i.id, i.issue_date AS date, i.total_cents FROM pt_invoices i WHERE i.kind = 'credit' AND i.status = 'issued' AND i.issue_date <= ? AND (i.early_reversal_id IS NULL OR (SELECT r.entry_date FROM pt_journal_entries r WHERE r.id = i.early_reversal_id) > ?) ORDER BY i.issue_date, i.id`, asOf, asOf))
      .map(c => ({ part: 'credit', id: c.id, date: c.date, amount: c.total_cents, record: { kind: 'invoice', id: c.id } }))
    : (await all(db, 'SELECT v.id, v.credit_date AS date, v.amount_cents, v.journal_id FROM pt_vendor_credits v WHERE v.credit_date <= ? ORDER BY v.credit_date, v.id', asOf))
      .map(c => ({ part: 'credit', id: c.id, date: c.date, amount: c.amount_cents, record: { kind: 'entry', id: c.journal_id } }))
  const refunds = kind === 'receivable' ? (await all(db, "SELECT id,source_kind,source_id,refund_date,journal_id,amount_cents FROM pt_customer_refunds WHERE status='succeeded' AND refund_date<=? ORDER BY refund_date,id", asOf))
    .map(r => ({ part: 'refund', sourceKind: r.source_kind, sourceId: r.source_id, id: r.id, date: r.refund_date, amount: -r.amount_cents, record: { kind: 'entry', id: r.journal_id } })) : []
  return [...payments, ...applied.filter(a => a.part === 'payment-applied'),
    ...credits, ...applied.filter(a => a.part === 'credit-applied'), ...refunds]
}

// Check each payment and credit separately. Excess use of one source cannot
// be supported by an unrelated unapplied balance, even for the same party.
export function overdrawnSources(rows: Data[]) {
  const balances = new Map<string, number>()
  for (const row of rows) {
    const kind = row.sourceKind ?? row.part.split('-')[0]
    const key = kind + ':' + (row.sourceId ?? row.id)
    balances.set(key, (balances.get(key) ?? 0) + row.amount)
  }
  return [...balances.values()].filter(amount => amount < 0).length
}
