// A month of card payouts for two invented companies outside the US, kept by a
// signed bookkeeper with only the tools: an Australian shop that sells on Stall
// with GST, and an Irish course seller who bills from Pantry with VAT. Every
// expected figure is worked out by hand here, never read from Pantry.
import assert from 'node:assert/strict'
import { paymentProof } from './payout-payment-proof.mjs'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, error } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

const from = '2026-07-01', to = '2026-07-31', period = '2026-07'
const cents = n => (n / 100).toFixed(2)
const lineOf = (r, id) => r.lines.find(l => l.id === id)

export async function balances(h, asOf) {
  const { results } = await h.db.prepare(`SELECT a.code, a.name, sum(l.debit_cents - l.credit_cents) n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
    WHERE e.entry_date <= ? GROUP BY a.id HAVING n <> 0`).bind(asOf).all()
  return Object.fromEntries(results.map(r => [+r.code < 2000 && !['1000', '1200'].includes(r.code) ? r.name : r.code, r.n]))
}

/** Reconciles the bank and locks the month with the tools alone. */
export async function close({ read, write }, statementId) {
  assert.deepEqual((await read('statement.inspect', { id: statementId })).lines.filter(l => !l.match_id && !l.matched).map(l => l.amount_cents), [])
  await write('reconciliation.complete', { statementId })
  await write('close.prepare', { period })
  const inspected = await read('close.inspect', { period })
  for (const task of inspected.tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked the balances' })
  await write('period.lock', { period })
  return inspected
}

// Prices include GST. Post is a line of its own.
const kinds = {
  A: { fee: [165, 15], lines: [['goods', 'Linen towel', 5500, 500], ['shipping', 'Standard post', 1100, 100]] },
  B: { fee: [88, 8], lines: [['goods', 'Soap', 2495, 227], ['shipping', 'Standard post', 995, 90]] },
  C: { fee: [220, 20], lines: [['goods', 'Wool blanket', 11000, 1000]] },
}
const orders = [['A', 1], ['B', 2], ['C', 3], ['C', 6], ['B', 7], ['A', 9], ['A', 10], ['A', 14], ['C', 16], ['B', 17], ['A', 22], ['B', 23], ['C', 24], ['A', 29], ['B', 31]]
const day = n => '2026-07-' + String(n).padStart(2, '0')
const gross = kind => kinds[kind].lines.reduce((n, l) => n + l[2], 0)
const number = n => `0a1b2c3d-0000-4${String(n).padStart(3, '0')}`
const intent = n => 'pi_3StallOrder' + String(n).padStart(4, '0')

/** Stall's own answer to stall.sales.export. Its last five sales were made before the shop recorded tax. */
function stallExport() {
  const lines = (kind, known) => kinds[kind].lines.map(([type, description, amount, tax]) => ({ kind: type, description, quantity: 1, gross: amount, tax: known ? tax : null, taxRate: known ? '10' : null }))
  const sale = ([kind, d], i) => ({ id: number(i + 1) + '-8000-000000000000', number: number(i + 1), date: day(d), currency: 'AUD', payment: { provider: 'stripe', reference: intent(i + 1) }, lines: lines(kind, i < 10), total: gross(kind) })
  return { format: 'rer-sales/1', unit: 'minor', seller: 'stall', period: { from, to, timeZone: 'Australia/Sydney' }, sales: orders.map(sale),
    refunds: [{ id: 'ffe95c5f-315f-4ea6-9d06-a5498c59c823', number: 'R-ffe95c5f-315f-4ea6', saleId: number(4) + '-8000-000000000000', saleNumber: number(4), date: day(15), currency: 'AUD',
      payment: { provider: 'stripe', reference: 're_3StallRefund0001' }, reason: 'items', lines: lines('C', true), total: 11000 }],
    leftOut: [{ kind: 'sale', id: 'test-order', reason: 'Test payment. It moved no money.' }], next: null }
}

const at = date => Date.parse(date + 'T02:00:00Z') / 1000
const transaction = (id, type, date, amount, [fee, tax] = [0, 0], source = null, description = null) => ({ id: 'txn_' + id, object: 'balance_transaction', type, reporting_category: { charge: 'charge', refund: 'refund', adjustment: amount < 0 ? 'dispute' : 'dispute_reversal', stripe_fee: 'fee' }[type], created: at(date), available_on: at(date),
  currency: 'aud', amount, fee, net: amount - fee, description, source, fee_details: fee ? [{ type: 'stripe_fee', amount: fee - tax, currency: 'aud' }, ...(tax ? [{ type: 'tax', amount: tax, currency: 'aud' }] : [])] : [] })
const charge = n => transaction('sale' + n, 'charge', day(orders[n - 1][1]), gross(orders[n - 1][0]), kinds[orders[n - 1][0]].fee, { id: 'ch_' + n, object: 'charge', currency: 'aud', payment_intent: intent(n), metadata: {} })
const payout = (id, arrives, amount, transactions, extra = {}) => ({ payout: { id: 'po_' + id, object: 'payout', amount, currency: 'aud', arrival_date: Date.parse(arrives + 'T00:00:00Z') / 1000, status: 'paid', livemode: true, ...extra },
  transactions: [...transactions, transaction('out' + id, 'payout', arrives, -amount)] })

export async function shopPayoutMonth(t) {
  const shop = await studio(t, { legalName: 'Wattle Home Pty Ltd', currency: 'AUD', taxMethod: 'accrual', timeZone: 'Australia/Sydney' })
  const { h, company, pair, adopt, ask, read, write, refused, acct, bank, contact } = shop
  const gst = (await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' })).id
  const shoppers = await contact('customer', 'Stall shoppers'), shipping = (await write('account.record', { code: '4050', name: 'Postage charged', type: 'income' })).id
  await contact('vendor', 'Stripe')

  // Stall's page goes in as it is. A second copy records nothing more.
  const sales = stallExport(), page = { customerId: shoppers, sales, accounts: { goods: acct['4000'], shipping } }
  const partly = await write('sales.record', { ...page, sales: { ...sales, sales: sales.sales.slice(9, 11), refunds: [] } })
  assert.deepEqual([partly.recorded.length, partly.refused.length], [1, 1])
  assert.match(partly.refused[0].reason, /taxCodes\.other/)
  const recorded = await write('sales.record', { ...page, taxCodes: { other: gst } })
  assert.deepEqual([recorded.recorded.length, recorded.existing.length, recorded.refused], [15, 1, []])
  const again = await write('sales.record', { ...page, taxCodes: { other: gst } })
  assert.deepEqual([again.recorded.length, again.existing.length], [0, 16])
  const foreign = await write('sales.record', { ...page, taxCodes: { other: gst }, sales: { ...sales, refunds: [], sales: [{ ...sales.sales[0], number: 'NZ-1', currency: 'NZD' }] } })
  assert.match(foreign.refused[0].reason, /NZD.*AUD.*never adds/)

  const dispute = (id, date, amount, fee) => transaction(id, 'adjustment', date, amount, fee, { id: 'dp_1', object: 'dispute', charge: 'ch_5', payment_intent: intent(5) })
  const payouts = [
    // 210.90 of sales less 4.73.
    payout('1', '2026-07-06', 20617, [charge(1), charge(2), charge(3)]),
    // A damage charge nobody invoiced: 188.90 less 4.18.
    payout('2', '2026-07-10', 18472, [charge(4), charge(5), transaction('damage', 'charge', day(8), 4400, [110, 10], { id: 'ch_d', object: 'charge', currency: 'aud', payment_intent: 'pi_3DamageCharge001', metadata: {} }, 'Damage charge')]),
    // 132.00 less 3.30 and 16.75 of terminal fees with 1.52 GST inside.
    payout('3', '2026-07-14', 11195, [charge(6), charge(7), { ...transaction('terminal', 'stripe_fee', day(10), 0, [1675, 152], null, 'Terminal fees') }]),
    // The refund is larger than the day's sales, so the bank pays: 66.00 - 1.65 - 110.00.
    payout('4', '2026-07-17', -4565, [charge(8), transaction('refund', 'refund', day(15), -11000, undefined, { id: 're_3StallRefund0001', object: 'refund', charge: 'ch_4', payment_intent: intent(4) })]),
    // 144.90 less 3.08, a dispute of 34.90 and its 25.00 fee, which carries no GST.
    payout('5', '2026-07-21', 8192, [charge(9), charge(10), dispute('opened', day(18), -3490, [2500, 0])]),
    // 210.90 less 4.73 and the 34.90 back.
    payout('6', '2026-07-28', 24107, [charge(11), charge(12), charge(13), dispute('won', day(25), 3490)]),
    // Two months: 100.90 less 2.53 in July, and 2.20 of terminal fees in August.
    payout('7', '2026-08-04', 9617, [charge(14), charge(15), transaction('august', 'stripe_fee', '2026-08-01', 0, [220, 20], null, 'Terminal fees')]),
  ]
  const fees = { supplier: 'stripe', accountId: acct['6400'], taxCode: gst }, send = (n, extra) => ({ bankAccountId: bank.id, stripe: payouts[n - 1], fees, ...extra })

  // A payout that could not be booked is refused by name and leaves nothing behind.
  const entries = () => h.db.prepare('SELECT count(*) n FROM pt_journal_entries').first('n'), before = await entries()
  const altered = change => ({ ...send(1), stripe: { ...payouts[0], payout: { ...payouts[0].payout, ...change } } })
  assert.equal((await refused('payout.record', altered({ livemode: false }))).code, 'test_payout')
  assert.equal((await refused('payout.record', altered({ amount: 20618 }))).code, 'payout_does_not_add_up')
  assert.equal((await refused('payout.record', altered({ status: 'in_transit' }))).code, 'payout_not_paid')
  assert.equal((await refused('payout.record', { bankAccountId: bank.id, fees, payout: { id: 'po_nz', provider: 'stripe', arrivalDate: '2026-07-06', currency: 'NZD', amount: '10' }, lines: [{ id: 'x', type: 'sale', date: '2026-07-05', gross: '10' }] })).code, 'other_currency')
  assert.equal(await entries(), before)

  // The bank's own lines are there first for all but the last payout.
  const { id: statementId } = await write('statement.import', { bankAccountId: bank.id, fileName: 'july.csv', confirmLast4: '1234', start: from, end: to, opening: '0', closing: '780.18',
    content: 'Date,Description,Amount\n' + payouts.slice(0, 6).map((p, i) => `${['2026-07-06', '2026-07-10', '2026-07-14', '2026-07-17', '2026-07-21', '2026-07-28'][i]},STRIPE PAYOUT,${cents(p.payout.amount)}`).join('\n') + '\n' })

  // The owner's approval, Pause of a class, a narrower grant and Stop hold for this tool as for any other.
  await adopt(approvalPolicy())
  const held = await ask('payout.record', { ...send(1), idempotency_key: 'payout-1' })
  assert.equal(await entries(), before)
  // The owner reads whose invoice each line settles, and who bills the fees.
  const { approval } = (await h.send('/agents/api/approvals/' + error(held).approval.id, undefined, { cookie: h.owner })).value
  // A continuation starts with an ellipsis. Keep each charge's facts together across the wrap.
  const facts = approval.summary.items.join('\n').replaceAll('\n…', '').split('\n')
  const expectFact = (...values) => {
    const matches = facts.filter(item => values.every(value => item.includes(value)))
    assert.equal(matches.length, 1, `Expected one approval item with ${values.join(', ')}`)
    return matches[0]
  }
  assert.equal(facts.filter(item => item.includes('txn_')).length, 3)
  for (const [n, amount] of [[1, '66.00'], [2, '34.90'], [3, '110.00']]) {
    const sale = expectFact(`AUD ${amount}`, 'Stall shoppers')
    const fields = sale.match(/[\w-]+/g)
    for (const id of [`txn_sale${n}`, intent(n), number(n)]) assert.ok(fields.includes(id), `${id} missing from ${sale}`)
  }
  expectFact('Stripe', '6400 Bank fees')
  expectFact('-4.73', '206.17')
  assert.equal((await decide(h, held, 'approve')).state, 'executed')
  const first = (await ask('payout.record', { ...send(1), idempotency_key: 'payout-1' })).value.result.structuredContent
  assert.deepEqual([first.state, first.matched, first.waiting, first.explained], ['booked', 4, 0, { sales: 21090, refunds: 0, disputes: 0, other: 0, fees: -473 }])
  assert.ok(first.bankMatch)
  assert.equal(lineOf(first, 'txn_sale1').record.invoice, number(1))
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: 'commitment', do: 'blocked' }, ...autonomousPolicy().rules] })
  assert.equal((await refused('payout.record', send(2))).code, 'policy_blocked')
  await adopt(autonomousPolicy())
  assert.equal((await ask('payout.record', { ...send(2), idempotency_key: 'narrow' }, await accessToken(company, { scope: 'receipts:record' }))).status, 403)

  // A lost answer: the same key and a new key both give the first booking back.
  const booked = await entries()
  assert.deepEqual((await ask('payout.record', { ...send(1), idempotency_key: 'payout-1' })).value.result.structuredContent, first)
  assert.equal((await write('payout.record', send(1))).existing, true)
  assert.equal(await entries(), booked)

  // The damage charge waits by name. Everything else in its payout is booked.
  const second = await write('payout.record', send(2)), damage = lineOf(second, 'txn_damage')
  assert.deepEqual([second.state, second.matched, second.waiting, second.waitingAmount, damage.status], ['booked-with-lines-waiting', 3, 1, 4400, 'waiting'])
  assert.match(damage.reason, /Missing: its sale.*pi_3DamageCharge001/)
  for (const n of [3, 4, 5]) assert.equal((await write('payout.record', send(n))).state, 'booked', 'payout ' + n)
  assert.equal((await balances(h, to))['Disputed payments'], 3490)
  const sixth = await write('payout.record', send(6))
  assert.equal(sixth.explained.disputes, 3490)
  assert.equal((await write('payout.record', send(7))).state, 'booked')
  assert.equal(lineOf(await write('payout.record', send(5)), 'txn_opened').dispute, 'closed')

  // By hand for July. Goods 813.40 less 100.00 refunded, post 105.25. GST on sales 91.85 - 10.00.
  // Fees 65.95 with 3.72 of GST inside. Clearing holds 98.37 for the August payout less the 44.00 that waits.
  assert.deepEqual(await balances(h, to), { 1000: 78018, 'Stripe payouts': 5437, 4000: -71340, 4050: -10525, 2200: -7813, 6400: 6223 })
  const owed = await read('tax.inspect', { from, to })
  assert.deepEqual([owed.taxOnSales, owed.taxOnPurchases, owed.owed, owed.ledger.ties], [8185, 372, 7813, true])
  const inspected = await close(shop, statementId), check = inspected.checks.find(c => c.key === 'payouts')
  assert.deepEqual([check.ok, check.waiting.map(i => i.id)], [true, ['txn_damage']])

  // In August the damage is invoiced. The line settles in the open month and July stays as it was closed.
  const late = await write('invoice.issue', { customerId: shoppers, issueDate: '2026-08-05', lines: [{ description: 'Damage', rate: '40', accountId: acct['4000'], taxCode: gst }] })
  const settled = await write('payout.resolve', { lineId: 'txn_damage', invoiceId: late.id, date: '2026-08-05', reason: 'Damage to a loaned blanket' })
  assert.deepEqual([settled.state, lineOf(settled, 'txn_damage').bookedOn], ['booked', '2026-08-05'])
  assert.equal((await write('payout.resolve', { lineId: 'txn_damage', invoiceId: late.id, reason: 'Again' })).existing, true)
  // Nothing is left in clearing once the seventh payout has landed: every cent is explained.
  assert.equal((await balances(h, '2026-08-31'))['Stripe payouts'], undefined)
  assert.equal((await balances(h, to))['Stripe payouts'], 5437)
  await shopRefunds(shop, shoppers)
  await refundEvidence(shop, shoppers)
  await paymentProof(shop, shoppers)
  await pair(true)
  assert.equal((await ask('payout.record', { ...send(1), idempotency_key: 'stopped' })).status, 401)
}

// Equal refunds of two sales to the same customer must keep their own credit and parent.
async function shopRefunds({ write, refused, acct, bank }, customerId) {
  const date = '2026-08-11'
  const item = (id, number, reference, total) => ({ id, number, date, currency: 'AUD', total, payment: { provider: 'stripe', reference },
    lines: [{ kind: 'goods', description: 'Towels', quantity: 1, gross: total, tax: total / 11, taxRate: '10' }] })
  const a = item('Order 01', 'A-01', 'pi_first', 4400), b = item('Order 02', 'A-02', 'pi_second', 4400)
  const back = (sale, n) => ({ ...item('return ' + n, 'R-' + n, 're_return' + n, 1100), saleNumber: sale.number, saleId: sale.id })
  const first = back(a, 1), second = back(b, 2)
  const record = (sales, refunds) => write('sales.record', { customerId, accounts: { goods: acct['4000'] },
    sales: { format: 'rer-sales/1', unit: 'minor', seller: 'Towel Shop', sales, refunds } })
  const saved = await record([a, b], [first, second, { ...back(a, 3), saleId: b.id }])
  assert.deepEqual(saved.refused.map(r => r.number), ['R-3'])
  assert.deepEqual((await record([a], [first])).existing.map(r => r.id), [saved.recorded[0].id, saved.recorded[2].id])
  assert.equal((await record([{ ...a, id: 'Order' }], [{ ...first, saleId: 'Order' }, back(b, 1)])).refused.length, 3)
  assert.equal((await record([], [{ ...back(a, 3), payment: null, reason: 'payment re_return3' }])).refused.length, 1)

  const refund = (id, ...references) => ({ id, type: 'refund', date, gross: '-11.00', references })
  const payout = { bankAccountId: bank.id, payout: { id: 'po_towels', provider: 'stripe', arrivalDate: date, currency: 'AUD', amount: '44.00' },
    lines: [a, b].map(s => ({ id: 'charge_' + s.number, type: 'sale', date, gross: '44.00', references: [s.payment.reference] })).concat(
      refund('exact', 're_return1', 'pi_first'), refund('crossed', 're_return2', ' pi_first '),
      refund('late', 're_return3', 'pi_first'), refund('unknown')) }
  const booked = await write('payout.record', payout)
  assert.deepEqual([booked.matched, booked.waiting], [3, 3])
  const exact = lineOf(booked, 'exact').record
  assert.deepEqual([exact.invoiceId, exact.creditId], [saved.recorded[0].id, saved.recorded[2].id])
  const choose = (lineId, creditId) => ({ lineId, creditId, reason: 'Check the original order' })
  for (const id of ['crossed', 'unknown', 'late']) {
    assert.equal((await refused('payout.resolve', choose(id, saved.recorded[3].id))).code, 'books_conflict')
  }
  const credit = (await record([], [back(a, 3)])).recorded[0]
  const settled = await write('payout.resolve', choose('late', credit.id))
  const linked = lineOf(settled, 'late').record
  assert.deepEqual([linked.invoiceId, linked.creditId, settled.journalId], [saved.recorded[0].id, credit.id, booked.journalId])
  assert.equal((await write('payout.record', payout)).existing, true)
}

// The recorded payments, everything a waiting line named, the refund ID and the seller decide, also after a restart.
async function refundEvidence({ h, write, refused, acct, bank }, customerId) {
  const date = '2026-08-12', from = (account, id) => `stripe:${account}:${id}`
  const item = (number, reference, total) => ({ id: 'id ' + number, number, date, currency: 'AUD', total, payment: reference ? { provider: 'stripe', reference } : null,
    lines: [{ kind: 'goods', description: 'Towels', quantity: 1, gross: total, tax: total / 11, taxRate: '10' }] })
  const back = (sale, number, reference) => ({ ...item(number, reference, 1100), saleNumber: sale.number, saleId: sale.id })
  const record = async (seller, sales, refunds) => (await write('sales.record', { customerId, accounts: { goods: acct['4000'] }, sales: { format: 'rer-sales/1', unit: 'minor', seller, sales, refunds } })).recorded.map(r => r.id)
  const line = (id, type, amount, ...references) => ({ id, type, date, gross: cents(amount), references })
  const payout = (id, ...lines) => ({ bankAccountId: bank.id, payout: { id, provider: 'stripe', arrivalDate: date, currency: 'AUD', amount: cents(lines.reduce((n, l) => n + Math.round(l.gross * 100), 0)) }, lines })
  const send = async (...args) => { const r = await write('payout.record', payout(...args)); return id => lineOf(r, id) }
  const choose = (tool, lineId, creditId) => tool('payout.resolve', { lineId, creditId, reason: 'Check the original order' })

  // The shop named no payment. The recorded one is not the refund's, in the same payout and in the next.
  const unnamed = item('E-01', null, 4400), [, crossed] = await record('Towel Shop', [unnamed], [back(unnamed, 'E-R1', 're_crossed1'), back(unnamed, 'E-R2', 're_crossed2'), back(unnamed, 'E-R3', 're_paid3')])
  const paid = await send('po_paid', line('paid', 'sale', 4400, 'E-01', 'pi_Alpha001'), line('crossed1', 'refund', -1100, 're_crossed1', 'pi_Bravo002'), line('right', 'refund', -1100, 're_paid3', 'pi_Alpha001'))
  assert.deepEqual([paid('crossed1').status, paid('right').record?.credit], ['waiting', 'E-R3'])
  assert.equal((await send('po_later', line('crossed2', 'refund', -1100, 're_crossed2', 'pi_Bravo002')))('crossed2').status, 'waiting')
  assert.equal((await choose(refused, 'crossed1', crossed)).code, 'books_conflict')

  // A line that named one invoice never settles another's credit, by choice or by a retry that leaves the invoice out.
  const [a, b] = [item('E-02', 'pi_evidence2', 2200), item('E-03', 'pi_evidence3', 2200)], sales = [line('two', 'sale', 2200, 'pi_evidence2'), line('three', 'sale', 2200, 'pi_evidence3')]
  await record('Towel Shop', [a, b], [])
  const named = (...references) => send('po_named', ...sales, line('named', 'refund', -1100, 're_named', ...references))
  assert.match((await named('E-02'))('named').reason, /E-02/)
  const [other] = await record('Towel Shop', [], [back(b, 'E-R4', 're_named')])
  await h.restart()
  assert.equal((await choose(refused, 'named', other)).code, 'books_conflict')
  assert.equal((await named())('named').status, 'waiting')

  // Half of a refund, twice under one ID, uses its credit once. Another refund of the same payment keeps its own.
  const [whole, own] = await record('Towel Shop', [], [back(a, 'E-R5', 're_half'), back(a, 'E-R6', 're_other')])
  for (const n of [1, 2]) await send('po_half' + n, line('half' + n, 'refund', -550, 're_half', 'pi_evidence2'))
  assert.equal(lineOf(await choose(write, 'half1', whole), 'half1').record.creditId, whole)
  assert.equal((await choose(refused, 'half2', whole)).code, 'books_conflict')
  assert.equal((await send('po_other', line('other', 'refund', -1100, 're_other', 'pi_evidence2')))('other').record.creditId, own)

  // Two sellers share a refund ID. The one that names its account settles, and the bare one waits.
  const [one, two] = [item('E-04', from('acct_A', 'pi_seller'), 2200), item('E-05', 'pi_bare5', 2200)]
  const [, credit] = await record('Shop A', [one], [back(one, 'E-R7', from('acct_A', 're_shared'))])
  await record('Shop B', [two], [back(two, 'E-R8', 're_shared')])
  const shared = await send('po_shared', line('four', 'sale', 2200, 'E-04', from('acct_A', 'pi_seller')), line('five', 'sale', 2200, 'pi_bare5'),
    line('proven', 'refund', -1100, from('acct_A', 're_shared'), from('acct_A', 'pi_seller')), line('bare', 'refund', -1100, 're_shared'))
  assert.deepEqual([shared('proven').record?.creditId, shared('bare').status], [credit, 'waiting'])

  // Neither a Stripe refund from before the books start nor an imported order alone can be cleared to an account.
  const review = await send('po_review', { ...line('prior', 'refund', -1100, 're_prior'), date: '2026-05-29' }, line('order', 'refund', -1100, 'E-02'))
  for (const lineId of ['prior', 'order']) {
    assert.equal(review(lineId).status, 'waiting')
    assert.equal((await refused('payout.resolve', { lineId, accountId: acct['4000'], reason: 'No verified credit' })).code, 'books_conflict')
  }
}

/** Stripe's itemised payout reconciliation report, with the columns it exports. */
const report = (...rows) => ['automatic_payout_id,automatic_payout_effective_at,balance_transaction_id,created,reporting_category,currency,gross,fee,net,description,charge_id,payment_intent_id,customer_facing_amount,customer_facing_currency',
  ...rows.map(([payoutId, arrives, id, date, category, amount, fee, description, paid, of = id]) => [payoutId, arrives, id, date + ' 09:15:00', category, 'eur', cents(amount), cents(fee), cents(amount - fee), description, 'ch_' + of, 'pi_3Course' + of, paid ?? cents(amount), paid ? 'gbp' : 'eur'].join(','))].join('\n') + '\n'

export async function coursePayoutMonth(t) {
  const seller = await studio(t, { legalName: 'Shannon Courses Ltd', currency: 'EUR', taxMethod: 'accrual', timeZone: 'Europe/Dublin' })
  const { h, read, write, refused, acct, bank, contact, sell } = seller
  const vat = (await write('tax.code.record', { name: 'VAT 23%', country: 'IE', taxName: 'VAT', treatment: 'standard', rate: '23' })).id
  const student = await contact('customer', 'Aoife Student'), exchange = (await write('account.record', { code: '6950', name: 'Exchange differences', type: 'expense' })).id
  const [one, two, abroad, three, four] = [await sell(student, day(2), ['Course', '100', vat]), await sell(student, day(5), ['Course', '200', vat]), await sell(student, day(12), ['Course', '100', vat]), await sell(student, day(20), ['Workbook', '50', vat]), await sell(student, day(30), ['Course', '100', vat])]
  const five = await sell(student, '2026-08-02', ['Course', '100', vat])
  const file = report(
    ['po_1', '2026-07-08', 'txn_1', day(2), 'charge', 12300, 210, `Payment for ${one.number}`], ['po_1', '2026-07-08', 'txn_2', day(5), 'charge', 24600, 394, `Payment for ${two.number}`],
    // The student paid in pounds. Stripe settled 120.40 for an invoice of 123.00.
    ['po_2', '2026-07-16', 'txn_3', day(12), 'charge', 12040, 226, `Payment for ${abroad.number}`, '104.20'],
    // 61.50 - 1.18 - 246.00 - 20.00, so the bank pays 205.68. Stripe names the disputed sale only by the payment the first payout booked.
    ['po_3', '2026-07-23', 'txn_4', day(20), 'charge', 6150, 118, `Payment for ${three.number}`], ['po_3', '2026-07-23', 'txn_5', day(21), 'dispute', -24600, 2000, 'Chargeback withdrawal', undefined, 'txn_2'],
    ['po_4', '2026-08-04', 'txn_6', day(30), 'charge', 12300, 210, `Payment for ${four.number}`], ['po_4', '2026-08-04', 'txn_7', '2026-08-02', 'charge', 12300, 210, `Payment for ${five.number}`])
  const send = (id, arrivalDate, amount) => ({ bankAccountId: bank.id, payout: { id, provider: 'stripe', arrivalDate, currency: 'EUR', amount }, file, fees: { supplier: 'Stripe', accountId: acct['6400'] } })

  // Without the supplier the fees wait and the sales do not. The same payout finishes them later.
  const { fees: _, ...bare } = send('po_1', '2026-07-08', '362.96')
  const partial = await write('payout.record', bare)
  assert.deepEqual([partial.state, partial.waitingAmount], ['booked-with-lines-waiting', -604])
  // A processor nobody added yet is a supplier to add, not one to reactivate.
  const unknown = await refused('payout.record', send('po_1', '2026-07-08', '362.96'))
  assert.equal(unknown.code, 'supplier_unavailable')
  assert.match(unknown.next, /Add a new supplier with pantry\.contact\.record/)
  // One the owner retired is not a new one: adding it again would make two.
  const stripeId = await contact('vendor', 'Stripe')
  const active = async on => h.command('contact.save', { id: stripeId, kind: 'vendor', revision: (await h.db.prepare('SELECT revision FROM pt_contacts WHERE id = ?').bind(stripeId).first()).revision, active: on })
  await active(false)
  const retired = await refused('payout.record', send('po_1', '2026-07-08', '362.96'))
  assert.deepEqual([retired.code, retired.next.startsWith('Ask the owner to reactivate this contact.')], ['books_conflict', true])
  await active(true)
  const whole = await write('payout.record', send('po_1', '2026-07-08', '362.96'))
  assert.deepEqual([whole.state, whole.explained.fees], ['booked', -604])
  // A receipt taken back leaves its line waiting, and the payout books it again once.
  const { paymentId } = lineOf(whole, 'txn_1').record
  await write('receipt.reverse', { paymentId, date: day(8), reason: 'Checking the entry' })
  assert.equal(lineOf(await write('payout.record', send('po_1', '2026-07-08', '362.96')), 'txn_1').status, 'matched')

  const pounds = lineOf(await write('payout.record', send('po_2', '2026-07-16', '118.14')), 'txn_3')
  assert.match(pounds.reason, /123\.00 open and this settled as 120\.40.*GBP 104\.20.*exchange/)
  assert.equal((await refused('payout.resolve', { lineId: 'txn_3', invoiceId: three.id, reason: 'Wrong one' })).code, 'books_conflict')
  const inPounds = { lineId: 'txn_3', invoiceId: abroad.id, accountId: exchange, reason: 'Paid in pounds' }
  // Giving up more than the owner's write-off limit is the owner's decision, and the answer says how to go on.
  const large = await sell(student, day(12), ['Course for a school', '500', vat]), tooMuch = await refused('payout.resolve', { ...inPounds, invoiceId: large.id })
  assert.equal(tooMuch.code, 'books_conflict')
  assert.match(tooMuch.next, /without accountId/)
  await h.command('invoice.void', { id: large.id, revision: await h.db.prepare('SELECT revision FROM pt_invoices WHERE id = ?').bind(large.id).first('revision'), date: day(12), reason: 'The school did not come' })
  const settled = await write('payout.resolve', inPounds)
  assert.equal(settled.state, 'booked')
  // Taken back and settled again, the exchange cost of 2.60 is still in the books once.
  await write('receipt.reverse', { paymentId: lineOf(settled, 'txn_3').record.paymentId, date: day(13), reason: 'Checking the entry' })
  assert.equal((await write('payout.resolve', inPounds)).state, 'booked')

  // The dispute is lost. The credit gives the VAT back and the disputed money settles it.
  const opened = await write('payout.record', send('po_3', '2026-07-23', '-205.68'))
  assert.equal(lineOf(opened, 'txn_5').dispute, 'open')
  await write('journal.reverse', { id: lineOf(opened, 'txn_5').record.journalId, date: day(22), memo: 'Checking the entry' })
  const third = await write('payout.record', send('po_3', '2026-07-23', '-205.68'))
  assert.equal(lineOf(third, 'txn_5').dispute, 'open')
  // Other dates would put the fees in another month and bill them twice.
  assert.equal((await refused('payout.record', { ...send('po_1', '2026-07-08', '362.96'), file: file.replaceAll(day(2), '2026-06-30') })).code, 'books_conflict')
  const credit = await write('credit.issue', { invoiceId: two.id, date: day(28), reason: 'Dispute lost', lines: [{ description: 'Course', rate: '200', accountId: acct['4000'], taxCode: vat }] })
  const lost = await write('payout.resolve', { lineId: 'txn_5', creditId: credit.id, date: day(28), reason: 'The bank decided for the student' })
  assert.equal(lineOf(lost, 'txn_5').dispute, 'closed')

  // The statement comes last here. Its lines find the payouts already in the books.
  const { id: statementId } = await write('statement.import', { bankAccountId: bank.id, fileName: 'july.csv', confirmLast4: '1234', start: from, end: to, opening: '0', closing: '275.42',
    content: 'Date,Description,Amount\n2026-07-08,STRIPE,362.96\n2026-07-16,STRIPE,118.14\n2026-07-23,STRIPE,-205.68\n' })
  const statement = await read('statement.inspect', { id: statementId })
  for (const line of statement.lines.filter(l => !l.match_id && !l.matched)) await write('match.record', { bankLineIds: [line.id], journalLineIds: [statement.postings.find(p => p.amount === line.amount_cents).id] })

  // By hand: sales 550.00 less 200.00 credited, VAT 126.50 - 46.00, fees 6.04 + 2.26 + 21.18, and invoice four still open.
  const july = { 1000: 27542, 1200: 12300, 4000: -35000, 2200: -8050, 6400: 2948, 6950: 260 }
  assert.deepEqual(await balances(h, to), july)
  assert.equal((await read('tax.inspect', { from, to })).owed, 8050)
  await close(seller, statementId)

  // The payout over two months arrives after July is locked. Its July sale is booked in August.
  const fourth = await write('payout.record', send('po_4', '2026-08-04', '241.80'))
  assert.deepEqual([fourth.state, lineOf(fourth, 'txn_6').bookedOn, lineOf(fourth, 'txn_7').bookedOn], ['booked', '2026-08-04', undefined])
  assert.deepEqual([fourth.bookedAfterTheirMonth.lines, fourth.bookedAfterTheirMonth.months], [1, '2026-07'])
  assert.match(fourth.bookedAfterTheirMonth.next, /before you lock the one before it/)
  assert.deepEqual(await balances(h, to), july)
  assert.deepEqual(await balances(h, '2026-08-31'), { 1000: 51722, 4000: -45000, 2200: -10350, 6400: 3368, 6950: 260 })

  // A line for a cancelled invoice waits alone. A dispute without its sale is settled to an account once, however often it is sent.
  const cancelled = await sell(student, '2026-08-05', ['Course', '100', vat])
  await h.command('invoice.void', { id: cancelled.id, revision: await h.db.prepare('SELECT revision FROM pt_invoices WHERE id = ?').bind(cancelled.id).first('revision'), date: '2026-08-06', reason: 'The course was cancelled' })
  const fifth = await write('payout.record', { bankAccountId: bank.id, payout: { id: 'po_5', provider: 'stripe', arrivalDate: '2026-08-10', currency: 'EUR', amount: '88.10' },
    lines: [{ id: 'txn_8', type: 'sale', date: '2026-08-05', gross: '123.00', references: [cancelled.number] }, { id: 'txn_9', type: 'dispute', date: '2026-08-07', gross: '-34.90', references: ['pi_3CourseUnknown1'] }] })
  assert.deepEqual([fifth.state, fifth.waiting], ['booked-with-lines-waiting', 2])
  const writeOff = { lineId: 'txn_9', accountId: exchange, reason: 'The owner accepts the loss' }
  assert.deepEqual([(await write('payout.resolve', writeOff)).existing, (await write('payout.resolve', writeOff)).existing], [false, true])
  assert.deepEqual(await balances(h, '2026-08-31'), { 'Stripe payouts': -12300, 1000: 60532, 4000: -45000, 2200: -10350, 6400: 3368, 6950: 3750 })
  const refund = { id: 'r-1', number: 'R-1', saleNumber: cancelled.number, date: '2026-08-08', currency: 'EUR', total: 12300, lines: [{ kind: 'goods', description: 'Course', quantity: 1, gross: 12300, tax: 2300, taxRate: '23' }] }
  const page = await write('sales.record', { customerId: student, accounts: { goods: acct['4000'] }, sales: { format: 'rer-sales/1', unit: 'minor', seller: 'courses', sales: [], refunds: [refund] } })
  assert.match(page.refused[0].reason, /is void in the books/)

  // August has to be locked while a 50.00 card sale without an invoice is on its way. The guide's two entries show it, and the payout books it once.
  const clearing = (await read('books.inspect')).accounts.find(a => a.name === 'Stripe payouts').id
  const onItsWay = await write('journal.record', { date: '2026-08-31', memo: 'Card sales on their way', lines: [{ accountId: clearing, debit: '50' }, { accountId: acct['4000'], credit: '50' }] })
  await write('journal.reverse', { id: onItsWay.id, date: '2026-09-01', memo: 'The payout books them' })
  await h.db.prepare("INSERT INTO pt_periods (id,start_date,end_date,status,revision) VALUES ('2026-08','2026-08-01','2026-08-31','locked','locked') ON CONFLICT (id) DO UPDATE SET status = 'locked'").run()
  const sixth = { bankAccountId: bank.id, payout: { id: 'po_6', provider: 'stripe', arrivalDate: '2026-09-03', currency: 'EUR', amount: '50.00' }, lines: [{ id: 'txn_10', type: 'sale', date: '2026-08-31', gross: '50.00', references: ['pi_3CourseUnknown2'] }] }
  await write('payout.record', sixth)
  await write('payout.resolve', { lineId: 'txn_10', accountId: acct['4000'], reason: 'A course sold by payment link' })
  // Only a lock is blamed for the later day.
  assert.equal((await write('payout.record', sixth)).bookedAfterTheirMonth.months, '2026-08')
  await h.db.prepare("UPDATE pt_periods SET status = 'open' WHERE id = '2026-08'").run()
  assert.equal((await write('payout.record', sixth)).bookedAfterTheirMonth, undefined)
  const august = { 'Stripe payouts': -7300, 1000: 60532, 4000: -50000, 2200: -10350, 6400: 3368, 6950: 3750 }
  assert.deepEqual([await balances(h, '2026-08-31'), await balances(h, '2026-09-30')], [august, { ...august, 'Stripe payouts': -12300, 1000: 65532 }])
}
