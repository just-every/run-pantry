// Sales and bills the company already agreed. Issuing records the sale in the
// books. It never sends the document, collects money or pays a vendor.
import { authority } from '../access'
import type { Command } from '../context'
import { cents, date, requireThat } from '../core'
import { assertOpen, one, periodOpen, run } from '../db'
import { documentStatements } from '../contacts'
import { prepareInvoice } from '../integrations/postings'
import { invoice, parseInvoice } from '../invoices'
import { journalCommands } from '../journal'
import { bill, billStatements, parseBill, payableCommands } from '../payables'
import { amount, day, id, reason, schema, writeTool, type Dispatch } from './tools'

const description = { type: 'string', minLength: 1, maxLength: 500 }
const saleLines = { type: 'array', minItems: 1, maxItems: 100, items: schema({
  description, quantity: { type: 'string', pattern: '^[0-9]{1,9}(\\.[0-9]{1,3})?$' }, rate: amount, accountId: id, taxCode: id,
}, ['description', 'rate', 'accountId', 'taxCode']) }
const taxWords = 'Each line needs an income account and a tax decision: a taxCode ID from pantry.books.inspect, or exempt where the owner says no sales tax applies.'

const issueSale: Command = { need: 'post', async run(c, b) {
  const prepared = await prepareInvoice(c, { ...b, post: true })
  await run(c.db, [authority(c.actor, 'post'), ...prepared.statements])
  return invoice(c.db, prepared.id)
} }
const recordBill: Command = { need: 'record', async run(c, b) {
  const prepared = await billStatements(c, { ...b, post: true })
  await run(c.db, prepared.statements)
  return bill(c.db, prepared.id)
} }
const attachDocument: Command = { need: 'record', async run(c, b) {
  const prepared = await documentStatements(c, b)
  await run(c.db, [...prepared.statements, periodOpen(b.day)])
  return (await one(c.db, 'SELECT id,linked_id FROM pt_documents WHERE id=?', prepared.id))!
} }

async function postedBill(db: D1Database, billId: string) {
  const current = await bill(db, billId)
  requireThat(current.status === 'posted', 'Posted bill required', 409)
  await assertOpen(db, current.bill_date)
  return current
}

export function salesAndBillTools(dispatch: Dispatch) {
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
      description: 'Post a credit against one issued invoice and apply it to any open balance. Use the same income accounts and tax codes as the sale. If money already went back to the customer, record it next with pantry.refund.record. Does not send or refund anything.',
      input: schema({ invoiceId: id, date: day, lines: saleLines, reason }),
      async inspect(db, b) {
        const original = await invoice(db, b.invoiceId)
        requireThat(original.kind === 'invoice' && original.status === 'issued', 'Invoice unavailable', 409)
        const body = { kind: 'credit', creditFor: original.id, customerId: original.customer_id, issueDate: b.date, memo: b.reason, lines: b.lines }
        const p = await parseInvoice(db, body)
        requireThat(p.issueDate >= original.issue_date, 'Date the credit on or after its invoice')
        requireThat(p.total <= original.total_cents, 'The credit is more than its invoice', 409)
        await assertOpen(db, p.issueDate)
        return { count: p.lines.length, value: p.total, source: [original.revision, original.open_cents, p.tax], body,
          description: 'Credit ' + original.number + ' on ' + p.issueDate + ' · ' + b.reason + ' · ' + JSON.stringify(b.lines) }
      },
    }),
    writeTool(dispatch, {
      name: 'bill.record', scope: 'bills:record', clause: 'PAN-05', title: 'Record a vendor bill',
      description: 'Post a bill the company received to payables and its expense or asset accounts. reference is the vendor’s invoice number. Attach the bill with pantry.bill.document so the month can close. Does not pay it.',
      input: schema({ vendorId: id, reference: { ...reason, maxLength: 80 }, billDate: day, dueDate: day, memo: { type: 'string', maxLength: 1000 },
        lines: { type: 'array', minItems: 1, maxItems: 100, items: schema({ description, accountId: id, amount }) } }, ['vendorId', 'reference', 'billDate', 'lines']),
      financial: true, command: recordBill, receipt: row => ({ id: row.id, total: row.total_cents }),
      async inspect(db, b) {
        const p = await parseBill(db, b)
        await assertOpen(db, p.billDate)
        return { count: p.lines.length, value: p.total, source: p.vendor.revision,
          description: 'Bill ' + p.reference + ' from ' + p.vendor.name + ' on ' + p.billDate + ', due ' + p.dueDate + ' · ' + JSON.stringify(b.lines) }
      },
    }),
    writeTool(dispatch, {
      name: 'bill.document', scope: 'bills:record', clause: 'PAN-05', title: 'Attach the source document to a bill',
      description: 'Keep the exact file a vendor sent as evidence for a posted bill. attached false means the file looks like one already kept and a person must decide.',
      input: schema({ billId: id, fileName: id, mediaType: { enum: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain'] },
        base64: { type: 'string', minLength: 4, maxLength: 2_000_000, pattern: '^[A-Za-z0-9+/]+=*$' } }),
      command: attachDocument, receipt: row => ({ id: row.id, attached: row.linked_id !== null }),
      async inspect(db, b) {
        const current = await postedBill(db, b.billId)
        return { count: 1, source: current.revision, description: 'Attach ' + b.fileName + ' to bill ' + current.reference,
          body: { name: b.fileName, mediaType: b.mediaType, base64: b.base64, linkedKind: 'bill', linkedId: current.id, day: current.bill_date } }
      },
    }),
    writeTool(dispatch, {
      name: 'bill.no_document', scope: 'bills:waive-document', clause: 'PAN-05', title: 'Record why a bill has no document',
      description: 'Record the reason a posted bill’s source document cannot be obtained. The close then accepts the bill, and the reason stays on it. Attach the document instead whenever there is one.',
      input: schema({ billId: id, reason }), command: payableCommands['bill.waive-evidence'],
      async inspect(db, b) {
        const current = await postedBill(db, b.billId)
        return { count: 1, source: current.revision, body: { id: current.id, revision: current.revision, reason: b.reason },
          description: 'No document for bill ' + current.reference + ' · ' + b.reason }
      },
    }),
    writeTool(dispatch, {
      name: 'bill.payment', scope: 'bill-payments:record', clause: 'PAN-06', title: 'Record a bill payment already made',
      description: 'Apply money that already left the bank or card to one posted bill. Supply the account, date, decimal amount and evidence reference. Never pays the vendor.',
      input: schema({ billId: id, bankAccountId: id, date: day, amount, reference: { ...reason, maxLength: 80 } }),
      financial: true, command: payableCommands['payment.record'], resource: { kind: 'payment', scope: 'payments:read' },
      async inspect(db, b) {
        const owed = await bill(db, b.billId), value = cents(b.amount, 'Payment')
        requireThat(owed.status === 'posted' || owed.opening, 'Posted bill required', 409)
        requireThat(owed.open_cents >= value, 'The payment is more than the bill has open', 409)
        return { count: 1, value, source: [owed.revision, owed.open_cents],
          description: 'Payment of bill ' + owed.reference + ' on ' + b.date + ' from ' + b.bankAccountId + ' · ' + b.reference,
          body: { direction: 'paid', contactId: owed.vendor_id, bankAccountId: b.bankAccountId, date: b.date, amount: b.amount,
            reference: b.reference, allocations: [{ targetId: owed.id, amount: b.amount }] } }
      },
    }),
    writeTool(dispatch, {
      name: 'payable.reverse', scope: 'payables:reverse', clause: 'PAN-11', title: 'Correct a signed bill or bill payment',
      description: 'Reverse a bill or an unmatched bill payment recorded through this door. Reverse the payments before their bill. A reversed bill keeps its reference, so add a suffix such as -2 to the corrected one. Keeps both entries. No funds move.',
      input: schema({ kind: { enum: ['bill', 'payment'] }, id, date: day, reason }), financial: true, command: journalCommands['journal.reverse'],
      resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        const row = await one(db, `SELECT r.*, a.id AS signed FROM (SELECT 'bill' AS kind,id,journal_id,total_cents AS amount FROM pt_bills WHERE status='posted'
            UNION ALL SELECT 'payment',id,journal_id,amount_cents FROM pt_payments WHERE direction='paid' AND reversal_id IS NULL) r
          JOIN pt_audit a ON a.subject_kind=r.kind AND a.subject_id=r.id AND a.action=r.kind || '.record' AND a.actor_kind='agent'
            AND json_extract(a.detail,'$.business.operation') IS NOT NULL WHERE r.kind=? AND r.id=?`, b.kind, b.id)
        requireThat(row, 'Signed payable unavailable', 409)
        return { count: 1, value: row.amount, source: row, body: { id: row.journal_id, date: date(b.date), memo: b.reason },
          description: 'Reverse ' + b.kind + ' ' + b.id + ' on ' + b.date + ' · ' + b.reason }
      },
    }),
  ]
}
