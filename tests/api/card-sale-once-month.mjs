// One invented month in which the same card sale can reach the books by several
// ways: Pantry's own Stripe connection, Nectar, the Stall shop's export and a
// person typing. Booking is switched on late. Each tool sends some sales before
// Pantry books them, some after, and some after the month is locked. Every sale,
// refund, dispute and fee lands once. The expected figures are worked out by
// hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { cardBusiness, monthEnd, today } from './card-sale-once-books.mjs'
import { month, on, paymentLinkStripe } from './payment-link-stripe.mjs'

// Day, cents and Stripe's fee of 2.9% plus 30 cents.
//   link0001   2   50.00  1.75   link only; 5.00 returned on day 7
//   shop0001   3   80.00  2.62   S-1, sent before Pantry books; 16.00 returned on day 10
//   nectar0001 4  200.00  6.10   N-1, paid and sent before Pantry books
//   typed0001  5   35.00  1.32   typed in by the owner
//   link0002   6  120.00  3.78   link only; disputed on day 13, dispute fee 15.00
//   shop0002   8   64.00  2.16   S-2, sent after Pantry books; 24.00 returned on day 9
//   nectar0002 9  150.00  4.65   N-2, sent after Pantry books; 30.00 returned on day 10
//   link0003  15   90.00  2.91   link only
//   shop0003  16   45.00  1.61   S-3, sent after Pantry books
//   link0004  20   70.00  2.33   link only
//   nectar0003 22 300.00  9.00   N-3, sent after the month is locked
//   shop0004  23   55.00  1.90   S-4, sent after the month is locked
// Payout one, through day 10: 601.62. Payout two, through day 24: 407.25.
function story({ charge, refund, dispute, payOut }) {
  charge('link0001', 2, 5000)
  charge('shop0001', 3, 8000)
  charge('nectar0001', 4, 20000)
  charge('typed0001', 5, 3500)
  charge('link0002', 6, 12000)
  refund('back0001', 'link0001', 7, 500)
  charge('shop0002', 8, 6400)
  refund('back0002', 'shop0002', 9, 2400)
  charge('nectar0002', 9, 15000)
  refund('back0003', 'shop0001', 10, 1600)
  refund('back0004', 'nectar0002', 10, 3000)
  dispute('case0001', 'link0002', 13, 12000)
  charge('link0003', 15, 9000)
  charge('shop0003', 16, 4500)
  charge('link0004', 20, 7000)
  charge('nectar0003', 22, 30000)
  charge('shop0004', 23, 5500)
  return () => {
    payOut(12, 10)
    payOut(26, 24)
  }
}

// Sales 1,259.00 less 70.00 the company credited to S-1, S-2 and N-2. The 5.00
// returned on a plain link and the 120.00 dispute are refunds and disputes. Fees
// 40.13 and 15.00. Both payouts, 1,008.87, are in Checking and nothing is owed.
const ledger = { 'Operating checking': 100887, 'Stripe fees': 5513, 'Refunds and disputes': 12500, 'Service revenue': -118900 }
// Before the switch: Nectar's 200.00 and the typed 35.00 in Checking, S-1 owed less its credit.
const unbooked = { 'Operating checking': 23500, 'Accounts receivable': 6400, 'Service revenue': -29900 }
// Switched on, S-2 and N-2 not yet sent: their returns are not yet credits of an invoice.
const switched = { 'Operating checking': 100887, 'Stripe fees': 5513, 'Refunds and disputes': 17900, 'Service revenue': -124300 }

export async function cardSaleOnceMonth(t) {
  const stripe = paymentLinkStripe(story)
  const b = await cardBusiness(t, stripe)
  const { h, command, read, write, balances, entries, later, booking, income, checking } = b
  const shoppers = await b.contact('customer', 'Stall shoppers')

  // Before Pantry books. The shop's export, Nectar and the owner are first.
  const early = [[b.shopSale(1, 3, 8000, 'pi_shop0001')], [b.shopRefund(1, 10, 1600, 're_back0003')]]
  assert.equal((await b.shopSends(shoppers, ...early)).recorded.length, 2)
  const first = [b.bill(1, 4, 20000), b.paid(1, 4, 20000, 'pi_nectar0001')]
  assert.deepEqual(await b.nectarSends(first), ['recorded', 'recorded'])
  const typed = await write('journal.record', { date: on(5), memo: 'Print sold, card', lines: [{ accountId: checking, debit: '35' }, { accountId: income, credit: '35' }] })
  stripe.release()
  await later()
  assert.deepEqual(await balances(), unbooked)

  // One answer to what is already here: S-1 and N-1 are not waiting to be booked.
  const { cardSalesNotInBooks: notice } = await read('books.inspect')
  assert.deepEqual([notice.booking, notice.since, notice.sales, notice.refunds, notice.disputes],
    ['off', on(2), { count: 10, amount: 97900 }, { count: 4, amount: -7500 }, { count: 1, amount: -12000 }])
  const before = await read('card_sales.inspect')
  assert.deepEqual(before.items.filter(i => i.lookalikes.length).map(i => [i.id, i.lookalikes.map(e => e.id)]), [['txn_typed0001', [typed.id]]])

  assert.equal((await write('card_sales.propose', { ...booking, from: on(2) })).status, 'waiting-for-owner')
  await command('stripe.payouts', { ...booking, from: on(2) })

  // Only the typed sale needs an answer.
  const held = await read('card_sales.inspect')
  assert.deepEqual(held.items.map(i => [i.id, i.reason.startsWith('May already be recorded')]), [['txn_typed0001', true]], JSON.stringify(held.items))
  assert.equal((await write('card_sales.decide', { itemId: 'txn_typed0001', sameAs: typed.id })).status, 'adopted')
  await later()
  assert.deepEqual(await balances(), switched)
  assert.deepEqual(await b.open(['S-1', 'N-1']), { 'S-1': 0, 'N-1': 0 })

  // After Pantry booked them. The shop and Nectar send what Pantry holds as plain card sales.
  const second = [[b.shopSale(2, 8, 6400, 'pi_shop0002'), b.shopSale(3, 16, 4500, 'pi_shop0003')], [b.shopRefund(2, 9, 2400, 're_back0002')]]
  const answered = await b.shopSends(shoppers, ...second)
  assert.deepEqual([answered.recorded.length, answered.refused], [3, []])
  const then = [b.bill(2, 9, 15000), b.paid(2, 9, 15000, 'stripe:acct_Alder01:pi_nectar0002'), b.creditOf(2, 10, 3000), b.refundOf(2, 10, 3000)]
  const statuses = await b.nectarSends(then)
  assert.ok(statuses.every(s => s === 'recorded' || s === 'already'), statuses.join())
  await later()
  assert.deepEqual(await balances(), ledger)
  assert.deepEqual(await b.open(['S-2', 'S-3', 'N-2']), { 'S-2': 0, 'S-3': 0, 'N-2': 0 })

  // Everything sent again changes nothing, and nothing is listed as waiting or twice.
  const count = await entries()
  for (const page of [early, second]) assert.deepEqual((await b.shopSends(shoppers, ...page)).recorded, [])
  assert.deepEqual(await b.nectarSends([...first, ...then]), [...first, ...then].map(() => 'already'))
  await later()
  await command('stripe.payouts-sync', {})
  assert.deepEqual([await balances(), await entries()], [ledger, count])
  const settled = await read('card_sales.inspect')
  assert.deepEqual([settled.items, settled.bookedTwice], [[], undefined])
  assert.equal((await read('books.inspect')).cardSalesNotInBooks, undefined)

  await lock(b)

  // After the lock, Nectar is refused until it says when to record, then the money still stands once.
  const late = [b.bill(3, 22, 30000), b.paid(3, 22, 30000, 'pi_nectar0003')]
  assert.equal((await b.nectarSends(late))[0], 'month_closed')
  assert.deepEqual([await balances(monthEnd), await balances()], [ledger, ledger])
  assert.deepEqual(await b.nectarSends(late, { recordLateOn: today.slice(0, 8) + '01' }), ['recorded', 'recorded'])
  await later()
  assert.deepEqual([await balances(monthEnd), await balances()], [ledger, ledger])
  assert.deepEqual(await b.open(['N-3']), { 'N-3': 0 })

  // The shop's late sale cannot enter the locked month, where Pantry already holds it.
  const shut = await b.shopSends(shoppers, [b.shopSale(4, 23, 5500, 'pi_shop0004')])
  assert.deepEqual(shut.recorded, [])
  assert.match(shut.refused[0].reason, /lock|closed/i)
  await later()
  assert.deepEqual([await balances(monthEnd), await balances()], [ledger, ledger])
  assert.equal((await read('books.inspect')).cardSalesBookedTwice, undefined)
  assert.equal(await h.db.prepare("SELECT count(*) AS n FROM pt_stripe_clearing_items WHERE entry_id IS NULL").first('n'), 0)
}

/** Reconciles Checking against the two payouts and locks the month with the tools. */
async function lock({ read, write, command, bank }) {
  const { id: statementId } = await write('statement.import', { bankAccountId: bank, fileName: 'month.csv', confirmLast4: '3301', start: on(2), end: monthEnd, opening: '0', closing: '1008.87',
    content: `Date,Description,Amount\n${on(12)},STRIPE PAYOUT,601.62\n${on(26)},STRIPE PAYOUT,407.25\n` })
  await command('stripe.payouts-sync', {})
  const seen = await read('statement.inspect', { id: statementId })
  for (const line of seen.lines.filter(l => !l.match_id && !l.matched))
    await write('match.record', { bankLineIds: [line.id], journalLineIds: [seen.postings.find(p => p.amount === line.amount_cents && !p.match_id).id] })
  await write('reconciliation.complete', { statementId })
  await write('close.prepare', { period: month })
  const { tasks } = await read('close.inspect', { period: month })
  for (const task of tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked the balances' })
  await write('period.lock', { period: month })
}
