// An invoice the customer got another way: by hand, by post or from another
// mailbox. Pantry chases an invoice only once it knows the customer has it, so
// this dated record is what lets its reminders start, by the same rules as for
// an invoice Pantry emailed. Until then every reading says there are none.
import { authority, who } from './access'
import type { Command } from './context'
import { addDays, date, requireThat, text, type Data } from './core'
import { all, audit, changed, one, q, run } from './db'
import { customerRecipients } from './customer-profile'
import { businessDay, reminderPlans, sendingSettings, type NoReminder } from './delivery'
import { linkInvoice } from './invoice-links'
import { invoice } from './invoices'
import { moneyInEvidence } from './missing-costs'
import { PAID_AHEAD } from './reminder-claims'
import { toolInvoices } from './sales-ledger/links'

const UNSENT = 'No payment reminder goes out until this invoice is sent. Email it with pantry.invoice.send. If the customer already has it another way, record the day with pantry.invoice.delivered.'
const STATES = {
  paid: 'Nothing is left to pay on this invoice, so no reminder goes.',
  not_sent: UNSENT,
  on: 'Reminders follow the company’s schedule until the invoice is paid in the books. A customer whose payment is not in Pantry yet is still reminded, and one who paid a part is asked for what the books show as open. So load the bank’s file or record the money before a reminder day.',
  ended: 'No reminder is left for this invoice, and none will go: each one of the schedule has gone out, or its day passed more than 30 days ago, and one that old is not sent. The money is still owed, so tell the owner to ring or write to the customer.',
  no_days: 'No reminder goes for this invoice, and none has a day: reminders are on, but the company’s schedule has no days in it. The owner sets the reminder days in Settings.',
  no_contact: 'No reminder email can go: this customer has no billing address in Pantry. Ask the owner for one, or to reach the customer another way.',
  held: 'No reminder goes while a payment for this invoice is being taken, or while it is disputed or its collection is stopped. Tell the owner, and do not chase the customer.',
  billing_tool: 'The billing tool that made this invoice sends it and chases payment. Pantry sends no reminder for it. Do not send it a second time.',
  stopped: 'Someone stopped the reminders for this invoice or this customer. Only a person can start them again.',
  off: 'The company has payment reminders switched off. The owner can switch them on in Settings.',
  other_currency: 'Pantry sends no payment reminders for a sale in another currency, so the company chases it itself. Email the invoice with pantry.invoice.send if its customer does not have it yet.',
}

const abroad = async (db: D1Database, ids: string[]) => new Set((await all(db, "SELECT target_id FROM pt_currency_documents WHERE kind = 'invoice' AND target_id IN (SELECT value FROM json_each(?))", JSON.stringify(ids))).map(r => r.target_id as string))

const quietFor = async (db: D1Database, inv: Data) => inv.reminders_paused ? 'invoice' : await one(db, "SELECT 1 FROM pt_contacts WHERE id = ? AND reminder_days = '[]'", inv.customer_id) ? 'customer' : null

/** Whether Pantry reminds the customer about an issued invoice, and what to do when it does not. */
export async function remindersOf(db: D1Database, inv: Data) {
  const quiet = await quietFor(db, inv)
  const planned = async (): Promise<keyof typeof STATES> => { const p = await reminderPlans(db, { id: inv.id, sent_at: inv.sent_at }); return p.none[inv.id] ?? (p.ended.length ? 'ended' : 'on') }
  const state: keyof typeof STATES = inv.sent_at && inv.open_cents === 0 ? 'paid' : (await abroad(db, [inv.id])).size ? 'other_currency' : !(await sendingSettings(db)).reminders_on ? 'off' : quiet ? 'stopped' : inv.sent_at ? await planned() : (await toolInvoices(db, [inv.id])).size ? 'billing_tool' : 'not_sent'
  // The day the customer last got one tells "all sent" from "too old to send any".
  const last = (await one(db, "SELECT max(coalesce(reminder_day, substr(at, 1, 10))) AS day FROM pt_deliveries WHERE invoice_id = ? AND kind = 'reminder' AND status = 'accepted'", inv.id))?.day ?? null
  return { state, ...(last || state === 'ended' ? { lastReminder: last } : {}), next: STATES[state] }
}

/** The same with the day of the next reminder, or who and what a stop covers. */
export async function reminderDetail(db: D1Database, inv: Data) {
  const reminders = await remindersOf(db, inv)
  if (reminders.state === 'on') {
    const { today, plans, bank } = await reminderPlans(db, { id: inv.id, sent_at: inv.sent_at }), nextDate = plans[inv.id] ?? null
    if (!nextDate) return { ...reminders, nextDate }
    const check = await beforeReminding(db, bank, today, inv.issue_date)
    return { ...reminders, nextDate, next: [...(nextDate <= today ? ['The next reminder is due now and goes with Pantry’s next scheduled run.'] : []), reminders.next, ...check].join(' ') }
  }
  if (reminders.state !== 'stopped') return reminders
  const covers = await quietFor(db, inv)
  const stop = covers === 'invoice' ? await one(db, "SELECT at, json_extract(detail, '$.reason') AS reason FROM pt_audit WHERE subject_kind = 'invoice' AND subject_id = ? AND action = 'invoice.reminders-paused' ORDER BY at DESC, rowid DESC LIMIT 1", inv.id) : null
  return { ...reminders, covers: covers === 'invoice' ? 'this invoice' : 'every invoice of this customer', ...(stop ? { stoppedOn: businessDay((await sendingSettings(db)).time_zone, new Date(stop.at)), reason: stop.reason } : {}) }
}

/** The open invoices that get no reminder because Pantry does not know the customer has them, those with none left and those someone stopped. */
export async function unsentInvoices(db: D1Database, ids: string[]) {
  const plans = await reminderPlans(db)
  if (!plans.on) return { on: false, notSent: [], ended: [], stopped: [], soon: [], next: STATES.off }
  const foreign = await abroad(db, ids), theirs = new Set([...await toolInvoices(db, ids), ...foreign])
  const stopped = (await all(db, "SELECT id FROM pt_invoices WHERE id IN (SELECT value FROM json_each(?)) AND (reminders_paused = 1 OR customer_id IN (SELECT id FROM pt_contacts WHERE reminder_days = '[]')) ORDER BY due_date, id", JSON.stringify(ids))).map(r => r.id as string).filter(id => !foreign.has(id))
  // A customer without reminder days has no step left either. The stop is the reason to give.
  const ended = ids.filter(id => plans.ended.includes(id) && !stopped.includes(id))
  const notSent = (await all(db, 'SELECT id FROM pt_invoices WHERE id IN (SELECT value FROM json_each(?)) AND sent_at IS NULL AND reminders_paused = 0 AND customer_id NOT IN (SELECT id FROM pt_contacts WHERE reminder_days = \'[]\') ORDER BY due_date, id', JSON.stringify(ids))).map(r => r.id as string).filter(id => !theirs.has(id))
  const without = (why: NoReminder) => ids.filter(id => plans.none[id] === why && !stopped.includes(id) && !foreign.has(id)), noDays = without('no_days'), noContact = without('no_contact'), held = without('held')
  const last = new Map((await all(db, "SELECT invoice_id AS id, max(coalesce(reminder_day, substr(at, 1, 10))) AS day FROM pt_deliveries WHERE kind = 'reminder' AND status = 'accepted' AND invoice_id IN (SELECT value FROM json_each(?)) GROUP BY invoice_id", JSON.stringify(ids))).map(r => [r.id, r.day as string]))
  const soon = ids.flatMap(id => { const day = plans.plans[id]; return day && day <= addDays(plans.today, 7) ? [{ invoiceId: id, day, ...(last.has(id) ? { lastReminder: last.get(id)! } : {}) }] : [] }).sort((a, b) => a.day.localeCompare(b.day))
  const issued = soon.length ? (await one(db, 'SELECT min(issue_date) AS day FROM pt_invoices WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(soon.map(r => r.invoiceId))))!.day as string : plans.today
  const next = [...(notSent.length ? ['Pantry sends no reminders for the invoices in notSent. Email each with pantry.invoice.send. For one already handed over another way, record the day with pantry.invoice.delivered.'] : []),
    ...(ended.length ? ['No reminder is left for the invoices in ended: each one has gone out, or its day passed more than 30 days ago. Someone has to ring or write to those customers.'] : []),
    ...(stopped.length ? ['Someone stopped the reminders for the invoices in stopped, so none goes for them. pantry.deliveries.inspect says what the stop covers and, for a single invoice, when and why. Only a person can start them again.'] : []),
    ...(noDays.length ? ['No reminder goes for the invoices in noDays: reminders are on, but the schedule has no days. The owner sets them in Settings.'] : []),
    ...(noContact.length ? ['No reminder email can go for the invoices in noContact: those customers have no billing address in Pantry. Ask the owner for one.'] : []),
    ...(held.length ? ['No reminder goes for the invoices in held: a payment is being taken, or the invoice is disputed or its collection is stopped. Do not chase those customers.'] : []), ...await soonReminded(db, plans, soon, issued)]
  return { on: true, notSent, ended, stopped, ...(noDays.length ? { noDays } : {}), ...(noContact.length ? { noContact } : {}), ...(held.length ? { held } : {}), soon, next: next.join(' ') || null }
}

type Plans = Awaited<ReturnType<typeof reminderPlans>>
type Bank = NonNullable<Plans['bank']>

/** How far the statements reach, account by account, as a sentence. */
const reach = ({ through, latest, without }: Bank) => (!through ? 'Pantry holds no bank statement'
  : through === latest ? `The bank’s statements in Pantry end on ${through}` : `The bank’s statements in Pantry end on ${through} for one account and on ${latest} for another`)
  + (through && without ? `, and ${without === 1 ? 'one bank account has' : `${without} bank accounts have`} none` : '')

/** What still has to be looked at before a reminder goes: days the bank’s word does not cover, and money the bank shows that the books do not hold. */
async function beforeReminding(db: D1Database, bank: Bank | undefined, today: string, since: string) {
  const { notInBooks } = await moneyInEvidence(db, { from: since, to: today })
  return [...(bank && !bank.connected ? [`${reach(bank)}, so a customer who paid ${bank.through ? 'after that' : 'by bank'} is still reminded, and one who paid a part is asked for the whole sum. Before that day load the bank’s file with pantry.statement.import and match it, or record what arrived with pantry.receipt.record.`] : []),
    ...(notInBooks.count ? [`The bank shows ${notInBooks.count === 1 ? '1 payment' : `${notInBooks.count} payments`} in since ${since} that the books do not hold. A reminder does not wait for it: find out first whether it is from one of these customers, then record or match it.`] : [])]
}

/** The plans for the owner's screens. Whether the bank shows money in that nobody has booked comes without its amount, as not everyone who reads sales may read the bank. */
export async function remindersView(db: D1Database) {
  const plans = await reminderPlans(db), due = Object.keys(plans.plans).filter(id => plans.plans[id])
  if (!due.length) return { ...plans, unbooked: false }
  const since = (await one(db, 'SELECT min(issue_date) AS day FROM pt_invoices WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(due)))!.day as string
  return { ...plans, unbooked: (await moneyInEvidence(db, { from: since, to: plans.today })).notInBooks.count > 0 }
}

/** Says before a reminder goes that a customer who has paid still gets it while the money is not in the books. */
async function soonReminded(db: D1Database, { today, bank }: Plans, soon: { day: string }[], since: string) {
  const check = soon.length ? await beforeReminding(db, bank, today, since) : []
  return check.length ? [`Pantry emails a payment reminder for ${soon.length === 1 ? 'an open invoice here' : `${soon.length} open invoices here`} from ${soon[0].day}.`, ...check] : []
}

/** The moment kept for a day the customer got an invoice: noon, so that it is the same day in the company's zone. */
export const deliveredAt = (day: unknown) => date(day, 'The day the customer got it') + 'T12:00:00.000Z'

export const invoiceDelivered: Command = { need: 'record', async run(c, b) {
  const inv = await invoice(c.db, text(b.id, 'Invoice')), at = deliveredAt(b.date), day = at.slice(0, 10), how = text(b.how, 'How the customer got it', 200)
  requireThat(inv.kind === 'invoice' && inv.status === 'issued' && !inv.void_date, 'Issue the invoice before recording that the customer has it', 409)
  // One paid ahead or before anybody recorded the mail it went out in is kept as sent too, or Pantry would email it once more.
  requireThat(inv.open_cents > 0 || await one(c.db, `SELECT 1 FROM pt_invoices i WHERE i.id = ? AND ${PAID_AHEAD}`, inv.id), 'This invoice is settled by a credit; there is nothing to remind about', 409)
  requireThat(!inv.sent_at, `This invoice already counts as sent on ${String(inv.sent_at).slice(0, 10)}`, 409)
  requireThat(day >= inv.issue_date && day <= businessDay((await sendingSettings(c.db)).time_zone), 'Give a day from the invoice date to today')
  // Whom a yes to this lets Pantry remind stays in the record.
  const remindersTo = (await remindersOf(c.db, { ...inv, sent_at: at })).state === 'on' ? customerRecipients((await one(c.db, 'SELECT * FROM pt_contacts WHERE id = ?', inv.customer_id))!) : []
  await run(c.db, [authority(c.actor, 'record'), linkInvoice(inv.id),
    q('UPDATE pt_invoices SET sent_at = ? WHERE id = ? AND sent_at IS NULL', at, inv.id), changed(),
    audit(who(c.actor), 'invoice.delivered-outside', 'invoice', inv.id, { date: day, how, ...(remindersTo.length ? { remindersTo } : {}) })])
  return invoice(c.db, inv.id)
} }
