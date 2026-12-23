// An open item written in another currency keeps that amount and the rate the old
// books held it at, beside its book amount. Both belong to the imported invoice
// or bill: they are compared, written and taken out with it.
import type { D1Sql, TargetRow } from '../../modules/import-kit/src/d1/index'

export type ForeignOpen = { currency: string; foreign_cents: number; rate: number; source: string; day: string }
type Database = { prepare: D1Database['prepare'] }
type Row = Record<string, unknown>

const sql = (s: string, ...params: unknown[]): D1Sql => ({ sql: s, params })
const has = (kind: string) => kind === 'invoice' || kind === 'bill'
const FIELDS = 'd.kind, d.target_id, d.currency, d.foreign_cents, r.usd_per_unit AS rate, r.source, r.rate_date AS day FROM pt_currency_documents d JOIN pt_currency_rates r ON r.id = d.issue_rate_id'
const shape = (r: Row): ForeignOpen => ({ currency: String(r.currency), foreign_cents: Number(r.foreign_cents), rate: Number(r.rate), source: String(r.source), day: String(r.day) })

/** Every recorded foreign amount, by `kind:id`. */
export async function foreignOpens(db: Database): Promise<Map<string, ForeignOpen>> {
  const rows = (await db.prepare(`SELECT ${FIELDS}`).all<Row>()).results
  return new Map(rows.map(r => [`${r.kind}:${r.target_id}`, shape(r)]))
}
export async function foreignOpen(db: Database, kind: string, id: string): Promise<{ foreign?: ForeignOpen }> {
  const r = has(kind) ? await db.prepare(`SELECT ${FIELDS} WHERE d.kind = ? AND d.target_id = ?`).bind(kind, id).first<Row>() : null
  return r ? { foreign: shape(r) } : {}
}

export function matchesForeign(kind: string, id: string, foreign?: ForeignOpen): D1Sql[] {
  if (!has(kind)) return []
  if (!foreign) return [sql('NOT EXISTS (SELECT 1 FROM pt_currency_documents WHERE kind = ? AND target_id = ?)', kind, id)]
  return [sql('EXISTS (SELECT 1 FROM pt_currency_documents d JOIN pt_currency_rates r ON r.id = d.issue_rate_id WHERE d.kind = ? AND d.target_id = ? AND d.currency = ? AND d.foreign_cents = ? AND r.usd_per_unit = ? AND r.source = ? AND r.rate_date = ?)',
    kind, id, foreign.currency, foreign.foreign_cents, foreign.rate, foreign.source, foreign.day)]
}

const rateId = (id: string) => `${id}-rate`
export const removeForeign = (kind: string, id: string): D1Sql[] => has(kind) ? [
  sql('DELETE FROM pt_currency_documents WHERE kind = ? AND target_id = ?', kind, id),
  sql('DELETE FROM pt_currency_rates WHERE id = ?', rateId(id)),
] : []

export function writeForeign(row: TargetRow): D1Sql[] {
  const v = row.value as Row & { foreign?: ForeignOpen }, id = row.targetId
  if (!v.foreign) return removeForeign(row.targetKind, id)
  const { currency, foreign_cents, rate, source, day } = v.foreign
  return [...removeForeign(row.targetKind, id),
    sql("INSERT INTO pt_currency_rates (id, currency, rate_date, usd_per_unit, source, override_reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, '', ?, ?)", rateId(id), currency, day, rate, source, v.prepared_by, v.created_at),
    sql('INSERT INTO pt_currency_documents (id, kind, target_id, contact_id, currency, foreign_cents, home_cents, issue_rate_id, native_revision, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      `${id}-foreign`, row.targetKind, id, v.customer_id ?? v.vendor_id, currency, foreign_cents, v.total_cents, rateId(id), row.revision, v.prepared_by, v.created_at)]
}
