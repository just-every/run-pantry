// Reading a receipt Pantry already keeps: when a person chooses Read again,
// for example after a key was added, and once by itself for one that came in
// while Pantry's own AI was held (../ai-hold). The file is unchanged.
import type { Bindings } from '../../auth.server'
import { authority, who } from '../access'
import { aiFence, AiHeld, aiRuns, demandAi, orHeld } from '../ai-hold'
import type { Command } from '../context'
import { Fault, now, requireThat, text, uid, type Data } from '../core'
import { all, audit, changed, one, q, run, type AuditActor, type Sql } from '../db'
import { documentFile } from '../documents'
import { flagDuplicate, vendorKey } from './duplicates'
import { readable, readByModel, readingColumns, readWith, receipt, unreadForNow, type ReadOutcome } from './intake'
import { emailReadable } from './mail'
import { applyRules } from './review'
import { readerState } from './settings'

const waits = (r: Data) => !!(r.read_match_fields && JSON.parse(r.read_match_fields).waits)

async function readStored(db: D1Database, env: Bindings, r: Data): Promise<ReadOutcome> {
  const file = await documentFile(db, r.file_document_id ?? r.document_id, env.PANTRY_DOCUMENTS)
  requireThat(file, 'Document not found', 404)
  const input = file.mediaType === 'message/rfc822' ? emailReadable(file.bytes, file.name) : readable({ name: file.name, mediaType: file.mediaType, bytes: file.bytes })
  return readWith(db, env, input, { localPdf: file.mediaType === 'application/pdf' })
}

/** Keep a reading, unless a Pause or Stop came, or the receipt changed where its revision is given. */
async function land(db: D1Database, env: Bindings, r: Data, outcome: ReadOutcome, by: AuditActor, guards: Sql[], revision?: string) {
  const cols = await readingColumns(db, outcome)
  await run(db, [...guards, ...(readByModel(outcome) ? [await aiFence(env)] : []),
    q(`UPDATE pt_receipts SET read_status = ?, read_note = ?, read_model = ?, read_at = ?, read_vendor = ?, read_invoice_number = ?, read_date = ?, read_total_cents = ?, read_tax_cents = ?, read_currency = ?, read_account_id = ?, read_vendor_details = ?, read_draft_fields = ?, read_match_fields = ?, vendor_id = NULL, vendor = NULL, account_id = NULL, vendor_terms_days = NULL, vendor_is_1099 = NULL, vendor_class = NULL, vendor_confirmed_by = NULL, vendor_confirmed_at = NULL, revision = ?, vendor_key = ? WHERE id = ? AND status = 'review'${revision ? ' AND revision = ?' : ''}`,
      cols.read_status, cols.read_note, cols.read_model, cols.read_at, cols.read_vendor, cols.read_invoice_number, cols.read_date, cols.read_total_cents, cols.read_tax_cents, cols.read_currency, cols.read_account_id, cols.read_vendor_details, cols.read_draft_fields, cols.read_match_fields, uid(), vendorKey(cols.read_vendor), r.id, ...(revision ? [revision] : [])), changed(),
    audit(by, 'receipt.read', 'receipt', r.id, { read: cols.read_status })])
  await flagDuplicate(db, (await receipt(db, r.id))!)
}

/** Take a waiting receipt for one reading. If the answer gets lost, a person sees that and decides; nothing asks again by itself. */
async function take(db: D1Database, env: Bindings, r: Data, note: string) {
  const revision = uid(), runs = await aiRuns(env)
  const { meta } = await db.prepare(`UPDATE pt_receipts SET read_match_fields = json_remove(read_match_fields, '$.waits'), read_note = ?, revision = ?
    WHERE id = ? AND revision = ? AND status = 'review' AND json_extract(read_match_fields, '$.waits') AND ${runs.sql}`).bind(note, revision, r.id, r.revision, ...runs.params).run()
  return meta.changes === 1 ? revision : null
}
const ASKED = 'Pantry has asked the AI model to read this. If nothing follows, choose Read again or enter the details yourself.'

/** The hold came back before the reading landed: it waits again. */
async function putBack(db: D1Database, r: Data, revision: string, model: string | null) {
  const { note, model: asked } = unreadForNow(model)
  await run(db, [q("UPDATE pt_receipts SET read_match_fields = json_set(COALESCE(read_match_fields, '{}'), '$.waits', json('true')), read_note = ?, read_model = ?, read_at = ?, revision = ? WHERE id = ? AND revision = ? AND status = 'review'",
    note, asked, now(), uid(), r.id, revision)])
}

export const readAgain: Command = { need: 'record', async run(c, b) {
  const r = await receipt(c.db, text(b.id, 'Receipt'))
  requireThat(r && r.status === 'review', 'Receipt not found or already decided', 404)
  await run(c.db, [authority(c.actor, 'record')])
  if ('config' in await readerState(c.db, c.env)) await demandAi(c.env)
  const taken = waits(r) ? await take(c.db, c.env, r, ASKED) : null
  requireThat(taken || !waits(r), 'This receipt changed; reload', 409)
  let model: string | null = null
  try {
    const outcome = await readStored(c.db, c.env, r)
    model = outcome.model
    if (outcome.waits) { if (taken) await putBack(c.db, r, taken, null); await demandAi(c.env); throw new Fault(409, 'Pantry’s own AI was paused for a moment; choose Read again') }
    await land(c.db, c.env, r, outcome, who(c.actor), [authority(c.actor, 'record')])
  } catch (error) {
    const held = await orHeld(c.env, error)
    if (taken && held instanceof AiHeld) await putBack(c.db, r, taken, model)
    throw held
  }
  return (await receipt(c.db, r.id))!
} }

/** Receipts that came in while the AI was held, oldest first, each read once and offered to the owner's receipt rules, as on
 * arrival. One that a person has started on is theirs. */
export async function takeUpReceipts(env: Bindings) {
  const db = env.DB
  for (const r of await all(db, "SELECT * FROM pt_receipts WHERE status = 'review' AND json_extract(read_match_fields, '$.waits') ORDER BY received_at, id LIMIT 5")) {
    const started = r.vendor || r.vendor_id || r.receipt_date || r.total_cents || r.account_id || r.invoice_number || await one(db, 'SELECT 1 FROM pt_capture_drafts WHERE receipt_id = ?', r.id)
    const taken = await take(db, env, r, started ? 'Not read with AI: a person had already started on it.' : ASKED)
    if (!taken || started) continue
    let model: string | null = null
    try {
      const outcome = await readStored(db, env, r)
      model = outcome.model
      if (outcome.waits) { await putBack(db, r, taken, null); continue }
      await land(db, env, r, outcome, { email: 'agent:pantry', kind: 'agent' }, [], taken)
      await applyRules(db, r.id)
    } catch (error) {
      if (await orHeld(env, error) instanceof AiHeld) await putBack(db, r, taken, model)
      else if (!(error instanceof Fault)) console.error(error)
    }
  }
}
