import test from 'node:test'
import assert from 'node:assert/strict'
import { books, fixture, harness } from './harness.mjs'

// A–BB from the IRS's TY2025 1099-NEC Template Formatting Guidelines.
// https://www.irs.gov/pub/irs-efile/ty2025-template-formatting-guidelines.zip
const template2025 = await fixture('iris/1099-nec-2025.csv')
// The IRS's TY2024 layout omits Box 3 (and has the same other positions).
// https://www.irs.gov/pub/irs-efile/TY-2024-IRIS-CSV-Template-Formatting.zip
const template2024 = template2025.replace('Box 3 - Excess golden parachute payments,', '').replace('Form Type,', '"Form Type",')

test('CONNECT-003 IRIS 1099-NEC download follows the published layouts and requires complete data and fresh native confirmation', async t => {
  const h = await harness()
  t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', {
    name: 'Synthetic checking', institution: 'Example Bank', accountId: acct['1000'],
    numberLast4: '0042', openingDate: '2024-01-01', openingBalance: '0',
  })
  const saveVendor = name => h.command('contact.save', { kind: 'vendor', name })
  const company = await saveVendor('Alder Synthetic Services')
  const individual = await saveVendor('Brook Synthetic Contractor')
  const under = await saveVendor('Cedar Synthetic Services')
  const pay = (vendor, date, amount, method) => h.command('payment.record', {
    direction: 'paid', contactId: vendor.id, date, amount, method, bankAccountId: bank.id,
  })
  const saveTax = (vendor, details) => h.command('contractor.save', { contactId: vendor.id, is1099: true, ...details })
  const companyTax = { legalName: 'Alder Synthetic Services', tinKind: 'ein', tin: '000000123',
    address: '7 Example Road', city: 'Boston', state: 'MA', zip: '02108-0001' }
  await saveTax(company, companyTax)
  await saveTax(individual, {})
  await saveTax(under, {})
  await pay(company, '2024-12-31', '900.07', 'wire')
  await pay(company, '2025-01-01', '400.01', 'check')
  await pay(company, '2025-12-31', '234.56', 'ach')
  await pay(company, '2025-10-01', '555.55', 'card')
  await pay(company, '2025-10-02', '948.20', 'payment-network')
  await pay(company, '2026-01-01', '2500.00', 'ach')
  await pay(individual, '2025-10-02', '1200.90', 'cash')
  await pay(under, '2025-10-02', '599.99', 'ach')

  const payer = { tinType: 'EIN', tin: '00-0000456', nameType: 'B', legalName: 'Synthetic Books',
    address: '22 Example Street', address2: 'Suite 3', city: 'Portland', state: 'ME', zip: '04101', phone: '(207) 555-0100' }
  const body = { template: template2025, payer, recipients: {
    [company.id]: { legalName2: 'Alder Division', address2: 'Suite 4' },
    [individual.id]: { tinType: 'ITIN', firstName: 'Pat', middleName: 'K', lastName: 'Synthetic', address2: 'Apartment 2' },
  } }
  const route = year => `/api/pantry/reports/contractors/${year}/1099-nec.iris.csv`
  const exportFile = (input = body, year = 2025, cookie = h.owner) => h.send(route(year), input, { cookie })
  async function refuses(status, message, input = body, year = 2025, cookie = h.owner) {
    const result = await exportFile(input, year, cookie)
    assert.equal(result.status, status, result.value.error)
    assert.match(result.value.error, message)
    assert.equal(result.headers.get('content-disposition'), null)
    assert.doesNotMatch(JSON.stringify(result.value), /00-0000456|00-0000123|900-00-0789/)
  }

  await refuses(401, /Sign in required/, body, 2025, '')
  await refuses(403, /Confirm your sign-in/)
  const accountant = await h.member('iris-accountant@example.test', 'accountant')
  const bookkeeper = await h.member('iris-bookkeeper@example.test', 'bookkeeper', { canPost: true })
  await refuses(403, /Only the owner or an unmasked accountant/, body, 2025, bookkeeper)
  const { status: crossSiteStatus } = await h.send(route(2025), body, { cookie: h.owner, headers: { origin: 'https://example.test' } })
  assert.equal(crossSiteStatus, 403)
  await h.command('contractor.step-up', {})
  const confirmation = h.mail.findLast(m => [m.to].flat().includes('owner@example.test'))
  const proof = new URL(confirmation.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
  assert.equal((await h.send('/auth/confirm', { token: proof }, { cookie: h.owner })).status, 303)
  await refuses(403, /Confirm your sign-in/, body, 2025, accountant)
  await refuses(409, /filing details.*Brook Synthetic Contractor/)

  const individualTax = { legalName: 'Pat K Synthetic', tinKind: 'ssn', tin: '900000789',
    address: '8 Example Way', city: 'Portland', state: 'ME', zip: '04101' }
  await saveTax(individual, { ...individualTax, backupWithholding: true })
  await refuses(409, /backup withholding/)
  await saveTax(individual, { backupWithholding: false })
  await refuses(409, /payer TIN/, { ...body, payer: { ...payer, tin: '' } })
  await refuses(409, /US state and ZIP code for payer/, { ...body, payer: { ...payer, zip: '' } })
  await refuses(409, /US phone number for the payer/, { ...body, payer: { ...payer, phone: '+1 207 555 0100' } })
  await refuses(409, /Recipient Pat K Synthetic first name/, { ...body, recipients: { [individual.id]: { tinType: 'ITIN' } } })
  await refuses(409, /Choose SSN or ITIN/, { ...body, recipients: { [individual.id]: { tinType: 'EIN' } } })
  await refuses(409, /tax year 2025/, { ...body, template: template2024 })
  await refuses(409, /tax year 2025/, { ...body, template: template2025.replace('Form Type,Tax Year', 'Tax Year,Form Type') })
  await refuses(409, /valid CSV record/, { ...body, template: template2025.replace('Form Type,', '"Form Type"*,') })
  await refuses(409, /blank 1099-NEC template/, { ...body, template: template2025 + '1099-NEC,2024\n' })
  await refuses(409, /no IRS 1099-NEC template layout/, body, 2026)
  await refuses(409, /No 1099-NEC forms are due/, { ...body, template: template2024 }, 2023)
  const unknown = await pay(under, '2025-10-03', '10.00', undefined)
  await refuses(409, /Set payment methods.*Cedar Synthetic Services/)
  await h.command('payment.set-method', { id: unknown.id, method: 'card' })

  const suffix = ','.repeat(13)
  const payerCells = ['EIN', '00-0000456', 'B', 'Synthetic Books', '', '', '', '', '',
    'US', '22 Example Street', 'Suite 3', 'Portland', 'ME', '04101', 'D', '2075550100']
  const businessCells = ['EIN', '00-0000123', 'B', 'Alder Synthetic Services', 'Alder Division', '', '', '', '',
    'US', '7 Example Road', 'Suite 4', 'Boston', 'MA', '021080001', '', '', 'N']
  const personCells = ['ITIN', '900-00-0789', 'I', '', '', 'Pat', 'K', 'Synthetic', '',
    'US', '8 Example Way', 'Apartment 2', 'Portland', 'ME', '04101', '', '', 'N']
  const result = await exportFile()
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('content-disposition'), 'attachment; filename="pantry-1099-nec-iris-2025.csv"')
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.equal(result.headers.get('x-pantry-tin'), 'full')
  assert.deepEqual(result.value.split('\r\n'), [
    template2025.trimEnd(),
    ['1099-NEC', '2025', ...payerCells, ...businessCells, '634.57', 'N', '', ''].join(',') + suffix,
    ['1099-NEC', '2025', ...payerCells, ...personCells, '1200.90', 'N', '', ''].join(',') + suffix,
    '',
  ])
  const earlier = await exportFile({ ...body, template: template2024 + '1099-NEC,2024\n' }, 2024)
  assert.equal(earlier.status, 200)
  assert.deepEqual(earlier.value.split('\r\n'), [
    template2024.trimEnd(),
    ['1099-NEC', '2024', ...payerCells, ...businessCells, '900.07', 'N', ''].join(',') + suffix,
    '',
  ])

  const other = await harness()
  t.after(() => other.close())
  await books(other)
  assert.equal((await other.send(route(2025), body, { cookie: h.owner })).status, 401)
  await other.command('contractor.step-up', {})
  const otherProof = new URL(other.mail.at(-1).text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
  assert.equal((await other.send('/auth/confirm', { token: otherProof }, { cookie: other.owner })).status, 303)
  const isolated = await other.send(route(2025), body, { cookie: other.owner })
  assert.equal(isolated.status, 409)
  assert.equal(isolated.value.error, 'No 1099-NEC forms are due for 2025')

  const readiness = (await h.view('year-end/2025')).checks.find(check => check.key === 'year-end-1099')
  assert.match(readiness.detail, /Prepare the federal 1099-NEC CSV in Reports → Contractors/)

  const activity = await h.view('activity')
  const downloads = activity.audit.filter(row => row.action === 'contractor.1099-csv').map(row => JSON.parse(row.detail))
  assert.deepEqual(downloads.map(row => row.forms).sort(), [1, 2])
  assert.ok(downloads.every(row => row.fullTin && row.format === 'iris-csv'))
  assert.ok(activity.audit.some(row => row.action === 'report.issued' && JSON.parse(row.detail).name === 'IRIS 1099-NEC · 2025'))
  assert.doesNotMatch(JSON.stringify(activity), /00-0000456|00-0000123|900-00-0789|Alder Division|Suite 4|2075550100/)
  await h.db.prepare('UPDATE oa_step_up_challenges SET consumed_at=? WHERE consumed_at IS NOT NULL').bind(Date.now() - 301000).run()
  await refuses(403, /Confirm your sign-in/)
})
