import test from 'node:test'
import assert from 'node:assert/strict'
import { searchHarness,searchScenario } from './search-scenario.mjs'
import { books, harness } from './harness.mjs'

test('SEARCH-001 amount, range, reference and words find current records without counting inaccessible books', async t=>{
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
})

test('native invoice custom fields keep historical values and respect search and CSV access', async t => {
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
  assert.match(register.headers.get('content-disposition'), /attachment; filename="invoices.csv"/)
  const [head, ...rows] = register.value.trimEnd().split('\r\n')
  assert.ok(head.endsWith('"Custom field: job_reference","Custom field: tax_id"'))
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
})
