// Before Pantry's automatic booking is switched on, the bookkeeper has already
// explained one Stripe payout with pantry.payout.record. Later sales, made
// before the switch and not yet paid out then, wait. Switched on from the first
// sale, Pantry books only what the recorded payout did not. The expected figures
// are worked out by hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { cardBusiness } from './card-sale-once-books.mjs'
import { on, paymentLinkStripe } from './payment-link-stripe.mjs'

// Day, cents and Stripe's fee of 2.9% plus 30 cents.
//   link0101   2  40.00  1.46   link only, settled to income in the recorded payout
//   shop0101   3  60.00  2.04   S-101; 12.00 returned on day 9
//   nectar0101 4 110.00  3.49   N-101, billed before the payout, its payment sent after the switch
//   link0102   6  25.00  1.03   link only
//   link0103  11  95.00  3.06   link only
// Payout one, through day 5: 203.01. Payout two, through day 12: 103.91.
function story({ charge, refund, payOut }) {
  charge('link0101', 2, 4000)
  charge('shop0101', 3, 6000)
  charge('nectar0101', 4, 11000)
  charge('link0102', 6, 2500)
  refund('back0101', 'shop0101', 9, 1200)
  charge('link0103', 11, 9500)
  return () => {
    payOut(8, 5)
    payOut(14, 12)
  }
}

// After the recorded payout: its three sales, its fees of 6.99 and its money in Checking.
const recorded = { 'Operating checking': 20301, 'Stripe fees': 699, 'Service revenue': -21000 }
// The month: sales of 330.00 less 12.00 credited, fees of 11.08 and both payouts.
const ledger = { 'Operating checking': 30692, 'Stripe fees': 1108, 'Service revenue': -31800 }

export async function cardSaleOnceRecorded(t) {
  const stripe = paymentLinkStripe(story)
  const b = await cardBusiness(t, stripe)
  const { command, read, write, balances, entries, later, booking, income, fees, bank } = b
  const shoppers = await b.contact('customer', 'Stall shoppers'), supplier = await b.contact('vendor', 'Stripe')
  assert.equal((await b.shopSends(shoppers, [b.shopSale(101, 3, 6000, 'pi_shop0101')])).recorded.length, 1)
  assert.deepEqual(await b.nectarSends([b.bill(101, 4, 11000)]), ['recorded'])

  // Pantry has seen the whole month at Stripe before the bookkeeper records the first payout.
  stripe.release()
  await later()
  const [first] = stripe.payouts
  const payout = { bankAccountId: bank, fees: { supplier, accountId: fees },
    stripe: { payout: first, transactions: stripe.items.filter(i => i.payout === first.id && i.type !== 'payout') } }
  const explained = await write('payout.record', payout)
  // Nectar's invoice carries no Stripe ID, so the payout names it only as a same-amount candidate.
  const unmatched = explained.lines.filter(l => l.status === 'waiting')
  assert.deepEqual(unmatched.map(l => l.id), ['txn_link0101', 'txn_nectar0101'], JSON.stringify(explained.lines))
  await write('payout.resolve', { lineId: 'txn_link0101', accountId: income, reason: 'A payment link sale with no invoice' })
  assert.equal((await write('payout.resolve', { lineId: 'txn_nectar0101', invoiceId: unmatched[1].sameAmount[0].id, reason: 'The card payment for N-101' })).state, 'booked')
  assert.deepEqual(await balances(), recorded)
  assert.equal((await b.shopSends(shoppers, [], [b.shopRefund(101, 9, 1200, 're_back0101')])).recorded.length, 1)
  await later()

  // Only what the payout did not hold still waits.
  const waiting = await read('card_sales.inspect')
  assert.deepEqual(waiting.items.map(i => i.id), ['txn_link0102', 'txn_back0101', 'txn_link0103'])
  assert.deepEqual([waiting.since, waiting.sales], [on(6), { count: 2, amount: 12000 }])

  // Switched on from before the recorded payout's sales, none of them is booked again.
  assert.equal((await write('card_sales.propose', { ...booking, from: on(2) })).status, 'waiting-for-owner')
  await command('stripe.payouts', { ...booking, from: on(2) })
  await later()
  assert.deepEqual(await balances(), ledger)
  const settled = await read('card_sales.inspect')
  assert.deepEqual([settled.items, settled.bookedTwice], [[], undefined])
  assert.deepEqual(await b.open(['S-101', 'N-101']), { 'S-101': 0, 'N-101': 0 })

  // Nectar's payment arrives now, and is the receipt the payout already booked.
  const count = await entries()
  assert.deepEqual(await b.nectarSends([b.bill(101, 4, 11000), b.paid(101, 4, 11000, 'pi_nectar0101')]), ['already', 'already'])
  await later()
  await command('stripe.payouts-sync', {})
  assert.deepEqual([await balances(), await entries()], [ledger, count])
}
