// Import-kit target adapter: each imported entity is one native Pantry row (the
// cutover is its record, its draft opening entry and that entry's lines). The
// snapshot predicate compares every native column, so any edit after import,
// such as posting the opening entry at sign-off, is a conflict the kit refuses
// to undo.
import { importedInvoiceDocument } from '../invoice-import-documents'
import type { D1Sql, D1TargetAdapter, TargetRow } from '../../modules/import-kit/src/d1/index'
import { foreignOpen, foreignOpens, matchesForeign, removeForeign, writeForeign } from './target-foreign'

const sql = (s: string, ...params: unknown[]): D1Sql => ({ sql: s, params })
type Database = Parameters<D1TargetAdapter['read']>[0]

/** `defaults`: columns added since the first imports. They are named only when an import sets them, so older staged records still compare equal. */
type Kind = { table: string; columns: string[]; defaults?: Record<string, unknown> }
const KINDS: Record<string, Kind> = {
  // Kind names avoid the kit's login-access words: these are ledger accounts and trading parties.
  chart: { table: 'pt_accounts', columns: ['code', 'name', 'type', 'subtype', 'description', 'active'] },
  counterparty: { table: 'pt_contacts', columns: ['kind', 'name', 'email', 'terms_days', 'external_ref', 'active'],
    defaults: { phone: '', address: '', billing_address: '', contacts_json: '[]', reminder_days: null, payment_receipts_on: 1 } },
  item: { table: 'pt_items', columns: ['name', 'kind', 'sku', 'description', 'rate_cents', 'income_account_id', 'tax_category', 'tax_code', 'active', 'created_at'] },
  'spreadsheet-key': { table: 'pt_spreadsheet_keys', columns: ['dataset', 'external_id', 'name'] },
  bank: { table: 'pt_bank_accounts', columns: ['name', 'account_id', 'institution', 'number_last4', 'routing', 'opening_date', 'opening_cents'] },
  invoice: { table: 'pt_invoices', columns: ['kind', 'number', 'customer_id', 'issue_date', 'due_date', 'status', 'memo', 'credit_for', 'subtotal_cents', 'tax_cents', 'total_cents', 'opening', 'journal_id', 'prepared_by', 'approved_by', 'approved_revision', 'issued_by', 'created_at'] },
  bill: { table: 'pt_bills', columns: ['vendor_id', 'reference', 'bill_date', 'due_date', 'status', 'memo', 'total_cents', 'opening', 'evidence_waived', 'journal_id', 'prepared_by', 'created_at'] },
  history: { table: 'pt_history_lines', columns: ['cutover_id', 'account', 'txn_date', 'txn_type', 'num', 'name', 'memo', 'split', 'amount_cents', 'source_row'] },
}
const CREDIT = ['vendor_id', 'reference', 'credit_date', 'amount_cents', 'account_id', 'journal_id', 'created_by', 'created_at']
const CUTOVER = ['source', 'cutover_date', 'opening_entry_id', 'summary', 'status', 'accepted_by', 'accepted_at']
const ENTRY = ['id', 'number', 'entry_date', 'memo', 'source_kind', 'source_id', 'status', 'prepared_by', 'prepared_kind', 'proposal_id', 'document_id', 'posted_by', 'posted_at', 'reverses_id', 'reversed_by_id', 'created_at']
const LINE = ['line_no', 'account_id', 'debit_cents', 'credit_cents', 'memo', 'contact_id','class_name','location_name','project_name']

const pick = (row: Record<string, unknown>, columns: string[]) => Object.fromEntries(columns.map(c => [c, row[c] ?? null]))
/** A row's own values, with the later columns only where they differ from their defaults. */
const owned = (row: Record<string, unknown>, k: Kind) => ({ ...pick(row, k.columns), ...Object.fromEntries(Object.entries(k.defaults ?? {}).filter(([c, v]) => (row[c] ?? null) !== v).map(([c]) => [c, row[c]])) })
const every = (k: Kind) => [...k.columns, ...Object.keys(k.defaults ?? {})]
const filled = (value: Record<string, unknown>, k: Kind) => ({ ...k.defaults, ...value })
const same = (columns: string[], value: Record<string, unknown>) => ({ where: columns.map(c => `${c} IS ?`).join(' AND '), params: columns.map(c => value[c] ?? null) })

async function readCutover(db: Database, destination: string, id: string): Promise<TargetRow | undefined> {
  const c = await db.prepare('SELECT * FROM pt_cutovers WHERE id = ?').bind(id).first<Record<string, unknown>>()
  if (!c) return undefined
  const e = (await db.prepare('SELECT * FROM pt_journal_entries WHERE id = ?').bind(c.opening_entry_id).first<Record<string, unknown>>())!
  const lines = (await db.prepare('SELECT * FROM pt_journal_lines WHERE entry_id = ? ORDER BY line_no').bind(e.id).all<Record<string, unknown>>()).results
  return { destination, targetKind: 'cutover', targetId: id, revision: String(c.revision), value: { cutover: pick(c, CUTOVER), entry: pick(e, ENTRY), lines: lines.map(l => pick(l, LINE)) } as any }
}

/** The cutover snapshot as separate predicates (D1 binds at most 100 values per statement). */
function cutoverParts(row: TargetRow | null, id: string): D1Sql[] {
  if (!row) return [sql("NOT EXISTS (SELECT 1 FROM pt_cutovers WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM pt_journal_entries WHERE id = ? || '-entry')", id, id)]
  const v = row.value as any, c = same(CUTOVER, v.cutover), e = same(ENTRY, v.entry)
  return [
    sql(`EXISTS (SELECT 1 FROM pt_cutovers WHERE id = ? AND revision = ? AND ${c.where})`, id, row.revision, ...c.params),
    sql(`EXISTS (SELECT 1 FROM pt_journal_entries WHERE ${e.where})`, ...e.params),
    sql('(SELECT COUNT(*) FROM pt_journal_lines WHERE entry_id = ?) = ?', v.entry.id, v.lines.length),
    ...v.lines.map((l: any) => { const m = same(LINE, l); return sql(`EXISTS (SELECT 1 FROM pt_journal_lines WHERE entry_id = ? AND ${m.where})`, v.entry.id, ...m.params) }),
  ]
}
/** A vendor credit is its record, a draft entry of its own and that entry's two lines. pt_vendor_credits keeps no revision, so the entry's stands for all three. */
async function readCredit(db: Database, destination: string, id: string): Promise<TargetRow | undefined> {
  const c = await db.prepare('SELECT * FROM pt_vendor_credits WHERE id = ?').bind(id).first<Record<string, unknown>>()
  if (!c) return undefined
  const e = (await db.prepare('SELECT * FROM pt_journal_entries WHERE id = ?').bind(c.journal_id).first<Record<string, unknown>>())!
  const lines = (await db.prepare('SELECT * FROM pt_journal_lines WHERE entry_id = ? ORDER BY line_no').bind(e.id).all<Record<string, unknown>>()).results
  return { destination, targetKind: 'vendor-credit', targetId: id, revision: String(e.revision), value: { credit: pick(c, CREDIT), entry: pick(e, ENTRY), lines: lines.map(l => pick(l, LINE)) } as any }
}
function creditParts(row: TargetRow | null, id: string): D1Sql[] {
  if (!row) return [sql("NOT EXISTS (SELECT 1 FROM pt_vendor_credits WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM pt_journal_entries WHERE id = ? || '-entry')", id, id)]
  const v = row.value as any, c = same(CREDIT, v.credit), e = same(ENTRY, v.entry)
  return [
    sql(`EXISTS (SELECT 1 FROM pt_vendor_credits WHERE id = ? AND ${c.where})`, id, ...c.params),
    sql(`EXISTS (SELECT 1 FROM pt_journal_entries WHERE revision = ? AND ${e.where})`, row.revision, ...e.params),
    sql('(SELECT COUNT(*) FROM pt_journal_lines WHERE entry_id = ?) = ?', v.entry.id, v.lines.length),
    ...v.lines.map((l: any) => { const m = same(LINE, l); return sql(`EXISTS (SELECT 1 FROM pt_journal_lines WHERE entry_id = ? AND ${m.where})`, v.entry.id, ...m.params) }),
  ]
}
const writeEntry = (v: any, revision: string): D1Sql[] => [
  sql('DELETE FROM pt_journal_lines WHERE entry_id = ?', v.entry.id),
  sql(`INSERT INTO pt_journal_entries (${ENTRY.join(', ')}, revision) VALUES (${ENTRY.map(() => '?').join(', ')}, ?) ON CONFLICT(id) DO UPDATE SET ${ENTRY.filter(c => c !== 'id').map(c => `${c} = excluded.${c}`).join(', ')}, revision = excluded.revision`, ...ENTRY.map(c => v.entry[c] ?? null), revision),
  ...v.lines.map((l: any) => sql(`INSERT INTO pt_journal_lines (id, entry_id, ${LINE.join(', ')}) VALUES (?, ?, ${LINE.map(() => '?').join(', ')})`, `${v.entry.id}-${l.line_no}`, v.entry.id, ...LINE.map(c => l[c] ?? (c.endsWith('_name') ? '' : null)))),
]
const conjunction = (parts: D1Sql[]): D1Sql => ({ sql: parts.map(p => `(${p.sql})`).join(' AND '), params: parts.flatMap(p => p.params ?? []) })

/** A source's native adapter. Prefixes bound its inventory; a reviewed generic
 * spreadsheet may also update an explicitly matched existing native id. */
export function targetsFor(prefix: string): D1TargetAdapter {
  const IMPORTED = `id LIKE '${prefix}-%'`
  const kinds = Object.entries(KINDS).filter(([kind]) => prefix === 'sheet' || !['item', 'spreadsheet-key'].includes(kind))
  return {
    async read(db, destination, kind, id) {
      if (kind === 'cutover') return readCutover(db, destination, id)
      if (kind === 'vendor-credit') return readCredit(db, destination, id)
      const k = KINDS[kind]
      const r = await db.prepare(`SELECT * FROM ${k.table} WHERE id = ?`).bind(id).first<Record<string, unknown>>()
      return r ? { destination, targetKind: kind, targetId: id, revision: String(r.revision), value: { ...owned(r, k), ...await foreignOpen(db as D1Database, kind, id) } as any } : undefined
    },
    matches(row, _destination, kind, id) {
      if (kind === 'cutover') return conjunction(cutoverParts(row, id))
      if (kind === 'vendor-credit') return conjunction(creditParts(row, id))
      const k = KINDS[kind]
      if (!row) return sql(`NOT EXISTS (SELECT 1 FROM ${k.table} WHERE id = ?)`, id)
      const m = same(every(k), filled(row.value as any, k))
      return conjunction([sql(`EXISTS (SELECT 1 FROM ${k.table} WHERE id = ? AND revision = ? AND ${m.where})`, id, row.revision, ...m.params), ...matchesForeign(kind, id, (row.value as any).foreign)])
    },
    matchesParts(row, destination, kind, id) {
      return kind === 'cutover' ? cutoverParts(row, id) : kind === 'vendor-credit' ? creditParts(row, id) : [this.matches(row, destination, kind, id)]
    },
    write(row) {
      const v = row.value as any
      if (row.targetKind === 'cutover') {
        return [
          ...writeEntry(v, row.revision),
          sql(`INSERT INTO pt_cutovers (id, ${CUTOVER.join(', ')}, revision) VALUES (?, ${CUTOVER.map(() => '?').join(', ')}, ?) ON CONFLICT(id) DO UPDATE SET ${CUTOVER.map(c => `${c} = excluded.${c}`).join(', ')}, revision = excluded.revision`, row.targetId, ...CUTOVER.map(c => v.cutover[c] ?? null), row.revision),
        ]
      }
      if (row.targetKind === 'vendor-credit') return [...writeEntry(v, row.revision),
        sql(`INSERT INTO pt_vendor_credits (id, ${CREDIT.join(', ')}) VALUES (?, ${CREDIT.map(() => '?').join(', ')}) ON CONFLICT(id) DO UPDATE SET ${CREDIT.map(c => `${c} = excluded.${c}`).join(', ')}`, row.targetId, ...CREDIT.map(c => v.credit[c] ?? null))]
      const k = KINDS[row.targetKind], columns = every(k), values = filled(v, k) as Record<string, unknown>
      return [sql(`INSERT INTO ${k.table} (id, ${columns.join(', ')}, revision) VALUES (?, ${columns.map(() => '?').join(', ')}, ?) ON CONFLICT(id) DO UPDATE SET ${columns.map(c => `${c} = excluded.${c}`).join(', ')}, revision = excluded.revision`, row.targetId, ...columns.map(c => values[c] ?? null), row.revision), ...(k === KINDS.invoice || k === KINDS.bill ? writeForeign(row) : []), ...(row.targetKind === 'invoice' ? [...(prefix === 'sheet' ? [sql("DELETE FROM pt_invoice_documents WHERE invoice_id = ? AND basis = 'import'", row.targetId)] : []), ...importedInvoiceDocument(row.targetId)] : [])]
    },
    remove(_destination, kind, id) {
      if (kind === 'cutover') return [
        sql('DELETE FROM pt_cutovers WHERE id = ?', id),
        sql("DELETE FROM pt_journal_lines WHERE entry_id = ? || '-entry'", id),
        sql("DELETE FROM pt_journal_entries WHERE id = ? || '-entry'", id),
      ]
      if (kind === 'vendor-credit') return [
        sql('DELETE FROM pt_vendor_credits WHERE id = ?', id),
        sql("DELETE FROM pt_journal_lines WHERE entry_id = ? || '-entry'", id),
        sql("DELETE FROM pt_journal_entries WHERE id = ? || '-entry'", id),
      ]
      return [...(kind === 'invoice' ? [sql("DELETE FROM pt_invoice_documents WHERE invoice_id = ? AND basis = 'import'", id)] : []), ...removeForeign(kind, id), sql(`DELETE FROM ${KINDS[kind].table} WHERE id = ?`, id)]
    },
    async list(db, destination) {
      const rows: TargetRow[] = [], opens = await foreignOpens(db as D1Database)
      for (const [kind, k] of kinds) {
        const found = (await db.prepare(`SELECT * FROM ${k.table} WHERE ${IMPORTED}`).all<Record<string, unknown>>()).results
        rows.push(...found.map(r => ({ destination, targetKind: kind, targetId: String(r.id), revision: String(r.revision), value: { ...owned(r, k), ...(opens.has(`${kind}:${r.id}`) ? { foreign: opens.get(`${kind}:${r.id}`) } : {}) } as any })))
      }
      for (const c of (await db.prepare(`SELECT id FROM pt_cutovers WHERE ${IMPORTED}`).all<{ id: string }>()).results) rows.push((await readCutover(db, destination, c.id))!)
      for (const c of (await db.prepare(`SELECT id FROM pt_vendor_credits WHERE ${IMPORTED}`).all<{ id: string }>()).results) rows.push((await readCredit(db, destination, c.id))!)
      return rows
    },
    matchesCount(count) {
      return sql(`(${[...kinds.map(([, k]) => `(SELECT COUNT(*) FROM ${k.table} WHERE ${IMPORTED})`), `(SELECT COUNT(*) FROM pt_cutovers WHERE ${IMPORTED})`, `(SELECT COUNT(*) FROM pt_vendor_credits WHERE ${IMPORTED})`].join(' + ')}) = ?`, count)
    },
  }
}
