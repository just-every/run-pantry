// Money a customer paid before any invoice. It is held as a liability, then an
// issued invoice takes it. Both record what already happened. No money moves.
import { authority } from '../access'
import type { Command } from '../context'
import { cents, date, requireThat, type Data } from '../core'
import { bookCurrency, CurrencyRefusal, currencyDocument, decimal, settlementFence } from '../currency/foreign'
import { depositApplicationStatements } from '../customer-deposits/applications'
import { depositExchange, heldDeposits } from '../customer-deposits/held'
import { depositMoney, recordDeposit } from '../customer-deposits/record'
import { one, run } from '../db'
import { invoice } from '../invoices'
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { countedAs, currencyCode, firstOfCurrency } from './currency'
import { accountNames, bankName, contactName, sum } from './owner-words'
import { amount, day, id, reason, schema, writeTool, type Dispatch } from './tools'

const record: Command = { need: 'post', async run(c, b) {
  const row = await recordDeposit(c, { ...b, method: 'unrecorded' })
  return { id: row.journalId, depositId: row.id, held: row.held, ...(row.paidIn ? { currency: row.paidIn.currency, foreignHeld: row.paidIn.foreign } : {}) }
} }

/** What the deposit and the invoice each give up. */
async function application(db: D1Database, b: Data) {
  const when = date(b.date), [held] = await heldDeposits(db, when, b.depositId), inv = await invoice(db, b.invoiceId), doc = await currencyDocument(db, 'invoice', inv.id)
  if (!held) throw new ToolRefusal('nothing_held', 'Nothing is left of this deposit on that date.', { next: 'Read what is held under depositsHeld in pantry.receivables.aging.' })
  if ((held.currency ?? null) !== (doc?.currency ?? null)) throw new CurrencyRefusal('currencies_differ', 'The deposit and the invoice are not in the same currency.', 'Ask the owner how the customer wants the deposit used. Do not convert it yourself.')
  if (!doc) {
    requireThat(b.amount !== undefined && b.foreignAmount === undefined, 'Give amount for a deposit in the book currency')
    return { amount: b.amount as string, exchange: undefined }
  }
  if (b.foreignAmount === undefined || b.amount !== undefined) throw new CurrencyRefusal('foreign_amount_needed', 'This deposit and invoice are in another currency.', 'Give foreignAmount, how much of that currency to apply, without amount.')
  const exchange = await depositExchange(db, held, inv, doc, cents(b.foreignAmount, 'Foreign amount'), when, b.exchangeAccountId)
  return { amount: decimal(exchange.deposit), exchange }
}

const apply: Command = { need: 'post', async run(c, b) {
  const { amount, exchange } = await application(c.db, b)
  const plan = await depositApplicationStatements(c.db, c.actor, { ...b, amount, requestId: `agent:${b.depositId}:${b.invoiceId}:${b.date}:${b.foreignAmount ?? amount}` }, undefined, exchange)
  requireThat(plan.statements.length, 'The invoice already records this deposit: same date and amount', 409)
  await run(c.db, [authority(c.actor, 'post'), ...await settlementFence(c.db, [b.invoiceId]), ...plan.statements])
  const left = (await heldDeposits(c.db, '9999-12-31', b.depositId))[0], after = await invoice(c.db, b.invoiceId)
  return { id: plan.paymentId, depositId: b.depositId, invoiceId: b.invoiceId, applied: cents(amount, 'Amount'), exchangeGain: exchange ? exchange.deposit - exchange.invoice : 0, invoiceOpen: after.open_cents,
    stillHeld: left?.remaining ?? 0, ...(left?.currency ? { foreignStillHeld: left.foreignRemaining } : {}) }
} }

export const depositTools = (dispatch: Dispatch) => [
  writeTool(dispatch, {
    name: 'deposit.record', scope: 'deposits:record', clause: 'INVOICE-006', title: 'Record money a customer paid ahead',
    description: 'Record money already received from a customer before any invoice for it. It is held in the liability account you name, never as a sale. For an invoice that exists use pantry.receipt.record. For a deposit paid in another currency give currency and foreignAmount beside the bank’s own amount and fee: Pantry works out the rate the bank used. Posts no VAT or GST: where tax falls due when the money arrives, such as on a sale at home, ask the owner or accountant first. Undo it with pantry.journal.reverse. Moves no money.',
    input: schema({ customerId: id, bankAccountId: id, liabilityAccountId: { ...id, description: 'Account of type liability, subtype other, for customer deposits' }, date: day, reference: { ...reason, maxLength: 80 }, memo: reason,
      amount: { ...amount, description: 'What arrived in the bank, in the book currency exactly as the bank shows it' },
      fee: { ...schema({ amount, accountId: id }), description: 'What the bank kept before the money arrived, so it is not in amount, and the expense account for it' },
      currency: { ...currencyCode, description: 'The currency the customer paid in, when it is not the book currency' + firstOfCurrency }, foreignAmount: { ...amount, description: 'What the customer paid, in that currency' } },
    ['customerId', 'bankAccountId', 'liabilityAccountId', 'date', 'reference', 'amount']),
    financial: true, command: record, resource: { kind: 'journal', scope: 'journals:read' }, receipt: row => row,
    async repeats(db, b: Data) {
      requireThat(!await one(db, 'SELECT 1 FROM pt_customer_deposits WHERE customer_id=? AND lower(reference)=lower(?)', b.customerId, String(b.reference).trim()), 'The books already records a deposit from this customer with this reference', 409)
    },
    async inspect(db, b, ctx) {
      const { home, fee, book, paidIn } = await depositMoney(db, b), counted = paidIn && await countedAs(ctx, paidIn)
      return { count: 1, value: home, limit: counted?.limit, source: [home, b.foreignAmount ?? null], description: 'Record money a customer paid ahead on ' + b.date, party: await contactName(db, b.customerId), sumLabel: 'Held for them',
        facts: [b.memo && 'For: ' + b.memo, 'Reference: ' + b.reference, paidIn && 'They paid: ' + sum(paidIn.foreign, paidIn.currency), counted?.unconfirmed, 'Into ' + await bankName(db, b.bankAccountId), fee && 'The bank kept: ' + sum(fee, book),
          'Held in ' + (await accountNames(db, [b.liabilityAccountId]))(b.liabilityAccountId), 'This moves no money'] }
    },
  }),
  writeTool(dispatch, {
    name: 'deposit.apply', scope: 'deposits:apply', clause: 'INVOICE-006', title: 'Set a customer’s deposit against their invoice',
    description: 'Set money a customer paid ahead against one of their issued invoices. depositsHeld in pantry.receivables.aging lists what is held. In the book currency give amount. When both are in the same other currency give foreignAmount instead: each gives up its own book amount, and the difference is an exchange gain or loss. Undo it with pantry.receipt.reverse. Moves no money.',
    input: schema({ depositId: id, invoiceId: id, date: day, amount, foreignAmount: amount, exchangeAccountId: { ...id, description: 'Income or expense account for exchange gains and losses. Needed once, then remembered' } }, ['depositId', 'invoiceId', 'date']),
    financial: true, command: apply, resource: { kind: 'payment', scope: 'payments:read' }, receipt: row => row,
    async inspect(db, b) {
      const { amount: value, exchange } = await application(db, b), applies = cents(value, 'Amount'), inv = await invoice(db, b.invoiceId)
      const deposit = (await one(db, 'SELECT date, reference FROM pt_customer_deposits WHERE id = ?', b.depositId))!
      return { count: 1, value: applies, limit: { value: Math.max(applies, exchange?.invoice ?? 0) }, source: [inv.revision, inv.open_cents, applies, exchange?.invoice ?? applies], description: `Set a deposit against invoice ${inv.number} on ${b.date}`, party: inv.customer_name, sumLabel: 'Applied',
        facts: [`The deposit: ${deposit.reference} of ${deposit.date}`, b.foreignAmount && 'In the invoice’s currency: ' + sum(cents(b.foreignAmount, 'Foreign amount'), (await currencyDocument(db, 'invoice', inv.id))!.currency), `Open on the invoice before it: ${sum(inv.open_cents, await bookCurrency(db))}`, 'This moves no money'] }
    },
  }),
]
