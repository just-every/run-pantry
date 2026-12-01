import { now, type Data } from '../core'
import { audit, q, type AuditActor } from '../db'
import type { Schedule } from '../recognition/plan'

export const learnedScheduler = { email: 'pantry:learned-recognition', kind: 'system' } as const

// The books carry the approval evidence through export. Sign-in identities
// are local to an installation, so restoring the books cannot activate it.
export const liveDraftApproval = `EXISTS (
  SELECT 1 FROM oa_operators o
  WHERE o.id = p.draft_approval_operator_id AND lower(o.email) = lower(p.approved_by) AND o.status = 'active'
    AND (o.role = 'owner' OR EXISTS (
      SELECT 1 FROM pt_members m WHERE lower(m.email) = lower(o.email)
        AND m.active = 1 AND m.role = 'accountant' AND m.can_post = 1 AND m.bank_accounts IS NULL
    ))
)`

export function monthEnd(day: string, offset: number) {
  const [year, month] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month + offset, 0)).toISOString().slice(0, 10)
}

export function learnedPrepaid(proposal: Data, source: Data, day: string) {
  return {
    kind: 'prepaid', name: `Learned ${source.vendor_name.slice(0, 179)} · ${day}`,
    amount: (source.funded_cents / 100).toFixed(2), startDate: monthEnd(day, 0),
    months: proposal.months, balanceAccountId: proposal.balance_account_id,
    recognitionAccountId: proposal.recognition_account_id, sourceJournalId: source.source_journal_id,
  }
}

export function recordApplication(actor: AuditActor, proposal: Data, schedule: Schedule) {
  return [
    q('INSERT INTO pt_learned_applications VALUES(?,?,?,?,?)', proposal.id, schedule.id, schedule.source_journal_id, actor.email, now()),
    audit(actor, 'learned-recognition.prepare', 'learned-recognition', proposal.id, {
      scheduleId: schedule.id, revision: schedule.revision, recommendationRevision: proposal.revision,
      sourceJournalId: schedule.source_journal_id, needs: 'Ordinary independent human CLOSE-002 posting approval',
    }),
  ]
}
