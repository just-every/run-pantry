// The month's questions at close: one thread, oldest first, and for each one
// still open, why it is still open.
import { longDay } from '../core'
import { all } from '../db'
import { journalReceiptOutstanding } from '../receipts/attachments'
import { parse, withThreads, type Question } from './store'

/** A receipt uploaded or waived directly from Close settles its exception immediately. */
export const questionsOutstanding = `p.status IN ('open', 'confirm') AND NOT (
  p.kind = 'missing-receipt' AND p.subject_kind = 'journal' AND NOT ${journalReceiptOutstanding('p.subject_id')})`

export async function periodThread(db: D1Database, period: string) {
  const rows = await all(db, `SELECT p.*, (${questionsOutstanding}) AS outstanding FROM pt_questions p
    WHERE p.period = ? ORDER BY p.record_date, p.asked_at, p.id`, period)
  return withThreads(db, rows.map(({ outstanding, ...row }) => parse(
    !outstanding && ['open', 'confirm'].includes(row.status)
      ? { ...row, status: 'resolved', pending: null, answer: 'Receipt evidence resolved in the books.' }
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
  const asked = longDay(String(q.asked_at).slice(0, 10))
  if (q.email_status === 'sent') return `emailed ${longDay(String(q.emailed_at).slice(0, 10))}, no answer yet`
  if (q.email_status === 'held') return `asked ${asked}; waiting to be emailed`
  return `asked ${asked} in Pantry, no answer yet`
}
