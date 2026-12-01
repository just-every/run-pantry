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

export const priorVendorPayment = "SELECT 1 FROM pt_payments WHERE contact_id = ? AND direction = 'paid' AND reversal_id IS NULL"
export const pendingVendorHold = "SELECT id FROM pt_first_check_holds WHERE vendor_id = ? AND status = 'pending'"

const phoneHash = (id: string, phone: string) => sha256(JSON.stringify([id, phone]))

export async function newHold(c: Context, draft: { item: Data; amount: number; phone: string }, bankId: string, day: string, threshold: number) {
  const id = uid(), vendorId = draft.item.contactId
  return { id, statements: [
    guard('EXISTS (SELECT 1 FROM pt_contacts WHERE id = ? AND active = 1 AND erased_at IS NULL AND name = ? AND phone = ?)', vendorId, draft.item.payee, draft.phone),
    guard(`NOT EXISTS (${priorVendorPayment})`, vendorId),
    q(`INSERT INTO pt_first_check_holds (id, vendor_id, bank_account_id, check_date, amount_cents, threshold_cents, payload, phone_hash, requested_by, requested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, vendorId, bankId, day, draft.amount, threshold, JSON.stringify(draft.item), draft.phone ? await phoneHash(id, draft.phone) : null, c.actor.email, now()),
    audit(who(c.actor), 'check.hold', 'check-hold', id, { vendorId, bankAccountId: bankId, date: day, amountCents: draft.amount, thresholdCents: threshold }),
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

export async function checkHoldsView(db: D1Database) {
  const holds = await all(db, `${holdWithVendor} WHERE h.status = 'pending' AND c.erased_at IS NULL ORDER BY h.requested_at, h.id`)
  return Promise.all(holds.map(async h => {
    const { vendor_active, vendor_phone, vendor_name, phone_hash, payload, ...hold } = h
    const item = JSON.parse(payload), payeeChanged = vendor_name !== item.payee
    return { ...hold, phone: payeeChanged ? null : await onFilePhone(h), item, payeeChanged }
  }))
}
