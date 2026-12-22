// Sales the company already agreed. Issuing records the sale in the books and
// sending emails it to the customer. Neither collects money.
import { authority, who } from '../access'
import type { Command } from '../context'
import { bookCurrency, convertDocument, creditTerms, currencyDocument, decimal, documentCurrency, foreignCurrency, foreignResult, noteFor, settlementEvent, settlementFence, withNote, type Rate } from '../currency/foreign'
import { requireThat, type Data } from '../core'
import { assertOpen, one, run } from '../db'
import { invoiceStanding, mailUnavailable, sendInvoiceOnce } from '../delivery'
import { prepareInvoice } from '../integrations/postings'
import { invoice, parseInvoice } from '../invoices'
import { mailRefusal, NEVER_AGAIN } from '../mail-refusals'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { currencyCode, rateInput } from './currency'
import {amount, day,description, id, reason, schema, writeTool, type Dispatch } from './tools'

const saleLines = { type: 'array', minItems: 1, maxItems: 100, items: schema({
  description, quantity: { type: 'string', pattern: '^[0-9]{1,9}(\\.[0-9]{1,3})?$' }, rate: amount, accountId: id, taxCode: id,
}, ['description', 'rate', 'accountId', 'taxCode']) }
const taxWords = 'Each line needs an income account and a tax decision: a taxCode ID from pantry.books.inspect, or exempt where the owner says no sales tax applies. With VAT or GST use a code for zero-rated, exempt and reverse-charge sales too, so the period report counts them.'

const issueSale: Command = { need: 'post', async run(c, { foreign, taxes, terms, ...b }) {
  const prepared = await prepareInvoice(c, { ...b, post: true }, taxes), by = who(c.actor)
  await run(c.db, [authority(c.actor, 'post'), ...(terms ? await settlementFence(c.db, [b.creditFor]) : []), ...prepared.statements,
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
  return { lines, taxes: c.taxes, foreign: { home: c.total, of: c.of } }
}

const unknownNext = 'It may have arrived. Do not send it again. Ask the owner to check the invoice’s deliveries in Pantry and with the mail provider.'

/** One contact's outcome, by position. The address and the provider's own message stay in Pantry. */
export function outcome(d: Data, index: number) {
  const recipient = index + 1, detail = String(d.detail ?? '')
  if (d.status === 'accepted') return { recipient, status: 'accepted' }
  if (d.status === 'uncertain' || d.status === 'sending') return { recipient, status: 'unknown', next: unknownNext }
  const not = (code: string, message: string, next: string) => ({ recipient, status: 'not_sent', code, message, next })
  if (d.status === 'rate_limited') return not('rate_limited', 'The mail provider is at its sending limit.', 'Send it again later with a new idempotency_key.')
  if (d.status === 'suppressed') return not('no_mail_here', 'This installation does not send mail.', 'Ask the owner to deploy Pantry with a mail provider.')
  if (d.status === 'failed' && !NEVER_AGAIN.includes(detail)) return not('not_attempted', 'Pantry stopped before the mail provider was asked.', 'Ask the owner to read the reason on the invoice’s delivery.')
  const refusal = mailRefusal(detail), [code, reason] = refusal.code.split(':')
  return { ...not(code || 'refused', refusal.reason, refusal.next), ...(reason ? { reason } : {}) }
}

export function salesTools(dispatch: Dispatch) {
  const sale = { financial: true, command: issueSale, resource: { kind: 'invoice', scope: 'invoices:read' } }
  const receipt = (row: Record<string, any>) => ({ id: row.id, number: row.number, total: row.total_cents, ...(row.foreign ? foreignResult(row.foreign) : {}) })
  return [
    writeTool(dispatch, {
      ...sale, receipt, name: 'invoice.issue', scope: 'invoices:issue', clause: 'PAN-04', title: 'Issue an invoice in the books',
      description: 'Post an agreed sale to receivables, income and sales tax, VAT or GST. The rate is before tax. ' + taxWords + ' Returns the number and total in minor units. Does not send the invoice: use pantry.invoice.send. For a sale agreed in another currency give currency and the rate of the issue date, with line rates in that currency: total is then the book amount. Pantry’s own invoice shows the book currency only, so the company sends the customer that document itself.',
      input: schema({ customerId: id, issueDate: day, dueDate: day, memo: { type: 'string', maxLength: 1000 }, lines: saleLines,
        currency: { ...currencyCode, description: 'The currency the sale is in, when it is not the book currency' }, rate: rateInput }, ['customerId', 'issueDate', 'lines']),
      async inspect(db, { currency, rate, ...sent }) {
        const other = foreignCurrency(currency, await bookCurrency(db)), written = await parseInvoice(db, sent)
        requireThat(other || !rate, 'Give the three-letter code of the other currency with its rate, a two-decimal currency')
        const books = other ? await inBooks(db, other, written, { rate }) : null
        const b: Data = books ? { ...sent, ...books, memo: withNote(sent.memo, noteFor(books.foreign.of)) } : sent
        const p = books ? await parseInvoice(db, b, { statedTax: books.taxes }) : written
        await assertOpen(db, p.issueDate)
        requireThat(!books || p.total === books.foreign.home, 'The converted lines do not add up to the total', 409)
        return { count: p.lines.length, value: p.total, source: [p.customer.revision, p.tax], body: b,
          description: 'Invoice ' + p.customer.name + ' on ' + p.issueDate + ', due ' + p.dueDate + ' · ' + JSON.stringify(sent.lines) + (books ? ' · ' + noteFor(books.foreign.of) : '') }
      },
    }),
    writeTool(dispatch, {
      name: 'invoice.send', scope: 'invoices:send', clause: 'PAN-04', title: 'Email an issued invoice to its customer',
      description: 'Send one issued, unpaid invoice to the customer’s billing contacts, at most once each. You never see or choose the addresses. For each contact returns accepted, not_sent with the reason and next step, or unknown. Accepted means the mail provider took it, not that it was delivered, read or paid. After a lost answer call again with the same idempotency_key. Never send the same invoice another way.',
      input: schema({ invoiceId: id }), external: true, command: sendInvoiceOnce, resource: { kind: 'invoice', scope: 'invoices:read' },
      receipt(row) {
        const deliveries = row.deliveries.map(outcome)
        return { id: row.invoice.id, number: row.invoice.number, recipients: deliveries.length, accepted: deliveries.filter((d: Data) => d.status === 'accepted').length, deliveries }
      },
      async inspect(db, b) {
        const unavailable = mailUnavailable(dispatch.env)
        if (unavailable) throw new ToolRefusal('mail_unavailable', 'This installation cannot send mail.', { next: 'The invoice stays issued and unsent. Ask the owner to set up mail for Pantry.' })
        const current = await invoice(db, b.invoiceId)
        requireThat(current.kind === 'invoice' && current.status === 'issued', 'Issue the invoice before sending it', 409)
        requireThat(current.open_cents > 0, 'This invoice is paid; there is nothing to send', 409)
        if (await currencyDocument(db, 'invoice', current.id)) throw new ToolRefusal('foreign_invoice', 'Pantry’s invoice shows the book currency, and this sale was agreed in another one.', { next: 'Ask the owner to send the customer the invoice in its own currency. The books already hold it.' })
        const standing = await invoiceStanding(db, current), ready = standing.filter(s => s.state === 'ready')
        if (!ready.length) {
          if (standing.some(s => s.state === 'unknown')) throw new ToolRefusal('delivery_unknown', 'An earlier send of this invoice has no confirmed answer.', { next: unknownNext })
          const stopped = standing.find(s => s.state === 'stopped')
          if (stopped && !standing.some(s => s.state === 'accepted')) {
            const { code, reason, next } = mailRefusal(stopped.detail)
            throw new ToolRefusal(code, reason, { next })
          }
          throw new ToolRefusal('invoice_already_sent', 'The mail provider already accepted this invoice.', { next: 'Do not send it again. Ask the owner if the customer needs another copy.' })
        }
        const customer = (await one(db, 'SELECT name, revision FROM pt_contacts WHERE id = ?', current.customer_id))!
        return { count: 1, body: { id: current.id }, recipients: { count: ready.length, known: ready.every(s => s.known) },
          source: [current.revision, current.open_cents, customer.revision, standing.map(s => s.state)],
          description: 'Email invoice ' + current.number + ' to ' + ready.length + ' billing contact' + (ready.length === 1 ? '' : 's') + ' of ' + customer.name }
      },
    }),
    writeTool(dispatch, {
      ...sale, receipt: row =>({ ...receipt(row), creditFor: row.credit_for }), resource: undefined,
      name: 'credit.issue', scope: 'credits:issue', clause: 'PAN-04', title: 'Credit an issued invoice',
      description: 'Post a credit against one issued invoice and apply it to any open balance. Use the same income accounts and tax codes as the sale. If money already went back to the customer, record it next with pantry.refund.record. For an invoice in another currency give the line rates in that currency: the credit takes the invoice’s own rate, so it books no gain or loss. Does not send or refund anything.',
      input: schema({ invoiceId: id, date: day, lines: saleLines, reason }),
      async inspect(db, b) {
        const original = await invoice(db, b.invoiceId)
        requireThat(original.kind === 'invoice' && original.status === 'issued', 'Invoice unavailable', 409)
        let body: Data = { kind: 'credit', creditFor: original.id, customerId: original.customer_id, issueDate: b.date, memo: b.reason, lines: b.lines }
        let p = await parseInvoice(db, body)
        requireThat(p.issueDate >= original.issue_date, 'Date the credit on or after its invoice')
        const doc = await currencyDocument(db, 'invoice', original.id)
        if (doc) {
          const terms = await creditTerms(db, original, doc, p.total), books = await inBooks(db, doc.currency, p, { at: terms.rate, total: terms.total })
          body = { ...body, ...books, terms, memo: withNote(b.reason, noteFor(books.foreign.of)) }
          p = await parseInvoice(db, body, { statedTax: books.taxes })
          requireThat(p.total === books.foreign.home, 'The converted lines do not add up to the total', 409)
        }
        const credited = await one(db, "SELECT coalesce(sum(total_cents),0) AS cents FROM pt_invoices WHERE kind='credit' AND credit_for=? AND status='issued'", original.id)
        requireThat(p.total <= original.total_cents - credited!.cents, 'The credit is more than its invoice has left', 409)
        await assertOpen(db, p.issueDate)
        return { count: p.lines.length, value: p.total, source: [original.revision, original.open_cents, p.tax], body,
          description: 'Credit ' + original.number + ' on ' + p.issueDate + ' · ' + b.reason + ' · ' + JSON.stringify(b.lines) }
      },
    }),
  ]
}
