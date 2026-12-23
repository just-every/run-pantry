// Money a customer paid ahead in another currency, set against an invoice in
// that currency. The credit gives up the book value it was received at, so
// nothing posts here: a difference between the two rates stays in what the
// invoice still has open and shows as exchange when that is paid.
import { requireThat, type Data } from '../core'
import type { AuditActor, Sql } from '../db'
import { CurrencyRefusal, currencyDocument, documentRate, partOf, settlementEvent, settlementFence } from './foreign'

/** `fence` runs before the allocation and `statements` after it, in one batch. */
export type CreditShare = { amount: number; fence: Sql[]; statements: (by: AuditActor, day: string) => Sql[] }

/** The book amount to apply when credit and invoice share a foreign currency, or null when they do not. */
export async function creditShare(db: D1Database, credit: Data, target: Data, foreign: number | null): Promise<CreditShare | null> {
  const [held, owed] = [await currencyDocument(db, 'invoice', credit.id), await currencyDocument(db, 'invoice', target.id)]
  if (!held || !owed || held.currency !== owed.currency) {
    requireThat(foreign === null, 'foreignAmount is only for a credit and an invoice in the same other currency; give amount instead')
    return null
  }
  if (foreign === null) throw new CurrencyRefusal('foreign_amount_needed', 'This credit and this invoice are both in another currency.',
    'Give foreignAmount, how much of that currency to apply, and leave amount out. pantry.currency.inspect shows what each has open.')
  const from = await partOf(db, held, credit, foreign), to = await partOf(db, owed, target, foreign)
  if (!from.open.foreign && !to.open.foreign && from.home !== to.home) throw new CurrencyRefusal('rates_differ', 'The credit would settle this invoice in full, but the books hold the two at different rates.',
    'Issue the invoice at the rate of the credit, which pantry.currency.inspect shows: money received ahead already fixed that part of the price. If the invoice is already out, ask the owner.')
  // Whichever side closes gives up all it holds. Otherwise the credit's own rate decides.
  const amount = to.open.foreign ? from.home : to.home
  requireThat(amount < to.home + to.open.home || !to.open.foreign, 'The credit is worth more in the books than the whole invoice. Ask the owner', 409)
  requireThat(amount < from.home + from.open.home || !from.open.foreign, 'The invoice is worth more in the books than the whole credit. Ask the owner', 409)
  return { amount, fence: await settlementFence(db, [credit.id, target.id]), statements: (by, day) => [settlementEvent(by, { target: target.id, sourceKind: 'credit', source: credit.id, day, currency: held.currency, foreign, home: amount, rate: documentRate(held) })] }
}
