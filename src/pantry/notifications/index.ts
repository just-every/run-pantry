import { authority, type Person } from '../access'
import { limitedBanks, narrow } from '../access-policy/doors'
import type { Command, Context } from '../context'
import { now, requireThat, text } from '../core'
import { all, one, q, run } from '../db'

type PreferenceRow = { bill_approval: number; payment_received: number }

export async function notificationPreferences(c: Context) {
  const row = await one<PreferenceRow>(c.db, 'SELECT bill_approval, payment_received FROM pt_notification_preferences WHERE operator_id = ?', c.actor.id)
  return { billApproval: row?.bill_approval !== 0, paymentReceived: row?.payment_received !== 0 }
}

export async function notificationsView(c: Context) {
  const actor = c.actor as Person
  const canReadBills = !['sales', 'time-only'].includes(actor.role)
  const canReadReceipts = !narrow(actor) && !limitedBanks(actor)
  const canReadPayments = !narrow(actor)
  const bankIds = JSON.stringify(actor.policy?.bankAccounts ?? null)
  const rows = await all(c.db, `SELECT n.id, n.kind, n.record_id, n.created_at, n.read_at, d.receipt_id,
      CASE n.kind WHEN 'bill-approval' THEN b.reference ELSE r.reference END AS reference, ct.name AS contact,
      CASE n.kind WHEN 'bill-approval' THEN b.total_cents ELSE r.amount_cents END AS amount,
      CASE WHEN n.kind = 'bill-approval' THEN
        COALESCE(d.revision, CASE WHEN b.status = 'posted' THEN b.submitted_revision ELSE b.revision END) IS NOT n.record_revision
      ELSE 0 END AS superseded,
      CASE WHEN n.kind = 'bill-approval' AND b.status = 'draft' THEN
        CASE WHEN n.capture_id IS NULL THEN b.revision = n.record_revision AND b.submitted_revision = b.revision AND b.approved_revision IS NOT b.revision
          ELSE d.revision = n.record_revision AND d.submitted_revision = d.revision AND d.status = 'draft' AND receipt.status = 'review' END
      ELSE 0 END AS pending
    FROM pt_notifications n
    LEFT JOIN pt_bills b ON n.kind = 'bill-approval' AND b.id = n.record_id
    LEFT JOIN pt_capture_drafts d ON d.id = n.capture_id
    LEFT JOIN pt_receipts receipt ON receipt.id = d.receipt_id
    LEFT JOIN pt_payments r ON n.kind = 'payment-received' AND r.id = n.record_id
    JOIN pt_contacts ct ON ct.id = COALESCE(b.vendor_id, r.contact_id)
    WHERE n.operator_id = ? AND (
      (b.id IS NOT NULL AND ?)
      OR (r.id IS NOT NULL AND ? AND (? OR r.bank_account_id IN (SELECT value FROM json_each(?)))))
    ORDER BY n.created_at DESC, n.id DESC`, actor.id, +canReadBills, +canReadPayments, +!limitedBanks(actor), bankIds)
  await run(c.db, [authority(actor, 'read')])
  return { alerts: rows.map(r => ({
    id: r.id, kind: r.kind, reference: r.reference, contact: r.contact, amount: r.superseded ? null : r.amount,
    createdAt: r.created_at, readAt: r.read_at, pending: !!r.pending, superseded: !!r.superseded,
    href: r.kind === 'payment-received' ? '/app/search?' + new URLSearchParams({ type: 'payment', record: r.record_id })
      : r.pending && r.receipt_id && canReadReceipts ? '/app/receipts?' + new URLSearchParams({ record: r.receipt_id }) + '#receipt-' + encodeURIComponent(r.receipt_id)
        : '/app/sales/bill/' + encodeURIComponent(r.record_id),
  })) }
}

export const notificationCommands: Record<string, Command> = {
  'notification.preferences': { need: 'read', async run(c, b) {
    requireThat(typeof b.billApproval === 'boolean' && typeof b.paymentReceived === 'boolean', 'Choose whether to receive each in-app alert')
    await run(c.db, [authority(c.actor, 'read'), q(`INSERT INTO pt_notification_preferences (operator_id, bill_approval, payment_received)
      VALUES (?, ?, ?) ON CONFLICT (operator_id) DO UPDATE SET bill_approval = excluded.bill_approval, payment_received = excluded.payment_received`,
    c.actor.id, +b.billApproval, +b.paymentReceived)])
    return notificationPreferences(c)
  } },
  'notification.read': { need: 'read', async run(c, b) {
    await run(c.db, [authority(c.actor, 'read'), q('UPDATE pt_notifications SET read_at = ? WHERE operator_id = ? AND id = ? AND read_at IS NULL',
      now(), c.actor.id, text(b.id, 'Notification'))])
    return { ok: true }
  } },
}
