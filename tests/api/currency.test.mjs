import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { currencyScenario } from './currency-journey.mjs'
test('CURRENCY-001 source-attested rates, exact home totals and retained nonposting comparisons',async t=>{
 const h=await harness();t.after(()=>h.close());const {inv,bill,rates}=await currencyScenario(h),before=await h.view('reports/trial-balance?asOf=2026-09-30&basis=accrual')
 const quote=await h.command('currency.quote',{rateId:rates[0].id,amount:'10000.00'});assert.equal(quote.homeCents,750000)
 for(const [kind,native,rate,amount,newRate,gain] of [['invoice',inv,rates[0],'10000.00',rates[1],20000],['bill',bill,rates[2],'1000.00',rates[3],-2000]]){
  const view=await h.command('currency.link',{kind,targetId:native.id,revision:native.revision,rateId:rate.id,amount,confirm:true}),d=view.documents.find(d=>d.target_id===native.id)
  const p=await h.command('currency.preview',{id:d.id,rateId:newRate.id,date:'2026-09-30',retain:true});assert.equal(p.realizedGainCents,gain);assert.equal(p.unrealizedGainCents,gain);assert.equal(p.revaluation.reversesOn,'2026-10-01');assert.equal(p.postsNothing,true);assert.match(p.revaluation.status,/preview only/)
 }
 assert.deepEqual(await h.view('reports/trial-balance?asOf=2026-09-30&basis=accrual'),before)
 await h.command('currency.link',{kind:'bill',targetId:bill.id,revision:bill.revision,rateId:rates[2].id,amount:'999',confirm:true},undefined,400)
 const half=await h.command('currency.rate',{currency:'CAD',date:'2026-09-01',usdPerUnit:'0.5',source:'Synthetic half cent test'});assert.equal((await h.command('currency.quote',{rateId:half.id,amount:'0.01'})).homeCents,1)
 await h.command('currency.rate',{currency:'CAD',date:'2026-09-01',usdPerUnit:'1e6',source:'synthetic-pantry-5'},undefined,400)
 const reader=await h.member('synthetic-pantry-6@example.test','viewer');await h.view('currency',reader,403);await h.command('currency.rate',{currency:'CAD'},reader,403)
 const accountant=await h.member('synthetic-pantry-7@example.test','accountant');assert.equal((await h.view('currency',accountant)).documents.length,2)
})

test('CURRENCY-001 accountant approves a month-end bill loss and its one linked reversal', async t => {
 const h = await harness()
 t.after(() => h.close())
 const { acct, bill, rates } = await currencyScenario(h)
 const fx = await h.command('account.save', { code: '6900', name: 'Unrealized exchange gain or loss', type: 'expense' })
 const { documents: [worksheet] } = await h.command('currency.link', {
  kind: 'bill', targetId: bill.id, revision: bill.revision, rateId: rates[2].id, amount: '1000.00', confirm: true,
 })
 const accountant = await h.member('closing@example.test', 'accountant', { canPost: true, canReopen: true })
 const reader = await h.member('review@example.test', 'accountant')
 const body = { id: worksheet.id, rateId: rates[3].id, accountId: fx.id }
 const monthEnd = 'reports/trial-balance?to=2026-09-30&basis=accrual'
 const before = await h.view(monthEnd)
 const reviewed = await h.command('currency.revaluation-review', body, accountant)
 const approve = { ...body, revision: reviewed.revision }
 assert.deepEqual([reviewed.carryingCents, reviewed.revaluedCents, reviewed.loss, reviewed.gain], [110000, 112000, 2000, 0])
 assert.deepEqual([reviewed.date, reviewed.reversalDate, reviewed.canApprove], ['2026-09-30', '2026-10-01', true])
 assert.deepEqual(await h.view(monthEnd), before)
 assert.equal((await h.command('currency.revaluation-review', body, reader)).canApprove, false)
 await h.command('currency.revaluation-approve', approve, reader, 403)
 await h.command('currency.revaluation-approve', { ...approve, revision: 'stale' }, accountant, 409)
 await h.command('currency.revaluation-review', { ...body, rateId: rates[2].id }, accountant, 400)

 const { tasks } = await h.command('close.tasks', { period: '2026-10' })
 for (const task of tasks) await h.command('close.task', { id: task.id, revision: task.revision, done: true })
 await h.command('period.lock', { period: '2026-10' })
 const blocked = await h.command('currency.revaluation-approve', approve, accountant, 409)
 assert.match(blocked.error, /October 2026.*locked/)
 assert.deepEqual(await h.view(monthEnd), before)
 assert.deepEqual((await h.view('currency', accountant)).documents[0].revaluations, [])
 const requested = await h.command('period.request-reopen', { period: '2026-10', reason: 'Post the dated FX reversal' })
 await h.command('period.decide-reopen', { id: requested.requests[0].id, decision: 'approve' }, accountant)

 const attempts = await Promise.all([1, 2].map(() => h.send('/api/pantry/command/currency.revaluation-approve', approve, { cookie: accountant })))
 assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409])
 const { journalId, reversalId } = attempts.find(r => r.status === 200).value
 const { entries } = await h.view('journal')
 const postings = entries.filter(e => e.memo.includes('FX revaluation'))
 assert.equal(postings.length, 2)
 const [adjustment, reversal] = [journalId, reversalId].map(id => postings.find(e => e.id === id))
 assert.equal(adjustment.reversed_by_id, reversal.id)
 assert.equal(reversal.reverses_id, adjustment.id)
 assert.deepEqual([adjustment.entry_date, reversal.entry_date], ['2026-09-30', '2026-10-01'])
 const lines = entry => entry.lines.map(l => [l.account_id, l.debit_cents, l.credit_cents])
 assert.deepEqual(lines(adjustment), [[acct['2000'], 0, 2000], [fx.id, 2000, 0]])
 assert.deepEqual(lines(reversal), [[acct['2000'], 2000, 0], [fx.id, 0, 2000]])
 const september = await h.view(monthEnd)
 assert.equal(september.balanced, true)
 assert.equal(september.rows.find(r => r.code === '2000').net, -112000)
 assert.equal(september.rows.find(r => r.code === '6900').net, 2000)
 const october = await h.view('reports/trial-balance?to=2026-10-01&basis=accrual')
 assert.equal(october.rows.find(r => r.code === '2000').net, -110000)
 assert.equal(october.rows.find(r => r.code === '6900')?.net ?? 0, 0)
 const posted = (await h.view('currency', accountant)).documents[0].revaluations
 assert.deepEqual(posted.map(r => [r.journal_id, r.reversal_id]), [[journalId, reversalId]])
 await h.command('currency.revaluation-approve', approve, accountant, 409)
})
