// The receipt summary is evidence for a posting. Delivery can change between
// opening it and deciding, so read this separately on every owner page load.
import { html } from 'hono/html'
import type { Bindings } from '../../auth.server'
import { autopayHolding } from '../autopay'
import { noticeMailState } from '../autopay/mail-controls'
import type { Command } from '../context'
import { requireThat, text, type Data } from '../core'
import { bookCurrency } from '../currency/foreign'
import { customerRecipients } from '../customer-profile'
import { all, guard, one } from '../db'
import { businessDay, mailUnavailable, reminderPlans, sendingSettings, setReminderPause, stoppedBy } from '../delivery'
import { invoice } from '../invoices'
import { sum } from './owner-words'

const waiting = `state='pending' AND json_extract(saved,'$.tombstone') IS NULL
  AND unixepoch(json_extract(saved,'$.expires_at'),'subsec') > unixepoch('subsec')`
const receipt = `SELECT json_extract(saved,'$.args.invoiceId') AS invoice_id, json_extract(saved,'$.summary_sha256') AS digest
  FROM agent_door_approvals WHERE id=? AND ${waiting} AND json_extract(saved,'$.tool')='pantry.receipt.record'`

// Take the invoice only from the held receipt. This is a separate native owner
// action, never an approval, a toggle or a way to change the customer's schedule.
export const stopReceiptReminders: Command = { need: 'owner', async run(c, b) {
  const id = text(new URL(c.request.url).searchParams.get('review'), 'Receipt review')
  const held = await one(c.db, receipt, id)
  requireThat(held?.invoice_id && held.digest && held.digest === b.summary_sha256 && b.paused === true, 'Reload the pending receipt before stopping reminders', 409)
  await setReminderPause(c, held.invoice_id, true, 'Stopped while reviewing a pending receipt',
    guard(`EXISTS (SELECT 1 FROM (${receipt}) WHERE invoice_id=? AND digest=?)`, id, held.invoice_id, held.digest),
    guard("EXISTS (SELECT 1 FROM pt_invoices WHERE id=? AND kind='invoice' AND status='issued' AND void_date IS NULL AND reminders_paused=0)", held.invoice_id))
  return { paused: true }
} }

async function emailPlan(env: Bindings, inv: Data, zone: string, balance: string) {
  const db = env.DB
  if (!inv.sent_at) return 'Pantry has no record of sending or handing over this invoice, so no reminder email is due.'
  const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id=?', inv.customer_id))!
  if (customer.reminder_days === '[]') return 'Reminders are off for this customer.'
  const plan = await reminderPlans(db, { id: inv.id, sent_at: inv.sent_at })
  if (!plan.on) return 'Automatic reminder emails are off for the business.'
  if (plan.none[inv.id] === 'no_contact') return 'There is no billing email address.'
  if (plan.none[inv.id] === 'no_days') return 'The email schedule has no reminder days.'
  if (plan.none[inv.id] === 'held' || await autopayHolding(env, db, inv.id)) return 'A payment, dispute or collection hold currently blocks reminder emails.'
  const next = plan.plans[inv.id]
  if (!next) return 'There is no next reminder email on the current schedule.'
  if (mailUnavailable(env) || env.MAIL_PROVIDER === 'development' || env.RER_DEMO === '1') return 'This installation cannot send reminder emails.'
  const controls = await Promise.all(customerRecipients(customer).map(async recipient => {
    const control = await noticeMailState(db, inv.customer_id, recipient, zone)
    if (control.row && control.status === 'queued') return 'waiting'
    if (control.status === 'suppressed' || await stoppedBy(db, recipient)) return 'blocked'
    return 'ready'
  }))
  if (controls.every(state => state === 'blocked')) return 'Mail to all billing recipients is blocked.'
  const when = next === plan.today ? 'due today, ' + next : 'scheduled for ' + next
  const hours = controls.includes('waiting') ? ' Delivery also waits for email hours.' : ''
  return `A reminder email is ${when} (${zone}). Once due, even a visit to Pantry can trigger it. The customer could be asked for ${balance}.${hours}`
}

// A batch reserves the day. Only the per-recipient records say what happened.
// Collection letters share the daily limit but have no automatic schedule step.
async function outcomes(db: D1Database, id: string, zone: string) {
  const rows = await all(db, `SELECT channel, status, count(*) AS n, max(at) AS latest FROM (
    SELECT 'email' AS channel, status, at FROM pt_deliveries WHERE invoice_id=? AND kind='reminder' AND step IS NOT NULL
    UNION ALL SELECT 'text', status, at FROM pt_text_messages WHERE invoice_id=? AND purpose='reminder'
  ) GROUP BY channel, status ORDER BY latest DESC`, id, id)
  const lines = rows.map(r => {
    const what = `${r.n} ${r.channel} reminder${r.n === 1 ? '' : 's'}`
    const when = businessDay(zone, new Date(r.latest))
    if (r.status === 'accepted') return `The mail provider already accepted ${what}, most recently on ${when}. Delivery is unconfirmed.`
    if (r.status === 'sending') return `Delivery of ${what} is unresolved. The latest attempt started on ${when}.`
    if (r.status === 'uncertain') return `The provider’s answer for ${what} is unresolved. The customer may have received it. Latest attempt on ${when}.`
    return `${what} ${r.status.replaceAll('_', ' ')}. Latest record on ${when}.`
  })
  const claimed = await one(db, `SELECT 1 FROM pt_reminder_batches b WHERE b.invoice_id=? AND b.day=?
    AND NOT EXISTS (SELECT 1 FROM pt_deliveries d WHERE d.invoice_id=b.invoice_id AND d.reminder_day=b.day)`, id, businessDay(zone))
  if (claimed) lines.push('Pantry started a reminder run for this invoice today. Its outcome is unresolved.')
  return lines
}

async function panel(env: Bindings, review: string) {
  const db = env.DB, held = await one(db, receipt, review)
  if (!held?.invoice_id) return ''
  const inv = await invoice(db, held.invoice_id), zone = (await sendingSettings(db)).time_zone
  const balance = sum(inv.open_cents, await bookCurrency(db))
  const open = inv.status === 'issued' && inv.open_cents > 0
  const requested = await one(db, `SELECT 1 FROM agent_door_approvals WHERE ${waiting} AND json_extract(saved,'$.tool')='pantry.reminders.stop'
    AND (json_extract(saved,'$.args.invoiceId')=? OR json_extract(saved,'$.args.customerId')=?) LIMIT 1`, inv.id, inv.customer_id)
  const history = await outcomes(db, inv.id, zone)
  return html`<aside class="notice" data-receipt-reminders aria-label="Invoice reminders">
    <h2>Reminders for <a href="/app/sales?invoice=${encodeURIComponent(inv.id)}">${inv.number}</a></h2>
    <p><strong>${balance} open now.</strong> A pending receipt leaves the balance and reminder settings unchanged.</p>
    ${requested ? html`<p>A separate request to stop reminders is awaiting approval. This request has no effect yet.</p>` : ''}
    ${inv.reminders_paused ? html`<p role="status"><strong>Automatic email and text reminders stopped for this invoice.</strong> They stay paused after approval or reversal. To restart them, choose Resume reminders on the invoice.</p>`
      : !open ? html`<p>Nothing is open to remind the customer about.</p>`
      : html`<p>${await emailPlan(env, inv, zone, balance)}</p>`}
    ${history.length ? html`<ul class="items">${history.map(line => html`<li>${line}</li>`)}</ul>` : ''}
    ${open && !inv.reminders_paused ? html`<form action="/api/pantry/command/receipt.stop-reminders?review=${encodeURIComponent(review)}" method="post" data-json-action>
      <input type="hidden" name="summary_sha256" value="${held.digest}">
      <input type="hidden" name="paused" value="true">
      <p>Stop automatic email and text reminders for this invoice until manually resumed. This leaves the receipt pending.</p>
      <button class="secondary" type="submit">Stop reminders for this invoice</button>
    </form>` : ''}
    <p class="meta">A stop cannot recall messages. A reminder already in progress may still go out. Reload to check the latest outcome.</p>
  </aside>`
}

// The door renders the decision controls only for a signed-in owner who
// can answer this request. Keep the new form outside both decision forms.
export function withReceiptReminders(env: Bindings, request: Request, page: Response | null) {
  const match = /^\/agents\/approvals\/([^/]+)\/?$/.exec(new URL(request.url).pathname)
  if (!match || !page?.ok || request.method !== 'GET' || !page.headers.get('content-type')?.startsWith('text/html')) return page
  return new HTMLRewriter().on('div.decide', { async element(element) {
    try {
      const content = await panel(env, decodeURIComponent(match[1]))
      if (content) element.before(String(content), { html: true })
    } catch {
      // A failed live lookup must not truncate the owner's decision forms.
      element.before('<p class="notice" role="alert">Could not check invoice reminders. Reload to check before deciding.</p>', { html: true })
    }
  } }).transform(page)
}
