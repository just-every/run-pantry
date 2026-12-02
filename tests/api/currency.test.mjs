import test from 'node:test'
import { runJourneys } from '../related-journeys.mjs'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { currencyScenario } from './currency-journey.mjs'
test('CURRENCY-001 confirms source-attested foreign amounts and approves a month-end bill revaluation with its reversal', t => runJourneys(t, [
 ['Source-attested rates, exact home totals and retained nonposting comparisons', confirmForeignAmounts],
 ['Accountant approves a month-end bill loss and its one linked reversal', approveBillRevaluation],
]))

async function confirmForeignAmounts(t) {
 const h=await harness();t.after(()=>h.close());const {inv,bill,rates}=await currencyScenario(h, 'AUD'),before=await h.view('reports/trial-balance?asOf=2026-09-30&basis=accrual')
 const view=await h.view('currency');assert.equal(view.homeCurrency,'AUD');assert.ok(!view.supportedCurrencies.includes('AUD'))
 const quote=await h.command('currency.quote',{rateId:rates[0].id,amount:'10000.00'});assert.equal(quote.homeCents,750000);assert.match(quote.rounding,/AUD/)
 await h.command('currency.rate',{currency:'AUD',date:'2026-09-01',usdPerUnit:'1',source:'Same as books'},undefined,400)
 for(const [kind,native,rate,amount,newRate,gain] of [['invoice',inv,rates[0],'10000.00',rates[1],20000],['bill',bill,rates[2],'1000.00',rates[3],-2000]]){
  const view=await h.command('currency.link',{kind,targetId:native.id,revision:native.revision,rateId:rate.id,amount,confirm:true}),d=view.documents.find(d=>d.target_id===native.id)
  const p=await h.command('currency.preview',{id:d.id,rateId:newRate.id,date:'2026-09-30',retain:true});assert.equal(p.realizedGainCents,gain);assert.equal(p.unrealizedGainCents,gain);assert.equal(p.revaluation.reversesOn,'2026-10-01');assert.equal(p.postsNothing,true);assert.match(p.revaluation.status,/preview only/)
 }
 assert.deepEqual(await h.view('reports/trial-balance?asOf=2026-09-30&basis=accrual'),before)
 assert.ok((await h.view('search?' + new URLSearchParams({ q: 'A$7,500.00' }))).groups.some(g => g.records.some(r => r.id === inv.id)))
 assert.equal((await h.view('close/2026-09')).payrollTieOut, null)
 await h.command('payroll.evidence-upload',{period:'2026-09'},undefined,409)
 await h.command('currency.link',{kind:'bill',targetId:bill.id,revision:bill.revision,rateId:rates[2].id,amount:'999',confirm:true},undefined,400)
 const half=await h.command('currency.rate',{currency:'CAD',date:'2026-09-01',usdPerUnit:'0.5',source:'Synthetic half cent test'});assert.equal((await h.command('currency.quote',{rateId:half.id,amount:'0.01'})).homeCents,1)
 await h.command('currency.rate',{currency:'CAD',date:'2026-09-01',usdPerUnit:'1e6',source:'synthetic-pantry-5'},undefined,400)
 const reader=await h.member('synthetic-pantry-6@example.test','viewer');await h.view('currency',reader,403);await h.command('currency.rate',{currency:'CAD'},reader,403)
 const accountant=await h.member('synthetic-pantry-7@example.test','accountant');assert.equal((await h.view('currency',accountant)).documents.length,2)
}

async function approveBillRevaluation(t) {
 const h = await harness()
 t.after(() => h.close())
 const { acct, bill, rates } = await currencyScenario(h)
 await h.command('document.upload', { name: 'euro-bill.txt', mediaType: 'text/plain', base64: Buffer.from('Synthetic €1000 bill').toString('base64'), linkedKind: 'bill', linkedId: bill.id })
 const fx = await h.command('account.save', { code: '6900', name: 'Unrealized exchange gain or loss', type: 'expense' })
 const { documents: [worksheet] } = await h.command('currency.link', {
  kind: 'bill', targetId: bill.id, revision: bill.revision, rateId: rates[2].id, amount: '1000.00', confirm: true,
 })
 const accountant = await h.member('closing@example.test', 'accountant', { canPost: true, canReopen: true })
 const reader = await h.member('review@example.test', 'accountant')
 const limited = await h.member('limited@example.test', 'accountant', { canPost: true, journalLimit: '19.99' })
 const scoped = await h.member('scoped@example.test', 'accountant', { canPost: true, bankAccounts: [] })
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
 assert.equal((await h.command('currency.revaluation-review', body, limited)).canApprove, false)
 await h.command('currency.revaluation-approve', approve, limited, 403)
 await h.view('currency', scoped, 403)
 await h.command('currency.revaluation-review', body, scoped, 403)
 await h.command('currency.revaluation-approve', approve, scoped, 403)
 await h.command('currency.revaluation-approve', { ...approve, revision: 'stale' }, accountant, 409)
 await h.command('currency.revaluation-review', { ...body, rateId: rates[2].id }, accountant, 400)

 for (const [period, month] of [['2026-09', 'September'], ['2026-10', 'October']]) {
  const { tasks } = await h.command('close.tasks', { period })
  for (const task of tasks) await h.command('close.task', { id: task.id, revision: task.revision, done: true })
  await h.command('period.lock', { period })
  const blockedReview = await h.command('currency.revaluation-review', body, accountant)
  assert.equal(blockedReview.canApprove, false)
  assert.match(blockedReview.approvalBlock, new RegExp(`Reopen ${month} 2026`))
  const blocked = await h.command('currency.revaluation-approve', approve, accountant, 409)
  assert.match(blocked.error, new RegExp(`${month} 2026.*locked`))
  assert.deepEqual(await h.view(monthEnd), before)
  assert.deepEqual((await h.view('currency', accountant)).documents[0].revaluations, [])
  const requested = await h.command('period.request-reopen', { period, reason: 'Post the dated FX pair' })
  await h.command('period.decide-reopen', { id: requested.requests[0].id, decision: 'approve' }, accountant)
 }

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
 for (const id of [journalId, reversalId]) {
  const detail = await h.view('reports/record/entry/' + id, accountant)
  assert.ok(detail.links.some(l => l.kind === 'bill' && l.id === bill.id))
  assert.ok(detail.documents.some(d => d.name === 'euro-bill.txt'))
  assert.equal(detail.approvals.find(a => a.subject_kind === 'currency-revaluation')?.subject_revision, reviewed.revision)
 }
 const september = await h.view(monthEnd)
 assert.equal(september.balanced, true)
 assert.equal(september.rows.find(r => r.code === '2000').net, -112000)
 assert.equal(september.rows.find(r => r.code === '6900').net, 2000)
 const payables = await h.view('reports/payables?to=2026-09-30')
 assert.deepEqual([payables.itemsTotal, payables.valuation, payables.subledger, payables.control.balance, payables.agrees], [110000, 2000, 112000, 112000, true])
 const drill = await h.view('reports/detail?report=payables&to=2026-09-30&line=' + encodeURIComponent(JSON.stringify(['valuation'])))
 assert.deepEqual([drill.ties, drill.total, drill.rows[0].record.id], [true, 2000, journalId])
 const packet = await h.view('package/2026-09?basis=accrual', accountant)
 const approval = packet.approvals.find(a => a.subject_kind === 'currency-revaluation')
 assert.deepEqual([packet.payables.valuation, approval?.subject_revision, approval?.actor_email], [2000, reviewed.revision, 'closing@example.test'])
 const csv = await h.view('package/2026-09/export?basis=accrual&format=csv', accountant)
 assert.match(csv, /"payables\.valuation","20","USD"/)
 const cash = await h.view('reports/profit-and-loss?from=2026-09-01&to=2026-09-30&basis=cash')
 assert.equal(cash.expenses.some(r => r.code === '6900'), false)
 assert.equal(cash.bridge.ties, true)
 const october = await h.view('reports/trial-balance?to=2026-10-01&basis=accrual')
 assert.equal(october.rows.find(r => r.code === '2000').net, -110000)
 assert.equal(october.rows.find(r => r.code === '6900')?.net ?? 0, 0)
 assert.equal((await h.view('reports/payables?to=2026-10-01')).subledger, 110000)
 const posted = (await h.view('currency', accountant)).documents[0].revaluations
 assert.deepEqual(posted.map(r => [r.journal_id, r.reversal_id]), [[journalId, reversalId]])
 await h.command('currency.revaluation-approve', approve, accountant, 409)

 const later = await h.command('currency.rate', { currency: 'EUR', date: '2026-11-30', usdPerUnit: '1.08', source: 'Synthetic closing rate' })
 const laterBody = { ...body, rateId: later.id }
 const laterReview = await h.command('currency.revaluation-review', laterBody, accountant)
 assert.deepEqual([laterReview.gain, laterReview.loss], [2000, 0])
 const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Synthetic Bank', numberLast4: '4821', accountId: acct['1000'], openingDate: '2026-09-01', openingBalance: '0.00' })
 const backdated = await h.command('payment.record', { direction: 'paid', contactId: bill.vendor_id, date: '2026-09-30', amount: '100.00', bankAccountId: bank.id, allocations: [{ targetId: bill.id, amount: '100.00' }] }, undefined, 409)
 assert.match(backdated.error, /posted exchange revaluation/)
 const backdatedVoid = await h.command('journal.reverse', { id: bill.journal_id, date: '2026-09-30' }, undefined, 409)
 assert.match(backdatedVoid.error, /posted exchange revaluation/)
 assert.deepEqual(await h.view(monthEnd), september)
 const payment = await h.command('payment.record', { direction: 'paid', contactId: bill.vendor_id, date: '2026-11-01', amount: '100.00', bankAccountId: bank.id, allocations: [{ targetId: bill.id, amount: '100.00' }] })
 await h.command('currency.revaluation-approve', { ...laterBody, revision: laterReview.revision }, accountant, 409)
 await h.command('journal.reverse', { id: payment.journal_id, date: '2026-12-01' })
 const historical = await h.command('currency.revaluation-review', laterBody, accountant, 409)
 assert.match(historical.error, /fully open now and at month end/)
 await h.command('journal.reverse', { id: bill.journal_id, date: '2026-12-02' })
 assert.deepEqual(await h.view('reports/payables?to=2026-09-30'), payables)
 const afterVoid = await h.view('reports/payables?to=2026-12-02')
 assert.deepEqual([afterVoid.subledger, afterVoid.control.balance, afterVoid.agrees], [0, 0, true])
}
