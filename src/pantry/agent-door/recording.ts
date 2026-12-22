import { authority, who } from '../access'
import { cents, date, requireThat, text, uid, now, type Data } from '../core'
import { assertOpen, audit, changed, one, q, run } from '../db'
import { invoice } from '../invoices'
import { balanced, entry, entryStatements, journalCommands, parseLines } from '../journal'
import { payableCommands } from '../payables'
import { newJournal, newPayment, newRefund, newReversal } from '../repeats'
import { refundJournal } from '../refunds/posting'
import { refundSource } from '../refunds/store'
import { stripeSettings } from '../stripe'
import { bookedLike, bookedTwice } from '../stripe-clearing/lookalikes'
import { followBooked } from '../stripe-clearing/stand-for'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { evidence, source, sourced, sourceStatements } from './source-document'
import { amount, day, id, reason, schema, writeTool, type Dispatch } from './tools'

/** A receipt or refund is right to record even when Pantry booked its card payment already. Say so in the answer, so one of them gives way. */
async function repeatsCardSale(db: D1Database, journalId: string) {
  const twice = (await bookedTwice(db)).filter(i => i.lookalikes.some((e: Data) => e.id === journalId))
  return twice.length ? { looksBookedFromStripe: { items: twice.map(i => ({ id: i.id, date: i.date, amount: i.amount })), journalId,
    next: 'Recorded. Pantry already booked a Stripe item that looks like this money. If they are one, say so with pantry.card_sales.decide: itemId, and sameAs with this journalId. If not, use separateFrom. Without that tool, ask the owner to answer under Online payments.' } } : {}
}
const answered = ({ id, looksBookedFromStripe }: Data) => ({ id, ...(looksBookedFromStripe ? { looksBookedFromStripe } : {}) })

/** Refuses once to type in what Pantry booked from Stripe. `separateFrom` says it is other money. */
async function newFromStripe(db: D1Database, b: Data) {
  const booked = await bookedLike(db, b.date, b.lines), told = booked.some(i => i.entry_id === b.separateFrom)
  if (booked.length && !b.separateFrom) throw new ToolRefusal('already_recorded', 'The books already hold this record.', {
    next: `Pantry booked this from Stripe: ${booked.map(i => `${i.type} ${i.id} of ${i.date} is pantry://journal/${i.entry_id}`).join(', ')}. If it is the same money, do not post it. If it is other money, call again with the same arguments, a new idempotency_key and separateFrom set to ${booked[0].entry_id}.` })
  await newJournal(db, b.date, b.memo, b.lines, told ? undefined : b.separateFrom)
}

export function recordingTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'receipt.record', scope: 'receipts:record', clause: 'PAN-06', title: 'Record an outside receipt',
      description: 'Apply money already received to one issued invoice. Supply the bank account, date, decimal amount and evidence reference. No collection or send. looksBookedFromStripe in the answer names a card payment Pantry already booked for the same amount: say with pantry.card_sales.decide whether it is this one.',
      input: schema({ invoiceId: id, bankAccountId: id, date: day, amount, reference: { ...reason, maxLength: 80 } }),
      financial: true, resource: { kind: 'payment', scope: 'payments:read' }, receipt: answered,
      command: { need: payableCommands['payment.record'].need, async run(c, b) {
        const { id } = await payableCommands['payment.record'].run(c, b)
        return { id, ...await repeatsCardSale(c.db, (await one(c.db, 'SELECT journal_id FROM pt_payments WHERE id=?', id))!.journal_id) }
      } },
      async inspect(db, b) {
        const sale = await invoice(db, b.invoiceId)
        const value = cents(b.amount, 'Receipt')
        const body = { ...b, direction: 'received', contactId: sale.customer_id, allocations: [{ targetId: sale.id, amount: b.amount }] }
        await newPayment(db, body)
        requireThat(sale.kind === 'invoice' && sale.status === 'issued' && sale.open_cents >= value, 'Invoice unavailable', 409)
        return { count: 1, value, source: [sale.revision, sale.open_cents], body,
          description: 'Receipt for ' + sale.number + ' on ' + b.date + ' into ' + b.bankAccountId + ' · ' + b.reference }
      },
    }),
    writeTool(dispatch, {
      name: 'receipt.reverse', scope: 'receipts:reverse', clause: 'PAN-06', title: 'Correct an outside receipt',
      description: 'Reverse an unmatched receipt recorded through this door or an integration credential by payment ID, such as a returned payment. Reopens the invoice and retains both entries. No funds move.',
      input: schema({ paymentId: id, date: day, reason }), financial: true, command: journalCommands['journal.reverse'],
      resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        const payment = await one(db, `SELECT p.journal_id,p.payment_date,p.amount_cents,p.reversal_id FROM pt_payments p
          JOIN pt_audit a ON a.subject_kind='payment' AND a.subject_id=p.id AND a.action='payment.record'
          WHERE p.id=? AND p.direction='received'
            AND (a.actor_kind='integration' OR a.actor_kind='agent' AND json_extract(a.detail,'$.business.operation') IS NOT NULL)`, b.paymentId)
        requireThat(payment, 'Outside receipt unavailable', 409)
        newReversal(payment.reversal_id)
        return { count: 1, value: payment.amount_cents, source: payment,
          body: { id: payment.journal_id, date: b.date, memo: b.reason },
          description: 'Reverse receipt ' + b.paymentId + ' on ' + b.date + ' · ' + b.reason }
      },
    }),
    writeTool(dispatch, {
      name: 'refund.record', scope: 'refunds:record', clause: 'PAN-06', title: 'Record an outside credit refund',
      description: 'Record a refund someone already paid outside Pantry against an issued credit. Moves no money. To return a card payment use pantry.refund.send instead, never both.',
      input: schema({ creditId: id, bankAccountId: id, amount, date: day, reason }),
      financial: true, resource: { kind: 'refund', scope: 'refunds:read' }, receipt: answered,
      async inspect(db, b) {
        const { row, available } = await refundSource(db, 'credit', b.creditId)
        const value = cents(b.amount, 'Refund'), when = date(b.date)
        requireThat(value <= available && when >= row.issue_date, 'Credit unavailable', 409)
        requireThat(await one(db, `SELECT 1 FROM pt_bank_accounts b JOIN pt_accounts a ON a.id=b.account_id
          WHERE b.id=? AND a.active=1 AND a.type='asset'`, b.bankAccountId), 'Choose an active bank')
        await newRefund(db, 'credit', row.id, value, when)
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
        // Where the card payment is known to be this invoice's receipt, its refund is this one.
        const s = await stripeSettings(db)
        if (s) await followBooked(db, s)
        return { id, ...await repeatsCardSale(db, journalId) }
      } },
    }),
    writeTool(dispatch, {
      name: 'journal.record', scope: 'journals:post', clause: 'PAN-10', title: 'Post a supported journal',
      description: 'Post new balanced debit and credit lines with a source memo. Use decimal amounts. Include the receipt or invoice as source for a cost paid by bank or card. Receivables and payables take bills, receipts and payments instead. Never type in a Stripe card sale, fee, refund or payout: see pantry.card_sales.inspect. An entry with the same date, memo and lines as one in the books is refused once, in case it is a repeat. So is one that looks like a sale, refund or payout Pantry booked from Stripe.',
      input: schema({ date: day, memo: reason, lines: { type: 'array', minItems: 2,
        items: schema({ accountId: id, debit: amount, credit: amount }, ['accountId']) }, source,
        separateFrom: { ...id, description: 'Only for separate money of the same amount: the ID of the journal the refusal named. The memo can stay the same.' } }, ['date', 'memo', 'lines']),
      financial: true, receipt: row => row, resource: { kind: 'journal', scope: 'journals:read' },
      async inspect(db, b) {
        await assertOpen(db, date(b.date))
        if (await one(db, "SELECT 1 FROM pt_accounts WHERE subtype IN ('receivable','payable') AND id IN (SELECT value FROM json_each(?))", JSON.stringify(b.lines.map((l: Data) => l.accountId))))
          throw new ToolRefusal('control_account', 'Receivables and payables take no direct journal lines.',
            { next: 'Use pantry.bill.record for a supplier bill, pantry.bill.payment.record for its payment, pantry.invoice.issue for a sale and pantry.receipt.record for a customer receipt.' })
        const lines = await parseLines(db, b.lines)
        return { count: lines.length, value: balanced(lines).debit, body: { date: b.date, memo: text(b.memo, 'Memo'), lines, source: b.source, separateFrom: b.separateFrom },
          description: b.date + ' · ' + b.memo + ' · ' + JSON.stringify(b.lines) + (b.separateFrom ? ' · a separate purchase, equal to journal ' + b.separateFrom : '') + (b.source ? sourced(b) : '') }
      },
      // The rehearsal runs before policy, so look for a copy only when posting.
      repeats: newFromStripe,
      command: { need: 'post', async run(c, b) {
        const { db, actor } = c, id = uid()
        await run(db, [authority(actor, 'post'), ...entryStatements({ id, date: b.date, memo: b.memo,
          sourceKind: 'manual', preparedBy: actor.email, preparedKind: 'agent', lines: b.lines }, actor.email),
          audit(who(actor), 'journal.post', 'journal', id, { memo: b.memo, ...(b.separateFrom ? { separateFrom: b.separateFrom } : {}) }),
          ...await sourceStatements(c, b.source, 'journal', id, { vendor: null, invoiceNumber: null, date: b.date, total: balanced(b.lines).debit })])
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
        newReversal(original.reversed_by_id)
        return { count: original.lines.length, value: original.lines.reduce((n: number, l: { debit_cents: number }) => n + l.debit_cents, 0),
          source: original.revision, description: 'Reverse entry ' + original.number + ' on ' + b.date + ' · ' + b.memo }
      },
    }),
  ]
}
