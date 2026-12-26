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

// A legacy memo with a payment or reason separator could instead be one
// long ID. Only the original page can disambiguate those fields. Verify it
// against the issuing call's saved request digest while that is retained.
// A missing or expired receipt never authorizes a guess or a backfill.
async function legacyOrigin(row: Data, b: Data, records: Data[], pages: Map<string, Promise<string>>): Promise<Origin | null> {
  if (row.tool !== 'pantry.sales.record') return null
  const kind = row.kind === 'invoice' ? 'sale' : 'refund'
  const matching = records.filter(r => r.number.trim() === row.number && r.kind === kind)
  if (row.digest && matching.length === 1) {
    if (!pages.has(row.operation)) pages.set(row.operation, digest({
      name: row.tool, arguments: { ...b, idempotency_key: row.request_id },
      ...(row.client_id === null ? {} : { client_id: row.client_id }),
    }))
    if (await pages.get(row.operation) === row.digest) return originOf(b.sales.seller, matching[0])
  }

  // A bare, uniquely delimited ID is still readable on a different page.
  // “shop” was also the placeholder for an unnamed seller.
  const marker = ' ' + kind + ' ', memo: string = row.memo
  const at = memo.indexOf(marker)
  if (at <= 0 || at !== memo.lastIndexOf(marker) || memo.includes(' · ')) return null
  const seller = memo.slice(0, at), sourceId = memo.slice(at + marker.length)
  if (seller === 'shop' || seller !== seller.trim() || !sourceId || sourceId !== sourceId.trim()) return null
  return { seller, kind, sourceId, paymentReference: null }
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
    LEFT JOIN agent_door_calls c ON c.agent=d.agent AND c.key=json_extract(d.row,'$.idempotency_key') AND c.decision_id=d.id AND c.expires_at > unixepoch()*1000
    WHERE i.number IN (SELECT value FROM json_each(?))`, JSON.stringify(numbers))
  const pages = new Map<string, Promise<string>>()
  return Promise.all(rows.map(async record => {
    const { shop_detail, operation, tool, client_id, request_id, digest, ...row } = record
    const origin: Origin | null = shop_detail ? JSON.parse(shop_detail).origin : await legacyOrigin(record, b, records, pages)
    return { row, origin }
  }))
}

export function checkOrigin(number: string, saved: Origin | null, expected: Origin) {
  requireThat(saved, `Cannot verify the shop record for ${number}. Resend the original page unchanged or ask the owner to compare the records.`, 409)
  requireThat(saved.seller === expected.seller && saved.kind === expected.kind && saved.sourceId === expected.sourceId,
    `${number} belongs to a different shop or ${expected.kind} ID. Compare the shop records before continuing.`, 409)
  requireThat(saved.paymentReference === expected.paymentReference, `${number} has a different payment reference. Compare it with the shop record.`, 409)
}
