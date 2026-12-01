import assert from 'node:assert/strict'
import test from 'node:test'
import { at, books, harness } from './harness.mjs'

async function setup(t) {
  const h = await harness()
  t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Test Bank', numberLast4: '4821',
    accountId: acct['1000'], openingDate: '2026-09-01', openingBalance: '0' })
  const cash = await h.command('account.save', { code: '1010', name: 'Cash on hand', type: 'asset' })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const tax = await h.command('tax-code.save', { name: 'California 10%', rate: '10', state: 'CA', accountId: acct['2200'] })
  const item = (description, quantity, rate, taxCode = tax.id) => ({ description, quantity, rate, accountId: acct['4000'], taxCode })
  const issue = async (lines, extra = {}) => {
    const draft = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-01', dueDate: '2026-09-30', lines, ...extra })
    await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
    return h.command('invoice.issue', { id: draft.id })
  }
  const pay = (invoice, amount) => h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-05',
    amount, bankAccountId: bank.id, allocations: [{ targetId: invoice.id, amount }] })
  const selection = (invoice, quantity) => ({ invoiceId: invoice.id, date: '2026-10-01', cashAccountId: cash.id,
    lines: [{ lineId: invoice.lines[0].id, quantity }] })
  return { h, item, issue, pay, selection, tax }
}

test('SALES-002 records an approved itemized cash refund without changing the paid invoice or aging', async t => {
  const { h, item, issue, pay, selection } = await setup(t)
  const invoice = await issue([item('Studio lamps', '2', '100'), item('Shade', '1', '30', 'exempt')])
  const unpaid = await issue([item('Another order', '1', '30', 'exempt')])
  const approver = await h.member('approver@example.test', 'accountant', { canPost: true })
  const preparer = await h.member('preparer@example.test', 'bookkeeper', { canPost: true })
  const request = selection(invoice, '1')
  assert.equal((await h.send('/api/pantry/command/invoice-refund.prepare', request)).status, 401)
  await h.command('invoice-refund.prepare', request, preparer, 409)
  await pay(invoice, '250')
  const aging = () => h.view('reports/receivables?to=2026-10-31')
  const before = await aging()
  assert.equal(before.itemsTotal, unpaid.total_cents)

  const draft = await h.command('invoice-refund.prepare', request, preparer)
  assert.equal(draft.journal_id, null)
  await h.command('invoice-refund.post', { id: draft.id, revision: draft.revision }, approver, 409)
  await h.command('invoice-refund.approve', { id: draft.id, revision: draft.revision }, preparer, 403)
  const approved = await h.command('invoice-refund.approve', { id: draft.id, revision: draft.revision }, approver)
  assert.equal(approved.journal_id, null)
  const returns = await Promise.all([1, 2].map(() => h.command('invoice-refund.post', { id: approved.id, revision: approved.revision }, approver)))
  const [receipt, retry] = returns
  assert.deepEqual(retry, receipt, 'a retried posting issues one receipt and one journal')
  assert.equal(receipt.number, 'RR-0001')
  assert.equal(receipt.method, 'cash')
  assert.equal(receipt.customer_name, 'Cedar Studio')
  assert.equal(receipt.invoice_number, invoice.number)
  assert.equal(receipt.amount_cents, 11000)
  assert.deepEqual(receipt.lines.map(l => [l.description, l.quantityMilli, l.netCents, l.taxCents]), [['Studio lamps', 1000, 10000, 1000]])

  const { entries } = await h.view('journal')
  const journal = at(entries, e => e.id === receipt.journal_id)
  assert.equal(entries.filter(e => e.source_id === receipt.id).length, 1)
  assert.deepEqual([journal.status, journal.entry_date], ['posted', '2026-10-01'])
  assert.deepEqual(journal.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]), [
    ['4000', 10000, 0], ['2200', 1000, 0], ['1010', 0, 11000],
  ])
  assert.deepEqual(await aging(), before)
  const sales = await h.view('sales')
  assert.deepEqual(at(sales.invoiceRefunds, r => r.id === receipt.id), receipt)
  const paid = at(sales.invoices, i => i.id === invoice.id)
  assert.deepEqual([paid.status, paid.open_cents, paid.total_cents, paid.revision], ['issued', 0, 25000, invoice.revision])
  const excess = await h.command('invoice-refund.prepare', selection(invoice, '1.001'), preparer, 409)
  assert.match(excess.error, /exceeds the remaining quantity/)
})

test('SALES-002 reserves quantities atomically and caps fractional refunds at discounted net and tax', async t => {
  const { h, tax, item, issue, pay, selection } = await setup(t)
  const discount = await h.command('account.save', { code: '4950', name: 'Sales discounts', type: 'income' })
  await h.command('discount-settings.save', { discountAccountId: discount.id })
  await h.command('tax-code.early-treatment', { id: tax.id, revision: tax.revision, treatment: 'reduce' })
  const invoice = await issue([item('Measured material', '3', '10.01')], { earlyPayment: { percent: '10', days: 10 } })
  await pay(invoice, '29.73')
  const post = refund => h.command('invoice-refund.post', { id: refund.id, revision: refund.revision })
  const first = await h.command('invoice-refund.prepare', selection(invoice, '0.5'))
  const approved = await h.command('invoice-refund.approve', { id: first.id, revision: first.revision })
  const one = await post(approved)
  assert.deepEqual(one.lines.map(l => [l.netCents, l.taxCents]), [[451, 45]])
  const drafts = await Promise.all([1, 2].map(() => h.command('invoice-refund.prepare', selection(invoice, '2.5'))))
  const approvals = await Promise.all(drafts.map(d => h.send('/api/pantry/command/invoice-refund.approve', { id: d.id, revision: d.revision }, { cookie: h.owner })))
  assert.deepEqual(approvals.map(r => r.status).sort(), [200, 409])
  const two = await post(approvals.find(r => r.status === 200).value)
  assert.equal(two.number, 'RR-0002')
  assert.deepEqual(two.lines.map(l => [l.netCents, l.taxCents]), [[2252, 225]])
  assert.equal(one.amount_cents + two.amount_cents, 2973)
  await h.command('invoice-refund.prepare', selection(invoice, '0.001'), h.owner, 409)
})
