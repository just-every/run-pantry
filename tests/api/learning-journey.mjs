import assert from 'node:assert/strict'
// Public commands resolve the real quarterly questions; no canned proposal or
// direct database insertion supplies the recommendation under test.
export async function learningScenario(h){
 await h.command('entity.save',{legalName:'synthetic-pantry-1',entityType:'single-member-llc',state:'NY',fiscalYearStart:1,taxMethod:'cash',booksStart:'2025-01-01'});await h.command('chart.start',{})
 const state=await h.view('state'),acct=Object.fromEntries(state.accounts.map(a=>[a.code,a.id]))
 const prepaid=await h.command('account.save',{code:'1510',name:'Prepaid insurance',type:'asset',subtype:'other'}),expense=await h.command('account.save',{code:'6910',name:'Insurance expense',type:'expense',subtype:'other'})
 const vendor=await h.command('contact.save',{kind:'vendor',name:'Synthetic Insurance'}),other=await h.command('contact.save',{kind:'vendor',name:'Different Insurance'})
 const bank=await h.command('bank-account.save',{name:'synthetic-pantry-2',institution:'synthetic-pantry-3',accountId:acct['1000'],numberLast4:'4821',openingDate:'2025-01-01',openingBalance:'10000'})
 await h.command('statement.import',{bankAccountId:bank.id,fileName:'synthetic-pantry-4.csv',content:'Date,Description,Amount\n2026-01-01,Synthetic Insurance,-1200.00\n2026-04-01,Synthetic Insurance,-1200.00\n2026-07-01,Synthetic Insurance,-1200.00\n2026-07-02,Different Insurance,-1200.00\n',opening:'10000',closing:'5200',start:'2026-01-01',end:'2026-07-31',confirmLast4:'4821'})
 const settings=(await h.view('questions')).agent.settings;await h.command('books-agent.save',{...settings,emailOn:false,fileDays:0,depositDays:0})
 await h.command('books-agent.run',{})
 const questions=(await h.view('questions')).open.filter(q=>q.kind==='unfiled'&&q.facts['The bank says']==='Synthetic Insurance')
 assert.equal(questions.length,3)
 for(const question of questions){const effects=await h.command('question.preview',{id:question.id,accountId:prepaid.id,note:'Quarterly insurance prepaid; recognize over coverage months'});await h.command('question.answer',{id:question.id,accountId:prepaid.id,previewToken:effects.effects.token,note:'Quarterly insurance prepaid; recognize over coverage months'})}
 await h.command('learned.check',{})
 const proposal=(await h.view('learned-recognition')).proposals.find(p=>p.vendor_id===vendor.id);assert.ok(proposal)
 return {acct,prepaid,expense,vendor,other,bank,proposal}
}

export async function recordLearningPayments(command,view,bank,opening,closing,rows) {
 const content='Date,Description,Amount\n'+rows.map(([date,name,amount])=>`${date},${name},-${amount}`).join('\n')
 await command('statement.import',{bankAccountId:bank.id,fileName:'synthetic-prepaid.csv',content,opening,closing,start:rows[0][0],end:rows.at(-1)[0],confirmLast4:'4821'})
 const {lines}=await view('bank/lines')
 for(const [date,name,amount,accountId,contactId] of rows){
  const line=lines.find(l=>l.posted_date===date&&l.description===name)
  assert.ok(line)
  await command('match.approve',{bankLineIds:[line.id],create:[{type:'fee',amount,accountId,contactId}]})
 }
}

export async function scheduledLearningJourney(h) {
 const {prepaid,expense,vendor,other,bank,proposal}=await learningScenario(h)
 const asOf='2026-10-05',review={id:proposal.id,revision:proposal.revision,recognitionAccountId:expense.id,asOf}
 const backtest=await h.command('learned.preview',review)
 const approved=await h.command('learned.approve',{...review,vendorId:vendor.id,maxAmount:'1200',backtest:JSON.stringify(backtest)})
 const current=approved.proposals.find(p=>p.id===proposal.id)
 const recognition=()=>h.view('recognition?to=2026-11-30')
 const ledger=()=>h.view('reports/trial-balance?to=2026-11-30&basis=accrual')
 const applications=async()=>(await h.view('learned-recognition')).proposals.find(p=>p.id===proposal.id).applications
 const cron=day=>h.cron(Date.parse(day))
 const commandAt=async(at,action,body)=>{
  const response=await h.send('/api/pantry/command/'+action,body,{cookie:h.owner,headers:{'x-synthetic-pantry-clock':at}})
  assert.equal(response.status,200,JSON.stringify(response.value))
  return response.value
 }
 const recordPayments=(at,opening,closing,rows)=>recordLearningPayments((action,body)=>commandAt(at,action,body),h.view,bank,opening,closing,rows)

 await cron('2026-10-05T12:00:05Z')
 assert.equal((await recognition()).schedules.length,0,'historical examples still require manual preparation')
 await recordPayments('2026-10-05T12:00:00Z','5200','899.99',[
  ['2026-10-01',vendor.name,'1200.00',prepaid.id],
  ['2026-10-02',vendor.name,'1200.01',prepaid.id,vendor.id],
  ['2026-10-03',other.name,'1200.00',prepaid.id,other.id],
  ['2026-10-04',vendor.name,'700.00',expense.id,vendor.id],
 ])
 const before=await ledger()
 const original=(await recognition()).fundingSources.find(s=>s.entry_date==='2026-10-01'&&s.account_id===prepaid.id)
 assert.ok(original,'the eligible payment is already posted before the scheduler runs')
 await Promise.all([cron('2026-10-31T12:00:00Z'),cron('2026-10-31T12:00:00Z')])
 await cron('2026-10-31T12:30:00Z')
 const drafts=(await recognition()).schedules
 assert.equal(drafts.length,1,'only the one payment within all approved bounds has a draft')
 const [draft]=drafts
 assert.equal(draft.source_journal_id,original.journal_id)
 assert.equal(draft.source_line_id,original.line_id)
 assert.equal(draft.balance_account_id,prepaid.id)
 assert.equal(draft.recognition_account_id,expense.id)
 assert.equal(draft.amount_cents,120000)
 assert.equal(draft.kind,'prepaid')
 assert.equal(draft.status,'awaiting-approval')
 assert.equal(draft.approved_revision,null)
 assert.deepEqual(draft.plan.map(p=>[p.date,p.amount_cents]),[['2026-10-31',40000],['2026-11-30',40000],['2026-12-31',40000]])
 const applied=await applications()
 assert.equal(applied.length,1)
 assert.equal(applied[0].schedule_id,draft.id)
 assert.equal(applied[0].applied_by,'pantry:learned-recognition')
 assert.deepEqual(await ledger(),before,'draft preparation leaves the posted ledger intact')

 await commandAt('2026-11-01T11:30:00Z','recognition.approve',{id:draft.id,revision:draft.revision})
 await cron('2026-11-01T12:00:00Z')
 const after=await ledger(),balance=(report,id)=>report.rows.find(row=>row.id===id)?.net??0
 assert.equal(balance(after,prepaid.id),balance(before,prepaid.id)-40000)
 assert.equal(balance(after,expense.id),balance(before,expense.id)+40000)
 assert.deepEqual((await recognition()).schedules[0].runs_list.map(run=>run.entry_date),['2026-10-31'])

 await commandAt('2026-11-02T12:00:00Z','learned.revoke',{id:current.id,revision:current.revision})
 await recordPayments('2026-11-06T12:00:00Z','899.99','299.99',[['2026-11-05',vendor.name,'600.00',prepaid.id,vendor.id]])
 await cron('2026-11-30T12:00:00Z')
 const {schedules:final,fundingSources}=await recognition()
 assert.ok(fundingSources.some(s=>s.entry_date==='2026-11-05'&&s.account_id===prepaid.id&&!s.allocated_schedule_id))
 assert.deepEqual(final.map(s=>s.id),[draft.id],'revocation stops later payments from creating drafts')
 assert.deepEqual(final[0].runs_list.map(run=>run.entry_date),['2026-10-31','2026-11-30'],'the independent approval still applies to the existing plan')
 assert.equal((await applications()).length,1)
}

export async function localLearningAuthorityJourney(h) {
 const {prepaid,expense,vendor,bank,proposal}=await learningScenario(h)
 const review={id:proposal.id,revision:proposal.revision,recognitionAccountId:expense.id,asOf:'2026-10-05'}
 const backtest=await h.command('learned.preview',review)
 const recommendation=async()=>(await h.view('learned-recognition')).proposals.find(p=>p.id===proposal.id)
 const schedules=async()=>(await h.view('recognition?to=2026-11-30')).schedules
 const approve=async(current,cookie)=>h.command('learned.approve',{...review,revision:current.revision,vendorId:vendor.id,maxAmount:'1200',backtest:JSON.stringify(backtest)},cookie)
 const record=(date,opening,closing)=>recordLearningPayments(h.command,h.view,bank,opening,closing,[[date,vendor.name,'600',prepaid.id,vendor.id]])
 const cron=()=>h.cron(Date.parse('2026-10-31T12:00:00Z'))

 // An approved row written before automatic preparation was available.
 await h.db.prepare(`UPDATE pt_learned_recognition SET status='approved',approved_by='owner@example.test',approved_revision=revision,
  max_cents=120000,recognition_account_id=?,backtest=? WHERE id=?`).bind(expense.id,JSON.stringify(backtest),proposal.id).run()
 await record('2026-10-01','5200','4600')
 await cron()
 assert.equal((await recommendation()).automatic_drafts,0)
 assert.deepEqual(await schedules(),[])
 const manual=await h.command('learned.prepare',{id:proposal.id,revision:proposal.revision,sourceJournalId:proposal.sources[0].id})
 assert.equal(manual.status,'awaiting-approval')

 const email='learning-accountant@example.test'
 const accountant=await h.member(email,'accountant',{canPost:true})
 await approve(await recommendation(),accountant)
 assert.equal((await recommendation()).automatic_drafts,1)
 // An archive retains the operator ID from the source installation. Simulate
 // that stored ID with no corresponding sign-in identity in these books.
 await h.db.prepare("UPDATE pt_learned_recognition SET draft_approval_operator_id='different-installation' WHERE id=?").bind(proposal.id).run()
 await record('2026-10-02','4600','4000')
 await cron()
 assert.equal((await recommendation()).automatic_drafts,0)
 assert.deepEqual((await schedules()).map(s=>s.id),[manual.id])

 await approve(await recommendation(),accountant)
 await h.command('member.save',{email,name:'Learning Accountant',role:'bookkeeper',canPost:true})
 await record('2026-10-03','4000','3400')
 await cron()
 assert.equal((await recommendation()).automatic_drafts,0,'a bookkeeper cannot retain an accountant-only draft authority')
 assert.deepEqual((await schedules()).map(s=>s.id),[manual.id])

 await approve(await recommendation())
 await record('2026-10-04','3400','2800')
 await cron()
 const drafts=(await schedules()).filter(s=>s.id!==manual.id)
 assert.equal(drafts.length,1,'only payments posted after local reapproval can create automatic drafts')
 const [draft]=drafts
 assert.equal(draft.source_date,'2026-10-04')

 const reviewerEmail='posting-accountant@example.test'
 const reviewer=await h.member(reviewerEmail,'accountant',{canPost:true,journalLimit:'200'})
 await h.command('recognition.approve',{id:draft.id,revision:draft.revision},reviewer)
 await h.command('member.save',{email:reviewerEmail,name:'Posting Accountant',role:'accountant',canPost:true,journalLimit:'199'})
 await cron()
 const [run]=(await schedules()).find(s=>s.id===draft.id).runs_list
 assert.equal(run.status,'blocked','a reduced journal approval limit blocks recognition')
 assert.equal(run.journal_id,null)
}
