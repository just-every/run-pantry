// Work billed twice does not repeat its words. An invoice is compared with the other bills of its
// customer that are not void: by its order or reference, and without one by quantities and rates.
// Nothing here refuses anything, since one purchase order often covers several invoices.
import { daysBetween, type Data } from './core'
import { all, audit, type AuditActor, type Sql } from './db'
import { ORDER_REFERENCE } from './invoice-fields'

export type OtherBill = { id: string; number: string; date: string; total: number; status: string; credited?: number }
export type OtherBills = { sameReference: OtherBill[]; sameQuantityAndRate: OtherBill[] }
/** The bill that is compared. `qty` is in thousandths and `unit` in cents. */
export type Billed = { id?: string; customerId: string; date: string; reference?: string; recurringId?: string | null; estimateId?: string | null; lines: { qty: number; unit: number }[] }

/** A monthly bill comes round after 28 days or more, so the hint never names last month's. */
const RECENT_DAYS = 27
const RECENT_NAMED = 3

/** References are one whatever their capitals and the spaces around them. */
export const referenceKey = (reference: unknown) => String(reference ?? '').trim().toLowerCase()
const shape = (lines: Billed['lines']) => JSON.stringify(lines.map(l => `${l.qty} at ${l.unit}`).sort())
const named = (r: Data): OtherBill => ({ id: r.id, number: r.number, date: r.issue_date, total: r.total_cents, status: r.sent_at ? 'sent' : r.status, ...(r.credited ? { credited: r.credited } : {}) })

export const savedBill = (row: Data): Billed => ({ id: row.id, customerId: row.customer_id, date: row.issue_date, recurringId: row.recurring_id, estimateId: row.estimate_id,
  reference: JSON.parse(row.document_values ?? '{}')[ORDER_REFERENCE.key], lines: row.lines.map((l: Data) => ({ qty: l.quantity_milli, unit: l.unit_cents })) })

/** For each bill, in the order given. */
export async function otherBills(db: D1Database, bills: Billed[]): Promise<OtherBills[]> {
  const held = await all(db, `SELECT i.id, i.number, i.customer_id, i.issue_date, i.total_cents, i.status, i.sent_at, i.recurring_id, i.estimate_id, json_extract(i.document_values, ?) AS reference,
      (SELECT sum(c.total_cents) FROM pt_invoices c WHERE c.kind = 'credit' AND c.credit_for = i.id AND c.status = 'issued' AND c.void_date IS NULL) AS credited
    FROM pt_invoices i WHERE i.kind = 'invoice' AND i.void_date IS NULL AND i.customer_id IN (SELECT value FROM json_each(?)) ORDER BY i.issue_date, i.created_at, i.rowid`,
    '$.' + ORDER_REFERENCE.key, JSON.stringify([...new Set(bills.map(b => b.customerId))]))
  const compared = bills.map(bill => {
    const reference = referenceKey(bill.reference), others = held.filter(r => r.customer_id === bill.customerId && r.id !== bill.id)
    // Two references that differ are two jobs. A schedule's bills are meant to be alike, and an estimate holds its own parts apart.
    const apart = (r: Data) => reference && referenceKey(r.reference) || bill.recurringId && r.recurring_id === bill.recurringId || bill.estimateId && r.estimate_id === bill.estimateId
    const recent = others.filter(r => !apart(r) && Math.abs(daysBetween(bill.date, r.issue_date)) <= RECENT_DAYS)
    return { bill, same: reference ? others.filter(r => referenceKey(r.reference) === reference) : [], recent }
  })
  const ids = [...new Set(compared.flatMap(c => c.recent.map(r => r.id)))]
  const lines = ids.length ? await all(db, 'SELECT invoice_id, quantity_milli AS qty, unit_cents AS unit FROM pt_invoice_lines WHERE invoice_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids)) : []
  const shapes = new Map(ids.map(id => [id, shape(lines.filter(l => l.invoice_id === id) as unknown as Billed['lines'])]))
  return compared.map(({ bill, same, recent }) => ({ sameReference: same.map(named),
    sameQuantityAndRate: recent.filter(r => shapes.get(r.id) === shape(bill.lines)).slice(-RECENT_NAMED).map(named) }))
}

/** What a call answers beside its invoice, when there is anything to say. */
export const answered = ({ sameReference, sameQuantityAndRate }: OtherBills) => ({
  ...(sameReference.length ? { sameReference } : {}),
  ...(sameQuantityAndRate.length ? { sameQuantityAndRate, check: 'A recent bill of this customer has the same quantities and rates: see sameQuantityAndRate. If it is the same work, tell the owner, so that only one of the two is billed.' } : {}),
})

/** The bills an agent called other work than the invoice it was preparing or issuing. A person reads that. */
export const otherWork = (actor: AuditActor, invoiceId: string, named: unknown): Sql[] =>
  actor.kind === 'agent' && Array.isArray(named) && named.length ? [audit(actor, 'invoice.other-work', 'invoice', invoiceId, { separateFrom: named })] : []

/** On the sales page: what else may charge the work of each invoice a person still decides on, to approve, to issue or to void
 *  one that nobody has sent or paid. Afterwards only what an agent called other work stays. */
export async function withOtherBills(db: D1Database, rows: Data[]) {
  const said = new Map<string, string[]>()
  for (const r of await all(db, "SELECT subject_id, detail FROM pt_audit WHERE action = 'invoice.other-work' AND actor_kind = 'agent'"))
    said.set(r.subject_id, [...said.get(r.subject_id) ?? [], ...JSON.parse(r.detail).separateFrom ?? []])
  const open = (r: Data) => r.status !== 'issued' || !r.opening && !r.sent_at && r.open_cents > 0
  const shown = rows.filter(r => r.kind === 'invoice' && r.status !== 'void' && (open(r) || said.has(r.id)))
  const found = await otherBills(db, shown.map(savedBill))
  shown.forEach((r, n) => {
    const otherWork = said.get(r.id) ?? [], { sameReference, sameQuantityAndRate } = found[n]
    const others = open(r) ? { sameReference, sameQuantityAndRate } : { sameReference: sameReference.filter(o => otherWork.includes(o.id)), sameQuantityAndRate: [] }
    if (others.sameReference.length || others.sameQuantityAndRate.length) r.other_bills = { ...others, otherWork }
  })
  return rows
}
