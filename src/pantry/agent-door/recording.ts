import { authority, who } from '../access'
import { cents, date, requireThat, text, uid, now, type Data } from '../core'
import { all, assertOpen, audit, changed, one, q, run } from '../db'
import { invoice } from '../invoices'
import { balanced, entry, entryStatements, journalCommands, parseLines } from '../journal'
import { requiresOwner } from '../receipts/draft-approval'
import { sourceDocument } from '../contacts'
import { bill, billStatements, parseBill, payableCommands } from '../payables'
import { refundJournal } from '../refunds/posting'
import { refundSource } from '../refunds/store'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { amount, day, id, reason, schema, writeTool, type Dispatch } from './tools'

const source = schema({ fileName: id, base64: { type: 'string', minLength: 1, description: 'The file, up to about 700 KB' },
  mediaType: { enum: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain', 'text/csv'] } })
const sourced = (b: Data) => b.source ? ' · source ' + b.source.fileName : ' · no source document'

/** Whether the record now holds a source document, or why the close will still ask for one. */
async function evidence(db: D1Database, kind: 'bill' | 'journal', id: string, sent: boolean) {
  if (!sent) return 'missing'
  return await one(db, 'SELECT 1 FROM pt_documents WHERE linked_kind=? AND linked_id=?', kind, id) ? 'attached' : 'duplicate'
}

export function recordingTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'receipt.record', scope: 'receipts:record', clause: 'PAN-06', title: 'Record an outside receipt',
      description: 'Apply money already received to one issued invoice. Supply the bank account, date, decimal amount and evidence reference. No collection or send.',
      input: schema({ invoiceId: id, bankAccountId: id, date: day, amount, reference: { ...reason, maxLength: 80 } }),
      financial: true, command: payableCommands['payment.record'], resource: { kind: 'payment', scope: 'payments:read' },
      async inspect(db, b) {
        const sale = await invoice(db, b.invoiceId)
        const value = cents(b.amount, 'Receipt')
        requireThat(sale.kind === 'invoice' && sale.status === 'issued' && sale.open_cents >= value, 'Invoice unavailable', 409)
        return { count: 1, value, source: [sale.revision, sale.open_cents],
          description: 'Receipt for ' + sale.number + ' on ' + b.date + ' into ' + b.bankAccountId + ' · ' + b.reference,
          body: { ...b, direction: 'received', contactId: sale.customer_id, allocations: [{ targetId: sale.id, amount: b.amount }] } }
      },
    }),
    writeTool(dispatch, {
      name: 'receipt.reverse', scope: 'receipts:reverse', clause: 'PAN-06', title: 'Correct a signed outside receipt',
      description: 'Reverse an unmatched receipt recorded through this door by payment ID. Reopens the invoice and retains both entries. No funds move.',
      input: schema({ paymentId: id, date: day, reason }), financial: true, command: journalCommands['journal.reverse'],
      resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        const payment = await one(db, `SELECT p.journal_id,p.payment_date,p.amount_cents FROM pt_payments p
          JOIN pt_audit a ON a.subject_kind='payment' AND a.subject_id=p.id AND a.action='payment.record'
          WHERE p.id=? AND p.reversal_id IS NULL AND p.direction='received' AND a.actor_kind='agent'
            AND json_extract(a.detail,'$.business.operation') IS NOT NULL`, b.paymentId)
        requireThat(payment, 'Signed receipt unavailable', 409)
        return { count: 1, value: payment.amount_cents, source: payment,
          body: { id: payment.journal_id, date: b.date, memo: b.reason },
          description: 'Reverse receipt ' + b.paymentId + ' on ' + b.date + ' · ' + b.reason }
      },
    }),
    writeTool(dispatch, {
      name: 'refund.record', scope: 'refunds:record', clause: 'PAN-06', title: 'Record an outside credit refund',
      description: 'Record a refund already paid outside Pantry against an issued credit. Never requests a payment or approves a refund draft.',
      input: schema({ creditId: id, bankAccountId: id, amount, date: day, reason }),
      financial: true, resource: { kind: 'refund', scope: 'refunds:read' },
      async inspect(db, b) {
        const { row, available } = await refundSource(db, 'credit', b.creditId)
        const value = cents(b.amount, 'Refund'), when = date(b.date)
        requireThat(value <= available && when >= row.issue_date, 'Credit unavailable', 409)
        requireThat(await one(db, `SELECT 1 FROM pt_bank_accounts b JOIN pt_accounts a ON a.id=b.account_id
          WHERE b.id=? AND a.active=1 AND a.type='asset'`, b.bankAccountId), 'Choose an active bank')
        await assertOpen(db, when)
        return { count: 1, value, source: [row.revision, available],
          description: 'Outside refund of ' + row.number + ' on ' + when + ' from ' + b.bankAccountId + ' · ' + b.reason,
          body: { credit: row, amount_cents: value, refund_date: when, customer_id: row.customer_id,
            bank_account_id: b.bankAccountId, reason: text(b.reason, 'Reason') } }
      },
      command: { need: 'post', async run({ actor, db }, b) {
        const id = uid(), journalId = uid()
        // The update fires the native availability and credit cash cap triggers.
        // No approval is manufactured or consumed. There is no provider branch.
        await run(db, [authority(actor, 'post'),
          q(`INSERT INTO pt_customer_refunds (id,source_kind,source_id,customer_id,invoice_id,amount_cents,
            refund_date,bank_account_id,method,reason,status,revision,prepared_by,created_at,updated_at)
            VALUES (?,'credit',?,?,?,?,?,?,'recorded',?,'draft',?,?,?,?)`,
          id, b.credit.id, b.customer_id, b.credit.credit_for, b.amount_cents, b.refund_date, b.bank_account_id, b.reason, uid(), actor.email, now(), now()),
          ...await refundJournal(db, { ...b, id }, journalId, actor.email, 'agent'),
          q("UPDATE pt_customer_refunds SET status='succeeded',journal_id=?,revision=? WHERE id=? AND status='draft'", journalId, uid(), id),
          changed(), audit(who(actor), 'customer-refund.outcome', 'customer-refund', id, { status: 'succeeded', journalId, method: 'recorded' })])
        return { id }
      } },
    }),
    writeTool(dispatch, {
      name: 'bill.record', scope: 'bills:record', clause: 'BILL-001', title: 'Record a supplier bill',
      description: 'Enter a bill received from an existing supplier, named exactly as in Pantry, with its reference, dates and expense or asset lines. Use an asset account such as prepaid expenses for a cost that belongs to a later month. Include the document as source or the close will ask for it. Returns posted, or awaiting-owner when the company requires owner approval. Never pays.',
      input: schema({ supplier: { ...id, description: 'Supplier name in Pantry' }, reference: { ...reason, maxLength: 80 }, billDate: day, dueDate: day,
        lines: { type: 'array', minItems: 1, maxItems: 100, items: schema({ accountId: id, amount, description: reason }) }, source },
      ['supplier', 'reference', 'billDate', 'dueDate', 'lines']),
      financial: true, receipt: row => row,
      async inspect(db, b) {
        const found = await all(db, "SELECT id FROM pt_contacts WHERE kind='vendor' AND active=1 AND erased_at IS NULL AND lower(name)=lower(?)", b.supplier.trim())
        if (found.length !== 1) throw new ToolRefusal('supplier_unavailable', found.length ? 'More than one active supplier has this name.' : 'No active supplier has this name.',
          { next: 'Use the exact name in Pantry, or ask the owner to add or rename the supplier under Sales & bills.' })
        const { lines, ...rest } = b, body = { ...rest, vendorId: found[0].id, lines }
        const parsed = await parseBill(db, body)
        await assertOpen(db, parsed.billDate)
        if (await one(db, "SELECT 1 FROM pt_bills WHERE vendor_id=? AND lower(reference)=lower(?) AND status<>'void'", parsed.vendor.id, parsed.reference))
          throw new ToolRefusal('bill_exists', 'This supplier reference is already in the books.', { next: 'Check pantry.payables.aging. Do not enter the bill again under another reference.' })
        const ownerRequired = await requiresOwner(db, { ...parsed, vendorId: parsed.vendor.id })
        return { count: lines.length, value: parsed.total, source: [parsed.vendor.revision, ownerRequired], body: { ...body, ownerRequired },
          description: 'Bill ' + parsed.reference + ' from ' + parsed.vendor.name + ' dated ' + parsed.billDate + ' due ' + parsed.dueDate + ' · '
            + JSON.stringify(lines) + sourced(b) + (ownerRequired ? ' · waits for owner approval in Sales & bills' : '') }
      },
      command: { need: 'record', async run(c, { source, ownerRequired, ...b }) {
        const { id, statements } = await billStatements(c, { ...b, post: !ownerRequired })
        const vendor = await one(c.db, 'SELECT name FROM pt_contacts WHERE id=?', b.vendorId)
        const total = b.lines.reduce((n: number, l: Data) => n + cents(l.amount, 'Amount'), 0)
        await run(c.db, [...statements,
          ...(ownerRequired ? [q("UPDATE pt_bills SET submitted_revision=revision WHERE id=? AND status='draft'", id), changed(), audit(who(c.actor), 'bill.submit', 'bill', id)] : []),
          ...(source ? await sourceDocument(c, { ...source, name: source.fileName }, 'bill', id,
            { vendor: vendor!.name, invoiceNumber: b.reference, date: b.billDate, total }) : [])])
        return { id, status: ownerRequired ? 'awaiting-owner' : 'posted', evidence: await evidence(c.db, 'bill', id, !!source) }
      } },
    }),
    writeTool(dispatch, {
      name: 'bill.payment.record', scope: 'bill-payments:record', clause: 'PAN-06', title: 'Record an outside bill payment',
      description: 'Apply money already paid to one posted bill. Take the billId from pantry.bill.record or pantry.payables.aging. Supply the bank or card account, date, decimal amount and evidence reference. Never sends money.',
      input: schema({ billId: id, bankAccountId: id, date: day, amount, reference: { ...reason, maxLength: 80 } }),
      financial: true, command: payableCommands['payment.record'], resource: { kind: 'payment', scope: 'payments:read' },
      async inspect(db, b) {
        const due = await bill(db, b.billId), value = cents(b.amount, 'Payment')
        requireThat((due.status === 'posted' || due.opening) && due.open_cents >= value, 'Bill unavailable', 409)
        return { count: 1, value, source: [due.revision, due.open_cents],
          description: 'Payment of bill ' + due.reference + ' on ' + b.date + ' from ' + b.bankAccountId + ' · ' + b.reference,
          body: { ...b, direction: 'paid', contactId: due.vendor_id, allocations: [{ targetId: due.id, amount: b.amount }] } }
      },
    }),
    writeTool(dispatch, {
      name: 'journal.record', scope: 'journals:post', clause: 'PAN-10', title: 'Post a supported journal',
      description: 'Post new balanced debit and credit lines with a source memo. Use decimal amounts. Include the receipt or invoice as source for a cost paid by bank or card. Receivables and payables take bills, receipts and payments instead.',
      input: schema({ date: day, memo: reason, lines: { type: 'array', minItems: 2,
        items: schema({ accountId: id, debit: amount, credit: amount }, ['accountId']) }, source }, ['date', 'memo', 'lines']),
      financial: true, receipt: row => row, resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        await assertOpen(db, date(b.date))
        if (await one(db, "SELECT 1 FROM pt_accounts WHERE subtype IN ('receivable','payable') AND id IN (SELECT value FROM json_each(?))", JSON.stringify(b.lines.map((l: Data) => l.accountId))))
          throw new ToolRefusal('control_account', 'Receivables and payables take no direct journal lines.',
            { next: 'Use pantry.bill.record for a supplier bill, pantry.bill.payment.record for its payment and pantry.receipt.record for a customer receipt.' })
        const lines = await parseLines(db, b.lines)
        return { count: lines.length, value: balanced(lines).debit, body: { date: b.date, memo: text(b.memo, 'Memo'), lines, source: b.source },
          description: b.date + ' · ' + b.memo + ' · ' + JSON.stringify(b.lines) + (b.source ? sourced(b) : '') }
      },
      command: { need: 'post', async run(c, b) {
        const { db, actor } = c, id = uid()
        await run(db, [authority(actor, 'post'), ...entryStatements({ id, date: b.date, memo: b.memo,
          sourceKind: 'manual', preparedBy: actor.email, preparedKind: 'agent', lines: b.lines }, actor.email),
          audit(who(actor), 'journal.post', 'journal', id, { memo: b.memo }),
          ...(b.source ? await sourceDocument(c, { ...b.source, name: b.source.fileName }, 'journal', id,
            { vendor: null, invoiceNumber: null, date: b.date, total: balanced(b.lines).debit }) : [])])
        return { id, ...(b.source ? { evidence: await evidence(db, 'journal', id, true) } : {}) }
      } },
    }),
    writeTool(dispatch, {
      name: 'journal.reverse', scope: 'journals:reverse', clause: 'PAN-11', title: 'Reverse a manual posting',
      description: 'Correct a posted manual journal by linking a dated reversal. Never edits the original.',
      input: schema({ id, date: day, memo: reason }), financial: true, command: journalCommands['journal.reverse'],
      resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        const original = await entry(db, b.id)
        requireThat(original.source_kind === 'manual' && original.status === 'posted', 'Manual posting required', 409)
        return { count: original.lines.length, value: original.lines.reduce((n: number, l: { debit_cents: number }) => n + l.debit_cents, 0),
          source: original.revision, description: 'Reverse entry ' + original.number + ' on ' + b.date + ' · ' + b.memo }
      },
    }),
  ]
}
