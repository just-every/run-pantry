import test from 'node:test'
import assert from 'node:assert/strict'
import { at, books, harness } from './harness.mjs'

test('SALESTAX-001 invoices resolve business address rates, require a decision for uncertain matches and retain issued tax', async t => {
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

  const replacement = await h.command('tax-code.save', { ...rule, id: code.id, revision: code.revision, jurisdictions: [{ kind: 'state', rate: '5' }, ...jurisdictions.slice(1)] })
  assert.notEqual(replacement.id, code.id)
  await approve(stale, 409)
  const newer = await issue(await save({ id: stale.id, revision: stale.revision, taxAddress: shipTo }))
  assert.deepEqual([newer.tax_address.source, newer.lines[0].tax_code, newer.tax_cents], ['ship-to', replacement.id, 94])
  const original = at((await h.view('sales')).invoices, i => i.id === issued.id)
  assert.deepEqual(original.lines[0].tax_jurisdictions, breakdown)
  assert.deepEqual([original.tax_cents, original.total_cents, original.journal_id], [84, 2124, issued.journal_id])
  assert.deepEqual(await h.view(recordPath), recordBefore)
  assert.equal((await h.view(pdfPath)).sha256, pdfBefore.sha256)

  const credit = await save({ kind: 'credit', creditFor: issued.id, taxAddress: null, lines: [{ itemId: item.id, taxCode: code.id }] })
  assert.deepEqual((await issue(credit)).lines[0].tax_jurisdictions, breakdown)
})
