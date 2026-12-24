import { authority, who } from '../access'
import { cents, date, requireThat, text, uid, type Data } from '../core'
import { assertOpen, audit, one, run } from '../db'
import { beforeBooksStart } from '../close-earlier'
import { invoice } from '../invoices'
import { balanced, entry, entryStatements, journalCommands, parseLines } from '../journal'
import { bookCurrency, currencyDocument, moneyOf, settle, settledNote, settledStatements, settlementFence, type Settled } from '../currency/foreign'
import { TAX_SIDES } from '../journal-tax'
import { countedAlready } from '../tax-owed'
import { newJournal, newPayment, newRefund, newReversal } from '../repeats'
import { payoutEntry } from '../processor-payouts/accounts'
import { recordedRefund } from '../refunds/recorded'
import { refundSource } from '../refunds/store'
import { bookedLike, bookedTwice } from '../stripe-clearing/lookalikes'
import { followBooked } from '../stripe-clearing/recorded'
import { pairedLike } from '../transfers'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { foreignMoney, foreignWords } from './currency'
import { bankName, contactName, entryLines, plain, postingLines, settledBy } from './owner-words'
import { foreignPayment, recordSettlement, settledReceipt, settlementWords } from './settlement'
import { attachDocument, attached, evidence, file, source, sourced, sourceStatements } from './source-document'
import { amount, day, id, reason, schema, writeTool, type Dispatch } from './tools'

/** A receipt or refund is right to record even when Pantry booked its card payment already. Say so in the answer, so one of them gives way. */
async function repeatsCardSale(db: D1Database, journalId: string) {
  const twice = (await bookedTwice(db)).filter(i => i.lookalikes.some((e: Data) => e.id === journalId))
  return twice.length ? { looksBookedFromStripe: { items: twice.map(i => ({ id: i.id, date: i.date, amount: i.amount })), journalId,
    next: 'Recorded. Pantry already booked a Stripe item that looks like this money. If they are one, say so with pantry.card_sales.decide: itemId, and sameAs with this journalId. If not, use separateFrom. Without that tool, ask the owner to answer under Online payments.' } } : {}
}

/** Refuses once to type in what Pantry booked itself, from Stripe or from both bank lines of a transfer. `separateFrom` says it is other money. */
async function newToPantry(db: D1Database, b: Data) {
  const booked = await bookedLike(db, b.date, b.lines), moved = await pairedLike(db, b.date, b.lines)
  const told = [...booked.map(i => i.entry_id), ...moved.map(e => e.id)].includes(b.separateFrom)
  const other = (entryId: string) => `If it is other money, call again with the same arguments, a new idempotency_key and separateFrom set to ${entryId}.`
  if (booked.length && !b.separateFrom) throw new ToolRefusal('already_recorded', 'The books already hold this record.', {
    next: `Pantry booked this from Stripe: ${booked.map(i => `${i.type} ${i.id} of ${i.date} is pantry://journal/${i.entry_id}`).join(', ')}. If it is the same money, do not post it. ${other(booked[0].entry_id)}` })
  if (moved.length && !b.separateFrom) throw new ToolRefusal('already_recorded', 'The books already hold this record.', {
    next: `Pantry found both sides of this transfer on the statements, booked it and matched them: ${moved.map(e => `pantry://journal/${e.id} of ${e.date}`).join(', ')}. If it is the same money, do not post it. Nothing is left to match. ${other(moved[0].id)}` })
  await newJournal(db, b.date, b.memo, b.lines, told ? undefined : b.separateFrom)
}

export function recordingTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'receipt.record', scope: 'receipts:record', clause: 'PAN-06', title: 'Record an outside receipt',
      description: 'Apply money already received to one issued invoice. Supply the bank account, date, decimal amount and evidence reference. No collection or send. looksBookedFromStripe in the answer names a card payment Pantry already booked for the same amount: say with pantry.card_sales.decide whether it is this one.' + foreignWords,
      input: schema({ invoiceId: id, bankAccountId: id, date: day, reference: { ...reason, maxLength: 80 },
        ...foreignMoney('What arrived in the bank for this invoice', 'What the bank kept before the money arrived, so it is not in amount, and the expense account for it') },
      ['invoiceId', 'bankAccountId', 'date', 'reference']),
      financial: true, resource: { kind: 'payment', scope: 'payments:read' },
      receipt: ({ looksBookedFromStripe, ...row }) => ({ ...settledReceipt(row), ...(looksBookedFromStripe ? { looksBookedFromStripe } : {}) }),
      command: { need: recordSettlement.need, async run(c, b) {
        const row = await recordSettlement.run(c, b)
        // A receipt that carries a card payment's ID is that payment, also when Pantry booked it first.
        await followBooked(c.db)
        return { id: row.id, exchange: row.exchange, ...await repeatsCardSale(c.db, (await one(c.db, 'SELECT journal_id FROM pt_payments WHERE id=?', row.id))!.journal_id) }
      } },
      async inspect(db, b) {
        const sale = await invoice(db, b.invoiceId)
        requireThat(sale.kind === 'invoice' && sale.status === 'issued', 'Invoice unavailable', 409)
        const exchanged = await foreignPayment(db, 'invoice', sale, b)
        if (exchanged) return exchanged
        const value = cents(b.amount, 'Receipt')
        const body = { ...b, direction: 'received', contactId: sale.customer_id, allocations: [{ targetId: sale.id, amount: b.amount }] }
        await newPayment(db, body)
        requireThat(sale.kind === 'invoice' && sale.status === 'issued' && sale.open_cents >= value, 'Invoice unavailable', 409)
        return { count: 1, value, source: [sale.revision, sale.open_cents], body, ...await settlementWords(db, 'invoice', sale, b) }
      },
    }),
    writeTool(dispatch, {
      name: 'receipt.reverse', scope: 'receipts:reverse', clause: 'PAN-06', title: 'Correct an outside receipt',
      description: 'Reverse a receipt recorded through this door or an integration credential by payment ID, such as a returned payment, or a deposit set against an invoice here. Reopens the invoice and retains both entries. A matched receipt the bank took back on a later day keeps its match: date this on that day, then match the reversal to the returned line. To correct one that never happened, undo its match first. No funds move.',
      input: schema({ paymentId: id, date: day, reason }), evidence: ['invoice', 'payment'], financial: true, command: journalCommands['journal.reverse'],
      resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        const payment = await one(db, `SELECT p.journal_id,p.payment_date,p.amount_cents,p.reversal_id,p.contact_id,p.reference FROM pt_payments p
          JOIN pt_audit a ON a.subject_kind='payment' AND a.subject_id=p.id AND a.action='payment.record'
            OR a.subject_kind='customer-deposit' AND a.subject_id=p.customer_deposit_id AND a.action='customer-deposit.apply' AND json_extract(a.detail,'$.paymentId')=p.id
          WHERE p.id=? AND p.direction='received'
            AND (a.actor_kind='integration' OR a.actor_kind='agent' AND json_extract(a.detail,'$.business.operation') IS NOT NULL)`, b.paymentId)
        requireThat(payment, 'Outside receipt unavailable', 409)
        newReversal(payment.reversal_id)
        return { count: 1, value: payment.amount_cents, source: payment,
          body: { id: payment.journal_id, date: b.date, memo: b.reason },
          description: 'Reverse the receipt of ' + payment.payment_date + ' on ' + b.date, party: await contactName(db, payment.contact_id), sumLabel: 'Owed again',
          facts: ['Reason: ' + b.reason, 'It paid: ' + (await settledBy(db, b.paymentId) || 'no invoice'), 'Reference: ' + payment.reference, 'This moves no money'] }
      },
    }),
    writeTool(dispatch, {
      name: 'refund.record', scope: 'refunds:record', clause: 'PAN-06', title: 'Record an outside credit refund',
      steps: [
        [/^The refund is dated before its credit/, 'Nothing was recorded. A refund counts on or after the day of its credit, also across months. Check the day on the bank’s line and the credit’s issue date. If the money really went back first, ask the accountant which day the books should take, and do not change either date to make it fit.'],
        [/^The refund is more than the credit has left/, 'Nothing was recorded. An earlier refund or an invoice may have taken this credit, or the customer paid less than it credits. Read the credit and its refunds with pantry.investigation.inspect before you record more.'],
      ],
      description: 'Record a refund someone already paid outside Pantry against an issued credit. Date it on or after the credit. Moves no money. To return a card payment use pantry.refund.send instead, never both.' + foreignWords,
      input: schema({ creditId: id, bankAccountId: id, date: day, reason,
        ...foreignMoney('What left the bank for this refund', 'The part of amount the bank kept as its own fee, and the expense account for it') }, ['creditId', 'bankAccountId', 'date', 'reason']),
      financial: true, resource: { kind: 'refund', scope: 'refunds:read' },
      receipt: ({ looksBookedFromStripe, ...row }) => ({ ...settledReceipt(row), ...(looksBookedFromStripe ? { looksBookedFromStripe } : {}) }),
      async inspect(db, b) {
        const { row, available } = await refundSource(db, 'credit', b.creditId), doc = await currencyDocument(db, 'invoice', row.id), when = date(b.date)
        requireThat(doc || (b.amount !== undefined && !b.foreignAmount && !b.rate && !b.fee && !b.exchangeAccountId), 'This item is in the book currency. Give amount only', 409)
        const exchange = doc && await settle(db, 'out', when, [{ doc, native: row }], moneyOf(b)), value = exchange ? exchange.home : cents(b.amount, 'Refund')
        requireThat(when >= row.issue_date, 'The refund is dated before its credit', 409)
        requireThat(value <= available, 'The refund is more than the credit has left', 409)
        requireThat(await one(db, `SELECT 1 FROM pt_bank_accounts b JOIN pt_accounts a ON a.id=b.account_id
          WHERE b.id=? AND a.active=1 AND a.type='asset'`, b.bankAccountId), 'Choose an active bank')
        await newRefund(db, 'credit', row.id, value, when)
        await assertOpen(db, when)
        return { count: 1, value: exchange ? exchange.bank : value, limit: { value: exchange ? exchange.size : value }, source: [row.revision, available, exchange?.foreign, exchange?.bank],
          description: 'Record a refund already paid against credit ' + row.number + ' on ' + when, party: await contactName(db, row.customer_id), sumLabel: 'Paid back',
          facts: ['Reason: ' + b.reason, exchange && 'Settles ' + settledNote(exchange), 'From ' + await bankName(db, b.bankAccountId), 'This moves no money'],
          body: { exchange, credit: row, amount_cents: value, refund_date: when, customer_id: row.customer_id,
            bank_account_id: b.bankAccountId, reason: text(b.reason, 'Reason') } }
      },
      command: { need: 'post', async run({ actor, db }, b) {
        const s = b.exchange as Settled | null, by = who(actor)
        const refund = await recordedRefund(db, actor, { source: { kind: 'credit', id: b.credit.id }, customerId: b.customer_id, invoiceId: b.credit.credit_for,
          amount: b.amount_cents, date: b.refund_date, bankAccountId: b.bank_account_id, reason: b.reason, exchange: s ? { bank: s.bank, lines: s.lines } : undefined })
        await run(db, [authority(actor, 'post'), ...(s ? [...await settlementFence(db, [b.credit.id]), ...s.rate.statements(by)] : []),
          ...refund.statements, ...(s ? settledStatements(by, s, { kind: 'customer-refund', id: refund.id }, b.refund_date) : [])])
        // Where the card payment is known to be this invoice's receipt, its refund is this one.
        await followBooked(db)
        return { id: refund.id, exchange: s, ...await repeatsCardSale(db, refund.journalId) }
      } },
    }),
    writeTool(dispatch, {
      name: 'journal.record', scope: 'journals:post', clause: 'PAN-10', title: 'Post a supported journal',
      description: 'Post new balanced debit and credit lines with a source memo. Use decimal amounts. Include the receipt or invoice as source for a cost paid by bank or card. Receivables and payables take bills, receipts and payments instead. Record a supplier’s bill or receipt with VAT or GST the company reclaims with pantry.bill.record and its taxCode. For VAT, GST or sales tax with no such record, as in a staff claim or a cash tin that is not under banks in pantry.books.inspect, put the tax on its own line on the tax account and give that line taxCode, taxSide and taxNet: the tax reports then count it on this date. Without them the line posts but the reports leave it out. Never add tax that a bill, invoice or sales receipt already carries. taxCountedAlready in the answer names a record with the same tax. Never type in a Stripe card sale, fee, refund or payout: see pantry.card_sales.inspect. An entry with the same date, memo and lines as one in the books is refused once, in case it is a repeat. So is one that looks like a sale, refund or payout Pantry booked from Stripe, or a transfer between two of the company’s accounts that Pantry booked from their statements.',
      input: schema({ date: day, memo: reason, lines: { type: 'array', minItems: 2,
        items: schema({ accountId: id, debit: amount, credit: amount,
          taxCode: { ...id, description: 'On the line for the tax: the ID of its tax code from pantry.books.inspect. The line is on the account of that code' },
          taxSide: { enum: [...TAX_SIDES], description: 'sales for tax charged to customers, purchases for tax the company reclaims. A refund stays on its side' },
          taxNet: { ...amount, description: 'The amount before tax that this tax belongs to, without any part that carries no tax' } }, ['accountId']) }, source,
        separateFrom: { ...id, description: 'Only for separate money of the same amount: the ID of the journal the refusal named. The memo can stay the same.' } }, ['date', 'memo', 'lines']),
      financial: true, receipt: row => row, resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        await assertOpen(db, date(b.date))
        if (await one(db, "SELECT 1 FROM pt_accounts WHERE subtype IN ('receivable','payable') AND id IN (SELECT value FROM json_each(?))", JSON.stringify(b.lines.map((l: Data) => l.accountId))))
          throw new ToolRefusal('control_account', 'Receivables and payables take no direct journal lines.',
            { next: 'Use pantry.bill.record for a supplier bill, pantry.bill.payment.record for its payment, pantry.invoice.issue for a sale and pantry.receipt.record for a customer receipt.' })
        const lines = await parseLines(db, b.lines), early = await beforeBooksStart(db, b.date)
        return { count: lines.length, value: balanced(lines).debit, body: { date: b.date, memo: text(b.memo, 'Memo'), lines, source: b.source, separateFrom: b.separateFrom },
          description: 'Post an entry on ' + b.date, sumLabel: 'Total of each side',
          facts: [early, 'Memo: ' + b.memo, ...await postingLines(db, b.lines, await bookCurrency(db)), b.separateFrom && 'Other money than an equal entry the books hold', ...await entryLines(db, b.separateFrom ? [b.separateFrom] : []), b.source && sourced(b)] }
      },
      // The rehearsal runs before policy, so look for a copy only when posting.
      repeats: newToPantry,
      command: { need: 'post', async run(c, b) {
        const { db, actor } = c, id = uid()
        await run(db, [authority(actor, 'post'), ...entryStatements({ id, date: b.date, memo: b.memo,
          sourceKind: 'manual', preparedBy: actor.email, preparedKind: 'agent', lines: b.lines }, actor.email),
          audit(who(actor), 'journal.post', 'journal', id, { memo: b.memo, ...(b.separateFrom ? { separateFrom: b.separateFrom } : {}) }),
          ...await sourceStatements(c, b.source, 'journal', id, { vendor: null, invoiceNumber: null, date: b.date, total: balanced(b.lines).debit })])
        const counted = await countedAlready(db, id), early = await beforeBooksStart(db, b.date)
        return { id, ...(b.source ? { evidence: await evidence(db, 'journal', id, true) } : {}),
          ...(early ? { beforeBooksStart: early + ' If the owner and accountant did not want that, reverse it with pantry.journal.reverse on the same date and record it on a day from the books start on.' } : {}), ...(counted.length ? { taxCountedAlready: { records: counted,
          next: 'Recorded. The books already count tax with the same code and amounts here. If it is the same tax, reverse this journal with pantry.journal.reverse. If it is another sale or purchase, nothing is left to do.' } } : {}) }
      } },
    }),
    writeTool(dispatch, {
      name: 'journal.document', scope: 'journals:document', clause: 'PAN-10', title: 'Attach a receipt to a booked cost',
      description: 'Keep the receipt or other source file with an entry the books already hold, such as a card or bank cost booked from its statement line. Take journalId from the answer that booked the cost or from pantry.close.inspect. The entry itself does not change, and its month must be open. For a supplier bill use pantry.bill.document. evidence is duplicate when the file looks like one already kept and a person must decide.',
      input: schema({ journalId: id, ...file }), evidence: ['journal'],
      command: attachDocument, receipt: attached,
      async inspect(db, b) {
        const booked = await entry(db, b.journalId)
        requireThat(booked.status === 'posted' && !booked.reversed_by_id && !booked.reverses_id, 'Posted entry without a reversal required', 409)
        if (booked.source_kind === 'bill') throw new ToolRefusal('bill_document', 'This entry comes from a supplier bill.', { next: 'Attach the file to the bill with pantry.bill.document. The entry and its payments then have it too.' })
        await assertOpen(db, booked.entry_date)
        return { count: 1, source: booked.revision, description: 'Attach a file to entry ' + booked.number + ' of ' + booked.entry_date, facts: ['File: ' + b.fileName, 'The entry: ' + booked.memo],
          body: { name: b.fileName, mediaType: b.mediaType, base64: b.base64, linkedKind: 'journal', linkedId: booked.id, day: booked.entry_date } }
      },
    }),
    writeTool(dispatch, {
      name: 'journal.reverse', scope: 'journals:reverse', clause: 'PAN-11', title: 'Reverse a manual posting',
      description: 'Correct a posted manual journal, or the entry pantry.payout.record made for a payout, an open dispute or a line settled to an account, by linking a dated reversal. Never edits the original. A payout line then waits again.',
      input: schema({ id, date: day, memo: reason }), evidence: ['journal'], financial: true, command: journalCommands['journal.reverse'],
      resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        const original = await entry(db, b.id)
        requireThat(original.status === 'posted' && (original.source_kind === 'manual' || original.source_kind === 'bank' && await payoutEntry(db, b.id)),'Manual posting required', 409)
        newReversal(original.reversed_by_id)
        return { count: original.lines.length, value: original.lines.reduce((n: number, l: { debit_cents: number }) => n + l.debit_cents, 0),
          source: original.revision, description: 'Reverse entry ' + original.number + ' of ' + original.entry_date + ' on ' + b.date, sumLabel: 'Total of each side',
          facts: ['Reason: ' + b.memo, 'The entry: ' + original.memo, ...original.lines.map((l: Data) => `${l.debit_cents ? 'Debit' : 'Credit'} ${l.account_code} ${l.account_name} ${plain(l.debit_cents || l.credit_cents)}, taken back`)] }
      },
    }),
  ]
}
