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
import { convertDocument, creditTerms, currencyDocument, documentCurrency, documentRate, noteFor, partOf, settle, settledNote, settledStatements, settlementEvent, settlementFence, settlements, share, taxRounding, type Money } from '../currency/foreign'
import { choose, taxCode, type Books } from './books'
import { customerFor } from './customers'
import { claimed, linkCurrency, linkOf, recovered, writtenOff, type Link } from './links'
import { bookedRefund, enteredReceipt, payoutReceipt } from './paid-out'
import { Refusal, type Applied, type Entry, type InBooks, type Of } from './shape'

export type Job = { c: Context & { actor: Integration }; source: string; books: Books; accounts: Data; day: string; lateNote: string }
type Prepared = { record: Link['record']; day: string; statements: Sql[]; adopted?: boolean; waiting?: boolean }

const text = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`
const later = (a: string, b: string) => a > b ? a : b
/** A record the books already held counts on the entry's own date unless it sits in another month. */
const sameMonth = (day: string, held: string) => period(day) === period(held) ? day : held

async function needs(job: Job, id: string, kinds: Entry['kind'][], currency: string): Promise<Link> {
  const link = await linkOf(job.c.db, job.source, id)
  if (link) requireThat(kinds.includes(link.kind), `${id} is a ${link.kind} entry. Name a ${kinds.join(' or ')} entry here.`)
  if (link && linkCurrency(link) !== currency) throw new Refusal('other_currency', `Entry ${id} is in ${linkCurrency(link)}, and this one is in ${currency}.`, 'Send it in the currency of the entry it names, with the bank amount in books.')
  const waiting = link?.record.kind === 'invoice' && (await one(job.c.db, 'SELECT status FROM pt_invoices WHERE id=?', link.record.id))?.status !== 'issued'
  if (!link || waiting) throw new Refusal('waits_for', `Entry ${id} ${waiting ? 'waits for approval in Pantry' : 'is not in the books yet'}.`, 'Clear that entry first, then send this one again.')
  return link
}

const allocations = async (job: Job, applied: Applied[], currency: string) => {
  const out = []
  for (const a of applied) out.push({ targetId: (await needs(job, a.invoice, ['invoice', 'recovery'], currency)).record.id, amount: text(a.amount) })
  return out
}

const abroad = (job: Job, e: Entry) => e.currency !== job.books.currency
async function foreignDocument(job: Job, id: string) {
  const native = await invoice(job.c.db, id), doc = await currencyDocument(job.c.db, 'invoice', id)
  requireThat(doc, `${native.number} has no amount in another currency in Pantry`, 409)
  return { native, doc }
}
/** The bank's side of a payment or refund, as the entry brings it. */
const moneyOf = (job: Job, b: InBooks): Money => ({ amount: b.amount, rate: b.rate, exchangeAccountId: job.accounts.exchange || null,
  fee: b.fee ? { amount: b.fee, accountId: choose(job.books, 'fees', job.accounts.fees) } : null })
const notYet = (what: string) => new Refusal('not_supported', `Pantry does not record ${what} in another currency from a billing tool yet.`, 'Ask the accountant to post it by hand. The check keeps naming it.')

/** A bill the books already hold under this number is this bill only when every figure agrees. */
async function held(job: Job, e: Of<'invoice'> | Of<'credit'> | Of<'recovery'>, customerId: string, total: number, tax: number) {
  const row = await one(job.c.db, 'SELECT * FROM pt_invoices WHERE number=?', e.number)
  if (!row) return null
  if (row.kind === e.kind && row.status === 'issued' && !row.void_date && !row.write_off && row.customer_id === customerId && row.issue_date === e.date && row.total_cents === total && row.tax_cents === tax
    && !await claimed(job.c.db, row.id)) return row.id as string
  throw new Refusal('number_taken', `Pantry already holds ${row.status} ${row.kind} ${e.number}: ${text(row.total_cents)} on ${row.issue_date}. It is not this entry.`, 'Compare the two records. Give one of them its own number in the tool that issued it.')
}

async function document(job: Job, e: Of<'invoice'> | Of<'credit'>): Promise<Prepared> {
  const db = job.c.db, target = e.kind === 'credit' ? await invoice(db, (await needs(job, e.invoice, ['invoice', 'recovery'], e.currency)).record.id) : null
  const customerId: string = target?.customer_id ?? await customerFor(job.c, job.source, e.customer)
  const sent = e.lines.map(l => ({ net: l.net, tax: l.tax?.amount ?? 0 }))
  // Another currency is converted once, at the entry's own rate or, for a credit, at its invoice's.
  const terms = abroad(job, e) && target ? await creditTerms(db, target, (await foreignDocument(job, target.id)).doc, e.total) : null
  const converted = abroad(job, e) ? await convertDocument(db, { currency: e.currency, day: e.date, ...(terms ? { at: terms.rate, total: terms.total } : { rate: e.books?.rate }) }, sent) : null
  const taxes = converted?.taxes ?? sent.map(l => l.tax)
  const adopted = await held(job, e, customerId, converted?.total ?? e.total, taxes.reduce((n, t) => n + t, 0))
  if (adopted) {
    const doc = await currencyDocument(db, 'invoice', adopted)
    if ((doc?.currency ?? job.books.currency) !== e.currency || (doc && doc.foreign_cents !== e.total)) throw new Refusal('number_taken', `Pantry already holds ${e.kind} ${e.number} in another currency or for another amount of it. It is not this entry.`, 'Compare the two records. Give one of them its own number in the tool that issued it.')
    return { record: { kind: 'invoice', id: adopted }, day: e.date, statements: [], adopted: true }
  }
  const income = choose(job.books, 'income', job.accounts.income)
  const lines = e.lines.map((l, i) => {
    const code = taxCode(job.books, l.tax, job.accounts.salesTax), expected = l.tax ? scale(l.net, l.tax.rate, 100000) : 0
    if (l.tax && Math.abs(expected - l.tax.amount) > 5 * l.parts) throw new Refusal('tax_differs', `${l.tax.rate / 1000}% of ${text(l.net)} is ${text(expected)}, and the bill says ${text(l.tax.amount)}.`, 'Correct the bill in the billing tool, then send the correction.')
    return { description: l.description, quantity: '1', rate: text(converted?.nets[i] ?? l.net), accountId: income, taxCode: code }
  })
  const day = target ? later(job.day, target.issue_date) : job.day
  const p = await prepareInvoice(job.c, { kind: e.kind, customerId, number: e.number, issueDate: day, dueDate: later(day, e.kind === 'invoice' ? e.due : day), post: true,
    memo: [e.kind === 'credit' ? e.reason : '', job.lateNote, converted ? noteFor(converted.of) : ''].filter(Boolean).join(' '), lines, ...(target ? { creditFor: target.id } : {}) },
    { charged: taxes, rounding: e.lines.map(l => 5 * l.parts + (converted ? taxRounding(converted.of.rate.value, e.lines.length) : 0)) })
  if (!converted) return { record: { kind: 'invoice', id: p.id }, day, statements: p.statements }
  const by = who(job.c.actor)
  return { record: { kind: 'invoice', id: p.id }, day, statements: [...(target ? await settlementFence(db, [target.id]) : []), ...p.statements,
    ...documentCurrency(by, 'invoice', p.id, customerId, converted.total, converted.of),
    ...(terms?.applied ? [settlementEvent(by, { target: target!.id, sourceKind: 'credit', source: p.id, day, currency: e.currency, foreign: terms.applied, home: terms.appliedHome, rate: terms.rate })] : [])] }
}

const maybeRecorded = (amount: string, found: Data, matched?: boolean) => new Refusal('maybe_recorded', `The books already hold a receipt of ${amount} from this customer on ${found.day}, entered in Pantry and ${matched ? 'matched to a bank line that does not name this payment' : 'not yet matched to a bank line'}. It may be this money.`,
  matched ? `Nothing was booked twice. Import the statement that shows this money with pantry.statement.import. When the bank shows a second payment, send this entry again. When it is the same money, undo that match with pantry.match.undo, reverse receipt ${found.id} with pantry.receipt.reverse, send this entry again and then match the line.`
    : `Nothing was booked twice. Match receipt ${found.id} to its own bank line with pantry.match.record, then send this entry again: Pantry then knows whether it is the same money. If the receipt was entered by mistake, reverse it with pantry.receipt.reverse instead.`)

/** Money for invoices in another currency. The books take what the bank moved; the difference is an exchange gain or loss. */
async function foreignPayment(job: Job, e: Of<'payment'>): Promise<Prepared> {
  if (e.applied.reduce((n, a) => n + a.amount, 0) !== e.amount) throw notYet('money left on account')
  const db = job.c.db, by = who(job.c.actor), docs: { doc: Data; native: Data; foreign: number }[] = []
  for (const a of e.applied) docs.push({ ...await foreignDocument(job, (await needs(job, a.invoice, ['invoice'], e.currency)).record.id), foreign: a.amount })
  const contactId: string = docs[0].native.customer_id
  const fence = await moneyFence(db, [contactId])
  const events = await Promise.all(docs.map(d => settlements(db, d.native.id)))
  const covers = (id: string) => docs.every((d, i) => events[i].filter(x => x.source_id === id).reduce((n, x) => n + x.foreign_cents, 0) === d.foreign)
  // Recorded in Pantry already: the same day, reference and invoices, for the same foreign amounts.
  for (const p of await all(db, "SELECT id FROM pt_payments WHERE direction='received' AND contact_id=? AND payment_date=? AND reference=? AND reversal_id IS NULL ORDER BY id LIMIT 10", contactId, e.date, e.reference))
    if (covers(p.id) && !await claimed(db, p.id)) return { record: { kind: 'payment', id: p.id }, day: e.date, statements: [], adopted: true }
  const { same, perhaps, matched } = await enteredReceipt(db, contactId, e, e.books!.amount, [...new Set(events.flat().map(x => x.source_id as string))].filter(covers))
  if (same) return { record: { kind: 'payment', id: same.id }, day: sameMonth(e.date, same.day), statements: [], adopted: true }
  if (perhaps) throw maybeRecorded(`${e.currency} ${text(e.amount)}`, perhaps, matched)
  const s = await settle(db, 'in', e.date, docs, moneyOf(job, e.books!))
  const p =await paymentStatements(db, by, { direction: 'received', contactId, date: job.day, amount: text(s.home), bankAccountId: choose(job.books, 'bank', job.accounts.bank), reference: e.reference,
    memo: [job.lateNote, settledNote(s)].filter(Boolean).join(' '), allocations: s.parts.map(x => ({ targetId: x.native.id, amount: text(x.home) })) }, { exchange: { bank: s.bank, lines: s.lines } })
  return { record: { kind: 'payment', id: p.id }, day: job.day, statements: [fence, ...await settlementFence(db, docs.map(d => d.native.id)), ...s.rate.statements(by), ...p.statements, ...settledStatements(by, s, { kind: 'payment', id: p.id }, job.day)] }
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
  if (abroad(job, e)) return foreignPayment(job, e)
  const targets = await allocations(job, e.applied, e.currency)
  const contactId: string = targets.length ? (await invoice(job.c.db, targets[0].targetId)).customer_id : await customerFor(job.c, job.source, e.customer)
  const fence = await moneyFence(job.c.db, [contactId])
  // A Stripe payment ID names one payment, whatever day each side gave it.
  const same = await one(job.c.db, `SELECT id, payment_date FROM pt_payments WHERE direction='received' AND contact_id=?1 AND (payment_date=?2 OR ?4 GLOB 'pi_*') AND amount_cents=?3 AND reference=?4 AND reversal_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM pt_audit WHERE action='sales-ledger.record' AND json_extract(detail,'$.recordId')=pt_payments.id) ORDER BY id LIMIT 1`, contactId, e.date, e.amount, e.reference)
  if (same) return { record: { kind: 'payment', id: same.id }, day: sameMonth(e.date, same.payment_date), statements: await applyRest(job, same.id, same.payment_date, targets, e.applied), adopted: true }
  const paidOut = await payoutReceipt(job.c.db, contactId, e, targets.length === 1 ? targets[0].targetId : null)
  if (paidOut) return { record: { kind: 'payment', id: paidOut.id }, day: sameMonth(e.date, paidOut.day), statements: await applyRest(job, paidOut.id, paidOut.day, targets, e.applied), adopted: true }
  const { same: entered, perhaps, matched } = await enteredReceipt(job.c.db, contactId, e, e.amount)
  if (entered) return { record: { kind: 'payment', id: entered.id }, day: sameMonth(e.date, entered.day), statements: await applyRest(job, entered.id, entered.day, targets, e.applied), adopted: true }
  if (perhaps) throw maybeRecorded(text(e.amount), perhaps, matched)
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
    const target = (await needs(job, a.invoice, ['invoice', 'recovery'], job.books.currency)).record.id
    const has = Number((await one(db, "SELECT COALESCE(SUM(amount_cents),0) AS n FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND target_id=? AND voided_by IS NULL", paymentId, target))!.n)
    const amount = a.amount - Math.min(a.amount, Math.max(0, has - told.filter(([id]) => id === a.invoice).reduce((n, [, part]) => n + part, 0)))
    if (amount) out.push({ invoice: a.invoice, amount })
  }
  return out
}

async function application(job: Job, e: Of<'application'>): Promise<Prepared> {
  if (abroad(job, e)) throw notYet('a later application')
  const from = await needs(job, e.of, ['payment', 'credit'], e.currency), day = later(job.day, from.date)
  // A receipt entered here first may already stand against the invoice. Only what is missing is applied.
  const rest = from.record.kind === 'payment' ? await notYetApplied(job, from.record.id, e.applied) : e.applied
  if (!rest.length) return { record: { kind: 'application', id: from.record.id }, day, statements: [] }
  const list = await allocations(job, rest, e.currency)
  const plan = from.record.kind === 'payment' ? await paymentAllocationPlan(job.c, { paymentId: from.record.id, date: day, allocations: list })
    : await creditAllocationPlan(job.c, { creditId: from.record.id, date: day, allocations: list })
  return { record: { kind: 'application', id: from.record.id }, day, statements: plan.statements }
}

/** Money that went back in another currency: a paid credit, or the share of one invoice a payment had settled. */
async function foreignRefund(job: Job, e: Of<'refund'>, kind: 'payment' | 'credit', source: Data, invoiceId: string | undefined, id: string, day: string) {
  const db = job.c.db, by = who(job.c.actor), money = moneyOf(job, e.books!)
  if (kind === 'credit') {
    const s = await settle(db, 'out', e.date, [{ ...await foreignDocument(job, source.id), foreign: e.amount }], money)
    return { s, reopen: undefined, fence: await settlementFence(db, [source.id]), events: settledStatements(by, s, { kind: 'customer-refund', id }, day) }
  }
  const targets = await all(db, "SELECT DISTINCT target_id AS id FROM pt_allocations WHERE source_kind='payment' AND source_id=?", source.id)
  const reopen = invoiceId ?? (targets.length === 1 ? targets[0].id as string : undefined)
  if (!reopen) throw new Refusal('not_supported', 'This payment settled several invoices, and the refund names none of them.', 'Send one refund for each invoice, with invoice.')
  const own = (await settlements(db, reopen)).filter(x => x.source_id === source.id), foreign = own.reduce((n, x) => n + x.foreign_cents, 0), home = own.reduce((n, x) => n + x.home_cents, 0)
  requireThat(e.amount <= foreign, 'The refund is more than this payment settled of that invoice', 409)
  const s = await settle(db, 'out', e.date, [{ ...await foreignDocument(job, reopen), foreign: e.amount, home: share(home, e.amount, foreign) }], money)
  return { s, reopen, fence: await settlementFence(db, [reopen, source.id]), events: [settlementEvent(by, { target: reopen, sourceKind: 'payment', source: source.id, refund: id, day, currency: s.currency,
    foreign: -s.foreign, home: -s.home, bank: -s.bank, fee: s.fee, gain: s.gain, rate: s.rate, accountId: s.accountId })] }
}

async function refund(job: Job, e: Of<'refund'>): Promise<Prepared> {
  const from = await needs(job, e.of, ['payment', 'credit'], e.currency), kind = from.record.kind === 'payment' ? 'payment' : 'credit', day = later(job.day, from.date), db = job.c.db
  const named = e.invoice ? (await needs(job, e.invoice, ['invoice', 'recovery'], e.currency)).record.id : undefined
  const { row, available } = await refundSource(db, kind, from.record.id), id = uid()
  const sales: string[] = kind === 'credit' ? [row.credit_for] : named ? [named] : (await all(db, "SELECT DISTINCT target_id FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND target_kind='invoice'", row.id)).map(a => a.target_id)
  const other = abroad(job, e) ? await foreignRefund(job, e, kind, row, named, id, day) : null, amount = other?.s.home ?? e.amount, reopen = other ? other.reopen : named
  // A card processor books in the book currency, so a refund in another one is compared by what the bank moved.
  const fence = await moneyFence(db, [row.customer_id]), booked = await bookedRefund(db, kind, from.record.id, sales, other ? { ...e, amount: other.s.bank } : e)
  if (booked && other) throw new Refusal('not_supported', 'Pantry already booked a refund of this amount from a card payout or Stripe, in the book currency.', 'Do not send it again. Ask the owner to compare the two records.')
  if (booked && booked.status !== 'succeeded') throw new Refusal('waits_for', 'Pantry’s Stripe connection is still recording a refund of this amount.', 'Send this entry again once Stripe has finished it.')
  if (booked) {
    // Pantry's own connection took the refund off the payment, which opened the invoice again. The credit closes it.
    const open = kind === 'credit' && booked.source_id !== from.record.id ? Math.min(row.total_cents, e.amount, (await invoice(db, sales[0])).open_cents) : 0
    const closes = open > 0 ? await creditAllocationPlan(job.c, { creditId: from.record.id, date: later(day, booked.day), allocations: [{ targetId: sales[0], amount: text(open) }] }) : null
    return { record: { kind: 'refund', id: booked.id }, day: sameMonth(e.date, booked.day), statements: closes?.statements ?? [], adopted: true }
  }
  if (kind === 'credit' && amount > available) throw new Refusal('not_open', `Credit ${row.number} has ${text(Math.max(0, available))} of paid money left to refund.`, 'The credit went to what the invoice still owed. Send this as a refund of the payment, with its invoice.')
  const journalId = uid(), actor = who(job.c.actor), reason = [e.reason, job.lateNote].filter(Boolean).join(' ')
  const refunded = { id, amount_cents: amount, refund_date: day, customer_id: row.customer_id, bank_account_id: row.bank_account_id ?? choose(job.books, 'bank', job.accounts.bank), reason }
  return { record: { kind: 'refund', id }, day, statements: [fence, ...(other ? [...other.fence, ...other.s.rate.statements(actor)] : []),
    q(`INSERT INTO pt_customer_refunds (id,source_kind,source_id,customer_id,invoice_id,payment_id,amount_cents,refund_date,bank_account_id,method,reason,status,revision,prepared_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,'recorded',?,'draft',?,?,?,?)`, id, kind, row.id, row.customer_id, kind === 'credit' ? row.credit_for : reopen ?? null, kind === 'payment' ? row.id : null, amount, day, refunded.bank_account_id, reason, uid(), actor.email, now(), now()),
    ...await refundJournal(db, refunded, journalId, actor.email, 'import', other ? { bank: other.s.bank, lines: other.s.lines } : undefined),
    ...(kind === 'payment' ? await releaseAllocations(db, actor, row.id, refunded, reason, reopen) : []),
    q("UPDATE pt_customer_refunds SET status='succeeded',journal_id=?,revision=? WHERE id=? AND status='draft'", journalId, uid(), id), changed(),
    audit(actor, 'customer-refund.outcome', 'customer-refund', id, { status: 'succeeded', journalId, method: 'recorded' }), ...(other?.events ?? [])] }
}

/** Within the owner's limit it posts, counting what the invoice already lost. Above it, a draft for the whole balance waits for approval. */
async function badDebt(job: Job, e: Of<'bad_debt'>): Promise<Prepared> {
  const db = job.c.db, link = await needs(job, e.invoice, ['invoice', 'recovery'], e.currency), target = await invoice(db, link.record.id), day = later(job.day, target.issue_date), limit = await writeOffLimit(db)
  // A recovered part given up again is still a loss on the invoice it came from.
  const first = link.kind === 'recovery' ? await needs(job, JSON.parse(link.facts)[5], ['invoice'], e.currency) : link
  const lost = writtenOff(job.source, first.entry, first.record.id), before = (await one<{ n: number }>(db, `SELECT ${lost.sql} AS n`, ...lost.params))!.n
  const doc = abroad(job, e) ? (await foreignDocument(job, target.id)).doc : null, amount = doc ? (await partOf(db, doc, target, e.amount)).home : e.amount
  requireThat(amount <= target.open_cents, `${target.number} has ${text(target.open_cents)} open in Pantry.`, 409)
  const accountId = choose(job.books, 'badDebts', job.accounts.badDebts), reason = [e.reason, job.lateNote].filter(Boolean).join(' ')
  if (before + amount > limit) {
    if (amount !== target.open_cents) throw new Refusal('not_supported', `A bad debt above the owner's limit of ${text(limit)} must be the whole balance, ${text(target.open_cents)}.${before > 0 ? ` ${text(before)} is already written off.` : ''}`,'Ask the owner to raise the limit, or give up the whole balance.')
    const draft = await writeOffDraft(job.c, { invoiceId: target.id, date: day, accountId, reason: reason.slice(0, 500) })
    return { record: { kind: 'invoice', id: draft.id }, day, statements: draft.statements, waiting: true }
  }
  const issued = await issuedWriteOff(db, who(job.c.actor), { kind: 'credit', number: await nextNumber(db, 'credit'), item: { id: target.id, contact_id: target.customer_id, name: target.customer_name, destination_state: target.destination_state },
    amount, day, memo: `Bad-debt write-off of ${target.number}: ${reason}`, accountId, tags: dimensionTags({}) })
  const by = who(job.c.actor), rate = doc && documentRate(doc)
  return { record: { kind: 'invoice', id: issued.id }, day, statements: [guard(`COALESCE((SELECT limit_cents FROM pt_write_off_policy WHERE id=1),10000)>=?+${lost.sql}`, amount, ...lost.params),...(doc ? await settlementFence(db, [target.id]) : []), ...issued.statements,
    ...(rate ? [...documentCurrency(by, 'invoice', issued.id, target.customer_id, amount, { currency: e.currency, home: job.books.currency, foreign: e.amount, rate }),
      settlementEvent(by, { target: target.id, sourceKind: 'credit', source: issued.id, day, currency: e.currency, foreign: e.amount, home: amount, rate })] : [])] }
}

async function recovery(job: Job, e: Of<'recovery'>): Promise<Prepared> {
  if (abroad(job, e)) throw notYet('a recovered bad debt')
  const db = job.c.db, target = await invoice(db, (await needs(job, e.invoice, ['invoice'], e.currency)).record.id), day = later(job.day, target.issue_date)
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
