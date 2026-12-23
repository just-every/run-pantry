// A month of Fernbrook Evening Courses, invented, sold by Stripe payment links.
// A signed bookkeeper has only the tools. The owner, a customer or Stripe acts
// where `owner`, `customer` or the stand-in says so. PANTRY_TRACE names a file
// for every call and answer.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { recordedAfterwards } from './payment-link-afterwards.mjs'
import { links, month, on, paymentLinkStripe, sale } from './payment-link-stripe.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']

// Kept by hand beside the books, in cents. Income and money owed are negative.
// Card sales 2,115.00, one invoice 400.00, 310.00 of cash sales and a client's
// invoice of 640.00 less 100.00 credited. Refunds 220.00 and a dispute of 150.00.
// Fees 66.16 on sales, 11.90 and 18.86 on the invoices, 15.00 on the dispute.
// Payouts 1,024.69 and 1,522.46.
const booked = { 'Operating checking': 285715, 'Stripe balance': 2593, 'Stripe fees': 11192, 'Refunds and disputes': 37000, 'Service revenue': -336500 }
// Never switched on: both invoices, the cash sales and the three typed sales, as typed.
const unbooked = { 'Operating checking': 108274, 'Stripe balance': 60004, 'Stripe fees': 1916, 'Service revenue': -170194 }

/** `mode` is when booking is switched on: from the start, late, or never. */
export async function paymentLinkMonth(t, mode) {
  const stripe = paymentLinkStripe()
  const { h, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry, outbound: stripe.outbound })
  await pair()
  await adopt(autonomousPolicy())
  const { command, view } = h, trace = [], owner = what => trace.push({ owner: what }), customer = what => trace.push({ customer: what })
  let key = 0
  const ask = async (name, args) => {
    const r = await mcp('tools/call', { name: 'pantry.' + name, arguments: args }), refused = error(r)
    trace.push({ tool: name, args, ...(refused ? { refused } : { answer: r.value.result.structuredContent }) })
    return r
  }
  const read = async (name, args = {}) => {
    const r = await ask(name, args)
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const write = (name, args, idempotency_key = 'links-' + ++key) => read(name, { ...args, idempotency_key })
  const refused = async (name, args, code, next) => {
    const refusal = error(await ask(name, { ...args, idempotency_key: 'links-' + ++key }))
    assert.equal(refusal?.code, code, name + ' ' + JSON.stringify(refusal))
    assert.match(refusal.next, next)
  }
  const balances = async () => Object.fromEntries((await view('reports/trial-balance?to=' + new Date().toISOString().slice(0, 10))).rows.filter(r => r.net).map(r => [r.name, r.net]))
  const count = async () => h.db.prepare("SELECT count(*) AS n FROM pt_journal_entries WHERE status='posted'").first('n')
  // Due work reads Stripe every few hours; this makes the next read due now.
  const later = async () => {
    await h.db.prepare('UPDATE pt_stripe SET payouts_synced_at=NULL').run()
    await h.cron()
    await command('stripe.events-compare', {})
  }

  try {
    await command('entity.save', { legalName: 'Fernbrook Evening Courses LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: on(1) })
    await command('chart.start', {})
    const chart = Object.fromEntries((await view('state')).accounts.map(a => [a.code, a.id]))
    await command('bank-account.save', { name: 'Checking', institution: 'Mill Bank', accountId: chart['1000'], numberLast4: '3301', openingDate: on(1), openingBalance: '0' })
    await command('stripe.connect', { secretKey: 'synthetic-pantry-1010' })
    owner('Sets up the company and connects Stripe with a key.')

    // Connected and nothing sold yet: no reading mentions card sales.
    await h.cron()
    const { accounts, banks, ...quiet } = await read('books.inspect')
    assert.equal(quiet.cardSalesNotInBooks, undefined)
    assert.equal((await read('setup.status')).cardSalesNotInBooks, undefined)
    const { waiting: none, twice } = (await view('connected')).payouts
    assert.deepEqual([none, twice], [null, []])
    assert.ok(!(await read('close.inspect', { period: month })).checks.some(c => c.key === 'card-sales'))
    const account = Object.fromEntries(accounts.map(a => [a.code, a.id])), bank = banks.find(b => b.number_last4 === '3301').id
    const booking = { bankAccountId: bank, salesAccountId: account['4000'] }
    const clearing = accounts.find(a => a.name === 'Stripe balance').id, fees = accounts.find(a => a.name === 'Stripe fees').id

    if (mode === 'start') {
      await command('stripe.payouts', { ...booking, from: on(1) })
      owner('Chooses where payouts land before the month begins.')
    }
    // One ordinary invoice, paid on Pantry's own card page.
    const buyer = await command('contact.save', { kind: 'customer', name: 'Ada Quill', email: 'ada.quill@example.test' })
    const invoice = await write('invoice.issue', { customerId: buyer.id, issueDate: on(9), dueDate: on(20), lines: [{ description: 'Private course', rate: '400', accountId: account['4000'], taxCode: 'exempt' }] })
    await command('invoice.send', { id: invoice.id })
    const token = (await view('sales')).invoices.find(i => i.id === invoice.id).link_token
    const pay = await h.send('/i/' + token + '/pay', undefined, { raw: 'method=card', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    const session = pay.headers.get('location').split('/').at(-1)

    // Three card sales somebody typed in by hand, each in their own way, and a cash sale that only looks like one.
    const type = (day, memo, lines) => write('journal.record', { date: on(day), memo, lines })
    const income = account['4000'], checking = account['1000']
    const gross = await type(3, 'Watercolor course, card', [{ accountId: clearing, debit: '120' }, { accountId: income, credit: '120' }])
    const split = await type(6, 'Pottery course, card', [{ accountId: checking, debit: '232.74' }, { accountId: fees, debit: '7.26' }, { accountId: income, credit: '240' }])
    const net = await type(12, 'Sketching course, card after fee', [{ accountId: clearing, debit: '91.94' }, { accountId: income, credit: '91.94' }])
    const cash = await type(14, 'Workshop day, paid in cash', [{ accountId: checking, debit: '310' }, { accountId: income, credit: '310' }])

    // A client pays an invoice by payment link and gets part back. The agent records both on the invoice.
    const client = await command('contact.save', { kind: 'customer', name: 'Moss and Rill', email: 'studio@example.test' })
    const workshop = rate => [{ description: 'Team workshop', rate, accountId: income, taxCode: 'exempt' }]
    const billed = await write('invoice.issue', { customerId: client.id, issueDate: on(17), dueDate: on(27), lines: workshop('640') })
    await write('receipt.record', { invoiceId: billed.id, bankAccountId: bank, date: on(18), amount: '640', reference: 'Card payment link' })
    const credit = await write('credit.issue', { invoiceId: billed.id, date: on(25), lines: workshop('100'), reason: 'One seat returned' })
    await write('refund.record', { creditId: credit.id, bankAccountId: bank, amount: '100', date: on(25), reason: 'One seat returned' })
    const receipt = await h.db.prepare("SELECT journal_id AS id FROM pt_payments WHERE amount_cents=64000").first('id')
    const returned = await h.db.prepare("SELECT journal_id AS id FROM pt_customer_refunds WHERE amount_cents=10000").first('id')

    stripe.release(session, invoice.id)
    await h.send('/i/' + token + '?checkout=' + session)
    customer('Buys sixteen courses by payment link, asks for three refunds, disputes one sale and pays an invoice by card. A client pays by payment link and is returned part.')
    await later()
    const typed = { [sale(3)]: gross.id, [sale(6)]: split.id, [sale(12)]: net.id }

    if (mode !== 'start') {
      // The first read of the day, the connection and the close all say it.
      const { cardSalesNotInBooks: notice } = await read('books.inspect')
      assert.deepEqual([notice.booking, notice.since, notice.sales, notice.refunds, notice.disputes],
        ['off', on(3), { count: 17, amount: 275500 }, { count: 4, amount: -32000 }, { count: 1, amount: -15000 }])
      assert.match(notice.next, /pantry\.card_sales\.inspect.*pantry\.card_sales\.propose/)
      assert.equal((await read('setup.status')).cardSalesNotInBooks.sales, 17)
      assert.deepEqual((await view('connected')).payouts.waiting.sales, { count: 17, amount: 275500 })
      const stop = (await read('close.inspect', { period: month })).stops.find(s => s.check === 'card-sales')
      assert.deepEqual([stop.who, stop.items.length, stop.cardSalesNotInBooks.since], ['owner', 22, on(3)])
      assert.match(stop.how, /pantry\.card_sales\.propose/)
      // No event says it dealt with a sale it only saw.
      const events = (await h.db.prepare("SELECT status, count(*) AS n FROM pt_stripe_events WHERE object_id LIKE '%link%' OR object_id LIKE '%client%' OR object_id LIKE '%refund%' OR object_id LIKE '%dispute%' GROUP BY status").all()).results
      assert.deepEqual(events, [{ status: 'ignored', n: 61 }])
      const waiting = await read('card_sales.inspect', { period: month })
      assert.match(waiting.tax, /^Unknown/)
      assert.deepEqual(Object.fromEntries(waiting.items.filter(i => i.lookalikes.length).map(i => [i.id, i.lookalikes.map(e => e.id)])),
        { [sale(3)]: [gross.id], [sale(4)]: [gross.id], [sale(6)]: [split.id], [sale(12)]: [net.id], [sale(14)]: [cash.id], txn_client: [receipt], txn_client_refund: [returned] })
      const { id: _, number: __, ...named } = waiting.items.find(i => i.id === 'txn_client').lookalikes[0]
      assert.deepEqual(named, { date: on(18), amount: 64000, record: 'receipt', customerId: client.id, invoices: billed.number, reference: 'Card payment link' })
      assert.deepEqual(await balances(), unbooked)
      const entries = await count()
      await later()
      await later()
      assert.deepEqual([await balances(), await count()], [unbooked, entries])
      assert.deepEqual((await read('card_sales.inspect', { period: month })).items, waiting.items)
      // An outage says so and keeps what was already seen.
      stripe.fail(true)
      await later()
      const blind = await read('card_sales.inspect')
      assert.deepEqual([blind.sales.count, !!blind.readError], [17, true])
      stripe.fail(false)
      await later()
    }
    if (mode === 'never') return

    if (mode === 'late') {
      // The agent prepares the switch. A later date cannot quietly leave sales out.
      await refused('card_sales.propose', { ...booking, from: on(15) }, 'books_conflict', /since.*leaveOutEarlier only when the owner/)
      const refusal = await h.send('/api/pantry/command/stripe.payouts', { ...booking, from: on(15) }, { cookie: h.owner })
      assert.equal(refusal.status, 409)
      const before = await count()
      assert.equal((await write('card_sales.propose', { ...booking, from: on(3) })).status, 'waiting-for-owner')
      assert.deepEqual([await balances(), await count()], [unbooked, before])
      // Company policy that asks first puts the same choice in the owner's approvals.
      const held = heldPolicy()
      held.rules.find(r => r.class === 'standard').do = 'approval'
      Object.assign(held.rules.find(r => r.class === 'standard'), { approver: ['sponsor'], wait: 'PT1H' })
      await adopt(held)
      const proposal = { ...booking, from: on(3), idempotency_key: 'switch' }
      const { approval } = error(await ask('card_sales.propose', proposal))
      assert.deepEqual(await balances(), unbooked)
      const path = '/agents/api/approvals/' + approval.id, cookie = { cookie: h.owner }
      const { summary, revision, summary_sha256 } = (await h.send(path, undefined, cookie)).value.approval
      for (const fact of ['Checking', '4000 Service revenue', on(3), 'tax in these sales is unknown']) assert.ok(summary.items.some(item => item.includes(fact)), fact)
      assert.equal((await h.send(path + '/approve', { revision, summary_sha256 }, cookie)).value.approval.state, 'executed')
      owner('Approves the accounts and the date the agent proposed.')
      assert.equal((await read('card_sales.propose', proposal)).booking, 'on')
      await adopt(autonomousPolicy())
      assert.equal((await view('connected')).payouts.proposal, null)
    }

    // Whatever looks like a typed entry waits, named. Everything else is booked once.
    const held = await read('card_sales.inspect')
    assert.deepEqual([held.booking, held.items.map(i => i.id)], ['on', [...[3, 4, 6, 12, 14].map(sale), 'txn_client', 'txn_client_refund']])
    const reasons = held.items.map(i => i.reason)
    for (const reason of reasons.slice(0, 5)) assert.match(reason, /May already be recorded as entry \d+/)
    assert.match(reasons[5], new RegExp(`May already be recorded as the receipt for invoice ${billed.number}, entry \\d+`))
    assert.match(reasons[6], /Waits for the answer about its sale txn_client, then follows it/)
    assert.equal((await read('close.inspect', { period: month })).stops.find(s => s.check === 'stripe-clearing').items.length, 7)
    // One answer settles the client's payment and its refund.
    assert.equal((await write('card_sales.decide', { itemId: 'txn_client', sameAs: receipt })).status, 'adopted')
    assert.deepEqual(await h.db.prepare("SELECT status, entry_id FROM pt_stripe_clearing_items WHERE id='txn_client_refund'").first(), { status: 'adopted', entry_id: returned })
    await refused('card_sales.decide', { itemId: sale(4), sameAs: cash.id }, 'books_conflict', /lookalikes/)
    for (const [itemId, sameAs] of Object.entries(typed)) assert.equal((await write('card_sales.decide', { itemId, sameAs })).status, 'adopted')
    // The second equal sale needed no answer once the typed entry was spoken for.
    assert.deepEqual((await read('card_sales.inspect')).items.map(i => i.id), [sale(14)])
    await refused('card_sales.decide', { itemId: sale(4), sameAs: gross.id }, 'books_conflict', /Nothing to decide/)
    const answer = { itemId: sale(14), separateFrom: [cash.id] }
    const decided = await write('card_sales.decide', answer, 'cash')
    assert.deepEqual([decided.status, await write('card_sales.decide', answer, 'cash')], ['posted', decided])

    assert.deepEqual(await balances(), booked)
    await recordedAfterwards({ h, read, write, refused, owner, later, balances, booked, account, clearing, buyer: buyer.id, bank })
    const entries = await count()
    await later()
    await later()
    await command('stripe.payouts-sync', {})
    assert.deepEqual([await balances(), await count()], [booked, entries])
    // Each sale stands once, on its own date, with its own fee.
    const { results } = await h.db.prepare(`SELECT i.id, i.event_date AS day, i.amount_cents AS amount, i.fee_cents AS fee, e.entry_date AS booked, i.status FROM pt_stripe_clearing_items i
      JOIN pt_journal_entries e ON e.id=i.entry_id WHERE i.id LIKE 'txn_link_%' ORDER BY i.event_date`).all()
    assert.deepEqual(results.map(r => [r.day, r.amount]), links.map(([day, dollars]) => [on(day), dollars * 100]))
    // Two stand as recorded a day later by hand; what Pantry added is dated by Stripe.
    for (const r of results) assert.equal(r.booked, { [sale(19)]: on(20), [sale(23)]: on(24) }[r.id] ?? r.day, r.id)
    assert.equal((await read('books.inspect')).cardSalesNotInBooks, undefined)
    const close = await read('close.inspect', { period: month })
    assert.equal(close.checks.find(c => c.key === 'stripe-clearing').ok, true)
    assert.equal((await view('sales')).invoices.find(i => i.id === invoice.id).open_cents, 0)
  } finally {
    if (process.env.PANTRY_TRACE) await writeFile(process.env.PANTRY_TRACE + '-' + mode + '.json', JSON.stringify(trace, null, 1))
  }
}
