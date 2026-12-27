// Which record holds an entry. Every audit event claims (kind, id) in
// pt_record_revisions in its own batch, so that key makes an entry exact-once
// for good, through any credential, and its audit row says what was recorded.
import type { AuditActor } from '../db'
import { all, audit, guard, one, q, type Sql } from '../db'
import { facts, type Entry } from './shape'

const KIND = 'sales-ledger', CUSTOMER = 'sales-ledger-customer'
export type RecordKind = 'invoice' | 'payment' | 'refund' | 'application'
export type Link = { entry: string; kind: Entry['kind']; record: { kind: RecordKind; id: string }; date: string; due: string; facts: string }

const key = (source: string, id: string) => `${source}:${id}`
const COLUMNS = `json_extract(a.detail,'$.entry') AS entry, json_extract(a.detail,'$.kind') AS kind, json_extract(a.detail,'$.recordKind') AS record_kind,
  json_extract(a.detail,'$.recordId') AS record_id, json_extract(a.detail,'$.recordedOn') AS recorded_on, json_extract(a.detail,'$.entryDate') AS entry_date, json_extract(a.detail,'$.facts') AS facts
  FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision`
const link = (row: Record<string, string>): Link => ({ entry: row.entry, kind: row.kind as Entry['kind'], record: { kind: row.record_kind as RecordKind, id: row.record_id }, date: row.recorded_on, due: row.entry_date, facts: row.facts })

/** The currency an entry was recorded in. The position is that in facts(). */
export const linkCurrency = (l: Link): string => JSON.parse(l.facts)[2]

export async function linkOf(db: D1Database, source: string, id: string): Promise<Link | null> {
  const row = await one<Record<string, string>>(db, `SELECT ${COLUMNS} WHERE r.subject_kind=? AND r.subject_id=?`, KIND, key(source, id))
  return row && link(row)
}

/** Every link of one tool. ';' follows ':' so the range is exactly this source. */
export async function linksOf(db: D1Database, source: string): Promise<Map<string, Link>> {
  const rows = await all<Record<string, string>>(db, `SELECT ${COLUMNS} WHERE r.subject_kind=? AND r.subject_id>=? AND r.subject_id<?`, KIND, source + ':', source + ';')
  return new Map(rows.map(r => [r.entry, link(r)]))
}

const unclaimed = (kind: string, id: string) => guard('NOT EXISTS (SELECT 1 FROM pt_record_revisions WHERE subject_kind=? AND subject_id=?)', kind, id)

/** The claim commits with the record, or neither does. */
export const claim = (actor: AuditActor, source: string, e: Entry, record: Link['record'], day: string, adopted = false): Sql[] => [
  unclaimed(KIND, key(source, e.id)),
  // One record the books already held stands for one entry only.
  ...(adopted ? [guard("NOT EXISTS (SELECT 1 FROM pt_audit WHERE action='sales-ledger.record' AND json_extract(detail,'$.recordId')=?)", record.id)] : []),
  audit(actor, 'sales-ledger.record', KIND, key(source, e.id), { source, entry: e.id, kind: e.kind, recordKind: record.kind, recordId: record.id, entryDate: e.date, recordedOn: day, facts: facts(e), ...(adopted ? { adopted } : {}) })]

/** Whether some entry of any tool already stands for this record. */
export const claimed = (db: D1Database, record: string) =>
  one(db, `SELECT 1 FROM pt_audit WHERE action='sales-ledger.record' AND json_extract(detail,'$.recordId')=? LIMIT 1`, record)

/** Which of these invoices a billing tool made. That tool also sends them and chases payment. `adopted` adds those the
 *  books held first and the tool lists too: their payments come from the tool as well. */
export const toolInvoices = async (db: D1Database, ids: string[], { adopted = false } = {}) => new Set((await all<{ id: string }>(db, `SELECT json_extract(a.detail,'$.recordId') AS id FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision
  WHERE r.subject_kind=? AND json_extract(a.detail,'$.recordKind')='invoice' ${adopted ? '' : "AND json_extract(a.detail,'$.adopted') IS NULL"} AND json_extract(a.detail,'$.recordId') IN (SELECT value FROM json_each(?))`, KIND, JSON.stringify(ids))).map(r => r.id))

/** What this tool already brought back of an invoice's bad debt. The positions are those in facts(). */
export const recovered = async (db: D1Database, source: string, invoice: string) =>
  Number((await one(db, `SELECT COALESCE(SUM(json_extract(json_extract(a.detail,'$.facts'),'$[6]')),0) AS n FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision
    WHERE r.subject_kind=? AND r.subject_id>=? AND r.subject_id<? AND json_extract(a.detail,'$.kind')='recovery' AND json_extract(json_extract(a.detail,'$.facts'),'$[5]')=?`, KIND, source + ':', source + ';', invoice))?.n)

/** A recovery names an invoice entry of the same tool in facts()[5]. Resolve
 *  both entries to Pantry invoice IDs, even when the tool's IDs differ from the numbers. */
export async function recoveryParents(db: D1Database, ids: string[]) {
  if (!ids.length) return new Map<string, string>()
  const rows = await all<{ recovery: string; invoice: string }>(db, `SELECT json_extract(a.detail,'$.recordId') AS recovery, json_extract(i.detail,'$.recordId') AS invoice
    FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision
    JOIN pt_record_revisions p ON p.subject_kind=r.subject_kind AND p.subject_id=json_extract(a.detail,'$.source') || ':' || json_extract(json_extract(a.detail,'$.facts'),'$[5]')
    JOIN pt_audit i ON i.id=p.revision
    WHERE r.subject_kind=? AND json_extract(a.detail,'$.kind')='recovery' AND json_extract(i.detail,'$.kind')='invoice'
      AND json_extract(a.detail,'$.recordId') IN (SELECT value FROM json_each(?))`, KIND, JSON.stringify(ids))
  return new Map(rows.map(r => [r.recovery, r.invoice]))
}

/** SQL for what one of this tool's invoices has lost as bad debt so far: every write-off of it, here or in Pantry, less what
 *  was brought back, and with what was then written off of that. A batch counts it again as it commits. */
export const writtenOff = (source: string, entry: string, record: string) => q(`(WITH back(id) AS (SELECT json_extract(a.detail,'$.recordId') FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision
    WHERE r.subject_kind=? AND r.subject_id>=? AND r.subject_id<? AND json_extract(a.detail,'$.kind')='recovery' AND json_extract(json_extract(a.detail,'$.facts'),'$[5]')=?)
  SELECT COALESCE(SUM(CASE WHEN kind='credit' THEN total_cents ELSE -total_cents END),0) FROM pt_invoices WHERE status='issued' AND void_date IS NULL AND write_off=1
    AND CASE WHEN kind='credit' THEN credit_for=? OR credit_for IN (SELECT id FROM back) ELSE id IN (SELECT id FROM back) END)`, KIND, source + ':', source + ';', entry, record)

export async function customerLink(db: D1Database, source: string, id: string) {
  return (await one(db, `SELECT json_extract(a.detail,'$.contactId') AS contact FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision WHERE r.subject_kind=? AND r.subject_id=?`, CUSTOMER, key(source, id)))?.contact as string | undefined
}
export const customerTaken = (db: D1Database, source: string, contactId: string) =>
  one(db, `SELECT 1 FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision WHERE r.subject_kind=? AND r.subject_id>=? AND r.subject_id<? AND json_extract(a.detail,'$.contactId')=? LIMIT 1`, CUSTOMER, source + ':', source + ';', contactId)
export const linkCustomer = (actor: AuditActor, source: string, id: string, contactId: string) =>
  audit(actor, 'sales-ledger.customer', CUSTOMER, key(source, id), { source, contactId })
