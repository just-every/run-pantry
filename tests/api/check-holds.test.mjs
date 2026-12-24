import { runJourneys } from '../related-journeys.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostedRestoreCommand } from '../../scripts/hosted-restore.mjs'
import { at, books, harness } from './harness.mjs'
import { cloudflareEdge, recordHostedMigrations, restoreEnvironment, saveHostedArchive } from './hosted-restore-journey.mjs'

const positivePay = {
  name: 'Bank layout', account: 'checking', columns: ['number', 'amount', 'date', 'status'].map(field => ({ field, header: field })),
  header: true, delimiter: ',', dateFormat: 'YYYY-MM-DD', amountFormat: 'decimal', issueCode: 'I', voidCode: 'V',
}

async function checkAccount(h, accountId) {
  const bank = await h.command('bank-account.save', { name: 'Checking', institution: 'Community Bank', accountId, numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0' })
  const profile = await h.command('check.settings', { bankAccountId: bank.id, nextNumber: 3501, stock: 'voucher', positivePay })
  return { bank, profile }
}

test("BILLPAY-002 / ERASURE-001 verifies check holds from approval through restore and erasure", t => runJourneys(t, [
  ['BILLPAY-002 holds a first vendor check without posting, then issues it once after an on-file callback and a second approval', billpayHoldsAFirstVendorCheckWithoutPosting],
  ['BILLPAY-002 archive restores check settings, pending and released holds, and their audit evidence', billpayArchiveRestoresCheckSettingsPendingAndReleased],
  ['ERASURE-001 a vendor erasure removes unposted check holds and clears pending drafts for vendors with posted books', erasureAVendorErasureRemovesUnpostedCheckHolds],
]))

async function billpayHoldsAFirstVendorCheckWithoutPosting(t) {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const { bank } = await checkAccount(h, acct['1000'])
  const reviewer = await h.member('reviewer@example.test', 'accountant', { canPost: true })
  const ungranted = await h.member('keeper@example.test', 'bookkeeper')
  const limited = await h.member('limited@example.test', 'accountant', { canPost: true, paymentLimit: '100.00' })
  const restricted = await h.member('restricted@example.test', 'accountant', { canPost: true, bankAccounts: [] })
  await h.command('check.first-payment-settings', { threshold: '100.00' }, reviewer, 403)
  await h.command('check.first-payment-settings', { threshold: '-1' }, h.owner, 400)
  const setting = await h.command('check.first-payment-settings', { threshold: '100.00' })
  const [thresholdEvent] = (await h.view('activity?kind=check-first-payment-settings')).audit
  assert.equal(thresholdEvent.subject_revision, setting.revision)
  assert.deepEqual(JSON.parse(thresholdEvent.detail), { before: { threshold_cents: null, revision: null }, after: setting })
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
  const duplicateBill = await issue([{ ...billCheck, allocations: [
    { targetId: bill.id, amount: '60.00' }, { targetId: ` ${bill.id} `, amount: '60.00' },
  ] }])
  await h.command('check.issue', duplicateBill, h.owner, 400)
  assert.deepEqual((await checks()).holds, [])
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
  await h.view('checks', restricted, 403)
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

  // A vendor renamed by a clerk after the owner approved its bill waits for a second person; a bill approved after the rename does not.
  const clerk = await h.member('clerk@example.test', 'payables-clerk')
  const addressed = await h.command('contact.save', { id: vendor.id, revision: (await h.view('state')).contacts.find(c => c.id === vendor.id).revision, kind: 'vendor', address: '5 Elm St' })
  async function approvedBill(reference) {
    const draft = await h.command('bill.save', { vendorId: vendor.id, reference, billDate: '2026-09-01', lines: [{ description: 'Shop repair', accountId: acct['6000'], amount: '900.00' }] }, clerk)
    const approved = await h.command('bill.approve', { id: draft.id, revision: draft.revision })
    await h.command('bill.record', { id: draft.id, revision: approved.revision }, clerk)
    return { changes: approved.vendorChanges, item: { kind: 'bill', contactId: vendor.id, amount: '900.00', allocations: [{ targetId: draft.id, amount: '900.00' }] } }
  }
  const early = await approvedBill('CR-9')
  await h.command('contact.save', { id: vendor.id, revision: addressed.revision, kind: 'vendor', name: 'Cedar Repairs Group' }, clerk)
  const renamedHold = await h.command('check.issue', await issue([early.item]), ungranted)
  assert.equal(renamedHold.status, 'held')
  const view = await h.view('checks', ungranted)
  assert.deepEqual(at(view.holds, row => row.id === renamedHold.holdIds[0]).changes.filter(x => x.field === 'name').map(x => [x.was, x.now, x.by]), [['Cedar Repair', 'Cedar Repairs Group', 'clerk@example.test']])
  assert.deepEqual(view.vendorChanges.map(x => x.vendorId), [vendor.id, vendor.id], 'the payer sees the change beside the payee')
  await h.command('check.cancel-hold', { id: renamedHold.holdIds[0] }, ungranted)
  assert.equal((await h.command('check.issue', await issue([early.item]), ungranted)).status, 'held', 'cancelling the hold confirms nothing')
  await h.command('check.cancel-hold', { id: (await checks()).holds[0].id })
  const later = await approvedBill('CR-10')
  assert.equal(later.changes.find(x => x.field === 'name').was, 'Cedar Repair', 'the approver sees the earlier name')
  const paid = await h.command('check.issue', await issue([later.item]), ungranted)
  assert.deepEqual([paid.checks[0].payee, paid.vendorChanges.length], ['Cedar Repairs Group', 2])

  // Payments the requester typed alone make no history; a payment another person recorded does.
  const birch = await h.command('contact.save', { kind: 'vendor', name: 'Birch Signs', phone: '212-555-0155' })
  const cash = (reference, cookie) => h.command('payment.record', { direction: 'paid', contactId: birch.id, date: '2026-09-01', amount: '0.01', bankAccountId: bank.id, method: 'cash', reference, allocations: [] }, cookie)
  for (const reference of ['B-1', 'B-2']) await cash(reference, ungranted)
  const first = await h.command('check.issue', await issue([expense(birch.id, '900.00')]), ungranted)
  assert.equal(first.status, 'held')
  await h.command('check.cancel-hold', { id: first.holdIds[0] }, ungranted)

  // Checks to one new vendor count together, in one batch and in the next. The hold says what they come to.
  const parts = await h.command('contact.save', { kind: 'vendor', name: 'Parts Co', phone: '212-555-0177' })
  const { holdIds: [half] } = await h.command('check.issue', await issue([expense(parts.id, '60.00'), expense(parts.id, '55.00')]), ungranted)
  assert.deepEqual(at((await checks()).holds, row => row.id === half).item.togetherCents, 11500)
  await h.command('check.cancel-hold', { id: half }, ungranted)
  assert.equal((await h.command('check.issue', await issue([expense(parts.id, '60.00')]), ungranted)).checks.length, 1)
  const next = await h.command('check.issue', await issue([expense(parts.id, '60.00')]), ungranted)
  assert.deepEqual([next.status, at((await checks()).holds, row => row.id === next.holdIds[0]).item.togetherCents], ['held', 12000])
  await h.command('check.cancel-hold', { id: next.holdIds[0] }, ungranted)

  // The second person confirms a number the requester replaced, and sees the earlier one.
  await h.command('contact.save', { id: birch.id, revision: birch.revision, kind: 'vendor', phone: '212-555-0166' }, ungranted)
  const { holdIds: [called] } = await h.command('check.issue', await issue([expense(birch.id, '900.00')]), ungranted)
  await h.command('check.record-callback', { id: called }, ungranted)
  const seen = at((await h.view('checks', reviewer)).holds, row => row.id === called)
  assert.deepEqual([seen.confirmPhone, seen.changes.map(x => [x.was, x.now, x.by])], [true, [['212-555-0155', '212-555-0166', 'keeper@example.test']]])
  assert.match((await h.command('check.approve-hold', { id: called }, reviewer, 409)).error, /212-555-0155 to 212-555-0166/)
  const confirmed = await h.command('check.approve-hold', { id: called, confirmedPhone: '212-555-0166' }, reviewer)
  assert.equal(confirmed.checks[0].payee, 'Birch Signs')
  const maple = await h.command('contact.save', { kind: 'vendor', name: 'Maple Signs' })
  await h.command('payment.record', { direction: 'paid', contactId: maple.id, date: '2026-09-01', amount: '45.00', bankAccountId: bank.id, method: 'ach', reference: 'M-1', allocations: [] })
  assert.equal((await h.command('check.issue', await issue([expense(maple.id, '900.00')]), ungranted)).checks[0].payee, 'Maple Signs')
}

async function billpayArchiveRestoresCheckSettingsPendingAndReleased(t) {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const { bank } = await checkAccount(h, acct['1000'])
  await h.command('check.first-payment-settings', { threshold: '50.00' })
  const reviewer = await h.member('reviewer@example.test', 'accountant', { canPost: true })
  async function holdCheck(name) {
    const vendor = await h.command('contact.save', { kind: 'vendor', name, phone: '212-555-0133' })
    const { profiles: [profile] } = await h.view('checks')
    const { holdIds: [id] } = await h.command('check.issue', { bankAccountId: bank.id, revision: profile.revision, date: '2026-09-02',
      items: [{ kind: 'expense', contactId: vendor.id, amount: '75.00', accountId: acct['6000'], description: 'Repair work', memo: 'Repair quote 29' }] })
    await h.command('check.record-callback', { id }, reviewer)
    return id
  }
  const released = await holdCheck('Paid Vendor')
  await h.command('check.approve-hold', { id: released }, h.owner, 403)
  const approver = await h.member('approver@example.test', 'accountant', { canPost: true })
  const batch = await h.command('check.approve-hold', { id: released }, approver)
  const pending = await holdCheck('Pending Vendor')
  const savedHolds = db => db.prepare('SELECT * FROM pt_first_check_holds ORDER BY id').all().then(r => r.results)
  const archiveDir = await mkdtemp(join(tmpdir(), 'pantry-check-holds-')); t.after(() => rm(archiveDir, { recursive: true, force: true }))
  const archive = join(archiveDir, 'books.rer')
  await recordHostedMigrations(h.db)
  await saveHostedArchive(h.db, archive, await h.bucket('PANTRY_DOCUMENTS'))

  const restored = await harness(); t.after(() => restored.close())
  assert.deepEqual((await restored.view('checks')).holds, [], 'a separate installation starts without the source tasks')
  await restored.command('check.approve-hold', { id: pending }, restored.owner, 409)
  await recordHostedMigrations(restored.db)
  const edge = cloudflareEdge(restored.db, await restored.bucket('PANTRY_DOCUMENTS'))
  await hostedRestoreCommand(['--input', archive, '--environment', 'ops-i987', '--yes'], { env: restoreEnvironment, fetch: edge.fetch })

  assert.deepEqual(await savedHolds(restored.db), await savedHolds(h.db))
  assert.deepEqual(await restored.view('checks'), await h.view('checks'))
  for (const id of [released, pending, batch.checks[0].id]) {
    assert.deepEqual(await restored.view(`activity?record=${id}`), await h.view(`activity?record=${id}`))
  }
  await restored.command('check.approve-hold', { id: pending }, restored.owner, 403)
  const newReviewer = await restored.member('restored-reviewer@example.test', 'accountant', { canPost: true })
  const next = await restored.command('check.approve-hold', { id: pending }, newReviewer)
  assert.deepEqual(next.checks.map(check => [check.number, check.payee]), [[3502, 'Pending Vendor']])
}

async function erasureAVendorErasureRemovesUnpostedCheckHolds(t) {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const { bank, profile } = await checkAccount(h, acct['1000'])
  await h.command('check.first-payment-settings', { threshold: '10.00' })
  async function eraseVendor(name, posted) {
    const vendor = await h.command('contact.save', { kind: 'vendor', name, phone: '212-555-0199' })
    if (posted) {
      const draft = await h.command('journal.save-draft', { date: '2026-09-02', memo: 'Vendor opening adjustment',
        lines: [{ accountId: acct['6000'], debit: '10.00', contactId: vendor.id }, { accountId: acct['3000'], credit: '10.00' }] })
      await h.command('journal.post', { id: draft.id, revision: draft.revision })
    }
    const { holdIds: [id] } = await h.command('check.issue', { bankAccountId: bank.id, revision: profile.revision, date: '2026-09-02',
      items: [{ kind: 'expense', contactId: vendor.id, amount: '20.00', accountId: acct['6000'], description: 'Call 212-555-0199' }] })
    const subject = { kind: 'contact', id: vendor.id }
    const preview = await h.command('erasure.preview', subject)
    assert.ok(preview.classes.some(c => c.table === 'pt_first_check_holds'))
    const receipt = await h.command('erasure.execute', { ...subject, fingerprint: preview.fingerprint, requester: 'Requester', channel: 'in-person', reason: 'Erase vendor personal data', confirm: 'ERASE' })
    const saved = await h.db.prepare('SELECT status, payload, phone_hash FROM pt_first_check_holds WHERE id = ?').bind(id).first()
    assert.deepEqual(saved, posted ? { status: 'cancelled', payload: null, phone_hash: null } : null)
    assert.equal(receipt.counts.pt_first_check_holds[posted ? 'rowsReplaced' : 'rowsRemoved'], 1)
    assert.deepEqual((await h.view('checks')).holds, [])
  }
  await eraseVendor('Unposted Vendor', false)
  await eraseVendor('Posted Vendor', true)
}
