import { requireThat, type Data } from '../core'
import { one } from '../db'
import { ageingEvidence } from '../reports'
import { requireEntity } from '../settings'

function bookDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

// Native adjustment rows are signed. Applications and successful refunds
// reduce the remainder of their own source, never another item's balance.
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

type Posted = (db: D1Database, asOf: string) => Promise<Map<string, { id: string; opening: number }>>

// Project only supported open items. Keep the native signed adjustments and
// control independent of the evidence available for dating individual items.
export async function agingBalances(db: D1Database, kind: 'receivable' | 'payable', asOf: string, postings: Posted) {
  const before = await revision(db)
  const entity = await requireEntity(db)
  const { report, adjustments } = await ageingEvidence(db, kind, asOf)
  const posted = await postings(db, asOf)
  requireThat(before === await revision(db), 'Books changed during aging', 409)

  const { payments, credits, unappliedPayments, unappliedCredits } = splitAdjustments(adjustments)
  const missingEvidence = { control: !report.control, postingCount: 0, dueDateCount: 0 }
  const buckets = report.buckets.map(bucket => ({ bucket, count: 0, open: 0 }))
  let unaged = 0, withheld = 0
  const items = (report.items as Data[]).flatMap(item => {
    const source = posted.get(item.id)
    if (!source) {
      missingEvidence.postingCount++
      withheld += item.open
      return []
    }
    const docDate = bookDay(item.doc_date) ? item.doc_date : null
    // Imports can substitute the document date for an omitted due date.
    // Same-day terms on a native bill or invoice are unambiguous.
    const dueDate = docDate && bookDay(item.due_date) && item.due_date >= docDate
      && !(source.opening && item.due_date === docDate) ? item.due_date : null
    if (!dueDate) missingEvidence.dueDateCount++
    const group = dueDate && item.open > 0 ? buckets.find(b => b.bucket === item.bucket) : null
    if (group) {
      group.count++
      group.open += item.open
    } else unaged += item.open
    const appliedPayments = payments.get(item.id) ?? 0, appliedCredits = credits.get(item.id) ?? 0
    requireThat(item.total_cents - appliedPayments - appliedCredits === item.open, 'Allocation evidence changed', 409)
    return [{
      id: source.id, docDate, dueDate, daysOverdue: group ? Math.max(0, item.overdue) : null,
      bucket: group?.bucket ?? null, total: item.total_cents, appliedPayments, appliedCredits, open: item.open,
    }]
  })
  const current = buckets[0].open
  const overdue = buckets.slice(1).reduce((n, b) => n + b.open, 0)
  const openTotal = current + overdue + unaged
  requireThat(openTotal + withheld === report.itemsTotal, 'Open item evidence changed', 409)
  // Keep native adjustments, including any closing valuation, in the
  // subledger. Only unsupported open items drop out of the comparison.
  const subledger = report.subledger - withheld
  const controlBalance = report.control?.balance ?? null
  const unexplained = controlBalance === null ? null : controlBalance - subledger
  const predatesBooks = asOf < entity.books_start
  // Withholding an item can cancel a real gap in the visible arithmetic.
  // Require a native tie and complete posting coverage. Due dates only affect aging.
  const agrees = !predatesBooks && missingEvidence.postingCount === 0 && report.agrees
  requireThat(unappliedPayments + unappliedCredits === report.unapplied, 'Unapplied evidence changed', 409)
  return {
    header: { asOf, basis: report.basis, currency: entity.book_currency, unit: 'minor',
      booksStart: entity.books_start, predatesBooks },
    items, valuation: report.valuation ?? 0,
    totals: { buckets, current, overdue, unaged, openTotal, unappliedPayments, unappliedCredits,
      subledger, controlBalance, unexplained, agrees, missingEvidence },
  }
}
