// Questions by email. Each question goes to the owner as one plain email: what
// doesn't add up, the numbered answers with what each changes, and a link that
// opens the exact record. A reply to the address the owner routed to this
// install comes back here: a number picks that answer, a receipt attached to
// a receipt question is kept, and other words are read by the install's model.
// Each then waits on the question for one Yes in Pantry.
import branding from '../../branding.json'
import { runtimeBindings, type Bindings } from '../../auth.server'
import { operatorMail, mailOff } from '../../mail.server.mjs'
// @ts-expect-error Base's inbound MIME parser ships without type declarations.
import { parseMime as parseBaseMime } from '../../modules/mail/src/inbound/mime.mjs'
// @ts-expect-error The same parser's reading of one message's headers.
import { entity } from '../../modules/mail/src/inbound/multipart.mjs'
import { ownerEmail } from '../access'
import { aiRuns, heldBy } from '../ai-hold'
import { Fault, now, uid, type Data } from '../core'
import { all, changed, guard, one, q, run } from '../db'
import { questionRecipients } from './recipients'
import { pantryAddress } from '../receipts/mail'
import { answer, hear, ownerByEmail, memberByEmail, effectMessage, financialQuestionAllowed } from './answer'
import { AGENT, OPEN, parse, say, type AgentSettings, type Question } from './store'
import { cardholderCharge } from '../receipts/attachments'
import { attachCardholderReceipt, cardholderReplyKey, cardholderStillAssigned, cardholderUploadLink, currentCardholder, isCardholderReceipt, receiptFileLimit, receiptFileType, type CardholderCharge } from './cardholders'

type MailResult = { status: 'accepted' | 'rejected' | 'rate_limited' | 'uncertain' | 'development'; provider: string; providerMessageId: string | null; code?: string }
type Mailer = { send(message: Data): Promise<MailResult> }
/** What an automatic email keeps to: the owner's settings, and that no Pause or Stop came (`runs`). */
type Budget = { settings: AgentSettings; at: string; runs: { sql: string; params: unknown[] } }
type CardholderEnvelope = { from: string; replyTo: string | null }

const mailRoom = `EXISTS (SELECT 1 FROM pt_books_agent WHERE id = 1 AND email_on = 1 AND revision = ?
  AND (SELECT COUNT(*) FROM pt_question_mail_attempts WHERE attempted_at >= ?) < per_day)`
const ordinaryRecipient = `p.receipt_card_revision IS NULL AND NOT (p.kind = 'missing-receipt' AND p.subject_kind = 'journal'
  AND EXISTS (SELECT 1 FROM (${cardholderCharge}) WHERE id = p.subject_id))`
const noAttemptToday = `NOT EXISTS (SELECT 1 FROM pt_question_mail_attempts m WHERE m.question_id = p.id AND m.attempted_at >= ?)`

/** Whether this install can email questions: 'ready', 'local' (this computer sends none) or 'none'. */
export function mailState(env: Bindings): 'ready' | 'local' | 'none' {
  const e = runtimeBindings(env), mailer = operatorMail(e)
  return !mailer || mailOff(e) ? 'none' : e.MAIL_PROVIDER === 'development' || e.RER_DEMO === '1' ? 'local' : 'ready'
}

export const questionLink = (env: Bindings, id: string) => `${runtimeBindings(env).AUTH_ORIGIN}/app/questions?q=${encodeURIComponent(id)}`
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
export const subjectRef = (ref: string) => `[Books ${ref}]`
const questionSubject = (qn: Question) => {
  const summary = (qn.question.length <= 90 ? qn.question : qn.title).slice(0, 90).replace(/\p{Surrogate}$/u, '')
  return `${branding.name}: ${summary} ${subjectRef(qn.ref)}`
}

async function sender(db: D1Database, env: Bindings) {
  const e = await one(db, 'SELECT legal_name FROM pt_entity WHERE id = 1')
  const from = String(runtimeBindings(env).MAIL_FROM ?? '').trim(), address = from.replace(/^.*<([^>]+)>.*$/, '$1')
  const name = `${String(e?.legal_name ?? '').replace(/[<>"\\,;:@()[\]]/g, '').trim()} books`.trim()
  return { from: address ? `${name.length > 6 ? name : 'Pantry books'} <${address}>` : '', business: e?.legal_name ?? 'your business' }
}

/** Send one message about a question and say how it went. */
async function deliver(env: Bindings, db: D1Database, to: string, subject: string, text: string, html: string,
  cardholder?: CardholderEnvelope, attempt?: { id: string; authorized: () => Promise<boolean> }): Promise<{ status: 'sent' | 'local' | 'no-mail' | 'failed' | 'held'; detail: string; uncertain?: boolean } | null> {
  const mailer = operatorMail(runtimeBindings(env)) as unknown as Mailer | undefined
  if (!mailer) return { status: 'no-mail', detail: 'No mail provider is set up for this installation, so Pantry asks in the app only.' }
  const { from, replyTo } = cardholder ?? { from: (await sender(db, env)).from, replyTo: await pantryAddress(db, env) }
  if (!from) return { status: 'no-mail', detail: 'MAIL_FROM is not set for this installation, so Pantry asks in the app only.' }
  if (attempt && !await attempt.authorized()) return null
  try {
    const result = await mailer.send({ deliveryId: attempt?.id ?? uid(), from, to: [to], subject, text, html, ...(replyTo ? { replyTo } : {}) })
    if (result.status === 'development') return { status: 'local', detail: 'This computer sends no email; the question waits here in Pantry.' }
    if (result.status === 'uncertain' && cardholder) return { status: 'held', detail: 'The mail provider did not confirm acceptance.' }
    return result.status === 'accepted' || result.status === 'uncertain'
      ? { status: 'sent', detail: result.providerMessageId ?? '', uncertain: result.status === 'uncertain' }
      : { status: 'failed', detail: `The mail provider answered ${result.status}${result.code ? ` (${result.code})` : ''}.` }
  } catch (error) {
    const code = (error as Error)?.name === 'MailValidationError' ? (error as Data).code : null
    return { status: 'failed', detail: code ? `The message was refused before sending (${code}).` : 'The mail provider could not be reached.' }
  }
}

function questionBody(qn: Question, link: string, replies: boolean, business: string) {
  const receiptReply = qn.kind === 'missing-receipt' && replies
  const choices = [
    ...(receiptReply ? ['1. Send the receipt attached\n   Attaches the source document to this record.'] : []),
    ...qn.choices.map((c, i) => `${i + (receiptReply ? 2 : 1)}. ${c.label}\n   ${c.effect}${c.note ? ` Add a few words: ${c.note.toLowerCase()}.` : ''}`),
  ].join('\n')
  const how = qn.kind === 'accountant' ? (replies ? 'Reply with your answer; Pantry keeps it with this record. Then choose Yes in Pantry to settle it.' : 'Open the link to answer in Pantry.') : qn.kind === 'missing-receipt'
    ? (replies ? 'Reply 1 with the receipt attached, or reply 2 and say why there is none. Then choose Yes in Pantry.' : 'Open the link to upload it, or to say why there is none.')
    : replies ? `Reply with the number${qn.choices.some(c => c.learn) ? ' (add "always" to file the next ones from this payee the same way)' : ''}, or say in your own words what it was. Then choose Yes in Pantry.` : 'Open the link to answer.'
  const facts = Object.entries(qn.facts).map(([k, v]) => `${k}: ${v}`).join('\n')
  const text = `${qn.question}\n\n${qn.why}\n\n${facts}\n\n${choices ? `${choices}\n\n` : ''}${how}\n\nOpen it in Pantry: ${link}\n\nNothing changes in the books for ${business} until you answer.\n`
  const html = `<p><strong>${escapeHtml(qn.question)}</strong></p><p>${escapeHtml(qn.why)}</p>` +
    `<table cellpadding="4">${Object.entries(qn.facts).map(([k, v]) => `<tr><td style="color:#5a6178">${escapeHtml(k)}</td><td>${escapeHtml(String(v))}</td></tr>`).join('')}</table>` +
    (qn.choices.length ? `<ol>${receiptReply ? '<li><strong>Send the receipt attached</strong><br><span style="color:#4f5670">Attaches the source document to this record.</span></li>' : ''}${qn.choices.map(c => `<li><strong>${escapeHtml(c.label)}</strong><br><span style="color:#4f5670">${escapeHtml(c.effect)}</span></li>`).join('')}</ol>` : '') +
    `<p>${escapeHtml(how)}</p><p><a href="${escapeHtml(link)}">Open it in Pantry</a></p><p style="color:#5a6178">Nothing changes in the books for ${escapeHtml(business)} until you answer.</p>`
  return { text, html }
}

/** Email one question to the owner and record the outcome on it. */
export async function emailQuestion(env: Bindings, db: D1Database, qn: Question, budget?: Budget) {
  const to = qn.assignee || await ownerEmail(db, env), s = await sender(db, env)
  if (qn.assignee && !(await questionRecipients(db)).some(p => p.email === to)) {
    await run(db, [q("UPDATE pt_questions SET email_status = 'failed', email_detail = ? WHERE id = ?", 'The mentioned person no longer has full, unmasked access to these books.', qn.id)])
    return 'failed'
  }
  const { text, html } = questionBody(qn, questionLink(env, qn.id), !!await pantryAddress(db, env), s.business), id = uid()
  // An automatic email claims its one attempt just before it goes out.
  const authorized = async () => {
    if (!budget || mailState(env) !== 'ready') return true
    const { at, settings, runs } = budget, day = at.slice(0, 10)
    const claim = await db.prepare(`INSERT INTO pt_question_mail_attempts (id, question_id, attempted_at)
      SELECT ?, p.id, ? FROM pt_questions p WHERE p.id = ? AND p.revision = ? AND p.status = 'open' AND p.email_status IN ('', 'failed')
      AND ${ordinaryRecipient} AND ${noAttemptToday} AND ${mailRoom} AND ${runs.sql}`).bind(id, at, qn.id, qn.revision, day, settings.revision, day, ...runs.params).run()
    return claim.meta.changes === 1
  }
  const sent = to ? await deliver(env, db, to, questionSubject(qn), text, html, undefined, { id, authorized }) : { status: 'no-mail' as const, detail: 'The owner has no email address.' }
  if (!sent) return null
  await run(db, [q('UPDATE pt_questions SET email_status = ?, emailed_at = ?, emailed_to = ?, email_detail = ? WHERE id = ?', sent.status, sent.status === 'sent' ? now() : null, to || null, sent.detail, qn.id),
    ...(sent.status === 'sent' ? [say(qn.id, AGENT.email, 'agent', `Emailed this question to ${to}.`)] : [])])
  return sent.status
}

type CardholderRequest = Question & { card: CardholderCharge }

export async function waitingForCardholders(db: D1Database, due: string) {
  const rows = await all(db, `SELECT p.*, card.email AS card_email, card.assignment_revision, card.card_name, card.number_last4, card.amount_cents AS card_amount
    FROM pt_questions p JOIN (${cardholderCharge}) card ON card.id = p.subject_id
    WHERE p.kind = 'missing-receipt' AND p.subject_kind = 'journal' AND p.status = 'open'
      AND (p.receipt_card_revision IS NOT card.assignment_revision OR
        (p.receipt_card_replied_at IS NULL AND p.receipt_card_attempted_at <= ?))
    ORDER BY p.receipt_card_attempted_at, p.asked_at, p.record_date, p.id LIMIT 20`, due)
  return rows.map((r): CardholderRequest => ({ ...parse(r), card: {
    id: r.subject_id, email: r.card_email, assignment_revision: r.assignment_revision,
    card_name: r.card_name, number_last4: r.number_last4, amount_cents: r.card_amount,
  } }))
}

export async function emailCardholder(env: Bindings, qn: CardholderRequest, { settings, at, runs }: Budget) {
  const db = env.DB, { card } = qn
  const same = qn.receipt_card_revision === card.assignment_revision
  const reminder = same && !!qn.emailed_at
  const [link, replyKey, { from }, replyTo] = await Promise.all([
    cardholderUploadLink(env, qn, card.assignment_revision), cardholderReplyKey(env, qn, card.assignment_revision), sender(db, env), pantryAddress(db, env),
  ])
  const title = `${reminder ? 'Reminder: receipt' : 'Receipt'} for your card ending ${card.number_last4}`
  const prompt = `${qn.question} Card ending ${card.number_last4}.`
  const how = replyTo ? 'Reply to this email with the receipt attached, or use the private upload link.' : 'Use the private upload link to send a photo or PDF.'
  // Claim this attempt before contacting the mail provider. Concurrent checks
  // cannot send the same email; an interrupted attempt waits a full interval.
  const [claim] = await db.batch([
    db.prepare(`UPDATE pt_questions SET receipt_card_revision = ?, receipt_card_attempted_at = ?,
        receipt_card_replied_at = ?, emailed_to = ?, emailed_at = ?, email_status = 'held', email_detail = ?
      WHERE id = ? AND revision = ? AND status = 'open' AND receipt_card_revision IS ?
        AND receipt_card_attempted_at IS ? AND receipt_card_replied_at IS ? AND ${mailRoom} AND ${cardholderStillAssigned} AND ${runs.sql}`)
      .bind(card.assignment_revision, at, same ? qn.receipt_card_replied_at : null, card.email, reminder ? qn.emailed_at : null,
        'Awaiting confirmation from the mail provider.', qn.id, qn.revision, qn.receipt_card_revision, qn.receipt_card_attempted_at,
        qn.receipt_card_replied_at, settings.revision, at.slice(0, 10), qn.subject_id, card.assignment_revision, card.email, ...runs.params),
    db.prepare(`INSERT INTO pt_question_mail_attempts (id, question_id, attempted_at) SELECT ?, ?, ? WHERE changes() = 1`).bind(uid(), qn.id, at),
  ])
  if (claim.meta.changes !== 1) return null

  const sent = await deliver(env, db, card.email, `${title} [Receipt ${replyKey}] ${subjectRef(qn.ref)}`,
    `${prompt}\n\n${how}\n${link}\n`,
    `<p>${escapeHtml(prompt)}</p><p>${how}</p><p><a href="${escapeHtml(link)}">Send your receipt</a></p>`, { from, replyTo })
  if (!sent) return null
  await run(db, [
    q(`UPDATE pt_questions SET email_status = ?, emailed_at = ?, email_detail = ?
      WHERE id = ? AND receipt_card_revision = ? AND receipt_card_attempted_at = ?`,
    sent.status, sent.status === 'sent' ? at : reminder ? qn.emailed_at : null, sent.detail, qn.id, card.assignment_revision, at),
    ...(sent.status === 'sent' ? [say(qn.id, AGENT.email, 'agent', `Emailed ${reminder ? 'a receipt reminder' : 'a receipt request'} to ${card.email}.`)] : []),
  ])
  return sent.status
}

/** Reuse the original reference so a reply goes to the same question. */
export async function emailQuestionReminder(env: Bindings, qn: Question, to: string, attempt: { id: string; authorized: () => Promise<boolean> }) {
  const db = env.DB, s = await sender(db, env)
  const { text, html } = questionBody(qn, questionLink(env, qn.id), !!await pantryAddress(db, env), s.business)
  return deliver(env, db, to, `Reminder: ${questionSubject(qn)}`, text, html, undefined, attempt)
}

/** After a reply Pantry read from the recipient's words: what waits for confirmation in Pantry. */
async function emailConfirmation(env: Bindings, db: D1Database, qn: Question, message: string, readByAi = false) {
  const to = qn.assignee || await ownerEmail(db, env), link = questionLink(env, qn.id)
  const text = `${message}\n\nEmail replies cannot apply this change. Open it in Pantry to confirm: ${link}\n`
  await deliver(env, db, to, `Re: ${questionSubject(qn)}`, text, `<p>${escapeHtml(message)}</p><p>Email replies cannot apply this change.</p><p><a href="${escapeHtml(link)}">Open it in Pantry to confirm</a></p>`,
    undefined, { id: uid(), authorized: async () => !readByAi || !await heldBy(env) })
}

type Parsed = { from: string | null; subject: string; text: string | null; html: string | null; attachments: { filename: string; contentType: string; content: Uint8Array }[] }
const MAX_REPLY_BYTES = 12_000_000
const LIMITS = { maxRawBytes: MAX_REPLY_BYTES, maxBodyBytes: 2_000_000, maxAttachments: 20, maxAttachmentBytes: MAX_REPLY_BYTES, maxTotalAttachmentBytes: MAX_REPLY_BYTES }
const parseMime = parseBaseMime as (bytes: Uint8Array, limits: typeof LIMITS, envelope?: { from: string; to: string }) => Parsed

/** An email's HTML as text. Each pattern reads the message once: a tag ends at the next `<`, an unclosed style or script at the end. */
export const stripHtml = (html: string) => html.replace(/<(style|script)(?=[\s/>])[\s\S]*?(<\/\1\s*>|$)/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^<>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#36;|&dollar;/g, '$').replace(/&quot;/g, '"').replace(/&#39;/g, "'")

/** The words the owner typed, without the quoted question below them. */
export function replyText(m: { text: string | null; html: string | null }) {
  const body = (m.text ?? stripHtml((m.html ?? '').replace(/<blockquote[\s\S]*$/i, ' '))).replace(/\r\n/g, '\n')
  const kept: string[] = []
  for (const line of body.split('\n')) {
    if (/^\s*>/.test(line) || /^On .+wrote:\s*$/.test(line.trim()) || /^-{2,}\s*Original Message/i.test(line.trim()) || /^_{5,}/.test(line.trim()) || /^From: .+/.test(line.trim())) break
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export type ReplyOutcome = { result: 'not-mine' } | { result: 'refused'; reason: string } | { result: 'filed' | 'answered' | 'confirm' | 'unclear' | 'automatic'; question: string }

/** Mail a machine sent (an out-of-office note, a bounce, a bulk message) answers nothing. */
function automatic(raw: Uint8Array, envelopeFrom?: string) {
  const headers = entity(raw).headers as Map<string, string>
  return /^(<>)?$/.test(envelopeFrom ?? 'unknown') || !/^no\s*(;|$)/i.test(headers.get('auto-submitted') ?? 'no') || /\b(bulk|auto_reply|junk)\b/i.test(headers.get('precedence') ?? '')
}

async function receiveCardholderReply(env: Bindings, qn: Question, m: Parsed, envelopeFrom?: string): Promise<ReplyOutcome> {
  const db = env.DB, card = await currentCardholder(db, qn), from = m.from?.toLowerCase()
  if (!card || !from || from !== card.email || (envelopeFrom && envelopeFrom.toLowerCase() !== from) ||
      qn.receipt_card_revision !== card.assignment_revision || qn.emailed_to !== from) {
    return { result: 'refused', reason: 'Only the current cardholder can reply to this receipt request' }
  }
  const replyKey = /\[Receipt ([0-9a-f]{32})\]/.exec(m.subject ?? '')?.[1]
  if (!replyKey || replyKey !== await cardholderReplyKey(env, qn, card.assignment_revision)) {
    return { result: 'refused', reason: 'Reply to the current receipt request or use its upload link' }
  }
  if (!OPEN.includes(qn.status)) return { result: 'answered', question: qn.id }
  const file = m.attachments.find(a => isCardholderReceipt(a.content, a.contentType))
  if (file) {
    await attachCardholderReceipt(db, qn, card, { name: file.filename || 'receipt', mediaType: file.contentType, bytes: file.content }, 'email')
    return { result: 'filed', question: qn.id }
  }
  if (m.attachments.length) return { result: 'refused', reason: 'Attach the receipt as a photo or PDF up to 1.5 MB' }
  const words = replyText(m)
  if (!words) return { result: 'unclear', question: qn.id }
  await run(db, [
    guard(cardholderStillAssigned, qn.subject_id, card.assignment_revision, card.email),
    q("UPDATE pt_questions SET receipt_card_replied_at = ?, revision = ? WHERE id = ? AND revision = ? AND status IN ('open', 'confirm')", now(), uid(), qn.id, qn.revision), changed(),
    say(qn.id, from, 'email', words),
  ])
  return { result: 'answered', question: qn.id }
}

/** One message delivered to the Pantry address (receipts/mail.ts asks here first). Anything without a question reference is not a reply. */
export async function receiveReply(env: Bindings, raw: Uint8Array, envelopeFrom?: string): Promise<ReplyOutcome> {
  const db = env.DB
  let m: Parsed
  try { m = parseMime(raw, LIMITS) } catch { return { result: 'not-mine' } }
  // Older messages still use the original reply marker.
  const ref = /^[\s\S]*\[(?:Books|Pantry) ([A-Z2-9]{10})\]/.exec(m.subject ?? '')?.[1]
  if (!ref) return { result: 'not-mine' }
  const row = await one(db, 'SELECT * FROM pt_questions WHERE ref = ?', ref)
  if (!row) return { result: 'not-mine' }
  const qn = parse(row)
  if (automatic(raw, envelopeFrom)) return { result: 'automatic', question: qn.id }
  if (qn.receipt_card_revision || await currentCardholder(db, qn)) return receiveCardholderReply(env, qn, m, envelopeFrom)
  const owner = await ownerEmail(db, env), from = String(m.from ?? '').toLowerCase()
  const recipient = qn.assignee || owner
  if (!from || from !== recipient || (qn.emailed_to && from !== qn.emailed_to)) return { result: 'refused', reason: 'Only the question’s recipient answers by email' }
  const by = from === owner ? ownerByEmail(owner) : await memberByEmail(db, from), words = replyText(m)
  if (!by || !financialQuestionAllowed(by)) return { result: 'refused', reason: 'The recipient no longer has full, unmasked access to these books' }
  // The person hears once that an answer from their address waits for their yes; a later reply only changes what waits.
  const waits = async (question: Question, message: string, readByAi = false): Promise<ReplyOutcome> => {
    if (qn.status === 'open') await emailConfirmation(env, db, question, message, readByAi)
    return { result: 'confirm', question: qn.id }
  }
  if (!OPEN.includes(qn.status)) {
    await run(db, [say(qn.id, by.audit.email, 'email', words || '(an empty reply)'), say(qn.id, AGENT.email, 'agent', 'This question was already settled, so the reply changed nothing.')])
    return { result: 'answered', question: qn.id }
  }
  const file = qn.kind === 'missing-receipt' ? m.attachments.find(a => receiptFileType.test(a.contentType) && a.content.length <= receiptFileLimit) : null
  if (file) return waits(await answer(env, db, qn.id, { document: { name: file.filename || 'receipt', mediaType: file.contentType, bytes: file.content }, note: words.slice(0, 500) }, by), 'Pantry kept the file from your email. Look at it in Pantry before it is attached.')
  if (qn.status === 'confirm' && /^(yes|y|yep|yeah|ok|okay|sure|do it|file it|approve|no|nope|not now|leave it)\b/i.test(words)) {
    await run(db, [by.authority('record'), say(qn.id, by.audit.email, 'email', words), say(qn.id, AGENT.email, 'agent', 'For your security, this answer still waits for confirmation in Pantry.')])
    return { result: 'confirm', question: qn.id }
  }
  const numbered = /^(\d{1,2})\b[.):]?\s*([\s\S]*)$/.exec(words)
  if (numbered) {
    const number = Number(numbered[1]), choice = qn.kind === 'missing-receipt' ? qn.choices[number === 1 ? 0 : number - 2] : qn.choices[number - 1], rest = numbered[2].trim()
    if (choice) {
      const remember = /\balways\b|\bfrom now on\b|\bevery time\b/i.test(rest)
      const note = rest.replace(/\balways\b|\bfrom now on\b|\bevery time\b/gi, '').replace(/^[\s,.;:—-]+/, '').trim()
      if (choice.action.type !== 'no-receipt' || note) {
        const done = await answer(env, db, qn.id, { choice: choice.id, remember, note, words }, by)
        return waits(done, `Review this answer in Pantry before confirming it: ${done.pending!.label}.${done.pending!.effects ? effectMessage(done.pending!.effects) : ''}`)
      }
    }
  }
  if (!words) {
    await run(db, [say(qn.id, by.audit.email, 'email', '(an empty reply)'), say(qn.id, AGENT.email, 'agent', 'The reply had no answer in it; the question is still open.')])
    return { result: 'unclear', question: qn.id }
  }
  const heard = await hear(env, db, qn.id, words, by)
  return heard.result === 'confirm' ? waits(heard.question, heard.message, true) : { result: heard.result, question: qn.id }
}

/** Replies in someone's own words that came while the AI was held (`hear` marks them): each is claimed and read once, if its
 * sender still answers the question. A claimed one whose reading is lost stays in the thread for a person. */
export async function takeUpReplies(env: Bindings) {
  const db = env.DB, rows = await all(db, "SELECT * FROM pt_questions WHERE status IN ('open', 'confirm') AND json_extract(pending, '$.waits.words') IS NOT NULL ORDER BY asked_at LIMIT 5")
  for (const qn of rows.map(parse)) {
    const { waits: { words, from }, ...pending } = qn.pending!, owner = await ownerEmail(db, env), runs = await aiRuns(env)
    const by = from === owner ? ownerByEmail(owner) : await memberByEmail(db, from)
    const mayAnswer = by && from === (qn.assignee || owner) && (!qn.emailed_to || from === qn.emailed_to) && financialQuestionAllowed(by) && !await currentCardholder(db, qn)
    const [claimed] = await run(db, [
      q(`UPDATE pt_questions SET pending = ?, revision = ? WHERE id = ? AND revision = ? AND status = ? AND ${runs.sql}`,
        Object.keys(pending).length ? JSON.stringify(pending) : null, uid(), qn.id, qn.revision, qn.status, ...runs.params),
      q(`INSERT INTO pt_question_messages (id, question_id, at, author, via, body) SELECT ?, ?, ?, ?, 'agent', ? WHERE changes() = 1`, uid(), qn.id, now(), AGENT.email,
        mayAnswer ? 'Pantry’s own AI goes on and reads the answer that came by email meanwhile.' : 'The answer that came by email meanwhile was not read: its sender no longer answers this question.')])
    if (claimed.meta.changes !== 1 || !mayAnswer) continue
    try {
      const heard = await hear(env, db, qn.id, words, by, true)
      if (heard.result === 'confirm' && qn.status === 'open') await emailConfirmation(env, db, heard.question, heard.message, true)
    } catch (error) { if (!(error instanceof Fault)) console.error(error) }
  }
}

/** Count the actual automatic attempts, including a provider refusal or timeout. */
export async function attemptedToday(db: D1Database, at: string) {
  return Number((await one(db, 'SELECT COUNT(*) AS n FROM pt_question_mail_attempts WHERE attempted_at >= ?', at.slice(0, 10)))?.n ?? 0)
}

export async function waitingForEmail(db: D1Database, at: string) {
  return (await all(db, `SELECT p.* FROM pt_questions p WHERE p.status = 'open' AND p.email_status IN ('', 'failed')
    AND ${ordinaryRecipient} AND ${noAttemptToday} ORDER BY p.asked_at, p.record_date LIMIT 20`, at.slice(0, 10))).map(parse)
}
