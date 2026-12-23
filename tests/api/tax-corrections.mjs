// The tax on sales put right after the period they belong to: a card refund, a
// void, a credit against what is still owed and a refund by bank, all by a
// signed bookkeeper with only the tools. Every figure is worked out by hand.
// Stripe takes US dollars only, so an invented company in the UK keeps its
// books in them. The mail relay and Stripe answer at the network edge.
import assert from 'node:assert/strict'
import { courseStripe } from './course-stripe.mjs'
import { studio } from './vat-quarter.mjs'

const daysAgo = n => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() - n * 86400000))
const earlier = { from: daysAgo(60), to: daysAgo(15) }, later = { from: daysAgo(14), to: daysAgo(0) }

export async function taxCorrections(t) {
  const stripe = courseStripe(), relayed = []
  let answer = () => Response.json({ accepted: true, queued: true, messageId: '<one@relay.example.test>' }, { status: 202 }), beforeAnswer
  const { h, acct, bank, read, write, refused, contact, sell, buy, paidBy } = await studio(t, { legalName: 'Harbour Prints Ltd', currency: 'USD', taxMethod: 'accrual', booksStart: daysAgo(60),
    bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/send' },
    async outbound(request) {
      if (new URL(request.url).hostname === 'api.stripe.com') return stripe.outbound(request)
      relayed.push(await request.json())
      await beforeAnswer?.()
      return answer()
    } })
  await h.command('stripe.connect', { secretKey: 'synthetic-pantry-1010' })
  const vat = (await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })).id
  await contact('vendor', 'Paper Co')
  const send = sale => read('invoice.send', { invoiceId: sale.id, idempotency_key: 'send-' + sale.id + '-' + relayed.length })
  const only = r => r.deliveries[0]
  const credit = (sale, rate, reason) => write('credit.issue', { invoiceId: sale.id, date: daysAgo(3), reason, lines: [{ description: 'Prints', rate, accountId: acct['4000'], taxCode: vat }] })
  const sale = async (name, rate, ago = 40) => sell(await contact('customer', name), daysAgo(ago), ['Prints', rate, vat])

  // 1000.00 and 200.00 of VAT, emailed by the agent and paid by card in the first period. A quarter goes back in the second.
  const card = await sale('Card Payer', '1000')
  assert.equal(only(await send(card)).status, 'accepted')
  const { pathname } = new URL(relayed[0].text.match(/https?:\/\/\S+\/i\/\S+/)[0])
  const opened = await h.send(pathname + '/pay', undefined, { raw: 'method=card', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  const page = opened.headers.get('location').split('/').at(-1)
  stripe.pay(page, Math.floor(Date.now() / 1000) - 30 * 86400)
  await h.send(pathname + '?checkout=' + page)
  assert.equal((await refused('invoice.send', { invoiceId: card.id })).next, 'Nothing is owed on this invoice, so there is nothing to send.')
  const back = await credit(card, '250', 'A quarter of the prints returned')
  // A credit alone does not lower the cash figure. The money going back does.
  const paidOnly = await read('tax.inspect', { ...later, basis: 'cash' })
  assert.equal(paidOnly.taxOnSales, 0)
  assert.equal((await write('refund.send', { creditId: back.id, amount: '300', reason: 'A quarter returned' })).moneyMoved, 'yes')
  assert.equal(stripe.asked.length, 1)

  // 500.00 and 100.00, never paid and void in the second period.
  const wrong = await sale('Wrong Order', '500')
  await write('invoice.void', { invoiceId: wrong.id, date: daysAgo(3), reason: 'Billed twice' })
  assert.match((await refused('invoice.send', { invoiceId: wrong.id })).next, /replaced it/)
  // A list of the month's invoices says which are void, from the day they are, so nobody counts or chases them.
  const listed = async asOf => (await read('investigation.inspect', { period: daysAgo(40).slice(0, 7), asOf })).sales.filter(s => 'voidedOn' in s).map(s => [s.id, s.voidedOn])
  assert.deepEqual([await listed(daysAgo(0)), await listed(daysAgo(4))], [[[wrong.id, daysAgo(3)]], []])

  // 400.00 and 80.00: half paid in the first period, the other half credited in the second.
  const half = await sale('Half Payer', '400')
  await paidBy(half, daysAgo(30), '240')
  await credit(half, '200', 'Half the order dropped')
  assert.match((await refused('invoice.send', { invoiceId: half.id })).next, /Nothing is owed/)

  // 100.00 and 20.00, paid by bank, credited in full and returned by bank.
  const byBank = await sale('Bank Payer', '100')
  await paidBy(byBank, daysAgo(30), '120')
  const returned = await credit(byBank, '100', 'Order returned')
  await write('refund.record', { creditId: returned.id, bankAccountId: bank.id, amount: '120', date: daysAgo(2), reason: 'Order returned' })

  // 300.00 and 60.00, returned over the counter by the owner. The same return cannot be credited as well.
  const counter = await sale('Counter Return', '300')
  await paidBy(counter, daysAgo(30), '360')
  const [line] = (await h.view('sales')).invoices.find(i => i.id === counter.id).lines
  const till = await h.command('account.save', { code: '1090', name: 'Till', type: 'asset', subtype: 'other' })
  const draft = await h.command('invoice-refund.prepare', { invoiceId: counter.id, date: daysAgo(3), cashAccountId: till.id, lines: [{ lineId: line.id, quantity: '1' }] })
  const agreed = await h.command('invoice-refund.approve', { id: draft.id, revision: draft.revision })
  await h.command('invoice-refund.post', { id: agreed.id, revision: agreed.revision })
  assert.match((await refused('credit.issue', { invoiceId: counter.id, date: daysAgo(3), reason: 'Again', lines: [{ description: 'Prints', rate: '300', accountId: acct['4000'], taxCode: vat }] })).next, /cannot add up to more/)

  // Tax on 50.00 of paper, so the net figure differs from the sales one.
  await buy('Paper Co', 'P-1', daysAgo(3), ['Paper', '50', vat])

  // Billed: 200 + 100 + 80 + 20 + 60 = 460.00. Then 50 + 100 + 40 + 20 + 60 = 270.00 comes off, once.
  // Paid: 200 + 0 + 40 + 20 + 60 = 320.00. Then 50 + 0 + (40 less 40) + 20 + 60 = 130.00 comes off.
  for (const [basis, before, after, purchases] of [['accrual', 46000, -27000, 1000], ['cash', 32000, -13000, 0]]) {
    const first = await read('tax.inspect', { ...earlier, basis }), second = await read('tax.inspect', { ...later, basis })
    assert.deepEqual([first.taxOnSales, first.owed, first.ledger.ties], [before, before, true], basis)
    assert.deepEqual([second.taxOnSales, second.owed, second.ledger.ties], [after, after - purchases, true], basis)
    const native = await h.view('reports/sales-tax?' + new URLSearchParams({ ...later, basis }))
    assert.deepEqual([native.vat, native.totals.owed, native.ledger.ties], [true, after, true], basis)
  }

  // A void, a payment or a stop that arrives while one contact's mail is on its way holds the rest back.
  const two = await contact('customer', 'Two Contacts')
  const saved = (await h.view('state')).contacts.find(c => c.id === two)
  await h.command('contact.save', { id: two, revision: saved.revision, kind: 'customer', name: saved.name, contacts: ['first', 'second'].map(name => ({ name, email: name + '@customer.example', phone: '', roles: ['billing'] })) })
  const racing = await sell(two, daysAgo(5), ['Prints', '100', vat]), sent = relayed.length
  beforeAnswer = async () => { beforeAnswer = undefined; await h.command('invoice.void', { id: racing.id, revision: (await h.view('sales')).invoices.find(i => i.id === racing.id).revision, date: daysAgo(0), reason: 'Wrong price' }) }
  const cut = await send(racing)
  assert.deepEqual(cut.deliveries.map(d => [d.status, d.code]), [['accepted', undefined], ['not_sent', 'not_attempted']])
  assert.equal(relayed.length, sent + 1)

  // Stopping reminders for an invoice holds the sending tool too. For a customer, each invoice still goes out once.
  const quiet = await sale('Quiet Customer', '100', 5)
  assert.match((await write('reminders.stop', { invoiceId: quiet.id, reason: 'Agreed to pay later' })).notCovered, /pantry\.invoice\.send refuses it/)
  assert.match((await refused('invoice.send', { invoiceId: quiet.id })).next, /Ask the owner/)
  const next = await sale('Quiet Customer', '110', 5)
  assert.match((await write('reminders.stop', { customerId: next.customer ?? await contact('customer', 'Quiet Customer'), reason: 'No reminders at all' })).notCovered, /still goes out once/)
  assert.equal(only(await send(next)).status, 'accepted')

  // The relay names refusals in 409 and whose limit a 429 is.
  const unsigned = await sale('Unsigned', '100', 5)
  answer = () => Response.json({ code: 'business_mail_domain_unsigned' }, { status: 409 })
  const early = only(await send(unsigned))
  assert.deepEqual([early.code, /finish the domain/.test(early.next)], ['business_mail_domain_unsigned', true])
  for (const [limit, next] of [['person', /Other customers’ invoices can still go/], ['company', /Hold every other invoice/], ['something_new', /Hold every other invoice/]]) {
    answer = () => Response.json({ code: 'managed_mail_limited', limit, retry_after: 60 }, { status: 429, headers: { 'retry-after': '60' } })
    const limited = only(await send(unsigned))
    assert.equal(limited.code, 'rate_limited')
    assert.match(limited.next, next)
  }
}
