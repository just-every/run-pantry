import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, result } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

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

  const policy = autonomousPolicy()
  policy.rules.unshift({ ...approvalPolicy().rules[0], id: 'post', class: 'commitment' })
  await adopt(policy)
  const events = async () => (await h.view('activity?kind=stripe-payout')).audit.filter(e => e.action === 'payout.record').reverse()
  const journal = async () => (await h.view('journal')).entries
  const close = async () => (await read('close.inspect', { period: '2026-07' })).checks.find(c => c.key === 'payouts').waiting ?? []
  const record = (key, args = body) => ask('payout.record', { ...args, idempotency_key: key })
  async function approve(pending) {
    const before = await events(), entries = await journal()
    const request = await pending()
    assert.deepEqual(await events(), before)
    assert.deepEqual(await journal(), entries)
    assert.equal((await decide(h, request, 'approve')).state, 'executed')
    return result(await pending())
  }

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
