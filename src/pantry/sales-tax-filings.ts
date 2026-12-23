import { authority, who } from './access'
import { basisOf, type Basis } from './basis'
import type { Command, Context } from './context'
import { date, requireThat, text, uid } from './core'
import { all, audit, changed, guard, one, q, run, type Sql } from './db'
import { businessDay, sendingSettings } from './delivery'
import { documentStatements } from './documents'
import { salesTaxFilingLiabilities } from './sales-tax'
import { STATES } from './states'

type Filing = {
  id: string
  state: string
  period_start: string
  period_end: string
  due_date: string
  basis: Basis
  revision: string
  filed_on: string | null
  document_id: string | null
  remittance_id: string | null
  filed_liability_cents: number | null
}

type Remittance = { id: string; number: number; entry_date: string; memo: string }

const todayFor = async (db: D1Database) => businessDay((await sendingSettings(db)).time_zone)
const STATE_CODE = 'EXISTS (SELECT 1 FROM pt_tax_codes WHERE state = ?)'
const BOOKS_REVISION = '(SELECT COALESCE(MAX(rowid), 0) FROM pt_audit)'
const MAX_PDF_BYTES = 5_000_000

function filingDate(value: unknown, label: string) {
  const day = text(value, label, 10)
  requireThat(Number.isFinite(Date.parse(day + 'T00:00:00Z')), `${label} must be a real date (YYYY-MM-DD)`)
  return date(day, label)
}

function canManage(c: Context) {
  return c.actor.kind === 'person' && ['owner', 'accountant'].includes(c.actor.role)
}

async function filing(db: D1Database, id: string) {
  const row = await one<Filing>(db, 'SELECT * FROM pt_sales_tax_filings WHERE id = ?', id)
  requireThat(row, 'Filing period not found', 404)
  return row
}

const liability = async (db: D1Database, row: Filing) =>
  (await salesTaxFilingLiabilities(db, [row])).get(row.id) ?? 0

// A remittance is a posted, unreversed payment out of a bank or card account
// against this state's tax liability accounts. Shared accounts are supported:
// the accountant selects the exact journal, and it can only be linked once.
function remittanceQuery(row: Filing, owed: number, through: string, id: string | null = null) {
  return q(`SELECT e.id, e.number, e.entry_date, e.memo FROM pt_journal_entries e
    JOIN pt_journal_lines l ON l.entry_id = e.id
    JOIN pt_accounts a ON a.id = l.account_id
    WHERE e.status = 'posted' AND e.reverses_id IS NULL AND e.reversed_by_id IS NULL
      AND e.entry_date BETWEEN ? AND ?
      AND (? IS NULL OR e.id = ?)
      AND NOT EXISTS (SELECT 1 FROM pt_sales_tax_filings f WHERE f.remittance_id = e.id)
    GROUP BY e.id
    HAVING SUM(l.debit_cents) = ?
      AND SUM(CASE WHEN l.tax_code IS NULL AND a.id IN (SELECT account_id FROM pt_tax_codes WHERE state = ?) THEN l.debit_cents ELSE 0 END) = ?
      AND SUM(CASE WHEN a.subtype = 'bank' THEN l.credit_cents ELSE 0 END) = ?
    ORDER BY e.entry_date DESC, e.number DESC`, row.period_start, through, id, id, owed, row.state, owed, owed)
}

export async function salesTaxCalendar(c: Context) {
  const [rows, states, today] = await Promise.all([
    all<Filing & { document_name: string | null; remittance_number: number | null; remittance_reversed: string | null }>(c.db,
      `SELECT f.*, d.name AS document_name, e.number AS remittance_number, e.reversed_by_id AS remittance_reversed
       FROM pt_sales_tax_filings f
       LEFT JOIN pt_documents d ON d.id = f.document_id
       LEFT JOIN pt_journal_entries e ON e.id = f.remittance_id
       ORDER BY f.filed_on IS NOT NULL, f.due_date, f.state, f.period_start`),
    all<{ state: string }>(c.db, "SELECT DISTINCT state FROM pt_tax_codes WHERE state <> '' ORDER BY state"),
    todayFor(c.db),
  ])
  const totals = await salesTaxFilingLiabilities(c.db, rows.filter(row => !row.filed_on))
  const periods = rows.map(row => {
    const owed = row.filed_liability_cents ?? totals.get(row.id) ?? 0
    const status = row.filed_on ? 'filed' : row.due_date < today ? 'overdue' : row.due_date === today ? 'due' : 'upcoming'
    return { ...row, owed, status }
  })
  return { today, periods, states: states.map(s => s.state), canManage: canManage(c) }
}

export async function salesTaxRemittances(c: Context, id: string) {
  requireThat(canManage(c), 'Only the owner or an accountant can record a return', 403)
  const row = await filing(c.db, id), today = await todayFor(c.db)
  requireThat(!row.filed_on, 'This return is already recorded', 409)
  const owed = await liability(c.db, row)
  if (owed <= 0) return { owed, remittances: [] }
  const query = remittanceQuery(row, owed, today)
  return { owed, remittances: await all<Remittance>(c.db, query.sql, ...query.params) }
}

const saveDeadline: Command = { need: 'record', async run(c, b) {
  requireThat(canManage(c), 'Only the owner or an accountant can set deadlines', 403)
  const due = filingDate(b.dueDate, 'Due date')
  const current = b.id ? await filing(c.db, text(b.id, 'Filing period')) : null
  if (current) requireThat(!current.filed_on && current.revision === b.revision, 'This filing period changed; reload the calendar', 409)
  const id = current?.id ?? uid(), revision = uid()
  const state = text(b.state ?? current?.state, 'State', 2).toUpperCase()
  const from = filingDate(b.from ?? current?.period_start, 'Period start')
  const to = filingDate(b.to ?? current?.period_end, 'Period end')
  const basis = basisOf(text(b.basis, 'Filing basis', 7))
  requireThat(STATES.includes(state) && await one(c.db, 'SELECT 1 FROM pt_tax_codes WHERE state = ? LIMIT 1', state), 'Choose a state with a sales tax code')
  requireThat(from <= to && to <= due, 'Period start, period end and due date must be in order')
  const overlaps = q('SELECT 1 FROM pt_sales_tax_filings WHERE state = ? AND period_start <= ? AND period_end >= ? AND id <> ?', state, to, from, id)
  requireThat(!await one(c.db, overlaps.sql, ...overlaps.params), 'This state already has a filing period covering those dates', 409)
  const statements: Sql[] = [authority(c.actor, 'record'), guard(STATE_CODE, state), guard(`NOT EXISTS (${overlaps.sql})`, ...overlaps.params)]
  if (current) {
    statements.push(q(`UPDATE pt_sales_tax_filings SET state = ?, period_start = ?, period_end = ?, due_date = ?, basis = ?, revision = ?
      WHERE id = ? AND revision = ? AND filed_on IS NULL`, state, from, to, due, basis, revision, id, b.revision), changed())
  } else {
    statements.push(q('INSERT INTO pt_sales_tax_filings (id, state, period_start, period_end, due_date, basis, revision) VALUES (?, ?, ?, ?, ?, ?, ?)', id, state, from, to, due, basis, revision))
  }
  statements.push(audit(who(c.actor), 'sales-tax.deadline', 'sales-tax-filing', id, { state, from, to, due, basis, revision }))
  await run(c.db, statements)
  return filing(c.db, id)
} }

const recordReturn: Command = { need: 'record', async run(c, b) {
  requireThat(canManage(c), 'Only the owner or an accountant can record a return', 403)
  const row = await filing(c.db, text(b.id, 'Filing period'))
  requireThat(!row.filed_on && row.revision === b.revision, 'This filing period changed; reload the calendar', 409)
  const filedOn = filingDate(b.filedOn, 'Date filed'), today = await todayFor(c.db)
  requireThat(filedOn >= row.period_end && filedOn <= today, 'Date filed must be between the period end and today')
  requireThat(await one(c.db, 'SELECT 1 FROM pt_tax_codes WHERE state = ? LIMIT 1', row.state), 'Add a sales tax code for this state or correct the filing period', 409)
  const name = text(b.name, 'PDF filename', 200)
  const encoded = text(b.base64, 'Return PDF', 4 * Math.ceil(MAX_PDF_BYTES / 3))
  let bytes: Uint8Array
  try { bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0)) } catch { requireThat(false, 'Return PDF is not valid base64') }
  requireThat(bytes.length <= MAX_PDF_BYTES, 'Return PDF must be 5 MB or less')
  requireThat(new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-', 'Choose a PDF for the filed return')
  // The report reads several sources. An audited change during those reads
  // or before the write invalidates their use as a single filed amount.
  const books = (await one(c.db, `SELECT ${BOOKS_REVISION} AS revision`))!.revision
  const owed = await liability(c.db, row)
  requireThat(b.expectedOwed === owed, 'The liability changed. Reopen the return to review the current amount.', 409)
  const remittanceId = owed > 0 ? text(b.remittanceId, 'Posted remittance') : null
  requireThat(remittanceId || !b.remittanceId, 'This return has no positive liability to remit')
  const statements: Sql[] = [authority(c.actor, 'record'), guard(STATE_CODE, row.state), guard(`${BOOKS_REVISION} = ?`, books)]
  if (remittanceId) {
    const query = remittanceQuery(row, owed, today, remittanceId)
    requireThat(await one(c.db, query.sql, ...query.params), 'Choose an unused, posted remittance matching this state and period liability', 409)
    statements.push(guard(`EXISTS (${query.sql})`, ...query.params))
  }
  const pdf = await documentStatements(c.actor.email, { name, mediaType: 'application/pdf', bytes, linkedKind: 'sales-tax-filing', linkedId: row.id })
  const revision = uid()
  await run(c.db, [
    ...statements, ...pdf.statements,
    q(`UPDATE pt_sales_tax_filings SET filed_on = ?, document_id = ?, remittance_id = ?, filed_liability_cents = ?, revision = ?
       WHERE id = ? AND revision = ? AND filed_on IS NULL`, filedOn, pdf.id, remittanceId, owed, revision, row.id, b.revision),
    changed(),
    audit(who(c.actor), 'sales-tax.return', 'sales-tax-filing', row.id, { filedOn, documentId: pdf.id, remittanceId, owed, revision }),
  ])
  return filing(c.db, row.id)
} }

export const salesTaxFilingCommands: Record<string, Command> = {
  'sales-tax.save-deadline': saveDeadline,
  'sales-tax.record-return': recordReturn,
}
