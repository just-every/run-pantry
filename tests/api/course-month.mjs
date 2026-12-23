// A month of Fernbrook Evening Courses, invented, with thirteen learners. A
// signed bookkeeper has only the tools. The owner, a learner or Stripe acts
// where `owner`, `learner` or the stand-in says so. PANTRY_TRACE names a file
// for every call and answer.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { courseStripe } from './course-stripe.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const daysAgo = n => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() - n * 86400000))
const until = async check => { for (let i = 0; i < 100; i++) { if (await check()) return true; await new Promise(done => setTimeout(done, 50)) } return false }

// Kept by hand beside the books, in dollars: what each learner was sold, had
// credited, paid by card or bank, and got back from Stripe or by bank.
const ledger = [
  { name: 'Ada Quill', sold: 300, credited: 300, card: 300, cardBack: 300 },
  { name: 'Bram Osei', sold: 400, credited: 100, card: 400, cardBack: 100 },
  { name: 'Cleo Marsh', sold: 350, card: 350 },
  { name: 'Dev Anand', sold: 300 },
  { name: 'Edie Novak', sold: 200, credited: 200, card: 200, cardBack: 200 },
  { name: 'Finn Doyle', sold: 200, bank: 200 },
  { name: 'Gita Rao', sold: 300, credited: 50, card: 300, cardBack: 50 },
  { name: 'Hugo Lind', sold: 400, credited: 80, bank: 400, bankBack: 80 },
  { name: 'Ines Vidal', sold: 200, bank: 200 },
  { name: 'Jun Park', sold: 300, card: 300 },
  { name: 'Kofi Mensah', sold: 200, bank: 200 },
  { name: 'Lena Voss', sold: 200 },
  { name: 'Milo Reyes', sold: 100 },
]
const total = key => ledger.reduce((sum, row) => sum + (row[key] ?? 0), 0)

export async function courseMonth(t) {
  const stripe = courseStripe()
  const { h, pair, adopt, mcp, today } = await businessInstallation(t, { entry: t.entry, outbound: stripe.outbound })
  await pair()
  await adopt(autonomousPolicy())
  const trace = [], owner = what => trace.push({ owner: what }), learner = what => trace.push({ learner: what })
  let key = 0
  const ask = async (name, args) => {
    const r = await mcp('tools/call', { name: 'pantry.' + name, arguments: args }), refused = error(r)
    trace.push({ tool: name, args, ...(refused ? { refused } : { answer: r.value.result.structuredContent }) })
    return r
  }
  const write = async (name, args, idempotency_key = 'course-' + ++key) => {
    const r = await ask(name, { ...args, idempotency_key })
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const refused = async (name, args, code, next, idempotency_key = 'course-' + ++key) => {
    const refusal = error(await ask(name, { ...args, idempotency_key }))
    assert.equal(refusal?.code, code, name + ' ' + JSON.stringify(refusal))
    if (next) assert.match(refusal.next, next)
    return refusal
  }
  const read = async uri => {
    const r = await mcp('resources/read', { uri })
    assert.equal(error(r)?.code, undefined, uri)
    trace.push({ read: uri, answer: JSON.parse(r.value.result.contents[0].text) })
    return trace.at(-1).answer
  }

  // The owner's books before the month: the company, a bank, Stripe and today's sending rules.
  const { command, view } = h
  await command('notification.preferences', { billApproval: false, paymentReceived: false })
  await command('entity.save', { legalName: 'Fernbrook Evening Courses LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: daysAgo(40) })
  await command('chart.start', {})
  const account = Object.fromEntries((await view('state')).accounts.map(a => [a.code, a.id]))
  const checking = await command('bank-account.save', { name: 'Checking', institution: 'Mill Bank', accountId: account['1000'], numberLast4: '3301', openingDate: daysAgo(40), openingBalance: '0' })
  await command('stripe.connect', { secretKey: 'synthetic-pantry-1010' })
  const email = name => name.toLowerCase().replace(' ', '.') + '@example.test'
  const learners = {}
  for (const { name } of ledger) learners[name.split(' ')[0]] = await command('contact.save', { kind: 'customer', name, email: email(name) })

  try {
    const issue = (who, rate, ago = 20) => write('invoice.issue', { customerId: learners[who].id, issueDate: daysAgo(ago), dueDate: daysAgo(ago - 5),
      lines: [{ description: 'Evening course', rate: String(rate), accountId: account['4000'], taxCode: 'exempt' }] })
    // Sending is the owner's step in this month.
    const send = async sale => {
      await command('invoice.send', { id: sale.id })
      return (await view('sales')).invoices.find(i => i.id === sale.id).link_token
    }
    const openPage = async token => {
      const r = await h.send('/i/' + token + '/pay', undefined, { raw: 'method=card', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
      assert.equal(r.status, 303)
      return r.headers.get('location').split('/').at(-1)
    }
    const comeBack = (token, page) => h.send('/i/' + token + '?checkout=' + page)
    const byCard = async (who, rate) => {
      const sale = await issue(who, rate), token = await send(sale), page = await openPage(token)
      stripe.pay(page)
      await comeBack(token, page)
      learner(who + ' pays ' + sale.number + ' by card.')
      return { ...sale, token, page }
    }
    const byBank = (sale, rate) => write('receipt.record', { invoiceId: sale.id, bankAccountId: checking.id, date: daysAgo(10), amount: String(rate), reference: 'Transfer ' + sale.number })
    const credit = (sale, rate, reason) => write('credit.issue', { invoiceId: sale.id, date: daysAgo(2), reason, lines: [{ description: 'Course returned', rate: String(rate), accountId: account['4000'], taxCode: 'exempt' }] })

    // A full refund. Repeating the lost call or asking under a new key sends nothing more.
    const ada = await byCard('Ada', 300)
    await refused('invoice.void', { invoiceId: ada.id, date: daysAgo(2), reason: 'Ada left before the first class' }, 'books_conflict', /pantry\.credit\.issue.*pantry\.refund\.send/)
    const adaCredit = await credit(ada, 300, 'Left before the first class')
    const adaRefund = { creditId: adaCredit.id, amount: '300', reason: 'Left before the first class' }
    const adaBack = await write('refund.send', adaRefund, 'ada')
    assert.deepEqual([adaBack.status, adaBack.moneyMoved, adaBack.amount, adaBack.date], ['succeeded', 'yes', 30000, daysAgo(0)])
    assert.deepEqual(await write('refund.send', adaRefund, 'ada'), adaBack)
    await refused('refund.send', adaRefund, 'books_conflict', /still go back/)
    assert.equal(stripe.asked.length, 1)
    const { record } = await read('pantry://refund/' + adaBack.id)
    assert.deepEqual([record.status, record.method, record.amount_cents], ['succeeded', 'stripe', 30000])
    assert.ok((await read('pantry://invoice/' + ada.id)).links.some(l => l.uri === 'pantry://refund/' + adaBack.id))

    // A part refund, held for the owner as company policy says. They see who, what, how much and why.
    const bram = await byCard('Bram', 400), bramCredit = await credit(bram, 100, 'Missed two evenings')
    const part = { creditId: bramCredit.id, amount: '100', reason: 'Missed two evenings' }
    // Blocked or paused, nothing reaches Stripe.
    const blocked = autonomousPolicy()
    blocked.rules.unshift({ id: 'no-money', class: 'money', do: 'blocked' })
    await adopt(blocked)
    await refused('refund.send', part, 'policy_blocked')
    await adopt(autonomousPolicy(), { paused: true })
    await refused('refund.send', part, 'agents_paused')
    await adopt(heldPolicy())
    const { approval, business_request: request } = await refused('refund.send', part, 'approval_required', undefined, 'bram')
    assert.equal(stripe.asked.length, 1)
    assert.deepEqual([request.tool, (await today(request.arguments)).value.ask], ['native_approval.reference', { title: 'Return money to a customer through Stripe', subject: 'Bram Osei',
      lines: [`Refund invoice ${bram.number} through Stripe`, 'Goes back to the customer: USD 100.00', 'Reason: Missed two evenings', 'Against credit ' + bramCredit.number, 'To the card or bank account that paid', 'This moves money'] }])
    const path = '/agents/api/approvals/' + approval.id, session = { cookie: h.owner }
    const { summary, classes, revision, summary_sha256 } = (await h.send(path, undefined, session)).value.approval
    assert.deepEqual(summary.target, { name: 'Bram Osei' })
    for (const fact of [bram.number, bramCredit.number, 'Reason: Missed two evenings', ': USD 100.00']) assert.ok(summary.items.some(item => item.includes(fact)), fact)
    assert.deepEqual(classes.find(c => c.class === 'money').facts, { measure: 10000, currency: 'USD', counterparty: 'known' })
    assert.ok((await h.send('/agents', undefined, session)).value.replaceAll('\u00a0', ' ').includes('Financial actions: Policy amount USD 100.00'))
    assert.equal((await h.send(path + '/approve', { revision, summary_sha256 }, session)).value.approval.state, 'executed')
    owner('Approves the 100.00 refund to Bram, because company policy asks first.')
    assert.equal((await write('refund.send', part, 'bram')).moneyMoved, 'yes')
    await adopt(autonomousPolicy())
    assert.equal(stripe.asked.length, 2)

    // The wrong course on an invoice whose card page the learner left open.
    const wrong = await issue('Cleo', 500), wrongPage = await openPage(await send(wrong))
    learner('Cleo opens the card page for ' + wrong.number + ' and leaves it.')
    const voided = await write('invoice.void', { invoiceId: wrong.id, date: daysAgo(1), reason: 'Billed for the wrong course' })
    assert.deepEqual([voided.status, voided.alreadySent, stripe.sessions.get(wrongPage).status], ['void', true, 'expired'])
    assert.equal((await refused('invoice.void', { invoiceId: wrong.id, date: daysAgo(1), reason: 'Again' }, 'already_recorded')).next.includes('pantry://journal/'), true)
    await byCard('Cleo', 350)

    // No more reminders, for a learner and for one invoice. Lena shows they are on for everyone else.
    const dev = await issue('Dev', 200)
    await send(dev)
    const quiet = await write('reminders.stop', { customerId: learners.Dev.id, reason: 'Dev asked for no more reminders' })
    assert.match(quiet.covers, /every open and future invoice/)
    await send(await issue('Dev', 100))
    const milo = await issue('Milo', 100)
    await send(milo)
    await write('reminders.stop', { invoiceId: milo.id, reason: 'Agreed to pay next month' })
    await send(await issue('Lena', 200))
    await h.cron()
    const reminded = async () => (await h.db.prepare("SELECT DISTINCT i.customer_id AS id FROM pt_deliveries d JOIN pt_invoices i ON i.id=d.invoice_id WHERE d.kind='reminder'").all()).results.map(r => r.id)
    assert.deepEqual(await reminded(), [learners.Lena.id])
    const stops = (await h.db.prepare("SELECT action, detail FROM pt_audit WHERE actor_kind='agent' AND action IN ('contact.update','invoice.reminders-paused')").all()).results
    assert.deepEqual(stops.map(s => JSON.parse(s.detail).reason).sort(), ['Agreed to pay next month', 'Dev asked for no more reminders'])
    await command('invoice.reminders', { id: milo.id, paused: false })
    owner('Puts Milo’s reminders back, to show it can be undone.')

    // Stripe takes the refund and its answer is lost. Nothing is sent again, and the outcome is found later.
    const edie = await byCard('Edie', 200), edieRefund = { creditId: (await credit(edie, 200, 'Course canceled')).id, amount: '200', reason: 'Course canceled' }
    stripe.loseAnswers(true)
    const lost = await write('refund.send', edieRefund, 'edie')
    assert.deepEqual([lost.status, lost.moneyMoved], ['pending', 'unknown'])
    assert.match(lost.next, /Do not send it again/)
    assert.deepEqual(await write('refund.send', edieRefund, 'edie'), lost)
    await refused('refund.send', { ...edieRefund, amount: '50' }, 'books_conflict', /still go back/)
    assert.equal((await read('pantry://refund/' + lost.id)).record.status, 'pending')
    stripe.loseAnswers(false)
    await h.cron()
    assert.equal((await read('pantry://refund/' + lost.id)).record.status, 'succeeded')
    assert.equal(stripe.asked.length, 3)

    // A learner opens the card page, then pays another way: the page can no longer take money.
    const finn = await issue('Finn', 200), finnPage = await openPage(await send(finn))
    learner('Finn opens the card page, then pays by bank transfer.')
    await byBank(finn, 200)
    assert.ok(await until(() => stripe.sessions.get(finnPage).status === 'expired'))

    // Someone refunds in Stripe’s dashboard before the books hear of it.
    const gita = await byCard('Gita', 300), gitaCredit = await credit(gita, 50, 'One evening canceled')
    stripe.dashboardRefund(gita.page, 5000)
    owner('Refunds Gita 50.00 in the Stripe dashboard.')
    const again = { creditId: gitaCredit.id, amount: '50', reason: 'One evening canceled' }
    await refused('refund.send', again, 'books_conflict', /Send nothing more/)
    await command('stripe.events-compare', {})
    assert.equal((await read('pantry://invoice/' + gita.id)).record.open_cents, 5000)
    await refused('refund.send', again, 'books_conflict', /apply the credit/)
    await command('customer-credit.allocate', { creditId: gitaCredit.id, date: daysAgo(0), allocations: [{ targetId: gita.id, amount: '50' }] })
    owner('Applies the credit to the invoice that dashboard refund reopened.')

    // Money that came by bank goes back by bank: a person pays it and the agent records it.
    const hugo = await issue('Hugo', 400)
    await byBank(hugo, 400)
    const hugoCredit = await credit(hugo, 80, 'Books returned')
    await refused('refund.send', { creditId: hugoCredit.id, amount: '80', reason: 'Books returned' }, 'books_conflict', /pays? the customer back.*pantry\.refund\.record/)
    owner('Pays Hugo 80.00 back by bank transfer.')
    await write('refund.record', { creditId: hugoCredit.id, bankAccountId: checking.id, amount: '80', date: daysAgo(1), reason: 'Books returned' })
    await refused('refund.send', { creditId: hugoCredit.id, amount: '80', reason: 'Books returned' }, 'books_conflict')

    // A void waits for a payment being taken.
    const jun = await issue('Jun', 300), junToken = await send(jun), junPage = await openPage(junToken)
    stripe.pay(junPage)
    learner('Jun pays by card and closes the browser before Pantry hears of it.')
    await refused('invoice.void', { invoiceId: jun.id, date: daysAgo(1), reason: 'Billed twice' }, 'books_conflict', /being taken/)
    await comeBack(junToken, junPage)

    for (const who of ['Ines', 'Kofi']) await byBank(await issue(who, 200), 200)

    // The books against the ledger kept by hand.
    const balances = Object.fromEntries((await view('reports/trial-balance?to=' + daysAgo(0))).rows.map(r => [r.name, r.net]))
    const card = total('card') * 100, fees = card * 3 / 100
    const expected = { 'Operating checking':(total('bank') - total('bankBack')) * 100, 'Stripe balance': card - total('cardBack') * 100 - fees, 'Stripe fees': fees,
      'Accounts receivable': (total('sold') - total('credited') - total('card') - total('bank') + total('cardBack') + total('bankBack')) * 100, 'Service revenue': (total('credited') - total('sold')) * 100 }
    assert.deepEqual(Object.values(expected), [92000, 114450, 5550, 60000, -272000])
    for (const [name, cents] of Object.entries(expected)) assert.equal(balances[name], cents, name)
    assert.equal(Object.values(balances).reduce((sum, n) => sum + n, 0), 0)
    const due = await view('reports/receivables?to=' + daysAgo(0))
    assert.deepEqual([due.subledger, due.agrees], [60000, true])
    assert.equal(stripe.asked.length, 3, 'each refund reached Stripe once')
    assert.deepEqual([...stripe.sessions.values()].filter(s => s.status === 'open'), [], 'no page can still take money')
    assert.doesNotMatch(JSON.stringify(trace), /@example\.test/)

    // One payout holds Ada's and Bram's payments and refunds, which Pantry's own connection already booked with their fees.
    const at = Math.floor(Date.now() / 1000), txn = (id, type, amount, fee, source) => ({ id: 'txn_out_' + id, object: 'balance_transaction', type, reporting_category: type, created: at, currency: 'usd', amount, fee, net: amount - fee, source,
      fee_details: fee ? [{ type: 'stripe_fee', amount: fee, currency: 'usd' }] : [] })
    const paid = [ada, bram].map(s => txn(s.number, 'charge', s.total, s.total * 3 / 100, { id: 'ch_' + s.number, object: 'charge', currency: 'usd', payment_intent: stripe.sessions.get(s.page).payment_intent.id, metadata: { pantry_number: s.number } }))
    const returned = [...stripe.refunds.values()].slice(0, 2).map(r => txn(r.id, 'refund', -r.amount, 0, { id: r.id, object: 'refund', charge: r.charge, payment_intent: r.payment_intent }))
    const payout = await write('payout.record', { bankAccountId: checking.id, stripe: { payout: { id: 'po_course', object: 'payout', amount: 27900, currency: 'usd', arrival_date: at, status: 'paid', livemode: true }, transactions: [...paid, ...returned] } })
    assert.deepEqual([payout.state, payout.waiting], ['booked', 0], JSON.stringify(payout))
    const moved = Object.fromEntries((await view('reports/trial-balance?to=' + daysAgo(0))).rows.map(r => [r.name, r.net]))
    const settled = { ...expected, 'Operating checking': 92000 + 27900, 'Stripe balance': 114450 - 27900 }
    for (const [name, cents] of Object.entries(settled)) assert.equal(moved[name], cents, name)
    assert.ok(!moved['Stripe payouts'], 'nothing is left in clearing')

    // After Stop nothing is accepted.
    await pair(true)
    assert.equal((await mcp('tools/call', { name: 'pantry.refund.send', arguments: { ...part, idempotency_key: 'stopped' } })).status, 401)
    assert.equal(stripe.asked.length, 3)
  } finally {
    if (process.env.PANTRY_TRACE) await writeFile(process.env.PANTRY_TRACE, JSON.stringify(trace, null, 1))
  }
}
