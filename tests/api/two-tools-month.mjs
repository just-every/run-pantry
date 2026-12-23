// One month of an invented British pottery that bills with Nectar, sells in a
// Stall shop and once by hand, with a single Stripe payout over all three. Every
// sale, fee, refund and dispute must land once, in its own month, whichever way
// and in whichever order it came. The expected figures are worked out by hand
// here, never read from Pantry.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide } from './close-routine.mjs'
import { balances, close } from './payout-months.mjs'
import { studio } from './vat-quarter.mjs'

const from = '2026-07-01', to = '2026-07-31'
const at = date => Date.parse(date + 'T10:00:00Z') / 1000
const vat = (net, amount) => ({ description: 'Pottery class', net, tax: { amount, country: 'GB', name: 'VAT', treatment: 'standard', rate: '20' } })
const entry = (id, kind, date, more) => ({ id, kind, date, currency: 'GBP', customer: { id: 'c1', name: 'Marlow School' }, ...more })
const bill = (id, number, date, net, tax) => entry(id, 'invoice', date, { number, due: date, total: net + tax, lines: [vat(net, tax)] })

const sale = (id, number, date, gross, tax) => ({ id, number, date, currency: 'GBP', payment: { provider: 'stripe', reference: 'pi_Stall' + number }, total: gross, lines: [{ kind: 'goods', description: 'Bowl', quantity: 1, gross, tax, taxRate: '20' }] })
const transaction = (id, type, date, amount, [fee, tax], source, description = null) => ({ id: 'txn_' + id, object: 'balance_transaction', type, reporting_category: { charge: 'charge', refund: 'refund', adjustment: 'dispute' }[type], created: at(date), currency: 'gbp', amount, fee, net: amount - fee, description, source,
  fee_details: fee ? [{ type: 'stripe_fee', amount: fee - tax, currency: 'gbp' }, ...(tax ? [{ type: 'tax', amount: tax, currency: 'gbp' }] : [])] : [] })
const charge = (id, date, amount, fee, intent, description) => transaction(id, 'charge', date, amount, fee, { id: 'ch_' + id, object: 'charge', currency: 'gbp', payment_intent: intent, metadata: {} }, description)

/** The month's bank file has been read by the billing tool, which sent the payments. The same file then meets them here:
 *  each transfer once, by what its line says, also beside a receipt somebody typed in first. Figures worked out by hand. */
export async function bankFileTwice(t) {
  const school = await studio(t, { legalName: 'Tarn Classes Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London' })
  const { h, ask, read, write, refused, adopt, acct, bank } = school
  await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })
  const credential = await h.command('integration.create', { name: 'Billing', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const ledger = async (path, body) => (await h.send('/api/pantry/integration/v1/sales-ledger' + path, { shape: 'sales-ledger/1', source: 'nectar', ...body }, { headers: { authorization: `Bearer ${credential.token}` } })).value
  const send = async (...entries) => (await ledger('', { startedBy: 'agent', accounts: { income: acct['4000'] }, entries })).results
  const heron = { customer: { id: 'c2', name: 'Heron House' } }, paid = (id, date, amount, reference, invoice, more) => entry(id, 'payment', date, { amount, reference, applied: [{ invoice, amount }], ...more })
  const bills = [bill('n1', 'N-1', '2026-07-02', 10000, 2000), bill('n2', 'N-2', '2026-07-02', 5000, 1000), { ...bill('n3', 'N-3', '2026-07-02', 5000, 1000), ...heron }, bill('n4', 'N-4', '2026-07-10', 10000, 2000)]
  const byHand = paid('p1', '2026-07-03', 12000, 'MARLOW SCHOOL N-1', 'n1'), others = [paid('p2', '2026-07-06', 6000, 'MARLOW SCHOOL N-2', 'n2'), paid('p3', '2026-07-07', 6000, 'N-3', 'n3', heron)]
  await send(...bills)
  const invoiceId = await h.db.prepare("SELECT id FROM pt_invoices WHERE number = 'N-1'").first('id')
  await write('receipt.record', { invoiceId, bankAccountId: bank.id, date: '2026-07-03', amount: '120', reference: 'transfer' })
  // Nobody can tell yet whether the typed receipt is this payment, so it is asked about and not booked beside it.
  const [unsure, ...sent] = await send(byHand, ...others)
  assert.deepEqual([unsure.code, ...sent.map(r => r.status)], ['maybe_recorded', 'recorded', 'recorded'])

  const rows = ['03/07/2026,MARLOW SCHOOL N-1,,120.00,120.00', '06/07/2026,MARLOW SCHOOL N-2,,60.00,180.00', '07/07/2026,FP 88213 R KEMP,,60.00,240.00', '14/07/2026,BANK CHARGES,5.00,,235.00']
  const file = (...lines) => ['Date,Description,Paid out,Paid in,Balance', ...lines].join('\r\n')
  const july = { bankAccountId: bank.id, fileName: 'july.csv', confirmLast4: '1234', start: from, end: to, opening: '0', closing: '235.00', content: file(...rows) }
  // A heading Pantry does not know is named, so an agent can put it right without guessing.
  const unread = await refused('statement.import', { ...july, content: july.content.replace('Description', 'Wording') })
  assert.deepEqual([unread.code, /Description, Details, Payee/.test(unread.next)], ['invalid_record', true])
  // The ledger account's ID is not the bank's, and wrong digits are somebody else's statement. Each refusal says which it was.
  const [wrongId, wrongDigits] = [await refused('statement.import', { ...july, bankAccountId: acct['1000'] }), await refused('statement.import', { ...july, confirmLast4: '4321' })]
  assert.deepEqual([/an ID from banks/.test(wrongId.next), /last four digits/.test(wrongDigits.next)], [true, true])
  // This bank heads the column Details, as banks in New Zealand do.
  july.content = july.content.replace('Description', 'Details')
  const { id: statementId } = await write('statement.import', july)
  const matched = () => h.db.prepare('SELECT count(*) n FROM pt_match_bank_lines WHERE active = 1').first('n')
  await adopt(autonomousPolicy(), { paused: true })
  assert.equal((await refused('match.record', { statementId })).code, 'agents_paused')
  await adopt(approvalPolicy())
  const whole = { statementId, idempotency_key: 'whole-statement' }, held = await ask('match.record', whole)
  assert.equal(await matched(), 0)
  assert.equal((await decide(h, held, 'approve')).state, 'executed')
  await adopt(autonomousPolicy())
  const once = (await ask('match.record', whole)).value.result.structuredContent
  assert.deepEqual([once.matched.map(m => [m.date, m.amount]), once.more], [[['2026-07-03', 12000], ['2026-07-06', 6000]], 0])
  // The same amount is recorded for Heron House, but the line names somebody else. It waits with that payment beside it.
  assert.deepEqual(once.waiting.map(w => [w.date, w.amount, w.candidates?.length ?? 0]), [['2026-07-07', 6000, 1], ['2026-07-14', -500, 0]])
  assert.equal((await send(byHand))[0].status, 'already', 'the typed receipt is on the line this payment names')

  // The tools agree on every sale, and the check still says that the books and the bank do not: nobody entered the charge.
  const compare = () => ledger('/check', { from, to, figures: { customersOwe: 12000, customersOweBefore: 0 }, entries: [...bills, byHand, ...others] })
  const early = await compare(), before = (await read('close.inspect', { period: '2026-07' })).bank
  assert.ok(early.bank, JSON.stringify(early))
  assert.deepEqual([early.agrees, early.bank.agrees, early.bank.accounts.map(a => [a.difference, a.linesNotInBooks])], [true, false, [[-500, { count: 2, amount: 5500 }]]], JSON.stringify(early))
  assert.deepEqual([before.agrees, /5\.00 more than the bank/.test(before.message)], [false, true], before.message)

  // The owner says who R Kemp is, and what the charge was.
  const [kemp, charge] = once.waiting
  await write('match.record', { bankLineIds: [kemp.bankLineId], journalLineIds: [kemp.candidates[0].journalLineId] })
  await write('match.record', { bankLineIds: [charge.bankLineId], create: [{ type: 'fee', accountId: acct['6400'], amount: '5' }] })
  assert.deepEqual([(await write('match.record', { statementId })).waitingCount, (await write('statement.import', july)).duplicate], [0, true])
  // Billed 360.00 with 60.00 of VAT, 240.00 received, 5.00 charged.
  const books = { 1000: 23500, 1200: 12000, 4000: -30000, 2200: -6000, 6400: 500 }
  assert.deepEqual(await balances(h, to), books)
  const check = await compare()
  assert.deepEqual([check.agrees, check.bank.agrees, check.differences], [true, true, []], JSON.stringify(check))
  await close(school, statementId)

  // The next file starts in the locked July. The refusal says to give the open days alone. Then two files overlap in August.
  const n4 = '03/08/2026,MARLOW SCHOOL N-4,,120.00,355.00', next = { ...july, start: '2026-08-01', opening: '235.00' }
  const closed = await refused('statement.import', { ...next, start: '2026-07-07', end: '2026-08-14', opening: '180.00', closing: '355.00', content: file(...rows.slice(2), n4) })
  assert.deepEqual([closed.code, /only the open days/.test(closed.next)], ['period_locked', true])
  // The Worker has just started, and nobody opened a page yet. 03/08/2026 is still the third of August in these books.
  await h.restart()
  const half = await write('statement.import', { ...next, end: '2026-08-14', closing: '355.00', content: file(n4) })
  assert.equal(half.added, 1)
  // The file was loaded here before the billing tool read it. The line pays that tool's bill, so the answer sends the agent there.
  const [first] = (await write('match.record', { statementId: half.id })).waiting
  assert.match(first.next, /Give it this same file.*Do not enter the payment here/)
  // The billing tool could not say which bill this one pays. The bookkeeper applies the payment once, and only for what it holds.
  assert.equal((await send(paid('p4', '2026-08-03', 12000, 'MARLOW SCHOOL N-4', 'n4', { applied: [] })))[0].status, 'recorded')
  const stop = (await read('close.inspect', { period: '2026-08' })).stops.find(s => s.check === 'unapplied')
  assert.match(stop.how, /pantry\.credit\.apply/)
  const apply = { kind: 'customer', creditId: stop.items[0].id, targetId: await h.db.prepare("SELECT id FROM pt_invoices WHERE number = 'N-4'").first('id'), date: '2026-08-03', amount: '120' }
  assert.equal((await refused('credit.apply', { ...apply, amount: '120.01' })).code, 'invalid_record')
  assert.deepEqual(await write('credit.apply', apply), { id: apply.creditId, appliedTo: apply.targetId, applied: 12000, remaining: 0 })
  assert.match((await refused('credit.apply', apply)).next, /already (be )?applied/)
  assert.equal((await read('close.inspect', { period: '2026-08' })).stops.some(s => s.check === 'unapplied'), false)
  const second = await write('statement.import', { ...next, end: '2026-08-31', closing: '350.00', content: file(n4, '20/08/2026,BANK CHARGES,5.00,,350.00') })
  assert.equal(second.added, 1)
  const august = await write('match.record', { statementId: second.id })
  assert.deepEqual([august.matched.map(m => m.date), august.waitingCount], [['2026-08-03'], 1])
  assert.deepEqual(await balances(h, to), books)
  assert.deepEqual(await balances(h, '2026-08-31'), { 1000: 35500, 4000: -30000, 2200: -6000, 6400: 500 })

  // The bank's download always starts on the 1st. The half month is signed off first, then the whole month from the same first day.
  await write('match.record', { bankLineIds: [august.waiting[0].bankLineId], journalLineIds: [], create: [{ type: 'fee', accountId: acct['6400'], amount: '5' }] })
  await write('reconciliation.complete', { statementId: half.id })
  await write('statement.correct', { id: second.id, opening: '234.00', closing: '349.00', reason: 'Typed from the paper statement' })
  assert.deepEqual((await h.view('reconciliation/' + second.id)).blockers.map(b => [b.kind, b.amount]), [['opening', -100], ['difference', -100]])
  await write('statement.correct', { id: second.id, opening: '235.00', closing: '350.00', reason: 'The bank shows 235.00 on 1 August' })
  await write('reconciliation.complete', { statementId: second.id })
  const kept = await h.view('reconciliation/' + half.id)
  assert.deepEqual([kept.completed.closing_cents, kept.lines.map(l => l.amount_cents)], [35500, [12000]])

  // Nothing moved after 20 August. The same lines up to the end of September cover those days, and only once.
  const bankWaits = async period => (await read('close.inspect', { period })).stops.some(s => s.check === 'bank')
  assert.equal(await bankWaits('2026-09'), true)
  const quiet = { ...next, end: '2026-09-30', closing: '350.00', content: file(n4, '20/08/2026,BANK CHARGES,5.00,,350.00') }, still = await write('statement.import', quiet)
  assert.deepEqual([still.duplicate, still.added, still.id === second.id], [false, 0, false])
  assert.deepEqual(await write('statement.import', quiet), { id: still.id, duplicate: true, added: 0 })
  assert.equal((await write('statement.import', { ...quiet, end: '2026-08-31' })).id, second.id)
  await write('reconciliation.complete', { statementId: still.id })
  assert.equal(await bankWaits('2026-09'), false)
  // A month in which nothing moved at all downloads as a header alone.
  const empty = { ...next, start: '2026-10-01', end: '2026-10-31', opening: '350.00', closing: '350.00', content: file() }
  await refused('statement.import', { ...empty, closing: '340.00' })
  const october = await write('statement.import', empty), november = await write('statement.import', { ...empty, start: '2026-11-01', end: '2026-11-30' })
  assert.notEqual(october.id, november.id)
  for (const { id } of [october, november]) await write('reconciliation.complete', { statementId: id })
  assert.equal(await bankWaits('2026-11'), false)

  // Money of August is put against its bill in September. August's list still has the bill open, and says it was paid.
  const later = [bill('n5', 'N-5', '2026-08-10', 5000, 1000), entry('p5', 'payment', '2026-08-25', { amount: 6000, reference: 'MARLOW SCHOOL', applied: [] }),
    entry('a5', 'application', '2026-09-02', { of: 'p5', applied: [{ invoice: 'n5', amount: 4500 }] })]
  assert.deepEqual((await send(...later)).map(r => r.status), ['recorded', 'recorded', 'recorded'])
  const owed = await school.read('receivables.aging', { asOf: '2026-08-31' }), [n5] = owed.invoices
  assert.deepEqual([n5.number, n5.open, owed.unappliedPayments, owed.paidAndAppliedLater.invoices], ['N-5', 6000, 6000, [{ invoiceId: n5.invoiceId, amount: 4500 }]])
  assert.match(owed.paidAndAppliedLater.next, /do not chase/)
  // On the day it was applied nothing is left to say.
  const since = await school.read('receivables.aging', { asOf: '2026-09-02' })
  assert.deepEqual([since.invoices[0].open, since.paidAndAppliedLater], [1500, undefined])
}

export async function twoToolsMonth(t) {
  const pottery = await studio(t, { legalName: 'Tarn Pottery Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London' })
  const { h, read, write, refused, acct, bank, contact, sell } = pottery
  const code = (await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })).id
  await contact('vendor', 'Stripe')
  const shoppers = await contact('customer', 'Stall shoppers'), walkIn = await contact('customer', 'Ferry Hotel')

  const credential = await h.command('integration.create', { name: 'Nectar', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const ledger = async (path, body) => {
    const r = await h.send('/api/pantry/integration/v1/sales-ledger' + path, { shape: 'sales-ledger/1', source: 'nectar', ...body }, { headers: { authorization: `Bearer ${credential.token}` } })
    assert.equal(r.status, 200, JSON.stringify(r.value))
    return r.value
  }
  const send = async (...entries) => (await ledger('', { startedBy: 'agent', accounts: { income: acct['4000'] }, entries })).results.map(r => r.code ?? r.status)

  // Nectar sent its first payment to the current account, then a refund. Its second payment comes late.
  const first = [bill('n1', 'N-1', '2026-07-02', 10000, 2000), entry('p1', 'payment', '2026-07-03', { amount: 12000, reference: 'pi_NectarPayment01', applied: [{ invoice: 'n1', amount: 12000 }] }),
    bill('n2', 'N-2', '2026-07-06', 20000, 4000),
    entry('k1', 'credit', '2026-07-08', { number: 'N-C1', invoice: 'n1', total: 2400, lines: [vat(2000, 400)], reason: 'One class missed' }), entry('r1', 'refund', '2026-07-09', { of: 'k1', amount: 2400, reason: 'One class missed' })]
  assert.deepEqual(await send(...first), first.map(() => 'recorded'))
  // Nectar sends and chases its own bills, so nobody is told to send one again. The shop's own invoice is another matter.
  await h.command('sending.save', { revision: (await h.view('invoicing')).sending.revision, remindersOn: true, reminderDays: '7', timeZone: 'Europe/London' })
  const hotel = await sell(walkIn, '2026-07-05', ['Mugs', '40', code]), { reminders } = await read('receivables.aging', { asOf: to })
  assert.deepEqual([reminders.on, reminders.notSent], [true, [hotel.id]])
  const late = entry('p2', 'payment', '2026-07-07', { amount: 24000, reference: 'pi_NectarPayment02', applied: [{ invoice: 'n2', amount: 24000 }] })

  const page = { customerId: shoppers, accounts: { goods: acct['4000'] }, sales: { format: 'rer-sales/1', unit: 'minor', seller: 'stall', refunds: [], leftOut: [], next: null,
    sales: [sale('5a000000-0000-4000-8000-000000000001', 'S-1', '2026-07-04', 6000, 1000), sale('5a000000-0000-4000-8000-000000000002', 'S-2', '2026-07-08', 3600, 600)] } }
  assert.equal((await write('sales.record', page)).recorded.length, 2)

  // Someone typed the hotel's card payment into the current account.
  const typed = await write('receipt.record', { invoiceId: hotel.id, bankAccountId: bank.id, date: '2026-07-05', amount: '48', reference: 'card' })

  // Sales 504.00, a refund of 24.00, disputes of 36.00 on the shop's sale and 240.00 on Nectar's second bill, and fees of 30.26 with 1.71 of VAT inside.
  const transactions = [charge('n1', '2026-07-03', 12000, [246, 41], 'pi_NectarPayment01'), charge('n2', '2026-07-07', 24000, [492, 82], 'pi_NectarPayment02', 'Invoice N-2'), charge('s1', '2026-07-04', 6000, [120, 20], 'pi_StallS-1'), charge('s2', '2026-07-08', 3600, [72, 12], 'pi_StallS-2'),
    charge('h1', '2026-07-05', 4800, [96, 16], 'pi_HotelPayment01', 'Payment for ' + hotel.number),
    transaction('r1', 'refund', '2026-07-09', -2400, [0, 0], { id: 're_NectarRefund01', object: 'refund', charge: 'ch_n1', payment_intent: 'pi_NectarPayment01' }),
    transaction('d1', 'adjustment', '2026-07-12', -3600, [2000, 0], { id: 'dp_1', object: 'dispute', charge: 'ch_s2', payment_intent: 'pi_StallS-2' }),
    transaction('d2', 'adjustment', '2026-07-12', -24000, [0, 0], { id: 'dp_2', object: 'dispute', charge: 'ch_n2', payment_intent: 'pi_NectarPayment02' }, 'Dispute on Invoice N-2')]
  const payout = { bankAccountId: bank.id, fees: { supplier: 'stripe', accountId: acct['6400'], taxCode: code }, stripe: { payout: { id: 'po_1', object: 'payout', amount: 17374, currency: 'gbp', arrival_date: at('2026-07-13'), status: 'paid', livemode: true }, transactions } }
  const booked = await write('payout.record', payout), lineOf = id => booked.lines.find(l => l.id === 'txn_' + id)
  assert.deepEqual([booked.state, booked.explained], ['booked-with-lines-waiting', { sales: 50400, refunds: -2400, disputes: -27600, other: 0, fees: -3026 }])
  assert.deepEqual(booked.lines.filter(l => l.status === 'waiting').map(l => l.id), ['txn_h1'])
  assert.ok(lineOf('h1').reason.includes(typed.id), lineOf('h1').reason)
  assert.equal((await write('payout.resolve', { lineId: 'txn_h1', receiptId: typed.id, reason: 'The receipt typed in on the day' })).state, 'booked')
  assert.equal((await write('payout.record', payout)).existing, true)
  assert.equal((await write('sales.record', page)).existing.length, 2)

  // A later bill is paid by transfer. The clearing account the payout opened is not mistaken for the bank, and neither is a card sale the payout carried:
  // the van costs what the hotel paid by card, and the school pays its first bill again by transfer and gets that back.
  const third = [bill('n3', 'N-3', '2026-07-10', 5000, 1000), entry('p3', 'payment', '2026-07-14', { amount: 6000, reference: 'N-3', applied: [{ invoice: 'n3', amount: 6000 }] })]
  assert.deepEqual(await send(...third), ['recorded', 'recorded'])

  const { id: statementId } = await write('statement.import', { bankAccountId: bank.id, fileName: 'july.csv', confirmLast4: '1234', start: from, end: to, opening: '0', closing: '185.74',
    content: 'Date,Description,Amount\n2026-07-06,MARLOW SCHOOL,120.00\n2026-07-08,TARN VAN HIRE,-48.00\n2026-07-13,STRIPE PAYOUT,173.74\n2026-07-14,MARLOW SCHOOL,60.00\n2026-07-15,MARLOW SCHOOL PAID TWICE,-120.00\n' })
  await write('payout.record', payout)
  const whole = await write('match.record', { statementId }), [again, van, back] = whole.waiting
  assert.deepEqual([whole.matched.map(m => m.amount), whole.waiting.map(w => [w.amount, w.candidates?.length ?? 0])], [[17374, 6000], [[12000, 0], [-4800, 0], [-12000, 0]]], JSON.stringify(whole))
  const unpaid = await read('costs.inspect', { from, to })
  assert.deepEqual([unpaid.notCosts?.some(l => l.bankLineId === van.bankLineId) ?? false, unpaid.enteredNotOnStatement], [false, undefined], JSON.stringify(unpaid))
  await write('costs.record', { costs: [{ bankLineId: van.bankLineId, accountId: acct['6200'] }] })
  // The billing tool sends the second payment and its return. Each meets its own line.
  const twice = [entry('p4', 'payment', '2026-07-06', { amount: 12000, reference: 'MARLOW SCHOOL', applied: [] }), entry('r4', 'refund', '2026-07-15', { of: 'p4', amount: 12000, reason: 'Paid twice' })]
  assert.deepEqual(await send(...twice), ['recorded', 'recorded'])
  const rest = await write('match.record', { statementId })
  assert.deepEqual([rest.matched.map(m => m.bankLineId), rest.waiting.map(w => [w.bankLineId, w.candidates?.length])], [[again.bankLineId], [[back.bankLineId, 1]]], JSON.stringify(rest))
  await write('match.record', { bankLineIds: [back.bankLineId], journalLineIds: [rest.waiting[0].candidates[0].journalLineId] })

  // By hand. Sales 100 - 20 + 200 + 50 + 50 + 30 + 40 = 450.00. VAT 90.00 on them less 1.71 on fees.
  // The bank holds the payout and the transfer less the van, 276.00 is disputed and nobody owes anything.
  const july = { 1000: 18574, 'Disputed payments': 27600, 4000: -45000, 2200: -8829, 6200: 4800, 6400: 2855 }
  assert.deepEqual(await balances(h, to), july)
  await close(pottery, statementId)

  // July is locked. The late payment is the receipt the payout already booked, and both sides agree.
  assert.deepEqual(await send(late), ['already'])
  const entries = [...first, late, ...third, ...twice], check = await ledger('/check', { from, to, figures: { customersOwe: 0, customersOweBefore: 0 }, entries })
  assert.deepEqual([check.agrees, check.differences], [true, []], JSON.stringify(check))
  assert.deepEqual([check.figures.taxOnSales.tool, check.figures.sales.tool, check.figures.money.tool], [6600, 33000, 39600])

  // The dispute is lost in August. The credit and the money land there, and July stays as it was closed.
  const lost = (await read('investigation.inspect', { period: '2026-07', asOf: to })).sales.find(s => s.number === 'S-2')
  assert.equal((await refused('credit.issue', { invoiceId: lost.id, date: '2026-07-30', reason: 'Dispute lost', lines: [{ description: 'Bowl', rate: '30', accountId: acct['4000'], taxCode: code }] })).code, 'period_locked')
  const credit = await write('credit.issue', { invoiceId: lost.id, date: '2026-08-10', reason: 'Dispute lost', lines: [{ description: 'Bowl', rate: '30', accountId: acct['4000'], taxCode: code }] })
  await write('payout.resolve', { lineId: 'txn_d1', creditId: credit.id, date: '2026-08-10', reason: 'Dispute lost' })
  // Nectar's own bill is taken back in Nectar, which sends the refund of its payment and then the credit. Naming that credit settles the dispute, on the refund's day.
  assert.deepEqual(await send(entry('r2', 'refund', '2026-08-12', { of: 'p2', invoice: 'n2', amount: 24000, reason: 'Dispute lost' }), entry('k2', 'credit', '2026-08-12', { number: 'N-C2', invoice: 'n2', total: 24000, lines: [vat(20000, 4000)], reason: 'Dispute lost' })), ['recorded', 'recorded'])
  const taken = await h.db.prepare("SELECT id FROM pt_invoices WHERE number = 'N-C2'").first('id')
  const settled = await write('payout.resolve', { lineId: 'txn_d2', creditId: taken, reason: 'Dispute lost' })
  assert.deepEqual(settled.lines.filter(l => l.type === 'dispute').map(l => l.dispute), ['closed', 'closed'], JSON.stringify(settled.lines))
  assert.deepEqual(await balances(h, to), july)
  assert.deepEqual(await balances(h, '2026-08-12'), { 1000: 18574, 4000: -22000, 2200: -4229, 6200: 4800, 6400: 2855 })
}
