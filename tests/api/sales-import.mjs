import assert from 'node:assert/strict'
import { approvalPolicy, decide, error, result } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

const date = '2026-07-15'
function order(number, id, reference, count = 1) {
  const lines = Array.from({ length: count }, () => ({ kind: 'goods', description: 'Print', quantity: 1, gross: 100, tax: null, taxRate: null }))
  return { number, id, date, currency: 'AUD', lines, total: 100 * count, payment: { provider: 'stripe', reference } }
}

const split = r => ({ ...r, lines: [50, 50].map(gross => ({ ...r.lines[0], gross })) })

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
  const changed = await send([split(sale)], [{ ...order('R', 'return', null), saleNumber: sale.number }])
  assert.deepEqual(counts(changed), [0, 0, 2, 0])
  assert.match(changed.refused[0].reason, /line/i)
  assert.match(changed.refused[1].reason, /refused on this page/)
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

function shopApproval({ h, ask, page }) {
  let n = 0
  return async function approve(sales, refunds = []) {
    const args = { ...page(sales, refunds), idempotency_key: 'shop-approval-' + ++n }
    const call = () => ask('sales.record', args)
    const held = await call()
    const { approval } = (await h.send('/agents/api/approvals/' + error(held).approval.id, undefined, { cookie: h.owner })).value
    assert.equal(approval.state, 'pending')
    assert.equal((await decide(h, held, 'approve')).state, 'executed')
    const receipt = result(await call())
    assert.deepEqual(result(await call()), receipt)
    assert.equal(approval.classes.find(c => c.class === 'commitment').facts.measure, receipt.total.sales + receipt.total.refunds)
    return { receipt, items: approval.summary.items }
  }
}

export async function shopRefundTax(t) {
  const book = await shop(t)
  const { h, write, read, acct, adopt, balances } = book
  const gst = (await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' })).id
  const reduced = (await write('tax.code.record', { name: 'Reduced GST', country: 'AU', taxName: 'GST', treatment: 'reduced', rate: '5' })).id
  const line = (gross, tax, taxRate = tax ? '10' : null) => ({ kind: 'goods', description: 'Print', quantity: 1, gross, tax, taxRate })
  const sale = (number, ...lines) => ({ number, id: 'shop-' + number, currency: 'AUD', date, lines, total: lines.reduce((n, l) => n + l.gross, 0) })
  const refund = (parent, number, ...lines) => ({ ...sale(number, ...lines), saleNumber: parent.number, saleId: parent.id })
  const credits = async () => (await h.db.prepare(`SELECT i.number, i.credit_for, l.amount_cents, l.tax_code, l.tax_cents
    FROM pt_invoices i JOIN pt_invoice_lines l ON l.invoice_id=i.id WHERE i.kind='credit' AND i.status='issued' ORDER BY i.number, l.line_no`).all()).results
  const approve = shopApproval(book)
  await adopt(approvalPolicy())
  const exempt = sale('E', line(11, 0)), wrong = refund(exempt, 'R', line(11, 1)), corrected = refund(exempt, 'R', line(11, 0))
  const parent = (await approve([exempt])).receipt.recorded[0].id
  await h.restart()
  const bad = await approve([], [wrong])
  assert.deepEqual(counts(bad.receipt), [0, 0, 1, 0])
  assert.ok(bad.items.includes('Refunds: 0, 0.00'))
  assert.ok(bad.items.some(item => /Left out R.*E.*tax/i.test(item)))
  assert.match(bad.receipt.refused[0].reason, /E.*0.00 tax left for GST 10%.*0.01 tax/i)
  await h.restart()
  assert.deepEqual(await credits(), [])
  await adopt()
  await balances(11)
  await adopt(approvalPolicy())
  const clean = (await approve([], [corrected])).receipt
  assert.deepEqual(counts(clean), [1, 0, 0, 0])
  await h.restart()
  assert.deepEqual(await credits(), [{ number: 'R', credit_for: parent, amount_cents: 11, tax_code: 'exempt', tax_cents: 0 }])
  const retry = (await approve([], [corrected, wrong])).receipt
  assert.deepEqual(counts(retry), [0, 1, 1, 0])
  assert.equal(retry.existing[0].id, clean.recorded[0].id)
  await adopt()
  await balances(0)

  // The shop rounded 2 cents onto the first partial return. Count that once,
  // even on this page, and keep the exempt part separate from both GST codes.
  const mixed = sale('M', line(22, 2), line(11, 0), line(22, 2))
  const part = refund(mixed, 'P', line(11, 2)), excess = refund(mixed, 'Q', line(11, 3))
  const separate = sale('S', line(11, 1, '5'))
  const other = refund(mixed, 'T', line(11, 1, '5')), valid = refund(separate, 'V', line(11, 1, '5'))
  await adopt(approvalPolicy())
  const first = await approve([mixed, separate], [part, part, excess, other, valid])
  assert.deepEqual(counts(first.receipt), [4, 1, 2, 0])
  assert.deepEqual(first.receipt.recorded.map(r => r.number), ['M', 'S', 'P', 'V'])
  assert.deepEqual(first.receipt.refused.map(r => r.number), ['Q', 'T'])
  assert.ok(first.items.includes('Refunds: 2, 0.22'))
  const invoiceId = first.receipt.recorded[0].id
  await adopt()
  const manual = await write('credit.issue', { invoiceId, date, reason: 'One print returned separately',
    lines: [{ description: 'Print', rate: '0.10', accountId: acct['4000'], taxCode: gst }] })
  await h.restart()
  const tax = async () => (await read('tax.inspect', { from: date, to: date })).codes.find(c => c.id === gst).sales
  assert.deepEqual(await tax(), { net: 21, tax: 1 })
  const report = await read('balances.inspect', { asOf: date })
  assert.deepEqual(report.accounts.filter(a => a.balance).map(a => [a.code, a.balance]), [['1200', 33], ['2200', -1], ['4000', -32]])

  // Each line alone would fit. The pair spends the same cent twice. The
  // remaining 11 exempt cents cannot cover a shortfall in taxable net either.
  const tooMuchTax = refund(mixed, 'Q', line(6, 1), line(6, 1)), tooMuchNet = refund(mixed, 'N', line(23, 1))
  const last = refund(mixed, 'F', line(11, 0), line(22, 1))
  await adopt(approvalPolicy())
  const finish = (await approve([], [part, tooMuchTax, tooMuchNet, last])).receipt
  assert.deepEqual(counts(finish), [1, 1, 2, 0])
  assert.deepEqual(finish.refused.map(r => r.number), ['Q', 'N'])
  assert.deepEqual(finish.total, { sales: 0, refunds: 33 })
  await h.restart()
  assert.deepEqual((await credits()).filter(c => c.credit_for === invoiceId).map(c => [c.number, c.amount_cents, c.tax_code, c.tax_cents]),
    [[manual.number, 10, gst, 1], ['F', 11, 'exempt', 0], ['F', 21, gst, 1], ['P', 9, gst, 2]])
  assert.deepEqual((await approve([], [part, last])).receipt.existing.map(r => r.id), [first.receipt.recorded[2].id, finish.recorded[0].id])
  await adopt()
  assert.deepEqual(await tax(), { net: 0, tax: 0 })
  await balances(0)

  // An earlier credit using a different code still spent the invoice's
  // only cent of tax. Leave that history intact for the bookkeeper.
  const old = sale('A', line(11, 1), line(11, 0))
  const original = (await book.send([old])).recorded[0].id
  await write('credit.issue', { invoiceId: original, date, reason: 'Earlier return',
    lines: [{ description: 'Print', rate: '0.10', accountId: acct['4000'], taxCode: reduced }] })
  const before = await credits()
  await h.restart()
  await adopt(approvalPolicy())
  const attempt = await approve([], [refund(old, 'B', line(11, 1))])
  assert.deepEqual(counts(attempt.receipt), [0, 0, 1, 0])
  assert.match(attempt.receipt.refused[0].reason, /A.*0.00 tax left/)
  assert.deepEqual(await credits(), before)
  await adopt()
  await balances(11)
}

export async function shopCollisions(t) {
  const { h, ask, adopt, page, write, send, balances } = await shop(t)
  await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' })
  const a = order('A', 'a', null), b = order('B', 'b', null)
  const initial = await send([a, b])
  const r = { ...order('R', 'return', null), saleNumber: 'A', saleId: a.id }
  const taxed = { ...r, lines: [{ ...r.lines[0], tax: 9, taxRate: '10' }] }
  const other = { ...r, saleNumber: 'B', saleId: b.id }
  await adopt(approvalPolicy())
  const approve = shopApproval({ h, ask, page })
  for (const pair of [[taxed, r], [r, taxed], [other, r], [r, other]]) {
    const { receipt, items } = await approve([], pair)
    assert.deepEqual(counts(receipt), [0, 0, 2, 0])
    assert.deepEqual(receipt.total, { sales: 0, refunds: 0 })
    assert.ok(items.includes('Refunds: 0, 0.00') && items.includes('Already recorded: 0, left out: 2'))
    const field = pair.includes(taxed) ? 'line 1 tax amount' : 'parent sale number'
    assert.ok(items.some(item => item.includes('Left out R') && item.includes(field)))
    for (const row of receipt.refused) assert.ok(row.reason.includes(field) && row.reason.includes('on this page'))
  }
  await h.restart()
  const credits = async () => (await h.db.prepare(`SELECT i.credit_for, l.amount_cents, l.tax_code, l.tax_cents
    FROM pt_invoices i JOIN pt_invoice_lines l ON l.invoice_id=i.id WHERE i.kind='credit'`).all()).results
  assert.deepEqual(await credits(), [])
  await adopt()
  await balances(200)
  const clean = await send([], [r, r])
  assert.deepEqual(counts(clean), [1, 1, 0, 0])
  await h.restart()
  assert.deepEqual(await credits(), [{ credit_for: initial.recorded[0].id, amount_cents: 100, tax_code: 'exempt', tax_cents: 0 }])
  assert.deepEqual(counts(await send([], [r, taxed, other])), [0, 1, 2, 0])
  await balances(100)

  // A contradiction beyond the statement limit must stop the first row too.
  const sale = order('X', 'x', null), credit = { ...r, number: 'Y', id: 'y', saleNumber: 'X', saleId: sale.id }
  const long = Array.from({ length: 22 }, (_, i) => order('S' + i, 'order-' + i, null, 8))
  const sales = [sale, ...long, split(sale)]
  await adopt(approvalPolicy())
  const first = await approve(sales, [credit])
  assert.ok(first.receipt.remaining > 0)
  assert.deepEqual(counts(first.receipt), [22 - first.receipt.remaining, 0, 3, first.receipt.remaining])
  assert.deepEqual(first.receipt.refused.map(x => x.number), ['X', 'X', 'Y'])
  assert.ok(first.items.includes('For the next call: ' + first.receipt.remaining))
  await h.restart()
  const next = await approve(sales, [credit])
  assert.deepEqual(counts(next.receipt), [first.receipt.remaining, first.receipt.recorded.length, 3, 0])
  assert.equal(next.receipt.total.sales + first.receipt.total.sales, 17600)
  await adopt()
  await balances(17700)
  assert.deepEqual(counts(await send([split(sale), sale], [credit])), [0, 0, 3, 0])
  assert.deepEqual(counts(await send([sale, { ...sale, number: 'Z' }], [credit])), [0, 0, 3, 0])
  assert.deepEqual(counts(await send([sale], [credit])), [2, 0, 0, 0])
  await balances(17700)
}

export async function shopMemos(t) {
  const { h, send, balances, write, customerId, acct } = await shop(t)
  const a = order('A', 'order · payment pi_25', null)
  const b = order('A', 'order', 'pi_25')
  const collision = await send([a, b, a])
  assert.deepEqual(counts(collision), [0, 0, 3, 0])
  assert.deepEqual(collision.refused.map(r => r.sourceId), [a.id, b.id, a.id])
  await balances(0)
  const first = await send([a, a])
  assert.deepEqual(counts(first), [1, 1, 0, 0])
  assert.equal(first.existing[0].id, first.recorded[0].id)
  await h.restart()
  const replay = await send([a, b])
  assert.deepEqual(counts(replay), [0, 1, 1, 0])
  assert.equal(replay.refused[0].sourceId, b.id)
  const c = order('C', '文 sale 25', 'pi_26')
  assert.deepEqual(counts(await send([c], [], 'summer sale stall')), [1, 0, 0, 0])
  assert.deepEqual(counts(await send([c], [], 'summer sale stall')), [0, 1, 0, 0])
  assert.deepEqual(counts(await send([{ ...c, id: 'stall sale ' + c.id }], [], 'summer')), [0, 0, 1, 0])
  const manual = await write('invoice.issue', { customerId, issueDate: date, memo: 'prints sale order · payment pi_25',
    lines: [{ description: 'Print', rate: '1', accountId: acct['4000'], taxCode: 'exempt' }] })
  const lookalike = await send([{ ...b, number: manual.number }], [{ ...order('R', 'return', null), saleNumber: manual.number, saleId: b.id }])
  assert.deepEqual(counts(lookalike), [0, 0, 2, 0])
  assert.match(lookalike.refused[0].reason, /Cannot verify/)
  const numberOnly = await send([], [{ ...order('R', 'return', null), saleNumber: manual.number }])
  assert.deepEqual(counts(numberOnly), [0, 0, 1, 0])
  assert.match(numberOnly.refused[0].reason, /Cannot verify/)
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
  const conflict = await send([{ ...b, payment: null }], [numberOnly])
  assert.deepEqual(counts(conflict), [0, 0, 2, 0])
  assert.match(conflict.refused[1].reason, /refused on this page/)
  assert.deepEqual(counts(await send([], [numberOnly, numberOnly])), [1, 1, 0, 0])
  await h.restart()
  const repeat = await send([], [{ ...numberOnly, payment: null }, { ...numberOnly, saleNumber: 'A' }])
  assert.deepEqual(counts(repeat), [0, 1, 1, 0])
  assert.match(repeat.refused[0].reason, /does not credit/)
  await balances(0)
}

// Run against a separately built 7c30c555 with node tests/api/sales-import.mjs PATH
// or PANTRY_PREVIOUS_WORKER=PATH node --test --test-concurrency=1 tests/api/sales-import.mjs.
// Set PANTRY_VERIFICATION_WORKER to a built 46c95c6a to carry its legacy proof across the upgrade.
if (import.meta.main) {
  const { default: test } = await import('node:test')
  const previous = process.env.PANTRY_PREVIOUS_WORKER ?? process.argv[2], current = 'dist/server/index.js'
  assert.ok(previous, 'Supply the built pre-change Worker entry')
  const documents = async h => (await h.db.prepare('SELECT id, number, memo, credit_for, revision, journal_id FROM pt_invoices ORDER BY number').all()).results
  const journal = async h => (await h.db.prepare(`SELECT e.id, a.code, l.debit_cents - l.credit_cents AS amount
    FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id=e.id JOIN pt_accounts a ON a.id=l.account_id
    WHERE e.status='posted' ORDER BY e.number, a.code`).all()).results
  const lines = async h => (await h.db.prepare(`SELECT i.number, l.line_no, l.description, l.quantity_milli, l.unit_cents,
      l.amount_cents, a.code, l.tax_code, l.tax_cents
    FROM pt_invoice_lines l JOIN pt_invoices i ON i.id=l.invoice_id JOIN pt_accounts a ON a.id=l.account_id
    ORDER BY i.number, l.line_no`).all()).results
  async function upgradeShop(t, setup) {
    const book = await shop({ entry: previous, after: fn => t.after(fn) })
    const { h, ask, adopt, page } = book
    await setup?.(book)
    await adopt(approvalPolicy())
    let n = 0
    async function approve(seller, sales, refunds = [], mapping = {}) {
      const args = { ...page(sales, refunds, seller), ...mapping, idempotency_key: 'shop-' + ++n }
      const call = () => ask('sales.record', args)
      const held = await call()
      assert.equal((await decide(h, held, 'approve')).state, 'executed')
      const receipt = result(await call())
      assert.deepEqual(result(await call()), receipt)
      return receipt
    }
    const balances = async cents => { await adopt(); await book.balances(cents) }
    return { h, approve, balances, acct: book.acct, upgrade: (entry = current) => h.restart({ entry }) }
  }

  for (const legacy of [true, false]) test(`PAN-04 same-gross changes to ${legacy ? 'verified legacy' : 'new'} shop records cannot authorize a credit`, async t => {
    const { h, approve, upgrade, balances } = await upgradeShop(t, async ({ write }) => {
      await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' })
    })
    if (!legacy) await upgrade()
    const [a, b, c] = ['A', 'B', 'C'].map(n => order(n, 'order-' + n, 'pi_' + n))
    const r = { ...order('R', 'refund-C', 're_C'), saleNumber: 'C', saleId: c.id, reason: 'One print' }
    for (const record of [a, b, c, r]) record.lines[0].tax = 0
    const send = (sales, refunds) => approve('North', sales, refunds)
    const first = await send([a, b, c], [r])
    assert.deepEqual(counts(first), [4, 0, 0, 0])
    const saved = await documents(h), issued = await lines(h), entries = await journal(h)
    assert.equal(saved[3].credit_for, saved[2].id)
    assert.deepEqual(issued, ['A', 'B', 'C', 'R'].map(number => ({ number, line_no: 1, description: 'Print',
      quantity_milli: 1000, unit_cents: 100, amount_cents: 100, code: '4000', tax_code: 'exempt', tax_cents: 0 })))
    assert.deepEqual(entries, saved.flatMap(({ journal_id: id, credit_for }) => [
      { id, code: '1200', amount: credit_for ? -100 : 100 }, { id, code: '4000', amount: credit_for ? 100 : -100 },
    ]))

    if (legacy) await upgrade(process.env.PANTRY_VERIFICATION_WORKER)
    const verified = await send([a, b, c], [r])
    assert.deepEqual(verified.existing.map(x => x.id), first.recorded.map(x => x.id))
    if (legacy) assert.ok(verified.existing.every(x => x.verifiedFrom === 'originalPage'))
    await upgrade()
    const taxed = record => ({ ...record, lines: [{ ...record.lines[0], tax: 9, taxRate: '10' }] })
    const dependent = { ...order('D', 'refund-A', 're_A'), saleNumber: 'A', saleId: a.id }
    const changed = await send([split(a), taxed(b), c], [dependent, split(r), taxed(r)])
    assert.deepEqual(counts(changed), [0, 1, 5, 0])
    assert.equal(changed.existing[0].id, saved[2].id)
    assert.equal(changed.existing[0].verifiedFrom, undefined)
    assert.deepEqual(changed.refused.map(x => x.number), ['A', 'B', 'D', 'R', 'R'])
    const reasons = [/line count/i, /tax amount/i, /refused on this page/, /line count/i, /tax amount/i]
    changed.refused.forEach((x, i) => assert.match(x.reason, reasons[i]))
    await h.restart()
    assert.deepEqual(await documents(h), saved)
    assert.deepEqual(await lines(h), issued)
    assert.deepEqual(await journal(h), entries)
    // The same credit on a clean page may still use the verified sale.
    const clean = await send([a], [dependent, r])
    assert.deepEqual(counts(clean), [1, 2, 0, 0])
    await h.restart()
    assert.equal((await documents(h)).find(x => x.number === 'D').credit_for, saved[0].id)
    assert.deepEqual(counts(await send([a], [dependent, r])), [0, 3, 0, 0])
    await balances(100)
  })

  test('PAN-04 a shop replay compares the lines as issued, even within one call', async t => {
    let zero
    const { h, approve, upgrade, acct, balances } = await upgradeShop(t, async ({ write }) => {
      zero = (await write('tax.code.record', { name: 'Zero GST', country: 'AU', taxName: 'GST', treatment: 'zero' })).id
    })
    await upgrade()
    const a = order('A', 'order-A', 'pi_A', 2)
    const goods = { ...a.lines[0], quantity: 2, description: 'Print   ' }
    const post = { ...a.lines[1], kind: 'shipping', description: '' }
    const sale = { ...a, lines: [goods, post, { ...goods, gross: 0 }] }
    const refund = { ...order('R', 'refund-A', 're_A'), saleNumber: 'A' }
    const moved = { ...a, lines: [{ ...goods, gross: 99 }, { ...post, gross: 101 }] }
    const first = await approve('North', [sale, moved, sale], [refund])
    assert.deepEqual(counts(first), [0, 0, 4, 0])
    for (const row of first.refused.slice(0, 3)) assert.match(row.reason, /line 1.*net amount/)
    assert.match(first.refused[3].reason, /refused on this page/)
    assert.deepEqual(await documents(h), [])
    assert.deepEqual(counts(await approve('North', [sale, { ...sale, lines: [goods, post] }])), [1, 1, 0, 0])
    await h.restart()
    assert.deepEqual((await lines(h)).map(l => [l.description, l.amount_cents]), [['2 × Print', 100], ['shipping', 100]])
    const replay = await approve('North', [{ ...a, lines: [goods, post] }, { ...a, lines: [post, goods] },
      { ...a, lines: [{ ...goods, quantity: 3 }, post] }])
    assert.deepEqual(counts(replay), [0, 1, 2, 0])
    for (const row of replay.refused) assert.match(row.reason, /line 1.*description/)
    const account = await approve('North', [sale], [], { accounts: { goods: acct['4000'], shipping: acct['4900'] } })
    assert.match(account.refused[0].reason, /line 2.*income account/)
    const code = await approve('North', [sale], [], { taxCodes: { other: zero } })
    assert.match(code.refused[0].reason, /line 1.*tax code/)
    assert.deepEqual(counts(await approve('North', [sale], [refund, split(refund), refund])), [0, 1, 3, 0])
    assert.deepEqual(counts(await approve('North', [sale], [refund, refund])), [1, 2, 0, 0])
    await h.restart()
    await balances(100)
  })

  test('PAN-04 changing a legacy shop number cannot issue a second invoice or credit or cross shops', async t => {
    const { approve, upgrade, balances, h } = await upgradeShop(t)
    const a = order('A', 'order 25', 'pi_a', 7)
    const r = { ...order('R', 'return 25', 're_a'), saleNumber: 'A', reason: 'One print' }
    const first = await approve('North', [a], [r])
    assert.deepEqual(counts(first), [2, 0, 0, 0])
    const before = await documents(h)
    assert.equal(before[1].credit_for, before[0].id)
    assert.equal(before[0].memo, 'North sale order 25 · payment pi_a')
    assert.equal(before[1].memo, 'North refund return 25 · payment re_a · One print')
    const auditCount = () => h.db.prepare('SELECT count(*) n FROM pt_audit').first('n')
    const history = await auditCount(), entries = await journal(h)
    assert.deepEqual(entries.map(l => [l.id, l.code, l.amount]), [
      [before[0].journal_id, '1200', 700], ...Array.from({ length: 7 }, () => [before[0].journal_id, '4000', -100]),
      [before[1].journal_id, '1200', -100], [before[1].journal_id, '4000', 100],
    ])
    await upgrade()
    const renamed = await approve('North', [{ ...a, number: 'B' }], [{ ...r, number: 'R2' }])
    const south = await approve('South', [], [{ ...r, number: 'S', id: 'south' }])
    const refusedSale = await approve('South', [a], [{ ...r, number: 'T', id: 'other' }])
    await h.restart()
    const repeat = await approve('North', [a], [r])
    assert.deepEqual([renamed, south, refusedSale, repeat].map(counts),
      [[0, 0, 2, 0], [0, 0, 1, 0], [0, 0, 2, 0], [0, 2, 0, 0]])
    assert.deepEqual(repeat.existing.map(x => x.id), first.recorded.map(x => x.id))
    for (const row of renamed.refused) assert.match(row.reason, /another number/)
    assert.match(south.refused[0].reason, /Cannot verify/)
    assert.match(refusedSale.refused[1].reason, /refused on this page/)
    assert.deepEqual(await documents(h), before)
    assert.deepEqual(await journal(h), entries)
    assert.equal(await auditCount(), history)

    // A verified page helps a later refund without rewriting the old invoice.
    await h.restart()
    const next = { ...r, number: 'R3', id: 'another return', payment: null }
    assert.deepEqual(counts(await approve('South', [], [next])), [0, 0, 1, 0])
    const control = await approve('North', [order('C', 'order', 'pi_c')], [{ ...next, saleId: 'wrong' }, next])
    assert.deepEqual(counts(control), [2, 0, 1, 0])
    assert.match(control.refused[0].reason, /saleId/)
    assert.equal((await documents(h)).find(d => d.number === 'R3').credit_for, before[0].id)
    assert.deepEqual(counts(await approve('North', [], [next])), [0, 1, 0, 0])
    await balances(600)
  })

  test('PAN-04 a legacy memo lost outer spaces and cannot prove a different seller or ID', async t => {
    const { approve, upgrade, balances, h } = await upgradeShop(t)
    const sale = order('A', 'order', null), other = order('C', 'id ', null)
    await approve(' North', [sale])
    await approve('North', [other])
    const before = await documents(h)
    await upgrade()
    const changed = await approve('North', [sale, { ...other, id: 'id' }])
    assert.deepEqual(counts(changed), [0, 0, 2, 0])
    assert.deepEqual(counts(await approve(' North', [sale])), [0, 1, 0, 0])
    assert.deepEqual(counts(await approve('North', [other])), [0, 1, 0, 0])
    assert.deepEqual(await documents(h), before)
    await balances(200)
  })

  test('PAN-04 duplicate legacy IDs leave no unique sale to credit even on the original page', async t => {
    const { approve, upgrade, balances, h } = await upgradeShop(t)
    const a = order('A', 'order 25', 'pi_a'), b = { ...a, number: 'B' }
    assert.deepEqual(counts(await approve('North', [a, b])), [2, 0, 0, 0])
    const before = await documents(h)
    await upgrade()
    assert.deepEqual(counts(await approve('North', [a, b])), [0, 0, 2, 0])
    const refund = { ...order('R', 'return', null), saleNumber: 'A', saleId: a.id }
    assert.deepEqual(counts(await approve('North', [], [refund])), [0, 0, 1, 0])
    assert.deepEqual(await documents(h), before)
    await balances(200)
  })

  test('PAN-04 an approved interrupted page continues unchanged across upgrade and restart', async t => {
    const { approve, upgrade, balances, h } = await upgradeShop(t)
    const sales = Array.from({ length: 24 }, (_, i) => order('A' + i, 'order ' + i, 'pi_' + i, 8))
    const refund = { ...order('R', 'return', 're_0'), saleNumber: 'A0', saleId: sales[0].id }
    const send = () => approve('North', sales, [refund])
    const first = await send()
    assert.ok(first.remaining > 0)
    assert.deepEqual(counts(first), [25 - first.remaining, 0, 0, first.remaining])
    const before = await documents(h)
    await upgrade()
    const next = await send()
    assert.deepEqual(counts(next), [first.remaining, first.recorded.length, 0, 0])
    assert.deepEqual(next.existing.map(r => r.id), first.recorded.map(r => r.id))
    assert.equal(first.total.sales + next.total.sales, 19200)
    assert.equal(next.total.refunds, 100)
    await h.restart()
    const after = await documents(h)
    assert.equal(after.length, 25)
    assert.deepEqual(after.filter(r => before.some(b => b.id === r.id)), before)
    assert.equal(after.find(r => r.number === 'R').credit_for, first.recorded[0].id)
    assert.deepEqual(counts(await send()), [0, 25, 0, 0])
    assert.deepEqual(await documents(h), after)
    await balances(19100)
  })

  test('PAN-04 old shop invoices and credits survive a change of Worker in either direction', async t => {
    const { h, send, balances } = await shop({ entry: previous, after: fn => t.after(fn) })
    const sale = order('A', 'order 25', null, 2)
    const credit = { ...order('R', 'return 25', 're_25'), saleId: sale.id, saleNumber: 'A', reason: 'One print' }
    const paid = order('B', 'order 24', 'pi_b')
    const embedded = order('C', 'order · payment pi_c', null)
    const old = await send([sale, paid, embedded], [credit])
    assert.deepEqual(counts(old), [4, 0, 0, 0])
    const before = await documents(h)
    await h.restart({ entry: current })
    const repeated = await send([sale, paid, embedded], [credit])
    assert.deepEqual(counts(repeated), [0, 4, 0, 0])
    assert.deepEqual(repeated.existing.map(r => r.id), old.recorded.map(r => r.id))
    const mixed = await send([sale, order('A', 'order', 'pi_other'), order('B', 'order 24 · payment pi_b', null), order('C', 'order', 'pi_c')])
    assert.deepEqual(counts(mixed), [0, 1, 3, 0])
    assert.deepEqual(mixed.refused.map(r => r.number), ['A', 'B', 'C'])
    assert.deepEqual(await documents(h), before)
    await balances(300)
    const fresh = order('D', 'new order', 'pi_d')
    const back = { ...credit, number: 'R2', id: 'second return', payment: null }
    assert.deepEqual(counts(await send([fresh], [back])), [2, 0, 0, 0])
    const after = await documents(h)
    await h.restart({ entry: previous })
    assert.deepEqual(await documents(h), after)
    await balances(300)
    await h.restart({ entry: current })
    assert.deepEqual(counts(await send([sale, paid, embedded], [credit])), [0, 4, 0, 0])
    assert.deepEqual(counts(await send([fresh], [back])), [0, 2, 0, 0])
    assert.deepEqual(await documents(h), after)
    await balances(300)
  })
}
