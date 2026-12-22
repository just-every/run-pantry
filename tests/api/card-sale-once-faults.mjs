// Four ways a card sale was once booked twice, lost or stuck: an unrelated cost
// of the fee's amount, a fee somebody typed, a second equal part payment by
// check, and a long shop page sent after Pantry had booked the sales. Figures are
// worked out by hand: Stripe keeps 2.9% plus 30 cents.
import assert from 'node:assert/strict'
import { cardBusiness } from './card-sale-once-books.mjs'
import { on, paymentLinkStripe } from './payment-link-stripe.mjs'

/** One card sale on day 3, paid out on day 12. */
const onePayout = (id, cents) => ({ charge, payOut }) => { charge(id, 3, cents); return () => payOut(12, 10) }

async function business(t, story, entry) {
  const stripe = paymentLinkStripe(story)
  const b = await cardBusiness({ entry, after: cleanup => t.after(cleanup) }, stripe)
  const shoppers = await b.contact('customer', 'Stall shoppers')
  const accounts = (await b.read('books.inspect')).accounts
  const items = () => b.h.db.prepare("SELECT status, reason FROM pt_stripe_clearing_items WHERE type = 'charge' ORDER BY id").all().then(r => r.results)
  const switchOn = async () => {
    stripe.release()
    await b.command('stripe.payouts', { ...b.booking, from: on(1) })
    await b.later()
  }
  const spend = (accountId, memo) => b.write('journal.record', { date: on(4), memo, lines: [{ accountId, debit: '2.62' }, { accountId: b.checking, credit: '2.62' }] })
  return { ...b, shoppers, accounts, items, switchOn, spend }
}

// 80.00 sale, 2.62 fee, 77.38 paid out.
async function unrelatedCost(t) {
  const b = await business(t, onePayout('cost0001', 8000))
  await b.switchOn()
  const other = b.accounts.find(a => a.type === 'expense' && a.id !== b.fees)
  await b.spend(other.id, 'A card reader cable')
  assert.equal((await b.shopSends(b.shoppers, [b.shopSale(1, 3, 8000, 'pi_cost0001')])).recorded.length, 1)
  await b.later()
  assert.deepEqual(await b.balances(), { 'Operating checking': 7476, 'Stripe fees': 262, [other.name]: 262, 'Service revenue': -8000 })
  assert.deepEqual([await b.open(['S-1']), (await b.items()).map(i => i.status)], [{ 'S-1': 0 }, ['adopted']])
}

async function typedFee(t) {
  const b = await business(t, onePayout('fee0001', 8000))
  await b.shopSends(b.shoppers, [b.shopSale(1, 3, 8000, 'pi_fee0001')])
  const typed = await b.spend(b.fees, 'Card fee')
  await b.switchOn()
  const [held] = await b.items()
  assert.equal(held.status, 'held')
  assert.match(held.reason, /fee of 2\.62 may already be typed.*Reverse that entry/)
  // Nothing half-written: the invoice stays open and no receipt exists.
  assert.deepEqual([await b.open(['S-1']), await b.h.db.prepare('SELECT COUNT(*) AS n FROM pt_payments').first('n')], [{ 'S-1': 8000 }, 0])
  await b.command('journal.reverse', { id: typed.id, date: on(4), memo: 'Pantry books this fee from Stripe' })
  await b.later()
  assert.deepEqual(await b.balances(), { 'Operating checking': 7738, 'Stripe fees': 262, 'Service revenue': -8000 })
  assert.deepEqual([await b.open(['S-1']), (await b.items()).map(i => i.status)], [{ 'S-1': 0 }, ['adopted']])
}

// Half of a 500.00 invoice by card, the other half by check two days later.
async function secondHalfByCheck(t) {
  const b = await business(t, onePayout('half0001', 25000))
  assert.deepEqual(await b.nectarSends([b.bill(1, 2, 50000)]), ['recorded'])
  const invoice = (await b.view('sales')).invoices.find(i => i.number === 'N-1')
  await b.command('payment.record', { direction: 'received', contactId: invoice.customer_id, date: on(3), amount: '250.00', bankAccountId: b.bank, reference: 'pi_half0001', allocations: [{ targetId: invoice.id, amount: '250.00' }] })
  await b.switchOn()
  assert.deepEqual(await b.nectarSends([b.bill(1, 2, 50000), b.paid(1, 5, 25000, 'check 1044')]), ['already', 'recorded'])
  await b.later()
  assert.deepEqual(await b.open(['N-1']), { 'N-1': 0 })
  // 242.45 paid out by Stripe and the 250.00 check.
  assert.deepEqual(await b.balances(), { 'Operating checking': 49245, 'Stripe fees': 755, 'Service revenue': -50000 })
}

// 25 card sales of 10.01 to 10.25, booked before the shop sends them.
async function longShopPage(t) {
  const numbers = Array.from({ length: 25 }, (_, i) => i + 1)
  const b = await business(t, ({ charge, payOut }) => { for (const n of numbers) charge('page' + n, 3, 1000 + n); return () => payOut(12, 10) }, 'tests/api/d1-limit-worker.ts')
  await b.switchOn()
  const sales = numbers.map(n => b.shopSale(n, 3, 1000 + n, 'pi_page' + n))
  const booked = await b.balances()
  assert.equal(booked['Service revenue'], -25325)
  const sent = []
  do {
    const page = await b.shopSends(b.shoppers, sales)
    sent.push(page.remaining)
    // Each invoice is followed in the call that records it, so no sale ever counts twice.
    assert.deepEqual(await b.balances(), booked)
  } while (sent.at(-1) && sent.length < 8)
  // The first call stops early and each resend takes more, until nothing is left.
  assert.ok(sent[0] > 0 && sent.at(-1) === 0 && sent.every((left, i) => !i || left < sent[i - 1]), String(sent))
  assert.deepEqual((await b.items()).map(i => i.status), numbers.map(() => 'adopted'))
  assert.deepEqual(Object.values(await b.open(numbers.map(n => 'S-' + n))), numbers.map(() => 0))
}

export async function cardSaleOnceFaults(t) {
  for (const scenario of [unrelatedCost, typedFee, secondHalfByCheck, longShopPage]) await scenario(t)
}
