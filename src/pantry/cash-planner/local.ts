import type { Context } from '../context'
import { addDays, type Data } from '../core'
import { all, one } from '../db'
import { notRepeated } from '../bank-lines'
import { ageingEvidence } from '../reports'
import { occurrence, template } from '../recurring'
import { parseInvoice } from '../invoices'
import { linesWithTax } from '../vat'
import { expectations, href } from './expectations'

/** Money out that no invoice, bill or repeating schedule holds. Both readers of the projection say so. */
export const NOT_FORECAST = 'Not in here unless a bill holds it: money the owner takes out, loan and card payments, taxes, transfers between accounts, repeating entries and bank fees.'

type Item = { id: string; date: string; amount: number; label: string; reason: string; href: string | null; kind: string }

async function openingBalances(db: D1Database, asOf: string) {
  const banks = await all(db, `SELECT b.id,b.name,b.account_id,b.opening_date,b.opening_cents,
    COALESCE((SELECT SUM(l.debit_cents-l.credit_cents) FROM pt_journal_lines l JOIN pt_journal_entries e
      ON e.id=l.entry_id WHERE l.account_id=b.account_id AND e.status='posted' AND e.entry_date<=?),0) AS book_balance
    FROM pt_bank_accounts b JOIN pt_accounts a ON a.id=b.account_id
    WHERE a.active=1 AND a.type='asset' AND b.opening_date<=? ORDER BY b.name,b.id`, asOf, asOf)
  // Forward the last dated statement or entered opening using recorded movements.
  const balances = []
  for (const bank of banks) {
    const statement = await one(db, `SELECT id,end_date,closing_cents FROM pt_statements
      WHERE bank_account_id=? AND end_date<=? ORDER BY end_date DESC,id DESC LIMIT 1`, bank.id, asOf)
    const boundary = statement?.end_date ?? bank.opening_date
    const amount = statement?.closing_cents ?? bank.opening_cents
    const movement = (await one(db, `SELECT COALESCE(SUM(amount_cents),0) AS amount FROM pt_bank_lines l
      WHERE bank_account_id=? AND posted_date>? AND posted_date<=? AND removed_at IS NULL AND ${notRepeated('l')}`, bank.id, boundary, asOf))!.amount
    balances.push({ id: bank.id, statement: statement?.id ?? null, boundary, amount, movement })
    bank.balance = amount + movement
    bank.basis = statement ? `Statement through ${boundary}, plus bank movements through ${asOf}`
      : `Entered opening bank balance on ${boundary}, plus bank movements through ${asOf}`
    bank.href = statement ? `/app/bank?statement=${statement.id}` : `/app/search?type=journal&account=${bank.account_id}&to=${asOf}`
  }
  return { opening: banks.reduce((sum, bank) => sum + bank.balance, 0), banks, balances }
}

async function exists(db: D1Database, table: 'pt_recurring_runs' | 'pt_recurring_bill_runs', id: string, day: string) {
  return !!await one(db, `SELECT 1 FROM ${table} WHERE recurring_id=? AND occurrence=?`, id, day)
}

/** Both readers use these local records and the same inclusive 90-day horizon. */
export async function localProjection(c: Pick<Context, 'db' | 'env'>, asOf: string) {
  const { db } = c, end = addDays(asOf, 90)
  const receivable = await ageingEvidence(db, 'receivable', asOf)
  const payable = await ageingEvidence(db, 'payable', asOf)
  const { expected, used } = await expectations(c, asOf, receivable)
  const opening = await openingBalances(db, asOf)
  const items: Item[] = [], details: Data[] = []
  // Retain dates before rolling overdue amounts into week one. A change
  // within a week can matter to a reviewer even if every close stays equal.
  const sources: Pick<Item, 'id' | 'kind' | 'date' | 'amount' | 'reason'>[] = []
  const add = (item: Item) => {
    const { id, kind, date, amount, reason } = item
    sources.push({ id, kind, date, amount, reason })
    if (date < asOf) item = { ...item, date: asOf, reason: reason + '; expected date has passed, included in current week' }
    if (date <= end) items.push(item)
  }
  const recurring = new Map((await all(db, 'SELECT id,recurring_id FROM pt_invoices WHERE recurring_id IS NOT NULL'))
    .map(i => [i.id, i.recurring_id]))
  const invoices = receivable.report
  for (const i of invoices.items as Data[]) {
    const e = expected(i.contact_id, recurring.get(i.id), i.doc_date, i.due_date)
    add({ id: i.id, date: e.date, amount: i.open, label: `Invoice ${i.ref} · ${i.contact}`,
      reason: e.reason, href: href('invoice', i.id), kind: 'receivable' })
    details.push({ invoiceId: i.id, ...e })
  }
  const scheduled = new Map((await all(db, 'SELECT id,scheduled_date FROM pt_bills WHERE scheduled_date IS NOT NULL'))
    .map(b => [b.id, b.scheduled_date]))
  const payables = payable.report
  for (const b of payables.items as Data[]) {
    add({ id: b.id, date: scheduled.get(b.id) ?? b.due_date, amount: -b.open, label: `Bill ${b.ref} · ${b.contact}`,
      reason: scheduled.has(b.id) ? 'Scheduled payment date' : 'Bill due date', href: href('bill', b.id), kind: 'payable' })
  }

  let recurrenceLimited = false
  function *issues(t: Data) {
    for (let n = t.runs; n <= t.runs + 110; n++) {
      const issue = occurrence(t.start_date, t.unit, t.every, n)
      if (issue > end || t.end_date && issue > t.end_date) return
      if (n === t.runs + 110) { recurrenceLimited = true; return }
      yield issue
    }
  }
  for (const row of await all(db, "SELECT id FROM pt_recurring WHERE status='active' AND next_date IS NOT NULL ORDER BY id")) {
    const t = await template(db, row.id)
    for (const issue of issues(t)) {
      if (await exists(db, 'pt_recurring_runs', t.id, issue)) continue
      const price = t.prices.filter((p: Data) => p.effective_date <= issue).at(-1)
      const dueDate = addDays(issue, t.terms_days)
      // Value the forecast, including draft templates, without issuing anything.
      const parsed = await parseInvoice(db, { customerId: t.customer_id, issueDate: issue, dueDate,
        lines: price?.lines ?? t.lines, discounts: t.discounts, deposit: t.deposit, memo: t.memo })
      const e = expected(t.customer_id, t.id, issue, dueDate)
      add({ id: `recurring:${t.id}:${issue}`, date: e.date, amount: parsed.total,
        label: `Recurring invoice · ${t.customer_name} · ${issue}`, reason: `Forecast, not an issued invoice. ${e.reason}`,
        href: '/app/sales?tab=recurring', kind: 'recurring-invoice' })
    }
  }
  for (const t of await all(db, `SELECT r.*,c.name AS vendor FROM pt_recurring_bills r JOIN pt_contacts c ON c.id=r.vendor_id
    WHERE r.status='active' AND r.next_date IS NOT NULL ORDER BY r.id`)) {
    const amount = await linesWithTax(db, JSON.parse(t.lines), 'Recurring bill amount')
    for (const issue of issues(t)) {
      if (await exists(db, 'pt_recurring_bill_runs', t.id, issue)) continue
      add({ id: `recurring-bill:${t.id}:${issue}`, date: addDays(issue, t.terms_days), amount: -amount,
        label: `Recurring bill · ${t.vendor} · ${issue}`, reason: 'Forecast draft bill plus its payment terms',
        href: '/app/sales?tab=bills', kind: 'recurring-bill' })
    }
  }
  const controls = !invoices.control || !payables.control ? 'missing'
    : invoices.agrees && payables.agrees ? 'agree' : 'difference'
  const history = [...used.values()].flat()
  // Keep private evidence apart from the native response and the signed
  // summary. A replacement allocation may leave every weekly close unchanged.
  const relevant = new Set([...sources, ...history].map(row => row.id))
  const applications = [...receivable.applied, ...payable.applied].filter(a => relevant.has(a.target_id))
    .map(a => [a.id, a.source_id, a.target_id, a.amount_cents, a.starts])
  const undated = [...invoices.items, ...payables.items].some(item => !item.bucket)
  return { asOf, end, ...opening, items, details, controls, recurrenceLimited, sources, history, applications, undated }
}

export function projectWeeks({ asOf, items, opening }: Awaited<ReturnType<typeof localProjection>>, threshold: number) {
  return Array.from({ length: 13 }, (_, index) => {
    const start = addDays(asOf, index * 7), end = addDays(start, 6)
    const list = items.filter(i => i.date >= start && i.date <= end)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    const change = list.reduce((n, i) => n + i.amount, 0), before = opening
    opening += change
    return { start, end, opening: before, change, closing: opening, low: opening < threshold, items: list }
  })
}
