import { useState } from 'react'
import { Card,Field,Form,Table,command,day,usd,useView,useShared,type D } from './kit'
export function LearnedRecognition(){
 const {data,reload}=useView<D>('learned-recognition'),{state}=useShared(),can=state.actor.can.record&&['owner','accountant'].includes(state.actor.role)
 if(!data)return null
 return <Card title="Repeated resolutions"><p>Repeated answers can suggest a narrowly scoped recognition plan. The check against past entries and each plan backed by a recorded payment stay reviewable; posting always needs the plan’s own approval.</p>
 {can&&<Form label="Look for repeated resolutions" submit={()=>command('learned.check',{})} onDone={reload} children={null}/>}
 {!data.proposals.length&&<p>No repeated funding pattern is ready for review.</p>}
 {data.proposals.map((p:D)=><LearnedProposal key={p.id} p={p} can={can} onDone={reload}/>)}
 </Card>
}
function LearnedProposal({p,can,onDone}:{p:D;can:boolean;onDone:()=>Promise<void>}){
 const {state}=useShared(),[review,setReview]=useState<D|null>(null),test=review?.test??(p.backtest.months?p.backtest:null),money=(n:number)=>(n/100).toFixed(2)
 const canReview=can&&(p.status==='proposed'||p.status==='approved'&&!p.automatic_drafts)
 return <section className="stack"><h3>{p.vendor} · {p.months}-month prepaid proposal</h3><p>{p.status} · source account {p.balance_account}</p>
 <Table heads={['Resolved question','Funding date','Source','Amount']} figures={[3]}>{p.evidence.map((e:D)=><tr key={e.questionId}><td><a href={'/app/questions?q='+e.questionId}>{e.answer}</a></td><td>{day(e.date)}</td><td><a href={'/app/search?type=journal&record='+e.sourceJournalId}>Funding journal</a></td><td>{usd(e.amount)}</td></tr>)}</Table>
 {canReview&&<Form label="Check prior year" submit={async b=>{const test=await command('learned.preview',{...b,id:p.id,revision:p.revision});setReview({...b,test});return test}}>
 <Field label="Recognition expense account" name="recognitionAccountId" options={state.accounts.filter((a:D)=>a.type==='expense'&&a.active).map((a:D)=>({value:a.id,label:`${a.code} · ${a.name}`}))} defaultValue={p.recognition_account_id??undefined} required/>
 <Field label="Check through" name="asOf" type="date" defaultValue={new Date().toISOString().slice(0,10)} required/>
 </Form>}
 {test&&<><p>{test.scope}</p><Table heads={['Prior-year month','Would recognize','Actually recorded','Difference']} figures={[1,2,3]}>{test.months.map((m:D)=><tr key={m.month}><td>{m.month}</td><td>{usd(m.proposed)}</td><td>{usd(m.actual)}</td><td>{usd(m.difference)}</td></tr>)}</Table><details><summary>Past entries checked</summary><ul>{test.proposed.map((r:D,i:number)=><li key={i}>{r.date} · {usd(r.amount)} · <a href={'/app/search?type=journal&record='+r.sourceJournalId}>Funding source</a></li>)}{test.actual.map((r:D)=><li key={r.id}>{r.date} · {usd(r.amount)} · <a href={'/app/search?type=journal&record='+r.id}>Actual recognition</a></li>)}</ul></details></>}
 {canReview&&state.actor.can.post&&review&&<Form label="Approve automatic prepaid drafts" submit={b=>command('learned.approve',{...b,...review,id:p.id,revision:p.revision,backtest:JSON.stringify(review.test)})} onDone={async()=>{setReview(null);await onDone()}}>
 <p>Approval lets Pantry draft schedules in Close for newly posted payments in this scope. Each draft needs its own posting approval.</p>
 <Field label="Approved vendor" name="vendorId" options={[{value:p.vendor_id,label:p.vendor}]} defaultValue={p.vendor_id} required/>
 <Field label="Maximum funding amount" name="maxAmount" defaultValue={money(p.max_cents??Math.max(...p.evidence.map((e:D)=>e.amount)))} required inputMode="decimal"/>
 </Form>}
 {p.status==='approved'&&(p.automatic_drafts?<p>Pantry prepares drafts in Close when a newly posted payment for {p.vendor} funds {p.balance_account}, up to {usd(p.max_cents)} per payment. Each draft needs its own posting approval.</p>:<p>Review this recommendation to approve automatic drafts in this installation.</p>)}
 {can&&p.status==='approved'&&<>
 <Form label="Prepare plan from payment" submit={b=>command('learned.prepare',{...b,id:p.id,revision:p.revision})} onDone={onDone}>
 <Field label="Reviewed funding source" name="sourceJournalId" options={p.sources.filter((s:D)=>!p.applications.some((a:D)=>a.source_journal_id===s.id)).map((s:D)=>({value:s.id,label:`${s.date} · ${usd(s.amount)}`}))} required/>
 </Form><Form label="Revoke this recommendation" submit={()=>command('learned.revoke',{id:p.id,revision:p.revision})} onDone={onDone} children={null}/></>}
 {p.applications.length>0&&<Table heads={['Prepared plan','Status','Posting approval']}>
 {p.applications.map((a:D)=><tr key={a.schedule_id}><td><a href={'/app/close?recognition='+a.schedule_id+'#recognition'}>Review plan from payment</a></td><td>{a.status}</td><td>{a.approved_revision===a.revision?'Approved exact revision':'Human posting approval required'}</td></tr>)}
 </Table>}
 </section>
}
