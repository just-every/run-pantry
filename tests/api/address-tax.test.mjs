import { runJourneys } from '../related-journeys.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { at, books, harness } from './harness.mjs'

test("SALESTAX-001 reviews address tax and preserves the tax treatment through settlement", t => runJourneys(t, [
  ['SALESTAX-001 invoices resolve business address rates, require a decision for uncertain matches and retain issued tax', salestaxInvoicesResolveBusinessAddressRatesRequireA],
  ['SALESTAX-001 an approved early-payment offer credits each original jurisdiction after a rate is replaced', salestaxAnApprovedEarlyPaymentOfferCreditsEach],
  ['SALESTAX-001 progress invoices reduce tax only on lines receiving an early discount', salestaxProgressInvoicesReduceTaxOnlyOnLines],
]))

async function salestaxInvoicesResolveBusinessAddressRatesRequireA(t) {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const jurisdictions = [
    { kind: 'state', rate: '4' },
    { kind: 'county', name: 'Albany County', rate: '1.25' },
    { kind: 'city', name: 'Albany', rate: '2.5' },
    { kind: 'district', name: 'Downtown district', rate: '0.375' },
  ]
  const rule = { name: 'Albany 12207', state: 'NY', accountId: acct['2200'], addressRule: { city: 'Albany', postalCode: '12207' }, jurisdictions }
  await h.command('tax-code.save', rule, '', 401)
  const bookkeeper = await h.member('preparer@example.test', 'bookkeeper')
  await h.command('tax-code.save', rule, bookkeeper, 403)
  const code = await h.command('tax-code.save', rule)
  assert.equal(code.rate_milli_percent, 8125)
  const item = await h.command('item.save', { name: 'Design work', rate: '10.20', accountId: acct['4000'], taxCategory: 'taxable', taxCode: code.id })
  const exempt = await h.command('item.save', { name: 'Exempt consultation', rate: '10.20', accountId: acct['4000'], taxCategory: 'non-taxable' })
  const service = { source: 'service', street: '20 State Street', city: ' albany ', state: 'NY', postalCode: '12207-1234' }
  const input = { customerId: customer.id, issueDate: '2026-10-21', taxAddress: service, lines: [{ itemId: item.id }, { itemId: exempt.id }] }
  const save = edit => h.command('invoice.save-draft', { ...input, ...edit })
  const approve = (d, status = 200) => h.command('invoice.approve', { id: d.id, revision: d.revision }, h.owner, status)
  const issue = async d => h.command('invoice.issue', { id: (await approve(d)).id })
  const breakdown = [
    { kind: 'state', name: 'NY', rateMilliPercent: 4000, taxCents: 41 },
    { kind: 'county', name: 'Albany County', rateMilliPercent: 1250, taxCents: 13 },
    { kind: 'city', name: 'Albany', rateMilliPercent: 2500, taxCents: 26 },
    { kind: 'district', name: 'Downtown district', rateMilliPercent: 375, taxCents: 4 },
  ]
  const issued = await issue(await save())
  assert.deepEqual([issued.tax_cents, issued.total_cents], [84, 2124])
  assert.deepEqual(issued.tax_address, { ...service, city: 'albany' })
  assert.deepEqual(issued.lines.map(l => [l.tax_code, l.tax_cents, l.tax_jurisdictions]), [[code.id, 84, breakdown], ['exempt', 0, null]])
  const pdfPath = `invoice-documents/${issued.id}/preview`, recordPath = `reports/record/invoice/${issued.id}`
  const pdfBefore = await h.view(pdfPath), recordBefore = await h.view(recordPath)
  assert.equal(recordBefore.entries[0].lines.find(l => l.account.includes('Sales tax payable')).credit, 84)

  const stale = await save()
  const competing = await h.command('tax-code.save', { ...rule, name: 'Street-specific rate', addressRule: { ...rule.addressRule, street: '20 STATE STREET' } })
  await approve(stale, 409)
  const shipTo = { ...service, source: 'ship-to' }
  const ambiguous = await save({ taxAddress: shipTo })
  assert.deepEqual(ambiguous.lines.map(l => l.tax_code), [null, 'exempt'])
  await approve(ambiguous, 409)
  const decided = await save({ id: ambiguous.id, revision: ambiguous.revision, taxAddress: shipTo, lines: [{ itemId: item.id, taxCode: competing.id }, { itemId: exempt.id }] })
  assert.equal((await issue(decided)).lines[0].tax_code, competing.id)
  const unmatched = await save({ taxAddress: { ...shipTo, postalCode: '12208' } })
  assert.equal(unmatched.lines[0].tax_code, null, 'a saved item default cannot silently resolve an unmatched address')
  await approve(unmatched, 409)
  await h.command('tax-code.save', { id: competing.id, revision: competing.revision, retire: true })

  const manualLines = [{ itemId: item.id, taxCode: code.id }, { itemId: exempt.id }]
  const manual = await save({ lines: manualLines })
  const alreadyApproved = await approve(await save({ lines: manualLines }))
  const replacement = await h.command('tax-code.save', { ...rule, id: code.id, revision: code.revision, jurisdictions: [{ kind: 'state', rate: '5' }, ...jurisdictions.slice(1)] })
  assert.notEqual(replacement.id, code.id)
  await approve(stale, 409)
  const refusal = await approve(manual, 409)
  assert.match(refusal.error, /address tax code was retired/i)
  const frozen = await h.command('invoice.issue', { id: alreadyApproved.id })
  assert.deepEqual(frozen.lines[0].tax_jurisdictions, breakdown)
  const newer = await issue(await save({ id: stale.id, revision: stale.revision, taxAddress: shipTo }))
  assert.deepEqual([newer.tax_address.source, newer.lines[0].tax_code, newer.tax_cents], ['ship-to', replacement.id, 94])
  const reviewed = await issue(await save({ id: manual.id, revision: manual.revision, taxAddress: shipTo }))
  assert.deepEqual([reviewed.lines[0].tax_code, reviewed.tax_cents], [replacement.id, 94])
  const api = await h.command('integration.create', { name: 'Address invoice import', scopes: ['invoices:write', 'tax-codes:read', 'post'] })
  const authorization = `Bearer ${api.token}`
  const importInvoice = body => h.send('/api/pantry/integration/v1/invoices', { ...input, ...body, post: true },
    { headers: { authorization, 'idempotency-key': 'address-invoice' } })
  assert.equal((await importInvoice({ taxAddress: { ...shipTo, postalCode: '12208' } })).status, 409)
  const imported = await importInvoice({ taxAddress: shipTo })
  assert.equal(imported.status, 200)
  assert.deepEqual([imported.value.status, imported.value.lines[0].tax_code, imported.value.tax_cents], ['issued', replacement.id, 94])
  assert.deepEqual(imported.value.lines[0].tax_jurisdictions, reviewed.lines[0].tax_jurisdictions)
  const historicalCode = await h.send('/api/pantry/integration/v1/tax-codes/' + code.id, undefined, { headers: { authorization } })
  assert.equal(historicalCode.status, 200)
  assert.deepEqual([historicalCode.value.name, historicalCode.value.rate_milli_percent, historicalCode.value.active], [rule.name, 8125, 0])
  const original = at((await h.view('sales')).invoices, i => i.id === issued.id)
  assert.deepEqual(original.lines[0].tax_jurisdictions, breakdown)
  assert.deepEqual([original.tax_cents, original.total_cents, original.journal_id], [84, 2124, issued.journal_id])
  assert.deepEqual(await h.view(recordPath), recordBefore)
  assert.equal((await h.view(pdfPath)).sha256, pdfBefore.sha256)

  const credit = await save({ kind: 'credit', creditFor: issued.id, taxAddress: null, lines: [{ itemId: item.id, taxCode: code.id }] })
  assert.deepEqual((await issue(credit)).lines[0].tax_jurisdictions, breakdown)
}

async function salestaxAnApprovedEarlyPaymentOfferCreditsEach(t) {
  const h = await harness({ clock: '2026-10-21T12:00:00Z' }); t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Example Bank', numberLast4: '1234',
    accountId: acct['1000'], openingDate: '2026-01-01', openingBalance: '0.00' })
  await h.command('discount-settings.save', { discountAccountId: acct['4900'] })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const rule = { name: 'Tacoma 98402', state: 'WA', accountId: acct['2200'], addressRule: { city: 'Tacoma', postalCode: '98402' },
    jurisdictions: [{ kind: 'state', rate: '4' }, { kind: 'county', name: 'Pierce County', rate: '1.25' },
      { kind: 'city', name: 'Tacoma', rate: '2.5' }, { kind: 'district', name: 'Transit district', rate: '0.375' }] }
  const code = await h.command('tax-code.save', rule)
  const treatment = await h.command('tax-code.early-treatment', { id: code.id, revision: code.revision, treatment: 'reduce' })
  const draft = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-10-21',
    taxAddress: { source: 'service', state: 'WA', city: 'Tacoma', postalCode: '98402', street: '10 Main Street' },
    lines: [{ description: 'Design work', rate: '10.20', accountId: acct['4000'] }], earlyPayment: { percent: '10', days: 10 } })
  await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
  const issued = await h.command('invoice.issue', { id: draft.id })
  assert.deepEqual([issued.tax_cents, issued.early_offer.reduction, issued.early_offer.settle], [84, 10, 992])
  await h.command('tax-code.save', { ...rule, id: code.id, revision: treatment.revision, jurisdictions: [{ kind: 'state', rate: '5' }, ...rule.jurisdictions.slice(1)] })
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-10-22', amount: '9.92',
    bankAccountId: bank.id, allocations: [{ targetId: issued.id, amount: '9.92' }] })
  const sales = (await h.view('sales')).invoices
  const credit = at(sales, i => i.credit_for === issued.id && i.early_discount)
  assert.equal(at(sales, i => i.id === issued.id).open_cents, 0)
  assert.deepEqual([credit.lines[0].tax_code, credit.tax_cents], [code.id, 10])
  assert.deepEqual(credit.lines[0].tax_jurisdictions.map(p => [p.kind, p.taxCents]), [['state', 4], ['county', 2], ['city', 3], ['district', 1]])

  const preview = await h.command('erasure.preview', { kind: 'contact', id: customer.id })
  assert.deepEqual(preview.blockers, [])
  await h.command('erasure.execute', { kind: 'contact', id: customer.id, fingerprint: preview.fingerprint,
    requester: 'Customer', channel: 'email', reason: 'Remove private contact facts', confirm: 'ERASE' })
  const retained = at((await h.view('sales')).invoices, i => i.id === issued.id)
  assert.equal(retained.tax_address, null)
  assert.deepEqual(retained.lines[0].tax_jurisdictions, issued.lines[0].tax_jurisdictions)
}

async function salestaxProgressInvoicesReduceTaxOnlyOnLines(t) {
  const h = await harness({ clock: '2026-10-21T12:00:00Z' }); t.after(h.close)
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Example Bank', numberLast4: '1234',
    accountId: acct['1000'], openingDate: '2026-01-01', openingBalance: '0.00' })
  await h.command('discount-settings.save', { discountAccountId: acct['4900'] })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio', email: 'cedar@example.test' })
  const code = await h.command('tax-code.save', { name: 'Tacoma 98402', state: 'WA', accountId: acct['2200'],
    addressRule: { city: 'Tacoma', postalCode: '98402' }, jurisdictions: [{ kind: 'state', rate: '5' }] })
  await h.command('tax-code.early-treatment', { id: code.id, revision: code.revision, treatment: 'reduce' })
  const issueDate = '2026-10-21'
  const estimate = await h.command('estimate.save-draft', { customerId: customer.id, issueDate,
    lines: [{ description: 'Taxable service', rate: '0.10', accountId: acct['4000'], taxCode: code.id },
      { description: 'Exempt service', rate: '0.35', accountId: acct['4000'], taxCode: 'exempt' }],
    earlyPayment: { percent: '5', days: 10 } })
  const sent = await h.command('estimate.send', { id: estimate.id, revision: estimate.revision })
  const accepted = await h.send(sent.public_path + '/accept', undefined, {
    raw: new URLSearchParams({ name: 'Cedar Customer', revision: estimate.revision }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '192.0.2.45' },
  })
  assert.equal(accepted.status, 200)
  const { invoice: draft } = await h.command('estimate.convert', { id: estimate.id, revision: estimate.revision,
    requestId: 'first-half', issueDate, mode: 'percent', percent: '50' })
  // The progress allocation carries one tax cent from the estimate, even
  // though the prorated taxable amount of five cents would round to zero tax.
  assert.deepEqual(draft.early_offer.lines.map(l => [l.net, l.tax, l.discount, l.reduction]), [[5, 1, 0, 0], [17, 0, 1, 0]])
  assert.equal(draft.early_offer.settle, 22)
  await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
  await h.command('invoice.issue', { id: draft.id })
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-10-22', amount: '0.22',
    bankAccountId: bank.id, allocations: [{ targetId: draft.id, amount: '0.22' }] })
  const sales = (await h.view('sales')).invoices
  assert.equal(at(sales, i => i.id === draft.id).open_cents, 0)
  const credit = at(sales, i => i.credit_for === draft.id && i.early_discount)
  assert.deepEqual([credit.total_cents, credit.tax_cents], [1, 0])
}
