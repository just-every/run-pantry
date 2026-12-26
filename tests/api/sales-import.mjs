import assert from 'node:assert/strict'
import { approvalPolicy, decide, result } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

const date = '2026-07-15'
function order(number, id, reference, count = 1) {
  const lines = Array.from({ length: count }, () => ({ kind: 'goods', description: 'Print', quantity: 1, gross: 100, tax: null, taxRate: null }))
  return { number, id, date, currency: 'AUD', lines, total: 100 * count, payment: { provider: 'stripe', reference } }
}

async function shop(t) {
  const book = await studio(t, { entry: t.entry, legalName: 'Synthetic print shop', currency: 'AUD', taxMethod: 'accrual' })
  const { acct, contact, write, read } = book
  const customerId = await contact('customer', 'Print buyers')
  const page = (sales, refunds = [], seller = 'prints') => ({
    customerId, accounts: { goods: acct['4000'] }, taxCodes: { other: 'exempt' },
    sales: { format: 'rer-sales/1', unit: 'minor', seller, sales, refunds },
  })
  const send = (...args) => write('sales.record', page(...args))
  async function balances(cents) {
    const report = await read('balances.inspect', { asOf: date })
    assert.equal(report.balanced, true)
    assert.deepEqual(report.accounts.filter(a => a.balance).map(a => [a.code, a.balance]), cents ? [['1200', cents], ['4000', -cents]] : [])
  }
  return { ...book, customerId, page, send, balances }
}

const counts = r => [r.recorded.length, r.existing.length, r.refused.length, r.remaining]

export async function shopRepeat(t) {
  const { h, send, balances } = await shop(t)
  const sale = order('S25', 'order 25', 'pi_25')
  const first = await send([sale])
  assert.deepEqual(counts(first), [1, 0, 0, 0])
  await h.restart()
  const replay = await send([sale])
  const collision = await send([order('S25', 'order', 'pi_other')])
  await balances(100)
  assert.deepEqual([counts(replay), counts(collision)], [[0, 1, 0, 0], [0, 0, 1, 0]])
  assert.equal(replay.existing[0].id, first.recorded[0].id)
  assert.equal(await h.db.prepare('SELECT memo FROM pt_invoices WHERE id=?').bind(first.recorded[0].id).first('memo'), 'prints sale order 25 · payment pi_25')
  assert.deepEqual([first.recorded[0].sourceId, replay.existing[0].sourceId, collision.refused[0].sourceId], ['order 25', 'order 25', 'order'])
  assert.equal(collision.refused[0].paymentReference, 'pi_other')
  const conflicts = await send([{ ...sale, number: 'S26' }, { ...sale, payment: null }, order('S25', sale.id, 'pi_other')])
  assert.deepEqual(counts(conflicts), [0, 0, 3, 0])
  assert.match(conflicts.refused[0].reason, /another number/)
  assert.match(conflicts.refused[1].reason, /payment reference/)
  assert.match(conflicts.refused[2].reason, /payment reference/)
  await balances(100)
}

export async function shopContinuation(t) {
  const { h, ask, adopt, page, send, balances } = await shop(t)
  const prior = order('S25', 'order 25', 'pi_25', 8)
  await send([prior])
  const sales = Array.from({ length: 24 }, (_, i) => order('S' + (i + 1), 'order-' + (i + 1), 'pi_' + (i + 1), 8))
  sales.push(order('S25', 'order', 'pi_other', 8))
  await adopt(approvalPolicy())
  const approve = async key => {
    const call = () => ask('sales.record', { ...page(sales), idempotency_key: key })
    const held = await call()
    assert.equal((await decide(h, held, 'approve')).state, 'executed')
    const receipt = result(await call())
    assert.deepEqual(result(await call()), receipt)
    return receipt
  }
  const first = await approve('first')
  assert.ok(first.remaining > 0)
  assert.deepEqual(counts(first), [25 - first.remaining, 0, 0, first.remaining])
  await h.restart()
  const next = await approve('continue')
  await adopt()
  await balances(20000)
  assert.deepEqual(counts(next), [first.remaining - 1, first.recorded.length, 1, 0])
  assert.equal(next.refused[0].number, 'S25')
  assert.equal(next.refused[0].sourceId, 'order')
  assert.equal(first.total.sales + next.total.sales, 19200)
  // Only a corrected file with the missing sale under its own number completes.
  const corrected = [...sales.slice(0, 24), { ...sales[24], number: 'S26' }]
  const last = await send(corrected)
  assert.deepEqual(counts(last), [1, 24, 0, 0])
  assert.equal(last.total.sales, 800)
  assert.deepEqual(counts(await send(corrected)), [0, 25, 0, 0])
  await balances(20800)
}

export async function shopMemos(t) {
  const { h, send, balances, write, customerId, acct } = await shop(t)
  const a = order('A', 'order · payment pi_25', null)
  const b = order('A', 'order', 'pi_25')
  const first = await send([a, b, a])
  assert.deepEqual(counts(first), [1, 1, 1, 0])
  assert.equal(first.refused[0].sourceId, b.id)
  await h.restart()
  assert.deepEqual(counts(await send([a, b])), [0, 1, 1, 0])
  const c = order('C', '文 sale 25', 'pi_26')
  assert.deepEqual(counts(await send([c], [], 'summer sale stall')), [1, 0, 0, 0])
  assert.deepEqual(counts(await send([c], [], 'summer sale stall')), [0, 1, 0, 0])
  assert.deepEqual(counts(await send([{ ...c, id: 'stall sale ' + c.id }], [], 'summer')), [0, 0, 1, 0])
  const manual = await write('invoice.issue', { customerId, issueDate: date, memo: 'prints sale order · payment pi_25',
    lines: [{ description: 'Print', rate: '1', accountId: acct['4000'], taxCode: 'exempt' }] })
  const lookalike = await send([{ ...b, number: manual.number }], [{ ...order('R', 'return', null), saleNumber: manual.number, saleId: b.id }])
  assert.deepEqual(counts(lookalike), [0, 0, 2, 0])
  assert.match(lookalike.refused[0].reason, /Cannot verify/)
  await balances(300)
}

export async function shopCredits(t) {
  const { h, send, balances } = await shop(t)
  const a = order('A', 'order 25', 'pi_25'), b = order('B', 'order', 'pi_26')
  const credit = { ...order('R', 'return 25', 're_25'), saleNumber: 'A', saleId: a.id, reason: 'Wrong size' }
  const wrong = { ...credit, saleId: b.id }
  const first = await send([a, b], [wrong, credit, credit])
  assert.deepEqual(counts(first), [3, 1, 1, 0])
  assert.match(first.refused[0].reason, /saleId/)
  assert.deepEqual(first.total, { sales: 200, refunds: 100 })
  const id = first.recorded[2].id
  assert.equal(first.existing[0].id, id)
  assert.deepEqual([first.recorded[2].saleId, first.refused[0].saleId], [a.id, b.id])
  await h.restart()
  // The repeat still fits after the full credit has used up the sale.
  const other = { ...credit, saleId: b.id, saleNumber: 'B' }
  const again = await send([], [credit, wrong, other, { ...credit, id: 'return' },
    { ...credit, payment: { reference: 're_other' } }, { ...credit, number: 'R2', id: 'another' }])
  assert.deepEqual(counts(again), [0, 1, 5, 0])
  assert.equal(again.existing[0].id, id)
  assert.deepEqual(again.refused.map(r => r.sourceId), [credit.id, credit.id, 'return', credit.id, 'another'])
  assert.match(again.refused[0].reason, /saleId/)
  assert.match(again.refused[1].reason, /does not credit/)
  assert.match(again.refused[3].reason, /payment reference/)
  assert.match(again.refused[4].reason, /has left/)
  assert.deepEqual(await h.db.prepare('SELECT credit_for, memo FROM pt_invoices WHERE id=?').bind(id).first(),
    { credit_for: first.recorded[0].id, memo: 'prints refund return 25 · payment re_25 · Wrong size' })
  await balances(100)
  const numberOnly = { ...order('R2', 'return 26', null), saleNumber: 'B' }
  assert.deepEqual(counts(await send([], [numberOnly], 'other shop')), [0, 0, 1, 0])
  assert.deepEqual(counts(await send([], [numberOnly, numberOnly])), [1, 1, 0, 0])
  await h.restart()
  const repeat = await send([], [{ ...numberOnly, payment: null }, { ...numberOnly, saleNumber: 'A' }])
  assert.deepEqual(counts(repeat), [0, 1, 1, 0])
  assert.match(repeat.refused[0].reason, /does not credit/)
  await balances(0)
}

// Run against a separately built 7c30c555 with node tests/api/sales-import.mjs PATH.
if (import.meta.main) {
  const { default: test } = await import('node:test')
  const previous = process.argv[2], current = 'dist/server/index.js'
  assert.ok(previous, 'Supply the built pre-change Worker entry')
  test('PAN-04 old shop invoices and credits survive a change of Worker in either direction', async t => {
    const { h, send, balances } = await shop({ entry: previous, after: fn => t.after(fn) })
    const sale = order('A', 'order 25', null, 2)
    const credit = { ...order('R', 'return 25', 're_25'), saleId: sale.id, saleNumber: 'A', reason: 'One print' }
    const paid = order('B', 'order 24', 'pi_b')
    const embedded = order('C', 'order · payment pi_c', null)
    const old = await send([sale, paid, embedded], [credit])
    assert.deepEqual(counts(old), [4, 0, 0, 0])
    const documents = async () => (await h.db.prepare('SELECT id, number, memo, credit_for, revision, journal_id FROM pt_invoices ORDER BY number').all()).results
    const before = await documents()
    await h.restart({ entry: current })
    const repeated = await send([sale, paid, embedded], [credit])
    assert.deepEqual(counts(repeated), [0, 4, 0, 0])
    assert.deepEqual(repeated.existing.map(r => r.id), old.recorded.map(r => r.id))
    const mixed = await send([sale, order('A', 'order', 'pi_other'), order('B', 'order 24 · payment pi_b', null), order('C', 'order', 'pi_c')])
    assert.deepEqual(counts(mixed), [0, 1, 3, 0])
    assert.deepEqual(mixed.refused.map(r => r.number), ['A', 'B', 'C'])
    assert.deepEqual(await documents(), before)
    await balances(300)
    const fresh = order('D', 'new order', 'pi_d')
    const back = { ...credit, number: 'R2', id: 'second return', payment: null }
    assert.deepEqual(counts(await send([fresh], [back])), [2, 0, 0, 0])
    const after = await documents()
    await h.restart({ entry: previous })
    assert.deepEqual(await documents(), after)
    await balances(300)
    await h.restart({ entry: current })
    assert.deepEqual(counts(await send([sale, paid, embedded], [credit])), [0, 4, 0, 0])
    assert.deepEqual(counts(await send([fresh], [back])), [0, 2, 0, 0])
    assert.deepEqual(await documents(), after)
    await balances(300)
  })
}
