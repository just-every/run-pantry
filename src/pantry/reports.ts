import { dimensionOpenItems } from './dimensions/open-items'
// Reports, all calculated from posted journal lines (and, for ageing, the open
// items those lines carry). Nothing here stores or accepts a total. Each ledger
// report reads on the accrual or the cash basis (basis.ts) and names its basis.
import { inDimension, type DimensionScope } from './dimensions/scope'
import { daysBetween, longDay, requireThat, type Data } from './core'
import { all, one, q } from './db'
import { cashLines, sameOnCash, type Basis } from './basis'
import { movedInCash } from './moved-in-cash'
import { ageingDueDate, applicationsAt, billOpenAt, overdrawnSources, unappliedRows, valuationsAt } from './open-items'

type PostedBalance = { id: string; code: string; name: string; type: string; subtype: string; debit: number; credit: number }
type Balance = PostedBalance & { net: number }
const isIncomeStatement = (row: PostedBalance) => row.type === 'income' || row.type === 'expense'

function postedBalancesQuery(to: string, from: string, basis: Basis, dimension?: DimensionScope, fiscalStart?: string) {
  const kept = (basis === 'cash' ? `AND ${sameOnCash()}` : '')+(dimension?` AND l.${dimension.kind}_name = ?`:'')
  const prior = fiscalStart ? ', SUM(CASE WHEN e.entry_date < ? THEN l.debit_cents - l.credit_cents ELSE 0 END) AS prior' : ''
  const fiscalColumns = fiscalStart ? ', a.revision AS accountRevision, COALESCE(activity.prior, 0) AS prior' : ''
  // Select the dated postings before joining the chart. Opening balances and
  // comparison periods need not scan every line outside their own range.
  return q(`WITH activity AS (
      SELECT l.account_id, SUM(l.debit_cents) AS debit, SUM(l.credit_cents) AS credit${prior}
      FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id = e.id
      WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? ${kept}
      GROUP BY l.account_id
    ) SELECT a.id, a.code, a.name, a.type, a.subtype,
      COALESCE(activity.debit, 0) AS debit, COALESCE(activity.credit, 0) AS credit${fiscalColumns}
    FROM pt_accounts a LEFT JOIN activity ON activity.account_id = a.id
    ORDER BY a.code`, ...(fiscalStart ? [fiscalStart] : []), from, to, ...(dimension ? [dimension.value] : []))
}

export async function balances(db: D1Database, to: string, from = '0000-01-01', basis: Basis = 'accrual', dimension?:DimensionScope): Promise<Balance[]> {
  const query = postedBalancesQuery(to, from, basis, dimension)
  const rows = await all<PostedBalance>(db, query.sql, ...query.params)
  const out = rows.map(r => ({ ...r, debit: Number(r.debit), credit: Number(r.credit) }))
  if (basis === 'cash') {
    const byId = new Map(out.map(b => [b.id, b]))
    for (const l of await cashLines(db, from, to)) { if(!inDimension(l,dimension))continue;const b = byId.get(l.accountId)!; if (l.net > 0) b.debit += l.net; else b.credit -= l.net }
  }
  return out.map(b => ({ ...b, net: b.debit - b.credit }))
}

export function trialBalanceTotals<T extends { net: number }>(balances: T[]) {
  const rows = balances.filter(r => r.net !== 0).map(r => ({ ...r, debitBalance: Math.max(r.net, 0), creditBalance: Math.max(-r.net, 0) }))
  const debit = rows.reduce((s, r) => s + r.debitBalance, 0), credit = rows.reduce((s, r) => s + r.creditBalance, 0)
  return { rows, debit, credit, balanced: debit === credit }
}

export async function trialBalance(db: D1Database, asOf: string, basis: Basis = 'accrual',dimension?:DimensionScope) {
  return { basis, asOf, ...(dimension ? { dimension } : {}), ...trialBalanceTotals(await balances(db, asOf, undefined, basis, dimension)) }
}

/** Tax hand-off uses this year's income and expenses and the ending balance
 * sheet. Roll unclosed prior earnings into retained earnings for display only. */
export async function fiscalTrialBalance(db: D1Database, start: string, end: string) {
  const query = postedBalancesQuery(end, '0000-01-01', 'accrual', undefined, start)
  const rows = await all<PostedBalance & { accountRevision: string; prior: number }>(db, query.sql, ...query.params)
  const priorEarnings = rows.filter(isIncomeStatement).reduce((sum, row) => sum - row.prior, 0)
  requireThat(!priorEarnings || rows.some(row => row.subtype === 'retained'), 'Add a retained earnings account to include unclosed prior-year earnings', 409)
  const fiscalRows = rows.map(({ prior, ...row }) => ({
    ...row, net: row.debit - row.credit - (isIncomeStatement(row) ? prior : row.subtype === 'retained' ? priorEarnings : 0),
  }))
  return { basis: 'accrual' as const, priorEarnings, ...trialBalanceTotals(fiscalRows) }
}

export async function generalLedger(db: D1Database, from: string, to: string, accountId?: string, basis: Basis = 'accrual',dimension?:DimensionScope) {
  const opening = new Map((await balances(db, prevDay(from), undefined, basis,dimension)).map(b => [b.id, b.net]))
  const lines = await all(db, `SELECT l.*, e.number, e.entry_date, e.memo AS entry_memo, e.source_kind, e.reverses_id, e.reversed_by_id, a.code, a.name AS account_name, c.name AS contact_name
    FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id LEFT JOIN pt_contacts c ON c.id = l.contact_id
    WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? ${accountId ? 'AND l.account_id = ?' : ''} ${basis === 'cash' ? `AND ${sameOnCash()}` : ''} ${dimension?`AND l.${dimension.kind}_name = ?`:''} ORDER BY a.code, e.entry_date, e.number, l.line_no`, from, to, ...(accountId ? [accountId] : []),...(dimension?[dimension.value]:[]))
  if (basis === 'cash') {
    // Settled shares of invoices, credits and bills, dated when they were settled.
    for (const [i, l] of (await cashLines(db, from, to)).entries()) if ((!accountId || l.accountId === accountId)&&inDimension(l,dimension))
      lines.push({ id: `cash-${i}`, entry_id: l.docJournalId, account_id: l.accountId, entry_date: l.date, number: null, entry_memo: settlementMemo(l), memo: l.description, contact_name: l.contactName, contact_id: l.contactId, debit_cents: Math.max(l.net, 0), credit_cents: Math.max(-l.net, 0), class_name:l.class_name??'',location_name:l.location_name??'',project_name:l.project_name??'',source_kind: l.docKind, item_id: l.itemId ?? null })
    lines.sort((x, y) => x.entry_date < y.entry_date ? -1 : x.entry_date > y.entry_date ? 1 : (x.number ?? Infinity) - (y.number ?? Infinity))
  }
  const byAccount = new Map<string, typeof lines>()
  for (const line of lines) { const rows = byAccount.get(line.account_id) ?? []; rows.push(line); byAccount.set(line.account_id, rows) }
  const accounts = await all(db, `SELECT id, code, name, type FROM pt_accounts ${accountId ? 'WHERE id = ?' : ''} ORDER BY code`, ...(accountId ? [accountId] : []))
  return { basis, from, to,...(dimension?{dimension}:{}), accounts: accounts.map(a => {
    let running = opening.get(a.id) ?? 0
    const rows = (byAccount.get(a.id) ?? []).map(l => { l.running=(running += l.debit_cents - l.credit_cents);return l as Data })
    return { ...a, opening: opening.get(a.id) ?? 0, rows, closing: running } as Data
  }).filter(a => a.rows.length || a.opening !== 0) }
}

/** How a cash-basis share reads in a ledger: the document, and what settled it. */
export function settlementMemo(l: { date: string; docKind: string; docRef: string; contactName: string; docTotal: number; settlement: { kind: string; date: string; amount: number; paymentReference: string; creditNumber: string | null; appliedToNumber: string | null } }) {
  const doc = `${l.docKind === 'bill' ? 'Bill' : l.docKind === 'credit' ? 'Credit' : 'Invoice'} ${l.docRef} — ${l.contactName}`
  const s = l.settlement, amount = (Math.abs(s.amount) / 100).toFixed(2), of = (l.docTotal / 100).toFixed(2)
  if (s.kind === 'moved-in') return `${doc}: ${amount} open at the move, set aside until it is settled`
  if (s.kind === 'payment') return `${doc}: ${amount} of ${of} paid${s.date < l.date ? ` on ${longDay(s.date)}, counted from this day` : ''}${s.paymentReference ? ` (${s.paymentReference})` : ''}`
  if (s.kind === 'payment-reversed') return `${doc}: payment of ${amount} reversed`
  if (s.kind === 'credit-refunded') return `${doc}: ${amount} refunded${s.paymentReference ? ` (${s.paymentReference})` : ''}`
  if (s.kind === 'credit-reversed') return `${doc}: early-payment discount of ${amount} reversed`
  if (s.kind === 'credit') return `${doc}: ${amount} of ${of} settled by credit ${s.creditNumber}`
  return `${doc}: ${amount} of ${of} applied to ${s.appliedToNumber}`
}

export async function profitAndLoss(db: D1Database, from: string, to: string, basis: Basis = 'accrual', dimension?: DimensionScope) {
  const rows = (await balances(db, to, from, basis, dimension)).filter(r => (r.type === 'income' || r.type === 'expense') && r.net !== 0)
  const income = rows.filter(r => r.type === 'income').map(r => ({ ...r, amount: -r.net }))
  const expenses = rows.filter(r => r.type === 'expense').map(r => ({ ...r, amount: r.net }))
  const totalIncome = income.reduce((s, r) => s + r.amount, 0), totalExpenses = expenses.reduce((s, r) => s + r.amount, 0)
  const report = { basis, from, to, ...(dimension ? { dimension } : {}), income, expenses, totalIncome, totalExpenses, netIncome: totalIncome - totalExpenses }
  if (basis !== 'cash') return report
  const movedIn = dimension ? null : await movedInCash(db, from, to)
  return { ...report, bridge: await bridge(db, from, to, report.netIncome, dimension), ...(movedIn ? { movedIn } : {}) }
}

/** Accrual net income to cash net income: accrual-only postings out, document settlements in. */
async function bridge(db: D1Database, from: string, to: string, cashNet: number, dimension?: DimensionScope): Promise<{ accrualNetIncome: number; recordedInRange: number; settledInRange: number; cashNetIncome: number; ties: boolean }> {
  const accrual = { netIncome: -(await balances(db, to, from, 'accrual', dimension)).filter(r => r.type === 'income' || r.type === 'expense').reduce((s, r) => s + r.net, 0) }
  const recorded = -Number((await one(db, `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
    WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? AND a.type IN ('income', 'expense') AND NOT ${sameOnCash()} ${dimension ? `AND l.${dimension.kind}_name = ?` : ''}`, from, to, ...(dimension ? [dimension.value] : [])))?.n ?? 0)
  const types = new Map((await all(db, 'SELECT id, type FROM pt_accounts')).map(a => [a.id, a.type]))
  const settled = -(await cashLines(db, from, to)).filter(l => inDimension(l, dimension) && ['income', 'expense'].includes(types.get(l.accountId))).reduce((s, l) => s + l.net, 0)
  return { accrualNetIncome: accrual.netIncome, recordedInRange: recorded, settledInRange: settled, cashNetIncome: cashNet, ties: accrual.netIncome - recorded + settled === cashNet }
}

export function fiscalYearStart(asOf: string, startMonth: number) {
  const [y, m] = asOf.split('-').map(Number)
  const year = m >= startMonth ? y : y - 1
  return `${year}-${String(startMonth).padStart(2, '0')}-01`
}

export async function balanceSheet(db: D1Database, asOf: string, startMonth: number, basis: Basis = 'accrual', dimension?: DimensionScope) {
  const all_ = await balances(db, asOf, undefined, basis, dimension)
  const fyStart = fiscalYearStart(asOf, startMonth)
  const current = await profitAndLoss(db, fyStart, asOf, basis, dimension)
  const prior = (await balances(db, prevDay(fyStart), undefined, basis, dimension)).filter(r => r.type === 'income' || r.type === 'expense').reduce((s, r) => s - r.net, 0)
  const assets = all_.filter(r => r.type === 'asset' && r.net !== 0).map(r => ({ ...r, amount: r.net }))
  const liabilities = all_.filter(r => r.type === 'liability' && r.net !== 0).map(r => ({ ...r, amount: -r.net }))
  const equity = all_.filter(r => r.type === 'equity' && r.net !== 0).map(r => ({ ...r, amount: -r.net }))
  // Earnings not yet closed to an equity account appear as calculated lines, labelled as such.
  if (prior) equity.push({ id: 'prior-earnings', code: '', name: "Prior years' earnings (calculated)", type: 'equity', subtype: 'retained', debit: 0, credit: 0, net: -prior, amount: prior })
  if (current.netIncome) equity.push({ id: 'current-earnings', code: '', name: `Net income since ${longDay(fyStart)} (calculated)`, type: 'equity', subtype: 'retained', debit: 0, credit: 0, net: -current.netIncome, amount: current.netIncome })
  const totalAssets = assets.reduce((s, r) => s + r.amount, 0), totalLiabilities = liabilities.reduce((s, r) => s + r.amount, 0), totalEquity = equity.reduce((s, r) => s + r.amount, 0)
  return { basis, asOf, fyStart, ...(dimension ? { dimension } : {}), assets, liabilities, equity, totalAssets, totalLiabilities, totalEquity, balanced: totalAssets === totalLiabilities + totalEquity }
}

export const BUCKETS = ['Current', '1–30 days', '31–60 days', '61–90 days', 'Over 90 days']
const bucket = (overdue: number) => overdue <= 0 ? 0 : overdue <= 30 ? 1 : overdue <= 60 ? 2 : overdue <= 90 ? 3 : 4

/** Open items as of a date and their tie-out to the control account. */
export async function ageing(db: D1Database, kind: 'receivable' | 'payable', asOf: string, dimension?: DimensionScope) {
  return (await ageingEvidence(db, kind, asOf, dimension)).report
}

/** Keep the signed adjustments available to projections without a second as-of read.
 * The native report itself never returns these underlying records. */
export async function ageingEvidence(db: D1Database, kind: 'receivable' | 'payable', asOf: string, dimension?: DimensionScope) {
  const items = kind === 'receivable'
    ? await all(db, "SELECT i.id, i.opening, i.number AS ref, i.issue_date AS doc_date, i.due_date, i.total_cents, c.name AS contact, c.id AS contact_id FROM pt_invoices i JOIN pt_contacts c ON c.id = i.customer_id WHERE i.kind = 'invoice' AND i.status = 'issued' AND (i.void_date IS NULL OR i.void_date > ?) AND i.issue_date <= ? ORDER BY i.due_date, i.number, i.id", asOf, asOf)
    : await all(db, `SELECT b.id, b.opening, b.reference AS ref, b.bill_date AS doc_date, b.due_date, b.total_cents, c.name AS contact, c.id AS contact_id FROM pt_bills b JOIN pt_contacts c ON c.id = b.vendor_id WHERE ${billOpenAt} AND b.bill_date <= ? ORDER BY b.due_date, b.reference, b.id`, asOf, asOf)
  const { applied, unsupported } = await applicationsAt(db, kind, asOf)
  const amounts = new Map<string, number>()
  for (const a of applied) amounts.set(a.target_id, (amounts.get(a.target_id) ?? 0) + a.amount_cents)
  const rows = await unappliedRows(db, kind, asOf, applied)
  const scoped = dimension ? await dimensionOpenItems(db, kind, asOf, dimension, applied, rows) : undefined
  const recognized = scoped?.recognized ?? amounts
  const open: Data[] = []
  let overappliedItems = 0, unaged = 0
  for (const { opening, ...item } of items) {
    const total = scoped ? scoped.documents.get(item.id)?.amount ?? 0 : item.total_cents
    const balance = total - (recognized.get(item.id) ?? 0)
    if (balance === 0) continue
    const due = ageingDueDate(item, opening)
    const overdue = due && balance > 0 ? daysBetween(due, asOf) : null
    if (balance < 0) overappliedItems++
    if (overdue === null) unaged += balance
    open.push({ ...item, total_cents: total, open: balance, overdue, bucket: overdue === null ? null : BUCKETS[bucket(overdue)] })
  }
  const adjustments = scoped?.unapplied ?? rows
  const overdrawn = overdrawnSources(rows)
  const allocationExceptions = overappliedItems || overdrawn || unsupported
    ? { overappliedItems, overdrawnSources: overdrawn, unsupportedApplications: unsupported } : undefined
  const unapplied = adjustments.reduce((n, r) => n + r.amount, 0)
  const totals = BUCKETS.map(name => open.filter(i => i.bucket === name).reduce((s, i) => s + i.open, 0))
  const itemsTotal = open.reduce((s, i) => s + i.open, 0)
  const control = (await balances(db, asOf,undefined,'accrual',dimension)).find(b => b.subtype === kind)
  const controlBalance = control ? (kind === 'receivable' ? control.net : -control.net) : 0
  const valuations = (await valuationsAt(db, kind, asOf)).filter(row => inDimension(row, dimension))
  const valuation = valuations.reduce((sum, row) => sum + row.amount, 0)
  const subledger = itemsTotal - unapplied + valuation
  const report = { ...(dimension?{dimension}:{}), basis: 'accrual' as const, kind, asOf, buckets: BUCKETS, items: open, totals, itemsTotal, unaged, unapplied,
    ...(allocationExceptions && { allocationExceptions }),
    ...(valuations.length ? { valuation, valuations } : {}), subledger,
    control: control ? { id: control.id, code: control.code, name: control.name, balance: controlBalance } : null, agrees: !!control && !allocationExceptions && subledger === controlBalance }
  return { report, adjustments, applied, scoped, documents: items }
}

export function prevDay(day: string) {
  requireThat(/^\d{4}-\d{2}-\d{2}$/.test(day), 'Use YYYY-MM-DD dates')
  return new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10)
}
