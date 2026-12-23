import { policyState } from '../autopay/policy'
import type { Context } from '../context'
import { addDays, daysBetween, type Data } from '../core'
import { all } from '../db'
import type { ageingEvidence } from '../reports'

export const href = (type: string, id: string) => '/app/search?' + new URLSearchParams({ type, record: id })

type Receivables = Awaited<ReturnType<typeof ageingEvidence>>

// Use the same live applications as the open balances. An advance starts
// paying down the invoice on its effective date, including accepted cutover.
function paymentHistory({ documents, applied }: Receivables, asOf: string) {
  const receipts = new Map<string, { paid: number; settled: string }>()
  for (const a of applied) {
    if (a.source_kind !== 'payment') continue
    const paid = receipts.get(a.target_id) ?? { paid: 0, settled: a.starts }
    paid.paid += a.amount_cents
    if (a.starts > paid.settled) paid.settled = a.starts
    receipts.set(a.target_id, paid)
  }
  const year = new Date(asOf + 'T12:00:00Z')
  year.setUTCFullYear(year.getUTCFullYear() - 1)
  const from = year.toISOString().slice(0, 10), customers = new Map<string, Data[]>()
  for (const i of documents) {
    const receipt = receipts.get(i.id)
    if (!receipt || receipt.paid !== i.total_cents || receipt.settled < from) continue
    const group = customers.get(i.contact_id) ?? []
    group.push({ id: i.id, issued: i.doc_date, paid: receipt.settled,
      days: daysBetween(i.doc_date, receipt.settled), href: href('invoice', i.id) })
    customers.set(i.contact_id, group)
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

export async function expectations({ db, env }: Pick<Context, 'db' | 'env'>, asOf: string, invoices: Receivables) {
  const history = paymentHistory(invoices, asOf)
  const used = new Map<string, Data[]>()
  const autopay = new Map<string, { recurring: string; from: string }>()
  // Check saved consent and current local policy only. Never contact a payment provider.
  for (const row of await all(db, 'SELECT customer_id,recurring_id FROM pt_autopay_policies WHERE enabled=1')) {
    const state = await policyState(env, db, row.customer_id)
    if (state.chargesFrom) autopay.set(row.customer_id, { recurring: row.recurring_id, from: state.chargesFrom })
  }
  function expected(customer: string, recurring: string | undefined, issue: string, due: string) {
    const charged = autopay.get(customer)
    if (charged && charged.recurring === recurring && due >= charged.from)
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
