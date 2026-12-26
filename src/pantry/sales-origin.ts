// The invoice memo is also read by payout matching. Keep its words and payment
// reference intact, but save the fields separately for replay.
import { digest } from '../modules/agent-door/execution.ts'
import { who } from './access'
import type { Context } from './context'
import { requireThat, sha256, type Data } from './core'
import { all, audit } from './db'

export type Origin = { seller: string | null; kind: 'sale' | 'refund'; sourceId: string; paymentReference: string | null; saleNumber?: string; saleId?: string }

export function originOf(seller: string | undefined, r: Data): Origin {
  return { seller: seller ?? null, kind: r.kind, sourceId: r.id, paymentReference: r.payment?.reference || null,
    ...(r.kind === 'refund' && { saleNumber: r.saleNumber, ...(r.saleId !== undefined && { saleId: r.saleId }) }) }
}

export function shopMemo(o: Origin, reason?: string) {
  return `${o.seller ?? 'shop'} ${o.kind} ${o.sourceId}${o.paymentReference ? ` · payment ${o.paymentReference}` : ''}${reason ? ` · ${reason}` : ''}`.slice(0, 1000)
}

// The audit primary key prevents issuing the same shop record under another
// number. Its subject is the Pantry ID, so the reverse lookup is indexed too.
export async function originKey(o: Origin) {
  return 'shop:' + await sha256(JSON.stringify([o.seller, o.kind, o.sourceId]))
}

export function recordOrigin(c: Context, key: string, id: string, origin: Origin) {
  const event = audit(who(c.actor), 'sales.record', 'shop-record', id, { origin })
  event.auditEvent!.id = key
  return event
}

// The old memo lost outer whitespace and did not escape separators. Even
// "North sale A" cannot prove the seller or ID. Only a matching issuing
// request with one possible record for that number proves the original.
async function onOriginalPage(row: Data, b: Data, records: Data[], pages: Map<string, Promise<string>>) {
  if (row.tool !== 'pantry.sales.record' || !row.digest) return null
  const kind = row.kind === 'invoice' ? 'sale' : 'refund'
  const matching = records.filter(r => r.number.trim() === row.number && r.kind === kind)
  if (matching.length !== 1) return null
  if (!pages.has(row.operation)) pages.set(row.operation, digest({
    name: row.tool, arguments: { ...b, idempotency_key: row.request_id },
    ...(row.client_id === null ? {} : { client_id: row.client_id }),
  }))
  return await pages.get(row.operation) === row.digest ? originOf(b.sales.seller, matching[0]) : null
}

// A later page can use a successful verification while both receipts live.
// Only direct digest matches carry this mark. Never extend the proof by
// replaying a replay, trust pre-fix "existing" rows, or backfill the books.
async function verifiedRepeats(db: D1Database, ids: string[]) {
  if (!ids.length) return new Map<string, Origin>()
  const proofs = await all(db, `SELECT DISTINCT e.value AS proof
    FROM agent_door_calls c JOIN agent_door_audit d ON d.id=c.decision_id AND d.agent=c.agent
    JOIN json_each(c.outcome, '$.result.existing') e
    WHERE c.state='done' AND c.expires_at > unixepoch()*1000 AND json_extract(d.row,'$.tool')='pantry.sales.record'
      AND json_extract(e.value,'$.verifiedFrom')='originalPage'
      AND json_extract(e.value,'$.id') IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))
  return new Map<string, Origin>(proofs.map(({ proof }) => {
    const item = JSON.parse(proof)
    return [item.id, item]
  }))
}

export type ShopLine = { description: string; accountId: string; net: number; taxCode: string; tax: number }

// Origin evidence identifies the shop record. The issued document holds the
// booked details, even on older installations with no structured shop audit.
async function bookedLines(db: D1Database, ids: string[]) {
  const byInvoice = new Map<string, ShopLine[]>(ids.map(id => [id, []]))
  if (!ids.length) return byInvoice
  const lines = await all<ShopLine & { invoice_id: string }>(db, `SELECT invoice_id, description, account_id AS accountId,
      amount_cents AS net, tax_code AS taxCode, tax_cents AS tax
    FROM pt_invoice_lines WHERE invoice_id IN (SELECT value FROM json_each(?)) ORDER BY invoice_id, line_no`, JSON.stringify(ids))
  for (const line of lines) byInvoice.get(line.invoice_id)!.push(line)
  return byInvoice
}

export async function shopInvoices(db: D1Database, b: Data, records: Data[]) {
  const numbers = [...new Set(records.flatMap(r => [r.number, r.saleNumber]).filter(Boolean))]
  const rows = await all(db, `SELECT i.*, a.detail AS shop_detail, d.id AS operation, json_extract(d.row, '$.tool') AS tool,
      json_extract(d.row, '$.client_id') AS client_id, c.key AS request_id, c.digest,
      (SELECT COALESCE(SUM(total_cents), 0) FROM pt_invoices x WHERE x.kind = 'credit' AND x.credit_for = i.id AND x.status = 'issued' AND x.void_date IS NULL) AS credited
    FROM pt_invoices i
    LEFT JOIN pt_record_revisions v ON v.subject_kind='shop-record' AND v.subject_id=i.id
    LEFT JOIN pt_audit a ON a.id=v.revision
    LEFT JOIN pt_audit issued ON v.revision IS NULL AND issued.actor_email=i.issued_by AND issued.subject_kind=i.kind AND issued.subject_id=i.id AND issued.action=i.kind || '.issue'
    LEFT JOIN agent_door_audit d ON d.id=json_extract(issued.detail,'$.business.operation')
    LEFT JOIN agent_door_calls c ON c.agent=d.agent AND c.key=json_extract(d.row,'$.idempotency_key') AND c.decision_id=d.id AND c.state='done' AND c.expires_at > unixepoch()*1000
    WHERE i.number IN (SELECT value FROM json_each(?))`, JSON.stringify(numbers))
  const submitted = new Set(records.map(r => r.number))
  const lines = await bookedLines(db, rows.filter(r => submitted.has(r.number)).map(r => r.id))
  const pages = new Map<string, Promise<string>>()
  const originals = await Promise.all(rows.map(record => onOriginalPage(record, b, records, pages)))
  const verified = await verifiedRepeats(db, rows.filter((r, i) => r.tool === 'pantry.sales.record' && r.digest && !originals[i]).map(r => r.id))
  return Promise.all(rows.map(async (record, i) => {
    const { shop_detail, operation, tool, client_id, request_id, digest, ...row } = record
    const origin: Origin | null = shop_detail ? JSON.parse(shop_detail).origin : originals[i] ?? verified.get(row.id) ?? null
    return { row, lines: lines.get(row.id) ?? [], origin, originalPage: !!originals[i], key: origin && await originKey(origin) }
  }))
}

// A memo can rule out another issuance even when it cannot prove a repeat.
// Match the whole possible ID boundary, including a trimmed final field.
// Scope this to actual shop issues, never a manually written lookalike.
export async function shopClaims(db: D1Database, page: { key: string; origin: Origin }[], rows: Awaited<ReturnType<typeof shopInvoices>>) {
  const wanted = new Map(page.map(r => [r.key, r.origin]))
  const known = new Set<string>()
  for (const { row, key, origin } of rows) {
    if (key && origin) {
      known.add(row.id)
      wanted.set(key, origin)
    }
  }
  const claims = await all(db, 'SELECT id, subject_id FROM pt_audit WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify([...wanted.keys()]))
  const claimed = new Map<string, string | null>(claims.map(r => [r.id, r.subject_id]))
  // Two possible documents leave no unique parent, even for an exact page.
  function claim(key: string, id: string | null) {
    claimed.set(key, claimed.has(key) && claimed.get(key) !== id ? null : id)
  }
  for (const { row, key } of rows) if (key) claim(key, row.id)
  const candidates = Array.from(wanted, ([key, o]) => {
    const prefix = shopMemo({ ...o, paymentReference: null }).trimStart()
    return { key, kind: o.kind === 'sale' ? 'invoice' : 'credit', bare: prefix.trimEnd(), suffix: prefix + ' ·' }
  })
  // Scan invoices once. Consult the indexed issue history only for possible
  // matches without a structured origin. Return at most one row per key.
  const legacy = await all(db, `SELECT w.key AS position, CASE WHEN count(*)=1 THEN min(i.id) END AS id
    FROM pt_invoices i
    LEFT JOIN pt_record_revisions v ON v.subject_kind='shop-record' AND v.subject_id=i.id
    CROSS JOIN json_each(?) w
    CROSS JOIN pt_audit issued
    CROSS JOIN agent_door_audit d
    WHERE i.issued_by IS NOT NULL AND v.revision IS NULL AND i.id NOT IN (SELECT value FROM json_each(?))
      AND i.kind=json_extract(w.value,'$.kind')
      AND (i.memo=json_extract(w.value,'$.bare') OR i.memo=json_extract(w.value,'$.suffix')
        OR instr(i.memo,json_extract(w.value,'$.suffix') || ' ')=1)
      AND issued.actor_email=i.issued_by AND issued.subject_kind=i.kind AND issued.subject_id=i.id
      AND issued.action=i.kind || '.issue' AND d.id=json_extract(issued.detail,'$.business.operation')
      AND json_extract(d.row,'$.tool')='pantry.sales.record'
    GROUP BY w.key`, JSON.stringify(candidates), JSON.stringify([...known]))
  for (const { position, id } of legacy) claim(candidates[position].key, id)
  return claimed
}

export function checkOrigin(number: string, saved: Origin | null, expected: Origin) {
  requireThat(saved, `Cannot verify the shop record for ${number}. Resend the original page unchanged or ask the owner to compare the records.`, 409)
  requireThat(saved.seller === expected.seller && saved.kind === expected.kind && saved.sourceId === expected.sourceId,
    `${number} belongs to a different shop or ${expected.kind} ID. Compare the shop records before continuing.`, 409)
  requireThat(saved.paymentReference === expected.paymentReference, `${number} has a different payment reference. Compare it with the shop record.`, 409)
}
