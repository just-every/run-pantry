// Small cases where two records could stand for the same money: a billing tool's
// entry, a line in a card payout, a receipt typed by hand and Pantry's own Stripe
// connection. Each sale ends with the money and the balance a person would
// expect, whichever record came first. All companies and payments are invented.
import assert from 'node:assert/strict'
import { courseStripe } from './course-stripe.mjs'
import { studio } from './vat-quarter.mjs'

const today = () => new Date().toISOString().slice(0, 10)
const plain = n => (n / 100).toFixed(2)

/** The billing tool, the payouts and what the books say about one invoice. */
async function tools(books, currency) {
  const { h, ask, write, acct, bank } = books
  const credential = await h.command('integration.create', { name: 'Nectar', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const accounts = { income: acct['4000'], bank: bank.id, badDebts: acct['6300'] }
  const send = async (...entries) => {
    const r = await h.send('/api/pantry/integration/v1/sales-ledger', { shape: 'sales-ledger/1', source: 'nectar', startedBy: 'agent', accounts, entries }, { headers: { authorization: `Bearer ${credential.token}` } })
    assert.equal(r.status, 200, JSON.stringify(r.value))
    return r.value.results.map(x => x.code ?? x.status)
  }
  const entry = (id, kind, date, more) => ({ id, kind, date, currency, customer: { id: 'c1', name: 'Marlow School' }, ...more })
  const line = net => [{ description: 'Class', net, tax: null }]
  const bill = (id, date, total) => entry(id, 'invoice', date, { number: id, due: date, total, lines: line(total) })
  const credit = (id, invoice, date, total) => entry(id, 'credit', date, { number: id, invoice, total, lines: line(total), reason: 'Class missed' })
  const paid = (id, date, amount, reference, ...applied) => entry(id, 'payment', date, { amount, reference, applied: applied.map(([invoice, part]) => ({ invoice, amount: part })) })
  const payout = (id, arrivalDate, lines, more = {}) => ({ bankAccountId: bank.id, payout: { id, provider: 'stripe', arrivalDate, currency, amount: plain(lines.reduce((n, l) => n + l.gross - (l.fee ?? 0), 0)) },
    lines: lines.map(l => ({ ...l, gross: plain(l.gross), ...(l.fee ? { fee: plain(l.fee) } : {}) })), ...more })
  const invoice = async number => {
    const { id } = await h.db.prepare('SELECT id FROM pt_invoices WHERE number = ?').bind(number).first()
    const { n: received } = await h.db.prepare(`SELECT COALESCE(sum(p.amount_cents), 0) n FROM pt_payments p WHERE p.reversal_id IS NULL AND p.id IN (SELECT source_id FROM pt_allocations WHERE source_kind = 'payment' AND target_id = ?)`).bind(id).first()
    const { n: returned } = await h.db.prepare(`SELECT COALESCE(sum(amount_cents), 0) n FROM pt_customer_refunds WHERE status = 'succeeded' AND (invoice_id = ?1 OR source_id IN (SELECT id FROM pt_invoices WHERE credit_for = ?1))`).bind(id).first()
    return { id, received, returned, open: (await h.view('sales')).invoices.find(i => i.id === id).open_cents }
  }
  const stands = async (number, received, returned, open) => { const now = await invoice(number); assert.deepEqual([now.received, now.returned, now.open], [received, returned, open], number) }
  return { send, entry, bill, credit, paid, payout, invoice, stands, record: body => write('payout.record', body), attempt: body => ask('payout.record', { ...body, idempotency_key: 'race-' + body.payout.id }) }
}

export async function bookedOnce(t) {
  const books = await studio(t, { legalName: 'Harrow Lane Studio Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London' }), { write, bank } = books
  const { send, entry, bill, credit, paid, payout, invoice, stands, record, attempt } = await tools(books, 'GBP')
  const reasonOf = (r, id) => r.lines.find(l => l.id === id).reason

  // Half of an invoice was typed in by hand. The payout asks whether its line is that money instead of booking the other half.
  assert.deepEqual(await send(bill('A-1', '2026-07-01', 10000)), ['recorded'])
  const a = await invoice('A-1'), typed = await write('receipt.record', { invoiceId: a.id, bankAccountId: bank.id, date: '2026-07-01', amount: '50', reference: 'card' })
  const half = await record(payout('po_a', '2026-07-09', [{ id: 'txn_a1', type: 'sale', date: '2026-07-08', gross: 5000, references: ['A-1', 'pi_HarrowPayment01'] }]))
  assert.ok(reasonOf(half, 'txn_a1').includes(typed.id) && reasonOf(half, 'txn_a1').includes(a.id), reasonOf(half, 'txn_a1'))
  await stands('A-1', 5000, 0, 5000)
  assert.equal((await write('payout.resolve', { lineId: 'txn_a1', receiptId: typed.id, reason: 'The receipt typed in' })).state, 'booked')
  assert.equal((await record(payout('po_a2', '2026-07-20', [{ id: 'txn_a2', type: 'sale', date: '2026-07-18', gross: 5000, references: ['A-1', 'pi_HarrowPayment02'] }]))).state, 'booked')
  await stands('A-1', 10000, 0, 0)

  // The payout takes a refund from the credit. The tool then calls it a refund of the payment.
  assert.deepEqual(await send(bill('B-1', '2026-07-02', 10000), paid('b-p', '2026-07-03', 10000, 'pi_HarrowPayment03', ['B-1', 10000]), credit('B-C', 'B-1', '2026-07-06', 3000)), ['recorded', 'recorded', 'recorded'])
  assert.equal((await record(payout('po_b', '2026-07-10', [{ id: 'txn_b1', type: 'sale', date: '2026-07-03', gross: 10000, references: ['pi_HarrowPayment03'] }, { id: 'txn_b2', type: 'refund', date: '2026-07-07', gross: -3000, references: ['pi_HarrowPayment03'] }]))).state, 'booked')
  assert.deepEqual(await send(entry('b-r', 'refund', '2026-07-07', { of: 'b-p', invoice: 'B-1', amount: 3000, reason: 'Class missed' })), ['already'])
  await stands('B-1', 10000, 3000, 0)

  // The same without naming the invoice, which the tool may leave out.
  assert.deepEqual(await send(bill('B-2', '2026-07-02', 10000), paid('b2-p', '2026-07-03', 10000, 'pi_HarrowPayment08', ['B-2', 10000]), credit('B-C2', 'B-2', '2026-07-06', 3000)), ['recorded', 'recorded', 'recorded'])
  assert.equal((await record(payout('po_b2', '2026-07-10', [{ id: 'txn_b3', type: 'sale', date: '2026-07-03', gross: 10000, references: ['pi_HarrowPayment08'] }, { id: 'txn_b4', type: 'refund', date: '2026-07-07', gross: -3000, references: ['pi_HarrowPayment08'] }]))).state, 'booked')
  assert.deepEqual(await send(entry('b2-r', 'refund', '2026-07-07', { of: 'b2-p', amount: 3000, reason: 'Class missed' })), ['already'])
  await stands('B-2', 10000, 3000, 0)

  // The tool and the payout bring the same money at the same moment. Whoever loses is told to try again.
  assert.deepEqual(await send(bill('C-1', '2026-07-02', 10000)), ['recorded'])
  const c = paid('c-p', '2026-07-08', 5000, 'card', ['C-1', 5000]), together = payout('po_c', '2026-07-11', [{ id: 'txn_c1', type: 'sale', date: '2026-07-08', gross: 5000, references: ['C-1', 'pi_HarrowPayment04'] }])
  await Promise.all([send(c), attempt(together)])
  await send(c)
  assert.equal((await record(together)).state, 'booked')
  await stands('C-1', 5000, 0, 5000)

  // One receipt a payout booked stands for one of two equal payments, never for both.
  assert.deepEqual(await send(bill('D-1', '2026-07-02', 10000)), ['recorded'])
  assert.equal((await record(payout('po_d', '2026-07-12', [{ id: 'txn_d1', type: 'sale', date: '2026-07-08', gross: 5000, references: ['D-1', 'pi_HarrowPayment05'] }]))).state, 'booked')
  const twins = [paid('d-p1', '2026-07-07', 5000, 'card', ['D-1', 5000]), paid('d-p2', '2026-07-09', 5000, 'card', ['D-1', 5000])]
  await Promise.all(twins.map(p => send(p)))
  for (const p of twins) await send(p)
  for (const p of twins) assert.deepEqual(await send(p), ['already'])
  await stands('D-1', 10000, 0, 0)

  // One card payment for two invoices, where the payout names only the first.
  assert.deepEqual(await send(bill('E-1', '2026-07-02', 10000), credit('E-C', 'E-1', '2026-07-03', 4000), bill('E-2', '2026-07-02', 4000)), ['recorded', 'recorded', 'recorded'])
  assert.equal((await record(payout('po_e', '2026-07-13', [{ id: 'txn_e1', type: 'sale', date: '2026-07-08', gross: 10000, references: ['E-1', 'pi_HarrowPayment06'] }]))).state, 'booked')
  assert.deepEqual(await send(paid('e-p', '2026-07-08', 10000, 'pi_HarrowPayment06', ['E-1', 6000], ['E-2', 4000])), ['already'])
  await stands('E-1', 10000, 0, 0)
  await stands('E-2', 10000, 0, 0)

  // The payout filled the first invoice before its credit came. The tool hears that the second is still open, until a person applies the credit.
  assert.deepEqual(await send(bill('E-3', '2026-07-02', 10000), bill('E-4', '2026-07-02', 4000)), ['recorded', 'recorded'])
  assert.equal((await record(payout('po_e3', '2026-07-13', [{ id: 'txn_e3', type: 'sale', date: '2026-07-08', gross: 10000, references: ['E-3', 'pi_HarrowPayment09'] }]))).state, 'booked')
  const split = paid('e3-p', '2026-07-08', 10000, 'pi_HarrowPayment09', ['E-3', 6000], ['E-4', 4000])
  assert.deepEqual(await send(credit('E-C3', 'E-3', '2026-07-09', 4000), split), ['recorded', 'not_open'])
  await books.h.command('customer-credit.allocate', { creditId: (await books.h.db.prepare("SELECT id FROM pt_invoices WHERE number = 'E-C3'").first()).id, date: '2026-07-09', allocations: [{ targetId: (await invoice('E-4')).id, amount: '40' }] })
  assert.deepEqual(await send(split), ['already'])

  // Money for an invoice already given up waits for its recovery. It is not credit for the customer.
  assert.deepEqual(await send(bill('F-1', '2026-07-02', 10000), entry('f-b', 'bad_debt', '2026-07-05', { invoice: 'F-1', amount: 10000, reason: 'School closed' })), ['recorded', 'recorded'])
  const given = payout('po_f', '2026-07-14', [{ id: 'txn_f1', type: 'sale', date: '2026-07-09', gross: 10000, references: ['F-1', 'pi_HarrowPayment07'] }])
  assert.match(reasonOf(await record(given), 'txn_f1'), /given up as a bad debt.*recovery/)
  assert.deepEqual(await send(entry('f-v', 'recovery', '2026-07-09', { number: 'F-1R', invoice: 'F-1', amount: 10000 }), paid('f-p', '2026-07-09', 10000, 'pi_HarrowPayment07', ['f-v', 10000])), ['recorded', 'recorded'])
  assert.equal((await record(given)).state, 'booked')
  await stands('F-1R', 10000, 0, 0)
  await stands('F-1', 0, 0, 0)

  // A tool that sent the payment as stripe:ACCOUNT:ID sent this payment. The ID counts whole: one that only starts the same, or holds the account too, is another.
  const long = 'stripe:acct_Harrow01:pi_HarrowPayment10', early = { id: 'txn_i1', type: 'sale', date: '2026-07-20', references: ['pi_HarrowPayment10'] }
  assert.deepEqual(await send(bill('I-1', '2026-07-02', 10000), paid('i-p', '2026-07-03', 6000, long, ['I-1', 6000])), ['recorded', 'recorded'])
  const others = await record(payout('po_i0', '2026-07-21', [{ ...early, id: 'txn_i2', gross: 6000, references: ['pi_HarrowPayment1'] }, { ...early, id: 'txn_i3', gross: 6000, references: ['acct_Harrow01:pi_HarrowPayment10'] }, { ...early, id: 'txn_i4', gross: 4000 }]))
  for (const id of ['txn_i2', 'txn_i3']) assert.match(reasonOf(others, id), /^Missing: its sale/)
  assert.match(reasonOf(others, 'txn_i4'), /hold a receipt of 60\.00 for it and this line is 40\.00/)
  await stands('I-1', 6000, 0, 4000)
  assert.equal((await record(payout('po_i1', '2026-07-22', [{ ...early, gross: 6000 }]))).state, 'booked')
  await stands('I-1', 6000, 0, 4000)
}

export async function ownConnectionOnce(t) {
  const stripe = courseStripe(), books = await studio(t, { legalName: 'Alder Street Classes LLC', currency: 'USD', taxMethod: 'accrual', outbound: stripe.outbound }), { h, refused, acct, contact } = books
  await h.command('stripe.connect', { secretKey: 'synthetic-pantry-1010' })
  await contact('vendor', 'Stripe')
  const { send, entry, bill, credit, paid, payout, invoice, stands, record } = await tools(books, 'USD')
  await h.db.prepare("UPDATE pt_contacts SET email = 'school@customer.example' WHERE name = 'Marlow School'").run()
  /** The customer pays a bill of the tool on Pantry's own card page. Pantry hears of it when they come back. */
  const onCard = async number => {
    assert.deepEqual(await send(bill(number, today(), 10000)), ['recorded'])
    await h.db.prepare("UPDATE pt_contacts SET email = 'school@customer.example' WHERE name = 'Marlow School'").run()
    const { id } = await invoice(number)
    await h.command('invoice.send', { id })
    const token = (await h.view('sales')).invoices.find(i => i.id === id).link_token
    const opened = await h.send('/i/' + token + '/pay', undefined, { raw: 'method=card', headers: { 'content-type': 'application/x-www-form-urlencoded' } }), page = opened.headers.get('location').split('/').at(-1)
    stripe.pay(page)
    return { page, intent: stripe.sessions.get(page).payment_intent.id, back: () => h.send('/i/' + token + '?checkout=' + page) }
  }
  const compare = () => h.command('stripe.events-compare', {})
  const refund = (id, of, more) => entry(id, 'refund', today(), { of, amount: 3000, reason: 'Class missed', ...more })

  // The payout waits until Pantry has recorded its own payment and fee, and asks for the ID that ties them.
  const g = await onCard('G-1'), fees = { fees: { supplier: 'Stripe', accountId: acct['6400'] } }, own = references => payout('po_g', today(), [{ id: 'txn_g1', type: 'sale', date: today(), gross: 10000, fee: 300, references }], fees)
  assert.match((await refused('payout.record', own(['G-1', g.intent]))).next, /for G-1 that is not settled/)
  await g.back()
  assert.match((await refused('payout.record', own(['G-1']))).next, /payment ID/)
  assert.equal((await record(own(['G-1', g.intent]))).state, 'booked')
  const feeOf = async intent => (await h.db.prepare('SELECT sum(l.debit_cents) n FROM pt_journal_lines l WHERE l.memo = ?').bind('Stripe fee ' + intent).first()).n
  assert.deepEqual([await feeOf(g.intent), (await h.db.prepare("SELECT count(*) n FROM pt_bills").first()).n], [300, 0])
  assert.deepEqual(await send(paid('g-p', today(), 10000, g.intent, ['G-1', 10000])), ['already'])
  await stands('G-1', 10000, 0, 0)

  // Stripe tells Pantry of a refund first. The tool's credit and refund of it are the same money.
  stripe.dashboardRefund(g.page, 3000)
  assert.deepEqual(await send(credit('G-C', 'G-1', today(), 3000)), ['recorded'])
  await compare()
  await stands('G-1', 10000, 3000, 3000)
  assert.deepEqual(await send(refund('g-r', 'G-C')), ['already'])
  await stands('G-1', 10000, 3000, 0)

  // The tool sends the refund first. Stripe's own notice then finds it.
  const k = await onCard('K-1')
  await k.back()
  assert.deepEqual(await send(paid('k-p', today(), 10000, k.intent, ['K-1', 10000]), refund('k-r', 'k-p', { invoice: 'K-1' })), ['already', 'recorded'])
  stripe.dashboardRefund(k.page, 3000)
  await compare()
  await compare()
  await stands('K-1', 10000, 3000, 3000)

  // The tool sends the payment before Pantry hears of its own card page.
  const m = await onCard('M-1')
  assert.deepEqual(await send(paid('m-p', today(), 10000, m.intent, ['M-1', 10000])), ['recorded'])
  await m.back()
  await stands('M-1', 10000, 0, 0)
  const own2 = payout('po_m', today(), [{ id: 'txn_m1', type: 'sale', date: today(), gross: 10000, fee: 300, references: ['M-1', m.intent] }], fees)
  assert.equal((await record(own2)).state, 'booked')
  assert.deepEqual([await feeOf(m.intent), (await h.db.prepare("SELECT count(*) n FROM pt_bills").first()).n], [300, 0])

  // The tool refunds its credit before Stripe's notice arrives. The notice finds that refund, and nothing stays held.
  const n = await onCard('N-1')
  await n.back()
  assert.deepEqual(await send(paid('n-p', today(), 10000, n.intent, ['N-1', 10000]), credit('N-C', 'N-1', today(), 3000), refund('n-r', 'N-C')), ['already', 'recorded', 'recorded'])
  stripe.dashboardRefund(n.page, 3000)
  await compare()
  await stands('N-1', 10000, 3000, 0)
  assert.equal((await h.db.prepare("SELECT count(*) n FROM pt_stripe_events WHERE status IN ('held', 'pending')").first()).n, 0)

  // Where Pantry reads Stripe's payouts itself, money the tool put in the current account passes through the Stripe balance.
  const holds = async id => (await h.db.prepare('SELECT COALESCE(sum(l.debit_cents - l.credit_cents), 0) n FROM pt_journal_lines l JOIN pt_bank_accounts b ON b.account_id = l.account_id WHERE b.id = ?').bind(id).first()).n
  const { balance } = await h.db.prepare('SELECT bank_account_id AS balance FROM pt_stripe').first()
  await h.db.prepare('UPDATE pt_stripe SET payout_bank_account_id = ?').bind(books.bank.id).run()
  const before = [await holds(books.bank.id), await holds(balance)], since = async () => [await holds(books.bank.id) - before[0], await holds(balance) - before[1]]
  const q = await onCard('Q-1')
  assert.deepEqual(await send(paid('q-p', today(), 10000, q.intent, ['Q-1', 10000])), ['recorded'])
  await q.back()
  assert.deepEqual(await since(), [0, 9700])
  assert.deepEqual(await send(credit('Q-C', 'Q-1', today(), 3000), refund('q-r', 'Q-C')), ['recorded', 'recorded'])
  stripe.dashboardRefund(q.page, 3000)
  await compare()
  assert.deepEqual(await since(), [0, 6700])
  await stands('Q-1', 10000, 3000, 0)
}
