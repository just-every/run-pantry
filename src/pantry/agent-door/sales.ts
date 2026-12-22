// Sales the company already agreed. Issuing records the sale in the books. It
// never sends the document or collects money.
import { authority } from '../access'
import type { Command } from '../context'
import { requireThat } from '../core'
import { assertOpen, one, run } from '../db'
import { prepareInvoice } from '../integrations/postings'
import { invoice, parseInvoice } from '../invoices'
import { amount, day, description, id, reason, schema, writeTool, type Dispatch } from './tools'

const saleLines = { type: 'array', minItems: 1, maxItems: 100, items: schema({
  description, quantity: { type: 'string', pattern: '^[0-9]{1,9}(\\.[0-9]{1,3})?$' }, rate: amount, accountId: id, taxCode: id,
}, ['description', 'rate', 'accountId', 'taxCode']) }
const taxWords = 'Each line needs an income account and a tax decision: a taxCode ID from pantry.books.inspect, or exempt where the owner says no sales tax applies.'

const issueSale: Command = { need: 'post', async run(c, b) {
  const prepared = await prepareInvoice(c, { ...b, post: true })
  await run(c.db, [authority(c.actor, 'post'), ...prepared.statements])
  return invoice(c.db, prepared.id)
} }

export function salesTools(dispatch: Dispatch) {
  const sale = { financial: true, command: issueSale, resource: { kind: 'invoice', scope: 'invoices:read' } }
  const receipt = (row: Record<string, any>) => ({ id: row.id, number: row.number, total: row.total_cents })
  return [
    writeTool(dispatch, {
      ...sale, receipt, name: 'invoice.issue', scope: 'invoices:issue', clause: 'PAN-04', title: 'Issue an invoice in the books',
      description: 'Post an agreed sale to receivables, income and sales tax. ' + taxWords + ' Returns the number and total in minor units. Does not send the invoice.',
      input: schema({ customerId: id, issueDate: day, dueDate: day, memo: { type: 'string', maxLength: 1000 }, lines: saleLines }, ['customerId', 'issueDate', 'lines']),
      async inspect(db, b) {
        const p = await parseInvoice(db, b)
        await assertOpen(db, p.issueDate)
        return { count: p.lines.length, value: p.total, source: [p.customer.revision, p.tax],
          description: 'Invoice ' + p.customer.name + ' on ' + p.issueDate + ', due ' + p.dueDate + ' · ' + JSON.stringify(b.lines) }
      },
    }),
    writeTool(dispatch, {
      ...sale, receipt: row => ({ ...receipt(row), creditFor: row.credit_for }), resource: undefined,
      name: 'credit.issue', scope: 'credits:issue', clause: 'PAN-04', title: 'Credit an issued invoice',
      description: 'Post a credit against one issued invoice and apply it to any open balance. Use the same income accounts and tax codes as the sale. This moves no money. To return a card payment, pass the credit to pantry.refund.send next. If money already went back by hand, record that with pantry.refund.record. Sends nothing.',
      input: schema({ invoiceId: id, date: day, lines: saleLines, reason }),
      async inspect(db, b) {
        const original = await invoice(db, b.invoiceId)
        requireThat(original.kind === 'invoice' && original.status === 'issued', 'Invoice unavailable', 409)
        const body = { kind: 'credit', creditFor: original.id, customerId: original.customer_id, issueDate: b.date, memo: b.reason, lines: b.lines }
        const p = await parseInvoice(db, body)
        requireThat(p.issueDate >= original.issue_date, 'Date the credit on or after its invoice')
        const credited = await one(db, "SELECT coalesce(sum(total_cents),0) AS cents FROM pt_invoices WHERE kind='credit' AND credit_for=? AND status='issued'", original.id)
        requireThat(p.total <= original.total_cents - credited!.cents, 'The credit is more than its invoice has left', 409)
        await assertOpen(db, p.issueDate)
        return { count: p.lines.length, value: p.total, source: [original.revision, original.open_cents, p.tax], body,
          description: 'Credit ' + original.number + ' on ' + p.issueDate + ' · ' + b.reason + ' · ' + JSON.stringify(b.lines) }
      },
    }),
  ]
}
