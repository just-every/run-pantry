import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, result } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

export async function payoutApprovals(h, adopt) {
  const policy = autonomousPolicy()
  policy.rules.unshift({ ...approvalPolicy().rules[0], id: 'post', class: 'commitment' })
  await adopt(policy)
  const events = async () => (await h.view('activity?kind=stripe-payout')).audit.filter(e => e.action === 'payout.record').reverse()
  const journal = async () => (await h.view('journal')).entries
  async function approve(pending) {
    const before = await events(), entries = await journal()
    const request = await pending()
    assert.deepEqual(await events(), before)
    assert.deepEqual(await journal(), entries)
    assert.equal((await decide(h, request, 'approve')).state, 'executed')
    return result(await pending())
  }
  return { events, journal, approve }
}

export async function payoutActivity(t) {
  const { h, ask, read, write, adopt, bank, acct, contact } = await studio(t, { legalName: 'Synthetic Studio', currency: 'EUR', taxMethod: 'accrual' })
  const customerId = await contact('customer', 'Workshop customer')
  const fees = { supplier: await contact('vendor', 'Card processor'), accountId: acct['6400'] }
  const date = '2026-07-10'
  const issue = line => ({ customerId, issueDate: date, memo: line.references[0],
    lines: [{ description: line.id, rate: line.gross, taxCode: 'exempt', accountId: acct['4000'] }] })
  // 25 × 10 + 42 + 19 less nine fees of 1 gives EUR 302. Sale 2 arrives after the transfer.
  const lines = Array.from({ length: 27 }, (_, i) => ({
    id: 'charge-' + String(i + 1).padStart(2, '0'), type: 'sale', date, references: ['workshop-' + (i + 1)],
    gross: i === 1 ? '42' : i === 26 ? '19' : '10', fee: i < 9 ? '1' : '0',
  }))
  for (const line of lines) if (line !== lines[1]) await write('invoice.issue', issue(line))
  const payout = { id: 'po_workshops', provider: 'stripe', currency: 'EUR', amount: '302', arrivalDate: '2026-07-13' }
  const body = { bankAccountId: bank.id, payout, lines, fees }

  const { events, journal, approve } = await payoutApprovals(h, adopt)
  const close = async () => (await read('close.inspect', { period: '2026-07' })).checks.find(c => c.key === 'payouts').waiting ?? []
  const record = (key, args = body) => ask('payout.record', { ...args, idempotency_key: key })

  const history = []
  async function check(receipt, { state, matched, waiting, amount, lines, changedLineWaits, entries, clearing }) {
    assert.deepEqual([receipt.state, receipt.matched, receipt.waiting, receipt.waitingAmount], [state, matched, waiting.length, amount])
    assert.deepEqual(receipt.lines.filter(l => l.status === 'waiting').map(l => ({ id: l.id, date: l.date, amount: l.gross })), waiting)
    assert.deepEqual(await close(), waiting)
    const posted = await journal()
    assert.equal(posted.length, entries)
    const balance = posted.flatMap(e => e.lines).filter(l => l.account_name === 'Stripe payouts')
      .reduce((sum, l) => sum + l.debit_cents - l.credit_cents, 0)
    assert.equal(balance, clearing)

    const audit = await events()
    assert.equal(audit.length, history.length + 1)
    assert.deepEqual(audit.slice(0, -1), history)
    const event = audit.at(-1), detail = JSON.parse(event.detail)
    assert.equal(event.subject_id, receipt.id)
    assert.deepEqual([detail.provider, detail.currency, detail.amount], ['stripe', 'EUR', receipt.id === payout.id ? 30200 : 900])
    assert.deepEqual([detail.lines, detail.changedLineWaits], [lines, changedLineWaits])
    assert.deepEqual([detail.waiting, detail.waitingAmount], [receipt.waiting, receipt.waitingAmount])
    assert.ok(detail.summary.includes(`${waiting.length} ${waiting.length === 1 ? 'line' : 'lines'} still waiting`))
    assert.ok(detail.summary.includes(`EUR ${(amount / 100).toFixed(2)}`))
    history.push(event)
  }

  const missing = [{ id: 'charge-02', date, amount: 4200 }]
  const first = await approve(() => record('unfinished'))
  await check(first, { state: 'unfinished', matched: 24, waiting: missing, amount: 4200, lines: 25, changedLineWaits: 1, entries: 50, clearing: 24000 })
  const transfer = await approve(() => record('transfer'))
  await check(transfer, { state: 'booked-with-lines-waiting', matched: 27, waiting: missing, amount: 4200, lines: 3, changedLineWaits: 0, entries: 55, clearing: -4200 })
  assert.deepEqual([transfer.amount, transfer.explained.fees], [30200, -900])
  const posted = await journal()
  assert.ok(posted.some(e => e.id === transfer.journalId && e.lines.some(l => l.account_code === '1000' && l.debit_cents === 30200)))
  await h.restart()
  assert.deepEqual(result(await record('transfer')), transfer)
  assert.deepEqual(await approve(() => record('unchanged')), { ...transfer, existing: true })
  assert.deepEqual(await events(), history)
  assert.deepEqual(await journal(), posted)
  assert.deepEqual(await close(), missing)

  await approve(() => ask('invoice.issue', { ...issue(lines[1]), idempotency_key: 'late-invoice' }))
  const done = await approve(() => record('complete'))
  await check(done, { state: 'booked', matched: 28, waiting: [], amount: 0, lines: 1, changedLineWaits: 0, entries: 57, clearing: 0 })
  assert.equal(done.journalId, transfer.journalId)
  assert.deepEqual(result(await record('transfer')), transfer)
  assert.deepEqual(result(await record('complete')), done)
  assert.deepEqual(await events(), history)

  // A second payout waits for both its sale and its monthly fee bill.
  const sale = { ...lines[0], id: 'charge-28', references: ['workshop-28'] }
  const bare = { bankAccountId: bank.id, payout: { ...payout, id: 'po_late', amount: '9' }, lines: [sale] }
  const feeWait = { id: 'fees:po_late:2026-07', date, amount: -100 }
  const both = await approve(() => record('both', bare))
  await check(both, { state: 'booked-with-lines-waiting', matched: 0, waiting: [{ id: sale.id, date, amount: 1000 }, feeWait],
    amount: 900, lines: 1, changedLineWaits: 1, entries: 58, clearing: -900 })
  await approve(() => ask('invoice.issue', { ...issue(sale), idempotency_key: 'last-invoice' }))
  const onlyFee = await approve(() => record('only-fee', bare))
  await check(onlyFee, { state: 'booked-with-lines-waiting', matched: 1, waiting: [feeWait], amount: -100, lines: 1, changedLineWaits: 0, entries: 60, clearing: 100 })
  const billed = await approve(() => record('billed', { ...bare, fees }))
  await check(billed, { state: 'booked', matched: 2, waiting: [], amount: 0, lines: 0, changedLineWaits: 0, entries: 62, clearing: 0 })
}

// July's sales and refund cancel out. The August sale alone funds the transfer.
export async function payoutCutoff(t) {
  const { h, ask, read, adopt, bank, acct, contact, sell } = await studio(t, { legalName: 'Synthetic Studio', currency: 'EUR', taxMethod: 'accrual' })
  const july = '2026-07-31', august = '2026-08-01'
  const invoice = await sell(await contact('customer', 'Workshop customer'), august, ['Workshop', '20', 'exempt'])
  const sales = Array.from({ length: 24 }, (_, i) => ({ id: 'm' + String(i + 1).padStart(2, '0'), type: 'sale', date: july, gross: '1' }))
  const lines = [...sales, { id: 'm25', type: 'refund', date: july, gross: '-24' },
    { id: 'm26', type: 'sale', date: august, gross: '20', references: [invoice.number] }]
  const payout = { id: 'po_cutoff', provider: 'stripe', currency: 'EUR', arrivalDate: '2026-08-03', amount: '20' }
  const expected = [...sales.map(({ id }) => ({ id, date: july, amount: 100 })), { id: 'm25', date: july, amount: -2400 }]
  const { events, journal, approve } = await payoutApprovals(h, adopt)
  const record = key => ask('payout.record', { bankAccountId: bank.id, payout, lines, idempotency_key: key })
  const held = async () => (await h.db.prepare(`SELECT id, event_date AS date, amount_cents AS amount FROM pt_stripe_clearing_items
    WHERE payout_id = ? AND status = 'held' ORDER BY event_date, id`).bind(payout.id).all()).results
  const check = state => state.checks.find(c => c.key === 'payouts')
  async function inspect(period, waiting) {
    const state = await read('close.inspect', { period })
    assert.equal(check(state).ok, true)
    assert.ok(!state.stops.some(s => s.check === 'payouts'))
    assert.deepEqual(check(state).waiting ?? [], waiting, period)
  }
  async function evidence(receipt, waiting, amount) {
    assert.deepEqual([receipt.waiting, receipt.waitingAmount], [waiting.length, amount])
    assert.deepEqual(receipt.lines.filter(l => l.status === 'waiting').map(l => ({ id: l.id, date: l.date, amount: l.gross })), waiting)
    assert.deepEqual(await held(), waiting)
    await inspect('2026-08', waiting)
    await inspect('2026-07', waiting)
  }

  const invoiceEntries = await journal()
  assert.equal(invoiceEntries.length, 1)
  const first = await approve(() => record('first'))
  assert.deepEqual([first.state, first.matched], ['unfinished', 0])
  assert.deepEqual(await journal(), invoiceEntries)
  await evidence(first, expected, 0)
  assert.equal(check(await read('close.inspect', { period: '2026-06' })), undefined)
  const before = await events()
  await h.restart()
  assert.deepEqual(result(await record('first')), first)
  await evidence(first, expected, 0)

  const transfer = await approve(() => record('transfer'))
  assert.deepEqual([transfer.state, transfer.matched, transfer.amount], ['booked-with-lines-waiting', 1, 2000])
  const history = await events()
  assert.deepEqual(history.slice(0, 1), before)
  assert.deepEqual(history.map(e => {
    const d = JSON.parse(e.detail)
    return [d.changedLineWaits, d.waiting, d.waitingAmount]
  }), [[25, 25, 0], [0, 25, 0]])
  const posted = await journal()
  assert.equal(posted.length, 3)
  const sale = transfer.lines.find(l => l.id === 'm26').record
  assert.equal(sale.invoiceId, invoice.id)
  assert.deepEqual(posted.slice(2), invoiceEntries)
  const posting = (entries, id) => {
    const entry = entries.find(e => e.id === id)
    assert.equal(entry.status, 'posted')
    return [entry.entry_date, ...entry.lines.map(l => [l.account_name === 'Stripe payouts' ? 'clearing' : l.account_code, l.debit_cents - l.credit_cents])]
  }
  assert.deepEqual(posting(posted, sale.journalId), [august, ['clearing', 2000], ['1200', -2000]])
  assert.deepEqual(posting(posted, transfer.journalId), [payout.arrivalDate, ['clearing', -2000], ['1000', 2000]])
  await evidence(transfer, expected, 0)
  assert.match(check(await h.view('close/2026-07')).detail, /25 payout lines wait/)

  await h.restart()
  assert.deepEqual(result(await record('transfer')), transfer)
  const continued = await approve(() => record('continue'))
  assert.deepEqual(continued, { ...transfer, existing: true })
  await evidence(continued, expected, 0)
  assert.deepEqual(await journal(), posted)

  const resolved = await approve(() => ask('payout.resolve', { lineId: 'm01', accountId: acct['4000'],
    date: '2026-08-05', reason: 'Workshop sold at the door', idempotency_key: 'settle' }))
  assert.equal(resolved.journalId, transfer.journalId)
  await h.restart()
  await evidence(resolved, expected.slice(1), -100)
  assert.deepEqual(result(await record('first')), first)
  assert.deepEqual(result(await record('transfer')), transfer)
  assert.deepEqual(result(await record('continue')), continued)
  assert.deepEqual(await events(), history)
  const after = await journal()
  assert.deepEqual(after.slice(1), posted)
  const settlement = resolved.lines.find(l => l.id === 'm01').record
  assert.deepEqual(posting(after, settlement.journalId), ['2026-08-05', ['clearing', 100], ['4000', -100]])

  // Only the July line of another mixed payout belongs in the July check.
  const extra = [{ id: 'x1', type: 'sale', date: july, gross: '2' }, { id: 'x2', type: 'sale', date: august, gross: '3' }]
  await approve(() => ask('payout.record', { bankAccountId: bank.id, payout: { ...payout, id: 'po_mixed', amount: '5' }, lines: extra, idempotency_key: 'mixed' }))
  const remaining = [...expected.slice(1), { id: 'x1', date: july, amount: 200 }]
  await inspect('2026-07', remaining)
  await inspect('2026-08', [...remaining, { id: 'x2', date: august, amount: 300 }])
}

const payoutCheck = state => state.checks.find(c => c.key === 'payouts')

// Both transfers arrive in August. July has a waiting sale but no posting.
export async function payoutOrder(t, newerFirst) {
  const { h, ask, read, adopt, bank, acct } = await studio(t, { legalName: 'Synthetic Studio', currency: 'EUR', taxMethod: 'accrual' })
  const { journal, approve } = await payoutApprovals(h, adopt)
  const july = { id: 'sale-july', date: '2026-07-31', amount: 1000 }
  const august = { id: 'sale-august', date: '2026-08-01', amount: 2000 }
  const record = ({ id, date, amount }, arrivalDate, provider = 'stripe') => () => ask('payout.record', {
    bankAccountId: bank.id, idempotency_key: id, payout: { id: 'po-' + id, provider, currency: 'EUR', arrivalDate, amount: String(amount / 100) },
    lines: [{ id, type: 'sale', date, gross: String(amount / 100) }],
  })
  const sales = [[july, '2026-08-03'], [august, '2026-08-04']], receipts = []
  for (const [line, arrival] of newerFirst ? sales.toReversed() : sales) {
    const request = record(line, arrival), receipt = await approve(request)
    receipts.push([request, receipt])
    assert.deepEqual([receipt.id, receipt.arrivalDate, receipt.amount, receipt.waitingAmount], ['po-' + line.id, arrival, line.amount, line.amount])
    assert.deepEqual(receipt.lines.map(l => [l.id, l.date, l.gross, l.status]), [[line.id, line.date, line.amount, 'waiting']])
    const entry = (await journal()).find(e => e.id === receipt.journalId)
    assert.deepEqual([entry.entry_date, entry.source_id], [arrival, receipt.id])
    assert.deepEqual(entry.lines.map(l => [l.account_name === 'Stripe payouts' ? 'clearing' : l.account_code, l.debit_cents - l.credit_cents]),
      [['clearing', -line.amount], ['1000', line.amount]])
  }
  const posted = await journal()
  assert.equal(posted.length, 2)
  await h.restart()
  assert.deepEqual(await journal(), posted)
  for (const [request, receipt] of receipts) assert.deepEqual(result(await request()), receipt)
  const inspect = async period => payoutCheck(await read('close.inspect', { period }))
  assert.deepEqual((await inspect('2026-07'))?.waiting, [july])
  assert.deepEqual((await inspect('2026-08')).waiting, [july, august])
  const native = payoutCheck(await h.view('close/2026-07'))
  assert.match(native.detail, /^Stripe payouts holds €0\.00\./)
  assert.deepEqual(native.items.map(i => [i.id, i.date, i.amount_cents]), [[july.id, july.date, july.amount]])
  assert.match(payoutCheck(await h.view('close/2026-08')).detail, /^Stripe payouts holds -€30\.00\./)

  // A later processor cannot enter July, even after the last July wait settles.
  await approve(record({ ...august, id: 'square-sale' }, '2026-08-05', 'square'))
  assert.deepEqual(payoutCheck(await h.view('close/2026-07')), native)
  await approve(() => ask('payout.resolve', { lineId: july.id, accountId: acct['4000'], date: july.date, reason: 'Door sale', idempotency_key: 'resolve' }))
  assert.match(payoutCheck(await h.view('close/2026-07')).detail, /^Stripe payouts holds €10\.00\. Every payout line is matched\.$/)
}

export async function payoutLock(t) {
  const { h, ask, read, adopt, bank } = await studio(t, { legalName: 'Synthetic Studio', currency: 'EUR', taxMethod: 'accrual', booksStart: '2026-06-30' })
  const { approve } = await payoutApprovals(h, adopt)
  const record = (id, lines) => approve(() => ask('payout.record', { bankAccountId: bank.id, idempotency_key: id,
    payout: { id, provider: 'stripe', currency: 'EUR', arrivalDate: '2026-07-03', amount: '5' }, lines }))
  const period = '2026-06', date = '2026-06-30'
  const sale = { type: 'sale', date: '2026-07-01', gross: '5' }
  await record('first', [{ ...sale, id: 'first-sale' }])
  assert.equal(payoutCheck(await h.view('close/' + period)), undefined)
  await record('mixed', [{ ...sale, id: 'second-sale' }, { ...sale, id: 'a', date }, { id: 'b', type: 'refund', date, gross: '-5' }])
  const waits = [{ id: 'a', date, amount: 500 }, { id: 'b', date, amount: -500 }]
  assert.deepEqual(payoutCheck(await read('close.inspect', { period })).waiting, waits)
  for (const task of (await h.command('close.tasks', { period })).tasks)
    await h.command('close.task', { id: task.id, revision: task.revision, done: true })
  await h.command('period.lock', { period })
  const locked = await h.view('close/' + period)
  assert.deepEqual(payoutCheck(await read('close.inspect', { period })).waiting, waits)

  await record('late', [{ ...sale, id: 'c', date }])
  await h.restart()
  assert.deepEqual(await h.view('close/' + period), locked)
  assert.deepEqual(payoutCheck(await read('close.inspect', { period: '2026-07' })).waiting, [...waits, { id: 'c', date, amount: 500 },
    { id: 'first-sale', date: sale.date, amount: 500 }, { id: 'second-sale', date: sale.date, amount: 500 }])
}
