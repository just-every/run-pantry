import { who } from '../access'
import { approvalAuthority } from '../access-policy/approvals'
import { bankAuthority } from '../access-policy/banks'
import type { Command, Context } from '../context'
import { date, Fault, list, now, quantity, requireThat, scale, text, uid, type Data } from '../core'
import { all, approval, assertOpen, audit, changed, guard, one, periodOpen, q, run } from '../db'
import { afterTaxShares } from '../discounts'
import { dimensionTags } from '../dimensions'
import { invoice } from '../invoices'
import { withinLimit } from '../issuing-limits'
import { entryStatements, type Line } from '../journal'

type Selection = { lineId: string; quantityMilli: number }
type RefundLine = Selection & {
  description: string; netCents: number; taxCents: number; taxableCents?: number; incomeAccountId: string; taxAccountId: string | null;
  className: string; locationName: string; projectName: string
}

// Use current settlements for the requested date. A settled early-payment
// discount is the only non-payment allocation included in this cash workflow.
const paidInvoice = `SELECT i.id, c.id AS discount_id, c.early_detail AS discount_detail
  FROM pt_invoices i
  LEFT JOIN pt_invoices c ON c.credit_for = i.id AND c.kind = 'credit'
    AND c.early_discount = 1 AND c.early_reversal_id IS NULL AND c.void_date IS NULL AND c.status = 'issued'
  WHERE i.id = ?1 AND i.issue_date <= ?2 AND i.kind = 'invoice' AND i.status = 'issued'
    AND i.opening = 0 AND i.void_date IS NULL AND i.journal_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM pt_contacts customer WHERE customer.id = i.customer_id AND customer.erased_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM pt_stripe_payments p WHERE p.invoice_id = i.id AND (p.disputed_cents > 0 OR p.refunded_cents > 0))
    AND NOT EXISTS (SELECT 1 FROM pt_customer_refunds r WHERE r.invoice_id = i.id AND r.status IN ('approved', 'pending', 'succeeded'))
    AND NOT EXISTS (SELECT 1 FROM pt_invoices other WHERE other.credit_for = i.id
      AND other.kind = 'credit' AND other.status = 'issued' AND other.void_date IS NULL AND other.early_discount = 0)
    AND i.total_cents > COALESCE(c.total_cents, 0)
    AND i.total_cents - COALESCE(c.total_cents, 0) = (
      SELECT COALESCE(SUM(a.amount_cents), 0) FROM pt_allocations a JOIN pt_payments p ON p.id = a.source_id
      WHERE a.target_kind = 'invoice' AND a.target_id = i.id AND a.source_kind = 'payment'
        AND a.allocation_date <= ?2 AND a.voided_by IS NULL
        AND p.direction = 'received' AND p.payment_date <= ?2 AND p.reversal_id IS NULL)
    AND (c.id IS NULL OR EXISTS (SELECT 1 FROM pt_allocations a WHERE a.target_kind = 'invoice' AND a.target_id = i.id
      AND a.source_kind = 'credit' AND a.source_id = c.id AND a.allocation_date <= ?2
      AND a.voided_by IS NULL AND a.amount_cents = c.total_cents))`

async function paidSource(db: D1Database, invoiceId: string, day: string) {
  const source = await one<{ discount_id: string | null; discount_detail: string | null }>(db, paidInvoice, invoiceId, day)
  requireThat(source, 'Choose an invoice paid by the refund date with no separate sales credits, disputes or other refunds', 409)
  return source
}

const paidFence = (id: string, day: string, discountId: string | null) =>
  guard(`EXISTS (SELECT 1 FROM (${paidInvoice}) WHERE discount_id IS ?3)`, id, day, discountId)

const cashAccounts = "SELECT id FROM pt_accounts WHERE id = ? AND active = 1 AND type = 'asset' AND subtype = 'other'"
const receiptRows = `SELECT r.*, CASE WHEN r.sequence IS NOT NULL THEN printf('RR-%04d', r.sequence) END AS number,
    i.number AS invoice_number, c.name AS customer_name, a.name AS cash_account_name
  FROM pt_invoice_refunds r JOIN pt_invoices i ON i.id = r.invoice_id
    JOIN pt_contacts c ON c.id = i.customer_id JOIN pt_accounts a ON a.id = r.cash_account_id`
const readLines = (row: Data): RefundLine[] => JSON.parse(row.lines)
const receiptView = (row: Data) => ({ ...row, method: 'cash', lines: readLines(row) })

async function receipt(db: D1Database, id: string) {
  const row = await one(db, `${receiptRows} WHERE r.id = ?`, id)
  requireThat(row, 'Invoice refund receipt not found', 404)
  return row
}

export async function invoiceRefundsView(db: D1Database) {
  return (await all(db, `${receiptRows} ORDER BY r.created_at DESC, r.id`)).map(receiptView)
}

const reservations = "SELECT id, lines FROM pt_invoice_refunds WHERE invoice_id = ? AND status IN ('approved', 'recorded') ORDER BY id"
const reservationFence = (invoiceId: string, reserved: Data[]) =>
  guard(`(SELECT json_group_array(id) FROM (${reservations})) = ?`, invoiceId, JSON.stringify(reserved.map(r => r.id)))

async function quote(db: D1Database, invoiceId: string, day: string, selections: Selection[]) {
  const source = await paidSource(db, invoiceId, day)
  const original = await invoice(db, invoiceId)
  const afterTax = afterTaxShares(original.lines, original.discounts, original.after_tax_discount_cents)
  const early = source.discount_detail ? JSON.parse(source.discount_detail).lines as Data[] : []
  const taxAccounts = new Map((await all(db, 'SELECT id, account_id FROM pt_tax_codes')).map(t => [t.id, t.account_id as string]))
  const reserved = await all(db, reservations, invoiceId)
  const taken = new Map<string, { quantityMilli: number; netCents: number; taxCents: number; taxableCents: number; oldQuantityMilli: number }>()
  for (const r of reserved) {
    for (const line of readLines(r)) {
      const total = taken.get(line.lineId) ?? { quantityMilli: 0, netCents: 0, taxCents: 0, taxableCents: 0, oldQuantityMilli: 0 }
      total.quantityMilli += line.quantityMilli
      total.netCents += line.netCents
      total.taxCents += line.taxCents
      total.taxableCents += line.taxableCents ?? 0
      if (line.taxableCents === undefined) total.oldQuantityMilli += line.quantityMilli
      taken.set(line.lineId, total)
    }
  }
  const lines: RefundLine[] = selections.map(selection => {
    const index = original.lines.findIndex((l: Data) => l.id === selection.lineId && l.line_kind === 'item')
    requireThat(index >= 0, 'Choose item lines from this invoice')
    const line = original.lines[index], returned = taken.get(line.id)
    const remaining = line.quantity_milli - (returned?.quantityMilli ?? 0)
    requireThat(selection.quantityMilli <= remaining, `Refund quantity exceeds the remaining quantity for ${line.description}`, 409)
    const discount = early.find(l => l.line === line.line_no)
    const net = line.amount_cents - line.discount_cents - afterTax[index] - (discount?.discount ?? 0) - (returned?.netCents ?? 0)
    const tax = line.tax_cents - (discount?.reduction ?? 0) - (returned?.taxCents ?? 0)
    const taxable = line.amount_cents - line.discount_cents - (discount?.treatment === 'reduce' ? discount.discount : 0)
    const remainingTaxable = taxable - (returned?.taxableCents ?? 0) - scale(taxable, returned?.oldQuantityMilli ?? 0, line.quantity_milli)
    const taxAccountId = taxAccounts.get(line.tax_code) ?? null
    requireThat(net >= 0 && tax >= 0 && (!tax || taxAccountId), `Review the original discounts and tax for ${line.description}`, 409)
    // Prorate the remaining cents so returning the final quantity uses up any rounding remainder.
    return {
      lineId: selection.lineId, quantityMilli: selection.quantityMilli, description: line.description,
      netCents: scale(net, selection.quantityMilli, remaining), taxCents: scale(tax, selection.quantityMilli, remaining),
      incomeAccountId: line.account_id, taxAccountId, ...dimensionTags(line),
      taxableCents: scale(Math.max(0, remainingTaxable), selection.quantityMilli, remaining),
    }
  })
  const amount = lines.reduce((sum, line) => sum + line.netCents + line.taxCents, 0)
  requireThat(amount > 0, 'Choose items with a positive refund amount')
  return { source, original, lines, amount, reserved }
}

function access(c: Context, need: 'record' | 'post') {
  requireThat(c.actor.kind === 'person', 'A person records invoice refunds', 403)
  requireThat(c.actor.role === 'owner' || c.actor.policy?.bankAccounts === null, 'Invoice refunds require access to all bank accounts', 403)
  return bankAuthority(c.actor, [], need)
}

async function reviewedQuote(db: D1Database, row: Data) {
  const saved = readLines(row)
  const result = await quote(db, row.invoice_id, row.refund_date, saved)
  const reviewed = result.lines.map(({ taxableCents, ...line }, index) =>
    saved[index].taxableCents === undefined ? line : { ...line, taxableCents })
  requireThat(result.source.discount_id === row.discount_credit_id && JSON.stringify(reviewed) === row.lines,
    'Refund amounts changed; prepare the refund again', 409)
  return result
}

const prepare: Command = { need: 'record', async run(c, b) {
  const accessFences = access(c, 'record')
  const selections = list<Data>(b.lines, 'Refund items', 100).map(line => ({
    lineId: text(line?.lineId, 'Invoice line'), quantityMilli: quantity(line.quantity, 'Refund quantity'),
  }))
  requireThat(new Set(selections.map(line => line.lineId)).size === selections.length, 'Choose each invoice line only once')
  const invoiceId = text(b.invoiceId, 'Invoice'), day = date(b.date, 'Refund date')
  const cashId = text(b.cashAccountId, 'Cash account'), id = uid()
  requireThat(await one(c.db, cashAccounts, cashId), 'Choose an active cash asset account')
  await assertOpen(c.db, day)
  const { source, lines, amount } = await quote(c.db, invoiceId, day, selections)
  await run(c.db, [...accessFences, periodOpen(day), guard(`EXISTS (${cashAccounts})`, cashId), paidFence(invoiceId, day, source.discount_id),
    q(`INSERT INTO pt_invoice_refunds (id, invoice_id, discount_credit_id, refund_date, cash_account_id, lines, amount_cents, status, prepared_by, revision, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`, id, invoiceId, source.discount_id, day, cashId, JSON.stringify(lines), amount, c.actor.email, uid(), now()),
    audit(who(c.actor), 'invoice-refund.prepare', 'invoice-refund', id, { invoiceId, amount }),
  ])
  return receiptView(await receipt(c.db, id))
} }

const approve: Command = { need: 'post', async run(c, b) {
  const accessFences = access(c, 'post')
  const row = await receipt(c.db, text(b.id, 'Refund receipt'))
  requireThat(row.status === 'draft' && row.revision === b.revision, 'Refund changed; reload before approving', 409)
  await assertOpen(c.db, row.refund_date)
  const paymentFences = approvalAuthority(c.actor, 'payment', row.amount_cents, 'post')
  const owner = c.actor.kind === 'person' && c.actor.role === 'owner'
  requireThat(owner || row.prepared_by !== c.actor.email, 'A second person must approve, or use your credit limit to approve and record together', 403)
  const { original, reserved } = await reviewedQuote(c.db, row)
  const correction = JSON.parse(original.self_approval ?? 'null')
  requireThat(owner || correction?.person !== c.actor.email, 'A second person must approve a correction of your self-approved invoice', 403)
  await run(c.db, [...accessFences, ...paymentFences, periodOpen(row.refund_date), guard(`EXISTS (${cashAccounts})`, row.cash_account_id),
    paidFence(row.invoice_id, row.refund_date, row.discount_credit_id),
    reservationFence(row.invoice_id, reserved),
    q("UPDATE pt_invoice_refunds SET status = 'approved', approved_by = ?, revision = ? WHERE id = ? AND revision = ? AND status = 'draft'",
      c.actor.email, uid(), row.id, row.revision), changed(),
    approval(who(c.actor), 'invoice-refund', row.id, row.revision, 'approve', 'approved', owner ? 'Owner approval' : 'Second-person approval'),
    audit(who(c.actor), 'invoice-refund.approve', 'invoice-refund', row.id, { amount: row.amount_cents }),
  ])
  return receiptView(await receipt(c.db, row.id))
} }

const post: Command = { need: 'post', async run(c, b) {
  const accessFences = access(c, 'post')
  const row = await receipt(c.db, text(b.id, 'Refund receipt'))
  if (row.status === 'recorded') return receiptView(row)
  const selfApprove = row.status === 'draft' && b.limitRevision != null
  requireThat((row.status === 'approved' || selfApprove) && row.revision === b.revision, 'Approve this version of the refund before recording', 409)
  await assertOpen(c.db, row.refund_date)
  const paymentFences = approvalAuthority(c.actor, 'payment', row.amount_cents, 'post')
  const self = selfApprove
    ? await withinLimit(c.db, c.actor, { ...row, kind: 'credit', total_cents: row.amount_cents, credit_for: row.invoice_id }, b.limitRevision)
    : null
  const quoteFences = self ? [reservationFence(row.invoice_id, (await reviewedQuote(c.db, row)).reserved)] : []
  const source = await paidSource(c.db, row.invoice_id, row.refund_date)
  requireThat(source.discount_id === row.discount_credit_id, 'The original settlement changed; prepare the refund again', 409)
  const original = await invoice(c.db, row.invoice_id)
  const journalId = uid(), memo = `Cash refund for ${row.invoice_number} — ${row.customer_name}`
  const lines: Line[] = []
  for (const line of readLines(row)) {
    const coding = { ...dimensionTags(line), contactId: original.customer_id }
    if (line.netCents) lines.push({ ...coding, accountId: line.incomeAccountId, debit: line.netCents, credit: 0, memo: line.description })
    if (line.taxCents) lines.push({ ...coding, accountId: line.taxAccountId!, debit: line.taxCents, credit: 0, memo: `Sales tax · ${line.description}` })
  }
  lines.push({ accountId: row.cash_account_id, debit: 0, credit: row.amount_cents, memo })
  try {
    await run(c.db, [...accessFences, ...paymentFences, ...(self?.fences ?? []), ...quoteFences,
      periodOpen(row.refund_date), guard(`EXISTS (${cashAccounts})`, row.cash_account_id),
      paidFence(row.invoice_id, row.refund_date, row.discount_credit_id),
      ...(self ? [approval(who(c.actor), 'invoice-refund', row.id, row.revision, 'approve-post', 'approved', self.note)] : []),
      ...entryStatements({ id: journalId, date: row.refund_date, memo, sourceKind: 'bank', sourceId: row.id,
        preparedBy: row.prepared_by, preparedKind: 'person', lines }, c.actor.email),
      q(`UPDATE pt_invoice_refunds SET status = 'recorded', sequence = (SELECT COALESCE(MAX(sequence), 0) + 1 FROM pt_invoice_refunds),
        journal_id = ?, approved_by = COALESCE(approved_by, ?), revision = ? WHERE id = ? AND revision = ? AND status = ?`,
        journalId, c.actor.email, uid(), row.id, row.revision, row.status), changed(),
      audit(who(c.actor), 'invoice-refund.post', 'invoice-refund', row.id, { journalId, amount: row.amount_cents, selfApproval: self?.detail ?? null }),
    ])
  } catch (error) {
    if (!(error instanceof Fault && error.status === 409)) throw error
    const current = await receipt(c.db, row.id)
    if (current.status === 'recorded') return receiptView(current)
    throw error
  }
  return receiptView(await receipt(c.db, row.id))
} }

const cancel: Command = { need: 'post', async run(c, b) {
  const accessFences = access(c, 'post')
  const id = text(b.id, 'Refund receipt')
  await run(c.db, [...accessFences,
    q("UPDATE pt_invoice_refunds SET status = 'canceled', revision = ? WHERE id = ? AND revision = ? AND status IN ('draft', 'approved')", uid(), id, b.revision), changed(),
    audit(who(c.actor), 'invoice-refund.cancel', 'invoice-refund', id),
  ])
  return receiptView(await receipt(c.db, id))
} }

export const invoiceRefundCommands = {
  'invoice-refund.prepare': prepare, 'invoice-refund.approve': approve, 'invoice-refund.post': post, 'invoice-refund.cancel': cancel,
}
