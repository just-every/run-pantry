import { authority, who } from '../access'
import { approvalAuthority } from '../access-policy/approvals'
import { bankAuthority } from '../access-policy/banks'
import { dimensionTags } from '../dimensions'
import type { Command, Context } from '../context'
import { cents, date, list, longDay, now, optionalText, requireThat, text, uid, type Data } from '../core'
import { approval, audit, changed, guard, one, periodOpen, q, run, type Sql } from '../db'
import { bill, billStatements, paymentStatements } from '../payables'
import { firstCheckSettings, newHold, numberToConfirm, openChecks, pendingHold, pendingVendorHold, priorVendorPayment, requireOnFilePhone, settingsUnchanged, unconfirmedPayee, vendorChanges } from './holds'
import { payingBank } from './settings'
import { batchView } from './views'

async function checkPlan(c: Context, b: Data) {
  const bank = await payingBank(c.db, text(b.bankAccountId, 'Bank account')), day = date(b.date, 'Check date')
  const profile = await one(c.db, 'SELECT * FROM pt_check_profiles WHERE bank_account_id = ?', bank.id)
  requireThat(profile, 'Set up this bank’s starting check number and positive-pay format first', 409)
  requireThat(profile.revision === b.revision, 'Check numbers or setup changed; reload before issuing', 409)
  const items = list<Data>(b.items, 'Checks', 50), batchId = uid(), entity = await one(c.db, 'SELECT legal_name FROM pt_entity WHERE id = 1')
  requireThat(entity, 'Set up the business first')
  requireThat(profile.next_number + items.length <= 999999999, 'This bank’s check sequence is exhausted; review its check stock', 409)
  const drafts: { id: string; item: Data; amount: number; phone: string }[] = []
  const statements: Sql[] = [authority(c.actor, 'record'), periodOpen(day),
    q('UPDATE pt_check_profiles SET next_number = next_number + ?, revision = ? WHERE bank_account_id = ? AND revision = ? AND next_number = ?', items.length, uid(), bank.id, b.revision, profile.next_number), changed(),
    guard("EXISTS (SELECT 1 FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id WHERE b.id = ? AND a.active = 1 AND a.type = 'asset')", bank.id),
    q('INSERT INTO pt_check_batches (id, bank_account_id, check_date, stock, offset_x_mm, offset_y_mm, business_name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', batchId, bank.id, day, profile.stock, profile.offset_x_mm, profile.offset_y_mm, entity.legal_name, c.actor.email, now())]
  for (const [index, item] of items.entries()) {
    requireThat(item && typeof item === 'object', 'Each check needs a payee and amount')
    const number = profile.next_number + index, id = uid(), amount = cents(item.amount, 'Check amount'), contactId = text(item.contactId, 'Payee')
    const memo = optionalText(item.memo, 'Memo', 500)
    requireThat(item.kind === 'expense' || item.kind === 'bill', 'Choose expense or bill payment')
    const draft: Data = { ...dimensionTags(item), kind: item.kind, contactId, amount: (amount / 100).toFixed(2), memo }
    let expenseBillId: string | null = null
    if (item.kind === 'expense') {
      draft.accountId = text(item.accountId, 'Expense account')
      draft.description = text(item.description ?? memo, 'Expense description', 500)
      const expense = await billStatements(c, { vendorId: contactId, reference: `Check ${number} expense`, billDate: day, post: true,
        memo, lines: [{ ...dimensionTags(draft), accountId: draft.accountId, amount: draft.amount, description: draft.description }] })
      expenseBillId = expense.id
      statements.push(...expense.statements)
    } else {
      const allocations = list<Data>(item.allocations, 'Bills paid', 100).map(allocation => {
        requireThat(allocation && typeof allocation === 'object', 'Each bill payment needs a bill and amount')
        return { targetId: text(allocation.targetId, 'Bill'), amount: cents(allocation.amount, 'Bill payment') }
      })
      requireThat(allocations.reduce((total, allocation) => total + allocation.amount, 0) === amount, 'Allocate the full check amount to its bills')
      requireThat(new Set(allocations.map(a => a.targetId)).size === allocations.length, 'Choose each bill once per check')
      draft.allocations = []
      for (const allocation of allocations) {
        const target = await bill(c.db, allocation.targetId)
        requireThat(target.status === 'posted', 'Choose a recorded bill for the check', 409)
        requireThat(target.bill_date <= day, 'Check date cannot precede the bill date')
        statements.push(guard("EXISTS (SELECT 1 FROM pt_bills WHERE id = ? AND vendor_id = ? AND status = 'posted')", target.id, contactId))
        draft.allocations.push({ targetId: target.id, amount: (allocation.amount / 100).toFixed(2) })
      }
    }
    const p = await paymentStatements(c.db, c.actor, { ...dimensionTags(draft), direction: 'paid', contactId, date: day, amount: draft.amount, bankAccountId: bank.id,
      reference: String(number), method: 'check', memo, allocations: expenseBillId ? [] : draft.allocations })
    statements.push(...p.statements)
    if (expenseBillId) statements.push(q("INSERT INTO pt_allocations (id, source_kind, source_id, target_kind, target_id, amount_cents, allocation_date, created_by, created_at) VALUES (?, 'payment', ?, 'bill', ?, ?, ?, ?, ?)", uid(), p.id, expenseBillId, amount, day, c.actor.email, now()))
    const payee = await one(c.db, 'SELECT name, address, phone FROM pt_contacts WHERE id = ? AND active = 1 AND erased_at IS NULL', contactId)
    requireThat(payee, 'Choose an active vendor')
    draft.payee = payee.name
    drafts.push({ id, item: draft, amount, phone: payee.phone })
    statements.push(guard('EXISTS (SELECT 1 FROM pt_contacts WHERE id = ? AND active = 1 AND erased_at IS NULL AND name = ? AND address = ?)', contactId, payee.name, payee.address),
      guard("NOT EXISTS (SELECT 1 FROM pt_payments WHERE bank_account_id = ? AND method = 'check' AND reference = ? AND id <> ?)", bank.id, String(number), p.id),
      q('INSERT INTO pt_checks (id, batch_id, bank_account_id, number, payment_id, expense_bill_id, payee, memo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, batchId, bank.id, number, p.id, expenseBillId, payee.name, memo))
    // The release attaches its approval to this same check before the audit event.
    statements.push(audit(who(c.actor), 'check.issue', 'check', id, { batchId, bankAccountId: bank.id, number, paymentId: p.id, amount, payee: payee.name, kind: item.kind }))
  }
  return { bankId: bank.id, day, profile, drafts, statements, batchId }
}

export const issueChecks: Command = { need: 'record', async run(c, b) {
  const plan = await checkPlan(c, b), changes = await vendorChanges(c.db)
  const policy = await firstCheckSettings(c.db), threshold = policy.threshold_cents
  const holdIds = new Map<string, string>()
  const holdWrites: Sql[] = []
  const issueGuards = [settingsUnchanged(policy.revision)]
  for (const vendorId of new Set<string>(plan.drafts.map(d => d.item.contactId))) {
    const drafts = plan.drafts.filter(d => d.item.contactId === vendorId)
    const pending = await one(c.db, pendingVendorHold, vendorId)
    if (pending) {
      holdIds.set(vendorId, pending.id)
      continue
    }
    issueGuards.push(guard(`NOT EXISTS (${pendingVendorHold})`, vendorId))
    if (threshold === null) continue
    const own = changes.filter(x => x.vendorId === vendorId), history = [vendorId, c.actor.email, threshold], paid = await one(c.db, priorVendorPayment, ...history)
    // Checks to one payee are read together: these and the earlier ones nobody has confirmed yet.
    const open = []
    for (const d of drafts) if (!paid || await unconfirmedPayee(c.db, own, d.item, c.actor.email)) open.push(d)
    const earlier = await openChecks(c.db, vendorId, paid ? own : null)
    const together = open.reduce((n, d) => n + d.amount, 0) + (open.length ? earlier.amount : 0)
    if (together <= threshold) {
      issueGuards.push(earlier.unchanged, ...(paid && !open.length ? [guard(`EXISTS (${priorVendorPayment})`, ...history)] : []))
      continue
    }
    const draft = open.reduce((most, d) => d.amount > most.amount ? d : most)
    const hold = await newHold(c, draft, plan.bankId, plan.day, threshold, own, together)
    if (!paid) holdWrites.push(guard(`NOT EXISTS (${priorVendorPayment})`, ...history))
    holdIds.set(vendorId, hold.id)
    holdWrites.push(...hold.statements)
  }
  if (holdIds.size) {
    // A held batch has no financial effects. Each held vendor has one task,
    // and the other checks can be submitted separately.
    if (holdWrites.length) await run(c.db, [...bankAuthority(c.actor, [plan.bankId]), settingsUnchanged(policy.revision), periodOpen(plan.day),
      guard('EXISTS (SELECT 1 FROM pt_check_profiles WHERE bank_account_id = ? AND revision = ?)', plan.bankId, plan.profile.revision), ...holdWrites])
    return { status: 'held', holdIds: [...holdIds.values()] }
  }
  await run(c.db, [...issueGuards, ...plan.statements])
  const payees = new Set(plan.drafts.map(d => d.item.contactId))
  return { ...await batchView(c.db, plan.batchId), vendorChanges: changes.filter(x => payees.has(x.vendorId)) }
} }

export const approveCheckHold: Command = { need: 'post', async run(c, b) {
  const hold = await pendingHold(c.db, text(b.id, 'Check hold'))
  const access = [...bankAuthority(c.actor, [hold.bank_account_id], 'post'), ...approvalAuthority(c.actor, 'payment', hold.amount_cents, 'post')]
  requireThat(hold.callback_at, 'Record the callback before approving this check', 409)
  requireThat(c.actor.email !== hold.requested_by && c.actor.email !== hold.callback_by, 'A different person must approve this check', 403)
  const phone = await requireOnFilePhone(hold), number = numberToConfirm(await vendorChanges(c.db, hold.vendor_id), hold)
  requireThat(!number || b.confirmedPhone === hold.vendor_phone, `${number?.by} changed this vendor’s number from ${number?.was || 'none'} to ${number?.now} on ${number && longDay(number.at.slice(0, 10))}. Check the new number yourself, for example on an earlier invoice, then approve with confirmedPhone set to it.`, 409)
  const profile = await one(c.db, 'SELECT revision FROM pt_check_profiles WHERE bank_account_id = ?', hold.bank_account_id)
  const plan = await checkPlan(c, { bankAccountId: hold.bank_account_id, revision: profile?.revision, date: hold.check_date, items: [JSON.parse(hold.payload)] })
  const checkId = plan.drafts[0].id
  await run(c.db, [...access, phone,
    guard("EXISTS (SELECT 1 FROM pt_first_check_holds WHERE id = ? AND status = 'pending' AND payload = ? AND callback_at = ? AND callback_by = ? AND requested_by = ?)", hold.id, hold.payload, hold.callback_at, hold.callback_by, hold.requested_by),
    ...plan.statements,
    q("UPDATE pt_first_check_holds SET status = 'released', check_id = ?, payload = NULL, phone_hash = NULL WHERE id = ?", checkId, hold.id), changed(),
    approval(who(c.actor), 'check', checkId, hold.id, 'check.release', 'approved'),
    audit(who(c.actor), 'check.release', 'check-hold', hold.id, { checkId, batchId: plan.batchId, vendorId: hold.vendor_id, confirmedNewNumber: !!number })])
  return batchView(c.db, plan.batchId)
} }
