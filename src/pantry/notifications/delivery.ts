// Fan out in the same D1 batch as the source change, against current grants and
// preferences. The inbox stores identifiers so it always opens the live record.
import { now } from '../core'
import { q } from '../db'

const recipients = `FROM oa_operators o
  LEFT JOIN pt_members m ON m.email = lower(o.email) AND m.active = 1
  LEFT JOIN pt_notification_preferences p ON p.operator_id = o.id`
const billApproverRoles = "('bookkeeper','accountant','payables-clerk')"
const paymentReaderRoles = "('bookkeeper','accountant','viewer')"

export function billApprovalAlert(billId: string, captureId: string | null, ownerRequired: boolean) {
  const draft = captureId ? 'd' : 'b'
  return q(`INSERT INTO pt_notifications (id, operator_id, kind, record_id, record_revision, capture_id, created_at)
    SELECT lower(hex(randomblob(16))), o.id, 'bill-approval', b.id, ${draft}.revision, ?, ?
    ${recipients} JOIN pt_bills b ON b.id = ?
    ${captureId ? 'JOIN pt_capture_drafts d ON d.bill_id = b.id AND d.id = ?' : ''}
    WHERE o.status = 'active' AND COALESCE(p.bill_approval, 1) = 1
      AND ${draft}.submitted_revision IS NOT ${draft}.revision
      AND ${draft}.approved_revision IS NOT ${draft}.revision
      AND (o.role = 'owner' OR (? = 0 AND m.can_post = 1 AND m.role IN ${billApproverRoles}
        AND m.email <> ${draft}.prepared_by AND (m.bill_limit_cents IS NULL OR m.bill_limit_cents >= b.total_cents)
        ${captureId ? "AND m.role <> 'payables-clerk' AND m.bank_accounts IS NULL" : ''}))
    ON CONFLICT (operator_id, kind, record_id, record_revision) DO NOTHING`,
  captureId, now(), billId, ...(captureId ? [captureId] : []), +ownerRequired)
}

export function paymentReceivedAlert(paymentId: string) {
  return q(`INSERT INTO pt_notifications (id, operator_id, kind, record_id, created_at)
    SELECT lower(hex(randomblob(16))), o.id, 'payment-received', r.id, ?
    ${recipients} JOIN pt_payments r ON r.id = ?
    WHERE o.status = 'active' AND COALESCE(p.payment_received, 1) = 1
      AND r.direction = 'received'
      AND (o.role = 'owner' OR (m.role IN ${paymentReaderRoles} AND (m.bank_accounts IS NULL OR
        r.bank_account_id IN (SELECT value FROM json_each(m.bank_accounts)))))
    ON CONFLICT (operator_id, kind, record_id, record_revision) DO NOTHING`, now(), paymentId)
}
