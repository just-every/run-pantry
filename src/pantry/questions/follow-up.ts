import type { Bindings } from '../../auth.server'
import { ownerEmail } from '../access'
import { aiRuns, heldBy } from '../ai-hold'
import { uid } from '../core'
import { all, audit, one, q, run } from '../db'
import { emailQuestionReminder } from './mail'
import { eligibleRecipient } from './recipients'
import { AGENT, parse, type AgentSettings, type Question } from './store'

const DAY = 24 * 60 * 60 * 1000

// Transfer questions use the existing bank transfer detection. Recheck the
// source when claiming work so a filing, pairing or lock can stop the reminder.
const UNANSWERED_BANK_QUESTION = `status = 'open' AND subject_kind = 'bank-line'
  AND EXISTS (SELECT 1 FROM pt_bank_lines l WHERE l.id = pt_questions.subject_id
    AND l.removed_at IS NULL AND l.excluded_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1)
    AND NOT EXISTS (SELECT 1 FROM pt_locked_days p WHERE l.posted_date BETWEEN p.start_date AND p.end_date)
    AND (pt_questions.kind = 'unmatched-deposit' OR (pt_questions.kind = 'unfiled'
      AND EXISTS (SELECT 1 FROM pt_transfer_halves h WHERE h.bank_line_id = l.id AND h.status IN ('pending', 'exception')))))`

async function claim(env: Bindings, qn: Question, settings: AgentSettings, at: string, column: 'followed_up_at' | 'escalated_at', body: string) {
  const db = env.DB, messageId = uid(), runs = await aiRuns(env)
  const [write] = await run(db, [
    q(`UPDATE pt_questions SET ${column} = ? WHERE id = ? AND revision = ? AND ${column} IS NULL
      AND ${UNANSWERED_BANK_QUESTION}
      AND EXISTS (SELECT 1 FROM pt_books_agent WHERE id = 1 AND revision = ? AND follow_up_on = 1) AND ${runs.sql}`,
    at, qn.id, qn.revision, settings.revision, ...runs.params),
    q(`INSERT INTO pt_question_messages (id, question_id, at, author, via, body)
      SELECT ?, ?, ?, ?, 'agent', ? WHERE changes() = 1`, messageId, qn.id, at, AGENT.email, body),
  ])
  return write.meta.changes === 1 ? messageId : null
}

async function remind(env: Bindings, qn: Question, settings: AgentSettings, at: string, to: string) {
  const db = env.DB, body = to ? `Follow-up for ${to} in Pantry.` : 'Follow-up for the owner in Pantry.'
  const messageId = await claim(env, qn, settings, at, 'followed_up_at', body)
  if (!messageId || !settings.email_on || !settings.follow_up_mail_owner_id || !to) return
  const authorized = async () => !await heldBy(env) && !!await one(db, `SELECT 1 FROM pt_questions WHERE id = ? AND revision = ? AND ${UNANSWERED_BANK_QUESTION}
    AND ${eligibleRecipient}
    AND COALESCE(assignee, (SELECT lower(email) FROM oa_operators WHERE role = 'owner' AND status = 'active' ORDER BY created_at LIMIT 1)) = ?
    AND EXISTS (SELECT 1 FROM pt_books_agent s JOIN oa_operators o ON o.id = s.follow_up_mail_owner_id
      WHERE s.id = 1 AND s.revision = ? AND s.follow_up_on = 1 AND s.email_on = 1 AND o.role = 'owner' AND o.status = 'active')`,
  qn.id, qn.revision, to, to, settings.revision)
  // The durable reminder claims the only delivery attempt, including when the
  // provider outcome is unknown.
  const sent = await emailQuestionReminder(env, qn, to, { id: messageId, authorized })
  if (!sent) {
    // A Pause or Stop came before the email went out: the reminder is made again after Resume.
    if (await heldBy(env)) await run(db, [q('UPDATE pt_questions SET followed_up_at = NULL WHERE id = ? AND followed_up_at = ?', qn.id, at), q('DELETE FROM pt_question_messages WHERE id = ?', messageId)])
    return
  }
  const outcome = sent.uncertain ? 'uncertain' : sent.status === 'sent' ? 'accepted' : sent.status
  const detail = outcome === 'accepted' ? 'The mail provider accepted the reminder.' : outcome === 'uncertain' ? 'The mail provider could not confirm acceptance.' : sent.detail
  await run(db, [q('UPDATE pt_question_messages SET body = ? WHERE id = ? AND body = ?', `${body} ${detail}`, messageId, body),
    audit(AGENT, 'question.reminder-email', 'question', qn.id, { risk: 'external', outcome, settingsRevision: settings.revision, deliveryId: messageId })])
}

export async function followUpOnBankQuestions(env: Bindings, settings: AgentSettings, at: string) {
  if (!settings.follow_up_on) return
  const db = env.DB, time = Date.parse(at)
  const rows = await all(db, `SELECT * FROM pt_questions WHERE ${UNANSWERED_BANK_QUESTION}
    AND ((followed_up_at IS NULL AND COALESCE(assigned_at, asked_at) <= ?)
      OR (escalated_at IS NULL AND COALESCE(assigned_at, asked_at) <= ?))
    ORDER BY COALESCE(assigned_at, asked_at), id`,
  new Date(time - settings.follow_up_days * DAY).toISOString(), new Date(time - settings.escalate_days * DAY).toISOString())
  const owner = rows.length ? await ownerEmail(db, env) : ''
  for (const row of rows) {
    const qn = parse(row), age = time - Date.parse(qn.assigned_at ?? qn.asked_at)
    if (!qn.followed_up_at && age >= settings.follow_up_days * DAY)
      await remind(env, qn, settings, at, qn.assignee || owner)
    if (!qn.escalated_at && age >= settings.escalate_days * DAY)
      await claim(env, qn, settings, at, 'escalated_at', 'Escalated to the owner in Overview.')
  }
}
