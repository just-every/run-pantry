// An agent that restarts, or a replacement connection, has none of its earlier
// idempotency keys. The books themselves say whether money is already recorded.
import { cents, date, optionalText, requireThat, sha256, text, type Data } from './core'
import { all, guard, one, type Sql } from './db'
import { dimensionTags } from './dimensions'
import type { Line } from './journal'
import { COUNT_LATER } from './journal-tax'

/** The ID a form gave its record, and what it sent. The record's audit event keeps both. */
export type FormRecord = { id?: string; request?: string }

/** One form records once. A form gives its record a `requestId` of its own, so the same form sent again is answered
 *  with that record. Two equal payments from two forms are two payments. Without a `requestId` every call records. */
export async function onceByForm(db: D1Database, actor: string, action: string, kind: string, b: Data, record: (form: FormRecord) => Promise<string>): Promise<string> {
  if (b.requestId === undefined) return record({})
  const { requestId, ...sent } = b, id = text(requestId, 'Form request', 36)
  requireThat(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id), 'Form request must be a UUID')
  const request = await sha256(JSON.stringify(sent))
  const recorded = async () => {
    const held = await one(db, "SELECT json_extract(detail, '$.request') AS request FROM pt_audit WHERE actor_email = ? AND subject_kind = ? AND subject_id = ? AND action = ?", actor, kind, id, action)
    requireThat(!held || held.request === request, 'This form already recorded something else. Reload the page to see it before you record more.', 409)
    return !!held
  }
  if (await recorded()) return id
  // Of two copies sent at one moment, the second finds the first one's record.
  try { return await record({ id, request }) } catch (error) { if (await recorded()) return id; throw error }
}

/** Refuses an outside payment the books already hold, and fences a concurrent copy. */
export async function newPayment(db: D1Database, b: Data): Promise<Sql[]> {
  const reference = optionalText(b.reference, 'Reference', 80)
  if (!reference) return []
  const same = `FROM pt_payments WHERE direction = ? AND contact_id = ? AND bank_account_id = ? AND payment_date = ? AND amount_cents = ?
    AND lower(reference) = lower(?) AND reversal_id IS NULL`
  const facts = [String(b.direction ?? ''), String(b.contactId ?? ''), String(b.bankAccountId ?? ''), date(b.date, 'Payment date'), cents(b.amount, 'Amount'), reference]
  const targets = new Set((Array.isArray(b.allocations) ? b.allocations : []).map((a: Data) => a?.targetId))
  const held = await all(db, `SELECT id, (SELECT json_group_array(target_id) FROM pt_allocations a
    WHERE a.source_kind = 'payment' AND a.source_id = pt_payments.id AND a.voided_by IS NULL) AS targets ${same} ORDER BY id`, ...facts)
  for (const payment of held) {
    const applied: string[] = JSON.parse(payment.targets)
    // Equal parts of one transfer may be recorded separately for different invoices.
    const otherPart = targets.size > 0 && applied.length > 0 && !applied.some(id => targets.has(id))
    requireThat(otherPart, `Payment ${payment.id} already records this money: same contact, account, date, amount and reference. Read it before deciding. Give separate money its own reference.`, 409)
  }
  return [guard(`(SELECT COUNT(*) ${same}) = ?`, ...facts, held.length)]
}

/** Refuses a manual entry the books already hold, and fences a concurrent copy. Two equal purchases on one day are
 *  real, so `separateFrom` may name the newest equal entry. A repeat of that call names an older one and is refused. */
export async function newJournal(db: D1Database, day: string, memo: string, lines: Line[], separateFrom?: string): Promise<Sql[]> {
  const same = "FROM pt_journal_entries WHERE entry_date = ? AND memo = ? AND source_kind = 'manual' AND reversed_by_id IS NULL"
  const shape = (rows: (string | number)[][]) => JSON.stringify(rows.map(row => JSON.stringify(row)).sort())
  const wanted = shape(lines.map(l => {
    const tags = dimensionTags(l)
    return [l.accountId, l.debit, l.credit, l.contactId ?? '', tags.className, tags.locationName, tags.projectName]
  }))
  const held = await all(db, `SELECT id, status ${same} ORDER BY created_at, rowid`, day, memo)
  let newest: Data | undefined
  for (const entry of held) {
    const rows = await all(db, 'SELECT account_id, debit_cents, credit_cents, contact_id, class_name, location_name, project_name, tax_code FROM pt_journal_lines WHERE entry_id = ?', entry.id)
    if (shape(rows.map(r => [r.account_id, r.debit_cents, r.credit_cents, r.contact_id ?? '', r.class_name, r.location_name, r.project_name])) === wanted) newest = { ...entry, coded: rows.some(r => r.tax_code) }
  }
  // The same entry sent again with its tax code would book the money twice.
  requireThat(!newest || newest.coded || newest.id === separateFrom || !lines.some(l => l.taxCode),
    `Journal ${newest?.id} (${newest?.status}) already records this entry without its tax code. Do not post the money again. If the tax reports do not count its tax yet, ${COUNT_LATER}`, 409)
  requireThat(!newest || newest.id === separateFrom,
    `Journal ${newest?.id} (${newest?.status}) already records this entry: same date, memo and lines. Read it before deciding. If this is a second, separate purchase, send it again under a new idempotency key with separateFrom set to ${newest?.id}. The memo can stay the same.`, 409)
  requireThat(newest || !separateFrom, 'separateFrom names no equal entry. Leave it out unless Pantry refused this entry and named that journal.', 409)
  return [guard(`(SELECT COUNT(*) ${same}) = ?`, day, memo, held.length)]
}

/** Refuses a refund the books already hold: the same money on the same day, or one still waiting for its outcome.
 *  Equal parts of one credit may go back to different payments when each is named. */
export async function newRefund(db: D1Database, kind: 'credit' | 'payment', sourceId: string, amount: number, day: string, paymentId?: string) {
  const held = await one(db, `SELECT id, status FROM pt_customer_refunds WHERE source_kind = ? AND source_id = ?
    AND (status = 'pending' OR status = 'succeeded' AND amount_cents = ? AND refund_date = ? AND payment_id IS COALESCE(?, payment_id)) ORDER BY status LIMIT 1`, kind, sourceId, amount, day, paymentId ?? null)
  requireThat(!held, `Refund ${held?.id} (${held?.status}) already records money returned from this source. Read it before deciding.`, 409)
}

/** Says which bill already holds a supplier's reference, whatever its capitals. A reversed bill keeps its own. */
export async function heldBill(db: D1Database, vendorId: string, reference: string): Promise<string | null> {
  const held = await one(db, "SELECT id, status FROM pt_bills WHERE vendor_id = ? AND lower(reference) = lower(?) ORDER BY status = 'void' LIMIT 1", vendorId, reference)
  if (!held) return null
  return held.status === 'void' ? `Bill ${held.id} was reversed and keeps this reference. Record the corrected bill with a suffix on the reference, such as -2.`
    : `Bill ${held.id} already records this reference. Do not enter the same bill again under another reference.`
}

/** Refuses a second reversal and names the entry that already holds the first. */
export const newReversal = (journalId: string | null) =>
  requireThat(!journalId, `Journal ${journalId} already records this reversal.`, 409)
