// The same course month, later: Pantry has booked the sales, and people record
// some of them again. Nothing may stay in the books twice, and money that only
// looks the same may not be lost.
import assert from 'node:assert/strict'
import { month, on, sale } from './payment-link-stripe.mjs'

/** `booked` is the hand-kept ledger, which has to stand again at the end. */
export async function recordedAfterwards({ h, read, write, refused, owner, later, balances, booked, account, clearing, buyer, bank }) {
  const { command } = h, income = account['4000'], refunds = (await read('books.inspect')).accounts.find(a => a.name === 'Refunds and disputes').id
  const card = (dollars, memo, day) => ({ date: on(day), memo, lines: [{ accountId: clearing, debit: dollars }, { accountId: income, credit: dollars }] })

  // The agent is told before it types a booked sale.
  await refused('journal.record', card('180', 'Course sale', 19), 'already_recorded', /Pantry booked this from Stripe: charge txn_link_19.*separateFrom set to/)
  // Cash that only looks the same goes in once somebody says so, and is not asked about again.
  const cash = { date: on(20), memo: 'Cash at the door', lines: [{ accountId: account['1000'], debit: '85' }, { accountId: income, credit: '85' }] }
  await refused('journal.record', cash, 'already_recorded', /charge txn_link_20/)
  const own = (await h.db.prepare('SELECT entry_id FROM pt_stripe_clearing_items WHERE id=?').bind(sale(20)).first()).entry_id
  const separate = await write('journal.record', { ...cash, separateFrom: own })
  await refused('journal.record', { ...cash, separateFrom: own }, 'already_recorded', new RegExp(separate.id))
  assert.equal((await read('books.inspect')).cardSalesBookedTwice, undefined)
  await write('journal.reverse', { id: separate.id, date: on(20), memo: 'Test entry taken back' })

  // The owner types a sale and a refund in Books, where nothing stops them.
  const typed = async (day, memo, lines) => {
    const draft = await command('journal.save-draft', { date: on(day), memo, lines })
    return (await command('journal.post', { id: draft.id, revision: draft.revision })).id
  }
  const again = await typed(24, 'Course sale', card('45', '', 24).lines)
  const back = await typed(22, 'Course returned', [{ accountId: refunds, debit: '75' }, { accountId: clearing, credit: '75' }])
  owner('Types a sale and a refund that Pantry had booked already.')
  // The agent bills a course and records the card payment Pantry had booked as a sale.
  const invoice = await write('invoice.issue', { customerId: buyer, issueDate: on(19), dueDate: on(26), lines: [{ description: 'Glazing course', rate: '180', accountId: income, taxCode: 'exempt' }] })
  const receipt = await write('receipt.record', { invoiceId: invoice.id, bankAccountId: bank, date: on(20), amount: '180', reference: 'Card payment link' })
  assert.deepEqual(receipt.looksBookedFromStripe.items.map(i => i.id), [sale(19)])
  assert.match(receipt.looksBookedFromStripe.next, /pantry\.card_sales\.decide/)
  assert.notDeepEqual(await balances(), booked)

  // Every reading names all three until somebody answers, however often Stripe is read.
  await later()
  assert.equal((await read('books.inspect')).cardSalesBookedTwice.count, 3)
  assert.equal((await read('setup.status')).cardSalesBookedTwice.count, 3)
  const stop = (await read('close.inspect', { period: month })).stops.find(s => s.check === 'card-sales-twice')
  assert.deepEqual([stop.who, stop.items.map(i => i.id)], ['bookkeeper', [sale(19), 'txn_refund_22', sale(23)]])
  const { bookedTwice } = await read('card_sales.inspect')
  assert.deepEqual(bookedTwice.map(i => i.lookalikes.map(e => e.id)), [[receipt.looksBookedFromStripe.journalId], [back], [again]])
  assert.equal(bookedTwice[0].lookalikes[0].invoices, invoice.number)

  // The receipt settles its invoice, so Pantry takes back its own sale.
  assert.equal((await write('card_sales.decide', { itemId: sale(19), sameAs: receipt.looksBookedFromStripe.journalId })).status, 'adopted')
  assert.equal((await write('card_sales.decide', { itemId: sale(23), sameAs: again })).status, 'adopted')
  // Reversing the typed entry works too.
  await write('journal.reverse', { id: back, date: on(22), memo: 'Pantry had booked it' })
  assert.equal((await read('books.inspect')).cardSalesBookedTwice, undefined)
  assert.deepEqual(await balances(), booked)
}
