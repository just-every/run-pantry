import { allowed, who } from '../access'
import { approvalAuthority, approvalRoute } from '../access-policy/approvals'
import { controlAccount } from '../accounts'
import type { Command, Context } from '../context'
import { addDays, monthName, requireThat, sha256, text, uid, type Data } from '../core'
import { all, approval, assertOpen, audit, changed, guard, one, q, run } from '../db'
import { dimensionRefusal } from '../dimensions'
import { entryStatements, postStatements, type Line } from '../journal'
import { bill } from '../payables'
import { currencyReader, homeAmount, savedRate } from './worksheets'

export const isClosingRate = (day: string) => day !== '9999-12-31' && addDays(day, 1).endsWith('-01')

const gainLossAccounts = "active = 1 AND type IN ('expense', 'income') AND subtype = 'other' AND suspense = 0"

export const revaluationAccounts = (db: D1Database) =>
  all(db, `SELECT id, code, name FROM pt_accounts WHERE ${gainLossAccounts} ORDER BY code`)

// Check for current allocations and allocations that were still effective on
// the closing date. A later payment reversal can reopen the bill today.
const fullBalance = `NOT EXISTS (
  SELECT 1 FROM pt_allocations a
  LEFT JOIN pt_payments p ON a.source_kind = 'payment' AND p.id = a.source_id
  LEFT JOIN pt_journal_entries r ON r.id = p.reversal_id
  WHERE a.target_kind = 'bill' AND a.target_id = ? AND (
    (a.voided_on IS NULL AND (a.source_kind = 'credit' OR p.reversal_id IS NULL))
    OR (a.allocation_date <= ? AND (a.voided_on IS NULL OR a.voided_on > ?)
      AND (a.source_kind = 'credit' OR p.reversal_id IS NULL OR r.entry_date > ?))
  )
)`

async function review(c: Context, b: Data) {
  const actor = currencyReader(c)
  const document = await one(c.db, "SELECT * FROM pt_currency_documents WHERE id = ? AND kind = 'bill'", text(b.id, 'Foreign bill worksheet'))
  requireThat(document, 'Foreign bill worksheet is missing', 404)
  const rate = await savedRate(c.db, text(b.rateId, 'Month-end rate'))
  const day = rate.rate_date
  requireThat(rate.currency === document.currency && isClosingRate(day), 'Choose a saved rate in the bill currency dated on the last day of a month')
  requireThat(!await one(c.db, 'SELECT 1 FROM pt_currency_bill_revaluations WHERE document_id = ? AND as_of = ?', document.id, day), 'This bill already has a posted revaluation for this month', 409)
  const native = await bill(c.db, document.target_id)
  requireThat(native.status === 'posted' && native.journal_id && native.revision === document.native_revision && native.total_cents === document.home_cents,
    'Review a recorded bill that still matches its confirmed foreign amount', 409)
  requireThat(day >= native.bill_date, 'The closing rate date precedes the bill')
  requireThat(native.open_cents === native.total_cents && await one(c.db, `SELECT 1 WHERE ${fullBalance}`, native.id, day, day, day),
    'The bill must be fully open now and at month end. A settled bill or partial foreign balance cannot be revalued here', 409)

  const account = await one(c.db, `SELECT id, code, name, revision FROM pt_accounts WHERE id = ? AND ${gainLossAccounts}`, text(b.accountId, 'Unrealized exchange gain or loss account'))
  requireThat(account, 'Choose an active income or expense account for the unrealized exchange gain or loss')
  const payable = await controlAccount(c.db, 'payable')
  const revaluedCents = homeAmount(document.foreign_cents, rate.usd_per_unit)
  const difference = revaluedCents - document.home_cents
  const loss = Math.max(0, difference), gain = Math.max(0, -difference)
  const lines: Line[] = [
    { accountId: payable.id, debit: gain, credit: loss, contactId: document.contact_id },
    { accountId: account.id, debit: loss, credit: gain },
  ]
  const reversalLines = lines.map(line => ({ ...line, debit: line.credit, credit: line.debit }))
  const { id, rate_date, usd_per_unit, source, override_reason } = rate
  const preview = {
    documentId: document.id, billId: native.id, billReference: native.reference,
    currency: document.currency, foreignCents: document.foreign_cents, carryingCents: document.home_cents,
    revaluedCents, loss, gain, rate: { id, rate_date, usd_per_unit, source, override_reason }, date: day, reversalDate: addDays(day, 1),
    accounts: [payable, account].map(({ id, code, name }) => ({ id, code, name })),
    lines, reversalLines,
  }
  const revision = await sha256(JSON.stringify([preview, native.revision, payable.revision, account.revision]))
  return { preview, revision, native, account, payable, actor, difference }
}

export const revaluationCommands: Record<string, Command> = {
  'currency.revaluation-review': { need: 'read', async run(c, b) {
    const { preview, revision, actor, difference } = await review(c, b)
    const locked = await all<{ id: string }>(c.db, `SELECT id FROM pt_periods WHERE status = 'locked'
      AND (? BETWEEN start_date AND end_date OR ? BETWEEN start_date AND end_date) ORDER BY id`, preview.date, preview.reversalDate)
    const coding = await dimensionRefusal(c.db, preview.lines.map(line => line.accountId), {})
    const approvalBlock = locked.length ? `Reopen ${locked.map(period => monthName(period.id)).join(' and ')} before posting.`
      : coding ? `${coding}. Select an unrealized exchange account that allows an unassigned posting.`
      : !allowed(actor, 'post') || approvalRoute(actor, 'journal', Math.abs(difference))
        ? 'Approval requires a posting grant and a sufficient journal approval limit.' : null
    return { ...preview, revision, approvalBlock, canApprove: difference !== 0 && approvalBlock === null }
  } },
  'currency.revaluation-approve': { need: 'post', async run(c, b) {
    const { preview, revision, native, account, payable } = await review(c, b)
    requireThat(b.revision === revision, 'The revaluation changed since review; review the entries again', 409)
    const amount = preview.loss + preview.gain
    requireThat(amount > 0, 'The saved rate produces no exchange difference')
    const permission = approvalAuthority(c.actor, 'journal', amount)
    await assertOpen(c.db, preview.date)
    await assertOpen(c.db, preview.reversalDate)
    const id = uid(), journalId = uid(), reversalId = uid(), actor = who(c.actor)
    const prepared = { preparedBy: actor.email, preparedKind: 'person' as const }
    await run(c.db, [
      ...permission,
      guard("EXISTS (SELECT 1 FROM pt_bills WHERE id = ? AND revision = ? AND status = 'posted' AND total_cents = ?) AND " + fullBalance,
        native.id, native.revision, native.total_cents, native.id, preview.date, preview.date, preview.date),
      ...[payable, account].map(a => guard('EXISTS (SELECT 1 FROM pt_accounts WHERE id = ? AND revision = ? AND active = 1)', a.id, a.revision)),
      approval(actor, 'currency-revaluation', id, revision, 'post-pair', 'approved'),
      ...entryStatements({ id: journalId, date: preview.date, memo: `Month-end FX revaluation · Bill ${native.reference}`,
        sourceKind: 'manual', sourceId: id, lines: preview.lines, ...prepared }, actor.email),
      ...entryStatements({ id: reversalId, date: preview.reversalDate, memo: `FX revaluation reversal · Bill ${native.reference}`,
        sourceKind: 'reversal', sourceId: journalId, lines: preview.reversalLines, ...prepared }),
      q('UPDATE pt_journal_entries SET reverses_id = ? WHERE id = ?', journalId, reversalId),
      changed(),
      ...postStatements(reversalId, actor.email),
      q('UPDATE pt_journal_entries SET reversed_by_id = ? WHERE id = ? AND reversed_by_id IS NULL', reversalId, journalId),
      changed(),
      q('INSERT INTO pt_currency_bill_revaluations (id, document_id, rate_id, as_of, revision, journal_id, reversal_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, preview.documentId, preview.rate.id, preview.date, revision, journalId, reversalId),
      audit(actor, 'currency.revaluation.approve', 'currency-revaluation', id, { ...preview, revision, journalId, reversalId }),
    ])
    return { id, journalId, reversalId }
  } },
}
