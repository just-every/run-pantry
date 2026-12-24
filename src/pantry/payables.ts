import { allocationRoom, requireRoom } from './allocation-dates'
import { refunded } from './refunds/store'
import { dimensionRefusal, dimensionsView, dimensionTags } from './dimensions'
import { dimensionAmounts } from './dimensions/allocations'
// Payables and recorded money movement. Bills post expense against payables;
// payments record money that moved outside Pantry and allocate it to open items.
import { nativeApprovalAuthority } from './access-policy/approvals'
import { bankAuthority } from './access-policy/banks'
import { authority, who, type Actor } from './access'
import { addDays, cents, date, list, now, optionalText, requireThat, text, uid, type Data } from './core'
import { all, assertOpen, audit, changed, guard, one, periodOpen, q, run, type AuditActor, type Sql } from './db'
import { controlAccount } from './accounts'
import { contact } from './contacts'
import { entryStatements, type Line } from './journal'
import { invoice, openBalance } from './invoices'
import type { Command, Context } from './context'
import { billLifecycle } from './bill-lifecycle'
import { METHODS } from './contractors'
import { requiresOwner } from './receipts/draft-approval'
import { billRulePayload, billRules, manualBillPostingApproval } from './bill-approval'
import { paymentReceivedAlert } from './notifications/delivery'
import { takeEarlyDiscounts } from './early-payment'
import { onceByForm, type FormRecord } from './repeats'
import { billLineStatements, purchaseCodes, purchaseTax, reverseChargePostings, withTaxLines } from './vat'

const billLineDetails = `SELECT l.*, s.id IS NOT NULL AS expense_eligible, e.revision AS expense_revision, e.customer_id AS expense_customer_id,
  e.project_id AS expense_project_id, e.description AS expense_description, e.markup_bps AS expense_markup_bps,
  e.charge_cents AS expense_charge_cents, il.invoice_id AS expense_invoice_id, t.account_id AS tax_account_id, COALESCE(t.retired_name, t.name) AS tax_code_name
  FROM pt_bill_lines l LEFT JOIN pt_tax_codes t ON t.id = l.tax_code LEFT JOIN pt_billable_bill_sources s ON s.id = l.id
  LEFT JOIN pt_billable_expenses e ON e.bill_line_id = l.id
  LEFT JOIN pt_invoice_lines il ON il.billable_expense_id = e.id`

export async function bill(db: D1Database, id: string) {
  const row = await one(db, 'SELECT b.*, c.name AS vendor_name FROM pt_bills b JOIN pt_contacts c ON c.id = b.vendor_id WHERE b.id = ?', id)
  requireThat(row, 'Bill not found', 404)
  row.lines = await all(db, `${billLineDetails} WHERE l.bill_id = ? ORDER BY l.line_no`, id)
  row.documents = await all(db, "SELECT id, name, sha256 FROM pt_documents WHERE linked_kind = 'bill' AND linked_id = ?", id)
  row.open_cents = row.status === 'void' ? 0 : await openBalance(db, 'bill', id, row.total_cents)
  return row
}

export async function parseBill(db: D1Database, b: Data, rounding?: number) {
  const vendor = await contact(db, text(b.vendorId, 'Vendor'), 'vendor')
  requireThat(vendor.active, 'Vendor is inactive')
  const billDate = date(b.billDate, 'Bill date'), dueDate = b.dueDate ? date(b.dueDate, 'Due date') : addDays(billDate, vendor.terms_days)
  requireThat(dueDate >= billDate, 'Due date is on or after the bill date')
  const accounts = new Map((await all(db, 'SELECT id, type, subtype, active FROM pt_accounts')).map(a => [a.id, a]))
  const codes = await purchaseCodes(db)
  // With a VAT or GST code a line's amount excludes tax. The tax the supplier charged follows as its own lines.
  const costs = list<Data>(b.lines, 'Bill lines', 100).map((l, i) => {
    const a = accounts.get(text(l.accountId, `Line ${i + 1} account`))
    requireThat(a && a.active && !['receivable', 'payable', 'bank'].includes(a.subtype), `Line ${i + 1}: choose an active expense or asset account`)
    const amount = cents(l.amount, `Line ${i + 1} amount`)
    return { ...dimensionTags({...l,className:l.className??b.className,locationName:l.locationName??b.locationName,projectName:l.projectName??b.projectName}), description: text(l.description, `Line ${i + 1} description`, 500), accountId: a.id as string, amount, ...purchaseTax(codes, l, amount, `Line ${i + 1}`, rounding) }
  })
  const lines = withTaxLines(costs)
  const catalogue=await dimensionsView(db)
  for(const line of lines){const refusal=await dimensionRefusal(db,[line.accountId],line,catalogue);requireThat(!refusal,refusal??'Invalid dimensions',409)}
  return { vendor, billDate, dueDate, lines, total: lines.reduce((s, l) => s + l.amount, 0), reference: text(b.reference, "Vendor's invoice number", 80), memo: optionalText(b.memo, 'Memo', 1000), className: optionalText(b.className, 'Class', 100) }
}

/** Build one bill's complete write batch, also used by the idempotent integration API. */
export async function billStatements(c: Context, b: Data) {
  const { id, statements } = await billWrites(c, b)
  return { id, statements: [authority(c.actor, 'record'), ...statements] }
}

/** The same bill inside a larger batch that already carries its own authority. */
export async function billWrites(c: Context, b: Data, rounding?: number) {
  const p = await parseBill(c.db, b, rounding)
  const id = uid(), post = b.post === true || b.post === 'true'
  // A locked month refuses bills dated in it, drafts included (PAN-13).
  await assertOpen(c.db, p.billDate)
  const payable = post ? await controlAccount(c.db, 'payable') : null
  const journalId = uid(), rules = await billRules(c.db, { total: p.total, vendorId: p.vendor.id, lines: p.lines, className: p.className })
  requireThat(!post || !rules.ownerRequired, 'Save this bill as a draft for owner approval before posting', 409)
  const statements: Sql[] = [periodOpen(p.billDate), ...(post ? rules.guards : []),
    q("INSERT INTO pt_bills (id, vendor_id, reference, bill_date, due_date, status, memo, total_cents, opening, prepared_by, revision, created_at, class_name, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, 0, ?, ?, ?, ?, ?)",
      id, p.vendor.id, p.reference, p.billDate, p.dueDate, p.memo, p.total, c.actor.email, uid(), now(), p.className, now()),
    ...billLineStatements(id, p.lines)]
  if (payable) statements.push(...postBill(c.actor, { id, journalId, payable: payable.id, vendor: p.vendor, reference: p.reference, date: p.billDate, lines: p.lines.map(l => ({ account_id: l.accountId, amount_cents: l.amount, description: l.description, tax_role: l.taxRole, tax_cents: l.tax, tax_account_id: l.taxAccountId, ...dimensionTags(l) })), total: p.total }))
  statements.push(audit(who(c.actor), post ? 'bill.record' : 'bill.draft', 'bill', id, { vendor: p.vendor.name, reference: p.reference, total: p.total }))
  return { id, statements }
}

const saveBill: Command = { need: 'record', async run(c, b) {
  const prepared = await billStatements(c, b)
  await run(c.db, prepared.statements)
  return bill(c.db, prepared.id)
} }

export function postBill(actor: Actor, b: { id: string; journalId: string; payable: string; vendor: Data; reference: string; date: string; lines: Data[]; total: number }): Sql[] {
  const controls = dimensionAmounts(b.lines.map(l => ({ source:l, amount:l.amount_cents })))
    .map(({ amount,...tags }) => ({ ...tags, accountId:b.payable, debit:0, credit:amount, memo:`${b.vendor.name} ${b.reference}`, contactId:b.vendor.id }))
  const lines: Line[] = [...b.lines.map(l => ({ ...dimensionTags(l), accountId: l.account_id, debit: l.amount_cents, credit: 0, memo: l.description })), ...controls, ...reverseChargePostings(b.lines)]
  return [...nativeApprovalAuthority(actor, 'bill', b.total), ...entryStatements({ id: b.journalId, date: b.date, memo: `Bill ${b.reference} — ${b.vendor.name}`, sourceKind: 'bill', sourceId: b.id, preparedBy: actor.email, preparedKind: actor.kind === 'agent' ? 'agent' : 'person', lines }, actor.email),
    q(`UPDATE pt_bills SET status = 'posted', journal_id = ?, revision = ?,
      submitted_revision = CASE WHEN submitted_revision = revision THEN submitted_revision END
      WHERE id = ? AND status = 'draft'`, b.journalId, uid(), b.id), changed()]
}

export async function billPostingPlan(c: Pick<Context, 'db' | 'actor'>, b: Data) {
  const current = await bill(c.db, text(b.id, 'Bill'))
  requireThat(current.status === 'draft' && current.revision === b.revision, 'Bill changed or is already recorded; reload', 409)
  requireThat(!await one(c.db, 'SELECT 1 FROM pt_capture_drafts WHERE bill_id = ?', current.id), 'Review and approve this captured draft in Receipts before posting it', 409)
  await assertOpen(c.db, current.bill_date)
  const payable = await controlAccount(c.db, 'payable'), vendor = await contact(c.db, current.vendor_id)
  return { id: current.id, day: current.bill_date, dates: [current.bill_date], statements: [authority(c.actor, 'record'), ...await manualBillPostingApproval(c.db, current), ...postBill(c.actor, { id: current.id, journalId: uid(), payable: payable.id, vendor, reference: current.reference, date: current.bill_date, lines: current.lines, total: current.total_cents }), audit(who(c.actor), 'bill.record', 'bill', current.id)] }
}
const recordBill: Command = { need: 'record', async run(c, b) {
  const plan = await billPostingPlan(c, b)
  await run(c.db, plan.statements)
  return bill(c.db, plan.id)
} }

/** A missing source document stays a close exception unless someone who can post records why. */
const waiveEvidence: Command = { need: 'post', async run(c, b) {
  const current = await bill(c.db, text(b.id, 'Bill'))
  const reason = text(b.reason, 'Reason the source document is unavailable', 500)
  await run(c.db, [authority(c.actor, 'post'), q('UPDATE pt_bills SET evidence_waived = ?, revision = ? WHERE id = ? AND revision = ?', `${reason} — ${c.actor.email}`, uid(), current.id, b.revision), changed(), audit(who(c.actor), 'bill.evidence-waived', 'bill', current.id, { reason })])
  return bill(c.db, current.id)
} }

type Allocation = { targetId: string; amount: number }

/** Validate each target across the full application period and repeat the check in the write batch. */
export async function allocations(db: D1Database, direction: 'received' | 'paid', contactId: string, raw: unknown, available: number, day: string): Promise<{ list: Allocation[]; guards: Sql[] }> {
  const items = (Array.isArray(raw) ? raw : []).filter((a: Data) => a && (a.amount ?? '') !== '').map((a: Data, i: number) => ({ targetId: text(a.targetId, `Allocation ${i + 1} item`), amount: cents(a.amount, `Allocation ${i + 1} amount`) }))
  requireThat(items.reduce((s, a) => s + a.amount, 0) <= available, 'Allocations exceed the amount available')
  const kind = direction === 'received' ? 'invoice' : 'bill', guards: Sql[] = []
  const requested = new Map<string, number>()
  for (const a of items) requested.set(a.targetId, (requested.get(a.targetId) ?? 0) + a.amount)
  for (const [targetId, amount] of requested) {
    const item = kind === 'invoice' ? await invoice(db, targetId) : await bill(db, targetId)
    requireThat(kind === 'bill' || item.kind === 'invoice', 'Allocate receipts to invoices')
    requireThat((kind === 'invoice' ? item.customer_id : item.vendor_id) === contactId, 'Allocate only to the same customer or vendor')
    requireThat(kind === 'invoice' ? item.status === 'issued' : item.status === 'posted' || item.opening, 'Only issued invoices and recorded bills take payments')
    requireThat(amount <= item.open_cents, `${item.number ?? item.reference} has ${(item.open_cents / 100).toFixed(2)} open`)
    const room = await allocationRoom(db, kind, item, day)
    requireRoom(room.available, amount)
    guards.push(...room.guards)
  }
  return { list: items, guards }
}

export const allocationInsert = (actor: AuditActor, paymentId: string, kind: string, a: Allocation & { counted?: boolean }, day: string) =>
  q("INSERT INTO pt_allocations (id, source_kind, source_id, target_kind, target_id, amount_cents, allocation_date, created_by, created_at, early_counted) VALUES (?, 'payment', ?, ?, ?, ?, ?, ?, ?, ?)", uid(), paymentId, kind, a.targetId, a.amount, day, actor.email, now(), a.counted ? 1 : 0)

/** Statements recording one external payment and its allocations; used directly, from bank matching and by Pantry itself (Stripe, automatic matches).
 *  `sessionCounts` is Pantry's own word (never a client's) that a Stripe Checkout session qualified for an early-payment offer. */
export async function paymentStatements(db: D1Database, actor: AuditActor, b: Data, opts: { sessionCounts?: boolean; bankCoding?: Data; controlCoding?: Data; bankLines?: Line[]; exchange?: { bank: number; lines: Line[] }
  /** The account, when the same batch opens it. */
  account?: { id: string; account_id: string }
  /** Payments written earlier in the same batch. */
  beside?: string[]
  form?: FormRecord } = {}) {
  const direction = text(b.direction, 'Direction')
  requireThat(direction === 'received' || direction === 'paid', 'A payment is received or paid')
  const who_ = await contact(db, text(b.contactId, direction === 'received' ? 'Customer' : 'Vendor'), direction === 'received' ? 'customer' : 'vendor')
  const day = date(b.date, 'Payment date'), amount = cents(b.amount, 'Amount')
  let method = optionalText(b.method, 'Payment method') || 'unrecorded'
  requireThat((['unrecorded', ...METHODS] as string[]).includes(method), 'Payment method is check, ACH, wire, cash, card or a payment network')
  await assertOpen(db, day)
  const bank: Data | null = opts.account ? { ...opts.account, ledger_type: 'asset', ledger_active: 1 } : await one(db, 'SELECT b.*, a.type AS ledger_type, a.active AS ledger_active FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id WHERE b.id = ?', text(b.bankAccountId, 'Bank account'))
  requireThat(bank, 'Bank account not found', 404)
  requireThat(bank.ledger_active, 'The paying account is inactive')
  const cardLast4 = direction === 'paid' && bank.ledger_type === 'liability' ? bank.number_last4 : null
  if (cardLast4) method = 'card'
  const control = await controlAccount(db, direction === 'received' ? 'receivable' : 'payable')
  const allocated = await allocations(db, direction, who_.id, b.allocations, amount, day)
  const id = opts.form?.id ?? uid(), journalId = uid(), received = direction === 'received'
  // An allocation that first meets an invoice's early-payment offer posts its discount first and is capped (INVOICE-013).
  const early = received ? await takeEarlyDiscounts(db, actor, allocated.list, day, { sessionCounts: opts.sessionCounts, payments: id, beside: opts.beside }) : { allocations: allocated.list.map(a => ({ ...a, counted: false })), before: [], after: [] }
  // An item in another currency is settled at its own book amount. The bank moves its real one, and `exchange.lines` hold the rest.
  const moved = opts.exchange?.bank ?? amount
  const bankLines: Line[] = opts.bankLines ?? [{ ...(opts.bankCoding??dimensionTags(b)), accountId:bank.account_id, debit:received?moved:0, credit:received?0:moved, memo:`${received?'Received from':'Paid to'} ${who_.name}` }]
  requireThat(bankLines.length>0&&bankLines.every(l=>l.accountId===bank.account_id&&Number.isSafeInteger(l.debit)&&Number.isSafeInteger(l.credit)&&l.debit>=0&&l.credit>=0&&((l.debit>0)!==(l.credit>0)))&&bankLines.reduce((sum,l)=>sum+l.debit-l.credit,0)===(received?moved:-moved),'Payment bank contributions do not equal its amount')
  const controlLine: Line = { ...(opts.controlCoding??dimensionTags(b)), accountId:control.id, debit:received?0:amount, credit:received?amount:0, memo:`Payment ${optionalText(b.reference,'Reference',80)}`, contactId:who_.id }
  const lines: Line[] = [...(received ? [bankLines[0],controlLine,...bankLines.slice(1)] : [controlLine,...bankLines]), ...(opts.exchange?.lines ?? [])]
  const statements: Sql[] = [
    ...nativeApprovalAuthority(actor, 'payment', Math.max(amount, moved)), ...bankAuthority(actor, [bank.id]),
    ...entryStatements({ id: journalId, date: day, memo: `${received ? 'Payment from' : 'Payment to'} ${who_.name}`, sourceKind: 'payment', sourceId: id, preparedBy: actor.email, preparedKind: actor.business ? 'agent' : actor.kind === 'system' ? 'import' : 'person', lines }, actor.email),
    q('INSERT INTO pt_payments (id, direction, contact_id, payment_date, amount_cents, bank_account_id, reference, memo, method, card_last4, journal_id, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, direction, who_.id, day, amount, bank.id, optionalText(b.reference, 'Reference', 80), optionalText(b.memo, 'Memo', 500), method, cardLast4, journalId, actor.email, now()),
    ...early.before, ...early.allocations.map(a => allocationInsert(actor, id, received ? 'invoice' : 'bill', a, day)), ...allocated.guards, ...early.after,
    ...(received && !actor.business ? [paymentReceivedAlert(id)] : []),
    audit(who(actor), 'payment.record', 'payment', id, { ...dimensionTags(b), direction, amount, method, cardLast4, allocations: early.allocations, ...(opts.form?.request ? { request: opts.form.request } : {}) }),
  ]
  return { id, journalId, bankLedgerAccount: bank.account_id, statements, signed: received ? moved : -moved }
}

const recordPayment: Command = { need: 'record', async run(c, b) {
  const id = await onceByForm(c.db, c.actor.email, 'payment.record', 'payment', b, async form => {
    const p = await paymentStatements(c.db, c.actor, b, { form })
    await run(c.db, [authority(c.actor, 'record'), ...p.statements])
    return p.id
  })
  return (await one(c.db, 'SELECT * FROM pt_payments WHERE id = ?', id))!
} }

/** Apply an unallocated part of an earlier payment. */
export async function paymentAllocationPlan(c: Pick<Context, 'db' | 'actor'>, b: Data) {
  const payment = await one(c.db, 'SELECT * FROM pt_payments WHERE id = ? AND reversal_id IS NULL', text(b.paymentId, 'Payment'))
  requireThat(payment, 'Payment not found or reversed', 404)
  const used = Number((await one(c.db, "SELECT COALESCE(SUM(amount_cents), 0) AS n FROM pt_allocations WHERE source_kind = 'payment' AND source_id = ? AND voided_by IS NULL", payment.id))?.n ?? 0)
  const day = date(b.date ?? payment.payment_date, 'Allocation date')
  requireThat(day >= payment.payment_date, 'Allocate on or after the payment date')
  await assertOpen(c.db, day)
  const allocated = await allocations(c.db, payment.direction, payment.contact_id, b.allocations, payment.amount_cents - used - await refunded(c.db, 'payment', payment.id), day)
  requireThat(allocated.list.length, 'Choose what to allocate')
  const early = payment.direction === 'received' ? await takeEarlyDiscounts(c.db, who(c.actor), allocated.list, day, { payments: payment.id }) : { allocations: allocated.list.map(a => ({ ...a, counted: false })), before: [], after: [] }
  const statements = [authority(c.actor, 'record'), ...nativeApprovalAuthority(c.actor, 'payment', payment.amount_cents), ...bankAuthority(c.actor, [payment.bank_account_id]),
    periodOpen(day), guard('EXISTS (SELECT 1 FROM pt_payments WHERE id=? AND reversal_id IS NULL)', payment.id),
    ...early.before, ...early.allocations.map(a => allocationInsert(c.actor, payment.id, payment.direction === 'received' ? 'invoice' : 'bill', a, day)), ...allocated.guards, ...early.after,
    q(`INSERT INTO pt_guard SELECT CASE WHEN (SELECT COALESCE(SUM(amount_cents), 0) FROM pt_allocations WHERE source_kind = 'payment' AND source_id = ?) <= ? THEN 1 ELSE 0 END`, payment.id, payment.amount_cents),
    audit(who(c.actor), 'payment.allocate', 'payment', payment.id, { allocations: allocated.list })]
  return { id: payment.id, day, dates: [day], statements }
}
const allocate: Command = { need: 'record', async run(c, b) {
  const plan = await paymentAllocationPlan(c, b)
  await run(c.db, plan.statements)
  return (await one(c.db, 'SELECT * FROM pt_payments WHERE id = ?', plan.id))!
} }

export const payableCommands: Record<string, Command> = {
  'bill.save': saveBill,
  'bill.record': recordBill,
  'bill.waive-evidence': waiveEvidence,
  'payment.record': recordPayment,
  'payment.allocate': allocate,
}

export async function billsView(db: D1Database) {
  const rows = await all(db, 'SELECT b.*, c.name AS vendor_name FROM pt_bills b JOIN pt_contacts c ON c.id = b.vendor_id ORDER BY b.bill_date DESC, b.reference, b.id LIMIT 500')
  const lines = await all(db, `${billLineDetails} ORDER BY l.bill_id, l.line_no`)
  const docs = await all(db, "SELECT id, name, linked_id FROM pt_documents WHERE linked_kind = 'bill'")
  const captured = await all(db, 'SELECT * FROM pt_capture_drafts WHERE bill_id IS NOT NULL')
  const approvalRules = await all(db, 'SELECT * FROM pt_capture_approval_rules')
  for (const r of rows) {
    r.lines = lines.filter(l => l.bill_id === r.id)
    r.documents = docs.filter(d => d.linked_id === r.id)
    r.capture_receipt_id = captured.find(d => d.bill_id === r.id)?.receipt_id ?? null
    r.owner_required = await requiresOwner(db, billRulePayload(r), approvalRules)
    r.open_cents = r.status === 'void' ? 0 : await openBalance(db, 'bill', r.id, r.total_cents)
    r.lifecycle = await billLifecycle(db, r, captured.find(d => d.bill_id === r.id))
  }
  return rows
}

export async function paymentsView(db: D1Database, paymentId?: string) {
  const filter = paymentId === undefined ? [] : [paymentId]
  const rows = await all(db, `SELECT p.*, c.name AS contact_name, CASE WHEN p.customer_deposit_id IS NOT NULL THEN 'Customer deposit applied' ELSE b.name END AS bank_name,
    (SELECT e.entry_date FROM pt_journal_entries e WHERE e.id = p.reversal_id) AS reversed_on FROM pt_payments p JOIN pt_contacts c ON c.id = p.contact_id JOIN pt_bank_accounts b ON b.id = p.bank_account_id
    ${filter.length ? 'WHERE p.id = ?' : ''} ORDER BY p.payment_date DESC, p.created_at DESC, p.id LIMIT 500`, ...filter)
  const allocs = await all(db, `SELECT * FROM pt_allocations WHERE source_kind = 'payment' ${filter.length ? 'AND source_id = ?' : ''} ORDER BY created_at, id`, ...filter)
  for (const r of rows) { r.allocations = allocs.filter(a => a.source_id === r.id); r.unallocated_cents = r.amount_cents - r.allocations.filter((a: Data) => !a.voided_by).reduce((s: number, a: Data) => s + a.amount_cents, 0) - await refunded(db, 'payment', r.id) }
  return rows
}
