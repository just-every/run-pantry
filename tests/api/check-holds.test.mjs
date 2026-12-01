import test from 'node:test'
import assert from 'node:assert/strict'
import { at, books, harness } from './harness.mjs'

test('BILLPAY-002 holds a first vendor check without posting, then issues it once after an on-file callback and a second approval', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Checking', institution: 'Community Bank', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0' })
  const positivePay = {
    name: 'Bank layout', account: 'checking', columns: ['number', 'amount', 'date', 'status'].map(field => ({ field, header: field })),
    header: true, delimiter: ',', dateFormat: 'YYYY-MM-DD', amountFormat: 'decimal', issueCode: 'I', voidCode: 'V',
  }
  await h.command('check.settings', { bankAccountId: bank.id, nextNumber: 3501, stock: 'voucher', positivePay })
  const reviewer = await h.member('reviewer@example.test', 'accountant', { canPost: true })
  const ungranted = await h.member('keeper@example.test', 'bookkeeper')
  const limited = await h.member('limited@example.test', 'accountant', { canPost: true, paymentLimit: '100.00' })
  const restricted = await h.member('restricted@example.test', 'accountant', { canPost: true, bankAccounts: [] })
  await h.command('check.first-payment-settings', { threshold: '100.00' }, reviewer, 403)
  await h.command('check.first-payment-settings', { threshold: '-1' }, h.owner, 400)
  const setting = await h.command('check.first-payment-settings', { threshold: '100.00' })
  const numberOnFile = '212-555-0133'
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'Cedar Repair', phone: numberOnFile })
  const other = await h.command('contact.save', { kind: 'vendor', name: 'Juniper Signs' })
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'CR-8', billDate: '2026-09-01', post: true, lines: [{ description: 'Shop repair', accountId: acct['6000'], amount: '120.00' }] })
  const expense = (contactId, amount) => ({ kind: 'expense', contactId, amount, description: 'Office repair', accountId: acct['6000'] })
  const billCheck = { kind: 'bill', contactId: vendor.id, amount: '120.00', allocations: [{ targetId: bill.id, amount: '120.00' }] }
  const checks = () => h.view('checks')
  const issue = async items => ({ bankAccountId: bank.id, revision: (await checks()).profiles[0].revision, date: '2026-09-02', items })
  const snapshot = async () => {
    const view = await checks()
    const { payments, bills } = await h.view('sales')
    return { profile: view.profiles[0], batches: view.batches.length, journal: (await h.view('journal')).entries.length, payments: payments.length, bills: bills.length }
  }
  const before = await snapshot()
  // A smaller check in the same batch cannot be used as the vendor's payment history.
  const mixed = await issue([expense(vendor.id, '10.00'), billCheck, expense(other.id, '100.00')])
  const held = await h.command('check.issue', mixed)
  assert.equal(held.status, 'held')
  assert.equal(held.holdIds.length, 1)
  const [id] = held.holdIds
  assert.deepEqual(await snapshot(), before, 'the held batch consumes no numbers, payments, bills or journal entries')
  assert.deepEqual(await h.command('check.issue', mixed), held, 'a retry reuses the same task')
  assert.deepEqual(await h.command('check.issue', await issue([expense(vendor.id, '10.00')])), held, 'resubmitting the check in another batch still requires release')
  const task = at((await checks()).holds, row => row.id === id)
  assert.deepEqual([task.vendor_id, task.amount_cents, task.phone, task.callback_at], [vendor.id, 12000, numberOnFile, null])
  assert.deepEqual(task.item.allocations, billCheck.allocations)
  const signedOut = await h.send('/api/pantry/command/check.record-callback', { id })
  assert.equal(signedOut.status, 401)
  await h.command('check.approve-hold', { id }, reviewer, 409)
  await h.command('check.record-callback', { id }, restricted, 403)
  const changedVendor = await h.command('contact.save', { id: vendor.id, revision: vendor.revision, kind: 'vendor', phone: '212-555-0144' })
  assert.equal(at((await checks()).holds, row => row.id === id).phone, null, 'a newly edited number cannot be used for the callback')
  await h.command('check.record-callback', { id }, h.owner, 409)
  const restoredVendor = await h.command('contact.save', { id: vendor.id, revision: changedVendor.revision, kind: 'vendor', phone: numberOnFile })
  await h.command('check.record-callback', { id })
  const self = await h.command('check.approve-hold', { id }, h.owner, 403)
  assert.match(self.error, /different person/)
  await h.command('check.approve-hold', { id }, ungranted, 403)
  await h.command('check.approve-hold', { id }, limited, 403)
  const renamedVendor = await h.command('contact.save', { id: vendor.id, revision: restoredVendor.revision, kind: 'vendor', name: 'Cedar Payments' })
  const renamed = await h.command('check.approve-hold', { id }, reviewer, 409)
  assert.match(renamed.error, /payee name changed/i)
  await h.command('contact.save', { id: vendor.id, revision: renamedVendor.revision, kind: 'vendor', name: vendor.name })
  await h.command('check.first-payment-settings', { threshold: '500.00', revision: setting.revision })
  assert.deepEqual(await h.command('check.issue', mixed), held, 'changing the threshold cannot release a pending payment')
  assert.deepEqual(await snapshot(), before)

  const release = () => h.send('/api/pantry/command/check.approve-hold', { id, items: [expense(other.id, '10.00')] }, { cookie: reviewer })
  const attempts = await Promise.all([release(), release()])
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409])
  const batch = at(attempts, r => r.status === 200).value
  assert.deepEqual(batch.checks.map(c => [c.number, c.payee, c.amount_cents]), [[3501, vendor.name, 12000]])
  assert.deepEqual(batch.checks[0].allocations.map(a => a.bill_id), [bill.id])
  const after = await snapshot()
  assert.equal(after.profile.next_number, 3502)
  assert.equal(after.batches, 1)
  assert.equal(after.journal, before.journal + 1)
  assert.equal(after.payments, before.payments + 1)
  assert.equal(at((await h.view('sales')).bills, b => b.id === bill.id).open_cents, 0)
  assert.deepEqual((await checks()).holds, [])
  const { audit } = await h.view(`activity?record=${id}`)
  assert.deepEqual(audit.map(a => [a.action, a.actor_email]).reverse(), [
    ['check.hold', 'owner@example.test'], ['check.callback', 'owner@example.test'], ['check.release', 'reviewer@example.test'],
  ])
  assert.equal(JSON.parse(audit[0].detail).checkId, batch.checks[0].id)
  const issued = at((await h.view(`activity?record=${batch.checks[0].id}`)).audit, a => a.action === 'check.issue')
  assert.equal(issued.approval.actor_email, 'reviewer@example.test')

  const current = (await checks()).firstPayment
  await h.command('check.first-payment-settings', { threshold: '100.00', revision: current.revision })
  const regular = await h.command('check.issue', await issue([expense(vendor.id, '120.00'), expense(other.id, '100.00')]))
  assert.deepEqual(regular.checks.map(c => c.number), [3502, 3503], 'prior payment and a first payment exactly at the threshold issue normally')
})
