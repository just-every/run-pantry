// Supplier bills and the payments already made for them. Each tool records
// what the company received or paid. None of them pays a supplier.
import { authority, who } from '../access'
import type { Command } from '../context'
import { AGENT_DOCUMENT_BYTES, documentStatements } from '../contacts'
import { cents, date, requireThat, type Data } from '../core'
import { all, assertOpen, audit, changed, one, periodOpen, q, run } from '../db'
import { journalCommands } from '../journal'
import { bill, billStatements, parseBill, payableCommands } from '../payables'
import { requiresOwner } from '../receipts/draft-approval'
import { heldBill, newPayment, newReversal } from '../repeats'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { bookCurrency, convertDocument, decimal, documentCurrency, foreignCurrency, foreignResult, noteFor, withNote } from '../currency/foreign'
import { currencyCode, foreignMoney, foreignWords, rateInput } from './currency'
import { foreignPayment, recordSettlement, settledReceipt } from './settlement'
import { evidence, file, source, sourced, sourceStatements } from './source-document'
import { amount, day, description, id, reason, schema, writeTool, type Dispatch } from './tools'

const recordBill: Command = { need: 'record', async run(c, { source: sent, ownerRequired, supplierName, total, foreign, ...b }) {
  const { id: billId, statements } = await billStatements(c, { ...b, post: !ownerRequired })
  await run(c.db, [...statements, ...(foreign ? documentCurrency(who(c.actor), 'bill', billId, b.vendorId, total, foreign) : []),
    ...(ownerRequired ? [q("UPDATE pt_bills SET submitted_revision=revision WHERE id=? AND status='draft'", billId), changed(), audit(who(c.actor), 'bill.submit', 'bill', billId)] : []),
    ...await sourceStatements(c, sent, 'bill', billId, { vendor: supplierName, invoiceNumber: b.reference, date: b.billDate, total })])
  return { id: billId, status: ownerRequired ? 'awaiting-owner' : 'posted', total, ...(foreign ? foreignResult(foreign) : {}), evidence: await evidence(c.db, 'bill', billId, !!sent) }
} }
/** A bill in another currency becomes the same bill in book currency, line by line. */
async function inBooks(db: D1Database, { currency, rate, bankAmount, ...b }: Data) {
  const other = foreignCurrency(currency, await bookCurrency(db))
  requireThat(other || (!rate && !bankAmount), 'Give the three-letter code of the other currency with its rate, a two-decimal currency')
  if (!other) return { body: b }
  const written = await parseBill(db, b), costs = written.lines.filter(l => l.taxRole !== 'tax')
  const c = await convertDocument(db, { currency: other, day: written.billDate, rate, bankCents: bankAmount ? cents(bankAmount, 'Bank amount') : null }, costs.map(l => ({ net: l.amount, tax: l.taxRole === 'net' ? l.tax : 0 })))
  const lines = b.lines.map((l: Data, i: number) => ({ ...l, amount: decimal(c.nets[i]), ...(costs[i].taxRole === 'net' ? { tax: decimal(c.taxes[i]) } : { tax: undefined }) }))
  return { body: { ...b, lines, memo: withNote(b.memo, noteFor(c.of)) }, foreign: c.of }
}
const attachDocument: Command = { need: 'record', async run(c, b) {
  const prepared = await documentStatements(c, b, AGENT_DOCUMENT_BYTES)
  await run(c.db, [...prepared.statements, periodOpen(b.day)])
  return (await one(c.db, 'SELECT id,linked_id FROM pt_documents WHERE id=?', prepared.id))!
} }

/** The one active supplier with this ID or this name, whatever its capitals. */
async function supplierId(db: D1Database, supplier: string) {
  const found = await all(db, `SELECT id FROM pt_contacts WHERE kind='vendor' AND active=1 AND erased_at IS NULL
    AND (id=? OR lower(name)=lower(?))`, supplier.trim(), supplier.trim())
  if (found.length === 1) return found[0].id
  throw new ToolRefusal('supplier_unavailable', found.length ? 'More than one active supplier has this name.' : 'No active supplier has this name or ID.',
    { next: found.length ? 'Use the ID pantry.contact.record returned, or ask the owner to rename one under Sales & bills.'
      : 'Add a new supplier with pantry.contact.record and use its ID. Without that grant, ask the owner to add it under Sales & bills.' })
}

async function postedBill(db: D1Database, billId: string) {
  const current = await bill(db, billId)
  requireThat(current.status === 'posted', 'Posted bill required', 409)
  await assertOpen(db, current.bill_date)
  return current
}

export function billTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'bill.record', scope: 'bills:record', clause: 'PAN-05', title: 'Record a supplier bill',
      description: 'Enter a bill received from a supplier, with its reference, dates and expense or asset lines. Use an asset account such as prepaid expenses for a cost that belongs to a later month. For VAT or GST the company reclaims, give each line its taxCode and the amount before tax: Pantry adds the tax to the bill, or accounts for both sides of a reverse charge. Leave taxCode out and enter the full amount when the tax cannot be reclaimed. Include the document as source, or add it later with pantry.bill.document, or the close will ask for it. Enter a bill in another currency as written, with currency and the rate of its bill date: total is then the book amount. Returns posted, or awaiting-owner when the company requires owner approval. Never pays.',
      input: schema({ supplier: { ...id, description: 'Supplier name in Pantry, or the ID from pantry.contact.record' },
        reference: { ...reason, maxLength: 80, description: 'The supplier’s own invoice number' }, billDate: day, dueDate: { ...day, description: 'Supplier terms apply when left out' },
        memo: { type: 'string', maxLength: 1000 },
        lines: { type: 'array', minItems: 1, maxItems: 100, items: schema({ accountId: id, amount, description,
          taxCode: { ...id, description: 'VAT or GST code ID from pantry.books.inspect. The amount is then before tax' },
          tax: { ...amount, description: 'The tax the supplier printed for this line, when it differs by a cent or two from the rate' } }, ['accountId', 'amount', 'description']) }, source,
        currency: { ...currencyCode, description: 'The currency the bill is written in, when it is not the book currency. Line amounts and tax are then in it' },
        rate: rateInput, bankAmount: { ...amount, description: 'Instead of rate, for a bill paid at once: the book currency the bank or card took for the whole bill, without its own fee' } },
      ['supplier', 'reference', 'billDate', 'lines']),
      financial: true, command: recordBill, receipt: row => row,
      async inspect(db, { supplier, ...sent }) {
        const vendorId = await supplierId(db, supplier), held = await heldBill(db, vendorId, String(sent.reference).trim())
        if (held) throw new ToolRefusal('bill_exists', 'This supplier reference is already in the books.', { next: held })
        const { body: b, foreign } = await inBooks(db, { ...sent, vendorId }), body: Data = { ...b, foreign }
        const p = await parseBill(db, body)
        await assertOpen(db, p.billDate)
        const ownerRequired = await requiresOwner(db, { ...p, vendorId: p.vendor.id })
        const costs = p.lines.filter(l => l.taxRole !== 'tax'), tax = (role: string) => costs.filter(l => l.taxRole === role).reduce((n, l) => n + l.tax, 0)
        const taxed = [['tax', tax('net')], ['reverse-charge tax', tax('reverse')]].filter(([, n]) => n).map(([label, n]) => ' · ' + label + ' ' + (Number(n) / 100).toFixed(2)).join('')
        return { count: costs.length, value: p.total, source: [p.vendor.revision, ownerRequired],
          body: { ...body, reference: p.reference, ownerRequired, supplierName: p.vendor.name, total: p.total },
          description: 'Bill ' + p.reference + ' from ' + p.vendor.name + ' dated ' + p.billDate + ' due ' + p.dueDate + ' · '
            + JSON.stringify(b.lines) + taxed + (foreign ? ' · ' + noteFor(foreign) : '') + sourced(sent) + (ownerRequired ? ' · waits for owner approval in Sales & bills' : '') }
      },
    }),
    writeTool(dispatch, {
      name: 'bill.document', scope: 'bills:record', clause: 'PAN-05', title: 'Attach the source document to a bill',
      description: 'Keep the exact file a supplier sent as evidence for a posted bill. evidence is duplicate when the file looks like one already kept and a person must decide.',
      input: schema({ billId: id, ...file }),
      command: attachDocument, receipt: row => ({ id: row.id, evidence: row.linked_id === null ? 'duplicate' : 'attached' }),
      async inspect(db, b) {
        const current = await postedBill(db, b.billId)
        return { count: 1, source: current.revision, description: 'Attach ' + b.fileName + ' to bill ' + current.reference + ' from ' + current.vendor_name,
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
      name: 'bill.payment.record', scope: 'bill-payments:record', clause: 'PAN-06', title: 'Record an outside bill payment',
      description: 'Apply money already paid to one posted bill. Take the billId from pantry.bill.record or pantry.payables.aging. Supply the bank or card account, date, decimal amount and evidence reference. Never sends money.' + foreignWords,
      input: schema({ billId: id, bankAccountId: id, date: day, reference: { ...reason, maxLength: 80 },
        ...foreignMoney('What left the bank or card for this bill', 'The part of amount the bank kept as its own fee, and the expense account for it. A fee on its own statement line is not part of amount: add it when you match that line') },
      ['billId', 'bankAccountId', 'date', 'reference']),
      financial: true, command: recordSettlement, receipt: settledReceipt, resource: { kind: 'payment', scope: 'payments:read' },
      async inspect(db, b) {
        const due = await bill(db, b.billId)
        requireThat(due.status === 'posted' || due.opening, 'Posted bill required', 409)
        const exchanged = await foreignPayment(db, 'bill', due, b)
        if (exchanged) return exchanged
        const value = cents(b.amount, 'Payment')
        const body = { ...b, direction: 'paid', contactId: due.vendor_id, allocations: [{ targetId: due.id, amount: b.amount }] }
        await newPayment(db, body)
        requireThat(due.open_cents >= value, 'The payment is more than the bill has open', 409)
        return { count: 1, value, source: [due.revision, due.open_cents], body,
          description: 'Payment of bill ' + due.reference + ' on ' + b.date + ' from ' + b.bankAccountId + ' · ' + b.reference }
      },
    }),
    writeTool(dispatch, {
      name: 'payable.reverse', scope: 'payables:reverse', clause: 'PAN-11', title: 'Correct a signed bill or bill payment',
      description: 'Reverse a bill or a bill payment recorded through this door. A matched payment the bank returned on a later day keeps its match; to correct any other, undo its match first. Reverse the payments before their bill. A reversed bill keeps its reference, so add a suffix such as -2 to the corrected one. Keeps both entries. No funds move.',
      input: schema({ kind: { enum: ['bill', 'payment'] }, id, date: day, reason }), financial: true, command: journalCommands['journal.reverse'],
      resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        const row: Data | null = await one(db, `SELECT r.*, a.id AS signed, j.reversed_by_id FROM (SELECT 'bill' AS kind,id,journal_id,total_cents AS amount FROM pt_bills
            UNION ALL SELECT 'payment',id,journal_id,amount_cents FROM pt_payments WHERE direction='paid') r
          JOIN pt_journal_entries j ON j.id=r.journal_id AND j.status='posted'
          JOIN pt_audit a ON a.subject_kind=r.kind AND a.subject_id=r.id AND a.action=r.kind || '.record' AND a.actor_kind='agent'
            AND json_extract(a.detail,'$.business.operation') IS NOT NULL WHERE r.kind=? AND r.id=?`, b.kind, b.id)
        requireThat(row, 'Signed payable unavailable', 409)
        newReversal(row.reversed_by_id)
        return { count: 1, value: row.amount, source: row, body: { id: row.journal_id, date: date(b.date), memo: b.reason },
          description: 'Reverse ' + b.kind + ' ' + b.id + ' on ' + b.date + ' · ' + b.reason }
      },
    }),
  ]
}
