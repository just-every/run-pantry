import { policyState } from '../autopay/policy'
import type { Context } from '../context'
import { addDays, daysBetween, type Data } from '../core'
import { all } from '../db'

export const href = (type: string, id: string) => '/app/search?' + new URLSearchParams({ type, record: id })

/** Fully paid invoices only. Credits, partial payments and reversed cash do not qualify. */
async function paymentHistory(db: D1Database, asOf: string) {
  const rows = await all(db, `SELECT i.id,i.customer_id,i.issue_date,i.total_cents,a.allocation_date,p.payment_date,a.amount_cents
    FROM pt_invoices i JOIN pt_allocations a ON a.target_kind='invoice' AND a.target_id=i.id AND a.source_kind='payment'
    JOIN pt_payments p ON p.id=a.source_id WHERE i.kind='invoice' AND i.status='issued' AND i.issue_date<=?
    AND a.allocation_date<=? AND p.payment_date<=? AND (a.voided_on IS NULL OR a.voided_on>?)
    AND (p.reversal_id IS NULL OR (SELECT entry_date FROM pt_journal_entries WHERE id=p.reversal_id)>?)
    ORDER BY i.id,max(a.allocation_date,p.payment_date),a.id`, asOf, asOf, asOf, asOf, asOf)
  const invoices = new Map<string, Data>()
  for (const row of rows) {
    const i = invoices.get(row.id) ?? { ...row, paid: 0, settled: null }
    i.paid += row.amount_cents
    if (i.paid >= i.total_cents && !i.settled)
      i.settled = row.allocation_date > row.payment_date ? row.allocation_date : row.payment_date
    invoices.set(row.id, i)
  }
  const year = new Date(asOf + 'T12:00:00Z')
  year.setUTCFullYear(year.getUTCFullYear() - 1)
  const from = year.toISOString().slice(0, 10), customers = new Map<string, Data[]>()
  for (const i of invoices.values()) {
    if (!i.settled || i.settled < from) continue
    const group = customers.get(i.customer_id) ?? []
    group.push({ id: i.id, issued: i.issue_date, paid: i.settled,
      days: Math.max(0, daysBetween(i.issue_date, i.settled)), href: href('invoice', i.id) })
    customers.set(i.customer_id, group)
  }
  const history = new Map<string, { median: number | null; invoices: Data[] }>()
  for (const [customer, group] of customers) {
    const latest = group.sort((a, b) => b.paid.localeCompare(a.paid) || a.id.localeCompare(b.id)).slice(0, 12)
    const days = latest.map(i => i.days).sort((a, b) => a - b), n = days.length
    const median = n < 3 ? null : n % 2 ? days[(n - 1) / 2] : (days[n / 2 - 1] + days[n / 2]) / 2
    history.set(customer, { median, invoices: latest })
  }
  return history
}

export async function expectations({ db, env }: Pick<Context, 'db' | 'env'>, asOf: string) {
  const history = await paymentHistory(db, asOf)
  const used = new Map<string, Data[]>()
  const autopay = new Map<string, string>()
  // Check saved consent and current local policy only. Never contact a payment provider.
  for (const row of await all(db, 'SELECT customer_id,recurring_id FROM pt_autopay_policies WHERE enabled=1')) {
    const state = await policyState(env, db, row.customer_id)
    if (state.consented) autopay.set(row.customer_id, row.recurring_id)
  }
  function expected(customer: string, recurring: string | undefined, issue: string, due: string) {
    if (recurring && autopay.get(customer) === recurring)
      return { date: due, reason: 'Autopay: scheduled on the invoice due date', history: [] }
    const recent = history.get(customer), median = recent?.median
    if (recent) used.set(customer, recent.invoices)
    const invoices = recent?.invoices ?? []
    return {
      date: median == null ? due : addDays(issue, Math.ceil(median)),
      reason: median == null ? 'Due date: fewer than three fully paid invoices in the preceding 12 months'
        : `Issue date + median ${median} days from the latest ${invoices.length} fully paid invoices (half days round later)`,
      history: invoices,
    }
  }
  return { expected, used }
}
