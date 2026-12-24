// What a customer was sent for one invoice, each message with its evidence, and
// the reminder that comes next. Addresses, phone numbers and the provider's own
// words stay in Pantry: a recipient is a number.
import { requireThat, type Data } from '../core'
import { all, one } from '../db'
import { businessDay, mailUnavailable, sendingSettings } from '../delivery'
import { invoice } from '../invoices'
import { reminderDetail } from '../outside-delivery'
import { outcome } from './sales'
import { id, readTool, schema, type Dispatch } from './tools'

// A text has a delivery receipt from the network. An email only has the mail provider's word that it took it.
const TEXT: Record<string, string> = { held: 'waiting', sending: 'unknown', uncertain: 'unknown', queued: 'accepted', sent: 'accepted', delivered: 'delivered' }

async function messages(db: D1Database, invoiceId: string, zone: string) {
  const emails = await all(db, `SELECT d.*, EXISTS (SELECT 1 FROM pt_collection_sends s WHERE s.delivery_id = d.id) AS collection
    FROM pt_deliveries d WHERE d.invoice_id = ?`, invoiceId)
  const texts = await all(db, 'SELECT purpose AS kind, reminder_step AS step, phone AS recipient, status, at FROM pt_text_messages WHERE invoice_id = ?', invoiceId)
  const sent: Data[] = [...emails.map(d => ({ ...d, channel: 'email' })), ...texts.map(d => ({ ...d, channel: 'text' }))].sort((a: Data, b: Data) => a.at < b.at ? -1 : 1)
  const people = [...new Set(sent.map(d => String(d.recipient).toLowerCase()))]
  const last = new Map(sent.map(d => [`${d.recipient}`.toLowerCase(), d]))
  return sent.map(d => {
    const address = String(d.recipient).toLowerCase(), index = people.indexOf(address)
    const { next, ...result }: Data = d.channel === 'email' ? outcome(d, index) : { recipient: index + 1, status: TEXT[d.status] ?? 'not_delivered' }
    return { kind: d.collection ? 'collection' : d.kind, channel: d.channel, on: businessDay(zone, new Date(d.at)), ...(d.step === null || d.step === undefined ? {} : { daysAfterDue: d.step }), ...result,
      // What to do about an old failure ends with the next message to that person.
      ...(next && last.get(address) === d ? { next } : {}) }
  }).reverse()
}

async function named(db: D1Database, b: Data) {
  const found = await one(db, "SELECT id FROM pt_invoices WHERE kind = 'invoice' AND (id = ?1 OR number = ?1) ORDER BY id <> ?1 LIMIT 1", b.invoice)
  requireThat(found, 'Invoice not found', 404)
  return found
}

export function deliveryTools({ env }: Dispatch) {
  return [
    readTool({
      name: 'deliveries.inspect', scope: 'deliveries:read', clause: 'INVOICE-004', title: 'See what a customer was sent for an invoice',
      description: 'Read every email and text Pantry sent about one invoice, newest first, and its payment reminders. kind is invoice, reminder or collection, and daysAfterDue the reminder’s step (below zero is before the due date). status accepted means the provider took the message, not that it was delivered, read or paid; delivered is a text’s receipt; unknown may have arrived, so never send it again; not_sent says why. handedOver is a day someone recorded because the customer got the invoice outside Pantry. openedOn is the day its customer page was first opened. reminders gives the state, the day of the next one (nextDate) and what to do when none goes: a stop says what it covers and, for one invoice, when and why. Recipients are numbers; their addresses stay in Pantry. Sends nothing.',
      input: schema({ invoice: { ...id, description: 'Invoice ID or number' } }),
      async asked(b, db) { const inv = await invoice(db, (await named(db, b)).id); return { description: `See each message sent about invoice ${inv.number}, and its next reminder`, party: inv.customer_name } },
    }, async (b, { db }) => {
      const found = await named(db, b)
      const inv = await invoice(db, found.id), zone = (await sendingSettings(db)).time_zone
      const sent = await messages(db, inv.id, zone)
      const outside = await one(db, "SELECT json_extract(detail, '$.date') AS date, json_extract(detail, '$.how') AS how FROM pt_audit WHERE subject_kind = 'invoice' AND subject_id = ? AND action = 'invoice.delivered-outside' ORDER BY at DESC, rowid DESC LIMIT 1", inv.id)
      const issued = inv.status === 'issued' && !inv.void_date
      const reminders: Data = !issued || inv.open_cents <= 0 ? { state: 'none', next: issued ? 'Nothing is open on this invoice, so no reminder goes.' : 'This invoice is not issued or is void, so no reminder goes.' } : await reminderDetail(db, inv)
      // A plan is no promise where the installation cannot send at all.
      const silent = reminders.state === 'on' && mailUnavailable(env)
      return { count: 1 + sent.length, result: { invoiceId: inv.id, number: inv.number, customer: inv.customer_name, dueDate: inv.due_date, open: issued ? inv.open_cents : 0,
        countsAsSentOn: inv.sent_at ? businessDay(zone, new Date(inv.sent_at)) : null, openedOn: inv.viewed_at ? businessDay(zone, new Date(inv.viewed_at)) : null, ...(outside ? { handedOver: outside } : {}), messages: sent,
        reminders: silent ? { state: 'no_mail', next: 'This installation cannot send mail, so no reminder email goes. Ask the owner to set up mail for Pantry, and reach the customer another way.' } : reminders } }
    }),
  ]
}
