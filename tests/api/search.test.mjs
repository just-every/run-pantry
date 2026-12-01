import { runJourneys } from '../related-journeys.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { searchHarness,searchScenario } from './search-scenario.mjs'
import { books, harness } from './harness.mjs'

test('SEARCH-001 amounts, references and active transfers find accessible records', t => runJourneys(t, [
  ['Amount, range, reference and words find current records without counting inaccessible books', searchTransactions],
  ['Transfers use active pairs, both ledger accounts and the record scopes', searchTransfers],
]))

async function searchTransactions(t) {
 const h=await searchHarness();t.after(()=>h.close())
 const {acct,bank,vendor,inv,payment,bill,check}=await searchScenario(h)
 const flat=v=>v.groups.flatMap(g=>g.records), find=async q=>flat(await h.view('search?'+new URLSearchParams(q)))
 for(const q of ['1234.56','$1,234.56','1,234.56']) {
  const results=await find({q});assert.ok(results.some(r=>r.id===inv.id));assert.ok(results.some(r=>r.id===payment.id));assert.ok(results.some(r=>r.type==='bank-line'))
 }
 assert.ok((await find({min:'1200',max:'1300'})).some(r=>r.id===inv.id))
 assert.deepEqual((await find({q:'1047',type:'bill'})).map(r=>r.id).sort(),[bill.id,check.checks[0].expense_bill_id].sort())
 assert.equal((await find({q:'1047',type:'check'}))[0].number,'1047')
 assert.ok((await find({q:'synthetic-pantry-4 alias'})).some(r=>r.id===bill.id))
 assert.ok((await find({q:'synthetic-pantry-20.pdf'})).some(r=>r.type==='document'))
 assert.equal((await find({q:'cedar wood'}))[0].id,bill.id)
 assert.equal((await find({q:'pine supplies'}))[0].id,bill.id)
 assert.ok((await find({q:vendor.name})).some(r=>r.id===bill.id))
 assert.ok((await find({q:'45.00',account:acct['6200']})).some(r=>r.id===bill.id))
 assert.equal((await find({q:'45.00',from:'2026-04-01',type:'bill'})).length,0)
 assert.equal((await find({q:'%'})).length,0,'wildcards are literal')
 const sales=await h.member('synthetic-pantry-10@example.test','sales')
 assert.equal(flat(await h.view('search?q=987.65',sales)).length,0)
 assert.deepEqual(flat(await h.view('search?q=1234.56',sales)).map(r=>r.id),[inv.id])
 const accountant=await h.member('synthetic-pantry-11@example.test','accountant',{bankAccounts:[]})
 assert.equal(flat(await h.view('search?q=987.65',accountant)).length,0)
 assert.equal(flat(await h.view('search?type=bank-line',accountant)).length,0)
 for(const r of await find({q:'1234.56'})) assert.equal((await find({type:r.type,record:r.id}))[0].id,r.id)
 await h.view('search?min=500&max=100',undefined,400)
 const integration=await h.command('integration.create',{name:'synthetic-pantry-12',scopes:['invoices:read']})
 const api=await h.send('/api/pantry/integration/v1/search?q=1234.56',undefined,{headers:{authorization:`Bearer ${integration.token}`}})
 assert.equal(api.status,200,JSON.stringify(api.value));assert.deepEqual(flat(api.value).map(r=>r.id),[inv.id])
}

test("Invoice customization preserves recorded values and scoped search and export", t => runJourneys(t, [
  ['saved invoice fields carry through native search and spreadsheet-safe export with sales permissions', savedInvoiceFieldsCarryThroughNativeSearchAnd],
  ['native invoice custom fields keep historical values and respect search and CSV access', nativeInvoiceCustomFieldsKeepHistoricalValuesAnd],
]))

async function savedInvoiceFieldsCarryThroughNativeSearchAnd(t) {
  const h = await searchHarness(); t.after(() => h.close())
  const { acct, customer, inv: historical } = await searchScenario(h)
  const template = await h.command('invoice-template.save', {
    name: 'Field proof', layout: 'classic', accentColor: '#433b65', textColor: '#202234', termsDays: 15,
    fields: [
      { key: 'customer_ref', label: 'Customer reference', defaultValue: '' },
      { key: 'bank_number', label: 'Bank reference', defaultValue: 'MASKED-FIELD-ONLY' },
      { key: 'constructor', label: 'Constructor reference', defaultValue: 'BUILDER-42' },
    ],
  })
  const invoice = await h.command('invoice.save-draft', {
    customerId: customer.id, templateId: template.id, issueDate: '2026-03-05',
    customFields: { customer_ref: '=REF_012' },
    lines: [{ description: 'Service', quantity: '1', rate: '25', accountId: acct['4000'], taxCode: 'exempt' }],
  })
  const credit = await h.command('invoice.save-draft', {
    kind: 'credit', creditFor: historical.id, customerId: customer.id, issueDate: '2026-03-04',
    lines: [{ description: 'Service credit', quantity: '1', rate: '5', accountId: acct['4000'], taxCode: 'exempt' }],
  })
  const query = 'search?' + new URLSearchParams({ q: 'ref_012', type: 'invoice' })
  const sales = await h.member('custom-fields-sales@example.test', 'sales')
  const payables = await h.member('custom-fields-payables@example.test', 'payables-clerk')
  const matches = data => data.groups.flatMap(group => group.records.map(record => record.id))
  assert.deepEqual(matches(await h.view(query)), [invoice.id])
  assert.deepEqual(matches(await h.view(query, sales)), [invoice.id], 'sales can find the customer reference')
  assert.deepEqual(matches(await h.view(query, payables)), [])
  assert.deepEqual(matches(await h.view('search?q=REFX012')), [])

  const path = '/api/pantry/sales/invoices.csv'
  const exportResult = await h.send(path, undefined, { cookie: sales })
  assert.equal(exportResult.status, 200)
  assert.match(exportResult.headers.get('content-type'), /^text\/csv/)
  const [header, result, creditRow, old] = exportResult.value.trimEnd().split('\r\n')
  assert.ok(header.endsWith('"custom:bank_number","custom:constructor","custom:customer_ref"'))
  assert.ok(result.includes(`"${invoice.number}"`) && result.endsWith(`"••••","BUILDER-42","'=REF_012"`))
  assert.ok(creditRow.includes(`"${credit.number}","credit"`) && creditRow.includes(',"-5.00",'))
  assert.ok(old.includes(`"${historical.number}"`) && old.endsWith(',"","",""'))
  assert.ok((await h.send(path, undefined, { cookie: h.owner })).value.includes('MASKED-FIELD-ONLY'))
  assert.deepEqual(matches(await h.view('search?q=MASKED-FIELD-ONLY', sales)), [])
  assert.deepEqual(matches(await h.view('search?q=MASKED-FIELD-ONLY')), [invoice.id])
  assert.equal((await h.send(path, undefined, { cookie: payables })).status, 403)
  assert.equal((await h.send(path)).status, 401)

  const integration = await h.command('integration.create', { name: 'Invoice reader', scopes: ['invoices:read'] })
  const scoped = await h.send('/api/pantry/integration/v1/' + query, undefined, { headers: { authorization: `Bearer ${integration.token}` } })
  assert.equal(scoped.status, 200)
  assert.deepEqual(matches(scoped.value), [])

  const otherInstallation = await searchHarness()
  t.after(() => otherInstallation.close())
  assert.equal((await otherInstallation.send(path, undefined, { cookie: h.owner })).status, 401)
  assert.deepEqual(matches(await otherInstallation.view(query)), [])
  const otherCsv = await otherInstallation.send(path, undefined, { cookie: otherInstallation.owner })
  assert.equal(otherCsv.status, 200)
  assert.equal(otherCsv.value.includes('customer_ref'), false)
}


async function nativeInvoiceCustomFieldsKeepHistoricalValuesAnd(t) {
  const h = await harness()
  t.after(() => h.close())
  const { acct } = await books(h)
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Field Trial Customer' })
  const draft = {
    customerId: customer.id, issueDate: '2026-03-01',
    lines: [{ description: 'Service', quantity: '1', rate: '100.00', accountId: acct['4000'], taxCode: 'exempt' }],
  }
  const old = await h.command('invoice.save-draft', draft)
  const template = await h.command('invoice-template.save', {
    name: 'Field Trial', layout: 'classic', accentColor: '#11645e', textColor: '#202234', termsDays: 15,
    fields: [{ key: 'job_reference', label: 'Job reference' }, { key: 'tax_id', label: 'Tax reference' }],
  })
  const saved = await h.command('invoice.save-draft', {
    ...draft, templateId: template.id,
    customFields: { job_reference: '@JOB_1047', tax_id: 'TRIAL-6789' },
  })
  await h.command('invoice-template.save', { ...template, fields: [] })
  const sales = await h.member('field-sales@example.test', 'sales')
  const queries = async (q, cookie) => (await h.view('search?' + new URLSearchParams({ type: 'invoice', q }), cookie)).groups.flatMap(g => g.records)
  assert.deepEqual((await queries('@job_1047', sales)).map(r => r.id), [saved.id])
  assert.equal((await queries('@jobX1047', sales)).length, 0)
  assert.equal((await queries('TRIAL-6789', sales)).length, 0)
  const register = await h.send('/api/pantry/sales/invoices.csv', undefined, { cookie: h.owner })
  assert.equal(register.status, 200)
  assert.match(register.headers.get('content-disposition'), /attachment; filename="pantry-invoices.csv"/)
  const [head, ...rows] = register.value.trimEnd().split('\r\n')
  assert.ok(head.endsWith('"custom:job_reference","custom:tax_id"'))
  assert.ok(rows.find(row => row.includes(`"${old.number}"`)).endsWith('"",""'))
  assert.ok(rows.find(row => row.includes(`"${saved.number}"`)).endsWith(`"'@JOB_1047","TRIAL-6789"`), 'spreadsheet formulas stay text')
  assert.match(await h.view('sales/invoices.csv', sales), /"'@JOB_1047","••••"/)
  const clerk = await h.member('field-clerk@example.test', 'payables-clerk')
  await h.view('sales/invoices.csv', clerk, 403)
  assert.equal((await queries('@job_1047', clerk)).length, 0)
  await h.view('sales/invoices.csv', '', 401)

  const accountant = await h.member('field-accountant@example.test', 'accountant')
  const privacy = (await h.view('state')).settings.rolePrivacy.find(r => r.role === 'accountant')
  await h.command('role-privacy.save', { role: 'accountant', revision: privacy.revision, maskTin: true, maskBank: false })
  assert.equal((await queries('TRIAL-6789', accountant)).length, 0)
  assert.deepEqual((await queries('@job_1047', accountant)).map(r => r.id), [saved.id])
  const masked = await h.view('sales/invoices.csv', accountant)
  assert.ok(!masked.includes('TRIAL-6789'))
  assert.ok(masked.includes('@JOB_1047'))

  const integration = await h.command('integration.create', { name: 'Field Trial', scopes: ['invoices:read'] })
  const scoped = await h.send('/api/pantry/integration/v1/search?q=TRIAL-6789', undefined, { headers: { authorization: `Bearer ${integration.token}` } })
  assert.equal(scoped.status, 200)
  assert.deepEqual(scoped.value.groups, [])
}

async function searchTransfers(t) {
 const h = await harness(); t.after(() => h.close())
 const { acct } = await books(h)
 const savings = await h.command('account.save', { code: '1010', name: 'Savings', type: 'asset', subtype: 'bank' })
 const statement = async (name, accountId, numberLast4, description, amount, reference) => {
  const bank = await h.command('bank-account.save', { name, accountId, numberLast4, institution: 'Test Bank', openingDate: '2026-01-01', openingBalance: '0' })
  await h.command('statement.import', { bankAccountId: bank.id, confirmLast4: numberLast4, fileName: name + '.csv', opening: '0', closing: amount,
   content: `Date,Description,Amount,Reference\n2026-04-08,${description},${amount},${reference}\n` })
 }
 const find = (query = {}) => h.view('search?' + new URLSearchParams({ type: 'transfer', ...query }))
 const empty = { groups: [], nextCursor: null }
 const outgoingRef = '123456780654321'
 await statement('Checking', acct['1000'], '8321', 'TRANSFER TO SAVINGS 9832', '-1800.54', outgoingRef)
 assert.deepEqual(await find({ q: outgoingRef }), empty, 'a transfer half does not have a posted entry')
 await statement('Savings', savings.id, '9832', 'TRANSFER FROM CHECKING 8321', '1800.54', 'IN-932')
 const result = await find({ q: '-1800.54' })
 const [record] = result.groups[0].records
 assert.equal(result.groups[0].records.length, 1)
 assert.equal(record.amount, 180054)
 assert.equal(record.status, 'posted')
 assert.deepEqual(await find({ q: outgoingRef }), result)
 assert.deepEqual(await find({ q: '-$1,800.54' }), result)
 for (const account of [acct['1000'], savings.id]) {
  assert.deepEqual(await find({ q: 'IN-932', account, min: '1800', max: '1801', status: 'posted' }), result)
 }
 assert.deepEqual(await find({ account: acct['4000'] }), empty)
 for (const scopes of [
  ['transfers:read', 'journals:read'],
  ['transfers:read', 'bank-lines:read'],
  ['bank-lines:read', 'journals:read'],
  ['transfers:read', 'bank-lines:read', 'journals:read'],
 ]) {
  const credential = await h.command('integration.create', { name: 'Transfer search scope test', scopes })
  const response = await h.send('/api/pantry/integration/v1/search?' + new URLSearchParams({ type: 'transfer', q: outgoingRef }), undefined, { headers: { authorization: `Bearer ${credential.token}` } })
  assert.equal(response.status, 200)
  assert.deepEqual(response.value, scopes.length === 3 ? result : empty)
 }
 await h.command('transfer.undo', { id: record.id, reason: 'Bank corrected the original transfer' })
 assert.deepEqual(await find({ record: record.id }), empty)
}
