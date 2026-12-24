// Unbilled hours join the customer's next new invoice using its real service
// item's current rate. The claim commits with the draft, so simultaneous
// drafts cannot invoice the same hours twice. Private time notes stay with
// time records rather than becoming immutable customer-facing journal text.
import { requireThat, type Data } from '../core'
import { all, changed, guard, q, type Sql } from '../db'

const waiting = (db: D1Database, customerId: unknown) => all(db, 'SELECT t.*, p.name AS project, i.name AS service, i.description, i.rate_cents, i.active, i.revision AS item_revision FROM pt_time_entries t JOIN pt_time_projects p ON p.id = t.project_id JOIN pt_items i ON i.id = t.item_id WHERE t.customer_id = ? AND t.invoice_id IS NULL ORDER BY t.work_date,t.created_at,t.id', String(customerId ?? ''))
const quantity = (minutes: number) => (Math.round(minutes * 1000 / 60) / 1000).toFixed(3)
const claim = (invoiceId: string, t: Data) => [q('UPDATE pt_time_entries SET invoice_id = ? WHERE id = ? AND revision = ? AND invoice_id IS NULL', invoiceId, t.id, t.revision), changed()]

/** The hours of a customer that no invoice bills yet, without who worked them or their private notes. */
export type WaitingHours = { id: string; revision: string; date: string; project: string; service: string; hours: string; rate: number }
export const waitingHours = async (db: D1Database, customerId: unknown): Promise<WaitingHours[]> => (await waiting(db, customerId))
  .map(t => ({ id: t.id, revision: t.revision, date: t.work_date, project: t.project, service: t.service, hours: String(Number(quantity(t.minutes))), rate: t.rate_cents }))

/** A sale whose own lines already bill these hours takes them, so that no later invoice does. */
export const billedHours = (hours: WaitingHours[]) => (invoiceId: string): Sql[] => hours.flatMap(t => claim(invoiceId, t))

const hoursOf = (db: D1Database, where: string) => all(db, `SELECT c.id AS customerId, c.name AS customer, round(sum(t.minutes) / 60.0, 2) AS hours, CAST(sum(round(t.minutes * i.rate_cents / 60.0)) AS INTEGER) AS atItemRates
  FROM pt_time_entries t JOIN pt_contacts c ON c.id = t.customer_id JOIN pt_items i ON i.id = t.item_id WHERE ${where} GROUP BY c.id ORDER BY c.name`)
/** What each customer has waiting, at the rate of its service items. */
export const hoursNotBilled = (db: D1Database) => hoursOf(db, 't.invoice_id IS NULL')
/** Hours a draft has taken. Nobody owes them until it is issued, and a discarded draft gives them back. */
export const hoursInDrafts = (db: D1Database) => hoursOf(db, "t.invoice_id IN (SELECT id FROM pt_invoices WHERE status IN ('draft', 'approved'))")

export async function invoiceTime(db: D1Database, body: Data) {
  if (body.id || body.kind === 'credit') return { body, claims: (_id: string): Sql[] => [] }
  const entries = await waiting(db, body.customerId)
  for (const t of entries) requireThat(t.active && t.rate_cents > 0, `Set an active billing rate for ${t.service} before invoicing its waiting hours`, 409)
  return { body: { ...body, lines: [...(body.lines ?? []), ...entries.map(t => ({ projectName:t.project,itemId: t.item_id, description: `${t.service} · ${t.project} · ${t.work_date}`, quantity: quantity(t.minutes) }))] },
    claims: (invoiceId: string): Sql[] => entries.flatMap(t => [guard('EXISTS (SELECT 1 FROM pt_items WHERE id = ? AND revision = ? AND active = 1)', t.item_id, t.item_revision), ...claim(invoiceId, t)]) }
}
