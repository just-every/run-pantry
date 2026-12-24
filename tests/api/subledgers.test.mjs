import { refundProvider,recordedRefundJourney,stripeRefundScenario,creditRefundJourney } from './customer-refunds-journey.mjs'
import { lateDiscountJourney } from './late-discount-journey.mjs'
import { approvedWriteOffJourney } from './approved-write-off-journey.mjs'
import { lateFeeJourney } from './late-fee-journey.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { at, books, harness } from './harness.mjs'

async function setup(h) {
  const { acct } = await books(h)
  const tax = await h.command('tax-code.save', { name: 'New York City', rate: '8.875', accountId: acct['2200'] })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Willow Services', termsDays: 30 })
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'Brightline Software', termsDays: 15 })
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0.00' })
  return { acct, tax, customer, vendor, bank }
}
const journalOf = async (h, id) => at((await h.view('journal')).entries, e => e.id === id)

test('SALESTAX-003 certificates exempt only covered destinations, remind before expiry, stop stale approval and issue, and retain issued evidence', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct, tax, customer } = await setup(h)
  const { today } = await h.view('exemptions')
  const day = n => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
  const certificateBody = { customerId: customer.id, certificateNumber: 'NY-resale-17', states: ['NY'], validFrom: day(-30), expiresOn: day(10),
    name: 'resale-certificate.txt', mediaType: 'text/plain', base64: Buffer.from('Signed New York resale certificate for Willow Services').toString('base64') }
  await h.command('exemption.save', { ...certificateBody, base64: '' }, h.owner, 400)
  const cert = await h.command('exemption.save', certificateBody)
  const file = await h.send('/api/pantry/documents/' + cert.document_id, undefined, { cookie: h.owner })
  assert.equal(file.status, 200); assert.equal(file.value, Buffer.from(certificateBody.base64, 'base64').toString())
  const body = state => ({ customerId: customer.id, destinationState: state, issueDate: today, lines: [
    { description: 'Printed guides', quantity: '1', rate: '100.00', accountId: acct['4000'], taxCode: tax.id }] })
  let original = await h.command('invoice.save-draft', body('NY'))
  assert.deepEqual([original.tax_cents, original.lines[0].tax_code, original.lines[0].chosen_tax_code], [0, 'exempt', tax.id])
  assert.equal(original.exemption.documentId, cert.document_id)
  assert.deepEqual(original.exemption.states, ['NY'])
  const outside = await h.command('invoice.save-draft', body('NJ'))
  assert.equal(outside.tax_cents, 888); assert.equal(outside.exemption, null)
  original = await h.command('invoice.approve', { id: original.id, revision: original.revision })
  original = await h.command('invoice.issue', { id: original.id })
  const frozen = original.exemption
  await h.command('contact.save', { ...customer, id: customer.id, revision: customer.revision, kind: 'customer', email: 'ap@willow.example', termsDays: 30 })
  const sent = await h.command('invoice.send', { id: original.id })
  const customerPath = '/i/' + sent.invoice.link_token
  const customerPage = await h.send(customerPath)
  assert.equal(customerPage.status, 200); assert.ok(customerPage.value.includes(cert.certificate_number))
  const pdf = await h.send(customerPath + '/invoice.pdf')
  assert.equal(pdf.status, 200); assert.ok(pdf.value.includes(cert.certificate_number), 'the customer PDF cites the certificate')
  const awaitingApproval = await h.command('invoice.save-draft', body('NY'))
  let awaitingIssue = await h.command('invoice.save-draft', body('NY'))
  awaitingIssue = await h.command('invoice.approve', { id: awaitingIssue.id, revision: awaitingIssue.revision })
  await h.cron()
  const reminders = () => h.mail.filter(m => m.subject.includes('Exemption certificate'))
  assert.equal(reminders().length, 1)
  assert.deepEqual(reminders()[0].to, ['owner@example.test'])
  assert.ok(reminders()[0].text.includes(cert.expires_on) && reminders()[0].text.includes(customer.name))
  await h.cron(); assert.equal(reminders().length, 1, 'overlapping due runs send one expiry reminder')
  // Move the stored expiry into the past to represent time passing, without a
  // clock override or alternate application path; actions still use real HTTP.
  await h.db.prepare('UPDATE pt_exemption_certificates SET expires_on = ? WHERE id = ?').bind(day(-1), cert.id).run()
  const refused = await h.command('invoice.approve', { id: awaitingApproval.id, revision: awaitingApproval.revision }, h.owner, 409)
  assert.match(refused.error, /certificate expired or was replaced/)
  await h.command('invoice.issue', { id: awaitingIssue.id }, h.owner, 409)
  const expired = await h.command('invoice.save-draft', body('NY'))
  assert.equal(expired.tax_cents, 888); assert.equal(expired.exemption, null)
  const corrected = await h.command('invoice.save-draft', { ...body('NY'), id: awaitingIssue.id, revision: awaitingIssue.revision })
  assert.equal(corrected.status, 'draft'); assert.equal(corrected.tax_cents, 888)
  assert.equal(corrected.lines[0].chosen_tax_code, tax.id)
  const renewal = await h.command('exemption.save', { ...certificateBody, replacesId: cert.id, expiresOn: day(365), base64: Buffer.from('Renewed certificate evidence').toString('base64') })
  const renewed = await h.command('invoice.save-draft', body('NY'))
  assert.equal(renewed.tax_cents, 0); assert.equal(renewed.exemption.documentId, renewal.document_id)
  const unchanged = at((await h.view('sales')).invoices, i => i.id === original.id)
  assert.equal(unchanged.status, 'issued'); assert.equal(unchanged.tax_cents, 0)
  assert.deepEqual(unchanged.exemption, frozen, 'issued invoice keeps the cited document, coverage and expiry after renewal')
})

test('PAN-04 invoices are drafted, approved and issued; unknown tax stops approval; credits reduce what is owed', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct, tax, customer, bank } = await setup(h)
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  let inv = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-02', lines: [
    { description: 'Brand workshop', quantity: '8', rate: '175.00', accountId: acct['4000'], taxCode: 'exempt' },
    { description: 'Printed style guides', quantity: '2', rate: '200.00', accountId: acct['4000'], taxCode: '' }] }, bea)
  assert.equal(inv.due_date, '2026-10-02')
  const refused = await h.send('/api/pantry/command/invoice.approve', { id: inv.id, revision: inv.revision }, { cookie: ann })
  assert.equal(refused.status, 409); assert.match(refused.value.error, /Tax treatment needed before approval: line 2/)
  inv = await h.command('invoice.save-draft', { id: inv.id, revision: inv.revision, customerId: customer.id, issueDate: '2026-09-02', lines: [
    { description: 'Brand workshop', quantity: '8', rate: '175.00', accountId: acct['4000'], taxCode: 'exempt' },
    { description: 'Printed style guides', quantity: '2', rate: '200.00', accountId: acct['4000'], taxCode: tax.id }] }, bea)
  assert.deepEqual([inv.subtotal_cents, inv.tax_cents, inv.total_cents], [180000, 3550, 183550])
  await h.command('invoice.approve', { id: inv.id, revision: inv.revision }, bea, 403)
  const approved = await h.command('invoice.approve', { id: inv.id, revision: inv.revision }, ann)
  await h.command('invoice.issue', { id: inv.id }, h.owner, 200)
  const issued = at((await h.view('sales')).invoices, i => i.id === inv.id)
  assert.equal(issued.status, 'issued'); assert.equal(issued.open_cents, 183550); assert.equal(approved.approved_by, 'ann@example.test')
  const je = await journalOf(h, issued.journal_id)
  assert.deepEqual(je.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]), [['1200', 183550, 0], ['4000', 0, 140000], ['4000', 0, 40000], ['2200', 0, 3550]])
  await h.command('invoice.save-draft', { id: inv.id, revision: issued.revision, customerId: customer.id, issueDate: '2026-09-02', lines: [{ description: 'x', quantity: '1', rate: '1.00', accountId: acct['4000'], taxCode: 'exempt' }] }, bea, 409)
  // A credit for part of it, approved and issued, applies to the invoice.
  const credit = await h.command('invoice.save-draft', { kind: 'credit', creditFor: inv.id, customerId: customer.id, issueDate: '2026-09-20', lines: [{ description: 'Workshop hour not delivered', quantity: '1', rate: '175.00', accountId: acct['4000'], taxCode: 'exempt' }] }, bea)
  const ca = await h.command('invoice.approve', { id: credit.id, revision: credit.revision }, ann)
  await h.command('invoice.issue', { id: ca.id }, bea)
  const after = at((await h.view('sales')).invoices, i => i.id === inv.id)
  assert.equal(after.open_cents, 183550 - 17500)
  const ar = await h.view('reports/receivables?to=2026-09-30')
  assert.equal(ar.itemsTotal, 166050); assert.ok(ar.agrees, 'receivables agree to the control account')
  // Editing an approved invoice returns it to draft; approval covered the old version.
  let second = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-25', lines: [{ description: 'Retainer', quantity: '1', rate: '500.00', accountId: acct['4000'], taxCode: 'exempt' }] }, bea)
  second = await h.command('invoice.approve', { id: second.id, revision: second.revision }, ann)
  second = await h.command('invoice.save-draft', { id: second.id, revision: second.revision, customerId: customer.id, issueDate: '2026-09-25', lines: [{ description: 'Retainer', quantity: '1', rate: '5000.00', accountId: acct['4000'], taxCode: 'exempt' }] }, bea)
  assert.equal(second.status, 'draft')
  await h.command('invoice.issue', { id: second.id }, bea, 409)
  // Whoever last changed an invoice is its preparer and cannot approve that version.
  second = await h.command('invoice.save-draft', { id: second.id, revision: second.revision, customerId: customer.id, issueDate: '2026-09-25', lines: [{ description: 'Retainer', quantity: '1', rate: '9000.00', accountId: acct['4000'], taxCode: 'exempt' }] }, ann)
  assert.equal(second.prepared_by, 'ann@example.test')
  await h.command('invoice.approve', { id: second.id, revision: second.revision }, ann, 403)
  await lateFeeJourney({ h, acct, customer, bea, ann })
  await approvedWriteOffJourney({ h, acct, customer, bea, ann, bank })
  await lateDiscountJourney({ h, acct, customer, bank, ann })
})

test('PAN-05 bills post to payables with their evidence; a bill without evidence is a close exception until resolved', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct, vendor } = await setup(h)
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'INV-88', billDate: '2026-09-01', lines: [{ description: 'Design suite', accountId: acct['6200'], amount: '540.00' }, { description: 'Seats', accountId: acct['6200'], amount: '100.00' }], post: true }, bea)
  assert.equal(bill.status, 'posted'); assert.equal(bill.due_date, '2026-09-16'); assert.equal(bill.open_cents, 64000)
  await h.command('bill.save', { vendorId: vendor.id, reference: 'INV-88', billDate: '2026-09-02', lines: [{ description: 'Again', accountId: acct['6200'], amount: '640.00' }], post: true }, bea, 409)
  const je = await journalOf(h, bill.journal_id)
  assert.deepEqual(je.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]), [['6200', 54000, 0], ['6200', 10000, 0], ['2000', 0, 64000]])
  const evidence = async () => at((await h.view('close/2026-09')).checks, c => c.key === 'evidence')
  assert.equal((await evidence()).ok, false); assert.equal((await evidence()).items[0].id, bill.id)
  await h.command('document.upload', { name: 'inv-88.pdf', mediaType: 'application/pdf', base64: Buffer.from('%PDF-1.4 INV-88').toString('base64'), linkedKind: 'bill', linkedId: bill.id }, bea)
  assert.equal((await evidence()).ok, true)
  const draft = await h.command('bill.save', { vendorId: vendor.id, reference: 'INV-91', billDate: '2026-09-12', lines: [{ description: 'Fonts', accountId: acct['6200'], amount: '80.00' }] }, bea)
  assert.equal(draft.status, 'draft'); assert.equal(draft.journal_id, null)
  const recorded = await h.command('bill.record', { id: draft.id, revision: draft.revision }, bea)
  assert.equal((await evidence()).ok, false)
  await h.command('bill.waive-evidence', { id: recorded.id, revision: recorded.revision, reason: 'Vendor portal receipt unavailable' }, bea, 403)
  await h.command('bill.waive-evidence', { id: recorded.id, revision: recorded.revision, reason: 'Vendor portal receipt unavailable' }, ann)
  assert.equal((await evidence()).ok, true)
  const ap = await h.view('reports/payables?to=2026-09-30')
  assert.equal(ap.itemsTotal, 72000); assert.ok(ap.agrees)
})

test('PAN-06 payments made outside Pantry are recorded and allocated to open items without moving money', async t => {
  const provider = refundProvider()
  const h = await harness({ outbound: provider.outbound, clock: '2026-10-26T12:00:00Z' }); t.after(() => h.close())
  const { acct, customer, vendor, bank } = await setup(h)
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  const inv = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-02', lines: [{ description: 'Workshop', quantity: '1', rate: '1000.00', accountId: acct['4000'], taxCode: 'exempt' }] }, bea)
  await h.command('invoice.approve', { id: inv.id, revision: inv.revision }, ann)
  await h.command('invoice.issue', { id: inv.id }, bea)
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-10', amount: '600.00', bankAccountId: bank.id, allocations: [{ targetId: inv.id, amount: '700.00' }] }, bea, 400)
  const pay = await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-10', amount: '1200.00', bankAccountId: bank.id, reference: 'ACH 5521', allocations: [{ targetId: inv.id, amount: '400.00' }] }, bea)
  const je = await journalOf(h, pay.journal_id)
  assert.deepEqual(je.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]), [['1000', 120000, 0], ['1200', 0, 120000]])
  let ar = await h.view('reports/receivables?to=2026-09-30')
  assert.deepEqual([ar.itemsTotal, ar.unapplied, ar.subledger], [60000, 80000, -20000]); assert.ok(ar.agrees, 'unapplied cash keeps the control account in agreement')
  await h.command('payment.allocate', { paymentId: pay.id, date: '2026-09-11', allocations: [{ targetId: inv.id, amount: '700.00' }] }, bea, 400)
  await h.command('payment.allocate', { paymentId: pay.id, date: '2026-09-11', allocations: [{ targetId: inv.id, amount: '600.00' }] }, bea)
  assert.equal(at((await h.view('sales')).invoices, i => i.id === inv.id).open_cents, 0)
  ar = await h.view('reports/receivables?to=2026-09-30')
  assert.deepEqual([ar.itemsTotal, ar.unapplied], [0, 20000]); assert.ok(ar.agrees)
  await recordedRefundJourney({h,pay,customer,bank,bea,ann})
  const paid = await stripeRefundScenario({h,acct,key:'synthetic-pantry-1010',createIntent:async({amount,invoiceId})=>{const intent={id:'synthetic-pantry-intent-1',status:'succeeded',amount_received:amount,currency:'usd',metadata:{pantry_invoice:invoiceId}};provider.intents.set(intent.id,intent);return intent}})
  await creditRefundJourney({h,acct,bank,provider,paid})
  // Paying a vendor, then reversing that payment, reopens the bill.
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'INV-88', billDate: '2026-09-01', lines: [{ description: 'Suite', accountId: acct['6200'], amount: '640.00' }], post: true }, bea)
  const out = await h.command('payment.record', { direction: 'paid', contactId: vendor.id, date: '2026-09-12', amount: '640.00', bankAccountId: bank.id, allocations: [{ targetId: bill.id, amount: '640.00' }] }, bea)
  assert.equal(at((await h.view('sales')).bills, b => b.id === bill.id).open_cents, 0)
  await h.command('journal.reverse', { id: out.journal_id, date: '2026-09-13', memo: 'Payment bounced' }, ann)
  assert.equal(at((await h.view('sales')).bills, b => b.id === bill.id).open_cents, 64000)
  assert.ok((await h.view('reports/payables?to=2026-09-30')).agrees)
})

test('BILL-002 manual and integration bills obey amount/vendor/account/class rules, exact revision approval, signed-in reminder and edit reapproval', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct, vendor, bank } = await setup(h)
  const bea = await h.member('bill-preparer@example.test', 'bookkeeper'), ann = await h.member('bill-reviewer@example.test', 'accountant', { canPost: true })
  const viewer = await h.member('bill-viewer@example.test', 'viewer')
  await h.command('capture-approval-rule.save', { minimum: '2500.00' })
  const fields = { vendorId: vendor.id, reference: 'BL-3100', billDate: '2026-09-15', className: 'Studio', lines: [{ description: 'Annual software subscription', accountId: acct['6200'], amount: '3100.00' }] }
  await h.command('bill.save', { ...fields, post: true }, bea, 409)
  let high = await h.command('bill.save', fields, bea)
  const low = await h.command('bill.save', { ...fields, reference: 'BL-900', lines: [{ ...fields.lines[0], amount: '900.00' }], post: true }, bea)
  assert.equal(low.status, 'posted')
  const byId = async id => at((await h.view('sales')).bills, b => b.id === id)
  assert.equal((await byId(high.id)).owner_required, true)
  await h.command('bill.record', { id: high.id, revision: high.revision }, bea, 409)
  await h.command('bill.approve', { id: high.id, revision: high.revision }, ann, 403)
  await h.command('bill.approve', { id: high.id, revision: high.revision }, viewer, 403)
  await h.command('bill.approve', { id: high.id, revision: 'stale' }, h.owner, 409)
  await h.command('document.upload', { name: 'BL-3100.pdf', mediaType: 'application/pdf', base64: Buffer.from('%PDF-1.4 Brightline annual software $3100.00').toString('base64'), linkedKind: 'bill', linkedId: high.id }, bea)
  const age = () => h.db.prepare('UPDATE pt_bills SET updated_at = ? WHERE id = ?').bind(new Date(Date.now() - 86_401_000).toISOString(), high.id).run()
  await age(); await h.cron(); await h.cron()
  const reminders = () => h.mail.filter(m => m.subject === 'Pantry: bill needs approval')
  assert.equal(reminders().length, 1)
  const link = reminders()[0].text.match(/http:\/\/[^\s]+\/app\/sales\/bill\/[^\s]+/)[0]
  assert.equal(link, `${h.origin}/app/sales/bill/${high.id}`)
  assert.equal((await h.send('/api/pantry/sales')).status, 401, 'email review grants no anonymous access')
  high = await h.command('bill.approve', { id: high.id, revision: high.revision })
  assert.equal(high.approved_revision, high.revision)
  await age(); await h.cron(); assert.equal(reminders().length, 1)
  const oldRevision = high.revision
  high = await h.command('bill.update', { ...fields, id: high.id, revision: high.revision, lines: [{ ...fields.lines[0], description: 'Annual subscription, corrected coding' }] }, bea)
  assert.notEqual(high.revision, oldRevision); assert.equal(high.approved_by, null); assert.equal(high.approved_revision, null)
  await h.command('bill.record', { id: high.id, revision: high.revision }, bea, 409)
  await h.command('bill.update', { ...fields, id: high.id, revision: oldRevision }, bea, 409)
  await h.cron(); assert.equal(reminders().length, 1, 'edited revision gets a fresh day')
  await age(); await h.cron(); assert.equal(reminders().length, 2)
  high = await h.command('bill.approve', { id: high.id, revision: high.revision })
  const history = await h.view(`vendors/${vendor.id}/history`, ann)
  assert.equal(history.summary.billed_cents, 90000)
  assert.equal(at(history.rows, r => r.id === high.id).documents[0].name, 'BL-3100.pdf')
  assert.equal(at(history.rows, r => r.id === high.id).coding[0].account_id, acct['6200'])
  assert.equal(at(history.rows, r => r.id === low.id).balance_cents, 90000)
  high = await h.command('bill.record', { id: high.id, revision: high.revision }, bea)
  assert.equal(high.status, 'posted'); assert.equal(high.documents.length, 1)
  await h.cron(); assert.equal(reminders().length, 2, 'posted bills are not reminded')
  const ap = await h.view('reports/payables?to=2026-09-30'); assert.equal(ap.itemsTotal, 400000); assert.ok(ap.agrees)
  const payment = await h.command('payment.record', { direction: 'paid', contactId: vendor.id, date: '2026-09-20', amount: '100.00', bankAccountId: bank.id, allocations: [{ targetId: low.id, amount: '100.00' }] }, bea)
  await h.command('vendor-credit.record', { vendorId: vendor.id, date: '2026-09-20', amount: '50.00', reference: 'BL-CREDIT', accountId: acct['6200'], allocations: [{ targetId: low.id, amount: '50.00' }] }, bea)
  let context = await h.view(`vendors/${vendor.id}/history`, ann)
  assert.deepEqual([context.summary.billed_cents, context.summary.paid_cents, context.summary.credited_cents, context.summary.net_payable_cents], [400000, 10000, 5000, 385000])
  assert.equal(at(context.rows, r => r.id === low.id).allocations.length, 2)
  await h.command('journal.reverse', { id: payment.journal_id, date: '2026-09-21', memo: 'Returned vendor payment' }, ann)
  context = await h.view(`vendors/${vendor.id}/history`, ann)
  assert.deepEqual([context.summary.paid_cents, context.summary.net_payable_cents], [0, 395000])
  assert.equal(at(context.rows, r => r.id === payment.id).status, 'Reversed')
  const credential = await h.command('integration.create', { name: 'BILL-002 purchase source', scopes: ['bills:write', 'post'] })
  const refused = await h.send('/api/pantry/integration/v1/bills', { ...fields, reference: 'INTEGRATION-RULE', post: true }, { headers: { authorization: `Bearer ${credential.token}`, 'idempotency-key': 'bill-002-owner-rule' } })
  assert.equal(refused.status, 409, JSON.stringify(refused.value))
  const activity = await h.view(`activity?kind=bill&record=${high.id}`)
  assert.ok(activity.audit.some(e => e.action === 'bill.approve'))

  const other = await h.command('contact.save', { kind: 'vendor', name: 'Unrelated Supplies', termsDays: 30 })
  const small = { ...fields, vendorId: other.id, reference: 'SMALL-1', lines: [{ ...fields.lines[0], amount: '10.00' }], className: 'Field' }
  await h.command('capture-approval-rule.save', { minimum: '0', vendorId: vendor.id })
  await h.command('bill.save', { ...fields, reference: 'VENDOR-RULE', lines: small.lines, post: true }, bea, 409)
  await h.command('capture-approval-rule.save', { minimum: '0', accountId: acct['6300'] })
  await h.command('bill.save', { ...small, lines: [{ ...small.lines[0], accountId: acct['6300'] }], post: true }, bea, 409)
  await h.command('capture-approval-rule.save', { minimum: '0', className: 'Field' })
  await h.command('bill.save', { ...small, post: true }, bea, 409)
  // One line of the class is enough, whoever enters the bill.
  const byLine = { ...small, reference: 'LINE-CLASS', className: 'Office', lines: [small.lines[0], { ...small.lines[0], className: 'Field' }] }
  await h.command('bill.save', { ...byLine, post: true }, bea, 409)
  assert.equal((await h.send('/api/pantry/integration/v1/bills', { ...byLine, post: true }, { headers: { authorization: `Bearer ${credential.token}`, 'idempotency-key': 'bill-002-line-class' } })).status, 409)
  const waiting = await h.command('bill.save', byLine, bea)
  assert.equal(at((await h.view('sales')).bills, b => b.id === waiting.id).owner_required, true)
  await h.command('bill.approve', { id: waiting.id, revision: waiting.revision }, ann, 403)
  const lineClass = await h.command('bill.approve', { id: waiting.id, revision: waiting.revision })
  await h.command('bill.record', { id: lineClass.id, revision: lineClass.revision }, bea)
  const noRule = await h.command('bill.save', { ...small, className: 'Office', post: true }, bea)
  assert.equal(noRule.status, 'posted')
})

test('ITEM-001 products and services carry income accounts and tax categories onto invoices and recurring templates, report sales by item on both bases, and an inactive item is refused on new invoices but kept on old ones', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct, tax: city, customer, bank } = await setup(h)
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  const state = await h.command('tax-code.save', { name: 'New York State', rate: '4', accountId: acct['2200'] })
  const training = await h.command('account.save', { code: '4100', name: 'Training revenue', type: 'income' })
  const products = await h.command('account.save', { code: '4200', name: 'Product sales', type: 'income' })
  // Three items with different income accounts and tax categories.
  const design = await h.command('item.save', { name: 'Brand design hour', kind: 'service', rate: '150.00', accountId: acct['4000'], taxCategory: 'non-taxable' }, bea)
  const workshop = await h.command('item.save', { name: 'Team workshop', kind: 'service', description: 'Half-day brand workshop', rate: '900.00', accountId: training.id, taxCategory: 'taxable', taxCode: state.id }, bea)
  let guides = await h.command('item.save', { name: 'Printed style guide', kind: 'non-inventory', sku: 'PSG-1', rate: '40.00', accountId: products.id, taxCategory: 'taxable', taxCode: city.id }, bea)
  await h.command('item.save', { name: 'printed STYLE guide', rate: '1.00', accountId: acct['4000'], taxCategory: 'taxable' }, bea, 409)
  await h.command('item.save', { name: 'Inventory chair', kind: 'inventory', rate: '1.00', accountId: acct['4000'], taxCategory: 'taxable' }, bea, 400)
  assert.deepEqual((await h.view('state')).items.map(i => i.name), ['Brand design hour', 'Printed style guide', 'Team workshop'])
  // An item's own account and taxability apply; a line cannot move it to another income account or tax a non-taxable item.
  const draft = lines => h.send('/api/pantry/command/invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-02', lines }, { cookie: bea })
  assert.match((await draft([{ itemId: design.id, quantity: '1', taxCode: city.id }])).value.error, /Brand design hour is not taxable/)
  assert.match((await draft([{ itemId: workshop.id, quantity: '1', accountId: acct['4000'] }])).value.error, /Team workshop posts to its own income account/)
  assert.equal((await draft([{ itemId: 'nope', quantity: '1' }])).status, 400)
  let inv = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-02', lines: [
    { itemId: design.id, quantity: '10' }, { itemId: workshop.id, quantity: '1' }, { itemId: guides.id, quantity: '5' },
    { description: 'Rush fee', quantity: '1', rate: '100.00', accountId: acct['4000'], taxCode: 'exempt' }] }, bea)
  assert.deepEqual(inv.lines.map(l => [l.item_id, l.description, l.account_id, l.tax_code, l.amount_cents, l.tax_cents]), [
    [design.id, 'Brand design hour', acct['4000'], 'exempt', 150000, 0], [workshop.id, 'Half-day brand workshop', training.id, state.id, 90000, 3600],
    [guides.id, 'Printed style guide', products.id, city.id, 20000, 1775], [null, 'Rush fee', acct['4000'], 'exempt', 10000, 0]])
  assert.deepEqual([inv.subtotal_cents, inv.tax_cents, inv.total_cents], [270000, 5375, 275375])
  inv = await h.command('invoice.approve', { id: inv.id, revision: inv.revision }, ann)
  inv = await h.command('invoice.issue', { id: inv.id }, bea)
  assert.deepEqual((await journalOf(h, inv.journal_id)).lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]),
    [['1200', 275375, 0], ['4000', 0, 150000], ['4100', 0, 90000], ['4200', 0, 20000], ['4000', 0, 10000], ['2200', 0, 5375]])
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-15', amount: '2753.75', bankAccountId: bank.id, allocations: [{ targetId: inv.id, amount: '2753.75' }] }, bea)
  // A typed rate overrides the item's default rate.
  let second = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-20', lines: [{ itemId: guides.id, quantity: '10', rate: '35.00' }] }, bea)
  assert.equal(second.lines[0].amount_cents, 35000)
  second = await h.command('invoice.approve', { id: second.id, revision: second.revision }, ann)
  await h.command('invoice.issue', { id: second.id }, bea)
  // A recurring template picks an item and keeps it on each invoice it creates.
  await h.command('recurring.save', { customerId: customer.id, startDate: '2026-09-01', endDate: '2026-10-31', every: 1, unit: 'month', mode: 'draft', lines: [{ itemId: design.id, quantity: '4' }] }, bea)
  await h.cron()
  const sales = await h.view('sales')
  assert.deepEqual(sales.recurring[0].lines.map(l => [l.itemId, l.accountId, l.taxCode, l.rate]), [[design.id, acct['4000'], 'exempt', '150.00']])
  const generated = sales.invoices.filter(i => i.recurring_id)
  assert.equal(generated.length, 2)
  for (const g of generated) assert.deepEqual(g.lines.map(l => [l.item_id, l.account_id, l.amount_cents]), [[design.id, acct['4000'], 60000]])
  // Deactivated: refused on a new invoice, kept on the issued ones, and still creditable.
  guides = await h.command('item.save', { id: guides.id, revision: guides.revision, name: guides.name, kind: guides.kind, sku: guides.sku, rate: '40.00', accountId: products.id, taxCategory: 'taxable', taxCode: city.id, active: false }, bea)
  assert.equal(guides.active, 0)
  assert.match((await draft([{ itemId: guides.id, quantity: '1' }])).value.error, /Printed style guide is inactive/)
  assert.equal(at((await h.view('sales')).invoices, i => i.id === inv.id).lines[2].item_id, guides.id)
  const credit = await h.command('invoice.save-draft', { kind: 'credit', creditFor: second.id, customerId: customer.id, issueDate: '2026-09-25', lines: [{ itemId: guides.id, quantity: '1', rate: '35.00' }] }, bea)
  await h.command('invoice.issue', { id: (await h.command('invoice.approve', { id: credit.id, revision: credit.revision }, ann)).id }, bea)
  // Sales by item ties to profit and loss income on both bases; the declared cash method is the default.
  const SEP = 'from=2026-09-01&to=2026-09-30'
  const byItem = r => Object.fromEntries(r.rows.map(x => [x.name, x.amount]))
  const accrual = await h.view(`reports/sales-by-item?${SEP}&basis=accrual`)
  assert.deepEqual(byItem(accrual), { 'Brand design hour': 150000, 'Printed style guide': 20000 + 35000 - 3500, 'Team workshop': 90000, 'No item (other income)': 10000 })
  assert.equal(accrual.total, (await h.view(`reports/profit-and-loss?${SEP}&basis=accrual`)).totalIncome)
  const cash = await h.view(`reports/sales-by-item?${SEP}`)
  assert.equal(cash.basis, 'cash')
  assert.deepEqual(byItem(cash), { 'Brand design hour': 150000, 'Printed style guide': 20000, 'Team workshop': 90000, 'No item (other income)': 10000 })
  assert.equal(cash.total, (await h.view(`reports/profit-and-loss?${SEP}&basis=cash`)).totalIncome)
  const csv = await h.send(`/api/pantry/reports/sales-by-item/export?${SEP}&basis=accrual&format=csv`, undefined, { cookie: h.owner })
  assert.match(csv.value, /"Printed style guide · PSG-1","","515.00","Accrual basis"/)
})


test('REPORT-005 / BILL-001 captured bill visits every lifecycle state, credits and three recurring rent drafts keep payables tied', async t => {
  const h = await harness(); t.after(() => h.close())
  h.capture = async form => {
    const response = await fetch(`${h.origin}/api/pantry/receipts/capture`, { method: 'POST', headers: { origin: h.origin, cookie: h.owner }, body: form })
    assert.equal(response.status, 200, await response.clone().text()); return response.json()
  }
  const { billLifecycleScenario } = await import('./bill-lifecycle-scenario.mjs')
  const { billId } = await billLifecycleScenario(h)
  const record = await h.view(`reports/record/bill/${billId}`)
  const captured = record.audit.find(a => a.action === 'capture-draft.post')
  assert.ok(captured?.approval)
  assert.equal(captured.approval.action, 'approve-document-draft')
  assert.equal(captured.approval.subject_revision, JSON.parse(captured.detail).revision)
  assert.ok(record.audit.some(a => a.action === 'capture-draft.approve'))
  assert.ok(record.approvals.some(a => a.id === captured.approval.id))

  const viewer = await h.member('bills-viewer@example.test', 'viewer')
  await h.command('bill.schedule', { id: billId, date: '2026-09-30' }, viewer, 403)
  await h.command('recurring-bill.generate', { through: '2026-09-30' }, viewer, 403)
  const audit = (await h.view('activity')).audit
  assert.ok(audit.some(a => a.action === 'bill.submit'))
  assert.ok(audit.some(a => a.action === 'bill.payment-planned' && JSON.parse(a.detail).movesMoney === false))
})

test('ACCESS-003 owner limits, exact atomic self-issue, second-person corrections, templates and discount authority through HTTP', async t => {
  // Midday UTC is also October 31 in the business's America/New_York zone.
  const h = await harness({ clock: '2026-10-31T12:00:00Z' }); t.after(() => h.close())
  await (await import('./access003-journey.mjs')).access003Journey(h)
})


test('VENDOR-001 preferences and period purchases preserve whole-history payable balances', async t => {
  const h=await harness();t.after(()=>h.close())
  const {acct,vendor,bank}=await setup(h)
  const edited=await h.command('contact.save',{id:vendor.id,revision:vendor.revision,kind:'vendor',defaultAccountId:acct['6200'],defaultClass:'Studio',vendorTaxBox:'MISC-1',paymentProvider:'Recorded bill provider',providerPaymentMethod:'ach',contacts:[{name:'Accounts team',email:'accounts@example.test',phone:'555-0100',roles:['primary']}]})
  assert.equal(edited.name,vendor.name);assert.equal(edited.terms_days,15)
  await h.command('contact.save',{id:vendor.id,revision:vendor.revision,kind:'vendor',name:vendor.name},h.owner,409)
  await h.command('contact.save',{id:vendor.id,revision:edited.revision,kind:'vendor',vendorTaxBox:'MISC-99'},h.owner,400)
  const bill=async(date,amount)=>h.command('bill.save',{vendorId:vendor.id,reference:`Synthetic ${date}`,billDate:date,lines:[{description:'Service',accountId:acct['6200'],amount}],post:true})
  for (const month of ['02','03','04','05','06','07','08','10','11','12']) await bill(`2026-${month}-10`,'10.00')
  await bill('2026-01-10','100.00');const september=await bill('2026-09-10','300.00')
  await h.command('payment.record',{direction:'paid',contactId:vendor.id,date:'2026-09-15',amount:'80.00',bankAccountId:bank.id,method:'ach',allocations:[{targetId:september.id,amount:'80.00'}]})
  await h.command('vendor-credit.record',{vendorId:vendor.id,date:'2026-09-18',amount:'20.00',reference:'Returned service',accountId:acct['6200'],allocations:[{targetId:september.id,amount:'20.00'}]})
  const expense=await h.command('journal.save-draft',{date:'2026-09-20',memo:'Synthetic vendor expense',lines:[{accountId:acct['6200'],contactId:vendor.id,debit:'10.00'},{accountId:acct['1000'],credit:'10.00'}]})
  await h.command('journal.post',{id:expense.id,revision:expense.revision})
  const whole=await h.view(`vendors/${vendor.id}/history?from=2026-01-01&to=2026-12-31`),month=await h.view(`vendors/${vendor.id}/history?from=2026-09-01&to=2026-09-30`)
  assert.equal(whole.spend.net_purchases_cents,48000);assert.equal(month.spend.net_purchases_cents,28000);assert.equal(month.spend.paid_cents,8000)
  assert.equal(whole.summary.net_payable_cents,40000);assert.deepEqual(month.summary,whole.summary)
  assert.equal(month.rows.length,14);assert.equal(month.vendor.account_code,'6200');assert.equal(month.vendor.vendor_tax_box,'MISC-1');assert.equal(month.vendor.provider_payment_method,'ach');assert.equal(month.vendor.contacts[0].email,'accounts@example.test')
  assert.equal(month.spend.expense_cents,29000);assert.equal(whole.spend.expense_cents,49000)
  for(const row of whole.rows){const [kind,id]=new URL(row.href,h.origin).searchParams.get('record').split(':');await h.view(`/reports/record/${kind}/${id}`.slice(1))}
  const ap=await h.view('/reports/payables?to=2026-12-31'.slice(1));assert.equal(ap.itemsTotal,month.summary.net_payable_cents)
  await h.command('contractor.save',{contactId:vendor.id,is1099:true,legalName:'Brightline Software',tinKind:'ein',tin:'000000123',address:'1 Example Street',city:'Albany',state:'NY',zip:'12207'})
  const bookkeeper=await h.member('synthetic-pantry-1@example.test','bookkeeper'),record=await h.view(`vendors/${vendor.id}/history?from=2026-09-01&to=2026-09-30`,bookkeeper)
  assert.equal(record.vendor.tin,'•••••0123');assert.equal(record.vendor.is_1099,1);assert.equal(record.vendor.vendor_tax_box,'MISC-1');assert.equal(record.vendor.terms_days,15);assert.equal(record.vendor.default_class,'Studio')
  assert.deepEqual(record.summary,month.summary);assert.ok(!JSON.stringify(record).includes('000000123'),'the bookkeeper reads the vendor record with the TIN masked, never in full')
  await h.view(`vendors/${vendor.id}/history?from=2026-10-01&to=2026-09-01`,h.owner,400)
  assert.equal((await h.send(`/api/pantry/vendors/${vendor.id}/history`)).status,401)
})

test('INVOICE-007 a marked bill line and categorized bank expense wait for their customer and are invoiced once', async t => {
  const h = await harness(); t.after(() => h.close())
  const { acct, customer, vendor, bank } = await setup(h)
  const bookkeeper = await h.member('expenses@example.test', 'bookkeeper')
  const sales = await h.member('sales@example.test', 'sales')
  const other = await h.command('contact.save', { kind: 'customer', name: 'Other customer' })
  const project = await h.command('time-project.save', { customerId: customer.id, name: 'Studio fit-out' })
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'FIT-OUT', billDate: '2026-09-02',
    lines: [{ description: 'Installation materials', accountId: acct['6200'], amount: '400' }], post: true }, bookkeeper)
  await h.command('statement.import', { bankAccountId: bank.id, fileName: 'checking.csv',
    content: 'Posting Date,Description,Amount\n09/03/2026,Local delivery,-400.00\n09/03/2026,Other delivery,-25.00\n09/03/2026,Mixed purchase,-25.00\n',
    opening: '0', closing: '-450', start: '2026-09-01', end: '2026-09-30', confirmLast4: '4821' })
  const bankLines = (await h.view('bank/lines')).lines
  const deliveries = bankLines.filter(l => l.description.endsWith('delivery'))
  const bankLine = at(deliveries, l => l.description === 'Local delivery')
  const mixed = at(bankLines, l => l.description === 'Mixed purchase')
  const markBank = { id: bankLine.id, projectId: project.id, description: 'Local delivery' }
  await h.command('bank-line.mark-billable', markBank, bookkeeper, 409)
  const categorize = () => h.command('match.approve', { bankLineIds: deliveries.map(l => l.id),
    create: [{ type: 'fee', accountId: acct['6200'], amount: '425', direction: 'out' }] }, bookkeeper)
  const match = await categorize()
  await h.command('bank-rule.save', { name: 'Mixed expense and equipment', descriptionContains: 'Mixed purchase',
    direction: 'out', fileExisting: true, splits: [{ accountId: acct['6200'], percent: '80' }, { accountId: acct['1500'], percent: '20' }] })
  const mixedFiled = at((await h.view('bank/lines')).lines, l => l.id === mixed.id)
  assert.ok(mixedFiled.match_id, 'the mixed outflow has a real category posting')
  assert.equal(mixedFiled.expense_eligible, 0)
  await h.command('bank-line.mark-billable', { ...markBank, id: mixed.id }, bookkeeper, 409)

  const markBill = { id: bill.lines[0].id, customerId: customer.id, markup: '10', description: 'Installation materials' }
  assert.equal((await h.send('/api/pantry/billable-expenses?customerId=' + customer.id)).status, 401)
  assert.equal((await h.send('/api/pantry/command/bill.mark-line-billable', markBill)).status, 401)
  await h.db.prepare("INSERT INTO pt_periods (id,start_date,end_date,status,revision) VALUES ('2026-09','2026-09-01','2026-09-30','locked','expense-lock')").run()
  for (const [op, input] of [['bill.mark-line-billable', markBill], ['bank-line.mark-billable', markBank]]) {
    assert.match((await h.command(op, input, bookkeeper, 409)).error, /September 2026.*locked/)
  }
  await h.db.prepare("DELETE FROM pt_periods WHERE revision = 'expense-lock'").run()
  await h.command('bill.mark-line-billable', { ...markBill, customerId: other.id, projectId: project.id }, bookkeeper, 400)
  const billExpense = await h.command('bill.mark-line-billable', markBill, bookkeeper)
  let bankExpense = await h.command('bank-line.mark-billable', markBank, bookkeeper)
  const waiting = async (id, actor = bookkeeper) => (await h.view('billable-expenses?customerId=' + id, actor)).expenses
  assert.deepEqual((await waiting(customer.id)).map(e => [e.id, e.cost_cents, e.charge_cents, e.project_name]), [
    [billExpense.id, 40000, 44000, null], [bankExpense.id, 40000, 40000, project.name],
  ])
  assert.deepEqual(await waiting(other.id), [])
  await h.view('billable-expenses?customerId=' + customer.id, sales, 403)
  const clerk = await h.member('expense-clerk@example.test', 'payables-clerk')
  const clerkBill = at((await h.view('sales', clerk)).bills, b => b.id === bill.id)
  assert.equal(clerkBill.lines[0].expense_customer_id, undefined)
  await h.command('bill.mark-line-billable', markBill, clerk, 403)
  const limited = await h.member('limited-expenses@example.test', 'bookkeeper', { bankAccounts: [] })
  assert.deepEqual((await waiting(customer.id, limited)).map(e => e.id), [billExpense.id])

  const charge = e => ({ billableExpenseId: e.id, expenseRevision: e.revision, accountId: acct['4000'], rate: '0.01', quantity: '2' })
  const draft = { customerId: customer.id, issueDate: '2026-09-04', lines: [charge(billExpense), { ...charge(bankExpense), taxCode: 'exempt' }] }
  await h.command('invoice.save-draft', { ...draft, customerId: other.id }, bookkeeper, 409)
  await h.command('invoice.save-draft', { ...draft, lines: [charge(billExpense), charge(billExpense)] }, bookkeeper, 400)
  await h.command('invoice.save-draft', { ...draft, lines: [charge(bankExpense)] }, sales, 403)
  await h.command('invoice.save-draft', { ...draft, lines: [charge(bankExpense)] }, limited, 403)
  // Two independent drafts try to reserve the same sources at the same time.
  const attempts = await Promise.all(['REIMBURSE-A', 'REIMBURSE-B'].map(number =>
    h.send('/api/pantry/command/invoice.save-draft', { ...draft, number }, { cookie: bookkeeper })))
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409])
  let invoice = attempts.find(r => r.status === 200).value
  assert.deepEqual(invoice.lines.map(l => [l.billable_expense_id, l.amount_cents, l.quantity_milli]), [
    [billExpense.id, 44000, 1000], [bankExpense.id, 40000, 1000],
  ])
  assert.deepEqual(await waiting(customer.id), [])
  await h.command('invoice.approve', { id: invoice.id, revision: invoice.revision }, h.owner, 409)
  const ordinary = { description: 'Service', accountId: acct['4000'], rate: '10', taxCode: 'exempt' }
  await h.command('invoice.save-draft', { ...draft, id: invoice.id, revision: invoice.revision, lines: [ordinary] }, bookkeeper, 409)
  invoice = await h.command('invoice.save-draft', { ...draft, id: invoice.id, revision: invoice.revision,
    lines: draft.lines.map(l => ({ ...l, taxCode: 'exempt' })) }, bookkeeper)
  invoice = await h.command('invoice.approve', { id: invoice.id, revision: invoice.revision })
  await h.command('match.undo', { id: match.id, reason: 'Review the expense category' }, bookkeeper)
  await h.command('invoice.issue', { id: invoice.id }, h.owner, 409)
  assert.match((await h.command('invoice.save-draft', { ...draft, id: invoice.id, revision: invoice.revision }, bookkeeper, 409)).error, /expense posting changed/i)
  invoice = await h.command('invoice.save-draft', { ...draft, id: invoice.id, revision: invoice.revision,
    lines: [{ ...charge(billExpense), taxCode: 'exempt' }], releaseExpenseIds: [bankExpense.id] }, bookkeeper)
  assert.deepEqual(await waiting(customer.id), [])
  await categorize()
  assert.deepEqual(await waiting(customer.id), [], 'a different posting needs its own review')
  const remarked = await h.command('bank-line.mark-billable', { ...markBank, revision: bankExpense.revision }, bookkeeper)
  assert.equal(remarked.id, bankExpense.id)
  await h.command('invoice.save-draft', { ...draft, id: invoice.id, revision: invoice.revision }, bookkeeper, 409)
  bankExpense = remarked
  invoice = await h.command('invoice.save-draft', { ...draft, id: invoice.id, revision: invoice.revision,
    lines: [billExpense, bankExpense].map(e => ({ ...charge(e), taxCode: 'exempt' })) }, bookkeeper)
  await h.command('invoice.approve', { id: invoice.id, revision: invoice.revision })
  invoice = await h.command('invoice.issue', { id: invoice.id })
  assert.equal(invoice.total_cents, 84000)
  const ledger = await journalOf(h, invoice.journal_id)
  assert.equal(ledger.lines.filter(l => l.account_id === acct['4000']).reduce((sum, l) => sum + l.credit_cents, 0), 84000)
  assert.equal(at((await h.view('sales')).bills, b => b.id === bill.id).lines[0].expense_invoice_id, invoice.id)
  assert.equal(at((await h.view('bank/lines')).lines, l => l.id === bankLine.id).expense_invoice_id, invoice.id)

  await h.command('bill.mark-line-billable', { ...markBill, revision: billExpense.revision }, bookkeeper, 409)
  await h.command('bank-line.mark-billable', { ...markBank, revision: bankExpense.revision }, bookkeeper, 409)
  for (const source of [billExpense, bankExpense]) {
    await h.command('invoice.save-draft', { ...draft, lines: [{ ...charge(source), taxCode: 'exempt' }] }, bookkeeper, 409)
  }
  const next = await h.command('invoice.save-draft', { ...draft, lines: [ordinary] }, bookkeeper)
  assert.equal(next.total_cents, 1000)
  assert.equal(next.lines[0].billable_expense_id, null)
  assert.deepEqual(await waiting(customer.id), [])
  await h.command('invoice.void', { id: invoice.id, revision: invoice.revision, date: invoice.issue_date, reason: 'Sent to the wrong office' })
  assert.deepEqual((await waiting(customer.id)).map(e => e.id).sort(), [billExpense.id, bankExpense.id].sort(), 'the expenses of a voided invoice wait for the next one')
})
