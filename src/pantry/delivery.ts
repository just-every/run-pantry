import { autopayHolding } from './autopay'
import { noticeMailFence, noticeMailState } from './autopay/mail-controls'
// Sending invoices. An issued invoice goes to the customer by email with its
// PDF attached and a link to its customer page; every message is a delivery
// row written before the send and finished with the provider's answer, so a
// reminder step is claimed once. Reminders follow the business's schedule
// (days before or after the due date) and stop once the invoice is paid.
import { runtimeBindings, type Bindings } from '../auth.server'
import { operatorMail, mailOff } from '../mail.server.mjs'
import { authority, ownerEmail, pantry, who } from './access'
import { addDays, daysBetween, longDay, now, optionalText, requireThat, sha256, text, uid, moneyText, type Data } from './core'
import { all, audit, changed, guard, one, q, run, type AuditActor, type Sql } from './db'
import { invoice } from './invoices'
import { customerRecipients } from './customer-profile'
import { ensureLink, invoiceLinkCommands } from './invoice-links'
export { ensureLink } from './invoice-links'
import { buildInvoiceDocument, currentCopy, issuedDocument, pdfName } from './invoice-documents'
import { invoicePdf } from './invoice-pdf'
import { customerReminderDays, reminderDays, reminderWording, renderReminder } from './reminder-content'
import { claimReminderBatch, PAID_AHEAD, reminderBatchClaim, reminderEligible, stillToSend, type ReminderBatch } from './reminder-claims'
import { customerMoney, showsWrongCurrency } from './currency/own-invoice'
import { statementAccounts } from './missing-costs'
import { invoiceLead, invoiceSubject, mailBody, mailRelayed } from './invoice-mail'
import type { Command, Context } from './context'
import { companyTimeZone } from './first-run'
import { businessDay, companyZone, timeZones } from './time-zone'
import { NEVER_AGAIN } from './mail-refusals'

type MailResult = { status: 'accepted' | 'rejected' | 'rate_limited' | 'uncertain' | 'development'; provider: string; providerMessageId: string | null; code?: string; reason?: string }
type InvoiceMailer = { send(message: Data): Promise<MailResult> }

type Sending = { reminder_subject: string; reminder_body: string; reminders_on: number; reminder_days: number[]; time_zone: string; reply_to: string; revision: string; updated_by: string | null; updated_at: string | null }

export async function sendingSettings(db: D1Database): Promise<Sending> {
  const s = (await one(db, 'SELECT * FROM pt_sending WHERE id = 1'))!
  return { ...s, reminder_days: JSON.parse(s.reminder_days) } as Sending
}

export { businessDay }

export const customerLink = (env: Bindings, token: string) => `${runtimeBindings(env).AUTH_ORIGIN}/i/${token}`

/** The PDF and the customer page show the same facts. */
export async function invoiceDocument(db: D1Database, inv: Data) {
  return ['issued','void'].includes(inv.status) ? (await issuedDocument(db, inv.id)).document : buildInvoiceDocument(db, inv)
}

/** The mail pantry.invoice.send would send now, for the owner to read. Its private link is the customer's alone. */
export async function invoiceMail(env: Bindings, db: D1Database, inv: Data) {
  const issued = await issuedDocument(db, inv.id), money = await customerMoney(db, inv, issued.document), { business } = issued.document, copy = !!await currentCopy(db, inv, issued)
  const { text } = await mailBody(env, db, inv, issued, money, { lead: invoiceLead(inv, business, money), link: '[the customer’s private link]', replyAddress: (await sendingSettings(db)).reply_to, copy })
  return { money, currency: issued.document.currency as string | undefined, attachment: mailRelayed(env) ? null : `${inv.number}.pdf${copy ? ` and ${pdfName(inv.number, true)}` : ''}`, text: `Subject: ${invoiceSubject(inv, business, money)}\n\n${text.trim()}` }
}

/** Counted on the day it is sent. A late run sends a step whose own day has passed. */
function reminderSubject(number: string, late: number, business: string) {
  const when = late < 0 ? `is due in ${-late} day${late === -1 ? '' : 's'}` : late === 0 ? 'is due today' : `is ${late} day${late === 1 ? '' : 's'} overdue`
  return `Reminder: invoice ${number} from ${business} ${when}`
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** The refusal that ended mail to this person, or ''. Only the person can take it back, so no later send asks again. */
export async function stoppedBy(db: D1Database, recipient: string): Promise<string> {
  return (await one(db, 'SELECT detail FROM pt_deliveries WHERE lower(recipient) = ? AND detail IN (SELECT value FROM json_each(?)) LIMIT 1', recipient, JSON.stringify(NEVER_AGAIN)))?.detail ?? ''
}

async function sendable(db: D1Database, inv: Data) {
  requireThat(inv.status !== 'void', 'This invoice is void; there is nothing to send', 409)
  requireThat(inv.kind === 'invoice' && inv.status === 'issued', 'Issue the invoice before sending it', 409)
  // A customer who paid ahead still needs the invoice, so it goes out once, saying that it is paid.
  // One that a credit settled does not: the customer paid less than it asks.
  requireThat(inv.open_cents > 0 || !inv.sent_at && await one(db, `SELECT 1 FROM pt_invoices i WHERE i.id = ? AND ${PAID_AHEAD}`, inv.id), 'This invoice is paid; there is nothing to send', 409)
}

const STILL_TO_SEND = `${stillToSend} AND EXISTS (SELECT 1 FROM pt_invoices WHERE id = ? AND reminders_paused = 0)`

/** What an agent may email: an invoice still owed, or paid before it was sent, that nobody is paying, disputing or has asked to leave alone. */
export async function agentSendable(db: D1Database, inv: Data) {
  await sendable(db, inv)
  requireThat(!inv.reminders_paused, 'Reminders for this invoice are stopped; a person decides whether to send it', 409)
  requireThat(!inv.sent_at || await one(db, "SELECT 1 FROM pt_deliveries WHERE invoice_id = ? AND kind = 'invoice' AND status = 'accepted' LIMIT 1", inv.id), 'The customer already has this invoice another way', 409)
  requireThat(await one(db, `SELECT 1 WHERE ${STILL_TO_SEND}`, inv.id, inv.id), 'This invoice is being paid, is disputed or is no longer pursued', 409)
}

function sendingMail(env: Bindings) {
  const mailer = operatorMail(runtimeBindings(env)) as unknown as InvoiceMailer | undefined
  requireThat(mailer, 'No mail provider is set up for this installation, so Pantry cannot send email. Set MAIL_PROVIDER and MAIL_API_KEY when you deploy.', 409)
  requireThat(!mailOff(runtimeBindings(env)), 'Email is off for this installation (it was deployed with MAIL_PROVIDER=none), so Pantry cannot send email. Deploy again with a mail provider to send it.', 409)
  return mailer
}

/**
 * Send one message about an issued invoice to one recipient and record it.
 * Returns the delivery row. A reminder whose step (or day) is already claimed
 * returns null without sending. `claimed` is a delivery its caller already recorded.
 */
export async function deliver(env: Bindings, db: D1Database, actor: AuditActor, invoiceId: string, recipient: string, kind: 'invoice' | 'reminder', step: number | null = null, approved?:{subject:string;body:string;claim:Sql[];onClaim:(id:string)=>Sql[]}, batch?: ReminderBatch, claimed?: string): Promise<Data | null> {
  recipient = recipient.trim().toLowerCase()
  const mailer = sendingMail(env)
  if (claimed && !await one(db, `SELECT 1 WHERE ${STILL_TO_SEND}`, invoiceId, invoiceId)) {
    // Voided, paid or stopped since the claim. Nothing was asked of the provider, so the delivery ends here.
    await run(db, [q("UPDATE pt_deliveries SET status='failed',detail=?,finished_at=? WHERE id=? AND status='sending'", 'The invoice changed before it was sent', now(), claimed),
      audit(actor, 'invoice.send', 'invoice', invoiceId, { recipient, status: 'failed', step })])
    return one(db, 'SELECT * FROM pt_deliveries WHERE id = ?', claimed)
  }
  const inv = await invoice(db, invoiceId)
  requireThat(inv.kind === 'invoice' && inv.status === 'issued', 'Issue the invoice before sending it', 409)
  const token = await ensureLink(db, inv.id), link = customerLink(env, token)
  const retained = await issuedDocument(db, inv.id), doc = retained.document, pdf = retained.pdf, settings = await sendingSettings(db)
  const mailControl = kind === 'reminder' ? await noticeMailState(db, inv.customer_id, recipient, settings.time_zone) : null
  if (mailControl?.row && mailControl.status === 'queued') return null
  const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', inv.customer_id))!
  const merge = (value: string) => renderReminder(value, inv, doc.business, customer.name, link)
  const money = await customerMoney(db, inv, doc), copy = await currentCopy(db, inv, retained)
  const reminderBatch = batch ?? { id: uid(), day: businessDay(settings.time_zone) }, late = daysBetween(inv.due_date, reminderBatch.day)
  const subject = approved?.subject ?? (kind === 'reminder' && settings.reminder_subject ? merge(settings.reminder_subject) : null) ?? (kind === 'invoice' ? invoiceSubject(inv, doc.business, money) : reminderSubject(inv.number, late, doc.business))
  const id = claimed ?? uid()
  if (!claimed) try {
    const claim=q("INSERT INTO pt_deliveries (id, invoice_id, kind, step, recipient, subject, status, attachment_sha256, sent_by, at,reminder_day,reminder_cycle) VALUES (?, ?, ?, ?, ?, ?, 'sending', ?, ?, ?,?,(SELECT reminder_cycle FROM pt_invoices WHERE id=?))",id,inv.id,kind,step,recipient,subject,retained.sha256,actor.email,now(),kind==='reminder'?reminderBatch.day:null,inv.id)
    const fence = kind === 'reminder' ? [guard(reminderEligible, inv.id), ...(batch ? [guard('EXISTS(SELECT 1 FROM pt_reminder_batches WHERE invoice_id=? AND day=? AND id=?) AND EXISTS(SELECT 1 FROM pt_invoices WHERE id=? AND reminders_paused=0)', inv.id, batch.day, batch.id, inv.id)] : [reminderBatchClaim(inv.id, reminderBatch), changed()])] : []
    await run(db, [...(approved?.claim ?? []), ...fence, claim, ...(approved?.onClaim(id) ?? [])])
  } catch (error) {
    if (kind === 'reminder' && (/UNIQUE/i.test(String((error as Error).message)) || String((error as Error).message).startsWith('That record already exists: '))) return null
    throw error
  }
  if (mailControl?.row && mailControl.status === 'suppressed') {
    await run(db, [q("UPDATE pt_deliveries SET status='suppressed',detail=?,finished_at=? WHERE id=?", mailControl.detail, now(), id), audit(actor, 'invoice.remind', 'invoice', inv.id, { recipient, status:'suppressed', step })])
    return one(db, 'SELECT * FROM pt_deliveries WHERE id=?', id)
  }
  const lead = approved?.body ?? (kind === 'reminder' && settings.reminder_body ? merge(settings.reminder_body) : null) ?? (kind === 'invoice' ? invoiceLead(inv, doc.business, money) : `This is a reminder that invoice ${inv.number} from ${doc.business} ${late < 0 ? `is due on ${longDay(inv.due_date)}` : late === 0 ?'is due today' : `was due on ${longDay(inv.due_date)}`}. ${moneyText(inv.open_cents)} is still open. If you have already paid it, you can ignore this reminder.`)
  const relayed = mailRelayed(env), { text: textBody, closing, replyTo } = await mailBody(env, db, inv, retained, money, { lead, link, replyAddress: settings.reply_to, copy: !!copy })
  const html = `<p>${escapeHtml(lead)}</p><p><a href="${escapeHtml(link)}">View invoice ${escapeHtml(inv.number)}</a></p><p>${escapeHtml(closing)}</p>`
  const fromName = doc.business.replace(/[<>"\\,;:@()[\]]/g, '').trim()
  const from = String(env.MAIL_FROM ?? '').trim()
  let result: MailResult | null = null, detail = '', held = false
  try {
    requireThat(from, 'MAIL_FROM is not set for this installation', 409)
    const stopped = await stoppedBy(db, recipient)
    requireThat(!stopped, stopped, 409)
    const live = kind === 'reminder' ? await noticeMailState(db, inv.customer_id, recipient, (await sendingSettings(db)).time_zone) : null
    if (live?.row && live.status !== 'ready') { held = true; detail = live.detail }
    else {
      if (live?.row) await run(db, [noticeMailFence(inv.customer_id, recipient, live.row.revision)])
      result = await mailer.send({
      deliveryId: id, from: fromName ? `${fromName} <${from.replace(/^.*<([^>]+)>.*$/, '$1')}>` : from, to: [recipient], subject, text: textBody, html,
      ...(relayed ? { messageKey: id } : { replyTo, attachments: [{ filename: `${inv.number}.pdf`, contentType: 'application/pdf', content: pdf },
        ...(copy ? [{ filename: pdfName(inv.number, true), contentType: 'application/pdf', content: invoicePdf(copy) }] : [])] }),
      })
      detail = [result.code, result.reason].filter(Boolean).join(':')
    }
  } catch (error) {
    // The mail module refuses a malformed message with a MailValidationError naming its code.
    const mailCode = (error as Error)?.name === 'MailValidationError' ? (error as Data).code : null
    if (!mailCode && !(error instanceof Error && 'status' in error)) throw error
    detail = mailCode ? `The message was refused before sending (${mailCode})` : (error as Error).message
  }
  const status = held ? 'suppressed' : !result ? 'failed' : result.status === 'development' ? 'suppressed' : result.status
  if (result?.status === 'development') detail = 'Local runs send no email; deploy with a mail provider to send it'
  await run(db, [
    q('UPDATE pt_deliveries SET status = ?, provider = ?, provider_message_id = ?, detail = ?, finished_at = ? WHERE id = ?', status, result?.provider ?? '', result?.providerMessageId ?? null, detail, now(), id),
    ...(status === 'accepted' && kind === 'invoice' ? [q('UPDATE pt_invoices SET sent_at = COALESCE(sent_at, ?) WHERE id = ?', now(), inv.id)] : []),
    audit(actor, kind === 'invoice' ? 'invoice.send' : 'invoice.remind', 'invoice', inv.id, { recipient, status, step }),
  ])
  return (await one(db, 'SELECT * FROM pt_deliveries WHERE id = ?', id))!
}

function recipients(raw: unknown, defaults: string[]) {
  const list = (typeof raw === 'string' ? raw.split(/[,;\s]+/) : Array.isArray(raw) ? raw : []).map(x => String(x).trim().toLowerCase()).filter(Boolean)
  const out = [...new Set(list.length ? list : defaults.map(r => r.trim().toLowerCase()).filter(Boolean))]
  requireThat(out.length, "Add the customer's email address, or name who should receive the invoice")
  requireThat(!list.length || out.length <= 5, 'Send to at most five addresses at a time')
  for (const r of out) requireThat(/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(r), `${r} is not an email address`)
  return out
}

const sendInvoice: Command = { need: 'record', async run(c, b) {
  const inv = await invoice(c.db, text(b.id, 'Invoice'))
  await sendable(c.db, inv)
  requireThat(!await showsWrongCurrency(c.db, inv.id), 'Pantry’s copy of this invoice shows the book currency only, and the sale was made in another one. Send the customer your own document', 409)
  const customer = (await one(c.db, 'SELECT * FROM pt_contacts WHERE id = ?', inv.customer_id))!
  const to = recipients(b.to, customerRecipients(customer))
  await run(c.db, [authority(c.actor, 'record')])
  const deliveries = []
  for (const r of to) deliveries.push(await deliver(c.env, c.db, who(c.actor), inv.id, r, 'invoice'))
  return { deliveries, invoice: await invoice(c.db, inv.id) }
} }

const ANSWERED_OR_OPEN = "status IN ('accepted', 'sending', 'uncertain')"
export type Standing = { recipient: string; state: 'ready' | 'accepted' | 'unknown' | 'stopped'; detail: string; known: boolean }

/** Why no invoice can be emailed here, or null. */
export function mailUnavailable(env: Bindings): string | null {
  try { sendingMail(env); requireThat(String(env.MAIL_FROM ?? '').trim(), 'MAIL_FROM is not set for this installation', 409) } catch (error) { return (error as Error).message }
  return null
}

/** Where one invoice stands with each billing contact, and whether they had mail from the company before `asOf`. A send without a confirmed answer may have arrived. */
export async function invoiceStanding(db: D1Database, inv: Data, asOf = now()): Promise<Standing[]> {
  const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', inv.customer_id))!
  const sent = await all(db, `SELECT lower(recipient) AS recipient, status FROM pt_deliveries WHERE invoice_id = ? AND kind = 'invoice' AND ${ANSWERED_OR_OPEN}`, inv.id)
  const out: Standing[] = []
  for (const recipient of recipients(undefined, customerRecipients(customer))) {
    const mine = sent.filter(d => d.recipient === recipient), detail = await stoppedBy(db, recipient)
    const known = !!await one(db, "SELECT 1 FROM pt_deliveries WHERE lower(recipient) = ? AND status = 'accepted' AND at <= ? LIMIT 1", recipient, asOf)
    out.push({ recipient, detail, known, state: mine.some(d => d.status === 'accepted') ? 'accepted' : mine.length ? 'unknown' : detail ? 'stopped' : 'ready' })
  }
  return out
}

/** The billing addresses that an agent wrote by itself and to which, up to that moment, no person had sent or approved a mail. */
export async function agentAddresses(db: D1Database, customer: Data, asOf: string): Promise<string[]> {
  const byAgent = "a.actor_email >= 'agent:' AND a.actor_email < 'agent;'", people = "coalesce(json_array_length(a.detail, '$.business.approvers'), 0)"
  const writes = await all(db, `SELECT json_extract(a.detail, '$.before') AS before, json_extract(a.detail, '$.after') AS after FROM pt_audit a WHERE ${byAgent} AND a.subject_kind = 'customer' AND a.subject_id = ? AND ${people} = 0`, customer.id)
  const of = (row: string | null) => row ? customerRecipients(JSON.parse(row)) : []
  const written = new Set(writes.flatMap(w => of(w.after).filter(r => !of(w.before).includes(r)))), out: string[] = []
  for (const recipient of customerRecipients(customer).filter(r => written.has(r))) {
    // Only a person's own email stands in sent_by without a colon.
    const approved = await one(db, `SELECT 1 FROM pt_deliveries d WHERE lower(d.recipient) = ?1 AND d.at <= ?2 AND (instr(d.sent_by, ':') = 0
        OR EXISTS (SELECT 1 FROM pt_audit a WHERE a.actor_email = d.sent_by AND a.subject_kind = 'invoice' AND a.subject_id = d.invoice_id AND a.action = 'invoice.send' AND a.at <= ?2 AND ${people} > 0 AND lower(json_extract(a.detail, '$.recipient')) = ?1))
      UNION ALL SELECT 1 FROM pt_audit a WHERE ${byAgent} AND a.subject_kind = 'invoice' AND a.action = 'invoice.delivered-outside' AND a.at <= ?2 AND ${people} > 0 AND EXISTS (SELECT 1 FROM json_each(a.detail, '$.remindersTo') WHERE value = ?1) LIMIT 1`, recipient, asOf)
    if (!approved) out.push(recipient)
  }
  return out
}

/**
 * Send an issued invoice at most once to each billing contact. The delivery is
 * recorded with the authority before the provider is called, so a lost answer,
 * a restart or a second call finds it and does not send again.
 */
export const sendInvoiceOnce: Command = { need: 'record', async run(c, b) {
  const inv = await invoice(c.db, text(b.id, 'Invoice'))
  await agentSendable(c.db, inv)
  const unavailable = mailUnavailable(c.env)
  requireThat(!unavailable, unavailable ?? '', 409)
  const standing = await invoiceStanding(c.db, inv), ready = standing.filter(s => s.state === 'ready')
  requireThat(ready.length, 'There is nobody left to send this invoice to', 409)
  const issued = await issuedDocument(c.db, inv.id), at = now()
  const subject = invoiceSubject(inv, issued.document.business, await customerMoney(c.db, inv, issued.document))
  const claims = ready.map(s => ({ id: uid(), recipient: s.recipient }))
  await run(c.db, [authority(c.actor, 'record'), guard(STILL_TO_SEND, inv.id, inv.id), ...claims.flatMap(d => [
    guard(`NOT EXISTS (SELECT 1 FROM pt_deliveries WHERE invoice_id = ? AND kind = 'invoice' AND lower(recipient) = ? AND ${ANSWERED_OR_OPEN})`, inv.id, d.recipient),
    q(`INSERT INTO pt_deliveries (id, invoice_id, kind, recipient, subject, status, attachment_sha256, sent_by, at, reminder_cycle)
      VALUES (?, ?, 'invoice', ?, ?, 'sending', ?, ?, ?, (SELECT reminder_cycle FROM pt_invoices WHERE id = ?))`,
    d.id, inv.id, d.recipient, subject, issued.sha256, who(c.actor).email, at, inv.id)])])
  const outcomes = new Map<string, Data>()
  for (const d of claims) {
    // An unexpected failure leaves the claim open: its outcome is unknown, never "not sent".
    try { outcomes.set(d.recipient, (await deliver(c.env, c.db, who(c.actor), inv.id, d.recipient, 'invoice', null, undefined, undefined, d.id))!) }
    catch { outcomes.set(d.recipient, { status: 'uncertain', detail: '' }) }
  }
  return { invoice: inv, deliveries: standing.map(s => outcomes.get(s.recipient) ?? { status: s.state === 'unknown' ? 'uncertain' : s.state === 'accepted' ? 'accepted' : 'rejected', detail: s.detail }) }
} }

const pauseReminders: Command = { need: 'record', async run(c, b) {
  const inv = await invoice(c.db, text(b.id, 'Invoice'))
  const paused = b.paused === true || b.paused === 'true', reason = optionalText(b.reason, 'Reason', 300)
  await setReminderPause(c, inv.id, paused, reason)
  return invoice(c.db, inv.id)
} }

export async function setReminderPause(c: Context, id: string, paused: boolean, reason: string, ...checks: Sql[]) {
  await run(c.db, [authority(c.actor, 'record'), ...checks,
    q('UPDATE pt_invoices SET reminders_paused = ? WHERE id = ?', paused ? 1 : 0, id), changed(),
    audit(who(c.actor), paused ? 'invoice.reminders-paused' : 'invoice.reminders-resumed', 'invoice', id, reason ? { reason } : {})])
}

const sendingZones = (env: Bindings, current: string) => timeZones(current, env.RER_DEMO === '1' ? undefined : companyTimeZone())

const saveSending: Command = { need: 'owner', async run(c, b) {
  const current = await sendingSettings(c.db)
  requireThat(b.revision === current.revision, 'Sending settings changed; reload', 409)
  const days = reminderDays(b.reminderDays)
  const subject = reminderWording(b.reminderSubject, 'Reminder subject', 200, current.reminder_subject)
  const body = reminderWording(b.reminderBody, 'Reminder body', 5000, current.reminder_body)
  const zone = companyZone(b.timeZone)
  const replyTo = optionalText(b.replyTo, 'Reply-to address', 254).toLowerCase()
  requireThat(!replyTo || /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(replyTo), 'Enter a valid reply-to address')
  const on = b.remindersOn === true || b.remindersOn === 'true' || b.remindersOn === 'on'
  const sorted = [...new Set(days)].sort((x, y) => x - y)
  await run(c.db, [authority(c.actor, 'owner'),
    q('UPDATE pt_sending SET reminders_on = ?, reminder_days = ?, time_zone = ?, reply_to = ?, reminder_subject = ?, reminder_body = ?, revision = ?, updated_by = ?, updated_at = ? WHERE id = 1 AND revision = ?', on ? 1 : 0, JSON.stringify(sorted), zone, replyTo, subject, body, uid(), c.actor.email, now(), current.revision), changed(),
    audit(who(c.actor), 'sending.update', 'sending', '1', { remindersOn: on, reminderDays: sorted, timeZone: zone, reminderSubject: subject, reminderBody: body })])
  return sendingView(c.env, c.db)
} }

export const deliveryCommands: Record<string, Command> = {
  ...invoiceLinkCommands,
  'invoice.send': sendInvoice,
  'invoice.reminders': pauseReminders,
  'sending.save': saveSending,
}

export async function sendingView(env: Bindings, db: D1Database) {
  const e = runtimeBindings(env), mailer = operatorMail(e)
  const mail = !mailer || mailOff(e) ? 'none' : e.MAIL_PROVIDER === 'development' || e.RER_DEMO === '1' ? 'local' : 'ready'
  const settings = await sendingSettings(db)
  return { ...settings, zones: sendingZones(e, settings.time_zone), mail, from: mail === 'ready' ? e.MAIL_FROM ?? '' : '', ownerEmail: await ownerEmail(db, env) }
}

export async function deliveriesView(db: D1Database) {
  return all(db, 'SELECT d.*, i.number, c.name AS customer_name FROM pt_deliveries d JOIN pt_invoices i ON i.id = d.invoice_id JOIN pt_contacts c ON c.id = i.customer_id ORDER BY d.at DESC, d.id LIMIT 500')
}

/** The reminder step due today for an invoice, if any: the latest step reached and not yet sent (a late run sends only the latest). */
export function dueStep(dueDate: string, today: string, steps: number[], sent: number[]) {
  const reached = steps.filter(s => addDays(dueDate, s) <= today)
  if (!reached.length) return null
  const latest = Math.max(...reached)
  return sent.some(s => s >= latest) ? null : latest
}

/** The latest day of a schedule one sent reminder stands for: its own step, or the day it really went if that was later.
 * So a schedule changed afterwards never repeats what the customer has already read. */
export const coveredStep = (dueDate: string, sent: { step: number; day: string | null }) =>
  sent.day ? Math.max(sent.step, daysBetween(dueDate, sent.day)) : sent.step

/** A customer who got the invoice on its due date has just read that it is due today. Where a later reminder follows, the due-day one would only say it twice. */
const reminderSteps = (inv: { due_date: string; sent_at: string }, schedule: number[], timeZone: string) => {
  const later = schedule.filter(s => s > 0)
  return later.length && businessDay(timeZone, new Date(inv.sent_at)) === inv.due_date ? later : schedule
}

/** Why no reminder can come for an invoice whose reminders are on: money is being taken or disputed, nobody to write to, or an empty schedule. */
export type NoReminder = 'held' | 'no_contact' | 'no_days'

/** When each sent, open invoice's next reminder goes (today if one is due now). `ended` has those with no step left to send, and `none` those that never had one.
 * Given one invoice, only that one, as if the customer had it on its `sent_at`. */
export async function reminderPlans(db: D1Database, only?: { id: string; sent_at: string }) {
  const settings = await sendingSettings(db), today = businessDay(settings.time_zone), plans: Record<string, string | null> = {}, ended: string[] = [], none: Record<string, NoReminder> = {}
  if (!settings.reminders_on) return { today, on: false, days: settings.reminder_days, plans, ended, none }
  const sent = await all<{ invoice_id: string; step: number; day: string | null; recipient: string }>(db, "SELECT d.invoice_id, d.step, d.reminder_day AS day, d.recipient FROM pt_deliveries d JOIN pt_invoices i ON i.id=d.invoice_id WHERE d.kind = 'reminder' AND d.step IS NOT NULL AND d.reminder_cycle=i.reminder_cycle AND d.invoice_id=coalesce(?, d.invoice_id)", only?.id ?? null)
  const invoices = await all<{ id: string; customer_id: string; due_date: string; sent_at: string }>(db, `SELECT id, customer_id, due_date, coalesce(?, sent_at) AS sent_at FROM pt_invoices
    WHERE kind = 'invoice' AND status = 'issued' AND void_date IS NULL AND coalesce(?, sent_at) IS NOT NULL AND reminders_paused = 0 AND id = coalesce(?, id)`, only?.sent_at ?? null, only?.sent_at ?? null, only?.id ?? null)
  for (const inv of invoices) {
    const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', inv.customer_id))!
    if (!await one(db, `SELECT 1 WHERE ${reminderEligible}`, inv.id)) {
      plans[inv.id] = null
      // Paid in full is no hold.
      if (await one(db, `SELECT 1 WHERE EXISTS (SELECT 1 FROM pt_stripe_payments WHERE invoice_id = ?1 AND (status = 'processing' OR disputed_cents > 0)) OR EXISTS (SELECT 1 FROM pt_collection_cases WHERE invoice_id = ?1 AND status IN ('disputed', 'stopped'))`, inv.id)) none[inv.id] = 'held'
      continue
    }
    const batch = await one(db, 'SELECT 1 FROM pt_reminder_batches WHERE invoice_id=? AND day=?', inv.id, today)
    const schedule = reminderSteps(inv, customerReminderDays(customer, settings.reminder_days), settings.time_zone)
    const recipients = customerRecipients(customer)
    const dates = recipients.flatMap(recipient => {
      const steps = sent.filter(r => r.invoice_id === inv.id && r.recipient.toLowerCase() === recipient.toLowerCase()).map(r => coveredStep(inv.due_date, r))
      const step = dueStep(inv.due_date, today, schedule, steps)
      // As in sendDueReminders, a step more than 30 days old no longer goes out.
      if (step !== null && daysBetween(inv.due_date, today) - step <= 30) return [batch ? addDays(today, 1) : today]
      return schedule.filter(d => !steps.some(x => x >= d)).map(d => addDays(inv.due_date, d)).filter(d => d > today)
    })
    plans[inv.id] = dates.sort()[0] ?? null
    if (!recipients.length) none[inv.id] = 'no_contact'
    else if (!schedule.length) none[inv.id] = 'no_days'
    else if (!dates.length) ended.push(inv.id)
  }
  return { today, on: true, days: settings.reminder_days, plans, ended, none, bank: await bankSeen(db) }
}

/** How far the bank's word reaches: `through` is the day every account with a statement or feed covers, `latest` the furthest, `without` the
 * accounts with neither. `connected` only when each of them synced within the day. Which account a customer pays into is not known. */
async function bankSeen(db: D1Database): Promise<{ connected: boolean; through: string | null; latest: string | null; without: number }> {
  const ids = (await statementAccounts(db)).map(a => a.id)
  const rows = await all<{ through: string | null; fresh: number }>(db, `SELECT nullif(max(coalesce((SELECT max(s.end_date) FROM pt_statements s WHERE s.bank_account_id = b.id), ''), coalesce((SELECT max(substr(f.last_synced_at, 1, 10)) FROM pt_feed_accounts f WHERE f.bank_account_id = b.id), '')), '') AS through,
      EXISTS (SELECT 1 FROM pt_feed_accounts f JOIN pt_feed_items i ON i.id = f.item_id WHERE i.status <> 'disconnected' AND f.bank_account_id = b.id AND julianday(f.last_synced_at) > julianday('now', '-1 day')) AS fresh
    FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id WHERE a.type = 'asset' AND b.id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))
  const seen = rows.flatMap(r => r.through ?? []).sort()
  return { connected: rows.length > 0 && rows.every(r => r.fresh), through: seen[0] ?? null, latest: seen.at(-1) ?? null, without: rows.length - seen.length }
}

/** Send every reminder due today. Paid, paused and never-sent invoices get none; an ACH payment in flight pauses them. */
export async function sendDueReminders(env: Bindings, db: D1Database, today: string) {
  const settings = await sendingSettings(db)
  if (!settings.reminders_on || !operatorMail(runtimeBindings(env)) || mailOff(runtimeBindings(env))) return []
  const open = await all(db, `SELECT i.id, i.due_date, i.customer_id FROM pt_invoices i
    WHERE i.kind = 'invoice' AND i.status = 'issued' AND i.void_date IS NULL AND i.sent_at IS NOT NULL AND i.reminders_paused = 0
      AND NOT EXISTS (SELECT 1 FROM pt_stripe_payments sp WHERE sp.invoice_id = i.id AND (sp.status = 'processing' OR sp.disputed_cents>0))`)
  const sent: Data[] = []
  for (const row of open) {
    if (await autopayHolding(env, db, row.id)) continue
    const inv = await invoice(db, row.id)
    if (inv.open_cents <= 0) continue
    const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', row.customer_id))!
    const schedule = reminderSteps(inv as { due_date: string; sent_at: string }, customerReminderDays(customer, settings.reminder_days), settings.time_zone)
    const prior = await all<{ step: number; day: string | null; recipient: string }>(db, "SELECT step, reminder_day AS day, recipient FROM pt_deliveries WHERE invoice_id = ? AND kind = 'reminder' AND step IS NOT NULL AND reminder_cycle=(SELECT reminder_cycle FROM pt_invoices WHERE id=?)", inv.id, inv.id)
    const recipients = customerRecipients(customer)
    const due = recipients.map(recipient => {
      const steps = prior.filter(r => r.recipient.toLowerCase() === recipient.toLowerCase()).map(r => coveredStep(inv.due_date, r))
      const step = dueStep(inv.due_date, today, schedule, steps)
      return {recipient, step}
    }).filter(d => d.step !== null && daysBetween(inv.due_date, today) - d.step <= 30)
    if (!due.length) continue
    const controls = await Promise.all(due.map(d => noticeMailState(db, inv.customer_id, d.recipient, settings.time_zone)))
    if (controls.some(c => c.row && c.status === 'queued')) continue
    const batch = await claimReminderBatch(db, inv.id, today)
    if (!batch) continue
    for (const {recipient, step} of due) {
      const d = await deliver(env, db, pantry('reminders'), inv.id, recipient, 'reminder', step, undefined, batch)
      if (d) sent.push(d)
    }
  }
  return sent
}

/** The installation mail route for an explicitly reviewed tax batch. */
export async function sendReviewedTaxMail(env: Bindings, recipient: string, subject: string, body: string, deliveryId: string) {
  const mailer = operatorMail(runtimeBindings(env)) as unknown as InvoiceMailer | undefined
  requireThat(mailer, 'No mail route is configured', 409)
  const result = await mailer.send({deliveryId, from: String(env.MAIL_FROM ?? ''), to:[recipient], subject, text:body})
  return {status:result.status === 'development' ? 'suppressed' : result.status, provider:result.provider, providerMessageId:result.providerMessageId, detail:result.status === 'development' ? 'Development mail suppressed; no email sent.' : result.code ?? ''}
}
