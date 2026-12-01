import test from 'node:test'
import assert from 'node:assert/strict'
import { books, harness } from './harness.mjs'
import { searchHarness,searchScenario } from './search-scenario.mjs'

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

test('SEARCH-001 transfer search uses active pairs, both ledger accounts and the record scopes', async t => {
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
})
