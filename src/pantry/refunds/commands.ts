import { authority, must, who } from '../access'
import { approvalAuthority } from '../access-policy/approvals'
import { bankAuthority } from '../access-policy/banks'
import { withinLimit } from '../issuing-limits'
import { now, requireThat, text, uid } from '../core'
import { assertOpen, approval, audit, changed, guard, one, periodOpen, q, run } from '../db'
import type { Command } from '../context'
import { unseal } from '../stripe-api'
import { stripeSettings } from '../stripe'
import { refund, refundSource } from './store'
import { refundOutcome } from './posting'
import { draftRefund, refundPlan, type RefundPlan } from './plan'
import { askRefund, findRefund, submitRefund } from './stripe'

const prepare: Command = { need: 'record', async run(c,b) {
  requireThat(c.actor.kind === 'person', 'A person prepares a refund', 403)
  const plan = await refundPlan(c,b), id = uid()
  await run(c.db, [authority(c.actor,'record'), ...bankAuthority(c.actor,[plan.bankId]), periodOpen(plan.day),
    draftRefund(id,plan,c.actor.email),
    audit(who(c.actor),'customer-refund.prepare','customer-refund',id,{sourceKind:plan.kind,sourceId:plan.sourceId,amount:plan.amount,method:plan.method})])
  return refund(c.db,id)
} }
const approve: Command = { need: 'post', async run(c,b) {
  const row = await refund(c.db,text(b.id,'Refund'))
  requireThat(row.status==='draft' && row.revision===b.revision,'Refund changed; reload',409)
  requireThat(c.actor.kind==='person','A person approves refunds',403)
  const paymentFences = approvalAuthority(c.actor,'payment',row.amount_cents,'post')
  const source = await refundSource(c.db,row.source_kind,row.source_id)
  requireThat(row.amount_cents<=source.available,'Refund exceeds the available customer balance',409)
  const self = row.prepared_by===c.actor.email && c.actor.role!=='owner' ? await withinLimit(c.db,c.actor,{...row,kind:'credit',total_cents:row.amount_cents,credit_for:row.source_kind==='credit'?source.row.credit_for:(await one(c.db,"SELECT target_id FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND target_kind='invoice' LIMIT 1",row.source_id))?.target_id},b.limitRevision) : null
  await run(c.db,[...paymentFences,...bankAuthority(c.actor,[row.bank_account_id],'post'),...(self?.fences??[]),...(self && row.source_kind==='payment' ? [guard("NOT EXISTS(SELECT 1 FROM pt_allocations a JOIN pt_invoices i ON i.id=a.target_id WHERE a.source_kind='payment' AND a.source_id=? AND json_extract(i.self_approval,'$.person')=?)",row.source_id,c.actor.email)] : []),periodOpen(row.refund_date),
    q("UPDATE pt_customer_refunds SET status='approved',approved_by=?,self_approval=?,revision=?,updated_at=? WHERE id=? AND status='draft' AND revision=?",c.actor.email,self?JSON.stringify(self.detail):null,uid(),now(),row.id,row.revision),changed(),
    approval(who(c.actor),'customer-refund',row.id,row.revision,'approve','approved',self?.note??'Second-person refund approval'),
    audit(who(c.actor),'customer-refund.approve','customer-refund',row.id,{amount:row.amount_cents,selfApproval:self?.detail??null})])
  return refund(c.db,row.id)
} }
const post: Command = { need:'post',async run(c,b) {
  let row = await refund(c.db,text(b.id,'Refund'))
  if(row.status==='succeeded')return row
  requireThat(['approved','pending'].includes(row.status),'Approve this refund before posting',409)
  // A pending refund was sent within its sender's limit; anyone who posts may read its outcome.
  const fences=[...(row.status==='approved'?approvalAuthority(c.actor,'payment',row.amount_cents,'post'):[authority(c.actor,'post')]),...bankAuthority(c.actor,[row.bank_account_id],'post'),periodOpen(row.refund_date)]
  must(c.actor,'post'); await assertOpen(c.db,row.refund_date)
  if(row.method==='recorded')return refundOutcome(c.db,row.id,{amount:row.amount_cents,currency:'usd',status:'succeeded'},fences,who(c.actor))
  const stripe=await stripeSettings(c.db)
  requireThat(stripe && stripe.account_id===row.provider_account,'The connected Stripe account changed',409)
  requireThat(row.payment_intent,'Original Stripe payment unavailable',409)
  await run(c.db,[...fences,guard('EXISTS(SELECT 1 FROM pt_stripe WHERE account_id=? AND revision=?)',stripe.account_id,stripe.revision),q("UPDATE pt_customer_refunds SET status='pending',updated_at=? WHERE id=? AND status IN ('approved','pending')",now(),row.id),changed()])
  const key=await unseal(c.env,stripe.key_sealed)
  // Stripe forgets a request key after a day, so a refund asked for before is looked up first.
  const outcome=(row.status==='pending' ? await findRefund(key,row) : null) ?? await askRefund(key,row)
  return refundOutcome(c.db,row.id,outcome)
} }
const cancel: Command={need:'post',async run(c,b){
  const row=await refund(c.db,text(b.id,'Refund'));requireThat(['draft','approved'].includes(row.status),'A submitted refund must retain its provider outcome',409)
  await run(c.db,[authority(c.actor,'post'),...bankAuthority(c.actor,[row.bank_account_id],'post'),q("UPDATE pt_customer_refunds SET status='canceled',revision=?,updated_at=? WHERE id=? AND revision=? AND status IN ('draft','approved')",uid(),now(),row.id,b.revision),changed(),audit(who(c.actor),'customer-refund.cancel','customer-refund',row.id)])
  return refund(c.db,row.id)
}}
/** A signed bookkeeper's refund. Company policy approved these exact facts, so one batch holds the money and Stripe is asked once. */
export const sendRefund: Command = { need:'post',async run(c,b) {
  const plan=b as RefundPlan,id=uid()
  await run(c.db,[authority(c.actor,'post'),periodOpen(plan.day),guard('EXISTS(SELECT 1 FROM pt_stripe WHERE account_id=?)',plan.providerAccount),
    draftRefund(id,plan,c.actor.email),
    q("UPDATE pt_customer_refunds SET status='pending',approved_by=?,revision=?,updated_at=? WHERE id=? AND status='draft'",c.actor.email,uid(),now(),id),changed(),
    audit(who(c.actor),'customer-refund.send','customer-refund',id,{sourceKind:plan.kind,sourceId:plan.sourceId,amount:plan.amount,method:plan.method,reason:plan.reason})])
  return submitRefund(c.env,c.db,id)
} }
export const refundCommands={'customer-refund.prepare':prepare,'customer-refund.approve':approve,'customer-refund.post':post,'customer-refund.cancel':cancel}
