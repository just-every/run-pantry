// Sales the company already agreed. Issuing records the sale in the books and
// sending emails it to the customer. Neither collects money.
import { authority, who } from '../access'
import { answered, otherBills, otherWork, savedBill } from '../billed-before'
import type { Command } from '../context'
import { bookCurrency, convertDocument, creditTerms, currencyDocument, decimal, documentCurrency, foreignCurrency, foreignResult, noteFor, settlementEvent, settlementFence, taxRounding, withNote, type Rate } from '../currency/foreign'
import { showsWrongCurrency, writtenSale } from '../currency/own-invoice'
import { now, requireThat, type Data } from '../core'
import { assertOpen, one, run } from '../db'
import { customerRecipients } from '../customer-profile'
import { agentAddresses, agentSendable, invoiceMail, invoiceStanding, mailUnavailable, sendInvoiceOnce } from '../delivery'
import { prepareInvoice } from '../integrations/postings'
import { ORDER_REFERENCE } from '../invoice-fields'
import { invoice, parseInvoice } from '../invoices'
import { limitNext, mailRefusal, NEVER_AGAIN } from '../mail-refusals'
import { deliveredAt, invoiceDelivered, remindersOf } from '../outside-delivery'
import { billedHours, waitingHours, type WaitingHours } from '../time/invoicing'
import { ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { billedFacts, claimed, namedAsOtherWork, separateFrom } from './billed'
import { countedAs, currencyCode, firstOfCurrency, rateInput } from './currency'
import { orderReference, sameWork, withoutDrafts } from './drafts'
import { documentLines, sum } from './owner-words'
import { amount, askedAt, day, description, id, reason, schema, writeTool, type Dispatch } from './tools'

const saleLines = { type: 'array', minItems: 1, maxItems: 100, items: schema({
  description, quantity: { type: 'string', pattern: '^[0-9]{1,9}(\\.[0-9]{1,3})?$' }, rate: amount, accountId: id, taxCode: id,
}, ['description', 'rate', 'accountId', 'taxCode']) }
const taxWords = 'Each line needs an income account and a tax decision: a taxCode ID from pantry.books.inspect, or exempt where the owner says no sales tax applies. With VAT or GST use a code for zero-rated, exempt and reverse-charge sales too, so the period report counts them.'

const issueSale: Command = { need: 'post', async run(c, { foreign, taxes, rounding, terms, written, hours, separateFrom: named, ...b }) {
  const prepared = await prepareInvoice(c, { ...b, post: true }, { charged: taxes, rounding, written, claims: billedHours(hours ?? []) }), by = who(c.actor)
  await run(c.db, [authority(c.actor, 'post'), ...(terms ? await settlementFence(c.db, [b.creditFor]) : []), ...prepared.statements, ...otherWork(by, prepared.id, named),
    ...(foreign ? documentCurrency(by, 'invoice', prepared.id, b.customerId, foreign.home, foreign.of) : []),
    ...(terms?.applied ? [settlementEvent(by, { target: b.creditFor, sourceKind: 'credit', source: prepared.id, day: b.issueDate, currency: foreign.of.currency, foreign: terms.applied, home: terms.appliedHome, rate: terms.rate })] : [])])
  return { ...await invoice(c.db, prepared.id), foreign: foreign?.of }
} }

/** A sale priced in another currency becomes book-currency lines of the same sale. */
async function inBooks(db: D1Database, currency: string, written: Awaited<ReturnType<typeof parseInvoice>>, rate: { rate?: Data } | { at: Rate; total: number }) {
  const c = await convertDocument(db, { currency, day: written.issueDate, ...rate }, written.lines.map(l => ({ net: l.amount, tax: l.tax })))
  const lines = written.lines.map((l, i) => ({ description: (l.description + (l.qty === 1000 ? '' : ` (${l.qty / 1000} × ${currency} ${decimal(l.unit)})`)).slice(0, 500),
    quantity: '1', rate: decimal(c.nets[i]), accountId: l.accountId, taxCode: l.taxCode }))
  requireThat(!written.lines.some(l => l.jurisdictions), 'A combined local sales tax rate cannot be charged in another currency', 409)
  return { lines, taxes: c.taxes, rounding: c.taxes.map(() => taxRounding(c.of.rate.value, lines.length)), foreign: { home: c.total, of: c.of } }
}

const hoursText = (hours: WaitingHours[], home: string) => hours.map(t => `${t.hours} h of ${t.date}, ${t.project}, ${t.service}, listed at ${home} ${decimal(t.rate)} an hour: ${t.id}`)

/** Hours typed into Pantry's Time page wait for an invoice. The agent says which ones its lines bill, so that none is billed twice or forgotten. */
async function hoursBilled(db: D1Database, customerId: string, ids: string[] | undefined, home: string) {
  const waiting = await waitingHours(db, customerId), billed = waiting.filter(t => ids?.includes(t.id))
  if (!ids && waiting.length) throw new ToolRefusal('hours_waiting', 'This customer has hours on Pantry’s Time page that no invoice bills yet.', {
    next: `Nothing was issued. Waiting: ${hoursText(waiting.slice(0, 50), home).join('; ')}${waiting.length > 50 ? `; and ${waiting.length - 50} more` : ''}. Type the hours this invoice bills as lines of your own, with the rate, currency and tax of this sale, and call again with hoursBilled set to their IDs. The others keep waiting. Set hoursBilled to [] when the lines bill none of them.` })
  requireThat(billed.length === (ids ?? []).length, 'Some of these hours are not waiting for an invoice of this customer', 409)
  return { billed, left: waiting.length - billed.length }
}

const unknownNext = 'It may have arrived. Do not send it again. Ask the owner to check the invoice’s deliveries in Pantry and with the mail provider.'

/** One contact's outcome, by position. The address and the provider's own message stay in Pantry. */
export function outcome(d: Data, index: number) {
  const recipient = index + 1, detail = String(d.detail ?? '')
  if (d.status === 'accepted') return { recipient, status: 'accepted' }
  if (d.status === 'uncertain' || d.status === 'sending') return { recipient, status: 'unknown', next: unknownNext }
  const not = (code: string, message: string, next: string) => ({ recipient, status: 'not_sent', code, message, next })
  if (d.status === 'rate_limited') return not('rate_limited', 'A sending limit is used up. Nothing was sent.', limitNext(detail))
  if (d.status === 'suppressed') return not('no_mail_here', 'This installation does not send mail.', 'Ask the owner to deploy Pantry with a mail provider.')
  if (d.status === 'failed' && !NEVER_AGAIN.includes(detail)) return not('not_attempted', 'Pantry stopped before the mail provider was asked.', 'Ask the owner to read the reason on the invoice’s delivery.')
  const refusal = mailRefusal(detail), [code, reason] = refusal.code.split(':')
  return { ...not(code || 'refused', refusal.reason, refusal.next), ...(reason ? { reason } : {}) }
}

/** A first mail to an address that only an agent stands behind is a kind of its own, and the owner reads which address it is. */
const enteredByAgent = (addresses: string[]) => addresses.length && `Entered by an agent, and you have approved no mail there yet: ${addresses.join(', ')}`
async function byAgentAddress(ctx: ToolContext, invoiceId: string) {
  const customer = (await one(ctx.db, 'SELECT c.* FROM pt_contacts c JOIN pt_invoices i ON i.customer_id = c.id WHERE i.id = ?', invoiceId))!
  return (await agentAddresses(ctx.db, customer, await askedAt(ctx))).length ? '.agent-address' : ''
}

export function salesTools(dispatch: Dispatch) {
  const sale = { financial: true, command: issueSale, resource: { kind: 'invoice' as const, scope: 'invoices:read' } }
  const receipt = (row: Record<string, any>) => ({ id: row.id, number: row.number, total: row.total_cents, ...(row.foreign ? foreignResult(row.foreign) : {}) })
  return [
    writeTool(dispatch, {
      ...sale, name: 'invoice.issue',
      receipt: row => ({ ...receipt(row), reminders: row.reminders, ...answered(row.others),
        ...(row.waiting ? { alsoADraft: { id: row.waiting.id, number: row.waiting.number, next: 'A draft with these same lines still waits for this customer. If it is the same work, take it back with pantry.invoice.draft.discard or ask the owner to discard it, so that the customer is not billed twice.' } } : {}) }),
      command: { need: 'post', async run(c, b) {
        const row = await issueSale.run(c, b), waiting = await sameWork(c.db, row.customer_id, row.issue_date, row.lines.map((l: Data) => ({ description: l.description, qty: l.quantity_milli, unit: l.unit_cents })), true)
        const [others] = await otherBills(c.db, [savedBill(row)])
        return { ...row, reminders: await remindersOf(c.db, row), waiting, others }
      } }, scope: 'invoices:issue', clause: 'PAN-04', title: 'Issue an invoice in the books',
      description: 'Post an agreed sale to receivables, income and sales tax, VAT or GST. It is in the books at once, as far as company policy lets this agent act alone, and nobody can edit it afterwards. When somebody wants to see the invoice before it goes out, do not use this: prepare it with pantry.invoice.draft, and a person approves and issues that draft in Sales & bills. ' + withoutDrafts + ' The rate is before tax. ' + taxWords + ' Returns the number, the total in minor units and whether payment reminders will go out. Does not send the invoice, and no reminder goes out until it is sent: use pantry.invoice.send, or pantry.invoice.delivered when the customer gets it another way. For a sale agreed in another currency give currency and the rate of the issue date, with line rates in that currency: total is then the book amount, and the invoice its customer gets shows the other currency. Pantry sends no payment reminders for such an invoice: the company chases it itself. Hours waiting on Pantry’s Time page never join by themselves: name the ones your lines bill in hoursBilled. Put the job or order number in reference: when another bill of this customer carries it, the call is refused and names that bill, and separateFrom lets it through for other work.',
      input: schema({ customerId: id, issueDate: day, dueDate: day, reference: orderReference, memo: { type: 'string', maxLength: 1000 }, lines: saleLines,
        hoursBilled: { type: 'array', maxItems: 500, uniqueItems: true, items: id, description: 'Hours waiting on Pantry’s Time page that these lines already bill, by ID. [] when the lines bill none of them. Only needed when the customer has hours waiting: the refusal lists them' },
        currency: { ...currencyCode, description: 'The currency the sale is in, when it is not the book currency' + firstOfCurrency }, rate: rateInput, separateFrom }, ['customerId', 'issueDate', 'lines']),
      async inspect(db, { currency, rate, reference, hoursBilled: ids, separateFrom: named, ...args }, ctx) {
        const sent: Data = reference ? { ...args, customFields: { [ORDER_REFERENCE.key]: reference } } : args
        const book = await bookCurrency(db), other = foreignCurrency(currency, book), written = await parseInvoice(db, sent)
        requireThat(other || !rate, 'Give the three-letter code of the other currency with its rate, a two-decimal currency')
        const books = other ? await inBooks(db, other, written, { rate }) : null
        const b: Data = books ? { ...sent, ...books, written: writtenSale(written, sent.memo, books.foreign.of), memo: withNote(sent.memo, noteFor(books.foreign.of)) } : sent
        const p = books ? await parseInvoice(db, b, { charged: books.taxes, rounding: books.rounding }) : written
        await assertOpen(db, p.issueDate)
        const hours = await hoursBilled(db, sent.customerId, ids, book)
        requireThat(!books || p.total === books.foreign.home, 'The converted lines do not add up to the total', 409)
        const counted = books && await countedAs(ctx, books.foreign.of), waiting = await sameWork(db, p.customer.id, p.issueDate, p.lines, true)
        const number = p.documentValues[ORDER_REFERENCE.key]
        const [others] = await otherBills(db, [{ customerId: p.customer.id, date: p.issueDate, reference: number, lines: p.lines }])
        namedAsOtherWork(others.sameReference, named, number, book)
        return { count: p.lines.length, value: p.total, limit: counted?.limit, source: [p.customer.revision, p.tax, ...hours.billed.map(t => t.revision)], body: { ...b, hours: hours.billed, separateFrom: claimed(others.sameReference, named) },
          description: 'Issue an invoice dated ' + p.issueDate + ', due ' + p.dueDate, party: p.customer.name, sumLabel: 'Total with tax',
          facts: [p.tax && 'Tax in it: ' + sum(p.tax, book), books && 'Sold in another currency: ' + noteFor(books.foreign.of), counted?.unconfirmed, waiting && `A draft with the same lines already waits in Sales & bills: ${waiting.number}`, ...await documentLines(db, sent.lines, other ?? book), hours.billed.length && 'Bills these hours from the Time page: ' + hours.billed.map(t => `${t.hours} h of ${t.date}, ${t.project}`).join('; '), hours.left && `${hours.left} other time entries of this customer stay unbilled`, reference && 'Order or reference: ' + reference, sent.memo && 'Memo: ' + sent.memo, ...billedFacts(others, named, book), 'Nothing is sent to the customer'] }
      },
    }),
    writeTool(dispatch, {
      name: 'invoice.send', scope: 'invoices:send', clause: 'PAN-04', title: 'Email an issued invoice to its customer',
      description: 'Send one issued invoice to the customer’s billing contacts, at most once each. One paid before it was sent goes out too and says that it is paid. Refused when the invoice is void, sent and paid, being paid or disputed, or when someone stopped its reminders. You never see or choose the addresses. For each contact returns accepted, not_sent with the reason and next step, or unknown. Accepted means the mail provider took it, not that it was delivered, read or paid. After a lost answer call again with the same idempotency_key. Never send the same invoice another way.',
      input: schema({ invoiceId: id }), external: true, command: sendInvoiceOnce, resource: { kind: 'invoice', scope: 'invoices:read' },
      receipt(row) {
        const deliveries = row.deliveries.map(outcome)
        return { id: row.invoice.id, number: row.invoice.number, recipients: deliveries.length, accepted: deliveries.filter((d: Data) => d.status === 'accepted').length, deliveries }
      },
      async inspect(db, b, ctx) {
        const unavailable = mailUnavailable(dispatch.env)
        if (unavailable) throw new ToolRefusal('mail_unavailable', 'This installation cannot send mail.', { next: 'The invoice stays issued and unsent. Ask the owner to set up mail for Pantry.' })
        const current = await invoice(db, b.invoiceId)
        if (current.status === 'issued' && await showsWrongCurrency(db, current.id)) throw new ToolRefusal('foreign_invoice', 'Pantry’s copy of this invoice shows the book currency, and the sale was agreed in another one. It came from another tool or from before Pantry could show it.', { next: 'Ask the owner to send the customer the invoice in its own currency. The books already hold it.' })
        await agentSendable(db, current)
        const standing = await invoiceStanding(db, current, await askedAt(ctx)), ready = standing.filter(s => s.state === 'ready')
        if (!ready.length) {
          if (standing.some(s => s.state === 'unknown')) throw new ToolRefusal('delivery_unknown', 'An earlier send of this invoice has no confirmed answer.', { next: unknownNext })
          const stopped = standing.find(s => s.state === 'stopped')
          if (stopped && !standing.some(s => s.state === 'accepted')) {
            const { code, reason, next } = mailRefusal(stopped.detail)
            throw new ToolRefusal(code, reason, { next })
          }
          throw new ToolRefusal('invoice_already_sent', 'The mail provider already accepted this invoice.', { next: 'Do not send it again. Ask the owner if the customer needs another copy.' })
        }
        const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', current.customer_id))!
        // The approver decides on this alone, so it says what the customer is asked to pay, in the currency the mail names, and in which words.
        const mail = await invoiceMail(dispatch.env, db, current), { open, total } = mail.money, asked = ((open || total) / 100).toFixed(2) + ' ' + (mail.currency ?? await bookCurrency(db))
        const reminded = open !== 0 && (await remindersOf(db, { ...current, sent_at: now() })).state === 'on'
        return { count: 1, body: { id: current.id }, recipients: { count: ready.length, known: ready.every(s => s.known) },
          source: [current.revision, current.open_cents, mail.money.open, customer.revision, standing.map(s => s.state)],
          description: 'Email invoice ' + current.number + ', ' + asked + (open === 0 ? ' and already paid' : ' due ' + current.due_date) + ', to ' + ready.length + ' billing contact' + (ready.length === 1 ? '' : 's'), party: customer.name,
          facts: [mail.attachment && 'Attached: ' + mail.attachment, enteredByAgent(await agentAddresses(db, customer, await askedAt(ctx))), reminded && 'Payment reminders then follow the schedule in Settings until it is paid'],
          mail: { to: ready.map(s => s.recipient), text: mail.text } }
      },
      standing: { words: {
        'pantry.invoices.send': 'Agents may email your customers their issued invoices, each once and only to the customer’s own billing contacts, after which payment reminders follow the schedule in Settings. An address that an agent entered is asked about first.',
        'pantry.invoices.send.agent-address': 'Agents may email your customers their issued invoices, each once and also to addresses that agents entered and nobody checked, after which payment reminders follow the schedule in Settings.' },
      kind: async (b, ctx) => 'pantry.invoices.send' + await byAgentAddress(ctx, b.invoiceId) },
    }),
    writeTool(dispatch, {
      name: 'invoice.delivered', scope: 'invoices:delivered', clause: 'INVOICE-004', title: 'Record that the customer already has an invoice',
      description: 'Record the day a customer got an issued invoice outside Pantry: by hand, by post or from another mailbox. Pantry sends nothing now. One that is already paid is recorded the same way and gets no reminder. From then on its payment reminders follow the same rules as for an invoice Pantry emailed, so an overdue one can get its latest reminder the same day, unless that one was due more than 30 days ago; the answer says whether any goes. Give only a day you have evidence for, and say how in how. To stop the reminders use pantry.reminders.stop. A call that starts reminders counts as a mail outside the company under its policy. Where the policy forbids that, stop this invoice’s reminders first, then record the day. When the customer does not have it yet, use pantry.invoice.send.',
      input: schema({ invoiceId: id, date: { ...day, description: 'The day the customer got it' }, how: { type: 'string', minLength: 1, maxLength: 200, description: 'Such as handed over at the visit' } }),
      command: { need: 'record', async run(c, b) { const row = await invoiceDelivered.run(c, b); return { ...row, reminders: await remindersOf(c.db, row) } } }, resource: { kind: 'invoice', scope: 'invoices:read' },
      receipt: row => ({ id: row.id, number: row.number, countsAsSentOn: String(row.sent_at).slice(0, 10), reminders: row.reminders }),
      external: true,
      async inspect(db, b, ctx) {
        const current = await invoice(db, b.invoiceId), reminders = await remindersOf(db, { ...current, sent_at: deliveredAt(b.date) })
        const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', current.customer_id))!, to = reminders.state === 'on' ? customerRecipients(customer) : []
        return { count: 1, body: { id: current.id, date: b.date, how: b.how }, source: [current.revision, current.sent_at, reminders.state],
          recipients: to.length ? { count: to.length, known: (await invoiceStanding(db, current, await askedAt(ctx))).every(s => s.known) } : null,
          description: 'Record that the customer got invoice ' + current.number + ' on ' + b.date, party: current.customer_name,
          facts: ['How they got it: ' + b.how, 'Open on it: ' + sum(current.open_cents, await bookCurrency(db)) + ', due ' + current.due_date, reminders.next,
            to.length && 'Reminders go to: ' + to.join(', '), to.length && enteredByAgent(await agentAddresses(db, customer, await askedAt(ctx)))] }
      },
      // Pantry sends nothing for it now, but its reminders start, and no earlier yes covers those.
      standing: { words: {
        'pantry.reminders.start': 'Agents may start Pantry’s payment reminders, in the wording and on the schedule in Settings, for an invoice they record as already with the customer. An address that an agent entered is asked about first.',
        'pantry.reminders.start.agent-address': 'Agents may start Pantry’s payment reminders, in the wording and on the schedule in Settings, for an invoice they record as already with the customer, also to addresses that agents entered and nobody checked.' },
      kind: async (b, ctx) => (await remindersOf(ctx.db, { ...await invoice(ctx.db, b.invoiceId), sent_at: deliveredAt(b.date) })).state === 'on' ? 'pantry.reminders.start' + await byAgentAddress(ctx, b.invoiceId) : null },
    }),
    writeTool(dispatch, {
      ...sale, receipt: row => ({ ...receipt(row), creditFor: row.credit_for }), resource: undefined,
      name: 'credit.issue', scope: 'credits:issue', clause: 'PAN-04', title: 'Credit an issued invoice',
      description: 'Post a credit against one issued invoice and apply it to any open balance. Use the same income accounts and tax codes as the sale. This moves no money. To return a card payment, pass the credit to pantry.refund.send next. If money already went back by hand, record that with pantry.refund.record. For an invoice in another currency give the line rates in that currency: the credit takes the invoice’s own rate, so it books no gain or loss. Sends nothing.',
      input: schema({ invoiceId: id, date: day, lines: saleLines, reason }),
      async inspect(db, b) {
        const original = await invoice(db, b.invoiceId), book = await bookCurrency(db)
        requireThat(original.kind === 'invoice' && original.status === 'issued', 'Invoice unavailable', 409)
        if (await one(db, "SELECT 1 FROM pt_accounts WHERE type = 'expense' AND id IN (SELECT value FROM json_each(?))", JSON.stringify((b.lines as Data[]).map(l => l.accountId))))
          throw new ToolRefusal('person_writes_off', 'A credit takes back a sale, so its lines take income accounts. A bad debt is a cost, and a person writes it off.', { next: 'Ask the owner to open the invoice under Sales in Pantry, choose Prepare a write-off with the date and the bad-debt account, then approve and issue the credit it makes. Do not book it here as a returned sale or a journal.' })
        let body: Data = { kind: 'credit', creditFor: original.id, customerId: original.customer_id, issueDate: b.date, memo: b.reason, lines: b.lines }
        let p = await parseInvoice(db, body)
        requireThat(p.issueDate >= original.issue_date, 'Date the credit on or after its invoice')
        const doc = await currencyDocument(db, 'invoice', original.id)
        if (doc) {
          const terms = await creditTerms(db, original, doc, p.total), books = await inBooks(db, doc.currency, p, { at: terms.rate, total: terms.total })
          body = { ...body, ...books, terms, written: writtenSale(p, b.reason, books.foreign.of), memo: withNote(b.reason, noteFor(books.foreign.of)) }
          p = await parseInvoice(db, body, { charged: books.taxes, rounding: books.rounding })
          requireThat(p.total === books.foreign.home, 'The converted lines do not add up to the total', 409)
        }
        const credited = await one(db, "SELECT coalesce(sum(total_cents),0) AS cents FROM pt_invoices WHERE kind='credit' AND credit_for=? AND status='issued'", original.id)
        // Items a person already refunded lowered this sale and its tax once.
        const returned = await one(db, "SELECT coalesce(sum(amount_cents),0) AS cents FROM pt_invoice_refunds WHERE invoice_id=? AND status IN ('approved','recorded')", original.id)
        requireThat(p.total <= original.total_cents - credited!.cents - returned!.cents, 'The credit is more than its invoice has left', 409)
        await assertOpen(db, p.issueDate)
        return { count: p.lines.length, value: p.total, source: [original.revision, original.open_cents, p.tax], body,
          description: 'Credit invoice ' + original.number + ' on ' + p.issueDate, party: original.customer_name, sumLabel: 'Credit with tax',
          facts: ['Reason: ' + b.reason, 'The invoice: ' + sum(original.total_cents, book) + ', of which ' + sum(original.open_cents, book) + ' is open', p.tax && 'Tax in the credit: ' + sum(p.tax, book),
            doc && 'In the invoice’s currency: ' + noteFor(body.foreign.of), ...await documentLines(db, b.lines, doc?.currency ?? book), 'This moves no money'] }
      },
    }),
  ]
}
