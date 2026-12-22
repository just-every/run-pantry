// One entry becomes one ordinary Pantry record, through the same statements a person's work uses.
import { who, type Integration } from '../access'
import type { Context } from '../context'
import { now, period, requireThat, scale, uid, type Data } from '../core'
import { creditAllocationPlan } from '../customer-credits'
import { writeOffDraft } from '../approved-write-offs'
import { all, audit, changed, guard, one, q, type Sql } from '../db'
import { dimensionTags } from '../dimensions'
import { prepareInvoice } from '../integrations/postings'
import { invoice, nextNumber } from '../invoices'
import { paymentAllocationPlan, paymentStatements } from '../payables'
import { moneyFence } from '../processor-payouts/held'
import { refundJournal } from '../refunds/posting'
import { releaseAllocations } from '../refunds/release'
import { refundSource } from '../refunds/store'
import { issuedWriteOff, writeOffLimit } from '../write-offs'
import { choose, taxCode, type Books } from './books'
import { customerFor } from './customers'
import { claimed, linkOf, recovered, type Link } from './links'
import { bookedRefund, enteredReceipt, payoutReceipt } from './paid-out'
import { Refusal, type Applied, type Entry, type Of } from './shape'

export type Job = { c: Context & { actor: Integration }; source: string; books: Books; accounts: Data; day: string; lateNote: string }
type Prepared = { record: Link['record']; day: string; statements: Sql[]; adopted?: boolean; waiting?: boolean }

const text = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`
const later = (a: string, b: string) => a > b ? a : b
/** A record the books already held counts on the entry's own date unless it sits in another month. */
const sameMonth = (day: string, held: string) => period(day) === period(held) ? day : held

async function needs(job: Job, id: string, kinds: Entry['kind'][]): Promise<Link> {
  const link = await linkOf(job.c.db, job.source, id)
  if (link) requireThat(kinds.includes(link.kind), `${id} is a ${link.kind} entry. Name a ${kinds.join(' or ')} entry here.`)
  const waiting = link?.record.kind === 'invoice' && (await one(job.c.db, 'SELECT status FROM pt_invoices WHERE id=?', link.record.id))?.status !== 'issued'
  if (!link || waiting) throw new Refusal('waits_for', `Entry ${id} ${waiting ? 'waits for approval in Pantry' : 'is not in the books yet'}.`, 'Clear that entry first, then send this one again.')
  return link
}

const allocations = async (job: Job, applied: Applied[]) => {
  const out = []
  for (const a of applied) out.push({ targetId: (await needs(job, a.invoice, ['invoice', 'recovery'])).record.id, amount: text(a.amount) })
  return out
}

/** A bill the books already hold under this number is this bill only when every figure agrees. */
async function held(job: Job, e: Of<'invoice'> | Of<'credit'> | Of<'recovery'>, customerId: string, total: number, tax: number) {
  const row = await one(job.c.db, 'SELECT * FROM pt_invoices WHERE number=?', e.number)
  if (!row) return null
  if (row.kind === e.kind && row.status === 'issued' && !row.void_date && !row.write_off && row.customer_id === customerId && row.issue_date === e.date && row.total_cents === total && row.tax_cents === tax
    && !await claimed(job.c.db, row.id)) return row.id as string
  throw new Refusal('number_taken', `Pantry already holds ${row.status} ${row.kind} ${e.number}: ${text(row.total_cents)} on ${row.issue_date}. It is not this entry.`, 'Compare the two records. Give one of them its own number in the tool that issued it.')
}

async function document(job: Job, e: Of<'invoice'> | Of<'credit'>): Promise<Prepared> {
  const target = e.kind === 'credit' ? await invoice(job.c.db, (await needs(job, e.invoice, ['invoice', 'recovery'])).record.id) : null
  const customerId: string = target?.customer_id ?? await customerFor(job.c, job.source, e.customer)
  const taxes = e.lines.map(l => l.tax?.amount ?? 0)
  const adopted = await held(job, e, customerId, e.total, taxes.reduce((n, t) => n + t, 0))
  if (adopted) return { record: { kind: 'invoice', id: adopted }, day: e.date, statements: [], adopted: true }
  const income = choose(job.books, 'income', job.accounts.income)
  const lines = e.lines.map(l => {
    const code = taxCode(job.books, l.tax, job.accounts.salesTax), expected = l.tax ? scale(l.net, l.tax.rate, 100000) : 0
    if (l.tax && Math.abs(expected - l.tax.amount) > 5 * l.parts) throw new Refusal('tax_differs', `${l.tax.rate / 1000}% of ${text(l.net)} is ${text(expected)}, and the bill says ${text(l.tax.amount)}.`, 'Correct the bill in the billing tool, then send the correction.')
    return { description: l.description, quantity: '1', rate: text(l.net), accountId: income, taxCode: code }
  })
  const day = target ? later(job.day, target.issue_date) : job.day
  const p = await prepareInvoice(job.c, { kind: e.kind, customerId, number: e.number, issueDate: day, dueDate: later(day, e.kind === 'invoice' ? e.due : day), post: true,
    memo: [e.kind === 'credit' ? e.reason : '', job.lateNote].filter(Boolean).join(' '), lines, ...(target ? { creditFor: target.id } : {}) }, { charged: taxes, rounding: e.lines.map(l => 5 * l.parts) })
  return { record: { kind: 'invoice', id: p.id }, day, statements: p.statements }
}

/** A receipt the books already hold may still have money on account that this entry gives to its other invoices. */
async function applyRest(job: Job, paymentId: string, receivedOn: string, targets: { targetId: string }[], applied: Applied[]): Promise<Sql[]> {
  const db = job.c.db, used = await all(db, "SELECT target_id, amount_cents FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND voided_by IS NULL", paymentId), list: Data[] = []
  const { row, available } = await refundSource(db, 'payment', paymentId), full = used.reduce((sum, a) => sum + a.amount_cents, 0) === row.amount_cents
  let left = available
  for (const [n, { targetId }] of targets.entries()) {
    const has = used.filter(a => a.target_id === targetId).reduce((sum, a) => sum + a.amount_cents, 0), sale = await invoice(db, targetId), missing = Math.min(applied[n].amount - has, sale.open_cents), amount = Math.min(missing, left)
    if (full && missing > 0) throw new Refusal('not_open', `This payment is in the books, and all of it is on another invoice. ${sale.number} still shows ${text(missing)} open.`, `Ask a person to apply the customer's credit to ${sale.number}, then send this entry again.`)
    if (amount > 0) { list.push({ targetId, amount: text(amount) }); left -= amount }
  }
  return list.length ? (await paymentAllocationPlan(job.c, { paymentId, date: later(job.day, receivedOn), allocations: list })).statements : []
}

async function payment(job: Job, e: Of<'payment'>): Promise<Prepared> {
  const targets = await allocations(job, e.applied)
  const contactId: string = targets.length ? (await invoice(job.c.db, targets[0].targetId)).customer_id : await customerFor(job.c, job.source, e.customer)
  const fence = await moneyFence(job.c.db, [contactId])
  // A Stripe payment ID names one payment, whatever day each side gave it.
  const same = await one(job.c.db, `SELECT id, payment_date FROM pt_payments WHERE direction='received' AND contact_id=?1 AND (payment_date=?2 OR ?4 GLOB 'pi_*') AND amount_cents=?3 AND reference=?4 AND reversal_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM pt_audit WHERE action='sales-ledger.record' AND json_extract(detail,'$.recordId')=pt_payments.id) ORDER BY id LIMIT 1`, contactId, e.date, e.amount, e.reference)
  if (same) return { record: { kind: 'payment', id: same.id }, day: sameMonth(e.date, same.payment_date), statements: await applyRest(job, same.id, same.payment_date, targets, e.applied), adopted: true }
  const paidOut = await payoutReceipt(job.c.db, contactId, e, targets.length === 1 ? targets[0].targetId : null)
  if (paidOut) return { record: { kind: 'payment', id: paidOut.id }, day: sameMonth(e.date, paidOut.day), statements: await applyRest(job, paidOut.id, paidOut.day, targets, e.applied), adopted: true }
  const { same: entered, perhaps } = await enteredReceipt(job.c.db, contactId, e)
  if (entered) return { record: { kind: 'payment', id: entered.id }, day: sameMonth(e.date, entered.day), statements: await applyRest(job, entered.id, entered.day, targets, e.applied), adopted: true }
  if (perhaps) throw new Refusal('maybe_recorded', `The books already hold a receipt of ${text(e.amount)} from this customer on ${perhaps.day}, entered in Pantry and not yet matched to a bank line. It may be this money.`,
    `Nothing was booked twice. Match receipt ${perhaps.id} to its own bank line with pantry.match.record, then send this entry again: Pantry then knows whether it is the same money. If the receipt was entered by mistake, reverse it with pantry.receipt.reverse instead.`)
  const p = await paymentStatements(job.c.db, who(job.c.actor), { direction: 'received', contactId, date: job.day, amount: text(e.amount), bankAccountId: choose(job.books, 'bank', job.accounts.bank),
    reference: e.reference, memo: job.lateNote, allocations: targets })
  return { record: { kind: 'payment', id: p.id }, day: job.day, statements: [fence, ...p.statements] }
}

/** What the receipt covers of these invoices beyond the parts this tool's entries already stand for counts first. */
async function notYetApplied(job: Job, paymentId: string, applied: Applied[]): Promise<Applied[]> {
  const db = job.c.db, told = (await all(db, "SELECT json_extract(detail,'$.facts') AS facts FROM pt_audit WHERE action='sales-ledger.record' AND json_extract(detail,'$.recordId')=? AND json_extract(detail,'$.recordKind') IN ('payment','application')", paymentId))
    .flatMap(r => JSON.parse(r.facts).at(-1) as [string, number][])
  const out: Applied[] = []
  for (const a of applied) {
    const target = (await needs(job, a.invoice, ['invoice', 'recovery'])).record.id
    const has = Number((await one(db, "SELECT COALESCE(SUM(amount_cents),0) AS n FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND target_id=? AND voided_by IS NULL", paymentId, target))!.n)
    const amount = a.amount - Math.min(a.amount, Math.max(0, has - told.filter(([id]) => id === a.invoice).reduce((n, [, part]) => n + part, 0)))
    if (amount) out.push({ invoice: a.invoice, amount })
  }
  return out
}

async function application(job: Job, e: Of<'application'>): Promise<Prepared> {
  const from = await needs(job, e.of, ['payment', 'credit']), day = later(job.day, from.date)
  // A receipt entered here first may already stand against the invoice. Only what is missing is applied.
  const rest = from.record.kind === 'payment' ? await notYetApplied(job, from.record.id, e.applied) : e.applied
  if (!rest.length) return { record: { kind: 'application', id: from.record.id }, day, statements: [] }
  const list = await allocations(job, rest)
  const plan = from.record.kind === 'payment' ? await paymentAllocationPlan(job.c, { paymentId: from.record.id, date: day, allocations: list })
    : await creditAllocationPlan(job.c, { creditId: from.record.id, date: day, allocations: list })
  return { record: { kind: 'application', id: from.record.id }, day, statements: plan.statements }
}

async function refund(job: Job, e: Of<'refund'>): Promise<Prepared> {
  const from = await needs(job, e.of, ['payment', 'credit']), kind = from.record.kind === 'payment' ? 'payment' : 'credit', day = later(job.day, from.date), db = job.c.db
  const reopen = e.invoice ? (await needs(job, e.invoice, ['invoice', 'recovery'])).record.id : undefined
  const { row, available } = await refundSource(db, kind, from.record.id)
  const sales: string[] = kind === 'credit' ? [row.credit_for] : reopen ? [reopen] : (await all(db, "SELECT DISTINCT target_id FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND target_kind='invoice'", row.id)).map(a => a.target_id)
  const fence = await moneyFence(db, [row.customer_id]), booked = await bookedRefund(db, kind, from.record.id, sales, e)
  if (booked && booked.status !== 'succeeded') throw new Refusal('waits_for', 'Pantry’s Stripe connection is still recording a refund of this amount.', 'Send this entry again once Stripe has finished it.')
  if (booked) {
    // Pantry's own connection took the refund off the payment, which opened the invoice again. The credit closes it.
    const open = kind === 'credit' && booked.source_id !== from.record.id ? Math.min(row.total_cents, e.amount, (await invoice(db, sales[0])).open_cents) : 0
    const closes = open > 0 ? await creditAllocationPlan(job.c, { creditId: from.record.id, date: later(day, booked.day), allocations: [{ targetId: sales[0], amount: text(open) }] }) : null
    return { record: { kind: 'refund', id: booked.id }, day: sameMonth(e.date, booked.day), statements: closes?.statements ?? [], adopted: true }
  }
  if (kind === 'credit' && e.amount > available) throw new Refusal('not_open', `Credit ${row.number} has ${text(Math.max(0, available))} of paid money left to refund.`, 'The credit went to what the invoice still owed. Send this as a refund of the payment, with its invoice.')
  const id = uid(), journalId = uid(), actor = who(job.c.actor), reason = [e.reason, job.lateNote].filter(Boolean).join(' ')
  const refunded = { id, amount_cents: e.amount, refund_date: day, customer_id: row.customer_id, bank_account_id: row.bank_account_id ?? choose(job.books, 'bank', job.accounts.bank), reason }
  return { record: { kind: 'refund', id }, day, statements: [fence,
    q(`INSERT INTO pt_customer_refunds (id,source_kind,source_id,customer_id,invoice_id,payment_id,amount_cents,refund_date,bank_account_id,method,reason,status,revision,prepared_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,'recorded',?,'draft',?,?,?,?)`, id, kind, row.id, row.customer_id, kind === 'credit' ? row.credit_for : reopen ?? null, kind === 'payment' ? row.id : null, e.amount, day, refunded.bank_account_id, reason, uid(), actor.email, now(), now()),
    ...await refundJournal(db, refunded, journalId, actor.email, 'import'),
    ...(kind === 'payment' ? await releaseAllocations(db, actor, row.id, refunded, reason, reopen) : []),
    q("UPDATE pt_customer_refunds SET status='succeeded',journal_id=?,revision=? WHERE id=? AND status='draft'", journalId, uid(), id), changed(),
    audit(actor, 'customer-refund.outcome', 'customer-refund', id, { status: 'succeeded', journalId, method: 'recorded' })] }
}

/** Within the owner's limit it posts. Above it, a draft for the whole balance waits for approval. */
async function badDebt(job: Job, e: Of<'bad_debt'>): Promise<Prepared> {
  const db = job.c.db, target = await invoice(db, (await needs(job, e.invoice, ['invoice', 'recovery'])).record.id), day = later(job.day, target.issue_date), limit = await writeOffLimit(db)
  requireThat(e.amount <= target.open_cents, `${target.number} has ${text(target.open_cents)} open in Pantry.`, 409)
  const accountId = choose(job.books, 'badDebts', job.accounts.badDebts), reason = [e.reason, job.lateNote].filter(Boolean).join(' ')
  if (e.amount > limit) {
    if (e.amount !== target.open_cents) throw new Refusal('not_supported', `A bad debt above the owner's limit of ${text(limit)} must be the whole balance, ${text(target.open_cents)}.`, 'Ask the owner to raise the limit, or give up the whole balance.')
    const draft = await writeOffDraft(job.c, { invoiceId: target.id, date: day, accountId, reason: reason.slice(0, 500) })
    return { record: { kind: 'invoice', id: draft.id }, day, statements: draft.statements, waiting: true }
  }
  const issued = await issuedWriteOff(db, who(job.c.actor), { kind: 'credit', number: await nextNumber(db, 'credit'), item: { id: target.id, contact_id: target.customer_id, name: target.customer_name, destination_state: target.destination_state },
    amount: e.amount, day, memo: `Bad-debt write-off of ${target.number}: ${reason}`, accountId, tags: dimensionTags({}) })
  return { record: { kind: 'invoice', id: issued.id }, day, statements: [guard('COALESCE((SELECT limit_cents FROM pt_write_off_policy WHERE id=1),10000)>=?', e.amount), ...issued.statements] }
}

async function recovery(job: Job, e: Of<'recovery'>): Promise<Prepared> {
  const db = job.c.db, target = await invoice(db, (await needs(job, e.invoice, ['invoice'])).record.id), day = later(job.day, target.issue_date)
  const given = await one(db, "SELECT COALESCE(SUM(total_cents),0) AS n, MAX(id) AS id FROM pt_invoices WHERE kind='credit' AND write_off=1 AND status='issued' AND credit_for=?", target.id)
  const back = await recovered(db, job.source, e.invoice)
  requireThat(e.amount <= given!.n - back, `${text(given!.n - back)} of ${target.number} is written off in Pantry and not yet recovered.`, 409)
  await held(job, e, target.customer_id, e.amount, 0)
  const account = await one(db, 'SELECT account_id FROM pt_invoice_lines WHERE invoice_id=?', given!.id)
  const issued = await issuedWriteOff(db, who(job.c.actor), { kind: 'invoice', number: e.number, item: { id: target.id, contact_id: target.customer_id, name: target.customer_name, destination_state: target.destination_state },
    amount: e.amount, day, memo: ['Recovered on', target.number, 'after a bad debt.', job.lateNote].filter(Boolean).join(' '), accountId: account!.account_id, tags: dimensionTags({}) })
  return { record: { kind: 'invoice', id: issued.id }, day, statements: issued.statements }
}

export function prepare(job: Job, e: Entry): Promise<Prepared> {
  switch (e.kind) {
    case 'invoice': case 'credit': return document(job, e)
    case 'payment': return payment(job, e)
    case 'application': return application(job, e)
    case 'refund': return refund(job, e)
    case 'bad_debt': return badDebt(job, e)
    case 'recovery': return recovery(job, e)
    case 'other': throw new Refusal('not_supported', `Pantry has no record for this: ${e.reason}`, 'Ask the accountant to post it by hand. The check keeps naming it.')
  }
}
