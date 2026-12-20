// The month's questions at close: one thread, oldest first, and for each one
// still open, why it is still open.
import { longDay } from '../core'
import { all } from '../db'
import { expenseReceiptOutstanding } from '../receipts/attachments'
import { parse, withThreads, type Question } from './store'

/** Close checks the live evidence, waiver and threshold before the next questions run. */
export const questionsOutstanding = `p.status IN ('open', 'confirm') AND NOT (
  (p.kind = 'missing-receipt' AND p.subject_kind = 'journal' AND NOT ${expenseReceiptOutstanding('p.subject_id')})
  OR (p.kind IN ('unmatched-deposit','unfiled') AND p.subject_kind='bank-line' AND EXISTS (
    SELECT 1 FROM pt_match_bank_lines mb JOIN pt_matches m ON m.id=mb.match_id AND m.status='approved'
    WHERE mb.bank_line_id=p.subject_id AND mb.active=1)))`

export async function periodThread(db: D1Database, period: string) {
  const rows = await all(db, `SELECT p.*, (${questionsOutstanding}) AS outstanding FROM pt_questions p
    WHERE p.period = ? ORDER BY p.record_date, p.asked_at, p.id`, period)
  return withThreads(db, rows.map(({ outstanding, ...row }) => parse(
    !outstanding && ['open', 'confirm'].includes(row.status)
      ? { ...row, status: 'resolved', pending: null, answer: row.subject_kind === 'bank-line' ? 'The bank line is now matched.' : 'This expense no longer needs a receipt for close.' }
      : row)))
}

/** "3 still open: 2 emailed with no answer yet, 1 waits for your yes." */
export function openSummary(open: Question[]) {
  const groups = new Map<string, number>()
  for (const q of open) {
    const why = q.status === 'confirm' ? 'waiting for your yes' : q.receipt_card_replied_at ? 'reply received; still needs a receipt or waiver'
      : q.email_status === 'sent' ? 'emailed with no answer yet' : 'asked in Pantry with no answer yet'
    groups.set(why, (groups.get(why) ?? 0) + 1)
  }
  return `${open.length} still open: ${[...groups].map(([why, n]) => `${n} ${why}`).join(', ')}`
}

/** Why a question is still open, in a few words. */
export function openReason(q: Question) {
  if (q.status === 'confirm') return 'your answer waits for your yes'
  if (q.receipt_card_replied_at) return 'cardholder replied; a receipt or waiver is still needed'
  if (q.receipt_card_revision && q.email_status === 'held') return q.email_detail
  if (q.receipt_card_revision && q.email_status === 'failed') return `email failed: ${q.email_detail}`
  const asked = longDay(String(q.asked_at).slice(0, 10))
  if (q.email_status === 'sent') return `emailed ${longDay(String(q.emailed_at).slice(0, 10))}, no answer yet`
  if (q.email_status === 'held') return `asked ${asked}; waiting to be emailed`
  return `asked ${asked} in Pantry, no answer yet`
}
