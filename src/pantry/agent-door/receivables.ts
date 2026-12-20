import { requireThat, type Data } from '../core'
import { all, one } from '../db'
import { ageingEvidence } from '../reports'
import { requireEntity } from '../settings'

// Issued opening items exist before sign-off. Only an accepted, posted opening
// supports them, and only from its book date. Regular invoices post individually.
async function postedInvoices(db: D1Database, asOf: string) {
  const rows = await all<{ id: string; opening: number }>(db, `
    SELECT i.id, i.opening FROM pt_invoices i
    WHERE i.kind='invoice' AND i.status='issued' AND i.issue_date<=?1
      AND (i.void_date IS NULL OR i.void_date>?1) AND (
        (i.opening=0 AND EXISTS (
          SELECT 1 FROM pt_journal_entries j WHERE j.id=i.journal_id AND j.status='posted'
            AND j.source_kind='invoice' AND j.source_id=i.id AND j.entry_date=i.issue_date))
        OR (i.opening=1 AND EXISTS (
          SELECT 1 FROM pt_cutovers c JOIN pt_journal_entries j ON j.id=c.opening_entry_id
          WHERE c.status='accepted' AND j.status='posted' AND j.entry_date<=?1
            AND j.source_kind='opening' AND j.source_id=c.id)))`, asOf)
  return new Map(rows.map(row => [row.id, row]))
}

function bookDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

// Native adjustment rows are signed. Applications and successful refunds
// reduce the remainder of their own source, never another invoice's balance.
function splitAdjustments(rows: Data[]) {
  let unappliedPayments = 0, unappliedCredits = 0
  const payments = new Map<string, number>(), credits = new Map<string, number>()
  for (const row of rows) {
    const credit = row.part === 'credit' || row.part === 'credit-applied' || row.sourceKind === 'credit'
    if (credit) unappliedCredits += row.amount
    else unappliedPayments += row.amount
    if (row.part === 'credit-applied' || row.part === 'payment-applied') {
      const applied = credit ? credits : payments
      applied.set(row.target, (applied.get(row.target) ?? 0) - row.amount)
    }
  }
  return { payments, credits, unappliedPayments, unappliedCredits }
}

const revision = async (db: D1Database) => (await one(db, 'SELECT coalesce(max(rowid),0) AS n FROM pt_audit'))!.n

export async function receivables(db: D1Database, asOf: string) {
  const before = await revision(db)
  const entity = await requireEntity(db)
  const { report, adjustments } = await ageingEvidence(db, 'receivable', asOf)
  const posted = await postedInvoices(db, asOf)
  requireThat(before === await revision(db), 'Books changed during aging', 409)

  const { payments, credits, unappliedPayments, unappliedCredits } = splitAdjustments(adjustments)
  const missingEvidence = { control: !report.control, postingCount: 0, dueDateCount: 0 }
  const buckets = report.buckets.map(bucket => ({ bucket, count: 0, open: 0 }))
  let unaged = 0
  const invoices = (report.items as Data[]).flatMap(item => {
    const source = posted.get(item.id)
    if (!source) {
      missingEvidence.postingCount++
      return []
    }
    const issueDate = bookDay(item.doc_date) ? item.doc_date : null
    // Older opening rows can store the issue date for an omitted due date.
    // A native due-on-receipt invoice has its own explicit terms.
    const dueDate = issueDate && bookDay(item.due_date) && item.due_date >= issueDate
      && !(source.opening && item.due_date === issueDate) ? item.due_date : null
    if (!dueDate) missingEvidence.dueDateCount++
    const group = dueDate && item.open > 0 ? buckets.find(b => b.bucket === item.bucket) : null
    if (group) {
      group.count++
      group.open += item.open
    } else unaged += item.open
    const appliedPayments = payments.get(item.id) ?? 0, appliedCredits = credits.get(item.id) ?? 0
    requireThat(item.total_cents - appliedPayments - appliedCredits === item.open, 'Allocation evidence changed', 409)
    return [{
      invoiceId: source.id, issueDate, dueDate, daysOverdue: group ? Math.max(0, item.overdue) : null,
      bucket: group?.bucket ?? null, total: item.total_cents, appliedPayments, appliedCredits, open: item.open,
    }]
  })
  const current = buckets[0].open
  const overdue = buckets.slice(1).reduce((n, b) => n + b.open, 0)
  const openTotal = current + overdue + unaged
  const subledger = openTotal - report.unapplied
  const controlBalance = report.control?.balance ?? null
  const unexplained = controlBalance === null ? null : controlBalance - subledger
  requireThat(unappliedPayments + unappliedCredits === report.unapplied, 'Unapplied evidence changed', 409)
  return {
    asOf, basis: report.basis, currency: entity.book_currency, unit: 'minor',
    booksStart: entity.books_start, predatesBooks: asOf < entity.books_start,
    invoices, buckets, current, overdue, unaged, openTotal, unappliedPayments, unappliedCredits,
    subledger, controlBalance, unexplained, agrees: unexplained === 0, missingEvidence,
  }
}
