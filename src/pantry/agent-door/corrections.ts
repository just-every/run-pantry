// Putting a customer's invoice right: money back through Stripe, a void for a
// wrong invoice, and an end to its reminders. Each runs the owner's own command.
import { businessDay, deliveryCommands, sendingSettings } from '../delivery'
import { cents, Fault, requireThat, type Data } from '../core'
import { one } from '../db'
import type { Command } from '../context'
import { contact, contactCommands } from '../contacts'
import { invoice } from '../invoices'
import { delegatedVoid } from '../invoice-void'
import { sendRefund } from '../refunds/commands'
import { assertReturnable, creditPayment, refundPlan } from '../refunds/plan'
import { refundSource } from '../refunds/store'
import { newRefund } from '../repeats'
import { StripeRefusal } from '../stripe-api'
import { bookCurrency } from '../currency/foreign'
import { sum } from './owner-words'
import { amount, day, id, reason, schema, writeTool, type Dispatch, type NextStep } from './tools'

const refundSteps: NextStep[] = [
  [/^Refund exceeds/, 'Less than this can still go back. Refunds made here, at Stripe and by hand all count. Money applied to an invoice needs a credit from pantry.credit.issue first, then refund that credit.'],
  [/^No Stripe payment|^Connect Stripe/, 'This money did not come in through the company’s Stripe account, so Pantry cannot return it. Ask the owner to pay the customer back, then record it with pantry.refund.record.'],
  [/^No single payment/, 'The invoice was paid in parts. Send one refund for each payment, giving its paymentId with the creditId. The invoice links its payments.'],
  [/^The credited invoice has money open/, 'A refund made in Stripe or a returned payment reopened that invoice, and this credit settles it first. Ask the owner to apply the credit to the invoice. Send nothing more unless some of the credit is left after that.'],
  [/^Stripe holds a refund/, 'Someone refunded this payment in Stripe. Send nothing more. Read the invoice again once the books show that refund.'],
  [/disputing this payment/, 'The customer’s bank decides a disputed payment. Do not refund it. Tell the owner.'],
  [/^Choose a current customer payment/, 'Give creditId from pantry.credit.issue, or paymentId for a receipt with money not applied to any invoice.'],
]
const settled = 'Money or a credit is applied to this invoice, so it stays in the books. Credit it with pantry.credit.issue, then return the money with pantry.refund.send, or record a refund paid by hand with pantry.refund.record. If only the receipt was wrong, reverse it with pantry.receipt.reverse and void again.'
const voidSteps: NextStep[] = [
  [/^An issued credit already reduces/, 'Keep the invoice. A credit issued for it counts even when unapplied. If the credit was used elsewhere, ask the owner to reconcile it first. For an unpaid duplicate, use pantry.credit.apply to apply its available credits to this invoice, then pantry.credit.issue only for the balance left.'],
  [/^Undo payments|recorded item refund/, settled],
  [/is locked/, 'Date the void in an open month. The locked month keeps the original sale.'],
  [/checkout completed|payment is processing|Terminal payment is pending/, 'A payment for this invoice is being taken. Wait until the invoice shows it, then credit and refund it. Do not void.'],
  [/not confirmed this checkout expired|^Reconnect Stripe/, 'The customer may still have a page open that can take money. Try again later, or ask the owner to check the Stripe connection.'],
  [/^Only an issued non-opening/, 'Give the ID of an issued invoice. Credit an invoice brought in from earlier books with pantry.credit.issue.'],
  [/^Undo document dimension/, 'Ask the owner to undo the coding correction on this invoice first.'],
]

const sent: Record<string, [moneyMoved: string, next: string]> = {
  succeeded: ['yes', 'Stripe has returned the money and the books show it. Nothing is left to do by hand. Pantry sent the customer no message.'],
  pending: ['on-the-way', 'Stripe accepted the refund and has not finished it. Send nothing more. Pantry records the outcome when Stripe reports it: read pantry://refund/ID.'],
  unknown: ['unknown', 'Stripe’s answer was lost. The refund may have gone through. Do not send it again under any key. Pantry looks for it at Stripe and records what it finds: read pantry://refund/ID. If it stays pending for a day, ask the owner to choose Check refund outcome on the credit.'],
  failed: ['no', 'Stripe refused the refund and no money moved. Ask the owner to check the payment and balance in Stripe. After that a new call may send it.'],
}

const stopReminders: Command = { need: 'record', async run(c, b) {
  if (b.invoice) await deliveryCommands['invoice.reminders'].run(c, { id: b.invoice, paused: true, reason: b.reason })
  else await contactCommands['contact.save'].run(c, { kind: 'customer', id: b.customer.id, revision: b.customer.revision, reminderDays: [], changeReason: b.reason })
  return { id: b.invoice ?? b.customer.id, covers: b.covers,
    notCovered: (b.invoice ? 'Copies of this invoice a person sends. pantry.invoice.send refuses it.' : 'Each invoice still goes out once when someone, or pantry.invoice.send, sends it.')
      + ' Receipts and statements, notices about saved-card payments, and collection messages the owner has approved.',
    restore: b.invoice ? 'The owner opens the invoice and chooses Resume reminders.' : 'The owner edits the customer and sets the invoice reminders again.' }
} }

export function correctionTools(dispatch: Dispatch) {
  return [
    writeTool(dispatch, {
      name: 'refund.send', scope: 'refunds:send', clause: 'INVOICE-008', title: 'Return money to a customer through Stripe', money: true,
      description: 'Ask the company’s Stripe account to return money to the card or bank account that paid. This moves money. For a paid invoice issue the credit first with pantry.credit.issue and pass its creditId; for money not applied to any invoice pass its paymentId. Give both to choose among several payments of one invoice. Dated today. moneyMoved says yes, on-the-way, unknown or no: never repeat a refund because the answer was lost. Sends the customer no message.',
      input: schema({ creditId: id, paymentId: id, amount, reason }, ['amount', 'reason']),
      steps: refundSteps, command: sendRefund, evidence: ['invoice', 'payment'], resource: { kind: 'refund', scope: 'refunds:read' },
      receipt(row) {
        const [moneyMoved, next] = sent[row.status === 'pending' && !row.provider_id ? 'unknown' : row.status === 'canceled' ? 'failed' : row.status]
        return { id: row.id, status: row.status, amount: row.amount_cents, date: row.refund_date, moneyMoved, next }
      },
      async inspect(db, b) {
        requireThat(b.creditId || b.paymentId, 'Give a creditId or a paymentId')
        const kind = b.creditId ? 'credit' : 'payment', sourceId = b.creditId ?? b.paymentId, value = cents(b.amount, 'Refund')
        const { row, available } = await refundSource(db, kind, sourceId)
        requireThat(value <= available, 'Refund exceeds the available customer balance', 409)
        if (kind === 'credit') requireThat((await invoice(db, row.credit_for)).open_cents <= 0, 'The credited invoice has money open', 409)
        const today = businessDay((await sendingSettings(db)).time_zone)
        await newRefund(db, kind, sourceId, value, today, b.paymentId)
        const paymentId = b.paymentId ?? (await creditPayment(db, sourceId, value))?.id
        if (!paymentId) throw new Fault(409, await creditPayment(db, sourceId, 0) ? 'No single payment covers this refund' : 'No Stripe payment to return')
        const c = { db, env: dispatch.env }
        const plan = await refundPlan(c, { sourceKind: kind, sourceId, paymentId, amount: b.amount, date: today, reason: b.reason, method: 'stripe', bankAccountId: 'stripe' })
          .catch(error => { throw error instanceof StripeRefusal && error.http === 404 ? new Fault(409, 'No Stripe payment to return') : error })
        await assertReturnable(c, plan)
        const facts = (await one(db, 'SELECT c.name, (SELECT number FROM pt_invoices WHERE id=?) AS invoice FROM pt_contacts c WHERE c.id=?', plan.invoiceId, plan.customerId))!
        return { count: 1, value, source: [row.revision, row.journal_id, plan.paymentIntent], body: plan,
          description: `Refund ${facts.invoice ? `invoice ${facts.invoice}` : 'money not applied to an invoice'} through Stripe`, party: facts.name, sumLabel: 'Goes back to the customer',
          facts: ['Reason: ' + b.reason, kind === 'credit' && 'Against credit ' + row.number, 'To the card or bank account that paid', 'This moves money'] }
      },
    }),
    writeTool(dispatch, {
      name: 'invoice.void', scope: 'invoices:void', clause: 'PAN-04', title: 'Void a wrong invoice', financial: true,
      description: 'Cancel an issued invoice nobody has paid. Posts a dated reversal of its income and sales tax, ends its customer link, its reminders and any open card page, and keeps its number. Refused if money or a credit is applied or an issued credit still names the invoice, even if unapplied. Tells the customer nothing. Hours of the Time page that it billed wait for an invoice again. Issue the right invoice with pantry.invoice.issue.',
      input: schema({ invoiceId: id, date: day, reason }), steps: voidSteps, command: delegatedVoid,
      receipt: row => ({ id: row.id, number: row.number, status: row.status, date: row.void_date, alreadySent: !!row.sent_at,
        next: row.sent_at ? 'The customer was sent this invoice and its link no longer opens. Pantry has not told them it is void.' : 'Pantry has no record that the customer was sent this invoice.' }),
      resource: { kind: 'invoice', scope: 'invoices:read' },
      async inspect(db, b) {
        const sale = await invoice(db, b.invoiceId)
        requireThat(!sale.void_date, `Journal ${sale.void_reversal_id} already records this void.`, 409)
        return { count: 1, value: sale.total_cents, source: [sale.revision, sale.open_cents], body: { id: sale.id, date: b.date, reason: b.reason, revision: sale.revision },
          description: 'Void invoice ' + sale.number + ' on ' + b.date, party: sale.customer_name, sumLabel: 'Taken off what they owe',
          facts: ['Reason: ' + b.reason, sale.sent_at ? 'The customer was sent this invoice. Pantry does not tell them it is void' : 'Pantry has no record that the customer was sent this invoice'] }
      },
    }),
    writeTool(dispatch, {
      name: 'reminders.stop', scope: 'reminders:stop', clause: 'INVOICE-004', title: 'Stop payment reminders',
      description: 'Stop Pantry’s automatic payment reminders, by email and text, for one invoice or for every present and future invoice of one customer. The answer says what it covers and what can still go out. The money stays owed. Only a person can start reminders again.',
      input: schema({ invoiceId: id, customerId: id, reason }, ['reason']),
      steps: [[/^Give invoiceId/, 'Give invoiceId for one invoice or customerId for all of a customer’s invoices. pantry.contact.record returns the ID of a customer by name.']],
      command: stopReminders, receipt: row => row,
      async inspect(db, b) {
        requireThat(!b.invoiceId !== !b.customerId, 'Give invoiceId or customerId, not both')
        if (b.invoiceId) {
          const sale = await invoice(db, b.invoiceId)
          requireThat(sale.kind === 'invoice' && sale.status === 'issued', 'Only an issued non-opening invoice has reminders', 409)
          const covers = 'Automatic email and text reminders for invoice ' + sale.number + '.'
          return { count: 1, source: sale.revision, body: { invoice: sale.id, covers, reason: b.reason },
            description: 'Stop payment reminders for invoice ' + sale.number, party: sale.customer_name,
            facts: ['Reason: ' + b.reason, 'Still open: ' + sum(sale.open_cents, await bookCurrency(db)), 'Only a person can start them again'] }
        }
        const customer: Data = await contact(db, b.customerId, 'customer')
        return { count: 1, source: customer.revision, body: { customer, covers: 'Automatic email and text reminders for every open and future invoice of this customer.', reason: b.reason },
          description: 'Stop payment reminders for every invoice of this customer', party: customer.name, facts: ['Reason: ' + b.reason, 'Only a person can start them again'] }
      },
    }),
  ]
}
