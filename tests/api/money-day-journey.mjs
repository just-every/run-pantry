// Two invented companies take cards in the hours when their own day and the UTC
// day differ, across a month end: one in New York, behind UTC, and one in
// Auckland, ahead of it. A signed bookkeeper has only the tools. The owner, a
// customer or Stripe acts where a comment says so. The expected days and figures
// are worked out by hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { on, paymentLinkStripe } from './payment-link-stripe.mjs'
import { studio } from './vat-quarter.mjs'

const back = days => new Date(Date.parse(on(1) + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10)
const lastDay = back(1), before = lastDay.slice(0, 7)

// Stripe's instants. New York is still on the last day of the old month. Auckland is already on the first of the new one.
const companies = {
  'America/New_York': { hour: n => `${on(1)}T0${n}:30:00Z`, day: lastDay },
  'Pacific/Auckland': { hour: n => `${lastDay}T2${n}:30:00Z`, day: on(1) },
}

// An invoice of 400.00 less 11.90, a payment link sale of 100.00 less 3.20, 50.00 of the
// invoice returned, and a later link sale of 60.00 less 2.04. The payout is 492.86.
const crossed = { 'Stripe balance': 43490, 'Stripe fees': 1510, 'Accounts receivable': 5000, 'Service revenue': -50000 }
const invoiced = { 'Accounts receivable': 40000, 'Service revenue': -40000 }

export async function moneyDay(t, timeZone) {
  const { hour, day } = companies[timeZone]
  const stripe = paymentLinkStripe(({ charge, refund, payOut }) => () => {
    charge('evening', hour(1), 10000)
    refund('returned', 'invoice', hour(2), 5000)
    charge('later', 2, 6000)
    // Stripe writes the day a payout arrives as midnight UTC.
    payOut(4, 3).arrival_date = Date.parse(on(4) + 'T00:00:00Z') / 1000
  })
  const { h, read, write, acct, bank, contact } = await studio(t, { legalName: 'Lantern Evening Courses LLC', currency: 'USD', taxMethod: 'accrual', timeZone, booksStart: before + '-01', outbound: stripe.outbound })
  const { command, view } = h
  const balances = async asOf => Object.fromEntries((await view('reports/trial-balance?to=' + asOf)).rows.filter(r => r.net).map(r => [r.name, r.net]))
  const items = async () => Object.fromEntries((await h.db.prepare('SELECT id, event_date, status, reason FROM pt_stripe_clearing_items').all()).results.map(i => [i.id, i]))
  const later = async () => {
    await h.db.prepare('UPDATE pt_stripe SET payouts_synced_at=NULL').run()
    await h.cron()
    await command('stripe.events-compare', {})
  }
  // The owner connects Stripe. The bookkeeper bills a customer, who pays on Pantry's own card page.
  await command('stripe.connect', { secretKey: 'synthetic-pantry-3030' })
  const invoice = await write('invoice.issue', { customerId: await contact('customer', 'Ada Quill'), issueDate: before + '-20', dueDate: on(20), lines: [{ description: 'Evening course', rate: '400', accountId: acct['4000'], taxCode: 'exempt' }] })
  await command('invoice.send', { id: invoice.id })
  const token = (await view('sales')).invoices.find(i => i.id === invoice.id).link_token
  const page = await h.send('/i/' + token + '/pay', undefined, { raw: 'method=card', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  const session = page.headers.get('location').split('/').at(-1)
  stripe.release(session, invoice.id, hour(0))
  await h.send('/i/' + token + '?checkout=' + session)
  await later()

  const receipt = await h.db.prepare('SELECT p.payment_date, e.entry_date FROM pt_payments p JOIN pt_journal_entries e ON e.id=p.journal_id').first()
  assert.deepEqual(receipt, { payment_date: day, entry_date: day })
  const waiting = await read('card_sales.inspect')
  assert.deepEqual([waiting.since, waiting.items.find(i => i.id === 'txn_evening').date], [day, day])

  // An item saved under the UTC day by an earlier Pantry, not yet booked, takes the company's day at the next read.
  const utc = hour(1).slice(0, 10)
  assert.notEqual(utc, day)
  await h.db.prepare("UPDATE pt_stripe_clearing_items SET event_date=? WHERE id='txn_evening'").bind(utc).run()
  await later()
  assert.equal((await read('card_sales.inspect')).since, day)

  // The bank shows the payout on the day it arrives. The owner switches booking on from the first sale.
  await write('statement.import', { bankAccountId: bank.id, fileName: 'month.csv', confirmLast4: '1234', start: on(1), end: on(28), opening: '0', closing: '492.86', content: `Date,Description,Amount\n${on(4)},STRIPE TRANSFER,492.86\n` })
  await command('stripe.payouts', { bankAccountId: bank.id, salesAccountId: acct['4000'], from: day })
  await later()
  assert.deepEqual(await balances(lastDay), day === lastDay ? crossed : invoiced)
  assert.deepEqual(await balances(on(28)), { 'Operating checking': 49286, 'Stripe fees': 1714, 'Accounts receivable': 5000, 'Service revenue': -56000 })
  assert.deepEqual((await read('card_sales.inspect')).items, [])
  const paid = await h.db.prepare("SELECT p.arrival_date, p.status, (SELECT count(*) FROM pt_match_bank_lines m WHERE m.active=1) AS matched FROM pt_stripe_payouts p").first()
  assert.deepEqual(paid, { arrival_date: on(4), status: 'booked', matched: 1 })
  const booked = await items()
  for (const id of ['txn_invoice', 'txn_evening', 'txn_returned']) assert.deepEqual([booked[id].event_date, booked[id].reason], [day, ''], id)

  // What an earlier Pantry booked keeps its day, and reading Stripe again neither flags it nor books it twice.
  const entries = () => h.db.prepare('SELECT count(*) AS n FROM pt_journal_entries').first('n'), count = await entries()
  await h.db.prepare("UPDATE pt_stripe_clearing_items SET event_date=? WHERE id='txn_evening'").bind(utc).run()
  await later()
  const again = (await items()).txn_evening
  assert.deepEqual([again.event_date, again.reason, await entries()], [utc, '', count])
}

/** A payout recorded from Stripe's exported report, whose `created_utc` column is an instant in UTC. */
export async function moneyDayFile(t) {
  const { write, bank } = await studio(t, { legalName: 'Tui Prints Ltd', currency: 'NZD', taxMethod: 'accrual', timeZone: 'Pacific/Auckland', booksStart: before + '-01' })
  // The first sale is early on the first in Auckland, when UTC is still on the last day of the old month.
  const send = async (id, column) => {
    const file = [`automatic_payout_id,automatic_payout_effective_at,balance_transaction_id,${column},reporting_category,currency,gross,fee,net`,
      `${id},${on(4)},${id}_early,${lastDay} 20:30:00,charge,nzd,80.00,2.00,78.00`, `${id},${on(4)},${id}_noon,${lastDay} 01:00:00,charge,nzd,50.00,1.50,48.50`].join('\n')
    const { lines } = await write('payout.record', { bankAccountId: bank.id, payout: { id, provider: 'stripe', arrivalDate: on(4), currency: 'NZD', amount: '126.50' }, file })
    return ['early', 'noon'].map(name => lines.find(l => l.id === `${id}_${name}`).date)
  }
  assert.deepEqual(await send('po_new', 'created_utc'), [on(1), lastDay])
  // The report's `created` is in the time zone it was made for and is taken as written. A payout
  // already recorded keeps its days, so its month's fees stay one bill however it is sent again.
  assert.deepEqual(await send('po_held', 'created'), [lastDay, lastDay])
  assert.deepEqual(await send('po_held', 'created_utc'), [lastDay, lastDay])
}
