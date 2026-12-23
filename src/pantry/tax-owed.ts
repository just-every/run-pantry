// VAT or GST for a period: tax on sales less tax on purchases, with the entries
// behind each figure and a tie to the ledger. Sales use the same contributions
// as the sales tax report. On the cash basis both sides count as they are paid.
// Some countries count sales when paid and purchases when billed, so purchases
// can take their own basis. These are the books' figures, not a tax return.
import { cashLines, reportBasis, sameOnCash, type Basis } from './basis'
import { date, moneyText, requireThat, type Data } from './core'
import { all, one } from './db'
import { balances, prevDay } from './reports'
import { FROM_ITEM_REFUNDS, FROM_SALES, FROM_SALES_RECEIPTS, figureParts, salesTaxContributions } from './sales-tax'

type Side = 'sales' | 'purchases'
type Entry = { side: Side; date: string; record: { kind: string; id: string | null; number: string }; code: string; net: number; tax: number; reverseChargeDue: number }

const FROM_BILL = "EXISTS (SELECT 1 FROM pt_bills b WHERE b.journal_id = COALESCE(e.reverses_id, e.id))"
const isWriteOff = 'EXISTS (SELECT 1 FROM pt_invoices w WHERE w.journal_id = e.id AND w.write_off = 1)'

function salesRecord(s: Data): Entry['record'] {
  if (s.kind === 'settled') return { kind: s.line.docKind, id: s.line.docId, number: s.line.docRef }
  if (s.kind === 'sales-receipt') return { kind: 'sales-receipt', id: s.line_id.split(':')[0], number: `SR-${String(s.number).padStart(5, '0')}` }
  if (s.kind === 'item-refund') return { kind: 'refund', id: s.refund_id, number: s.number }
  return { kind: s.number.startsWith('CR-') || s.credit_for ? 'credit' : 'invoice', id: s.id, number: s.number }
}

export async function taxOwed(db: D1Database, input: Data) {
  const from = date(input.from, 'From'), to = date(input.to, 'To')
  requireThat(from <= to, 'The period ends on or after it starts')
  const sales = await reportBasis(db, input.basis), purchases: Basis = input.purchasesBasis ? await reportBasis(db, input.purchasesBasis) : sales
  const codes = await all(db, 'SELECT t.*, a.code AS account_code FROM pt_tax_codes t JOIN pt_accounts a ON a.id = t.account_id WHERE t.country IS NOT NULL ORDER BY t.country, t.tax_name, t.rate_milli_percent DESC, t.name')
  const known = new Set(codes.map(c => c.id)), entries = new Map<string, Entry>()
  const put = (side: Side, day: string, record: Entry['record'], code: string, figure: 'net' | 'tax' | 'reverseChargeDue', amount: number) => {
    const key = JSON.stringify([side, day, record.kind, record.id, record.number, code])
    const entry = entries.get(key) ?? { side, date: day, record, code, net: 0, tax: 0, reverseChargeDue: 0 }
    entry[figure] += amount
    entries.set(key, entry)
  }

  let salesWithoutCode = 0
  const [taxedSet, taxedMetric] = figureParts('taxable', sales), [owedSet, owedMetric] = figureParts('owed', sales)
  for (const c of await salesTaxContributions(db, from, to)) {
    const taxable = c.set === taxedSet && c.metric === taxedMetric
    if (c.key === 'exempt' && taxable) salesWithoutCode += c.amount
    if (!known.has(c.key)) continue
    if (taxable) put('sales', c.day, salesRecord(c.source), c.key, 'net', c.amount)
    if (c.set === owedSet && c.metric === owedMetric) put('sales', c.day, salesRecord(c.source), c.key, 'tax', c.amount)
  }

  const lines = purchases === 'cash' || sales === 'cash' ? (await cashLines(db, from, to)).filter(l => l.docKind === 'bill') : []
  if (purchases === 'cash') for (const l of lines) {
    if (!l.taxCode || !known.has(l.taxCode)) continue
    const record = { kind: 'bill', id: l.docId, number: l.docRef }
    if (l.taxRole === 'net' || l.taxRole === 'reverse') put('purchases', l.date, record, l.taxCode, 'net', l.net)
    else put('purchases', l.date, record, l.taxCode, l.taxRole === 'reverse-output' ? 'reverseChargeDue' : 'tax', l.taxRole === 'reverse-output' ? -l.net : l.net)
  } else for (const l of await all(db, `SELECT b.id, b.reference, e.entry_date, e.reverses_id, l.tax_code, l.tax_role, l.amount_cents, l.tax_cents
    FROM pt_journal_entries e JOIN pt_bills b ON b.journal_id = COALESCE(e.reverses_id, e.id) JOIN pt_bill_lines l ON l.bill_id = b.id
    WHERE e.status = 'posted' AND l.tax_code IS NOT NULL AND e.entry_date BETWEEN ? AND ? ORDER BY e.entry_date, b.reference, l.line_no`, from, to)) {
    const sign = l.reverses_id ? -1 : 1, record = { kind: 'bill', id: l.id, number: l.reference }
    if (l.tax_role === 'tax') { put('purchases', l.entry_date, record, l.tax_code, 'tax', sign * l.amount_cents); continue }
    put('purchases', l.entry_date, record, l.tax_code, 'net', sign * l.amount_cents)
    if (l.tax_role === 'reverse') { put('purchases', l.entry_date, record, l.tax_code, 'tax', sign * l.tax_cents); put('purchases', l.entry_date, record, l.tax_code, 'reverseChargeDue', sign * l.tax_cents) }
  }

  // A bill and its reversal inside the period leave nothing to report on one day.
  const kept = [...entries.values()].filter(e => e.net || e.tax || e.reverseChargeDue).sort((a, b) => a.date.localeCompare(b.date) || a.record.number.localeCompare(b.record.number))
  const sum = (rows: Entry[], figure: 'net' | 'tax' | 'reverseChargeDue') => rows.reduce((n, e) => n + e[figure], 0)
  const byCode = codes.map(c => {
    const sold = kept.filter(e => e.code === c.id && e.side === 'sales'), bought = kept.filter(e => e.code === c.id && e.side === 'purchases')
    return { id: c.id, name: c.retired_name ?? c.name, tax: c.tax_name, country: c.country, treatment: c.treatment, rate_milli_percent: c.treatment === 'reverse-charge' ? c.reverse_rate_milli_percent : c.rate_milli_percent, account: c.account_id,
      sales: { net: sum(sold, 'net'), tax: sum(sold, 'tax') }, purchases: { net: sum(bought, 'net'), tax: sum(bought, 'tax'), reverseChargeDue: sum(bought, 'reverseChargeDue') } }
  })
  const onSales = sum(kept, 'tax') - sum(kept.filter(e => e.side === 'purchases'), 'tax'), reverseChargeDue = sum(kept, 'reverseChargeDue'), onPurchases = sum(kept.filter(e => e.side === 'purchases'), 'tax')
  const gaps = await uncoded(db, from, to), moved = await movedIn(db, from, to, [...(sales === 'cash' ? ['invoice'] : []), ...(purchases === 'cash' ? ['bill'] : [])])
  return {
    from, to, basis: { sales, purchases }, unit: 'minor' as const, taxOnSales: onSales, reverseChargeDue, taxOnPurchases: onPurchases, owed: onSales + reverseChargeDue - onPurchases,
    codes: byCode, entries: kept, withoutCode: { sales: salesWithoutCode, ...gaps }, movedIn: moved,
    ledger: sales === purchases ? await ledger(db, from, to, sales, byCode, lines) : null,
    restsOn: [
      sales === 'cash' ? 'Sales and credits count when they are settled.' : 'Sales and credits count on their issue date.',
      purchases === 'cash' ? 'Purchases count when their bill is paid.' : 'Purchases count on their bill date.',
      'Only posted invoices, credits, sales receipts, refunds and bills count. Drafts, bills waiting for the owner, journals and bank entries do not.',
      ...(salesWithoutCode ? ['Sales marked exempt without a VAT or GST code are outside these figures. See withoutCode.'] : []),
      ...(gaps.bills.length || gaps.otherExpenses ? ['Some purchases carry no VAT or GST code, so no tax is reclaimed on them. See withoutCode.'] : []),
      ...(moved ? [`The tax inside ${[moved.received && `${moneyText(moved.received)} received on invoices`, moved.paid && `${moneyText(moved.paid)} paid on bills`].filter(Boolean).join(' and ')} that came in from the earlier books is not in these figures. Reports from those books stop before these payments, so add it from their invoices and bills. See movedIn.`] : []),
      'Bad debts, partial recovery, thresholds, rounding rules and return boxes are not worked out.',
      'These are figures from the books, not a tax return. The owner or accountant decides what to file.',
    ],
  }
}

/** On the cash basis, money paid in the period on invoices and bills that came in open from earlier books. Those books know the tax inside it; these do not, so it is named and never counted. */
async function movedIn(db: D1Database, from: string, to: string, kinds: string[]) {
  const settled = "FROM pt_allocations a JOIN pt_payments p ON a.source_kind = 'payment' AND p.id = a.source_id"
  const items = (await all<{ kind: string; id: string; number: string; party: string; date: string; amount: number }>(db, `WITH paid AS (
      SELECT a.target_kind AS kind, a.target_id AS id, a.allocation_date AS date, a.amount_cents AS amount ${settled}
      UNION ALL SELECT a.target_kind, a.target_id, r.entry_date, -a.amount_cents ${settled} JOIN pt_journal_entries r ON r.id = p.reversal_id)
    SELECT paid.kind, paid.id, COALESCE(i.number, b.reference) AS number, c.name AS party, paid.date, SUM(paid.amount) AS amount FROM paid
      LEFT JOIN pt_invoices i ON paid.kind = 'invoice' AND i.id = paid.id LEFT JOIN pt_bills b ON paid.kind = 'bill' AND b.id = paid.id
      JOIN pt_contacts c ON c.id = COALESCE(i.customer_id, b.vendor_id)
    WHERE COALESCE(i.opening, b.opening) = 1 AND paid.date BETWEEN ? AND ?
    GROUP BY paid.kind, paid.id, paid.date ORDER BY paid.date, number`, from, to)).filter(x => x.amount !== 0 && kinds.includes(x.kind))
  const total = (kind: string) => items.filter(x => x.kind === kind).reduce((n, x) => n + x.amount, 0)
  return items.length ? { received: total('invoice'), paid: total('bill'), items } : null
}

/** Purchases posted in the period without a code, by the date they were entered. */
async function uncoded(db: D1Database, from: string, to: string) {
  const bills = await all(db, `SELECT b.id, b.reference AS number, b.bill_date AS date, SUM(l.amount_cents) AS amount FROM pt_bills b JOIN pt_bill_lines l ON l.bill_id = b.id JOIN pt_accounts a ON a.id = l.account_id
    WHERE b.status = 'posted' AND b.opening = 0 AND b.bill_date BETWEEN ? AND ? AND l.tax_code IS NULL AND a.subtype <> 'tax'
    GROUP BY b.id ORDER BY b.bill_date, b.reference`, from, to)
  const otherExpenses = Number((await one(db, `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
    WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? AND a.type = 'expense' AND NOT ${FROM_BILL}`, from, to))?.n ?? 0)
  const waiting = Number((await one(db, "SELECT COUNT(*) AS n FROM pt_bills WHERE status = 'draft' AND bill_date BETWEEN ? AND ?", from, to))?.n ?? 0)
  return { bills, otherExpenses, waitingBills: waiting }
}

/** Each tax account over the period: what the figures above moved, and every other entry on it, such as a payment to the tax office. */
async function ledger(db: D1Database, from: string, to: string, basis: Basis, codes: Data[], cashBills: Data[]) {
  const accounts = await all(db, "SELECT id, code, name FROM pt_accounts WHERE id IN (SELECT account_id FROM pt_tax_codes WHERE country IS NOT NULL) ORDER BY code")
  const opening = new Map((await balances(db, prevDay(from), undefined, basis)).map(b => [b.id, -b.net])), closing = new Map((await balances(db, to, undefined, basis)).map(b => [b.id, -b.net]))
  const rows = []
  for (const a of accounts) {
    const figures = codes.filter(c => c.account === a.id).reduce((n, c) => n + c.sales.tax + c.purchases.reverseChargeDue - c.purchases.tax, 0)
    const counted = basis === 'cash' ? `(NOT ${sameOnCash()} OR ${FROM_ITEM_REFUNDS} OR ${FROM_SALES_RECEIPTS})` : `((${FROM_SALES} AND NOT ${isWriteOff}) OR ${FROM_SALES_RECEIPTS})`
    // A bill's own tax lines are in the figures. Money billed straight to the account, such as the tax office's own bill, is not.
    const others = (await all(db, `SELECT e.id, e.number, e.entry_date AS date, SUM(l.credit_cents - l.debit_cents)
        + COALESCE((SELECT SUM(CASE WHEN e.reverses_id IS NULL THEN bl.amount_cents ELSE -bl.amount_cents END) FROM pt_bills b JOIN pt_bill_lines bl ON bl.bill_id = b.id
          WHERE b.journal_id = COALESCE(e.reverses_id, e.id) AND bl.tax_role = 'tax' AND bl.account_id = ?), 0) AS amount
      FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
      WHERE e.status = 'posted' AND l.account_id = ? AND e.entry_date BETWEEN ? AND ? AND NOT ${counted}
      GROUP BY e.id ORDER BY e.entry_date, e.number`, a.id, a.id, from, to)).filter(e => e.amount !== 0)
    if (basis === 'cash') for (const l of cashBills) if (l.accountId === a.id && l.role === 'expense' && !l.taxRole) others.push({ id: l.docJournalId, number: null, date: l.date, amount: -l.net })
    const open = opening.get(a.id) ?? 0, close = closing.get(a.id) ?? 0, other = others.reduce((n, e) => n + e.amount, 0)
    rows.push({ id: a.id, code: a.code, name: a.name, opening: open, figures, other, closing: close, ties: open + figures + other === close, otherEntries: others })
  }
  return { accounts: rows, ties: rows.every(r => r.ties) }
}
