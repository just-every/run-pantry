import { authority, who } from '../access'
import { bankAuthority } from '../access-policy/banks'
import type { Command, Context } from '../context'
import { cents, now, requireThat, sha256, text, uid, type Data } from '../core'
import { all, audit, changed, guard, one, q, run } from '../db'

export const firstCheckSettings = async (db: D1Database) =>
  await one<{ threshold_cents: number | null; revision: string }>(db, 'SELECT threshold_cents, revision FROM pt_first_check_settings WHERE id = 1')
  ?? { threshold_cents: null, revision: null }

export const settingsUnchanged = (revision: string | null) =>
  guard('(SELECT revision FROM pt_first_check_settings WHERE id = 1) IS ?', revision)

export const setFirstCheckThreshold: Command = { need: 'owner', async run(c, b) {
  const threshold = b.threshold === '' || b.threshold === null ? null : cents(b.threshold, 'First-payment threshold', { zero: true })
  const previous = await firstCheckSettings(c.db), revision = uid()
  requireThat(previous.revision === (b.revision ?? null), 'First-payment settings changed; reload', 409)
  await run(c.db, [authority(c.actor, 'owner'), settingsUnchanged(previous.revision),
    q('INSERT INTO pt_first_check_settings (id, threshold_cents, revision) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET threshold_cents = excluded.threshold_cents, revision = excluded.revision', threshold, revision),
    audit(who(c.actor), 'check.first-payment-threshold', 'check-first-payment-settings', '1', {
      before: previous, after: { threshold_cents: threshold, revision },
    })])
  return { threshold_cents: threshold, revision }
} }

export const pendingVendorHold = "SELECT id FROM pt_first_check_holds WHERE vendor_id = ? AND status = 'pending'"

const VENDOR_DETAILS = ['name', 'address', 'phone'] as const
export type VendorChange = { vendorId: string; field: (typeof VENDOR_DETAILS)[number]; was: string; now: string; by: string; at: string; owner: boolean; approver: boolean }
const cleared = 'EXISTS (SELECT 1 FROM pt_journal_lines l JOIN pt_match_postings m ON m.journal_line_id = l.id AND m.active = 1 WHERE l.entry_id = p.journal_id)'
const released = 'EXISTS (SELECT 1 FROM pt_checks k JOIN pt_first_check_holds h ON h.check_id = k.id WHERE k.payment_id = p.id)'
/** Vendor, requester, threshold: a vendor has a payment history once a second person released its check or recorded a payment
 *  to it, or once the requester's own payments that cleared the bank come to more than the threshold. */
export const priorVendorPayment = `SELECT 1 FROM pt_payments p WHERE p.contact_id = ? AND p.direction = 'paid' AND p.reversal_id IS NULL GROUP BY p.contact_id
  HAVING MAX((p.recorded_by <> ? AND p.recorded_by NOT LIKE 'pantry:%') OR ${released}) = 1 OR SUM(CASE WHEN ${cleared} THEN p.amount_cents ELSE 0 END) > ?`
// Capitals, spacing and punctuation leave a name, address or number the same.
const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** What the activity log says changed in vendors' details since the last check a second person released,
 *  or the last one above the threshold that cleared the bank. `by` is the latest person to change it. */
export async function vendorChanges(db: D1Database, vendorId: string | null = null): Promise<VendorChange[]> {
  const past = (when: 'before' | 'after', field: string) => `json_extract(a.detail, '$.${when}.${field}')`
  const rows = await all(db, `SELECT c.id, a.at, a.actor_email, ${VENDOR_DETAILS.map(f => `c.${f}, ${past('before', f)} AS was_${f}, ${past('after', f)} AS then_${f}`).join(', ')},
      EXISTS (SELECT 1 FROM oa_operators o WHERE lower(o.email) = a.actor_email AND o.role = 'owner' AND o.status = 'active') AS owner,
      EXISTS (SELECT 1 FROM pt_members m WHERE m.email = a.actor_email AND m.active = 1 AND m.can_post = 1 AND m.role IN ('bookkeeper', 'accountant')) AS approver
    FROM pt_audit a JOIN pt_contacts c ON c.id = a.subject_id AND c.kind = 'vendor' AND c.erased_at IS NULL
    WHERE a.subject_kind = 'vendor' AND (? IS NULL OR a.subject_id = ?) AND (${VENDOR_DETAILS.map(f => `${past('before', f)} <> ${past('after', f)}`).join(' OR ')})
      AND a.at > COALESCE((SELECT MAX(p.created_at) FROM pt_payments p JOIN pt_checks x ON x.payment_id = p.id AND x.status = 'issued' WHERE p.contact_id = c.id
        AND (${released} OR (p.amount_cents > COALESCE((SELECT threshold_cents FROM pt_first_check_settings WHERE id = 1), 0) AND ${cleared}))), '')
    ORDER BY a.at, a.rowid`, vendorId, vendorId)
  return [...new Set(rows.map(r => r.id as string))].flatMap(id => VENDOR_DETAILS.flatMap(field => {
    const steps = rows.filter(r => r.id === id && r[`was_${field}`] !== r[`then_${field}`]), last = steps.at(-1)
    if (!last || plain(steps[0][`was_${field}`]) === plain(last[field])) return []
    return [{ vendorId: id, field, was: steps[0][`was_${field}`], now: last[field], by: last.actor_email, at: last.at, owner: !!last.owner, approver: !!last.approver }]
  }))
}

/** Whether a replaced name or address still needs a second person: not when the owner or another approver
 *  made the change, nor when somebody else approved every bill this check pays after it. */
export async function unconfirmedPayee(db: D1Database, changes: VendorChange[], item: Data, requester: string) {
  const open = changes.filter(x => x.field !== 'phone' && x.was && !x.owner && !(x.approver && x.by !== requester))
  for (const { by, at } of open) for (const bill of item.allocations ?? [null]) {
    if (!bill || !await one(db, `SELECT 1 FROM pt_bills b LEFT JOIN pt_capture_drafts d ON d.bill_id = b.id
      JOIN pt_approvals a ON a.subject_id IN (b.id, d.id) AND a.subject_revision = COALESCE(d.approved_revision, b.approved_revision)
      WHERE b.id = ? AND a.decision = 'approved' AND a.at > ? AND a.actor_email NOT IN (?, ?)`, bill.targetId, at, requester, by)) return true
  }
  return false
}

/** What earlier checks to a vendor add up to while no second person released them and no bank line shows them. With `changes`,
 *  only those a replaced name or address still leaves open. `unchanged` fails when another check to the vendor was written meanwhile. */
export async function openChecks(db: D1Database, vendorId: string, changes: VendorChange[] | null) {
  const count = 'SELECT COUNT(*) FROM pt_payments WHERE contact_id = ?', written = (await one<{ n: number }>(db, `SELECT (${count}) AS n`, vendorId))!.n
  const since = changes === null ? '' : changes.filter(x => x.field !== 'phone').map(x => x.at).sort()[0]
  const checks = since === undefined ? [] : await all(db, `SELECT p.amount_cents, p.recorded_by, x.expense_bill_id,
      (SELECT json_group_array(json_object('targetId', a.target_id)) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.target_kind = 'bill' AND a.voided_by IS NULL) AS bills
    FROM pt_payments p JOIN pt_checks x ON x.payment_id = p.id AND x.status = 'issued'
    WHERE p.contact_id = ? AND p.direction = 'paid' AND p.reversal_id IS NULL AND p.created_at >= ? AND NOT ${released} AND NOT ${cleared}`, vendorId, since)
  let amount = 0
  for (const c of checks) if (changes === null || await unconfirmedPayee(db, changes, c.expense_bill_id ? {} : { allocations: JSON.parse(c.bills) }, c.recorded_by)) amount += c.amount_cents
  return { amount, unchanged: guard(`(${count}) = ?`, vendorId, written) }
}

/** The number the second person must check: one that replaced another, or was added beside a replaced name or address,
 *  unless an approver who neither asked for the check nor made the call put it there. */
export const numberToConfirm = (changes: VendorChange[], hold: Data) => changes.find(x => x.field === 'phone' && changes.some(y => y.was)
  && ([hold.requested_by, hold.callback_by].includes(x.by) || !(x.owner || x.approver)))

const phoneHash = (id: string, phone: string) => sha256(JSON.stringify([id, phone]))

export async function newHold(c: Context, draft: { item: Data; amount: number; phone: string }, bankId: string, day: string, threshold: number, changes: VendorChange[], together: number) {
  // A check under the threshold is held for the sum it belongs to, which the second person sees.
  const id = uid(), vendorId = draft.item.contactId, item = { ...draft.item, ...(together > draft.amount ? { togetherCents: together } : {}) }
  return { id, statements: [
    guard('EXISTS (SELECT 1 FROM pt_contacts WHERE id = ? AND active = 1 AND erased_at IS NULL AND name = ? AND phone = ?)', vendorId, draft.item.payee, draft.phone),
    q(`INSERT INTO pt_first_check_holds (id, vendor_id, bank_account_id, check_date, amount_cents, threshold_cents, payload, phone_hash, requested_by, requested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, vendorId, bankId, day, draft.amount, threshold, JSON.stringify(item), draft.phone ? await phoneHash(id, draft.phone) : null, c.actor.email, now()),
    audit(who(c.actor), 'check.hold', 'check-hold', id, { vendorId, bankAccountId: bankId, date: day, amountCents: draft.amount, togetherCents: together, thresholdCents: threshold, vendorChanges: changes.map(({ field, was, now, by, at }) => ({ field, was, now, by, at })) }),
  ] }
}

const holdWithVendor = `SELECT h.*, c.name AS vendor_name, c.phone AS vendor_phone, c.active AS vendor_active
  FROM pt_first_check_holds h JOIN pt_contacts c ON c.id = h.vendor_id`

export async function pendingHold(db: D1Database, id: string) {
  const hold = await one(db, `${holdWithVendor} WHERE h.id = ? AND h.status = 'pending' AND c.erased_at IS NULL`, id)
  requireThat(hold, 'Pending check hold not found', 409)
  return hold
}

async function onFilePhone(hold: Data) {
  return hold.vendor_active && hold.vendor_phone && hold.phone_hash === await phoneHash(hold.id, hold.vendor_phone) ? hold.vendor_phone as string : null
}

export async function requireOnFilePhone(hold: Data) {
  const payee = JSON.parse(hold.payload).payee
  requireThat(hold.vendor_name === payee, 'The payee name changed. Cancel this hold and start again after verifying the vendor.', 409)
  const phone = await onFilePhone(hold)
  requireThat(phone, 'The number on file is missing or changed. Cancel this hold and start again after verifying the vendor’s number.', 409)
  return guard('EXISTS (SELECT 1 FROM pt_contacts WHERE id = ? AND active = 1 AND erased_at IS NULL AND name = ? AND phone = ?)', hold.vendor_id, payee, phone)
}

export const recordCheckCallback: Command = { need: 'record', async run(c, b) {
  const hold = await pendingHold(c.db, text(b.id, 'Check hold'))
  const access = bankAuthority(c.actor, [hold.bank_account_id])
  const phone = await requireOnFilePhone(hold)
  requireThat(!hold.callback_at, 'The callback has already been recorded', 409)
  const at = now()
  await run(c.db, [...access, phone,
    q("UPDATE pt_first_check_holds SET callback_by = ?, callback_at = ? WHERE id = ? AND status = 'pending' AND callback_at IS NULL", c.actor.email, at, hold.id), changed(),
    audit(who(c.actor), 'check.callback', 'check-hold', hold.id, { vendorId: hold.vendor_id, calledNumberOnFile: true })])
  return { id: hold.id, callbackAt: at }
} }

export const cancelCheckHold: Command = { need: 'record', async run(c, b) {
  const hold = await pendingHold(c.db, text(b.id, 'Check hold'))
  const access = bankAuthority(c.actor, [hold.bank_account_id])
  requireThat(c.actor.kind === 'person' && (c.actor.role === 'owner' || c.actor.email === hold.requested_by), 'Only the requester or owner may cancel this hold', 403)
  await run(c.db, [...access,
    q("UPDATE pt_first_check_holds SET status = 'cancelled', payload = NULL, phone_hash = NULL WHERE id = ? AND status = 'pending'", hold.id), changed(),
    audit(who(c.actor), 'check.hold-cancel', 'check-hold', hold.id)])
  return { id: hold.id, status: 'cancelled' }
} }

export async function checkHoldsView(db: D1Database, changes: VendorChange[]) {
  const holds = await all(db, `${holdWithVendor} WHERE h.status = 'pending' AND c.erased_at IS NULL ORDER BY h.requested_at, h.id`)
  return Promise.all(holds.map(async h => {
    const { vendor_active, vendor_phone, vendor_name, phone_hash, payload, ...hold } = h
    const item = JSON.parse(payload), payeeChanged = vendor_name !== item.payee, own = changes.filter(x => x.vendorId === h.vendor_id)
    return { ...hold, phone: payeeChanged ? null : await onFilePhone(h), item, payeeChanged, changes: own, confirmPhone: !!numberToConfirm(own, h) }
  }))
}
